## Unreleased

- VAFT and video-swap-new no longer treat `twitch-trigger` and `twitch-maf-ad` as ad signifiers; both are recorded as known non-ad metadata instead. Their exact patterns were a latent false positive if Twitch placed `CLASS` before `ID`. The captured playlists here put `ID` first, so that ordering does not trigger today; upstream's larger playlist scan found `twitch-trigger` on every one of 4,664 polls and `twitch-maf-ad` on 1,310 of 4,603 clean polls. Evidence classification: synthetic edge case (preventive hardening); no captured or live playlist in this repository exercises the `CLASS`-before-`ID` path, so an actual false-positive playback path is not observed.
- Validation: the synthetic class-first regression fails before the fix and passes after it in both scripts and formats; clean captured-playlist tests, the Node suite, and lint pass. No live playback validation is claimed.
- Handle HLS media URIs separated from `EXTINF` by tags. Match cached ads by exact byte range when a URI is shared, preserve range offsets in recovery playlists, and honor canceled requests in vaft.
- Fix playlist refreshes with query-string renditions, audio-only masters, and unavailable renditions. Preserve upstream failures in video-swap-new and process extensionless renditions in strip. Filter media fetched through `Request` and `URL` objects.
- Scope deferred recovery and resume-on-focus to the current stream. Record deferred recovery in the timeline, export, and bug report.
- Preserve numeric settings across save and import, reject invalid numeric backups, restore keyboard focus after closing settings, and list report events oldest first. Apply the selected token player type to `Request` bodies and preserve the original response if the Brave helper retry fails.
- Require a hidden ad end and sustained playback for a passing background check. A paused seek or a short, missing, or visible observation is inconclusive.
- Verification uses offline Chrome fixtures and sanitized capture replays. Live playback and a live Brave userscript-manager session remain unverified.
- Thanks to [ryanbr](https://github.com/ryanbr) for maintaining the upstream project and for the playlist research that informed the metadata fix.
- Versions — vaft 68.5.50 (internal 135), video-swap-new 1.99 (internal 67), strip 1.14 (internal 31), Brave helper 1.3.7 (internal 11).

## v68.5.49 (2026-11-26)

- Skip the post-break video-wedge check while the page is hidden and no Picture-in-Picture window is open. The check flags a break end where the playhead keeps moving but no new video frames are decoded. Chrome stops decoding video for a hidden page while audio and `currentTime` keep going, so every background tab after a break looked wedged and got a pause/play nudge, then a hard reload request. Since v68.5.48 those requests were deferred until the tab was shown, so they were harmless but filled the log, and the deferred hard reload then restarted a healthy stream on return. Hidden ticks no longer count, and the frame baseline is dropped, so the first visible tick does not compare frames across the hidden span. Picture-in-Picture keeps decoding frames and is still checked. Evidence classification: confirmed live for the trigger. In the #74 Chrome harness runs, the frame count stayed flat for the whole hidden period while `currentTime` advanced, and vaft logged `Post-break video wedge … pause/play nudge` and then `… hard reload` on a stream that was playing. The fix itself is verified by synthetic tests only.
- Validation: 4 of 6 new Node tests (no wedge action on a hidden page, rebaseline after the page is shown, in both vaft formats) fail against v68.5.48 and pass after the change. The Picture-in-Picture tests pass before and after, since that behaviour is unchanged.
- Versions: vaft 68.5.49 (internal 134). Other script versions are unchanged.

## v68.5.48 (2026-11-26)

- Defer player reloads and pause/play while the page is hidden, and run them when the tab becomes visible again (#74: the stream went black after an ad break in a background tab, minimised or fully covered window, and resumed only when the tab was opened). In a hidden Chrome page Twitch leaves any restarted live player `Idle` with no source and `player.play()` does not wake it. That covers all three ways vaft restarts the player at the end of a break: hard reload, soft reload, and the pause/play it uses instead while a Picture-in-Picture window is open. Chrome opens its automatic Picture-in-Picture in exactly this situation, so v68.5.47's hidden-tab soft reload is skipped in favour of the pause/play and the stall remains. Left alone, the stream keeps playing in the background after the backup is dropped. Deferred requests are merged (a forced reset beats a plain reload, which beats pause/play). The request is dropped if an ad break is active on return, since that break requests its own reload when it ends, or if the channel changed. v68.5.47's soft-reload choice still applies to a recovery attempt that starts after the tab became hidden mid-recovery. Evidence classification: confirmed live. A Chrome 158 harness on Windows, with the page hidden behind another tab on a channel serving prerolls, recorded these results. Before the change, 4 of 4 runs stalled from the end of the break until focus, for 75-90 s each (`readyState` 0-1, no frames), including released v68.5.47 via the Picture-in-Picture pause/play. After the change, 5 of 5 runs kept playing through the end of the break while hidden. On return, 4 of 5 played normally for the 25 s sampled; one paused about 4 s after the reload while the Chrome window was probably covered on the desktop. Not tested: Firefox, Safari, Brave, or the uBlock Origin format in a real browser.
- Validation: 6 new Node tests (deferring a hidden reset until visible, merging deferred tasks, dropping a deferred reset when a break is active on return, in both vaft formats) fail against v68.5.47 and pass after the change. v68.5.47's hidden-tab reload test now covers an attempt that starts after the tab became hidden mid-recovery.
- Versions: vaft 68.5.48 (internal 133). Other script versions are unchanged.

## v68.5.47 (2026-11-26)

- Keep the stream playing when vaft reloads the player in a background tab (#74). At the end of a break covered by a backup stream, vaft hard-reloads the player to drop the backup's buffered segments and, after the 360p `autoplay` backup, to get Source quality back. A hard reload builds a new player instance and mutes the old video first so the new one may autoplay. In a hidden tab that new player did not start: the #74 report shows both hard attempts making no progress for 6 seconds each, recovery ending in a timeout, and playback resuming on its own only after the user clicked the tab, with no further reload logged. While `document.hidden` is true and no picture-in-picture window is open, a reload attempt that would build a new player now keeps the playing one, skips the pre-mute and still refreshes the access token; it logs `Reloading Twitch player (soft, tab hidden, ...)`. The choice is made per attempt, so an attempt that starts after the tab is shown again is a normal hard reload. Evidence classification: synthetic edge case modelled on the #74 diagnostics (the failing hard-reload path ran in that report); it is not confirmed live that the soft reload keeps background playback going, and the reporter's browser state (muted or audible tab) is unknown.
- Stop the buffer monitor from treating a throttled tick as a position jump. The monitor compared the player position between two ticks without accounting for the time between them. Chrome can run a hidden tab's timers about once a minute, so ordinary playback showed up as `Position jumped 60.0s — starting drift correction` every minute in the #74 report, and each one set the video to 1.1x. The jump is now measured as position gained minus wall-clock time elapsed. Evidence classification: reproduced from the #74 diagnostics timing (ten such lines at 60-second intervals); synthetic test only.
- Reword the end-of-break log for a break with no stripped segments that a backup covered: `No ad segments stripped — the <type> backup covered the break` instead of `CSAI-only ad break (stripped 0) — clearing backup without player action`, which contradicted the end-of-break reload logged right after it. Breaks with no backup still log the CSAI-only line. DEBUG.md shows the new lines.
- Validation: 4 new Node tests (hidden-tab reload and elapsed-time jump check, in both vaft formats) fail against v68.5.46 and pass after the change. Lint and the Node suite pass locally.
- Versions: vaft 68.5.47 (internal 132). Other script versions are unchanged.

## v68.5.46 (2026-11-26)

- Include vaft's `[AD DEBUG]` console lines in the bug report and the diagnostics export. The report could not read browser console output, so its Console output section was always empty. vaft's own log calls now go through `tasLog()`, which still writes to the console and also keeps the line in memory (newest 150 lines, 400 characters each). About half of these lines are logged inside the video worker; `tasLog` is serialized into the worker blob and posts each line to the page as a `TASLog` message. The report shows the last 50 lines with their time since page load, and **Export diagnostics** adds all of them as `consoleLog`. Lines are redacted when the report or export is built, so the console keeps full detail: channel names (collected from the session and CSAI log lines and the current page), URL paths and query strings, blob URLs, OAuth and JWT tokens, signature/token values and opaque strings of 32 or more characters become placeholders. The nested-frame, clip-editor and duplicate-script exits still log only to the console, since no settings panel exists on those pages. Evidence classification: synthetic edge case (diagnostics only; playback logic is unchanged apart from the logging call).
- Validation: 6 new Node tests (buffer bound, worker relay, redaction, in both vaft formats) and the extended browser report test fail against v68.5.45 and pass after the change. Lint, the Node suite and the Chromium browser fixtures pass locally; Firefox and WebKit run in CI.
- Versions: vaft 68.5.46 (internal 131). Other script versions are unchanged.

## v68.5.45 (2026-11-25)

- Renumber a committed vaft backup playlist onto the native media sequence (`AlignBackupSequence`, on by default, opt-out `twitchAdSolutions_alignBackupSequence=false`). A backup can be numbered below the native playlist for the same moment; the player orders segments by media sequence, treats the backup as already played and appends nothing, which shows as a 10-30 second freeze at ad start. The offset is fixed when a backup type is committed by matching the newest PROGRAM-DATE-TIME of both playlists and applied to every poll of that type. At a preroll, backup segments that would get a negative number are dropped and counted into `#EXT-X-DISCONTINUITY-SEQUENCE`. Ported from Helli24/TwitchAdSolutions (4143a31, 72cd45a), whose field logs show misaligned switches stalling for 17+ seconds and aligned ones playing through. Evidence classification: synthetic edge case here; the field evidence is another fork's and is not reproduced in this repository.
- Recover a player whose worker vaft never hooked. When the userscript manager injects vaft after Twitch has built its player worker, no break is ever detected on that page. The buffer monitor now reloads the player once after 5 seconds of live playback on a worker that is not vaft's, and if the next worker is unhooked too, reloads the page once (sessionStorage guard, at most every 10 minutes per tab, opt-out `twitchAdSolutions_unhookedPageReload=false`). Unlike the source, it acts only while no worker was intercepted on the page, so a worker handle that only fails the identity check cannot cause reloads. Ported from Helli24/TwitchAdSolutions (d181ca2, 3b5bf86). Evidence classification: synthetic edge case.
- Reload the player when a live media playlist that no parsed master registered carries ad markers (`UntrackedReload`, opt-out `twitchAdSolutions_untrackedReload=false`). Such playlists pass through unfiltered. At most one reload per 30 seconds and two per 10 minutes; VOD playlists are ignored, and so are the variants of picture-by-picture masters, which vaft leaves unregistered on purpose and which would otherwise trigger a reload on every ad break. Ported from Helli24/TwitchAdSolutions (808b480); the picture-by-picture exclusion is new. New reload kinds `worker-recovery` and `untracked-ads` replace the player and refresh the token like `early`, even when playback looks healthy. Evidence classification: synthetic edge case.
- Keep ad-laden vaft backup sessions (`KeepBackupSessions`, opt-out `twitchAdSolutions_keepBackupSessions=false`). An ad-laden backup playlist used to discard its token, so every poll requested a new session for every type, and each new session started its own preroll (Helli24 field log: 66 token requests in 30 seconds). A session is now kept until it has carried ads for 60 seconds. While every backup type carries ads, vaft stays on the active type instead of switching between ad-laden types, skips the poll-based early reload and the in-break loading-circle reload (a player that never restarted after a reload is still reloaded), never pins an ad-laden commit, and does not take an unchecked ad-laden pick over an active backup. A clean active backup is probed first, so the fast-autoplay reorder no longer replaces a clean Source backup with 360p. Ported from Helli24/TwitchAdSolutions (fbb6fa4, 3ef86d1 without the opt-in warm session). Evidence classification: synthetic edge case.
- Validation: 12 new regressions (6 per vaft format) fail against master and pass after the change. Lint, the Node suite and packaging pass locally; browser fixtures run in CI. No live Twitch playback validation is claimed.
- Versions: vaft 68.5.45 (internal 130). Other script versions are unchanged.
- Remove the "Violentmonkey test" copy of vaft (`vaft/vaft-violentmonkey.user.js`) and its test-harness, browser-fixture and lint-baseline entries. It duplicated `vaft/vaft.user.js` apart from its name and install-method label, and its update URL already pointed at `vaft.user.js`, so existing installs keep updating from the standard script. Violentmonkey users install `vaft/vaft.user.js` as the README describes. Document the Brave helper and the remaining vaft `localStorage` settings in the README. Evidence classification: repository-only change. Script versions are unchanged.

## v68.5.44 (2026-11-25)

- Fix video-swap-new's backup merge on masters that list an audio-only variant. The merge looked up every `#EXT-X-STREAM-INF` URL in the main stream's resolution map, but variants without `RESOLUTION` (Twitch's `audio_only`) are never stored there, so `getStreamUrlForResolution` threw on `undefined`. The error was caught and logged, `BackupEncodings` was never set, each later poll spent another player type, and once all failed the break fell back to stripping. The merge now skips variants it has no resolution for. Evidence classification: reproduced from a captured response (both 2026-10-16 popout captures list `audio_only`); no live ad-break playback validation is claimed.
- Probe vaft's pinned backup first right after a reload. Within 1.5 seconds of a player reload, the backup search ran a single probe starting at index 2 (`PlayerReloadMinimalRequestsPlayerIndex`, once `autoplay`). That index was applied after the list was reordered to put the pinned or fast-autoplay type first, so it skipped the known-good types and committed whatever sat third (now `mobile_web`), ads included, then pinned it. The probe now starts at the top of the reordered list, and a pick made by this single-probe path that still carries ads is neither pinned nor treated as a recovered Source tier. The unused `PlayerReloadMinimalRequestsPlayerIndex` option is removed. Evidence classification: synthetic edge case (code trace plus a synthetic test); no live playback validation is claimed.
- Tests: each userscript/uBlock pair must now match statement for statement at the top level, not only in function declarations, and vaft and video-swap-new must report one version in `@version`, diagnostics and the settings panel. The new check synced one drifted log message in `vaft-ublock-origin.js`.
- Validation: the new regressions (video-swap-new backup merge against both captures, vaft post-reload probe in both formats, uBlock sync) fail against the v68.5.43 scripts and pass after the change. Lint, the Node suite, browser fixtures and release-tests pass in CI.
- Versions: vaft 68.5.44 (internal 129), video-swap-new 1.98 (internal 66). Other script versions are unchanged.

## v68.5.43 (2026-11-25)

- Stop replaying a stale recovery-segment cache in vaft. The per-segment recovery fallback had no age bound, so a break where every segment was an ad could replay live segments cached by an earlier break. Segment URLs that old answer 403, the player shows Error #2000, and error-recovery reloads replay the same dead segments. The cache now records when it was filled (`RecoverySegmentsAt`) and is dropped instead of replayed once it is older than 30 seconds; a cache with no recorded fill time counts as stale. The 30-second bound comes from a comparable fork's field log of segments cached 4.7 hours earlier; this repository has no capture of its own.
- Reload a vaft player that never restarted after a reload during an ad break. The loading-circle check required the video to have reached readyState 3 at least once, so a player left at readyState 0 with currentTime 0 after a timed-out reload was skipped by every watchdog for the rest of the break. It now also reloads when a reload already ran on the same channel and the video still has no data, after the normal post-reload grace and cooldown. Each reload records its channel (`lastReloadChannel`) so a reload on the previous channel cannot authorise reloading a fresh channel's preroll; fresh page loads with no prior reload are unaffected.
- Brave helper 1.3.6 (internal 10): install only on Brave, detected synchronously via `navigator.brave`, a `Brave` user-agent brand or the user-agent string, before `navigator.brave` is hidden. Other browsers skip the fetch hook and log the reason. Detection errors fail open. Set `FORCE_BRAVE_FIX = true` in the script to install anyway. A skipped instance does not claim the version slot.
- Evidence classification: synthetic edge case. The wedged-player scenario mirrors a vaft 68.5.42 diagnostic state (readyState 0, networkState 0, currentTime 0, logical player not paused, 60 seconds after a reload that timed out); the stale-cache failure is reported from another fork, not reproduced here. No live Twitch playback validation of either fix is claimed.
- Validation: the new regressions (wedged-player reload, reload channel stamping, recovery-cache timestamp and age bound in both vaft formats, Brave-only install in both Brave formats) fail against the v68.5.42 release scripts and pass after the change. Lint, the full Node suite (267/267, including the release-workflow checks) and packaging pass.
- Versions: vaft 68.5.43 (internal 128), Brave helper 1.3.6 (internal 10). Other script versions are unchanged.

## v68.5.42 (2026-11-25)

- Fix a ReferenceError in video-swap-new's token fallback: gqlRequest() referenced the out-of-scope playerType, so every backup token request failed before dispatch and marked that player type unusable for the rest of the ad break. The anonymous-header variant is now an explicit parameter.
- Try the cached BackupEncodings playlist before the exhausted-player-type guard in video-swap-new, so a known-good backup is still served after every player type has failed once in the same break.
- Omit the Authorization header rather than sending the literal string "undefined" when no token has been captured. Applied to vaft, video-swap-new, and their uBlock Origin and Violentmonkey formats.
- Guard the PlaybackAccessToken body parse in vaft's fetch hook, and the player-type and mature-content body parses in video-swap-new (both formats) and strip: a body that merely mentions the operation name but is not valid JSON is forwarded untouched instead of throwing out of window.fetch and failing the caller's request.
- Remove the unreachable allSegmentsAreAdSegments toggle from strip, which called an undefined postTwitchWorkerMessage.
- Evidence classification: synthetic. Each regression was reproduced against pre-fix source reconstructed in memory from the same files, with the harness asserting the revert applied so the comparison cannot degrade to fix-vs-fix. For the fetch-hook guards, pre-fix throws SyntaxError without reaching the real fetch and post-fix forwards the body byte-identical; valid single and batch bodies still rewrite identically. No live Twitch playback validation is claimed.
- Validation: ESLint passes with the suppressions baseline applied, after pruning three stale no-undef entries left by the removed ReferenceError and strip toggle. Node suite 326/327 locally; the single failure is the packaging test that requires a real Python interpreter, and this host exposes only the Windows Store alias. CI passed every required check on both merged pull requests.
- Versions: vaft 68.5.42 (internal 127), video-swap-new 1.97 (internal 65), strip 1.13 (internal 30).

## v68.5.41 (2026-11-14)

- Add passive worker-interception diagnostics to vaft and video-swap-new: distinguish acknowledged hook initialization, intercepted but unconfirmed workers, inaccessible handles, and possible interception misses. Worker confirmation is not proof that every playlist is filtered.
- Include sanitized token, master-playlist and media-playlist request outcomes in diagnostics, the timeline and shareable reports. Classify readable HTTP failures, invalid responses, token API errors and transport/body failures; retain existing payloads, exceptions and recovery behavior. No probes or extra network requests are added.
- Preserve early observations before the controls mount, bound the event history and suppress repeated adjacent outcomes. Synthetic tests cover worker replacement, acknowledgements, request outcomes, timeouts, redaction and report rendering across browser engines. No live Twitch validation is claimed.
- Preserve the most recently used stream's playlist mappings across long pauses in vaft and video-swap-new, so resuming a media playlist without a fresh master still reaches filtering. Older channels continue to expire after 30 idle minutes; malformed entries are still removed.
- Evidence classification: synthetic edge case. Fake-clock regressions cover repeated idle cleanup, media-only resume, and abandoned-channel cleanup in all five script formats. No live Twitch reproduction is claimed.
- Validation: five fake-clock pause/resume regressions fail against 42afe7a with the expected bypass assertion and pass after the fix. Local lint, captured replay, synthetic/unit checks and packaging pass; browser fixtures pass 351 cases with 45 documented Windows WebKit PCM skips. Linux CI exercises the corresponding media fixtures.
- Versions: vaft 68.5.41 (internal 126), video-swap-new 1.96 (internal 64).

## v68.5.39 (2026-11-01)

- Add a playback timeline in settings showing the newest 20 sanitized local events, distinguishing recovery requests from observed recovery outcomes.
- Add a ready-to-paste bug report formatted with the repository's GitHub issue-template headings, including the script/version, current playback snapshot and recent allowlisted event details. Unknown browser, extension, console and troubleshooting information is marked for the user to fill in; the report is not sent automatically.
- Add versioned settings backup export/import for vaft and video-swap-new. Imports are limited to the matching script, validate known settings before writing, roll back on storage errors, and reject files larger than 64 KiB. Invalid saved values prevent creation of an unusable backup.
- Synthetic browser fixtures cover the timeline, issue-template-formatted report, settings round-trip and invalid-import atomicity. No new live Twitch playback evidence is claimed.
- Versions: vaft 68.5.39 (internal 124), video-swap-new 1.94 (internal 62).

## v68.5.37 (2026-11-01)

- Preserve a recent trusted playback-control input when clearing older pause intent. A subsequent native pause can still be attributed to the user instead of being inferred as a Twitch/player pause.
- Match trusted input to a pause by its short 1.5-second age window rather than video-element identity, so a Twitch video replacement between the user action and pause event does not discard the intent.
- Apply both fixes consistently to the vaft userscript and uBlock Origin resource. The input cue is consumed by the pause event and still expires through the existing time limit.
- Evidence classification: synthetic edge case. The event sequences were reproduced with synthetic player fixtures; no live Twitch reproduction is claimed.
- Validation: the two new regression cases fail against the pre-fix `e42f2b8` source in both vaft formats and pass after the change. See PR validation for the exact commands and complete test results.
- Version: vaft 68.5.37 (internal 122). Other script versions are unchanged.

## v68.5.36 (2026-10-17)

- Fix vaft pause-intent detection so an internal video pause does not permanently block recovery when Twitch's logical player and core still report playing. Reconcile inferred intent after a 350ms settling window and on subsequent monitor ticks. Preserve pauses associated with trusted playback-control input or logical paused state; ignore pause/play events from replaced videos.
- Track only the timing and video identity of playback-control pointer/keyboard input, without recording typed text. Ignore typing, modified/repeated shortcuts, non-primary pointer input and the settings dialog. Clear consumed input cues when playback resumes.
- Add sanitized pause-intent and pause-intent-cleared diagnostics to distinguish inferred/control-linked intent and explain why it cleared. Events remain capped at 100 and omit channel names, URLs, tokens and headers.
- Confirmed live evidence: a user-supplied Firefox console trace records Twitch's worker RPC pausing at 1076.861818 seconds; the matching export has the identical position, native paused=true, player/core paused=false, userPauseIntent=true and a blocked-user-pause recovery request after the ad ended. This identifies the recovery block; it does not establish why Twitch initiated the pause. Raw user logs are not included in the repository. Fix verification uses synthetic event/player fixtures and native-media browser tests; live behavior after this patch still needs confirmation.
- Validation: six targeted regressions fail at 806c09f for the expected pause-intent errors and pass after the fix. Local Windows lint, Node suites, packaging and four Python checks pass; browser fixtures pass 258 tests with 30 documented Windows WebKit media skips. Native-media fixtures verify that an internal pause permits recovery and a trusted pause control remains protected despite stale logical flags.
- Version: vaft 68.5.36 (internal 121). Other script versions are unchanged.

## v68.5.35 (2026-10-17)

- Add an optional vaft full-page refresh fallback under Advanced recovery settings, disabled by default. After both player recovery attempts time out, require another 3 seconds without progress on the same video and route before refreshing.
- Limit automatic page refreshes to once every 5 minutes per tab using a cooldown that survives document reloads. If tab storage is unavailable or its timestamp is invalid, do not refresh. Cancel for playback progress, user or player pause, seeking, ended video, navigation, video replacement, non-live content, Picture-in-Picture, a new recovery, or a disabled option.
- Warn in settings that a full refresh may trigger another ad and interrupt chat. Record a bounded, sanitized page-refresh diagnostic event before navigation. Successful, cancelled, unavailable and exceptional recovery outcomes do not trigger this fallback.
- Synthetic edge cases: verify both failures and the extra observation window, opt-in/reset behavior, cooldown persistence and expiry, and cancellation safeguards. Browser fixtures verify actual document navigation after exhausted recovery. No claim that a full refresh prevents another live Twitch freeze or ad.
- Validation: two before/after regressions fail at ba8d34c for the expected reason and pass after the change. Local Windows lint, Node suites, seven-script packaging and four Python tests pass. Browser fixtures: 250 passed, 26 documented Windows WebKit media skips. Connected Chrome confirms the option is off by default and persists after saving on a local UI fixture.
- Version: vaft 68.5.35 (internal 120). Other script versions are unchanged.

## v68.5.34 (2026-10-17)

- Start vaft's ad and post-ad freeze recovery after 3 seconds without playhead progress when readiness is low and no more than 0.1 seconds is buffered at the current position. Keep the 8-second threshold for usable buffered media, existing switch/reload grace periods, pause and seek safeguards, and bounded retries. This reduces detection time; token fetch and player startup still add recovery time.
- Add saved settings-button positions in all four corners and a hide option to vaft and video-swap-new. Apply presentation changes immediately. Alt+Shift+A reopens settings when hidden; reset restores the visible bottom-right button. Ignore the shortcut while typing or composing text.
- Synthetic edge cases: verify empty buffers, buffer exhaustion and gaps request recovery sooner, while usable buffered media retains its observation window. Verify settings persistence, hiding, keyboard reopening, reset and focus in Chromium, Firefox and WebKit. Faster timing is not yet measured in a live Twitch freeze.
- Validation: six targeted timing regressions fail at 103a11e for the expected reason and pass after the change. The four new UI tests fail against the old scripts because the position control is absent. Local Windows checks pass: lint, Node suites, seven-script packaging, four Python tests, and 240 browser fixtures (24 documented WebKit media skips). Manually verify corner positioning, hiding and shortcut reopening in connected Chrome on a local UI fixture.
- Versions: vaft 68.5.34 (internal 119), video-swap-new 1.92 (internal 60). Other script versions are unchanged.

## v68.5.33 (2026-10-17)

- Allow required early resets when stale paused internals disagree with a wrapper that reports playing. Explicit user pause and wrapper-confirmed pause still block recovery, and paused picture-in-picture playback remains protected.
- Let the bounded ad/post-ad watchdog recover a paused native video when the player wrapper reports playing and there is no user pause intent. Keep the two-attempt recovery deadline when play cannot resume, instead of cancelling on stale paused internals.
- Add allowlisted recovery-blocked reasons and the core pause signal to diagnostic exports, distinguishing a blocked request from an actual reset or timeout.
- Evidence: a user export from v68.5.32 shows native paused=true, wrapper paused=false, userPauseIntent=false, an early reset request, no reload-start event and no last-reload timestamp. The internal core pause flag was not captured. Synthetic tests reproduce the matching pause-gate and watchdog failures; live recovery after this patch still needs confirmation.
- Six targeted regressions fail against dea40e3 for the expected reasons and pass after the fixes in both vaft formats. Add browser coverage for the paused-video/playing-wrapper mismatch, and retain pause-intent, PiP, navigation and bounded-retry checks.
- Version: vaft 68.5.33 (internal 118). Other script versions are unchanged.

## v68.5.32 (2026-10-17)

- Preventive hardening for a full post-ad freeze: keep watching an already-playing video for 45 seconds after an ad ends. A depleted, non-advancing playhead can request bounded recovery after switch/reload grace periods, even with no current media data. Preserve observed playback, the watch deadline and its recovery budget across same-channel video replacements. Reset on navigation, respect pause intent and seeking, and do not treat initial loading as a stall.
- Add actual reload-start and recovery-finished events to vaft diagnostics. Schema v2 includes a safe playback snapshot with video readiness, network state, buffer ranges, pause intent, media error code and recovery status. Exclude URLs, channel names, tokens, headers and error text. Deduplicate unchanged backup selections and clear previous outcomes when a new reload is requested.
- A user-reported full audio/video freeze followed an autoplay backup and early reload request in v68.5.31. The old export did not record playback state or recovery outcomes, so it cannot establish that report's root cause. The related recovery gap is reproduced with synthetic inputs; no live playback fix is claimed.
- Verify the synthetic regression fails against 34bc5e1 and passes in both vaft formats after the fix. Add browser fixtures for post-ad depletion and recovery outcome reporting.
- Version: vaft 68.5.32 (internal 117). Other script versions are unchanged.

## v68.5.31 (2026-10-17)

- Preventive hardening for eight synthetic edge cases: query-bearing media URLs, redirected master URL resolution, interrupted playlist-body reads, picture-by-picture GraphQL batches, omitted strip fetch options, drift correction across player replacement, unrelated-host header capture, and binary Brave retry bodies.
- Preserve other batched operations when normalizing token player types. Restrict Twitch header capture to the HTTPS GQL endpoint. Restore the original video's playback speed when catch-up ends or the player changes.
- Add a settings dialog to vaft and video-swap-new with input validation and reset controls, an optional backup/quality/recovery status display, and a local diagnostic export capped at 100 events. Exports omit channel names, URLs, tokens and headers.
- Replay existing unmodified sanitized v1/v2 captures through strip and both video-swap-new formats in addition to vaft. Keep missing enhanced-codec and redirected-master trigger coverage explicit. Update bug-report links to this fork.
- Add regressions with verified failures against de54206 and passing results after the fixes. These tests do not establish current Twitch playback impact; no new live ad-break reproduction is claimed.
- Versions: vaft 68.5.31 (internal 116), video-swap-new 1.91 (internal 59), strip 1.12 (internal 29), Brave helper 1.3.5 (internal 9).
- Local validation on Windows with Node 24: lint, Node suites, packaging and four Python tests passed. Browser fixtures passed 220 tests, with 20 documented Windows WebKit PCM-media skips. All 21 targeted regressions failed at de54206 for the expected reasons and passed after the fixes.

## v68.5.30 (2026-10-16)

- Preventive hardening: skip AVC rewriting for HEVC and AV1 variants without resolution metadata. Preserve those entries so a missing optional field cannot reject the master-playlist fetch. Reproduced with synthetic inputs; current Twitch playback impact is unconfirmed.
- Add synthetic resilience coverage for mixed AVC and enhanced-codec playlists in both vaft install formats.
- Add sanitized live Twitch v1/v2 master and media captures with provenance, response hashes, and replay checks in Node and browser workers. Report when the relevant code paths were not exercised.
- Separate captured-response evidence from synthetic resilience tests. Add capture and before/after regression commands, evidence requirements for findings and PRs, and clearer README instructions.
- Versions: vaft 68.5.30 (internal 115).

### Validation

- Passed source and workflow lint, Node checks on Node 22/24 and Windows/Linux, and packaging verification for all seven scripts.
- Passed Chromium, Firefox, and WebKit fixtures in Linux CI. Local Windows validation passed 187 browser tests with 20 WebKit PCM media cases skipped.
- Verified that the synthetic missing-resolution regression fails before the fix with the expected error and passes afterward in both vaft formats. Current captures do not exercise enhanced-codec rewriting or redirected master playlists with relative URLs; neither scenario has a confirmed live playback reproduction.

## v68.5.29 (2026-10-15)

### Repository updates

- Restyle Discord notifications with compact repository cards, clearer titles, consistent status colors, actor footers and release download links.
- Consolidate project and browser checks into one CI workflow and retain the required release-tests status without rerunning its tests.
- Run source and workflow validation before publishing and announce automated releases directly to Discord.
- Add weekly GitHub Actions and npm dependency updates.

### Distribution

- Advance the vaft userscript version to 68.5.29 for this maintenance release. Playback code and the internal version (114) are unchanged.
- Include both vaft install formats, the seven-script ZIP bundle and SHA256SUMS.

## v68.5.28 (2026-10-15)

- Preserve original media sequence numbers when replaying cached recovery content. Replace the ad media section, retain a contiguous live segment run, and preserve its encryption, init-map and discontinuity metadata. Applies to both vaft and video-swap-new install formats.
- Resolve relative segment and inline HLS URLs against the fetched playlist URL before ad detection and caching, including redirected native and backup playlists. Also applies to the standalone strip script.
- Restrict Brave retries to explicit integrity rejections without data in every batch response. Preserve successful, partially successful and ordinary GraphQL error responses without replaying their operations. Apply the same rejection classification to uBlock diagnostics.
- Versions: vaft 68.5.28 (internal 114), video-swap-new 1.90 (internal 58), Brave helper 1.3.4 (internal 8), strip 1.11 (internal 28).

### Validation

- Passed 255 runtime assertions, 147 Node tests, ESLint and packaging verification for all seven scripts.
- Passed all 195 offline browser tests across Chromium, Firefox and WebKit, including regressions for recovery sequence numbering, relative ad media blocking and partially successful GraphQL batches.

## v68.5.27 (2026-10-15)

- Bound Brave manager retries to 15 seconds and pass caller cancellation through to the manager transport. Keep the retry hook active in either userscript/uBlock helper load order. Brave helper version 1.3.3 (internal version 7).
- Handle omitted fetch options, Request inputs and standard header formats in video-swap-new. Keep the token relay timeout active through response body reads. Version 1.89 (internal version 57), in both install formats.
- Add ESLint with browser, worker and Node environments, uBlock resource processing and CI checks. Record existing violations in an ESLint suppression baseline.
- Restrict both Brave helpers to the HTTPS Twitch GQL and integrity endpoints. Reject lookalike hosts, unrelated paths, credentials and nonstandard ports.
- Remove the Brave userscript's hard-coded Host header so retries to passport.twitch.tv use the destination host.
- Set project Prettier defaults to four spaces and single quotes; exclude uBlock resources and generated release artifacts.


### Validation

- Passed ESLint with 32 pre-existing findings recorded in its suppression baseline, 255 runtime assertions and 125 Node tests.
- Passed 154 browser tests locally. Windows WebKit skipped 20 native-media tests; the release workflow runs those cases on Linux.
- Added regression coverage for Brave helper load order, retry timeout/cancellation, modern manager failures, and video-swap-new fetch inputs and response-body timeout.

### Distribution

- Release version 68.5.27 (vaft internal version 113), Brave helper 1.3.3 (internal version 7), and video-swap-new 1.89 (internal version 57).
- Vaft's playback logic is unchanged in this patch; its version advances with the release bundle.
- Includes all seven installable scripts in the ZIP bundle and SHA256SUMS.

### Known issue

- The Brave userscript still retries GraphQL responses containing errors, including partially successful responses. Restricting those retries is deferred.

## v68.5.26 (2026-10-15)

### Fixed

- Recover an ad backup whose playhead stops even when no ad segments are being stripped and only one buffered range remains. Require observed playback, wait eight seconds after existing reload/switch grace periods, and request a hard player reset with a fresh token.
- Limit the new detector to one recovery request per frozen run. Re-arm after playback resumes beyond reload grace, and respect pauses, seeks, stream changes and startup.

### Tests

- Add regression coverage for frozen backup playback, grace periods, retry limits and native-media recovery in the browser.
- Local validation passed 255 runtime assertions, 112 Node tests and 130 browser tests. Windows WebKit skipped 20 native-media cases; the release workflow runs the full suite on Linux.

### Distribution

- Vaft 68.5.26 (internal version 112), with matching userscript and uBlock recovery logic.
- Includes the userscript, uBlock resource, seven-script ZIP bundle and SHA256SUMS.

## v68.5.25 (2026-10-15)

### Fixed

- Match recovery messages on the Drops page to the live mini-player's playlist channel. Keep recovery running when the same stream moves between its channel page and Drops; cancel it if the channel changes.

### Code cleanup

- Share early-reload budget checks and ad-end tracking resets between vaft worker paths. Remove the unreachable soft-reload branch and its ineffective configuration option. Keep existing reload decisions and limits.
- Share script-function loading across the Node tests, worker validation and benchmark. Benchmark the current vaft source instead of copied historical implementations; run it with `npm run benchmark`.
- Remove the obsolete comparison document, which described retired testing scripts and older upstream versions.

### Tests

- Cover Drops navigation and recovery with worker messages, replacement native media, mute restoration and stale-channel rejection.
- Add coverage for shared reload decisions, post-ad actions and helper execution inside injected browser workers.
- Local validation passed 255 runtime assertions, 104 Node tests and 126 browser tests. Windows WebKit skipped 18 native-media cases because it cannot decode the PCM fixture; the release workflow runs the full suite on Linux.

### Distribution

- Vaft 68.5.25 (internal version 111), including the unreleased v68.5.24 refactor. Both userscript and uBlock formats include the Drops recovery fix.
- The release includes the userscript, uBlock resource, seven-script ZIP bundle and SHA256SUMS.

## v68.5.23 (2026-10-15)

### Project cleanup

- Maintain the project on `master` with one supported version of each script. Remove the separate vaft and video-swap-new testing scripts from the repository and current release bundle.
- Retire the VOD CSAI beta release and remove obsolete project branches.
- Simplify the README, keep the badges, and point installation links to `master` for both userscript and uBlock formats.
- Run the vaft regression suite against both supported install formats and retain PiP coverage in the runtime checks.

### Distribution

- Vaft 68.5.23 (internal version 109). Playback logic matches v68.5.22.
- The release bundle contains seven supported scripts and SHA256SUMS.

## v68.5.22 (2026-10-15)

### Fixed

- Honor required post-ad player resets even when playback is moving near the live edge. The previous health check could skip cleanup after backup playback or segment stripping and leave audio/video desync unresolved ([#26](https://github.com/xBandaku/TwitchAdSolutions/pull/26)).
- Restore a temporary pre-mute when recovery fails or is cancelled. Preserve user mute changes and leave replacement videos alone ([#22](https://github.com/xBandaku/TwitchAdSolutions/pull/22)).
- Upgrade an active soft recovery when a hard reset is requested. Keep one shared recovery promise and bounded retries, with one final hard attempt allowed after both soft attempts have started ([#23](https://github.com/xBandaku/TwitchAdSolutions/pull/23)).

### Tests and releases

- Exercise recovery with native browser media and simulated Twitch player state. Cover failed reloads, mute intent, replacement-player resume, overlapping requests, pause and PiP cancellation, and required resets near the live edge ([#25](https://github.com/xBandaku/TwitchAdSolutions/pull/25), [#26](https://github.com/xBandaku/TwitchAdSolutions/pull/26)).
- Run the full Node and browser suites before publishing. Build and verify the userscript, uBlock resource, ZIP bundle and SHA256 checksums. Normalize script line endings for consistent packages ([#24](https://github.com/xBandaku/TwitchAdSolutions/pull/24)).

### Distribution

- Stable vaft 68.5.22 (internal version 108) and testing vaft 692.0.0 (internal version 692), including their uBlock variants.
- Update the README's versioned uBlock resources to v68.5.22.
- Release downloads include the stable userscript, stable uBlock resource, a bundle of all 10 installable scripts, and SHA256SUMS.

### Validation

- Passed 393 runtime assertions, 104 Node tests, and 207 offline browser tests across Chromium, Firefox and WebKit.
- GitHub checks passed on Node.js 22 and 24, Windows and Linux, including workflow lint and release checks.
- The maintainer reported working live Twitch playback with v68.5.22 after reporting post-ad audio/video desync in v68.5.19. The automated fixtures verify recovery behavior; they do not measure perceptual audio/video alignment on live Twitch.

## v68.5.19 (2026-10-15)

### Fixed

- Accept GQL fetches with omitted headers, header tuples, Headers objects, URL inputs, and Request inputs without crashing the hook ([#13](https://github.com/xBandaku/TwitchAdSolutions/pull/13)).
- Reject failed playlist body reads and processing errors instead of leaving requests pending ([#14](https://github.com/xBandaku/TwitchAdSolutions/pull/14)).
- Process signed playlist URLs and extensionless v2 variants. Resolve relative variant URLs and preserve Request headers and cancellation ([#15](https://github.com/xBandaku/TwitchAdSolutions/pull/15), [#21](https://github.com/xBandaku/TwitchAdSolutions/pull/21)).
- Limit backup requests to 4 seconds, including response bodies, and each backup search to 8 seconds. Validate HLS responses and wait 3 seconds before retrying an exhausted search ([#16](https://github.com/xBandaku/TwitchAdSolutions/pull/16)).
- Process playlist state updates in order. Ignore obsolete stream sessions, superseded master responses, and actions from replaced workers ([#17](https://github.com/xBandaku/TwitchAdSolutions/pull/17)).
- Require advancing clean playlists before ending an ad break. Keep the recovery timeout alive across alternating ad markers ([#18](https://github.com/xBandaku/TwitchAdSolutions/pull/18), fixes [#11](https://github.com/xBandaku/TwitchAdSolutions/issues/11)).
- Use the freeze count captured before cleanup when deciding whether post-ad recovery needs a reload ([#19](https://github.com/xBandaku/TwitchAdSolutions/pull/19), fixes [#10](https://github.com/xBandaku/TwitchAdSolutions/issues/10)).
- Prefer a backup from the current video codec family before matching resolution and frame rate ([#20](https://github.com/xBandaku/TwitchAdSolutions/pull/20), fixes [#12](https://github.com/xBandaku/TwitchAdSolutions/issues/12)).
- Coalesce overlapping reloads, wait through player replacement, and resume the current player. Verify playback advances and stop after two attempts of up to 6 seconds each. Respect navigation, user pause, PiP, iOS soft reloads, and settings changed during recovery ([#21](https://github.com/xBandaku/TwitchAdSolutions/pull/21)).

### Distribution

- Applies to stable vaft 68.5.19 and testing vaft 689.0.0, including their uBlock variants.
- Update the README's versioned uBlock resources to v68.5.19.
- Backup deadlines, playlist ordering, clean-playlist checks, and recovery logic were selectively adapted from [Antidrew's playback recovery branch](https://github.com/antidrew/TwitchAdSolutions/commit/a1c0bbe161591ceb882f1f5e5c7731ac51df2653).

### Validation

- Passed 393 runtime assertions, 88 Node tests, and 123 offline browser tests across Chromium, Firefox, and WebKit.
- GitHub checks passed on Node.js 22 and 24, Windows and Linux, including workflow lint.
- The maintainer reported successful live Twitch playback with v68.5.19. The automated browser fixtures use offline Twitch pages.

## v68.5.10 (2026-10-15)

### Documentation
- Simplify installation steps and group stable and development downloads in a script table. Keep the existing README badges ([#9](https://github.com/xBandaku/TwitchAdSolutions/pull/9)).
- Condense configuration into a table, clarify vaft-only settings and the 360p autoplay fallback, and shorten troubleshooting and alternative-tool links.
- Include the release-workflow test command in the development instructions. Update uBlock permalinks to v68.5.10.

### Distribution
- Update the userscript version to 68.5.10 so this release includes the cleaned README in its source archive. Playback logic is unchanged from v68.5.9.

### Validation
- Checked GitHub Markdown rendering, 14 local links and anchors, eight documented settings, and both configuration examples.

## v68.5.9 (2026-10-15)

### Fixed
- Reacquire the current player-owned video for delayed post-reload unmute and drift correction. Keep separate ad videos muted, leave replaced elements alone, and skip live recovery after VOD navigation or player unmount. Applies to vaft 68.5.9 and vaft testing 680.0.0, including their uBlock variants ([#2](https://github.com/xBandaku/TwitchAdSolutions/pull/2)).

### Tests and releases
- Run helper tests against the shipped vaft functions ([#3](https://github.com/xBandaku/TwitchAdSolutions/pull/3)).
- Check Node.js 22 and 24 on Windows and Linux. Validate JavaScript syntax, userscript metadata, paired userscript/uBlock logic, serialized workers, and packaged files ([#5](https://github.com/xBandaku/TwitchAdSolutions/pull/5), [#7](https://github.com/xBandaku/TwitchAdSolutions/pull/7)).
- Run offline browser fixtures in Chromium, Firefox, and WebKit. Save browser reports, failure traces, and installable script artifacts in GitHub Actions ([#7](https://github.com/xBandaku/TwitchAdSolutions/pull/7)).
- Extract notes for the selected version, attach the stable userscript, and reject publishing from other branches or reusing an existing tag. Release dry runs and repeatable publishing tests are available ([#6](https://github.com/xBandaku/TwitchAdSolutions/pull/6)).

### Documentation
- Correct backup-pinning defaults and explain the 360p fallback ([#4](https://github.com/xBandaku/TwitchAdSolutions/pull/4)).
- Refresh the fork README and link installation to the latest stable release. Update uBlock permalinks to v68.5.9.

### Validation
- Passed 393 runtime assertions, 40 project checks, and 11 release-workflow tests.
- Passed 111 offline browser tests across Chromium, Firefox, and WebKit.
- A short manual live-stream recording showed playback continuing with the autoplay backup active. Post-ad recovery to full quality and native picture-in-picture behavior still need manual verification.

## v68.5.8 (2026-10-15)

### Fixed
- Keep the vaft buffer monitor scheduled after a failed tick and share one timer with visibility wakeups ([#242](https://github.com/ryanbr/TwitchAdSolutions/pull/242)).
- Rebuild relayed responses with null bodies for statuses 204, 205 and 304. Reject invalid statuses and response-construction errors instead of leaving fetches pending ([#243](https://github.com/ryanbr/TwitchAdSolutions/pull/243)).
- Keep the GQL abort timeout active through the response-body read. Cap spoofed ads at the declared pod length and avoid claiming completion when the pod length is unknown ([#240](https://github.com/ryanbr/TwitchAdSolutions/pull/240)).
- Seek past buffered gaps after three frozen playback intervals during live CSAI breaks. Preserve deliberate pauses and reset gap tracking outside eligible breaks ([#244](https://github.com/ryanbr/TwitchAdSolutions/pull/244)).
- Restrict visibility-driven auto-resume to live streams in vaft and video-swap-new. Preserve paused VODs and use the player-owned video element. Vaft also respects recorded pause intent; testing retries verify the current player and content type ([#245](https://github.com/ryanbr/TwitchAdSolutions/issues/245)).
- Restore the release PiP reload guard in vaft testing. Use pause/play while PiP is active and preserve paused playback ([#262](https://github.com/ryanbr/TwitchAdSolutions/issues/262)). Browser-native PiP behavior still needs field testing.

### Diagnostics
- Add a worker-lifetime spoofed-ad count and clarify that spoofing is disabled by default. Keep the existing CSAI request counters ([#235](https://github.com/ryanbr/TwitchAdSolutions/pull/235)).
- Correct the release worker-crash comment: its direct reload bypasses the worker-side cooldown ([#234](https://github.com/ryanbr/TwitchAdSolutions/pull/234)).

### Distribution
- Set Violentmonkey page injection explicitly. Point userscript updates and installation links to this fork.
- Includes vaft 68.5.8, vaft testing 679.0.0, and video-swap-new 1.88.

## v68.5.7 (2026-08-27)

### Debug Logging
- **CSAI ad requests are now counted, split by whether vaft saw a break** — the `edge.ads.twitch.tv` detection was a once-per-session latch: one line per ad type, then silence for the rest of the session. It told you CSAI *exists*, not how much of it there is, and it could not surface the case that matters — an ad request arriving while the m3u8 carried no ad markers at all, so no break was detected, nothing was stripped, no backup was searched, and nothing else reached the log. Those are ads vaft is structurally blind to, and there was no way to tell how many there were. Requests are now counted per ad type and split on whether a detected break was in progress (`playerBufferState.inAdBreak`, already maintained from the worker's banner messages), logging the first and every tenth with both running totals and the channel on each line, so the ratio is readable from any single line of a session dump. Field-motivated: a `CSAI ad request detected — type: midroll` line was observed on `winton_ow2` with no `Ad detected` following it anywhere. Logging only — no behaviour change on any path. vaft only; video-swap-new and strip carry the same CSAI hooks but have no `playerBufferState`, so they cannot classify in-break vs not and keep the latch.

## v68.5.6 (2026-08-27)

### Added
- **Separate Twitch video ads beside the player and in chat are now hidden** — since ~July 2026 Twitch renders standalone `<video>` ad elements next to the stream and in chat (the "second player with a Play-ad button"). They are delivered *outside* the m3u8, so neither segment stripping nor backup-swapping touches them. The existing `hideTwitchAdOverlays()` tick now also matches `<video>` elements whose source is on the Amazon ad CDN (`media-amazon.com`) and hides, mutes and pauses them — a `display:none` `<video>` still plays audio. Matching is on the ad-CDN host alone, which cannot false-positive on the live stream: MediaSource always gives the primary player a `blob:` URL. The player-owned element is skipped as a second independent guard, and recycled elements are restored when their source is no longer an ad. **Known limitation:** page-context scripts cannot reach cross-origin iframes, so if Twitch renders these ads inside an iframe this guard will not see them — unconfirmed either way. Mirrors GosuDRM/TTV-AB v12.0.1–12.0.8. vaft only (#249)

### Fixed
- **Video lookups no longer resolve to an ad element** — `document.querySelector('video')` returns the *first* `<video>` in the DOM, which since the change above can be a side or chat ad. Five sites relied on it, including the unmute after a hard reload, the silent-re-mute backstop predicate, and both drift-correction paths — so mute and `playbackRate` work could land on an ad element, or be skipped because of one, instead of reaching the real player. All five now go through a `getPlayerVideoElement()` helper that skips elements the ad guard has marked. vaft only (#249)
- **The ad-element marker never registered** — `dataset.tasAdHidden` was assigned `''`, which `dataset` reads back as the empty string and is therefore falsy. The once-only log deduped nothing and fired on every buffer-monitor tick, the restore-recycled-`<video>` branch was unreachable dead code (a recycled element would have stayed hidden and muted permanently), and the guards that consulted the marker never guarded. Assigns `'1'`. vaft only (#249)
- **AV1 streams never reloaded onto the AVC swap playlist** — v68.5.0 added AV1 (`av0*`) to the ModifiedM3U8 build on the *master*-playlist side, but the *media*-playlist reload trigger still matched only `hev`/`hvc`. A native-AV1 stream therefore built the AVC swap and then never switched to it, playing AV1 straight into the strip path — the exact black screen v68.5.0 set out to fix, on the other enhanced family. The trigger now covers both families; `isHevc`/`stripHevc` renamed `isEnhanced`/`stripEnhanced` since the names no longer described what they gate. `SkipPlayerReloadOnHevc` keeps its name and now gates both. vaft only
- **A worker blob already carrying our hooks is no longer re-injected** — the Twitch-worker test accepts any `blob:` URL whose origin is twitch.tv, which includes the blob vaft creates itself. If such a URL re-entered the constructor — most plausibly another `Worker` wrapper delegating through, which happens when more than one Twitch ad blocker is active — the hooks were installed a second time on top of the first: duplicate `hookWorkerFetch`, duplicate m3u8 processing, duplicate `UpdateAdBlockBanner` messages. The already-fetched worker source is now tested for our own marker and passed through untouched when it matches. Prophylactic — no field report behind it. Applies to vaft, video-swap-new and strip. Prior art: GosuDRM/TTV-AB 16.2.3/16.2.4 (GosuDRM/TTV-AB#63)
- **iOS/iPadOS stayed pinned at 360p after an autoplay escape-hatch break** — `setSrc()` took `isNewMediaPlayerInstance` and `refreshAccessToken` from the same flag. On Apple touch devices `iosSoftReload` forces that flag false to keep the media element user-gesture-blessed (the v68.4.0 black-screen fix), which also silently dropped the token refresh. An `'early'` reload after an autoplay commit relies on that refresh to leave the autoplay-scoped 360p variant ladder; since `'early'` is always downgraded on iOS and `'post-ad'` is soft by definition, nothing refreshed the token again. The refresh now follows the requested reload kind, independent of whether the media instance is recreated — so the gesture blessing is preserved and Source quality can still be restored. The `setSrc` teardown-pause filter is armed on the same path, so the swap cannot be misread as user pause intent. **Desktop is bit-for-bit unchanged.** vaft only
- **A master-playlist variant without a `CODECS` attribute no longer throws** — the codec tests dereferenced `element.Codecs.startsWith(...)` directly, and `CODECS` is optional on a `STREAM-INF` line while the entry is recorded whenever `RESOLUTION` is present. All four codec checks now go through the `videoCodecFamily()` classifier already used in the testing scripts, and `Codecs` gained the `|| ''` fallback its `Audio`/`Video`/`Subtitles` neighbours already had. Also corrects two classification bugs that did not throw: the check was case-sensitive and only ever inspected the start of the whole attribute, so an audio-first `CODECS` value classified as non-AVC. Twitch emits video-first, lowercase prefixes and always includes `CODECS`, so this is hygiene and parity with the testing scripts rather than a fix for anything observed in the field. vaft only

## v68.5.1 (2026-07-23)

### Fixed
- **Audio left muted when the hard-reload pre-mute lands on a different `<video>` element** — the pre-mute sets `muted = true` on `document.querySelector('video')`, but `restore()` and the 5500ms backstop **re-query** `document.querySelector('video')` rather than reusing that reference. The re-query is deliberate and necessary (`setSrc({isNewMediaPlayerInstance:true})` replaces the element, so the original reference is dead), but it returns whichever `<video>` is *first in the DOM* — not necessarily the one that was muted. When those diverge, vaft unmutes one element and leaves its mute on another, so the video actually being watched stays silent. Two things make the mismatch likely now: Twitch has started rendering **extra `<video>` elements** for its new separate side/chat video ads (see #249), so `querySelector('video')` can resolve to an ad element; and **Firefox's Picture-in-Picture is browser-native and never sets `document.pictureInPictureElement`**, so the PiP reload-guard in `doTwitchPlayerTask` silently never fires there — Firefox PiP users get the hard reload (and therefore the pre-mute) that Chrome PiP users are shielded from, which is why it surfaced as "randomly muting while in PiP mode". Fix: `restore()` and the backstop now also clear the mute on the element that was *actually* pre-muted, if it is still connected and still muted. Gated on `wasInitiallyUnmuted` so it only ever clears a mute vaft itself set — it can never unmute an ad video — and it is a no-op on the normal hard-reload path, where the old element is disconnected. Emits an explicit `cleared leaked pre-mute` debug line so the leak is visible in field logs. Does **not** attempt to detect Firefox PiP (not reliably possible from page context); this only guarantees audio is never left muted. vaft only (#248, #253)

## v68.5.0 (2026-07-23)

### Added
- **Post-break video-wedge recovery** — detects the "audio running, video frozen after an ad break" wedge (most often noticed after switching tabs and coming back): the playhead keeps *advancing* because the audio clock is alive, while the decoder stops emitting new frames — a signature that the existing `currentTime`-based freeze checks are structurally blind to (they only catch a playhead that *stops*). A bounded watch is armed on the ad→no-ad transition; each buffer-monitor tick where `currentTime` advanced but `getVideoPlaybackQuality().totalVideoFrames` did not counts as evidence, and sustained evidence escalates a pause/play nudge, then a hard reload if it recurs. Reload-boundary frame-counter resets are treated as a re-baseline (not a false wedge), and a few healthy frame ticks disarm the watch. Mirrors GosuDRM/TTV-AB v12.0.0. Default on; disable via `twitchAdSolutions_disablePostBreakWedge='true'`. vaft only (#251)

### Fixed
- **AV1 enhanced-stream ad-break black screen** — the HEVC codec-swap put AV1 (`av0*`) in its *safe* swap-target pool and only triggered when an `hev`/`hvc` variant was present, so a native-AV1 1440p "enhanced" stream never had its codec rewritten and could go black for the entire ad break — and a HEVC stream could even be swapped *to* an equally-undecodable AV1 variant. AV1 is now classed as "enhanced" alongside HEVC: swap targets are AVC-only, and *any* enhanced variant (HEVC or AV1) triggers the swap. Enhanced-only streams (no AVC to swap to) are left untouched, matching the upstream all-enhanced short-circuit. Mirrors GosuDRM/TTV-AB v12.0.9 (`_isEnhancedCodecString` / `_stripHevcBackupVariants`, issue GosuDRM/TTV-AB #47). Pure correctness fix — no new flag; the existing `SkipPlayerReloadOnHevc` opt-out still gates the swap. vaft only (#251)
- **Desktop post-ad black-screen + play-icon stall on no-strip breaks** — issue #129. When an ad break stripped *no* segments (a `BackupSwapFirst` CSAI swap), nothing was injected into the MediaSource, yet the post-ad reload still ran as a *hard* reload — re-instantiating the media element and producing the desktop black frame + native play-icon teardown some users report. The post-ad reload now uses a soft reload (`kind: 'post-ad'`) on no-strip breaks and keeps the hard reload (`kind: 'early'`) only when strip activity (BLANK_MP4 / recovery injection) actually needs the MediaSource flush; mid-break freeze/gap escapes are unaffected (they still hard-reload). Default on; opt out via `twitchAdSolutions_softReloadNoStrip='false'`. vaft only (#251)

## v68.4.0 (2026-06-06)

### Fixed
- **Buffer monitor no longer backs off during an active ad break on a hidden tab** — the visibility-aware backoff polls the buffer monitor 3× slower when the tab is hidden (to save CPU on backgrounded tabs). That backoff now skips while `playerBufferState.inAdBreak` is true, so stall detection stays at full cadence during the recovery-critical window (backup search → reload) even on a backgrounded tab. Motivated by issue #129 (Firefox): a break starting on a hidden tab could leave the stream "stuck loading" until the user refocused the tab, because recovery polling had dropped to 3-9s. **Workaround, not a full fix** — the deeper cause is browser-level hidden-tab timer clamping + media/network deprioritization, which a page-context script can't override; this just removes vaft's own compounding backoff during the window that matters. Negligible cost (faster polling only while hidden *and* mid-break). N=1 field signal — shipping as a low-risk hardening that's also defensible on its own merits (don't throttle stall detection during an ad break). vaft only — video-swap-new has no visibility-aware backoff to gate (#237)
- **Post-ad re-entry stale-snapshot guard** — the all-segments-stripped recovery path serves `LastCleanNativeM3U8` (a <1.5s-old full-playlist snapshot) to prevent a black screen when stripping empties the playlist. On a *consecutive* ad break that re-enters within the 8s post-ad reload window, that snapshot can straddle the end-of-break hard reload and replay stale content from the previous break's clean tail. Now gated behind `!recentReloadReentry` (`streamInfo.LastPlayerReload` within 8s — reusing the same primitive vaft's existing HEVC reload-loop guard keys on): during the re-entry window the snapshot serve is skipped and the path falls through to the per-segment recovery cache, which is rebuilt from the current break's polls. Mirrors GosuDRM/TTV-AB v9.1.3 (`_isRecentPostAdReentry` gate on the cached-native serve). No field signal of the replay in vaft yet — preemptive defense-in-depth; vaft's 1.5s snapshot-freshness gate already bounds exposure far tighter than TTV-AB's 8s continuation window. vaft only — video-swap-new has the identical serve path but never assigns `streamInfo.LastPlayerReload` (its reload timestamp lives in main-thread scope, unreachable from the worker-serialized strip path), so the guard isn't cleanly applicable there without additional worker plumbing (#236)
- **iOS/iPadOS ad black-screen — soft reload instead of hard** — a hard reload re-instantiates the media element (`setSrc isNewMediaPlayerInstance`), which iOS/iPadOS treats as not user-gesture-"blessed" → `play()` is rejected → black frame + native play icon the user must tap, and re-firing it churns the element ("unable to hit play"). Surfaces on iPadOS in particular, where Twitch runs the MSE pipeline vaft hooks. On Apple touch devices, `'early'`/post-ad reloads now downgrade to soft (`hardReload = reloadKind === 'early' && !iosSoftReload`) so the existing blessed element is reused and resumes without a tap. Detection covers iPhone/iPad/iPod and the iPadOS-13+ desktop-UA masquerade (`navigator.platform === 'MacIntel' && maxTouchPoints > 1`; real Macs report 0). **Desktop is unaffected** — `iosSoftReload` is false on every desktop, so the expression collapses to the original `reloadKind === 'early'`. Anti-churn is already inherent in release (the existing `if (wasPaused) return` bails on reload-while-paused). Opt-out / A/B lever: `twitchAdSolutions_iosSoftReload='false'` restores hard reload. Trade-off: soft reload skips the MSE-buffer flush, but on CSAI-only breaks (`stripped 0`, no BLANK_MP4) there's nothing to flush. vaft only (#238)

## v68.3.0 (2026-05-21)

### Detection Evasion
- **Ad spoofing default flipped on → off** — was previously on by default with a localStorage opt-out (`twitchAdSolutions_disableAdSpoofing='true'` to disable); now off by default with a localStorage opt-IN (`twitchAdSolutions_disableAdSpoofing='false'` to re-enable). Rationale: convergent signals that the spoof's always-100%-watched + audible + visible beacon pattern (fires before a human would plausibly have watched the ad) may itself fingerprint as anomalous in Twitch's anti-adblock heuristics — silent fingerprinting that vaft's `GQL response status` surveillance line (which only catches loud rejections) cannot detect. Field signal: a Twitch ad overlay with countdown reached the user during an ad break on `warn` while spoofing was on, despite full vaft pod coverage and 100% Twitch acceptance of the spoof beacons — though the precise mechanism by which the spoof would drive overlay rendering is unverified (Twitch's player UI is driven by local m3u8 ad-cycle tracking, not GQL response — but a server-side coupling is plausible). Convergent with the TTV-AB maintainer's hypothesis. Mechanism retained intact: users who want to A/B test or explicitly opt in can set `twitchAdSolutions_disableAdSpoofing='false'`. vaft only (#NN)

## v68.2.0 (2026-05-21)

### Performance
- **Backup-retry cooldown cut 15s → 5s** — the `FailedBackupPlayerTypes` lockout (`if (failedAt && (Date.now() - failedAt) < 15000)`) kept the backup search off a contaminated player type for 15s. In the universal CSAI-flip reality a type can become clean again within seconds, so the 15s lockout left the search avoiding a now-recovered type far longer than warranted, prolonging ad-break stalling. Reduced to 5s, porting the GosuDRM/TTV-AB v8.0.0 "reduced ad-induced stalling" tuning (`_getBackupPlayerRetryCooldownMs` 15000→5000) to vaft's equivalent lockout. **Deliberate latency/load tradeoff:** a 5s cooldown means an ad-laden type is retried ~3× more often → more token/m3u8 fetches → more pressure on the `ConsecutiveTokenFetchFailures` detection/rate-limit tripwire. Shipped *with* the cold/warm token-fetch instrumentation below specifically so the added cold-fetch load is visible in field logs and the tradeoff can be tuned or reverted against data. vaft-only mechanism (video-swap-new has no equivalent) (#NN)

### Diagnostics
- **Backup-search cold/warm cache cost instrumented** — the `Blocking ads (<type>) — backup found in Nms` log now appends `(cold cache: N token fetch[es])` or `(warm cache)`. A per-search local counter increments on the cold path (`isFreshM3u8` — the GQL `getAccessToken` round-trip is only taken when `BackupEncodingsM3U8Cache[type]` misses; it is skipped when the encodings are cached). This decomposes the ~4s stacked sequential backup-search walk seen in field logs into cold-cache-first-break vs warm steady-state, so the latency can be designed against real data rather than guessed. Pure observability — no behavioral or load change; the entangled backup-search loop is untouched. Companion to the cooldown cut above — makes its cold-fetch-load cost visible in field logs (vaft) (#NN)

## v68.1.0 (2026-05-18)

### Performance
- **Ad-completion spoof deferred off the playlist critical path** — `notifyAdComplete` ran synchronously inside the worker's m3u8 processing on every ad-laden poll. Its `matchAll` over the playlist + per-ad `parseAttributes` loop + 6× `JSON.stringify` delayed returning the modified m3u8 to the player, manifesting as ad-break stutter. Now wrapped in `setTimeout(…, 0)` so the playlist is returned immediately and the spoof runs next tick — the GQL beacons aren't time-critical so the one-tick delay is irrelevant to Twitch. Ported back from the GosuDRM/TTV-AB v8.0.0 field finding (their commit `68fad6c`, "defer ad spoofing beacons to next tick to prevent player stutter") on the same spoof code TwitchAdSolutions contributed upstream. `notifyAdComplete`'s own internal try/catch is unchanged (vaft) (#NN)

## v68.0.0 (2026-05-17)

### Detection Evasion
- **Ad-completion spoofing: full multi-ad pod coverage** — follow-up to the spoofing lift below. The spoof previously fired once at break-start, but Twitch only discloses each ad's `#EXT-X-DATERANGE` when that ad starts playing — so a 6-ad pod surfaced one ad per m3u8 poll and only ad #1 ever got spoofed (`1/6` observed in field logs on peach / hadi_ow). `notifyAdComplete` now runs on every ad-laden poll (not just the break-start transition) and dedups via a new per-streamInfo `SpoofedAdIds` set, so each ad in the pod is spoofed exactly once as its DATERANGE appears — full N/N coverage. `total_ads` now derived from the `X-TV-TWITCH-AD-POD-LENGTH` attribute (true pod size) instead of the per-poll visible-match count. `SpoofedAdIds` cleared at break end. `video_ad_pod_complete` now fires **once per pod** (attached to the ad that completes the true pod size) instead of per-ad — a real player sends one pod_complete; emitting it 6× for a 6-ad pod would itself be a fingerprint, and if the pod never fully surfaces it is correctly never sent. Log reports cumulative progress plus debug context: `Spoofed ad completion for N new ad(s) (M/POD pod) — roll: midroll, src: <primary|backup-player-type>, pod-complete: <yes|no>` — `src` surfaces the stream-swap ad-ID-mixing limitation (a pod spoofed across primary+backup shows src changing mid-pod); `pod-complete` confirms the single pod_complete fired explicitly instead of inferring it from the M/POD ratio. Hot-path optimised since `notifyAdComplete` now runs every ad-laden poll (~hundreds per long multi-ad break): early-return once the dedup set covers the pod (skips the per-match parse loop on every post-completion poll), and a cheap `^ID="..."` pre-extract gates the dedup check before the full `parseAttributes()` so already-spoofed ads aren't re-parsed each poll. Failure-mode + response-status surveillance unchanged (vaft) (#225)
- **Ad completion spoofing lifted from testing → release** — when an ad break is detected, vaft now fires the GQL ad-tracking beacons (`video_ad_impression`, `video_ad_quartile_complete` × 4, `video_ad_pod_complete`) that Twitch's player would have sent if the ad had played normally. Spoof completes the ad-tracking signal Twitch expects, mimicking a "normal viewer" session. RADS-token extracted from the stitched-ad DATERANGE line. Per-pod, fires once per ad break at detection. Failures swallowed (never blocks normal ad-block flow). Default on; set `twitchAdSolutions_disableAdSpoofing=true` to opt out (for A/B testing whether spoofing affects ad break duration or detection behavior). Has been running in testing scripts for months without issues (vaft) (#223)

### Behavior Changes
- **`FastAutoplayFirstTry` now default-on** — previously opt-in via `twitchAdSolutions_fastAutoplayFirstTry=true`. Field surveillance from 2026-05 (memory: `project_all_channels_csai_only_marked`) confirmed every observed channel ends every ad break with `stripped 0` — Twitch migrated to CSAI delivery while keeping SSAI markers, so the "real SSAI" channel class where Source-tier backups occasionally succeed appears to no longer exist. With Source-tier exhaustion on every break, the full probe loop wastes ~1.5-2s of buffering on every break before committing to autoplay 360p via the escape hatch — `FastAutoplayFirstTry` skips that loop when the prior break already exhausted Source-tier. Auto-reset semantics unchanged: if Twitch ever brings back non-ad-laden Source backups and one wins, `LastBreakUsedEscapeHatch` clears and the next break runs the full probe again. Set `twitchAdSolutions_fastAutoplayFirstTry=false` to force the legacy full-probe path on every break (vaft) (#222)

### Robustness
- **Fast-autoplay periodic re-probe** — companion to the default-on flip above. Once a channel hits fast-autoplay, vaft would otherwise never re-test Source-tier for the rest of the session — if Twitch ever reverses universal CSAI delivery mid-session, the user would stay on 360p until they switched channels or refreshed. New `FastAutoplayConsecutive` counter increments on each fast-autoplay win (autoplay committed without testing Source-tier). After 5 consecutive wins, the next break forces a full Source-tier probe to detect channel recovery. If Source-tier still all ad-laden → autoplay wins as last-resort, `LastBreakUsedEscapeHatch` re-asserts, counter resets, fast-autoplay resumes. If Source-tier wins → flag clears, normal iteration resumes. Costs ~1.5-2s of probe-loop once every ~5 breaks (~25-50min interval at typical break density). Logs `[AD DEBUG] Fast-autoplay re-probe — testing Source-tier after N consecutive fast-autoplay breaks (channel-recovery check)` when it fires (vaft) (#222)

## v67.0.0 (2026-05-14)

### Bug Fixes
- **Worker early-reload state wedged after main-thread healthy-skip** — when the main thread skipped a reload because the player was healthy (`Skipping reload — player healthy (readyState=..., playing, latency=...s)` path), it returned silently without notifying the worker. The worker's `EarlyReloadTriggered` / `EarlyReloadAwaitingResult` flags stayed set, blocking subsequent early-reload firings in the same break even if a later poll legitimately called for one. Now sends `postTwitchWorkerMessage('ReloadSkipped')` before returning; worker-side handler clears the flags on receipt and decrements `EarlyReloadCount` so budget is preserved. Mirrors the testing variant's behavior. Logs `[AD DEBUG] Reload skipped by main thread (player healthy) — early reload state cleared, can retry` when the worker clears (vaft) (#NN)

### Diagnostics
- **Hard reload backstop SKIPPED log** — when the 5500ms backstop sees the element still muted but `userPauseIntent` is set, it silently no-ops to preserve user mute intent. Previously this branch produced no log, making it indistinguishable from "backstop never armed" in field traces. Now logs `[AD DEBUG] Hard reload backstop SKIPPED — element muted at 5500ms but userPauseIntent set (likely false-positive pause event during MSE teardown — issue #200 follow-up)` so future stuck-mute reports can be diagnosed conclusively (vaft) (#NN)
- **Backstop unmute fired log includes initial-mute state** — `Hard reload backstop unmute fired — element was still muted at 5500ms` now annotated with `(initial: unmuted, we pre-muted)` vs `(initial: already-muted on entry — recovering from silent Twitch re-mute)` to immediately distinguish the standard pre-mute path from the issue #200 recovery path in logs (vaft) (#NN)

## v66.2.0 (2026-05-14)

### Detection Improvements
- **Offline / channel-ended m3u8 shape detector** — log once per stream when the m3u8 transitions to a final shape (`#EXT-X-ENDLIST` present, no `#EXTINF:` segments). Distinguishes natural broadcast end from possible Twitch detection responses where the access token suddenly returns no segments. Helps disambiguate "is the stream really over?" from "did Twitch revoke our session mid-watch?" in field logs (vaft + video-swap-new) (#209)
- **Consecutive token-fetch failure tracker** — count consecutive failures across the backup player-type fetch loop (HTTP non-200, GQL response missing `streamPlaybackAccessToken`, exception during fetch). When the streak reaches 3+ — meaning none of the configured player types produced a usable Usher m3u8 in a single backup-search cycle — log once with the count. Resets to zero on the next Usher 200. Captures the signal for detection / integrity-rotation / rate-limiting events that previously only surfaced as generic "Found ads, switch to backup" timing anomalies or a silent fallthrough into autoplay (vaft + video-swap-new) (#209)

### Robustness
- **5s timeout on worker → main GQL fetch path** — `handleWorkerFetchRequest` (main-thread bridge for worker GQL requests: `getAccessToken` PlaybackAccessToken queries + ad-spoof beacons) previously had no explicit timeout, relying on the browser's default ~30s. If Twitch's GQL endpoint hangs, the worker's backup-search loop blocks on a single iteration for the full ~30s, manifesting as multi-second player freezes during ad breaks. `AbortController` with 5s timeout: well above normal Twitch GQL response (<1s typical) but bounds the worst-case wait. `AbortError` flows through the existing catch path → returns to the worker as a fetch error → `FailedBackupPlayerTypes` 15s lockout naturally kicks in, backup search continues to next type. Logs `'GQL fetch timeout (5s)'` to disambiguate from generic fetch failures (vaft + video-swap-new) (#217)

### Bug Fixes
- **Recover from silent Twitch re-mute across hard reloads (issue #200)** — field-confirmed via Tgod1991's v637 testing log: after vaft successfully unmutes a hard reload, Twitch can silently re-mute the element between ad breaks (after the existing 5500ms backstop window has expired). Previously, the pre-mute block's `if (v && !v.muted)` guard skipped setup entirely when the element was already muted, leaving AFK users with persistently-muted streams. New `vaftEverUnmuted` session flag tracks whether vaft has ever unmuted this session; combined with `RecoverFromSilentMute=true` default, the pre-mute / restore / backstop pipeline now also engages when `v.muted=true` *and* vaftEverUnmuted is true — strong signal of Twitch's silent re-mute pattern rather than user-initiated mute. First-session-mute users have vaftEverUnmuted=false → backstop never engages → mute respected. `weJustPaused` is set before `setSrc` so the pause-listener filters out the MSE-teardown pause event Twitch dispatches on the old `<video>` (without this, `userPauseIntent` could falsely flip to true during the reload, blocking the backstop's unmute). Disable via `twitchAdSolutions_recoverFromSilentMute=false` for users who deliberately mute mid-session (vaft) (#219)

## v66.1.0 (2026-05-09)

### Bug Fixes
- **Buffer-stall trigger cascading on thin-but-functional buffer at live edge** — field log on v66.0.0 captured a 4-fire cascade of `Attempt to fix buffering` on a heavy SSAI-uniform / autoplay-360p watch session. All four fires had `bufferDuration` legitimately under the 1s `PlayerBufferingDangerZone` (0.866 / 0.798 / 0.924 / 0.290) — PR #199's AND check was correctly identifying real momentary stalls (positionFrozen + thin buffer), but the pause/play "fix" interacts destructively with Twitch's playback-monitor: after the pause/play, Twitch responds with `Play - moving to buffered region 0.04xxx`, snapping the player back to near-zero on the new buffered region. Each cycle's currentTime ends up *lower* than the previous (`17.2 → 15.6 → 13.1 → 7.6` across 4 fires in 38s). Lowered `PlayerBufferingDangerZone` from 1 → 0.5 to restrict firing to truly-drained buffer (<0.5s) where pause/play recovery is unambiguously beneficial. The 0.5-1s "thin but functional" range now self-recovers without our intervention. Three of the four cascade fires above would now be skipped; the remaining 0.290 fire is a single intervention with no follow-up cascade (vaft) (#208)

## v66.0.0 (2026-05-09)

### Bug Fixes
- **Pre-mute restore on hard reload still left users muted on Edge** — followup to PR #201 in v65.4.0. Field reports on issue [#200](https://github.com/ryanbr/TwitchAdSolutions/issues/200) confirmed the regression was *reduced* but not eliminated: Edge's MSE init occasionally exceeded the 2500ms safety net, OR Twitch's own LS-restore at ~3000ms re-muted after our successful canplay-driven unmute. Three-layer fix: (1) listen for `loadeddata` and `playing` alongside `canplay` — Edge dispatches these independently, first-fired wins via the existing idempotent `done` guard; (2) safety setTimeout bumped 2500ms → 4000ms; (3) (vaft only) backstop force-unmute at 5500ms — if the element is *still* muted at that point AND `playerBufferState.userPauseIntent` isn't set, force one more unmute (idempotent, preserves user-mute intent). Logs `[AD DEBUG] Hard reload backstop unmute fired — element was still muted at 5500ms` when the backstop path engages, so future failures can be diagnosed conclusively (vaft + video-swap-new) (#206)

### Detection Improvements
- **`EXT-X-DATERANGE:CLASS="twitch-trigger"` recognized as ad signifier** — the "Potential ad markers seen but not in AdSignifiers" diagnostic logged this DATERANGE class consistently across multiple SSAI-uniform channels (`mande`, `nicewigg`, `thatmartinkidtv`, `fifakillvizualz`, `warn`, `slvm`, `imnio`, `timthetatman`) for several weeks of organic surveillance. Always observed in ad-detected polls, never seen outside an active ad break. Adding it to `AdSignifiers` lets `hasAdTags()` recognize ad m3u8s on the first poll, eliminating a previously-observed false-recovery loop on these channels (site appeared clean on poll 1 because recognized markers hadn't materialized yet, then dirty on poll 2 — the FastAutoplayFirstTry hybrid recovery path was firing falsely as a result). Sibling DATERANGE classes (`twitch-session`, `twitch-stream-source`) are session/source metadata and remain in the candidates list as non-ad markers (vaft + video-swap-new) (#207)

### Robustness
- **Worker prototype manipulation per-link try-catch** — `getCleanWorker()` and `reinsertWorkers()` walk the `Worker` prototype chain calling `Object.setPrototypeOf()` on each link. If a foreign extension or page script has frozen `Worker.prototype` or made `[[Prototype]]` non-configurable, those calls throw `TypeError`, propagate up out of `hookWindowWorker`, and ad blocking silently fails for the session. Per-link try-catch lets the chain walk continue past a single foreign-frozen link instead of aborting entirely. Mirrors TTV-AB v7.0.1's "Worker Hook Crash Resilience" fix (vaft + video-swap-new) (#203)
- **Worker `eval(workerString)` crash guard** — inside the worker blob, `eval(workerString)` executes Twitch's fetched player logic. If the workerString is malformed (Twitch ships a blob format change, network corruption returns partial JS), the throw goes uncaught inside the worker — fires an `error` event but doesn't kill the worker per HTML spec, so vaft's hooks stay alive but Twitch's logic never runs, producing weird init issues with no diagnostic. Wrap the eval in try-catch with `console.error('[AD DEBUG] Worker eval failed — Twitch player logic not loaded:', e)` so the failure mode surfaces. Mirrors TTV-AB v6.8.0's "Worker eval Crash Guard" fix (vaft + video-swap-new) (#204)

## v65.4.0 (2026-05-08)

### Bug Fixes
- **Pre-mute restore listener targeting wrong `<video>` element** — PR #189 (v64.1.0) added a pre-mute through hard reload to hide the MSE-teardown audio click, with the unmute restore wired via `v.addEventListener('canplay', restore, { once: true })` on the current `<video>` element and a 1500ms safety setTimeout backstop. But `setSrc({ isNewMediaPlayerInstance: true })` tears down MSE and Twitch creates a NEW `<video>` element — the canplay listener was on the now-detached original, so the event fired on the new element with no listener attached. Only the safety setTimeout restored unmute, which on slower MSE init (Edge especially) could land before the new element was attached/decoded, leaving the player muted until manually toggled. Field-reported on [#200](https://github.com/ryanbr/TwitchAdSolutions/issues/200) — Edge user on heavy SSAI-uniform channels (`fifakillvizualz`, `imnio`) reported "self-mute every few minutes" as every post-escape hard reload triggered the bug, requiring "unmute and mute and unmute" to recover audio (the classic Twitch-after-setSrc audio-state desync). Listen on `document` (capture phase) so the `canplay` event from any `<video>` element triggers the restore, plus an idempotent guard preventing the safety setTimeout from re-applying unmute if the listener already fired. Safety net bumped 1500ms → 2500ms for Edge/MSE-init slack (vaft + video-swap-new) (#201)

## v65.3.0 (2026-05-03)

### New Features
- **`FastAutoplayFirstTry` (opt-in) — skip Source-tier probe loop on SSAI-uniform channels** — on channels like warn / emongg / mande / slvm where every midroll break ends the same way (all 4 Source-tier types contaminated, autoplay 360p committed via `PreferLowQualityBackup` escape hatch), the probe loop spends ~1.5-2s every break confirming what the prior break already proved. New `streamInfo.LastBreakUsedEscapeHatch` signal: set when a break commits autoplay via the escape hatch with all 4 Source types contaminated, cleared as soon as a Source-tier type wins again. When `FastAutoplayFirstTry=true` and `LastBreakUsedEscapeHatch=true`, the next break's iteration prepends `autoplay` to position 0 of `playerTypesToTry`, trying it first. If autoplay is contaminated this break too, iteration falls through to Source-tier as normal — no behavior change. Self-healing: one break of "wrong choice" is the worst case, then the signal clears. Default off; enable via `localStorage.setItem('twitchAdSolutions_fastAutoplayFirstTry', 'true')`. Addresses [#197](https://github.com/ryanbr/TwitchAdSolutions/issues/197) (vaft) (#198)

### Bug Fixes
- **Buffer-stall detector firing on healthy thin-buffer breathing** — the trigger was `(positionFrozen || bufferDuration < PlayerBufferingDangerZone)`, so a healthy livestream at the live edge with ~1-2s of buffered headroom would fire whenever `state.position` and `video.currentTime` happened to be equal across two consecutive polls (typically a brief ~1s segment-fetch idle). Field log on Firefox 150 showed three consecutive false fires (`bufferDuration` 1.10 / 1.71 / 2.13 — all above the 1s `DangerZone`), each running `pause/play`, which knocked the player back to `readyState=1` / `currentTime=0` / `paused=true` — at which point the trigger then escalated to a real reload, the post-reload thin-buffer state matched again, and the cycle repeated as user-visible 6-8s pauses. Tightened the trigger to AND: real stalls (frozen position AND draining buffer) still fire on the same poll cadence, but healthy thin-buffer feeds where `bufferDuration` stays at or above `DangerZone` no longer trip the detector (vaft) (#199)
- **FFZ video-element-recreate cascading into buffer-stall escalation** — FrankerFaceZ's audio compressor wraps `player.load()` and creates a fresh `<video>` element on every load (`src/sites/shared/player.jsx` `replaceVideoElement`); Twitch's own playback-monitor then snaps the new element to `"buffered region 0.04xxx"` while the buffer rebuilds. During that brief ramp-up window `state.position` and `video.currentTime` plateau together — exactly the `positionFrozen` shape — and `playerBufferState`'s previous-element snapshots still match across polls. Track the `<video>` element identity each tick and clear `numSame`/`fixAttempts`/`recoveryReloadUsed` whenever the element reference changes, so a video-element swap is treated like a fresh reload regardless of whether we initiated it. Generalizes to any non-VAFT video swap (FFZ now, future userscripts later) (vaft) (#199)
- **Orphaned worker blob URLs leaking on every worker replacement** — each time Twitch creates a new Web Worker (channel switch, player reload), `hookWindowWorker` produced a fresh blob via `URL.createObjectURL` and overwrote `injectedBlobUrl` without revoking the previous URL. Twitch's own `revokeObjectURL` ignores our blobs (we mask their entry from its bookkeeping), so each unrevoked blob (~100KB) sat in browser memory until page unload — a multi-hour channel-hopping session could retain 1-5 MB of orphaned blobs. Captured `originalRevokeObjectURL` is now promoted to module scope so the Worker constructor can revoke the prior blob via the original (un-masked) function before creating the new one (vaft + video-swap-new) (#139)

## v65.2.0 (2026-05-02)

### Changed
- **`EarlyReloadPollThreshold` default lowered 5 → 3** — release now matches the testing variant. The threshold gates how many consecutive all-stripped polls (each ~2s) must elapse before firing an early reload during heavy SSAI freezes. Previously `5` (~10s stuck), now `3` (~6s stuck). Field reports indicated testing felt smoother on SSAI-uniform channels (warn / emongg / mande / dafran) where every break exhausts the Source-tier backup search; this brings release in line. Existing safeguards (1-reload-per-recovery cap, 30s cooldown auto-escalating to 90s on 3+ rapid reloads, recent buffer-stall false-positive fixes) bound the downside of more aggressive triggering. Override via `localStorage.setItem('twitchAdSolutions_earlyReloadPollThreshold', '5')` to restore the old default (vaft) (#196)

## v65.1.0 (2026-05-02)

### Bug Fixes
- **Buffer-stall detector reload cascade in post-MSE-init state** — followup to v65.0.0's fix. The previous condition required both `state.position` and `video.currentTime` to be frozen before declaring stalled, but post-reload MSE init has both genuinely frozen at 0 (`currentTime=0` because nothing's decoded yet, `state.position=0` because the player just torn down, `paused=true` because the element isn't trying to advance, `readyState<2` because no current data is available). The detector counted these as same-state polls, escalated to another reload, the new MSE init produced the same 0/0/paused state, and the trigger fired again — reload loop. Added a top-level skip when `videoEl.readyState < 2 || videoEl.paused` — holds counters (neither increments nor resets) so a real stall sequence interrupted by a brief init dip resumes counting on the next active poll. Also catches the IVS-player-wrapper-vs-`<video>`.paused race during reload teardown / autoplay-policy mute toggles (vaft) (#195)

## v65.0.0 (2026-05-02)

### Bug Fixes
- **Buffer-stall detector misfiring every 8s on healthy playback** — the stall trigger compared `playerBufferState.position == position` where `position = player.core.state.position`. Twitch updates `state.position` in batches on reload-heavy / low-latency channels (frozen ~12s at a time while `video.currentTime` advances continuously). After 3 same-state polls, the trigger latched and `Attempt to fix buffering` fired every 8s (= `PlayerBufferingMinRepeatDelay`), each escalation eventually causing a real reload → user-visible pause/skip cascade. Stall trigger now requires BOTH `state.position` AND `video.currentTime` to be unchanged before declaring stalled — `currentTime` is the source of truth for actual playback progress. Real stalls (both frozen) and critical buffer drains (`bufferDuration < 1`) still trigger as before. Field-validated against [#193](https://github.com/ryanbr/TwitchAdSolutions/issues/193) and a second user report (vaft) (#194)
- **`autoplay` getting auto-pinned as backup player type, breaking last-resort fallback** — `PinBackupPlayerType=true` (vaft default) was pinning every committed type including `autoplay`. `PreferLowQualityBackup` keeps autoplay as the LAST entry of `playerTypesToTry` so the iteration-end last-resort branch commits it when all Source types are ad-laden, producing the intended 360p clean fallback. When autoplay got pinned, the next break's pin-reorder moved it to position 0, leaving `mobile_web` (or whichever) at the end position — the last-resort branch then committed THAT ad-marked type instead of autoplay's clean 360p backup, engaging strip+recovery on Source-tier ad-marked content. Single-condition fix: skip pinning when `backupPlayerType === 'autoplay'`. Source-tier types still pin as before (vaft) (#192)
- **Post-ad HEVC reload-loop on stitched-ad transitions** — at end of an ad break, `_resetStreamAdState` clears `IsUsingModifiedM3U8` to false. Post-ad continuation markers arriving within ~8s re-fired the HEVC reload because the `!IsUsingModifiedM3U8` condition was satisfied again — redundant teardown/rebuild a few seconds after the previous reload settled. Added `Date.now() - streamInfo.LastPlayerReload < 8000` guard so the backup-stream path takes over for post-ad-continuation breaks instead (vaft) (#191)
- **`AdSegmentCache` unbounded growth on long sessions** — each entry is a URL string + `Date.now()` timestamp (~200-300 bytes); over a multi-hour session with frequent ad breaks, the Map could reach MB-scale. The existing diagnostic at this site logged `[AD DEBUG] AdSegmentCache crossed 1000 entries — possible cache bloat` but did nothing about it. Converted to a self-healing FIFO bound: when `size > 1000`, evict the oldest 200 entries (Map iteration order is insertion order). Old ad URLs are unlikely to be requested again; if they are, they get re-cached via the strip path normally (vaft) (#191)

## v64.1.0 (2026-05-01)

### Bug Fixes
- **Audio click on hard reload at end of CSAI ad break** — field-observed on warn channel: hard reload to restore Source quality after autoplay (360p) escape-hatch backup produced an audible click/pop as the new MediaSource crossed a discontinuity boundary on first audio frames. Added a pre-mute right before `setSrc()`, restored on the `<video>` element's `canplay` event with a 1500ms safety cap. Trades the click for a brief silence (~100-300ms typical) that ends as soon as audio is decodable. Skipped if user was already muted, so user-mute intent is preserved. The existing 3000ms LS-restore timer remains as a backstop. (vaft hard reload only via `kind: 'early'`; video-swap-new every reload since `setSrc` always tears down MSE) (vaft + video-swap-new) (#189)
- **video-swap-new reload cooldown defeating thin-cache early reload** — worker-triggered early-reload (`UboReloadPlayer`) was passing through the same `reloadTwitchPlayer` cooldown gate as buffer-monitor reloads, so the freeze-recovery fast path got blocked for the remainder of the cooldown window. Added `kind: 'early'` to the worker's postMessage; main-thread message handler threads it through to `reloadTwitchPlayer(isPausePlay, reloadKind)`; cooldown gate now bypasses on `kind === 'early'` while bookkeeping (timestamp, 90s auto-escalation on 3+ rapid reloads) still runs. Mirrors vaft's existing routing pattern (video-swap-new) (#188)
- **video-swap-new misleading CSAI fast-path log** — `[AD DEBUG] CSAI fast path — all segments live, skipping backup search` was emitted once per break and read like a permanent state, but only described the poll on which it fired. When Twitch shifted mid-break from CSAI tracking pixels to SSAI stitched segments, the backup search legitimately fired — making field logs read as a contradiction. Reworded to be poll-scoped, added a new `[AD DEBUG] Playlist now contains stitched ad segments — CSAI fast path no longer applies, falling through to backup search` transition log that fires the first time the SSAI branch is taken in a break where the CSAI fast path log had previously fired. Pre-existing bug fixed: `HasLoggedCsaiFastPath` was never reset at end-of-break in the testing variant; now reset alongside the new `HasLoggedCsaiToSsaiTransition` flag (video-swap-new) (#188)

## v64.0.0 (2026-05-01)

### New Features
- **Bounce-tolerant ad-end detection + slow-path max-wait gate** — adds `PendingAdEndAt` + `AdEndBounceCount` to StreamInfo. The first clean poll of a break sets the timestamp; subsequent ad-marker bounces within a 12s staleness window keep it alive (incrementing the bounce counter) instead of resetting. Independent slow-path escalation: if `>= 12s` has elapsed since first clean poll, the ad cycle ends regardless of `CleanPlaylistCount`. Without this, channels where Twitch flips markers in/out faster than the poll cadence could wedge the player on backup indefinitely. Mirrors TTV-AB v6.6.7 #1/#4. Logs `[AD DEBUG] Slow-path ad-end escalation` with bounce count + elapsed when the gate fires below threshold (vaft + video-swap-new) (#186)
- **Real-time contamination-aware backup reorder** — at start of backup search, if `LoggedBackupAdsByType` has entries from earlier in the same break, move those types to the end of `playerTypesToTry` so untried/clean types get tried first on subsequent polls. Field-validated on `warn` channel where `site` was the first-tried (and contaminated) type (vaft) (#177)
- **Clip editor + visibility de-spoof sync from TTV-AB** — early-return on `clips.twitch.tv` host or `/<channel>/clip/<slug>` path so the clip editor preview isn't frozen by ad-block hooks. Removed the `document.hidden` / `visibilityState` / `hasFocus` getter spoofs and the capture-stage `visibilitychange` swallow listener; replaced with a plain bubble-phase resume-on-focus listener. **BetterTTV's "Mute Invisible Player" works again** along with any other visibility-driven page script (vaft + video-swap-new) (#185)

### Bug Fixes
- **Require 3 consecutive clean polls before declaring ad-end** — was conditional `1 if NumStrippedAdSegments==0 else 2`. On SSAI-uniform channels (warn/pge4/dafran/emongg) where the backup-swap path commonly produces `NumStrippedAdSegments==0`, a single brief clean window mid-break would flip `IsShowingAd` false, then ad markers would re-inject and the worker would re-enter ad blocking 1-3 seconds later. TTV-AB hit the same false-positive at 2 probes and bumped to 3 in v6.6.7 ("Ad-End Re-Entry Stability") (vaft) (#184)
- **HEVC fallback: copy AUDIO/VIDEO/SUBTITLES groups onto rewritten variant** — when 1440p HEVC variants are swapped for the closest non-HEVC URL in `ModifiedM3U8`, only the `CODECS` attribute was being rewritten. The `EXT-X-STREAM-INF` line kept the HEVC variant's `AUDIO`, `VIDEO`, and `SUBTITLES` group identifiers — pointing at media tracks the AVC backup may not actually carry, causing audio mismatch / desync / black screen at the HEVC→AVC handoff. Mirrors TTV-AB v6.7.5's parser fix (vaft) (#187)
- **Lockout backup types that return GQL `server error`** — the `!spat` branch was the only failure mode that didn't mark `FailedBackupPlayerTypes`. Field-observed on `warn`: embed and autoplay returned `server error` ~34 times each per break before. Now the same 15s lockout applies, reducing in-break retries to ~4 per type and saving ~30 GQL round-trips per affected break (vaft) (#178)
- **Reset `ConsecutiveZeroStripBreaks` on any positive signal** — the reset branch only fired on `hadStrippedSegments`, but the increment guard covers both `hadStrippedSegments` and `HasConfirmedAdAttrs`. Asymmetric — a real confirmed ad cleanly blocked via backup-swap (0 stripped + confirmed attrs) didn't reset prior suspicious history, leading to misleading false-positive warnings on subsequent breaks (vaft) (#180)
- **Rate-limit position-jump drift detector to once per 30s** — repeated `[AD DEBUG] Drift correction: catching up at 1.1x` logs were firing on tight intervals during recovery, with each invocation re-arming an interval that overlapped previous ones. Wall-clock guard ensures at most one rearm per 30s (vaft) (#183)
- **Preserve `lowLatencyModeEnabled` and `persistenceEnabled` across reloads** — these localStorage keys were missing from the post-reload preservation snapshot. Reloading reset them to defaults, breaking low-latency mode and persistence preferences for users who had explicitly toggled them (vaft + video-swap-new) (#172)

### Performance
- **Convert SERVER-TIME `.match(string)` and regex to literal** — two perf passes through `getServerTimeFromM3u8` and the SERVER-TIME parsing path. Both use compiled regex literals instead of string-arg `.match()` and `new RegExp(...)`, freeing the regex compiler from re-parsing on each m3u8 fetch (vaft + video-swap-new) (#174, #175)

### Diagnostic Logging
- **Differentiate autoplay pinned vs fallback in commit message** — when autoplay backup commits, the log now distinguishes "autoplay pinned (last-resort fallback)" from "autoplay (PreferLowQualityBackup escape hatch)" so post-mortems on field logs can tell which path engaged (vaft) (#181)

### Tests
- **Sync signifier tests + add benchmark harness** — keeps test fixtures aligned with the runtime AdSignifiers list, and adds a benchmark suite for hot-path m3u8 parsing so future perf changes can be measured (#176)

## v63.0.0 (2026-04-22)

### New Features
- **BackupSwapFirst default-on (architectural shift to TTV-AB-style ad-blocking)** — on ad detect, immediately swap to a backup player-type m3u8 instead of stripping native. Avoids MediaSource mixing from strip + BLANK_MP4 + recovery activity (the root cause of A/V desync and loading-circle symptoms). Field-tested across winton_ow2, warn, aspen, karq, jwantedl, hiimsky, junothemartian — fewer loading circles, faster backup commit times (415-861ms after warm cache). Preserves opt-out via `twitchAdSolutions_backupSwapFirst=false` for anyone who wants the legacy sticky CSAI strip path. Cost: extra token fetches per ad break (bandwidth tradeoff for smoother UX) (vaft) (#168)
- **Log GraphQL errors field in access-token diagnostic** — when `streamPlaybackAccessToken` is missing from a GQL response, log the `errors` field content (truncated to 300 chars) alongside response keys. Enabled field diagnosis of the embed-specific `server error` response confirmed by #171 (vaft + video-swap-new) (#170)

### Bug Fixes
- **Broaden twitch-stitched-* DATERANGE coverage via prefix signifier** — replace exact `EXT-X-DATERANGE:CLASS="twitch-stitched-ad"` with the prefix `twitch-stitched`. Catches `-ad`, `-mid`, `-pod`, and any future `twitch-stitched-*` variant. Twitch-prefixed so no false-positive regression from PR #120's bare-`stitched` substring issue (vaft + video-swap-new) (#166)
- **Unknown-signifier diagnostic substring-match** — the diagnostic was doing exact-string comparison against `AdSignifiers`, so it reported `twitch-stitched-ad` as "unknown" even though the `twitch-stitched` prefix covers it. Match `hasAdTags`'s substring semantics — a candidate is "known" if any AdSignifier appears within it (vaft + video-swap-new) (#167)
- **Accept both `streamPlaybackAccessToken` GQL response shapes** — Twitch returns the token at either `response.data.streamPlaybackAccessToken` (most player types) or `response.streamPlaybackAccessToken` (observed on embed). Only the first shape was handled; embed was silently dropped as a backup option. Accept either shape via optional-chaining fallback (vaft + video-swap-new) (#169)
- **Reorder BackupPlayerTypes (embed last) + change FallbackPlayerType** — embed's GQL access-token consistently returns `"server error"` when requested from `twitch.tv` origin (confirmed via PR #170 diagnostic). Previously embed was first-try, wasting ~200-400ms per break on the failed round-trip. Move embed to end of `BackupPlayerTypes` (site first now), change `FallbackPlayerType` from `'embed'` to `'site'`. Faster backup commit + more reliable last-resort fallback (vaft + video-swap-new) (#171)

## v62.1.0 (2026-04-21)

### Bug Fixes
- **Don't fire loading-circle reload during in-flight reload** — triple-reload scenario observed on aspen: early reload 1/2 fired, then the buffer monitor detected `readyState=0` (the expected transient state during reload teardown) and fired a redundant loading-circle reload, then early reload 2/2 fired. Three hard reloads within seconds. Gate the loading-circle detector on `playerBufferState.lastReloadAt` (set by any reload path, not just loading-circle's own). Also reset `adStallStartAt` in `doTwitchPlayerTask` so stall measurements don't carry stale values across reload boundaries (vaft) (#164)
- **Force reload after ANY committed backup (A/V desync prevention)** — field observation: audio-ahead-of-video desync compounds across escape-hatch breaks. Each escape-hatch break leaves MediaSource with mixed-source segments (backup-fetched via alternate-token access + native-fetched post-flip), causing audio/video decoder tracks to drift, which accumulates across breaks. PR #163 added the post-escape reload for the autoplay (360p) case; this extends it to any committed backup (Source-quality types included). Cost: ~1-2s black screen after every escape-hatch break (tradeoff for clean audio). Pure CSAI-only breaks with no backup commit unchanged (vaft) (#165)

## v62.0.0 (2026-04-21)

### New Features
- **`PreferLowQualityBackup` default-on** — flip the hybrid safety net from opt-in (default `false`) to default on (default `true`). Field-tested across winton_ow2, aspen, junothemartian, august, karq, jwantedl, l0ok_at_me. Clean CSAI-path breaks pass through untouched (no regression); heavy-SSAI 2-ad pods that would otherwise freeze ~36s now recover via escape hatch + backup search. Preserves opt-out via `twitchAdSolutions_preferLowQualityBackup=false`. Also reduces support burden — users hitting SSAI freezes no longer need to discover the flag (vaft) (#159)
- **Worker crash recovery for IVS WASM worker** — IVS WASM worker can fire `RuntimeError: index out of bounds` and die silently. Single crash produces multiple error events; add dedupe flag pattern (borrowed from TTV-AB v6.3.4). On first error, trigger hard reload via the main reload path — Twitch re-spawns the worker as part of the new player instance. Reuses existing reload cooldown for loop prevention (vaft + video-swap-new) (#160)

### Bug Fixes
- **Lower sticky CSAI escape hatch threshold from 6 to 4 polls** — field logs showed 2-ad heavy-SSAI breaks exhausting the early-reload budget then sitting in the recovery loop for 3+ more polls, ending naturally at poll 5 before the old threshold of 6 could fire. Lower to 4 polls (~8s stuck) — budget-exhausted recovery is clearly unproductive by that point, fall through to backup search sooner (vaft) (#158)
- **Full Response shape in worker-bridge fetch** — fabricated Response objects in the worker-bridge FetchResponse path were missing native `url`, `ok`, `redirected`, `type` properties. IVS WASM validates these on Spade/tracking requests and throws internal NetworkError when they're missing, halting playback. Add the four fields to the payload; apply via `Object.defineProperty` on the reconstructed Response. Ported from TTV-AB v6.3.5 (vaft + video-swap-new) (#161)
- **Exempt post-ad reload from CSAI cascade cooldown** — post-ad reload fires once per break at natural break end; the ad break cycle itself rate-limits the path. Field case on karq: loading-circle reload fired mid-break at t=0, break ended at t=27, post-ad reload was blocked by 30s cooldown, player stalled at `readyState=2 paused=true` until buffer monitor seeked. Drop the cooldown check from the post-ad path; cascade-risk paths (buffer monitor auto-reload, in-break retries) still respect it (vaft) (#162)
- **Reload to restore Source quality after autoplay (360p) fallback** — first field observation on l0ok_at_me preroll: all 4 Source types were ad-laden, autoplay committed as last-resort backup, but the end-of-break CSAI-only path cleared the backup flag without triggering a reload. Player's access token stayed autoplay-scoped (variant ladder is 360p-only), so viewer stayed stuck at 360p until a future break forced a reload. Add an autoplay-specific post-break hard reload to refresh the token and restore Source variant ladder (vaft) (#163)

## v61.0.0 (2026-04-21)

### Bug Fixes
- **Narrow AdSignifiers to 4 markers to reduce post-ad residual false positives** — TTV-AB's CHANGELOG flagged that broad ad-marker detection caused false re-entry into ad-blocking state: residual metadata tags briefly persist after ad-end, and any one would trigger a new ad cycle. Dropped 5 signifiers known to linger post-ad (`X-TV-TWITCH-AD`, `SCTE35-OUT`, `twitch-stream-source`, `twitch-trigger`, `twitch-ad-quartile`); kept 4 ad-start markers (`stitched-ad`, `EXT-X-CUE-OUT`, `twitch-stitched-ad`, `twitch-maf-ad`). URL-pattern detection unchanged (vaft + video-swap-new) (#152)
- **Hard-seek to live edge after hard reload when drift > 5s** — post-ad hard reload fires correctly (new MediaSource + token) but drift correction at 1.1x playback would take 5-10 minutes to catch up 30-60s of A/V timestamp desync accumulated from strip+BLANK_MP4+recovery activity. When `liveEdge - currentTime > 5s`, hard-seek `video.currentTime = seekable.end` to instantly re-align audio and video decoder state. Small drift still uses gradual 1.1x catch-up; soft reloads unchanged (vaft) (#154)
- **Always run post-reload recovery (unmute fix)** — the post-reload setTimeout was gated on captured localStorage values; if Twitch hadn't written `video-quality`/`video-muted`/`volume` at reload time (fresh session, private mode, cleared cache), the entire recovery block skipped — including the Chrome-autoplay unmute. Remove the outer guard so recovery always runs; LS restore stays individually guarded inside the callback (vaft + video-swap-new) (#155)
- **Respect user mute intent in post-reload unmute** — the force-unmute (`videos[0].muted = false`) was unconditional. If a user intentionally muted the stream before an ad break, a reload would override their intent and unmute them. Check `currentMutedLS` for Twitch's `'{"default":true}'` marker (written when user mutes via UI); if present, skip the unmute. Chrome autoplay mute still clears because no-LS / `'{"default":false}'` cases don't match the marker (vaft + video-swap-new) (#156)

### Diagnostic Logging
- **Log potential ad markers not in AdSignifiers** — scans playlist during ad-break processing for `EXT-X-DATERANGE:CLASS="twitch-*"` classes and `SCTE35-*`/`EXT-X-CUE-*` tags. Candidates not in the active signifier list are logged once per break as `[AD DEBUG] Potential ad markers seen but not in AdSignifiers: ... (candidates for future inclusion)`. Helps identify new markers Twitch introduces without guessing — add them only after observing real usage. Tracked via `HasLoggedUnknownSignifiers` (mirrors `HasLoggedAdAttributes` once-per-break pattern), reset at end-of-break (vaft + video-swap-new) (#153)

## v60.4.0 (2026-04-20)

### Bug Fixes
- **De-escalate auto-boosted reload cooldown when burst subsides** — auto-escalation from 30s → 90s (triggered by 3+ reloads in 5 minutes) was permanent for the page lifetime; `ReloadCooldownSeconds` never reverted even after `reloadTimestamps` aged out. A transient bad period (e.g. one SSAI-heavy 2-minute window) permanently stiffened the cooldown for the rest of the session, blocking legitimate freeze-recovery reloads on subsequent breaks. Track the pre-escalation value and revert when the sliding-window count drops below 3 (video-swap-new) (#150)
- **Match sticky path's thin-cache early-reload budget on normal path** — PR #134 bumped the sticky CSAI path's early-reload budget to `max(2, PodLength)` when the recovery cache has <3 segments, but the normal backup-search path was left at `max(1, PodLength)` with the same thin-cache threshold. On a 1-ad pod with thin cache, a single misdirected reload would exhaust the budget; now gets a second chance to match sticky-path behavior (vaft) (#151)

## v60.3.0 (2026-04-20)

### New Features
- **`PreferLowQualityBackup` hybrid safety net** — opt-in via `localStorage.twitchAdSolutions_preferLowQualityBackup = 'true'`. Keeps the sticky CSAI fast path (default behavior, no regression on clean breaks), but adds two safety nets for SSAI-heavy freezes: (1) sticky escape hatch — after 6 consecutive all-stripped polls (~12s) inside the sticky path with the early-reload budget exhausted, fall through to backup search instead of staying stuck; (2) autoplay (360p) appended as a last-resort backup player type when all Source types (embed/site/popout/mobile_web) are ad-laden. Autoplay stays last so the 360p quality hit only occurs when no Source backup is available. Includes diagnostic logs for escape hatch firing and post-escape backup commit (vaft) (#149)

### Bug Fixes
- **Loading-circle health check now uses hard reload** — PR #96's health-check reload was still soft after the PR #144 soft-reload switch, meaning a loading-circle recovery kept the same dirty MediaSource buffer that caused the circle. Route via `kind: 'early'` so the health check gets a fresh MediaSource and access token. Matches the early-reload path's hard-reload behavior (vaft) (#149)



### Bug Fixes
- **Audio/video desync after ad breaks** — PR #144's universal soft reload preserved the MediaSource buffer across reloads, so timestamp weirdness from `BLANK_MP4` injection and recovery segment replay accumulated over time, causing audio/video drift after several ad breaks. Post-ad reload now uses hard reload (new MediaSource, fresh access token) whenever strip or modify activity occurred. HEVC force reload stays soft (codec change only, no strip). Pure CSAI breaks still skip the reload entirely (vaft) (#148)

## v60.1.0 (2026-04-18)

### Bug Fixes
- **Increase early reload budget when recovery cache is thin** — when `RecoverySegments.length < 3`, budget is now `max(2, PodLength)` instead of `max(1, PodLength)`. Gives Twitch a second chance to stop serving ads before giving up. Critical fix for heavy SSAI breaks reported in issue #129 (vaft) (#134)
- **Reset `EarlyReloadTriggered` on 'still ads' result** — the flag was never reset after an early reload landed back in ads, blocking the budget from ever firing a second reload. Applied to both sticky CSAI path and normal backup-search path (vaft) (#134, #147)
- **Use hard reload for mid-break early reloads** — PR #144's universal soft reload reused the cached access token, meaning all N reloads landed in the same ad-decision session. Split by reload kind: `'early'` → hard reload (fresh session, new ad bucket), post-ad → soft reload (smooth transition). Restores SSAI-escape capability that the soft-reload switch accidentally removed (vaft) (#146)

## v60.0.0 (2026-04-17)

### New Features
- **Soft reload for post-ad player restart** — replace hard reload (`isNewMediaPlayerInstance: true, refreshAccessToken: true`) with soft reload (both `false`). Keeps the player instance and cached access token alive; just nudges the player to refetch the m3u8. Reduces post-ad transition from ~1-3s black screen to ~0.5-1s with no visible teardown. Ported from TTV-AB's v6.3.9 / v6.4.3 pattern (vaft) (#144)
- **Early reload on prolonged freeze + reload cooldown** — port vaft's freeze mitigation to video-swap-new. When all segments stripped for N polls (default 5, or 1 when recovery cache is thin), trigger an early reload. 30s reload cooldown with auto-escalation to 90s after 3+ reloads in 5 minutes. Configurable via `twitchAdSolutions_earlyReloadPollThreshold` / `twitchAdSolutions_reloadCooldownSeconds` localStorage (video-swap-new) (#133)

### Bug Fixes
- **Remove promo/Turbo overlay hide** — last remaining use of `.player-overlay-background`. That class is Twitch's generic modal scrim used for content gates, mature warnings, subscription gates, and error dialogs — not just ad promos. The href pre-filter narrowed the trigger, but not safely enough. User reports of "black screen + controls disappear + stream freeze" pointed to overlay-hide false positives. SDA wrapper hide (exact `[data-test-selector]`) retained (vaft) (#143)
- **Remove ad-break-card text-match hide** — scanned `span/p/h1/h2/h3` for "taking an ad break"/"stick around" phrases, then walked up via fuzzy `[class*="overlay"]` + `parentElement` fallback. Could hide player controls if Twitch rendered those phrases inside the controls container. TTV-AB doesn't match this text at all; no upstream precedent to mirror safely (vaft) (#141)
- **Remove `autoplay` from video-swap-new backup player types** — same issue vaft fixed in PR #110: autoplay variants get stuck in loading circles when transitioning back. Replaced with `embed, popout, mobile_web` (video-swap-new) (#132)
- **Guard null `lowResInf` in HEVC→AVC codec substitution** — optional-chain regex match could return `undefined`, and the next line called `.substring()` without a guard, throwing `TypeError` and aborting the substitution loop. Skip the iteration instead (video-swap-new) (#135)
- **Clear `RequestedAds` Set on end-of-break** — without clearing, the Set accumulated every ad URL seen across a session. On long streams with many breaks, grew unboundedly. vaft already cleared it; video-swap-new was missing the cleanup (video-swap-new) (#137)
- **Fix unhandled promise rejection in ad .ts prefetch** — `fetch().then(r => { r.blob() })` discarded the inner promise; `blob()` rejections surfaced as unhandled. Also video-swap-new was missing `.catch()` entirely. Return `response.blob()` so both rejections funnel to the outer catch (vaft + video-swap-new) (#136)
- **Reset `HasLoggedAdAttributes` on end-of-break** — flag was set `true` on first detection but never reset. Only the first ad break of a session logged the attribute list. If Twitch adds a new tracking attribute mid-session, it went unnoticed. Now logs once per break (vaft + video-swap-new) (#138)
- **Silence benign cancel errors in video-swap-new fetch hook** — backup stream switches cancel in-flight fetches. Chrome surfaces `AbortError`, Firefox's IVS wrapper surfaces `Error('Request cancelled')`. Both are lifecycle noise, not errors. Filter covers `err.name === 'AbortError'` and message matching `/cancel|abort/i` (video-swap-new) (#140, #142)

## v59.1.0 (2026-04-17)

### Bug Fixes
- **Fire early reload immediately when recovery cache is thin** — when fewer than 3 recovery segments are cached (common on prerolls), lower the early reload threshold from 5 polls (~10s) to 1 poll (~2s). With only 1 recovery segment the player loops decode errors; reloading immediately saves ~8s of freeze time. Applied to both sticky CSAI and normal backup-search paths (vaft) (#130)
- **Restart drift correction on re-entry** — `startDriftCorrection` now clears stale interval/timeout when called while already running instead of silently returning. Fixes cases where a second drift trigger (e.g. position jump during post-reload drift) was ignored, leaving the player at 1.1x with a partially elapsed safety timeout (vaft) (#131)
- **Guard pause intent reset** — only reset `weJustPaused` tracking when the player wasn't already paused. Prevents the play() retry from firing against user intent when the user pauses during a stall recovery window (vaft) (#131)

## v59.0.0 (2026-04-16)

### New Features
- **Hide Twitch ad break / Turbo promo overlay** — detect and collapse ad break cards ("taking an ad break / stick around"), Turbo promo overlays, and stream display ads (SDA) during ad blocking. One-shot logging per overlay type to prevent console spam. Enabled via `localStorage.twitchAdSolutions_hideAdOverlay = 'true'` (vaft) (#68)
- **Latency-aware post-ad reload** — the health check that skips unnecessary reloads now measures `seekable.end - currentTime`. If the player is >7s behind live edge after an ad strip, proceed with reload to reset latency instead of leaving the viewer desynchronized. Guards against garbage `seekable` values (2^30 sentinel, NaN, Infinity) by treating unknown latency as "proceed with reload" (vaft) (#128, fixes #127)
- **Cache clean native m3u8 for all-stripped recovery** — snapshot the last clean playlist during non-ad polls (mirrors TTV-AB `LastCleanNativeM3U8`). When all segments are stripped, prefer the full-playlist snapshot over the thin per-segment recovery cache for richer recovery content (vaft + video-swap-new) (#125)
- **Sticky CSAI fast path** — once a break enters the CSAI fast path (all segments live), stay on it for the entire break. Adds early-reload trigger from within the sticky path when recovery cache is thin. Includes stale backup commit guard to prevent a cache-stale backup from being committed after a channel switch (vaft) (#124)

### Performance
- **Hoist stripAdSegments regexes** — move per-line regex compilation out of the hot loop. Regexes are now compiled once per `stripAdSegments` call instead of once per line (vaft + video-swap-new) (#122)
- **Throttle AdSegmentCache prune** — limit cache pruning to once per 60s instead of every `processM3U8` call. Add diagnostic log for cache size at prune time (vaft + video-swap-new) (#121)

### Bug Fixes
- **Accept v2 API variant URLs without `.m3u8` extension** — Twitch's v2 API returns raw CDN variant URLs that don't contain `.m3u8`, causing stream info sync and resolution lookup to skip them. Accept absolute URLs (containing `://`) alongside `.m3u8` URLs in all variant URL detection paths (vaft + video-swap-new) (#118)
- **Strip LL-HLS prefetch hints on first poll of ad break** — prefetch hints (`#EXT-X-TWITCH-PREFETCH`, `#EXT-X-PRELOAD-HINT`) were only stripped after the first ad-tagged poll. Now strip on the first poll where `hasAdTags` is true, preventing the player from pre-fetching ad content before the extension can block it (vaft + video-swap-new) (#119)
- **Drop bare `'stitched'` from ad signifier list** — bare `'stitched'` matched non-ad content (e.g. CDN hostnames containing "stitched"). Narrowed to `'stitched-ad'` only (vaft + video-swap-new) (#120)
- **Debounce "Player not found" warnings** — suppress `getPlayerAndState` warnings for the first 10s after page load to avoid false-positive console noise during normal player initialization (vaft) (#126)

### Refactoring
- **StreamInfo factory** — extract the inline StreamInfo object literal into a `createStreamInfo` factory function. All 41 fields (vaft) / 25 fields (video-swap-new) are now declared up-front with appropriate zero values, including 13 fields that were previously lazily assigned (vaft + video-swap-new) (#123)

## v58.0.2 (2026-04-13)

### Bug Fixes
- **Revert PR #89 — always cycle backup player types** — PR #89 committed the first ad-laden backup immediately on the assumption that Twitch serves ads across all player types simultaneously. In practice Twitch stages ads across types, and the premature commit fed an ad-laden m3u8 into the strip+recovery path, starving the buffer and causing 2+ minute freezes (regression identified via user bisect of `afd498c`). Restored cycling as the default; ad-laden backups are only committed as a last resort after `playerTypeIndex >= playerTypesToTry.length - 1`, i.e. the full player-type list has been walked (vaft) (#116, fixes #112)

## v58.0.1 (2026-04-11)

### Bug Fixes
- **Skip injection in nested frames** — Twitch's main channel page has 5+ hidden cross-origin iframes (auth, analytics, ad SDK, etc.) that uBO/Tampermonkey were injecting the script into, causing 4+ racing instances per page that fought for player control. Use `window.frameElement` (the canonical "am I in a nested iframe" check) to skip injection in nested frames, with an allow-list for the three documented Twitch embed contexts (`player.twitch.tv`, `embed.twitch.tv`, `/embed/...`) so third-party Twitch embeds still work (vaft + video-swap-new) (#109, #113)
- **Tampermonkey compatibility** — initial nested-frame check used `window !== window.top` which returned `true` even on the top frame in Tampermonkey (window proxy quirk), causing vaft to never load on Tampermonkey installs. Fixed by switching to `window.frameElement === null` (vaft + video-swap-new) (#113, fixes #112)
- **PR #96 misfiring on initial player init** — the loading-circle health check was firing repeatedly on fresh page load because `readyState=0` is normal during player initialization (not a real stall). Track a `hasHadData` flag that flips true once the player has had data at least once; PR #96 only fires after that. Eliminates the cascade of 4+ reloads observed during fresh-load prerolls (vaft) (#111)
- **Skip `'autoplay'` from `BackupPlayerTypes`** — when the cycle committed `autoplay` as a clean backup (after all other types were ad-laden), the player got stuck in an endless loading circle because autoplay's variant ladder is incompatible with main stream variants. Removed from the cycle list; falls through to the bounded ~10s freeze + early reload path instead (vaft) (#107)
- **All-backups-ad-laden log placement** — the diagnostic log was in a code block that required `fallbackM3u8` to be null, which never happened in practice. Moved to the actual last-resort commit site so it actually fires when all backup player types are ad-laden (vaft) (#108)
- **Tighten cycle-rescue end-of-break reload skip** — PR #98 was incorrectly skipping end-of-break reloads on natural recovery (same player type became clean) cases, leaving the player with low buffer and no recovery. Restricted the skip to only fire on real cycle switches (different player type) (vaft) (#101)
- **Strip ad-laden `#EXT-X-PART:` lines** — LL-HLS parts that contained known ad URLs were leaking through. Now stripped alongside `#EXTINF` segments (vaft + video-swap-new) (#105)
- **Strip `#EXT-X-PRELOAD-HINT`** during ad blocking — forward-compatibility for when Twitch transitions from `#EXT-X-TWITCH-PREFETCH` to the standard LL-HLS tag (vaft + video-swap-new) (#104)
- **video-swap-new ports** — CSAI fast path and `HasConfirmedAdAttrs` false-positive guard ported from vaft (#103)

### Diagnostic Logging
- Log when frame check skips injection: `[AD DEBUG] vaft skipped — nested frame on <host><path>` — helps diagnose "no vaft logs" reports (vaft + video-swap-new)

## v58.0.0 (2026-04-09)

### New Features
- **CSAI fast path** — when all m3u8 segments are live, skip backup stream search entirely. Eliminates the 20-40s rebuffer gap on pure-CSAI ad breaks (vaft + video-swap-new) (#90, #103)
- **Early reload on prolonged SSAI freeze + multi-ad pod support** — after ~10s of strip+recovery loop, trigger a player reload to break the freeze. Bounded to one reload per ad in the pod. Configurable via `localStorage.twitchAdSolutions_earlyReloadPollThreshold` (default 5, set 0 to disable) (vaft) (#94)
- **Loading-circle health check during ad break** — fires reload after ~3s of confirmed `readyState < 3 + paused/no-network` during ad strip. Catches visible player stalls faster than the poll-based early reload (vaft) (#96)
- **Cycle backup player types during freeze** — when first backup is ad-laden and we're already in a recovery freeze, iterate through other player types looking for clean. Avoids unnecessary reloads when an alternate backup is healthy (vaft) (#95)
- **Skip end-of-break reload on real cycle switch** — when cycle rescue actually switched to a different clean player type, skip the redundant end-of-break reload (vaft) (#98, #101)

### Bug Fixes
- **Cross-channel cooldown leak** — first end-of-break reload on a fresh channel session was being incorrectly blocked by cooldown left over from a previous channel's reload (or session-creation timestamp). Two fixes: clear `HasTriggeredPlayerReload` on new session, and don't unconditionally set `LastPlayerReload` on session creation (vaft) (#97, #102)
- **TotalAllStrippedPolls counter never incrementing** — counter was checking `IsStrippingAdSegments && !textStr.includes(',live')` after `stripAdSegments` had already injected recovery segments. Moved the increment into `stripAdSegments` (vaft)
- **CSAI-only breaks falsely flagged as false positives** — the "consecutive ad breaks with 0 segments stripped" warning was firing on real ads that we successfully avoided via clean backup. Added `HasConfirmedAdAttrs` guard checking for `X-TV-TWITCH-AD-AD-SESSION-ID` / `X-TV-TWITCH-AD-RADS-TOKEN` markers (vaft + video-swap-new) (#103)
- **Take first ad-laden backup as fast-exit** — when first backup also has ads, commit immediately instead of cycling all player types in the common case. Cycle behavior preserved for the freeze case via #95 (vaft) (#89)
- **Skip buffer monitor when player has no data loaded** — prevents buffer monitor from misfiring on partially-initialized players (vaft) (#92)

### Low-Latency HLS Hardening
- **Strip `#EXT-X-PRELOAD-HINT`** during ad blocking alongside the existing `#EXT-X-TWITCH-PREFETCH` removal — forward-compatibility for when Twitch transitions to the standard LL-HLS tag (vaft + video-swap-new) (#104)
- **Strip ad-laden `#EXT-X-PART:` lines** — LL-HLS parts that contain known ad URLs are now stripped alongside `#EXTINF` segments. Prevents ads from leaking via the low-latency parts path (vaft + video-swap-new) (#105)

### Debug Logging
- Pod length and expected duration on ad detection: `pod: N ad(s) (~Xs expected)` (vaft)
- Ad break wall-clock duration: `Finished blocking ads — stripped N segments, duration: Xs` (vaft)
- Wall-clock freeze duration in ad break stats — replaces misleading poll-count estimate (vaft)
- Distinguishes "cycle switched to different clean type" from "same type became clean — natural recovery" (vaft) (#99)
- Per-trigger early-reload count: `[1/2]` for pod-aware budget (vaft)
- New CSAI ad request detection log via XHR/fetch hook (vaft)

### Performance / Hygiene
- Player health guard before reload — skip reload when player is already playing fine (vaft)
- PiP-aware reload downgrade — use pause/play instead of setSrc when PiP active (vaft)

### Configurable via localStorage (new in this release)
- `twitchAdSolutions_earlyReloadPollThreshold` — number, default `5` (each poll ~2s, so 5 = ~10s before early reload fires); set `0` to disable

## v57.0.0 (2026-04-09)

### Player Stability
- Skip buffer monitor and position jump drift during ad breaks — prevents unnecessary pause/play and 1.1x speedup when backup stream buffer is thin (vaft)
- Add backup switch grace period to position jump drift detection — 10s window after ad-end suppresses false jumps from stream switch buffer gaps (vaft)
- Reset position tracking on ad-end — fixes race condition where position jump fires before the grace period message arrives from the worker (vaft)
- Fast-exit backup search on known CSAI-only channels — after 3+ consecutive zero-strip ad breaks, takes first backup immediately instead of cycling all player types (~50ms vs ~2min stall) (vaft)

### Debug Logging
- Log access token failure response body (first 200 chars) and integrity header status on 403 (all scripts)
- Log Usher (m3u8 encodings) HTTP failures (all scripts)

## v56.0.0 (2026-04-09)

### Bug Fixes
- Revert hasAdTags to Array.some() — the regex used shortened alternations that matched more broadly than the signifier array, causing false ad detections and empty signifier logs on subscribed channels (#82). Removes AdSignifierRegex entirely.

### Player Stability
- Downgrade reload to pause/play when in Picture-in-Picture mode — setSrc creates a new player instance which exits PiP. Now detects `document.pictureInPictureElement` and uses pause/play instead so PiP stays open throughout ad breaks (all scripts)

### Debug Logging
- Log video element state (readyState, networkState, buffered, currentTime, paused) before buffer monitor fix attempts — helps diagnose iOS video issues and over-aggressive interventions (vaft)

## v55.0.0 (2026-04-08)

### Performance
- Use regex for hasAdTags instead of Array.some() — 6.7x faster on clean playlists (vaft)

### Player Stability
- Set actual playing quality before reload to avoid ABR ramp from low resolution — Twitch starts at the right quality instead of ramping from 360p (all scripts)
- Fall back to unmodified worker if synchronous XHR fetch fails — prevents page reload loop on iOS Safari and other restricted environments (#78) (all scripts)
- Add getCleanWorker null guard — prevents TypeError from class extends null when Worker prototype chain is unexpected (video-swap-new, strip, vaft testing)

### Anti-Fingerprinting
- Mask hooked functions (fetch, revokeObjectURL, XHR.open, localStorage) as native via toString() override — prevents Twitch from detecting the script via function inspection (all scripts)

### Debug Logging
- Warn on 3+ consecutive zero-strip ad breaks — early detection of false positive ad signifiers (vaft, video-swap-new)
- Dedupe CSAI ad request logs to once per type per page load — reduces console spam from 40+ to 2 lines (all scripts)

## v54.0.0 (2026-04-08)

### Performance
- Declare all object properties upfront in playerBufferState and streamInfo for V8 hidden class stability (vaft)

### Hardening (video-swap-new)
- Port 14 features from vaft: parseAttributes null check, Object.create(null) dictionaries, 15s GQL timeout, stream info TTL cleanup, WASM worker JS cache, React fallback discovery, revokeObjectURL hook, version logging, worker rejection/intercept logging, GQL headers log, GQL response validation, fetch hook log, split(/\r?\n/) line parsing

## v53.0.0 (2026-04-08)

### Bug Fixes
- Remove bare `maf-ad` from ad signifiers — over-matched Twitch MAF metadata in non-ad playlists, causing false ad detections every 2-3 minutes (#69). The specific `EXT-X-DATERANGE:CLASS="twitch-maf-ad"` remains for actual MAF ad breaks. Affects vaft and video-swap-new.
- Extend backup switch grace period to cover ad-end transition — buffer monitor no longer triggers pause/play on the momentary micro-stall when switching back from backup to main stream
- Raise position jump drift threshold from 1.5s to 5s — small 2-3s jumps are Twitch's own playback-monitor repositioning, not genuine behind-live-edge scenarios

### Performance
- Replace `.sort()[0]` with O(n) linear scan for HEVC resolution matching — avoids mutating source array

### Debug Logging
- Log version on script load (`TwitchAdSolutions vaft v40 loading`)
- Improve conflict detection message with `[AD DEBUG]` prefix and actionable guidance

## v52.0.0 (2026-04-08)

### CSAI Handling
- Remove pause/play for CSAI-only ad breaks — stream was never interrupted, the unnecessary pause/play caused Twitch's player to seek back ~10s, repeat video, and trigger "video buffering" warnings
- Skip grace period for CSAI-only ad breaks — require only 1 clean playlist instead of 2 (no m3u8 metadata flicker risk when 0 segments were stripped), clears ad state ~2s faster
- Skip position jump drift correction during ad breaks — backup stream switching causes buffer gaps that the browser jumps across, falsely triggering drift correction at 1.1x

### Player Stability
- Guard against drift correction restart while already correcting — prevents perpetual 1.1x playback when repeated position jumps keep resetting the 30s safety timeout
- Make revokeObjectURL hook idempotent — prevents stacking multiple wrappers if hookWindowWorker is called more than once

## v51.0.0 (2026-04-07)

### Hardening
- Harden parseAttributes: null/empty guard + strip HLS tag prefix before parsing (fixes first key incorrectly prefixed with tag name)
- Prevent Twitch from revoking injected worker blob URL (hook URL.revokeObjectURL)
- Walk Worker prototype chain to remove conflicting overrides and re-insert compatible ones (e.g. TwitchNoSub)
- Add 15s timeout on GQL fetch requests from worker (prevents hung backup stream lookups)
- Cache WASM worker JS to avoid redundant synchronous fetches on worker re-creation

### Player Stability
- Fresh player lookup every buffer monitor tick (eliminates stale ref class entirely — no manual invalidation needed)
- React fallback discovery: structural match on getHTMLVideoElement/getBufferDuration/core.state when Twitch renames setPlayerActive/mediaPlayerInstance
- Player state fallback: TTV-AB's videoPlayerInstance.playerMode approach as third discovery path
- Seek past buffer gaps at ad transitions instead of stalling + drift correction to recover
- Trigger drift correction on position jumps >1.5s (native gap recovery by browser)
- Extract startDriftCorrection as shared function (used by post-reload, buffer gap seek, and position jump)

### Backup Stream
- Auto-pin source-quality backup types (embed/site/popout) without requiring PinBackupPlayerType flag
- Default PinBackupPlayerType to true

### Performance
- Use Object.create(null) for StreamInfos, StreamInfosByUrl, streamInfo.Urls dictionaries (avoids prototype chain lookups)
- Prune stale stream infos older than 30 minutes (prevents unbounded memory growth on long sessions)

### Ad Recovery
- Respect reload cooldown when segments were stripped (was force-reloading regardless of cooldown)

## v50.0.0 (2026-04-06)

### CSAI Cascade Fix
- Skip reload for CSAI-only ad breaks where 0 segments were stripped — eliminates the endless reload cascade on ad-heavy channels (no reload = no fresh token = Twitch can't insert another ad)

### Ad Recovery
- Add ad-end grace period: require 2+ consecutive clean playlists before declaring ads done (prevents premature ad-end detection from m3u8 metadata flicker)
- Auto-escalate reload cooldown: if 3+ reloads in 5 minutes, triple the cooldown (30s → 90s) to reduce pressure on heavy-ad channels
- Add 10s backup switch grace period (buffer monitor waits for backup stream to stabilize before attempting fixes)
- Only track actual reloads toward auto-escalation threshold (skipped reloads don't inflate count)

## v49.0.0 (2026-04-06)

### Bug Fixes
- Invalidate cached player reference on reload — root cause fix for black screen after ad-end reloads (stale ref read 242s buffer at position 0, causing false stall detection on wrong player instance)
- Fix stale 30s drift correction timeout not cleared when new correction starts (premature playbackRate reset on back-to-back reloads)

### Player Stability
- Add user pause intent tracking via video element events (distinguishes user-initiated pause from script/system pause, won't auto-resume user pauses)
- Smooth drift correction via gradual 1.1× playback rate instead of jarring instant seek
- Prevent duplicate monitorPlayerBuffering scheduling on tab return (pendingTick guard)

### Performance
- Cache isLiveSegment result per line in stripAdSegments hot loop (avoids repeated string scan)
- Initialize all streamInfo properties upfront (stabilizes V8 hidden class)

### Configuration
- Add twitchAdSolutions_driftCorrectionRate localStorage option (default 1.1, 0 to disable)

### Debug Logging
- Remove 'React root node not found' log (timing artifact on page load, not actionable)
- Add log when user pause intent is respected

## v48.0.0 (2026-04-06)

### Player Stability
- Add one-reload-per-recovery cap to buffer monitor (prevents infinite reload loops during persistent stalls)
- Add 15s reload grace period after player reload (buffer monitor waits for Twitch's player to finish initializing before attempting fixes)
- Add visibility-aware poll backoff (3× slower polling when tab is hidden, PiP-aware, immediate tick on tab return)
- Reset buffer monitor state on channel change (fixAttempts, recoveryReloadUsed)

### Ad Recovery
- Force reload after ad break when real segments were stripped, even within cooldown window (ensures clean player state)
- FailedBackupPlayerTypes now expire after 15s allowing retry on transient failures (was permanent per ad break)

### Configuration
- Add twitchAdSolutions_disableReloadCap localStorage option (revert to unlimited reloads)
- Document twitchAdSolutions_pinBackupPlayerType quality caveat in README

## v47.0.0 (2026-04-05)

### Player Stability
- Retry play() within 10s window after stuck pause/play cycle in buffer monitor (auto-recovers from player stuck paused after ad-state interference)
- Add reload cooldown to break CSAI cascades (skip reload if last reload was <30s ago and no backup stream was used)

### Configuration
- Add twitchAdSolutions_reloadCooldownSeconds localStorage option (default 30, 0 to disable)

### Debug Logging
- Dedupe 'Backup stream (X) also has ads' log to once per player type per ad break
- Dedupe 'React root node / player not found' logs to once per page load (silences m.twitch.tv console spam)

## v46.0.0 (2026-04-05)

### Ad Detection
- Add maf-ad ID signifier
- Add twitch-stream-source, twitch-trigger, twitch-maf-ad, twitch-ad-quartile DATERANGE class signifiers (adopted from uBO playlist replace rule)
- Generalize X-TV-TWITCH-AD-*-URL rewrite regex to catch all ad beacon attributes (quartile, impression, etc.)

### Bug Fixes
- Fix recovery segment injection to rewrite EXT-X-MEDIA-SEQUENCE header (prevents player from replaying seen content or rejecting stale segments)

### Debug Logging
- Detect and log CSAI (client-side ad insertion) requests via fetch, XHR
- Log ad tracking attribute names seen per stream (helps identify new beacon types)

## v45.0.0 (2026-04-03)

### Player Stability
- Add live drift correction after player reload (seeks to live edge if >2s behind)
- Add buffer fix escalation (3 consecutive failures → full player reload)
- Add readyState guard to prevent seeking during active rebuffers
- Detect 7TV extension and log compatibility warning

### Other
- Add known extension conflicts section to README
- Add GitHub issue template for bug reports
- Add unit tests (73 tests) with CI integration

## v44.0.0 (2026-04-03)

### Ad Detection
- Add SCTE35-OUT signifier for alternative SCTE-35 marker detection
- Add ad segment URL pattern detection (/adsquared/, /_404/, /processing)
- Log matched ad signifiers when ads are detected
- Log SCTE-35 CUE-OUT/CUE-IN ad boundary transitions
- Detect and log unknown ad-related HLS tags

### Backup Stream
- Track failed backup player types and skip them during ad breaks
- Pin successful backup player type across ad breaks (opt-in via localStorage)
- Add mobile_web to backup player types
- Log backup stream search time in ms
- Show backup player type in ad blocking banner

### Ad Recovery
- Add segment recovery cache to prevent black screen when all segments are stripped

### Bug Fixes
- Rename .adblock-overlay to .tas-adblock-overlay to fix Twitch CSS conflict (#19)
- Remove unused legacy singular ad signifier variables
- Remove unused isChrome variable from vaft visibility handler

### Configuration
- Add pinBackupPlayerType localStorage option
- Add hideAdOverlay localStorage option to hide "Blocking ads" banner

### Compatibility
- Auto-resume video on tab return regardless of muted state

## v42.0.0 (2026-03-24)

### Ad Detection
- Add SCTE-35 ad signifier detection and CUE-OUT/CUE-IN tracking
- Add multiple ad signifiers (stitched-ad, X-TV-TWITCH-AD, EXT-X-CUE-OUT, EXT-X-DATERANGE)

### Bug Fixes
- Fix Map.forEach parameter order in AdSegmentCache cleanup
- Fix null crash in getServerTimeFromM3u8
- Fix ad tracking URL replacement being silently discarded
- Add null guard for hidden getter in visibilityChange handler
- Add null-safety to regex match results with optional chaining

### Performance
- Cache blank MP4 blob instead of re-fetching data URI on every ad segment
- Cache #root and .video-player DOM element lookups
- Cache Date.now() outside forEach in stripAdSegments
- Replace new URL() with string parsing in monitorPlayerBuffering
- Use split(/\r?\n/) instead of replaceAll + split for line parsing

### Debug Logging
- Add [AD DEBUG] console logging for ad blocking diagnostics
- Add debug logging for detecting Twitch code changes (GQL, React, worker)
- Log stripped ad segment count when ad blocking finishes
- Log conflict string when isValidWorker rejects a worker

### Compatibility
- Wrap document.hasFocus override in try/catch for WebKit compatibility
- Remove Chrome-only restriction on tab focus auto-play resume
- Remove deprecated visibility API prefixes

### Testing
- Add vaft testing scripts with player error auto-recovery (#2000/#3000/#4000)

### Other
- Add ReloadPlayerAfterAd and ForceAccessTokenPlayerType config options with localStorage toggles
- Update userscript URLs and author fields to ryanbr repo
- Clear old worker references when creating new Twitch worker
- Clear RequestedAds set when ads finish
