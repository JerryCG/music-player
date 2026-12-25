# Latest status — 果子狸のMusic Player

The single, always-current summary across all sessions. **Overwrite it at the end of every session**; do not add dates or session names to this file's name. Per-session history goes in `notes/sessions/` (one memo per session, never rewritten). The operating manual is [`AGENTS.md`](../AGENTS.md); where the two disagree on a fact, check git and the live site.

Last updated: 2026-12-24 (end of the session that started 2026-11-25; memo: [`sessions/2026-11-25_to_2026-12-24.md`](sessions/2026-11-25_to_2026-12-24.md)).

---

## Start here (next session)

1. Read `AGENTS.md`, then this file. `git status` and `git log --oneline -5` should match the snapshot below.
2. Ask the owner how Android background playback has been since **v176** (silent bridge, open item 1). If anything still stops or stutters, ask them to open `https://jerrycg.github.io/music-player/?log` in Chrome, tap **Copy** and paste it.
3. Then carry on with whatever the owner asks; usually song adds (checklist in `AGENTS.md`).

## Snapshot

| | |
|--|--|
| Live | https://jerrycg.github.io/music-player/ (push to `main` deploys via `.github/workflows/static.yml`) |
| Catalog | 888 entries, ids 1–889, gap at 676. Last id **889** (南男北女 / 朴基英). Next **890** |
| Service worker | `mp-shell-v179` (next bump v180) |
| Lyrics | `_report.json`: total 880, ok 828, miss 52. `lyrics-map.js`: 836 tracks |
| Python | 3.14 only, via uv. Repo scripts are stdlib-only; `scripts/tools/lrc_offset.py` needs `--with numpy --with soundfile` |
| Last song work | 2026-12-23: 给电影人的情书 (888), 南男北女 (889), 半妖 犬夜叉 → Epic |

## Open items (most important first)

1. **Android PWA background playback — waiting for the owner's phone test of v176.**
   - History: v173 visualizer moved to `captureStream` (owner: fine) → v174 gentler stall recovery, whole next track prefetched into memory, idle UI while hidden → v175 accept pauses from outside the page instead of fighting them (that loop caused stutter and a flashing lock-screen card), plus the `?log` playback log → v176 an Android-only silent looping WAV "bridge" from 2 s before a song ends until 1 s after the next one plays.
   - Cause behind v176 (read in Chromium source): Chrome hides its media notification 500 ms after the last player stops and drops its foreground service; Android 15+ then refuses audio focus to a background app, so Chrome paused the next song after about a second. Files: `MediaSessionHelper.java` (`HIDE_NOTIFICATION_DELAY_MILLIS`), `MediaNotificationController.java` (`shouldBeForeground`), `AudioFocusDelegate.java`, `media_session_impl.cc`.
   - If problems remain, the next thing to try is dropping the lyric line from the lock-screen card's album field: every lyric change makes Chrome rebuild the whole notification.
2. **Known limitation, no fix from the page:** after a pause, the lock-screen play button can be refused (Chrome leaves the foreground as soon as media pauses and asks Android for focus before the page sees the tap). Resuming inside the app always works. The owner has been told.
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
- Drop the lock-screen lyric line if background playback still misbehaves on Android.
