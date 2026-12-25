#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Estimate how many seconds an LRC is off from the actual mp3, by listening for the singer.

It compares the centre (mid) channel with the sides in the vocal band: a lead vocal is
mixed in the centre, so mid/side rises while she or he sings. The lyric lines are scored
against that curve for every offset in a range. The printed offset is the value to pass
to `scripts/shift_lrc.py --delta` (positive = lyrics move later).

  uv run --no-project --python 3.14 --with numpy --with soundfile python -X utf8 \
      scripts/tools/lrc_offset.py nannanbeinv_piaojiying
  uv run ... scripts/tools/lrc_offset.py path/to/song.mp3 path/to/candidate.lrc --range -10 20

The first argument is an mp3 path, an https URL, or a catalog basename (downloaded from
the music-collection-db CDN into a temp folder). The LRC defaults to lyrics/<basename>.lrc.

Reading the result: a clear winner (e.g. 0.73 vs the next distinct offset 0.4) that the
per-block rows agree with (within ~0.3 s) is reliable. Blocks that disagree by seconds mean
the LRC belongs to a different arrangement or edit. Checked on 2026-12-23: 给电影人的情书
(official single, 0.0 s) and 南男北女 (Immortal Songs 2 rip with 4.8 s lead-in, +4.8 s).
Needs a stereo file; mono files give no usable signal.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import tempfile
import urllib.request

import numpy as np
import soundfile as sf

CDN = "https://raw.githubusercontent.com/JerryCG/music-collection-db/main/music/"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SKIP = re.compile(r"词|曲|编曲|作词|作曲|制作|混音|录音|发行|经纪|原唱|监制|\(Live\)| - ")


def resolve_mp3(arg: str) -> tuple[str, str]:
    if os.path.exists(arg):
        return arg, os.path.splitext(os.path.basename(arg))[0]
    base = os.path.splitext(os.path.basename(arg))[0]
    url = arg if arg.startswith("http") else CDN + base + ".mp3"
    path = os.path.join(tempfile.mkdtemp(prefix="lrc_offset_"), base + ".mp3")
    print(f"downloading {url}", flush=True)
    urllib.request.urlretrieve(url, path)
    return path, base


def vocal_curve(path: str) -> np.ndarray:
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    print(f"{x.shape[0] / sr:.1f} s, {sr} Hz, {x.shape[1]} channel(s)", flush=True)
    if x.shape[1] < 2:
        sys.exit("mono file: the mid/side vocal curve needs stereo")
    mid, side = (x[:, 0] + x[:, 1]) / 2, (x[:, 0] - x[:, 1]) / 2
    hop, win = sr // 100, 2048
    n = (len(mid) - win) // hop
    band = (np.fft.rfftfreq(win, 1 / sr) > 200) & (np.fft.rfftfreq(win, 1 / sr) < 4000)
    w = np.hanning(win)

    def bandpow(sig: np.ndarray) -> np.ndarray:
        out = []
        for s in range(0, n, 4000):
            m = min(4000, n - s)
            ii = np.arange(win)[None, :] + hop * (s + np.arange(m))[:, None]
            out.append((np.abs(np.fft.rfft(sig[ii] * w, axis=1))[:, band] ** 2).sum(1))
        return np.concatenate(out)

    pm, ps = bandpow(mid), bandpow(side)
    va = np.log10(pm + 1e-9) - np.log10(ps + 1e-9)
    va = np.convolve(va, np.ones(15) / 15, "same")
    loud = np.log10(pm + 1e-9)
    va[loud < np.percentile(loud, 5)] = np.median(va)  # silence carries no information
    return (va - va.mean()) / va.std()


def lyric_lines(path: str) -> list[tuple[float, float, str]]:
    rows = []
    for line in open(path, encoding="utf-8"):
        m = re.match(r"\[(\d+):(\d+(?:\.\d+)?)\](.*)", line)
        if m:
            rows.append((int(m.group(1)) * 60 + float(m.group(2)), m.group(3).strip()))
    rows.sort()
    seg = []
    for i, (t0, txt) in enumerate(rows):
        if txt and t0 > 0 and not SKIP.search(txt):
            t1 = rows[i + 1][0] if i + 1 < len(rows) else t0 + 5
            seg.append((t0, min(t1, t0 + 8), txt))
    return seg


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mp3", help="mp3 path, URL, or catalog basename")
    ap.add_argument("lrc", nargs="?", help="LRC to check (default lyrics/<basename>.lrc)")
    ap.add_argument("--range", nargs=2, type=float, default=(-10.0, 20.0), metavar=("LO", "HI"))
    a = ap.parse_args()
    mp3, base = resolve_mp3(a.mp3)
    lrc = a.lrc or os.path.join(ROOT, "lyrics", base + ".lrc")
    va = vocal_curve(mp3)
    seg = lyric_lines(lrc)
    if not seg:
        sys.exit(f"no timed lyric lines in {lrc}")

    def score(off: float, ss=None) -> float:
        tot, cnt = 0.0, 0
        for t0, t1, _ in seg if ss is None else ss:
            p, q = int((t0 + off) * 100), int((t1 + off) * 100)
            if p < 60 or q >= len(va):
                continue
            tot += va[p:q].mean() - va[p - 60:p].mean()  # sung line vs the 0.6 s before it
            cnt += 1
        return tot / max(cnt, 1)

    lo, hi = a.range
    res = sorted(((score(o), o) for o in np.arange(lo, hi + 1e-6, 0.05)), reverse=True)
    print("best offsets (seconds, score):", ", ".join(f"{o:+.2f} ({s:.2f})" for s, o in res[:6]))
    g = res[0][1]
    print(f"per block of 6 lines, searched within {g:+.2f} +/- 2 s:")
    for b in range(0, len(seg), 6):
        ss = seg[b:b + 6]
        s, o = max((score(o, ss), o) for o in np.arange(g - 2, g + 2 + 1e-6, 0.05))
        print(f"  lines {b + 1:2d}-{b + len(ss):2d} from {ss[0][0]:7.2f}s  best {o:+.2f} (score {s:.2f})  {ss[0][2][:16]}")
    print(f"suggested: scripts/shift_lrc.py {os.path.relpath(lrc, ROOT)} --delta {g:+.2f}   (skip if within +/-0.1)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
