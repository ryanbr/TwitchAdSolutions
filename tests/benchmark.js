// Performance benchmark: the SHIPPED hot path vs the pixeltris baseline
// Run: node tests/benchmark.js
//
// Measures CPU time and memory for the functions that run on every m3u8 playlist fetch
// (several times a second under LL-HLS).
//
// The 'ryanbr' side is loaded out of vaft/vaft.user.js by extract.js, via the same workerScope()
// that test-shipped.js uses — it is not a copy. It used to be one: an 80-line stripAdSegments
// against the script's 204, missing EXT-X-PRELOAD-HINT handling, the recovery replay and the
// cache prune, so every number printed here described a v51-era function while the script was at
// v116. A benchmark measuring a stale copy is worse than no benchmark, because it answers
// confidently.
//
// The 'pixeltris' side stays a frozen copy on purpose: upstream is archived, so it is a fixed
// baseline rather than something that can drift.

const { performance } = require('perf_hooks');
const { workerScope } = require('./extract.js');

// ============================================================
// Test payloads — realistic m3u8 content
// ============================================================

const CLEAN_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:48201
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48201.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48202.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48203.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48204.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48205.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48206.ts`;

const AD_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:48201
#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",ID="ad-1",START-DATE="2026-04-08T12:00:00Z",DURATION=30.0
#EXT-X-DATERANGE:CLASS="twitch-ad-quartile",ID="q1",START-DATE="2026-04-08T12:00:00Z"
X-TV-TWITCH-AD-URL="https://ad-track.twitch.tv/imp1"
X-TV-TWITCH-AD-CLICK-TRACKING-URL="https://ad-track.twitch.tv/click1"
X-TV-TWITCH-AD-QUARTILE-URLS="https://ad-track.twitch.tv/q1"
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg1.ts
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg2.ts
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg3.ts
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg4.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48205.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48206.ts
#EXT-X-TWITCH-PREFETCH:https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48207.ts
#EXT-X-TWITCH-PREFETCH:https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48208.ts`;

const SCTE35_PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:48201
#EXT-X-CUE-OUT:DURATION=30
SCTE35-OUT=0xFC301600000000000000FFF0140500000000010000000000000000
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg1.ts
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg2.ts
#EXTINF:2.000,
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/stitched_ad_seg3.ts
#EXT-X-CUE-IN
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48204.ts
#EXTINF:2.000,live
https://video-edge-abc.fra02.abs.hls.ttvnw.net/v1/segment/CpUE_seg48205.ts`;

const ENCODINGS_M3U8 = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS="avc1.64002A",RESOLUTION=1920x1080,FRAME-RATE=60.000
https://video-weaver.fra02.hls.ttvnw.net/v1/playlist/source.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.4D401F",RESOLUTION=1280x720,FRAME-RATE=30.000
https://video-weaver.fra02.hls.ttvnw.net/v1/playlist/720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1500000,CODECS="avc1.4D401E",RESOLUTION=852x480,FRAME-RATE=30.000
https://video-weaver.fra02.hls.ttvnw.net/v1/playlist/480p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=700000,CODECS="avc1.4D4015",RESOLUTION=640x360,FRAME-RATE=30.000
https://video-weaver.fra02.hls.ttvnw.net/v1/playlist/360p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=400000,CODECS="avc1.4D400C",RESOLUTION=284x160,FRAME-RATE=30.000
https://video-weaver.fra02.hls.ttvnw.net/v1/playlist/160p.m3u8`;

const PARSE_ATTR_INPUT = 'BANDWIDTH=6000000,CODECS="avc1.64002A",RESOLUTION=1920x1080,FRAME-RATE=60.000';
const PARSE_ATTR_TAG = '#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS="avc1.64002A",RESOLUTION=1920x1080,FRAME-RATE=60.000';

// ============================================================
// pixeltris functions (baseline)
// ============================================================

const pixeltris = (() => {
    const AdSignifier = 'stitched';
    const AdSegmentCache = new Map();
    let AllSegmentsAreAdSegments = false;

    function hasAdTags(textStr) {
        return textStr.includes(AdSignifier);
    }

    function stripAdSegments(textStr, stripAllSegments, streamInfo) {
        let hasStrippedAdSegments = false;
        const lines = textStr.replaceAll('\r', '').split('\n');
        const newAdUrl = 'https://twitch.tv';
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            line = line
                .replaceAll(/(X-TV-TWITCH-AD-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`)
                .replaceAll(/(X-TV-TWITCH-AD-CLICK-TRACKING-URL=")(?:[^"]*)(")/g, `$1${newAdUrl}$2`);
            if (i < lines.length - 1 && line.startsWith('#EXTINF') && (!line.includes(',live') || stripAllSegments || AllSegmentsAreAdSegments)) {
                const segmentUrl = lines[i + 1];
                if (!AdSegmentCache.has(segmentUrl)) {
                    streamInfo.NumStrippedAdSegments++;
                }
                AdSegmentCache.set(segmentUrl, Date.now());
                hasStrippedAdSegments = true;
            }
            if (line.includes(AdSignifier)) {
                hasStrippedAdSegments = true;
            }
        }
        if (hasStrippedAdSegments) {
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                    lines[i] = '';
                }
            }
        } else {
            streamInfo.NumStrippedAdSegments = 0;
        }
        streamInfo.IsStrippingAdSegments = hasStrippedAdSegments;
        AdSegmentCache.forEach((value, key, map) => {
            if (value < Date.now() - 120000) {
                map.delete(key);
            }
        });
        return lines.join('\n');
    }

    function parseAttributes(str) {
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

    function reset() { AdSegmentCache.clear(); }

    return { hasAdTags, stripAdSegments, parseAttributes, reset };
})();

// ============================================================
// ryanbr v51 functions
// ============================================================

const ryanbr = (() => {
    // The shipped functions, in a real worker scope built from the shipped declareOptions and
    // createStreamInfo. Nothing is copied, so this cannot fall behind the script again.
    const scope = workerScope('vaft/vaft.user.js');
    return {
        hasAdTags: scope.hasAdTags,
        stripAdSegments: scope.stripAdSegments,
        parseAttributes: scope.parseAttributes,
        streamInfo: scope.streamInfo,
        reset: scope.reset
    };
})();

// ============================================================
// Benchmark harness
// ============================================================

function bench(name, fn, iterations = 50000) {
    // Warmup
    for (let i = 0; i < 1000; i++) fn();

    // Force GC if available
    if (global.gc) global.gc();
    const memBefore = process.memoryUsage();

    const start = performance.now();
    for (let i = 0; i < iterations; i++) fn();
    const elapsed = performance.now() - start;

    if (global.gc) global.gc();
    const memAfter = process.memoryUsage();

    const opsPerSec = (iterations / elapsed * 1000).toFixed(0);
    const heapDelta = ((memAfter.heapUsed - memBefore.heapUsed) / 1024).toFixed(1);

    return { name, elapsed: elapsed.toFixed(2), opsPerSec, heapDelta, iterations };
}

function compare(label, pixeltrisFn, ryanbrFn, iterations) {
    const p = bench('pixeltris', pixeltrisFn, iterations);
    const r = bench('ryanbr', ryanbrFn, iterations);
    const ratio = (p.elapsed / r.elapsed).toFixed(2);
    const winner = ratio > 1 ? 'ryanbr' : ratio < 1 ? 'pixeltris' : 'tie';
    const speedup = ratio > 1 ? ratio + 'x faster' : (1/ratio).toFixed(2) + 'x slower';

    console.log(`\n--- ${label} (${p.iterations} iterations) ---`);
    console.log(`  pixeltris:  ${p.elapsed}ms  (${p.opsPerSec} ops/s, heap delta: ${p.heapDelta} KB)`);
    console.log(`  ryanbr:     ${r.elapsed}ms  (${r.opsPerSec} ops/s, heap delta: ${r.heapDelta} KB)`);
    console.log(`  result:     ryanbr is ${speedup}`);
}

// The pixeltris copy reads a handful of fields; the shipped function expects the full 51-field
// StreamInfo its own createStreamInfo() declares. Giving the shipped side a hand-written stub
// would quietly change what it executes, which is the mistake this rewrite exists to undo.
function makeStreamInfo() {
    return {
        NumStrippedAdSegments: 0,
        IsStrippingAdSegments: false,
        HasLoggedAdAttributes: false,
        RecoverySegments: [],
        RecoveryStartSeq: undefined
    };
}

// ============================================================
// Run benchmarks
// ============================================================

console.log('=== TwitchAdSolutions Performance Benchmark ===');
console.log(`Node ${process.version}, ${process.platform} ${process.arch}`);
console.log(`GC exposed: ${typeof global.gc === 'function' ? 'yes' : 'no (run with --expose-gc for memory data)'}`);

// 1. hasAdTags — clean playlist (common case, no ads)
compare(
    'hasAdTags (clean playlist)',
    () => pixeltris.hasAdTags(CLEAN_PLAYLIST),
    () => ryanbr.hasAdTags(CLEAN_PLAYLIST),
    200000
);

// 2. hasAdTags — ad playlist (ads present)
compare(
    'hasAdTags (ad playlist)',
    () => pixeltris.hasAdTags(AD_PLAYLIST),
    () => ryanbr.hasAdTags(AD_PLAYLIST),
    200000
);

// 3. stripAdSegments — clean playlist
compare(
    'stripAdSegments (clean playlist)',
    () => { pixeltris.reset(); pixeltris.stripAdSegments(CLEAN_PLAYLIST, false, makeStreamInfo()); },
    () => { ryanbr.reset(); ryanbr.stripAdSegments(CLEAN_PLAYLIST, false, ryanbr.streamInfo()); },
    50000
);

// 4. stripAdSegments — ad playlist (the hot path during ads)
compare(
    'stripAdSegments (ad playlist)',
    () => { pixeltris.reset(); pixeltris.stripAdSegments(AD_PLAYLIST, false, makeStreamInfo()); },
    () => { ryanbr.reset(); ryanbr.stripAdSegments(AD_PLAYLIST, false, ryanbr.streamInfo()); },
    50000
);

// 5. stripAdSegments — SCTE-35 playlist (ryanbr-only detection)
compare(
    'stripAdSegments (SCTE-35 playlist)',
    () => { pixeltris.reset(); pixeltris.stripAdSegments(SCTE35_PLAYLIST, false, makeStreamInfo()); },
    () => { ryanbr.reset(); ryanbr.stripAdSegments(SCTE35_PLAYLIST, false, ryanbr.streamInfo()); },
    50000
);

// 6. parseAttributes — plain attribute string
compare(
    'parseAttributes (attribute string)',
    () => pixeltris.parseAttributes(PARSE_ATTR_INPUT),
    () => ryanbr.parseAttributes(PARSE_ATTR_INPUT),
    100000
);

// 7. parseAttributes — full HLS tag line (ryanbr strips prefix)
compare(
    'parseAttributes (full HLS tag)',
    () => pixeltris.parseAttributes(PARSE_ATTR_TAG),
    () => ryanbr.parseAttributes(PARSE_ATTR_TAG),
    100000
);

// 8. parseAttributes — null/empty input (ryanbr guards, pixeltris crashes)
compare(
    'parseAttributes (null input)',
    () => { try { pixeltris.parseAttributes(null); } catch {} },
    () => ryanbr.parseAttributes(null),
    200000
);

// 9. Combined: hasAdTags + stripAdSegments (simulates one m3u8 cycle with ads)
compare(
    'full ad cycle (hasAdTags + stripAdSegments)',
    () => {
        pixeltris.reset();
        if (pixeltris.hasAdTags(AD_PLAYLIST)) {
            pixeltris.stripAdSegments(AD_PLAYLIST, false, makeStreamInfo());
        }
    },
    () => {
        ryanbr.reset();
        if (ryanbr.hasAdTags(AD_PLAYLIST)) {
            ryanbr.stripAdSegments(AD_PLAYLIST, false, ryanbr.streamInfo());
        }
    },
    50000
);

// 9b. The same cycle on a REAL playlist, because AD_PLAYLIST is a 0.6 KiB literal and real
// Twitch media playlists are ~4-14 KiB redacted / ~16 KiB raw. Every figure above is therefore
// a lower bound by roughly 3-5x, which was quietly quoted as the per-poll cost for 65 versions.
// Drawn from a committed fixture so it stays real without a network or a HAR.
//
// Both cases keep the `if (hasAdTags(...))` guard deliberately: processM3U8 calls
// stripAdSegments only inside `if (haveAdTags)`, so on a clean playlist production does a
// substring sweep and nothing else, and that is what the clean case should measure.
const REAL_FIXTURE = require('./fixtures/midroll-fulltail-2026-12-02.json');
// Redaction replaces ADVERIFICATIONS with REDACTED (v68.5.48), but production parses the real
// value: base64 JSON of ~8.6 KiB on every stitched-ad DATERANGE, measured at 8640 chars on this
// very fixture before it was re-redacted. Without restoring it this poll shrinks from 13.7 to
// 5.3 KiB, the measured cost drops by about a fifth (36.5 to 28.8 us) and the ratio to upstream
// from 1.56x to 1.39x -- the input drifting while the functions cannot. Less than the 60% size
// drop because most of the cost is per line, not per byte. The filler is base64-alphabet and
// quote-free, like the real thing.
const ADVERIFICATIONS_REAL_LENGTH = 8640;
const ADVERIFICATIONS_FILLER = 'eyJWZXJpZmljYXRpb24iOlt7'.repeat(Math.ceil(ADVERIFICATIONS_REAL_LENGTH / 24))
    .slice(0, ADVERIFICATIONS_REAL_LENGTH);
const REAL_AD_POLL_REDACTED = REAL_FIXTURE.mediaPolls.find((t) => t.includes('twitch-stitched-ad'));
const REAL_AD_POLL = REAL_AD_POLL_REDACTED &&
    REAL_AD_POLL_REDACTED.replace('ADVERIFICATIONS="REDACTED"', 'ADVERIFICATIONS="' + ADVERIFICATIONS_FILLER + '"');
if (REAL_AD_POLL && REAL_AD_POLL === REAL_AD_POLL_REDACTED) {
    throw new Error('fixture ad poll has no redacted ADVERIFICATIONS to restore; the size claim above is stale');
}
const REAL_CLEAN_POLL = REAL_FIXTURE.mediaPolls.find((t) => !t.includes('twitch-stitched-ad'));
if (!REAL_AD_POLL || !REAL_CLEAN_POLL) {
    throw new Error('fixture no longer has both an ad-laden and a clean poll');
}
for (const [label, poll] of [['ad-laden', REAL_AD_POLL], ['clean', REAL_CLEAN_POLL]]) {
    compare(
        'full ad cycle, REAL ' + label + ' playlist (' + (poll.length / 1024).toFixed(1) + ' KiB)',
        () => {
            pixeltris.reset();
            if (pixeltris.hasAdTags(poll)) {
                pixeltris.stripAdSegments(poll, false, makeStreamInfo());
            }
        },
        () => {
            ryanbr.reset();
            if (ryanbr.hasAdTags(poll)) {
                ryanbr.stripAdSegments(poll, false, ryanbr.streamInfo());
            }
        },
        20000
    );
}

// 10. Dictionary lookup — StreamInfosByUrl pattern
compare(
    'dictionary lookup (Object.create(null) vs [])',
    () => {
        const dict = [];
        for (let i = 0; i < 20; i++) dict['key' + i] = { v: i };
        for (let i = 0; i < 20; i++) { const _ = dict['key' + i]; }
    },
    () => {
        const dict = Object.create(null);
        for (let i = 0; i < 20; i++) dict['key' + i] = { v: i };
        for (let i = 0; i < 20; i++) { const _ = dict['key' + i]; }
    },
    100000
);

console.log('\n=== Done ===');
