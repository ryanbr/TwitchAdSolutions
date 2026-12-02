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
    const injectArg = argv.find((a) => a.startsWith('--inject='));
    const rest = (portAt === -1 ? argv : argv.slice(0, portAt).concat(argv.slice(portAt + 2)))
        .filter((a) => a !== '--all-breaks' && !a.startsWith('--time=') && !a.startsWith('--inject='));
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
        inject: injectArg ? injectArg.slice('--inject='.length) : null
    };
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
    if (!CHANNEL) {
        process.stderr.write('usage: capture-har.js <channel> [--time=40m] [out.har] [--port 9222] [--all-breaks]\n'
                           + '       [--inject=vaft/vaft.user.js]  run a script in the page, log its console\n'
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
        const INJECT = cli.inject ? injectSource(cli.inject) : null;
        const consoleLines = [];
        const startedAtMs = Date.now();
        const note = (kind, text) => {
            consoleLines.push(((Date.now() - startedAtMs) / 1000).toFixed(1).padStart(7) + 's ' + kind + ' ' + text);
        };
        let pageSession = null;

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
                    if (m.params.targetInfo.type === 'page') {
                        await send('Page.enable', {}, s);
                        await send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT }, s);
                    }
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
                if (text.includes('[AD DEBUG]') || text.includes('TwitchAdSolutions')) { note('log', text); }
            }
            if (INJECT && m.method === 'Runtime.exceptionThrown') {
                const d = m.params.exceptionDetails || {};
                note('EXCEPTION', ((d.exception && d.exception.description) || d.text || '').split('\n')[0]);
            }
            if (m.method === 'Network.responseReceived' && m.params.response) {
                const r = m.params.response;
                const mime = r.mimeType || '';
                if (r.url.includes('.m3u8') || /mpegurl/i.test(mime)) {
                    meta.set(m.params.requestId, { url: r.url, mimeType: mime,
                        startedDateTime: new Date().toISOString(), sessionId: m.sessionId });
                }
            }
            if (m.method === 'Network.loadingFinished' && meta.has(m.params.requestId)) {
                const info = meta.get(m.params.requestId);
                meta.delete(m.params.requestId);
                const body = await send('Network.getResponseBody', { requestId: m.params.requestId }, info.sessionId);
                if (body && typeof body.body === 'string' && body.body) {
                    entries.push({ startedDateTime: info.startedDateTime,
                        request: { url: info.url },
                        response: { content: { text: body.body, mimeType: info.mimeType,
                            encoding: body.base64Encoded ? 'base64' : undefined } } });
                }
            }
        });

        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
        await send('Target.createTarget', { url: 'https://www.twitch.tv/' + CHANNEL });
        process.stderr.write('twitch.tv/' + CHANNEL + ', up to ' + SECONDS + 's ('
            + (SECONDS / 60).toFixed(1) + ' min)' + (allBreaks ? ', every break' : '')
            + (INJECT ? ', injecting ' + cli.inject : '') + '\n');

        const adCount = () => entries.filter((e) => decode(e).includes('twitch-stitched-ad')).length;
        const deadline = Date.now() + SECONDS * 1000;
        let adsSeenAt = 0;
        let reported = 0;
        let lastAdCount = 0;
    let warnedQuiet = false;
    const startedAt = Date.now();
        while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 2000));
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
            if (!allBreaks && adsSeenAt && Date.now() - adsSeenAt > 120000) {
                process.stderr.write('  break captured plus 120s of tail, stopping\n');
                break;
            }
            if (allBreaks && ads > lastAdCount) {
                lastAdCount = ads;
                process.stderr.write('  ad-laden playlists: ' + ads + '\n');
            }
        }
        fs.writeFileSync(OUT, JSON.stringify({ log: { version: '1.2', entries: entries } }));
        if (INJECT) {
            fs.writeFileSync(OUT + '.console.log', consoleLines.join('\n') + '\n');
            process.stderr.write('saved ' + consoleLines.length + ' console lines to ' + OUT + '.console.log\n');
            if (!consoleLines.some((l) => l.includes('loading'))) {
                process.stderr.write('WARNING: the injected script never logged its loading line, so it'
                    + ' probably did not run before Twitch started.\n');
            }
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
                + ' were captured, so the hooks worked. Midrolls depend on the streamer, so try'
                + ' again or use a cold load on an unfollowed channel for a preroll.\n');
        }
        process.exit(0);
    })().catch((e) => { process.stderr.write('ERR ' + (e && e.message ? e.message : e) + '\n'); process.exit(1); });
}

module.exports = { parseWindow, parseCli, injectSource };
