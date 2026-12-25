# Archive (not used by the live site)

Historical / unused files kept for reference only. **Nothing under `archive/` is loaded by `index.html` or the service worker.**

## `pre-cleanup/`

Files removed in the cleanup commit so the repo root stays focused on the current app:

| Path | Notes |
|------|--------|
| `js/musics.js` | Tiny deprecation stub (post-migration) |
| `js/artists.js` | Deprecation stub |
| `js/genres.js` | Deprecation stub |
| `logo.png` | Unused logo variant (site uses `logo-web*.png`) |
| `plan.txt` | Old session notes |
| `static-vs-dynamic.png` | Unreferenced diagram |

## `lyrics-batch-2026-08/`

| Path | Notes |
|------|--------|
| `download_lyrics.log` | Console log (UTF-16) of the first full lyrics batch run, 2026-08-03, 849 tracks. Moved from `scripts/` on 2026-12-24; the script does not write it. |

## `android-wrap/`

| Path | Notes |
|------|--------|
| `果子狸のMusic Player.apk` | Old Android wrapper of the site (about 23 MB). Not how the app ships: the owner installs the PWA from the live site. Moved from the repo root on 2026-12-24. Everything in the repo, `archive/` included, is still uploaded by the Pages workflow. |

## `legacy-catalog/`

Full pre-migration data files from git `01ce83a` (original page structure):

| Path | Notes |
|------|--------|
| `musics.js` | Full `getMusics()` list with GitHub blob URLs |
| `artists.js` | Hand-maintained artist index |
| `genres.js` | Hand-maintained genre index |

**Live catalog:** `js/data/musics.js`. Prefer that file for any production edits. Use `legacy-catalog/` only if you need to compare or recover old fields. Current last id is in [`AGENTS.md`](../AGENTS.md).
