/**
 * Icon for the lock-screen lyrics: the song's cover as a round disc with a thin gold rim.
 *
 * Draw it once per song and pass the same URL with every line. It is a blob: URL because
 * Chrome writes the icon address into its notification database on each update: a data: URL
 * would add the whole picture (tens of KB) per lyric line.
 */
(function () {
  /** Android shows it at 48 dp; Chrome scales anything above 64 dp down without smoothing */
  const SIZE = 192;
  let current = '';

  function ring(ctx, radius, width, style) {
    ctx.beginPath();
    ctx.arc(SIZE / 2, SIZE / 2, radius, 0, Math.PI * 2);
    ctx.lineWidth = width;
    ctx.strokeStyle = style;
    ctx.stroke();
  }

  /**
   * @param {CanvasImageSource} source cover (same origin, blob or CORS) or the #disc-art canvas
   * @returns {string} blob: URL of a PNG with transparent corners. Throws when the page may
   *   not read the picture (loaded without CORS).
   */
  function disc(source) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const mid = SIZE / 2;

    // Cover, a little enlarged so that the rim drawn on #disc-art falls outside
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    const scale = (SIZE * 1.02) / Math.min(w, h);
    ctx.save();
    ctx.beginPath();
    ctx.arc(mid, mid, mid - 6, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#12100c';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, mid - (w * scale) / 2, mid - (h * scale) / 2, w * scale, h * scale);
    ctx.restore();

    // Dark line inside the rim: separates it from bright covers. The rim runs from light to
    // deep gold, so one end stands out on a dark lock screen and the other on a light one.
    const gold = ctx.createLinearGradient(0, 0, SIZE, SIZE);
    gold.addColorStop(0, '#f3d778');
    gold.addColorStop(0.5, '#d4af37');
    gold.addColorStop(1, '#9a7209');
    ring(ctx, mid - 9, 4, 'rgba(5, 5, 5, 0.75)');
    ring(ctx, mid - 4.5, 7, gold);

    const old = current;
    current = MPUtils.canvasToBlobUrl(canvas, 'image/png');
    // Later: Chrome may still be reading the old one
    if (old) {
      setTimeout(function () {
        URL.revokeObjectURL(old);
      }, 10000);
    }
    return current;
  }

  window.MPLockArt = { disc: disc };
})();
