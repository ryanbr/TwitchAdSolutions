// ==UserScript==
// @name         TwitchAdSolutions (twitch-brave-fix)
// @namespace    https://github.com/ryanbr/TwitchAdSolutions
// @version      1.3.3
// @description  Bypass Brave fingerprint detection on Twitch GQL/integrity requests by retrying via GM_xmlHttpRequest with header spoofs (Sec-Ch-Ua brand rewrite from Brave to Google Chrome with synthetic fallback when userAgentData hidden, Sec-Ch-Ua-Platform, Sec-Ch-Ua-Mobile, Firefox User-Agent, explicit Origin/Referer/Host, Accept-Language). Also hides navigator.brave and rebrands navigator.userAgentData.brands / getHighEntropyValues from "Brave" to "Google Chrome" so Twitch JS can't preemptively flag the session. Per-request retry: each interceptable request goes native first, sniffs for `errors` in the response body, and retries that specific request via GM xhr if needed — fixes occasional fingerprint-driven failures (e.g. Brave login on www.twitch.tv) without paying the GM xhr tax on every successful request. Companion to vaft / video-swap-new. A uBlock Origin scriptlet variant (twitch-brave-fix-ublock-origin.js) is also available but covers JS-surface spoofs only — the GM xhr header-retry path is userscript-exclusive (Tampermonkey / Violentmonkey / Greasemonkey 4+).
// @updateURL    https://github.com/ryanbr/TwitchAdSolutions/raw/master/vaft/twitch-brave-fix.user.js
// @downloadURL  https://github.com/ryanbr/TwitchAdSolutions/raw/master/vaft/twitch-brave-fix.user.js
// @author       https://github.com/ryanbr/TwitchAdSolutions
// @match        *://*.twitch.tv/*
// @run-at       document-start
// @grant        GM_xmlHttpRequest
// @grant        GM.xmlHttpRequest
// @connect      gql.twitch.tv
// @connect      passport.twitch.tv
// ==/UserScript==
(function() {
    let _isNested = false;
    try { _isNested = window.frameElement !== null; } catch (_e) { _isNested = true; }
    if (_isNested) {
        const _host = document.location.hostname;
        const _isEmbedContext = _host === 'player.twitch.tv' || _host === 'embed.twitch.tv' || document.location.pathname.startsWith('/embed/');
        if (!_isEmbedContext) return;
    }
    {
        const _clipHost = document.location.hostname;
        const _clipPath = document.location.pathname || '';
        if (_clipHost === 'clips.twitch.tv' || /^\/[^/]+\/clip\/[^/]+/.test(_clipPath)) return;
    }
    'use strict';
    const ourVersion = 6;
    console.log('[TwitchBraveFix] v1.3.3 loading');
    if (typeof window.twitchBraveFixVersion !== 'undefined' && window.twitchBraveFixVersion >= ourVersion) {
        console.log('[TwitchBraveFix] CONFLICT: skipped — another instance already active (v' + window.twitchBraveFixVersion + ')');
        return;
    }
    window.twitchBraveFixVersion = ourVersion;

    // Hide navigator.brave before Twitch's bundle runs so navigator.brave.isBrave() can't preemptively
    // flag the session. Brave exposes this property even in Strict shields mode, so it's the most
    // reliable Brave detector. The standard isBrave pattern short-circuits cleanly on `undefined`.
    try {
        if ('brave' in navigator) {
            Object.defineProperty(navigator, 'brave', {
                get: () => undefined,
                configurable: true,
            });
        }
    } catch (_e) { /* non-configurable on some Brave builds; accept the risk and rely on header spoofs */ }

    // Rebrand navigator.userAgentData so in-page JS checking the brands array sees "Google Chrome"
    // instead of "Brave". Twitch can call getHighEntropyValues(['brands']) directly to fingerprint
    // the session — the Sec-Ch-Ua header spoof on outgoing requests doesn't cover that JS surface.
    // Runs synchronously at document-start before Twitch's bundle loads.
    try {
        const uaData = navigator.userAgentData;
        if (uaData) {
            const rebrand = (arr) => Array.isArray(arr)
                ? arr.map(b => b.brand === 'Brave'
                    ? { brand: 'Google Chrome', version: b.version }
                    : b)
                : arr;
            const spoofedBrands = Object.freeze(rebrand(uaData.brands));
            Object.defineProperty(uaData, 'brands', {
                get: () => spoofedBrands,
                configurable: true,
            });
            const origGHEV = uaData.getHighEntropyValues;
            if (typeof origGHEV === 'function') {
                uaData.getHighEntropyValues = function(hints) {
                    return origGHEV.call(this, hints).then(result => {
                        if (result && Array.isArray(result.brands))
                            result.brands = rebrand(result.brands);
                        if (result && Array.isArray(result.fullVersionList))
                            result.fullVersionList = rebrand(result.fullVersionList);
                        return result;
                    });
                };
            }
        }
    } catch (_e) { /* read-only on some builds — fall through to header-only spoof */ }

    const gmXhr = (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function') ? GM.xmlHttpRequest
                : (typeof GM_xmlHttpRequest === 'function') ? GM_xmlHttpRequest
                : null;
    if (!gmXhr) {
        console.log('[TwitchBraveFix] GM.xmlHttpRequest unavailable — install via Tampermonkey, Violentmonkey, or Greasemonkey 4+ for the fallback to work. Stopping.');
        return;
    }

    const realFetch = window.fetch;

    // Exact host + path, not a substring: 'gql.twitch.tv/gql' anywhere in the URL matched a
    // query string (?r=gql.twitch.tv/gql) or a look-alike host (gql.twitch.tv.example.com),
    // and the userscript would then retry that request with spoofed headers.
    const InterceptableHint = /(gql|passport)\.twitch\.tv/i;
    function isInterceptable(url) {
        if (typeof url !== 'string' || !InterceptableHint.test(url)) return false;
        let u;
        try { u = new URL(url, location.href); } catch (_e) { return false; }
        if (u.protocol !== 'https:' || u.username || u.password) return false;
        const key = u.hostname + u.pathname;
        return key === 'gql.twitch.tv/gql'
            || key === 'gql.twitch.tv/integrity'
            || key === 'passport.twitch.tv/integrity';
    }

    // Spoof values are derived from navigator.userAgent / navigator.userAgentData, which don't
    // change mid-session. Compute once at init so per-retry header assembly is just object copies.
    const SPOOF = (() => {
        const ua = navigator.userAgent;
        const chromeMatch = ua.match(/Chrome\/(\d+)/);
        const chromeMajor = chromeMatch && chromeMatch[1] ? parseInt(chromeMatch[1], 10) : 138;

        let platform;
        if (/Android/i.test(ua)) platform = '"Android"';
        else if (/iPhone|iPad|iPod/i.test(ua)) platform = '"iOS"';
        else if (/Windows/i.test(ua)) platform = '"Windows"';
        else if (/Mac OS X|Macintosh/i.test(ua)) platform = '"macOS"';
        else if (/Linux/i.test(ua)) platform = '"Linux"';
        else platform = '"Windows"';

        const mobile = /Mobile/.test(ua) ? '?1' : '?0';

        const platformMatch = ua.match(/\(([^)]+)\)/);
        const platformInner = platformMatch ? platformMatch[1] : 'Windows NT 10.0; Win64; x64';
        const firefoxVersion = chromeMajor + 2;
        const firefoxUA = 'Mozilla/5.0 (' + platformInner + '; rv:' + firefoxVersion
                        + '.0) Gecko/20100101 Firefox/' + firefoxVersion + '.0';

        // Synthetic Chrome-N Sec-Ch-Ua used when navigator.userAgentData is hidden (Brave Strict
        // mode) or unavailable. Format matches what real Chromium ships, so the absence of "Brave"
        // looks natural.
        const syntheticSecChUa = '"Not_A Brand";v="99", "Google Chrome";v="' + chromeMajor
                               + '", "Chromium";v="' + chromeMajor + '"';

        return { chromeMajor, platform, mobile, firefoxUA, syntheticSecChUa };
    })();

    // Cached promise — getHighEntropyValues() is async but the result is stable, so we resolve
    // it once on first need and reuse the same promise for every subsequent retry.
    let _secChUaPromise = null;
    function getSpoofedSecChUa() {
        if (_secChUaPromise) return _secChUaPromise;
        _secChUaPromise = (async () => {
            const uaData = navigator.userAgentData;
            if (uaData && typeof uaData.getHighEntropyValues === 'function') {
                try {
                    const { brands } = await uaData.getHighEntropyValues(['brands']);
                    if (brands && brands.length) {
                        return brands.map(b => {
                            const brand = b.brand === 'Brave' ? 'Google Chrome' : b.brand;
                            return '"' + brand + '";v="' + b.version + '"';
                        }).join(', ');
                    }
                } catch (_e) { /* fall through to synthetic */ }
            }
            return SPOOF.syntheticSecChUa;
        })();
        return _secChUaPromise;
    }

    function parseRawHeaders(headersStr) {
        const headers = new Headers();
        if (!headersStr) return headers;
        const lines = headersStr.trim().split(/[\r\n]+/);
        for (const line of lines) {
            const idx = line.indexOf(':');
            if (idx < 0) continue;
            const name = line.slice(0, idx).trim();
            const value = line.slice(idx + 1).trim();
            if (name) {
                try { headers.append(name, value); } catch (_e) { /* skip illegal header names from set-cookie etc. */ }
            }
        }
        return headers;
    }

    // Two statuses the Response constructor refuses, both reachable here:
    //   - 101/204/205/304 are null-body statuses, and responseText for those is '' rather than
    //     null, which throws a TypeError. The caller's try/catch then treats a retry that
    //     actually SUCCEEDED as a failure and returns the errored original response instead.
    //   - a status outside 200-599 (GM reports 0 for a network-level failure, and `|| 0` made
    //     that explicit) throws a RangeError and cannot be represented as a Response at all.
    // The first is now built correctly; the second is surfaced as a clear failure for the same
    // caller to fall back on, instead of an incidental RangeError from the constructor.
    function gmRespToFetchResp(gmResp) {
        const status = gmResp.status || 0;
        if (!(status >= 200 && status <= 599)) {
            throw new Error('GM response carries no usable HTTP status (' + status + ')');
        }
        const nullBodyStatus = status === 101 || status === 204 || status === 205 || status === 304;
        return new Response(nullBodyStatus ? null : (gmResp.responseText || ''), {
            status: status,
            statusText: gmResp.statusText || '',
            headers: parseRawHeaders(gmResp.responseHeaders),
        });
    }

    async function readBodyAsText(input, init) {
        if (init && typeof init.body === 'string') return init.body;
        if (init && init.body && typeof init.body.text === 'function') {
            try { return await init.body.text(); } catch (_e) { return undefined; }
        }
        if (input instanceof Request) {
            try { return await input.clone().text(); } catch (_e) { return undefined; }
        }
        return undefined;
    }

    function collectHeaders(input, init) {
        const out = {};
        if (input instanceof Request && input.headers) {
            input.headers.forEach((v, k) => { out[k] = v; });
        }
        if (init && init.headers) {
            if (init.headers instanceof Headers) {
                init.headers.forEach((v, k) => { out[k] = v; });
            } else if (Array.isArray(init.headers)) {
                for (const [k, v] of init.headers) out[k] = v;
            } else {
                for (const k of Object.keys(init.headers)) out[k] = init.headers[k];
            }
        }
        return out;
    }

    async function gmRetry(url, method, bodyText, baseHeaders) {
        const spoofedSecChUa = await getSpoofedSecChUa();
        const headers = Object.assign({}, baseHeaders || {});
        if (spoofedSecChUa) headers['Sec-Ch-Ua'] = spoofedSecChUa;
        headers['Sec-Ch-Ua-Mobile'] = SPOOF.mobile;
        headers['Sec-Ch-Ua-Platform'] = SPOOF.platform;
        headers['User-Agent'] = SPOOF.firefoxUA;
        headers['Accept-Language'] = 'en-US,en;q=0.9';
        headers['Referer'] = 'https://www.twitch.tv/';
        // An Origin carries no path, so no trailing slash: real browsers send exactly this.
        headers['Origin'] = 'https://www.twitch.tv';
        // The request's own host. This was 'gql.twitch.tv' for every retry, including
        // passport.twitch.tv/integrity, whose retry then named the wrong host.
        try { headers['Host'] = new URL(url).host; } catch (_e) { /* leave Host unset */ }
        return new Promise((resolve, reject) => {
            gmXhr({
                method: method || 'GET',
                url: url,
                data: bodyText,
                headers: headers,
                onload: resp => resolve(resp),
                onerror: err => reject(err),
                ontimeout: () => reject(new Error('TwitchBraveFix: GM_xmlHttpRequest timeout')),
            });
        });
    }

    async function maybeRetryOnErrors(url, method, headers, response, readBody) {
        if (response.status !== 200) return response;
        const cloned = response.clone();
        let bodyTextResp;
        try { bodyTextResp = await cloned.text(); } catch (_e) { return response; }
        let parsed;
        try { parsed = JSON.parse(bodyTextResp); } catch (_e) { return response; }
        // Twitch's tell: HTTP 200 with a top-level `errors` field means fingerprint validation failed.
        // Genuine GQL responses are either `data` or an array of `data`-shaped objects; `errors` only
        // appears when the request was rejected at the gateway level.
        if (typeof parsed?.errors === 'undefined' && !(Array.isArray(parsed) && parsed.some(p => typeof p?.errors !== 'undefined'))) {
            return response;
        }
        console.log('[TwitchBraveFix] GQL errors detected on ' + url.replace(/\?.*$/, '') + ' — retrying via GM_xmlHttpRequest with header spoofs');
        // Body is only needed on the retry path — defer the clone-and-decode until now so the
        // happy path doesn't pay for it on every interceptable request.
        const bodyText = await readBody();
        try {
            const gmResp = await gmRetry(url, method, bodyText, headers);
            return gmRespToFetchResp(gmResp);
        } catch (e) {
            console.log('[TwitchBraveFix] GM_xmlHttpRequest retry failed; returning original errored response:', (e && e.message) || e);
            // Same null-body-status guard as above. This one matters more: it runs INSIDE the
            // catch, so a 204/304 original would throw out of the fallback and reject the
            // shimmed fetch — the page would see a network error instead of Twitch's response.
            const _nullBodyStatus = response.status === 101 || response.status === 204 || response.status === 205 || response.status === 304;
            return new Response(_nullBodyStatus ? null : bodyTextResp, {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
            });
        }
    }

    // Sync outer wrapper so the ~99% non-interceptable hot path skips async-function promise
    // wrapping and inliner-hostile `arguments` access. The try/catch preserves the
    // "fetch never throws synchronously, always returns a Promise" contract for any caller
    // using `.catch()` without a preceding `.then()`.
    async function _interceptedFetch(input, init) {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
        const method = (init && init.method) || (input && input.method) || 'GET';
        const headers = collectHeaders(input, init);
        // Capture the body lazily — for Request inputs we hold a pre-fetch clone since the
        // original gets consumed by realFetch, but we only decode it if retry actually fires.
        const bodyClone = (input instanceof Request) ? input.clone() : null;
        const readBody = () => readBodyAsText(bodyClone || input, init);
        const response = await realFetch.call(this, input, init);
        return maybeRetryOnErrors(url, method, headers, response, readBody);
    }

    window.fetch = function _braveFixFetch(input, init) {
        try {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
            if (!isInterceptable(url)) {
                return realFetch.call(this, input, init);
            }
            return _interceptedFetch.call(this, input, init);
        } catch (e) {
            return Promise.reject(e);
        }
    };

    console.log('[TwitchBraveFix] window.fetch hook installed + navigator.brave hidden + userAgentData rebranded — per-request retry: native fetch first, retry via GM_xmlHttpRequest only when response carries `errors`');
})();
