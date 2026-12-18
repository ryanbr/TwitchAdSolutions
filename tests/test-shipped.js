// Tests that run against the SHIPPED script sources, not copies.
// Run: node tests/test-shipped.js
//
// Companion to test.js, which keeps its own copies of the functions under test. Copies drift —
// this file loads the real text out of vaft/*.js and video-swap-new/*.js, and also asserts that
// the synced pairs stay byte-identical and that test.js's copied constants still match the
// scripts. Covers the helpers added or changed in v68.5.4 - v68.5.12.
const assert = require('assert');
const { read, extractFunction, load, workerScope: makeWorkerScope } = require('./extract.js');

let passed = 0;
let failed = 0;

function check(message, fn) {
    try {
        const r = fn();
        // An async body would return a promise here and its assertion failures would be
        // swallowed as unhandled rejections — every such test would pass unconditionally.
        // This bit once already; fail loudly instead.
        if (r && typeof r.then === 'function') {
            throw new Error('test body returned a promise — check() is synchronous, so its '
                + 'assertions could never fail; make the body synchronous');
        }
        passed++;
    } catch (err) {
        failed++;
        console.error('FAIL: ' + message + ' — ' + err.message);
    }
}

const VAFT = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js',
              'vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
const VSN = ['video-swap-new/video-swap-new.user.js',
             'video-swap-new/video-swap-new-ublock-origin.js',
             'video-swap-new/video-swap-new-ublock-origin-testing.js'];
const QUIET = 'const console = { log: () => {} };';
// Fixtures that span a WHOLE multi-ad pod, every ad disclosed and stitched, from the first marker
// to the release. The sweeps below were written when every multi-ad capture stopped at its first
// ad; they name these so the truncation claims stay asserted for the rest, and a further whole-pod
// capture still surfaces as a failure.
const WHOLE_POD = ['midroll-2adpod-2026-12-03.json', 'midroll-warn-2026-12-03.json', 'midroll-pageopen-2026-12-03.json',
    'midroll-pageopen2-2026-12-03.json'];
// Captured while vaft ran a ~4s backup search on every ad poll (the behaviour v68.5.74 removed), so
// polls were held and recorded late: gaps up to 5.8s and one poll out of order. Exempt from the
// 3500ms contiguity bound by name, still capped, so a real hole cannot hide behind the exemption.
// midroll-pageopen2 is the same with v68.5.74's hold: a full search still runs at break start and
// each time the 20s hold expires, and those three searches are its 5.4s gaps.
const SEARCH_DELAYED = { 'midroll-pageopen-2026-12-03.json': 6000, 'midroll-pageopen2-2026-12-03.json': 6000 };
// A capture can hold polls from more than one playlist session: midroll-pageopen has one poll of a
// second session (its own trigger URL, MEDIA-SEQUENCE 0) opening on a preroll. Per-pod checks run on
// the capture's main session, the trigger URL most polls carry; a poll with no trigger line stays in.
function mainSessionPolls(polls) {
    const trig = (t) => (t.match(/TRIGGER-URL="([^"]+)"/) || [])[1] || null;
    const counts = new Map();
    for (const t of polls) { const k = trig(t); if (k) { counts.set(k, (counts.get(k) || 0) + 1); } }
    const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return main ? polls.filter((t) => { const k = trig(t); return !k || k === main[0]; }) : polls;
}

// ============================================================
// videoCodecFamily — v68.5.6 (CODECS may be absent; must never throw)
// ============================================================
console.log('--- videoCodecFamily (shipped) ---');
{
    const { videoCodecFamily } = load([extractFunction(VAFT[0], 'videoCodecFamily')], ['videoCodecFamily'], QUIET);
    const cases = [
        ['avc1.4d402a,mp4a.40.2', 'avc', 'video-first AVC'],
        ['mp4a.40.2,avc1.4d402a', 'avc', 'audio-first AVC still classifies (was a bug)'],
        ['AVC1.4D402A', 'avc', 'case-insensitive'],
        ['hev1.2.4.L123.B0', 'hevc', 'hev1'],
        ['hvc1.2.4.L123.B0', 'hevc', 'hvc1'],
        ['av01.0.08M.08', 'av1', 'av01'],
        ['vp09.00.10.08', 'unknown', 'unhandled family'],
        ['', 'unknown', 'empty string'],
        [undefined, 'unknown', 'missing CODECS attribute does not throw'],
        [null, 'unknown', 'null does not throw'],
    ];
    for (const [input, expected, label] of cases) {
        check('videoCodecFamily: ' + label, () => assert.strictEqual(videoCodecFamily(input), expected));
    }
}

// ============================================================
// removeClientSideAdSlotMarkers — v68.5.9 (TTV-AB#108)
// ============================================================
console.log('--- removeClientSideAdSlotMarkers (shipped) ---');
{
    const { removeClientSideAdSlotMarkers: strip } =
        load([extractFunction(VAFT[0], 'removeClientSideAdSlotMarkers')], ['removeClientSideAdSlotMarkers'], QUIET);
    check('drops the maf-ad DATERANGE and keeps a stitched-ad one', () => assert.strictEqual(
        strip('#EXTM3U\n#EXT-X-DATERANGE:ID="s",CLASS="twitch-stitched-ad"\n#EXT-X-DATERANGE:ID="m",CLASS="twitch-maf-ad",DURATION=30\n#EXTINF:2.0,live\ns.ts\n'),
        '#EXTM3U\n#EXT-X-DATERANGE:ID="s",CLASS="twitch-stitched-ad"\n#EXTINF:2.0,live\ns.ts\n'));
    check('drops every maf-ad line, not just the first', () => assert.strictEqual(
        strip('#EXT-X-DATERANGE:CLASS="twitch-maf-ad"\n#EXTINF:2.0,live\na.ts\n#EXT-X-DATERANGE:CLASS="twitch-maf-ad"\n#EXTINF:2.0,live\nb.ts\n'),
        '#EXTINF:2.0,live\na.ts\n#EXTINF:2.0,live\nb.ts\n'));
    check('keeps the twitch-trigger class (also a signifier)', () => {
        const t = '#EXT-X-DATERANGE:CLASS="twitch-trigger"\n#EXTINF:2.0,live\ns.ts\n';
        assert.strictEqual(strip(t), t);
    });
    check('leaves a master playlist untouched (session metadata must survive)', () => {
        const m = '#EXTM3U\n#EXT-X-STREAM-INF:CODECS="avc1"\n#EXT-X-DATERANGE:CLASS="twitch-maf-ad"\nu\n';
        assert.strictEqual(strip(m), m);
    });
    check('identity when the marker is absent', () => {
        const p = '#EXTM3U\n#EXTINF:2.0,live\ns.ts\n';
        assert.strictEqual(strip(p), p);
    });
    check('ignores the string outside a DATERANGE line', () => {
        const t = '#EXTINF:2.0,live\ns.ts\n# twitch-maf-ad mentioned in a comment\n';
        assert.strictEqual(strip(t), t);
    });
    check('handles a final line with no trailing newline', () => assert.strictEqual(
        strip('#EXTINF:2.0,live\ns.ts\n#EXT-X-DATERANGE:CLASS="twitch-maf-ad"'), '#EXTINF:2.0,live\ns.ts\n'));
    check('handles CRLF', () => assert.strictEqual(
        strip('#EXTINF:2\r\n#EXT-X-DATERANGE:CLASS="twitch-maf-ad"\r\nseg.ts'), '#EXTINF:2\r\nseg.ts'));
    check('passes a non-string through unchanged', () => {
        assert.strictEqual(strip(null), null);
        assert.strictEqual(strip(undefined), undefined);
    });
    check('logging is bounded over a long session, not periodic', () => {
        // The bug this pins (2026-12-01): a once-per-30s dedupe looked fine in review but
        // produced two lines a minute forever, because the marker is present on playlists for
        // minutes at a time rather than only during an ad slot. Counter-based logging cannot
        // trickle — the line count is a function of the number removed, not of elapsed time.
        const withLogs = load([extractFunction(VAFT[0], 'removeClientSideAdSlotMarkers')],
            ['removeClientSideAdSlotMarkers', '__logs'],
            'const logged = [];\nconst console = { log: (m) => logged.push(m) };\nfunction __logs() { return logged; }');
        const one = '#EXT-X-DATERANGE:CLASS="twitch-maf-ad"\n#EXTINF:2.0,live\ns.ts\n';
        for (let i = 0; i < 120; i++) { withLogs.removeClientSideAdSlotMarkers(one); }
        const lines = withLogs.__logs();
        // first + the 50th + the 100th = 3, not 120 and not a per-30s trickle.
        assert.strictEqual(lines.length, 3, 'logged ' + lines.length + ' lines for 120 removals');
        assert.match(lines[0], /1 removed this session/);
        assert.match(lines[2], /100 removed this session/);
        // And no TTV-AB attribution in user-facing output; it stays in the comments.
        for (const l of lines) { assert.ok(!/TTV-AB/.test(l), 'log still carries an upstream reference'); }
    });
}

// ============================================================
// getIndependentVideoAdLabel — v68.5.10 (TTV-AB#93)
// ============================================================
console.log('--- getIndependentVideoAdLabel (shipped) ---');
{
    const { getIndependentVideoAdLabel: labelOf } =
        load([extractFunction(VAFT[0], 'getIndependentVideoAdLabel')], ['getIndependentVideoAdLabel'], QUIET);
    const el = (attrs, siblings) => {
        const e = { getAttribute: (k) => (k in attrs ? attrs[k] : null), parentElement: null };
        if (siblings) { e.parentElement = { children: [e].concat(siblings) }; }
        return e;
    };
    check('exact aria-label, trimmed and lowercased', () =>
        assert.strictEqual(labelOf(el({ 'aria-label': '  Video Advertisement ' })), 'video advertisement'));
    check('this-advertisement prefix', () =>
        assert.strictEqual(labelOf(el({ 'aria-label': 'This advertisement ends in 15s' })), 'this advertisement ends in 15s'));
    check('unrelated aria-label is not a match', () =>
        assert.strictEqual(labelOf(el({ 'aria-label': 'Stream video' })), ''));
    check('aria-labelledby pointing at a hidden sibling', () =>
        assert.strictEqual(labelOf(el({ 'aria-labelledby': 'l1' }, [{ id: 'l1', hidden: true }])), 'labelledby=l1'));
    check('aria-labelledby pointing at a VISIBLE sibling is not a match', () =>
        assert.strictEqual(labelOf(el({ 'aria-labelledby': 'l1' }, [{ id: 'l1', hidden: false }])), ''));
    check('aria-labelledby with no matching sibling', () =>
        assert.strictEqual(labelOf(el({ 'aria-labelledby': 'l1' }, [{ id: 'other', hidden: true }])), ''));
    check('no attributes at all', () => assert.strictEqual(labelOf(el({})), ''));
}

// ============================================================
// getPlayerVideoElement — v68.5.4, container-scoped in v68.5.12
// ============================================================
console.log('--- getPlayerVideoElement (shipped) ---');
{
    const PRELUDE = QUIET + '\nlet cachedPlayerRootDiv = null; let document = null;'
        + '\nfunction __setCtx(root, doc) { cachedPlayerRootDiv = root; document = doc; }';
    const { getPlayerVideoElement, __setCtx } =
        load([extractFunction(VAFT[0], 'getPlayerVideoElement')], ['getPlayerVideoElement', '__setCtx'], PRELUDE);
    const V = (name, marked) => ({ name, dataset: marked ? { tasAdHidden: '1' } : {} });
    const root = (vids, connected) => ({ isConnected: connected !== false, getElementsByTagName: () => vids });
    const doc = (vids) => ({ getElementsByTagName: () => vids });
    const player = V('player');
    const adUnmarked = V('ad');
    const adMarked = V('ad', true);
    const resolves = (label, r, d, want) => check('getPlayerVideoElement: ' + label, () => {
        __setCtx(r, d);
        const got = getPlayerVideoElement();
        assert.strictEqual(got ? got.name : null, want);
    });
    // The v68.5.12 fix: an unmarked ad element earlier in the document no longer wins.
    resolves('unmarked ad before the player resolves to the player', root([player]), doc([adUnmarked, player]), 'player');
    resolves('marked ad before the player', root([player]), doc([adMarked, player]), 'player');
    // Every path where the container lookup cannot help must behave exactly as it did before.
    resolves('no player root yet falls back to document order', null, doc([adMarked, player]), 'player');
    resolves('disconnected root falls back', root([player], false), doc([adMarked, player]), 'player');
    resolves('player not inside the root falls back', root([]), doc([adMarked, player]), 'player');
    resolves('root empty and only an unmarked ad present', root([]), doc([adUnmarked]), 'ad');
    resolves('no videos at all', root([]), doc([]), null);
    resolves('player marked falls through to the next unmarked', root([V('player', true)]), doc([V('player', true), adUnmarked]), 'ad');
}

// ============================================================
// armFfzCompressorResume — FFZ's compressor swaps the <video> on reload (#270, FFZ#1855)
// ============================================================
console.log('--- armFfzCompressorResume (shipped) ---');
{
    // Fake clock and timers, so the 100ms poll and the 3000ms window run deterministically.
    const PRELUDE = `
        const __logs = []; const console = { log: (m) => __logs.push(m) };
        let __now = 0; let __timers = []; let __cur = null;
        const Date = { now: () => __now };
        const playerBufferState = { userPauseIntent: false };
        function getPlayerVideoElement() { return __cur; }
        function setInterval(fn, ms) { const t = { fn, ms, every: true, live: true }; __timers.push(t); return t; }
        function setTimeout(fn, ms) { const t = { fn, ms, every: false, live: true, at: __now + ms }; __timers.push(t); return t; }
        function clearInterval(t) { if (t) t.live = false; }
        function __advance(ms) {
            const end = __now + ms;
            while (__now < end) {
                __now += 100;
                for (const t of __timers.slice()) {
                    if (!t.live) continue;
                    if (t.every) t.fn();
                    else if (__now >= t.at) { t.live = false; t.fn(); }
                }
            }
        }
        function __reset(cur) { __now = 0; __timers = []; __cur = cur; __logs.length = 0; playerBufferState.userPauseIntent = false; }
        function __setCur(v) { __cur = v; }
        function __liveIntervals() { return __timers.filter(t => t.every && t.live).length; }`;
    const L = load([extractFunction(VAFT[0], 'armFfzCompressorResume')],
        ['armFfzCompressorResume', '__advance', '__reset', '__setCur', '__liveIntervals', '__logs', 'playerBufferState'], PRELUDE);
    const vid = (o) => {
        const v = Object.assign({ paused: false, ended: false, readyState: 0, autoplay: false, plays: 0, listeners: {} }, o);
        v.play = () => { v.plays++; return Promise.resolve(); };
        v.addEventListener = (type, fn) => { v.listeners[type] = fn; };
        return v;
    };
    check('ffz resume: no-op without the compressor marker (non-FFZ users unaffected)', () => {
        const old = vid({});
        L.__reset(old);
        assert.strictEqual(L.armFfzCompressorResume(old), false);
        assert.strictEqual(L.__liveIntervals(), 0);
        const fresh = vid({ paused: true });
        L.__setCur(fresh);
        L.__advance(3500);
        assert.strictEqual(fresh.autoplay, false);
        assert.strictEqual(fresh.plays, 0);
    });
    check('ffz resume: no-op when the old element was paused or ended, or is missing', () => {
        for (const old of [vid({ _ffz_compressor: {}, paused: true }), vid({ _ffz_compressor: {}, ended: true }), null]) {
            L.__reset(old);
            assert.strictEqual(L.armFfzCompressorResume(old), false);
            assert.strictEqual(L.__liveIntervals(), 0);
        }
    });
    check('ffz resume: replacement that lands paused gets autoplay, cleared once playing', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        assert.strictEqual(L.armFfzCompressorResume(old), true);
        L.__advance(300);
        const fresh = vid({ paused: true, readyState: 0 });
        L.__setCur(fresh);
        L.__advance(100);
        assert.strictEqual(fresh.autoplay, true);
        assert.strictEqual(fresh.plays, 0, 'play() before the source loads would be aborted by the load');
        assert.strictEqual(L.__logs.length, 1);
        L.__advance(500);
        assert.strictEqual(L.__logs.length, 1, 'the same element must be handled only once');
        fresh.listeners.playing();
        assert.strictEqual(fresh.autoplay, false);
    });
    check('ffz resume: replacement that already has data is also played', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        const fresh = vid({ paused: true, readyState: 2 });
        L.__setCur(fresh);
        L.__advance(100);
        assert.strictEqual(fresh.plays, 1);
    });
    check('ffz resume: autoplay is cleared after 5s even if playing never fires', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        const fresh = vid({ paused: true });
        L.__setCur(fresh);
        L.__advance(100);
        assert.strictEqual(fresh.autoplay, true);
        L.__advance(5000);
        assert.strictEqual(fresh.autoplay, false);
    });
    check('ffz resume: leaves a replacement that is already playing alone', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        const fresh = vid({ paused: false, readyState: 4 });
        L.__setCur(fresh);
        L.__advance(100);
        assert.strictEqual(fresh.autoplay, false);
        assert.strictEqual(fresh.plays, 0);
        assert.strictEqual(L.__logs.length, 0);
    });
    // Hard reload with the compressor: FFZ swaps inside its setSrc wrapper, then the new media
    // player instance can swap again. Autoplay left on the first, now detached, would do nothing.
    check('ffz resume: a second swap inside the window is handled too', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        const first = vid({ paused: true });
        L.__setCur(first);
        L.__advance(200);
        const second = vid({ paused: true });
        L.__setCur(second);
        L.__advance(100);
        assert.strictEqual(first.autoplay, true);
        assert.strictEqual(second.autoplay, true);
        assert.strictEqual(L.__logs.length, 2);
    });
    check('ffz resume: a user pause during the window stops the watch', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        L.__advance(200);
        L.playerBufferState.userPauseIntent = true;
        L.__advance(100);
        assert.strictEqual(L.__liveIntervals(), 0);
    });
    check('ffz resume: respects a user pause seen before the replacement', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        L.playerBufferState.userPauseIntent = true;
        const fresh = vid({ paused: true, readyState: 4 });
        L.__setCur(fresh);
        L.__advance(100);
        assert.strictEqual(fresh.autoplay, false);
        assert.strictEqual(fresh.plays, 0);
    });
    check('ffz resume: gives up after 3s with no replacement, and acts on nothing later', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        L.__advance(3200);
        assert.strictEqual(L.__liveIntervals(), 0);
        const late = vid({ paused: true, readyState: 4 });
        L.__setCur(late);
        L.__advance(500);
        assert.strictEqual(late.autoplay, false);
        assert.strictEqual(late.plays, 0);
    });
    check('ffz resume: no element mounted mid-swap keeps polling', () => {
        const old = vid({ _ffz_compressor: {} });
        L.__reset(old);
        L.armFfzCompressorResume(old);
        L.__setCur(null);
        L.__advance(500);
        assert.strictEqual(L.__liveIntervals(), 1);
        const fresh = vid({ paused: true });
        L.__setCur(fresh);
        L.__advance(100);
        assert.strictEqual(fresh.autoplay, true);
    });
    check('ffz resume: byte-identical in all four vaft files', () => {
        const ref = extractFunction(VAFT[0], 'armFfzCompressorResume');
        for (const f of VAFT) assert.strictEqual(extractFunction(f, 'armFfzCompressorResume'), ref, f);
    });
    // The swap happens inside setSrc, so arming after it would capture the replacement as "old".
    check('ffz resume: armed once per file, guarded, immediately before setSrc', () => {
        const CALL = '            try { armFfzCompressorResume(preReloadVideo); } catch {}\n';
        const SET = '            playerState.setSrc({ isNewMediaPlayerInstance: hardReload, refreshAccessToken: refreshToken });';
        for (const f of VAFT) {
            const src = read(f);
            assert.strictEqual(src.split('armFfzCompressorResume(').length - 1, 2, f + ': expected definition + one call');
            assert.ok(src.includes(CALL + SET), f + ': call not directly before setSrc');
        }
    });
}

// ============================================================
// Reload diagnostics — describeFfzForLog / describePausedLanding (issue #270)
// ============================================================
console.log('--- reload diagnostics (shipped) ---');
{
    const PRELUDE = QUIET + `
        let window = undefined; let __player = null; let __throwLookup = false;
        function getPlayerAndState() { if (__throwLookup) throw new Error('x'); return __player ? { player: __player, state: {} } : null; }
        function __set(w, p, t) { window = w; __player = p; __throwLookup = !!t; }`;
    const L = load([extractFunction(VAFT[0], 'describeFfzForLog'), extractFunction(VAFT[0], 'describePausedLanding')],
        ['describeFfzForLog', 'describePausedLanding', '__set'], PRELUDE);
    check('ffz note: nothing without FFZ in the page (non-FFZ log lines unchanged)', () => {
        L.__set(undefined); assert.strictEqual(L.describeFfzForLog({}), '');
        L.__set({}); assert.strictEqual(L.describeFfzForLog({ _ffz_compressor: {} }), '');
    });
    check('ffz note: loaded, compressor on / off / unknown', () => {
        L.__set({ ffz: {} });
        assert.strictEqual(L.describeFfzForLog({ _ffz_compressor: {} }), ' (FFZ loaded, audio compressor on)');
        assert.strictEqual(L.describeFfzForLog({}), ' (FFZ loaded, audio compressor off)');
        assert.strictEqual(L.describeFfzForLog(null), ' (FFZ loaded, audio compressor unknown)');
    });
    check('ffz note: a throwing window getter yields nothing rather than throwing into the reload', () => {
        L.__set(Object.defineProperty({}, 'ffz', { get() { throw new Error('x'); } }));
        assert.strictEqual(L.describeFfzForLog({}), '');
    });
    const v = (o) => Object.assign({ readyState: 0, muted: false }, o);
    check('paused landing: new element, Twitch paused', () => {
        L.__set(undefined, { isPaused: () => true });
        const old = v({}); const cur = v({ readyState: 1, muted: true });
        assert.strictEqual(L.describePausedLanding(cur, old), ' (new element, readyState 1, muted, Twitch player reports paused)');
    });
    check('paused landing: same element, Twitch playing', () => {
        L.__set(undefined, { isPaused: () => false });
        const cur = v({ readyState: 4 });
        assert.strictEqual(L.describePausedLanding(cur, cur), ' (same element, readyState 4, unmuted, Twitch player reports playing)');
    });
    check('paused landing: unknowns are stated, not guessed', () => {
        L.__set(undefined, null);
        assert.strictEqual(L.describePausedLanding(v({}), null), ' (pre-reload element unknown, readyState 0, unmuted, Twitch player reports unknown)');
        L.__set(undefined, null, true);
        assert.strictEqual(L.describePausedLanding(v({}), null), ' (pre-reload element unknown, readyState 0, unmuted, Twitch player reports unknown)');
        L.__set(undefined, { isPaused: () => { throw new Error('x'); } });
        assert.ok(L.describePausedLanding(v({}), null).endsWith('Twitch player reports unknown)'));
    });
    check('reload diagnostics: byte-identical in all four vaft files', () => {
        for (const name of ['describeFfzForLog', 'describePausedLanding']) {
            const ref = extractFunction(VAFT[0], name);
            for (const f of VAFT) assert.strictEqual(extractFunction(f, name), ref, f + ' ' + name);
        }
    });
    // preReloadVideo is read by the setTimeout(…, 3000) closure, so it must be declared in the
    // reload branch before the log line, and every use must sit after that declaration.
    check('reload diagnostics: wired into the reload line and the 3000ms resume line', () => {
        for (const f of VAFT) {
            const src = read(f);
            const decl = src.indexOf('            let preReloadVideo = null;\n            try { preReloadVideo = getPlayerVideoElement(); } catch {}\n');
            assert.ok(decl > 0, f + ': preReloadVideo declaration');
            assert.strictEqual(src.split('let preReloadVideo').length - 1, 1, f);
            const logLine = src.indexOf("console.log('[AD DEBUG] Reloading Twitch player' + (hardReload ? ' (hard)' : ' (soft)') + describeFfzForLog(preReloadVideo));");
            const arm = src.indexOf('try { armFfzCompressorResume(preReloadVideo); } catch {}');
            const landed = src.indexOf("element landed paused after reload' + describePausedLanding(postReloadVideo, preReloadVideo));");
            assert.ok(decl < logLine && logLine < arm && arm < landed, f + ': order decl < log < arm < resume');
            assert.strictEqual(src.slice(decl).split('preReloadVideo').length - 1, 5, f + ': no other use of preReloadVideo');
        }
    });
}

// ============================================================
// startDriftCorrection — a refused playbackRate is reported (FFZ "Allow the player to speed up")
// ============================================================
console.log('--- startDriftCorrection rate read-back (shipped) ---');
{
    const PRELUDE = `
        const __logs = []; const console = { log: (m) => __logs.push(m) };
        let DriftCorrectionRate = 1.1; let driftCatchUpInterval = null; let driftCatchUpTimeout = null; let driftVideoElement = null;
        let __timers = [];
        function setInterval(fn, ms) { const t = { fn, ms }; __timers.push(t); return t; }
        function setTimeout(fn, ms) { const t = { fn, ms }; __timers.push(t); return t; }
        function clearInterval() {} function clearTimeout() {}
        function getPlayerVideoElement() { return null; }
        function __reset(rate) { DriftCorrectionRate = rate; __logs.length = 0; __timers = []; }
        function __restoreTimer() { return __timers.find(t => t.ms === 30000); }`;
    const L = load([extractFunction(VAFT[0], 'startDriftCorrection')],
        ['startDriftCorrection', '__reset', '__restoreTimer', '__logs'], PRELUDE);
    // FFZ's installPlaybackRate with allow-catchup off (src/sites/shared/player.jsx), reduced to
    // its accept/refuse rule: 1, below 1, or 1.1 and above are applied; the rest are dropped.
    const ffzVideo = () => {
        let rate = 1;
        return { get playbackRate() { return rate; },
                 set playbackRate(v) { if (v === 1 || v < 1 || v >= 1.1) rate = v; } };
    };
    const plainVideo = () => ({ playbackRate: 1 });
    const refusals = () => L.__logs.filter((m) => m.includes('was not applied')).length;
    check('drift rate: an accepted rate logs no refusal (plain element, and FFZ at the default 1.1)', () => {
        L.__reset(1.1);
        L.startDriftCorrection(plainVideo());
        L.startDriftCorrection(ffzVideo());
        assert.strictEqual(refusals(), 0);
        L.__reset(1.05);
        L.startDriftCorrection(plainVideo());
        assert.strictEqual(refusals(), 0);
    });
    check('drift rate: FFZ refusing 1.05 is reported once, naming the rate and what it reads back', () => {
        L.__reset(1.05);
        const v = ffzVideo();
        L.startDriftCorrection(v);
        assert.strictEqual(v.playbackRate, 1, 'the fake must actually refuse');
        assert.strictEqual(refusals(), 1);
        assert.ok(L.__logs.find((m) => m.includes('was not applied')).includes('rate 1.05x was not applied (the player reads back 1x)'));
        L.startDriftCorrection(ffzVideo());
        assert.strictEqual(refusals(), 1, 'once per page, not per correction');
    });
    check('drift rate: a refusal still arms the 30s restore to 1.0', () => {
        L.__reset(1.05);
        const v = ffzVideo();
        L.startDriftCorrection(v);
        const t = L.__restoreTimer();
        assert.ok(t, '30s restore armed');
        t.fn();
        assert.strictEqual(v.playbackRate, 1);
    });
    check('drift rate: read-back byte-identical in all four vaft files', () => {
        const ref = extractFunction(VAFT[0], 'startDriftCorrection');
        assert.ok(ref.includes('videoElement.playbackRate !== DriftCorrectionRate'));
        for (const f of VAFT) assert.strictEqual(extractFunction(f, 'startDriftCorrection'), ref, f);
    });
}

// ============================================================
// localStorage hook — writes that bypass setItem (FFZ scroll volume) are adopted
// ============================================================
// The hook lives inside onContentLoaded, so its block is sliced out by its own boundaries and run
// against a fake Storage that, like the real one, turns a plain property write into a stored item.
console.log('--- localStorage hook (shipped) ---');
{
    const sliceHook = (f) => {
        const src = read(f);
        const A = '        // Hooks for preserving volume / resolution\n';
        const B = "            localStorageHookFailed = true;\n        }\n";
        const i = src.indexOf(A);
        const j = src.indexOf(B, i);
        assert.ok(i > 0 && j > i, f + ': hook block found');
        return src.slice(i, j + B.length);
    };
    // vaft 68.5.62 first; video-swap-new and strip carry the same hook and got the same fix.
    const LS_VSN = ['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js',
                    'video-swap-new/video-swap-new-ublock-origin-testing.js'];
    const LS_FILES = VAFT.concat(LS_VSN, ['strip/strip.user.js']);
    const METHODS = ['getItem', 'setItem', 'removeItem'];
    const makeStorage = (init) => {
        const data = new Map(Object.entries(init || {}));
        const methods = {
            getItem(k) { return data.has(k) ? data.get(k) : null; },
            setItem(k, v) { data.set(k, String(v)); },
            removeItem(k) { data.delete(k); },
        };
        const target = Object.assign({}, methods);
        const proxy = new Proxy(target, {
            get(t, k) { return k in t ? t[k] : (data.has(k) ? data.get(k) : undefined); },
            // Assigning a method name replaces the method (Chrome lets the hook install);
            // anything else is a stored item, which is what `localStorage.volume = x` does.
            set(t, k, v) { if (METHODS.includes(k)) t[k] = v; else data.set(k, String(v)); return true; },
        });
        return { proxy, data };
    };
    const run = (f, init) => {
        const st = makeStorage(init);
        const listeners = {};
        const win = { addEventListener: (type, fn) => { listeners[type] = fn; } };
        const body = 'let localStorageHookFailed = false;\n' + sliceHook(f) + '\nreturn localStorageHookFailed;';
        const logs = [];
        const failed = new Function('localStorage', 'window', 'maskAsNative', 'console', body)(st.proxy, win, (fn) => fn, { log: (m) => logs.push(m) });
        assert.strictEqual(failed, false);
        return { ls: st.proxy, data: st.data, logs, fire: (e) => listeners.storage(Object.assign({ storageArea: st.proxy }, e)) };
    };
    check('ls hook: a property write to volume (FFZ scroll) is seen by getItem', () => {
        for (const f of LS_FILES) {
            const t = run(f, { volume: '0.5' });
            assert.strictEqual(t.ls.getItem('volume'), '0.5');
            t.ls.volume = 0.3;
            assert.strictEqual(t.ls.getItem('volume'), '0.3', f);
            assert.strictEqual(t.logs.filter((m) => m.includes('"volume" was changed without setItem')).length, 1, f);
            t.ls.volume = 0.2;
            assert.strictEqual(t.ls.getItem('volume'), '0.2', f);
            assert.strictEqual(t.logs.filter((m) => m.includes('was changed without setItem')).length, 1, f + ': once per key');
        }
    });
    check('ls hook: nothing is logged when every write goes through setItem', () => {
        for (const f of LS_FILES) {
            const t = run(f, { volume: '0.5' });
            t.ls.setItem('volume', '0.4');
            t.ls.getItem('volume');
            assert.strictEqual(t.logs.length, 0, f);
        }
    });
    check('ls hook: the reload restore no longer writes the stale volume back', () => {
        for (const f of LS_FILES) {
            const t = run(f, { volume: '0.5' });
            t.ls.volume = 0.3;
            const captured = t.ls.getItem('volume');// what doTwitchPlayerTask reads before setSrc
            t.ls.setItem('volume', captured);// the 3000ms restore
            assert.strictEqual(t.data.get('volume'), '0.3', f);
        }
    });
    check('ls hook: setItem behaves as before (cache serves the written value)', () => {
        for (const f of LS_FILES) {
            const t = run(f, { 'video-quality': '{"default":"1080p60"}' });
            t.ls.setItem('video-quality', '{"default":"720p60"}');
            assert.strictEqual(t.ls.getItem('video-quality'), '{"default":"720p60"}', f);
            assert.strictEqual(t.ls.getItem('volume'), null, f);
            t.ls.setItem('volume', 0.7);// non-string: cache keeps it raw, as before
            assert.strictEqual(t.ls.getItem('volume'), 0.7, f);
        }
    });
    check('ls hook: another tab\'s write (storage event) is still not adopted', () => {
        for (const f of LS_FILES) {
            const t = run(f, { 'video-quality': '{"default":"1080p60"}' });
            t.data.set('video-quality', '{"default":"160p30"}');
            t.fire({ key: 'video-quality', newValue: '{"default":"160p30"}' });
            assert.strictEqual(t.ls.getItem('video-quality'), '{"default":"1080p60"}', f);
            // A later same-tab bypass write is adopted again.
            t.ls['video-quality'] = '{"default":"480p30"}';
            assert.strictEqual(t.ls.getItem('video-quality'), '{"default":"480p30"}', f);
        }
    });
    check('ls hook: another tab clearing storage is not adopted either', () => {
        for (const f of LS_FILES) {
            const t = run(f, { volume: '0.5' });
            t.data.clear();
            t.fire({ key: null, newValue: null });
            assert.strictEqual(t.ls.getItem('volume'), '0.5', f);
        }
    });
    check('ls hook: sessionStorage events are ignored', () => {
        for (const f of LS_FILES) {
            const t = run(f, { volume: '0.5' });
            t.fire({ storageArea: {}, key: 'volume', newValue: '0.9' });
            t.ls.volume = 0.9;// same-tab write of that same value must still be adopted
            assert.strictEqual(t.ls.getItem('volume'), '0.9', f);
        }
    });
    check('ls hook: a same-tab removeItem is adopted (null), uncached keys pass through', () => {
        for (const f of LS_FILES) {
            const t = run(f, { volume: '0.5', other: 'x' });
            t.ls.removeItem('volume');
            assert.strictEqual(t.ls.getItem('volume'), null, f);
            assert.strictEqual(t.ls.getItem('other'), 'x', f);
        }
    });
    check('ls hook: byte-identical in all four vaft files', () => {
        const ref = sliceHook(VAFT[0]);
        assert.ok(ref.includes('syncedRealValues'));
        for (const f of VAFT) assert.strictEqual(sliceHook(f), ref, f);
    });
    check('ls hook: byte-identical in all three video-swap-new files', () => {
        const ref = sliceHook(LS_VSN[0]);
        assert.ok(ref.includes('syncedRealValues'));
        for (const f of LS_VSN) assert.strictEqual(sliceHook(f), ref, f);
    });
}

// strip's conflict guard (ported from rrro0orrr 6264e0f): a skipped strip must leave the active
// script's version marker alone. Lowering it let a duplicate install of a newer script start twice.
console.log('--- strip conflict guard (shipped) ---');
check('strip: skipping leaves a newer script\'s version marker untouched', () => {
    const src = read('strip/strip.user.js');
    const start = src.indexOf('    const ourTwitchAdSolutionsVersion = ');
    // Anchored on the newline: the old code's line inside the if block carries this text too.
    const end = src.indexOf('\n    window.twitchAdSolutionsVersion = ourTwitchAdSolutionsVersion;', start);
    assert.ok(start > 0 && end > start, 'conflict guard found');
    const window = { twitchAdSolutionsVersion: 148 };
    const ran = new Function('window', 'console', src.slice(start, end) + '\nreturn "ran";')(window, { log: () => {} });
    assert.strictEqual(ran, undefined, 'strip did not skip');
    assert.strictEqual(window.twitchAdSolutionsVersion, 148);
});

// ============================================================
// CSAI page ads (v68.5.63) — browse-page formats are not stream breaks
// ============================================================
// On the directory and following pages Twitch requests DIRECTORY_BANNER and
// OUTSTREAM_BROWSE_PAGE_VIDEO from edge.ads.twitch.tv, both carrying bp=midroll. They were logged
// as midrolls "vaft never saw" and armed the playlist capture (issue #270 logs; a capture with
// page-load polls 35 minutes before its break). URLs are shaped like the ones in those logs.
console.log('--- CSAI page ads (shipped) ---');
{
    const U = (q) => 'https://edge.ads.twitch.tv/ads?dur=60&dt=2&' + q + '&pbid=twitch&plat=web';
    for (const f of VAFT) {
        check(f + ': csaiAdType tells page ads from stream ads', () => {
            const { csaiAdType } = load([extractFunction(f, 'csaiAdType')], ['csaiAdType'], QUIET);
            assert.strictEqual(csaiAdType(U('afmt=DIRECTORY_BANNER&bp=midroll')), 'page ad DIRECTORY_BANNER');
            assert.strictEqual(csaiAdType(U('afmt=OUTSTREAM_BROWSE_PAGE_VIDEO&bp=midroll')), 'page ad OUTSTREAM_BROWSE_PAGE_VIDEO');
            // Anything else keeps the bp= classification, afmt or not.
            assert.strictEqual(csaiAdType(U('bp=midroll')), 'midroll');
            assert.strictEqual(csaiAdType(U('afmt=VIDEO&bp=preroll')), 'preroll');
            assert.strictEqual(csaiAdType(U('afmt=STANDARD_VIDEO')), 'unknown');
            // afmt is read as a parameter, not found anywhere in the URL.
            assert.strictEqual(csaiAdType(U('xafmt=DIRECTORY_BANNER&bp=midroll')), 'midroll');
        });
    }
    // countCsaiRequest, run against a recording postTwitchWorkerMessage and console.
    const run = (f, calls) => {
        const logs = [], sent = [];
        const PRE = `const console = { log: (m) => __logs.push(m) };
            let CapturePlaylists = true; let csaiCaptureArmedAt = 0;
            const csaiRequestCounts = Object.create(null);
            const playerBufferState = { inAdBreak: false, channelName: 'chan' };
            function postTwitchWorkerMessage(k) { __sent.push(k); }`;
        const fn = new Function('__logs', '__sent', PRE + '\n' + extractFunction(f, 'countCsaiRequest')
            + '\nreturn { countCsaiRequest, setNow: (t) => { csaiCaptureArmedAt = t; } };')(logs, sent);
        for (const [type, t] of calls) { fn.setNow(-1e12); fn.countCsaiRequest(type, t || 'fetch'); }
        return { logs, sent };
    };
    for (const f of VAFT) {
        check(f + ': a page ad neither arms the capture nor claims a missed ad', () => {
            const r = run(f, [['page ad DIRECTORY_BANNER']]);
            assert.deepStrictEqual(r.sent, [], 'a page ad must not arm the playlist capture');
            assert.strictEqual(r.logs.length, 1);
            assert.ok(r.logs[0].includes('page ad DIRECTORY_BANNER'), r.logs[0]);
            assert.ok(r.logs[0].includes('outside the player'), r.logs[0]);
            assert.ok(!r.logs[0].includes('vaft never saw'), r.logs[0]);
        });
        check(f + ': a stream midroll still arms and still reports the miss', () => {
            const r = run(f, [['midroll']]);
            assert.deepStrictEqual(r.sent, ['ArmCapture']);
            assert.ok(r.logs[0].includes('vaft never saw this ad'), r.logs[0]);
        });
        check(f + ': page-ad lines are deduped like the rest (first, then every 10th)', () => {
            const r = run(f, Array.from({ length: 20 }, () => ['page ad OUTSTREAM_BROWSE_PAGE_VIDEO']));
            assert.strictEqual(r.logs.length, 3);
            assert.ok(r.logs[2].includes('20 of this format so far'), r.logs[2]);
        });
        check(f + ': both CSAI call sites classify through csaiAdType', () => {
            assert.strictEqual(read(f).split('const csaiType = csaiAdType(csaiUrl);').length - 1, 2);
        });
    }
}

// ============================================================
// Ad-detected line leads with the pod's filled length while ads are unmarked (v68.5.63)
// ============================================================
// Sliced from processM3U8 by its own boundaries and run with the inputs it reads.
console.log('--- ad-detected pod line (shipped) ---');
{
    const slicePodInfo = (f) => {
        const src = read(f);
        const i = src.indexOf('                const podInfo = declaredAds > 0');
        const j = src.indexOf("                    : ' ad(s), no declared duration';", i);
        assert.ok(i > 0 && j > i, f + ': podInfo block found');
        return src.slice(i, j) + "                    : ' ad(s), no declared duration';\n";
    };
    const pod = (f, podLength, declaredAds, declaredSec, podSeconds) =>
        new Function('podLength', 'declaredAds', 'declaredSec', 'declared',
            slicePodInfo(f) + 'return podInfo;')(podLength, declaredAds, declaredSec, { podSeconds });
    for (const f of VAFT) {
        check(f + ': unmarked ads -> the pod filled length leads (the 2-ad, 21s pod)', () => {
            assert.strictEqual(pod(f, 2, 1, 15.241, 21), ' ad(s), 21s filled (1 of 2 marked so far, 15.2s)');
        });
        check(f + ': every ad marked, or no pod length -> the line is as before', () => {
            assert.strictEqual(pod(f, 2, 2, 21.482, 21), ' ad(s), 21.5s declared');
            assert.strictEqual(pod(f, 1, 1, 30.241, 30), ' ad(s), 30.2s declared');
            assert.strictEqual(pod(f, 3, 1, 30.2, 0), ' ad(s), 30.2s declared (1 marked in window)');
            assert.strictEqual(pod(f, 1, 2, 45.4, 30), ' ad(s), 45.4s declared (2 marked in window)');
            assert.strictEqual(pod(f, 2, 0, 0, 0), ' ad(s), no declared duration');
        });
    }
}

// ============================================================
// tasCaptureFixture keeps only the contiguous run around the break (v68.5.64)
// ============================================================
// A real capture held 5 page-load polls, then nothing for 35 minutes, then the break, and the
// fixture reported maxPollGapMs 2089138. Split at >10s gaps (tools/fixture-from-polls.js --break).
console.log('--- capture fixture run selection (shipped) ---');
{
    const P = (at, ads, raw) => ({ at, rawHasAds: !!ads, raw: raw || ('poll@' + at), signifiers: ads ? ['stitched-ad'] : [] });
    const seq = (start, n, adsFrom, adsTo) => Array.from({ length: n }, (_, i) =>
        P(start + i * 2000, i >= (adsFrom ?? n) && i < (adsTo ?? n)));
    for (const f of VAFT) {
        // Loaded inside each check: a missing helper must fail its tests, not crash the suite.
        const pick = (cap) => load([extractFunction(f, 'pickCaptureRun')], ['pickCaptureRun'], QUIET).pickCaptureRun(cap);
        check(f + ': a contiguous capture is kept whole', () => {
            const cap = seq(0, 10, 3, 7);
            const r = pick(cap);
            assert.strictEqual(r.kept.length, 10);
            assert.strictEqual(r.dropped, 0);
            assert.strictEqual(r.runs, 1);
        });
        check(f + ': page-load polls 35 minutes before the break are left out', () => {
            const early = seq(0, 5);
            const brk = seq(2089138, 35, 3, 30);
            const r = pick(early.concat(brk));
            assert.strictEqual(r.kept.length, 35);
            assert.strictEqual(r.kept[0], brk[0]);
            assert.strictEqual(r.dropped, 5);
            assert.strictEqual(r.runs, 2);
        });
        check(f + ': the run with the break wins over a later clean run', () => {
            const brk = seq(0, 8, 2, 6);
            const later = seq(600000, 4);
            const r = pick(brk.concat(later));
            assert.strictEqual(r.kept[0], brk[0]);
            assert.strictEqual(r.kept.length, 8);
        });
        check(f + ': two breaks -> the last one; no break (CSAI-armed) -> the last run', () => {
            const a = seq(0, 6, 1, 4), b = seq(900000, 6, 1, 4);
            assert.strictEqual(pick(a.concat(b)).kept[0], b[0]);
            const c = seq(0, 4), d = seq(900000, 3);
            assert.strictEqual(pick(c.concat(d)).kept[0], d[0]);
        });
        check(f + ': exactly 10s is still one run, just over splits; a missing timestamp never splits', () => {
            assert.strictEqual(pick([P(0, 1), P(10000, 1)]).runs, 1);
            assert.strictEqual(pick([P(0, 1), P(10001, 1)]).runs, 2);
            assert.strictEqual(pick([P(0, 1), { rawHasAds: true }, P(999999, 1)]).runs, 1);
            assert.deepStrictEqual(pick([]), { kept: [], dropped: 0, runs: 0 });
        });
        // The builder end to end: sliced out of the IIFE and run against a stub window.
        check(f + ': the fixture describes only the kept run, and says what it left out', () => {
            const src = read(f);
            const i = src.indexOf('    window.tasCaptureFixture = () => {');
            const j = src.indexOf('\n    };\n', i);
            assert.ok(i > 0 && j > i, 'builder found');
            const logs = [];
            const win = { __tasCapture: seq(0, 5).concat(seq(2089138, 12, 2, 9)) };
            new Function('window', 'console', 'postTwitchWorkerMessage', extractFunction(f, 'pickCaptureRun') + '\n' + src.slice(i, j + 6))(win, { log: (m) => logs.push(m) }, () => {});
            const fx = win.tasCaptureFixture();
            assert.strictEqual(fx.polls, 12);
            assert.strictEqual(fx.mediaPolls.length, 12);
            assert.strictEqual(fx.pollsWithAds, 7);
            assert.strictEqual(fx.maxPollGapMs, 2000);
            assert.strictEqual(fx.trigger, 'ssai');
            assert.strictEqual(logs.length, 1);
            assert.ok(logs[0].includes('2 separate runs') && logs[0].includes('leaves out 5'), logs[0]);
            // A contiguous capture logs nothing extra.
            const logs2 = [];
            const win2 = { __tasCapture: seq(0, 6, 1, 4) };
            new Function('window', 'console', 'postTwitchWorkerMessage', extractFunction(f, 'pickCaptureRun') + '\n' + src.slice(i, j + 6))(win2, { log: (m) => logs2.push(m) }, () => {});
            assert.strictEqual(win2.tasCaptureFixture().polls, 6);
            assert.strictEqual(logs2.length, 0);
            // A run that opens on the previous channel's leftover poll names the break's variant.
            const cap3 = seq(0, 6, 2, 4).map((c, k) => Object.assign({}, c, { variantUrl: k === 0 ? 'https://old.example/v.m3u8' : 'https://new.example/v.m3u8' }));
            const win3 = { __tasCapture: cap3 };
            new Function('window', 'console', 'postTwitchWorkerMessage', extractFunction(f, 'pickCaptureRun') + '\n' + src.slice(i, j + 6))(win3, { log: () => {} }, () => {});
            assert.strictEqual(win3.tasCaptureFixture().variantUrl, 'https://new.example/v.m3u8');
            // With no ad-laden poll, the first named variant still comes back.
            const win4 = { __tasCapture: cap3.map((c) => Object.assign({}, c, { rawHasAds: false })) };
            new Function('window', 'console', 'postTwitchWorkerMessage', extractFunction(f, 'pickCaptureRun') + '\n' + src.slice(i, j + 6))(win4, { log: () => {} }, () => {});
            assert.strictEqual(win4.tasCaptureFixture().variantUrl, 'https://old.example/v.m3u8');
        });
        // 68.5.107: a dump frees the poll cap for the next break, and the dumped polls stay until the
        // next one arrives, so dumping twice returns the same fixture.
        check(f + ': a dump resets the worker\'s poll budget and keeps the polls for a repeat dump', () => {
            const src = read(f);
            const i = src.indexOf('    window.tasCaptureFixture = () => {');
            const j = src.indexOf('\n    };\n', i);
            const sent = [];
            const win = { __tasCapture: seq(0, 6, 2, 4) };
            new Function('window', 'console', 'postTwitchWorkerMessage', extractFunction(f, 'pickCaptureRun') + '\n' + src.slice(i, j + 6))(
                win, { log: () => {} }, (k) => sent.push(k));
            const first = JSON.stringify(win.tasCaptureFixture());
            assert.deepStrictEqual(sent, ['ResetCaptureBudget']);
            assert.strictEqual(win.__tasCaptureDumped, true);
            assert.strictEqual(JSON.stringify(win.tasCaptureFixture()), first, 'a repeat dump changed');
            // Nothing captured: no reset is sent.
            const sent2 = [];
            const win2 = { __tasCapture: [] };
            new Function('window', 'console', 'postTwitchWorkerMessage', extractFunction(f, 'pickCaptureRun') + '\n' + src.slice(i, j + 6))(
                win2, { log: () => {} }, (k) => sent2.push(k));
            assert.strictEqual(win2.tasCaptureFixture(), null);
            assert.deepStrictEqual(sent2, []);
        });
        check(f + ': the first poll after a dump starts a new capture', () => {
            const src = read(f);
            const at = src.indexOf("} else if (e.data.key == 'CapturePlaylist') {");
            assert.ok(at > 0, 'CapturePlaylist branch not found');
            const open = src.indexOf('{', at + 2);
            let depth = 0, end = -1;
            for (let k = open; k < src.length; k++) {
                if (src[k] === '{') { depth++; } else if (src[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
            }
            const body = src.slice(open + 1, end);
            const run = (win, value) => new Function('window', 'console', 'e', body)(win, { log: () => {} }, { data: { value } });
            const win = { __tasCapture: [{ n: 1 }, { n: 2 }], __tasCaptureDumped: true };
            run(win, { n: 3 });
            assert.deepStrictEqual(win.__tasCapture, [{ n: 3 }]);
            assert.strictEqual(win.__tasCaptureDumped, false);
            run(win, { n: 4 });
            assert.deepStrictEqual(win.__tasCapture.map((c) => c.n), [3, 4]);
        });
        check(f + ': after a dump, "armed" waits for an ad-laden poll; the first capture announces at once', () => {
            const src = read(f);
            const at = src.indexOf("} else if (e.data.key == 'CapturePlaylist') {");
            const open = src.indexOf('{', at + 2);
            let depth = 0, end = -1;
            for (let k = open; k < src.length; k++) {
                if (src[k] === '{') { depth++; } else if (src[k] === '}') { depth--; if (depth === 0) { end = k; break; } }
            }
            const body = src.slice(open + 1, end);
            const logs = [];
            const run = (win, value) => new Function('window', 'console', 'e', body)(win, { log: (m) => logs.push(m) }, { data: { value } });
            const fresh = {};
            run(fresh, { n: 1, rawHasAds: false });
            assert.strictEqual(logs.length, 1, 'a page\'s first capture announces on its first poll');
            const win = { __tasCapture: [{ n: 1 }], __tasCaptureDumped: true };
            logs.length = 0;
            run(win, { n: 2, rawHasAds: false });
            run(win, { n: 3, rawHasAds: false });
            assert.strictEqual(logs.length, 0, 'trailing polls after a dump do not announce a new break');
            assert.deepStrictEqual(win.__tasCapture.map((c) => c.n), [2, 3], 'but they are still kept');
            run(win, { n: 4, rawHasAds: true });
            assert.strictEqual(logs.length, 1, 'the next ad-laden poll announces it');
            run(win, { n: 5, rawHasAds: true });
            assert.strictEqual(logs.length, 1, 'once');
        });
        check(f + ': the budget reset is handled in the worker\'s own inbox', () => {
            const src = read(f);
            const blobStart = src.indexOf('${declareOptions.toString()}');
            const inbox = src.indexOf("self.addEventListener('message'", blobStart);
            const reset = src.indexOf("e.data.key == 'ResetCaptureBudget'");
            const blobEnd = src.indexOf('`', src.indexOf("} else if (e.data.key == 'ArmCapture') {"));
            assert.ok(blobStart > 0 && inbox > blobStart && reset > inbox && reset < blobEnd, 'ResetCaptureBudget is not in the worker inbox');
            assert.ok(/'ResetCaptureBudget'\) \{\s*CaptureCount = 0;/.test(src), 'the reset does not zero CaptureCount');
        });
    }
    check('capture run selection: byte-identical in all four vaft files', () => {
        const ref = extractFunction(VAFT[0], 'pickCaptureRun');
        for (const f of VAFT) assert.strictEqual(extractFunction(f, 'pickCaptureRun'), ref, f);
    });
}

// ============================================================
// stripAdSegments — the core strip path, against the shipped source
// ============================================================
// test.js also exercises stripAdSegments, but against a 68-line hand-reduced copy of a function
// that is 204 lines in the script — so it cannot see the recovery replay, the MEDIA-SEQUENCE
// rewrite, the LL-HLS part/prefetch handling, the post-ad re-entry guard or the cache prune.
// This builds a real worker scope instead: the shipped declareOptions supplies every binding the
// function reads (signifiers, URL patterns, the regexes, the cache), and the shipped
// createStreamInfo supplies the StreamInfo shape. Nothing here is copied, so nothing can drift.
console.log('--- stripAdSegments (shipped, real worker scope) ---');
// Shared with benchmark.js — see extract.js. Keeping one definition is the point: the old
// benchmark had its own copy and measured a function 65 versions out of date.
// Defaults to the release userscript. It takes the file deliberately: 14 call sites already
// pass VAFT[0] explicitly, and until now the parameter was dropped on the floor, so one
// written as workerScope(VAFT[1]) would have silently measured vaft.user.js instead.
function workerScope(file) { return makeWorkerScope(file || VAFT[0]); }
const LIVE = (n) => '#EXTINF:2.000,live\nlive' + n + '.ts';
const AD = (n) => '#EXTINF:2.000,\nad' + n + '.ts';

check('strip: caches the ad segment URL and counts it, keeps the live one', () => {
    const w = workerScope();
    const si = w.streamInfo();
    const out = w.stripAdSegments('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n' + LIVE(1) + '\n' + AD(1) + '\n', false, si);
    assert.ok(w.cache.has('ad1.ts'), 'ad URL not cached');
    assert.ok(!w.cache.has('live1.ts'), 'live URL cached');
    assert.strictEqual(si.NumStrippedAdSegments, 1);
    assert.strictEqual(si.IsStrippingAdSegments, true);
    // The ad lines stay in the playlist on purpose — the worker's fetch hook serves BLANK_MP4
    // for cached URLs. Removing them here would renumber the playlist under the player.
    assert.ok(out.includes('ad1.ts'), 'ad line was removed from the output');
    assert.ok(out.includes('live1.ts'), 'live line was dropped');
});

check('strip: recovery cache keeps the last 6 live segments with the right start sequence', () => {
    const w = workerScope();
    const si = w.streamInfo();
    const lines = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:100'];
    for (let i = 1; i <= 8; i++) { lines.push(LIVE(i)); }
    w.stripAdSegments(lines.join('\n') + '\n', false, si);
    assert.strictEqual(si.RecoverySegments.length, 6);
    assert.strictEqual(si.RecoverySegments[0].url, 'live3.ts');
    // 8 seen, 6 kept, so the oldest kept segment sits 2 past the playlist's MEDIA-SEQUENCE.
    assert.strictEqual(si.RecoveryStartSeq, 102);
});

check('strip: blanks LL-HLS prefetch and preload hints once stripping', () => {
    const w = workerScope();
    const out = w.stripAdSegments('#EXTM3U\n' + AD(1) + '\n#EXT-X-TWITCH-PREFETCH:https://x/next.ts\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="p.ts"\n', false, w.streamInfo());
    assert.ok(!out.includes('EXT-X-TWITCH-PREFETCH'), 'prefetch hint survived');
    assert.ok(!out.includes('EXT-X-PRELOAD-HINT'), 'preload hint survived');
});

// ADVERIFICATIONS carries the verification vendors and their beacon URLs as base64 JSON,
// out of reach of the -URL rewrite. It is replaced with a valid empty list, not "", because
// the player may decode and parse it. Synthetic values only: never paste a real capture here.
check('strip: ADVERIFICATIONS becomes a valid empty list in either namespace, neighbours kept', () => {
    for (const file of VAFT) {
    const w = workerScope(file);
    const payload = Buffer.from(JSON.stringify({ Verification: [{ vendor: 'v', TrackingEvents: [{ URI: 'https://beacon.example/px?bx=FAKE' }] }] })).toString('base64');
    const dr = (ns) => '#EXT-X-DATERANGE:ID="stitched-ad-1-2",CLASS="twitch-stitched-ad",START-DATE="2026-12-02T00:00:00.000Z",DURATION=15.241,'
        + ns + 'ADVERIFICATIONS="' + payload + '",' + ns + 'COMMERCIAL-ID="c0ffee00",X-TV-TWITCH-AD-CLICK-TRACKING-URL="https://aes.example/x/px"';
    for (const ns of ['X-TV-TWITCH-AD-', 'X-TTV-MAF-AD-']) {
        const out = w.stripAdSegments('#EXTM3U\n' + dr(ns) + '\n' + AD(1) + '\n', false, w.streamInfo());
        const m = out.match(/ADVERIFICATIONS="([^"]*)"/);
        assert.ok(m, file + ' ' + ns + ': attribute removed rather than blanked');
        assert.deepStrictEqual(JSON.parse(Buffer.from(m[1], 'base64').toString()), { Verification: [] }, ns + ': not a valid empty list');
        assert.ok(!out.includes(payload), ns + ': original payload survived');
        assert.ok(out.includes(ns + 'COMMERCIAL-ID="c0ffee00"'), ns + ': neighbour attribute damaged');
        assert.ok(out.includes('CLICK-TRACKING-URL="https://twitch.tv"'), ns + ': click URL rewrite lost');
    }
    }
});

check('strip: a clean playlist strips nothing and resets the counter', () => {
    const w = workerScope();
    const si = w.streamInfo();
    si.NumStrippedAdSegments = 5;
    const text = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n' + LIVE(1) + '\n';
    const out = w.stripAdSegments(text, false, si);
    assert.strictEqual(si.NumStrippedAdSegments, 0);
    assert.strictEqual(si.IsStrippingAdSegments, false);
    assert.strictEqual(out, text);
    assert.strictEqual(w.cache.size, 0);
});

check('strip: a live segment inside an SCTE-35 CUE-OUT range is still an ad', () => {
    const w = workerScope();
    const out = w.stripAdSegments('#EXTM3U\n#EXT-X-CUE-OUT:DURATION=30\n' + LIVE(1) + '\n#EXT-X-CUE-IN\n' + LIVE(2) + '\n', false, w.streamInfo());
    assert.ok(w.cache.has('live1.ts'), 'segment inside CUE-OUT not treated as an ad');
    assert.ok(!w.cache.has('live2.ts'), 'segment after CUE-IN wrongly treated as an ad');
    assert.ok(out.includes('live2.ts'));
});

check('strip: matches an ad by URL pattern even when marked live', () => {
    const w = workerScope();
    const si = w.streamInfo();
    w.stripAdSegments('#EXTM3U\n#EXTINF:2.000,live\nhttps://cdn/adsquared/x.ts\n', false, si);
    assert.ok(w.cache.has('https://cdn/adsquared/x.ts'));
    assert.strictEqual(si.NumStrippedAdSegments, 1);
});

check('strip: rewrites the ad tracking URL attribute', () => {
    const w = workerScope();
    const out = w.stripAdSegments('#EXT-X-DATERANGE:X-TV-TWITCH-AD-CLICK-TRACKING-URL="http://tracker/x"\n' + LIVE(1) + '\n', false, w.streamInfo());
    assert.ok(out.includes('X-TV-TWITCH-AD-CLICK-TRACKING-URL="https://twitch.tv"'), 'tracking URL not rewritten: ' + out);
    assert.ok(!out.includes('http://tracker/x'));
});

check('strip: all segments stripped replays the recovery cache and rewrites MEDIA-SEQUENCE', () => {
    const w = workerScope();
    const si = w.streamInfo();
    // First poll is clean, which fills the recovery cache and RecoveryStartSeq.
    w.stripAdSegments('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n' + LIVE(1) + '\n', false, si);
    assert.strictEqual(si.RecoveryStartSeq, 10);
    // Second poll is all ads: nothing playable, so the cached segment is appended and the
    // playlist's own sequence number is replaced with the cached segment's.
    const out = w.stripAdSegments('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n' + AD(1) + '\n' + AD(2) + '\n', false, si);
    assert.ok(out.includes('#EXT-X-MEDIA-SEQUENCE:10'), 'MEDIA-SEQUENCE not rewritten: ' + out);
    assert.ok(!out.includes('#EXT-X-MEDIA-SEQUENCE:12'));
    assert.ok(out.includes('live1.ts'), 'recovery segment not appended');
    assert.strictEqual(si.ConsecutiveAllStrippedPolls, 1);
    assert.ok(si.FreezeStartedAt > 0);
});

check('strip: a fresh clean snapshot is preferred over the per-segment cache', () => {
    const w = workerScope();
    const si = w.streamInfo();
    const snapshot = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n' + LIVE(9) + '\n';
    si.LastCleanNativeM3U8 = snapshot;
    si.LastCleanNativePlaylistAt = Date.now();
    const out = w.stripAdSegments('#EXTM3U\n' + AD(1) + '\n', false, si);
    assert.strictEqual(out, snapshot, 'snapshot not served verbatim');
});

check('strip: the post-ad re-entry guard skips a snapshot straddling a reload', () => {
    const w = workerScope();
    const si = w.streamInfo();
    w.stripAdSegments('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n' + LIVE(1) + '\n', false, si);
    si.LastCleanNativeM3U8 = '#EXTM3U\n' + LIVE(9) + '\n';
    si.LastCleanNativePlaylistAt = Date.now();
    si.LastPlayerReload = Date.now();// inside the 8s window
    const out = w.stripAdSegments('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n' + AD(1) + '\n', false, si);
    assert.ok(!out.includes('live9.ts'), 'stale snapshot served inside the re-entry window');
    assert.ok(out.includes('live1.ts'), 'did not fall back to the recovery cache');
});

check('strip: a signifier with no strippable segment still counts as stripping', () => {
    const w = workerScope();
    const si = w.streamInfo();
    const out = w.stripAdSegments('#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n' + LIVE(1) + '\n#EXT-X-TWITCH-PREFETCH:https://x/n.ts\n', false, si);
    assert.strictEqual(si.IsStrippingAdSegments, true);
    assert.ok(out.includes('live1.ts'), 'live segment dropped');
    assert.ok(!out.includes('EXT-X-TWITCH-PREFETCH'), 'prefetch kept during a break');
});

check('strip: a known non-ad DATERANGE is not treated as an ad', () => {
    const w = workerScope();
    const si = w.streamInfo();
    const out = w.stripAdSegments('#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-session"\n' + LIVE(1) + '\n', false, si);
    assert.strictEqual(si.IsStrippingAdSegments, false);
    assert.ok(out.includes('live1.ts'));
    assert.strictEqual(w.cache.size, 0);
});

check('strip: stripAllSegments treats even live segments as ads', () => {
    const w = workerScope();
    const si = w.streamInfo();
    w.stripAdSegments('#EXTM3U\n' + LIVE(1) + '\n' + LIVE(2) + '\n', true, si);
    assert.ok(w.cache.has('live1.ts') && w.cache.has('live2.ts'), 'stripAllSegments did not cache live segments');
    assert.strictEqual(si.NumStrippedAdSegments, 2);
});

check('strip: the cache prune drops entries past the 120s TTL', () => {
    const w = workerScope();
    const si = w.streamInfo();
    w.cache.set('stale.ts', Date.now() - 200000);
    w.cache.set('fresh.ts', Date.now());
    w.stripAdSegments('#EXTM3U\n' + LIVE(1) + '\n', false, si);
    assert.ok(!w.cache.has('stale.ts'), 'stale entry survived the prune');
    assert.ok(w.cache.has('fresh.ts'), 'fresh entry was pruned');
    assert.ok(si.LastAdCachePruneAt > 0);
});

check('strip: signifiers come from the shipped declareOptions, not a copy', () => {
    const w = workerScope();
    assert.ok(w.signifiers.includes('EXT-X-CUE-OUT'),
        'worker scope did not pick up the shipped signifier list');
});

// ============================================================
// fetchWithTimeout — v68.5.11 (TTV-AB 23.0.2)
// ============================================================
console.log('--- fetchWithTimeout (shipped) ---');
const asyncChecks = (async () => {
    const logs = [];
    const PRELUDE = 'const console = { log: (m) => logged.push(m) };\nconst logged = [];\nfunction __logs() { return logged; }';
    const { fetchWithTimeout, __logs } =
        load([extractFunction(VAFT[0], 'fetchWithTimeout')], ['fetchWithTimeout', '__logs'], PRELUDE);

    await (async () => {
        const fast = (url, opts) => Promise.resolve({ status: 200, aborted: opts.signal.aborted });
        const r = await fetchWithTimeout(fast, 'https://x/y.m3u8', 8000, 'Fast');
        check('fetchWithTimeout: a prompt response passes through unaborted', () => {
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.aborted, false);
        });
    })();

    await (async () => {
        const hung = (url, opts) => new Promise((_res, rej) => {
            opts.signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        });
        const t0 = Date.now();
        let threw = false;
        try { await fetchWithTimeout(hung, 'https://x/y.m3u8', 40, 'Backup variant fetch (popout)'); } catch { threw = true; }
        const elapsed = Date.now() - t0;
        check('fetchWithTimeout: a hung fetch aborts at the deadline', () => {
            assert.ok(threw, 'did not reject');
            assert.ok(elapsed >= 35 && elapsed < 2000, 'aborted after ' + elapsed + 'ms');
        });
        check('fetchWithTimeout: the timeout is logged with its label', () =>
            assert.ok(__logs().some((m) => m.includes('Backup variant fetch (popout)') && m.includes('timed out')),
                'no labelled timeout log'));
    })();

    await (async () => {
        let called = false;
        let message = '';
        try { await fetchWithTimeout(() => { called = true; }, undefined, 8000, 'Cached encodings probe'); }
        catch (err) { message = err.message; }
        check('fetchWithTimeout: an empty URL rejects without fetching', () => {
            assert.ok(!called, 'fetch was called with no URL');
            assert.match(message, /no URL/);
        });
    })();

    await (async () => {
        const before = __logs().length;
        let err = null;
        try { await fetchWithTimeout(() => Promise.reject(new TypeError('network down')), 'https://x/y.m3u8', 8000, 'Usher backup fetch (site)'); }
        catch (e) { err = e; }
        check('fetchWithTimeout: a real fetch error propagates unchanged', () => {
            assert.ok(err instanceof TypeError);
            assert.strictEqual(err.message, 'network down');
        });
        check('fetchWithTimeout: a non-timeout error logs nothing', () =>
            assert.strictEqual(__logs().length, before));
    })();

    check('fetchWithTimeout: leaves no timer behind', () => {
        const timers = typeof process.getActiveResourcesInfo === 'function'
            ? process.getActiveResourcesInfo().filter((h) => h === 'Timeout').length : 0;
        assert.strictEqual(timers, 0, timers + ' timers still active');
    });

    // processAfter's promise used to be dropped: a throw in playlist processing was an unhandled
    // rejection and the player's request never settled -- v68.5.34's ReferenceError became a hang,
    // a loading screen, then #2000. Every playlist site now serves the untouched response instead.
    // Driven through each file's shipped hookWorkerFetch with its processing stubbed to throw. An
    // unhandled rejection is recorded rather than allowed to kill the suite, since that is exactly
    // what a regression here produces.
    await (async () => {
        const unhandled = [];
        const onUnhandled = (e) => unhandled.push(e);
        process.on('unhandledRejection', onUnhandled);
        const settle = (p) => new Promise((resolve) => {
            const t = setTimeout(() => resolve('HANG'), 500);
            p.then((r) => { clearTimeout(t); resolve(r); }, (e) => { clearTimeout(t); resolve({ rejected: e }); });
        });
        function hooked(file, env) {
            const names = Object.keys(env);
            const body = 'let fetch = __realFetch;\n' + extractFunction(file, 'hookWorkerFetch') + '\nhookWorkerFetch();\nreturn fetch;';
            return new Function(...names, body)(...names.map((n) => env[n]));
        }
        const RAW = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2.000,live\nhttps://x/s.ts\n';
        const env = (logs, over) => Object.assign({
            __realFetch: async () => new Response(RAW), AdSegmentCache: new Map(), CapturePlaylists: false,
            console: { log: (m) => logs.push(String(m)), error() {} },
            processM3U8: async () => { throw new ReferenceError('getDeclaredAdWindow is not defined'); },
            removeClientSideAdSlotMarkers: (t) => t,
            markSourceSwitch: (si, t) => t, StreamInfosByUrl: {},
            M3U8Whitelist: new Set(['https://x/v/a.m3u8']),
            stripAdSegments: () => { throw new ReferenceError('getDeclaredAdWindow is not defined'); },
        }, over || {});
        const failLines = (logs) => logs.filter((l) => l.includes('Playlist processing failed')).length;
        const results = [];
        for (const file of VAFT.concat(VSN, ['strip/strip.user.js'])) {
            const r = { file };
            try {
                let logs = [];
                const out = await settle(hooked(file, env(logs))('https://x/v/a.m3u8'));
                r.throwOutcome = out === 'HANG' ? 'HANG' : out.rejected ? 'REJECTED' : await out.text();
                r.throwLogs = failLines(logs);
                logs = [];
                const ok = await settle(hooked(file, env(logs, {
                    processM3U8: async () => 'PROCESSED', stripAdSegments: () => 'PROCESSED' }))('https://x/v/a.m3u8'));
                r.okOutcome = ok === 'HANG' ? 'HANG' : ok.rejected ? 'REJECTED' : await ok.text();
                r.okLogs = failLines(logs);
                logs = [];
                const fx = hooked(file, env(logs));
                for (let i = 0; i < 31; i++) { await settle(fx('https://x/v/a.m3u8')); }
                r.dedupeLogs = failLines(logs);
                const net = await settle(hooked(file, env([], {
                    __realFetch: async () => { throw new TypeError('Failed to fetch'); } }))('https://x/v/a.m3u8'));
                r.netOutcome = net === 'HANG' ? 'HANG' : net.rejected ? 'REJECTED' : 'RESOLVED';
                // The player aborting its own request errors the body read: that must reject with the
                // abort, as a plain fetch would, and must not be logged as a processing failure.
                logs = [];
                const ac = new AbortController();
                const aborting = hooked(file, env(logs, { __realFetch: async (u, opts) => new Response(new ReadableStream({ start(c) {
                    c.enqueue(new TextEncoder().encode('#EXTM3U\\n'));
                    opts.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
                } })) }))('https://x/v/a.m3u8', { signal: ac.signal });
                setTimeout(() => ac.abort(), 5);
                const ab = await settle(aborting);
                r.abortOutcome = ab === 'HANG' ? 'HANG' : ab.rejected ? 'REJECTED ' + ab.rejected.name : 'RESOLVED';
                r.abortLogs = failLines(logs);
            } catch (err) { r.error = err; }
            results.push(r);
        }
        // strip's blank-MP4 segment site must reject, not fail open: serving the response it was
        // replacing would be the ad segment itself.
        const segUrl = 'https://x/ad.ts';
        const seg = await settle(hooked('strip/strip.user.js', env([], {
            AdSegmentCache: new Map([[segUrl, 1]]),
            __realFetch: async (u) => { if (String(u).startsWith('data:')) { throw new TypeError('data: blocked'); } return new Response('AD MEDIA'); } }))(segUrl));
        process.removeListener('unhandledRejection', onUnhandled);

        for (const r of results) {
            check(r.file + ': a playlist that fails processing is served unmodified, not hung', () => {
                assert.ok(!r.error, 'harness error: ' + (r.error && r.error.message));
                assert.strictEqual(r.throwOutcome, RAW, 'expected the untouched playlist, got ' + String(r.throwOutcome).slice(0, 40));
                assert.strictEqual(r.throwLogs, 1, 'the failure must be logged once');
            });
            check(r.file + ': a playlist that processes normally is unaffected', () => {
                assert.strictEqual(r.okOutcome, 'PROCESSED');
                assert.strictEqual(r.okLogs, 0);
            });
            check(r.file + ': a recurring failure is counter-deduped (first, then every 30th)', () => {
                assert.strictEqual(r.dedupeLogs, 2, 'expected 2 lines for 31 failures, got ' + r.dedupeLogs);
            });
            check(r.file + ': a player abort rejects with the abort and is not logged as a failure', () => {
                assert.strictEqual(r.abortOutcome, 'REJECTED AbortError');
                assert.strictEqual(r.abortLogs, 0, 'an abort was reported as a processing failure');
            });
            check(r.file + ': a network failure still rejects the request', () => {
                assert.strictEqual(r.netOutcome, 'REJECTED');
            });
        }
        check('strip: a failed blank-segment substitution rejects rather than serving the ad', () => {
            assert.ok(seg !== 'HANG' && seg.rejected, 'expected a rejection, got ' + (seg === 'HANG' ? 'HANG' : 'a response'));
        });
        check('playlist processing: no unhandled rejection escaped any fetch hook', () => {
            assert.deepStrictEqual(unhandled.map((e) => String(e && e.message || e)), []);
        });
    })();
    await braveFixRetryHeaders();
    await braveFixRetryFailure();
    await vsnCachedBackupAfterFullSearch();
    await vsnMasterFailurePassthrough();
    await vsnBackupSearchEndToEnd();
    await heldSessionRecheck();
    backupAdLengthNote();
    return logs;
})();

// video-swap-new's whole backup search, end to end, on the shipped code. Every step after the token
// request -- usher fetch, variant choice, the master merge, caching, the reload message -- was dead
// from 2026-05-14 until 1.105, so it is run here rather than trusted: the network is the only stub.
// The primary master is the committed warn fixture's real 5-variant master (a headless scan, not a
// user capture); each backup type serves the same ladder under its own host, so the test can tell
// whose playlist came back.
async function vsnBackupSearchEndToEnd() {
    const master = require('./fixtures/midroll-warn-2026-12-03.json').master;
    const backupMaster = (type) => master.replace(/https:\/\/[^/]+\/v1\/playlist\/R/g, 'https://' + type + '.backup.example/v1/playlist/B');
    const variant = (type, ads) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n'
        + (ads ? '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:00:00.000Z",DURATION=30.0\n#EXTINF:2.000,DCM|1\n' : '#EXTINF:2.000,live\n')
        + 'seg-' + type + '.ts\n';
    const build = (file, adTypes, opts) => {
        const decl = extractFunction(file, 'declareOptions');
        const keys = Object.keys(new Function(decl + '\nconst o = {}; declareOptions(o); return o;')());
        const names = ['declareOptions', 'hasAdTags', 'getMatchedAdSignifiers', 'parseAttributes', 'getStreamUrlForResolution',
                       'absolutizePlaylistUris', 'setStreamInfoUrls', 'fetchWithTimeout', 'createStreamInfo', 'onFoundAd'];
        const ev = { tokens: [], fetched: [], posted: [], logs: [] };
        const realFetch = async (url) => {
            ev.fetched.push(String(url));
            const u = new URL(url);
            if (u.hostname === 'usher.ttvnw.net') {
                const type = u.searchParams.get('token').replace('tok-', '');
                return new Response(backupMaster(type), { status: 200 });
            }
            const m = /^([a-z_]+)\.backup\.example$/.exec(u.hostname);
            if (m) { return new Response(variant(m[1], adTypes.includes(m[1])), { status: 200 }); }
            return new Response('nope', { status: 404 });
        };
        const getAccessToken = async (channel, playerType) => {
            ev.tokens.push(playerType);
            return { status: 200, json: async () => ({ data: { streamPlaybackAccessToken: { value: 'tok-' + playerType, signature: 'sig' } } }) };
        };
        // Declared here only when declareOptions does not already supply them.
        const extra = { StreamInfosByUrl: 'Object.create(null)', StreamInfos: 'Object.create(null)', V2API: 'false', ClientIntegrityHeader: 'null' };
        const body = 'const console = { log: (m) => ev.logs.push(String(m)), error: (e) => ev.logs.push("ERROR " + (e && e.message || e)) };\n'
            + Object.entries(extra).filter(([k]) => !keys.includes(k)).map(([k, v]) => 'let ' + k + ' = ' + v + ';').join('\n') + '\n'
            + 'const updateAdblockBannerForStream = () => {};\n'
            + names.map((n) => extractFunction(file, n)).join('\n')
            + '\nconst __o = {}; declareOptions(__o);\n'
            + keys.map((k) => 'let ' + k + ' = __o.' + k + ';').join('\n')
            + '\nif (opts.disabled) { DisableBackupSearch = true; }'
            + '\nreturn { onFoundAd, createStreamInfo, setStreamInfoUrls, StreamInfosByUrl };';
        const sc = new Function('ev', 'opts', 'getAccessToken', 'postMessage', body)(ev, opts || {}, getAccessToken, (m) => ev.posted.push(m));
        const si = sc.createStreamInfo('warn', '?allow_source=true');
        si.Encodings = master;
        sc.setStreamInfoUrls(si, master);
        const primary720 = master.split('\n').find((l, i, a) => i > 0 && a[i - 1].includes('RESOLUTION=1280x720')).trim();
        return { sc, si, ev, realFetch, primary720, res: si.Urls.get(primary720) };
    };
    const AD = '#EXTM3U\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:00:00.000Z",DURATION=30.0\n#EXTINF:2.000,DCM|1\nad.ts\n';
    for (const file of VSN) {
        // Everything that can throw, the scope build included, stays inside the try: a throw out here
        // would end the suite without its totals instead of failing these checks.
        const go = async (adTypes, opts, polls) => {
            let t = { ev: { tokens: [], fetched: [], posted: [], logs: [] }, si: {}, sc: { StreamInfosByUrl: {} } };
            const outs = [];
            let err = null;
            try {
                t = build(file, adTypes, opts);
                for (let i = 0; i < (polls || 1); i++) {
                    outs.push(await t.sc.onFoundAd(t.si, AD, true, t.realFetch, t.primary720, t.res));
                }
            } catch (e) { err = e; }
            return Object.assign(t, { outs, err });
        };
        const A = await go([], null, 2);
        check(file + ': end to end, a clean first backup is found and served at the same resolution', () => {
            assert.ok(!A.err, A.err && A.err.message);
            assert.ok(A.res && A.res.Resolution === '1280x720', 'the primary 720p variant was not registered');
            assert.deepStrictEqual(A.ev.tokens, ['popout'], 'tokens requested: ' + A.ev.tokens.join(','));
            // A segment line with that exact origin, path and file name, not the text anywhere in the playlist.
            const segments = A.outs[0].split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
            assert.ok(segments.some((line) => {
                const u = new URL(line);
                return u.origin === 'https://popout.backup.example' && u.pathname.startsWith('/v1/playlist/') && u.pathname.split('/').at(-1) === 'seg-popout.ts';
            }), 'served ' + JSON.stringify(A.outs[0].slice(0, 120)));
            assert.ok(!A.outs[0].includes('twitch-stitched-ad'), 'served an ad-laden playlist');
            assert.ok(A.ev.fetched.some((u) => u.startsWith('https://usher.ttvnw.net/api/channel/hls/warn.m3u8?') && u.includes('token=tok-popout') && u.includes('sig=sig')),
                'usher request malformed: ' + A.ev.fetched[0]);
            assert.ok(!A.ev.logs.some((l) => l.startsWith('ERROR')), A.ev.logs.join(' | '));
        });
        check(file + ': end to end, the merged master carries only backup variants and registers them', () => {
            const be = A.si.BackupEncodings || '';
            const urls = be.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.trim());
            assert.strictEqual(urls.length, 5, 'variants in merged master: ' + urls.length);
            assert.ok(urls.every((u) => u.startsWith('https://popout.backup.example/')), 'a primary variant survived the merge: ' + urls.join(' '));
            assert.strictEqual(be.split('\n').filter((l) => l.startsWith('#EXT-X-STREAM-INF')).length, 5);
            assert.ok(urls.every((u) => A.sc.StreamInfosByUrl[be.split('\n').find((l) => l.trim() === u).trimEnd()] === A.si), 'merged variants not registered');
            assert.strictEqual(A.si.BackupEncodingsStatus.get('popout'), 1);
            assert.ok(A.si.BackupEncodingsUrl && A.si.BackupEncodingsUrl.includes('token=tok-popout'));
        });
        check(file + ': end to end, the next poll is served from the cached backup without a new search', () => {
            assert.deepStrictEqual(A.ev.tokens, ['popout'], 'searched again: ' + A.ev.tokens.join(','));
            assert.ok(A.outs[1].includes('seg-popout.ts'), 'second poll served ' + JSON.stringify(A.outs[1].slice(0, 80)));
            assert.strictEqual(A.ev.posted.filter((m) => m && (m.key === 'UboReloadPlayer' || m.key === 'UboPauseResumePlayer')).length, 1,
                'expected one player reload/pause message for the search');
        });
        const B = await go(['popout']);
        check(file + ': end to end, an ad-laden backup type is skipped for a clean one', () => {
            assert.ok(!B.err, B.err && B.err.message);
            assert.deepStrictEqual(B.ev.tokens, ['popout', 'mobile_web']);
            assert.ok(B.outs[0].includes('seg-mobile_web.ts') && !B.outs[0].includes('twitch-stitched-ad'));
            assert.strictEqual(B.si.BackupEncodingsStatus.get('popout'), 0);
            assert.strictEqual(B.si.BackupEncodingsStatus.get('mobile_web'), 1);
        });
        const C = await go(['popout', 'mobile_web', 'embed']);
        check(file + ': end to end, with every type ad-laden the last is taken as a last resort, without error', () => {
            assert.ok(!C.err, C.err && C.err.message);
            assert.deepStrictEqual(C.ev.tokens, ['popout', 'mobile_web', 'embed']);
            assert.ok(C.outs[0].includes('seg-embed.ts'), 'served ' + JSON.stringify(C.outs[0].slice(0, 80)));
            assert.ok(!C.ev.logs.some((l) => l.startsWith('ERROR')), C.ev.logs.join(' | '));
        });
        const D = await go([], { disabled: true });
        check(file + ': twitchAdSolutions_disableBackupSearch skips the search, the reload and every request', () => {
            assert.ok(!D.err, D.err && D.err.message);
            assert.strictEqual(D.outs[0], AD, 'the playlist must come back untouched');
            assert.deepStrictEqual(D.ev.tokens, []);
            assert.deepStrictEqual(D.ev.fetched, []);
            assert.deepStrictEqual(D.ev.posted, []);
        });
    }
}

// video-swap-new reuses a stream entry whose cached variant still answers, and then fetched the
// master only for its server time, serving the cached master as a 200 whatever Twitch said. So a
// refusal (offline, subscriber-only, region) never reached the player, which played on from the
// cached variants. Since 1.113 a non-200 master on that path is passed through. Drives each file's
// shipped hookWorkerFetch master branch with only the network stubbed. Found via
// xBandaku/TwitchAdSolutions 8c337d1, which restructures the whole branch; only the passthrough is ported.
async function vsnMasterFailurePassthrough() {
    const master = require('./fixtures/midroll-warn-2026-12-03.json').master;
    const masterUrl = 'https://usher.ttvnw.net/api/channel/hls/warn.m3u8?allow_source=true';
    for (const file of VSN) {
        const run = async (masterStatus) => {
            const out = { fetched: [], logs: [] };
            try {
                const decl = extractFunction(file, 'declareOptions');
                const keys = Object.keys(new Function(decl + '\nconst o = {}; declareOptions(o); return o;')());
                const names = ['declareOptions', 'parseAttributes', 'getStreamUrlForResolution', 'setStreamInfoUrls', 'createStreamInfo',
                               'fetchWithTimeout', 'getServerTimeFromM3u8', 'replaceServerTimeInM3u8', 'absolutizePlaylistUris', 'hookWorkerFetch'];
                const realFetch = async (url) => {
                    const u = String(url && url.url || url);
                    out.fetched.push(u);
                    if (u.startsWith('https://usher.ttvnw.net/')) {
                        return masterStatus === 200 ? new Response(master, { status: 200 }) : new Response('refused', { status: masterStatus });
                    }
                    return new Response('#EXTM3U\n#EXTINF:2.000,live\nseg.ts\n', { status: 200 });
                };
                const extra = { StreamInfosByUrl: 'Object.create(null)', StreamInfos: 'Object.create(null)', V2API: 'false', ClientIntegrityHeader: 'null' };
                const body = 'const console = { log: (m) => out.logs.push(String(m)), error: (e) => out.logs.push("ERROR " + (e && e.message || e)) };\n'
                    + Object.entries(extra).filter(([k]) => !keys.includes(k)).map(([k, v]) => 'let ' + k + ' = ' + v + ';').join('\n') + '\n'
                    + 'let fetch = __realFetch;\n'
                    + names.map((n) => extractFunction(file, n)).join('\n')
                    + '\nconst __o = {}; declareOptions(__o);\n'
                    + keys.map((k) => 'let ' + k + ' = __o.' + k + ';').join('\n')
                    + '\nconst si = createStreamInfo("warn", "?allow_source=true"); si.Encodings = __master; setStreamInfoUrls(si, __master); StreamInfos["warn"] = si;'
                    + '\nhookWorkerFetch();\nreturn fetch;';
                const hooked = new Function('out', '__realFetch', '__master', body)(out, realFetch, master);
                const res = await Promise.race([hooked(masterUrl), new Promise((r) => setTimeout(() => r('HANG'), 2000))]);
                out.status = res === 'HANG' ? 'HANG' : res.status;
                out.text = res === 'HANG' ? '' : await res.text();
            } catch (e) { out.err = e; }
            return out;
        };
        const refused = await run(403);
        check(file + ': a master Twitch refuses is passed through even when the cached stream entry is alive', () => {
            assert.ok(!refused.err, refused.err && refused.err.stack);
            assert.ok(refused.fetched.some((u) => !u.startsWith('https://usher.ttvnw.net/')), 'the cached variant probe did not run: ' + refused.fetched.join(' '));
            assert.strictEqual(refused.status, 403, 'served ' + refused.status + ': ' + refused.text.slice(0, 60));
            assert.strictEqual(refused.text, 'refused');
        });
        const ok = await run(200);
        check(file + ': a master Twitch serves still gets the cached master, as before', () => {
            assert.ok(!ok.err, ok.err && ok.err.stack);
            assert.strictEqual(ok.status, 200);
            assert.ok(ok.text.includes('#EXT-X-STREAM-INF') && ok.text.includes('RESOLUTION=1280x720'), ok.text.slice(0, 80));
            assert.ok(!ok.logs.some((l) => l.startsWith('ERROR')), ok.logs.join(' | '));
        });
    }
}

// video-swap-new's backup search stops at the first clean type, so when that is the LAST one tried
// every type has a status. The "all tried" exit ran before the cached-backup shortcut and served the
// ad playlist for the rest of the break. Unreachable while every token request threw (see
// vsnBackupToken), and the first thing a working search would hit. Runs the shipped onFoundAd.
async function vsnCachedBackupAfterFullSearch() {
    // The other half of the token request: the main thread fetches it and posts the answer back.
    // Dormant for the same six months, so it is run here too rather than assumed.
    for (const file of VSN) {
        let r = null, err = null;
        try {
            const handle = new Function('window', extractFunction(file, 'handleWorkerFetchRequest') + '\nreturn handleWorkerFetchRequest;')({
                realFetch: async (u) => ({ status: 200, statusText: 'OK', ok: true, url: u, headers: new Map([['content-type', 'application/json']]),
                                           text: async () => '{"data":{"streamPlaybackAccessToken":{"value":"v","signature":"s"}}}' }) });
            r = await handle({ id: 'r1', url: 'https://gql.twitch.tv/gql', options: { method: 'POST', body: '{}', headers: {} } });
        } catch (e) { err = e; }
        check(file + ': the main thread relays a backup token request and returns the answer', () => {
            assert.ok(!err, err && err.message);
            assert.strictEqual(r.id, 'r1');
            assert.strictEqual(r.status, 200);
            assert.ok(!r.error, r.error);
            assert.ok(r.body.includes('streamPlaybackAccessToken'));
        });
    }
    for (const file of VSN) {
        let out = null, fetched = [], err = null;
        try {
            const onFoundAd = new Function('OPT_BACKUP_PLAYER_TYPES', 'PinBackupPlayerType', 'getStreamUrlForResolution',
                'fetchWithTimeout', 'absolutizePlaylistUris', 'getAccessToken', 'console',
                extractFunction(file, 'onFoundAd') + '\nreturn onFoundAd;')(
                ['popout', 'mobile_web', 'embed'], false, () => 'https://backup.example/variant.m3u8',
                async (fetchFn, url) => { fetched.push(url); return { status: 200, text: async () => '#EXTM3U\nBACKUP' }; },
                (t) => t, () => { throw new Error('searched again'); }, { log() {}, error() {} });
            const si = { BackupEncodingsStatus: new Map([['popout', 0], ['mobile_web', 0], ['embed', 1]]),
                         BackupEncodings: '#EXTM3U\nhttps://backup.example/variant.m3u8', ChannelName: 'c' };
            out = await onFoundAd(si, '#EXTM3U\nAD PLAYLIST', false, null, 'https://primary.example/variant.m3u8', {});
        } catch (e) { err = e; }
        check(file + ': with every type tried, the cached backup is served, not the ad playlist', () => {
            assert.ok(!err, err && err.message);
            assert.strictEqual(out, '#EXTM3U\nBACKUP', 'served ' + JSON.stringify(out));
            assert.deepStrictEqual(fetched, ['https://backup.example/variant.m3u8']);
        });
    }
}

// ============================================================
// Synced-pair parity: the shipped copies must be byte-identical
// ============================================================
// ---------------------------------------------------------------------------
// Tab-focus resume handler (#245): paused VODs resuming themselves with FFZ on.
//
// The handler is nested inside onContentLoaded, so extractFunction() cannot slice it. Instead
// the real text is cut from the shipped file between two fixed anchors and evaluated with a fake
// document whose `hidden` getter can be made to lie exactly as an extension makes it lie — by
// shadowing it as an own property of the instance.
function tabFocusResume(file) {
    const src = read(file);
    const START = '        let sawHidden = false;';
    const END = "        document.addEventListener('visibilitychange', visibilityChange);";
    const a = src.indexOf(START);
    const b = src.indexOf(END, a);
    assert.ok(a > 0 && b > a, 'anchors found in ' + file);
    // The shipped reader itself, not a stand-in: isDocumentHidden() moved to module scope in
    // v68.5.26, so it is extracted and evaluated alongside the handler.
    const body = extractFunction(file, 'isDocumentHidden') + '\n' + src.slice(a, b);

    // A fake document: native `hidden` getter on the prototype, like a browser.
    function makeDoc(realHidden) {
        function FakeDocument() {}
        Object.defineProperty(FakeDocument.prototype, 'hidden',
            { get() { return realHidden.value; }, configurable: true });
        const doc = new FakeDocument();
        doc.addEventListener = () => {};
        return { doc, FakeDocument };
    }

    function build(opts) {
        const realHidden = { value: false };
        const { doc, FakeDocument } = makeDoc(realHidden);
        if (opts.lie) {
            // What FFZ does, and what broke this: shadow the getter on the instance so
            // document.hidden always reads false.
            Object.defineProperty(doc, 'hidden', { get() { return false; }, configurable: true });
        }
        // played.length > 0 unless the scenario says otherwise: a real element always has a
        // `played` TimeRanges, and anything that has rendered a frame has a non-empty one.
        const player = { paused: false, ended: false, muted: false, plays: 0,
                         played: { length: opts.neverPlayed ? 0 : 1 },
                         play() { this.plays++; return { catch: () => {} }; } };
        const adVideo = { paused: true, ended: false, muted: false, plays: 0,
                          play() { this.plays++; return { catch: () => {} }; } };
        // video-swap-new has no getPlayerVideoElement() and still resolves by DOM order.
        doc.getElementsByTagName = () => [player];
        const state = { hasStreamStarted: false, userPauseIntent: false };
        const fn = new Function('document', 'Document', 'getPlayerVideoElement',
                                'playerBufferState', 'playPlayer', 'backgroundResumeState',
                                'clearBackgroundResumeTimers', 'setTimeout', 'clearTimeout',
                                'console',
            body + '\n return visibilityChange;');
        const visibilityChange = fn(doc, FakeDocument,
            () => (opts.adFirst ? player : player), state,
            (v) => { v.play(); }, { chains: 0, loggedGiveUp: false }, () => {},
            () => 0, () => {}, { log: () => {} });
        return { visibilityChange, realHidden, player, adVideo, state,
                 goHidden() { realHidden.value = true; visibilityChange(); },
                 goVisible() { realHidden.value = false; visibilityChange(); } };
    }

    // 1. The case the handler exists for: playing, tab leaves, Twitch pauses it, tab returns.
    check(file + ': resumes a Twitch-paused video on tab focus', () => {
        const t = build({});
        t.goHidden();
        t.player.paused = true;          // Twitch paused it while hidden
        t.goVisible();
        assert.strictEqual(t.player.plays, 1);
    });

    // 2. #245 proper: the user paused it, so returning to the tab must leave it paused.
    check(file + ': leaves a user-paused video paused across a tab switch', () => {
        const t = build({});
        t.player.paused = true;          // user paused while visible
        t.goHidden();
        t.goVisible();
        assert.strictEqual(t.player.plays, 0);
    });

    // 3. #245 with the lying getter — the actual report. Every visibilitychange used to fall
    //    through to the resume branch with wasVideoPlaying stuck at its initial true.
    check(file + ': a shadowed document.hidden cannot resume a user-paused video', () => {
        const t = build({ lie: true });
        t.player.paused = true;
        t.goHidden();
        t.goVisible();
        t.goHidden();
        t.goVisible();
        assert.strictEqual(t.player.plays, 0);
    });

    // 4. The lie must not cost us the feature. sawHidden alone would block the harm in test 3
    //    by never being set — but it would equally block this legitimate resume, since the hidden
    //    branch is where it is set. Only reading the real visibility keeps both halves working,
    //    so this is the assertion that fails if nativeHidden() is swapped back to document.hidden.
    check(file + ': still resumes a Twitch-paused video when document.hidden lies', () => {
        const t = build({ lie: true });
        t.goHidden();
        t.player.paused = true;          // Twitch paused it while genuinely hidden
        t.goVisible();
        assert.strictEqual(t.player.plays, 1);
    });

    // 5. Tab opened in the background: no hidden transition was ever observed, so there is no
    //    evidence the video was ever playing. sawHidden keeps it paused.
    check(file + ': never resumes without having seen the tab go hidden', () => {
        const t = build({});
        t.player.paused = true;
        t.goVisible();
        assert.strictEqual(t.player.plays, 0);
    });

    // 6. A FRESH element must not be resumed. v68.5.25 treated a confirmed-empty `played` range
    //    as proof the user could not have paused it — but setSrc({isNewMediaPlayerInstance:true})
    //    replaces the <video> on every hard reload, and FFZ's audio compressor replaces it on
    //    every player.load(), so an empty played range is routine mid-session. That escape hatch
    //    resumed user-paused videos after any reload, which is #245 from our own code.
    check(file + ': does not resume a freshly created element the user had paused', () => {
        const t = build({ neverPlayed: true });
        t.player.paused = true;
        t.goVisible();
        assert.strictEqual(t.player.plays, 0);
    });

    // 7. Nor with a hidden transition in between, which is the hard-reload-while-paused sequence.
    check(file + ': does not resume a fresh element across a tab switch', () => {
        const t = build({ neverPlayed: true });
        t.player.paused = true;
        t.goHidden();
        t.goVisible();
        assert.strictEqual(t.player.plays, 0);
    });

    return body;
}

// Post-reload resume (FFZ compressor mitigation, v68.5.28). This lives deep inside
// doTwitchPlayerTask, which extractFunction cannot slice, so these are source-shape assertions
// and are stated as such — they pin the guard and the ordering, not the runtime behaviour.
function postReloadResume() {
    check('vaft: the post-reload block resumes a paused element, guarded by userPauseIntent', () => {
        for (const f of VAFT) {
            const src = read(f);
            const i = src.indexOf('const postReloadVideo = getPlayerVideoElement();');
            assert.ok(i > 0, f + ' resolves the post-reload element');
            const j = src.indexOf('}, 3000);', i);
            assert.ok(j > i, f + ' post-reload block found');
            const block = src.slice(i, j);
            // Release logs the rejection inline; the testing pair routes through playPlayer(),
            // which logs it too. Either is fine — a silent catch is not.
            assert.ok(block.includes("postReloadVideo.play()?.then?.(() => console.log('[AD DEBUG] Post-reload resume play() resolved")
                   || block.includes('playPlayer(postReloadVideo,'),
                f + ' resumes a paused element after reload');
            assert.ok(block.includes("(err) => console.log('[AD DEBUG] Post-reload resume play() rejected: '")
                   || block.includes('playPlayer(postReloadVideo,'),
                f + ' logs the post-reload play() rejection');
            assert.ok(!block.includes('postReloadVideo.play()?.catch?.(() => {})'),
                f + ' does not swallow the post-reload play() rejection — whether the browser '
                  + 'refused it is the whole diagnostic for a "still paused" report');
            // The guard matters more than the resume: without it this would fight a pause the
            // user made during the 3s window.
            const cond = block.split('\n').find((l) => l.includes('&& !playerBufferState.userPauseIntent)'));
            assert.ok(cond, f + ' guards the post-reload resume on userPauseIntent');
            // Ordering: resume before the drift correction, so drift acts on a playing element.
            assert.ok(block.indexOf('Post-reload resume — element landed paused') < block.indexOf('startDriftCorrection('),
                f + ' resumes before correcting drift');
            // It must re-resolve from the DOM, not reuse a reference captured before the reload —
            // that is the whole point when something replaced the element underneath us.
            assert.ok(!/if \(v && v\.paused/.test(block),
                f + ' does not resume a pre-reload element reference');
        }
    });
}

// ---------------------------------------------------------------------------
// Window fetch hook (v68.5.29). The GQL match used to be url.includes('gql') with plain-object
// header indexing, which (1) threw a TypeError out of our hook when init was absent, killing the
// caller's request, (2) read nothing when headers were a Headers instance, (3) matched any URL
// containing those three letters and captured its credentials, and (4) skipped Request/URL
// arguments entirely. The hook is an assignment inside an IIFE, so the real text is sliced
// between fixed anchors and evaluated with stubs — node provides Headers/Request/URL.
// The CSAI host regex is declared at module scope in each script, so a prelude that evaluates
// anything calling csaiAdRequestUrl has to carry the declaration across verbatim.
// Every CsaiAdHost* declaration, so a prelude cannot go short when one is added -- seeding only
// the first left 62 assertions failing on `CsaiAdHostHint is not defined`. Returns '' for a script
// with no CSAI detection at all: video-swap-new's testing uBlock variant has none (it declares
// loggedCsaiTypes and never uses it), and demanding a declaration there failed 15 assertions on a
// file the fix does not touch. Deliberately does NOT throw on a surprising count -- that would be
// outside check() and would kill the suite; csaiHostMatching asserts the count instead.
function csaiHostDecls(file) {
    return read(file).split('\n').filter((l) => /const CsaiAdHost\w* =/.test(l)).join('\n');
}

// The testing pair's other-ad-server log helpers, sliced as shipped (declarations and both functions).
function otherAdServerDecls(file) {
    const src = read(file);
    const a = src.indexOf('    const OtherAdServerHint = ');
    const b = src.indexOf('    // Replays (VODs) never reach the m3u8 path:', a);
    assert.ok(a > 0 && b > a, file + ': other-ad-server helpers found');
    return src.slice(a, b);
}

function fetchHook(file) {
    const src = read(file);
    // Start at the pre-filter regex, not the assignment, so the slice carries the real
    // gqlHostHint rather than a stand-in declared by this test.
    const START = '        const gqlHostHint =';
    const END = "        }, 'fetch');";
    const a = src.indexOf(START);
    const b = src.indexOf(END, a);
    assert.ok(a > 0 && b > a, file + ': fetch hook anchors found');
    const body = src.slice(a, b + END.length);

    function build() {
        const sent = [];
        const csai = [];
        const fn = new Function('maskAsNative', 'postTwitchWorkerMessage', 'countCsaiRequest',
                                'shouldBlockVodAdRequest', 'realFetch', 'location', 'console', 'window',
            // Both naming conventions: vaft uses GQLDeviceID / ForceAccessTokenPlayerType,
            // video-swap-new uses gql_device_id / OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE. Declaring
            // the superset keeps one test body working against both families.
            'let GQLDeviceID = null, gql_device_id = null, AuthorizationHeader = null,'
            + ' ClientVersion = null, ClientSession = null, ClientIntegrityHeader = null;\n'
            + "const ForceAccessTokenPlayerType = 'popout';\n"
            + "const OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE = 'popout';\n"
            + 'let hasLoggedHeaders = false;\n'
            // video-swap-new logs CSAI inline through a once-per-type latch instead of
            // countCsaiRequest(); vaft has no such variable, and declaring it is harmless.
            + 'const loggedCsaiTypes = new Set();\n'
            // The hook calls csaiAdRequestUrl (v68.5.46), so the SHIPPED helper and its host
            // regex come across rather than a stub -- otherwise this harness would assert the
            // CSAI path against a matcher that is not the one users run.
            + (body.includes('csaiAdRequestUrl(')
                ? csaiHostDecls(file) + '\n' + extractFunction(file, 'csaiAdRequestUrl') + '\n'
                  + 'const document = { location: { href: "https://www.twitch.tv/x" } };\n'
                : '')
            // The other-ad-server log (testing 715.0.85) comes across as shipped, like the CSAI helper.
            + (body.includes('describeOtherAdServerRequest(') ? otherAdServerDecls(file) + '\nconst playerBufferState = { inAdBreak: false };\n' : '')
            + body + '\nreturn window.fetch;');
        const win = {};
        const hook = fn((f) => f, (k, v) => sent.push([k, v]), (t, tr) => csai.push([t, tr]),
                        () => false, () => Promise.resolve('real'),
                        { href: 'https://www.twitch.tv/x' }, { log: () => {} }, win);
        return { hook, sent, csai, got: (k) => (sent.find((e) => e[0] === k) || [])[1] };
    }

    const GQL = 'https://gql.twitch.tv/gql';
    // video-swap-new posts UboUpdateDeviceId where vaft posts UpdateDeviceId.
    const DEV_KEY = body.includes("'UboUpdateDeviceId'") ? 'UboUpdateDeviceId' : 'UpdateDeviceId';
    // vaft routes CSAI through countCsaiRequest(); video-swap-new logs it inline via a
    // once-per-type latch, so only vaft can assert the counter's arguments. Both can assert the
    // thing that actually matters here: a URL object reaches the CSAI path without throwing.
    const hasCsaiCounter = body.includes('countCsaiRequest(');
    const hasCsai = body.includes('edge.ads.twitch.tv');

    // The other-ad-server log (testing 715.0.85) only observes: the caller gets the real fetch's own promise.
    if (body.includes('describeOtherAdServerRequest(')) {
        check(file + ': an other-ad-server request still returns the real fetch result', () => {
            const t = build();
            const r = t.hook('https://c.amazon-adsystem.com/e/dtb/bid?x=1', {});
            assert.ok(r && typeof r.then === 'function', 'a promise');
            const p2 = t.hook('https://ads.twitch.tv/other', {});
            assert.ok(p2 instanceof Promise);
        });
    }

    // 1. The ordinary case, headers as a plain object, must keep working.
    check(file + ': captures GQL headers from a plain object', () => {
        const t = build();
        t.hook(GQL, { headers: { 'X-Device-Id': 'dev1', 'Authorization': 'OAuth tok' } });
        assert.strictEqual(t.got(DEV_KEY), 'dev1');
        assert.strictEqual(t.got('UpdateAuthorizationHeader'), 'OAuth tok');
    });

    // A body that names PlaybackAccessToken but is not JSON threw out of the hook and failed
    // Twitch's own request (xBandaku/TwitchAdSolutions 949850b, f53a643). It must go out unchanged.
    check(file + ': a PlaybackAccessToken body that is not JSON still reaches the real fetch, unchanged', () => {
        const t = build();
        for (const bad of ['PlaybackAccessToken', '{"operationName":"PlaybackAccessToken",', '[PlaybackAccessToken}']) {
            const init = { body: bad };
            let out;
            assert.doesNotThrow(() => { out = t.hook(GQL, init); }, 'threw on ' + JSON.stringify(bad));
            assert.ok(out instanceof Promise, 'did not reach the real fetch for ' + JSON.stringify(bad));
            assert.strictEqual(init.body, bad, 'a body it could not parse was altered');
        }
    });
    check(file + ': a well-formed PlaybackAccessToken body is still rewritten', () => {
        const t = build();
        const init = { body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'site' } }) };
        t.hook(GQL, init);
        assert.strictEqual(JSON.parse(init.body).variables.playerType, 'popout');
    });

    // 2. Finding (2): a Headers instance read as a plain object yields undefined, so we would
    //    capture nothing and every backup token fetch would fail.
    check(file + ': captures GQL headers from a Headers instance', () => {
        const t = build();
        t.hook(GQL, { headers: new Headers({ 'X-Device-Id': 'dev2', 'Authorization': 'OAuth t2' }) });
        assert.strictEqual(t.got(DEV_KEY), 'dev2');
        assert.strictEqual(t.got('UpdateAuthorizationHeader'), 'OAuth t2');
    });

    // 3. Finding (1): no init at all. This threw out of our hook and killed the caller's request.
    check(file + ': does not throw when init is absent', () => {
        const t = build();
        // Must not throw out of the hook: that would kill the caller's own request.
        t.hook(GQL);
        assert.strictEqual(t.got(DEV_KEY), undefined);
    });

    // 4. Finding (3): a third-party URL merely containing "gql" must not have its credentials
    //    captured — that poisons what the worker sends to Twitch.
    check(file + ': ignores a non-Twitch URL containing "gql"', () => {
        const t = build();
        t.hook('https://cdn.example.com/assets/gql-polyfill.js',
                     { headers: { 'X-Device-Id': 'evil', 'Authorization': 'OAuth evil' } });
        assert.strictEqual(t.got(DEV_KEY), undefined);
        assert.strictEqual(t.got('UpdateAuthorizationHeader'), undefined);
    });

    // 4b. The pre-filter that keeps new URL() off every page fetch must be case-insensitive:
    //     new URL() lowercases the host, so this URL's origin matches while the raw string does
    //     not contain the lowercase literal. A plain .includes() pre-filter fails this.
    check(file + ': captures from an uppercase-host GQL URL', () => {
        const t = build();
        t.hook('https://GQL.TWITCH.TV/gql', { headers: { 'X-Device-Id': 'devUP' } });
        assert.strictEqual(t.got(DEV_KEY), 'devUP');
    });

    // 5. Embedded credentials: right origin, but not a request Twitch's own player would make.
    check(file + ': ignores a GQL URL carrying embedded credentials', () => {
        const t = build();
        t.hook('https://user:pass@gql.twitch.tv/gql',
                     { headers: { 'X-Device-Id': 'dev3' } });
        assert.strictEqual(t.got(DEV_KEY), undefined);
    });

    // 6. Finding (4): a Request argument bypassed the hook completely.
    check(file + ': captures GQL headers from a Request argument', () => {
        const t = build();
        t.hook(new Request(GQL, { headers: { 'X-Device-Id': 'dev4', 'Authorization': 'OAuth t4' } }));
        assert.strictEqual(t.got(DEV_KEY), 'dev4');
    });

    // 7. The playerType spoof must still fire — it is the one capability that works even when
    //    the worker hook never engages (e.g. native HLS on iOS).
    check(file + ': still rewrites playerType in a PlaybackAccessToken body', () => {
        const t = build();
        const init = { headers: {}, body: JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'site' } }) };
        t.hook(GQL, init);
        assert.strictEqual(JSON.parse(init.body).variables.playerType, 'popout');
    });

    // 8. A URL object is normalised too, so the CSAI tally sees it.
    if (hasCsai) { check(file + ': handles a CSAI request given as a URL object', () => {
        const t = build();
        t.hook(new URL('https://edge.ads.twitch.tv/x?bp=midroll'));
        if (hasCsaiCounter) {
            assert.deepStrictEqual(t.csai[0], ['midroll', 'fetch']);
        }
    }); }
}

function tabFocusIntent() {
    // Release honours userPauseIntent as a final guard; testing deliberately clears it, licensed
    // by sawHidden (see the comment at that site), so the two are asserted separately.
    // userPauseIntent must NOT gate this resume in any script: Twitch's own ad pause fires a
    // pause event the script did not cause, which is what sets the flag, so honouring it here
    // would block the resume the handler exists for. All four vaft files clear it instead.
    check('vaft: the tab-focus resume clears userPauseIntent rather than honouring it', () => {
        for (const f of VAFT) {
            const src = read(f);
            const a = src.indexOf('        let sawHidden = false;');
            const b = src.indexOf("        document.addEventListener('visibilitychange', visibilityChange);", a);
            assert.ok(a > 0 && b > a, f + ': handler anchors found');
            const slice = src.slice(a, b).split('\n')
                .filter((l) => !l.trim().startsWith('//')).join('\n');
            assert.ok(slice.includes('playerBufferState.userPauseIntent = false;'),
                f + ' clears userPauseIntent before resuming');
            const cond = slice.split('\n').find((l) => l.includes('if (sawHidden && wasVideoPlaying'));
            assert.ok(cond, f + ' has the resume condition');
            assert.ok(!cond.includes('userPauseIntent'),
                f + ' does not gate the resume itself on userPauseIntent');
        }
    });
    check('all scripts: the resume requires sawHidden', () => {
        for (const f of VAFT.concat(VSN)) {
            const src = read(f);
            assert.ok(/if \(sawHidden && wasVideoPlaying/.test(src),
                f + ' gates the resume on sawHidden and nothing weaker');
            assert.ok(!src.includes('neverPlayed = '),
                f + ' has no never-played escape hatch (v68.5.27: a fresh element has an empty '
                  + 'played range after every hard reload)');
            assert.ok(src.includes('let wasVideoPlaying = false;'),
                f + ' no longer defaults wasVideoPlaying to true');
            assert.ok(!/if \(document\.hidden\) \{\n\s+sawHidden/.test(src),
                f + ' reads visibility through nativeHidden()');
        }
    });
    check('all scripts: isDocumentHidden prefers the prototype descriptor over __lookupGetter__', () => {
        for (const f of VAFT.concat(VSN)) {
            // Code lines only: the comment above the lookup names __lookupGetter__ while
            // explaining why it is the fallback, which would invert a raw text comparison.
            const slice = extractFunction(f, 'isDocumentHidden').split('\n')
                .filter((l) => !l.trim().startsWith('//')).join('\n');
            assert.ok(slice.includes("Object.getOwnPropertyDescriptor(proto, 'hidden')"),
                f + ' uses the Document.prototype descriptor');
            assert.ok(slice.indexOf('getOwnPropertyDescriptor') < slice.indexOf('__lookupGetter__'),
                f + ' tries the descriptor before __lookupGetter__');
        }
    });

    // The point of hoisting it: every visibility-gated path reads the same thing. A direct
    // document.hidden anywhere outside the reader's own fallback is the bug class of #245 — it
    // made the testing scripts' background-resume guard (#255) unreachable under FFZ.
    check('all scripts: no direct document.hidden outside the shared reader', () => {
        for (const f of VAFT.concat(VSN)) {
            const src = read(f);
            const rest = src.replace(extractFunction(f, 'isDocumentHidden'), '');
            for (const line of rest.split('\n')) {
                if (!line.includes('document.hidden')) continue;
                assert.ok(line.trim().startsWith('//'),
                    f + ' reads visibility through isDocumentHidden(): ' + line.trim());
            }
        }
    });

    check('all scripts: the shared reader is byte-identical everywhere', () => {
        const texts = VAFT.concat(VSN).map((f) => extractFunction(f, 'isDocumentHidden'));
        for (let i = 1; i < texts.length; i++) {
            assert.strictEqual(texts[i], texts[0],
                VAFT.concat(VSN)[i] + ' carries the same isDocumentHidden text');
        }
    });

    check('all scripts: the reader is not reachable from the worker blob', () => {
        // declareOptions and the serialized helpers run in worker scope, where this function does
        // not exist. A reference from any of them would be a ReferenceError at playlist time.
        for (const f of VAFT.concat(VSN)) {
            for (const name of ['declareOptions', 'processM3U8', 'stripAdSegments', 'hookWorkerFetch',
                                'getAccessToken', 'getStreamUrlForResolution']) {
                let text;
                try { text = extractFunction(f, name); } catch { continue; }
                assert.ok(!text.includes('isDocumentHidden'),
                    f + ': ' + name + ' must not reference isDocumentHidden');
            }
        }
    });
    check('vaft: no videos[0] left outside comments', () => {
        for (const f of VAFT) {
            for (const line of read(f).split('\n')) {
                if (!line.includes('videos[0]')) continue;
                assert.ok(line.trim().startsWith('//'),
                    f + ' resolves the player element by helper, not DOM order: ' + line.trim());
            }
        }
    });
}

function parity(files, names, group) {
    console.log('--- parity: ' + group + ' ---');
    for (const name of names) {
        check('parity: ' + name + ' identical across ' + group, () => {
            const first = extractFunction(files[0], name);
            for (const f of files.slice(1)) {
                assert.strictEqual(extractFunction(f, name), first, f + ' differs');
            }
        });
    }
}

// ============================================================
// Drift guard: constants test.js copies must match the scripts
// ============================================================
// The benchmark used to carry its own copy of the hot path and silently fell 65 versions
// behind, so its numbers described a function that no longer existed. It now extracts from the
// script; this makes sure nobody reintroduces a local copy. The pixeltris baseline copy stays —
// upstream is archived, so that one is a fixed reference, not drift.
function benchmarkGuard() {
    check('benchmark: measures the shipped hot path, not a copy', () => {
        const b = read('tests/benchmark.js');
        assert.ok(b.includes("require('./extract.js')"),
            'benchmark.js must load the shipped functions through extract.js');
        assert.ok(b.includes("workerScope('vaft/vaft.user.js')"),
            'benchmark.js must build its scope from the shipped script');
        const copies = (b.match(/function stripAdSegments\(/g) || []).length;
        assert.strictEqual(copies, 1,
            'benchmark.js should define exactly one stripAdSegments (the frozen pixeltris '
            + 'baseline); a second one means the shipped side was copied again');
        assert.ok(!/ryanbr\.stripAdSegments\([A-Z_]+, false, makeStreamInfo\(\)\)/.test(b),
            'the shipped side must use its own createStreamInfo, not a hand-written stub');
    });
    check('workerScope lives in extract.js and is shared', () => {
        assert.ok(read('tests/extract.js').includes('function workerScope('),
            'workerScope must be defined once, in extract.js');
        assert.ok(!/^function workerScope\(\) \{$/m.test(read('tests/test-shipped.js')),
            'test-shipped.js must not redefine workerScope');
    });
}

// ---------------------------------------------------------------------------
// Hidden-page guards (v68.5.31). Chrome's background video-track optimisation stops video decode
// for a hidden MSE page while audio and currentTime keep advancing, which is exactly the
// "audio running, video frozen" signature the wedge check hunts for — so every backgrounded tab
// read as a wedge and escalated to a hard reload of a healthy stream. Both sites live deep in the
// monitor tick, which extractFunction cannot slice, so these are source-shape assertions.
// ---------------------------------------------------------------------------
// A real captured ad break, run through the shipped strip path.
//
// Every other strip test here builds its playlists by hand — two tags and a segment. This is six
// consecutive media-playlist polls from an actual Twitch pre-roll (2026-11-08, logged out,
// redacted; fixture from unkarelian/rebound-twitch, MIT). It is worth having because the real
// thing differs from the synthetic inputs in ways that matter:
//   - six DATERANGE classes at once, four of which are NOT ad markers
//   - MEDIA-SEQUENCE pinned at 0 while the window grows 4 -> 9 segments across the polls, which
//     is a pre-roll accumulating from the break's start rather than a sliding live window
//   - ad segments served from cloudfront.hls.ttvnw.net, matching none of AdSegmentURLPatterns
//
// The fixture's own `expect.leakedAdSegments: 0` IS used, and is the strongest assertion here.
// Its definition already accounts for our retention design — upstream computes it as non-live
// segments in the output that are NOT in AdSegmentCache, precisely because strip mode keeps the
// ad lines and the worker's fetch hook serves BLANK_MP4 for cached URLs. So it answers the
// end-to-end question (would the player receive real ad media?) where the assertions below only
// answer the component questions (is every ad URL cached, are the lines retained).
//
// It is a frozen snapshot. If Twitch changes playlist shape this keeps passing against November
// 2026 — green means "still correct for the captured shape", not "correct today". Same rot that
// left benchmark.js measuring a v51 function, so the capture date stays in the filename.
// ---------------------------------------------------------------------------
// Playlist capture (v68.5.32). The point of these tests is that the redaction is the safety
// property: a capture exists to be pasted into a public issue, so anything the worker emits must
// already be clean. Both functions run inside the worker blob, so they are also evaluated with
// only the bindings declareOptions provides — a reference to outer scope would be a ReferenceError
// at playlist time, which no amount of acorn parsing would catch.
// ---------------------------------------------------------------------------
// Declared ad duration (v68.5.33). The log used to print podLength * 30 as "expected", which read
// like ground truth while being arithmetic on a guess — Twitch ads are commonly 15s or 20s — so
// every "the break ran longer than expected" reading in a field log was meaningless. Twitch
// declares the real figure on the stitched-ad DATERANGE, which the fixture carries.
function declaredAdDuration() {
    const fx = require('./fixtures/preroll-stitched-ad-2026-11-08.json');

    check('duration: the podLength * 30 fabrication is gone everywhere', () => {
        for (const f of VAFT) {
            const src = read(f);
            assert.ok(!src.includes("(podLength * 30)"),
                f + ': still presenting podLength * 30 as an expected duration');
            assert.ok(src.includes('CLASS="twitch-stitched-ad"') && src.includes('declaredSec'),
                f + ': should scan the stitched-ad DATERANGE for a declared duration');
        }
    });

    // Pull the regex out of the shipped source rather than restating it here — a copy would be
    // the same drift this suite exists to prevent, and it would still pass if the shipped one
    // were broken.
    // Now that the scan is a function rather than inline, extract and CALL it. The previous
    // version of these tests pulled the guard string and the regex out of the source with regexes
    // of their own, which worked but tested archaeology; this tests behaviour, and it broke
    // loudly the moment the code moved, which is what a test should do.
    const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')], ['getDeclaredAdWindow'], QUIET)
        .getDeclaredAdWindow;
    const edge = load([extractFunction(VAFT[0], 'getPlaylistEdgeMs')], ['getPlaylistEdgeMs'], QUIET)
        .getPlaylistEdgeMs;

    check('duration: reads the real capture exactly', () => {
        const d = win(fx.mediaPolls[0]);
        assert.strictEqual(d.ads, 1);
        assert.strictEqual(Number(d.seconds.toFixed(3)), 30.235);
        // START-DATE 19:09:51.558 + 30.235s
        assert.strictEqual(d.endMs, Date.parse('2026-11-08T19:10:21.793Z'));
    });

    check('duration: the 2s quartile markers are not summed into the ad length', () => {
        // By the last poll Twitch has added several quartile DATERANGEs, each with its own
        // DURATION=2.000. Widening the line guard to every #EXT-X-DATERANGE would inflate this.
        const last = fx.mediaPolls[fx.mediaPolls.length - 1];
        const quartiles = last.split('\n').filter((l) => l.includes('CLASS="twitch-ad-quartile"')).length;
        assert.ok(quartiles >= 2, 'fixture should carry several quartile markers by the last poll');
        assert.strictEqual(Number(win(last).seconds.toFixed(3)), 30.235);
    });

    check('duration: PLANNED-DURATION is not read as the ad length', () => {
        // HLS defines PLANNED-DURATION on DATERANGE; matching it would report a scheduled window.
        const d = win('#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",PLANNED-DURATION=45.0');
        assert.strictEqual(d.ads, 0);
        assert.strictEqual(d.seconds, 0);
        // DURATION as the first attribute must still match.
        assert.strictEqual(win('#EXT-X-DATERANGE:DURATION=12.5,CLASS="twitch-stitched-ad"').ads, 1);
    });

    check('duration: a multi-ad pod takes the furthest declared end', () => {
        const pod = [
            '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",START-DATE="2026-01-01T00:00:00.000Z",DURATION=15.0',
            '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",START-DATE="2026-01-01T00:00:15.000Z",DURATION=20.0'
        ].join('\n');
        const d = win(pod);
        assert.strictEqual(d.ads, 2);
        assert.strictEqual(Number(d.seconds.toFixed(1)), 35.0);
        assert.strictEqual(d.endMs, Date.parse('2026-01-01T00:00:35.000Z'));
    });

    check('duration: tolerates junk and non-strings', () => {
        for (const v of [null, undefined, 42, {}]) {
            assert.deepStrictEqual(win(v), { seconds: 0, ads: 0, endMs: 0, starts: [],
                                             podEndMs: 0, podSeconds: 0, liveResumeMs: 0 });
        }
        // A DURATION we cannot parse must not become NaN seconds.
        const d = win('#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=abc');
        assert.strictEqual(d.seconds, 0);
    });

    check('edge: the playlist clock advances per poll, unlike X-SERVER-TIME', () => {
        const edges = fx.mediaPolls.map((poll) => edge(poll));
        for (const e of edges) { assert.ok(e > 0, 'no leading edge found in a poll'); }
        assert.strictEqual(edges[0], Date.parse('2026-11-08T19:09:57.558Z'));
        assert.strictEqual(edges[edges.length - 1], Date.parse('2026-11-08T19:10:07.558Z'));
        for (let i = 1; i < edges.length; i++) {
            assert.strictEqual(edges[i] - edges[i - 1], 2000, 'edge should advance one segment per poll');
        }
        // The reason this is not X-SERVER-TIME: that value is the pod's creation time and is
        // identical in the first and last poll, so it cannot serve as a clock.
        const sv = (poll) => (poll.match(/X-SERVER-TIME="([0-9.]+)"/) || [])[1];
        assert.strictEqual(sv(fx.mediaPolls[0]), sv(fx.mediaPolls[fx.mediaPolls.length - 1]),
            'fixture no longer demonstrates the static X-SERVER-TIME this choice rests on');
    });

    check('edge: tolerates a playlist with no PROGRAM-DATE-TIME', () => {
        assert.strictEqual(edge('#EXTM3U\n#EXTINF:2.000,live\nx.ts'), 0);
        for (const v of [null, undefined, 42]) { assert.strictEqual(edge(v), 0); }
    });

    check('tail: measured in the playlist time base, never Date.now()', () => {
        for (const f of VAFT) {
            const src = read(f);
            // Scoped to the tail computation alone. The break duration beside it legitimately
            // uses Date.now() (it measures from our detection), so a wider window would flag it.
            const i = src.indexOf("let tailNote = '';");
            assert.ok(i > 0, f + ': tail block not found');
            const block = src.slice(i, src.indexOf("console.log('[AD DEBUG] Finished blocking ads", i));
            assert.ok(block.includes("tail: ' + tailSec"), f + ': tail not reported');
            // The label is now built from endLabel, since the reference end is either the pod's
            // or the marked ads'. What must hold is that BOTH signs are phrased.
            assert.ok(block.includes("'s past ' + endLabel") && block.includes("'s before ' + endLabel"),
                f + ': a break that ends before the declared end must say so, not print a '
                  + 'negative "past"');
            // Every quantity in this note can go negative, and each has been shipped printing one
            // at some point: the tail in v68.5.34, the detect figure two lines below it in the
            // same version, and the marked-ads contrast in the first cut of v68.5.42.
            assert.ok(block.includes("'s after it'"),
                f + ': detection landing after the declared end must say "after", not print a '
                  + 'negative "before"');
            assert.ok(block.includes("'s before'") && block.includes("'s past'"),
                f + ': the marked-ads contrast must phrase its sign too');
            assert.ok(!/-[0-9]\.[0-9]s/.test(block), f + ': a negative is being printed literally');
            assert.ok(block.includes('getPlaylistEdgeMs(textStr)'),
                f + ': the tail must be measured from the playlist edge');
            assert.ok(!block.includes('Date.now()'),
                f + ': mixing Date.now() into the tail makes it clock-skew noise, not a measurement');
        }
    });

    // Placement, not just presence. The first version of this change put the per-poll refresh in
    // the break-TEARDOWN block — after IsShowingAd = false, alongside the counter resets — where
    // it could never see a pod's later ads and was overwritten by the next detect. Every test
    // passed. Nothing about the refresh's text was wrong; only where it sat.
    check('tail: the declared end is refreshed per ad-laden poll, not at teardown', () => {
        for (const f of VAFT) {
            const src = read(f);
            const upd = src.indexOf('const declaredNow = getDeclaredAdWindow(textStr);');
            const teardown = src.indexOf('streamInfo.IsShowingAd = false;');
            const tail = src.indexOf("let tailNote = '';");
            assert.ok(upd > 0, f + ': per-poll refresh not found');
            assert.ok(tail > 0 && teardown > 0, f + ': tail or teardown markers not found');
            assert.ok(upd < tail, f + ': the refresh must run before the tail is measured');
            assert.ok(upd < teardown,
                f + ': the refresh sits in the break-teardown block, where it cannot see a '
                  + "pod's later ads and is overwritten by the next detect");
            const ctx = src.slice(Math.max(0, upd - 500), upd);
            assert.ok(ctx.includes('if (streamInfo.IsShowingAd) {'),
                f + ': the refresh must be gated on an active break');
        }
    });


    // The metric must be cumulative. This is the case that catches a per-window count: Twitch
    // discloses a pod one ad per poll, so each poll on its own reports a single ad.
    check('declared window: ad identities accumulate across polls, one ad per poll', () => {
        const poll = (startDate) => '#EXTM3U\n#EXT-X-DATERANGE:ID="a-' + startDate
            + '",CLASS="twitch-stitched-ad",START-DATE="' + startDate + '",DURATION=30.0\n';
        const polls = ['2026-12-02T10:00:00.000Z', '2026-12-02T10:00:30.000Z',
                       '2026-12-02T10:01:00.000Z'].map(poll);
        const seen = new Set();
        for (const text of polls) {
            const w = win(text);
            // Each poll sees exactly one ad -- the trap the first cut of this feature fell into.
            assert.strictEqual(w.ads, 1, 'expected one ad per poll, got ' + w.ads);
            assert.strictEqual(w.starts.length, 1, 'expected one START-DATE per poll');
            for (const st of w.starts) { seen.add(st); }
        }
        // Unioned, the three polls disclose the whole pod, so a 3-ad pod must NOT be reported as
        // partially marked.
        assert.strictEqual(seen.size, 3, 'the union across polls must see all three ads');
    });

    check('declared window: a repeated START-DATE is not a second ad', () => {
        const text = '#EXTM3U\n'
            + '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",START-DATE="2026-12-02T10:00:00.000Z",DURATION=30.0\n';
        const seen = new Set();
        for (let i = 0; i < 5; i++) { for (const st of win(text).starts) { seen.add(st); } }
        assert.strictEqual(seen.size, 1, 'the same ad across five polls is still one ad');
    });

    check('declared window: an ad with no START-DATE contributes no identity', () => {
        const w = win('#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n');
        assert.strictEqual(w.ads, 1, 'it still counts toward the window total');
        assert.strictEqual(w.starts.length, 0, 'but it cannot be identified, so it adds no key');
        assert.strictEqual(w.endMs, 0, 'and it cannot move the declared end');
    });

// Twitch declares the whole pod's length on the position-0 DATERANGE, and we never read it:
    // `seconds` sums only the ads currently MARKED, which is one of five on the real midroll, so
    // the tail was measured against a fifth of the pod (v68.5.42). Both captures give real input.
    check('pod end: POD-FILLED-DURATION gives the whole pod, not just the marked ads', () => {
        const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                         ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
        const cases = [
            ['./fixtures/preroll-stitched-ad-2026-11-08.json', 1, 30],
            ['./fixtures/midroll-stitched-ad-2026-12-01.json', 5, 150]
        ];
        for (const [file, podLength, filled] of cases) {
            const fx = require(file);
            const poll = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'))[0];
            const d = win(poll);
            assert.strictEqual(d.ads, 1, file + ': expected one marked ad');
            assert.strictEqual(d.podSeconds, filled, file + ': wrong pod length');
            const start = Date.parse(d.starts[0]);
            assert.strictEqual(d.podEndMs, start + filled * 1000, file + ': wrong pod end');
            // The point of the change: on a multi-ad pod the two ends differ by the unmarked ads.
            const markedEnd = d.endMs;
            if (podLength > 1) {
                assert.ok(d.podEndMs - markedEnd > 100000,
                    file + ': the pod end should be ~2 minutes past the marked-ads end, got '
                        + (d.podEndMs - markedEnd));
            } else {
                // A single-ad pod: the two agree to within the integer rounding of FILLED-DURATION.
                assert.ok(Math.abs(d.podEndMs - markedEnd) < 1000,
                    file + ': a one-ad pod should agree with its marked end');
            }
        }
    });

    check('pod end: requires position 0, since the pod start comes from that ad', () => {
        const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                         ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
        const line = (pos) => '#EXTM3U\n#EXT-X-DATERANGE:ID="z",CLASS="twitch-stitched-ad",'
            + 'START-DATE="2026-12-01T22:37:17.321Z",DURATION=30.235,'
            + 'X-TV-TWITCH-AD-POD-LENGTH="5",X-TV-TWITCH-AD-POD-POSITION="' + pos + '",'
            + 'X-TV-TWITCH-AD-POD-FILLED-DURATION="150"\n';
        assert.ok(win(line('0')).podEndMs > 0, 'position 0 should yield a pod end');
        // A later position gives no pod end: deriving the pod START from it would mean assuming
        // a per-ad length, which is exactly the invented number v68.5.33 removed.
        assert.strictEqual(win(line('2')).podEndMs, 0, 'a non-zero position must not set a pod end');
        assert.strictEqual(win(line('2')).podSeconds, 0);
        // Missing or unusable FILLED-DURATION: no pod end, and the marked-ads path is untouched.
        const noFilled = '#EXTM3U\n#EXT-X-DATERANGE:ID="z",CLASS="twitch-stitched-ad",'
            + 'START-DATE="2026-12-01T22:37:17.321Z",DURATION=30.235,'
            + 'X-TV-TWITCH-AD-POD-POSITION="0"\n';
        const d = win(noFilled);
        assert.strictEqual(d.podEndMs, 0, 'no FILLED-DURATION must mean no pod end');
        assert.ok(d.endMs > 0, 'the marked-ads end must still be computed');
    });

    check('pod end: POD-FILLED-DURATION is not mistaken for the per-ad DURATION', () => {
        const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                         ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
        // The per-ad regex requires [,:] before DURATION, so POD-FILLED-DURATION (preceded by a
        // hyphen) cannot feed it. If that ever changes, `seconds` silently gains 150.
        const d = win('#EXTM3U\n#EXT-X-DATERANGE:ID="z",CLASS="twitch-stitched-ad",'
            + 'START-DATE="2026-12-01T22:37:17.321Z",DURATION=30.235,'
            + 'X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-POD-FILLED-DURATION="150"\n');
        assert.strictEqual(Number(d.seconds.toFixed(3)), 30.235,
            'the pod duration leaked into the per-ad sum');
        assert.strictEqual(d.ads, 1, 'the pod duration was counted as a second ad');
    });

    check('parity: both declared-window helpers are identical across the vaft files', () => {
        for (const name of ['getDeclaredAdWindow', 'getPlaylistEdgeMs']) {
            const texts = VAFT.map((f) => extractFunction(f, name));
            for (let i = 1; i < texts.length; i++) {
                assert.strictEqual(texts[i], texts[0], VAFT[i] + ': ' + name + ' diverged');
            }
        }
    });

    check('action: the no-player-action claim is conditional on there being none', () => {
        for (const f of VAFT) {
            const src = read(f);
            assert.ok(src.includes("' without player action'"),
                f + ': the no-action wording should survive for the genuine case');
            assert.ok(src.includes('reload follows (backup was committed)'),
                f + ': a committed backup must not be announced as no player action');
            // The conditional has to sit on the same statement, not in a later branch.
            const i = src.indexOf("+ ' — clearing backup'");
            assert.ok(i > 0, f + ': no-strip break log not found');
            const stmt = src.slice(i, i + 400);
            assert.ok(stmt.includes('streamInfo.LastCommittedBackupPlayerType ?'),
                f + ': the wording must branch on whether a backup was committed');
        }
    });
}

function playlistCapture() {
    const redact = load([extractFunction(VAFT[0], 'redactPlaylistForCapture')],
                        ['redactPlaylistForCapture'], QUIET).redactPlaylistForCapture;

    // A bare catch around the capture call is how v68.5.35's missing blob entry stayed invisible:
    // it threw on every poll and the only symptom was "Nothing captured".
    // A flag set to the wrong value must say so. The exact-string comparison is correct, but
    // silently ignoring '"true"' costs the user a whole ad break and tells them nothing.
    check('capture: a wrong flag value is reported, not ignored', () => {
        for (const f of VAFT) {
            const src = read(f);
            const i = src.indexOf("localStorage.getItem('twitchAdSolutions_capturePlaylists')");
            assert.ok(i > 0, f + ': capture flag read not found');
            const block = src.slice(i, i + 1400);
            assert.ok(block.includes("=== 'true'"), f + ': must still require the exact string');
            assert.ok(block.includes('!== null'),
                f + ': a key set to something else must be reported, not ignored');
            assert.ok(block.includes('DevTools value cell'),
                f + ': the message should name the usual cause');
        }
    });

    check('capture: a capture failure is reported, not swallowed', () => {
        for (const f of VAFT) {
            const src = read(f);
            const i = src.indexOf('capturePlaylistPoll(url, rawText, processedText);');
            assert.ok(i > 0, f + ': capture call site not found');
            const block = src.slice(i - 200, i + 700);
            assert.ok(!/catch \{\}/.test(block), f + ': the capture call must not swallow errors');
            assert.ok(block.includes('Playlist capture FAILED'),
                f + ': a capture failure must be logged');
            assert.ok(block.includes('CaptureFailed'), f + ': the failure log must be deduped');
        }
    });

    check('capture: the flag is off by default in every vaft file', () => {
        for (const f of VAFT) {
            const src = read(f);
            assert.ok(src.includes('scope.CapturePlaylists = false;'), f + ': must default to off');
            assert.ok(src.includes('CapturePlaylists = ${CapturePlaylists};'),
                f + ': the flag must be injected into the worker blob');
            // Inert when off: the capture call has to sit behind the flag.
            assert.ok(src.includes('if (CapturePlaylists) {'), f + ': capture must be flag-gated');
        }
    });


    // A CSAI break leaves the m3u8 clean, so hasAdTags is false on every poll of it and the SSAI
    // trigger never fires. Before v68.5.38 the whole break therefore recorded as nothing at all
    // -- the one capture failure v68.5.37's reporting could not surface, because nothing threw.
    check('capture: a CSAI break is captured, with lead-in context', () => {
        const w = workerCapture();
        const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nhttps://h.example.net/clean.ts\n';
        for (let i = 0; i < 50; i++) { w.capturePlaylistPoll('u', CLEAN, CLEAN); }
        assert.strictEqual(w.sent.length, 0, 'clean polls alone must not be posted');
        // The main thread sees a CSAI ad request and arms the capture.
        w.armCaptureForCsai();
        w.capturePlaylistPoll('u', CLEAN, CLEAN);
        assert.ok(w.sent.length >= 2,
            'an armed capture must flush the clean ring as lead-in context, got ' + w.sent.length);
        assert.ok(w.sent.every((m) => m.value.rawHasAds === false),
            'a CSAI capture has no ad-laden poll, by definition');
        const afterArm = w.sent.length;
        // It keeps posting for a few polls, then goes quiet on its own.
        for (let i = 0; i < 40; i++) { w.capturePlaylistPoll('u', CLEAN, CLEAN); }
        assert.ok(w.sent.length > afterArm, 'the polls after the arm must be posted');
        assert.ok(w.sent.length < afterArm + 12,
            'an armed capture must go quiet again, got ' + w.sent.length);
    });

    check('capture: the arm is inert while the flag is off', () => {
        const w = workerCapture();
        w.setCapture(false);
        const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nhttps://h.example.net/clean.ts\n';
        w.capturePlaylistPoll('u', CLEAN, CLEAN);
        w.armCaptureForCsai();
        for (let i = 0; i < 10; i++) { w.capturePlaylistPoll('u', CLEAN, CLEAN); }
        assert.strictEqual(w.sent.length, 0, 'arming must do nothing while capture is off');
    });

    check('capture: the CSAI arm is wired from the main thread to the worker', () => {
        for (const f of VAFT) {
            const src = read(f);
            const i = src.indexOf('function countCsaiRequest(');
            assert.ok(i > 0, f + ': countCsaiRequest not found');
            const fn = src.slice(i, src.indexOf('\n    }\n', i));
            const arm = fn.indexOf("postTwitchWorkerMessage('ArmCapture')");
            const dedupe = fn.indexOf('n % 10 !== 0');
            assert.ok(arm > 0, f + ': the CSAI path must arm the playlist capture');
            assert.ok(dedupe > 0, f + ': log dedupe not found');
            // The first CSAI request of a break is exactly the one that must arm, so the arm
            // cannot sit behind the once-per-10 logging return.
            assert.ok(arm < dedupe, f + ': the arm must precede the log dedupe return');
            assert.ok(fn.includes('CapturePlaylists &&'), f + ': the arm must be flag-gated');
            assert.ok(src.includes("e.data.key == 'ArmCapture'"),
                f + ': the worker needs an ArmCapture handler');
            assert.ok(src.includes('armCaptureForCsai();'),
                f + ': the handler must call the shared arm, not inline the rule');
            // A fixture with no ad-laden poll must say why, or it reads as a broken capture.
            assert.ok(src.includes("trigger: withAds.length > 0 ? 'ssai' : 'csai'"),
                f + ': the fixture must record which trigger captured it');
        }
    });

    // v68.5.47. A real twitch-maf-ad DATERANGE uses a SECOND attribute namespace,
    // X-TTV-MAF-AD-, and every rule named the first one, so a 2026-12-02 capture leaked
    // X-TTV-MAF-AD-RADS-TOKEN whole -- a JWT whose payload holds session (32 hex) and
    // video_session_id (19 digits) -- along with X-TTV-MAF-AD-AD-SESSION-ID. Driven from
    // UNREDACTED input, because a committed fixture is already clean and would pass with the
    // rules deleted; that is how the first redaction tests caught neither regression.
    check('redact: the maf-ad namespace is covered, not just X-TV-TWITCH-AD-', () => {
        const SECRETS = { tok: 'eyJhbGciOiJIUzUxMiJ9.eyJzZXNzaW9uIjoiYWJjIn0.sig',
                          sess: '906655abf532459bad8d2ed7688e78cf' };
        const line = '#EXT-X-DATERANGE:ID="maf-ad-1",CLASS="twitch-maf-ad",PLANNED-DURATION=30.000'
                   + ',X-TTV-MAF-AD-COMMERCIAL-ID="83cf511b5d9d4eec"'
                   + ',X-TTV-MAF-AD-RADS-TOKEN="' + SECRETS.tok + '"'
                   + ',X-TTV-MAF-AD-DECISION="ChAKAggF",X-TTV-MAF-AD-PRIMARY-POD="6"'
                   + ',X-TTV-MAF-AD-FALLBACK-FORMATS="5,3,4"'
                   + ',X-TTV-MAF-AD-AD-SESSION-ID="' + SECRETS.sess + '"';
        const out = redact(line);
        for (const [name, v] of Object.entries(SECRETS)) {
            assert.ok(!out.includes(v),
                'X-TTV-MAF-AD-' + (name === 'tok' ? 'RADS-TOKEN' : 'AD-SESSION-ID') + ' survived '
              + 'redaction. A capture exists to be pasted into a public issue, and the rule must '
              + 'follow the attribute suffix rather than one of Twitch\'s namespaces.');
        }
        assert.ok(out.includes('X-TTV-MAF-AD-RADS-TOKEN="REDACTED"'), 'token not replaced in place');
        assert.ok(out.includes('X-TTV-MAF-AD-AD-SESSION-ID="REDACTED"'), 'session id not replaced');
        // Campaign metadata is what makes a captured maf-ad diagnosable; over-redacting it
        // would leave a line that proves nothing.
        for (const keep of ['X-TTV-MAF-AD-COMMERCIAL-ID="83cf511b5d9d4eec"',
                            'X-TTV-MAF-AD-DECISION="ChAKAggF"',
                            'X-TTV-MAF-AD-PRIMARY-POD="6"',
                            'X-TTV-MAF-AD-FALLBACK-FORMATS="5,3,4"',
                            'CLASS="twitch-maf-ad"', 'PLANNED-DURATION=30.000']) {
            assert.ok(out.includes(keep), 'redaction removed diagnosable metadata: ' + keep);
        }
        // Adjacency: the attribute before the token must come through intact. Note what
        // actually guarantees that -- the replacement is '$1="REDACTED"', so whatever the class
        // consumes is re-emitted verbatim and only the quoted value is dropped. Widening the
        // class to include , and " was tried as a mutation and changed nothing for exactly that
        // reason, so the class width is for clarity, not the safety property. This assertion is
        // a guard on output shape; do not read it as proving the boundary.
        const adjacent = '#EXT-X-DATERANGE:ID="maf-ad-2"'
                       + ',X-TTV-MAF-AD-FORMAT="STANDARD-VIDEO-AD"'
                       + ',X-TTV-MAF-AD-RADS-TOKEN="' + SECRETS.tok + '"';
        const near = redact(adjacent);
        assert.ok(near.includes('X-TTV-MAF-AD-FORMAT="STANDARD-VIDEO-AD"'),
            'the rule ran past its own attribute and ate the preceding one: ' + near);
        assert.ok(!near.includes(SECRETS.tok), 'the token survived in the adjacency case');
        assert.ok(out.includes('ID="maf-ad-1"'), 'the rule swallowed a preceding attribute');
    });

    // v68.5.48. ADVERIFICATIONS is base64 JSON whose URLs carry signed bx= tokens and
    // per-impression bid IDs. The query-string rule strips signatures from every URL it can
    // see, and base64 is exactly what it cannot see, so the whole blob survived -- 74 times
    // across seven committed fixtures, and up to 60% of a fixture's size. Built from a real
    // decoded shape and encoded here, so the input is unredacted by construction.
    check('redact: ADVERIFICATIONS is removed in both namespaces, its neighbours kept', () => {
        const inner = JSON.stringify({ Verification: [{ vendor: 'amazon.com-omid',
            JavaScriptResource: [{ URI: 'https://example.invalid/x/px/PATHTOKEN?t=1&bx=v1_SIGNEDSECRET' }],
            VerificationParameters: '{"bidRequestId":"FAKEBIDREQUEST","bidId":"FAKEBIDID"}' }] });
        const b64 = Buffer.from(inner).toString('base64');
        assert.ok(!b64.includes('http'), 'test premise: the URL must be hidden from the query rule');
        for (const ns of ['X-TV-TWITCH-AD-', 'X-TTV-MAF-AD-']) {
            const line = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"'
                       + ',' + ns + 'COMMERCIAL-ID="c0ffee00"'
                       + ',' + ns + 'ADVERIFICATIONS="' + b64 + '"'
                       + ',' + ns + 'POD-FILLED-DURATION="15"';
            const out = redact(line);
            assert.ok(!out.includes(b64), ns + 'ADVERIFICATIONS survived redaction whole');
            assert.ok(out.includes(ns + 'ADVERIFICATIONS="REDACTED"'), ns + ': not replaced in place');
            for (const keep of [ns + 'COMMERCIAL-ID="c0ffee00"', ns + 'POD-FILLED-DURATION="15"',
                                'CLASS="twitch-stitched-ad"']) {
                assert.ok(out.includes(keep), ns + ': redaction removed a neighbour: ' + keep);
            }
        }
    });

    // v68.5.50. The twitch-assignment DATERANGE's ID is a bare 32-hex value per serving
    // assignment; it reached the first complete committed capture and was removed by hand.
    // Synthetic hex only -- never a value from a real capture. Run on every vaft file, since
    // the rule is a copied line rather than a shared function.
    check('redact: a bare 32-hex DATERANGE ID is removed in any attribute order, other IDs kept', () => {
        const hex = '0123456789abcdef0123456789abcdef';
        const commercial = 'fedcba9876543210fedcba9876543210';
        const lines = [
            '#EXT-X-DATERANGE:ID="' + hex + '",CLASS="twitch-assignment",START-DATE="2026-01-01T00:00:00.000Z",END-ON-NEXT=YES,X-TV-TWITCH-SERVING-ID="s",X-TV-TWITCH-NODE="node_a",X-TV-TWITCH-CLUSTER="cluster_a"',
            // CLASS first: the order Twitch does not use today, and the one a CLASS-keyed rule would miss.
            '#EXT-X-DATERANGE:CLASS="twitch-assignment",ID="' + hex.toUpperCase() + '",START-DATE="2026-01-01T00:00:00.000Z"',
            '#EXT-X-DATERANGE:ID="stitched-ad-1-2",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-COMMERCIAL-ID="' + commercial + '",X-TTV-MAF-AD-COMMERCIAL-ID="' + commercial + '",X-TV-TWITCH-AD-AF-ICR-AD-ID="' + commercial + '"',
            '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="' + commercial + '",NAME="1080p60"',
            // Real master attributes, both preceded by '-': STABLE-VARIANT-ID on every variant, BROADCAST-ID in the old INFO line.
            '#EXT-X-STREAM-INF:BANDWIDTH=1,STABLE-VARIANT-ID="' + commercial + '"',
            '#EXT-X-TWITCH-INFO:BROADCAST-ID="' + commercial + '"',
        ];
        for (const file of VAFT) {
            const r = load([extractFunction(file, 'redactPlaylistForCapture')],
                           ['redactPlaylistForCapture'], QUIET).redactPlaylistForCapture;
            const out = r(lines.join('\n'));
            assert.ok(!out.toLowerCase().includes(hex), file + ': an assignment ID survived');
            assert.strictEqual((out.match(/[:,]ID="REDACTED"/g) || []).length, 2, file + ': expected both orders redacted');
            for (const keep of ['X-TV-TWITCH-NODE="node_a"', 'X-TV-TWITCH-CLUSTER="cluster_a"', 'ID="stitched-ad-1-2"',
                                'X-TV-TWITCH-AD-COMMERCIAL-ID="' + commercial + '"', 'X-TTV-MAF-AD-COMMERCIAL-ID="' + commercial + '"',
                                'AF-ICR-AD-ID="' + commercial + '"', 'GROUP-ID="' + commercial + '"',
                                'STABLE-VARIANT-ID="' + commercial + '"', 'BROADCAST-ID="' + commercial + '"']) {
                assert.ok(out.includes(keep), file + ': redaction removed a neighbour: ' + keep);
            }
            assert.strictEqual(r(out), out, file + ': not idempotent');
        }
    });

    // Every committed fixture must already be what the shipped rules produce. The idempotence
    // check further down ran on the preroll alone, which carries neither ADVERIFICATIONS nor a
    // maf-ad DATERANGE, so it could not notice that midroll-fulltail had been committed with
    // X-TTV-MAF-AD-RADS-TOKEN and AD-SESSION-ID in full: captured before v68.5.47's rule and
    // never re-run through it. Running the shipped function over all of them closes that, and
    // fails the day a rule is added without re-redacting what is already in the repo.
    check('redact: every committed fixture is a fixed point of the shipped rules', () => {
        const fs = require('fs'), path = require('path');
        const dir = path.join(__dirname, 'fixtures');
        const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
        assert.ok(names.length >= 8, 'expected the committed fixtures, found ' + names.length);
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            const texts = fx.mediaPolls.concat(typeof fx.master === 'string' ? [fx.master] : []);
            texts.forEach((t, i) => {
                assert.strictEqual(redact(t), t, name + ': text ' + i + ' changes under the shipped '
                    + 'redaction, so it holds a value the rules strip. Re-run it through '
                    + 'redactPlaylistForCapture before committing.');
            });
        }
    });

    check('redact: strips USER-IP, session ids and ad tokens', () => {
        const input = [
            '#EXT-X-DATERANGE:ID="x",USER-IP="203.0.113.47",X-TV-TWITCH-SESSIONID="deadbeefcafe1234"',
            '#EXT-X-DATERANGE:X-TV-TWITCH-AD-RADS-TOKEN="tok-abc",X-TV-TWITCH-AD-AD-SESSION-ID="sess-9"',
            '#EXT-X-DATERANGE:VIDEO-SESSION-ID="vs-123",SERVING-ID="srv-456"'
        ].join('\n');
        const out = redact(input);
        assert.ok(out.includes('USER-IP="0.0.0.0"'), 'USER-IP not neutralised');
        for (const v of ['203.0.113.47', 'deadbeefcafe1234', 'tok-abc', 'sess-9', 'vs-123', 'srv-456']) {
            assert.ok(!out.includes(v), 'sensitive value survived redaction: ' + v);
        }
    });

// Twitch's master moved from one #EXT-X-TWITCH-INFO line of NAME="value" attributes to one
    // #EXT-X-SESSION-DATA line per field, name in DATA-ID and payload in VALUE. Every rule keyed
    // on NAME="value" matched nothing in the new form, and a master captured 2026-12-01 leaked
    // USER-IP, SERVING-ID, VIDEO-SESSION-ID and the 1KB base64 C and E values in full (v68.5.41).
    //
    // These run the redactor over UNREDACTED input on purpose. Asserting over the committed
    // fixture instead passes with the rules deleted, because the file on disk is already clean --
    // which is exactly how the first version of these tests failed to catch anything.
    check('redact: the new SESSION-DATA master form is redacted', () => {
        const master = [
            '#EXTM3U',
            '#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="203.0.113.7"',
            '#EXT-X-SESSION-DATA:DATA-ID="SERVING-ID",VALUE="1e8b400ee9e8405ea96fe203c1711b9f"',
            '#EXT-X-SESSION-DATA:DATA-ID="VIDEO-SESSION-ID",VALUE="5790326975089850241"',
            '#EXT-X-SESSION-DATA:DATA-ID="C",VALUE="aHR0cHM6Ly9zZWNyZXQuZXhhbXBsZS5uZXQv"',
            '#EXT-X-SESSION-DATA:DATA-ID="E",VALUE="aHR0cHM6Ly9vdGhlci5leGFtcGxlLm5ldC8"',
            '#EXT-X-SESSION-DATA:DATA-ID="NODE",VALUE="7dba300ff494.j.cloudfront.hls.ttvnw.net"',
            '#EXT-X-SESSION-DATA:DATA-ID="USER-COUNTRY",VALUE="NZ"',
            '#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="chunked"',
            'https://usw24.playlist.ttvnw.net/v1/playlist/short.m3u8'
        ].join('\n');
        const out = redact(master);
        assert.ok(/DATA-ID="USER-IP",VALUE="0\.0\.0\.0"/.test(out), 'USER-IP not neutralised');
        for (const id of ['SERVING-ID', 'VIDEO-SESSION-ID', 'C', 'E']) {
            assert.ok(new RegExp('DATA-ID="' + id + '",VALUE="REDACTED"').test(out),
                id + ' not redacted in the SESSION-DATA form');
        }
        // These are not address-shaped, so the IPv4 backstop cannot cover them: this is what
        // distinguishes the structured rule from the backstop.
        for (const v of ['1e8b400ee9e8405ea96fe203c1711b9f', '5790326975089850241',
                         'aHR0cHM6Ly9zZWNyZXQuZXhhbXBsZS5uZXQv']) {
            assert.ok(!out.includes(v), 'a sensitive value survived: ' + v.slice(0, 16));
        }
        // Benign fields survive, or a captured master stops being diagnosable.
        assert.ok(out.includes('VALUE="7dba300ff494.j.cloudfront.hls.ttvnw.net"'), 'NODE lost');
        assert.ok(out.includes('VALUE="NZ"'), 'USER-COUNTRY lost');
        assert.ok(out.includes('CODECS="avc1.4D401F,mp4a.40.2"'), 'CODECS must survive');
    });

    check('redact: any dotted quad is neutralised, whatever carries it', () => {
        // The backstop, for the next format change. Twitch has now moved this field once.
        const out = redact('#EXT-X-SOMETHING:HOST="198.51.100.23",OTHER="x"\n');
        assert.ok(!out.includes('198.51.100.23'), 'an address in an unknown attribute survived');
        assert.ok(out.includes('0.0.0.0'), 'the address was removed but not replaced');
        // And it must not eat things that merely look numeric.
        const keep = redact('#EXT-X-STREAM-INF:CODECS="avc1.4D401F,mp4a.40.2"\n'
                          + '#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="1796164630.92"\n'
                          + '#EXTINF:2.000,live\n');
        assert.ok(keep.includes('mp4a.40.2'), 'a codec string was mangled as an address');
        assert.ok(keep.includes('1796164630.92'), 'a timestamp was mangled as an address');
        assert.ok(keep.includes('#EXTINF:2.000'), 'a duration was mangled as an address');
    });

    check('redact: drops query strings and tokenises long path segments', () => {
        const u = 'https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/'
                + 'CpUEveryLongOpaqueSignedSegmentNameThatExceedsThirtyTwoChars.ts?sig=SECRETSIG&token=SECRETTOKEN';
        const out = redact('#EXTINF:2.000,live\n' + u);
        assert.ok(!out.includes('SECRETSIG') && !out.includes('SECRETTOKEN'), 'query string survived');
        assert.ok(!out.includes('CpUEveryLongOpaqueSignedSegmentNameThatExceedsThirtyTwoChars'),
            'long opaque segment was not tokenised');
        assert.ok(/\/v1\/segment\/R[0-9a-f]{8}\.ts/.test(out), 'token shape or extension lost: ' + out);
        // Host and path shape survive, since that is what makes a capture diagnosable.
        assert.ok(out.includes('video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/'), 'path shape lost');
    });

    check('redact: the same segment maps to the same token across polls', () => {
        const u = 'https://h.example.net/v1/segment/AnOpaqueSegmentNameLongerThanThirtyTwoCharacters.ts';
        const a = redact(u);
        const b = redact('#EXTINF:2.000,\n' + u);
        const tokA = (a.match(/R[0-9a-f]{8}/) || [])[0];
        const tokB = (b.match(/R[0-9a-f]{8}/) || [])[0];
        assert.ok(tokA && tokA === tokB, 'tokens must be stable so a capture reads as a sequence');
    });

    check('redact: tolerates non-string input', () => {
        for (const v of [null, undefined, 42, {}]) {
            assert.strictEqual(redact(v), '', 'non-string should redact to empty, got ' + typeof v);
        }
    });

    // Run it over the real capture: nothing long and opaque may survive.
    check('redact: no long opaque path segment survives the real fixture', () => {
        const fx = require('./fixtures/preroll-stitched-ad-2026-11-08.json');
        for (const poll of fx.mediaPolls) {
            const out = redact(poll);
            for (const line of out.split('\n')) {
                if (!/^https?:\/\//.test(line)) { continue; }
                assert.ok(!line.includes('?'), 'query string survived: ' + line);
                for (const seg of line.split('/').slice(3)) {
                    assert.ok(seg.length <= 32, 'long segment survived: ' + seg);
                }
            }
        }
    });

    // capturePlaylistPoll runs in the worker. Evaluate it with ONLY the worker's bindings: if it
    // ever reaches for something in main scope, this throws where the browser would too.
    // The retention rule is the whole usability of the flag: the first version capped the first
    // 40 polls from page load, so a midroll arriving minutes later was never captured.
    check('capture: a break is captured whenever it happens, with context either side', () => {
        const w = workerCapture();
        const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nhttps://h.example.net/clean.ts\n';
        const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n'
                 + '#EXTINF:2.000,\nhttps://h.example.net/ad.ts\n';
        // A long idle run first: nothing may be posted, or the cap is spent before the break.
        for (let i = 0; i < 200; i++) { w.capturePlaylistPoll('u', CLEAN, CLEAN); }
        assert.strictEqual(w.sent.length, 0, 'idle polls must not be posted');
        // Break starts: the preceding clean polls are flushed as context, then the ad poll.
        w.capturePlaylistPoll('u', AD, AD);
        assert.ok(w.sent.length >= 2, 'break start should flush clean context, got ' + w.sent.length);
        assert.strictEqual(w.sent[w.sent.length - 1].value.rawHasAds, true, 'last posted should be the ad poll');
        assert.strictEqual(w.sent[0].value.rawHasAds, false, 'context before the break should be clean');
        const atBreak = w.sent.length;
        // The break continues, then ends: a few trailing clean polls are kept, then it goes quiet.
        for (let i = 0; i < 5; i++) { w.capturePlaylistPoll('u', AD, AD); }
        for (let i = 0; i < 40; i++) { w.capturePlaylistPoll('u', CLEAN, CLEAN); }
        const total = w.sent.length;
        assert.ok(total > atBreak, 'the rest of the break should be posted');
        const trailingClean = w.sent.slice(atBreak).filter((m) => !m.value.rawHasAds).length;
        assert.ok(trailingClean >= 1 && trailingClean <= 8,
            'expected a few trailing clean polls, got ' + trailingClean);
        // And it must stop: 40 clean polls after the break must not all be posted.
        assert.ok(total < atBreak + 5 + 12, 'capture did not go quiet after the break: ' + total);
    });


    // A capture can have holes: the CSAI arm covers a window of polls around each ad request, so
    // a sparse request pattern leaves gaps, and the poll cap can truncate mid-break. `at` is the
    // only record of that, and the fixture builder dropped it -- presenting a gapped capture as a
    // run of consecutive polls, which is how a fixture locks in a premise that was never true.
    check('capture: each poll is timestamped and the fixture reports the largest gap', () => {
        const w = workerCapture();
        const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n'
                 + '#EXTINF:2.000,\nhttps://h.example.net/ad.ts\n';
        w.capturePlaylistPoll('u', AD, AD);
        const posted = w.sent[w.sent.length - 1].value;
        assert.ok(typeof posted.at === 'number' && posted.at > 0,
            'each captured poll must carry a timestamp, or a gap cannot be detected');
        for (const f of VAFT) {
            const src = read(f);
            assert.ok(src.includes('maxPollGapMs:'),
                f + ': the fixture must report the largest gap between captured polls');
            // Derived from `at`, not from the posted index: `n` counts posted polls and is
            // contiguous by construction, so it can never reveal a hole.
            assert.ok(/maxPollGapMs:[\s\S]{0,200}c\.at - cap\[i\]\.at/.test(src),
                f + ': the gap must be computed from the poll timestamps');
        }
    });

    check('capture: the variant URL is carried through, redacted', () => {
        const w = workerCapture();
        const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n'
                 + '#EXTINF:2.000,\nhttps://h.example.net/ad.ts\n';
        const signed = 'https://video-edge-x.hls.ttvnw.net/v1/playlist/'
                     + 'AnOpaqueSignedPlaylistNameWellOverThirtyTwoChars.m3u8?sig=SECRET&token=SECRET2';
        w.capturePlaylistPoll(signed, AD, AD);
        const posted = w.sent[w.sent.length - 1].value;
        assert.ok(posted.variantUrl, 'variantUrl not carried through (the url parameter was '
            + 'declared and ignored until v68.5.35)');
        assert.ok(!posted.variantUrl.includes('SECRET'), 'the signed query survived redaction');
        assert.ok(!posted.variantUrl.includes('AnOpaqueSignedPlaylistNameWellOverThirtyTwoChars'),
            'the opaque path segment was not tokenised');
        assert.strictEqual(new URL(posted.variantUrl).hostname, 'video-edge-x.hls.ttvnw.net', 'host shape lost');
    });

    check('capture: the posted-poll cap still bounds a very long break', () => {
        const w = workerCapture();
        const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n'
                 + '#EXTINF:2.000,\nhttps://h.example.net/ad.ts\n';
        for (let i = 0; i < 500; i++) { w.capturePlaylistPoll('u', AD, AD); }
        assert.ok(w.sent.length <= w.max, 'posted ' + w.sent.length + ' polls, cap is ' + w.max);
        assert.ok(w.sent.length >= 40, 'cap should still allow a usable capture, got ' + w.sent.length);
    });

    function workerCapture() {
        const names = ['declareOptions', 'hasAdTags', 'getMatchedAdSignifiers', 'createStreamInfo',
                       'stripAdSegments', 'redactPlaylistForCapture', 'capturePlaylistPoll',
                       'capturePostPoll', 'armCaptureForCsai'];
        const sent = [];
        const body = 'const console = { log: () => {} };\nconst __opts = {};\n'
            + names.map((n) => extractFunction(VAFT[0], n)).join('\n')
            + '\ndeclareOptions(__opts);'
            + '\nlet AdSignifiers = __opts.AdSignifiers, KnownNonAdSignifiers = __opts.KnownNonAdSignifiers,'
            + '\n    AdSegmentURLPatterns = __opts.AdSegmentURLPatterns, TwitchAdUrlRewriteRegex = __opts.TwitchAdUrlRewriteRegex,'
            + '\n    UriAttributeRegex = __opts.UriAttributeRegex, AdSegmentCache = __opts.AdSegmentCache,'
            + '\n    AllSegmentsAreAdSegments = __opts.AllSegmentsAreAdSegments,'
            + '\n    CaptureMaxPolls = __opts.CaptureMaxPolls, CaptureCount = __opts.CaptureCount,'
            + '\n    CaptureRecentClean = __opts.CaptureRecentClean,'
            + '\n    CaptureCleanContext = __opts.CaptureCleanContext,'
            + '\n    CaptureTrailing = __opts.CaptureTrailing;'
            + '\nlet CapturePlaylists = true;'
            + '\nreturn { capturePlaylistPoll, armCaptureForCsai, cache: AdSegmentCache,'
            + '\n         max: CaptureMaxPolls, setCapture: (v) => { CapturePlaylists = v; } };';
        const w = new Function('postMessage', body)((m) => sent.push(m));
        w.sent = sent;
        return w;
    }

    check('capture: the poll builder runs in worker scope and counts leaks correctly', () => {
        const src = read(VAFT[0]);
        const names = ['declareOptions', 'hasAdTags', 'getMatchedAdSignifiers', 'createStreamInfo',
                       'stripAdSegments', 'redactPlaylistForCapture', 'capturePlaylistPoll',
                       'capturePostPoll'];
        const sent = [];
        const body = 'const console = { log: () => {} };\nconst __opts = {};\n'
            + names.map((n) => extractFunction(VAFT[0], n)).join('\n')
            + '\ndeclareOptions(__opts);'
            + '\nlet AdSignifiers = __opts.AdSignifiers, KnownNonAdSignifiers = __opts.KnownNonAdSignifiers,'
            + '\n    AdSegmentURLPatterns = __opts.AdSegmentURLPatterns, TwitchAdUrlRewriteRegex = __opts.TwitchAdUrlRewriteRegex,'
            + '\n    UriAttributeRegex = __opts.UriAttributeRegex, AdSegmentCache = __opts.AdSegmentCache,'
            + '\n    AllSegmentsAreAdSegments = __opts.AllSegmentsAreAdSegments,'
            + '\n    CaptureMaxPolls = __opts.CaptureMaxPolls, CaptureCount = __opts.CaptureCount,'
            + '\n    CaptureRecentClean = __opts.CaptureRecentClean,'
            + '\n    CaptureCleanContext = __opts.CaptureCleanContext,'
            + '\n    CaptureTrailing = __opts.CaptureTrailing;'
            + '\nreturn { capturePlaylistPoll, cache: AdSegmentCache, max: CaptureMaxPolls };';
        const w = new Function('postMessage', body)((m) => sent.push(m));

        const adUrl = 'https://h.example.net/v1/segment/AnOpaqueAdSegmentNameLongerThanThirtyTwo.ts';
        const playlist = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXTINF:2.000,\n' + adUrl + '\n';
        // Uncached: the player would really fetch it, so it must count as leaked.
        w.capturePlaylistPoll('u', playlist, playlist);
        assert.strictEqual(sent.length, 1, 'nothing posted');
        assert.strictEqual(sent[0].key, 'CapturePlaylist');
        assert.strictEqual(sent[0].value.leakedAdSegments, 1, 'uncached ad segment should count as leaked');
        assert.strictEqual(sent[0].value.rawHasAds, true);
        assert.ok(!sent[0].value.raw.includes('AnOpaqueAdSegmentNameLongerThanThirtyTwo'),
            'the posted capture must already be redacted');
        // Cached: the fetch hook serves BLANK_MP4, so it is not a leak.
        w.cache.set(adUrl, Date.now());
        w.capturePlaylistPoll('u', playlist, playlist);
        assert.strictEqual(sent[1].value.leakedAdSegments, 0, 'cached ad segment is not a leak');
        assert.ok(w.max >= 1, 'CaptureMaxPolls should come from declareOptions');
    });
}

function realCapture() {
    const fx = require('./fixtures/preroll-stitched-ad-2026-11-08.json');
    const polls = fx.mediaPolls;

    check('capture: every poll is detected as an ad break', () => {
        const w = workerScope(VAFT[0]);
        assert.strictEqual(polls.length, 6, 'fixture should carry 6 polls');
        for (let i = 0; i < polls.length; i++) {
            assert.ok(w.hasAdTags(polls[i]), 'poll ' + (i + 1) + ' not detected');
        }
    });

    // The capture's ad URLs match no entry in AdSegmentURLPatterns, so detection here rests
    // entirely on the DATERANGE signifiers. Worth pinning: the URL patterns read like a primary
    // signal and contributed nothing to this real break.
    check('capture: detection comes from signifiers, not URL patterns', () => {
        const w = workerScope(VAFT[0]);
        const urls = polls[0].split('\n').filter((l) => l && !l.startsWith('#'));
        assert.ok(urls.length > 0, 'no segment URLs in the capture');
        // From the shipped declareOptions, not a copy: this suite's whole premise is that no
        // constant is duplicated here, and a new URL pattern must not leave this stale.
        const patterns = w.urlPatterns;
        assert.ok(Array.isArray(patterns) && patterns.length > 0, 'urlPatterns not exposed');
        for (const u of urls) {
            assert.ok(!patterns.some((pat) => u.includes(pat)),
                'this capture is not supposed to match a URL pattern: ' + u);
        }
        const tripped = w.signifiers.filter((sig) => polls[0].includes(sig));
        assert.deepStrictEqual(tripped, ['stitched-ad', 'twitch-stitched']);
    });

// The empirical basis for leaving those two signifiers dead. If Twitch ever emits CLASS first,
    // this fails and the signifiers above start matching -- which is the moment to re-read the
    // note there, because it changes behaviour rather than fixing it.
    check('capture: every DATERANGE in the capture puts ID before CLASS', () => {
        const lines = [];
        for (const poll of polls) {
            for (const l of poll.split('\n')) { if (l.startsWith('#EXT-X-DATERANGE')) { lines.push(l); } }
        }
        for (const l of (fx.master || '').split('\n')) {
            if (l.startsWith('#EXT-X-DATERANGE')) { lines.push(l); }
        }
        assert.ok(lines.length >= 40, 'expected the fixture to carry plenty of DATERANGEs, got ' + lines.length);
        const classFirst = lines.filter((l) => l.startsWith('#EXT-X-DATERANGE:CLASS='));
        assert.deepStrictEqual(classFirst, [],
            'a DATERANGE with CLASS first would make the anchored signifiers live: ' + classFirst[0]);
        // And the classes really are varied, so this is not one tag's quirk.
        const classes = new Set();
        for (const l of lines) { const m = l.match(/CLASS="([^"]+)"/); if (m) { classes.add(m[1]); } }
        assert.ok(classes.size >= 5, 'expected several DATERANGE classes, got ' + classes.size);
    });

    // v68.5.44 took twitch-maf-ad and twitch-trigger OUT of AdSignifiers and put them in
    // KnownNonAdSignifiers. Until then they sat in the ad list written as
    // 'EXT-X-DATERANGE:CLASS="..."', which never matched because Twitch emits ID= first -- so
    // they looked like harmless dead weight. The scan corpus showed they were not: twitch-trigger
    // is present on 4,664 of 4,664 real polls and twitch-maf-ad on 1,310 of the 4,603 clean ones,
    // so the day Twitch reordered those attributes hasAdTags would have gone permanently true and
    // vaft would have behaved as though a break never ends, for every user at once.
    //
    // The attribute-order fact is still worth watching, but it belongs in a test rather than in
    // production behaviour -- see 'fixtures: Twitch still writes ID= before CLASS=' below.
    check('signifiers: the markers seen outside ad breaks are not ad signifiers', () => {
        const w = workerScope(VAFT[0]);
        for (const cls of ['twitch-maf-ad', 'twitch-trigger']) {
            assert.ok(!w.signifiers.some((sig) => sig.includes(cls)),
                cls + ' is back in AdSignifiers. It is present outside ad breaks on real input '
                    + '(trigger on every poll measured), so matching it makes hasAdTags true '
                    + 'almost permanently -- read the Ad Signifiers note before re-adding it.');
            // Dead in BOTH attribute orders now, including the one the old entry was written for.
            for (const attrs of ['ID="z",CLASS="' + cls + '"', 'CLASS="' + cls + '",ID="z"']) {
                const pl = '#EXTM3U\n#EXT-X-DATERANGE:' + attrs + ',DURATION=15.0\n'
                         + '#EXTINF:2.000,live\nhttps://h.example.net/x.ts\n';
                assert.strictEqual(w.hasAdTags(pl), false,
                    cls + ' (' + attrs + ') now trips hasAdTags');
            }
        }
    });

    // Taking them OUT of AdSignifiers must not start logging them as "potential ad markers":
    // the candidate logger filters on EITHER list, which is why they moved rather than went.
    // Asserted through the log the user would actually see, not by inspecting the arrays.
    check('signifiers: neither marker is reported as a candidate ad marker', () => {
        for (const cls of ['twitch-maf-ad', 'twitch-trigger']) {
            const w = workerScope(VAFT[0]);
            assert.ok(w.knownNonAd.includes(cls),
                cls + ' is in neither signifier list. The candidate logger filters on both, so '
                    + 'it will now be reported as a potential new ad marker on every stream.');
            w.stripAdSegments('#EXTM3U\n#EXT-X-DATERANGE:ID="z",CLASS="' + cls + '",DURATION=15.0\n'
                            + '#EXTINF:2.000,live\nhttps://h.example.net/x.ts\n',
                              false, w.streamInfo());
            const noisy = w.logs.filter((m) => m.includes('not in AdSignifiers'));
            assert.deepStrictEqual(noisy, [],
                cls + ' is now logged as a candidate ad marker: ' + noisy.join(' | '));
        }
        // The logger must still fire for something genuinely unrecognised, or the assertion
        // above would pass simply because that diagnostic had stopped working.
        const w = workerScope(VAFT[0]);
        w.stripAdSegments('#EXTM3U\n#EXT-X-DATERANGE:ID="z",CLASS="twitch-brand-new",DURATION=1\n'
                        + '#EXTINF:2.000,live\nhttps://h.example.net/x.ts\n', false, w.streamInfo());
        assert.ok(w.logs.some((m) => m.includes('not in AdSignifiers')
                                  && m.includes('twitch-brand-new')),
            'the candidate-marker diagnostic no longer fires for an unknown class, so the checks '
          + 'above prove nothing');
    });

    // The strip path is order-independent, so marker REMOVAL is unaffected by the above.
    check('signifiers: marker removal still works on real attribute order', () => {
        const rm = load([extractFunction(VAFT[0], 'removeClientSideAdSlotMarkers')],
                        ['removeClientSideAdSlotMarkers'], QUIET).removeClientSideAdSlotMarkers;
        const pl = '#EXTM3U\n#EXT-X-DATERANGE:ID="z",CLASS="twitch-maf-ad",DURATION=15.0\n'
                 + '#EXTINF:2.000,live\nhttps://h.example.net/x.ts\n';
        const out = rm(pl);
        assert.ok(!out.includes('twitch-maf-ad'), 'the maf-ad marker must be stripped regardless of '
            + 'attribute order -- removal matches per line, unlike the signifier');
        assert.ok(out.includes('https://h.example.net/x.ts'), 'the live segment must survive');
    });

    check('capture: every ad segment is cached, across all six polls', () => {
        const w = workerScope(VAFT[0]);
        const si = w.streamInfo();
        let seen = 0;
        for (const poll of polls) {
            const out = w.stripAdSegments(poll, false, si);
            const urls = poll.split('\n').filter((l) => l && !l.startsWith('#'));
            seen = Math.max(seen, urls.length);
            for (const u of urls) {
                assert.ok(w.cache.has(u), 'ad segment not cached: ' + u.slice(-18));
            }
            // Retained on purpose — see the note above. If this ever fails because the lines were
            // "cleaned up", the player gets a renumbered playlist in the field.
            for (const u of urls) {
                assert.ok(out.includes(u), 'ad line was removed from the output: ' + u.slice(-18));
            }
        }
        assert.strictEqual(seen, 9, 'the window should grow to 9 segments by the last poll');
        assert.ok(si.IsStrippingAdSegments, 'should be stripping after a real all-ads break');
        assert.ok(si.NumStrippedAdSegments >= 9,
            'expected at least 9 stripped across the polls, got ' + si.NumStrippedAdSegments);
    });

    // The composite measure, using the fixture's own expect block. Mirrors how upstream computes
    // it: an output #EXTINF whose following URL is not in AdSegmentCache is media the player
    // would actually fetch and decode. A non-live segment that IS cached is served BLANK_MP4 by
    // the worker's fetch hook, so it is not a leak. Everything else here checks a component of
    // this; this checks the thing that matters.
    check('capture: no ad media leaks to the player, per the fixture expectation', () => {
        const w = workerScope(VAFT[0]);
        const si = w.streamInfo();
        assert.strictEqual(fx.expect.rawHasAds, true, 'fixture should declare the raw playlist ad-laden');
        for (let i = 0; i < polls.length; i++) {
            assert.ok(w.hasAdTags(polls[i]), 'poll ' + (i + 1) + ' not ad-laden');
            const out = w.stripAdSegments(polls[i], false, si).split('\n');
            let leaked = 0;
            for (let li = 0; li < out.length - 1; li++) {
                if (!out[li].startsWith('#EXTINF')) { continue; }
                const isLive = out[li].includes(',live');
                const url = out[li + 1];
                const patternMatch = w.urlPatterns.some((pat) => url.includes(pat));
                if ((!isLive || patternMatch) && !w.cache.has(url)) { leaked++; }
            }
            assert.strictEqual(leaked, fx.expect.leakedAdSegments,
                'poll ' + (i + 1) + ': ' + leaked + ' ad segment(s) would reach the player, expected '
                + fx.expect.leakedAdSegments);
        }
    });

    // The real discrimination test, and the one the synthetic playlists cannot do: the capture's
    // own non-ad DATERANGE lines, verbatim, with the two ad markers removed. A signifier change
    // that starts matching twitch-session / twitch-stream-source / twitch-ad-quartile / timestamp
    // would mark every live stream as an ad break — the PR #120 false-positive class.
    check('capture: the non-ad DATERANGE classes alone are not an ad break', () => {
        const w = workerScope(VAFT[0]);
        const keep = polls[0].split('\n').filter((l) =>
            !l.includes('CLASS="twitch-stitched-ad"') && !l.includes('CLASS="twitch-trigger"'));
        const clean = keep.join('\n');
        for (const cls of ['timestamp', 'twitch-session', 'twitch-stream-source', 'twitch-ad-quartile']) {
            assert.ok(clean.includes('CLASS="' + cls + '"'), 'lost ' + cls + ' from the fixture');
        }
        assert.strictEqual(w.hasAdTags(clean), false,
            'non-ad session/source/quartile/timestamp metadata read as an ad break');
    });
}

function hiddenPageGuards() {
    check('vaft: the wedge check skips a hidden page and drops its baseline', () => {
        for (const f of VAFT) {
            const src = read(f);
            const i = src.indexOf('const wedgeHidden = isDocumentHidden()');
            assert.ok(i > 0, f + ': wedge hidden guard present');
            // PiP genuinely presents frames, so it must stay evaluable.
            const guard = src.slice(i, i + 220);
            assert.ok(guard.includes('document.pictureInPictureElement'),
                f + ': the wedge guard must exempt Picture-in-Picture');
            // The reset is what stops the skip merely relocating the false positive to the
            // first visible tick.
            const branch = src.slice(i, src.indexOf('} else if (!DisablePostBreakWedge', i));
            assert.ok(branch.includes('playerBufferState.wedgeLastTime = -1;')
                   && branch.includes('playerBufferState.wedgeLastFrames = -1;'),
                f + ': the hidden branch must drop the frame baseline');
            // The skip has to come before the budget decrement, or hidden ticks burn the 40 evals.
            assert.ok(i < src.indexOf('playerBufferState.wedgeEvalsRemaining--'),
                f + ': the hidden skip must precede the eval-budget decrement');
        }
    });

    check('vaft: the position-jump detector skips a hidden page', () => {
        for (const f of VAFT) {
            const src = read(f);
            // The guard is a preceding branch, not a term in the comparison — asserting on the
            // comparison line alone went stale the moment the staleness branch was added.
            const cmp = src.indexOf('position - playerBufferState.position > 5');
            assert.ok(cmp > 0, f + ': position-jump comparison found');
            const before = src.slice(Math.max(0, cmp - 1600), cmp);
            assert.ok(before.includes('if (isDocumentHidden()) {'),
                f + ': the position-jump detector must be gated on visibility');
        }
    });

    // Skipping while hidden is only half of it: position is rewritten every tick, so without a
    // staleness flag the first visible tick compares the whole hidden span and fires once on
    // return. The wedge check needed the same treatment for its frame baseline.
    check('vaft: the position-jump baseline is invalidated across a hidden span', () => {
        for (const f of VAFT) {
            const src = read(f);
            assert.ok(src.includes('positionBaselineStale: false,'),
                f + ': positionBaselineStale must be declared with the rest of playerBufferState');
            const i = src.indexOf('playerBufferState.positionBaselineStale = true;');
            const j = src.indexOf('playerBufferState.positionBaselineStale = false;');
            assert.ok(i > 0 && j > i, f + ': the flag must be set while hidden and cleared after');
            // Assert the branch is actually reachable, not merely present: a mutation that
            // replaced this condition with `false` passed the structural checks above.
            assert.ok(src.includes('} else if (playerBufferState.positionBaselineStale) {'),
                f + ': the stale-baseline branch must be gated on the flag itself');
            // The cleared branch must come BEFORE the comparison, or the stale delta is used.
            const cmp = src.indexOf('position - playerBufferState.position > 5', j);
            assert.ok(cmp > j, f + ': the stale-baseline branch must precede the comparison');
        }
    });

    check('vaft: both guards read visibility through the shared reader', () => {
        for (const f of VAFT) {
            const src = read(f);
            // Not document.hidden: FFZ redefines it (#245), and these guards decide whether to
            // hard reload. A lying getter here would restore the exact bug being fixed.
            assert.ok(!/wedgeHidden = document\.hidden/.test(src), f + ': wedge guard uses isDocumentHidden()');
            assert.ok(!/if \(!document\.hidden && playerBufferState\.position/.test(src),
                f + ': position-jump guard uses isDocumentHidden()');
        }
    });
}

// CLAUDE.md states the createStreamInfo field counts. An unenforced number in documentation
// rots: the vaft figure was 4 short and the video-swap-new figure 1 short by the time anyone
// checked, and the vsn one had drifted before today. Either the number is enforced or it should
// not be written down.
// ---------------------------------------------------------------------------
// Worker-blob closure. THE bug class this repo warns about first, and v68.5.34 shipped it: five
// functions were called from worker-scope code while absent from the blob's ${fn.toString()} list,
// so the first ad-laden poll threw ReferenceError inside processM3U8, the player received no
// playlist, and the user got a loading screen and Twitch error #2000. The IVS WASM traps in that
// log were downstream of our own broken fetch hook.
//
// Nothing caught it: acorn parses the file fine (the identifiers are valid), and test-shipped.js
// builds its own scopes with explicit extractFunction lists, so it never checked what the BLOB
// contains. This computes the transitive closure instead — every function reachable from a
// serialized function must itself be serialized.
// The blob template literal, from its opening backtick to the line that closes it. vaft ends it
// with `; at 16 spaces and video-swap-new with a bare backtick at 17, so match a line that is only
// a backtick and an optional semicolon. Shared: two checks read it, and a second copy would be
// free to drift from the first.
const blobBody = (src) => {
    const i = src.indexOf('const newBlobStr = `');
    if (i === -1) { return ''; }
    const m = /^[ \t]*`;?[ \t]*$/m.exec(src.slice(i));
    return m ? src.slice(i, i + m.index) : '';
};

function workerBlobClosure() {
    const declaredNames = (src) => {
        const out = [];
        const re = /^    (?:async )?function ([A-Za-z_][A-Za-z0-9_]*)\(/gm;
        let m;
        while ((m = re.exec(src)) !== null) { out.push(m[1]); }
        return out;
    };
    const blobList = (src) => {
        const out = [];
        const re = /\$\{([A-Za-z_][A-Za-z0-9_]*)\.toString\(\)\}/g;
        let m;
        while ((m = re.exec(src)) !== null) { out.push(m[1]); }
        return out;
    };

    for (const f of VAFT.concat(VSN)) {
        check(f + ': every function reachable from the worker blob is serialized into it', () => {
            const src = read(f);
            const declared = new Set(declaredNames(src));
            const listed = blobList(src);
            assert.ok(listed.length > 5, f + ': blob function list not found (' + listed.length + ')');
            const inBlob = new Set(listed);
            const missing = [];
            // The blob's own inline body is JavaScript too: the injected assignments, the
            // main->worker message handler and the trailing eval. A top-level function called
            // from there has to be serialized exactly like one called from a serialized
            // function, but the seeds below came only from the ${fn.toString()} list, so nothing
            // ever looked at it. v68.5.38's ArmCapture handler calls armCaptureForCsai from the
            // inline body: deleting its blob entry left every assertion in this file green, and
            // would have thrown ReferenceError in the worker on the session's first CSAI ad
            // request -- the v68.5.34 failure exactly, in the one place still unguarded.
            const inlineBody = blobBody(src);
            assert.ok(inlineBody.length > 500, f + ': blob inline body not found');
            const inlineCalls = (inlineBody.match(/\b[A-Za-z_][A-Za-z0-9_]*\b(?=\s*\()/g) || [])
                .filter((id) => declared.has(id));
            for (const id of new Set(inlineCalls)) {
                if (!inBlob.has(id)) { missing.push('(blob inline body) -> ' + id); }
            }
            // Breadth-first, so one run names everything missing rather than one link per run:
            // a function reached only through another missing one still gets reported.
            const seeds = listed.concat(inlineCalls);
            const queue = seeds.slice();
            const seen = new Set(seeds);
            while (queue.length) {
                const name = queue.shift();
                let body;
                try { body = extractFunction(f, name); } catch { continue; }
                // Identifiers this function calls that are themselves top-level functions here.
                // Anything not in the blob is a ReferenceError at playlist time — invisible to
                // acorn and to every other test in this file.
                const ids = body.match(/\b[A-Za-z_][A-Za-z0-9_]*\b(?=\s*\()/g) || [];
                for (const id of new Set(ids)) {
                    if (id === name || !declared.has(id)) { continue; }
                    if (!inBlob.has(id)) { missing.push(name + ' -> ' + id); }
                    if (!seen.has(id)) { seen.add(id); queue.push(id); }
                }
            }
            assert.deepStrictEqual(missing, [],
                f + ': called from the worker but not serialized into the blob — '
                  + missing.join(', '));
        });
    }
}

// The blob is assembled by concatenating these functions' source. Evaluate that concatenation:
// it proves the set is syntactically valid as a unit and that every name resolves, which the
// text-level closure check above cannot see. Nothing had ever evaluated the blob.
function workerBlobEvaluates() {
    for (const f of VAFT.concat(VSN)) {
        check(f + ': the blob function set evaluates and every name resolves', () => {
            const src = read(f);
            const listed = [...src.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\.toString\(\)\}/g)]
                .map((m) => m[1]);
            assert.ok(listed.length > 5, f + ': blob function list not found');
            const bodies = listed.map((n) => extractFunction(f, n)).join('\n');
            const probe = new Function('self', 'postMessage', 'Response', 'Request', 'Headers',
                                       'location', 'console',
                bodies + '\nreturn {' + listed.map((n) => n + ": typeof " + n).join(', ') + '};');
            const kinds = probe({}, () => {}, class {}, class {}, class {}, { href: '' },
                                { log: () => {} });
            const bad = Object.entries(kinds).filter(([, v]) => v !== 'function').map(([k]) => k);
            assert.deepStrictEqual(bad, [], f + ': not resolving as functions in the blob: ' + bad);
        });
    }
}

// The other half of the same rule, which the closure check does not cover: a serialized function
// must not reach for a top-level CONST or LET either. Those are not in the worker's scope, and
// the failure is the same ReferenceError at playlist time.
function workerBlobVariables() {
    for (const f of VAFT.concat(VSN)) {
        check(f + ': no serialized function reads a main-scope const or let', () => {
            const src = read(f);
            const listed = [...src.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\.toString\(\)\}/g)]
                .map((m) => m[1]);
            // Top-level declarations only — 4-space indent, i.e. outside any function body.
            const topLevel = [...src.matchAll(/^    (?:const|let) ([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)]
                .map((m) => m[1]);
            const offenders = [];
            for (const name of listed) {
                let body;
                try { body = extractFunction(f, name); } catch { continue; }
                for (const v of new Set(topLevel)) {
                    if (!new RegExp('\\b' + v + '\\b').test(body)) { continue; }
                    // A same-named local shadows it, so that is not an outer-scope read.
                    if (new RegExp('(?:const|let|var)\\s+' + v + '\\b').test(body)) { continue; }
                    if (new RegExp('\\(\\s*(?:[A-Za-z0-9_,\\s]*,)?\\s*' + v + '\\b').test(body)) { continue; }
                    offenders.push(name + ' -> ' + v);
                }
            }
            assert.deepStrictEqual(offenders, [],
                f + ': serialized functions reading main-scope variables: ' + offenders.join(', '));
        });
    }
}

function streamInfoFieldCounts() {
    check('createStreamInfo: the field counts in CLAUDE.md are correct', () => {
        const doc = read('CLAUDE.md');
        const m = doc.match(/declares all fields up-front \((\d+) fields vaft, (\d+) fields video-swap-new/);
        assert.ok(m, 'CLAUDE.md no longer states the field counts in the expected form');
        const counted = (f) => (extractFunction(f, 'createStreamInfo')
            .match(/^\s{12}[A-Za-z_][A-Za-z0-9_]*:/gm) || []).length;
        assert.strictEqual(counted(VAFT[0]), Number(m[1]),
            'vaft createStreamInfo has ' + counted(VAFT[0]) + ' fields; CLAUDE.md says ' + m[1]);
        assert.strictEqual(counted(VSN[0]), Number(m[2]),
            'video-swap-new createStreamInfo has ' + counted(VSN[0]) + ' fields; CLAUDE.md says ' + m[2]);
    });

    // A field line carrying two '//' markers means an insertion split an existing trailing
    // comment off its own field and glued it to the new one. That happened while adding
    // AdDeclaredStarts: the anchor matched the PREFIX of 'AdDetectEdgeAt: 0,// The playlist's
    // leading edge...', so the new field absorbed that line's documentation. Unique-match is not
    // the same as correct-placement, and grep -c reported 1 because the anchor was a substring.
    check('createStreamInfo: no field declaration carries two comments', () => {
        for (const f of VAFT.concat(VSN)) {
            const t = extractFunction(f, 'createStreamInfo');
            for (const line of t.split('\n')) {
                if (!/^\s{12}[A-Za-z_][A-Za-z0-9_]*:/.test(line)) { continue; }
                const marks = (line.match(/\/\//g) || []).length;
                assert.ok(marks <= 1,
                    f + ': two comments glued onto one field \u2014 an insertion split a trailing '
                      + 'comment off its own field: ' + line.trim());
            }
        }
    });

    check('createStreamInfo: the new tail fields exist in every vaft file', () => {
        for (const f of VAFT) {
            const t = extractFunction(f, 'createStreamInfo');
            assert.ok(t.includes('AdDeclaredEndAt: 0'), f + ': AdDeclaredEndAt not declared up-front');
            assert.ok(t.includes('AdDetectEdgeAt: 0'), f + ': AdDetectEdgeAt not declared up-front');
            assert.ok(t.includes('AdDeclaredStarts: new Set()'), f + ': AdDeclaredStarts not declared up-front');
        }
    });

    // A pod's DATERANGEs are disclosed one ad at a time, so the declared end can describe part of
    // the pod. A field log (channel aspen, 2026-12-02) reported 'tail: 34.0s past declared ad end'
    // for a 3-ad pod with 1 ad ever marked and an 88.0s break: the tail was the unmarked ads, and
    // the bare number reads as an overrun on our side.
    check('tail: a partial pod qualifies the tail rather than asserting an overrun', () => {
        for (const f of VAFT) {
            const src = read(f);
            // Freed with the rest of the per-break state, after the tail log has read it.
            const clearAt = src.indexOf('streamInfo.AdDeclaredStarts?.clear?.()');
            assert.ok(clearAt > 0, f + ': the disclosed-ad set must be cleared at break end');
            // The ordering is the correctness property, not a style preference: clearing before
            // the log reads .size would make the qualification silently never fire.
            const logAt = src.indexOf("'[AD DEBUG] Finished blocking ads");
            assert.ok(logAt > 0, f + ': the break-teardown log was not found');
            assert.ok(logAt < clearAt,
                f + ': the tail log must read the disclosed-ad set before it is cleared');
            // A UNION across polls. Counting one window -- or taking the max of those counts --
            // reads 1 on every poll of a healthy multi-ad pod, because Twitch surfaces one ad per
            // poll, which is the very reason the declared end is refreshed. The first cut of this
            // feature did exactly that and would have printed 'only 1 of 3 pod ads ever marked'
            // on every correctly tracked pod.
            assert.ok(src.includes('streamInfo.AdDeclaredStarts.add(s)'),
                f + ': the disclosed ads must be unioned across polls, not counted per window');
            assert.ok(!src.includes('declaredNow.ads >'),
                f + ': a per-window ad count must not drive the tail qualification');
            // The qualification belongs on the tail line: that is the number a reader acts on,
            // and the detect line's own '(N marked in window)' is far away in a real log.
            const i = src.indexOf("'s after it'");
            assert.ok(i > 0, f + ': the tail detect-to-end branch was not found');
            const j = src.indexOf('pod ads ever marked', i);
            // A loose bound only: it checks the fallback still lives in the tail-note block
            // rather than drifting elsewhere. The ordering assertions below are the real ones.
            assert.ok(j > i && j - i < 4500,
                f + ': the qualification must be appended to the tail note');
            // And it is now the FALLBACK: when Twitch declares a pod end, the tail is measured
            // against that instead, because the marked-ads end covers a fraction of the pod.
            // The label is chosen by the ternary, so assert that rather than a baked string.
            assert.ok(src.includes("const endLabel = havePod ? 'declared pod end' : 'declared ad end';"),
                f + ': the pod end must be preferred over the marked-ads end');
            assert.ok(src.includes('const havePod = streamInfo.AdPodEndAt > 0;'),
                f + ': the pod tail must be gated on a pod end actually being known');
            // Pin the arithmetic, not just the label. Swapping in AdDeclaredEndAt here would
            // print 'past declared POD end' over a number measured from the marked ads -- the
            // exact mislabelling this change exists to remove, and every other assertion in this
            // test passes with that swap in place.
            // The reference end feeds BOTH the tail and the detect-to-end figure, so one
            // assertion covers the arithmetic of both.
            // The reference end is now chosen by running the shipped block (tailReferenceEnd),
            // which pins the arithmetic on real values; here, only that the choice exists.
            assert.ok(src.includes('const refEnd = podFullyMarked ? Math.max(streamInfo.AdPodEndAt, streamInfo.AdDeclaredEndAt)'),
                f + ': the tail must be measured from the pod end when there is one');
            assert.ok(src.includes('const tailSec = (endEdge - refEnd) / 1000;'),
                f + ': the tail must come from the reference end');
            // Dropping this is what the first cut of v68.5.42 did: it rebuilt tailNote in the
            // pod branch and lost the detection figure on every break with a pod end.
            assert.ok(src.includes('const detectToEndSec = (refEnd - streamInfo.AdDetectEdgeAt) / 1000;'),
                f + ': the detection figure must survive and use the same reference end');
            assert.ok(/detected ' \+ detectToEndSec/.test(src),
                f + ': the detection figure must still be printed');
            // And the parenthetical that contrasts the two must use the marked-ads end.
            assert.ok(src.includes('const markedSec = (endEdge - streamInfo.AdDeclaredEndAt) / 1000;'),
                f + ': the contrast figure must come from the marked-ads end');
            // It must be conditional. Printing it unconditionally would be the same defect in
            // the other direction, claiming a partial pod on a fully marked one.
            assert.ok(src.includes('const partial = (streamInfo.PodLength || 0) > markedAds;'),
                f + ': the qualification must only fire when the pod was partially marked');
            // Guarded on `partial` in both branches: unconditionally claiming the marked-ads end
            // misleads is false on a one-ad pod, where it IS the pod end.
            assert.ok(src.includes('if (partial) {'), f + ': the contrast must be conditional');
            assert.ok(src.includes('} else if (markedAds > 0 && partial) {'),
                f + ': the no-pod-end fallback must also be conditional');
        }
    });
}

// ---------------------------------------------------------------------------
// tools/fixture-from-polls.js builds a fixture from playlists captured by hand in DevTools, so a
// fixture no longer depends on the in-page capture flag working. The property that matters is
// that it reuses the SHIPPED worker functions: a second copy of the redaction rules is the one
// thing it must never contain, because a capture exists to be pasted into a public issue.

// fs.mkdtempSync fails with ENOENT when os.tmpdir() points at a path that does not exist -- which
// happens on sandboxed runners whose TMP sits inside a per-process package tree the OS never
// creates (three of the tool tests below died exactly this way on Windows, while every real
// assertion in them passed). The scratch location is incidental to what those tests pin, so
// materialise TMP when missing instead of failing; where TMP already exists this is one stat per
// call and changes nothing.
function scratchDir(prefix) {
    const os = require('os'), fs = require('fs'), path = require('path');
    if (!fs.existsSync(os.tmpdir())) fs.mkdirSync(os.tmpdir(), { recursive: true });
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fixtureTool() {
    console.log('--- fixture tool: tools/fixture-from-polls.js ---');
    const tool = require('../tools/fixture-from-polls.js');
    const fx = require('./fixtures/preroll-stitched-ad-2026-11-08.json');

    // The strongest check available: rebuild the committed fixture from its own playlists and
    // require the same `expect`. That is the end-to-end question -- would the player fetch real
    // ad media -- so agreement means the offline path reproduces the in-page one on a real break.
    check('tool: rebuilding the real fixture reproduces its expect block', () => {
        const built = tool.build(fx.mediaPolls.map((t) => ({ text: t, at: null, url: '' })));
        assert.deepStrictEqual(built.expect, fx.expect);
        assert.strictEqual(built.polls, fx.mediaPolls.length);
        assert.strictEqual(built.pollsWithAds, fx.mediaPolls.length);
        assert.strictEqual(built.trigger, 'ssai');
    });

    // Redaction has to be idempotent, or re-running the tool on an already-redacted capture would
    // mangle it -- and the committed fixtures are all already redacted.
    check('tool: redaction is idempotent on an already-redacted capture', () => {
        const built = tool.build(fx.mediaPolls.map((t) => ({ text: t, at: null, url: '' })));
        assert.deepStrictEqual(built.mediaPolls, fx.mediaPolls);
    });

    // The master is what getStreamUrlForResolution, the codec-family tiering and the VIDEO-group
    // name matching read, and no capture had ever carried one: the in-page flag cannot see it,
    // since usher is fetched before the worker's m3u8 hook is in play. With --master the whole
    // committed fixture is reproducible from its own inputs, master included.
    check('tool: --master reproduces the real fixture whole, master included', () => {
        const built = tool.build(fx.mediaPolls.map((t) => ({ text: t, at: null, url: '' })), fx.master);
        assert.ok(fx.master && fx.master.includes('#EXT-X-STREAM-INF'),
            'the bundled fixture should carry a master');
        assert.strictEqual(built.master, fx.master, 'master not reproduced byte-for-byte');
        assert.deepStrictEqual(built.expect, fx.expect);
        assert.deepStrictEqual(built.mediaPolls, fx.mediaPolls);
    });

    // Redaction must not touch what the variant-selection code reads, or a real master is useless
    // as a fixture. It must still strip the session identifiers and the signed variant URLs.
    check('tool: redacting a master keeps the attributes selection depends on', () => {
        const built = tool.build([{ text: fx.mediaPolls[0], at: null, url: '' }], fx.master);
        for (const attr of ['RESOLUTION=', 'CODECS=', 'FRAME-RATE=', 'VIDEO=', 'GROUP-ID=']) {
            assert.ok(built.master.includes(attr), 'master lost ' + attr + ' to redaction');
        }
        const dirty = fx.master.replace('USER-IP="0.0.0.0"', 'USER-IP="203.0.113.9"');
        const out = tool.build([{ text: fx.mediaPolls[0], at: null, url: '' }], dirty).master;
        assert.ok(!out.includes('203.0.113.9'), 'a master is not being redacted');
        assert.ok(out.includes('CODECS='), 'redaction removed CODECS from a fresh master');
    });

    check('tool: the master field is omitted, not emptied, when there is none', () => {
        const built = tool.build([{ text: fx.mediaPolls[0], at: null, url: '' }]);
        // master: '' would read as a master that listed no variants.
        assert.ok(!('master' in built), 'an absent master must not appear as a key');
    });

    check('tool: a media playlist is not a master, and vice versa', () => {
        assert.strictEqual(tool.isMasterPlaylist(fx.mediaPolls[0]), false);
        assert.strictEqual(tool.isMasterPlaylist(fx.master), true);
        assert.strictEqual(tool.isMediaPlaylist(fx.master), false);
        assert.strictEqual(tool.isMasterPlaylist(undefined), false);
    });

    check('tool: --har and poll files together are refused', () => {
        assert.throws(() => tool.parseArgs(['a.m3u8', '--har', 'c.har']), /not both/);
        const ok = tool.parseArgs(['--har', 'c.har', '--master', 'm.m3u8']);
        assert.strictEqual(ok.har, 'c.har');
        assert.strictEqual(ok.master, 'm.m3u8');
        assert.deepStrictEqual(ok.files, []);
    });

check('tool: capturedAt is the capture date, not the date the tool ran', () => {
        const at = Date.parse('2026-11-08T19:09:57.000Z');
        const built = tool.build([{ text: fx.mediaPolls[0], at: at, url: '' }]);
        assert.strictEqual(built.capturedAt, '2026-11-08',
            'a timestamped capture must be dated from the capture, not from today');
        // Raw files carry no timestamp, so today is the only answer available.
        const noTime = tool.build([{ text: fx.mediaPolls[0], at: null, url: '' }]);
        assert.strictEqual(noTime.capturedAt, new Date().toISOString().slice(0, 10));
    });

    // A playlist served from a path without '.m3u8' must still be found. The master is the input
    // the in-page flag can never supply, so dropping it on a URL guess is the worst case.
    check('tool: a HAR playlist is found by media type, not only by URL', () => {
        const fs = require('fs'), path = require('path');
        const har = { log: { entries: [
            { startedDateTime: '2026-12-02T10:00:00.000Z',
              request: { url: 'https://x/api/channel/hls/chan' },
              response: { content: { mimeType: 'application/vnd.apple.mpegurl',
                  text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://x/v\n' } } },
            { startedDateTime: '2026-12-02T10:00:02.000Z',
              request: { url: 'https://x/playlist/abc' },
              response: { content: { mimeType: 'application/x-mpegURL',
                  text: '#EXTM3U\n#EXTINF:2.000,live\nhttps://x/s.ts\n' } } }
        ] } };
        const f = path.join(scratchDir('tas-mime-'), 'c.har');
        fs.writeFileSync(f, JSON.stringify(har));
        try {
            const out = tool.readHar(f);
            assert.strictEqual(out.polls.length, 1, 'media playlist not found by mime type');
            assert.ok(out.master && out.master.includes('#EXT-X-STREAM-INF'),
                'master not found by mime type \u2014 its URL carries no .m3u8');
        } finally { fs.rmSync(path.dirname(f), { recursive: true, force: true }); }
    });

// Waiting ten minutes for a midroll at source quality puts ~450MB of video in the log, which
    // base64 inflates past V8's ~537MB string ceiling -- so the recommended workflow could hand
    // the tool a HAR it cannot read, failing with an opaque V8 error about string length.
// A 15-minute capture holds ~1400 polls across several rotating variant URLs. Feeding all of
    // them in yields a fixture tens of megabytes wide that cannot be committed, so the documented
    // workflow dead-ended until --break existed: the midroll fixture was trimmed by hand.
    check('tool: --break narrows a long capture to one variant around the break', () => {
        const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n'
                 + '#EXTINF:2.000,\nhttps://h.example.net/ad.ts\n';
        const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nhttps://h.example.net/clean.ts\n';
        // A and B INTERLEAVED, as a real capture has them: several variants are polled in the
        // same window. Appending B after A instead would let a spliced window pass this test,
        // which is exactly what the first version of it did.
        const polls = [];
        const pushA = (t, at) => polls.push({ text: t, at: at, url: 'A' });
        for (let i = 0; i < 76; i++) {
            // One A poll then one B poll, so any window that ignores the URL picks up both.
            if (i < 40) { pushA(CLEAN, i); } else if (i < 46) { pushA(AD, i); } else { pushA(CLEAN, i); }
            polls.push({ text: CLEAN, at: i, url: 'B' });
        }
        const w = tool.breakWindow(polls, 3, 12);
        assert.ok(w.every((p) => p.url === 'A'), 'the window must come from a single variant');
        assert.strictEqual(w.filter((p) => p.text.includes('twitch-stitched-ad')).length, 6,
            'every ad-laden poll must be kept');
        assert.strictEqual(w.length, 3 + 6 + 12, 'expected lead-in + break + trailing, got ' + w.length);
        assert.ok(!w[0].text.includes('twitch-stitched-ad'), 'the window should start clean');
        // It must detect via the shipped hasAdTags, not a copied marker string, or a new
        // signifier would leave this trimming blind to a break the script itself detects.
        assert.ok(read('tools/fixture-from-polls.js').includes('detectScope.hasAdTags(p.text)'),
            'breakWindow must use the shipped detector, not a literal');
    });

    check('tool: --break leaves a capture with no break alone', () => {
        const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nhttps://h.example.net/clean.ts\n';
        const polls = [{ text: CLEAN, at: 1, url: 'A' }, { text: CLEAN, at: 2, url: 'A' }];
        assert.strictEqual(tool.breakWindow(polls, 3, 12).length, 2,
            'with no ad-laden poll there is no window to choose, so nothing is dropped');
    });

    // A HAR can hold two playback sessions with different breaks: a 35-minute scan (2026-12-03)
    // also caught short 360p-only side sessions carrying their own ad pod. The first ad-laden poll
    // used to choose the variant, which there was an 18s side session, not the 55-poll break.
    // Synthetic URLs that end alike, as Twitch's signed paths do.
    const SIDE = 'https://aps21.example.net/v1/playlist/SideToken000EndsAlike.m3u8';
    const MAIN = 'https://aps21.example.net/v1/playlist/MainToken111EndsAlike.m3u8';
    const OTHER = 'https://aps22.example.net/v1/playlist/OtherTok222EndsAlike.m3u8';
    const twoSessions = () => {
        const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION=30.0\n#EXTINF:2.000,DCM|1\nhttps://h.example.net/ad.ts\n';
        const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nhttps://h.example.net/clean.ts\n';
        const polls = [];
        for (let i = 0; i < 60; i++) {
            polls.push({ text: i >= 30 && i < 50 ? AD : CLEAN, at: i * 2000, url: MAIN });
            if (i >= 5 && i < 11) { polls.push({ text: AD, at: i * 2000 + 1, url: SIDE }); }
            if (i >= 30 && i < 40) { polls.push({ text: AD, at: i * 2000 + 2, url: OTHER }); }
        }
        return polls;
    };
    check('tool: --break keeps the variant with the most ad-laden polls, not the first', () => {
        const w = tool.breakWindow(twoSessions(), 3, 12);
        assert.ok(w.every((p) => p.url === MAIN), 'kept ' + [...new Set(w.map((p) => p.url))].join(','));
        assert.strictEqual(w.filter((p) => p.text.includes('twitch-stitched-ad')).length, 20);
        assert.deepStrictEqual(tool.breakCandidates(twoSessions()).map((c) => c.adPolls), [20, 10, 6]);
    });
    check('tool: --break groups a variant by URL path, so a per-poll query cannot split it', () => {
        const polls = twoSessions().map((p, i) => (p.url === SIDE ? Object.assign({}, p, { url: SIDE + '?n=' + i }) : p));
        assert.deepStrictEqual(tool.breakCandidates(polls).map((c) => c.adPolls), [20, 10, 6]);
        assert.strictEqual(tool.breakWindow(polls, 3, 12, tool.variantLabel(SIDE)).filter((p) => p.text.includes('twitch-stitched-ad')).length, 6);
    });
    check('tool: --variant picks by printed label or path part, and refuses an ambiguous match', () => {
        const polls = twoSessions();
        assert.strictEqual(tool.variantLabel(SIDE), 'aps21/SideToken000');
        assert.ok(tool.breakWindow(polls, 3, 12, tool.variantLabel(SIDE)).every((p) => p.url === SIDE));
        assert.ok(tool.breakWindow(polls, 3, 12, 'OtherTok').every((p) => p.url === OTHER));
        // The shared ending matches all three; a suffix rule would have silently chosen one.
        assert.throws(() => tool.breakWindow(polls, 3, 12, 'EndsAlike.m3u8'), /3 ad-laden variants match/);
        assert.throws(() => tool.breakWindow(polls, 3, 12, 'nope'), /no ad-laden variant matches/);
        assert.throws(() => tool.parseArgs(['--har', 'c.har', '--variant', 'x']), /only applies with --break/);
        assert.strictEqual(tool.parseArgs(['--break', '--har', 'c.har', '--variant', 'x']).variant, 'x');
    });
    check('tool: the master is the one listing the kept variant, not merely the latest before it', () => {
        const mMain = { at: 0, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\n' + MAIN + '?sig=a\n' };
        // Fetched later, still before the break, listing only the side session's variant.
        const mSide = { at: 9000, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n' + SIDE + '\n' };
        const w = tool.breakWindow(twoSessions(), 3, 12);
        assert.strictEqual(tool.pickMaster([mMain, mSide], w), mMain.text, 'paired with a master that never listed it');
        // Nothing lists the variant: the time rule decides, as before.
        assert.strictEqual(tool.pickMaster([mMain, mSide], [{ text: '', at: 60000, url: OTHER }]), mSide.text);
        assert.strictEqual(tool.pickMaster([], w), null);
        assert.ok(read('tools/fixture-from-polls.js').includes('master = pickMaster(har.masters, polls);'),
            '--break must re-pair the master with the window it kept');
    });

// --time=40m exists because a positional 2400 invites an off-by-60, and a unit bug would
    // silently turn a 40-minute scan into a 40-second one. The capture script guards its CLI
    // behind require.main so this is importable at all; it used to start a capture on require.
// A capture that collects NOTHING is a broken CDP attachment, not a quiet channel, and the
    // two looked identical until the end. Observed live: one instance of a five-way 40-minute
    // scan captured zero playlists while its browser played at readyState 4 and currentTime
    // 1790s, and said nothing for thirty minutes.
    check('tool: a capture that sees nothing says so, rather than reading as a quiet channel', () => {
        const src = read('tools/capture-har.js');
        assert.ok(/WARNING: 60s and no playlists at all/.test(src),
            'total silence must be reported while there is still time to restart');
        // Pin the CONDITIONS, not just the messages. Replacing either guard with `false` leaves
        // every message string in the source, so a text-only check passes while the feature is
        // dead -- which is exactly what the first version of this test did.
        // Thresholds, not zero-checks: the observed failure captured THREE playlists and then
        // went silent for forty minutes, so `=== 0` would have waved it through.
        assert.ok(src.includes('entries.length < 10 && Date.now() - startedAt > 60000'),
            'the silence warning must trigger on a low rate, not only on zero');
        assert.ok(src.includes('if (entries.length < 20 && SECONDS > 120) {'),
            'a near-empty capture must be reported, not only a completely empty one');
        assert.ok(/FAILED: only ' \+ entries\.length \+ ' playlists in /.test(src),
            'a near-empty run must be distinguished from a run with no ad break, and must cite'
          + ' the count so the reader can see how far below ~2/s it fell');
        // The no-break message must state the playlist count, so "the hooks worked" is evidenced
        // rather than assumed.
        assert.ok(/no ad break in this window, but ' \+ entries\.length/.test(src),
            'the no-break message must cite how many playlists were captured');
        // And it must name the cause, since the fix is specific: worker targets carry the m3u8s.
        assert.ok(/Network must be enabled[\s\S]{0,40}every target/.test(src),
            'the warning should name the per-target Network attachment as the likely cause');
    });

// The output file moved when --time consumed the window argument, so it fell back to
    // 'capture.har' and the five-channel command in DEBUG.md had every capture overwriting one
    // file. Inline argument handling hid that; it is a pure function now, so it can be checked.
    check('tool: the output file survives --time and --port', () => {
        const src = read('tools/capture-har.js');
        const i = src.indexOf('function parseWindow(v) {');
        const j = src.indexOf('function parseCli(argv) {');
        const k = src.indexOf('\nconst argv = process.argv');
        assert.ok(i > 0 && j > i && k > j, 'parseWindow/parseCli not found in the expected order');
        const parseCli = new Function(src.slice(i, src.indexOf('\n}\n', i) + 3)
                                    + src.slice(j, k) + '\nreturn parseCli;')();
        const cases = [
            [['c', '--time=30m', 'out.har', '--port', '9231', '--all-breaks'], 'out.har', 1800, 9231, true],
            [['c', '--time=40m'],                                              'capture.har', 2400, 9222, false],
            [['c', '900', 'out.har'],                                          'out.har', 900, 9222, false],
            [['c', 'out.har'],                                                 'out.har', 900, 9222, false],
            [['c'],                                                            'capture.har', 900, 9222, false],
            [['c', '--port', '9240', '--time=90s', 'x.har'],                   'x.har', 90, 9240, false],
            [['c', '--inject=vaft/vaft.user.js', '--time=30m', 'y.har'],       'y.har', 1800, 9222, false],
            // The new flag must not be read as the channel or the output file.
            [['c', '--reload-every=3m', '--time=26m', 'z.har', '--port', '9241'], 'z.har', 1560, 9241, false]
        ];
        for (const [argv, out, secs, port, all] of cases) {
            const r = parseCli(argv);
            const label = argv.join(' ');
            assert.strictEqual(r.out, out, label + ': wrong output file');
            assert.strictEqual(r.seconds, secs, label + ': wrong window');
            assert.strictEqual(r.port, port, label + ': wrong port');
            assert.strictEqual(r.allBreaks, all, label + ': wrong --all-breaks');
            assert.strictEqual(r.channel, 'c', label + ': wrong channel');
            assert.strictEqual(r.inject, argv.includes('--inject=vaft/vaft.user.js') ? 'vaft/vaft.user.js' : null,
                label + ': wrong --inject');
            assert.strictEqual(r.reloadEvery, argv.includes('--reload-every=3m') ? 180 : 0, label + ': wrong --reload-every');
        }
    });

    // Preroll mode reopens the channel as a fresh viewer each interval. Its one decision must
    // never cut a break short, and must not start a visit too late to play.
    check('tool: preroll mode reloads on the interval, never mid-break or right before the deadline', () => {
        const { shouldReload } = require('../tools/capture-har.js');
        const M = 60000, T0 = 1e6, END = T0 + 30 * M;
        assert.strictEqual(shouldReload(T0 + 3 * M, T0, 0, END, 0), false, 'off when no interval');
        assert.strictEqual(shouldReload(T0 + 2 * M, T0, 0, END, 3 * M), false, 'before the interval');
        assert.strictEqual(shouldReload(T0 + 3 * M, T0, 0, END, 3 * M), true, 'at the interval');
        assert.strictEqual(shouldReload(T0 + 3 * M, T0, T0 + 3 * M - 30000, END, 3 * M), false, 'an ad 30s ago: break running');
        assert.strictEqual(shouldReload(T0 + 3 * M, T0, T0 + 3 * M - 61000, END, 3 * M), true, 'last ad over a minute ago');
        assert.strictEqual(shouldReload(END - 40000, T0, 0, END, 3 * M), false, 'too close to the deadline');
        // A client-side ad marks no playlist; its ad-host request holds reloads for two minutes.
        assert.strictEqual(shouldReload(T0 + 3 * M, T0, 0, END, 3 * M, T0 + 3 * M - 90000), false, 'client-side ad 90s ago');
        assert.strictEqual(shouldReload(T0 + 3 * M, T0, 0, END, 3 * M, T0 + 3 * M - 121000), true, 'client-side ad over 2 min ago');
        const src = read('tools/capture-har.js');
        // A fresh context per visit is what makes it cold; a leftover page would be counted too.
        assert.ok(src.includes("send('Target.createBrowserContext'"), 'visits must get a fresh browser context');
        assert.ok(src.includes("send('Target.disposeBrowserContext'"), 'old contexts must be disposed');
        assert.ok(/if \(RELOAD_MS\) \{\s*for \(const t of otherPages\)/.test(src), 'preroll mode must close pages already open');
        assert.ok(src.includes('entries.push({ startedDateTime: info.startedDateTime, _load: info.load,'), 'playlists must carry their load');
        assert.ok(src.includes("if (!allBreaks && !RELOAD_MS && adsSeenAt"), 'preroll mode must not stop at the first break');
    });

    // --inject must hand the page JavaScript. A uBlock resource's first line is its resource
    // header, which does not parse, so it is dropped; a userscript's header is comments and stays.
    check('tool: --inject accepts both the userscript and the uBlock resource', () => {
        const src = read('tools/capture-har.js');
        const i = src.indexOf('function injectSource(file) {');
        assert.ok(i > 0, 'injectSource not found');
        const injectSource = new Function('fs', src.slice(i, src.indexOf('\n}\n', i) + 3) + '\nreturn injectSource;')(require('fs'));
        const root = require('./extract.js').ROOT;
        for (const f of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js']) {
            const code = injectSource(require('path').join(root, f));
            assert.doesNotThrow(() => new Function(code), f + ': the injected source does not parse');
        }
        assert.ok(injectSource(require('path').join(root, 'vaft/vaft.user.js')).startsWith('// ==UserScript=='));
    });

    check('tool: --time parses units, and a bare value means minutes', () => {
        // Extract the source rather than require()ing the module. Requiring it is how the rest of
        // this file would do it, and it is a trap here: if the CLI guard is ever removed, the
        // require prints usage and calls process.exit, which kills this suite MID-RUN with no
        // summary and no failure -- a green-looking non-run. Extraction cannot do that.
        const src = read('tools/capture-har.js');
        const i = src.indexOf('function parseWindow(v) {');
        assert.ok(i > 0, 'parseWindow not found in the capture script');
        const body = src.slice(i, src.indexOf('\n}\n', i) + 3);
        const parseWindow = new Function(body + '\nreturn parseWindow;')();
        assert.strictEqual(parseWindow('40m'), 2400);
        assert.strictEqual(parseWindow('40'), 2400, 'a bare value must mean minutes');
        assert.strictEqual(parseWindow('90s'), 90);
        assert.strictEqual(parseWindow('1h'), 3600);
        assert.strictEqual(parseWindow('0.5h'), 1800);
        assert.strictEqual(parseWindow('  25m  '), 1500, 'surrounding space must be tolerated');
        for (const bad of ['', 'x', '0', '-5', '40min', 'm', null, undefined]) {
            assert.ok(Number.isNaN(parseWindow(bad)), JSON.stringify(bad) + ' should not parse');
        }
    });

    check('tool: the capture script echoes the window it resolved', () => {
        const src = read('tools/capture-har.js');
        // The positional argument is SECONDS and --time defaults to MINUTES, so the two units
        // differ. That is only safe if the script states what it resolved.
        assert.ok(src.includes('(SECONDS / 60).toFixed(1)') && src.includes(" min)"),
            'the resolved window must be echoed in minutes, since the units differ');
        assert.ok(src.includes('const isCli = require.main === module;'),
            'the CLI must be guarded, or requiring this module starts a capture');
        assert.ok(/--time=40m, --time=90s or --time=1h/.test(src),
            'an unreadable window must say what the accepted forms are');
    });

    check('tool: --break requires --har', () => {
        // Raw files are already the window the user chose, so trimming them would be surprising.
        assert.throws(() => tool.parseArgs(['--break', 'a.m3u8']), /needs --har/);
        const ok = tool.parseArgs(['--break', '--har', 'c.har']);
        assert.strictEqual(ok.brk, true);
        assert.strictEqual(ok.har, 'c.har');
        assert.strictEqual(tool.parseArgs(['--har', 'c.har']).brk, false);
    });

    // The capture half of the workflow. It is what produced the midroll fixture, and it lived
    // only in a scratchpad until now, so the documented route could not actually be followed.
    check('tool: the capture script carries the two lessons that cost a run each', () => {
        const src = read('tools/capture-har.js');
        // Twitch fetches playlists in a Web Worker, its own CDP target: enabling Network on the
        // page alone returns zero playlists.
        assert.ok(/Target\.setAutoAttach/.test(src), 'must auto-attach to targets');
        assert.ok(src.split('Target.setAutoAttach').length - 1 >= 2,
            'setAutoAttach must be re-issued per target, or worker traffic is never seen');
        assert.ok(/Network\.enable/.test(src), 'must enable Network on each attached target');
        // Chrome returns these bodies base64-encoded; testing .text directly finds nothing.
        assert.ok(src.includes("c.encoding !== 'base64'") || src.includes("=== 'base64'"),
            'must decode base64 bodies before testing them');
        assert.ok(/function decode\(/.test(src), 'the decode helper must exist');
        assert.ok(!/content\.text \|\| ''\)\.includes\('twitch-stitched-ad'\)/.test(src),
            'testing the raw .text for ad markers silently reports zero on a real break');
    });

    // RUN the CLI, not just require the module: requiring never reaches either `if (isCli)`
    // block, so a helper scoped to the wrong one (get(), until this was caught on a live scan)
    // made every capture die at once with 'get is not defined' while every check here passed.
    // Port 1 has nothing listening, so a healthy CLI gets as far as the connection and fails
    // there.
    check('tool: the capture CLI reaches the browser connection', () => {
        const r = require('child_process').spawnSync(process.execPath,
            [require('path').join(require('./extract.js').ROOT, 'tools/capture-har.js'), 'somechannel', '--time=2s', '--port', '1'],
            { encoding: 'utf8', timeout: 15000 });
        const out = (r.stderr || '') + (r.stdout || '');
        assert.ok(!/is not defined|TypeError|SyntaxError/.test(out), 'the CLI died before connecting: ' + out.trim());
        // ECONNREFUSED is what nothing-listening on 127.0.0.1 yields; some sandbox network
        // stacks answer loopback with EACCES instead (observed locally, where the test was
        // otherwise fully green). Either errno means the CLI survived init and reached the
        // network layer -- which is all this smoke test stands for. The match is anchored on
        // node's 'ERR connect' prefix so an unrelated fs EACCES cannot pass it green.
        assert.ok(/ERR connect E(CONNREFUSED|ACCES)/.test(out), 'expected a refused connection, got: ' + out.trim());
    });

    // 2026-12-07: a plain 40-minute scan saw five breaks, each stitched into a picture-by-picture side
    // session, and could not say whether the main session got a client-side ad meanwhile: the tool
    // detected those requests but printed them only in preroll mode and saved them only with --inject.
    // 2026-12-07: a warn scan's 7.9s stall had no playlist gap and so no explanation, because nothing
    // recorded the segment downloads; and checking how vaft and AdGuard Extra coexist needed two
    // injected scripts in a chosen order.
    check('tool: --inject repeats in order, --watch-video is a flag, neither is read as the channel or file', () => {
        const { parseCli } = require('../tools/capture-har.js');
        const r = parseCli(['warn', 'out.har', '--inject=a.js', '--watch-video', '--inject=b.js', '--time=1m']);
        assert.strictEqual(r.channel, 'warn');
        assert.strictEqual(r.out, 'out.har');
        assert.deepStrictEqual(r.injects, ['a.js', 'b.js']);
        assert.strictEqual(r.inject, 'a.js', 'the first stays the old field');
        assert.strictEqual(r.watchVideo, true);
        const plain = parseCli(['warn']);
        assert.deepStrictEqual(plain.injects, []);
        assert.strictEqual(plain.watchVideo, false);
        const src = read('tools/capture-har.js');
        assert.ok(src.includes("for (const src of INJECTS) { await send('Page.addScriptToEvaluateOnNewDocument', { source: src }, s); }"),
            'every injected script is added, in the order given');
    });
    check('tool: --watch-video tells a frozen picture from a stall and a pause', () => {
        const { classifyVideoSample: c } = require('../tools/capture-har.js');
        const s0 = { t: 10, p: false, f: 600 };
        assert.strictEqual(c(s0, { t: 12, p: false, f: 660 }), 'ok');
        assert.strictEqual(c(s0, { t: 12, p: false, f: 600 }), 'frozen', 'playhead runs, frames do not');
        assert.strictEqual(c(s0, { t: 10, p: false, f: 600 }), 'stalled');
        assert.strictEqual(c(s0, { t: 10, p: true, f: 600 }), 'paused', 'paused wins');
        assert.strictEqual(c(null, { t: 1, p: false, f: 1 }), 'ok', 'the first sample is a baseline');
        assert.strictEqual(c(s0, { none: true }), 'novideo');
        assert.strictEqual(c({ none: true }, { t: 1, p: false, f: 1 }), 'ok');
    });
    check('tool: segment downloads are timed by size and duration only, never by URL', () => {
        const { summariseSegments } = require('../tools/capture-har.js');
        // Total time tracks the segment's length on a low-latency stream; first byte is the signal.
        const segs = [100, 200, 300, 1500].map((ttfb) => ({ ttfb, ms: 2000, bytes: 500000 }))
            .concat([{ ttfb: 50, ms: 130, bytes: 92 }, { failed: 'net::ERR_ABORTED' }]);
        assert.strictEqual(summariseSegments(segs),
            'segment downloads: 4, time to first byte median 300ms, p95 1500ms, slowest 1500ms, 1 over 1s, 1 failed, 1 under 1KB not counted');
        assert.strictEqual(summariseSegments([]), 'segment downloads: none timed');
        const src = read('tools/capture-har.js');
        const at = src.indexOf('const rec = { startedDateTime:');
        assert.ok(at > 0, 'segment record not found');
        const block = src.slice(at, src.indexOf('segments.push(rec);', at));
        assert.ok(!/url/i.test(block), 'a saved segment record must never carry the URL');
        assert.ok(src.includes('_csai: csaiEvents, _segments: segments'), 'segments must be saved beside the playlists');
    });

    check('tool: client-side ad requests are reported and saved in every mode, by kind only', () => {
        const src = read('tools/capture-har.js');
        const live = src.indexOf("process.stderr.write('  client-side ad request, ' + kind + ' at '");
        assert.ok(live > 0, 'live line missing');
        const lineStart = src.lastIndexOf('\n', live) + 1;
        assert.strictEqual(src.slice(lineStart, live).trim(), '', 'the live line must not be conditional (it was preroll-only)');
        assert.ok(/note\('csai', 'client-side ad request \(' \+ kind \+ '\)'\);\n\s*process\.stderr\.write\('  client-side ad request/.test(src),
            'the live line must follow the note unconditionally');
        assert.ok(src.includes('csaiEvents.push({ startedDateTime: new Date().toISOString(), kind, load });'), 'events must carry time, kind and load only');
        assert.ok(!/csaiEvents\.push\([^)]*url/i.test(src), 'a saved event must never carry the request URL');
        assert.ok(src.includes("entries: entries, _csai: csaiEvents"), 'events must be saved beside the playlists');
        assert.ok(src.includes("'client-side ad requests: '"), 'end-of-run summary missing');
    });

    check('tool: preroll mode recognises a client-side ad request by host, as vaft does', () => {
        const { csaiAdRequestKind } = require('../tools/capture-har.js');
        assert.strictEqual(csaiAdRequestKind('https://edge.ads.twitch.tv/ads?bp=midroll&x=1'), 'midroll');
        assert.strictEqual(csaiAdRequestKind('https://edge.ads.twitch.tv/ads?bp=preroll'), 'preroll');
        assert.strictEqual(csaiAdRequestKind('https://EDGE.ADS.TWITCH.TV/ads'), 'unknown');
        assert.strictEqual(csaiAdRequestKind('https://x.edge.ads.twitch.tv/ads?bp=midroll'), 'midroll');
        for (const no of ['https://example.com/t?r=edge.ads.twitch.tv', 'https://edge.ads.twitch.tv.evil.example/ads',
                          'https://edge.ads.twitch.tv/ads?bp=midroll&afmt=DIRECTORY_BANNER', 'not a url', '']) {
            assert.strictEqual(csaiAdRequestKind(no), null, no);
        }
        // One host rule, not two: the tool's pattern must stay vaft's.
        const tool = read('tools/capture-har.js').match(/const CsaiAdHost = (\/.*\/);/);
        const vaft = read('vaft/vaft.user.js').match(/const CsaiAdHost = (\/.*\/);/);
        assert.ok(tool && vaft && tool[1] === vaft[1], 'capture-har.js and vaft disagree on the ad host');
        assert.ok(/const repeat = kind && m\.params\.request\.url === lastCsaiUrl && Date\.now\(\) - lastCsaiAt < 5000;/.test(read('tools/capture-har.js')),
            'a request seen by both the page and the service worker must count once');
        assert.ok(read('tools/capture-har.js').includes("t.type === 'page' && /^https?:/.test(t.url || '')"), 'only website pages count as already open');
        assert.ok(read('tools/capture-har.js').includes('shouldReload(Date.now(), lastLoadAt, lastAdAt, deadline, RELOAD_MS, lastCsaiAt)'),
            'the loop must pass the client-side ad time');
    });

    // --local-storage presets a key before the page runs: how a scan runs vaft with its player-type
    // rewrite off, so Twitch serves ads and vaft's blocking is exercised (2026-12-03: with the
    // rewrite on, 0 of 30 logged-out fresh visits got an ad; without vaft, 5 of 30 did).
    check('tool: --local-storage parses repeatable KEY=VALUE pairs without moving the output file', () => {
        const { parseCli } = require('../tools/capture-har.js');
        const r = parseCli(['c', '--local-storage=twitchAdSolutions_playerType=site', '--time=30m', 'o.har',
                            '--local-storage=k=a=b', '--port', '9241']);
        assert.strictEqual(r.out, 'o.har');
        assert.strictEqual(r.channel, 'c');
        assert.deepStrictEqual(r.localStorage, [['twitchAdSolutions_playerType', 'site'], ['k', 'a=b']]);
        assert.deepStrictEqual(parseCli(['c', '--local-storage=novalue', '--local-storage==x']).localStorage, [null, null]);
        assert.deepStrictEqual(parseCli(['c']).localStorage, []);
    });
    check('tool: the --local-storage script sets hostile values exactly, and never breaks out', () => {
        const { localStorageSource } = require('../tools/capture-har.js');
        assert.strictEqual(localStorageSource([]), null);
        const pairs = [['a', "x'); alert(1); ('"], ['b"\n', 'line1\nline2'], ['c', '</script>']];
        const store = {};
        new Function('localStorage', localStorageSource(pairs))({ setItem: (k, v) => { store[k] = v; } });
        assert.deepStrictEqual(store, { a: pairs[0][1], ['b"\n']: 'line1\nline2', c: '</script>' });
        // An opaque-origin frame throws on localStorage; that must not escape the script.
        new Function('localStorage', localStorageSource([['a', 'b']]))({ setItem: () => { throw new Error('SecurityError'); } });
        const src = read('tools/capture-har.js');
        const pre = src.indexOf("if (PRESET) { await send('Page.addScriptToEvaluateOnNewDocument', { source: PRESET }, s); }");
        const inj = src.indexOf("for (const src of INJECTS) { await send('Page.addScriptToEvaluateOnNewDocument', { source: src }, s); }");
        assert.ok(pre > 0 && inj > pre, 'the preset must be registered before the injected script, which reads it at start-up');
    });
    check('tool: a malformed --local-storage is refused', () => {
        const r = require('child_process').spawnSync(process.execPath,
            [require('path').join(require('./extract.js').ROOT, 'tools/capture-har.js'), 'somechannel', '--time=2s', '--port', '1', '--local-storage=novalue'],
            { encoding: 'utf8', timeout: 15000 });
        const out = (r.stderr || '') + (r.stdout || '');
        assert.strictEqual(r.status, 1, out.trim());
        assert.ok(/--local-storage needs KEY=VALUE/.test(out), out.trim());
    });

    // The --inject console log kept only [AD DEBUG] lines. video-swap-new's two key lines carry no
    // prefix, and errors caught in its backup search go to console.error, so a video-swap-new scan
    // recorded neither -- exactly what such a scan exists to see.
    check('tool: the --inject log keeps video-swap-new\'s unprefixed lines and console errors', () => {
        const src = read('tools/capture-har.js');
        assert.ok(src.includes("/^(Found ads, switch to backup|No more ads on main stream)/.test(text)"), 'video-swap-new key lines dropped');
        assert.ok(src.includes("else if (m.params.type === 'error') { note('error', text); }"), 'console errors dropped');
        // The prefixes it matches must still be the ones video-swap-new prints.
        const vsn = read('video-swap-new/video-swap-new.user.js');
        assert.ok(vsn.includes("console.log('Found ads, switch to backup'") && vsn.includes("console.log('No more ads on main stream."),
            'video-swap-new no longer prints the lines the filter keeps');
    });

    // An unreadable or too-short interval must fail before connecting, not quietly run without
    // reloading: NaN is falsy, so a truthiness check turned preroll mode off for --reload-every=abc.
    check('tool: a bad --reload-every is refused rather than silently ignored', () => {
        for (const bad of ['--reload-every=abc', '--reload-every=20s']) {
            const r = require('child_process').spawnSync(process.execPath,
                [require('path').join(require('./extract.js').ROOT, 'tools/capture-har.js'), 'somechannel', '--time=2s', '--port', '1', bad],
                { encoding: 'utf8', timeout: 15000 });
            const out = (r.stderr || '') + (r.stdout || '');
            assert.strictEqual(r.status, 1, bad + ': expected exit 1, got ' + r.status + ': ' + out.trim());
            assert.ok(/--reload-every needs at least 45s/.test(out), bad + ': ' + out.trim());
        }
    });

    check('tool: an oversized HAR is refused with guidance, not a V8 error', () => {
        const MAX = 537e6;
        const over = tool.harSizeProblem(600e6, MAX);
        assert.ok(over && !over.startsWith('note:'), 'an unreadable HAR must be a hard error');
        assert.ok(/600MB/.test(over) && /537MB/.test(over), 'the error should state both sizes');
        // It must say what to do instead, or it is just a nicer crash.
        assert.ok(/Clear the Network panel/.test(over), 'no remedy offered');
        assert.ok(/--master/.test(over), 'the files route, which has no size limit, is not mentioned');
        // Near the ceiling: a warning, because parsing needs about three times the file size.
        const near = tool.harSizeProblem(400e6, MAX);
        assert.ok(near && near.startsWith('note:'), 'a large-but-readable HAR should warn, not fail');
        assert.strictEqual(tool.harSizeProblem(80e6, MAX), null, 'an ordinary HAR must pass silently');
        assert.strictEqual(tool.harSizeProblem(0, MAX), null);
    });

    // process.exit() discards unflushed async writes, so a fixture over the 64KB pipe buffer --
    // any real break -- came back truncated mid-JSON with exit code 0. A redirect to a file hid
    // it, because file writes are synchronous.
    //
    // The source check is the guard that bites. Reproducing the truncation needs a real shell
    // pipeline whose reader does not drain eagerly: execFileSync drains synchronously, so a
    // spawn-based test passed with the bug still present. The functional check below is kept for
    // what it does prove -- the output parses and is complete -- but it is not relied on here.
    check('tool: stdout is flushed, so a pipe cannot truncate the fixture', () => {
        const src = read('tools/fixture-from-polls.js');
        assert.ok(/process\.exitCode\s*=/.test(src), 'the tool must set process.exitCode');
        assert.ok(!/process\.exit\(/.test(src),
            'process.exit() discards unflushed stdout: a fixture larger than the 64KB pipe buffer '
          + 'is silently truncated mid-JSON, with exit code 0');
    });

    check('tool: a fixture bigger than the pipe buffer survives a pipeline', () => {
        const fs = require('fs'), path = require('path');
        const cp = require('child_process');
        const entries = [];
        for (let i = 0; i < 40; i++) {
            entries.push({ startedDateTime: new Date(Date.parse('2026-12-02T10:00:00.000Z') + i * 2000).toISOString(),
                request: { url: 'https://x/p.m3u8' },
                response: { content: { text: fx.mediaPolls[i % fx.mediaPolls.length] } } });
        }
        const dir = scratchDir('tas-pipe-');
        const f = path.join(dir, 'c.har');
        fs.writeFileSync(f, JSON.stringify({ log: { entries: entries } }));
        try {
            const tp = path.join(__dirname, '..', 'tools', 'fixture-from-polls.js');
            // A real shell pipeline into `cat` is what reproduces the truncation: with an early
            // process.exit() in the tool it fails here with 'Unexpected end of JSON input' (checked on
            // Linux, node 24), while spawnSync, whose parent drains the pipe itself, passed the same
            // broken tool. So POSIX keeps the pipeline. Windows has neither `cat` nor /dev/null, so the
            // pipeline could not run there at all; spawnSync at least runs the size and parse checks
            // and the exit status (ported from rrro0orrr/TwitchAdSolutions 94abdd8). The source check
            // above forbids process.exit() on every platform either way.
            let out;
            if (process.platform === 'win32') {
                const r = cp.spawnSync(process.execPath, [tp, '--har', f],
                    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
                assert.strictEqual(r.status, 0, 'the tool died at exit: ' + (r.stderr || r.error || ''));
                out = r.stdout;
            } else {
                out = cp.execSync('"' + process.execPath + '" "' + tp + '" --har "' + f + '" 2>/dev/null | cat',
                    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
            }
            assert.ok(out.length > 65536,
                'this only bites above the 64KB pipe buffer; got ' + out.length);
            const parsed = JSON.parse(out);   // throws on a truncated write
            assert.strictEqual(parsed.polls, 40, 'lost polls through the pipeline');
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });

    check('tool: an unknown poll gap is null, not zero', () => {
        const built = tool.build(fx.mediaPolls.map((t) => ({ text: t, at: null, url: '' })));
        // Raw files carry no timestamps. Reporting 0 would assert contiguity that was never
        // measured, which is the defect v68.5.40 fixed in the in-page builder.
        assert.strictEqual(built.maxPollGapMs, null);
    });

    check('tool: a HAR gives real gaps, in time order, media playlists only', () => {
        const fs = require('fs');
        const path = require('path');
        const ad = (seq) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + seq + '\n'
            + '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",START-DATE="2026-12-02T10:00:00.000Z",DURATION=30.0\n'
            + '#EXTINF:2.000,\nhttps://h.example.net/ad' + seq + '.ts\n';
        const har = { log: { entries: [
            // Out of order on purpose, and the second one base64 as Firefox may encode it.
            { startedDateTime: '2026-12-02T10:00:06.000Z', request: { url: 'https://x/p.m3u8' },
              response: { content: { text: ad(2) } } },
            { startedDateTime: '2026-12-02T10:00:00.000Z', request: { url: 'https://x/p.m3u8' },
              response: { content: { text: Buffer.from(ad(1)).toString('base64'), encoding: 'base64' } } },
            // A master playlist and a segment: neither is a poll.
            // Two masters. The one that served these polls is the LAST fetched at or before the
            // first poll; the later one belongs to whatever happened after.
            { startedDateTime: '2026-12-01T09:00:00.000Z', request: { url: 'https://x/master.m3u8' },
              response: { content: { text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://x/stale.m3u8\n' } } },
            { startedDateTime: '2026-12-02T09:59:59.000Z', request: { url: 'https://x/master.m3u8' },
              response: { content: { text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhttps://x/right.m3u8\n' } } },
            { startedDateTime: '2026-12-02T10:00:30.000Z', request: { url: 'https://x/master.m3u8' },
              response: { content: { text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3\nhttps://x/later.m3u8\n' } } },
            { startedDateTime: '2026-12-02T10:00:02.000Z', request: { url: 'https://x/seg.ts' },
              response: { content: { text: 'not a playlist' } } }
        ] } };
        const f = path.join(scratchDir('tas-har-'), 'c.har');
        fs.writeFileSync(f, JSON.stringify(har));
        try {
            const har2 = tool.readHar(f);
            const polls = har2.polls;
            assert.strictEqual(polls.length, 2, 'expected 2 media playlists, got ' + polls.length);
            assert.ok(polls[0].text.includes('MEDIA-SEQUENCE:1'), 'polls not sorted into time order');
            assert.ok(polls[1].text.includes('MEDIA-SEQUENCE:2'), 'base64 entry not decoded or misordered');
            assert.strictEqual(tool.build(polls).maxPollGapMs, 6000, 'gap not taken from the HAR times');
            // The master is found without --master, and it is the right one of the three.
            assert.strictEqual(har2.masterCount, 3, 'masters not counted');
            assert.ok(har2.master && har2.master.includes('right.m3u8'),
                'picked the wrong master: a master after the first poll never served it');
            assert.ok(tool.build(polls, har2.master).master.includes('right.m3u8'),
                'the HAR master did not reach the fixture');
        } finally { fs.rmSync(path.dirname(f), { recursive: true, force: true }); }
    });

    check('tool: a master playlist passed as a file is rejected', () => {
        assert.strictEqual(tool.isMediaPlaylist(undefined), false);
        assert.strictEqual(tool.isMediaPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n'), false);
        assert.strictEqual(tool.isMediaPlaylist('#EXTM3U\n#EXTINF:2.0,\nx.ts\n'), true);
    });

    // No copied constants and no second redaction implementation: it must pull the real thing.
    check('tool: it extracts the shipped functions rather than copying them', () => {
        const src = read('tools/fixture-from-polls.js');
        assert.ok(src.includes("extractFunction"), 'the tool must extract from the shipped script');
        assert.ok(src.includes("'redactPlaylistForCapture'") || src.includes('redactPlaylistForCapture'),
            'the tool must use the shipped redaction');
        assert.ok(!/REDACTED/.test(src), 'the tool must not carry its own redaction rules');
        assert.ok(!/USER-IP/.test(src), 'the tool must not carry its own redaction rules');
        assert.ok(!/twitch-stitched-ad/.test(src), 'the tool must not copy ad signifiers');
    });
}

// ---------------------------------------------------------------------------
// The second real capture: a MIDROLL with a five-ad pod, taken 2026-12-01 via CDP rather than the
// in-page flag. It is the input v68.5.39 was written for and had none of, and its master arrives
// in Twitch's new #EXT-X-SESSION-DATA format, which the redaction rules did not cover.
function realMidroll() {
    console.log('--- real captured midroll (2026-12-01) ---');
    const fx = require('./fixtures/midroll-stitched-ad-2026-12-01.json');

    // The headline property: nothing sensitive may be in a committed fixture. This is the
    // regression test for the leak that shipped in redactPlaylistForCapture until v68.5.41 --
    // a master captured on this date carried USER-IP, SERVING-ID, VIDEO-SESSION-ID and the 1KB
    // base64 C and E values in full, because every rule keyed on NAME="value" and the new format
    // puts the name in DATA-ID and the payload in VALUE.
    check('midroll fixture: carries no address, signature or session id', () => {
        const blob = JSON.stringify(fx);
        const ips = [...new Set(blob.match(/\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b/g) || [])];
        assert.deepStrictEqual(ips.filter((ip) => ip !== '0.0.0.0'), [],
            'an address survived redaction in a committed fixture');
        for (const probe of ['?sig=', 'token=', '&sig=']) {
            assert.ok(!blob.includes(probe), 'a signed query survived: ' + probe);
        }
        for (const id of ['SERVING-ID', 'VIDEO-SESSION-ID']) {
            const m = fx.master.match(new RegExp('DATA-ID="' + id + '",VALUE="([^"]*)"'));
            assert.ok(m, 'expected the new master to carry ' + id);
            assert.strictEqual(m[1], 'REDACTED', id + ' was not redacted in the new format');
        }
        const ip = fx.master.match(/DATA-ID="USER-IP",VALUE="([^"]*)"/);
        assert.ok(ip, 'expected the new master to carry USER-IP');
        assert.strictEqual(ip[1], '0.0.0.0', 'USER-IP was not neutralised in the new format');
    });

    // Benign fields must survive, or a captured master stops being diagnosable.
    check('midroll fixture: the master keeps the fields that make it useful', () => {
        for (const keep of ['NODE', 'CLUSTER', 'ORIGIN', 'USER-COUNTRY', 'TRANSCODEMODE']) {
            const m = fx.master.match(new RegExp('DATA-ID="' + keep + '",VALUE="([^"]*)"'));
            assert.ok(m && m[1] && m[1] !== 'REDACTED', keep + ' should not be redacted');
        }
        assert.ok(fx.master.includes('#EXT-X-STREAM-INF'), 'the master lost its variant list');
        assert.ok(/CODECS="/.test(fx.master), 'the master lost CODECS');
    });

    // This is the shape v68.5.39's tail qualification exists for, with real numbers at last.
    check('midroll fixture: a five-ad pod discloses one ad and never catches up', () => {
        const w = workerScope(VAFT[0]);
        const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                         ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
        const ad = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'));
        assert.strictEqual(ad.length, 6, 'expected six ad-laden polls, got ' + ad.length);
        for (const poll of ad) {
            assert.ok(w.hasAdTags(poll), 'an ad-laden poll was not detected');
            assert.ok(/X-TV-TWITCH-AD-POD-LENGTH="5"/.test(poll), 'expected a five-ad pod');
            assert.ok(/ROLL-TYPE="MIDROLL"/.test(poll), 'expected a midroll');
            // One marked ad per poll, every poll, start to finish: the union across the whole
            // break is still 1 of 5, which is exactly when the tail line must qualify itself.
            assert.strictEqual(win(poll).ads, 1, 'expected exactly one marked ad in every poll');
        }
        const starts = new Set();
        for (const poll of ad) { for (const st of win(poll).starts) { starts.add(st); } }
        assert.strictEqual(starts.size, 1,
            'the union across the break should still be one ad -- the refresh never caught the '
          + 'other four, which is the open question this fixture exists to document');
    });

    // Shapes no fixture had before this capture.
    check('midroll fixture: carries tags no other fixture has', () => {
        const all = fx.mediaPolls.join('\n');
        assert.ok(all.includes('#EXT-X-TWITCH-PREFETCH'), 'expected prefetch hints');
        assert.ok(all.includes('#EXT-X-TWITCH-LIVE-SEQUENCE'), 'expected the live-sequence tag');
        // And a contiguous, advancing MEDIA-SEQUENCE, unlike the preroll fixture pinned at 0.
        const seqs = fx.mediaPolls.map((t) => Number((t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]));
        for (let i = 1; i < seqs.length; i++) {
            assert.strictEqual(seqs[i], seqs[i - 1] + 1, 'MEDIA-SEQUENCE is not contiguous at ' + i);
        }
        assert.strictEqual(fx.maxPollGapMs, 2000, 'expected a contiguous 2s poll cadence');
        assert.strictEqual(fx.trigger, 'ssai');
    });

    check('midroll fixture: the strip path leaks no ad media', () => {
        const w = workerScope(VAFT[0]);
        const si = w.streamInfo();
        let leaked = 0;
        for (const poll of fx.mediaPolls) {
            const out = w.stripAdSegments(poll, false, si);
            const lines = out.split('\n');
            for (let i = 0; i < lines.length - 1; i++) {
                if (!lines[i].startsWith('#EXTINF')) { continue; }
                const next = lines[i + 1];
                if ((!lines[i].includes(',live') || w.urlPatterns.some((pat) => next.includes(pat)))
                    && !w.cache.has(next)) { leaked++; }
            }
        }
        assert.strictEqual(leaked, fx.expect.leakedAdSegments,
            'leak count disagrees with the fixture: got ' + leaked);
        assert.strictEqual(leaked, 0, 'the player would fetch real ad media');
    });
}

// ---------------------------------------------------------------------------
// The mirror of the no-outer-scope rule: worker code must not reach for `window`. CLAUDE.md warns
// at length about main-scope identifiers inside serialized functions, and nothing checked the
// other direction -- so the CapturePlaylist handler sat inside the blob's own message listener for
// eleven versions, where the worker's postMessage could never reach it and `window` does not
// exist. The worker posted 80 polls a session and every one was dropped: tasCaptureFixture()
// returned null, the 'armed' line never printed, and nothing threw, because the send succeeded
// and only the receipt was missing. Two sessions of diagnosis went into the sender.
function workerBlobNoWindow() {
    console.log('--- worker blob: no main-scope globals ---');
    for (const f of VAFT.concat(VSN)) {
        check(f + ': the worker blob never references window or document', () => {
            const body = blobBody(read(f));
            assert.ok(body.length > 500, f + ': blob body not found');
            const offenders = [];
            body.split('\n').forEach((line, n) => {
                const code = line.replace(/\/\/.*$/, '');
                if (/\bwindow\s*[.[]/.test(code) || /\bdocument\s*[.[]/.test(code)) {
                    offenders.push((n + 1) + ': ' + line.trim().slice(0, 90));
                }
            });
            assert.deepStrictEqual(offenders, [],
                f + ': the blob runs in a Worker, where window and document do not exist. A '
                  + 'handler placed here also cannot receive the worker\'s own postMessage, which '
                  + 'is how the playlist capture silently dropped every poll: ' + offenders.join(' | '));
        });
    }

    for (const f of VAFT) {
        check(f + ': the capture handler is on the main thread, not in the blob', () => {
            const src = read(f);
            const body = blobBody(src);
            const branch = "e.data.key == 'CapturePlaylist'";
            assert.ok(src.includes(branch), f + ': the capture handler is missing entirely');
            assert.ok(!body.includes(branch),
                f + ': the capture handler is inside the worker blob, where the worker\'s own '
                  + 'postMessage cannot reach it');
            // It must sit beside the other worker->main handlers, which are outside the blob.
            const at = src.indexOf(branch);
            assert.ok(at > src.indexOf(body) + body.length,
                f + ': the capture handler must come after the blob literal');
            // And the worker must still be the sender.
            assert.ok(body.includes("postMessage({ key: 'CapturePlaylist'")
                   || src.includes("postMessage({ key: 'CapturePlaylist'"),
                f + ': nothing posts the capture');
        });
    }
}

// ---------------------------------------------------------------------------
// The third real capture: a complete SSAI midroll on hiimsky, 1 clean poll then 31 consecutive
// ad-laden ones. It is the evidence for two things the code had wrong, and the strongest
// strip-path input in the repo.
function realLongMarker() {
    console.log('--- real captured midroll, full marker lifetime (2026-12-01) ---');
    const fx = require('./fixtures/midroll-longmarker-2026-12-01.json');
    const winOf = () => load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                             ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;

    check('long-marker fixture: carries no address, signature or session id', () => {
        const blob = JSON.stringify(fx);
        const ips = [...new Set(blob.match(/\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b/g) || [])];
        assert.deepStrictEqual(ips.filter((ip) => ip !== '0.0.0.0'), [], 'an address survived');
        for (const probe of ['?sig=', '&sig=', 'token=']) {
            assert.ok(!blob.includes(probe), 'a signed query survived: ' + probe);
        }
        assert.ok(blob.includes('REDACTED'), 'nothing was redacted, which cannot be right');
    });

    // A one-ad pod declaring 15s is the case that proves pod seconds cannot be computed from pod
    // length. v68.5.33 removed `podLength * 30` for inventing the 30; this is why.
    check('pod seconds must be read, not computed: a one-ad pod declares 15s', () => {
        const win = winOf();
        const ad = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'))[0];
        assert.ok(/X-TV-TWITCH-AD-POD-LENGTH="1"/.test(ad), 'expected a one-ad pod');
        const d = win(ad);
        assert.strictEqual(d.podSeconds, 15, 'expected FILLED-DURATION of 15s');
        assert.ok(Math.abs(d.seconds - 15.241) < 0.001, 'expected a 15.241s ad');
        // 1 x 30 would be 30. Across the two midroll fixtures: pod 1 -> 15s, pod 5 -> 150s, so
        // no multiplier fits both and the attribute has to be read.
        const other = require('./fixtures/midroll-stitched-ad-2026-12-01.json');
        const o = win(other.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'))[0]);
        assert.strictEqual(o.podSeconds, 150);
        assert.notStrictEqual(d.podSeconds, 30, 'a one-ad pod is not always 30s');
    });

    // Twitch marks exactly ONE ad per pod. Five independent channels, pods of 1/2/4/5/5, and the
    // union across every poll of every break was always one START-DATE, at POD-POSITION 0.
    check('only one ad is ever marked, across the whole break', () => {
        const win = winOf();
        const ads = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'));
        assert.strictEqual(ads.length, 31, 'expected 31 ad-laden polls, got ' + ads.length);
        const starts = new Set();
        for (const poll of ads) {
            const d = win(poll);
            assert.strictEqual(d.ads, 1, 'every poll marks exactly one ad');
            for (const st of d.starts) { starts.add(st); }
        }
        assert.strictEqual(starts.size, 1,
            '31 polls across a whole break disclosed more than one ad, which no capture has ever '
          + 'shown: the per-poll declared-end refresh would finally have something to do');
    });

    // The marker outlives the ad by about one playlist window, which is the whole explanation for
    // the "34.0s tail" seen in three consecutive field breaks. Not an overrun.
    check('the marker lives as long as its segments sit in the window', () => {
        const edge = load([extractFunction(VAFT[0], 'getPlaylistEdgeMs')],
                          ['getPlaylistEdgeMs'], QUIET).getPlaylistEdgeMs;
        const ads = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'));
        const span = (edge(ads[ads.length - 1]) - edge(ads[0])) / 1000;
        assert.ok(span > 40 && span < 46, 'expected ~43s of marker visibility, got ' + span);
        // Far longer than the 15.241s ad, and close to one window of segments.
        const last = ads[ads.length - 1];
        const segs = last.split('\n').filter((l) => l.startsWith('#EXTINF'));
        const windowSec = segs.reduce((a, l) => a + parseFloat(l.match(/#EXTINF:([0-9.]+)/)[1]), 0);
        assert.ok(Math.abs(span - windowSec) < 12,
            'the marker span should track the window length: span ' + span + ' vs window ' + windowSec);
        // And the ad's own segments are still present at the end of its visibility.
        const adSegs = segs.filter((l) => !l.includes(',live')).length;
        assert.ok(adSegs >= 5, 'expected the ad segments still in the final window, got ' + adSegs);
    });

    check('long-marker fixture: 31 ad polls and the strip path leaks nothing', () => {
        const w = workerScope(VAFT[0]);
        const si = w.streamInfo();
        let leaked = 0;
        for (const poll of fx.mediaPolls) {
            const out = w.stripAdSegments(poll, false, si);
            const lines = out.split('\n');
            for (let i = 0; i < lines.length - 1; i++) {
                if (!lines[i].startsWith('#EXTINF')) { continue; }
                const next = lines[i + 1];
                if ((!lines[i].includes(',live') || w.urlPatterns.some((p) => next.includes(p)))
                    && !w.cache.has(next)) { leaked++; }
            }
        }
        assert.strictEqual(leaked, fx.expect.leakedAdSegments, 'leak count disagrees with the fixture');
        assert.strictEqual(leaked, 0, 'the player would fetch real ad media');
    });

    check('long-marker fixture: contiguous in time, as a committed sequence must be', () => {
        // Time contiguity is what makes a sequence committable. MEDIA-SEQUENCE is NOT a proxy for
        // it: see the next check.
        assert.ok(fx.maxPollGapMs < 3500,// 3500: ~2s cadence plus round-trip jitter (2620ms seen); a MISSING poll shows ~4000ms
            
            'a committed fixture must be a contiguous run, got ' + fx.maxPollGapMs + 'ms');
        const seqs = fx.mediaPolls.map((t) => Number((t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]));
        for (let i = 1; i < seqs.length; i++) {
            assert.ok(seqs[i] >= seqs[i - 1], 'MEDIA-SEQUENCE went backwards at ' + i);
        }
    });

    // Why the marker outlives the ad: during the break the window GROWS instead of sliding, so
    // the ad's segments never age out. MEDIA-SEQUENCE stalls (4115 for the last eight polls) while
    // the segment count climbs 15 -> 21. The preroll fixture does the same thing, pinned at 0
    // while its window grows 4 -> 9, so this is the normal shape of a break rather than a quirk --
    // and it is the reason a fixture cannot assume MEDIA-SEQUENCE advances once per poll.
    check('during a break the playlist window grows rather than slides', () => {
        const seqs = fx.mediaPolls.map((t) => Number((t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]));
        const segs = fx.mediaPolls.map((t) => t.split('\n').filter((l) => l.startsWith('#EXTINF')).length);
        const polls = fx.mediaPolls.length;
        // The sequence advances far less than once per poll.
        const advanced = seqs[seqs.length - 1] - seqs[0];
        assert.ok(advanced < polls - 5,
            'expected MEDIA-SEQUENCE to lag the poll count, advanced ' + advanced + ' over ' + polls);
        // It stalls outright at the end, while the window keeps growing.
        const tailSeqs = seqs.slice(-6);
        assert.ok(new Set(tailSeqs).size <= 2, 'expected MEDIA-SEQUENCE to stall: ' + tailSeqs.join(','));
        assert.ok(segs[segs.length - 1] > segs[segs.length - 6],
            'expected the window to grow while the sequence stalls: ' + segs.slice(-6).join(','));
    });
}

// ---------------------------------------------------------------------------
// Every fixture, swept. New captures land here without anyone writing a new test, and the
// invariants that matter are checked on all of them: nothing sensitive, a contiguous sequence,
// and -- the finding this sweep makes executable -- exactly ONE ad marked per pod, whatever the
// pod declares. Six channels, pods of 1/1/2/4/5/5, not one of them discloses position 1; that is
// truncation, and the WHOLE_POD fixtures (which do disclose every position) are checked instead.
function allFixtures() {
    console.log('--- every fixture in tests/fixtures/ ---');
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, 'fixtures');
    const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    assert.ok(names.length >= 7, 'expected the fixture set, found ' + names.length);

    const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                     ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;

    for (const name of names) {
        const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

        check(name + ': carries nothing sensitive', () => {
            const blob = JSON.stringify(fx);
            const ips = [...new Set(blob.match(/\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b/g) || [])];
            assert.deepStrictEqual(ips.filter((ip) => ip !== '0.0.0.0'), [],
                'an address survived redaction in a committed fixture');
            for (const probe of ['?sig=', '&sig=', 'token=']) {
                assert.ok(!blob.includes(probe), 'a signed query survived: ' + probe);
            }
            // The new SESSION-DATA master form, for any fixture carrying one.
            if (fx.master) {
                for (const id of ['USER-IP', 'SERVING-ID', 'VIDEO-SESSION-ID', 'C', 'E']) {
                    const m = fx.master.match(new RegExp('DATA-ID="' + id + '",VALUE="([^"]*)"'));
                    if (!m) { continue; }
                    assert.ok(m[1] === 'REDACTED' || m[1] === '0.0.0.0',
                        id + ' is not redacted in the master: ' + m[1].slice(0, 24));
                }
            }
        });

        check(name + ': is a usable fixture', () => {
            assert.ok(Array.isArray(fx.mediaPolls) && fx.mediaPolls.length > 0, 'no mediaPolls');
            assert.ok(fx.expect && typeof fx.expect.leakedAdSegments === 'number', 'no expect block');
            assert.ok(typeof fx.description === 'string' && !/REPLACE ME/.test(fx.description),
                'the description placeholder was never filled in');
            // Only on fixtures built by the tool; the 2026-11-08 preroll was shaped by hand.
            if (typeof fx.maxPollGapMs === 'number') {
                assert.ok(fx.maxPollGapMs < (SEARCH_DELAYED[name] || 3500),// 3500: ~2s cadence plus round-trip jitter (2620ms seen); a MISSING poll shows ~4000ms
            
                    'a committed fixture must be contiguous, got ' + fx.maxPollGapMs + 'ms');
            }
        });

        const ads = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'));
        if (!ads.length) { continue; }

        // THE finding. If this ever fails, Twitch started disclosing a pod past position 0 and the
        // per-poll declared-end refresh finally has work to do -- read the Ad Signifiers and pod
        // notes in CLAUDE.md before treating it as a broken test.
        // Every capture in this set ends ~120s into its break, so each shows only the ad that
        // was playing when the capture began. That is a property of THESE captures, not of
        // Twitch: a 40-minute capture of pikabooirl disclosed a 3-ad pod's positions 0 and 1,
        // chaining exactly (pos 0 START 00:51:45.371 + DURATION 30.235 = pos 1 START 00:52:15.606).
        // So Twitch discloses each ad as it starts, and a fixture that spanned a whole pod would
        // show several. If this check fails, such a fixture has landed -- update it rather than
        // treating the extra ads as wrong.
        if (WHOLE_POD.includes(name)) {
            check(name + ': the whole pod is disclosed, one position per ad, chained end to start', () => {
                const ads = new Map();   // START-DATE -> { pos, durMs }
                const session = mainSessionPolls(fx.mediaPolls);
                for (const poll of session) {
                    for (const line of poll.split('\n')) {
                        if (!line.includes('CLASS="twitch-stitched-ad"')) { continue; }
                        const st = (line.match(/START-DATE="([^"]+)"/) || [])[1];
                        const pos = Number((line.match(/POD-POSITION="(\d+)"/) || [])[1]);
                        const nanos = Number((line.match(/ID="stitched-ad-\d+-(\d+)"/) || [])[1]);
                        ads.set(st, { pos: pos, durMs: nanos / 1e6 });
                    }
                }
                const podLen = Number((session.join('\n').match(/POD-LENGTH="(\d+)"/) || [])[1]);
                const rows = [...ads.entries()].sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
                assert.deepStrictEqual(rows.map((r) => r[1].pos), [...Array(podLen).keys()],
                    'expected positions 0..' + (podLen - 1) + ' once each');
                for (let i = 1; i < rows.length; i++) {
                    // The ID carries the duration in nanoseconds; START-DATE is truncated to the
                    // millisecond, so the next ad can read up to 1ms before the computed end
                    // (midroll-pageopen2: 30.230999985s ends at .267999985, printed .267), and float
                    // error at ~1.8e12ms decides which side of 1 that lands on.
                    const prevEnd = Date.parse(rows[i - 1][0]) + rows[i - 1][1].durMs;
                    assert.ok(Math.abs(Date.parse(rows[i][0]) - prevEnd) <= 1.01,
                        'ad ' + i + ' does not start where ad ' + (i - 1) + ' ends');
                }
            });
        } else check(name + ': this truncated capture shows only the ad that was playing', () => {
            const starts = new Set();
            for (const poll of ads) {
                const d = win(poll);
                assert.strictEqual(d.ads, 1, 'a poll marked ' + d.ads + ' ads');
                for (const st of d.starts) { starts.add(st); }
            }
            assert.strictEqual(starts.size, 1,
                'this fixture now spans more than one ad of its pod, which is the shape a longer '
              + 'capture produces -- widen this assertion rather than assuming it is wrong');
            // Position 0 here only because each capture starts at the break; see the note above.
            assert.ok(/X-TV-TWITCH-AD-POD-POSITION="0"/.test(ads[0]), 'expected POD-POSITION 0');
        });

        check(name + ': the pod length is read, not computed', () => {
            const d = win(ads[0]);
            const declared = Number((ads[0].match(/X-TV-TWITCH-AD-POD-FILLED-DURATION="([0-9.]+)"/) || [])[1]);
            if (!Number.isFinite(declared)) { return; }
            assert.strictEqual(d.podSeconds, declared, 'podSeconds disagrees with the attribute');
            const podLength = Number((ads[0].match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/) || [])[1]);
            assert.ok(d.podEndMs > 0, 'no pod end derived from a position-0 marker');
            // Across the set, no single multiplier fits: 1 -> 15s here, 5 -> 150s elsewhere.
            assert.ok(podLength > 0, 'no pod length');
        });

        check(name + ': the strip path leaks no ad media', () => {
            const w = workerScope(VAFT[0]);
            const si = w.streamInfo();
            let leaked = 0;
            for (const poll of fx.mediaPolls) {
                const out = w.stripAdSegments(poll, false, si);
                const lines = out.split('\n');
                for (let i = 0; i < lines.length - 1; i++) {
                    if (!lines[i].startsWith('#EXTINF')) { continue; }
                    const next = lines[i + 1];
                    if ((!lines[i].includes(',live') || w.urlPatterns.some((pt) => next.includes(pt)))
                        && !w.cache.has(next)) { leaked++; }
                }
            }
            assert.strictEqual(leaked, fx.expect.leakedAdSegments, 'leak count disagrees: ' + leaked);
        });
    }

// Four facts the fixture set establishes, pinned so a change in Twitch's output shows up as a
    // failing test rather than as nobody noticing. Each failure message says what to conclude.
    check('fixtures: AdSegmentURLPatterns matches no real ad-segment URL', () => {
        const w = workerScope(VAFT[0]);
        let urls = 0;
        const hits = [];
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            for (const poll of fx.mediaPolls) {
                const lines = poll.split('\n');
                for (let i = 0; i < lines.length - 1; i++) {
                    if (!lines[i].startsWith('#EXTINF') || lines[i].includes(',live')) { continue; }
                    urls++;
                    for (const pat of w.urlPatterns) {
                        if (lines[i + 1].includes(pat)) { hits.push(name + ' ' + pat); }
                    }
                }
            }
        }
        assert.ok(urls > 300, 'expected a few hundred real ad-segment URLs, got ' + urls);
        // 0 of 349 across seven captures. These are inherited from upstream and cost ~0.85us per
        // poll in the strip path for nothing. Kept because they may match a CDN shape we have
        // never captured -- if this ever fails, one finally did, and that is worth knowing.
        assert.deepStrictEqual(hits, [],
            'a URL pattern matched real ad media for the first time: ' + hits.join(', ')
          + ' -- these have always been dead, so this is new information, not a broken test');
    });

    check('fixtures: only two signifiers fire, and they are redundant with each other', () => {
        const w = workerScope(VAFT[0]);
        const fired = new Set();
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            const all = fx.mediaPolls.join('\n') + '\n' + (fx.master || '');
            for (const sig of w.signifiers) { if (all.includes(sig)) { fired.add(sig); } }
        }
        assert.deepStrictEqual([...fired].sort(), ['stitched-ad', 'twitch-stitched'],
            'the set of signifiers that fire on real input changed: ' + [...fired].join(', '));
        // And those two are not independent: the class name contains both, so ONE substring does
        // the work of the whole list. EXT-X-CUE-OUT is the third and has never appeared -- 0 of
        // 4,664 real polls -- but unlike the two entries v68.5.44 removed it is correctly written
        // and names a marker never seen outside a break, so it stays.
        assert.ok('twitch-stitched-ad'.includes('stitched-ad')
               && 'twitch-stitched-ad'.includes('twitch-stitched'),
            'the two live signifiers are no longer both substrings of the class name');
    });

    // The fact the removed signifiers depended on. It is no longer load-bearing -- nothing fires
    // on CLASS= position any more -- but it is the thing that would have to change for those
    // entries to have mattered, so it stays measured. If this fails, Twitch reordered its
    // attributes, which is interesting and is exactly what v68.5.44 made harmless.
    check('fixtures: Twitch still writes ID= before CLASS= on every DATERANGE', () => {
        let total = 0, classFirst = [];
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            const text = fx.mediaPolls.join('\n') + '\n' + (fx.master || '');
            for (const line of text.split('\n')) {
                if (!line.startsWith('#EXT-X-DATERANGE')) { continue; }
                const id = line.indexOf('ID='), cl = line.indexOf('CLASS=');
                if (id === -1 || cl === -1) { continue; }
                total++;
                if (cl < id) { classFirst.push(name + ': ' + line.slice(0, 60)); }
            }
        }
        assert.ok(total >= 40, 'expected the fixtures\' DATERANGE lines, found ' + total);
        assert.deepStrictEqual(classFirst, [],
            'Twitch now writes CLASS= before ID= on some DATERANGE lines. Harmless since '
          + 'v68.5.44 removed the two signifiers that depended on the order, but it means the '
          + 'order is not stable and nothing new should be written to rely on it.');
    });

    check('fixtures: these captures never span past their pod\'s first ad', () => {
        const epochs = new Set();
        const positions = new Set();
        const creatives = new Set();
        for (const name of names.filter((n) => !WHOLE_POD.includes(n))) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            const all = fx.mediaPolls.join('\n');
            for (const m of all.matchAll(/ID="stitched-ad-(\d+)-/g)) { epochs.add(name + ':' + m[1]); }
            for (const m of all.matchAll(/X-TV-TWITCH-AD-POD-POSITION="(\d+)"/g)) { positions.add(m[1]); }
            for (const m of all.matchAll(/X-TV-TWITCH-AD-CREATIVE-ID="([^"]+)"/g)) { creatives.add(name + ':' + m[1]); }
        }
        // One stitched-ad epoch and one creative per fixture, and only position 0 -- because every
        // capture here ends ~120s into its break. Twitch DOES disclose later ads, each as it
        // starts (pikabooirl, 3-ad pod, positions 0 and 1 chaining exactly). The quartile markers
        // track progress within whichever ad is playing (QUARTILE 0..4, the five VAST events).
        assert.deepStrictEqual([...positions], ['0'],
            'a fixture now carries a POD-POSITION past 0, which is what a capture spanning the '
          + 'pod looks like: ' + [...positions].join(',') + ' -- widen this, do not revert it');
        assert.strictEqual(epochs.size, names.filter((n) => {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
            return !WHOLE_POD.includes(n) && fx.mediaPolls.some((t) => t.includes('twitch-stitched-ad'));
        }).length, 'more than one ad epoch in some fixture: ' + [...epochs].join(' '));
    });

    check('fixtures: a declared pod far exceeds the ad media actually stitched in', () => {
        const rows = [];
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            const ads = fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'));
            if (!ads.length) { continue; }
            const podSec = Number((ads[0].match(/X-TV-TWITCH-AD-POD-FILLED-DURATION="([0-9.]+)"/) || [])[1]);
            const podLen = Number((ads[0].match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/) || [])[1]);
            if (!Number.isFinite(podSec) || podLen < 2) { continue; }
            // Keyed on the segment's PROGRAM-DATE-TIME, not its URL: a URL can change under the same
            // segment (midroll-pageopen2's first poll, midroll-rotation mid-break), and counting by
            // URL would count that segment twice.
            const segs = new Set();
            const whole = WHOLE_POD.includes(name);
            for (const poll of ads) {
                const lines = poll.split('\n');
                for (let i = 0; i < lines.length - 1; i++) {
                    if (lines[i].startsWith('#EXTINF') && !lines[i].includes(',live')) {
                        segs.add(i > 0 && lines[i - 1].startsWith('#EXT-X-PROGRAM-DATE-TIME') ? lines[i - 1] : lines[i + 1]);
                    }
                }
            }
            rows.push({ name: name, podSec: podSec, mediaSec: segs.size * 2, whole: whole });
        }
        assert.ok(rows.length >= 3, 'expected several multi-ad pods, got ' + rows.length);
        // This is the caveat on measuring the tail against the pod end: POD-FILLED-DURATION is the
        // pod's INTENDED length, and only the position-0 ad is server-stitched -- the rest is
        // presumably CSAI, which never reaches the m3u8. So these fixtures cannot validate the
        // pod-end arithmetic end to end, and their large negative tails follow from that rather
        // than from a bug. A logged-in session's break duration does track the full pod (field
        // logs: 74.3/83.8/67.8s for pods of 3/2/2), which is why the reference is still right.
        // A whole-pod capture is the convergence this message predicts: every ad stitched, so the
        // stitched media covers the declared pod (FILLED-DURATION floors each ad to whole seconds,
        // and the count here rounds each short final segment up to 2s, so media >= pod).
        for (const r of rows.filter((x) => x.whole)) {
            assert.ok(r.mediaSec >= r.podSec && r.mediaSec <= r.podSec + 8,
                r.name + ': a whole pod should stitch about its declared ' + r.podSec + 's, got ' + r.mediaSec + 's');
        }
        for (const r of rows.filter((x) => !x.whole)) {
            assert.ok(r.podSec > r.mediaSec * 2,
                r.name + ': the declared pod (' + r.podSec + 's) no longer dwarfs the stitched ad '
              + 'media (' + r.mediaSec + 's). If these have converged, an anonymous capture now '
              + 'sees a whole pod and the fixture set CAN validate the pod-end measurement.');
        }
    });

    // No single multiplier maps pod length to pod seconds, which is why the attribute is read.
    check('fixtures: pod seconds cannot be derived from pod length', () => {
        // Collect PAIRS, not a map keyed on length: the sharpest evidence is that pod length 1
        // appears with both 15s and 30s, and a Map would quietly drop one of them -- which is
        // exactly what the first version of this check did.
        const pairs = new Set();
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            for (const poll of fx.mediaPolls.filter((t) => t.includes('twitch-stitched-ad'))) {
                const len = (poll.match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/) || [])[1];
                const sec = (poll.match(/X-TV-TWITCH-AD-POD-FILLED-DURATION="([0-9.]+)"/) || [])[1];
                if (len && sec) { pairs.add(len + ':' + sec); }
            }
        }
        assert.ok(pairs.size >= 3, 'expected several pod shapes, got ' + [...pairs]);
        const ratios = new Set([...pairs].map((kv) => {
            const [len, sec] = kv.split(':');
            return (Number(sec) / Number(len)).toFixed(3);
        }));
        assert.ok(ratios.size > 1,
            'every captured pod shares a seconds-per-ad ratio (' + [...ratios] + '), so this set '
          + 'can no longer show that POD-FILLED-DURATION must be read rather than computed. '
          + 'pairs: ' + [...pairs].join(' '));
        // Same pod length, different declared seconds: no multiplier can be right.
        const byLen = new Map();
        for (const kv of pairs) {
            const [len, sec] = kv.split(':');
            byLen.set(len, (byLen.get(len) || new Set()).add(sec));
        }
        const ambiguous = [...byLen].filter(([, secs]) => secs.size > 1);
        assert.ok(ambiguous.length > 0,
            'no pod length in this set appears with two different declared durations, which is '
          + 'the clearest form of the evidence; pairs: ' + [...pairs].join(' '));
    });
}

// ---------------------------------------------------------------------------
// The only fixture with trailing context, and so the only one that can exercise the post-break
// tail with a POSITIVE value. Every other capture stops at or before the break's end, which is
// why all of their tails are negative and why the tail measurement had never been validated.
// The four-phase anatomy of an SSAI break, pinned against the two fixtures complete enough to
// show it. The point is phase 2: ad segments arrive incrementally at about one per poll and peak
// at ceil(DURATION / segment duration), so the ad-segment count measures how much of the ad the
// capture SAW, not how much Twitch stitched. Every 30.2s fixture in the set tops out well short
// of its 16, which is the same truncation that once read as "Twitch marks one ad per pod".
// v68.5.45: the fast-autoplay reorder log said "prior break exhausted Source-tier" even when the
// exhaustion was this break. LastBreakUsedEscapeHatch is set at the autoplay commit and read at
// the next backup-search entry, and on a long break that is the same break -- a field log on
// channel `warn` (v129, 76.6s CSAI-only break) printed the line directly after "Autoplay backup
// committed ... after 4 Source type(s) ad-laden". processM3U8 has no behavioural tests, so this
// asserts the branch at source level, including the condition, which is what catches a mutation
// to `if (false)`.
// v68.5.46: the CSAI counter matched its ad host by substring, so any URL merely CONTAINING
// edge.ads.twitch.tv counted as a client-side ad request -- and in vaft that both logged
// "vaft never saw this ad" about a stranger's URL and armed the playlist capture. The blocking
// decision beside it (shouldBlockVodAdRequest) had always parsed the host properly; only the
// counter was guessing. Ported from rrro0orrr/TwitchAdSolutions, which fixed the same thing.
// video-swap-new built a RegExp by interpolating a variant URL from the remote master playlist:
// `new RegExp(`^.*(?=\n.*${lowResUrl})`, 'm')`. Replaced with a line scan in v1.100. The block
// is inlined because onFoundAd is serialized into the worker blob, so a helper would have needed
// registering in the blob's toString list -- the v68.5.34 trap. That means there is no function
// to extract, so the block's own source is sliced out and evaluated: a reimplementation here
// would be a copy, and a copy cannot catch the shipped code regressing.
function lowResLineScan() {
    console.log('--- video-swap-new: no RegExp built from a remote URL ---');
    const VSN_ALL = ['video-swap-new/video-swap-new.user.js',
                     'video-swap-new/video-swap-new-ublock-origin.js',
                     'video-swap-new/video-swap-new-ublock-origin-testing.js'];

    check('no script builds a RegExp from an interpolated value', () => {
        for (const file of VAFT.concat(VSN_ALL, ['strip/strip.user.js'])) {
            const hits = read(file).split('\n')
                .filter((l) => /new RegExp\(`/.test(l) && l.includes('${'));
            assert.deepStrictEqual(hits.map((l) => l.trim()), [],
                file + ' interpolates a value into a RegExp. If it is remote data (a playlist URL,'
                     + ' an attribute) its metacharacters make the match wrong at best and throw at'
                     + ' worst -- scan the lines instead, or escape deliberately and say why.');
        }
    });

    // Slice the inlined block out by brace depth and run it. Inputs in, lowResInf out.
    function scanner(file) {
        const lines = read(file).split('\n');
        const start = lines.findIndex((l) => l.trim() === 'let lowResInf = null;');
        assert.ok(start > 0, file + ': the lowResInf scan is gone');
        let depth = 0, end = -1;
        for (let i = start + 1; i < lines.length; i++) {
            depth += (lines[i].match(/{/g) || []).length - (lines[i].match(/}/g) || []).length;
            if (depth === 0) { end = i; break; }
        }
        assert.ok(end > start, file + ': could not bound the scan block');
        const body = lines.slice(start, end + 1).join('\n');
        assert.ok(body.includes('includes(lowResUrl)'), file + ': the scan no longer tests the URL');
        return new Function('encodingsM3u8', 'lowResUrl', body + '\nreturn lowResInf;');
    }

    const fx = require('./fixtures/midroll-stitched-ad-2026-12-01.json');

    // scanner() reads the file, asserts, and calls new Function on the slice -- every one of
    // which can throw. Called at loop top it would have thrown OUTSIDE check() and killed the
    // suite with no summary, which is the third time that shape has bitten on these two branches.
    for (const file of VSN_ALL) {
        check(file + ': finds the STREAM-INF line before a real variant URL', () => {
            const scan = scanner(file);
            assert.ok(fx.master, 'the fixture lost its master playlist');
            const urls = fx.master.split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
            assert.ok(urls.length >= 2, 'expected variant URLs in the master, got ' + urls.length);
            for (const url of urls) {
                const got = scan(fx.master, url);
                assert.ok(got && got.startsWith('#EXT-X-STREAM-INF'),
                    'expected the STREAM-INF line before ' + url.slice(0, 40) + ', got ' + got);
            }
        });

        // The four things the RegExp form got wrong. Each was verified against it: in order it
        // threw SyntaxError, returned null, matched the literal text 'undefined', and returned ''.
        check(file + ': survives the URL shapes a RegExp could not', () => {
            const scan = scanner(file);
            const pl = '#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://x/a(b.m3u8';
            assert.strictEqual(scan(pl, 'https://x/a(b.m3u8'), '#EXT-X-STREAM-INF:BANDWIDTH=1',
                "an unescaped '(' used to throw SyntaxError out of the worker -- no playlist");
            const plus = '#EXT-X-STREAM-INF:BANDWIDTH=2\nhttps://x/a.m3u8?s=1+2';
            assert.strictEqual(scan(plus, 'https://x/a.m3u8?s=1+2'), '#EXT-X-STREAM-INF:BANDWIDTH=2',
                "'+' and '?' in a query are metacharacters; the match silently failed");
            assert.strictEqual(scan('#EXT-X-STREAM-INF:X\nundefined', undefined), null,
                'a missing URL must not match -- the template stringified it to "undefined" and '
              + 'returned whichever line happened to precede that text');
            const crlf = '#EXT-X-STREAM-INF:BANDWIDTH=3\r\nhttps://x/a.m3u8';
            assert.strictEqual(scan(crlf, 'https://x/a.m3u8'), '#EXT-X-STREAM-INF:BANDWIDTH=3',
                'CRLF playlists never matched: \\r is a line terminator to both . and ^');
        });

        // video-swap-new 1.101. A variant without RESOLUTION is never put in streamInfo.Urls, so
        // the HEVC merge loop handed undefined to getStreamUrlForResolution, which threw on
        // .Resolution. The catch swallowed it and the clean backup was still served, but storing
        // BackupEncodings was skipped, so every ad-laden poll redid the full search. Driven through the shipped
        // setStreamInfoUrls on a real master, with a synthetic audio_only variant appended (no
        // captured master carries one yet).
        check(file + ': a variant without RESOLUTION is skipped, not thrown on', () => {
            const scope = load([extractFunction(file, 'parseAttributes'),
                                extractFunction(file, 'setStreamInfoUrls'),
                                extractFunction(file, 'getStreamUrlForResolution')],
                               ['setStreamInfoUrls', 'getStreamUrlForResolution'],
                               QUIET + '\nconst StreamInfosByUrl = {};');
            for (const bad of [undefined, null, {}, { Resolution: undefined }]) {
                assert.strictEqual(scope.getStreamUrlForResolution(fx.master, bad), null,
                    'expected null for ' + JSON.stringify(bad));
            }
            const audio = 'https://cdn.invalid/audio_only.m3u8';
            const master = fx.master.replace(/\s*$/, '')
                + '\n#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"\n' + audio + '\n';
            const si = { Urls: new Map() };
            scope.setStreamInfoUrls(si, master);
            assert.ok(!si.Urls.has(audio), 'test premise: a resolution-less variant is not in Urls');
            // The merge loop's own shape: every STREAM-INF line, looked up through Urls.
            const lines = master.split(/\r?\n/);
            const scan = scanner(file);
            let video = 0, skipped = 0;
            for (let j = 0; j < lines.length - 1; j++) {
                if (!lines[j].startsWith('#EXT-X-STREAM-INF')) { continue; }
                const lowResUrl = scope.getStreamUrlForResolution(master, si.Urls.get(lines[j + 1].trimEnd()));
                if (lowResUrl === null) { skipped++; assert.strictEqual(scan(master, lowResUrl), null); continue; }
                video++;
                assert.ok(master.includes(lowResUrl), 'resolved to a URL outside the master');
                assert.ok(/RESOLUTION=/.test(scan(master, lowResUrl)), 'video variant lost its STREAM-INF');
            }
            assert.strictEqual(skipped, 1, 'exactly the audio_only variant is skipped');
            assert.ok(video >= 2, 'the real video variants still resolve, got ' + video);
        });
    }
}

// The backup search's ordering, sliced out of processM3U8 by its own boundaries and run with the
// shipped declareOptions values -- processM3U8 itself has no harness yet, and a copy of the block
// here would pass against a regressed original. From 'let isDoingMinimalRequests' to the search loop.
function minimalRequestsOrder() {
    console.log('--- backup search order right after a reload ---');
    function orderer(file) {
        const src = read(file);
        const a = src.indexOf('            let isDoingMinimalRequests = false;');
        const b = src.indexOf('            for (let playerTypeIndex = ');
        assert.ok(a > 0 && b > a, file + ': could not bound the ordering block');
        const block = src.slice(a, b);
        assert.ok(block.includes('const playerTypesToTry'), file + ': ordering block lost playerTypesToTry');
        const opts = {};
        load([extractFunction(file, 'declareOptions')], ['declareOptions'], QUIET).declareOptions(opts);
        const run = new Function('streamInfo', 'PlayerReloadMinimalRequestsTime', 'PreferLowQualityBackup',
            'BackupPlayerTypes', 'PrerollOnlyBackupPlayerTypes', 'FastAutoplayFirstTry',
            QUIET + '\n' + block + '\nreturn { order: playerTypesToTry.slice(), minimal: isDoingMinimalRequests };');
        return (si, over) => {
            const o = Object.assign({}, opts, over || {});
            return run(Object.assign({ LastPlayerReload: 0, IsMidroll: true }, si), o.PlayerReloadMinimalRequestsTime,
                o.PreferLowQualityBackup, o.BackupPlayerTypes, o.PrerollOnlyBackupPlayerTypes, o.FastAutoplayFirstTry);
        };
    }
    for (const file of VAFT) {
        check(file + ': the search loop starts at 0 -- no fixed start offset survives', () => {
            const src = read(file);
            assert.ok(src.includes('for (let playerTypeIndex = 0; '), 'search loop does not start at 0');
            assert.ok(!/startIndex|PlayerReloadMinimalRequestsPlayerIndex/.test(src), 'a start offset is back');
        });
        check(file + ': right after a reload the committed type leads, the pinned/fast-autoplay head otherwise', () => {
            const order = orderer(file);
            const now = Date.now();
            // Mid-break early reload: the committed backup is what the player was on.
            let r = order({ LastPlayerReload: now, LastCommittedBackupPlayerType: 'mobile_web', PinnedBackupPlayerType: 'site' });
            assert.ok(r.minimal, 'expected the minimal-requests window');
            assert.strictEqual(r.order[0], 'mobile_web', 'committed type not first: ' + r.order.join(','));
            // Nothing committed yet (the reload at ad detection): the pinned type keeps the head,
            // which the old fixed index 2 skipped.
            r = order({ LastPlayerReload: now, PinnedBackupPlayerType: 'embed' });
            assert.strictEqual(r.order[0], 'embed', 'pinned type lost the head: ' + r.order.join(','));
            // Fast-autoplay head is kept too.
            r = order({ LastPlayerReload: now, LastBreakUsedEscapeHatch: true, FastAutoplayConsecutive: 0 });
            assert.strictEqual(r.order[0], 'autoplay', 'fast-autoplay head lost: ' + r.order.join(','));
            // A committed type known to carry ads this break is not promoted over clean ones.
            r = order({ LastPlayerReload: now, LastCommittedBackupPlayerType: 'popout',
                        LoggedBackupAdsByType: new Set(['popout']) });
            assert.notStrictEqual(r.order[0], 'popout', 'ad-laden committed type promoted: ' + r.order.join(','));
            assert.strictEqual(r.order[r.order.length - 1], 'popout', 'contamination reorder undone');
        });
        check(file + ': outside the reload window the order is untouched by the committed type', () => {
            const r = orderer(file)({ LastPlayerReload: 0, LastCommittedBackupPlayerType: 'mobile_web', PinnedBackupPlayerType: 'site' });
            assert.ok(!r.minimal);
            assert.strictEqual(r.order[0], 'site', 'pinned type should lead outside the window');
            assert.ok(r.order.indexOf('mobile_web') > 0, 'committed type promoted outside the window');
        });
    }
}

// v68.5.52. The break teardown resets the per-break counters and then, further down the same
// block, decides whether to reload -- so a decision that reads a counter after its reset reads 0.
// cycleRescuedCleanly did exactly that with TotalAllStrippedPolls, making its "freeze of <=2 polls"
// test always true (rrro0orrr/TwitchAdSolutions a06533c). Rather than pin that one field, this
// checks the whole class: within the teardown block, no field set to 0/false/null/'' is read on
// any later line. Capture the value beside hadStrippedSegments instead, as totalAllStrippedPolls is.
function teardownReadAfterReset() {
    console.log('--- break teardown: no counter is read after it is reset ---');
    for (const file of VAFT) {
        check(file + ': the break teardown reads no field after resetting it', () => {
            const lines = read(file).split('\n');
            const start = lines.findIndex((l) => l.includes('const hadStrippedSegments = streamInfo.NumStrippedAdSegments > 0;'));
            assert.ok(start > 0, 'teardown anchor (hadStrippedSegments) not found');
            let depth = 0, end = -1;
            for (let i = start; i < lines.length; i++) {
                const code = lines[i].replace(/\/\/.*$/, '').replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '');
                for (const c of code) { if (c === '{') { depth++; } else if (c === '}') { depth--; } }
                if (depth < 0) { end = i; break; }
            }
            assert.ok(end > start, 'could not find the end of the teardown block');
            const resetAt = new Map(), bad = [];
            for (let i = start; i <= end; i++) {
                const code = lines[i].replace(/\/\/.*$/, '');
                const m = code.match(/^\s*streamInfo\.([A-Za-z]+) = (?:0|false|null|'')\s*;\s*$/);
                if (m) { if (!resetAt.has(m[1])) { resetAt.set(m[1], i); } continue; }
                for (const [field, at] of resetAt) {
                    if (new RegExp('streamInfo\\.' + field + '\\b(?!\\s*=[^=])').test(code)) {
                        bad.push(field + ' reset at line ' + (at + 1) + ', read at line ' + (i + 1));
                    }
                }
            }
            assert.ok(resetAt.size >= 15, 'expected the teardown resets, found ' + resetAt.size);
            assert.ok(resetAt.has('TotalAllStrippedPolls'), 'TotalAllStrippedPolls is no longer reset here');
            assert.deepStrictEqual(bad, [], 'read after reset reads 0 -- capture it beside hadStrippedSegments');
        });
        check(file + ': cycleRescuedCleanly measures the freeze from the captured count', () => {
            const src = read(file);
            const cap = src.indexOf('const totalAllStrippedPolls = streamInfo.TotalAllStrippedPolls');
            const reset = src.indexOf('streamInfo.TotalAllStrippedPolls = 0;');
            assert.ok(cap > 0 && reset > cap, 'the count must be captured before the teardown zeroes it');
            assert.ok(/const cycleRescuedCleanly = [^;]*totalAllStrippedPolls <= 2/.test(src),
                'cycleRescuedCleanly no longer reads the captured count');
        });
    }
}

// v68.5.54. A CSAI-only (no-strip) break cleared IsUsingModifiedM3U8 and reloaded only if a
// backup had been committed, so after the HEVC/AV1 swap at ad detection a break with no committed
// backup left the player on the AVC-substituted master until some unrelated reload. The no-strip
// branch is sliced out of the teardown by its own boundaries and run with a fake streamInfo, so the
// shipped text is what runs; processM3U8 has no harness.
function restoreOriginalMaster() {
    console.log('--- end of a no-strip break restores the original master ---');
    function branch(file) {
        const lines = read(file).split('\n');
        const logAt = lines.findIndex((l) => l.includes("+ ' — clearing backup'"));
        assert.ok(logAt > 0, 'no-strip branch log not found');
        let start = logAt;
        while (start > 0 && lines[start].trim() !== 'if (!hadStrippedSegments) {') { start--; }
        assert.ok(start > 0, 'no-strip branch start not found');
        const indent = lines[start].match(/^\s*/)[0];
        const end = lines.findIndex((l, i) => i > start && l === indent + '} else {');
        assert.ok(end > start, 'no-strip branch end not found');
        const body = lines.slice(start + 1, end).join('\n');
        const run = new Function('streamInfo', 'postMessage', 'console', 'skipReloadAfterRelease', body);
        return (si, skip) => {
            const posted = [], logged = [];
            run(si, (m) => posted.push(m), { log: (m) => logged.push(String(m)) }, !!skip);
            return { posted, logged, si };
        };
    }
    for (const file of VAFT) {
        check(file + ': a no-strip break on the swapped master reloads (soft) back onto the original', () => {
            const r = branch(file)({ IsUsingModifiedM3U8: true, LastCommittedBackupPlayerType: null });
            assert.strictEqual(r.si.IsUsingModifiedM3U8, false);
            assert.deepStrictEqual(r.posted, [{ key: 'ReloadPlayer' }], 'expected one soft reload, got ' + JSON.stringify(r.posted));
            assert.ok(r.logged.some((l) => l.includes('reload follows (restoring the original master)')), 'the log must say a reload follows');
            assert.ok(!r.logged.some((l) => l.includes('without player action')), 'the log claims no player action before a reload');
            assert.ok(r.si.LastPlayerReload > 0 && r.si.ReloadTimestamps.length === 1, 'reload not recorded for the cooldown');
        });
        check(file + ': a committed backup still gets its one hard reload, not two', () => {
            const r = branch(file)({ IsUsingModifiedM3U8: true, LastCommittedBackupPlayerType: 'popout' });
            assert.deepStrictEqual(r.posted, [{ key: 'ReloadPlayer', kind: 'early' }]);
        });
        check(file + ': a plain no-strip break with no swap and no backup does nothing', () => {
            const r = branch(file)({ IsUsingModifiedM3U8: false, LastCommittedBackupPlayerType: null });
            assert.deepStrictEqual(r.posted, []);
            assert.ok(r.logged.some((l) => l.includes('without player action')));
        });
        // v68.5.58. The line said "CSAI-only" for every no-strip break, and with BackupSwapFirst
        // (the default) an SSAI break served from a backup strips nothing, so a field log of a
        // stitched 6s ad read as client-side. The wording now follows what the playlist carried.
        check(file + ': a no-strip break is named by what the playlist carried, not by the strip count', () => {
            const run = (seen, committed) => branch(file)({ IsUsingModifiedM3U8: false, LastCommittedBackupPlayerType: committed, AdSegmentsSeenThisBreak: seen });
            const first = (r) => r.logged.find((l) => l.includes('— clearing backup')) || '';
            // The field log that prompted this: a stitched 6s ad, autoplay committed.
            const ssai = first(run(true, 'autoplay'));
            assert.ok(ssai.startsWith('[AD DEBUG] Ad break with ad segments in the playlist (stripped 0; served from backup)'), ssai);
            assert.ok(!/CSAI|client-side/.test(ssai), 'an SSAI break is still called client-side: ' + ssai);
            // The CSAI fast path: all segments live, nothing committed.
            const csai = first(run(false, null));
            assert.ok(csai.startsWith('[AD DEBUG] Ad break with no ad segments in the playlist (stripped 0; any ad was client-side)'), csai);
            // Each half of the line rests on its own evidence: ad segments do not imply a backup.
            assert.ok(!first(run(true, null)).includes('served from backup'), 'a backup claimed with none committed: ' + first(run(true, null)));
            assert.ok(first(run(false, 'popout')).includes('; served from backup; any ad was client-side)'), first(run(false, 'popout')));
            assert.ok(!read(file).includes('CSAI-only ad break'), 'the old label is back');
        });
        // The flag the wording reads, driven by the shipped per-poll block over real polls.
        check(file + ': the per-break ad-segment flag is set by ad media, not by markers alone', () => {
            const src = read(file);
            const a = src.indexOf('if (!streamInfo.AdSegmentsSeenThisBreak) {');
            const endMark = 'streamInfo.AdSegmentsSeenThisBreak = true;\n                            break;\n                        }\n                    }\n                }';
            const b = src.indexOf(endMark, a);
            assert.ok(a > 0 && b > a, 'per-poll flag block not found');
            const run = new Function('streamInfo', 'textStr', src.slice(a, b + endMark.length));
            const fx = require('./fixtures/midroll-complete30-2026-12-02.json');
            const si = { AdSegmentsSeenThisBreak: false };
            const firstAd = fx.mediaPolls.findIndex((t) => t.includes('twitch-stitched-ad'));
            // The marker poll carries the ad only as prefetch hints: markers, no ad media yet.
            run(si, fx.mediaPolls[firstAd]);
            assert.strictEqual(si.AdSegmentsSeenThisBreak, false, 'set by the marker poll, which has no ad segment');
            for (const t of fx.mediaPolls) { run(si, t); }
            assert.strictEqual(si.AdSegmentsSeenThisBreak, true, 'a stitched break never set the flag');
            // Reset where a break is detected, or every later break inherits the first one's answer.
            const det = src.indexOf('streamInfo.AdPodEndAt = declared.podEndMs;');
            assert.ok(det > 0 && src.slice(det, det + 300).includes('streamInfo.AdSegmentsSeenThisBreak = false;'),
                'the flag is not reset at break detection');
        });
    }
}

// v68.5.55. A soft-reload option for no-strip breaks shipped from v68.5.0 with its choice inside the
// stripped-only branch, so it never took effect, and was removed. Fail if it comes back (the fork still
// carries a copy) rather than let a no-op setting be documented as working a second time.
function removedSoftReloadOption() {
    console.log('--- the no-op no-strip soft-reload option stays removed ---');
    for (const file of VAFT) {
        check(file + ': no SoftReloadNoStrip, no post-ad kind, no softReloadNoStrip key', () => {
            const src = read(file);
            assert.ok(!/SoftReloadNoStrip|softReloadNoStrip|'post-ad'/.test(src), 'the removed option is back');
        });
    }
}

// Twitch writes a twitch-stream-source DATERANGE with STREAM-SOURCE="live" at the exact end of
// the last stitched ad, yet the playlist keeps the ad markers for many more polls while the ad
// block is held. v68.5.56 logs that gap; it is a measurement, not a control input. The counts
// below are read from the committed fixtures, which is the evidence the log line exists for.
// v68.5.59, on by default since v68.5.76. LiveMarkerBreakEnd: once Twitch's live marker proves the stitched ads are over
// and live content follows the held ad block, the leftover markers count as clean, so the usual
// 3-clean-poll rule ends the break ~15 polls sooner -- and the same test stops those leftovers
// opening a second break. The decision block is sliced out of processM3U8 by its own boundaries and
// replayed over real captures through a model of the start/end rule, flag on and off.
function liveMarkerBreakEnd() {
    console.log('--- default on: a break ends on the live marker, not when the held ad markers age out ---');
    for (const file of VAFT) {
        check(file + ': LiveMarkerBreakEnd is on by default, off only on the exact string false, and reaches the worker', () => {
            const src = read(file);
            assert.ok(src.includes('scope.LiveMarkerBreakEnd = true;'), 'default must be on');
            assert.ok(src.includes('LiveMarkerBreakEnd = ${LiveMarkerBreakEnd};'), 'not injected into the worker');
            // Run the shipped parse block against each stored value.
            const at = src.indexOf("const lsLiveMarkerBreakEnd = localStorage.getItem('twitchAdSolutions_liveMarkerBreakEnd');");
            const end = src.indexOf('\n        }\n', src.indexOf("} else if (lsLiveMarkerBreakEnd !== null", at)) + 10;
            assert.ok(at > 0 && end > at, 'parse block not found');
            const block = src.slice(at, end);
            const run = (stored) => {
                const logs = [];
                const out = new Function('localStorage', 'console', 'let LiveMarkerBreakEnd = true;\n' + block + '\nreturn LiveMarkerBreakEnd;')(
                    { getItem: () => stored }, { log: (m) => logs.push(String(m)) });
                return { on: out, logs };
            };
            const unset = run(null), opted = run('true'), off = run('false'), typo = run('False');
            assert.deepStrictEqual([unset.on, unset.logs.length], [true, 0], 'unset: on, silent');
            assert.deepStrictEqual([opted.on, opted.logs.length], [true, 0], 'the old opt-in value: on, silent');
            assert.strictEqual(off.on, false, 'false must turn it off');
            assert.ok(off.logs.some((l) => /DISABLED via localStorage/.test(l)), off.logs.join(' | '));
            assert.strictEqual(typo.on, true, 'an unexpected value must leave it on');
            assert.ok(typo.logs.some((l) => /stays ON/.test(l)), 'an unexpected value must be reported');
            assert.ok(src.includes('${getLiveMarkerAdOver.toString()}'), 'helper not serialized into the blob');
            // The recovery snapshot must never be a playlist that still holds ad segments.
            assert.ok(src.includes("if (!rawAdTags && !streamInfo.IsShowingAd && textStr.indexOf('#EXTINF') !== -1) {"),
                'the clean-native snapshot must key on the raw marker test');
        });
    }
    const fns = load([extractFunction(VAFT[0], 'getDeclaredAdWindow'), extractFunction(VAFT[0], 'getLiveMarkerAdOver'),
                      extractFunction(VAFT[0], 'getHeldAdSegmentUrls')],
                     ['getDeclaredAdWindow', 'getLiveMarkerAdOver', 'getHeldAdSegmentUrls'], QUIET);
    const over = fns.getLiveMarkerAdOver;
    const heldUrls = fns.getHeldAdSegmentUrls;
    const ad = (start, dur) => '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="'
        + start + '",DURATION=' + dur + ',X-TV-TWITCH-AD-POD-POSITION="0"';
    const live = (start) => '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="'
        + start + '",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"';
    const segs = (kind, n) => Array.from({ length: n }, (_, i) => '#EXTINF:2.000,' + kind + '\nhttps://x.invalid/' + kind + i + '.ts');
    const AD0 = ad('2030-01-01T00:10:00.000Z', 6.241), LIVE = live('2030-01-01T00:10:06.241Z');
    check('helper: needs 4 live segments behind the held ads, not 3', () => {
        assert.strictEqual(over([AD0, LIVE].concat(segs('Amazon', 4), segs('live', 3)).join('\n'), 4).over, false);
        assert.strictEqual(over([AD0, LIVE].concat(segs('Amazon', 4), segs('live', 4)).join('\n'), 4).over, true);
    });
    check('helper: an ad segment at the edge is never over, however much live precedes it', () => {
        assert.strictEqual(over([AD0, LIVE].concat(segs('live', 10), segs('Amazon', 1)).join('\n'), 4).over, false);
    });
    check('helper: no live marker after the ad, never over', () => {
        assert.strictEqual(over([AD0].concat(segs('Amazon', 4), segs('live', 10)).join('\n'), 4).over, false);
    });
    check('helper: a later ad announced after the live marker reopens the break', () => {
        const t = [AD0, LIVE, ad('2030-01-01T00:10:20.000Z', 15.241)].concat(segs('Amazon', 4), segs('live', 8)).join('\n');
        assert.strictEqual(over(t, 4).over, false);
    });
    const decide = (src) => {
        const start = src.indexOf('const rawAdTags = hasAdTags(textStr) || SimulatedAdsDepth > 0;');
        const endMark = '        } else if (haveAdTags) {\n            streamInfo.LiveMarkerCleanPolls = 0;\n        }';
        const end = src.indexOf(endMark, start);
        assert.ok(start > 0 && end > start, 'decision block not found in processM3U8');
        return new Function('textStr', 'streamInfo', 'LiveMarkerBreakEnd', 'hasAdTags', 'SimulatedAdsDepth',
            'getLiveMarkerAdOver', 'getHeldAdSegmentUrls', 'reportUnmarkedAdSegments', 'AdSegmentCache', 'console',
            // The testing scripts' opt-in EarlyAdRelease lowers the threshold; left undefined here
            // (off), so these replays test the default path in all four files.
            'EarlyAdRelease', 'getDeclaredAdWindow',
            src.slice(start, end + endMark.length) + '\nreturn { haveAdTags, rawAdTags };');
    };
    // TTV-AB 42.0.0: a rebuilt player's first playlist listed ads 7 and 8 of a finished pod over live segments, with no
    // live marker. Markers of ads that ended before the first listed segment, with no ad segment, are not a new break.
    for (const file of VAFT) {
        check(file + ': ad markers left after their segments, with no live marker, do not open a break', () => {
            const run = decide(read(file));
            const pl = (ads, labels) => ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:500'].concat(ads,
                labels.map((l, i) => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(Date.parse('2030-01-01T00:10:00.000Z') + i * 2000).toISOString() + '\n#EXTINF:2.000,' + l + '\nhttps://x/' + i + '.ts')).join('\n');
            const live14 = Array(14).fill('live');
            const go = (text, flag) => {
                const logs = [];
                const si = { LiveMarkerCleanPolls: 0, CleanPlaylistCount: 0, IsShowingAd: false };
                const d = run(text, si, flag !== false, (x) => x.includes('twitch-stitched-ad'), 0, over, heldUrls, () => {}, new Map(), { log: (m) => logs.push(String(m)) }, undefined, fns.getDeclaredAdWindow);
                return { d, logs, si };
            };
            const left = go(pl([ad('2030-01-01T00:09:00.000Z', 30.241), ad('2030-01-01T00:09:30.241Z', 15.241)], live14));
            assert.strictEqual(left.d.haveAdTags, false, 'leftovers count as clean');
            assert.deepStrictEqual(left.logs, ["[AD DEBUG] Ad markers listed with no ad segment, every ad ended 14.5s before the playlist's first segment — leftovers of a finished break, not a new one"]);
            assert.strictEqual(left.si.LiveMarkerCleanPolls, 1);
            assert.strictEqual(go(pl([ad('2030-01-01T00:10:28.000Z', 30.241)], live14)).d.haveAdTags, true, 'a new ad announced at the edge, before its segments');
            assert.strictEqual(go(pl([ad('2030-01-01T00:09:50.000Z', 15.241)], live14)).d.haveAdTags, true, 'an ad ending inside the window');
            assert.strictEqual(go(pl([ad('2030-01-01T00:09:00.000Z', 30.241)], ['Amazon|1'].concat(live14))).d.haveAdTags, true, 'an ad segment still listed');
            assert.strictEqual(go(pl(['#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:09:00.000Z"'], live14)).d.haveAdTags, true, 'no declared end');
            assert.strictEqual(go(pl([ad('2030-01-01T00:09:00.000Z', 30.241), '#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:10:28.000Z"'], live14)).d.haveAdTags, true, 'a new marker without DURATION beside an old one');
            assert.strictEqual(go(pl([ad('2030-01-01T00:09:00.000Z', 30.241)], live14), false).d.haveAdTags, true, 'with LiveMarkerBreakEnd off, as before');
        });
    }
    // The shipped clean-poll count, sliced out of processM3U8's clean branch: a poll whose marker
    // has aged out but whose ad segments remain is cached and not counted.
    const countClean = (src) => {
        const start = src.indexOf('const heldAdUrls = rawAdTags ? [] : getHeldAdSegmentUrls(textStr);');
        const endMark = 'streamInfo.CleanPlaylistCount++;\n            }';
        const end = src.indexOf(endMark, start);
        assert.ok(start > 0 && end > start, 'clean-poll count not found in processM3U8');
        return new Function('textStr', 'streamInfo', 'rawAdTags', 'getHeldAdSegmentUrls', 'AdSegmentCache', 'console',
            src.slice(start, end + endMark.length));
    };
    // hasAdTags fires on exactly the polls containing twitch-stitched-ad (CLAUDE.md, 4,664 polls).
    // The model: a break starts on an ad-tagged poll and ends on the 3rd consecutive clean one.
    const simulate = (file, polls, flag) => {
        const src = read(file);
        const run = decide(src), count = countClean(src);
        const cache = new Map(), logs = [], si = { LiveMarkerCleanPolls: 0, CleanPlaylistCount: 0 };
        const log = { log: (m) => logs.push(String(m)) };
        // The real canary, on this replay's cache and log, so every replay also checks it stays
        // silent on Twitch's actual output.
        const report = new Function('AdSegmentCache', 'console',
            extractFunction(file, 'reportUnmarkedAdSegments') + '\nreturn reportUnmarkedAdSegments;')(cache, log);
        let showing = false, starts = 0, endAt = -1, firstCountedClean = -1, heldPolls = 0, heldRun = 0, maxHeldRun = 0, uncachedServed = 0;
        polls.forEach((t, i) => {
            const raw = t.includes('twitch-stitched-ad');
            si.IsShowingAd = showing;
            const d = run(t, si, flag, (x) => x.includes('twitch-stitched-ad'), 0, over, heldUrls, report, cache, log, undefined, fns.getDeclaredAdWindow);
            const h = d.haveAdTags;
            if (raw && !h && firstCountedClean < 0) { firstCountedClean = i; }
            if (h) { si.CleanPlaylistCount = 0; if (!showing) { showing = true; starts++; } }
            else if (showing) {
                const before = si.CleanPlaylistCount;
                count(t, si, d.rawAdTags, heldUrls, cache, log);
                if (si.CleanPlaylistCount === before) { heldPolls++; heldRun++; } else { heldRun = 0; }
                maxHeldRun = Math.max(maxHeldRun, heldRun);
                if (si.CleanPlaylistCount >= 3) { showing = false; si.CleanPlaylistCount = 0; endAt = i; }
            }
            // Any poll not on the ad path reaches the player as this playlist, unmodified -- during
            // the break's clean polls, and after it ends (with the flag, while the held block remains).
            if (!h && heldUrls(t).some((u) => !cache.has(u))) { uncachedServed++; }
        });
        return { starts, endAt, cache, logs, firstCountedClean, heldPolls, maxHeldRun, uncachedServed };
    };
    // fixture -> [break-end poll without the flag, with it]
    const cases = {
        'midroll-complete30-2026-12-02.json': [38, 25],
        'midroll-fulltail-2026-12-02.json': [25, 15],// poll 22 holds 2 ad segments after its marker aged out
        'midroll-longmarker-2026-12-01.json': [-1, 20],// the capture ends before the markers age out
        'midroll-2adpod-2026-12-03.json': [39, 27],// whole 2-ad pod: 12 polls (~24s) sooner
        'midroll-rotation-2026-12-03.json': [44, 32],
        'midroll-warn-2026-12-03.json': [60, 44],// whole 2-ad pod, logged out: 16 polls (~32s) sooner
    };
    for (const [name, [offEnd, onEnd]] of Object.entries(cases)) {
        for (const file of VAFT) {
            check(file + ': ' + name + ' ends at poll ' + onEnd + ' with the flag, ' + offEnd + ' without, and opens one break', () => {
                const polls = require('./fixtures/' + name).mediaPolls;
                const off = simulate(file, polls, false);
                const on = simulate(file, polls, true);
                assert.strictEqual(off.starts, 1);
                assert.strictEqual(off.endAt, offEnd);
                assert.strictEqual(off.firstCountedClean, -1, 'flag off must never override the markers');
                assert.strictEqual(on.starts, 1, 'leftover markers opened a second break');
                assert.strictEqual(on.endAt, onEnd);
                // Nothing counted clean before the live marker and 4 live segments behind the ads.
                const w = over(polls[on.firstCountedClean], 4);
                assert.ok(w.liveResumeMs > 0 && w.trailingLive >= 4, JSON.stringify(w));
                assert.ok(!polls.slice(0, on.firstCountedClean).some((t) => t.includes('twitch-stitched-ad') && over(t, 4).over));
                // Every held ad segment the player could now be handed is blanked by the fetch hook.
                const lines = polls[on.firstCountedClean].split('\n');
                const held = lines.filter((l, i) => i > 0 && lines[i - 1].startsWith('#EXTINF') && !lines[i - 1].includes(',live'));
                assert.ok(held.length > 0 && held.every((u) => on.cache.has(u.trim())), 'held ad segments not cached');
                assert.strictEqual(on.logs.filter((l) => l.includes('counting its leftover ad markers as clean')).length, 1, on.logs.join('\n'));
            });
        }
    }
    // Twitch can drop an ad's marker while some of its segments remain, so on the age-out exit they
    // can outlive it (midroll-fulltail poll 22: 2 DCM segments, no marker). hasAdTags calls
    // that poll clean. It must not count toward ending the break, and its ad segments must be
    // cached, because on the backup path nothing stripped the primary and the player is handed it.
    // The renamed-marker canary. Detection rests on the stitched-ad DATERANGE; if Twitch renamed it,
    // ads would play silently. Ad-labelled segments on an unmarked poll are LOGGED, never acted on.
    const canary = (cacheInit) => {
        const cache = new Map(cacheInit || []), lines = [];
        const fn = new Function('AdSegmentCache', 'console',
            extractFunction(VAFT[0], 'reportUnmarkedAdSegments') + '\nreturn reportUnmarkedAdSegments;')(cache, { log: (m) => lines.push(String(m)) });
        return { fn, cache, lines };
    };
    const renamed = ['#EXTM3U', '#EXT-X-DATERANGE:ID="x-1",CLASS="twitch-ssai-ad",START-DATE="2030-01-01T00:00:00.000Z"']
        .concat(segs('live', 3), ['#EXTINF:2.000,Amazon|123.0', 'https://x.invalid/a0.ts', '#EXTINF:2.000,DCM|9', 'https://x.invalid/a1.ts']).join('\n');
    check('canary: ad-labelled segments under an unknown marker are logged, naming the labels and the class', () => {
        const c = canary();
        assert.strictEqual(c.fn(renamed), true);
        assert.strictEqual(c.lines.length, 1);
        assert.ok(/2 segment\(s\) labelled as ads \(Amazon, DCM\)/.test(c.lines[0]), c.lines[0]);
        assert.ok(c.lines[0].includes('twitch-ssai-ad'), 'the new marker class must be named');
        assert.strictEqual(c.cache.size, 0, 'log-only: nothing may be cached or blanked');
    });
    check('canary: silent on live-only playlists, on leftovers already cached, and on a bare pipe', () => {
        const c = canary([['https://x.invalid/a0.ts', 1], ['https://x.invalid/a1.ts', 1]]);
        assert.strictEqual(c.fn(segs('live', 5).join('\n')), false);
        assert.strictEqual(c.fn(renamed), false, 'leftovers of a detected break are cached, not a rename');
        assert.strictEqual(c.fn('#EXTM3U\n#EXTINF:2.000,live|x\nhttps://x.invalid/l.ts'), false, "'live' is not an ad label");
        assert.strictEqual(c.lines.length, 0);
    });
    check('canary: counter-deduped, first then every 50th, with the running total', () => {
        const c = canary();
        for (let i = 0; i < 120; i++) { c.fn(renamed); }
        assert.strictEqual(c.lines.length, 3);
        assert.ok(c.lines[2].includes('| 100 such playlist(s)'), c.lines[2]);
    });
    for (const file of VAFT) {
        check(file + ': the canary runs only on unmarked polls outside a break, and is serialized', () => {
            const src = read(file);
            assert.ok(src.includes('        if (!rawAdTags && !streamInfo.IsShowingAd) {\n            reportUnmarkedAdSegments(textStr);\n        }'));
            assert.ok(src.includes('${reportUnmarkedAdSegments.toString()}'));
        });
    }
    check('helper: getHeldAdSegmentUrls returns exactly the segments not labelled live', () => {
        const fx = require('./fixtures/midroll-fulltail-2026-12-02.json');
        const urls = heldUrls(fx.mediaPolls[22]);
        assert.strictEqual(urls.length, 2);
        assert.ok(!fx.mediaPolls[22].includes('twitch-stitched-ad'), 'poll 22 should have lost its marker');
        assert.deepStrictEqual(heldUrls(segs('live', 5).join('\n')), []);
        assert.deepStrictEqual(heldUrls(segs('live', 2).concat(segs('DCM', 1)).join('\n')), ['https://x.invalid/DCM0.ts']);
        const fs = require('fs'), path = require('path');
        for (const name of fs.readdirSync(path.join(__dirname, 'fixtures'))) {
            for (const t of require('./fixtures/' + name).mediaPolls) {
                const n = t.split('\n').filter((l) => l.startsWith('#EXTINF') && !l.includes(',live')).length;
                assert.strictEqual(heldUrls(t).length, n, name);
            }
        }
    });
    for (const file of VAFT) {
        check(file + ': on every fixture a break never ends, or hands over, while ad segments remain', () => {
            const fs = require('fs'), path = require('path');
            let held = 0;
            for (const name of fs.readdirSync(path.join(__dirname, 'fixtures'))) {
                const polls = require('./fixtures/' + name).mediaPolls;
                for (const flag of [false, true]) {
                    const r = simulate(file, polls, flag);
                    if (r.endAt >= 0) {
                        assert.deepStrictEqual(heldUrls(polls[r.endAt]).filter((u) => !r.cache.has(u)), [],
                            name + (flag ? ' (flag)' : '') + ': break ended on uncached ad segments');
                    }
                    assert.strictEqual(r.uncachedServed, 0, name + (flag ? ' (flag)' : '') + ': uncached ad segments handed to the player');
                    assert.ok(!r.logs.some((l) => l.includes('no known ad marker')), name + ': the renamed-marker canary fired on real output');
                    // The 12s slow path is not modelled; it cannot have decided first while held runs stay short.
                    assert.ok(r.maxHeldRun < 6, name + ': ' + r.maxHeldRun + ' held polls in a row');
                    if (!flag) { held += r.heldPolls; }
                }
            }
            assert.ok(held >= 1, 'no fixture exercised a held poll');
        });
    }
}

function liveResumeMarker() {
    console.log('--- playlist marked live before the break ended ---');
    const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                     ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
    // fixture -> ad-marked polls that already carry the live marker
    const cases = {
        'midroll-complete30-2026-12-02.json': 16,
        'midroll-fulltail-2026-12-02.json': 13,
        'midroll-longmarker-2026-12-01.json': 21,
        'midroll-2adpod-2026-12-03.json': 16,
        'midroll-rotation-2026-12-03.json': 16,
        'midroll-warn-2026-12-03.json': 21,
    };
    // DURATION is printed to the millisecond and rounds: the 2-ad pod's second ad is 6.240999997s
    // (its ID carries nanoseconds) but reads DURATION=6.241, so the computed end lands 1ms after
    // the live marker that Twitch places at the true end. Equal "to the millisecond" means within 1.
    const sameMs = (a, b) => Math.abs(a - b) <= 1;
    // The shipped per-poll update, sliced out of processM3U8 by its own boundaries and run as is.
    const updateBlock = (src) => {
        const start = src.indexOf('const liveResume = declaredNow.liveResumeMs || 0;');
        const endMark = 'streamInfo.AdPollsAfterLiveResume = 0;\n                }';
        const end = src.indexOf(endMark, start);
        assert.ok(start > 0 && end > start, 'per-poll live-resume update not found');
        return new Function('streamInfo', 'declaredNow', src.slice(start, end + endMark.length));
    };
    for (const [name, expected] of Object.entries(cases)) {
        check(name + ': the live marker starts exactly where the declared ad ends', () => {
            const fx = require('./fixtures/' + name);
            const first = fx.mediaPolls.map((t) => win(t)).find((d) => d.liveResumeMs > 0);
            assert.ok(first, 'no poll carried a live-resume marker');
            assert.ok(sameMs(first.liveResumeMs, first.endMs),
                'live marker ' + first.liveResumeMs + ' vs declared end ' + first.endMs);
        });
        check(name + ': ' + expected + ' ad-marked polls follow the live marker', () => {
            const fx = require('./fixtures/' + name);
            const run = updateBlock(read(VAFT[0]));
            const si = { AdLiveResumeAt: 0, AdPollsAfterLiveResume: 0 };
            let firstLive = 0;
            for (const t of fx.mediaPolls) {
                if (!t.includes('twitch-stitched-ad')) { continue; }
                const d = win(t);
                if (d.liveResumeMs > 0 && !firstLive) { firstLive = d.liveResumeMs; }
                run(si, d);
            }
            assert.strictEqual(si.AdPollsAfterLiveResume, expected);
            assert.strictEqual(si.AdLiveResumeAt, firstLive);
        });
    }
    check('no fixture reports a live return before its ad has ended', () => {
        const fs = require('fs'), path = require('path');
        for (const name of fs.readdirSync(path.join(__dirname, 'fixtures'))) {
            const fx = require('./fixtures/' + name);
            for (const t of fx.mediaPolls || []) {
                const d = win(t);
                if (d.liveResumeMs > 0) { assert.ok(d.liveResumeMs >= d.endMs - 1, name + ': live before the ad end'); }
            }
        }
    });
    const ad = (start, dur) => '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="'
        + start + '",DURATION=' + dur + ',X-TV-TWITCH-AD-POD-POSITION="0"';
    const src = (start, what) => '#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",START-DATE="'
        + start + '",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="' + what + '"';
    check('the session-level live source from before the break does not count', () => {
        const t = [src('2030-01-01T00:00:00.000Z', 'live'), ad('2030-01-01T00:10:00.000Z', 15.5),
                   src('2030-01-01T00:10:00.000Z', 'DCM|1')].join('\n');
        assert.strictEqual(win(t).liveResumeMs, 0);
    });
    check('a live source after the ad is the return to live', () => {
        const t = [src('2030-01-01T00:00:00.000Z', 'live'), ad('2030-01-01T00:10:00.000Z', 15.5),
                   src('2030-01-01T00:10:15.500Z', 'live')].join('\n');
        assert.strictEqual(win(t).liveResumeMs, Date.parse('2030-01-01T00:10:15.500Z'));
    });
    check('a later ad in the same window supersedes an earlier return to live', () => {
        const t = [ad('2030-01-01T00:10:00.000Z', 15.5), src('2030-01-01T00:10:15.500Z', 'live'),
                   ad('2030-01-01T00:10:20.000Z', 6.5)].join('\n');
        assert.strictEqual(win(t).liveResumeMs, 0);
    });
    check('of two live sources after the ad, the earlier is the return to live', () => {
        const t = [ad('2030-01-01T00:10:00.000Z', 15.5), src('2030-01-01T00:10:15.500Z', 'live'),
                   src('2030-01-01T00:10:40.000Z', 'live')].join('\n');
        assert.strictEqual(win(t).liveResumeMs, Date.parse('2030-01-01T00:10:15.500Z'));
    });
    check('per poll: a later ad clears a return to live already counted', () => {
        const run = updateBlock(read(VAFT[0]));
        const si = { AdLiveResumeAt: 0, AdPollsAfterLiveResume: 0 };
        const first = [ad('2030-01-01T00:10:00.000Z', 15.5), src('2030-01-01T00:10:15.500Z', 'live')];
        run(si, win(first.join('\n')));
        run(si, win(first.join('\n')));
        assert.strictEqual(si.AdPollsAfterLiveResume, 2);
        run(si, win(first.concat([ad('2030-01-01T00:10:20.000Z', 6.5)]).join('\n')));
        assert.strictEqual(si.AdLiveResumeAt, 0);
        assert.strictEqual(si.AdPollsAfterLiveResume, 0);
    });
    check('an ad source is not a return to live', () => {
        const t = [ad('2030-01-01T00:10:00.000Z', 15.5), src('2030-01-01T00:10:15.500Z', 'Amazon|2')].join('\n');
        assert.strictEqual(win(t).liveResumeMs, 0);
    });
    check('no ad, no return to live', () => {
        assert.strictEqual(win(src('2030-01-01T00:10:15.500Z', 'live')).liveResumeMs, 0);
    });
    for (const file of VAFT) {
        check(file + ': detection resets the live-resume state', () => {
            const s = read(file);
            const at = s.indexOf('streamInfo.AdPodEndAt = declared.podEndMs;');
            assert.ok(at > 0);
            const next = s.slice(at, at + 200);
            assert.ok(next.includes('streamInfo.AdLiveResumeAt = 0;') && next.includes('streamInfo.AdPollsAfterLiveResume = 0;'),
                'a break would report the previous break\'s marker');
        });
        check(file + ': the end-of-break line reports it with the sign phrased', () => {
            const s = read(file);
            const at = s.indexOf("tailNote += ', playlist marked live '");
            const fin = s.indexOf("console.log('[AD DEBUG] Finished blocking ads");
            assert.ok(at > 0 && fin > at, 'the note must be built before the Finished line prints it');
            const body = s.slice(at, fin);
            assert.ok(body.includes("'s before break end'") && body.includes("'s after break end'"));
            assert.ok(body.includes('(-sinceLiveSec).toFixed(1)'), 'a negative must be phrased, not printed');
        });
        check(file + ': the per-poll update is the same code as the primary file', () => {
            const a = read(VAFT[0]), b = read(file);
            const sl = (x) => x.slice(x.indexOf('const liveResume = declaredNow.liveResumeMs || 0;'),
                                      x.indexOf('streamInfo.AdPollsAfterLiveResume = 0;\n                }'));
            assert.ok(sl(b).length > 50);
            assert.strictEqual(sl(b), sl(a));
        });
    }
}

// The worker blob is a template literal, and a few main-scope values are pasted into it as
// source text. They used to be wrapped in hand-written single quotes, so a quote, backslash or
// line break in a value (a custom twitchAdSolutions_playerType, say) made the blob fail to parse
// and the worker never started. v68.5.57 / 1.103 quote them with JSON.stringify. These tests
// slice the shipped injection lines out of each file, render them with hostile values, and run
// the result.
function workerInjectionQuoting() {
    console.log('--- values injected into the worker blob are quoted safely ---');
    const nasty = 'a\'b"c\\d\ne${x} `f';
    const block = (src) => {
        const lines = src.split('\n');
        const start = lines.findIndex((l) => /^ +(ForceAccessTokenPlayerType|OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE) = '?\$\{/.test(l));
        assert.ok(start > 0, 'player-type injection line not found');
        const out = [];
        for (let i = start; i < lines.length && /^ +\w+ = '?\$\{.*\}'?;$/.test(lines[i]); i++) { out.push(lines[i].trim()); }
        return out;
    };
    const render = (lines, values) => {
        const names = lines.map((l) => l.split(' = ')[0]);
        const text = new Function(...names, 'return `' + lines.join('\n') + '`;')(...names.map((n) => values[n]));
        return new Function('let ' + names.join(', ') + ';\n' + text + '\nreturn {' + names.join(', ') + '};')();
    };
    for (const file of VAFT.concat(VSN)) {
        check(file + ': every injected value survives quotes, backslashes and line breaks', () => {
            const lines = block(read(file));
            assert.strictEqual(lines.length, file.startsWith('vaft') ? 6 : 4, 'unexpected injection lines: ' + lines.join(' | '));
            const values = {};
            for (const l of lines) { values[l.split(' = ')[0]] = nasty; }
            assert.deepStrictEqual(render(lines, values), values);
        });
        check(file + ': unset header values keep their null/undefined defaults', () => {
            const lines = block(read(file));
            const values = {};
            for (const l of lines) { const n = l.split(' = ')[0]; values[n] = /PLAYER_TYPE|PlayerType/.test(n) ? 'popout' : ''; }
            const got = render(lines, values);
            for (const l of lines) {
                const n = l.split(' = ')[0];
                if (/PLAYER_TYPE|PlayerType/.test(n)) { assert.strictEqual(got[n], 'popout'); continue; }
                assert.strictEqual(got[n], n === 'AuthorizationHeader' ? undefined : null, n);
            }
        });
        check(file + ': no hand-quoted value is pasted into source text', () => {
            const src = read(file);
            assert.ok(!/"'" \+ \w+ \+ "'"/.test(src) && !/= '\$\{\w+\}';/.test(src), 'a hand-quoted injection is back');
        });
    }
    // The worker's own blob URL is pasted in the same way. Until 68.5.142 / 1.116 / strip 1.22 it
    // was hand-quoted with only ' escaped (as %27, which also changed the URL), so a backslash or
    // line break broke the blob, and a URL object (new Worker(new URL(...)) is valid) threw on
    // .replaceAll. From StealthyGazer/TwitchAdSolutions a180b171.
    for (const file of VAFT.concat(VSN, ['strip/strip.user.js'])) {
        check(file + ': the worker blob URL is pasted in as a JSON string, exactly as given', () => {
            const src = read(file);
            const lines = src.split('\n').filter((l) => /const workerString = getWasmWorkerJs\(/.test(l));
            assert.strictEqual(lines.length, 1, 'blob URL line not found once');
            const run = (url) => {
                const text = new Function('twitchBlobUrl', 'return `' + lines[0].trim() + '`;')(url);
                let got;
                new Function('getWasmWorkerJs', text)((u) => { got = u; return ''; });
                return got;
            };
            const nasty = 'blob:https://www.twitch.tv/a\'b"c\\d\ne${x}`f';
            assert.strictEqual(run(nasty), nasty);
            assert.strictEqual(run(new URL('blob:https://www.twitch.tv/0f0e')), 'blob:https://www.twitch.tv/0f0e');
            // Any value pasted between quotes, other than inside a log line and the TwitchNoSub
            // marker string, which is a literal and not an interpolation.
            const quoted = src.split('\n').filter((l) => /'\$\{[^}]*\}'/.test(l) && !l.includes('console.log(') && !l.includes("'${patch_url}'"));
            assert.deepStrictEqual(quoted, [], 'a hand-quoted interpolation is back');
        });
    }
}

// Only a clean backup is pinned (xBandaku/TwitchAdSolutions 9f6f399, 1ecc961). Right after a reload,
// for a fully cached type, and for the last resort, the first answer is committed even with ads, and
// pinning it made the next break start on a type that had just served ads. The 360p shortcut is left
// alone on purpose. The pin block is sliced out of processM3U8 and run as shipped.
function pinCleanOnly() {
    console.log('--- backup pin: only a clean commit is pinned ---');
    const START = "                    if ((PinBackupPlayerType && backupPlayerType !== 'autoplay') || sourceQualityTypes.includes(backupPlayerType)) {";
    const AD = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXTINF:2.000,DCM|1\nad.ts\n';
    const CLEAN = '#EXTM3U\n#EXTINF:2.000,live\nlive.ts\n';
    for (const file of VAFT) {
        const run = (type, m3u8, pinSetting, previousPin) => {
            const src = read(file);
            const a = src.indexOf(START);
            const b = src.indexOf('\n                    }\n', a);
            assert.ok(a > 0 && b > a, 'pin block not found');
            const logs = [];
            const si = { PinnedBackupPlayerType: previousPin || null };
            // The pin reads the commit's verdict (backupCommitHasAds, 68.5.118), which the search sets from the playlist.
            new Function('streamInfo', 'backupPlayerType', 'backupM3u8', 'PinBackupPlayerType', 'sourceQualityTypes', 'backupCommitHasAds', 'console',
                src.slice(a, b + '\n                    }'.length))(
                si, type, m3u8, pinSetting, ['embed', 'site', 'popout'], m3u8.includes('twitch-stitched-ad'), { log: (m) => logs.push(String(m)) });
            return { pin: si.PinnedBackupPlayerType, logs };
        };
        check(file + ': a clean Source backup is pinned, as before', () => {
            assert.strictEqual(run('site', CLEAN, true).pin, 'site');
            assert.strictEqual(run('embed', CLEAN, false).pin, 'embed', 'Source types pin even with the setting off, as before');
        });
        check(file + ': an ad-laden backup is not pinned, and the previous pin is kept', () => {
            const r = run('site', AD, true, 'popout');
            assert.strictEqual(r.pin, 'popout');
            assert.strictEqual(r.logs.length, 1);
            assert.ok(/Backup \(site\) carried ads — not pinning it/.test(r.logs[0]), r.logs[0]);
        });
        check(file + ': autoplay is still never pinned', () => {
            assert.strictEqual(run('autoplay', CLEAN, true).pin, null);
        });
    }
    check('strip: no call to a function strip does not define', () => {
        const src = read('strip/strip.user.js');
        assert.ok(!src.includes('allSegmentsAreAdSegments') && !src.includes('AllSegmentsAreAdSegments'), 'the dead toggle is back');
        assert.ok(!src.includes('postTwitchWorkerMessage(') || src.includes('function postTwitchWorkerMessage('),
            'strip calls postTwitchWorkerMessage without defining it');
    });
}

// The all-stripped recovery cache. It is refilled only by ad polls that still carry a live segment
// and was never cleared, so an all-ad poll could replay segments cached in a break hours earlier:
// 403 per segment, Error #2000. A cache over 30s old is no longer replayed.
// (xBandaku/TwitchAdSolutions 4ed37b8.) Runs each file's shipped stripAdSegments in a scope built
// from that file's own declareOptions, since vaft and video-swap-new name their options differently.
// The tracking-URL rewrite in every strip path. Only a line containing the rewrite regex's literal
// prefix can match it, so each file checks for that prefix before running the regex, which skips
// the regex on all but a few lines of every playlist (vaft ad poll ~51us -> ~41us; video-swap-new,
// which strips every poll it serves, ~19us -> ~12us per clean poll). The check is a copy of the regex's prefix,
// so it must stay one: widening the regex (to the X-TTV-MAF-AD- namespace, say) without the check
// would silently skip the lines the wider regex was written for. Runs the shipped strip path,
// because tests/test.js exercises the rewrite only on its own copy.
function adUrlRewrite() {
    console.log('--- tracking-URL rewrite: the prefix check matches the regex ---');
    const FILES = VAFT.concat(VSN, ['strip/strip.user.js']);
    const ATTRS = ['X-TV-TWITCH-AD-URL', 'X-TV-TWITCH-AD-CLICK-TRACKING-URL', 'X-TV-TWITCH-AD-FIRST-QUARTILE-URL', 'X-TV-TWITCH-AD-IMPRESSION-URLS'];
    const dr = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:00:00.000Z",DURATION=30.0,'
        + ATTRS.map((a, i) => a + '="https://tracker' + i + '.invalid/x"').join(',');
    const other = '#EXT-X-DATERANGE:ID="m",CLASS="twitch-maf-ad",X-TTV-MAF-AD-CLICK-URL="https://keep.invalid/y"';
    const PLAYLIST = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:100', dr, other,
        '#EXTINF:2.000,live', 'https://x.invalid/live1.ts', '#EXTINF:2.000,DCM|1', 'https://x.invalid/ad1.ts'].join('\n');
    const run = (file) => {
        if (file.startsWith('strip/')) {
            const body = 'const console = { log() {} };\nlet AdSegmentCache = new Map(), NumStrippedSegments = 0, ReloadPlayerAfterAds = false;\n'
                + 'const postMessage = () => {};\n' + extractFunction(file, 'stripAdSegments') + '\nreturn stripAdSegments(PLAYLIST, false);';
            return new Function('PLAYLIST', body)(PLAYLIST);
        }
        const decl = extractFunction(file, 'declareOptions');
        const keys = Object.keys(new Function(decl + '\nconst o = {}; declareOptions(o); return o;')());
        const body = 'const console = { log() {} };\n'
            + ['declareOptions', 'hasAdTags', 'createStreamInfo', 'stripAdSegments'].map((n) => extractFunction(file, n)).join('\n')
            + '\nconst __o = {}; declareOptions(__o);\n'
            + keys.map((k) => 'let ' + k + ' = __o.' + k + ';').join('\n')
            + "\nreturn stripAdSegments(PLAYLIST, false, createStreamInfo('somechannel', '#EXTM3U', '?sig=x'));";
        return new Function('PLAYLIST', 'postMessage', body)(PLAYLIST, () => {});
    };
    for (const file of FILES) {
        check(file + ': the shipped strip path rewrites every ad tracking URL and nothing else', () => {
            const out = run(file);
            for (const a of ATTRS) { assert.ok(out.includes(a + '="https://twitch.tv"'), a + ' not rewritten'); }
            assert.ok(!/tracker\d\.invalid/.test(out), 'a tracking URL survived');
            assert.ok(out.includes('X-TTV-MAF-AD-CLICK-URL="https://keep.invalid/y"'), 'a line the regex does not match was changed');
        });
        check(file + ': the prefix check before the rewrite is the regex\'s own literal prefix', () => {
            const src = read(file);
            const sites = src.split('\n').map((l, i) => [l, src.split('\n')[i + 1] || '']).filter(([l, n]) => /\.replaceAll\(/.test(l + n) && /X-TV-TWITCH-AD|AD_URL_REWRITE|AdUrlRewrite/.test(l + n) && /\.includes\('/.test(l));
            assert.strictEqual(sites.length, 1, 'expected one guarded rewrite site, found ' + sites.length);
            const literal = sites[0][0].match(/\.includes\('([^']+)'\)/)[1];
            const re = src.match(/\/\((X-TV-TWITCH-AD\(\?:-\[A-Z\]\+\)\*-URLS\?=")\)\[\^"\]\*\("\)\/g/);
            assert.ok(re, 'rewrite regex not found in its expected form');
            const after = re[1].slice(literal.length);
            assert.ok(re[1].startsWith(literal), 'the regex no longer starts with ' + literal);
            assert.ok(!/^[?*{|]/.test(after), 'the character after the literal makes it optional: ' + after.slice(0, 5));
        });
    }
}

// Every StreamInfo field is declared in createStreamInfo. A field first assigned later gives the
// object a second shape in V8, and it is the convention the field counts above rely on. Five vaft
// fields and four video-swap-new ones were set only later, until vaft 68.5.72 / video-swap-new 1.110.
function streamInfoFieldsDeclared() {
    console.log('--- every StreamInfo field is declared up front ---');
    for (const file of VAFT.concat(VSN)) {
        check(file + ': no StreamInfo field is first created by assignment', () => {
            const declared = new Set((extractFunction(file, 'createStreamInfo').match(/^\s{12}[A-Za-z_]\w*:/gm) || []).map((x) => x.trim().slice(0, -1)));
            const assigned = new Set([...read(file).matchAll(/\bstreamInfo\.([A-Z]\w*)\s*(?:=(?!=)|\+\+|\+=|-=)/g)].map((m) => m[1]));
            assert.deepStrictEqual([...assigned].filter((f) => !declared.has(f)), []);
        });
    }
}

// The "Blocking ads" banner is updated on every playlist poll. Assigning textContent replaces the
// text node even when the text is the same, so every poll was a DOM mutation, waking any other
// extension's MutationObserver (one record per write, measured on a live page). The write is now
// skipped when the text is unchanged. style.display is left as it is: per CSSOM, setting the value
// it already has changes nothing. Runs the shipped updateAdblockBanner in the vaft and
// video-swap-new files against a fake page; strip's write sits in a worker listener and is checked
// by source.
function bannerWriteGuard() {
    console.log('--- banner: an unchanged text is not rewritten ---');
    const fakePage = () => {
        let text = '', writes = 0;
        const P = { get textContent() { return text; }, set textContent(v) { text = String(v); writes++; } };
        const div = { P, style: { display: 'none' } };
        const root = { isConnected: true, querySelector: (sel) => sel === '.tas-adblock-overlay' ? div : null };
        const document = { querySelector: (sel) => sel === '.video-player' ? root : null };
        return { document, div, writes: () => writes, text: () => text };
    };
    const run = (file, updates) => {
        const page = fakePage();
        const body = 'let cachedPlayerRootDiv = null, isActivelyStrippingAds = false;\n'
            + 'const playerBufferState = { isLive: true };\n'
            + 'const live = { player: { core: {} }, state: { props: { content: { type: "live" } } } };\n'
            + 'let twitchPlayerAndState = live;\n'
            + 'const getPlayerAndState = () => live, hideTwitchAdOverlays = () => {};\n'
            + extractFunction(file, 'updateAdblockBanner')
            + '\nfor (const u of updates) { updateAdblockBanner(u); }';
        new Function('document', 'updates', body)(page.document, updates);
        return page;
    };
    const ad = { hasAds: true, isMidroll: true, isStrippingAdSegments: false, activeBackupPlayerType: 'embed' };
    for (const file of VAFT.concat(VSN)) {
        check(file + ': repeated identical updates write the banner text once', () => {
            const page = run(file, [ad, ad, ad, ad]);
            assert.strictEqual(page.writes(), 1);
            assert.strictEqual(page.text(), 'Blocking midroll ads (embed)');
            assert.strictEqual(page.div.style.display, 'block');
        });
        check(file + ': a changed update still rewrites it, and the banner still hides', () => {
            const page = run(file, [ad, Object.assign({}, ad, { activeBackupPlayerType: 'popout' }), Object.assign({}, ad, { hasAds: false, activeBackupPlayerType: 'popout' })]);
            assert.strictEqual(page.writes(), 2);
            assert.strictEqual(page.text(), 'Blocking midroll ads (popout)');
            assert.strictEqual(page.div.style.display, 'none');
        });
    }
    check('strip/strip.user.js: the banner text is written only when it changed', () => {
        const writes = read('strip/strip.user.js').split('\n').filter((l) => /\.P\.textContent\s*=[^=]/.test(l));
        assert.deepStrictEqual(writes.map((l) => l.trim()),
            ['if (adBlockDiv.P.textContent !== bannerText) { adBlockDiv.P.textContent = bannerText; }']);
    });
}

// The banner shows only while playerBufferState.isLive, which the buffer monitor set every tick
// from the player lookup. A tick that could not find the player read as not live and hid the banner,
// so it went missing on some breaks (field report, 2026-12-06). Unknown now keeps the last value.
function bannerLiveUnknown() {
    console.log('--- banner: an unreadable player is not "not live" ---');
    for (const file of VAFT) {
        const isLiveBlock = () => {
            const src = read(file);
            const a = src.indexOf('        const contentType = playerForMonitoringBuffering?.state?.props?.content?.type;');
            const b = src.indexOf('            playerBufferState.contentType = contentType;\n        }', a);
            assert.ok(a > 0 && b > a, 'block not found');
            return src.slice(a, b + '            playerBufferState.contentType = contentType;\n        }'.length);
        };
        const tick = (pfmb, state) => {
            const hides = [];
            new Function('playerForMonitoringBuffering', 'playerBufferState', 'updateAdblockBanner', isLiveBlock())(pfmb, state, (d) => hides.push(d));
            return hides;
        };
        check(file + ': a tick with no player, or no content type, leaves isLive and the banner alone', () => {
            for (const pfmb of [null, { state: {} }, { state: { props: {} } }, { state: { props: { content: {} } } }]) {
                const state = { isLive: true, contentType: 'live' };
                assert.deepStrictEqual(tick(pfmb, state), [], JSON.stringify(pfmb));
                assert.strictEqual(state.isLive, true);
            }
        });
        check(file + ': a player reporting vod or clip still hides the banner, and live restores it', () => {
            const state = { isLive: true, contentType: 'live' };
            assert.deepStrictEqual(tick({ state: { props: { content: { type: 'vod' } } } }, state), [{ hasAds: false }]);
            assert.deepStrictEqual([state.isLive, state.contentType], [false, 'vod']);
            assert.deepStrictEqual(tick({ state: { props: { content: { type: 'live' } } } }, state), []);
            assert.strictEqual(state.isLive, true);
        });
        check(file + ': a banner hidden for non-live content says so once per break', () => {
            let display = 'none';
            const div = { P: { textContent: '' }, style: { get display() { return display; }, set display(v) { display = v; } } };
            const root = { isConnected: true, querySelector: (sel) => sel === '.tas-adblock-overlay' ? div : null };
            const logs = [];
            const state = { isLive: false, contentType: 'clip', loggedBannerNotLive: false };
            const upd = new Function('document', 'playerBufferState', 'console',
                'let cachedPlayerRootDiv = null, isActivelyStrippingAds = false; const hideTwitchAdOverlays = () => {};\n'
                + extractFunction(file, 'updateAdblockBanner') + '\nreturn updateAdblockBanner;')(
                { querySelector: (sel) => sel === '.video-player' ? root : null }, state, { log: (m) => logs.push(m) });
            const ad = { hasAds: true, isMidroll: true };
            upd(ad); upd(ad); upd(ad);
            assert.strictEqual(display, 'none');
            assert.strictEqual(logs.length, 1);
            assert.ok(logs[0].includes('content type clip'), logs[0]);
            upd({ hasAds: false }); upd(ad);
            assert.strictEqual(logs.length, 2, 'rearmed by the break ending');
            state.isLive = true; upd(ad);
            assert.strictEqual(display, 'block');
            assert.strictEqual(logs.length, 2);
        });
        check(file + ': contentType and loggedBannerNotLive are declared in playerBufferState', () => {
            const src = read(file);
            assert.ok(/\n        contentType: '',/.test(src) && /\n        loggedBannerNotLive: false,/.test(src));
        });
    }
}

// Log-only diagnostics (68.5.87). On 2026-12-06 four skipped-reload checks in a row printed no
// "behind live" figure, so the seekable-based latency the 7s checks rely on was unknown each time;
// describeLatencyForLog puts the player's own figure beside it. logRecoveryOutcome reports whether a
// recovery action (gap seek, wedge nudge or reload) worked, which the field logs
// could not show.
function recoveryDiagnostics() {
    console.log('--- recovery diagnostics: latency sources and recovery outcomes ---');
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    for (const file of VAFT) {
        const latency = (player) => new Function('getPlayerAndState', extractFunction(file, 'describeLatencyForLog') + '\nreturn describeLatencyForLog;')(() => (player === undefined ? null : { player }));
        check(file + ': describeLatencyForLog names why seekable is unusable, and reads the player figures beside it', () => {
            const d = latency();
            assert.strictEqual(d(null), 'latency: seekable no element, player not found');
            assert.strictEqual(d({ currentTime: 10, seekable: { length: 0 } }), 'latency: seekable empty, player not found');
            assert.strictEqual(d({ currentTime: 10, seekable: { length: 1, end: () => Infinity } }), 'latency: seekable not finite, player not found');
            assert.strictEqual(d({ currentTime: 10, seekable: { length: 1, end: () => 1e9 } }), 'latency: seekable out of range (999999990s), player not found');
            assert.strictEqual(d({ currentTime: 10, seekable: { length: 1, end: () => 13.25 } }), 'latency: seekable 3.3s, player not found');
            assert.strictEqual(d({ get seekable() { throw new Error('x'); } }), 'latency: seekable unreadable, player not found');
            const p = latency({ getLiveLatency: () => 2.04, getBufferDuration: () => 6.5 });
            assert.strictEqual(p({ currentTime: 0, seekable: { length: 0 } }), 'latency: seekable empty, player 2.0s, buffer 6.5s');
            assert.strictEqual(latency({})(null), 'latency: seekable no element, player no getLiveLatency');
            assert.strictEqual(latency({ getLiveLatency: () => { throw new Error('x'); } })(null), 'latency: seekable no element, player unreadable');
        });
        const outcome = (o) => {
            let timer = null, delay = 0, hidden = !!o.hidden0;
            const logs = [];
            let frames = 100;
            const mk = (t) => ({ currentTime: t, readyState: 4, paused: false, videoHeight: 1080, getVideoPlaybackQuality: () => ({ totalVideoFrames: frames }) });
            const v0 = mk(50);
            let cur = v0;
            const pbs = { inAdBreak: !!o.inAd, lastReloadAt: 1 };
            const run = new Function('getPlayerVideoElement', 'isDocumentHidden', 'setTimeout', 'console', 'playerBufferState', 'describeLatencyForLog', 'describeBufferedForLog',
                extractFunction(file, 'logRecoveryOutcome') + '\nreturn logRecoveryOutcome;')(
                () => cur, () => hidden, (fn, ms) => { timer = fn; delay = ms; }, { log: (m) => logs.push(m) }, pbs, () => 'latency: stub', () => 'buffered: stub');
            run(o.label || 'Test', o.ms || 3000);
            if (o.reloaded) { pbs.lastReloadAt = 2; }
            if (o.newElement) { cur = mk(7); } else { v0.currentTime += o.advance === undefined ? 3 : o.advance; }
            frames += o.decoded === undefined ? 180 : o.decoded;
            if (o.hidden1 !== undefined) { hidden = o.hidden1; }
            if (o.noElement) { cur = null; }
            timer();
            return { logs, delay };
        };
        check(file + ': logRecoveryOutcome reports the playhead, frames, readyState and latency after the delay', () => {
            const r = outcome({ label: 'In-ad buffer-gap seek', ms: 3000, inAd: true });
            assert.strictEqual(r.delay, 3000);
            assert.deepStrictEqual(r.logs, ['[AD DEBUG] In-ad buffer-gap seek outcome after 3s: playhead advanced 3.0s, 180 frames, readyState 4, paused false, 1080p, still in the ad break, latency: stub, buffered: stub']);
            const frozen = outcome({ advance: 0, decoded: 0 });
            assert.ok(frozen.logs[0].includes('playhead advanced 0.0s, 0 frames') && !frozen.logs[0].includes('ad break'), frozen.logs[0]);
        });
        check(file + ': after a reload it reports the new element, and frames are skipped when hidden at either end', () => {
            assert.ok(outcome({ newElement: true, ms: 6000 }).logs[0].includes('outcome after 6s: new element, now 7.0s, readyState 4'));
            assert.ok(outcome({ newElement: true, reloaded: true }).logs[0].includes('new element, now 7.0s, reloaded, readyState'));
            // A reload that keeps the element (iosSoftReload) must not be diffed as playback.
            const kept = outcome({ reloaded: true, advance: -380 }).logs[0];
            assert.ok(kept.includes('same element, now -330.0s, reloaded, readyState') && !kept.includes('advanced') && !kept.includes('frames'), kept);
            assert.ok(!outcome({ hidden0: true, hidden1: false }).logs[0].includes('frames'));
            assert.ok(!outcome({ hidden1: true }).logs[0].includes('frames'));
            assert.deepStrictEqual(outcome({ noElement: true }).logs, ['[AD DEBUG] Test outcome: no video element']);
        });
        const ranges = (list) => ({ length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] });
        check(file + ': describeBufferedForLog lists the ranges and the playhead, and never throws', () => {
            const d = new Function(extractFunction(file, 'describeBufferedForLog') + '\nreturn describeBufferedForLog;')();
            assert.strictEqual(d({ currentTime: 100.2, buffered: ranges([[90, 100.5], [126, 150.25]]) }), 'buffered 90.0-100.5 126.0-150.3 (playhead 100.2s)');
            assert.strictEqual(d({ currentTime: 0, buffered: ranges([]) }), 'buffered none (playhead 0.0s)');
            assert.strictEqual(d({ currentTime: 5, buffered: ranges([[0, 1], [2, 3], [4, 5], [6, 7], [8, 9], [10, 11]]) }), 'buffered 0.0-1.0 2.0-3.0 4.0-5.0 6.0-7.0 (+2 more) (playhead 5.0s)');
            assert.strictEqual(d(null), 'buffered: no element');
            assert.strictEqual(d({ currentTime: 1 }), 'buffered unreadable');
            assert.strictEqual(d({ get buffered() { throw new Error('x'); } }), 'buffered unreadable');
            assert.strictEqual(extractFunction(file, 'describeBufferedForLog'), extractFunction(VAFT[0], 'describeBufferedForLog'));
        });
        check(file + ': seekPastBufferGap seeks a stalled playhead to the next buffered range, and only then', () => {
            const seek = new Function(extractFunction(file, 'seekPastBufferGap') + '\nreturn seekPastBufferGap;')();
            const mk = (o) => Object.assign({ currentTime: 100.2, readyState: 1, paused: false, ended: false, buffered: ranges([[90, 100.5], [126, 150]]) }, o);
            const v = mk({});
            const r = seek(v);
            assert.strictEqual(v.currentTime, 126.05);
            assert.deepStrictEqual({ from: r.from, to: r.to, skipped: r.skipped.toFixed(2) }, { from: 100.2, to: 126.05, skipped: '25.85' });
            // A single range ahead of the playhead (the backup's data already gone) is a gap too.
            const one = mk({ buffered: ranges([[126, 150]]) });
            assert.ok(seek(one) && one.currentTime === 126.05);
            for (const o of [{ readyState: 3 }, { readyState: 4 }, { paused: true }, { ended: true }, { buffered: undefined }, { buffered: ranges([[90, 100.4]]) }, { buffered: ranges([[90, 100.5], [100.4, 110]]) }, { buffered: ranges([]) }]) {
                const w = mk(o);
                assert.strictEqual(seek(w), null, JSON.stringify(o));
                assert.strictEqual(w.currentTime, 100.2, 'no seek: ' + JSON.stringify(o));
            }
            assert.strictEqual(seek(null), null);
            const bad = mk({});
            Object.defineProperty(bad, 'buffered', { get() { throw new Error('x'); } });
            assert.strictEqual(seek(bad), null);
            assert.strictEqual(extractFunction(file, 'seekPastBufferGap'), extractFunction(VAFT[0], 'seekPastBufferGap'));
        });
        check(file + ': nudgeStuckDecoder seeks 2s ahead inside the playhead\'s own range when it has 4s ahead, and only then', () => {
            const nudge = new Function(extractFunction(file, 'nudgeStuckDecoder') + '\nreturn nudgeStuckDecoder;')();
            const mk = (o) => Object.assign({ currentTime: 380.4, readyState: 1, paused: false, ended: false, buffered: ranges([[352, 403.2]]) }, o);
            const v = mk({});
            const r = nudge(v);
            assert.deepStrictEqual(r, { from: 380.4, to: 382.4, skipped: 2, how: 'nudge' });
            assert.strictEqual(v.currentTime, 382.4);
            assert.ok(nudge(mk({ buffered: ranges([[300, 340], [352, 403.2]]) })), 'finds the range holding the playhead');
            assert.ok(nudge(mk({ currentTime: 351.9 })), 'just before a range counts as at it');
            for (const o of [{ readyState: 3 }, { paused: true }, { ended: true }, { buffered: undefined }, { buffered: ranges([[352, 384.3]]) }, { buffered: ranges([[300, 340]]) }, { buffered: ranges([[390, 420]]) }, { buffered: ranges([]) }]) {
                const w = mk(o);
                assert.strictEqual(nudge(w), null, JSON.stringify(o));
                assert.strictEqual(w.currentTime, 380.4);
            }
            const bad = mk({});
            Object.defineProperty(bad, 'buffered', { get() { throw new Error('x'); } });
            assert.strictEqual(nudge(bad), null);
            assert.strictEqual(extractFunction(file, 'nudgeStuckDecoder'), extractFunction(VAFT[0], 'nudgeStuckDecoder'));
            const gap = new Function(extractFunction(file, 'seekPastBufferGap') + '\nreturn seekPastBufferGap;')();
            assert.strictEqual(gap(mk({ currentTime: 100.2, buffered: ranges([[90, 100.5], [126, 150]]) })).how, 'gap');
        });
        // The in-ad block, run as shipped over monitor ticks: a gap seek first, a decoder nudge when frozen inside
        // the range with nothing ahead, at most twice a break, never while every backup has ads.
        const runInAd = (o) => {
            const src = read(file);
            const at = src.indexOf('        const inAdGapWindow = ');
            let depth = 0, seen = false, end = -1;
            for (let i = at; i < src.length; i++) { if (src[i] === '{') { depth++; seen = true; } else if (src[i] === '}') { depth--; if (seen && depth === 0) { end = i + 1; break; } } }
            const block = src.slice(at, end);
            const v = Object.assign({ currentTime: 380.4, readyState: 1, paused: false, ended: false, buffered: ranges([[352, 403.2]]) }, o.video || {});
            const pbs = Object.assign({ inAdBreak: true, gapJumpStuckTicks: 0, gapJumpLastPosition: undefined, allBackupsAdLaden: false, inAdNudges: 0 }, o.state || {});
            const logs = [], outcomes = [];
            const pm = { state: { props: { content: { type: 'live' } } }, player: { getHTMLVideoElement: () => v } };
            const nudgeStuckDecoder = new Function(extractFunction(file, 'nudgeStuckDecoder') + '\nreturn nudgeStuckDecoder;')();
            const tick = new Function('playerBufferState', 'isActivelyStrippingAds', 'DisableInAdGapSeek', 'playerForMonitoringBuffering', 'console', 'logRecoveryOutcome', 'nudgeStuckDecoder', block);
            for (let i = 0; i < (o.ticks || 4); i++) {
                tick(pbs, false, false, pm, { log: (m) => logs.push(m) }, (...a) => outcomes.push(a), nudgeStuckDecoder);
            }
            return { logs: logs.join('\n'), outcomes, v, pbs };
        };
        check(file + ': in a break, a playhead frozen inside buffered data is nudged after 3 frozen ticks, at most twice', () => {
            const r = runInAd({ ticks: 4 });
            assert.ok(Math.abs(r.v.currentTime - 382.4) < 1e-9, String(r.v.currentTime));
            assert.ok(r.logs.includes('In-ad decoder nudge — playhead 380.4s frozen 3 ticks inside buffered data (readyState 1); seeking 2.0s ahead to restart decoding [1/2]'), r.logs);
            assert.deepStrictEqual(r.outcomes, [['In-ad decoder nudge', 3000]]);
            assert.strictEqual(runInAd({ ticks: 3 }).v.currentTime, 380.4, 'not before 3 frozen ticks');
            // Still frozen after each nudge: a second one, then no more this break.
            const capped = runInAd({ ticks: 20 });
            assert.strictEqual(capped.pbs.inAdNudges, 2);
            assert.ok(Math.abs(capped.v.currentTime - 384.4) < 1e-9, String(capped.v.currentTime));
            assert.strictEqual(runInAd({ ticks: 8, state: { allBackupsAdLaden: true } }).v.currentTime, 380.4, 'blanked ad segments carry no frames by design');
            // A gap ahead is seeked past instead, and no nudge follows on the same tick.
            const g = runInAd({ ticks: 4, video: { currentTime: 100.2, buffered: ranges([[90, 100.5], [126, 150]]) } });
            assert.ok(g.logs.includes('In-ad buffer-gap seek') && !g.logs.includes('decoder nudge'), g.logs);
            const src = read(file);
            assert.ok(src.includes('if (e.data.hasAds) { playerBufferState.inAdNudges = 0; }'), 'reset at break start');
            assert.ok(/\n        inAdNudges: 0,/.test(src), 'declared in playerBufferState');
        });
        check(file + ': describeVariant reads the chosen variant off a real master, and is byte-identical in all four files', () => {
            const master = JSON.parse(read('tests/fixtures/midroll-warn-2026-12-03.json')).master;
            const dv = new Function(extractFunction(file, 'parseAttributes') + '\n' + extractFunction(file, 'describeVariant') + '\nreturn describeVariant;')();
            assert.strictEqual(dv(master, 'https://aps21.playlist.ttvnw.net/v1/playlist/Raba00e4d.m3u8'), '1920x1080 60fps avc1.64002A');
            assert.strictEqual(dv(master, 'https://aps21.playlist.ttvnw.net/v1/playlist/R8de73000.m3u8 '), '852x480 30fps avc1.4D401F');
            assert.strictEqual(dv(master.replace(/\n/g, '\r\n'), 'https://aps21.playlist.ttvnw.net/v1/playlist/R792e8c39.m3u8'), '640x360 30fps avc1.4D401F');
            assert.strictEqual(dv(master, 'https://example.com/none.m3u8'), '');
            assert.strictEqual(dv(null, 'x'), '');
            assert.strictEqual(dv(master, undefined), '');
            assert.strictEqual(extractFunction(file, 'describeVariant'), extractFunction(VAFT[0], 'describeVariant'));
            assert.ok(read(file).includes('${describeVariant.toString()}'), 'serialized into the worker blob');
        });
        check(file + ': the commit line notes the variant, and the playing resolution only when it differs', () => {
            const src = read(file);
            const a = src.indexOf("const variantNote = ");
            const note = src.slice(a, src.indexOf('\n', a));
            const run = (variant, playing) => new Function('backupVariant', 'currentResolution', note + '\nreturn variantNote;')(variant, playing);
            assert.strictEqual(run('1280x720 60fps avc1.4D401F', { Resolution: '1920x1080' }), ', variant 1280x720 60fps avc1.4D401F (playing 1920x1080)');
            assert.strictEqual(run('1920x1080 60fps avc1.64002A', { Resolution: '1920x1080' }), ', variant 1920x1080 60fps avc1.64002A');
            assert.strictEqual(run('', { Resolution: '1920x1080' }), '');
            assert.strictEqual(run('852x480 30fps avc1.4D401F', undefined), ', variant 852x480 30fps avc1.4D401F');
            assert.ok(src.includes("backupVariantByType[playerType] = describeVariant(encodingsM3u8, streamM3u8Url);"));
            // The testing pair notes signed-out backup tokens (715.0.71) between the cache note and the variant.
            assert.ok(src.includes(" : ' (warm cache)'}${variantNote}`);")
                || src.includes(" : ' (warm cache)'}${BackupTokensSignedOut ? (streamInfo.SignedInBackupFallback ? ', signed-in token (signed-out ones refused on this channel)' : ', signed-out token') : ''}${variantNote}`);"));
        });
        check(file + ': the break summary names the backup, the ad-laden types and the fresh tokens, read before the teardown clears them', () => {
            const fn = extractFunction(file, 'processM3U8');
            const a = fn.indexOf("const breakSummary = ");
            const b = fn.indexOf(";\n", a);
            const run = (si) => new Function('streamInfo', fn.slice(a, b + 1) + '\nreturn breakSummary;')(si);
            const notes = (...n) => new Set(n);
            assert.strictEqual(run({ LastCommittedBackupPlayerType: 'embed', LoggedBackupAdsByType: new Set(['site', 'popout', 'mobile_web']), BreakTokenFetches: 4, MainHeldForAdsAt: 0, BreakCommitNotes: notes() }),
                '; served from embed, 3 backup type(s) had ads, 4 fresh token(s)');
            assert.strictEqual(run({ LastCommittedBackupPlayerType: null, LoggedBackupAdsByType: null, BreakTokenFetches: 0, MainHeldForAdsAt: 0, BreakCommitNotes: notes() }),
                '; no backup committed, 0 backup type(s) had ads, 0 fresh token(s)');
            // Main held at the end (68.5.134): the 2026-12-09 aspen breaks read 'served from site' with the ad blanked on main.
            assert.strictEqual(run({ LastCommittedBackupPlayerType: 'site', LoggedBackupAdsByType: new Set(['site']), BreakTokenFetches: 9, MainHeldForAdsAt: 123, BreakCommitNotes: notes('mainheld') }),
                '; ended on main with its ad blanked (no backup in step with it; site served before that), 1 backup type(s) had ads, 9 fresh token(s)');
            assert.strictEqual(run({ LastCommittedBackupPlayerType: null, LoggedBackupAdsByType: null, BreakTokenFetches: 0, MainHeldForAdsAt: 123, BreakCommitNotes: notes('mainheld') }),
                '; ended on main with its ad blanked (no backup in step with it), 0 backup type(s) had ads, 0 fresh token(s)');
            assert.strictEqual(run({ LastCommittedBackupPlayerType: 'site', LoggedBackupAdsByType: null, BreakTokenFetches: 2, MainHeldForAdsAt: 0, BreakCommitNotes: notes('mainheld') }),
                '; served from site (main held for part of it), 0 backup type(s) had ads, 2 fresh token(s)');
            const fin = fn.indexOf("+ tailNote + breakSummary");
            assert.ok(a > 0 && fin > a, 'summary built before the Finished line uses it');
            assert.ok(fn.indexOf('streamInfo.LoggedBackupAdsByType.clear();', fin) > fin, 'and before the teardown clears the ad-laden set');
            assert.ok(fn.includes('backupColdTokenFetches++;\n') && /backupColdTokenFetches\+\+;\n\s*streamInfo\.BreakTokenFetches\+\+;/.test(fn), 'counted beside the per-search counter');
            assert.ok(fn.includes('streamInfo.LastCommittedBackupPlayerType = null;\n                streamInfo.BreakTokenFetches = 0;'), 'reset at break start');
            assert.ok(/BreakTokenFetches: 0,/.test(extractFunction(file, 'createStreamInfo')), 'declared in createStreamInfo');
        });
        check(file + ': the gap seek and both wedge actions log their outcome', () => {
            const src = read(file);
            const after = (a, b) => { const i = src.indexOf(a); return i > 0 && src.indexOf(b, i) > i && src.indexOf(b, i) - i < a.length + 120; };
            assert.ok(src.includes("v.currentTime = gapStart + 0.05;\n                            if (v.paused) { try { playerForMonitoringBuffering.player.play()?.catch?.(() => {}); } catch {} }\n                            logRecoveryOutcome(gapLabel, 3000);"));
            assert.ok(after("doTwitchPlayerTask(false, true, 'early', true);// the decoder is frozen", "logRecoveryOutcome('Post-break wedge reload', 6000);"));
            assert.ok(src.includes("doTwitchPlayerTask(true, false);\n                                            logRecoveryOutcome('Post-break wedge pause/play nudge', 3000);"));
            assert.ok(src.includes("', paused ' + v.paused + ', ' + describeLatencyForLog(v) + ', ' + describeBufferedForLog(v));\n"), 'the early-release outcome line carries the latency and the buffered ranges');
            assert.ok(src.includes("(v.videoHeight || '?') + 'p, ' + describeLatencyForLog(v) + ', ' + describeBufferedForLog(v) : 'no video element';"), 'and so does the 4s check');
        });
    }
}

// More break diagnostics (68.5.91), log-only. noteBackupCommit says why an ad-laden backup was served (a
// field break ended "served from embed" after "embed also has ads" with nothing between) and when a type that
// had ads comes back clean; describeReleaseJump puts the backup-to-main switch on three timelines; the
// stall pair times the frozen playhead during a break on the main thread.
function breakDiagnostics() {
    console.log('--- break diagnostics: commit reasons, release switch, in-break stall time ---');
    const braceFrom = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    for (const file of VAFT) {
        const note = (si) => {
            const logs = [];
            const fn = new Function('console', 'Date', extractFunction(file, 'noteBackupCommit') + '\nreturn noteBackupCommit;')({ log: (m) => logs.push(m) }, { now: () => 31000 });
            return { run: (t, r, a, fr) => fn(si, t, r, a, fr), logs };
        };
        check(file + ': noteBackupCommit names an ad-laden commit once per type and reason, and a type clean again once', () => {
            const si = { BreakCommitNotes: new Set(), LoggedBackupAdsByType: new Set(['embed']), AdBreakStartedAt: 1000 };
            const n = note(si);
            n.run('embed', 'last type tried, no fallback fetched', true);
            n.run('embed', 'last type tried, no fallback fetched', true);
            n.run('embed', 'minimal requests after a reload', true);
            n.run('autoplay', 'last resort', true);// the hold's own line covers it
            n.run('popout', 'clean', false);// never had ads: nothing to say
            n.run('embed', 'clean', false, true);
            n.run('embed', 'clean', false, true);
            assert.deepStrictEqual(n.logs, [
                '[AD DEBUG] Serving the embed backup with its ads (last type tried, no fallback fetched)',
                '[AD DEBUG] Serving the embed backup with its ads (minimal requests after a reload)',
                '[AD DEBUG] Backup (embed) clean 30.0s into the break on a fresh session (its earlier one had ads)']);
            const bare = note({ BreakCommitNotes: new Set(), LoggedBackupAdsByType: new Set(['site']), AdBreakStartedAt: 0 });
            bare.run('site', 'clean', false);
            assert.deepStrictEqual(bare.logs, ['[AD DEBUG] Backup (site) clean again on the same session (no ad markers on this poll)']);
            assert.strictEqual(extractFunction(file, 'noteBackupCommit'), extractFunction(VAFT[0], 'noteBackupCommit'));
            assert.ok(read(file).includes('${noteBackupCommit.toString()}'), 'serialized into the worker blob');
        });
        check(file + ': the break stats line says when the first all-stripped poll was, not a freeze duration', () => {
            const fn = extractFunction(file, 'processM3U8');
            const block = braceFrom(fn, 'if (streamInfo.TotalAllStrippedPolls > 0) {');
            const run = (si) => { const logs = []; new Function('streamInfo', 'Date', 'console', block)(si, { now: () => 100000 }, { log: (m) => logs.push(m) }); return logs; };
            assert.deepStrictEqual(run({ TotalAllStrippedPolls: 1, FreezeStartedAt: 75800, EarlyReloadAtPoll: 0 }),
                ['[AD DEBUG] Ad break stats: 1 all-stripped poll(s), the first 24.2s before break end']);
            assert.deepStrictEqual(run({ TotalAllStrippedPolls: 3, FreezeStartedAt: 0, EarlyReloadAtPoll: 2 }),
                ['[AD DEBUG] Ad break stats: 3 all-stripped poll(s), early reload at poll 2']);
            assert.deepStrictEqual(run({ TotalAllStrippedPolls: 0, FreezeStartedAt: 1 }), []);
            assert.ok(!fn.includes('freeze duration'), 'not presented as a freeze');
        });
        check(file + ': the freeze-recovery lines print only for a backup still served after the numbering check', () => {
            // 68.5.131: they printed at the loop's commit, so a backup the numbering check then refused was logged as
            // "Cycle switched … recovered" and counted as a cycle rescue (2026-12-09 sugarfree scan).
            const fn = extractFunction(file, 'processM3U8');
            const anchor = 'if (freezeSwitch && backupM3u8 && backupPlayerType === freezeSwitch.type) {';
            const block = braceFrom(fn, anchor);
            assert.ok(fn.indexOf(anchor) > fn.indexOf('if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled) {'), 'after the numbering check');
            assert.ok(fn.includes('freezeSwitch = { type: playerType, from: streamInfo.LastCommittedBackupPlayerType };'), 'recorded at the loop commit');
            assert.strictEqual(fn.split("during freeze — recovered without reload").length - 1, 1, 'one cycle line');
            assert.strictEqual(fn.split("became clean during freeze — natural recovery").length - 1, 1, 'one natural line');
            const run = (fs, served, type, notes) => {
                const logs = [];
                const si = { CycleRescuedThisBreak: false, BreakCommitNotes: notes || new Set() };
                new Function('streamInfo', 'freezeSwitch', 'backupM3u8', 'backupPlayerType', 'console', block)(si, fs, served, type, { log: (m) => logs.push(String(m)) });
                return { logs, si };
            };
            const cycle = run({ type: 'site', from: 'autoplay' }, '#EXTM3U', 'site');
            assert.ok(/Cycle switched to different clean type \(site, was autoplay\)/.test(cycle.logs[0]) && cycle.si.CycleRescuedThisBreak, cycle.logs.join(' | '));
            const refused = run({ type: 'site', from: 'autoplay' }, null, null);
            assert.deepStrictEqual(refused.logs, []);
            assert.strictEqual(refused.si.CycleRescuedThisBreak, false, 'a refused backup is no rescue');
            assert.deepStrictEqual(run({ type: 'site', from: 'autoplay' }, '#EXTM3U', 'embed').logs, [], 'another type committed later');
            const notes = new Set();
            const nat = run({ type: 'autoplay', from: 'autoplay' }, '#EXTM3U', 'autoplay', notes);
            assert.ok(/Same backup type \(autoplay\) became clean/.test(nat.logs[0]) && !nat.si.CycleRescuedThisBreak);
            assert.deepStrictEqual(run({ type: 'autoplay', from: 'autoplay' }, '#EXTM3U', 'autoplay', notes).logs, [], 'once per break per type');
            assert.ok(fn.includes('streamInfo.BreakCommitNotes.clear();'), 'the per-break notes are cleared at break start');
        });
        check(file + ': no fast-autoplay reorder while main is held', () => {
            const src = extractFunction(file, 'processM3U8');
            const declAt = src.indexOf('const heldAutoplayTriedLast');
            const decl = src.slice(declAt, src.indexOf(';', declAt) + 1);
            const fastAuto = braceFrom(src, 'if (!holdingLastResort && !heldAutoplayTriedLast && FastAutoplayFirstTry');
            const run = (heldAt) => {
                const logs = [];
                const list = ['embed', 'site', 'autoplay'];
                const si = { LastBreakUsedEscapeHatch: true, FastAutoplayConsecutive: 0, LoggedBackupAdsByType: new Set(), AllBackupsAdLadenAt: 0,
                    LastCommittedBackupPlayerType: null, MainHeldForAdsAt: heldAt };
                new Function('streamInfo', 'holdingLastResort', 'playerTypesToTry', 'console', 'FastAutoplayFirstTry', 'PreferLowQualityBackup', decl + '\n' + fastAuto)(
                    si, false, list, { log: (m) => logs.push(String(m)) }, true, true);
                return { logs, list };
            };
            const held = run(Date.now() - 1000);
            assert.deepStrictEqual(held.logs, []);
            assert.deepStrictEqual(held.list, ['embed', 'site', 'autoplay']);
            assert.strictEqual(run(0).list[0], 'autoplay', 'unchanged when main is not held');
        });
        check(file + ': every backup commit records its reason, and hasAdTags runs once per backup fetch', () => {
            const fn = extractFunction(file, 'processM3U8');
            const sites = fn.split('backupM3u8 = m3u8Text;\n').slice(1);
            assert.strictEqual(sites.length, file.includes('testing') ? 2 : 3);
            for (const rest of sites) { assert.ok(/^\s*backupCommitReason = [^\n]+\n\s*backupCommitHasAds = backupHasAds;\n\s*backupCommitFresh = isFreshM3u8;\n/.test(rest), rest.slice(0, 200)); }
            assert.ok(/backupCommitHasAds = fallbackHasAds;\n\s*backupCommitFresh = false;/.test(fn), 'the fallback commit is not a fresh session');
            assert.ok(/backupM3u8 = fallbackM3u8;\n\s*backupCommitReason = 'fallback type ' \+ FallbackPlayerType;\n\s*backupCommitHasAds = fallbackHasAds;/.test(fn));
            assert.ok(/fallbackM3u8 = m3u8Text;\n\s*fallbackHasAds = backupHasAds;/.test(fn));
            assert.strictEqual(fn.split('hasAdTags(m3u8Text)').length - 1, 1, 'computed once, as backupHasAds');
            // A held poll tries only the held type; unless that is the fallback type it commits through the first
            // branch, which must call it the last resort (the hold logs itself), not "no fallback fetched".
            assert.ok(fn.includes("backupCommitReason = backupHasAds ? (holdingLastResort ? 'last resort' : 'last type tried, no fallback fetched') : 'clean';"));
            // processM3U8 has no harness, so a local used outside its block would be a ReferenceError mid-break
            // (the v68.5.34 failure). Each new local's uses must sit inside the block that declares it.
            for (const decl of ['const backupHasAds', 'let backupCommitReason', 'let backupCommitHasAds', 'let backupCommitFresh', 'let fallbackHasAds', 'const mainReleasedBefore', 'let freezeSwitch']) {
                const name = decl.split(' ')[1];
                const d = fn.indexOf(decl);
                assert.ok(d > 0 && fn.indexOf(decl, d + 1) === -1, decl);
                let depth = 0, end = -1;
                for (let i = d; i < fn.length; i++) { if (fn[i] === '{') { depth++; } else if (fn[i] === '}') { if (depth === 0) { end = i; break; } depth--; } }
                const re = new RegExp('\\b' + name + '\\b', 'g');
                let m, uses = 0;
                while ((m = re.exec(fn))) { uses++; assert.ok(m.index >= d && m.index < end, name + ' used outside its block'); }
                assert.ok(uses >= 2, name + ' is used');
            }
            assert.ok(fn.includes("streamInfo.LastCommittedBackupPlayerType = backupPlayerType;\n                noteBackupCommit(streamInfo, backupPlayerType, backupCommitReason, backupCommitHasAds, backupCommitFresh);"));
            assert.ok(fn.includes("streamInfo.BreakTokenFetches = 0;\n                streamInfo.BreakCommitNotes.clear();\n                streamInfo.LoggedEarlyReloadAfterReload = false;\n                streamInfo.EarlyReloadSentAt = 0;\n                streamInfo.LastServedBackupM3u8 = null;"), 'reset at break start');
            const cs = extractFunction(file, 'createStreamInfo');
            assert.ok(/BreakCommitNotes: new Set\(\),/.test(cs) && /LastServedBackupM3u8: null,/.test(cs));
        });
        const pl = (seq, elapsed, startIso, n, dur) => {
            let t = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + seq + '\n#EXT-X-TWITCH-ELAPSED-SECS:' + elapsed + '\n';
            let ms = Date.parse(startIso);
            for (let i = 0; i < n; i++) { t += '#EXT-X-PROGRAM-DATE-TIME:' + new Date(ms).toISOString() + '\n#EXTINF:' + dur + ',live\nhttps://x/' + seq + '-' + i + '.ts\n'; ms += dur * 1000; }
            return t;
        };
        check(file + ': describeReleaseJump puts the backup-to-main switch on program time, sequence and stream time', () => {
            const j = new Function(extractFunction(file, 'describeReleaseJump') + '\nreturn describeReleaseJump;')();
            // Backup: 3 x 2s from 12:00:00 (ends 12:00:06, stream time 100 -> 106); main starts 12:00:31.9 at 131.9.
            const backup = pl(6447, 100, '2026-12-06T12:00:00.000Z', 3, 2);
            const main = pl(13618, 131.9, '2026-12-06T12:00:31.900Z', 2, 2);
            assert.strictEqual(j(backup, main), 'program time: main starts 25.9s after the backup ended; sequence: main starts at 13618, the backup would have gone on at 6450; stream time: main starts at 131.9s, 25.9s after the backup ended (106.0s)');
            const early = pl(13618, 104, '2026-12-06T12:00:04.000Z', 2, 2);
            assert.ok(j(backup, early).startsWith('program time: main starts 2.0s before the backup ended') && j(backup, early).includes('2.0s before the backup ended (106.0s)'), j(backup, early));
            // A segment without its own PROGRAM-DATE-TIME continues from the one before.
            const sparse = backup.replace(/#EXT-X-PROGRAM-DATE-TIME:2026-12-06T12:00:04.000Z\n/, '');
            assert.strictEqual(j(sparse, main), j(backup, main));
            assert.strictEqual(j('#EXTM3U\n', main), '');
            assert.strictEqual(j(backup, null), '');
            assert.strictEqual(j(backup.replace(/#EXT-X-TWITCH-ELAPSED-SECS:\S+\n/, ''), main).includes('stream time'), false, 'a missing figure is left out, not guessed');
            // On a real released poll: the committed fixtures carry all three tags.
            const polls = JSON.parse(read('tests/fixtures/midroll-warn-2026-12-03.json')).mediaPolls;
            assert.ok(/^program time: main starts [\d.]+s (after|before) the backup ended; sequence: .+; stream time: .+$/.test(j(polls[0], polls[polls.length - 1])));
            assert.strictEqual(extractFunction(file, 'describeReleaseJump'), extractFunction(VAFT[0], 'describeReleaseJump'));
            assert.ok(read(file).includes('${describeReleaseJump.toString()}'), 'serialized into the worker blob');
        });
        check(file + ': the release switch is logged once, on the poll that first releases main, and frees the stored backup', () => {
            const fn = extractFunction(file, 'processM3U8');
            const block = braceFrom(fn, "if (EarlyAdRelease) {\n                const mainReleasedBefore");
            const logs = [];
            const run = new Function('EarlyAdRelease', 'streamInfo', 'textStr', 'applyEarlyAdRelease', 'describeReleaseJump', 'console', block + '\nreturn textStr;');
            const si = { EarlyReleasedSources: new Set(), LastServedBackupM3u8: 'BACKUP', LastCommittedBackupPlayerType: 'autoplay' };
            const apply = (t, s) => { s.EarlyReleasedSources.add('main'); return t + '-released'; };
            const jump = (a, b) => a + '>' + b;
            assert.strictEqual(run(true, si, 'MAIN', apply, jump, { log: (m) => logs.push(m) }), 'MAIN-released');
            run(true, si, 'MAIN2', apply, jump, { log: (m) => logs.push(m) });
            assert.strictEqual(si.LastServedBackupM3u8, null);
            // A backup served again after main was released (an ad poll in between) does not log a second switch.
            si.LastServedBackupM3u8 = 'BACKUP2';
            run(true, si, 'MAIN3', apply, jump, { log: (m) => logs.push(m) });
            assert.deepStrictEqual(logs, ['[AD DEBUG] Early release switch from the autoplay backup to main — BACKUP>MAIN-released']);
            const none = { EarlyReleasedSources: new Set(), LastServedBackupM3u8: 'B', LastCommittedBackupPlayerType: null };
            run(true, none, 'M', (t) => t, jump, { log: (m) => logs.push(m) });
            assert.strictEqual(logs.length, 1, 'no release, no line');
            assert.ok(fn.includes("if (backupM3u8 && streamInfo.IsShowingAd && streamInfo.LastCommittedBackupPlayerType === backupPlayerType) { streamInfo.LastServedBackupM3u8 = textStr; }"));
        });
        check(file + ': the in-break stall time counts frozen ticks, not paused or moving ones, and is logged at break end', () => {
            let now = 1000000;
            const logs = [];
            const pbs = { adStallMs: 0, adReloadMs: 0, adStallEl: null, adStallLastT: -1, adStallLastAt: 0, adBreakSeenAt: 0, adBreakEndedAt: 0, adStallSince: 0, adStallOnsetLogged: false, adStallEdges: 0, adBreakHeight: 0, adHeightChanges: 0, inAdBreak: true };
            const env = new Function('Date', 'console', 'playerBufferState', 'describeBufferedForLog', extractFunction(file, 'trackAdBreakStall') + '\n' + extractFunction(file, 'describeDecodeForLog') + '\n' + extractFunction(file, 'logAdBreakStall') + '\nreturn { trackAdBreakStall, logAdBreakStall };')(
                { now: () => now }, { log: (m) => logs.push(m) }, pbs, () => 'buffered: stub');
            const v = { currentTime: 10, paused: false };
            const pm = { player: { getHTMLVideoElement: () => v } };
            env.logAdBreakStall(false);
            assert.deepStrictEqual(logs, [], 'no break seen, nothing to report');
            env.logAdBreakStall(true);
            env.trackAdBreakStall(pm);// baseline
            now += 2000; env.trackAdBreakStall(pm);// frozen: +2s
            now += 2000; v.currentTime = 10.05; env.trackAdBreakStall(pm);// still frozen: +2s
            now += 2000; v.currentTime = 12; env.trackAdBreakStall(pm);// moving
            now += 2000; v.paused = true; pbs.userPauseIntent = true; env.trackAdBreakStall(pm);// paused by the viewer: not counted
            now += 2000; v.paused = false; pbs.userPauseIntent = false; env.trackAdBreakStall(null);// mid-reload, no element: +2s, reload
            now += 2000; env.trackAdBreakStall(pm);// an element again after none: +2s, reload
            now += 3000; env.trackAdBreakStall(pm);// frozen: +3s
            now += 1000; env.logAdBreakStall(false);
            const total = logs.filter((l) => l.includes('Ad break playback'));
            assert.deepStrictEqual(total, ['[AD DEBUG] Ad break playback: playhead stalled 11.0s of 16.0s, 4.0s of it mid-reload (time the viewer paused not counted; sampled every 1-3s)']);
            env.logAdBreakStall(false);
            assert.strictEqual(logs.filter((l) => l.includes('Ad break playback')).length, 1, 'once per break');
            env.trackAdBreakStall({ player: { getHTMLVideoElement: () => { throw new Error('x'); } } });
            // A pause the viewer did not make (Twitch's player at a buffer hole) is frozen time.
            env.logAdBreakStall(true); logs.length = 0;
            env.trackAdBreakStall(pm); now += 2000; v.paused = true; env.trackAdBreakStall(pm); now += 2000; env.trackAdBreakStall(pm); now += 1000; env.logAdBreakStall(false);
            assert.ok(logs.some((l) => l.includes('playhead stalled 4.0s of 5.0s')), logs.join('\n'));
            v.paused = false;
            for (const n of ['trackAdBreakStall', 'logAdBreakStall']) { assert.strictEqual(extractFunction(file, n), extractFunction(VAFT[0], n)); }
            const src = read(file);
            assert.ok(src.includes("if (e.data.hasAds !== !!playerBufferState.inAdBreak) {\n                            logAdBreakStall(!!e.data.hasAds);"), 'called on both break edges');
            assert.ok(src.includes("        if (playerBufferState.inAdBreak || (playerBufferState.adBreakEndedAt && Date.now() - playerBufferState.adBreakEndedAt < 15000)) { trackAdBreakStall(playerForMonitoringBuffering); }\n"), 'sampled on each monitor tick in a break and for 15s after');
            assert.ok(/\n        adStallMs: 0,/.test(src) && /\n        adBreakSeenAt: 0,/.test(src), 'declared in playerBufferState');
        });
        check(file + ': a reload that swaps the element between ticks counts as stalled, mid-reload; the first tick of a break only records a baseline', () => {
            let now = 1000000;
            const logs = [];
            const pbs = { adStallMs: 0, adReloadMs: 0, adStallEl: null, adStallLastT: -1, adStallLastAt: 0, adBreakSeenAt: 0, adBreakEndedAt: 0, adStallSince: 0, adStallOnsetLogged: false, adStallEdges: 0, adBreakHeight: 0, adHeightChanges: 0, inAdBreak: true };
            const env = new Function('Date', 'console', 'playerBufferState', 'describeBufferedForLog', extractFunction(file, 'trackAdBreakStall') + '\n' + extractFunction(file, 'describeDecodeForLog') + '\n' + extractFunction(file, 'logAdBreakStall') + '\nreturn { trackAdBreakStall, logAdBreakStall };')(
                { now: () => now }, { log: (m) => logs.push(m) }, pbs, () => '');
            const mk = (t) => ({ currentTime: t, paused: false, readyState: 4, videoHeight: 1080 });
            let el = mk(10);
            const pm = { player: { getHTMLVideoElement: () => el } };
            pbs.adStallLastAt = now - 60000;// stale from the last break's tracking
            env.logAdBreakStall(true);
            env.trackAdBreakStall(pm);// first tick: baseline only, despite the stale timestamp
            now += 2000; el.currentTime = 12; env.trackAdBreakStall(pm);// playing
            now += 2000; el = mk(0); env.trackAdBreakStall(pm);// hard reload: a new element: +2s, reload
            now += 2000; el.currentTime = 2; env.trackAdBreakStall(pm);// the new element plays
            now += 1000; env.logAdBreakStall(false);
            assert.deepStrictEqual(logs.filter((l) => l.includes('Ad break playback')), ['[AD DEBUG] Ad break playback: playhead stalled 2.0s of 7.0s, 2.0s of it mid-reload (time the viewer paused not counted; sampled every 1-3s)']);
            // No reload: the mid-reload clause is left out rather than printed as 0.0s.
            env.logAdBreakStall(true); logs.length = 0;
            env.trackAdBreakStall(pm); now += 2000; el.currentTime = 4; env.trackAdBreakStall(pm); now += 1000; env.logAdBreakStall(false);
            assert.ok(logs.some((l) => l.includes('stalled 0.0s of 3.0s (time the viewer paused')), logs.join('\n'));
            assert.ok(/\n        adStallEl: null,/.test(read(file)) && /\n        adReloadMs: 0,/.test(read(file)), 'declared in playerBufferState');
        });
        check(file + ': freeze starts and ends, and picture-height changes, are logged with when they happened, also just after the break', () => {
            let now = 1000000;
            const logs = [];
            const pbs = { adStallMs: 0, adReloadMs: 0, adStallEl: null, adStallLastT: -1, adStallLastAt: 0, adBreakSeenAt: 0, adBreakEndedAt: 0, adStallSince: 0, adStallOnsetLogged: false, adStallEdges: 0, adBreakHeight: 0, adHeightChanges: 0, inAdBreak: true };
            const env = new Function('Date', 'console', 'playerBufferState', 'describeBufferedForLog', extractFunction(file, 'trackAdBreakStall') + '\n' + extractFunction(file, 'describeDecodeForLog') + '\n' + extractFunction(file, 'logAdBreakStall') + '\nreturn { trackAdBreakStall, logAdBreakStall };')(
                { now: () => now }, { log: (m) => logs.push(m) }, pbs, () => 'buffered: stub');
            const q = { totalVideoFrames: 900, droppedVideoFrames: 4, corruptedVideoFrames: 0 };
            const v = { currentTime: 10, paused: false, readyState: 4, videoHeight: 1080, error: null, getVideoPlaybackQuality: () => q };
            const pm = { player: { getHTMLVideoElement: () => v } };
            const tick = (ms, o) => { now += ms; Object.assign(v, o || {}); env.trackAdBreakStall(pm); };
            env.logAdBreakStall(true);
            tick(0);
            tick(2000, { currentTime: 12, videoHeight: 360 });// the 360p splice
            tick(2000, { currentTime: 12, readyState: 1, error: { code: 3, message: 'PIPELINE_ERROR_DECODE' } });// frozen
            tick(2000);// still frozen: no second line
            tick(2000, { currentTime: 14, readyState: 4, error: null });// moving again
            assert.deepStrictEqual(logs, [
                '[AD DEBUG] Picture 1080p → 360p 2.0s into the break',
                '[AD DEBUG] Playhead froze 2.0s into the break — 360p, readyState 1, buffered: stub, frames 900 decoded, 4 dropped, 0 corrupted (this element), media error 3 (PIPELINE_ERROR_DECODE)',
                '[AD DEBUG] Playhead moving again after 6.0s, 8.0s into the break — 360p, frames 900 decoded, 4 dropped, 0 corrupted (this element), no media error']);
            // After the break: the switch back to 1080p, and a freeze there, are still reported, but not counted in the stall total.
            pbs.inAdBreak = false;
            now += 1000; env.logAdBreakStall(false);
            logs.length = 0;
            const stalledBefore = pbs.adStallMs;
            tick(2000, { currentTime: 16, videoHeight: 1080 });
            tick(2000);// frozen after the break
            assert.deepStrictEqual(logs.map((l) => l.split(' — ')[0]), ['[AD DEBUG] Picture 360p → 1080p 2.0s after the break', '[AD DEBUG] Playhead froze 2.0s after the break']);
            assert.strictEqual(pbs.adStallMs, stalledBefore);
            // A freeze that starts just before the break end is placed in the break, not at a negative time after it.
            env.logAdBreakStall(true); pbs.inAdBreak = true; logs.length = 0;
            tick(0, { currentTime: 30 });
            tick(2000, { currentTime: 32 });
            pbs.inAdBreak = false; now += 500; env.logAdBreakStall(false);
            tick(1500);// frozen, detected after the break; it started at the 2.0s tick
            assert.ok(logs.some((l) => l.startsWith('[AD DEBUG] Playhead froze 2.0s into the break')), logs.join('\n'));
            // At most 3 freeze lines a break, and the next break starts fresh.
            env.logAdBreakStall(true); pbs.inAdBreak = true; logs.length = 0;
            tick(0, { currentTime: 50 });
            for (let i = 0; i < 5; i++) { tick(2000); tick(2000, { currentTime: v.currentTime + 2 }); }
            assert.strictEqual(logs.filter((l) => l.includes('froze')).length, 3);
            assert.strictEqual(logs.filter((l) => l.includes('moving again')).length, 3, 'each logged start has its end');
            // At most 6 picture-height lines a break.
            env.logAdBreakStall(true); pbs.inAdBreak = true; logs.length = 0;
            for (let i = 0; i < 10; i++) { tick(2000, { currentTime: v.currentTime + 2, videoHeight: i % 2 ? 1080 : 360 }); }
            assert.strictEqual(logs.filter((l) => l.includes('Picture ')).length, 6);
            for (const n of ['trackAdBreakStall', 'describeDecodeForLog']) { assert.strictEqual(extractFunction(file, n), extractFunction(VAFT[0], n)); }
            const dd = new Function(extractFunction(file, 'describeDecodeForLog') + '\nreturn describeDecodeForLog;')();
            assert.strictEqual(dd(null), 'no element');
            assert.strictEqual(dd({ error: null }), 'no frame counts, no media error');
            assert.strictEqual(dd({ getVideoPlaybackQuality: () => ({ totalVideoFrames: 1, droppedVideoFrames: 0 }), error: null }), 'frames 1 decoded, 0 dropped, ? corrupted (this element), no media error');
            assert.strictEqual(dd({ getVideoPlaybackQuality: () => { throw new Error('x'); } }), 'decode state unreadable');
            const src = read(file);
            assert.ok(src.includes("') also has ads' + (streamInfo.AdBreakStartedAt ? ' ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : '') + backupAdNote);"), 'the also-has-ads line is timed');
        });
    }
    // The end-of-break reload's reason names the codec restore on HEVC/AV1 (68.5.101): it used to say
    // autoplay's 360p was being restored on a break whose picture early release had already returned to
    // 1080p. Run the shipped expression for each case.
    for (const file of VAFT) {
        check(file + ': the end-of-break reload reason names the codec restore when the master was swapped', () => {
            const src = read(file);
            const at = src.indexOf('const reason = wasUsingModifiedM3U8 ?');
            assert.ok(at > 0, 'reason expression missing');
            const expr = src.slice(at + 'const reason = '.length, src.indexOf(';\n', at));
            const reason = (swapped, type) => new Function('wasUsingModifiedM3U8', 'isAutoplay', 'streamInfo', 'return ' + expr + ';')(swapped, type === 'autoplay', { LastCommittedBackupPlayerType: type });
            assert.strictEqual(reason(true, 'autoplay'), 'autoplay — restoring the original master (the player was moved to AVC for this break)');
            assert.strictEqual(reason(true, 'embed'), 'embed — restoring the original master (the player was moved to AVC for this break)');
            assert.strictEqual(reason(false, 'autoplay'), 'autoplay (360p) — restoring Source quality');
            assert.strictEqual(reason(false, 'embed'), 'embed — flushing MediaSource to prevent A/V desync accumulation');
            const branch = src.lastIndexOf('if (!hadStrippedSegments) {', at);
            assert.ok(branch > 0 && src.indexOf('const wasUsingModifiedM3U8 = streamInfo.IsUsingModifiedM3U8;', branch) < at, 'wasUsingModifiedM3U8 is in scope');
        });
    }
}

// All backup types ad-laden. A field log (page opened mid-break, 2026-12-04) ran 22 full backup
// searches in an 86s break, ~100 fresh access tokens, each search holding the playlist ~4s, and
// sat on a loading circle for 83s; both early reloads came back "still ads". Two changes: after a
// full search finds every type ad-laden, only the committed backup is fetched for 20s on its
// cached token (a fresh token is a new session Twitch can give its own ad), and no early reload
// fires while that is so. processM3U8 has no harness, so each block is sliced out of the shipped
// source by its own braces and run.
function lastResortHold() {
    console.log('--- all backups ad-laden: hold the backup, no early reload ---');
    const braceBlock = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    const fnSrc = (file) => extractFunction(file, 'processM3U8');
    for (const file of VAFT) {
        const holdBlock = () => {
            const src = fnSrc(file);
            // The declarations (computed before the reorders), then the if/else that applies them
            // just before the search loop, cut at the else's own brace.
            const from = src.indexOf('            const lastResortHoldMs');
            const declEnd = src.indexOf('BackupEncodingsM3U8Cache[streamInfo.LastCommittedBackupPlayerType];', from) + 'BackupEncodingsM3U8Cache[streamInfo.LastCommittedBackupPlayerType];'.length;
            const applyAt = src.indexOf('            if (holdingLastResort) {', declEnd);
            const elseAt = src.indexOf('} else if (streamInfo.AllBackupsAdLadenAt > 0', applyAt);
            return src.slice(from, declEnd) + '\n' + src.slice(applyAt, elseAt) + '} else ' + braceBlock(src.slice(elseAt), 'if (streamInfo.AllBackupsAdLadenAt > 0');
        };
        const edgeFn = new Function(extractFunction(file, 'getPlaylistEdgeMs') + '\nreturn getPlaylistEdgeMs;')();
        const runHold = (si, textStr, logs) => {
            const list = ['embed', 'site', 'popout', 'mobile_web', 'autoplay'];
            const held = new Function('streamInfo', 'playerTypesToTry', 'textStr', 'getPlaylistEdgeMs', 'console', holdBlock() + '\nreturn holdingLastResort;')(
                si, list, textStr || '', edgeFn, { log: (m) => (logs || []).push(String(m)) });
            return { held, list };
        };
        const base = () => ({ AllBackupsAdLadenAt: Date.now() - 5000, LastCommittedBackupPlayerType: 'autoplay', BackupEncodingsM3U8Cache: { autoplay: '#EXTM3U' } });
        check(file + ': after every type had ads, only the committed backup is fetched', () => {
            const r = runHold(base());
            assert.strictEqual(r.held, true);
            assert.deepStrictEqual(r.list, ['autoplay']);
        });
        check(file + ': the hold ends after 10s (68.5.125; 20s before), without a cached token, or with no all-ad search', () => {
            assert.strictEqual(runHold(Object.assign(base(), { AllBackupsAdLadenAt: Date.now() - 9000 })).held, true, 'held at 9s');
            const expired = Object.assign(base(), { AllBackupsAdLadenAt: Date.now() - 11000 });
            const noCache = Object.assign(base(), { BackupEncodingsM3U8Cache: {} });
            const none = Object.assign(base(), { AllBackupsAdLadenAt: 0 });
            const noCommit = Object.assign(base(), { LastCommittedBackupPlayerType: null });
            for (const si of [expired, noCache, none, noCommit]) {
                const r = runHold(si);
                assert.strictEqual(r.held, false);
                assert.strictEqual(r.list.length, 5);
            }
        });
        // 68.5.136 / 715.0.97: past 10s the hold is kept while a recorded session's ad ends within 10s and 6s before main's.
        const E0 = Date.parse('2026-12-10T00:00:30.000Z');// main's newest segment
        const mainAt = (edge) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PROGRAM-DATE-TIME:' + new Date(edge).toISOString() + '\n#EXTINF:2.000,live\nhttps://x/a.ts\n';
        const dueBase = (adEnd, extra) => Object.assign(base(), { AllBackupsAdLadenAt: Date.now() - 11000, AdPodEndAt: E0 + 16000, AdDeclaredEndAt: E0 + 16241,
            BreakCommitNotes: new Set(), HeldSessionRecheck: { sessions: new Map([['site-IOS', { adEnd: adEnd }]]) } }, extra || {});
        check(file + ': past 10s the hold is kept while a recorded session\'s ad ends soon and well before main\'s, logged once', () => {
            const logs = [];
            const si = dueBase(E0 + 7000);
            const r = runHold(si, mainAt(E0), logs);
            assert.strictEqual(r.held, true);
            assert.deepStrictEqual(r.list, ['autoplay']);
            runHold(si, mainAt(E0 + 2000), logs);
            assert.strictEqual(logs.length, 1, logs.join(' | '));
            assert.ok(/Hold kept past 10s: the recorded site-IOS session's ad ends in about 7\.0s, before the main stream's/.test(logs[0]), logs[0]);
            const ended = [];
            assert.strictEqual(runHold(dueBase(E0 - 3000), mainAt(E0), ended).held, true, 'just ended, not yet served');
            assert.ok(/has just ended/.test(ended[0]), ended.join(' | '));
        });
        check(file + ': the hold is not kept for a session ending late, near main\'s end, long over, or the held type itself', () => {
            const cases = [
                ['ends in 11s', dueBase(E0 + 11000, { AdPodEndAt: E0 + 30000, AdDeclaredEndAt: E0 + 30000 })],
                ['ends 5s before main', dueBase(E0 + 9000, { AdPodEndAt: E0 + 14000, AdDeclaredEndAt: E0 + 13500 })],
                ['ended 11s ago', dueBase(E0 - 11000)],
                ['no declared end', dueBase(0)],
                ['main end unknown', dueBase(E0 + 7000, { AdPodEndAt: 0, AdDeclaredEndAt: 0 })],
                ['the held type', Object.assign(dueBase(E0 + 7000), { LastCommittedBackupPlayerType: 'site-IOS', BackupEncodingsM3U8Cache: { 'site-IOS': '#EXTM3U' } })],
                ['no cached token', dueBase(E0 + 7000, { BackupEncodingsM3U8Cache: {} })],
            ];
            for (const [name, si] of cases) {
                const logs = [];
                const r = runHold(si, mainAt(E0), logs);
                assert.strictEqual(r.held, false, name);
                assert.deepStrictEqual(logs, [], name);
            }
            assert.strictEqual(runHold(dueBase(E0 + 7000), '#EXTM3U\n').held, false, 'undated main');
        });
        check(file + ': within 10s the hold holds as before, without a recheck', () => {
            const si = Object.assign(dueBase(E0 + 30000), { AllBackupsAdLadenAt: Date.now() - 5000 });
            const logs = [];
            assert.strictEqual(runHold(si, mainAt(E0), logs).held, true);
            assert.deepStrictEqual(logs, []);
        });
        check(file + ': the autoplay commit line names its real quality, counts full-quality types only, and says its own ad is blanked', () => {
            const src = fnSrc(file);
            const a = src.indexOf('const autoplayHeight');
            const b = src.indexOf("} else if (FastAutoplayFirstTry && backupPlayerType !== 'autoplay') {", a);
            assert.ok(a > 0 && b > a, 'autoplay commit block not found');
            const block = src.slice(a, b) + '}';
            const gdaw = new Function(extractFunction(file, 'getDeclaredAdWindow') + '\nreturn getDeclaredAdWindow;')();
            const run = (variant, ads, m3u8, types) => {
                const logs = [];
                const si = { EscapeHatchFired: false, LoggedBackupAdsByType: new Set(types), FastAutoplayConsecutive: 0 };
                new Function('backupVariant', 'streamInfo', 'backupPlayerType', 'PreferLowQualityBackup', 'FastAutoplayFirstTry', 'backupCommitHasAds', 'backupM3u8',
                    'getDeclaredAdWindow', 'getPlaylistEdgeMs', 'console', block)(variant, si, 'autoplay', true, true, ads, m3u8, gdaw, edgeFn, { log: (m) => logs.push(String(m)) });
                return logs.join(' | ');
            };
            const eight = ['site', 'site-IOS', 'channel_home_live', 'dashboard', 'popout', 'mobile_web', 'embed', 'autoplay'];
            const adText = '#EXTM3U\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-10T00:00:00.000Z",DURATION=20.0,X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-POD-FILLED-DURATION="20"\n'
                + '#EXT-X-PROGRAM-DATE-TIME:2026-12-10T00:00:04.000Z\n#EXTINF:2.000,DCM|1\nhttps://x/a.ts\n';
            const line = run('1920x1080 60fps avc1.64002A', true, adText, eight);
            assert.ok(/Autoplay backup committed — 1080p fallback after 7 full-quality type\(s\) ad-laden \(PreferLowQualityBackup\); it has its own ad too, blanked \(a black picture\) for about 16s more by its playlist/.test(line), line);
            const clean = run('640x360 30fps avc1.4D401F', false, '#EXTM3U\n', ['site', 'embed']);
            assert.ok(/— 360p fallback after 2 full-quality type\(s\) ad-laden \(PreferLowQualityBackup\)$/.test(clean), clean);
            assert.ok(/— low-quality fallback after/.test(run('', false, '#EXTM3U\n', ['site'])), 'no variant: no number claimed');
            assert.ok(/— low-quality fallback after/.test(run('? avc1.4D401F', false, '#EXTM3U\n', ['site'])), 'no RESOLUTION: no number claimed');
            assert.ok(/blanked \(a black picture\), unless/.test(run('', true, '#EXTM3U\n', ['site', 'autoplay'])), 'no declared ad: no time left');
            assert.ok(/— 1080p pinned from prior break \(PreferLowQualityBackup\); it has its own ad too/.test(run('1920x1080 60fps avc1.64002A', true, adText, [])));
        });
        check(file + ': when the hold runs out, the held backup is tried last, so it stays the last resort', () => {
            const expired = Object.assign(base(), { AllBackupsAdLadenAt: Date.now() - 21000, LastCommittedBackupPlayerType: 'embed' });
            const r = runHold(expired);
            assert.strictEqual(r.held, false);
            assert.deepStrictEqual(r.list, ['site', 'popout', 'mobile_web', 'autoplay', 'embed']);
            const none = runHold(Object.assign(base(), { AllBackupsAdLadenAt: 0, LastCommittedBackupPlayerType: 'embed' }));
            assert.deepStrictEqual(none.list, ['embed', 'site', 'popout', 'mobile_web', 'autoplay'], 'reordered outside an all-ad break');
        });
        check(file + ': the hold is applied after every reorder and before the search loop', () => {
            const src = fnSrc(file);
            // Decided before the reorders, so the logging ones can skip held polls; applied after
            // all of them, so nothing reorders the held list.
            const decl = src.indexOf('const holdingLastResort');
            const fast = src.indexOf('if (!holdingLastResort && !heldAutoplayTriedLast && FastAutoplayFirstTry');
            const lastReorder = src.indexOf('if (isDoingMinimalRequests && streamInfo.LastCommittedBackupPlayerType');
            const apply = src.indexOf('if (holdingLastResort) {');
            const loop = src.indexOf('for (let playerTypeIndex = 0; !backupM3u8');
            assert.ok(decl > 0 && fast > decl && lastReorder > fast && apply > lastReorder && loop > apply, [decl, fast, lastReorder, apply, loop].join(' '));
        });
        check(file + ': holdingLastResort is in scope at every use', () => {
            // It is declared before the search loop and read inside it and in the commit block
            // after it; a ReferenceError there would only show at runtime, mid-break.
            const src = fnSrc(file);
            const decl = src.indexOf('const holdingLastResort');
            const last = src.lastIndexOf('holdingLastResort');
            let depth = 0;
            for (let i = decl; i < last; i++) {
                if (src[i] === '{') depth++;
                else if (src[i] === '}') { depth--; assert.ok(depth >= 0, 'the declaring block closes before a use'); }
            }
        });
        const lastResort = (holding) => {
            // The guard itself: the testing scripts choose the last resort under a different
            // condition, and the guard is what must hold in all four.
            const block = braceBlock(fnSrc(file), 'if (!holdingLastResort) {');
            const logs = [];
            const si = { AllBackupsAdLadenAt: 0 };
            new Function('streamInfo', 'holdingLastResort', 'console', 'playerType', block)(
                si, holding, { log: (m) => logs.push(String(m)) }, 'embed');
            return { si, logs };
        };
        check(file + ': a full search ending all-ad starts the hold and says so', () => {
            const r = lastResort(false);
            assert.ok(r.si.AllBackupsAdLadenAt > 0);
            assert.ok(r.logs.some((l) => /holding it for 10s instead of searching every poll/.test(l)), r.logs.join(' | '));
        });
        check(file + ': a held poll neither renews the hold nor repeats the line', () => {
            const r = lastResort(true);
            assert.strictEqual(r.si.AllBackupsAdLadenAt, 0);
            assert.deepStrictEqual(r.logs, []);
        });
        check(file + ': a full search committing a clean backup ends the hold; a held one does not', () => {
            const block = braceBlock(fnSrc(file), 'if ((!holdingLastResort || heldSessionDue) && streamInfo.AllBackupsAdLadenAt > 0 && !backupCommitHasAds) {');
            const run = (holding, ads, due) => {
                const si = { AllBackupsAdLadenAt: 123 };
                new Function('streamInfo', 'holdingLastResort', 'backupCommitHasAds', 'heldSessionDue', block)(si, holding, ads, due || null);
                return si.AllBackupsAdLadenAt;
            };
            assert.strictEqual(run(false, false), 0);
            assert.strictEqual(run(true, false), 123);
            assert.strictEqual(run(false, true), 123);
            // 68.5.136: a hold kept past 10s only for a held session ends when the held backup comes clean
            assert.strictEqual(run(true, false, { type: 'site-IOS', dueInMs: 5000 }), 0);
            assert.strictEqual(run(true, true, { type: 'site-IOS', dueInMs: 5000 }), 123);
        });
        check(file + ': a held poll logs no search order, a full search still does', () => {
            const src = fnSrc(file);
            const run = (holding, extra) => {
                const logs = [];
                const declAt = src.indexOf('const heldAutoplayTriedLast');
                const decl = src.slice(declAt, src.indexOf(';', declAt) + 1);
                const blocks = decl + '\n' + braceBlock(src, 'if (!holdingLastResort && !heldAutoplayTriedLast && FastAutoplayFirstTry') + '\n'
                    + braceBlock(src, 'if (!holdingLastResort && streamInfo.LoggedBackupAdsByType');
                const list = ['embed', 'site', 'popout', 'mobile_web', 'autoplay'];
                const si = Object.assign({ LastBreakUsedEscapeHatch: true, FastAutoplayConsecutive: 0, LoggedBackupAdsByType: new Set(['embed', 'site']),
                    AllBackupsAdLadenAt: 0, LastCommittedBackupPlayerType: null }, extra || {});
                new Function('streamInfo', 'holdingLastResort', 'playerTypesToTry', 'console', 'FastAutoplayFirstTry', 'PreferLowQualityBackup', blocks)(
                    si, holding, list, { log: (m) => logs.push(String(m)) }, true, true);
                return { logs, list };
            };
            const held = run(true);
            assert.deepStrictEqual(held.logs, []);
            const full = run(false);
            assert.ok(full.logs.some((l) => /Fast-autoplay first-try/.test(l)) && full.logs.some((l) => /Contamination-aware reorder/.test(l)), full.logs.join(' | '));
            assert.strictEqual(full.list[0], 'autoplay');
        });
        check(file + ': when a hold on autoplay runs out, no "probing autoplay first" line', () => {
            // The held type is moved last before the search (the block tested above), so the
            // fast-autoplay move would be undone and its line false. A field log (68.5.76) printed
            // it on each hold expiry. Held on another type, autoplay first is still true.
            const src = fnSrc(file);
            const declAt = src.indexOf('const heldAutoplayTriedLast');
            const decl = src.slice(declAt, src.indexOf(';', declAt) + 1);
            const fastAuto = braceBlock(src, 'if (!holdingLastResort && !heldAutoplayTriedLast && FastAutoplayFirstTry');
            const runFast = (committed) => {
                const logs = [];
                const list = ['embed', 'site', 'popout', 'mobile_web', 'autoplay'];
                const si = { LastBreakUsedEscapeHatch: true, FastAutoplayConsecutive: 0, LoggedBackupAdsByType: new Set(),
                    AllBackupsAdLadenAt: Date.now() - 21000, LastCommittedBackupPlayerType: committed };
                new Function('streamInfo', 'holdingLastResort', 'playerTypesToTry', 'console', 'FastAutoplayFirstTry', 'PreferLowQualityBackup', decl + '\n' + fastAuto)(
                    si, false, list, { log: (m) => logs.push(String(m)) }, true, true);
                return { logs, list };
            };
            const autoplayHeld = runFast('autoplay');
            assert.deepStrictEqual(autoplayHeld.logs, []);
            assert.deepStrictEqual(autoplayHeld.list, ['embed', 'site', 'popout', 'mobile_web', 'autoplay']);
            const embedHeld = runFast('embed');
            assert.ok(embedHeld.logs.some((l) => /Fast-autoplay first-try/.test(l)), embedHeld.logs.join(' | '));
            assert.strictEqual(embedHeld.list[0], 'autoplay');
        });
        const earlyReload = (allAdAt, calls, lastReloadAgoMs, extra) => {
            const src = fnSrc(file);
            const from = src.indexOf('            const recoveryThin = (streamInfo.RecoverySegments?.length || 0) < 3;');
            const anchor = 'if (!reloadJustSent && !allBackupsAdLaden && EarlyReloadPollThreshold';
            const block = src.slice(from, src.indexOf(anchor, from)) + braceBlock(src.slice(from), anchor);
            const logs = [], posted = [];
            const si = { AllBackupsAdLadenAt: allAdAt, RecoverySegments: [], ConsecutiveAllStrippedPolls: 1, PodLength: 2,
                EarlyReloadTriggered: false, EarlyReloadCount: 0, LoggedEarlyReloadSkipThisBreak: false,
                LastPlayerReload: lastReloadAgoMs === undefined ? 0 : Date.now() - lastReloadAgoMs, LoggedEarlyReloadAfterReload: false, EarlyReloadSentAt: 0 };
            Object.assign(si, extra || {});
            const f = new Function('streamInfo', 'EarlyReloadPollThreshold', 'postMessage', 'console', block);
            for (let i = 0; i < calls; i++) { f(si, 3, (m) => posted.push(m), { log: (m) => logs.push(String(m)) }); }
            return { logs, posted, si };
        };
        check(file + ': no early reload while every backup type had ads, logged once', () => {
            const r = earlyReload(Date.now(), 3);
            assert.deepStrictEqual(r.posted, []);
            assert.strictEqual(r.logs.filter((l) => /Early reload skipped/.test(l)).length, 1, r.logs.join(' | '));
        });
        check(file + ': otherwise the thin-cache early reload still fires', () => {
            const r = earlyReload(0, 1);
            assert.deepStrictEqual(r.posted, [{ key: 'ReloadPlayer', kind: 'early' }]);
        });
        check(file + ': no early reload within 3s of a reload (the HEVC/AV1 codec swap), logged once; it fires after', () => {
            const soon = earlyReload(0, 3, 500);
            assert.deepStrictEqual(soon.posted, []);
            assert.deepStrictEqual(soon.logs.filter((l) => /reloaded 0\.\ds ago, so this all-stripped poll is that reload settling/.test(l)).length, 1, soon.logs.join(' | '));
            assert.deepStrictEqual(earlyReload(0, 1, 3500).posted, [{ key: 'ReloadPlayer', kind: 'early' }], 'a real freeze still gets it after the 3s');
            // With every backup ad-laden, that hold's own skip line stands and this one stays quiet.
            assert.ok(!earlyReload(Date.now(), 1, 500).logs.some((l) => /reload settling/.test(l)));
            const src = fnSrc(file);
            assert.ok(src.includes('const stickyReloadJustSent = streamInfo.LastPlayerReload > 0 && (Date.now() - streamInfo.LastPlayerReload) < 3000 && !stickyOwnEarlyReload;'));
            assert.ok(src.includes('if (!stickyReloadJustSent && EarlyReloadPollThreshold > 0 && (streamInfo.ConsecutiveAllStrippedPolls || 0) >= stickyEffectiveThreshold'), 'the sticky path is guarded too');
            assert.ok(src.includes('streamInfo.BreakCommitNotes.clear();\n                streamInfo.LoggedEarlyReloadAfterReload = false;'), 'reset at break start');
            assert.ok(/LoggedEarlyReloadAfterReload: false,/.test(extractFunction(file, 'createStreamInfo')));
        });
        check(file + ': back-to-back early reloads keep their old timing: an early reload\'s own stamp does not hold the next one', () => {
            // Poll N sent early reload #1 (2s ago); poll N+1 stamped LastPlayerReload from it (0.1s ago), saw
            // "still ads" and cleared EarlyReloadTriggered. Before 68.5.95 #2 fired here, and it still must.
            const own = earlyReload(0, 1, 100, { EarlyReloadSentAt: Date.now() - 2000, EarlyReloadCount: 1 });
            assert.deepStrictEqual(own.posted, [{ key: 'ReloadPlayer', kind: 'early' }], own.logs.join(' | '));
            // A search can delay the stamping poll: still ours at 4.9s.
            assert.strictEqual(earlyReload(0, 1, 100, { EarlyReloadSentAt: Date.now() - 4900, EarlyReloadCount: 1 }).posted.length, 1);
            // A reload stamped well after our early reload (a main-thread reload) is not ours, and holds it.
            assert.deepStrictEqual(earlyReload(0, 1, 100, { EarlyReloadSentAt: Date.now() - 9000, EarlyReloadCount: 1 }).posted, []);
            // An early reload sent after the last stamp (a stale stamp) does not make that stamp ours.
            assert.deepStrictEqual(earlyReload(0, 1, 1000, { EarlyReloadSentAt: Date.now() - 500, EarlyReloadCount: 1 }).posted, []);
            // Firing stamps EarlyReloadSentAt, on both paths, and break start clears it.
            const si = earlyReload(0, 1).si;
            assert.ok(si.EarlyReloadSentAt > 0);
            const src = fnSrc(file);
            assert.strictEqual(src.split('streamInfo.EarlyReloadSentAt = Date.now();').length - 1, 2, 'stamped where each early reload fires');
            assert.ok(src.includes('const stickyOwnEarlyReload = ') && src.includes('&& !stickyOwnEarlyReload;'), 'the sticky path exempts it too');
            assert.ok(src.includes('streamInfo.LoggedEarlyReloadAfterReload = false;\n                streamInfo.EarlyReloadSentAt = 0;'), 'reset at break start');
            assert.ok(/EarlyReloadSentAt: 0,/.test(extractFunction(file, 'createStreamInfo')));
        });
    }
}

// EarlyAdRelease (testing scripts only, opt-in): once Twitch's live marker is in and 2 live segments
// follow the held ad block, the block is dropped from the served playlist and MEDIA-SEQUENCE raised
// by the number dropped -- the step Twitch itself takes ~30s later. Run on the shipped functions
// against every committed fixture, and checked against Twitch's own post-release playlists.
function adLadenStallReload() {
    console.log('--- stall reloads respect the all-ad backup hold ---');
    const braceFrom = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    for (const file of VAFT) {
        // The main-thread loading-circle check, run as shipped on a stalled player.
        const runLoadingCircle = (allBackupsAdLaden) => {
            const block = braceFrom(read(file), '        if (isActivelyStrippingAds && playerForMonitoringBuffering) {');
            let now = 1000000;
            const FakeDate = { now: () => now };
            const video = { ended: false, paused: true, readyState: 2, networkState: 2 };
            const state = { userPauseIntent: false, hasHadData: true, lastReloadAt: 0, lastAdStallReloadAt: 0, adStallStartAt: 0, allBackupsAdLaden: allBackupsAdLaden, loggedAdLadenStallSkip: false };
            const reloads = [], logs = [];
            const tick = new Function('Date', 'isActivelyStrippingAds', 'playerForMonitoringBuffering', 'playerBufferState', 'isOfflineNow', 'logOfflineSkip', 'doTwitchPlayerTask', 'console', block);
            const pm = { player: { getHTMLVideoElement: () => video } };
            for (let i = 0; i < 4; i++) {
                tick(FakeDate, true, pm, state, () => false, () => {}, (...a) => reloads.push(a), { log: (m) => logs.push(m) });
                now += 2000;
            }
            return { reloads, logs };
        };
        check(file + ': a loading circle while every backup type has ads does not reload, and says so once', () => {
            const r = runLoadingCircle(true);
            assert.strictEqual(r.reloads.length, 0);
            assert.strictEqual(r.logs.filter((m) => m.includes('not reloading: every backup type had ads')).length, 1);
        });
        check(file + ': without the hold the loading-circle reload still fires (hard)', () => {
            const r = runLoadingCircle(false);
            assert.deepStrictEqual(r.reloads, [[false, true, 'early']]);
        });
        check(file + ': the worker reports the hold on its banner and the main thread reads it', () => {
            const src = read(file);
            assert.ok(extractFunction(file, 'processM3U8').includes('allBackupsAdLaden: streamInfo.AllBackupsAdLadenAt > 0'));
            const handler = src.indexOf('playerBufferState.allBackupsAdLaden = !!(e.data.hasAds && e.data.allBackupsAdLaden);');
            assert.ok(handler > 0 && src.indexOf('playerBufferState.allBackupsAdLaden = !!(', handler + 1) === -1, 'set exactly once');
            // In the worker-class listener (main thread), not inside the blob literal.
            assert.ok(handler > src.indexOf("if (e.data.key == 'UpdateAdBlockBanner') {"));
            assert.ok(/const playerBufferState = \{[\s\S]*?allBackupsAdLaden: false,[\s\S]*?\};/.test(src), 'declared on playerBufferState');
        });
    }
    for (const file of VAFT.filter((f) => f.includes('testing'))) {
        // The early-release outcome check, run as shipped with and without a reload in its window.
        const runOutcome = (reloadInWindow, o = {}) => {
            const block = braceFrom(read(o.file || file), "if (e.data.key == 'EarlyAdRelease') {");
            const v = { currentTime: 100, readyState: 4, paused: false, ended: false, buffered: { length: 0 } };
            const state = { lastReloadAt: 5 };
            const logs = [], outcomes = [];
            let timer = null;
            const seekPastBufferGap = new Function(extractFunction(o.file || file, 'seekPastBufferGap') + '\nreturn seekPastBufferGap;')();
            const nudgeStuckDecoder = new Function(extractFunction(o.file || file, 'nudgeStuckDecoder') + '\nreturn nudgeStuckDecoder;')();
            const avChecks = [];
            new Function('e', 'getPlayerVideoElement', 'playerBufferState', 'setTimeout', 'console', 'describeLatencyForLog', 'describeBufferedForLog', 'seekPastBufferGap', 'DisableInAdGapSeek', 'logRecoveryOutcome', 'nudgeStuckDecoder', 'logAvOffset', block)(
                { data: { key: 'EarlyAdRelease', source: 'main' } }, () => v, state, (fn) => { timer = fn; }, { log: (m) => logs.push(m) }, () => 'latency: stub', () => 'buffered: stub',
                seekPastBufferGap, !!o.disabled, (...a) => outcomes.push(a), nudgeStuckDecoder, (...a) => avChecks.push(a));
            v.currentTime = reloadInWindow ? 87 : 103;
            if (reloadInWindow) { state.lastReloadAt = 6; }
            Object.assign(v, o.after || {});
            timer();
            if (o.full) { return { logs: logs.join('\n'), outcomes, v, avChecks }; }
            return logs.join('\n');
        };
        const gapAfter = { currentTime: 100.1, readyState: 1, buffered: { length: 2, start: (i) => [90, 126.47][i], end: (i) => [100.5, 150][i] } };
        // The release pair carries the same block, so run it on all four files.
        check(file + ': a release frozen in a buffer gap is seeked past at the 3s outcome (all four files)', () => {
            for (const ff of VAFT) {
                const r = runOutcome(false, { file: ff, full: true, after: gapAfter });
                assert.strictEqual(r.v.currentTime, 126.52, ff);
                assert.ok(r.logs.includes('buffered: stub') && r.logs.includes('Post-release gap seek (main)') && r.logs.includes('seeking 26.4s ahead to 126.5s'), r.logs);
                assert.deepStrictEqual(r.outcomes, [['Post-release gap seek', 3000]]);
            }
        });
        check(file + ': a release frozen inside buffered data gets a decoder nudge at the 3s outcome (all four files)', () => {
            for (const ff of VAFT) {
                const inside = { currentTime: 100.1, readyState: 1, buffered: { length: 1, start: () => 80, end: () => 123 } };
                const r = runOutcome(false, { file: ff, full: true, after: inside });
                assert.ok(Math.abs(r.v.currentTime - 102.1) < 1e-9, ff + ' ' + r.v.currentTime);
                assert.ok(r.logs.includes('Post-release decoder nudge (main)') && r.logs.includes('seeking 2.0s ahead to 102.1s inside buffered data, to restart decoding'), r.logs);
                assert.deepStrictEqual(r.outcomes, [['Post-release decoder nudge', 3000]]);
                // Too little ahead to nudge within the range: left for the 4s check.
                const thin = runOutcome(false, { file: ff, full: true, after: Object.assign({}, inside, { buffered: { length: 1, start: () => 80, end: () => 103 } }) });
                assert.ok(!thin.logs.includes('nudge') && thin.outcomes.length === 0, thin.logs);
            }
        });
        check(file + ': no post-release seek while moving, after a reload, or with the gap seek turned off (all four files)', () => {
            for (const ff of VAFT) for (const [reload, o0] of [[false, { after: Object.assign({}, gapAfter, { currentTime: 103 }) }], [true, { after: Object.assign({}, gapAfter, { currentTime: 87 }) }], [false, { after: gapAfter, disabled: true }], [false, { after: { currentTime: 100.1, readyState: 4 } }]]) {
                const o = Object.assign({ file: ff }, o0);
                const r = runOutcome(reload, Object.assign({ full: true }, o));
                assert.ok(!r.logs.includes('gap seek') && r.outcomes.length === 0 && r.v.currentTime !== 126.52, r.logs);
            }
        });
        check(file + ': the early-release outcome is not reported as a playhead move when a reload intervened', () => {
            const out = runOutcome(true);
            assert.ok(out.includes('not measured'), out);
            assert.ok(!out.includes('advanced'), out);
        });
        check(file + ': without a reload the outcome reports the playhead move', () => {
            assert.ok(runOutcome(false).includes('advanced 3.0s in 3s'));
        });
        check(file + ': the 3s early-release outcome measures the A/V offset, but not after a reload (all four files)', () => {
            for (const ff of VAFT) {
                assert.deepStrictEqual(runOutcome(false, { file: ff, full: true }).avChecks, [['3s after early release']], ff);
                assert.deepStrictEqual(runOutcome(true, { file: ff, full: true }).avChecks, [], ff + ': a reload in the window is not measured');
            }
        });
    }
}
// Testing-only follow-ups to EarlyAdRelease: release after 1 live segment instead of 2
// (EarlyReleaseMinLive), and skip the end-of-break reload after a released main playlist with a
// main-thread check that reloads after all when playback has not resumed (EarlyReleaseSkipReload).
// SameCodecBackup (testing, opt-in): on an HEVC/AV1 stream vaft reloads onto an AVC copy of the
// master at break start and back at break end. With the flag, a backup whose variant has exactly the
// playing CODECS, RESOLUTION and FRAME-RATE is served directly instead, so neither reload happens.
// Same idea as TTV-AB 27.0.0 (4518149). processM3U8 has no harness, so the decision block is sliced
// out of the shipped file and run, and the helper is run on a real master given an HEVC variant.
function sameCodecBackup() {
    console.log('--- SameCodecBackup (testing): HEVC/AV1 backup with the same codec, no reload ---');
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    const master = require('./fixtures/midroll-warn-2026-12-03.json').master;
    // Give the real master an HEVC 1440p60 variant, as a 2K stream's master carries.
    const HEVC = 'hev1.1.6.L150.90,mp4a.40.2';
    const firstInf = master.split('\n').findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
    const withHevc = (codecs, res, fps) => {
        const L = master.split('\n');
        L.splice(firstInf, 0, '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=' + res + ',CODECS="' + codecs + '",FRAME-RATE=' + fps + ',VIDEO="chunked"', 'https://backup.example/v1/playlist/HEVC.m3u8');
        return L.join('\n');
    };
    const playing = { Resolution: '2560x1440', FrameRate: 60, Codecs: HEVC };
    for (const file of VAFT.filter((f) => !TESTING.includes(f))) {
        check(file + ': release does not carry SameCodecBackup', () => {
            assert.ok(!read(file).includes('SameCodecBackup') && !read(file).includes('isSameCodecVariant'));
        });
    }
    check('SameCodecBackup: isSameCodecVariant is identical in both testing files and serialized into the worker', () => {
        assert.strictEqual(extractFunction(TESTING[0], 'isSameCodecVariant'), extractFunction(TESTING[1], 'isSameCodecVariant'));
        for (const f of TESTING) { assert.ok(read(f).includes('${isSameCodecVariant.toString()}'), f); }
    });
    for (const file of TESTING) {
        const helper = () => new Function(extractFunction(file, 'parseAttributes') + '\n' + extractFunction(file, 'isSameCodecVariant') + '\nreturn isSameCodecVariant;')();
        check(file + ': isSameCodecVariant matches only the exact codec, resolution and frame rate', () => {
            const same = helper();
            const url = 'https://backup.example/v1/playlist/HEVC.m3u8';
            assert.strictEqual(same(playing, withHevc(HEVC, '2560x1440', '60.000'), url), true);
            assert.strictEqual(same(playing, withHevc(HEVC, '2560x1440', '60.000'), url + '  '), true, 'trailing space, as getStreamUrlForResolution trims');
            assert.strictEqual(same(playing, withHevc('hvc1.2.4.L150.90,mp4a.40.2', '2560x1440', '60.000'), url), false, 'another HEVC profile');
            assert.strictEqual(same(playing, withHevc('av01.0.12M.08,mp4a.40.2', '2560x1440', '60.000'), url), false, 'AV1');
            assert.strictEqual(same(playing, withHevc(HEVC, '1920x1080', '60.000'), url), false, 'another resolution');
            assert.strictEqual(same(playing, withHevc(HEVC, '2560x1440', '30.000'), url), false, 'another frame rate');
            const avc720 = master.split('\n').find((l, i, a) => i > 0 && a[i - 1].includes('RESOLUTION=1280x720')).trim();
            assert.strictEqual(same(playing, withHevc(HEVC, '2560x1440', '60.000'), avc720), false, 'an AVC variant of the same master');
            assert.strictEqual(same(playing, withHevc(HEVC, '2560x1440', '60.000'), 'https://elsewhere.example/x.m3u8'), false, 'not in the master');
            assert.strictEqual(same({ Resolution: '2560x1440', FrameRate: 60, Codecs: '' }, withHevc(HEVC, '2560x1440', '60.000'), url), false, 'unknown playing codec');
            assert.strictEqual(same(playing, null, url), false);
        });
        check(file + ': the flag is on by default (715.0.61), injected, and off only for the exact string false', () => {
            const src = read(file);
            assert.ok(src.includes('scope.SameCodecBackup = true;') && src.includes('SameCodecBackup = ${SameCodecBackup};'));
            const at = src.indexOf("const lsSameCodecBackup = localStorage.getItem('twitchAdSolutions_sameCodecBackup');");
            const block = src.slice(at, src.indexOf('const lsDisableInAdGapSeek', at));
            const run = (v) => { const logs = []; const on = new Function('localStorage', 'console', 'let SameCodecBackup = true;\n' + block + '\nreturn SameCodecBackup;')(
                { getItem: () => v }, { log: (m) => logs.push(String(m)) }); return { on, logs }; };
            assert.deepStrictEqual([run(null).on, run(null).logs.length, run('true').on, run('true').logs.length], [true, 0, true, 0], 'default on; the old opt-in value is accepted silently');
            assert.ok(!run('false').on && /SameCodecBackup DISABLED/.test(run('false').logs[0]));
            assert.ok(run('yes').on && /ignored, so it stays on/.test(run('yes').logs[0]));
        });
        check(file + ': the break-start AVC reload is held while the flag decides, and the choice is recorded per type', () => {
            const src = read(file);
            const fn = extractFunction(file, 'processM3U8');
            const decl = fn.indexOf('const deferEnhancedReload = SameCodecBackup && EarlyAdRelease && isEnhanced && !SkipPlayerReloadOnHevc && !AlwaysReloadPlayerOnAd;');
            const start = fn.indexOf('if (!deferEnhancedReload && ((isEnhanced && !SkipPlayerReloadOnHevc) || AlwaysReloadPlayerOnAd) && streamInfo.ModifiedM3U8');
            const record = fn.indexOf('if (deferEnhancedReload) { sameCodecByType[playerType] = isSameCodecVariant(currentResolution, encodingsM3u8, streamM3u8Url); }');
            const decide = fn.indexOf('let sameCodecServed = false;');
            assert.ok(decl > 0 && start > decl && record > start && decide > record, [decl, start, record, decide].join(','));
            assert.ok(fn.includes('const stripEnhanced = isEnhanced && streamInfo.ModifiedM3U8 && !sameCodecServed;'));
            assert.ok(src.includes('LoggedSameCodecBackup: false,'));
        });
        // The decision block, run as shipped, against a fake stream state.
        const decideRun = (o) => {
            const fn = extractFunction(file, 'processM3U8');
            const from = fn.indexOf('let sameCodecServed = false;');
            const to = fn.indexOf('\n', fn.indexOf('const stripEnhanced = isEnhanced && streamInfo.ModifiedM3U8 && !sameCodecServed;'));
            const posted = [], logs = [];
            const streamInfo = Object.assign({ ModifiedM3U8: '#EXTM3U avc', IsUsingModifiedM3U8: false, IsShowingAd: true, LoggedSameCodecBackup: false, LastPlayerReload: 0 }, o.si || {});
            const backupM3u8 = o.backup === undefined ? '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:2.000,live\nhttps://backup.example/live1.ts' : o.backup;
            // The real ad checks: hasAdTags reads AdSignifiers from the shipped declareOptions.
            const opts = new Function(extractFunction(file, 'declareOptions') + '\nconst o = {}; declareOptions(o); return o;')();
            const helpers = new Function('AdSignifiers', extractFunction(file, 'hasAdTags') + '\n' + extractFunction(file, 'getHeldAdSegmentUrls') + '\nreturn { hasAdTags, getHeldAdSegmentUrls };')(opts.AdSignifiers);
            const r = new Function('deferEnhancedReload', 'backupM3u8', 'backupPlayerType', 'textStr', 'sameCodecByType', 'streamInfo', 'recentlyReloaded', 'isEnhanced', 'currentResolution', 'postMessage', 'console', 'hasAdTags', 'getHeldAdSegmentUrls',
                fn.slice(from, to) + '\nreturn { sameCodecServed, stripEnhanced };')(
                o.defer !== false, backupM3u8, o.type || 'embed', o.text === undefined ? backupM3u8 : o.text, o.byType || { embed: true }, streamInfo, !!o.recent, true, playing,
                (m) => posted.push(m), { log: (m) => logs.push(String(m)) }, helpers.hasAdTags, helpers.getHeldAdSegmentUrls);
            return Object.assign(r, { posted, logs, streamInfo });
        };
        check(file + ': a same-codec backup is served with no reload and no strip-all, logged once per break', () => {
            const r = decideRun({});
            assert.deepStrictEqual(r.posted, []);
            assert.strictEqual(r.sameCodecServed, true);
            assert.ok(!r.stripEnhanced, 'a same-codec backup must not be stripped whole');
            assert.strictEqual(r.streamInfo.IsUsingModifiedM3U8, false);
            assert.ok(/Same-codec backup \(SameCodecBackup\): embed has hev1/.test(r.logs[0]), r.logs.join('|'));
            assert.strictEqual(decideRun({ si: { LoggedSameCodecBackup: true } }).logs.length, 0);
        });
        check(file + ': a same-codec backup carrying any ad gets the AVC reload: an ad on an HEVC playlist is a 403, not a blank', () => {
            const marked = '#EXTM3U\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:00:00.000Z",DURATION=15.0\n#EXTINF:2.000,live\nhttps://backup.example/live1.ts';
            const labelled = '#EXTM3U\n#EXTINF:2.000,DCM|1\nhttps://backup.example/ad1.ts\n#EXTINF:2.000,live\nhttps://backup.example/live1.ts';
            for (const backup of [marked, labelled]) {
                const r = decideRun({ backup });
                assert.deepStrictEqual(r.posted, [{ key: 'ReloadPlayer' }]);
                assert.ok(!r.sameCodecServed && r.stripEnhanced);
                assert.ok(/has the same codec but carries ads/.test(r.logs[0]), r.logs.join('|'));
            }
        });
        check(file + ': any other outcome reloads onto AVC as without the flag', () => {
            for (const o of [{ byType: { embed: false } }, { backup: null, text: '#EXTM3U main' }, { byType: { site: true } }]) {
                const r = decideRun(o);
                assert.deepStrictEqual(r.posted, [{ key: 'ReloadPlayer' }], JSON.stringify(o));
                assert.ok(r.streamInfo.IsUsingModifiedM3U8 && r.streamInfo.LastPlayerReload > 0);
                assert.ok(r.stripEnhanced, 'the outgoing enhanced playlist is stripped whole, as before');
                assert.ok(/No same-codec backup/.test(r.logs[0]));
            }
        });
        check(file + ': no reload twice, none in the post-ad re-entry window, none without an AVC master, nothing with the flag off', () => {
            // A teardown on a concurrent poll already restored the original master: switching to AVC now would outlive the break.
            const ended = decideRun({ si: { IsShowingAd: false } });
            assert.deepStrictEqual([ended.posted, ended.streamInfo.IsUsingModifiedM3U8], [[], false]);
            assert.deepStrictEqual(decideRun({ byType: { embed: false }, si: { IsUsingModifiedM3U8: true } }).posted, []);
            assert.deepStrictEqual(decideRun({ byType: { embed: false }, recent: true }).posted, []);
            const noAvc = decideRun({ byType: { embed: false }, si: { ModifiedM3U8: null } });
            assert.deepStrictEqual(noAvc.posted, []);
            assert.ok(!noAvc.stripEnhanced);
            const off = decideRun({ defer: false });
            assert.deepStrictEqual([off.posted, off.logs, off.sameCodecServed], [[], [], false]);
            assert.ok(off.stripEnhanced, 'flag off: stripEnhanced exactly as before');
        });
    }
}

function earlyReleaseExperiments() {
    console.log('--- EarlyAdRelease experiments (testing): 1 live segment, no end-of-break reload ---');
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    const braceFrom = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced');
    };
    for (const file of VAFT.filter((f) => !TESTING.includes(f))) {
        check(file + ': release has the reload skip, on by default since 68.5.84, but not the 1-segment release', () => {
            const src = read(file);
            assert.ok(!src.includes('EarlyReleaseMinLive'));
            assert.ok(src.includes('scope.EarlyReleaseSkipReload = true;') && src.includes('EarlyReleaseSkipReload = ${EarlyReleaseSkipReload};'));
        });
        check(file + ': the reload skip is off only for the exact string false; true is accepted silently, anything else reported', () => {
            const src = read(file);
            // Start from the shipped default, so a harness value cannot stand in for it.
            const def = /scope\.EarlyReleaseSkipReload = (true|false);/.exec(src)[1];
            const at = src.indexOf("const lsEarlyReleaseSkipReload = localStorage.getItem('twitchAdSolutions_earlyReleaseSkipReload');");
            const block = src.slice(at, src.indexOf('const lsDisableVodAdBlock', at));
            const run = (v) => { const logs = []; const on = new Function('localStorage', 'console', 'let EarlyAdRelease = true, EarlyReleaseSkipReload = ' + def + ';\n' + block + '\nreturn EarlyReleaseSkipReload;')(
                { getItem: () => v }, { log: (m) => logs.push(String(m)) }); return { on, logs }; };
            assert.deepStrictEqual([run(null).on, run(null).logs.length], [true, 0]);
            assert.deepStrictEqual([run('true').on, run('true').logs.length], [true, 0]);
            assert.ok(!run('false').on && /DISABLED/.test(run('false').logs[0]));
            assert.ok(run('yes').on && /stays ON/.test(run('yes').logs[0]));
        });
    }
    for (const file of VAFT) {
      if (TESTING.includes(file)) {
        check(file + ': minLive defaults to 2 and the skip to on (68.5.84), both injected and read from localStorage', () => {
            const src = read(file);
            assert.ok(src.includes('scope.EarlyReleaseMinLive = 2;') && src.includes('scope.EarlyReleaseSkipReload = true;'));
            assert.ok(src.includes('EarlyReleaseMinLive = ${EarlyReleaseMinLive};') && src.includes('EarlyReleaseSkipReload = ${EarlyReleaseSkipReload};'));
        });
        const parse = (minLive, skip) => {
            const src = read(file);
            const at = src.indexOf("const lsEarlyReleaseMinLive = localStorage.getItem('twitchAdSolutions_earlyReleaseMinLive');");
            const block = src.slice(at, src.indexOf('const lsDisableVodAdBlock', at));
            const logs = [];
            const def = /scope\.EarlyReleaseSkipReload = (true|false);/.exec(src)[1];
            const r = new Function('localStorage', 'console', 'let EarlyAdRelease = true, EarlyReleaseMinLive = 2, EarlyReleaseSkipReload = ' + def + ';\n' + block + '\nreturn [EarlyReleaseMinLive, EarlyReleaseSkipReload];')(
                { getItem: (k) => k.endsWith('MinLive') ? minLive : skip }, { log: (m) => logs.push(String(m)) });
            return { r, logs };
        };
        check(file + ': minLive takes only 1 (2 is the default), the skip goes off only for the exact string false, anything else is reported', () => {
            assert.deepStrictEqual(parse(null, null), { r: [2, true], logs: [] });
            assert.deepStrictEqual(parse('2', 'true').r, [2, true]);
            assert.strictEqual(parse('2', 'true').logs.length, 0);
            const changed = parse('1', 'false');
            assert.deepStrictEqual(changed.r, [1, false]);
            assert.ok(/EarlyReleaseMinLive = 1/.test(changed.logs[0]) && /EarlyReleaseSkipReload DISABLED/.test(changed.logs[1]));
            const bad = parse('0', 'yes');
            assert.deepStrictEqual(bad.r, [2, true]);
            assert.ok(/ignored; use 1 or 2/.test(bad.logs[0]) && /stays ON/.test(bad.logs[1]));
        });
      }
        check(file + ': the skip is captured before EarlyReleasedSources is cleared, and needs a released main playlist', () => {
            const fn = extractFunction(file, 'processM3U8');
            const cap = fn.indexOf("const skipReloadAfterRelease = EarlyReleaseSkipReload && EarlyAdRelease && streamInfo.EarlyReleasedSources.has('main') && !streamInfo.IsUsingModifiedM3U8;");
            const clear = fn.lastIndexOf('streamInfo.EarlyReleasedSources.clear();');
            assert.ok(cap > 0 && clear > cap, 'must be read before the teardown clears it');
            assert.ok(fn.indexOf('const shouldReload = streamInfo.IsUsingModifiedM3U8 || (ReloadPlayerAfterAd && hadStrippedSegments && !cycleRescuedCleanly && !reloadSkippedAfterRelease);') > 0,
                'a ModifiedM3U8 reload must never be skipped');
            const skipBranch = fn.indexOf('} else if (reloadSkippedAfterRelease) {');
            assert.ok(skipBranch > fn.indexOf('if (shouldReload) {') && skipBranch < fn.indexOf("key: 'PauseResumePlayer'", skipBranch), 'the stripped branch must tell the main thread instead of pause/resume');
        });
        // The no-strip branch, run as shipped (same slicing as restoreOriginalMaster).
        const noStrip = (si, skip) => {
            const lines = read(file).split('\n');
            const logAt = lines.findIndex((l) => l.includes("+ ' — clearing backup'"));
            let start = logAt;
            while (start > 0 && lines[start].trim() !== 'if (!hadStrippedSegments) {') { start--; }
            const indent = lines[start].match(/^\s*/)[0];
            const end = lines.findIndex((l, i) => i > start && l === indent + '} else {');
            const posted = [], logged = [];
            new Function('streamInfo', 'postMessage', 'console', 'skipReloadAfterRelease', 'endedOnMain', lines.slice(start + 1, end).join('\n'))(
                si, (m) => posted.push(m), { log: (m) => logged.push(String(m)) }, skip, !!si.endedOnMain);
            return { posted, logged };
        };
        check(file + ': a no-strip break from a committed backup skips its reload, tells the main thread, and says so', () => {
            const r = noStrip({ IsUsingModifiedM3U8: false, LastCommittedBackupPlayerType: 'autoplay', AdSegmentsSeenThisBreak: true }, true);
            assert.deepStrictEqual(r.posted, [{ key: 'EarlyReleaseReloadSkipped', backup: 'autoplay' }]);
            assert.ok(r.logged.some((l) => l.includes('reload skipped (EarlyReleaseSkipReload)')) && !r.logged.some((l) => l.includes('reload follows')), r.logged.join('\n'));
        });
        check(file + ': a break that ended on main tells the main thread so, not the backup served before', () => {
            const r = noStrip({ IsUsingModifiedM3U8: false, LastCommittedBackupPlayerType: 'site', AdSegmentsSeenThisBreak: true, endedOnMain: true }, true);
            assert.deepStrictEqual(r.posted, [{ key: 'EarlyReleaseReloadSkipped', backup: 'main' }]);
            const fn = extractFunction(file, 'processM3U8');
            const cap = fn.indexOf('const endedOnMain = streamInfo.MainHeldForAdsAt > 0;');
            assert.ok(cap > 0 && cap < fn.lastIndexOf('streamInfo.MainHeldForAdsAt = 0;'), 'captured before the teardown zeroes it');
            assert.strictEqual(fn.split("backup: endedOnMain ? 'main' : (streamInfo.LastCommittedBackupPlayerType || null)").length - 1, 2, 'both skip sites');
            assert.ok(read(file).includes("const fromBackup = e.data.backup === 'main' ? ' (break ended on main, its ad blanked)' : "));
        });
        check(file + ': without the skip the committed backup still gets its hard reload', () => {
            const r = noStrip({ IsUsingModifiedM3U8: false, LastCommittedBackupPlayerType: 'autoplay', AdSegmentsSeenThisBreak: true }, false);
            assert.deepStrictEqual(r.posted, [{ key: 'ReloadPlayer', kind: 'early' }]);
        });
        // The main-thread check, run as shipped.
        const check4s = (o) => {
            const block = braceFrom(read(file), "if (e.data.key == 'EarlyReleaseReloadSkipped') {");
            let frames = 1000, hidden = !!o.hidden0;
            const v = { currentTime: 100, readyState: 4, paused: false, ended: false, videoHeight: 1080, seekable: { length: 1, end: () => v.currentTime + (o.behind === undefined ? 3 : o.behind) } };
            if (!o.noQuality) { v.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames }); }
            const state = { lastReloadAt: 5, userPauseIntent: !!o.userPause, reloadSkippedAt: 0 };
            const logs = [], reloads = [];
            let timer = null, delay = 0;
            const timers = [];
            const describeLatencyForLog = new Function('getPlayerAndState', extractFunction(file, 'describeLatencyForLog') + '\nreturn describeLatencyForLog;')(() => null);
            const describeBufferedForLog = new Function(extractFunction(file, 'describeBufferedForLog') + '\nreturn describeBufferedForLog;')();
            const seekPastBufferGap = new Function(extractFunction(file, 'seekPastBufferGap') + '\nreturn seekPastBufferGap;')();
            const nudgeStuckDecoder = new Function(extractFunction(file, 'nudgeStuckDecoder') + '\nreturn nudgeStuckDecoder;')();
            const followUps = [];
            const current = { el: v };
            const avChecks = [];
            new Function('e', 'getPlayerVideoElement', 'playerBufferState', 'setTimeout', 'console', 'doTwitchPlayerTask', 'isDocumentHidden', 'describeLatencyForLog', 'logRecoveryOutcome', 'describeBufferedForLog', 'seekPastBufferGap', 'DisableInAdGapSeek', 'nudgeStuckDecoder', 'logAvOffset', block)(
                { data: { key: 'EarlyReleaseReloadSkipped', backup: 'autoplay' } }, () => current.el, state, (fn, ms) => { timers.push([fn, ms]); timer = fn; delay = ms; }, { log: (m) => logs.push(m) }, (...a) => reloads.push(a), () => hidden, describeLatencyForLog, (...a) => followUps.push(a),
                describeBufferedForLog, seekPastBufferGap, !!o.disabled, nudgeStuckDecoder, (...a) => avChecks.push(a));
            Object.assign(v, o.after || {});
            frames += o.decoded === undefined ? 120 : o.decoded;
            if (o.hidden1 !== undefined) { hidden = o.hidden1; }
            if (o.otherReload) { state.lastReloadAt = 6; }
            timers.shift()[0]();
            // The gap seek's re-check, when there is one.
            const next = (after2, decoded2, otherReload2, swap) => {
                Object.assign(v, after2 || {});
                if (swap) { swap(state, current); }
                frames += decoded2 === undefined ? 90 : decoded2;
                if (otherReload2) { state.lastReloadAt = 7; }
                const t = timers.shift();
                t[0]();
                return t[1];
            };
            return { logs: logs.join('\n'), reloads, delay, state, followUps, avChecks, timers, next, v, get allLogs() { return logs.join('\n'); } };
        };
        const gapped = { currentTime: 100.1, readyState: 1, buffered: { length: 2, start: (i) => [90, 126.47][i], end: (i) => [100.5, 150][i] } };
        check(file + ': a stalled player in a buffer gap is seeked past instead of reloaded, and kept if it plays', () => {
            const r = check4s({ after: gapped, decoded: 0 });
            assert.deepStrictEqual(r.reloads, []);
            assert.strictEqual(r.v.currentTime, 126.52);
            assert.ok(r.logs.includes('buffer gap, seeking 26.4s ahead to 126.5s') && r.logs.includes('buffered 90.0-100.5 126.5-150.0 (playhead 100.1s)'), r.logs);
            assert.strictEqual(r.next({ currentTime: 129.52, readyState: 4 }), 3000);
            assert.deepStrictEqual(r.reloads, []);
            assert.ok(r.state.reloadSkippedAt > 0 && r.allLogs.includes('gap seek: playback resumed — playhead advanced 3.0s in 3s, 90 frames'), r.allLogs);
            assert.deepStrictEqual(r.followUps, [['Skipped-reload follow-up', 16000]]);
        });
        check(file + ': after the gap seek, still stalled reloads; moving without frames forces the reload', () => {
            const a = check4s({ after: gapped, decoded: 0 });
            a.next({ currentTime: 126.52, readyState: 1 }, 0);
            assert.deepStrictEqual(a.reloads, [[false, true, 'early']]);
            assert.ok(a.allLogs.includes('still stalled') && a.state.reloadSkippedAt === 0, a.allLogs);
            const b = check4s({ after: gapped, decoded: 0 });
            b.next({ currentTime: 129.52, readyState: 4 }, 0);
            assert.deepStrictEqual(b.reloads, [[false, true, 'early', true]]);
            // The playhead creeping while still starved is not playback, frames or not.
            const e2 = check4s({ after: gapped, decoded: 0 });
            e2.next({ currentTime: 129.52, readyState: 2 }, 90);
            assert.deepStrictEqual(e2.reloads, [[false, true, 'early']]);
            assert.strictEqual(e2.state.reloadSkippedAt, 0);
            const c = check4s({ after: gapped, decoded: 0 });
            c.next({}, 0, true);
            assert.deepStrictEqual(c.reloads, [], 'something else reloaded meanwhile');
            const d = check4s({ after: gapped, decoded: 0 });
            d.state.userPauseIntent = true;
            d.next({ paused: true }, 0);
            assert.deepStrictEqual(d.reloads, [], 'a user pause during the re-check is left alone');
        });
        check(file + ': a player stuck inside buffered data (the 2026-12-06 shape) gets a decoder nudge before any reload', () => {
            // playhead 380.4s inside 352.0-403.2 at readyState 1: one range, nothing ahead of it to seek to.
            const stuck = { currentTime: 380.4, readyState: 1, buffered: { length: 1, start: () => 352, end: () => 403.2 } };
            const r = check4s({ after: stuck, decoded: 0 });
            assert.deepStrictEqual(r.reloads, []);
            assert.ok(Math.abs(r.v.currentTime - 382.4) < 1e-9);
            assert.ok(r.logs.includes('decoder stuck on buffered data, seeking 2.0s ahead to 382.4s'), r.logs);
            r.next({ currentTime: 385.4, readyState: 4 });
            assert.ok(r.allLogs.includes('Skipped-reload decoder nudge: playback resumed') && r.state.reloadSkippedAt > 0, r.allLogs);
            const still = check4s({ after: stuck, decoded: 0 });
            still.next({ currentTime: 382.4, readyState: 1 }, 0);
            assert.deepStrictEqual(still.reloads, [[false, true, 'early']]);
            assert.ok(still.allLogs.includes('Skipped-reload decoder nudge: still stalled'), still.allLogs);
        });
        check(file + ': the re-check after a seek leaves the player alone if a new break started, the element was replaced, or it ended', () => {
            const cases = [
                [(st) => { st.inAdBreak = true; }, 'a new ad break started meanwhile'],
                [(st, cur) => { cur.el = { currentTime: 0, readyState: 1, paused: false, ended: false }; }, 'the video element was replaced meanwhile'],
                [(st, cur) => { cur.el.ended = true; }, 'the video ended'],
            ];
            for (const [swap, text] of cases) {
                const r = check4s({ after: gapped, decoded: 0 });
                r.next({ currentTime: 126.52, readyState: 1 }, 0, false, swap);
                assert.deepStrictEqual(r.reloads, [], text);
                assert.ok(r.allLogs.includes(text), r.allLogs);
            }
            // No element at all is a broken player: that still reloads.
            const none = check4s({ after: gapped, decoded: 0 });
            none.next({}, 0, false, (st, cur) => { cur.el = null; });
            assert.deepStrictEqual(none.reloads, [[false, true, 'early']]);
        });
        check(file + ': with no range ahead, or the gap seek turned off, a stalled player reloads at once as before', () => {
            for (const o of [{ after: Object.assign({}, gapped, { buffered: { length: 1, start: () => 90, end: () => 100.5 } }) }, { after: gapped, disabled: true }]) {
                const r = check4s(o);
                assert.deepStrictEqual(r.reloads, [[false, true, 'early']]);
                assert.strictEqual(r.timers.length, 0);
                assert.strictEqual(r.v.currentTime, 100.1);
            }
        });
        check(file + ': playback moving 4s later keeps the skip, and logs the height', () => {
            const r = check4s({ after: { currentTime: 104 } });
            assert.strictEqual(r.delay, 4000);
            assert.deepStrictEqual(r.reloads, []);
            assert.ok(r.logs.includes('advanced 4.0s in 4s') && r.logs.includes('1080p') && r.logs.includes('autoplay, 360p'), r.logs);
        });
        check(file + ': playback moving but more than 7s behind live gets the reload after all, as doTwitchPlayerTask would', () => {
            const r = check4s({ behind: 9.5, after: { currentTime: 104 } });
            assert.deepStrictEqual(r.reloads, [[false, true, 'early']]);
            assert.ok(r.logs.includes('9.5s behind live') && r.logs.includes('reset latency'), r.logs);
            const near = check4s({ behind: 6.9, after: { currentTime: 104 } });
            assert.deepStrictEqual(near.reloads, [], 'within 7s of live the skip stands');
            assert.ok(near.logs.includes('6.9s behind live') && near.logs.includes('resumed without it'), near.logs);
            for (const seekable of [{ length: 0 }, { length: 1, end: () => NaN }, { length: 1, end: () => 1e9 }, undefined]) {
                const unk = check4s({ after: { currentTime: 104, seekable } });
                assert.deepStrictEqual(unk.reloads, [], 'unknown latency keeps the skip: playback is already verified moving');
            }
        });
        check(file + ': playhead moving but no video frames decoded (audio-only freeze) gets the hard reload after all', () => {
            for (const decoded of [0, 1, 4]) {
                const r = check4s({ after: { currentTime: 104 }, decoded });
                assert.deepStrictEqual(r.reloads, [[false, true, 'early', true]], 'decoded ' + decoded + ': forced, since a frozen player reads as healthy');
                assert.ok(r.logs.includes('video frozen') && r.logs.includes(decoded + ' video frame(s)'), r.logs);
                assert.strictEqual(r.state.reloadSkippedAt, 0, 'a frozen player is not a kept skip');
            }
            const ok = check4s({ after: { currentTime: 104 }, decoded: 5 });
            assert.deepStrictEqual(ok.reloads, []);
            assert.deepStrictEqual(ok.followUps, [['Skipped-reload follow-up', 16000]], 'a kept skip is checked again ~20s after the break');
            assert.deepStrictEqual(ok.avChecks, [['~20s after the break, reload skipped', 16000]], 'and its A/V offset measured then');
            assert.deepStrictEqual(check4s({ after: { currentTime: 104 }, decoded: 0 }).avChecks, [], 'not for a frozen player, which reloads');
            assert.deepStrictEqual(check4s({ after: { currentTime: 104 }, decoded: 0 }).followUps, [], 'a frozen player reloads instead');
            assert.ok(ok.logs.includes('5 frames') && ok.state.reloadSkippedAt > 0, ok.logs);
        });
        check(file + ': frames are not judged when hidden at either end, or without the quality API', () => {
            for (const o of [{ hidden0: true, hidden1: false }, { hidden1: true }, { noQuality: true }]) {
                const r = check4s(Object.assign({ after: { currentTime: 104 }, decoded: 0 }, o));
                assert.deepStrictEqual(r.reloads, [], JSON.stringify(o));
                assert.ok(r.logs.includes('resumed without it') && !r.logs.includes('frames,'), r.logs);
            }
        });
        check(file + ': after a kept skip the wedge check goes straight to the hard reload, since a pause/play cannot flush the buffer', () => {
            const src = read(file);
            assert.ok(src.includes('const wedgeReload = playerBufferState.wedgeActions >= 2 || (Date.now() - playerBufferState.reloadSkippedAt) < 60000;'));
            assert.ok(/\n        reloadSkippedAt: 0,/.test(src), 'declared in playerBufferState');
            const w = src.indexOf('const wedgeReload = ');
            const call = src.indexOf("doTwitchPlayerTask(false, true, 'early'", w);
            assert.ok(src.slice(call, call + 50).startsWith("doTwitchPlayerTask(false, true, 'early', true)"), 'the wedge reload must be forced');
        });
        check(file + ': a forced reload bypasses the player-healthy skip, which a frozen decoder passes', () => {
            const src = read(file);
            const fn = src.indexOf('    function doTwitchPlayerTask(isPausePlay, isReload, reloadKind, forceReload');
            assert.ok(fn > 0);
            const guard = src.indexOf('        if (isReload && !forceReload) {', fn);
            const skip = src.indexOf('Skipping reload — player healthy', fn);
            assert.ok(guard > fn && skip > guard, 'the healthy skip must sit inside the !forceReload guard');
            assert.ok(src.slice(guard, skip).split('\n').filter((l) => /^        \S/.test(l)).length === 1, 'and no other top-level statement between them');
        });
        check(file + ': a stalled player gets the hard reload after all', () => {
            for (const after of [{ currentTime: 100.5 }, { currentTime: 104, readyState: 2 }, { currentTime: 104, paused: true }]) {
                const r = check4s({ after });
                assert.deepStrictEqual(r.reloads, [[false, true, 'early']], JSON.stringify(after));
                assert.ok(r.logs.includes('reloading after all'));
            }
        });
        check(file + ': a user pause is left alone, and so is a player something else reloaded', () => {
            assert.deepStrictEqual(check4s({ userPause: true, after: { paused: true } }).reloads, []);
            const r = check4s({ otherReload: true, after: { currentTime: 100 } });
            assert.deepStrictEqual(r.reloads, []);
            assert.ok(r.logs.includes('reloaded by something else'));
        });
        // Replays each captured break through the shipped release: applyEarlyAdRelease until the break
        // ends 2 polls after the first release, then the shipped carry-over block on every poll after.
        check(file + ': after the break a released main playlist stays released until Twitch releases it', () => {
            const fn = extractFunction(file, 'processM3U8');
            const carry = braceFrom(fn, 'if (streamInfo.EarlyReleaseCarryOver && !haveAdTags && !streamInfo.IsShowingAd) {');
            const helpers = ['getDeclaredAdWindow', 'getHeldAdSegmentUrls', 'earlyReleasePlaylist', 'applyEarlyAdRelease'].map((n) => extractFunction(file, n)).join('\n');
            const env = new Function('postMessage', 'console', 'AdSegmentCache', 'EarlyReleaseMinLive', helpers
                + '\nreturn { applyEarlyAdRelease, carry: (streamInfo, haveAdTags, textStr) => { ' + carry + ' return textStr; } };')(() => {}, { log: () => {} }, new Map(), 2);
            const seqOf = (t) => Number((t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
            const fs = require('fs'), path = require('path');
            let carried = 0, ended = 0;
            for (const name of fs.readdirSync(path.join(__dirname, 'fixtures')).filter((n) => n.endsWith('.json'))) {
                const polls = mainSessionPolls(require('./fixtures/' + name).mediaPolls);
                const si = { EarlyReleasedSources: new Set(), EarlyReleaseCarryOver: false, IsShowingAd: true };
                let releasedAt = -1, prev = -1, prevRaw = -1;
                polls.forEach((p, i) => {
                    let out;
                    if (si.IsShowingAd) {
                        out = env.applyEarlyAdRelease(p, si, 'main');
                        if (releasedAt < 0 && si.EarlyReleasedSources.has('main')) { releasedAt = i; }
                        if (releasedAt >= 0 && i === releasedAt + 2) {// the teardown, as shipped: capture, then clear
                            si.EarlyReleaseCarryOver = si.EarlyReleasedSources.has('main');
                            si.EarlyReleasedSources.clear(); si.IsShowingAd = false;
                        }
                    } else {
                        out = env.carry(si, false, p);
                        if (out !== p) { carried++; }
                        assert.ok(!/,(DCM|Amazon)\|/.test(out), name + ' poll ' + i + ': ad segment served after the break');
                    }
                    if (prev >= 0 && seqOf(p) >= prevRaw) { assert.ok(seqOf(out) >= prev, name + ' poll ' + i + ': MEDIA-SEQUENCE ' + prev + ' -> ' + seqOf(out)); }
                    prev = seqOf(out); prevRaw = seqOf(p);
                });
                if (releasedAt >= 0 && !si.EarlyReleaseCarryOver) { ended++; }
            }
            // Floors, so this cannot pass by carrying nothing: several fixtures run past Twitch's own release.
            assert.ok(carried >= 40 && ended >= 4, 'carried ' + carried + ' polls, ended on ' + ended + ' fixtures');
        });
        check(file + ': carry-over is set at teardown before the clear, and reset when a break starts', () => {
            const fn = extractFunction(file, 'processM3U8');
            const set = fn.indexOf("streamInfo.EarlyReleaseCarryOver = streamInfo.EarlyReleasedSources.has('main');");
            assert.ok(set > 0 && fn.indexOf('streamInfo.EarlyReleasedSources.clear();', set) === fn.lastIndexOf('streamInfo.EarlyReleasedSources.clear();'), 'set just before the teardown clear');
            const start = fn.indexOf('streamInfo.EarlyReleasedSources.clear();');
            assert.ok(start < set && fn.slice(start, start + 120).includes('streamInfo.EarlyReleaseCarryOver = false;'), 'reset at break start');
            assert.ok(/EarlyReleaseCarryOver: false,/.test(extractFunction(file, 'createStreamInfo')), 'declared in createStreamInfo');
        });
        check(file + ': the check is on the main thread', () => {
            const src = read(file), h = "e.data.key == 'EarlyReleaseReloadSkipped'";
            const body = blobBody(src);
            assert.ok(src.includes(h) && !body.includes(h) && src.indexOf(h) > src.indexOf(body) + body.length);
        });
    }
}

function earlyAdRelease() {
    console.log('--- EarlyAdRelease (opt-in): dropping the held ad block early ---');
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    const seqOf = (t) => Number((t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1]);
    const segMap = (t) => {
        const m = new Map(); const L = t.split('\n'); let n = seqOf(t);
        for (let i = 0; i < L.length - 1; i++) { if (L[i].startsWith('#EXTINF')) { m.set(L[i + 1].trim(), { seq: n++, live: L[i].includes(',live') }); } }
        return m;
    };
    const fs = require('fs'), path = require('path');
    const fixtures = fs.readdirSync(path.join(__dirname, 'fixtures')).filter((n) => n.endsWith('.json'));
    const scope = (file, posted, logs, minLive) => new Function('postMessage', 'console', 'AdSegmentCache', 'EarlyReleaseMinLive',
        extractFunction(file, 'getDeclaredAdWindow') + '\n' + extractFunction(file, 'getHeldAdSegmentUrls') + '\n'
        + extractFunction(file, 'earlyReleasePlaylist') + '\n' + extractFunction(file, 'applyEarlyAdRelease')
        + '\nreturn { earlyReleasePlaylist, applyEarlyAdRelease };')(
        (m) => posted.push(m), { log: (m) => logs.push(String(m)) }, new Map(), minLive || 2);
    check('EarlyAdRelease: the helpers are identical in all four vaft files (opt-in in release since 68.5.79)', () => {
        // The testing pair reads its release threshold from EarlyReleaseMinLive; release keeps the 2.
        const asRelease = (f, n) => TESTING.includes(f) ? extractFunction(f, n).split('EarlyReleaseMinLive').join('2') : extractFunction(f, n);
        for (const n of ['earlyReleasePlaylist', 'applyEarlyAdRelease']) {
            for (const f of VAFT) { assert.strictEqual(asRelease(f, n), asRelease(TESTING[0], n), f + ': ' + n); }
        }
        for (const f of TESTING) { assert.ok(extractFunction(f, 'applyEarlyAdRelease').includes('earlyReleasePlaylist(textStr, EarlyReleaseMinLive)'), f); }
    });
    for (const file of VAFT) {
        check(file + ': early release keeps every live segment on the number Twitch gives it after its own release', () => {
            const { earlyReleasePlaylist } = scope(file, [], []);
            let checked = 0, released = 0, elapsedChecked = 0, elapsedExact = 0;
            const elapsedMap = (t) => {
                const m = new Map(); const L = t.split('\n');
                let e = Number((t.match(/#EXT-X-TWITCH-ELAPSED-SECS:([\d.]+)/) || [])[1]);
                for (let i = 0; i < L.length - 1; i++) { if (L[i].startsWith('#EXTINF')) { m.set(L[i + 1].trim(), e); e += parseFloat(L[i].slice(8)); } }
                return m;
            };
            for (const name of fixtures) {
                const polls = mainSessionPolls(require('./fixtures/' + name).mediaPolls);
                const lastMarked = polls.map((t) => t.includes('twitch-stitched-ad')).lastIndexOf(true);
                const truth = new Map(), truthElapsed = new Map();
                if (lastMarked >= 0) { for (const p of polls.slice(lastMarked + 1)) { for (const [u, v] of segMap(p)) { truth.set(u, v.seq); } for (const [u, e] of elapsedMap(p)) { truthElapsed.set(u, e); } } }
                for (const p of polls) for (const minLive of [2, 1]) {
                    const r = earlyReleasePlaylist(p, minLive);
                    if (!r) { continue; }
                    released++;
                    for (const [u, v] of segMap(r.text)) {
                        assert.ok(v.live, name + ': an ad segment survived the release');
                        if (truth.has(u)) { checked++; assert.strictEqual(v.seq, truth.get(u), name + ': ' + u + ' renumbered'); }
                    }
                    // EXT-X-TWITCH-ELAPSED-SECS is the first listed segment's elapsed time, and Twitch raises
                    // it by the dropped segments' duration when it releases the block itself (TTV-AB 30.0.0).
                    // Within 1s, not exact: on midroll-fulltail Twitch counts a whole 2s across a live segment
                    // that lists less, so its own figure disagrees with its durations by 0.759s there.
                    for (const [u, e] of elapsedMap(r.text)) {
                        if (!truthElapsed.has(u)) { continue; }
                        elapsedChecked++;
                        const d = Math.abs(e - truthElapsed.get(u));
                        assert.ok(d < 1, name + ': ELAPSED-SECS off by ' + d.toFixed(3) + 's for ' + u);
                        if (d < 0.001) { elapsedExact++; }
                    }
                    assert.ok(!/CLASS="twitch-(stitched-ad|ad-quartile)"/.test(r.text), name + ': an ad marker survived');
                    assert.ok(r.text.includes('STREAM-SOURCE="live"'), name + ': the live marker was dropped');
                    assert.ok(!r.text.includes('#EXT-X-DISCONTINUITY'), name + ': a discontinuity survived');
                }
            }
            // A floor, so the check cannot pass by releasing nothing: 8 fixtures reach the live marker.
            assert.ok(released >= 200 && checked >= 1200, 'released ' + released + ' polls, checked ' + checked + ' segments');
            assert.ok(elapsedChecked >= 1200 && elapsedExact / elapsedChecked > 0.97, 'ELAPSED-SECS: ' + elapsedExact + ' of ' + elapsedChecked + ' exact');
        });
        // Twitch's own header DATERANGEs must survive a release: the session, serving assignment, trigger and
        // playlist-creation timestamp say nothing about the ad, and the player is handed this playlist as if
        // Twitch had released it. Only the ad's markers and the maf-ad go. TTV-AB 32.0.0 (5be303ca) added the
        // same check after its test playlists turned out to lack these lines.
        check(file + ': early release keeps Twitch\'s session, assignment, trigger and timestamp tags', () => {
            const { earlyReleasePlaylist } = scope(file, [], []);
            const tags = (t) => (t.match(/CLASS="(timestamp|twitch-session|twitch-assignment|twitch-trigger)"[^\n]*/g) || []).sort();
            let released = 0;
            for (const name of fixtures) {
                for (const p of mainSessionPolls(require('./fixtures/' + name).mediaPolls)) for (const minLive of [2, 1]) {
                    const r = earlyReleasePlaylist(p, minLive);
                    if (!r) { continue; }
                    released++;
                    assert.deepStrictEqual(tags(r.text), tags(p), name + ': a header DATERANGE was lost or changed');
                }
            }
            assert.ok(released >= 200, 'released only ' + released + ' polls');
        });
        check(file + ': nothing to release on a clean poll, an all-ad poll, or ad at the edge', () => {
            const { earlyReleasePlaylist } = scope(file, [], []);
            const s = (k, n, from) => Array.from({ length: n }, (_, i) => '#EXT-X-PROGRAM-DATE-TIME:2030-01-01T00:00:' + String(from + i * 2).padStart(2, '0') + '.000Z\n#EXTINF:2.000,' + k + '\nhttps://x.invalid/' + k + (from + i) + '.ts');
            const head = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100';
            assert.strictEqual(earlyReleasePlaylist([head].concat(s('live', 5, 0)).join('\n'), 2), null);
            assert.strictEqual(earlyReleasePlaylist([head].concat(s('DCM|1', 5, 0)).join('\n'), 2), null);
            assert.strictEqual(earlyReleasePlaylist([head].concat(s('live', 3, 0), s('DCM|1', 2, 6)).join('\n'), 2), null);
            assert.strictEqual(earlyReleasePlaylist([head].concat(s('DCM|1', 3, 0), s('live', 1, 6)).join('\n'), 2), null, 'one live segment is below the minimum');
            const r = earlyReleasePlaylist([head].concat(s('live', 2, 0), s('DCM|1', 3, 4), s('live', 2, 10)).join('\n'), 2);
            assert.ok(r && r.dropped === 5 && r.toSeq === 105 && seqOf(r.text) === 105, JSON.stringify(r && { d: r.dropped, s: r.toSeq }));
        });
        check(file + ': once released, a playlist stays released, so MEDIA-SEQUENCE never goes back', () => {
            // midroll-fulltail drops its marker while ad segments remain: gated on the marker alone,
            // that poll would go out unreleased and lower MEDIA-SEQUENCE under the player.
            for (const name of fixtures) {
                const posted = [], logs = [];
                const { applyEarlyAdRelease } = scope(file, posted, logs);
                const si = { EarlyReleasedSources: new Set() };
                const polls = mainSessionPolls(require('./fixtures/' + name).mediaPolls);
                let prevRaw = null, prevOut = null;
                for (const p of polls) {
                    const out = applyEarlyAdRelease(p, si, 'main');
                    // Only steps the capture itself does not make (midroll-pageopen has one poll recorded out of order).
                    if (prevOut !== null && seqOf(p) >= prevRaw) { assert.ok(seqOf(out) >= prevOut, name + ': MEDIA-SEQUENCE ' + prevOut + ' -> ' + seqOf(out)); }
                    prevRaw = seqOf(p); prevOut = seqOf(out);
                }
                const released = si.EarlyReleasedSources.size > 0;
                assert.strictEqual(logs.filter((l) => /Early release \(EarlyAdRelease\)/.test(l)).length, released ? 1 : 0, name + ': logged once per break');
                assert.deepStrictEqual(posted, released ? [{ key: 'EarlyAdRelease', source: 'main' }] : [], name);
            }
        });
        check(file + ': the release is gated on the live marker until it first fires', () => {
            const { applyEarlyAdRelease } = scope(file, [], []);
            // An ad block followed by live content but no live marker: never the first release.
            const t = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:2.000,DCM|1\nhttps://x.invalid/a.ts\n#EXTINF:2.000,live\nhttps://x.invalid/b.ts\n#EXTINF:2.000,live\nhttps://x.invalid/c.ts';
            assert.strictEqual(applyEarlyAdRelease(t, { EarlyReleasedSources: new Set() }, 'main'), t);
            assert.notStrictEqual(applyEarlyAdRelease(t, { EarlyReleasedSources: new Set(['main']) }, 'main'), t, 'a released source stays released');
        });
        check(file + ': wiring -- on by default (68.5.81), injected, called on the backup before stripping and on every in-break clean poll', () => {
            const src = read(file);
            assert.ok(src.includes('scope.EarlyAdRelease = true;'), 'default must be on');
            assert.ok(src.includes('EarlyAdRelease = ${EarlyAdRelease};'), 'not injected into the worker');
            assert.ok(src.includes('${earlyReleasePlaylist.toString()}') && src.includes('${applyEarlyAdRelease.toString()}'), 'not serialized into the blob');
            const fn = extractFunction(file, 'processM3U8');
            const b = fn.indexOf('textStr = applyEarlyAdRelease(textStr, streamInfo, backupPlayerType);');
            assert.ok(b > 0 && b < fn.indexOf('textStr = stripAdSegments(textStr, stripEnhanced, streamInfo', b), 'backup release must precede the strip');
            const branch = fn.indexOf('} else if (streamInfo.IsShowingAd) {');
            const m = fn.indexOf("textStr = applyEarlyAdRelease(textStr, streamInfo, 'main');");
            assert.ok(branch > 0 && m > branch && m < fn.indexOf('if (!streamInfo.PendingAdEndAt)', branch), 'main release must open the in-break clean branch');
            assert.ok(fn.includes('getLiveMarkerAdOver(textStr, EarlyAdRelease ? ' + (TESTING.includes(file) ? 'EarlyReleaseMinLive' : '2') + ' : 4)'), 'the clean-poll threshold must follow the flag');
            assert.strictEqual((src.match(/streamInfo\.EarlyReleasedSources\.clear\(\);/g) || []).length, 2, 'cleared at break start and teardown');
            const body = blobBody(src), h = "e.data.key == 'EarlyAdRelease'";
            assert.ok(src.includes(h) && !body.includes(h) && src.indexOf(h) > src.indexOf(body) + body.length, 'the outcome handler must be on the main thread');
        });
        check(file + ': only the exact string false turns it off; the old true is silent; anything else is reported and stays on', () => {
            const src = read(file);
            const at = src.indexOf("const lsEarlyAdRelease = localStorage.getItem('twitchAdSolutions_earlyAdRelease');");
            const ends = ['const lsEarlyReleaseMinLive', 'const lsEarlyReleaseSkipReload', 'const lsDisableVodAdBlock'].map((k) => src.indexOf(k, at)).filter((i) => i > 0);
            const block = src.slice(at, Math.min(...ends));
            const run = (v) => { const logs = []; const on = new Function('localStorage', 'console', 'let EarlyAdRelease = true;\n' + block + '\nreturn EarlyAdRelease;')(
                { getItem: () => v }, { log: (m) => logs.push(String(m)) }); return { on, logs }; };
            assert.deepStrictEqual([run(null).on, run(null).logs.length], [true, 0]);
            assert.deepStrictEqual([run('true').on, run('true').logs.length], [true, 0]);
            assert.ok(!run('false').on && /DISABLED/.test(run('false').logs[0]));
            assert.ok(run('yes').on && /stays ON/.test(run('yes').logs[0]));
        });
    }
}

// strip's banner lookup. The worker listener cached the banner element once, so after Twitch
// rebuilt the player (channel change, reload) it kept writing to a detached element and the banner
// never showed again until a page reload. It now looks it up again once the kept one is gone.
// Runs the shipped listener and getAdBlockDiv against a fake page whose player is rebuilt.
function stripBannerReconnect() {
    console.log('--- strip: the banner survives a rebuilt player ---');
    const braceAt = (src, at) => {
        let depth = 0;
        for (let i = src.indexOf('{', at); i < src.length; i++) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}' && --depth === 0) return i + 1;
        }
        throw new Error('unbalanced');
    };
    const run = () => {
        const src = read('strip/strip.user.js');
        const lAt = src.indexOf("this.addEventListener('message', (e) => {");
        const listener = src.slice(lAt, braceAt(src, lAt)) + ');';
        const gAt = src.indexOf('function getAdBlockDiv() {');
        const getter = src.slice(gAt, braceAt(src, gAt));
        const makeRoot = () => {
            const root = { connected: true, kids: [] };
            root.querySelector = (sel) => sel === '.tas-adblock-overlay' ? (root.kids.find((k) => k.className === 'tas-adblock-overlay') || null) : null;
            root.appendChild = (el) => { el.parent = root; root.kids.push(el); };
            return root;
        };
        const page = { root: makeRoot() };
        const document = {
            querySelector: (sel) => sel === '.video-player' ? page.root : null,
            createElement: () => {
                const p = { textContent: '' };
                const el = { style: {}, set innerHTML(v) {}, querySelector: (sel) => sel === 'p' ? p : null };
                Object.defineProperty(el, 'isConnected', { get: () => !!(el.parent && el.parent.connected) });
                return el;
            },
        };
        let handler = null;
        const target = { addEventListener: (k, f) => { handler = f; } };
        new Function('document', 'target',
            'let adBlockDiv = null; const reloadTwitchPlayer = () => {};\n' + getter
            + '\n(function () { ' + listener + ' }).call(target);')(document, target);
        return { page, makeRoot, send: (d) => handler({ data: Object.assign({ key: 'UpdateAdBlockBannerStripping' }, d) }) };
    };
    const banner = (root) => root.kids.find((k) => k.className === 'tas-adblock-overlay');
    check('strip: after the player is rebuilt, the banner is created on the new one and shown', () => {
        const r = run();
        r.send({ isStrippingAdSegments: true, isMidroll: true, numStrippedAdSegments: 3 });
        assert.strictEqual(banner(r.page.root).P.textContent, 'Stripping midroll ads (3)');
        r.page.root.connected = false;
        r.page.root = r.makeRoot();
        r.send({ isStrippingAdSegments: true, isMidroll: true, numStrippedAdSegments: 5 });
        const b = banner(r.page.root);
        assert.ok(b, 'no banner on the rebuilt player');
        assert.strictEqual(b.P.textContent, 'Stripping midroll ads (5)');
        assert.strictEqual(b.style.display, 'block');
    });
    check('strip: while the player stays, the same banner is reused', () => {
        const r = run();
        r.send({ isStrippingAdSegments: true, isMidroll: false, numStrippedAdSegments: 1 });
        r.send({ isStrippingAdSegments: false });
        assert.strictEqual(r.page.root.kids.length, 1);
        assert.strictEqual(banner(r.page.root).style.display, 'none');
    });
}

function recoveryCacheAge() {
    console.log('--- recovery segments: a stale cache is not replayed ---');
    const scopeFor = (file) => {
        const decl = extractFunction(file, 'declareOptions');
        const keys = Object.keys(new Function(decl + '\nconst o = {}; declareOptions(o); return o;')());
        const logs = [];
        const body = 'const console = { log: (m) => logs.push(String(m)) };\n'
            + ['declareOptions', 'hasAdTags', 'createStreamInfo', 'stripAdSegments'].map((n) => extractFunction(file, n)).join('\n')
            + '\nconst __o = {}; declareOptions(__o);\n'
            + keys.map((k) => 'let ' + k + ' = __o.' + k + ';').join('\n')
            + '\nreturn { stripAdSegments, createStreamInfo };';
        return Object.assign(new Function('logs', 'postMessage', body)(logs, () => {}), { logs });
    };
    const AD = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:00:00.000Z",DURATION=30.0';
    const seg = (title, name) => '#EXTINF:2.000,' + title + '\nhttps://x.invalid/' + name + '.ts';
    const withLive = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:100', AD, seg('live', 'live1'), seg('live', 'live2'), seg('DCM|1', 'ad1')].join('\n');
    const allAds = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:103', AD, seg('DCM|1', 'ad2'), seg('DCM|1', 'ad3')].join('\n');
    const run = (file, gapMs) => {
        const sc = scopeFor(file);
        const si = sc.createStreamInfo('somechannel', '#EXTM3U', '?sig=x');
        const realNow = Date.now;
        const T0 = realNow();
        try {
            Date.now = () => T0;
            sc.stripAdSegments(withLive, false, si);
            Date.now = () => T0 + gapMs;
            return { out: sc.stripAdSegments(allAds, false, si), logs: sc.logs, si };
        } finally { Date.now = realNow; }
    };
    for (const file of VAFT.concat(VSN)) {
        check(file + ': an all-ad poll seconds later replays the cached live segments', () => {
            const r = run(file, 10000);
            assert.ok(r.out.includes('https://x.invalid/live1.ts') && r.out.includes('https://x.invalid/live2.ts'), 'recovery not replayed');
        });
        check(file + ': an all-ad poll after 40s does not replay them, and says why', () => {
            const r = run(file, 40000);
            assert.ok(!r.out.includes('https://x.invalid/live1.ts'), 'a stale cache was replayed');
            assert.ok(r.logs.some((l) => /Recovery segments are 40s old/.test(l)), r.logs.join(' | '));
            assert.strictEqual(r.si.RecoverySegments.length, 0);
            assert.strictEqual(r.si.RecoveryStartSeq, undefined);
        });
    }
}

// Testing 715.0.80, release 68.5.123: a backup is served only if it continues main's segment numbering. A session opened
// during an ad gets its own pre-roll and is numbered from 0; mid-stream, a player handed it waits for numbers
// above the ones it has (2026-12-08: embed at 0-26 against main at 213, paused 42s until a reload). Main is
// then kept and its own ad blanked, with no snapshot or recovery replay, which would change the numbering.
// Testing 715.0.105 (log-only): when the numbering check would refuse a backup, the log says what renumbering it by
// Twitch's #EXT-X-TWITCH-LIVE-SEQUENCE would give (twizen-adblock renumbers its clean source that way).
function testingLiveSequenceRenumber() {
    console.log('--- testing: renumbering by Twitch\'s live sequence, log only ---');
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    const T0 = Date.parse('2026-11-26T21:16:20.000Z');
    const at = (k) => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(T0 + k * 2000).toISOString();
    // A page opened during a pre-roll: main numbered from 0 (here 28), live sequence 6845 on its first segment.
    const main = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:28', '#EXT-X-TWITCH-LIVE-SEQUENCE:6845',
        at(0), '#EXTINF:2.000,live', 'm1.ts', at(1), '#EXTINF:2.000,live', 'm2.ts', at(2), '#EXTINF:2.000,live', 'm3.ts'].join('\n');
    // A fresh clean session at the same moment, numbered like the stream in progress.
    const backup = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:6845', '#EXT-X-TWITCH-LIVE-SEQUENCE:6845',
        at(0), '#EXTINF:2.000,live', 'b1.ts', at(1), '#EXTINF:2.000,live', 'b2.ts', at(2), '#EXTINF:2.000,live', 'b3.ts'].join('\n');
    // A session still in its own pre-roll: no live segment yet.
    const preroll = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:0', at(0), '#EXTINF:2.000,Amazon|1', 'a1.ts', at(1), '#EXTINF:2.000,Amazon|1', 'a2.ts'].join('\n');
    // The same session once its ad is over: the live sequence comes back in the body after the ad block.
    const afterAd = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:0', at(-2), '#EXTINF:2.000,Amazon|1', 'a1.ts', at(-1), '#EXTINF:2.000,Amazon|1', 'a2.ts',
        '#EXT-X-DISCONTINUITY', '#EXT-X-TWITCH-LIVE-SEQUENCE:6846', at(1), '#EXTINF:2.000,live', 'c1.ts', at(2), '#EXTINF:2.000,live', 'c2.ts'].join('\n');
    const helpers = [];
    for (const file of TESTING) {
        check(file + ': renumbering maps a backup into main\'s numbering by the live sequence, or says nothing', () => {
            const src = extractFunction(file, 'describeLiveSequenceRenumber');
            helpers.push(src);
            const f = new Function(src + '\nreturn describeLiveSequenceRenumber;')();
            assert.strictEqual(f(main, backup), 'renumbered by Twitch\'s live sequence, its newest segment #6847 would be #30 against main\'s #30 (in line; by their timestamps the backup\'s newest segment is level with main\'s)');
            assert.strictEqual(f(main, afterAd), 'renumbered by Twitch\'s live sequence, its newest segment #3 would be #30 against main\'s #30 (in line; by their timestamps the backup\'s newest segment is level with main\'s)');
            assert.strictEqual(f(main, preroll), '', 'no live segment, so nothing to say');
            assert.strictEqual(f('#EXTM3U\n#EXTINF:2.000,live\nx.ts', backup), '', 'no MEDIA-SEQUENCE');
            assert.strictEqual(f(null, backup), '', 'never throws');
            // One segment behind and 2s earlier.
            const behind = backup.replace('#EXT-X-MEDIA-SEQUENCE:6845\n#EXT-X-TWITCH-LIVE-SEQUENCE:6845', '#EXT-X-MEDIA-SEQUENCE:6844\n#EXT-X-TWITCH-LIVE-SEQUENCE:6844')
                .split(at(0)).join('X0').split(at(1)).join(at(0)).split(at(2)).join(at(1)).split('X0').join(at(-1));
            assert.ok(f(main, behind).includes('would be #29 against main\'s #30 (1 behind; by their timestamps the backup\'s newest segment is 2.0s before main\'s)'), f(main, behind));
            // On real playlists: a playlist against itself is in line.
            const fs = require('fs'), path = require('path');
            const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'midroll-warn-2026-12-03.json'), 'utf8'));
            const polls = fx.mediaPolls.map((p) => typeof p === 'string' ? p : (p.raw || p.text || '')).filter((p) => p.includes('#EXT-X-TWITCH-LIVE-SEQUENCE'));
            assert.ok(polls.length > 10);
            for (const p of polls) { const r = f(p, p); assert.ok(r === '' || r.includes('(in line; by their timestamps the backup\'s newest segment is level with main\'s)'), r); }
        });
        check(file + ': the log runs once per type per break, only when the numbering check would refuse, and changes nothing', () => {
            const proc = extractFunction(file, 'processM3U8');
            const start = proc.indexOf('            // Testing (715.0.105, log-only)');
            const end = proc.indexOf('            if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled) {', start);
            assert.ok(start > 0 && end > start, 'log block not found just before the numbering check');
            const block = proc.slice(start, end);
            const f = new Function(extractFunction(file, 'describeLiveSequenceRenumber') + '\nreturn describeLiveSequenceRenumber;')();
            const run = (si, mainText, backupText, type) => {
                const logs = [];
                const out = new Function('streamInfo', 'textStr', 'backupM3u8', 'backupPlayerType', 'isEnhanced', 'IsAdStrippingEnabled', 'console', 'describeLiveSequenceRenumber',
                    block + '\nreturn backupM3u8;')(si, mainText, backupText, type, false, true, { log: (m) => logs.push(String(m)) }, f);
                assert.strictEqual(out, backupText, 'the backup changed');
                return logs;
            };
            const si = { IsShowingAd: true, BreakCommitNotes: new Set() };
            const l1 = run(si, main, backup, 'site');
            assert.strictEqual(l1.length, 1);
            assert.ok(l1[0].startsWith('[AD DEBUG] Numbering check: the site backup (#6845-6847, main #28-30) renumbered by Twitch\'s live sequence') && l1[0].endsWith(' — log only, served as before'), l1[0]);
            assert.strictEqual(run(si, main, backup, 'site').length, 0, 'once per type per break');
            assert.strictEqual(run(si, main, preroll.replace('MEDIA-SEQUENCE:0', 'MEDIA-SEQUENCE:7000'), 'embed').length, 1, 'a type that cannot be renumbered yet is reported');
            assert.strictEqual(run(si, main, preroll.replace('MEDIA-SEQUENCE:0', 'MEDIA-SEQUENCE:7000'), 'embed').length, 0, 'and only once');
            assert.strictEqual(run(si, main, afterAd.replace('MEDIA-SEQUENCE:0', 'MEDIA-SEQUENCE:7000'), 'embed').length, 1, 'then once more when it can be renumbered');
            assert.strictEqual(run({ IsShowingAd: true, BreakCommitNotes: new Set() }, main, main, 'site').length, 0, 'numbered in line: nothing');
            assert.strictEqual(run({ IsShowingAd: false, BreakCommitNotes: new Set() }, main, backup, 'site').length, 0, 'outside a break: nothing');
        });
    }
    check('testing: describeLiveSequenceRenumber is identical in both testing files', () => {
        assert.strictEqual(helpers.length, 2);
        assert.strictEqual(helpers[0], helpers[1]);
    });
}

function testingHoldMain() {
    console.log('--- hold main when the backup is numbered far behind it ---');
    const TESTING = VAFT;
    const shippedBlocks = [];
    const braceBlock = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    const media = (seq, ads, edgeMs) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + seq + '\n' + (ads ? '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n' : '')
        + (edgeMs ? '#EXT-X-PROGRAM-DATE-TIME:' + new Date(edgeMs).toISOString() + '\n' : '')
        + '#EXTINF:2.000,' + (ads ? 'DCM|1' : 'live') + '\nhttps://x/s' + seq + '.ts\n';
    const EDGE = Date.parse('2026-12-09T03:00:00.000Z');
    for (const file of TESTING) {
        const src = (() => { try { return extractFunction(file, 'processM3U8'); } catch (e) { return e; } })();
        const decide = (opts) => {
            if (src instanceof Error) { throw src; }
            const o = Object.assign({ main: 213, backup: 5, enhanced: false, stripping: true, showing: true, type: 'embed' }, opts);
            // The check and the line after it, both as shipped: that line is what clears the hold on any commit.
            const head = braceBlock(src, 'if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled) {');
            const after = src.slice(src.indexOf(head) + head.length).split('\n')[1];
            if (!shippedBlocks.some((b) => b[0] === file)) { shippedBlocks.push([file, head + '\n' + after]); }
            const block = head + '\n' + (after.includes('MainHeldForAdsAt') ? after : '');
            const logs = [];
            const si = Object.assign({ IsShowingAd: o.showing, BreakCommitNotes: new Set(), AllBackupsAdLadenAt: 777, MainHeldForAdsAt: 0, AdBreakStartedAt: Date.now() - 20000,
                ActiveBackupPlayerType: 'autoplay', LastServedBackupM3u8: '#EXTM3U old' }, o.si || {});
            // getPlaylistEdgeMs as shipped (68.5.127's edge rule calls it; it is worker-serialized already).
            const r = new Function('streamInfo', 'textStr', 'isEnhanced', 'IsAdStrippingEnabled', 'console', 'state',
                extractFunction(file, 'getPlaylistEdgeMs') + '\nlet backupM3u8 = state.b, backupPlayerType = state.t, backupCommitHasAds = true;\n' + block + '\nreturn { backupM3u8, backupPlayerType, backupCommitHasAds };')(
                si, media(o.main, true, o.mainEdge), o.enhanced, o.stripping, { log: (m) => logs.push(String(m)) },
                { b: o.backup === null ? null : media(o.backup, true, o.backupEdge), t: o.type });
            return Object.assign(r, { si, logs });
        };
        check(file + ': a backup numbered far behind main is not served; main is held and the hold ended', () => {
            const r = decide({});
            assert.strictEqual(r.backupM3u8, null);
            assert.strictEqual(r.backupPlayerType, null);
            assert.strictEqual(r.backupCommitHasAds, false);
            assert.ok(r.si.MainHeldForAdsAt > 0);
            assert.strictEqual(r.si.AllBackupsAdLadenAt, 0);
            assert.strictEqual(r.si.ActiveBackupPlayerType, null, 'the banner would still name the old backup');
            assert.strictEqual(r.si.LastServedBackupM3u8, null, 'the release log would describe a switch from it');
            assert.strictEqual(r.logs.length, 1);
            assert.ok(/Holding the main stream through the ad: the embed backup is a separate session numbered from segment 5, main is at 213/.test(r.logs[0]), r.logs[0]);
        });
        check(file + ': logged once per break', () => {
            const notes = new Set(['mainheld']);
            assert.strictEqual(decide({ si: { BreakCommitNotes: notes } }).logs.length, 0);
        });
        check(file + ': a backup sharing main\'s numbering, within 10 either way, is served and clears the hold', () => {
            for (const backup of [213, 205, 203, 223]) {
                const r = decide({ backup, si: { MainHeldForAdsAt: 123 } });
                assert.ok(r.backupM3u8, 'backup at ' + backup + ' not served');
                assert.strictEqual(r.si.MainHeldForAdsAt, 0, 'hold not cleared at ' + backup);
                assert.strictEqual(r.si.AllBackupsAdLadenAt, 777);
            }
            assert.ok(decide({ backup: 202 }).backupM3u8 === null, '11 behind should hold main');
        });
        check(file + ': a page-open pre-roll (main numbered from 0 too) is unaffected', () => assert.ok(decide({ main: 0, backup: 0 }).backupM3u8));
        // 68.5.130: numbered far ahead is held out too (a main session opened during a pre-roll, numbered from 0, against
        // signed-out backups numbered like a stream in progress).
        check(file + ': a backup numbered more than 10 ahead of main is not served', () => {
            const r = decide({ main: 126, backup: 3766 });
            assert.strictEqual(r.backupM3u8, null);
            assert.ok(r.si.MainHeldForAdsAt > 0);
            assert.ok(/the embed backup is numbered far ahead of main \(its newest segment #3767, main's #127\), and a player switched to it and back would wait for segments it already has \(20\.0s into the break\)$/.test(r.logs[0]), r.logs[0]);
            assert.strictEqual(decide({ main: 0, backup: 3640 }).backupM3u8, null, 'the page-open pre-roll from a live-numbered backup');
            assert.strictEqual(decide({ backup: 224 }).backupM3u8, null, '11 ahead');
        });
        check(file + ': ahead is measured on the newest segment: a normal backup in a long break is not refused', () => {
            // Main's MEDIA-SEQUENCE stands still through the ad while its window grows; the backup's moves on.
            if (src instanceof Error) { throw src; }
            const head = braceBlock(src, 'if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled) {');
            const many = (seq, n) => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + seq + '\n' + Array.from({ length: n }, (_, i) => '#EXTINF:2.000,live\nhttps://x/' + (seq + i) + '.ts\n').join('');
            const r = new Function('streamInfo', 'textStr', 'isEnhanced', 'IsAdStrippingEnabled', 'console', 'state',
                extractFunction(file, 'getPlaylistEdgeMs') + '\nlet backupM3u8 = state.b, backupPlayerType = state.t, backupCommitHasAds = true;\n' + head + '\nreturn backupM3u8;')(
                { IsShowingAd: true, BreakCommitNotes: new Set(), AllBackupsAdLadenAt: 0, MainHeldForAdsAt: 0 }, many(15303, 31), false, true, { log: () => {} }, { b: many(15320, 14), t: 'site' });
            assert.ok(r, 'main frozen at 15303 with 31 segments (newest #15333), backup at 15320-15333: served');
        });
        // 68.5.127: the same rule on Twitch's clock. A backup sharing main's numbering but dated more than 20s
        // behind it is not served either (a 63.6s forward jump at the release on 2026-12-09).
        check(file + ': a backup dated more than 20s behind main is not served, whatever its numbering', () => {
            const r = decide({ backup: 213, mainEdge: EDGE, backupEdge: EDGE - 60000 });
            assert.strictEqual(r.backupM3u8, null);
            assert.ok(r.si.MainHeldForAdsAt > 0);
            assert.strictEqual(r.si.AllBackupsAdLadenAt, 0);
            assert.ok(/the embed backup runs 60\.0s behind main \(newest segment dated that much earlier\), and the player would skip that much of the stream when main returns \(20\.0s into the break\)$/.test(r.logs[0]), r.logs[0]);
            assert.strictEqual(decide({ backup: 213, mainEdge: EDGE, backupEdge: EDGE - 20001 }).backupM3u8, null, 'just over 20s');
        });
        check(file + ': within 20s, ahead of main, or with no dates: served as before', () => {
            for (const [m, b] of [[EDGE, EDGE - 20000], [EDGE, EDGE - 6000], [EDGE, EDGE + 30000], [0, EDGE - 60000], [EDGE, 0], [0, 0]]) {
                assert.ok(decide({ backup: 213, mainEdge: m, backupEdge: b }).backupM3u8, 'main ' + m + ' backup ' + b);
            }
        });
        check(file + ': numbered far behind AND dated behind: the numbering line, once', () => {
            const r = decide({ mainEdge: EDGE, backupEdge: EDGE - 60000 });
            assert.strictEqual(r.logs.length, 1);
            assert.ok(/numbered from segment 5, main is at 213/.test(r.logs[0]), r.logs[0]);
        });
        check(file + ': HEVC/AV1, stripping off, or no ad break: unchanged', () => {
            assert.ok(decide({ enhanced: true }).backupM3u8);
            assert.ok(decide({ stripping: false }).backupM3u8);
            assert.ok(decide({ showing: false }).backupM3u8);
        });
        check(file + ': with main held, the last-resort branch still starts the hold but says nothing', () => {
            if (src instanceof Error) { throw src; }
            const block = braceBlock(src, 'if (!holdingLastResort) {');
            const runIt = (held) => {
                const logs = [];
                const si = { AllBackupsAdLadenAt: 0, MainHeldForAdsAt: held };
                new Function('streamInfo', 'holdingLastResort', 'console', 'playerType', block)(si, false, { log: (m) => logs.push(String(m)) }, 'embed');
                return { si, logs };
            };
            const held = runIt(Date.now());
            assert.deepStrictEqual(held.logs, []);
            assert.ok(held.si.AllBackupsAdLadenAt > 0, 'the hold must still start: the check before the commit reads the result');
            assert.strictEqual(runIt(0).logs.length, 1, 'the line is gone outside the main hold');
        });
        check(file + ': with no backup, nothing changes', () => {
            const r = decide({ backup: null, si: { MainHeldForAdsAt: 55 } });
            assert.strictEqual(r.si.MainHeldForAdsAt, 55);
        });
        // While main is held the search is skipped for the rest of the break (testing 715.0.84, release 68.5.143;
        // release re-searched every 20s before).
        check(file + ': while main is held the search is skipped for the rest of the break', () => {
            if (src instanceof Error) { throw src; }
            const at = src.indexOf('const holdingMain = ');
            const lines = src.slice(at, src.indexOf('if (holdingMain) { playerTypesToTry.length = 0; }', at) + 'if (holdingMain) { playerTypesToTry.length = 0; }'.length);
            const run = (heldAt) => { const list = ['site', 'embed', 'autoplay']; new Function('streamInfo', 'playerTypesToTry', lines)({ MainHeldForAdsAt: heldAt }, list); return list.length; };
            assert.strictEqual(run(Date.now() - 5000), 0);
            assert.strictEqual(run(Date.now() - 21000), 0);
            assert.strictEqual(run(Date.now() - 600000), 0);
            assert.strictEqual(run(0), 3);
            assert.ok(at > src.indexOf('if (holdingLastResort) {') && at < src.indexOf('for (let playerTypeIndex = 0; !backupM3u8'), 'not between the hold and the loop');
        });
        check(file + ': reloads stay off while main is held, and the "ads may leak" line is not printed for it', () => {
            if (src instanceof Error) { throw src; }
            assert.ok(src.includes('const allBackupsAdLaden = streamInfo.AllBackupsAdLadenAt > 0 || streamInfo.MainHeldForAdsAt > 0;'));
            assert.ok(src.includes('allBackupsAdLaden: streamInfo.AllBackupsAdLadenAt > 0 || streamInfo.MainHeldForAdsAt > 0'));
            assert.ok(src.includes("if (!(streamInfo.MainHeldForAdsAt > 0)) { console.log('[AD DEBUG] No ad-free backup stream found"));
            const commitAt = src.indexOf('            if (backupM3u8 && streamInfo.IsShowingAd) {');
            assert.ok(src.indexOf('if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced && IsAdStrippingEnabled) {') < commitAt, 'the check is not before the commit');
            assert.ok(src.indexOf('const heldRecheck = streamInfo.HeldSessionRecheck;') < src.indexOf('if (backupM3u8 && streamInfo.IsShowingAd && !isEnhanced'), 'the check runs before the recheck');
        });
        // The strip path while main is held: the shipped stripAdSegments in a real worker scope.
        const strip = (() => {
            try {
                const decl = extractFunction(file, 'declareOptions');
                const keys = Object.keys(new Function(decl + '\nconst o = {}; declareOptions(o); return o;')());
                const logs = [];
                const body = 'const console = { log: (m) => logs.push(String(m)) };\n'
                    + ['declareOptions', 'hasAdTags', 'createStreamInfo', 'stripAdSegments'].map((n) => extractFunction(file, n)).join('\n')
                    + '\nconst __o = {}; declareOptions(__o);\n' + keys.map((k) => 'let ' + k + ' = __o.' + k + ';').join('\n')
                    + '\nreturn { stripAdSegments, createStreamInfo };';
                return Object.assign(new Function('logs', 'postMessage', body)(logs, () => {}), { logs });
            } catch (e) { return e; }
        })();
        const AD = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2030-01-01T00:00:00.000Z",DURATION=30.0';
        const seg = (title, name) => '#EXTINF:2.000,' + title + '\nhttps://x.invalid/' + name + '.ts';
        const withLive = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:100', AD, seg('live', 'live1'), seg('live', 'live2'), seg('DCM|1', 'ad1')].join('\n');
        const allAds = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:103', AD, seg('DCM|1', 'ad2'), seg('DCM|1', 'ad3')].join('\n');
        const stripRun = (held, snapshot) => {
            if (strip instanceof Error) { throw strip; }
            const si = strip.createStreamInfo('somechannel', '#EXTM3U', '?sig=x');
            strip.stripAdSegments(withLive, false, si);
            si.MainHeldForAdsAt = held ? Date.now() : 0;
            if (snapshot) { si.LastCleanNativeM3U8 = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:90\n#EXTINF:2.000,live\nhttps://x.invalid/snap.ts'; si.LastCleanNativePlaylistAt = Date.now(); }
            return strip.stripAdSegments(allAds, false, si);
        };
        check(file + ': while main is held, an all-ad poll keeps its own numbering and replays nothing', () => {
            const out = stripRun(true);
            assert.ok(out.includes('#EXT-X-MEDIA-SEQUENCE:103'), 'numbering changed');
            assert.ok(!out.includes('live1.ts') && !out.includes('live2.ts'), 'recovery segments replayed');
            assert.ok(out.includes('ad2.ts') && out.includes('ad3.ts'), 'the blanked ad lines are gone');
            const snap = stripRun(true, true);
            assert.ok(!snap.includes('snap.ts') && snap.includes('#EXT-X-MEDIA-SEQUENCE:103'), 'the clean snapshot was served');
        });
        check(file + ': without the hold, the replay and the snapshot work as before', () => {
            assert.ok(stripRun(false).includes('live1.ts'), 'recovery not replayed');
            assert.ok(stripRun(false, true).includes('snap.ts'), 'snapshot not served');
        });
    }
    check('hold-main: the numbering check is identical in all four vaft files', () => {
        assert.strictEqual(shippedBlocks.length, 4);
        for (const [f, b] of shippedBlocks.slice(1)) { assert.strictEqual(b, shippedBlocks[0][1], f); }
    });
}

// The 5-minute stream cleanup. A paused player stops polling, so its LastSeenAt stops moving, and
// after 30 minutes the cleanup deleted the registration of the stream still on screen; on resume
// its playlists, ads included, went through unprocessed. The most recently seen stream is kept.
// (xBandaku/TwitchAdSolutions 5b3554f.) Runs the shipped pruneStreamInfos in every file with one.
function pruneKeepsNewest() {
    console.log('--- stream cleanup keeps the stream last watched ---');
    const FILES = [VAFT[0], VAFT[1]].concat(VSN);
    const MIN = 60000, NOW = 100 * 60 * MIN;
    const run = (file, streams) => {
        const prune = extractFunction(file, 'pruneStreamInfos');
        // video-swap-new keeps a stream's variant URLs in a Map, vaft in a plain object.
        const asMap = prune.includes('Urls.forEach');
        const StreamInfos = {}, StreamInfosByUrl = {};
        for (const [name, seenAgo] of streams) {
            const url = 'https://x.invalid/' + name + '.m3u8';
            const urls = asMap ? new Map([[url, {}]]) : { [url]: {} };
            StreamInfos[name] = { ChannelName: name, LastSeenAt: seenAgo === null ? 0 : NOW - seenAgo, Urls: urls };
            StreamInfosByUrl[url] = StreamInfos[name];
        }
        const realNow = Date.now;
        Date.now = () => NOW;
        try {
            new Function('StreamInfos', 'StreamInfosByUrl', 'StreamInfoMaxAgeMs', prune + '\npruneStreamInfos();')(
                StreamInfos, StreamInfosByUrl, 30 * MIN);
        } finally { Date.now = realNow; }
        return { kept: Object.keys(StreamInfos).sort(), urls: Object.keys(StreamInfosByUrl).sort() };
    };
    for (const file of FILES) {
        check(file + ': a stream paused 40 minutes keeps its registration', () => {
            const r = run(file, [['paused', 40 * MIN]]);
            assert.deepStrictEqual(r.kept, ['paused']);
            assert.deepStrictEqual(r.urls, ['https://x.invalid/paused.m3u8'], 'its playlist mapping was dropped');
        });
        check(file + ': older idle channels still expire, only the newest is kept', () => {
            const r = run(file, [['left', 50 * MIN], ['paused', 40 * MIN], ['fresh', 1 * MIN]]);
            assert.deepStrictEqual(r.kept, ['fresh'], 'kept ' + r.kept.join(','));
            assert.deepStrictEqual(r.urls, ['https://x.invalid/fresh.m3u8']);
            const r2 = run(file, [['left', 50 * MIN], ['paused', 40 * MIN]]);
            assert.deepStrictEqual(r2.kept, ['paused'], 'kept ' + r2.kept.join(','));
        });
        check(file + ': a stream with no last-seen time is still removed', () => {
            assert.deepStrictEqual(run(file, [['unseen', null], ['paused', 40 * MIN]]).kept, ['paused']);
        });
    }
}

// video-swap-new's backup token request. #210 (2026-05-14) dropped gqlRequest's playerType parameter
// as unused while the body still read it, so every backup token request threw a ReferenceError and
// video-swap-new found no backup for six months. The blob checks did not catch it: they cover calls
// between serialized functions and reads of top-level constants, not every free name. So these RUN
// the shipped functions. Found via xBandaku/TwitchAdSolutions b8c5023.
function vsnBackupToken() {
    console.log('--- video-swap-new: backup token requests and the cached backup ---');
    const token = (file) => {
        const posted = [];
        const fns = new Function('postMessage', 'setTimeout',
            'let gql_device_id = "", CLIENT_ID = "cid", AuthorizationHeader = "OAuth viewer", ClientIntegrityHeader;\n'
            + 'const pendingFetchRequests = new Map();\n'
            + extractFunction(file, 'getAccessToken') + '\n' + extractFunction(file, 'gqlRequest')
            + '\nreturn getAccessToken;')((m) => posted.push(m), () => 0);
        return { getAccessToken: fns, posted };
    };
    for (const file of VSN) {
        check(file + ': twitchAdSolutions_disableBackupSearch is off by default, exact-string opt-in, reported otherwise, and reaches the worker', () => {
            const src = read(file);
            assert.ok(src.includes('scope.DisableBackupSearch = false;'), 'default must be off');
            assert.ok(src.includes("if (lsDisableBackup === 'true') {"), 'must enable on the exact string only');
            assert.ok(src.includes('} else if (lsDisableBackup !== null) {'), 'an unexpected value must be reported');
            assert.ok(src.includes('DisableBackupSearch = ${DisableBackupSearch};'), 'not injected into the worker');
        });
        check(file + ': a backup token request runs, carrying the viewer headers', () => {
            const t = token(file);
            assert.ok(t.getAccessToken('somechannel', 'popout') instanceof Promise, 'getAccessToken threw instead of returning a request');
            const req = t.posted[0].value;
            assert.strictEqual(JSON.parse(req.options.body).variables.playerType, 'popout');
            assert.strictEqual(req.options.headers.Authorization, 'OAuth viewer');
        });
        check(file + ': an -ALT player type is requested anonymously, under its real name', () => {
            const t = token(file);
            t.getAccessToken('somechannel', 'embed-ALT');
            const req = t.posted[0].value;
            assert.strictEqual(JSON.parse(req.options.body).variables.playerType, 'embed');
            assert.ok(!('Authorization' in req.options.headers), 'anonymous request carried the viewer token');
        });
    }
}

// strip's main-thread fetch hook. Until strip 1.13 it treated any URL containing "gql" as
// Twitch's GQL endpoint, read init.body without checking init existed (ForceAccessTokenPlayerType
// defaults to 'site', so that read always ran and a bare fetch() threw out of the hook), parsed
// the body unguarded under DisableMatureConentPopup, and skipped URL and Request arguments. This
// drives the shipped hookFetch, with the shipped csaiAdRequestUrl, against a fake window.
function stripFetchHook() {
    console.log('--- strip: main-thread fetch hook matches GQL exactly ---');
    const FILE = 'strip/strip.user.js';
    const GQL = 'https://gql.twitch.tv/gql';
    const pat = (pt) => JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: pt } });
    const build = (opts = {}) => {
        const logs = [];
        const passed = [];
        const win = { fetch: function(...a) { passed.push(a); return 'real'; } };
        const fn = new Function('window', 'location', 'console', 'ForceAccessTokenPlayerType', 'DisableMatureConentPopup',
            'const loggedCsaiTypes = new Set();\n'
            + csaiHostDecls(FILE) + '\n' + extractFunction(FILE, 'csaiAdRequestUrl') + '\n'
            + 'const document = { location: ' + JSON.stringify(opts.page || { href: "https://www.twitch.tv/x", pathname: "/x", hostname: "www.twitch.tv", search: "" }) + ' };\n'
            + 'let DisableVodAdBlock = false, vodAdBlockCount = 0; const VodAdRequestHosts = [CsaiAdHost];\n'
            + extractFunction(FILE, 'shouldBlockVodAdRequest') + '\n'
            + extractFunction(FILE, 'hookFetch') + '\nhookFetch();\nreturn window.fetch;');
        const hook = fn(win, { href: 'https://www.twitch.tv/x' }, { log: (m) => logs.push(String(m)) },
                        opts.player === undefined ? 'site' : opts.player, !!opts.mature);
        return { hook, logs, passed };
    };
    check('strip: the shipped fetch hook fails a replay ad request, on a replay page only', () => {
        const vod = build({ page: { href: 'https://player.twitch.tv/?video=v1', pathname: '/', hostname: 'player.twitch.tv', search: '?video=v1' } });
        const r = vod.hook('https://edge.ads.twitch.tv/ads?bp=midroll');
        assert.ok(r instanceof Promise && vod.passed.length === 0, 'blocked before the network');
        r.catch(() => {});
        const live = build();
        assert.strictEqual(live.hook('https://edge.ads.twitch.tv/ads?bp=midroll'), 'real', 'a live page passes it on');
    });
    check('strip: rewrites playerType on the real GQL endpoint', () => {
        const t = build();
        const init = { body: pat('embed') };
        assert.strictEqual(t.hook(GQL, init), 'real');
        assert.strictEqual(JSON.parse(init.body).variables.playerType, 'site');
    });
    check('strip: rewrites on an uppercase-host GQL URL', () => {
        const t = build();
        const init = { body: pat('embed') };
        t.hook('https://GQL.TWITCH.TV/gql', init);
        assert.strictEqual(JSON.parse(init.body).variables.playerType, 'site');
    });
    for (const u of ['https://cdn.example.com/assets/gql-polyfill.js', 'https://example.com/gql',
                     'https://gql.twitch.tv.evil.example/gql', 'https://user:pass@gql.twitch.tv/gql',
                     'https://gql.twitch.tv/integrity']) {
        check('strip: leaves the body of ' + u + ' alone', () => {
            const t = build();
            const init = { body: pat('embed') };
            t.hook(u, init);
            assert.strictEqual(JSON.parse(init.body).variables.playerType, 'embed');
        });
    }
    check('strip: a GQL fetch with no init does not throw and still reaches the real fetch', () => {
        const t = build();
        assert.strictEqual(t.hook(GQL), 'real');
        assert.strictEqual(t.passed.length, 1);
    });
    check('strip: a non-JSON GQL body does not throw, with the mature-content option on', () => {
        const t = build({ mature: true });
        assert.strictEqual(t.hook(GQL, { body: 'PlaybackAccessToken not json' }), 'real');
        assert.strictEqual(t.hook(GQL, { body: new Uint8Array(1) }), 'real');
        assert.strictEqual(t.hook(GQL, {}), 'real');
    });
    check('strip: the mature-content rewrite still applies on the real endpoint', () => {
        const t = build({ mature: true });
        const body = [{ operationName: 'ContentClassificationContext' }, { operationName: 'Other' }];
        const init = { body: JSON.stringify(body) };
        t.hook(GQL, init);
        assert.deepStrictEqual(JSON.parse(init.body).map((e) => e.operationName), ['Other', 'Other']);
    });
    check('strip: a Request or URL argument reaches the CSAI log', () => {
        const t = build();
        t.hook(new Request('https://edge.ads.twitch.tv/ads?bp=midroll'));
        t.hook(new URL('https://edge.ads.twitch.tv/ads?bp=preroll'));
        assert.ok(t.logs.some((m) => m.includes('type: midroll')), 'Request not logged');
        assert.ok(t.logs.some((m) => m.includes('type: preroll')), 'URL not logged');
    });
    check('strip: a Request to the GQL endpoint does not throw', () => {
        const t = build();
        assert.strictEqual(t.hook(new Request(GQL, { method: 'POST', body: pat('embed') })), 'real');
    });
    // strip 1.15: the picture-by-picture mini player's stream carries its own ad pod and strip
    // never strips it (its master is skipped), so its token request is emptied, as vaft does.
    check('strip: a picture-by-picture token request is emptied, with or without a forced player type', () => {
        for (const player of ['site', '']) {
            const t = build({ player });
            const init = { body: pat('picture-by-picture') };
            assert.strictEqual(t.hook(GQL, init), 'real');
            assert.strictEqual(init.body, '', 'picture-by-picture token left intact (player ' + JSON.stringify(player) + ')');
        }
        // The main player's request is untouched apart from the existing playerType rewrite.
        const main = { body: pat('site') };
        build({ player: '' }).hook(GQL, main);
        assert.strictEqual(JSON.parse(main.body).variables.playerType, 'site');
        // Off the real endpoint nothing is emptied.
        const off = { body: pat('picture-by-picture') };
        build().hook('https://example.com/gql', off);
        assert.strictEqual(JSON.parse(off.body).variables.playerType, 'picture-by-picture');
    });
    check('strip: no URL substring test decides what is Twitch GQL', () => {
        assert.ok(!/\.includes\('gql'\)/.test(read(FILE)));
    });
}

// twitch-brave-fix 1.3.3: which requests the Brave helper intercepts is decided by exact host +
// path, and the userscript's GM retry names the request's own Host. Until then 'gql.twitch.tv/gql'
// anywhere in the URL matched (a query string, a look-alike host), and every retry sent
// Host: gql.twitch.tv, including passport.twitch.tv/integrity retries.
function braveFixMatching() {
    console.log('--- twitch-brave-fix: exact endpoint match and per-request Host ---');
    const FILES = ['vaft/twitch-brave-fix.user.js', 'vaft/twitch-brave-fix-ublock-origin.js'];
    const yes = ['https://gql.twitch.tv/gql', 'https://GQL.TWITCH.TV/gql', 'https://gql.twitch.tv/integrity',
                 'https://passport.twitch.tv/integrity', 'https://gql.twitch.tv/gql?x=1'];
    const no = ['https://example.com/?r=gql.twitch.tv/gql', 'https://gql.twitch.tv.example.com/gql',
                'https://user:pass@gql.twitch.tv/gql', 'http://gql.twitch.tv/gql', 'https://gql.twitch.tv/gqlx',
                'https://passport.twitch.tv/login', 'https://www.twitch.tv/gql', '', null, 42];
    for (const file of FILES) {
        const isInterceptable = () => load([read(file).split('\n').filter((l) => /const InterceptableHint =/.test(l)).join('\n'),
                                            extractFunction(file, 'isInterceptable')], ['isInterceptable'],
                                           'const location = { href: "https://www.twitch.tv/x" };').isInterceptable;
        check(file + ': intercepts exactly the three Twitch endpoints', () => {
            const f = isInterceptable();
            for (const u of yes) { assert.strictEqual(f(u), true, u); }
            for (const u of no) { assert.strictEqual(f(u), false, String(u)); }
        });
        check(file + ': a URL object is normalised before the match', () => {
            assert.ok(read(file).includes("input instanceof URL ? input.href"), 'URL input not normalised');
        });
    }
}

// Held-session recheck (testing 715.0.66, release 68.5.116; TTV-AB 32.0.0): while the all-ad-laden hold
// plays, the break's other ad-laden sessions are rechecked on the playlist URL they already have. Since
// 68.5.118 a session counts as over by the search's own rule (no marker, or Twitch's live marker with 2 live
// segments behind the held block), freshness is the playlist's leading edge (MEDIA-SEQUENCE is frozen while
// the block is held), and it is served only when main's own ad ends at least 6s later. Serving one ends the
// hold. processM3U8 has no harness, so the blocks are sliced out of each file and run on the shipped helpers.
async function heldSessionRecheck() {
    console.log('--- held-session recheck: ad-laden sessions rechecked during the hold ---');
    const codeOnly = (t) => t.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    const shipped = [];
    const braceBlock = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    const T0 = Date.parse('2026-12-08T00:00:00.000Z');
    const iso = (ms) => new Date(ms).toISOString();
    // A media playlist in Twitch's shape: segment n starts at T0 + 2s*n. `ad` is [firstSeg, segCount] of a
    // stitched ad (DATERANGE with its pod), `marker` adds the live marker at the ad's end, `live` is how many
    // live segments follow, and `seq` is MEDIA-SEQUENCE (frozen while the block is held).
    const pl = ({ seq = 0, ad = null, marker = false, live = 3, from = 0 }) => {
        const out = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:' + seq];
        let n = from;
        if (ad) {
            const start = T0 + ad[0] * 2000, end = start + ad[1] * 2000;
            out.push('#EXT-X-DATERANGE:ID="stitched-ad-' + ad[0] + '",CLASS="twitch-stitched-ad",START-DATE="' + iso(start) + '",DURATION=' + (ad[1] * 2).toFixed(3)
                + ',X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-POD-FILLED-DURATION="' + ad[1] * 2 + '"');
            if (marker) { out.push('#EXT-X-DATERANGE:ID="source-' + ad[0] + '",CLASS="twitch-stream-source",START-DATE="' + iso(end) + '",STREAM-SOURCE="live"'); }
            n = ad[0];
            for (let i = 0; i < ad[1]; i++, n++) { out.push('#EXT-X-PROGRAM-DATE-TIME:' + iso(T0 + n * 2000), '#EXTINF:2.000,DCM|1', 'https://x/ad' + n + '.ts'); }
        }
        for (let i = 0; i < live; i++, n++) { out.push('#EXT-X-PROGRAM-DATE-TIME:' + iso(T0 + n * 2000), '#EXTINF:2.000,live', 'https://x/s' + n + '.ts'); }
        return out.join('\n') + '\n';
    };
    const AD = (live, marker = true) => pl({ ad: [0, 5], marker, live });// a 10s ad from T0, then `live` live segments
    for (const file of VAFT) {
        let block = null, record = null, helpers = null;
        try {
            const src = extractFunction(file, 'processM3U8');
            const from = src.indexOf('            const heldRecheck = streamInfo.HeldSessionRecheck;');
            const to = src.indexOf('            if (!backupM3u8 && fallbackM3u8) {', from);
            if (from === -1 || to === -1) { throw new Error('recheck block not found'); }
            // The served line and selectedType follow the numbering check (68.5.134): `refuse` stands in for it.
            block = src.slice(from, to) + '\nif (state.refuse) { backupM3u8 = null; backupPlayerType = null; }\n'
                + src.slice(src.indexOf('            if (heldServedType && backupM3u8 && backupPlayerType === heldServedType) {'), src.indexOf('            if (heldServedType && backupM3u8 && backupPlayerType === heldServedType && !heldRecheck.selectedAt) {'))
                + braceBlock(src, 'if (heldServedType && backupM3u8 && backupPlayerType === heldServedType && !heldRecheck.selectedAt) {');
            record = braceBlock(src, "if (backupHasAds && !isEnhanced && realPlayerType !== 'autoplay') {");
            helpers = new Function(['getDeclaredAdWindow', 'getLiveMarkerAdOver', 'getPlaylistEdgeMs'].map((n) => extractFunction(file, n)).join('\n')
                + '\nreturn { getDeclaredAdWindow, getLiveMarkerAdOver, getPlaylistEdgeMs };')();
            shipped.push([file, codeOnly(block), record]);
        } catch (e) {
            check(file + ': held-session recheck blocks found', () => { throw e; });
            continue;
        }
        // One held poll. `answers` maps a session URL to the playlist (or HTTP status) it returns.
        const run = async (si, answers, opts) => {
            const o = Object.assign({ holding: true, isEnhanced: false, backupM3u8: AD(0, false), hasAds: true, early: true }, opts || {});
            const fetched = [], logged = [];
            const fn = new Function('streamInfo', 'holdingLastResort', 'isEnhanced', 'realFetch', 'state', 'console',
                'fetchWithTimeout', 'absolutizePlaylistUris', 'hasAdTags', 'describeVariant', 'getLiveMarkerAdOver', 'getPlaylistEdgeMs',
                'EarlyAdRelease', 'IsAdStrippingEnabled',
                'return (async () => { let backupM3u8 = state.backupM3u8, backupCommitHasAds = state.hasAds, backupPlayerType = state.type,'
                + ' backupCommitReason = "", backupCommitFresh = true; const backupVariantByType = {};\n'
                + block + '\nreturn { backupM3u8, backupPlayerType, backupCommitReason, backupCommitHasAds, backupCommitFresh, backupVariantByType }; })();');
            const result = await fn(si, o.holding, o.isEnhanced, null,
                { backupM3u8: o.backupM3u8, hasAds: o.hasAds, type: si.LastCommittedBackupPlayerType, refuse: !!o.refuse },
                { log: (m) => logged.push(m) },
                async (_f, url) => { fetched.push(url); const a = answers[url]; return typeof a === 'number' ? { status: a } : { status: 200, text: async () => a }; },
                (t) => t, (t) => t.includes('twitch-stitched-ad'), () => 'variant', helpers.getLiveMarkerAdOver, helpers.getPlaylistEdgeMs, o.early, true);
            return { result, fetched, logged };
        };
        // Runs a scenario's polls; an error becomes the result so the check that reads it fails, not the suite.
        const scenario = async (f) => { try { return await f(); } catch (e) { return e; } };
        const ok = (r) => { if (r instanceof Error) { throw r; } return r; };
        const base = (types, extra) => {
            const sessions = new Map();
            for (const t of types) { sessions.set(t, { encodingsM3u8: '#EXTM3U master', url: 'https://v/' + t, adEnd: 0, cleanEdge: 0, lookedAt: 0 }); }
            return Object.assign({ LastCommittedBackupPlayerType: 'embed', BackupEncodingsM3U8Cache: {}, AdBreakStartedAt: Date.now() - 10000, AllBackupsAdLadenAt: 12345,
                AdPodEndAt: T0 + 60000, AdDeclaredEndAt: T0 + 60000,// main's ad ends 50s after the backups' 10s one
                HeldSessionRecheck: { sessions, checks: 0, adFree: 0, firstAdFreeAt: 0, selectedType: '', selectedAt: 0, skipLogged: false } }, extra || {});
        };
        const served = await scenario(async () => {
            const si = base(['embed', 'site', 'popout']);
            const r1 = await run(si, { 'https://v/site': AD(2), 'https://v/popout': AD(0, false) });
            const holdAfterOneLook = si.AllBackupsAdLadenAt;
            const r2 = await run(si, { 'https://v/site': AD(3), 'https://v/popout': AD(1, false) });
            return { si, r1, r2, holdAfterOneLook };
        });
        check(file + ': the committed backup is not rechecked; the others are, with no token fetch', () => {
            assert.deepStrictEqual(ok(served).r1.fetched.sort(), ['https://v/popout', 'https://v/site']);
        });
        check(file + ': one look at an ad that is over is not enough to serve it', () => {
            const { r1, holdAfterOneLook } = ok(served);
            assert.strictEqual(r1.result.backupPlayerType, 'embed');
            assert.strictEqual(r1.result.backupCommitHasAds, true);
            assert.strictEqual(holdAfterOneLook, 12345);
        });
        check(file + ': a second look with the live marker in and the edge moved serves it, ends the hold, no token', () => {
            const { si, r2 } = ok(served);
            assert.strictEqual(r2.result.backupPlayerType, 'site');
            assert.strictEqual(r2.result.backupM3u8, AD(3));
            assert.strictEqual(r2.result.backupCommitReason, 'clean');
            assert.strictEqual(r2.result.backupCommitHasAds, false);
            assert.strictEqual(r2.result.backupCommitFresh, false);
            assert.strictEqual(si.BackupEncodingsM3U8Cache.site, '#EXTM3U master', 'cache not set for the polls that follow');
            assert.strictEqual(si.AllBackupsAdLadenAt, 0, 'the hold did not end');
            assert.ok(!si.HeldSessionRecheck.sessions.has('site'));
            assert.strictEqual(si.HeldSessionRecheck.selectedType, 'site');
            assert.strictEqual(si.HeldSessionRecheck.checks, 4);
            assert.strictEqual(si.HeldSessionRecheck.adFree, 2);
            assert.strictEqual(r2.logged.filter((m) => m.includes('Held session (site) ad over on two rechecks')).length, 1);
        });
        const notOver = await scenario(async () => {
            const res = {};
            for (const [label, text] of [['no live marker', AD(4, false)], ['one live segment behind', AD(1)]]) {
                const si = base(['embed', 'site']);
                await run(si, { 'https://v/site': text });
                await run(si, { 'https://v/site': text.replace('s5.ts', 's5b.ts') });
                res[label] = si.HeldSessionRecheck;
            }
            const off = base(['embed', 'site']);
            await run(off, { 'https://v/site': AD(2) }, { early: false });
            const roff = await run(off, { 'https://v/site': AD(3) }, { early: false });
            res.off = roff.result.backupPlayerType;
            return res;
        });
        check(file + ': markers without the live marker, or with one live segment behind, are not over', () => {
            const r = ok(notOver);
            assert.strictEqual(r['no live marker'].adFree, 0);
            assert.strictEqual(r['one live segment behind'].adFree, 0);
        });
        check(file + ': with EarlyAdRelease off, a held block still counts as an ad', () => assert.strictEqual(ok(notOver).off, 'embed'));
        const edges = await scenario(async () => {
            const stale = base(['embed', 'site']);
            await run(stale, { 'https://v/site': AD(2) });
            const rs = await run(stale, { 'https://v/site': AD(2) });
            const again = base(['embed', 'site']);
            await run(again, { 'https://v/site': AD(2) });
            await run(again, { 'https://v/site': pl({ ad: [0, 6], live: 0 }) });
            const ra = await run(again, { 'https://v/site': AD(3) });
            const clean = base(['embed', 'site']);
            await run(clean, { 'https://v/site': pl({ from: 20, live: 3 }) });
            const rc = await run(clean, { 'https://v/site': pl({ from: 21, live: 3 }) });
            return { rs, ra, rc };
        });
        check(file + ': the same edge twice (a stale answer) does not serve the session', () => assert.strictEqual(ok(edges).rs.result.backupPlayerType, 'embed'));
        check(file + ': an ad between two looks restarts the count', () => assert.strictEqual(ok(edges).ra.result.backupPlayerType, 'embed'));
        check(file + ': a playlist with no ad marker left is served after two moving looks', () => assert.strictEqual(ok(edges).rc.result.backupPlayerType, 'site'));
        const gate = await scenario(async () => {
            const close = base(['embed', 'site', 'popout'], { AdPodEndAt: T0 + 13000, AdDeclaredEndAt: T0 + 13000 });// main ends 3s after the backups
            await run(close, { 'https://v/site': AD(2), 'https://v/popout': AD(2) });
            const rclose = await run(close, { 'https://v/site': AD(3), 'https://v/popout': AD(3) });
            const unknown = base(['embed', 'site'], { AdPodEndAt: 0, AdDeclaredEndAt: 0 });
            await run(unknown, { 'https://v/site': AD(2) });
            const runknown = await run(unknown, { 'https://v/site': AD(3) });
            return { rclose, close, runknown };
        });
        check(file + ': no switch when main\'s ad ends under 6s after the backup\'s, logged once', () => {
            const { rclose, close } = ok(gate);
            assert.strictEqual(rclose.result.backupPlayerType, 'embed');
            assert.strictEqual(close.AllBackupsAdLadenAt, 12345, 'the hold ended without a switch');
            assert.strictEqual(rclose.logged.filter((m) => /ad over, but the main stream's ad ends only 3\.0s later/.test(m)).length, 1, rclose.logged.join(' | '));
        });
        check(file + ': with main\'s ad end unknown, the session is served', () => assert.strictEqual(ok(gate).runknown.result.backupPlayerType, 'site'));
        const misc = await scenario(async () => {
            const gone = base(['embed', 'site']);
            await run(gone, { 'https://v/site': 403 });
            const many = await run(base(['embed', 'site', 'popout', 'mobile_web', 'channel_home_live', 'dashboard']), {});
            const rot = base(['embed', 'site', 'popout', 'mobile_web', 'channel_home_live', 'dashboard']);
            const answers = { 'https://v/site': AD(0, false), 'https://v/popout': AD(0, false), 'https://v/mobile_web': AD(0, false),
                'https://v/channel_home_live': AD(2), 'https://v/dashboard': AD(0, false) };
            const p1 = await run(rot, answers);
            for (const s of rot.HeldSessionRecheck.sessions.values()) { if (s.lookedAt) { s.lookedAt -= 5000; } }
            const p2 = await run(rot, answers);
            const none = [];
            for (const opts of [{ holding: false }, { isEnhanced: true }, { hasAds: false, backupM3u8: pl({ live: 3 }) }]) {
                none.push((await run(base(['embed', 'site']), { 'https://v/site': AD(2) }, opts)).fetched.length);
            }
            return { gone, many, p1, p2, none };
        });
        const mainHeld = await scenario(async () => {
            // Main held (no hold of its own, nothing committed this poll): every session is rechecked, the last committed one too.
            const si = base(['embed', 'site'], { AllBackupsAdLadenAt: 0, MainHeldForAdsAt: Date.now() - 5000 });
            const opts = { holding: false, backupM3u8: null, hasAds: false };
            const r1 = await run(si, { 'https://v/embed': AD(0, false), 'https://v/site': AD(2) }, opts);
            const r2 = await run(si, { 'https://v/embed': AD(0, false), 'https://v/site': AD(3) }, opts);
            const off = await run(base(['embed', 'site'], { AllBackupsAdLadenAt: 0 }), { 'https://v/site': AD(2) }, opts);
            const refused = base(['embed', 'site'], { AllBackupsAdLadenAt: 0, MainHeldForAdsAt: Date.now() - 5000 });
            refused.BackupEncodingsM3U8Cache.site = '#EXTM3U an earlier site session';
            await run(refused, { 'https://v/site': AD(2) }, opts);
            const rr = await run(refused, { 'https://v/site': AD(3) }, Object.assign({ refuse: true }, opts));
            return { si, r1, r2, off, refused, rr };
        });
        check(file + ': with main held, held sessions are rechecked (the last committed type too) and one whose ad is over is served', () => {
            const { si, r1, r2, off } = ok(mainHeld);
            assert.deepStrictEqual(r1.fetched.sort(), ['https://v/embed', 'https://v/site']);
            assert.strictEqual(r2.result.backupPlayerType, 'site');
            assert.strictEqual(si.HeldSessionRecheck.selectedType, 'site');
            assert.strictEqual(r2.logged.filter((m) => m.includes('Held session (site) ad over on two rechecks')).length, 1);
            assert.strictEqual(off.fetched.length, 0, 'rechecked with neither hold set (should not be)');
        });
        check(file + ': a rechecked session the numbering check refuses is not logged as served', () => {
            const { refused, rr } = ok(mainHeld);
            assert.strictEqual(rr.result.backupPlayerType, null);
            assert.strictEqual(refused.HeldSessionRecheck.selectedType, '');
            assert.ok(!rr.logged.some((m) => m.includes('serving it')), rr.logged.join(' | '));
            assert.ok(!refused.HeldSessionRecheck.sessions.has('site'), 'dropped, as on any selection');
            // Cached, its ad now over, it would be the next search's first clean answer, refused again, ending that search.
            assert.strictEqual(refused.BackupEncodingsM3U8Cache.site, null, 'left in the backup cache');
        });
        check(file + ': a session whose fetch fails (an expired token) is dropped', () => assert.ok(!ok(misc).gone.HeldSessionRecheck.sessions.has('site')));
        check(file + ': at most 4 sessions are fetched on a poll', () => assert.strictEqual(ok(misc).many.fetched.length, 4));
        check(file + ': every held session is looked at within two polls, a confirming one first', () => {
            const { p1, p2 } = ok(misc);
            assert.strictEqual(new Set([...p1.fetched, ...p2.fetched]).size, 5);
            assert.ok(!p1.fetched.includes('https://v/dashboard') && p2.fetched.includes('https://v/dashboard'), p2.fetched.join(' '));
            assert.ok(p1.fetched.includes('https://v/channel_home_live') && p2.fetched.includes('https://v/channel_home_live'), p2.fetched.join(' '));
        });
        check(file + ': nothing is rechecked outside the hold, on HEVC/AV1, or when the held backup is clean', () => assert.deepStrictEqual(ok(misc).none, [0, 0, 0]));
        // The recording side, on the shipped getDeclaredAdWindow.
        const recordOn = (si, playerType, opts) => {
            const o = Object.assign({ real: playerType, ads: true, enhanced: false, text: AD(0, false) }, opts || {});
            new Function('streamInfo', 'playerType', 'realPlayerType', 'backupHasAds', 'isEnhanced', 'encodingsM3u8', 'streamM3u8Url', 'm3u8Text', 'getDeclaredAdWindow',
                record)(si, playerType, o.real, o.ads, o.enhanced, 'M', o.url || 'https://v/' + playerType, o.text, helpers.getDeclaredAdWindow);
        };
        check(file + ': a fresh session replaces the watched one only if its ad ends sooner', () => {
            const si = { HeldSessionRecheck: null };
            recordOn(si, 'site', { url: 'https://v/first', text: pl({ ad: [0, 5], live: 0 }) });
            recordOn(si, 'site', { url: 'https://v/later', text: pl({ ad: [2, 5], live: 0 }) });
            assert.strictEqual(si.HeldSessionRecheck.sessions.get('site').url, 'https://v/first', 'a later-ending session replaced it');
            recordOn(si, 'site', { url: 'https://v/sooner', text: pl({ ad: [0, 3], live: 0 }) });
            assert.strictEqual(si.HeldSessionRecheck.sessions.get('site').url, 'https://v/sooner');
            assert.strictEqual(si.HeldSessionRecheck.sessions.get('site').adEnd, T0 + 6000);
            si.HeldSessionRecheck.sessions.get('site').adEnd = 0;
            recordOn(si, 'site', { url: 'https://v/known', text: pl({ ad: [4, 5], live: 0 }) });
            assert.strictEqual(si.HeldSessionRecheck.sessions.get('site').url, 'https://v/known', 'an unknown end is replaced');
        });
        check(file + ': autoplay, a clean session and an HEVC/AV1 stream are not recorded', () => {
            const si = { HeldSessionRecheck: null };
            recordOn(si, 'autoplay');
            recordOn(si, 'site', { ads: false });
            recordOn(si, 'popout', { enhanced: true });
            assert.strictEqual(si.HeldSessionRecheck, null);
        });
        // The search's own ad test, sliced from the shipped line.
        check(file + ': the search counts a backup whose ad is over as clean, and only with EarlyAdRelease', () => {
            const src = extractFunction(file, 'processM3U8');
            const at = src.indexOf('const backupHasAds = ');
            const expr = src.slice(at + 'const backupHasAds = '.length, src.indexOf(';', at));
            const has = (text, early) => new Function('m3u8Text', 'hasAdTags', 'getLiveMarkerAdOver', 'EarlyAdRelease', 'IsAdStrippingEnabled', 'return ' + expr + ';')(
                text, (t) => t.includes('twitch-stitched-ad'), helpers.getLiveMarkerAdOver, early, true);
            assert.strictEqual(has(AD(2), true), false);
            assert.strictEqual(has(AD(2), false), true);
            assert.strictEqual(has(AD(1), true), true, 'one live segment behind');
            assert.strictEqual(has(AD(4, false), true), true, 'no live marker');
            assert.strictEqual(has(pl({ live: 3 }), true), false);
        });
        check(file + ': pinning and ending the hold read the commit\'s verdict, not the raw playlist', () => {
            const src = extractFunction(file, 'processM3U8');
            assert.ok(src.includes('if ((!holdingLastResort || heldSessionDue) && streamInfo.AllBackupsAdLadenAt > 0 && !backupCommitHasAds) {'));
            assert.ok(src.includes('if (!backupCommitHasAds) {\n                            streamInfo.PinnedBackupPlayerType = backupPlayerType;'));
        });
        check(file + ': a session the recheck served stays first in the next search, whatever else reorders', () => {
            const src = extractFunction(file, 'processM3U8');
            const blk = braceBlock(src, 'if (streamInfo.HeldSessionRecheck && streamInfo.HeldSessionRecheck.selectedType');
            const order = (selectedType, committed) => {
                const list = ['site', 'site-IOS', 'channel_home_live', 'embed', 'autoplay'];
                new Function('streamInfo', 'playerTypesToTry', blk)({ LastCommittedBackupPlayerType: committed,
                    HeldSessionRecheck: selectedType === undefined ? null : { selectedType } }, list);
                return list.join(',');
            };
            assert.strictEqual(order('channel_home_live', 'channel_home_live'), 'channel_home_live,site,site-IOS,embed,autoplay');
            assert.strictEqual(order('channel_home_live', 'embed'), 'site,site-IOS,channel_home_live,embed,autoplay', 'moved after another commit');
            assert.strictEqual(order('', 'embed'), 'site,site-IOS,channel_home_live,embed,autoplay');
            assert.strictEqual(order(undefined, 'embed'), 'site,site-IOS,channel_home_live,embed,autoplay');
            const at = src.indexOf('if (streamInfo.HeldSessionRecheck && streamInfo.HeldSessionRecheck.selectedType');
            assert.ok(at > src.indexOf('if (isDoingMinimalRequests && streamInfo.LastCommittedBackupPlayerType') && at < src.indexOf('if (holdingLastResort) {'),
                'not after every other reorder');
        });
    }
    check('held-session recheck: the recheck and recording code is identical in all four vaft files', () => {
        assert.strictEqual(shipped.length, 4);
        for (const [file, b, r] of shipped.slice(1)) {
            assert.strictEqual(b, shipped[0][1], file + ' recheck block differs from ' + shipped[0][0]);
            assert.strictEqual(r, shipped[0][2], file + ' recording block differs from ' + shipped[0][0]);
        }
    });
}


// The also-has-ads line names the backup's own declared ad and whether it ends before or after the
// main stream's (68.5.117 / 715.0.77): a backup only shortens the wait if its ad ends sooner.
function backupAdLengthNote() {
    console.log('--- backup ad length on the also-has-ads line ---');
    const START = '            // Its own ad\'s declared length and end against the main stream\'s';
    const END = "                                            console.log('[AD DEBUG] Backup stream (' + playerType + ') also has ads'";
    const dr = (start, dur, pos, filled) => '#EXT-X-DATERANGE:ID="stitched-ad-' + start + '",CLASS="twitch-stitched-ad",START-DATE="' + start + '",DURATION=' + dur
        + (pos !== undefined ? ',X-TV-TWITCH-AD-POD-POSITION="' + pos + '",X-TV-TWITCH-AD-POD-FILLED-DURATION="' + filled + '"' : '') + '\n';
    const notes = [];
    for (const file of VAFT) {
        let note;
        try {
            const src = extractFunction(file, 'processM3U8');
            const a = src.indexOf(START.trim());
            const b = src.indexOf(END.trim(), a);
            if (a === -1 || b === -1) { throw new Error('note block not found'); }
            const block = src.slice(a, b);
            const gdaw = new Function(extractFunction(file, 'getDeclaredAdWindow') + '\nreturn getDeclaredAdWindow;')();
            note = (m3u8Text, si) => new Function('getDeclaredAdWindow', 'm3u8Text', 'streamInfo', block + '\nreturn backupAdNote;')(gdaw, m3u8Text, si);
            notes.push([file, block]);
        } catch (e) {
            check(file + ': backup ad-length note found', () => { throw e; });
            continue;
        }
        const T0 = '2026-12-08T00:00:00.000Z';
        const t0 = Date.parse(T0);
        const main = { AdPodEndAt: t0 + 15000, AdDeclaredEndAt: t0 + 15241 };
        check(file + ': a backup ad starting later than main\'s says how much later it ends', () => {
            assert.strictEqual(note(dr('2026-12-08T00:00:04.000Z', 15.241, 0, 15), main), ' (15s pod, ends 4.0s after the main stream\'s ad)');
        });
        check(file + ': a shorter backup ad says it ends first', () => {
            const longMain = { AdPodEndAt: t0 + 30000, AdDeclaredEndAt: t0 + 15241 };
            assert.strictEqual(note(dr('2026-12-08T00:00:02.000Z', 15.241, 0, 15), longMain), ' (15s pod, ends 12.8s before the main stream\'s ad)');
        });
        check(file + ': a partly marked backup pod is measured to the pod\'s end, not the marked ad\'s', () => {
            // A 2-ad 30s pod with only its first 15s ad disclosed ends 30s after its start.
            assert.strictEqual(note(dr(T0, 15.241, 0, 30), main), ' (30s pod, ends 14.8s after the main stream\'s ad)');
        });
        check(file + ': within half a second it ends with main\'s; no pod figure falls back to the marked seconds', () => {
            assert.strictEqual(note(dr(T0, 15.241), main), ' (15.2s declared, ends with the main stream\'s ad)');
        });
        check(file + ': no main end known, or no declared ad, still prints', () => {
            assert.strictEqual(note(dr(T0, 15.241, 0, 15), {}), ' (15s pod)');
            assert.strictEqual(note('#EXTM3U\n', main), ' (no ad length declared)');
        });
    }
    check('backup ad-length note: identical in all four vaft files', () => {
        assert.strictEqual(notes.length, 4);
        for (const [file, b] of notes.slice(1)) { assert.strictEqual(b, notes[0][1], file); }
    });
}

// The userscript's GM retry headers, awaited inside asyncChecks.
async function braveFixRetryHeaders() {
    const UFILE = 'vaft/twitch-brave-fix.user.js';
    const retryHeaders = async (url) => {
        let sent;
        const gmRetry = load([extractFunction(UFILE, 'gmRetry')], ['gmRetry'],
            'const getSpoofedSecChUa = async () => "x";\n'
            + 'const SPOOF = { mobile: "?0", platform: "\\"Windows\\"", firefoxUA: "ua" };\n'
            + 'const gmXhr = (o) => { globalThis.__sent = o.headers; o.onload({ status: 200 }); };').gmRetry;
        await gmRetry(url, 'POST', '{}', {});
        sent = globalThis.__sent; delete globalThis.__sent;
        return sent;
    };
    {
        const gql = await retryHeaders('https://gql.twitch.tv/gql');
        const pass = await retryHeaders('https://passport.twitch.tv/integrity');
        check(UFILE + ': a GM retry names the request\'s own Host', () => {
            assert.strictEqual(gql.Host, 'gql.twitch.tv');
            assert.strictEqual(pass.Host, 'passport.twitch.tv');
        });
        check(UFILE + ': the spoofed Origin has no trailing slash', () => {
            assert.strictEqual(gql.Origin, 'https://www.twitch.tv');
        });
    }
}

// The two brave-fix variants share window.twitchBraveFixVersion so that running both leaves one
// instance; that only holds while their numbers match. Bumping one alone let the other start too.
check('twitch-brave-fix: both variants carry the same internal version', () => {
    const v = (f) => (read(f).match(/const ourVersion = (\d+);/) || [])[1];
    const u = v('vaft/twitch-brave-fix.user.js');
    assert.ok(u, 'userscript version found');
    assert.strictEqual(v('vaft/twitch-brave-fix-ublock-origin.js'), u);
});

// The userscript's retry-failure fallback (ported from rrro0orrr 6264e0f): the original response
// comes back as itself, url intact and body unread, rather than a rebuilt copy without them.
async function braveFixRetryFailure() {
    const UFILE = 'vaft/twitch-brave-fix.user.js';
    const { maybeRetryOnErrors } = load([extractFunction(UFILE, 'maybeRetryOnErrors')], ['maybeRetryOnErrors'],
        QUIET + '\nconst gmRetry = async () => { throw new Error("transport failure"); };'
              + '\nconst gmRespToFetchResp = () => { throw new Error("not reached"); };');
    const body = '{"errors":[{"message":"failed integrity check"}]}';
    const original = new Response(body, { status: 200 });
    Object.defineProperty(original, 'url', { value: 'https://gql.twitch.tv/gql' });
    const got = await maybeRetryOnErrors('https://gql.twitch.tv/gql', 'POST', {}, original, async () => '{}');
    const text = await got.text();
    check(UFILE + ': a failed GM retry returns the original response itself', () => {
        assert.strictEqual(got, original);
        assert.strictEqual(got.url, 'https://gql.twitch.tv/gql');
    });
    check(UFILE + ': ...with its body still readable', () => assert.strictEqual(text, body));
}

function csaiHostMatching() {
    console.log('--- CSAI ad host is matched exactly, not by substring ---');
    const ALL = VAFT.concat(['video-swap-new/video-swap-new.user.js',
                             'video-swap-new/video-swap-new-ublock-origin.js',
                             'strip/strip.user.js']);

    check('the host declarations a prelude needs are all present', () => {
        for (const file of ALL) {
            const n = csaiHostDecls(file).split('\n').filter((l) => l.trim()).length;
            assert.strictEqual(n, 2,
                file + ' has ' + n + ' CsaiAdHost* declarations, expected the pattern and its '
                     + 'pre-filter hint. Every prelude in this suite is seeded from them, so a '
                     + 'missing one surfaces as "not defined" across dozens of unrelated tests.');
        }
    });

    check('no script matches the CSAI host by substring any more', () => {
        for (const file of ALL) {
            assert.ok(!read(file).includes("includes('edge.ads.twitch.tv')"),
                file + " still tests the ad host with includes(). A URL containing the host is "
                     + 'not a request TO it -- use csaiAdRequestUrl().');
        }
    });

    for (const file of ALL) {
        // The host pattern comes from the FILE, never a copy. Seeding it inline made every
        // assertion below pass against a regex nobody ships: unanchoring the real one changed
        // nothing here, which is exactly the drift this suite exists to prevent.
        const scope = load([extractFunction(file, 'csaiAdRequestUrl')], ['csaiAdRequestUrl'],
            QUIET + '\n' + csaiHostDecls(file)
                  + '\nconst document = { location: { href: "https://www.twitch.tv/somechannel" } };');
        const hit = (u) => scope.csaiAdRequestUrl(u) !== '';

        check(file + ': counts a real ad request and nothing that merely mentions the host', () => {
            const real = 'https://edge.ads.twitch.tv/v1/ads?bp=midroll&x=1';
            assert.strictEqual(scope.csaiAdRequestUrl(real), real, 'a real request is not matched');
            // The defect this replaces, in both directions it can be written.
            assert.ok(!hit('https://example.com/track?r=edge.ads.twitch.tv'),
                'a query parameter naming the host is counted as an ad request');
            assert.ok(!hit('https://edge.ads.twitch.tv.evil.example/x'),
                'a host with the ad host as a PREFIX is counted -- the regex is unanchored');
            assert.ok(!hit('https://notedge.ads.twitch.tv/x'),
                'a host ending in the ad host without a dot boundary is counted');
            // A real subdomain still counts: the regex is a host family, matching the array
            // shouldBlockVodAdRequest uses, not the fork's exact-equality version.
            assert.ok(hit('https://a.edge.ads.twitch.tv/x'), 'a subdomain of the ad host is missed');
            // The hint is a cheap pre-filter, so it must never reject something the parse would
            // have accepted. Upper case is the case that catches a case-sensitive hint: the
            // hostname lowercases to a match, but the raw URL contains no lowercase spelling.
            assert.ok(hit('https://EDGE.ADS.TWITCH.TV/v1/ads'),
                'an upper-case host is missed -- the pre-filter hint is not case-insensitive, so '
              + 'it now rejects URLs the authoritative regex would accept');
        });

        check(file + ': normalises the shapes a caller can actually pass', () => {
            assert.ok(hit(new URL('https://edge.ads.twitch.tv/v1/ads')), 'a URL object is missed');
            // A real Request, not a {url} stand-in: the helper uses `instanceof Request`, the
            // same idiom the fetch hook's own normalisation uses, so duck-typing would pass here
            // and still miss in the browser. This is the undercount the typeof gate caused.
            assert.ok(hit(new Request('https://edge.ads.twitch.tv/v1/ads')), 'a Request is missed');
            for (const bad of ['', null, undefined, 42, {}, '::::', '/relative/path']) {
                assert.strictEqual(scope.csaiAdRequestUrl(bad), '',
                    'expected no match for ' + JSON.stringify(bad)
                  + (bad === '/relative/path' ? ' (resolves against the Twitch page, not the ad host)' : ''));
            }
        });

        check(file + ': the type test reads the normalised URL, not the raw argument', () => {
            // Passing a Request used to leave csaiType computed from `url.includes`, which throws
            // on a non-string. The branch must consume what the helper returned.
            const src = read(file);
            assert.ok(/const csaiUrl = csaiAdRequestUrl\(/.test(src), 'no csaiUrl binding');
            // vaft classifies through csaiAdType(csaiUrl) since v68.5.63; the others inline it.
            assert.ok(/csaiType = csaiUrl\.includes\('bp=midroll'\)/.test(src)
                   || /csaiType = csaiAdType\(csaiUrl\)/.test(src),
                'csaiType is still derived from the raw argument, which can be a Request');
        });
    }
}

function fastAutoplayLogAccuracy() {
    console.log('--- fast-autoplay reorder log names the right break ---');
    for (const file of VAFT) {
        check(file + ': the reorder log distinguishes this break from a prior one', () => {
            const src = read(file);
            assert.ok(src.includes("'Source-tier already exhausted this break'"),
                'no same-break wording: the line claims a prior break unconditionally');
            assert.ok(src.includes("'prior break exhausted Source-tier'"),
                'the prior-break wording is gone, so a genuine next-break reorder now misreports');
            // The discriminator has to be state cleared at break teardown, or it cannot tell the
            // two cases apart. LoggedBackupAdsByType is; LastBreakUsedEscapeHatch is not.
            assert.ok(/exhaustedThisBreak = \(streamInfo\.LoggedBackupAdsByType\?\.size \|\| 0\) >= 4/.test(src),
                'the branch is no longer keyed on LoggedBackupAdsByType.size >= 4. That set is '
              + 'cleared in the break teardown, which is what makes it able to say whether the '
              + 'Source tier was exhausted THIS break; LastBreakUsedEscapeHatch survives the '
              + 'teardown and cannot.');
            assert.ok(!/Fast-autoplay first-try — prior break exhausted Source-tier; probing/.test(src),
                'the old unconditional message is still present somewhere');
        });
    }

    check('the discriminator is cleared at break teardown, or it would latch', () => {
        // Counted in LINES, not character offsets: an offset window has to be guessed at and
        // silently widens as the file grows, which is how a proximity check stops checking.
        const lines = read(VAFT[0]).split('\n');
        const lineOf = (needle) => lines.findIndex((l) => l.includes(needle)) + 1;
        const clear = lineOf('if (streamInfo.LoggedBackupAdsByType) streamInfo.LoggedBackupAdsByType.clear();');
        const reset = lineOf('streamInfo.LoggedFastAutoplayThisBreak = false;');
        assert.ok(clear > 0, 'LoggedBackupAdsByType is no longer cleared at all, so the '
                           + 'this-break discriminator would latch after the first exhaustion');
        assert.ok(reset > 0, 'the once-per-break log flag is no longer reset');
        assert.ok(Math.abs(reset - clear) <= 40,
            'the LoggedBackupAdsByType clear (line ' + clear + ') and the once-per-break log reset '
          + '(line ' + reset + ') are no longer in the same teardown block, so the two can '
          + 'disagree about when a break ended and the log can name the wrong one again');
    });
}

function breakAnatomy() {
    console.log('--- SSAI break anatomy: how ad and live segments move ---');
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, 'fixtures');

    // Segment census for one playlist: live vs ad by the ,live EXTINF title the strip path uses.
    // segSec is reported only when every segment in the window shares one duration -- the
    // ceil(DURATION / segment) model below divides by it, so a mixed window has to be visible
    // rather than silently taking whichever segment happened to come last.
    function census(text) {
        let live = 0, ad = 0;
        const durations = new Set();
        for (const line of text.split('\n')) {
            if (!line.startsWith('#EXTINF:')) { continue; }
            if (line.includes(',live')) { live++; } else { ad++; }
            durations.add(line.match(/#EXTINF:([0-9.]+)/)[1]);
        }
        return { live, ad, segSec: durations.size === 1 ? parseFloat([...durations][0]) : 0 };
    }
    function declaredDuration(text) {
        const m = text.match(/CLASS="twitch-stitched-ad"[^\n]*?,DURATION=([0-9.]+)/);
        return m ? parseFloat(m[1]) : 0;
    }

    // Read and measure inside check(), so a renamed fixture fails one test instead of throwing
    // out of the suite and taking the summary with it.
    function anatomy(name) {
        const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        const rows = fx.mediaPolls.map(census);
        const dur = fx.mediaPolls.map(declaredDuration).find((d) => d > 0) || 0;
        const segSec = rows[0].segSec;
        return { fx, rows, dur, segSec,
                 peakAd: Math.max(...rows.map((r) => r.ad)),
                 expected: segSec > 0 ? Math.ceil(dur / segSec) : 0 };
    }

    // Both fixtures that span a whole ad carry a 15.241s one, which is 8 segments at 2.0s.
    for (const name of ['midroll-fulltail-2026-12-02.json', 'midroll-longmarker-2026-12-01.json']) {
        check(name + ': ad segments peak at ceil(DURATION / segment)', () => {
            const { dur, segSec, peakAd, expected } = anatomy(name);
            assert.ok(dur > 0, 'no declared DURATION in this fixture');
            assert.ok(segSec > 0,
                'the first poll has no single segment duration, so ceil(DURATION / segment) has '
              + 'nothing to divide by -- a mixed-duration window would break this model');
            assert.strictEqual(peakAd, expected,
                'a ' + dur + 's ad at ' + segSec + 's segments should reach ' + expected
              + ' ad segments; this fixture peaks at ' + peakAd + '. Fewer means the capture ended '
              + 'mid-ad; more means Twitch changed how it stitches.');
        });

        check(name + ': the ad lands incrementally, not all at once', () => {
            const { rows, peakAd } = anatomy(name);
            const firstAdPoll = rows.find((r) => r.ad > 0);
            assert.ok(firstAdPoll.ad < peakAd,
                'the first ad-laden poll already carried the whole ad (' + firstAdPoll.ad + ' of '
              + peakAd + '), so segments are front-loaded rather than fed one per poll');
        });

        check(name + ': live segments drain but never run out on a short ad', () => {
            const { rows, dur } = anatomy(name);
            const cleanRows = rows.filter((r) => r.ad === 0);
            assert.ok(cleanRows.length > 0, 'no clean poll to take a steady state from');
            const steady = Math.max(...cleanRows.map((r) => r.live));
            assert.ok(steady >= 12, 'steady-state window looks wrong: ' + steady + ' live segments');
            const floor = Math.min(...rows.filter((r) => r.ad > 0).map((r) => r.live));
            assert.ok(floor > 0,
                'live hit 0 on a ' + dur + 's ad. The drain is ~1 segment per poll from ' + steady
              + ', so only an ad long enough to displace the whole window should empty it -- if a '
              + 'short ad now does, the all-stripped path engages far more often than assumed.');
            assert.ok(floor < steady,
                'live never drained (floor ' + floor + ' vs steady ' + steady + ')');
        });
    }

    // The marker leads the first ad segment by a poll, which is the lead time BackupSwapFirst
    // gets. Only a capture with no sequence gap at break onset can show it: midroll-fulltail
    // jumps MEDIA-SEQUENCE by 3 into its first ad-laden poll, so two polls are missing there and
    // its first tagged poll already carries 4 ad segments. Require at least one fixture to
    // demonstrate the lead, rather than asserting it of every one and reading a gap as a change
    // in Twitch's behaviour.
    check('the stitched-ad marker arrives before any ad segment', () => {
        const fs2 = require('fs');
        const names = fs2.readdirSync(dir).filter((f) => f.endsWith('.json'));
        const seq = (t) => { const m = t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/); return m ? +m[1] : null; };
        let demonstrated = [], gapped = [];
        for (const name of names) {
            const polls = JSON.parse(fs2.readFileSync(path.join(dir, name), 'utf8')).mediaPolls;
            const first = polls.findIndex((t) => t.includes('twitch-stitched-ad'));
            if (first < 1) { continue; }       // no clean lead-in, so nothing to compare against
            const step = seq(polls[first]) - seq(polls[first - 1]);
            if (step !== 1) { gapped.push(name + ' (+' + step + ')'); continue; }
            (census(polls[first]).ad === 0 ? demonstrated : gapped).push(name);
        }
        assert.ok(demonstrated.length >= 1,
            'no fixture shows the marker landing a poll before the first ad segment. Either every '
          + 'contiguous capture lost that poll, or Twitch now stitches ad media in the same poll '
          + 'it marks -- which would remove the swap lead time, so read it before relaxing this. '
          + 'Contiguous-at-onset fixtures that failed to show it: ' + JSON.stringify(gapped));
    });

    // The truncation, stated as an assertion so a further complete long-ad capture breaks it loudly.
    // midroll-complete30 and midroll-rotation each span a whole 30.2s ad (2026-12-02, 2026-12-03),
    // and the WHOLE_POD fixtures span every ad of their pod; they are named
    // here so that a SECOND complete capture, or this one being trimmed, both surface.
    const COMPLETE_LONG_AD = ['midroll-complete30-2026-12-02.json', 'midroll-rotation-2026-12-03.json', ...WHOLE_POD];
    check('every 30.2s fixture not named in COMPLETE_LONG_AD is truncated mid-ad', () => {
        const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
        let checked = 0, complete = 0;
        for (const name of names) {
            const fx = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            // Every stitched ad in the window counts, each rounded up to whole segments -- a
            // whole-pod capture holds all of its ads at once (16 + 4 for 30.241s + 6.241s).
            // Per line and per attribute, never by attribute order (CLAUDE.md: it is not stable).
            const durs = new Map();
            const session = mainSessionPolls(fx.mediaPolls);
            for (const t of session) {
                for (const line of t.split('\n')) {
                    if (!line.includes('CLASS="twitch-stitched-ad"')) { continue; }
                    const id = (line.match(/[:,]ID="([^"]+)"/) || [])[1];
                    const d = Number((line.match(/[:,]DURATION=([0-9.]+)/) || [])[1]);
                    if (id && d > 0) { durs.set(id, d); }
                }
            }
            // The LONGEST ad decides, not the first: midroll-warn's pod opens with a 20.235s ad.
            const dur = Math.max(0, ...durs.values());
            if (dur < 25) { continue; }
            const rows = session.map(census);
            const peakAd = Math.max(...rows.map((r) => r.ad));
            const expected = [...durs.values()].reduce((n, d) => n + Math.ceil(d / rows[0].segSec), 0);
            checked++;
            if (COMPLETE_LONG_AD.includes(name)) {
                complete++;
                assert.strictEqual(peakAd, expected, name + ' should span its whole ' + dur + 's ad');
                continue;
            }
            assert.ok(peakAd < expected,
                name + ' now spans its whole ' + dur + 's ad (' + peakAd + ' of ' + expected
              + ' segments). A second complete capture -- add it to COMPLETE_LONG_AD.');
        }
        assert.strictEqual(complete, COMPLETE_LONG_AD.length, 'a named complete fixture is missing');
        assert.ok(checked >= 6, 'expected the long-ad fixtures, checked ' + checked);
    });
}

// The second WHOLE multi-ad pod and the first from a logged-out session (warn, 2026-12-03): a
// 20.235s ad then a 30.241s ad, from an anonymous headless scan. Not a user capture, but committed
// only after the shipped redaction all the same.
function realWarn() {
    console.log('--- real captured whole 2-ad pod, logged out (warn, 2026-12-03) ---');
    let memo = null;
    const setup = () => {
        if (memo) { return memo; }
        const polls = require('./fixtures/midroll-warn-2026-12-03.json').mediaPolls;
        const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')], ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
        const seq = (t) => +(t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1];
        const adSegs = (t) => t.split('\n').filter((l) => l.startsWith('#EXTINF') && !l.includes(',live')).length;
        const ads = new Map();
        for (const t of polls) {
            for (const line of t.split('\n')) {
                if (!line.includes('CLASS="twitch-stitched-ad"')) { continue; }
                const attr = (k) => (line.match(new RegExp('[:,]' + k + '="?([^",]+)')) || [])[1];
                ads.set(attr('START-DATE'), { pos: +attr('X-TV-TWITCH-AD-POD-POSITION'), dur: +attr('DURATION'),
                    filled: +attr('X-TV-TWITCH-AD-POD-FILLED-DURATION'), media: +attr('X-TV-TWITCH-AD-AF-ICR-MEDIA-DURATION') });
            }
        }
        memo = { polls, win, seq, adSegs, byPos: [...ads.entries()].sort((a, b) => a[1].pos - b[1].pos) };
        return memo;
    };
    check('warn: FILLED-DURATION is the sum of whole-second media durations at both positions', () => {
        const { byPos } = setup();
        assert.deepStrictEqual(byPos.map((r) => r[1].media), [20, 30]);
        assert.ok(byPos.every((r) => r[1].filled === 50));
        // ...and the ads chain exactly, the second starting where the first ends.
        assert.strictEqual(Date.parse(byPos[1][0]) - Date.parse(byPos[0][0]), Math.round(byPos[0][1].dur * 1000));
    });
    check('warn: the live marker lands on the last ad\'s declared end', () => {
        const { polls, win } = setup();
        const d = win(polls.find((t) => win(t).liveResumeMs > 0));
        assert.strictEqual(d.liveResumeMs, d.endMs);
        assert.strictEqual(d.ads, 2);
    });
    check('warn: a twitch-maf-ad WITH SDA attributes shares every marked poll with the stitched ad', () => {
        const { polls } = setup();
        const marked = polls.filter((t) => t.includes('twitch-stitched-ad'));
        assert.ok(marked.length > 0 && marked.every((t) => t.includes('CLASS="twitch-maf-ad"')));
        assert.ok(marked.every((t) => /X-TTV-MAF-AD-SDA-SEQUENCE-LENGTH="/.test(t)));
    });
    // Six whole captures, one rule nothing reads yet: the release step is the held ad segments
    // plus one. Asserted so a seventh capture that breaks it surfaces.
    check('whole captures: the held block is released in one step of (ad segments + 1)', () => {
        const { seq, adSegs } = setup();
        for (const name of ['midroll-complete30-2026-12-02.json', 'midroll-rotation-2026-12-03.json', ...WHOLE_POD]) {
            const p = mainSessionPolls(require('./fixtures/' + name).mediaPolls);
            const last = p.map((t) => t.includes('twitch-stitched-ad')).lastIndexOf(true);
            const peak = Math.max(...p.map(adSegs));
            // A poll missed across the release (midroll-pageopen: TOTAL-SECS advances 4s, not 2s)
            // ages one more segment out; every other whole capture steps exactly 2s.
            const total = (t) => Number((t.match(/#EXT-X-TWITCH-TOTAL-SECS:([\d.]+)/) || [])[1]);
            const missed = Math.round((total(p[last + 1]) - total(p[last])) / 2) - 1;
            assert.ok(missed >= 0 && missed <= (SEARCH_DELAYED[name] ? 1 : 0), name + ': ' + missed + ' poll(s) missed across the release');
            assert.strictEqual(seq(p[last + 1]) - seq(p[last]), peak + 1 + missed, name);
        }
    });
}

// Every shipped script must run on iOS/iPadOS 13.4 (Safari 13.1), the floor set by String.replaceAll, `?.` and `??`.
// The acorn --ecma2022 parse in CI accepts newer syntax than that, so a regex lookbehind or an `.at()` would break
// older iPhones with every check green. A Safari userscript extension is the only way these run on iOS (uBlock Origin
// does not exist there). Raw-source scan, comments included: if a comment trips it, reword the comment.
function iosCompat() {
    console.log('--- iOS 13.4 (Safari 13.1) compatibility ---');
    const SHIPPED = [...VAFT, 'video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js',
        'video-swap-new/video-swap-new-ublock-origin-testing.js', 'strip/strip.user.js',
        'vaft/twitch-brave-fix.user.js', 'vaft/twitch-brave-fix-ublock-origin.js'];
    // [what, pattern, the iOS version that first supports it]
    const NEWER = [
        ['regex lookbehind', /\(\?<[=!]/, '16.4'],
        ['Array/String .at()', /\.at\(/, '15.4'],
        ['findLast / findLastIndex', /\.findLast(Index)?\(/, '15.4'],
        ['Object.hasOwn', /\bObject\.hasOwn\(/, '15.4'],
        ['structuredClone', /\bstructuredClone\(/, '15.4'],
        ['logical assignment (??=, ||=, &&=)', /(\?\?|\|\||&&)=/, '14'],
        ['class static block', /\bstatic\s*\{/, '16.4'],
        ['private class member', /\.#[A-Za-z_$]/, '15'],
        ['toSorted / toReversed / toSpliced', /\.to(Sorted|Reversed|Spliced)\(/, '16'],
        ['Object/Map.groupBy', /\b(Object|Map)\.groupBy\(/, '17.4'],
        ['Promise.withResolvers', /\bPromise\.withResolvers\(/, '17.4'],
        ['Array.fromAsync', /\bArray\.fromAsync\(/, '16.4'],
        ['AbortSignal.timeout / .any', /\bAbortSignal\.(timeout|any)\(/, '16'],
        ['WeakRef / FinalizationRegistry', /\b(WeakRef|FinalizationRegistry)\b/, '14.5'],
        ['Intl.Segmenter', /\bIntl\.Segmenter\b/, '14.5'],
        ['requestIdleCallback', /\brequestIdleCallback\(/, 'not in iOS Safari'],
    ];
    for (const file of SHIPPED) {
        check(file + ': uses nothing newer than iOS 13.4', () => {
            const lines = read(file).split('\n');
            const hits = [];
            lines.forEach((line, i) => {
                for (const [what, re, ios] of NEWER) {
                    if (re.test(line)) { hits.push(file + ':' + (i + 1) + ' ' + what + ' (iOS ' + ios + '): ' + line.trim().slice(0, 100)); }
                }
            });
            assert.deepStrictEqual(hits, []);
        });
    }
    check('iOS check: the patterns catch what they name', () => {
        const samples = ['/(?<=x)/', 'a.at(-1)', 'a.findLast(f)', 'Object.hasOwn(o, k)', 'structuredClone(o)', 'x ??= 1', 'x ||= 1', 'x &&= 1',
            'static {', 'this.#p', 'a.toSorted()', 'Object.groupBy(a, f)', 'Promise.withResolvers()', 'Array.fromAsync(it)', 'AbortSignal.timeout(5)',
            'new WeakRef(o)', 'new Intl.Segmenter()', 'requestIdleCallback(f)'];
        const missed = samples.filter((t) => !NEWER.some(([, re]) => re.test(t)));
        assert.deepStrictEqual(missed, []);
        const fine = ["s.replaceAll('a', 'b')", 'a?.b ?? c', "'#EXT-X-DATERANGE'", 'format(x)', 'x === y || z', 'a && b'];
        assert.deepStrictEqual(fine.filter((t) => NEWER.some(([, re]) => re.test(t))), [], 'iOS 13.4 features are not flagged');
    });
}

// "Player not found for 10s+" fired on pages with no player (directory, Following), blaming an API rename that never
// happened and using up the once-per-page warning (#266's log). Run the shipped getPlayerAndState on a fake page whose
// React tree has no player, with and without a player container.
function playerWarningGate() {
    console.log('--- player-not-found warnings only on pages with a player ---');
    for (const file of VAFT) {
        check(file + ': no warning without a player container; both warnings after 10s with one', () => {
            let now = 1000000, container = false;
            const logs = [];
            const fiber = { stateNode: {}, child: null, sibling: null };
            const root = { _reactRootContainer: { _internalRoot: { current: fiber } } };
            const doc = { querySelector: (sel) => (sel === '#root' ? root : sel === '.video-player' ? (container ? {} : null) : null) };
            const get = new Function('document', 'Date', 'console', 'watchPlayerErrors', 'let cachedRootNode = null;\n' + extractFunction(file, 'getPlayerAndState') + '\nreturn getPlayerAndState;')(
                doc, { now: () => now }, { log: (m) => logs.push(m) }, () => {});
            for (let i = 0; i < 15; i++) { get(); now += 2000; }// 30s on a directory page
            assert.deepStrictEqual(logs, [], 'nothing on a page without a player');
            container = true;
            get(); now += 9000; get();
            assert.deepStrictEqual(logs, [], 'the 10s starts when the container appears');
            now += 2000; get();
            assert.deepStrictEqual(logs.map((l) => l.split(' — ')[0]), ['[AD DEBUG] Player not found for 10s+', '[AD DEBUG] Player state not found for 10s+']);
        });
    }
}

// #342: a reload overwrote the saved video-quality with the rendition playing, so a viewer on Auto came back pinned to
// whatever Auto had picked. The write now happens only when the saved preference is a fixed quality (TTV-AB keeps Auto
// the same way). Run each file's shipped block: the testing files keep their snapshot in lsSnapshot, the rest in
// currentQualityLS, and a wrong name would be swallowed by the block's own catch, so only behaviour can catch it.
function keepAutoQuality() {
    console.log('--- reload keeps Auto quality (#342) ---');
    const FILES = [...VAFT, 'video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js',
        'video-swap-new/video-swap-new-ublock-origin-testing.js', 'strip/strip.user.js'];
    for (const file of FILES) {
        check(file + ': a reload keeps Auto and a missing preference, and still pins a fixed quality', () => {
            const src = read(file);
            const guard = src.indexOf('quality?.group && isFixedQualityPreference(');
            assert.ok(guard > 0, 'guard missing');
            const start = Math.max(src.lastIndexOf("const lsKeyQuality = 'video-quality';", guard), src.lastIndexOf('const PRESERVED_LS_KEYS = [', guard));
            const end = src.indexOf('} catch {}', guard) + '} catch {}'.length;
            assert.ok(start > 0 && guard - start < 2000, 'block not found');
            const block = src.slice(start, end);
            const helper = new Function(extractFunction(file, 'isFixedQualityPreference') + '\nreturn isFixedQualityPreference;')();
            const run = (saved) => {
                const store = new Map([['video-quality', saved]]);
                const ls = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
                const player = { core: { state: { quality: { group: '480p30' }, muted: false, volume: 0.5 } } };
                new Function('localStorage', 'player', 'localStorageHookFailed', 'isFixedQualityPreference', block)(ls, player, true, helper);
                return store.get('video-quality');
            };
            assert.strictEqual(run('{"default":"auto"}'), '{"default":"auto"}', 'Auto stays Auto');
            assert.strictEqual(run('{"default":"AUTO"}'), '{"default":"AUTO"}');
            assert.strictEqual(run(null), null, 'nothing saved: nothing written');
            assert.strictEqual(run('{"default":"chunked"}'), '{"default":"480p30"}', 'a fixed quality is still carried across the reload');
            assert.strictEqual(run('not json'), 'not json');
            assert.strictEqual(extractFunction(file, 'isFixedQualityPreference'), extractFunction(VAFT[0], 'isFixedQualityPreference'), 'identical in every file');
        });
    }
    check('isFixedQualityPreference: fixed names only', () => {
        const f = new Function(extractFunction(VAFT[0], 'isFixedQualityPreference') + '\nreturn isFixedQualityPreference;')();
        assert.deepStrictEqual(['{"default":"1080p60"}', '{"default":"chunked"}', '"720p60"', '{"default":"auto"}', '{"default":" Auto "}', '{"default":""}', '{}', 'null', '', null, undefined, 42, '{bad'].map(f),
            [true, true, true, false, false, false, false, false, false, false, false, false, false]);
    });
}

// Four log-only additions (68.5.102 / 715.0.60): each later pod ad as it is disclosed, the browser at start-up,
// how long the page was hidden during a break, and (testing) when SameCodecBackup gave up on HEVC.
function breakContextLogs() {
    console.log('--- break context logs: pod progress, browser, hidden time, same-codec timing ---');
    const braceFrom = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    for (const file of VAFT) {
        check(file + ': each later pod ad is logged once as it is disclosed, with its time into the break', () => {
            const fn = extractFunction(file, 'processM3U8');
            const block = braceFrom(fn, '                if (streamInfo.AdDeclaredStarts) {');
            const logs = [];
            let now = 100000;
            const si = { AdDeclaredStarts: new Set(), PodLength: 6, AdBreakStartedAt: 100000 };
            let textStr = '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="6"';
            const run = (starts) => new Function('streamInfo', 'declaredNow', 'console', 'Date', 'textStr', block)(si, { starts }, { log: (m) => logs.push(m) }, { now: () => now }, textStr);
            run(['a']);// the first ad: the detection line names it
            now += 2000; run(['a']);// same ad again: nothing
            now += 28000; run(['a', 'b']);
            now += 2000; run(['b', 'c', 'd']);// two at once
            assert.deepStrictEqual(logs, ['[AD DEBUG] Pod ad 2 of 6 marked 30.0s into the break', '[AD DEBUG] Pod ads 3-4 of 6 marked 32.0s into the break']);
            assert.strictEqual(si.AdDeclaredStarts.size, 4, 'the union is unchanged');
            logs.length = 0;
            for (let i = 0; i < 20; i++) { run(['x' + i]); }
            assert.strictEqual(logs.length, 8, 'capped at 12 ads');// sizes 5..12
        });
        // 68.5.144 / 715.0.104: 2026-12-18 (peterbot) logged "pod: 1", then "Pod ad 5 of 1": the count was the first
        // POD-LENGTH at detection and never moved. It now follows the largest POD-LENGTH seen and the ads marked.
        check(file + ': the pod count follows the largest POD-LENGTH seen and the ads marked, and says when Twitch declared fewer', () => {
            const fn = extractFunction(file, 'processM3U8');
            const block = braceFrom(fn, '                if (streamInfo.AdDeclaredStarts) {');
            const logs = [];
            const si = { AdDeclaredStarts: new Set(), PodLength: 1, AdBreakStartedAt: 0 };
            const mk = (n) => '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="' + n + '"';
            const run = (starts, text) => new Function('streamInfo', 'declaredNow', 'console', 'Date', 'textStr', block)(si, { starts }, { log: (m) => logs.push(m) }, { now: () => 0 }, text);
            run(['a', 'b'], mk(1) + '\n' + mk(1));
            assert.strictEqual(si.PodLength, 2, 'raised to the ads marked');
            assert.deepStrictEqual(logs, ['[AD DEBUG] Pod ads 1-2 (the pod declared 1) marked']);
            logs.length = 0;
            run(['c'], mk(1) + '\n' + mk(5));
            assert.strictEqual(si.PodLength, 5, 'raised to the largest POD-LENGTH');
            assert.deepStrictEqual(logs, ['[AD DEBUG] Pod ad 3 of 5 marked']);
            run(['d'], 'no markers');
            assert.strictEqual(si.PodLength, 5, 'never lowered');
            // Detection takes the largest in the window too, not the first.
            assert.ok(fn.includes("const podLength = Math.max(1, ...(textStr.match(/X-TV-TWITCH-AD-POD-LENGTH=\"\\d+\"/g) || []).map((m) => parseInt(m.slice(27), 10) || 0));"), 'detection reads the first POD-LENGTH');
        });
        check(file + ': the start-up line names the browser and major version, never the whole user-agent', () => {
            const f = new Function(extractFunction(file, 'describeBrowserForLog') + '\nreturn describeBrowserForLog;')();
            const FF = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:141.0) Gecko/20100101 Firefox/141.0';
            const CH = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
            assert.strictEqual(f(FF, false, null), 'Firefox 141');
            assert.strictEqual(f(CH, false, null), 'Chrome 142');
            assert.strictEqual(f(CH, true, null), 'Brave 142');
            assert.strictEqual(f(CH + ' Edg/142.0.3595.53', false, null), 'Edge 142');
            assert.strictEqual(f(CH + ' OPR/127.0.0.0', false, null), 'Opera 127');
            assert.strictEqual(f('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15', false, null), 'Safari 19');
            assert.strictEqual(f('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36', false, null), 'Chrome 142 (Android)');
            assert.strictEqual(f('Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1', false, null), 'Safari 19 (iOS)');
            assert.strictEqual(f(FF, false, { scriptHandler: 'Tampermonkey', version: '5.4.1' }), 'Firefox 141, Tampermonkey 5.4.1');
            assert.strictEqual(f(FF, false, { scriptHandler: 'Violentmonkey' }), 'Firefox 141, Violentmonkey');
            assert.strictEqual(f(undefined, false, null), 'unknown browser');
            assert.strictEqual(f({ toString() { throw new Error('x'); } }, false, null), 'unknown browser');
            assert.strictEqual(extractFunction(file, 'describeBrowserForLog'), extractFunction(VAFT[0], 'describeBrowserForLog'), 'identical across the vaft files');
            const src = read(file);
            const load = src.indexOf(" + ourTwitchAdSolutionsVersion + ' loading');\n");
            assert.ok(load > 0 && src.indexOf("    console.log('[AD DEBUG] Browser: ' + describeBrowserForLog(navigator.userAgent, !!navigator.brave, typeof GM_info !== 'undefined' ? GM_info : null));\n") === src.indexOf('\n', load) + 1, 'printed right after the version line');
        });
        check(file + ': the break-end stall line says how long the page was hidden, counted only in the break', () => {
            let now = 1000000;
            const logs = [];
            let hidden = false;
            const pbs = { adStallMs: 0, adReloadMs: 0, adHiddenMs: 0, adStallEl: null, adStallLastT: -1, adStallLastAt: 0, adBreakSeenAt: 0, adBreakEndedAt: 0, adStallSince: 0, adStallOnsetLogged: false, adStallEdges: 0, adBreakHeight: 0, adHeightChanges: 0, inAdBreak: true };
            const env = new Function('Date', 'console', 'playerBufferState', 'describeBufferedForLog', 'isDocumentHidden', extractFunction(file, 'trackAdBreakStall') + '\n' + extractFunction(file, 'describeDecodeForLog') + '\n' + extractFunction(file, 'logAdBreakStall') + '\nreturn { trackAdBreakStall, logAdBreakStall };')(
                { now: () => now }, { log: (m) => logs.push(m) }, pbs, () => '', () => hidden);
            const v = { currentTime: 10, paused: false, readyState: 4, videoHeight: 1080 };
            const pm = { player: { getHTMLVideoElement: () => v } };
            const tick = (ms) => { now += ms; v.currentTime += ms / 1000; env.trackAdBreakStall(pm); };
            pbs.adHiddenMs = 99999;// stale from the last break
            env.logAdBreakStall(true);
            hidden = true; tick(0);// first tick: baseline only, nothing counted
            tick(2000); tick(3000);// hidden: +5s
            hidden = false; tick(2000);// visible
            now += 1000; env.logAdBreakStall(false);
            assert.deepStrictEqual(logs.filter((l) => l.includes('Ad break playback')), ['[AD DEBUG] Ad break playback: playhead stalled 0.0s of 8.0s, page hidden 5.0s of it (time the viewer paused not counted; sampled every 1-3s)']);
            pbs.inAdBreak = false; hidden = true; tick(2000);
            assert.strictEqual(pbs.adHiddenMs, 5000, 'not counted after the break');
            assert.ok(/\n        adHiddenMs: 0,/.test(read(file)), 'declared in playerBufferState');
        });
    }
    for (const file of VAFT.filter((f) => f.includes('testing'))) {
        check(file + ': the SameCodecBackup give-up line says when in the break it happened', () => {
            assert.ok(read(file).includes("(sameCodecByType[backupPlayerType] ? ' has the same codec but carries ads' : ' offers a different codec, resolution or frame rate') : '') + (streamInfo.AdBreakStartedAt ? ', ' + ((Date.now() - streamInfo.AdBreakStartedAt) / 1000).toFixed(1) + 's into the break' : '') + ' — reloading onto AVC"));
        });
    }
}

// Two more full-quality backup types (TTV-AB 31.0.0, 6e315555): channel_home_live and dashboard, Twitch's own
// player types for the channel home page and the creator dashboard, tried right after site. Testing since
// 715.0.57, release since 68.5.100, after the first field break (2026-12-06, emongg) served both at 1440p HEVC
// with no token errors and stayed at full quality throughout. Pin the order in all four files, that the
// platform splitter treats them as plain web types, and that they pin like the other full-quality types.
function testingHdBackupTypes() {
    console.log('--- backup list: channel_home_live and dashboard after site ---');
    const list = (file) => {
        const src = read(file);
        const at = src.indexOf('scope.BackupPlayerTypes = [');
        return [...src.slice(at, src.indexOf('];', at)).matchAll(/^\s*'([^']+)',/gm)].map((m) => m[1]);
    };
    for (const file of VAFT) {
        check(file + ': channel_home_live and dashboard are tried right after site, as plain web types, and pin', () => {
            // site-IOS (testing 715.0.70, release 68.5.112), from AdGuard Extra, right after site;
            // site-PS5 (testing only, 715.0.85, TTV-AB 34.0.0) right after it.
            const TESTING_ONLY = file.includes('testing');
            assert.deepStrictEqual(list(file), TESTING_ONLY
                ? ['site', 'site-IOS', 'site-PS5', 'channel_home_live', 'dashboard', 'popout', 'mobile_web', 'mobile_feed-ANDROID', 'embed']
                : ['site', 'site-IOS', 'channel_home_live', 'dashboard', 'popout', 'mobile_web', 'embed']);
            if (TESTING_ONLY) {
                const ps5 = new Function(extractFunction(file, 'parseBackupCandidate') + '\nreturn parseBackupCandidate;')()('site-PS5');
                assert.deepStrictEqual([ps5.playerType, ps5.platform, ps5.hasPlatformSuffix], ['site', 'ps5', true], 'site-PS5 asks for a site token on platform ps5');
                assert.ok(!/PrerollOnlyBackupPlayerTypes = \[[^\]]*site-PS5/.test(read(file)), 'site-PS5 is tried on midrolls too');
                const feed = new Function(extractFunction(file, 'parseBackupCandidate') + '\nreturn parseBackupCandidate;')()('mobile_feed-ANDROID');
                assert.deepStrictEqual([feed.playerType, feed.platform, feed.hasPlatformSuffix], ['mobile_feed', 'android', true], 'a mobile_feed token on platform android, with usher player_type mobile_feed');
            }
            assert.ok(read(file).includes("const sourceQualityTypes = ['embed', 'site', 'popout', 'channel_home_live', 'dashboard'];"), 'pinnable like the other full-quality types');
            const parse = new Function(extractFunction(file, 'parseBackupCandidate') + '\nreturn parseBackupCandidate;')();
            {
                const ios = parse('site-IOS');
                assert.deepStrictEqual([ios.playerType, ios.platform, ios.hasPlatformSuffix], ['site', 'ios', true], 'site-IOS asks for a site token on platform ios');
                assert.ok(!/PrerollOnlyBackupPlayerTypes = \[[^\]]*site-IOS/.test(read(file)), 'site-IOS is tried on midrolls too');
            }
            for (const t of ['channel_home_live', 'dashboard']) {
                const r = parse(t);
                assert.strictEqual(r.playerType, t, t);
                assert.strictEqual(r.platform, 'web', t + ' is a plain web type');
            }
        });
    }
}

// The per-type backup lockout (processM3U8): a type whose token or variant fetch failed is skipped for 5s
// (15s until the CSAI-flip change; TTV-AB/GosuDRM v8.0.0 shortened it the same way, since a failed type can
// recover within seconds). Nothing pinned WHEN a locked type becomes eligible again. This runs the shipped
// gate on a fake clock at the boundary, and asserts the removed native-ad retry path (a ~12s deadline that
// held the backup search) stays out. Ported from rrro0orrr/TwitchAdSolutions 4b9ea85.
function rotationResumeGuards() {
    console.log('--- backup-search lockout: expires exactly at 5s, the old retry stall stays out ---');
    const braceBlock = (src, startText) => {
        const at = src.indexOf(startText);
        if (at === -1) { throw new Error('not found: ' + startText.slice(0, 60)); }
        let depth = 0, seen = false;
        for (let i = at; i < src.length; i++) {
            if (src[i] === '{') { depth++; seen = true; }
            else if (src[i] === '}') { depth--; if (seen && depth === 0) { return src.slice(at, i + 1); } }
        }
        throw new Error('unbalanced: ' + startText.slice(0, 60));
    };
    // The gate ends in `continue`, which only runs inside a loop, so it is evaluated in a one-pass probe
    // loop: reaching the line after it means the type would be probed; `continue` skipping it means locked.
    const runLockoutGate = (fnSrc, failedAtMap, now) => {
        const gate = braceBlock(fnSrc, 'if (failedAt &&');
        return new Function('streamInfo', 'realPlayerType', '__now',
            'let __probed = false;\n' +
            'const failedAt = streamInfo.FailedBackupPlayerTypes.get(realPlayerType);\n' +
            'const Date = { now: () => __now };\n' +
            'for (let __probe = 0; __probe < 1; __probe++) {\n' + gate + '\n__probed = true;\n}\nreturn __probed;'
        )({ FailedBackupPlayerTypes: new Map(failedAtMap) }, 'site', now);
    };
    for (const file of VAFT) {
        check(file + ': a type locked out after a failed fetch is probed again the instant its 5s lockout expires', () => {
            const fnSrc = extractFunction(file, 'processM3U8');
            assert.ok(fnSrc.includes('const failedAt = streamInfo.FailedBackupPlayerTypes.get(realPlayerType);'), 'the gate reads the per-type failure time');
            assert.strictEqual(runLockoutGate(fnSrc, [['site', -4999]], 0), false, 'still locked 1ms before expiry');
            assert.strictEqual(runLockoutGate(fnSrc, [['site', -5000]], 0), true, 'probed the instant it expires');
            assert.strictEqual(runLockoutGate(fnSrc, [['site', -1]], 0), false, 'locked right after failing');
            assert.strictEqual(runLockoutGate(fnSrc, [['popout', -1]], 0), true, 'another type failing does not lock this one');
            assert.strictEqual(runLockoutGate(fnSrc, [], 0), true, 'a never-failed type is always probed');
        });
        check(file + ': the removed native-ad retry stall is not back in the script', () => {
            for (const name of ['NativeAdRetryAt', 'BackupRetryAt', 'serveNativeAd', 'retryingNativeAd']) {
                assert.ok(!read(file).includes(name), file + ' contains ' + name + ': if the native-retry path is returning, it needs a resume guard so the backup search does not stall');
            }
        });
    }
}

// A second complete 30s one-ad pod (2026-12-03), and the first capture in which Twitch moved the
// variant to a new serving assignment mid-break: at one poll every segment URL in the window,
// ad segments included, was replaced. Like complete30 it is a real user capture, committed only
// after redaction -- synthetic inputs elsewhere must never borrow from it.
function realRotation() {
    console.log('--- real captured break with a mid-break URL rotation (2026-12-03) ---');
    let memo = null;
    const setup = () => {
        if (memo) { return memo; }
        const fx = require('./fixtures/midroll-rotation-2026-12-03.json');
        const polls = fx.mediaPolls;
        const segs = (t) => {
            const lines = t.split('\n');
            const out = [];
            lines.forEach((l, i) => { if (l.startsWith('#EXTINF')) { out.push({ ad: !l.includes(',live'), url: lines[i + 1] }); } });
            return out;
        };
        const assignment = (t) => (t.match(/CLASS="twitch-assignment",START-DATE="([^"]+)"/) || [])[1];
        const seq = (t) => +(t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1];
        const headerLiveSeq = (t) => {
            const cut = t.indexOf('#EXT-X-DATERANGE');
            const m = (cut === -1 ? t : t.slice(0, cut)).match(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/);
            return m ? +m[1] : null;
        };
        // The poll at which no segment URL survives from the one before it.
        const rot = polls.findIndex((t, i) => i > 0 && segs(t).length > 0
            && !segs(t).some((s) => segs(polls[i - 1]).some((p) => p.url === s.url)));
        memo = { fx, polls, segs, assignment, seq, headerLiveSeq, rot };
        return memo;
    };

    check('rotation: every segment URL changes at one poll inside the break, ad segments included', () => {
        const { polls, segs, assignment, rot } = setup();
        assert.ok(rot > 0, 'no rotation found');
        assert.ok(polls[rot - 1].includes('twitch-stitched-ad') && polls[rot].includes('twitch-stitched-ad'));
        // Same creative and same window shape on both sides: only the URLs moved.
        assert.deepStrictEqual(segs(polls[rot]).map((s) => s.ad), segs(polls[rot - 1]).map((s) => s.ad));
        assert.ok(segs(polls[rot]).filter((s) => s.ad).length > 0);
        // ...because the serving assignment changed.
        assert.notStrictEqual(assignment(polls[rot]), assignment(polls[rot - 1]));
        // It is the only such poll in the capture.
        assert.strictEqual(polls.filter((t, i) => i > 0 && segs(t).length > 0
            && !segs(t).some((s) => segs(polls[i - 1]).some((p) => p.url === s.url))).length, 1);
    });

    check('rotation: the strip path caches the replacement ad URLs and leaks nothing across the switch', () => {
        const { fx, polls, segs, rot } = setup();
        assert.ok(rot > 0, 'no rotation found');
        const w = workerScope();
        const si = w.streamInfo();
        let leaked = 0;
        polls.forEach((t, i) => {
            if (!w.hasAdTags(t)) { return; }
            const out = w.stripAdSegments(t, false, si).split('\n');
            for (let k = 0; k < out.length - 1; k++) {
                if (out[k].startsWith('#EXTINF') && !out[k].includes(',live') && !w.cache.has(out[k + 1])) { leaked++; }
            }
            if (i === rot) {
                // Nothing cached before the switch could have matched these.
                assert.ok(segs(t).filter((s) => s.ad).every((s) => w.cache.has(s.url)));
            }
        });
        assert.strictEqual(leaked, fx.expect.leakedAdSegments);
    });

    check('rotation: a complete one-ad pod, held then released in one +17 step, live sequence trailing by 1', () => {
        const { polls, segs, seq, headerLiveSeq } = setup();
        assert.strictEqual(Math.max(...polls.map((t) => segs(t).filter((s) => s.ad).length)), 16);
        const marker = polls.findIndex((t) => t.includes('twitch-stitched-ad'));
        assert.strictEqual(segs(polls[marker]).filter((s) => s.ad).length, 0, 'marker should precede the first ad segment');
        const lastAd = polls.map((t) => t.includes('twitch-stitched-ad')).lastIndexOf(true);
        assert.strictEqual(seq(polls[lastAd + 1]) - seq(polls[lastAd]), 17);
        assert.ok(polls.slice(0, lastAd + 1).some((t) => headerLiveSeq(t) === null));
        assert.strictEqual(seq(polls[lastAd + 1]) - headerLiveSeq(polls[lastAd + 1]), 1);
    });

    check('rotation: a twitch-maf-ad can share a poll with the stitched ad, and need not carry SDA attributes', () => {
        const { polls } = setup();
        // Recorded because CLAUDE.md's SDA reading of maf-ad rested on three scans where neither held.
        const both = polls.filter((t) => t.includes('CLASS="twitch-maf-ad"') && t.includes('twitch-stitched-ad'));
        assert.ok(both.length > 0);
        assert.ok(polls.every((t) => !/X-TTV-MAF-AD-SDA-/.test(t)));
    });
}

// The first complete 30s ad captured contiguously (2026-12-02). Synthetic inputs elsewhere in this
// file must never borrow from it: it is a real user capture, committed only after redaction.
function realComplete30() {
    console.log('--- real captured complete 30s ad (2026-12-02) ---');
    const fx = require('./fixtures/midroll-complete30-2026-12-02.json');
    const polls = fx.mediaPolls;
    const seq = (t) => +(t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1];
    const count = (t) => {
        let live = 0, ad = 0;
        for (const l of t.split('\n')) {
            if (!l.startsWith('#EXTINF')) { continue; }
            if (l.includes(',live')) { live++; } else { ad++; }
        }
        return { live, ad };
    };
    const tagged = (t) => t.includes('twitch-stitched-ad');

    check('complete30: no personal identifier survived, including the twitch-assignment IDs', () => {
        const blob = JSON.stringify(fx);
        assert.ok(!/ID=\\"[0-9a-f]{32}\\",CLASS=\\"twitch-assignment/.test(blob), 'an assignment ID survived');
        assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\./.test(blob), 'a JWT survived');
        assert.ok(!/[A-Za-z0-9+/=]{200,}/.test(blob), 'a long base64 value survived');
        for (const k of ['RADS-TOKEN', 'AD-SESSION-ID', 'CLICK-BEACON-ID', 'ADVERIFICATIONS', 'SERVING-ID', 'SESSIONID']) {
            const vals = [...blob.matchAll(new RegExp(k + '=\\\\"([^\\\\"]*)', 'g'))].map((m) => m[1]);
            assert.ok(vals.length > 0 && vals.every((v) => v === 'REDACTED'), k + ' not fully redacted');
        }
    });

    check('complete30: the marker lands one poll before any ad segment, which is prefetch-only', () => {
        const first = polls.findIndex(tagged);
        assert.ok(first >= 1, 'no clean lead-in');
        assert.strictEqual(seq(polls[first]) - seq(polls[first - 1]), 1, 'gap at onset');
        assert.strictEqual(count(polls[first]).ad, 0, 'ad segments already present on the marker poll');
        assert.ok(/#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-PREFETCH:/.test(polls[first]),
            'the ad media was expected as prefetch hints after the discontinuity');
        assert.ok(count(polls[first + 1]).ad > 0, 'no ad segment on the following poll');
    });

    check('complete30: live drains to zero, then accumulates behind a frozen MEDIA-SEQUENCE', () => {
        const rows = polls.map(count);
        assert.strictEqual(Math.max(...rows.map((r) => r.ad)), 16, 'ceil(30.241 / 2) ad segments');
        assert.ok(rows.some((r) => r.live === 0 && r.ad === 16), 'the window never became all-ads');
        const frozen = polls.filter((t) => seq(t) === 15303 && tagged(t)).length;
        assert.ok(frozen >= 15, 'MEDIA-SEQUENCE froze for ' + frozen + ' ad-laden polls');
        const lastAd = polls.map(tagged).lastIndexOf(true);
        assert.ok(count(polls[lastAd]).live >= 14, 'live did not refill behind the held ad block');
    });

    check('complete30: the held ad block is released in one +17 step', () => {
        const lastAd = polls.map(tagged).lastIndexOf(true);
        assert.strictEqual(seq(polls[lastAd + 1]) - seq(polls[lastAd]), 17);
        assert.strictEqual(count(polls[lastAd + 1]).ad, 0, 'ad segments survived the release');
        assert.ok(polls.slice(lastAd + 1).length >= 3, 'fewer clean tail polls than the 3-poll break end');
    });

    check('complete30: all five quartiles appear, the last matching the 0.241s final segment', () => {
        const all = polls.join('\n');
        for (const q of ['0', '1', '2', '3', '4']) {
            assert.ok(all.includes('X-TV-TWITCH-AD-QUARTILE="' + q + '"'), 'quartile ' + q + ' missing');
        }
        assert.ok(/QUARTILE="4"[^\n]*\n(?:#EXT-X-PROGRAM-DATE-TIME:[^\n]*\n)?#EXTINF:0\.241,/.test(all)
              || /DURATION=0\.241,X-TV-TWITCH-AD-QUARTILE="4"/.test(all), 'final quartile shape changed');
        assert.ok(all.includes('#EXTINF:0.241,'), 'final short ad segment missing');
    });

    check('complete30: the shipped strip path leaks no ad segment on any poll', () => {
        const w = workerScope();
        const si = w.streamInfo();
        let leaked = 0;
        for (const t of polls) {
            if (!w.hasAdTags(t)) { continue; }
            const out = w.stripAdSegments(t, false, si).split('\n');
            assert.ok(!out.some((l) => l.startsWith('#EXT-X-TWITCH-PREFETCH:')), 'a prefetch hint survived');
            for (let i = 0; i < out.length - 1; i++) {
                if (out[i].startsWith('#EXTINF') && !out[i].includes(',live') && !w.cache.has(out[i + 1])) { leaked++; }
            }
        }
        assert.strictEqual(leaked, fx.expect.leakedAdSegments);
    });
}

// The first WHOLE multi-ad pod captured contiguously (2026-12-03): a 30.241s ad then a 6.241s ad,
// both stitched, from the marker to the release. Like complete30 it is a real user capture,
// committed only after redaction -- synthetic inputs elsewhere must never borrow from it.
function realTwoAdPod() {
    console.log('--- real captured whole 2-ad pod (2026-12-03) ---');
    // Everything that can throw (the require, the parse) runs inside check(), built once.
    let memo = null;
    const setup = () => {
        if (memo) { return memo; }
        const fx = require('./fixtures/midroll-2adpod-2026-12-03.json');
        const polls = fx.mediaPolls;
        const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                         ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
        const seq = (t) => +(t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1];
        const headerLiveSeq = (t) => {
            const cut = t.indexOf('#EXT-X-DATERANGE');
            const head = cut === -1 ? t : t.slice(0, cut);
            const m = head.match(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/);
            return m ? +m[1] : null;
        };
        const count = (t) => {
            let live = 0, ad = 0;
            for (const l of t.split('\n')) {
                if (!l.startsWith('#EXTINF')) { continue; }
                if (l.includes(',live')) { live++; } else { ad++; }
            }
            return { live, ad };
        };
        // Every stitched-ad DATERANGE in the capture, keyed by its START-DATE.
        const ads = new Map();
        for (const t of polls) {
            for (const line of t.split('\n')) {
                if (!line.includes('CLASS="twitch-stitched-ad"')) { continue; }
                const attr = (k) => (line.match(new RegExp('[:,]' + k + '="?([^",]+)')) || [])[1];
                ads.set(attr('START-DATE'), {
                    pos: +attr('X-TV-TWITCH-AD-POD-POSITION'),
                    filled: +attr('X-TV-TWITCH-AD-POD-FILLED-DURATION'),
                    media: +attr('X-TV-TWITCH-AD-AF-ICR-MEDIA-DURATION'),
                    nanos: +(line.match(/ID="stitched-ad-\d+-(\d+)"/) || [])[1],
                });
            }
        }
        const byPos = [...ads.entries()].sort((a, b) => a[1].pos - b[1].pos);
        memo = { polls, win, seq, headerLiveSeq, count, byPos };
        return memo;
    };

    check('2adpod: FILLED-DURATION is the sum of the ads\' whole-second media durations', () => {
        const { polls, win, seq, headerLiveSeq, count, byPos } = setup();
        assert.strictEqual(byPos.length, 2);
        assert.deepStrictEqual(byPos.map((r) => r[1].media), [30, 6]);
        const sum = byPos.reduce((n, r) => n + r[1].media, 0);
        for (const [, a] of byPos) {
            // Position 1 carries the same pod length: the first fixture to show a later position
            // has it at all, which getDeclaredAdWindow deliberately does not rely on.
            assert.strictEqual(a.filled, sum, 'position ' + a.pos + ' disagrees on FILLED-DURATION');
        }
    });

    check('2adpod: Twitch\'s live marker sits at the last ad\'s true end, to the millisecond', () => {
        const { polls, win, seq, headerLiveSeq, count, byPos } = setup();
        const [lastStart, last] = byPos[byPos.length - 1];
        // Whole milliseconds first: at ~1.8e12ms a double cannot hold 6240.999997ms of fraction,
        // and adding it as a float rounds the end up to the next millisecond.
        const trueEndMs = Date.parse(lastStart) + Math.floor(last.nanos / 1e6);
        const d = win(polls.find((t) => win(t).liveResumeMs > 0));
        assert.strictEqual(d.liveResumeMs, trueEndMs);
        // ...while the end computed from the printed DURATION rounds 1ms late, which is why the
        // live-marker checks compare within 1ms.
        assert.strictEqual(d.endMs - d.liveResumeMs, 1);
    });

    check('2adpod: getDeclaredAdWindow tracks the pod as Twitch discloses it', () => {
        const { polls, win, seq, headerLiveSeq, count, byPos } = setup();
        const rows = polls.map(win);
        const firstMarked = rows.findIndex((r) => r.ads > 0);
        const firstBoth = rows.findIndex((r) => r.ads === 2);
        // One ad disclosed for the whole first ad, both from the poll the second one starts.
        assert.ok(firstMarked > 0 && firstBoth > firstMarked);
        assert.ok(rows.slice(firstMarked, firstBoth).every((r) => r.ads === 1));
        // The pod end comes from position 0 and FILLED-DURATION, so it sits under the true end by
        // the pod's floored fractions (0.241 + 0.241s): a whole pod still needs the declared ads
        // for the exact end, which the per-poll endMs refresh supplies.
        const last = rows[firstBoth];
        assert.strictEqual(last.podSeconds, 36);
        assert.ok(last.endMs > last.podEndMs && last.endMs - last.podEndMs < 1000);
        // No live marker until the last ad has been announced and ended.
        assert.ok(rows.slice(0, firstBoth).every((r) => r.liveResumeMs === 0));
    });

    check('2adpod: the window holds both ads whole, then releases them in one step', () => {
        const { polls, win, seq, headerLiveSeq, count, byPos } = setup();
        const rows = polls.map(count);
        assert.strictEqual(Math.max(...rows.map((r) => r.ad)), 16 + 4);
        const marker = polls.findIndex((t) => t.includes('twitch-stitched-ad'));
        assert.strictEqual(rows[marker].ad, 0, 'the marker should land a poll before the first ad segment');
        const lastAd = polls.map((t) => t.includes('twitch-stitched-ad')).lastIndexOf(true);
        const frozen = polls.slice(0, lastAd + 1).filter((t) => seq(t) === seq(polls[lastAd])).length;
        assert.ok(frozen >= 15, 'MEDIA-SEQUENCE held for ' + frozen + ' polls');
        assert.strictEqual(seq(polls[lastAd + 1]) - seq(polls[lastAd]), 21);
        assert.strictEqual(rows[lastAd + 1].ad, 0);
    });

    check('2adpod: TWITCH-LIVE-SEQUENCE leaves the header during the hold and trails by 2 after', () => {
        const { polls, win, seq, headerLiveSeq, count, byPos } = setup();
        // complete30 and rotation (one ad each) trail by 1 afterwards. The lag grows by
        // ceil(ad segments - ad seconds / 2), not by the ad count (a 2026-12-07 2-ad pod of 15.2s ads
        // grew it by 1), and carries across breaks in a session, so 2 here (20 - 18.24) is this
        // break alone -- nothing reads this field.
        const lastAd = polls.map((t) => t.includes('twitch-stitched-ad')).lastIndexOf(true);
        assert.ok(polls.slice(0, lastAd + 1).some((t) => headerLiveSeq(t) === null));
        const after = polls[lastAd + 1];
        assert.strictEqual(seq(after) - headerLiveSeq(after), 2);
    });
}

// The end-of-break tail note, run as shipped. Values are the 2-ad pod fixture's own
// (midroll-2adpod-2026-12-03): pod end from FILLED-DURATION 04:03:15.524, the last marked ad's end
// 04:03:16.006, the live marker 04:03:16.005, detection edge 04:02:35.524, break-end edge
// 04:03:50.005. The field log for that break read 'tail: 34.5s ... (detected 40.0s before it'.
function tailReferenceEnd() {
    console.log('--- the tail is measured from the exact end once every pod ad is marked ---');
    const T = (hms) => Date.parse('2026-12-03T04:' + hms + 'Z');
    const block = (src) => {
        const start = src.indexOf("let tailNote = '';");
        const end = src.indexOf("console.log('[AD DEBUG] Finished blocking ads", start);
        assert.ok(start > 0 && end > start, 'tail-note block not found');
        return new Function('streamInfo', 'textStr', 'getPlaylistEdgeMs',
                            src.slice(start, end) + '\nreturn tailNote;');
    };
    const si = (over) => Object.assign({
        AdDeclaredEndAt: T('03:16.006'), AdPodEndAt: T('03:15.524'), PodLength: 2,
        AdDeclaredStarts: new Set(['a', 'b']), AdDetectEdgeAt: T('02:35.524'),
        AdLiveResumeAt: T('03:16.005'), AdPollsAfterLiveResume: 16,
    }, over);
    const edge = () => T('03:50.005');
    for (const file of VAFT) {
        check(file + ': a fully marked pod is measured from its last ad\'s end', () => {
            const note = block(read(file))(si({}), '', edge);
            assert.ok(note.includes('tail: 34.0s past declared pod end'), note);
            assert.ok(note.includes('detected 40.5s before it'), note);
            assert.ok(note.includes('2 of 2 ads marked'), note);
            // ...so on a fully stitched pod the tail and the live-marker figure agree.
            assert.ok(note.includes('playlist marked live 34.0s before break end'), note);
            assert.ok(!note.includes('marked ads alone'), 'no contrast when nothing is unmarked');
        });
        check(file + ': a partly marked pod keeps the pod end', () => {
            const note = block(read(file))(si({ AdDeclaredEndAt: T('03:09.765'), AdDeclaredStarts: new Set(['a']) }), '', edge);
            assert.ok(note.includes('tail: 34.5s past declared pod end'), note);
            assert.ok(note.includes('detected 40.0s before it'), note);
            assert.ok(note.includes('1 of 2 ads marked') && note.includes('marked ads alone would have read 40.2s past'), note);
        });
        check(file + ': the pod end is never moved earlier', () => {
            // A marked end short of the pod end (cannot happen with whole ads, guarded anyway).
            const note = block(read(file))(si({ AdDeclaredEndAt: T('03:10.000') }), '', edge);
            assert.ok(note.includes('tail: 34.5s past declared pod end'), note);
        });
        check(file + ': with no pod end the marked-ads end is used, as before', () => {
            const note = block(read(file))(si({ AdPodEndAt: 0 }), '', edge);
            assert.ok(note.includes('tail: 34.0s past declared ad end'), note);
        });
    }
}

function realFullTail() {
    console.log('--- real captured break with a clean tail (2026-12-02) ---');
    const fx = require('./fixtures/midroll-fulltail-2026-12-02.json');
    const win = load([extractFunction(VAFT[0], 'getDeclaredAdWindow')],
                     ['getDeclaredAdWindow'], QUIET).getDeclaredAdWindow;
    const edge = load([extractFunction(VAFT[0], 'getPlaylistEdgeMs')],
                      ['getPlaylistEdgeMs'], QUIET).getPlaylistEdgeMs;

    check('full-tail fixture: has clean polls after the break, unlike every other', () => {
        const idx = fx.mediaPolls.map((t, i) => (t.includes('twitch-stitched-ad') ? i : -1))
                                 .filter((i) => i >= 0);
        assert.ok(idx.length >= 15, 'expected a long ad run, got ' + idx.length);
        const trailing = fx.mediaPolls.length - 1 - idx[idx.length - 1];
        assert.ok(trailing >= 10,
            'the point of this fixture is trailing context; got ' + trailing + ' clean polls after '
          + 'the break. Without them the tail can only ever be negative.');
    });

    // The tail, measured where the shipped code measures it: three clean polls past the last
    // ad-laden one, which is the break-end rule.
    check('full-tail fixture: the tail is positive, and is about one playlist window', () => {
        const polls = fx.mediaPolls;
        const idx = polls.map((t, i) => (t.includes('twitch-stitched-ad') ? i : -1)).filter((i) => i >= 0);
        let podEnd = 0;
        for (const i of idx) { const d = win(polls[i]); if (d.podEndMs > podEnd) { podEnd = d.podEndMs; } }
        assert.ok(podEnd > 0, 'no pod end derived');
        const endEdge = edge(polls[Math.min(polls.length - 1, idx[idx.length - 1] + 3)]);
        const tailSec = (endEdge - podEnd) / 1000;
        assert.ok(tailSec > 0,
            'this is the one fixture that should yield a POSITIVE tail, got ' + tailSec.toFixed(1) + 's');
        // ~31s, which is one window of segments -- the evidence that the tail measures the
        // playlist window rather than an overrun on our side.
        const last = polls[idx[idx.length - 1]];
        const windowSec = last.split('\n').filter((l) => l.startsWith('#EXTINF'))
            .reduce((a, l) => a + parseFloat(l.match(/#EXTINF:([0-9.]+)/)[1]), 0);
        assert.ok(Math.abs(tailSec - windowSec) < 15,
            'the tail should track the window length: tail ' + tailSec.toFixed(1)
          + 's vs window ' + windowSec.toFixed(1) + 's');
    });

    check('full-tail fixture: one variant throughout, so the sequence is real', () => {
        // Actively polled, so there is no variant rotation mid-break and no stitching.
        assert.ok(/single variant|SINGLE variant/.test(fx.description),
            'the description should record how this was captured');
        assert.ok(fx.maxPollGapMs < 3500, 'gap ' + fx.maxPollGapMs + 'ms');
        assert.ok(!fx.master, 'this capture polls only the variant, so it carries no master');
    });
}

// ============================================================
// uBlock Origin resource parsing — every *-ublock-origin*.js file
// ============================================================
// uBO stores a user resource by the rules below, and a blank line ENDS the resource: everything
// after the first one is silently dropped, so the scriptlet that runs is a fragment that does
// not even parse. acorn cannot see this (it is handed the whole file), which is how
// twitch-brave-fix-ublock-origin.js shipped with seven blank lines and vaft's uBlock file needed
// PR #276. This mirrors resourcesFromString's legacy-header path from uBO's redirect-engine.js,
// including removeTopCommentBlock (anchored to the start of the text, no `m` flag) and the
// skipping of lines that start with `#` or `// ` at column 0.
function uboStoredResources(text) {
    const lines = (text.replace(/^\/\*[\S\s]+?\*\/\s*/g, '') + '\n\n').split(/\r?\n/);
    const validMimes = new Set(['text/javascript', 'application/javascript']);
    const out = [];
    let fields;
    for (const line of lines) {
        if (line.startsWith('#') || line.startsWith('// ')) { continue; }
        if (fields === undefined) {
            if (line === '') { continue; }
            const head = line.trim().split(/\s+/);
            if (head.length !== 2 || head[0] === 'none') { continue; }
            const pos = head[1].indexOf(';');
            if (!validMimes.has(head[1].slice(0, pos === -1 ? head[1].length : pos))) { continue; }
            fields = head;
            continue;
        }
        if (/\S/.test(line)) { fields.push(line); continue; }
        out.push({ name: fields[0], mime: fields[1], data: fields.slice(2).join('\n') });
        fields = undefined;
    }
    return out;
}

function uboResourceParse() {
    console.log('\n--- uBlock Origin resource parsing ---');
    // Listed inside check(): a throw here must fail one test, not kill the run.
    let files = [];
    check('ublock parse: every uBlock file is found (5 at the time of writing)', () => {
        const fs = require('fs'), path = require('path'), { ROOT } = require('./extract.js');
        files = ['vaft', 'video-swap-new']
            .flatMap((d) => fs.readdirSync(path.join(ROOT, d)).map((f) => d + '/' + f))
            .filter((f) => /ublock-origin.*\.js$/.test(f)).sort();
        assert.strictEqual(files.length, 5, files.join(', '));
    });
    for (const f of files) {
        check('ublock parse: ' + f + ' is stored whole, as one resource, and compiles', () => {
            const text = read(f);
            const lines = text.split('\n');
            const res = uboStoredResources(text);
            assert.strictEqual(res.length, 1, 'uBO would store ' + res.length + ' resources: '
                + res.map((r) => r.name).join(', ') + ' (a blank line ends one)');
            assert.strictEqual(res[0].name + ' ' + res[0].mime, lines[0].trim(), 'resource header');
            // Only column-0 `// ` comment lines may be dropped; anything else uBO skips is code.
            const expected = lines.slice(1).filter((l) => !l.startsWith('// ')).join('\n').replace(/\s+$/, '');
            const stored = res[0].data.replace(/\s+$/, '');
            if (stored !== expected) {
                const a = stored.split('\n'), b = expected.split('\n');
                let i = 0;
                while (i < a.length && a[i] === b[i]) { i++; }
                assert.fail('uBO stores ' + a.length + ' of ' + b.length + ' code lines; first difference at stored line '
                    + (i + 1) + ': ' + JSON.stringify((b[i] || '').slice(0, 80)));
            }
            new Function(res[0].data);
        });
        // PR #276: per its author, uBO can treat `*/ ... /*` as a comment, dropping the code
        // between. A regex ending `[^:\n]*/gi` carried that `*/` in seven files, harmless only
        // while no `/*` followed it. Not modelled in uboStoredResources (where uBO does this was
        // never pinned down), so forbid the ingredient instead: every `*/` must close a `/*`
        // opened earlier on its own line, and no line may leave a `/*` open. Spell `*` as `{0,}`
        // inside a regex that would otherwise end in `*/` (rrro0orrr 76ab060).
        check('ublock parse: ' + f + ' has no comment terminator outside a same-line comment', () => {
            const bad = [];
            read(f).split('\n').forEach((line, i) => {
                let open = false;
                for (let k = 0; k < line.length - 1; k++) {
                    const two = line[k] + line[k + 1];
                    if (!open && two === '/*') { open = true; k++; } else if (two === '*/') {
                        if (!open) { bad.push((i + 1) + ': ' + line.trim().slice(0, 90)); break; }
                        open = false; k++;
                    }
                }
                if (open) { bad.push((i + 1) + ' (left open): ' + line.trim().slice(0, 90)); }
            });
            assert.deepStrictEqual(bad, []);
        });
        // Issue #331: these files are resources for `userResourcesLocation`, but users add them
        // under Filter lists too, and uBO then reads every line as a filter. A line with a space
        // is rejected, which covers almost all code and comments; a bare `//` is not, and it
        // becomes a network filter matching every https URL (`//*` in uBO's logger), breaking
        // every site. One landed in v68.5.19 as a comment paragraph break. Forbid any line that
        // would parse as a filter on all sites: a catch-all pattern, or a cosmetic or scriptlet
        // separator, which applies on all sites when nothing precedes it.
        check('ublock parse: ' + f + ' has no line uBO would read as an all-sites filter', () => {
            const catchAll = new Set(['//', '/', '*', '|', '||', '^', '://', '/*', '*/', 'http:', 'https:', 'http://', 'https://']);
            const bad = [];
            read(f).split('\n').forEach((line, i) => {
                if (i === 0) { return; }
                const t = line.trim();
                if (catchAll.has(t) || /#[@$?%]?#|#@[$?%]#/.test(t)) { bad.push((i + 1) + ': ' + t.slice(0, 90)); }
            });
            assert.deepStrictEqual(bad, []);
        });
    }
}

function driftGuard() {
    console.log('--- drift guard: test.js copies vs shipped ---');
    const shipped = read(VAFT[0]).match(/scope\.AdSignifiers = (\[[^\]]*\])/);
    const copied = read('tests/test.js').match(/^const AdSignifiers = (\[[^\]]*\])/m);
    check('drift: test.js AdSignifiers matches vaft.user.js', () => {
        assert.ok(shipped, 'could not read scope.AdSignifiers from vaft.user.js');
        assert.ok(copied, 'could not read the AdSignifiers copy from tests/test.js');
        assert.strictEqual(copied[1], shipped[1]);
    });
}

// ============================================================
// Worker fetch relay: the null-body-status guard (v68.5.13, PR #243)
// ============================================================
// This fix shipped in the testing scripts first and then sat un-ported in the release pair for
// months, which is exactly the drift these source-level assertions exist to catch.
function relayGuard() {
    console.log('--- relay null-body-status guard ---');
    check('relay: the platform really throws for a body on a null-body status', () => {
        // Pins the premise rather than assuming it. TypeError, not RangeError — RangeError is
        // what a status outside 200-599 gives.
        assert.throws(() => new Response('', { status: 304 }), TypeError);
        assert.throws(() => new Response('', { status: 204 }), TypeError);
        assert.doesNotThrow(() => new Response(null, { status: 304 }));
        assert.doesNotThrow(() => new Response('', { status: 200 }));
    });
    check('relay: twitch-brave-fix guards both of its Response constructions', () => {
        const src = read('vaft/twitch-brave-fix.user.js');
        // GM reports status 0 for a network-level failure, which no Response can represent.
        assert.ok(src.includes('if (!(status >= 200 && status <= 599))'), 'no status-range check');
        assert.ok(src.includes("nullBodyStatus ? null : (gmResp.responseText || '')"),
            'GM response body not guarded');
        // The retry-failure fallback returns the original response instead of building one, so it
        // has no Response construction left to guard (ported from rrro0orrr 6264e0f).
        assert.ok(!src.includes('_nullBodyStatus ? null : bodyTextResp'), 'fallback rebuilds the response again');
    });

    for (const f of VAFT.concat(VSN)) {
        check('relay: ' + f + ' drops the body for a null-body status', () => {
            const src = read(f);
            assert.ok(src.includes('new Response(_nullBodyStatus ? null : responseData.body, {'),
                'relays the body unguarded');
            for (const status of ['101', '204', '205', '304']) {
                assert.ok(src.includes('responseData.status === ' + status), 'status ' + status + ' not covered');
            }
        });
    }
}

// ============================================================
// Buffer monitor scheduling (v68.5.14, PR #242 + the chain guard)
// ============================================================
function monitorScheduling() {
    console.log('--- buffer monitor scheduling ---');
    for (const f of VAFT) {
        check('monitor: ' + f + ' always reschedules and keeps one chain', () => {
            const src = read(f);
            // The tick body must be wrapped so an exception cannot kill the loop...
            assert.ok(/let rescheduleDelay = PlayerBufferingDelay;\n\s*try \{/.test(src),
                'tick body is not wrapped in try');
            assert.ok(src.includes('} finally {'), 'no finally block');
            // ...and the reschedule must cancel the pending successor first, or an extra tick
            // (the visibilitychange hook fires one) leaves a second loop running alongside.
            assert.ok(src.includes('clearTimeout(monitorPlayerBuffering.timer);'),
                'does not cancel the pending successor');
            const total = (src.match(/setTimeout\(monitorPlayerBuffering,/g) || []).length;
            const guarded = (src.match(/monitorPlayerBuffering\.timer = setTimeout\(monitorPlayerBuffering,/g) || []).length;
            assert.strictEqual(total, 1, 'expected exactly one direct reschedule, found ' + total);
            assert.strictEqual(guarded, 1, 'the reschedule does not store its timer');
        });
    }
}

// ============================================================
// Ad-spoof pod accounting + GQL body-read timeout (v68.5.15, PR #240)
// ============================================================
// Both halves shipped in the testing scripts first and sat un-ported in the release pair, the
// same drift as PRs #242 and #243. These assertions make the four files answer for it.
function spoofAndGqlGuards() {
    console.log('--- ad-spoof pod gating + GQL body timeout ---');
    for (const f of VAFT) {
        check('spoof: ' + f + ' gates every pod-size check on a declared pod length', () => {
            const src = read(f);
            assert.ok(src.includes('const hasExplicitPodLength = !!podLenMatch;'), 'no hasExplicitPodLength');
            // Without a declared pod length, podLength is only this poll's match count, so an
            // ungated comparison bails after the first ad and mis-fires pod_complete.
            assert.ok(src.includes('if (hasExplicitPodLength && spoofedSet && spoofedSet.size >= podLength) {'),
                'the hot-path early-out is ungated');
            assert.ok(src.includes('if (hasExplicitPodLength && spoofedSet && spoofedSet.size >= podLength) break;'),
                'the within-poll cap is missing');
            assert.ok(src.includes('if (!spoofedSet || (hasExplicitPodLength && spoofedSet.size === podLength)) {'),
                'pod_complete is ungated');
            assert.ok(!/if \(spoofedSet && spoofedSet\.size >= podLength\)/.test(src), 'an ungated check remains');
        });
        check('gql: ' + f + ' clears the relay timeout after reading the body', () => {
            const src = read(f);
            const read_ = src.indexOf('const responseBody = await response.text();');
            assert.ok(read_ !== -1, 'relay body read not found');
            const clear = src.indexOf('clearTimeout(timeoutId);', read_);
            assert.ok(clear !== -1, 'no clearTimeout after the body read');
            // Close by, i.e. the success path — not the one in the catch far below. A clear
            // BEFORE the read would leave a mid-body hang unbounded.
            assert.ok(clear - read_ < 500, 'the nearest clearTimeout is too far to be the success path');
            const before = src.lastIndexOf('clearTimeout(timeoutId);', read_);
            assert.ok(before === -1 || read_ - before > 500, 'timeout is still cleared before the body read');
        });
    }
}

// ============================================================
// IVS WASM crash recovery circuit breaker (v68.5.16, supersedes PR #234)
// ============================================================
function crashBreaker() {
    console.log('--- IVS crash-recovery circuit breaker ---');
    for (const f of VAFT) {
        check('crash: ' + f + ' caps auto-recovery at 3 crashes in 60s', () => {
            const src = read(f);
            // The per-worker flag only dedupes the burst of error events from ONE crash; it is
            // recreated with each new worker, so it cannot bound crash->reload->crash looping.
            assert.ok(src.includes('let crashed = false;'), 'per-worker dedupe flag missing');
            // playerBufferState survives reloads, which is what makes the window work.
            assert.ok(src.includes('ivsCrashTimes: [],'), 'crash window not declared in playerBufferState');
            assert.ok(src.includes('(playerBufferState.ivsCrashTimes || []).filter(t => now - t < 60000)'),
                '60s rolling window missing');
            assert.ok(src.includes('if (crashTimes.length >= 3) {'), 'no cap on auto-recovery');
            // The old comment claimed the reload cooldown prevented runaway restarts; it does
            // not — doTwitchPlayerTask only records lastReloadAt, the cooldown lives in the
            // worker. The breaker is what actually bounds this path.
            assert.ok(!src.includes('existing reload cooldown\n'), 'stale cooldown claim still present');
        });
    }
}

// ============================================================
// In-ad frozen-buffer-gap seek (v68.5.17, PR #244)
// ============================================================
function inAdGapSeek() {
    console.log('--- in-ad buffer-gap seek ---');
    for (const f of VAFT) {
        check('gapseek: ' + f + ' is gated, live-only and confirmed-frozen', () => {
            const src = read(f);
            // The opt-out exists for A/B isolation of mid-break stall reports; PR #244 would have
            // landed the feature in the release pair without it.
            assert.ok(src.includes('scope.DisableInAdGapSeek = false;'), 'flag not declared');
            assert.ok(src.includes("localStorage.getItem('twitchAdSolutions_disableInAdGapSeek')"), 'flag not read');
            assert.ok(src.includes('!DisableInAdGapSeek && playerForMonitoringBuffering'), 'seek is not gated on the flag');
            // Guards that keep it from skipping real content: live only, three frozen ticks, a
            // starved readyState, and more than one buffered range to seek across.
            assert.ok(src.includes("playerForMonitoringBuffering.state?.props?.content?.type === 'live'"), 'not live-gated');
            assert.ok(src.includes('(playerBufferState.gapJumpStuckTicks || 0) >= 3'), 'no frozen-tick confirmation');
            assert.ok(src.includes('(v.readyState ?? 4) < 3'), 'no starved-readyState requirement');
            assert.ok(src.includes('v.buffered.length > 1'), 'does not require a gap to exist');
            assert.ok(src.includes('gapJumpStuckTicks: 0,'), 'tick counter not declared in playerBufferState');
            assert.ok(src.includes('gapJumpLastPosition: -1,'), 'last position not declared in playerBufferState');
        });
    }
    check('gapseek: the in-ad freeze reload is gone from every vaft file', () => {
        // A mid-break hard reload opens a fresh session, which Twitch can give its own ad (TTV-AB #114);
        // the gap seek and the decoder nudge cover in-break freezes instead. Removed from testing in
        // 715.0.58; it was never in release.
        for (const f of VAFT) {
            const src = read(f);
            assert.ok(!src.includes('DisableInAdFreezeReload') && !src.includes('adFreezeStartAt') && !src.includes('In-ad freeze reload'), f);
        }
    });
}

// ============================================================
// IVS WASM error handling (v68.5.19)
// ============================================================
// An `error` event is not a death certificate: field logs show the same worker blob serving
// playlists afterwards, so the handler watches for 5s and only reloads if every liveness signal
// has gone quiet. The handler is an inline arrow inside the Worker override, so its body is
// sliced out and driven with stubs — including setTimeout, so the watch resolves deterministically.
function ivsErrorHandling() {
    console.log('--- IVS WASM error handling ---');
    const src = read(VAFT[0]);
    const a = src.indexOf('                let crashed = false;');
    const z = src.indexOf('}, 5000);', a);
    const b = src.indexOf('                });', z) + '                });'.length;
    const body = src.slice(a, b).replace('this.addEventListener', '__self.addEventListener');
    check('ivs error: extracted the shipped handler', () => {
        assert.ok(a !== -1 && z > a, 'handler body not found');
        assert.ok(/watching 5s before deciding/.test(body), 'extraction missed the watch');
    });
    const harness = () => {
        const logs = [];
        let reloads = 0;
        let pending = null;
        let video = null;
        const state = { lastReloadAt: 0, lastWorkerPollAt: 0, ivsCrashTimes: [] };
        const ctl = {};
        new Function('playerBufferState', 'doTwitchPlayerTask', 'console', 'setTimeout', 'getPlayerVideoElement', '__ctl',
            'let __listener = null; const __self = { addEventListener: (t, fn) => { __listener = fn; } };\n'
            + body + '\n__ctl.fire = (e) => __listener(e);'
        )(state, () => { reloads++; }, { log: (m) => logs.push(m) }, (cb) => { pending = cb; }, () => video, ctl);
        return {
            state, logs, ctl,
            get reloads() { return reloads; },
            setVideo(v) { video = v; },
            tick() { const cb = pending; pending = null; if (cb) cb(); return !!cb; },
            get scheduled() { return pending !== null; },
        };
    };
    const E = { message: 'RuntimeError: index out of bounds' };

    check('ivs error: a worker that keeps polling is left alone', () => {
        const h = harness();
        h.state.lastWorkerPollAt = 1000;
        h.ctl.fire(E);
        assert.ok(h.scheduled, 'no watch scheduled');
        assert.strictEqual(h.reloads, 0, 'reloaded before watching');
        h.state.lastWorkerPollAt = 3000;
        h.tick();
        assert.strictEqual(h.reloads, 0, 'interrupted a working stream');
        assert.match(h.logs[1], /no reload needed \(playlists still arriving\)/);
    });
    check('ivs error: an advancing playhead with no polls is left alone', () => {
        const h = harness();
        h.setVideo({ currentTime: 10, dataset: {} });
        h.ctl.fire(E);
        h.setVideo({ currentTime: 12, dataset: {} });
        h.tick();
        assert.strictEqual(h.reloads, 0);
        assert.match(h.logs[1], /playhead still advancing/);
    });
    check('ivs error: a reload fired by anything else counts as handled', () => {
        const h = harness();
        h.ctl.fire(E);
        h.state.lastReloadAt = Date.now() + 10;
        h.tick();
        assert.strictEqual(h.reloads, 0);
        assert.match(h.logs[1], /a reload already fired/);
    });
    check('ivs error: a worker quiet on every signal is reloaded', () => {
        const h = harness();
        h.ctl.fire(E);
        h.tick();
        assert.strictEqual(h.reloads, 1, 'a dead worker was not recovered');
        assert.match(h.logs[1], /no playlist or playback activity for 5s/);
    });
    check('ivs error: one crash\'s burst of events yields one watch', () => {
        const h = harness();
        h.ctl.fire(E); h.ctl.fire(E); h.ctl.fire(E);
        assert.strictEqual(h.state.ivsCrashTimes.length, 1, 'burst counted more than once');
        h.tick();
        assert.strictEqual(h.reloads, 1);
        assert.strictEqual(h.tick(), false, 'more than one watch was scheduled');
    });
    check('ivs error: the latch re-arms, so a later real failure is still caught', () => {
        // Without this the latch would stick for the life of the worker — and the hard reload does
        // NOT replace the worker (same blob id across reloads in field logs), so one benign error
        // would disable detection for the whole page load and cap the 60s window at one entry.
        const h = harness();
        h.state.lastWorkerPollAt = 1000;
        h.ctl.fire(E);
        h.state.lastWorkerPollAt = 3000;
        h.tick();
        h.ctl.fire(E);
        assert.ok(h.scheduled, 'the second error was swallowed by the latch');
        h.tick();
        assert.strictEqual(h.reloads, 1, 'did not recover after re-arming');
    });
    check('ivs error: three in 60s pauses auto-recovery', () => {
        const h = harness();
        for (let i = 0; i < 3; i++) { h.ctl.fire(E); if (h.scheduled) h.tick(); }
        assert.strictEqual(h.state.ivsCrashTimes.length, 3, 'crashes were not all counted');
        assert.ok(h.logs.some((m) => /auto-recovery paused/.test(m)), 'the cap never engaged');
    });
}

// ============================================================
// Replay (VOD) ad blocking (v68.5.20, PR #265)
// ============================================================
// The safety property is that LIVE pages are untouched, so that is what most of these pin.
function vodAdBlocking() {
    console.log('--- replay (VOD) ad blocking ---');
    // In all eight scripts since vaft 68.5.141 / video-swap-new 1.115 / strip 1.21 (vaft only before),
    // byte-identical, and on the embedded player (player.twitch.tv/?video=v<id>) as well.
    const FILES = VAFT.concat(['video-swap-new/video-swap-new.user.js', 'video-swap-new/video-swap-new-ublock-origin.js',
        'video-swap-new/video-swap-new-ublock-origin-testing.js', 'strip/strip.user.js']);
    const VOD = '/videos/123456789';
    const AD = 'https://edge.ads.twitch.tv/decision?bp=midroll';
    for (const file of FILES) {
        check('vod: ' + file + ' blocks replay ad requests only on replay pages and replay embeds', () => {
            const src = read(file);
            assert.strictEqual(extractFunction(file, 'shouldBlockVodAdRequest'), extractFunction(VAFT[0], 'shouldBlockVodAdRequest'), 'identical in every file');
            // VodAdRequestHosts shares its first entry with the CSAI counter where there is one, so both
            // declarations come across.
            const declLines = src.split('\n').filter((l) => /const (VodAdRequestHosts|CsaiAdHost) =/.test(l));
            assert.ok(declLines.some((l) => l.includes('const VodAdRequestHosts =')), 'host list declared');
            const PRELUDE = 'let DisableVodAdBlock = false; let document = { location: {} };'
                + '\nconst logs = [];\nlet vodAdBlockCount = 0;\nconst console = { log: (m) => logs.push(m) };\n' + declLines.join('\n')
                + '\nfunction __setCtx(o) { if ("flag" in o) DisableVodAdBlock = o.flag; if ("url" in o) { const u = new URL(o.url); document.location = { pathname: u.pathname, hostname: u.hostname, search: u.search, href: u.href }; } }'
                + '\nfunction __logs() { return logs; }';
            const { shouldBlockVodAdRequest, __setCtx, __logs } = load(
                [extractFunction(file, 'shouldBlockVodAdRequest')], ['shouldBlockVodAdRequest', '__setCtx', '__logs'], PRELUDE);
            const blocks = (page, url) => { __setCtx({ url: page, flag: false }); return shouldBlockVodAdRequest(url, 'fetch'); };
            const W = 'https://www.twitch.tv';
            // Live must never be affected: the whole safety case for the feature.
            for (const live of [W + '/somechannel', W + '/', W + '/somechannel/clip/FunnyThing', W + '/directory/game/Chess',
                'https://player.twitch.tv/?channel=somechannel&parent=example.com', W + '/?video=v123', 'https://m.twitch.tv/somechannel',
                'https://clips.twitch.tv/embed?clip=Funny&parent=example.com']) {
                assert.strictEqual(blocks(live, AD), false, live);
            }
            // Replay pages, both URL shapes, the mobile site, and the embedded player.
            for (const vod of [W + VOD, W + '/somechannel/v/123456789', 'https://m.twitch.tv/videos/123456789',
                'https://player.twitch.tv/?video=v123456789&parent=example.com', 'https://player.twitch.tv/?collection=abc&video=123456789&parent=x']) {
                assert.strictEqual(blocks(vod, AD), true, vod);
            }
            assert.strictEqual(blocks(W + VOD, 'https://aax.amazon-adsystem.com/e/dtb/bid'), true, 'the amazon ad host');
            assert.strictEqual(blocks(W + VOD, 'https://a.edge.ads.twitch.tv/x'), true, 'an ad-host subdomain');
            // Everything else on a replay page passes through.
            for (const other of ['https://gql.twitch.tv/gql', 'https://usher.ttvnw.net/vod/123.m3u8', 'https://video-edge-x.abs.hls.ttvnw.net/v1/segment/x.ts',
                'https://edge.ads.twitch.tv.evil.example/x', 'https://amazon-adsystem.com.evil.example/x', 'http://[not a url', undefined]) {
                assert.strictEqual(blocks('https://player.twitch.tv/?video=v1', other), false, String(other));
            }
            __setCtx({ url: W + VOD, flag: true });
            assert.strictEqual(shouldBlockVodAdRequest(AD, 'fetch'), false, 'the opt-out disables it');
            __setCtx({ url: W + VOD, flag: false });
            const before = __logs().length;
            for (let i = 0; i < 12; i++) { shouldBlockVodAdRequest(AD, 'fetch'); }
            assert.ok(__logs().length - before <= 2, 'the first block and then every tenth');
            // Both hooks call it, after the CSAI counter where the file has one, so a replay page keeps its tally.
            const fetchAt = src.indexOf("if (shouldBlockVodAdRequest(requestUrl, 'fetch')) {\n                return Promise.reject(new TypeError('Failed to fetch'));");
            const xhrAt = src.indexOf("if (shouldBlockVodAdRequest(url, 'xhr')) {");
            assert.ok(fetchAt > 0 && xhrAt > 0, 'called from the fetch and XHR hooks');
            const csaiFetch = src.indexOf('const csaiUrl = csaiAdRequestUrl(requestUrl);');
            const csaiXhr = src.indexOf('const csaiUrl = csaiAdRequestUrl(url);');
            if (csaiFetch > 0) { assert.ok(csaiFetch < fetchAt && csaiXhr > 0 && csaiXhr < xhrAt, 'after the CSAI counter'); }
            assert.ok(src.includes("localStorage.getItem('twitchAdSolutions_disableVodAdBlock')"), 'the opt-out is read');
        });
    }
}

// ============================================================
// Backup candidate platform suffix (testing scripts only, v691)
// ============================================================
// vaft had `platform` hardcoded to 'web' for every candidate except autoplay, so its whole
// Source tier shared one platform — and parallel captures by chardido/twizen-adblock found every
// web form receives the stitched break while site/ps4 stayed clean at full quality. The suffix
// lets a candidate carry its own platform. Release is deliberately unchanged, which these assert.
function candidatePlatform() {
    console.log('--- backup candidate platform suffix (testing only) ---');
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    const RELEASE = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
    // Promoted to release in v68.5.23: all four files carry the apparatus, so the checks that
    // used to require its ABSENCE from release now run over every file instead.
    for (const f of RELEASE.concat(TESTING)) {
        check('platform: ' + f + ' carries the candidate and parses its suffix', () => {
            const src = read(f);
            // site-PS4 was removed in 68.5.117 (ads on two prerolls); site-IOS still uses the suffix.
            assert.ok(!src.includes("'site-PS4',"), 'site-PS4 is back in the list');
            assert.ok(src.includes("'site-IOS',//Source, platform ios"), 'candidate missing');
            assert.ok(src.includes('platform: platform'), 'platform not taken from the parsed value');
        });
        const PRELUDE = 'let __body = null;\nlet BackupTokensSignedOut = false;\nfunction gqlRequest(b) { __body = b; return Promise.resolve({}); }'
            + '\nfunction __vars() { return __body && __body.variables; }';
        const { getAccessToken, parseBackupCandidate, __vars } = load(
            [extractFunction(f, 'parseBackupCandidate'), extractFunction(f, 'getAccessToken')],
            ['getAccessToken', 'parseBackupCandidate', '__vars'], PRELUDE);
        check('platform: the usher player_type is set only for a suffixed candidate', () => {
            const src = read(f);
            // Both halves of twizen's recipe: the token's playerType and the usher param agree.
            assert.ok(src.includes('const usherCandidate = parseBackupCandidate(realPlayerType);'),
                'usher URL does not parse the candidate');
            assert.ok(src.includes("if (usherCandidate.hasPlatformSuffix) {\n                                    urlInfo.searchParams.set('player_type', usherCandidate.playerType);"),
                'usher player_type is not gated on the suffix');
            assert.ok(src.includes('${parseBackupCandidate.toString()}'), 'parser not serialized into the worker blob');
        });
        check('platform: hasPlatformSuffix only reports a real suffix', () => {
            assert.strictEqual(parseBackupCandidate('site-PS4').hasPlatformSuffix, true);
            assert.strictEqual(parseBackupCandidate('site').hasPlatformSuffix, false);
            assert.strictEqual(parseBackupCandidate('autoplay').hasPlatformSuffix, false);
            assert.strictEqual(parseBackupCandidate('picture-by-picture').hasPlatformSuffix, false);
            assert.strictEqual(parseBackupCandidate('site-CACHED').hasPlatformSuffix, false);
            // Defensive: a missing candidate must not throw inside the worker's fetch path.
            assert.strictEqual(parseBackupCandidate(undefined).playerType, '');
            assert.strictEqual(parseBackupCandidate(undefined).hasPlatformSuffix, false);
        });
        const vars = (candidate) => { getAccessToken('somechannel', candidate); return __vars(); };
        const cases = [
            ['site', 'site', 'web', 'plain candidate keeps web'],
            ['popout', 'popout', 'web', 'popout keeps web'],
            ['mobile_web', 'mobile_web', 'web', 'an underscore is not a suffix'],
            ['autoplay', 'autoplay', 'android', 'autoplay still maps to android'],
            ['site-PS4', 'site', 'ps4', 'the suffix is split off and lowercased'],
            ['site-ps5', 'site', 'ps5', 'ps5 is accepted too'],
            // Must not mangle a playerType that simply contains dashes, nor the '-CACHED'
            // marker (which the caller strips before this point, but be sure it is inert).
            ['picture-by-picture', 'picture-by-picture', 'web', 'dashes in a real playerType survive'],
            ['site-CACHED', 'site-CACHED', 'web', 'an unknown suffix is left alone'],
        ];
        for (const [candidate, wantType, wantPlatform, label] of cases) {
            check('platform: ' + label + ' (' + candidate + ')', () => {
                const v = vars(candidate);
                assert.strictEqual(v.playerType, wantType);
                assert.strictEqual(v.platform, wantPlatform);
                assert.strictEqual(v.login, 'somechannel');
                assert.strictEqual(v.isLive, true);
            });
        }
    }
}

// ============================================================
// Backup playlist URI absolutization (testing only, v693)
// ============================================================
// The safety claim is that this is a NO-OP on everything Twitch serves today, so most of these
// assert byte-identity rather than behaviour. The hazard it must never cause is re-encoding a
// working signed URL.
function playlistUris() {
    console.log('--- backup playlist URI absolutization (testing only) ---');
    // Promoted to release in v68.5.22, so every vaft file must now carry it — and carry the
    // SAME text, since the scheme guard is the whole safety argument.
    const ALL = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js',
                 'vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'].concat(VSN);
    check('uris: video-swap-new wraps all three of its foreign-playlist sites', () => {
        // It has one vaft does not: it serves a BACKUP MASTER to the player, so that master's
        // own usher URL has to be remembered to serve as the base.
        for (const f of VSN) {
            const src = read(f);
            assert.ok(src.includes('absolutizePlaylistUris(await streamM3u8Response.text(), streamM3u8Url)'),
                f + ': a media-playlist site is unwrapped');
            assert.strictEqual((src.match(/absolutizePlaylistUris\(await streamM3u8Response\.text\(\), streamM3u8Url\)/g) || []).length, 2,
                f + ': expected both media sites wrapped');
            assert.ok(src.includes('BackupEncodingsUrl: null,'), f + ': base not declared in createStreamInfo');
            assert.ok(src.includes('streamInfo.BackupEncodingsUrl = urlInfo.href;'), f + ': base never stored');
            assert.ok(src.includes("const servedBase = streamInfo.BackupEncodings ? (streamInfo.BackupEncodingsUrl || '') : '';"),
                f + ': the served master does not pick its base per branch');
            // The primary's own master must NOT be rewritten — the player resolves it against
            // this very request, so a rewrite could only introduce a difference.
            assert.ok(!/absolutizePlaylistUris\(streamInfo\.Encodings/.test(src), f + ': rewrites the primary master');
        }
    });
    check('uris: the helper is identical in all seven files that carry it', () => {
        const first = extractFunction(ALL[0], 'absolutizePlaylistUris');
        assert.ok(/return uri;/.test(first), 'scheme guard missing from the shipped helper');
        for (const f of ALL) {
            assert.strictEqual(extractFunction(f, 'absolutizePlaylistUris'), first, f + ' differs');
        }
    });
    const BASE = 'https://video-weaver.lhr03.hls.ttvnw.net/v1/playlist/CsYFabc123.m3u8';
    for (const f of ALL) {
        const { absolutizePlaylistUris: abs } = load([extractFunction(f, 'absolutizePlaylistUris')],
            ['absolutizePlaylistUris'], 'const console = { log: () => {} };');
        check('uris: ' + f + ' serializes the helper into the worker blob', () =>
            assert.ok(read(f).includes('${absolutizePlaylistUris.toString()}'), 'not in the blob list'));

        // The real shape: absolute segment URLs carrying long signed tokens and query strings.
        const real = [
            '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:12345',
            '#EXT-X-MAP:URI="https://video-edge-1.abs.hls.ttvnw.net/v1/init/aB%2FcD-eF_gH.mp4?token=x%3Dy&sig=9f8e"',
            '#EXTINF:2.000,live',
            'https://video-edge-1.abs.hls.ttvnw.net/v1/segment/Cv8B-aB%2FcD_eF.ts?token=abc%3D%3D&sig=deadbeef&acl=%2F%2A',
            '#EXTINF:2.000,live',
            'https://video-edge-1.abs.hls.ttvnw.net/v1/segment/Cv8B-iJ%2FkL_mN.ts?token=def%3D%3D&sig=cafebabe',
            '',
        ].join('\n');
        check('uris: an all-absolute playlist comes back byte-identical', () => {
            const out = abs(real, BASE);
            assert.strictEqual(out, real, 'rewrote a playlist that needed no rewriting');
        });
        check('uris: a signed URL is never re-encoded', () => {
            // new URL(x).href would normalise %2F / %3D / %2A here; the scheme guard must prevent
            // the URL from ever being parsed at all.
            const one = '#EXTINF:2.000,live\nhttps://h/v1/segment/a%2Fb.ts?t=%3D%3D&acl=%2F%2A\n';
            assert.strictEqual(abs(one, BASE), one);
        });
        check('uris: a relative segment URI is resolved against the backup base', () => {
            const out = abs('#EXTINF:2.000,live\nsegment/x.ts\n', BASE);
            assert.ok(out.includes('https://video-weaver.lhr03.hls.ttvnw.net/v1/playlist/segment/x.ts'), out);
        });
        check('uris: a relative EXT-X-MAP URI is resolved', () => {
            const out = abs('#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.000,live\nhttps://h/s.ts\n', BASE);
            assert.ok(out.includes('URI="https://video-weaver.lhr03.hls.ttvnw.net/v1/playlist/init.mp4"'), out);
            assert.ok(out.includes('https://h/s.ts'), 'absolute segment was altered');
        });
        check('uris: a protocol-relative URI takes the base scheme', () => {
            const out = abs('#EXTINF:2.000,live\n//cdn.example/s.ts\n', BASE);
            assert.ok(out.includes('https://cdn.example/s.ts'), out);
        });
        check('uris: tags without a URI attribute are untouched', () => {
            const t = '#EXT-X-DATERANGE:ID="x",CLASS="twitch-stitched-ad"\n#EXT-X-DISCONTINUITY\n#EXTINF:2.000,live\nhttps://h/s.ts\n';
            assert.strictEqual(abs(t, BASE), t);
        });
        check('uris: missing base or empty text is identity', () => {
            assert.strictEqual(abs(real, ''), real);
            assert.strictEqual(abs(real, undefined), real);
            assert.strictEqual(abs('', BASE), '');
            assert.strictEqual(abs(null, BASE), null);
        });
        check('uris: an unparseable relative URI is left alone rather than throwing', () => {
            const t = '#EXTINF:2.000,live\n%%not a uri%%\n';
            assert.doesNotThrow(() => abs(t, BASE));
        });
    }
}

// ============================================================
// Backup variant selection by VIDEO group name (testing only, v694)
// ============================================================
// The risk is twofold: changing the pick where it used to be right, and letting a name match buy
// a cross-codec-family variant (the error-4000 splice the tiering exists to prevent). Both pinned.
function variantNameMatch() {
    console.log('--- backup variant VIDEO-name matching (testing only) ---');
    // The codec tiering was promoted to release in v68.5.24, so the selector is one
    // implementation again and the inline same-family guard v68.5.23 needed is gone. The
    // behaviour cases below therefore run over all four files, not just the testing pair.
    const SELECTOR_FILES = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js',
                            'vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    check('variant: the selector is one implementation across all four files', () => {
        const first = extractFunction(SELECTOR_FILES[0], 'getStreamUrlForResolution');
        assert.ok(/knownSameFamily/.test(first), 'codec tiering missing from the shipped selector');
        assert.ok(/namedGroupUrl/.test(first), 'VIDEO-name match missing from the shipped selector');
        for (const f of SELECTOR_FILES) {
            assert.strictEqual(extractFunction(f, 'getStreamUrlForResolution'), first, f + ' differs');
        }
        // The bespoke guard release carried for one version must not linger anywhere.
        for (const f of SELECTOR_FILES) {
            assert.ok(!read(f).includes('targetCodecFamily'), f + ' still has the v68.5.23 inline guard');
        }
    });
    check('variant: the per-break codec log flags are declared and reset', () => {
        for (const f of SELECTOR_FILES) {
            const src = read(f);
            assert.ok(src.includes('LoggedCodecMismatchThisBreak: false,'), f + ': mismatch flag not declared');
            assert.ok(src.includes('LoggedCodecUnknownThisBreak: false,'), f + ': unknown flag not declared');
            assert.ok(src.includes('streamInfo.LoggedCodecMismatchThisBreak = false;'), f + ': mismatch flag never reset');
            assert.ok(src.includes('streamInfo.LoggedCodecUnknownThisBreak = false;'), f + ': unknown flag never reset');
            // Testing also counts the SameCodecBackup deferral as a blanked swap poll (715.0.61).
            const call = f.includes('testing') ? 'getStreamUrlForResolution(encodingsM3u8, currentResolution, streamInfo, isEnhanced && !!streamInfo.ModifiedM3U8 && (streamInfo.IsUsingModifiedM3U8 || deferEnhancedReload))'
                : 'getStreamUrlForResolution(encodingsM3u8, currentResolution, streamInfo, isEnhanced && !!streamInfo.ModifiedM3U8 && streamInfo.IsUsingModifiedM3U8)';
            assert.ok(src.includes(call), f + ': call site does not pass streamInfo (the logs can never dedup) or the codec-swap blank flag');
            assert.ok(src.includes('LoggedCodecSwapBlankThisBreak: false,') && src.includes('streamInfo.LoggedCodecSwapBlankThisBreak = false;'), f + ': swap-poll flag not declared or never reset');
        }
    });
    check('variant: on the codec-swap poll the cross-family warning is reworded, once per break, and a later real splice still warns', () => {
        for (const f of SELECTOR_FILES) {
            const logs = [];
            globalThis.__swapPollLogs = logs;
            const fn = load([extractFunction(f, 'videoCodecFamily'), extractFunction(f, 'parseAttributes'), extractFunction(f, 'getStreamUrlForResolution')],
                ['getStreamUrlForResolution'], 'const console = { log: (m) => globalThis.__swapPollLogs.push(m) };');
            const m = '#EXTM3U\n#EXT-X-STREAM-INF:CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=640x360,FRAME-RATE=30.000\nhttps://h/360.m3u8\n';
            const hevc = { Resolution: '2560x1440', FrameRate: '60.000', Codecs: 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2' };
            const si = { LoggedCodecMismatchThisBreak: false, LoggedCodecUnknownThisBreak: false, LoggedCodecSwapBlankThisBreak: false };
            assert.strictEqual(fn.getStreamUrlForResolution(m, hevc, si, true), 'https://h/360.m3u8', 'same pick as without the flag');
            fn.getStreamUrlForResolution(m, hevc, si, true);
            assert.deepStrictEqual(logs, ['[AD DEBUG] Backup selection: no hevc variant in backup master for 2560x1440 — not used this poll (the player is switching to AVC, so this playlist is blanked)'], f);
            assert.strictEqual(si.LoggedCodecMismatchThisBreak, false, 'the real warning stays armed');
            assert.strictEqual(fn.getStreamUrlForResolution(m, hevc, si, false), 'https://h/360.m3u8');
            assert.ok(logs[1] && logs[1].includes('falling back cross-family (error-4000 risk on splice)'), logs.join(' | '));
        }
        delete globalThis.__swapPollLogs;
    });
    for (const f of SELECTOR_FILES) {
        const { getStreamUrlForResolution: pick } = load(
            [extractFunction(f, 'videoCodecFamily'), extractFunction(f, 'parseAttributes'),
             extractFunction(f, 'getStreamUrlForResolution')],
            ['getStreamUrlForResolution'], 'const console = { log: () => {} };');
        const V = (attrs, url) => '#EXT-X-STREAM-INF:' + attrs + '\n' + url;
        const master = (...vs) => '#EXTM3U\n' + vs.join('\n') + '\n';
        const AVC = 'CODECS="avc1.4d402a,mp4a.40.2"';
        const HEVC = 'CODECS="hvc1.2.4.L123.B0,mp4a.40.2"';
        const target = { Resolution: '1920x1080', FrameRate: '60.000', Codecs: 'avc1.4d402a,mp4a.40.2', Video: 'chunked' };
        const si = {};

        check('variant: an exact resolution + frame rate match still wins (unchanged)', () => {
            const m = master(
                V(AVC + ',RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/named-but-smaller.m3u8'),
                V(AVC + ',RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="1080p60"', 'https://h/exact.m3u8'));
            assert.strictEqual(pick(m, target, si), 'https://h/exact.m3u8');
        });
        check('variant: an exact resolution beats a name match when the fps differs', () => {
            const m = master(
                V(AVC + ',RESOLUTION=1920x1080,FRAME-RATE=30.000,VIDEO="1080p30"', 'https://h/same-res.m3u8'),
                V(AVC + ',RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/named.m3u8'));
            assert.strictEqual(pick(m, target, si), 'https://h/same-res.m3u8');
        });
        check('variant: with no exact resolution, the VIDEO name beats closest-by-area', () => {
            // The ps4 case: the backup labels Source at a different resolution, so area-matching
            // would pick the nearer-but-lower rendition and we would misread it as a quality loss.
            const m = master(
                V(AVC + ',RESOLUTION=1600x900,FRAME-RATE=60.000,VIDEO="900p60"', 'https://h/closest-area.m3u8'),
                V(AVC + ',RESOLUTION=2560x1440,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/named-source.m3u8'));
            assert.strictEqual(pick(m, target, si), 'https://h/named-source.m3u8');
        });
        check('variant: a name match can NOT buy a cross-family variant', () => {
            // The safety property: HEVC 'chunked' must lose to a same-family AVC variant, or the
            // splice risks error 4000 — which is what the codec tiering exists to prevent.
            const m = master(
                V(HEVC + ',RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/hevc-named.m3u8'),
                V(AVC + ',RESOLUTION=1280x720,FRAME-RATE=30.000,VIDEO="720p30"', 'https://h/avc-worse.m3u8'));
            assert.strictEqual(pick(m, target, si), 'https://h/avc-worse.m3u8');
        });
        check('variant: no VIDEO group on the current stream falls back to the old behaviour', () => {
            const noGroup = { Resolution: '1920x1080', FrameRate: '60.000', Codecs: target.Codecs, Video: '' };
            const m = master(
                V(AVC + ',RESOLUTION=1600x900,FRAME-RATE=60.000,VIDEO="900p60"', 'https://h/closest-area.m3u8'),
                V(AVC + ',RESOLUTION=2560x1440,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/named-source.m3u8'));
            assert.strictEqual(pick(m, noGroup, si), 'https://h/closest-area.m3u8');
        });
        check('variant: no matching VIDEO group in the backup falls back to closest-by-area', () => {
            const m = master(
                V(AVC + ',RESOLUTION=1600x900,FRAME-RATE=60.000,VIDEO="900p60"', 'https://h/closest-area.m3u8'),
                V(AVC + ',RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p30"', 'https://h/far.m3u8'));
            assert.strictEqual(pick(m, target, si), 'https://h/closest-area.m3u8');
        });
        check('variant: the first matching VIDEO group wins, not the last', () => {
            const m = master(
                V(AVC + ',RESOLUTION=2560x1440,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/first.m3u8'),
                V(AVC + ',RESOLUTION=3840x2160,FRAME-RATE=60.000,VIDEO="chunked"', 'https://h/second.m3u8'));
            assert.strictEqual(pick(m, target, si), 'https://h/first.m3u8');
        });
    }
}

// ============================================================
// Roll-type gate on preroll-only candidates (testing only, v696)
// ============================================================
function prerollOnlyGate() {
    console.log('--- preroll-only candidate gate (testing only) ---');
    for (const f of ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js',
                     'vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js']) {
        const src = read(f);
        check('gate: ' + f + ' has no preroll-only candidate since site-PS4 was removed', () => {
            assert.ok(src.includes("scope.PrerollOnlyBackupPlayerTypes = [];"), 'list missing or changed');
        });
        check('gate: ' + f + ' filters the list out on a midroll only', () => {
            // Keyed on IsMidroll, so a preroll keeps the candidate — the one case it claims.
            assert.ok(src.includes('if (streamInfo.IsMidroll && PrerollOnlyBackupPlayerTypes && PrerollOnlyBackupPlayerTypes.length) {'),
                'gate not keyed on the roll type');
            assert.ok(src.includes('playerTypesToTry.splice(i, 1);'), 'candidate never removed');
        });
        check('gate: ' + f + ' filters AFTER the list is built, before the pin reorder', () => {
            const build = src.indexOf('const playerTypesToTry = PreferLowQualityBackup');
            const gate = src.indexOf('if (streamInfo.IsMidroll && PrerollOnlyBackupPlayerTypes');
            const pin = src.indexOf('if (streamInfo.PinnedBackupPlayerType) {', build);
            assert.ok(build !== -1 && gate > build, 'gate runs before the list exists');
            assert.ok(pin > gate, 'gate runs after the pin reorder, which could reinstate a dropped candidate');
        });
        // The gate must iterate backwards, or splicing shifts the indices under the loop.
        check('gate: ' + f + ' iterates backwards while splicing', () =>
            assert.ok(/for \(let i = playerTypesToTry\.length - 1; i >= 0; i--\)/.test(src), 'forward loop with splice'));
    }
}

asyncChecks.then(() => {
    // Only helpers that were ported verbatim across all four files. Byte-identity is NOT the
    // invariant for the rest: CLAUDE.md describes the pairs as "same logic, different format",
    // the uBlock variants carry trimmed comments and log text, and the testing scripts are
    // allowed to diverge outright. Running this list over parseAttributes or stripAdSegments
    // reports differences that are by design — those two want behavioural tests instead, which
    // need a worker-scope prelude (AdSegmentCache, signifiers, postMessage) and are the obvious
    // next step rather than something to fake here.
    // parseAttributes is back in this list. It was removed on 2026-12-01 after being read as a
    // legitimate release/testing divergence; it was not. The testing copy had lost release's
    // "#TAG:" normalization, so every caller passing a whole STREAM-INF line (two of them) lost
    // the line's FIRST attribute — silently, since the mangled key just never matched a lookup.
    parity(VAFT, ['videoCodecFamily', 'removeClientSideAdSlotMarkers', 'fetchWithTimeout',
                  'getPlayerVideoElement', 'getIndependentVideoAdLabel', 'hasAdTags',
                  'parseAttributes'],
           'the vaft pair + testing pair');
    parity(VSN, ['removeClientSideAdSlotMarkers', 'fetchWithTimeout'], 'the video-swap-new files');
    relayGuard();
    monitorScheduling();
    spoofAndGqlGuards();
    crashBreaker();
    inAdGapSeek();
    ivsErrorHandling();
    vodAdBlocking();
    candidatePlatform();
    playlistUris();
    variantNameMatch();
    prerollOnlyGate();
    for (const f of VAFT.concat(VSN)) { tabFocusResume(f); }
    tabFocusIntent();
    postReloadResume();
    for (const f of VAFT.concat(VSN)) { fetchHook(f); }
    realCapture();
    playlistCapture();
    declaredAdDuration();
    hiddenPageGuards();
    workerBlobClosure();
    workerBlobEvaluates();
    workerBlobVariables();
    streamInfoFieldCounts();
    benchmarkGuard();
    realLongMarker();
    realFullTail();
    breakAnatomy();
    fastAutoplayLogAccuracy();
    csaiHostMatching();
    lowResLineScan();
    allFixtures();
    workerBlobNoWindow();
    realMidroll();
    fixtureTool();
    uboResourceParse();
    realWarn();
    realRotation();
    rotationResumeGuards();
    testingHdBackupTypes();
    breakContextLogs();
    keepAutoQuality();
    backgroundResumeGuard();
    pauseEdgeLog();
    frozenPictureLog();
    ttvab34Diagnostics();
    stallFixMinDuration();
    behindBackupSkipped();
    backupSwitchGap();
    stoppedPlayerReload();
    playerErrorReload();
    switchDiscontinuity();
    avOffsetLog();
    bufferingPauseNotIntent();
    liveSequenceLagRule();
    signedOutBackupTokens();
    playerWarningGate();
    iosCompat();
    realComplete30();
    realTwoAdPod();
    tailReferenceEnd();
    minimalRequestsOrder();
    teardownReadAfterReset();
    restoreOriginalMaster();
    removedSoftReloadOption();
    liveResumeMarker();
    liveMarkerBreakEnd();
    workerInjectionQuoting();
    pinCleanOnly();
    recoveryCacheAge();
    testingHoldMain();
    testingLiveSequenceRenumber();
    adUrlRewrite();
    streamInfoFieldsDeclared();
    bannerWriteGuard();
    bannerLiveUnknown();
    recoveryDiagnostics();
    breakDiagnostics();
    lastResortHold();
    earlyAdRelease();
    earlyReleaseExperiments();
    sameCodecBackup();
    adLadenStallReload();
    stripBannerReconnect();
    pruneKeepsNewest();
    vsnBackupToken();
    stripFetchHook();
    braveFixMatching();
    driftGuard();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});

// Hidden-tab resume guard (#255): testing since v672, release since 68.5.108. Twitch can pause the
// player while the tab is hidden; nothing resumed it until tab focus. The guard block is sliced
// from each shipped file and run with a fake clock and visibility, and must be byte-identical in
// all four vaft files.
function backgroundResumeGuard() {
    const START = '    function playPlayer(target, context) {';
    const END = '    // Poll the player state to detect';
    const blocks = {};
    for (const file of VAFT) {
        check(file + ': hidden-tab resume guard is present and wired to the pause hook', () => {
            const src = read(file);
            const a = src.indexOf(START), b = src.indexOf(END, a);
            assert.ok(a > 0 && b > a, 'guard block not found');
            blocks[file] = src.slice(a, b);
            assert.ok(src.includes('if (isDocumentHidden() && !DisableBackgroundResume) {\n'), 'pause hook does not call the guard');
            assert.ok(/scope\.DisableBackgroundResume = false;/.test(src), 'option not declared');
            assert.ok(src.includes("localStorage.getItem('twitchAdSolutions_disableBackgroundResume')"), 'opt-out not read');
        });
        check(file + ': a hidden-tab pause is resumed, retried, and capped at two chains', () => {
            const block = blocks[file];
            assert.ok(block, 'no block');
            let hidden = true; const timers = []; const logs = [];
            const state = { userPauseIntent: false };
            let buffering = false;
            const fn = new Function('isDocumentHidden', 'playerBufferState', 'setTimeout', 'clearTimeout', 'console', 'isPlayerBufferingPause',
                block + '\n return { scheduleBackgroundResume, backgroundResumeState, clearBackgroundResumeTimers };');
            const g = fn(() => hidden, state, (f, d) => { timers.push({ f, d }); return timers.length; }, () => {}, { log: (m) => logs.push(m) }, () => buffering);
            const video = { paused: true, ended: false, isConnected: true, plays: 0, play() { this.plays++; return Promise.resolve(); } };
            g.scheduleBackgroundResume(video);
            assert.strictEqual(video.plays, 1, 'first chain plays at once');
            assert.deepStrictEqual(timers.map((t) => t.d), [150, 600, 1800, 4000]);
            for (const t of timers) t.f();
            assert.strictEqual(video.plays, 5, 'each retry plays while still paused and hidden');
            hidden = false; timers[0].f();
            assert.strictEqual(video.plays, 5, 'a retry after the tab is visible leaves it to the focus handler');
            hidden = true;
            buffering = true; timers[1].f();
            assert.strictEqual(video.plays, 5, 'a retry while Twitch\'s player is buffering leaves it to resume by itself');
            buffering = false;
            g.scheduleBackgroundResume(video);
            assert.strictEqual(g.backgroundResumeState.chains, 2);
            assert.strictEqual(state.userPauseIntent, false);
            const before = video.plays;
            g.scheduleBackgroundResume(video);
            assert.strictEqual(video.plays, before, 'a third pause in one hidden period is not fought');
            assert.strictEqual(state.userPauseIntent, true, 'a persistent hidden pause is treated as deliberate');
            assert.strictEqual(logs.filter((m) => m.includes('treating as deliberate')).length, 1);
        });
    }
    for (const file of VAFT) {
        check(file + ': giving up cancels the last chain\'s pending retries', () => {
            const block = blocks[file];
            assert.ok(block, 'no block');
            // A timer clock where a cancelled timer really does not fire.
            const timers = new Map(); let nextId = 1;
            const fakeSet = (fn, d) => { const id = nextId++; timers.set(id, { fn, d }); return id; };
            const fakeClear = (id) => { timers.delete(id); };
            const runPending = () => { const due = [...timers.values()]; timers.clear(); for (const t of due) t.fn(); };
            const state = { userPauseIntent: false };
            const g = new Function('isDocumentHidden', 'playerBufferState', 'setTimeout', 'clearTimeout', 'console', 'isPlayerBufferingPause',
                block + '\n return { scheduleBackgroundResume, backgroundResumeState };')(() => true, state, fakeSet, fakeClear, { log: () => {} }, () => false);
            const video = { paused: true, ended: false, isConnected: true, plays: 0, play() { this.plays++; return Promise.resolve(); } };
            g.scheduleBackgroundResume(video);
            runPending();
            g.scheduleBackgroundResume(video);// chain 2: one play now, four retries pending
            const afterChain2 = video.plays;
            assert.strictEqual(timers.size, 4);
            g.scheduleBackgroundResume(video);// the third pause: give up
            assert.strictEqual(timers.size, 0, 'chain 2 retries still pending after giving up');
            runPending();
            assert.strictEqual(video.plays, afterChain2, 'play() was called after giving up');
            assert.strictEqual(state.userPauseIntent, true);
        });
    }
    for (const file of VAFT) {
        check(file + ': a strike expires 60s after the last resume', () => {
            // 68.5.132: two pauses 35s after a break used both strikes; a pause 35 minutes later in the same hidden
            // period was taken for the viewer's and left the stream paused.
            const block = blocks[file];
            assert.ok(block, 'no block');
            let now = 1000000;
            const state = { userPauseIntent: false };
            const logs = [];
            const g = new Function('isDocumentHidden', 'playerBufferState', 'setTimeout', 'clearTimeout', 'console', 'isPlayerBufferingPause', 'Date',
                block + '\n return { scheduleBackgroundResume, backgroundResumeState };')(() => true, state, () => 0, () => {}, { log: (m) => logs.push(String(m)) }, () => false, { now: () => now });
            const video = { paused: true, ended: false, isConnected: true, plays: 0, play() { this.plays++; return Promise.resolve(); } };
            g.scheduleBackgroundResume(video);
            g.scheduleBackgroundResume(video);
            now += 35 * 60000;
            const before = video.plays;
            g.scheduleBackgroundResume(video);
            assert.strictEqual(video.plays, before + 1, 'the late pause is resumed');
            assert.strictEqual(state.userPauseIntent, false);
            assert.ok(/chain 1\/2/.test(logs[logs.length - 1]), logs.join(' | '));
            now += 59000;
            g.scheduleBackgroundResume(video);
            now += 59000;
            g.scheduleBackgroundResume(video);
            assert.strictEqual(state.userPauseIntent, true, 'pauses within 60s of each resume still give up');
        });
    }
    check('hidden-tab resume guard is byte-identical across the four vaft files', () => {
        const vals = VAFT.map((f) => blocks[f]);
        assert.ok(vals.every((v) => v && v === vals[0]));
    });
}

// Pause/play edge log (68.5.109 / 715.0.68): every pause vaft did not cause is logged with the
// visibility, playhead, break context and element identity, and the play that ends it with the
// time paused. Runs the shipped helper, which must be byte-identical in all four vaft files.
function pauseEdgeLog() {
    const START = '    const pauseLogState = {';
    const END = '    function describeDecodeForLog(video) {';
    const blocks = {};
    for (const file of VAFT) {
        check(file + ': pause/play edges are logged from the pause hook', () => {
            const src = read(file);
            const a = src.indexOf(START), b = src.indexOf(END, a);
            assert.ok(a > 0 && b > a, 'helper block not found');
            blocks[file] = src.slice(a, b);
            assert.ok(src.includes("not user intent\n                        }\n                        notePauseEdge(video, 'pause');\n"), 'pause edge must be noted after the own-pause return');
            assert.ok(src.includes("video.addEventListener('play', () => {\n                        notePauseEdge(video, 'play');\n"), 'play edge not noted');
        });
        check(file + ': pause log names visibility, break context and element, then the resume', () => {
            const block = blocks[file];
            assert.ok(block, 'no block');
            let hidden = true, now = 100000; const logs = [];
            const pbs = { inAdBreak: false, adBreakEndedAt: 70000 };
            let buffering = false;
            const fn = new Function('isDocumentHidden', 'playerBufferState', 'playerForMonitoringBuffering', 'console', 'Date', 'isPlayerBufferingPause',
                block + '\n return { notePauseEdge, pauseLogState };');
            const g = fn(() => hidden, pbs, { player: { getState: () => 'Idle' } }, { log: (m) => logs.push(m) }, { now: () => now }, () => buffering);
            const v = { readyState: 4, currentTime: 312.34 };
            g.notePauseEdge(v, 'play');
            assert.strictEqual(logs.length, 0, 'a play with no pause logged is silent');
            g.notePauseEdge(v, 'pause');
            assert.ok(/Video paused, not by vaft \(#1\) — page hidden, readyState 4, playhead 312\.3s, 30\.0s after the last ad break, first element seen, player state Idle/.test(logs[0]), logs[0]);
            now += 12500; hidden = false;
            g.notePauseEdge(v, 'play');
            assert.ok(/Video playing again after 12\.5s paused — page visible/.test(logs[1]), logs[1]);
            buffering = true;
            g.notePauseEdge(v, 'pause');
            assert.ok(/Video paused by Twitch's player while buffering \(#2\)/.test(logs[2]), logs[2]);
            g.notePauseEdge(v, 'play');
            buffering = false;
            pbs.inAdBreak = true;
            g.notePauseEdge({ readyState: 1, currentTime: 0 }, 'pause');
            assert.ok(/during an ad break, new element/.test(logs[4]), logs[4]);
            for (let i = 0; i < 40; i++) { g.notePauseEdge(v, 'pause'); }
            const w = { readyState: 4, currentTime: 1 };
            g.notePauseEdge(w, 'pause');// #44: capped, not printed
            assert.strictEqual(g.pauseLogState.lastEl, w, 'element tracking must follow capped pauses too');
            assert.strictEqual(logs.filter((m) => m.includes('Video paused')).length, 20 + 1, 'first 20, then every 20th');
            g.notePauseEdge(null, 'pause');// never throws
        });
    }
    for (const file of VAFT) {
        check(file + ': the pause probe names who called pause(), or says the browser paused it', () => {
            // 68.5.133: switching tabs paused the stream while Twitch's player still reported Playing.
            const block = blocks[file];
            assert.ok(block, 'no block');
            let now = 5000; const logs = [];
            class FakeMedia {}
            let realCalls = 0;
            FakeMedia.prototype.pause = function () { realCalls++; return 'real'; };
            const make = (Media) => new Function('isDocumentHidden', 'playerBufferState', 'playerForMonitoringBuffering', 'console', 'Date', 'isPlayerBufferingPause', 'HTMLMediaElement', 'maskAsNative',
                block + '\n return { notePauseEdge, pauseCallState, describePauseCaller };')(
                () => true, { inAdBreak: false, adBreakEndedAt: 0 }, null, { log: (m) => logs.push(String(m)) }, { now: () => now }, () => false, Media, (fn) => fn);
            const g = make(FakeMedia);
            assert.strictEqual(g.pauseCallState.installed, true);
            const chrome = 'Error\n    at HTMLVideoElement.<anonymous> (VM12349:5480:40)\n    at e.pause (https://assets.twitch.tv/assets/player-core-variant-b-607b9ae704b88cf0339c.js:1:2345)\n'
                + '    at t.onVisibility (https://assets.twitch.tv/assets/34609-c805adcc696027891f29.js?x=1:1:99)\n    at chrome-extension://abcdefghijklmnop/content.js:10:5';
            assert.strictEqual(g.describePauseCaller(chrome, 'VM12349 (a userscript or eval)'),
                'player-core-variant-b-607b9ae704b88cf0339c.js < 34609-c805adcc696027891f29.js < extension abcdefghijklmnop');
            const firefox = 'pause@moz-extension://1234-abcd/probe.js:3:7\nonHidden@https://assets.twitch.tv/assets/x.js:1:2\n';
            assert.strictEqual(g.describePauseCaller(firefox, ''), 'extension 1234-abcd < x.js');
            assert.strictEqual(g.describePauseCaller('Error\n    at <anonymous>', ''), 'page script (no file in the stack)');
            const v = { readyState: 4, currentTime: 10 };
            assert.strictEqual(FakeMedia.prototype.pause.call(v), 'real', 'the real pause still runs');
            assert.strictEqual(realCalls, 1);
            g.pauseCallState.stack = chrome;// Node's own stack has no URL frames
            g.pauseCallState.own = 'VM12349 (a userscript or eval)';// what the install reads off its own stack in a browser
            g.notePauseEdge(v, 'pause');
            assert.ok(/, pause\(\) called from player-core-variant-b-[0-9a-f]+\.js < /.test(logs[0]), logs[0]);
            now += 5000;
            g.notePauseEdge(v, 'pause');
            assert.ok(/, no pause\(\) call from page script \(the browser paused it\)$/.test(logs[1]), logs[1]);
            const bare = make(undefined);
            assert.strictEqual(bare.pauseCallState.installed, false, 'no HTMLMediaElement: nothing installed, nothing claimed');
            bare.notePauseEdge(v, 'pause');
            assert.ok(!/pause\(\) call/.test(logs[2]), logs[2]);
        });
    }
    check('pause/play edge helper is byte-identical across the four vaft files', () => {
        const vals = VAFT.map((f) => blocks[f]);
        assert.ok(vals.every((v) => v && v === vals[0]));
    });
}

// Frozen-picture log (68.5.109 / 715.0.68): a visible page whose playhead runs with no new frames
// is logged once per freeze, with how long the page had been visible, and its end is logged. The
// baseline is dropped while hidden, since hidden pages decode no video.
function frozenPictureLog() {
    const START = '    const frozenPictureState = {';
    const END = "    // Log-only: every pause of the player's <video>";
    const blocks = {};
    for (const file of VAFT) {
        check(file + ': frozen-picture check runs on every monitor tick', () => {
            const src = read(file);
            const a = src.indexOf(START), b = src.indexOf(END, a);
            assert.ok(a > 0 && b > a, 'helper block not found');
            blocks[file] = src.slice(a, b);
            assert.ok(src.includes("                    });\n                }\n                noteFrozenPicture(video);\n"), 'tick call not found after the intent hook');
        });
        check(file + ': a still picture with a moving playhead is logged, then its end', () => {
            const block = blocks[file];
            assert.ok(block, 'no block');
            let hidden = true, now = 1000000; const logs = [];
            const pbs = { inAdBreak: false, adBreakEndedAt: now - 60000 };
            const fn = new Function('isDocumentHidden', 'playerBufferState', 'describeDecodeForLog', 'console', 'Date',
                block + '\n return { noteFrozenPicture };');
            const g = fn(() => hidden, pbs, () => 'decode ok', { log: (m) => logs.push(m) }, { now: () => now });
            let frames = 100;
            const v = { currentTime: 10, readyState: 4, paused: false, ended: false, videoHeight: 936,
                        getVideoPlaybackQuality: () => ({ totalVideoFrames: frames }) };
            const tick = (dt, df) => { now += 1000; v.currentTime += dt; frames += df; g.noteFrozenPicture(v); };
            tick(1, 0); tick(1, 0);// hidden: no decode, nothing logged
            assert.strictEqual(logs.length, 0, 'a hidden page must not be reported');
            hidden = false;
            tick(1, 0);// first visible tick only takes a baseline
            assert.strictEqual(logs.length, 0, 'the hidden span must not be compared');
            tick(1, 0);
            assert.strictEqual(logs.length, 1, 'one second of playhead with no frames is a freeze');
            assert.ok(/Picture frozen \(#1\) — playhead ran 1\.0s with no new frames, page visible 1\.0s since it was last hidden \(began 1\.0s after the page became visible: likely the browser restarting video decoding, not a stream fault\), 6[0-9]\.0s after the last ad break, readyState 4, 936p, decode ok/.test(logs[0]), logs[0]);
            tick(1, 0);
            assert.strictEqual(logs.length, 1, 'one line per freeze');
            tick(1, 30);
            assert.ok(/Picture moving again after 2\.0s frozen \(playhead ran 2\.0s meanwhile\), page visible 3\.0s, a freeze that began as the page became visible$/.test(logs[1]), logs[1]);
            // A seek moves the playhead several seconds in one tick: not frozen playback.
            const n0 = logs.length;
            tick(1, 30); tick(8, 0); tick(1, 30);
            assert.strictEqual(logs.length, n0, 'a seek with no frame yet must not be reported as a freeze');
            tick(0, 0); tick(0, 0);// a stall (playhead still too) is not a frozen picture
            assert.strictEqual(logs.length, 2);
            v.paused = true; tick(1, 0); tick(1, 0);
            assert.strictEqual(logs.length, 2, 'a paused element is not a frozen picture');
            v.paused = false; tick(1, 30);
            for (let i = 0; i < 30; i++) { tick(1, 0); tick(1, 0); tick(1, 30); }
            assert.strictEqual(logs.filter((m) => m.includes('Picture frozen')).length, 10 + 2, 'first 10, then every 10th');
            // A freeze cut short by the page going hidden ends silently and is reported afresh.
            tick(1, 0); tick(1, 0);
            const before = logs.length;
            hidden = true; tick(1, 0); hidden = false; tick(1, 0); tick(1, 30);
            assert.ok(!logs.slice(before).some((m) => m.includes('moving again')), 'no moving-again line for a freeze the hide ended');
            g.noteFrozenPicture(null);
            g.noteFrozenPicture({});// never throws
        });
        check(file + ': a freeze just after the page becomes visible is labelled; later or never-hidden ones are not', () => {
            const block = blocks[file];
            assert.ok(block, 'no block');
            const TAG = 'likely the browser restarting video decoding';
            const run = (startHidden, visibleTicksBefore) => {
                let hidden = startHidden, now = 1000000; const logs = [];
                const fn = new Function('isDocumentHidden', 'playerBufferState', 'describeDecodeForLog', 'console', 'Date',
                    block + '\n return { noteFrozenPicture };');
                const g = fn(() => hidden, { inAdBreak: false, adBreakEndedAt: 0 }, () => 'decode ok', { log: (m) => logs.push(m) }, { now: () => now });
                let frames = 100;
                const v = { currentTime: 10, readyState: 4, paused: false, ended: false, videoHeight: 1080,
                            getVideoPlaybackQuality: () => ({ totalVideoFrames: frames }) };
                const tick = (dt, df) => { now += 1000; v.currentTime += dt; frames += df; g.noteFrozenPicture(v); };
                tick(1, 0);
                hidden = false;
                for (let i = 0; i < visibleTicksBefore; i++) { tick(1, 30); }
                tick(1, 0); tick(1, 0); tick(1, 30);
                return logs;
            };
            const soon = run(true, 0);
            assert.ok(soon[0].includes(TAG) && soon[0].includes('(began 1.0s after'), soon[0]);
            assert.ok(soon[1].endsWith('a freeze that began as the page became visible'), soon[1]);
            const at4 = run(true, 4);// first seen 4s after the return: inside the window
            assert.ok(at4[0].includes('(began 4.0s after'), at4[0]);
            const later = run(true, 5);// first seen 5s after the return: outside it
            assert.ok(later.length === 2 && !later[0].includes(TAG) && !later[1].includes('began as the page'), later.join(' | '));
            const never = run(false, 0);// never hidden: page load, not a return
            assert.ok(never.length === 2 && !never[0].includes(TAG), never.join(' | '));
        });
    }
    check('frozen-picture helper is byte-identical across the four vaft files', () => {
        const vals = VAFT.map((f) => blocks[f]);
        assert.ok(vals.every((v) => v && v === vals[0]));
    });
}

// logAvOffset (log-only): the playhead, which follows the sound, minus the presented frame's own timestamp
// from requestVideoFrameCallback, as the median of up to 12 frames. Added for a 2026-12-07 report of audio
// out of sync after breaks whose end-of-break reload was skipped.
function avOffsetLog() {
    const START = "    // Log-only: how far the picture on screen is from the playhead";
    const END = "    // A recovery action logs what it tried";
    const blocks = {};
    for (const file of VAFT) {
        check(file + ': A/V offset log measures picture against sound', () => {
            const src = read(file);
            const a = src.indexOf(START), b = src.indexOf(END, a);
            assert.ok(a > 0 && b > a, 'helper block not found');
            blocks[file] = src.slice(a, b);
            const make = (o = {}) => {
                const logs = [], timers = [];
                let hidden = !!o.hidden;
                const v = o.v === null ? null : Object.assign({ currentTime: 50, paused: false, readyState: 4, videoHeight: 1080 }, o.v || {});
                const pending = [];
                if (v && !o.noRvfc) { v.requestVideoFrameCallback = (cb) => { pending.push(cb); }; }
                const win = {};
                const g = new Function('getPlayerVideoElement', 'isDocumentHidden', 'console', 'setTimeout', 'window', blocks[file] + '\nreturn { logAvOffset, tasAvCheck: window.tasAvCheck };')(
                    () => v, () => hidden, { log: (m) => logs.push(m) }, (fn, ms) => timers.push([fn, ms]), win);
                // Deliver n frames whose timestamps trail the playhead by lag (+ a little jitter).
                const frames = (n, lag) => {
                    for (let i = 0; i < n && pending.length; i++) {
                        v.currentTime += 1 / 60;
                        pending.shift()(0, { mediaTime: v.currentTime - lag - (i % 3) * 0.004 });
                    }
                };
                return { g, logs, timers, frames, v, pending };
            };
            let r = make();
            r.g.logAvOffset('t');
            r.frames(20, 0.01);
            assert.strictEqual(r.logs.length, 1);
            assert.ok(/^\[AD DEBUG\] A\/V check \(t\): picture in step with the sound \(median of 12 frames, spread 0\.008s\), 1080p$/.test(r.logs[0]), r.logs[0]);
            assert.strictEqual(r.pending.length, 0, 'stops asking for frames after 12');
            r.timers[0][0]();
            assert.strictEqual(r.logs.length, 1, 'the timeout after a finished sample prints nothing');
            r = make(); r.g.logAvOffset('t'); r.frames(12, 0.8);
            assert.ok(r.logs[0].includes('picture 0.80s behind the sound'), r.logs[0]);
            r = make(); r.g.logAvOffset('t'); r.frames(12, -0.5);
            assert.ok(r.logs[0].includes('picture 0.50s ahead of the sound') || r.logs[0].includes('picture 0.49s ahead of the sound'), r.logs[0]);
            r = make(); r.g.logAvOffset('t'); r.frames(2, 0); r.timers[0][0]();
            assert.ok(r.logs[0].includes('only 2 frame(s) presented in 1.5s'), r.logs[0]);
            r = make(); r.g.logAvOffset('t', 16000);
            assert.deepStrictEqual([r.logs.length, r.pending.length, r.timers[0][1]], [0, 0, 16000], 'a delay defers the whole check');
            r.timers[0][0](); r.frames(12, 0);
            assert.ok(r.logs[0].includes('in step'), r.logs.join(' | '));
            r = make({ hidden: true }); r.g.logAvOffset('t');
            assert.ok(r.logs[0].includes('page hidden') && r.pending.length === 0, r.logs[0]);
            r = make({ v: { paused: true } }); r.g.logAvOffset('t');
            assert.ok(r.logs[0].includes('(paused)'), r.logs[0]);
            r = make({ v: null }); r.g.logAvOffset('t');
            assert.ok(r.logs[0].includes('no player video element'), r.logs[0]);
            r = make({ noRvfc: true }); r.g.logAvOffset('t'); r.g.logAvOffset('t');
            assert.strictEqual(r.logs.length, 1, 'unsupported is said once');
            assert.ok(r.logs[0].includes('no requestVideoFrameCallback'), r.logs[0]);
            r = make();
            assert.ok(r.g.tasAvCheck().includes('within 1.5s'), 'the console command says what to expect');
            r.frames(12, 0);
            assert.ok(r.logs[0].startsWith('[AD DEBUG] A/V check (on demand): picture in step'), r.logs[0]);
            r = make(); r.v.requestVideoFrameCallback = () => { throw new Error('x'); };
            r.g.logAvOffset('t');// never throws
        });
    }
    check('A/V offset helper is byte-identical across the four vaft files', () => {
        const vals = VAFT.map((f) => blocks[f]);
        assert.ok(vals.every((v) => v && v === vals[0]));
    });
}

// TWITCH-LIVE-SEQUENCE trails MEDIA-SEQUENCE by a lag that grows across a break by
// ceil(ad segments - ad seconds / 2) when the held ad block is released in one step, not by the pod's ad count: each ad ends on a short segment, so
// the ad block holds more segments than its length in 2s steps. A 2026-12-07 pod of two 15.2s ads
// grew it by 1 where the ad-count reading said 2. Nothing reads the field; this pins the observed
// rule on every capture that runs through its whole break, and any other capture whose lag changes
// must be named below with its reason, so a new one surfaces.
function liveSequenceLagRule() {
    const RULE = ['midroll-complete30-2026-12-02.json',
        'midroll-rotation-2026-12-03.json', 'midroll-2adpod-2026-12-03.json', 'midroll-warn-2026-12-03.json'];
    const EXEMPT = {
        'midroll-pageopen-2026-12-03.json': 'two playlist sessions; the second opens on its own preroll',
        'midroll-pageopen2-2026-12-03.json': 'session starts at MEDIA-SEQUENCE 0 with no lag before the break',
        'midroll-fulltail-2026-12-02.json': 'ad block ages out a segment per poll instead of one release; lag reads 1 for 5 polls, then 0 again',
    };
    const headerLag = (t) => {
        const cut = t.indexOf('#EXTINF');
        const head = cut === -1 ? t : t.slice(0, cut);
        const ls = head.match(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/);
        const ms = t.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
        return ls && ms ? Number(ms[1]) - Number(ls[1]) : null;
    };
    const fs = require('fs');
    const files = fs.readdirSync(__dirname + '/fixtures').filter((f) => f.endsWith('.json'));
    for (const f of files) {
        check('live-sequence lag: ' + f, () => {
            const polls = JSON.parse(read('tests/fixtures/' + f)).mediaPolls || [];
            const lags = polls.map(headerLag).filter((x) => x !== null);
            const changed = lags.length > 1 && lags[0] !== lags[lags.length - 1];
            if (f === 'midroll-fulltail-2026-12-02.json') {
                assert.deepStrictEqual([lags[0], Math.max(...lags), lags[lags.length - 1]], [0, 1, 0], 'fulltail: lag rises to 1 and returns to 0');
            }
            if (!RULE.includes(f)) {
                assert.ok(!changed || EXEMPT[f], f + ': lag changes from ' + lags[0] + ' to ' + lags[lags.length - 1]
                    + '; add it to RULE if it runs through its whole break, or to EXEMPT with the reason');
                return;
            }
            assert.ok(changed, f + ': expected the lag to grow across the break');
            const adStarts = new Map();
            const adSegs = new Set();
            for (const t of polls) {
                for (const m of t.matchAll(/CLASS="twitch-stitched-ad",START-DATE="([^"]+)",DURATION=([\d.]+)/g)) { adStarts.set(m[1], Number(m[2])); }
                const L = t.split('\n');
                let pdt = '';
                for (const line of L) {
                    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { pdt = line; }
                    else if (line.startsWith('#EXTINF:') && !/,live$/.test(line)) { adSegs.add(pdt); }
                }
            }
            const adSecs = [...adStarts.values()].reduce((a, b) => a + b, 0);
            const expected = Math.ceil(adSegs.size - adSecs / 2);
            assert.strictEqual(lags[lags.length - 1] - lags[0], expected,
                f + ': ' + adSegs.size + ' ad segments, ' + adSecs.toFixed(3) + 's of ads');
        });
    }
}

// Twitch's player pauses its own <video> while buffering (2026-12-07 scan: 16s, player state
// 'Buffering', element paused at readyState 2). Recorded as userPauseIntent, it switched off the
// wedge check, loading-circle reload and auto-resume. The player's own isPaused() === false tells it
// apart from a user pausing during a stall, which must still count.
function bufferingPauseNotIntent() {
    for (const file of VAFT) {
        check(file + ': a buffering pause by Twitch\'s player is not recorded as user intent', () => {
            const src = read(file);
            const fn = new Function('playerForMonitoringBuffering', extractFunction(file, 'isPlayerBufferingPause') + '\n return isPlayerBufferingPause;');
            const mk = (state, paused) => fn({ player: { getState: () => state, isPaused: () => paused } });
            assert.strictEqual(mk('Buffering', false)(), true, 'player buffering and still wanting to play');
            assert.strictEqual(mk('Buffering', true)(), false, 'a user pause during a stall must still count');
            assert.strictEqual(mk('Idle', false)(), false);
            assert.strictEqual(mk('Playing', false)(), false);
            assert.strictEqual(fn(null)(), false, 'no player found');
            assert.strictEqual(fn({ player: { getState: () => { throw new Error('x'); }, isPaused: () => false } })(), false, 'never throws');
            // The check sits after the own-pause return and BEFORE the hidden-tab branch (68.5.121): a buffering pause
            // in a hidden tab must neither start a resume chain nor use a strike, and must not set the intent.
            const hook = src.slice(src.indexOf("notePauseEdge(video, 'pause');"), src.indexOf('playerBufferState.userPauseIntent = true;\n', src.indexOf("notePauseEdge(video, 'pause');")));
            const buf = hook.indexOf('if (isPlayerBufferingPause()) {'), hid = hook.indexOf('if (isDocumentHidden() && !DisableBackgroundResume) {');
            assert.ok(buf > 0 && hid > buf, 'the buffering return must come before the hidden-tab branch');
            assert.ok(/if \(isPlayerBufferingPause\(\)\) \{[^}]*return;\s*\}/.test(hook), 'the buffering branch must return');
        });
    }
    check('isPlayerBufferingPause is byte-identical across the four vaft files', () => {
        const vals = VAFT.map((f) => extractFunction(f, 'isPlayerBufferingPause'));
        assert.ok(vals.every((v) => v === vals[0]));
    });
}

// Signed-out backup tokens (opt-in; testing 715.0.71, release 68.5.124): jackboykin/changeover b71972f,
// #338, #370 (vaft sent backup tokens without the login by accident until 68.5.29). Backup
// token requests drop the login, integrity token AND the page's Client-Session-Id (changeover keeps
// that one), and send their own random device ID. The ad-tracking events stay signed in. Runs the
// shipped gqlRequest and captures the headers it hands the main thread.
function signedOutBackupTokens() {
    const FILES = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js', 'vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    check('signed-out backup tokens: noteSignedOutBackupFailure is byte-identical in all four vaft files', () => {
        const texts = FILES.map((f) => extractFunction(f, 'noteSignedOutBackupFailure'));
        for (let i = 1; i < texts.length; i++) assert.strictEqual(texts[i], texts[0], FILES[i]);
    });
    check('signed-out backup tokens: gqlRequest is byte-identical in all four vaft files', () => {
        const texts = FILES.map((f) => extractFunction(f, 'gqlRequest'));
        for (let i = 1; i < texts.length; i++) assert.strictEqual(texts[i], texts[0], FILES[i]);
    });
    for (const file of FILES) {
        check(file + ': signed-out backup tokens send no login, integrity or session headers', () => {
            const fn = new Function('postMessage', extractFunction(file, 'gqlRequest')
                + `\nlet pendingFetchRequests = new Map(); let ClientID = 'cid'; let GQLDeviceID = 'page-device';
                let AuthorizationHeader = 'OAuth secret'; let ClientIntegrityHeader = 'integrity'; let ClientVersion = 'v1';
                let ClientSession = 'page-session'; let SignedOutDeviceID = null;
                return { gqlRequest, sod: () => SignedOutDeviceID };`);
            const sent = [];
            const g = fn((m) => sent.push(m.value.options.headers));
            g.gqlRequest({});
            assert.deepStrictEqual(sent[0], { 'Client-ID': 'cid', 'X-Device-Id': 'page-device', 'Authorization': 'OAuth secret',
                'Client-Integrity': 'integrity', 'Client-Version': 'v1', 'Client-Session-Id': 'page-session' }, 'signed in is unchanged');
            g.gqlRequest({}, true);
            g.gqlRequest({}, true);
            assert.deepStrictEqual(Object.keys(sent[1]).sort(), ['Client-ID', 'Client-Version', 'X-Device-Id']);
            assert.ok(/^[a-z0-9]{32}$/.test(sent[1]['X-Device-Id']), 'a random 32-character device ID');
            assert.notStrictEqual(sent[1]['X-Device-Id'], 'page-device', 'never the page\'s own device ID');
            assert.strictEqual(sent[2]['X-Device-Id'], sent[1]['X-Device-Id'], 'kept for the worker\'s lifetime');
        });
        check(file + ': 3 backup types refused signed out in a row switch the stream to signed-in backup tokens, once, and a fetched playlist resets the count', () => {
            const note = new Function(extractFunction(file, 'noteSignedOutBackupFailure') + '\nreturn noteSignedOutBackupFailure;')();
            const logs = [];
            const realLog = console.log; console.log = (m) => logs.push(String(m));
            try {
                const si = { SignedOutRefusedTypes: new Set(), SignedInBackupFallback: false, FailedBackupPlayerTypes: new Map([['site', 1], ['embed', 2]]) };
                assert.strictEqual(note(si, 'site', 'no token'), false);
                assert.strictEqual(note(si, 'site', 'no token'), false, 'the same type again');
                assert.strictEqual(note(si, 'embed', 'no token'), false);
                assert.strictEqual(note(si, 'embed', 'no token'), false);
                assert.strictEqual(si.SignedInBackupFallback, false, 'one or two flaky types never switch');
                assert.strictEqual(note(si, 'popout', 'usher HTTP 403'), true);
                assert.strictEqual(si.SignedInBackupFallback, true);
                assert.strictEqual(si.FailedBackupPlayerTypes.size, 0, 'refused types are retried at once');
                assert.strictEqual(note(si, 'autoplay', 'again'), false, 'switches once');
                assert.strictEqual(logs.length, 1, logs.join(' | '));
                assert.ok(/refused for 3 backup types in a row on this channel \(site, embed, popout; last: usher HTTP 403\) — requesting its backups signed in from now on/.test(logs[0]), logs[0]);
            } finally { console.log = realLog; }
            const src = extractFunction(file, 'processM3U8');
            assert.ok(src.includes("if (backupSignedOut) { noteSignedOutBackupFailure(streamInfo, realPlayerType, 'no token'); }\n                                    continue;"), 'a missing token counts');
            assert.ok(src.includes("if (backupSignedOut && encodingsM3u8Response.status >= 400 && encodingsM3u8Response.status < 500) {\n                                        noteSignedOutBackupFailure("), 'usher 4xx counts, 5xx does not');
            assert.ok(src.includes('streamInfo.LoggedTokenFailureStreak = false;\n                                    if (backupSignedOut) { streamInfo.SignedOutRefusedTypes.clear(); }'), 'a fetched playlist list resets the count');
            assert.ok(read(file).includes('${noteSignedOutBackupFailure.toString()}'), 'serialized into the worker blob');
        });
        check(file + ': every backup gets its own play_session_id, signed in or out; absent from the page, it is not added', () => {
            const src = extractFunction(file, 'processM3U8');
            const a = src.indexOf("if (urlInfo.searchParams.has('play_session_id')) {");
            assert.ok(a > 0, 'block not found');
            let depth = 0, end = -1;
            for (let i = a; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } } }
            const run = (url, signedOut) => { const u = new URL(url); new Function('urlInfo', 'backupSignedOut', src.slice(a, end))(u, signedOut); return u; };
            const page = 'https://usher.ttvnw.net/api/v2/channel/hls/x.m3u8?p=1&play_session_id=' + 'a'.repeat(32) + '&player_backend=mediaplayer';
            const out = run(page, true);
            assert.ok(/^[0-9a-f]{32}$/.test(out.searchParams.get('play_session_id')), out.href);
            assert.notStrictEqual(out.searchParams.get('play_session_id'), 'a'.repeat(32));
            assert.strictEqual(out.searchParams.get('p'), '1');
            assert.notStrictEqual(run(page, true).searchParams.get('play_session_id'), out.searchParams.get('play_session_id'), 'a new one per backup');
            assert.ok(/^[0-9a-f]{32}$/.test(run(page, false).searchParams.get('play_session_id')) && run(page, false).searchParams.get('play_session_id') !== 'a'.repeat(32), 'signed in too (68.5.140)');
            assert.strictEqual(run('https://usher.ttvnw.net/x.m3u8?p=1', true).searchParams.has('play_session_id'), false, 'never added');
        });
        check(file + ': only backup tokens go signed out, on by default (68.5.126), off only by the exact string false, and injected', () => {
            const src = read(file);
            assert.ok(src.includes('scope.BackupTokensSignedOut = true;'), 'default on');
            assert.ok(src.includes('return gqlRequest(body, signedOut === true);'), 'getAccessToken passes the caller\'s choice');
            assert.ok(src.includes('const backupSignedOut = BackupTokensSignedOut === true && !streamInfo.SignedInBackupFallback;\n'), 'the search decides it from the flag and the stream');
            assert.ok(src.includes('await getAccessToken(streamInfo.ChannelName, realPlayerType, backupSignedOut);'), 'and passes it');
            assert.ok(src.includes('gqlRequest(batch).then('), 'the ad-tracking events stay signed in');
            assert.ok(src.includes('                    BackupTokensSignedOut = ${BackupTokensSignedOut};\n'), 'injected into the worker');
            const at = src.indexOf("const lsBackupTokensSignedOut = localStorage.getItem('twitchAdSolutions_backupTokensSignedOut');");
            const block = src.slice(at, src.indexOf('const lsHideAdOverlay', at));
            const run = (v) => { const logs = []; const on = new Function('localStorage', 'console', 'let BackupTokensSignedOut = true;\n' + block + '\nreturn BackupTokensSignedOut;')(
                { getItem: () => v }, { log: (m) => logs.push(String(m)) }); return { on, logs }; };
            assert.deepStrictEqual([run(null).on, run(null).logs.length, run('true').on, run('true').logs.length], [true, 0, true, 0], 'unset and the old opt-in: on, silently');
            assert.ok(!run('false').on && /Signed-out backup tokens DISABLED/.test(run('false').logs[0]));
            assert.ok(run('yes').on && /stays ON; set it to the exact string false/.test(run('yes').logs[0]));
        });
    }
}

// TTV-AB 34.0.1 (bf1b2f23) diagnostics in the vaft testing pair (715.0.85), log-only: a live video's
// timeline falling back on the same element, and requests to Twitch/Amazon ad servers other than the
// CSAI host. Runs the shipped helpers.
function ttvab34Diagnostics() {
    const TESTING = ['vaft/vaft_testing.user.js', 'vaft/vaft-testing-ublock-origin.js'];
    for (const file of TESTING) {
        check(file + ': a timeline restart on the same live element is logged; a new element, a small step or a non-live page is not', () => {
            const src = read(file);
            const a = src.indexOf('    const timelineRestartState = {');
            const b = src.indexOf('    const frozenPictureState = {', a);
            assert.ok(a > 0 && b > a, 'helper not found');
            assert.ok(src.includes('                noteFrozenPicture(video);\n                noteTimelineRestart(video);\n'), 'tick call missing');
            let now = 1000000, hidden = false; const logs = [];
            const pbs = { isLive: true, inAdBreak: false, adBreakEndedAt: now - 30000, lastReloadAt: 0 };
            const g = new Function('playerBufferState', 'isDocumentHidden', 'console', 'Date', 'document',
                src.slice(a, b) + '\nreturn noteTimelineRestart;')(pbs, () => hidden, { log: (m) => logs.push(m) }, { now: () => now },
                { hasFocus: () => true });
            const v = { currentTime: 500, readyState: 4, currentSrc: 'blob:a' };
            g(v); v.currentTime = 502; g(v);
            v.currentTime = 498; g(v);// 4s back: under the 5s threshold
            assert.strictEqual(logs.length, 0, 'a small step back is not a restart');
            v.currentTime = 3; v.currentSrc = 'blob:b'; now += 2000; g(v);
            assert.strictEqual(logs.length, 1);
            assert.ok(/Video timeline restarted \(#1\) at 3\.0s after playing to 498\.0s, on a new video source, readyState 4, page visible and focused, 32\.0s after the last ad break$/.test(logs[0]), logs[0]);
            const w = { currentTime: 0, readyState: 1, currentSrc: 'blob:c' };
            v.currentTime = 900; g(v); g(w);// a new element rebaselines
            assert.strictEqual(logs.length, 1, 'a new element is not a restart');
            w.currentTime = 600; g(w); pbs.lastReloadAt = now - 1500; pbs.inAdBreak = true; w.currentTime = 1; g(w);
            assert.ok(/at 1\.0s after playing to 600\.0s, on the same video source, readyState 1, page visible and focused, during an ad break, 1\.5s after a vaft reload$/.test(logs[1]), logs[1]);
            pbs.isLive = false; w.currentTime = 700; g(w); w.currentTime = 1; g(w);
            assert.strictEqual(logs.length, 2, 'not live: nothing');
            pbs.isLive = true;
            for (let i = 0; i < 40; i++) { w.currentTime = 100; g(w); w.currentTime = 1; g(w); }
            assert.strictEqual(logs.length, 20, 'at most 20 per page');
            g(null); g({});// never throws
        });
        check(file + ': other ad servers are named host-exact, without query or IDs, once per address per 10 minutes', () => {
            let now = 5000000; const logs = [];
            const fn = new Function('console', 'Date', 'location',
                csaiHostDecls(file) + '\n' + otherAdServerDecls(file) + '\nconst playerBufferState = { inAdBreak: true };\nreturn { describeOtherAdServerRequest, logOtherAdServerAnswer };');
            const g = fn({ log: (m) => logs.push(m) }, { now: () => now }, { href: 'https://www.twitch.tv/x' });
            const d = g.describeOtherAdServerRequest;
            assert.strictEqual(d('https://edge.ads.twitch.tv/ads?bp=midroll'), '', 'the CSAI host is left to its own counter');
            assert.strictEqual(d('https://example.com/r?u=https://ads.twitch.tv/x'), '', 'host-exact, never a substring');
            assert.strictEqual(d('http://ads.twitch.tv/x'), '', 'https only');
            assert.strictEqual(d('https://ads.twitch.tv.evil.com/x'), '');
            assert.strictEqual(d('https://www.twitch.tv/'), '');
            assert.strictEqual(d('https://c.amazon-adsystem.com/e/dtb/bid?src=600&u=secret'), 'c.amazon-adsystem.com/e/dtb/bid');
            assert.strictEqual(d('https://c.amazon-adsystem.com/e/dtb/bid?x=2'), '', 'once per address per 10 minutes');
            assert.strictEqual(d(new URL('https://spade.ads.twitch.tv/v1/1234567890/0123456789abcdef/x/y/z')), 'spade.ads.twitch.tv/v1/*/*/x/*', 'ID-like parts read *');
            assert.strictEqual(d(new Request('https://ADS.TWITCH.TV/q')), 'ads.twitch.tv/q', 'a Request, and the host in capitals');
            now += 600001;
            assert.strictEqual(d('https://c.amazon-adsystem.com/e/dtb/bid'), 'c.amazon-adsystem.com/e/dtb/bid', 'again after 10 minutes');
            g.logOtherAdServerAnswer('c.amazon-adsystem.com/e/dtb/bid', 'fetch', 200, 'application/json; charset=utf-8');
            g.logOtherAdServerAnswer('x.ads.twitch.tv/v', 'xhr', 0, '');
            assert.strictEqual(logs[0], '[AD DEBUG] Ad server c.amazon-adsystem.com/e/dtb/bid (fetch) answered HTTP 200 (application/json), during an ad break');
            assert.strictEqual(logs[1], '[AD DEBUG] Ad server x.ads.twitch.tv/v (xhr) failed before a response (blocked or network), during an ad break');
            assert.strictEqual(d(undefined), '');
            assert.strictEqual(d('https://ads.twitch.tv/%zz'), 'ads.twitch.tv/*');
        });
    }
}

// The buffer monitor's pause/play stall fix (68.5.125 / 715.0.86): 3 frozen ticks are not enough on their
// own; the freeze must also have lasted PlayerBufferingMinStallMs of wall time. 3 ticks at 600ms is ~1.2s,
// an ordinary wait for the next segment at the live edge, and on 2026-12-09 each such fire sent the
// playhead back to 0 for 2s. Runs the shipped gate on a fake clock.
function stallFixMinDuration() {
    const START = '                            playerBufferState.numSame++;\n';
    for (const file of VAFT) {
        check(file + ': the stall fix waits for PlayerBufferingMinStallMs of freeze, not just 3 ticks', () => {
            const src = read(file);
            assert.ok(src.includes('        scope.PlayerBufferingMinStallMs = 4000;'), 'option declared at 4000');
            assert.ok(src.includes("        stallFirstAt: 0,"), 'declared on playerBufferState');
            const a = src.indexOf(START);
            assert.ok(a > 0 && src.indexOf(START, a + 1) < 0, 'one increment site');
            const end = src.indexOf('>= PlayerBufferingMinStallMs) {', a);
            assert.ok(end > a, 'gate not found');
            const gate = src.slice(a, end + '>= PlayerBufferingMinStallMs) {'.length) + ' return true; } return false;';
            let now = 0;
            const tick = new Function('playerBufferState', 'PlayerBufferingSameStateCount', 'PlayerBufferingMinStallMs', 'Date', gate);
            const pbs = { numSame: 0, stallFirstAt: 0 };
            const D = { now: () => now };
            const fired = [];
            for (let i = 0; i < 10; i++) { now = i * 600; if (tick(pbs, 3, 4000, D)) { fired.push(now); pbs.numSame = 0; } }
            assert.deepStrictEqual(fired, [4200], 'first tick at least 4s after the first frozen one');
            // a reset (the playhead moved) restarts the clock
            pbs.numSame = 0; now = 10000; tick(pbs, 3, 4000, D); now = 13900; pbs.numSame = 0; tick(pbs, 3, 4000, D);
            now = 17800;
            assert.strictEqual(tick(pbs, 3, 4000, D), false, 'only 3.9s since the run restarted');
            now = 17900;
            assert.strictEqual(tick(pbs, 3, 4000, D), true);
            // throttled ticks (1800ms): 3 ticks already span 3.6s, so the 4th fires
            const t = { numSame: 0, stallFirstAt: 0 }; const f2 = [];
            for (let i = 0; i < 6; i++) { now = 100000 + i * 1800; if (tick(t, 3, 4000, D)) { f2.push(i); t.numSame = 0; } }
            assert.deepStrictEqual(f2, [3]);
        });
    }
}

// 68.5.127 re-review: a clean backup dated >20s behind main is passed over in the search loop, so the search
// tries the next type instead of committing it and then holding main for the rest of the break (testing never
// re-searches once main is held). processM3U8 has no harness, so the decision is sliced out as shipped.
function behindBackupSkipped() {
    const START = '                                    const backupHasAds = hasAdTags(m3u8Text)';
    const END = "                                        console.log('[AD DEBUG] Backup stream (' + playerType + ') has no ad but runs '";
    for (const file of VAFT) {
        check(file + ': a clean backup dated more than 20s behind main is skipped in the search loop; within 20s it is used', () => {
            const src = read(file);
            const a = src.indexOf(START);
            const e = src.indexOf(END, a);
            assert.ok(a > 0 && e > a, 'decision not found');
            const b = src.indexOf('}\n', e) + 2;
            const block = src.slice(a, b);
            assert.ok(src.includes('if ((backupUsable && (SimulatedAdsDepth == 0 || playerTypeIndex >= SimulatedAdsDepth - 1)) || (!fallbackM3u8 && playerTypeIndex >= playerTypesToTry.length - 1)) {'),
                'the commit condition must read backupUsable');
            const EDGE = Date.parse('2026-12-09T03:00:00.000Z');
            const pl = (edge, ads) => '#EXTM3U\n' + (ads ? '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n' : '')
                + (edge ? '#EXT-X-PROGRAM-DATE-TIME:' + new Date(edge).toISOString() + '\n' : '') + '#EXTINF:2.000,live\nhttps://x/a.ts\n';
            const run = (o) => {
                const logs = []; const si = { BreakCommitNotes: o.notes || new Set() };
                const r = new Function('textStr', 'm3u8Text', 'isEnhanced', 'IsAdStrippingEnabled', 'EarlyAdRelease', 'streamInfo', 'playerType', 'console',
                    extractFunction(file, 'getPlaylistEdgeMs')
                    + "\nconst hasAdTags = (t) => t.includes('twitch-stitched-ad'); const getLiveMarkerAdOver = () => ({ over: false });\n"
                    + block + '\nreturn { backupUsable, backupHasAds };')(
                    pl(o.main, true), pl(o.backup, o.ads), !!o.enhanced, o.stripping !== false, true, si, 'autoplay', { log: (m) => logs.push(String(m)) });
                return Object.assign(r, { logs, si });
            };
            const behind = run({ main: EDGE, backup: EDGE - 63600 });
            assert.strictEqual(behind.backupUsable, false);
            assert.strictEqual(behind.backupHasAds, false, 'still counted as having no ad, so it is not recorded as ad-laden');
            assert.ok(/Backup stream \(autoplay\) has no ad but runs 63\.6s behind main — trying the next type$/.test(behind.logs[0]), behind.logs[0]);
            assert.strictEqual(run({ main: EDGE, backup: EDGE - 63600, notes: behind.si.BreakCommitNotes }).logs.length, 0, 'once per type per break');
            for (const [m, b] of [[EDGE, EDGE - 20000], [EDGE, EDGE - 3000], [EDGE, EDGE + 9000], [0, EDGE - 60000], [EDGE, 0]]) {
                assert.strictEqual(run({ main: m, backup: b }).backupUsable, true, 'main ' + m + ' backup ' + b);
            }
            assert.strictEqual(run({ main: EDGE, backup: EDGE - 63600, enhanced: true }).backupUsable, true, 'HEVC/AV1: main cannot be held, so unchanged');
            assert.strictEqual(run({ main: EDGE, backup: EDGE - 63600, stripping: false }).backupUsable, true, 'stripping off: unchanged');
            const ad = run({ main: EDGE, backup: EDGE - 63600, ads: true });
            assert.deepStrictEqual([ad.backupUsable, ad.backupHasAds, ad.logs.length], [false, true, 0], 'an ad-laden backup is not reported as behind');
        });
    }
}

// 68.5.128: the hole a switch to a backup leaves in the buffer is seeked past after one frozen tick, and the switch
// itself is logged (where main's last segment ends against the backup's next one).
function backupSwitchGap() {
    const ranges = (list) => ({ length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] });
    for (const file of VAFT) {
        const run = (video, ticks) => {
            const src = read(file);
            const at = src.indexOf('        const inAdGapWindow = ');
            let depth = 0, seen = false, end = -1;
            for (let i = at; i < src.length; i++) { if (src[i] === '{') { depth++; seen = true; } else if (src[i] === '}') { depth--; if (seen && depth === 0) { end = i + 1; break; } } }
            const v = Object.assign({ readyState: 2, paused: false, ended: false }, video);
            const pbs = { inAdBreak: true, gapJumpStuckTicks: 0, gapJumpLastPosition: undefined, allBackupsAdLaden: false, inAdNudges: 0 };
            const logs = [];
            const pm = { state: { props: { content: { type: 'live' } } }, player: { getHTMLVideoElement: () => v } };
            const tick = new Function('playerBufferState', 'isActivelyStrippingAds', 'DisableInAdGapSeek', 'playerForMonitoringBuffering', 'console', 'logRecoveryOutcome', 'nudgeStuckDecoder', src.slice(at, end));
            for (let i = 0; i < ticks; i++) { tick(pbs, false, false, pm, { log: (m) => logs.push(m) }, () => {}, () => null); }
            return { v, logs: logs.join('\n') };
        };
        check(file + ': the 2s hole a backup switch leaves at the playhead is seeked past after one frozen tick', () => {
            const field = { currentTime: 1335.3, buffered: ranges([[1305.3, 1335.3], [1337.3, 1337.5]]) };
            assert.strictEqual(run(field, 1).v.currentTime, 1335.3, 'the first tick only records a baseline');
            const r = run(field, 2);
            assert.ok(Math.abs(r.v.currentTime - 1337.35) < 1e-9, String(r.v.currentTime));
            assert.ok(/frozen 1 ticks \(readyState 2\); seeking 2\.0s past gap to 1337\.3s/.test(r.logs), r.logs);
            // A hole further on, or a playhead not at the end of its range: the 3-tick confirmation as before.
            const far = { currentTime: 100.2, buffered: ranges([[90, 100.4], [126, 150]]) };
            assert.strictEqual(run(far, 3).v.currentTime, 100.2);
            assert.ok(run(far, 4).v.currentTime > 126);
            const inside = { currentTime: 95, buffered: ranges([[90, 100.4], [101, 150]]) };
            assert.strictEqual(run(inside, 3).v.currentTime, 95);
            const nearHole = { currentTime: 99, buffered: ranges([[90, 100.4], [101, 150]]) };// a hole 2s on, but 1.4s of data still ahead
            assert.strictEqual(run(nearHole, 3).v.currentTime, 99, 'only a playhead at the end of its range is seeked early');
            assert.strictEqual(run(Object.assign({}, field, { readyState: 4 }), 4).v.currentTime, 1335.3, 'not while the player has data');
        });
        // TTV-AB 42.0.1: Twitch's player pauses the video at such a hole and waits for its own 3s check. Seeked and resumed
        // unless the viewer paused, in a break and for 15s after it; after the break only that case.
        const runPaused = (video, ticks, state) => {
            const src = read(file);
            const at = src.indexOf('        const inAdGapWindow = ');
            let depth = 0, seen = false, end = -1;
            for (let i = at; i < src.length; i++) { if (src[i] === '{') { depth++; seen = true; } else if (src[i] === '}') { depth--; if (seen && depth === 0) { end = i + 1; break; } } }
            const v = Object.assign({ readyState: 2, paused: true, ended: false }, video);
            const pbs = Object.assign({ inAdBreak: true, adBreakEndedAt: 0, gapJumpStuckTicks: 0, gapJumpLastPosition: undefined, allBackupsAdLaden: false, inAdNudges: 0, userPauseIntent: false }, state || {});
            const logs = [], plays = [], outcomes = [];
            const pm = { state: { props: { content: { type: 'live' } } }, player: { getHTMLVideoElement: () => v, play: () => { plays.push(1); return Promise.resolve(); } } };
            const tick = new Function('playerBufferState', 'isActivelyStrippingAds', 'DisableInAdGapSeek', 'playerForMonitoringBuffering', 'console', 'logRecoveryOutcome', 'nudgeStuckDecoder', src.slice(at, end));
            for (let i = 0; i < ticks; i++) { tick(pbs, false, false, pm, { log: (m) => logs.push(m) }, (...a) => outcomes.push(a), () => ({ from: 0, to: 2, skipped: 2 })); }
            return { v, logs: logs.join('\n'), plays: plays.length, outcomes };
        };
        check(file + ': a hole Twitch\'s player paused at is seeked past and resumed, in a break and for 15s after it, never after a viewer pause', () => {
            const field = () => ({ currentTime: 1335.3, buffered: ranges([[1305.3, 1335.3], [1337.3, 1337.5]]) });
            const r = runPaused(field(), 2);
            assert.ok(Math.abs(r.v.currentTime - 1337.35) < 1e-9, String(r.v.currentTime));
            assert.strictEqual(r.plays, 1, 'resumed');
            assert.ok(r.logs.includes("In-ad buffer-gap seek — playhead 1335.3s frozen 1 ticks (readyState 2, paused by Twitch's player); seeking 2.0s past gap to 1337.3s"), r.logs);
            assert.deepStrictEqual(r.outcomes, [['In-ad buffer-gap seek', 3000]]);
            const viewer = runPaused(field(), 4, { userPauseIntent: true });
            assert.deepStrictEqual([viewer.v.currentTime, viewer.plays], [1335.3, 0], 'a viewer pause is left alone');
            const far = runPaused({ currentTime: 100.2, buffered: ranges([[90, 100.4], [126, 150]]) }, 5);
            assert.deepStrictEqual([far.v.currentTime, far.plays], [100.2, 0], 'paused anywhere but at a hole is left alone');
            const after = runPaused(field(), 2, { inAdBreak: false, adBreakEndedAt: Date.now() - 5000 });
            assert.ok(Math.abs(after.v.currentTime - 1337.35) < 1e-9 && after.plays === 1, 'after the break too');
            assert.ok(after.logs.startsWith('[AD DEBUG] Post-break buffer-gap seek — '), after.logs);
            const afterPlaying = runPaused(Object.assign(field(), { paused: false }), 5, { inAdBreak: false, adBreakEndedAt: Date.now() - 5000 });
            assert.deepStrictEqual([afterPlaying.v.currentTime, afterPlaying.logs], [1335.3, ''], 'after the break a playing element is left to the post-release checks, and no nudge');
            const late = runPaused(field(), 3, { inAdBreak: false, adBreakEndedAt: Date.now() - 16000 });
            assert.strictEqual(late.v.currentTime, 1335.3, 'not past 15s');
        });
        check(file + ': describeBackupSwitch says where the player lands on a backup, and is serialized', () => {
            const fn = new Function(extractFunction(file, 'describeBackupSwitch') + '\nreturn describeBackupSwitch;')();
            const T0 = Date.parse('2026-12-09T05:00:00.000Z');
            const pl = (seq, startMs, n) => {
                let t = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + seq + '\n';
                for (let i = 0; i < n; i++) { t += '#EXT-X-PROGRAM-DATE-TIME:' + new Date(startMs + i * 2000).toISOString() + '\n#EXTINF:2.000,live\nhttps://x/' + (seq + i) + '.ts\n'; }
                return t;
            };
            const main = pl(100, T0, 5).replace('#EXTINF', '#EXT-X-TWITCH-PREFETCH:https://x/p1.ts\n#EXT-X-TWITCH-PREFETCH:https://x/p2.ts\n#EXTINF');// #100-#104, #104 starts T0+8s
            assert.strictEqual(fn(main, pl(95, T0 - 10000, 14)), 'main\'s #104 is the backup\'s #104 by time (starting with it), so the numbering lines up; main listed 2 prefetch hint(s) beyond it');
            assert.strictEqual(fn(main, pl(96, T0 - 10000, 14)), 'main\'s #104 is the backup\'s #105 by time (starting with it), so the numbering is 1 segment(s) ahead on the backup; main listed 2 prefetch hint(s) beyond it');
            assert.strictEqual(fn(main, pl(5000, T0 - 10000, 14)), 'main\'s #104 is the backup\'s #5009 by time (starting with it), so the numbering is 4905 segment(s) ahead on the backup; main listed 2 prefetch hint(s) beyond it');
            assert.strictEqual(fn(pl(100, T0, 5), pl(0, T0 - 70000, 4)), 'no backup segment is within 1s of main\'s #104: the nearest is #3, starting 72.0s before it (the backup lists #0-#3); main listed 0 prefetch hint(s) beyond it');
            // Clocks a fraction of a segment apart (TTV-AB saw 11-12.7s between sessions): still matched, with the offset.
            assert.strictEqual(fn(pl(100, T0, 5), pl(95, T0 - 9300, 14)), 'main\'s #104 is the backup\'s #104 by time (starting 0.7s after it), so the numbering lines up; main listed 0 prefetch hint(s) beyond it');
            assert.strictEqual(fn(pl(100, T0, 5), pl(96, T0 - 10800, 14)), 'main\'s #104 is the backup\'s #105 by time (starting 0.8s before it), so the numbering is 1 segment(s) ahead on the backup; main listed 0 prefetch hint(s) beyond it');
            assert.strictEqual(fn('', main), '');
            assert.strictEqual(fn(null, undefined), '');
            assert.strictEqual(extractFunction(file, 'describeBackupSwitch'), extractFunction(VAFT[0], 'describeBackupSwitch'));
            const src = read(file);
            assert.ok(src.includes('${describeBackupSwitch.toString()}'), 'serialized into the worker blob');
            assert.ok(src.indexOf("const switchNote = describeBackupSwitch(textStr, backupM3u8);") < src.indexOf('                textStr = backupM3u8;\n'), 'read main before it is replaced');
        });
    }
}

// 68.5.129: a player still stopped 6s after the stall fix's own pause/play gets one hard reload, at most once per 5
// minutes; never for a viewer pause, Twitch's buffering pause, in an ad break, offline or on iOS.
function stoppedPlayerReload() {
    for (const file of VAFT) {
        check(file + ': a player still stopped after the stall fix gets one hard reload; a viewer pause is left alone', () => {
            const src = read(file);
            const make = (env) => new Function('playerBufferState', 'getPlayerAndState', 'isPlayerBufferingPause', 'isOfflineNow', 'doTwitchPlayerTask', 'logRecoveryOutcome', 'iosSoftReload', 'console', 'setTimeout', 'clearTimeout', 'Date',
                extractFunction(file, 'checkStoppedAfterStallFix') + '\nreturn checkStoppedAfterStallFix;')(
                env.pbs, () => env.pm, () => !!env.buffering, () => !!env.offline, (...a) => env.tasks.push(a), (...a) => env.outcomes.push(a), !!env.ios,
                { log: (m) => env.logs.push(String(m)) }, (fn, ms) => { env.timers.push({ fn, ms }); return env.timers.length; }, () => {}, { now: () => env.now });
            const envFor = (o) => {
                const video = { paused: o.paused !== false, ended: false, readyState: 4 };
                return { pbs: { userPauseIntent: !!o.intent, inAdBreak: !!o.inAd }, pm: { player: { getHTMLVideoElement: () => video, getState: () => o.state || 'Ready' } }, video,
                    buffering: o.buffering, offline: o.offline, ios: o.ios, now: 1000000, tasks: [], outcomes: [], logs: [], timers: [] };
            };
            const fire = (env) => { const t = env.timers[env.timers.length - 1]; t.fn(); return t.ms; };
            const e = envFor({});
            const check1 = make(e);
            check1();
            assert.strictEqual(fire(e), 6000);
            assert.deepStrictEqual(e.tasks, [[false, true, 'early', true, true]]);
            assert.strictEqual(e.logs[0], '[AD DEBUG] Player still stopped 6s after the stall fix (paused, state Ready, readyState 4) — hard reload');
            assert.deepStrictEqual(e.outcomes, [['Stopped-player reload', 6000]]);
            assert.strictEqual(e.timers.length, 1, 'one reload, no chain');
            // Once per 5 minutes: a later stall fix within the window does not reload again; after it, it does.
            e.now += 200000; check1(); fire(e);
            assert.strictEqual(e.tasks.length, 1);
            e.now += 101000; check1(); fire(e);
            assert.strictEqual(e.tasks.length, 2);
            for (const [o, why] of [[{ paused: false }, 'playing'], [{ intent: true }, 'the viewer paused'], [{ inAd: true }, 'in an ad break'],
                [{ buffering: true }, "Twitch's buffering pause"], [{ offline: true }, 'offline'], [{ ios: true }, 'iOS']]) {
                const x = envFor(o); make(x)(); fire(x);
                assert.deepStrictEqual([x.tasks.length, x.logs.length], [0, 0], why);
            }
            const idle = envFor({ paused: false, state: 'Idle' }); make(idle)(); fire(idle);
            assert.strictEqual(idle.tasks.length, 1, 'Idle counts as stopped');
            assert.ok(src.includes('doTwitchPlayerTask(isPausePlay, isReload);\n                                if (isPausePlay) { checkStoppedAfterStallFix(); }'), 'armed by the stall fix\'s pause/play only');
            assert.strictEqual(extractFunction(file, 'checkStoppedAfterStallFix'), extractFunction(VAFT[0], 'checkStoppedAfterStallFix'));
            if (!/testing/.test(file)) {
                const dt = extractFunction(file, 'doTwitchPlayerTask');
                assert.ok(dt.startsWith('    function doTwitchPlayerTask(isPausePlay, isReload, reloadKind, forceReload, stoppedPlayer) {'));
                assert.ok(/if \(wasPaused\) \{[\s\S]*?if \(playerBufferState\.userPauseIntent\) \{[\s\S]*?return;\n {12}\}\n[\s\S]*?if \(!stoppedPlayer\) \{/.test(dt),
                    'only the stopped-player reload goes ahead on a paused player, after the viewer-pause check');
                assert.strictEqual((src.match(/doTwitchPlayerTask\([^)]*, true, true\)/g) || []).length, 2, 'only checkStoppedAfterStallFix and checkPlayerErrorScreen pass stoppedPlayer');
                for (const fn of ['checkStoppedAfterStallFix', 'checkPlayerErrorScreen']) { assert.ok(extractFunction(file, fn).includes('doTwitchPlayerTask(false, true, \'early\', true, true);'), fn); }
            }
        });
    }
}

// Twitch's error screen ("Error #2000") stayed up until the viewer clicked unless our own stall fix had stopped the
// player. watchPlayerErrors hooks the player's 'PlayerError' event; checkPlayerErrorScreen reloads once, 6s later, if
// the screen is still up and the player is not playing (from GiginoTV/Twitch-Adblock).
function playerErrorReload() {
    console.log('--- Twitch player error screen: one hard reload ---');
    for (const file of VAFT) {
        check(file + ': a PlayerError whose screen is still up 6s later gets one hard reload', () => {
            const src = read(file);
            const make = (env) => new Function('iosSoftReload', 'isOfflineNow', 'document', 'getPlayerAndState', 'doTwitchPlayerTask', 'logRecoveryOutcome', 'console', 'setTimeout', 'clearTimeout', 'Date',
                extractFunction(file, 'watchPlayerErrors') + '\n' + extractFunction(file, 'checkPlayerErrorScreen') + '\nreturn { watchPlayerErrors, checkPlayerErrorScreen };')(
                !!env.ios, () => !!env.offline, { querySelector: (sel) => (sel === '.content-overlay-gate' && env.gate ? { textContent: env.gate } : null) },
                () => (env.noPlayer ? null : { player: { getState: () => env.state || 'Idle' } }), (...a) => env.tasks.push(a), (...a) => env.outcomes.push(a),
                { log: (m) => env.logs.push(String(m)) },
                (fn, ms) => { env.timers.push({ fn, ms, live: true }); return env.timers.length; }, (id) => { if (env.timers[id - 1]) { env.timers[id - 1].live = false; } }, { now: () => env.now });
            const envFor = (o) => Object.assign({ gate: '\n  Error #2000\n  There was a network error.  ', now: 1000000, tasks: [], outcomes: [], logs: [], timers: [] }, o);
            const e = envFor({});
            const fns = make(e);
            const listeners = [];
            const events = { addEventListener: (type, fn) => listeners.push([type, fn]) };
            fns.watchPlayerErrors({ props: { playerEvents: events } });
            fns.watchPlayerErrors({ props: { playerEvents: events } });
            fns.watchPlayerErrors(null);
            fns.watchPlayerErrors({ props: {} });
            assert.deepStrictEqual(listeners.map((l) => l[0]), ['PlayerError'], 'one listener per events object');
            listeners[0][1](); listeners[0][1]();
            assert.deepStrictEqual(e.timers.map((t) => [t.ms, t.live]), [[6000, false], [6000, true]], 'a second error restarts the 6s wait');
            e.timers[1].fn();
            assert.deepStrictEqual(e.tasks, [[false, true, 'early', true, true]]);
            assert.deepStrictEqual(e.logs, ['[AD DEBUG] Twitch player error screen still up 6s after a PlayerError (Error #2000 There was a network error.; state Idle) — hard reload']);
            assert.deepStrictEqual(e.outcomes, [['Player-error reload', 6000]]);
            e.now += 200000; fns.checkPlayerErrorScreen();
            assert.strictEqual(e.tasks.length, 1, 'at most once per 5 minutes');
            e.now += 101000; fns.checkPlayerErrorScreen();
            assert.strictEqual(e.tasks.length, 2);
            for (const [o, why] of [[{ gate: null }, 'no error screen'], [{ state: 'Playing' }, 'playing again'], [{ ios: true }, 'iOS'], [{ offline: true }, 'offline'],
                [{ noPlayer: true }, 'no player']]) {
                const x = envFor(o); make(x).checkPlayerErrorScreen();
                assert.deepStrictEqual([x.tasks.length, x.logs.length], [0, 0], why);
            }
            assert.ok(src.includes("let player = findReactNode(reactRootNode, node => node.setPlayerActive && node.props && node.props.mediaPlayerInstance);\n        watchPlayerErrors(player);\n"), 'hooked from the player lookup, on the component');
            for (const fn of ['watchPlayerErrors', 'checkPlayerErrorScreen']) { assert.strictEqual(extractFunction(file, fn), extractFunction(VAFT[0], fn), fn + ' identical in all four'); }
        });
    }
}

// Testing: a switch between the main stream and a backup is marked with #EXT-X-DISCONTINUITY on the segment numbers
// just past what the last served playlist listed (from GiginoTV/Twitch-Adblock, which tagged the new playlist's first
// segment instead).
function switchDiscontinuity() {
    console.log('--- testing: source switches marked with #EXT-X-DISCONTINUITY ---');
    const mk = (first, full, hints, discBefore) => {
        const out = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:' + first];
        for (let i = 0; i < full; i++) {
            const n = first + i;
            if (n === discBefore) { out.push('#EXT-X-DISCONTINUITY'); }
            out.push('#EXT-X-PROGRAM-DATE-TIME:2026-12-16T00:00:' + String(n % 60).padStart(2, '0') + '.000Z', '#EXTINF:2.000,live', 'https://x/s' + n + '.ts');
        }
        for (let h = 0; h < hints; h++) { out.push('#EXT-X-TWITCH-PREFETCH:https://x/s' + (first + full + h) + '.ts'); }
        return out.join('\n');
    };
    // The numbers each #EXT-X-DISCONTINUITY lands before, read back from the output.
    const tagged = (text) => {
        const lines = text.split('\n');
        let seq = Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]);
        const out = [];
        let pending = false;
        for (const l of lines) {
            if (l === '#EXT-X-DISCONTINUITY') { pending = true; continue; }
            if (l.startsWith('#EXTINF') || l.startsWith('#EXT-X-TWITCH-PREFETCH:')) { if (pending) { out.push(seq); } pending = false; seq++; }
        }
        return out;
    };
    for (const file of VAFT.filter((f) => /testing/.test(f))) {
        check(file + ': a switch is marked on the numbers the player can fetch next, and only there', () => {
            const src = read(file);
            const logs = [];
            const mark = new Function('console', extractFunction(file, 'markSourceSwitch') + '\nreturn markSourceSwitch;')({ log: (m) => logs.push(String(m)) });
            const fresh = () => ({ ServedSource: 'main', LastServedSource: '', LastServedFullSeq: -1, LastServedSeq: -1, SwitchTagFrom: -1, SwitchTagTo: -1 });
            const si = fresh();
            const main = mk(100, 15, 2);
            assert.strictEqual(mark(si, main), main, 'the first playlist is untouched');
            assert.deepStrictEqual([si.LastServedFullSeq, si.LastServedSeq], [114, 116]);
            si.ServedSource = 'embed';
            const b1 = mark(si, mk(105, 15, 2));
            assert.deepStrictEqual(tagged(b1), [115, 116, 117], 'last full + 1 through last prefetch hint + 1');
            assert.ok(b1.includes('#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME'), 'placed before the segment\'s own tags');
            assert.deepStrictEqual(logs, ['[AD DEBUG] Source switch main → embed: marking segment 115-117 with #EXT-X-DISCONTINUITY (this playlist starts at 105)']);
            assert.deepStrictEqual(tagged(mark(si, mk(106, 15, 2))), [115, 116, 117], 'kept on the next poll');
            assert.deepStrictEqual(tagged(mark(si, mk(106, 15, 2, 116))), [115, 116, 117], 'a segment Twitch already marked is not marked twice');
            assert.strictEqual((mark(si, mk(106, 15, 2, 116)).match(/#EXT-X-DISCONTINUITY\n/g) || []).length, 3);
            assert.strictEqual(logs.length, 1, 'logged once per switch');
            assert.deepStrictEqual(tagged(mark(si, mk(117, 15, 2))), [117], 'leaves with the window');
            const past = mk(118, 15, 2);
            assert.strictEqual(mark(si, past), past);
            assert.deepStrictEqual([si.SwitchTagFrom, si.SwitchTagTo], [-1, -1], 'cleared once past');
            // Back to main, whose own numbering is two behind; the backup's last poll listed 132 + hints 133, 134.
            si.ServedSource = 'main';
            assert.deepStrictEqual(tagged(mark(si, mk(118, 15, 2))), [133, 134], 'prefetch hints of the new source are marked too');
            assert.ok(logs[1].includes('embed → main: marking segment 133-135'));
            // An old playlist with no prefetch hints marks one number.
            const s2 = fresh();
            mark(s2, mk(100, 15, 0));
            s2.ServedSource = 'site';
            assert.deepStrictEqual(tagged(mark(s2, mk(100, 16, 0))), [115]);
            assert.ok(logs[2].includes('main → site: marking segment 115 with'));
            // No switch, nothing marked; a playlist without numbering is left alone.
            const s3 = fresh();
            mark(s3, mk(100, 15, 2));
            const same = mk(101, 15, 2);
            assert.strictEqual(mark(s3, same), same);
            assert.strictEqual(mark(s3, '#EXTM3U\n#EXTINF:2.000,live\nhttps://x/a.ts'), '#EXTM3U\n#EXTINF:2.000,live\nhttps://x/a.ts');
            assert.strictEqual(mark(undefined, same), same);
            // Wiring: the source is set per poll, applied to what the player is handed, and serialized.
            assert.ok(src.includes('const processedText = markSourceSwitch(StreamInfosByUrl[url], removeClientSideAdSlotMarkers(await processM3U8(url, rawText, realFetch)));'));
            assert.ok(src.includes("        streamInfo.ServedSource = 'main';// a backup commit below says otherwise (markSourceSwitch)\n        if (HasTriggeredPlayerReload) {"));
            assert.ok(src.includes('                textStr = backupM3u8;\n                streamInfo.ServedSource = backupPlayerType;\n'));
            assert.ok(src.includes('${markSourceSwitch.toString()}'));
            // A reload replaces the player: the processM3U8 block that notes it forgets the last source, so the new
            // player's first playlist is not marked as a switch.
            const reloadBlock = src.slice(src.indexOf('        if (HasTriggeredPlayerReload) {'), src.indexOf('        if (HasTriggeredPlayerReload) {') + 400);
            assert.ok(/streamInfo\.LastServedSource = '';[^\n]*\n\s+streamInfo\.SwitchTagFrom = -1;\n\s+streamInfo\.SwitchTagTo = -1;\n\s+\}/.test(reloadBlock), 'reset on reload');
            const s4 = fresh();
            mark(s4, mk(100, 15, 2));
            s4.LastServedSource = ''; s4.SwitchTagFrom = -1; s4.SwitchTagTo = -1;
            s4.ServedSource = 'embed';
            const afterReload = mk(105, 15, 2);
            assert.strictEqual(mark(s4, afterReload), afterReload, 'nothing marked on the first playlist after a reload');
            const csi = extractFunction(file, 'createStreamInfo');
            for (const f of ['ServedSource', 'LastServedSource', 'LastServedFullSeq', 'LastServedSeq', 'SwitchTagFrom', 'SwitchTagTo']) { assert.ok(new RegExp('^ {12}' + f + ':', 'm').test(csi), f + ' declared'); }
            assert.strictEqual(extractFunction(file, 'markSourceSwitch'), extractFunction('vaft/vaft_testing.user.js', 'markSourceSwitch'));
        });
    }
    check('release pair: no switch marking', () => {
        for (const f of VAFT.filter((x) => !/testing/.test(x))) { assert.ok(!read(f).includes('markSourceSwitch'), f); }
    });
}
