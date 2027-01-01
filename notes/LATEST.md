# Latest status — 果子狸のMusic Player

The single, always-current summary across all sessions. **Overwrite it at the end of every session**; do not add dates or session names to this file's name. Per-session history goes in `notes/sessions/` (one memo per session, never rewritten). The operating manual is [`AGENTS.md`](../AGENTS.md); where the two disagree on a fact, check git and the live site.

Last updated: 2026-12-31 (烂奇迹 (905) added, with timed lyrics from a file the owner saved, v214; before that: even loudness, easier search, gold timeline and volume, list opens at the playing song, v212; the player and Contemporary Art Hub no longer delete each other's stored files, v211; five fixes from the full check, v210: place in the song, waiting for the network, new-version line, sleep timer, covers; new logo, v209; artist of Endeavors corrected to MitiS, v208; slower fades, 0.8 s out, 1.4 s in, 2.8 s after an interruption, v207; the name on two lines and built-in fonts, v206; soft pause and resume, spotlight for day and night, better search, v205; nine songs have timed lyrics from files the owner saved: 10, 14, 19, 20, 34, 35, 77, 99, 102, v204; 主角 has timed lyrics from a file the owner saved, v203; clearer disclaimer, I Can Only Imagine timed, two mismatched lyric files removed, v202; 主角 added without a lyric file, v201; before that: 过活, 还你茉莉, 向日葵朝着夜, MEMORIA (Fate/Zero ED), To the Beginning (Fate/Zero OP), 空は高く風は歌う (天高云阔风语如歌) (Fate/Zero ED) added, v199; then the lyrics audit of all 902 songs, v200; player behaviour as in v185). Memo of the session before: [`sessions/2026-11-25_to_2026-12-24.md`](sessions/2026-11-25_to_2026-12-24.md).

---

## Start here (next session)

1. Read `AGENTS.md`, then this file. `git status` and `git log --oneline -5` should match the snapshot below.
2. Ask the owner how the lock-screen lyrics (v182) work in the installed app, and whether playback still runs without a stop (open item 1). Long logs cannot be pasted through WeChat / QQ: read `?log` over USB instead, or ask for the last lines.
3. Then carry on with whatever the owner asks; usually song adds (checklist in `AGENTS.md`).

## Snapshot

| | |
|--|--|
| Live | https://jerrycg.github.io/music-player/ (push to `main` deploys via `.github/workflows/static.yml`) |
| Catalog | 904 entries, ids 1–905, gap at 676. Last id **905** (烂奇迹 / 杨羊烊). Next **906** |
| Service worker | `mp-shell-v214` (next bump v215) |
| Lyrics | `_report.json`: total 896, ok 856, miss 40. `lyrics-map.js`: 866 tracks |
| Python | 3.14 only, via uv. Repo scripts are stdlib-only; `scripts/tools/lrc_offset.py` needs `--with numpy --with soundfile` |
| Last song work | 2026-12-26: 后来的我们 (891), 海洋 (892), 如河 (RIVER FLOW) (893), 问情 (894); 2026-12-27: Unethical (895), 在夜里跳舞 (896), 珠玉 (897); 2026-12-28: 过活 (898), 还你茉莉 (899), 向日葵朝着夜 (900), MEMORIA (Fate/Zero ED) (901), To the Beginning (Fate/Zero OP) (902), 空は高く風は歌う (天高云阔风语如歌) (Fate/Zero ED) (903); 2026-12-29: 主角 (904); 2026-12-31: 烂奇迹 (905) |

## Open items (most important first)

1. **Lock-screen lyrics (v182) — live, waiting for the owner's experience in the installed app.**
   - Trial on 2026-12-25 on the owner's phone (Chrome tab over USB): over an hour with lyrics in one Chrome session, the same three PendingIntents throughout, lines typically 0.02 s off the singing (11 line changes). The owner said it looks great.
   - Phone settings it needs: notifications shown on the lock screen for Chrome (the installed app may have its own entry); and "always allow" once when Chrome warns about 疑似垃圾内容 for the site.
   - Layout: ColorOS shows two rows. Chrome puts the site address beside the first one and a page cannot move it, so the first row has the song name (shortened when too long) and the second the line being sung. `ROW1` / `ROW2` are measured on the owner's lock screen. About 96% of the lyric lines and 84% of the song names fit (estimate).
   - Dragging on the lock screen is not possible for a website notification; dragging works in the app.
   - In tests never let real notifications appear on the owner's PC: replace `showNotification` with a stand-in.
2. **Music does not come back by itself after a RedNote live stream (直播) — the owner wants it back without opening the player and with nothing appearing on screen. v185 live; the automatic Play is still open.**
   - **Measured on the phone over USB, 2026-12-25:** short RedNote videos ask for the sound temporarily (`req=2`); Android tells Chrome when they end and Chrome resumes. A live stream asks for good (`req=1`): Android takes Chrome off its list and tells nobody when the stream ends. A web page cannot notice it, and trying to play would cut off the stream.
   - v183: the time and lyric line are right at once on return. v184: opening the player continues the song (`continueOnReturn`, log line `continue-on-return`). v185 fixes a v184 fault seen in the phone's log at 21:16:35: a play and pause pair that Chrome had held back while the page was frozen erased the note, and the player stayed paused.
   - v185 also keeps the hidden, interrupted page awake for up to an hour (`startAwake`, log lines `awake-on` / `awake-off`). Proven on the phone: 153 s after a live stream took the sound, one Play sent to Chrome's media controls started the song in the hidden player; the sound was granted and not muted. Not measured: a full hour, battery.
   - **Next: something on the phone has to press Play.** Plan: MacroDroid (recipe given to the owner on 2026-12-25, not tested yet). Trigger: Music/Sound Playing, Stopped, only Chrome. Constraint: Compare Values, `{fg_activity_class}` contains `AlphaAudience` (RedNote's live screen, `com.xingin.alpha.audience.v2.AlphaAudienceActivityV2`). Actions: Wait Until Trigger (App Activity Closed, contains `AlphaAudience`, cancel after 1 hour), wait 2 s, Control Media Session: Play, Chrome. Do not wait for "sound stopped": the keep-awake signal counts as sound, and RedNote may keep holding the sound after closing. Test it on the phone: an app may have fewer rights than USB. Opening the player for 4 s also worked, but the owner does not want anything to pop up. Last resort: a real Android app.
   - After a call or another app's sound of more than 10 minutes the music waits for Play or for the player to be opened (otherwise it could start aloud on the speaker long after the earphones were unplugged). Log line `system-resume-refused`.
   - Accepted: opening the player within an hour also continues after the earphones disconnected or during a call; an earphone tap during a stream may start the music over it.
   - Android notes "background playback would be muted" for Chrome on this phone: noted only, not muted (`mutedState` none). The silent playback suspected on 2026-12-24 was most likely not real.
   - Launching the installed player by its icon while it is already open reloads the page, and a reload always starts playing (since v210 inside the song, not at its beginning).
   - Fixed in v210: music that was paused from outside during a stall no longer starts by itself when the player switches to another address.
3. **No network — the core is in v210, long outages with the screen off are still open.** v210 keeps the song, tries again and lets Pause hold (tested on a computer: refused, hanging and cut connections). Not tried on the phone yet: one flight-mode test. Still open: with the screen off Chrome freezes the page about 90 s after the last sound, so after a longer outage the music goes on when the player is opened. History: reproduced in desktop Chrome with Android's page freezing switched on: if the network fails at a song change while hidden, the player skips through songs, then Chrome freezes the page about 90 s after the last sound and it stays silent. (The phone's log shows the same 90 s freeze after a pause.) Planned: retry the same song with growing delays, a very quiet (not silent) bridge while hidden, prefetch back-off, download timeouts, a sturdier log with a "last alive" record.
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
9. New logo since v209 (`icons/logo.svg`). The owner chose it from several drafts: about music, no animals, with sky blue. Chrome asks on the phone before it changes the icon of the installed app; installing the app again also works.
10. Minor: the Pages workflow uploads the whole repo (~23 MB with `archive/android-wrap/*.apk`). Harmless; the APK could be deleted if the owner wants.

11. **Lyrics audit (2026-12-28, v200), rest open.** All 902 songs were checked by speech recognition, a singing curve and a sound classifier. Published with the owner's OK: 163 files retimed (words unchanged, lines not sung in that version left out), 77 tracks without sung words got the placeholder, 27 files with the words of another recording removed, and the Freesia file that had been stored under id 121 moved to id 66.
   - Without a lyric file (40 in `lyrics/_misses.txt`): the player asks LRCLIB by itself. 346 and 398 have a title-only file ("暂无歌词"), because LRCLIB returns words of another recording for them. When the owner sends a lyric file, fit its timing with `lrc_offset.py`.
   - Timing not solved, left as it was: 11, 26, 31, 97, 174, 175, 180, 188, 253, 274, 288, 419, 513, 515, 548, 560, 574, 642, 714, 774, 775, 822.
   - Audio the owner may replace: 171, 274, 770, 100, 396, 469, 541 (muffled or mono); 155, 188, 748, 742 (break off); 85, 243 (50 kbps); 3, 758 (distorted); 288, 271 (excerpts). A replaced file needs its lyrics retimed.

## Closed / decided

- **The music database stays public** (owner, 2026-12-30). A private one would play only on devices holding a GitHub key, so visitors would hear nothing. Do not switch `music-collection-db` to private: the live player reads it without a login and would skip from song to song in silence.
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
- After every push: wait for the deploy, confirm the live `sw.js` cache name, remind the owner to tap “New version” in the player or to open it again.
- Plain, affirmative wording; no contrasts with options they did not mention.

## Ideas for later (only if the owner asks)

- Fix the two `download_lyrics.py` bugs and add optional duration matching (mp3 length vs candidate length).
- Split the Pages workflow into build and deploy jobs.
- "Previous" based on play history: in Random mode, previous on the first shuffle slot jumps to an unheard song.
