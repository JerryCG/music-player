/**
 * Search songs / artists with debounce, keyboard nav, multi-token match.
 * Best matches first, and an empty box offers the last picks. Accents and apostrophes do not
 * matter, simplified and traditional characters count as the same, and Chinese songs are also
 * found by their pinyin, which is in the name of the mp3 file.
 */
(function () {
  let allMusics = [];
  let onPlay = null;
  let activeIndex = -1;
  let currentResults = [];
  /** The box is empty or still holds the last pick: the list shows recent songs */
  let showingRecent = false;
  let pickedLabel = '';
  /** The text the list on the screen was made for */
  let shownFor = '';
  const RECENT_KEY = 'mp-recent-picks';
  const RECENT_MAX = 6;
  const MAX_RESULTS = 40;
  const NOT_FOUND = 9;

  /** Singers and titles whose file names carry something else than their pinyin */
  const ALSO = {
    陈奕迅: 'chenyixun',
    袁娅维: 'yuanyawei',
    生物股长: 'shengwuguzhang',
    朴基英: 'piaojiying',
    春奈るな: 'chunnailuna',
    一生所爱: 'yishengsuoai',
    一百万种可能: 'yibaiwanzhongkeneng',
    迷离的羊羔: 'milideyanggao',
  };

  /** Traditional or Japanese character → simplified; の is read as 的 */
  const SIMPLE = new Map([['の', '的']]);
  Array.from(window.MPHanPairs || '').forEach((c, i, all) => {
    if (i % 2 === 0) SIMPLE.set(c, all[i + 1]);
  });

  /** "Señorita" is found with "senorita", "Don't" with "dont", 風の記憶 with 风的记忆 */
  function plain(s) {
    return MPUtils.normalizeText(
      String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f'＇’‘`´]/g, '')
        .normalize('NFC')
        .replace(/[の\u3400-\u9fff]/g, (c) => SIMPLE.get(c) || c)
    );
  }

  /** What each song is compared with, made once when the search is first used */
  const keys = new Map();
  function keyOf(m) {
    let k = keys.get(m);
    if (!k) {
      const file = String(m.file || '').toLowerCase().replace(/\.mp3$/, '').split('_');
      const label = m.name + ' ' + m.artist;
      const also = Object.keys(ALSO).filter((a) => label.includes(a)).map((a) => ALSO[a]);
      k = {
        name: plain(m.name),
        all: plain(label),
        // Title, singer: one word each, as pinyin is typed
        words: file.concat(also).map((w) => w.replace(/[^a-z0-9]/g, '')).filter(Boolean),
      };
      // Title and singer typed one after the other, in either order
      k.both = k.words.slice(1).flatMap((w) => [k.words[0] + w, w + k.words[0]]);
      keys.set(m, k);
    }
    return k;
  }

  /**
   * 0 the title itself, 1 title starts with it, 2 a word of the title does, 3 words of title and
   * singer do, 4 the pinyin does, 5 anywhere in title or singer, 6 anywhere in the pinyin
   */
  function rank(m, q) {
    const k = keyOf(m);
    if (k.name === q) return 0;
    if (k.name.startsWith(q)) return 1;
    if ((' ' + k.name).includes(' ' + q)) return 2;
    if (q.split(' ').every((t) => (' ' + k.all).includes(' ' + t))) return 3;
    const byFile = rankByFile(k, q);
    return byFile > 4 && MPUtils.matchesQuery(k.all, q) ? 5 : byFile;
  }

  function rankByFile(k, q) {
    // "zhu jue", "zhujue" and "zhujue naying"; a single letter would find half of all songs
    const typed = q.replace(/ /g, '');
    if (!/^[a-z0-9]{2,}$/.test(typed)) return NOT_FOUND;
    if (k.words.some((w) => w.startsWith(typed)) || k.both.some((w) => w.startsWith(typed))) return 4;
    const parts = q.split(' ');
    const inWords = (t) => k.words.some((w) => w.includes(t));
    // Several words: each a whole beginning, so that short syllables do not match everywhere
    if (parts.length > 1 && parts.every((t) => k.words.some((w) => w.startsWith(t)))) return 4;
    return typed.length > 2 && (inWords(typed) || k.both.some((w) => w.includes(typed))) ? 6 : NOT_FOUND;
  }

  /** Marks what was typed, also where it is written differently (dont in Don't) */
  function mark(text, q) {
    const chars = Array.from(String(text));
    let folded = '';
    const from = []; // position in `folded` → position in `chars`
    chars.forEach((c, i) => {
      const f = /\s/.test(c) ? ' ' : plain(c);
      for (let n = 0; n < f.length; n++) from.push(i);
      folded += f;
    });
    const on = new Set();
    plain(q).split(' ').filter(Boolean).forEach((t) => {
      for (let at = folded.indexOf(t); at >= 0; at = folded.indexOf(t, at + t.length)) {
        for (let i = from[at]; i <= from[at + t.length - 1]; i++) on.add(i);
      }
    });
    let html = '';
    chars.forEach((c, i) => {
      if (on.has(i) && !on.has(i - 1)) html += '<mark>';
      html += MPUtils.escapeHtml(c);
      if (on.has(i) && !on.has(i + 1)) html += '</mark>';
    });
    return html;
  }

  function recentTracks() {
    const ids = MPUtils.storageGet(RECENT_KEY, []);
    if (!Array.isArray(ids)) return [];
    return ids
      .map((id) => allMusics.find((m) => m.id === id))
      .filter(Boolean)
      .slice(0, RECENT_MAX);
  }

  function remember(m) {
    const ids = recentTracks().map((t) => t.id).filter((id) => id !== m.id);
    MPUtils.storageSet(RECENT_KEY, [m.id].concat(ids).slice(0, RECENT_MAX));
  }

  function init(musics, handlers = {}) {
    allMusics = musics;
    onPlay = handlers.onPlay || null;
    const input = document.getElementById('search-input');
    if (!input) return;

    const run = MPUtils.debounce(getResults, 140);
    input.addEventListener('input', run);
    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('focus', getResults);

    document.addEventListener('click', (e) => {
      const box = document.querySelector('.search-container');
      if (box && !box.contains(e.target)) hideResults();
    });
  }

  function getResults() {
    const input = document.getElementById('search-input');
    const resultsEl = document.getElementById('search-results');
    if (!input || !resultsEl) return;

    const q = input.value.trim();
    shownFor = q;
    clearResults();
    activeIndex = -1;
    currentResults = [];
    // Never keep a separate "picked" line under the box
    clearPicked();

    showingRecent = !q || q === pickedLabel;
    if (showingRecent) {
      const recent = recentTracks();
      if (!recent.length || document.activeElement !== input) {
        hideResults();
        return;
      }
      const label = document.createElement('div');
      label.className = 'search-label';
      label.textContent = 'Recent picks';
      resultsEl.appendChild(label);
      showTracks(resultsEl, recent, '');
      return;
    }

    let hits = [];
    // Full bar text after a pick: "Title — Artist" → exact track first
    const exact = MPUtils.findExactTrackLabel(allMusics, q);
    if (exact) {
      hits.push(exact);
    } else {
      const low = plain(q);
      hits = (low ? allMusics : [])
        .map((m) => ({ m: m, at: rank(m, low) }))
        .filter((x) => x.at < NOT_FOUND)
        .sort((a, b) => a.at - b.at)
        .slice(0, MAX_RESULTS)
        .map((x) => x.m);
    }

    if (!hits.length) {
      resultsEl.innerHTML = '<div class="search-item muted">No matches</div>';
      showResults();
      return;
    }

    showTracks(resultsEl, hits, q);
  }

  function showTracks(resultsEl, tracks, q) {
    currentResults = tracks;
    const frag = document.createDocumentFragment();
    tracks.forEach((m, i) => {
      const div = document.createElement('div');
      div.className = 'search-item';
      div.setAttribute('role', 'option');
      div.dataset.index = String(i);
      div.innerHTML =
        '<span class="search-name">' +
        mark(m.name, q) +
        '</span>' +
        '<span class="search-artist">' +
        mark(m.artist, q) +
        '</span>';
      div.addEventListener('click', () => selectTrack(m));
      frag.appendChild(div);
    });
    resultsEl.appendChild(frag);
    showResults();
  }

  function selectTrack(m) {
    const input = document.getElementById('search-input');
    // Put the full choice in the search field (autocomplete-style), not under it
    if (input) {
      input.value = m.name + ' - ' + m.artist;
      pickedLabel = input.value.trim();
      // The space bar and the other keys belong to the player again; a phone hides its keyboard
      input.blur();
    }
    remember(m);
    clearPicked();
    hideResults();
    clearResults();
    activeIndex = -1;
    currentResults = [];
    if (onPlay) onPlay(m.id);
  }

  function clearPicked() {
    const dataEl = document.getElementById('search-data');
    if (dataEl) dataEl.innerHTML = '';
  }

  function onKeyDown(e) {
    const resultsEl = document.getElementById('search-results');
    if (!resultsEl) return;

    if (e.key === 'Escape') {
      hideResults();
      e.target.blur();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!currentResults.length) return;
      activeIndex = Math.min(activeIndex + 1, currentResults.length - 1);
      paintActive();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!currentResults.length) return;
      activeIndex = Math.max(activeIndex - 1, 0);
      paintActive();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.target.value.trim() !== shownFor) getResults(); // typed faster than the list
      if (activeIndex >= 0 && currentResults[activeIndex]) {
        selectTrack(currentResults[activeIndex]);
      } else if (currentResults[0] && !showingRecent) {
        selectTrack(currentResults[0]);
      }
    }
  }

  function paintActive() {
    const resultsEl = document.getElementById('search-results');
    const items = document.querySelectorAll('#search-results .search-item');
    items.forEach((el, i) => {
      el.classList.toggle('active', i === activeIndex);
      if (i === activeIndex && resultsEl) {
        // Scroll only the dropdown list, never the page
        const top = el.offsetTop;
        const bottom = top + el.offsetHeight;
        if (top < resultsEl.scrollTop) {
          resultsEl.scrollTop = top;
        } else if (bottom > resultsEl.scrollTop + resultsEl.clientHeight) {
          resultsEl.scrollTop = bottom - resultsEl.clientHeight;
        }
      }
    });
  }

  function clearResults() {
    const resultsEl = document.getElementById('search-results');
    if (resultsEl) resultsEl.innerHTML = '';
  }

  function showResults() {
    const resultsEl = document.getElementById('search-results');
    if (resultsEl) resultsEl.hidden = false;
  }

  function hideResults() {
    const resultsEl = document.getElementById('search-results');
    if (resultsEl) resultsEl.hidden = true;
    activeIndex = -1;
  }

  function focus() {
    const input = document.getElementById('search-input');
    if (input) {
      input.focus();
      input.select();
      getResults();
    }
  }

  window.MPSearch = { init, focus, hideResults };
})();
