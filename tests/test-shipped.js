// Tests that run against the SHIPPED script sources, not copies.
// Run: node tests/test-shipped.js
//
// Companion to test.js, which keeps its own copies of the functions under test. Copies drift —
// this file loads the real text out of vaft/*.js and video-swap-new/*.js, and also asserts that
// the synced pairs stay byte-identical and that test.js's copied constants still match the
// scripts. Covers the helpers added or changed in v68.5.4 - v68.5.12.
const assert = require('assert');
const { read, extractFunction, load } = require('./extract.js');

let passed = 0;
let failed = 0;

function check(message, fn) {
    try {
        fn();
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
    return logs;
})();

// ============================================================
// Synced-pair parity: the shipped copies must be byte-identical
// ============================================================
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

asyncChecks.then(() => {
    // Only helpers that were ported verbatim across all four files. Byte-identity is NOT the
    // invariant for the rest: CLAUDE.md describes the pairs as "same logic, different format",
    // the uBlock variants carry trimmed comments and log text, and the testing scripts are
    // allowed to diverge outright. Running this list over parseAttributes or stripAdSegments
    // reports differences that are by design — those two want behavioural tests instead, which
    // need a worker-scope prelude (AdSegmentCache, signifiers, postMessage) and are the obvious
    // next step rather than something to fake here.
    parity(VAFT, ['videoCodecFamily', 'removeClientSideAdSlotMarkers', 'fetchWithTimeout',
                  'getPlayerVideoElement', 'getIndependentVideoAdLabel', 'hasAdTags'],
           'the vaft pair + testing pair');
    parity(VSN, ['removeClientSideAdSlotMarkers', 'fetchWithTimeout'], 'the video-swap-new files');
    driftGuard();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed > 0 ? 1 : 0);
});
