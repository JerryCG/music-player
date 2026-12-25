# Latest status — 果子狸のMusic Player

The single, always-current summary across all sessions. **Overwrite it at the end of every session**; do not add dates or session names to this file's name. Per-session history goes in `notes/sessions/` (one memo per session, never rewritten). The operating manual is [`AGENTS.md`](../AGENTS.md); where the two disagree on a fact, check git and the live site.

Last updated: 2026-12-24 (end of the session that started 2026-11-25; memo: [`sessions/2026-11-25_to_2026-12-24.md`](sessions/2026-11-25_to_2026-12-24.md)).

---

## Start here (next session)

1. Read `AGENTS.md`, then this file. `git status` and `git log --oneline -5` should match the snapshot below.
2. Ask the owner whether **v181** plays for over an hour with the screen locked (open item 1). Long logs cannot be pasted through WeChat / QQ: read `?log` over USB instead, or ask for the last lines.
3. Then carry on with whatever the owner asks; usually song adds (checklist in `AGENTS.md`).

## Snapshot

| | |
|--|--|
| Live | https://jerrycg.github.io/music-player/ (push to `main` deploys via `.github/workflows/static.yml`) |
| Catalog | 889 entries, ids 1–890, gap at 676. Last id **890** (神のまにまに / ワンダーランズ×ショウタイム). Next **891** |
| Service worker | `mp-shell-v181` (next bump v182) |
| Lyrics | `_report.json`: total 881, ok 829, miss 52. `lyrics-map.js`: 837 tracks |
| Python | 3.14 only, via uv. Repo scripts are stdlib-only; `scripts/tools/lrc_offset.py` needs `--with numpy --with soundfile` |
| Last song work | 2026-12-24: 神のまにまに (890) |

## Open items (most important first)

1. **Android PWA stops after ~43 minutes — cause found, v181 waiting for the owner's phone test.**
   - Phone: OPPO, ColorOS 17.0 (Android 17), Chrome 159. Stops on 2026-12-24 at 21:45:05 (43.0 min of playing) and between 17:46:41 and 17:51 (39–44 min).
   - Proof, read over USB with `adb logcat -b events`: `am_kill: [0,23575,com.android.chrome,200,stop com.android.chrome due to too many art pendingintentrecord,310276]`. On the phone itself, `chrome://histograms/Stability.Android.SystemExitReason.Browser2` showed 8 ("other kill by system"). Android 17's memory limiter is disabled on this phone.
   - Mechanism (Chromium 159 source): `MediaSessionHelper.mediaSessionPositionChanged` → `showNotification` → `MediaNotificationController.createPendingIntent` with `FLAG_CANCEL_CURRENT`, one new PendingIntent per button for every update. The page sent about 2,800–3,000 updates in those 43 minutes (one position per second, one per lyric line).
   - v181: metadata, position and playback state go out only when they change (about 4 updates per song change in headless Chrome, 54 → 8 in a 44 s test with two changes); no lyric line on Android. The owner never saw that line anyway: ColorOS does not show the album field.
   - Test: reopen the app, play with the screen locked for over an hour. If it still stops, read the reason again within a few minutes (`adb shell "logcat -b events -d | grep am_kill | grep com.android.chrome"`); `dumpsys activity exit-info com.android.chrome` keeps only 16 entries and closing tabs flushes it.
   - Earlier history: v173 visualizer moved to `captureStream` → v174 gentler stall recovery, next track prefetched into memory → v175 accept outside pauses, `?log` → v176 silent bridge between songs (Chrome drops its foreground service when no player is left).
2. **Network-drop fix — built and under review, not in the repo.** Reproduced in desktop Chrome with Android's page freezing switched on: if the network fails at a song change while hidden, the player skips through songs, then Chrome freezes the page about 90 s after the last sound and it stays silent. (The phone's log shows the same 90 s freeze after a pause.) Planned: retry the same song with growing delays, a very quiet (not silent) bridge while hidden, prefetch back-off, download timeouts, a sturdier log with a "last alive" record.
   - Correction to older notes: lock-screen and headset PLAY reach the page's handler first; Chrome asks Android for audio focus after the page's `play()`. On this phone Chrome may restart its foreground service from the background (`SYSTEM_ALLOW_LISTED`), so 完全允许后台行为 works.
   - Owner's wish: lyrics visible on the lock screen, if it causes no other problem. Any line sent through Media Session costs a notification rebuild, see item 1.
3. **`scripts/download_lyrics.py` bugs (fix offered, owner has not decided):**
   - `clean_title` cuts the title at 电影 / OST / 主题曲 / 片头曲 / 片尾曲 / 插曲 / 推广曲 / 电视剧 / 网剧 / 原声 anywhere, even inside the real title (给电影人的情书 → 给, so every source missed). Proposed fix: strip those words only inside brackets or after a dash.
   - NetEase search (`/api/search/get/web`) fails with `'str' object has no attribute 'get'`; `/api/cloudsearch/pc` works (used by `scripts/tools/lyric_candidates.py`).
   - No duration matching: the script cannot tell a studio track from a live one. Use the tools in `scripts/tools/` (method in `AGENTS.md`).
4. **Lyric sources are drifting.** QQ `client_search_cp` returned HTTP 500 for every query on 2026-12-24 (worked on 2026-12-23); `lyric_candidates.py` falls back to QQ's quick search plus song details. QQ's quick search finds nothing for Korean queries. QQ's newer `musicu` search needs a signature (code 2001). Kugou `mobilecdn` has a bad HTTPS certificate; plain HTTP works.
5. **GitHub Pages deploy flake:** "No artifacts named github-pages" right after a successful upload (actions/deploy-pages #458, open upstream). Hit three times on 2026-12-23; a later re-run worked. Workaround offered, not applied: split the workflow into separate build and deploy jobs.
6. Optional, from earlier sessions: Lady Marmalade English lines in 饿狼传说, gap ~02:54–03:21.
7. Minor: 梦 (884) lyrics have 夢め in three lines, as QQ wrote it; left unchanged.
8. Minor: manifest icons come from the 200×200 `logo-web.png`; a larger original logo would make them sharper. The owner has not sent one.
9. Minor: the Pages workflow uploads the whole repo (~23 MB with `archive/android-wrap/*.apk`). Harmless; the APK could be deleted if the owner wants.

## Closed / decided

- **Earbud double-tap played next on both sides:** the earbuds' own setting (seven `nexttrack`, no `previoustrack` in the log). The owner changed it on 2026-12-24.
- **Lock-screen card corner icon** is Chrome's and hard-coded by Chrome. Owner: "leave it this way." Do not pursue a native wrapper. (Also in Claude's project memory.)
- **Python:** 3.12 (installed by uv from old docs) removed on 2026-11-25; docs say `--python 3.14`.
- **Housekeeping 2026-12-24:** old lyrics batch log → `archive/lyrics-batch-2026-08/`; Android APK → `archive/android-wrap/`; session notes now live in `notes/`; version-matching tools saved in `scripts/tools/`.
- Old AGENTS item "README track count / archive IDs stale": closed, README no longer carries counts.
- Earlier sessions (Grok, 2026-08 to 2026-11): ORB-proof audio URLs + blob fallback, offline lyrics batch and embedded map, Media Session lock-screen controls with cover art, fixed shuffle order, sleep timer, search, themes, PWA shell. The owner's original wish list is in `archive/pre-cleanup/plan.txt`.

## Owner preferences (keep following)

- Commit and push only when asked; the owner usually says "commit and push" in the same message or right after. Messages: `Add <artist> <title> with timed lyrics.` / `… with instrumental placeholder.` / `Change <artist> <title> genre to <Genre>.`
- Title notes go in full-width brackets: 梦（《感染》ED片尾曲）, 给电影人的情书（电影《一秒钟》推广曲）, 南男北女（《不朽的名曲2》Live）. Keep the owner's title and artist spelling.
- Light Music → instrumental placeholder. Genres are sometimes corrected right after an add.
- The owner may ask before the mp3 is uploaded; check the CDN, prepare the add, push once it returns 200.
- When asked for "the most suitable lyrics", match the version by length and check the timing against the audio (method in `AGENTS.md`). Report the first sung line's time.
- After every push: wait for the deploy, confirm the live `sw.js` cache name, remind the owner to hard-refresh.
- Plain, affirmative wording; no contrasts with options they did not mention.

## Ideas for later (only if the owner asks)

- Fix the two `download_lyrics.py` bugs and add optional duration matching (mp3 length vs candidate length).
- Split the Pages workflow into build and deploy jobs.
- "Previous" based on play history: in Random mode, previous on the first shuffle slot jumps to an unheard song.
