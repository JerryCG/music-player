/**
 * Theme: dark | light only.
 * First visit: detect system preference (fallback dark). Toggle switches between dark/light.
 * No separate "follow system" UI state.
 */
(function () {
  const KEY = 'mp-theme'; // stored as 'dark' | 'light' only

  function systemPrefersDark() {
    try {
      if (window.matchMedia) {
        return window.matchMedia('(prefers-color-scheme: dark)').matches;
      }
    } catch (_) {}
    return true; // undetermined → dark
  }

  function detectInitial() {
    try {
      if (window.matchMedia) {
        // light only if explicitly light; otherwise dark
        if (window.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
        if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
      }
    } catch (_) {}
    return 'dark';
  }

  function getPreference() {
    var stored = MPUtils.storageGet(KEY, null);
    // Migrate legacy 'system' → resolve once to a concrete mode
    if (stored === 'system' || stored == null || (stored !== 'dark' && stored !== 'light')) {
      var initial = detectInitial();
      MPUtils.storageSet(KEY, initial);
      return initial;
    }
    return stored;
  }

  function apply() {
    var theme = getPreference();
    if (theme !== 'dark' && theme !== 'light') theme = 'dark';

    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.removeAttribute('data-theme-pref');

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#050505' : '#f4eee0';

    var btn = document.getElementById('theme-toggle');
    if (btn) {
      if (theme === 'light') {
        btn.setAttribute('aria-label', 'Switch to dark mode');
        btn.title = 'Light mode — click for dark';
      } else {
        btn.setAttribute('aria-label', 'Switch to light mode');
        btn.title = 'Dark mode — click for light';
      }
    }
  }

  var changes = 0;

  /**
   * The new theme opens like a spotlight from the button, as on the sibling site TennisVis.
   * Browsers without view transitions, and people who ask for less motion, get it at once.
   */
  function open(change) {
    var root = document.documentElement;
    var btn = document.getElementById('theme-toggle');
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!document.startViewTransition || calm || document.hidden || !btn) {
      change();
      return;
    }
    var box = btn.getBoundingClientRect();
    var x = box.left + box.width / 2;
    // The T key also works further down the page: then the light comes from the nearest edge
    var y = Math.max(0, Math.min(window.innerHeight, box.top + box.height / 2));
    var reach = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    var at = ' at ' + x + 'px ' + y + 'px)';
    var mine = ++changes;
    root.classList.add('theme-opening');
    var view = document.startViewTransition(change);
    view.ready
      .then(function () {
        root.animate(
          { clipPath: ['circle(0px' + at, 'circle(' + reach + 'px' + at] },
          {
            duration: 620,
            easing: 'cubic-bezier(.3, 0, .2, 1)',
            pseudoElement: '::view-transition-new(root)',
          }
        );
      })
      .catch(function () {});
    var done = function () {
      if (mine === changes) root.classList.remove('theme-opening');
    };
    view.finished.then(done, done);
  }

  function cycle() {
    var cur = getPreference();
    var next = cur === 'dark' ? 'light' : 'dark';
    MPUtils.storageSet(KEY, next);
    open(apply);
    MPUtils.toast(next === 'dark' ? 'Dark mode' : 'Light mode');
  }

  function init() {
    apply();
    var btn = document.getElementById('theme-toggle');
    if (btn) btn.addEventListener('click', cycle);
  }

  window.MPTheme = {
    init: init,
    apply: apply,
    cycle: cycle,
    getPreference: getPreference,
    systemPrefersDark: systemPrefersDark,
  };
})();
