// ==UserScript==
// @name         TwitchAdSolutions (vaft)
// @namespace    https://github.com/ryanbr/TwitchAdSolutions
// @version      68.5.50
// @description  Multiple solutions for blocking Twitch ads (vaft)
// @updateURL    https://github.com/xBandaku/TwitchAdSolutions/raw/master/vaft/vaft.user.js
// @downloadURL  https://github.com/xBandaku/TwitchAdSolutions/raw/master/vaft/vaft.user.js
// @author       https://github.com/cleanlock/VideoAdBlockForTwitch#credits
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
(function() {
    // Skip injection in nested frames that aren't legitimate Twitch embed contexts.
    // Twitch's main channel page has 5+ hidden cross-origin iframes (auth, analytics,
    // ad SDK, etc.) and userscript managers / uBO inject into all matching ones. Each
    // becomes a racing vaft instance that fights for player control. Only the top frame
    // hosts the player on twitch.tv/CHANNEL; nested auxiliary frames are noise.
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
            console.log('[AD DEBUG] vaft skipped — nested frame on ' + _host + document.location.pathname + ' (not a Twitch embed). If you see this on twitch.tv/CHANNEL top frame, please report.');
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
            console.log('[AD DEBUG] vaft skipped — clip editor page (' + _clipHost + _clipPath + ').');
            return;
        }
    }
    'use strict';
    const ourTwitchAdSolutionsVersion = 135;// Used to prevent conflicts with outdated versions of the scripts
    const TAS_INSTALL_METHOD = 'userscript';
    tasLog('[AD DEBUG] TwitchAdSolutions vaft v' + ourTwitchAdSolutionsVersion + ' loading');
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log('[AD DEBUG] CONFLICT: vaft v' + ourTwitchAdSolutionsVersion + ' skipped — another script already active (v' + window.twitchAdSolutionsVersion + '). Remove duplicate scripts.');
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
        // DATERANGE classes confirmed as session/source metadata over weeks of field
        // observation — surface as "candidates" otherwise. Filtered out by the candidate
        // logger so the diagnostic stays focused on genuinely new markers.
        // twitch-maf-ad and twitch-trigger also appear on clean playlists; excluding them
        // prevents a false positive if Twitch reorders CLASS before ID.
        scope.KnownNonAdSignifiers = ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-maf-ad', 'twitch-trigger'];
        scope.AdSegmentURLPatterns = ['/adsquared/', '/_404/', '/processing'];
        // Precompiled regexes shared across the stripAdSegments hot path. Declared
        // here (serialized into the worker blob with declareOptions) so literals
        // inside the per-line strip loop don't recompile on every iteration — for
        // a 100-line m3u8 at ~2 polls/sec during an ad break, hoisting the URL
        // rewrite alone saves ~200 regex compilations per second.
        scope.TwitchAdUrlRewriteRegex = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
        scope.UriAttributeRegex = /URI="([^"]+)"/;
        scope.ClientID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        scope.PlayerRecoveryTimeout = 6000;
        scope.PlayerRecoveryPollInterval = 150;
        scope.BackupRequestTimeout = 4000;
        scope.BackupSearchTimeout = 8000;
        scope.BackupRetryDelay = 3000;
        scope.BackupPlayerTypes = [
            // Order matters: first clean type wins. 'embed' moved to end — field-observed
            // Twitch returns GQL 'server error' for streamPlaybackAccessToken on embed when
            // requested from twitch.tv origin, wasting ~200-400ms per break as first-try.
            // Kept in case it ever succeeds on some channel/user combo.
            'site',//Source
            'popout',//Source
            'mobile_web',//Mobile
            'embed',//Source (unreliable — see note above)
            // 'autoplay' (360p) removed: when committed as cycle backup, the player gets stuck
            // in an endless loading circle after the CSAI-only path releases the backup —
            // autoplay variants don't transition cleanly back to main stream variants.
        ];
        scope.FallbackPlayerType = 'site';// was 'embed' — site is more reliable when all Source types end up ad-laden
        scope.ForceAccessTokenPlayerType = 'popout';
        scope.PreferLowQualityBackup = true;// Hybrid safety net for SSAI-heavy breaks: sticky escape hatch (fires after ~8s stuck in all-stripped state) + autoplay (360p) as last-resort backup when all Source types are ad-laden. Default on; set twitchAdSolutions_preferLowQualityBackup=false to disable.
        scope.FastAutoplayFirstTry = true;// When the prior break committed autoplay-via-escape-hatch, prepend autoplay (360p) to position 0 of playerTypesToTry on the next break — autoplay wins on first probe (~340ms) instead of cycling through 4 Source types (~1.5-2s). Auto-resets when a Source-tier type wins (channel recovered), so quality returns to full automatically if Twitch ever brings back non-ad-laden Source backups. Default on as of v67.1.0 — field data (project_all_channels_csai_only_marked) confirms every observed channel exhausts Source-tier on every break. Opt-out via localStorage twitchAdSolutions_fastAutoplayFirstTry=false.
        scope.KeepBackupSessions = true;// Keep an ad-laden backup session (its access token) for up to BackupSessionMaxAdAgeMs of ads instead of requesting a new token on every poll; each new session starts with its own preroll. Opt-out: twitchAdSolutions_keepBackupSessions=false
        scope.BackupSessionMaxAdAgeMs = 60000;
        scope.AlignBackupSequence = true;// Renumber a committed backup playlist onto the native media-sequence numbering (matched by PROGRAM-DATE-TIME) so a lower-numbered backup is not treated as already played. Opt-out: twitchAdSolutions_alignBackupSequence=false
        scope.BackupSwapFirst = true;// On ad detect, immediately swap to a backup player-type m3u8 (TTV-AB-style). Avoids MediaSource mixing from strip activity — fewer loading circles in field. Cost: extra fetches on every ad break. Default on; set twitchAdSolutions_backupSwapFirst=false to disable.
        scope.DisableAdSpoofing = true;// Default OFF (was ON through v68.2.0). The always-100%-watched + audible + visible spoof beacon pattern may itself fingerprint as anomalous and trigger detection escalation (CSAI reaching the committed backup) — observed correlation in field + TTV-AB maintainer hypothesis. Spoof-accepted (no GQL rejection) does NOT prove not-fingerprinted; Twitch can 200-OK while using the beacon pattern as silent detection input. Opt in by setting twitchAdSolutions_disableAdSpoofing=false to re-enable the GQL ad-tracking beacons (video_ad_impression, video_ad_quartile_complete x 4, video_ad_pod_complete).
        scope.RecoverFromSilentMute = true;// On hard reload, if the element is already muted but vaft has successfully unmuted at any point earlier this session, treat it as a silent Twitch re-mute and recover via the backstop. Default on; set twitchAdSolutions_recoverFromSilentMute=false to disable (useful for users who deliberately mute mid-session).
        scope.DisablePostBreakWedge = false;// Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0). Detects "audio running, video frozen" after an ad break — playhead advancing while the decoder emits no new frames — via getVideoPlaybackQuality().totalVideoFrames, which the currentTime-based freeze checks can't see. Default on. Set twitchAdSolutions_disablePostBreakWedge=true to turn it OFF.
        scope.SkipPlayerReloadOnHevc = false;// If true this will skip player reload on streams which have 2k/4k quality (if you enable this and you use the 2k/4k quality setting you'll get error #4000 / #3000 / spinning wheel on chrome based browsers). Despite the name, gates BOTH enhanced families (HEVC and AV1) since v68.5.3.
        scope.AlwaysReloadPlayerOnAd = false;// Always pause/play when entering/leaving ads
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.ReloadCooldownSeconds = 30;// Minimum seconds between reloads — breaks CSAI cascades triggered by reload
        scope.DisableReloadCap = false;// If true, buffer monitor reloads unlimited times (pre-v47 behavior, risk of cascade)
        scope.DriftCorrectionRate = 1.1;// Playback rate for catching up to live edge after reload (0 = disable drift correction)
        scope.EarlyReloadPollThreshold = 3;// Number of consecutive all-stripped polls before triggering early reload (each poll ~2s, so 3 = ~6s, 5 = ~10s, 10 = ~20s; 0 = disable). Lowered from 5 to 3 to match the testing variant — field reports indicate faster early-reload recovers heavier SSAI breaks more cleanly. Override via localStorage twitchAdSolutions_earlyReloadPollThreshold.
        scope.PinBackupPlayerType = true;// Remember which backup player type worked and try it first on next ad break
        scope.PlayerReloadMinimalRequestsTime = 1500;
        scope.HasTriggeredPlayerReload = false;
        scope.ActiveStreamInfo = null;
        scope.MasterRequestSequence = 0;
        scope.StreamSessionSequence = 0;
        scope.StreamInfos = Object.create(null);
        scope.StreamInfosByUrl = Object.create(null);
        scope.GQLDeviceID = null;
        scope.ClientVersion = null;
        scope.ClientSession = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.PlayerBufferingFix = true;// If true this will pause/play the player when it gets stuck buffering
        scope.PlayerBufferingDelay = 600;// How often should we check the player state (in milliseconds)
        scope.PlayerBufferingSameStateCount = 3;// How many times of seeing the same player state until we trigger pause/play (it will only trigger it one time until the player state changes again)
        scope.PlayerBufferingDangerZone = 0.5;// Lowered 1 → 0.5: at the live edge with thin-but-functional buffer (~0.7-0.95s), the AND check (positionFrozen + bufferDuration < DangerZone) was firing on real momentary stalls — but the pause/play "fix" interacts badly with Twitch's playback-monitor (snaps to "buffered region 0.04xxx"), creating a self-sustaining cascade where each fix degrades currentTime. Lower threshold confines firing to truly-drained buffer states (<0.5s) where intervention is unambiguously needed.
        scope.PlayerBufferingDoPlayerReload = false;// If true this will do a player reload instead of pause/play (player reloading is better at fixing the playback issues but it takes slightly longer)
        scope.PlayerBufferingMinRepeatDelay = 8000;// Minimum delay (in milliseconds) between each pause/play (this is to avoid over pressing pause/play when there are genuine buffering problems)
        scope.PlayerBufferingPrerollCheckEnabled = false;// Enable this if you're getting an immediate pause/play/reload as you open a stream (which is causing the stream to take longer to load). One problem with this being true is that it can cause the player to get stuck in some instances requiring the user to press pause/play
        scope.PlayerBufferingPrerollCheckOffset = 5;// How far the stream need to move before doing the buffering mitigation (depends on PlayerBufferingPrerollCheckEnabled being true)
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
        scope.StreamInfoMaxAgeMs = 30 * 60 * 1000;
        scope.UntrackedReload = true;// Reload the player (at most 2 per 10 minutes) when a live media playlist vaft never registered carries ad markers. Opt-out: twitchAdSolutions_untrackedReload=false
        scope.UntrackedAdReloads = [];
        scope.UntrackedAdReloadGaveUpAt = 0;
        scope.PictureByPicturePlaylists = new Set();// variant URLs of picture-by-picture masters: never registered on purpose, so not a lost registration
    }
    function pruneStreamInfos() {
        const now = Date.now();
        // A paused player can resume its existing variant without fetching a master.
        // Keep the most recently seen stream even when idle; older channels still expire.
        let newestStream = null;
        for (const channelName in StreamInfos) {
            const candidate = StreamInfos[channelName];
            if (candidate && candidate.LastSeenAt && (!newestStream || candidate.LastSeenAt >= newestStream.LastSeenAt)) {
                newestStream = candidate;
            }
        }
        for (const channelName in StreamInfos) {
            const streamInfo = StreamInfos[channelName];
            if (!streamInfo || !streamInfo.LastSeenAt || (streamInfo !== newestStream && (now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs)) {
                if (streamInfo && streamInfo.Urls) {
                    for (const url in streamInfo.Urls) {
                        delete StreamInfosByUrl[url];
                    }
                }
                delete StreamInfos[channelName];
            }
        }
    }
    // Creates a new StreamInfo with the full field shape declared up-front.
    // When adding a new streamInfo field, declare it here with an appropriate
    // zero value so the complete shape is visible in one place.
    function createStreamInfo(channelName, encodingsM3u8, usherParams) {
        return {
            // Identity / lifecycle
            ChannelName: channelName,
            SessionId: ++StreamSessionSequence,
            PlaylistRequestSequence: 0,
            LastPlaylistRequest: new Map(),
            LastProcessedPlaylist: new Map(),
            ProcessingQueue: Promise.resolve(),
            LastSeenAt: Date.now(),
            EncodingsM3U8: encodingsM3u8,
            UsherParams: usherParams,
            // Resolutions / URL map
            Urls: Object.create(null),// xxx.m3u8 -> { Resolution: "284x160", FrameRate: 30.0 }
            ResolutionList: [],
            RequestedAds: new Set(),
            SpoofedAdIds: new Set(),// notifyAdComplete: stitched-ad IDs already spoofed this break (multi-poll dedup). Cleared at break end.
            // Modified m3u8 state
            ModifiedM3U8: null,
            IsUsingModifiedM3U8: false,
            // Ad-break state
            IsShowingAd: false,
            IsMidroll: false,
            AdBreakStartedAt: 0,
            PodLength: 1,
            HasConfirmedAdAttrs: false,
            CleanPlaylistCount: 0,
            LastCandidateCleanAt: 0,
            LastCleanSequence: null,
            LastCleanSignature: null,
            HasAdvancedCleanPlaylist: false,
            PendingAdEndAt: 0,// Timestamp of first clean poll seen this break — drives the bounce-tolerant max-wait escalation gate (TTV-AB v6.6.7 #1/#4)
            AdEndBounceCount: 0,// Count of ad-marker bounces while PendingAdEndAt is alive — telemetry only
            ConsecutiveZeroStripBreaks: 0,
            CsaiOnlyThisBreak: false,
            // Strip state
            IsStrippingAdSegments: false,
            NumStrippedAdSegments: 0,
            RecoverySegments: [],
            RecoveryM3U8: null,
            RecoveryStartSeq: undefined,// Original media sequence of the first cached live segment
            RecoverySegmentsAt: 0,// When RecoverySegments was last filled; a cache older than RecoveryCacheMaxAgeMs is not replayed
            FreezeStartedAt: 0,
            ConsecutiveAllStrippedPolls: 0,
            TotalAllStrippedPolls: 0,
            // Clean playlist snapshot for all-stripped recovery (mirrors TTV-AB)
            LastCleanNativeM3U8: null,
            LastCleanNativePlaylistAt: 0,
            // Backup player type cycling
            BackupRetryAt: 0,
            BackupEncodingsM3U8Cache: [],
            ActiveBackupPlayerType: null,
            PinnedBackupPlayerType: null,
            LastCommittedBackupPlayerType: null,
            FailedBackupPlayerTypes: new Map(),// Map<playerType, timestamp> — failures expire after 15s for retry
            LoggedBackupAdsByType: null,// lazy-init to Set on first "backup has ads" log
            CycleRescuedThisBreak: false,
            LoggedCodecMismatchThisBreak: false,
            LoggedCodecUnknownThisBreak: false,
            // Early reload
            EarlyReloadCount: 0,
            EarlyReloadAtPoll: 0,
            EarlyReloadTriggered: false,
            EarlyReloadAwaitingResult: false,
            // Hybrid-mode state (PreferLowQualityBackup)
            EscapeHatchFired: false,
            LastBreakUsedEscapeHatch: false,// FastAutoplayFirstTry: set when a break commits autoplay via PreferLowQualityBackup escape hatch (= all 4 Source types contaminated this break). Read at next break's backup-search entry to prepend autoplay first. Reset when a Source-tier type wins (channel recovered).
            BackupSequenceOffset: null,
            BackupSessionAdSince: Object.create(null),// KeepBackupSessions: per player type, since when its cached session has carried ads; cleared when it is clean or replaced
            ActiveBackupWasClean: false,// the active backup's last committed playlist was clean, so it is probed first on the next poll
            AllBackupsAdLaden: false,// every backup type was ad-laden this break and an ad-laden one is committed; no poll-based early reload while true
            LoggedEarlyReloadSkipThisBreak: false,// AlignBackupSequence: native minus backup media sequence, fixed when a backup type is committed and applied to every poll of that type; null = not computed
            FastAutoplayConsecutive: 0,// Count of consecutive breaks won by fast-autoplay without testing Source-tier. Triggers periodic re-probe to detect channel recovery (Twitch reversing CSAI delivery). Reset when full Source-tier probe runs or Source-tier wins.
            // Reload cooldown
            LastPlayerReload: 0,
            ReloadTimestamps: [],
            // Diagnostic flags (once-per-session)
            HasCheckedUnknownTags: false,
            HasLoggedAdAttributes: false,
            HasLoggedUnknownSignifiers: false,
            LoggedOfflineTransition: false,// Detection diagnostic: set when m3u8 transitions to offline-shape mid-session.
            ConsecutiveTokenFetchFailures: 0,// Detection diagnostic: counter for consecutive failed access-token fetches across player types. Logged at threshold, reset on success.
            LoggedTokenFailureStreak: false,// Once-per-streak guard for the threshold log.
        };
    }
    function maskAsNative(fn, name) {
        fn.toString = () => 'function ' + name + '() { [native code] }';
        return fn;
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
        if (n !== 1 && n % 10 !== 0) { return; }
        const chan = playerBufferState.channelName ? ' on ' + playerBufferState.channelName : '';
        tasLog('[AD DEBUG] CSAI ad request (' + transport + ') — type: ' + csaiType + chan
            + (inBreak ? ' during a detected break' : ' with NO break detected — vaft never saw this ad')
            + ' | this type so far: ' + c.noBreak + ' unseen, ' + c.inBreak + ' during breaks'
            + (n === 1 ? ' (client-side insertion, not blockable via m3u8)' : ''));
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
                    // Another extension may have frozen Worker.prototype or set non-configurable
                    // [[Prototype]]; setPrototypeOf throws TypeError in that case. Catch per-link
                    // so a single foreign-frozen ring doesn't abort the whole chain walk.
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
            // Per-link try-catch: a foreign extension that froze a single proto entry
            // shouldn't break the whole reinsertion chain. Skip the failing link, keep going.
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
            tasLog('[AD DEBUG] Worker rejected — conflict string found: ' + workerStringConflicts.filter((x) => workerString.includes(x)).join(', '));
        }
        return !hasConflict || hasReinsert;
    }
    // Replace window.Worker to intercept Twitch's video worker and inject ad-blocking logic
    let injectedBlobUrl = null;
    let originalRevokeObjectURL = null;
    function hookWindowWorker() {
        hookWindowWorker.workers ||= new WeakMap();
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
        const cleanWorker = getCleanWorker(window.Worker) || window.Worker;
        const newWorker = class Worker extends cleanWorker {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    isTwitchWorker = new URL(twitchBlobUrl).origin.endsWith('.twitch.tv');
                } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
                    tasLog('[AD DEBUG] Non-Twitch worker skipped: ' + twitchBlobUrl);
                    return;
                }
                // Pre-check: verify we can fetch the worker JS before injecting
                let prefetchedWorkerJs = null;
                try { prefetchedWorkerJs = getWasmWorkerJs(twitchBlobUrl); } catch {}
                if (!prefetchedWorkerJs) {
                    super(twitchBlobUrl, options);
                    tasLog('[AD DEBUG] Failed to fetch worker JS — falling back to unmodified worker');
                    return;
                }
                // Blob already carries our hooks: re-injecting would install
                // hookWorkerFetch twice and double-process every m3u8 response.
                // Reuse it as-is, but still register below so its messages are heard.
                const alreadyHooked = prefetchedWorkerJs.includes('hookWorkerFetch');
                const newBlobStr = `
                    const pendingFetchRequests = new Map();
                    ${hasAdTags.toString()}
                    ${getMatchedAdSignifiers.toString()}
                    ${notifyAdComplete.toString()}
                    ${stripAdSegments.toString()}
                    ${hlsByteRange.toString()}
                    ${getHlsSegments.toString()}
                    ${adSegmentKey.toString()}
                    ${hasCachedAdSegment.toString()}
                    ${getInlineAdSegmentKey.toString()}
                    ${resolvePlaylistUrls.toString()}
                    ${videoCodecFamily.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${processM3U8.toString()}
                    ${processStreamPlaylist.toString()}
                    ${resetAdEndTracking.toString()}
                    ${triggerEarlyReloadIfNeeded.toString()}
                    ${postStreamMessage.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${reportTASRequest.toString()}
                    ${tasLog.toString()}
                    ${fetchPlaylist.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    ${getBackupSequenceOffset.toString()}
                    ${shiftMediaSequence.toString()}
                    ${planUntrackedAdReload.toString()}
                    ${pruneStreamInfos.toString()}
                    ${createStreamInfo.toString()}
                    const workerString = getWasmWorkerJs('${twitchBlobUrl.replaceAll("'", "%27")}');
                    declareOptions(self);
                    if (!self.__tasPruneInterval) {
                        self.__tasPruneInterval = setInterval(pruneStreamInfos, 5 * 60 * 1000);
                    }
                    ReloadPlayerAfterAd = ${ReloadPlayerAfterAd};
                    ReloadCooldownSeconds = ${ReloadCooldownSeconds};
                    DisableReloadCap = ${DisableReloadCap};
                    EarlyReloadPollThreshold = ${EarlyReloadPollThreshold};
                    PinBackupPlayerType = ${PinBackupPlayerType};
                    PreferLowQualityBackup = ${PreferLowQualityBackup};
                    FastAutoplayFirstTry = ${FastAutoplayFirstTry};
                    AlignBackupSequence = ${AlignBackupSequence};
                    UntrackedReload = ${UntrackedReload};
                    KeepBackupSessions = ${KeepBackupSessions};
                    BackupSwapFirst = ${BackupSwapFirst};
                    DisableAdSpoofing = ${DisableAdSpoofing};
                    ForceAccessTokenPlayerType = '${ForceAccessTokenPlayerType}';
                    GQLDeviceID = ${GQLDeviceID ? "'" + GQLDeviceID + "'" : null};
                    AuthorizationHeader = ${AuthorizationHeader ? "'" + AuthorizationHeader + "'" : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? "'" + ClientIntegrityHeader + "'" : null};
                    ClientVersion = ${ClientVersion ? "'" + ClientVersion + "'" : null};
                    ClientSession = ${ClientSession ? "'" + ClientSession + "'" : null};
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
                        } else if (e.data.key == 'FetchResponse') {
                            const responseData = e.data.value;
                            if (pendingFetchRequests.has(responseData.id)) {
                                const { resolve, reject, timeoutId } = pendingFetchRequests.get(responseData.id);
                                clearTimeout(timeoutId);
                                pendingFetchRequests.delete(responseData.id);
                                if (responseData.error) {
                                    reject(new Error(responseData.error));
                                } else {
                                    try {
                                        // Empty strings are bodies too; these statuses require null.
                                        const nullBodyStatus = responseData.status === 204 || responseData.status === 205 || responseData.status === 304;
                                        const response = new Response(nullBodyStatus ? null : responseData.body, {
                                            status: responseData.status,
                                            statusText: responseData.statusText,
                                            headers: responseData.headers
                                        });
                                        // IVS validates response metadata that the constructor cannot set.
                                        Object.defineProperty(response, 'url', { value: responseData.url || '', configurable: true });
                                        Object.defineProperty(response, 'redirected', { value: !!responseData.redirected, configurable: true });
                                        Object.defineProperty(response, 'type', { value: responseData.type || 'basic', configurable: true });
                                        resolve(response);
                                    } catch (error) {
                                        reject(error);
                                    }
                                }
                            }
                        } else if (e.data.key == 'TriggeredPlayerReload') {
                            HasTriggeredPlayerReload = true;
                        } else if (e.data.key == 'ReloadSkipped') {
                            // Main thread refused the reload (player healthy) — clear the
                            // early-reload flags so we can re-fire if the player later stalls.
                            // Without this clear, the worker's EarlyReloadTriggered /
                            // EarlyReloadAwaitingResult flags stay set after a healthy-skip,
                            // blocking subsequent early-reload firings in the same break even
                            // if a later poll legitimately calls for one.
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
                                tasLog('[AD DEBUG] Reload skipped by main thread (player healthy) — early reload state cleared, can retry');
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
                    postMessage({ key: 'TASWorkerReady', value: 1 });
                    // Guard the eval — malformed workerString shouldn't silently break
                    // Twitch's player logic without a diagnostic. Worker stays alive on
                    // throw (vaft hooks installed above), but Twitch's logic wouldn't run.
                    try { eval(workerString); } catch (e) { console.error('[AD DEBUG] Worker eval failed — Twitch player logic not loaded:', e); }
                `;
                if (alreadyHooked) {
                    super(twitchBlobUrl, options);
                    tasLog('[AD DEBUG] Worker already hooked — reusing without re-injection');
                } else {
                    tasLog('[AD DEBUG] Worker intercepted — injecting ad-block hooks');
                    // Revoke previous blob URL to prevent memory accumulation across worker replacements
                    if (injectedBlobUrl && originalRevokeObjectURL) {
                        try { originalRevokeObjectURL.call(URL, injectedBlobUrl); } catch {}
                    }
                    injectedBlobUrl = URL.createObjectURL(new Blob([newBlobStr]));
                    super(injectedBlobUrl, options);
                }
                twitchWorkers.length = 0;
                twitchWorkers.push(this);
                hookWindowWorker.workers.set(this, 'intercepted');
                let latestStreamSession = 0;
                this.addEventListener('message', (e) => {
                    if (acceptTASWorkerReady(this, e.data)) return;
                    if (!isCurrentStreamMessage(this, e.data)) return;
                    if (e.data.sessionId < latestStreamSession) return;
                    if (e.data.sessionId) latestStreamSession = e.data.sessionId;
                    if (e.data.key === 'TASLog') { recordTASLog(e.data.text); return; }
                    if (e.data.key === 'TASDiagnostic') recordTASDiagnostic(e.data);
                    if (e.data.key == 'UpdateAdBlockBanner') {
                        updateAdblockBanner(e.data);
                        // Track backup stream switches (start and end of ad break)
                        if (e.data.hasAds !== !!playerBufferState.inAdBreak) {
                            playerBufferState.lastBackupSwitchAt = Date.now();
                            // Reset position tracking on ad-end so the stream switch gap isn't detected as a jump
                            if (!e.data.hasAds) {
                                playerBufferState.position = 0;
                            }
                        }
                        playerBufferState.inAdBreak = !!e.data.hasAds;
                        playerBufferState.allBackupsAdLaden = !!e.data.hasAds && e.data.allBackupsAdLaden === true;
                        // Clear drift catch-up when ads start — don't run 1.1x during ad handling
                        if (e.data.hasAds && (driftCatchUpInterval || driftCatchUpTimeout)) {
                            stopDriftCorrection();
                        }
                    } else if (e.data.key == 'PauseResumePlayer') {
                        doTwitchPlayerTask(true, false);
                    } else if (e.data.key == 'ReloadPlayer') {
                        doTwitchPlayerTask(false, true, e.data.kind);
                    }
                });
                this.addEventListener('message', async event => {
                    if (!twitchWorkers.includes(this)) return;
                    if (event.data.key == 'FetchRequest') {
                        const fetchRequest = event.data.value;
                        const responseData = await handleWorkerFetchRequest(fetchRequest, this);
                        if (!twitchWorkers.includes(this)) return;
                        this.postMessage({
                            key: 'FetchResponse',
                            value: responseData
                        });
                    }
                });
                // IVS WASM crashes can emit several error events. Deduplicate per worker.
                // Recovery calls the main reload path directly and bypasses the worker's
                // reload cooldown; there is no guard across successive crashed workers.
                let crashed = false;
                this.addEventListener('error', (e) => {
                    if (crashed || !twitchWorkers.includes(this)) return;
                    crashed = true;
                    tasLog('[AD DEBUG] IVS WASM worker crashed: ' + ((e && e.message) || 'unknown error') + ' — triggering hard reload to recover');
                    try { doTwitchPlayerTask(false, true, 'early'); } catch (err) {
                        tasLog('[AD DEBUG] Worker crash recovery failed: ' + err.message);
                    }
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
    function getPlaybackChannelName(playerAndState) {
        const url = new URL(window.location.href);
        if (url.hostname === 'player.twitch.tv') return url.searchParams.get('channel')?.toLowerCase();
        // The Drops route keeps the live mini-player, so the route is not its channel.
        if (/^\/drops(?:\/|$)/.test(url.pathname)) {
            const current = playerAndState ?? getPlayerAndState();
            if (current?.state?.props?.content?.type !== 'live') return null;
            return current.player?.core?.state?.path?.match(/\/api\/(?:v2\/)?channel\/hls\/([^/?#]+)\.m3u8(?:[?#]|$)/i)?.[1]?.toLowerCase();
        }
        return url.pathname.split('/')[1]?.toLowerCase();
    }
    function isCurrentStreamMessage(worker, message) {
        if (!twitchWorkers.includes(worker)) return false;
        if (!message?.channelName) return true;
        return getPlaybackChannelName() === message.channelName.toLowerCase();
    }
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
    // Resolve against the fetched playlist, including redirects and inline HLS URIs.
    function resolvePlaylistUrls(textStr, playlistUrl) {
        const resolve = uri => {
            try { return new URL(uri, playlistUrl).href; } catch { return uri; }
        };
        return textStr.split(/\r?\n/).map(line => {
            if (!line.startsWith('#')) return line.trim() ? resolve(line.trim()) : line;
            const prefetch = '#EXT-X-TWITCH-PREFETCH:';
            if (line.startsWith(prefetch)) return prefetch + resolve(line.slice(prefetch.length).trim());
            return line.replace(/([,:])URI="([^"]+)"/g, (_, prefix, uri) => prefix + 'URI="' + resolve(uri) + '"');
        }).join('\n');
    }
    // Hook fetch() in the worker scope to intercept m3u8 playlists and ad segments.
    function hookWorkerFetch() {
        tasLog('[AD DEBUG] hookWorkerFetch (vaft)');
        const BLANK_MP4 = new Blob([Uint8Array.from(atob('AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA'), c => c.charCodeAt(0))], {type: 'video/mp4'});
        const realFetch = fetch;
        fetch = async function(url, options) {
            const input = url;
            const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : null;
            if (requestUrl) {
                url = requestUrl.trimEnd();
                let parsedRequestUrl;
                try { parsedRequestUrl = new URL(url); } catch { return realFetch(input, options); }
                const fetchInput = target => input instanceof Request ? new Request(target, input) : target;
                if (hasCachedAdSegment(url, input, options)) {
                    const signal = options?.signal === undefined && input instanceof Request ? input.signal : options?.signal;
                    signal?.throwIfAborted();
                    return new Response(BLANK_MP4);
                }
                url = url.trimEnd();
                if (!parsedRequestUrl.pathname.includes('/channel/hls/') && (StreamInfosByUrl[url] || parsedRequestUrl.pathname.endsWith('.m3u8'))) {
                    const requestedStream = StreamInfosByUrl[url];
                    const requestId = requestedStream ? ++requestedStream.PlaylistRequestSequence : 0;
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                resolve(new Response(await processM3U8(url, resolvePlaylistUrls(await response.text(), response.url || url), realFetch, requestId, requestedStream)));
                            } else {
                                resolve(response);
                            }
                        };
                        realFetch(fetchInput(url), options).then(function(response) {
                            return processAfter(response);
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                } else if (url.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = url.includes('/api/v2/');
                    const parsedUrl = new URL(url);
                    const channelName = parsedUrl.pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                    const masterRequestId = ++MasterRequestSequence;
                    if (ActiveStreamInfo?.ChannelName !== channelName) ActiveStreamInfo = null;
                    if (ForceAccessTokenPlayerType) {
                        // parent_domains is used to determine if the player is embeded and stripping it gets rid of fake ads
                        parsedUrl.searchParams.delete('parent_domains');
                        url = parsedUrl.toString();
                    }
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status == 200) {
                                const encodingsM3u8 = resolvePlaylistUrls(await response.text(), response.url || url);
                                const serverTime = getServerTimeFromM3u8(encodingsM3u8);
                                if (masterRequestId !== MasterRequestSequence) { resolve(new Response(encodingsM3u8)); return; }
                                let streamInfo = StreamInfos[channelName];
                                if (streamInfo != null && streamInfo.EncodingsM3U8 != null && (streamInfo.ResolutionList.length === 0 || !(await fetchPlaylist(streamInfo.ResolutionList[0].Url, realFetch, BackupRequestTimeout, true)))) {
                                    // The cached encodings are dead (the stream probably restarted)
                                    streamInfo = null;
                                }
                                if (masterRequestId !== MasterRequestSequence) { resolve(new Response(encodingsM3u8)); return; }
                                if (streamInfo == null || streamInfo.EncodingsM3U8 == null) {
                                    // Clear reload-pending flag from a prior stream session — without this,
                                    // a reload triggered on the previous channel bleeds into the new channel's
                                    // cooldown calculation, blocking legitimate end-of-break reloads.
                                    HasTriggeredPlayerReload = false;
                                    tasLog('[AD DEBUG] New stream session — channel: ' + channelName + ', API: ' + (V2API ? 'v2' : 'v1'));
                                    StreamInfos[channelName] = streamInfo = createStreamInfo(channelName, encodingsM3u8, parsedUrl.search);
                                    const lines = encodingsM3u8.split(/\r?\n/);
                                    for (let i = 0; i < lines.length - 1; i++) {
                                        if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1] && !lines[i + 1].startsWith('#')) {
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
                                                    // AUDIO/VIDEO/SUBTITLES groups are copied onto the rewritten STREAM-INF
                                                    // line during HEVC→AVC fallback so the variant references matching media
                                                    // groups (mirrors TTV-AB v6.7.5 parser fix). Without these, the rewritten
                                                    // line keeps the original HEVC variant's group ids, which point at audio
                                                    // tracks the AVC backup may not carry — black screen / audio desync.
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
                                        tasLog('[AD DEBUG] No resolutions parsed from encodings m3u8 — Twitch may have changed the format');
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
                                        // Replace OR append a STREAM-INF attribute (replace if present, append after a comma if absent).
                                        // Used below to copy AUDIO/VIDEO/SUBTITLES groups from the closest non-HEVC variant onto the
                                        // rewritten HEVC line, matching TTV-AB v6.7.5's parser fix.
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
                                                        if (!oldResolution) continue;
                                                        const [targetWidth, targetHeight] = oldResolution.split('x').map(Number);
                                                        const targetArea = targetWidth * targetHeight;
                                                        let newResolutionInfo = null;
                                                        let closestDiff = Infinity;
                                                        for (let j = 0; j < decodableResolutionList.length; j++) {
                                                            const candidate = decodableResolutionList[j];
                                                            const [streamWidth, streamHeight] = candidate.Resolution.split('x').map(Number);
                                                            const diff = Math.abs((streamWidth * streamHeight) - targetArea);
                                                            if (diff < closestDiff) {
                                                                closestDiff = diff;
                                                                newResolutionInfo = candidate;
                                                            }
                                                        }
                                                        console.log('ModifiedM3U8 swap ' + resSettings[codecsKey] + ' to ' + newResolutionInfo.Codecs + ' oldRes:' + oldResolution + ' newRes:' + newResolutionInfo.Resolution);
                                                        lines[i] = lines[i].replace(/CODECS="[^"]+"/, `CODECS="${newResolutionInfo.Codecs}"`);
                                                        // Copy media-group attributes from the closest non-HEVC variant so the
                                                        // rewritten line references audio/video/subtitle tracks the AVC backup
                                                        // actually carries. TTV-AB v6.7.5 parser fix.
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
                                ActiveStreamInfo = streamInfo;
                                streamInfo.LastSeenAt = Date.now();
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
                        realFetch(fetchInput(url), options).then(function(response) {
                            return processAfter(response);
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                } else if (url.includes('/channel/hls/')) {
                    // A picture-by-picture master is passed through unprocessed. Remember its variants so the
                    // untracked-playlist reload does not take them for a main stream that lost its registration.
                    return realFetch(fetchInput(url), options).then(async function(response) {
                        if (response.status === 200) {
                            try {
                                const text = resolvePlaylistUrls(await response.clone().text(), response.url || url);
                                if (PictureByPicturePlaylists.size > 50) PictureByPicturePlaylists.clear();
                                for (const line of text.split(/\r?\n/)) {
                                    if (line && !line.startsWith('#')) PictureByPicturePlaylists.add(line.trimEnd());
                                }
                            } catch {}
                        }
                        return response;
                    });
                }
            }
            return realFetch(input, options);
        };
    }
    async function fetchPlaylist(url, realFetch, timeout = BackupRequestTimeout, media = false) {
        if (!url || timeout <= 0) return null;
        const startedAt = Date.now();
        const stage = media ? 'media' : 'master';
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        let status = null;
        let reading = false;
        try {
            const response = await realFetch(url, { signal: controller.signal });
            status = response.status;
            if (status !== 200) {
                reportTASRequest(stage, 'http-error', status, startedAt);
                return null;
            }
            reading = true;
            const text = await response.text();
            if (!text.trimStart().startsWith('#EXTM3U') || (media && !text.includes('#EXTINF:'))) {
                reportTASRequest(stage, 'invalid-response', status, startedAt);
                return null;
            }
            const resolved = resolvePlaylistUrls(text, response.url || url);
            reportTASRequest(stage, 'ok', status, startedAt);
            return resolved;
        } catch (error) {
            reportTASRequest(stage, controller.signal.aborted ? 'timeout' : reading ? 'body-error' : 'network-error', status, startedAt);
            tasLog('[AD DEBUG] Backup playlist fetch failed: ' + error.message);
            return null;
        } finally {
            clearTimeout(timer);
        }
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
    // A backup playlist can be numbered differently from the native one for the same moment
    // (Helli24 field log: backup 10630..10643 against native 10640..10654 with PROGRAM-DATE-TIMEs
    // within 1.4s). The player orders segments by media sequence, so a lower-numbered backup looks
    // already played and nothing is appended until its numbers pass native: a 10-30s freeze at ad
    // start. The offset maps the backup numbering onto native by the newest segment of each
    // playlist; the time difference is rounded down so the first new backup segment overlaps the
    // native buffer instead of leaving a gap. 0 when either playlist lacks a sequence or a PDT.
    function getBackupSequenceOffset(nativeM3u8, backupM3u8) {
        const describe = (m3u8) => {
            const first = parseInt((m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
            const count = (m3u8.match(/#EXTINF/g) || []).length;
            const pdts = m3u8.match(/#EXT-X-PROGRAM-DATE-TIME:[^\r\n]+/g);
            const duration = parseFloat((m3u8.match(/#EXTINF:([\d.]+)/) || [])[1]);
            return {
                first,
                last: first + count - 1,
                newest: pdts ? Date.parse(pdts[pdts.length - 1].substring('#EXT-X-PROGRAM-DATE-TIME:'.length)) : NaN,
                duration: duration > 0 ? duration : 2
            };
        };
        const native = describe(nativeM3u8);
        const backup = describe(backupM3u8);
        if ([native.last, native.newest, backup.last, backup.newest].some(isNaN)) {
            return { offset: 0, native, backup };
        }
        const offset = (native.last - backup.last) - Math.floor((native.newest - backup.newest) / 1000 / backup.duration);
        return { offset, native, backup };
    }
    // Shifts #EXT-X-MEDIA-SEQUENCE and #EXT-X-TWITCH-LIVE-SEQUENCE by offset. HLS sequence numbers
    // cannot be negative, and at a preroll the native playlist starts near 0 while the backup
    // carries more segments (Helli24 field log: backup 13..26 against native 0..2, offset -24).
    // The oldest segments that would land below 0 are dropped instead; they are the ones that do
    // not line up with native. At least one segment is kept, and each dropped discontinuity is
    // counted into #EXT-X-DISCONTINUITY-SEQUENCE as the spec requires.
    function shiftMediaSequence(m3u8, offset) {
        if (!offset) {
            return m3u8;
        }
        const first = parseInt((m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
        if (isNaN(first)) {
            return m3u8;
        }
        let drop = 0;
        if (first + offset < 0) {
            const segments = (m3u8.match(/#EXTINF/g) || []).length;
            drop = Math.min(-(first + offset), Math.max(segments - 1, 0));
        }
        let droppedDiscontinuities = 0;
        if (drop > 0) {
            let remaining = drop;
            const kept = [];
            for (const line of m3u8.split('\n')) {
                const tag = line.trim();
                if (remaining > 0) {
                    if (tag.startsWith('#EXTINF') || tag.startsWith('#EXT-X-PROGRAM-DATE-TIME') || tag.startsWith('#EXT-X-BYTERANGE')) {
                        continue;
                    }
                    if (tag === '#EXT-X-DISCONTINUITY') {
                        droppedDiscontinuities++;
                        continue;
                    }
                    if (tag && !tag.startsWith('#')) {
                        remaining--;
                        continue;
                    }
                }
                kept.push(line);
            }
            m3u8 = kept.join('\n');
        }
        const renumber = (seq) => Math.max(parseInt(seq) + offset + drop, 0);
        m3u8 = m3u8.replace(/#EXT-X-MEDIA-SEQUENCE:(\d+)/, (match, seq) => '#EXT-X-MEDIA-SEQUENCE:' + renumber(seq))
            .replace(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/, (match, seq) => '#EXT-X-TWITCH-LIVE-SEQUENCE:' + renumber(seq));
        if (droppedDiscontinuities > 0) {
            m3u8 = /#EXT-X-DISCONTINUITY-SEQUENCE:\d+/.test(m3u8)
                ? m3u8.replace(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/, (match, seq) => '#EXT-X-DISCONTINUITY-SEQUENCE:' + (parseInt(seq) + droppedDiscontinuities))
                : m3u8.replace(/(#EXT-X-MEDIA-SEQUENCE:\d+)/, '$1\n#EXT-X-DISCONTINUITY-SEQUENCE:' + droppedDiscontinuities);
        }
        return m3u8;
    }
    function hasAdTags(textStr) {
        return AdSignifiers.some((s) => s && textStr.includes(s));
    }
    // Spoof ad completion to Twitch's GQL endpoint when an ad break is detected.
    // Twitch's player would normally fire video_ad_impression / video_ad_quartile_complete
    // / video_ad_pod_complete beacons as the ad plays. With ad-blocking, those beacons
    // never fire. Spoofing them mimics the "ad played normally" signal, potentially
    // reducing detection escalation. RADS-token extracted from the stitched-ad DATERANGE
    // line. Failures swallowed — never block normal ad-block flow.
    function notifyAdComplete(textStr, streamInfo) {
        try {
            // Each ad in a pod has its OWN #EXT-X-DATERANGE:ID="stitched-ad-..." line
            // with its own RADS-token, ad-id, creative-id, line-item-id, position, etc.
            // Twitch reveals each ad's DATERANGE only when that ad starts playing, so a
            // 6-ad pod surfaces ONE ad per m3u8 poll across the break. This function is
            // called on every ad-laden poll; streamInfo.SpoofedAdIds dedups across polls
            // so each ad is spoofed exactly once as it appears (full N/N pod coverage).
            const matches = [...textStr.matchAll(/#EXT-X-DATERANGE:(ID="stitched-ad-[^\n]+)\n/g)];
            if (matches.length === 0) {
                if (!notifyAdComplete.loggedNoMatch) {
                    notifyAdComplete.loggedNoMatch = true;
                    const dateRangeLine = textStr.match(/#EXT-X-DATERANGE:[^\n]{0,200}/);
                    tasLog('[AD DEBUG] notifyAdComplete: no stitched-ad DATERANGE match. Sample DATERANGE: ' + (dateRangeLine ? dateRangeLine[0] : 'none found'));
                }
                return;
            }
            const spoofedSet = (streamInfo && streamInfo.SpoofedAdIds) || null;
            // True pod size from the m3u8 attribute (present on each DATERANGE); fall
            // back to visible-match count if absent. Keeps total_ads consistent across
            // all ads in the pod even though they surface one poll at a time.
            const podLenMatch = textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/);
            const podLength = podLenMatch ? parseInt(podLenMatch[1], 10) : matches.length;
            const hasExplicitPodLength = !!podLenMatch;
            // Hot-path early-out: notifyAdComplete now runs every ad-laden poll, and a
            // long multi-ad break has hundreds of polls AFTER the whole pod is already
            // spoofed. Once the dedup set covers the pod, every remaining poll is pure
            // waste — bail before the per-match parseAttributes loop. (size at entry is
            // before this poll's additions, so the poll that completes the pod still
            // runs and attaches pod_complete; only subsequent polls short-circuit.)
            if (hasExplicitPodLength && spoofedSet && spoofedSet.size >= podLength) {
                return;
            }
            let newSpoofed = 0;
            let firstRollType = '';
            let podCompleteSent = false;
            for (let i = 0; i < matches.length; i++) {
                if (hasExplicitPodLength && spoofedSet && spoofedSet.size >= podLength) break;
                // Cheap ID pre-extract for the dedup check — the DATERANGE capture
                // always starts with ID="stitched-ad-<UUID>". Checking the dedup set
                // before the full parseAttributes() avoids re-parsing every already-
                // spoofed ad's attribute string on each poll during the spoofing phase.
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
                        tasLog('[AD DEBUG] notifyAdComplete: matched DATERANGE but no RADS token. Attributes: ' + Object.keys(attr).join(', '));
                    }
                    continue;
                }
                const rollType = (attr['X-TV-TWITCH-AD-ROLL-TYPE'] || '').toLowerCase();
                if (!firstRollType) firstRollType = rollType;
                // Prefer m3u8's explicit pod-position when present (e.g. X-TV-TWITCH-AD-POD-POSITION="2");
                // fall back to iteration index for older formats.
                const adPosition = parseInt(attr['X-TV-TWITCH-AD-POD-POSITION'] || String(i), 10);
                // Payload internally consistent with the events we claim happened. Sending
                // quartile_complete{4} + pod_complete = "watched 100% of the ad to completion."
                // Pairing that with mute=true / volume=0 / visible=false / duration=0 is the
                // obvious cross-validation flag if Twitch ever audits. Mirror a normal-viewer
                // state: audio on, visible, full duration. Duration comes from the m3u8
                // attribute when present (fallback 0 keeps the previous behavior if missing).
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
                // Batch all 6 events for this ad into one GQL POST. Twitch's endpoint
                // supports JSON-array batched operations natively. Reduces request count
                // 6× and avoids the bot-like fingerprint of firing 6 separate requests
                // in rapid succession.
                const makePacket = (event, extra) => ({
                    operationName: 'ClientSideAdEventHandling_RecordAdEvent',
                    variables: { input: { eventName: event, eventPayload: JSON.stringify({ ...payload, ...extra }), radToken } },
                    extensions: { persistedQuery: { version: 1, sha256Hash: '7e6c69e6eb59f8ccb97ab73686f3d8b7d85a72a0298745ccd8bfc68e4054ca5b' } }
                });
                // Mark this ad spoofed BEFORE building the batch so the pod-complete
                // size check below reflects it.
                if (spoofedSet && stitchedAdId) spoofedSet.add(stitchedAdId);
                const batch = [
                    makePacket('video_ad_impression'),
                    makePacket('video_ad_quartile_complete', { quartile: 1 }),
                    makePacket('video_ad_quartile_complete', { quartile: 2 }),
                    makePacket('video_ad_quartile_complete', { quartile: 3 }),
                    makePacket('video_ad_quartile_complete', { quartile: 4 }),
                ];
                // Complete only a declared pod, after its final ad.
                if (hasExplicitPodLength && (!spoofedSet || spoofedSet.size === podLength)) {
                    batch.push(makePacket('video_ad_pod_complete'));
                    podCompleteSent = true;
                }
                // Surveil GQL response status — distinguishes "spoof fired, accepted" from
                // "spoof fired, Twitch rejected" (400/403/429/5xx). The .catch only fires for
                // network errors / timeouts; non-200 status resolves normally. Without this,
                // detection escalation (Twitch starts rejecting spoof beacons) would be a
                // silent failure mode invisible in field logs. Once-per-session guard prevents
                // spam if rate-limit kicks in across consecutive breaks.
                gqlRequest(batch).then(response => {
                    if (response && response.status !== 200 && !notifyAdComplete.loggedBadStatus) {
                        notifyAdComplete.loggedBadStatus = true;
                        tasLog('[AD DEBUG] notifyAdComplete: GQL response status ' + response.status + ' — spoof may be rejected/rate-limited');
                    }
                }).catch(() => {});
                newSpoofed++;
            }
            if (newSpoofed > 0) {
                const total = spoofedSet ? spoofedSet.size : newSpoofed;
                // src= which stream the spoofed DATERANGEs came from (primary vs a
                // committed backup player-type) — surfaces the stream-swap ad-ID
                // mixing limitation: a pod that spoofs across primary+backup shows
                // src changing mid-pod. pod-complete= whether this poll attached the
                // single video_ad_pod_complete (lets you confirm pod completion
                // explicitly instead of inferring it from the total/POD ratio).
                const src = (streamInfo && streamInfo.ActiveBackupPlayerType) || 'primary';
                notifyAdComplete.sessionAdsSpoofed = (notifyAdComplete.sessionAdsSpoofed || 0) + newSpoofed;
                tasLog('[AD DEBUG] Spoofed ad completion for ' + newSpoofed + ' new ad(s) (' + total + '/' + podLength + ' pod) ; roll: ' + firstRollType + ', src: ' + src + ', pod-complete: ' + (podCompleteSent ? 'yes' : 'no') + ' [worker: ' + notifyAdComplete.sessionAdsSpoofed + ' ads spoofed]');
            }
        } catch (err) {
            tasLog('[AD DEBUG] Ad completion spoof failed: ' + err.message);
        }
    }
    function getMatchedAdSignifiers(textStr) {
        return AdSignifiers.filter((s) => textStr.includes(s));
    }
    // Remove ad segments from an m3u8 playlist and cache their URLs for replacement
    function hlsByteRange(length, offset) {
        const start = Number(offset);
        const end = start + Number(length) - 1;
        return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end >= start
            ? { start, end } : null;
    }
    function getHlsSegments(lines) {
        const segments = new Map();
        let extinfIndex = -1, rangeIndex = -1, previousRange = null, previousUrl;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.startsWith('#EXTINF:')) {
                // An unfinished segment must not donate its tags or offset to the next one.
                if (extinfIndex !== -1) {
                    rangeIndex = -1;
                    previousRange = null;
                }
                extinfIndex = i;
            } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
                rangeIndex = i;
            } else if (line && !line.startsWith('#')) {
                let range = null;
                if (extinfIndex !== -1) {
                    const match = rangeIndex === -1 ? null : lines[rangeIndex].trim().match(/^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?$/);
                    if (match) {
                        const offset = match[2] ?? (previousRange && previousUrl === line ? previousRange.end + 1 : undefined);
                        range = hlsByteRange(match[1], offset);
                    }
                    segments.set(extinfIndex, { url: line, uriIndex: i, rangeIndex, range });
                }
                previousRange = range;
                previousUrl = line;
                extinfIndex = -1;
                rangeIndex = -1;
            }
        }
        return segments;
    }
    function adSegmentKey(url, range) {
        return range ? url + '\n' + range.start + '-' + range.end : url;
    }
    function hasCachedAdSegment(url, input, options) {
        if (AdSegmentCache.has(url)) return true;
        const headers = options?.headers ?? (input instanceof Request ? input.headers : null);
        if (!headers) return false;
        const range = /^bytes=(\d+)-(\d+)$/i.exec(new Headers(headers).get('Range')?.trim());
        return !!range && AdSegmentCache.has(adSegmentKey(url, { start: Number(range[1]), end: Number(range[2]) }));
    }
    function getInlineAdSegmentKey(line, url) {
        const part = /[,:]BYTERANGE="(\d+)(?:@(\d+))?"/.exec(line);
        const offset = /[,:]BYTERANGE-START=(\d+)/.exec(line);
        const length = /[,:]BYTERANGE-LENGTH=(\d+)/.exec(line);
        const range = part ? hlsByteRange(part[1], part[2])
            : offset && length ? hlsByteRange(length[1], offset[1]) : null;
        // Open-ended hints or unresolved offsets must not cache the entire resource.
        if (!range && (part || offset || length)) return null;
        return adSegmentKey(url, range);
    }
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        // Recovery segments older than this are never replayed. Segment URLs expire server-side, and
        // the cache is only refilled by break polls that still carry a live segment — so a break where
        // every segment is an ad leaves the previous break's cache in place. Field log from a
        // comparable fork: segments cached 4.7 h earlier answered 403 per segment, the player showed
        // Error #2000, and the error-recovery reloads replayed the same dead segments.
        // 30s mirrors that fork's validated value; AdSegmentCache prunes at a 120s TTL, which is the
        // alternative bound if this turns out to drop still-valid segments late in a long break.
        // A cache with no recorded fill time (0) counts as stale: every fill site stamps it, so an
        // unstamped cache means the age is unknown and must not be served.
        const RecoveryCacheMaxAgeMs = 30000;
        let hasStrippedAdSegments = false;
        let inCueOut = false;
        const liveSegments = [];
        let segmentNumber = -1;
        const lines = textStr.split(/\r?\n/);
        const segments = getHlsSegments(lines);
        const newAdUrl = 'https://twitch.tv';
        // Log ad tracking attribute names once per stream (helps identify new beacons)
        if (!streamInfo.HasLoggedAdAttributes) {
            const adAttrs = textStr.match(/X-TV-TWITCH-AD[A-Z-]*(?==")/g);
            if (adAttrs && adAttrs.length > 0) {
                streamInfo.HasLoggedAdAttributes = true;
                tasLog('[AD DEBUG] Ad tracking attributes seen: ' + [...new Set(adAttrs)].join(', '));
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
                tasLog('[AD DEBUG] Potential ad markers seen but not in AdSignifiers: ' + unknown.join(', ') + ' (candidates for future inclusion)');
            }
        }
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            if (line.startsWith('#EXTINF')) segmentNumber++;
            // Track SCTE-35 CUE-OUT/CUE-IN ad boundaries
            if (line.includes('EXT-X-CUE-OUT')) {
                if (!inCueOut) {
                    tasLog('[AD DEBUG] SCTE-35 CUE-OUT — ad boundary entered');
                }
                inCueOut = true;
            } else if (line.includes('EXT-X-CUE-IN')) {
                if (inCueOut) {
                    tasLog('[AD DEBUG] SCTE-35 CUE-IN — ad boundary exited');
                }
                inCueOut = false;
            }
            // Remove tracking urls which appear in the overlay UI
            lines[i] = line.replaceAll(TwitchAdUrlRewriteRegex, `$1${newAdUrl}$2`);
            const isLiveSegment = line.includes(',live');
            const segment = segments.get(i);
            const key = segment && (segment.rangeIndex === -1 || segment.range) ? adSegmentKey(segment.url, segment.range) : null;
            if (key && (!isLiveSegment || stripAllSegments || AllSegmentsAreAdSegments || inCueOut)) {
                if (!AdSegmentCache.has(key)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(key, Date.now());
                hasStrippedAdSegments = true;
            } else if (key && AdSegmentURLPatterns.some((p) => segment.url.includes(p))) {
                tasLog('[AD DEBUG] Ad segment detected via URL pattern: ' + segment.url);
                AdSegmentCache.set(key, Date.now());
                hasStrippedAdSegments = true;
                streamInfo.NumStrippedAdSegments++;
            } else if (key && isLiveSegment) {
                liveSegments.push({ ...segment, extinf: line, number: segmentNumber, index: i });
            } else if (line.startsWith('#EXT-X-PART:')) {
                // LL-HLS part: URI is inline as an attribute. Strip if it matches a known
                // ad URL (already in cache from a parallel EXTINF strip, or matches a URL pattern).
                // Without this, the player may use the parts path to fetch ad media via low-latency.
                const partUriMatch = line.match(UriAttributeRegex);
                const partUri = partUriMatch ? partUriMatch[1] : '';
                const partKey = partUri && getInlineAdSegmentKey(line, partUri);
                if (partUri && (AdSegmentCache.has(partKey) || AdSegmentURLPatterns.some((p) => partUri.includes(p)))) {
                    if (partKey) AdSegmentCache.set(partKey, Date.now());
                    lines[i] = '';
                    hasStrippedAdSegments = true;
                }
            } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:') || line.startsWith('#EXT-X-PRELOAD-HINT:')) {
                // LL-HLS prefetch/preload hints can point at upcoming ad segments before any
                // EXTINF line or ad signifier has materialized in the playlist. If we only
                // strip prefetch hints AFTER hasStrippedAdSegments is set, the first poll of
                // an ad break can leak a prefetch hint pointing at an ad URL — the player
                // then pre-fetches ad media via the LL-HLS path before our usual strip catches
                // up, producing an ad flash. Detect the ad URL here so hasStrippedAdSegments
                // flips on the first poll and the post-loop unconditional prefetch strip fires.
                // Ported from TTV-AB 52b41b4.
                // Format: '#EXT-X-TWITCH-PREFETCH:https://url/here.ts' (raw URL after the colon)
                //     or: '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="url"' (URI attribute)
                let hintUrl = '';
                if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    hintUrl = line.substring('#EXT-X-TWITCH-PREFETCH:'.length).trim();
                } else {
                    const hintMatch = line.match(/URI="([^"]+)"/);
                    hintUrl = hintMatch ? hintMatch[1] : '';
                }
                const hintKey = hintUrl && getInlineAdSegmentKey(line, hintUrl);
                if (hintUrl && (AdSegmentCache.has(hintKey) || AdSegmentURLPatterns.some((p) => hintUrl.includes(p)))) {
                    if (hintKey) AdSegmentCache.set(hintKey, Date.now());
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
        // Keep a contiguous run: removed ads still occupy sequence numbers in the source.
        if (liveSegments.length > 0) {
            let first = liveSegments.length - 1;
            while (first > 0 && liveSegments[first].number === liveSegments[first - 1].number + 1) first--;
            streamInfo.RecoverySegments = liveSegments.slice(Math.max(first, liveSegments.length - 6));
            streamInfo.RecoverySegmentsAt = Date.now();
            const start = streamInfo.RecoverySegments[0];
            const end = streamInfo.RecoverySegments[streamInfo.RecoverySegments.length - 1];
            const seq = Number((textStr.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0);
            streamInfo.RecoveryStartSeq = seq + start.number;
            // Cache the original metadata too. A later ad playlist can use different
            // encryption keys, init maps and discontinuity counters than this content.
            let bodyStart = start.index;
            while (bodyStart > 0 && (lines[bodyStart - 1].startsWith('#') || !lines[bodyStart - 1].trim())) bodyStart--;
            const before = lines.slice(0, bodyStart);
            const headers = lines.filter(line => /^#EXTM3U$|^#EXT-X-(?:VERSION|TARGETDURATION|INDEPENDENT-SEGMENTS)(?::|$)/.test(line));
            const discontinuitySeq = Number((textStr.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [])[1] || 0)
                + before.filter(line => line === '#EXT-X-DISCONTINUITY').length;
            headers.push('#EXT-X-MEDIA-SEQUENCE:' + streamInfo.RecoveryStartSeq, '#EXT-X-DISCONTINUITY-SEQUENCE:' + discontinuitySeq);
            for (const tag of ['#EXT-X-KEY:', '#EXT-X-MAP:']) {
                const active = lines.slice(0, start.index).filter(line => line.startsWith(tag)).pop();
                if (active) headers.push(active);
            }
            // The first retained segment may have inherited its offset from a discarded segment.
            const explicitRanges = new Map(streamInfo.RecoverySegments.filter(segment => segment.range).map(({ rangeIndex, range }) =>
                [rangeIndex, '#EXT-X-BYTERANGE:' + (range.end - range.start + 1) + '@' + range.start]));
            const body = lines.slice(bodyStart, end.uriIndex + 1).map((line, index) => explicitRanges.get(bodyStart + index) ?? line).filter(line =>
                (line.trim() && !line.startsWith('#')) || /^#EXTINF:|^#EXT-X-(?:KEY|MAP|PROGRAM-DATE-TIME|BYTERANGE|DISCONTINUITY|GAP)(?::|$)/.test(line));
            streamInfo.RecoveryM3U8 = [...headers, ...body].join('\n');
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
            if (streamInfo.LastCleanNativeM3U8 && snapshotAge <= 1500 && !recentReloadReentry && !hasAdTags(streamInfo.LastCleanNativeM3U8)) {
                tasLog('[AD DEBUG] All segments stripped — reusing last clean native playlist (' + snapshotAge + 'ms old)');
                streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
                return streamInfo.LastCleanNativeM3U8;
            }
            // Never replay a cache that is too old. The full-playlist snapshot above is already bounded
            // by its 1500ms freshness check; this per-segment fallback had no bound at all, so a cache
            // left behind by an earlier break kept being replayed hours later (see RecoveryCacheMaxAgeMs).
            const recoveryAgeMs = Date.now() - (streamInfo.RecoverySegmentsAt || 0);
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0 && recoveryAgeMs > RecoveryCacheMaxAgeMs) {
                tasLog('[AD DEBUG] Recovery segments are ' + Math.round(recoveryAgeMs / 1000) + 's old — not replaying them (segments that old no longer load)');
                streamInfo.RecoverySegments = [];
                streamInfo.RecoveryStartSeq = undefined;
            }
            // Fallback: per-segment recovery cache (existing behavior)
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0) {
                tasLog('[AD DEBUG] All segments stripped — restoring ' + streamInfo.RecoverySegments.length + ' recovery segments');
                // Replace the ad media section instead of appending cached content after it.
                // Otherwise each retained ad entry shifts the cached segment's sequence number.
                const recovery = streamInfo.RecoveryM3U8 || [
                    ...lines.filter(line => /^#EXTM3U$|^#EXT-X-(?:VERSION|TARGETDURATION)(?::|$)/.test(line)),
                    '#EXT-X-MEDIA-SEQUENCE:' + (streamInfo.RecoveryStartSeq || 0),
                    ...streamInfo.RecoverySegments.flatMap(segment => [segment.extinf, segment.url])
                ].join('\n');
                lines.splice(0, lines.length, ...recovery.split('\n'));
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
                if (value < now - 120000) {
                    map.delete(key);
                }
            });
            // Bound the cache to prevent unbounded growth on long sessions. Each entry is
            // a URL string + Date.now() timestamp (~200-300 bytes); over a multi-hour session
            // with frequent ad breaks, the Map can reach MB-scale. When size > 1000, evict
            // the oldest 200 entries (Map iteration order is insertion order, so FIFO).
            // Old ad URLs are unlikely to be requested again; if they are, they'll be
            // re-cached via the strip path normally.
            if (AdSegmentCache.size > 1000) {
                let evicted = 0;
                for (const url of AdSegmentCache.keys()) {
                    AdSegmentCache.delete(url);
                    if (++evicted >= 200) break;
                }
                if (!streamInfo.LoggedAdCacheSize1k) {
                    streamInfo.LoggedAdCacheSize1k = true;
                    tasLog('[AD DEBUG] AdSegmentCache exceeded 1000 entries — evicted oldest ' + evicted + ' (now ' + AdSegmentCache.size + ')');
                }
            }
        }
        return lines.join('\n');
    }
    // Find the closest matching stream URL for a given resolution from a master m3u8
    // Video codec family from an m3u8 CODECS attribute. Returns 'unknown' for a missing or
    // unrecognised attribute rather than throwing — a variant without CODECS used to blow up
    // the raw .startsWith() checks below and hang the master-playlist fetch. Ported from
    // testing v674. Serialized into the worker blob — must not reference outer-scope variables.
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
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo, streamInfo) {
        const encodingsLines = encodingsM3u8.split(/\r?\n/);
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        const targetFamily = videoCodecFamily(resolutionInfo.Codecs);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        let unknownClosestUrl = null;
        let unknownClosestDifference = Infinity;
        let fallbackClosestUrl = null;
        let fallbackClosestDifference = Infinity;
        for (let i = 0; i < encodingsLines.length - 1; i++) {
            const nextLine = encodingsLines[i + 1]?.trim();
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                const family = videoCodecFamily(attributes['CODECS']);
                const knownSameFamily = targetFamily === 'unknown' || (family === targetFamily && family !== 'unknown');
                const unknownFamily = family === 'unknown';
                if (resolution) {
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (knownSameFamily) {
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
        const sameFamilyPick = matchedResolutionUrl || closestResolutionUrl;
        if (sameFamilyPick) {
            return sameFamilyPick;
        }
        if (unknownClosestUrl) {
            if (streamInfo && !streamInfo.LoggedCodecUnknownThisBreak) {
                streamInfo.LoggedCodecUnknownThisBreak = true;
                tasLog('[AD DEBUG] Backup selection codec unverified: no ' + targetFamily + ' variant in backup master for ' + resolutionInfo.Resolution + ' (' + (resolutionInfo.Codecs || 'no CODECS') + ') — using a variant with no recognisable video codec (codec unconfirmed on splice)');
            }
            return unknownClosestUrl;
        }
        if (fallbackClosestUrl && streamInfo && !streamInfo.LoggedCodecMismatchThisBreak) {
            streamInfo.LoggedCodecMismatchThisBreak = true;
            tasLog('[AD DEBUG] Backup selection codec mismatch: no ' + targetFamily + ' variant in backup master for ' + resolutionInfo.Resolution + ' (' + (resolutionInfo.Codecs || 'no CODECS') + ') — falling back cross-family (error-4000 risk on splice)');
        }
        return fallbackClosestUrl;
    }
    // processM3U8 passes a live media playlist that no parsed master registered through unfiltered,
    // ads included. That happens when the registration was lost or the master was never seen (Helli24
    // field log: "ADS NOT BLOCKED" with 0 tracked variant URLs). One player reload requests the master
    // again through hookWorkerFetch, which registers the stream. Limits: one reload per 30s and two per
    // 10 minutes, then one "giving up" line per 10 minutes. VOD and picture-by-picture playlists are
    // ignored. Returns null or { reload, log }.
    function planUntrackedAdReload(url, textStr, now) {
        if (!UntrackedReload || !textStr || !textStr.includes('#EXTINF')) return null;
        if (textStr.includes('#EXT-X-ENDLIST') || textStr.includes('#EXT-X-PLAYLIST-TYPE:')) return null;
        if (PictureByPicturePlaylists.has(url) || !hasAdTags(textStr)) return null;
        while (UntrackedAdReloads.length > 0 && now - UntrackedAdReloads[0] > 600000) {
            UntrackedAdReloads.shift();
        }
        if (UntrackedAdReloads.length > 0 && now - UntrackedAdReloads[UntrackedAdReloads.length - 1] < 30000) return null;
        if (UntrackedAdReloads.length >= 2) {
            if (now - UntrackedAdReloadGaveUpAt < 600000) return null;
            UntrackedAdReloadGaveUpAt = now;
            return { reload: false, log: '[AD DEBUG] Unregistered playlist still carries ads after 2 player reloads in 10 minutes — ads are not blocked, refresh the tab' };
        }
        UntrackedAdReloads.push(now);
        return { reload: true, log: '[AD DEBUG] Unregistered playlist carries ads — reloading the player so the stream is registered again (' + UntrackedAdReloads.length + '/2 in 10 minutes)' };
    }
    // Core ad-blocking logic: detect ads in m3u8, fetch backup streams, strip ad segments
    function processM3U8(url, textStr, realFetch, requestId = 0, requestedStream = StreamInfosByUrl[url]) {
        const streamInfo = requestedStream;
        if (!streamInfo) {
            const untracked = planUntrackedAdReload(url, textStr, Date.now());
            if (untracked) {
                console.log(untracked.log);
                if (untracked.reload) postMessage({ key: 'ReloadPlayer', kind: 'untracked-ads' });
            }
            return Promise.resolve(textStr);
        }
        const process = async () => {
            if (StreamInfos[streamInfo.ChannelName] !== streamInfo || ActiveStreamInfo !== streamInfo) {
                return stripAdSegments(textStr, false, streamInfo);
            }
            if (requestId && requestId < (streamInfo.LastPlaylistRequest.get(url) || 0)) {
                return streamInfo.LastProcessedPlaylist.get(url);
            }
            const result = await processStreamPlaylist(url, textStr, realFetch, streamInfo);
            streamInfo.LastPlaylistRequest.set(url, requestId);
            streamInfo.LastProcessedPlaylist.set(url, result);
            return result;
        };
        // A failed poll must reject its caller without preventing later polls from running.
        const task = streamInfo.ProcessingQueue.then(process, process);
        streamInfo.ProcessingQueue = task;
        return task;
    }
    function postStreamMessage(streamInfo, message) {
        if (StreamInfos[streamInfo.ChannelName] === streamInfo && ActiveStreamInfo === streamInfo) {
            postMessage({ ...message, channelName: streamInfo.ChannelName, sessionId: streamInfo.SessionId });
        }
    }
    function resetAdEndTracking(streamInfo) {
        streamInfo.PendingAdEndAt = 0;
        streamInfo.LastCandidateCleanAt = 0;
        streamInfo.LastCleanSequence = null;
        streamInfo.LastCleanSignature = null;
        streamInfo.HasAdvancedCleanPlaylist = false;
        streamInfo.AdEndBounceCount = 0;
    }
    function triggerEarlyReloadIfNeeded(streamInfo, sticky = false) {
        const recoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;
        const maxEarlyReloads = recoveryThin ? Math.max(2, streamInfo.PodLength || 1) : Math.max(1, streamInfo.PodLength || 1);
        const effectiveThreshold = recoveryThin ? 1 : EarlyReloadPollThreshold;
        const due = EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= effectiveThreshold && !streamInfo.EarlyReloadTriggered && (streamInfo.EarlyReloadCount || 0) < maxEarlyReloads;
        // A reload gets a new session, and while every backup type carries ads that only starts another preroll.
        if (due && streamInfo.AllBackupsAdLaden) {
            if (!streamInfo.LoggedEarlyReloadSkipThisBreak) {
                streamInfo.LoggedEarlyReloadSkipThisBreak = true;
                tasLog('[AD DEBUG] Early reload skipped — every backup type carries ads, waiting for a clean backup or the end of the break');
            }
            return;
        }
        if (due) {
            streamInfo.EarlyReloadTriggered = true;
            streamInfo.EarlyReloadAwaitingResult = true;
            streamInfo.EarlyReloadCount = (streamInfo.EarlyReloadCount || 0) + 1;
            streamInfo.EarlyReloadAtPoll = streamInfo.TotalAllStrippedPolls || streamInfo.ConsecutiveAllStrippedPolls;
            const reason = recoveryThin ? ' (thin recovery cache: ' + (streamInfo.RecoverySegments?.length || 0) + ' segments)' : '';
            tasLog('[AD DEBUG] Early reload triggered' + (sticky ? ' (sticky path)' : '') + ': ' + streamInfo.ConsecutiveAllStrippedPolls + ' consecutive all-stripped polls' + reason + ' [' + streamInfo.EarlyReloadCount + '/' + maxEarlyReloads + ']');
            postStreamMessage(streamInfo, { key: 'ReloadPlayer', kind: 'early' });
        }
    }
    async function processStreamPlaylist(url, textStr, realFetch, streamInfo) {
        if (!streamInfo) {
            return textStr;
        }
        streamInfo.LastSeenAt = Date.now();
        if (HasTriggeredPlayerReload) {
            HasTriggeredPlayerReload = false;
            streamInfo.LastPlayerReload = Date.now();
        }
        // Detection diagnostic: if Twitch shuts a stream down (anti-ad-block detection
        // response observed in field reports), the m3u8 transitions to a stream-end shape
        // — `EXT-X-ENDLIST` present and no `#EXTINF:` segment lines. Log once per stream
        // session so users / bug reporters can include the transition timestamp in repros.
        if (!streamInfo.LoggedOfflineTransition && textStr.includes('#EXT-X-ENDLIST') && !textStr.includes('#EXTINF:')) {
            streamInfo.LoggedOfflineTransition = true;
            tasLog('[AD DEBUG] Stream ended / offline shape detected — m3u8 has #EXT-X-ENDLIST with no segments. Possible Twitch detection response, broadcaster ended stream, or natural end-of-broadcast');
        }
        if (!streamInfo.HasCheckedUnknownTags) {
            streamInfo.HasCheckedUnknownTags = true;
            const unknownAdTags = textStr.match(/#EXT[^:\n]*(?:ad|cue|scte|sponsor)[^:\n]*/gi);
            if (unknownAdTags) {
                const unknown = unknownAdTags.filter(t => !AdSignifiers.some(s => s && t.includes(s)));
                if (unknown.length > 0) {
                    tasLog('[AD DEBUG] Unknown ad-related tags found: ' + [...new Set(unknown)].join(', '));
                }
            }
        }
        const haveAdTags = hasAdTags(textStr) || SimulatedAdsDepth > 0;
        // Cache the clean main stream m3u8 for all-stripped recovery fallback.
        // Updated during non-ad polls (outside of any ad break), so by the time an ad
        // break starts, streamInfo.LastCleanNativeM3U8 holds a snapshot ~1-2 seconds old
        // with several live segments. When heavy SSAI breaks leave the main playlist
        // entirely stripped, stripAdSegments replays this snapshot instead of the thin
        // RecoverySegments array — typically gives the player 4-6 live segments of
        // content to chew on vs the 1-2 cached individual segments.
        // Mirrors TTV-AB src/modules/processor.ts:733-736.
        if (!haveAdTags && !streamInfo.IsShowingAd && textStr.indexOf('#EXTINF') !== -1) {
            streamInfo.LastCleanNativeM3U8 = textStr;
            streamInfo.LastCleanNativePlaylistAt = Date.now();
        }
        if (haveAdTags) {
            // Bounce-tolerant reset: keep PendingAdEndAt alive across short flips back to ad-marked
            // so the slow-path max-wait gate can still fire when bouncing markers prevent
            // CleanPlaylistCount from reaching threshold. Mirrors TTV-AB v6.6.7 #1.
            const adEndStalenessMs = 12000;
            if (streamInfo.PendingAdEndAt && (Date.now() - streamInfo.LastCandidateCleanAt) < adEndStalenessMs) {
                streamInfo.AdEndBounceCount = (streamInfo.AdEndBounceCount || 0) + 1;
            } else {
                resetAdEndTracking(streamInfo);
            }
            streamInfo.CleanPlaylistCount = 0;
            streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
            if (!streamInfo.IsShowingAd) {
                streamInfo.IsShowingAd = true;
                streamInfo.AdBreakStartedAt = Date.now();
                const podLengthMatch = textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/);
                const podLength = podLengthMatch ? parseInt(podLengthMatch[1], 10) : 1;
                // Reset early-reload state for new ad break; allow up to one early reload per ad in pod
                streamInfo.PodLength = podLength;
                streamInfo.EarlyReloadTriggered = false;
                streamInfo.EarlyReloadCount = 0;
                streamInfo.EarlyReloadAtPoll = 0;
                // Track high-confidence ad markers to distinguish real ads from false-positive signifier matches
                streamInfo.HasConfirmedAdAttrs = textStr.includes('X-TV-TWITCH-AD-AD-SESSION-ID') || textStr.includes('X-TV-TWITCH-AD-RADS-TOKEN');
                streamInfo.CycleRescuedThisBreak = false;
                streamInfo.LastCommittedBackupPlayerType = null;
                streamInfo.FreezeStartedAt = 0;
                streamInfo.CsaiOnlyThisBreak = false;// Reset sticky CSAI flag for new break
                streamInfo.AllBackupsAdLaden = false;// a search still in flight from the previous break must not carry this over
                tasLog('[AD DEBUG] Ad detected — type: ' + (streamInfo.IsMidroll ? 'midroll' : 'preroll') + ', channel: ' + streamInfo.ChannelName + ', pod: ' + podLength + ' ad(s) (~' + (podLength * 30) + 's expected), signifiers: ' + getMatchedAdSignifiers(textStr).join(', '));
                postStreamMessage(streamInfo, {
                    key: 'UpdateAdBlockBanner',
                    isMidroll: streamInfo.IsMidroll,
                    hasAds: streamInfo.IsShowingAd,
                    isStrippingAdSegments: false
                });
            }
            // Spoof ad-completion every ad-laden poll (not just break-start). Twitch
            // discloses each ad's DATERANGE only as that ad starts, so multi-ad pods
            // surface one ad per poll — notifyAdComplete dedups via SpoofedAdIds so
            // each ad is spoofed once across the break (full N/N coverage).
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
                return stripAdSegments(textStr, false, streamInfo);
            }
            // AV1 parity: v68.5.0 added AV1 ('av0*') to the ModifiedM3U8 build on the master
            // side, but this media-playlist trigger still only matched hev/hvc — so a
            // native-AV1 stream built the AVC swap and then never reloaded onto it, playing
            // AV1 straight into the strip path. Ported from testing v674.
            const currentCodecFamily = videoCodecFamily(currentResolution.Codecs);
            const isEnhanced = currentCodecFamily === 'hevc' || currentCodecFamily === 'av1';
            // Post-ad reload-loop guard: at end of break, IsUsingModifiedM3U8 is reset to false.
            // If post-ad continuation markers arrive within ~8s, the next ad-detect fires the
            // HEVC reload AGAIN because the !IsUsingModifiedM3U8 condition is satisfied — causing
            // a redundant player teardown/rebuild cycle ~seconds after the previous reload
            // already settled. Skip the reload if we just reloaded recently; the backup-stream
            // path will handle this break instead.
            const postAdReentryGuardMs = 8000;
            const recentlyReloaded = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < postAdReentryGuardMs;
            if (((isEnhanced && !SkipPlayerReloadOnHevc) || AlwaysReloadPlayerOnAd) && streamInfo.ModifiedM3U8 && !streamInfo.IsUsingModifiedM3U8 && !recentlyReloaded) {
                streamInfo.IsUsingModifiedM3U8 = true;
                streamInfo.LastPlayerReload = Date.now();
                postStreamMessage(streamInfo, {
                    key: 'ReloadPlayer'
                });
            }
            // Sticky CSAI fast path: if a prior poll in THIS break already confirmed the break
            // is CSAI-only (all segments live on poll 1), stay on the fast path for the rest
            // of the break. stripAdSegments still handles any real EXTINF ad segments that
            // show up on later polls (they get cached and the fetch hook returns BLANK_MP4),
            // so ads are blocked even without the backup switch. Skipping backup search for
            // the whole CSAI break saves ~20 wasted fetches per break — the backup wouldn't
            // help anyway since every player type has the same CSAI ads. Flag is cleared
            // only at break end (IsShowingAd=false path).
            // Sticky CSAI escape hatch (PreferLowQualityBackup): if the sticky path has
            // been stuck in all-stripped state for too long (~8s), fall through to backup
            // search. Gives heavy-SSAI channels a way out of the sticky freeze by trying
            // Source backups + autoplay fallback instead of sitting in recovery loop.
            if (PreferLowQualityBackup && streamInfo.CsaiOnlyThisBreak && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= 4) {
                const stuckPolls = streamInfo.ConsecutiveAllStrippedPolls;
                const recoveryCacheSize = streamInfo.RecoverySegments?.length || 0;
                const earlyReloadInfo = (streamInfo.EarlyReloadCount || 0) + '/' + Math.max(1, streamInfo.PodLength || 1);
                tasLog('[AD DEBUG] Sticky CSAI escape hatch — stuck ' + stuckPolls + ' polls (~' + (stuckPolls * 2) + 's), EarlyReloadCount=' + earlyReloadInfo + ', recovery cache=' + recoveryCacheSize + ' segments, falling through to backup search');
                streamInfo.CsaiOnlyThisBreak = false;
                streamInfo.EscapeHatchFired = true;
            }
            if (streamInfo.CsaiOnlyThisBreak && !streamInfo.IsUsingModifiedM3U8) {
                if (IsAdStrippingEnabled) {
                    textStr = stripAdSegments(textStr, false, streamInfo);
                }
                // This path returns before backup search, so it checks the shared reload budget here.
                if (streamInfo.EarlyReloadAwaitingResult) {
                    streamInfo.EarlyReloadAwaitingResult = false;
                    tasLog('[AD DEBUG] Early reload result (sticky path): still ads — continuing recovery loop');
                    streamInfo.EarlyReloadTriggered = false;
                }
                triggerEarlyReloadIfNeeded(streamInfo, true);
                postStreamMessage(streamInfo, {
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
                streamInfo.CsaiOnlyThisBreak = true;// Mark break as confirmed CSAI so subsequent polls stay on the fast path
                tasLog('[AD DEBUG] CSAI fast path — all segments live, skipping backup search');
                if (IsAdStrippingEnabled) {
                    textStr = stripAdSegments(textStr, false, streamInfo);
                }
                postStreamMessage(streamInfo, {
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
            const backupSearchDeadline = backupSearchStart + BackupSearchTimeout;
            let backupColdTokenFetches = 0;// diag: cold-cache token round-trips this backup search (0 = warm — encodings cache hit)
            let backupPlayerType = null;
            let backupM3u8 = null;
            let fallbackM3u8 = null;
            let startIndex = 0;
            let isDoingMinimalRequests = false;
            if (streamInfo.LastPlayerReload > Date.now() - PlayerReloadMinimalRequestsTime) {
                // When doing player reload there are a lot of requests which causes the backup stream to load in slow. Briefly prefer using a single version to prevent long delays
                // Probe from the top of playerTypesToTry: after the reorders below, the pinned or fast-autoplay type is first.
                isDoingMinimalRequests = true;
            }
            // Try pinned backup player type first if available
            // When PreferLowQualityBackup is enabled, append 'autoplay' (360p) as a last-resort
            // fallback — mirrors pixeltris's original behavior. Source backups are tried first;
            // autoplay only kicks in when they're all ad-laden. Keeps Source quality when
            // available while guaranteeing a clean backup for heavy SSAI breaks.
            const playerTypesToTry = PreferLowQualityBackup ? [...BackupPlayerTypes, 'autoplay'] : [...BackupPlayerTypes];
            if (streamInfo.PinnedBackupPlayerType) {
                const pinnedIndex = playerTypesToTry.indexOf(streamInfo.PinnedBackupPlayerType);
                if (pinnedIndex > 0) {
                    playerTypesToTry.splice(pinnedIndex, 1);
                    playerTypesToTry.unshift(streamInfo.PinnedBackupPlayerType);
                }
            }
            // FastAutoplayFirstTry: when the immediately prior break committed autoplay via
            // PreferLowQualityBackup escape hatch (all 4 Source types contaminated), this
            // channel is currently SSAI-uniform — Source-tier probes are wasted ~1.5s of
            // buffering. Try autoplay first instead. If autoplay is contaminated this time,
            // iteration falls through to the rest of playerTypesToTry as normal. If a
            // Source-tier type wins (channel recovered), the "Source committed" branch
            // below resets LastBreakUsedEscapeHatch so the next break does normal iteration.
            // Default on as of v67.1.0. Opt-out via twitchAdSolutions_fastAutoplayFirstTry=false.
            //
            // Periodic re-probe: every Nth consecutive fast-autoplay win, force a full
            // Source-tier probe to catch channel recovery (e.g., Twitch reverses universal
            // CSAI delivery). Without this, once a channel hits fast-autoplay it stays on
            // 360p for the entire session — Source-tier is never re-tested so we'd miss
            // a Source-clean break. Costs ~1.5-2s of probe-loop once every N breaks; N=5
            // means ~25-50min between re-probes at typical break density.
            if (FastAutoplayFirstTry && streamInfo.LastBreakUsedEscapeHatch && PreferLowQualityBackup) {
                const FastAutoplayReprobeInterval = 5;
                const consecutive = streamInfo.FastAutoplayConsecutive || 0;
                if (consecutive >= FastAutoplayReprobeInterval) {
                    // Re-probe: skip the autoplay reorder this break — let Source-tier be
                    // tested. Reset counter; if Source-tier still all ad-laden, the autoplay
                    // commit path below will set LastBreakUsedEscapeHatch=true again and the
                    // cycle resumes. If Source-tier wins, LastBreakUsedEscapeHatch clears.
                    streamInfo.FastAutoplayConsecutive = 0;
                    if (!streamInfo.LoggedFastAutoplayReprobeThisBreak) {
                        streamInfo.LoggedFastAutoplayReprobeThisBreak = true;
                        tasLog('[AD DEBUG] Fast-autoplay re-probe — testing Source-tier after ' + consecutive + ' consecutive fast-autoplay breaks (channel-recovery check)');
                    }
                } else {
                    const autoplayIdx = playerTypesToTry.indexOf('autoplay');
                    if (autoplayIdx > 0) {
                        playerTypesToTry.splice(autoplayIdx, 1);
                        playerTypesToTry.unshift('autoplay');
                        if (!streamInfo.LoggedFastAutoplayThisBreak) {
                            streamInfo.LoggedFastAutoplayThisBreak = true;
                            tasLog('[AD DEBUG] Fast-autoplay first-try — prior break exhausted Source-tier; probing autoplay first');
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
            if (streamInfo.LoggedBackupAdsByType && streamInfo.LoggedBackupAdsByType.size > 0) {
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
                        tasLog('[AD DEBUG] Contamination-aware reorder — trying [' + clean.join(', ') + '] before known-contaminated [' + contam.join(', ') + ']');
                    }
                }
            }
            // A clean active backup is probed first and kept while it stays clean. Otherwise the fast-autoplay
            // reorder replaces a clean Source backup with 360p on the next poll (Helli24 field log).
            if (streamInfo.ActiveBackupPlayerType && streamInfo.ActiveBackupWasClean) {
                const activeIndex = playerTypesToTry.indexOf(streamInfo.ActiveBackupPlayerType);
                if (activeIndex > 0) {
                    playerTypesToTry.splice(activeIndex, 1);
                    playerTypesToTry.unshift(streamInfo.ActiveBackupPlayerType);
                }
            }
            let activeResortM3u8 = null;
            for (let playerTypeIndex = startIndex; !backupM3u8 && playerTypeIndex < playerTypesToTry.length && Date.now() < backupSearchDeadline && Date.now() >= streamInfo.BackupRetryAt; playerTypeIndex++) {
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
                let keepAdLadenSession = false;
                for (let i = 0; i < 2 && Date.now() < backupSearchDeadline; i++) {
                    // This caches the m3u8 if it doesn't have ads. If the already existing cache has ads it fetches a new version (second loop)
                    let isFreshM3u8 = false;
                    let encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType];
                    if (!encodingsM3u8) {
                        isFreshM3u8 = true;
                        backupColdTokenFetches++;
                        try {
                            postStreamMessage(streamInfo, { key: 'TASDiagnostic', event: 'backup-attempt', playerType: realPlayerType });
                            const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, realPlayerType, Math.min(BackupRequestTimeout, backupSearchDeadline - Date.now()));
                            if (accessTokenResponse.status === 200) {
                                const accessToken = await accessTokenResponse.json();
                                // Twitch returns streamPlaybackAccessToken in two observed shapes:
                                //   { data: { streamPlaybackAccessToken: {...} } } (most player types)
                                //   { streamPlaybackAccessToken: {...} } (flatter, observed for 'embed')
                                // Accept either. Field-observed silently dropping embed backup otherwise.
                                const spat = accessToken?.data?.streamPlaybackAccessToken || accessToken?.streamPlaybackAccessToken;
                                if (!spat) {
                                    const errInfo = accessToken?.errors ? ' errors: ' + JSON.stringify(accessToken.errors).substring(0, 300) : '';
                                    tasLog('[AD DEBUG] GQL response missing streamPlaybackAccessToken for ' + realPlayerType + '. Response keys: ' + JSON.stringify(Object.keys(accessToken || {})) + errInfo);
                                    streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                                    streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                                    if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                        streamInfo.LoggedTokenFailureStreak = true;
                                        tasLog('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                                    }
                                    continue;
                                }
                                const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                                urlInfo.searchParams.set('sig', spat.signature);
                                urlInfo.searchParams.set('token', spat.value);
                                const encodingsM3u8Response = await fetchPlaylist(urlInfo.href, realFetch, Math.min(BackupRequestTimeout, backupSearchDeadline - Date.now()));
                                if (encodingsM3u8Response) {
                                    encodingsM3u8 = streamInfo.BackupEncodingsM3U8Cache[playerType] = encodingsM3u8Response;
                                    delete streamInfo.BackupSessionAdSince[playerType];
                                    // Reset detection diagnostic counter on success — token fetched, m3u8 fetched.
                                    streamInfo.ConsecutiveTokenFetchFailures = 0;
                                    streamInfo.LoggedTokenFailureStreak = false;
                                } else {
                                    tasLog('[AD DEBUG] No valid backup master playlist for ' + realPlayerType);
                                }
                            } else {
                                let errorBody = '';
                                try { errorBody = ' — ' + (await accessTokenResponse.text()).substring(0, 200); } catch {}
                                tasLog('[AD DEBUG] Access token HTTP ' + accessTokenResponse.status + ' for ' + realPlayerType + (accessTokenResponse.status === 403 ? ' (integrity: ' + (ClientIntegrityHeader ? 'present' : 'missing') + ')' : '') + errorBody);
                                streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                                streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                                if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                    streamInfo.LoggedTokenFailureStreak = true;
                                    tasLog('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                                }
                            }
                        } catch (err) {
                            tasLog('[AD DEBUG] Access token failed for ' + realPlayerType + ': ' + err.message);
                            streamInfo.FailedBackupPlayerTypes.set(realPlayerType, Date.now());
                            streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                            if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                streamInfo.LoggedTokenFailureStreak = true;
                                tasLog('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                            }
                        }
                    }
                    if (encodingsM3u8) {
                        try {
                            const streamM3u8Url = getStreamUrlForResolution(encodingsM3u8, currentResolution, streamInfo);
                            const backupLines = encodingsM3u8.split(/\r?\n/);
                            const backupQuality = parseAttributes(backupLines[backupLines.indexOf(streamM3u8Url) - 1]).RESOLUTION || 'unknown';
                            const streamM3u8Response = await fetchPlaylist(streamM3u8Url, realFetch, Math.min(BackupRequestTimeout, backupSearchDeadline - Date.now()), true);
                            if (streamM3u8Response) {
                                const m3u8Text = streamM3u8Response;
                                if (m3u8Text) {
                                    if (playerType == FallbackPlayerType) {
                                        fallbackM3u8 = m3u8Text;
                                    }
                                    if (hasAdTags(m3u8Text)) {
                                        streamInfo.BackupSessionAdSince[playerType] ||= Date.now();
                                        if (playerType === streamInfo.ActiveBackupPlayerType) activeResortM3u8 = m3u8Text;
                                        // A new token would start a new session with its own preroll, so keep this one
                                        // until it has carried ads for BackupSessionMaxAdAgeMs.
                                        keepAdLadenSession = KeepBackupSessions && Date.now() - streamInfo.BackupSessionAdSince[playerType] < BackupSessionMaxAdAgeMs;
                                    } else {
                                        delete streamInfo.BackupSessionAdSince[playerType];
                                    }
                                    if ((!hasAdTags(m3u8Text) && (SimulatedAdsDepth == 0 || playerTypeIndex >= SimulatedAdsDepth - 1)) || (!fallbackM3u8 && playerTypeIndex >= playerTypesToTry.length - 1)) {
                                        if ((streamInfo.ConsecutiveAllStrippedPolls || 0) >= 1 && !hasAdTags(m3u8Text)) {
                                            const prevType = streamInfo.LastCommittedBackupPlayerType;
                                            if (prevType && prevType !== playerType) {
                                                tasLog('[AD DEBUG] Cycle switched to different clean type (' + playerType + ', was ' + prevType + ') during freeze — recovered without reload');
                                                // Only mark as cycle-rescued when we ACTUALLY switched player types.
                                                // Natural recovery (same type became clean) still needs the end-of-break
                                                // reload to refresh the player buffer — skipping it leaves the player
                                                // stuck with low buffer and the buffer monitor unable to recover.
                                                streamInfo.CycleRescuedThisBreak = true;
                                            } else {
                                                tasLog('[AD DEBUG] Same backup type (' + playerType + ') became clean during freeze — natural recovery');
                                            }
                                        }
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        postStreamMessage(streamInfo, { key: 'TASDiagnostic', event: 'backup-selected', playerType, quality: backupQuality, durationMs: Date.now() - backupSearchStart });
                                        break;
                                    }
                                    if (hasAdTags(m3u8Text)) {
                                        if (!streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType = new Set();
                                        if (!streamInfo.LoggedBackupAdsByType.has(playerType)) {
                                            streamInfo.LoggedBackupAdsByType.add(playerType);
                                            tasLog('[AD DEBUG] Backup stream (' + playerType + ') also has ads');
                                        }
                                    }
                                    // With a backup already active, an unchecked ad-laden pick would only switch between ad-laden
                                    // types (Helli24 field log: embed and mobile_web alternating every poll), so go on probing.
                                    if ((isFullyCachedPlayerType || isDoingMinimalRequests) && (!streamInfo.ActiveBackupPlayerType || !hasAdTags(m3u8Text))) {
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        postStreamMessage(streamInfo, { key: 'TASDiagnostic', event: 'backup-selected', playerType, quality: backupQuality, durationMs: Date.now() - backupSearchStart });
                                        break;
                                    }
                                    // Cycle through all player types looking for a clean backup. Only commit
                                    // an ad-laden backup as a last resort when we've exhausted all options.
                                    // PR #89 previously committed the first ad-laden type immediately — that
                                    // caused the v58 freeze regression (issue #112) because the strip+recovery
                                    // loop would engage even when a clean alternate was available on another
                                    // player type.
                                    if (hasAdTags(m3u8Text) && playerTypeIndex >= playerTypesToTry.length - 1) {
                                        tasLog('[AD DEBUG] All backup player types ad-laden — taking ' + playerType + ' as last-resort fallback (strip+recovery path will engage)');
                                        backupPlayerType = playerType;
                                        backupM3u8 = m3u8Text;
                                        postStreamMessage(streamInfo, { key: 'TASDiagnostic', event: 'backup-selected', playerType, quality: backupQuality, durationMs: Date.now() - backupSearchStart });
                                        break;
                                    }
                                }
                            } else {
                                tasLog('[AD DEBUG] No valid backup media playlist for ' + playerType);
                            }
                        } catch (err) {
                            tasLog('[AD DEBUG] Backup stream error for ' + playerType + ': ' + err.message);
                        }
                    }
                    if (keepAdLadenSession) {
                        break;
                    }
                    streamInfo.BackupEncodingsM3U8Cache[playerType] = null;
                    if (isFreshM3u8) {
                        break;
                    }
                }
            }
            // Every probed type carried ads: stay on the active type rather than renumbering the stream onto
            // another ad-laden one.
            if (backupM3u8 && activeResortM3u8 && hasAdTags(backupM3u8) && backupPlayerType !== streamInfo.ActiveBackupPlayerType) {
                backupPlayerType = streamInfo.ActiveBackupPlayerType;
                backupM3u8 = activeResortM3u8;
            }
            if (backupM3u8) {
                streamInfo.AllBackupsAdLaden = hasAdTags(backupM3u8) && playerTypesToTry.every(type => streamInfo.LoggedBackupAdsByType?.has(type));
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
                    tasLog('[AD DEBUG] Skipping fallback to ' + FallbackPlayerType + ' — marked contaminated this break (' + [...streamInfo.LoggedBackupAdsByType].join(', ') + ' all ad-laden)');
                } else {
                    backupPlayerType = FallbackPlayerType;
                    backupM3u8 = fallbackM3u8;
                }
            }
            // Stale-commit guard: multiple processM3U8 calls can be in flight concurrently for
            // the same streamInfo (one per m3u8 poll). If this backup search started during the
            // ad break but completed AFTER a later poll already ran the end-of-break reset
            // (IsShowingAd = false, ActiveBackupPlayerType = null), committing the backup here
            // would overwrite the cleared state and feed stale playlist data to the player,
            // causing buffer reconciliation failures and a forced reload. Check IsShowingAd
            // here to discard stale results.
            if (Date.now() >= streamInfo.BackupRetryAt) {
                streamInfo.BackupRetryAt = backupM3u8 ? 0 : Date.now() + BackupRetryDelay;
            }
            if (backupM3u8 && streamInfo.IsShowingAd) {
                if (AlignBackupSequence) {
                    if (streamInfo.ActiveBackupPlayerType != backupPlayerType || streamInfo.BackupSequenceOffset === null) {
                        const alignment = getBackupSequenceOffset(textStr, backupM3u8);
                        streamInfo.BackupSequenceOffset = alignment.offset;
                        if (alignment.offset !== 0) {
                            const dropped = Math.max(-(alignment.backup.first + alignment.offset), 0);
                            tasLog('[AD DEBUG] Aligning backup media sequence by ' + (alignment.offset > 0 ? '+' : '') + alignment.offset + ' (backup ' + alignment.backup.first + '..' + alignment.backup.last + ', native ' + alignment.native.first + '..' + alignment.native.last + ')' + (dropped > 0 ? ', dropping the ' + dropped + ' oldest backup segments that would be numbered below 0' : ''));
                        }
                    }
                    backupM3u8 = shiftMediaSequence(backupM3u8, streamInfo.BackupSequenceOffset);
                }
                textStr = backupM3u8;
                streamInfo.ActiveBackupWasClean = !hasAdTags(backupM3u8);
                streamInfo.LastCommittedBackupPlayerType = backupPlayerType;
                if (streamInfo.ActiveBackupPlayerType != backupPlayerType) {
                    streamInfo.ActiveBackupPlayerType = backupPlayerType;
                    const sourceQualityTypes = ['embed', 'site', 'popout'];
                    // Never pin 'autoplay'. PreferLowQualityBackup keeps autoplay as the LAST
                    // entry in playerTypesToTry so the iteration-end last-resort branch can
                    // commit it when all Source types are ad-laden. Pinning autoplay would
                    // move it to position 0, which makes the last-resort branch commit a
                    // different ad-laden Source type at the new last position instead — user
                    // gets a Source-tier ad-marked backup (strip+recovery path engages,
                    // freezes likely) instead of the intended 360p clean autoplay backup.
                    // A minimal-requests pick can still carry ads; don't pin it or treat it as a recovered Source tier.
                    const committedClean = !hasAdTags(backupM3u8);
                    if (committedClean && ((PinBackupPlayerType && backupPlayerType !== 'autoplay') || sourceQualityTypes.includes(backupPlayerType))) {
                        streamInfo.PinnedBackupPlayerType = backupPlayerType;
                    }
                    tasLog(`[AD DEBUG] Blocking${(streamInfo.IsMidroll ? ' midroll ' : ' ')}ads (${backupPlayerType}) — backup found in ${Date.now() - backupSearchStart}ms${backupColdTokenFetches > 0 ? ` (cold cache: ${backupColdTokenFetches} token fetch${backupColdTokenFetches > 1 ? 'es' : ''})` : ' (warm cache)'}`);
                    if (streamInfo.EscapeHatchFired) {
                        const qualityTier = backupPlayerType === 'autoplay' ? '360p' : 'Source';
                        tasLog('[AD DEBUG] Post-escape backup: ' + backupPlayerType + ' (' + qualityTier + ') — recovered from sticky-path freeze');
                    } else if (backupPlayerType === 'autoplay' && PreferLowQualityBackup) {
                        const sourceTried = streamInfo.LoggedBackupAdsByType?.size || 0;
                        if (sourceTried === 0) {
                            tasLog('[AD DEBUG] Autoplay backup committed — 360p pinned from prior break (PreferLowQualityBackup)');
                            // Fast-autoplay won without testing Source-tier — increment re-probe counter
                            streamInfo.FastAutoplayConsecutive = (streamInfo.FastAutoplayConsecutive || 0) + 1;
                        } else {
                            tasLog('[AD DEBUG] Autoplay backup committed — 360p fallback after ' + sourceTried + ' Source type(s) ad-laden (PreferLowQualityBackup)');
                        }
                        // FastAutoplayFirstTry: only flag the channel as SSAI-uniform when 4 Source
                        // types were probed and all contaminated. The "0 sourceTried" case (pinned
                        // from prior break) doesn't add new information.
                        if (FastAutoplayFirstTry && sourceTried >= 4) {
                            streamInfo.LastBreakUsedEscapeHatch = true;
                            // Full probe just ran — reset re-probe counter (we just tested Source-tier)
                            streamInfo.FastAutoplayConsecutive = 0;
                        }
                    } else if (FastAutoplayFirstTry && backupPlayerType !== 'autoplay' && committedClean) {
                        // Source-tier type committed cleanly — channel recovered. Reset the
                        // SSAI-uniform signal so next break does normal iteration. Also reset
                        // the re-probe counter since we just got a Source-tier win.
                        streamInfo.LastBreakUsedEscapeHatch = false;
                        streamInfo.FastAutoplayConsecutive = 0;
                    }
                }
            } else if (backupM3u8 && !streamInfo.IsShowingAd) {
                tasLog('[AD DEBUG] Discarded stale backup commit (' + backupPlayerType + ', ' + (Date.now() - backupSearchStart) + 'ms) — break ended during search');
            } else {
                tasLog('[AD DEBUG] No ad-free backup stream found — ads may leak. Tried: ' + playerTypesToTry.slice(startIndex).join(', '));
            }
            // TODO: Improve hevc stripping. It should always strip when there is a codec mismatch (both ways)
            const stripEnhanced = isEnhanced && streamInfo.ModifiedM3U8;
            if (IsAdStrippingEnabled || stripEnhanced) {
                textStr = stripAdSegments(textStr, stripEnhanced, streamInfo);
            } else if (!backupM3u8) {
                tasLog('[AD DEBUG] Ad stripping disabled and no backup — ads WILL show');
            }
            // Log reload outcome on the poll after early reload triggered
            if (streamInfo.EarlyReloadAwaitingResult) {
                streamInfo.EarlyReloadAwaitingResult = false;
                if (textStr.includes(',live') && streamInfo.IsStrippingAdSegments) {
                    tasLog('[AD DEBUG] Early reload result: partial — some live segments returned');
                } else if (!streamInfo.IsStrippingAdSegments) {
                    tasLog('[AD DEBUG] Early reload result: clean — freeze ended');
                    // Reset trigger flag so subsequent freezes within the same pod can re-fire (bounded by EarlyReloadCount/PodLength)
                    streamInfo.EarlyReloadTriggered = false;
                } else {
                    tasLog('[AD DEBUG] Early reload result: still ads — continuing recovery loop');
                    streamInfo.EarlyReloadTriggered = false;
                }
            }
            // Early reload during prolonged freeze: if we've been looping recovery segments
            // for N+ polls (~Nx2s), trigger a reload to attempt fresh content. Bounded to one
            // reload per ad in the pod (e.g. 2-ad pod = up to 2 early reloads).
            triggerEarlyReloadIfNeeded(streamInfo);
        } else if (streamInfo.IsShowingAd) {
            // Mark first candidate-end timestamp on the first clean poll seen this break,
            // so the slow-path max-wait gate below can fire even if subsequent polls bounce
            // back to ad-marked. The bounce-tolerant haveAdTags reset keeps this alive
            // across short flips. Mirrors TTV-AB v6.6.7 #1.
            if (!streamInfo.PendingAdEndAt) {
                streamInfo.PendingAdEndAt = Date.now();
            }
            const sequenceMatch = textStr.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m);
            const sequence = sequenceMatch ? Number(sequenceMatch[1]) : null;
            const signature = textStr.split(/\r?\n/).filter(line => line && !line.startsWith('#')).join('\n');
            const hadCleanPlaylist = streamInfo.LastCleanSignature !== null;
            const advanced = sequence !== null && streamInfo.LastCleanSequence !== null
                ? sequence > streamInfo.LastCleanSequence
                : signature !== streamInfo.LastCleanSignature;
            if (!hadCleanPlaylist || advanced) {
                streamInfo.CleanPlaylistCount++;
                streamInfo.LastCandidateCleanAt = Date.now();
                streamInfo.HasAdvancedCleanPlaylist ||= hadCleanPlaylist && advanced;
                streamInfo.LastCleanSequence = sequence;
                streamInfo.LastCleanSignature = signature;
            }
            // Check if the current playlist has live segments — if not, backup stream is dead
            const hasLiveSegments = textStr.includes(',live');
            // Independent slow-path max-wait escalation — ends the visible ad cycle even when
            // marker bouncing keeps CleanPlaylistCount below threshold. Without this, the player
            // could be wedged on backup indefinitely on channels where Twitch flips markers
            // in/out faster than 3 consecutive clean polls can land. Mirrors TTV-AB v6.6.7 #4
            // ("Decoupled Slow-Path Recovery from Clean-Count").
            const adEndMaxWaitMs = 12000;
            const elapsedSinceCandidate = Date.now() - streamInfo.PendingAdEndAt;
            const slowPathReady = streamInfo.PendingAdEndAt > 0 && elapsedSinceCandidate >= adEndMaxWaitMs && streamInfo.HasAdvancedCleanPlaylist;
            // Require 3 advancing clean playlists before declaring ad-end. Previously only 1
            // when NumStrippedAdSegments === 0 (CSAI-only / backup-swap path) and 2 otherwise,
            // which let brief clean windows during ongoing breaks flip IsShowingAd false
            // prematurely on SSAI-uniform channels. TTV-AB hit the same false-positive at 2
            // probes and bumped to 3 in v6.6.7 ("Ad-End Re-Entry Stability") — Twitch can
            // serve a clean playlist mid-break before re-injecting markers, and 2 polls
            // (~4s) wasn't always enough to ride out the bounce.
            if (streamInfo.CleanPlaylistCount >= 3 || !hasLiveSegments || slowPathReady) {
                if (slowPathReady && streamInfo.CleanPlaylistCount < 3) {
                    tasLog('[AD DEBUG] Slow-path ad-end escalation — ' + (streamInfo.AdEndBounceCount || 0) + ' marker bounces, ' + (elapsedSinceCandidate / 1000).toFixed(1) + 's since first clean poll');
                }
                if (!hasLiveSegments) {
                    tasLog('[AD DEBUG] Backup stream has no live segments — forcing immediate reload');
                }
                const adBreakDurationSec = streamInfo.AdBreakStartedAt ? ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) : '?';
                tasLog('[AD DEBUG] Finished blocking ads — stripped ' + streamInfo.NumStrippedAdSegments + ' ad segments, duration: ' + adBreakDurationSec + 's');
                if (streamInfo.TotalAllStrippedPolls > 0) {
                    const reloadInfo = streamInfo.EarlyReloadAtPoll ? ', early reload at poll ' + streamInfo.EarlyReloadAtPoll : '';
                    const wallClockFreeze = streamInfo.FreezeStartedAt ? ((Date.now() - streamInfo.FreezeStartedAt) / 1000).toFixed(1) + 's wall-clock' : 'unknown';
                    tasLog('[AD DEBUG] Ad break stats: ' + streamInfo.TotalAllStrippedPolls + ' all-stripped polls, freeze duration: ' + wallClockFreeze + reloadInfo);
                }
                const hadStrippedSegments = streamInfo.NumStrippedAdSegments > 0;
                const totalAllStrippedPolls = streamInfo.TotalAllStrippedPolls;
                // Only count toward false-positive guard if the m3u8 lacked high-confidence ad markers.
                // Confirmed ads (with X-TV-TWITCH-AD-AD-SESSION-ID etc.) that produce 0 strips are real ads
                // we successfully avoided via clean backup — not false positives.
                if (!hadStrippedSegments && !streamInfo.HasConfirmedAdAttrs) {
                    streamInfo.ConsecutiveZeroStripBreaks++;
                    if (streamInfo.ConsecutiveZeroStripBreaks >= 3) {
                        tasLog('[AD DEBUG] Warning: ' + streamInfo.ConsecutiveZeroStripBreaks + ' consecutive unconfirmed ad breaks with 0 segments stripped — possible false positive from ad signifiers');
                    }
                } else {
                    // Reset is symmetric with the increment guard above — any positive "break
                    // was handled cleanly" signal resets the false-positive history. Previously
                    // only stripped>0 reset the counter, which let stale suspicious history
                    // bleed across legitimately-handled backup-swap breaks (0 stripped + real
                    // ad attrs) and trigger the warning on partially-stale state.
                    streamInfo.ConsecutiveZeroStripBreaks = 0;
                }
                streamInfo.IsShowingAd = false;
                streamInfo.IsStrippingAdSegments = false;
                streamInfo.NumStrippedAdSegments = 0;
                streamInfo.ActiveBackupPlayerType = null;
                streamInfo.RequestedAds?.clear?.();
                streamInfo.SpoofedAdIds?.clear?.();// New break = fresh ad-spoof dedup set
                streamInfo.FailedBackupPlayerTypes?.clear?.();
                streamInfo.BackupRetryAt = 0;
                streamInfo.LoggedCodecMismatchThisBreak = false;
                streamInfo.LoggedCodecUnknownThisBreak = false;
                if (streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType.clear();
                streamInfo.LoggedContamReorderThisBreak = false;
                streamInfo.CleanPlaylistCount = 0;
                resetAdEndTracking(streamInfo);
                streamInfo.ConsecutiveAllStrippedPolls = 0;
                streamInfo.EarlyReloadTriggered = false;
                streamInfo.EarlyReloadAwaitingResult = false;
                streamInfo.EarlyReloadAtPoll = 0;
                streamInfo.TotalAllStrippedPolls = 0;
                streamInfo.CsaiOnlyThisBreak = false;
                streamInfo.EscapeHatchFired = false;
                streamInfo.HasLoggedAdAttributes = false;
                streamInfo.HasLoggedUnknownSignifiers = false;
                streamInfo.LoggedFastAutoplayThisBreak = false;
                streamInfo.LoggedFastAutoplayReprobeThisBreak = false;
                streamInfo.BackupSequenceOffset = null;
                streamInfo.ActiveBackupWasClean = false;
                streamInfo.AllBackupsAdLaden = false;
                streamInfo.LoggedEarlyReloadSkipThisBreak = false;
                // A no-strip break needs a reset only if backup playback changed the media source.
                if (!hadStrippedSegments) {
                    tasLog(streamInfo.LastCommittedBackupPlayerType
                        ? '[AD DEBUG] No ad segments stripped — the ' + streamInfo.LastCommittedBackupPlayerType + ' backup covered the break'
                        : '[AD DEBUG] CSAI-only ad break (stripped 0) — clearing backup without player action');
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
                    if (streamInfo.LastCommittedBackupPlayerType) {
                        const isAutoplay = streamInfo.LastCommittedBackupPlayerType === 'autoplay';
                        const reason = isAutoplay ? 'autoplay (360p) — restoring Source quality' : streamInfo.LastCommittedBackupPlayerType + ' — flushing MediaSource to prevent A/V desync accumulation';
                        tasLog('[AD DEBUG] End-of-break reload: ' + reason);
                        streamInfo.LastPlayerReload = Date.now();
                        if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                        streamInfo.ReloadTimestamps.push(Date.now());
                        postStreamMessage(streamInfo, { key: 'ReloadPlayer', kind: 'early' });
                    }
                } else {
                    // Auto-escalate cooldown: if 3+ reloads in last 5 min, triple the cooldown
                    if (!streamInfo.ReloadTimestamps) streamInfo.ReloadTimestamps = [];
                    streamInfo.ReloadTimestamps = streamInfo.ReloadTimestamps.filter(t => Date.now() - t < 300000);
                    const recentReloads = streamInfo.ReloadTimestamps.filter(t => Date.now() - t < 300000).length;
                    const effectiveCooldown = recentReloads >= 3 ? ReloadCooldownSeconds * 3 : ReloadCooldownSeconds;
                    const tooSoonSinceLastReload = streamInfo.LastPlayerReload && (Date.now() - streamInfo.LastPlayerReload) < (effectiveCooldown * 1000);
                    // Skip end-of-break reload when cycle rescue handled the break cleanly:
                    // a freeze of ≤2 polls (~4s) was resolved by switching to a clean backup,
                    // and no early reload was needed. The player is on a healthy backup stream
                    // — reloading just to return to the canonical player type causes an unnecessary
                    // ~1-2s loading circle.
                    const cycleRescuedCleanly = streamInfo.CycleRescuedThisBreak &&
                        (totalAllStrippedPolls || 0) <= 2 &&
                        (streamInfo.EarlyReloadCount || 0) === 0;
                    if (cycleRescuedCleanly) {
                        tasLog('[AD DEBUG] Cycle rescue handled the break cleanly — skipping end-of-break reload');
                    }
                    // Post-ad reload bypasses cooldown: it's a buffer flush tied to natural break
                    // end, not a cascade-risk retry. The ad break cycle itself rate-limits this
                    // path (once per break). Cooldown still gates buffer-monitor and other
                    // cascade-risk paths that can fire repeatedly in-break.
                    const shouldReload = streamInfo.IsUsingModifiedM3U8 || (ReloadPlayerAfterAd && !cycleRescuedCleanly);
                    if (shouldReload) {
                        streamInfo.ReloadTimestamps.push(Date.now());
                        streamInfo.IsUsingModifiedM3U8 = false;
                        streamInfo.LastPlayerReload = Date.now();
                        // Hard reload when buffer may be dirty from strip or m3u8 modification —
                        // soft reload preserves the existing MediaSource buffer, and any
                        // timestamp weirdness from strip/BLANK_MP4/recovery injection persists
                        // across it, causing audio/video desync over time.
                        postStreamMessage(streamInfo, {
                            key: 'ReloadPlayer',
                            kind: 'early'
                        });
                    } else {
                        if (tooSoonSinceLastReload) {
                            tasLog('[AD DEBUG] Skipping reload — last reload was ' + ((Date.now() - streamInfo.LastPlayerReload) / 1000).toFixed(0) + 's ago (cooldown: ' + effectiveCooldown + 's' + (recentReloads >= 3 ? ', auto-escalated from ' + recentReloads + ' reloads in 5min' : '') + ')');
                        }
                        postStreamMessage(streamInfo, {
                            key: 'PauseResumePlayer'
                        });
                    }
                }
            }
        }
        postStreamMessage(streamInfo, {
            key: 'UpdateAdBlockBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: streamInfo.IsShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
            activeBackupPlayerType: streamInfo.ActiveBackupPlayerType,
            allBackupsAdLaden: streamInfo.IsShowingAd && streamInfo.AllBackupsAdLaden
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
    function getAccessToken(channelName, playerType, timeout) {
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: playerType,
                platform: playerType == 'autoplay' ? 'android' : 'web'
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        return gqlRequest(body, timeout);
    }
    // Send a GQL request to Twitch via the main thread (workers can't make credentialed requests)
    function gqlRequest(body, timeout) {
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
            ...(typeof AuthorizationHeader === 'string' && AuthorizationHeader ? {'Authorization': AuthorizationHeader} : {}),
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader}),
            ...(ClientVersion && {'Client-Version': ClientVersion}),
            ...(ClientSession && {'Client-Session-Id': ClientSession})
        };
        const requestStartedAt = Date.now();
        return new Promise((resolve, reject) => {
            const requestId = Math.random().toString(36).substring(2, 15);
            const fetchRequest = {
                id: requestId,
                diagnosticStage: body.operationName === 'PlaybackAccessToken' ? 'token' : undefined,
                timeout,
                url: 'https://gql.twitch.tv/gql',
                options: {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers
                }
            };
            const timeoutId = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    if (body.operationName === 'PlaybackAccessToken') reportTASRequest('token', 'timeout', null, requestStartedAt);
                    reject(new Error('FetchRequest timed out'));
                }
            }, timeout ?? 15000);
            pendingFetchRequests.set(requestId, {
                resolve,
                reject,
                timeoutId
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
    let driftCorrectionStop = null;
    function stopDriftCorrection() {
        if (driftCorrectionStop) driftCorrectionStop();
    }
    function startDriftCorrection(videoElement) {
        stopDriftCorrection();
        if (DriftCorrectionRate <= 1) return;
        const previousRate = videoElement.playbackRate;
        driftCorrectionStop = () => {
            try {
                if (videoElement.playbackRate === DriftCorrectionRate) videoElement.playbackRate = previousRate;
            } finally {
                clearInterval(driftCatchUpInterval);
                clearTimeout(driftCatchUpTimeout);
                driftCatchUpInterval = null;
                driftCatchUpTimeout = null;
                driftCorrectionStop = null;
            }
        };
        videoElement.playbackRate = DriftCorrectionRate;
        tasLog('[AD DEBUG] Drift correction: catching up at ' + DriftCorrectionRate + 'x');
        driftCatchUpInterval = setInterval(() => {
            try {
                const vid = getPlayerVideoElement();
                if (vid !== videoElement || videoElement.playbackRate !== DriftCorrectionRate) {
                    stopDriftCorrection();
                    return;
                }
                if (vid && vid.buffered.length > 0) {
                    if (vid.buffered.end(vid.buffered.length - 1) - vid.currentTime <= 1) {
                        tasLog('[AD DEBUG] Drift correction complete — resumed normal playback speed');
                        stopDriftCorrection();
                    }
                }
            } catch { stopDriftCorrection(); }
        }, 500);
        driftCatchUpTimeout = setTimeout(() => {
            stopDriftCorrection();
        }, 30000);
    }
    const playerBufferState = {
        channelName: null,
        hasStreamStarted: false,
        position: 0,
        positionAt: 0,
        bufferedPosition: 0,
        bufferDuration: 0,
        numSame: 0,
        fixAttempts: 0,
        lastFixTime: 0,
        isLive: true,
        lastBackupSwitchAt: 0,
        lastReloadAt: 0,
        lastReloadChannel: null,
        recoveryReloadUsed: false,
        userPauseIntent: false,
        pauseIntentVideo: null,
        pauseIntentSource: null,
        pauseIntentAt: 0,
        pauseInputVideo: null,
        pauseInputAt: 0,
        pauseInputHooked: false,
        loggedPauseIntent: false,
        weJustPaused: 0,
        inAdBreak: false,
        allBackupsAdLaden: false,// the worker found every backup type ad-laden this break: no loading-circle reload
        hasHadData: false,
        adStallStartAt: 0,
        lastAdStallReloadAt: 0,
        vaftEverUnmuted: false,
        adPlaybackWatch: null,
        gapJumpLastPosition: -1,
        gapJumpStuckTicks: 0
    };
    function updatePlayerPauseIntent(current) {
        const video = current?.player?.getHTMLVideoElement?.();
        if (!video) return;
        const clearIntent = reason => {
            if (playerBufferState.userPauseIntent) recordTASDiagnostic({ event: 'pause-intent-cleared', reason });
            playerBufferState.userPauseIntent = false;
            playerBufferState.pauseIntentVideo = null;
            playerBufferState.pauseIntentSource = null;
            playerBufferState.loggedPauseIntent = false;
        };
        if (!playerBufferState.pauseInputHooked) {
            playerBufferState.pauseInputHooked = true;
            const noteInput = event => {
                if (!event.isTrusted) return;
                const target = event.composedPath?.()[0] || event.target;
                if (event.composedPath?.().some(node => node.id === 'tas-controls')) return;
                if (event.type === 'keydown') {
                    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || target?.isContentEditable
                        || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)
                        || !['Space', 'KeyK', 'MediaPause', 'MediaPlayPause'].includes(event.code)) return;
                } else if (event.button !== 0) return;
                else if (target?.tagName !== 'VIDEO'
                    && !target?.closest?.('[data-a-target="player-play-pause-button"], [data-test-selector="player-play-pause-button"]')) return;
                playerBufferState.pauseInputVideo = getPlayerAndState()?.player?.getHTMLVideoElement?.();
                playerBufferState.pauseInputAt = Date.now();
            };
            document.addEventListener('pointerdown', noteInput, true);
            document.addEventListener('keydown', noteInput, true);
        }
        const ownsIntent = !!playerBufferState.pauseIntentVideo;
        const playerPlaying = !current.player.isPaused() && !current.player.core?.paused;
        if (ownsIntent && playerBufferState.pauseIntentVideo !== video) {
            if (playerBufferState.pauseIntentSource !== 'input' || (!video.paused && playerPlaying)) clearIntent('video-replaced');
        } else if (ownsIntent && playerBufferState.pauseIntentSource === 'inferred' && playerPlaying
            && Date.now() - playerBufferState.pauseIntentAt >= 350) {
            clearIntent('player-playing');
        }
        if (video.__tasIntentHooked) return;
        video.__tasIntentHooked = true;
        const activeVideo = () => getPlayerAndState()?.player?.getHTMLVideoElement?.() === video;
        video.addEventListener('pause', () => {
            if (!activeVideo() || document.hidden) return;
            const recentInput = (playerBufferState.pauseInputAt > 0
                && Date.now() - playerBufferState.pauseInputAt <= 1500)
                || (playerBufferState.userPauseIntent && playerBufferState.pauseIntentVideo === video && playerBufferState.pauseIntentSource === 'input');
            if (!recentInput && playerBufferState.weJustPaused && Date.now() - playerBufferState.weJustPaused <= 2000) return;
            playerBufferState.pauseInputVideo = null;
            playerBufferState.pauseInputAt = 0;
            playerBufferState.userPauseIntent = true;
            playerBufferState.pauseIntentVideo = video;
            playerBufferState.pauseIntentAt = Date.now();
            playerBufferState.pauseIntentSource = recentInput ? 'input' : 'inferred';
            recordTASDiagnostic({ event: 'pause-intent', source: playerBufferState.pauseIntentSource });
            // Native media events alone cannot identify a user action. Give Twitch time
            // to update its logical pause state before reconciling an inferred pause.
            setTimeout(() => updatePlayerPauseIntent(getPlayerAndState()), 350);
        });
        video.addEventListener('play', () => {
            if (activeVideo()) clearIntent('play');
        });
    }
    // Poll the player state to detect and fix buffering caused by ad stream switching
    // A userscript manager can inject vaft after Twitch has built its player worker. That worker
    // never runs hookWorkerFetch, so no ad break is detected for the whole page (Helli24 field log:
    // no "Worker intercepted" line while a stitched-ad playlist played). A hard player reload makes
    // Twitch build a new worker through the hooked constructor. When Twitch's player code captured
    // the native constructor first, a player reload builds another unhooked worker (second Helli24
    // log), and only a page reload helps. Acting only while no worker was ever intercepted on this
    // page keeps a worker handle that merely fails the identity check from causing reloads.
    function checkUnhookedPlayerWorker(playerAndState) {
        const unhookedWorkerState = checkUnhookedPlayerWorker.state ||= { worker: null, firstSeenAt: 0, playerReloaded: false, gaveUp: false };
        const pageReloadKey = 'twitchAdSolutions_unhookedPageReloadAt';
        const player = playerAndState.player;
        const worker = player.core?.worker;
        const video = player.getHTMLVideoElement?.();
        if (!worker || typeof worker.postMessage !== 'function' || hookWindowWorker.workers?.has(worker) || twitchWorkers.length > 0
            || playerAndState.state.props?.content?.type !== 'live' || !video || video.readyState < 1 || video.paused || video.ended
            || document.hidden || document.pictureInPictureElement || playerBufferState.userPauseIntent) {
            unhookedWorkerState.worker = null;
            return;
        }
        if (unhookedWorkerState.worker !== worker) {
            unhookedWorkerState.worker = worker;
            unhookedWorkerState.firstSeenAt = Date.now();
            return;
        }
        if (Date.now() - unhookedWorkerState.firstSeenAt < 5000 || unhookedWorkerState.gaveUp) return;
        if (!unhookedWorkerState.playerReloaded) {
            unhookedWorkerState.playerReloaded = true;
            unhookedWorkerState.worker = null;
            tasLog('[AD DEBUG] Player worker was created before vaft loaded (not hooked) — hard-reloading the player so ad blocking applies');
            doTwitchPlayerTask(false, true, 'worker-recovery');
            return;
        }
        unhookedWorkerState.gaveUp = true;
        let skipped = null;
        try {
            const lastAt = Number(sessionStorage.getItem(pageReloadKey)) || 0;
            if (localStorage.getItem('twitchAdSolutions_unhookedPageReload') === 'false') {
                skipped = 'disabled via twitchAdSolutions_unhookedPageReload=false';
            } else if (lastAt && Date.now() - lastAt < 10 * 60 * 1000) {
                skipped = 'this tab already reloaded ' + Math.round((Date.now() - lastAt) / 1000) + 's ago';
            } else {
                sessionStorage.setItem(pageReloadKey, String(Date.now()));
            }
        } catch (err) {
            skipped = 'storage unavailable (' + err.message + ')';
        }
        if (skipped) {
            tasLog('[AD DEBUG] Player worker still not hooked after a player reload, page reload skipped (' + skipped + ') — ads are not blocked on this page, refresh the tab');
            return;
        }
        tasLog('[AD DEBUG] Player worker still not hooked after a player reload — reloading the page once so vaft can hook the new worker');
        recordTASDiagnostic({ event: 'page-refresh' });
        window.location.reload();
    }
    function monitorPlayerBuffering() {
        updateTASWorkerDiagnostic();
        clearTimeout(monitorPlayerBuffering.timeoutId);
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
                updatePlayerPauseIntent(playerAndState);
                checkUnhookedPlayerWorker(playerAndState);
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
                    // player.core.state.position updates in batches on reload-heavy channels
                    // (see PR #183 commit msg), so it can appear frozen for ~12s even while
                    // the video element is advancing smoothly. Used in the stall trigger below
                    // alongside state.position so a real stall (BOTH frozen) is required to
                    // fire, not just a batch-update lull in state.position.
                    const videoEl = player.getHTMLVideoElement?.();
                    const videoCurrentTime = videoEl?.currentTime;
                    if (position !== undefined && bufferedPosition !== undefined) {
                        // NOTE: This could be improved. It currently lets the player fully eat the full buffer before it triggers pause/play
                        // Skip the buffer-stall check entirely while the <video> element isn't actively
                        // trying to play. Two states this catches:
                        //   readyState < 2 (HAVE_CURRENT_DATA) — MSE init / seek in flight / fresh post-
                        //     reload load. currentTime and state.position are both genuinely 0 here, but
                        //     it's an initialization state, not a stall — escalating would loop reloads.
                        //   videoEl.paused === true — the outer block already gates on
                        //     player.isPaused()===false, but the IVS player wrapper and the underlying
                        //     <video>.paused can disagree briefly during reload teardown / autoplay-policy
                        //     mute toggles. When <video>.paused is true the player isn't trying to play
                        //     so "stalled" is the wrong word.
                        // Hold counters (don't increment, don't reset): a real stall sequence interrupted
                        // by a brief init dip resumes counting on the next active poll.
                        const playerNotActivelyPlaying = videoEl && (videoEl.readyState < 2 || videoEl.paused);
                        // FFZ's audio compressor wraps player.load() and creates a fresh <video>
                        // element on every load (src/sites/shared/player.jsx replaceVideoElement).
                        // Twitch's playback-monitor then snaps the new element to "buffered region
                        // 0.04xxx" while the buffer rebuilds. During that brief ramp-up window,
                        // currentTime plateaus and state.position is also at its post-reload reset
                        // — exactly the positionFrozen pattern. Detect the swap by element identity
                        // and treat it like a fresh reload (clear counters, set the recovery flag
                        // so the next active poll grants grace).
                        if (videoEl && playerBufferState.videoElement && playerBufferState.videoElement !== videoEl) {
                            playerBufferState.numSame = 0;
                            playerBufferState.fixAttempts = 0;
                            playerBufferState.recoveryReloadUsed = false;
                        }
                        playerBufferState.videoElement = videoEl;
                        // Stall trigger: position-frozen check now requires BOTH state.position
                        // AND video.currentTime unchanged. If currentTime is advancing the player
                        // is playing fine and we should not "fix" anything — the false-fires
                        // were causing user-visible 8s-cadence abrupts on low-latency / post-
                        // quality-change states.
                        const positionFrozen = (playerBufferState.position == position) &&
                            (playerBufferState.videoCurrentTime === undefined || playerBufferState.videoCurrentTime === videoCurrentTime);
                        if (playerNotActivelyPlaying) {
                            // Skip — neither increment nor reset, just hold state.
                        } else if (playerBufferState.hasStreamStarted &&
                            (!PlayerBufferingPrerollCheckEnabled || position > PlayerBufferingPrerollCheckOffset) &&
                            // Tighten to AND: a real stall is BOTH frozen position AND a draining buffer.
                            // Field reports on Firefox at live edge showed the OR form firing during normal
                            // thin-buffer breathing (~1-2s buffered, currentTime briefly idle waiting on a
                            // segment fetch) — pause/play would then knock the player back to readyState=1
                            // and currentTime=0, snowballing into a self-reinforcing reload cascade. With
                            // AND, real stalls (frozen + buffer drained below DangerZone) still fire on the
                            // same poll cadence; healthy thin-buffer feeds no longer trip it.
                            (positionFrozen && bufferDuration < PlayerBufferingDangerZone)  &&
                            playerBufferState.bufferedPosition == bufferedPosition &&
                            playerBufferState.bufferDuration >= bufferDuration &&
                            (position != 0 || bufferedPosition != 0 || bufferDuration != 0)
                        ) {
                            playerBufferState.numSame++;
                            if (playerBufferState.numSame == PlayerBufferingSameStateCount) {
                                playerBufferState.fixAttempts++;
                                // Cap: at most ONE reload per recovery window. After reloading once,
                                // stay on pause/play until playback recovers. Prevents reload cascades.
                                const wouldEscalate = playerBufferState.fixAttempts >= 3;
                                const escalateToReload = wouldEscalate && (DisableReloadCap || !playerBufferState.recoveryReloadUsed);
                                const reloadCapNote = wouldEscalate && !escalateToReload ? ' (reload cap reached, pause/play only — set twitchAdSolutions_disableReloadCap=true to bypass)' : (escalateToReload ? ' (escalating to reload)' : '');
                                console.log('Attempt to fix buffering position:' + playerBufferState.position + ' bufferedPosition:' + playerBufferState.bufferedPosition + ' bufferDuration:' + playerBufferState.bufferDuration + reloadCapNote);
                                // Seek past buffer gap instead of stalling + drift to recover
                                const video = player.getHTMLVideoElement?.();
                                if (video && video.buffered.length > 1) {
                                    for (let bi = 0; bi < video.buffered.length; bi++) {
                                        if (video.buffered.start(bi) > video.currentTime + 0.5) {
                                            tasLog('[AD DEBUG] Seeking past ' + (video.buffered.start(bi) - video.currentTime).toFixed(1) + 's buffer gap');
                                            video.currentTime = video.buffered.start(bi);
                                            startDriftCorrection(video);
                                            break;
                                        }
                                    }
                                }
                                if (video) {
                                    tasLog('[AD DEBUG] Video state: readyState=' + video.readyState + ' networkState=' + video.networkState + ' buffered=' + (video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1).toFixed(1) : 0) + ' currentTime=' + video.currentTime.toFixed(1) + ' paused=' + video.paused);
                                }
                                const isPausePlay = escalateToReload ? false : !PlayerBufferingDoPlayerReload;
                                const isReload = escalateToReload ? true : PlayerBufferingDoPlayerReload;
                                doTwitchPlayerTask(isPausePlay, isReload);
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
                        // Compare against wall time: a hidden tab's timers can run once a minute, and
                        // a minute of normal playback between ticks is not a jump (#74).
                        const positionGain = position - playerBufferState.position - (Date.now() - playerBufferState.positionAt) / 1000;
                        if (playerBufferState.position > 0 && positionGain > 5 && !playerBufferState.inAdBreak && (!playerBufferState.lastBackupSwitchAt || Date.now() - playerBufferState.lastBackupSwitchAt >= 10000) && (!playerBufferState.lastDriftStartedAt || Date.now() - playerBufferState.lastDriftStartedAt >= 30000)) {
                            tasLog('[AD DEBUG] Position jumped ' + positionGain.toFixed(1) + 's — starting drift correction');
                            startDriftCorrection(player.getHTMLVideoElement?.());
                            playerBufferState.lastDriftStartedAt = Date.now();
                        }
                        playerBufferState.position = position;
                        playerBufferState.positionAt = Date.now();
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
        // CSAI swaps can leave a buffered hole. Seek only after playback stops advancing.
        if (playerBufferState.inAdBreak && !isActivelyStrippingAds && !playerBufferState.userPauseIntent
            && playerForMonitoringBuffering?.state?.props?.content?.type === 'live') {
            const video = playerForMonitoringBuffering.player.getHTMLVideoElement?.();
            const position = video ? video.currentTime : 0;
            const lastPosition = playerBufferState.gapJumpLastPosition;
            if (!video || video.paused || video.ended || lastPosition < 0 || position > lastPosition + 0.2 || position < lastPosition) {
                playerBufferState.gapJumpStuckTicks = 0;
            } else {
                playerBufferState.gapJumpStuckTicks++;
            }
            playerBufferState.gapJumpLastPosition = video && !video.paused && !video.ended ? position : -1;
            if (video && !video.paused && !video.ended && playerBufferState.gapJumpStuckTicks >= 3 && video.readyState < 3 && video.buffered.length > 1) {
                for (let i = 0; i < video.buffered.length; i++) {
                    const gapStart = video.buffered.start(i);
                    if (gapStart > position + 0.25) {
                        tasLog('[AD DEBUG] In-ad buffer-gap seek: ' + position.toFixed(1) + 's to ' + gapStart.toFixed(1) + 's');
                        video.currentTime = gapStart + 0.05;
                        playerBufferState.gapJumpStuckTicks = 0;
                        playerBufferState.gapJumpLastPosition = -1;
                        break;
                    }
                }
            }
        } else {
            playerBufferState.gapJumpStuckTicks = 0;
            playerBufferState.gapJumpLastPosition = -1;
        }
        // Post-break video-wedge recovery (mirrors GosuDRM/TTV-AB _checkPostBreakWedge, v12.0.0):
        // the "frozen video with running audio after an ad break" case (often after switching tabs and
        // coming back). The playhead keeps ADVANCING (audio clock alive) but the decoder stops emitting
        // frames — so a currentTime-based freeze check is structurally blind to it. Detect it directly by
        // decoded-frame count: arm a watch on the ad→no-ad edge, then flag ticks where currentTime advanced
        // but getVideoPlaybackQuality().totalVideoFrames did not. Escalate pause/play, then hard reload.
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
            // Chrome stops decoding video for a hidden page (outside Picture-in-Picture) while audio and
            // currentTime keep going, which looks exactly like a wedge (#74). Skip those ticks and drop the
            // baseline, so the first visible tick does not compare frames across the hidden span.
            const wedgePageHidden = typeof document !== 'undefined' && document.hidden && !document.pictureInPictureElement;
            if (wedgePageHidden) {
                playerBufferState.wedgeLastTime = -1;
                playerBufferState.wedgeLastFrames = -1;
                playerBufferState.wedgeEvidence = 0;
            }
            if (!DisablePostBreakWedge && !wedgeInAd && !wedgePageHidden && (playerBufferState.wedgeEvalsRemaining || 0) > 0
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
                            // Need a baseline AND real playhead advance (a frozen playhead is a different case —
                            // here we specifically want time-moving-but-frames-flat).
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
                                    if (playerBufferState.wedgeEvidence >= 6) {
                                        playerBufferState.wedgeEvidence = 0;
                                        playerBufferState.wedgeActions = (playerBufferState.wedgeActions || 0) + 1;
                                        const wedgeReload = playerBufferState.wedgeActions >= 2;// nudge first, reload if it recurs
                                        const recentReload = playerBufferState.lastReloadAt && (Date.now() - playerBufferState.lastReloadAt) < 15000;
                                        tasLog('[AD DEBUG] Post-break video wedge — playhead advancing at ' + t.toFixed(1) + 's but only ' + Math.max(0, framesDelta) + ' decoded frame(s) over ' + (t - prevT).toFixed(1) + 's (audio-alive/video-frozen after break) — ' + (wedgeReload ? 'hard reload' : 'pause/play nudge') + ' (mirrors TTV-AB v12.0.0)');
                                        if (wedgeReload) {
                                            playerBufferState.wedgeEvalsRemaining = 0;
                                            if (!recentReload) {
                                                doTwitchPlayerTask(false, true, 'early');
                                            } else {
                                                tasLog('[AD DEBUG] Post-break wedge reload SUPPRESSED — a reload fired <15s ago; relying on it');
                                            }
                                        } else {
                                            doTwitchPlayerTask(true, false);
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
        // A backup can stop advancing with one buffered range and no stripped segments.
        {
            const monitored = playerForMonitoringBuffering;
            const video = monitored?.player?.getHTMLVideoElement?.();
            if (!video || monitored.state?.props?.content?.type !== 'live') {
                playerBufferState.adPlaybackWatch = null;
            } else {
                const channelName = getPlaybackChannelName(monitored);
                const now = Date.now();
                let watch = playerBufferState.adPlaybackWatch;
                if (!watch || watch.video !== video || watch.channelName !== channelName) {
                    const sameChannel = !!channelName && watch?.channelName === channelName;
                    const channelHasPlayed = sameChannel && (watch.channelHasPlayed || watch.hasPlayed);
                    const carryPostBreak = sameChannel && ((watch.inAdBreak && !playerBufferState.inAdBreak) || now < watch.postBreakUntil);
                    watch = playerBufferState.adPlaybackWatch = {
                        video, channelName, position: video.currentTime,
                        hasPlayed: !!carryPostBreak && !!channelHasPlayed, channelHasPlayed: !!channelHasPlayed,
                        stalledAt: 0, reloadUsed: !!carryPostBreak && watch.reloadUsed,
                        inAdBreak: sameChannel ? watch.inAdBreak : !!playerBufferState.inAdBreak,
                        postBreakUntil: sameChannel ? watch.postBreakUntil : 0
                    };
                }
                if (watch.inAdBreak && !playerBufferState.inAdBreak) {
                    watch.postBreakUntil = now + 45000;
                    watch.stalledAt = 0;
                    watch.reloadUsed = false;
                    watch.hasPlayed = watch.hasPlayed || watch.channelHasPlayed;
                }
                watch.inAdBreak = !!playerBufferState.inAdBreak;
                const postBreakWatch = !watch.inAdBreak && now < watch.postBreakUntil;
                const recentReload = playerBufferState.lastReloadAt && now - playerBufferState.lastReloadAt < 15000;
                const recentSwitch = playerBufferState.lastBackupSwitchAt && now - playerBufferState.lastBackupSwitchAt < 10000;
                const advanced = video.currentTime > watch.position + 0.05;
                const reset = video.seeking || video.currentTime < watch.position;
                if (reset) watch.hasPlayed = false;
                else if (advanced) {
                    watch.hasPlayed = true;
                    watch.channelHasPlayed = true;
                    if (!recentReload && !doTwitchPlayerTask.recovery) watch.reloadUsed = false;
                }
                if (advanced || reset || !watch.hasPlayed || (!playerBufferState.inAdBreak && !postBreakWatch)
                    || video.ended || monitored.player.isPaused()
                    || playerBufferState.userPauseIntent || recentReload || recentSwitch || doTwitchPlayerTask.recovery) {
                    watch.stalledAt = 0;
                } else if (!watch.reloadUsed) {
                    if (!watch.stalledAt) watch.stalledAt = now;
                    else {
                        // Fast recovery only when the current position has no usable buffered future.
                        let bufferedAhead = 0;
                        for (let i = 0; i < video.buffered.length; i++) {
                            if (video.buffered.start(i) <= video.currentTime && video.buffered.end(i) > video.currentTime) {
                                bufferedAhead = video.buffered.end(i) - video.currentTime;
                                break;
                            }
                        }
                        const stallThreshold = video.readyState <= 2 && bufferedAhead <= 0.1 ? 3000 : 8000;
                        if (now - watch.stalledAt >= stallThreshold) {
                            tasLog('[AD DEBUG] ' + (postBreakWatch ? 'Post-ad' : 'Ad backup') + ' playhead frozen for ' + ((now - watch.stalledAt) / 1000).toFixed(1)
                                + 's (readyState=' + video.readyState + ', networkState=' + video.networkState
                                + ', bufferedRanges=' + video.buffered.length + ', stripping=' + isActivelyStrippingAds + ') - hard reload');
                            watch.reloadUsed = true;
                            watch.stalledAt = 0;
                            doTwitchPlayerTask(false, true, 'early');
                        }
                    }
                }
                watch.position = video.currentTime;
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
                    // A player that never reached readyState 3 (hasHadData false) is normally a fresh page
                    // load or preroll init and must not be reloaded — that is the PR #96 misfire guarded
                    // above. But if a reload already fired and the element STILL has no data and has not
                    // advanced, it is a wedged MediaSource rather than init: the reload tore the player
                    // down and nothing rebuilt it. Requiring a prior reload attempt (lastReloadAt) keeps
                    // fresh loads out of this branch, and !recentReload still grants the post-reload init
                    // window. Without this, such a player stays dead for the whole break: the generic
                    // buffer monitor is gated off in-break and at readyState 0, the ad-backup watch needs
                    // observed playback, and this check needs readyState 3.
                    // Scope the prior-reload evidence to this channel. lastReloadAt survives a channel
                    // change: the reset block above is gated on readyState >= 1 and !inAdBreak, so it
                    // never runs in the wedged state this branch targets, and hasHadData is sticky too.
                    // Without the channel check, a reload fired on the previous channel would authorise
                    // reloading a fresh channel's stalled preroll. Cheap checks run first so the URL
                    // parse only happens on the rare wedged path.
                    const stuckBeforeStart = !playerBufferState.hasHadData
                        && !!playerBufferState.lastReloadAt
                        && video.readyState <= 1
                        && video.currentTime === 0
                        && !!playerBufferState.lastReloadChannel
                        && playerBufferState.lastReloadChannel === getPlaybackChannelName(playerForMonitoringBuffering);
                    // While every backup carries ads, a reload only starts another preroll; a player that never
                    // restarted is still reloaded.
                    const loadingCircle = playerBufferState.hasHadData && !playerBufferState.allBackupsAdLaden;
                    if (isStalled && cooldownExpired && !recentReload && (loadingCircle || stuckBeforeStart)) {
                        if (!playerBufferState.adStallStartAt) {
                            playerBufferState.adStallStartAt = Date.now();
                        } else if ((Date.now() - playerBufferState.adStallStartAt) > 3000) {
                            tasLog('[AD DEBUG] ' + (playerBufferState.hasHadData ? 'Loading circle' : 'Player never restarted after reload') + ' detected during ad break (' + ((Date.now() - playerBufferState.adStallStartAt) / 1000).toFixed(1) + 's stall, readyState=' + video.readyState + ', currentTime=' + video.currentTime.toFixed(1) + ') — early reload');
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
        const isLive = playerForMonitoringBuffering?.state?.props?.content?.type === 'live';
        if (playerBufferState.isLive && !isLive) {
            updateAdblockBanner({
                hasAds: false
            });
        }
        playerBufferState.isLive = isLive;
        // Force immediate tick when tab becomes visible so stalls are caught fast on return
        if (typeof document !== 'undefined' && !monitorPlayerBuffering.visibilityHooked) {
            monitorPlayerBuffering.visibilityHooked = true;
            document.addEventListener('visibilitychange', () => {
                if (!document.hidden) {
                    clearTimeout(monitorPlayerBuffering.timeoutId);
                    monitorPlayerBuffering.timeoutId = setTimeout(monitorPlayerBuffering, 100);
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
        const shouldThrottle = typeof document !== 'undefined' && document.hidden && !document.pictureInPictureElement && !playerBufferState.inAdBreak;
        rescheduleDelay = shouldThrottle ? PlayerBufferingDelay * 3 : PlayerBufferingDelay;
        } finally {
            monitorPlayerBuffering.timeoutId = setTimeout(monitorPlayerBuffering, rescheduleDelay);
        }
    }
    // document.querySelector('video') returns the first <video> in the DOM, which since
    // July 2026 can be a separate Twitch ad element beside the player or in chat (#249).
    // Skip anything the guard below has marked, so mute/playbackRate work always lands on
    // the real player instead of being aimed at — or skipped because of — an ad element.
    function getPlayerVideoElement() {
        const videos = document.getElementsByTagName('video');
        for (let i = 0; i < videos.length; i++) {
            if (!videos[i].dataset.tasAdHidden) { return videos[i]; }
        }
        return null;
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
                    tasLog('[AD DEBUG] Hidden Twitch stream display ad');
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
            let adHost = '';
            try {
                const vidSrc = vid.currentSrc || vid.getAttribute('src') || '';
                if (vidSrc && !vidSrc.startsWith('blob:')) {
                    const host = new URL(vidSrc, document.location.href).hostname.toLowerCase();
                    if (host === 'media-amazon.com' || host.endsWith('.media-amazon.com')) {
                        adHost = host;
                    }
                }
            } catch {}
            if (adHost && vid !== primaryVideo) {
                // Re-assert every tick rather than marking once: a React re-render can drop the
                // inline style while keeping the element, and a one-shot marker would never re-hide it.
                vid.style.setProperty('display', 'none', 'important');
                try { vid.muted = true; if (!vid.paused) vid.pause(); } catch {}
                if (!vid.dataset.tasAdHidden) {
                    // '1', not '': dataset returns the empty string as-is, which is falsy —
                    // the dedup, the restore branch and getPlayerVideoElement() would all misread it.
                    vid.dataset.tasAdHidden = '1';
                    tasLog('[AD DEBUG] Hidden separate Twitch video ad (' + adHost + ') — issue #249');
                }
            } else if (vid.dataset.tasAdHidden && !adHost) {
                // Twitch RECYCLES <video> nodes: an element that held an ad can later be handed real
                // content. Without this it would stay display:none + muted forever — invisible content.
                // Deliberately not gated on the primary check, so an element promoted to primary is
                // still restored. Mirrors TTV-AB v12.0.2 ("safely restores videos that Twitch reuses").
                delete vid.dataset.tasAdHidden;
                vid.style.removeProperty('display');
                try { vid.muted = false; } catch {}
                tasLog('[AD DEBUG] Restored recycled <video> — source is no longer an ad (#249)');
            }
        }
    }
    function updateAdblockBanner(data) {
        if (typeof window !== 'undefined' && window.__tasDiagnostics) {
            const current = window.__tasDiagnostics.current;
            if (!!data.hasAds !== current.inAdBreak) recordTASDiagnostic({ event: data.hasAds ? 'ad-start' : 'ad-end' });
            if (data.hasAds && data.activeBackupPlayerType && data.activeBackupPlayerType !== current.backup) {
                recordTASDiagnostic({ event: 'backup-selected', playerType: data.activeBackupPlayerType, quality: data.backupQuality || 'unknown' });
            }
        }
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
                adBlockDiv.P.textContent = 'Blocking' + (data.isMidroll ? ' midroll' : '') + ' ads' + (data.isStrippingAdSegments ? ' (stripping)' : '') + (data.activeBackupPlayerType ? ' (' + data.activeBackupPlayerType + ')' : '');// + (data.numStrippedAdSegments > 0 ? ` (${data.numStrippedAdSegments})` : '');
                adBlockDiv.style.display = data.hasAds && playerBufferState.isLive ? 'block' : 'none';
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
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer') || x.startsWith('__reactFiber'));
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
        // Primary: named property lookup
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        if (player?.playerInstance) {
            player = player.playerInstance;
        }
        // Fallback: structural match if Twitch obfuscates property names
        if (!player) {
            player = findReactNode(reactRootNode, node => node.getHTMLVideoElement && node.getBufferDuration && node.core?.state);
        }
        // Primary: named property lookup
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        // Fallback: structural match — setSrc exists but setInitialPlaybackSettings was renamed
        const playerStateFallback = !playerState ? findReactNode(reactRootNode, node => node.setSrc && node.setStreamManagerNode && !node.getHTMLVideoElement) : null;
        // Fallback 2: TTV-AB's approach — videoPlayerInstance with playerMode
        const playerStateFallback2 = !playerState && !playerStateFallback ? findReactNode(reactRootNode, node => node.state?.videoPlayerInstance?.playerMode !== undefined)?.state?.videoPlayerInstance : null;
        const finalPlayerState = playerState || playerStateFallback || playerStateFallback2;
        // Grace period before logging "not found" warnings. The buffer monitor can tick
        // before React has finished mounting the player, leading to a false-positive
        // log that fires once on every page load. Only log if the null state persists
        // for 10+ seconds — by then React is definitely mounted and a persistent null
        // indicates real API drift (Twitch renamed setPlayerActive/setSrc/etc).
        if (!player) {
            if (!getPlayerAndState.firstPlayerNullAt) getPlayerAndState.firstPlayerNullAt = Date.now();
            if (!getPlayerAndState.loggedNoPlayer && (Date.now() - getPlayerAndState.firstPlayerNullAt) > 10000) {
                getPlayerAndState.loggedNoPlayer = true;
                tasLog('[AD DEBUG] Player not found for 10s+ — Twitch may have renamed setPlayerActive/mediaPlayerInstance');
            }
        } else {
            getPlayerAndState.firstPlayerNullAt = 0;// reset on successful find
        }
        if (!finalPlayerState) {
            if (!getPlayerAndState.firstStateNullAt) getPlayerAndState.firstStateNullAt = Date.now();
            if (!getPlayerAndState.loggedNoState && (Date.now() - getPlayerAndState.firstStateNullAt) > 10000) {
                getPlayerAndState.loggedNoState = true;
                tasLog('[AD DEBUG] Player state not found for 10s+ — Twitch may have renamed setSrc/setInitialPlaybackSettings');
            }
        } else {
            getPlayerAndState.firstStateNullAt = 0;// reset on successful find
        }
        return  {
            player: player,
            state: finalPlayerState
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
    function schedulePageRefreshFallback(request) {
        const enabled = () => {
            try { return localStorage.getItem('twitchAdSolutions_pageRefreshFallback') === 'true'; }
            catch { return false; }
        };
        if (!enabled()) return;
        const route = window.location.href;
        const current = getPlayerAndState();
        const video = current?.player?.getHTMLVideoElement?.();
        if (!video || !Number.isFinite(video.currentTime)) return;
        const position = video.currentTime;
        const eligible = () => {
            const latest = getPlayerAndState();
            return enabled() && window.location.href === route
                && doTwitchPlayerTask.latestRecovery === request && !doTwitchPlayerTask.recovery
                && latest?.state?.props?.content?.type === 'live'
                && latest.player?.getHTMLVideoElement?.() === video && !latest.player.isPaused()
                && !playerBufferState.userPauseIntent && !document.pictureInPictureElement
                && !video.ended && !video.seeking && Number.isFinite(video.currentTime)
                && Math.abs(video.currentTime - position) <= 0.05;
        };
        if (!eligible()) return;
        clearTimeout(doTwitchPlayerTask.pageRefreshTimer);
        doTwitchPlayerTask.pageRefreshTimer = setTimeout(() => {
            doTwitchPlayerTask.pageRefreshTimer = null;
            if (!eligible()) return;
            // Fail closed if the cooldown cannot survive navigation in this tab.
            try {
                const key = 'twitchAdSolutions_lastPageRefreshAt';
                const stored = sessionStorage.getItem(key);
                const last = Number(stored);
                const now = Date.now();
                if (stored !== null && (!Number.isFinite(last) || last <= 0 || now - last < 300000)) return;
                sessionStorage.setItem(key, String(now));
                if (sessionStorage.getItem(key) !== String(now)) return;
            } catch { return; }
            recordTASDiagnostic({ event: 'page-refresh' });
            tasLog('[AD DEBUG] Player recovery exhausted; refreshing the page (five-minute cooldown)');
            window.location.reload();
        }, 3000);
    }
    // Pause/play or fully reload the Twitch player, preserving quality/volume settings
    function deferTwitchPlayerTask(isPausePlay, isReload, reloadKind, forcesReset) {
        const pending = deferTwitchPlayerTask.pending;
        const channel = getPlaybackChannelName(getPlayerAndState()) || null;
        // Keep the strongest request for the current channel.
        const rank = forcesReset ? 2 : isReload ? 1 : 0;
        if (!pending || (channel && channel !== pending.channel) || rank > pending.rank) {
            if (!pending) tasLog('[AD DEBUG] Page hidden — deferring player ' + (isReload ? 'reload (' + (reloadKind || 'normal') + ')' : 'pause/play') + ' until visible');
            deferTwitchPlayerTask.pending = { isPausePlay, isReload, reloadKind, rank, channel };
        }
        if (deferTwitchPlayerTask.hooked) return;
        deferTwitchPlayerTask.hooked = true;
        document.addEventListener('visibilitychange', () => {
            const task = deferTwitchPlayerTask.pending;
            if (document.hidden || !task) return;
            deferTwitchPlayerTask.pending = null;
            // A break that started while hidden requests its own reload when it ends.
            if (playerBufferState.inAdBreak) {
                tasLog('[AD DEBUG] Dropped deferred player task — an ad break is active');
                return;
            }
            const channel = getPlaybackChannelName(getPlayerAndState()) || null;
            if (task.channel && channel && task.channel !== channel) {
                tasLog('[AD DEBUG] Dropped deferred player task — channel changed');
                return;
            }
            tasLog('[AD DEBUG] Page visible — running deferred player task');
            recordTASDiagnostic({ event: 'deferred-task', reason: task.reloadKind || (task.isReload ? 'normal' : 'pause-play') });
            doTwitchPlayerTask(task.isPausePlay, task.isReload, task.reloadKind);
        });
    }
    function doTwitchPlayerTask(isPausePlay, isReload, reloadKind) {
        // These kinds need a new player and token even when playback looks healthy: the playing
        // stream itself is the problem (unfiltered by an unhooked worker or an unregistered playlist).
        const forcesReset = isReload && ['early', 'worker-recovery', 'untracked-ads'].includes(reloadKind);
        if (isReload || isPausePlay) recordTASDiagnostic({ event: isReload ? 'reload-request' : 'pause-play', reason: reloadKind || 'normal' });
        // Twitch leaves a restarted live player Idle with no source while the page is hidden, and
        // play() does not wake it (issue #74, live Chrome repro). A pause/play restarts a live stream
        // too. The stream keeps playing if left alone, so run the task once the page is visible again.
        if ((isReload || isPausePlay) && document.hidden) {
            deferTwitchPlayerTask(isPausePlay, isReload, reloadKind, forcesReset);
            return;
        }
        const active = doTwitchPlayerTask.recovery;
        if (active) {
            if (active.isCurrent()) {
                if (forcesReset) active.upgrade();
                return active.promise;
            }
            active.cancel();
        }
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            console.log('Could not find react root');
            recordTASDiagnostic({ event: 'recovery-blocked', reason: 'unavailable' });
            return;
        }
        const player = playerAndState.player;
        const playerState = playerAndState.state;
        if (!player) {
            console.log('Could not find player');
            recordTASDiagnostic({ event: 'recovery-blocked', reason: 'unavailable' });
            return;
        }
        if (!playerState) {
            console.log('Could not find player state');
            recordTASDiagnostic({ event: 'recovery-blocked', reason: 'unavailable' });
            return;
        }
        if (playerState.props?.content?.type !== 'live' || playerBufferState.userPauseIntent) {
            recordTASDiagnostic({ event: 'recovery-blocked', reason: playerBufferState.userPauseIntent ? 'user-pause' : 'not-live' });
            return;
        }
        const playerPaused = player.isPaused();
        const wasPaused = playerPaused || player.core?.paused;
        // Paused decoder internals can be the failure requiring a reset, not a user action.
        const requiredReset = forcesReset && !playerPaused && !document.pictureInPictureElement;
        if (wasPaused && !requiredReset) {
            if (playerBufferState.weJustPaused && (Date.now() - playerBufferState.weJustPaused) < 10000) {
                try { player.play()?.catch?.(() => {}); } catch {}
            } else {
                recordTASDiagnostic({ event: 'recovery-blocked', reason: 'paused' });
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
            player.play()?.catch?.(() => {});
            playerBufferState.weJustPaused = Date.now();
            return;
        }
        if (isReload && document.pictureInPictureElement) {
            player.pause();
            player.play()?.catch?.(() => {});
            tasLog('[AD DEBUG] Downgraded reload to pause/play to preserve PiP');
            return;
        }
        // Playback and live latency cannot prove mixed-source tracks are synchronized.
        if (isReload && !forcesReset) {
            const video = player.getHTMLVideoElement?.();
            if (video && video.readyState >= 3 && !video.paused && !video.ended) {
                let latencySec = 0;
                let latencyKnown = false;
                try {
                    if (video.seekable && video.seekable.length > 0) {
                        const seekableEnd = video.seekable.end(video.seekable.length - 1);
                        if (Number.isFinite(seekableEnd)) {
                            const calc = Math.max(0, seekableEnd - video.currentTime);
                            if (calc < 3600) {
                                latencySec = calc;
                                latencyKnown = true;
                            }
                        }
                    }
                } catch (e) {}
                if (!latencyKnown) {
                    tasLog('[AD DEBUG] Latency unknown (seekable unavailable) — proceeding with reload');
                } else if (latencySec > 7) {
                    tasLog('[AD DEBUG] Player playing but ' + latencySec.toFixed(1) + 's behind live — proceeding with reload to reset latency');
                } else {
                    tasLog('[AD DEBUG] Skipping reload — player healthy (readyState=' + video.readyState + ', playing, latency=' + latencySec.toFixed(1) + 's)');
                    postTwitchWorkerMessage('ReloadSkipped');
                    return;
                }
            }
        }
        if (isReload) {
            const keys = ['video-quality', 'video-muted', 'volume', 'lowLatencyModeEnabled', 'persistenceEnabled'];
            const snapshot = new Map();
            let preserveSettings = true;
            try {
                for (const key of keys) snapshot.set(key, localStorage.getItem(key));
            } catch (error) {
                preserveSettings = false;
                tasLog('[AD DEBUG] Player settings unavailable during recovery: ' + error.message);
            }
            const route = window.location.href;
            const channelName = getPlaybackChannelName(playerAndState);
            const isSameStream = current => channelName
                ? getPlaybackChannelName(current) === channelName : window.location.href === route;
            clearTimeout(doTwitchPlayerTask.pageRefreshTimer);
            doTwitchPlayerTask.pageRefreshTimer = null;
            const request = { promise: null, cancelled: false };
            let resolveRecovery, pollTimer, cleanupMute = () => {};
            let attempt = 0, maxAttempts = 2, needsUpgrade = false;
            let deadline = 0, observedVideo = null, initialTime = 0, playedVideo = null;
            let settingsAfterReload, preMutedVideo = null;
            let hardReload = forcesReset && !iosSoftReload;
            // Decided per attempt: whether this attempt actually builds a new player instance.
            let newInstance = false;
            let refreshToken = forcesReset;
            request.upgrade = () => {
                if (refreshToken) return;
                refreshToken = true;
                hardReload = !iosSoftReload;
                needsUpgrade = true;
                // A late upgrade still gets one hard attempt after both soft attempts started.
                maxAttempts = Math.max(2, attempt + 1);
            };
            const isCurrent = () => {
                const current = getPlayerAndState();
                return doTwitchPlayerTask.latestRecovery === request && !request.cancelled
                    && isSameStream(current) && !playerBufferState.userPauseIntent
                    && (!current?.state?.props?.content?.type || current.state.props.content.type === 'live');
            };
            const finish = (success, reason = 'cancelled') => {
                if (request.finished) return;
                request.finished = true;
                clearTimeout(pollTimer);
                if (!success) {
                    rollbackPreMute();
                    request.cancelled = true;
                    cleanupMute();
                }
                if (doTwitchPlayerTask.recovery === request) doTwitchPlayerTask.recovery = null;
                recordTASDiagnostic({ event: 'recovery-finished', success, reason: success ? 'progress' : reason, attempt });
                resolveRecovery(success);
                if (!success && reason === 'timeout' && attempt >= 2) schedulePageRefreshFallback(request);
            };
            request.isCurrent = isCurrent;
            request.cancel = () => finish(false);
            request.promise = new Promise(resolve => { resolveRecovery = resolve; });
            doTwitchPlayerTask.recovery = request;
            doTwitchPlayerTask.latestRecovery = request;
            const muteWasChanged = () => {
                if (!preserveSettings) return false;
                try {
                    return localStorage.getItem('video-muted') !== settingsAfterReload.get('video-muted');
                } catch (error) {
                    preserveSettings = false;
                    tasLog('[AD DEBUG] Could not read mute intent: ' + error.message);
                    return true;
                }
            };
            const rollbackPreMute = () => {
                const current = getPlayerAndState();
                if (preMutedVideo && doTwitchPlayerTask.latestRecovery === request
                    && isSameStream(current) && current?.state?.props?.content?.type === 'live'
                    && current.player?.getHTMLVideoElement?.() === preMutedVideo && !muteWasChanged()) {
                    preMutedVideo.muted = false;
                }
                preMutedVideo = null;
            };
            const restoreMute = () => {
                if (!isCurrent() || muteWasChanged() || snapshot.get('video-muted')?.includes('"default":true')) return;
                const current = getPlayerAndState()?.player?.getHTMLVideoElement?.();
                if (current) {
                    current.muted = false;
                    playerBufferState.vaftEverUnmuted = true;
                }
            };
            const poll = () => {
                if (!isCurrent() || document.pictureInPictureElement) { finish(false); return; }
                if (needsUpgrade) {
                    needsUpgrade = false;
                    reload();
                    return;
                }
                const current = getPlayerAndState();
                const video = current?.player?.getHTMLVideoElement?.();
                if (video && !video.ended && video.readyState >= 2) {
                    if (video !== observedVideo) {
                        observedVideo = video;
                        initialTime = video.currentTime;
                    }
                    if (playedVideo === video && video.paused && current.player.core?.paused && current.player.isPaused()) { finish(false); return; }
                    if (playedVideo !== video) {
                        playedVideo = video;
                        try {
                            current.player.play()?.catch?.(error => tasLog('[AD DEBUG] Recovery play rejected: ' + error.message));
                        } catch (error) {
                            tasLog('[AD DEBUG] Recovery play failed: ' + error.message);
                        }
                    }
                    if (!video.paused && video.currentTime > initialTime + 0.1) { finish(true); return; }
                }
                if (Date.now() >= deadline) {
                    if (attempt >= maxAttempts) {
                        tasLog('[AD DEBUG] Player recovery stopped after ' + attempt + ' attempts');
                        finish(false, 'timeout');
                        return;
                    }
                    reload();
                    return;
                }
                pollTimer = setTimeout(poll, PlayerRecoveryPollInterval);
            };
            const reload = () => {
                if (!isCurrent() || document.pictureInPictureElement) { finish(false); return; }
                const current = getPlayerAndState();
                if (!current?.state?.setSrc) {
                    tasLog('[AD DEBUG] Player recovery stopped: replacement player unavailable');
                    finish(false, 'unavailable');
                    return;
                }
                attempt++;
                deadline = Date.now() + PlayerRecoveryTimeout;
                observedVideo = null;
                playedVideo = null;
                playerBufferState.lastReloadAt = Date.now();
                playerBufferState.lastReloadChannel = getPlaybackChannelName(current) || null;
                playerBufferState.adStallStartAt = 0;
                playerBufferState.weJustPaused = Date.now();
                playerForMonitoringBuffering = null;
                // A new player instance built while the tab is hidden starts pre-muted and stays
                // stopped until the tab is shown again, so a background listener loses the stream
                // (#74). Keep the playing instance there; the token is still refreshed.
                newInstance = hardReload && !document.hidden;
                const mode = newInstance ? 'hard' : (hardReload ? 'soft, tab hidden' : 'soft');
                tasLog('[AD DEBUG] Reloading Twitch player (' + mode + ', attempt ' + attempt + '/' + maxAttempts + ')');
                recordTASDiagnostic({ event: 'reload-start', attempt, hardReload: newInstance });
                prepareMute();
                try {
                    current.state.setSrc({ isNewMediaPlayerInstance: newInstance, refreshAccessToken: refreshToken });
                } catch (error) {
                    tasLog('[AD DEBUG] Player reload failed: ' + error.message);
                    finish(false, 'exception');
                    return;
                }
                postTwitchWorkerMessage('TriggeredPlayerReload');
                pollTimer = setTimeout(poll, PlayerRecoveryPollInterval);
            };
            try {
                if (preserveSettings && localStorageHookFailed && player.core?.state) {
                    localStorage.setItem('video-muted', JSON.stringify({ default: player.core.state.muted }));
                    localStorage.setItem('volume', player.core.state.volume);
                }
                if (preserveSettings && player.core?.state?.quality?.group) {
                    localStorage.setItem('video-quality', JSON.stringify({ default: player.core.state.quality.group }));
                }
                settingsAfterReload = preserveSettings ? new Map(keys.map(key => [key, localStorage.getItem(key)])) : new Map();
            } catch (error) {
                preserveSettings = false;
                tasLog('[AD DEBUG] Could not preserve player settings: ' + error.message);
            }
            const prepareMute = () => {
                if (!newInstance) return;
                const video = getPlayerAndState()?.player?.getHTMLVideoElement?.();
                const shouldRecover = playerBufferState.vaftEverUnmuted && RecoverFromSilentMute;
                if (video && (!video.muted || shouldRecover) && !snapshot.get('video-muted')?.includes('"default":true') && !muteWasChanged()) {
                    cleanupMute();
                    if (!video.muted) preMutedVideo = video;
                    video.muted = true;
                    const listener = event => {
                        if (event.target === getPlayerAndState()?.player?.getHTMLVideoElement?.()) {
                            restoreMute();
                            cleanupMute();
                        }
                    };
                    cleanupMute = () => {
                        for (const name of ['canplay', 'playing', 'loadeddata']) document.removeEventListener(name, listener, true);
                    };
                    for (const name of ['canplay', 'playing', 'loadeddata']) document.addEventListener(name, listener, true);
                    setTimeout(() => { restoreMute(); cleanupMute(); }, 4000);
                    setTimeout(restoreMute, 5500);
                }
            };
            reload();
            setTimeout(() => {
                if (!isCurrent()) return;
                try {
                    for (const [key, value] of preserveSettings ? snapshot : []) {
                        if (value !== null && localStorage.getItem(key) === settingsAfterReload.get(key)) {
                            localStorage.setItem(key, value);
                            settingsAfterReload.set(key, value);
                        }
                    }
                } catch (error) {
                    preserveSettings = false;
                    tasLog('[AD DEBUG] Could not restore player settings: ' + error.message);
                }
                restoreMute();
                const video = getPlayerAndState()?.player?.getHTMLVideoElement?.();
                if (video?.buffered.length > 0 && video.readyState >= 3) {
                    const liveEdge = video.buffered.end(video.buffered.length - 1);
                    const drift = liveEdge - video.currentTime;
                    if (newInstance && drift > 5 && Number.isFinite(liveEdge) && liveEdge < 3600) {
                        video.currentTime = liveEdge;
                    } else if (drift > 2) {
                        startDriftCorrection(video);
                    }
                }
            }, 3000);
            return request.promise;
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
    async function handleWorkerFetchRequest(fetchRequest, worker) {
        const startedAt = Date.now();
        let status = null;
        let reading = false;
        // 5s AbortController timeout. The worker uses this path for GQL requests
        // (access tokens + ad-spoof beacons). Without a timeout, a hung GQL endpoint
        // would block the worker's backup-search loop indefinitely (until browser's
        // ~30s default), turning a slow-network blip into a multi-second player
        // freeze during the ad break. 5s is well above normal Twitch GQL response
        // (<1s) but bounds worst-case wait. AbortError flows through the existing
        // catch + FailedBackupPlayerTypes lockout naturally.
        const controller = new AbortController();
        const timeoutMs = fetchRequest.timeout ?? 5000;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await window.realFetch(fetchRequest.url, {
                ...fetchRequest.options,
                signal: controller.signal
            });
            status = response.status;
            reading = true;
            const responseBody = await response.text();
            if (fetchRequest.diagnosticStage === 'token' && (!worker || twitchWorkers.includes(worker))) recordTASDiagnostic({ event: 'request-outcome', stage: 'token',
                outcome: classifyTASTokenResponse(response.status, responseBody), status: response.status, durationMs: Date.now() - startedAt });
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
            if (fetchRequest.diagnosticStage === 'token' && (!worker || twitchWorkers.includes(worker))) recordTASDiagnostic({ event: 'request-outcome', stage: 'token',
                outcome: controller.signal.aborted ? 'timeout' : reading ? 'body-error' : 'network-error', status, durationMs: Date.now() - startedAt });
            clearTimeout(timeoutId);
            return {
                id: fetchRequest.id,
                error: error.name === 'AbortError' ? 'GQL fetch timeout (' + (timeoutMs / 1000) + 's)' : error.message
            };
        }
    }
    // Hook fetch() in the window scope to capture auth headers and modify player type requests
    function hookFetch() {
        tasLog('[AD DEBUG] Window fetch hook installed');
        let hasLoggedHeaders = false;
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        const rewritePlaybackBody = body => {
            if (!body.includes('PlaybackAccessToken')) return null;
            let parsed;
            try { parsed = JSON.parse(body); } catch { return null; }
            let replacedPlayerType;
            for (const operation of Array.isArray(parsed) ? parsed : [parsed]) {
                const playerType = operation?.variables?.playerType;
                if (typeof operation?.operationName === 'string' && operation.operationName.includes('PlaybackAccessToken')
                    && playerType && playerType !== ForceAccessTokenPlayerType) {
                    replacedPlayerType = playerType;
                    operation.variables.playerType = ForceAccessTokenPlayerType;
                }
            }
            if (!replacedPlayerType) return null;
            tasLog(`[AD DEBUG] Replaced '${replacedPlayerType}' player type with '${ForceAccessTokenPlayerType}' player type`);
            return JSON.stringify(parsed);
        };
        window.fetch = maskAsNative(function(url, init) {
            const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url instanceof Request ? url.url : '';
            if (requestUrl) {
                let gqlUrl;
                try { gqlUrl = new URL(requestUrl); } catch {}
                if (gqlUrl?.origin === 'https://gql.twitch.tv' && gqlUrl.pathname === '/gql' && !gqlUrl.username && !gqlUrl.password) {
                    const headers = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined));
                    let deviceId = headers.get('X-Device-Id');
                    if (typeof deviceId !== 'string') {
                        deviceId = headers.get('Device-ID');
                    }
                    if (typeof deviceId === 'string' && GQLDeviceID != deviceId) {
                        GQLDeviceID = deviceId;
                        postTwitchWorkerMessage('UpdateDeviceId', GQLDeviceID);
                    }
                    if (typeof headers.get('Client-Version') === 'string' && headers.get('Client-Version') !== ClientVersion) {
                        postTwitchWorkerMessage('UpdateClientVersion', ClientVersion = headers.get('Client-Version'));
                    }
                    if (typeof headers.get('Client-Session-Id') === 'string' && headers.get('Client-Session-Id') !== ClientSession) {
                        postTwitchWorkerMessage('UpdateClientSession', ClientSession = headers.get('Client-Session-Id'));
                    }
                    if (typeof headers.get('Client-Integrity') === 'string' && headers.get('Client-Integrity') !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = headers.get('Client-Integrity'));
                    }
                    if (typeof headers.get('Authorization') === 'string' && headers.get('Authorization') !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = headers.get('Authorization'));
                    }
                    if (!hasLoggedHeaders && GQLDeviceID && AuthorizationHeader) {
                        hasLoggedHeaders = true;
                        tasLog('[AD DEBUG] GQL headers captured — DeviceId: ' + (GQLDeviceID ? 'yes' : 'no') + ', Auth: ' + (AuthorizationHeader ? 'yes' : 'no') + ', Integrity: ' + (ClientIntegrityHeader ? 'yes' : 'no'));
                    }
                    if (ForceAccessTokenPlayerType && typeof init?.body === 'string') {
                        const body = rewritePlaybackBody(init.body);
                        if (body !== null) return realFetch.call(this, url, { ...init, body });
                    } else if (ForceAccessTokenPlayerType && url instanceof Request && init?.body == null
                        && url.method !== 'GET' && url.method !== 'HEAD'
                        && /^(?:application\/(?:[^;]+\+)?json|text\/plain)(?:;|$)/i.test(url.headers.get('content-type') || '')) {
                        return (async () => {
                            let text;
                            try { text = await url.clone().text(); } catch { return realFetch.call(this, url, init); }
                            const body = rewritePlaybackBody(text);
                            return realFetch.call(this, url, body === null ? init : { ...init, body });
                        })();
                    }
                }
                if (requestUrl.includes('edge.ads.twitch.tv')) {
                    const csaiType = requestUrl.includes('bp=midroll') ? 'midroll' : requestUrl.includes('bp=preroll') ? 'preroll' : 'unknown';
                    countCsaiRequest(csaiType, 'fetch');
                }
            }
            return realFetch.apply(this, arguments);
        }, 'fetch');
    }
    // Set up visibility overrides and localStorage hooks to preserve player state across reloads
    function getTASPlaybackSnapshot() {
        try {
            const current = getPlayerAndState();
            const video = current?.player?.getHTMLVideoElement?.();
            if (!video) return { available: false };
            const finite = value => Number.isFinite(value) ? value : null;
            const ranges = [];
            for (let i = 0; i < Math.min(video.buffered.length, 8); i++) {
                ranges.push({ start: finite(video.buffered.start(i)), end: finite(video.buffered.end(i)) });
            }
            let frames = null;
            try { frames = finite(video.getVideoPlaybackQuality?.().totalVideoFrames); } catch {}
            return {
                available: true, currentTime: finite(video.currentTime), readyState: finite(video.readyState),
                networkState: finite(video.networkState), paused: video.paused === true, ended: video.ended === true,
                seeking: video.seeking === true, buffered: ranges, decodedFrames: frames,
                mediaErrorCode: finite(video.error?.code), playerPaused: current.player.isPaused?.() === true,
                corePaused: !!current.player.core?.paused,
                live: current.state?.props?.content?.type === 'live',
                userPauseIntent: playerBufferState.userPauseIntent === true,
                inAdBreak: playerBufferState.inAdBreak === true, stripping: isActivelyStrippingAds === true,
                recoveryActive: !!doTwitchPlayerTask.recovery,
                lastReloadAgoMs: playerBufferState.lastReloadAt ? Math.max(0, Date.now() - playerBufferState.lastReloadAt) : null
            };
        } catch { return { available: false }; }
    }
    // Observational only: these helpers never request recovery or export request data.
    function getTASWorkerStatus() {
        try {
            const worker = getPlayerAndState()?.player?.core?.worker;
            if (!worker || typeof worker.postMessage !== 'function') return 'unknown';
            return hookWindowWorker.workers?.get(worker) || 'possible-miss';
        } catch { return 'unknown'; }
    }
    function updateTASWorkerDiagnostic() {
        recordTASDiagnostic({ event: 'worker-status', status: getTASWorkerStatus() });
    }
    function acceptTASWorkerReady(worker, data) {
        if (data?.key !== 'TASWorkerReady' || data.value !== 1 || !hookWindowWorker.workers?.has(worker)) return false;
        hookWindowWorker.workers.set(worker, 'confirmed');
        updateTASWorkerDiagnostic();
        return true;
    }
    function tasLog(...args) {
        console.log(...args);
        try {
            const text = args.map(arg => typeof arg === 'string' ? arg : (arg && arg.message) || String(arg)).join(' ').slice(0, 400);
            // Worker lines reach the report through the page, which owns the buffer.
            if (typeof window === 'undefined') postMessage({ key: 'TASLog', text });
            else recordTASLog(text);
        } catch {} // Capturing a log line must never break the code that logged it.
    }
    function reportTASRequest(stage, outcome, status, startedAt) {
        try {
            postMessage({ key: 'TASDiagnostic', event: 'request-outcome', stage, outcome, status,
                durationMs: Math.max(0, Date.now() - startedAt) });
        } catch {} // Diagnostics must not alter a request's result or exception.
    }
    function classifyTASTokenResponse(status, body) {
        if (status !== 200) return 'http-error';
        try {
            const parsed = JSON.parse(body);
            const token = parsed?.data?.streamPlaybackAccessToken || parsed?.streamPlaybackAccessToken;
            if (token && typeof token.signature === 'string' && typeof token.value === 'string') return 'ok';
            return parsed?.errors ? 'api-error' : 'invalid-response';
        } catch { return 'invalid-response'; }
    }
    function describeTASDiagnostic(event) {
        if (event.event === 'deferred-task') return 'Deferred player task resumed: ' + event.reason;
        if (event.event === 'worker-status') return 'Worker interception: ' + event.status + ' (initialization only)';
        if (event.event === 'request-outcome') return event.stage + ': ' + event.outcome
            + (event.status ? ' (HTTP ' + event.status + ')' : '')
            + (Number.isFinite(event.durationMs) ? ' / ' + Math.round(event.durationMs) + ' ms' : '');
        return null;
    }
    function getTASDiagnosticState() {
        if (typeof window === 'undefined') return null;
        return window.__tasDiagnostics || (window.__tasDiagnostics = { script: 'vaft', version: '68.5.50',
            startedAt: Date.now(), events: [], current: { backup: 'none', quality: 'unknown', recovery: 'none', inAdBreak: false }, render() {} });
    }
    function getTASDiagnostics() {
        const state = getTASDiagnosticState();
        if (!state) return null;
        return {
            schemaVersion: 2, evidence: 'local diagnostic events; not proof of live playback',
            script: state.script, version: state.version,
            elapsedMs: Math.max(0, Date.now() - state.startedAt),
            current: { ...state.current, workerStatus: getTASWorkerStatus() }, playback: getTASPlaybackSnapshot(), events: state.events.map(event => ({ ...event })),
            consoleLog: getTASLogs()
        };
    }
    function recordTASLog(text) {
        try {
            const state = getTASDiagnosticState();
            if (!state || typeof text !== 'string') return;
            const logs = state.logs || (state.logs = []);
            const channels = state.logChannels || (state.logChannels = new Set());
            // Channel names are collected at capture time so a later report can hide them
            // wherever they reappear, even after the viewer has switched channels.
            for (const match of text.matchAll(/channel: ([\w-]+)| on ([\w-]+) (?:during|with) /g)) {
                channels.add((match[1] || match[2]).toLowerCase());
            }
            logs.push({ atMs: Math.max(0, Date.now() - state.startedAt), text: text.slice(0, 400) });
            if (logs.length > 150) logs.shift();
        } catch {} // Passive diagnostics cannot interrupt playback.
    }
    function redactTASLog(text, channels) {
        let result = text
            .replace(/blob:\S+/g, 'blob:<redacted>')
            .replace(/\b(https?|wss?):\/\/([^/\s'"<>)\]]+)[^\s'"<>)\]]*/g, '$1://$2/<redacted>')
            .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<redacted>')
            .replace(/\b(OAuth|Bearer)\s+\S+/gi, '$1 <redacted>')
            .replace(/\b(sig|signature|token|value|auth|authorization|client-integrity|device-id|x-device-id)(["']?\s*[:=]\s*["']?)[^\s"',&]+/gi, '$1$2<redacted>')
            .replace(/[A-Za-z0-9+/_-]{32,}/g, '<redacted>');
        for (const channel of channels) {
            if (!/^[\w-]+$/.test(channel)) continue;
            result = result.replace(new RegExp('(^|[^\\w-])' + channel + '(?![\\w-])', 'gi'), '$1<channel>');
        }
        return result;
    }
    function getTASLogs() {
        const state = getTASDiagnosticState();
        if (!state?.logs) return [];
        const channels = new Set(state.logChannels || []);
        try {
            const current = getPlaybackChannelName();
            if (current) channels.add(current.toLowerCase());
        } catch {} // The report must still build when the page URL can't be read.
        return state.logs.map(entry => ({ atMs: entry.atMs, text: redactTASLog(entry.text, channels) }));
    }
    function recordTASDiagnostic(data) {
        try {
            const state = getTASDiagnosticState();
            if (!state) return;
            const allowedEvents = ['worker-status', 'request-outcome', 'backup-attempt', 'backup-selected', 'ad-start', 'ad-end', 'reload-request', 'pause-play', 'worker-error', 'reload-start', 'recovery-finished', 'recovery-blocked', 'page-refresh', 'pause-intent', 'pause-intent-cleared', 'deferred-task'];
            if (!allowedEvents.includes(data.event)) return;
            if (data.event === 'worker-status') {
                if (!['confirmed', 'intercepted', 'unknown', 'possible-miss'].includes(data.status)) return;
                if (state.current.workerStatus === data.status) return;
            }
            if (data.event === 'request-outcome') {
                if (!['token', 'master', 'media'].includes(data.stage)
                    || !['ok', 'http-ok', 'http-error', 'invalid-response', 'api-error', 'timeout', 'aborted', 'network-error', 'body-error'].includes(data.outcome)) return;
                const status = Number.isInteger(data.status) && data.status >= 100 && data.status <= 599 ? data.status : null;
                const previous = state.events.at(-1);
                if (previous?.event === data.event && previous.stage === data.stage && previous.outcome === data.outcome
                    && previous.status === status && Date.now() - state.startedAt - previous.atMs < 5000) return;
            }
            if (data.event === 'backup-selected' && data.playerType === state.current.backup && data.quality === state.current.quality) return;
            if (data.event === 'reload-request' || data.event === 'reload-start') state.current.recoveryOutcome = null;
            const entry = { atMs: Math.max(0, Date.now() - state.startedAt), event: data.event };
            if (data.event === 'worker-status') {
                entry.status = data.status;
                state.current.workerStatus = entry.status;
            }
            if (data.event === 'request-outcome') {
                entry.stage = data.stage;
                entry.outcome = data.outcome;
                entry.status = Number.isInteger(data.status) && data.status >= 100 && data.status <= 599 ? data.status : null;
                state.current.lastRequest = entry.stage + ': ' + entry.outcome;
            }
            if (data.event === 'page-refresh') state.current.recoveryOutcome = 'page-refresh-requested';
            if (data.event === 'pause-intent') entry.source = data.source === 'input' ? 'input' : 'inferred';
            if (data.event === 'pause-intent-cleared') entry.reason = ['play', 'player-playing', 'video-replaced'].includes(data.reason) ? data.reason : 'play';
            if (data.event === 'recovery-blocked') {
                entry.reason = ['unavailable', 'user-pause', 'not-live', 'paused'].includes(data.reason) ? data.reason : 'unavailable';
                state.current.recoveryOutcome = 'blocked-' + entry.reason;
            }
            if (data.event === 'reload-start' || data.event === 'recovery-finished') {
                entry.attempt = Number.isInteger(data.attempt) && data.attempt >= 0 && data.attempt <= 3 ? data.attempt : 0;
                if (data.event === 'reload-start') entry.hardReload = data.hardReload === true;
                else {
                    entry.success = data.success === true;
                    entry.reason = ['progress', 'timeout', 'unavailable', 'exception', 'cancelled'].includes(data.reason) ? data.reason : 'cancelled';
                    state.current.recoveryOutcome = entry.success ? 'progress-observed' : entry.reason;
                }
            }
            if (data.playerType !== undefined) {
                entry.playerType = ['popout', 'embed', 'site', 'mobile_web', 'autoplay'].includes(data.playerType) ? data.playerType : 'unknown';
            }
            if (data.quality !== undefined) entry.quality = /^\d{1,5}x\d{1,5}$/.test(data.quality) ? data.quality : 'unknown';
            if (Number.isFinite(data.durationMs)) entry.durationMs = Math.min(60000, Math.max(0, data.durationMs));
            if (data.event === 'reload-request') {
                entry.reason = ['early', 'worker-error', 'worker-recovery', 'untracked-ads', 'normal'].includes(data.reason) ? data.reason : 'normal';
                state.current.recovery = entry.reason;
            }
            if (data.event === 'deferred-task') {
                entry.reason = ['early', 'worker-error', 'worker-recovery', 'untracked-ads', 'normal', 'pause-play'].includes(data.reason) ? data.reason : 'normal';
            }
            if (data.event === 'backup-selected') {
                state.current.backup = entry.playerType || 'unknown';
                state.current.quality = entry.quality || 'unknown';
            }
            if (data.event === 'ad-start' || data.event === 'ad-end') {
                state.current.inAdBreak = data.event === 'ad-start';
                state.current.backup = 'none';
                state.current.quality = 'unknown';
            }
            state.events.push(entry);
            if (state.events.length > 100) state.events.shift();
            state.render();
        } catch {} // Passive diagnostics cannot interrupt playback.
    }
    function parseTASSettingNumber(value) {
        const text = value?.trim();
        return /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN;
    }
    function initializeTASControls(script, version) {
        if (!document.body) return;
        const state = getTASDiagnosticState();
        if (state.controlsReady) return;
        state.controlsReady = true;
        state.script = script;
        state.version = version;
        const host = document.createElement('div');
        host.id = 'tas-controls';
        host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483646';
        const root = host.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent = `
            :host { font: 14px/1.5 system-ui, sans-serif; color: #eee; }
            button, input, select { font: inherit; }
            button { padding: 8px 12px; min-height: 36px; cursor: pointer; }
            button:focus-visible, input:focus-visible, select:focus-visible { outline: 3px solid #72bcff; outline-offset: 2px; }
            dialog { color: #eee; background: #202024; border: 1px solid #777; border-radius: 8px; padding: 24px; width: min(460px, calc(100vw - 64px)); max-height: calc(100dvh - 64px); overflow: auto; }
            dialog::backdrop { background: rgb(0 0 0 / 65%); }
            h2 { margin: 0 0 12px; font-size: 20px; }
            label { display: block; margin-top: 12px; }
            label.toggle { display: flex; align-items: center; gap: 8px; min-height: 32px; }
            input[type=checkbox] { width: 18px; height: 18px; flex: none; }
            summary { cursor: pointer; padding: 12px 0; }
            input:not([type=checkbox]), select, textarea { display: block; box-sizing: border-box; width: 100%; padding: 6px; }
            small { display: block; color: #ccc; }
            .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
            #details { background: #202024; padding: 8px; max-width: 320px; margin-bottom: 8px; }
            #feedback { min-height: 1.5em; }
            #event-list { max-height: 180px; overflow: auto; padding-left: 24px; }
            #bug-report { min-height: 180px; font: 12px/1.4 monospace; }
        `;
        root.appendChild(style);
        const create = (tag, parent, text) => {
            const node = document.createElement(tag);
            if (text) node.textContent = text;
            parent.appendChild(node);
            return node;
        };
        const details = create('div', root);
        details.id = 'details';
        details.hidden = true;
        const trigger = create('button', root, 'Ad blocker settings');
        trigger.type = 'button';
        trigger.setAttribute('aria-keyshortcuts', 'Alt+Shift+A');
        trigger.title = 'Open settings (Alt+Shift+A)';
        const dialog = create('dialog', root);
        dialog.setAttribute('aria-labelledby', 'tas-title');
        create('h2', dialog, 'Ad blocker settings').id = 'tas-title';
        create('p', dialog, script + ' ' + version + '. Changes apply after reloading Twitch.');
        const form = create('form', dialog);
        const definitions = [
            ['playerType', 'Token player type', 'popout', ['popout', 'embed', 'site', 'mobile_web', 'autoplay'], 'Autoplay may limit quality to 360p.'],
            ['reloadPlayerAfterAd', 'Prefer a reload after ads', true, 'boolean', 'Required recovery resets can still run when disabled.'],
            ['pinBackupPlayerType', 'Prefer the last working backup', script === 'vaft', 'boolean'],
            ['hideAdOverlay', 'Hide the blocking-ads banner', false, 'boolean'],
            ['showDiagnostics', 'Show backup and recovery status', false, 'boolean'],
            ['settingsButtonPosition', 'Settings button position', 'bottom-right', ['bottom-right', 'bottom-left', 'top-right', 'top-left']],
            ['hideSettingsButton', 'Hide settings button', false, 'boolean', 'Press Alt+Shift+A to reopen settings, including when the button is hidden.'],
            ['reloadCooldownSeconds', 'Reload cooldown in seconds', 30, [0, 3600, 1], '0 disables the cooldown.'],
            ['earlyReloadPollThreshold', 'Early reload poll threshold', 3, [0, 100, 1], '0 disables early reloads. A thin recovery cache can trigger sooner.']
        ];
        if (script === 'vaft') definitions.push(
            ['pageRefreshFallback', 'Refresh the page if player recovery fails', false, 'boolean', 'Last resort after two failed player resets and another 3 seconds without progress. At most once every 5 minutes per tab. May trigger another ad and interrupt chat.'],
            ['driftCorrectionRate', 'Catch-up playback speed', 1.1, [0, 2, 0.05], '0 disables catch-up.'],
            ['preferLowQualityBackup', 'Allow low-quality backup recovery', true, 'boolean'],
            ['backupSwapFirst', 'Try backup streams before stripping', true, 'boolean'],
            ['fastAutoplayFirstTry', 'Reuse a successful autoplay fallback', true, 'boolean'],
            ['recoverFromSilentMute', 'Recover from silent player muting', true, 'boolean'],
            ['disableAdSpoofing', 'Disable ad-completion spoofing', true, 'boolean'],
            ['disablePostBreakWedge', 'Disable post-break video recovery', false, 'boolean'],
            ['disableReloadCap', 'Allow unlimited recovery reloads', false, 'boolean'],
            ['iosSoftReload', 'Preserve the player on Apple touch devices', true, 'boolean']
        );
        let advanced;
        const fields = definitions.map(([key, title, fallback, type, hint], index) => {
            if (index === 9) {
                advanced = create('details', form);
                create('summary', advanced, 'Advanced recovery settings');
            }
            const parent = advanced || form;
            const id = 'tas-' + key;
            const label = create('label', parent, title);
            label.htmlFor = id;
            const input = create(Array.isArray(type) && typeof type[0] === 'string' ? 'select' : 'input', parent);
            input.id = id;
            if (type === 'boolean') { input.type = 'checkbox'; label.className = 'toggle'; label.prepend(input); }
            else if (input.tagName === 'SELECT') {
                for (const value of type) { const option = create('option', input, value); option.value = value; }
            } else {
                input.type = 'number'; input.min = type[0]; input.max = type[1]; input.step = type[2]; input.required = true;
            }
            if (hint) {
                const help = create('small', parent, hint);
                help.id = id + '-hint'; input.setAttribute('aria-describedby', help.id);
            }
            return { key, fallback, type, input };
        });
        const feedback = create('p', form);
        feedback.id = 'feedback'; feedback.setAttribute('role', 'status');
        const timeline = create('details', form);
        timeline.id = 'timeline';
        create('summary', timeline, 'Playback timeline (last 20 events)');
        create('small', timeline, 'Worker confirmation means hook initialization, not guaranteed filtering. Request outcomes do not prove media playback.');
        const eventList = create('ol', timeline);
        eventList.id = 'event-list';
        const bugReport = create('details', form);
        bugReport.id = 'bug-report-panel';
        create('summary', bugReport, 'Preview shareable bug report');
        const reportText = create('textarea', bugReport);
        reportText.id = 'bug-report';
        reportText.readOnly = true;
        reportText.rows = 12;
        const copyReport = create('button', bugReport, 'Copy report');
        copyReport.type = 'button';
        copyReport.hidden = true;
        const actions = create('div', form); actions.className = 'actions';
        const save = create('button', actions, 'Save settings'); save.type = 'submit';
        const reset = create('button', actions, 'Reset these settings'); reset.type = 'button';
        const download = create('button', actions, 'Export diagnostics'); download.type = 'button';
        const exportSettings = create('button', actions, 'Export settings'); exportSettings.type = 'button';
        const importSettings = create('button', actions, 'Import settings'); importSettings.type = 'button';
        const settingsFile = create('input', actions);
        settingsFile.type = 'file';
        settingsFile.accept = 'application/json,.json';
        settingsFile.hidden = true;
        const close = create('button', actions, 'Close'); close.type = 'button';
        const storageKey = key => 'twitchAdSolutions_' + key;
        const populate = defaults => {
            for (const field of fields) {
                const stored = defaults ? null : localStorage.getItem(storageKey(field.key));
                const value = stored ?? field.fallback;
                if (field.type === 'boolean') field.input.checked = String(value) === 'true';
                else field.input.value = value;
            }
        };
        state.render = () => {
            details.textContent = 'Backup: ' + state.current.backup + ' | Quality: ' + state.current.quality
                + ' | Worker: ' + (state.current.workerStatus || 'unknown')
                + ' | Last request: ' + (state.current.lastRequest || 'none')
                + ' | Last recovery request: ' + state.current.recovery
                + (state.current.recoveryOutcome ? ' (' + state.current.recoveryOutcome + ')' : '');
            eventList.replaceChildren();
            const recentEvents = state.events.slice(-20).reverse();
            if (!recentEvents.length) {
                create('li', eventList, 'No playback events yet.');
                return;
            }
            for (const event of recentEvents) {
                const seconds = (Math.max(0, Number(event.atMs) || 0) / 1000).toFixed(1) + 's';
                let description = event.event;
                if (event.event === 'backup-selected') description = 'Backup selected: ' + event.playerType + ' / ' + event.quality;
                else if (event.event === 'backup-attempt') description = 'Backup attempted: ' + event.playerType;
                else if (event.event === 'ad-start') description = 'Ad break started';
                else if (event.event === 'ad-end') description = 'Ad break ended';
                else if (event.event === 'reload-request') description = 'Recovery requested: ' + event.reason;
                else if (event.event === 'reload-start') description = 'Player reload started (attempt ' + event.attempt + ')';
                else if (event.event === 'recovery-finished') description = event.success
                    ? 'Recovery finished: playback progress observed' : 'Recovery finished: ' + event.reason;
                else if (event.event === 'recovery-blocked') description = 'Recovery blocked: ' + event.reason;
                else if (event.event === 'pause-intent') description = 'Pause intent: ' + event.source;
                else if (event.event === 'pause-intent-cleared') description = 'Pause intent cleared: ' + event.reason;
                else if (event.event === 'pause-play') description = 'Player pause/play requested';
                else if (event.event === 'worker-error') description = 'Worker error observed';
                else if (event.event === 'page-refresh') description = 'Page refresh requested';
                create('li', eventList, seconds + ' — ' + (describeTASDiagnostic(event) || description));
            }
        };
        let previousFocus;
        const show = () => {
            if (dialog.open) return;
            previousFocus = root.activeElement || document.activeElement;
            feedback.textContent = '';
            try { populate(false); } catch { feedback.textContent = 'Browser storage is unavailable. Settings cannot be saved.'; }
            dialog.showModal();
        };
        trigger.addEventListener('click', show);
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => {
            if (previousFocus?.isConnected && previousFocus !== document.body && previousFocus !== host
                && !dialog.contains(previousFocus) && (previousFocus !== trigger || !trigger.hidden)) {
                previousFocus.focus();
            } else if (!trigger.hidden) {
                trigger.focus();
            }
        });
        document.addEventListener('keydown', event => {
            const target = event.composedPath()[0];
            if (event.repeat || event.isComposing || target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)) return;
            if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyA') {
                event.preventDefault();
                show();
            }
        });
        const applyPresentation = () => {
            const position = localStorage.getItem(storageKey('settingsButtonPosition'));
            const left = position === 'bottom-left' || position === 'top-left';
            const top = position === 'top-left' || position === 'top-right';
            host.style.left = left ? '12px' : 'auto';
            host.style.right = left ? 'auto' : '12px';
            host.style.top = top ? '12px' : 'auto';
            host.style.bottom = top ? 'auto' : '12px';
            trigger.hidden = localStorage.getItem(storageKey('hideSettingsButton')) === 'true';
            details.hidden = localStorage.getItem(storageKey('showDiagnostics')) !== 'true';
        };
        const persist = defaults => {
            const snapshot = new Map();
            try {
                for (const field of fields) snapshot.set(storageKey(field.key), localStorage.getItem(storageKey(field.key)));
                for (const field of fields) {
                    const key = storageKey(field.key);
                    if (defaults) localStorage.removeItem(key);
                    else localStorage.setItem(key, field.type === 'boolean' ? String(field.input.checked) : field.input.value);
                }
                applyPresentation();
                if (defaults) populate(true);
                feedback.textContent = 'Settings ' + (defaults ? 'reset' : 'saved') + '. Reload Twitch to apply playback changes.';
            } catch {
                for (const [key, value] of snapshot) {
                    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Storage can remain unavailable. */ }
                }
                feedback.textContent = 'Could not save settings. Browser storage is unavailable.';
            }
        };
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (form.reportValidity()) persist(false);
        });
        reset.addEventListener('click', () => persist(true));
        download.addEventListener('click', () => {
            const report = getTASDiagnostics();
            const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
            const link = create('a', root);
            link.href = url; link.download = 'twitch-ad-solutions-diagnostics.json'; link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        const downloadJson = (filename, value) => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
            const link = create('a', root);
            link.href = url; link.download = filename; link.click(); link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        };
        const formatEvent = event => {
            const seconds = (Math.max(0, Number(event.atMs) || 0) / 1000).toFixed(1) + 's';
            const label = event.event === 'backup-selected' ? 'Backup selected: ' + event.playerType + ' / ' + event.quality
                : event.event === 'ad-start' ? 'Ad break started'
                    : event.event === 'ad-end' ? 'Ad break ended'
                        : event.event === 'reload-request' ? 'Recovery requested: ' + event.reason
                            : event.event === 'reload-start' ? 'Player reload started (attempt ' + event.attempt + ')'
                                : event.event === 'recovery-finished' ? (event.success ? 'Recovery finished: playback progress observed' : 'Recovery finished: ' + event.reason)
                                    : event.event === 'recovery-blocked' ? 'Recovery blocked: ' + event.reason
                                        : event.event === 'pause-intent' ? 'Pause intent: ' + event.source
                                            : event.event === 'pause-intent-cleared' ? 'Pause intent cleared: ' + event.reason
                                                : event.event === 'backup-attempt' ? 'Backup attempted: ' + event.playerType
                                                    : event.event === 'pause-play' ? 'Player pause/play requested'
                                                        : event.event === 'page-refresh' ? 'Page refresh requested'
                                                            : 'Worker error observed';
            return seconds + ' — ' + (describeTASDiagnostic(event) || label);
        };
        const generateBugReport = () => {
            const report = getTASDiagnostics();
            const safeEvents = report.events.slice(-20).map(event => ({
                atMs: event.atMs, event: event.event, playerType: event.playerType, quality: event.quality,
                stage: event.stage, outcome: event.outcome, status: event.status, durationMs: event.durationMs,
                reason: event.reason, attempt: event.attempt, success: event.success, source: event.source
            }));
            // Last 50 lines keeps the report pasteable into a GitHub issue; the export keeps all 150.
            const consoleLines = report.consoleLog.slice(-50).map(entry => '+' + (entry.atMs / 1000).toFixed(1) + 's ' + entry.text.replaceAll('```', "'''"));
            const scriptChoice = script + (TAS_INSTALL_METHOD === 'uBlock Origin' ? ' (uBlock Origin)' : ' (userscript)');
            reportText.value = [
                '### Before submitting, please check',
                '',
                '- [ ] I am using the latest version (not a permalink)',
                '- [ ] I have restarted my browser / disabled and re-enabled uBlock Origin',
                '- [ ] I have checked [Known Extension Conflicts](https://github.com/ryanbr/TwitchAdSolutions/blob/master/README.md#known-extension-conflicts)',
                '',
                '### Which script are you using?',
                '',
                scriptChoice,
                '',
                '### Script version',
                '',
                script + ' ' + report.version,
                '',
                '### Browser',
                '',
                'Please fill in (not collected by the script).',
                '',
                '### Install method',
                '',
                TAS_INSTALL_METHOD === 'userscript'
                    ? 'Please fill in your userscript manager (not detected by the script).'
                    : TAS_INSTALL_METHOD,
                '',
                '### What happened?',
                '',
                'Please describe what you saw and what you expected.',
                '',
                '**Local diagnostic summary** (local diagnostic events; not proof of live playback):',
                '- Elapsed: ' + (report.elapsedMs / 1000).toFixed(1) + ' seconds',
                '',
                '**Current status:**',
                '```json',
                JSON.stringify(report.current, null, 2),
                '```',
                ...(report.playback ? [
                    '',
                    '**Playback snapshot:**',
                    '```json',
                    JSON.stringify(report.playback, null, 2),
                    '```'
                ] : []),
                '',
                '**Recent events (oldest first):**',
                ...(safeEvents.length ? safeEvents.map(event => '- ' + formatEvent(event)) : ['- None recorded.']),
                '',
                '### Console output',
                '',
                '```shell',
                ...(consoleLines.length ? consoleLines : ['No [AD DEBUG] lines recorded yet.']),
                '```',
                '',
                '### Other Twitch extensions installed',
                '',
                'Please list any other Twitch-related extensions (not detected by the script).',
                '',
                '### Troubleshooting',
                '',
                '- [ ] I have disabled ALL other Twitch-related extensions and the issue still occurs',
                '- [ ] Issue persists after clearing browser cache and restarting',
                '- [ ] Issue does NOT occur without the script installed',
                '',
                '> Review and complete this report before sharing. Console lines have channel names, URL paths and tokens replaced with placeholders; check them before sharing.'
            ].join('\n');
            bugReport.open = true;
            copyReport.hidden = false;
        };
        copyReport.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(reportText.value);
                feedback.textContent = 'Bug report copied. Review it before sharing.';
            } catch {
                reportText.focus();
                reportText.select();
                feedback.textContent = 'Clipboard unavailable. The report is selected; copy it manually after reviewing.';
            }
        });
        const validSettingValue = (field, value) => {
            if (value === null) return null;
            if (typeof value !== 'string') throw new Error('Settings values must be strings or null.');
            if (field.type === 'boolean') {
                if (value !== 'true' && value !== 'false') throw new Error('Invalid value for ' + field.key + '.');
            } else if (Array.isArray(field.type) && typeof field.type[0] === 'string') {
                if (!field.type.includes(value)) throw new Error('Invalid value for ' + field.key + '.');
            } else {
                const number = parseTASSettingNumber(value);
                const [min, max, step] = field.type;
                const steps = (number - min) / step;
                if (!Number.isFinite(number) || number < min || number > max
                    || Math.abs(steps - Math.round(steps)) > 1e-8) throw new Error('Invalid value for ' + field.key + '.');
                return String(number);
            }
            return value;
        };
        exportSettings.addEventListener('click', () => {
            try {
                const settings = Object.fromEntries(fields.map(field =>
                    [field.key, validSettingValue(field, localStorage.getItem(storageKey(field.key)))]));
                downloadJson('twitch-ad-solutions-settings.json', { schemaVersion: 1, script, settings });
                feedback.textContent = 'Settings backup downloaded.';
            } catch {
                feedback.textContent = 'Could not export settings. A saved value is invalid or browser storage is unavailable.';
            }
        });
        importSettings.addEventListener('click', () => settingsFile.click());
        settingsFile.addEventListener('change', async () => {
            const file = settingsFile.files?.[0];
            settingsFile.value = '';
            if (!file) return;
            const snapshot = new Map();
            try {
                if (file.size > 65536) throw new Error('Settings backup is too large to import.');
                const backup = JSON.parse(await file.text());
                if (!backup || backup.schemaVersion !== 1 || backup.script !== script
                    || !backup.settings || typeof backup.settings !== 'object' || Array.isArray(backup.settings)) {
                    throw new Error('This is not a compatible settings backup for ' + script + '.');
                }
                const byKey = new Map(fields.map(field => [field.key, field]));
                const settings = Object.entries(backup.settings).map(([key, value]) => {
                    if (!byKey.has(key)) throw new Error('Unknown setting: ' + key + '.');
                    return [key, validSettingValue(byKey.get(key), value)];
                });
                for (const field of fields) snapshot.set(storageKey(field.key), localStorage.getItem(storageKey(field.key)));
                for (const [key, value] of settings) {
                    if (value === null) localStorage.removeItem(storageKey(key));
                    else localStorage.setItem(storageKey(key), value);
                }
                populate(false);
                applyPresentation();
                feedback.textContent = 'Settings imported. Reload Twitch to apply playback changes.';
            } catch (error) {
                for (const [key, value] of snapshot) {
                    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Storage can remain unavailable. */ }
                }
                feedback.textContent = error instanceof Error ? error.message : 'Could not import settings.';
            }
        });
        const generateReport = create('button', actions, 'Generate bug report');
        generateReport.type = 'button';
        generateReport.addEventListener('click', generateBugReport);
        document.body.appendChild(host);
        try { applyPresentation(); } catch { /* Settings remain accessible without storage. */ }
        updateTASWorkerDiagnostic();
        state.render();
        window.twitchAdSolutionsTools = { openSettings: show, diagnostics: getTASDiagnostics };
    }
    function onContentLoaded() {
        initializeTASControls('vaft', '68.5.50');
        if (document.getElementById('seventv-extension')) {
            tasLog('[AD DEBUG] Warning: 7TV extension detected — may cause black screen or buffering issues. If you experience problems, try disabling 7TV.');
        }
        // Resume the player on tab focus if Twitch paused it during an ad on a hidden tab.
        // Previously also spoofed document.hidden / visibilityState / hasFocus and swallowed
        // the events on the capture phase. That broke other extensions that key off real
        // visibility (e.g. BetterTTV "Mute Invisible Player"). Resume-on-focus alone is
        // enough to keep playback alive across hidden→visible transitions during ads.
        // Sync'd with TTV-AB v6.5.0.
        let hiddenPlayback = null;
        const visibilityChange = () => {
            const playerAndState = getPlayerAndState();
            const video = playerAndState?.player?.getHTMLVideoElement?.();
            if (!video || playerAndState?.state?.props?.content?.type !== 'live') {
                hiddenPlayback = null;
                return;
            }
            const channel = getPlaybackChannelName(playerAndState);
            if (document.hidden) {
                hiddenPlayback = !video.paused && !video.ended ? { video, channel } : null;
                return;
            }
            if (!playerBufferState.hasStreamStarted) {
                playerBufferState.hasStreamStarted = true;
            }
            const hidden = hiddenPlayback;
            hiddenPlayback = null;
            if (hidden?.video === video && hidden.channel === channel && !playerBufferState.userPauseIntent && !video.ended && video.paused) {
                video.play()?.catch?.(() => {});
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
            for (let i = 0; i < keysToCache.length; i++) {
                cachedValues.set(keysToCache[i], localStorage.getItem(keysToCache[i]));
            }
            const realSetItem = localStorage.setItem;
            localStorage.setItem = maskAsNative(function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
            }, 'setItem');
            const realGetItem = localStorage.getItem;
            localStorage.getItem = maskAsNative(function(key) {
                if (cachedValues.has(key)) {
                    return cachedValues.get(key);
                }
                return realGetItem.apply(this, arguments);
            }, 'getItem');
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
        const lsReloadCooldown = parseTASSettingNumber(localStorage.getItem('twitchAdSolutions_reloadCooldownSeconds'));
        if (Number.isInteger(lsReloadCooldown) && lsReloadCooldown >= 0) {
            ReloadCooldownSeconds = lsReloadCooldown;
        }
        const lsDisableReloadCap = localStorage.getItem('twitchAdSolutions_disableReloadCap');
        if (lsDisableReloadCap !== null) {
            DisableReloadCap = lsDisableReloadCap === 'true';
        }
        const lsDriftRate = parseTASSettingNumber(localStorage.getItem('twitchAdSolutions_driftCorrectionRate'));
        if (Number.isFinite(lsDriftRate) && lsDriftRate >= 0) {
            DriftCorrectionRate = lsDriftRate;
        }
        const lsEarlyReload = parseTASSettingNumber(localStorage.getItem('twitchAdSolutions_earlyReloadPollThreshold'));
        if (Number.isInteger(lsEarlyReload) && lsEarlyReload >= 0) {
            EarlyReloadPollThreshold = lsEarlyReload;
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
            tasLog('[AD DEBUG] PreferLowQualityBackup disabled via localStorage — sticky CSAI path only, no autoplay fallback or escape hatch');
        }
        const lsFastAutoplay = localStorage.getItem('twitchAdSolutions_fastAutoplayFirstTry');
        if (lsFastAutoplay === 'false') {
            FastAutoplayFirstTry = false;
            tasLog('[AD DEBUG] FastAutoplayFirstTry disabled via localStorage — full Source-tier probe on every break (no autoplay fast-path)');
        }
        if (localStorage.getItem('twitchAdSolutions_keepBackupSessions') === 'false') {
            KeepBackupSessions = false;
            tasLog('[AD DEBUG] KeepBackupSessions disabled via localStorage — an ad-laden backup gets a new access token on every poll');
        }
        if (localStorage.getItem('twitchAdSolutions_untrackedReload') === 'false') {
            UntrackedReload = false;
            tasLog('[AD DEBUG] UntrackedReload disabled via localStorage — no player reload when an unregistered playlist carries ads');
        }
        if (localStorage.getItem('twitchAdSolutions_alignBackupSequence') === 'false') {
            AlignBackupSequence = false;
            tasLog('[AD DEBUG] AlignBackupSequence disabled via localStorage — backup playlists keep their own media sequence numbers');
        }
        const lsBackupSwapFirst = localStorage.getItem('twitchAdSolutions_backupSwapFirst');
        if (lsBackupSwapFirst === 'false') {
            BackupSwapFirst = false;
            tasLog('[AD DEBUG] BackupSwapFirst disabled via localStorage — using sticky CSAI path (strip on native stream)');
        }
        const lsDisableAdSpoofing = localStorage.getItem('twitchAdSolutions_disableAdSpoofing');
        if (lsDisableAdSpoofing === 'false') {
            DisableAdSpoofing = false;
            tasLog('[AD DEBUG] AdSpoofing enabled via localStorage opt-in; default is off. Spoof counts reset when the worker restarts.');
        }
        const lsRecoverFromSilentMute = localStorage.getItem('twitchAdSolutions_recoverFromSilentMute');
        if (lsRecoverFromSilentMute === 'false') {
            RecoverFromSilentMute = false;
            tasLog('[AD DEBUG] RecoverFromSilentMute disabled via localStorage — hard-reload backstop respects already-muted state, mid-session manual mutes preserved across reloads');
        }
        const lsDisablePostBreakWedge = localStorage.getItem('twitchAdSolutions_disablePostBreakWedge');
        if (lsDisablePostBreakWedge === 'true') {
            DisablePostBreakWedge = true;
            tasLog('[AD DEBUG] Post-break video-wedge recovery DISABLED via localStorage — audio-alive/video-frozen after a break will not be auto-recovered');
        }
        const lsHideAdOverlay = localStorage.getItem('twitchAdSolutions_hideAdOverlay');
        if (lsHideAdOverlay === 'true') {
            const style = document.createElement('style');
            style.textContent = '.tas-adblock-overlay { display: none !important; }';
            (document.head || document.documentElement).appendChild(style);
        }
    } catch {}
    tasLog('[AD DEBUG] Config: ReloadPlayerAfterAd = ' + ReloadPlayerAfterAd + ', ForceAccessTokenPlayerType = ' + ForceAccessTokenPlayerType + ', PinBackupPlayerType = ' + PinBackupPlayerType);
    hookWindowWorker();
    hookFetch();
    // Hook XHR to detect CSAI ad requests that bypass fetch
    const realXHROpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = maskAsNative(function(method, url) {
        if (typeof url === 'string' && url.includes('edge.ads.twitch.tv')) {
            const csaiType = url.includes('bp=midroll') ? 'midroll' : url.includes('bp=preroll') ? 'preroll' : 'unknown';
            countCsaiRequest(csaiType, 'xhr');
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
