const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, summarize } = require('./background');

const sample = (at, phase, time, inAdBreak, hidden = phase === 'hidden') => ({
    at: at * 1000, phase, state: { time, inAdBreak, hidden, paused: false }
});

test('synthetic resilience: background harness parses its options', () => {
    const options = parseArgs(['streamerhouse', '--hide', 'minimize', '--no-auto-pip', '--seconds', '120', '--port', '9400']);
    assert.equal(options.channel, 'streamerhouse');
    assert.equal(options.hide, 'minimize');
    assert.equal(options.autoPip, false);
    assert.equal(options.seconds, 120);
    assert.equal(options.port, 9400);
    assert.equal(options.script, 'vaft/vaft.user.js');
});

test('synthetic resilience: background harness rejects bad options', () => {
    assert.throws(() => parseArgs([]), /exactly one channel/);
    assert.throws(() => parseArgs(['Some/Channel']), /lowercase Twitch login/);
    assert.throws(() => parseArgs(['streamerhouse', '--hide', 'away']), /--hide/);
    assert.throws(() => parseArgs(['streamerhouse', '--seconds']), /needs a value/);
    assert.throws(() => parseArgs(['streamerhouse', '--bogus']), /Unknown option/);
    assert.deepEqual(parseArgs(['--help']), { help: true });
});

test('synthetic resilience: background harness reports a stall after a hidden break', () => {
    const samples = [sample(0, 'hidden', 1, true), sample(3, 'hidden', 4, true), sample(6, 'hidden', 0, false)];
    for (let at = 9; at <= 30; at += 3) samples.push(sample(at, 'hidden', 0, false));
    samples.push(sample(33, 'shown', 2, false), sample(36, 'shown', 5, false));
    const summary = summarize(samples);
    assert.equal(summary.adEndedHidden, true);
    assert.ok(summary.stallsAfterBreak > 0);
    assert.equal(summary.longestStallSeconds, 24);
    assert.equal(summary.playingAfterShow, true);
    assert.equal(summary.exitCode, 1);
});

test('synthetic resilience: background harness passes playback that keeps advancing with no decoded frames', () => {
    const samples = [sample(0, 'hidden', 1, true), sample(3, 'hidden', 4, false)];
    for (let at = 6; at <= 30; at += 3) samples.push(sample(at, 'hidden', at + 1, false));
    samples.push(sample(33, 'shown', 34, false), sample(36, 'shown', 37, false));
    const summary = summarize(samples);
    assert.equal(summary.stallsAfterBreak, 0);
    assert.equal(summary.exitCode, 0);
});

test('synthetic resilience: background harness treats a run without a hidden break end as inconclusive', () => {
    const summary = summarize([sample(0, 'hidden', 1, false), sample(3, 'hidden', 4, false)]);
    assert.equal(summary.adSeen, false);
    assert.equal(summary.exitCode, 2);
});

test('synthetic resilience: background harness requires a genuinely hidden break end', () => {
    const summary = summarize([
        sample(0, 'hidden', 1, true), sample(3, 'hidden', 4, false, false),
        sample(6, 'hidden', 7, false), sample(9, 'hidden', 10, false), sample(12, 'hidden', 13, false)
    ]);
    assert.equal(summary.adSeen, true);
    assert.equal(summary.adEndedHidden, false);
    assert.equal(summary.exitCode, 2);
});

test('synthetic resilience: background harness requires an explicit ad end after missing diagnostics', () => {
    const samples = [sample(0, 'hidden', 1, true), sample(3, 'hidden', 4, null), sample(6, 'hidden', 7, null)];
    assert.equal(summarize(samples).adEndedHidden, false);
    assert.equal(summarize(samples).exitCode, 2);
    samples.push(sample(9, 'hidden', 10, false), sample(12, 'hidden', 13, false), sample(15, 'hidden', 16, false));
    assert.equal(summarize(samples).exitCode, 0);
});

test('synthetic resilience: background harness requires enough time to observe playback after a hidden break', () => {
    const ad = sample(0, 'hidden', 1, true);
    const noVideo = summarize([ad, sample(3, 'hidden', null, false), sample(6, 'hidden', null, false)]);
    assert.equal(noVideo.adEndedHidden, true);
    assert.equal(noVideo.exitCode, 2);
    const shortRun = summarize([ad, sample(3, 'hidden', 4, false), sample(6, 'hidden', 7, false)]);
    assert.equal(shortRun.exitCode, 2);
});

test('synthetic resilience: background harness does not count a seek as post-break playback', () => {
    const samples = [
        sample(0, 'hidden', 0, true), sample(3, 'hidden', 0, false),
        sample(6, 'hidden', 0, false), sample(9, 'hidden', 30, false)
    ];
    assert.equal(summarize(samples).exitCode, 2, 'a forward jump cannot establish playback');
    for (const entry of samples) entry.state.paused = true;
    assert.equal(summarize(samples).exitCode, 2, 'changing currentTime on a paused video cannot pass');
    samples.push(sample(12, 'hidden', 33, false), sample(15, 'hidden', 36, false), sample(18, 'hidden', 39, false));
    assert.equal(summarize(samples).exitCode, 0, 'playback can establish a new observation window');
});
