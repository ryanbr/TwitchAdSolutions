// Capture Twitch media playlists into a HAR, unattended, by driving Chrome over CDP.
//
// This is the other half of tools/fixture-from-polls.js. That one turns playlists into a fixture;
// this one gets the playlists without sitting in front of DevTools clicking Save for fifteen
// minutes waiting for a midroll. It produced tests/fixtures/midroll-stitched-ad-2026-12-01.json.
//
// Zero dependencies: Node 24 has a global WebSocket, so CDP needs no client library.
//
//   google-chrome --headless=new --no-sandbox --disable-gpu --mute-audio \
//     --autoplay-policy=no-user-gesture-required --remote-debugging-port=9222 \
//     --user-data-dir=/tmp/tas-capture about:blank &
//   node tools/capture-har.js <channel> [seconds] [out.har] [--port 9222]
//
// TO WATCH SEVERAL CHANNELS, run one browser and one capture PER CHANNEL, on its own port and
// profile. Do NOT open several tabs in one browser: focus is exclusive, so only one tab stays
// active and every other one stops polling within seconds. Measured -- two tabs flatlined at 2
// and 3 playlists over three minutes, while the focused tab ran at 1.5 playlists/sec. That is
// the same hidden-page behaviour this repo works around in the buffer monitor (see CLAUDE.md,
// 'Hidden pages decode no video'): a hidden MSE page stops decoding and Twitch stops polling.
// One channel per browser also means one channel per HAR, which keeps a capture's master and
// its polls unambiguously paired.
//
// Then: node tools/fixture-from-polls.js --break --har out.har > tests/fixtures/<name>.json
//
// PREROLL MODE: --reload-every=3m reopens the channel every 3 minutes as a brand-new viewer, in a
// fresh browser context (no cookies, no storage), because a cold first visit is when Twitch most
// often serves an ad. Midrolls depend on the streamer: three channels watched for 26 minutes each
// on 2026-12-03 served none at all. A reload never interrupts a break -- it waits until ad-laden
// playlists have stopped for a minute -- and every saved playlist carries `_load`, the number of
// the load that fetched it, so a break can be tied to the visit that got it. Implies --all-breaks.
//
// --local-storage=KEY=VALUE (repeatable) sets a localStorage key in every page before anything
// else runs, the injected script included -- how a scan runs vaft with a setting changed. The
// one it exists for: twitchAdSolutions_playerType=site. vaft's default rewrites the player's
// token to 'popout', and on 2026-12-03 that alone kept ads away from 30 of 30 logged-out fresh
// visits while 5 of 30 without vaft got one -- so an injected scan never exercised vaft's
// blocking at all. With the rewrite off, Twitch serves the ads and vaft has to deal with them.
//
// --inject=FILE may be given more than once; the scripts are added in the order given, so a scan
// can load two ad blockers in either order and show which one wins (e.g. vaft and AdGuard Extra).
//
// --watch-video reads the player's <video> every 2s and logs, as they happen, a PICTURE FROZEN
// (playhead moving, no new frames), a PLAYHEAD STALLED, a PAUSED, and how long each lasted, beside
// the slowest segment fetch of the last 10s. The lines go to stderr and to <out>.video.log. It only
// reads the page. Written after a 2026-12-07 warn scan whose 7.9s stall had no playlist gap, and so
// no explanation, because nothing recorded the segment downloads.
//
// Segment downloads are always timed and saved as log._segments: time to first byte, total time,
// bytes and failures, never the URL, which is signed. A summary is printed at the end. Total time is
// NOT a slowness signal: Twitch requests low-latency segments before they are complete and streams
// them as they are encoded, so a healthy 2s segment takes ~2s from request to finish (measured on
// warn: median 1990ms). Time to first byte is what starves the buffer when it grows. Responses under
// 1KB (seen ~90 bytes, beside the real 180-930KB segments) are kept but left out of the statistics.
//
// TWO THINGS THAT ARE NOT OBVIOUS, both of which cost a run to find:
//
// 1. Twitch fetches media playlists from inside a Web Worker, which is its own CDP target.
//    Enabling Network on the page session alone returns ZERO playlists -- the traffic is real, it
//    is just not on that session. Every attached target needs Network.enable, and workers attach
//    from the PAGE session, so setAutoAttach has to be re-issued on each new target.
//
// 2. Chrome returns these bodies base64-encoded. Testing `content.text` for 'twitch-stitched-ad'
//    without decoding finds nothing, so the first version of this never stopped early and
//    reported "0 with stitched-ad" on a run that had captured a whole midroll.
//
// It uses a throwaway profile, so the session is logged out and no credentials are involved. That
// also means ad treatment differs from a signed-in viewer. Only m3u8 responses are saved, never
// video, which is what keeps the HAR to tens of megabytes rather than hundreds.
'use strict';

const fs = require('fs');
const http = require('http');

// --time=40m / 90s / 1h. Returns seconds, or NaN for anything it cannot read. At module scope
// because the argument parsing below calls it and the suite imports it: a unit bug here silently
// turns a 40-minute scan into a 40-second one.
function parseWindow(v) {
    const m = /^([0-9]*\.?[0-9]+)\s*([smh]?)$/i.exec(String(v).trim());
    if (!m) { return NaN; }
    const n = parseFloat(m[1]);
    if (!Number.isFinite(n) || n <= 0) { return NaN; }
    const unit = (m[2] || 'm').toLowerCase();
    return Math.round(n * (unit === 's' ? 1 : unit === 'h' ? 3600 : 60));
}

// Chrome hands playlist bodies back base64-encoded. See note 2 in the header.
function decode(entry) {
    const c = entry.response.content;
    const t = c.text || '';
    if (c.encoding !== 'base64') { return t; }
    try { return Buffer.from(t, 'base64').toString('utf8'); } catch { return ''; }
}

// All of the argument handling, as one pure function so it can be tested. It was inline, and a
// real bug hid there: the output file was read from a fixed positional slot, so once --time
// consumed the window argument the file moved up one place and every invocation silently fell
// back to 'capture.har'. In the five-channel command in DEBUG.md that meant all five captures
// writing over each other.
function parseCli(argv) {
    const portAt = argv.indexOf('--port');
    const port = portAt === -1 ? 9222 : Number(argv[portAt + 1]);
    const allBreaks = argv.includes('--all-breaks');
    const timeArg = argv.find((a) => a.startsWith('--time='));
    const injectArgs = argv.filter((a) => a.startsWith('--inject='));
    const watchVideo = argv.includes('--watch-video');
    const reloadArg = argv.find((a) => a.startsWith('--reload-every='));
    const storageArgs = argv.filter((a) => a.startsWith('--local-storage='));
    const rest = (portAt === -1 ? argv : argv.slice(0, portAt).concat(argv.slice(portAt + 2)))
        .filter((a) => a !== '--all-breaks' && a !== '--watch-video' && !a.startsWith('--time=') && !a.startsWith('--inject=')
            && !a.startsWith('--reload-every=') && !a.startsWith('--local-storage='));
    const positionals = rest.slice(1);
    // The legacy positional window is SECONDS and only counts when it is bare digits; --time
    // defaults to MINUTES. The two units differ, which is why the resolved window is echoed.
    const legacy = !timeArg && positionals.length > 0 && /^[0-9]+$/.test(positionals[0]);
    return {
        channel: rest[0],
        seconds: timeArg ? parseWindow(timeArg.slice('--time='.length))
                         : (legacy ? Number(positionals[0]) : 900),
        out: (legacy ? positionals[1] : positionals[0]) || 'capture.har',
        port: port,
        allBreaks: allBreaks,
        timeArg: timeArg,
        // Every --inject=FILE, in the order given; `inject` keeps the first for older callers.
        injects: injectArgs.map((a) => a.slice('--inject='.length)),
        inject: injectArgs.length ? injectArgs[0].slice('--inject='.length) : null,
        watchVideo: watchVideo,
        // Seconds between fresh loads, or 0 when off. Same units as --time (bare number = minutes).
        reloadEvery: reloadArg ? parseWindow(reloadArg.slice('--reload-every='.length)) : 0,
        // [key, value] pairs, split at the FIRST '=' so a value may contain one. null marks a
        // malformed entry (no '=', or an empty key) for the CLI to refuse.
        localStorage: storageArgs.map((a) => {
            const kv = a.slice('--local-storage='.length);
            const at = kv.indexOf('=');
            return at > 0 ? [kv.slice(0, at), kv.slice(at + 1)] : null;
        })
    };
}

// --watch-video's one decision, pure so it can be tested: what the player is doing, from two
// samples 2s apart. 'frozen' is the case a still picture is: the playhead runs, the frame count
// does not. A paused element is 'paused' whatever else it shows.
function classifyVideoSample(prev, cur) {
    if (!cur || cur.none) { return 'novideo'; }
    if (cur.p) { return 'paused'; }
    if (!prev || prev.none) { return 'ok'; }
    if (cur.t - prev.t < 0.1) { return 'stalled'; }
    if (cur.f === prev.f && cur.t - prev.t > 0.5) { return 'frozen'; }
    return 'ok';
}

// The end-of-run line for segment downloads. Time to first byte is the figure that matters (total
// time tracks the segment's own length, see the header); responses under 1KB are not segments.
function summariseSegments(segs) {
    const real = segs.filter((x) => typeof x.ttfb === 'number' && (x.bytes || 0) >= 1024);
    const failed = segs.filter((x) => x.failed).length;
    const small = segs.filter((x) => !x.failed && (x.bytes || 0) < 1024).length;
    const tail = (failed ? ', ' + failed + ' failed' : '') + (small ? ', ' + small + ' under 1KB not counted' : '');
    if (!real.length) { return 'segment downloads: none timed' + tail; }
    const t = real.map((x) => x.ttfb).sort((a, b) => a - b);
    const at = (q) => t[Math.min(t.length - 1, Math.floor(q * t.length))];
    return 'segment downloads: ' + real.length + ', time to first byte median ' + at(0.5) + 'ms, p95 ' + at(0.95)
        + 'ms, slowest ' + t[t.length - 1] + 'ms, ' + t.filter((ms) => ms > 1000).length + ' over 1s' + tail;
}

// The script that applies --local-storage, registered before the injected one so the script
// reads the value at start-up. Values pass through JSON.stringify, never into the source raw, so
// a quote in a value cannot break or extend the script. try/catch: an opaque-origin frame
// (about:blank, sandboxed iframes) throws on localStorage, and that must not stop the page.
function localStorageSource(pairs) {
    if (!pairs || !pairs.length) { return null; }
    return 'try {\n' + pairs.map(([k, v]) => '    localStorage.setItem(' + JSON.stringify(k) + ', ' + JSON.stringify(v) + ');').join('\n')
        + '\n} catch (e) {}\n';
}

// Preroll mode's one decision, pure so it can be tested. Reload when the interval is up, but
// never while a break is running (an ad-laden playlist in the last minute), and never so close to
// the deadline that the new load could not even get its player started (~20s) and polled.
//
// A client-side (CSAI) ad never marks the playlist, so the playlist test alone would reload straight
// through one. Its request to Twitch's ad host is the only sign, and one request can open a pod of
// several 30s ads, so it holds reloads for longer: 120s, a guess sized to a few ads, not a measurement.
function shouldReload(now, lastLoadAt, lastAdAt, deadline, everyMs, lastCsaiAt) {
    if (!everyMs) { return false; }
    if (now - lastLoadAt < everyMs) { return false; }
    if (lastAdAt && now - lastAdAt < 60000) { return false; }
    if (lastCsaiAt && now - lastCsaiAt < 120000) { return false; }
    return deadline - now > 45000;
}

// The same host rule as vaft's CsaiAdHost (a test keeps them identical): parsed hostname, never a
// substring, so '?r=edge.ads.twitch.tv' on someone else's URL is not an ad. Browse-page formats
// come from the same host but are not player ads (vaft's csaiAdType), so they do not count.
const CsaiAdHost = /(^|\.)edge\.ads\.twitch\.tv$/;
function csaiAdRequestKind(url) {
    let host = '';
    try { host = new URL(String(url)).hostname; } catch { return null; }
    if (!CsaiAdHost.test(host)) { return null; }
    const afmt = (/[?&]afmt=([A-Za-z0-9_]+)/.exec(String(url)) || [])[1] || '';
    if (/BANNER|OUTSTREAM/i.test(afmt)) { return null; }
    return /[?&]bp=midroll/.test(url) ? 'midroll' : /[?&]bp=preroll/.test(url) ? 'preroll' : 'unknown';
}

const argv = process.argv.slice(2);
const cli = parseCli(argv);
const PORT = cli.port;
const allBreaks = cli.allBreaks;
const timeArg = cli.timeArg;
const rest = [cli.channel];
const CHANNEL = cli.channel;
const SECONDS = cli.seconds;
const OUT = cli.out;
// --inject=vaft/vaft.user.js runs a script in the page before Twitch loads, the way a userscript
// manager would, and saves its console output beside the HAR as <out>.console.log. That turns a
// capture of what Twitch serves into a capture of what the script DID with it. A uBlock
// resource's first line is a resource header, not JavaScript, so it is dropped.
function injectSource(file) {
    let src = fs.readFileSync(file, 'utf8');
    const nl = src.indexOf('\n');
    if (nl > 0 && / text\/javascript$/.test(src.slice(0, nl).trim())) { src = src.slice(nl + 1); }
    return src;
}

// At module scope, not inside the argument-check block: the capture below is a SEPARATE
// `if (isCli)` block, and while this sat in the first one every run died at once with
// 'get is not defined'. requiring the module never reaches either block, so only a test that
// runs the CLI catches that.
const get = (path) => new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, (r) => {
        let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(JSON.parse(d)));
    }).on('error', rej);
});

// Only act as a CLI when run directly: requiring this module must not start a capture or
// exit the process. The usage block and the capture below both did, which made
// parseWindow untestable -- and a unit bug there turns a 40-minute scan into 40 seconds.
const isCli = require.main === module;

if (isCli) {
    if (!Number.isFinite(SECONDS) || SECONDS <= 0) {
        process.stderr.write('error: could not read a capture window from '
            + JSON.stringify(timeArg || rest[1]) + ' -- use --time=40m, --time=90s or --time=1h\n');
        process.exitCode = 1;
        process.exit(1);
    }
    // !== 0, not truthiness: an unreadable value parses to NaN, which is falsy, and would turn
    // preroll mode silently off rather than fail.
    if (cli.localStorage.some((p) => !p)) {
        process.stderr.write('error: --local-storage needs KEY=VALUE, e.g. --local-storage=twitchAdSolutions_playerType=site\n');
        process.exitCode = 1;
        process.exit(1);
    }
    if (cli.reloadEvery !== 0 && !(Number.isFinite(cli.reloadEvery) && cli.reloadEvery >= 45)) {
        process.stderr.write('error: --reload-every needs at least 45s (the player takes ~20s to start), e.g. --reload-every=3m\n');
        process.exitCode = 1;
        process.exit(1);
    }
    if (!CHANNEL) {
        process.stderr.write('usage: capture-har.js <channel> [--time=40m] [out.har] [--port 9222] [--all-breaks]\n'
                           + '       [--inject=vaft/vaft.user.js]  run a script in the page, log its console\n'
                           + '       [--reload-every=3m]  reopen as a fresh viewer each interval (preroll hunting)\n'
                           + '       [--local-storage=KEY=VALUE]  set before the page runs, repeatable\n'
                           + '                     (e.g. twitchAdSolutions_playerType=site: let ads through to test vaft)\n'
                           + '       (a bare --time=40 means minutes; a POSITIONAL window is seconds)\n'
                           + '       (start Chrome with --remote-debugging-port=<port> first)\n'
                           + '       several channels: one browser and one capture each, on separate\n'
                           + '       ports -- tabs in one browser do not work, see the header\n');
        process.exitCode = 1;
        process.exit(1);
    }

}

if (isCli) {
    (async () => {
        const v = await get('/json/version');
        const ws = new WebSocket(v.webSocketDebuggerUrl);
        let id = 0;
        const pending = new Map();
        const send = (method, params, sessionId) => new Promise((res) => {
            const msgId = ++id;
            pending.set(msgId, res);
            ws.send(JSON.stringify({ id: msgId, method, params: params || {}, sessionId }));
        });
        const entries = [];
        const meta = new Map();
        const INJECTS = (cli.injects || []).map(injectSource);
        const INJECT = INJECTS.length ? INJECTS : null;
        const WATCH = !!cli.watchVideo;
        // Segment downloads, timings only: requestId -> start, then { startedDateTime, ms, bytes, load }.
        const segStart = new Map();
        const segments = [];
        const isSegmentUrl = (u) => /\/v1\/segment\//.test(u) || (/\.(ts|mp4)(\?|$)/.test(u) && !/\.m3u8/.test(u));
        const PRESET = localStorageSource(cli.localStorage);
        const consoleLines = [];
        const startedAtMs = Date.now();
        const note = (kind, text) => {
            consoleLines.push(((Date.now() - startedAtMs) / 1000).toFixed(1).padStart(7) + 's ' + kind + ' ' + text);
        };
        let pageSession = null;
        const RELOAD_MS = (cli.reloadEvery || 0) * 1000;
        let load = 0, lastLoadAt = 0, context = null, targetId = null;
        let lastCsaiAt = 0, lastCsaiUrl = '';
        const csaiByLoad = new Map();
        // Every client-side ad request, by time and kind only: the URLs carry per-impression identifiers.
        // Kept in every mode and saved beside the playlists, so a plain scan can tell whether the main
        // session got a client-side ad while a side session carried a stitched one.
        const csaiEvents = [];

        await new Promise((r) => ws.addEventListener('open', r));

        ws.addEventListener('message', async (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); return; }
            if (m.method === 'Target.attachedToTarget') {
                const s = m.params.sessionId;
                if (m.params.targetInfo.type === 'page') { pageSession = s; }
                await send('Network.enable', {}, s);
                if (INJECT) {
                    // Workers too: vaft's ad detection runs inside the player's worker, so its
                    // most useful lines are only ever logged there.
                    await send('Runtime.enable', {}, s);
                }
                if ((INJECT || PRESET) && m.params.targetInfo.type === 'page') {
                    await send('Page.enable', {}, s);
                    // The preset first: scripts run in the order they were added, and the injected
                    // script reads its settings as it starts.
                    if (PRESET) { await send('Page.addScriptToEvaluateOnNewDocument', { source: PRESET }, s); }
                    for (const src of INJECTS) { await send('Page.addScriptToEvaluateOnNewDocument', { source: src }, s); }
                }
                // Re-arm on every target: a worker attaches from the page's session, not the browser's.
                await send('Target.setAutoAttach',
                    { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s);
                await send('Runtime.runIfWaitingForDebugger', {}, s);
                if (m.params.targetInfo.type === 'page') {
                    // Without this the tab behaves as a background tab and stops polling after a
                    // handful of playlists: measured flat at 2-3 playlists over three minutes,
                    // against 1.5/sec once focused. Harmless for a single tab, and essential if
                    // anything else ever takes focus in this browser.
                    await send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
                    await send('Page.setWebLifecycleState', { state: 'active' }, s);
                }
            }
            if (INJECT && m.method === 'Runtime.consoleAPICalled') {
                const text = (m.params.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || ''))).join(' ');
                // video-swap-new's two key lines carry no [AD DEBUG] prefix, and errors caught in its
                // backup search are printed with console.error -- dropping either hid exactly what a
                // video-swap-new scan exists to see.
                if (text.includes('[AD DEBUG]') || text.includes('TwitchAdSolutions')
                    || /^(Found ads, switch to backup|No more ads on main stream)/.test(text)) { note('log', text); }
                else if (m.params.type === 'error') { note('error', text); }
            }
            if (INJECT && m.method === 'Runtime.exceptionThrown') {
                const d = m.params.exceptionDetails || {};
                note('EXCEPTION', ((d.exception && d.exception.description) || d.text || '').split('\n')[0]);
            }
            if (m.method === 'Network.requestWillBeSent' && m.params.request) {
                const kind = csaiAdRequestKind(m.params.request.url);
                // Every target is attached, Twitch's service worker included, so one request can be
                // reported by both the page and the worker: the same URL within 5s counts once.
                const repeat = kind && m.params.request.url === lastCsaiUrl && Date.now() - lastCsaiAt < 5000;
                if (kind && !repeat) {
                    lastCsaiUrl = m.params.request.url;
                    lastCsaiAt = Date.now();
                    csaiByLoad.set(load, (csaiByLoad.get(load) || 0) + 1);
                    csaiEvents.push({ startedDateTime: new Date().toISOString(), kind, load });
                    // The kind only: these URLs carry per-impression identifiers.
                    note('csai', 'client-side ad request (' + kind + ')');
                    process.stderr.write('  client-side ad request, ' + kind + ' at ' + ((Date.now() - startedAtMs) / 1000).toFixed(0) + 's'
                        + (RELOAD_MS ? ' (load ' + load + ')' : '') + '\n');
                }
            }
            if (m.method === 'Network.requestWillBeSent' && m.params.request && isSegmentUrl(m.params.request.url)) {
                segStart.set(m.sessionId + ':' + m.params.requestId, { t: m.params.timestamp, load: load });
            }
            if (m.method === 'Network.responseReceived' && segStart.has(m.sessionId + ':' + m.params.requestId)) {
                const st = segStart.get(m.sessionId + ':' + m.params.requestId);
                st.ttfb = Math.round((m.params.timestamp - st.t) * 1000);
            }
            if ((m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed')
                && segStart.has(m.sessionId + ':' + m.params.requestId)) {
                const k = m.sessionId + ':' + m.params.requestId;
                const st = segStart.get(k);
                segStart.delete(k);
                const rec = { startedDateTime: new Date().toISOString(), load: st.load };
                if (m.method === 'Network.loadingFailed') { rec.failed = String(m.params.errorText || 'failed'); }
                else { rec.ms = Math.round((m.params.timestamp - st.t) * 1000); rec.bytes = m.params.encodedDataLength; }
                if (typeof st.ttfb === 'number') { rec.ttfb = st.ttfb; }
                segments.push(rec);
            }
            if (m.method === 'Network.responseReceived' && m.params.response) {
                const r = m.params.response;
                const mime = r.mimeType || '';
                if (r.url.includes('.m3u8') || /mpegurl/i.test(mime)) {
                    meta.set(m.params.requestId, { url: r.url, mimeType: mime, load: load,
                        startedDateTime: new Date().toISOString(), sessionId: m.sessionId });
                }
            }
            if (m.method === 'Network.loadingFinished' && meta.has(m.params.requestId)) {
                const info = meta.get(m.params.requestId);
                meta.delete(m.params.requestId);
                const body = await send('Network.getResponseBody', { requestId: m.params.requestId }, info.sessionId);
                if (body && typeof body.body === 'string' && body.body) {
                    entries.push({ startedDateTime: info.startedDateTime, _load: info.load,
                        request: { url: info.url },
                        response: { content: { text: body.body, mimeType: info.mimeType,
                            encoding: body.base64Encoded ? 'base64' : undefined } } });
                }
            }
        });

        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
        // One visit. In preroll mode each runs in its own new browser context, which is what makes it
        // a cold first visit; the previous visit's tab and context go first, so only one page is ever
        // playing (a second tab in the same browser stops polling -- see the header).
        const openLoad = async () => {
            if (targetId) { await send('Target.closeTarget', { targetId }); targetId = null; }
            if (context) { await send('Target.disposeBrowserContext', { browserContextId: context }); context = null; }
            if (RELOAD_MS) {
                const c = await send('Target.createBrowserContext', {});
                context = (c && c.browserContextId) || null;
                if (!context) { process.stderr.write('WARNING: could not create a fresh browser context; this load reuses the profile, so it is not a cold visit\n'); }
            }
            const t = await send('Target.createTarget', Object.assign({ url: 'https://www.twitch.tv/' + CHANNEL },
                context ? { browserContextId: context } : {}));
            targetId = (t && t.targetId) || null;
            load++;
            lastLoadAt = Date.now();
            note('load', 'load ' + load + (context ? ' (fresh profile)' : ''));
        };
        // A page already open in this browser is captured too -- auto-attach covers it -- and its
        // playlists would be credited to whatever load is current. Measured: a tab left playing by an
        // earlier capture doubled every load's count. Preroll mode needs per-load numbers to mean
        // something, so it closes them; otherwise this only warns, as it always behaved.
        const existing = ((await send('Target.getTargets', {})) || {}).targetInfos || [];
        // Websites only: about:blank and chrome:// pages poll nothing.
        const otherPages = existing.filter((t) => t.type === 'page' && /^https?:/.test(t.url || ''));
        if (otherPages.length) {
            if (RELOAD_MS) {
                for (const t of otherPages) { await send('Target.closeTarget', { targetId: t.targetId }); }
                process.stderr.write('note: closed ' + otherPages.length + ' page(s) already open in this browser, so only this capture\'s visits are counted\n');
            } else {
                process.stderr.write('WARNING: ' + otherPages.length + ' other page(s) are open in this browser and will be captured too.'
                    + ' Use a dedicated browser per capture.\n');
            }
        }
        await openLoad();
        process.stderr.write('twitch.tv/' + CHANNEL + ', up to ' + SECONDS + 's ('
            + (SECONDS / 60).toFixed(1) + ' min)' + (allBreaks || RELOAD_MS ? ', every break' : '')
            + (RELOAD_MS ? ', fresh viewer every ' + cli.reloadEvery + 's' : '')
            + (INJECT ? ', injecting ' + cli.injects.join(' then ') : '')
            + (WATCH ? ', watching the video' : '')
            + (PRESET ? ', localStorage ' + cli.localStorage.map(([k, v]) => k + '=' + v).join(', ') : '') + '\n');
        const isAdEntry = (e) => decode(e).includes('twitch-stitched-ad');
        const loadSummary = (n) => {
            const mine = entries.filter((e) => e._load === n);
            return 'load ' + n + ': ' + mine.length + ' playlists, ' + mine.filter(isAdEntry).length + ' ad-laden, '
                + (csaiByLoad.get(n) || 0) + ' client-side ad request(s)'
                // Seen live: a visit whose page took 34s to load, so the window closed before it played.
                + (mine.length ? '' : ' -- never started playing (slow page load, or the window ended first)');
        };

        const adCount = () => entries.filter(isAdEntry).length;
        const deadline = Date.now() + SECONDS * 1000;
        let adsSeenAt = 0;
        let reported = 0;
        let lastAdCount = 0;
        let lastAdAt = 0;
    let warnedQuiet = false;
    const startedAt = Date.now();
        const VIDEO_EXPR = "(() => { const v = [...document.querySelectorAll('video')].filter((x) => x.clientWidth > 0)"
            + ".sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];"
            + " if (!v) { return JSON.stringify({ none: true }); }"
            + " const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {}; const b = v.buffered;"
            + " return JSON.stringify({ t: v.currentTime, p: v.paused, rs: v.readyState, f: q.totalVideoFrames, h: v.videoHeight,"
            + " ahead: b.length ? b.end(b.length - 1) - v.currentTime : 0, hid: document.hidden }); })()";
        const videoLines = [];
        let vPrev = null, vState = 'ok', vSince = 0;
        const videoNote = (text) => {
            const line = ((Date.now() - startedAtMs) / 1000).toFixed(1).padStart(7) + 's ' + text;
            videoLines.push(line);
            note('video', text);
            process.stderr.write('  video: ' + text + '\n');
        };
        const slowestRecent = () => {
            const since = Date.now() - 10000;
            const recent = segments.filter((x) => Date.parse(x.startedDateTime) >= since);
            const real = recent.filter((x) => typeof x.ttfb === 'number' && (x.bytes || 0) >= 1024);
            const failed = recent.filter((x) => x.failed).length;
            return 'segments in the last 10s: ' + real.length
                + (real.length ? ', slowest first byte ' + Math.max(...real.map((x) => x.ttfb)) + 'ms' : '')
                + (failed ? ', ' + failed + ' failed' : '');
        };
        while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 2000));
            if (WATCH && pageSession) {
                try {
                    const res = await send('Runtime.evaluate', { expression: VIDEO_EXPR, returnByValue: true }, pageSession);
                    const raw = res && res.result && res.result.value;
                    if (raw) {
                        const cur = JSON.parse(raw);
                        const next = classifyVideoSample(vPrev, cur);
                        if (next !== vState) {
                            const desc = cur.none ? 'no player video' : 'playhead ' + cur.t.toFixed(1) + 's, readyState ' + cur.rs + ', ' + cur.h + 'p, frames '
                                + cur.f + ', buffer ahead ' + cur.ahead.toFixed(1) + 's' + (cur.hid ? ', page hidden' : '');
                            if (vState !== 'ok') { videoNote('back from ' + vState + ' after ' + ((Date.now() - vSince) / 1000).toFixed(1) + 's -- ' + desc); }
                            if (next !== 'ok') {
                                videoNote({ frozen: 'PICTURE FROZEN (playhead moving, no new frames)', stalled: 'PLAYHEAD STALLED',
                                    paused: 'PAUSED', novideo: 'NO PLAYER VIDEO' }[next] + ' -- ' + desc + '; ' + slowestRecent());
                            }
                            vState = next;
                            vSince = Date.now();
                        }
                        vPrev = cur;
                    }
                } catch (e) {
                    // A navigation or reload can drop the evaluation; the next tick tries again.
                }
            }
            if (entries.length - reported >= 100) {
                reported = entries.length;
                process.stderr.write('  ' + entries.length + ' playlists\n');
            }
            // A capture that sees NOTHING is not a quiet channel: it is a broken CDP attachment, and
        // it looks identical to success until the very end. Observed live -- one instance of a
        // five-way 40-minute scan collected zero playlists while its browser played happily at
        // readyState 4 and currentTime 1790s, and said nothing for thirty minutes. The player
        // needs ~20s to start, so 60s of total silence means the hooks are not attached.
        if (!warnedQuiet && entries.length < 10 && Date.now() - startedAt > 60000) {
            warnedQuiet = true;
            process.stderr.write('WARNING: 60s and no playlists at all. The player needs ~20s to'
                + ' start, so this is almost certainly a failed CDP attachment rather than a quiet'
                + ' channel: worker targets carry the m3u8 traffic, so Network must be enabled on'
                + ' every target. Restart this capture.\n');
        }
        const ads = adCount();
            if (ads > lastAdCount) { lastAdAt = Date.now(); }
            if (ads > 0 && !adsSeenAt) {
                adsSeenAt = Date.now();
                process.stderr.write('  AD BREAK detected (' + ads + ' ad-laden playlists so far)\n');
            }
            // Keep going well past the last ad-laden poll: the pod's declared end is what the tail is
            // measured against, and a capture that stops mid-break can only ever report a negative
            // tail -- which is exactly what both committed fixtures do.
            // Early exit keeps a short wait from being wasted once a break is in hand. For a long
            // deliberate scan that is the wrong trade: every channel in a 20-minute run exited
            // within ~5 minutes, so the extra window bought nothing. --all-breaks runs to the
            // deadline instead, collecting every break -- more pod shapes per channel, and the only
            // way an anonymous session might catch a full multi-ad pod playing out.
            if (!allBreaks && !RELOAD_MS && adsSeenAt && Date.now() - adsSeenAt > 120000) {
                process.stderr.write('  break captured plus 120s of tail, stopping\n');
                break;
            }
            if ((allBreaks || RELOAD_MS) && ads > lastAdCount) {
                process.stderr.write('  ad-laden playlists: ' + ads + (RELOAD_MS ? ' (load ' + load + ')' : '') + '\n');
            }
            lastAdCount = ads;
            if (shouldReload(Date.now(), lastLoadAt, lastAdAt, deadline, RELOAD_MS, lastCsaiAt)) {
                process.stderr.write('  ' + loadSummary(load) + '; reopening as a fresh viewer\n');
                await openLoad();
            }
        }
        fs.writeFileSync(OUT, JSON.stringify({ log: { version: '1.2', entries: entries, _csai: csaiEvents, _segments: segments } }));
        process.stderr.write(summariseSegments(segments) + ', saved as log._segments\n');
        if (WATCH) {
            fs.writeFileSync(OUT + '.video.log', videoLines.join('\n') + '\n');
            process.stderr.write('video: ' + videoLines.length + ' event line(s), saved to ' + OUT + '.video.log\n');
        }
        const csaiKinds = new Map();
        for (const c of csaiEvents) { csaiKinds.set(c.kind, (csaiKinds.get(c.kind) || 0) + 1); }
        process.stderr.write('client-side ad requests: ' + (csaiEvents.length
            ? csaiEvents.length + ' (' + [...csaiKinds].map(([k, n]) => k + ' ' + n).join(', ') + '), saved as log._csai'
            : 'none seen') + '\n');
        // Preroll mode leaves nothing playing: a tab left behind is captured by the next run.
        if (RELOAD_MS) {
            if (targetId) { await send('Target.closeTarget', { targetId }); }
            if (context) { await send('Target.disposeBrowserContext', { browserContextId: context }); }
        }
        if (INJECT) {
            fs.writeFileSync(OUT + '.console.log', consoleLines.join('\n') + '\n');
            process.stderr.write('saved ' + consoleLines.length + ' console lines to ' + OUT + '.console.log\n');
            if (!consoleLines.some((l) => l.includes('loading'))) {
                process.stderr.write('WARNING: the injected script never logged its loading line, so it'
                    + ' probably did not run before Twitch started.\n');
            }
        }
        if (RELOAD_MS) {
            const withAds = [];
            for (let n = 1; n <= load; n++) {
                process.stderr.write('  ' + loadSummary(n) + '\n');
                if (entries.some((e) => e._load === n && isAdEntry(e)) || csaiByLoad.get(n)) { withAds.push(n); }
            }
            process.stderr.write(load + ' loads, ' + withAds.length + ' with an ad break'
                + (withAds.length ? ' (load ' + withAds.join(', ') + ')' : '') + '\n');
        }
        process.stderr.write('saved ' + entries.length + ' playlists to ' + OUT
            + ' (' + adCount() + ' carrying stitched-ad)\n');
        // Not `=== 0`: the observed failure captured THREE playlists and then went silent for
        // forty minutes, so a zero-check would have passed it. A playing player produces ~2/s.
        if (entries.length < 20 && SECONDS > 120) {
            process.stderr.write('FAILED: only ' + entries.length + ' playlists in '
                + (SECONDS / 60).toFixed(0) + ' min. This is not a quiet channel -- a playing'
                + ' player yields roughly 2 per second, so the CDP attachment never delivered'
                + ' and nothing in this file is usable.\n');
        } else if (!adCount()) {
            process.stderr.write('no ad break in this window, but ' + entries.length + ' playlists'
                + ' were captured, so the hooks worked. '
                + (RELOAD_MS ? load + ' fresh visits drew no preroll: try another channel, or a longer window.\n'
                    : 'Midrolls depend on the streamer, so try again, or use --reload-every for prerolls.\n'));
        }
        process.exit(0);
    })().catch((e) => { process.stderr.write('ERR ' + (e && e.message ? e.message : e) + '\n'); process.exit(1); });
}

module.exports = { parseWindow, parseCli, injectSource, shouldReload, csaiAdRequestKind, localStorageSource,
    classifyVideoSample, summariseSegments };
