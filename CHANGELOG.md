## Unreleased

### Added
- **vaft 68.5.80 — opt-in: no player reload at the end of an ad break (`twitchAdSolutions_earlyReleaseSkipReload`).** Ported from the testing script (715.0.36), off by default, and it needs `twitchAdSolutions_earlyAdRelease` set to `true` as well. With early release, the player is already playing live video when the break ends, so the end-of-break hard reload only adds a loading circle. With `localStorage.setItem('twitchAdSolutions_earlyReleaseSkipReload', 'true')` that reload is skipped; 4s later vaft checks that the video is playing and reloads after all if not (a pause you made is left alone). In 6 field breaks on the testing script (a 15s ad, a 30s ad and three 2-ad pods, ending on three different fallback streams) the player played on every time and came back from the 360p fallback to full quality without the reload. Still untested: other channels, Firefox, FFZ and the uBlock version. Any value other than the exact string `true` is reported and ignored.

### Fixed
- **vaft 68.5.80 — early release no longer lets the playlist's numbering go backwards after the break.** Early release dropped the finished ad from the playlist only during the break, but Twitch keeps the ad in the playlist for ~15 more polls after it, so the first playlist after the break went back to lower segment numbers under a player that had already passed them. A reload at the end of the break hid this, so it only affected `twitchAdSolutions_earlyAdRelease` users with `twitchAdSolutions_reloadPlayerAfterAd` set to `false`. The release now carries on until Twitch drops the ad itself. Tested by replaying every captured break across its end through the shipped code in all four vaft files; mutation-checked.

### Added
- **vaft-testing 715.0.36 — two follow-ups to early release, both opt-in.** With early release on (68.5.79), a 15s ad's break now ends about 2 polls after Twitch's live marker, and the end-of-break player reload lands right after the release and overwrites it (field log 2026-12-04: `not measured`). Nothing can shorten the ad itself: the live video for those seconds was never published, so there is nothing to skip to. Two smaller savings remain, now testable:
  - `localStorage.setItem('twitchAdSolutions_earlyReleaseMinLive', '1')` releases the held ad block once 1 live segment follows it instead of 2, ending the break ~2s sooner. The player then starts on a single 2s segment; whether it plays straight through is what this tests.
  - `localStorage.setItem('twitchAdSolutions_earlyReleaseSkipReload', 'true')` skips the end-of-break reload after a break whose main playlist was released. 4s later vaft checks that the video is playing (playhead moved, not paused, enough data) and reloads after all if not; the log line includes the video height, since on the 360p fallback the reload was also what restored full quality.

  Skipping the reload needed one more change: Twitch keeps the finished ad block in the main playlist for ~15 polls after the break ends, and vaft released it only during the break, so the first playlist after it went back to a lower segment number (15853 to 15845 in the field capture) under a player that had already passed it. The end-of-break reload had always hidden this. The release now carries on after the break until Twitch drops the block itself.

  Both need `twitchAdSolutions_earlyAdRelease` set to `true`. Tested on the shipped code: the release numbering at 1 segment on every captured break, the setting parsers, the no-strip branch with and without the skip, and the main-thread check for playing, stalled, user-paused and already-reloaded players; mutation-checked.

### Added
- **vaft 68.5.79 — opt-in early release of the held ad block (`twitchAdSolutions_earlyAdRelease`).** Ported from the testing script (715.0.34), off by default. After an ad, Twitch marks the stream live again but keeps the finished ad at the front of the playlist for another ~30s, and while every backup has ads that is a loading circle. With `localStorage.setItem('twitchAdSolutions_earlyAdRelease', 'true')`, once Twitch's live marker is in and 2 live segments follow, vaft drops the held block itself and numbers the rest exactly as Twitch later does. In the first field breaks the player jumped straight to live content (+22.9s and +18.2s in 3s, still playing), several seconds before the break would otherwise end. It cannot shorten the ad itself. It logs `Early release (EarlyAdRelease)` once per break and, 3s later, whether the playhead advanced (or `not measured` if a reload landed in between). Any value other than the exact string `true` is reported and ignored. Tested on the shipped code in all four vaft files against every captured break (no renumbered segment, `MEDIA-SEQUENCE` never going back, no ad segment left) plus the wiring and the setting; mutation-checked.

### Fixed
- **vaft 68.5.78 — no player reload mid-ad when every backup has ads.** Since 68.5.74, when every backup stream type has ads vaft holds one backup and skips its early reload, because a reload is a new viewer session that Twitch can give its own ad. But a second reload path, the loading-circle check on the page side, did not know about the hold: in a field log (2026-12-04, 15.2s ad) vaft logged `Early reload skipped ... holding the backup instead` and then hard-reloaded 3s later anyway. A loading circle is expected while every stream has ads (the blanked ad has no picture), so that reload could not help. The worker now tells the page when it is holding, and the loading-circle reload skips while it is, logged once per break. The end-of-break reload is unchanged. Tested by running the shipped check in all four vaft files with the hold on (no reload, one log line) and off (reload as before); mutation-checked.
- **vaft-testing 715.0.35 — the in-ad freeze reload honours the same hold, and the early-release outcome line no longer misreads a reload.** The testing-only freeze reload is skipped the same way. The `Early release outcome` line, printed 3s after an early release, now says `not measured` when a player reload lands in those 3 seconds; in the field log two breaks printed `-383.5s` and `-13.0s`, which measured the end-of-break reload, not the release. The break where it was measured cleanly showed the player jumping +22.9s straight to live content.

### Fixed
- **vaft 68.5.77 — no false "probing autoplay first" line when a hold on autoplay runs out.** A field log (68.5.76, page opened during a 2-ad midroll, every backup type with ads) printed `Fast-autoplay first-try ... probing autoplay first` each time the 20s hold on the autoplay backup ran out. That search tries the held backup last, so autoplay was actually tried last and the line was false. The fast-autoplay step now skips that one search. Log only: the order tried is the same as before. Tested on the shipped blocks in all four vaft files (no line when autoplay was held, still the line when another type was); mutation-checked.

### Added
- **A fourth whole-pod capture as a test fixture (`midroll-pageopen2-2026-12-03.json`).** The user's own capture of a page opened during a midroll, on a playlist session starting from its first poll: two 30s ads, both stitched, and no live segment for 31 polls. It confirms in the field that Twitch's player handles the 68.5.76 live-marker break end: the break ended 10.0s after the live marker, and after the reload the player started at the live content, 13.9s behind live, where vaft's existing seek to live took over. Two test measurements were too strict for it and are corrected: an ad's start can read 1ms before the previous ad's computed end (timestamps are cut to the millisecond), and stitched ad time is now counted per segment time rather than per URL, since this capture's first poll carries different URLs for the same three segments.

### Changed
- **vaft 68.5.76 — a break now ends on Twitch's live marker by default (`twitchAdSolutions_liveMarkerBreakEnd`).** After an ad, Twitch marks the stream live again at the exact moment the ad ends, but leaves the ad's markers in the playlist for another 20-30s, and vaft treated the break as running until they left. In two field breaks where every backup had ads, that meant a loading circle for 38s and 32s after the ad had already ended, with live content waiting on the main stream. vaft now ends the break once the live marker is there and at least 4 live segments follow the old ad block: replaying both breaks' captures, ~26s and ~22s sooner. The leftover ad segments are still blanked, and the leftovers cannot start a second break. It was opt-in since 68.5.59; the remaining unknown is how Twitch's player starts on a playlist that still holds the blanked ad block. To turn it off: `localStorage.setItem('twitchAdSolutions_liveMarkerBreakEnd', 'false')`. The old `'true'` setting keeps working. Tested on the shipped setting parser (unset, the old `true`, `false`, an unexpected value) and, as before, by replaying every captured break with it on and off; mutation-checked.

### Fixed
- **vaft 68.5.75 — no misleading search-order lines while a backup is held.** While vaft 68.5.74 holds a backup, each poll fetches only that backup, but the search-order steps before it still ran and could log `Fast-autoplay first-try ... probing autoplay first` or `Contamination-aware reorder ...` about an order that was then thrown away. Those steps now skip held polls. Log only; what is fetched is unchanged. Tested on the shipped blocks in all four vaft files (no lines on a held poll, both lines on a full search) and on the hold being decided before them; mutation-checked.
- **strip 1.19 — the "Stripping ads" banner shows again after Twitch rebuilds the player.** strip looked the banner up once and kept that element for the life of the page. When Twitch rebuilt the player (changing channel, or a reload), the old element left the page and strip kept updating it, so the banner never appeared again until the page was reloaded. It is now looked up again whenever the kept one is no longer on the page, as vaft already does. Tested by running strip's shipped banner listener against a fake page whose player is rebuilt between two updates; the old code fails it.
- **vaft 68.5.74 — a break where every backup has ads no longer loops on searches and reloads (long loading circle).** A field log from opening a page during a 2-ad midroll: every backup type had ads, and vaft then searched again on every ad playlist, 22 times in an 86s break, each search fetching a new access token for every type and holding the playlist about 4s. The viewer saw a loading circle for 83 of the 86 seconds. A new token is a new viewer session that Twitch can give its own ad (the same capture shows a new session opening on a 30s preroll), so searching again never let any backup finish its ad, and both early player reloads, each another new session, came back with ads too. Now, once a full search finds every type with ads, vaft keeps the backup it took and fetches only that one for 20s, on its existing token, and takes it as clean as soon as its ad ends. After 20s it searches in full again, trying the held backup last, so if every type still has ads it keeps the same one rather than switching to a new session whose ad starts over. While every type has had ads, the early reload is skipped, logged once per break. Not a regression: both behaviours date from 2025-11 and 2026-04; opening a page mid-break exposed them. Tested by running each changed block of the shipped code in all four vaft files (hold applied and lifted, not self-renewing, ended by a clean full search, early reload gated and logged once, and the hold flag in scope everywhere it is read); mutation-checked.

### Changed
- **vaft 68.5.73 / video-swap-new 1.111 / strip 1.18 — the "Blocking ads" banner is no longer rewritten on every poll.** Each playlist poll set the banner's text, and assigning text replaces it in the page even when it is the same, so every poll (~2s) was a page change that woke any other extension watching the page, such as FFZ or BTTV (measured on a live page: one change record per write). The text is now written only when it differs. Visibility is unchanged: setting `display` to the value it already has does nothing. The CPU saving is under a microsecond; this is about not disturbing other extensions. Tested on the shipped banner function in the four vaft and three video-swap-new files (identical updates write once; a changed one still writes; the banner still hides) and on strip's write by source; mutation-checked.
- **vaft 68.5.72 / video-swap-new 1.110 / strip 1.17 — less work per playlist.** Each strip path ran a regex over every line of a playlist to blank ad tracking URLs, though only a line containing `X-TV-TWITCH-AD` can match it. It now checks for that text first. Measured old against new in one process on the captured playlists: a vaft ad poll drops from ~51µs to ~41µs, and video-swap-new, which strips every poll it serves, drops from ~19µs to ~12µs on a clean poll and ~34µs to ~25µs on an ad poll. strip runs the same per-line loop on every poll. Output is identical on all 311 captured playlists. The same change declares StreamInfo fields that were only created later (five in vaft, four in video-swap-new, fewer in the testing files), which keeps V8 from tracking a second object shape. Both effects are microseconds; no behaviour changes. A measurement on a live Twitch page also found the per-tick player lookup in vaft costs 0.11ms (6,676 React nodes), not the ~5-10ms assumed when it was introduced, so it is left as it is. Tested on the shipped strip path in all eight files, with a check that the text tested first stays the rewrite regex's own prefix; mutation-checked.

### Added
- **video-swap-new 1.109 — a switch to turn the backup search off, and an end-to-end test of it.** video-swap-new's backup search was broken from May until 1.105, so everything after the first request had not run in six months. A new test runs the whole search on the shipped code with only the network replaced: it finds a clean backup at the same resolution from a real Twitch master, skips an ad-laden one, merges the variant list, serves the next poll from the cache without searching again, and takes the last type as a last resort when every one has ads. It found nothing broken. As a safety valve, `localStorage.setItem('twitchAdSolutions_disableBackupSearch', 'true')` skips the search and its player reload, so ads are stripped only, as they were from May until 1.105. Any other value is reported in the console and ignored.
- **vaft 68.5.67 — a log line if Twitch ever renames its ad marker.** vaft recognises an ad by one marker in the playlist. If Twitch renamed it, ads would simply play and nothing would be logged. Every video segment also carries its own label (`live`, or the ad's name such as `Amazon|…`), so vaft now logs when ad-labelled segments appear on a playlist with no known ad marker, naming the labels and the playlist's tag classes so a report identifies the new marker. Log only: it never changes playback, because acting on labels alone would turn every poll into an ad break if Twitch ever changed how it labels live segments. Silent on normal output: none of 9,126 captured playlists without a marker would trigger it, and it costs one character search per playlist. Tested, including every captured break replayed through the shipped code; mutation-checked.
- **vaft 68.5.59 — opt-in: end a break on Twitch's live marker (`twitchAdSolutions_liveMarkerBreakEnd`).** After an SSAI ad, Twitch marks the playlist live at the exact millisecond the last ad ends, then holds the ad block in the window for about 15 more polls. vaft treated all of those as ad break, so a 6s ad kept a field session on the 360p backup for 43.9s, 34 of them after the ad was over. With `localStorage.setItem('twitchAdSolutions_liveMarkerBreakEnd', 'true')`, a marker-carrying poll counts as clean once the live marker follows the last ad **and** 4 live segments sit behind the held ad block, and the existing 3-clean-poll rule ends the break: 13 polls (~26s) sooner on the complete 30s capture, 9 (~18s) on fulltail. The same test stops the leftover markers opening a second break after it ends (ending on the marker alone would re-detect on the next poll), a new ad clears the marker and is detected as usual, and the held ad segments are cached so the fetch hook blanks any the player requests. Off by default: nothing offline shows how Twitch's player treats the leftover markers, so this waits for field logs. Tested by replaying the shipped decision block over three real captures through the start/end rule, flag on and off; mutation-checked.

### Fixed
- **vaft 68.5.71 — a backup that served ads is no longer remembered as the one to try first.** vaft remembers which backup stream type worked and tries it first at the next ad break. Right after a player reload, and in two other cases, vaft accepts the first backup it gets even if it also has ads, and it was remembering that one too, so the next break began by trying a stream type that had just shown ads. Only an ad-free backup is remembered now. Nothing else changes; in particular, when vaft drops to the 360p backup is untouched. Found via `xBandaku/TwitchAdSolutions` `9f6f399` and `1ecc961`.
- **strip 1.16 — removed a broken console command.** `window.allSegmentsAreAdSegments()` called a function strip does not have, so it threw an error if used. It and the setting behind it are removed; stripping is unchanged. Found via `xBandaku/TwitchAdSolutions` `8175aa3`.
- **vaft 68.5.70 — no more Error #2000 from replaying old stream segments.** When every segment in an ad playlist is an ad, vaft puts back the last few real stream segments it saw, so the player has something to play. vaft only refreshed that memory during ad breaks and never cleared it, so a later ad break could replay segments saved hours earlier. Twitch's segment addresses had expired by then, so each one failed and the player showed Error #2000. Saved segments are now only replayed if they are under 30 seconds old; otherwise they are dropped and vaft falls back to its other recovery, an early reload. video-swap-new 1.108 gets the same 30-second limit for consistency, but was not exposed to the hours-old case: it refreshes that memory on every playlist, so it is never older than a few seconds when a break starts. Found via `xBandaku/TwitchAdSolutions` `4ed37b8`. Tested on the shipped code in all seven files.
- **vaft 68.5.69 / video-swap-new 1.107 — ads no longer slip through after a long pause.** Every 5 minutes both scripts forget streams not seen for 30 minutes. A paused player stops fetching playlists, so pausing for over 30 minutes made the script forget the stream still on screen. When playback resumed on the same playlist addresses, the script no longer recognised them and passed ads straight through until something forced a fresh start. The stream watched most recently is now never forgotten; channels you have left still expire. Found via `xBandaku/TwitchAdSolutions` `5b3554f`. Tested on the shipped cleanup in all five files that have it, which all dropped a 40-minute pause before.
- **vaft 68.5.68 / video-swap-new 1.106 — a malformed token request can no longer break Twitch's own request.** Both scripts rewrite the player type in Twitch's `PlaybackAccessToken` requests, and read the request body as JSON to do it, with no error handling. A body that mentioned `PlaybackAccessToken` but was not valid JSON made our hook throw, so Twitch's request failed instead of going out. Twitch sends valid JSON today, so this guards against a future change or another extension altering the body. The request now goes out unchanged when it cannot be parsed, as strip already did. Found via `xBandaku/TwitchAdSolutions` `949850b` and `f53a643`. Tested on the shipped hook in all seven files, which all threw before.
- **video-swap-new 1.105 — backup streams work again (broken since 2026-05-14).** A cleanup in May (#210) removed a parameter from the function that requests a backup stream's access token, believing it unused, but the function still read it. Every backup token request then failed with `ReferenceError: playerType is not defined`, so video-swap-new never found a backup during an ad and fell back on stripping ad segments alone. The token request now runs again. The same fix moves the "every player type tried" check after the cached-backup shortcut: once backups work, a break whose clean backup was the last type tried would otherwise have gone back to the ad playlist for the rest of the break. **Users will see video-swap-new switch to backup streams during ads again**, as it was designed to. vaft was not affected. Found via `xBandaku/TwitchAdSolutions` `b8c5023`. New tests run the shipped token request and backup search in all three video-swap-new files; all of them fail on the previous version.
- **strip 1.15 — the picture-by-picture mini player no longer loads.** During an ad Twitch can open a small second player beside it. A scan on 2026-12-03 confirmed its stream carries its own ad pod, chosen separately from the main stream's. vaft and video-swap-new already block that player's access-token request; strip did not, and it never stripped that stream either, so a strip user could see an ad in the mini player while the main stream was clean (inferred from the code; not yet seen in a strip session). strip now empties the request too, as the other two do. Tested on the shipped fetch hook, with and without a forced player type; mutation-checked.
- **vaft 68.5.66 — a poll still holding ad segments no longer counts as clean.** Twitch can drop an ad's marker while a few of its segments are still in the playlist, so as a break ends they can remain with no marker beside them. vaft read those polls as clean: they counted toward the three that end a break, and on the default backup path the ad segments in them were not cached, so nothing turned them into blank video. vaft now also reads each segment's own label (`live`, or the ad's name such as `DCM|…`), caches ad-labelled segments on such a poll, and does not count it. On the one capture with this shape the break ends one poll (2s) later, on a playlist with no ad segments left. It never starts a break, leaves `liveMarkerBreakEnd` unchanged, and cannot hold a break open: the existing 12s limit still applies. Tested by replaying every captured break, with and without `liveMarkerBreakEnd`, through the shipped code; mutation-checked.
- **vaft 68.5.65 — the end-of-break tail is measured from the exact end once every pod ad is marked.** It was measured from the pod end, `START-DATE` of the first ad plus `POD-FILLED-DURATION`, and Twitch floors each ad to whole seconds there (36 for a 30.241s + 6.241s pod). So the tail read about half a second long, and `detected Xs before it` half a second short. With every ad of the pod marked, it now uses the later of that and the last marked ad's end. The 2-ad pod capture's break read `tail: 34.5s ... (detected 40.0s before it` and now reads `tail: 34.0s ... (detected 40.5s before it`, matching the `playlist marked live 34.0s before break end` beside it. On a fully stitched pod the two figures now agree, so a gap between them points to the rest of the pod running client-side. A partly marked pod keeps the pod end, and the pod end is never moved earlier. Log text only. Tested by running the shipped tail-note block in all four files on the 2-ad pod fixture's values, fully marked, partly marked, short marked end and no pod end; the old code fails the first, reproducing the field log's 34.5s; mutation-checked.
- **vaft 68.5.64 — `tasCaptureFixture()` keeps only the contiguous run around the break.** It assembled everything captured into one fixture, even across gaps. A capture taken on 2026-12-03 held 5 page-load polls, then nothing for 35 minutes, then the break, and reported `maxPollGapMs: 2089138`, so it had to be trimmed by hand before it could be committed. The builder now splits the polls wherever two are more than 10s apart (the same threshold as `tools/fixture-from-polls.js --break`) and keeps the last run that holds an ad-laden poll, or the last run for a CSAI-armed capture. `polls`, `pollsWithAds`, `maxPollGapMs` and `mediaPolls` describe only that run, and it logs `Capture held N separate runs of polls (gaps over 10s) — the fixture keeps ... and leaves out M` when it drops any. Debug tooling only; nothing runs during playback. Tested on the shipped helper (contiguous, the 35-minute case, break vs later clean run, two breaks, CSAI, the 10s boundary, missing timestamps) and on the shipped builder against a stub window; mutation-checked.
- **vaft 68.5.63 — browse-page ads are no longer reported as missed midrolls.** On the directory and following pages Twitch requests banner and browse-page video ads from `edge.ads.twitch.tv` (`afmt=DIRECTORY_BANNER`, `afmt=OUTSTREAM_BROWSE_PAGE_VIDEO`), and both carry `bp=midroll`. vaft classified by `bp=` alone, so every directory visit logged `type: midroll with NO break detected — vaft never saw this ad` (it opened every log in issue #270) and armed the playlist capture, which is how a capture of a break ended up with page-load polls from 35 minutes earlier. `csaiAdType()` now reads `afmt` and reports those as `CSAI page ad <format> ... outside the player, not a stream ad break`; they no longer arm the capture. Everything else keeps the `bp=` classification: no capture shows the `afmt` of a real player request, so the known page formats are excluded rather than a player format required. Tested on the shipped helper with URLs shaped like the logged ones and on the shipped counter (page ads neither arm nor claim a miss, stream midrolls still do, page lines dedupe first-then-every-10th); mutation-checked.
- **vaft 68.5.63 — the ad-detected line leads with the pod's filled length while ads are still unmarked.** Twitch marks a pod's ads one at a time, but the first already carries `POD-FILLED-DURATION`. A 2-ad pod (15.2s + 6.2s, filled 21s) was logged as `pod: 2 ad(s), 15.2s declared (1 marked in window)`, which reads as the whole pod. It now reads `pod: 2 ad(s), 21s filled (1 of 2 marked so far, 15.2s)`. With every ad marked, or no pod length, the line is unchanged. Log text only. Tested by running the shipped line-building block on the five cases.
- **video-swap-new 1.104 / strip 1.14 — the same FFZ scroll-volume fix as vaft 68.5.62.** Both carry vaft's localStorage hook, with the same stale cache, so FFZ's scroll-wheel volume (a property write that bypasses `setItem`) was reverted by their reloads too. The 68.5.62 change is ported unchanged: same-tab writes around `setItem` are adopted and logged once per key; other tabs' writes still are not. All three video-swap-new files carry an identical block; strip's hook uses plain functions instead of `maskAsNative`, and its hook-failure check still finds `cachedValues` in the new `getItem`. The vaft hook tests now run against all eight files, and the old video-swap-new and strip code fail them. Found while reviewing `rrro0orrr/TwitchAdSolutions` `6264e0f`, which handles `removeItem` in video-swap-new only.
- **strip 1.14 — a skipped strip no longer lowers the active script's version marker.** When another script was already running, strip logged that it was skipping and then overwrote `window.twitchAdSolutionsVersion` with its own lower number. With vaft installed twice (userscript and uBlock) and strip loaded between them, the second vaft saw strip's 30, not the first vaft's version, and started a second copy of itself. The line is gone; vaft and video-swap-new never had it. Tested by running strip's shipped conflict guard against a newer marker; the old code fails it. Ported from `rrro0orrr/TwitchAdSolutions` `6264e0f`.
- **twitch-brave-fix 1.3.4 — a failed GM retry returns Twitch's original response.** The fallback rebuilt it as a `new Response(...)`, which dropped `url`, `redirected` and `type`. The body had been read from a clone, so the original is unread and can be returned as it is. That also removes a null-body-status guard that could never fire, since this path is only reached for status 200. Internal version 6 → 7 in both files, and both now log v1.3.4: they share one conflict flag so that running both leaves a single instance, which only holds while their numbers match. The uBlock variant has no GM path, so that is its only change. Tested by driving the shipped `maybeRetryOnErrors` with a failing retry: the same object comes back with its `url` and a readable body; the old code fails it. Ported from `rrro0orrr/TwitchAdSolutions` `6264e0f`.
- **vaft 68.5.62 — FFZ's scroll-wheel volume is no longer undone by vaft's reloads.** vaft caches the player keys (`volume`, `video-muted`, `video-quality`, low latency, mini player) behind hooked `setItem`/`getItem`, and only `setItem` updated that cache. FFZ's "Adjust volume by scrolling" saves with `localStorage.volume = x`, a property write that goes around `setItem`. So a reload read the stale cached volume, Twitch's new player restored it, and the 3s post-reload restore wrote it back over FFZ's value: the volume jumped back after every ad break. `getItem` now compares real storage with what this tab last synced, and adopts a value written around `setItem` in the same tab. Writes from other tabs fire a `storage` event, which updates that snapshot without adopting, so this tab stays isolated from them as before. Once per key per page it logs `Player setting "volume" was changed without setItem`, which will confirm the FFZ case in a field log. That matters because the bug assumes Twitch does not save the volume itself when FFZ calls `player.setVolume()`; FFZ writing it explicitly suggests it does not, but that is unverified. No change in Firefox, where the hook cannot be installed, or for anyone whose writes all go through `setItem`. Tested by running the shipped hook block against a fake Storage that, like the real one, turns a property write into a stored item: property writes and same-tab `removeItem` are adopted; `setItem` behaves as before; another tab's write, another tab's `clear()` and sessionStorage events are not adopted; and the stale value is no longer written back. The old hook fails 6 of those; mutation-checked.
- **vaft 68.5.61 — a drift-correction rate the page refuses is reported.** With FFZ's "Allow the player to speed up" turned off, FFZ replaces the player's `playbackRate` with a setter that silently drops any rate above 1 and below 1.1 and keeps reporting the old value. The default rate (1.1) is accepted, but a custom `twitchAdSolutions_driftCorrectionRate` such as 1.05 made every drift correction do nothing while the log said `catching up at 1.05x`. `startDriftCorrection` now reads the rate back after setting it and, once per page, logs `Drift correction rate 1.05x was not applied (the player reads back 1x)`, naming the FFZ setting. It catches any other script that controls the speed the same way. Correction continues regardless, since its timers are what restore 1.0. Log only. Tested with FFZ's accept/refuse rule as the fake element: accepted rates log nothing, a refusal logs once with both values, and the 30s restore is still armed; mutation-checked.
- **vaft 68.5.60 — the reload log says whether FFZ is running and why the stream came back paused.** Issue #270 took three rounds to establish that FFZ was still running in a log labelled "FFZ Off" and that its compressor had not been involved. The reload line now ends `(FFZ loaded, audio compressor on|off|unknown)` whenever FFZ's `window.ffz` is in the page; that stays true after the extension is switched off until the tab reloads, which is the case worth seeing. Without FFZ the line is unchanged. When the 3s post-reload resume fires, its line now says whether the element is the one reloaded or a new one, its `readyState`, whether it is muted, and whether Twitch's player itself reports paused. That separates a swapped element, Twitch choosing to pause, and a stream that has not loaded. In the release scripts a successful resume now logs `play() resolved — playing` beside the existing rejection line, so the outcome is always visible; the testing scripts resume through `playPlayer`, which logs only a rejection. Log text only. Tested on both shipped helpers (no FFZ, compressor on/off/unknown, a throwing getter, same/new element, Twitch paused/playing/unknown) and on their wiring into both lines in all four files; mutation-checked.
- **vaft 68.5.60 — with FFZ's audio compressor on, the stream resumes straight after a reload instead of sitting paused for ~3s.** FFZ's compressor replaces the player's `<video>` on every reload and carries volume and mute across but not the fact that it was playing (FrankerFaceZ/FrankerFaceZ#1855, a one-line fix that FFZ has not merged). The element our end-of-break reload produced could therefore land paused until the 3s post-reload check resumed it. vaft now applies the same fix from its side: if the element being reloaded carries FFZ's compressor marker and was playing, it watches the next 3s and sets each newly mounted, paused element to autoplay, within 100ms of it appearing. It keeps watching after the first swap because a hard reload can replace the element twice (FFZ's own `setSrc` wrapper, then Twitch's new player instance). It uses autoplay rather than `play()`, because a `play()` issued before the new element has a source would be aborted by the load that follows, and it clears autoplay once playing (or after 5s) so a later load cannot override a pause. A user pause stops it. Without the compressor nothing runs, so other users see no change; the 3s resume stays as the backstop. Logs `FFZ audio compressor replaced the player element on reload` when it acts. This is **not** what happened in the issue #270 logs, where the element also landed paused after both breaks: FFZ logs `Recreating video element due to player load with compressor installed.` whenever it swaps, its other log lines are present, and that one is absent, so the compressor was off there and that paused landing has another cause, still open. Tested on the shipped helper with fake timers (non-FFZ no-op, paused/ended old element, double swap, user pause, the 3s and 5s limits) and on its call site sitting directly before `setSrc` in all four vaft files; mutation-checked.
- **vaft 68.5.58 — a break served from a backup is no longer logged as "CSAI-only".** After a break with nothing stripped, vaft printed `CSAI-only ad break (stripped 0)`. With `BackupSwapFirst`, the default, an ordinary server-side (SSAI) break is served from a backup and strips nothing, so nearly every break was labelled client-side. A field log of a stitched 6s ad, whose playlist carried four ad segments, read that way. The line now says what the playlist carried and, separately, whether a backup was committed, each from its own evidence: `Ad break with ad segments in the playlist (stripped 0; served from backup)` for that log, and `Ad break with no ad segments in the playlist (stripped 0; any ad was client-side)` for the CSAI fast path. Ad segments alone never claim a backup. Log text only; reload behaviour is unchanged. Tested by running the shipped no-strip branch in all four combinations and the shipped per-poll flag over a committed fixture: the marker poll, which carries the ad only as prefetch hints, does not set it, and the ad segments do. Mutation-checked.

### Tests
- **Tools — `capture-har.js --local-storage=KEY=VALUE`, so a scan can test vaft's blocking.** A comparison on 2026-12-03 (pgl, summit1g, pikabooirl; 30 logged-out fresh visits each way) found vaft's default `popout` player-type rewrite stops Twitch serving ads to logged-out viewers entirely: 0 of 30 visits with vaft got an ad, 5 of 30 without vaft did. Good for those users, but it meant a scan with vaft injected never reached its backup search, stripping or break-end logic. `--local-storage` presets keys in every page before anything else runs (repeatable, split at the first `=`, values passed through `JSON.stringify`, registered ahead of `--inject`); `twitchAdSolutions_playerType=site` turns the rewrite off so the ads arrive. A malformed entry is refused. Verified live: vaft's config line reads `site` and no rewrite is logged. Tested, including hostile values; mutation-checked. The rewrite does not protect logged-in viewers: the user's logged-in captures were taken with vaft running and still got stitched ads.
- **Tools — `capture-har.js` preroll mode (`--reload-every=3m`).** A logged-out session rarely sees a midroll: three channels watched for 26 minutes each on 2026-12-03 served none. A cold first visit is when Twitch most often serves an ad, so preroll mode reopens the channel every interval as a brand-new viewer, each visit in a fresh browser context. It never reloads while a break is running -- a minute after the last ad-laden playlist, or two minutes after a request to Twitch's ad host, since a client-side ad never marks the playlist (that guard is not yet seen firing on a real one) -- or too close to the deadline, runs to the deadline instead of stopping at the first break, tags every playlist with the visit that fetched it (`_load`), prints a per-visit summary, and marks each visit in the `--inject` console log. It closes pages already open in that browser first: a live test showed a tab left by an earlier run being captured and doubling every visit's count. The reload decision is a pure function with tests; mutation-checked. Verified live over three visits with vaft injected.
- **Tools — `fixture-from-polls.js --break` picks the right break and the right master.** It kept the variant of the *first* ad-laden poll in a HAR, and paired it with the last master fetched before it. A 35-minute scan of one channel (2026-12-03) also held two short 360p-only playback sessions with a different 6-ad pod, so `--break` produced a 9-poll fixture of an 18-second side session and ignored the 55-poll break on the stream itself; the main break would have been paired with the side session's master. It now keeps the variant with the most ad-laden polls, pairs it with a master that lists that variant (falling back to the time rule only when none does), lists the other candidates on stderr, and takes `--variant <label>` to choose one, refusing a match that fits more than one. Tested on synthetic two-session HARs; mutation-checked.
- **Tests — a second whole multi-ad pod, logged out, as a fixture.** `tests/fixtures/midroll-warn-2026-12-03.json` (headless scan of `warn`): a 20.235s ad then a 30.241s ad, both stitched, `POD-FILLED-DURATION=50` (20 + 30), the live marker exactly on the declared end, a +28 release and `TWITCH-LIVE-SEQUENCE` trailing by 2. It shows a logged-out session can be served the whole pod server-side, and carries a maf-ad with SDA attributes beside the stitched ad. It joins `WHOLE_POD` and the break-end replays (with `liveMarkerBreakEnd`, 16 polls sooner). New checks pin its pod and record that, across all four whole captures, the held ad block is released in one step of (ad segments + 1). The pod-length truncation check now gates on a fixture's longest ad, not its first. `CLAUDE.md` corrected where it tied whole-pod stitching to logged-in sessions and where it said maf-ad never shares a poll with the stitched ad.
- **Tests — a second complete 30s ad, with a mid-break URL rotation, as a fixture.** `tests/fixtures/midroll-rotation-2026-12-03.json` spans a whole 30.235s one-ad midroll (3 clean, 39 ad-laden, 5 clean, contiguous). Partway through the ad Twitch moved the variant to a new serving assignment and every segment URL in the window changed at once, the ad segments included, so the ad URLs from earlier in the break no longer appear. New tests pin the rotation, drive the shipped strip path across it (the replacement ad URLs are cached on arrival and nothing leaks), and record the break's anatomy: 16 of 16 ad segments, a +17 release, `TWITCH-LIVE-SEQUENCE` trailing by 1 afterwards. It also carries a `twitch-maf-ad` with no SDA attributes beside the held stitched ad, which weakens `CLAUDE.md`'s reading of maf-ad as the display-ad schedule. The fixture joins `COMPLETE_LONG_AD` and the live-marker and break-end replays (with the flag, the break ends 12 polls sooner). The rotation leak test was mutation-checked. Fixture only; no script changes.
- **Tests — the first whole multi-ad pod as a fixture.** `tests/fixtures/midroll-2adpod-2026-12-03.json` spans a complete 2-ad midroll pod contiguously on one variant: a 30.241s ad then a 6.241s ad, both stitched (20 of 20 ad segments), from the marker to the release, with clean polls either side. No earlier fixture spans more than one ad of a pod: the five multi-ad captures stop at their first ad, and the complete ones are one-ad pods. It establishes that position 1 carries the same `POD-FILLED-DURATION`, and that `FILLED-DURATION` (36) is the sum of the ads' whole-second media durations (30 + 6). The ads chain exactly, and Twitch's live marker lands at the second ad's true end. Because the printed `DURATION` rounds (6.241 for 6.240999997s), the computed end is 1ms later; the live-marker checks now allow that 1ms. Production was already immune, since it keys the marker on the last ad's start. The sweeps written for truncated captures now name this fixture in `WHOLE_POD` and keep their claims for the rest. The pod-versus-stitched-media gap they predicted would close has closed for this one. New `realTwoAdPod` checks pin the anatomy, and the opt-in `twitchAdSolutions_liveMarkerBreakEnd` simulation ends this break 12 polls (~24s) sooner. Redacted at capture on v68.5.64 and a fixed point of the shipped rules; no code change.

## v68.5.57 (2026-12-03)

Versions: vaft 68.5.57 (internal 143), vaft testing 715.0.14 (729); video-swap-new 1.103 (71), video-swap-new uBlock testing 636; strip 1.13 (30); twitch-brave-fix 1.3.3. Covers everything since v68.5.43.

### Fixed
- **Tools — `tools/capture-har.js` ran again.** Its `get()` helper was declared inside the argument-check `if (isCli)` block and used in the separate capture block, so every run died at once with `get is not defined`. The suite only `require`s the module, which reaches neither block, so nothing caught it until a live scan. `get()` is now at module scope, and a new test runs the CLI against a port with nothing listening and requires it to get as far as `ECONNREFUSED`. That test fails on the old code with the original error.

- **twitch-brave-fix 1.3.3 — intercepts exactly Twitch's three endpoints, and a retry names its own host.** Which requests the helper watches was decided by a substring: `gql.twitch.tv/gql` anywhere in the URL matched a query string (`?r=gql.twitch.tv/gql`) or a look-alike host (`gql.twitch.tv.example.com`), and the userscript would then retry that request with its spoofed headers. It now parses the URL and requires `https:`, no embedded credentials, and exactly `gql.twitch.tv/gql`, `gql.twitch.tv/integrity` or `passport.twitch.tv/integrity`, behind a case-insensitive pre-filter so ordinary page fetches skip the parse. `URL` arguments are normalised first; they used to skip the helper. In the userscript, every GM retry sent `Host: gql.twitch.tv`, including retries of `passport.twitch.tv/integrity`; it now sends the request's own host. The spoofed `Origin` also had a trailing slash (`https://www.twitch.tv/`), which no browser sends; it is now `https://www.twitch.tv`. Both files' internal version flag goes from 5 to 6, and their load line now says v1.3.3 (it still said v1.3.1).

  Tested on both files through the shipped `isInterceptable` (five matching URLs, ten that must not match) and the userscript's shipped `gmRetry` with a stubbed GM xhr (Host per request, Origin without a slash). All six checks fail on the old code; four mutations (credential check, protocol check, case-sensitive pre-filter, fixed Host) are each caught.

- **strip 1.13 — the main-thread fetch hook matches Twitch's GQL endpoint exactly and no longer throws.** It treated any URL containing `gql` as Twitch GQL and rewrote the body (the forced `playerType`, and the mature-content removal when enabled). It read `init.body` without checking that `init` existed, and `ForceAccessTokenPlayerType` defaults to `'site'`, so that read always ran: a `fetch()` with no second argument to any URL containing `gql` threw a `TypeError` out of the hook and killed the caller's own request. With `DisableMatureConentPopup` on, a missing or non-JSON body threw the same way. `URL` and `Request` arguments skipped the hook entirely, including the CSAI log. It now uses vaft's matcher: a case-insensitive pre-filter, then exact `https://gql.twitch.tv` origin and `/gql` path, with embedded credentials rejected. It rewrites only a string body, guards both `JSON.parse` calls, and normalises the URL argument first.

  Tested by driving the shipped `hookFetch` with the shipped `csaiAdRequestUrl` against a fake window. Look-alike hosts, other paths, embedded credentials and an unrelated `gql` URL are left alone; the rewrite still applies on the real endpoint, including an uppercase host; a missing init, non-JSON and non-string bodies, and a `Request` all reach the real fetch; and `Request`/`URL` CSAI requests are logged. On the old code, 9 of those checks fail. Mutation-checked six ways: the `init` guard, the parse guard, the credential check, the exact path, the normalised CSAI URL and the case-insensitive pre-filter each fail a test.

- **vaft 68.5.57 / video-swap-new 1.103 — values pasted into the worker are quoted with `JSON.stringify`.** The worker is built from a template literal, and the player type plus the captured GQL headers (device ID, `Authorization`, `Client-Integrity`, and in vaft the client version and session) were pasted into it between hand-written single quotes. A `'`, `\`, or line break in any of them made the worker source fail to parse, so the worker never started and the player could not load the stream. The player type is the realistic case, since `twitchAdSolutions_playerType` is whatever the user typed; the header values come from Twitch and have not been seen to carry quotes. Each is now quoted with `JSON.stringify`, and the unset defaults (`null`, or `undefined` for `Authorization`) are unchanged. strip and the Brave fix inject nothing this way.

  Tested by slicing the shipped injection lines out of all seven files, rendering them with a value containing quotes, a backslash, a line break, `${`, a backtick and U+2028, and running the result: every value comes back unchanged. The old code fails that, and a guard fails on any hand-quoted injection coming back. Mutation-checked one line at a time, including changing a default. Found reviewing `rrro0orrr/TwitchAdSolutions`.

### Added
- **Tools — `tools/capture-har.js --inject=<script>`.** Runs a script (the userscript, or a uBlock resource with its header line dropped) in the page before Twitch loads, and saves its `[AD DEBUG]` console output and any exceptions, from the page and the player's workers, to `<har>.console.log`. A capture of what Twitch serves becomes a capture of what the script did with it. Tested: the flag parses alongside the others without moving the output path, and both vaft files inject as parseable code.

- **vaft 68.5.56 — the end-of-break line reports when the playlist went live again.** Twitch writes a `twitch-stream-source` DATERANGE with `STREAM-SOURCE="live"` at the exact millisecond the last stitched ad ends; on the three committed fixtures that run that far it equals `START-DATE + DURATION` to the millisecond. The playlist keeps its ad markers for many polls after that while the ad block is held and released, and vaft treats every one of them as still in the break: 16, 13 and 21 ad-marked polls in those fixtures. `Finished blocking ads` now appends `playlist marked live Xs before break end (N ad-marked polls after it)`. It is a measurement only, to find out whether that marker could safely end a break sooner; nothing acts on it. Where every ad of the pod is stitched, the seconds repeat the existing `tail:` figure to within `POD-FILLED-DURATION`'s rounding (it is floored: 30 for a 30.241s ad), so what is new there is the poll count. The two should part where the rest of the pod is client-side and the declared pod end lies far past the return to live; no committed fixture runs long enough to show that yet. It says the playlist is live again, not that the break is over, since a pod can continue client-side after its stitched ads. `getDeclaredAdWindow` returns it as `liveResumeMs`: the earliest live source starting after the last ad in the window, so the session's own pre-break source never counts and a later ad supersedes it.

  Tested on the committed fixtures through the shipped helper and the shipped per-poll update sliced out of `processM3U8`, plus synthetic cases. Mutation-checked: counting the pre-break source, dropping the later-ad supersede, taking the latest marker instead of the earliest, not counting polls, not resetting at detection, and printing a negative each fail.

### Fixed
- **vaft 68.5.55 — removed `SoftReloadNoStrip`, which never took effect.** Added in v68.5.0 for issue #129 mode D, it was meant to make the end-of-break reload soft when a break stripped nothing. Its choice (`!hadStrippedSegments ? 'post-ad' : 'early'`) sat inside the `else` of `if (!hadStrippedSegments)`, where that condition is always false, so every reload it governed was hard, and `twitchAdSolutions_softReloadNoStrip` changed nothing. Confirmed in all four vaft files and in the original v68.5.0 commit. The option, its worker injection and its localStorage key are gone, and that reload is now a literal `'early'`. **No behaviour change**: this is what has shipped since July. The no-strip branch's own reload after a committed backup stays hard on purpose, since mixed backup/native segments in the MediaSource buffer need the flush. CLAUDE.md no longer describes the option as working. Found reviewing `rrro0orrr/TwitchAdSolutions` (`8bddf2e`), which removed it too.

- **vaft 68.5.54 — 2K/4K quality is restored after a no-strip ad break.** On an HEVC/AV1 stream, ad detection reloads the player onto a master with those variants swapped for AVC, because the backups are AVC-only and a cross-codec splice risks error #4000. The strip path reloads back onto the original master when the break ends. The no-strip (CSAI-only) path cleared the flag but reloaded only if a backup had been committed, so a break with no committed backup left the viewer on the AVC substitute until some unrelated reload. It now soft-reloads back, soft like the swap itself, since a codec change has nothing injected to flush. A committed backup still gets its single hard reload, which already re-fetches the master. The break-end log line now says a reload follows when one does, instead of `without player action`. This also makes `AlwaysReloadPlayerOnAd` reload on leaving such breaks, as that option promises.

  Tested by running the shipped no-strip branch, sliced out of the teardown, against a fake stream state: soft reload when swapped with no backup, one hard reload when a backup was committed, nothing for a plain break. It passes on the fix and fails on the previous code. Found reviewing `rrro0orrr/TwitchAdSolutions` (`31416a1`).

- **vaft 68.5.53 / video-swap-new 1.102 / strip 1.12 — a playlist that fails processing is served unmodified instead of hanging the player.** Every worker fetch hook called the async `processAfter(response)` and discarded its promise. Any throw while processing a playlist (in `processM3U8`, the marker removal, or the master-playlist codec rewrite) was therefore an unhandled rejection, and the player's request never settled. v68.5.34's missing blob function reached users as a loading screen and then error #2000 that way. Each of the 13 playlist sites now processes a `clone()` of the response and, if that fails, serves the untouched original, so playback continues, at worst with an ad for that poll. It logs `Playlist processing failed, served it unmodified...`, deduped to the first failure and every 30th with a running count. Network failures still reject as before, and so does the player aborting its own request (a quality switch or reload), without being logged as a processing failure. strip's blank-MP4 substitution for cached ad segments is deliberately excluded: it now rejects on failure, because serving the response it replaces would serve the ad segment itself.

  Tested through each file's shipped `hookWorkerFetch` (all four vaft, all three video-swap-new, strip) with processing stubbed to throw: the playlist is served unmodified and logged once, normal processing is unaffected, 31 failures log twice, network errors and player aborts still reject (aborts unlogged), the strip segment site rejects, and no unhandled rejection escapes. vaft's master-playlist path was checked the same way. Mutation-checked: reverting one site to the dropped promise, removing the dedupe, and failing open at the segment site each fail. Found reviewing `rrro0orrr/TwitchAdSolutions` (`828c5b5`, `f34b7d2`), which rejects the request instead.

- **vaft 68.5.52 — the clean-rescue reload skip now measures how long the stream froze.** At the end of a strip break, the hard reload that flushes accumulated audio/video drift is skipped when a cycle rescue handled the break cleanly: a freeze of 2 polls or fewer, and no early reload. The break teardown zeroed `TotalAllStrippedPolls` before that rule read it, so the length test was always true. Any cycle-rescued break with no early reload skipped the flush, however much it had frozen. That happens when a break freezes several times in short runs: a live poll resets the consecutive count, so no run reaches the 3-poll early-reload threshold, but together they add up to more than 2 polls. It also happens when the threshold is set to 0. The count is now captured before the teardown resets it. Some breaks that skipped the reload will now reload, which is the documented behaviour.

  A new test covers the whole class rather than this one field: within the teardown block, no counter reset to `0`/`false`/`null`/`''` may be read on a later line. Run against the previous code, it flags exactly this read in all four vaft files and nothing else among 22-23 resets. Mutation-checked, including a read-after-reset of a different field. Found reviewing `rrro0orrr/TwitchAdSolutions` (`a06533c`).

- **vaft 68.5.51 — the backup search right after a reload no longer skips the head of its own order.** For 1.5s after any reload, the search takes the first backup it gets rather than cycling (fewer requests while the player restarts). It started that at a fixed index 2, which was `autoplay` when the list was shorter. That index was applied after the pinned-type, fast-autoplay and contamination reorders, so it skipped whatever those had placed first and committed an arbitrary type, ad-laden or not. Examples are `mobile_web` or `embed` on a midroll, after a mid-break early reload or the HEVC reload at ad detection. The loop now starts at 0, with the type this break already committed in front, since that is the stream the player was on. A committed type known to carry ads this break stays where the contamination reorder put it.

  Tested by running the shipped ordering block, sliced out of `processM3U8`, with the shipped option values, on all four vaft files. Mutation-checked: dropping the contamination guard, not promoting the committed type, and restoring a fixed start index each fail. Found reviewing `rrro0orrr/TwitchAdSolutions` (`41827be`).

- **vaft / video-swap-new (all seven files) — no `*/` comment terminator left in code.** The unknown-ad-marker regex ended `[^:\n]*/gi`, and that `*/` is half of the `*/ … /*` pair that PR #276's author reported uBO stripping as a comment. Nothing followed it with a `/*`, so it was latent, but one comment such as `tests/fixtures/*.json` would have broken the uBlock script again. It is spelled `[^:\n]{0,}/gi` now: the same quantifier, with identical matches on all 164 real playlists in the fixtures plus edge cases. A new test fails on an unpaired `*/` or an unclosed `/*` in any uBlock file; mutation-checked both ways. No behaviour change, so no version bump. Ported from `rrro0orrr/TwitchAdSolutions` `76ab060`.

- **video-swap-new 1.101 — a variant without `RESOLUTION` no longer defeats the cached backup.** Such a variant (an `audio_only` rendition, say) is never put in `streamInfo.Urls`, so the HEVC→AVC merge loop passed `undefined` to `getStreamUrlForResolution`, which threw on `.Resolution`. The clean backup was still served: the player type is marked found before the merge, so the loop breaks after the `catch`. But storing `BackupEncodings` was skipped, so the cached-backup shortcut never engaged. Every ad-laden poll repeated the full token and usher search, the banner read no backup, and the error was logged each time. The function now returns `null` for a missing or resolution-less entry: the merge skips that variant, and the other two callers already reject a null URL inside their own `catch`.

  This is latent. Every variant in all seven captured masters carries `RESOLUTION`, so nothing Twitch sends today reaches it. Tested through the shipped `setStreamInfoUrls` on a real master with a synthetic `audio_only` variant appended, on all three video-swap-new files, and mutation-checked. Found while reviewing `rrro0orrr/TwitchAdSolutions` (`b5b7139`), which guards the merge call site only. The same commit's stale-worker guard was not ported: a field log shows Twitch constructing two workers at once, so "last constructed" is not a reliable test for "active".

- **vaft 68.5.50 — the playlist capture now redacts the `twitch-assignment` DATERANGE ID.** It is a bare 32-hex value issued per serving assignment, beside the `SERVING-ID` that was already redacted, and no rule covered it. The first complete committed capture had both of its IDs removed by hand. The rule keys on the ID's shape (`[:,]ID="<32 hex>"`) rather than on the class name, so attribute reordering cannot defeat it. `COMMERCIAL-ID`, `AF-ICR-AD-ID`, `GROUP-ID` and `DATA-ID` are untouched. Tested in both attribute orders, on all four vaft files, from synthetic input. Every committed fixture is already a fixed point, so no fixture changes.

- **Tests — the first complete 30s ad as a fixture.** `tests/fixtures/midroll-complete30-2026-12-02.json` spans a whole 30.241s SSAI ad, contiguously on one variant: detection one poll ahead of the media, 16 of 16 ad segments, the all-ads window, the frozen `MEDIA-SEQUENCE`, and the +17 release. Every earlier 30.2s fixture stopped at 5-9 segments. New `realComplete30` checks pin that anatomy and run every poll through the shipped strip path (0 leaked). The truncation assertion in `breakAnatomy` now names this fixture as the one complete exception. The capture's `twitch-assignment` IDs, which the shipped redaction does not cover, were removed by hand, and a test fails if any identifier comes back.

- **twitch-brave-fix (uBlock variant) — the scriptlet was cut off after 24 lines and never ran.** uBlock Origin ends a user resource at the first blank line, and `twitch-brave-fix-ublock-origin.js` had seven. uBO stored only the first fragment, which does not parse, so none of the Brave defenses applied for uBO users. The blank lines are removed. This is the same bug PR #276 fixed in vaft's uBlock files.

  A new `test-shipped.js` check runs every uBlock file through a mirror of uBO's own resource parser (`resourcesFromString`, legacy-header path). It requires exactly one resource with the file's header, stored whole apart from column-0 `// ` comments, which uBO drops harmlessly, and that the stored text compiles. acorn could never catch this, because it is handed the whole file. The check fails on the old brave file (24 of 117 lines stored), on a blank line, and on a column-0 `#` line, which uBO also drops silently.

  The userscript is unchanged, so `@version` stays 1.3.2.

- **vaft 68.5.49 — `ADVERIFICATIONS` is replaced with an empty verification list on stripped playlists.** The stitched-ad DATERANGE carries the ad's verification vendors and their tracking beacons as base64 JSON. The existing rewrite only reaches attributes ending in `-URL`/`-URLS`, so this one reached the player whole. It is now replaced with base64 of `{"Verification":[]}` rather than `""`, so anything that decodes and parses it still gets well-formed input. Matched by suffix, so either ad namespace is covered.

  Whether Twitch's player actually fires these beacons for a stripped ad is not verified; this closes the gap the click-URL rewrite already closes for its own attributes. It only applies where the strip path runs: with `BackupSwapFirst` on, most breaks are served a backup stream instead.

- **vaft 68.5.48 — the playlist capture no longer emits `ADVERIFICATIONS`, and a committed fixture that leaked a maf-ad token is re-redacted.** `X-TV-TWITCH-AD-ADVERIFICATIONS` is base64 JSON whose URLs carry signed `bx=` tokens and per-impression bid IDs. Every other URL in a capture has its query string stripped; base64 hid these from that rule, so they survived whole, in 74 places across seven committed fixtures. Now redacted by suffix, in both namespaces. Nothing reads it, and it was up to 60% of a fixture.

  Re-running the shipped redaction over the committed fixtures also found that `midroll-fulltail-2026-12-02.json` still carried `X-TTV-MAF-AD-RADS-TOKEN` and `X-TTV-MAF-AD-AD-SESSION-ID` in full: it was captured before v68.5.47 and never re-run through the new rule. The token came from the anonymous headless capture session (`viewer` empty). Both values are now redacted at HEAD; they remain in git history from `0f78277`.

  A test now requires every committed fixture to be a fixed point of the shipped rules, which is what would have caught that; the old idempotence check covered the preroll alone. `benchmark.js` restores an 8640-char filler where `ADVERIFICATIONS` was, because production parses the real value and the re-redacted poll would otherwise measure about a fifth cheaper.

- **vaft 68.5.47 — SECURITY: the playlist capture leaked a session token from the maf-ad namespace.** A capture on 2026-12-02 carried the first real `twitch-maf-ad` DATERANGE with its own attributes, and those use a **second** namespace: `X-TTV-MAF-AD-`, not `X-TV-TWITCH-AD-`. Every redaction rule named the first, so **`X-TTV-MAF-AD-RADS-TOKEN` was emitted whole** — a JWT whose payload holds `session` (32 hex) and `video_session_id` (19 digits) — along with `X-TTV-MAF-AD-AD-SESSION-ID`. `viewer` was empty on that anonymous session, which is the only thing that kept it from being worse.

  A capture exists to be pasted into a public issue, so this is the failure that matters most in that feature. The rule now keys on the attribute's **suffix** (`RADS-TOKEN|AD-SESSION-ID|CLICK-BEACON-ID`) rather than on one of Twitch's prefixes, so a third namespace cannot repeat it. `COMMERCIAL-ID`, `DECISION`, `PRIMARY-POD` and `FALLBACK-FORMATS` are kept — campaign metadata is what makes a captured maf-ad diagnosable at all.

  **If you captured a fixture with v68.5.32-68.5.46 and a maf-ad marker was present, do not post it.** Re-capture on 68.5.47, or strip `X-TTV-MAF-AD-RADS-TOKEN` and `X-TTV-MAF-AD-AD-SESSION-ID` by hand first.

  Driven from unredacted input in `tests/test-shipped.js`, since asserting over a committed fixture passes with the rules deleted.

- **video-swap-new 1.100 — the HEVC→AVC merge no longer builds a RegExp out of a playlist URL.** It used ``new RegExp(`^.*(?=\n.*${lowResUrl})`, 'm')`` to find a variant's `#EXT-X-STREAM-INF` line, interpolating a URL from the remote master unescaped. Found while reviewing [rrro0orrr/TwitchAdSolutions](https://github.com/rrro0orrr/TwitchAdSolutions), whose `de88d6d` fixed the same class of alert in its own tree.

  Four distinct failures, each verified against the old form: a URL containing `(` **threw `SyntaxError`**; `?s=1+2` in the query returned `null`, because `+` and `?` are metacharacters; an undefined `lowResUrl` matched the literal text `undefined` and returned whichever line preceded it, i.e. **the wrong variant**; and a CRLF playlist never matched at all, since `\r` terminates a line for both `.` and `^`.

  The throw is the serious one: `onFoundAd` runs inside the worker blob, so a `SyntaxError` there means no playlist and Twitch error #2000 — v68.5.34 by another route. On the one real master in `tests/fixtures/` old and new agree on 2 of 2 URLs, so nothing changes for input Twitch actually sends.

  Inlined rather than factored into a helper, because `onFoundAd` is serialized into the blob and a helper would have needed registering in its toString list. The test therefore slices the block's own source out and evaluates it, rather than reimplementing it. A separate guard fails the build on any `new RegExp(` built from a template interpolation.

- **vaft 68.5.46 / video-swap-new 1.99 / strip 1.11 — the CSAI ad host is matched on the hostname, not as a substring.** Every CSAI counter tested `url.includes('edge.ads.twitch.tv')`, so `https://example.com/t?r=edge.ads.twitch.tv` counted as a client-side ad request. In vaft that printed `CSAI ad request ... with NO break detected — vaft never saw this ad` about somebody else's URL, and armed the playlist capture with it. Ported from [rrro0orrr/TwitchAdSolutions](https://github.com/rrro0orrr/TwitchAdSolutions), which fixed the same thing in its own tree.

  `csaiAdRequestUrl(url)` parses the URL and returns it when the hostname is `edge.ads.twitch.tv` or a subdomain, `''` otherwise. `shouldBlockVodAdRequest` had always done this for the actual blocking decision — only the counter beside it was guessing — and `CsaiAdHost` is now the first entry of `VodAdRequestHosts` so there is one pattern rather than two.

  It returns the URL instead of a boolean so the `bp=` type test runs on a string even for a `Request` or a `URL`, which also lets the XHR hooks drop their `typeof url === 'string'` gate: **an XHR opened with a `URL` object was a real CSAI request that went uncounted.**

  Seven scripts changed. `video-swap-new-ublock-origin-testing.js` has no CSAI detection to fix (it declares `loggedCsaiTypes` and never uses it) and is unversioned here.

### Changed
- **vaft 68.5.45 — the fast-autoplay reorder log no longer claims a prior break when it was this one.** `LastBreakUsedEscapeHatch` is set at the autoplay commit and read at the next backup-search entry; on a long break that entry is the *same* break. A field log (channel `warn`, v129, 76.6s CSAI-only break) printed `Fast-autoplay first-try — prior break exhausted Source-tier` directly after `Autoplay backup committed — 360p fallback after 4 Source type(s) ad-laden`.

  Reordering autoplay to the front is right either way — all four Source types are known contaminated — so only the message was wrong, and it was wrong in the way that costs diagnosis: it attributes this break's evidence to a break that may not exist. It now says `Source-tier already exhausted this break` when `LoggedBackupAdsByType` holds four entries, that set being cleared at break teardown and therefore able to tell the two cases apart, which `LastBreakUsedEscapeHatch` cannot.

  No behaviour change. Checked while looking at the same log: `FastAutoplayConsecutive` is **not** inflated by these within-break re-entries, because it only increments when autoplay commits with `sourceTried === 0` and `LoggedBackupAdsByType` keeps its four entries until teardown.
- **vaft 68.5.44 / video-swap-new 1.98 — `twitch-maf-ad` and `twitch-trigger` are no longer ad signifiers.** Both move from `AdSignifiers` to `KnownNonAdSignifiers`. They are not ad markers: measured over 4,664 real media playlists (fifteen 12-minute single-variant captures, three channels, 2026-12-02), **`twitch-trigger` is present on 4,664 of them — every poll, break or not — and `twitch-maf-ad` on 1,310 of the 4,603 clean ones.**

  Nothing changes today, which is the point: both entries were written as `'EXT-X-DATERANGE:CLASS="..."'`, anchoring `CLASS=` straight to the tag, and Twitch emits `ID=` first in **22,247 of 22,247** DATERANGE lines. They have therefore never matched anything, and that made them look like harmless dead weight. They were not. The day Twitch reorders those two attributes — a cosmetic change to its playlist template, nothing it would announce — `hasAdTags` would have returned true on every poll of every channel, and vaft would have behaved as though an ad break never ends: continuous backup swapping and reloads, for every user at once.

  A marker present on 100% of *clean* polls is not an ad signal under any attribute order, so the fix is to stop calling it one rather than to keep the entries and hope the order holds. The attribute-order fact is still worth watching and is now a test over the fixtures instead of a production behaviour.

  `EXT-X-CUE-OUT` stays, although it has also never fired (0 of 4,664 polls). It is correctly written as a bare substring, it is standard HLS rather than a Twitch class name, and it names a marker that has never been seen outside a break — so unlike the two removed entries it cannot fire on ordinary output. `AdSegmentURLPatterns` likewise stays: still 0 hits, still kept deliberately.

  Also removes a stale note in `vaft-testing-ublock-origin.js` claiming `twitch-trigger` was "added for testing soak", which the testing script had already diverged from.

### Added
- **`tools/capture-pod.js`** — captures a complete break on a **single** variant. `capture-har.js` watches the player, and Twitch's signed variant URL rotates at the break, so the player's own requests can never span a pod on one URL. Every passively captured fixture is truncated for that reason, and that truncation is what was briefly mistaken for Twitch never disclosing a pod's later ads.

  It learns a variant URL from the player, then polls **that one URL** every 2s via `fetch()` from inside the page — same origin and cookies as player traffic — straight through the break, stopping only after 45 clean polls (~90s) past the last ad-laden one. Continuity becomes ours to control rather than the player's to break. It reports a re-learn count: anything above 0 means the signed URL expired mid-run and the sequence has a hole, so it must not be committed as contiguous.

- **`tests/fixtures/midroll-fulltail-2026-12-02.json`** — the first capture of a whole break on one variant: 168 contiguous polls, **0 re-learns**, trimmed to 1 clean lead-in + 19 ad-laden + 14 clean trailing.

  It is the only fixture with trailing context, and therefore **the only one that can exercise the post-break tail with a positive value**: **+31.0s** past the declared pod end, measured where the shipped code measures it (three clean polls past the last ad-laden one). That is about one playlist window, which is direct evidence that the tail measures window length rather than an overrun — previously an inference from three field breaks all reading 34.0s.

  The pod was `POD-LENGTH=1`, so it still does not answer whether a capture spanning a multi-ad pod sees positions 0..N. The method now exists; it needs a run that happens to catch a bigger pod.

### Changed
- The fixture contiguity threshold moves from 2500ms to 3500ms. An actively polled variant has round-trip jitter (2620ms observed) on its ~2s cadence, while a genuinely missing poll shows ~4000ms — so this still catches a hole without rejecting a late arrival.

### Tests
- The new fixture is asserted to have trailing context at all (stripping it fails), to yield a **positive** tail, and for that tail to track the window length. Mutation-confirmed on two: removing the trailing polls, and a 4s hole in the sequence.

567 assertions.


### Corrected
- **"Twitch marks exactly ONE ad per pod and never discloses the rest" was wrong.** A 40-minute capture of `pikabooirl` shows a 3-ad pod disclosing positions 0 **and** 1, with timestamps that chain exactly — `pos=0` starts 00:51:45.371 with `DURATION=30.235`, and `pos=1` starts 00:52:15.606. Twitch discloses each ad **as it starts**, which is what the original comment said and what this changelog then "corrected" into a falsehood.

  Every capture that supported the wrong claim ended ~120s into its break, so each could only ever show the ad that was playing when it began. Six captures agreeing meant six captures sharing one truncation, not six independent confirmations — **a truncated capture looks exactly like an absence.**

  Reverted: the shipped comments in all four vaft files (the per-poll declared-end refresh is **not** inert — it exists because the ends arrive one at a time), the ad-spoofing coverage note (N/N is reachable for a break observed throughout, not 1/N), and the CLAUDE.md section. The affected tests now assert a property of *these* fixtures rather than a claim about Twitch, and their failure messages say to widen them rather than revert when a longer capture lands.

  The two-ad disclosure is not committed as a fixture: it sits on a variant with 7 polls and a 30.19s gap, and a gapped sequence must not be committed. Capturing a whole pod on one variant is still open.


### Added
- **`tests/fixtures/midroll-longmarker-2026-12-01.json`** — a complete SSAI midroll on `hiimsky`: 1 clean poll then **31 consecutive ad-laden** ones, contiguous at 2s, with a master. The strongest strip-path input in the repo, and the evidence for the two findings below. `POD-LENGTH=1` with `FILLED-DURATION=15` and `DURATION=15.241`.

### Findings from a five-channel scan
Captured `hiimsky`, `summit1g`, `pikabooirl`, `shroud` and `ludwig` in parallel with `tools/capture-har.js`, one browser each. **All five caught a break inside 20 minutes.**

- **Twitch marks exactly ONE ad per pod, at `POD-POSITION=0`, and never discloses the rest.** Pods of 1/4/2/5/5 across the five channels, plus the earlier `aspen` capture and four breaks in a field log: every one unions to a **single** `START-DATE` over the whole break, including 31 consecutive ad-laden polls. The belief that "a multi-ad pod surfaces one ad per poll" was wrong — it surfaces one ad, full stop. So the per-poll declared-end refresh has never had anything to do (kept anyway: one regex on ad-laden polls, and it would work if Twitch changed), and **ad spoofing reaches 1/N on a multi-ad pod, not the N/N its comments claimed**. Comments corrected in all four vaft files; spoofing is off by default.
- **Pod seconds cannot be computed from pod length.** `hiimsky`'s one-ad pod declares **15s**, while the 5-ad pods declare 150s. No multiplier fits both, which settles the n=2 doubt noted in v68.5.42 and confirms `POD-FILLED-DURATION` must be read.
- **The "34s tail" and the "lingering DATERANGE" are one phenomenon: the playlist window.** During a break the window **grows rather than slides** — `MEDIA-SEQUENCE` stalls while segments accumulate (`hiimsky` pinned at 4115 for eight polls while segments went 15→21) — so an ad's segments never age out and its marker stays visible with them. A **15.241s** ad kept its DATERANGE for **43.2s**, with 8 ad-tagged segments still in the final window. That is why three consecutive field breaks all read `tail: 34.0s` despite pods of 3/2/2: 34.0s is one window length (17 × 2.0s), not an overrun. Neither competing explanation was right; they were the same thing, and Twitch was not misbehaving.

### Changed
- `--break` stops its trailing run at a gap >10s. A window that straddles a hole is not a committable sequence: the `hiimsky` capture had 31 contiguous ad polls, a **53.6s** gap where the signed variant URL stopped being polled, then a resumption — and the untrimmed window reported `maxPollGapMs` 53568. Also recorded: variant rotation bounds a fixture's post-break context, so a trimmed fixture's tail is systematically understated.

### Tests
- Six checks over the new fixture, including that only one ad is ever marked across 31 polls, that the marker span tracks the window length rather than the ad duration, and that the window grows while `MEDIA-SEQUENCE` stalls.
- **A fixture must not assume `MEDIA-SEQUENCE` advances once per poll.** The first version of these tests asserted exactly that and failed on real data; time contiguity (`maxPollGapMs`) is the property that matters for a committed sequence.

### Added (fixtures)
- The other four scan captures are committed too: `midroll-summit1g`, `midroll-pikabooirl`, `midroll-shroud` and `midroll-ludwig`, all 2026-12-01, pods of 4/2/5/5 declaring 120/60/150/150 seconds. Seven fixtures now. They are the evidence for the one-ad-per-pod finding, so committing them makes it reproducible rather than asserted in a changelog.
- **A generic sweep replaces per-fixture tests.** Every `tests/fixtures/*.json` is now checked for: nothing sensitive (no address but `0.0.0.0`, no signed query, and `USER-IP`/`SERVING-ID`/`VIDEO-SESSION-ID`/`C`/`E` redacted in any master); a filled-in description; time contiguity; **exactly one ad marked across the whole break, at `POD-POSITION=0`**; `podSeconds` matching the declared attribute; and the strip path leaking nothing. A new capture lands without anyone writing a test for it, and if Twitch ever discloses a pod past position 0 the sweep says so.
- One cross-fixture check that no multiplier maps pod length to pod seconds — the sharpest form being that **pod length 1 appears with both 15s and 30s**. The first version keyed a `Map` on pod length and silently dropped one of those two, so it reported the opposite; it now collects pairs. Mutation-confirmed on three: an un-redacted `USER-IP`, an un-redacted `SERVING-ID`, and a second marked ad.

### Findings from the committed fixture set
Four things the seven fixtures establish, each now pinned by a test whose failure message says what to conclude.

- **`AdSegmentURLPatterns` has never matched anything: 0 hits against 349 real ad-segment URLs.** `/adsquared/`, `/_404/` and `/processing` are inherited from upstream; detection has rested entirely on signifiers in all seven captures. They cost ~0.85µs per poll in the strip path (14 URLs × 3 patterns) for no benefit. Kept rather than deleted, since they may match a CDN shape nobody has captured — if one ever fires, that is new information.
- **Three of the five `AdSignifiers` never fire, and the two that do are redundant.** `EXT-X-CUE-OUT` is 0/7, and the two `CLASS`-anchored entries cannot match Twitch's `ID`-first order. `"twitch-stitched-ad"` contains **both** `stitched-ad` and `twitch-stitched`, so a single substring does the work of the whole list: the array reads like five independent signals and is one.
- **No marker reveals an ad past `POD-POSITION=0`, not even the quartiles.** `twitch-ad-quartile` is the set's most common DATERANGE class (195) and tracks progress *within* the one disclosed ad (`QUARTILE` 0..4, the five VAST events), tied to it by a shared epoch. Across the full 20-minute captures for pods of 5/5/4/2: one stitched-ad epoch, one creative, position 0 only. The one-ad-per-pod finding therefore holds against every signal Twitch emits, not just the one we read.
- **A declared pod far exceeds the ad media actually stitched in** — 150s/150s/120s/60s declared against ~10-12s of ad segments. `POD-FILLED-DURATION` is the pod's *intended* length and only the position-0 ad is server-stitched, the rest presumably CSAI, which never reaches the m3u8. So **these fixtures cannot validate the pod-end arithmetic end to end**, and their large negative tails follow from that rather than from a bug. A logged-in session's break duration does track the full pod (field logs: 74.3/83.8/67.8s for pods of 3/2/2), which is why v68.5.42's reference is still right.

555 assertions, up from 508.


## v68.5.43 (2026-12-02)

### Fixed
- **The playlist capture never delivered anything, because its handler was in the wrong thread.** The `CapturePlaylist` branch sat *inside* the worker blob's own `self.addEventListener('message')` — the **main→worker inbox** — and referenced `window.__tasCapture`, which does not exist in a Worker. The worker's `postMessage` goes to the main thread, whose two handlers had no such branch, so every poll was silently dropped.

  That is the whole mystery: `tasCaptureFixture()` returned `null` on every version, the `Playlist capture armed` line never appeared, and no failure was ever reported — because the send succeeded and only the receipt was missing. A field log settled it by showing `Playlist capture ENABLED` **and** `Playlist capture hit its 80-poll cap` with no `armed` line between them: the worker side had been working perfectly all along, posting 80 polls a session into nothing. Broken since the feature shipped in v68.5.32, through v68.5.37's failure reporting (which could not fire), v68.5.38's CSAI arm (which armed captures that still went nowhere) and v68.5.40's gap measurement.

  Moved to the main-thread handler beside `ReloadPlayer`.

### Tests
- **A test now fails on any `window.` or `document.` inside the blob literal.** CLAUDE.md warns at length about main-scope identifiers inside serialized functions and said nothing about the reverse, which is why this survived: the blob-closure check looks at function calls, the variable check looks at top-level `const`/`let`, and `workerBlobEvaluates` would only catch `window` if the line ran at eval time. None of them look for main-scope **globals** in blob code.
- Separately asserts the capture handler sits *after* the blob literal, that the worker is still the sender, and the diagnosis in both failure messages. Both mutation-confirmed by reinstating the original bug.

508 assertions, up from 497.


## v68.5.42 (2026-12-02)

### Fixed
- **The tail was measured against a fifth of the pod, because Twitch declares the whole pod's length and we never read it.** `X-TV-TWITCH-AD-POD-FILLED-DURATION` sits on the stitched-ad DATERANGE: 30 for the preroll capture's one-ad pod, **150** for the midroll capture's five-ad pod. `getDeclaredAdWindow` summed `DURATION` from the ads currently *marked* instead — one of five on a real midroll — so v68.5.39 could only qualify the tail rather than compute it.

  It now returns `podEndMs`/`podSeconds`, `streamInfo` carries `AdPodEndAt` (57 fields vaft), and the tail is measured against the pod's declared end, falling back to the old marked-ads end when Twitch gives no pod length. The number checks out against the field log that started this: a 3-ad pod would declare 90s, and that break ran **88.0s**.

  **This is not the `podLength * 30` that v68.5.33 removed** — that 30 was invented by us, this is Twitch's own figure. It requires `POD-POSITION="0"`, since the pod's start is that ad's `START-DATE`, and deriving it from a later position would mean assuming a per-ad length, which is exactly what v68.5.33 took out. Only position 0 has ever been observed marked, so that case yields no pod end rather than a guess. `FILLED` likely means the filled portion of the pod, so it need not equal `POD-LENGTH × 30`; both captures carry 30s ads, so n=2 cannot distinguish those readings.

### Changed
- The tail line now reads `ended 138.0s before declared pod end (detected 154.0s before it; 1 of 5 ads marked; the marked ads alone would have read 18.2s before)`, and on a one-ad pod simply `(detected 24.0s before it; 1 of 1 ads marked)`. It is built from **one** reference end feeding both the tail and the detect figure.

  The first cut built the marked-ads note and then **overwrote** it in the pod branch, silently dropping `(detected Xs before it)` on every break that had a pod end — and that figure is the reason `AdBreakStartedAt` cannot be compared against a declared length, so losing it costs more than the tail. It also computed two values and threw them away. Found on re-review by reading the control flow rather than the output. The contrast clause appears **only** when fewer ads were marked than the pod declares: on a one-ad pod the marked-ads end *is* the pod end, and the first cut printed `(1 of 1 ads marked; ... which is why that number alone misleads)`, which is false. That cut also printed a raw negative (`the marked-ads end was -14.2s back`) — the third time this file has needed the phrase-the-sign rule, and the second time the sibling went unchecked. Both were caught by rendering the line against the two real captures instead of reading the code.

### Tests
- The pod end is asserted against **both** real captures: `podSeconds` of 30 and 150, `podEndMs` equal to the position-0 `START-DATE` plus that, and the two ends differing by over 100s on the five-ad pod while agreeing within a second on the one-ad pod.
- Guards: a non-zero `POD-POSITION` yields no pod end, a missing `FILLED-DURATION` yields none while leaving the marked-ads end intact, and `POD-FILLED-DURATION` is asserted not to leak into the per-ad `seconds` sum — the existing `[,:]DURATION=` regex cannot match it, and that is now pinned rather than incidental.
- The tail **arithmetic** is pinned, not just its label. Swapping `AdPodEndAt` for `AdDeclaredEndAt` there would print `past declared pod end` over a number measured from the marked ads, and every other assertion passed with that swap in place until this was added.

493 assertions, up from 490.


## v68.5.41 (2026-12-02)

### Fixed
- **The capture leaked the viewer's IP, serving id, video session id and two signed URL blobs.** Twitch's master playlist moved from a single `#EXT-X-TWITCH-INFO` line of `NAME="value"` attributes to one `#EXT-X-SESSION-DATA:DATA-ID="NAME",VALUE="..."` line per field. Every rule in `redactPlaylistForCapture` keys on `NAME="value"`, so none of them matched the new form: a master captured on 2026-12-01 carried `USER-IP`, `SERVING-ID`, `VIDEO-SESSION-ID` and the two ~1KB base64 `C`/`E` values (encoded signed URLs) **in full**.

  A capture exists to be pasted into a public issue, so this is the one class of defect in that path that matters most. It is now redacted by a `DATA-ID`-keyed rule, plus a dotted-quad backstop that neutralises an address in any attribute at all — Twitch has moved this field once, and a rule that does not depend on the shape of the surrounding attribute is worth having. Benign `DATA-ID`s are kept on purpose (`NODE`, `CLUSTER`, `ORIGIN`, `USER-COUNTRY`, the timing fields): they are what make a captured master diagnosable, and the backstop is narrow enough to leave `mp4a.40.2`, `1796164630.92` and `#EXTINF:2.000` alone.

  The in-page flag never reached this, because it cannot see the master at all. `tools/fixture-from-polls.js` can, which is how it surfaced — on the first real master anyone has captured.

### Added
- **`tests/fixtures/midroll-stitched-ad-2026-12-01.json`** — a real **midroll**, captured from `twitch.tv/aspen` over CDP in an anonymous session. 3 clean lead-in polls then 6 ad-laden, `MEDIA-SEQUENCE` advancing 8426-8434 contiguously (the preroll fixture is pinned at 0), segments 14→17, `maxPollGapMs` 2000, and a master in the new format.

  Its value is the pod: **`POD-LENGTH="5"` with exactly one stitched-ad DATERANGE ever marked** (`POD-POSITION="0"`, `DURATION=30.235`), which never catches up across the break. That is precisely the shape behind the field report that drove v68.5.39's `only N of M pod ads ever marked`, and it had no real input until now. It also carries `#EXT-X-TWITCH-PREFETCH` and `#EXT-X-TWITCH-LIVE-SEQUENCE`, in no other fixture.

  It documents an open question rather than settling it: the per-poll declared-end refresh never saw ads 2-5 over the whole break, and whether Twitch withholds them or we read them wrongly is still unanswered.

### Changed
- `AdSignifiers`' CLASS-anchored entries: the attribute-order finding is now confirmed on **independent** data. This capture carries 7060 DATERANGE lines across eight classes — including `twitch-maf-ad`, which no capture had before — and **all 7060 put `ID` first**. The `twitch-maf-ad` half was an inference from one session; it is now observed.

### Tests
- Redaction is asserted against **unredacted** SESSION-DATA input, not against the committed fixture. The first version of these tests asserted over the fixture and passed with both new rules deleted, because the file on disk is already clean — the fifth harness defect of that shape in this file. Both rules are now mutation-confirmed, and the structured rule is distinguished from the backstop by asserting values that are not address-shaped.
- The committed midroll fixture is asserted to contain no address but `0.0.0.0`, no signed query, and `REDACTED` for the session identifiers; and separately that the master keeps `NODE`, `CLUSTER`, `ORIGIN`, `USER-COUNTRY`, `TRANSCODEMODE`, its variant list and `CODECS`.
- Five checks over the new fixture: the five-ad pod disclosing one ad with a union of one across the break, the never-before-captured tags, contiguous `MEDIA-SEQUENCE`, and the strip path leaking no ad media.

490 assertions, up from 483.


### Fixed (documentation and tests only)
- **Two of the five `AdSignifiers` do not match any Twitch output we have captured**, found while running the new tool over a playlist carrying every exotic tag and noticing `twitch-maf-ad` was absent from the reported signifiers. `EXT-X-DATERANGE:CLASS="twitch-maf-ad"` and `EXT-X-DATERANGE:CLASS="twitch-trigger"` anchor `CLASS=` directly to `EXT-X-DATERANGE:`, and Twitch emits `ID=` first — in 44 of 44 DATERANGE lines across the fixture's six polls and its master, over six distinct CLASS values. The bare `stitched-ad` and `twitch-stitched` substrings have been doing all the work, which is why nothing ever looked wrong.

  The direct proof is `twitch-trigger`: the fixture carries one and it is not among the matched signifiers. `twitch-maf-ad` is an inference from the same attribute order — no capture has ever contained a maf-ad line, which is itself one of the gaps `DEBUG.md` lists. And it is one session's output; HLS does not mandate attribute order.

  **Deliberately not fixed by loosening the pattern.** Field logs already record `twitch-maf-ad` markers persisting for minutes and appearing *outside* ad breaks; a signifier matching them would make `hasAdTags` true almost permanently, and vaft would behave as though a break never ended — constant backup swapping and reloads. `twitch-trigger` is simply unmeasured outside a break. Both need field evidence first, so the dead state is now asserted to **stay** dead, the reasoning lives in the test and in CLAUDE.md, and the test names what to read if it ever starts failing.

  Marker *removal* is unaffected and now has its own assertion: `removeClientSideAdSlotMarkers` tests each line for the class independently of attribute order, so stripping works on real input. Only detection is dead.

### Added
- **`tools/fixture-from-polls.js`** — builds a `tests/fixtures/*.json` from media playlists saved out of DevTools, either as raw `.m3u8` files in playlist order or straight from a HAR export. A fixture no longer depends on the in-page `twitchAdSolutions_capturePlaylists` flag working, which matters because when that flag captures nothing there is no fixture *and* no diagnosis — the state a field report has been stuck in since v68.5.36.

  It runs the **shipped** worker functions (`redactPlaylistForCapture`, `stripAdSegments`, `capturePostPoll`, `hasAdTags`, `getMatchedAdSignifiers`, `removeClientSideAdSlotMarkers`) pulled out of `vaft.user.js` by `tests/extract.js` with `postMessage` stubbed, exactly as `test-shipped.js` does. Redaction, leak counting and the `expect` block are therefore identical to the in-page path by construction rather than by reimplementation. A second copy of the redaction rules is the one thing this tool must never contain — a capture exists to be pasted into a public issue — and a test fails on `REDACTED`, `USER-IP` or a copied signifier appearing in its source.

  Verified by rebuilding `preroll-stitched-ad-2026-11-08.json` from its own playlists: same `expect` block, and byte-identical `mediaPolls`, so redaction is idempotent on an already-redacted capture.

  Two limits, both stated rather than papered over: it reconstructs the **strip** path, so a break served from a committed backup will not look as it did live; and raw files carry no timestamps, so `maxPollGapMs` is `null` — unknown, not `0`. A HAR carries them and gets a real figure.

  It also supplies the one input no capture has ever had: the **master** playlist. That is the `usher.ttvnw.net` response carrying `#EXT-X-STREAM-INF`, and it is what `getStreamUrlForResolution`, the codec-family tiering and the `VIDEO`-group name matching read — the paths where a bad pick splices codecs into Twitch error 4000. The in-page flag cannot see it, because usher is fetched before the worker's m3u8 hook is in play, which is why those three functions have never had real input. A HAR contains it, so `--har` finds it unaided; `--master` overrides or supplies one beside raw poll files.

  A session can fetch several masters, so the tool takes the last one at or before the first poll — one fetched afterwards never served these polls — and says on stderr when there was more than one. With no master the field is omitted rather than written empty, and the tool says those three functions cannot be exercised without one. Redaction was checked against a real master before trusting it: `RESOLUTION`, `CODECS`, `FRAME-RATE`, `VIDEO` and the media group names all survive, while the session identifiers and signed variant URLs do not. With `--master` the **whole** bundled fixture is reproducible from its own inputs — `expect`, `mediaPolls` and `master`, all byte-identical.

### Tests
- Eleven checks over the tool: the full fixture rebuild including the master, idempotent redaction, master redaction preserving the selection attributes, the master omitted rather than emptied, master/media playlist discrimination, argument validation, `null` rather than `0` for an unmeasured gap, and HAR parsing (base64 bodies, timestamp ordering, segments excluded, and the right master chosen from three).
- Mutation-confirmed on six: adding redaction text to the tool, reporting `0` for an unknown gap, accepting master playlists as polls, picking the first master rather than the last before the first poll, emitting an empty master, and skipping master redaction all fail the suite.
- The no-copied-rules guard is strict enough to fire on a comment naming the redacted attributes, and did. The comment was reworded rather than the guard relaxed: the failure mode it guards is a session identifier reaching a public issue.

Two more found on re-review, both in input handling:

- **The HAR prefilter matched on the URL only**, so a playlist served from a path without `.m3u8` was dropped before its body was ever looked at — and the master, the hardest input to obtain and the one the in-page flag can never give us, is exactly what would go missing. It now also accepts `content.mimeType` matching `mpegurl`. The prefilter cannot simply be removed: a HAR holding base64 video segments would mean decoding hundreds of megabytes to test each body for `#EXTINF:`.
- **`capturedAt` recorded the date the tool ran, not the date of the capture.** Build a fixture a week after capturing it and the fixture claimed the wrong day — and the bundled fixture's own filename shows this field is meant to be the capture date. A HAR timestamps its entries, so it now dates from the first poll, falling back to today only for raw files, which carry no timestamp.

Three more found on re-review, two of them in the tool's own plumbing rather than its logic:

- **Output was silently truncated through a pipe.** `process.exit()` discards unflushed asynchronous writes, so a fixture larger than the 64KB pipe buffer — which is any real break — came out cut off mid-JSON **with exit code 0**. `node tools/... > file` hid it completely, because file writes are synchronous; `| jq` or a pipe into anything else produced a corrupt fixture and no error. Measured at exactly 65536 bytes of a 129246-byte fixture. Now sets `process.exitCode` and lets Node flush.

  The first test written for this **passed with the bug present**: `execFileSync` drains its pipe synchronously, so the write never blocks. The guard that actually bites is a source assertion; the functional check uses a real shell pipeline and is kept for what it does prove, not relied on. Three harness defects of this kind are already recorded above — this is the fourth, and the lesson holds: a green test is a claim to be tested.

- **An oversized HAR failed with an opaque V8 string-length error.** A HAR is read whole and parsed, so it is bounded at ~537MB, and ten minutes of waiting for a midroll at source quality exceeds that — the exact workflow `DEBUG.md` recommends. It is now refused with the size, the ceiling, and the two remedies (clear the Network panel at the start of the break; or save the playlist responses and pass them as files with `--master`, which has no limit). Just over half the ceiling it warns instead, since parsing needs roughly three times the file size.

- The no-copied-rules guard fired on a comment again, this time on one containing the literal call it forbids. Reworded again rather than relaxed, and the comment now says why it cannot spell the call out.

482 assertions, up from 464. Tool timings: 0.03s for 80 polls, 0.12s and 216MB peak for a 79MB HAR.

## v68.5.40 (2026-12-02)

### Fixed
- **A non-contiguous capture was presented as a run of consecutive polls.** Every captured poll already carried `at` (its wall-clock time), but `tasCaptureFixture()` dropped it and emitted only `mediaPolls`, so nothing in a committed fixture could show that polls were missing between two entries. That matters now that the CSAI arm exists: it covers a window of polls around each ad request, so a break whose ad requests are sparser than that window is captured in patches rather than as a run, and the 80-poll cap can truncate one mid-break besides. A fixture built from a gapped capture would assert a sequence that never happened — the fixture equivalent of a log line stating more than it knows.

  The fixture now reports `maxPollGapMs`. It is derived from `at`, deliberately **not** from the posted index `n`, which counts posted polls and is therefore contiguous by construction and can never reveal a hole. Polls are ~2s apart, so anything much above that is a gap; `DEBUG.md` says to check it first.

  The capture window itself is left alone. Whether a real CSAI break's ad requests are sparse enough to leave holes is now measurable instead of guessed at, which is the same order the tail measurement followed — measure, then change control flow if the measurement says to.

### Tests
- Asserts each posted poll carries a numeric `at`, that the fixture reports the gap, and that the gap is computed from the timestamps. Mutation-confirmed: computing it from `n` instead fails.

464 assertions.

## v68.5.39 (2026-12-02)

### Fixed
- **The post-break tail said more than it knew when a pod was only partly marked.** Twitch discloses a pod's stitched-ad DATERANGEs one ad at a time, and the per-poll refresh raises `AdDeclaredEndAt` as later ones appear. When they never appear, the declared end covers only the marked ads, and the tail measured past it is mostly the pod's remaining ads rather than an overrun on our side — but the log printed the bare number either way.

  Field case (channel `aspen`, 2026-12-02): `pod: 3 ad(s), 30.2s declared (1 marked in window)` followed by `tail: 34.0s past declared ad end (detected 55.7s before it)` on an 88.0s break. The arithmetic closes — 55.7 + 34.0 = 89.7s from detection to break end against 88.0s measured — and 88s is about 3 × 30s, so the pod ran its declared length and the "tail" was the two ads that were never marked. A `START-DATE` 25.5s in the *future* at detection also rules out the competing explanation, a DATERANGE lingering from an earlier break, which would sit in the past.

  The tail line now carries `only N of M pod ads ever marked, so that end is part of the pod, not all of it` whenever fewer ads were disclosed across the break than the pod declares. That also surfaces a more interesting fact the old line hid: the refresh never caught the pod's later ads at all, which is precisely what it was added to do. Worth looking into separately; this change makes it visible rather than guessing at it.

### Changed
- `createStreamInfo` gains `AdDeclaredStarts` (56 fields vaft), a `Set` of the distinct stitched-ad `START-DATE` values disclosed across the break, and `getDeclaredAdWindow` now returns `starts` alongside `seconds`/`ads`/`endMs`.

  **It has to be a union across polls, not a per-window count.** `ads` counts one window, and Twitch surfaces one ad per poll — the very reason the declared end is refreshed — so a healthy three-ad pod reports `ads === 1` on every poll. The first cut of this change stored the maximum of those counts and would have printed `only 1 of 3 pod ads ever marked` on every correctly tracked multi-ad pod: a false alarm on the healthy path, worse than the bare number it replaced. Caught in review before release, never shipped.

### Tests
- Three polls of one ad each, asserting the union sees all three — the case that distinguishes a cumulative metric from a per-window one. Plus a repeated `START-DATE` counting once, and an ad with no `START-DATE` contributing no identity and not moving the declared end.
- The teardown clear is asserted to come **after** the tail log reads the set, since clearing first would make the qualification silently never fire.
- A new guard fails on any `createStreamInfo` field line carrying two `//` markers. Adding this field originally split `AdDetectEdgeAt`'s trailing comment off its own line and glued it to the new one, because the anchor matched only the field's prefix — and `grep -c` said one match for exactly that reason.
- The qualification is asserted to be conditional as well as present — printing it unconditionally would be the same defect in the other direction, claiming a partial pod on a fully marked one. Both that and a revert of the union to a per-window max were confirmed to fail the suite.

`AdDeclaredStarts` is cleared in the break teardown beside `SpoofedAdIds`, matching the other per-break sets, so nothing is retained between breaks. The per-poll cost is one `Set.add` of a short string on ad-laden polls only; the strip hot path is untouched and benchmarks at 8.91µs per poll, 1.32x the upstream baseline.

463 assertions. No control flow changed: the tail remains reported, not acted on.

## v68.5.38 (2026-12-02)

### Fixed
- **A CSAI-only ad break captured nothing at all, silently.** `capturePlaylistPoll` could only start a capture from `hasAdTags(rawText)`, which sees SSAI markers in the m3u8. A CSAI break is delivered from `edge.ads.twitch.tv` and leaves the playlist clean, so every poll of one took the idle branch into the ring, nothing was ever posted, `window.__tasCapture` was never created and `tasCaptureFixture()` returned `null` — with the flag correctly set, nothing thrown, and so nothing for v68.5.37's new failure reporting to report. This was the fault behind the `null` that v68.5.36 and v68.5.37 both failed to find: the capture was working exactly as written, and what was written could not see the break type that now dominates.

  The main thread does see those ad requests, in `countCsaiRequest`, so it now arms the capture from there with an `ArmCapture` message. The arm reuses the existing trailing window rather than adding a second mechanism: the next poll flushes the clean ring as lead-in context and posting continues until the window runs out, and each further CSAI request re-arms it, so a long pod stays covered without the main thread tracking break state it cannot see. It is rate-limited to one message per 5s because a pod is a burst of requests, and sits **before** the once-per-10 log dedupe — the first request of a break is precisely the one that has to arm.
- **The clean lead-in context was gated on the wrong condition.** The ring flushed only `if (hasAds && CaptureRecentClean.length > 0)`, so a CSAI-armed capture would have lost the pre-break polls that make a capture diagnosable. The ring is only ever non-empty on the transition from idle to posting, so dropping `hasAds` from the test is equivalent for SSAI and correct for both.

### Changed
- `tasCaptureFixture()` records `trigger: 'ssai' | 'csai'`. A fixture with no ad-laden poll can only have come from the CSAI arm, and without the label it reads as a broken capture rather than a record of what the player was served while an unblockable ad ran. Such a fixture cannot drive the strip path — there is nothing to strip.

### Tests
- **The worker-blob closure check never looked at the blob's own inline body.** It seeded the search from the `${fn.toString()}` list and walked calls *inside* those functions, so a top-level function called from the injected assignments, the `message` handler or the trailing `eval` was unguarded. Deleting `armCaptureForCsai`'s blob entry left all 455 assertions green — the v68.5.34 failure exactly, in the one place still unchecked. The check now scans the inline body as well, and both that deletion and a revert of the ring-flush fix were confirmed to fail the suite.
- Behavioural coverage for the CSAI path in a real worker scope: an armed capture flushes lead-in context, posts, and goes quiet again; the arm is inert while the flag is off; and the main-thread-to-worker wiring is asserted, including that the arm precedes the log dedupe.

458 assertions, up from 455.

## v68.5.37 (2026-12-02)

### Fixed
- **Capture failures are no longer swallowed.** The call site was `try { capturePlaylistPoll(...) } catch {}`, which is precisely how v68.5.35's missing worker-blob entry stayed invisible: it threw `ReferenceError` on every poll and the only symptom was `Nothing captured`, with nothing to suggest anything had gone wrong. It now reports the error once per session and says the rest of the script is unaffected.
- **A capture flag set to the wrong value is reported.** `=== 'true'` is the right comparison, but silently ignoring any other value costs the user a whole ad break and tells them nothing. If the key exists and is not exactly `true`, the script now says so and names the usual cause.

Both are hardening found while diagnosing a report of `tasCaptureFixture()` returning `null` with the flag correctly set on v68.5.36. Neither is a diagnosis of that: the path reads correct end to end — flag read before the `Config:` log, which the field logs show preceding `Worker intercepted`; `CapturePlaylists = ${CapturePlaylists};` injected at the blob; all five capture functions serialized as of v68.5.36 — and the fault has not been located yet. `window.CapturePlaylists` in the console splits it: `true` means the main thread read the flag and the fault is worker-side.

**Superseded by v68.5.38**, which found it: the capture could only be triggered by ad markers in the m3u8, and the break in question was CSAI, which has none. The path was correct end to end; the trigger was blind to the break type. `window.CapturePlaylists` would have read `true` and sent the search to the worker, where nothing was wrong either.

## v68.5.36 (2026-12-02)

### Fixed
- **v68.5.34 broke playback on any ad break. Five functions were called from worker scope without being serialized into the worker blob.** `getDeclaredAdWindow` and `getPlaylistEdgeMs` (v68.5.34) plus `redactPlaylistForCapture`, `capturePlaylistPoll` and `capturePostPoll` (v68.5.32/35) were all absent from the blob's `${fn.toString()}` list while being called from inside `processM3U8`.

  The failure is exactly what the rule at the top of CLAUDE.md warns about, and it is severe: `getDeclaredAdWindow` is called at the ad-detect site **before** the `Ad detected` log, so the first ad-laden poll threw `ReferenceError` inside the worker, `processM3U8` died, the player received no playlist, and the user got a loading screen followed by Twitch error **#2000 (network error)**. The `IVS WASM worker error: RuntimeError` traps in the field log were **downstream of our own broken fetch hook**, not Amazon-side instability — a diagnosis this changelog got backwards across three separate replies before the reporter said plainly that v68.5.33 was fine and v68.5.34 was not.

  The v68.5.32/35 capture functions had the same defect, latent: they are only called when `twitchAdSolutions_capturePlaylists` is on, so nobody reached them.

### Tests
- **Why this slipped through, precisely.** `getDeclaredAdWindow` and `getPlaylistEdgeMs` both had behavioural tests, and those evaluate an extracted function in a bare scope — which is why a stray *variable* read would have been caught instantly (a mutation adding one fails three tests with `isActivelyStrippingAds is not defined`, the real error shape). What had no test was the **caller**: `processM3U8`, the one function in the worker path that this suite has never covered, as CLAUDE.md already noted. A missing callee is invisible until the code path runs, and nothing ran it.
- **Worker-blob closure.** Nothing caught this: acorn parses the file happily because the identifiers are syntactically valid, and `test-shipped.js` builds its own scopes from explicit `extractFunction` lists, so it never inspected what the blob actually contains. The suite now computes the transitive closure — for every function in the blob's list, any identifier it calls that is also a top-level function in the file must itself be in that list. Removing either `getDeclaredAdWindow` or `redactPlaylistForCapture` from the list reproduces the shipped bug and fails. It is breadth-first, so one run names every missing link rather than one per iteration, and it runs for all four vaft files and all three video-swap-new files.
- **The blob now gets evaluated.** Two further guards on the same rule: the blob's function set is concatenated and evaluated, proving it is valid as a unit with every name resolving (listing a function that does not exist fails it), and no serialized function may read a top-level `const` or `let` — the other half of the CLAUDE.md rule, which the closure check cannot see. That second guard currently passes everywhere, so the variable half of the rule is not being violated today.

## v68.5.35 (2026-12-01)

### Fixed
- **Playlist capture kept the wrong 40 polls.** v68.5.32 capped the first 40 polls from page load — about 80 seconds of clean pre-break playlist — and then stopped. A midroll arriving minutes later was never captured, which is the single case the flag was built for. Found by being asked the obvious operational question: *when* do I run the dump? The only honest answer was "within 80 seconds of reloading", which is no answer.

  Retention is now keyed on the **break**, not on page load: the last few clean polls are held in a ring and flushed as lead-in context when a break starts, every ad-laden poll is posted, and posting continues for a few polls afterwards so the break's end and the clean transition are captured too. Nothing is posted while the stream is clean, so the structured-clone cost lands around breaks rather than continuously. The cap rose 40 → 80 posted polls and now bounds a long break rather than the session.

  Enable it whenever; dump any time after the break finishes.

- **The variant URL was being discarded.** `capturePlaylistPoll(url, …)` declared `url` and never used it, while the reference fixture carries exactly that as `variantUrl` — provenance for which rendition a capture came from. It is now carried through and redacted like everything else, since it is a signed URL. A mutation that posts it unredacted fails.
- **Documented that the master playlist is not captured.** A fixture built this way holds media playlists only, so it cannot exercise `getStreamUrlForResolution`, the codec-family tiering or the `VIDEO`-group name matching — all of which still have no real-world input. `DEBUG.md` says how to add a `master` field by hand, and `tasCaptureFixture()` carries a comment where the field would go rather than silently omitting it.

### Tests
- Four assertions on the retention rule itself, which no amount of source inspection would have caught: 200 idle polls must post nothing, a break must flush clean context then post its ad polls, capture must go quiet a few polls after the break, and a 500-poll break must still respect the cap. All mutation-checked — restoring the count-from-load behaviour, removing the context flush, or never going quiet each fail.

## v68.5.34 (2026-12-01)

### Added
- **The post-ad tail is now measured, not guessed.** Twitch declares `START-DATE` and `DURATION` on each stitched-ad DATERANGE, so the ads' real end is knowable. The break-end log now reports how far past it we went on treating the stream as ad-laden: `tail: 9.4s past declared ad end (detected 25.2s before it)`.

  This is deliberately **a measurement and not a control input.** Ending a break on a computed timestamp would re-open the premature-ad-end failure the 3-consecutive-clean-polls rule exists to prevent — that threshold was raised 1 → 2 → 3 precisely because Twitch serves clean playlists mid-break — and it would do so on the strength of an unverified guess about *why* the tail is as long as it is. Measure first.

  Three things had to be got right, and two of them invalidated earlier reasoning:
  - **`duration` and `DURATION` do not share an origin.** `AdBreakStartedAt` is `Date.now()` at *detection*, and detection lags the ad's real start — by 5.06s in the captured fixture. So the "15.1s overshoot" computed from the v117 log by subtracting one from the other was wrong, and the tail is reported against the declared end instead.
  - **The clock has to come from the playlist.** This file already carries `getServerTimeFromM3u8` because client and server clocks disagree, so a tail computed with `Date.now()` would be skew noise. A test fails if `Date.now()` appears in the tail computation.
  - **`X-SERVER-TIME` is not a clock.** It is the pod's creation time and is *identical* in the first and last poll of the fixture. The leading edge comes from the last `#EXT-X-PROGRAM-DATE-TIME`, which advances exactly one segment per poll in the same time base as `START-DATE`. A test asserts both halves of that, including the staticness of `X-SERVER-TIME` the choice rests on.

  `getDeclaredAdWindow()` replaces the inline scan added in v68.5.33, so there is one implementation, and it keeps the declared end current across a multi-ad pod — later ads' DATERANGEs only appear on later polls.

  Re-review caught that refresh in the **wrong branch**: it had landed in the break-*teardown* block, after `IsShowingAd = false` and alongside the counter resets, where it could never see a pod's later ads and was overwritten by the next detect. It was dead code for its stated purpose. The cause was an anchor collision — `streamInfo.CleanPlaylistCount = 0;` appears twice, at 12-space indent in the per-poll ad-laden path and at 16-space in the teardown, and the patch matched the wrong one while still matching exactly once. The correct site is self-documenting: the block immediately after it reads *"Spoof ad-completion every ad-laden poll (not just break-start). Twitch discloses each ad's DATERANGE only as that ad starts, so multi-ad pods surface one ad per poll."*

  **Every test passed the whole time it was misplaced**, because nothing about the refresh's text was wrong — only where it sat. There is now an assertion on placement (it must precede both the tail measurement and the teardown, and be gated on an active break), and moving it back into the teardown fails it.

### Fixed (found verifying the above)
- **A break that ends *before* the declared ad end now says so**, instead of printing `tail: -14.2s past declared ad end` and leaving the reader to work out the sign. It happens for real — Twitch truncating a pod, or the no-live-segments escape — and running the arithmetic end-to-end against the fixture is what surfaced it, since that capture stops mid-break and produced exactly that negative reading.
- **Both sides of the subtraction handle their sign.** The fix above was applied to the tail and *not* to the detection offset two lines below it, which would have printed `(detected -3.0s before it)` when detection landed after the declared end — a DATERANGE lingering from an earlier ad, or a late first ad-laden poll. It now says "after". Fixing one of a pair and leaving its twin adjacent happened three times in this change alone; both lines are now asserted.
- **CLAUDE.md's `createStreamInfo` field counts were wrong** — it claimed 51 vaft and 34 video-swap-new; the real figures are 55 and 35, and the video-swap-new number had already drifted before today. An unenforced number in documentation rots, so `test-shipped.js` now parses those counts out of CLAUDE.md and asserts them against the shipped functions. Adding a field fails the test until the line is updated, and both directions are mutation-checked.

### Tests
- Thirteen assertions, all mutation-checked: reading `X-SERVER-TIME` as the clock, computing the tail from `Date.now()`, taking the last declared end rather than the furthest, and widening the line guard to every `#EXT-X-DATERANGE` each fail. The tests now **call** the extracted helpers rather than scraping the guard string and regex out of the source with regexes of their own — the old form worked but tested archaeology, and it broke loudly the moment the code moved into a function, which is the right failure.
- Both helpers are asserted byte-identical across all four vaft files.

## v68.5.33 (2026-12-01)

### Fixed
- **The ad-detected log reported a fabricated duration.** It printed `podLength * 30` as `~90s expected`, which reads like ground truth but is arithmetic on an assumption — Twitch ads are commonly 15s or 20s. Every "the break ran longer than expected" reading taken from a field log today was therefore meaningless, including several I quoted.

  Twitch declares the real figure on the stitched-ad DATERANGE (`CLASS="twitch-stitched-ad",…,DURATION=30.235`), which the captured fixture carries, so the log now reports that. Only the ads stitched so far carry a DATERANGE, so it reads "30.2s declared" (and "for N so far" when fewer than the pod length), never a projected total. With no DATERANGE present it says so rather than guessing.

  Found by re-reading the v117 log against the fixture adopted earlier the same day — the real duration was sitting one attribute away from the number being invented.

  Re-review then caught the same defect in the first version of this fix: it qualified the figure only when *fewer* ads were marked than the pod declared. A media-playlist window can still carry the previous break's stitched-ad DATERANGE, likely on back-to-back breaks, and summing that produced an unqualified inflated total — `podLength * 30` wearing different clothes. It now qualifies on any mismatch, in either direction. Also switched `isFinite` to `Number.isFinite` to match the convention used elsewhere in the file, and documented why the regex is anchored `[,:]DURATION=`: it keeps HLS's own `PLANNED-DURATION=` out, which would otherwise report a scheduled window as the ad's length. Both are asserted.
- **"Clearing backup without player action" announced the opposite of what followed.** On a CSAI-only break with a committed backup, that line printed and then a hard reload fired on the next statement. The reload is correct (a committed backup leaves mixed-source segments in the MediaSource buffer, so the flush is needed even with nothing stripped) — the log was not. It now says `reload follows (backup was committed)` in that case and keeps the original wording for the genuine no-action case.

### Tests
- Three assertions, mutation-checked. The duration one computes the sum using **the line guard and the regex pulled out of the shipped source**, not restated copies, and asserts it against the real capture — 30.235s, the ad alone. A first attempt asserted only that the source contained the guard string, and a mutation widening it from `CLASS="twitch-stitched-ad"` to every `#EXT-X-DATERANGE` passed that while silently summing the 2s quartile markers into the ad's length. The behavioural form catches it.

## v68.5.32 (2026-12-01)

### Added
- **Playlist capture, so fixtures are renewable instead of borrowed** — `twitchAdSolutions_capturePlaylists=true`, off by default and inert when off. The worker posts up to 40 media playlists (raw and processed, plus the leaked-segment count and the matched signifiers) to `window.__tasCapture`, and `window.tasCaptureFixture()` shapes them into a `tests/fixtures/` entry. `DEBUG.md` has the procedure.

  This existed nowhere before: the one real fixture in the suite was borrowed from unkarelian/rebound-twitch, and with no capture path it could neither be refreshed when Twitch changes playlist shape nor extended to the shapes that have **no** real-world coverage at all — a midroll, a CSAI-only break, a mixed live/ad playlist, and anything carrying `#EXT-X-PART`, `#EXT-X-PRELOAD-HINT` or `#EXT-X-TWITCH-PREFETCH`, all three of which the strip path handles.

  **The redaction is the point, and it runs in the worker before anything leaves it.** A capture exists to be pasted into a public issue, so redacting at the point of capture rather than in the instructions is the difference between a tool and a credential leak. `USER-IP` is zeroed; `X-TV-TWITCH-SESSIONID`, the ad RADS token, ad session id, click beacon id, `SERVING-ID`, `VIDEO-SESSION-ID`, `C=` and `E=` become `REDACTED`; query strings are dropped whole (that is where the signature lives); any path segment over 32 characters becomes a stable `R<hash>` token keeping its extension, so a capture still reads as a sequence while carrying no opaque identifiers. Host and path shape survive, since that is what makes a capture diagnosable. Rules follow rebound-twitch's `monitor/lib/redact.js`; the hash is FNV-1a rather than SHA-256 because the worker has no synchronous digest, and it is de-identification, not secrecy.

  `capturePlaylistPoll` computes `leakedAdSegments` the same way `test-shipped.js` asserts it — a non-live output segment whose URL is not in `AdSegmentCache` — so a captured `expect` block means the same thing as the test that will consume it.

  Seven assertions, all mutation-checked: removing the redaction, keeping query strings, dropping the `USER-IP` rule, making the token unstable, and defaulting the flag to on each fail. `capturePlaylistPoll` is additionally evaluated with **only** the bindings `declareOptions` provides, so an outer-scope reference fails here rather than as a `ReferenceError` at playlist time.

  The generated `expect` records what the run actually did, not what it should have done — `DEBUG.md` says to review it before committing, since otherwise a bug gets locked in as the expectation.

### Corrected
- **`expect.leakedAdSegments` does not contradict our retention design — that claim was wrong.** The previous entry and CLAUDE.md both said the fixture's own criterion was unusable because our strip path deliberately keeps ad lines in the playlist. Reading how upstream actually computes it settles it the other way: they count non-live output segments whose URL is **not** in `AdSegmentCache`, precisely because strip mode keeps the lines and the worker's fetch hook serves `BLANK_MP4` for cached URLs. Their own comment says so.

  So it is not only compatible, it is the better assertion: it answers the end-to-end question — would the player actually fetch and decode real ad media? — where the component assertions only check that each ad URL was cached and each line retained. It is now asserted per poll against `fx.expect.leakedAdSegments`, and a mutation that caches only some ad segments fails three assertions.

  Verified rather than argued, after being wrong about it once: the loop is not vacuous (it examines all 39 non-live segments across the six polls and finds none uncached, and the partial-caching mutation makes it fail naming the specific poll), and its three conditions match upstream's expression term for term.

  That check also caught a flaw of a different kind in the new tests: they hardcoded `['/adsquared/', '/_404/', '/processing']` where upstream reads `AdSegmentURLPatterns` from scope. Copying a constant is precisely what this suite exists not to do, and a new pattern would have left the copy stale and silent. `workerScope()` now exposes `urlPatterns` and both tests read it; a mutation adding a pattern that matches the capture's hosts is caught.

  Worth noting what produced the error: the fixture's `expect` key was read without reading the code that generates it, and "leaked" was assumed to mean "ad lines present in the output". The upstream instrumentation that computes it is twenty lines long and says exactly what it means.

### Tests
- **A real captured ad break now drives the strip path.** Every other strip test builds its playlists by hand — two tags and a segment. `tests/fixtures/preroll-stitched-ad-2026-11-08.json` is six consecutive media-playlist polls from an actual Twitch pre-roll (logged out, redacted; fixture from unkarelian/rebound-twitch, MIT, checked for credentials before adoption). It differs from the synthetic inputs in ways that matter:
  - **six DATERANGE classes at once**, four of which are *not* ad markers (`timestamp`, `twitch-session`, `twitch-stream-source`, `twitch-ad-quartile`)
  - `MEDIA-SEQUENCE` pinned at **0** while the window grows **4 → 9** segments across the polls — a pre-roll accumulating from the break's start rather than a sliding live window
  - ad segments served from `cloudfront.hls.ttvnw.net`, matching **none** of `AdSegmentURLPatterns`

  The strongest assertion is the discrimination one, which no synthetic playlist here could make: the capture's own non-ad DATERANGE lines, verbatim, with the two ad markers removed, must **not** read as an ad break. A signifier loose enough to match `twitch-session` or `twitch-stream-source` would mark every live stream as an ad break — the PR #120 false-positive class — and a mutation adding `'twitch-s'` to `AdSignifiers` fails four assertions. Also pinned: that ad lines are **retained** in the output, which is deliberate (the worker's fetch hook serves `BLANK_MP4` for cached URLs; removing them would renumber the playlist under the player). A mutation blanking them fails two.

  The fixture's own `expect.leakedAdSegments: 0` **is** used, and is the strongest assertion of the set — see the correction in the next entry; an earlier version of this note claimed otherwise and was wrong.

  Two things this does not do, worth stating: it is not a browser test, and it is a **frozen snapshot**. If Twitch changes playlist shape this keeps passing against November 2026 — green means "still correct for the captured shape", not "correct today". That is the rot that left `benchmark.js` measuring a v51 function, so the capture date stays in the filename.

  Incidental finding from the capture: on this real break the URL patterns contributed **nothing** — detection rested entirely on the DATERANGE signifiers, which is now asserted rather than assumed.

### Field results
- **The fetch-hook hardening was capturing credentials the old hook missed.** `GQL headers captured — DeviceId: yes, Auth: yes` appears in the first v117 log and is **absent from both the v110 and v114 logs** of the same setup. That line is gated on *both* `GQLDeviceID` and `AuthorizationHeader` being set, so before v68.5.29 at least one was never captured — and `getAccessToken` sends `'Authorization': AuthorizationHeader` unconditionally, so every backup token request was going out with no usable auth. Twitch accepts unauthenticated `PlaybackAccessToken` requests, which is why backups worked and nothing looked broken.

  So the hardening quietly changed what the backup requests *are*: anonymous before, authenticated now. That is what the code always intended and matches what the page itself sends, but it is the variable that determines ad treatment, and it moves in both directions — an authenticated request reflects sub status, which can mean fewer ads, while also being more correlatable with the main session. **If ad behaviour shifts after v117, this is the change to suspect**, not the roll-type gate or the candidate list. `Client-Integrity` is still not captured (`Integrity: no`), and backups succeed without it.
- **`site-PS4` is 2/2 on prerolls.** Second observation (v117, channel `pgl`, pod of 1): probed first, `backup found in 801ms`, no `also has ads` line, no reorder, and it held a Source-tier backup for the full 45.3s. Both observations are on the same channel, so this confirms the mechanism twice over but says nothing yet about the breadth of twizen's 41/41-channel claim.

## v68.5.31 (2026-12-01)

### Fixed
- **The post-break wedge check hard-reloaded healthy streams in background tabs.** Chrome's background video-track optimisation disables the video track for a hidden MSE page after a few seconds: decode stops while audio and `currentTime` keep advancing. That is exactly the "audio running, video frozen" signature `_checkPostBreakWedge` hunts for, and the check had **no visibility condition at all** — the element still satisfied every precondition (`!paused`, `videoWidth > 0`, `readyState >= 2`). Six evidence ticks is roughly **11 seconds** at the hidden poll rate (600ms x3), after which it escalated to pause/play and then a hard reload. Backgrounding a tab for a few seconds after an ad break was enough.

  Hidden ticks are now skipped, and the frame baseline is dropped on the way out. The reset is not cosmetic: without it the first visible tick compares a whole hidden span of `currentTime` against zero decoded frames and manufactures full evidence immediately, so skipping alone would relocate the false positive rather than remove it. A pause needs no equivalent reset, because `currentTime` does not advance there. Picture-in-Picture still evaluates, since those frames really are being presented. The skip sits before the eval-budget decrement, so hidden ticks no longer burn the 40 evaluations.

  Found by reviewing xBandaku/TwitchAdSolutions, which fixed the same thing. **Together with the reload path this plausibly explains #270's "tab out too long and the stream turns black"** better than the background-resume theory: the wedge check fires on a hidden tab, we hard reload it, and a restarted live player in a hidden tab is left with no source until the page is visible again.
- **Drift correction fired twice a minute in background tabs.** The position-jump detector tested a fixed 5s delta with no visibility condition. Background timers stretch well past the 1800ms hidden poll, so ordinary playback cleared the threshold on every tick and the 30s rate-limit turned it into `playbackRate = 1.1` for up to 30 seconds at a time, indefinitely — audible for anyone leaving a stream playing in a background tab.

  Skipping while hidden turned out to be only half the fix, and the first version of this change shipped with the other half missing. `playerBufferState.position` is rewritten on every tick, so after a long hidden span the first *visible* tick compared the whole span against the 5s threshold and fired drift correction exactly once on return — the false positive moved rather than disappeared. That is the identical trap the wedge frame baseline needed a reset for, one function above, and it was not applied here until re-review. A `positionBaselineStale` flag now skips one comparison after any hidden span. The baseline cannot simply be zeroed instead: the stall detector at the top of the same tick compares against it.

  Fixed as a **visibility gate rather than by subtracting elapsed time**, which is how the same symptom was fixed upstream in that fork. The comment already at that site records that `state.position` jumps ~60s per ~12s on some channels *while visible*, so an elapsed-aware threshold would still fire; and it records that the 1.1x cannot move `state.position` at all. Whether the detector earns its place is a separate question from it misfiring when hidden.

  **This does not eliminate every hidden reload**, and it should not be read as doing so. The stall path reaches `doTwitchPlayerTask` independently, and while it cannot false-fire when hidden — `positionFrozen` requires both `state.position` and `video.currentTime` to be unchanged, and both keep advancing — a *genuine* stall while hidden still escalates to a reload with no visibility gate. That is not a false positive, so it is not a regression, but an Idle player will not recover until the tab is visible whereas a stalled one might have recovered on its own. The wedge false positives should be the common case; this is the uncommon one, and it is (B)'s territory.

  For completeness, the other tick-driven checks were swept for the same vulnerability and are safe: the wedge check was the only one reading *frame counts*. The in-ad gap seek and the loading-circle check both gate on `readyState < 3`, which stays high while hidden, and the testing freeze-reload watches `currentTime`, which keeps advancing.

### Not taken (yet)
- **Deferring reloads while the page is hidden** (the third change in that fork) is the right diagnosis of the Idle-player problem but the largest behavioural change — it queues reloads, replays the strongest pending one on `visibilitychange`, and delays the autoplay-to-Source quality restore until the tab is visible. Held back deliberately: the wedge fix removes the *spurious* hidden reloads, which should be the common case, so it is worth seeing whether #270's black screen stops before adding a reload queue. That fork's own history also replaced its first attempt (keep the existing player instance while hidden) one version later, so there is no point adopting the earlier shape.

### Tests
- **`tests/benchmark.js` now measures the shipped hot path.** It carried its own copy of `stripAdSegments` — 80 lines against the script's 204, with no `EXT-X-PRELOAD-HINT` handling, no recovery replay and no cache prune — and its header still said "ryanbr v51" while the script was at v116. Every number it printed described a function that had not existed for 65 versions. A benchmark measuring a stale copy is worse than none, because it answers confidently.

  It now loads the shipped functions through `extract.js`, using the same `workerScope()` that `test-shipped.js` uses; that helper moved into `extract.js` so there is one definition rather than two. The pixeltris side stays a frozen copy deliberately — upstream is archived, so it is a fixed baseline, not drift. Two assertions in `test-shipped.js` guard it: the benchmark must load through `extract.js` and must define exactly one `stripAdSegments` (the baseline), and `workerScope` must not be redefined.

  **Measured on the shipped code:** the full ad cycle (`hasAdTags` + `stripAdSegments`) runs at ~114k ops/s, i.e. **~8.8µs per m3u8 poll**, 1.37x slower than the pixeltris baseline. At a few polls a second that is tens of microseconds per second — roughly 0.004% of a core — and the gap buys the extra signifiers, URL patterns, caching and recovery segments. So there is nothing here worth optimising, which is now a measurement rather than an assumption. `parseAttributes` is at parity and ~1000x faster on null input, where the baseline throws.

## v68.5.30 (2026-12-01)

### Changed
- **Each GQL header is read once.** v68.5.29 substituted `init.headers['X']` with `gqlHeaders.get('X')` mechanically, and the surrounding code reads each header three times — free with plain-object indexing, but `Headers.get()` normalises the header name on every call. Hoisting each into a local takes vaft from 14 calls to 6 and video-swap-new from 8 to 4. No behaviour change, and the matching path is rare enough that the saving is nominal; the point is that three reads per header was a substitution artefact rather than a choice, and it read as careless.

## v68.5.29 (2026-12-01)

### Fixed
- **Hardened the window `fetch` hook's GQL detection** — ported from xBandaku/TwitchAdSolutions, with two further bugs found while porting. Four defects in the hook everything else depends on:

  - **It could throw into unrelated page code.** `init.headers['X-Device-Id']` was dereferenced without checking `init` existed, so any script calling `fetch(urlContaining_gql)` with no second argument got a `TypeError` thrown out of our replacement `fetch` — killing *their* request. The sibling body-rewrite line eleven lines below already had an `init &&` guard; the first dereference did not.
  - **Header reads assumed a plain object.** `init.headers` may be a `Headers` instance, or the headers may live on a `Request`, where `['X-Device-Id']` silently reads `undefined`. It worked only because Twitch happens to pass object literals today; the day that changes, no DeviceId or Authorization is captured and every backup token fetch fails. Now read through the `Headers` API.
  - **`url.includes('gql')` matched far too much.** Any URL carrying those three letters — `/assets/gql-polyfill.js`, `?ref=gql`, another service's GraphQL endpoint — and on a match we capture `Authorization` / `Client-Integrity` *and rewrite the body*. A third-party request could poison the credentials handed to the worker, whose token fetches would then fail and surface as "no backup found", nowhere near the cause. Now an exact `origin` + `pathname` match, rejecting embedded-credential URLs.
  - **`Request` and `URL` arguments bypassed the hook entirely**, since it gated on `typeof url === 'string'` — no header capture, no playerType spoof, no CSAI tally. All three forms are normalised once now, which also fixes the CSAI counter for those forms.

  Two of the four were found only because the tests are behavioural. The `init.body` crash was *pre-existing but unreachable* — the header read above it threw first, so fixing that exposed it. And the CSAI line exists in both the fetch and XHR hooks, so a blanket replacement would have broken XHR (which has no normalised URL in scope); it is anchored on the fetch hook's own guard instead.

  Refined on re-review, before any of it was pushed:
  - **The exact check cost a `new URL()` parse on every main-thread fetch**, where the old `url.includes('gql')` rejected most URLs with a cheap substring scan. A pre-filter regex restores that fast path without reintroducing looseness, since any URL whose origin is `https://gql.twitch.tv` must contain that host substring — a sound necessary condition. It is deliberately a **case-insensitive regex, not `.includes()`**: `new URL()` lowercases the host, so `https://GQL.TWITCH.TV/gql` has the matching origin while the raw string does not contain the lowercase literal, and a plain `.includes()` pre-filter would silently stop capturing headers. There is a test for exactly that, and it fails if the pre-filter is downgraded.
  - A redundant second `if (requestUrl)` merged away.
  - Documented that a `Request`'s body does not live on `init` and cannot be mutated in place, so `fetch(new Request(...))` carrying a PlaybackAccessToken has its headers captured but its playerType left alone. Rebuilding the Request would risk body/duplex/stream semantics for a form Twitch does not currently use.

### Tests
- **`check()` now rejects an async test body.** Eight new scenarios per script were written `async`, and `check()` calls `fn()` synchronously — so every assertion failure was swallowed as an unhandled rejection and **56 assertions passed unconditionally**. They only started failing once made synchronous, at which point they immediately caught the two bugs above. `check()` now throws if a body returns a promise, so this cannot recur silently.
- Eight behavioural scenarios per script (56 total) drive the real sliced hook against stubs: plain-object headers, `Headers` instance, absent `init`, a non-Twitch URL containing "gql", embedded credentials, a `Request` argument, the playerType rewrite, and a `URL` object through the CSAI path. Mutation-checked — restoring any of the three original behaviours fails 4-5 assertions.
- The v68.5.20 CSAI-before-block invariant test was anchored on the literal `shouldBlockVodAdRequest(typeof url`, so rewriting that call made its `indexOf` return -1 and the assertion vacuous. Re-anchored, and it now asserts the call is found at all.

### Field results
- **`site-PS4` confirmed on a preroll (2026-12-01, v114).** The candidate shipped in v68.5.23 on one external measurement with no local support; it now has its first. On channel `pgl`, reached by surfing onto an unfollowed channel, a preroll was detected and `site-PS4` was probed first and won outright — `backup found in 753ms`, no contamination line, no reorder, no fallthrough — holding a **Source-tier** backup for the break's 52.7s. Every midroll in the same session needed ~2.4-4.0s of probing across four contaminated Source types and ended on autoplay at 360p, so on a preroll the candidate is worth both the quality and roughly 3s.

  n=1, so this confirms the mechanism rather than twizen's 41/41 rate, and the claim remains fragile by construction: `platform: ps4` goes out from a browser carrying a web User-Agent, web `Client-ID` and web integrity token, so Twitch need only check that the platform claim agrees with the rest of the request. The removal criterion is unchanged.

## v68.5.28 (2026-12-01)

### Added
- **Post-reload resume, mitigating FFZ's compressor bug from our side** — FFZ's audio compressor replaces the `<video>` element on every `player.load()` without carrying playback intent, so the element *our* reload creates can land paused and sit there until the user clicks play. That is FrankerFaceZ/FrankerFaceZ#1855, opened against FFZ and never merged, so there is no upstream fix coming and the mitigation has to be ours. It is also the most likely cause of #245 on Firefox, where FFZ never installs its visibility hook at all.

  The `player.play()` immediately after `setSrc` cannot cover it — that runs before the replacement element exists. The existing post-reload block at 3000ms already re-resolves the element from the DOM for the unmute and the drift correction, so it finds whatever is actually mounted by then, FFZ's or Twitch's; it now also resumes it if it is paused.

  **Nothing else recovered this.** The buffer monitor's stall branch requires `!player.isPaused()`, so a paused player drops out of stall detection entirely rather than being caught late, and the loading-circle check only runs while actively stripping. Outside a strip loop a paused-after-reload player stayed paused indefinitely.

  Guarded on `userPauseIntent`, as the sibling unmute in the same block is: `weJustPaused` is armed across the reload, so the MSE-teardown pause Twitch dispatches during `setSrc` does not read as the user's. Placed before the drift correction so that acts on a playing element. Not FFZ-specific — any cause of a paused element after our own reload is picked up.

  The `play()` rejection is logged rather than swallowed: whether the browser *refused* the resume is the whole diagnostic for a "still paused after the break" report, and a silent catch loses the difference between "we never tried" and "we tried and were refused". Release logs it inline; the testing pair routes through `playPlayer()`, which already did. A test forbids a silent catch on this site.

  vaft only. video-swap-new triggers reloads too and FFZ's compressor will hit it the same way, but it has no `getPlayerVideoElement()`, no `playerBufferState` and so no pause-intent signal to guard with; adding all three to a script the README does not recommend is not worth it.

## v68.5.27 (2026-12-01)

### Fixed
- **Removed the never-played escape hatch added in v68.5.25** — it reintroduced #245 from our own code. That version let a confirmed-empty `played` range stand in for `sawHidden`, on the premise that "a video that has not rendered a frame cannot be one the user paused", to keep background-tab autoplay working on a tab that loaded hidden. The premise is false here: `setSrc({ isNewMediaPlayerInstance: true })` **replaces the `<video>` element** on every hard reload — our own comment at that call site says so — and FFZ's audio compressor replaces it on every `player.load()` (FrankerFaceZ/FrankerFaceZ#1855). A fresh element always has an empty `played` range, so the hatch resumed a user-paused video on the first tab switch after any hard reload, with no extension involved at all.

  Evidence of having seen this tab go hidden *while playing* is now the only licence for a resume. The cost is the speculative case the hatch was protecting: a tab that loaded hidden no longer gets an attempted `play()` on first focus. That attempt had no user gesture behind it and would mostly have been refused by autoplay policy, and nobody reported wanting it — where a resume after a hard reload while paused is a bug someone did report.

### Corrected
- **The FFZ mechanism claimed in v68.5.25 and v68.5.26 was asserted without being verified.** Having now read FFZ's source, the accurate picture:

  - FFZ *does* override the getter, in `installVisibilityHook()`: `Object.defineProperty(document, 'hidden', …)`. That is **instance-level**, which is exactly the case the `Document.prototype` descriptor sees past and exactly the case `document.__lookupGetter__('hidden')` fails at when FFZ installs first. So the hardening in v68.5.25 was necessary rather than theoretical — that part stands.
  - It does **not** always lie. The getter returns `false` only while PiP is active or the `player.force-visible` setting is on; otherwise it reports the real `visibilityState`.
  - `installVisibilityHook()` returns early unless `document.pictureInPictureEnabled` is set. Firefox does not implement the PiP Web API, so **on Firefox FFZ never installs the hook at all** — and the #245 reporter is on Firefox. The visibility getter was therefore *not* the cause of their bug.

  What most likely was: `wasVideoPlaying` defaulting to `true`, the handler resolving the player with `videos[0]` and so reading a side or chat ad element's paused state, and FFZ's compressor swapping the element underneath it. All three are fixed, and #245 should be resolved for them — but by those changes, not by the visibility hardening. PR #1855, which would have fixed the compressor half upstream, was never applied.

  The visibility work is still worth having: it is correct for Chromium users with PiP or force-visible enabled, and it revived the background-resume guard (#255), which those settings made unreachable. The claim that it fixed #245 was the overreach.

## v68.5.26 (2026-12-01)

### Fixed
- **One visibility reader for the whole script** — `isDocumentHidden()`, hoisted to module scope and used at every visibility-gated site. The #245 fix one version ago corrected the tab-focus handler but left four other sites reading `document.hidden` directly, and re-reading them turned up something worse than the handler bug:

  - **The testing scripts' background-resume guard (#255) was completely unreachable under FFZ.** Both of its gates — `if (!document.hidden) return;` and `if (document.hidden && !DisableBackgroundResume)` — require `hidden` to read *true*, and FFZ's override reports false always. Not degraded: dead, silently, with no log line to show it. That feature was a candidate for promotion to release on the strength of #270's tab-out complaint, and promoting it would have shipped something inert for every FFZ user.
  - **The hidden-tab poll backoff never engaged** for those users either, so background tabs polled at 1-3s instead of 3-9s indefinitely — pure battery cost.
  - The buffer monitor's focus tick fired on *both* transitions rather than only on becoming visible. Harmless, absorbed by `pendingTick`, but wrong.

  All of them now read the same function, so the reader cannot be right in one place and wrong in another. Tests assert the text is byte-identical across all seven scripts, that no direct `document.hidden` survives outside the reader's own fallback, and that no worker-serialized function references it — it is main scope only, and a reference from the blob would be a `ReferenceError` at playlist time.

  Also restores the `typeof document !== 'undefined'` guard on `shouldThrottle`, which still dereferences `document.pictureInPictureElement`; `isDocumentHidden()` tolerates a missing document on its own, that line does not.

### Fixed (docs)
- The #245 lead comment still claimed `__lookupGetter__` "fetches the native getter, bypassing any page- or extension-level override" — the exact claim the test in that change disproves, contradicting the detail comment below it. It described the approach that was rejected.

## v68.5.25 (2026-12-01)

### Fixed
- **Paused videos resuming themselves (#245)** — with FFZ installed, pausing a VOD and switching tabs (or just waiting) started it playing again. The cause was in the tab-focus resume handler, which exists to restart a player Twitch paused during an ad on a hidden tab. It read `document.hidden` to decide which half of its job to do, and FFZ redefines that getter. With the getter lying, the hidden branch never ran: `wasVideoPlaying` kept its initial value of `true`, and *every* `visibilitychange` — in both directions — fell through to the resume branch and played a video the user had deliberately paused. The testing scripts were worse, clearing `userPauseIntent` first and then retrying twice.

  Three independent changes, because one is not enough:
  - **Read the real visibility.** The native getter is taken from `Document.prototype`, not via `document.__lookupGetter__('hidden')` as the fix circulated in #245 does. `__lookupGetter__` walks from the instance upwards, so once an extension has shadowed `hidden` as an own property of `document` it returns the override and reads the very lie we are looking past; it only yields the native getter when captured *before* the override, which against a third-party extension is a load-order coin flip. The prototype descriptor is immune to instance shadowing whatever the load order. `__lookupGetter__` remains the fallback.
  - **Require having seen the tab go hidden.** `wasVideoPlaying` now starts `false` and a resume additionally needs `sawHidden`. The old `true` default meant a tab that was already hidden when the script loaded would resume a paused video it had never observed playing.
  - **Let the never-played case through.** A tab that loaded hidden never produces a hidden transition to observe, so `sawHidden` alone would have killed background-tab autoplay. A video whose `played` range is confirmed empty cannot be holding a user's pause, and muted autoplay is permitted, so that resume can genuinely succeed. An *unreadable* `played` is not treated as never-played — an unknown must not become a licence to resume.

  `userPauseIntent` is deliberately **not** consulted. Twitch's own ad pause fires a pause event the script did not cause, which is precisely what sets that flag, so gating the resume on it would block the case the handler exists for; a first cut of this fix did exactly that. It is cleared instead, on the strength of the `sawHidden` evidence, which is what the testing pair already did.

  The first change keeps the feature working under a lying getter; the rest keep it from acting without evidence. Both halves have behavioural tests built on a fake document whose `hidden` getter can be made to lie exactly as an extension makes it lie, and both were mutation-checked.

  Applied to all seven scripts: both vaft pairs (697) and all three video-swap-new files (1.93/61, testing 627), since #245 reports the same symptom under both. video-swap-new gets the visibility reader and the `sawHidden` gate; it has no `getPlayerVideoElement()` or `userPauseIntent` to use, and adding them there is not worth it in a script the README does not recommend.

  Upstream context: the reporter's own fix for this on the FFZ side, FrankerFaceZ/FrankerFaceZ#1855, was never applied — so the override is permanent as far as we are concerned, and the robustness has to be ours.
- **The last two `videos[0]` sites** — the post-reload unmute and drift-correction block resolved the player by DOM order, so a side or chat ad `<video>` first in the DOM could have taken the unmute and the seek to live edge. These were the two the v68.5.4 sweep missed; `getPlayerVideoElement()` everywhere now, and a test fails on any `videos[0]` outside a comment.

## v68.5.24 (2026-12-01)

### Added
- **Codec-aware backup variant selection promoted to release** — the three-tier selection the testing scripts have had since v674. Within the same codec family: exact resolution + frame rate, then exact resolution, then a matching `VIDEO` group name, then closest by area. Only when no same-family variant exists at all does it fall back to a variant with an unrecognised codec, and last of all to a known different family — each logged once per break, so a field dump can tell "spliced a different family" from "spliced something unlabelled". Feeding a backup of a different codec family into a live MediaSource is the error-4000 class of failure, so preferring a same-family variant even at a worse resolution is the right trade.

  This **replaces** the bespoke inline same-family guard that v68.5.23 needed one version ago: with the tiering in place, the `VIDEO`-name match sits inside the same-family tier where it belongs, and `getStreamUrlForResolution` is a single implementation byte-identical across all four vaft files again. A test asserts that, and that no trace of the one-version guard survives anywhere. The two once-per-break log flags are declared in `createStreamInfo` and reset with the other per-break state, and a test asserts the call site passes `streamInfo` — without it the logs could never dedup.

## v68.5.23 (2026-12-01)

### Added
- **`site-PS4` backup candidate, gated to prerolls** — promoted from the testing scripts. vaft hardcoded the GQL `platform` to `web` for every candidate except `autoplay`, so its whole Source tier shared one platform; chardido/twizen-adblock's parallel captures found every `web` form receives the stitched break while `site` + `platform: ps4` was clean **at full quality on 41 of 41 channels** with active prerolls. A candidate may now carry a platform suffix, which `parseBackupCandidate()` splits into the GQL pair and which also sets the usher `player_type` to match — both halves, as that measurement was taken. `PrerollOnlyBackupPlayerTypes` keeps it off midrolls, where both their captures and local logs (3/3 contaminated) show it cannot help, so it costs nothing there.

  **Stated plainly: there is no local evidence that this works.** Three local midrolls confirmed only what was expected — that it does *not* help midrolls — and no preroll has been observed yet. It ships on an external measurement from one observer on one day, with the roll-type gate limiting exposure to cold starts. If a preroll shows `Backup stream (site-PS4) also has ads`, the whole apparatus should come back out rather than linger.
- **Backup variant selection considers the `VIDEO` group name** — a dependency of the above rather than an independent change: a ps4 master can label the Source rendition at a different resolution, and matching by resolution and area alone could then pick a *lower* variant and read as a quality regression from the candidate. `VIDEO="chunked"` identifies Source whatever resolution it carries. Exact resolution still wins, so the common case is unchanged; the name only decides where no variant carries the current resolution.

  The release pair has no codec tiering (that is a testing-only feature, v674), so the same-family requirement the testing version inherits from its tiers is written out inline here — without it a name match could splice across codec families, which is the error-4000 risk the tiering exists to prevent. The two forms are deliberately not identical, and the tests assert each separately.

### Testing scripts
- **Preroll-only backup candidates are no longer probed on midrolls (testing v696)** — `PrerollOnlyBackupPlayerTypes` (currently `['site-PS4']`) is filtered out of the iteration when `streamInfo.IsMidroll`, mirroring twizen's per-shape `rolls` field. Their captures found `site/ps4` clean at full quality on 41/41 channels with active prerolls but reaching the break within seconds on midrolls; local logs now agree, 2 of 2 midrolls contaminated. Probing it on a midroll spent a token and an m3u8 fetch (~0.5s warm, ~0.9s cold) on a source the evidence says will be dirty.

  Gating it has a second benefit that argued for doing it now rather than later: the candidate only fires on the case it actually claims, so the experiment can be left enabled indefinitely at zero cost and the next cold start produces the preroll data point on its own. The filter runs after the list is built and before the pinned-type reorder — which a test asserts, since reordering a dropped candidate back in would defeat it — and iterates backwards while splicing.

## video-swap-new 1.92 (2026-12-01)

### Fixed
- **Relative URIs in a foreign playlist are resolved against their own base** — the same fix as vaft v68.5.22, but video-swap-new needed **three** sites where vaft needed one, which is why it was held back rather than copied: the backup variant fetch, the cached-backup shortcut that returns a previously fetched backup playlist, and — the one vaft has no equivalent for — the **backup master**, which video-swap-new serves to the player directly. That last one needed the master's own usher URL remembered (`streamInfo.BackupEncodingsUrl`, declared in `createStreamInfo` and cleared alongside `BackupEncodings`), since only the text was being kept.

  The primary's own master is deliberately left alone: the player resolves it against that very request, so rewriting it could only introduce a difference. The base is therefore chosen per branch, and a test asserts the primary master is never passed through the helper. The helper itself is byte-identical across all seven files that now carry it.

## v68.5.22 (2026-12-01)

### Fixed
- **Relative URIs in a backup playlist are resolved against the backup's own base** — promoted from the testing scripts (v693) after a day on them. A backup playlist belongs to a different session, and its text is handed to the player as the response to the player's *own* media-playlist request, so any relative URI in it resolves against that original request's base: wrong host, wrong path, segments 404 with no error that names the cause. Twitch serves absolute segment URLs today, which is why this has never been seen, but `#EXT-X-MAP` on fragmented-MP4 renditions is exactly where a relative URI would appear.

  Promoted first of the four twizen-derived changes because it is the only one that cannot alter behaviour until Twitch changes theirs: a URI that already carries a scheme is returned as the **same string**, never re-parsed. That guard is the point — `new URL(absolute).href` normalises percent-encoding and Twitch's signed segment URLs are full of `%2F`, `%3D` and `%2A`, so re-encoding a working URL would be the one way this could break playback. The behaviour tests now run against all four vaft files, and a new assertion requires the helper to be byte-identical across them, since the guard is the whole safety argument.

## v68.5.21 / video-swap-new 1.91 (2026-12-01)

### Fixed
- **The `twitch-maf-ad` removal log no longer trickles forever** — it was deduped to once per 30s, written on the assumption (stated in its own comment) that the marker is only served for an ad slot's duration. A field log shows otherwise: five lines *before* any `Ad detected`, so over two minutes of marker presence outside a break, then eight more after an end-of-break reload. A time window against an open-ended condition is a permanent two-lines-a-minute drip that also hides the one useful number. It now logs the first removal and every fiftieth with the running total, the same shape as the CSAI request counter. A test pins it: 120 removals produce 3 lines.

### Changed
- **Upstream attribution removed from console output** — four `[AD DEBUG]` lines carried `(mirrors TTV-AB …)` tails (the fetch timeout, this marker removal, the post-break wedge, the in-ad gap seek). That belongs in comments, where it tells a maintainer where a fix came from, not in a user's console, where it is noise on an already long line. All 50 code comments keep it; a test asserts no log line does.

### Fixed (testing scripts)
- **The testing scripts were dropping the first attribute of every `STREAM-INF` line** — their `parseAttributes` copy had lost the `#TAG:` normalization the release pair has, while two callers pass a whole playlist line (the `ResolutionList` build and `getStreamUrlForResolution`). The leading `#EXT-X-STREAM-INF:` was folded into the first attribute's *key*, so that attribute was silently unreachable — a mangled key just never matches a lookup. Harmless only as long as Twitch keeps an attribute vaft ignores (`BANDWIDTH`) in first position; with `CODECS` first, `Codecs` would read empty and the whole codec-aware backup selection would degrade to `unknown` family. Release's version is now in all four files, byte-identical.
- This is the drift the parity assertion flagged this morning and I dismissed as a legitimate release/testing divergence. It wasn't, and `parseAttributes` is back in that list. Found while writing tests for the change below, which failed because every test variant classified as codec family `unknown`.

### Testing scripts
- **Backup variant selection now considers the `VIDEO` group name (testing v694)** — `VIDEO="chunked"` identifies the Source rendition whatever resolution it is labelled with, and a backup master from another platform can label the same rendition differently, which matters now that a candidate can request a different platform (`site-PS4`, v691). Without it, area-matching against a differently-labelled ladder can pick a lower rendition and the result reads as a quality loss from the candidate rather than from the matching. Mirrors chardido/twizen-adblock's `matchVariant`.

  Deliberately conservative: the name check sits **inside** the same-codec-family tier, so a name match can never buy a cross-family variant — that splice is the error-4000 risk the tiering exists to prevent, and a test asserts an HEVC `chunked` loses to a worse same-family AVC variant. The pick order is exact resolution → name → closest area, so when the backup carries the current resolution the behaviour is unchanged.

### Testing scripts
- **Relative URIs in a backup playlist are resolved against the backup's own base (testing v693)** — a backup playlist belongs to a different session, and its text is handed to the player as the response to the player's *own* media-playlist request. Any relative URI in it therefore resolves against that original request's base — wrong host, wrong path — and the segments 404 silently. Twitch serves absolute segment URLs today, so this is latent rather than live, but `#EXT-X-MAP` on fragmented-MP4 renditions is exactly where a relative URI would turn up. Mirrors chardido/twizen-adblock's `absolute()`/`absMap()`, **including the guard that makes it safe**: a URI that already carries a scheme is returned as the same string and never re-parsed, because `new URL(absolute).href` can normalise percent-encoding and Twitch's signed segment URLs are full of `%2F`, `%3D` and `%2A`. Re-encoding a working URL would be the one way this could break playback, so it cannot happen.

  Chosen as the safest of the five ideas from that review: no new state, no new timing, no new decisions, and provably a no-op on every input Twitch currently serves — which is what most of the twenty-odd new assertions check (byte-identity on a realistic playlist, and on a signed URL full of escapes). It only does anything in a case that is already broken today.

### Testing scripts
- **The usher `player_type` is now set for a suffixed candidate (testing v692)** — follow-up to v691. twizen set *both* the GQL token's `playerType` and the usher `player_type` query param, and that pairing is how the clean `site/ps4` result was measured; v691 only sent the token half, leaving the usher param inherited from the page. A shared `parseBackupCandidate()` (serialized into the worker blob) now feeds both, so they cannot disagree. Gated on the candidate actually carrying a platform suffix, so every existing candidate keeps inheriting the page's param byte-for-byte and the experiment stays isolated to `site-PS4`.

### Testing scripts
- **`site-PS4` backup candidate (testing v691)** — vaft hardcoded the GQL `platform` to `web` for every candidate except `autoplay`, so all four Source-tier types (`site`, `popout`, `mobile_web`, `embed`) requested the same platform. Parallel captures by chardido/twizen-adblock on 2026-11-26 found that every `web` form receives the stitched break, while `site` + `platform: ps4` was clean **at full quality on 41 of 41 channels** with active prerolls. A candidate may now carry a platform suffix (`site-PS4`), which `getAccessToken` splits into the real `playerType` + `platform` pair; it sits first in `BackupPlayerTypes` so a clean Source-quality source is found before the 360p escape hatch. `realPlayerType` intentionally does not strip the suffix, so a contaminated `site`/web cannot lock out `site`/ps4 — they are different sources with different contamination.

  **What it should help:** prerolls and cold starts, where the alternative today is the autoplay 360p fallback. Their captures also show midrolls reaching `site/ps4` and `site/ps5` within seconds, so a mid-stream break like the 52.8s one in the 2026-12-01 field log is **not** expected to improve. Costs one extra token + m3u8 fetch per break, visible through the existing `ConsecutiveTokenFetchFailures` tripwire. Evidence is one observer on one day; testing-only until field logs here agree. The usher `player_type` param is still inherited from the page rather than set per candidate, which is the next thing to try if there is no effect.

## v68.5.20 (2026-12-01)

### Added
- **Replay (VOD) ads are now blocked** — replays reached none of vaft's ad handling: their playlist comes from usher `/vod/` rather than `/channel/hls/`, so `processM3U8` finds no `streamInfo` and hands it back untouched, and the buffer monitor gates on `content.type === 'live'`. Stripping, backup swapping, reloads and the gap seek are all inert on a replay. Replay ads are client-side only, requested from `edge.ads.twitch.tv` and `amazon-adsystem.com` — hosts the fetch and XHR hooks already saw but only counted. On a replay page (`/videos/<id>` or `/<channel>/v/<id>`) those requests are now failed the way a network blocker would: the fetch rejects, and the XHR is pointed at an unresolvable `.invalid` host. The page type is checked per request because Twitch is a single-page app, and the URL is only parsed once that cheap pathname test passes, so **live pages take exactly the old path**. Logs the first block and every tenth. Opt out with `twitchAdSolutions_disableVodAdBlock=true`. From PR #265 by qrospars. vaft only

Two changes while porting. The block now runs **after** `countCsaiRequest()` in both hooks rather than at the top — as submitted it returned early and silenced CSAI counting on replay pages, losing the v68.5.7 tally there. And the opt-out moved into `declareOptions` plus the init localStorage block, matching the other ten flags, instead of an inline read at its declaration.

Fifteen behaviour cases in `tests/test-shipped.js` pin the safety property, since the risk here is blocking something on a live page: live, front, clip and directory pages are never blocked; both replay URL shapes are; GQL, usher and video segments are left alone on a replay; `$`-anchored host regexes reject lookalikes such as `edge.ads.twitch.tv.evil.example`; malformed and `undefined` URLs return false rather than throwing out of a fetch hook; and the counter-before-block ordering is asserted in all four files.

## v68.5.19 (2026-12-01)

### Fixed
- **An IVS WASM error no longer interrupts a stream that is still playing** — reworks v68.5.18 after re-reading the field log that prompted it. Two things in that log contradict what the handler assumed. The `Worker intercepted` line (which is not deduped) appears exactly **once** per page load, and every worker-origin log line carries the same blob id before and after both hard reloads — so a hard reload does **not** re-spawn the worker, and the recovery's stated premise was false. And the same worker blob logs a playlist rewrite *after* the crash line, so the `error` event did not kill it: the worker threw and carried on. Reloading on the event therefore interrupted a working stream, which is exactly what TTV-AB fixed in 28.0.2 (*"keep the stream playing when Twitch's player reports an error but keeps working"*) — an entry I had read during the comparison and failed to connect to this handler.
- The handler now records the error and **watches for 5s** instead of reloading. Any one of three signals means the stream is left alone: the worker is still polling m3u8s (`lastWorkerPollAt`, the liveness signal added for the offline guard in v68.5.11), the playhead is still advancing, or something else issued a reload meanwhile. Only a worker quiet on all three is reloaded. The v68.5.18 "suppress if a reload fired <5s ago" rule is gone, subsumed by the activity check.
- **The 3-in-60s cap was close to inert, and the self-healing was fiction** — found by a test, not by reading. The per-worker `crashed` latch was only cleared on a benign outcome, so once the handler acted it stayed set for the life of the worker. Since the worker is **not** replaced by a reload, that meant one worker could contribute at most one entry to the 60s window: the cap could never reach 3, and a paused recovery could never resume. The latch now re-arms on every outcome — it only has to outlive one crash's burst of `error` events, and the 5s watch does that comfortably.

Verified against the shipped handler text with a controlled clock, now in the suite: a polling worker is left alone, an advancing playhead with no polls is left alone, an external reload counts as handled, a worker quiet on every signal is reloaded, one crash's burst yields exactly one watch, the latch re-arms so a later real failure is still caught, and three errors in 60s pause auto-recovery.

## v68.5.18 (2026-12-01)

### Fixed
- **A WASM crash during a player rebuild no longer stacks a second rebuild on top** — field log: an end-of-break hard reload, then `RuntimeError: index out of bounds` from the IVS worker, then another hard reload, twice in a row. The crash handler was the only reload site in vaft without a "a reload just fired, rely on it" guard; the post-break wedge and loading-circle paths have had one for a while. Twitch re-spawns the worker as part of the new player instance, so a reload already in flight *is* the recovery — a second hard reload is redundant at best, and at worst repeats the MediaSource teardown that may have killed the WASM in the first place. A crash within 5s of our own reload now suppresses the recovery reload. The crash is still recorded in the 60s window first, so a rebuild that crashes every time still trips the 3-crash cap and stops rather than looping silently; if a rebuild somehow fails to restore playback, the buffer monitor's stall paths remain the backstop.
- **Every crash line now reports the time since the last reload** — `0.4s after a reload` versus `30.0s after a reload` versus `no reload yet this session`. The log that prompted this could not distinguish a crash caused by our own teardown from Amazon-side instability, and the two call for different fixes. This was chosen over adding a tenth localStorage flag to A/B the `twitch-maf-ad` removal: that removal is a far smaller playlist mutation than the strip path performs routinely, and this crash class predates it, so the flag would have been surface area spent on a weak hypothesis.

Verified behaviourally against the shipped handler text: a crash 0.4s after a reload is suppressed but counted, one 30s later still recovers, one with no prior reload recovers and says so, and three suppressed crashes still pause auto-recovery.

## v68.5.17 (2026-12-01)

### Added
- **In-ad frozen-buffer-gap seek** — during an ad break the main buffer-stall recovery is gated `!inAdBreak` and the strip recovery only fires while actively stripping, so on a CSAI break a backup frozen at a buffered hole had no recovery at all and sat on a loading circle until the end-of-break reload. The monitor now confirms the playhead is genuinely stuck — no advance for 3 consecutive ticks **and** `readyState < 3`, on a live stream, with more than one buffered range — then seeks just past the hole. Those guards are what stop it skipping content while the player is merely progressing slowly. Mirrors GosuDRM/TTV-AB `_trySeekPastFrozenBufferGap` (#33 / v9.7.5). Closes #244. vaft only
- Ported from the testing scripts **with** the `twitchAdSolutions_disableInAdGapSeek` opt-out, which PR #244 did not include — without it the release pair would have had no way to A/B the feature against the mid-break stall reports it was written for. `gapJumpLastPosition` and `gapJumpStuckTicks` are also declared in `playerBufferState` in all four files rather than created on first use. The `DisableInAdFreezeReload` escalation that sits beside this in the testing scripts is a separate feature and was deliberately left there; a test asserts the release pair has not picked it up.

## v68.5.16 (2026-12-01)

### Fixed
- **IVS WASM crash recovery is now bounded** — the `error` handler on Twitch's worker hard-reloads the player so Twitch re-spawns the dead worker, and a comment claimed "existing reload cooldown prevents runaway restart loops". It does not: `doTwitchPlayerTask` only records `lastReloadAt`, and the cooldown is enforced inside `processM3U8` in the worker, which this path never goes through. The `crashed` flag only dedupes the burst of `error` events from a single crash and is recreated with each new worker, so a persistently-crashing WASM — a bad codec or stream state — could loop crash→reload→crash with nothing slowing it down, which is worse than the crash. Crash times are now tracked in `playerBufferState.ivsCrashTimes` (which survives reloads, unlike the per-worker flag) as a 60s rolling window: auto-recovery pauses at 3 crashes in that window and the log says why, and the window empties after a quiet minute so an isolated later crash still recovers.
- PR #234 proposed correcting just the misleading comment, noting the storm guard should be revisited "only if field logs ever show clustered crashes". The testing scripts have since implemented and run the breaker, so shipping the comment alone would have documented a hazard that already had a field-tested fix. Both the corrected comment and the breaker are ported here; the four vaft files are identical again, and `ivsCrashTimes` is declared in `playerBufferState` in all four rather than created on first use. Supersedes #234.

## v68.5.15 (2026-12-01)

### Fixed
- **The relay's 5s timeout now covers a response that hangs mid-body** — `clearTimeout` ran immediately after the headers arrived and before `await response.text()`, so the abort only bounded slow headers. A GQL response that stalled mid-body blocked the worker's backup-search iteration for as long as the browser allowed, which is the failure the timeout exists to prevent. Cleared after the read instead; on abort, `text()` rejects with `AbortError` and the existing catch clears the timer. This is the same gap I left in `fetchWithTimeout` for the m3u8 fetches in v68.5.11, now closed for the GQL relay. Mirrors TTV-AB v9.6.1
- **Ad-spoof pod accounting no longer trusts an undeclared pod length** — `podLength` falls back to *this poll's* match count when Twitch omits `X-TV-TWITCH-AD-POD-LENGTH`, which made every `size >= podLength` comparison meaningless: the hot-path early-out bailed after the first ad (under-spoofing the rest of the pod) and `pod_complete` could fire on every poll. All three comparisons are now gated on the attribute actually being present, and a within-poll cap stops a single poll spoofing past the declared pod when Twitch surfaces more DATERANGEs than it declares. **Dormant for most users:** ad spoofing is default off since v68.2.0, so this only affects sessions that opt in with `twitchAdSolutions_disableAdSpoofing=false`. Mirrors TTV-AB v9.4.1 / v9.6.4 / v9.7.3. Closes #240

Both halves were already running in the testing scripts; this ports them to the release pair, which is now identical, with `tests/test-shipped.js` asserting all four files for both. PR #235's session-spoof counter is in those testing files too but is a separate open PR and was deliberately left out of this port.

## video-swap-new 1.90 / twitch-brave-fix 1.3.2 (2026-12-01)

Three follow-ups to v68.5.13, found by checking whether that fix was complete rather than assuming it was.

### Fixed
- **video-swap-new had the identical relay bug** — the same unguarded `new Response(responseData.body, { status })`, left behind because PR #243 was vaft-only. All seven relay-bearing files now carry identical text and the test suite checks all seven, not just vaft's four. The other `new Response` sites in video-swap-new are safe: the media-playlist one passes `response.status` but sits inside `if (response.status === 200)`, and the rest default to 200.
- **`twitch-brave-fix` had the same class twice, one of them worse** — its GM_xmlHttpRequest bridge builds a `Response` from the GM result, and GM reports status `0` for a network-level failure, which the constructor rejects with a `RangeError` (0 is outside 200-599); a `304`/`204` with a body throws `TypeError`. The first was already caught by the caller's `try`/`catch`, so its real cost was discarding a retry that had *succeeded* and returning the errored original. The second site is in that very `catch`, so a `204`/`304` original threw out of the fallback and rejected the shimmed fetch — the page saw a network error instead of Twitch's response. Null-body statuses are now built with a null body, and an unrepresentable status raises a clear error for the existing fallback instead of an incidental `RangeError`.

### Changed
- **`twitch-brave-fix.user.js` and `twitch-brave-fix-ublock-origin.js` are now validated in CI** — both were shipped userscripts that appeared in none of `validate.yml`, `release.yml`, `CLAUDE.md` or the README, so they never even got the acorn parse check. That is why the above sat unnoticed. CI now covers 10 files instead of 8, and CLAUDE.md documents the pair and its separate versioning.

## v68.5.14 (2026-12-01)

### Fixed
- **An exception in the buffer-monitor tick no longer kills stall recovery for the session** — the tick ended with a bare `setTimeout(monitorPlayerBuffering, nextDelay)`, so any unexpected throw (a Twitch-side player-shape change, say) stopped the loop dead and with it every stall, frozen-playhead, wedge and mute recovery until the page was reloaded. The body is now wrapped in `try`/`finally` with the reschedule in the `finally`. There is no `catch`, so the exception still propagates and stays visible in the console — only the loop survives it. Already in the testing scripts; this ports it to the release pair. Mirrors GosuDRM/TTV-AB v9.8.4. Closes #242. vaft only
- **The monitor no longer accumulates a parallel loop on every tab switch** — not part of #242; reviewing it surfaced this. The `visibilitychange` hook fires an extra tick to catch stalls quickly on return, that tick reschedules through the same tail, and the original chain's successor is still pending — so each hidden→visible transition left another loop running alongside, permanently. Measured on the shipped shape: four extra invocations left **five** live chains and ran 175 ticks where one chain runs 42, meaning four times the polling, four times the reload attempts, and recovery budgets (`recoveryReloadUsed`, the wedge escalation, the reload cooldown) consumed several times faster than intended. The reschedule now stores its timer on `monitorPlayerBuffering.timer` and cancels the pending successor first, which collapses any number of extra ticks to a single chain. Applied to all four vaft files, since the testing pair had the `try`/`finally` but not this. vaft only

## v68.5.13 (2026-12-01)

### Fixed
- **The worker fetch relay no longer throws on a null-body HTTP status** — the relay rebuilds the worker's responses with `new Response(body, { status })`, and the main thread hands it the body as `await response.text()`, which is an empty string rather than `null`. Pairing a non-null body with a null-body status (101/204/205/304) makes the constructor throw a `TypeError` (verified in node: `new Response('', { status: 304 })` → *"Invalid response status code 304"*, while `new Response(null, { status: 304 })` is fine), so a **304 Not Modified** or **204** relayed through this path — a conditional playlist or token request, say — threw instead of resolving, and the worker's fetch hung until the relay timeout. The body is now dropped for those statuses. This has been in the testing scripts for a while; this ports it to the release pair, so all four files now carry identical text, and `tests/test-shipped.js` asserts that. Mirrors GosuDRM/TTV-AB v9.7.1 / v9.9.0. Closes #243. vaft only

### Tests
- **`stripAdSegments` now has behavioural tests against the shipped source** — 15 cases in `tests/test-shipped.js`, built on a real worker scope: the shipped `declareOptions` supplies every binding the function reads and the shipped `createStreamInfo` supplies the StreamInfo, so nothing is copied and nothing can drift. `test.js` also covers this function, but against a 68-line hand-reduced copy of a 204-line function, which cannot reach the recovery replay, the `MEDIA-SEQUENCE` rewrite, the LL-HLS part/prefetch handling, the post-ad re-entry guard or the cache prune. All of those are covered now, along with the invariant that ad lines stay in the playlist and only their URLs are cached. Verified by mutation: shortening the recovery slice, blanking the `MEDIA-SEQUENCE` rewrite, dropping the recovery URL push and removing `inCueOut` from the strip condition are each caught by the matching assertion and only that one. No shipped script changed.
- CLAUDE.md's StreamInfo field counts were stale (46/31 documented, 51/34 actual), counted from the source by the new extractor.

### Tests
- **A second suite that runs against the shipped scripts** — `tests/test-shipped.js` loads function text out of `vaft/*.js` and `video-swap-new/*.js` rather than keeping copies, covering the helpers added in v68.5.4-v68.5.12 (`videoCodecFamily`, `removeClientSideAdSlotMarkers`, `getIndependentVideoAdLabel`, `getPlayerVideoElement`, `fetchWithTimeout`), plus byte-identical parity for the verbatim ports and a drift guard on the constants `tests/test.js` copies. No shipped script changed.
- **Two pieces of drift it found immediately** — `tests/test.js` carried a stale copy of `AdSignifiers` missing `twitch-trigger`, which was added to the scripts in `f612a24`, *and* an assertion that `twitch-trigger` is not a signifier. The stale copy and the stale assertion agreed with each other, so the suite passed while testing the opposite of what ships. Both corrected.

## v68.5.12 (2026-12-01)

### Fixed
- **Video lookups no longer depend on ad detection having worked** — `getPlayerVideoElement()` resolved the player by DOM order among elements the ad guard had not marked, which is only correct while every ad element gets marked. v68.5.10 widened detection to non-Amazon hosts via the element's `aria-label`, but that test is English-only (as upstream's is), so on a localized Twitch UI an ad element on one of those hosts is never marked — and if it precedes the player in the DOM, every mute, unmute and `playbackRate` write lands on it. That is the v68.5.4 bug reopened for localized users. The lookup now searches inside `cachedPlayerRootDiv` first, where side and chat ad elements by definition are not, so finding our own `<video>` no longer depends on the detection pipeline. The previous document-order scan stays as the fallback, since `cachedPlayerRootDiv` is only populated by `updateAdblockBanner` and is null until the first banner update, and because nothing else in the codebase relies on the player's `<video>` being inside `.video-player` — if it is not, behaviour is exactly what it was. No new state, no new option. vaft only (#249)

## v68.5.11 / video-swap-new 1.89 (2026-12-01)

### Fixed
- **A hung Twitch request no longer holds an ad break open** — the worker's own m3u8 fetches had no timeout, so they fell back to the browser default, which for `fetch()` is effectively unbounded. One slow response blocked the backup-search iteration and with it the whole break; the 5s `AbortController` we already had covers only the main-thread GQL bridge, so tokens were bounded while every playlist fetch was not. A shared `fetchWithTimeout()` now bounds them at 8s, mirroring TTV-AB 23.0.2 ("give up on a backup source that does not answer within 8 seconds, cancel its requests, and check the next source"). In vaft that is the cached-encodings probe on the master path, the Usher fetch per candidate player type and the backup variant fetch; in video-swap-new, those plus the cached-backup shortcut, the ad-end main-stream poll and the session-setup variant probe. The abort surfaces as an `AbortError` which the backup-search call sites' existing catch paths already treat as a failed source. Each site's label names itself in the log, with the player type where there is one.
- **Three of those fetches could hang the playlist response rather than fail it** — the cached-encodings probe (both scripts), and video-swap-new's cached-backup shortcut, ad-end poll and session-setup probe, all sit inside an `async` function or Promise executor that nothing catches, so a rejection left the m3u8 Promise unsettled. Each now has a local catch with a defined fallback: the probe treats no answer as the non-200 it replaces and rebuilds the session, the shortcut falls through to the full backup search, the ad-end poll skips that one refresh and retries ~2s later, and the setup probe falls through to the normal resolve instead of a pass-through that needs a real response. Adding the timeout without these would have converted a slow request into a stuck one.

### Not changed
- video-swap-new's two `realFetch(url, options)` calls on the master path re-issue the player's own request. Bounding them means merging a signal into caller-supplied options and inventing a response to hand back on timeout, which is a behavioural decision rather than a timeout; they are left alone deliberately.

### video-swap-new 1.88 / testing 622
- **`twitch-maf-ad` DATERANGE removal ported from vaft v68.5.9** — same change, same reason: the marker is already in `AD_SIGNIFIERS`, so the break was detected and the ad video blocked, but the line still reached Twitch's player, which shrank the stream into a corner beside a blank ad area for the ad's duration. `removeClientSideAdSlotMarkers()` is serialized into the worker blob and wraps the media-playlist response at the single `processM3U8` call site; it matches on the `CLASS` attribute and only in playlists carrying `#EXTINF:` segments, so a master playlist's session-metadata DATERANGEs survive. The helper is copied verbatim from `vaft.user.js` (only the signifier constant's name differs in the comment) so the two cannot drift. Mirrors TTV-AB 28.0.0 (GosuDRM/TTV-AB#108).
- The other two items from that TTV-AB review do not apply here: the offline guard protects buffer-monitor reload budgets and video-swap-new has no buffer monitor, and the separate-`<video>` ad guard it extends is vaft-only.

## v68.5.10 (2026-12-01)

### Fixed
- **Separate video ads are now caught on hosts other than the Amazon ad CDN** — the #249 guard matched only `media-amazon.com`, and Twitch has since started serving these side and chat ad players from other hosts and with custom labels, which the host test cannot see. A second signal now runs when the host test misses: the element's own `aria-label`, exactly `video advertisement` or prefixed `this advertisement`, or an `aria-labelledby` pointing at a hidden sibling. That signal is weaker than a host match, so it is gated three ways — the source must not be `blob:` (MediaSource, i.e. the real player), the host must not be Twitch-owned (`twitch.tv`, `ttvnw.net`, `twitchcdn.net`, `jtvnw.net`, since a clip or VOD plays from a Twitch CDN over a plain URL — stricter than upstream, so an ad Twitch ever serves from its own CDN is shown rather than risking a hidden stream), and the element must be confirmed not to be the player's own; where the player handle is unavailable, as it is across a reload, only an element already identified stays suppressed, which is what keeps the ad from flashing with sound through a player restart. The host test also now scans `<source>` children as well as `currentSrc` and the `src` attribute. Both signals feed one flag that also gates the restore branch, so a label-detected ad is not un-hidden on the next tick. English-only, as upstream is: a localized Twitch UI gives a localized label and falls through to the host test. Mirrors TTV-AB 24.0.0 (GosuDRM/TTV-AB#93) and 26.0.0. vaft only

### Docs
- CLAUDE.md's **Ad Overlay Hiding** section described only the SDA hide; it now documents the separate-`<video>` ad guard that shipped in v68.5.6 along with both of its detection signals.

## v68.5.9 (2026-12-01)

Ported from GosuDRM/TTV-AB after reviewing their 16.2.4 → 28.0.2 range against ours.

### Fixed
- **Twitch no longer shrinks the stream into a corner beside a blank ad area** — Twitch cues that ad format from a `#EXT-X-DATERANGE` with `CLASS="twitch-maf-ad"` in the live media playlist. We already list the marker in `AdSignifiers`, so the break was detected and the ad video itself was blocked — but the marker line still reached Twitch's player, which shrank the stream for the ad's duration and left a blank panel beside it. Those lines are now dropped from the media playlist handed back to the player, matched on the `CLASS` attribute and only in playlists that carry `#EXTINF:` segments, so a master playlist's session-metadata DATERANGEs survive untouched. Detection is unchanged: `hasAdTags()` runs on the fetched text inside `processM3U8`, before the removal. Most visible on the sticky-CSAI path and on breaks where no backup is found — with `backupSwapFirst` on, the player is usually served a backup playlist that never carried the marker. Mirrors TTV-AB 28.0.0 (GosuDRM/TTV-AB#108). vaft only
- **A connection drop mid-break no longer spends the recovery budget** — `navigator.onLine === false` is a definite "no network" (`true` only means "maybe", so it is useful as a skip signal and worthless as a go-ahead). While offline, a stall fix cannot succeed, but it still consumed the once-per-window reload budget (`recoveryReloadUsed`), the post-break wedge escalation and the reload cooldown — so a few seconds offline could leave a break with nothing left to recover with by the time the connection returned. `onLine === false` is cross-checked against the worker's m3u8 polling before it is believed — a banner message rides on every poll, so if playlists are still arriving the network is up whatever the flag says (>6s quiet, about three missed polls) — because the flag can misreport on VPN or interface churn and every use of it suppresses a fix. Three sites check it: the stall escalation (falls back to the pause/play nudge, which costs no budget), the wedge recovery (clears its evidence without spending a wedge action, re-arming when back online) and the loading-circle reload (leaves `adStallStartAt` set, so it fires on the first tick after the connection returns instead of restarting the 3s window). Logged once per 30s, and the whole guard can be turned off with `twitchAdSolutions_disableOfflineGuard=true`. Mirrors TTV-AB 25.0.0. vaft only

### Testing scripts
- **The two #249-era fixes the release scripts had and these did not** — `getPlayerVideoElement()` (v68.5.4) now backs all five video lookups in place of `document.querySelector('video')`. The pre-mute entry snapshot was the one that misbehaved: taken off whatever `<video>` came first in the DOM, and the separate-video-ad guard force-mutes ad elements, so an ad element ahead of the player read as "user already muted" and skipped the whole restore + backstop path. The v68.5.8 drift-clamp fallback came with it, since the helper can return `null` where `querySelector` could not. CSAI ad-request detection turned out to be *new* here rather than ported — these scripts carried a `loggedCsaiTypes` declaration but never hooked `edge.ads.twitch.tv` at all — so the fetch check, the XHR `open` hook and the v68.5.7 in-break/no-break counter are added together. Logging only on that half. Testing v680.0.0

## v68.5.8 (2026-12-01)

### Fixed
- **iOS/iPadOS had no stuck-mute recovery on the reload path v68.5.5 gave it** — v68.5.5 split `refreshAccessToken` from `isNewMediaPlayerInstance` so an Apple touch device keeps its token refresh through the forced-soft reload, and armed the `setSrc` teardown-pause filter on that path with the stated reason of not suppressing the 5500ms unmute backstop. But the pre-mute block that *contains* that backstop was gated on `hardReload`, which is false on exactly that path — there was no backstop there to suppress. A token refresh swaps the source, so Twitch's ~3000ms localStorage restore can re-mute the element with nothing left to undo it. The restore + backstop half now arms whenever the token is refreshed; the pre-mute itself stays hard-reload-only (tracked as `didPremute`, which also narrows the two #248 leaked-pre-mute cleanups to mutes we actually set), because without a MediaSource teardown there is no click to hide. **Desktop is unchanged** — `hardReload` and `refreshToken` are equal there. vaft only
- **A master-playlist variant without a `RESOLUTION` attribute no longer hangs the playlist fetch** — the same bug class v68.5.6 fixed for `CODECS`, one line below the fix: the enhanced-codec rewrite loop dereferenced `resSettings['RESOLUTION'].split('x')` with no guard, while `RESOLUTION` is as optional on a `STREAM-INF` line as `CODECS` is. The throw lands in `processAfter`, an `async` function invoked with no `catch`, so the master-playlist `Promise` never settles and the player's m3u8 fetch hangs instead of failing. Such a line is now skipped and left unmodified, as a non-enhanced variant would be, and a `RESOLUTION` that does not parse to two finite numbers is skipped too. Hygiene, like the `CODECS` fix — Twitch always emits `RESOLUTION`. vaft only
- **The drift-correction rate could stay at 1.1× with nothing left to clamp it** — the ad-start handler clears both drift timers and then resets `playbackRate` through `getPlayerVideoElement()` (v68.5.4), which returns `null` if every `<video>` in the DOM is marked as an ad. The reset threw into an empty `catch` with both timers already gone, leaving the stream permanently fast. The handler now falls back to the element drift correction started on. Narrow — the primary player cannot be marked — but `document.querySelector('video')` never returned `null` while a player existed, so the helper introduced the path. vaft only

### Testing scripts
- **`getWasmWorkerJs` now memoizes per blob URL in the testing scripts** (release has since 2026-04). The v678 injection-timing probe tested `getWasmWorkerJs.cache`, a property that had never existed in these files, so its `cached` branch was unreachable and every line reported `sync XHR` — and the figure it reported was the cost of an uncached synchronous XHR on each `Worker` construction, which the release path does not pay. Testing v679.0.0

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
