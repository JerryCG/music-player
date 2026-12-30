# 果子狸のMusic Player

Personal music collection player for [JerryCG](https://github.com/JerryCG). Audio files live in the separate repo [`music-collection-db`](https://github.com/JerryCG/music-collection-db).

**Live site:** https://jerrycg.github.io/music-player/

**Agent / takeover notes:** [`AGENTS.md`](AGENTS.md) — architecture, add-track checklist, lyrics, SW cache, current catalog id. Read that before changing the app. Current status, open items and session handoffs: [`notes/LATEST.md`](notes/LATEST.md).

## Features

- Filter by genre / artist (derived automatically from the catalog)
- Random and loop play modes
- Text search (multi-token, keyboard navigation)
- Dark (black & gold) / light themes (first visit follows system, then toggles)
- Lyrics from pre-downloaded local LRC files (batch: NetEase / QQ / Kugou / LRCLIB)
- Media Session API — lock screen / notification / headset / car media keys
- Progress bar, volume, beat visualizer, dynamic disc art
- PWA installable shell (service worker caches app assets only, not MP3s)
- Deep links: `?id=12`
- Keyboard shortcuts: Space, ←/→ (±5s), N/P, M (random/loop), `/` search, L, T, S

## Audio delivery (ORB fix)

Tracks are streamed from `raw.githubusercontent.com` (CORS + range requests), **not** from `github.com/.../blob/...?raw=true`, which goes through HTML redirects and often fails in Chrome with `net::ERR_BLOCKED_BY_ORB`.

If a stream still fails, the player falls back to fetching the file and playing it as an `audio/mpeg` blob URL.

## Lyrics & covers

This is a **static** GitHub Pages app. Lyrics are **downloaded offline** into this repo so playback does not hammer third-party APIs.

| Source | Role |
|--------|------|
| **`lyrics/<same-as-mp3>.lrc`** in this repo | Primary — one file per catalog track |
| Batch script `scripts/download_lyrics.py` | NetEase → QQ Music → Kugou → [LRCLIB](https://lrclib.net/) |
| LRCLIB (browser, thin) | Only if a local file is missing (new tracks) |
| iTunes Search | Optional disc cover art |

**Every catalog track is attempted** (including Light Music). Instrumentals may still end up with no file or weak matches — check `lyrics/_misses.txt` after a run.

### Refresh / fill lyrics (local machine)

You do **not** need the download script at play time. The player reads an **embedded map** (`js/data/lyrics-map.js`) built from the LRC files.

```bash
# Python 3.14 via uv on the owner machine (scripts are stdlib-only):
uv run --python 3.14 python scripts/download_lyrics.py              # fill lyrics/*.lrc
uv run --python 3.14 python scripts/download_lyrics.py --ids 12,35  # subset
uv run --python 3.14 python scripts/download_lyrics.py --report-only
uv run --python 3.14 python scripts/build_lyrics_map.py             # pack → js/data/lyrics-map.js
uv run --python 3.14 python scripts/shift_lrc.py lyrics/foo.lrc --delta -0.2 --rebuild-map
```

Outputs: `lyrics/*.lrc`, `js/data/lyrics-map.js`, plus tracking files:

- `lyrics/_report.json` — full-catalog history (merged on every run, not replaced by subsets)
- `lyrics/_misses.txt` — current misses only (updated when you fill or add tracks)

Hard-refresh the page (or wait for SW cache bump) after updating the map.

## Project layout

```
index.html                 # page shell
css/styles.css             # themes + layout
js/
  data/musics.js           # single catalog (see AGENTS.md for last id)
  app.js                   # bootstrap
  player.js                # playback + preload
  library.js               # cascading genre/artist filters
  search.js
  lyrics.js
  disc-art.js              # procedural + cover art on the disc
  media-session.js
  audio-enhance.js         # visualizer
  theme.js
  utils.js
  playback-log.js          # on-device playback log (open the site with ?log)
manifest.webmanifest
icons/                     # the logo: logo.svg, logo-small.svg, and the app icons made from them
sw.js                      # app-shell cache only
logo-web*.png              # the first logo, kept but not loaded
lyrics/                    # one .lrc per track + _report.json / _misses.txt
scripts/                   # lyrics download / map build / shift (stdlib Python)
  tools/                   # version matching: candidates with durations, offset check
notes/                     # LATEST.md (current status) + sessions/ (one memo per session)
archive/                   # historical files only (not loaded by the site)
```

Adding a song: follow the checklist in [`AGENTS.md`](AGENTS.md) (catalog + LRC + lyrics-map + SW cache bump + CDN check). Genres and artists update automatically from the catalog.

## Local preview

Serve the folder over HTTP (required for modules, SW, and CORS-related features), e.g. any static file server on `127.0.0.1`.

## License / rights

Personal non-commercial listening collection. Rights remain with original artists and rights holders. Contact: chengguojerry@gmail.com
