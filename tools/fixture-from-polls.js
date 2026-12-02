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
//   node tools/fixture-from-polls.js --har capture.har --master master.m3u8
//   node tools/fixture-from-polls.js --break --har capture.har   # just the break window
//
// The master (the usher.ttvnw.net response, carrying #EXT-X-STREAM-INF) is what
// getStreamUrlForResolution, the codec-family tiering and the VIDEO-group name matching read,
// and no capture has ever included one: the in-page flag cannot see it, because it is fetched
// before the worker's m3u8 hook is in play. A HAR does contain it, so --har picks it up on its
// own; --master overrides that, or supplies one alongside raw poll files.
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
        + '\n         removeClientSideAdSlotMarkers, redactPlaylistForCapture,'
        + '\n         cache: AdSegmentCache };';
    const scope = new Function('postMessage', body)((m) => sent.push(m));
    scope.sent = sent;
    return scope;
}

function isMediaPlaylist(text) {
    return typeof text === 'string' && text.includes('#EXTINF:') && !text.includes('#EXT-X-STREAM-INF');
}

// A master lists variants and carries no segments, so the two tests are disjoint: a master must
// never enter the poll sequence, where it would read as a playlist that had lost its segments.
function isMasterPlaylist(text) {
    return typeof text === 'string' && text.includes('#EXT-X-STREAM-INF');
}

// HAR entries carry a timestamp, so a capture taken this way can report real poll gaps. Files
// cannot, and the gap is left null rather than 0 -- claiming contiguity we never measured is the
// defect v68.5.40 fixed in the in-page builder.
// A HAR is read whole and handed to JSON.parse, so it is bounded by V8's maximum string length
// (~537MB). That is not a theoretical limit here: waiting ten minutes for a midroll at source
// quality puts roughly 450MB of video in the log, which base64 inflates past the ceiling, and
// the raw failure is an opaque V8 error about string length. Pure function so it is testable
// without writing a half-gigabyte file.
function harSizeProblem(size, max) {
    if (size > max) {
        return 'HAR is ' + Math.round(size / 1e6) + 'MB, over the ' + Math.round(max / 1e6)
             + 'MB this can read. Clear the Network panel when the break STARTS and export right\n'
             + 'after it ends -- the bulk is video segment bodies, not playlists. Or save the\n'
             + 'individual playlist responses and pass them as files with --master, which has no\n'
             + 'size limit.';
    }
    if (size > max / 2) {
        return 'note: HAR is ' + Math.round(size / 1e6) + 'MB; parsing needs roughly three times'
             + ' that in memory. Clearing the Network panel at the start of the break keeps it small.';
    }
    return null;
}

function readHar(file) {
    const max = require('buffer').constants.MAX_STRING_LENGTH;
    const problem = harSizeProblem(fs.statSync(file).size, max);
    if (problem) {
        if (problem.startsWith('note:')) { process.stderr.write(problem + '\n'); }
        else { throw new Error(problem); }
    }
    const har = JSON.parse(fs.readFileSync(file, 'utf8'));
    // Prefilter on the URL OR the served media type. URL alone silently drops a playlist served
    // from a path without '.m3u8' — and the master, the hardest input to obtain and the only one
    // the in-page flag can never give us, is exactly what would go missing. The body is what
    // actually classifies it below; this only avoids base64-decoding every video segment in a
    // HAR, which is why it cannot simply be dropped.
    const entries = ((har.log && har.log.entries) || []).filter((e) => {
        const url = (e.request && e.request.url) || '';
        const mime = ((e.response && e.response.content && e.response.content.mimeType) || '');
        return url.includes('.m3u8') || /mpegurl/i.test(mime);
    });
    const polls = [];
    const masters = [];
    for (const e of entries) {
        const c = (e.response && e.response.content) || {};
        if (typeof c.text !== 'string') { continue; }
        const text = c.encoding === 'base64' ? Buffer.from(c.text, 'base64').toString('utf8') : c.text;
        const at = Date.parse(e.startedDateTime);
        if (isMasterPlaylist(text)) { masters.push({ text: text, at: at }); continue; }
        if (!isMediaPlaylist(text)) { continue; }
        polls.push({ text: text, at: at, url: e.request.url });
    }
    polls.sort((a, b) => a.at - b.at);
    masters.sort((a, b) => a.at - b.at);
    // The master that served these polls is the last one fetched at or before the first poll. A
    // session can fetch several (quality changes, channel switches), and picking the wrong one
    // would pair a variant list with polls it never served.
    let master = null;
    if (masters.length && polls.length) {
        const before = masters.filter((m) => m.at <= polls[0].at);
        master = (before.length ? before[before.length - 1] : masters[0]).text;
    } else if (masters.length) {
        master = masters[0].text;
    }
    return { polls: polls, master: master, masterCount: masters.length };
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

// A long capture holds hundreds of polls across several rotating variant URLs, and feeding all
// of them in produces a fixture tens of megabytes wide that nobody can commit. --break narrows
// it to one variant's run through the break: the ad-laden polls, a few clean ones before, and
// whatever clean ones follow. One variant only, because Twitch's signed playlist URL rotates
// and splicing two of them together would fabricate a poll sequence that never existed.
// Lazily built, and separate from build()'s scope so its poll counters stay clean.
let detectScope = null;
function breakWindow(polls, lead, trail) {
    // The shipped detector, not a copied marker string: a new signifier must not leave this
    // trimming blind to a break the script itself would detect.
    if (!detectScope) { detectScope = captureScope(); }
    const isAd = (p) => detectScope.hasAdTags(p.text);
    const ads = polls.filter(isAd);
    if (!ads.length) { return polls; }
    const url = ads[0].url;
    const same = url ? polls.filter((p) => p.url === url) : polls;
    const idx = same.map((p, i) => (isAd(p) ? i : -1)).filter((i) => i !== -1);
    if (!idx.length) { return polls; }
    const from = Math.max(0, idx[0] - lead);
    let to = Math.min(same.length, idx[idx.length - 1] + 1 + trail);
    // Stop the trailing run at a gap. The point of --break is a sequence that can be committed,
    // and a window that straddles a hole is not one: a real capture of hiimsky had 31 contiguous
    // ad polls followed by a 53.6s gap where the variant stopped being polled, then resumed, so
    // the untrimmed window reported maxPollGapMs 53568. Polls are ~2s apart, so 10s is generous.
    for (let i = idx[idx.length - 1] + 1; i < to; i++) {
        const prev = same[i - 1], cur = same[i];
        if (Number.isFinite(prev.at) && Number.isFinite(cur.at) && cur.at - prev.at > 10000) {
            to = i;
            break;
        }
    }
    return same.slice(from, to);
}

function build(polls, masterText) {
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
        // The date of the CAPTURE, not of this run. A HAR timestamps its entries, so use that;
        // building a fixture a week after the capture would otherwise date it to the wrong day,
        // and the bundled fixture's own filename shows this field is meant to be the former.
        capturedAt: new Date(Number.isFinite(polls[0] && polls[0].at)
            ? polls[0].at : Date.now()).toISOString().slice(0, 10),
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
        // Redacted with the same shipped function as the polls, and verified not to disturb what
        // the variant-selection code reads: RESOLUTION, CODECS, FRAME-RATE, VIDEO and the
        // media group names all survive, while the session identifiers and the signed variant
        // URLs do not (DEBUG.md lists them; naming them here would trip the test that keeps
        // this file free of redaction rules, and that test is worth more than the detail).
        // Omitted entirely when absent rather than emitted empty: a fixture carrying an empty
        // master would read as a master that listed no variants.
        ...(masterText ? { master: w.redactPlaylistForCapture(String(masterText)) } : {}),
        mediaPolls: cap.map((c) => c.raw),
        expect: {
            rawHasAds: withAds.length > 0,
            leakedAdSegments: Math.max(0, ...cap.map((c) => c.leakedAdSegments || 0))
        }
    };
}

function parseArgs(argv) {
    const out = { files: [], har: null, master: null, brk: false };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--har') { out.har = argv[++i]; }
        else if (argv[i] === '--master') { out.master = argv[++i]; }
        else if (argv[i] === '--break') { out.brk = true; }
        else { out.files.push(argv[i]); }
    }
    if (out.brk && !out.har) {
        throw new Error('--break needs --har: raw files are already the window you chose');
    }
    if (out.har && out.files.length) {
        throw new Error('pass either --har or a list of poll files, not both');
    }
    if (out.har === undefined || out.master === undefined) {
        throw new Error('--har and --master each need a file argument');
    }
    return out;
}

function main(argv) {
    if (!argv.length || argv[0] === '-h' || argv[0] === '--help') {
        process.stderr.write('usage: fixture-from-polls.js poll1.m3u8 [poll2.m3u8 ...] [--master master.m3u8]\n'
                           + '       fixture-from-polls.js [--break] --har capture.har [--master master.m3u8]\n');
        return 1;
    }
    const args = parseArgs(argv);
    let polls, master = null, masterCount = 0;
    if (args.har) {
        const har = readHar(args.har);
        polls = har.polls; master = har.master; masterCount = har.masterCount;
        if (args.brk) {
            const all = polls.length;
            polls = breakWindow(polls, 3, 12);
            process.stderr.write('note: --break kept ' + polls.length + ' of ' + all
                               + ' polls, from one variant around the ad break.\n');
        }
    } else {
        polls = readFiles(args.files);
    }
    if (!polls.length) { throw new Error('no media playlists found in the input'); }
    // An explicit --master wins over whatever the HAR happened to contain.
    if (args.master) {
        const text = fs.readFileSync(args.master, 'utf8');
        if (!isMasterPlaylist(text)) {
            throw new Error(args.master + ': not a master playlist (no #EXT-X-STREAM-INF)');
        }
        master = text;
    } else if (masterCount > 1) {
        process.stderr.write('note: ' + masterCount + ' master playlists in the HAR; used the last'
                           + ' one fetched at or before the first poll. Pass --master to override.\n');
    } else if (!master) {
        process.stderr.write('note: no master playlist found. getStreamUrlForResolution and the'
                           + ' codec tiering cannot be exercised without one \u2014 pass --master.\n');
    }
    process.stdout.write(JSON.stringify(build(polls, master), null, 1) + '\n');
    return 0;
}

if (require.main === module) {
    // Set process.exitCode rather than exiting outright. Writes to a pipe are asynchronous, so
    // exiting immediately discards whatever has not flushed: a fixture over the 64KB pipe
    // buffer -- which is any real break -- came out truncated mid-JSON with exit code 0, and
    // `| jq` or a pipe into anything else silently produced a corrupt fixture. A redirect to
    // a file hid it, because file writes are synchronous. Setting exitCode lets Node flush
    // and exit on its own. (Spelling the call out here would trip the test that enforces it.)
    try { process.exitCode = main(process.argv.slice(2)); }
    catch (err) {
        process.stderr.write('error: ' + (err && err.message ? err.message : err) + '\n');
        process.exitCode = 1;
    }
}

module.exports = { build, readHar, readFiles, isMediaPlaylist, isMasterPlaylist, parseArgs,
                   harSizeProblem, breakWindow };
