# Latest status — 果子狸のMusic Player

The single, always-current summary across all sessions. **Overwrite it at the end of every session**; do not add dates or session names to this file's name. Per-session history goes in `notes/sessions/` (one memo per session, never rewritten). The operating manual is [`AGENTS.md`](../AGENTS.md); where the two disagree on a fact, check git and the live site.

Last updated: 2026-12-25 (continue on return, v184). Memo of the session before: [`sessions/2026-11-25_to_2026-12-24.md`](sessions/2026-11-25_to_2026-12-24.md).

---

## Start here (next session)

1. Read `AGENTS.md`, then this file. `git status` and `git log --oneline -5` should match the snapshot below.
2. Ask the owner how the lock-screen lyrics (v182) work in the installed app, and whether playback still runs without a stop (open item 1). Long logs cannot be pasted through WeChat / QQ: read `?log` over USB instead, or ask for the last lines.
3. Then carry on with whatever the owner asks; usually song adds (checklist in `AGENTS.md`).

## Snapshot

| | |
|--|--|
| Live | https://jerrycg.github.io/music-player/ (push to `main` deploys via `.github/workflows/static.yml`) |
| Catalog | 889 entries, ids 1–890, gap at 676. Last id **890** (神のまにまに / ワンダーランズ×ショウタイム). Next **891** |
| Service worker | `mp-shell-v184` (next bump v185) |
| Lyrics | `_report.json`: total 881, ok 829, miss 52. `lyrics-map.js`: 837 tracks |
| Python | 3.14 only, via uv. Repo scripts are stdlib-only; `scripts/tools/lrc_offset.py` needs `--with numpy --with soundfile` |
| Last song work | 2026-12-24: 神のまにまに (890) |

## Open items (most important first)

1. **Lock-screen lyrics (v182) — live, waiting for the owner's experience in the installed app.**
   - Trial on 2026-12-25 on the owner's phone (Chrome tab over USB): over an hour with lyrics in one Chrome session, the same three PendingIntents throughout, lines typically 0.02 s off the singing (11 line changes). The owner said it looks great.
   - Phone settings it needs: notifications shown on the lock screen for Chrome (the installed app may have its own entry); and "always allow" once when Chrome warns about 疑似垃圾内容 for the site.
   - Layout: ColorOS shows two rows. Chrome puts the site address beside the first one and a page cannot move it, so the first row has the song name (shortened when too long) and the second the line being sung. `ROW1` / `ROW2` are measured on the owner's lock screen. About 96% of the lyric lines and 84% of the song names fit (estimate).
   - Dragging on the lock screen is not possible for a website notification; dragging works in the app.
   - In tests never let real notifications appear on the owner's PC: replace `showNotification` with a stand-in.
2. **Music does not always come back after another app's sound (owner, 2026-12-25: RedNote, above all 直播; lock screen shows ▶) — v184 live, waiting for the owner's experience.**
   - Fixed in v183: the app showed the time from when it was last open, so tapping play seemed to jump ahead. The song itself had stopped at the right place.
   - v184: opening the player continues the song by itself (`continueOnReturn` in `js/player.js`, log line `continue-on-return`). On the lock screen or in another app it cannot. Accepted side effects: it also continues within an hour after the earphones disconnected, and takes the sound from a live stream still running in a small window. During a call it may start too, as a tap on play would. The page cannot tell these cases apart.
   - Seen in review, older than v184, not fixed: a pause on the lock screen while the player is switching to another address after a network stall is undone about 4 s later (`recoverWithAlternateUrl` and the load timeout call play without checking `playbackIntent`). Handle it together with the network-drop fix.
   - ▶ case: Chrome resumes by itself only when Android gives the audio focus back. If the other app took it for good, or still holds it, nothing tells Chrome or the page. What RedNote does is not known yet: read Android's focus list (`adb shell dumpsys audio`, lines for Chrome and RedNote only) during a short trial. Ask the owner before the USB session.
   - Second, separate case in the phone's log (2026-12-24, 21:51:56): Chrome did resume in the background, but its media service restarted with `allowWhileInUse=0` (`SYSTEM_ALLOW_LISTED`). Android 17 mutes such playback for apps targeting API 37, so the song probably ran on in silence. Cause: the page reports 'paused' on an outside pause and Chrome then leaves its foreground service. Reporting 'playing' for a while would keep it, but the lock-screen button would then show ❚❚ and not respond, so it is not built. Prove the muting on the phone first.
3. **Network-drop fix — built and under review, not in the repo.** Reproduced in desktop Chrome with Android's page freezing switched on: if the network fails at a song change while hidden, the player skips through songs, then Chrome freezes the page about 90 s after the last sound and it stays silent. (The phone's log shows the same 90 s freeze after a pause.) Planned: retry the same song with growing delays, a very quiet (not silent) bridge while hidden, prefetch back-off, download timeouts, a sturdier log with a "last alive" record.
   - Correction to older notes: lock-screen and headset PLAY reach the page's handler first; Chrome asks Android for audio focus after the page's `play()`. On this phone Chrome may restart its foreground service from the background (`SYSTEM_ALLOW_LISTED`), so 完全允许后台行为 works.
   - Saved outside the repo as a patch against `2c6e394` (path in Claude's project memory, `lock-screen-lyrics-status`). It touches `media-session.js`, `player.js` and `sw.js`, so merge it with v182 by hand.
4. **`scripts/download_lyrics.py` bugs (fix offered, owner has not decided):**
   - `clean_title` cuts the title at 电影 / OST / 主题曲 / 片头曲 / 片尾曲 / 插曲 / 推广曲 / 电视剧 / 网剧 / 原声 anywhere, even inside the real title (给电影人的情书 → 给, so every source missed). Proposed fix: strip those words only inside brackets or after a dash.
   - NetEase search (`/api/search/get/web`) fails with `'str' object has no attribute 'get'`; `/api/cloudsearch/pc` works (used by `scripts/tools/lyric_candidates.py`).
   - No duration matching: the script cannot tell a studio track from a live one. Use the tools in `scripts/tools/` (method in `AGENTS.md`).
5. **Lyric sources are drifting.** QQ `client_search_cp` returned HTTP 500 for every query on 2026-12-24 (worked on 2026-12-23); `lyric_candidates.py` falls back to QQ's quick search plus song details. QQ's quick search finds nothing for Korean queries. QQ's newer `musicu` search needs a signature (code 2001). Kugou `mobilecdn` has a bad HTTPS certificate; plain HTTP works.
6. **GitHub Pages deploy flake:** "No artifacts named github-pages" right after a successful upload (actions/deploy-pages #458, open upstream). Hit three times on 2026-12-23; a later re-run worked. Workaround offered, not applied: split the workflow into separate build and deploy jobs.
7. Optional, from earlier sessions: Lady Marmalade English lines in 饿狼传说, gap ~02:54–03:21.
8. Minor: 梦 (884) lyrics have 夢め in three lines, as QQ wrote it; left unchanged.
9. Minor: manifest icons come from the 200×200 `logo-web.png`; a larger original logo would make them sharper. The owner has not sent one.
10. Minor: the Pages workflow uploads the whole repo (~23 MB with `archive/android-wrap/*.apk`). Harmless; the APK could be deleted if the owner wants.

## Closed / decided

- **Android PWA stopping after ~43 minutes (v181, 2026-12-24):** ColorOS killed Chrome, `am_kill … too many art pendingintentrecord` in `adb logcat -b events`. Mechanism (Chromium 159 source): each metadata / position / state update rebuilds the media notification with `FLAG_CANCEL_CURRENT`, one new PendingIntent per button; the page sent about 2,800–3,000 updates in 43 minutes. v181 sends only real changes. Owner's test in normal mixed use: about 90 minutes in one Chrome session. If a stop ever comes back, read the reason within a few minutes: `adb shell "logcat -b events -d | grep am_kill | grep com.android.chrome"` (ask the owner before each USB session).
- **Wrong picture on the lock-screen card (v182):** the card kept the first picture made for a song (the drawn placeholder) after the real cover had arrived. `disc-art.js` now hands the shown picture itself to `media-session.js`.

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
