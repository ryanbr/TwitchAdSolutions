const test = require('node:test');
const assert = require('node:assert/strict');
const { readScript, createScriptContext } = require('./scripts');

const files = ['vaft/vaft.user.js', 'vaft/vaft-ublock-origin.js'];
const clean = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,live\nhttps://fixture.invalid/live.ts\n';

function registerStream(context, values = {}) {
    const url = 'https://fixture.invalid/native.m3u8';
    const stream = context.createStreamInfo('fixture', '', '');
    Object.assign(stream, values);
    stream.Urls[url] = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028' };
    context.StreamInfosByUrl[url] = stream;
    context.StreamInfos.fixture = stream;
    context.ActiveStreamInfo = stream;
    return { url, stream };
}

function harness(file, bindings = {}) {
    const messages = [];
    const context = createScriptContext(readScript(file), {
        console: { log() {}, error() {} }, URL, Request, Response, Headers, Blob,
        AbortController, DOMException, Uint8Array, atob, setTimeout, clearTimeout,
        postMessage: message => messages.push(message),
        ...bindings
    });
    return { context, messages };
}

function recoveryHarness(file) {
    let now = 100000, timerId = 0;
    const timers = new Map(), storage = new Map(), session = new Map(), pageRefreshes = [], reloads = [], listeners = new Map();
    const window = { location: { href: 'https://www.twitch.tv/fixture', reload: () => pageRefreshes.push(now) } };
    const { context } = harness(file, {
        window, Date: class extends Date { static now() { return now; } },
        setTimeout(callback, delay) { timers.set(++timerId, { callback, at: now + delay }); return timerId; },
        clearTimeout(id) { timers.delete(id); },
        localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        document: {
            pictureInPictureElement: null,
            addEventListener(name, listener) { listeners.set(name, listener); },
            removeEventListener(name) { listeners.delete(name); }
        },
        sessionStorage: { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) },
        playerBufferState: { userPauseIntent: false }, localStorageHookFailed: false,
        iosSoftReload: false, playerForMonitoringBuffering: null
    });
    const makePlayer = () => {
        const video = { currentTime: 10, readyState: 2, muted: true, paused: false, ended: false, buffered: { length: 0 } };
        return { video, core: {}, plays: 0, getHTMLVideoElement: () => video, isPaused: () => video.paused,
            pause() { video.paused = true; }, play() { this.plays++; video.paused = false; return Promise.resolve(); } };
    };
    const current = { player: makePlayer(), state: { props: { content: { type: 'live' } }, setSrc: options => reloads.push(options) } };
    context.getPlayerAndState = () => current;
    context.postTwitchWorkerMessage = () => {};
    context.startDriftCorrection = () => {};
    function advance(ms) {
        const until = now + ms;
        while (true) {
            const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
            if (!next) break;
            now = next[1].at;
            timers.delete(next[0]);
            next[1].callback();
        }
        now = until;
    }
    return { context, current, makePlayer, advance, storage, session, pageRefreshes, reloads, window, listeners };
}

function monitorHarness(file, hasPlayed = true) {
    const h = recoveryHarness(file);
    Object.assign(h.context, {
        isActivelyStrippingAds: false, DisablePostBreakWedge: true,
        hideTwitchAdOverlays() {}, updateAdblockBanner() {}
    });
    Object.assign(h.context.playerBufferState, {
        lastFixTime: 0, lastBackupSwitchAt: 0, lastReloadAt: 0,
        gapJumpLastPosition: -1, gapJumpStuckTicks: 0
    });
    Object.assign(h.current.player, {
        getState: () => 'Playing', getBufferDuration: () => 30
    });
    h.current.player.core.state = {
        position: 10, bufferedPosition: 40,
        path: 'https://usher.ttvnw.net/api/v2/channel/hls/fixture.m3u8?token=fixture'
    };
    h.videoEvents = new Map();
    Object.assign(h.current.player.video, {
        readyState: 4, networkState: 1, seeking: false,
        addEventListener(name, callback) { h.videoEvents.set(name, callback); }, buffered: { length: 1, start: () => 0, end: () => 40 }
    });
    h.current.state.setSrc = options => {
        h.reloads.push(options);
        h.current.player.video.buffered = { length: 0 };
        h.current.player.video.readyState = 1;
    };
    h.context.monitorPlayerBuffering();
    if (hasPlayed) h.current.player.video.currentTime++;
    h.advance(600);
    return h;
}

function wedgeHarness(file) {
    const h = monitorHarness(file);
    h.context.DisablePostBreakWedge = false;
    h.frames = 100;
    Object.assign(h.current.player.video, { videoWidth: 1280, getVideoPlaybackQuality: () => ({ totalVideoFrames: h.frames }) });
    // Advance the playhead each tick, as running audio does, while the frame count stays flat.
    h.tick = (count, delay) => {
        for (let i = 0; i < count; i++) {
            h.current.player.video.currentTime += delay / 1000;
            h.advance(delay);
        }
    };
    h.context.playerBufferState.inAdBreak = true;
    h.tick(1, 600);
    h.context.playerBufferState.inAdBreak = false;
    h.tick(1, 600);
    return h;
}

for (const file of files) {
    test('synthetic resilience: ' + file + ' post-break wedge check ignores frames Chrome does not decode on a hidden page (#74)', () => {
        const h = wedgeHarness(file);
        h.context.document.hidden = true;
        h.tick(20, 1800);
        assert.equal(h.context.playerBufferState.wedgeActions || 0, 0, 'flat frames on a hidden page are not a wedge');
        assert.equal(h.current.player.plays, 0);
        assert.equal(h.reloads.length, 0);
    });

    test('synthetic resilience: ' + file + ' post-break wedge check rebaselines after the page becomes visible', () => {
        const h = wedgeHarness(file);
        h.context.document.hidden = true;
        h.tick(5, 1800);
        h.context.document.hidden = false;
        // One tick sets the baseline, then six ticks of flat frames are needed for a nudge.
        h.tick(6, 600);
        assert.equal(h.context.playerBufferState.wedgeActions || 0, 0, 'the hidden span must not count as evidence');
        h.tick(1, 600);
        assert.equal(h.context.playerBufferState.wedgeActions, 1, 'a real wedge after the page is shown is still detected');
    });

    test('synthetic resilience: ' + file + ' post-break wedge check still runs in Picture-in-Picture', () => {
        const h = wedgeHarness(file);
        h.context.document.hidden = true;
        h.context.document.pictureInPictureElement = {};
        h.tick(10, 600);
        assert.equal(h.context.playerBufferState.wedgeActions, 1);
    });

    test('synthetic resilience: ' + file + ' pause ownership clears a Twitch pause while its logical player is playing', () => {
        const h = monitorHarness(file);
        h.current.player.isPaused = () => false;
        h.current.player.core.paused = false;
        h.current.player.video.paused = true;
        h.videoEvents.get('pause')();
        assert.equal(h.context.playerBufferState.userPauseIntent, true, 'allow logical state to settle first');
        h.advance(350);
        assert.equal(h.context.playerBufferState.userPauseIntent, false, 'inferred pause intent blocked a playing logical player');
        h.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(h.reloads.length, 1);
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' preserves trusted input when clearing prior pause intent', () => {
        const h = monitorHarness(file);
        const video = h.current.player.video;
        h.listeners.get('keydown')({ isTrusted: true, type: 'keydown', code: 'KeyK', target: { tagName: 'BODY' } });
        h.context.playerBufferState.userPauseIntent = true;
        h.context.playerBufferState.pauseIntentVideo = video;
        h.context.playerBufferState.pauseIntentSource = 'inferred';
        video.paused = false;
        h.videoEvents.get('play')();
        assert.ok(h.context.playerBufferState.pauseInputAt > 0, 'clearing intent erased a newer trusted input');
        video.paused = true;
        h.videoEvents.get('pause')();
        assert.equal(h.context.playerBufferState.pauseIntentSource, 'input');
    });

    test('synthetic resilience: ' + file + ' accepts recent trusted input after video replacement', () => {
        const h = monitorHarness(file);
        h.listeners.get('keydown')({ isTrusted: true, type: 'keydown', code: 'KeyK', target: { tagName: 'BODY' } });
        const video = { ...h.current.player.video, paused: true, __tasIntentHooked: false,
            addEventListener(name, callback) { h.videoEvents.set(name, callback); } };
        h.current.player.video = video;
        h.current.player.getHTMLVideoElement = () => video;
        h.context.monitorPlayerBuffering();
        h.videoEvents.get('pause')();
        assert.equal(h.context.playerBufferState.userPauseIntent, true);
        assert.equal(h.context.playerBufferState.pauseIntentSource, 'input');
        assert.equal(h.context.playerBufferState.pauseInputAt, 0, 'accepted input cue should be consumed');
    });

    for (const event of ['pause', 'play']) {
        test('synthetic resilience: ' + file + ' pause ownership ignores replaced-video ' + event, () => {
            const h = monitorHarness(file);
            const oldHandler = h.videoEvents.get(event);
            const video = { ...h.current.player.video, __tasIntentHooked: false };
            h.current.player.video = video;
            h.current.player.getHTMLVideoElement = () => video;
            h.context.monitorPlayerBuffering();
            h.context.playerBufferState.userPauseIntent = event === 'play';
            oldHandler();
            assert.equal(h.context.playerBufferState.userPauseIntent, event === 'play', 'obsolete video changed active pause intent');
        });
    }

    for (const source of ['pointer', 'keyboard', 'logical']) {
        test('synthetic resilience: ' + file + ' pause ownership preserves deliberate ' + source + ' pause', () => {
            const h = monitorHarness(file);
            h.current.player.isPaused = () => source === 'logical';
            h.current.player.core.paused = source === 'logical';
            if (source !== 'logical') {
                const event = source === 'pointer' ? { type: 'pointerdown', button: 0, target: { tagName: 'VIDEO' } }
                    : { type: 'keydown', code: 'KeyK', target: { tagName: 'BODY' } };
                h.listeners.get(event.type)({ isTrusted: true, ...event });
                h.context.playerBufferState.weJustPaused = h.context.Date.now();
            }
            h.current.player.video.paused = true;
            h.videoEvents.get('pause')();
            h.advance(4000);
            assert.equal(h.context.playerBufferState.userPauseIntent, true);
            h.context.doTwitchPlayerTask(false, true, 'early');
            assert.equal(h.reloads.length, 0);
            h.videoEvents.get('play')();
            assert.equal(h.context.playerBufferState.userPauseIntent, false);
        });
    }

    test('synthetic resilience: ' + file + ' measures position jumps against elapsed time (#74)', () => {
        for (const [gainSec, elapsedMs, expected] of [[60, 60000, 0], [60, 0, 1]]) {
            const h = monitorHarness(file);
            let corrections = 0;
            h.context.startDriftCorrection = () => corrections++;
            const state = h.context.playerBufferState;
            assert.ok(state.position > 0, 'harness should have recorded a position');
            state.positionAt -= elapsedMs;
            h.current.player.core.state.position = state.position + gainSec;
            h.current.player.video.currentTime += gainSec;
            h.context.monitorPlayerBuffering();
            assert.equal(corrections, expected, gainSec + 's gained over ' + elapsedMs + 'ms');
        }
    });

    test('synthetic resilience: ' + file + ' reconciles a late logical resume and does not treat typing as pause input', () => {
        const h = monitorHarness(file);
        h.current.player.isPaused = () => true;
        h.current.player.video.paused = true;
        h.listeners.get('keydown')({ isTrusted: true, type: 'keydown', code: 'Space', target: { tagName: 'INPUT' } });
        h.videoEvents.get('pause')();
        h.advance(350);
        assert.equal(h.context.playerBufferState.userPauseIntent, true);
        h.current.player.isPaused = () => false;
        h.context.monitorPlayerBuffering();
        assert.equal(h.context.playerBufferState.userPauseIntent, false);
    });

    test('synthetic resilience: ' + file + ' records the channel with each reload so evidence cannot leak across channels', () => {
        const h = monitorHarness(file);
        h.context.playerBufferState.inAdBreak = true;
        h.context.isActivelyStrippingAds = true;
        h.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(h.reloads.length, 1, 'hard reload should have been requested');
        assert.equal(h.context.playerBufferState.lastReloadChannel, 'fixture', 'reload must stamp the channel it happened on');
        assert.ok(h.context.playerBufferState.lastReloadAt > 0, 'reload must still stamp the time');
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' reloads a player that never restarted after a reload mid-break', () => {
        // Field capture (vaft 68.5.42): during an ad break the <video> element had never loaded
        // data — readyState 0, networkState 0, currentTime 0, paused — while the logical player
        // reported not-paused, 60s after a reload whose recovery outcome was 'timeout'. All three
        // watchdogs skipped it: the generic buffer monitor is gated off in-break and at readyState 0,
        // the ad-backup watch needs observed playback, and the loading-circle check needs hasHadData.
        const scenarios = [
            { name: 'fresh page load with no reload attempt must not reload', lastReloadAgoMs: 0, lastReloadChannel: null, expected: 0 },
            { name: 'a reload inside the init window must not reload again', lastReloadAgoMs: 5000, lastReloadChannel: 'fixture', expected: 0 },
            { name: 'no data 60s after a reload on this channel must reload', lastReloadAgoMs: 60000, lastReloadChannel: 'fixture', expected: 1 },
            // lastReloadAt survives an SPA channel change (the reset block is gated on readyState >= 1
            // and !inAdBreak), so a reload from the previous channel must not authorise this one.
            { name: 'no data after a reload on the previous channel must not reload', lastReloadAgoMs: 60000, lastReloadChannel: 'previous-channel', expected: 0 },
            { name: 'a reload with no recorded channel must not reload', lastReloadAgoMs: 60000, lastReloadChannel: null, expected: 0 }
        ];
        for (const scenario of scenarios) {
            const h = monitorHarness(file);
            const video = h.current.player.video;
            Object.assign(video, { readyState: 0, networkState: 0, currentTime: 0, paused: true });
            h.current.player.isPaused = () => false;
            h.current.player.core.paused = false;
            Object.assign(h.context.playerBufferState, {
                inAdBreak: true, hasHadData: false, adStallStartAt: 0, lastAdStallReloadAt: 0,
                lastReloadAt: scenario.lastReloadAgoMs ? h.context.Date.now() - scenario.lastReloadAgoMs : 0,
                lastReloadChannel: scenario.lastReloadChannel
            });
            h.context.isActivelyStrippingAds = true;
            for (let tick = 0; tick < 8 && h.reloads.length < Math.max(scenario.expected, 1); tick++) {
                h.context.monitorPlayerBuffering();
                h.advance(1000);
            }
            assert.equal(h.reloads.length, scenario.expected, scenario.name);
        }
    });

    test('synthetic resilience: ' + file + ' opt-in page fallback waits for both failures and another stalled window', () => {
        const h = recoveryHarness(file);
        h.storage.set('twitchAdSolutions_pageRefreshFallback', 'true');
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(6000);
        assert.equal(h.reloads.length, 2);
        assert.equal(h.pageRefreshes.length, 0);
        h.advance(8999);
        assert.equal(h.pageRefreshes.length, 0);
        h.advance(1);
        assert.equal(h.pageRefreshes.length, 1, 'page fallback did not refresh after exhausted recovery');
        assert.equal(h.session.get('twitchAdSolutions_lastPageRefreshAt'), '115000');
    });

    for (const outcome of ['progress', 'exception']) {
        test('synthetic resilience: ' + file + ' page fallback excludes recovery outcome ' + outcome, () => {
            const h = recoveryHarness(file);
            h.storage.set('twitchAdSolutions_pageRefreshFallback', 'true');
            if (outcome === 'exception') h.current.state.setSrc = () => { throw new Error('fixture failure'); };
            h.context.doTwitchPlayerTask(false, true, 'early');
            h.advance(300);
            if (outcome === 'progress') h.current.player.video.currentTime++;
            h.advance(20000);
            assert.equal(h.pageRefreshes.length, 0);
        });
    }

    test('synthetic resilience: ' + file + ' page fallback is disabled by default', () => {
        const h = recoveryHarness(file);
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(20000);
        assert.equal(h.pageRefreshes.length, 0);
        assert.equal(h.session.size, 0);
    });

    test('synthetic resilience: ' + file + ' page fallback cooldown survives a new document and expires after five minutes', () => {
        const h = recoveryHarness(file);
        h.storage.set('twitchAdSolutions_pageRefreshFallback', 'true');
        h.session.set('twitchAdSolutions_lastPageRefreshAt', '90000');
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(16000);
        assert.equal(h.pageRefreshes.length, 0);
        assert.equal(h.session.get('twitchAdSolutions_lastPageRefreshAt'), '90000');
        h.advance(300000);
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(16000);
        assert.equal(h.pageRefreshes.length, 1);
        const nextDocument = recoveryHarness(file);
        nextDocument.storage.set('twitchAdSolutions_pageRefreshFallback', 'true');
        nextDocument.session.set('twitchAdSolutions_lastPageRefreshAt', h.session.get('twitchAdSolutions_lastPageRefreshAt'));
        nextDocument.advance(Number(h.session.get('twitchAdSolutions_lastPageRefreshAt')) - 100000 + 1000);
        nextDocument.context.doTwitchPlayerTask(false, true, 'early');
        nextDocument.advance(16000);
        assert.equal(nextDocument.pageRefreshes.length, 0, 'new document bypassed the persisted cooldown');
    });

    for (const guard of ['progress', 'user-pause', 'paused', 'seek', 'ended', 'pip', 'navigation', 'replacement', 'disabled', 'vod', 'storage', 'malformed', 'new-recovery']) {
        test('synthetic resilience: ' + file + ' page fallback cancels for ' + guard, () => {
            const h = recoveryHarness(file);
            h.storage.set('twitchAdSolutions_pageRefreshFallback', 'true');
            h.context.doTwitchPlayerTask(false, true, 'early');
            h.advance(12500);
            if (guard === 'progress') h.current.player.video.currentTime++;
            if (guard === 'user-pause') h.context.playerBufferState.userPauseIntent = true;
            if (guard === 'paused') h.current.player.isPaused = () => true;
            if (guard === 'seek') h.current.player.video.seeking = true;
            if (guard === 'ended') h.current.player.video.ended = true;
            if (guard === 'pip') h.context.document.pictureInPictureElement = h.current.player.video;
            if (guard === 'navigation') h.window.location.href += '/other';
            if (guard === 'replacement') h.current.player = h.makePlayer();
            if (guard === 'disabled') h.storage.set('twitchAdSolutions_pageRefreshFallback', 'false');
            if (guard === 'vod') h.current.state.props.content.type = 'vod';
            if (guard === 'storage') h.context.sessionStorage.setItem = () => { throw new Error('denied'); };
            if (guard === 'malformed') h.session.set('twitchAdSolutions_lastPageRefreshAt', 'bad');
            if (guard === 'new-recovery') h.context.doTwitchPlayerTask(false, true, 'early');
            h.advance(3000);
            assert.equal(h.pageRefreshes.length, 0);
            h.context.doTwitchPlayerTask.recovery?.cancel();
        });
    }

    for (const layout of ['empty', 'edge', 'gap']) {
        test('synthetic resilience: ' + file + ' fast depleted-buffer recovery for ' + layout, () => {
            const h = monitorHarness(file);
            h.context.playerBufferState.inAdBreak = true;
            h.advance(600);
            h.context.playerBufferState.inAdBreak = false;
            const video = h.current.player.video;
            video.readyState = 2;
            video.buffered = layout === 'empty' ? { length: 0 } : layout === 'gap'
                ? { length: 1, start: () => video.currentTime + 5, end: () => video.currentTime + 15 }
                : { length: 1, start: () => 0, end: () => video.currentTime + 0.001 };
            h.advance(3000);
            assert.equal(h.reloads.length, 0, 'must allow the full three-second observation window');
            h.advance(1200);
            assert.equal(h.reloads.length, 1, 'depleted buffer did not recover within four seconds plus monitor cadence');
            h.context.doTwitchPlayerTask.recovery.cancel();
        });
    }

    test('synthetic resilience: ' + file + ' retains the longer watchdog for usable buffered media', () => {
        const h = monitorHarness(file);
        h.context.playerBufferState.inAdBreak = true;
        h.advance(600);
        h.context.playerBufferState.inAdBreak = false;
        h.current.player.video.readyState = 2;
        h.advance(7000);
        assert.equal(h.reloads.length, 0);
        h.advance(2400);
        assert.equal(h.reloads.length, 1);
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' defers a hidden-page reset until the page is visible', () => {
        const h = recoveryHarness(file);
        h.context.document.hidden = true;
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(10000);
        assert.equal(h.reloads.length, 0);
        assert.equal(h.current.player.video.paused, false);
        h.context.document.hidden = false;
        h.listeners.get('visibilitychange')();
        assert.equal(h.reloads.length, 1);
        assert.equal(h.reloads[0].isNewMediaPlayerInstance, true);
        assert.equal(h.reloads[0].refreshAccessToken, true);
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' keeps the strongest deferred task and skips pause/play while hidden', () => {
        const h = recoveryHarness(file);
        h.context.document.hidden = true;
        h.context.doTwitchPlayerTask(true, false);
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.context.doTwitchPlayerTask(true, false);
        assert.equal(h.current.player.plays, 0);
        assert.equal(h.current.player.video.paused, false);
        h.context.document.hidden = false;
        h.listeners.get('visibilitychange')();
        assert.equal(h.reloads.length, 1);
        assert.equal(h.reloads[0].refreshAccessToken, true);
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' drops a deferred reset when an ad break is active on return', () => {
        const h = recoveryHarness(file);
        h.context.document.hidden = true;
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.context.playerBufferState.inAdBreak = true;
        h.context.document.hidden = false;
        h.listeners.get('visibilitychange')();
        assert.equal(h.reloads.length, 0);
    });

    test('synthetic resilience: ' + file + ' starts a required reset despite stale paused internals', () => {
        const h = recoveryHarness(file);
        h.current.player.video.paused = true;
        h.current.player.isPaused = () => false;
        h.current.player.core.paused = true;
        h.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(h.reloads.length, 1, 'stale paused internals blocked the required reset');
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' recovers an involuntarily paused post-ad video', () => {
        const h = monitorHarness(file);
        h.context.playerBufferState.inAdBreak = true;
        h.advance(600);
        h.context.playerBufferState.inAdBreak = false;
        Object.assign(h.current.player.video, { paused: true, readyState: 2, networkState: 2,
            buffered: { length: 1, start: () => 0, end: () => h.current.player.video.currentTime + 0.001 } });
        h.current.player.isPaused = () => false;
        h.current.player.core.paused = true;
        h.advance(9000);
        assert.equal(h.reloads.length, 1, 'native pause mismatch suppressed the post-ad watchdog');
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' keeps retries bounded when play leaves the video paused', async () => {
        const h = recoveryHarness(file);
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.current.player.video.paused = true;
        h.current.player.core.paused = true;
        h.current.player.isPaused = () => false;
        h.current.player.play = () => Promise.resolve();
        h.advance(13000);
        assert.equal(h.reloads.length, 2, 'paused internals cancelled recovery before its retry');
        assert.equal(await h.context.doTwitchPlayerTask.latestRecovery.promise, false);
    });

    test('synthetic resilience: ' + file + ' preserves a wrapper-confirmed pause without an intent event', () => {
        const h = recoveryHarness(file);
        h.current.player.video.paused = true;
        h.current.player.core.paused = true;
        h.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(h.reloads.length, 0);
        assert.equal(h.current.player.plays, 0);
    });

    test('synthetic resilience: ' + file + ' required reset still respects explicit user pause', () => {
        const h = recoveryHarness(file);
        h.window.__tasDiagnostics = { startedAt: 100000, current: {}, events: [], render() {} };
        h.context.playerBufferState.userPauseIntent = true;
        h.current.player.core.paused = true;
        h.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(h.reloads.length, 0);
        assert.equal(h.current.player.plays, 0);
        assert.equal(h.window.__tasDiagnostics.events.at(-1).reason, 'user-pause');
        assert.equal(h.window.__tasDiagnostics.current.recoveryOutcome, 'blocked-user-pause');
    });

    for (const replacementAt of ['before-end', 'at-end', 'after-end']) {
        test('synthetic resilience: ' + file + ' preserves post-ad recovery across replacement ' + replacementAt, () => {
            const h = monitorHarness(file);
            h.context.playerBufferState.inAdBreak = true;
            h.advance(600);
            const replace = () => {
                h.current.player.video = { ...h.current.player.video, currentTime: 0, readyState: 1, buffered: { length: 0 } };
                h.current.player.getHTMLVideoElement = () => h.current.player.video;
            };
            if (replacementAt === 'before-end') { replace(); h.advance(600); }
            h.context.playerBufferState.inAdBreak = false;
            if (replacementAt === 'at-end') replace();
            h.advance(600);
            const deadline = h.context.playerBufferState.adPlaybackWatch.postBreakUntil;
            if (replacementAt === 'after-end') replace();
            h.advance(4800);
            assert.equal(h.reloads.length, 1, 'replacement lost the post-ad recovery context');
            assert.equal(h.context.playerBufferState.adPlaybackWatch.postBreakUntil, deadline, 'replacement extended the watch');
            h.advance(15000);
            replace();
            h.advance(60000);
            assert.equal(h.reloads.length, 2, 'replacement re-armed an exhausted recovery');
        });
    }

    test('synthetic resilience: ' + file + ' exports observed recovery outcomes and safe playback state', async () => {
        const h = recoveryHarness(file);
        h.window.__tasDiagnostics = { script: 'vaft', version: 'fixture', startedAt: 100000,
            current: {}, events: [], render() {} };
        h.context.isActivelyStrippingAds = false;
        h.current.player.core.state = { path: 'https://private.invalid/token=secret' };
        h.current.player.video.networkState = 2;
        h.current.player.video.error = { code: 3, message: 'secret media error' };
        const recovery = h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(13000);
        assert.equal(await recovery, false);
        const report = h.context.getTASDiagnostics();
        assert.equal(report.events.filter(event => event.event === 'reload-start').length, 2);
        assert.deepEqual(JSON.parse(JSON.stringify(report.events.at(-1))), {
            atMs: 12000, event: 'recovery-finished', success: false, reason: 'timeout', attempt: 2
        });
        assert.equal(report.playback.available, true);
        assert.equal(report.playback.recoveryActive, false);
        assert.equal(report.playback.networkState, 2);
        assert.equal(report.playback.mediaErrorCode, 3);
        assert.ok(!JSON.stringify(report).includes('secret'));
        assert.ok(!JSON.stringify(report).includes('private.invalid'));
    });

    test('synthetic resilience: ' + file + ' recovers a depleted frozen video after the ad ends', () => {
        const h = monitorHarness(file);
        h.context.playerBufferState.inAdBreak = true;
        h.current.player.video.readyState = 1;
        h.current.player.video.buffered = { length: 0 };
        h.advance(600);
        h.context.playerBufferState.inAdBreak = false;
        h.context.playerBufferState.lastBackupSwitchAt = 101200;
        h.advance(15000);
        assert.equal(h.reloads.length, 1, 'post-ad depleted freeze never requested recovery');
        h.advance(60000);
        assert.equal(h.reloads.length, 2, 'only one bounded recovery runs for a frozen post-ad video');
    });

    test('synthetic resilience: ' + file + ' post-ad freeze watch respects pause, seek, progress and navigation', () => {
        for (const reason of ['pause', 'intent', 'seek', 'progress', 'channel', 'startup']) {
            const h = monitorHarness(file, reason !== 'startup');
            h.context.playerBufferState.inAdBreak = true;
            h.advance(600);
            h.context.playerBufferState.inAdBreak = false;
            h.current.player.video.readyState = 1;
            if (reason === 'pause') h.current.player.video.paused = true;
            if (reason === 'intent') h.context.playerBufferState.userPauseIntent = true;
            if (reason === 'seek') h.current.player.video.seeking = true;
            if (reason === 'channel') h.window.location.href = 'https://www.twitch.tv/other';
            for (let i = 0; i < 100; i++) {
                if (reason === 'progress') h.current.player.video.currentTime += 0.5;
                h.advance(600);
            }
            assert.equal(h.reloads.length, 0, reason);
        }
    });

    test('synthetic resilience: ' + file + ' recovers a frozen ad backup without stripped segments or buffer gaps', async () => {
        for (const readyState of [2, 4]) {
            const h = monitorHarness(file);
            h.context.playerBufferState.inAdBreak = true;
            h.current.player.video.readyState = readyState;
            h.advance(7800);
            assert.equal(h.reloads.length, 0, 'short stalls do not reload');
            h.advance(1200);
            assert.equal(h.reloads.length, 1, 'frozen playhead triggers recovery, readyState=' + readyState);
            assert.equal(h.reloads[0].isNewMediaPlayerInstance, true);
            assert.equal(h.reloads[0].refreshAccessToken, true);
            h.advance(30000);
            assert.equal(h.reloads.length, 2, 'only the bounded recovery retries the same frozen video');
            assert.equal(await h.context.doTwitchPlayerTask.latestRecovery.promise, false);
        }
    });

    test('synthetic resilience: ' + file + ' gives ad switches and reloads grace before frozen-playhead recovery', () => {
        for (const [field, delay] of [['lastBackupSwitchAt', 10000], ['lastReloadAt', 15000]]) {
            const h = monitorHarness(file);
            h.context.playerBufferState.inAdBreak = true;
            h.context.playerBufferState[field] = 100600;
            h.advance(delay + 7200);
            assert.equal(h.reloads.length, 0, field);
            h.advance(2400);
            assert.equal(h.reloads.length, 1, field);
            h.context.doTwitchPlayerTask.recovery.cancel();
        }
    });

    test('synthetic resilience: ' + file + ' re-arms ad stall recovery only after playback resumes beyond reload grace', () => {
        const h = monitorHarness(file);
        h.context.playerBufferState.inAdBreak = true;
        h.advance(9000);
        h.context.doTwitchPlayerTask.recovery.cancel();
        h.advance(16000);
        assert.equal(h.reloads.length, 1);
        h.current.player.video.currentTime++;
        h.current.player.video.readyState = 4;
        h.advance(600);
        h.advance(9000);
        assert.equal(h.reloads.length, 2);
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' excludes paused, seeking, ended, VOD and moving playback from ad stall recovery', () => {
        for (const reason of ['pause', 'wrapper-pause', 'intent', 'seek', 'ended', 'vod', 'progress', 'outside-ad', 'replacement', 'channel', 'startup']) {
            const h = monitorHarness(file, reason !== 'startup');
            h.context.playerBufferState.inAdBreak = reason !== 'outside-ad';
            if (reason === 'pause') h.current.player.video.paused = true;
            if (reason === 'wrapper-pause') h.current.player.isPaused = () => true;
            if (reason === 'intent') h.context.playerBufferState.userPauseIntent = true;
            if (reason === 'seek') h.current.player.video.seeking = true;
            if (reason === 'ended') h.current.player.video.ended = true;
            if (reason === 'vod') h.current.state.props.content.type = 'video';
            if (reason === 'replacement') h.current.player.video = { ...h.current.player.video };
            if (reason === 'replacement') h.current.player.getHTMLVideoElement = () => h.current.player.video;
            if (reason === 'channel') h.window.location.href = 'https://www.twitch.tv/other';
            for (let tick = 0; tick < 40; tick++) {
                if (reason === 'progress') h.current.player.video.currentTime += 0.5;
                h.advance(600);
            }
            assert.equal(h.reloads.length, 0, reason);
        }
    });

    test('synthetic resilience: ' + file + ' keeps early reload budgets on sticky and backup-search paths', async () => {
        for (const sticky of [false, true]) {
            for (const [cacheSize, threshold, expected] of [[0, 3, 2], [3, 3, 1], [0, 0, 0]]) {
                const { context, messages } = harness(file);
                context.BackupPlayerTypes = [];
                context.PreferLowQualityBackup = false;
                context.EarlyReloadPollThreshold = threshold;
                const { url, stream } = registerStream(context, {
                    IsShowingAd: true, CsaiOnlyThisBreak: sticky,
                    // A cache is only ever filled by stripAdSegments, which always stamps
                    // RecoverySegmentsAt; an unstamped cache counts as stale and is dropped.
                    RecoverySegmentsAt: cacheSize > 0 ? Date.now() : 0,
                    RecoverySegments: Array.from({ length: cacheSize }, (_, index) => ({
                        extinf: '#EXTINF:2.000,live', url: 'https://fixture.invalid/cached-' + index + '.ts'
                    }))
                });
                const ads = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n';
                for (let poll = 0; poll < 5; poll++) await context.processM3U8(url, ads, null);
                const reloads = messages.filter(message => message.key === 'ReloadPlayer');
                assert.equal(reloads.length, expected, 'sticky=' + sticky + ', cache=' + cacheSize + ', threshold=' + threshold);
                assert.equal(stream.EarlyReloadCount, expected);
                assert.ok(reloads.every(message => message.kind === 'early'));
            }
        }
    });

    // The per-segment recovery cache is only refilled while a break still has live segments, so a
    // cache can survive from an earlier break. Replaying it later hands the player segment URLs that
    // have since expired server-side: field log from a comparable fork (v110) shows segments cached
    // 4.7 h earlier answering 403, the player showing Error #2000, and the error-recovery reloads
    // fetching the same dead segments again. The full-playlist snapshot path is already bounded
    // (LastCleanNativePlaylistAt <= 1500ms); the per-segment fallback was not.
    const staleAds = '#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n';
    // A partially stripped break poll: stripAdSegments only runs during a break, so this is what
    // refills the cache. A break where every segment is an ad never refills it at all, which is how
    // a cache from an earlier break survives to be replayed hours later.
    const staleMixed = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",TYPE="MIDROLL"\n#EXT-X-MEDIA-SEQUENCE:100\n'
        + '#EXTINF:2.000,ad\nhttps://fixture.invalid/stitched-ad.ts\n'
        + '#EXTINF:2.000,live\nhttps://fixture.invalid/live.ts\n';
    const staleCachedSegment = { extinf: '#EXTINF:2.000,live', url: 'https://fixture.invalid/cached-live.ts', number: 0, index: 0 };
    const staleCachedM3U8 = '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2.000,live\nhttps://fixture.invalid/cached-live.ts\n';
    const pollAllStripped = async (context, url) => {
        context.BackupPlayerTypes = [];
        context.PreferLowQualityBackup = false;
        context.EarlyReloadPollThreshold = 0;
        return context.processM3U8(url, staleAds, null);
    };

    test('synthetic resilience: ' + file + ' records when the recovery segments were cached', async () => {
        const filling = harness(file);
        const { url: fillUrl, stream: filledStream } = registerStream(filling.context);
        filling.context.BackupPlayerTypes = [];
        filling.context.PreferLowQualityBackup = false;
        await filling.context.processM3U8(fillUrl, staleMixed, null);
        assert.ok(filledStream.RecoverySegments.length > 0, 'a partially stripped break poll should cache live segments');
        assert.ok(filledStream.RecoverySegmentsAt > 0, 'filling the cache must record its age');
    });

    test('synthetic resilience: ' + file + ' never replays recovery segments older than the cache lifetime', async () => {
        const fresh = harness(file);
        const freshSeeded = registerStream(fresh.context, {
            RecoverySegments: [staleCachedSegment], RecoveryM3U8: staleCachedM3U8, RecoveryStartSeq: 100,
            RecoverySegmentsAt: Date.now()
        });
        const freshPlaylist = await pollAllStripped(fresh.context, freshSeeded.url);
        assert.ok(freshPlaylist.includes('cached-live.ts'), 'a freshly cached playlist must still be replayed');

        const stale = harness(file);
        const staleSeeded = registerStream(stale.context, {
            RecoverySegments: [staleCachedSegment], RecoveryM3U8: staleCachedM3U8, RecoveryStartSeq: 100,
            RecoverySegmentsAt: Date.now() - 60000
        });
        const stalePlaylist = await pollAllStripped(stale.context, staleSeeded.url);
        assert.ok(!stalePlaylist.includes('cached-live.ts'), 'recovery segments older than 30s must not be replayed');
        assert.equal(staleSeeded.stream.RecoverySegments.length, 0, 'the stale cache must be dropped');

        // No recorded fill time means the age is unknown; stripAdSegments stamps every fill, so an
        // unstamped cache cannot be trusted and must not be served.
        const unstamped = harness(file);
        const unstampedSeeded = registerStream(unstamped.context, {
            RecoverySegments: [staleCachedSegment], RecoveryM3U8: staleCachedM3U8, RecoveryStartSeq: 100
        });
        const unstampedPlaylist = await pollAllStripped(unstamped.context, unstampedSeeded.url);
        assert.ok(!unstampedPlaylist.includes('cached-live.ts'), 'an unstamped cache must not be replayed');
    });

    test('synthetic resilience: ' + file + ' preserves post-ad actions for backups, stripping and cycle rescue', async () => {
        for (const [values, expected] of [
            [{}, null],
            [{ LastCommittedBackupPlayerType: 'autoplay' }, 'ReloadPlayer'],
            [{ NumStrippedAdSegments: 4 }, 'ReloadPlayer'],
            [{ NumStrippedAdSegments: 4, CycleRescuedThisBreak: true, TotalAllStrippedPolls: 2 }, 'PauseResumePlayer'],
            [{ NumStrippedAdSegments: 4, CycleRescuedThisBreak: true, TotalAllStrippedPolls: 3 }, 'ReloadPlayer']
        ]) {
            const { context, messages } = harness(file);
            const { url, stream } = registerStream(context, {
                IsShowingAd: true, HasConfirmedAdAttrs: true, CleanPlaylistCount: 2, ...values
            });
            await context.processM3U8(url, clean, null);
            const actions = messages.filter(message => ['ReloadPlayer', 'PauseResumePlayer'].includes(message.key));
            assert.deepEqual(actions.map(message => message.key), expected ? [expected] : []);
            if (expected === 'ReloadPlayer') assert.equal(actions[0].kind, 'early');
            assert.equal(stream.IsShowingAd, false);
            assert.equal(stream.PendingAdEndAt, 0);
            assert.equal(stream.LastCleanSignature, null);
        }
    });

    test('synthetic resilience: ' + file + ' honors post-ad buffer resets despite healthy playback signals', async () => {
        for (const stripped of [false, true]) {
            for (const ios of [false, true]) {
                const worker = harness(file);
                const { url } = registerStream(worker.context, {
                    IsShowingAd: true, HasConfirmedAdAttrs: true, CleanPlaylistCount: 2,
                    LastCommittedBackupPlayerType: stripped ? 'popout' : 'autoplay',
                    NumStrippedAdSegments: stripped ? 4 : 0
                });
                await worker.context.processM3U8(url, clean, null);
                const message = worker.messages.find(message => message.key === 'ReloadPlayer');
                assert.equal(message.kind, 'early');

                const h = recoveryHarness(file), skipped = [];
                h.context.iosSoftReload = ios;
                h.context.postTwitchWorkerMessage = key => skipped.push(key);
                Object.assign(h.current.player.video, { readyState: 4, seekable: { length: 1, end: () => 13 } });
                const pending = h.context.doTwitchPlayerTask(false, true, message.kind);
                assert.equal(h.reloads.length, 1);
                assert.equal(h.reloads[0].isNewMediaPlayerInstance, !ios);
                assert.equal(h.reloads[0].refreshAccessToken, true);
                assert.ok(!skipped.includes('ReloadSkipped'));
                h.context.doTwitchPlayerTask.recovery.cancel();
                assert.equal(await pending, false);
            }
        }
    });

    test('synthetic resilience: ' + file + ' still skips optional reloads when playback is near live', () => {
        for (const kind of [undefined, 'post-ad']) {
            const h = recoveryHarness(file), messages = [];
            h.context.postTwitchWorkerMessage = key => messages.push(key);
            Object.assign(h.current.player.video, { readyState: 4, seekable: { length: 1, end: () => 13 } });
            assert.equal(h.context.doTwitchPlayerTask(false, true, kind), undefined);
            assert.equal(h.reloads.length, 0);
            assert.deepEqual(messages, ['ReloadSkipped']);
        }
    });

    test('synthetic resilience: ' + file + ' upgrades a shared soft recovery before accepting playback progress', async () => {
        const h = recoveryHarness(file);
        const pending = h.context.doTwitchPlayerTask(false, true, 'post-ad');
        h.advance(150);
        h.current.player.video.currentTime++;
        assert.equal(h.context.doTwitchPlayerTask(false, true, 'early'), pending);
        h.advance(150);
        assert.equal(h.reloads.length, 2);
        assert.equal(h.reloads[0].refreshAccessToken, false);
        assert.equal(h.reloads[1].isNewMediaPlayerInstance, true);
        assert.equal(h.reloads[1].refreshAccessToken, true);
        h.advance(150);
        h.current.player.video.currentTime++;
        h.advance(150);
        assert.equal(await pending, true);
    });

    test('synthetic resilience: ' + file + ' permits only one late upgrade after two soft attempts', async () => {
        const h = recoveryHarness(file);
        const pending = h.context.doTwitchPlayerTask(false, true, 'post-ad');
        h.advance(6000);
        assert.equal(h.reloads.length, 2);
        for (let request = 0; request < 5; request++) {
            assert.equal(h.context.doTwitchPlayerTask(false, true, 'early'), pending);
        }
        h.advance(150);
        assert.equal(h.reloads.length, 3);
        assert.equal(h.reloads[2].isNewMediaPlayerInstance, true);
        h.advance(13000);
        assert.equal(await pending, false);
        assert.equal(h.reloads.length, 3);
    });

    test('synthetic resilience: ' + file + ' keeps iOS token refresh separate when upgrading recovery', async () => {
        const h = recoveryHarness(file);
        h.context.iosSoftReload = true;
        const pending = h.context.doTwitchPlayerTask(false, true, 'post-ad');
        h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(150);
        assert.equal(h.reloads[1].isNewMediaPlayerInstance, false);
        assert.equal(h.reloads[1].refreshAccessToken, true);
        h.context.doTwitchPlayerTask.recovery.cancel();
        assert.equal(await pending, false);
    });

    test('synthetic resilience: ' + file + ' keeps the playing player when a recovery attempt starts after the tab is hidden (#74)', async () => {
        const h = recoveryHarness(file);
        const pending = h.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(h.reloads.length, 1);
        assert.equal(h.reloads[0].isNewMediaPlayerInstance, true);
        h.context.document.hidden = true;
        h.advance(4500);
        h.current.player.video.muted = false;
        h.advance(1600);
        assert.equal(h.reloads.length, 2);
        assert.equal(h.reloads[1].isNewMediaPlayerInstance, false, 'an attempt that starts while hidden keeps the playing player');
        assert.equal(h.reloads[1].refreshAccessToken, true);
        assert.equal(h.current.player.video.muted, false, 'a hidden-tab attempt must not pre-mute the playing video');
        h.context.doTwitchPlayerTask.recovery.cancel();
        assert.equal(await pending, false);
    });

    test('synthetic resilience: ' + file + ' rolls back its pre-mute after a failed reload', async () => {
        const h = recoveryHarness(file);
        h.current.player.video.muted = false;
        h.current.state.setSrc = () => { throw new Error('fixture setSrc failure'); };
        assert.equal(await h.context.doTwitchPlayerTask(false, true, 'early'), false);
        assert.equal(h.current.player.video.muted, false);
        assert.equal(h.listeners.size, 0);
        h.advance(13000);
        assert.equal(h.current.player.video.muted, false);
    });

    test('synthetic resilience: ' + file + ' only rolls back mute changes owned by the cancelled recovery', async () => {
        for (const reason of ['pause', 'pip', 'mute', 'replacement', 'navigation', 'already-muted']) {
            const h = recoveryHarness(file);
            const original = h.current.player.video;
            original.muted = reason === 'already-muted';
            const pending = h.context.doTwitchPlayerTask(false, true, 'early');
            if (reason === 'pause') h.context.playerBufferState.userPauseIntent = true;
            if (reason === 'pip') h.context.document.pictureInPictureElement = {};
            if (reason === 'mute') h.storage.set('video-muted', '{"default":true}');
            if (reason === 'replacement') h.current.player = h.makePlayer();
            if (reason === 'navigation') h.window.location.href = 'https://www.twitch.tv/other';
            h.context.doTwitchPlayerTask.recovery.cancel();
            assert.equal(await pending, false);
            assert.equal(original.muted, !['pause', 'pip'].includes(reason), reason);
            h.advance(13000);
            assert.equal(original.muted, !['pause', 'pip'].includes(reason), reason + ' delayed callbacks');
            if (reason === 'replacement') assert.equal(h.current.player.video.muted, true);
        }
    });

    test('synthetic resilience: ' + file + ' waits through temporary player removal during replacement', async () => {
        const h = recoveryHarness(file);
        const pending = h.context.doTwitchPlayerTask(false, true, 'early');
        h.context.getPlayerAndState = () => null;
        h.advance(450);
        assert.equal(h.context.doTwitchPlayerTask.recovery.promise, pending);
        h.current.player = h.makePlayer();
        h.context.getPlayerAndState = () => h.current;
        h.advance(150);
        assert.equal(h.current.player.plays, 1);
        h.current.player.video.currentTime++;
        h.advance(150);
        assert.equal(await pending, true);
        assert.equal(h.reloads.length, 1);
    });

    test('synthetic resilience: ' + file + ' forwards ordinary worker Request inputs without losing options', async () => {
        const calls = [];
        const { context } = harness(file, { fetch: async (...args) => { calls.push(args); return new Response('{}'); } });
        context.hookWorkerFetch();
        const request = new Request('https://fixture.invalid/passthrough', { method: 'POST', headers: { 'X-Fixture': 'kept' }, body: '{}' });
        await context.fetch(request);
        assert.equal(calls[0][0], request);
        assert.equal(calls[0][0].headers.get('X-Fixture'), 'kept');
        assert.equal(request.bodyUsed, false);
    });

    test('synthetic resilience: ' + file + ' ignores a master response superseded by another channel', async () => {
        const pending = new Map();
        const { context } = harness(file, { fetch: input => new Promise(resolve => pending.set(String(input), resolve)) });
        context.hookWorkerFetch();
        const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d4028"\nhttps://fixture.invalid/variant\n';
        const firstUrl = 'https://usher.ttvnw.net/api/channel/hls/first.m3u8?token=fixture';
        const secondUrl = 'https://usher.ttvnw.net/api/channel/hls/second.m3u8?token=fixture';
        const first = context.fetch(firstUrl), second = context.fetch(secondUrl);
        pending.get(secondUrl)(new Response(master));
        await second;
        pending.get(firstUrl)(new Response(master));
        await first;
        assert.equal(context.ActiveStreamInfo.ChannelName, 'second');
        assert.equal(context.StreamInfos.first, undefined);
        assert.equal(context.StreamInfosByUrl['https://fixture.invalid/variant'].ChannelName, 'second');
    });

    test('synthetic resilience: ' + file + ' expires a token relay when the main thread never responds', async () => {
        const timers = new Map();
        let id = 0;
        const { context, messages } = harness(file, {
            setTimeout(callback, delay) { timers.set(++id, { callback, delay }); return id; },
            clearTimeout(timer) { timers.delete(timer); }, pendingFetchRequests: new Map()
        });
        const pending = context.getAccessToken('fixture', 'popout', 1750);
        assert.equal(messages[0].value.timeout, 1750);
        const timer = [...timers.values()][0];
        assert.equal(timer.delay, 1750);
        timer.callback();
        await assert.rejects(pending, /timed out/);
        assert.equal(context.pendingFetchRequests.size, 0);
    });

    test('synthetic resilience: ' + file + ' recovers playback when localStorage is unavailable', async () => {
        const h = recoveryHarness(file);
        h.context.localStorage.getItem = () => { throw new Error('storage blocked'); };
        const pending = h.context.doTwitchPlayerTask(false, true, 'early');
        h.advance(150);
        h.current.player.video.currentTime++;
        h.advance(150);
        assert.equal(await pending, true);
        h.advance(5500);
        assert.equal(h.reloads.length, 1);
    });

    test('synthetic resilience: ' + file + ' coalesces reloads and resumes the replacement player', async () => {
        const { context, current, makePlayer, advance, reloads } = recoveryHarness(file);
        const oldPlayer = current.player;
        const result = context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(context.doTwitchPlayerTask(false, true, 'early'), result);
        const replacement = makePlayer();
        replacement.video.paused = true;
        current.player = replacement;
        advance(150);
        assert.equal(oldPlayer.plays, 0);
        assert.equal(replacement.plays, 1);
        replacement.video.currentTime += 1;
        advance(150);
        assert.equal(await result, true);
        assert.equal(reloads.length, 1);
        assert.equal(context.doTwitchPlayerTask.recovery, null);
    });

    test('synthetic resilience: ' + file + ' bounds player recovery and stops for navigation, pause and PiP', async () => {
        const stalled = recoveryHarness(file);
        const result = stalled.context.doTwitchPlayerTask(false, true, 'early');
        stalled.advance(13000);
        assert.equal(await result, false);
        assert.equal(stalled.reloads.length, 2);
        for (const reason of ['channel', 'vod', 'pause', 'pip']) {
            const h = recoveryHarness(file);
            const pending = h.context.doTwitchPlayerTask(false, true, 'early');
            if (reason === 'channel') h.window.location.href = 'https://www.twitch.tv/another';
            if (reason === 'vod') h.current.state.props.content.type = 'video';
            if (reason === 'pause') h.context.playerBufferState.userPauseIntent = true;
            if (reason === 'pip') h.context.document.pictureInPictureElement = {};
            h.advance(13000);
            assert.equal(await pending, false);
            assert.equal(h.reloads.length, 1);
            assert.equal(h.current.player.plays, 0);
        }
        const ios = recoveryHarness(file);
        ios.context.iosSoftReload = true;
        ios.context.doTwitchPlayerTask(false, true, 'early');
        assert.equal(ios.reloads[0].isNewMediaPlayerInstance, false);
        assert.equal(ios.reloads[0].refreshAccessToken, true);
        ios.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' completes recovery across Drops mini-player navigation', async () => {
        for (const startOnDrops of [false, true]) {
            const h = recoveryHarness(file);
            h.current.player.core.state = { path: 'https://usher.ttvnw.net/api/v2/channel/hls/fixture.m3u8?token=fixture' };
            const drops = 'https://www.twitch.tv/drops/inventory';
            if (startOnDrops) h.window.location.href = drops;
            const pending = h.context.doTwitchPlayerTask(false, true, 'early');
            h.window.location.href = startOnDrops ? 'https://www.twitch.tv/fixture' : drops;
            h.advance(150);
            h.current.player.video.currentTime++;
            h.advance(150);
            assert.equal(await pending, true);
            assert.equal(h.current.player.plays, 1);
            assert.equal(h.reloads.length, 1);
            h.advance(3000);
            assert.equal(h.current.player.video.muted, false);
        }
    });

    test('synthetic resilience: ' + file + ' cancels recovery when the Drops mini-player changes channel', async () => {
        const h = recoveryHarness(file);
        h.window.location.href = 'https://www.twitch.tv/drops/inventory';
        h.current.player.core.state = { path: 'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8?token=fixture' };
        const pending = h.context.doTwitchPlayerTask(false, true, 'early');
        h.current.player.core.state.path = 'https://usher.ttvnw.net/api/channel/hls/other.m3u8?token=fixture';
        h.advance(13000);
        assert.equal(await pending, false);
        assert.equal(h.current.player.plays, 0);
        assert.equal(h.reloads.length, 1);
    });

    test('synthetic resilience: ' + file + ' preserves mute and settings changes made during recovery', async () => {
        const h = recoveryHarness(file);
        h.current.player.video.muted = false;
        h.storage.set('volume', '0.8');
        h.storage.set('video-muted', '{"default":false}');
        h.context.doTwitchPlayerTask(false, true, 'early');
        const replacement = h.makePlayer();
        h.current.player = replacement;
        h.storage.set('volume', '0.2');
        h.storage.set('video-muted', '{"default":true}');
        h.advance(5500);
        assert.equal(h.storage.get('volume'), '0.2');
        assert.equal(h.storage.get('video-muted'), '{"default":true}');
        assert.equal(replacement.video.muted, true);
        h.context.doTwitchPlayerTask.recovery.cancel();
    });

    test('synthetic resilience: ' + file + ' ranks backup codec compatibility ahead of resolution', () => {
        const { context } = harness(file);
        const variant = (codec, resolution, name) => '#EXT-X-STREAM-INF:' + (codec ? 'CODECS="' + codec + '",' : '') + 'RESOLUTION=' + resolution + ',FRAME-RATE=60,BANDWIDTH=3000000\nhttps://fixture.invalid/' + name + '\n';
        const hevc = variant('hvc1.1.6.L120', '1920x1080', 'hevc');
        const avc = variant('mp4a.40.2,avc1.4d4028', '1280x720', 'avc');
        const av1 = variant('av01.0.08M.08', '1920x1080', 'av1');
        const unknown = variant(null, '1920x1080', 'unknown');
        const resolution = { Resolution: '1920x1080', FrameRate: 60, Codecs: 'avc1.4d4028' };
        assert.equal(context.getStreamUrlForResolution('#EXTM3U\n' + hevc + unknown + av1 + avc, resolution), 'https://fixture.invalid/avc');
        assert.equal(context.getStreamUrlForResolution('#EXTM3U\n' + hevc + unknown + av1, resolution), 'https://fixture.invalid/unknown');
        assert.equal(context.getStreamUrlForResolution('#EXTM3U\n' + avc + hevc, { ...resolution, Codecs: 'hvc1.1' }), 'https://fixture.invalid/hevc');
        assert.equal(context.getStreamUrlForResolution('#EXTM3U\n' + avc + av1, { ...resolution, Codecs: 'av01.0' }), 'https://fixture.invalid/av1');
        assert.equal(context.getStreamUrlForResolution('#EXTM3U\n' + hevc, resolution), 'https://fixture.invalid/hevc');
    });

    test('synthetic resilience: ' + file + ' uses the pre-reset freeze count for post-ad recovery', async () => {
        for (const polls of [1, 2, 9]) {
            const { context, messages } = harness(file);
            const { url, stream } = registerStream(context, {
                IsShowingAd: true, HasConfirmedAdAttrs: true, CleanPlaylistCount: 2,
                NumStrippedAdSegments: 4, TotalAllStrippedPolls: polls,
                CycleRescuedThisBreak: true, EarlyReloadCount: 0
            });
            await context.processM3U8(url, clean, null);
            assert.equal(stream.IsShowingAd, false);
            assert.equal(stream.TotalAllStrippedPolls, 0);
            assert.equal(messages.filter(message => message.key === 'ReloadPlayer').length, polls > 2 ? 1 : 0);
        }
    });

    test('synthetic resilience: ' + file + ' confirms advancing clean playlists and bounds marker bouncing', async () => {
        let now = 100000;
        const make = () => {
            const { context } = harness(file, { Date: class extends Date { static now() { return now; } } });
            context.BackupSwapFirst = false;
            return { context, ...registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true }) };
        };
        const repeated = make();
        for (let poll = 0; poll < 8; poll++) {
            now += 2500;
            await repeated.context.processM3U8(repeated.url, clean, null);
        }
        assert.equal(repeated.stream.IsShowingAd, true);
        assert.equal(repeated.stream.CleanPlaylistCount, 1);
        for (const sequence of [101, 102]) {
            await repeated.context.processM3U8(repeated.url, clean.replace('SEQUENCE:100', 'SEQUENCE:' + sequence), null);
        }
        assert.equal(repeated.stream.IsShowingAd, false);
        const bounced = make();
        const start = now;
        for (let poll = 0; poll <= 6; poll++) {
            now = start + poll * 2500;
            let text = clean.replace('SEQUENCE:100', 'SEQUENCE:' + (100 + poll));
            if (poll % 2) text = text.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION');
            await bounced.context.processM3U8(bounced.url, text, null);
        }
        assert.equal(bounced.stream.IsShowingAd, false);
        const sustained = make();
        await sustained.context.processM3U8(sustained.url, clean, null);
        now += 13000;
        await sustained.context.processM3U8(sustained.url, clean.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION'), null);
        assert.equal(sustained.stream.PendingAdEndAt, 0);
        assert.equal(sustained.stream.IsShowingAd, true);
    });

    test('synthetic resilience: ' + file + ' orders playlist state updates and discards obsolete responses', async () => {
        const { context } = harness(file);
        const { url, stream } = registerStream(context);
        const seen = [];
        let release;
        context.processStreamPlaylist = async (url, text) => {
            seen.push(text);
            if (text === 'first') await new Promise(resolve => { release = resolve; });
            if (text === 'error') throw new Error('fixture error');
            return 'processed ' + text;
        };
        const first = context.processM3U8(url, 'first', null, 1, stream);
        await new Promise(setImmediate);
        const second = context.processM3U8(url, 'second', null, 2, stream);
        assert.deepEqual(seen, ['first']);
        release();
        assert.deepEqual(await Promise.all([first, second]), ['processed first', 'processed second']);
        assert.equal(await context.processM3U8(url, 'late first', null, 1, stream), 'processed second');
        await assert.rejects(context.processM3U8(url, 'error', null, 3, stream), /fixture error/);
        assert.equal(await context.processM3U8(url, 'after error', null, 4, stream), 'processed after error');
        registerStream(context);
        const obsolete = await context.processM3U8(url, clean, null, 5, stream);
        assert.match(obsolete, /#EXTM3U/);
        assert.ok(!seen.includes(clean));
    });

    test('synthetic resilience: ' + file + ' rejects replaced-worker and wrong-channel messages and accepts embeds', () => {
        const worker = {}, replaced = {};
        const window = { location: { href: 'https://www.twitch.tv/fixture' } };
        const { context, messages } = harness(file, { window, twitchWorkers: [worker] });
        const { stream } = registerStream(context);
        assert.equal(context.isCurrentStreamMessage(worker, { channelName: 'fixture' }), true);
        assert.equal(context.isCurrentStreamMessage(replaced, { channelName: 'fixture' }), false);
        assert.equal(context.isCurrentStreamMessage(worker, { channelName: 'old' }), false);
        window.location.href = 'https://player.twitch.tv/?channel=fixture&parent=fixture.invalid';
        assert.equal(context.isCurrentStreamMessage(worker, { channelName: 'fixture' }), true);
        context.postStreamMessage(stream, { key: 'ReloadPlayer' });
        assert.equal(messages.length, 1);
        registerStream(context);
        context.postStreamMessage(stream, { key: 'ReloadPlayer' });
        assert.equal(messages.length, 1);
    });

    test('synthetic resilience: ' + file + ' matches Drops messages to the live mini-player source', () => {
        const h = recoveryHarness(file), worker = {}, replaced = {};
        h.context.twitchWorkers = [worker];
        h.window.location.href = 'https://www.twitch.tv/drops/inventory';
        for (const version of ['', 'v2/']) {
            h.current.player.core.state = { path: 'https://usher.ttvnw.net/api/' + version + 'channel/hls/FiXtUrE.m3u8?token=fixture' };
            assert.equal(h.context.isCurrentStreamMessage(worker, { channelName: 'fixture' }), true);
            assert.equal(h.context.isCurrentStreamMessage(worker, { channelName: 'other' }), false);
            assert.equal(h.context.isCurrentStreamMessage(worker, { channelName: 'drops' }), false);
            assert.equal(h.context.isCurrentStreamMessage(replaced, { channelName: 'fixture' }), false);
        }
        for (const path of [undefined, 'https://video-edge.example.net/chunked.m3u8', 'https://usher.ttvnw.net/vod/fixture.m3u8']) {
            h.current.player.core.state.path = path;
            assert.equal(h.context.isCurrentStreamMessage(worker, { channelName: 'fixture' }), false);
        }
        h.current.player.core.state.path = 'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8';
        h.current.state.props.content.type = 'video';
        assert.equal(h.context.isCurrentStreamMessage(worker, { channelName: 'fixture' }), false);
    });

    test('synthetic resilience: ' + file + ' times out backup headers and bodies and rejects invalid playlists', async () => {
        const timers = new Map();
        let id = 0;
        const { context } = harness(file, {
            setTimeout(callback, delay) { timers.set(++id, { callback, delay }); return id; },
            clearTimeout(timer) { timers.delete(timer); }
        });
        for (const body of [false, true]) {
            const pending = context.fetchPlaylist('https://fixture.invalid/backup', async (url, { signal }) => {
                const hang = () => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
                return body ? { status: 200, text: hang } : hang();
            });
            await new Promise(setImmediate);
            assert.equal(timers.size, 1);
            const timer = [...timers.values()][0];
            assert.equal(timer.delay, 4000);
            timer.callback();
            assert.equal(await pending, null);
            assert.equal(timers.size, 0);
        }
        for (const text of ['<html>error</html>', '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=123\nhttps://fixture.invalid/variant']) {
            assert.equal(await context.fetchPlaylist('https://fixture.invalid/backup', async () => new Response(text), 4000, true), null);
        }
        assert.match(await context.fetchPlaylist('https://fixture.invalid/backup', async () => new Response(clean), 4000, true), /#EXTINF:/);
        assert.equal(timers.size, 0);
    });

    test('synthetic resilience: ' + file + ' bounds a backup search and backs off failed searches', async () => {
        let now = 100000, tokens = 0;
        const { context } = harness(file, { Date: class extends Date { static now() { return now; } } });
        const { url, stream } = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
        context.getAccessToken = async (channel, type, timeout) => {
            tokens++;
            assert.ok(timeout > 0 && timeout <= 4000);
            now += timeout;
            throw new Error('fixture timeout');
        };
        const marked = clean.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION');
        await context.processM3U8(url, marked, async () => { throw new Error('unexpected fetch'); });
        assert.equal(now, 108000);
        assert.equal(tokens, 2);
        assert.equal(stream.BackupRetryAt, 111000);
        await context.processM3U8(url, marked, async () => { throw new Error('unexpected fetch'); });
        assert.equal(tokens, 2);
        now = 111001;
        await context.processM3U8(url, marked, async () => { throw new Error('unexpected fetch'); });
        assert.ok(tokens > 2);
    });

    test('synthetic resilience: ' + file + ' probes the pinned backup first right after a reload and never pins an ad-laden pick', async () => {
        const marked = clean.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION');
        for (const [pinned, cleanTypes, expectedType, expectedPin] of [
            ['popout', ['popout'], 'popout', 'popout'],
            [null, [], 'site', null]
        ]) {
            const tokens = [];
            const { context } = harness(file);
            const { url, stream } = registerStream(context, {
                IsShowingAd: true, HasConfirmedAdAttrs: true, PinnedBackupPlayerType: pinned, LastPlayerReload: Date.now()
            });
            context.getAccessToken = async (channel, type) => {
                tokens.push(type);
                return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'fixture', value: type } } }));
            };
            const realFetch = async input => {
                const requestUrl = new URL(String(input));
                if (requestUrl.hostname === 'usher.ttvnw.net') {
                    const type = requestUrl.searchParams.get('token');
                    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4d4028"\nhttps://fixture.invalid/' + type + '.m3u8\n');
                }
                const type = requestUrl.pathname.slice(1, -'.m3u8'.length);
                return new Response(cleanTypes.includes(type) ? clean : marked);
            };
            await context.processM3U8(url, marked, realFetch);
            assert.equal(tokens[0], pinned || 'site', 'first probe after a reload');
            assert.equal(stream.ActiveBackupPlayerType, expectedType);
            assert.equal(stream.PinnedBackupPlayerType, expectedPin);
        }
    });

    test('synthetic resilience: ' + file + ' processes query, v2 and relative media URLs from master playlists', async () => {
        for (const uri of ['https://fixture.invalid/index.m3u8?token=fixture', 'https://fixture.invalid/v1/chunked/stream', '../fixture/chunked?token=fixture']) {
            const masterUrl = 'https://usher.ttvnw.net/api/v2/channel/hls/fixture.m3u8?token=fixture';
            const mediaUrl = new URL(uri, masterUrl).href;
            const master = '#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4d4028"\r\n' + uri + '\r\n';
            const calls = [], processed = [];
            const { context } = harness(file, { fetch: async (input, options) => {
                const url = input instanceof Request ? input.url : String(input);
                calls.push({ input, options });
                return new Response(url === masterUrl ? master : clean);
            } });
            context.processM3U8 = async (url, text) => { processed.push(url); return text + '#fixture-processed\n'; };
            context.hookWorkerFetch();
            await context.fetch(masterUrl);
            assert.equal(context.StreamInfos.fixture.ResolutionList.length, 1);
            assert.equal(context.StreamInfos.fixture.ResolutionList[0].Url, mediaUrl);
            const controller = new AbortController();
            const request = new Request(mediaUrl, { headers: { 'X-Fixture': 'preserved' }, signal: controller.signal });
            assert.match(await (await context.fetch(request)).text(), /#fixture-processed/);
            assert.equal(calls.at(-1).input.headers.get('X-Fixture'), 'preserved');
            controller.abort();
            assert.equal(calls.at(-1).input.signal.aborted, true);
            await context.fetch(new URL(mediaUrl));
            await context.fetch(masterUrl);
            assert.equal(context.StreamInfos.fixture.ResolutionList.length, 1);
            assert.deepEqual(processed, [mediaUrl, mediaUrl]);
            assert.ok(calls.every(call => call.input !== undefined));
        }
    });

    test('synthetic resilience: ' + file + ' preserves enhanced variants without resolution during AVC rewriting', async () => {
        for (const codec of ['hvc1.1.6.L120', 'av01.0.08M.08']) {
            const avcUrl = 'https://fixture.invalid/avc.m3u8';
            const enhancedUrl = 'https://fixture.invalid/enhanced.m3u8';
            const unknownUrl = 'https://fixture.invalid/no-resolution.m3u8';
            const enhancedLine = '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="' + codec + '"';
            const unknownLine = '#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS="' + codec + '"';
            const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d4028"\n'
                + avcUrl + '\n' + enhancedLine + '\n' + enhancedUrl + '\n' + unknownLine + '\n' + unknownUrl + '\n';
            const { context } = harness(file, { fetch: async () => new Response(master) });
            context.hookWorkerFetch();
            const response = await context.fetch('https://usher.ttvnw.net/api/channel/hls/fixture.m3u8');
            assert.equal(await response.text(), master);
            const rewritten = context.StreamInfos.fixture.ModifiedM3U8;
            assert.ok(rewritten.includes(enhancedLine.replace(codec, 'avc1.4d4028') + '\n' + avcUrl));
            assert.ok(!rewritten.includes(enhancedUrl));
            assert.ok(rewritten.includes(unknownLine + '\n' + unknownUrl + '\n'));
        }
    });

    test('synthetic resilience: ' + file + ' rejects media and master playlist failures', async () => {
        for (const url of ['https://fixture.invalid/live.m3u8', 'https://usher.ttvnw.net/api/channel/hls/fixture.m3u8?token=fixture']) {
            const bodyError = new Error('fixture body failed');
            const { context } = harness(file, { fetch: async () => ({ status: 200, text: async () => { throw bodyError; } }) });
            context.hookWorkerFetch();
            await assert.rejects(context.fetch(url), bodyError);
        }
        const { context } = harness(file, { fetch: async () => new Response(clean) });
        context.processM3U8 = async () => { throw new Error('fixture parser failed'); };
        context.hookWorkerFetch();
        await assert.rejects(context.fetch('https://fixture.invalid/live.m3u8'), /fixture parser failed/);
        const response = new Response('unavailable', { status: 503 });
        const failed = harness(file, { fetch: async () => response }).context;
        failed.hookWorkerFetch();
        assert.equal(await failed.fetch('https://fixture.invalid/live.m3u8'), response);
    });

    test('synthetic resilience: ' + file + ' forwards GQL fetch inputs and captures every supported header format', async () => {
        const calls = [], updates = [];
        const window = { fetch: async (...args) => { calls.push(args); return new Response('{}'); } };
        const { context } = harness(file, { window });
        context.postTwitchWorkerMessage = (...args) => updates.push(args);
        context.hookFetch();
        await window.fetch('https://gql.twitch.tv/gql');
        await window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body: '{}' });
        for (const headers of [
            { 'x-device-id': 'fixture', authorization: 'OAuth fixture' },
            new Headers({ 'X-Device-Id': 'fixture', Authorization: 'OAuth fixture' }),
            [['X-Device-Id', 'fixture'], ['Authorization', 'OAuth fixture']]
        ]) {
            context.GQLDeviceID = null;
            await window.fetch(new URL('https://gql.twitch.tv/gql'), { headers });
            assert.equal(context.GQLDeviceID, 'fixture');
        }
        const request = new Request('https://gql.twitch.tv/gql', {
            method: 'POST', headers: { 'Client-Session-Id': 'session' }, body: '{}'
        });
        await window.fetch(request);
        assert.equal(context.ClientSession, 'session');
        assert.equal(calls.length, 6);
        assert.equal(calls.at(-1)[0], request);
        assert.equal(request.bodyUsed, false);
        assert.ok(updates.some(([key]) => key === 'UpdateAuthorizationHeader'));
        const body = JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { playerType: 'site' } });
        await window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body });
        assert.equal(JSON.parse(calls.at(-1)[1].body).variables.playerType, context.ForceAccessTokenPlayerType);
    });

    // Backup fixture: every token request answers a master whose single variant is named after the
    // player type, and media playlists come from playlistFor(type).
    function backupFixture(context, playlistFor) {
        const tokens = [];
        context.getAccessToken = async (channel, type) => {
            tokens.push(type);
            return new Response(JSON.stringify({ data: { streamPlaybackAccessToken: { signature: 'fixture', value: type } } }));
        };
        const realFetch = async input => {
            const requestUrl = new URL(String(input));
            if (requestUrl.hostname === 'usher.ttvnw.net') {
                const type = requestUrl.searchParams.get('token');
                return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4d4028"\nhttps://fixture.invalid/' + type + '.m3u8\n');
            }
            return new Response(playlistFor(requestUrl.pathname.slice(1, -'.m3u8'.length)));
        };
        return { tokens, realFetch };
    }
    const markedLive = clean.replace('#EXT-X-TARGETDURATION', '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n#EXT-X-TARGETDURATION');
    const playlistAt = (sequence, newest, marker = '') => '#EXTM3U\n#EXT-X-TARGETDURATION:2\n' + marker + '#EXT-X-MEDIA-SEQUENCE:' + sequence + '\n'
        + [2, 1, 0].map(back => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(newest - back * 2000).toISOString() + '\n#EXTINF:2.000,live\nhttps://fixture.invalid/seg-' + (sequence + 2 - back) + '.ts\n').join('');

    test('synthetic resilience: ' + file + ' renumbers a committed backup onto the native media sequence', async () => {
        const newest = Date.parse('2026-11-25T12:00:00Z');
        const native = playlistAt(10640, newest, '#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"\n');
        for (const align of [true, false]) {
            const { context } = harness(file);
            context.AlignBackupSequence = align;
            const { url, stream } = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { realFetch } = backupFixture(context, () => playlistAt(10630, newest));
            const result = await context.processM3U8(url, native, realFetch);
            assert.equal(stream.ActiveBackupPlayerType, 'site');
            assert.match(result, align ? /#EXT-X-MEDIA-SEQUENCE:10640\n/ : /#EXT-X-MEDIA-SEQUENCE:10630\n/);
            assert.equal(stream.BackupSequenceOffset, align ? 10 : null);
        }
        const { context } = harness(file);
        assert.equal(context.getBackupSequenceOffset(playlistAt(100, newest), playlistAt(100, newest)).offset, 0);
        assert.equal(context.getBackupSequenceOffset(clean, playlistAt(90, newest)).offset, 0, 'no PROGRAM-DATE-TIME means no shift');
        // A preroll: native numbered from 0, so the backup's oldest segments would land below 0 and are dropped.
        const shifted = context.shiftMediaSequence(playlistAt(13, newest).replace('#EXT-X-PROGRAM-DATE-TIME', '#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME'), -14);
        assert.match(shifted, /#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n/);
        assert.deepEqual(shifted.split('\n').filter(line => line.startsWith('https:')), ['https://fixture.invalid/seg-14.ts', 'https://fixture.invalid/seg-15.ts']);
    });

    test('synthetic resilience: ' + file + ' keeps ad-laden backup sessions and the active type while every backup has ads', async () => {
        for (const keep of [true, false]) {
            let now = 100000;
            const { context, messages } = harness(file, { Date: class extends Date { static now() { return now; } } });
            context.KeepBackupSessions = keep;
            const { url, stream } = registerStream(context, { IsShowingAd: true, HasConfirmedAdAttrs: true });
            const { tokens, realFetch } = backupFixture(context, () => markedLive);
            await context.processM3U8(url, markedLive, realFetch);
            const active = stream.ActiveBackupPlayerType;
            const firstTokens = tokens.length;
            assert.ok(active);
            assert.equal(stream.AllBackupsAdLaden, true);
            now += 2000;
            await context.processM3U8(url, markedLive, realFetch);
            assert.equal(stream.ActiveBackupPlayerType, active, 'stays on the active ad-laden type');
            if (keep) {
                assert.equal(tokens.length, firstTokens, 'kept sessions need no new token');
                now += 60000;
                await context.processM3U8(url, markedLive, realFetch);
                assert.ok(tokens.length > firstTokens, 'a session with 60s of ads is replaced');
            } else {
                assert.ok(tokens.length > firstTokens);
            }
            Object.assign(stream, { ConsecutiveAllStrippedPolls: 5, EarlyReloadTriggered: false, EarlyReloadCount: 0 });
            messages.length = 0;
            context.triggerEarlyReloadIfNeeded(stream);
            assert.equal(messages.filter(message => message.key === 'ReloadPlayer').length, 0, 'no early reload while every backup has ads');
            stream.AllBackupsAdLaden = false;
            context.triggerEarlyReloadIfNeeded(stream);
            assert.equal(messages.filter(message => message.key === 'ReloadPlayer').length, 1);
        }
    });

    test('synthetic resilience: ' + file + ' probes a clean active backup before the fast-autoplay type', async () => {
        const { context } = harness(file);
        const { url, stream } = registerStream(context, {
            IsShowingAd: true, HasConfirmedAdAttrs: true, ActiveBackupPlayerType: 'popout', ActiveBackupWasClean: true,
            LastBreakUsedEscapeHatch: true
        });
        const { tokens, realFetch } = backupFixture(context, () => clean);
        await context.processM3U8(url, markedLive, realFetch);
        assert.equal(tokens[0], 'popout');
        assert.equal(stream.ActiveBackupPlayerType, 'popout');
    });

    test('synthetic resilience: ' + file + ' reloads the player when an unregistered live playlist carries ads', async () => {
        let now = 100000;
        const { context, messages } = harness(file, { Date: class extends Date { static now() { return now; } } });
        const reloads = () => messages.filter(message => message.key === 'ReloadPlayer' && message.kind === 'untracked-ads').length;
        const unknown = 'https://fixture.invalid/unregistered.m3u8';
        assert.equal(await context.processM3U8(unknown, markedLive, null), markedLive, 'the playlist itself still passes through');
        assert.equal(reloads(), 1);
        await context.processM3U8(unknown, markedLive, null);
        assert.equal(reloads(), 1, 'one reload per 30s');
        now += 31000;
        await context.processM3U8(unknown, markedLive, null);
        now += 31000;
        await context.processM3U8(unknown, markedLive, null);
        assert.equal(reloads(), 2, 'two reloads per 10 minutes');
        now += 600000;
        await context.processM3U8(unknown, clean, null);
        await context.processM3U8(unknown, markedLive + '#EXT-X-ENDLIST\n', null);
        context.PictureByPicturePlaylists.add(unknown);
        await context.processM3U8(unknown, markedLive, null);
        assert.equal(reloads(), 2, 'clean, VOD and picture-by-picture playlists never reload');
        context.PictureByPicturePlaylists.clear();
        context.UntrackedReload = false;
        await context.processM3U8(unknown, markedLive, null);
        assert.equal(reloads(), 2);
    });

    test('synthetic resilience: ' + file + ' replaces a healthy player for worker recovery and unregistered ads', async () => {
        for (const kind of ['worker-recovery', 'untracked-ads']) {
            const h = recoveryHarness(file), skipped = [];
            h.context.postTwitchWorkerMessage = key => skipped.push(key);
            Object.assign(h.current.player.video, { readyState: 4, seekable: { length: 1, end: () => 13 } });
            const pending = h.context.doTwitchPlayerTask(false, true, kind);
            assert.equal(h.reloads.length, 1, kind);
            assert.equal(h.reloads[0].isNewMediaPlayerInstance, true);
            assert.equal(h.reloads[0].refreshAccessToken, true);
            assert.ok(!skipped.includes('ReloadSkipped'));
            h.context.doTwitchPlayerTask.recovery.cancel();
            assert.equal(await pending, false);
        }
    });

    test('synthetic resilience: ' + file + ' recovers a player worker created before vaft loaded', () => {
        const h = recoveryHarness(file), kinds = [];
        h.context.twitchWorkers = [];
        h.context.hookWindowWorker.workers = new WeakMap();
        h.context.doTwitchPlayerTask = (isPausePlay, isReload, kind) => kinds.push(kind);
        Object.assign(h.current.player.video, { readyState: 4, paused: false });
        const tick = () => h.context.checkUnhookedPlayerWorker(h.current);
        h.current.player.core.worker = { postMessage() {} };
        tick();
        h.advance(4900);
        tick();
        assert.deepEqual(kinds, [], 'waits 5s of playback');
        h.advance(200);
        tick();
        assert.deepEqual(kinds, ['worker-recovery']);
        h.current.player.core.worker = { postMessage() {} };
        tick();
        h.advance(5100);
        tick();
        assert.deepEqual(kinds, ['worker-recovery'], 'only one player reload');
        assert.equal(h.pageRefreshes.length, 1, 'then one page reload');
        assert.ok(h.session.get('twitchAdSolutions_unhookedPageReloadAt'));

        const again = recoveryHarness(file);
        again.session.set('twitchAdSolutions_unhookedPageReloadAt', '100000');
        again.context.twitchWorkers = [];
        again.context.hookWindowWorker.workers = new WeakMap();
        again.context.doTwitchPlayerTask = () => {};
        Object.assign(again.current.player.video, { readyState: 4, paused: false });
        again.current.player.core.worker = { postMessage() {} };
        for (let step = 0; step < 4; step++) {
            again.context.checkUnhookedPlayerWorker(again.current);
            again.advance(5100);
        }
        assert.equal(again.pageRefreshes.length, 0, 'at most one page reload per 10 minutes per tab');

        for (const hooked of ['identity', 'other-worker', 'vod']) {
            const quiet = recoveryHarness(file), quietKinds = [];
            const worker = { postMessage() {} };
            quiet.context.hookWindowWorker.workers = new WeakMap(hooked === 'identity' ? [[worker, 'confirmed']] : []);
            quiet.context.twitchWorkers = hooked === 'other-worker' ? [{}] : [];
            if (hooked === 'vod') quiet.current.state.props.content.type = 'vod';
            quiet.context.doTwitchPlayerTask = (isPausePlay, isReload, kind) => quietKinds.push(kind);
            Object.assign(quiet.current.player.video, { readyState: 4, paused: false });
            quiet.current.player.core.worker = worker;
            for (let step = 0; step < 3; step++) {
                quiet.context.checkUnhookedPlayerWorker(quiet.current);
                quiet.advance(5100);
            }
            assert.deepEqual(quietKinds, [], hooked);
        }
    });
}
