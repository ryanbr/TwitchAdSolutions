# TwitchAdSolutions

Fork of pixeltris/TwitchAdSolutions (archived). Remote `origin` = pixeltris, remote `master` = ryanbr.

## Worker Blob Serialization (CRITICAL)

Functions serialized via `.toString()` into the Web Worker blob CANNOT reference outer-scope variables. This includes: `processM3U8`, `stripAdSegments`, `hookWorkerFetch`, `getAccessToken`, `gqlRequest`, `hasAdTags`, `getMatchedAdSignifiers`, `notifyAdComplete`, `getStreamUrlForResolution`, `parseAttributes`, `getServerTimeFromM3u8`, `replaceServerTimeInM3u8`, `pruneStreamInfos`, `createStreamInfo`, `getWasmWorkerJs`, `videoCodecFamily`, `removeClientSideAdSlotMarkers`, `fetchWithTimeout`, `absolutizePlaylistUris`, `redactPlaylistForCapture`, `capturePlaylistPoll`.

`absolutizePlaylistUris` has to wrap **every** place a foreign playlist's text reaches the player. vaft has one such site (the backup variant fetch); video-swap-new has **three** — the backup variant fetch, the cached-backup shortcut, and the served backup **master**, which vaft never does. The backup master's base is `streamInfo.BackupEncodingsUrl`, stored beside `BackupEncodings`. The primary's own master is deliberately not rewritten: the player resolves it against that very request, so a rewrite could only introduce a difference.

- Declare variables in `declareOptions()` (also serialized) or in the inline blob template literal
- To pass window-scope values to the worker, inject after `declareOptions(self)`: e.g. `ReloadPlayerAfterAd = ${ReloadPlayerAfterAd};`
- Regex hoisting or referencing outer-scope variables from these functions causes `ReferenceError`

## Files

Synced pairs (same logic, different format):
- `vaft/vaft.user.js` + `vaft/vaft-ublock-origin.js`
- `vaft/vaft_testing.user.js` + `vaft/vaft-testing-ublock-origin.js`
- `video-swap-new/video-swap-new.user.js` + `video-swap-new/video-swap-new-ublock-origin.js`
- `video-swap-new/video-swap-new-ublock-origin-testing.js` (testing only)
- `strip/strip.user.js` (standalone)
- `vaft/twitch-brave-fix.user.js` + `vaft/twitch-brave-fix-ublock-origin.js` — Brave fingerprint workaround, independent of the ad-block scripts and separately versioned (`@version` only, no `ourTwitchAdSolutionsVersion`). The userscript carries the GM_xmlHttpRequest retry path; the uBlock variant is JS-surface spoofs only. Both were missing from CI validation until v1.3.2.

uBlock files have `twitch-videoad.js text/javascript` as line 1 (not valid JS — uBlock resource header).

## Naming Differences

| | vaft | video-swap-new | strip |
|---|---|---|---|
| Signifiers | `AdSignifiers` | `AD_SIGNIFIERS` | N/A |
| URL patterns | `AdSegmentURLPatterns` | `AD_SEGMENT_URL_PATTERNS` | N/A |
| Player type | `ForceAccessTokenPlayerType` | `OPT_FORCE_ACCESS_TOKEN_PLAYER_TYPE` | `ForceAccessTokenPlayerType` (default `site`) |
| Reload after ad | `ReloadPlayerAfterAd` | `ReloadPlayerAfterAd` | `ReloadPlayerAfterAds` |

## Versions

Bump `@version` (userscript header) and `ourTwitchAdSolutionsVersion` together for functional changes. Current: vaft 68.5.34/120, video-swap-new 1.97/65, strip 1.10/27, twitch-brave-fix 1.3.2. Testing: vaft 706.0.0/706, video-swap-new -/631.

## localStorage Config

All read at init, injected into worker blob:
- `twitchAdSolutions_reloadPlayerAfterAd` — `true`/`false`, default `true`
- `twitchAdSolutions_playerType` — string, default `popout`
- `twitchAdSolutions_pinBackupPlayerType` — `true`/`false`, default `false` (vaft default `true`)
- `twitchAdSolutions_hideAdOverlay` — `true` to hide the internal `.tas-adblock-overlay` banner (SDA wrapper hide always runs), default not set
- `twitchAdSolutions_reloadCooldownSeconds` — number, default `30` (0 to disable)
- `twitchAdSolutions_disableReloadCap` — `true` to revert to unlimited reloads
- `twitchAdSolutions_driftCorrectionRate` — number, default `1.1` (0 to disable)
- `twitchAdSolutions_earlyReloadPollThreshold` — number, default `3` (0 to disable; thin cache overrides to 1)
- `twitchAdSolutions_preferLowQualityBackup` — hybrid mode (sticky escape hatch + autoplay last-resort backup), default `true`; set to `false` to disable (vaft only)
- `twitchAdSolutions_backupSwapFirst` — on ad detect, immediately swap to backup player-type m3u8 (TTV-AB-style) instead of sticky CSAI strip. Default `true` as of v63.0.0; set to `false` for legacy strip-first path (vaft only)
- `twitchAdSolutions_fastAutoplayFirstTry` — opt-out (default `true` as of v67.1.0). Prepend autoplay (360p) to position 0 of the iteration when the prior break committed autoplay via PreferLowQualityBackup escape hatch. Saves ~1.5-2s of probe-loop buffering. Auto-resets when a Source-tier type wins (channel recovered) so quality returns to full automatically. Set to `'false'` to force full Source-tier probe on every break (vaft only)
- `twitchAdSolutions_recoverFromSilentMute` — opt-out (default `true`). On hard reload, if the element is already muted but vaft has successfully unmuted at any point earlier this session, recover via the 5500ms backstop (Twitch's silent re-mute pattern — issue #200). Disable via `'false'` if you deliberately mute mid-session and want that preserved across reloads. Users muted from session start are always respected (vaftEverUnmuted=false short-circuits the recovery check). vaft only.
- `twitchAdSolutions_disableAdSpoofing` — opt-in via `'false'` (default `'true'` — spoofing is OFF). When enabled, on ad detect vaft fires the GQL ad-tracking beacons (`video_ad_impression`, `video_ad_quartile_complete` × 4, `video_ad_pod_complete`) that Twitch's player would have sent if the ad had played normally. Originally intended to mimic the ad-completion signal Twitch expects and may reduce detection escalation — but the always-100%-watched + audible + visible beacon pattern may itself fingerprint as anomalous (silently, without GQL rejection) and trigger detection escalation in the other direction (observed correlation with CSAI ads reaching committed backups + TTV-AB maintainer hypothesis). Default flipped from on→off after v68.2.0. Set to `'false'` to re-enable (for A/B testing whether spoofing affects ad break duration / CSAI escalation on your channels). Failures swallowed (never blocks ad-block flow). vaft only.
- `twitchAdSolutions_capturePlaylists` — opt-in diagnostic, default off. Captures up to 40 media playlists (raw + processed, plus the leak count and matched signifiers) into `window.__tasCapture`; `window.tasCaptureFixture()` shapes them for `tests/fixtures/`. **Redaction runs in the worker, before anything leaves it** (`redactPlaylistForCapture`) — a capture exists to be pasted into a public issue, so redacting at the point of capture rather than in the instructions is the whole safety property. Procedure and the still-missing playlist shapes are in `DEBUG.md`. vaft only (v68.5.32)
- `twitchAdSolutions_disableVodAdBlock` — opt-out via `'true'` (default off = feature on). Disables blocking of client-side ad requests (`edge.ads.twitch.tv`, `amazon-adsystem.com`) on replay pages (`/videos/<id>`, `/<channel>/v/<id>`). Live pages are never affected — the pathname test runs before anything else. vaft only (v68.5.20, #265)
- `twitchAdSolutions_disableInAdGapSeek` — opt-out via `'true'` (default off = feature on). Disables the in-ad frozen-buffer-gap seek (TTV-AB #33 mirror) for A/B isolation of mid-break pause/loading-circle reports. In release since v68.5.17; testing since v660.
- `twitchAdSolutions_disableInAdFreezeReload` — opt-out via `'true'` (default off = feature on). Disables the in-ad frozen-playhead reload escalation (v662, audio-gap CSAI backstop) for A/B isolation. vaft testing only.
- `twitchAdSolutions_disableOfflineGuard` — opt-out via `'true'` (default off = guard on). While `navigator.onLine` reads `false` **and** the worker's m3u8 polling has been quiet >6s, budget-spending stall fixes (reload cap, wedge escalation, loading-circle reload) are skipped rather than burned on requests that cannot succeed. The polling cross-check exists because `onLine === false` can misreport on VPN/interface churn, and every use of the flag suppresses a fix. Set `'true'` if recovery should always be attempted regardless. Mirrors TTV-AB 25.0.0 (v68.5.9)
- `twitchAdSolutions_disablePostBreakWedge` — opt-out via `'true'` (default off = feature on). Disables the post-break video-wedge recovery (v667/v68.5.0, TTV-AB _checkPostBreakWedge mirror) for A/B isolation.
- `twitchAdSolutions_disableBackgroundResume` — opt-out via `'true'` (default off = feature on). Disables the hidden-tab resume guard (v672, issue #255): a Twitch-initiated pause while the tab is hidden is resumed with a retry chain (strike-capped so a deliberate media-key pause is respected) instead of staying paused until tab focus. vaft testing only.

## Replays (VODs)

Replays bypass every ad mechanism in vaft: the playlist comes from usher `/vod/`, not `/channel/hls/`, so `processM3U8` finds no `streamInfo` and returns it untouched, and the buffer monitor gates on `content.type === 'live'`. Replay ads are client-side only. Since v68.5.20 the fetch and XHR hooks fail those requests on replay pages (`shouldBlockVodAdRequest`), after the CSAI counter so the tally survives. The pathname test gates everything, so live pages take the old path unchanged.

## CSAI vs SSAI

- **SSAI** (Server-Side Ad Insertion) — ads embedded in m3u8 segments. Blockable by stripping.
- **CSAI** (Client-Side Ad Insertion) — ads delivered via `edge.ads.twitch.tv`, outside m3u8. Not blockable at m3u8 level. Detected via fetch/XHR hooks for logging only.
- When `hadStrippedSegments === false` (CSAI-only), skip reload entirely to prevent cascade.

## Key Architecture (vaft)

- **Buffer monitor** (`monitorPlayerBuffering`) — polls player state every 1-3s (visibility-aware). Detects stalls, fires pause/play or reload. The tick body is wrapped in `try`/`finally` so an exception cannot kill the loop (the throw still propagates and stays visible), and the reschedule stores its timer on `monitorPlayerBuffering.timer` and clears the pending one first — the `visibilitychange` hook fires an extra tick, and without that cancel each hidden→visible transition left another loop running alongside (v68.5.14).
- **Reload cooldown** — 30s default, auto-escalates to 90s if 3+ reloads in 5 minutes.
- **Reload cap** — buffer monitor reloads at most once per recovery window (`recoveryReloadUsed`).
- **Grace periods** — 15s after reload, 10s after backup switch. Buffer monitor skips fixes during these.
- **Drift correction** — `startDriftCorrection(videoElement)` shared function. 1.1× playback rate, 30s safety timeout. Restarts fresh on re-entry (clears stale timers). Used by post-reload drift and buffer gap seek.
- **Reload routing** — worker → main `ReloadPlayer` messages carry a `kind` field. `doTwitchPlayerTask(isPausePlay, isReload, reloadKind)` picks `setSrc` params: `kind === 'early'` → hard reload (`isNewMediaPlayerInstance: true, refreshAccessToken: true`, new session); otherwise soft reload. The two flags are **not** coupled: on Apple touch devices `iosSoftReload` downgrades `isNewMediaPlayerInstance` to false while `refreshAccessToken` stays true (v68.5.5 — not yet validated on a device). The pre-mute block's restore + 5500ms backstop half is armed whenever `refreshAccessToken` is set, not just on a hard reload (v68.5.8); the pre-mute itself stays hard-reload-only (`didPremute`). Early reload sites (both sticky + normal paths) send `kind: 'early'`; post-ad reload sites send `'post-ad'` when `SoftReloadNoStrip` is on and the break stripped nothing (v68.5.0), `'early'` otherwise. HEVC force reload stays soft (codec change, no strip involved). Hard reload flushes the MediaSource buffer — required after strip activity (BLANK_MP4 injection, recovery replay) to avoid audio/video desync from accumulated timestamp drift.
- **Early reload** — fires during prolonged all-stripped freeze. Threshold: 3 polls (~6s), or 1 poll when recovery cache <3 segments (thin-cache fast path). Budget: `max(1, PodLength)` or `max(2, PodLength)` when thin. `EarlyReloadTriggered` resets on "still ads" (both sticky + normal paths) to allow budget-based re-fire. Override via `twitchAdSolutions_earlyReloadPollThreshold`.
- **In-ad buffer-gap seek** — during a break the main stall recovery is gated `!inAdBreak` and the strip recovery only runs while stripping, so a CSAI break can leave a frozen-at-gap backup with no recovery. Seeks past the buffered hole after 3 frozen ticks with `readyState < 3`, live streams only. Opt out with `twitchAdSolutions_disableInAdGapSeek`. The `DisableInAdFreezeReload` escalation beside it in the testing scripts is a **separate** feature and is testing-only.
- **Sticky CSAI fast path** — once a break enters CSAI fast path (all segments live), stays on it for the whole break. Has its own early-reload trigger + `EarlyReloadAwaitingResult` check (normal-path check unreachable due to early return).
- **Latency-aware reload health check** — measures `seekable.end - currentTime` before skipping post-ad reload. If >7s behind live or seekable unavailable/garbage, proceeds with reload. Guards against 2^30 sentinel values via `Number.isFinite` + 3600s cap.
- **User pause intent** — tracks video pause/play events to distinguish user vs script pauses. `weJustPaused` only resets when player wasn't paused (guards against clearing intent during stall recovery).
- **IVS WASM error handling** — the worker can fire a `RuntimeError` from inside Amazon's compiled WASM. An `error` event is **not** fatal: field logs show the same worker blob (identical blob id across reloads) serving playlists afterwards, and a hard reload does **not** replace the worker. So the handler records the error and **watches for 5s** rather than reloading (v68.5.19, mirrors TTV-AB 28.0.2). Any one of three signals means leave the stream alone: `lastWorkerPollAt` advanced, the playhead advanced, or something else reloaded meanwhile. Only a worker quiet on all three gets a hard reload. `playerBufferState.ivsCrashTimes` caps real instability at 3 in 60s; the per-worker `crashed` latch only collapses one crash's burst of events and **re-arms on every outcome**, without which a long-lived worker would contribute at most one entry to that window and the cap could never engage. Note this path calls `doTwitchPlayerTask` directly, so the worker-side reload cooldown does not apply (the comment claiming it did was wrong, corrected v68.5.16).
- **Hidden pages decode no video.** Chrome's background video-track optimisation disables the video track for a hidden MSE page after a few seconds: decode stops while audio and `currentTime` keep advancing. Any check that infers a stall from "time moving, frames not" therefore fires on every background tab. The post-break wedge check had no visibility condition and hard-reloaded healthy streams after ~11s hidden (v68.5.31); it now skips hidden ticks **and drops the frame baseline**, without which the first visible tick manufactures full evidence from the hidden span. PiP still evaluates — those frames are presented. The position-jump drift detector is gated the same way, as a visibility check rather than an elapsed-time correction, because `state.position` batch-jumps ~60s per ~12s while visible anyway and the 1.1x cannot move it.

  **Gating a check on visibility is only half of it — invalidate its baseline too.** Any per-tick comparison whose baseline keeps moving while hidden will fire exactly once on return, comparing the whole hidden span against a threshold sized for one tick: the false positive moves rather than disappears. The wedge check resets `wedgeLastTime`/`wedgeLastFrames`; the position detector sets `positionBaselineStale` and skips one comparison, since its baseline cannot simply be zeroed (the stall detector compares against `playerBufferState.position` too). This was missed in the first cut of v68.5.31 even though the same reasoning had just been applied one function above.

  Note this does **not** make the script reload-free while hidden: the stall path reaches `doTwitchPlayerTask` independently and has no visibility gate. It cannot false-fire when hidden (`positionFrozen` needs both `state.position` and `currentTime` unchanged, and both keep advancing), so a hidden reload from there means a genuine stall.
- **Stale player ref** — `playerForMonitoringBuffering = null` on reload to force re-acquisition.
- **StreamInfo factory** — `createStreamInfo()` declares all fields up-front (55 fields vaft, 35 fields video-swap-new; `tests/test-shipped.js` asserts these counts, so a new field means updating this line). Serialized into worker blob.

## GQL Request Matching

The window `fetch` hook must identify Twitch's GQL endpoint by **exact `origin` + `pathname`**, never `url.includes('gql')`: on a match it captures `Authorization` / `Client-Integrity` and rewrites the request body, so a loose match lets a third-party request poison the credentials the worker sends to Twitch (surfacing as "no backup found", far from the cause). Reject embedded-credential URLs too. Normalise the argument first — `fetch()` accepts a string, a `URL` or a `Request`, and gating on `typeof url === 'string'` silently skipped the latter two. Read headers through the `Headers` API, not plain-object indexing, since `init.headers` may be a `Headers` instance or live on the `Request`. Guard every `init.*` dereference: a missing `init` used to throw a `TypeError` out of our hook and kill the caller's own request (v68.5.29). Read each header into a local rather than calling `.get()` repeatedly — `Headers.get()` normalises the name per call, unlike the plain-object indexing it replaced.

Field note (v117): fixing this started capturing `Authorization`, which the old hook missed — the `GQL headers captured` line is absent from every pre-v68.5.29 log and present from v117 on. Since `getAccessToken` sends `'Authorization': AuthorizationHeader` unconditionally, backup token requests were previously **anonymous** (Twitch accepts unauthenticated `PlaybackAccessToken` requests, so nothing looked wrong). They are authenticated now. That is the intended behaviour, but it is also the variable that drives ad treatment, so suspect it first if ad behaviour shifts across that version. `Client-Integrity` is still never captured, and backups work without it.

The CSAI line `const csaiType = ...` exists in **both** the fetch and XHR hooks. Only the fetch hook has the normalised `requestUrl`, so a blanket replacement breaks XHR — anchor on the fetch hook's own `requestUrl.includes('edge.ads.twitch.tv')` guard.

## Debug Logging

All logs use `[AD DEBUG]` prefix. Logs in `.toString()` functions must use `console.log` directly. Some logs are deduped (once per ad break or once per page load) to prevent console spam.

**Timing measurements must stay in one clock, and it must be the playlist's.** `getDeclaredAdWindow()` reads `START-DATE` + `DURATION` from the stitched-ad DATERANGEs (the ads' real end), and `getPlaylistEdgeMs()` reads the last `#EXT-X-PROGRAM-DATE-TIME` (the playlist's leading edge, advancing one segment per poll). Both are in Twitch's time base, which is the only way the subtraction means anything — `getServerTimeFromM3u8` exists in this file precisely because client and server clocks disagree. Do **not** use `X-SERVER-TIME` as a clock: it is the pod's creation time and does not move between polls. And note `AdBreakStartedAt` is `Date.now()` at *detection*, which lags the ad's real start (5.06s in the captured fixture), so the logged break `duration` cannot be subtracted from the declared `DURATION`.

Note `streamInfo.CleanPlaylistCount = 0;` appears **twice** — at 12-space indent in the per-poll ad-laden path and at 16-space in the break teardown. A patch anchored on it can match exactly once and still pick the wrong branch, which is how v68.5.34's per-poll refresh first landed in the teardown where it was dead code. Anchor on `if (!DisableAdSpoofing) {` for the per-poll ad-laden path; it is a code line, so it survives the uBlock variants' comment trimming.

The tail is **reported, not acted on** (v68.5.34). Ending a break on a computed timestamp would re-open the premature-ad-end failure the 3-clean-poll rule exists to prevent; that threshold went 1 → 2 → 3 because Twitch serves clean playlists mid-break. Measure before changing control flow.

**When a logged quantity can go negative, phrase the sign; do not print a negative.** `tail: -14.2s past declared ad end` and `(detected -3.0s before it)` both make the reader do arithmetic the log should have done, and both are real: a break can end before the declared ad end (Twitch truncating a pod, the no-live-segments escape) and detection can land after it (a lingering DATERANGE, a late first poll). Fixing one of a pair while leaving its twin two lines away happened repeatedly in v68.5.34 — check the sibling.

**A log line must not state more than it knows.** The ad-detected line printed `podLength * 30` as an "expected" duration, which read as ground truth and made every expected-vs-actual comparison in a field log meaningless; Twitch declares the real length on the stitched-ad DATERANGE (`DURATION=`), one attribute from the number being invented (v68.5.33). The CSAI-only line said "clearing backup without player action" one statement before a hard reload. Both were cosmetic in the code and expensive in diagnosis.

Prefer **counter-based** dedupe (first, then every Nth, with the running total) over a time window for anything that can recur indefinitely. A time window silently becomes a permanent trickle if the condition lasts longer than assumed — which is what happened to the `twitch-maf-ad` line, whose 30s window was written believing the marker only appears for an ad slot's duration (field logs show minutes, outside breaks included). `tests/test-shipped.js` asserts that 120 removals produce 3 lines rather than a per-interval drip.

Upstream attribution (TTV-AB versions, issue numbers) belongs in **comments, not console output**: it is provenance for maintainers and noise for users. A test asserts no `[AD DEBUG]` line carries it.

## Validation

`npx acorn --ecma2022 file.js` (skip line 1 for uBlock files: `tail -n +2 file.js | npx acorn --ecma2022`). GitHub Actions validates on push/PR.

Two test suites run in CI alongside that, both dependency-free (`node tests/<file>`, well under a second together — about 0.3s at the time of writing, having been ~0.08s before the shipped-source evaluations and the captured fixture. Deliberately not a precise figure: it is machine-dependent, so it cannot be enforced the way the `createStreamInfo` field counts are, and an unenforceable number stated precisely just rots):
- `tests/test.js` — the older suite. Keeps its **own copies** of the functions under test, so a copy can drift from the script that ships. It no longer has a perf harness of its own: `benchmark.js` measures the shipped code now.
- `tests/benchmark.js` — the perf harness. It loads the shipped functions through `extract.js`'s shared `workerScope()`, so it cannot drift; it previously kept its own copy and spent 65 versions measuring a function that no longer existed. The `pixeltris` side is a frozen copy on purpose (upstream is archived). Current: the full ad cycle is ~8.8µs per poll, 1.37x the baseline — tens of microseconds per second in practice, so the hot path is not worth optimising. `test-shipped.js` asserts the harness still extracts rather than copies.
- `tests/test-shipped.js` — loads function text out of the real scripts via `tests/extract.js` (slices `    function NAME(` through the first `    }`), so it cannot pass against a stale copy. Also asserts the helpers ported verbatim stay byte-identical across all four vaft files, and guards `test.js`'s copied `AdSignifiers` against `declareOptions`. Add tests for new helpers here, not to the copies.

Byte-identical parity is **not** an invariant for pre-existing functions: the uBlock variants carry trimmed comments and log text, and the testing scripts may diverge outright.

`stripAdSegments` has behavioural tests in `test-shipped.js` built on a **real worker scope**: the shipped `declareOptions` supplies every binding it reads (signifiers, URL patterns, the two regexes, `AdSegmentCache`) and the shipped `createStreamInfo` supplies the StreamInfo, so no constant is copied. Reuse `workerScope()` there for anything else in the strip path. Note the strip path deliberately **keeps** ad lines in the playlist and only caches their URLs — the fetch hook serves `BLANK_MP4` for cached URLs, and removing the lines would renumber the playlist under the player.

**Verify that a test can fail.** Three separate harness defects in one session each reported success while checking nothing, so treat a green suite as a claim to be tested:
- **`check()` is synchronous.** An `async` test body returns a promise, its assertion failures surface as unhandled rejections, and the test passes unconditionally — 56 assertions did exactly that. `check()` now throws if a body returns a promise, so this fails loudly instead.
- **A mutation script must assert its own patch applied.** Two mutation runs silently matched nothing (shell escaping once, a string that appears twice the other time) and reported "nothing caught", which reads identically to "the code is fine". Count the matches and exit non-zero on anything but 1.
- **An uncaught mutation means the test is too weak, not that the code is right.** Replacing a branch condition with `false` slipped past assertions that checked the branch's *contents* and ordering; asserting the condition text itself caught it.

`tests/fixtures/preroll-stitched-ad-2026-11-08.json` is a **real** captured pre-roll (6 polls, all-ads, six DATERANGE classes, `MEDIA-SEQUENCE` pinned at 0 while the window grows 4→9). Use it for anything in the strip path where realistic input matters, and note three things: its ad URLs match no `AdSegmentURLPatterns` entry, so detection there rests entirely on signifiers; its own `expect.leakedAdSegments: 0` **is** the assertion to use — upstream defines leaked as non-live output segments whose URL is not in `AdSegmentCache`, which already accounts for our keeping the lines, so it measures the end-to-end question (would the player fetch real ad media?) rather than a component of it; and it is a frozen snapshot, so green means "correct for the captured shape", not "correct today".

`processM3U8` still has none. It is async and reaches `StreamInfosByUrl`, `postMessage`, `getAccessToken` and the network, so it needs stubs for all of those rather than a prelude; that is the next step, and the backup-search paths are where the value is.

## Testing

Testing files include experimental features (ad completion spoofing, lower thresholds, removed pruneStreamInfos). Don't apply to main scripts without explicit request.

Testing-only functions also serialized into the worker blob (same no-outer-scope rule as the shared list above): `parseBackupCandidate` (v692). `absolutizePlaylistUris` was promoted to the release pair in v68.5.22.

**Backup variant selection** (`getStreamUrlForResolution`, identical in all four files since v68.5.24) picks in this order, and the ordering is the safety property: within the **same codec family** — exact resolution + frame rate (returns immediately), then exact resolution, then a matching `VIDEO` group name, then closest by area. Only if no same-family variant exists at all does it fall to a variant with an unrecognised codec (logged once per break), and last to a known different family (logged once per break as an error-4000 risk). The `VIDEO`-name match lives **inside** the same-family tier on purpose: matching a rendition name across codec families is exactly the splice the tiering exists to prevent. The two once-per-break log flags live on `streamInfo`, so the call site must pass it.

`parseAttributes` normalizes a leading `#TAG:` itself, so callers may pass a whole playlist line or just the attribute section. Keep it that way: two callers pass whole `#EXT-X-STREAM-INF` lines, and a copy without that normalization silently drops each line's **first** attribute (the mangled key simply never matches a lookup). `tests/test-shipped.js` asserts all four files carry identical text. Testing-script-only changes commit directly to master; PRs are for release scripts.

## Backup Player Types

- **vaft**: `embed`, `site`, `popout`, `mobile_web` (autoplay removed — gets stuck in loading circle on transition back)
- **vaft (both pairs since v68.5.23)**: also `site-PS4`, which `PrerollOnlyBackupPlayerTypes` drops from the iteration on a **midroll** — twizen measured it clean on prerolls but contaminated on midrolls within seconds, and local logs agree (3/3 midrolls, 2026-12-01 — the "2/2" in v696's changelog entry was the tally when that entry was written, and is left as the point-in-time record it is). Gating it there costs nothing and leaves the preroll case, the only untested one, probing itself on the next cold start.

  **Status as of 2026-12-01: both halves now confirmed locally.** The gate: three release logs (two v110, one v114) show four Source types probed and never five, so `site-PS4` is reliably dropped on midrolls and costs nothing there. The candidate: **2/2 prerolls clean** (v114 and v117, both on channel `pgl`, first reached by channel-surfing onto an unfollowed channel — so the mechanism is confirmed twice but on one channel only, which says nothing yet about the breadth of the 41/41 claim). It was probed first and won outright — `Blocking ads (site-PS4) — backup found in 753ms`, no `Backup stream (site-PS4) also has ads` line, no reorder, no fallthrough — and the break stayed on a **Source-tier** backup for its 52.7s instead of dropping to autoplay's 360p. Every midroll in the same logs needed ~2.4-4.0s of probing and ended at 360p, so on a preroll this is worth both the quality and about 3s.

  That is n=1, so it confirms the mechanism rather than the 41/41 rate, and the claim stays inherently fragile: `platform: ps4` is sent from a browser with a web User-Agent, web `Client-ID` and web integrity token, so Twitch need only check that the platform claim agrees with the rest of the request. Expect it to stop working without notice. Removal criterion unchanged: if a preroll ever logs `Backup stream (site-PS4) also has ads`, take the whole platform-suffix apparatus out rather than leave it. If removing, drop `'site-PS4'` from `BackupPlayerTypes` and empty `PrerollOnlyBackupPlayerTypes` — **do not** delete `parseBackupCandidate()`, which is now the single place the platform is computed for every candidate, including `autoplay`'s `android`. A candidate may carry a platform suffix (`-PS4`, `-PS5`, `-ANDROID`, `-IOS`, `-WEB`), which `getAccessToken` splits into the GQL `playerType` + `platform` pair. The release pair still hardcodes `platform` to `web` for everything except `autoplay`, so its whole Source tier shares one platform. Rationale: chardido/twizen-adblock measured `site`+`ps4` clean at full quality on 41/41 channels with active **prerolls** (2026-11-26) while every `web` form received the break; their captures also show **midrolls** reach `site/ps4` within seconds, so this is expected to help prerolls and cold starts only. `realPlayerType` deliberately does **not** strip the platform suffix — a contaminated `site`/web must not lock out `site`/ps4, they are different sources. Both halves of the recipe are sent (v692): `parseBackupCandidate()` — shared by `getAccessToken` and the usher URL, and serialized into the worker blob — gives the GQL token its `playerType`+`platform` pair, and the usher `player_type` param is set to the same real playerType. That only happens for a candidate carrying a suffix; every other candidate keeps inheriting the page's param, so the experiment stays isolated.
- **video-swap-new**: `embed`, `popout`, `mobile_web` (autoplay + picture-by-picture removed)

## Ad Overlay Hiding

`hideTwitchAdOverlays()` hides two ad types during ad blocking:
- **Stream display ads (SDA)** — via exact `[data-test-selector="sda-wrapper"]` selector, no parent walking
- **Separate `<video>` ad elements** beside the player and in chat (#249) — hidden, muted and paused (a `display:none` video still plays audio), marked `dataset.tasAdHidden = '1'`, and restored when the element is recycled onto real content. Two detection signals, mirroring TTV-AB's `_isIndependentVideoAd`:
  1. **Amazon ad-CDN host** (`media-amazon.com`) on `currentSrc`, the `src` attribute or any `<source>` child. Cannot false-positive on the live stream: MediaSource always gives the primary player a `blob:` URL.
  2. **`aria-label` on the element** — exactly `video advertisement` or prefixed `this advertisement`, or an `aria-labelledby` pointing at a *hidden* sibling (v68.5.10, TTV-AB 24.0.0/#93 — Twitch also serves these from other hosts with custom labels). Weaker, so it is gated on: non-`blob:` source, host not Twitch-owned (`twitch.tv`/`ttvnw.net`/`twitchcdn.net`/`jtvnw.net` — a clip or VOD plays from a Twitch CDN over a plain URL), and the element confirmed not to be the player's own. With the player handle unavailable (nulled across reloads) only an already-marked element stays suppressed, which is what stops the ad flashing with sound through a player restart. English-only, as upstream is.

**Visibility is not trustworthy — always call `isDocumentHidden()`, never `document.hidden`.** FFZ redefines that getter on the document instance in `installVisibilityHook()`, and every visibility-gated path then takes the wrong branch: the tab-focus handler resumed user-paused videos (#245), the hidden-tab poll backoff never engaged, and the testing scripts' background-resume guard (#255) was unreachable. `isDocumentHidden()` is module scope in all seven scripts, byte-identical, and reads the native getter from `Document.prototype` via `Object.getOwnPropertyDescriptor` — **not** `document.__lookupGetter__('hidden')`, which walks from the instance up and returns an own-property override, so it reads the lie unless captured before the override was installed. It is main scope only: a reference from a worker-serialized function is a `ReferenceError`. Tests fail the build on any direct `document.hidden` outside its own fallback.

Scope of FFZ's override, since it is easy to overstate (and v68.5.25-26 did): the getter returns `false` only while PiP is active or `player.force-visible` is set, and `installVisibilityHook()` returns early unless `document.pictureInPictureEnabled` — which **Firefox does not implement, so FFZ never installs it there at all**. The reader is still right to be defensive, but a Firefox report is not explained by it.

**A reload can land the element paused, and nothing else recovers it.** FFZ's audio compressor replaces the `<video>` on every `player.load()` without carrying playback intent (FrankerFaceZ/FrankerFaceZ#1855, never merged), so our own reload can leave a paused element. The monitor's stall branch requires `!player.isPaused()` — a paused player is *excluded* from stall detection, not merely delayed by the grace period — and the loading-circle check only runs while stripping. The post-reload block at 3000ms therefore resumes a paused element itself (v68.5.28), guarded on `userPauseIntent` and placed before the drift correction. The `player.play()` right after `setSrc` does not cover this: it runs before any replacement element exists.

**Never treat an empty `played` range as "the user cannot have paused this".** `setSrc({ isNewMediaPlayerInstance: true })` replaces the `<video>` on every hard reload, and FFZ's audio compressor replaces it on every `player.load()` (FrankerFaceZ/FrankerFaceZ#1855), so a fresh element is routine mid-session. v68.5.25 used that premise as a resume licence and reintroduced #245 from our own code; v68.5.27 removed it. Only `sawHidden && wasVideoPlaying` licenses a resume. A resume also requires `sawHidden` — having actually observed this tab go hidden while playing — or a confirmed-empty `played` range, which is what keeps background-tab autoplay working for a tab that loaded hidden and so never produced a transition to observe. An unreadable `played` is not never-played. Do **not** gate the resume on `userPauseIntent`: Twitch's ad pause fires a pause event the script did not cause, which sets that flag, so honouring it blocks the resume the handler exists for. All four vaft files clear it instead, licensed by the `sawHidden` evidence. Tests in `test-shipped.js` cover both halves on a fake document whose getter lies the same way.

Resolve the player element with `getPlayerVideoElement()`, never `document.getElementsByTagName('video')[0]`. A test fails the build on any `videos[0]` outside a comment in the vaft files; video-swap-new still resolves by DOM order, as it has no such helper.

Both signals feed one `isAdVideo` flag, which also gates the restore branch — a label-detected ad would otherwise be un-hidden on the next tick.

Called on every buffer monitor tick. The SDA hide guards via `dataset.tasHidden` to skip already-hidden elements; the video-ad hide re-asserts its inline style every tick, since a React re-render can drop the style while keeping the element.

**Previously removed:**
- Turbo promo / "allow ads" overlay hide (PR #143) — used `.player-overlay-background` which is Twitch's generic modal scrim (also used for content gates, error dialogs, subscription warnings). Too broad to use safely.
- Ad-break-card text match (PR #141) — scanned `span/p/h1/h2/h3` text for "taking an ad break" phrases then walked up via fuzzy `[class*="overlay"]` + `parentElement` fallback. Could hide player controls on false matches. TTV-AB doesn't attempt this either.

Only keep overlay hides that use exact attribute selectors with no parent walking.
