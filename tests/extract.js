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

module.exports = { ROOT, read, extractFunction, load };
