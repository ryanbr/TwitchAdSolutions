// Pull a named function out of a shipped script, as source text.
//
// The sibling suite in test.js keeps its own copies of the functions under test, which can
// silently drift from the scripts users actually run. These tests load the real thing instead:
// slice `    function NAME(` (or `    async function NAME(`) through the first line that is
// exactly `    }`, which is the shape every top-level helper in these scripts has.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function read(script) {
    return fs.readFileSync(path.join(ROOT, script), 'utf8');
}

function extractFunction(script, name) {
    const src = read(script);
    const anchors = ['    function ' + name + '(', '    async function ' + name + '('];
    let start = -1;
    for (const anchor of anchors) {
        const i = src.indexOf(anchor);
        if (i !== -1) {
            if (src.indexOf(anchor, i + 1) !== -1) {
                throw new Error(script + ': ' + name + ' declared more than once');
            }
            start = i;
            break;
        }
    }
    if (start === -1) { throw new Error(script + ': no top-level function ' + name); }
    const end = src.indexOf('\n    }\n', start);
    if (end === -1) { throw new Error(script + ': unterminated ' + name); }
    return src.slice(start, end + '\n    }'.length);
}

// Evaluate extracted sources in an isolated scope. `prelude` declares whatever outer-scope
// bindings the functions reach for — the scripts rely on worker/window globals that
// declareOptions sets up, and a prelude can also shadow `console` to keep test output quiet or
// to capture it. Any setter the prelude defines can be listed in `names` and used from the test.
function load(sources, names, prelude) {
    const body = (prelude || '') + '\n' + sources.join('\n')
        + '\nreturn { ' + names.join(', ') + ' };';
    return new Function(body)();
}

// A real worker scope for the functions that run inside the Web Worker blob. The shipped
// declareOptions supplies every binding they read (signifiers, URL patterns, the regexes, the
// cache) and the shipped createStreamInfo supplies the StreamInfo shape, so nothing is copied and
// nothing can drift. Shared by test-shipped.js and benchmark.js — benchmark.js used to carry its
// own hand-reduced copy, which had rotted 65 versions behind the script it claimed to measure.
function workerScope(script) {
    const names = ['declareOptions', 'hasAdTags', 'createStreamInfo', 'stripAdSegments', 'parseAttributes'];
    // Logs are swallowed as before, but kept so a test can assert on them -- several of the
    // strip path's diagnostics (the candidate-marker logger especially) are only observable
    // there. Bounded, because benchmark.js drives this scope in a loop.
    const body = 'const __logged = [];\n'
        + 'const console = { log: (m) => { if (__logged.length < 500) { __logged.push(m); } } };\n'
        + 'const __opts = {};\n'
        + names.map((n) => extractFunction(script, n)).join('\n')
        + '\ndeclareOptions(__opts);'
        + '\nlet AdSignifiers = __opts.AdSignifiers, KnownNonAdSignifiers = __opts.KnownNonAdSignifiers,'
        + '\n    AdSegmentURLPatterns = __opts.AdSegmentURLPatterns, TwitchAdUrlRewriteRegex = __opts.TwitchAdUrlRewriteRegex,'
        + '\n    UriAttributeRegex = __opts.UriAttributeRegex, AdSegmentCache = __opts.AdSegmentCache,'
        + '\n    AllSegmentsAreAdSegments = __opts.AllSegmentsAreAdSegments;'
        + '\nreturn { stripAdSegments, hasAdTags, parseAttributes, createStreamInfo,'
        + '\n         cache: AdSegmentCache, signifiers: AdSignifiers, logs: __logged,'
        + '\n         knownNonAd: KnownNonAdSignifiers,'
        + '\n         urlPatterns: AdSegmentURLPatterns };';
    const scope = new Function(body)();
    scope.streamInfo = () => scope.createStreamInfo('somechannel', '#EXTM3U', '?sig=x');
    scope.reset = () => { scope.cache.clear(); scope.logs.length = 0; };
    return scope;
}

module.exports = { ROOT, read, extractFunction, load, workerScope };
