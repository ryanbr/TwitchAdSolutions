// ==UserScript==
// @name         TwitchAdSolutions (strip) - BAD, DON'T USE THIS
// @namespace    https://github.com/ryanbr/TwitchAdSolutions
// @version      1.21
// @description  Multiple solutions for blocking Twitch ads (strip)
// @updateURL    https://github.com/ryanbr/TwitchAdSolutions/raw/master/strip/strip.user.js
// @downloadURL  https://github.com/ryanbr/TwitchAdSolutions/raw/master/strip/strip.user.js
// @author       pixeltris (original), ryanbr (fork)
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @inject-into  page
// @grant        none
// ==/UserScript==
(function() {
    'use strict';
    const ourTwitchAdSolutionsVersion = 38;// Used to prevent conflicts with outdated versions of the scripts
    if (typeof window.twitchAdSolutionsVersion !== 'undefined' && window.twitchAdSolutionsVersion >= ourTwitchAdSolutionsVersion) {
        console.log("skipping strip as there's another script active. ourVersion:" + ourTwitchAdSolutionsVersion + " activeVersion:" + window.twitchAdSolutionsVersion);
        // Leave the marker alone: it names the script that is running. Lowering it to strip's own
        // number let a duplicate install of a newer script (vaft as userscript + uBO, strip loaded
        // between them) see a stale low marker and start a second copy of itself.
        return;
    }
    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;
    function declareOptions(scope) {
        scope.ReloadPlayerAfterAds = false;// Doesn't seem to help with high latency
        scope.ReloadPlayerDelay = 10000;
        scope.LastPlayerReload = 0;
        scope.ForceAccessTokenPlayerType = 'site';
        scope.DisableMatureConentPopup = false;// If true this avoids having to log in to watch age gated content
        scope.AdSegmentCache = new Map();
        scope.NumStrippedSegments = 0;
        scope.M3U8Whitelist = new Set();
        scope.M3U8ChannelCache = new Map();
        scope.V2API = false;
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
        // Cheap necessary condition before the parse (cf. gqlHostHint): the hostname can only
        // end with the ad host if the URL contains it. new URL() is ~229x dearer than this test
        // and the hook runs on every fetch. Case-insensitive: EDGE.ADS.TWITCH.TV is valid.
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
    let localStorageHookFailed = false;
    let adBlockDiv = null;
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
                    Object.setPrototypeOf(parent, Object.getPrototypeOf(proto));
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
            Object.setPrototypeOf(reinsert[i], parent);
            parent = reinsert[i];
        }
        return parent;
    }
    function isValidWorker(worker) {
        const workerString = worker.toString();
        return !workerStringConflicts.some((x) => workerString.includes(x))
            || workerStringAllow.some((x) => workerString.includes(x))
            || workerStringReinsert.some((x) => workerString.includes(x));
    }
    function hookWindowWorker() {
        const reinsert = getWorkersForReinsert(window.Worker);
        const newWorker = class Worker extends (getCleanWorker(window.Worker) || window.Worker) {
            constructor(twitchBlobUrl, options) {
                let isTwitchWorker = false;
                try {
                    isTwitchWorker = new URL(twitchBlobUrl).origin.endsWith('.twitch.tv');
                } catch {}
                if (!isTwitchWorker) {
                    super(twitchBlobUrl, options);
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
                    ${stripAdSegments.toString()}
                    ${hookWorkerFetch.toString()}
                    ${declareOptions.toString()}
                    ${getWasmWorkerJs.toString()}
                    ${getServerTimeFromM3u8.toString()}
                    ${replaceServerTimeInM3u8.toString()}
                    const workerString = getWasmWorkerJs('${twitchBlobUrl.replaceAll("'", "%27")}');
                    declareOptions(self);
                    hookWorkerFetch();
                    eval(workerString);
                `;
                if (alreadyHooked) {
                    super(twitchBlobUrl, options);
                    console.log('[AD DEBUG] Worker already hooked — reusing without re-injection');
                } else {
                    super(URL.createObjectURL(new Blob([newBlobStr])), options);
                }
                twitchWorkers.length = 0;
                twitchWorkers.push(this);
                this.addEventListener('message', (e) => {
                    if (e.data.key == 'ReloadPlayer') {
                        reloadTwitchPlayer();
                    } else if (e.data.key == 'UpdateAdBlockBannerStripping') {
                        // Look it up again once it has left the page: Twitch rebuilds the player
                        // (channel change, reload), and a reference kept from the old one updates a
                        // detached element, so the banner never showed again until a page reload.
                        if (adBlockDiv == null || !adBlockDiv.isConnected) {
                            adBlockDiv = getAdBlockDiv();
                        }
                        if (adBlockDiv != null) {
                            if (e.data.isStrippingAdSegments) {
                                const bannerText = 'Stripping' + (e.data.isMidroll ? ' midroll' : '') + ' ads' + (e.data.numStrippedAdSegments > 0 ? ` (${e.data.numStrippedAdSegments})` : '');
                                if (adBlockDiv.P.textContent !== bannerText) { adBlockDiv.P.textContent = bannerText; }
                                adBlockDiv.style.display = 'block';
                            } else {
                                adBlockDiv.style.display = 'none';
                            }
                        }
                    }
                });
                function getAdBlockDiv() {
                    //To display a notification to the user, that an ad is being blocked.
                    const playerRootDiv = document.querySelector('.video-player');
                    let adBlockDiv = null;
                    if (playerRootDiv != null) {
                        adBlockDiv = playerRootDiv.querySelector('.tas-adblock-overlay');
                        if (adBlockDiv == null) {
                            adBlockDiv = document.createElement('div');
                            adBlockDiv.className = 'tas-adblock-overlay';
                            adBlockDiv.innerHTML = '<div class="player-adblock-notice" style="color: white; background-color: rgba(0, 0, 0, 0.8); position: absolute; top: 0px; left: 0px; padding: 5px;"><p></p></div>';
                            adBlockDiv.style.display = 'none';
                            adBlockDiv.P = adBlockDiv.querySelector('p');
                            playerRootDiv.appendChild(adBlockDiv);
                        }
                    }
                    return adBlockDiv;
                }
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
    function getWasmWorkerJs(twitchBlobUrl) {
        const req = new XMLHttpRequest();
        req.open('GET', twitchBlobUrl, false);
        req.overrideMimeType("text/javascript");
        req.send();
        return req.responseText;
    }
    function hookWorkerFetch() {
        console.log('hookWorkerFetch (strip)');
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
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                resolve(await realFetch('data:video/mp4;base64,AAAAKGZ0eXBtcDQyAAAAAWlzb21tcDQyZGFzaGF2YzFpc282aGxzZgAABEltb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAYagAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADAAABqHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAURtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAADvbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAACzc3RibAAAAGdzdHNkAAAAAAAAAAEAAABXbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAAAAAAAAAAAWAgIACEZAGgICAAQIAAAAQc3R0cwAAAAAAAAAAAAAAEHN0c2MAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAeV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAGBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAA9CQAAAAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABLG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAOxzdGJsAAAAoHN0c2QAAAAAAAAAAQAAAJBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAOmF2Y0MBTUAe/+EAI2dNQB6WUoFAX/LgLUBAQFAAAD6AAA6mDgAAHoQAA9CW7y4KAQAEaOuPIAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAC4AAAAAAoAAAAAAACB0cmV4AAAAAAAAAAIAAAABAACCNQAAAAACQAAA'));
                            } else {
                                resolve(response);
                            }
                        };
                        realFetch(url, options).then(function(response) {
                            return processAfter(response);
                        })['catch'](function(err) {
                            reject(err);
                        });
                    });
                }
                if (M3U8Whitelist.has(url)) {
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                resolve(new Response(stripAdSegments(await response.text())));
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
                    return new Promise(function(resolve, reject) {
                        const processAfter = async function(response) {
                            if (response.status === 200) {
                                const channelName = (new URL(url)).pathname.match(/([^\/]+)(?=\.\w+$)/)?.[0];
                                let encodingsM3u8 = await response.text();
                                const cachedM3u8 = M3U8ChannelCache.get(channelName);
                                if (cachedM3u8 && (await realFetch(cachedM3u8.match(/^https:.*\.m3u8$/m)?.[0])).status === 200) {
                                    encodingsM3u8 = replaceServerTimeInM3u8(cachedM3u8, getServerTimeFromM3u8(encodingsM3u8));
                                } else if (encodingsM3u8.includes('.m3u8')) {
                                    M3U8ChannelCache.set(channelName, encodingsM3u8);
                                }
                                const lines = encodingsM3u8.replaceAll('\r', '').split('\n');
                                for (let i = 0; i < lines.length - 1; i++) {
                                    if (lines[i].startsWith('#EXT-X-STREAM-INF') && lines[i + 1].includes('.m3u8')) {
                                        M3U8Whitelist.add(lines[i + 1]);
                                    }
                                }
                                resolve(new Response(encodingsM3u8));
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
    function stripAdSegments(textStr, stripAllSegments) {
        let hasStrippedAdSegments = false;
        let isMidroll = false;
        const lines = textStr.replaceAll('\r', '').split('\n');
        const newAdUrl = 'https://twitch.tv';
        let isLastSegmentLive = false;
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            // Remove tracking urls which appear in the overlay UI
            if (line.includes('X-TV-TWITCH-AD')) {
                lines[i] = line.replaceAll(/(X-TV-TWITCH-AD(?:-[A-Z]+)*-URLS?=")[^"]*(")/g, `$1${newAdUrl}$2`);
            }
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!line.includes(',live') || stripAllSegments)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    NumStrippedSegments++;
                }
                AdSegmentCache.set(segmentUrl, Date.now());
                hasStrippedAdSegments = true;
            }
            if (line.startsWith('#EXTINF')) {
                isLastSegmentLive = line.includes(',live');
            }
            if (line.includes('stitched-ad')) {
                hasStrippedAdSegments = true;
                isLastSegmentLive = false;
            }
            if (line.includes('"MIDROLL"') || line.includes('"midroll"')) {
                isMidroll = true;
            }
        }
        if (isLastSegmentLive) {
            // NOTE: If the player position is far behind the buffer position it'll hide the banner before playback
            hasStrippedAdSegments = false;
        }
        if (hasStrippedAdSegments) {
            // No low latency during ads (otherwise it's possible for the player to prefetch and display ad segments)
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    lines[i] = '';
                }
            }
        } else {
            if (NumStrippedSegments > 0 && ReloadPlayerAfterAds) {
                postMessage({key:'ReloadPlayer'});
            }
            NumStrippedSegments = 0;
        }
        AdSegmentCache.forEach((value, key, map) => {
            if (value < Date.now() - 120000) {
                map.delete(key);
            }
        });
        postMessage({
            key: 'UpdateAdBlockBannerStripping',
            isStrippingAdSegments: hasStrippedAdSegments,
            numStrippedAdSegments: NumStrippedSegments,
            isMidroll: isMidroll
        });
        return lines.join('\n');
    }
    function hookFetch() {
        const realFetch = window.fetch;
        window.realFetch = realFetch;
        // Cheap case-insensitive pre-filter before the URL parse below; new URL() lowercases
        // the host, so a plain .includes() would miss 'https://GQL.TWITCH.TV/gql'.
        const gqlHostHint = /gql\.twitch\.tv/i;
        window.fetch = function(url, init, ...args) {
            // fetch() takes a string, a URL or a Request; gating on a string skipped the other two.
            const requestUrl = typeof url === 'string' ? url
                : url instanceof URL ? url.href
                : (typeof Request !== 'undefined' && url instanceof Request) ? url.url
                : '';
            let gqlUrl;
            if (requestUrl && gqlHostHint.test(requestUrl)) {
                try { gqlUrl = new URL(requestUrl, location.href); } catch {}
            }
            if (requestUrl) {
                // Twitch's GQL endpoint by exact origin + path, as in vaft, not a substring test for
                // "gql", which rewrote any request whose URL carried those letters. The body rewrites
                // need a string body, so a missing init no longer throws out of this hook and kills
                // the caller's own request.
                if (gqlUrl && gqlUrl.origin === 'https://gql.twitch.tv' && gqlUrl.pathname === '/gql'
                    && !gqlUrl.username && !gqlUrl.password && init && typeof init.body === 'string') {
                    // The picture-by-picture mini player Twitch opens beside an ad. A capture (2026-12-03)
                    // showed its stream carries its own stitched ad pod, a different ad decision from the
                    // main stream's, and nothing here strips it: the playlist hook skips its master, so none of
                    // its variants reach M3U8Whitelist. Empty the token request so the mini player never
                    // gets a stream, as vaft and video-swap-new already do.
                    if (init.body.includes('PlaybackAccessToken') && init.body.includes('picture-by-picture')) {
                        init.body = '';
                    }
                    if (ForceAccessTokenPlayerType && init.body.includes('PlaybackAccessToken') && !init.body.includes('picture-by-picture') && !init.body.includes('frontpage')) {
                        let replacedPlayerType = '';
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
                            console.log(`Replaced '${replacedPlayerType}' player type with '${ForceAccessTokenPlayerType}' player type`);
                            init.body = JSON.stringify(newBody);
                        }
                    }
                    if (DisableMatureConentPopup) {
                        let newBody2 = null;
                        try { newBody2 = JSON.parse(init.body); } catch {}
                        if (Array.isArray(newBody2)) {
                            let hasRemovedClassification = false;
                            for (let i = 0; i < newBody2.length; i++) {
                                if (newBody2[i]?.operationName == 'ContentClassificationContext') {
                                    hasRemovedClassification = true;
                                    // Doesn't seem like it if we remove this element from the array so instead we duplicate another entry into this index. TODO: Find out why
                                    newBody2[i] = newBody2[i == 0 && newBody2.length > 1 ? 1 : 0];
                                }
                            }
                            if (hasRemovedClassification) {
                                init.body = JSON.stringify(newBody2);
                            }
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
        };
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
    function reloadTwitchPlayer(isPausePlay) {
        // Taken from ttv-tools / ffz
        // https://github.com/Nerixyz/ttv-tools/blob/master/src/context/twitch-player.ts
        // https://github.com/FrankerFaceZ/FrankerFaceZ/blob/master/src/sites/twitch-twilight/modules/player.jsx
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
            if (reactRootNode == null) {
                const containerName = Object.keys(rootNode).find(x => x.startsWith('__reactContainer'));
                if (containerName != null) {
                    reactRootNode = rootNode[containerName];
                }
            }
            return reactRootNode;
        }
        const reactRootNode = findReactRootNode();
        if (!reactRootNode) {
            console.log('Could not find react root');
            return;
        }
        let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);
        player = player && player.props && player.props.mediaPlayerInstance ? player.props.mediaPlayerInstance : null;
        const playerState = findReactNode(reactRootNode, node => node.setSrc && node.setInitialPlaybackSettings);
        if (!player) {
            console.log('Could not find player');
            return;
        }
        if (!playerState) {
            console.log('Could not find player state');
            return;
        }
        if (player.paused || player.core?.paused) {
            return;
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
        if (LastPlayerReload > Date.now() - ReloadPlayerDelay) {
            return;
        }
        LastPlayerReload = Date.now();
        const lsKeyQuality = 'video-quality';
        const lsKeyMuted = 'video-muted';
        const lsKeyVolume = 'volume';
        let currentQualityLS = null;
        let currentMutedLS = null;
        let currentVolumeLS = null;
        try {
            currentQualityLS = localStorage.getItem(lsKeyQuality);
            currentMutedLS = localStorage.getItem(lsKeyMuted);
            currentVolumeLS = localStorage.getItem(lsKeyVolume);
            if (localStorageHookFailed && player?.core?.state) {
                localStorage.setItem(lsKeyMuted, JSON.stringify({default:player.core.state.muted}));
                localStorage.setItem(lsKeyVolume, player.core.state.volume);
            }
            if (localStorageHookFailed && player?.core?.state?.quality?.group && isFixedQualityPreference(currentQualityLS)) {
                localStorage.setItem(lsKeyQuality, JSON.stringify({default:player.core.state.quality.group}));
            }
        } catch {}
        console.log('Reloading Twitch player');
        playerState.setSrc({ isNewMediaPlayerInstance: true, refreshAccessToken: true });
        player.play()?.catch?.(() => {});
        if (localStorageHookFailed && (currentQualityLS || currentMutedLS || currentVolumeLS)) {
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
                } catch {}
            }, 3000);
        }
    }
    function onContentLoaded() {
        if (document.getElementById('seventv-extension')) {
            console.log('[AD DEBUG] Warning: 7TV extension detected — may cause black screen or buffering issues. If you experience problems, try disabling 7TV.');
        }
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
            localStorage.setItem = function(key, value) {
                if (cachedValues.has(key)) {
                    cachedValues.set(key, value);
                }
                realSetItem.apply(this, arguments);
                if (syncedRealValues.has(key)) {
                    try { syncedRealValues.set(key, realGetItem.call(this, key)); } catch {}
                }
            };
            localStorage.getItem = function(key) {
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
            };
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
            if (!localStorage.getItem.toString().includes(Object.keys({cachedValues})[0])) {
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
        const lsPlayerType = localStorage.getItem('twitchAdSolutions_playerType');
        if (lsPlayerType !== null) {
            ForceAccessTokenPlayerType = lsPlayerType;
        }
    } catch {}
    console.log('[AD DEBUG] Config: ForceAccessTokenPlayerType = ' + ForceAccessTokenPlayerType);
    hookWindowWorker();
    hookFetch();
    const realXHROpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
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
    };
    if (document.readyState === "complete" || document.readyState === "interactive") {
        onContentLoaded();
    } else {
        window.addEventListener("DOMContentLoaded", function() {
            onContentLoaded();
        });
    }
})();