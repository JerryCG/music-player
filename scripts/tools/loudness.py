"""Measure how loud songs are and write it into js/data/musics.js as `lufs`.

The player turns louder songs down to the same level with it (TARGET_LUFS in js/player.js).
Run it after adding a song, and again when an mp3 has been replaced:

  uv run --no-project --python 3.14 --with numpy --with scipy --with av python -X utf8 scripts/tools/loudness.py 905
  ... loudness.py            every song that has no value yet
  ... loudness.py 905 --file path/to/song.mp3     use a local file
"""
import io
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import av
import numpy as np
from scipy.signal import lfilter

MUSICS = Path(__file__).resolve().parents[2] / "js" / "data" / "musics.js"
RAW = "https://raw.githubusercontent.com/JerryCG/music-collection-db/main/music/"
LINE = re.compile(r'(\{id:(\d+),[^\n]*?file:"([^"]+)")(?:,lufs:(-?[\d.]+))?\}')


def k_weighting(rate):
    """The two filters of ITU-R BS.1770 for any sample rate."""
    k = np.tan(np.pi * 1681.974450955533 / rate)
    q, vh = 0.7071752369554196, 10 ** (3.999843853973347 / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    shelf = (
        [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0],
        [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0],
    )
    k, q = np.tan(np.pi * 38.13547087602444 / rate), 0.5003270373238773
    a0 = 1 + k / q + k * k
    high_pass = ([1, -2, 1], [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0])
    return shelf, high_pass


def decode(source):
    """All samples of a file or file object as (samples, channels), and the sample rate."""
    parts = []
    with av.open(source) as file:
        stream = file.streams.audio[0]
        rate = stream.codec_context.sample_rate
        same = av.AudioResampler(format="fltp", layout=stream.codec_context.layout, rate=rate)
        for packet in file.demux(stream):
            try:
                frames = packet.decode()
            except av.error.InvalidDataError:  # a damaged spot: the player skips it too
                continue
            parts += [f.to_ndarray() for frame in frames for f in same.resample(frame)]
    return np.concatenate(parts, axis=1).T.astype(np.float64), rate


def loudness(source):
    """Integrated loudness (LUFS, gated)."""
    x, rate = decode(source)
    if x.shape[1] == 1:  # one channel plays on both speakers
        x = np.repeat(x, 2, axis=1)
    for b, a in k_weighting(rate):
        x = lfilter(b, a, x, axis=0)
    hop = rate // 10
    n = len(x) // hop
    power = (x[: n * hop] ** 2).reshape(n, hop, -1).mean(1).sum(1)
    blocks = np.convolve(power, np.ones(4) / 4, "valid") + 1e-12  # 400 ms, every 100 ms
    level = -0.691 + 10 * np.log10(blocks)
    loud = blocks[level > -70]
    gate = -0.691 + 10 * np.log10(loud.mean()) - 10
    return round(float(-0.691 + 10 * np.log10(blocks[level > max(gate, -70)].mean())), 1)


def main():
    args = sys.argv[1:]
    local = args.pop(args.index("--file") + 1) if "--file" in args else None
    ids = {int(a) for a in args if a != "--file"}
    if local and len(ids) != 1:
        sys.exit("--file needs exactly one song id")
    text = MUSICS.read_bytes().decode("utf-8")
    found = {int(m[2]): (m[3], m[4]) for m in LINE.finditer(text)}
    for i in sorted(ids or (i for i, (_, old) in found.items() if old is None)):
        if i not in found:
            sys.exit(f"no song with id {i}")
        name, old = found[i]
        source = local
        if not local:
            with urllib.request.urlopen(RAW + urllib.parse.quote(name), timeout=60) as r:
                source = io.BytesIO(r.read())
        value = loudness(source)
        if value != value:  # nan
            sys.exit(f"{i} {name}: no sound found, nothing written")
        text = LINE.sub(lambda m: f"{m[1]},lufs:{value:g}}}" if int(m[2]) == i else m[0], text)
        print(i, name, "was", old, "now", value)
    MUSICS.write_bytes(text.encode("utf-8"))


if __name__ == "__main__":
    main()
