/**
 * Media Session API — lock screen / notification / headset / car media keys
 *
 * Artwork (Android/Chrome):
 *  - Target size is ~512×512; tiny images are often ignored → falls back to app icon.
 *  - The picture is copied from the one the app shows (js/disc-art.js hands it over when it
 *    appears) into a blob: JPEG, in the same step: nothing is looked up or loaded again
 *    here, so the card cannot show another picture than the app.
 *  - When song art exists, do NOT also list the app logo (Android may pick the logo).
 *
 * Keep updates rare (Android). Chrome rebuilds the whole media notification for every
 * metadata, position or state update and creates a new PendingIntent for each of its
 * buttons (FLAG_CANCEL_CURRENT). ColorOS counts them and kills Chrome when they pile up
 * ("too many art pendingintentrecord"): one position update per second plus one per lyric
 * line stopped the music after about 43 minutes. So send only what really changed.
 */
(function () {
  const IS_ANDROID = /Android/i.test(navigator.userAgent || '');
  let currentLyric = '';
  /** Last metadata sent, to skip repeats */
  let sentMetadata = '';
  /** Last position sent; the system moves it forward by itself while playing */
  let sentPosition = null;
  let logoArtwork = [];
  /** Picture on the card, and the track it belongs to */
  let artUrl = '';
  let artTrackId = '';

  function init() {
    if (!('mediaSession' in navigator)) {
      console.info('Media Session API not supported');
      return;
    }

    let path = window.location.pathname;
    if (!path.endsWith('/')) path = path.replace(/\/[^/]*$/, '/');
    const base = window.location.origin + path;
    logoArtwork = [
      { src: new URL('icons/icon-192.png', base).href, sizes: '192x192', type: 'image/png' },
      { src: new URL('icons/icon-512.png', base).href, sizes: '512x512', type: 'image/png' },
    ];

    const handlers = {
      play: () => {
        try {
          MPPlayer.play();
        } catch (_) {}
      },
      pause: () => {
        try {
          MPPlayer.pause();
        } catch (_) {}
      },
      previoustrack: () => {
        try {
          MPPlayer.previous();
        } catch (_) {}
      },
      nexttrack: () => {
        try {
          MPPlayer.next(true);
        } catch (_) {}
      },
      seekbackward: (details) => {
        try {
          const p = MPPlayer.getProgress();
          MPPlayer.seek(Math.max(0, p.current - (details.seekOffset || 10)), false);
        } catch (_) {}
      },
      seekforward: (details) => {
        try {
          const p = MPPlayer.getProgress();
          MPPlayer.seek(p.current + (details.seekOffset || 10), false);
        } catch (_) {}
      },
      seekto: (details) => {
        try {
          if (details.seekTime != null) MPPlayer.seek(details.seekTime, false);
        } catch (_) {}
      },
      stop: () => {
        try {
          MPPlayer.pause();
          const a = MPPlayer.getAudio();
          if (a) a.currentTime = 0;
        } catch (_) {}
      },
    };

    function installHandlers() {
      for (const [action, handler] of Object.entries(handlers)) {
        try {
          navigator.mediaSession.setActionHandler(action, function (details) {
            if (window.MPLog) MPLog.add('media-key', action);
            handler(details);
          });
        } catch (e) {
          /* unsupported action */
        }
      }
    }
    installHandlers();

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      installHandlers();
      try {
        var t = window.MPPlayer && MPPlayer.getCurrentTrack && MPPlayer.getCurrentTrack();
        sentMetadata = '';
        if (t) updateMetadata(t);
      } catch (_) {}
    });
  }

  /**
   * Cover-fit into a 512×512 JPEG blob URL (Android notification target size).
   * Throws when the page may not read the picture (loaded without CORS).
   */
  function toSquareArtworkUrl(source) {
    var size = 512;
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    // Kept in normal memory: Android may end Chrome's graphics process in the background
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#1a1408';
    ctx.fillRect(0, 0, size, size);
    var sw = source.naturalWidth || source.width || size;
    var sh = source.naturalHeight || source.height || size;
    var scale = Math.max(size / sw, size / sh);
    var dw = sw * scale;
    var dh = sh * scale;
    ctx.drawImage(source, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return MPUtils.canvasToBlobUrl(c, 'image/jpeg', 0.92);
  }

  function applyMetadata(track, artEntries) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      const albumParts = [track.genre || '果子狸のMusic Player'];
      if (currentLyric) albumParts.push(currentLyric);
      const data = {
        title: track.name,
        artist: track.artist,
        album: albumParts.join(' · '),
        artwork: artEntries && artEntries.length ? artEntries : logoArtwork,
      };
      const key = JSON.stringify(data);
      if (key === sentMetadata) return;
      navigator.mediaSession.metadata = new MediaMetadata(data);
      sentMetadata = key;
    } catch (e) {
      console.warn('MediaMetadata failed', e);
    }
  }

  function updateMetadata(track) {
    if (!('mediaSession' in navigator) || !track) return;
    if (!artUrl || artTrackId !== String(track.id)) {
      applyMetadata(track, logoArtwork);
      return;
    }
    // Song art only — no logo fallback entries
    applyMetadata(track, [
      { src: artUrl, sizes: '512x512', type: 'image/jpeg' },
      { src: artUrl, sizes: '256x256', type: 'image/jpeg' },
    ]);
  }

  /**
   * The app now shows this picture for this track: put the same one on the card.
   * @param {object} track
   * @param {HTMLCanvasElement|HTMLImageElement} picture
   */
  function setArtwork(track, picture) {
    if (!('mediaSession' in navigator) || !track || !picture) return;
    var url;
    try {
      url = toSquareArtworkUrl(picture);
    } catch (_) {
      // Not readable here: let Chrome load the same address
      url = picture.src;
    }
    if (!url) return;
    var old = artUrl;
    artUrl = url;
    artTrackId = String(track.id);
    updateMetadata(track);
    if (window.MPLockLyrics) MPLockLyrics.setPicture(track, picture);
    // Later: Chrome may still be reading the old one
    if (old.indexOf('blob:') === 0) {
      setTimeout(function () {
        URL.revokeObjectURL(old);
      }, 10000);
    }
  }

  function updatePlaybackState(playing) {
    if (!('mediaSession' in navigator)) return;
    const state = playing ? 'playing' : 'paused';
    try {
      if (navigator.mediaSession.playbackState !== state) {
        navigator.mediaSession.playbackState = state;
      }
    } catch (_) {}
  }

  /**
   * Called on every timeupdate. Sends the position only when the system's own clock would
   * show the wrong time: new song, play / pause, seek, stall.
   */
  function updatePosition(progress) {
    if (!('mediaSession' in navigator)) return;
    if (!progress || !progress.duration || !Number.isFinite(progress.duration)) return;
    const now = performance.now();
    const paused = !!progress.paused;
    if (sentPosition && sentPosition.duration === progress.duration && sentPosition.paused === paused) {
      const expected = sentPosition.position + (paused ? 0 : (now - sentPosition.at) / 1000);
      if (Math.abs(expected - progress.current) < 1.5) return;
    }
    sentPosition = { at: now, position: progress.current, duration: progress.duration, paused: paused };
    try {
      navigator.mediaSession.setPositionState({
        duration: progress.duration,
        playbackRate: 1,
        position: Math.min(progress.current, progress.duration),
      });
    } catch (_) {
      /* setPositionState not supported */
    }
  }

  function setLyricLine(text) {
    // Not on Android: each line would rebuild the notification (see the top of this file)
    if (IS_ANDROID) return;
    currentLyric = text || '';
    const track = MPPlayer.getCurrentTrack();
    if (track) updateMetadata(track);
  }

  window.MPMediaSession = {
    init,
    updateMetadata,
    setArtwork,
    updatePlaybackState,
    updatePosition,
    setLyricLine,
  };
})();
