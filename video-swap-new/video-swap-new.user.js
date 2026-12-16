// ==UserScript==
// @name         TwitchAdSolutions (video-swap-new)
// @namespace    https://github.com/ryanbr/TwitchAdSolutions
// @version      1.115
// @updateURL    https://github.com/ryanbr/TwitchAdSolutions/raw/master/video-swap-new/video-swap-new.user.js
// @downloadURL  https://github.com/ryanbr/TwitchAdSolutions/raw/master/video-swap-new/video-swap-new.user.js
// @description  Multiple solutions for blocking Twitch ads (video-swap-new)
// @author       pixeltris (original), ryanbr (fork)
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
(function() {
    // Skip injection in nested frames that aren't legitimate Twitch embed contexts.
    // Twitch's main channel page has 5+ hidden cross-origin iframes (auth, analytics,
    // ad SDK, etc.) and userscript managers / uBO inject into all matching ones. Each
    // becomes a racing instance that fights for player control. Only the top frame
    // hosts the player on twitch.tv/CHANNEL; nested auxiliary frames are noise.
    // Allow-list for nested-frame injection: Twitch's three documented embed contexts
    // (https://dev.twitch.tv/docs/embed/video-and-clips/) — preserves Twitch streams
    // embedded on third-party sites where the script runs in an iframe whose parent
    // is on a different origin.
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
            console.log('[AD DEBUG] video-swap-new skipped — nested frame on ' + _host + document.location.pathname + ' (not a Twitch embed). If you see this on twitch.tv/CHANNEL top frame, please report.');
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
            console.log('[AD DEBUG] video-swap-new skipped — clip editor page (' + _clipHost + _clipPath + ').');
            return;
        }
    }
    'use strict';
    const ourTwitchAdSolutionsVersion = 83;// Used to prevent conflicts with outdated versions of the scripts
    console.log('[AD DEBUG] TwitchAdSolutions video-swap-new v' + ourTwitchAdSolutionsVersion + ' loading');
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log('[AD DEBUG] CONFLICT: video-swap-new v' + ourTwitchAdSolutionsVersion + ' skipped — another script already active (v' + window.twitchAdSolutionsVersion + '). Remove duplicate scripts.');
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    function declareOptions(scope) {
        // Options / globals
        // 'embed' moved to end — field-observed Twitch returns GQL 'server error' for
        // streamPlaybackAccessToken on embed when requested from twitch.tv origin.
        scope.OPT_BACKUP_PLAYER_TYPES = [ 'popout', 'mobile_web', 'embed' ];
        scope.OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = 'popout';
        // 'twitch-stitched' catches the twitch-stitched-* DATERANGE class family
        // (-ad, -mid, -pod, etc.) without requiring an exact -ad suffix. Twitch-
        // prefixed so we don't re-introduce the PR #120 false-positive from bare
        // 'stitched' substring match.
        scope.AD_SIGNIFIERS = ['stitched-ad', 'EXT-X-CUE-OUT', 'twitch-stitched'];
        // Confirmed session/source metadata, never ad markers — filter from candidate log.
        // maf-ad/trigger joined them in v68.5.44: both appear outside ad breaks (trigger on
        // every poll of 4,664 measured), and both were dead signifiers that would have fired
        // on everything if Twitch ever put CLASS= before ID=.
        scope.KNOWN_NON_AD_SIGNIFIERS = ['twitch-session', 'twitch-stream-source', 'twitch-ad-quartile', 'twitch-assignment', 'twitch-maf-ad', 'twitch-trigger'];
        scope.AD_SEGMENT_URL_PATTERNS = ['/adsquared/', '/_404/', '/processing'];
        // Precompiled regexes shared across the stripAdSegments hot path. Declared
        // here (serialized into the worker blob with declareOptions) so literals
        // inside the per-line strip loop don't recompile on every iteration.
        scope.TWITCH_AD_URL_REWRITE_REGEX = /(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g;
        scope.URI_ATTRIBUTE_REGEX = /URI="([^"]+)"/;
        scope.LIVE_SIGNIFIER = ',live';
        scope.CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
        // These are only really for Worker scope...
        scope.StreamInfos = Object.create(null);
        scope.StreamInfosByUrl = Object.create(null);
        // Need this in both scopes. Window scope needs to update this to worker scope.
        scope.gql_device_id = null;
        scope.ClientIntegrityHeader = null;
        scope.AuthorizationHeader = undefined;
        scope.SimulatedAdsDepth = 0;
        scope.V2API = false;
        scope.IsAdStrippingEnabled = true;
        scope.AdSegmentCache = new Map();
        scope.AllSegmentsAreAdSegments = false;
        scope.ReloadPlayerAfterAd = true;// After the ad finishes do a player reload instead of pause/play
        scope.ReloadCooldownSeconds = 30;// Minimum seconds between reloads — breaks CSAI cascades triggered by reload
        scope.EarlyReloadPollThreshold = 5;// All-stripped polls before early reload (~2s each, so 5 = ~10s; 0 = disable)
        scope.PinBackupPlayerType = false;// If true, remember which backup player type worked and try it first on next ad break
        scope.DisableBackupSearch = false;// twitchAdSolutions_disableBackupSearch='true': never search for a backup stream, strip ads only
        scope.StreamInfoMaxAgeMs = 30 * 60 * 1000;
    }
    function createStreamInfo(channelName, usherParams) {
        return {
            ChannelName: channelName,
            LastSeenAt: Date.now(),
            UsherParams: usherParams,
            BackupEncodingsUrl: null,// usher URL the backup master came from — the base for resolving its relative URIs
            Urls: new Map(),
            RequestedAds: new Set(),
            Encodings: null,
            BackupEncodings: null,
            BackupEncodingsStatus: new Map(),
            BackupEncodingsPlayerTypeIndex: -1,
            PinnedBackupPlayerType: null,
            HasCheckedUnknownTags: false,
            HasConfirmedAdAttrs: false,
            HasLoggedAdAttributes: false,
            HasLoggedUnknownSignifiers: false,
            HasLoggedCsaiFastPath: false,
            HasLoggedCsaiToSsaiTransition: false,
            LastAdCachePruneAt: 0,
            LoggedAdCacheSize1k: false,
            IsMovingOffBackupEncodings: false,
            IsMidroll: false,
            IsStrippingAdSegments: false,
            NumStrippedAdSegments: 0,
            RecoverySegments: [],
            RecoverySegmentsAt: 0,// when RecoverySegments was last filled; an older cache is never replayed
            RecoveryStartSeq: undefined,
            CleanPlaylistCount: 0,
            PendingAdEndAt: 0,// Timestamp of first clean backup-poll seen this break — drives the bounce-tolerant max-wait escalation gate (TTV-AB v6.6.7 #1/#4)
            AdEndBounceCount: 0,// Count of ad-marker bounces while PendingAdEndAt is alive — telemetry only
            ConsecutiveZeroStripBreaks: 0,
            UseFallbackStream: false,
            LastCleanNativeM3U8: null,
            LastCleanNativePlaylistAt: 0,
            // Early reload + cooldown
            ConsecutiveAllStrippedPolls: 0,
            EarlyReloadTriggered: false,
            LastPlayerReload: 0,
            ReloadTimestamps: [],
            // Detection diagnostics
            LoggedOfflineTransition: false,
            ConsecutiveTokenFetchFailures: 0,
            LoggedTokenFailureStreak: false,
        };
    }
    function maskAsNative(fn, name) {
        fn.toString = () => 'function ' + name + '() { [native code] }';
        return fn;
    }
    function pruneStreamInfos() {
        const now = Date.now();
        // Never the most recently seen stream. A paused player stops polling, so LastSeenAt stops
        // moving; after 30 minutes paused this deleted the registration of the stream still on
        // screen, and on resume Twitch can keep fetching the same variant without a new master,
        // so its playlists -- ads included -- went through unprocessed. Older channels still
        // expire. (xBandaku/TwitchAdSolutions 5b3554f.)
        let newest = null;
        for (const channelName in StreamInfos) {
            const candidate = StreamInfos[channelName];
            if (candidate && candidate.LastSeenAt && (!newest || candidate.LastSeenAt >= newest.LastSeenAt)) {
                newest = candidate;
            }
        }
        for (const channelName in StreamInfos) {
            const streamInfo = StreamInfos[channelName];
            if (!streamInfo || !streamInfo.LastSeenAt || (streamInfo !== newest && (now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs)) {
                if (streamInfo && streamInfo.Urls) {
                    streamInfo.Urls.forEach((_, url) => { delete StreamInfosByUrl[url]; });
                }
                delete StreamInfos[channelName];
            }
        }
    }
    const loggedCsaiTypes = new Set();
    const CsaiAdHost = /(^|\.)edge\.ads\.twitch\.tv$/;
    const CsaiAdHostHint = /edge\.ads\.twitch\.tv/i;// Pre-filter for csaiAdRequestUrl; see there.
    // Host-exact, never a substring: 'https://example.com/t?r=edge.ads.twitch.tv' is not an ad
    // request. Returns the normalised URL so the bp= type test runs on a string even when the
    // caller passed a Request or a URL, which also lets the XHR hook drop its typeof gate.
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
    // Replay (VOD) ad blocking, as in vaft (68.5.20): a replay plays from usher /vod/, so its ads are
    // client-side only, and failing these requests like a network block makes the player go on to the video.
    // Live pages are never touched: the page test runs first. Opt out with twitchAdSolutions_disableVodAdBlock.
    let DisableVodAdBlock = false;
    try { DisableVodAdBlock = localStorage.getItem('twitchAdSolutions_disableVodAdBlock') === 'true'; } catch {}
    const VodAdRequestHosts = [CsaiAdHost, /(^|\.)amazon-adsystem\.com$/];
    let vodAdBlockCount = 0;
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
    let twitchPlayerAndState = null;
    let localStorageHookFailed = false;
    let lastReloadTimestamp = 0;
    let reloadTimestamps = [];
    let EscalatedFromCooldown = null;// tracks pre-escalation value so we can revert when the burst subsides
    const twitchWorkers = [];
    const workerStringConflicts = [
        'twitch',
        'isVariantA'// TwitchNoSub
    ];
    const workerStringAllow = [];
    const workerStringReinsert = [
        'isVariantA',// TwitchNoSub (prior to (0.9))
        'besuper/',// TwitchNoSub (0.9)
        '${patch_url}'// TwitchNoSub (0.9.1)
    ];
    function getCleanWorker(worker) {
        let root = null;
        let parent = null;
        let proto = worker;
        while (proto) {
            const workerString = proto.toString();
            if (workerStringConflicts.some((x) => workerString.includes(x)) && !workerStringAllow.some((x) => workerString.includes(x))) {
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
            } else {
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
        const hasAllow = workerStringAllow.some((x) => workerString.includes(x));
        const hasReinsert = workerStringReinsert.some((x) => workerString.includes(x));
        if (hasConflict && !hasAllow && !hasReinsert) {
            console.log('[AD DEBUG] Worker rejected — conflict string found: ' + workerStringConflicts.filter((x) => workerString.includes(x)).join(', '));
        }
        return !hasConflict || hasAllow || hasReinsert;
    }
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
                try { prefetchedWorkerJs = getWasmWorkerJs(twitchBlobUrl); } catch {}
                if (!prefetchedWorkerJs) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Failed to fetch worker JS — falling back to unmodified worker');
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
                    ${stripAdSegments.toString()}
                    ${fetchWithTimeout.toString()}
                    ${removeClientSideAdSlotMarkers.toString()}
                    ${processM3U8.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getAccessToken.toString()}
                    ${gqlRequest.toString()}
                    ${parseAttributes.toString()}
                    ${setStreamInfoUrls.toString()}
                    ${onFoundAd.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    ${absolutizePlaylistUris.toString()}
                    ${getStreamUrlForResolution.toString()}
                    ${updateAdblockBannerForStream.toString()}
                    ${pruneStreamInfos.toString()}
                    ${createStreamInfo.toString()}
                    const workerString = getWasmWorkerJs('${twitchBlobUrl.replaceAll("'", "%27")}');
                    declareOptions(self);
                    if (!self.__tasPruneInterval) {
                        self.__tasPruneInterval = setInterval(pruneStreamInfos, 5 * 60 * 1000);
                    }
                    ReloadPlayerAfterAd = ${ReloadPlayerAfterAd};
                    ReloadCooldownSeconds = ${ReloadCooldownSeconds};
                    EarlyReloadPollThreshold = ${EarlyReloadPollThreshold};
                    PinBackupPlayerType = ${PinBackupPlayerType};
                    DisableBackupSearch = ${DisableBackupSearch};
                    OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = ${JSON.stringify(OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE)};
                    gql_device_id = ${gql_device_id ? JSON.stringify(gql_device_id) : null};
                    AuthorizationHeader = ${AuthorizationHeader ? JSON.stringify(AuthorizationHeader) : undefined};
                    ClientIntegrityHeader = ${ClientIntegrityHeader ? JSON.stringify(ClientIntegrityHeader) : null};
                    self.addEventListener('message', function(e) {
                        if (e.data.key == 'UboUpdateDeviceId') {
                            gql_device_id = e.data.value;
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
                `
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
                    super(injectedBlobUrl, options);
                }
                twitchWorkers.length = 0;
                twitchWorkers.push(this);
                this.addEventListener('message', (e) => {
                    if (e.data.key == 'UboUpdateAdBanner') {
                        updateAdblockBanner(e.data);
                    } else if (e.data.key == 'UboReloadPlayer') {
                        reloadTwitchPlayer(false, e.data.kind);
                    } else if (e.data.key == 'UboPauseResumePlayer') {
                        reloadTwitchPlayer(true);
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
                // Worker crash recovery — IVS WASM worker can fire RuntimeError
                // (e.g. "index out of bounds") and die. A single crash fires multiple
                // error events; dedupe via a local flag. On first error, trigger a
                // player reload — Twitch re-spawns the worker as part of the new
                // player instance, and existing reload cooldown prevents restart loops.
                let crashed = false;
                this.addEventListener('error', (e) => {
                    if (crashed) return;
                    crashed = true;
                    console.log('[AD DEBUG] IVS WASM worker crashed: ' + ((e && e.message) || 'unknown error') + ' — triggering player reload to recover');
                    try { reloadTwitchPlayer(false); } catch (err) {
                        console.log('[AD DEBUG] Worker crash recovery failed: ' + err.message);
                    }
                });
            }
        }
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
    function setStreamInfoUrls(streamInfo, encodingsM3u8) {
        const lines = encodingsM3u8.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            // v2 API variant URLs are raw CDN URLs without '.m3u8' in the path.
            // Accept absolute URLs (containing '://') alongside '.m3u8' URLs.
            const trimmed = lines[i]?.trim();
            if (trimmed && !trimmed.startsWith('#') && (trimmed.includes('.m3u8') || trimmed.includes('://'))) {
                StreamInfosByUrl[lines[i].trimEnd()] = streamInfo;
            }
            const nextLine = lines[i + 1]?.trim();
            if (lines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(lines[i]);
                const resolution = attributes['RESOLUTION'];
                if (resolution) {
                    const resolutionInfo = {
                        Resolution: resolution,
                        FrameRate: attributes['FRAME-RATE'],
                        Url: lines[i + 1]
                    };
                    streamInfo.Urls.set(lines[i + 1].trimEnd(), resolutionInfo);
                }
            }
        }
    }
    function updateAdblockBannerForStream(streamInfo) {
        const isShowingAd = !!streamInfo.BackupEncodings;
        if (!isShowingAd && (streamInfo.IsStrippingAdSegments || streamInfo.NumStrippedAdSegments > 0)) {
            streamInfo.IsStrippingAdSegments = false;
            streamInfo.NumStrippedAdSegments = 0;
        }
        postMessage({
            key: 'UboUpdateAdBanner',
            isMidroll: streamInfo.IsMidroll,
            hasAds: isShowingAd,
            isStrippingAdSegments: streamInfo.IsStrippingAdSegments,
            numStrippedAdSegments: streamInfo.NumStrippedAdSegments,
            activeBackupPlayerType: streamInfo.BackupEncodingsPlayerTypeIndex >= 0 ? OPT_BACKUP_PLAYER_TYPES[streamInfo.BackupEncodingsPlayerTypeIndex] : null
        });
    }
    async function onFoundAd(streamInfo, textStr, reloadPlayer, realFetch, url, resolutionInfo) {
        let result = textStr;
        streamInfo.IsMidroll = textStr.includes('"MIDROLL"') || textStr.includes('"midroll"');
        // Track high-confidence ad markers to distinguish real ads from false-positive signifier matches.
        // These attributes are present on every real Twitch ad and absent from anything that could
        // false-positive (e.g. metadata containing the word 'stitched').
        if (!streamInfo.HasConfirmedAdAttrs) {
            streamInfo.HasConfirmedAdAttrs = textStr.includes('X-TV-TWITCH-AD-AD-SESSION-ID') || textStr.includes('X-TV-TWITCH-AD-RADS-TOKEN');
        }
        const playerTypes = [...OPT_BACKUP_PLAYER_TYPES];
        // Try pinned backup player type first if available
        if (PinBackupPlayerType && streamInfo.PinnedBackupPlayerType) {
            const pinnedIndex = playerTypes.indexOf(streamInfo.PinnedBackupPlayerType);
            if (pinnedIndex > 0) {
                playerTypes.splice(pinnedIndex, 1);
                playerTypes.unshift(streamInfo.PinnedBackupPlayerType);
            }
        }
        if (streamInfo.BackupEncodings && !streamInfo.BackupEncodings.includes(url)) {
            // Local catch as well as the timeout: this sits outside the search loop's try, and the
            // caller chain (processM3U8 -> processAfter) has none either, so a throw would leave the
            // m3u8 Promise unsettled. Falling through to the search below is the right answer for a
            // cached backup that will not answer.
            try {
                const streamM3u8Url = getStreamUrlForResolution(streamInfo.BackupEncodings, resolutionInfo);
                const streamM3u8Response = await fetchWithTimeout(realFetch, streamM3u8Url, 8000, 'Cached backup variant fetch');
                if (streamM3u8Response.status === 200) {
                    return absolutizePlaylistUris(await streamM3u8Response.text(), streamM3u8Url);
                }
            } catch {}
        }
        // After the cached-backup shortcut, not before it: the search stops at the first clean
        // type, so when that is the last one tried every type has a status, and an early return
        // here served the ad playlist for the rest of the break instead of the cached backup.
        if (streamInfo.BackupEncodingsStatus.size >= playerTypes.length) {
            return textStr;
        }
        // Opt-out: no search, and so no player reload after one either. The cached shortcut above
        // never applies when this is on, since no backup is ever stored.
        if (DisableBackupSearch) {
            return textStr;
        }
        const backupSearchStart = Date.now();
        let backupPlayerTypeInfo = '';
        for (let i = 0; i < playerTypes.length; i++) {
            const playerType = playerTypes[i];
            if (!streamInfo.BackupEncodingsStatus.has(playerType)) {
                try {
                    const accessTokenResponse = await getAccessToken(streamInfo.ChannelName, playerType);
                    if (accessTokenResponse != null && accessTokenResponse.status !== 200) {
                        let errorBody = '';
                        try { errorBody = ' — ' + (await accessTokenResponse.text()).substring(0, 200); } catch {}
                        console.log('[AD DEBUG] Access token HTTP ' + accessTokenResponse.status + ' for ' + playerType + (accessTokenResponse.status === 403 ? ' (integrity: ' + (ClientIntegrityHeader ? 'present' : 'missing') + ')' : '') + errorBody);
                        streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                        if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                            streamInfo.LoggedTokenFailureStreak = true;
                            console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                        }
                    }
                    if (accessTokenResponse != null && accessTokenResponse.status === 200) {
                        const accessToken = await accessTokenResponse.json();
                        // Twitch returns streamPlaybackAccessToken in two observed shapes:
                        //   { data: { streamPlaybackAccessToken: {...} } } (most player types)
                        //   { streamPlaybackAccessToken: {...} } (flatter, observed for 'embed')
                        // Accept either. Field-observed silently dropping embed backup otherwise.
                        const spat = accessToken?.data?.streamPlaybackAccessToken || accessToken?.streamPlaybackAccessToken;
                        if (!spat) {
                            const errInfo = accessToken?.errors ? ' errors: ' + JSON.stringify(accessToken.errors).substring(0, 300) : '';
                            console.log('[AD DEBUG] GQL response missing streamPlaybackAccessToken for ' + playerType + '. Response keys: ' + JSON.stringify(Object.keys(accessToken || {})) + errInfo);
                            streamInfo.ConsecutiveTokenFetchFailures = (streamInfo.ConsecutiveTokenFetchFailures || 0) + 1;
                            if (streamInfo.ConsecutiveTokenFetchFailures >= 3 && !streamInfo.LoggedTokenFailureStreak) {
                                streamInfo.LoggedTokenFailureStreak = true;
                                console.log('[AD DEBUG] Token fetch failed ' + streamInfo.ConsecutiveTokenFetchFailures + ' times consecutively across player types — possible Twitch detection / integrity rotation / rate limiting');
                            }
                            continue;
                        }
                        const urlInfo = new URL('https://usher.ttvnw.net/api/' + (V2API ? 'v2/' : '') + 'channel/hls/' + streamInfo.ChannelName + '.m3u8' + streamInfo.UsherParams);
                        urlInfo.searchParams.set('sig', spat.signature);
                        urlInfo.searchParams.set('token', spat.value);
                        const encodingsM3u8Response = await fetchWithTimeout(realFetch, urlInfo.href, 8000, 'Usher backup fetch (' + playerType + ')');
                        if (encodingsM3u8Response != null && encodingsM3u8Response.status !== 200) {
                            console.log('[AD DEBUG] Usher HTTP ' + encodingsM3u8Response.status + ' for ' + playerType);
                        }
                        if (encodingsM3u8Response != null && encodingsM3u8Response.status === 200) {
                            streamInfo.ConsecutiveTokenFetchFailures = 0;
                            streamInfo.LoggedTokenFailureStreak = false;
                            let encodingsM3u8 = await encodingsM3u8Response.text();
                            const streamM3u8Url = getStreamUrlForResolution(encodingsM3u8, resolutionInfo);
                            const streamM3u8Response = await fetchWithTimeout(realFetch, streamM3u8Url, 8000, 'Backup variant fetch (' + playerType + ')');
                            if (streamM3u8Response.status === 200) {
                                const backTextStr = absolutizePlaylistUris(await streamM3u8Response.text(), streamM3u8Url);
                                if ((!hasAdTags(backTextStr) && (SimulatedAdsDepth == 0 || i >= SimulatedAdsDepth - 1)) || i >= playerTypes.length - 1) {
                                    result = backTextStr;
                                    backupPlayerTypeInfo = ' (' + playerType + ')';
                                    streamInfo.BackupEncodingsStatus.set(playerType, 1);
                                    streamInfo.BackupEncodingsPlayerTypeIndex = i;
                                    if (PinBackupPlayerType) {
                                        streamInfo.PinnedBackupPlayerType = playerType;
                                    }
                                    if (streamInfo.Encodings != null) {
                                        // Low resolution streams will reduce the number of resolutions in the UI. To fix this we merge the low res URLs into the main m3u8
                                        const normalEncodingsM3u8 = streamInfo.Encodings;
                                        const normalLines = normalEncodingsM3u8.split(/\r?\n/);
                                        for (let j = 0; j < normalLines.length - 1; j++) {
                                            if (normalLines[j].startsWith('#EXT-X-STREAM-INF')) {
                                                const resSettings = parseAttributes(normalLines[j].substring(normalLines[j].indexOf(':') + 1));
                                                const lowResUrl = getStreamUrlForResolution(encodingsM3u8, streamInfo.Urls.get(normalLines[j + 1].trimEnd()));
                                                // The line immediately before the one referencing lowResUrl. This was
                                                // a RegExp built by interpolating lowResUrl, which comes from the remote
                                                // master playlist: a variant URL's '.', '?' and '+' are metacharacters,
                                                // so the match was only accidentally right, and a '(' would have thrown
                                                // SyntaxError out of the worker — no playlist, Twitch error #2000, the
                                                // v68.5.34 failure. Scanned rather than escaped because onFoundAd is
                                                // serialized into the worker blob, so a helper would need registering in
                                                // the blob's own toString list, which is the other half of the same trap.
                                                // The scan also fixes CRLF playlists: with \r\n, '^.*(?=\n' could never
                                                // match, because \r is a line terminator to '.' and to '^' alike.
                                                let lowResInf = null;
                                                if (typeof lowResUrl === 'string' && lowResUrl) {
                                                    const encodingsLines = encodingsM3u8.split(/\r?\n/);
                                                    for (let k = 1; k < encodingsLines.length; k++) {
                                                        if (encodingsLines[k].includes(lowResUrl)) {
                                                            lowResInf = encodingsLines[k - 1];
                                                            break;
                                                        }
                                                    }
                                                }
                                                if (!lowResInf) continue;
                                                const lowResSettings = parseAttributes(lowResInf.substring(lowResInf.indexOf(':') + 1));
                                                const codecsKey = 'CODECS';
                                                if (typeof resSettings[codecsKey] === 'string' && typeof lowResSettings[codecsKey] === 'string' &&
                                                    resSettings[codecsKey].length >= 3 && lowResSettings[codecsKey].length >= 3 &&
                                                    (resSettings[codecsKey].startsWith('hev') || resSettings[codecsKey].startsWith('hvc')) &&
                                                    resSettings[codecsKey].substring(0, 3) !== lowResSettings[codecsKey].substring(0, 3)
                                                ) {
                                                    console.log('swap ' + resSettings[codecsKey] + ' to ' + lowResSettings[codecsKey]);
                                                    normalLines[j] = normalLines[j].replace(/CODECS="[^"]+"/, `CODECS="${lowResSettings[codecsKey]}"`);
                                                    console.log(normalLines[j]);
                                                }
                                                normalLines[j + 1] = lowResUrl + ' '.repeat(j + 1);// The stream doesn't load unless each url line is unique
                                            }
                                        }
                                        encodingsM3u8 = normalLines.join('\n');
                                    }
                                    streamInfo.BackupEncodings = encodingsM3u8;
                                    streamInfo.BackupEncodingsUrl = urlInfo.href;
                                    setStreamInfoUrls(streamInfo, encodingsM3u8);
                                }
                            }
                        }
                    }
                } catch (err) { console.error(err); }
                if (streamInfo.BackupEncodingsStatus.get(playerType) === 1) {
                    break;
                } else {
                    streamInfo.BackupEncodingsStatus.set(playerType, 0);
                }
            }
        }
        console.log('Found ads, switch to backup' + backupPlayerTypeInfo + ' in ' + (Date.now() - backupSearchStart) + 'ms — signifiers: ' + getMatchedAdSignifiers(textStr).join(', '));
        if (reloadPlayer) {
            postMessage({key: ReloadPlayerAfterAd ? 'UboReloadPlayer' : 'UboPauseResumePlayer'});
        }
        updateAdblockBannerForStream(streamInfo);
        return result;
    }
    function hasAdTags(textStr) {
        return AD_SIGNIFIERS.some((s) => s && textStr.includes(s));
    }
    function getMatchedAdSignifiers(textStr) {
        return AD_SIGNIFIERS.filter((s) => textStr.includes(s));
    }
    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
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
        // Log potential ad markers that aren't in AD_SIGNIFIERS (candidates for future inclusion)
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
            // Substring check (not exact): a candidate is "known" if any AD_SIGNIFIER
            // appears within it. This handles prefix signifiers like 'twitch-stitched'
            // covering 'EXT-X-DATERANGE:CLASS="twitch-stitched-ad"' etc.
            const unknown = [...candidates].filter(c =>
                !AD_SIGNIFIERS.some(s => s && c.includes(s)) &&
                !KNOWN_NON_AD_SIGNIFIERS.some(s => s && c.includes(s))
            );
            if (unknown.length > 0) {
                streamInfo.HasLoggedUnknownSignifiers = true;
                console.log('[AD DEBUG] Potential ad markers seen but not in AD_SIGNIFIERS: ' + unknown.join(', ') + ' (candidates for future inclusion)');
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
            if (line.includes('X-TV-TWITCH-AD')) { lines[i] = line.replaceAll(TWITCH_AD_URL_REWRITE_REGEX, `$1${newAdUrl}$2`); }
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!line.includes(',live') || stripAllSegments || AllSegmentsAreAdSegments || inCueOut)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(segmentUrl, Date.now());
                hasStrippedAdSegments = true;
            } else if (i < lines.length - 1 && line.startsWith('#EXTINF') && AD_SEGMENT_URL_PATTERNS.some((p) => lines[i + 1].includes(p))) {
                console.log('[AD DEBUG] Ad segment detected via URL pattern: ' + lines[i + 1]);
                AdSegmentCache.set(lines[i + 1], Date.now());
                hasStrippedAdSegments = true;
                streamInfo.NumStrippedAdSegments++;
            } else if (i < lines.length - 1 && line.startsWith('#EXTINF') && line.includes(',live')) {
                liveSegments.push({ extinf: line, url: lines[i + 1] });
            } else if (line.startsWith('#EXT-X-PART:')) {
                // LL-HLS part: URI is inline as an attribute. Strip if it matches a known
                // ad URL (already in cache from a parallel EXTINF strip, or matches a URL pattern).
                // Without this, the player may use the parts path to fetch ad media via low-latency.
                const partUriMatch = line.match(URI_ATTRIBUTE_REGEX);
                const partUri = partUriMatch ? partUriMatch[1] : '';
                if (partUri && (AdSegmentCache.has(partUri) || AD_SEGMENT_URL_PATTERNS.some((p) => partUri.includes(p)))) {
                    AdSegmentCache.set(partUri, Date.now());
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
                let hintUrl = '';
                if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    hintUrl = line.substring('#EXT-X-TWITCH-PREFETCH:'.length).trim();
                } else {
                    const hintMatch = line.match(/URI="([^"]+)"/);
                    hintUrl = hintMatch ? hintMatch[1] : '';
                }
                if (hintUrl && (AdSegmentCache.has(hintUrl) || AD_SEGMENT_URL_PATTERNS.some((p) => hintUrl.includes(p)))) {
                    AdSegmentCache.set(hintUrl, Date.now());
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
            // Early reload: if recovery cache is thin (<3 segments), fire on first poll;
            // otherwise wait for EarlyReloadPollThreshold polls (~10s).
            const recoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;
            const effectiveThreshold = recoveryThin ? 1 : EarlyReloadPollThreshold;
            if (EarlyReloadPollThreshold > 0 && streamInfo.ConsecutiveAllStrippedPolls >= effectiveThreshold && !streamInfo.EarlyReloadTriggered) {
                streamInfo.EarlyReloadTriggered = true;
                const reason = recoveryThin ? ' (thin recovery cache: ' + (streamInfo.RecoverySegments?.length || 0) + ' segments)' : '';
                console.log('[AD DEBUG] Early reload triggered — ' + streamInfo.ConsecutiveAllStrippedPolls + ' consecutive all-stripped polls' + reason);
                // kind: 'early' tells the main-thread reload handler this is the thin-cache /
                // freeze-recovery fast path — bypass the cooldown gate that's meant to prevent
                // buffer-monitor reload spirals. Without it, the cooldown can defeat the
                // reload that's specifically designed to fire when the player is wedged.
                postMessage({ key: 'UboReloadPlayer', kind: 'early' });
            }
            // Primary: fresh full-playlist snapshot (< 1.5s old, must not itself contain ad markers)
            const snapshotAge = streamInfo.LastCleanNativePlaylistAt ? (Date.now() - streamInfo.LastCleanNativePlaylistAt) : Infinity;
            if (streamInfo.LastCleanNativeM3U8 && snapshotAge <= 1500 && !hasAdTags(streamInfo.LastCleanNativeM3U8)) {
                console.log('[AD DEBUG] All segments stripped — reusing last clean native playlist (' + snapshotAge + 'ms old)');
                streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
                return streamInfo.LastCleanNativeM3U8;
            }
            // Fallback: per-segment recovery cache (existing behavior)
            // Never replay a stale cache. This script strips every playlist it serves, so the cache
            // refills on every clean poll and is seconds old when a break starts; the bound only caps
            // one long all-ad stretch. (vaft strips ad polls alone, so its cache could be hours old:
            // 403 per segment, Error #2000.) 30s is the fork's field-tested bound. An unstamped cache (0) counts as stale. With nothing
            // left the cache reads as thin, which brings the early reload forward -- the right
            // response when there is nothing valid to replay. (xBandaku/TwitchAdSolutions 4ed37b8.)
            const recoveryAgeMs = Date.now() - (streamInfo.RecoverySegmentsAt || 0);
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0 && recoveryAgeMs > 30000) {
                console.log('[AD DEBUG] Recovery segments are ' + Math.round(recoveryAgeMs / 1000) + 's old — not replaying them (segments that old no longer load)');
                streamInfo.RecoverySegments = [];
                streamInfo.RecoveryStartSeq = undefined;
            }
            if (streamInfo.RecoverySegments && streamInfo.RecoverySegments.length > 0) {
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
            // Diagnostic: log once per streamInfo when the cache crosses 1000 entries,
            // so cache bloat from a future TTL/prune bug would surface in user reports
            // instead of staying invisible.
            if (AdSegmentCache.size > 1000 && !streamInfo.LoggedAdCacheSize1k) {
                streamInfo.LoggedAdCacheSize1k = true;
                console.log('[AD DEBUG] AdSegmentCache crossed 1000 entries (now ' + AdSegmentCache.size + ') — possible cache bloat');
            }
        }
        return lines.join('\n');
    }
    async function processM3U8(url, textStr, realFetch) {
        const streamInfo = StreamInfosByUrl[url];
        if (!streamInfo) {
            return textStr;
        }
        streamInfo.LastSeenAt = Date.now();
        if (!streamInfo.LoggedOfflineTransition && textStr.includes('#EXT-X-ENDLIST') && !textStr.includes('#EXTINF:')) {
            streamInfo.LoggedOfflineTransition = true;
            console.log('[AD DEBUG] Stream ended / offline shape detected — m3u8 has #EXT-X-ENDLIST with no segments. Possible Twitch detection response, broadcaster ended stream, or natural end-of-broadcast');
        }
        const currentResolution = streamInfo.Urls.get(url);
        if (!currentResolution) {
            return textStr;
        }
        if (!streamInfo.HasCheckedUnknownTags) {
            streamInfo.HasCheckedUnknownTags = true;
            const unknownAdTags = textStr.match(/#EXT[^:\n]*(?:ad|cue|scte|sponsor)[^:\n]{0,}/gi);
            if (unknownAdTags) {
                const unknown = unknownAdTags.filter(t => !AD_SIGNIFIERS.some(s => s && t.includes(s)));
                if (unknown.length > 0) {
                    console.log('[AD DEBUG] Unknown ad-related tags found: ' + [...new Set(unknown)].join(', '));
                }
            }
        }
        const haveAdTags = hasAdTags(textStr) || (SimulatedAdsDepth > 0 && (!streamInfo.BackupEncodings || !streamInfo.BackupEncodings.includes(url) || SimulatedAdsDepth - 1 > streamInfo.BackupEncodingsPlayerTypeIndex));
        // Cache the clean main stream m3u8 for all-stripped recovery fallback.
        // Updated during non-ad polls (outside of any ad break), so by the time an ad
        // break starts, streamInfo.LastCleanNativeM3U8 holds a snapshot ~1-2 seconds old
        // with several live segments. When heavy SSAI breaks leave the main playlist
        // entirely stripped, stripAdSegments replays this snapshot instead of the thin
        // RecoverySegments array — typically gives the player 4-6 live segments of
        // content vs the 1-2 cached individual segments.
        // Mirrors TTV-AB src/modules/processor.ts:733-736.
        if (!haveAdTags && !streamInfo.BackupEncodings && textStr.indexOf('#EXTINF') !== -1) {
            streamInfo.LastCleanNativeM3U8 = textStr;
            streamInfo.LastCleanNativePlaylistAt = Date.now();
        }
        if (streamInfo.BackupEncodings) {
            const streamM3u8Url = streamInfo.Encodings.match(/^https:.*\.m3u8$/m)?.[0];
            // Timeout, and null rather than a throw on failure: this ad-end poll runs on every
            // playlist refresh while a backup is serving, outside any catch and with none in the
            // caller chain — a hung fetch would block break-end detection and leave the stream on
            // the backup. Skipping one poll is harmless; the next refresh retries in ~2s.
            let streamM3u8Response = null;
            try { streamM3u8Response = await fetchWithTimeout(realFetch, streamM3u8Url, 8000, 'Ad-end main-stream poll'); } catch {}
            if (streamM3u8Response && streamM3u8Response.status == 200) {
                const streamM3u8 = await streamM3u8Response.text();
                if (streamM3u8 != null) {
                    if (!hasAdTags(streamM3u8) && SimulatedAdsDepth == 0) {
                        // Mark first candidate-end timestamp on the first clean main-stream poll seen this
                        // break, so the slow-path max-wait gate below can fire even if subsequent polls
                        // bounce back to ad-marked. Mirrors TTV-AB v6.6.7 #1.
                        if (!streamInfo.PendingAdEndAt) {
                            streamInfo.PendingAdEndAt = Date.now();
                        }
                        streamInfo.CleanPlaylistCount++;
                        // Check if the current playlist has live segments — if not, backup stream is dead
                        const hasLiveSegments = textStr.includes(LIVE_SIGNIFIER);
                        // Independent slow-path max-wait escalation — ends the visible ad cycle even
                        // when marker bouncing keeps CleanPlaylistCount below threshold. Without this,
                        // the player can be wedged on backup indefinitely on channels where Twitch flips
                        // markers in/out faster than 2 consecutive clean polls can land. Mirrors TTV-AB
                        // v6.6.7 #4 ("Decoupled Slow-Path Recovery from Clean-Count").
                        const adEndMaxWaitMs = 12000;
                        const elapsedSinceCandidate = Date.now() - streamInfo.PendingAdEndAt;
                        const slowPathReady = streamInfo.PendingAdEndAt > 0 && elapsedSinceCandidate >= adEndMaxWaitMs;
                        if (streamInfo.CleanPlaylistCount >= 2 || !hasLiveSegments || slowPathReady) {
                            if (slowPathReady && streamInfo.CleanPlaylistCount < 2) {
                                console.log('[AD DEBUG] Slow-path ad-end escalation — ' + (streamInfo.AdEndBounceCount || 0) + ' marker bounces, ' + (elapsedSinceCandidate / 1000).toFixed(1) + 's since first clean poll');
                            }
                            if (!hasLiveSegments) {
                                console.log('[AD DEBUG] Backup stream has no live segments — forcing immediate reload');
                            }
                            console.log('No more ads on main stream. Stripped ' + streamInfo.NumStrippedAdSegments + ' ad segments. ' + (ReloadPlayerAfterAd ? 'Triggering player reload to go back to main stream...' : 'Resuming playback...'));
                            // Only count toward false-positive guard if the m3u8 lacked high-confidence ad markers.
                            // Confirmed ads (with X-TV-TWITCH-AD-AD-SESSION-ID etc.) that produce 0 strips are real
                            // ads we successfully avoided via clean backup — not false positives.
                            if (streamInfo.NumStrippedAdSegments === 0 && !streamInfo.HasConfirmedAdAttrs) {
                                streamInfo.ConsecutiveZeroStripBreaks++;
                                if (streamInfo.ConsecutiveZeroStripBreaks >= 3) {
                                    console.log('[AD DEBUG] Warning: ' + streamInfo.ConsecutiveZeroStripBreaks + ' consecutive unconfirmed ad breaks with 0 segments stripped — possible false positive from ad signifiers');
                                }
                            } else if (streamInfo.NumStrippedAdSegments > 0) {
                                streamInfo.ConsecutiveZeroStripBreaks = 0;
                            }
                            streamInfo.HasConfirmedAdAttrs = false;
                            streamInfo.HasLoggedCsaiFastPath = false;
                            streamInfo.HasLoggedCsaiToSsaiTransition = false;
                            streamInfo.HasLoggedAdAttributes = false;
                            streamInfo.HasLoggedUnknownSignifiers = false;
                            streamInfo.RequestedAds?.clear?.();
                            streamInfo.ConsecutiveAllStrippedPolls = 0;
                            streamInfo.EarlyReloadTriggered = false;
                            streamInfo.IsMovingOffBackupEncodings = true;
                            streamInfo.BackupEncodings = null;
                            streamInfo.BackupEncodingsUrl = null;
                            streamInfo.BackupEncodingsStatus?.clear?.();
                            streamInfo.BackupEncodingsPlayerTypeIndex = -1;
                            streamInfo.CleanPlaylistCount = 0;
                            streamInfo.PendingAdEndAt = 0;
                            streamInfo.AdEndBounceCount = 0;
                            postMessage({key: ReloadPlayerAfterAd ? 'UboReloadPlayer' : 'UboPauseResumePlayer'});
                        }
                    } else {
                        // Bounce-tolerant reset: keep PendingAdEndAt alive across short flips back to ad-marked
                        // so the slow-path max-wait gate can still fire when bouncing markers prevent
                        // CleanPlaylistCount from reaching threshold. Mirrors TTV-AB v6.6.7 #1.
                        const adEndStalenessMs = 12000;
                        if (streamInfo.PendingAdEndAt && (Date.now() - streamInfo.PendingAdEndAt) < adEndStalenessMs) {
                            streamInfo.AdEndBounceCount = (streamInfo.AdEndBounceCount || 0) + 1;
                        } else {
                            streamInfo.PendingAdEndAt = 0;
                            streamInfo.AdEndBounceCount = 0;
                        }
                        streamInfo.CleanPlaylistCount = 0;
                        if (!streamM3u8.includes('"MIDROLL"') && !streamM3u8.includes('"midroll"')) {
                            const lines = streamM3u8.split(/\r?\n/);
                            for (let i = 0; i < lines.length; i++) {
                                const line = lines[i];
                                if (line.startsWith('#EXTINF') && lines.length > i + 1) {
                                    if (!line.includes(LIVE_SIGNIFIER) && !streamInfo.RequestedAds.has(lines[i + 1])) {
                                        // Only request one .ts file per .m3u8 request to avoid making too many requests
                                        streamInfo.RequestedAds.add(lines[i + 1]);
                                        fetch(lines[i + 1]).then((response) => response.blob()).catch(() => {});
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (streamInfo.BackupEncodings && haveAdTags) {
                textStr = await onFoundAd(streamInfo, textStr, true, realFetch, url, currentResolution);
            }
        } else if (haveAdTags && !streamInfo.IsMovingOffBackupEncodings) {
            // CSAI fast path: if all segments in the main stream are live, skip backup search.
            // CSAI ads are delivered outside the m3u8 — the main stream segments are clean.
            // Return the main stream directly, avoiding the backup stream switch that causes
            // a 20-40s rebuffer gap.
            const mainStreamLines = textStr.split(/\r?\n/);
            let hasNonLiveSegment = false;
            for (let i = 0; i < mainStreamLines.length; i++) {
                if (mainStreamLines[i].startsWith('#EXTINF') && !mainStreamLines[i].includes(LIVE_SIGNIFIER)) {
                    hasNonLiveSegment = true;
                    break;
                }
            }
            if (!hasNonLiveSegment) {
                if (!streamInfo.HasLoggedCsaiFastPath) {
                    streamInfo.HasLoggedCsaiFastPath = true;
                    // Reworded from "all segments live, skipping backup search" — the original
                    // wording read like a permanent state, but it only describes THIS poll.
                    // Twitch can shift mid-break from CSAI-only tracking pixels to SSAI stitched
                    // segments, at which point the backup search legitimately fires. The
                    // CSAI→SSAI transition is logged separately below.
                    console.log('[AD DEBUG] CSAI fast path — current poll has all-live segments, skipping backup search this poll (playlist may shift to SSAI on subsequent polls)');
                }
            } else {
                if (streamInfo.HasLoggedCsaiFastPath && !streamInfo.HasLoggedCsaiToSsaiTransition) {
                    streamInfo.HasLoggedCsaiToSsaiTransition = true;
                    console.log('[AD DEBUG] Playlist now contains stitched ad segments — CSAI fast path no longer applies, falling through to backup search');
                }
                textStr = await onFoundAd(streamInfo, textStr, true, realFetch, url, currentResolution);
            }
        }
        if (IsAdStrippingEnabled) {
            textStr = stripAdSegments(textStr, false, streamInfo);
        }
        updateAdblockBannerForStream(streamInfo);
        return textStr;
    }
    function hookWorkerFetch() {
        console.log('[AD DEBUG] hookWorkerFetch (video-swap-new)');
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
        fetch = async function(url, options) {
            if (typeof url === 'string') {
                if (AdSegmentCache.has(url)) {
                    return new Promise(function(resolve, reject) {
                        realFetch('data:video/mp4;base64,AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA', options).then(function(response) {
                            resolve(response);
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                }
                url = url.trimEnd();
                if (url.endsWith('m3u8')) {
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                const str = removeClientSideAdSlotMarkers(await processM3U8(url, await response.text(), realFetch));
                                resolve(new Response(str, {
                                    status: response.status,
                                    statusText: response.statusText,
                                    headers: response.headers
                                }));
                            } else {
                                resolve(response);
                            }
                        };
                        realFetch(url, options).then(function(response) {
                            return processAfter(response.clone())['catch'](function(err) {
                                servePlaylistUnmodified(err, response, resolve, reject);
                            });
                        })['catch'](function(err) {
                            const errMsg = String(err?.message || err);
                            if (err?.name !== 'AbortError' && !/cancel|abort/i.test(errMsg)) console.log('fetch hook err ' + err);
                            reject(err);
                        });
                    });
                }
                else if (url.includes('/channel/hls/') && !url.includes('picture-by-picture')) {
                    V2API = url.includes('/api/v2/');
                    const channelName = (new URL(url)).pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                    if (OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                        // parent_domains is used to determine if the player is embeded and stripping it gets rid of fake ads
                        const tempUrl = new URL(url);
                        tempUrl.searchParams.delete('parent_domains');
                        url = tempUrl.toString();
                    }
                    return new Promise(async function(resolve, reject) {
                        // - First m3u8 request is the m3u8 with the video encodings (360p,480p,720p,etc).
                        // - Second m3u8 request is the m3u8 for the given encoding obtained in the first request. At this point we will know if there's ads.
                        let streamInfo = StreamInfos[channelName];
                        if (streamInfo != null && streamInfo.Encodings != null) {
                            // Timeout AND a local catch: this probe runs on every master-playlist
                            // request inside a Promise executor with no catch, so an unhandled
                            // rejection would hang the player's m3u8 fetch instead of failing it.
                            // A timeout is treated as the non-200 it replaces.
                            let cachedEncodingsAlive = false;
                            try {
                                const probeUrl = streamInfo.Encodings.match(/^https:.*\.m3u8$/m)?.[0];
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
                        let serverTime = null;
                        if (streamInfo == null || streamInfo.Encodings == null) {
                            StreamInfos[channelName] = streamInfo = createStreamInfo(channelName, (new URL(url)).search);
                            const encodingsM3u8Response = await realFetch(url, options);
                            if (encodingsM3u8Response != null && encodingsM3u8Response.status === 200) {
                                const encodingsM3u8 = await encodingsM3u8Response.text();
                                streamInfo.Encodings = encodingsM3u8;
                                setStreamInfoUrls(streamInfo, encodingsM3u8);
                                serverTime = getServerTimeFromM3u8(encodingsM3u8);
                                const resolutionInfo = streamInfo.Urls.values().next().value;
                                // Timeout, null on failure: same uncaught Promise executor as the
                                // probe above. With no response there is nothing to hand back, so a
                                // timeout falls through to the normal resolve below instead of the
                                // pass-through, which still needs a real response to pass through.
                                let streamM3u8Response = null;
                                try { streamM3u8Response = await fetchWithTimeout(realFetch, resolutionInfo.Url, 8000, 'Session-setup variant probe'); } catch {}
                                if (streamM3u8Response && streamM3u8Response.status == 200) {
                                    const streamM3u8 = await streamM3u8Response.text();
                                    if (hasAdTags(streamM3u8) || SimulatedAdsDepth > 0) {
                                        await onFoundAd(streamInfo, streamM3u8, false, realFetch, resolutionInfo.Url, resolutionInfo);
                                    }
                                } else if (streamM3u8Response) {
                                    resolve(streamM3u8Response);
                                    return;
                                }
                            } else {
                                resolve(encodingsM3u8Response);
                                return;
                            }
                        }
                        if (!serverTime) {
                            const encodingsM3u8Response = await realFetch(url, options);
                            if (encodingsM3u8Response != null && encodingsM3u8Response.status === 200) {
                                serverTime = getServerTimeFromM3u8(await encodingsM3u8Response.text());
                            } else if (encodingsM3u8Response != null) {
                                // Twitch refused this master (offline, subscriber-only, region): pass that on
                                // rather than serve the cached master as a 200 the player keeps playing from.
                                resolve(encodingsM3u8Response);
                                return;
                            }
                        }
                        streamInfo.IsMovingOffBackupEncodings = false;
                        const servedMaster = streamInfo.BackupEncodings ? streamInfo.BackupEncodings : streamInfo.Encodings;
                        // Only the BACKUP master is foreign. The primary's own master is resolved
                        // by the player against this very request, so rewriting it could only
                        // introduce a difference — passing '' makes the helper a no-op there.
                        const servedBase = streamInfo.BackupEncodings ? (streamInfo.BackupEncodingsUrl || '') : '';
                        resolve(new Response(replaceServerTimeInM3u8(absolutizePlaylistUris(servedMaster, servedBase), serverTime)));
                    });
                }
            }
            return realFetch.apply(this, arguments);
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
    // Twitch cues the ad format that shrinks the stream into a corner beside a blank ad area
    // from a #EXT-X-DATERANGE with CLASS="twitch-maf-ad" in the live media playlist. We already
    // list that marker in AD_SIGNIFIERS, so the break is detected either way — but the line also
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
    function getStreamUrlForResolution(encodingsM3u8, resolutionInfo) {
        // A variant without RESOLUTION (an audio_only rendition, say) is never added to
        // streamInfo.Urls, so the HEVC merge loop passes undefined here for it. Reading
        // .Resolution then threw inside the search loop. The clean backup was still served --
        // result and status are set before the merge, so the catch is followed by a break -- but
        // the throw skipped storing BackupEncodings, so the cached-backup shortcut never engaged:
        // every ad-laden poll repeated the full token + usher search and logged the error again.
        // Returning null makes the merge skip that variant (lowResInf stays null) and the fetch
        // callers reject a null URL inside their own catch. No captured master has such a
        // variant yet -- all seven carry RESOLUTION on every one -- so this is latent, not live.
        // Gap found in rrro0orrr/TwitchAdSolutions b5b7139, which guards the merge call site only.
        if (!resolutionInfo || typeof resolutionInfo.Resolution !== 'string') { return null; }
        const encodingsLines = encodingsM3u8.split(/\r?\n/);
        const [targetWidth, targetHeight] = resolutionInfo.Resolution.split('x').map(Number);
        let matchedResolutionUrl = null;
        let matchedFrameRate = false;
        let closestResolutionUrl = null;
        let closestResolutionDifference = Infinity;
        for (let i = 0; i < encodingsLines.length - 1; i++) {
            // Accept v2 API variant URLs (raw CDN URLs without '.m3u8').
            const nextLine = encodingsLines[i + 1]?.trim();
            if (encodingsLines[i].startsWith('#EXT-X-STREAM-INF') && nextLine && !nextLine.startsWith('#') && (nextLine.includes('.m3u8') || nextLine.includes('://'))) {
                const attributes = parseAttributes(encodingsLines[i]);
                const resolution = attributes['RESOLUTION'];
                const frameRate = attributes['FRAME-RATE'];
                if (resolution) {
                    if (resolution == resolutionInfo.Resolution && (!matchedResolutionUrl || (!matchedFrameRate && frameRate == resolutionInfo.FrameRate))) {
                        matchedResolutionUrl = encodingsLines[i + 1];
                        matchedFrameRate = frameRate == resolutionInfo.FrameRate;
                        if (matchedFrameRate) {
                            return matchedResolutionUrl.trimEnd();
                        }
                    }
                    const [width, height] = resolution.split('x').map(Number);
                    const difference = Math.abs((width * height) - (targetWidth * targetHeight));
                    if (difference < closestResolutionDifference) {
                        closestResolutionUrl = encodingsLines[i + 1];
                        closestResolutionDifference = difference;
                    }
                }
            }
        }
        return closestResolutionUrl.trimEnd();
    }
    function getAccessToken(channelName, playerType) {
        const realPlayerType = playerType.replace('-ALT', '');
        const body = {
            operationName: 'PlaybackAccessToken',
            variables: {
                isLive: true,
                login: channelName,
                isVod: false,
                vodID: "",
                playerType: realPlayerType,
                platform: 'web'
            },
            extensions: {
                persistedQuery: {
                    version:1,
                    sha256Hash:"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9"
                }
            }
        };
        // Whether to send the request without the viewer's headers. gqlRequest used to read
        // playerType itself, which is not in its scope: #210 (2026-05-14) dropped the parameter
        // as unused, and every backup token request has thrown a ReferenceError since.
        return gqlRequest(body, playerType !== realPlayerType);
    }
    function gqlRequest(body, anonymousRequest = false) {
        if (!gql_device_id) {
            gql_device_id = '';
            const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
            for (let i = 0; i < 32; i += 1) {
                gql_device_id += chars.charAt(Math.floor(Math.random() * chars.length));
            }
        }
        let headers = {
            'Client-Id': CLIENT_ID,
            'X-Device-Id': gql_device_id,
            'Authorization': AuthorizationHeader,
            ...(ClientIntegrityHeader && {'Client-Integrity': ClientIntegrityHeader})
        };
        if (anonymousRequest) {
            headers = {
                'Client-Id': CLIENT_ID,
                'X-Device-Id': gql_device_id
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
            const timeoutId = setTimeout(() => {
                if (pendingFetchRequests.has(requestId)) {
                    pendingFetchRequests.delete(requestId);
                    reject(new Error('FetchRequest timed out'));
                }
            }, 15000);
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
                    const value = x.substring(idx +1);
                    const num = Number(value);
                    return [key, Number.isNaN(num) ? value.startsWith('"') ? JSON.parse(value) : value : num]
                }));
    }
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
            clearTimeout(timeoutId);
            const responseBody = await response.text();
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
                    if (typeof deviceId === 'string' && gql_device_id != deviceId) {
                        gql_device_id = deviceId;
                        postTwitchWorkerMessage('UboUpdateDeviceId', gql_device_id);
                    }
                    const clientIntegrityValue = gqlHeaders.get('Client-Integrity');
                    if (typeof clientIntegrityValue === 'string' && clientIntegrityValue !== ClientIntegrityHeader) {
                        postTwitchWorkerMessage('UpdateClientIntegrityHeader', ClientIntegrityHeader = clientIntegrityValue);
                    }
                    const authorizationValue = gqlHeaders.get('Authorization');
                    if (typeof authorizationValue === 'string' && authorizationValue !== AuthorizationHeader) {
                        postTwitchWorkerMessage('UpdateAuthorizationHeader', AuthorizationHeader = authorizationValue);
                    }
                    if (!hasLoggedHeaders && gql_device_id && AuthorizationHeader) {
                        hasLoggedHeaders = true;
                        console.log('[AD DEBUG] GQL headers captured — DeviceId: ' + (gql_device_id ? 'yes' : 'no') + ', Auth: ' + (AuthorizationHeader ? 'yes' : 'no') + ', Integrity: ' + (ClientIntegrityHeader ? 'yes' : 'no'));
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
                    if (OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE && init && typeof init.body === 'string' && init.body.includes('PlaybackAccessToken')) {
                        let replacedPlayerType = '';
                        // A body that names PlaybackAccessToken but is not JSON used to throw out of this
                        // hook and fail Twitch's own request. Fall through instead, as strip does: a null
                        // body rewrites nothing, and the request goes out unchanged. Not an early return,
                        // so the CSAI counter and anything else below still run.
                        let newBody = null;
                        try { newBody = JSON.parse(init.body); } catch {}
                        if (Array.isArray(newBody)) {
                            for (let i = 0; i < newBody.length; i++) {
                                if (newBody[i]?.variables?.playerType && newBody[i]?.variables?.playerType !== OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                                    replacedPlayerType = newBody[i].variables.playerType;
                                    newBody[i].variables.playerType = OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE;
                                }
                            }
                        } else {
                            if (newBody?.variables?.playerType && newBody?.variables?.playerType !== OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) {
                                replacedPlayerType = newBody.variables.playerType;
                                newBody.variables.playerType = OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE;
                            }
                        }
                        if (replacedPlayerType) {
                            console.log(`[AD DEBUG] Replaced '${replacedPlayerType}' player type with '${OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE}' player type`);
                            init.body = JSON.stringify(newBody);
                        }
                    }
                }
                const csaiUrl = csaiAdRequestUrl(requestUrl);
                if (csaiUrl) {
                    const csaiType = csaiUrl.includes('bp=midroll') ? 'midroll' : csaiUrl.includes('bp=preroll') ? 'preroll' : 'unknown';
                    if (!loggedCsaiTypes.has(csaiType)) {
                        loggedCsaiTypes.add(csaiType);
                        console.log('[AD DEBUG] CSAI ad request detected — type: ' + csaiType + ' (client-side ad insertion, not blockable via m3u8)');
                    }
                }
            }
            if (shouldBlockVodAdRequest(requestUrl, 'fetch')) {
                return Promise.reject(new TypeError('Failed to fetch'));
            }
            return realFetch.apply(this, arguments);
        }, 'fetch');
    }
    function updateAdblockBanner(data) {
        const playerRootDiv = document.querySelector('.video-player');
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
                if (!twitchPlayerAndState?.player?.core || !twitchPlayerAndState?.state) {
                    twitchPlayerAndState = getPlayerAndState();
                }
                const isLive = twitchPlayerAndState?.state?.props?.content?.type === 'live';
                const bannerText = 'Blocking' + (data.isMidroll ? ' midroll' : '') + ' ads' + (data.isStrippingAdSegments ? ' (stripping)' : '') + (data.activeBackupPlayerType ? ' (' + data.activeBackupPlayerType + ')' : '');
                if (adBlockDiv.P.textContent !== bannerText) { adBlockDiv.P.textContent = bannerText; }
                adBlockDiv.style.display = data.hasAds && isLive ? 'block' : 'none';
            }
        }
    }
    function monitorLiveStatus() {
        if (!twitchPlayerAndState?.player?.core || !twitchPlayerAndState?.state) {
            twitchPlayerAndState = getPlayerAndState();
        }
        const isLive = twitchPlayerAndState?.state?.props?.content?.type === 'live';
        if (!isLive) {
            updateAdblockBanner({
                hasAds: false
            });
        }
        setTimeout(monitorLiveStatus, 1000);
    }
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
            const rootNode = document.querySelector('#root');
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
        return  {
            player: player,
            state: finalPlayerState
        };
    }
    function reloadTwitchPlayer(isPausePlay, reloadKind) {
        const playerAndState = getPlayerAndState();
        if (!playerAndState) {
            console.log('Could not find react root');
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
        if (player.isPaused() || player.core?.paused) {
            return;
        }
        // Reload cooldown — skip if last reload was too recent (breaks CSAI cascades).
        // Early reloads (worker-triggered thin-cache / freeze-recovery fast path) bypass
        // the gate but still update bookkeeping so 3+ rapid early reloads still escalate
        // the cooldown the same way buffer-monitor reloads would.
        if (!isPausePlay && ReloadCooldownSeconds > 0) {
            const now = Date.now();
            const cooldownMs = ReloadCooldownSeconds * 1000;
            const isEarly = reloadKind === 'early';
            if (lastReloadTimestamp && now - lastReloadTimestamp < cooldownMs) {
                if (!isEarly) {
                    console.log('[AD DEBUG] Skipping reload — cooldown active (' + Math.round((cooldownMs - (now - lastReloadTimestamp)) / 1000) + 's remaining)');
                    return;
                }
                console.log('[AD DEBUG] Bypassing cooldown for early reload (thin-cache fast path) — ' + Math.round((cooldownMs - (now - lastReloadTimestamp)) / 1000) + 's would have remained');
            }
            // Auto-escalate: if 3+ reloads in 5 minutes, triple the cooldown
            reloadTimestamps.push(now);
            const fiveMinAgo = now - 300000;
            while (reloadTimestamps.length > 0 && reloadTimestamps[0] < fiveMinAgo) { reloadTimestamps.shift(); }
            if (reloadTimestamps.length >= 3 && ReloadCooldownSeconds < 90) {
                EscalatedFromCooldown = ReloadCooldownSeconds;
                ReloadCooldownSeconds = 90;
                console.log('[AD DEBUG] Auto-escalated reload cooldown to 90s (3+ reloads in 5 minutes)');
            } else if (EscalatedFromCooldown !== null && reloadTimestamps.length < 3) {
                console.log('[AD DEBUG] De-escalated reload cooldown back to ' + EscalatedFromCooldown + 's (burst subsided)');
                ReloadCooldownSeconds = EscalatedFromCooldown;
                EscalatedFromCooldown = null;
            }
            lastReloadTimestamp = now;
        }
        if (isPausePlay) {
            player.pause();
            player.play()?.catch?.(() => {});
            return;
        }
        if (document.pictureInPictureElement) {
            // Downgrade to pause/play to preserve PiP — setSrc exits PiP
            player.pause();
            player.play()?.catch?.(() => {});
            console.log('[AD DEBUG] Downgraded reload to pause/play to preserve PiP');
            return;
        }
        const lsKeyQuality = 'video-quality';
        const lsKeyMuted = 'video-muted';
        const lsKeyVolume = 'volume';
        const lsKeyLowLatency = 'lowLatencyModeEnabled';// Preserve user's low-latency toggle across reloads (TTV-AB parity)
        const lsKeyPersistence = 'persistenceEnabled';// Preserve autoplay/persistence toggle across reloads (TTV-AB parity)
        let currentQualityLS = null;
        let currentMutedLS = null;
        let currentVolumeLS = null;
        let currentLowLatencyLS = null;
        let currentPersistenceLS = null;
        try {
            currentQualityLS = localStorage.getItem(lsKeyQuality);
            currentMutedLS = localStorage.getItem(lsKeyMuted);
            currentVolumeLS = localStorage.getItem(lsKeyVolume);
            currentLowLatencyLS = localStorage.getItem(lsKeyLowLatency);
            currentPersistenceLS = localStorage.getItem(lsKeyPersistence);
            if (localStorageHookFailed && player?.core?.state) {
                localStorage.setItem(lsKeyMuted, JSON.stringify({default:player.core.state.muted}));
                localStorage.setItem(lsKeyVolume, player.core.state.volume);
            }
            if (player?.core?.state?.quality?.group && isFixedQualityPreference(currentQualityLS)) {
                localStorage.setItem(lsKeyQuality, JSON.stringify({default:player.core.state.quality.group}));
            }
        } catch {}
        // Pre-mute through hard reload (setSrc always tears down MSE) to hide the audio
        // click at the MSE discontinuity boundary. Restored on `canplay` with 1500ms cap.
        try {
            const v = document.querySelector('video');
            if (v && !v.muted) {
                v.muted = true;
                // Multi-event restore: canplay/playing/loadeddata — first-fired wins.
                let done = false;
                const restore = () => {
                    if (done) return;
                    done = true;
                    document.removeEventListener('canplay', listener, true);
                    document.removeEventListener('playing', listener, true);
                    document.removeEventListener('loadeddata', listener, true);
                    try {
                        const cur = document.querySelector('video');
                        if (cur) cur.muted = false;
                    } catch {}
                };
                const listener = (e) => {
                    if (e.target && e.target.tagName === 'VIDEO') restore();
                };
                document.addEventListener('canplay', listener, true);
                document.addEventListener('playing', listener, true);
                document.addEventListener('loadeddata', listener, true);
                setTimeout(restore, 4000);// Bumped 2500ms → 4000ms for Edge slow-init slack.
            }
        } catch {}
        playerState.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
        player.play()?.catch?.(() => {});
        // Always restore muted/volume state after reload — Chrome autoplay policy can force muted.
        // Block must always run: if Twitch hasn't written LS values yet (fresh session, private mode,
        // cleared cache), the video still needs unmute after Chrome's autoplay mute on reload.
        {
            setTimeout(() => {
                try {
                    if (currentQualityLS) {
                        localStorage.setItem(lsKeyQuality, currentQualityLS);
                    }
                    if (currentMutedLS) {
                        localStorage.setItem(lsKeyMuted, currentMutedLS);
                    }
                    if (currentVolumeLS) {
                        localStorage.setItem(lsKeyVolume, currentVolumeLS);
                    }
                    if (currentLowLatencyLS !== null) {
                        localStorage.setItem(lsKeyLowLatency, currentLowLatencyLS);
                    }
                    if (currentPersistenceLS !== null) {
                        localStorage.setItem(lsKeyPersistence, currentPersistenceLS);
                    }
                    const videos = document.getElementsByTagName('video');
                    // Respect user's mute intent: only force-unmute if LS didn't say mute.
                    // Twitch writes video-muted as '{"default":true}' when user muted via UI;
                    // Chrome autoplay policy can mute even if user didn't (no LS signal).
                    const userIntendedMute = currentMutedLS && currentMutedLS.includes('"default":true');
                    if (videos.length > 0 && videos[0].muted && !userIntendedMute) {
                        videos[0].muted = false;
                    }
                } catch {}
            }, 3000);
        }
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
    function onContentLoaded() {
        if (document.getElementById('seventv-extension')) {
            console.log('[AD DEBUG] Warning: 7TV extension detected — may cause black screen or buffering issues. If you experience problems, try disabling 7TV.');
        }
        // Resume the player on tab focus if Twitch paused it during an ad on a hidden tab.
        // Previously also spoofed document.hidden / visibilityState / hasFocus / mozHidden /
        // webkitHidden and swallowed the events on the capture phase. That broke other
        // extensions that key off real visibility (e.g. BetterTTV "Mute Invisible Player").
        // Resume-on-focus alone is enough to keep playback alive across hidden→visible
        // transitions during ads. Sync'd with TTV-AB v6.5.0.
        // Starts false, and a resume additionally requires having SEEN the tab go hidden. The old
        // `true` default meant a tab that was already hidden when the script loaded — or any
        // session where the hidden branch was skipped — would resume a paused video it had never
        // observed playing. Belt and braces with the reader above: if visibility is unreadable for
        // any reason, nothing is resumed rather than everything.
        let sawHidden = false;
        let wasVideoPlaying = false;
        const visibilityChange = () => {
            const videos = document.getElementsByTagName('video');
            if (videos.length === 0) return;
            if (isDocumentHidden()) {
                sawHidden = true;
                wasVideoPlaying = !videos[0].paused && !videos[0].ended;
                return;
            }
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
            if (sawHidden && wasVideoPlaying && !videos[0].ended && videos[0].paused) {
                videos[0].play()?.catch?.(() => {});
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
            // What real storage held for each key when this tab last synced it (vaft 68.5.62). getItem
            // serves the cache and only setItem used to update it, so a same-tab write around setItem
            // was invisible: FFZ's scroll-wheel volume saves with `localStorage.volume = x`, so a reload
            // restored the stale cached volume and the 3000ms restore wrote it back over FFZ's value.
            // Real storage differing from this snapshot means such a write happened, and getItem adopts
            // it. Other tabs fire a `storage` event, which updates the snapshot without adopting, so
            // this tab stays isolated from them exactly as before.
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
    window.reloadTwitchPlayer = reloadTwitchPlayer;
    declareOptions(window);
    try {
        const lsReloadAfterAd = localStorage.getItem('twitchAdSolutions_reloadPlayerAfterAd');
        if (lsReloadAfterAd !== null) {
            ReloadPlayerAfterAd = lsReloadAfterAd === 'true';
        }
        const lsPlayerType = localStorage.getItem('twitchAdSolutions_playerType');
        if (lsPlayerType !== null) {
            OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = lsPlayerType;
        }
        // A way back to stripping only, the behaviour from 2026-05-14 until backups were repaired in
        // 1.105, for anyone the working backup search causes trouble. Exact string; anything else
        // is reported rather than silently ignored.
        const lsDisableBackup = localStorage.getItem('twitchAdSolutions_disableBackupSearch');
        if (lsDisableBackup === 'true') {
            DisableBackupSearch = true;
            console.log('[AD DEBUG] Backup search disabled via localStorage — ads are stripped only, no backup stream');
        } else if (lsDisableBackup !== null) {
            console.log('[AD DEBUG] twitchAdSolutions_disableBackupSearch is ' + JSON.stringify(lsDisableBackup) + ' — only \'true\' turns it on, so the backup search stays on');
        }
        const lsPinBackup = localStorage.getItem('twitchAdSolutions_pinBackupPlayerType');
        if (lsPinBackup !== null) {
            PinBackupPlayerType = lsPinBackup === 'true';
        }
        const lsCooldown = parseInt(localStorage.getItem('twitchAdSolutions_reloadCooldownSeconds'));
        if (!isNaN(lsCooldown) && lsCooldown >= 0) {
            ReloadCooldownSeconds = lsCooldown;
        }
        const lsEarlyReload = parseInt(localStorage.getItem('twitchAdSolutions_earlyReloadPollThreshold'));
        if (!isNaN(lsEarlyReload) && lsEarlyReload >= 0) {
            EarlyReloadPollThreshold = lsEarlyReload;
        }
        const lsHideAdOverlay = localStorage.getItem('twitchAdSolutions_hideAdOverlay');
        if (lsHideAdOverlay === 'true') {
            const style = document.createElement('style');
            style.textContent = '.tas-adblock-overlay { display: none !important; }';
            (document.head || document.documentElement).appendChild(style);
        }
    } catch {}
    console.log('[AD DEBUG] Config: ReloadPlayerAfterAd = ' + ReloadPlayerAfterAd + ', ForceAccessTokenPlayerType = ' + OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE + ', PinBackupPlayerType = ' + PinBackupPlayerType);
    hookWindowWorker();
    hookFetch();
    const realXHROpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = maskAsNative(function(method, url) {
        const csaiUrl = csaiAdRequestUrl(url);
        if (csaiUrl) {
            const csaiType = csaiUrl.includes('bp=midroll') ? 'midroll' : csaiUrl.includes('bp=preroll') ? 'preroll' : 'unknown';
            const xhrKey = csaiType + '-xhr';
            if (!loggedCsaiTypes.has(xhrKey)) {
                loggedCsaiTypes.add(xhrKey);
                console.log('[AD DEBUG] CSAI ad request (XHR) detected — type: ' + csaiType);
            }
        }
        if (shouldBlockVodAdRequest(url, 'xhr')) {
            // .invalid never resolves, so the request fails with an ordinary network error.
            arguments[1] = 'https://blocked-vod-ad.invalid/';
        }
        return realXHROpen.apply(this, arguments);
    }, 'open');
    monitorLiveStatus();
    if (document.readyState === "complete" || document.readyState === "interactive") {
        onContentLoaded();
    } else {
        window.addEventListener("DOMContentLoaded", function() {
            onContentLoaded();
        });
    }
    window.simulateAds = (depth) => {
        if (depth === undefined || depth < 0) {
            console.log('Ad depth paramter required (0 = no simulated ad, 1+ = use backup player for given depth)');
            return;
        }
        postTwitchWorkerMessage('SimulateAds', depth);
    };
    window.allSegmentsAreAdSegments = () => {
        postTwitchWorkerMessage('AllSegmentsAreAdSegments');
    };
})();