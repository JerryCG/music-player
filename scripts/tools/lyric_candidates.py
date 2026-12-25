#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""List lyric candidates with track durations, and fetch a chosen candidate's LRC.

Use this when a song has several versions (studio / live / cover) and the right
lyrics must match the owner's mp3 length. `download_lyrics.py` picks by name only.

  # list versions (title | artist | album | duration) on NetEase, QQ, Kugou, LRCLIB
  uv run --python 3.14 python -X utf8 scripts/tools/lyric_candidates.py search "给电影人的情书 单依纯"

  # fetch one or more candidates by source:id (QQ uses the numeric songid)
  uv run --python 3.14 python -X utf8 scripts/tools/lyric_candidates.py fetch qq:286015987 netease:1495784715 lrclib:38485281 --out <dir>

Then copy the chosen file to lyrics/<mp3-basename>.lrc, check its timing with
scripts/tools/lrc_offset.py, and log it in lyrics/_report.json by hand.
Stdlib only. `-X utf8` keeps Korean/Japanese output from failing on a GBK console.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import sys
import urllib.parse
import urllib.request

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36"}


def get(url: str, headers: dict | None = None, data: bytes | None = None) -> str:
    h = dict(UA)
    h.update(headers or {})
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h), timeout=20) as r:
        return r.read().decode("utf-8", "replace")


def mmss(seconds: float) -> str:
    s = round(seconds or 0)
    return f"{s // 60}:{s % 60:02d}"


def qq_quick(q: str) -> None:
    d = json.loads(get("https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?" + urllib.parse.urlencode(
        {"key": q, "format": "json"}), {"Referer": "https://y.qq.com/"}))
    items = ((d.get("data") or {}).get("song") or {}).get("itemlist") or []
    if not items:
        print("  (no quick-search hits)")
        return
    body: dict = {"comm": {"ct": 24, "cv": 0}}
    for k, it in enumerate(items):
        body[f"s{k}"] = {"module": "music.pf_song_detail_svr", "method": "get_song_detail_yqq",
                         "param": {"song_type": 0, "song_id": int(it["id"])}}
    try:
        det = json.loads(get("https://u.y.qq.com/cgi-bin/musicu.fcg", {"Referer": "https://y.qq.com/",
                             "Content-Type": "application/json"}, json.dumps(body).encode()))
    except Exception:  # noqa: BLE001
        det = {}
    for k, it in enumerate(items):
        t = ((det.get(f"s{k}") or {}).get("data") or {}).get("track_info") or {}
        dur = mmss(t["interval"]) if t.get("interval") else "?:??"
        print(f"  qq:{it['id']}  {dur}  {it.get('name')} | {it.get('singer')} | {(t.get('album') or {}).get('name') or '-'}")


def search(q: str, limit: int) -> None:
    print("== NetEase (cloudsearch)")
    try:
        d = json.loads(get("https://music.163.com/api/cloudsearch/pc?" + urllib.parse.urlencode(
            {"s": q, "type": 1, "limit": limit, "offset": 0}), {"Referer": "https://music.163.com/"}))
        for s in (d.get("result") or {}).get("songs") or []:
            arts = "/".join(a.get("name") or "" for a in s.get("ar") or [])
            print(f"  netease:{s['id']}  {mmss(s.get('dt', 0) / 1000)}  {s['name']} | {arts} | {(s.get('al') or {}).get('name')}")
    except Exception as e:  # noqa: BLE001
        print("  error:", e)

    print("== QQ Music (client_search; pub = release date)")
    try:
        t = get("https://c.y.qq.com/soso/fcgi-bin/client_search_cp?" + urllib.parse.urlencode(
            {"w": q, "p": 1, "n": limit, "format": "json", "cr": 1}), {"Referer": "https://y.qq.com/"})
        d = json.loads(t[t.index("{"):t.rindex("}") + 1])
        import datetime as _dt
        for s in d["data"]["song"]["list"]:
            arts = "/".join(a.get("name") or "" for a in s.get("singer") or [])
            pub = s.get("pubtime") or 0
            pub = _dt.datetime.fromtimestamp(pub, _dt.UTC).strftime("%Y-%m-%d") if pub else "-"
            print(f"  qq:{s['songid']}  {mmss(s.get('interval', 0))}  {s['songname']} | {arts} | {s.get('albumname')} | pub {pub}")
    except Exception as e:  # noqa: BLE001
        # client_search returned HTTP 500 on 2026-12-24 (it worked on 2026-12-23); fall back to
        # the quick-search box (few hits, weak for Korean) plus song details for the durations.
        print("  client_search error:", e, "-> quick search fallback")
        try:
            qq_quick(q)
        except Exception as e2:  # noqa: BLE001
            print("  quick search error:", e2, "(search y.qq.com in a browser and use `fetch qq:<songid>`)")

    print("== Kugou")
    try:
        # http on purpose: mobilecdn's https certificate does not match its hostname
        d = json.loads(get("http://mobilecdn.kugou.com/api/v3/search/song?" + urllib.parse.urlencode(
            {"format": "json", "keyword": q, "page": 1, "pagesize": limit})))
        for s in d["data"]["info"]:
            print(f"  kugou:{s['hash']}  {mmss(s.get('duration', 0))}  {s['songname']} | {s['singername']} | {s.get('album_name')}")
    except Exception as e:  # noqa: BLE001
        print("  error:", e)

    print("== LRCLIB (many entries copy another version's timing; check before trusting)")
    try:
        for s in json.loads(get("https://lrclib.net/api/search?" + urllib.parse.urlencode({"q": q})))[:limit]:
            print(f"  lrclib:{s['id']}  {mmss(s.get('duration') or 0)}  {s['trackName']} | {s['artistName']} | "
                  f"{s.get('albumName')} | synced={bool(s.get('syncedLyrics'))}")
    except Exception as e:  # noqa: BLE001
        print("  error:", e)


def fetch(ids: list[str], out: str) -> None:
    os.makedirs(out, exist_ok=True)
    for sid in ids:
        src, _, i = sid.partition(":")
        parts: dict[str, str] = {}
        if src == "qq":
            d = json.loads(get("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?" + urllib.parse.urlencode(
                {"nobase64": 1, "g_tk": 5381, "musicid": i, "format": "json"}), {"Referer": "https://y.qq.com/"}))
            parts = {"": d.get("lyric") or "", "_trans": d.get("trans") or ""}
        elif src == "netease":
            d = json.loads(get(f"https://music.163.com/api/song/lyric?id={i}&lv=1&kv=1&tv=-1",
                               {"Referer": "https://music.163.com/"}))
            parts = {"": (d.get("lrc") or {}).get("lyric") or "", "_trans": (d.get("tlyric") or {}).get("lyric") or ""}
        elif src == "lrclib":
            d = json.loads(get(f"https://lrclib.net/api/get/{i}"))
            parts = {"": d.get("syncedLyrics") or d.get("plainLyrics") or ""}
        else:
            print(f"{sid}: unknown source (use qq:, netease: or lrclib:)")
            continue
        for suffix, text in parts.items():
            text = html.unescape(text).replace("\r\n", "\n").strip()
            if not text:
                continue
            path = os.path.join(out, f"{src}_{i}{suffix}.lrc")
            with open(path, "w", encoding="utf-8") as f:
                f.write(text + "\n")
            print(f"{sid}{suffix}: {len(text.splitlines())} lines -> {path}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("search", help="list candidates with durations")
    s.add_argument("query")
    s.add_argument("--limit", type=int, default=30)
    f = sub.add_parser("fetch", help="download candidates' LRC by source:id")
    f.add_argument("ids", nargs="+")
    f.add_argument("--out", required=True, help="folder for the downloaded .lrc files")
    a = ap.parse_args()
    if a.cmd == "search":
        search(a.query, a.limit)
    else:
        fetch(a.ids, a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
