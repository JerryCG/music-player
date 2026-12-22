/**
 * On-device playback log for diagnosing background / lock-screen playback.
 *
 * Keeps the newest events in localStorage ('mp-playback-log'). Open the site with
 * ?log (e.g. https://jerrycg.github.io/music-player/?log in Chrome — the installed app
 * shares Chrome's storage) to read, copy or clear it.
 *
 * Line format: "MM-DD hh:mm:ss.mmm <page id> <V|H> <event> <detail>"
 *   V = page visible, H = hidden (screen off / other app). The page id is random per
 *   page load, so a reload or a second open copy of the player shows as a new id.
 */
(function () {
  const KEY = 'mp-playback-log';
  const MAX = 600;
  const FLUSH_MS = 3000;
  const pageId = Math.random().toString(36).slice(2, 5);
  let pending = [];
  let flushTimer = null;

  function pad(n, w) {
    return String(n).padStart(w || 2, '0');
  }

  function readAll() {
    try {
      const all = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(all) ? all : [];
    } catch (_) {
      return [];
    }
  }

  /** Append to storage (re-read first so two open copies do not erase each other). */
  function flush() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!pending.length) return;
    let all = readAll().concat(pending);
    pending = [];
    if (all.length > MAX) all = all.slice(all.length - MAX);
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch (_) {}
  }

  function add(type, detail) {
    const d = new Date();
    const ts =
      pad(d.getMonth() + 1) +
      '-' +
      pad(d.getDate()) +
      ' ' +
      pad(d.getHours()) +
      ':' +
      pad(d.getMinutes()) +
      ':' +
      pad(d.getSeconds()) +
      '.' +
      pad(d.getMilliseconds(), 3);
    pending.push(
      ts + ' ' + pageId + ' ' + (document.hidden ? 'H' : 'V') + ' ' + type + (detail ? ' ' + detail : '')
    );
    if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
  }

  function clear() {
    pending = [];
    try {
      localStorage.removeItem(KEY);
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', function () {
    add(document.hidden ? 'page-hidden' : 'page-visible');
    if (document.hidden) flush();
  });
  document.addEventListener('freeze', function () {
    add('page-freeze');
    flush();
  });
  document.addEventListener('resume', function () {
    add('page-resume');
  });
  window.addEventListener('pagehide', function () {
    add('page-hide');
    flush();
  });

  let standalone = false;
  try {
    standalone = window.matchMedia('(display-mode: standalone)').matches;
  } catch (_) {}
  const chrome = (navigator.userAgent.match(/Chrome\/[\d.]+/) || [''])[0];
  add('page-load', (standalone ? 'app' : 'tab') + (chrome ? ' ' + chrome : ''));

  function showViewer() {
    flush();
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Playback log');
    box.style.cssText =
      'position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column;' +
      'background:#111;color:#eee;font:12px/1.45 ui-monospace,Consolas,monospace;';
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px;padding:10px;border-bottom:1px solid #333;';
    const pre = document.createElement('pre');
    pre.style.cssText = 'flex:1;margin:0;padding:10px;overflow:auto;white-space:pre-wrap;';

    function render() {
      const all = readAll();
      pre.textContent = all.length ? all.join('\n') : '(empty)';
      pre.scrollTop = pre.scrollHeight;
    }

    function button(label, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText =
        'padding:8px 14px;border-radius:6px;border:1px solid #c9a227;background:#1a1408;color:#f0d78c;font:inherit;';
      b.addEventListener('click', onClick);
      bar.appendChild(b);
      return b;
    }

    const copyBtn = button('Copy', function () {
      const text = readAll().join('\n');
      const done = function () {
        copyBtn.textContent = 'Copied';
        setTimeout(function () {
          copyBtn.textContent = 'Copy';
        }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {
          window.getSelection().selectAllChildren(pre);
        });
      } else {
        window.getSelection().selectAllChildren(pre);
      }
    });
    button('Refresh', render);
    button('Clear', function () {
      clear();
      render();
    });
    button('Close', function () {
      box.remove();
    });

    box.appendChild(bar);
    box.appendChild(pre);
    document.body.appendChild(box);
    render();
  }

  let wantViewer = false;
  try {
    wantViewer = new URLSearchParams(window.location.search).has('log');
  } catch (_) {}
  if (wantViewer) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showViewer);
    } else {
      showViewer();
    }
  }

  window.MPLog = { add: add, flush: flush };
})();
