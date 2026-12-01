// Build a tests/fixtures/*.json from raw media playlists captured by hand.
//
// The in-page `twitchAdSolutions_capturePlaylists` flag is one way to get a fixture, and it is
// the only one that works while a break is actually happening. It is not the only way, and it is
// a single point of failure: when it silently captures nothing, there is no fixture and no
// diagnosis. This takes the playlists straight out of DevTools instead.
//
// Everything that matters runs the SHIPPED worker functions, pulled out of vaft.user.js by
// tests/extract.js, with `postMessage` stubbed exactly as the test suite does it. So redaction,
// leak counting and the `expect` block are identical to the in-page path by construction rather
// than by reimplementation -- a second copy of the redaction rules is the one thing this tool
// must never contain, since a capture exists to be pasted into a public issue.
//
// Usage:
//   node tools/fixture-from-polls.js poll1.m3u8 poll2.m3u8 ...   # in playlist order
//   node tools/fixture-from-polls.js --har capture.har
//
// Writes the fixture JSON to stdout. See DEBUG.md for how to collect the inputs, and read the
// output before committing it: `description` is a placeholder and `expect` records what the code
// did, not what it should do.
'use strict';

const fs = require('fs');
const path = require('path');
const { extractFunction } = require(path.join(__dirname, '..', 'tests', 'extract.js'));

const SCRIPT = 'vaft/vaft.user.js';

// A worker scope holding the real capture path. Mirrors tests/test-shipped.js's workerCapture():
// the shipped declareOptions supplies every binding these functions read, so nothing is copied.
function captureScope() {
    const names = ['declareOptions', 'hasAdTags', 'getMatchedAdSignifiers', 'createStreamInfo',
                   'stripAdSegments', 'redactPlaylistForCapture', 'capturePostPoll',
                   'removeClientSideAdSlotMarkers'];
    const sent = [];
    const body = 'const console = { log: () => {} };\nconst __opts = {};\n'
        + names.map((n) => extractFunction(SCRIPT, n)).join('\n')
        + '\ndeclareOptions(__opts);'
        + '\nlet AdSignifiers = __opts.AdSignifiers, KnownNonAdSignifiers = __opts.KnownNonAdSignifiers,'
        + '\n    AdSegmentURLPatterns = __opts.AdSegmentURLPatterns, TwitchAdUrlRewriteRegex = __opts.TwitchAdUrlRewriteRegex,'
        + '\n    UriAttributeRegex = __opts.UriAttributeRegex, AdSegmentCache = __opts.AdSegmentCache,'
        + '\n    AllSegmentsAreAdSegments = __opts.AllSegmentsAreAdSegments,'
        + '\n    CaptureMaxPolls = __opts.CaptureMaxPolls, CaptureCount = __opts.CaptureCount;'
        + '\nreturn { hasAdTags, stripAdSegments, capturePostPoll, createStreamInfo,'
        + '\n         removeClientSideAdSlotMarkers, cache: AdSegmentCache };';
    const scope = new Function('postMessage', body)((m) => sent.push(m));
    scope.sent = sent;
    return scope;
}

function isMediaPlaylist(text) {
    return typeof text === 'string' && text.includes('#EXTINF:') && !text.includes('#EXT-X-STREAM-INF');
}

// HAR entries carry a timestamp, so a capture taken this way can report real poll gaps. Files
// cannot, and the gap is left null rather than 0 -- claiming contiguity we never measured is the
// defect v68.5.40 fixed in the in-page builder.
function readHar(file) {
    const har = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = ((har.log && har.log.entries) || []).filter((e) => {
        const url = (e.request && e.request.url) || '';
        return url.includes('.m3u8');
    });
    const polls = [];
    for (const e of entries) {
        const c = (e.response && e.response.content) || {};
        if (typeof c.text !== 'string') { continue; }
        const text = c.encoding === 'base64' ? Buffer.from(c.text, 'base64').toString('utf8') : c.text;
        if (!isMediaPlaylist(text)) { continue; }
        polls.push({ text: text, at: Date.parse(e.startedDateTime), url: e.request.url });
    }
    polls.sort((a, b) => a.at - b.at);
    return polls;
}

function readFiles(files) {
    return files.map((f) => {
        const text = fs.readFileSync(f, 'utf8');
        if (!isMediaPlaylist(text)) {
            throw new Error(f + ': not a media playlist (no #EXTINF, or it is a master playlist)');
        }
        return { text: text, at: null, url: '' };
    });
}

function build(polls) {
    const w = captureScope();
    const si = w.createStreamInfo('fixturechannel', '#EXTM3U', '');
    for (const poll of polls) {
        // The strip path only runs on an ad-laden playlist in processM3U8, so mirror that. This
        // reconstructs the STRIP path, which is what `expect` measures; it cannot reproduce a
        // backup swap, so a break served from a committed backup will not look the same here.
        const stripped = w.hasAdTags(poll.text) ? w.stripAdSegments(poll.text, false, si) : poll.text;
        w.capturePostPoll(poll.text, w.removeClientSideAdSlotMarkers(stripped), poll.url);
    }
    const cap = w.sent.map((m) => m.value);
    if (!cap.length) { throw new Error('no polls captured'); }
    const withAds = cap.filter((c) => c.rawHasAds);
    const haveTimes = polls.every((p) => Number.isFinite(p.at));
    return {
        description: 'REPLACE ME: roll type, logged in/out, pod length, what is interesting about it',
        capturedAt: new Date().toISOString().slice(0, 10),
        channel: 'fixturechannel',
        polls: cap.length,
        pollsWithAds: withAds.length,
        trigger: withAds.length > 0 ? 'ssai' : 'csai',
        signifiers: [...new Set(cap.flatMap((c) => c.signifiers || []))],
        variantUrl: (cap.find((c) => c.variantUrl) || {}).variantUrl || '',
        // null, not 0: raw files carry no timestamps, so the gap is unknown rather than zero.
        maxPollGapMs: haveTimes && polls.length > 1
            ? Math.max(...polls.slice(1).map((p, i) => p.at - polls[i].at)) : null,
        builtBy: 'tools/fixture-from-polls.js',
        mediaPolls: cap.map((c) => c.raw),
        expect: {
            rawHasAds: withAds.length > 0,
            leakedAdSegments: Math.max(0, ...cap.map((c) => c.leakedAdSegments || 0))
        }
    };
}

function main(argv) {
    if (!argv.length || argv[0] === '-h' || argv[0] === '--help') {
        process.stderr.write('usage: fixture-from-polls.js poll1.m3u8 [poll2.m3u8 ...]\n'
                           + '       fixture-from-polls.js --har capture.har\n');
        return 1;
    }
    const polls = argv[0] === '--har' ? readHar(argv[1]) : readFiles(argv);
    if (!polls.length) { throw new Error('no media playlists found in the input'); }
    process.stdout.write(JSON.stringify(build(polls), null, 1) + '\n');
    return 0;
}

if (require.main === module) {
    try { process.exit(main(process.argv.slice(2))); }
    catch (err) { process.stderr.write('error: ' + (err && err.message ? err.message : err) + '\n'); process.exit(1); }
}

module.exports = { build, readHar, readFiles, isMediaPlaylist };
