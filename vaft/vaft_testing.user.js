// ==UserScript==
// @name         TwitchAdSolutions (vaft-testing)
// @namespace    https://github.com/ryanbr/TwitchAdSolutions
// @version      715.0.105
// @description  Multiple solutions for blocking Twitch ads (vaft testing variant)
// @updateURL    https://github.com/ryanbr/TwitchAdSolutions/raw/master/vaft/vaft_testing.user.js
// @downloadURL  https://github.com/ryanbr/TwitchAdSolutions/raw/master/vaft/vaft_testing.user.js
// @author       https://github.com/cleanlock/VideoAdBlockForTwitch#credits
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
(function() {
    if ( /(^|\.)twitch\.tv$/.test(document.location.hostname) === false ) { return; }
    // Skip injection in nested frames that aren't legitimate Twitch embed contexts.
    // Twitch's main channel page has 5+ hidden cross-origin iframes (auth, analytics,
    // ad SDK, etc.) and uBO injects into all matching ones. Each becomes a racing vaft
    // instance that fights for player control. Only the top frame hosts the player on
    // twitch.tv/CHANNEL; nested auxiliary frames are noise.
    // Allow-list for nested-frame injection: Twitch's three documented embed contexts
    // (https://dev.twitch.tv/docs/embed/video-and-clips/) — preserves Twitch streams
    // embedded on third-party sites where vaft runs in an iframe whose parent is on
    // a different origin.
    // Use window.frameElement to detect nested frames — null on top frame, the iframe
    // element on a same-origin nested frame, throws on a cross-origin nested frame.
    // More reliable than 'window !== window.top' because Tampermonkey wraps window in a
    // proxy where the strict comparison can return true even on the top frame.
    let _isNested = false;
    try { _isNested = window.frameElement !== null; } catch (_e) { _isNested = true; }
    if (_isNested) {
        const _host = document.location.hostname;
        const _isEmbedContext = _host === 'player.twitch.tv' || _host === 'embed.twitch.tv' || document.location.pathname.startsWith('/embed/');
        if (!_isEmbedContext) {
            console.log('[AD DEBUG] vaft-testing skipped — nested frame on ' + _host + document.location.pathname + ' (not a Twitch embed). If you see this on twitch.tv/CHANNEL top frame, please report.');
            return;
        }
    }
    // Skip injection on the Twitch clip editor — clips.twitch.tv host or /<channel>/clip/<slug> path.
    // Our fetch/Worker hooks and buffer monitor are aimed at the live channel player; on the
    // clip editor's seekable preview they have no ads to act on and have caused the preview
    // to freeze when the user drags the trim range. (Sync'd with TTV-AB v6.4.9.)
    {
        const _clipHost = document.location.hostname;
        const _clipPath = document.location.pathname || '';
        if (_clipHost === 'clips.twitch.tv' || /^\/[^/]+\/clip\/[^/]+/.test(_clipPath)) {
            console.log('[AD DEBUG] vaft-testing skipped — clip editor page (' + _clipHost + _clipPath + ').');
            return;
        }
    }
    'use strict';
    const ourTwitchAdSolutionsVersion = 820;// Used to prevent conflicts with outdated versions of the scripts
    console.log('[AD DEBUG] TwitchAdSolutions vaft-testing v' + ourTwitchAdSolutionsVersion + ' loading');
    console.log('[AD DEBUG] Browser: ' + describeBrowserForLog(navigator.userAgent, !!navigator.brave, typeof GM_info !== 'undefined' ? GM_info : null));
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log('[AD DEBUG] CONFLICT: vaft-testing v' + ourTwitchAdSolutionsVersion + ' skipped — another script already active (v' + window.twitchAdSolutionsVersion + '). Remove duplicate scripts.');
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    // Configuration and state shared between window and worker scopes
    function declareOptions(scope) {
        // 'twitch-stitched' catches the twitch-stitched-* DATERANGE class family
        // (-ad, -mid, -pod, etc.) without requiring an exact -ad suffix. Twitch-
        // prefixed so we don't re-introduce the PR #120 false-positive from bare
        // 'stitched' substring match. The specific twitch-stitched-ad DATERANGE
        // marker is a subset of this prefix.
        scope.AdSignifiers = ['stitched-ad', 'EXT-X-CUE-OUT', 'twitch-stitched'];
        // Confirmed session/source metadata, never ad markers — filter from candidate log.
        // twitch-maf-ad and twitch-trigger moved here from AdSignifiers in v68.5.44. They are
        // not ad markers: over 4,664 real media playlists twitch-trigger is on 4,664 of them --
        // every poll, break or not -- and twitch-maf-ad on 1,310 of the 4,603 clean ones. They
        // never matched anyway, having been written with CLASS= anchored straight to
        // EXT-X-DATERANGE: while Twitch emits ID= first in 22,247 of 22,247 lines. That made
        // them a hazard rather than dead weight: the day Twitch reorders those attributes,
        // hasAdTags would have gone true on every poll of every channel.
        scope.KnownNonAdSignifiers = ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-maf-ad', 'twitch-trigger'];
        scope.AdSegmentURLPatterns = ['/adsquared/', '/_404/', '/processing'];
        scope.CapturePlaylists = false;// Playlist capture for building test fixtures (localStorage twitchAdSolutions_capturePlaylists=true). Off by default and inert when off.
        scope.CaptureMaxPolls = 120;// Hard cap on posted polls: room for a whole 180s pod (~90 ad polls) with lead-in and tail. A poll is ~20KB, up to ~45KB late in a long pod
        scope.CaptureCount = 0;
        scope.CaptureRecentClean = [];// Ring of the last few clean polls, flushed when a break starts
        scope.CaptureCleanContext = 3;// Clean polls to keep before a break
        scope.CaptureTrailing = 0;// Clean polls still to post after the last ad-laden one
        scope.CaptureFailed = false;// Once-per-session guard for the capture-failure log
        // Precompiled regexes shared across the stripAdSegments hot path. Declared
        // here (serialized into the worker blob with declareOptions) so literals
        // inside the per-line strip loop don't recompile on every iteration.
        scope.TwitchAdUrlRewriteRegex = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
        scope.UriAttributeRegex = /URI="([^"]+)"/;
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.BackupPlayerTypes = [
            // 'site-PS4' ('site' on platform ps4, v691 / 68.5.23) removed in 68.5.117: kept for prerolls only, after two
            // clean ones on 2026-12-01, it had ads on both prerolls logged since (2026-12-07 jynxzi, 2026-12-08 tfue).
            // Order matters: first clean type wins. 'embed' moved to end — field-observed
            // Twitch returns GQL 'server error' for streamPlaybackAccessToken on embed when
            // requested from twitch.tv origin, wasting ~200-400ms per break as first-try.
            // Kept in case it ever succeeds on some channel/user combo.
            'site',//Source
            // 'site' with platform ios (testing 715.0.70, release 68.5.112). AdGuard Extra requests
            // every backup token as platform "ios". First field break (2026-12-07, testing 786): clean at
            // the playing 1080p60 AVC rendition when site had ads. Not yet shown cleaner than a fresh web
            // session, so it is an extra candidate, tried on midrolls too. Remove it if field logs keep
            // showing 'Backup stream (site-IOS) also has ads' while it never wins.
            'site-IOS',//Source, platform ios
            // 'site' with platform ps5 (testing 715.0.85, TTV-AB 34.0.0 42f29498, which tries ios then ps5
            // after the other site sessions had ads). Unproven: TTV-AB's anonymous probe found no ps5
            // prerolls on 10 channels, and site-PS4 had ads on both prerolls logged after its two wins.
            // Remove it if field logs keep showing 'Backup stream (site-PS5) also has ads' while it never wins.
            'site-PS5',//Source, platform ps5
            'channel_home_live',//Source: the channel home page's player (TTV-AB 31.0.0, 6e315555)
            'dashboard',//Source: the creator dashboard's player (TTV-AB 31.0.0)
            'popout',//Source
            'mobile_web',//Mobile
            // Twitch's mobile app feed player on platform android (testing 715.0.101, TTV-AB c4b93e43, which tries it
            // after mobile_web had ads). Accepted signed out with site's full AVC catalog in TTV-AB's check; not shown
            // to avoid ads. Remove it if field logs keep showing 'Backup stream (mobile_feed-ANDROID) also has ads'
            // while it never wins.
            'mobile_feed-ANDROID',//Source, platform android
            'embed',//Source (unreliable — see note above)
            // 'autoplay' (360p) removed: when committed as cycle backup, the player gets stuck
            // in an endless loading circle after the CSAI-only path releases the backup —
            // autoplay variants don't transition cleanly back to main stream variants.
        ];
        scope.FallbackPlayerType = 'site';// was 'embed' — site is more reliable when all Source types end up ad-laden
        scope.ForceAccessTokenPlayerType = 'popout';
        scope.PreferLowQualityBackup = true;// Hybrid safety net for SSAI-heavy breaks: sticky escape hatch (fires after ~8s stuck in all-stripped state) + autoplay (360p) as last-resort backup when all Source types are ad-laden. Default on; set twitchAdSolutions_preferLowQualityBackup=false to disable.
        scope.FastAutoplayFirstTry = true;// Prepend autoplay (360p) to iteration when prior break exhausted Source-tier (saves ~1.5-2s probe-loop). Auto-resets on Source-tier recovery. Default on as of v638 (every observed channel is CSAI-only-but-marked). Opt-out: twitchAdSolutions_fastAutoplayFirstTry=false.
        scope.BackupSwapFirst = true;// On ad detect, immediately swap to a backup player-type m3u8 (TTV-AB-style). Avoids MediaSource mixing from strip activity — fewer loading circles in field. Cost: extra fetches on every ad break. Default on; set twitchAdSolutions_backupSwapFirst=false to disable.
        scope.RecoverFromSilentMute = true;// Issue #200: on hard reload, recover from Twitch's silent re-mute pattern when vaft has unmuted earlier this session. Default on; set twitchAdSolutions_recoverFromSilentMute=false to disable.
        scope.PrerollOnlyBackupPlayerTypes = [];// Candidates probed only on a PREROLL (twizen's per-shape `rolls` field). Empty since 68.5.117, when its one entry, site-PS4, was removed; the midroll gate that reads it is kept for a future candidate.
        scope.DisableVodAdBlock = false;// Replay (VOD) ad blocking: fails client-side ad requests (edge.ads.twitch.tv, amazon-adsystem.com) on /videos/<id> and /<channel>/v/<id> pages, where none of vaft's m3u8 machinery applies. Live pages are never affected. Default on. Set twitchAdSolutions_disableVodAdBlock=true to turn it OFF.
        scope.DisableInAdGapSeek = false;// In-ad frozen-buffer-gap seek (mirrors TTV-AB #33). Default on. Set twitchAdSolutions_disableInAdGapSeek=true to turn it OFF (for A/B isolation of mid-break pause/loading-circle reports).
        scope.DisableOfflineGuard = false;// While navigator.onLine reads false AND the worker's m3u8 polling has gone quiet, stall fixes that spend budget (reload cap, wedge escalation, loading-circle reload) are skipped instead of burned on requests that cannot succeed — they are needed once the connection returns. Mirrors GosuDRM/TTV-AB 25.0.0. Default on. Set twitchAdSolutions_disableOfflineGuard=true to turn the guard OFF if onLine misreports on your setup and you would rather vaft always attempt recovery.
        scope.DisablePostBreakWedge = false;// Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0). Detects "audio running, video frozen" after an ad break — playhead advancing while the decoder emits no new frames — via getVideoPlaybackQuality().totalVideoFrames, which the currentTime-based freeze checks can't see. Default on. Set twitchAdSolutions_disablePostBreakWedge=true to turn it OFF.
        scope.DisableBackgroundResume = false;// Issue #255: resume a Twitch-initiated pause while the tab is hidden (retry chain, strike-capped so a deliberate media-key pause is respected). Default on. Set twitchAdSolutions_disableBackgroundResume=true to turn it OFF.
        scope.SkipPlayerReloadOnHevc = false;// If true this will skip player reload on streams which have 2k/4k quality (if you enable this and you use the 2k/4k quality setting you'll get error #4000 / #3000 / spinning wheel on chrome based browsers). Despite the name, gates BOTH enhanced families (HEVC and AV1) since v674.
        scope.AlwaysReloadPlayerOnAd = false;// Always pause/play when entering/leaving ads
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.ReloadCooldownSeconds = 30;// Minimum seconds between reloads — breaks CSAI cascades triggered by reload
        scope.DisableReloadCap = false;// If true, buffer monitor reloads unlimited times (pre-v47 behavior, risk of cascade)
        scope.DriftCorrectionRate = 1.1;// Playback rate for catching up to live edge after reload (0 = disable drift correction)
        scope.EarlyReloadPollThreshold = 3;// Number of consecutive all-stripped polls before triggering early reload (each poll ~2s, so 3 = ~6s, 5 = ~10s, 10 = ~20s; 0 = disable)
        scope.EarlyAdRelease = true;// Default on since v68.5.81 (opt out: twitchAdSolutions_earlyAdRelease=false): once Twitch's live marker is in and 2 live segments follow the held ad block, drop the block from the served playlist and raise MEDIA-SEQUENCE to match, as Twitch does ~30s later
        scope.EarlyReleaseMinLive = 2;// Testing (twitchAdSolutions_earlyReleaseMinLive=1): live segments that must follow the held ad block before EarlyAdRelease drops it and LiveMarkerBreakEnd counts the poll clean. 1 ends a break ~2s sooner, with a 2s buffer to start on
        scope.EarlyReleaseSkipReload = true;// Default on since v68.5.84 (opt out: twitchAdSolutions_earlyReleaseSkipReload=false; needs EarlyAdRelease): after a break whose main playlist was released, skip the end-of-break hard reload; the page reloads after all if playback has not resumed 4s later
        scope.SameCodecBackup = true;// Testing, default on since 715.0.61 (opt out with twitchAdSolutions_sameCodecBackup=false): on an HEVC/AV1 stream, serve a backup whose variant has exactly the playing CODECS, RESOLUTION and FRAME-RATE without first reloading onto the AVC master, so the break needs no reload in or out; any other backup still gets the AVC reload
        scope.BackupTokensSignedOut = true;// Default on since 68.5.126 / 715.0.87 (opt out: twitchAdSolutions_backupTokensSignedOut=false): request BACKUP stream tokens without the login (no Authorization, Client-Integrity or Client-Session-Id, and a separate random X-Device-Id), as vaft did by accident until v68.5.29. On 2026-12-09 a signed-in viewer with it on got a clean full-quality site backup at once on two breaks, each backup given its own short ad rather than the account's break; signed-in without it, every backup had the main stream's ad (#338, #370). The page's own stream and the ad-tracking events stay signed in
        scope.SignedOutDeviceID = null;// The device ID sent with signed-out backup tokens: random, made on first use, kept for the worker's lifetime like a real signed-out viewer's
        scope.LiveMarkerBreakEnd = true;// Default on since v68.5.76 (opt out: twitchAdSolutions_liveMarkerBreakEnd=false): count a poll as clean once Twitch's live marker proves the stitched ads are over, instead of waiting ~30s for the held ad block to age out
        scope.DisableAdSpoofing = true;// Default OFF: spoof beacons' always-100%-watched + audible + visible pattern may itself fingerprint as anomalous and trigger detection escalation (CSAI on more tiers). Opt-in by setting twitchAdSolutions_disableAdSpoofing=false to fire the GQL ad-tracking beacons (notifyAdComplete). Was default ON through v68.2.0.
        scope.PinBackupPlayerType = true;// Remember which backup player type worked and try it first on next ad break
        scope.PlayerReloadMinimalRequestsTime = 1500;
        scope.HasTriggeredPlayerReload = false;
        scope.StreamInfos = [];
        scope.StreamInfosByUrl = [];
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingFix = true;// If true this will pause/play the player when it gets stuck buffering
        scope.PlayerBufferingDelay = 600;// How often should we check the player state (in milliseconds)
        scope.PlayerBufferingMinStallMs = 4000;// Since 68.5.125 / 715.0.86: the playhead must also have been frozen this long (wall time) before pause/play. 3 ticks at 600ms is ~1.2s, the length of an ordinary wait for the next low-latency segment at the live edge; on 2026-12-09 (6cyx) the pause/play fired twice on such waits, which a 2s sampler never saw as stalls, and each one sent the playhead back to 0 for 2s
        scope.PlayerBufferingSameStateCount = 3;// How many times of seeing the same player state until we trigger pause/play (it will only trigger it one time until the player state changes again)
        scope.PlayerBufferingDangerZone = 0.5;// Lowered 1 → 0.5: avoids cascade fires on thin-but-functional buffer at live edge.
        scope.PlayerBufferingDoPlayerReload = false;// If true this will do a player reload instead of pause/play (player reloading is better at fixing the playback issues but it takes slightly longer)
        scope.PlayerBufferingMinRepeatDelay = 8000;// Minimum delay (in milliseconds) between each pause/play (this is to avoid over pressing pause/play when there are genuine buffering problems)
        scope.PlayerBufferingPrerollCheckEnabled = false;// Enable this if you're getting an immediate pause/play/reload as you open a stream (which is causing the stream to take longer to load). One problem with this being true is that it can cause the player to get stuck in some instances requiring the user to press pause/play
        scope.PlayerBufferingPrerollCheckOffset = 5;// How far the stream need to move before doing the buffering mitigation (depends on PlayerBufferingPrerollCheckEnabled being true)
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
    }
    function maskAsNative(fn, name) {
        fn.toString = () => 'function ' + name + '() { [native code] }';
        return fn;
    }
    // Creates a new StreamInfo with the full field shape declared up-front. Every
    // field read or written anywhere in the worker code should be initialized here,
    // so the complete shape is visible in one place instead of drifting as new
    // fields get lazily assigned across the codebase. When adding a new streamInfo
    // field, declare it here first with an appropriate zero value, then assign to
    // it from the code path that needs it.
    function createStreamInfo(channelName, encodingsM3u8, usherParams) {
        return {
            // Identity
            ChannelName: channelName,
            EncodingsM3U8: encodingsM3u8,
            UsherParams: usherParams,
            // Resolutions / URL map
            Urls: [],// xxx.m3u8 -> { Resolution: "284x160", FrameRate: 30.0 }
            ResolutionList: [],
            RequestedAds: new Set(),
            SpoofedAdIds: new Set(),// notifyAdComplete multi-poll dedup — stitched-ad IDs spoofed this break. Cleared at break end.
            // Modified m3u8 state
            ModifiedM3U8: null,
            IsUsingModifiedM3U8: false,
            // Ad-break state
            IsShowingAd: false,
            IsMidroll: false,
            AdBreakStartedAt: 0,
            PodLength: 1,
            CleanPlaylistCount: 0,
            PendingAdEndAt: 0,
            AdEndBounceCount: 0,
            ConsecutiveZeroStripBreaks: 0,
            SawCSAIFastPath: false,
            // Strip state
            IsStrippingAdSegments: false,
            NumStrippedAdSegments: 0,
            RecoverySegments: [],
            RecoverySegmentsAt: 0,// when RecoverySegments was last filled; an older cache is never replayed
            RecoveryStartSeq: undefined,// LOAD-BEARING: explicitly checked with `!== undefined` at the recovery injection site. Must stay undefined, not 0.
            FreezeStartedAt: 0,
            ConsecutiveAllStrippedPolls: 0,
            TotalAllStrippedPolls: 0,
            LastCleanNativeM3U8: null,// Full-playlist snapshot cached during non-ad polls for all-stripped recovery (mirrors TTV-AB)
            LastCleanNativePlaylistAt: 0,
            // Backup player type cycling
            BackupEncodingsM3U8Cache: [],
            ActiveBackupPlayerType: null,
            PinnedBackupPlayerType: null,
            LastCommittedBackupPlayerType: null,
            AllBackupsAdLadenAt: 0,
            MainHeldForAdsAt: 0,// main held through the ad because the backup on offer is a separate session numbered far behind it
            HeldSessionRecheck: null,// the hold's recheck of this break's ad-laden sessions: { sessions: Map<type, session>, counts for the end-of-break line }
            LoggedSameCodecBackup: false,
            LoggedEarlyReloadSkipThisBreak: false,
            EarlyReleasedSources: new Set(),// EarlyAdRelease: playlists ('main' or a backup type) released this break; a released one stays released
            EarlyReleaseCarryOver: false,// EarlyAdRelease: the main playlist was released this break, so keep releasing it after the break until Twitch drops the held block itself
            FailedBackupPlayerTypes: new Map(),// Map<playerType, timestamp> — failures expire after 15s for retry
            BreakTokenFetches: 0,// fresh backup access tokens fetched this break, each a new viewer session (the end-of-break summary)
            BreakCommitNotes: new Set(),// commit-reason and clean-again lines already logged this break (noteBackupCommit)
            ServedSource: '',// testing: where this poll's playlist came from, 'main' or the backup type (markSourceSwitch)
            LastServedSource: '',// where the last playlist handed to the player came from
            LastServedFullSeq: -1,// that playlist's last full segment number
            LastServedSeq: -1,// that playlist's last listed number, prefetch hints included
            SwitchTagFrom: -1,// first segment number marked #EXT-X-DISCONTINUITY after a source switch, -1 for none
            SwitchTagTo: -1,// last such number
            LastServedBackupM3u8: null,// the backup playlist last served this break, for the release-switch line
            SignedOutRefusedTypes: new Set(),// backup types refused a signed-out token since the last signed-out success (noteSignedOutBackupFailure)
            SignedInBackupFallback: false,// signed-out backup tokens were refused on this stream, so its backup tokens go out signed in
            LoggedEarlyReloadAfterReload: false,// the early reload skipped right after the codec-swap reload, logged once per break
            EarlyReloadSentAt: 0,// when an early reload was last sent, so its own LastPlayerReload stamp does not hold the next one
            LoggedBackupAdsByType: null,// lazy-init to Set on first "backup has ads" log
            CycleRescuedThisBreak: false,
            LoggedCodecMismatchThisBreak: false,// once-per-break dedup for the cross-family backup-selection warning
            LoggedCodecSwapBlankThisBreak: false,// once-per-break dedup for its codec-swap-poll wording (the playlist is blanked)
            LoggedCodecUnknownThisBreak: false,// once-per-break dedup for the unverified-codec (variant with no recognisable video codec) warning
            LoggedContamReorderThisBreak: false,
            LoggedFastAutoplayThisBreak: false,
            LoggedFastAutoplayReprobeThisBreak: false,
            LastBackupSwitch: 0,
            // Early reload
            EarlyReloadCount: 0,
            EarlyReloadAtPoll: 0,
            EarlyReloadTriggered: false,
            EarlyReloadAwaitingResult: false,
            EscapeHatchFired: false,
            LastBreakUsedEscapeHatch: false,// FastAutoplayFirstTry signal — set when break commits autoplay via PreferLowQualityBackup escape hatch. Reset when Source-tier wins.
            FastAutoplayConsecutive: 0,// Re-probe counter — periodic full Source-tier probe to catch channel recovery.
            // Reload cooldown
            LastPlayerReload: 0,
            ReloadTimestamps: [],
            // Ad segment cache throttling (PR #121)
            LastAdCachePruneAt: 0,
            LoggedAdCacheSize1k: false,
            // Diagnostic flags (once-per-session)
            HasCheckedUnknownTags: false,
            HasLoggedAdAttributes: false,
            HasLoggedUnknownSignifiers: false,
            LoggedOfflineTransition: false,
            ConsecutiveTokenFetchFailures: 0,
            LoggedTokenFailureStreak: false,
            AdDeclaredEndAt: 0,// Furthest stitched-ad START-DATE + DURATION seen this break, in the playlist's time base
            AdDetectEdgeAt: 0,// The playlist's leading edge when the break was detected, same time base
            AdDeclaredStarts: new Set(),// Distinct stitched-ad START-DATEs disclosed this break. Cleared at break end.
            AdPodEndAt: 0,// Pod start + X-TV-TWITCH-AD-POD-FILLED-DURATION: the whole pod's declared end
            AdLiveResumeAt: 0,// When the primary playlist marked itself live again after the stitched ads (playlist time)
            AdPollsAfterLiveResume: 0,// Ad-marked polls seen after that marker, i.e. still treated as the break
            LiveMarkerCleanPolls: 0,// Consecutive marker-carrying polls counted as clean by LiveMarkerBreakEnd (0 = not in such a run)
            AdSegmentsSeenThisBreak: false,// The playlist carried a non-live (ad) segment this break: SSAI, whether stripped or served from a backup
        };
    }
    // CSAI ad-request counters, keyed by type and split on whether a detected ad break was in
    // progress. The no-break tally is the point: an ad served while the m3u8 carried no markers
    // is one vaft never sees — nothing stripped, no backup searched, nothing else in the log.
    // The previous once-per-session latch could not surface that at all.
    const csaiRequestCounts = Object.create(null);
    function countCsaiRequest(csaiType, transport) {
        const inBreak = playerBufferState.inAdBreak === true;
        const c = csaiRequestCounts[csaiType] || (csaiRequestCounts[csaiType] = { inBreak: 0, noBreak: 0 });
        const n = inBreak ? ++c.inBreak : ++c.noBreak;
        // First, then every 10th. Both totals and the channel ride on every line so a dump
        // spanning several channels reads as a ratio without the whole session in hand.
        // A CSAI break leaves the m3u8 clean, so the worker's own capture trigger (hasAdTags)
        // never fires and the break records as nothing. Arm it from here, where the ad request
        // itself is visible. Rate-limited because a pod is a burst of requests and each arm only
        // needs to extend the trailing window; placed before the log dedupe below, since the
        // first request of a break is exactly the one that must arm.
        // A page ad (banner, browse-page video) is not a stream break, so it neither arms the
        // capture nor claims vaft missed an ad.
        const pageAd = csaiType.startsWith('page ad ');
        if (!pageAd && CapturePlaylists && Date.now() - csaiCaptureArmedAt > 5000) {
            csaiCaptureArmedAt = Date.now();
            postTwitchWorkerMessage('ArmCapture');
        }
        if (n !== 1 && n % 10 !== 0) { return; }
        if (pageAd) {
            console.log('[AD DEBUG] CSAI ' + csaiType + ' (' + transport + ') — a banner or browse-page ad outside the player, not a stream ad break | ' + (c.inBreak + c.noBreak) + ' of this format so far');
            return;
        }
        const chan = playerBufferState.channelName ? ' on ' + playerBufferState.channelName : '';
        console.log('[AD DEBUG] CSAI ad request (' + transport + ') — type: ' + csaiType + chan
            + (inBreak ? ' during a detected break' : ' with NO break detected — vaft never saw this ad')
            + ' | this type so far: ' + c.noBreak + ' unseen, ' + c.inBreak + ' during breaks'
            + (n === 1 ? ' (client-side insertion, not blockable via m3u8)' : ''));
    }
    // Log-only (testing 715.0.85, TTV-AB 34.0.1 bf1b2f23): page requests to any other Twitch or Amazon
    // ad server, so a new ad address shows in a log before anything depends on it. edge.ads.twitch.tv
    // has its own counter (countCsaiRequest) and is left to it. Host-exact like csaiAdRequestUrl, with
    // the same cheap hint first. No query, and path parts that look like IDs read '*', since these logs
    // are posted publicly. Once per address per 10 minutes, 32 addresses remembered. The answer line
    // names the HTTP status and content type (an XML ad response against a JSON bid). Never throws.
    const OtherAdServerHint = /ads\.twitch\.tv|amazon-adsystem\.com/i;
    const otherAdServerLoggedAt = new Map();
    function describeOtherAdServerRequest(url) {
        try {
            let raw = '';
            if (typeof url === 'string') { raw = url; }
            else if (typeof URL !== 'undefined' && url instanceof URL) { raw = url.href; }
            else if (typeof Request !== 'undefined' && url instanceof Request) { raw = url.url; }
            if (!raw || !OtherAdServerHint.test(raw)) { return ''; }
            const u = new URL(raw, location.href);
            const host = u.hostname.toLowerCase();
            if (u.protocol !== 'https:' || CsaiAdHost.test(host)) { return ''; }
            if (!(host === 'ads.twitch.tv' || host.endsWith('.ads.twitch.tv') || host.endsWith('.amazon-adsystem.com'))) { return ''; }
            const parts = u.pathname.split('/').filter(Boolean);
            const shown = parts.slice(0, 4).map((p) => /^[a-z0-9_.-]{1,24}$/i.test(p) && !/\d{6,}|[0-9a-f]{12,}/i.test(p) ? p : '*');
            if (parts.length > shown.length) { shown.push('*'); }
            const target = host + '/' + shown.join('/');
            const now = Date.now();
            if (now - (otherAdServerLoggedAt.get(target) || 0) < 600000) { return ''; }
            otherAdServerLoggedAt.delete(target);
            otherAdServerLoggedAt.set(target, now);
            if (otherAdServerLoggedAt.size > 32) { otherAdServerLoggedAt.delete(otherAdServerLoggedAt.keys().next().value); }
            return target;
        } catch {
            return '';
        }
    }
    function logOtherAdServerAnswer(target, transport, status, contentType) {
        try {
            const type = String(contentType || '').split(';')[0].trim().toLowerCase();
            const n = Math.trunc(Number(status) || 0);
            console.log('[AD DEBUG] Ad server ' + target + ' (' + transport + ') '
                + (n > 0 ? 'answered HTTP ' + n + (/^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,60}$/.test(type) ? ' (' + type + ')' : '') : 'failed before a response (blocked or network)')
                + (playerBufferState.inAdBreak ? ', during an ad break' : ''));
        } catch {}
    }
    // Replays (VODs) never reach the m3u8 path: their playlist comes from usher /vod/, not
    // /channel/hls/, so processM3U8 finds no streamInfo and returns it untouched, and the buffer
    // monitor gates on content.type === 'live'. So every vaft mechanism — strip, backup swap,
    // reload, gap seek — is inert on a replay. Replay ads are client-side only, requested from
    // the hosts below, which the fetch and XHR hooks already saw but only counted. On a replay
    // page those requests are failed like a network block and the player falls through to the
    // video. Live pages are never touched: the cheap pathname test below runs first, and the URL
    // is only parsed once it passes. From PR #265 (qrospars).
    const CsaiAdHost = /(^|\.)edge\.ads\.twitch\.tv$/;
    const CsaiAdHostHint = /edge\.ads\.twitch\.tv/i;// Pre-filter for csaiAdRequestUrl; see there.
    const VodAdRequestHosts = [CsaiAdHost, /(^|\.)amazon-adsystem\.com$/];
    // Host-exact, never a substring. 'https://example.com/t?r=edge.ads.twitch.tv' is not an ad
    // request, and counting one prints "vaft never saw this ad" about a stranger's URL — the same
    // loose-match class this file warns about for the GQL hook, left in the one place that only
    // logs. shouldBlockVodAdRequest below already parsed the host for the blocking decision; the
    // counter beside it was still guessing. Returns the normalised URL rather than a boolean so
    // the bp= type test runs on a string even when the caller passed a Request or a URL, which is
    // also what lets the XHR hook drop its `typeof url === 'string'` gate: an XHR opened with a
    // URL object was a real CSAI request that went uncounted.
    function csaiAdRequestUrl(url) {
        let raw = '';
        if (typeof url === 'string') { raw = url; }
        else if (typeof URL !== 'undefined' && url instanceof URL) { raw = url.href; }
        else if (typeof Request !== 'undefined' && url instanceof Request) { raw = url.url; }
        // Cheap necessary condition before the parse, the same shape as gqlHostHint and as
        // shouldBlockVodAdRequest's pathname test: the hostname can only end with the ad host if
        // the URL contains it, so a miss here is a definite miss. new URL() costs ~1.6us against
        // ~7ns for this test, and the hook runs on every fetch and every XHR open, so parsing
        // unconditionally made the common case 229x dearer for nothing. Case-insensitive because
        // EDGE.ADS.TWITCH.TV is a valid spelling of the host and lowercases to a match.
        if (!raw || !CsaiAdHostHint.test(raw)) { return ''; }
        try {
            const parsed = new URL(raw, document.location.href);
            return CsaiAdHost.test(parsed.hostname.toLowerCase()) ? parsed.href : '';
        } catch { return ''; }
    }
    // Which kind of CSAI request this is. bp= alone is not enough: on the directory and following
    // pages Twitch requests banner and browse-page video ads from the same host
    // (afmt=DIRECTORY_BANNER, afmt=OUTSTREAM_BROWSE_PAGE_VIDEO), and those carry bp=midroll too.
    // So every directory visit was logged as a midroll "vaft never saw", and it armed the playlist
    // capture, which put page-load polls into a capture of a break 35 minutes later. They are page
    // ads outside the player, told apart by format. No capture shows a player request's afmt, so
    // this excludes the known page formats rather than requiring a player one.
    function csaiAdType(csaiUrl) {
        const afmt = (/[?&]afmt=([A-Za-z0-9_]+)/.exec(csaiUrl) || [])[1] || '';
        if (/BANNER|OUTSTREAM/i.test(afmt)) {
            return 'page ad ' + afmt;
        }
        return csaiUrl.includes('bp=midroll') ? 'midroll' : csaiUrl.includes('bp=preroll') ? 'preroll' : 'unknown';
    }
    let csaiCaptureArmedAt = 0;// Rate limit for the CSAI capture arm (see countCsaiRequest)
    let vodAdBlockCount = 0;
    // Twitch is a single-page app, so the page type is checked per request, not at load.
    function shouldBlockVodAdRequest(url, transport) {
        if (DisableVodAdBlock) return false;
        // A replay page (/videos/<id>, /<channel>/v/<id>), or the embedded player showing one: the iframe other
        // sites embed is player.twitch.tv/?video=v<id>, whose path is / (68.5.141).
        const loc = document.location;
        if (!/^\/(videos\/\d+|[^/]+\/v\/\d+)/.test(loc.pathname)
            && !(loc.hostname === 'player.twitch.tv' && /[?&]video=v?\d+/.test(loc.search))) return false;
        let host = '';
        try { host = new URL(String(url), document.location.href).hostname.toLowerCase(); } catch { return false; }
        if (!VodAdRequestHosts.some((re) => re.test(host))) return false;
        const n = ++vodAdBlockCount;
        if (n === 1 || n % 10 === 0) {
            console.log('[AD DEBUG] Blocked replay (VOD) ad request (' + transport + ') #' + n + ' — ' + host);
        }
        return true;
    }
    let isActivelyStrippingAds = false;
    let localStorageHookFailed = false;
    const twitchWorkers = [];
    let cachedRootNode = null;// Cached #root DOM element (never changes in React SPAs)
    let cachedPlayerRootDiv = null;// Cached .video-player element
    // One-shot flags for overlay-hide logs. Twitch's React tree re-mounts SDA
    // wrappers and ad-break cards constantly during an ad break, so the
    // hide-and-log fires hundreds of times. Log the first occurrence of each
    // hide type per page load, then stay silent — the hide itself still runs
    // on every tick via dataset-based dedup.
    let loggedSdaHide = false;
    // Strings used to detect and handle conflicting Twitch worker overrides (e.g. TwitchNoSub)
    const workerStringConflicts = [
        'twitch',
        'isVariantA'// TwitchNoSub
    ];
    const workerStringReinsert = [
        'isVariantA',// TwitchNoSub (prior to (0.9))
        'besuper/',// TwitchNoSub (0.9)
        '${patch_url}'// TwitchNoSub (0.9.1)
    ];
    // Walk the Worker prototype chain and remove conflicting overrides
    function getCleanWorker(worker) {
        let root = null;
        let parent = null;
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringConflicts.some((x) => workerString.includes(x))) {
                if (parent !== null) {
                    // Foreign extension may have frozen Worker.prototype; per-link try-catch.
                    try { Object.setPrototypeOf(parent, Object.getPrototypeOf(proto)); } catch {}
                }
            } else {
                if (root === null) {
                    root = proto;
                }
                parent = proto;
            }
            proto = Object.getPrototypeOf(proto);
        }
        return root;
    }
    function getWorkersForReinsert(worker) {
        const result = [];
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringReinsert.some((x) => workerString.includes(x))) {
                result.push(proto);
            }
            proto = Object.getPrototypeOf(proto);
        }
        return result;
    }
    function reinsertWorkers(worker, reinsert) {
        let parent = worker;
        for (let i = 0; i < reinsert.length; i++) {
            // Per-link try-catch: foreign-frozen entry shouldn't abort the chain.
            try { Object.setPrototypeOf(reinsert[i], parent); } catch {}
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        const workerString = worker.toString();
        const hasConflict = workerStringConflicts.some((x) => workerString.includes(x));
        const hasReinsert = workerStringReinsert.some((x) => workerString.includes(x));
        if (hasConflict && !hasReinsert) {
            console.log('[AD DEBUG] Worker rejected — conflict string found: ' + workerStringConflicts.filter((x) => workerString.includes(x)).join(', '));
        }
        return !hasConflict || hasReinsert;
    }
    // Replace window.Worker to intercept Twitch's video worker and inject ad-blocking logic
    let injectedBlobUrl = null;
    let originalRevokeObjectURL = null;
    function hookWindowWorker() {
        // Prevent Twitch from revoking our injected worker blob URL
        if (!URL.revokeObjectURL.__tasMasked) {
            originalRevokeObjectURL = URL.revokeObjectURL;
            URL.revokeObjectURL = maskAsNative(function(url) {
                if (url === injectedBlobUrl) return;
                return originalRevokeObjectURL.call(this, url);
            }, 'revokeObjectURL');
            URL.revokeObjectURL.__tasMasked = true;
        }
        const reinsert = getWorkersForReinsert(window.Worker);
        const newWorker = class Worker extends (getCleanWorker(window.Worker) || window.Worker) {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    isTwitchWorker = new URL(twitchBlobUrl).origin.endsWith('.twitch.tv');
                } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Non-Twitch worker skipped: ' + twitchBlobUrl);
                    return;
                }
                // Pre-check: verify we can fetch the worker JS before injecting
                let prefetchedWorkerJs = null;
                // Timing probe (testing only): getWasmWorkerJs uses a SYNCHRONOUS XHR on the main
                // thread. Target is a blob: URL so it should be a memory read, but it runs inside
                // the Worker constructor while the player is starting. Measure before deciding
                // whether it is worth restructuring.
                const tSourceFetch = performance.now();
                const sourceWasCached = !!(getWasmWorkerJs.cache && getWasmWorkerJs.cache[twitchBlobUrl]);
                try { prefetchedWorkerJs = getWasmWorkerJs(twitchBlobUrl); } catch {}
                const sourceFetchMs = performance.now() - tSourceFetch;
                if (!prefetchedWorkerJs) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Failed to fetch worker JS — falling back to unmodified worker');
                    return;
                }
                // Blob already carries our hooks: re-injecting would install
                // hookWorkerFetch twice and double-process every m3u8 response.
                // Reuse it as-is, but still register below so its messages are heard.
                const alreadyHooked = prefetchedWorkerJs.includes('hookWorkerFetch');
                // Blob-build clock: 17 serialized functions (~112 KB) assembled per construction.
                // V8 ropes make the concatenation lazy, so the real cost is the flatten + Blob
                // copy at createObjectURL — which is why the clock spans both.
                const tBlobBuild = performance.now();
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${hasAdTags.toString()}
                    ${notifyAdComplete.toString()}
                    ${getMatchedAdSignifiers.toString()}
                    ${stripAdSegments.toString()}
                    ${videoCodecFamily.toString()}
                    ${absolutizePlaylistUris.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${describeVariant.toString()}
                    ${noteBackupCommit.toString()}
                    ${describeReleaseJump.toString()}
                    ${describeBackupSwitch.toString()}
                    ${markSourceSwitch.toString()}
                    ${describeLiveSequenceRenumber.toString()}
                    ${noteSignedOutBackupFailure.toString()}
                    ${isSameCodecVariant.toString()}
                    ${fetchWithTimeout.toString()}
                    ${removeClientSideAdSlotMarkers.toString()}
                    ${processM3U8.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${parseBackupCandidate.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getDeclaredAdWindow.toString()}
                    ${getLiveMarkerAdOver.toString()}
                    ${getHeldAdSegmentUrls.toString()}
                    ${earlyReleasePlaylist.toString()}
                    ${applyEarlyAdRelease.toString()}
                    ${reportUnmarkedAdSegments.toString()}
                    ${getPlaylistEdgeMs.toString()}
                    ${redactPlaylistForCapture.toString()}
                    ${capturePostPoll.toString()}
                    ${armCaptureForCsai.toString()}
                    ${capturePlaylistPoll.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    ${createStreamInfo.toString()}
                    const workerString = getWasmWorkerJs(${JSON.stringify(String(twitchBlobUrl))});
                    declareOptions(self);
                    ReloadPlayerAfterAd = ${ReloadPlayerAfterAd};
                    ReloadCooldownSeconds = ${ReloadCooldownSeconds};
                    DisableReloadCap = ${DisableReloadCap};
                    PinBackupPlayerType = ${PinBackupPlayerType};
                    EarlyReloadPollThreshold = ${EarlyReloadPollThreshold};
                    PreferLowQualityBackup = ${PreferLowQualityBackup};
                    FastAutoplayFirstTry = ${FastAutoplayFirstTry};
                    BackupSwapFirst = ${BackupSwapFirst};
                    DisableAdSpoofing = ${DisableAdSpoofing};
                    LiveMarkerBreakEnd = ${LiveMarkerBreakEnd};
                    EarlyAdRelease = ${EarlyAdRelease};
                    EarlyReleaseMinLive = ${EarlyReleaseMinLive};
                    EarlyReleaseSkipReload = ${EarlyReleaseSkipReload};
                    SameCodecBackup = ${SameCodecBackup};
                    BackupTokensSignedOut = ${BackupTokensSignedOut};
                    CapturePlaylists = ${CapturePlaylists};
                    ForceAccessTokenPlayerType = ${JSON.stringify(ForceAccessTokenPlayerType)};
                    GQLDeviceID = ${GQLDeviceID ? JSON.stringify(GQLDeviceID) : null};
                    AuthorizationHeader = ${AuthorizationHeader ? JSON.stringify(AuthorizationHeader) : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? JSON.stringify(ClientIntegrityHeader) : null};
                    ClientVersion = ${ClientVersion ? JSON.stringify(ClientVersion) : null};
                    ClientSession = ${ClientSession ? JSON.stringify(ClientSession) : null};
                    self.addEventListener('message', function(e) {
                        if (e.data.key == 'UpdateClientVersion') {
                            ClientVersion = e.data.value;
                        } else if (e.data.key == 'UpdateClientSession') {
                            ClientSession = e.data.value;
                        } else if (e.data.key == 'UpdateClientId') {
                            ClientID = e.data.value;
                        } else if (e.data.key == 'UpdateDeviceId') {
                            GQLDeviceID = e.data.value;
                        } else if (e.data.key == 'UpdateClientIntegrityHeader') {
                            ClientIntegrityHeader = e.data.value;
                        } else if (e.data.key == 'UpdateAuthorizationHeader') {
                            AuthorizationHeader = e.data.value;
                        } else if (e.data.key == 'ArmCapture') {
                            armCaptureForCsai();
                        } else if (e.data.key == 'ResetCaptureBudget') {
                            CaptureCount = 0;// tasCaptureFixture() ran: the polls are copied out, so the next break gets the whole budget
                        } else if (e.data.key == 'FetchResponse') {
                            const responseData = e.data.value;
                            if (pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject } = pendingFetchRequests.get(responseData.id);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error) {
                                    reject(new Error(responseData.error));
                                } else {
                                    // Create a Response object from the response data.
                                    // Response constructor only takes status/statusText/headers — url/redirected/type
                                    // must be defined on the instance. IVS WASM validates these (Spade/tracking
                                    // requests) and throws NetworkError if they're missing — TTV-AB v6.3.5 fix.
                                    // A null-body status (101/204/205/304) paired with a non-null body
                                    // makes the Response constructor throw — and a 304/204 relayed here
                                    // carries an empty-string ('') body (not null), which would throw and
                                    // hang the relayed fetch. Drop the body for those statuses.
                                    // Mirrors GosuDRM/TTV-AB v9.7.1 / v9.9.0.
                                    const _nullBodyStatus = responseData.status === 101 || responseData.status === 204 || responseData.status === 205 || responseData.status === 304;
                                    const response = new Response(_nullBodyStatus ? null : responseData.body, {
                                        status: responseData.status,
                                        statusText: responseData.statusText,
                                        headers: responseData.headers
                                    });
                                    try {
                                        Object.defineProperty(response, 'url', { value: responseData.url || '', configurable: true });
                                        Object.defineProperty(response, 'redirected', { value: !!responseData.redirected, configurable: true });
                                        Object.defineProperty(response, 'type', { value: responseData.type || 'basic', configurable: true });
                                    } catch {}
                                    resolve(response);
                                }
                            }
                        } else if (e.data.key == 'TriggeredPlayerReload') {
                            HasTriggeredPlayerReload = true;
                        } else if (e.data.key == 'ReloadSkipped') {
                            // Main thread refused the reload (player healthy) — clear the
                            // early-reload flags so we can re-fire if the player later stalls
                            let cleared = false;
                            for (const channel in StreamInfos) {
                                const si = StreamInfos[channel];
                                if (si && si.EarlyReloadTriggered) {
                                    si.EarlyReloadTriggered = false;
                                    si.EarlyReloadAwaitingResult = false;
                                    si.EarlyReloadCount = Math.max(0, (si.EarlyReloadCount || 0) - 1);
                                    cleared = true;
                                }
                            }
                            if (cleared) {
                                console.log('[AD DEBUG] Reload skipped by main thread (player healthy) — early reload state cleared, can retry');
                            }
                        } else if (e.data.key == 'SimulateAds') {
                            SimulatedAdsDepth = e.data.value;
                            console.log('SimulatedAdsDepth: ' + SimulatedAdsDepth);
                        } else if (e.data.key == 'AllSegmentsAreAdSegments') {
                            AllSegmentsAreAdSegments = !AllSegmentsAreAdSegments;
                            console.log('AllSegmentsAreAdSegments: ' + AllSegmentsAreAdSegments);
                        }
                    });
                    hookWorkerFetch();
                    // Guard the eval — malformed workerString shouldn't silently break
                    // Twitch's player logic without a diagnostic.
                    try { eval(workerString); } catch (e) { console.error('[AD DEBUG] Worker eval failed — Twitch player logic not loaded:', e); }
                `;
                if (alreadyHooked) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Worker already hooked — reusing without re-injection');
                } else {
                    console.log('[AD DEBUG] Worker intercepted — injecting ad-block hooks');
                    // Revoke previous blob URL to prevent memory accumulation across worker replacements
                    if (injectedBlobUrl && originalRevokeObjectURL) {
                        try { originalRevokeObjectURL.call(URL, injectedBlobUrl); } catch {}
                    }
                    injectedBlobUrl = URL.createObjectURL(new Blob([newBlobStr]));
                    console.log('[AD DEBUG] Worker injection timing — source fetch: ' + sourceFetchMs.toFixed(1)
                        + 'ms (' + (sourceWasCached ? 'cached' : 'sync XHR') + '), blob build+copy: '
                        + (performance.now() - tBlobBuild).toFixed(1) + 'ms, payload: '
                        + (newBlobStr.length / 1024).toFixed(0) + ' KB');
                    super(injectedBlobUrl, options);
                }
                twitchWorkers.length = 0;
                twitchWorkers.push(this);
                this.addEventListener('message', (e) => {
                    if (e.data.key == 'UpdateAdBlockBanner') {
                        playerBufferState.lastWorkerPollAt = Date.now();
                        updateAdblockBanner(e.data);
                        // Every backup type had ads this break, so the worker holds one (AllBackupsAdLadenAt). The stall reloads below read this: a reload opens a fresh session with its own ad.
                        playerBufferState.allBackupsAdLaden = !!(e.data.hasAds && e.data.allBackupsAdLaden);
                        if (!e.data.hasAds) { playerBufferState.loggedAdLadenStallSkip = false; }
                        // Track backup stream switches (start and end of ad break)
                        if (e.data.hasAds !== !!playerBufferState.inAdBreak) {
                            logAdBreakStall(!!e.data.hasAds);
                            if (e.data.hasAds) { playerBufferState.inAdNudges = 0; }
                            playerBufferState.lastBackupSwitchAt = Date.now();
                            // Reset position tracking on ad-end so the stream switch gap isn't detected as a jump
                            if (!e.data.hasAds) {
                                playerBufferState.position = 0;
                            }
                        }
                        playerBufferState.inAdBreak = !!e.data.hasAds;
                        // Clear drift catch-up when ads start — don't run 1.1x during ad handling
                        if (e.data.hasAds && (driftCatchUpInterval || driftCatchUpTimeout)) {
                            if (driftCatchUpInterval) { clearInterval(driftCatchUpInterval); driftCatchUpInterval = null; }
                            if (driftCatchUpTimeout) { clearTimeout(driftCatchUpTimeout); driftCatchUpTimeout = null; }
                            // Fall back to the element drift correction started on: both timers are
                            // cleared above, so a null here would leave the rate at DriftCorrectionRate
                            // with nothing left to clamp it.
                            try { const dv = getPlayerVideoElement() || driftVideoElement; if (dv) { dv.playbackRate = 1.0; } } catch {}
                            driftVideoElement = null;
                        }
                    } else if (e.data.key == 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false);
                    } else if (e.data.key == 'EarlyAdRelease') {
                        // Testing: did the player keep playing after the held ad block was dropped?
                        const ev = getPlayerVideoElement();
                        const t0 = ev ? ev.currentTime : NaN;
                        const reloadAt0 = playerBufferState.lastReloadAt;
                        setTimeout(() => {
                            const v = getPlayerVideoElement();
                            if (!v) { console.log('[AD DEBUG] Early release outcome: no player video element after 3s'); return; }
                            // A reload inside the window resets the playhead, so the difference would measure the reload, not the release.
                            if (playerBufferState.lastReloadAt !== reloadAt0) { console.log('[AD DEBUG] Early release outcome (' + e.data.source + '): not measured — the player reloaded within 3s (now ' + v.currentTime.toFixed(1) + 's, readyState ' + v.readyState + ', paused ' + v.paused + ')'); return; }
                            console.log('[AD DEBUG] Early release outcome (' + e.data.source + '): playhead ' + (Number.isFinite(t0) && v === ev ? 'advanced ' + (v.currentTime - t0).toFixed(1) + 's in 3s' : 'on a new element, now ' + v.currentTime.toFixed(1) + 's') + ', readyState ' + v.readyState + ', paused ' + v.paused + ', ' + describeLatencyForLog(v) + ', ' + describeBufferedForLog(v));
                            logAvOffset('3s after early release');
                            // Frozen in a hole with live data loaded past it: seek there now rather than leave the viewer on a
                            // still picture until the 4s skipped-reload check reloads. Same element only, and not after a reload.
                            const advanced = (Number.isFinite(t0) && v === ev) ? v.currentTime - t0 : NaN;
                            if (!DisableInAdGapSeek && advanced < 0.5) {
                                const gap = seekPastBufferGap(v) || nudgeStuckDecoder(v);
                                if (gap) {
                                    const what = gap.how === 'gap' ? 'gap seek' : 'decoder nudge';
                                    console.log('[AD DEBUG] Post-release ' + what + ' (' + e.data.source + ') — playhead frozen at ' + gap.from.toFixed(1) + 's (readyState ' + v.readyState + '); seeking ' + gap.skipped.toFixed(1) + 's ahead to ' + gap.to.toFixed(1) + 's' + (gap.how === 'gap' ? ', past a buffer gap' : ' inside buffered data, to restart decoding'));
                                    logRecoveryOutcome('Post-release ' + what, 3000);
                                }
                            }
                        }, 3000);// before the end-of-break reload, ~3 polls after the first release
                    } else if (e.data.key == 'EarlyReleaseReloadSkipped') {
                        // Testing: the worker skipped the end-of-break reload after a release. Keep that only
                        // while playback is moving; otherwise reload after all, as the worker would have.
                        const ev = getPlayerVideoElement();
                        const t0 = ev ? ev.currentTime : NaN;
                        // Decoded frames too: the playhead follows the audio clock, so it keeps moving when the video
                        // decoder has stalled on the backup-to-main splice the skipped reload would have flushed.
                        const readFrames = (el) => { try { return el && typeof el.getVideoPlaybackQuality === 'function' ? Number(el.getVideoPlaybackQuality().totalVideoFrames) : NaN; } catch { return NaN; } };
                        const f0 = isDocumentHidden() ? NaN : readFrames(ev);
                        const reloadAt0 = playerBufferState.lastReloadAt;
                        setTimeout(() => {
                            if (playerBufferState.lastReloadAt !== reloadAt0) { console.log('[AD DEBUG] Skipped-reload check: the player was reloaded by something else meanwhile'); return; }
                            const v = getPlayerVideoElement();
                            const advanced = (v && v === ev && Number.isFinite(t0)) ? v.currentTime - t0 : NaN;
                            const desc = v ? 'readyState ' + v.readyState + ', paused ' + v.paused + ', ' + (v.videoHeight || '?') + 'p, ' + describeLatencyForLog(v) + ', ' + describeBufferedForLog(v) : 'no video element';
                            const fromBackup = e.data.backup === 'main' ? ' (break ended on main, its ad blanked)' : e.data.backup ? ' (break was served from ' + e.data.backup + (e.data.backup === 'autoplay' ? ', 360p' : '') + ')' : '';
                            // The reload this replaces went through doTwitchPlayerTask, which reloads even a healthy
                            // player when it is more than 7s behind live, to reset latency. Keep that half too.
                            let behindLive = NaN;
                            try {
                                if (v && v.seekable && v.seekable.length > 0) {
                                    const lag = v.seekable.end(v.seekable.length - 1) - v.currentTime;
                                    if (Number.isFinite(lag) && lag >= 0 && lag < 3600) { behindLive = lag; }
                                }
                            } catch {}
                            const resumed = v && !v.paused && v.readyState >= 3 && advanced >= 2;
                            // A hidden page decodes no video by design, so frames count only when visible at both ends.
                            const frames = (v === ev && Number.isFinite(f0) && !isDocumentHidden()) ? readFrames(v) - f0 : NaN;
                            if (resumed && frames >= 0 && frames < 5) {
                                console.log('[AD DEBUG] Skipped-reload check: playhead advanced ' + advanced.toFixed(1) + 's but only ' + frames + ' video frame(s) decoded in 4s (audio playing, video frozen) — reloading after all (' + desc + ')' + fromBackup);
                                doTwitchPlayerTask(false, true, 'early', true);
                            } else if (resumed && behindLive > 7) {
                                console.log('[AD DEBUG] Skipped-reload check: playback resumed but ' + behindLive.toFixed(1) + 's behind live — reloading after all to reset latency (' + desc + ')' + fromBackup);
                                doTwitchPlayerTask(false, true, 'early');
                            } else if (resumed) {
                                playerBufferState.reloadSkippedAt = Date.now();
                                logAvOffset('~20s after the break, reload skipped', 16000);
                                logRecoveryOutcome('Skipped-reload follow-up', 16000);// ~20s after the break: did the kept skip stay good
                                console.log('[AD DEBUG] Skipped-reload check: playback resumed without it — playhead advanced ' + advanced.toFixed(1) + 's in 4s, ' + (Number.isFinite(frames) ? frames + ' frames, ' : '') + desc + (Number.isFinite(behindLive) ? ', ' + behindLive.toFixed(1) + 's behind live' : '') + fromBackup);
                            } else if (v && v.paused && playerBufferState.userPauseIntent) {
                                console.log('[AD DEBUG] Skipped-reload check: paused by the user, leaving it (' + desc + ')');
                            } else {
                                const notResumed = 'Skipped-reload check: playback did not resume (' + (Number.isFinite(advanced) ? 'advanced ' + advanced.toFixed(1) + 's in 4s, ' : '') + desc + ')' + fromBackup;
                                // A hole in the buffer is what a reload would get past; a seek gets past it without opening a new
                                // session. Reload only if there is no range ahead, or the seek does not get playback going.
                                const gap = DisableInAdGapSeek ? null : (seekPastBufferGap(v) || nudgeStuckDecoder(v));
                                if (!gap) {
                                    console.log('[AD DEBUG] ' + notResumed + ' — reloading after all');
                                    doTwitchPlayerTask(false, true, 'early');
                                } else {
                                    console.log('[AD DEBUG] ' + notResumed + ' — ' + (gap.how === 'gap' ? 'playhead in a buffer gap' : 'decoder stuck on buffered data') + ', seeking ' + gap.skipped.toFixed(1) + 's ahead to ' + gap.to.toFixed(1) + 's; reloading in 3s if still stalled');
                                    const reloadAt1 = playerBufferState.lastReloadAt;
                                    const f1 = isDocumentHidden() ? NaN : readFrames(v);
                                    setTimeout(() => {
                                        if (playerBufferState.lastReloadAt !== reloadAt1) { console.log('[AD DEBUG] Skipped-reload gap seek: the player was reloaded by something else meanwhile'); return; }
                                        const v2 = getPlayerVideoElement();
                                        const what = 'Skipped-reload ' + (gap.how === 'gap' ? 'gap seek' : 'decoder nudge');
                                        // Not judged, and not reloaded, in three cases (rrro0orrr/TwitchAdSolutions cfd5940): a new
                                        // break started (a reload then is a fresh session mid-break; the in-break recovery owns
                                        // the player), the element was replaced with no reload stamped (the baseline belongs to the
                                        // old one), or the video ended. No element at all still reloads below.
                                        if (playerBufferState.inAdBreak) { console.log('[AD DEBUG] ' + what + ': a new ad break started meanwhile — leaving the player to the in-break recovery'); return; }
                                        if (v2 && v2 !== v) { console.log('[AD DEBUG] ' + what + ': the video element was replaced meanwhile — not judging the new one against the old'); return; }
                                        if (v2 && v2.ended) { console.log('[AD DEBUG] ' + what + ': the video ended — leaving it'); return; }
                                        const adv = (v2 && v2 === v) ? v2.currentTime - gap.to : NaN;
                                        const fr = (v2 && v2 === v && Number.isFinite(f1) && !isDocumentHidden()) ? readFrames(v2) - f1 : NaN;
                                        const desc2 = v2 ? 'readyState ' + v2.readyState + ', paused ' + v2.paused + ', ' + (v2.videoHeight || '?') + 'p, ' + describeBufferedForLog(v2) : 'no video element';
                                        const moving = v2 && v2 === v && !v2.paused && v2.readyState >= 3 && adv >= 1;
                                        if (moving && !(fr >= 0 && fr < 3)) {
                                            playerBufferState.reloadSkippedAt = Date.now();
                                            logAvOffset('~20s after the break, reload skipped', 16000);
                                            logRecoveryOutcome('Skipped-reload follow-up', 16000);
                                            console.log('[AD DEBUG] Skipped-reload ' + (gap.how === 'gap' ? 'gap seek' : 'decoder nudge') + ': playback resumed — playhead advanced ' + adv.toFixed(1) + 's in 3s, ' + (Number.isFinite(fr) ? fr + ' frames, ' : '') + desc2);
                                        } else if (v2 && v2.paused && playerBufferState.userPauseIntent) {
                                            console.log('[AD DEBUG] Skipped-reload gap seek: paused by the user, leaving it (' + desc2 + ')');
                                        } else {
                                            // Moving without frames is the frozen decoder, which the healthy skip would pass.
                                            console.log('[AD DEBUG] Skipped-reload ' + (gap.how === 'gap' ? 'gap seek' : 'decoder nudge') + ': still stalled (' + (Number.isFinite(adv) ? 'advanced ' + adv.toFixed(1) + 's in 3s, ' : '') + (Number.isFinite(fr) ? fr + ' frames, ' : '') + desc2 + ') — reloading after all');
                                            if (moving) { doTwitchPlayerTask(false, true, 'early', true); } else { doTwitchPlayerTask(false, true, 'early'); }
                                        }
                                    }, 3000);
                                }
                            }
                        }, 4000);
                    } else if (e.data.key == 'ReloadPlayer') {
                        doTwitchPlayerTask(false, true, e.data.kind);
                    } else if (e.data.key == 'CapturePlaylist') {
                        // MAIN thread, not the worker. This branch spent eleven versions inside
                        // the blob's own self.addEventListener('message') -- the main->worker
                        // inbox -- where the worker's postMessage could never reach it and
                        // `window` does not exist anyway. The worker sent 80 polls a session and
                        // every one was silently dropped: tasCaptureFixture() returned null, the
                        // 'armed' line never appeared, and nothing threw, because the send
                        // succeeded and only the receipt was missing. Broken since v68.5.32.
                        const cap = window.__tasCapture || (window.__tasCapture = []);
                        // The first poll after a dump starts a new capture: the dumped polls go, and the
                        // worker's budget was reset with the dump. Until then a repeat dump returns the same fixture.
                        if (window.__tasCaptureDumped) {
                            window.__tasCaptureDumped = false;
                            cap.length = 0;
                            // The worker goes on posting the dumped break's trailing polls, so "armed" would
                            // announce a break that is not there: it waits for the next ad-laden poll instead.
                            window.__tasCaptureQuietUntilAd = true;
                        }
                        cap.push(e.data.value);
                        const capAnnounce = window.__tasCaptureQuietUntilAd ? !!(e.data.value && e.data.value.rawHasAds) : cap.length === 1;
                        if (capAnnounce) {
                            window.__tasCaptureQuietUntilAd = false;
                            console.log('[AD DEBUG] Playlist capture armed — polls are accumulating in window.__tasCapture; dump with copy(JSON.stringify(window.tasCaptureFixture()))');
                        }
                    }
                });
                this.addEventListener('message', async event => {
                    if (event.data.key == 'FetchRequest') {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest);
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
                // IVS WASM error handling — the worker can fire a RuntimeError (e.g. "indirect
                // call signature mismatch", "index out of bounds") from inside Amazon's compiled
                // WASM. An `error` event is NOT a death certificate: field logs show the same
                // worker blob continuing to serve playlists afterwards, and reloading on the event
                // interrupts a stream that was still playing (the bug TTV-AB fixed in 28.0.2).
                // One crash also fires several error events — the per-worker `crashed` flag
                // collapses the burst, and is cleared again if the worker turns out to be fine, so
                // a single benign error cannot disable detection for the rest of the page load.
                // So: record it, then WATCH. Two independent liveness signals, either of which
                // means "leave the stream alone": the worker is still polling m3u8s
                // (lastWorkerPollAt, maintained from its banner messages), or the playhead is
                // still advancing. A reload fired by anything else in the meantime also counts —
                // something already acted. Only a worker that has gone quiet on every signal gets
                // a hard reload. playerBufferState survives reloads, so ivsCrashTimes still caps
                // real instability at 3 in 60s regardless of what each watch decides.
                let crashed = false;
                this.addEventListener('error', (e) => {
                    if (crashed) return;
                    crashed = true;
                    const now = Date.now();
                    const crashTimes = (playerBufferState.ivsCrashTimes = (playerBufferState.ivsCrashTimes || []).filter(t => now - t < 60000));
                    crashTimes.push(now);
                    const msg = (e && e.message) || 'unknown error';
                    // Time since our own last reload, on every line: a crash seconds after a
                    // player rebuild implicates the MediaSource teardown, one far from any reload
                    // implicates Amazon's WASM, and the two call for different fixes.
                    const sinceReload = playerBufferState.lastReloadAt ? now - playerBufferState.lastReloadAt : Infinity;
                    const when = Number.isFinite(sinceReload)
                        ? ' — ' + (sinceReload / 1000).toFixed(1) + 's after a reload'
                        : ' — no reload yet this session';
                    if (crashTimes.length >= 3) {
                        // Re-arm even here, or the window can never expire for this worker and
                        // recovery would stay paused for the rest of the page load.
                        crashed = false;
                        console.log('[AD DEBUG] IVS WASM worker error: ' + msg + when + ' — ' + crashTimes.length + ' in 60s; auto-recovery paused (Amazon IVS-side instability — reloading is not helping)');
                        return;
                    }
                    const pollAtError = playerBufferState.lastWorkerPollAt || 0;
                    let posAtError = -1;
                    try { const v = getPlayerVideoElement(); if (v) { posAtError = v.currentTime; } } catch {}
                    console.log('[AD DEBUG] IVS WASM worker error: ' + msg + when + ' — watching 5s before deciding; an error is not necessarily fatal (' + crashTimes.length + '/3 in 60s)');
                    setTimeout(() => {
                        try {
                            const polled = (playerBufferState.lastWorkerPollAt || 0) > pollAtError;
                            let advanced = false;
                            try { const v = getPlayerVideoElement(); advanced = !!(v && posAtError >= 0 && v.currentTime > posAtError + 0.5); } catch {}
                            const reloadedSince = !!(playerBufferState.lastReloadAt && playerBufferState.lastReloadAt > now);
                            if (polled || advanced || reloadedSince) {
                                console.log('[AD DEBUG] IVS WASM worker error — no reload needed ('
                                    + (polled ? 'playlists still arriving' : advanced ? 'playhead still advancing' : 'a reload already fired')
                                    + '); the worker kept working');
                                return;
                            }
                            console.log('[AD DEBUG] IVS WASM worker error — no playlist or playback activity for 5s; triggering hard reload to recover');
                            doTwitchPlayerTask(false, true, 'early');
                        } catch (err) {
                            console.log('[AD DEBUG] Worker crash recovery failed: ' + err.message);
                        } finally {
                            // Re-arm on every outcome. The latch only has to outlive one crash's
                            // burst of error events, and 5s does that comfortably; keeping it set
                            // would mean a single worker contributes at most one crash to the
                            // 60s window, which is what the cap counts.
                            crashed = false;
                        }
                    }, 5000);
                });
            }
        };
        let workerInstance = reinsertWorkers(newWorker, reinsert);
        Object.defineProperty(window, 'Worker', {
            get: function() {
                return workerInstance;
            },
            set: function(value) {
                if (isValidWorker(value)) {
                    workerInstance = value;
                } else {
                    console.log('Attempt to set twitch worker denied');
                }
            }
        });
    }
    // Memoized per blob URL. The XHR below is SYNCHRONOUS and runs inside the Worker
    // constructor, so re-reading a URL we already have blocks the main thread for nothing.
    // Ported from the release scripts, where it has shipped since 2026-04: without it the
    // v678 injection-timing probe measures a cost the release path does not pay, and the
    // probe's cached/sync-XHR label can never report 'cached'.
    function getWasmWorkerJs(twitchBlobUrl) {
        if (!getWasmWorkerJs.cache) {
            getWasmWorkerJs.cache = Object.create(null);
        }
        if (getWasmWorkerJs.cache[twitchBlobUrl]) {
            return getWasmWorkerJs.cache[twitchBlobUrl];
        }
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType("text/javascript");
        req.send();
        const text = req.responseText;
        getWasmWorkerJs.cache[twitchBlobUrl] = text;
        return text;
    }
    // Hook fetch() in the worker scope to intercept m3u8 playlist requests and ad segments
    function hookWorkerFetch() {
        console.log('[AD DEBUG] hookWorkerFetch (vaft)');
        const BLANK_MP4 = new Blob([Uint8Array.from(atob('AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA'), c => c.charCodeAt(0))], {type: 'video/mp4'});
        const realFetch = fetch;
        // processAfter is async and was called without its promise: a throw in processM3U8 (or
        // anything after it) left the playlist Promise below unsettled, so the player's request
        // hung -- v68.5.34's ReferenceError became a loading screen and then error #2000 that way.
        // Each playlist site now processes a clone and, if that rejects, serves the untouched
        // response: playback continues, at worst with an ad for that poll, rather than hanging or
        // failing the request. Counter-deduped (first, then every 30th with the total), since a
        // throw that recurs does so on every poll. (rrro0orrr/TwitchAdSolutions 828c5b5, f34b7d2.)
        let playlistProcessingFailures = 0;
        const servePlaylistUnmodified = function(err, response, resolve, reject) {
            // The player aborting its own request (quality switch, reload) errors the body read too.
            // That is not a processing failure: reject with it, as a plain fetch would, and log nothing.
            if (err && err.name === 'AbortError') { reject(err); return; }
            playlistProcessingFailures++;
            if (playlistProcessingFailures === 1 || playlistProcessingFailures % 30 === 0) {
                console.log('[AD DEBUG] Playlist processing failed, served it unmodified so playback continues: ' + (err && err.message ? err.message : err) + ' | ' + playlistProcessingFailures + ' this session');
            }
            resolve(response);
        };
        let enhancedBlankSkipCount = 0;
        fetch = async function(url, options) {
            if (typeof url === 'string') {
                const adCacheEntry = AdSegmentCache.get(url);
                if (adCacheEntry !== undefined) {
                    if (adCacheEntry.enh) {
                        // BLANK_MP4 is AVC — feeding it to an HEVC/AV1 decoder is a hard
                        // decode error (error 4000). A 403 is the lesser evil whether or not
                        // a swap reload is coming (no-swap paths exist: enhanced-only masters,
                        // SkipPlayerReloadOnHevc): the player treats it as a network error and
                        // stalls into buffer-monitor recovery instead of a decoder teardown
                        // (TTV-AB 13.2.3/13.2.4: no fabricated media to an enhanced player).
                        // Log the first block, then every 50th with a running total: a bare
                        // once-per-session latch hides how often this path actually fires.
                        enhancedBlankSkipCount++;
                        if (enhancedBlankSkipCount === 1 || enhancedBlankSkipCount % 50 === 0) {
                            console.log('[AD DEBUG] Ad segment on enhanced-codec (HEVC/AV1) playlist — blocking with 403 instead of AVC blank injection (error-4000 guard), count: ' + enhancedBlankSkipCount);
                        }
                        return new Response('', { status: 403, statusText: 'ad segment blocked' });
                    }
                    return new Response(BLANK_MP4);
                }
                url = url.trimEnd();
                if (url.endsWith('m3u8')) {
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                const rawText = await response.text();
                                const processedText = markSourceSwitch(StreamInfosByUrl[url], removeClientSideAdSlotMarkers(await processM3U8(url, rawText, realFetch)));
                                if (CapturePlaylists) {
                                    // Report a failure once instead of swallowing it. A bare
                                    // `catch {}` here is exactly how v68.5.35's missing blob entry
                                    // stayed invisible: capturePlaylistPoll threw ReferenceError on
                                    // every poll and the only symptom was "Nothing captured", with
                                    // no indication that anything had gone wrong at all.
                                    try {
                                        capturePlaylistPoll(url, rawText, processedText);
                                    } catch (err) {
                                        if (!CaptureFailed) {
                                            CaptureFailed = true;
                                            console.log('[AD DEBUG] Playlist capture FAILED — ' + (err && err.message ? err.message : err) + ' (capture is off for this session; the rest of the script is unaffected)');
                                        }
                                    }
                                }
                                resolve(new Response(processedText));
                            } else {
                                resolve(response);
                            }
                        };
                        realFetch(url, options).then(function(response) {
                            return processAfter(response.clone())['catch'](function(err) {
                                servePlaylistUnmodified(err, response, resolve, reject);
                            });
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                } else if (url.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = url.includes('/api/v2/');
                    const parsedUrl = new URL(url);
                    const channelName = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                    if (ForceAccessTokenPlayerType) {
                        // parent_domains is used to determine if the player is embeded and stripping it gets rid of fake ads
                        parsedUrl.searchParams.delete('parent_domains');
                        url = parsedUrl.toString();
                    }
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status == 200) {
                                const encodingsM3u8 = await response.text();
                                const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                                let streamInfo = StreamInfos[channelName];
                                if (streamInfo != null && streamInfo.EncodingsM3U8 != null) {
                                    // Timeout AND a local catch. This probe runs on every master-playlist
                                    // request and sits inside processAfter, an async function invoked with
                                    // no catch — an unhandled rejection here leaves the master Promise
                                    // unsettled and hangs the player's m3u8 fetch rather than failing it.
                                    // A timeout is treated as the non-200 it replaces: no answer means
                                    // assume the cached encodings are dead and rebuild from this master.
                                    let cachedEncodingsAlive = false;
                                    try {
                                        const probeUrl = streamInfo.EncodingsM3U8.match(/^https:.*\.m3u8$/m)?.[0];
                                        const probeResponse = await fetchWithTimeout(realFetch, probeUrl, 8000, 'Cached encodings probe');
                                        cachedEncodingsAlive = probeResponse.status === 200;
                                        // Only the status is wanted, so release the body stream rather than leave a full
                                        // master playlist unconsumed on every master request — an unread body is held
                                        // until GC and keeps its connection from being reused.
                                        try { probeResponse.body?.cancel()?.catch?.(() => {}); } catch {}
                                    } catch {}
                                    if (!cachedEncodingsAlive) {
                                        // The cached encodings are dead (the stream probably restarted)
                                        streamInfo = null;
                                    }
                                }
                                if (streamInfo == null || streamInfo.EncodingsM3U8 == null) {
                                    console.log('[AD DEBUG] New stream session — channel: ' + channelName + ', API: ' + (V2API ? 'v2' : 'v1'));
                                    StreamInfos[channelName] = streamInfo = createStreamInfo(channelName, encodingsM3u8, parsedUrl.search);
                                    const lines = encodingsM3u8.split(/\r?\n/);
                                    for (let i = 0; i < lines.length - 1; i++) {
                                        // Accept v2 API variant URLs (raw CDN URLs without '.m3u8').
                                        const nextLine = lines[i + 1]?.trim();
                                        if (lines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                                            const attributes = parseAttributes(lines[i]);
                                            const resolution = attributes['RESOLUTION'];
                                            if (resolution) {
                                                const resolutionInfo = {
                                                    Resolution: resolution,
                                                    FrameRate: attributes['FRAME-RATE'],
                                                    // || '' like the three below: CODECS is optional on a STREAM-INF line,
                                                    // and this entry is pushed whenever RESOLUTION is present. Leaving it
                                                    // undefined is what let a direct .startsWith() reader throw and hang the
                                                    // master-playlist fetch. Keep every field in this object string-valued.
                                                    Codecs: attributes['CODECS'] || '',
                                                    Audio: attributes['AUDIO'] || '',
                                                    Video: attributes['VIDEO'] || '',
                                                    Subtitles: attributes['SUBTITLES'] || '',
                                                    Url: lines[i + 1]
                                                };
                                                streamInfo.Urls[lines[i + 1]] = resolutionInfo;
                                                streamInfo.ResolutionList.push(resolutionInfo);
                                            }
                                            StreamInfosByUrl[lines[i + 1]] = streamInfo;
                                        }
                                    }
                                    if (streamInfo.ResolutionList.length === 0) {
                                        console.log('[AD DEBUG] No resolutions parsed from encodings m3u8 — Twitch may have changed the format');
                                    }
                                    // Codec-safe swap-target pool = AVC (H.264) only. Mirrors TTV-AB v12.0.9 /
                                    // parser.ts _isEnhancedCodecString: AV1 ('av0*') is an "enhanced" codec that can go
                                    // BLACK for the whole ad break on some browsers/hardware (GosuDRM/TTV-AB #47), exactly
                                    // like HEVC — so AV1 must NOT be a swap target. If a stream has no AVC at all
                                    // (enhanced-only), this list is empty and the swap below simply doesn't fire — we leave
                                    // the stream untouched, matching TTV-AB's all-enhanced short-circuit.
                                    const decodableResolutionList = streamInfo.ResolutionList.filter((element) => videoCodecFamily(element.Codecs) === 'avc');
                                    // Fire when ANY enhanced variant (HEVC or AV1) is present and we have a decodable (AVC)
                                    // target. Adding av0 here fixes native-AV1 streams that previously never triggered a
                                    // swap and played AV1 straight into the ad-break black screen.
                                    if (AlwaysReloadPlayerOnAd || (decodableResolutionList.length > 0 && streamInfo.ResolutionList.some((element) => { const f = videoCodecFamily(element.Codecs); return f === 'hevc' || f === 'av1'; }) && !SkipPlayerReloadOnHevc)) {
                                        const replaceOrAppendStreamInfAttr = (line, key, value) => {
                                            if (typeof value !== 'string' || !value) return line;
                                            const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                                            const next = key + '="' + escaped + '"';
                                            const pattern = new RegExp('(^|,)' + key + '=("[^"]*"|[^,]*)');
                                            return pattern.test(line) ? line.replace(pattern, '$1' + next) : line + ',' + next;
                                        };
                                        if (decodableResolutionList.length > 0) {
                                            for (let i = 0; i < lines.length - 1; i++) {
                                                if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
                                                    const resSettings = parseAttributes(lines[i].substring(lines[i].indexOf(':') + 1));
                                                    const codecsKey = 'CODECS';
                                                    const lineFamily = videoCodecFamily(resSettings[codecsKey]);
                                                    if (lineFamily === 'hevc' || lineFamily === 'av1') {
                                                        const oldResolution = resSettings['RESOLUTION'];
                                                        // RESOLUTION is optional on a STREAM-INF line, exactly like CODECS was (v68.5.6). The
                                                        // ResolutionList build site skips a variant without it; this rewrite loop dereferenced it
                                                        // straight away. A throw here lands in processAfter — an async function invoked with no
                                                        // catch — so the master-playlist Promise never settles and the player's m3u8 fetch hangs
                                                        // rather than failing. Skipping the line leaves it unmodified, as for a non-enhanced variant.
                                                        if (typeof oldResolution !== 'string') { continue; }
                                                        const [targetWidth, targetHeight] = oldResolution.split('x').map(Number);
                                                        if (!Number.isFinite(targetWidth) || !Number.isFinite(targetHeight)) { continue; }
                                                        const newResolutionInfo = decodableResolutionList.sort((a, b) => {
                                                            // TODO: Take into account 'Frame-Rate' when sorting (i.e. 1080p60 vs 1080p30)
                                                            const [streamWidthA, streamHeightA] = a.Resolution.split('x').map(Number);
                                                            const [streamWidthB, streamHeightB] = b.Resolution.split('x').map(Number);
                                                            return Math.abs((streamWidthA * streamHeightA) - (targetWidth * targetHeight)) - Math.abs((streamWidthB * streamHeightB) - (targetWidth * targetHeight));
                                                        })[0];
                                                        console.log('ModifiedM3U8 swap ' + resSettings[codecsKey] + ' to ' + newResolutionInfo.Codecs + ' oldRes:' + oldResolution + ' newRes:' + newResolutionInfo.Resolution);
                                                        lines[i] = lines[i].replace(/CODECS="[^"]+"/, `CODECS="${newResolutionInfo.Codecs}"`);
                                                        lines[i] = replaceOrAppendStreamInfAttr(lines[i], 'AUDIO', newResolutionInfo.Audio);
                                                        lines[i] = replaceOrAppendStreamInfAttr(lines[i], 'VIDEO', newResolutionInfo.Video);
                                                        lines[i] = replaceOrAppendStreamInfAttr(lines[i], 'SUBTITLES', newResolutionInfo.Subtitles);
                                                        lines[i + 1] = newResolutionInfo.Url + ' '.repeat(i + 1);// The stream doesn't load unless each url line is unique
                                                    }
                                                }
                                            }
                                        }
                                        if (decodableResolutionList.length > 0 || AlwaysReloadPlayerOnAd) {
                                            streamInfo.ModifiedM3U8 = lines.join('\n');
                                        }
                                    }
                                }
                                // Note: do NOT set streamInfo.LastPlayerReload here. It was previously
                                // set unconditionally on new stream session creation, which caused the
                                // first end-of-break reload of every new channel to be blocked by
                                // cooldown — the cooldown check treated the session-creation timestamp
                                // as a recent reload, even though no reload had actually occurred.
                                resolve(new Response(replaceServerTimeInM3u8(streamInfo.IsUsingModifiedM3U8 ? streamInfo.ModifiedM3U8 : streamInfo.EncodingsM3U8, serverTime)));
                            } else {
                                resolve(response);
                            }
                        };
                        realFetch(url, options).then(function(response) {
                            return processAfter(response.clone())['catch'](function(err) {
                                servePlaylistUnmodified(err, response, resolve, reject);
                            });
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                }
            }
            return realFetch.apply(this, arguments);
        };
    }
    // Everything the stitched-ad DATERANGEs declare about this break, in the playlist's OWN time
    // base. Twitch gives START-DATE and DURATION per stitched ad, so the ad's real end is known
    // rather than guessed — the v68.5.33 log stopped inventing podLength * 30 using this, and the
    // end timestamp makes the post-ad tail measurable.
    // [,:]DURATION= on purpose: it keeps HLS's own PLANNED-DURATION= out, where the preceding
    // character is '-'.
    // Serialized into the worker blob — no outer-scope references.
    function getDeclaredAdWindow(textStr) {
        let seconds = 0;
        let ads = 0;
        let endMs = 0;
        let podEndMs = 0;
        let podSeconds = 0;
        const starts = [];
        let lastAdStartMs = 0;
        const liveStarts = [];
        if (typeof textStr !== 'string') {
            return { seconds: 0, ads: 0, endMs: 0, starts: [], podEndMs: 0, podSeconds: 0, liveResumeMs: 0 };
        }
        for (const line of textStr.split('\n')) {
            // Twitch marks every content switch with a twitch-stream-source DATERANGE: the ad's
            // own source when it starts, and STREAM-SOURCE="live" at the exact millisecond the
            // last ad ends (equal to START-DATE + DURATION on every committed fixture that runs
            // that far). Collected here and resolved against the ads below.
            if (line.indexOf('CLASS="twitch-stream-source"') !== -1) {
                if (line.indexOf('STREAM-SOURCE="live"') !== -1) {
                    const lm = line.match(/START-DATE="([^"]+)"/);
                    const lms = lm ? Date.parse(lm[1]) : NaN;
                    if (Number.isFinite(lms)) { liveStarts.push(lms); }
                }
                continue;
            }
            if (line.indexOf('CLASS="twitch-stitched-ad"') === -1) { continue; }
            const dm = line.match(/[,:]DURATION=([0-9.]+)/);
            if (!dm) { continue; }
            const dv = parseFloat(dm[1]);
            if (!Number.isFinite(dv) || dv <= 0) { continue; }
            seconds += dv;
            ads++;
            const sm = line.match(/START-DATE="([^"]+)"/);
            if (sm) {
                const startMs = Date.parse(sm[1]);
                if (Number.isFinite(startMs)) {
                    lastAdStartMs = Math.max(lastAdStartMs, startMs);
                    endMs = Math.max(endMs, startMs + dv * 1000);
                    // START-DATE identifies the ad — distinct ads start at distinct times.
                    // The caller unions these across the whole break, because `ads` above
                    // counts one window and a pod is disclosed one ad per poll: a single
                    // window says nothing about how much of the pod was ever marked.
                    starts.push(sm[1]);
                    // Twitch declares the WHOLE pod's length here, and we were never reading
                    // it: `seconds` above sums only the ads currently marked, which is one of
                    // five on a real midroll, so the tail was measured against a fifth of the
                    // pod. Confirmed on both captures (POD-LENGTH 1 / FILLED 30s, POD-LENGTH 5
                    // / FILLED 150s) and against a field log whose 3-ad pod ran 88.0s.
                    // This is NOT the podLength * 30 that v68.5.33 removed: that 30 was ours,
                    // this is Twitch's own number. Requires POD-POSITION=0, because the pod's
                    // start is that ad's START-DATE and deriving it from a later position would
                    // mean inventing a per-ad length -- exactly what v68.5.33 took out. Only
                    // position 0 has ever been seen marked, so the other case is unmeasured.
                    const pp = line.match(/POD-POSITION="(\d+)"/);
                    const fd = line.match(/POD-FILLED-DURATION="([0-9.]+)"/);
                    if (pp && pp[1] === '0' && fd) {
                        const fdv = parseFloat(fd[1]);
                        if (Number.isFinite(fdv) && fdv > 0 && startMs + fdv * 1000 > podEndMs) {
                            podEndMs = startMs + fdv * 1000;
                            podSeconds = fdv;
                        }
                    }
                }
            }
        }
        // The playlist's return to live: the earliest "live" source that starts after the LAST
        // ad does. Strictly after, so the session's own "live" source from before the break
        // never counts, and a later ad in the same window supersedes an earlier return. This
        // says the playlist is live again, not that the break is over: a pod can continue
        // client-side after its stitched ads.
        let liveResumeMs = 0;
        for (const ls of liveStarts) {
            if (lastAdStartMs > 0 && ls > lastAdStartMs && (liveResumeMs === 0 || ls < liveResumeMs)) {
                liveResumeMs = ls;
            }
        }
        return { seconds: seconds, ads: ads, endMs: endMs, starts: starts,
                 podEndMs: podEndMs, podSeconds: podSeconds, liveResumeMs: liveResumeMs };
    }
    // The playlist's leading edge in the same time base as START-DATE: the last
    // #EXT-X-PROGRAM-DATE-TIME, which advances one segment per poll. Deliberately NOT the
    // `timestamp` DATERANGE's X-SERVER-TIME — that is the pod's creation time and does not move
    // between polls (identical in polls 1 and 6 of the captured fixture), so it cannot serve as a
    // clock. And deliberately not Date.now(): this file already carries getServerTimeFromM3u8
    // because client and server clocks disagree, so a measurement that mixes them is worthless.
    // Serialized into the worker blob — no outer-scope references.
    // Whether the playlist itself proves its stitched ads are over: Twitch's twitch-stream-source
    // "live" DATERANGE starts after the last ad (getDeclaredAdWindow returns 0 for it once a later ad
    // is announced), and at least minTrailingLive live segments follow the held ad block, so a player
    // handed this playlist starts in live content rather than inside the ad. Twitch holds the ad
    // block in the window for ~15 polls after that marker; this is what lets a break end on it.
    function getLiveMarkerAdOver(textStr, minTrailingLive) {
        const liveResumeMs = getDeclaredAdWindow(textStr).liveResumeMs || 0;
        let trailingLive = 0;
        if (liveResumeMs > 0) {
            const lines = textStr.split('\n');
            for (let i = lines.length - 1; i >= 0; i--) {
                if (!lines[i].startsWith('#EXTINF')) continue;
                if (!lines[i].includes(',live')) break;
                trailingLive++;
            }
        }
        return { over: liveResumeMs > 0 && trailingLive >= minTrailingLive, liveResumeMs: liveResumeMs, trailingLive: trailingLive };
    }
    // URLs of every segment not labelled live. A Twitch segment's EXTINF title is `live` or the ad's
    // creative (`DCM|...`, `Amazon|...`). Twitch can drop the ad's DATERANGE while some of its
    // segments are still in the window, so they can outlive the marker hasAdTags looks for.
    function getHeldAdSegmentUrls(textStr) {
        const lines = textStr.split('\n');
        const urls = [];
        for (let i = 0; i < lines.length - 1; i++) {
            if (lines[i].startsWith('#EXTINF') && !lines[i].includes(',live')) {
                urls.push(lines[i + 1].trim());
            }
        }
        return urls;
    }
    // EarlyAdRelease (testing, opt-in): release a held ad block the way Twitch does a few polls
    // later. After the last ad Twitch keeps MEDIA-SEQUENCE frozen with the ad block at the front of
    // the window while live content queues behind it, then drops the block in one step. This drops
    // every segment before the trailing live run once `minLive` live segments follow an ad segment,
    // and raises MEDIA-SEQUENCE by the number dropped, so each kept segment keeps the number it
    // already has (checked against Twitch's own post-release playlists on every committed fixture).
    // Returns null when there is no held block to drop. Serialized into the worker blob.
    function earlyReleasePlaylist(textStr, minLive) {
        if (typeof textStr !== 'string' || textStr.indexOf('#EXTINF') === -1) { return null; }
        const lines = textStr.split('\n');
        const segs = [];
        let blockStart = -1;
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME') || (l.startsWith('#EXT-X-DISCONTINUITY') && !l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE'))) {
                if (blockStart === -1) { blockStart = i; }
            } else if (l.startsWith('#EXTINF')) {
                segs.push({ start: blockStart === -1 ? i : blockStart, live: l.includes(',live'), secs: parseFloat(l.slice(8)) || 0 });
                blockStart = -1;
            }
        }
        let firstTrailingLive = segs.length;
        while (firstTrailingLive > 0 && segs[firstTrailingLive - 1].live) { firstTrailingLive--; }
        const trailingLive = segs.length - firstTrailingLive;
        if (firstTrailingLive === 0 || trailingLive < minLive) { return null; }
        const seqMatch = textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
        if (!seqMatch) { return null; }
        const dropped = firstTrailingLive;
        let droppedSecs = 0;
        for (let k = 0; k < dropped; k++) { droppedSecs += segs[k].secs; }
        const keepFrom = segs[firstTrailingLive].start;
        const firstSegLine = segs[0].start;
        const out = [];
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (i < firstSegLine) {
                if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { out.push('#EXT-X-MEDIA-SEQUENCE:' + (Number(seqMatch[1]) + dropped)); continue; }
                if (l.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) {
                    const elapsed = parseFloat(l.slice(27));
                    out.push(Number.isFinite(elapsed) ? '#EXT-X-TWITCH-ELAPSED-SECS:' + Number((elapsed + droppedSecs).toFixed(3)) : l);
                    continue;
                }
                if (l.startsWith('#EXT-X-START:')) { continue; }
                if (l.startsWith('#EXT-X-DATERANGE') && /CLASS="twitch-(stitched-ad|ad-quartile|maf-ad)"/.test(l)) { continue; }
                if (l.startsWith('#EXT-X-DATERANGE') && l.includes('CLASS="twitch-stream-source"') && !l.includes('STREAM-SOURCE="live"')) { continue; }
                out.push(l);
            } else if (i < keepFrom) {
                if (l.startsWith('#EXT-X-DATERANGE') && l.includes('STREAM-SOURCE="live"')) { out.push(l); }
            } else {
                if (l.startsWith('#EXT-X-DISCONTINUITY') || l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE')) { continue; }
                out.push(l);
            }
        }
        return { text: out.join('\n'), dropped: dropped, trailingLive: trailingLive, fromSeq: Number(seqMatch[1]), toSeq: Number(seqMatch[1]) + dropped };
    }
    function applyEarlyAdRelease(textStr, streamInfo, source) {
        const gate = (getDeclaredAdWindow(textStr).liveResumeMs || 0) > 0;
        if (!gate && !streamInfo.EarlyReleasedSources.has(source)) { return textStr; }
        const rel = earlyReleasePlaylist(textStr, EarlyReleaseMinLive);
        if (!rel) { return textStr; }
        for (const u of getHeldAdSegmentUrls(textStr)) { AdSegmentCache.set(u, Date.now()); }
        if (!streamInfo.EarlyReleasedSources.has(source)) {
            streamInfo.EarlyReleasedSources.add(source);
            console.log('[AD DEBUG] Early release (EarlyAdRelease): dropped ' + rel.dropped + ' held segment(s) from the ' + (source === 'main' ? 'main' : source + ' backup') + ' playlist, ' + rel.trailingLive + ' live segment(s) now first; MEDIA-SEQUENCE ' + rel.fromSeq + ' -> ' + rel.toSeq);
            postMessage({ key: 'EarlyAdRelease', source: source });
        }
        return rel.text;
    }
    // Log-only canary for a renamed ad marker. Detection rests on the stitched-ad DATERANGE alone,
    // so if Twitch renamed it, ads would play with nothing logged: the first-poll tag check has run
    // and the candidate logger only runs inside the strip path. Every segment still carries its own
    // label, `live` or the ad's `Name|id` (`DCM|...`, `Amazon|...`), so ad-labelled segments
    // on an unmarked poll are reported, with the DATERANGE classes present to name the new marker.
    // Never acted on: if Twitch stopped labelling live segments `live`, acting would make every
    // poll an ad. Leftovers of a detected break are already in AdSegmentCache and are skipped.
    // 0 of 9126 unmarked captured polls contained a '|' at all (2026-12-03), hence the prefilter.
    function reportUnmarkedAdSegments(textStr) {
        if (typeof textStr !== 'string' || textStr.indexOf('|') === -1) { return false; }
        const lines = textStr.split('\n');
        const labels = new Set();
        const urls = [];
        const classes = new Set();
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.startsWith('#EXTINF')) {
                const m = /^([A-Za-z][\w.-]*)\|/.exec(line.slice(line.indexOf(',') + 1));
                // Not 'live': a live label that ever grew a suffix must not turn every poll into a report.
                if (m && m[1].toLowerCase() !== 'live' && i + 1 < lines.length) { labels.add(m[1]); urls.push(lines[i + 1].trim()); }
            } else if (line.startsWith('#EXT-X-DATERANGE')) {
                const c = /[:,]CLASS="([^"]+)"/.exec(line);
                if (c) { classes.add(c[1]); }
            }
        }
        if (!urls.length || urls.every((u) => AdSegmentCache.has(u))) { return false; }
        const before = reportUnmarkedAdSegments.count || 0;
        const total = (reportUnmarkedAdSegments.count = before + 1);
        if (before === 0 || Math.floor(before / 50) !== Math.floor(total / 50)) {
            console.log('[AD DEBUG] ' + urls.length + ' segment(s) labelled as ads (' + [...labels].join(', ') + ') on a playlist with no known ad marker, so not treated as an ad. DATERANGE classes present: ' + ([...classes].join(', ') || 'none') + ' | ' + total + ' such playlist(s) this session');
        }
        return true;
    }
    function getPlaylistEdgeMs(textStr) {
        if (typeof textStr !== 'string') { return 0; }
        const all = textStr.match(/#EXT-X-PROGRAM-DATE-TIME:(\S+)/g);
        if (!all || !all.length) { return 0; }
        const last = all[all.length - 1].slice('#EXT-X-PROGRAM-DATE-TIME:'.length);
        const ms = Date.parse(last);
        return Number.isFinite(ms) ? ms : 0;
    }
    function getServerTimeFromM3u8(encodingsM3u8) {
        if (V2API) {
            const matches = encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/);
            return matches && matches.length > 1 ? matches[1] : null;
        }
        const matches = encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);
        return matches && matches.length > 1 ? matches[1] : null;
    }
    function replaceServerTimeInM3u8(encodingsM3u8, newServerTime) {
        if (V2API) {
            return newServerTime ? encodingsM3u8.replace(/(#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE=")[^"]+(")/, `$1${newServerTime}$2`) : encodingsM3u8;
        }
        return newServerTime ? encodingsM3u8.replace(/(SERVER-TIME=")[0-9.]+"/, `SERVER-TIME="${newServerTime}"`) : encodingsM3u8;
    }
    function hasAdTags(textStr) {
        return AdSignifiers.some((s) => s && textStr.includes(s));
    }
    // Spoof ad completion events to Twitch's backend to clear the ad state
    function notifyAdComplete(textStr, streamInfo) {
        try {
            // Twitch reveals each ad's DATERANGE only as that ad starts, so multi-ad
            // pods surface one ad per poll. Called every ad-laden poll; SpoofedAdIds
            // dedups across polls so each ad is spoofed once (each disclosed ad once; a break observed throughout reaches N/N).
            const matches = [...textStr.matchAll(/#EXT-X-DATERANGE:(ID="stitched-ad-[^\n]+)\n/g)];
            if (matches.length === 0) {
                if (!notifyAdComplete.loggedNoMatch) {
                    notifyAdComplete.loggedNoMatch = true;
                    const dateRangeLine = textStr.match(/#EXT-X-DATERANGE:[^\n]{0,200}/);
                    console.log('[AD DEBUG] notifyAdComplete: no stitched-ad DATERANGE match. Sample DATERANGE: ' + (dateRangeLine ? dateRangeLine[0] : 'none found'));
                }
                return;
            }
            const spoofedSet = (streamInfo && streamInfo.SpoofedAdIds) || null;
            const podLenMatch = textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/);
            const podLength = podLenMatch ? parseInt(podLenMatch[1], 10) : matches.length;
            // Whether Twitch declared the pod size. When absent, podLength is just THIS poll's
            // match count — so any size>=podLength check would bail after the first ad
            // (under-spoofing later ads) and mis-fire pod_complete. Gate every size-vs-podLength
            // check on this (mirrors GosuDRM/TTV-AB v9.6.4 + v9.7.3): unknown pod length → never
            // early-out, never fabricate pod_complete.
            const hasExplicitPodLength = !!podLenMatch;
            // Hot-path early-out: spoof runs every ad-laden poll; once the dedup set
            // covers the pod, every remaining poll is pure waste — bail before the loop.
            if (hasExplicitPodLength && spoofedSet && spoofedSet.size >= podLength) {
                return;
            }
            let newSpoofed = 0;
            let firstRollType = '';
            let podCompleteSent = false;
            for (let i = 0; i < matches.length; i++) {
                // Cap at the declared pod length (mirrors TTV-AB v9.4.1): Twitch occasionally
                // surfaces more unique stitched-ad DATERANGEs in one poll than
                // X-TV-TWITCH-AD-POD-LENGTH declares. Spoofing past the pod sends beacons for
                // more ads than the pod claims — an internally-inconsistent pattern — and logs
                // impossible totals like "5/2 pod". The pre-loop early-out only catches this
                // across polls, not within a single poll's match list.
                if (hasExplicitPodLength && spoofedSet && spoofedSet.size >= podLength) break;
                // Cheap ID pre-extract — dedup-check before full parseAttributes().
                const idMatch = matches[i][1].match(/^ID="([^"]+)"/);
                const stitchedAdId = idMatch ? idMatch[1] : '';
                // Multi-poll dedup: skip ads already spoofed earlier this break.
                if (spoofedSet && stitchedAdId && spoofedSet.has(stitchedAdId)) {
                    continue;
                }
                const attr = parseAttributes(matches[i][1]);
                const radToken = attr['X-TV-TWITCH-AD-RADS-TOKEN'];
                if (!radToken) {
                    if (i === 0 && !notifyAdComplete.loggedNoToken) {
                        notifyAdComplete.loggedNoToken = true;
                        console.log('[AD DEBUG] notifyAdComplete: matched DATERANGE but no RADS token. Attributes: ' + Object.keys(attr).join(', '));
                    }
                    continue;
                }
                const rollType = (attr['X-TV-TWITCH-AD-ROLL-TYPE'] || '').toLowerCase();
                if (!firstRollType) firstRollType = rollType;
                const adPosition = parseInt(attr['X-TV-TWITCH-AD-POD-POSITION'] || String(i), 10);
                // Payload internally consistent with quartile_complete{4} + pod_complete
                // ("watched 100% to completion"): audio-on, visible, full duration.
                const adDuration = parseInt(attr['X-TV-TWITCH-AD-DURATION'] || '0', 10) || 0;
                const payload = {
                    stitched: true,
                    ad_id: stitchedAdId,
                    roll_type: rollType,
                    creative_id: attr['X-TV-TWITCH-AD-CREATIVE-ID'] || '',
                    order_id: attr['X-TV-TWITCH-AD-ORDER-ID'] || '',
                    line_item_id: attr['X-TV-TWITCH-AD-LINE-ITEM-ID'] || '',
                    player_mute: false,
                    player_volume: 1.0,
                    visible: true,
                    duration: adDuration,
                    ad_position: adPosition,
                    total_ads: podLength
                };
                // Batch all 6 events into one GQL POST — Twitch supports array-batched ops.
                const makePacket = (event, extra) => ({
                    operationName: 'ClientSideAdEventHandling_RecordAdEvent',
                    variables: { input: { eventName: event, eventPayload: JSON.stringify({ ...payload, ...extra }), radToken } },
                    extensions: { persistedQuery: { version: 1, sha256Hash: '7e6c69e6eb59f8ccb97ab73686f3d8b7d85a72a0298745ccd8bfc68e4054ca5b' } }
                });
                if (spoofedSet && stitchedAdId) spoofedSet.add(stitchedAdId);
                const batch = [
                    makePacket('video_ad_impression'),
                    makePacket('video_ad_quartile_complete', { quartile: 1 }),
                    makePacket('video_ad_quartile_complete', { quartile: 2 }),
                    makePacket('video_ad_quartile_complete', { quartile: 3 }),
                    makePacket('video_ad_quartile_complete', { quartile: 4 }),
                ];
                // pod_complete once per pod (not per ad) — attached to the ad that
                // completes the true pod size. Defensive fallback (no dedup set): per-ad.
                // Unknown pod length → never fire (podLength is only this poll's count), per TTV-AB v9.7.3.
                if (!spoofedSet || (hasExplicitPodLength && spoofedSet.size === podLength)) {
                    batch.push(makePacket('video_ad_pod_complete'));
                    podCompleteSent = true;
                }
                // Surveil GQL response status — non-200 means Twitch rejected the spoof.
                gqlRequest(batch).then(response => {
                    if (response && response.status !== 200 && !notifyAdComplete.loggedBadStatus) {
                        notifyAdComplete.loggedBadStatus = true;
                        console.log('[AD DEBUG] notifyAdComplete: GQL response status ' + response.status + ' — spoof may be rejected/rate-limited');
                    }
                }).catch(() => {});
                newSpoofed++;
            }
            if (newSpoofed > 0) {
                const total = spoofedSet ? spoofedSet.size : newSpoofed;
                const src = (streamInfo && streamInfo.ActiveBackupPlayerType) || 'primary';
                notifyAdComplete.sessionAdsSpoofed = (notifyAdComplete.sessionAdsSpoofed || 0) + newSpoofed;
                console.log('[AD DEBUG] Spoofed ad completion for ' + newSpoofed + ' new ad(s) (' + total + '/' + podLength + ' pod) — roll: ' + firstRollType + ', src: ' + src + ', pod-complete: ' + (podCompleteSent ? 'yes' : 'no') + ' [session: ' + notifyAdComplete.sessionAdsSpoofed + ' ads spoofed]');
            }
        } catch (err) {
            console.log('[AD DEBUG] Ad completion spoof failed: ' + err.message);
        }
    }
    function getMatchedAdSignifiers(textStr) {
        return AdSignifiers.filter((s) => textStr.includes(s));
    }
    // Remove ad segments from an m3u8 playlist and cache their URLs for replacement
    function stripAdSegments(textStr, stripAllSegments, streamInfo, isEnhancedPlaylist) {
        // Cache entries record whether they came from an enhanced-codec (HEVC/AV1) playlist:
        // the fetch hook must not answer those with the AVC BLANK_MP4 (error 4000).
        // Swept ',live' segments (stripAllSegments / AllSegmentsAreAdSegments / inCueOut) are
        // NOT marked enhanced: the all-stripped recovery block re-injects those same URLs as
        // clean content, and 403ing them would turn recovery into a run of network errors.
        // They keep the pre-existing blank-injection behavior instead.
        const cacheEntry = (isSweptLiveSegment) => ({ t: Date.now(), enh: isEnhancedPlaylist === true && !isSweptLiveSegment });
        let hasStrippedAdSegments = false;
        let inCueOut = false;
        const liveSegments = [];
        const lines = textStr.split(/\r?\n/);
        const newAdUrl = 'https://twitch.tv';
        // Log ad tracking attribute names once per stream (helps identify new beacons)
        if (!streamInfo.HasLoggedAdAttributes) {
            const adAttrs = textStr.match(/X-TV-TWITCH-AD[A-Z-]*(?==")/g);
            if (adAttrs && adAttrs.length > 0) {
                streamInfo.HasLoggedAdAttributes = true;
                console.log('[AD DEBUG] Ad tracking attributes seen: ' + [...new Set(adAttrs)].join(', '));
            }
        }
        // Log potential ad markers that aren't in AdSignifiers (candidates for future inclusion)
        if (!streamInfo.HasLoggedUnknownSignifiers) {
            const candidates = new Set();
            let sm;
            const classRe = /EXT-X-DATERANGE:[^\n]*CLASS="(twitch-[^"]+)"/g;
            while ((sm = classRe.exec(textStr)) !== null) {
                candidates.add('EXT-X-DATERANGE:CLASS="' + sm[1] + '"');
            }
            const tagRe = /(SCTE35-[A-Z-]+|EXT-X-CUE-[A-Z-]+)/g;
            while ((sm = tagRe.exec(textStr)) !== null) {
                candidates.add(sm[1]);
            }
            // Substring check (not exact): a candidate is "known" if any AdSignifier
            // appears within it. This handles prefix signifiers like 'twitch-stitched'
            // covering 'EXT-X-DATERANGE:CLASS="twitch-stitched-ad"' etc.
            const unknown = [...candidates].filter(c =>
                !AdSignifiers.some(s => s && c.includes(s)) &&
                !KnownNonAdSignifiers.some(s => s && c.includes(s))
            );
            if (unknown.length > 0) {
                streamInfo.HasLoggedUnknownSignifiers = true;
                console.log('[AD DEBUG] Potential ad markers seen but not in AdSignifiers: ' + unknown.join(', ') + ' (candidates for future inclusion)');
            }
        }
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            // Track SCTE-35 CUE-OUT/CUE-IN ad boundaries
            if (line.includes('EXT-X-CUE-OUT')) {
                if (!inCueOut) {
                    console.log('[AD DEBUG] SCTE-35 CUE-OUT — ad boundary entered');
                }
                inCueOut = true;
            } else if (line.includes('EXT-X-CUE-IN')) {
                if (inCueOut) {
                    console.log('[AD DEBUG] SCTE-35 CUE-IN — ad boundary exited');
                }
                inCueOut = false;
            }
            // Remove tracking urls which appear in the overlay UI
            if (line.includes('X-TV-TWITCH-AD')) { lines[i] = line.replaceAll(TwitchAdUrlRewriteRegex, `$1${newAdUrl}$2`); }
            // ADVERIFICATIONS is base64 JSON carrying the verification vendors and their
            // tracking beacons, which the -URL rewrite above cannot reach. Replace it with a
            // valid empty list (base64 of {"Verification":[]}) rather than "", so anything that
            // decodes and parses it still gets well-formed input.
            if (line.includes('ADVERIFICATIONS=')) {
                lines[i] = lines[i].replace(/([A-Z0-9-]*ADVERIFICATIONS=")[^"]*(")/g, '$1eyJWZXJpZmljYXRpb24iOltdfQ==$2');
            }
            const isLiveSegment = line.includes(',live');
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!isLiveSegment || stripAllSegments || AllSegmentsAreAdSegments || inCueOut)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(segmentUrl, cacheEntry(isLiveSegment));
                hasStrippedAdSegments = true;
            } else if (i < lines.length - 1 && line.startsWith('#EXTINF') && AdSegmentURLPatterns.some((p) => lines[i + 1].includes(p))) {
                console.log('[AD DEBUG] Ad segment detected via URL pattern: ' + lines[i + 1]);
                AdSegmentCache.set(lines[i + 1], cacheEntry(false));
                hasStrippedAdSegments = true;
                streamInfo.NumStrippedAdSegments++;
            } else if (i < lines.length - 1 && line.startsWith('#EXTINF') && isLiveSegment) {
                liveSegments.push({ extinf: line, url: lines[i + 1] });
            } else if (line.startsWith('#EXT-X-PART:')) {
                // LL-HLS part: URI is inline as an attribute. Strip if it matches a known
                // ad URL (already in cache from a parallel EXTINF strip, or matches a URL pattern).
                // Without this, the player may use the parts path to fetch ad media via low-latency.
                const partUriMatch = line.match(UriAttributeRegex);
                const partUri = partUriMatch ? partUriMatch[1] : '';
                if (partUri && (AdSegmentCache.has(partUri) || AdSegmentURLPatterns.some((p) => partUri.includes(p)))) {
                    AdSegmentCache.set(partUri, cacheEntry(false));
                    lines[i] = '';
                    hasStrippedAdSegments = true;
                }
            } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:') || line.startsWith('#EXT-X-PRELOAD-HINT:')) {
                // LL-HLS prefetch/preload hints can point at upcoming ad segments before any
                // EXTINF line or ad signifier has materialized in the playlist. Detect here so
                // hasStrippedAdSegments flips on the first poll and the post-loop unconditional
                // prefetch strip fires. Ported from TTV-AB 52b41b4.
                let hintUrl = '';
                if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    hintUrl = line.substring('#EXT-X-TWITCH-PREFETCH:'.length).trim();
                } else {
                    const hintMatch = line.match(UriAttributeRegex);
                    hintUrl = hintMatch ? hintMatch[1] : '';
                }
                if (hintUrl && (AdSegmentCache.has(hintUrl) || AdSegmentURLPatterns.some((p) => hintUrl.includes(p)))) {
                    AdSegmentCache.set(hintUrl, cacheEntry(false));
                    hasStrippedAdSegments = true;
                }
            }
        }
        // Moved out of the per-line loop: a per-line scan for any signifier is
        // semantically equivalent to a single full-text scan, since the check has
        // no line-level state — it just flips hasStrippedAdSegments = true on first
        // match. One scan instead of N_lines * N_signifiers scans (~100x fewer
        // includes() calls on a typical 100-line m3u8).
        if (!hasStrippedAdSegments && hasAdTags(textStr)) {
            hasStrippedAdSegments = true;
        }
        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                // No low latency during ads (otherwise it's possible for the player to prefetch and display ad segments)
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:') || lines[i].startsWith('#EXT-X-PRELOAD-HINT:')) {
                    lines[i] = '';
                }
            }
        } else {
            streamInfo.NumStrippedAdSegments = 0;
        }
        // Cache live segments for recovery (plus the MEDIA-SEQUENCE of the oldest cached segment,
        // so the player accepts injected recovery segments as the correct position in the stream)
        if (liveSegments.length > 0) {
            streamInfo.RecoverySegments = liveSegments.slice(-6);
            streamInfo.RecoverySegmentsAt = Date.now();
            const seq = parseInt((textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
            if (!isNaN(seq)) {
                streamInfo.RecoveryStartSeq = seq + Math.max(0, liveSegments.length - streamInfo.RecoverySegments.length);
            }
        }
        // If all segments were stripped, try to prevent black screen via recovery content.
        // Prefer the full-playlist snapshot from a recent non-ad poll (mirrors TTV-AB
        // LastCleanNativeM3U8 approach) — gives the player 4-6 live segments worth of
        // content vs the thin per-segment recovery cache. Falls back to the per-segment
        // cache if the snapshot is stale or missing.
        if (hasStrippedAdSegments && liveSegments.length === 0) {
            streamInfo.ConsecutiveAllStrippedPolls = (streamInfo.ConsecutiveAllStrippedPolls || 0) + 1;
            streamInfo.TotalAllStrippedPolls = (streamInfo.TotalAllStrippedPolls || 0) + 1;
            if (!streamInfo.FreezeStartedAt) streamInfo.FreezeStartedAt = Date.now();
            // Primary: fresh full-playlist snapshot (< 1.5s old, must not itself contain ad markers)
            const snapshotAge = streamInfo.LastCleanNativePlaylistAt ? (Date.now() - streamInfo.LastCleanNativePlaylistAt) : Infinity;
            // Post-ad re-entry guard (mirrors TTV-AB v9.1.3): on a consecutive break that re-enters
            // within the 8s post-ad reload window, the snapshot can straddle the end-of-break reload
            // boundary and replay stale content from the previous cycle. Skip it and fall through to
            // the per-segment recovery cache, which is rebuilt from the current break's polls.
            const recentReloadReentry = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < 8000;
            // Main held through the ad: serve the blanked playlist as Twitch numbered it. Both fallbacks below
            // change the numbering, and a replay lowers MEDIA-SEQUENCE under the player.
            const mainHeldForAds = streamInfo.MainHeldForAdsAt > 0;
            if (!mainHeldForAds && streamInfo.LastCleanNativeM3U8 && snapshotAge <= 1500 && !recentReloadReentry && !hasAdTags(streamInfo.LastCleanNativeM3U8)) {
                console.log('[AD DEBUG] All segments stripped — reusing last clean native playlist (' + snapshotAge + 'ms old)');
                streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
                return streamInfo.LastCleanNativeM3U8;
            }
            // Fallback: per-segment recovery cache (existing behavior)
            // Never replay a stale cache. It is only refilled by ad polls that still carry a live
            // segment and was never cleared, so an all-ad poll could replay segments cached in a
            // break hours earlier: their URLs answer 403 and the player shows Error #2000. 30s is
            // the fork's field-tested bound. An unstamped cache (0) counts as stale. With nothing
            // left the cache reads as thin, which brings the early reload forward -- the right
            // response when there is nothing valid to replay. (xBandaku/TwitchAdSolutions 4ed37b8.)
            const recoveryAgeMs = Date.now() - (streamInfo.RecoverySegmentsAt || 0);
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0 && recoveryAgeMs > 30000) {
                console.log('[AD DEBUG] Recovery segments are ' + Math.round(recoveryAgeMs / 1000) + 's old — not replaying them (segments that old no longer load)');
                streamInfo.RecoverySegments = [];
                streamInfo.RecoveryStartSeq = undefined;
            }
            if (!mainHeldForAds && streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0) {
                console.log('[AD DEBUG] All segments stripped — restoring ' + streamInfo.RecoverySegments.length + ' recovery segments');
                if (streamInfo.RecoveryStartSeq !== undefined) {
                    for (let j = 0; j < lines.length; j++) {
                        if (lines[j].startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                            lines[j] = '#EXT-X-MEDIA-SEQUENCE:' + streamInfo.RecoveryStartSeq;
                            break;
                        }
                    }
                }
                for (let j = 0; j < streamInfo.RecoverySegments.length; j++) {
                    lines.push(streamInfo.RecoverySegments[j].extinf);
                    lines.push(streamInfo.RecoverySegments[j].url);
                }
            }
        } else if (liveSegments.length > 0) {
            // Reset freeze counter when live segments are available
            streamInfo.ConsecutiveAllStrippedPolls = 0;
        }
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
        const now = Date.now();
        // Throttle cache prune to once per 60s. The 120s TTL gives plenty of headroom
        // and scanning the full cache on every m3u8 poll adds up during heavy ad break
        // sequences (LL-HLS can poll multiple times per second). Ported from TTV-AB.
        if (!streamInfo.LastAdCachePruneAt || now - streamInfo.LastAdCachePruneAt > 60000) {
            streamInfo.LastAdCachePruneAt = now;
            AdSegmentCache.forEach((value, key, map) => {
                if (value.t < now - 120000) {
                    map.delete(key);
                }
            });
            // FIFO bound — when size > 1000, evict oldest 200 entries (Map iteration order is
            // insertion order). Old ad URLs are unlikely to be requested again; if they are,
            // they get re-cached via the strip path normally.
            if (AdSegmentCache.size > 1000) {
                let evicted = 0;
                for (const url of AdSegmentCache.keys()) {
                    AdSegmentCache.delete(url);
                    if (++evicted >= 200) break;
                }
                if (!streamInfo.LoggedAdCacheSize1k) {
                    streamInfo.LoggedAdCacheSize1k = true;
                    console.log('[AD DEBUG] AdSegmentCache exceeded 1000 entries — evicted oldest ' + evicted + ' (now ' + AdSegmentCache.size + ')');
                }
            }
        }
        return lines.join('\n');
    }
    // Video codec family from an m3u8 CODECS attribute (video codec is listed first).
    // 'hevc' and 'av1' are the "enhanced" families: splicing them against AVC media (or
    // vice versa) in a live MediaSource is the error-4000 recipe. Serialized into the
    // worker blob — must not reference outer-scope variables.
    function videoCodecFamily(codecs) {
        if (!codecs) return 'unknown';
        // Scan every comma-separated entry rather than assuming the video codec is listed
        // first — an audio-first CODECS value would otherwise silently classify 'unknown'.
        const parts = String(codecs).toLowerCase().split(',');
        for (let i = 0; i < parts.length; i++) {
            const c = parts[i].trim();
            if (c.startsWith('avc')) return 'avc';
            if (c.startsWith('hev') || c.startsWith('hvc')) return 'hevc';
            if (c.startsWith('av0')) return 'av1';
        }
        return 'unknown';
    }
    // Find the closest matching stream URL for a given resolution from a master m3u8.
    // Codec-aware (TTV-AB 13.2.x): a same-codec-family variant always beats a closer
    // resolution in a different family, because the picked URL is spliced into the live
    // MediaSource where a codec change means error 4000. Cross-family fallback only when
    // the backup master has no same-family variant at all (logged once).
    // Twitch cues the ad format that shrinks the stream into a corner beside a blank ad area
    // from a #EXT-X-DATERANGE with CLASS="twitch-maf-ad" in the live media playlist. We already
    // list that marker in AdSignifiers, so the break is detected either way — but the line also
    // reaches Twitch's player, which shrinks the stream for the ad's duration even though the ad
    // video itself is blocked. Drop just those lines from the media playlist handed back.
    // Detection is unaffected: hasAdTags() runs on the fetched text inside processM3U8, before
    // this. Mirrors GosuDRM/TTV-AB 28.0.0 (GosuDRM/TTV-AB#108).
    // Serialized into the worker blob — must not reference outer-scope variables.
    // AbortController timeout for the worker's own m3u8 fetches. Without one they fall back to the
    // browser default, which for fetch() is effectively unbounded, so a single hung Twitch response
    // blocks the backup-search iteration and with it the whole ad break. 8s mirrors TTV-AB 23.0.2
    // ("give up on a backup source that does not answer within 8 seconds, cancel its requests, and
    // check the next source"). The abort surfaces as an AbortError, which the call sites' existing
    // catch paths already handle as a failed source and move past.
    // Serialized into the worker blob — must not reference outer-scope variables.
    async function fetchWithTimeout(realFetch, url, timeoutMs, label) {
        // Explicit, rather than letting fetch() resolve the string "undefined" against the origin:
        // both call sites below derive their URL from a regex match or a lookup that can come back empty.
        if (!url) { throw new Error(label + ': no URL to fetch'); }
        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; try { controller.abort(); } catch {} }, timeoutMs);
        try {
            return await realFetch(url, { signal: controller.signal });
        } catch (err) {
            if (timedOut) {
                console.log('[AD DEBUG] ' + label + ' timed out after ' + (timeoutMs / 1000) + 's — abandoning this source');
            }
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }
    // Redaction for playlist captures. Runs in the WORKER, before anything leaves it: playlists
    // carry USER-IP, signed segment URLs and per-viewer session ids, and the first thing anyone
    // does with a capture is paste it into a public issue. Redacting at the point of capture
    // rather than in the instructions is the difference between a tool and a credential leak.
    // Rules follow unkarelian/rebound-twitch's monitor/lib/redact.js.
    // Serialized into the worker blob — no outer-scope references.
    function redactPlaylistForCapture(textStr) {
        if (typeof textStr !== 'string') { return ''; }
        // Deterministic and NOT cryptographic: the same opaque path segment maps to the same
        // token across polls, so the captured sequence still reads as a sequence. FNV-1a because
        // the worker has no synchronous hash available. De-identification, not secrecy.
        const token = function(sv) {
            let h = 0x811c9dc5;
            for (let i = 0; i < sv.length; i++) {
                h ^= sv.charCodeAt(i);
                h = (h * 0x01000193) >>> 0;
            }
            return 'R' + h.toString(16).padStart(8, '0');
        };
        return textStr
            .replace(/USER-IP="[^"]*"/g, 'USER-IP="0.0.0.0"')
            // Twitch's master playlist moved from one #EXT-X-TWITCH-INFO line carrying
            // NAME="value" attributes to one #EXT-X-SESSION-DATA line per field, where the name
            // is in DATA-ID and the payload in VALUE. Every rule above keys on NAME="value" and
            // therefore matches nothing in the new form: a master captured on 2026-12-01 leaked
            // USER-IP, SERVING-ID, VIDEO-SESSION-ID and the 1KB base64 C and E values (encoded
            // signed URLs) in full. The in-page flag never reached this, because it cannot see
            // the master at all; tools/fixture-from-polls.js can, which is how it surfaced.
            // Benign DATA-IDs are deliberately kept -- NODE, CLUSTER, ORIGIN, USER-COUNTRY and
            // the timing fields are what make a captured master diagnosable.
            .replace(/(#EXT-X-SESSION-DATA:DATA-ID=")([^"]+)(",VALUE=")[^"]*(")/g,
                function(all, pre, dataId, mid, post) {
                    if (dataId === 'USER-IP') { return pre + dataId + mid + '0.0.0.0' + post; }
                    const secret = ['C', 'E', 'SERVING-ID', 'VIDEO-SESSION-ID',
                                    'X-TV-TWITCH-SESSIONID'];
                    if (secret.indexOf(dataId) !== -1) {
                        return pre + dataId + mid + 'REDACTED' + post;
                    }
                    return all;
                })
            // Keyed on the attribute's SUFFIX, not its namespace. The first version listed
            // X-TV-TWITCH-AD-RADS-TOKEN, X-TV-TWITCH-AD-AD-SESSION-ID and
            // X-TV-TWITCH-AD-CLICK-BEACON-ID literally, and a 2026-12-02 capture carrying a real
            // twitch-maf-ad DATERANGE leaked X-TTV-MAF-AD-RADS-TOKEN in full -- a JWT whose
            // payload holds `session` (32 hex) and `video_session_id` (19 digits) -- plus
            // X-TTV-MAF-AD-AD-SESSION-ID. Twitch had introduced a second namespace, X-TTV-MAF-AD-,
            // and every rule naming the first matched nothing. That is the same failure as the
            // master moving to #EXT-X-SESSION-DATA, so this rule now follows the token rather
            // than the prefix: the character class excludes , and ", so it cannot run past the
            // attribute it is matching. COMMERCIAL-ID, DECISION, PRIMARY-POD and
            // FALLBACK-FORMATS are deliberately kept -- campaign metadata, and what makes a
            // captured maf-ad diagnosable at all.
            // ADVERIFICATIONS is base64 JSON whose URLs carry signed bx= tokens and per-impression
            // bid IDs. Base64 hides those URLs from the query-string rule below, so they survived
            // whole until v68.5.48. Nothing reads it, and it was up to 60% of a fixture.
            .replace(/\b(C|E|SERVING-ID|VIDEO-SESSION-ID|X-TV-TWITCH-SESSIONID|[A-Z0-9-]*(?:RADS-TOKEN|AD-SESSION-ID|CLICK-BEACON-ID|ADVERIFICATIONS))="[^"]*"/g, '$1="REDACTED"')
            // The twitch-assignment DATERANGE's own ID is a bare 32-hex value issued per serving
            // assignment, sitting beside the SERVING-ID redacted above. Keyed on the ID's shape
            // rather than on CLASS="twitch-assignment", which Twitch could reorder or rename (the
            // ID-before-CLASS order already broke two signifiers). [:,] anchors on the bare ID
            // attribute, so COMMERCIAL-ID, AF-ICR-AD-ID, GROUP-ID and DATA-ID -- all preceded by
            // '-' -- are untouched. Removed by hand from the first committed capture until v68.5.50.
            .replace(/([:,]ID=")[0-9a-fA-F]{32}(")/g, '$1REDACTED$2')
            // Backstop for the next format change: any remaining dotted quad is an address,
            // never a codec string (mp4a.40.2 has three parts) or a timestamp (two). Twitch
            // has now moved this field once, so a rule that does not depend on the shape of
            // the surrounding attribute is worth having.
            .replace(/\b(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\b/g, '0.0.0.0')
            .replace(/https?:\/\/[^\s",]+/g, function(u) {
                // Query strings carry the signature; drop them entirely rather than try to parse.
                const q = u.indexOf('?');
                const bare = q === -1 ? u : u.slice(0, q);
                const m = bare.match(/^(https?:\/\/[^/]+)(\/.*)?$/);
                if (!m) { return bare; }
                const path = (m[2] || '').split('/').map(function(sv) {
                    if (sv.length <= 32) { return sv; }
                    const dot = sv.lastIndexOf('.');
                    return token(sv) + (dot > 0 ? sv.slice(dot) : '');
                }).join('/');
                return m[1] + path;
            });
    }
    // One captured poll, shaped so a tests/fixtures/*.json entry can be assembled from it.
    // leakedAdSegments is the honest end-to-end measure and matches what test-shipped.js asserts:
    // a non-live output segment whose URL is NOT in AdSegmentCache is media the player would
    // really fetch; one that IS cached gets BLANK_MP4 from the fetch hook, so it is not a leak.
    // Serialized into the worker blob — no outer-scope references.
    function capturePlaylistPoll(url, rawText, processedText) {
        if (CaptureCount >= CaptureMaxPolls) { return; }
        // Retention is keyed on the BREAK, not on page load. The first version capped the first
        // 40 polls from load — about 80 seconds of clean pre-break playlist — so a midroll
        // arriving minutes later was never captured, which is the one case the flag exists for.
        // Instead: hold the last few clean polls in a ring, flush them when a break starts, post
        // every ad-laden poll, and keep posting for a few polls afterwards so the break's end and
        // the clean transition are in the capture too. Nothing is posted while idle, so the
        // structured-clone cost only lands around breaks rather than continuously.
        const hasAds = hasAdTags(rawText);
        // `url` was declared and ignored until v68.5.35. It is the variant URL, which the
        // reference fixture carries as `variantUrl` — provenance for which rendition a capture
        // came from. Redacted like everything else: it is a signed URL.
        const entry = { raw: rawText, processed: processedText, url: url };
        if (!hasAds && CaptureTrailing <= 0) {
            CaptureRecentClean.push(entry);
            while (CaptureRecentClean.length > CaptureCleanContext) { CaptureRecentClean.shift(); }
            return;
        }
        let pending;
        // Flush the held clean polls as lead-in context on the transition from idle to
        // posting, whichever trigger caused it. Gating this on hasAds dropped the lead-in
        // for every CSAI-armed capture, since no poll in one ever has ad tags. The ring is
        // only ever non-empty on that transition, so this stays equivalent for SSAI.
        if (CaptureRecentClean.length > 0) {
            pending = CaptureRecentClean.concat([entry]);
            CaptureRecentClean = [];
        } else {
            pending = [entry];
        }
        CaptureTrailing = hasAds ? CaptureCleanContext + 2 : CaptureTrailing - 1;
        for (const item of pending) {
            if (CaptureCount >= CaptureMaxPolls) { return; }
            capturePostPoll(item.raw, item.processed, item.url);
        }
    }
    // Posting one poll, split out so the retention rule above reads as a rule.
    // Serialized into the worker blob — no outer-scope references.
    // Armed from the main thread when a CSAI ad request is seen. A CSAI break leaves the m3u8
    // clean, so hasAdTags is false on every poll of it and the SSAI trigger in
    // capturePlaylistPoll never fires: the break the flag was set to investigate was recorded as
    // nothing at all, and nothing threw, so no failure could be reported either (v68.5.38).
    // This reuses the trailing window rather than adding a second mechanism — the next poll
    // flushes the clean ring as lead-in context and keeps posting until the window runs out, and
    // each further CSAI request re-arms it, so a long pod stays covered without the main thread
    // having to track break state it cannot see.
    // Serialized into the worker blob — no outer-scope references.
    function armCaptureForCsai() {
        if (!CapturePlaylists) { return; }
        CaptureTrailing = CaptureCleanContext + 2;
    }
    function capturePostPoll(rawText, processedText, variantUrl) {
        CaptureCount++;
        const outLines = String(processedText).split(/\r?\n/);
        let leaked = 0;
        for (let i = 0; i < outLines.length - 1; i++) {
            if (!outLines[i].startsWith('#EXTINF')) { continue; }
            const next = outLines[i + 1];
            if ((!outLines[i].includes(',live') || AdSegmentURLPatterns.some((p) => next.includes(p)))
                && !AdSegmentCache.has(next)) { leaked++; }
        }
        postMessage({ key: 'CapturePlaylist', value: {
            n: CaptureCount,
            at: Date.now(),
            rawHasAds: hasAdTags(rawText),
            outHasAds: hasAdTags(String(processedText)),
            leakedAdSegments: leaked,
            signifiers: getMatchedAdSignifiers(rawText),
            variantUrl: redactPlaylistForCapture(String(variantUrl || '')),
            raw: redactPlaylistForCapture(rawText),
            out: redactPlaylistForCapture(String(processedText))
        }});
        if (CaptureCount === CaptureMaxPolls) {
            console.log('[AD DEBUG] Playlist capture hit its ' + CaptureMaxPolls + '-poll cap — run copy(JSON.stringify(window.tasCaptureFixture())) in the console');
        }
    }
    function removeClientSideAdSlotMarkers(textStr) {
        if (typeof textStr !== 'string' || !textStr.includes('twitch-maf-ad')) { return textStr; }
        // Media playlists only. A master playlist carries STREAM-INF and no EXTINF, and its
        // DATERANGE lines (session metadata) must survive untouched.
        if (!textStr.includes('#EXTINF:') || textStr.includes('#EXT-X-STREAM-INF')) { return textStr; }
        let removed = 0;
        const out = textStr.replace(/^#EXT-X-DATERANGE:[^\r\n]*(?:\r?\n|$)/gm, (line) => {
            if (line.indexOf('CLASS="twitch-maf-ad"') === -1) { return line; }
            removed++;
            return '';
        });
        if (removed > 0) {
            // First, then every 50th, with the running total — the same shape as
            // countCsaiRequest. This replaces a once-per-30s dedupe written on the assumption
            // that the marker only appears for an ad slot's duration. Field logs (2026-12-01)
            // show it present on playlists for minutes at a time, including well outside any
            // detected break, so a time-based window produced an unbounded two-lines-a-minute
            // trickle while hiding the only interesting number: how many there actually are.
            // Function property, not an outer-scope variable — this runs in the worker.
            const before = removeClientSideAdSlotMarkers.count || 0;
            const total = (removeClientSideAdSlotMarkers.count = before + removed);
            if (before === 0 || Math.floor(before / 50) !== Math.floor(total / 50)) {
                console.log('[AD DEBUG] Removed ' + removed + ' twitch-maf-ad DATERANGE marker(s) from the media playlist — stops Twitch shrinking the stream into a corner beside a blank ad area | ' + total + ' removed this session');
            }
        }
        return out;
    }
    // A backup playlist belongs to a DIFFERENT session: when its text is handed to the player as
    // the response to the player's own media-playlist request, any relative URI in it resolves
    // against that original request's base — the wrong host and path — and the segments silently
    // 404. Twitch currently serves absolute segment URLs, so this is latent rather than live, but
    // #EXT-X-MAP on fragmented-MP4 renditions is exactly where a relative URI would appear.
    // Mirrors chardido/twizen-adblock (absolute()/absMap()), including the guard that matters:
    // anything that already carries a scheme is returned as the SAME STRING, never re-parsed.
    // new URL(absolute).href can normalise percent-encoding, and Twitch segment URLs carry long
    // signed tokens, so re-encoding a working URL would be the one way this could break playback.
    // Serialized into the worker blob — must not reference outer-scope variables.
    function absolutizePlaylistUris(textStr, baseUrl) {
        if (typeof textStr !== 'string' || !textStr || typeof baseUrl !== 'string' || !baseUrl) { return textStr; }
        const hasScheme = /^[a-z][a-z0-9+.-]*:/i;
        const resolve = (uri) => {
            if (!uri || hasScheme.test(uri)) { return uri; }
            try { return new URL(uri, baseUrl).href; } catch { return uri; }
        };
        let rewritten = 0;
        const lines = textStr.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!line) { continue; }
            if (line.charCodeAt(0) === 35) { // '#'
                // Attribute URIs: EXT-X-MAP, EXT-X-PART, EXT-X-PRELOAD-HINT, EXT-X-KEY.
                if (line.indexOf('URI="') === -1) { continue; }
                const next = line.replace(/URI="([^"]*)"/, (m, uri) => {
                    const abs = resolve(uri);
                    return abs === uri ? m : 'URI="' + abs + '"';
                });
                if (next !== line) { lines[i] = next; rewritten++; }
                continue;
            }
            const trimmed = line.trim();
            if (!trimmed) { continue; }
            const abs = resolve(trimmed);
            if (abs !== trimmed) { lines[i] = abs; rewritten++; }
        }
        if (rewritten === 0) { return textStr; }// identity for the all-absolute case Twitch serves today
        console.log('[AD DEBUG] Backup playlist had ' + rewritten + ' relative URI(s) — resolved against the backup\'s own base, which the player would otherwise have resolved against the primary request');
        return lines.join('\n');
    }
    // Testing (SameCodecBackup): whether the backup master's variant at variantUrl has exactly the
    // CODECS, RESOLUTION and FRAME-RATE of what is playing, so it can be spliced into the playing
    // decoder with no codec change. Same idea as TTV-AB 27.0.0's exact HEVC/AV1 identity check.
    function isSameCodecVariant(resolutionInfo, encodingsM3u8, variantUrl) {
        if (!resolutionInfo || !resolutionInfo.Codecs || typeof encodingsM3u8 !== 'string' || typeof variantUrl !== 'string') { return false; }
        const target = variantUrl.trim();
        const lines = encodingsM3u8.split(/\r?\n/);
        for (let i = 1; i < lines.length; i++) {
            if (lines[i].trim() !== target || !lines[i - 1].startsWith('#EXT-X-STREAM-INF')) { continue; }
            const a = parseAttributes(lines[i - 1]);
            return a.CODECS === resolutionInfo.Codecs && a.RESOLUTION === resolutionInfo.Resolution
                && String(a['FRAME-RATE'] ?? '') === String(resolutionInfo.FrameRate ?? '');
        }
        return false;
    }
    // The chosen backup variant as RESOLUTION, frame rate and video codec, read from its #EXT-X-STREAM-INF
    // line, for the log: only the 360p autoplay fallback said its quality before. '' when the URL is not in the
    // master. Serialized into the worker blob.
    // The commit-reason log: why the backup now being served was taken, said once per break per type and
    // reason. An ad-laden backup can be committed without the last-resort line -- right after a reload
    // (minimal requests), or as the last type tried when the fallback type was not fetched -- and a type that
    // had ads can be served clean when a poll of it carries no ad markers (in the field within seconds of its ads, so not necessarily the end of its ad); neither was logged, so a break could end "served from
    // embed" after "embed also has ads" with nothing in between. Worker-serialized.
    function noteBackupCommit(streamInfo, playerType, reason, hasAds, fresh) {
        if (hasAds) {
            if (reason === 'last resort') { return; }// logged where the hold starts
            const key = 'ads:' + playerType + ':' + reason;
            if (streamInfo.BreakCommitNotes.has(key)) { return; }
            streamInfo.BreakCommitNotes.add(key);
            console.log('[AD DEBUG] Serving the ' + playerType + ' backup with its ads (' + reason + ')');
        } else if (streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.has(playerType)) {
            const key = 'clean:' + playerType;
            if (streamInfo.BreakCommitNotes.has(key)) { return; }
            streamInfo.BreakCommitNotes.add(key);
            const into = streamInfo.AdBreakStartedAt ? ' ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : '';
            // Usually a new token: the search's second pass refetches a type whose cached session had ads, and
            // the new session is clean until Twitch gives it its own ad (~6s in, 2026-12-06 field logs).
            console.log('[AD DEBUG] Backup (' + playerType + ') clean' + into + (fresh ? ' on a fresh session (its earlier one had ads)' : ' again on the same session (no ad markers on this poll)'));
        }
    }
    // The switch the player sees at an early release: from the backup playlist it was last served to the
    // released main one. Three timelines, since which one the player places segments by is the question:
    // program time (PROGRAM-DATE-TIME), MEDIA-SEQUENCE, and Twitch's stream time (TWITCH-ELAPSED-SECS).
    // After a 360p-backup break the player has been seen frozen in a ~26s buffer hole right after this
    // switch. Returns text, or '' when either playlist has no segments. Worker-serialized.
    // Signed-out backup tokens (BackupTokensSignedOut) are refused on some channels: an age-restricted one needs a login.
    // Every backup then fails and the ad is blanked for the whole break. Once 3 different types are refused (no token, or
    // usher answering 4xx) with no signed-out success between (any backup playlist list fetched clears them), the stream's
    // backup tokens go out signed in, as before 68.5.126 (68.5.137 / 715.0.98; idea: Helli24/TwitchAdSolutions 68.20.0,
    // xBandaku #90). Types, not refusals: one flaky type refused on every pass must not switch a channel that works.
    // Returns true when this refusal made the switch. Worker-serialized.
    function noteSignedOutBackupFailure(streamInfo, playerType, reason) {
        streamInfo.SignedOutRefusedTypes.add(playerType);
        if (streamInfo.SignedInBackupFallback || streamInfo.SignedOutRefusedTypes.size < 3) { return false; }
        streamInfo.SignedInBackupFallback = true;
        streamInfo.FailedBackupPlayerTypes.clear();// the types refused signed out are retried signed in at once
        console.log('[AD DEBUG] Signed-out backup tokens refused for ' + streamInfo.SignedOutRefusedTypes.size + ' backup types in a row on this channel (' + [...streamInfo.SignedOutRefusedTypes].join(', ') + '; last: ' + reason + ') — requesting its backups signed in from now on');
        return true;
    }
    // Testing (715.0.105, log-only): what a backup's numbers would be if renumbered into main's by Twitch's own live
    // numbering, as twizen-adblock renumbers its clean source. Every playlist numbers live segments with
    // #EXT-X-TWITCH-LIVE-SEQUENCE the same way in every session: in the header it numbers the first listed segment and
    // advances one per segment like MEDIA-SEQUENCE (45 of 46 clean poll pairs in the fixtures), and after an ad block Twitch
    // repeats it in the body. Takes the newest live segment carrying it in each playlist, maps the backup's newest segment
    // into main's numbering and compares that with main's newest, in numbers and by PROGRAM-DATE-TIME. '' when either
    // playlist has no live segment with a live number. Never throws. Serialized into the worker blob.
    function describeLiveSequenceRenumber(mainText, backupText) {
        try {
            const read = (text) => {
                let seq = parseInt((text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1], 10);
                if (!Number.isFinite(seq)) { return null; }
                let live = null, newest = null, last = -1, edge = 0, pdt = 0;
                for (const l of text.split('\n')) {
                    if (l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) {
                        live = parseInt(l.slice(28), 10);
                        if (!Number.isFinite(live)) { live = null; }
                    } else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
                        pdt = Date.parse(l.slice(25).trim()) || 0;
                    } else if (l.startsWith('#EXTINF:')) {
                        if (l.includes(',live') && live !== null) { newest = { seq: seq, live: live }; live++; } else { live = null; }
                        last = seq;
                        edge = pdt;
                        pdt = 0;
                        seq++;
                    }
                }
                return newest ? { newest: newest, last: last, edge: edge } : null;
            };
            const m = read(mainText);
            const b = read(backupText);
            if (!m || !b) { return ''; }
            const renumbered = b.last - b.newest.seq + b.newest.live + (m.newest.seq - m.newest.live);
            const apart = renumbered - m.last;
            const secs = m.edge > 0 && b.edge > 0 ? (b.edge - m.edge) / 1000 : NaN;
            return 'renumbered by Twitch\'s live sequence, its newest segment #' + b.last + ' would be #' + renumbered + ' against main\'s #' + m.last
                + ' (' + (apart === 0 ? 'in line' : Math.abs(apart) + ' ' + (apart > 0 ? 'ahead' : 'behind'))
                + (Number.isFinite(secs) ? '; by their timestamps the backup\'s newest segment is ' + (Math.abs(secs) < 0.05 ? 'level with main\'s' : Math.abs(secs).toFixed(1) + 's ' + (secs > 0 ? 'after' : 'before') + ' main\'s') : '') + ')';
        } catch {
            return '';
        }
    }
    // Testing (715.0.99): mark a switch between main and a backup with #EXT-X-DISCONTINUITY, as Twitch marks its own
    // stitched ads (GiginoTV/Twitch-Adblock 1.2.4). The player fetches by number, so this marks the old playlist's last full
    // segment + 1 through its last prefetch hint + 1 (a prefetch may already be loading from the old source), for as long as
    // they are in the window. No DISCONTINUITY-SEQUENCE, as Twitch sends none. Serialized into the worker blob.
    function markSourceSwitch(streamInfo, textStr) {
        if (!streamInfo || !streamInfo.ServedSource || typeof textStr !== 'string') { return textStr; }
        const seqMatch = textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
        if (!seqMatch) { return textStr; }
        const firstSeq = parseInt(seqMatch[1], 10);
        const lines = textStr.split('\n');
        const numbered = [];
        let seq = firstSeq;
        let lastFull = -1;
        let blockStart = -1;
        let blockTagged = false;
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME') || l.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE') || l === '#EXT-X-DISCONTINUITY') {
                if (blockStart === -1) { blockStart = i; }
                if (l === '#EXT-X-DISCONTINUITY') { blockTagged = true; }
                continue;
            }
            if (l.startsWith('#EXTINF') || l.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                numbered.push({ at: blockStart === -1 ? i : blockStart, seq: seq, tagged: blockTagged });
                if (l.startsWith('#EXTINF')) { lastFull = seq; }
                seq++;
            }
            if (l.startsWith('#')) { blockStart = -1; blockTagged = false; }
        }
        if (streamInfo.LastServedSource && streamInfo.LastServedSource !== streamInfo.ServedSource && streamInfo.LastServedFullSeq >= 0) {
            streamInfo.SwitchTagFrom = streamInfo.LastServedFullSeq + 1;
            streamInfo.SwitchTagTo = streamInfo.LastServedSeq + 1;
            console.log('[AD DEBUG] Source switch ' + streamInfo.LastServedSource + ' → ' + streamInfo.ServedSource + ': marking segment ' + (streamInfo.SwitchTagFrom === streamInfo.SwitchTagTo ? streamInfo.SwitchTagFrom : streamInfo.SwitchTagFrom + '-' + streamInfo.SwitchTagTo) + ' with #EXT-X-DISCONTINUITY (this playlist starts at ' + firstSeq + ')');
        }
        streamInfo.LastServedSource = streamInfo.ServedSource;
        if (lastFull >= 0) {
            streamInfo.LastServedFullSeq = lastFull;
            streamInfo.LastServedSeq = seq - 1;
        }
        if (streamInfo.SwitchTagTo < 0) { return textStr; }
        if (firstSeq > streamInfo.SwitchTagTo) {
            streamInfo.SwitchTagFrom = -1;
            streamInfo.SwitchTagTo = -1;
            return textStr;
        }
        let inserted = 0;
        for (let k = numbered.length - 1; k >= 0; k--) {
            const n = numbered[k];
            if (n.seq < streamInfo.SwitchTagFrom || n.seq > streamInfo.SwitchTagTo || n.tagged) { continue; }
            lines.splice(n.at, 0, '#EXT-X-DISCONTINUITY');
            inserted++;
        }
        return inserted > 0 ? lines.join('\n') : textStr;
    }
    function describeBackupSwitch(mainText, backupText) {
        // How a backup's segment numbering lines up with main's, by Twitch's clock (PROGRAM-DATE-TIME): the player goes on
        // by number, so an offset means it skips or repeats that many segments. Measured on main's newest listed segment,
        // not on what the player holds: in low latency it may already be loading main's prefetch hints, which the ad
        // break's strip removes, so their count is reported too. Text, never throws.
        try {
            const read = (t) => {
                const segs = [];
                let prefetch = 0;
                if (typeof t !== 'string') { return { segs, prefetch }; }
                const lines = t.split('\n');
                let seq = NaN, pdt = NaN;
                for (let i = 0; i < lines.length; i++) {
                    const l = lines[i].trim();
                    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { seq = Number(l.slice(22)); }
                    else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { pdt = Date.parse(l.slice(25)); }
                    else if (l.startsWith('#EXT-X-TWITCH-PREFETCH:')) { prefetch++; }
                    else if (l.startsWith('#EXTINF:')) {
                        segs.push({ seq: Number.isFinite(seq) ? seq + segs.length : NaN, start: pdt });
                        pdt = NaN;
                    }
                }
                return { segs, prefetch };
            };
            const m = read(mainText), b = read(backupText);
            if (!m.segs.length || !b.segs.length) { return ''; }
            const last = m.segs[m.segs.length - 1];
            if (!Number.isFinite(last.seq) || !Number.isFinite(last.start)) { return ''; }
            const parts = [];
            // The nearest backup segment by start time: sessions' clocks can differ by a fraction of a segment, so an exact
            // match would lose the offset exactly when it is least obvious.
            let near = null;
            for (let i = 0; i < b.segs.length; i++) {
                const s = b.segs[i];
                if (Number.isFinite(s.start) && Number.isFinite(s.seq) && (!near || Math.abs(s.start - last.start) < Math.abs(near.start - last.start))) { near = s; }
            }
            if (!near) { return ''; }
            const apartMs = near.start - last.start;
            const off = near.seq - last.seq;
            const when = Math.abs(apartMs) < 100 ? 'starting with it' : 'starting ' + (Math.abs(apartMs) / 1000).toFixed(1) + 's ' + (apartMs > 0 ? 'after' : 'before') + ' it';
            if (Math.abs(apartMs) <= 1000) {
                parts.push('main\'s #' + last.seq + ' is the backup\'s #' + near.seq + ' by time (' + when + '), so the numbering ' + (off === 0 ? 'lines up' : 'is ' + Math.abs(off) + ' segment(s) ' + (off > 0 ? 'ahead' : 'behind') + ' on the backup'));
            } else {
                parts.push('no backup segment is within 1s of main\'s #' + last.seq + ': the nearest is #' + near.seq + ', ' + when + ' (the backup lists #' + b.segs[0].seq + '-#' + b.segs[b.segs.length - 1].seq + ')');
            }
            parts.push('main listed ' + m.prefetch + ' prefetch hint(s) beyond it');
            return parts.join('; ');
        } catch (e) {
            return '';
        }
    }
    function describeReleaseJump(fromText, toText) {
        const read = (t) => {
            if (typeof t !== 'string') { return null; }
            const lines = t.split('\n');
            let seq = NaN, elapsed = NaN, count = 0, dur = 0, pdt = NaN, firstPdt = NaN, lastEnd = NaN;
            for (let i = 0; i < lines.length; i++) {
                const l = lines[i];
                if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { seq = Number(l.slice(22)); }
                else if (l.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) { elapsed = Number(l.slice(27)); }
                else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { pdt = Date.parse(l.slice(25)); }
                else if (l.startsWith('#EXTINF:')) {
                    const d = parseFloat(l.slice(8));
                    if (!Number.isFinite(d)) { continue; }
                    const start = Number.isFinite(pdt) ? pdt : lastEnd;
                    if (count === 0) { firstPdt = start; }
                    lastEnd = start + d * 1000;
                    pdt = NaN;
                    count++;
                    dur += d;
                }
            }
            return count ? { seq, elapsed, count, dur, firstPdt, lastEnd } : null;
        };
        const a = read(fromText), b = read(toText);
        if (!a || !b) { return ''; }
        const rel = (s) => Math.abs(s).toFixed(1) + 's ' + (s >= 0 ? 'after' : 'before');
        const parts = [];
        if (Number.isFinite(a.lastEnd) && Number.isFinite(b.firstPdt)) { parts.push('program time: main starts ' + rel((b.firstPdt - a.lastEnd) / 1000) + ' the backup ended'); }
        if (Number.isFinite(a.seq) && Number.isFinite(b.seq)) { parts.push('sequence: main starts at ' + b.seq + ', the backup would have gone on at ' + (a.seq + a.count)); }
        if (Number.isFinite(a.elapsed) && Number.isFinite(b.elapsed)) { parts.push('stream time: main starts at ' + b.elapsed.toFixed(1) + 's, ' + rel(b.elapsed - (a.elapsed + a.dur)) + ' the backup ended (' + (a.elapsed + a.dur).toFixed(1) + 's)'); }
        return parts.join('; ');
    }
    function describeVariant(encodingsM3u8, variantUrl) {
        if (typeof encodingsM3u8 !== 'string' || typeof variantUrl !== 'string') { return ''; }
        const target = variantUrl.trim();
        const lines = encodingsM3u8.split(/\r?\n/);
        for (let i = 1; i < lines.length; i++) {
            if (lines[i].trim() !== target || !lines[i - 1].startsWith('#EXT-X-STREAM-INF')) { continue; }
            const a = parseAttributes(lines[i - 1]);
            const fps = parseFloat(a['FRAME-RATE']);
            return (a.RESOLUTION || '?') + (Number.isFinite(fps) ? ' ' + Math.round(fps) + 'fps' : '') + (a.CODECS ? ' ' + String(a.CODECS).split(',')[0] : '');
        }
        return '';
    }
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo, streamInfo, blankedForSwap) {
        const encodingsLines = encodingsM3u8.split(/\r?\n/);
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        const targetFamily = videoCodecFamily(resolutionInfo.Codecs);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        // VIDEO group name of the rendition currently playing, e.g. 'chunked' (Source) or
        // '720p60'. A stronger identity than RESOLUTION: 'chunked' is the Source rendition
        // whatever resolution it carries, and a backup master from another platform can label
        // the same rendition differently — which matters now that a candidate can request a
        // different platform (site-PS4, v691). Mirrors chardido/twizen-adblock's matchVariant,
        // which tries the VIDEO name before falling back to closest area + fps.
        const targetGroup = resolutionInfo.Video || '';
        let namedGroupUrl = null;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        let unknownClosestUrl = null;
        let unknownClosestDifference = Infinity;
        let fallbackClosestUrl = null;
        let fallbackClosestDifference = Infinity;
        for (let i = 0; i < encodingsLines.length - 1; i++) {
            // Accept v2 API variant URLs (raw CDN URLs without '.m3u8').
            const nextLine = encodingsLines[i + 1]?.trim();
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                const family = videoCodecFamily(attributes['CODECS']);
                // Three tiers, strongest first. A known same-family variant is a
                // certainty and always wins. An 'unknown' family on either side (missing
                // CODECS attribute) is a maybe — preferred over a known mismatch, but
                // never over a real same-family match, however much closer its resolution.
                // A known different family is the error-4000 risk and goes last.
                // When the current stream's own family is unknown there is nothing to rank
                // against, so every variant stays in the primary tier: codec-blind selection,
                // frame-rate preference included. Note that since v694 the VIDEO-group match
                // below also applies in that tier, so with no exact resolution match the group
                // name decides rather than closest-area — which is no worse a basis than area
                // when the codec gives us nothing to go on, but it is not the pre-v694 pick.
                const knownSameFamily = targetFamily === 'unknown' || (family === targetFamily && family !== 'unknown');
                const unknownFamily = family === 'unknown';
                if (resolution) {
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (knownSameFamily) {
                        // Deliberately inside the same-family tier: a name match in a different
                        // codec family would be exactly the error-4000 splice the tiering exists
                        // to prevent, so the name can never buy a cross-family variant.
                        if (targetGroup && attributes['VIDEO'] === targetGroup && !namedGroupUrl) {
                            namedGroupUrl = encodingsLines[i + 1];
                        }
                        if (resolution == resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate == resolutionInfo.FrameRate))) {
                            matchedResolutionUrl = encodingsLines[i + 1];
                            matchedFrameRate = frameRate == resolutionInfo.FrameRate;
                            if (matchedFrameRate) {
                                return matchedResolutionUrl;
                            }
                        }
                        if (difference < closestResolutionDifference) {
                            closestResolutionUrl = encodingsLines[i + 1];
                            closestResolutionDifference = difference;
                        }
                    } else if (unknownFamily) {
                        // Unknown and cross-family candidates only track closest resolution —
                        // an exact resolution match has difference 0 and wins here anyway.
                        if (difference < unknownClosestDifference) {
                            unknownClosestUrl = encodingsLines[i + 1];
                            unknownClosestDifference = difference;
                        }
                    } else if (difference < fallbackClosestDifference) {
                        fallbackClosestUrl = encodingsLines[i + 1];
                        fallbackClosestDifference = difference;
                    }
                }
            }
        }
        // Order matters: an exact resolution match still wins, so the common case is
        // byte-identical to before. The name only decides when no same-family variant carries
        // the current resolution — the case that previously fell through to closest-by-area and
        // could pick a lower rendition from a differently-labelled ladder.
        const sameFamilyPick = matchedResolutionUrl || namedGroupUrl || closestResolutionUrl;
        if (sameFamilyPick) {
            return sameFamilyPick;
        }
        // Not a known mismatch, but nothing confirms the codec either — worth a line of
        // its own rather than folding it into the mismatch counter, so a field dump can
        // tell "spliced a different family" apart from "spliced something unlabelled".
        // On the poll that swaps an HEVC/AV1 player to its AVC copy the playlist is blanked whole, so no
        // backup segment reaches the decoder and neither warning below can come true; say so instead,
        // once per break, and keep those warnings for a poll that really splices (2026-12-06, emongg).
        if ((unknownClosestUrl || fallbackClosestUrl) && blankedForSwap) {
            if (streamInfo && !streamInfo.LoggedCodecSwapBlankThisBreak) {
                streamInfo.LoggedCodecSwapBlankThisBreak = true;
                console.log('[AD DEBUG] Backup selection: no ' + targetFamily + ' variant in backup master for ' + resolutionInfo.Resolution + ' — not used this poll (the player is switching to AVC, so this playlist is blanked)');
            }
            return unknownClosestUrl || fallbackClosestUrl;
        }
        if (unknownClosestUrl) {
            if (streamInfo && !streamInfo.LoggedCodecUnknownThisBreak) {
                streamInfo.LoggedCodecUnknownThisBreak = true;
                console.log('[AD DEBUG] Backup selection codec unverified: no ' + targetFamily + ' variant in backup master for ' + resolutionInfo.Resolution + ' (' + (resolutionInfo.Codecs || 'no CODECS') + ') — using a variant with no recognisable video codec (codec unconfirmed on splice)');
            }
            return unknownClosestUrl;
        }
        if (fallbackClosestUrl && streamInfo && !streamInfo.LoggedCodecMismatchThisBreak) {
            // Once per break: this fires for every backup player type on every ad-laden poll
            // (an HEVC/AV1 current stream against AVC-only backup masters is the common case),
            // so per-occurrence logging would bury the rest of the [AD DEBUG] trace.
            streamInfo.LoggedCodecMismatchThisBreak = true;
            console.log('[AD DEBUG] Backup selection codec mismatch: no ' + targetFamily + ' variant in backup master for ' + resolutionInfo.Resolution + ' (' + (resolutionInfo.Codecs || 'no CODECS') + ') — falling back cross-family (error-4000 risk on splice)');
        }
        return fallbackClosestUrl;
    }
    // Core ad-blocking logic: detect ads in m3u8, fetch backup streams, strip ad segments
    async function processM3U8(url, textStr, realFetch) {
        const streamInfo = StreamInfosByUrl[url];
        if (!streamInfo) {
            return textStr;
        }
        streamInfo.ServedSource = 'main';// a backup commit below says otherwise (markSourceSwitch)
        if (HasTriggeredPlayerReload) {
            HasTriggeredPlayerReload = false;
            streamInfo.LastPlayerReload = Date.now();
            streamInfo.LastServedSource = '';// a new player: nothing to mark a switch against (markSourceSwitch)
            streamInfo.SwitchTagFrom = -1;
            streamInfo.SwitchTagTo = -1;
        }
        if (!streamInfo.LoggedOfflineTransition && textStr.includes('#EXT-X-ENDLIST') && !textStr.includes('#EXTINF:')) {
            streamInfo.LoggedOfflineTransition = true;
            console.log('[AD DEBUG] Stream ended / offline shape detected — m3u8 has #EXT-X-ENDLIST with no segments. Possible Twitch detection response, broadcaster ended stream, or natural end-of-broadcast');
        }
        if (!streamInfo.HasCheckedUnknownTags) {
            streamInfo.HasCheckedUnknownTags = true;
            const unknownAdTags = textStr.match(/#EXT[^:\n]*(?:ad|cue|scte|sponsor)[^:\n]{0,}/gi);
            if (unknownAdTags) {
                const unknown = unknownAdTags.filter(t => !AdSignifiers.some(s => s && t.includes(s)));
                if (unknown.length > 0) {
                    console.log('[AD DEBUG] Unknown ad-related tags found: ' + [...new Set(unknown)].join(', '));
                }
            }
        }
        const rawAdTags = hasAdTags(textStr) || SimulatedAdsDepth > 0;
        if (!rawAdTags && !streamInfo.IsShowingAd) {
            reportUnmarkedAdSegments(textStr);
        }
        let haveAdTags = rawAdTags;
        // LiveMarkerBreakEnd (default on): once Twitch marks the playlist live again after the last ad
        // and live content follows the held ad block, the markers that remain are leftovers, so
        // the poll counts as clean and the usual 3-clean-poll rule ends the break. The same test
        // keeps those leftovers from opening a second break after it ends; a genuinely new ad
        // clears the live marker (see getLiveMarkerAdOver) and is detected as usual.
        if (rawAdTags && LiveMarkerBreakEnd && SimulatedAdsDepth === 0) {
            const adOver = getLiveMarkerAdOver(textStr, EarlyAdRelease ? EarlyReleaseMinLive : 4);
            // Markers of ads that ended before the playlist's first segment, with no ad segment listed: Twitch keeps a
            // finished pod's markers after its segments leave (TTV-AB 42.0.0: a rebuilt player's first playlist listed ads
            // 7 and 8 of a finished 9-ad pod over 14 live segments, no live marker). A new ad's markers come with or before
            // its segments, dated at or after the playlist edge, so they never match. Every stitched-ad marker must have been
            // read (DURATION and START-DATE), or a new one without them would leave only the old ads' end.
            if (!adOver.over && getHeldAdSegmentUrls(textStr).length === 0) {
                const leftoverWindow = getDeclaredAdWindow(textStr);
                const leftoverEnd = leftoverWindow.starts.length === textStr.split('CLASS="twitch-stitched-ad"').length - 1 ? leftoverWindow.endMs : 0;
                const firstPdt = textStr.match(/#EXT-X-PROGRAM-DATE-TIME:([^\n]+)/);
                const firstMs = firstPdt ? Date.parse(firstPdt[1].trim()) : NaN;
                if (leftoverEnd > 0 && firstMs >= leftoverEnd) {
                    adOver.over = true;
                    if (!streamInfo.LiveMarkerCleanPolls) { console.log('[AD DEBUG] Ad markers listed with no ad segment, every ad ended ' + ((firstMs - leftoverEnd) / 1000).toFixed(1) + 's before the playlist\'s first segment — leftovers of a finished break, not a new one'); }
                }
            }
            if (adOver.over) {
                haveAdTags = false;
                // The held ad segments are still in the playlist the player now gets. Nothing was
                // stripped on the backup path, so none of them are cached: cache them, and the
                // fetch hook serves blank video for any the player asks for.
                const heldAt = Date.now();
                for (const u of getHeldAdSegmentUrls(textStr)) { AdSegmentCache.set(u, heldAt); }
                streamInfo.LiveMarkerCleanPolls++;
                if (streamInfo.LiveMarkerCleanPolls === 1 && adOver.liveResumeMs > 0) {
                    console.log('[AD DEBUG] Playlist marked live after the last ad, ' + adOver.trailingLive + ' live segments behind the held ad block — counting its leftover ad markers as clean (LiveMarkerBreakEnd)');
                }
            }
        }
        if (!haveAdTags && streamInfo.LiveMarkerCleanPolls > 0 && haveAdTags === rawAdTags) {
            console.log('[AD DEBUG] Leftover ad markers gone after ' + streamInfo.LiveMarkerCleanPolls + ' poll(s) counted as clean by LiveMarkerBreakEnd');
            streamInfo.LiveMarkerCleanPolls = 0;
        } else if (haveAdTags) {
            streamInfo.LiveMarkerCleanPolls = 0;
        }
        // Cache the clean main stream m3u8 for all-stripped recovery fallback.
        // Mirrors TTV-AB's LastCleanNativeM3U8 mechanism — full-playlist snapshot
        // captured during non-ad polls, reused by stripAdSegments when the break
        // leaves the main playlist entirely stripped.
        // rawAdTags, not haveAdTags: a poll LiveMarkerBreakEnd counts as clean still holds ad
        // segments, and this snapshot is what the recovery path replays.
        if (!rawAdTags && !streamInfo.IsShowingAd && textStr.indexOf('#EXTINF') !== -1) {
            streamInfo.LastCleanNativeM3U8 = textStr;
            streamInfo.LastCleanNativePlaylistAt = Date.now();
        }
        // EarlyAdRelease: a main playlist released during the break stays released after it. Twitch
        // keeps the ad block for ~15 more polls, and serving those raw would lower MEDIA-SEQUENCE
        // under the player. The end-of-break hard reload hid that; without one it matters. Ends
        // when there is nothing left to drop (Twitch released it) or a new break starts.
        if (streamInfo.EarlyReleaseCarryOver && !haveAdTags && !streamInfo.IsShowingAd) {
            const carried = earlyReleasePlaylist(textStr, 1);
            if (carried) { textStr = carried.text; } else { streamInfo.EarlyReleaseCarryOver = false; }
        }
        if (haveAdTags) {
            const adEndStalenessMs = 12000;
            if (streamInfo.PendingAdEndAt && (Date.now() - streamInfo.PendingAdEndAt) < adEndStalenessMs) {
                streamInfo.AdEndBounceCount = (streamInfo.AdEndBounceCount || 0) + 1;
            } else {
                streamInfo.PendingAdEndAt = 0;
                streamInfo.AdEndBounceCount = 0;
            }
            streamInfo.CleanPlaylistCount = 0;
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                streamInfo.AdBreakStartedAt = Date.now();
                // The largest POD-LENGTH in the window, not the first: on 2026-12-18 (peterbot) detection read 1 with two ads
                // marked, and the pod ran 5. Raised per poll below as more ads are marked.
                const podLength = Math.max(1, ...(textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="\d+"/g) || []).map((m) => parseInt(m.slice(27), 10) || 0));
                // Reset early-reload state for new ad break; allow up to one early reload per ad in pod
                streamInfo.PodLength = podLength;
                streamInfo.EarlyReloadTriggered = false;
                streamInfo.EarlyReloadCount = 0;
                streamInfo.EarlyReloadAtPoll = 0;
                streamInfo.SawCSAIFastPath = false;
                streamInfo.LastCommittedBackupPlayerType = null;
                streamInfo.BreakTokenFetches = 0;
                streamInfo.BreakCommitNotes.clear();
                streamInfo.LoggedEarlyReloadAfterReload = false;
                streamInfo.EarlyReloadSentAt = 0;
                streamInfo.LastServedBackupM3u8 = null;
                streamInfo.AllBackupsAdLadenAt = 0;
                streamInfo.HeldSessionRecheck = null;
                streamInfo.MainHeldForAdsAt = 0;
                streamInfo.LoggedEarlyReloadSkipThisBreak = false;
                streamInfo.LoggedSameCodecBackup = false;
                streamInfo.EarlyReleasedSources.clear();
                streamInfo.EarlyReleaseCarryOver = false;
                streamInfo.FreezeStartedAt = 0;
                streamInfo.CycleRescuedThisBreak = false;
                // Twitch declares the real length on the stitched-ad DATERANGE
                // (CLASS="twitch-stitched-ad",...,DURATION=30.235), so report that rather than
                // multiplying the pod count by a guessed 30s. Ads are commonly 15s or 20s, and
                // the old '~90s expected' read like ground truth while being arithmetic on an
                // assumption — which made every "break ran longer than expected" reading in a
                // field log meaningless. Only the ads stitched so far carry a DATERANGE, so this
                // is "declared so far" and not the pod total; the pod count is logged beside it.
                const declared = getDeclaredAdWindow(textStr);
                const declaredSec = declared.seconds;
                const declaredAds = declared.ads;
                // Measured in the playlist's own time base, so the two ends of the subtraction
                // share a clock. AdBreakStartedAt is Date.now() at DETECTION, which is already
                // several seconds after the ad began (5.06s in the captured fixture), so the
                // break duration alone cannot be compared against the declared length.
                streamInfo.AdDeclaredEndAt = declared.endMs;
                streamInfo.AdDetectEdgeAt = getPlaylistEdgeMs(textStr);
                streamInfo.AdPodEndAt = declared.podEndMs;
                streamInfo.AdLiveResumeAt = 0;
                streamInfo.AdPollsAfterLiveResume = 0;
                streamInfo.AdSegmentsSeenThisBreak = false;
                // Qualify on ANY mismatch, not just when fewer are marked than the pod declares.
                // A media-playlist window can still carry the previous break's stitched-ad
                // DATERANGE — likely on back-to-back breaks — and summing that into an
                // unqualified total would overstate exactly the way podLength * 30 did.
                // Twitch marks a pod's ads one at a time, but the first one already carries the
                // whole pod's filled length (POD-FILLED-DURATION, read as podSeconds), so while ads
                // are still unmarked the line leads with that rather than the marked ads alone.
                const podInfo = declaredAds > 0
                    ? (declared.podSeconds > 0 && declaredAds < podLength
                        ? ' ad(s), ' + declared.podSeconds + 's filled (' + declaredAds + ' of ' + podLength + ' marked so far, ' + declaredSec.toFixed(1) + 's)'
                        : ' ad(s), ' + declaredSec.toFixed(1) + 's declared'
                            + (declaredAds !== podLength ? ' (' + declaredAds + ' marked in window)' : ''))
                    : ' ad(s), no declared duration';
                console.log('[AD DEBUG] Ad detected — type: ' + (streamInfo.IsMidroll ? 'midroll' : 'preroll') + ', channel: ' + streamInfo.ChannelName + ', pod: ' + podLength + podInfo + ', signifiers: ' + getMatchedAdSignifiers(textStr).join(', '));
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: false
                });
            }
            // Spoof ad-completion every ad-laden poll. Multi-ad pods surface one ad
            // per poll; notifyAdComplete dedups via SpoofedAdIds (each disclosed ad once; a break observed throughout reaches N/N).
            // Every ad-laden poll, to keep the declared end at the furthest ad seen. Twitch
            // discloses each ad's DATERANGE as that ad STARTS, so a multi-ad pod surfaces them
            // one at a time and the end has to be refreshed or a pod's tail is measured against
            // its first ad alone.
            // Confirmed on a 40-minute capture of channel pikabooirl, where a 3-ad pod disclosed
            // two of them and the timestamps chain exactly:
            //   pos=0 START-DATE=00:51:45.371 DURATION=30.235  (ends 00:52:15.606)
            //   pos=1 START-DATE=00:52:15.606
            // Shorter captures see only position 0 and make it look as though Twitch never
            // discloses the rest -- a claim this comment carried briefly on 2026-12-02 and which
            // was an artifact of every capture ending ~120s into the break. The pod's full length
            // still comes from POD-FILLED-DURATION (see getDeclaredAdWindow) rather than from
            // summing whatever happens to be marked when the break ends.
            if (streamInfo.IsShowingAd) {
                const declaredNow = getDeclaredAdWindow(textStr);
                if (declaredNow.endMs > (streamInfo.AdDeclaredEndAt || 0)) {
                    streamInfo.AdDeclaredEndAt = declaredNow.endMs;
                }
                // Which ads have ever been disclosed, for the tail qualification at teardown.
                // A union across polls, NOT the count in one window and not the max of those
                // counts: Twitch surfaces one ad per poll, which is the whole reason the end
                // above is refreshed, so a healthy three-ad pod shows `ads === 1` on every
                // single poll. Keyed on START-DATE, which identifies the ad. This runs on the
                // break's first poll too — the detect block above only sets IsShowingAd, and
                // nothing returns in between — so there is no separate population at detect.
                if (streamInfo.AdDeclaredStarts) {
                    const markedBefore = streamInfo.AdDeclaredStarts.size;
                    for (const s of declaredNow.starts) { streamInfo.AdDeclaredStarts.add(s); }
                    // Each later ad of a pod as Twitch discloses it (the detection line names the first), so a long break
                    // shows its ads' timing rather than only "N of M marked" at the end. Capped for an odd pod.
                    const markedNow = streamInfo.AdDeclaredStarts.size;
                    // The pod count follows the largest POD-LENGTH seen and the ads actually marked: Twitch marked 5 ads in a
                    // break whose first POD-LENGTH read 1 (2026-12-18, peterbot), and the log printed "5 of 1".
                    const declaredPodLength = Math.max(streamInfo.PodLength || 1, ...(textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="\d+"/g) || []).map((m) => parseInt(m.slice(27), 10) || 0));
                    streamInfo.PodLength = Math.max(declaredPodLength, markedNow);
                    if (markedNow > markedBefore && markedNow >= 2 && markedNow <= 12) {
                        console.log('[AD DEBUG] Pod ad' + (markedNow - markedBefore > 1 ? 's ' + (markedBefore + 1) + '-' : ' ') + markedNow + (markedNow > declaredPodLength ? ' (the pod declared ' + declaredPodLength + ')' : ' of ' + declaredPodLength) + ' marked'
                            + (streamInfo.AdBreakStartedAt ? ' ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : ''));
                    }
                }
                if (declaredNow.podEndMs > (streamInfo.AdPodEndAt || 0)) {
                    streamInfo.AdPodEndAt = declaredNow.podEndMs;
                }
                // Whether ad MEDIA ever reached this playlist, which is what separates a server-side
                // (SSAI) break from a client-side one. Nothing stripped does not mean CSAI: with
                // BackupSwapFirst, the default, an SSAI break served from a backup strips nothing.
                if (!streamInfo.AdSegmentsSeenThisBreak) {
                    const adLines = textStr.split('\n');
                    for (let li = 0; li < adLines.length; li++) {
                        if (adLines[li].startsWith('#EXTINF') && !adLines[li].includes(',live')) {
                            streamInfo.AdSegmentsSeenThisBreak = true;
                            break;
                        }
                    }
                }
                // Measurement only: how long the break ran on after the playlist went live again.
                // A new marker restarts the count; a window whose latest ad comes after every
                // "live" marker (a later ad disclosed) clears it.
                const liveResume = declaredNow.liveResumeMs || 0;
                if (liveResume > 0 && liveResume === streamInfo.AdLiveResumeAt) {
                    streamInfo.AdPollsAfterLiveResume++;
                } else if (liveResume > 0) {
                    streamInfo.AdLiveResumeAt = liveResume;
                    streamInfo.AdPollsAfterLiveResume = 1;
                } else if (streamInfo.AdLiveResumeAt > 0) {
                    streamInfo.AdLiveResumeAt = 0;
                    streamInfo.AdPollsAfterLiveResume = 0;
                }
            }
            if (!DisableAdSpoofing) {
                // Defer off the playlist critical path — synchronous matchAll + parse +
                // JSON.stringify here delays the modified-m3u8 return to the player
                // (ad-break stutter). Next tick is fine; spoof beacons aren't time-critical.
                // (GosuDRM TTV-AB v8.0.0 field finding on this same spoof code.)
                setTimeout(() => notifyAdComplete(textStr, streamInfo), 0);
            }
            if (!streamInfo.IsMidroll) {
                const lines = textStr.split(/\r?\n/);
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i];
                    if (line.startsWith('#EXTINF') && lines.length > i + 1) {
                        if (!line.includes(',live') && !streamInfo.RequestedAds.has(lines[i + 1])) {
                            // Only request one .ts file per .m3u8 request to avoid making too many requests
                            streamInfo.RequestedAds.add(lines[i + 1]);
                            fetch(lines[i + 1]).then((response) => response.blob()).catch(() => {});
                            break;
                        }
                    }
                }
            }
            const currentResolution = streamInfo.Urls[url];
            if (!currentResolution) {
                console.log('Ads will leak due to missing resolution info for ' + url);
                // Codec unknown here — treat as non-enhanced (blank injection allowed), matching
                // the pre-tagging behavior for this already-degraded path.
                return stripAdSegments(textStr, false, streamInfo, false);
            }
            // AV1 parity: v68.5.0 added AV1 ('av0*') to the ModifiedM3U8 build on the master
            // side, but this media-playlist trigger still only matched hev/hvc — so a
            // native-AV1 stream built the AVC swap and then never reloaded onto it.
            const currentCodecFamily = videoCodecFamily(currentResolution.Codecs);
            const isEnhanced = currentCodecFamily === 'hevc' || currentCodecFamily === 'av1';
            // Post-ad reload-loop guard: skip if a player reload fired within the last 8s.
            const postAdReentryGuardMs = 8000;
            const recentlyReloaded = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < postAdReentryGuardMs;
            // SameCodecBackup (testing): hold the reload onto the AVC master until the backup search
            // shows whether a same-codec backup exists; decided below, on every poll, before the strip.
            // Needs EarlyAdRelease: the player stays on HEVC/AV1 to the end of the break, so the main
            // playlist must reach it with the held ad block dropped, never as AVC blanks.
            const deferEnhancedReload = SameCodecBackup && EarlyAdRelease && isEnhanced && !SkipPlayerReloadOnHevc && !AlwaysReloadPlayerOnAd;
            if (!deferEnhancedReload && ((isEnhanced && !SkipPlayerReloadOnHevc) || AlwaysReloadPlayerOnAd) && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 && !recentlyReloaded) {
                streamInfo.IsUsingModifiedM3U8 = true;
                streamInfo.LastPlayerReload = Date.now();
                postMessage({
                    key: 'ReloadPlayer'
                });
            }
            // Sticky CSAI fast path: if a prior poll in THIS break already confirmed the break
            // is CSAI-only, stay on the fast path even if Twitch starts serving older buffered
            // segments that flip hasNonLiveSegment to true. Prevents a slow backup search from
            // running on poll 2+, completing tens of seconds after the break ended, and
            // overwriting cleared streamInfo state with stale backup data (PR #124 from release).
            // Sticky CSAI escape hatch (PreferLowQualityBackup): after ~8s stuck, fall through to backup search.
            if (PreferLowQualityBackup && streamInfo.SawCSAIFastPath && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= 4) {
                const stuckPolls = streamInfo.ConsecutiveAllStrippedPolls;
                const recoveryCacheSize = streamInfo.RecoverySegments?.length || 0;
                const earlyReloadInfo = (streamInfo.EarlyReloadCount || 0) + '/' + Math.max(1, streamInfo.PodLength || 1);
                console.log('[AD DEBUG] Sticky CSAI escape hatch — stuck ' + stuckPolls + ' polls (~' + (stuckPolls * 2) + 's), EarlyReloadCount=' + earlyReloadInfo + ', recovery cache=' + recoveryCacheSize + ' segments, falling through to backup search');
                streamInfo.SawCSAIFastPath = false;
                streamInfo.EscapeHatchFired = true;
            }
            if (streamInfo.SawCSAIFastPath && !streamInfo.IsUsingModifiedM3U8) {
                // Stay on the sticky fast path for the whole break. No mid-break clear.
                // stripAdSegments still handles any real EXTINF ad segments via the segment
                // cache (cached URLs get BLANK_MP4 from the fetch hook), so ads are blocked
                // even without backup switching. Skipping backup search for the whole CSAI
                // break saves ~20 wasted fetches — the backup wouldn't help anyway since
                // every player type has the same CSAI ads.
                if (IsAdStrippingEnabled) {
                    textStr = stripAdSegments(textStr, false, streamInfo, isEnhanced);
                }
                // Early reload during prolonged freeze — mirrors the check in the normal
                // backup-search path which we'd otherwise skip entirely by returning early
                // from the sticky path. Without this, heavy SSAI breaks on CSAI-confirmed
                // streams leave the player replaying the thin recovery cache for the full
                // break duration. Bounded to maxEarlyReloads per ad in pod.
                // Check early reload result from previous poll (sticky path returns before the normal-path check)
                if (streamInfo.EarlyReloadAwaitingResult) {
                    streamInfo.EarlyReloadAwaitingResult = false;
                    console.log('[AD DEBUG] Early reload result (sticky path): still ads — continuing recovery loop');
                    streamInfo.EarlyReloadTriggered = false;
                }
                const stickyRecoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;
                const stickyMaxEarlyReloads = stickyRecoveryThin ? Math.max(2, streamInfo.PodLength || 1) : Math.max(1, streamInfo.PodLength || 1);
                const stickyEffectiveThreshold = stickyRecoveryThin ? 1 : EarlyReloadPollThreshold;
                // A reload under 3s ago already replaces the player: the HEVC/AV1 codec swap stamps LastPlayerReload
                // directly, and every other reload via TriggeredPlayerReload. On a break's first poll that is the swap,
                // whose poll strips every segment of the HEVC playlist the player is leaving and so reads as an
                // all-stripped freeze (2026-12-06, emongg). A real freeze is still there on the first poll after the 3s.
                // Not our own early reload, whose stamp lands on the next poll (within 5s even when a search delays it):
                // back-to-back early reloads keep the timing they always had.
                const stickyOwnEarlyReload = streamInfo.EarlyReloadSentAt > 0 && streamInfo.LastPlayerReload >= streamInfo.EarlyReloadSentAt && streamInfo.LastPlayerReload - streamInfo.EarlyReloadSentAt < 5000;
                const stickyReloadJustSent = streamInfo.LastPlayerReload > 0 && (Date.now() - streamInfo.LastPlayerReload) < 3000 && !stickyOwnEarlyReload;
                if (stickyReloadJustSent && EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= stickyEffectiveThreshold && !streamInfo.EarlyReloadTriggered) {
                    if (!streamInfo.LoggedEarlyReloadAfterReload) {
                        streamInfo.LoggedEarlyReloadAfterReload = true;
                        console.log('[AD DEBUG] Early reload skipped (sticky path) — the player was reloaded ' + ((Date.now() - streamInfo.LastPlayerReload) / 1000).toFixed(1) + 's ago, so this all-stripped poll is that reload settling (on HEVC/AV1, the codec swap), not a freeze');
                    }
                }
                if (!stickyReloadJustSent && EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= stickyEffectiveThreshold && !streamInfo.EarlyReloadTriggered && (streamInfo.EarlyReloadCount || 0) < stickyMaxEarlyReloads) {
                    streamInfo.EarlyReloadTriggered = true;
                    streamInfo.EarlyReloadAwaitingResult = true;
                    streamInfo.EarlyReloadCount = (streamInfo.EarlyReloadCount || 0) + 1;
                    streamInfo.EarlyReloadAtPoll = streamInfo.TotalAllStrippedPolls || streamInfo.ConsecutiveAllStrippedPolls;
                    const stickyReason = stickyRecoveryThin ? ' (thin recovery cache: ' + (streamInfo.RecoverySegments?.length || 0) + ' segments)' : '';
                    streamInfo.EarlyReloadSentAt = Date.now();
                    console.log('[AD DEBUG] Early reload triggered (sticky path) — ' + streamInfo.ConsecutiveAllStrippedPolls + ' consecutive all-stripped polls' + stickyReason + ' [' + streamInfo.EarlyReloadCount + '/' + stickyMaxEarlyReloads + ']');
                    postMessage({ key: 'ReloadPlayer', kind: 'early' });
                }
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
                    numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
                    activeBackupPlayerType: null
                });
                return textStr;
            }
            // CSAI fast path: if all segments in the main stream are live, skip backup search.
            // CSAI ads are delivered outside the m3u8 — the main stream segments are clean.
            // Just strip tracking URLs and return the main stream directly, avoiding the
            // backup stream switch that causes a 20-40s rebuffer gap.
            const mainStreamLines = textStr.split(/\r?\n/);
            let hasNonLiveSegment = false;
            for (let i = 0; i < mainStreamLines.length; i++) {
                if (mainStreamLines[i].startsWith('#EXTINF') && !mainStreamLines[i].includes(',live')) {
                    hasNonLiveSegment = true;
                    break;
                }
            }
            // BackupSwapFirst (opt-in): skip sticky CSAI path entirely, always fall through to
            // backup search on ad detect. Mimics TTV-AB's backup-swap-first flow — avoids
            // MediaSource mixing from strip activity (no BLANK_MP4 injection, no recovery
            // segment replay), which users report produces fewer loading circles. Cost: extra
            // fetches on every ad break (token requests for each backup type tried).
            if (!hasNonLiveSegment && !streamInfo.IsUsingModifiedM3U8 && !BackupSwapFirst) {
                streamInfo.SawCSAIFastPath = true;
                console.log('[AD DEBUG] CSAI fast path — all segments live, skipping backup search');
                if (IsAdStrippingEnabled) {
                    textStr = stripAdSegments(textStr, false, streamInfo, isEnhanced);
                }
                postMessage({
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
                    numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
                    activeBackupPlayerType: null
                });
                return textStr;
            }
            const backupSearchStart = Date.now();
            const backupVariantByType = {};// diag: the variant each backup type offered this search, for the commit log
            let backupColdTokenFetches = 0;// diag: cold-cache token round-trips this backup search (0 = warm — encodings cache hit)
            let backupPlayerType = null;
            let backupM3u8 = null;
            const sameCodecByType = {};
            let fallbackM3u8 = null;
            let backupCommitReason = '';// why the committed backup was taken (noteBackupCommit)
            let backupCommitHasAds = false;
            let backupCommitFresh = false;// the committed playlist came from a token fetched on this search (a new session)
            let fallbackHasAds = false;
            let isDoingMinimalRequests = false;
            if (streamInfo.LastPlayerReload > Date.now() - PlayerReloadMinimalRequestsTime) {
                // When doing player reload there are a lot of requests which causes the backup stream to load in slow. Briefly prefer using a single version to prevent long delays
                isDoingMinimalRequests = true;
            }
            // Try pinned backup player type first if available
            const playerTypesToTry = PreferLowQualityBackup ? [...BackupPlayerTypes, 'autoplay'] : [...BackupPlayerTypes];
            // Roll-type gate: drop preroll-only candidates on a midroll. No log line — which
            // candidates were tried is already visible in the 'Blocking <type> ads' lines.
            if (streamInfo.IsMidroll && PrerollOnlyBackupPlayerTypes && PrerollOnlyBackupPlayerTypes.length) {
                for (let i = playerTypesToTry.length - 1; i >= 0; i--) {
                    if (PrerollOnlyBackupPlayerTypes.indexOf(playerTypesToTry[i]) !== -1) {
                        playerTypesToTry.splice(i, 1);
                    }
                }
            }
            if (streamInfo.PinnedBackupPlayerType) {
                const pinnedIndex = playerTypesToTry.indexOf(streamInfo.PinnedBackupPlayerType);
                if (pinnedIndex > 0) {
                    playerTypesToTry.splice(pinnedIndex, 1);
                    playerTypesToTry.unshift(streamInfo.PinnedBackupPlayerType);
                }
            }
            // Every backup type had ads on the last full search. Searching again on every poll
            // fetches a fresh access token per type, and a fresh token is a new viewer session
            // that Twitch can serve its own ad (a captured one opened on a 30s PREROLL), so a
            // backup that is never kept never gets to finish its ad. Each search also holds the
            // playlist for ~4s: a field log ran 22 searches in an 86s break and sat on a loading
            // circle for 83s of it. So for lastResortHoldMs after such a search only the committed backup is
            // fetched, on its cached token; if its ad ends it is taken as clean like any type.
            // An expired token fails the fetch, which clears the cache and ends the hold.
            // 10s since 68.5.125 / 715.0.86 (was 20s). 2026-12-09 (6cyx, page opened 4s into an 8-ad 186s
            // midroll, logged out): every type had the ad on the searches at 11s, 36s and 61s, and a
            // fresh site session was clean on the one at 83s, so the picture stayed black 80s. When a
            // clean session became possible between 61s and 83s is not known; a 10s hold looks twice as
            // often, at about twice the tokens while held (23 in that break).
            const lastResortHoldMs = 10000;
            // The hold is kept past lastResortHoldMs while a recorded session's ad ends within the next 10s and at least
            // 6s before main's, which is when the recheck below would serve it (68.5.136 / 715.0.97). A full search then
            // only opens fresh sessions, each with a new ad that ends later: 2026-12-10, a pre-roll, the search at the
            // hold's end spent 7 more tokens and found nothing; the recorded site-IOS session was served 3.3s after it.
            // Bounded: once that ad is 10s over and the session still not served, the hold runs out as before.
            let heldSessionDue = null;
            if (streamInfo.AllBackupsAdLadenAt > 0 && (Date.now() - streamInfo.AllBackupsAdLadenAt) >= lastResortHoldMs && streamInfo.HeldSessionRecheck) {
                const dueMainAdEnd = Math.max(streamInfo.AdPodEndAt || 0, streamInfo.AdDeclaredEndAt || 0);
                const dueMainEdge = getPlaylistEdgeMs(textStr);
                if (dueMainAdEnd > 0 && dueMainEdge > 0) {
                    for (const [dueType, dueSession] of streamInfo.HeldSessionRecheck.sessions) {
                        if (dueType === streamInfo.LastCommittedBackupPlayerType || !(dueSession.adEnd > 0) || dueMainAdEnd - dueSession.adEnd < 6000) { continue; }
                        const dueInMs = dueSession.adEnd - dueMainEdge;
                        if (dueInMs < 10000 && dueInMs > -10000 && (!heldSessionDue || dueInMs < heldSessionDue.dueInMs)) {
                            heldSessionDue = { type: dueType, dueInMs: dueInMs };
                        }
                    }
                }
            }
            const holdingLastResort = streamInfo.AllBackupsAdLadenAt > 0
                && ((Date.now() - streamInfo.AllBackupsAdLadenAt) < lastResortHoldMs || !!heldSessionDue)
                && !!streamInfo.LastCommittedBackupPlayerType
                && !!streamInfo.BackupEncodingsM3U8Cache[streamInfo.LastCommittedBackupPlayerType];
            // On a held poll the reorders below are discarded, so they are skipped: their log
            // lines would describe a search order that is not used. The same holds for the
            // fast-autoplay move on the search after a hold runs out with autoplay held: the
            // held type is moved last below, so "probing autoplay first" would be false.
            const heldAutoplayTriedLast = !holdingLastResort && streamInfo.AllBackupsAdLadenAt > 0
                && streamInfo.LastCommittedBackupPlayerType === 'autoplay';
            // FastAutoplayFirstTry: prepend autoplay when prior break exhausted Source-tier.
            // Periodic re-probe every Nth consecutive fast-autoplay win — catches channel
            // recovery (Twitch reversing CSAI delivery).
            if (!holdingLastResort && !heldAutoplayTriedLast && FastAutoplayFirstTry && streamInfo.LastBreakUsedEscapeHatch && PreferLowQualityBackup && !(streamInfo.MainHeldForAdsAt > 0)) {// main held: no search worth reordering
                const FastAutoplayReprobeInterval = 5;
                const consecutive = streamInfo.FastAutoplayConsecutive || 0;
                if (consecutive >= FastAutoplayReprobeInterval) {
                    streamInfo.FastAutoplayConsecutive = 0;
                    if (!streamInfo.LoggedFastAutoplayReprobeThisBreak) {
                        streamInfo.LoggedFastAutoplayReprobeThisBreak = true;
                        console.log('[AD DEBUG] Fast-autoplay re-probe — testing Source-tier after ' + consecutive + ' consecutive fast-autoplay breaks (channel-recovery check)');
                    }
                } else {
                    const autoplayIdx = playerTypesToTry.indexOf('autoplay');
                    if (autoplayIdx > 0) {
                        playerTypesToTry.splice(autoplayIdx, 1);
                        playerTypesToTry.unshift('autoplay');
                        if (!streamInfo.LoggedFastAutoplayThisBreak) {
                            streamInfo.LoggedFastAutoplayThisBreak = true;
                            // LastBreakUsedEscapeHatch is set at the autoplay commit and read at
                            // the next backup-search entry, which on a long break is the SAME
                            // break — a field log (channel warn, v129, 76.6s CSAI-only break)
                            // shows this line directly after 'Autoplay backup committed ... after
                            // 4 Source type(s) ad-laden'. Reordering is right either way; saying
                            // "prior break" when it was this one is the log stating more than it
                            // knows. LoggedBackupAdsByType is cleared at break teardown, so a
                            // non-empty set of 4 means the exhaustion happened this break.
                            const exhaustedThisBreak = (streamInfo.LoggedBackupAdsByType?.size || 0) >= 4;
                            console.log('[AD DEBUG] Fast-autoplay first-try — '
                                + (exhaustedThisBreak
                                    ? 'Source-tier already exhausted this break'
                                    : 'prior break exhausted Source-tier')
                                + '; probing autoplay first');
                        }
                    }
                }
            }
            // Real-time contamination reorder: on poll 2+ of a break, move types that were
            // already logged as ad-laden earlier in the same break to the end of iteration.
            // Lets untried/clean types (typically autoplay on SSAI-heavy channels like warn)
            // get tried first instead of re-checking types we already know are contaminated.
            // LoggedBackupAdsByType is populated below at the "also has ads" log site and
            // cleared at end-of-break, so this is per-break adaptive.
            if (!holdingLastResort && streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.size > 0) {
                const clean = [];
                const contam = [];
                for (const t of playerTypesToTry) {
                    if (streamInfo.LoggedBackupAdsByType.has(t)) contam.push(t);
                    else clean.push(t);
                }
                if (contam.length > 0 && clean.length > 0) {
                    playerTypesToTry.length = 0;
                    playerTypesToTry.push(...clean, ...contam);
                    if (!streamInfo.LoggedContamReorderThisBreak) {
                        streamInfo.LoggedContamReorderThisBreak = true;
                        console.log('[AD DEBUG] Contamination-aware reorder — trying [' + clean.join(', ') + '] before known-contaminated [' + contam.join(', ') + ']');
                    }
                }
            }
            // Within PlayerReloadMinimalRequestsTime of a reload, take the first answer rather than
            // cycling every type (isDoingMinimalRequests, below). That used to start at a fixed
            // index -- 2, which was "autoplay" back when the list was
            // shorter -- applied AFTER the pinned, fast-autoplay and contamination reorders, so it
            // skipped whatever those had put first and committed an arbitrary type, ad-laden or not.
            // Start at 0 instead, with the type this break already committed in front, since that is
            // the stream the player was on. A committed type known to carry ads this break is left
            // where the contamination reorder put it. (rrro0orrr/TwitchAdSolutions 41827be.)
            if (isDoingMinimalRequests && streamInfo.LastCommittedBackupPlayerType
                && !(streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.has(streamInfo.LastCommittedBackupPlayerType))) {
                const committedIndex = playerTypesToTry.indexOf(streamInfo.LastCommittedBackupPlayerType);
                if (committedIndex > 0) {
                    playerTypesToTry.splice(committedIndex, 1);
                    playerTypesToTry.unshift(streamInfo.LastCommittedBackupPlayerType);
                }
            }
            // A session the hold's recheck served stays first for the rest of the break: it is known clean, and with
            // pinning off nothing else puts it there, so the search would try fresh tokens (each a new ad) before it.
            if (streamInfo.HeldSessionRecheck && streamInfo.HeldSessionRecheck.selectedType
                && streamInfo.HeldSessionRecheck.selectedType === streamInfo.LastCommittedBackupPlayerType) {
                const servedIndex = playerTypesToTry.indexOf(streamInfo.LastCommittedBackupPlayerType);
                if (servedIndex > 0) {
                    playerTypesToTry.splice(servedIndex, 1);
                    playerTypesToTry.unshift(streamInfo.LastCommittedBackupPlayerType);
                }
            }
            if (holdingLastResort) {
                if (heldSessionDue && !streamInfo.BreakCommitNotes.has('holdextended')) {
                    streamInfo.BreakCommitNotes.add('holdextended');
                    console.log('[AD DEBUG] Hold kept past 10s: the recorded ' + heldSessionDue.type + ' session\'s ad '
                        + (heldSessionDue.dueInMs > 0 ? 'ends in about ' + (heldSessionDue.dueInMs / 1000).toFixed(1) + 's' : 'has just ended')
                        + ', before the main stream\'s, so it is rechecked instead of a search with new tokens');
                }
                playerTypesToTry.length = 0;
                playerTypesToTry.push(streamInfo.LastCommittedBackupPlayerType);
            } else if (streamInfo.AllBackupsAdLadenAt > 0 && streamInfo.LastCommittedBackupPlayerType) {
                // The hold ran out with every type ad-laden last time: search in full, but try
                // the committed backup last. If every type still has ads it is the last resort
                // again, on its own token, rather than a fresh session whose ad starts over.
                const heldIndex = playerTypesToTry.indexOf(streamInfo.LastCommittedBackupPlayerType);
                if (heldIndex !== -1 && heldIndex !== playerTypesToTry.length - 1) {
                    playerTypesToTry.splice(heldIndex, 1);
                    playerTypesToTry.push(streamInfo.LastCommittedBackupPlayerType);
                }
            }
            // Main held through the ad (see the numbering check before the commit): no further search this break
            // (testing 715.0.84). Release re-searches every 20s; in six held field breaks every re-search came back
            // numbered from 0 with its own ad, ~6 fresh tokens each time, each a new session Twitch can give an ad
            // to, while main releases itself when its ad ends. Cleared at break start, teardown and on any commit.
            // Set only on AVC streams, so isEnhanced needs no test here.
            const holdingMain = streamInfo.MainHeldForAdsAt > 0;
            if (holdingMain) { playerTypesToTry.length = 0; }
            let freezeSwitch = null;// a clean type found during a freeze, reported once the commit is final
            for (let playerTypeIndex = 0; !backupM3u8 && playerTypeIndex < playerTypesToTry.length; playerTypeIndex++) {
                const playerType = playerTypesToTry[playerTypeIndex];
                const realPlayerType = playerType.replace('-CACHED', '');
                const failedAt = streamInfo.FailedBackupPlayerTypes.get(realPlayerType);
                // 5s (was 15s): in the CSAI-flip world a contaminated backup type can
                // recover within seconds; the 15s lockout kept us off a now-clean type far
                // too long (TTV-AB/GosuDRM v8.0.0 "reduced ad-induced stalling"). Tradeoff:
                // ~3x more retry fetches — watched via the cold/warm token-fetch log (#228).
                if (failedAt && (Date.now() - failedAt) < 5000) {
                    continue;
                }
                const isFullyCachedPlayerType = playerType != realPlayerType;
                for (let i = 0; i < 2; i++) {
                    // This caches the m3u8 if it doesn't have ads. If the already existing cache has ads it fetches a new version (second loop)
                    let isFreshM3u8 = false;
                    let encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType];
                    if (!encodingsM3u8) {
                        isFreshM3u8 = true;
                        backupColdTokenFetches++;
                        streamInfo.BreakTokenFetches++;
                        try {
                            const backupSignedOut = BackupTokensSignedOut === true && !streamInfo.SignedInBackupFallback;
                            const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, realPlayerType, backupSignedOut);
                            if (accessTokenResponse.status === 200) {
                                const accessToken = await accessTokenResponse.json();
                                // Twitch returns streamPlaybackAccessToken in two observed shapes:
                                //   { data: { streamPlaybackAccessToken: {...} } } (most player types)
                                //   { streamPlaybackAccessToken: {...} } (flatter, observed for 'embed')
                                // Accept either. Field-observed silently dropping embed backup otherwise.
                                const spat = accessToken?.data?.streamPlaybackAccessToken || accessToken?.streamPlaybackAccessToken;
                                if (!spat) {
                                    const errInfo = accessToken?.errors ? ' errors: ' + JSON.stringify(accessToken.errors).substring(0, 300) : '';
                                    console.log('[AD DEBUG] GQL response missing streamPlaybackAccessToken for ' + realPlayerType + '. Response keys: ' + JSON.stringify(Object.keys(accessToken || {})) + errInfo);
                                    streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                                    streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                                    if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                        streamInfo.LoggedTokenFailureStreak = true;
                                        console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                                    }
                                    if (backupSignedOut) { noteSignedOutBackupFailure(streamInfo, realPlayerType, 'no token'); }
                                    continue;
                                }
                                const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                                urlInfo.searchParams.set('sig', spat.signature);
                                urlInfo.searchParams.set('token', spat.value);
                                // Every backup gets its own playback session: the page's play_session_id would tie it to the
                                // page's session and its ad decision (signed out since 68.5.137, every backup since 68.5.140;
                                // TTV-AB 36.0.0 and 42.0.0). Replaced only when present, so the request never gains a parameter
                                // the page did not send.
                                if (urlInfo.searchParams.has('play_session_id')) {
                                    let backupPlaySession = '';
                                    for (let c = 0; c < 32; c++) { backupPlaySession += '0123456789abcdef'.charAt(Math.floor(Math.random() * 16)); }
                                    urlInfo.searchParams.set('play_session_id', backupPlaySession);
                                }
                                // Only for a candidate carrying a platform suffix: twizen set the
                                // usher player_type as well as the token's, and that pairing is
                                // what their captures measured. Every other candidate keeps
                                // inheriting the page's param, so this stays an isolated test.
                                const usherCandidate = parseBackupCandidate(realPlayerType);
                                if (usherCandidate.hasPlatformSuffix) {
                                    urlInfo.searchParams.set('player_type', usherCandidate.playerType);
                                }
                                const encodingsM3u8Response = await fetchWithTimeout(realFetch, urlInfo.href, 8000, 'Usher backup fetch (' + realPlayerType + ')');
                                if (encodingsM3u8Response.status === 200) {
                                    encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType] = await encodingsM3u8Response.text();
                                    streamInfo.ConsecutiveTokenFetchFailures = 0;
                                    streamInfo.LoggedTokenFailureStreak = false;
                                    if (backupSignedOut) { streamInfo.SignedOutRefusedTypes.clear(); }
                                } else {
                                    console.log('[AD DEBUG] Usher HTTP ' + encodingsM3u8Response.status + ' for ' + realPlayerType + (backupSignedOut ? ' (signed-out token)' : ''));
                                    if (backupSignedOut && encodingsM3u8Response.status >= 400 && encodingsM3u8Response.status < 500) {
                                        noteSignedOutBackupFailure(streamInfo, realPlayerType, 'usher HTTP ' + encodingsM3u8Response.status);
                                    }
                                }
                            } else {
                                let errorBody = '';
                                try { errorBody = ' — ' + (await accessTokenResponse.text()).substring(0, 200); } catch {}
                                console.log('[AD DEBUG] Access token HTTP ' + accessTokenResponse.status + ' for ' + realPlayerType + (accessTokenResponse.status === 403 ? ' (integrity: ' + (ClientIntegrityHeader ? 'present' : 'missing') + ')' : '') + errorBody);
                                streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                                streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                                if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                    streamInfo.LoggedTokenFailureStreak = true;
                                    console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                                }
                            }
                        } catch (err) {
                            console.log('[AD DEBUG] Access token failed for ' + realPlayerType + ': ' + err.message);
                            streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                            streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                            if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                streamInfo.LoggedTokenFailureStreak = true;
                                console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                            }
                        }
                    }
                    if (encodingsM3u8) {
                        try {
                            // Blanked for the swap either way under SameCodecBackup: a cross-family pick is never the same codec, so
                            // that poll is stripped whole (stripEnhanced) and the AVC reload follows on it.
                            const streamM3u8Url = getStreamUrlForResolution(encodingsM3u8, currentResolution, streamInfo, isEnhanced && !!streamInfo.ModifiedM3U8 && (streamInfo.IsUsingModifiedM3U8 || deferEnhancedReload));
                            backupVariantByType[playerType] = describeVariant(encodingsM3u8, streamM3u8Url);
                            if (deferEnhancedReload) { sameCodecByType[playerType] = isSameCodecVariant(currentResolution, encodingsM3u8, streamM3u8Url); }
                            const streamM3u8Response = await fetchWithTimeout(realFetch, streamM3u8Url, 8000, 'Backup variant fetch (' + playerType + ')');
                            if (streamM3u8Response.status == 200) {
                                const m3u8Text = absolutizePlaylistUris(await streamM3u8Response.text(), streamM3u8Url);
                                if (m3u8Text) {
                                    // Once per fetch; read below. An ad that is over counts as clean: Twitch keeps the ad block and its
                                    // markers ~30s after the ad, and once its live marker has 2 live segments behind the block, the early
                                    // release below drops the block from the served playlist, as it does for main (68.5.118).
                                    const backupHasAds = hasAdTags(m3u8Text) && !(EarlyAdRelease && IsAdStrippingEnabled && getLiveMarkerAdOver(m3u8Text, 2).over);
                                    // A clean backup dated more than 20s behind main is passed over like an ad-laden one, so the
                                    // search goes on to the next type instead of committing it and then holding main for the rest
                                    // of the break over one stale session (the check before the commit, 68.5.127). AVC with
                                    // stripping only, as that check is: elsewhere main cannot be held.
                                    let backupBehindMs = 0;
                                    if (!backupHasAds && !isEnhanced && IsAdStrippingEnabled) {
                                        const mainEdgeAt = getPlaylistEdgeMs(textStr);
                                        const backupEdgeAt = getPlaylistEdgeMs(m3u8Text);
                                        if (mainEdgeAt > 0 && backupEdgeAt > 0) { backupBehindMs = mainEdgeAt - backupEdgeAt; }
                                    }
                                    const backupUsable = !backupHasAds && !(backupBehindMs > 20000);
                                    if (!backupHasAds && !backupUsable && !streamInfo.BreakCommitNotes.has('behind:' + playerType)) {
                                        streamInfo.BreakCommitNotes.add('behind:' + playerType);
                                        console.log('[AD DEBUG] Backup stream (' + playerType + ') has no ad but runs ' + (backupBehindMs / 1000).toFixed(1) + 's behind main — trying the next type');
                                    }
                                    if (playerType == FallbackPlayerType) {
                                        fallbackM3u8 = m3u8Text;
                                        fallbackHasAds = backupHasAds;
                                    }
                                    if ((backupUsable && (SimulatedAdsDepth == 0 || playerTypeIndex >= SimulatedAdsDepth - 1)) || (!fallbackM3u8 && playerTypeIndex >= playerTypesToTry.length - 1)) {
                                        if ((streamInfo.ConsecutiveAllStrippedPolls || 0) >= 2 && !backupHasAds) {
                                            // Logged (and the rescue flag set) after the numbering check below, only if this backup is still served then.
                                            freezeSwitch = { type: playerType, from: streamInfo.LastCommittedBackupPlayerType };
                                        }
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        backupCommitReason = backupHasAds ? (holdingLastResort ? 'last resort' : 'last type tried, no fallback fetched') : 'clean';// a held poll tries only the held type, so it lands here unless that is the fallback type
                                        backupCommitHasAds = backupHasAds;
                                        backupCommitFresh = isFreshM3u8;
                                        break;
                                    }
                                    // Keep this ad-laden session for the hold's recheck below (TTV-AB 32.0.0): its ad ends
                                    // within the break, and rechecking it costs a playlist fetch, not a new token. The
                                    // newest per type, full quality only (autoplay is the 360p last resort) and AVC only.
                                    if (backupHasAds && !isEnhanced && realPlayerType !== 'autoplay') {
                                        if (!streamInfo.HeldSessionRecheck) { streamInfo.HeldSessionRecheck = { sessions: new Map(), checks: 0, adFree: 0, firstAdFreeAt: 0, selectedType: '', selectedAt: 0, skipLogged: false }; }
                                        // A fresh session for a type already watched has its own new ad, which ends later: keep whichever ends first.
                                        const heldAdWindow = getDeclaredAdWindow(m3u8Text);
                                        const heldAdEnd = Math.max(heldAdWindow.podEndMs, heldAdWindow.endMs);
                                        const heldKnown = streamInfo.HeldSessionRecheck.sessions.get(playerType);
                                        if (!heldKnown || !(heldKnown.adEnd > 0) || (heldAdEnd > 0 && heldAdEnd < heldKnown.adEnd)) {
                                            streamInfo.HeldSessionRecheck.sessions.set(playerType, { encodingsM3u8: encodingsM3u8, url: streamM3u8Url, adEnd: heldAdEnd, cleanEdge: 0, lookedAt: 0 });
                                        }
                                    }
                                    if (backupHasAds) {
                                        if (!streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType = new Set();
                                        if (!streamInfo.LoggedBackupAdsByType.has(playerType)) {
                                            streamInfo.LoggedBackupAdsByType.add(playerType);
                                            // Its own ad's declared length and end against the main stream's: a backup only helps if its ad
                                            // ends sooner, and on a pre-roll each backup's ad starts later than main's.
                                            const backupAdWindow = getDeclaredAdWindow(m3u8Text);
                                            const backupAdEnd = Math.max(backupAdWindow.podEndMs, backupAdWindow.endMs);
                                            const mainAdEnd = Math.max(streamInfo.AdPodEndAt || 0, streamInfo.AdDeclaredEndAt || 0);
                                            let backupAdNote = ' (no ad length declared)';
                                            if (backupAdEnd > 0) {
                                                const endDiff = mainAdEnd > 0 ? (backupAdEnd - mainAdEnd) / 1000 : NaN;
                                                backupAdNote = ' (' + (backupAdWindow.podSeconds > 0 ? backupAdWindow.podSeconds + 's pod' : backupAdWindow.seconds.toFixed(1) + 's declared')
                                                    + (!Number.isFinite(endDiff) ? '' : Math.abs(endDiff) < 0.5 ? ', ends with the main stream\'s ad'
                                                        : ', ends ' + Math.abs(endDiff).toFixed(1) + 's ' + (endDiff > 0 ? 'after' : 'before') + ' the main stream\'s ad') + ')';
                                            }
                                            console.log('[AD DEBUG] Backup stream (' + playerType + ') also has ads' + (streamInfo.AdBreakStartedAt ? ' ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : '') + backupAdNote);
                                        }
                                    }
                                    if (isFullyCachedPlayerType) {
                                        break;
                                    }
                                    // Keep iterating other player types in case one is clean.
                                    // Take ad-laden backup as last resort: minimal-requests window,
                                    // 3+ ad breaks with 0 strips (false positive), or final type tried.
                                    if (isDoingMinimalRequests || streamInfo.ConsecutiveZeroStripBreaks >= 3 || playerTypeIndex >= playerTypesToTry.length - 1) {
                                        if (playerTypeIndex >= playerTypesToTry.length - 1 && !isDoingMinimalRequests && streamInfo.ConsecutiveZeroStripBreaks < 3) {
                                            if (!holdingLastResort) {
                                                if (!(streamInfo.MainHeldForAdsAt > 0)) {// with main held, the check before the commit overrides this, so the line would say something untrue on every search
                                                    console.log('[AD DEBUG] All backup player types ad-laden — taking ' + playerType + ' as last-resort fallback, holding it for 10s instead of searching every poll' + (streamInfo.AdBreakStartedAt ? ' (' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break)' : ''));
                                                }
                                                streamInfo.AllBackupsAdLadenAt = Date.now();
                                            }
                                        }
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        backupCommitReason = isDoingMinimalRequests ? 'minimal requests after a reload' : (streamInfo.ConsecutiveZeroStripBreaks >= 3 ? 'the last 3+ breaks stripped nothing' : 'last resort');
                                        backupCommitHasAds = backupHasAds;
                                        backupCommitFresh = isFreshM3u8;
                                        break;
                                    }
                                }
                            } else {
                                console.log('[AD DEBUG] Backup stream fetch failed for ' + playerType + ' (status ' + streamM3u8Response.status + ')');
                            }
                        } catch (err) {
                            console.log('[AD DEBUG] Backup stream error for ' + playerType + ': ' + err.message);
                        }
                    }
                    streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
                    if (isFreshM3u8) {
                        break;
                    }
                }
            }
            // Held-session recheck (TTV-AB 32.0.0, bd603f93). While the all-ad-laden hold plays, the hold
            // fetched only its own type above. Every other full-quality session this break found ad-laden is
            // rechecked too, on the playlist URL it already has: no new token, so no new viewer session for
            // Twitch to give its own ad. A session is served once two looks in a row are ad-free with an
            // advancing MEDIA-SEQUENCE, the same rule upstream uses, so one stale or cached answer cannot
            // select it. At most 4 are fetched, in parallel with a 3s timeout, so a held poll waits on the
            // slowest of them only. A failed fetch (an expired token) drops that session.
            const heldRecheck = streamInfo.HeldSessionRecheck;
            let heldServedType = '', heldServedMaster = '';
            // Also while main is held (68.5.134 / 715.0.95): that hold is set by one backup's numbering, and the other
            // sessions found ad-laden may share main's numbering and end their ad sooner (2026-12-09, aspen: autoplay
            // numbered from 183 held main, while full-quality sessions numbered in line with it ended 8.5-14.5s first).
            // A rechecked session still faces the numbering check below.
            if ((holdingLastResort || streamInfo.MainHeldForAdsAt > 0) && heldRecheck && (!backupM3u8 || backupCommitHasAds) && !isEnhanced) {
                // A session one look into confirming goes first, then the one looked at longest ago, so every session
                // is seen within a couple of polls rather than the same 4 every time (upstream orders them so too).
                const heldCandidates = [...heldRecheck.sessions].filter((entry) => !holdingLastResort || entry[0] !== streamInfo.LastCommittedBackupPlayerType)
                    .sort((a, b) => ((b[1].cleanEdge > 0) - (a[1].cleanEdge > 0)) || (a[1].lookedAt - b[1].lookedAt)).slice(0, 4);
                const heldLooks = await Promise.all(heldCandidates.map(async (entry) => {
                    try {
                        const heldResponse = await fetchWithTimeout(realFetch, entry[1].url, 3000, 'Held session recheck (' + entry[0] + ')');
                        if (heldResponse.status !== 200) { return { type: entry[0], session: entry[1], text: '' }; }
                        return { type: entry[0], session: entry[1], text: absolutizePlaylistUris(await heldResponse.text(), entry[1].url) };
                    } catch {
                        return { type: entry[0], session: entry[1], text: '' };
                    }
                }));
                let heldSelected = null;
                for (const look of heldLooks) {
                    look.session.lookedAt = Date.now();
                    if (!look.text) { heldRecheck.sessions.delete(look.type); continue; }
                    heldRecheck.checks++;
                    // Over by the search's own rule: no ad marker, or Twitch's live marker with 2 live segments behind the
                    // held block (the markers stay ~30s after the ad; the early release below drops the block).
                    const heldLive = getLiveMarkerAdOver(look.text, 2);
                    if (hasAdTags(look.text) && !(EarlyAdRelease && IsAdStrippingEnabled && heldLive.over)) { look.session.cleanEdge = 0; continue; }
                    heldRecheck.adFree++;
                    if (!heldRecheck.firstAdFreeAt) { heldRecheck.firstAdFreeAt = Date.now(); }
                    // Fresh by the playlist's leading edge: MEDIA-SEQUENCE stays frozen while the held block remains.
                    const heldEdge = getPlaylistEdgeMs(look.text);
                    if (heldSelected || !(heldEdge > 0)) { continue; }
                    if (!(look.session.cleanEdge > 0 && heldEdge > look.session.cleanEdge)) { look.session.cleanEdge = heldEdge; continue; }
                    // Worth a switch only if main's own ad ends well after this one: main is released the same way
                    // once its ad is over, so the gain is the gap between the two ends, and each switch is a splice.
                    const heldResumedAt = heldLive.liveResumeMs > 0 ? heldLive.liveResumeMs : heldEdge - 4000;
                    const mainAdEndAt = Math.max(streamInfo.AdPodEndAt || 0, streamInfo.AdDeclaredEndAt || 0);
                    if (mainAdEndAt > 0 && mainAdEndAt - heldResumedAt < 6000) {
                        if (!heldRecheck.skipLogged) {
                            heldRecheck.skipLogged = true;
                            console.log('[AD DEBUG] Held session (' + look.type + ') ad over, but the main stream\'s ad ends only ' + Math.max(0, (mainAdEndAt - heldResumedAt) / 1000).toFixed(1) + 's later — staying for it');
                        }
                        continue;
                    }
                    heldSelected = look;
                }
                if (heldSelected) {
                    backupVariantByType[heldSelected.type] = describeVariant(heldSelected.session.encodingsM3u8, heldSelected.session.url);
                    heldRecheck.sessions.delete(heldSelected.type);
                    backupPlayerType = heldSelected.type;
                    backupM3u8 = heldSelected.text;
                    backupCommitReason = 'clean';
                    backupCommitHasAds = false;
                    backupCommitFresh = false;
                    // A clean session ends the hold, as a clean full search does. Kept, the hold would run out and its
                    // full search would try this type last, after up to 8 fresh tokens that can each open a new ad.
                    streamInfo.AllBackupsAdLadenAt = 0;
                    heldServedType = heldSelected.type;// cached and logged after the numbering check, only if it is still served then
                    heldServedMaster = heldSelected.session.encodingsM3u8;
                }
            }
            if (!backupM3u8 && fallbackM3u8) {
                // Don't fall back to a type we've already marked contaminated this break.
                // Without this guard, when all Source types go ad-laden mid-break the iteration
                // ends with no clean commit AND fallbackM3u8 still pointing at FallbackPlayerType's
                // ad-laden m3u8 — we'd silently re-commit the same contaminated site on every poll
                // (no "Blocking ads" log because ActiveBackupPlayerType unchanged), and the user
                // sees the full ad pod with no indication of failure. Better to leave backupM3u8
                // null and let the "No ad-free backup stream found" log fire so it's visible.
                if (streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.has(FallbackPlayerType)) {
                    console.log('[AD DEBUG] Skipping fallback to ' + FallbackPlayerType + ' — marked contaminated this break (' + [...streamInfo.LoggedBackupAdsByType].join(', ') + ' all ad-laden)');
                } else {
                    backupPlayerType = FallbackPlayerType;
                    backupM3u8 = fallbackM3u8;
                    backupCommitReason = 'fallback type ' + FallbackPlayerType;
                    backupCommitHasAds = fallbackHasAds;
                    backupCommitFresh = false;
                }
            }
            // Stale-commit guard: multiple processM3U8 calls can be in flight concurrently for
            // the same streamInfo. If this backup search started during the ad break but
            // completed AFTER a later poll already ran the end-of-break reset, committing the
            // backup here would overwrite cleared state and feed stale playlist data to the
            // player (PR #124 from release). Check IsShowingAd to discard stale results.
            // A backup is served only if it continues main's segment numbering. A session opened during an ad
            // gets its own pre-roll and is numbered from 0, so mid-stream it sits far behind main, and a player
            // handed it waits for numbers above the ones it already has: 2026-12-08, an embed session at 0-26
            // against main at 213 left the player paused 42s until a reload. Then main is kept and its own ad
            // blanked, so the numbering never jumps and the early release continues into live. Not on HEVC/AV1,
            // where a blanked segment is error 4000. Backups that share main's numbering (within 10 either way) and are dated within 20s of it are never affected.
            // Testing (715.0.105, log-only): when the check below would refuse a backup for its numbering, say what renumbering
            // it by Twitch's live sequence would give, once per type per break. Nothing is served differently.
            if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled && !streamInfo.BreakCommitNotes.has('renum:' + backupPlayerType)) {
                const renumMain = parseInt((textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1], 10);
                const renumBackup = parseInt((backupM3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1], 10);
                const renumMainEnd = renumMain + (textStr.match(/^#EXTINF:/gm) || []).length;
                const renumBackupEnd = renumBackup + (backupM3u8.match(/^#EXTINF:/gm) || []).length;
                if (renumBackup < renumMain - 10 || renumBackupEnd > renumMainEnd + 10) {
                    const renum = describeLiveSequenceRenumber(textStr, backupM3u8);
                    const renumKey = (renum ? 'renum:' : 'renumx:') + backupPlayerType;
                    if (!streamInfo.BreakCommitNotes.has(renumKey)) {
                        streamInfo.BreakCommitNotes.add(renumKey);
                        console.log('[AD DEBUG] Numbering check: the ' + backupPlayerType + ' backup (#' + renumBackup + '-' + (renumBackupEnd - 1) + ', main #' + renumMain + '-' + (renumMainEnd - 1) + ') '
                            + (renum || 'has no live segment with a live sequence number on this poll, so it cannot be renumbered yet') + ' — log only, served as before');
                    }
                }
            }
            if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled) {
                const mainSeqNow = parseInt((textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1], 10);
                const backupSeqNow = parseInt((backupM3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1], 10);
                const numberedBehind = Number.isFinite(mainSeqNow) && Number.isFinite(backupSeqNow) && backupSeqNow < mainSeqNow - 10;
                // The same rule on Twitch's own clock (68.5.127 / 715.0.88): a backup whose newest segment is
                // dated more than 20s before main's is behind live, whatever its numbering. The player lines
                // the two up by stream time, so at the release it skips the gap: on 2026-12-09 a clean
                // signed-out autoplay backup served a whole break, then the player jumped 63.6s forward
                // (buffered 1541.4-1571.3, then 1634.9-1646.9) when main came back. Every other release
                // switch logged lined up within 2.8-6.0s, so 20s is well clear of normal.
                const mainEdgeMs = getPlaylistEdgeMs(textStr);
                const backupEdgeMs = getPlaylistEdgeMs(backupM3u8);
                const edgeBehindMs = mainEdgeMs > 0 && backupEdgeMs > 0 ? mainEdgeMs - backupEdgeMs : 0;
                const edgeBehind = !numberedBehind && edgeBehindMs > 20000;
                // And numbered far ahead (68.5.130 / 715.0.91): a main session opened during a pre-roll is numbered from 0,
                // while signed-out backup sessions are numbered like a stream in progress, thousands higher, for the rest
                // of the page session. Every switch then crosses that gap: on 2026-12-09 (sugarfree) the player froze 6.1s
                // going onto such a backup and 29.9s coming back to main when it was held, until a reload. Compared on the
                // newest segment of each, because main's MEDIA-SEQUENCE stands still through an ad while a backup's moves on.
                const mainEndNow = mainSeqNow + (textStr.match(/^#EXTINF:/gm) || []).length;
                const backupEndNow = backupSeqNow + (backupM3u8.match(/^#EXTINF:/gm) || []).length;
                const numberedAhead = !numberedBehind && !edgeBehind && Number.isFinite(mainEndNow) && Number.isFinite(backupEndNow) && backupEndNow > mainEndNow + 10;
                if (numberedBehind || edgeBehind || numberedAhead) {
                    if (!streamInfo.BreakCommitNotes.has('mainheld')) {
                        streamInfo.BreakCommitNotes.add('mainheld');
                        console.log('[AD DEBUG] Holding the main stream through the ad: the ' + backupPlayerType + ' backup '
                            + (numberedBehind
                                ? 'is a separate session numbered from segment ' + backupSeqNow + ', main is at ' + mainSeqNow + ', and a player switched to it would wait for segments it already has'
                                : numberedAhead
                                    ? 'is numbered far ahead of main (its newest segment #' + backupEndNow + ', main\'s #' + mainEndNow + '), and a player switched to it and back would wait for segments it already has'
                                    : 'runs ' + (edgeBehindMs / 1000).toFixed(1) + 's behind main (newest segment dated that much earlier), and the player would skip that much of the stream when main returns')
                            + (streamInfo.AdBreakStartedAt ? ' (' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break)' : ''));
                    }
                    streamInfo.MainHeldForAdsAt = Date.now();
                    streamInfo.AllBackupsAdLadenAt = 0;// the backup hold and its recheck would only offer such sessions again
                    streamInfo.ActiveBackupPlayerType = null;// the banner and later commits must not name a backup no longer served
                    streamInfo.LastServedBackupM3u8 = null;// nor may the release log describe a switch from one
                    backupM3u8 = null;
                    backupPlayerType = null;
                    backupCommitHasAds = false;
                }
            }
            if (backupM3u8) { streamInfo.MainHeldForAdsAt = 0; }
            if (heldServedType && backupM3u8 && backupPlayerType === heldServedType) {
                streamInfo.BackupEncodingsM3U8Cache[heldServedType] = heldServedMaster;// the polls that follow fetch it on this session
            } else if (heldServedType) {
                // Refused by the numbering check: its ad is over now, so left in the cache it would be the next search's
                // first clean answer, refused again, and that search would stop there without trying the other types.
                streamInfo.BackupEncodingsM3U8Cache[heldServedType] = null;
            }
            if (heldServedType && backupM3u8 && backupPlayerType === heldServedType && !heldRecheck.selectedAt) {
                heldRecheck.selectedAt = Date.now();
                heldRecheck.selectedType = heldServedType;
                console.log('[AD DEBUG] Held session (' + heldServedType + ') ad over on two rechecks' + (streamInfo.AdBreakStartedAt ? ' ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : '') + ' — serving it, no new token');
            }
            if (freezeSwitch && backupM3u8 && backupPlayerType === freezeSwitch.type) {
                const prevType = freezeSwitch.from;
                if (prevType && prevType !== backupPlayerType) {
                    console.log('[AD DEBUG] Cycle switched to different clean type (' + backupPlayerType + ', was ' + prevType + ') during freeze — recovered without reload');
                    // Only when we actually switched type: natural recovery still needs the end-of-break reload to refresh the buffer.
                    streamInfo.CycleRescuedThisBreak = true;
                } else if (!streamInfo.BreakCommitNotes.has('natural:' + backupPlayerType)) {// once per break per type: it repeats every clean poll of a freeze
                    streamInfo.BreakCommitNotes.add('natural:' + backupPlayerType);
                    console.log('[AD DEBUG] Same backup type (' + backupPlayerType + ') became clean during freeze — natural recovery');
                }
            }
            if (backupM3u8 && streamInfo.IsShowingAd) {
                // Also when the hold is only kept for a held session (heldSessionDue): a clean held backup ends it, so the next
                // poll searches in full as it would have at 10s, and can move off the low-quality fallback.
                if ((!holdingLastResort || heldSessionDue) && streamInfo.AllBackupsAdLadenAt > 0 && !backupCommitHasAds) {
                    streamInfo.AllBackupsAdLadenAt = 0;
                }
                if (!streamInfo.BreakCommitNotes.has('switchin')) {// the first move off main this break: where the player lands
                    streamInfo.BreakCommitNotes.add('switchin');
                    const switchNote = describeBackupSwitch(textStr, backupM3u8);
                    if (switchNote) { console.log('[AD DEBUG] Switch from main to the ' + backupPlayerType + ' backup — ' + switchNote); }
                }
                textStr = backupM3u8;
                streamInfo.ServedSource = backupPlayerType;
                streamInfo.LastCommittedBackupPlayerType = backupPlayerType;
                noteBackupCommit(streamInfo, backupPlayerType, backupCommitReason, backupCommitHasAds, backupCommitFresh);
                if (streamInfo.ActiveBackupPlayerType != backupPlayerType) {
                    streamInfo.ActiveBackupPlayerType = backupPlayerType;
                    // Auto-pin source-quality backup types (embed, site, popout) to skip failed types on next break.
                    // Never auto-pin low-quality types (autoplay, mobile_web) to avoid quality lock.
                    // Specifically: pinning 'autoplay' moves it from the last position in
                    // playerTypesToTry (where it's the intended last-resort) to position 0,
                    // which causes the iteration-end fallback to commit a different ad-laden
                    // Source type instead of autoplay's clean 360p backup.
                    const sourceQualityTypes = ['embed', 'site', 'popout', 'channel_home_live', 'dashboard'];
                    // Only a clean backup is pinned. Right after a reload (minimal requests) and for a
                    // fully cached type, the first answer is committed even when it carries ads, and so
                    // is the last resort when every type does; pinning those made the next break start
                    // by probing a type that had just served ads. Keeping the previous pin instead is
                    // harmless: the search moves past an ad-laden first type as it already does. The
                    // 360p shortcut below is deliberately left as it was.
                    // (xBandaku/TwitchAdSolutions 9f6f399, 1ecc961.)
                    if ((PinBackupPlayerType && backupPlayerType !== 'autoplay') || sourceQualityTypes.includes(backupPlayerType)) {
                        if (!backupCommitHasAds) {
                            streamInfo.PinnedBackupPlayerType = backupPlayerType;
                        } else {
                            console.log('[AD DEBUG] Backup (' + backupPlayerType + ') carried ads — not pinning it for the next break');
                        }
                    }
                    const backupVariant = backupVariantByType[backupPlayerType] || '';
                    const variantNote = backupVariant ? ', variant ' + backupVariant + (currentResolution && currentResolution.Resolution && backupVariant.split(' ')[0] !== currentResolution.Resolution ? ' (playing ' + currentResolution.Resolution + ')' : '') : '';
                    console.log(`[AD DEBUG] Blocking${(streamInfo.IsMidroll ? ' midroll ' : ' ')}ads (${backupPlayerType}) — backup found in ${Date.now() - backupSearchStart}ms${backupColdTokenFetches > 0 ? ` (cold cache: ${backupColdTokenFetches} token fetch${backupColdTokenFetches > 1 ? 'es' : ''})` : ' (warm cache)'}${BackupTokensSignedOut ? (streamInfo.SignedInBackupFallback ? ', signed-in token (signed-out ones refused on this channel)' : ', signed-out token') : ''}${variantNote}`);
                    // Autoplay is not always 360p: with signed-out tokens it can offer the full ladder (1080p60 on 2026-12-10).
                    const autoplayHeight = (backupVariant.match(/^\d+x(\d+)/) || [])[1];// no number when the variant is unknown
                    const autoplayTier = autoplayHeight ? autoplayHeight + 'p' : 'low-quality';
                    if (streamInfo.EscapeHatchFired) {
                        const qualityTier = backupPlayerType === 'autoplay' ? autoplayTier : 'Source';
                        console.log('[AD DEBUG] Post-escape backup: ' + backupPlayerType + ' (' + qualityTier + ') — recovered from sticky-path freeze');
                    } else if (backupPlayerType === 'autoplay' && PreferLowQualityBackup) {
                        const sourceTried = streamInfo.LoggedBackupAdsByType?.size || 0;
                        // An ad-laden last resort is blanked, so the picture is black until an ad ends: say so, and how long
                        // its own ad has left by its playlist (a reporter read "360p fallback" as a promise of a picture).
                        let autoplayAdNote = '';
                        if (backupCommitHasAds) {
                            const apAdWindow = getDeclaredAdWindow(backupM3u8);
                            const apAdLeftMs = Math.max(apAdWindow.podEndMs, apAdWindow.endMs) - getPlaylistEdgeMs(backupM3u8);
                            autoplayAdNote = '; it has its own ad too, blanked (a black picture)' + (apAdLeftMs > 0 && apAdLeftMs < 600000 ? ' for about ' + (apAdLeftMs / 1000).toFixed(0) + 's more by its playlist' : '')
                                + ', unless another session or the main stream comes clean first';
                        }
                        if (sourceTried === 0) {
                            console.log('[AD DEBUG] Autoplay backup committed — ' + autoplayTier + ' pinned from prior break (PreferLowQualityBackup)' + autoplayAdNote);
                            streamInfo.FastAutoplayConsecutive = (streamInfo.FastAutoplayConsecutive || 0) + 1;
                        } else {
                            const fullTried = sourceTried - (streamInfo.LoggedBackupAdsByType.has('autoplay') ? 1 : 0);// the set includes autoplay itself when it had ads
                            console.log('[AD DEBUG] Autoplay backup committed — ' + autoplayTier + ' fallback after ' + fullTried + ' full-quality type(s) ad-laden (PreferLowQualityBackup)' + autoplayAdNote);
                        }
                        if (FastAutoplayFirstTry && sourceTried >= 4) {
                            streamInfo.LastBreakUsedEscapeHatch = true;
                            streamInfo.FastAutoplayConsecutive = 0;
                        }
                    } else if (FastAutoplayFirstTry && backupPlayerType !== 'autoplay') {
                        streamInfo.LastBreakUsedEscapeHatch = false;
                        streamInfo.FastAutoplayConsecutive = 0;
                    }
                    streamInfo.LastBackupSwitch = Date.now();
                }
            } else if (backupM3u8 && !streamInfo.IsShowingAd) {
                console.log('[AD DEBUG] Discarded stale backup commit (' + backupPlayerType + ', ' + (Date.now() - backupSearchStart) + 'ms) — break ended during search');
            } else {
                if (!(streamInfo.MainHeldForAdsAt > 0)) { console.log('[AD DEBUG] No ad-free backup stream found — ads may leak. Tried: ' + playerTypesToTry.join(', ')); }
            }
            // TODO: strip should also fire on a backup/current codec mismatch (both ways) —
            // a cross-family backup commit (see the getStreamUrlForResolution fallback log)
            // still splices unstripped when the current stream is AVC or has no ModifiedM3U8.
            let sameCodecServed = false;
            if (deferEnhancedReload) {
                // Live media only: an ad segment on an HEVC/AV1 playlist is answered with a 403 (the AVC
                // blank would be error 4000), so a backup carrying any ad gets the AVC reload instead.
                sameCodecServed = !!(backupM3u8 && streamInfo.IsShowingAd && textStr === backupM3u8 && sameCodecByType[backupPlayerType]
                    && !hasAdTags(backupM3u8) && getHeldAdSegmentUrls(backupM3u8).length === 0);
                if (sameCodecServed) {
                    if (!streamInfo.LoggedSameCodecBackup) {
                        streamInfo.LoggedSameCodecBackup = true;
                        console.log('[AD DEBUG] Same-codec backup (SameCodecBackup): ' + backupPlayerType + ' has ' + currentResolution.Codecs + ' at ' + currentResolution.Resolution + ' — served without the reload onto AVC, so no reload in or out');
                    }
                } else if (streamInfo.IsShowingAd && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 && !recentlyReloaded) {
                    // IsShowingAd: polls run concurrently, and a teardown during this poll's search has already
                    // restored the original master; switching to AVC now would outlive the break.
                    console.log('[AD DEBUG] No same-codec backup (SameCodecBackup)' + (backupPlayerType ? ': ' + backupPlayerType + (sameCodecByType[backupPlayerType] ? ' has the same codec but carries ads' : ' offers a different codec, resolution or frame rate') : '') + (streamInfo.AdBreakStartedAt ? ', ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : '') + ' — reloading onto AVC, as without the flag');
                    streamInfo.IsUsingModifiedM3U8 = true;
                    streamInfo.LastPlayerReload = Date.now();
                    postMessage({
                        key: 'ReloadPlayer'
                    });
                }
            }
            const stripEnhanced = isEnhanced && streamInfo.ModifiedM3U8 && !sameCodecServed;
            if (IsAdStrippingEnabled || stripEnhanced) {
                if (EarlyAdRelease && backupM3u8 && textStr === backupM3u8 && backupPlayerType) {
                    textStr = applyEarlyAdRelease(textStr, streamInfo, backupPlayerType);
                }
                textStr = stripAdSegments(textStr, stripEnhanced, streamInfo, isEnhanced);
            } else if (!backupM3u8) {
                console.log('[AD DEBUG] Ad stripping disabled and no backup — ads WILL show');
            }
            if (backupM3u8 && streamInfo.IsShowingAd && streamInfo.LastCommittedBackupPlayerType === backupPlayerType) { streamInfo.LastServedBackupM3u8 = textStr; }// a reference, for describeReleaseJump
            // Log reload outcome on the poll after early reload triggered
            if (streamInfo.EarlyReloadAwaitingResult) {
                streamInfo.EarlyReloadAwaitingResult = false;
                if (textStr.includes(',live') && streamInfo.IsStrippingAdSegments) {
                    console.log('[AD DEBUG] Early reload result: partial — some live segments returned');
                } else if (!streamInfo.IsStrippingAdSegments) {
                    console.log('[AD DEBUG] Early reload result: clean — freeze ended');
                    // Reset trigger flag so subsequent freezes within the same pod can re-fire (bounded by EarlyReloadCount/PodLength)
                    streamInfo.EarlyReloadTriggered = false;
                } else {
                    console.log('[AD DEBUG] Early reload result: still ads — continuing recovery loop');
                    streamInfo.EarlyReloadTriggered = false;
                }
            }
            // Early reload during prolonged freeze: if we've been looping recovery segments
            // for N+ polls, trigger a reload to attempt fresh content. Bounded to one reload
            // per ad in the pod (e.g. 2-ad pod = up to 2 early reloads).
            const recoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;
            const maxEarlyReloads = recoveryThin ? Math.max(2, streamInfo.PodLength || 1) : Math.max(1, streamInfo.PodLength || 1);
            // Thin recovery cache fast path: when fewer than 3 live segments are cached
            // for fallback, the player will burn through them in seconds. Trigger early
            // reload immediately on the first all-stripped poll instead of waiting for
            // the normal threshold — the ~1-2s reload disruption is much shorter than
            // the strip+buffer-rebuild stall that would otherwise occur (~10-15s).
            const effectiveThreshold = recoveryThin ? 1 : EarlyReloadPollThreshold;
            // No early reload while every backup type had ads on the last full search. A reload
            // asks Twitch for a new session for the main stream: one more fresh token like the
            // ones that all just came back with ads. In the field log above both reloads came
            // back "still ads" within seconds; holding the backup is what lets that recover.
            const allBackupsAdLaden = streamInfo.AllBackupsAdLadenAt > 0 || streamInfo.MainHeldForAdsAt > 0;// a reload is a fresh session with its own ad either way
            if (allBackupsAdLaden && EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= effectiveThreshold && !streamInfo.LoggedEarlyReloadSkipThisBreak) {
                streamInfo.LoggedEarlyReloadSkipThisBreak = true;
                console.log('[AD DEBUG] Early reload skipped — every backup type had ads, so a new session would too; holding the backup instead');
            }
            // As on the sticky path: no early reload within 3s of a reload, which already replaces the player.
            const ownEarlyReload = streamInfo.EarlyReloadSentAt > 0 && streamInfo.LastPlayerReload >= streamInfo.EarlyReloadSentAt && streamInfo.LastPlayerReload - streamInfo.EarlyReloadSentAt < 5000;
            const reloadJustSent = streamInfo.LastPlayerReload > 0 && (Date.now() - streamInfo.LastPlayerReload) < 3000 && !ownEarlyReload;
            if (reloadJustSent && !allBackupsAdLaden && EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= effectiveThreshold && !streamInfo.EarlyReloadTriggered) {
                if (!streamInfo.LoggedEarlyReloadAfterReload) {
                    streamInfo.LoggedEarlyReloadAfterReload = true;
                    console.log('[AD DEBUG] Early reload skipped — the player was reloaded ' + ((Date.now() - streamInfo.LastPlayerReload) / 1000).toFixed(1) + 's ago, so this all-stripped poll is that reload settling (on HEVC/AV1, the codec swap), not a freeze');
                }
            }
            if (!reloadJustSent && !allBackupsAdLaden && EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= effectiveThreshold && !streamInfo.EarlyReloadTriggered && (streamInfo.EarlyReloadCount || 0) < maxEarlyReloads) {
                streamInfo.EarlyReloadTriggered = true;
                streamInfo.EarlyReloadAwaitingResult = true;
                streamInfo.EarlyReloadCount = (streamInfo.EarlyReloadCount || 0) + 1;
                streamInfo.EarlyReloadAtPoll = streamInfo.TotalAllStrippedPolls || streamInfo.ConsecutiveAllStrippedPolls;
                const reason = recoveryThin ? ' (thin recovery cache: ' + (streamInfo.RecoverySegments?.length || 0) + ' segments)' : '';
                streamInfo.EarlyReloadSentAt = Date.now();
                console.log('[AD DEBUG] Early reload triggered — ' + streamInfo.ConsecutiveAllStrippedPolls + ' consecutive all-stripped polls' + reason + ' [' + streamInfo.EarlyReloadCount + '/' + maxEarlyReloads + ']');
                postMessage({ key: 'ReloadPlayer', kind: 'early' });
            }
        } else if (streamInfo.IsShowingAd) {
            // EarlyAdRelease: every poll of the break served from here, not only the marker-carrying
            // ones, so a released main playlist stays released when the marker leaves first.
            if (EarlyAdRelease) {
                const mainReleasedBefore = streamInfo.EarlyReleasedSources.has('main');
                textStr = applyEarlyAdRelease(textStr, streamInfo, 'main');
                // Once per break: the switch the player sees, from the backup it was last served to the released main playlist.
                if (!mainReleasedBefore && streamInfo.EarlyReleasedSources.has('main') && streamInfo.LastServedBackupM3u8) {
                    const jump = describeReleaseJump(streamInfo.LastServedBackupM3u8, textStr);
                    if (jump) { console.log('[AD DEBUG] Early release switch from the ' + (streamInfo.LastCommittedBackupPlayerType || 'committed') + ' backup to main — ' + jump); }
                    streamInfo.LastServedBackupM3u8 = null;
                }
            }
            if (!streamInfo.PendingAdEndAt) {
                streamInfo.PendingAdEndAt = Date.now();
            }
            // The ad's marker can age out before its last segments do. Such a poll is not clean:
            // cache them so the fetch hook blanks them, and keep waiting. PendingAdEndAt is set
            // above, so the 12s slow path still bounds the break if labels ever stop saying live.
            // rawAdTags: a poll LiveMarkerBreakEnd counted clean holds ad segments by design.
            const heldAdUrls = rawAdTags ? [] : getHeldAdSegmentUrls(textStr);
            if (heldAdUrls.length > 0) {
                const heldAt = Date.now();
                for (const u of heldAdUrls) { AdSegmentCache.set(u, heldAt); }
                console.log('[AD DEBUG] Ad marker gone but ' + heldAdUrls.length + ' ad segment(s) still in the playlist — not counted as clean');
            } else {
                streamInfo.CleanPlaylistCount++;
            }
            // Check if the current playlist has live segments — if not, backup stream is dead
            const hasLiveSegments = textStr.includes(',live');
            const adEndMaxWaitMs = 12000;
            const elapsedSinceCandidate = Date.now() - streamInfo.PendingAdEndAt;
            const slowPathReady = streamInfo.PendingAdEndAt > 0 && elapsedSinceCandidate >= adEndMaxWaitMs;
            if (streamInfo.CleanPlaylistCount >= 3 || !hasLiveSegments || slowPathReady) {
                if (slowPathReady && streamInfo.CleanPlaylistCount < 3) {
                    console.log('[AD DEBUG] Slow-path ad-end escalation — ' + (streamInfo.AdEndBounceCount || 0) + ' marker bounces, ' + (elapsedSinceCandidate / 1000).toFixed(1) + 's since first clean poll');
                }
                if (!hasLiveSegments) {
                    console.log('[AD DEBUG] Backup stream has no live segments — forcing immediate reload');
                }
                const adBreakDurationSec = streamInfo.AdBreakStartedAt ? ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) : '?';
                // The tail: how long past the ads' declared end we went on treating the stream as
                // ad-laden. Both terms come from the playlist, so no client clock is involved.
                // This is a measurement, NOT a control input — ending a break on a computed
                // timestamp would re-open the premature-ad-end failure the 3-clean-poll rule
                // exists to prevent, and would do it on the strength of an unverified guess about
                // why the tail is as long as it is.
                let tailNote = '';
                const endEdge = getPlaylistEdgeMs(textStr);
                if (streamInfo.AdDeclaredEndAt > 0 && endEdge > 0) {
                    const markedAds = streamInfo.AdDeclaredStarts?.size || 0;
                    // One reference end for the whole note. Prefer the pod's declared end
                    // (POD-FILLED-DURATION on the position-0 DATERANGE) over the end of the ads
                    // that happened to be MARKED, which is one of five on a real midroll. The
                    // first cut of v68.5.42 built the marked-ads note and then overwrote it,
                    // silently dropping '(detected Xs before it)' on every break with a pod end
                    // -- and that number is why AdBreakStartedAt cannot be compared against a
                    // declared length, so losing it costs more than the tail itself.
                    const havePod = streamInfo.AdPodEndAt > 0;
                    // With every pod ad marked, the end of the last one is exact; the pod end
                    // floors each ad to whole seconds (36 for 30.241s + 6.241s). Take the later.
                    const podFullyMarked = havePod && (streamInfo.PodLength || 0) > 0 && markedAds >= streamInfo.PodLength;
                    const refEnd = podFullyMarked ? Math.max(streamInfo.AdPodEndAt, streamInfo.AdDeclaredEndAt)
                        : havePod ? streamInfo.AdPodEndAt : streamInfo.AdDeclaredEndAt;
                    const endLabel = havePod ? 'declared pod end' : 'declared ad end';
                    // Sign phrased, never printed: a break can genuinely end before the declared
                    // end (Twitch truncating a pod, the no-live-segments escape) and detection can
                    // land after it. 'tail: -138.0s past' makes the reader do the arithmetic.
                    const tailSec = (endEdge - refEnd) / 1000;
                    tailNote = tailSec >= 0
                        ? ', tail: ' + tailSec.toFixed(1) + 's past ' + endLabel
                        : ', ended ' + (-tailSec).toFixed(1) + 's before ' + endLabel;
                    const parts = [];
                    if (streamInfo.AdDetectEdgeAt > 0) {
                        const detectToEndSec = (refEnd - streamInfo.AdDetectEdgeAt) / 1000;
                        parts.push(detectToEndSec >= 0
                            ? 'detected ' + detectToEndSec.toFixed(1) + 's before it'
                            : 'detected ' + (-detectToEndSec).toFixed(1) + 's after it');
                    }
                    const partial = (streamInfo.PodLength || 0) > markedAds;
                    if (havePod) {
                        parts.push(markedAds + ' of ' + (streamInfo.PodLength || '?') + ' ads marked');
                        // Only contrast the two ends when they disagree. On a one-ad pod the
                        // marked-ads end IS the pod end, and calling it misleading would be the
                        // log stating more than it knows.
                        if (partial) {
                            const markedSec = (endEdge - streamInfo.AdDeclaredEndAt) / 1000;
                            parts.push('the marked ads alone would have read '
                                + (markedSec >= 0
                                    ? markedSec.toFixed(1) + 's past'
                                    : (-markedSec).toFixed(1) + 's before'));
                        }
                    } else if (markedAds > 0 && partial) {
                        parts.push('only ' + markedAds + ' of ' + streamInfo.PodLength
                                 + ' pod ads ever marked, so that end is part of the pod,'
                                 + ' not all of it');
                    }
                    if (parts.length) { tailNote += ' (' + parts.join('; ') + ')'; }
                }
                // Reported, not acted on: whether ending the break on this marker is safe is
                // what the measurement is for. Sign phrased, never printed.
                if (streamInfo.AdLiveResumeAt > 0 && endEdge > 0) {
                    const sinceLiveSec = (endEdge - streamInfo.AdLiveResumeAt) / 1000;
                    tailNote += ', playlist marked live '
                        + (sinceLiveSec >= 0
                            ? sinceLiveSec.toFixed(1) + 's before break end'
                            : (-sinceLiveSec).toFixed(1) + 's after break end')
                        + ' (' + streamInfo.AdPollsAfterLiveResume + ' ad-marked polls after it)';
                }
                // Which backup carried the break and what finding it cost, so the summary does not have to be pieced
                // together from the search lines above it. Read before the teardown clears LoggedBackupAdsByType.
                const breakSummary = '; ' + (streamInfo.MainHeldForAdsAt > 0// main held at the end: its ad was blanked, whatever was served before
                    ? 'ended on main with its ad blanked (no backup in step with it' + (streamInfo.LastCommittedBackupPlayerType ? '; ' + streamInfo.LastCommittedBackupPlayerType + ' served before that' : '') + ')'
                    : streamInfo.LastCommittedBackupPlayerType ? 'served from ' + streamInfo.LastCommittedBackupPlayerType + (streamInfo.BreakCommitNotes.has('mainheld') ? ' (main held for part of it)' : '') : 'no backup committed')
                    + ', ' + (streamInfo.LoggedBackupAdsByType ? streamInfo.LoggedBackupAdsByType.size : 0) + ' backup type(s) had ads, '
                    + streamInfo.BreakTokenFetches + ' fresh token(s)';
                console.log('[AD DEBUG] Finished blocking ads — stripped ' + streamInfo.NumStrippedAdSegments + ' ad segments, duration: ' + adBreakDurationSec + 's' + tailNote + breakSummary + ' (IsUsingModifiedM3U8: ' + streamInfo.IsUsingModifiedM3U8 + ')');
                // Held-session recheck (TTV-AB 32.0.0): whether an ad-laden backup's ad ended within the break.
                if (streamInfo.HeldSessionRecheck && streamInfo.HeldSessionRecheck.checks > 0) {
                    const held = streamInfo.HeldSessionRecheck;
                    const heldAt = (t) => (streamInfo.AdBreakStartedAt ? ((t - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's' : '?');
                    console.log('[AD DEBUG] Held sessions: rechecked ad-laden backups ' + held.checks + ' time(s) during the hold; '
                        + (held.adFree > 0 ? held.adFree + ' with the ad over, first at ' + heldAt(held.firstAdFreeAt) : 'none with the ad over')
                        + (held.selectedAt ? '; ' + held.selectedType + ' served from ' + heldAt(held.selectedAt) : ''));
                }
                if (streamInfo.TotalAllStrippedPolls > 0) {
                    const reloadInfo = streamInfo.EarlyReloadAtPoll ? ', early reload at poll ' + streamInfo.EarlyReloadAtPoll : '';
                    // Time since the FIRST all-stripped poll, not how long the picture was frozen: one all-stripped poll
                    // at an HEVC codec swap read as a 24.2s freeze with the playhead never stalled (2026-12-06). What the
                    // viewer saw is the main thread's 'Ad break playback: playhead stalled' line.
                    const sinceFirst = streamInfo.FreezeStartedAt ? ', the first ' + ((Date.now() - streamInfo.FreezeStartedAt) / 1000).toFixed(1) + 's before break end' : '';
                    console.log('[AD DEBUG] Ad break stats: ' + streamInfo.TotalAllStrippedPolls + ' all-stripped poll(s)' + sinceFirst + reloadInfo);
                }
                const hadStrippedSegments = streamInfo.NumStrippedAdSegments > 0;
                // Captured here, beside hadStrippedSegments, because the teardown below zeroes
                // TotalAllStrippedPolls before cycleRescuedCleanly reads it. Read after the reset, the
                // "freeze of <=2 polls" test was always true, so a cycle-rescued break with no early
                // reload skipped the end-of-break reload however long it had frozen.
                const totalAllStrippedPolls = streamInfo.TotalAllStrippedPolls || 0;
                // EarlyReleaseSkipReload (testing): captured here too, since EarlyReleasedSources is cleared
                // below. Only after a released main playlist, which puts the player on main's own live
                // segments before the break ends; never on ModifiedM3U8, which only a reload undoes.
                const endedOnMain = streamInfo.MainHeldForAdsAt > 0;// captured before the teardown zeroes it; the skipped-reload check names it
                const skipReloadAfterRelease = EarlyReleaseSkipReload && EarlyAdRelease && streamInfo.EarlyReleasedSources.has('main') && !streamInfo.IsUsingModifiedM3U8;
                // Only count toward false-positive guard if it was NOT a CSAI-only break
                // and not a backup-swap-first break. CSAI breaks are real ads delivered
                // outside the m3u8 — they legitimately produce 0 stripped segments.
                // BackupSwapFirst swaps to backup on every ad detect, so 0 stripped is
                // expected by design (we never strip native; we just serve backup).
                if (!hadStrippedSegments && !streamInfo.SawCSAIFastPath && !BackupSwapFirst) {
                    if (!streamInfo.ConsecutiveZeroStripBreaks) streamInfo.ConsecutiveZeroStripBreaks = 0;
                    streamInfo.ConsecutiveZeroStripBreaks++;
                    if (streamInfo.ConsecutiveZeroStripBreaks >= 3) {
                        console.log('[AD DEBUG] Warning: ' + streamInfo.ConsecutiveZeroStripBreaks + ' consecutive non-CSAI ad breaks with 0 segments stripped — possible false positive from ad signifiers');
                    }
                } else if (hadStrippedSegments || streamInfo.SawCSAIFastPath || BackupSwapFirst) {
                    // Reset is symmetric with the increment guard above — any positive "break
                    // was handled cleanly" signal resets the false-positive history. Prevents
                    // stale suspicious history from bleeding across legitimately-handled breaks.
                    streamInfo.ConsecutiveZeroStripBreaks = 0;
                }
                streamInfo.IsShowingAd = false;
                streamInfo.IsStrippingAdSegments = false;
                streamInfo.NumStrippedAdSegments = 0;
                streamInfo.ActiveBackupPlayerType = null;
                streamInfo.RequestedAds?.clear?.();
                streamInfo.SpoofedAdIds?.clear?.();// New break = fresh ad-spoof dedup set
                streamInfo.AdDeclaredStarts?.clear?.();// Read by the tail log above, then freed
                streamInfo.FailedBackupPlayerTypes?.clear?.();
                // Clear pin if the pinned type was contaminated this break — avoids wasted
                // first-try fetch on next break. Field-observed on pge4: PinnedBackupPlayerType
                // gets set to the last-committed type via PinBackupPlayerType=true, but when
                // that type went contaminated mid-break we'd still try it first next break.
                if (streamInfo.PinnedBackupPlayerType && streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.has(streamInfo.PinnedBackupPlayerType)) {
                    console.log('[AD DEBUG] Clearing pinned backup type ' + streamInfo.PinnedBackupPlayerType + ' — contaminated this break, would waste first-try next break');
                    streamInfo.PinnedBackupPlayerType = null;
                }
                if (streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType.clear();
                streamInfo.LoggedContamReorderThisBreak = false;
                streamInfo.AllBackupsAdLadenAt = 0;
                streamInfo.HeldSessionRecheck = null;// read by the held-sessions line above
                streamInfo.MainHeldForAdsAt = 0;
                streamInfo.LoggedEarlyReloadSkipThisBreak = false;
                streamInfo.LoggedSameCodecBackup = false;
                streamInfo.EarlyReleaseCarryOver = streamInfo.EarlyReleasedSources.has('main');
                streamInfo.EarlyReleasedSources.clear();
                streamInfo.LoggedCodecMismatchThisBreak = false;
                streamInfo.LoggedCodecSwapBlankThisBreak = false;
                streamInfo.LoggedCodecUnknownThisBreak = false;
                streamInfo.CleanPlaylistCount = 0;
                streamInfo.PendingAdEndAt = 0;
                streamInfo.AdEndBounceCount = 0;
                streamInfo.ConsecutiveAllStrippedPolls = 0;
                streamInfo.EarlyReloadTriggered = false;
                streamInfo.EarlyReloadAwaitingResult = false;
                streamInfo.EarlyReloadAtPoll = 0;
                streamInfo.TotalAllStrippedPolls = 0;
                streamInfo.HasLoggedAdAttributes = false;
                streamInfo.HasLoggedUnknownSignifiers = false;
                streamInfo.LoggedFastAutoplayThisBreak = false;
                streamInfo.LoggedFastAutoplayReprobeThisBreak = false;
                streamInfo.SawCSAIFastPath = false;// Clear sticky CSAI flag for next break
                streamInfo.EscapeHatchFired = false;
                // Auto-escalate cooldown: if 3+ reloads in last 2 min, triple the cooldown to reduce cascade pressure
                if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                streamInfo.ReloadTimestamps = streamInfo.ReloadTimestamps.filter(t => Date.now() - t < 300000);
                const recentReloads = streamInfo.ReloadTimestamps.filter(t => Date.now() - t < 300000).length;
                const effectiveCooldown = recentReloads >= 3 ? ReloadCooldownSeconds * 3 : ReloadCooldownSeconds;
                const tooSoonSinceLastReload = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < (effectiveCooldown * 1000);
                // No segments were stripped: an SSAI break served from a backup, or a client-side-only one.
                // Skip reload entirely — avoids CSAI cascade on ad-heavy channels.
                // Clearing the flag makes next m3u8 poll serve main stream seamlessly.
                if (!hadStrippedSegments) {
                    // Only say "no player action" when that is true. A committed backup falls
                    // through to the hard reload below, and this line used to announce the
                    // opposite one line above it — which is exactly the sort of thing that sends
                    // the next person reading a field log down the wrong path.
                    // Captured before the flag is cleared: the HEVC/AV1 swap at ad detection reloaded the
                    // player onto ModifiedM3U8, and only another reload fetches the original master again.
                    const wasUsingModifiedM3U8 = streamInfo.IsUsingModifiedM3U8;
                    // Named by what the playlist carried, not by the strip count: an SSAI break served
                    // from a backup strips nothing, and calling it CSAI-only sent field-log readers
                    // looking for client-side ads that were never there.
                    // "Served from backup" rests on the committed type, which only detection clears,
                    // not on the ad segments: each is evidence for its own half of the line.
                    console.log('[AD DEBUG] Ad break with ' + (streamInfo.AdSegmentsSeenThisBreak ? '' : 'no ') + 'ad segments in the playlist (stripped 0'
                        + (streamInfo.LastCommittedBackupPlayerType ? '; served from backup' : '')
                        + (streamInfo.AdSegmentsSeenThisBreak ? '' : '; any ad was client-side') + ')'
                        + ' — clearing backup'
                        + (streamInfo.LastCommittedBackupPlayerType ? (skipReloadAfterRelease ? ', reload skipped (EarlyReleaseSkipReload)' : ', reload follows (backup was committed)')
                            : (wasUsingModifiedM3U8 ? ', reload follows (restoring the original master)' : ' without player action')));
                    streamInfo.IsUsingModifiedM3U8 = false;
                    // Exception: if ANY backup was committed during this break (escape hatch
                    // or cycle rescue that didn't meet cycleRescuedCleanly criteria), the
                    // MediaSource buffer has accumulated mixed-source segments (backup-fetched
                    // via alternate player-type access token + native-fetched). Mixing can
                    // cause audio/video track timestamps to diverge, and without a reload the
                    // drift compounds across subsequent escape-hatch breaks. Force a hard reload
                    // to flush the MediaSource buffer + refresh the access token.
                    // For autoplay (360p) specifically, the reload also restores Source
                    // quality (autoplay-scoped token only serves 360p variant ladder).
                    if (streamInfo.LastCommittedBackupPlayerType && skipReloadAfterRelease) {
                        console.log('[AD DEBUG] End-of-break reload skipped (EarlyReleaseSkipReload) — the main playlist was released this break, so the player is already on its live segments; checking playback in 4s');
                        postMessage({ key: 'EarlyReleaseReloadSkipped', backup: endedOnMain ? 'main' : (streamInfo.LastCommittedBackupPlayerType || null) });
                    } else if (streamInfo.LastCommittedBackupPlayerType) {
                        const isAutoplay = streamInfo.LastCommittedBackupPlayerType === 'autoplay';
                        // On HEVC/AV1 the codec swap's AVC master is what this reload undoes (and why the skip
                        // above never applies): naming autoplay's 360p there misread a break whose picture
                        // early release had already returned to 1080p.
                        const reason = wasUsingModifiedM3U8 ? streamInfo.LastCommittedBackupPlayerType + ' — restoring the original master (the player was moved to AVC for this break)'
                            : isAutoplay ? 'autoplay (360p) — restoring Source quality' : streamInfo.LastCommittedBackupPlayerType + ' — flushing MediaSource to prevent A/V desync accumulation';
                        console.log('[AD DEBUG] End-of-break reload: ' + reason);
                        streamInfo.LastPlayerReload = Date.now();
                        if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                        streamInfo.ReloadTimestamps.push(Date.now());
                        postMessage({ key: 'ReloadPlayer', kind: 'early' });
                    } else if (wasUsingModifiedM3U8) {
                        // No backup was committed, so nothing above reloads -- and clearing the flag
                        // alone left the player on the AVC-substituted variants until some unrelated
                        // reload, i.e. a 2K/4K viewer kept the downgrade after every such break. The
                        // strip branch below already reloads on IsUsingModifiedM3U8. Soft, like the
                        // swap that started it: a codec change, with nothing injected to flush.
                        // (rrro0orrr/TwitchAdSolutions 31416a1.)
                        console.log('[AD DEBUG] End-of-break reload: restoring the original master (HEVC/AV1 variants were swapped for AVC during the break)');
                        streamInfo.LastPlayerReload = Date.now();
                        if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                        streamInfo.ReloadTimestamps.push(Date.now());
                        postMessage({ key: 'ReloadPlayer' });
                    }
                } else {
                // Skip end-of-break reload when cycle rescue handled the break cleanly:
                // a freeze of ≤2 polls (~4s) was resolved by switching to a clean backup,
                // and no early reload was needed. The player is on a healthy backup stream
                // — reloading just to return to the canonical player type causes an unnecessary
                // ~1-2s loading circle.
                const cycleRescuedCleanly = streamInfo.CycleRescuedThisBreak &&
                    totalAllStrippedPolls <= 2 &&
                    (streamInfo.EarlyReloadCount || 0) === 0;
                if (cycleRescuedCleanly) {
                    console.log('[AD DEBUG] Cycle rescue handled the break cleanly — skipping end-of-break reload');
                }
                // Reload if backup was used AND segments were stripped (need clean state).
                // Post-ad reload bypasses cooldown: it's a buffer flush tied to natural break
                // end, not a cascade-risk retry. The ad break cycle itself rate-limits this
                // path (once per break). Cooldown still gates buffer-monitor reloads and other
                // cascade-risk paths that can fire repeatedly in-break.
                const reloadSkippedAfterRelease = skipReloadAfterRelease && ReloadPlayerAfterAd && hadStrippedSegments && !cycleRescuedCleanly;
                const shouldReload = streamInfo.IsUsingModifiedM3U8 || (ReloadPlayerAfterAd && hadStrippedSegments && !cycleRescuedCleanly && !reloadSkippedAfterRelease);
                // Always hard: this branch runs only when segments were stripped, and the BLANK_MP4/recovery
                // injection must be flushed. A former no-strip soft-reload option chose a soft kind here
                // when nothing was stripped -- unreachable inside this branch, so it never took effect from
                // v68.5.0 on, and was removed in v68.5.55. No-strip breaks reload in the branch above.
                const reloadKind = 'early';
                console.log('[AD DEBUG] Reload decision: shouldReload=' + shouldReload + ' kind=' + reloadKind + ' IsUsingModifiedM3U8=' + streamInfo.IsUsingModifiedM3U8 + ' hadStripped=' + hadStrippedSegments + ' tooSoon=' + tooSoonSinceLastReload + ' cooldown=' + effectiveCooldown + 's' + (tooSoonSinceLastReload && shouldReload ? ' (post-ad cooldown bypassed)' : ''));
                if (shouldReload) {
                    streamInfo.ReloadTimestamps.push(Date.now());// Only track actual reloads, not skipped ones
                    streamInfo.IsUsingModifiedM3U8 = false;
                    streamInfo.LastPlayerReload = Date.now();
                    postMessage({
                        key: 'ReloadPlayer',
                        kind: reloadKind
                    });
                } else if (reloadSkippedAfterRelease) {
                    console.log('[AD DEBUG] End-of-break reload skipped (EarlyReleaseSkipReload) — the main playlist was released this break, so the player is already on its live segments; checking playback in 4s');
                    postMessage({ key: 'EarlyReleaseReloadSkipped', backup: endedOnMain ? 'main' : (streamInfo.LastCommittedBackupPlayerType || null) });
                } else {
                    if (tooSoonSinceLastReload) {
                        console.log('[AD DEBUG] Skipping reload — last reload was ' + ((Date.now() - streamInfo.LastPlayerReload) / 1000).toFixed(0) + 's ago (cooldown: ' + effectiveCooldown + 's' + (recentReloads >= 3 ? ', auto-escalated from ' + recentReloads + ' reloads in 5min' : '') + ')');
                    }
                    postMessage({
                        key: 'PauseResumePlayer'
                    });
                }
                }// end else (non-CSAI path)
            }
        }
        postMessage({
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
            activeBackupPlayerType: streamInfo.ActiveBackupPlayerType,
            allBackupsAdLaden: streamInfo.AllBackupsAdLadenAt > 0 || streamInfo.MainHeldForAdsAt > 0
        });
        return textStr;
    }
    function parseAttributes(str) {
        if (!str) return {};
        // Normalize: always pass only attribute section
        if (str.charCodeAt(0) === 35) { // '#'
            const idx = str.indexOf(':');
            if (idx !== -1) str = str.slice(idx + 1);
        }
        return Object.fromEntries(
            str.split(/(?:^|,)((?:[^=]*)=(?:"[^"]*"|[^,]*))/)
            .filter(Boolean)
            .map(x => {
                const idx = x.indexOf('=');
                const key = x.substring(0, idx);
                const value = x.substring(idx + 1);
                const num = Number(value);
                return [key, Number.isNaN(num) ? value.startsWith('"') ? JSON.parse(value) : value : num];
            }));
    }
    // Request a playback access token from Twitch GQL using the given player type
    // Split a backup candidate into the (playerType, platform) pair Twitch expects. A candidate
    // may carry a platform suffix, e.g. 'site-PS4': Twitch serves some playerType+platform pairs
    // without the stitched break even when the same playerType on 'web' receives it
    // (chardido/twizen-adblock measured site/ps4 clean at full quality on 41/41 channels with
    // active prerolls, 2026-11-26, while every web form got the break). Shared by the GQL token
    // request and the usher URL so both agree, which is how that measurement was taken.
    // Serialized into the worker blob — must not reference outer-scope variables.
    function parseBackupCandidate(candidate) {
        const raw = String(candidate || '');
        let playerType = raw;
        let platform = raw === 'autoplay' ? 'android' : 'web';
        const dash = raw.lastIndexOf('-');
        if (dash > 0) {
            const suffix = raw.slice(dash + 1).toLowerCase();
            if (suffix === 'ps4' || suffix === 'ps5' || suffix === 'android' || suffix === 'ios' || suffix === 'web') {
                platform = suffix;
                playerType = raw.slice(0, dash);
            }
        }
        return { playerType: playerType, platform: platform, hasPlatformSuffix: playerType !== raw };
    }
    function getAccessToken(channelName, candidate, signedOut) {
        // The caller passes the full candidate (which keeps its own lockout key and log
        // identity); GQL needs the real pair.
        const parsed = parseBackupCandidate(candidate);
        const playerType = parsed.playerType;
        const platform = parsed.platform;
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: playerType,
                platform: platform
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        return gqlRequest(body, signedOut === true);// the caller decides: BackupTokensSignedOut, unless refused on this stream
    }
    // Send a GQL request to Twitch via the main thread (workers can't make credentialed requests)
    function gqlRequest(body, signedOut) {
        if (!GQLDeviceID) {
            GQLDeviceID = '';
            const dcharacters = 'abcdefghijklmnopqrstuvwxyz0123456789';
            const dcharactersLength = dcharacters.length;
            for (let i = 0; i < 32; i++) {
                GQLDeviceID += dcharacters.charAt(Math.floor(Math.random() * dcharactersLength));
            }
        }
        let headers = {
            'Client-ID': ClientID,
            'X-Device-Id': GQLDeviceID,
            'Authorization': AuthorizationHeader,
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader}),
            ...(ClientVersion && {'Client-Version': ClientVersion}),
            ...(ClientSession && {'Client-Session-Id': ClientSession})
        };
        if (signedOut) {
            // BackupTokensSignedOut (opt-in): what a signed-out viewer sends. No login, no integrity
            // token, and no Client-Session-Id, which is the signed-in page's session and the easiest
            // link back to the account (changeover keeps it). A real signed-out viewer always sends a
            // device ID, so a separate random one is sent rather than none. Requests go out with no
            // cookies (cross-origin, default credentials), so dropping the headers is enough.
            if (!SignedOutDeviceID) {
                SignedOutDeviceID = '';
                const sChars = 'abcdefghijklmnopqrstuvwxyz0123456789';
                for (let i = 0; i < 32; i++) {
                    SignedOutDeviceID += sChars.charAt(Math.floor(Math.random() * sChars.length));
                }
            }
            headers = {
                'Client-ID': ClientID,
                'X-Device-Id': SignedOutDeviceID,
                ...(ClientVersion && {'Client-Version': ClientVersion})
            };
        }
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            const fetchRequest = {
                id: requestId,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers
                }
            };
            pendingFetchRequests.set(requestId, {
                resolve,
                reject
            });
            postMessage({
                key: 'FetchRequest',
                value: fetchRequest
            });
        });
    }
    let playerForMonitoringBuffering = null;
    let driftCatchUpInterval = null;
    let driftCatchUpTimeout = null;
    // The element startDriftCorrection() set the rate on. getPlayerVideoElement() can return
    // null (every <video> marked as an ad), and the ad-start handler clears both timers before
    // resetting the rate — with no element and nothing left scheduled, 1.1x would stick.
    let driftVideoElement = null;
    function startDriftCorrection(videoElement) {
        if (DriftCorrectionRate <= 1) return;
        if (driftCatchUpInterval) { clearInterval(driftCatchUpInterval); driftCatchUpInterval = null; }
        if (driftCatchUpTimeout) { clearTimeout(driftCatchUpTimeout); driftCatchUpTimeout = null; }
        videoElement.playbackRate = DriftCorrectionRate;
        // A page script can refuse the rate. FFZ with "Allow the player to speed up" off replaces
        // playbackRate with a setter that drops anything above 1 and below 1.1 and keeps reporting
        // the old value, so a custom twitchAdSolutions_driftCorrectionRate such as 1.05 makes every
        // drift correction a silent no-op (the default 1.1 is accepted). Read back and say so once
        // per page. Carry on regardless: the timers below are what restore 1.0, and a script that
        // substituted some other rate must not be left without them.
        if (videoElement.playbackRate !== DriftCorrectionRate && !startDriftCorrection.loggedRefusal) {
            startDriftCorrection.loggedRefusal = true;
            console.log('[AD DEBUG] Drift correction rate ' + DriftCorrectionRate + 'x was not applied (the player reads back ' + videoElement.playbackRate + 'x) — another script controls the speed, e.g. FFZ with "Allow the player to speed up" off, which only accepts 1.1x or more');
        }
        driftVideoElement = videoElement;
        console.log('[AD DEBUG] Drift correction: catching up at ' + DriftCorrectionRate + 'x');
        driftCatchUpInterval = setInterval(() => {
            try {
                const vid = getPlayerVideoElement();
                if (vid && vid.buffered.length > 0) {
                    if (vid.buffered.end(vid.buffered.length - 1) - vid.currentTime <= 1) {
                        vid.playbackRate = 1.0;
                        console.log('[AD DEBUG] Drift correction complete — resumed normal playback speed');
                        clearInterval(driftCatchUpInterval); driftCatchUpInterval = null;
                        if (driftCatchUpTimeout) { clearTimeout(driftCatchUpTimeout); driftCatchUpTimeout = null; }
                        driftVideoElement = null;
                    }
                }
            } catch { clearInterval(driftCatchUpInterval); driftCatchUpInterval = null; }
        }, 500);
        driftCatchUpTimeout = setTimeout(() => {
            try { videoElement.playbackRate = 1.0; } catch {}
            if (driftCatchUpInterval) { clearInterval(driftCatchUpInterval); driftCatchUpInterval = null; }
            driftCatchUpTimeout = null;
            driftVideoElement = null;
        }, 30000);
    }
    const playerBufferState = {
        channelName: null,
        stallFirstAt: 0,// When the current run of frozen stall-check ticks began (numSame went 0 -> 1); see PlayerBufferingMinStallMs
        ivsCrashTimes: [],// IVS WASM crash timestamps, 60s rolling window — survives reloads, unlike the per-worker `crashed` flag
        gapJumpLastPosition: -1,// Playhead at the previous tick; -1 is the post-seek reset sentinel
        gapJumpStuckTicks: 0,// Consecutive ticks with no playhead advance, for the in-ad gap seek

        lastWorkerPollAt: 0,// Last UpdateAdBlockBanner from the worker — posted on every m3u8 poll, so it doubles as a 'playlists are still arriving' signal for isOfflineNow()
        hasStreamStarted: false,
        position: 0,
        contentType: '',// the player's last reported content type (live, vod, clip); kept when a tick cannot read it
        loggedBannerNotLive: false,// once per break: the banner was hidden because the player reported non-live content
        reloadSkippedAt: 0,// when the end-of-break reload was last skipped and the 4s check kept the skip
        adStallMs: 0,// playhead-stalled time this ad break (trackAdBreakStall)
        adStallLastT: -1,
        adStallLastAt: 0,
        adStallEl: null,// the element the last tick saw; a different one means a reload
        adReloadMs: 0,// the part of adStallMs spent mid-reload
        adHiddenMs: 0,// the part of the break the page was hidden (trackAdBreakStall)
        adBreakSeenAt: 0,// when the main thread saw this break start; 0 outside a break
        inAdNudges: 0,// in-ad decoder nudges this break (at most 2)
        adBreakEndedAt: 0,// when the main thread saw the last break end; tracking runs 15s past it
        adStallSince: 0,// when the current freeze started; 0 while moving
        adStallOnsetLogged: false,
        adStallEdges: 0,// freeze-start lines this break (at most 3)
        adBreakHeight: 0,// last picture height seen this break
        adHeightChanges: 0,// picture-height lines this break (at most 6)
        positionBaselineStale: false,// set while hidden; skips one jump comparison on return
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        fixAttempts: 0,
        lastFixTime: 0,
        allBackupsAdLaden: false,// worker is holding an ad-laden backup: every type had ads this break
        loggedAdLadenStallSkip: false,
        isLive: true
    };
    // play() hands back a promise whose rejection tells apart the browser refusing the call
    // (NotAllowedError — autoplay policy on a backgrounded tab) from a play() that went through
    // while the player stayed paused anyway. Log it instead of dropping it (issue #255).
    function playPlayer(target, context) {
        try {
            return target.play()?.catch?.((err) => console.log('[AD DEBUG] play() rejected after ' + context + ': ' + (err?.name || err)));
        } catch (err) {
            console.log('[AD DEBUG] play() threw after ' + context + ': ' + (err?.name || err));
        }
    }
    // Issue #255: with real visibility exposed (spoof removed in the TTV-AB v6.5.0 sync), Twitch
    // pauses hidden tabs at ad time and nothing resumed them until tab focus — background
    // listeners lost audio for the rest of the break. Resume with a short retry chain (shaped
    // like TTV-AB's hidden-tab resume guard; browser throttling stretches the delays, which is
    // fine). A pause while hidden can't be the player's pause button, but it CAN be a media key —
    // the strike cap stops us fighting a deliberate media-key pause.
    const backgroundResumeState = {
        timers: [],
        chains: 0,// resume chains fired during the current hidden period
        lastChainAt: 0,
        loggedGiveUp: false
    };
    const BackgroundResumeRetryDelaysMs = [150, 600, 1800, 4000];
    const BackgroundResumeMaxChains = 2;// paused-again strikes while hidden before treating it as deliberate
    // A strike counts only within 60s of the last resume (68.5.132 / 715.0.93): a deliberate pause comes back right after
    // it is resumed. On 2026-12-09 two pauses 35s after a break used up both strikes, the tab stayed hidden, and a pause
    // 35 minutes later was taken for the viewer's own, leaving the stream paused until the viewer pressed play.
    const BackgroundResumeStrikeWindowMs = 60000;
    function clearBackgroundResumeTimers() {
        for (const t of backgroundResumeState.timers) clearTimeout(t);
        backgroundResumeState.timers = [];
    }
    function scheduleBackgroundResume(video) {
        if (backgroundResumeState.chains > 0 && Date.now() - backgroundResumeState.lastChainAt > BackgroundResumeStrikeWindowMs) {
            backgroundResumeState.chains = 0;
            backgroundResumeState.loggedGiveUp = false;
        }
        if (backgroundResumeState.chains >= BackgroundResumeMaxChains) {
            if (!backgroundResumeState.loggedGiveUp) {
                backgroundResumeState.loggedGiveUp = true;
                console.log('[AD DEBUG] Hidden-tab pause persisted after ' + BackgroundResumeMaxChains + ' resume chains — treating as deliberate (media-key) pause, backing off until tab focus');
            }
            playerBufferState.userPauseIntent = true;// let the rest of the script respect it too
            // The previous chain's retries are still pending: left alone they called play() on a player Twitch
            // was reloading in the background (2026-12-08: three AbortErrors after this line, then a 15s stall
            // until the tab was focused).
            clearBackgroundResumeTimers();
            return;
        }
        backgroundResumeState.chains++;
        backgroundResumeState.lastChainAt = Date.now();
        clearBackgroundResumeTimers();
        console.log('[AD DEBUG] Twitch paused a hidden tab (ad-time background pause, issue #255) — resuming (chain ' + backgroundResumeState.chains + '/' + BackgroundResumeMaxChains + ')');
        playPlayer(video, 'hidden-tab pause');
        for (const delay of BackgroundResumeRetryDelaysMs) {
            backgroundResumeState.timers.push(setTimeout(() => {
                if (!isDocumentHidden()) return;// the tab-focus handler owns the visible side
                if (video.isConnected && video.paused && !video.ended && !isPlayerBufferingPause()) {// buffering resumes by itself
                    playPlayer(video, 'hidden-tab resume retry');
                }
            }, delay));
        }
    }
    // Poll the player state to detect and fix buffering caused by ad stream switching
    // navigator.onLine === false is a definite "no network"; true only means "maybe", so this is
    // usable as a skip signal and useless as a go-ahead. While offline a stall fix cannot succeed,
    // but it still spends the once-per-window reload budget, the wedge escalation and the reload
    // cooldown — so a brief drop can leave the break with nothing left to recover with by the time
    // the connection returns. Mirrors GosuDRM/TTV-AB 25.0.0.
    // After the stall fix's pause/play, check the player plays again (68.5.129 / 715.0.90). On 2026-12-09 (6cyx, headless,
    // signed out) segment downloads failed, the pause/play left the element paused at playhead 0, Twitch's player stopped
    // with ErrorNetworkIO 17s later, and the stream stayed dead for 23 minutes: the stall check skips a paused player.
    // Armed only by our own pause/play, so a pause by the viewer or by Twitch is never taken for a stopped player. One hard
    // reload, at most once per 5 minutes. Not on iOS, where a reloaded element needs a tap to start anyway.
    // Twitch's error screen (.content-overlay-gate, "Error #2000") stayed up until the viewer clicked. On the player's
    // 'PlayerError' event (the one FrankerFaceZ's reset button uses), check 6s later: screen still up and not playing, one
    // hard reload, at most once per 5 minutes; never on iOS or offline. From GiginoTV/Twitch-Adblock.
    function watchPlayerErrors(component) {
        try {
            const events = component && component.props && component.props.playerEvents;
            if (!events || typeof events.addEventListener !== 'function' || events.tasErrorWatched) { return; }
            events.tasErrorWatched = true;
            events.addEventListener('PlayerError', () => {
                clearTimeout(watchPlayerErrors.timer);
                watchPlayerErrors.timer = setTimeout(checkPlayerErrorScreen, 6000);
            });
        } catch {}
    }
    function checkPlayerErrorScreen() {
        try {
            if (iosSoftReload || isOfflineNow()) { return; }
            if (Date.now() - (checkPlayerErrorScreen.reloadedAt || 0) < 300000) { return; }
            const gate = document.querySelector('.content-overlay-gate');
            if (!gate) { return; }
            const pm = getPlayerAndState();
            const player = pm && pm.player;
            if (!player) { return; }
            let state = '';
            try { state = String(player.getState?.() || ''); } catch {}
            if (state === 'Playing') { return; }
            checkPlayerErrorScreen.reloadedAt = Date.now();
            const text = (gate.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            console.log('[AD DEBUG] Twitch player error screen still up 6s after a PlayerError (' + (text || 'no text') + '; state ' + (state || 'unknown') + ') — hard reload');
            doTwitchPlayerTask(false, true, 'early', true, true);
            logRecoveryOutcome('Player-error reload', 6000);
        } catch {}
    }
    function checkStoppedAfterStallFix() {
        clearTimeout(checkStoppedAfterStallFix.timer);
        checkStoppedAfterStallFix.timer = setTimeout(() => {
            try {
                if (playerBufferState.userPauseIntent || playerBufferState.inAdBreak || iosSoftReload || isOfflineNow()) { return; }
                if (Date.now() - (checkStoppedAfterStallFix.reloadedAt || 0) < 300000) { return; }
                const pm = getPlayerAndState();
                const player = pm && pm.player;
                if (!player) { return; }
                const video = player.getHTMLVideoElement?.();
                let state = '';
                try { state = String(player.getState?.() || ''); } catch {}
                const paused = !!(video && video.paused && !video.ended);
                if (!((paused && !isPlayerBufferingPause()) || state === 'Idle')) { return; }
                checkStoppedAfterStallFix.reloadedAt = Date.now();
                console.log('[AD DEBUG] Player still stopped 6s after the stall fix (' + (paused ? 'paused' : 'not paused') + ', state ' + (state || 'unknown') + ', readyState ' + (video ? video.readyState : 'n/a') + ') — hard reload');
                doTwitchPlayerTask(false, true, 'early', true, true);
                logRecoveryOutcome('Stopped-player reload', 6000);
            } catch {}
        }, 6000);
    }
    function isOfflineNow() {
        try {
            if (DisableOfflineGuard || typeof navigator === 'undefined' || navigator.onLine !== false) { return false; }
            // onLine can read false while the network is fine (VPN handover, interface churn), and
            // every use of this is a decision to SKIP a fix — so a lying flag would suppress
            // recovery. Cross-check it against the worker's m3u8 polling: a banner message rides
            // on every poll, so if playlists are still arriving the network is up whatever the flag
            // says. 6000ms ~= three missed 2s polls. Quiet polling plus onLine=false is as close to
            // confirmation as the page gets.
            const lastPoll = playerBufferState.lastWorkerPollAt || 0;
            return !lastPoll || (Date.now() - lastPoll) > 6000;
        } catch { return false; }
    }
    let loggedOfflineSkipAt = 0;
    function logOfflineSkip(what) {
        const now = Date.now();
        if (now - loggedOfflineSkipAt < 30000) { return; }
        loggedOfflineSkipAt = now;
        console.log('[AD DEBUG] Offline (navigator.onLine=false) — skipping ' + what + '; it cannot succeed and would spend the recovery budget needed once the connection returns');
    }
    function monitorPlayerBuffering() {
        // Always reschedule the next tick, even if the body throws — a single unexpected
        // exception (e.g. a Twitch-side player-shape change) would otherwise silently kill
        // every stall / frozen-playhead / mute recovery for the rest of the session.
        // Mirrors GosuDRM/TTV-AB v9.8.4.
        let rescheduleDelay = PlayerBufferingDelay;
        try {
        // Fresh player lookup every tick (avoids stale ref when Twitch restarts its own player)
        playerForMonitoringBuffering = null;
        {
            const playerAndState = getPlayerAndState();
            if (playerAndState && playerAndState.player && playerAndState.state) {
                playerForMonitoringBuffering = {
                    player: playerAndState.player,
                    state: playerAndState.state
                };
                // Track user pause intent on the video element (once per element)
                const video = playerAndState.player.getHTMLVideoElement?.();
                if (video && !video.__tasIntentHooked) {
                    video.__tasIntentHooked = true;
                    video.addEventListener('pause', () => {
                        if (playerBufferState.weJustPaused && (Date.now() - playerBufferState.weJustPaused) <= 2000) {
                            return;// our own pause (pause/play fix, MSE-teardown) — not user intent
                        }
                        notePauseEdge(video, 'pause');
                        if (isPlayerBufferingPause()) {
                            // Twitch's player paused its own element while buffering: not user intent, and in a
                            // hidden tab not a background pause either. It resumes by itself, so it must not start a
                            // resume chain (play() mid-buffering) or use up one of its strikes (68.5.121).
                            return;
                        }
                        if (isDocumentHidden() && !DisableBackgroundResume) {
                            // A hidden-tab pause can't be the player's pause button — it's Twitch
                            // pausing a background tab at ad time (issue #255), not user intent.
                            scheduleBackgroundResume(video);
                            return;
                        }
                        playerBufferState.userPauseIntent = true;
                    });
                    video.addEventListener('play', () => {
                        notePauseEdge(video, 'play');
                        playerBufferState.userPauseIntent = false;
                        playerBufferState.loggedPauseIntent = false;
                    });
                }
                noteFrozenPicture(video);
                noteTimelineRestart(video);
            }
        }
        if (playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const state = playerForMonitoringBuffering.state;
                if (!player.core) {
                    playerForMonitoringBuffering = null;
                } else if (state.props?.content?.type === 'live' && !player.isPaused() && !player.getHTMLVideoElement()?.ended && (player.getHTMLVideoElement()?.readyState ?? 0) >= 1 && playerBufferState.lastFixTime <= Date.now() - PlayerBufferingMinRepeatDelay && !isActivelyStrippingAds && !playerBufferState.inAdBreak && (!playerBufferState.lastReloadAt || Date.now() - playerBufferState.lastReloadAt >= 15000) && (!playerBufferState.lastBackupSwitchAt || Date.now() - playerBufferState.lastBackupSwitchAt >= 10000)) {
                    const m3u8Url = player.core?.state?.path;
                    if (m3u8Url) {
                      const lastSlash = m3u8Url.lastIndexOf('/');
                      const queryStart = m3u8Url.indexOf('?', lastSlash);
                      const fileName = m3u8Url.substring(lastSlash + 1, queryStart !== -1 ? queryStart : undefined);
                      if (fileName?.endsWith('.m3u8')) {
                          const channelName = fileName.slice(0, -5);
                          if (playerBufferState.channelName != channelName) {
                              playerBufferState.channelName = channelName;
                              playerBufferState.hasStreamStarted = false;
                              playerBufferState.numSame = 0;
                              playerBufferState.fixAttempts = 0;
                              playerBufferState.recoveryReloadUsed = false;
                              playerBufferState.userPauseIntent = false;
                        playerBufferState.loggedPauseIntent = false;
                          }
                      }
                    }
                    if (player.getState() === 'Playing') {
                        playerBufferState.hasStreamStarted = true;
                    }
                    const position = player.core?.state?.position;
                    const bufferedPosition = player.core?.state?.bufferedPosition;
                    const bufferDuration = player.getBufferDuration();
                    // video.currentTime is the source of truth for actual playback progress —
                    // state.position updates in batches and can appear frozen for ~12s while
                    // the video element advances smoothly (PR #194 / issue #193).
                    const videoEl = player.getHTMLVideoElement?.();
                    const videoCurrentTime = videoEl?.currentTime;
                    if (position !== undefined && bufferedPosition !== undefined) {
                        // NOTE: This could be improved. It currently lets the player fully eat the full buffer before it triggers pause/play
                        // Skip the buffer-stall check while the <video> element isn't actively trying
                        // to play (readyState < 2 or paused) — those are init / pause states, not stalls.
                        const playerNotActivelyPlaying = videoEl && (videoEl.readyState < 2 || videoEl.paused);
                        // FFZ's audio compressor recreates the <video> element on every player.load().
                        // Treat any element-identity change as a fresh reload — clear counters so
                        // the post-recreate ramp-up isn't counted as a stall.
                        if (videoEl && playerBufferState.videoElement && playerBufferState.videoElement !== videoEl) {
                            playerBufferState.numSame = 0;
                            playerBufferState.fixAttempts = 0;
                            playerBufferState.recoveryReloadUsed = false;
                        }
                        playerBufferState.videoElement = videoEl;
                        const positionFrozen = (playerBufferState.position == position) &&
                            (playerBufferState.videoCurrentTime === undefined || playerBufferState.videoCurrentTime === videoCurrentTime);
                        if (playerNotActivelyPlaying) {
                            // Hold counters — neither increment nor reset.
                        } else if (playerBufferState.hasStreamStarted &&
                            (!PlayerBufferingPrerollCheckEnabled || position > PlayerBufferingPrerollCheckOffset) &&
                            // Tighten to AND: a real stall is BOTH frozen position AND a draining buffer.
                            // Field reports on Firefox at live edge showed the OR form firing during normal
                            // thin-buffer breathing (~1-2s buffered, currentTime briefly idle waiting on a
                            // segment fetch) — pause/play would then knock the player back to readyState=1
                            // and currentTime=0, snowballing into a self-reinforcing reload cascade.
                            (positionFrozen && bufferDuration < PlayerBufferingDangerZone)  &&
                            playerBufferState.bufferedPosition == bufferedPosition &&
                            playerBufferState.bufferDuration >= bufferDuration &&
                            (position != 0 || bufferedPosition != 0 || bufferDuration != 0)
                        ) {
                            playerBufferState.numSame++;
                            if (playerBufferState.numSame === 1) { playerBufferState.stallFirstAt = Date.now(); }
                            if (playerBufferState.numSame >= PlayerBufferingSameStateCount
                                && Date.now() - playerBufferState.stallFirstAt >= PlayerBufferingMinStallMs) {
                                playerBufferState.fixAttempts++;
                                // Cap: at most ONE reload per recovery window. After reloading once,
                                // stay on pause/play until playback recovers. Prevents reload cascades.
                                const wouldEscalate = playerBufferState.fixAttempts >= 3;
                                const escalateToReload = wouldEscalate && (DisableReloadCap || !playerBufferState.recoveryReloadUsed) && !isOfflineNow();
                                const reloadCapNote = wouldEscalate && !escalateToReload ? ' (reload cap reached, pause/play only — set twitchAdSolutions_disableReloadCap=true to bypass)' : (escalateToReload ? ' (escalating to reload)' : '');
                                console.log('Attempt to fix buffering position:' + playerBufferState.position + ' bufferedPosition:' + playerBufferState.bufferedPosition + ' bufferDuration:' + playerBufferState.bufferDuration + ' frozen:' + ((Date.now() - playerBufferState.stallFirstAt) / 1000).toFixed(1) + 's' + reloadCapNote);
                                // Seek past buffer gap instead of stalling
                                const video = player.getHTMLVideoElement?.();
                                if (video && video.buffered.length > 1) {
                                    for (let bi = 0; bi < video.buffered.length; bi++) {
                                        if (video.buffered.start(bi) > video.currentTime + 0.5) {
                                            console.log('[AD DEBUG] Seeking past ' + (video.buffered.start(bi) - video.currentTime).toFixed(1) + 's buffer gap');
                                            video.currentTime = video.buffered.start(bi);
                                            startDriftCorrection(video);
                                            break;
                                        }
                                    }
                                }
                                if (video) {
                                    console.log('[AD DEBUG] Video state: readyState=' + video.readyState + ' networkState=' + video.networkState + ' buffered=' + (video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1).toFixed(1) : 0) + ' currentTime=' + video.currentTime.toFixed(1) + ' paused=' + video.paused);
                                }
                                const isPausePlay = escalateToReload ? false : !PlayerBufferingDoPlayerReload;
                                const isReload = escalateToReload ? true : PlayerBufferingDoPlayerReload;
                                doTwitchPlayerTask(isPausePlay, isReload);
                                if (isPausePlay) { checkStoppedAfterStallFix(); }
                                playerBufferState.lastFixTime = Date.now();
                                playerBufferState.numSame = 0;
                                if (escalateToReload) {
                                    playerBufferState.fixAttempts = 0;
                                    playerBufferState.recoveryReloadUsed = true;
                                }
                            }
                        } else {
                            playerBufferState.numSame = 0;
                            playerBufferState.fixAttempts = 0;
                            playerBufferState.recoveryReloadUsed = false;
                        }
                        // Detect position jump (native gap recovery) — drift to catch up.
                        // Skip during ad breaks and 10s after: backup stream switching causes buffer gaps that trigger false jumps.
                        // Rate-limit to once per 30s: field-observed on warn that Twitch's player.core.state.position
                        // jumps ~60s every ~12s on reload-heavy channels (likely batch updates from m3u8 manifest
                        // refreshes / program-date-time sync points, not real drift). Our 1.1x videoElement.playbackRate
                        // doesn't affect state.position anyway, so re-firing every 12s is useless log spam — the catch-up
                        // operates on currentTime which is already at live edge. Rate-limit collapses the spam to a
                        // single drift attempt per 30s window, leaving real-drift paths (buffer-gap seek, post-reload)
                        // unaffected since they call startDriftCorrection() directly without going through this detector.
                        // Not while hidden. Background timers stretch well past the 1800ms hidden
                        // poll, so ordinary playback clears the fixed 5s delta on every tick and
                        // the 30s rate-limit below turns it into drift correction twice a minute,
                        // forever. That means playbackRate 1.1 for up to 30s at a time on a tab
                        // nobody is watching — audible for the many people who leave a stream
                        // playing in the background.
                        // Deliberately a visibility gate rather than subtracting elapsed time
                        // (which is how xBandaku/TwitchAdSolutions fixed the same symptom): the
                        // comment above records that state.position already jumps ~60s per ~12s
                        // on some channels while visible, so an elapsed-aware threshold would
                        // still fire, and the 1.1x cannot move state.position regardless.
                        if (isDocumentHidden()) {
                            // Mark the baseline stale as well as skipping. position keeps
                            // advancing while hidden and is rewritten every tick below, so the
                            // first visible tick would otherwise compare the entire hidden span
                            // against the 5s threshold and fire exactly once on return — moving
                            // the false positive rather than removing it. Same trap as the wedge
                            // frame baseline above.
                            playerBufferState.positionBaselineStale = true;
                        } else if (playerBufferState.positionBaselineStale) {
                            // First visible tick after a hidden span: let the baseline below be
                            // rewritten, and compare from the next tick's normal interval.
                            playerBufferState.positionBaselineStale = false;
                        } else if (playerBufferState.position > 0 && position - playerBufferState.position > 5 && !playerBufferState.inAdBreak && (!playerBufferState.lastBackupSwitchAt || Date.now() - playerBufferState.lastBackupSwitchAt >= 10000) && (!playerBufferState.lastDriftStartedAt || Date.now() - playerBufferState.lastDriftStartedAt >= 30000)) {
                            console.log('[AD DEBUG] Position jumped ' + (position - playerBufferState.position).toFixed(1) + 's — starting drift correction');
                            startDriftCorrection(player.getHTMLVideoElement?.());
                            playerBufferState.lastDriftStartedAt = Date.now();
                        }
                        playerBufferState.position = position;
                        playerBufferState.videoCurrentTime = videoCurrentTime;
                        playerBufferState.bufferedPosition = bufferedPosition;
                        playerBufferState.bufferDuration = bufferDuration;
                    } else {
                        playerBufferState.numSame = 0;
                    }
                }
            } catch (err) {
                console.error('error when monitoring player for buffering: ' + err);
                playerForMonitoringBuffering = null;
            }
        }
        if (playerBufferState.inAdBreak || (playerBufferState.adBreakEndedAt && Date.now() - playerBufferState.adBreakEndedAt < 15000)) { trackAdBreakStall(playerForMonitoringBuffering); }
        // In-ad frozen-buffer-gap seek (mirrors GosuDRM/TTV-AB _trySeekPastFrozenBufferGap, #33 / v9.7.5):
        // the main buffer-stall recovery is gated !inAdBreak and the strip-recovery only fires while
        // stripping, so on a CSAI break a frozen-at-gap autoplay backup has no recovery (loading circle).
        // Confirm the playhead is genuinely frozen — no advance for 3 monitor ticks AND readyState < 3
        // (starved) — then seek past the buffered hole. Live-only + confirmed-frozen, so it can't skip
        // VOD content or fire while the player is still progressing.
        // Also for 15s after the break, for a hole Twitch's player paused at (below), where the return to main leaves one.
        const inAdGapWindow = playerBufferState.inAdBreak || (playerBufferState.adBreakEndedAt > 0 && Date.now() - playerBufferState.adBreakEndedAt < 15000);
        if (inAdGapWindow && !isActivelyStrippingAds && !DisableInAdGapSeek && playerForMonitoringBuffering
            && playerForMonitoringBuffering.state?.props?.content?.type === 'live') {
            try {
                const v = playerForMonitoringBuffering.player?.getHTMLVideoElement?.();
                const ct = v ? v.currentTime : 0;
                const last = playerBufferState.gapJumpLastPosition;
                if (!v || last === undefined || last < 0 || ct > last + 0.2 || ct < last) {
                    playerBufferState.gapJumpStuckTicks = 0;
                } else {
                    playerBufferState.gapJumpStuckTicks = (playerBufferState.gapJumpStuckTicks || 0) + 1;
                }
                playerBufferState.gapJumpLastPosition = ct;
                // A playhead parked at the end of a buffered range with the next range at most 3s on cannot play
                // on unless the player fills that hole, and switching to a backup leaves exactly that (2026-12-09:
                // buffered 1305.3-1335.3 then 1337.3, playhead 1335.3, frozen 2.4s). Seek after one frozen tick
                // there; anywhere else keep the 3-tick confirmation.
                let gapAtPlayhead = false;
                if (v && v.buffered && v.buffered.length > 1) {
                    for (let i = 0; i < v.buffered.length - 1; i++) {
                        const ahead = v.buffered.start(i + 1) - ct;
                        if (Math.abs(v.buffered.end(i) - ct) < 0.3 && ahead > 0.25 && ahead <= 3) { gapAtPlayhead = true; break; }
                    }
                }
                // Twitch's player pauses the video at such a hole and waits for its own 3s check (TTV-AB 42.0.1, 1.9-5.1s freezes
                // around breaks in their 2026-12-10/15 logs), so that case is seeked too, unless the viewer paused, then resumed.
                const pausedAtHole = !!v && v.paused && gapAtPlayhead && !playerBufferState.userPauseIntent;
                if (v && (pausedAtHole || (playerBufferState.inAdBreak && !v.paused)) && !v.ended && (playerBufferState.gapJumpStuckTicks || 0) >= (gapAtPlayhead ? 1 : 3) && (v.readyState ?? 4) < 3 && v.buffered && v.buffered.length > 1) {
                    const gapLabel = playerBufferState.inAdBreak ? 'In-ad buffer-gap seek' : 'Post-break buffer-gap seek';
                    for (let i = 0; i < v.buffered.length; i++) {
                        const gapStart = v.buffered.start(i);
                        if (gapStart > ct + 0.25) {
                            console.log('[AD DEBUG] ' + gapLabel + ' — playhead ' + ct.toFixed(1) + 's frozen ' + playerBufferState.gapJumpStuckTicks + ' ticks (readyState ' + v.readyState + (v.paused ? ', paused by Twitch\'s player' : '') + '); seeking ' + (gapStart - ct).toFixed(1) + 's past gap to ' + gapStart.toFixed(1) + 's');
                            v.currentTime = gapStart + 0.05;
                            if (v.paused) { try { playerForMonitoringBuffering.player.play()?.catch?.(() => {}); } catch {} }
                            logRecoveryOutcome(gapLabel, 3000);
                            playerBufferState.gapJumpStuckTicks = 0;
                            playerBufferState.gapJumpLastPosition = -1;
                            break;
                        }
                    }
                }
                // No gap ahead but frozen inside buffered data: the decoder is stuck (nudgeStuckDecoder). At most twice a
                // break, and not while every backup has ads, whose blanked segments carry no frames by design.
                if (v && playerBufferState.inAdBreak && (playerBufferState.gapJumpStuckTicks || 0) >= 3 && !playerBufferState.allBackupsAdLaden && (playerBufferState.inAdNudges || 0) < 2) {
                    const nudge = nudgeStuckDecoder(v);
                    if (nudge) {
                        playerBufferState.inAdNudges = (playerBufferState.inAdNudges || 0) + 1;
                        console.log('[AD DEBUG] In-ad decoder nudge — playhead ' + nudge.from.toFixed(1) + 's frozen ' + playerBufferState.gapJumpStuckTicks + ' ticks inside buffered data (readyState ' + v.readyState + '); seeking ' + nudge.skipped.toFixed(1) + 's ahead to restart decoding [' + playerBufferState.inAdNudges + '/2]');
                        logRecoveryOutcome('In-ad decoder nudge', 3000);
                        playerBufferState.gapJumpStuckTicks = 0;
                        playerBufferState.gapJumpLastPosition = -1;
                    }
                }
            } catch {}
        }
        // Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0):
        // the "frozen video with running audio after an ad break" case (often after switching tabs and
        // coming back). The playhead keeps ADVANCING (audio clock alive) but the decoder stops emitting
        // frames — so the currentTime-based freeze checks above (the gap-seek) are
        // structurally blind to it. Detect it directly by decoded-frame count: arm a watch on the
        // ad→no-ad edge, then flag ticks where currentTime advanced but
        // getVideoPlaybackQuality().totalVideoFrames did not. Escalate pause/play, then hard reload.
        // twitchAdSolutions_disablePostBreakWedge=true to disable.
        {
            const wedgeInAd = !!playerBufferState.inAdBreak;
            // Arm on the break-end edge (was in ad, now not) — start a bounded ~40-tick watch window.
            if (playerBufferState.wedgePrevInAdBreak && !wedgeInAd) {
                playerBufferState.wedgeEvalsRemaining = 40;
                playerBufferState.wedgeLastTime = -1;
                playerBufferState.wedgeLastFrames = -1;
                playerBufferState.wedgeEvidence = 0;
                playerBufferState.wedgeHealthy = 0;
                playerBufferState.wedgeActions = 0;
            }
            playerBufferState.wedgePrevInAdBreak = wedgeInAd;
            // Chrome's background video-track optimisation disables the video track for a
            // hidden MSE page after a few seconds: decode stops while audio and currentTime keep
            // advancing. That is precisely the signature this check hunts for — "audio running,
            // video frozen" — so every backgrounded tab read as a wedge. Six evidence ticks is
            // ~11s at the hidden poll rate (600ms x3), after which it escalated to pause/play and
            // then a hard reload of a completely healthy stream. In Picture-in-Picture the frames
            // really are being presented, so that case still evaluates.
            const wedgeHidden = isDocumentHidden()
                && !(typeof document !== 'undefined' && document.pictureInPictureElement);
            if (wedgeHidden) {
                // Drop the baseline. Without this the first visible tick compares a whole hidden
                // span of currentTime against zero decoded frames and manufactures full evidence
                // immediately — so skipping alone would move the false positive rather than
                // remove it. A pause needs no equivalent reset: currentTime does not advance
                // there, so no spurious delta accumulates.
                playerBufferState.wedgeLastTime = -1;
                playerBufferState.wedgeLastFrames = -1;
            } else if (!DisablePostBreakWedge && !wedgeInAd && (playerBufferState.wedgeEvalsRemaining || 0) > 0
                && !playerBufferState.userPauseIntent && playerForMonitoringBuffering
                && playerForMonitoringBuffering.state?.props?.content?.type === 'live') {
                try {
                    const wv = playerForMonitoringBuffering.player?.getHTMLVideoElement?.();
                    // Only evaluable when the element is actively presenting: playing, has a video track,
                    // decoded metadata, and exposes the playback-quality API. Otherwise wait (don't burn budget).
                    if (wv && !wv.ended && !wv.paused && wv.videoWidth > 0 && (wv.readyState ?? 0) >= 2
                        && typeof wv.getVideoPlaybackQuality === 'function') {
                        let totalFrames = -1;
                        try { totalFrames = Number(wv.getVideoPlaybackQuality()?.totalVideoFrames); } catch {}
                        if (Number.isFinite(totalFrames) && totalFrames >= 0) {
                            const t = wv.currentTime || 0;
                            const prevT = playerBufferState.wedgeLastTime;
                            const prevF = playerBufferState.wedgeLastFrames;
                            playerBufferState.wedgeLastTime = t;
                            playerBufferState.wedgeLastFrames = totalFrames;
                            // Need a baseline AND real playhead advance (frozen playhead is the other block's
                            // job — here we specifically want time-moving-but-frames-flat).
                            if (prevT >= 0 && prevF >= 0 && t > prevT + 0.3) {
                                playerBufferState.wedgeEvalsRemaining--;
                                const framesDelta = totalFrames - prevF;
                                if (framesDelta < 0) {
                                    // Frame counter went backwards → media element was re-instantiated (a
                                    // reload). Rebaselined above; don't count this boundary as evidence.
                                    playerBufferState.wedgeEvidence = 0;
                                    playerBufferState.wedgeHealthy = 0;
                                } else if (framesDelta >= 5) {
                                    // Decoder healthy — producing frames. Disarm after a few healthy ticks.
                                    playerBufferState.wedgeEvidence = 0;
                                    playerBufferState.wedgeHealthy = (playerBufferState.wedgeHealthy || 0) + 1;
                                    if (playerBufferState.wedgeHealthy >= 3) playerBufferState.wedgeEvalsRemaining = 0;
                                } else if (framesDelta <= 1) {
                                    // Wedge evidence — playhead advanced but ~no new frames.
                                    playerBufferState.wedgeHealthy = 0;
                                    playerBufferState.wedgeEvidence = (playerBufferState.wedgeEvidence || 0) + 1;
                                    if (playerBufferState.wedgeEvidence >= 6 && isOfflineNow()) {
                                        // Clear the evidence but spend no wedge action: re-arm when back online.
                                        playerBufferState.wedgeEvidence = 0;
                                        logOfflineSkip('post-break wedge recovery');
                                    } else if (playerBufferState.wedgeEvidence >= 6) {
                                        playerBufferState.wedgeEvidence = 0;
                                        playerBufferState.wedgeActions = (playerBufferState.wedgeActions || 0) + 1;
                                        const wedgeReload = playerBufferState.wedgeActions >= 2 || (Date.now() - playerBufferState.reloadSkippedAt) < 60000;// nudge first, reload if it recurs; straight to the reload after a skipped end-of-break reload, which a pause/play cannot stand in for
                                        const recentReload = playerBufferState.lastReloadAt && (Date.now() - playerBufferState.lastReloadAt) < 15000;
                                        console.log('[AD DEBUG] Post-break video wedge — playhead advancing at ' + t.toFixed(1) + 's but only ' + Math.max(0, framesDelta) + ' decoded frame(s) over ' + (t - prevT).toFixed(1) + 's (audio-alive/video-frozen after break) — ' + (wedgeReload ? 'hard reload' : 'pause/play nudge') + '');
                                        if (wedgeReload) {
                                            playerBufferState.wedgeEvalsRemaining = 0;
                                            if (!recentReload) {
                                                doTwitchPlayerTask(false, true, 'early', true);// the decoder is frozen, so the player only looks healthy
                                                logRecoveryOutcome('Post-break wedge reload', 6000);
                                            } else {
                                                console.log('[AD DEBUG] Post-break wedge reload SUPPRESSED — a reload fired <15s ago; relying on it');
                                            }
                                        } else {
                                            doTwitchPlayerTask(true, false);
                                            logRecoveryOutcome('Post-break wedge pause/play nudge', 3000);
                                        }
                                        playerBufferState.lastFixTime = Date.now();
                                    }
                                } else {
                                    // Ambiguous (2-4 frames): neither clearly healthy nor wedged — reset the
                                    // healthy streak but keep any accumulated evidence (matches TTV-AB).
                                    playerBufferState.wedgeHealthy = 0;
                                }
                            }
                        }
                    }
                } catch {}
            }
        }
        // Loading-circle health check: during an ad strip+recovery loop the normal buffer monitor
        // is gated off (isActivelyStrippingAds), so a visibly stalled player would otherwise wait
        // for the worker's poll-based early reload (~10s). This catches the visible stall ~3s after
        // it starts and triggers a reload directly, eliminating most of the loading-circle window.
        if (isActivelyStrippingAds && playerForMonitoringBuffering) {
            try {
                const player = playerForMonitoringBuffering.player;
                const video = player?.getHTMLVideoElement?.();
                if (video && !video.ended && !playerBufferState.userPauseIntent) {
                    // Track whether the player has ever had data — distinguishes a real stall
                    // (had data, lost data) from initial player init (never had data yet).
                    // Without this, fresh page load + preroll causes PR #96 to misfire repeatedly
                    // because readyState=0 is normal during init.
                    if (video.readyState >= 3) {
                        playerBufferState.hasHadData = true;
                    }
                    const isStalled = video.readyState < 3 && (video.paused || video.networkState === 2);
                    const stallReloadCooldown = 15000;
                    const cooldownExpired = !playerBufferState.lastAdStallReloadAt || (Date.now() - playerBufferState.lastAdStallReloadAt) > stallReloadCooldown;
                    // Don't fire loading-circle reload if ANY reload happened recently — readyState=0
                    // is the expected transient state during a reload's MediaSource teardown. Without
                    // this, an early-reload in flight can trigger a redundant loading-circle reload.
                    const recentReload = playerBufferState.lastReloadAt && (Date.now() - playerBufferState.lastReloadAt) < stallReloadCooldown;
                    if (isStalled && cooldownExpired && !recentReload && playerBufferState.hasHadData) {
                        if (!playerBufferState.adStallStartAt) {
                            playerBufferState.adStallStartAt = Date.now();
                        } else if ((Date.now() - playerBufferState.adStallStartAt) > 3000 && isOfflineNow()) {
                            // adStallStartAt deliberately left set, so the reload fires on the first
                            // tick after the connection returns rather than restarting the 3s window.
                            logOfflineSkip('loading-circle reload during the ad break');
                        } else if ((Date.now() - playerBufferState.adStallStartAt) > 3000 && playerBufferState.allBackupsAdLaden) {
                            // Expected while every backup type has ads: nothing ad-free exists and the blanked ad segments carry no frames.
                            // The worker skips its early reload for the same reason; the end-of-break reload still runs.
                            if (!playerBufferState.loggedAdLadenStallSkip) {
                                playerBufferState.loggedAdLadenStallSkip = true;
                                console.log('[AD DEBUG] Loading circle during ad break — not reloading: every backup type had ads, so a new session would too');
                            }
                        } else if ((Date.now() - playerBufferState.adStallStartAt) > 3000) {
                            console.log('[AD DEBUG] Loading circle detected during ad break (' + ((Date.now() - playerBufferState.adStallStartAt) / 1000).toFixed(1) + 's stall, readyState=' + video.readyState + ') — early reload');
                            playerBufferState.lastAdStallReloadAt = Date.now();
                            playerBufferState.adStallStartAt = 0;
                            // Hard reload: a stuck media player needs its MediaSource rebuilt, not just an m3u8 refetch.
                            doTwitchPlayerTask(false, true, 'early');
                        }
                    } else if (!isStalled) {
                        playerBufferState.adStallStartAt = 0;
                    }
                }
            } catch {}
        } else if (!isActivelyStrippingAds && playerBufferState.adStallStartAt) {
            playerBufferState.adStallStartAt = 0;
        }
        // Only a player that reports its content type says whether it is live. A tick that cannot find
        // the player (mid-reload, no core yet, a lookup error) or finds no content type is unknown, and
        // reading that as not live hid the ad-break banner until the next tick, or for good.
        const contentType = playerForMonitoringBuffering?.state?.props?.content?.type;
        if (contentType) {
            const isLive = contentType === 'live';
            if (playerBufferState.isLive && !isLive) {
                updateAdblockBanner({
                    hasAds: false
                });
            }
            playerBufferState.isLive = isLive;
            playerBufferState.contentType = contentType;
        }
        // Force immediate tick when tab becomes visible so stalls are caught fast on return
        if (typeof document !== 'undefined' && !monitorPlayerBuffering.visibilityHooked) {
            monitorPlayerBuffering.visibilityHooked = true;
            document.addEventListener('visibilitychange', () => {
                if (!isDocumentHidden() && !monitorPlayerBuffering.pendingTick) {
                    monitorPlayerBuffering.pendingTick = true;
                    setTimeout(() => { monitorPlayerBuffering.pendingTick = false; monitorPlayerBuffering(); }, 100);
                }
            });
        }
        // Catch persistent ad-break overlays (e.g. "taking an ad break / stick around")
        // even after hasAds has transitioned to false. updateAdblockBanner only calls
        // hideTwitchAdOverlays during the active ad break; some overlays have their own
        // lifecycle and stay visible afterwards. Running here on every monitor tick
        // (1-3s cadence) keeps them hidden without a dedicated interval.
        try { hideTwitchAdOverlays(); } catch {}
        // Visibility-aware backoff: poll 3x slower when tab is hidden (but NOT during PiP — user is still watching).
        // Exception: don't back off during an active ad break — hidden-tab recovery (backup search → reload) is
        // already slowed by browser timer clamping; the 3x backoff compounds the "stuck loading until refocus"
        // stall some users hit when a break starts on a backgrounded tab (issue #129). Workaround, not a full fix:
        // background media deprioritization is browser-level. Negligible cost — only polls faster while hidden + in-break.
        const shouldThrottle = typeof document !== 'undefined' && isDocumentHidden() && !document.pictureInPictureElement && !playerBufferState.inAdBreak;
        rescheduleDelay = shouldThrottle ? PlayerBufferingDelay * 3 : PlayerBufferingDelay;
        } finally {
            // One chain only. The visibilitychange hook below fires an extra tick to catch stalls
            // fast on return, that tick reschedules through this same tail, and the original
            // chain's successor is still pending — so without this every hidden->visible
            // transition left another loop running alongside, doubling the monitor's rate (and
            // its reload attempts) for the rest of the session. Cancel the pending successor
            // before installing this tick's.
            clearTimeout(monitorPlayerBuffering.timer);
            monitorPlayerBuffering.timer = setTimeout(monitorPlayerBuffering, rescheduleDelay);
        }
    }
    // document.querySelector('video') returns the first <video> in the DOM, which since
    // July 2026 can be a separate Twitch ad element beside the player or in chat (#249).
    // Skip anything the guard below has marked, so mute/playbackRate work always lands on
    // the real player instead of being aimed at — or skipped because of — an ad element.
    function getPlayerVideoElement() {
        // Look inside the player container first. Side and chat ad elements live outside it —
        // that is the premise of #249 — so this resolves the real player even when an ad element
        // was never marked, which happens on a non-Amazon host whose aria-label is localized
        // (the v68.5.10 label test is English-only). That makes finding our own <video> independent
        // of whether ad detection worked, which it should never have depended on.
        if (cachedPlayerRootDiv && cachedPlayerRootDiv.isConnected) {
            const scoped = cachedPlayerRootDiv.getElementsByTagName('video');
            for (let i = 0; i < scoped.length; i++) {
                if (!scoped[i].dataset.tasAdHidden) { return scoped[i]; }
            }
        }
        // Fallback, unchanged: cachedPlayerRootDiv is only populated by updateAdblockBanner, so it
        // is null until the first banner update, and this also covers the player's <video> not
        // being inside .video-player — nothing else in the codebase relies on that containment.
        const videos = document.getElementsByTagName('video');
        for (let i = 0; i < videos.length; i++) {
            if (!videos[i].dataset.tasAdHidden) { return videos[i]; }
        }
        return null;
    }
    // FFZ's audio compressor replaces the player's <video> on every player.load(), and inside the
    // setSrc it wraps, carrying volume and mute across but not playback intent. So the element our
    // reload produces can land paused until the 3000ms post-reload resume finds it. (Not the cause in
    // issue #270: those logs lack FFZ's "Recreating video element" line, so no swap happened.)
    // FrankerFaceZ/FrankerFaceZ#1855 fixes that on FFZ's side with one
    // line, autoplay on the replacement when the old element was playing, and is still unmerged, so
    // this applies the same thing from ours. Gated on FFZ's own _ffz_compressor marker on the element
    // being replaced: FFZ only swaps elements that carry it, so without the compressor nothing here
    // runs. autoplay rather than a bare play(): the new element has no source yet when it appears,
    // and the media load that follows can abort a play() issued that early, while the autoplay
    // flag is read when data arrives. Cleared once playing, so a later load cannot override a pause.
    // Main scope only.
    function armFfzCompressorResume(oldVideo) {
        if (!oldVideo || !oldVideo._ffz_compressor || oldVideo.paused || oldVideo.ended) {
            return false;
        }
        // The whole window is watched, not just the first swap: on a hard reload FFZ's setSrc wrapper
        // replaces the element and then Twitch's new media player instance can replace it again, and
        // autoplay set on the first one would then sit on a detached element. Each newly mounted
        // element is handled once.
        const startedAt = Date.now();
        let lastSeen = oldVideo;
        const timer = setInterval(() => {
            try {
                if (Date.now() - startedAt > 3000 || playerBufferState.userPauseIntent) {
                    clearInterval(timer);
                    return;
                }
                const cur = getPlayerVideoElement();
                if (!cur || cur === lastSeen) {
                    return;
                }
                lastSeen = cur;
                if (!cur.paused || cur.ended) {
                    return;
                }
                cur.autoplay = true;
                const clearAutoplay = () => { cur.autoplay = false; };
                cur.addEventListener('playing', clearAutoplay, { once: true });
                setTimeout(clearAutoplay, 5000);
                if (cur.readyState >= 2) {
                    cur.play()?.catch?.(() => {});
                }
                console.log('[AD DEBUG] FFZ audio compressor replaced the player element on reload — set it to resume, as the old one was playing');
            } catch {
                clearInterval(timer);
            }
        }, 100);
        return true;
    }
    // Reload-log diagnostics. Issue #270 took two rounds to establish that FFZ was still running in
    // a log labelled "FFZ Off", and a third to establish its audio compressor had not been involved,
    // so the reload line now states both. window.ffz is FFZ's own instance (src/main.ts) and stays
    // in the page after the extension is switched off until the tab reloads, which is exactly the
    // case worth reporting. Main scope only; neither may throw into the reload.
    // How far behind live the player is, as each source sees it. The latency checks (the 4s skipped-reload
    // check, doTwitchPlayerTask's healthy skip) read the <video> seekable range, and on 2026-12-06 four checks in
    // a row could not measure it, so this puts the player's own figures beside it until one is known to work.
    // Main scope; returns text and never throws, since it runs inside recovery paths.
    function describeLatencyForLog(video) {
        let seek = 'no element';
        try {
            if (video) {
                const s = video.seekable;
                if (!s || s.length === 0) {
                    seek = 'empty';
                } else {
                    const lag = s.end(s.length - 1) - video.currentTime;
                    seek = !Number.isFinite(lag) ? 'not finite' : (lag >= 0 && lag < 3600 ? lag.toFixed(1) + 's' : 'out of range (' + lag.toFixed(0) + 's)');
                }
            }
        } catch {
            seek = 'unreadable';
        }
        let own = 'not found';
        try {
            const p = getPlayerAndState()?.player;
            if (p) {
                if (typeof p.getLiveLatency === 'function') {
                    const l = Number(p.getLiveLatency());
                    own = Number.isFinite(l) ? l.toFixed(1) + 's' : 'not finite';
                } else {
                    own = 'no getLiveLatency';
                }
                if (typeof p.getBufferDuration === 'function') {
                    const b = Number(p.getBufferDuration());
                    if (Number.isFinite(b)) { own += ', buffer ' + b.toFixed(1) + 's'; }
                }
            }
        } catch {
            own = 'unreadable';
        }
        return 'latency: seekable ' + seek + ', player ' + own;
    }
    // The <video> buffered ranges and the playhead, for the outcome lines: a playhead frozen at readyState < 3
    // while the player reports seconds of buffer means a hole in the buffer, which these show directly.
    // Main scope; returns text and never throws.
    function describeBufferedForLog(video) {
        try {
            if (!video) { return 'buffered: no element'; }
            const b = video.buffered;
            if (!b) { return 'buffered unreadable'; }
            const parts = [];
            for (let i = 0; i < b.length && i < 4; i++) { parts.push(b.start(i).toFixed(1) + '-' + b.end(i).toFixed(1)); }
            return 'buffered ' + (parts.length ? parts.join(' ') : 'none') + (b.length > 4 ? ' (+' + (b.length - 4) + ' more)' : '') + ' (playhead ' + Number(video.currentTime).toFixed(1) + 's)';
        } catch {
            return 'buffered unreadable';
        }
    }
    // A playhead stalled before a buffered range (readyState < 3, playing, data loaded further on) is in a
    // hole: seen after an early release served from the 360p backup, the player's buffer growing to ~25s
    // while the playhead sat still. Seeks to the start of the next range, as the in-ad gap seek does, and
    // returns { from, to, skipped }, or null when there is no such range. Main scope; never throws.
    function seekPastBufferGap(video) {
        try {
            if (!video || video.paused || video.ended || !((video.readyState ?? 4) < 3) || !video.buffered) { return null; }
            const ct = video.currentTime;
            for (let i = 0; i < video.buffered.length; i++) {
                const start = video.buffered.start(i);
                if (start > ct + 0.25) {
                    const to = start + 0.05;
                    video.currentTime = to;
                    return { from: ct, to, skipped: to - ct, how: 'gap' };
                }
            }
        } catch {}
        return null;
    }
    // How long the viewer sat on a frozen playhead during an ad break: the loading circle, which no other line
    // measures. Sampled on each buffer-monitor tick (1-3s), so it is coarse; time the viewer paused is not counted. A tick
    // with no element, or a different one from the last tick, is a reload: the time since the last tick counts
    // as stalled and is also totalled as mid-reload (an HEVC/AV1 break has two reloads in it, which a playhead
    // diff alone cannot see, since a new element has no baseline). Also, for the 360p freeze, whose
    // trigger is unknown: when each freeze starts and ends (at most 3 a break) with the decoder's own counts, and
    // each change of picture height. These run for 15s past the break too, since the switch back to the main
    // stream's quality usually lands just after it; only the stall total is limited to the break.
    // Main scope; never throws.
    function trackAdBreakStall(pm) {
        try {
            const now = Date.now();
            const inBreak = !!playerBufferState.inAdBreak;
            const video = pm && pm.player && typeof pm.player.getHTMLVideoElement === 'function' ? pm.player.getHTMLVideoElement() : null;
            const ct = video ? Number(video.currentTime) : NaN;
            // Relative to the break end once there is one, so a freeze that began just before it is not placed after it.
            const when = (t) => playerBufferState.adBreakEndedAt && t >= playerBufferState.adBreakEndedAt ? ((t - playerBufferState.adBreakEndedAt) / 1000).toFixed(1) + 's after the break' : ((t - playerBufferState.adBreakSeenAt) / 1000).toFixed(1) + 's into the break';
            const sameElement = !!video && video === playerBufferState.adStallEl;
            const measurable = sameElement && (!video.paused || !playerBufferState.userPauseIntent) && Number.isFinite(ct) && playerBufferState.adStallLastT >= 0;
            if (playerBufferState.adStallLastAt > 0 && !sameElement) {
                if (inBreak) {
                    const span = now - playerBufferState.adStallLastAt;
                    playerBufferState.adStallMs += span;
                    playerBufferState.adReloadMs += span;
                }
            } else if (measurable && Math.abs(ct - playerBufferState.adStallLastT) < 0.1) {
                if (inBreak) { playerBufferState.adStallMs += now - playerBufferState.adStallLastAt; }
                if (!playerBufferState.adStallSince) {
                    playerBufferState.adStallSince = playerBufferState.adStallLastAt;
                    playerBufferState.adStallOnsetLogged = playerBufferState.adStallEdges < 3;
                    if (playerBufferState.adStallOnsetLogged) {
                        playerBufferState.adStallEdges++;
                        console.log('[AD DEBUG] Playhead froze ' + when(playerBufferState.adStallSince) + ' — ' + (video.videoHeight || '?') + 'p, readyState ' + video.readyState + ', ' + describeBufferedForLog(video) + ', ' + describeDecodeForLog(video));
                    }
                }
            } else if (measurable && playerBufferState.adStallSince) {
                if (playerBufferState.adStallOnsetLogged) {
                    console.log('[AD DEBUG] Playhead moving again after ' + ((now - playerBufferState.adStallSince) / 1000).toFixed(1) + 's, ' + when(now) + ' — ' + (video.videoHeight || '?') + 'p, ' + describeDecodeForLog(video));
                }
                playerBufferState.adStallSince = 0;
                playerBufferState.adStallOnsetLogged = false;
            }
            const h = video ? Number(video.videoHeight) || 0 : 0;
            if (h > 0) {
                if (playerBufferState.adBreakHeight && h !== playerBufferState.adBreakHeight && playerBufferState.adHeightChanges < 6) {
                    playerBufferState.adHeightChanges++;
                    console.log('[AD DEBUG] Picture ' + playerBufferState.adBreakHeight + 'p → ' + h + 'p ' + when(now));
                }
                playerBufferState.adBreakHeight = h;
            }
            // A hidden page decodes no video and the hidden-page skips change what the checks do, so the break-end line
            // says how much of the break the page was hidden (each tick's span, by the state seen at that tick).
            if (inBreak && playerBufferState.adStallLastAt > 0 && typeof isDocumentHidden === 'function' && isDocumentHidden()) { playerBufferState.adHiddenMs += now - playerBufferState.adStallLastAt; }
            playerBufferState.adStallEl = video || null;
            playerBufferState.adStallLastT = Number.isFinite(ct) ? ct : -1;
            playerBufferState.adStallLastAt = now;
        } catch {}
    }
    // Log-only: a still picture on a visible page while the playhead keeps moving (audio plays,
    // no new frames): a freeze. 2026-12-07, release v194: the stream froze on a still picture after
    // a break in a background tab and came back by itself, with no vaft line. Browsers stop decoding
    // video in a hidden tab (see isDocumentHidden), so the baseline is dropped while hidden and
    // the log says how long the page had been visible again. Called on every monitor tick; capped
    // (first 10 freezes, then every 10th); never throws.
    // Log-only (testing 715.0.85, TTV-AB 34.0.1 bf1b2f23): the live video's playhead falling back by
    // more than 5s on the same element, i.e. the player restarting its timeline. TTV-AB #123 traced an
    // audio desync and a blackout with no ad break in the log to one of these, found only from the
    // export's counters. A new element is a rebaseline, not a restart; vaft's own seeks only move
    // forward. Names a vaft reload in the last 10s, since a soft reload can keep the element.
    // At most 20 per page; never throws.
    const timelineRestartState = { el: null, time: -1, src: '', count: 0 };
    function noteTimelineRestart(video) {
        const st = timelineRestartState;
        try {
            if (!video || playerBufferState.isLive !== true) { st.el = null; st.time = -1; return; }
            const t = Number(video.currentTime) || 0;
            const src = String(video.currentSrc || video.src || '');
            const prevT = st.time, prevSrc = st.src, same = st.el === video;
            st.el = video; st.time = t; st.src = src;
            if (!same || prevT < 0 || prevT - t <= 5 || st.count >= 20) { return; }
            st.count++;
            const now = Date.now();
            let brk = 'no ad break seen yet';
            if (playerBufferState.inAdBreak) {
                brk = 'during an ad break';
            } else if (playerBufferState.adBreakEndedAt) {
                brk = ((now - playerBufferState.adBreakEndedAt) / 1000).toFixed(1) + 's after the last ad break';
            }
            const reloadAgo = playerBufferState.lastReloadAt ? now - playerBufferState.lastReloadAt : -1;
            let focused = 'unknown';
            try { focused = document.hasFocus() ? 'focused' : 'unfocused'; } catch {}
            console.log('[AD DEBUG] Video timeline restarted (#' + st.count + ') at ' + t.toFixed(1) + 's after playing to ' + prevT.toFixed(1) + 's, '
                + (src !== prevSrc ? 'on a new video source' : 'on the same video source') + ', readyState ' + video.readyState
                + ', page ' + (isDocumentHidden() ? 'hidden' : 'visible') + ' and ' + focused + ', ' + brk
                + (reloadAgo >= 0 && reloadAgo < 10000 ? ', ' + (reloadAgo / 1000).toFixed(1) + 's after a vaft reload' : ''));
        } catch {}
    }
    const frozenPictureState = { el: null, time: -1, frames: -1, frozenFor: 0, frozenSince: 0, logged: false, counted: false, count: 0, visibleSince: 0, sawHidden: false, onReturn: false };
    function noteFrozenPicture(video) {
        const st = frozenPictureState;
        try {
            const now = Date.now();
            const endFreeze = () => { st.frozenFor = 0; st.frozenSince = 0; st.logged = false; st.counted = false; st.onReturn = false; };// silently: no 'moving again' line
            const reset = () => { st.time = -1; st.frames = -1; endFreeze(); };
            if (!video || typeof video.getVideoPlaybackQuality !== 'function') { reset(); return; }
            if (isDocumentHidden()) {
                st.sawHidden = true;
                st.visibleSince = 0;
                reset();
                return;
            }
            if (!st.visibleSince) { st.visibleSince = now; }
            if (st.el !== video) { st.el = video; reset(); }
            const t = Number(video.currentTime) || 0;
            const f = video.getVideoPlaybackQuality().totalVideoFrames;
            const prevT = st.time, prevF = st.frames;
            st.time = t;
            st.frames = f;
            if (prevT < 0 || video.paused || video.ended || video.readyState < 2) { endFreeze(); return; }
            const dt = t - prevT;
            if (f > prevF) {
                if (st.logged) {
                    console.log('[AD DEBUG] Picture moving again after ' + ((now - st.frozenSince) / 1000).toFixed(1) + 's frozen (playhead ran ' + st.frozenFor.toFixed(1) + 's meanwhile), page visible ' + ((now - st.visibleSince) / 1000).toFixed(1) + 's' + (st.onReturn ? ', a freeze that began as the page became visible' : ''));
                }
                endFreeze();
                return;
            }
            if (dt <= 0.2) { return; }// playhead not moving either: a stall, which the stall checks own
            if (dt > 5) { endFreeze(); return; }// a seek (gap seek, nudge, catch-up), not playback: rebaseline
            if (!st.frozenSince) { st.frozenSince = now; }
            st.frozenFor += dt;
            if (st.counted || st.frozenFor < 1) { return; }
            st.counted = true;// one count per freeze, printed or not
            st.count++;
            if (st.count > 10 && st.count % 10 !== 0) { return; }
            st.logged = true;
            let brk = 'no ad break seen yet';
            if (playerBufferState.inAdBreak) {
                brk = 'during an ad break';
            } else if (playerBufferState.adBreakEndedAt) {
                brk = ((now - playerBufferState.adBreakEndedAt) / 1000).toFixed(1) + 's after the last ad break';
            }
            let vis = 'page visible ' + ((now - st.visibleSince) / 1000).toFixed(1) + 's' + (st.sawHidden ? ' since it was last hidden' : '');
            // A browser stops decoding a background tab's video and takes a second or two to restart on
            // return, so a freeze beginning then is most likely that (2026-12-07, Firefox: two on returning
            // to the tab, 2.4s and 3.0s). Labelled, not hidden: a real fault just after a return still shows.
            // The 5s is a judgement of how long that restart takes, not a measurement.
            if (st.sawHidden && st.frozenSince - st.visibleSince < 5000) {
                st.onReturn = true;
                vis += ' (began ' + (Math.max(0, st.frozenSince - st.visibleSince) / 1000).toFixed(1) + 's after the page became visible: likely the browser restarting video decoding, not a stream fault)';
            }
            console.log('[AD DEBUG] Picture frozen (#' + st.count + ') — playhead ran ' + st.frozenFor.toFixed(1) + 's with no new frames, ' + vis + ', ' + brk + ', readyState ' + video.readyState + ', ' + video.videoHeight + 'p, ' + describeDecodeForLog(video));
        } catch {}
    }
    // Twitch's player pauses its own <video> while it buffers (seen 2026-12-07 in a logged-out scan:
    // a 16s stall at startup, element paused at readyState 2, player state 'Buffering'). That pause is
    // not the user's, and recording it as userPauseIntent switched off the wedge check, the
    // loading-circle reload and the auto-resume for as long as it lasted. The player still reporting
    // isPaused() === false is what tells it apart from a user pausing during a stall. Main scope;
    // reads the player found by the last monitor tick; never throws.
    function isPlayerBufferingPause() {
        try {
            const p = playerForMonitoringBuffering && playerForMonitoringBuffering.player;
            return !!p && typeof p.getState === 'function' && typeof p.isPaused === 'function'
                && p.getState() === 'Buffering' && p.isPaused() === false;
        } catch {
            return false;
        }
    }
    // Log-only: every pause of the player's <video> that vaft did not cause, and the play that ends
    // it. Field logs (2026-12-07, release v193 and v194) reported a stopped stream with no vaft line;
    // those were freezes (see noteFrozenPicture), but a real pause was equally invisible: nothing
    // showed who paused it, when, or whether the page was hidden. Capped (first 20, then every 20th); never throws.
    const pauseLogState = { count: 0, pausedAt: 0, logged: false, lastEl: null };
    function notePauseEdge(video, kind) {
        try {
            const now = Date.now();
            const hidden = isDocumentHidden();
            const where = 'page ' + (hidden ? 'hidden' : 'visible') + ', readyState ' + video.readyState + ', playhead ' + (Number(video.currentTime) || 0).toFixed(1) + 's';
            if (kind === 'pause') {
                pauseLogState.count++;
                pauseLogState.pausedAt = now;
                const n = pauseLogState.count;
                const el = pauseLogState.lastEl === null ? 'first element seen' : (pauseLogState.lastEl === video ? 'same element' : 'new element');
                pauseLogState.lastEl = video;
                pauseLogState.logged = n <= 20 || n % 20 === 0;
                if (!pauseLogState.logged) { return; }
                let brk = 'no ad break seen yet';
                if (playerBufferState.inAdBreak) {
                    brk = 'during an ad break';
                } else if (playerBufferState.adBreakEndedAt) {
                    brk = ((now - playerBufferState.adBreakEndedAt) / 1000).toFixed(1) + 's after the last ad break';
                }
                let ps = '';
                try {
                    const p = playerForMonitoringBuffering && playerForMonitoringBuffering.player;
                    if (p && typeof p.getState === 'function') { ps = ', player state ' + p.getState(); }
                } catch {}
                const who = isPlayerBufferingPause() ? ' by Twitch\'s player while buffering' : ', not by vaft';
                let caller = '';
                if (pauseCallState.el === video && now - pauseCallState.at < 1000) {
                    caller = ', pause() called from ' + describePauseCaller(pauseCallState.stack, pauseCallState.own);
                } else if (pauseCallState.installed) {
                    caller = ', no pause() call from page script (the browser paused it)';
                }
                console.log('[AD DEBUG] Video paused' + who + ' (#' + n + ') — ' + where + ', ' + brk + ', ' + el + ps + caller);
                return;
            }
            if (kind === 'play' && pauseLogState.pausedAt) {
                const secs = ((now - pauseLogState.pausedAt) / 1000).toFixed(1);
                const wasLogged = pauseLogState.logged;
                pauseLogState.pausedAt = 0;
                pauseLogState.logged = false;
                if (wasLogged) {
                    console.log('[AD DEBUG] Video playing again after ' + secs + 's paused — ' + where);
                }
            }
        } catch {}
    }
    // Who paused the <video> (68.5.133 / 715.0.94, log-only). On 2026-12-09 switching tabs paused the stream, and the log could
    // not say by whom: Twitch's player still reported Playing. pause() is wrapped to record its caller's stack; a pause event
    // with no call just before it was the browser's own (a background-media policy, a saver mode). Never throws.
    const pauseCallState = { el: null, at: 0, stack: '', own: '', installed: false };
    function stackFrameFiles(stack) {
        const files = [];
        for (const line of String(stack || '').split('\n')) {
            const m = line.match(/((?:https?|chrome-extension|moz-extension|safari-web-extension):\/\/[^\s)@]+|\bVM\d+\b)/);
            if (!m) { continue; }
            const loc = m[1].replace(/[?#].*$/, '').replace(/(?::\d+)+$/, '');
            const ext = loc.match(/^[a-z-]+-extension:\/\/([^/]+)/);
            files.push(ext ? 'extension ' + ext[1] : (/^VM\d+$/.test(loc) ? loc + ' (a userscript or eval)' : loc.slice(loc.lastIndexOf('/') + 1) || loc));
        }
        return files;
    }
    function describePauseCaller(stack, own) {
        try {
            const out = [];
            for (const f of stackFrameFiles(stack)) {
                if (f === own || out.includes(f)) { continue; }
                out.push(f);
                if (out.length === 3) { break; }
            }
            return out.length ? out.join(' < ') : 'page script (no file in the stack)';
        } catch {
            return 'page script (unreadable stack)';
        }
    }
    try {
        if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype && typeof HTMLMediaElement.prototype.pause === 'function') {
            const realPause = HTMLMediaElement.prototype.pause;
            pauseCallState.own = stackFrameFiles(new Error().stack)[0] || '';
            HTMLMediaElement.prototype.pause = maskAsNative(function() {
                try {
                    pauseCallState.el = this;
                    pauseCallState.at = Date.now();
                    pauseCallState.stack = new Error().stack || '';
                } catch {}
                return realPause.apply(this, arguments);
            }, 'pause');
            pauseCallState.installed = true;
        }
    } catch {}
    // The decoder's own view, for the freeze lines: frames decoded, dropped and corrupted on this element (totals
    // since it was created), and any media error (code 3 is a decode error). Main scope; never throws.
    function describeDecodeForLog(video) {
        try {
            if (!video) { return 'no element'; }
            let q = 'no frame counts';
            if (typeof video.getVideoPlaybackQuality === 'function') {
                const p = video.getVideoPlaybackQuality();
                q = 'frames ' + p.totalVideoFrames + ' decoded, ' + p.droppedVideoFrames + ' dropped, ' + (p.corruptedVideoFrames ?? '?') + ' corrupted (this element)';
            }
            const err = video.error;
            return q + ', ' + (err ? 'media error ' + err.code + (err.message ? ' (' + err.message + ')' : '') : 'no media error');
        } catch {
            return 'decode state unreadable';
        }
    }
    // Called on the main thread's break-start and break-end edges: resets the per-break state at the start and
    // logs the stall total at the end. Main scope; never throws.
    function logAdBreakStall(hasAds) {
        try {
            const now = Date.now();
            if (hasAds) {
                playerBufferState.adStallMs = 0;
                playerBufferState.adReloadMs = 0;
                playerBufferState.adHiddenMs = 0;
                playerBufferState.adStallLastT = -1;
                playerBufferState.adStallLastAt = 0;// no baseline yet: the first tick only records one
                playerBufferState.adStallEl = null;
                playerBufferState.adBreakSeenAt = now;
                playerBufferState.adBreakEndedAt = 0;
                playerBufferState.adStallSince = 0;
                playerBufferState.adStallOnsetLogged = false;
                playerBufferState.adStallEdges = 0;
                playerBufferState.adBreakHeight = 0;
                playerBufferState.adHeightChanges = 0;
                return;
            }
            if (!playerBufferState.adBreakSeenAt || playerBufferState.adBreakEndedAt) { return; }
            console.log('[AD DEBUG] Ad break playback: playhead stalled ' + (playerBufferState.adStallMs / 1000).toFixed(1) + 's of ' + ((now - playerBufferState.adBreakSeenAt) / 1000).toFixed(1) + 's' + (playerBufferState.adReloadMs > 0 ? ', ' + (playerBufferState.adReloadMs / 1000).toFixed(1) + 's of it mid-reload' : '') + (playerBufferState.adHiddenMs > 0 ? ', page hidden ' + (playerBufferState.adHiddenMs / 1000).toFixed(1) + 's of it' : '') + ' (time the viewer paused not counted; sampled every 1-3s)');
            playerBufferState.adBreakEndedAt = now;// adBreakSeenAt is kept: the post-break lines place a freeze against both
        } catch {}
    }
    // Frozen INSIDE buffered data, with video loaded ahead: no gap to seek past, so the decoder itself is stuck.
    // Seen on 2026-12-06 on the 360p backup (a different H.264 profile and frame rate from the stream it is spliced
    // into): playhead 380.4s inside 352.0-403.2 at readyState 1, stalled 18.3s of a 24.2s break and still frozen
    // after the release. A seek within the range makes the browser restart decoding from a keyframe; 2s ahead
    // lands past the next segment boundary (Twitch segments are 2s). Needs 4s buffered ahead so the seek stays
    // inside the range. Returns { from, to, skipped, how: 'nudge' }, or null. Main scope; never throws.
    function nudgeStuckDecoder(video) {
        try {
            if (!video || video.paused || video.ended || !((video.readyState ?? 4) < 3) || !video.buffered) { return null; }
            const ct = video.currentTime;
            for (let i = 0; i < video.buffered.length; i++) {
                if (video.buffered.start(i) <= ct + 0.25 && video.buffered.end(i) - ct >= 4) {
                    const to = ct + 2;
                    video.currentTime = to;
                    return { from: ct, to, skipped: 2, how: 'nudge' };
                }
            }
        } catch {}
        return null;
    }
    // Log-only: how far the picture on screen is from the playhead, which follows the sound. Each
    // requestVideoFrameCallback reports the presented frame's own timestamp (mediaTime), so the playhead minus
    // it is how far the picture trails the audio. Added after a 2026-12-07 report of audio out of sync,
    // suspected to follow the skipped end-of-break reload (EarlyReleaseSkipReload). Samples up to 12 frames
    // within 1.5s and prints the median. What it cannot see: audio and video misaligned inside the buffer
    // itself, which still play in step by timestamp; an in-step reading while sync is visibly wrong points
    // there. delayMs > 0 runs it that much later. Main scope; never throws.
    let avCheckUnsupportedLogged = false;
    function logAvOffset(label, delayMs) {
        try {
            if (delayMs > 0) { setTimeout(() => logAvOffset(label, 0), delayMs); return; }
            const head = '[AD DEBUG] A/V check (' + label + '): ';
            const v = getPlayerVideoElement();
            if (!v) { console.log(head + 'no player video element'); return; }
            if (typeof v.requestVideoFrameCallback !== 'function') {
                if (!avCheckUnsupportedLogged) {
                    avCheckUnsupportedLogged = true;
                    console.log(head + 'not measured (this browser has no requestVideoFrameCallback)');
                }
                return;
            }
            if (isDocumentHidden()) { console.log(head + 'not measured (page hidden: no frames are presented)'); return; }
            if (v.paused) { console.log(head + 'not measured (paused)'); return; }
            const diffs = [];
            let done = false;
            const finish = () => {
                if (done) { return; }
                done = true;
                try {
                    if (diffs.length < 3) {
                        console.log(head + 'only ' + diffs.length + ' frame(s) presented in 1.5s (picture frozen?), playhead ' + (Number(v.currentTime) || 0).toFixed(1) + 's, readyState ' + v.readyState);
                        return;
                    }
                    diffs.sort((a, b) => a - b);
                    const med = diffs[diffs.length >> 1];
                    const where = Math.abs(med) < 0.05 ? 'picture in step with the sound'
                        : 'picture ' + Math.abs(med).toFixed(2) + 's ' + (med > 0 ? 'behind' : 'ahead of') + ' the sound';
                    console.log(head + where + ' (median of ' + diffs.length + ' frames, spread ' + (diffs[diffs.length - 1] - diffs[0]).toFixed(3) + 's), ' + v.videoHeight + 'p');
                } catch {}
            };
            const onFrame = (now, meta) => {
                if (done) { return; }
                try {
                    if (meta && Number.isFinite(meta.mediaTime)) { diffs.push(v.currentTime - meta.mediaTime); }
                    if (diffs.length >= 12) { finish(); return; }
                    v.requestVideoFrameCallback(onFrame);
                } catch {}
            };
            v.requestVideoFrameCallback(onFrame);
            setTimeout(finish, 1500);
        } catch {}
    }
    // Console: tasAvCheck() runs the same measurement on demand, e.g. while the drift is audible.
    window.tasAvCheck = () => { logAvOffset('on demand'); return 'Measuring: the A/V check line follows within 1.5s'; };
    // A recovery action logs what it tried; this logs, delayMs later, whether it worked: the playhead, decoded
    // frames (only when the page was visible at both ends, as a hidden page decodes no video), readyState and
    // latency. A reload replaces the <video>, so a new element is reported as such rather than diffed.
    function logRecoveryOutcome(label, delayMs) {
        try {
            const readFrames = (el) => { try { return el && typeof el.getVideoPlaybackQuality === 'function' ? Number(el.getVideoPlaybackQuality().totalVideoFrames) : NaN; } catch { return NaN; } };
            const ev = getPlayerVideoElement();
            const t0 = ev ? ev.currentTime : NaN;
            const f0 = isDocumentHidden() ? NaN : readFrames(ev);
            const reloadAt0 = playerBufferState.lastReloadAt;
            setTimeout(() => {
                try {
                    const v = getPlayerVideoElement();
                    if (!v) { console.log('[AD DEBUG] ' + label + ' outcome: no video element'); return; }
                    // A reload can keep the element (iosSoftReload): a playhead diff across it measures the reload.
                    const reloaded = playerBufferState.lastReloadAt !== reloadAt0;
                    const same = v === ev && Number.isFinite(t0) && !reloaded;
                    const frames = (same && Number.isFinite(f0) && !isDocumentHidden()) ? readFrames(v) - f0 : NaN;
                    console.log('[AD DEBUG] ' + label + ' outcome after ' + (delayMs / 1000) + 's: '
                        + (same ? 'playhead advanced ' + (v.currentTime - t0).toFixed(1) + 's' : (v === ev ? 'same element' : 'new element') + ', now ' + v.currentTime.toFixed(1) + 's')
                        + (reloaded ? ', reloaded' : '')
                        + (Number.isFinite(frames) ? ', ' + frames + ' frames' : '')
                        + ', readyState ' + v.readyState + ', paused ' + v.paused + ', ' + (v.videoHeight || '?') + 'p'
                        + (playerBufferState.inAdBreak ? ', still in the ad break' : '')
                        + ', ' + describeLatencyForLog(v) + ', ' + describeBufferedForLog(v));
                } catch {}
            }, delayMs);
        } catch {}
    }
    function describeFfzForLog(video) {
        try {
            if (typeof window === 'undefined' || !window.ffz) {
                return '';
            }
            return ' (FFZ loaded, audio compressor ' + (video ? (video._ffz_compressor ? 'on' : 'off') : 'unknown') + ')';
        } catch {
            return '';
        }
    }
    // Why a reloaded element landed paused, for the 3000ms resume's log line: a replaced element
    // points at whatever swapped it, Twitch's player reporting paused means Twitch chose to, and a
    // muted element that still has no data points at the load rather than at playback.
    function describePausedLanding(video, preReloadVideo) {
        try {
            let twitchState = 'unknown';
            try {
                const twitchPlayer = getPlayerAndState()?.player;
                if (twitchPlayer && typeof twitchPlayer.isPaused === 'function') {
                    twitchState = twitchPlayer.isPaused() ? 'paused' : 'playing';
                }
            } catch {}
            return ' (' + (preReloadVideo ? (video === preReloadVideo ? 'same element' : 'new element') : 'pre-reload element unknown')
                + ', readyState ' + video.readyState
                + ', ' + (video.muted ? 'muted' : 'unmuted')
                + ', Twitch player reports ' + twitchState + ')';
        } catch {
            return '';
        }
    }
    // Ad aria-label on the <video> itself, or a hidden sibling it points at through
    // aria-labelledby — how Twitch labels the side/chat ad players that are not served from the
    // Amazon ad CDN (mirrors TTV-AB 24.0.0 / GosuDRM/TTV-AB#93: "a different video host or a
    // custom label"). English-only, as upstream is: a localized Twitch UI yields a localized
    // label, which simply falls through to the host test.
    // The sibling read only IDENTIFIES the element — nothing above the <video> is ever hidden,
    // so the "exact attribute selectors, no parent walking" rule for hide targets still holds.
    function getIndependentVideoAdLabel(vid) {
        const direct = vid.getAttribute('aria-label');
        const normalized = typeof direct === 'string' ? direct.trim().toLowerCase() : '';
        if (normalized === 'video advertisement' || normalized.startsWith('this advertisement')) {
            return normalized;
        }
        const labelId = vid.getAttribute('aria-labelledby');
        if (!labelId || !vid.parentElement) { return ''; }
        const siblings = vid.parentElement.children;
        for (let i = 0; i < siblings.length; i++) {
            const sib = siblings[i];
            if (sib !== vid && sib.id === labelId && sib.hidden) { return 'labelledby=' + labelId; }
        }
        return '';
    }
    // Hide Twitch's ad break / Turbo promo / stream display ad overlays when we're already blocking ads
    function hideTwitchAdOverlays() {
        if (!cachedPlayerRootDiv || !cachedPlayerRootDiv.isConnected) return;
        // Hide stream display ad (SDA) wrapper
        const sdaElements = document.querySelectorAll('[data-test-selector="sda-wrapper"]');
        for (let i = 0; i < sdaElements.length; i++) {
            if (!sdaElements[i].dataset.tasHidden) {
                sdaElements[i].dataset.tasHidden = '';
                sdaElements[i].style.setProperty('display', 'none', 'important');
                if (!loggedSdaHide) {
                    loggedSdaHide = true;
                    console.log('[AD DEBUG] Hidden Twitch stream display ad');
                }
            }
        }
        // Separate video-ad guard (mirrors GosuDRM/TTV-AB v12.0.1-12.0.8 — issue #249): since
        // July 2026 Twitch renders standalone <video> ad elements beside the player and in chat
        // — a second "player" with a Play-ad button. They are delivered outside the m3u8, so
        // neither segment stripping nor backup-swapping touches them.
        // Matched ONLY on the Amazon ad-CDN host. That is the safety property: the live stream is
        // fed by MediaSource and always carries a blob: URL, so the primary player can never match
        // this test. The player-owned element is skipped as a second, independent guard.
        // Muted + paused as well as hidden — a display:none <video> still plays audio (TTV-AB v12.0.7).
        const primaryVideo = playerForMonitoringBuffering?.player?.getHTMLVideoElement?.();
        const allVideos = document.getElementsByTagName('video');
        for (let i = 0; i < allVideos.length; i++) {
            const vid = allVideos[i];
            // Two independent signals, mirroring TTV-AB's _isIndependentVideoAd (24.0.0, #93):
            //   1. the Amazon ad-CDN host, which cannot false-positive on the live stream, since
            //      MediaSource always gives the primary player a blob: URL;
            //   2. the element's own ad aria-label, for the ad hosts the first test misses. That
            //      signal is weaker, so it is only trusted for a non-blob, non-Twitch-served
            //      source on an element confirmed not to be the player's own.
            let adHost = '';
            let adLabel = '';
            try {
                const liveSrc = vid.currentSrc;
                const attrSrc = vid.getAttribute('src');
                // Fast path for the element this loop sees on every tick: MediaSource hands the
                // primary player a blob: currentSrc and no src attribute, and neither test below
                // can match that. currentSrc is the RESOLVED resource, so a blob: value also means
                // the blob won source selection and any <source> child is moot. Skips the <source>
                // lookup, the URL parse and the label read for the live stream. Not a `continue`:
                // the restore branch below still has to run, or a recycled ad element handed real
                // content would stay hidden forever.
                const isPlayerBlobElement = !!(liveSrc && liveSrc.startsWith('blob:') && !attrSrc);
                // currentSrc, the src attribute AND any <source> children — all three, as upstream.
                // The children are only consulted when the element carries no source of its own,
                // which keeps a DOM query off the per-tick path in every real case.
                const srcs = isPlayerBlobElement ? [] : [liveSrc, attrSrc];
                if (!isPlayerBlobElement && !liveSrc && !attrSrc) {
                    const sourceEls = vid.getElementsByTagName('source');
                    for (let s = 0; s < sourceEls.length; s++) { srcs.push(sourceEls[s].getAttribute('src')); }
                }
                let firstSrc = '';
                let firstHost = '';// host of firstSrc when it is parseable — reused by the label gate
                for (let s = 0; s < srcs.length; s++) {
                    const vidSrc = srcs[s];
                    if (!vidSrc) { continue; }
                    if (vidSrc.startsWith('blob:')) { if (!firstSrc) { firstSrc = vidSrc; } continue; }
                    const host = new URL(vidSrc, document.location.href).hostname.toLowerCase();
                    if (!firstSrc) { firstSrc = vidSrc; firstHost = host; }
                    if (host === 'media-amazon.com' || host.endsWith('.media-amazon.com')) {
                        adHost = host;
                        break;
                    }
                }
                // firstHost is set exactly when firstSrc exists and is not a blob: URL, so it
                // doubles as that gate and saves parsing the same URL a second time.
                if (!adHost && firstHost) {
                    // Twitch-served media is never one of these ads, and a clip or VOD plays from a
                    // Twitch CDN over a plain URL — so refuse the label path for Twitch's own hosts.
                    // Stricter than upstream on purpose: if Twitch ever serves an ad from its own
                    // CDN we show that ad, which is the safe direction to fail in.
                    const twitchOwned = firstHost === 'twitch.tv' || firstHost.endsWith('.twitch.tv')
                        || firstHost.endsWith('.ttvnw.net') || firstHost.endsWith('.twitchcdn.net')
                        || firstHost.endsWith('.jtvnw.net');
                    const label = twitchOwned ? '' : getIndependentVideoAdLabel(vid);
                    // blob: and Twitch hosts are ruled out; now rule out the player's own element.
                    // When the player handle is unavailable (nulled across reloads), keep only an
                    // element we already identified — TTV-AB's suppressedMedia fallback, which is
                    // what stops the ad flashing with sound during a player restart (their 26.0.0).
                    if (label && (primaryVideo ? vid !== primaryVideo : !!vid.dataset.tasAdHidden)) {
                        adLabel = label;
                    }
                }
            } catch {}
            const isAdVideo = !!(adHost || adLabel);
            if (isAdVideo && vid !== primaryVideo) {
                // Re-assert every tick rather than marking once: a React re-render can drop the
                // inline style while keeping the element, and a one-shot marker would never re-hide it.
                vid.style.setProperty('display', 'none', 'important');
                try { vid.muted = true; if (!vid.paused) vid.pause(); } catch {}
                if (!vid.dataset.tasAdHidden) {
                    // '1', not '': dataset returns the empty string as-is, which is falsy —
                    // the once-only log, the restore branch and getPlayerVideoElement() would all misread it.
                    vid.dataset.tasAdHidden = '1';
                    console.log('[AD DEBUG] Hidden separate Twitch video ad (' + (adHost || 'aria-label: ' + adLabel) + ') — issue #249');
                }
            } else if (vid.dataset.tasAdHidden && !isAdVideo) {
                // Twitch RECYCLES <video> nodes: an element that held an ad can later be handed real
                // content. Without this it would stay display:none + muted forever — invisible content.
                // Deliberately not gated on the primary check, so an element promoted to primary is
                // still restored. Mirrors TTV-AB v12.0.2 ("safely restores videos that Twitch reuses").
                delete vid.dataset.tasAdHidden;
                vid.style.removeProperty('display');
                try { vid.muted = false; } catch {}
                console.log('[AD DEBUG] Restored recycled <video> — source is no longer an ad (#249)');
            }
        }
    }
    function updateAdblockBanner(data) {
        if (!cachedPlayerRootDiv || !cachedPlayerRootDiv.isConnected) {
            cachedPlayerRootDiv = document.querySelector('.video-player');
        }
        const playerRootDiv = cachedPlayerRootDiv;
        if (playerRootDiv != null) {
            let adBlockDiv = null;
            adBlockDiv = playerRootDiv.querySelector('.tas-adblock-overlay');
            if (adBlockDiv == null) {
                adBlockDiv = document.createElement('div');
                adBlockDiv.className = 'tas-adblock-overlay';
                adBlockDiv.innerHTML = '<div class="player-adblock-notice" style="color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px;"><p></p></div>';
                adBlockDiv.style.display = 'none';
                adBlockDiv.P = adBlockDiv.querySelector('p');
                playerRootDiv.appendChild(adBlockDiv);
            }
            if (adBlockDiv != null) {
                isActivelyStrippingAds = data.isStrippingAdSegments;
                const bannerText = 'Blocking' + (data.isMidroll ? ' midroll' : '') + ' ads' + (data.isStrippingAdSegments ? ' (stripping)' : '') + (data.activeBackupPlayerType ? ' (' + data.activeBackupPlayerType + ')' : '');
                if (adBlockDiv.P.textContent !== bannerText) { adBlockDiv.P.textContent = bannerText; }
                adBlockDiv.style.display = data.hasAds && playerBufferState.isLive ? 'block' : 'none';
                if (data.hasAds && !playerBufferState.isLive && !playerBufferState.loggedBannerNotLive) {
                    playerBufferState.loggedBannerNotLive = true;
                    console.log('[AD DEBUG] Ad-break banner hidden — the player reports content type ' + playerBufferState.contentType + ', not live');
                } else if (!data.hasAds) {
                    playerBufferState.loggedBannerNotLive = false;
                }
            }
            if (data.hasAds) {
                hideTwitchAdOverlays();
            }
        }
    }
    // Traverse React's fiber tree to find Twitch's player and player state instances
    function getPlayerAndState() {
        function findReactNode(root, constraint) {
            if (root.stateNode && constraint(root.stateNode)) {
                return root.stateNode;
            }
            let node = root.child;
            while (node) {
                const result = findReactNode(node, constraint);
                if (result) {
                    return result;
                }
                node = node.sibling;
            }
            return null;
        }
        function findReactRootNode() {
            let reactRootNode = null;
            if (!cachedRootNode) {
                cachedRootNode = document.querySelector('#root');
            }
            const rootNode = cachedRootNode;
            if (rootNode && rootNode._reactRootContainer && rootNode._reactRootContainer._internalRoot && rootNode._reactRootContainer._internalRoot.current) {
                reactRootNode = rootNode._reactRootContainer._internalRoot.current;
            }
            if (reactRootNode == null && rootNode != null) {
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            return null;
        }
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        watchPlayerErrors(player);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        // Grace period before logging "not found" warnings. The buffer monitor can tick
        // before React has finished mounting the player, leading to a false-positive
        // log that fires once on every page load. Only log if the null state persists
        // for 10+ seconds — by then React is definitely mounted and a persistent null
        // indicates real API drift (Twitch renamed setPlayerActive/setSrc/etc).
        // Only where the page has a player: the directory, Following and settings pages have none, so not finding one
        // there is not API drift. Without this, opening Twitch on one of them printed both warnings after 10s and used
        // up their once-per-page flags, so a real rename on a later channel page went unreported (#266's log).
        // .video-player is the container the banner and getPlayerVideoElement already locate the player by.
        const playerExpected = (!player || !playerState) && !!document.querySelector('.video-player');
        if (!player && playerExpected) {
            if (!getPlayerAndState.firstPlayerNullAt) getPlayerAndState.firstPlayerNullAt = Date.now();
            if (!getPlayerAndState.loggedNoPlayer && (Date.now() - getPlayerAndState.firstPlayerNullAt) > 10000) {
                getPlayerAndState.loggedNoPlayer = true;
                console.log('[AD DEBUG] Player not found for 10s+ — Twitch may have renamed setPlayerActive/mediaPlayerInstance');
            }
        } else {
            getPlayerAndState.firstPlayerNullAt = 0;// reset on successful find
        }
        if (!playerState && playerExpected) {
            if (!getPlayerAndState.firstStateNullAt) getPlayerAndState.firstStateNullAt = Date.now();
            if (!getPlayerAndState.loggedNoState && (Date.now() - getPlayerAndState.firstStateNullAt) > 10000) {
                getPlayerAndState.loggedNoState = true;
                console.log('[AD DEBUG] Player state not found for 10s+ — Twitch may have renamed setSrc/setInitialPlaybackSettings');
            }
        } else {
            getPlayerAndState.firstStateNullAt = 0;// reset on successful find
        }
        return  {
            player: player,
            state: playerState
        };
    }
    // Apple touch-device detection. iPadOS 13+ reports navigator.platform 'MacIntel' with a desktop
    // Safari UA — distinguished from a real Mac only by touch support (real Macs report maxTouchPoints 0).
    // iPhone/iPod/older iPadOS report platform directly.
    const isAppleTouchDevice = (function() {
        try {
            const p = navigator.platform || '';
            if (/^(iPhone|iPad|iPod)/.test(p)) return true;
            return p === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
        } catch { return false; }
    })();
    // On Apple touch devices a hard reload re-instantiates the media element (setSrc isNewMediaPlayerInstance),
    // which iOS/iPadOS treats as not user-gesture-"blessed" → play() is rejected → black frame + native play
    // icon the user must tap (issue: iPad ad black-screen). Downgrade hard reloads to soft so the existing
    // blessed element is reused and resumes without a tap. Opt-out: twitchAdSolutions_iosSoftReload=false.
    const iosSoftReload = isAppleTouchDevice && (function() {
        try { return localStorage.getItem('twitchAdSolutions_iosSoftReload') !== 'false'; } catch { return true; }
    })();
    // Pause/play or fully reload the Twitch player, preserving quality/volume settings
    function doTwitchPlayerTask(isPausePlay, isReload, reloadKind, forceReload) {
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            return;
        }
        const player = playerAndState.player;
        const playerState = playerAndState.state;
        if (!player) {
            console.log('Could not find player');
            return;
        }
        if (!playerState) {
            console.log('Could not find player state');
            return;
        }
        const wasPaused = player.isPaused() || player.core?.paused;
        // iOS/iPadOS anti-churn (restores the pixeltris-era "bail if paused" reload guard, scoped to
        // Apple touch): a reload re-instantiates the media element, which needs a user gesture to resume
        // on iOS — re-firing it while the player is already paused just re-creates the black-screen +
        // play-icon under the user's finger ("unable to hit play"). Leave the paused element standing so
        // a single tap resumes it. Opt-out with the rest of the iOS reload workaround: twitchAdSolutions_iosSoftReload=false.
        if (isReload && iosSoftReload && wasPaused) {
            console.log('[AD DEBUG] iOS/iPadOS: skipping reload — player already paused (anti-churn; tap to resume)');
            return;
        }
        // Only block pause/play toggle if already paused — still allow reloads
        if (isPausePlay && wasPaused) {
            // User deliberately paused — respect their intent, don't auto-resume
            if (playerBufferState.userPauseIntent) {
                if (!playerBufferState.loggedPauseIntent) {
                    playerBufferState.loggedPauseIntent = true;
                    console.log('[AD DEBUG] Respecting user pause intent — skipping auto-resume');
                }
                return;
            }
            // If WE recently called pause/play and player is still paused, retry play (stuck from autoplay policy or ad-state interference)
            if (playerBufferState.weJustPaused && (Date.now() - playerBufferState.weJustPaused) < 10000) {
                try { playPlayer(player, 'resume retry'); } catch {}
            }
            return;
        }
        if (!wasPaused) {
            playerBufferState.weJustPaused = 0;
        }
        playerBufferState.lastFixTime = Date.now();
        playerBufferState.numSame = 0;
        if (isPausePlay) {
            player.pause();
            playPlayer(player, 'pause/play fix');
            playerBufferState.weJustPaused = Date.now();
            return;
        }
        // forceReload: the caller has seen the video decoder frozen while the audio plays on. That player reads
        // as healthy below (readyState >= 3, playing, near live), and skipping its reload would leave it frozen.
        if (isReload && !forceReload) {
            // Skip reload if the player is already healthy — avoids disrupting smooth playback.
            // But if we're way behind live edge (e.g. after a long ad break), proceed with reload to reset latency.
            const video = player.getHTMLVideoElement?.();
            if (video && video.readyState >= 3 && !video.paused && !video.ended) {
                let latencySec = 0;
                let latencyKnown = false;
                try {
                    if (video.seekable && video.seekable.length > 0) {
                        const seekableEnd = video.seekable.end(video.seekable.length - 1);
                        if (Number.isFinite(seekableEnd)) {
                            const calc = Math.max(0, seekableEnd - video.currentTime);
                            // Sanity cap: values >1h indicate garbage from the Media Source API
                            // (seen right after a reload while the seekable range is in a transient state).
                            if (calc < 3600) {
                                latencySec = calc;
                                latencyKnown = true;
                            }
                        }
                    }
                } catch (e) {}
                if (!latencyKnown) {
                    console.log('[AD DEBUG] Latency unknown (seekable unavailable) — proceeding with reload');
                } else if (latencySec > 7) {
                    console.log('[AD DEBUG] Player playing but ' + latencySec.toFixed(1) + 's behind live — proceeding with reload to reset latency');
                } else {
                    console.log('[AD DEBUG] Skipping reload — player healthy (readyState=' + video.readyState + ', playing, latency=' + latencySec.toFixed(1) + 's)');
                    postTwitchWorkerMessage('ReloadSkipped');
                    return;
                }
            }
        }
        if (isReload) {
            // Snapshot player preference LS keys before reload; restored in setTimeout below.
            // Mirrors TTV-AB's _PLAYER_PREFERENCE_KEYS coverage.
            const PRESERVED_LS_KEYS = ['video-quality', 'video-muted', 'volume', 'lowLatencyModeEnabled', 'persistenceEnabled'];
            const lsSnapshot = {};
            try {
                for (const k of PRESERVED_LS_KEYS) {
                    lsSnapshot[k] = localStorage.getItem(k);
                }
                if (localStorageHookFailed && player?.core?.state) {
                    localStorage.setItem('video-muted', JSON.stringify({default:player.core.state.muted}));
                    localStorage.setItem('volume', player.core.state.volume);
                }
                if (player?.core?.state?.quality?.group && isFixedQualityPreference(lsSnapshot['video-quality'])) {
                    localStorage.setItem('video-quality', JSON.stringify({default:player.core.state.quality.group}));
                }
            } catch {}
            playerBufferState.lastReloadAt = Date.now();
            playerBufferState.adStallStartAt = 0;// clear stale stall timer so post-reload readyState=0 isn't attributed to pre-reload stall
            playerBufferState.userPauseIntent = false;
            playerBufferState.loggedPauseIntent = false;
            // playerForMonitoringBuffering re-acquired fresh every tick — no manual invalidation needed
            // Hard reload for 'early' (mid-break escape — fresh session gets new ad-decision bucket).
            // Soft reload for any other kind (the HEVC/AV1 swap and its end-of-break restore post none).
            // Apple touch devices: force soft — a new media instance needs a user tap to resume (black-screen + play icon).
            const hardReload = reloadKind === 'early' && !iosSoftReload;
            // Decoupled from hardReload on purpose. The iOS downgrade below exists to keep the
            // media element user-gesture-blessed, which only requires skipping the new media
            // instance — not the token refresh. An 'early' reload after an autoplay commit
            // depends on refreshAccessToken to leave the autoplay-scoped 360p variant ladder;
            // without it an iOS user stays pinned at 360p, since 'early' is always downgraded
            // here and a soft reload refreshes no token, so nothing refreshes it again.
            const refreshToken = reloadKind === 'early';
            if (reloadKind === 'early' && iosSoftReload) {
                console.log('[AD DEBUG] iOS/iPadOS: downgrading hard reload to soft — keeps media element user-gesture-blessed (avoids black-screen + play-icon stall); access-token refresh is retained, so Source quality can still be restored. Opt-out: twitchAdSolutions_iosSoftReload=false');
            }
            // The element being reloaded, for the FFZ note below, the compressor watch before setSrc and
            // the 3000ms resume's new-or-same-element report.
            let preReloadVideo = null;
            try { preReloadVideo = getPlayerVideoElement(); } catch {}
            console.log('[AD DEBUG] Reloading Twitch player' + (hardReload ? ' (hard)' : ' (soft)') + describeFfzForLog(preReloadVideo));
            // Pre-mute through hard reload to hide MSE-teardown audio click. Multi-event
            // restore (canplay/playing/loadeddata, first-fired wins) with 4000ms safety
            // setTimeout. Skipped if user already muted. 5500ms backstop force-unmute
            // catches Twitch LS-restore re-mute at ~3000ms (preserves user-pause-intent).
            // Issue #200 / PR #201 / PR #206.
            // Gate is hardReload || refreshToken. The restore + 5500ms backstop half of this
            // block is what the weJustPaused arming further down protects, and on Apple touch
            // devices (iosSoftReload) hardReload is false while the token refresh still swaps
            // the source — Twitch's ~3000ms LS-restore can re-mute there with nothing to undo
            // it. The pre-mute itself stays hard-reload-only: with no MediaSource teardown
            // there is no click to hide, so muting would be a pure regression on those devices.
            if (hardReload || refreshToken) {
                try {
                    const v = getPlayerVideoElement();
                    const wasInitiallyUnmuted = v && !v.muted;
                    // Issue #200 fix v636: session-scoped vaftEverUnmuted (was timestamp-decay
                    // in v635, which was too tight for AFK users — Tgod1991's 2026-05-12 log
                    // showed already-muted-respect after the 10min window expired). Once vaft
                    // has unmuted at any earlier point this session, future hard reloads
                    // recover from Twitch's silent re-mute regardless of elapsed time. Users
                    // muted from session start (vaftEverUnmuted=false) are respected. Opt-out
                    // via localStorage twitchAdSolutions_recoverFromSilentMute=false.
                    const shouldRecover = playerBufferState.vaftEverUnmuted && RecoverFromSilentMute;
                    const shouldSetup = v && (wasInitiallyUnmuted || shouldRecover);
                    console.log('[AD DEBUG] Pre-mute entry — v=' + (v ? 'present' : 'null') + ', v.muted=' + (v ? v.muted : 'n/a') + ', branch=' + (v && !v.muted ? (hardReload ? 'pre-mute' : 'no-premute-restore-only') : (v && v.muted ? (shouldRecover ? 'already-muted-recover' : 'already-muted-respect') : 'no-video-skip')) + ', vaftEverUnmuted=' + !!playerBufferState.vaftEverUnmuted + ', RecoverFromSilentMute=' + RecoverFromSilentMute + ', reload=' + (hardReload ? 'hard (pre-mutes)' : 'soft+token-refresh (restore/backstop only)'));
                    if (shouldSetup) {
                        // Only a hard reload pre-mutes; on the token-refresh-only path we set up
                        // the restore + backstop without muting anything first.
                        const didPremute = wasInitiallyUnmuted && hardReload;
                        if (didPremute) {
                            v.muted = true;
                        }
                        // restore() only has something to undo if we pre-muted, or if the element
                        // arrived muted (issue #200 silent-re-mute recovery). On the token-refresh
                        // path with audio on at entry there is nothing to restore, so an eager
                        // unmute could only override a mute the user set inside the reload window.
                        // Twitch's own ~3000ms re-mute is still caught by the 5500ms backstop.
                        const restoreUnmutes = didPremute || !wasInitiallyUnmuted;
                        let done = false;
                        const restore = (sourceEvent) => {
                            if (done) return;
                            done = true;
                            document.removeEventListener('canplay', listener, true);
                            document.removeEventListener('playing', listener, true);
                            document.removeEventListener('loadeddata', listener, true);
                            try {
                                const cur = getPlayerVideoElement();
                                const trigger = sourceEvent && sourceEvent.type ? sourceEvent.type : 'safety-timeout(4000ms)';
                                const targetMatch = (sourceEvent && sourceEvent.target && sourceEvent.target.tagName === 'VIDEO') ? (cur === sourceEvent.target ? 'same' : 'different') : 'n/a';
                                console.log('[AD DEBUG] Restore — trigger=' + trigger + ', cur=' + (cur ? 'present' : 'null') + ', cur.muted-before=' + (cur ? cur.muted : 'n/a') + ', target-match=' + targetMatch + ', initial-mute=' + (wasInitiallyUnmuted ? 'unmuted' : 'already-muted'));
                                if (cur && restoreUnmutes) {
                                    cur.muted = false;
                                    playerBufferState.vaftEverUnmuted = true;
                                }
                                // Undo OUR pre-mute if it landed on a different element than `cur`.
                                // `cur` is whichever <video> is first in the DOM — not necessarily the one
                                // we muted, now that Twitch renders extra <video> elements for side/chat
                                // ads (#249), and Firefox's PiP is browser-native so the
                                // document.pictureInPictureElement reload guard never fires there (#248).
                                // Gated on didPremute so it only ever clears a mute we set —
                                // it can never unmute an ad video. No-op on a normal hard reload, where
                                // the old element is disconnected.
                                if (v && v !== cur && v.isConnected && v.muted && didPremute) {
                                    v.muted = false;
                                    console.log('[AD DEBUG] Restore — cleared leaked pre-mute on the original element (cur resolved to a different <video>) — issue #248');
                                }
                            } catch {}
                        };
                        const listener = (e) => {
                            if (e.target && e.target.tagName === 'VIDEO') restore(e);
                        };
                        document.addEventListener('canplay', listener, true);
                        document.addEventListener('playing', listener, true);
                        document.addEventListener('loadeddata', listener, true);
                        setTimeout(() => restore(null), 4000);
                        setTimeout(() => {
                            try {
                                const cur = getPlayerVideoElement();
                                console.log('[AD DEBUG] Backstop @5500ms — cur=' + (cur ? 'present' : 'null') + ', cur.muted=' + (cur ? cur.muted : 'n/a') + ', userPauseIntent=' + !!playerBufferState.userPauseIntent + ', restore-fired=' + done + ', initial-mute=' + (wasInitiallyUnmuted ? 'unmuted' : 'already-muted'));
                                if (cur && cur.muted) {
                                    if (playerBufferState.userPauseIntent) {
                                        console.log('[AD DEBUG] Hard reload backstop SKIPPED — element muted at 5500ms but userPauseIntent set (likely false-positive pause event during MSE teardown — issue #200 follow-up)');
                                    } else {
                                        cur.muted = false;
                                        playerBufferState.vaftEverUnmuted = true;
                                        console.log('[AD DEBUG] Hard reload backstop unmute fired — element was still muted at 5500ms (initial: ' + (didPremute ? 'unmuted, we pre-muted' : wasInitiallyUnmuted ? 'unmuted, not pre-muted — token-refresh soft reload' : 'already-muted on entry — recovering from silent Twitch re-mute') + ')');
                                    }
                                }
                                // Same leaked-pre-mute catch as in restore(), at the backstop — see #248.
                                if (v && v !== cur && v.isConnected && v.muted && didPremute
                                    && !playerBufferState.userPauseIntent) {
                                    v.muted = false;
                                    console.log('[AD DEBUG] Backstop — cleared leaked pre-mute on the original element (cur resolved to a different <video>) — issue #248');
                                }
                            } catch {}
                        }, 5500);
                    }
                } catch {}
            }
            // Filter MSE-teardown pause events from tripping userPauseIntent during
            // the reload window — v637 follow-up to v636 (issue #200).
            // refreshToken as well as hardReload: a token refresh swaps the source even when
            // the media instance is reused (the iOS downgrade), so Twitch can still dispatch
            // the teardown pause. Unarmed, that reads as userPauseIntent, which suppresses the
            // 5500ms unmute backstop — armed on this path too, see the gate above — and lets a
            // phantom pause stand in for a real one.
            if (hardReload || refreshToken) {
                playerBufferState.weJustPaused = Date.now();
            }
            // Before setSrc: FFZ swaps the element inside it. See armFfzCompressorResume.
            // Guarded: nothing here may stop the reload itself.
            try { armFfzCompressorResume(preReloadVideo); } catch {}
            playerState.setSrc({ isNewMediaPlayerInstance: hardReload, refreshAccessToken: refreshToken });
            postTwitchWorkerMessage('TriggeredPlayerReload');
            // Resume playback with retry — only if user hadn't manually paused
            if (!wasPaused) {
                playPlayer(player, 'reload');
                // Retry resume if play() didn't take effect
                setTimeout(() => {
                    try {
                        if (player.isPaused() && !player.core?.paused) {
                            playPlayer(player, 'post-reload resume retry');
                        }
                    } catch {}
                }, 1500);
            }
            // Always restore muted/volume state after reload — Chrome autoplay policy can force muted.
            // Block must always run: if Twitch hasn't written LS values yet (fresh session, private mode,
            // cleared cache), the video still needs unmute after Chrome's autoplay mute on reload.
            {
                setTimeout(() => {
                    try {
                        for (const [k, v] of Object.entries(lsSnapshot)) {
                            if (v !== null) {
                                localStorage.setItem(k, v);
                            }
                        }
                        // getPlayerVideoElement(), not videos[0]: the last two sites in the
                        // script that still resolved by DOM order, so an ad element first in the
                        // DOM could have taken this unmute and this drift seek (#249/#245).
                        const postReloadVideo = getPlayerVideoElement();
                        // Respect user's mute intent: only force-unmute if LS didn't say mute.
                        // Twitch writes video-muted as '{"default":true}' when user muted via UI;
                        // Chrome autoplay policy can mute even if user didn't (no LS signal).
                        const userIntendedMute = lsSnapshot['video-muted']?.includes('"default":true');
                        if (postReloadVideo && postReloadVideo.muted && !userIntendedMute) {
                            postReloadVideo.muted = false;
                        }
                        // Resume if the element landed paused. FFZ's audio compressor replaces
                        // the <video> on every player.load() without carrying playback intent
                        // (FrankerFaceZ/FrankerFaceZ#1855, opened against FFZ and never merged),
                        // so the element our own reload creates can land paused and sit there
                        // until the user clicks play. The play() immediately after setSrc cannot
                        // cover that: it runs before the replacement element exists. This check
                        // re-resolves from the DOM, so it finds whatever element is actually
                        // mounted now, FFZ's or Twitch's.
                        // Nothing else recovers this. The monitor's stall branch requires
                        // !player.isPaused(), so a paused player drops out of it entirely rather
                        // than being caught late, and the loading-circle check only runs while
                        // actively stripping. Not FFZ-specific: any cause of a paused element
                        // after our reload is picked up.
                        // userPauseIntent is the correct guard here, as the sibling unmute above
                        // uses it: weJustPaused is armed across the reload, so the MSE-teardown
                        // pause Twitch dispatches during setSrc does not read as the user's.
                        if (postReloadVideo && postReloadVideo.paused && !postReloadVideo.ended
                            && !playerBufferState.userPauseIntent) {
                            console.log('[AD DEBUG] Post-reload resume — element landed paused after reload' + describePausedLanding(postReloadVideo, preReloadVideo));
                            playPlayer(postReloadVideo, 'post-reload resume');
                        }
                        // Correct live drift after reload.
                        // For hard reload with large drift (>5s), hard-seek to live edge to flush
                        // any A/V timestamp desync from strip+BLANK_MP4+recovery activity. Drift
                        // correction at 1.1x would take minutes to catch up 30-60s of drift.
                        // For soft reload or small drift, use existing gradual catch-up.
                        if (postReloadVideo && postReloadVideo.buffered.length > 0 && postReloadVideo.readyState >= 3) {
                            const liveEdge = postReloadVideo.buffered.end(postReloadVideo.buffered.length - 1);
                            const drift = liveEdge - postReloadVideo.currentTime;
                            if (hardReload && drift > 5 && Number.isFinite(liveEdge) && liveEdge < 3600) {
                                console.log('[AD DEBUG] Post-hard-reload seek to live — ' + drift.toFixed(1) + 's behind, jumping to live edge to flush A/V drift');
                                postReloadVideo.currentTime = liveEdge;
                            } else if (drift > 2) {
                                console.log('[AD DEBUG] Post-reload live drift correction: ' + drift.toFixed(1) + 's behind');
                                startDriftCorrection(postReloadVideo);
                            }
                        }
                    } catch {}
                }, 3000);
            }
            return;
        }
    }
    window.reloadTwitchPlayer = () => {
        doTwitchPlayerTask(false, true);
    };
    function postTwitchWorkerMessage(key, value) {
        twitchWorkers.forEach((worker) => {
            worker.postMessage({key: key, value: value});
        });
    }
    async function handleWorkerFetchRequest(fetchRequest) {
        // 5s AbortController timeout — bounds worst-case wait when Twitch GQL hangs.
        const controller = new AbortController();
        const timeoutMs = 5000;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await window.realFetch(fetchRequest.url, {
                ...fetchRequest.options,
                signal: controller.signal
            });
            const responseBody = await response.text();
            // clearTimeout AFTER the body read (mirrors TTV-AB v9.6.1): the abort must also
            // cover a response that hangs mid-body, not just slow headers. On abort, text()
            // rejects with AbortError and the catch below clears the timer (no-op if fired).
            clearTimeout(timeoutId);
            const responseObject = {
                id: fetchRequest.id,
                status: response.status,
                statusText: response.statusText,
                ok: response.ok,
                redirected: response.redirected,
                type: response.type,
                url: response.url,
                headers: Object.fromEntries(response.headers.entries()),
                body: responseBody
            };
            return responseObject;
        } catch (error) {
            clearTimeout(timeoutId);
            return {
                id: fetchRequest.id,
                error: error.name === 'AbortError' ? 'GQL fetch timeout (' + (timeoutMs / 1000) + 's)' : error.message
            };
        }
    }
    // Hook fetch() in the window scope to capture auth headers and modify player type requests
    function hookFetch() {
        console.log('[AD DEBUG] Window fetch hook installed');
        let hasLoggedHeaders = false;
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        // Cheap necessary-condition pre-filter, so the exact check below does not pay for a
        // new URL() parse on every main-thread fetch on the page. Any URL whose origin is
        // https://gql.twitch.tv must contain that host substring, so this cannot cause a false
        // negative — but it MUST be case-insensitive: new URL() lowercases the host, so
        // 'https://GQL.TWITCH.TV/gql' has the matching origin while the raw string does not
        // contain the lowercase literal. A plain .includes() here silently stops capturing.
        const gqlHostHint = /gql\.twitch\.tv/i;
        window.fetch = maskAsNative(function(url, init) {
            // Normalise every form fetch() accepts. Gating on `typeof url === 'string'` skipped
            // fetch(new Request(...)) and fetch(new URL(...)) outright — no header capture, no
            // playerType spoof, no CSAI tally — and Twitch may use either at any time.
            const requestUrl = typeof url === 'string' ? url
                : url instanceof URL ? url.href
                : (typeof Request !== 'undefined' && url instanceof Request) ? url.url
                : '';
            let gqlUrl;
            if (requestUrl && gqlHostHint.test(requestUrl)) {
                try { gqlUrl = new URL(requestUrl, location.href); } catch {}
            }
            if (requestUrl) {
                // Exact origin + path, not url.includes('gql'). That matched any URL carrying
                // those three letters — /assets/gql-polyfill.js, ?ref=gql, another service's
                // GraphQL endpoint — and on a match we capture Authorization / Client-Integrity
                // and rewrite the body. A third-party request could therefore poison the
                // credentials handed to the worker, whose token fetches would then fail and
                // surface as "no backup found", nowhere near the cause. An embedded-credential
                // URL (user:pass@) is rejected too: whatever that is, it is not Twitch's own
                // request. Ported from xBandaku/TwitchAdSolutions.
                if (gqlUrl && gqlUrl.origin === 'https://gql.twitch.tv' && gqlUrl.pathname === '/gql'
                    && !gqlUrl.username && !gqlUrl.password) {
                    // Read through the Headers API rather than indexing init.headers as a plain
                    // object. init.headers may be a Headers instance, or the headers may live on
                    // a Request, and ['X-Device-Id'] silently reads undefined there — we would
                    // capture nothing and every backup token fetch would fail. It also tolerates
                    // a missing init: `fetch(urlContaining_gql)` with no second argument used to
                    // throw a TypeError out of this hook and kill the caller's own request.
                    // Each header is read once into a local: Headers.get() normalises the name
                    // per call, unlike the plain-object indexing this replaced, where repeated
                    // access was free. Three reads per header was a mechanical-substitution
                    // artefact, not a deliberate choice.
                    let gqlHeaders;
                    try {
                        gqlHeaders = new Headers(init?.headers
                            ?? ((typeof Request !== 'undefined' && url instanceof Request) ? url.headers : undefined));
                    } catch { gqlHeaders = new Headers(); }
                    let deviceId = gqlHeaders.get('X-Device-Id');
                    if (typeof deviceId !== 'string') {
                        deviceId = gqlHeaders.get('Device-ID');
                    }
                    if (typeof deviceId === 'string' && GQLDeviceID != deviceId) {
                        GQLDeviceID = deviceId;
                        postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                    }
                    const clientVersionHeader = gqlHeaders.get('Client-Version');
                    if (typeof clientVersionHeader === 'string' && clientVersionHeader !== ClientVersion) {
                        postTwitchWorkerMessage('UpdateClientVersion', ClientVersion = clientVersionHeader);
                    }
                    const clientSessionHeader = gqlHeaders.get('Client-Session-Id');
                    if (typeof clientSessionHeader === 'string' && clientSessionHeader !== ClientSession) {
                        postTwitchWorkerMessage('UpdateClientSession', ClientSession = clientSessionHeader);
                    }
                    const clientIntegrityValue = gqlHeaders.get('Client-Integrity');
                    if (typeof clientIntegrityValue === 'string' && clientIntegrityValue !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = clientIntegrityValue);
                    }
                    const authorizationValue = gqlHeaders.get('Authorization');
                    if (typeof authorizationValue === 'string' && authorizationValue !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = authorizationValue);
                    }
                    if (!hasLoggedHeaders && GQLDeviceID && AuthorizationHeader) {
                        hasLoggedHeaders = true;
                        console.log('[AD DEBUG] GQL headers captured — DeviceId: ' + (GQLDeviceID ? 'yes' : 'no') + ', Auth: ' + (AuthorizationHeader ? 'yes' : 'no') + ', Integrity: ' + (ClientIntegrityHeader ? 'yes' : 'no'));
                    }
                    // Get rid of mini player above chat - TODO: Reject this locally instead of having server reject it
                    if (init && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken') && init.body.includes('picture-by-picture')) {
                        init.body = '';
                    }
                    // A Request's body does not live on init, and a Request's body cannot be
                    // mutated in place — so a PlaybackAccessToken sent as fetch(new Request(...))
                    // has its headers captured but its playerType left alone. Rebuilding the
                    // Request to rewrite it would risk the body / duplex / stream semantics for a
                    // form Twitch does not currently use, so this is documented, not handled.
                    if (ForceAccessTokenPlayerType && init && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken')) {
                        let replacedPlayerType = '';
                        // A body that names PlaybackAccessToken but is not JSON used to throw out of this
                        // hook and fail Twitch's own request. Fall through instead, as strip does: a null
                        // body rewrites nothing, and the request goes out unchanged. Not an early return,
                        // so the CSAI counter and anything else below still run.
                        let newBody = null;
                        try { newBody = JSON.parse(init.body); } catch {}
                        if (Array.isArray(newBody)) {
                            for (let i = 0; i < newBody.length; i++) {
                                if (newBody[i]?.variables?.playerType && newBody[i]?.variables?.playerType !== ForceAccessTokenPlayerType) {
                                    replacedPlayerType = newBody[i].variables.playerType;
                                    newBody[i].variables.playerType = ForceAccessTokenPlayerType;
                                }
                            }
                        } else {
                            if (newBody?.variables?.playerType && newBody?.variables?.playerType !== ForceAccessTokenPlayerType) {
                                replacedPlayerType = newBody.variables.playerType;
                                newBody.variables.playerType = ForceAccessTokenPlayerType;
                            }
                        }
                        if (replacedPlayerType) {
                            console.log(`[AD DEBUG] Replaced '${replacedPlayerType}' player type with '${ForceAccessTokenPlayerType}' player type`);
                            init.body = JSON.stringify(newBody);
                        }
                    }
                }
                const csaiUrl = csaiAdRequestUrl(requestUrl);
                if (csaiUrl) {
                    const csaiType = csaiAdType(csaiUrl);
                    countCsaiRequest(csaiType, 'fetch');
                }
            }
            // After the CSAI counter above on purpose: a replay page should still report its
            // CSAI tally, not just the block count.
            if (shouldBlockVodAdRequest(requestUrl, 'fetch')) {
                return Promise.reject(new TypeError('Failed to fetch'));
            }
            const adServerTarget = describeOtherAdServerRequest(url);
            if (adServerTarget) {
                const pending = realFetch.apply(this, arguments);
                pending.then((r) => {
                    let ct = '';
                    try { ct = r.headers.get('content-type') || ''; } catch {}
                    logOtherAdServerAnswer(adServerTarget, 'fetch', r.status, ct);
                }, () => logOtherAdServerAnswer(adServerTarget, 'fetch', 0, ''));
                return pending;
            }
            return realFetch.apply(this, arguments);
        }, 'fetch');
    }
    // Real document visibility, independent of document.hidden. FFZ redefines that getter on the
    // document instance (issue #245), and when it lies every visibility-gated path in this script
    // silently takes the wrong branch: the tab-focus handler resumed user-paused videos, the
    // hidden-tab poll backoff never engaged, and in the testing scripts the whole background-resume
    // guard (#255) became unreachable. One reader for all of them, so that cannot drift apart.
    // The native getter is read from Document.prototype, which an instance-level override cannot
    // shadow, whatever load order we got. document.__lookupGetter__('hidden') is deliberately NOT
    // the primary: it walks from the instance upwards, so it returns the override itself unless it
    // was captured before that override was installed — against a third-party extension, a coin
    // flip. The reporter's own fix on the FFZ side (FrankerFaceZ/FrankerFaceZ#1855) was never
    // applied, so the robustness has to be ours.
    // Main scope only — never reference this from a function serialized into the worker blob.
    // Browser name and major version for the start-up line, so a pasted log says which browser it came from: the issue
    // form asks, but logs posted elsewhere arrive without it. Never the full user-agent string, since these logs are
    // posted publicly. Takes its inputs so the test can drive it. Main scope; never throws.
    function describeBrowserForLog(ua, brave, gm) {
        try {
            const s = String(ua || '');
            const pick = (re, name) => { const m = s.match(re); return m ? name + ' ' + m[1] : ''; };
            let b = pick(/Edg(?:A|iOS)?\/(\d+)/, 'Edge') || pick(/OPR\/(\d+)/, 'Opera') || pick(/(?:Firefox|FxiOS)\/(\d+)/, 'Firefox')
                || pick(/(?:Chrome|CriOS)\/(\d+)/, brave ? 'Brave' : 'Chrome') || pick(/Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//, 'Safari') || 'unknown browser';
            if (/Android/.test(s)) { b += ' (Android)'; } else if (/iPhone|iPad/.test(s)) { b += ' (iOS)'; }
            const handler = gm && typeof gm.scriptHandler === 'string' ? ', ' + gm.scriptHandler + (typeof gm.version === 'string' ? ' ' + gm.version : '') : '';
            return b + handler;
        } catch {
            return 'unknown browser';
        }
    }
    // Whether the saved video-quality preference names a fixed quality, the case where the reload pins the playing
    // rendition so it survives the reload. Under Auto Twitch saves {"default":"auto"}, and overwriting that with the
    // rendition Auto had picked left the reloaded player pinned there for the rest of the session (#342). A missing
    // or unreadable value is not fixed either. TTV-AB keeps Auto the same way. Main scope; never throws.
    function isFixedQualityPreference(raw) {
        try {
            if (typeof raw !== 'string' || !raw) { return false; }
            const parsed = JSON.parse(raw);
            const group = parsed && typeof parsed === 'object' ? parsed.default : parsed;
            return typeof group === 'string' && group.trim() !== '' && group.trim().toLowerCase() !== 'auto';
        } catch {
            return false;
        }
    }
    function isDocumentHidden() {
        if (isDocumentHidden.read === undefined) {
            isDocumentHidden.read = null;
            try {
                const proto = typeof Document !== 'undefined' && Document.prototype;
                const desc = proto && Object.getOwnPropertyDescriptor(proto, 'hidden');
                const wdesc = proto && Object.getOwnPropertyDescriptor(proto, 'webkitHidden');
                const g = (desc && desc.get) || (document.__lookupGetter__ && document.__lookupGetter__('hidden'));
                const wg = (wdesc && wdesc.get) || (document.__lookupGetter__ && document.__lookupGetter__('webkitHidden'));
                if (g || wg) {
                    isDocumentHidden.read = function() {
                        if (g && g.call(document) === true) { return true; }
                        if (wg && wg.call(document) === true) { return true; }
                        return false;
                    };
                }
            } catch {}
        }
        if (isDocumentHidden.read) {
            try { return isDocumentHidden.read(); } catch {}
        }
        return typeof document !== 'undefined' && !!document.hidden;
    }
    // Set up visibility overrides and localStorage hooks to preserve player state across reloads
    function onContentLoaded() {
        if (document.getElementById('seventv-extension')) {
            console.log('[AD DEBUG] Warning: 7TV extension detected — may cause black screen or buffering issues. If you experience problems, try disabling 7TV.');
        }
        // Resume the player on tab focus if Twitch paused it during an ad on a hidden tab.
        // Previously also spoofed document.hidden / visibilityState / hasFocus and swallowed
        // the events on the capture phase. That broke other extensions that key off real
        // visibility (e.g. BetterTTV "Mute Invisible Player"). Sync'd with TTV-AB v6.5.0.
        // Issue #255 hardening: the hidden side now has its own resume guard (see
        // scheduleBackgroundResume), and the focus-side resume is verified — a rejected play()
        // here used to strand the player paused ("still frozen when I come back").
        // Starts false, and a resume additionally requires having SEEN the tab go hidden. The old
        // `true` default meant a tab that was already hidden when the script loaded — or any
        // session where the hidden branch was skipped — would resume a paused video it had never
        // observed playing. Belt and braces with the reader above: if visibility is unreadable for
        // any reason, nothing is resumed rather than everything.
        let sawHidden = false;
        let wasVideoPlaying = false;
        const focusResumeTimers = [];
        const visibilityChange = () => {
            // getPlayerVideoElement(), not videos[0]: the first <video> in the DOM can be a side
            // or chat ad element (#249).
            const video = getPlayerVideoElement();
            if (!video) return;
            if (isDocumentHidden()) {
                sawHidden = true;
                wasVideoPlaying = !video.paused && !video.ended;
                return;
            }
            // Back to visible: the hidden-side guard is done — reset its strike budget
            backgroundResumeState.chains = 0;
            backgroundResumeState.loggedGiveUp = false;
            clearBackgroundResumeTimers();
            for (const t of focusResumeTimers) clearTimeout(t);
            focusResumeTimers.length = 0;
            if (!playerBufferState.hasStreamStarted) {
                playerBufferState.hasStreamStarted = true;
            }
            // sawHidden is what licenses clearing the intent below: only if we actually observed
            // this tab go hidden WHILE PLAYING can the pause be attributed to Twitch rather than
            // the user. Without it, a lying visibility getter made this resume — and clear a real
            // user pause, then retry twice — on any visibilitychange (#245).
            // No never-played escape hatch here. v68.5.25 let a confirmed-empty `played` range
            // stand in for sawHidden, to keep background-tab autoplay working on a tab that
            // loaded hidden and so never produced a transition to observe. That premise — "a
            // video that has not rendered a frame cannot be one the user paused" — is false in
            // this codebase: setSrc({isNewMediaPlayerInstance:true}) replaces the <video> element
            // on every hard reload, and FFZ's audio compressor replaces it on every player.load()
            // (FrankerFaceZ/FrankerFaceZ#1855). A fresh element always has an empty played range,
            // so the escape hatch resumed user-paused videos after any reload — #245 again, from
            // our own code. Evidence of having seen this tab go hidden while playing is the only
            // sound licence for a resume.
            if (sawHidden && wasVideoPlaying && !video.ended && video.paused) {
                playerBufferState.userPauseIntent = false;
                console.log('[AD DEBUG] Tab focused with the video paused — resuming (muted: ' + video.muted + ')');
                playPlayer(video, 'tab focus');
                for (const delay of [400, 1500]) {
                    focusResumeTimers.push(setTimeout(() => {
                        const v = getPlayerVideoElement();
                        if (v && !isDocumentHidden() && v.paused && !v.ended && !playerBufferState.userPauseIntent) {
                            playPlayer(v, 'tab-focus resume retry');
                        }
                    }, delay));
                }
            }
        };
        document.addEventListener('visibilitychange', visibilityChange);
        // Hooks for preserving volume / resolution
        try {
            const keysToCache = [
                'video-quality',
                'video-muted',
                'volume',
                'lowLatencyModeEnabled',// Low Latency
                'persistenceEnabled',// Mini Player
            ];
            const cachedValues = new Map();
            // What real storage held for each key when this tab last synced it. getItem serves the
            // cache, and only setItem used to update it, so a same-tab write that goes around
            // setItem was invisible: FFZ's scroll-wheel volume saves with `localStorage.volume = x`,
            // a property assignment, so our reload read the stale cached volume, Twitch's new player
            // restored it, and the 3000ms restore then wrote it back over FFZ's value. Real storage
            // differing from this snapshot means such a write happened, and getItem adopts it. Other
            // tabs also change shared storage, but they fire a `storage` event here, which updates the
            // snapshot without adopting, so this tab stays isolated from them exactly as before.
            const syncedRealValues = new Map();
            const loggedBypassKeys = new Set();// once per key per page: confirms the bypass in a field log
            for (let i = 0; i < keysToCache.length; i++) {
                const initial = localStorage.getItem(keysToCache[i]);
                cachedValues.set(keysToCache[i], initial);
                syncedRealValues.set(keysToCache[i], initial);
            }
            const realSetItem = localStorage.setItem;
            const realGetItem = localStorage.getItem;
            localStorage.setItem = maskAsNative(function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
                if (syncedRealValues.has(key)) {
                    try { syncedRealValues.set(key, realGetItem.call(this, key)); } catch {}
                }
            }, 'setItem');
            localStorage.getItem = maskAsNative(function(key) {
                if (cachedValues.has(key)) {
                    try {
                        const real = realGetItem.call(this, key);
                        if (real !== syncedRealValues.get(key)) {
                            syncedRealValues.set(key, real);
                            cachedValues.set(key, real);
                            if (!loggedBypassKeys.has(key)) {
                                loggedBypassKeys.add(key);
                                console.log('[AD DEBUG] Player setting "' + key + '" was changed without setItem (e.g. FFZ scroll-wheel volume) — using the new value');
                            }
                        }
                    } catch {}
                    return cachedValues.get(key);
                }
                return realGetItem.apply(this, arguments);
            }, 'getItem');
            window.addEventListener('storage', (e) => {
                try {
                    if (e.storageArea && e.storageArea !== localStorage) {
                        return;
                    }
                    if (e.key === null) {
                        // clear() in another tab: re-snapshot everything, still without adopting.
                        for (const k of syncedRealValues.keys()) {
                            syncedRealValues.set(k, realGetItem.call(localStorage, k));
                        }
                    } else if (syncedRealValues.has(e.key)) {
                        syncedRealValues.set(e.key, e.newValue);
                    }
                } catch {}
            });
            if (localStorage.getItem === realGetItem) {
                // These hooks are useful to preserve player state on player reload
                // Firefox doesn't allow hooking of localStorage functions but chrome does
                localStorageHookFailed = true;
            }
        } catch (err) {
            console.log('localStorageHooks failed ' + err)
            localStorageHookFailed = true;
        }
    }
    declareOptions(window);
    try {
        const lsReloadAfterAd = localStorage.getItem('twitchAdSolutions_reloadPlayerAfterAd');
        if (lsReloadAfterAd !== null) {
            ReloadPlayerAfterAd = lsReloadAfterAd === 'true';
        }
        const lsReloadCooldown = parseInt(localStorage.getItem('twitchAdSolutions_reloadCooldownSeconds'));
        if (!isNaN(lsReloadCooldown) && lsReloadCooldown >= 0) {
            ReloadCooldownSeconds = lsReloadCooldown;
        }
        const lsDisableReloadCap = localStorage.getItem('twitchAdSolutions_disableReloadCap');
        if (lsDisableReloadCap !== null) {
            DisableReloadCap = lsDisableReloadCap === 'true';
        }
        const lsDriftRate = parseFloat(localStorage.getItem('twitchAdSolutions_driftCorrectionRate'));
        if (!isNaN(lsDriftRate) && lsDriftRate >= 0) {
            DriftCorrectionRate = lsDriftRate;
        }
        const lsEarlyReload = parseInt(localStorage.getItem('twitchAdSolutions_earlyReloadPollThreshold'));
        if (!isNaN(lsEarlyReload) && lsEarlyReload >= 0) {
            EarlyReloadPollThreshold = lsEarlyReload;
        }
        const lsDisableAdSpoofing = localStorage.getItem('twitchAdSolutions_disableAdSpoofing');
        if (lsDisableAdSpoofing !== null) {
            DisableAdSpoofing = lsDisableAdSpoofing === 'true';
        }
        if (!DisableAdSpoofing) {
            const spoofSrc = (lsDisableAdSpoofing === 'false') ? 'localStorage opt-in' : 'modified default';
            console.log('[AD DEBUG] AdSpoofing ENABLED (' + spoofSrc + ') — firing GQL ad-tracking beacons on every ad-laden poll. Default is OFF as of v68.3.0; opt-in mode for A/B testing. Watch session counters on "Spoofed ad completion" lines to compare with a spoof-off session on the same channel.');
        }
        const lsPlayerType = localStorage.getItem('twitchAdSolutions_playerType');
        if (lsPlayerType !== null) {
            ForceAccessTokenPlayerType = lsPlayerType;
        }
        const lsPinBackup = localStorage.getItem('twitchAdSolutions_pinBackupPlayerType');
        if (lsPinBackup !== null) {
            PinBackupPlayerType = lsPinBackup === 'true';
        }
        const lsPreferLow = localStorage.getItem('twitchAdSolutions_preferLowQualityBackup');
        if (lsPreferLow === 'false') {
            PreferLowQualityBackup = false;
            console.log('[AD DEBUG] PreferLowQualityBackup disabled via localStorage — sticky CSAI path only, no autoplay fallback or escape hatch');
        }
        try {
            // Diagnostic only, for building test fixtures. Opt-in, and the capture is redacted in
            // the worker before it reaches this scope.
            const lsCapture = localStorage.getItem('twitchAdSolutions_capturePlaylists');
            if (lsCapture === 'true') {
                CapturePlaylists = true;
                console.log('[AD DEBUG] Playlist capture ENABLED (twitchAdSolutions_capturePlaylists) — polls around the next ad break will be kept in window.__tasCapture');
            } else if (lsCapture !== null) {
                // Set but not to the exact string 'true'. The common cause is typing "true" WITH
                // quote marks into the DevTools value cell, which stores six characters. Silently
                // ignoring it leaves the user watching a whole ad break for nothing and then
                // reading "Nothing captured", with no hint that the value is the problem.
                console.log('[AD DEBUG] twitchAdSolutions_capturePlaylists is set to ' + JSON.stringify(lsCapture) + ' — capture stays OFF; it must be the exact string true. Use localStorage.setItem(\'twitchAdSolutions_capturePlaylists\', \'true\') rather than typing it into the DevTools value cell, which keeps the quote marks.');
            }
        } catch {}
        const lsFastAutoplay = localStorage.getItem('twitchAdSolutions_fastAutoplayFirstTry');
        if (lsFastAutoplay === 'false') {
            FastAutoplayFirstTry = false;
            console.log('[AD DEBUG] FastAutoplayFirstTry disabled via localStorage — full Source-tier probe on every break');
        }
        const lsBackupSwapFirst = localStorage.getItem('twitchAdSolutions_backupSwapFirst');
        if (lsBackupSwapFirst === 'false') {
            BackupSwapFirst = false;
            console.log('[AD DEBUG] BackupSwapFirst disabled via localStorage — using sticky CSAI path (strip on native stream)');
        }
        const lsDisableOfflineGuard = localStorage.getItem('twitchAdSolutions_disableOfflineGuard');
        if (lsDisableOfflineGuard === 'true') {
            DisableOfflineGuard = true;
            console.log('[AD DEBUG] Offline guard disabled via localStorage — stall fixes will fire regardless of navigator.onLine');
        }
        const lsRecoverFromSilentMute = localStorage.getItem('twitchAdSolutions_recoverFromSilentMute');
        if (lsRecoverFromSilentMute === 'false') {
            RecoverFromSilentMute = false;
            console.log('[AD DEBUG] RecoverFromSilentMute disabled via localStorage — hard-reload backstop respects already-muted state');
        }
        const lsLiveMarkerBreakEnd = localStorage.getItem('twitchAdSolutions_liveMarkerBreakEnd');
        // On by default since v68.5.76: two field breaks where every backup had ads sat on a
        // loading circle for 38s and 32s after the ad had ended, waiting for leftover markers.
        // 'true' (the old opt-in) is accepted silently; 'false' turns it off.
        if (lsLiveMarkerBreakEnd === 'false') {
            LiveMarkerBreakEnd = false;
            console.log('[AD DEBUG] LiveMarkerBreakEnd DISABLED via localStorage — a break ends after its held ad markers age out (~15 polls), not ~3 polls after Twitch marks the playlist live again');
        } else if (lsLiveMarkerBreakEnd !== null && lsLiveMarkerBreakEnd !== 'true') {
            console.log('[AD DEBUG] twitchAdSolutions_liveMarkerBreakEnd is set to ' + JSON.stringify(lsLiveMarkerBreakEnd) + ' — stays ON; set it to the exact string false to turn it off');
        }
        const lsEarlyAdRelease = localStorage.getItem('twitchAdSolutions_earlyAdRelease');
        // Default on since v68.5.81. Only the exact string 'false' turns it off; 'true' (the old
        // opt-in) is accepted silently, and anything else is reported and leaves it on.
        if (lsEarlyAdRelease === 'false') {
            EarlyAdRelease = false;
            console.log('[AD DEBUG] EarlyAdRelease DISABLED via localStorage (testing) — a held ad block stays in the served playlist until Twitch drops it (~30s after the ad), and a break waits for 4 live segments, not 2');
        } else if (lsEarlyAdRelease !== null && lsEarlyAdRelease !== 'true') {
            console.log('[AD DEBUG] twitchAdSolutions_earlyAdRelease is set to ' + JSON.stringify(lsEarlyAdRelease) + ' — stays ON; set it to the exact string false to turn it off');
        }
        const lsEarlyReleaseMinLive = localStorage.getItem('twitchAdSolutions_earlyReleaseMinLive');
        if (lsEarlyReleaseMinLive === '1') {
            EarlyReleaseMinLive = 1;
            console.log('[AD DEBUG] EarlyReleaseMinLive = 1 via localStorage (testing) — the held ad block is released, and the break counted over, once 1 live segment follows it instead of 2' + (EarlyAdRelease ? '' : '; no effect while twitchAdSolutions_earlyAdRelease is false'));
        } else if (lsEarlyReleaseMinLive !== null && lsEarlyReleaseMinLive !== '2') {
            console.log('[AD DEBUG] twitchAdSolutions_earlyReleaseMinLive is set to ' + JSON.stringify(lsEarlyReleaseMinLive) + ' — ignored; use 1 or 2');
        }
        const lsEarlyReleaseSkipReload = localStorage.getItem('twitchAdSolutions_earlyReleaseSkipReload');
        // Default on since v68.5.84. Only the exact string 'false' turns it off; 'true' (the old
        // opt-in) is accepted silently, and anything else is reported and leaves it on.
        if (lsEarlyReleaseSkipReload === 'false') {
            EarlyReleaseSkipReload = false;
            console.log('[AD DEBUG] EarlyReleaseSkipReload DISABLED via localStorage (testing) — the end-of-break hard reload runs after every break, including those whose main playlist was released');
        } else if (lsEarlyReleaseSkipReload !== null && lsEarlyReleaseSkipReload !== 'true') {
            console.log('[AD DEBUG] twitchAdSolutions_earlyReleaseSkipReload is set to ' + JSON.stringify(lsEarlyReleaseSkipReload) + ' — stays ON; set it to the exact string false to turn it off');
        }
        const lsDisableVodAdBlock = localStorage.getItem('twitchAdSolutions_disableVodAdBlock');
        if (lsDisableVodAdBlock === 'true') {
            DisableVodAdBlock = true;
            console.log('[AD DEBUG] Replay (VOD) ad blocking DISABLED via localStorage — client-side ad requests on replay pages will be forwarded');
        }
        const lsSameCodecBackup = localStorage.getItem('twitchAdSolutions_sameCodecBackup');
        if (lsSameCodecBackup === 'false') {
            SameCodecBackup = false;
            console.log('[AD DEBUG] SameCodecBackup DISABLED via localStorage (testing) — on an HEVC/AV1 stream every break reloads onto AVC at its start and back at its end');
        } else if (lsSameCodecBackup !== null && lsSameCodecBackup !== 'true') {
            console.log('[AD DEBUG] twitchAdSolutions_sameCodecBackup is set to ' + JSON.stringify(lsSameCodecBackup) + ' — ignored, so it stays on; set it to the exact string false to turn it off');
        }
        const lsDisableInAdGapSeek = localStorage.getItem('twitchAdSolutions_disableInAdGapSeek');
        if (lsDisableInAdGapSeek === 'true') {
            DisableInAdGapSeek = true;
            console.log('[AD DEBUG] In-ad buffer-gap seek DISABLED via localStorage — a mid-break frozen-at-gap backup will not be seeked (A/B isolation)');
        }
        const lsDisablePostBreakWedge = localStorage.getItem('twitchAdSolutions_disablePostBreakWedge');
        if (lsDisablePostBreakWedge === 'true') {
            DisablePostBreakWedge = true;
            console.log('[AD DEBUG] Post-break video-wedge recovery DISABLED via localStorage — audio-alive/video-frozen after a break will not be auto-recovered (A/B isolation)');
        }
        const lsDisableBackgroundResume = localStorage.getItem('twitchAdSolutions_disableBackgroundResume');
        if (lsDisableBackgroundResume === 'true') {
            DisableBackgroundResume = true;
            console.log('[AD DEBUG] Background resume DISABLED via localStorage — a hidden-tab pause during ads stays paused until tab focus (A/B isolation)');
        }
        const lsBackupTokensSignedOut = localStorage.getItem('twitchAdSolutions_backupTokensSignedOut');
        // Default on since 68.5.126 / 715.0.87. Only the exact string 'false' turns it off; 'true' (the old
        // opt-in) is accepted silently, and anything else is reported and leaves it on.
        if (lsBackupTokensSignedOut === 'false') {
            BackupTokensSignedOut = false;
            console.log('[AD DEBUG] Signed-out backup tokens DISABLED via localStorage — backup streams are requested with your page\'s login, session and device headers');
        } else if (lsBackupTokensSignedOut !== null && lsBackupTokensSignedOut !== 'true') {
            console.log('[AD DEBUG] twitchAdSolutions_backupTokensSignedOut is set to ' + JSON.stringify(lsBackupTokensSignedOut) + ' — stays ON; set it to the exact string false to turn it off');
        }
        const lsHideAdOverlay = localStorage.getItem('twitchAdSolutions_hideAdOverlay');
        if (lsHideAdOverlay === 'true') {
            const style = document.createElement('style');
            style.textContent = '.tas-adblock-overlay { display: none !important; }';
            (document.head || document.documentElement).appendChild(style);
        }
    } catch {}
    console.log('[AD DEBUG] Config: ReloadPlayerAfterAd = ' + ReloadPlayerAfterAd + ', ForceAccessTokenPlayerType = ' + ForceAccessTokenPlayerType + ', PinBackupPlayerType = ' + PinBackupPlayerType);
    hookWindowWorker();
    hookFetch();
    // Hook XHR to detect CSAI ad requests that bypass fetch
    const realXHROpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = maskAsNative(function(method, url) {
        const csaiUrl = csaiAdRequestUrl(url);
        if (csaiUrl) {
            const csaiType = csaiAdType(csaiUrl);
            countCsaiRequest(csaiType, 'xhr');
        }
        // Also after the counter. `arguments` is unlinked from the named params under 'use strict',
        // but mutating the arguments object itself still works and it is what gets applied.
        if (shouldBlockVodAdRequest(url, 'xhr')) {
            // .invalid never resolves, so the request fails with an ordinary network error.
            arguments[1] = 'https://blocked-vod-ad.invalid/';
            return realXHROpen.apply(this, arguments);
        }
        const adServerTarget = describeOtherAdServerRequest(url);
        if (adServerTarget) {
            const xhr = this;
            try {
                xhr.addEventListener('loadend', () => {
                    let ct = '';
                    try { ct = xhr.getResponseHeader('content-type') || ''; } catch {}
                    logOtherAdServerAnswer(adServerTarget, 'xhr', xhr.status, ct);
                }, { once: true });
            } catch {}
        }
        return realXHROpen.apply(this, arguments);
    }, 'open');
    if (PlayerBufferingFix) {
        monitorPlayerBuffering();
    }
    if (document.readyState === "complete" || document.readyState === "interactive") {
        onContentLoaded();
    } else {
        window.addEventListener("DOMContentLoaded", function() {
            onContentLoaded();
        });
    }
    // Assemble the captured polls into the shape tests/fixtures/*.json uses. The `expect` values
    // are what this run actually did, not what it should have done — review them before committing
    // a fixture, or a bug gets locked in as the expectation.
    // A capture can hold more than one run of polls. The trailing window can be armed again long
    // after the last one closed, and the variant URL can go quiet mid-break. A fixture that spans
    // such a gap presents polls minutes apart as consecutive, which is exactly the premise a
    // fixture must not lock in (one capture spanned 35 minutes). So the polls are split wherever two
    // are more than 10s apart, the same threshold as tools/fixture-from-polls.js --break, and the
    // last run holding an ad-laden poll is kept; with none (a CSAI-armed capture), the last run.
    // Main scope only.
    function pickCaptureRun(cap) {
        const runs = [];
        let run = [];
        for (let i = 0; i < cap.length; i++) {
            const prev = cap[i - 1];
            if (prev && Number.isFinite(prev.at) && Number.isFinite(cap[i].at) && cap[i].at - prev.at > 10000) {
                runs.push(run);
                run = [];
            }
            run.push(cap[i]);
        }
        if (run.length) {
            runs.push(run);
        }
        let kept = runs.length ? runs[runs.length - 1] : [];
        for (let r = runs.length - 1; r >= 0; r--) {
            if (runs[r].some((c) => c.rawHasAds)) {
                kept = runs[r];
                break;
            }
        }
        return { kept: kept, dropped: cap.length - kept.length, runs: runs.length };
    }
    window.tasCaptureFixture = () => {
        const all = window.__tasCapture || [];
        if (!all.length) {
            console.log('[AD DEBUG] Nothing captured. Set localStorage.twitchAdSolutions_capturePlaylists = "true" and reload, then watch an ad break.');
            return null;
        }
        // Only the contiguous run around the break: see pickCaptureRun.
        const picked = pickCaptureRun(all);
        const cap = picked.kept;
        if (picked.dropped > 0) {
            console.log('[AD DEBUG] Capture held ' + picked.runs + ' separate runs of polls (gaps over 10s) — the fixture keeps the ' + cap.length + ' polls of ' + (cap.some((c) => c.rawHasAds) ? 'the run with the ad break' : 'the last run') + ' and leaves out ' + picked.dropped);
        }
        const withAds = cap.filter((c) => c.rawHasAds);
        const fixture = {
            description: 'REPLACE ME: roll type, logged in/out, pod length, what is interesting about it',
            capturedAt: new Date().toISOString().slice(0, 10),
            channel: 'fixturechannel',
            polls: cap.length,
            pollsWithAds: withAds.length,
            // A capture with no ad-laden poll can only have come from the CSAI arm, since
            // the SSAI trigger requires one. Such a fixture cannot drive the strip path --
            // there is nothing to strip -- and is instead a record of what the player was
            // served while an unblockable ad ran.
            trigger: withAds.length > 0 ? 'ssai' : 'csai',
            signifiers: [...new Set(cap.flatMap((c) => c.signifiers || []))],
            // The break's own variant: a run can open on a leftover poll from the previous channel's
            // playlist (under 10s before a channel switch), so the first poll may name the wrong one.
            variantUrl: (cap.find((c) => c.rawHasAds && c.variantUrl) || cap.find((c) => c.variantUrl) || {}).variantUrl || '',
            // No `master` field: the master/encodings playlist is not captured, so a fixture
            // built here cannot exercise getStreamUrlForResolution, the codec tiering or the
            // VIDEO-name matching. Those still have no real-world input. See DEBUG.md.
            // A capture is not necessarily contiguous, and `at` is the only record of it:
            // the CSAI arm covers a window of polls around each ad request, so a sparse
            // request pattern leaves holes, and the poll cap can truncate mid-break.
            // Dropping it here would present a gapped capture as a clean run of
            // consecutive polls — exactly how a fixture locks in a premise that was never
            // true. Polls are ~2s apart, so anything much above that is a gap.
            maxPollGapMs: cap.length > 1
                ? Math.max(...cap.slice(1).map((c, i) => c.at - cap[i].at)) : 0,
            mediaPolls: cap.map((c) => c.raw),
            expect: {
                rawHasAds: withAds.length > 0,
                leakedAdSegments: Math.max(0, ...cap.map((c) => c.leakedAdSegments || 0))
            }
        };
        // Free the poll cap for the next break. It counts every poll since the page loaded, so after
        // two or three breaks a long pod was cut off mid-break (2026-12-07: 31 polls left, the pod's
        // second ad truncated). The dumped polls stay until the next one arrives, so dumping twice works.
        window.__tasCaptureDumped = true;
        postTwitchWorkerMessage('ResetCaptureBudget');
        return fixture;
    };
    window.simulateAds = (depth) => {
        if (depth === undefined || depth < 0) {
            console.log('Ad depth parameter required (0 = no simulated ad, 1+ = use backup player for given depth)');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
    };
    window.allSegmentsAreAdSegments = () => {
        postTwitchWorkerMessage('AllSegmentsAreAdSegments');
    };
})();
