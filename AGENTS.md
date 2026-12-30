# AGENTS.md — 果子狸のMusic Player

Read this before changing the app. Prefer live git/repo state over any chat memory if they disagree.

**Next:** read [`notes/LATEST.md`](notes/LATEST.md) — current status, open items, decisions and the handoff from the last session. Session memos live in `notes/sessions/`.

Personal static GitHub Pages PWA for [JerryCG](https://github.com/JerryCG). **Push to `main` is the live site.** Audio files live in a separate repo.

| | |
|--|--|
| App | 果子狸のMusic Player |
| Workspace | `D:\cheng\Projects\music-player` |
| Code | `JerryCG/music-player` (`main`) |
| Audio | `JerryCG/music-collection-db` (`music/*.mp3`) |
| Live | https://jerrycg.github.io/music-player/ |
| Brand | black / gold; Chinese + multi-language catalog |

There is no backend, no bundler, no tests. Edit JS/CSS/HTML, bump the service worker cache, push.

---

## Current status (keep this current)

Update this section on every catalog/SW change.

- **HEAD:** *Even loudness, easier search, and gold where it belongs.* (confirm the hash with `git log --oneline -1`)
- **Catalog:** last id **904** (主角 / 那英). Next new track = **905**.
- **Track count:** 903 entries. IDs 1–904 with a **gap at id 676** (never reuse 676).
- **SW cache:** `mp-shell-v212` in `sw.js`. Bump on every catalog, lyrics-map, or shell change.
- **Working tree:** keep `main` clean except the in-progress add.
- **Python:** 3.14 only, managed by uv (`python` resolves to it). The scripts are stdlib-only; do not install other versions. Use:

  ```bash
  uv run --python 3.14 python scripts/download_lyrics.py --ids 905
  uv run --python 3.14 python scripts/build_lyrics_map.py
  uv run --python 3.14 python scripts/shift_lrc.py lyrics/foo.lrc --delta -0.2 --rebuild-map
  ```

After a deploy, the open player shows a small line “New version · tap to load” (`offerUpdate` in `js/app.js`); otherwise the next opening has it. Files are replaced only together with a new cache name, so **a push without a bump never reaches the owner**.

---

## Architecture

Vanilla JS modules as IIFEs on `window` (`MPPlayer`, `MPLibrary`, …). `index.html` loads scripts in order; `js/app.js` boots.

| File | Role |
|------|------|
| `js/data/musics.js` | **Only catalog.** `{id,name,artist,genre,file,lufs}`. `lufs` is the measured loudness of the mp3. Genres/artists derived at runtime. |
| `js/data/lyrics-map.js` | Generated embed of every `lyrics/*.lrc`. Do not hand-edit. |
| `js/player.js` | `<audio>` playback, shuffle list, CDN failover, blob fallback, persist. **Place in the song:** saved every 10 s and when the page is left; `startAt(id, pos)` / `resumePoint` go there when the player is opened again or the same song gets another address. **No network:** `waitForNetwork()` keeps the song and tries again after 1 to 30 s and on `online`, for at most an hour (with the screen off only until Chrome freezes the page, about 90 s after the last sound; then it goes on when the player is opened); only a song that no server delivers although the network works is skipped (`skipBroken`). **Soft stop and start:** `pause()` fades out for 0.8 s and then really pauses (`pause(true)` at once), going on rises for 1.4 s, after an interruption 2.8 s. `audio.volume` = the owner's volume × `gain`, so read `MPPlayer.getVolume()` and never write `audio.volume` elsewhere. **Even loudness:** a third factor, `level`, turns every song above −14 LUFS (`TARGET_LUFS`) down to that level, set when a song is loaded; quieter songs and songs without `lufs` stay as they are. While `stopping`, `isPlaying()` is already false but the media card waits for the real pause, so the number of Media Session updates stays the same. Chrome stops the song before the page hears of an interruption, so only the return can be soft. Prefetches the **whole next track** into a blob once the current one is past 12% and plays it from memory (no network in background). Stall recovery acts only if `currentTime` stopped moving; hidden-page load/stall timeouts are longer (12 s / 15 s). `play()` retries run only while a track is starting; a pause from outside the page during steady playback (Android audio focus, Chrome controls) is accepted, never fought (fighting it looped pause/play: stutter and a flashing lock-screen card). Android only: if Chrome does not resume by itself, `continueOnReturn()` goes on once when the owner opens the player again (0.8 s on screen, at most an hour later, never after the owner's own pause or the sleep timer, not if the owner had seen it paused on screen, and only in the copy of the player that played last). While interrupted and hidden, an inaudible Web Audio signal (−66 dBFS, from 25 s after the pause, at most 60 min: `startAwake` / `stopAwake`) stops Chrome from freezing the page after 90 s, so a Play command from the lock screen, earphones or an automation app still works. It asks for no audio focus and must never touch the Media Session. Chrome may resume by itself only within 10 min (`SYSTEM_RESUME_LIMIT_MS`: unplugged earphones look like any interruption) and never after `pause()` from the page (owner, sleep timer). Android only: a silent looping WAV "bridge" `<audio>` plays from 2 s before a song ends (or any source change) until 1 s after the next song is playing, so Chrome's media session never empties between songs |
| `js/library.js` | Genre/artist filters (exact + involves `+`), sort, table |
| `js/app.js` | Wire-up, keyboard, restore filters from **session** (not pending UI). The timeline and lyrics are not drawn while the page is hidden; they catch up on `visibilitychange` (a song paused meanwhile sends no `timeupdate`) |
| `js/lyrics.js` | Timed LRC from the embed; LRCLIB only if a file is missing. Tapping a line plays from it. Dragging the lyrics marks the middle line and shows the gold `#lyrics-seek` button (▶ time) for 3 s; tapping it plays from there |
| `js/lock-lyrics.js` | Android only, switch **Lock screen: off/on** above the lyrics, off by default. While the page is hidden and playing, one silent notification (tag `mp-lyrics`) shows the song name, the line being sung and the next line or translation. A fixed tag makes Chrome reuse its PendingIntents. Lines go out 0.3 s early (`LEAD_S`, measured on the owner's phone). `sw.js` handles tap, swipe and page close |
| `js/lock-art.js` | Round cover with a gold rim for that notification |
| `js/media-session.js` | Lock screen / headset. `disc-art.js` hands over the very picture the app shows (`setArtwork(track, canvas or image)`), copied at once to a 512×512 JPEG **blob** URL, so the card always matches the app; omit app logo when song art exists. Sends metadata, position and state **only when they change**: on Android each update costs Chrome new PendingIntents, and ColorOS kills Chrome when they pile up (open item 1). No lyric line on Android for the same reason |
| `js/disc-art.js` | Disc visual + iTunes cover cache |
| `js/sleep-timer.js` | Duration / N songs / end of selection. Survives a reload (sessionStorage `mp-sleep-timer`) and another pick; only “end of selection” ends with its selection |
| `js/search.js` | Multi-token search, best matches first. Accents and apostrophes are ignored, simplified = traditional = Japanese characters (`js/data/han-pairs.js`, made from OpenCC, licence beside it; it covers all everyday characters), and Chinese songs are found by the pinyin in their file name (a singer or title whose file name says something else goes into `ALSO`); an empty box offers the last six picks; `/` or `Ctrl K` opens it; playing from search resets filters to All + Random |
| `js/theme.js` | `dark` / `light`. The new theme opens as a circle from the button (view transition, 620 ms, the same effect as on the sibling site TennisVis); at once with reduced motion or an old browser |
| `js/audio-enhance.js` | Beat visualizer. Chrome/Edge: analyser taps `audio.captureStream()` so sound stays on the native `<audio>` output (background / lock screen); context suspended while hidden. Never route playback through `createMediaElementSource` on phones |
| `js/utils.js` | Audio URL candidates + localStorage helpers |
| `js/playback-log.js` | On-device playback log (`MPLog.add`): media events, pauses with their cause, source switches, page hide/freeze/reload. View, copy or clear it by opening the site with `?log` (Chrome tabs and the installed app share storage) |
| `sw.js` | App-shell cache **only** — never MP3s. A new version is fetched past Chrome's own file cache (GitHub Pages allows 10 minutes there), and one version is served as one set of files, whatever `?id=` or `?log` says. All sites on `jerrycg.github.io` share one storage, so it deletes only stores named `mp-shell-…` (Contemporary Art Hub: `art-hub-…`); keep that prefix |
| `fonts/` | Outfit, Cormorant Garamond (Latin, Cyrillic) and the four characters 果子狸の, all under the SIL OFL (`fonts/LICENCES.txt`). `@font-face` is at the top of `css/styles.css`; nothing comes from Google. Chinese, Japanese and Korean text uses the device's fonts |
| `icons/` | The logo, chosen by the owner on 2026-12-29: `logo.svg` (header) and `logo-small.svg` (32 px and below, no grooves). Made from them: `app-192/512.png` (rounded), `app-maskable-192/512.png` (full square, the mark inside the safe zone; also the media card without a cover), `app-touch-180.png`, `favicon-48.png`. Chrome changes the icon of an installed app only when the file **name** changes, so give a new drawing new names. The first logo is kept as `logo-web*.png`, `icon-*.png` and `maskable-*.png`; nothing loads them any more |
| `archive/` | Historical; **not** loaded by the site. Still append `archive/legacy-catalog/musics.js` when adding tracks. |

Audio URL order (`js/utils.js`): `raw.githubusercontent.com` (path + refs) → jsDelivr → Fastly. Blob `audio/mpeg` is last resort (ORB / range failures). Never use `github.com/.../blob/...?raw=true` for playback.

### Random / Loop

- Random = fixed Fisher–Yates `shuffleOrder`. Prev/next walk it. Reshuffle only after a **full pass** (toast: “All played — reshuffling”).
- Prev on first shuffle slot wraps to last of the **same** list.
- `MPPlayer.getRemainingInSession()` = remaining in current Loop index / Random shuffle pass (including current). Sleep “end of selection” uses this.

### Filters / restore

- Artist chips: click = exact, Enter = involves (`+`). Multi-chip OR.
- Persist `artistRules: [{value, mode}]` in `mp-player-state`. Never restore involves from the artist string alone (that turned `Alan Walker+` into `Alan Walker`).
- Reload restores **last played session** scope, not pending unplayed dropdown edits.

### localStorage keys

| Key | Purpose |
|-----|---------|
| `mp-player-state` | id, mode, position, genre, artist, artistMode, artistRules |
| `mp-volume` | 0–1 |
| `mp-theme` | `dark` / `light` |
| `mp-library-sort` | `id-asc` / `id-desc` / `title-asc` / `artist-asc` |
| `mp-library-list-open` | track table expanded |
| `mp-disc-covers-v2` | Song id → cover address, or the time when none was found (asked again after 30 days). Names are compared without accents, spaces and signs. If title and singer do not both fit, the lengths must agree within 2.5 s; among Latin names one of the two has to fit as well |
| `mp-recent-picks` | ids of the last six songs picked in the search |
| `mp-lock-lyrics` | `true` when lock-screen lyrics are switched on |
| `mp-last-copy` | id of the open copy of the player that played last |
| `mp-playback-log` | Newest 600 playback-log lines (`js/playback-log.js`) |

---

## Adding a track

Owner typically sends: **title, artist, genre, mp3 filename**. Commit and push right after the song is added and checked (standing permission from the owner, 2026-12-26; song adds only).

1. **CDN check** (do this first):

   ```bash
   curl.exe -sI "https://raw.githubusercontent.com/JerryCG/music-collection-db/main/music/<file>.mp3"
   ```

   If 404, probe close spellings (owner filenames sometimes typo). **Star Powder** was given as `starpower_…` but the CDN file is `starpowder_kiraramagic.mp3` — use the file that exists, tell the owner. You can still add catalog + lyrics while the mp3 is missing; **do not push** until 200 OK unless the owner insists.

2. Append **next id** to `js/data/musics.js` (compact one-liner) **and** `archive/legacy-catalog/musics.js` (legacy blob-URL object).

3. Lyrics:
   - Timed LRC: `uv run --python 3.14 python scripts/download_lyrics.py --ids <id>`
   - Then **restore** `lyrics/_report.json` and `lyrics/_misses.txt` (`git checkout -- lyrics/_report.json lyrics/_misses.txt`) and **surgically** add the new item. The download script rewrites the whole report (15k-line noisy diff).
   - Owner says “no lyrics” / Light Music / Kugou wrong-match → instrumental placeholder (see below).
   - Clean QQ junk: studio titles (`260812_Mastered A`), `版权所有` dumps. Keep 词/曲/编曲 credit lines.

4. `uv run --python 3.14 python scripts/build_lyrics_map.py`, and measure the loudness, which writes `lufs` into `musics.js` (also after replacing an mp3):

   ```bash
   uv run --no-project --python 3.14 --with numpy --with scipy --with av python -X utf8 scripts/tools/loudness.py <id>
   ```

5. Bump `const CACHE = 'mp-shell-vNNN'` in `sw.js` (currently **v212** → next **v213**).

6. Commit and push, then confirm the live site. Message style: `Add <artist> <title> with timed lyrics.` or `… with instrumental placeholder.`

### Genres (use these strings)

`Chinese Pop` · `Chinese Ancientry` · `Japanese Pop` · `Korean Pop` · `Western Pop` · `Electronic` · `Epic` · `Light Music`

### Filenames

Lowercase, no spaces: `{title}_{artist}.mp3`. Chinese titles often pinyin. Display title may add ` - PinOut OST` / ` - Smash Hit OST` **not** in the filename. Keep the owner’s title spelling (including Traditional Chinese) even if the rest of the catalog is Simplified.

### Instrumental placeholder

```
[ti:Title]
[ar:Artist]
[al:]
[by:]
[offset:0]
[00:00.00]Title - Artist
[00:01.00]纯音乐，请欣赏
```

Report item: `"source": "manual"`, `"meta": "instrumental-placeholder"`.

### Shift lyrics

Owner: “move 0.2s earlier” → negative delta. After each shift, rebuild map **and bump SW** even if the add is still uncommitted.

```bash
uv run --python 3.14 python scripts/shift_lrc.py lyrics/<file>.lrc --delta -0.2 --rebuild-map
```

`--anchor-text` / `--anchor-time` if they name a line. Script writes 3 decimal places. First vocal time is the number to report back.

---

## Lyrics pipeline

Sources in order: **NetEase → QQ → Kugou → LRCLIB**. Player reads the **embedded map**, not APIs (LRCLIB is a thin browser fallback for missing files only).

| Path | Role |
|------|------|
| `lyrics/<mp3-basename>.lrc` | Source of truth per track |
| `js/data/lyrics-map.js` | What the player loads |
| `lyrics/_report.json` | Coverage log. Keep PowerShell-ish formatting; surgical edits only |
| `lyrics/_misses.txt` | Current misses |

`lyrics/README.md` has extra command examples. Kugou can return a **wrong** instrumental (`June` / arkady sevidov). If `[ar:]` / `[ti:]` are not this song, replace with a placeholder.

**Picking the right version** (owner says “find the most suitable lyrics”, or names a live / OST / specific-length version):

1. Get the mp3 length (`uv run --no-project --python 3.14 --with mutagen python -c "import mutagen,sys;print(mutagen.File(sys.argv[1]).info.length)" file.mp3`).
2. `uv run --python 3.14 python -X utf8 scripts/tools/lyric_candidates.py search "<title> <artist>"` lists NetEase / QQ / Kugou / LRCLIB versions with durations. Prefer the official sheet of the version whose length matches. Many LRCLIB entries copy another version's timing.
3. `... lyric_candidates.py fetch qq:<songid> --out <scratch dir>`, copy to `lyrics/<mp3-basename>.lrc` (CRLF in the working tree like the others), then check timing against the audio: `uv run --no-project --python 3.14 --with numpy --with soundfile python -X utf8 scripts/tools/lrc_offset.py <mp3-basename>`. Shift with `shift_lrc.py --delta <offset>` when it is beyond ±0.1 s.
4. Log the item in `_report.json` by hand (`"source": "qq"`, meta says it was picked by hand and any shift).

Known script gaps (open, see `notes/LATEST.md`): `download_lyrics.py`'s `clean_title` cuts a title at 电影 / OST / 主题曲 / 片尾曲 / 推广曲 / 插曲 / 原声 even inside the real title (给电影人的情书 → 给), and its NetEase search (`/api/search/get/web`) fails, so QQ usually supplies lyrics.

---

## Do / don’t

- Change only what the owner asked. Catalog adds are the usual task.
- Verify CDN HEAD before calling a new track playable.
- Bump SW whenever `musics.js`, `lyrics-map.js`, or shell assets change.
- After UI/layout/state changes, verify in the browser if tools exist; otherwise say you could not.
- **Do not** commit unless asked (song adds are pre-approved, see above). **Do not** rewrite `_report.json` with `json.dump`.
- **Do not** cache MP3s in the service worker.
- **Do not** add a bundler, framework, or backend.
- **Do not** reuse id **676**.
- `archive/android-wrap/果子狸のMusic Player.apk` is a leftover Android wrap — not how the live app ships.

---

## Open items

Full list with history and decisions: [`notes/LATEST.md`](notes/LATEST.md). Short form:

1. **Android background playback — solved in v181, keep it that way.** ColorOS 17 on the owner's phone (OPPO, Android 17, Chrome 159) kills Chrome with "too many art pendingintentrecord" when the media card is updated again and again: every Media Session update makes Chrome create new PendingIntents. v181 sends only real changes (about 4 per song) and passed a 90-minute test on 2026-12-24 (before: killed after 43 minutes, twice). **Never add a repeating Media Session update on Android.** The network-drop fix is built but not in the repo; the owner has not approved it yet. Details: `notes/LATEST.md`.
2. Optional: Lady Marmalade English lines in 饿狼传说 gap ~02:54–03:21.
3. `download_lyrics.py` title-cleaner and NetEase-search bugs (above). The owner has not decided on a fix.
4. Pages deploy can fail with “No artifacts named github-pages” (actions/deploy-pages #458); re-running the run fixes it.

---

## Owner working style

- Adds songs one (or a few) at a time, then lyrics-timing tweaks, then “please commit and push”.
- May say “you do not need lyrics” (placeholder).
- May type a filename that 404s; check CDN variants.
- After push: remind them to tap “New version” in the player, or to close and open it again.
- Write in affirmative language. Do not contrast with alternatives they did not mention.
