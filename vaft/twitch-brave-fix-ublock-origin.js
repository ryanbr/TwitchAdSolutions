twitch-brave-fix.js text/javascript
// TwitchAdSolutions (twitch-brave-fix) — uBlock Origin scriptlet variant of vaft/twitch-brave-fix.user.js
// JS-surface Brave fingerprint defenses only. The userscript variant additionally retries failed
// requests via GM_xmlHttpRequest with header spoofs (Sec-Ch-Ua, User-Agent, etc.) — that path
// cannot run in a uBO scriptlet because GM.xmlHttpRequest is a userscript-manager API and the
// browser silently drops attempts to set forbidden request headers from page-world fetch/XHR.
// If Twitch login still fails on Brave with this scriptlet alone, install the .user.js variant.
(function() {
    if (/(^|\.)twitch\.tv$/.test(document.location.hostname) === false) return;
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
    const ourVersion = 7;
    console.log('[TwitchBraveFix-uBO] v1.3.4 loading');
    // Shared version flag with the .user.js variant — whichever has the higher version wins,
    // so a user running both ends up with one active instance instead of duplicate hooks.
    if (typeof window.twitchBraveFixVersion !== 'undefined' && window.twitchBraveFixVersion >= ourVersion) {
        console.log('[TwitchBraveFix-uBO] CONFLICT: skipped — another instance already active (v' + window.twitchBraveFixVersion + ')');
        return;
    }
    window.twitchBraveFixVersion = ourVersion;
    // Hide navigator.brave before Twitch's bundle runs so navigator.brave.isBrave() can't
    // preemptively flag the session. Brave exposes this property even in Strict shields mode,
    // so it's the most reliable Brave detector. The standard isBrave pattern short-circuits
    // cleanly on `undefined`.
    try {
        if ('brave' in navigator) {
            Object.defineProperty(navigator, 'brave', {
                get: () => undefined,
                configurable: true,
            });
        }
    } catch (_e) { /* non-configurable on some Brave builds; accept the risk */ }
    // Rebrand navigator.userAgentData so in-page JS checking the brands array sees "Google Chrome"
    // instead of "Brave". Twitch can call getHighEntropyValues(['brands']) directly to fingerprint
    // the session — overrides both the sync `brands` getter and the async `getHighEntropyValues`
    // result (rebranding both `brands` and `fullVersionList`). Runs synchronously at injection
    // time; uBO scriptlets inject at document-start, so this lands before Twitch's bundle.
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
    } catch (_e) { /* read-only on some builds — fall through */ }
    // Diagnostic fetch hook — no recovery path here, just surfaces a single console line
    // when Twitch's gateway rejects an interceptable request with a top-level `errors`
    // field. Tells the user that JS-surface spoofs alone weren't enough for this session
    // and the userscript variant (with GM xhr header retry) is needed. Logs once per page
    // load to avoid spam.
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
    let _errorReported = false;
    async function _checkForErrors(url, response) {
        if (_errorReported || response.status !== 200) return response;
        const cloned = response.clone();
        let bodyText;
        try { bodyText = await cloned.text(); } catch (_e) { return response; }
        let parsed;
        try { parsed = JSON.parse(bodyText); } catch (_e) { return response; }
        const hasErrors = typeof parsed?.errors !== 'undefined'
            || (Array.isArray(parsed) && parsed.some(p => typeof p?.errors !== 'undefined'));
        if (hasErrors) {
            _errorReported = true;
            console.log('[TwitchBraveFix-uBO] DETECTED GQL errors on ' + url.replace(/\?.*$/, '')
                + ' — JS-surface spoofs were insufficient for this session. The .user.js variant '
                + 'retries via GM_xmlHttpRequest with full header spoofs; install it if Twitch '
                + 'login or playback fails persistently.');
        }
        return response;
    }
    window.fetch = function _braveFixFetchUbo(input, init) {
        try {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
            if (!isInterceptable(url)) return realFetch.call(this, input, init);
            return realFetch.call(this, input, init).then(resp => _checkForErrors(url, resp));
        } catch (e) {
            return Promise.reject(e);
        }
    };
    console.log('[TwitchBraveFix-uBO] navigator.brave hidden + userAgentData rebranded + diagnostic fetch hook installed');
})();
