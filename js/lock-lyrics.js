/**
 * Lyrics on the Android lock screen (switch in the lyrics panel, off by default).
 *
 * The current line is shown in one silent notification that is updated in place. The
 * media card is not used for this: Chrome creates new PendingIntents for each update of
 * it, and ColorOS kills Chrome when they pile up (see media-session.js). For a website
 * notification with a fixed tag Chrome reuses the existing ones (FLAG_UPDATE_CURRENT).
 *
 * Removing the notification needs care on Android:
 *  - Chrome posts it a moment after showNotification() resolves, so an immediate close()
 *    can come too early (SETTLE_MS).
 *  - close() has no effect once Chrome has forgotten the notification (Chrome restarted, or
 *    a swipe was reported while a newer line was already up). Showing it once more first
 *    makes Chrome know it again (forgotten).
 */
(function () {
  const KEY = 'mp-lock-lyrics';
  const TAG = 'mp-lyrics';
  /** Time from sending a line to seeing it on the phone (measured: about 0.3 s) */
  const LEAD_S = 0.3;
  /** Shortest time between two updates; a faster line is replaced by the next one */
  const MIN_GAP_MS = 500;
  /** No playback progress for this long: remove the line (stopped, waiting for network) */
  const IDLE_MS = 10000;
  /** Pause after Chrome refused a notification */
  const RETRY_MS = 60000;
  const SETTLE_MS = 1000;
  /**
   * Widths on the owner's lock screen, in half-width characters. Chrome puts the site
   * address beside the first row, so the second row holds the line being sung. A line too
   * long for it starts in the first row.
   */
  const ROW1 = 16;
  const ROW2 = 30;
  const WIDE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

  const supported =
    /Android/i.test(navigator.userAgent || '') &&
    !!navigator.serviceWorker &&
    'Notification' in window &&
    'ServiceWorkerRegistration' in window &&
    'showNotification' in ServiceWorkerRegistration.prototype;

  let button = null;
  let on = false;
  /** The user swiped the notification away: stay quiet until the app is opened again */
  let dismissed = false;
  /** Permission was withdrawn while the page was hidden: say so when it is opened */
  let withdrawn = false;
  /** What should be on the lock screen, and what was sent last (null = nothing) */
  let want = null;
  let shown = null;
  let shownAt = -Infinity;
  let forgotten = false;
  let busy = false;
  let nextSendAt = 0;
  let idleTimer = null;
  let lineTimer = null;
  let lastPosition = -1;
  /** Picture in the app (canvas or image element) and its song */
  let picture = null;
  let pictureTrackId = null;
  /** The same picture as a round disc (js/lock-art.js) and its song */
  let iconUrl = '';
  let iconTrackId = null;

  function allowed() {
    return Notification.permission === 'granted';
  }

  function same(a, b) {
    return (
      a === b ||
      (!!a && !!b && a.title === b.title && a.body === b.body && a.icon === b.icon)
    );
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, Math.max(0, ms));
    });
  }

  async function post(reg, data) {
    const options = { tag: TAG, body: data.body, silent: true, renotify: false };
    if (data.icon) options.icon = data.icon;
    await reg.showNotification(data.title, options);
    shownAt = performance.now();
    forgotten = false;
  }

  /** Works through one change at a time until the lock screen shows what is wanted. */
  async function apply() {
    if (busy) return;
    busy = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      while (!same(want, shown)) {
        if (want) {
          const next = want;
          await post(reg, next);
          shown = next;
          continue;
        }
        if (forgotten) {
          await wait(SETTLE_MS);
          if (want) continue;
          await post(reg, shown);
        }
        await wait(shownAt + SETTLE_MS - performance.now());
        if (want) continue;
        const list = await reg.getNotifications({ tag: TAG });
        list.forEach(function (n) {
          n.close();
        });
        shown = null;
      }
    } catch (e) {
      want = null;
      nextSendAt = performance.now() + RETRY_MS;
      if (window.MPLog) MPLog.add('lock-lyrics-failed', String((e && e.name) || e));
      if (!allowed()) {
        shown = null;
        withdrawn = true;
        setOn(false);
      }
    } finally {
      busy = false;
    }
  }

  /**
   * Called on every hidden timeupdate (about 4 times a second) with all lines and the
   * playback position. Sends a line only when it changed. A timer hits the next change
   * exactly instead of waiting for the next timeupdate.
   */
  function follow(lines, position) {
    clearTimeout(lineTimer);
    if (!on || dismissed || !lines.length || !document.hidden || !MPPlayer.isPlaying()) return;
    // The page may still say "playing" while the sound is stuck
    const moved = position !== lastPosition;
    lastPosition = position;
    if (moved) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(hide, IDLE_MS);
    }

    const t = position + LEAD_S;
    let next = lines.findIndex(function (l) {
      return l.time > t;
    });
    if (next < 0) next = lines.length;
    if (next === 0) next = 1; // before the first line: show it already
    // Lines with the same time belong together: the original, then its translation
    let first = next - 1;
    while (first > 0 && lines[first - 1].time === lines[first].time) first--;

    const blocked = send(compose(lines, first, next));
    const untilNext = next < lines.length ? (lines[next].time - t) * 1000 : Infinity;
    const wait = Math.min(blocked || Infinity, untilNext);
    if (moved && wait < 1000) {
      lineTimer = setTimeout(function () {
        MPLyrics.sync(MPPlayer.getProgress().current);
      }, wait + 10);
    }
  }

  /**
   * First row: the song. Second row: the line being sung. Below, seen when the notification
   * is opened: its translation or else the next line.
   */
  function compose(lines, first, next) {
    const track = MPPlayer.getCurrentTrack() || { name: '' };
    const parts = split(lines[first].text);
    const below = first + 1 < next ? lines[first + 1] : lines[next];
    return {
      title: parts.length > 1 ? parts[0] : shortName(track.name),
      body: parts[parts.length - 1] + (below ? '\n' + below.text : ''),
      icon: iconTrackId === track.id ? iconUrl : '',
    };
  }

  /** Without "(translation)", "(feat. …)" and " - … OST" when the name is too long. */
  function shortName(name) {
    let out = name.trim();
    while (textWidth(out) > ROW1) {
      const less = out
        .replace(/\s*[(（\[【][^()（）\[\]【】]*[)）\]】]$/, '')
        .replace(/\s+-\s.*\bOST$/i, '');
      if (!less || less === out) break;
      out = less;
    }
    return out;
  }

  function textWidth(text) {
    return Array.from(text).reduce(function (sum, ch) {
      return sum + (WIDE.test(ch) ? 2 : 1);
    }, 0);
  }

  /** @returns {string[]} [line], or [start, rest] when it is too long for the second row */
  function split(line) {
    const chars = Array.from(line);
    let width = 0;
    let fits = 0;
    let gap = 0;
    chars.forEach(function (ch, i) {
      width += WIDE.test(ch) ? 2 : 1;
      // The space at the break needs no room
      if (width === ROW1 + 1 && /\s/.test(ch)) gap = i + 1;
      if (width > ROW1) return;
      fits = i + 1;
      if (/[\s，。、！？,.!?;；:：)）」』]/.test(ch)) gap = i + 1;
    });
    if (width <= ROW2) return [line];
    const at = gap > 2 ? gap : fits;
    return [chars.slice(0, at).join('').trim(), chars.slice(at).join('').trim()];
  }

  /**
   * The app shows this picture for this song now (js/media-session.js hands it over).
   * @param {object} track
   * @param {HTMLCanvasElement|HTMLImageElement} source
   */
  function setPicture(track, source) {
    picture = source;
    pictureTrackId = track.id;
    if (on) drawIcon();
  }

  function drawIcon() {
    if (!picture) return;
    if (iconTrackId !== pictureTrackId) iconUrl = '';
    iconTrackId = pictureTrackId;
    try {
      iconUrl = MPLockArt.disc(picture);
    } catch (_) {
      // Not readable: keep the drawn placeholder of this song
    }
  }

  /** @returns {number} ms to wait if this came too soon after the last update, else 0 */
  function send(data) {
    if (same(data, want)) return 0;
    const now = performance.now();
    if (now < nextSendAt) return nextSendAt - now;
    nextSendAt = now + MIN_GAP_MS;
    want = data;
    apply();
    return 0;
  }

  function hide() {
    clearTimeout(idleTimer);
    clearTimeout(lineTimer);
    lastPosition = -1;
    if (!want && !shown) return;
    want = null;
    // Swiped away: cleaning up shows the line for a moment, so wait until the app is open
    if (forgotten && document.hidden) return;
    apply();
  }

  /** The user swiped it away. Chrome may report this late, with a newer line already up. */
  function onDismissed() {
    dismissed = true;
    clearTimeout(idleTimer);
    clearTimeout(lineTimer);
    want = null;
    if (!shown) return;
    forgotten = true;
    // Otherwise the clean-up waits until the app is opened: it shows the line for a moment
    if (performance.now() - shownAt < 3000) apply();
  }

  function setOn(value) {
    on = value;
    MPUtils.storageSet(KEY, on);
    if (!on) hide();
    render();
    if (window.MPLog) MPLog.add('lock-lyrics', on ? 'on' : 'off');
  }

  function render() {
    if (!button) return;
    button.setAttribute('aria-pressed', String(on));
    button.textContent = on ? 'Lock screen: on' : 'Lock screen: off';
  }

  async function toggle() {
    if (on) {
      setOn(false);
      return;
    }
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      MPUtils.toast('Allow notifications for this app to see lyrics on the lock screen', 5000);
      return;
    }
    dismissed = false;
    nextSendAt = 0;
    setOn(true);
    drawIcon();
  }

  /** Remove a line left behind when Android closed Chrome. */
  async function clearLeftover() {
    const reg = await navigator.serviceWorker.ready;
    const list = await reg.getNotifications({ tag: TAG });
    if (!list.length || want || shown) return;
    shown = { title: list[0].title, body: list[0].body }; // its picture no longer exists
    forgotten = true;
    apply();
  }

  function init() {
    if (!supported) return;
    button = document.getElementById('lock-lyrics-toggle');
    if (!button) return;
    button.hidden = false;
    button.addEventListener('click', toggle);
    on = MPUtils.storageGet(KEY, false) === true && allowed();
    render();
    if (allowed()) clearLeftover().catch(function () {});

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      dismissed = false;
      hide();
      if (withdrawn) {
        withdrawn = false;
        MPUtils.toast('Lock-screen lyrics are off: notifications are no longer allowed', 5000);
      }
    });
    window.addEventListener('pagehide', function () {
      // The page has no time left to do it; the service worker has
      const sw = navigator.serviceWorker.controller;
      if (sw && (want || shown)) sw.postMessage({ type: 'lock-lyrics-clear' });
    });
    // Switched in another open copy of the player
    window.addEventListener('storage', function (e) {
      if (e.key !== KEY) return;
      on = e.newValue === 'true' && allowed();
      if (on) drawIcon();
      else hide();
      render();
    });
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'lock-lyrics-dismissed') onDismissed();
    });
  }

  window.MPLockLyrics = { init: init, follow: follow, hide: hide, setPicture: setPicture };
})();
