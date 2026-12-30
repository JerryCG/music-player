/**
 * Core audio player — native <audio> with aggressive preload for smoother transitions.
 *
 * Strategy:
 *  - Stream via range-request URLs (never full-file blob unless last-resort).
 *  - Shadow <audio> preloads the *planned* next track while current plays.
 *  - Random mode uses a shuffled play order (prev/next walk that list; reshuffle
 *    when the list is exhausted) so back/forward stay predictable.
 *  - Slow primary source → timed failover to alternate CDN.
 *  - Mid-play stall recovery (wait, then gentle re-seek / alternate URL).
 *  - Background / lock-screen continuity (Android PWA): keep playbackIntent across
 *    track changes, avoid pause-before-src on auto-advance, multi-shot play() retries
 *    while a track is starting, and resume on visibility / page lifecycle / canplay.
 *    A pause from outside the page during steady playback (Android audio focus,
 *    Chrome controls) is accepted, never fought with play().
 */
(function () {
  const STORAGE_KEY = 'mp-player-state';
  const LOAD_TIMEOUT_MS = 4500;
  const STALL_TIMEOUT_MS = 7000;
  // Hidden page (screen off / other app): networks are bursty and Chrome refills the
  // buffer by itself, so wait longer before switching CDN (which discards the buffer).
  const LOAD_TIMEOUT_HIDDEN_MS = 12000;
  const STALL_TIMEOUT_HIDDEN_MS = 15000;
  const PRELOAD_MIN_READY = 2; // HAVE_CURRENT_DATA
  /** Retries after play() fails in background (ms) — Chrome Android often needs several */
  const PLAY_RETRY_DELAYS_MS = [0, 40, 120, 300, 700, 1500, 3000, 6000, 12000];
  /**
   * Silent bridge across song changes (Android). Chrome hides its media notification
   * 500 ms after the last player stops and drops the foreground service with it; on
   * Android 15+ an app in the background without that service is refused audio focus,
   * so Chrome pauses the next song right after it starts. A silent looping <audio> that
   * plays from just before a song ends (or a source change) until the next song is
   * playing keeps the media session alive, so no new focus request is needed.
   */
  const BRIDGE_LEAD_S = 2;
  const BRIDGE_HOLD_MS = 1000;
  const BRIDGE_MAX_MS = 30000;
  /**
   * Android: another app that takes the sound for good (a live stream, a video) ends
   * playback. Chrome never resumes it, and a page in the background cannot see when the
   * other sound is over. So go on by itself when the owner is back in the player: after
   * RETURN_DELAY_MS on screen (not while flicking through the open apps), and only if the
   * interruption is not older than RETURN_LIMIT_MS.
   */
  const RETURN_DELAY_MS = 800;
  const RETURN_LIMIT_MS = 60 * 60 * 1000;
  /**
   * Android: Chrome freezes a hidden page about 90 s after its last sound; a play command
   * from the card, the earphones or another app then waits until the player is opened. While
   * another app has the sound, a constant signal far below hearing (-66 dBFS; Chrome counts
   * anything above -72 as sound) keeps the page awake. It asks for no audio focus and sends
   * nothing to the card. It starts AWAKE_DELAY_MS after the pause, inside the 30 s in which
   * Chrome still counts the page as playing.
   */
  const AWAKE_DELAY_MS = 25000;
  const AWAKE_LIMIT_MS = 60 * 60 * 1000;
  const AWAKE_LEVEL = 0.0005;
  /**
   * How long Chrome may still resume by itself. Unplugged earphones look like any other
   * interruption: after them a short sound of another app would start the music aloud on the
   * phone's speaker, even much later. Later than this only a Play command or opening the
   * player continues.
   */
  const SYSTEM_RESUME_LIMIT_MS = 10 * 60 * 1000;
  /**
   * Soft stop and start. A pause fades out first and then really pauses; going on rises
   * again. When another app takes the sound, Chrome has stopped the song before the page
   * hears of it, so there only the return can be soft, and it takes longer.
   * The element's volume is the owner's volume times `gain` times `level` (even loudness).
   * The lowest gain is not 0:
   * Chrome gives a song that has never been audible no media session.
   */
  const FADE_OUT_MS = 800;
  const FADE_IN_MS = 1400;
  const FADE_RETURN_MS = 2800;
  const FADE_LOW = 0.02;
  /**
   * Even loudness: songs louder than this are turned down to it, quieter ones stay as they
   * are. Each song's own loudness is `lufs` in musics.js (scripts/tools/loudness.py).
   */
  const TARGET_LUFS = -14;
  /** While a song plays, its place is saved this often (opening the player again goes on there) */
  const SAVE_PLACE_MS = 10000;
  /**
   * No network: keep the same song and try again, 1 s to 30 s apart and at once when the
   * network is back. After WAIT_LIMIT_MS it counts as paused: music must not start by itself
   * hours later. An address that never answers is given up after ANSWER_LIMIT_MS.
   */
  const RETRY_MAX_MS = 30000;
  const WAIT_LIMIT_MS = 60 * 60 * 1000;
  const ANSWER_LIMIT_MS = 20000;
  /** Which open copy of the player played last: only that one may go on by itself */
  const LAST_COPY_KEY = 'mp-last-copy';
  const COPY_ID = Math.random().toString(36).slice(2);

  /** @type {HTMLAudioElement|null} */
  let audio = null;
  /** @type {HTMLAudioElement|null} hidden warm-up element */
  let preloader = null;
  /** @type {HTMLAudioElement|null} silent bridge between songs (see BRIDGE_LEAD_S) */
  let bridge = null;
  let bridgeMaxTimer = null;
  let bridgeHoldTimer = null;
  /** @type {AudioContext|null} keeps the hidden page awake (see AWAKE_DELAY_MS) */
  let awakeCtx = null;
  let awakeTimer = null;
  /** pause() came from the page (owner, sleep timer): Chrome must not resume on its own */
  let stoppedHere = false;

  let queue = [];
  let queueIndex = -1;
  let mode = 'Random';
  /**
   * Random-mode play order: permutation of queue indices.
   * prev/next move shufflePos; when the order is finished, a new permutation is built.
   * @type {number[]}
   */
  let shuffleOrder = [];
  /** Position within shuffleOrder (−1 if unset). */
  let shufflePos = -1;
  /**
   * Precomputed next-cycle order once we are on the last shuffle track (for preload).
   * @type {number[]|null}
   */
  let nextShuffleOrder = null;
  /**
   * Scope of the *active* play session (applied via Play selection / search / restore).
   * Not the pending Library dropdowns — those may differ until the user applies them.
   */
  let sessionScope = { genre: 'All', artist: 'All', artistMode: 'exact', artistRules: [] };
  let playCounts = new Map();
  let urlAttempt = 0;
  let currentTrack = null;
  let suppressEnded = false;
  let listeners = {};
  let objectUrl = null;
  let blobMode = false;
  let blobAbort = null;

  /** Next track we intend to play (preloaded when possible) */
  let upcomingTrack = null;
  /**
   * Whole-file prefetch of the upcoming track, played from memory when it starts so
   * background / lock-screen playback does not depend on the network.
   * @type {{id: number|null, url: string|null, ctrl: AbortController|null}}
   */
  let prefetchState = { id: null, url: null, ctrl: null };
  let loadTimer = null;
  let stallTimer = null;
  let loadGeneration = 0;
  /** @type {number[]} */
  let playRetryTimers = [];
  let lifecycleBound = false;

  /**
   * User/session wants audio to play (next/prev/search/play/auto-advance).
   * When true we retry play() as media becomes ready (gesture may expire
   * before a slow CDN responds) and when the app returns from background.
   */
  let playbackIntent = false;
  /** At least one play() has succeeded in this page session */
  let audioUnlocked = false;
  let pendingPlayRetry = false;
  /** True while auto-advancing / loading next with intent (suppress false "paused") */
  let advancing = false;
  /** When steady playback was paused from outside the page (Date.now()), else 0 */
  let interruptedAt = 0;
  /** The owner was looking at the player when that happened */
  let interruptedOnScreen = false;
  let returnTimer = null;
  /** When continueOnReturn() started the music (Date.now()) */
  let continuedAt = 0;

  /**
   * Place to go to once the song is loaded: the player was opened again, or the same song
   * gets another address. It stays until the song is really there.
   * @type {{id: number, pos: number, quiet: boolean}|null}
   */
  let resumePoint = null;
  let savedAt = 0;
  /** Since when the song has been waiting for the network (Date.now()), else 0 */
  let offlineSince = 0;
  let waitTimer = null;
  let waitDelay = 0;
  /** Counts up whenever the waiting ends, so that a late answer changes nothing */
  let waitToken = 0;
  /** Rounds in which every address failed although the network works */
  let deadRounds = 0;
  /** After a failed prefetch, not before this time again */
  let prefetchNotBefore = 0;
  let prefetchDelay = 0;

  /** Volume chosen by the owner (or the sleep timer), without the soft stop and start */
  let userVolume = 0.9;
  let gain = 1;
  /** The current song is turned down by this, so that all songs sound equally loud */
  let level = 1;
  /** @type {{from: number, to: number, start: number, ms: number, done: Function|null}|null} */
  let ramp = null;
  let rampTimer = null;
  let riseMs = FADE_IN_MS;
  /** pause() was called and the song is fading out */
  let stopping = false;
  let rewindAfterStop = false;
  /** iPhones do not let a page change the volume: stop at once there */
  let canFade = true;

  function emit(event, payload) {
    const fns = listeners[event];
    if (fns) {
      fns.forEach((fn) => {
        try {
          fn(payload);
        } catch (e) {
          console.error(e);
        }
      });
    }
  }

  function on(event, fn) {
    if (!listeners[event]) listeners[event] = [];
    listeners[event].push(fn);
  }

  /** Playback diagnostics (js/playback-log.js): track id, position, extra detail. */
  function log(type, detail) {
    if (!window.MPLog) return;
    try {
      const t = audio && Number.isFinite(audio.currentTime) ? audio.currentTime.toFixed(1) : '-';
      MPLog.add(
        type,
        '#' + (currentTrack ? currentTrack.id : '-') + ' t=' + t + (detail ? ' ' + detail : '')
      );
    } catch (_) {}
  }

  /** Short label for a media URL in the log (host, or "memory" for blob: URLs). */
  function srcLabel(url) {
    if (!url) return '-';
    if (url.indexOf('blob:') === 0) return 'memory';
    try {
      return new URL(url).hostname;
    } catch (_) {
      return '?';
    }
  }

  function primaryUrl(track) {
    const urls = MPUtils.getAudioUrlCandidates(track);
    return urls[0] || null;
  }

  function wireAudioElement(el) {
    el.preload = 'auto';
    el.controls = false;
    el.muted = false;
    if (typeof el.volume !== 'number' || el.volume === 0) el.volume = 0.9;
    el.crossOrigin = 'anonymous';
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.setAttribute('controlslist', 'nodownload noplaybackrate');

    el.addEventListener('ended', () => {
      log('ended', suppressEnded ? 'suppressed' : '');
      if (suppressEnded) return;
      if (stopping) {
        // The owner has pressed pause just before the end
        dropStop();
        emit('pause', currentTrack);
        return;
      }
      // Sleep timer may consume this completion and stop instead of advancing
      if (
        window.MPSleepTimer &&
        typeof MPSleepTimer.shouldBlockNext === 'function' &&
        MPSleepTimer.shouldBlockNext(true)
      ) {
        stopBridge();
        emit('pause', currentTrack); // the 'pause' event at a song end is not passed on
        return;
      }
      // Normally already running since BRIDGE_LEAD_S before the end
      startBridge('song-end');
      // Keep continuous session for lock-screen / background auto-advance
      playbackIntent = true;
      pendingPlayRetry = true;
      advancing = true;
      keepMediaSessionPlaying();
      next(true);
    });
    el.addEventListener('error', onAudioError);
    el.addEventListener('timeupdate', () => {
      emit('timeupdate', getProgress());
      if (resumePoint && !el.seeking && el.readyState >= 2 && el.currentTime >= resumePoint.pos - 1) {
        resumePoint = null; // arrived
      }
      if (!el.paused && !stopping && Date.now() - savedAt > SAVE_PLACE_MS) persist();
      // Hidden pages may get slow timers; this event keeps coming. It also makes sure that
      // no song stays quiet.
      if (ramp) stepRamp();
      else if (gain < 1 && !el.paused) rise();
      // Song about to end: keep the media session alive across the change
      if (
        playbackIntent &&
        !el.paused &&
        el.duration > 10 &&
        el.duration - el.currentTime < BRIDGE_LEAD_S
      ) {
        startBridge('song-end');
      }
      // Warm next track once we're into the song
      if (el.currentTime > 8 && el.duration && el.currentTime / el.duration > 0.12) {
        ensureUpcomingAndPreload();
        if (upcomingTrack) prefetchTrack(upcomingTrack);
      }
    });
    el.addEventListener('loadedmetadata', () => {
      goToResumePoint();
      emit('timeupdate', getProgress());
      maybeResumePlayback();
    });
    el.addEventListener('canplay', () => {
      clearLoadTimer();
      maybeResumePlayback();
      if (!el.paused && !stopping) setStatus('playing');
      ensureUpcomingAndPreload();
    });
    el.addEventListener('canplaythrough', () => {
      clearLoadTimer();
      maybeResumePlayback();
      ensureUpcomingAndPreload();
    });
    el.addEventListener('play', () => {
      if (stopping) {
        log('play', 'fading-out');
        return;
      }
      log('play', playbackIntent ? '' : 'resumed-by-system');
      if (!playbackIntent && !el.paused) {
        const late = awakeCtx && Date.now() - interruptedAt > SYSTEM_RESUME_LIMIT_MS;
        if (stoppedHere || late) {
          log('system-resume-refused', stoppedHere ? 'stopped' : 'late');
          el.pause();
          return;
        }
      }
      audioUnlocked = true;
      // This event may arrive when the song is paused again: after the owner's pause(), or as
      // an old play and pause that Chrome held back while the page was frozen. Then the
      // owner's stop stays a stop, and an interruption stays one (continueOnReturn).
      if (!el.paused) {
        playbackIntent = true;
        interruptedAt = 0;
        stoppedHere = false;
        stopAwake('play');
        MPUtils.storageSet(LAST_COPY_KEY, COPY_ID);
      }
      pendingPlayRetry = false;
      advancing = false;
      clearPlayRetries();
      if (window.MPAudioEnhance) {
        if (MPAudioEnhance.ensureGraph) MPAudioEnhance.ensureGraph();
        if (MPAudioEnhance.resume) MPAudioEnhance.resume();
      }
      setStatus('playing');
      keepMediaSessionPlaying();
      emit('play', currentTrack);
      persist();
      document.body.classList.add('is-playing');
      ensureUpcomingAndPreload();
    });
    el.addEventListener('pause', () => {
      clearStallTimer();
      // Natural end: the 'ended' handler advances (or the sleep timer stops)
      if (el.ended) {
        log('pause', 'ended');
        return;
      }
      if (el.error && playbackIntent) {
        // Chrome also pauses a song that broke off: the full download goes on with it
        log('pause', 'error');
        return;
      }
      if (stopping) dropStop(); // Chrome stopped the song during the fade
      // Track handoff / loading next / CDN switch: do NOT treat as user pause (Android
      // fires pause when src changes; clearing intent here breaks background autoplay).
      if (suppressEnded || advancing || pendingPlayRetry) {
        log('pause', 'transition');
        if (playbackIntent) {
          keepMediaSessionPlaying();
          if (el.paused) schedulePlayRetries();
        }
        return;
      }
      // Steady playback paused by someone other than this page: Android audio focus
      // (a call, another app's sound, a second open copy of the player) or Chrome's own
      // controls. Accept it. Calling play() again at once makes Chrome pause again,
      // which loops: stuttering sound and the lock-screen card flashing on and off.
      // Chrome resumes by itself after a short interruption ('play' restores intent);
      // otherwise continueOnReturn() does when the owner opens the player again.
      log('pause', playbackIntent ? 'external' : 'user');
      // Whoever starts the song again (the page or Chrome), it begins quietly
      riseMs = playbackIntent ? FADE_RETURN_MS : FADE_IN_MS;
      if (el.paused) {
        endRamp();
        setGain(FADE_LOW);
      }
      if (playbackIntent) {
        interruptedAt = Date.now();
        stoppedHere = false;
        interruptedOnScreen = !document.hidden;
        armAwake();
      }
      playbackIntent = false;
      endWait();
      clearPlayRetries();
      stopBridge();
      document.body.classList.remove('is-playing');
      setStatus('paused');
      emit('pause', currentTrack);
      persist();
      if (window.MPMediaSession) MPMediaSession.updatePlaybackState(false);
    });
    el.addEventListener('waiting', () => {
      log('waiting', 'rs=' + el.readyState);
      if (playbackIntent) setStatus('loading');
      armStallTimer();
    });
    el.addEventListener('stalled', () => {
      log('stalled', 'rs=' + el.readyState);
      armStallTimer();
    });
    el.addEventListener('playing', () => {
      log('playing', srcLabel(el.currentSrc || el.getAttribute('src')));
      if (stopping) return;
      endWait();
      if (el.getAttribute('src') !== objectUrl) {
        // An address has answered after all: the full download is not needed
        if (blobAbort) blobAbort.abort();
        blobAbort = null;
        blobMode = false;
      }
      if (gain < 1 && !ramp && !el.paused) rise();
      scheduleBridgeStop();
      clearStallTimer();
      clearLoadTimer();
      clearPlayRetries();
      advancing = false;
      pendingPlayRetry = false;
      if (window.MPAudioEnhance && MPAudioEnhance.resume) MPAudioEnhance.resume();
      setStatus('playing');
      keepMediaSessionPlaying();
      document.body.classList.add('is-playing');
    });
    el.addEventListener('progress', () => {
      // Buffering progress — clear slow-load timer once we have data
      if (el.readyState >= PRELOAD_MIN_READY) clearLoadTimer();
    });
  }

  /** 10 s of 8 kHz 8-bit mono silence as a WAV blob: URL (≥5 s so Chrome treats it as music). */
  function makeSilentWavUrl(seconds) {
    const rate = 8000;
    const n = rate * seconds;
    const buf = new ArrayBuffer(44 + n);
    const v = new DataView(buf);
    const text = function (offset, s) {
      for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i));
    };
    text(0, 'RIFF');
    v.setUint32(4, 36 + n, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, rate, true);
    v.setUint32(28, rate, true); // byte rate
    v.setUint16(32, 1, true); // block align
    v.setUint16(34, 8, true); // bits per sample
    text(36, 'data');
    v.setUint32(40, n, true);
    new Uint8Array(buf, 44).fill(128); // 8-bit PCM silence
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  function createBridge() {
    // Android-only problem; on iOS a second playing element can pause the main one
    if (!/Android/i.test(navigator.userAgent || '')) return null;
    try {
      const el = document.createElement('audio');
      el.loop = true;
      el.preload = 'auto';
      el.controls = false;
      // Not muted: Chrome leaves always-muted players out of the media session
      el.muted = false;
      el.volume = 1;
      el.setAttribute('playsinline', '');
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'display:none!important';
      el.src = makeSilentWavUrl(10);
      el.load();
      return el;
    } catch (_) {
      return null;
    }
  }

  /** Start the silent bridge (no-op if already running). */
  function startBridge(reason) {
    if (!bridge || !playbackIntent || !audioUnlocked) return;
    if (bridgeHoldTimer) {
      clearTimeout(bridgeHoldTimer);
      bridgeHoldTimer = null;
    }
    if (bridgeMaxTimer) clearTimeout(bridgeMaxTimer);
    bridgeMaxTimer = setTimeout(function () {
      log('bridge-off', 'max');
      stopBridge();
    }, BRIDGE_MAX_MS);
    if (!bridge.paused) return;
    log('bridge-on', reason);
    try {
      const p = bridge.play();
      if (p && p.catch) {
        p.catch(function (e) {
          log('bridge-failed', (e && e.name) || '');
        });
      }
    } catch (_) {}
  }

  function stopBridge() {
    if (bridgeHoldTimer) {
      clearTimeout(bridgeHoldTimer);
      bridgeHoldTimer = null;
    }
    if (bridgeMaxTimer) {
      clearTimeout(bridgeMaxTimer);
      bridgeMaxTimer = null;
    }
    if (!bridge || bridge.paused) return;
    log('bridge-off');
    try {
      bridge.pause();
    } catch (_) {}
  }

  /**
   * The main player is playing: stop the bridge shortly after, once Chrome has added the
   * new player to the session (stopping both at once could briefly empty it).
   */
  function scheduleBridgeStop() {
    if (!bridge || bridge.paused || bridgeHoldTimer) return;
    bridgeHoldTimer = setTimeout(function () {
      bridgeHoldTimer = null;
      if (!audio || audio.paused) return;
      // Still in the last seconds of a song: the bridge is covering the coming change
      if (audio.duration > 10 && audio.duration - audio.currentTime < BRIDGE_LEAD_S + 0.5) return;
      stopBridge();
    }, BRIDGE_HOLD_MS);
  }

  /** Hidden and interrupted: keep the page awake, so a play command still reaches it. */
  function armAwake() {
    if (awakeCtx) return; // awakeTimer is its time limit now
    clearTimeout(awakeTimer);
    if (!interruptedAt || !document.hidden || !/Android/i.test(navigator.userAgent || '')) return;
    const age = Date.now() - interruptedAt;
    if (age > AWAKE_LIMIT_MS) return;
    awakeTimer = setTimeout(startAwake, Math.max(0, AWAKE_DELAY_MS - age));
  }

  function startAwake() {
    if (awakeCtx || !interruptedAt || !document.hidden || !audio.paused) return;
    if (MPUtils.storageGet(LAST_COPY_KEY, COPY_ID) !== COPY_ID) return;
    try {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      const signal = new ConstantSourceNode(ctx, { offset: AWAKE_LEVEL });
      signal.connect(ctx.destination);
      signal.start();
      awakeCtx = ctx;
      // A new sound output (earphones, a call) can suspend it: start it again
      let restarts = 0;
      ctx.onstatechange = function () {
        if (ctx !== awakeCtx || ctx.state === 'running') return;
        if (++restarts > 30) {
          stopAwake('restarts');
          return;
        }
        setTimeout(function () {
          if (ctx === awakeCtx) ctx.resume().catch(function () {});
        }, 1000);
      };
      log('awake-on');
      awakeTimer = setTimeout(function () {
        stopAwake('limit');
      }, Math.max(0, interruptedAt + AWAKE_LIMIT_MS - Date.now()));
    } catch (e) {
      log('awake-failed', (e && e.name) || '');
    }
  }

  function stopAwake(reason) {
    clearTimeout(awakeTimer);
    if (!awakeCtx) return;
    const ctx = awakeCtx;
    awakeCtx = null;
    log('awake-off', reason);
    try {
      ctx.close().catch(function () {});
    } catch (_) {}
  }

  function keepMediaSessionPlaying() {
    if (window.MPMediaSession && MPMediaSession.updatePlaybackState) {
      try {
        MPMediaSession.updatePlaybackState(true);
      } catch (_) {}
    }
  }

  function clearPlayRetries() {
    for (var i = 0; i < playRetryTimers.length; i++) {
      clearTimeout(playRetryTimers[i]);
    }
    playRetryTimers = [];
  }

  /**
   * Multi-shot play() retries — critical when Chrome Android freezes the page
   * between tracks or rejects the first play() after a background src change.
   */
  function schedulePlayRetries() {
    clearPlayRetries();
    if (!playbackIntent) return;
    for (var i = 0; i < PLAY_RETRY_DELAYS_MS.length; i++) {
      (function (delay) {
        var id = setTimeout(function () {
          if (!playbackIntent || !audio || !currentTrack) return;
          if (!audio.paused && !audio.ended) {
            clearPlayRetries();
            return;
          }
          if (window.MPAudioEnhance && MPAudioEnhance.resume) MPAudioEnhance.resume();
          tryPlay(currentTrack, true);
        }, delay);
        playRetryTimers.push(id);
      })(PLAY_RETRY_DELAYS_MS[i]);
    }
  }

  function resumeIfIntended() {
    if (!playbackIntent || !audio || !currentTrack) return;
    if (offlineSince && (waitTimer || audio.readyState < PRELOAD_MIN_READY)) {
      if (waitTimer) retryLoad(); // the owner is back: do not wait for the next try
      return;
    }
    if (window.MPAudioEnhance && MPAudioEnhance.resume) MPAudioEnhance.resume();
    if (!audio.paused && !audio.ended) return;
    pendingPlayRetry = true;
    keepMediaSessionPlaying();
    tryPlay(currentTrack, true);
    schedulePlayRetries();
  }

  function continueOnReturn() {
    clearTimeout(returnTimer);
    // The owner saw the paused player and left it so: the next screen unlock must not start
    // it. (Leaving within 3 s is opening the other app, whose sound came a moment earlier.)
    if (document.hidden && interruptedOnScreen && Date.now() - interruptedAt > 3000) interruptedAt = 0;
    if (!interruptedAt || document.hidden || !/Android/i.test(navigator.userAgent || '')) return;
    returnTimer = setTimeout(function () {
      if (!interruptedAt || document.hidden || !audio.paused) return;
      const age = Date.now() - interruptedAt;
      interruptedAt = 0;
      if (age > RETURN_LIMIT_MS || MPUtils.storageGet(LAST_COPY_KEY, COPY_ID) !== COPY_ID) return;
      log('continue-on-return', 'after ' + Math.round(age / 1000) + 's');
      continuedAt = Date.now();
      play();
      riseMs = FADE_RETURN_MS;
    }, RETURN_DELAY_MS);
  }

  function bindLifecycleResume() {
    if (lifecycleBound) return;
    lifecycleBound = true;

    var onFg = function () {
      // Page Lifecycle / tab focus / returning from another app
      resumeIfIntended();
    };

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) onFg();
      continueOnReturn();
      if (document.hidden) {
        savePlace();
        armAwake();
      } else stopAwake('visible');
    });
    window.addEventListener('pagehide', savePlace);
    window.addEventListener('online', function () {
      prefetchNotBefore = 0;
      if (offlineSince) retryLoad();
    });
    // Another open copy of the player started: this one need not wait any longer
    window.addEventListener('storage', function (e) {
      if (e.key === LAST_COPY_KEY) stopAwake('other-copy');
    });
    window.addEventListener('pageshow', onFg);
    window.addEventListener('focus', onFg);
    // Page Lifecycle API (Chrome)
    document.addEventListener('resume', onFg);
    document.addEventListener('freeze', function () {
      stopAwake('freeze');
      // Persist intent; play will be retried on resume
      if (playbackIntent) persist();
    });
  }

  function setGain(g) {
    gain = g;
    if (audio) audio.volume = Math.max(0, Math.min(1, userVolume * gain * level));
  }

  /** A song that has not been measured plays as it is */
  function levelOf(track) {
    return track.lufs > TARGET_LUFS ? Math.pow(10, (TARGET_LUFS - track.lufs) / 20) : 1;
  }

  function endRamp() {
    clearInterval(rampTimer);
    rampTimer = null;
    ramp = null;
  }

  function startRamp(to, ms, done) {
    endRamp();
    ramp = { from: gain, to: to, start: performance.now(), ms: ms, done: done || null };
    rampTimer = setInterval(stepRamp, 20);
  }

  /** By the clock, so late timers make it coarser but never longer */
  function stepRamp() {
    if (!ramp) return;
    const r = ramp;
    const t = Math.min(1, (performance.now() - r.start) / r.ms);
    // Even steps for the ear: slow at the quiet end
    const eased = r.to > r.from ? t * t : t * (2 - t);
    setGain(r.from + (r.to - r.from) * eased);
    if (t < 1) return;
    endRamp();
    if (r.done) r.done();
  }

  function rise() {
    startRamp(1, riseMs);
    riseMs = FADE_IN_MS;
  }

  /** Forget a fade-out that is under way, without pausing */
  function dropStop() {
    stopping = false;
    rewindAfterStop = false;
    endRamp();
  }

  function finishStop() {
    const rewind = rewindAfterStop;
    dropStop();
    if (!audio) return;
    audio.pause();
    if (rewind) audio.currentTime = 0;
  }

  /** Something is really sounding, and the song does not end by itself in the meantime */
  function worthFading() {
    return (
      canFade &&
      !audio.paused &&
      !audio.ended &&
      !audio.muted &&
      audio.volume > 0 &&
      audio.readyState >= 3 &&
      audio.duration - audio.currentTime > BRIDGE_LEAD_S
    );
  }

  function init(audioEl) {
    audio = audioEl || document.createElement('audio');
    audio.volume = 0.5;
    canFade = audio.volume === 0.5;
    wireAudioElement(audio);

    // Shadow preloader (never attached to Web Audio — avoids MediaElementSource limits)
    preloader = document.createElement('audio');
    preloader.preload = 'auto';
    preloader.controls = false;
    preloader.muted = true;
    preloader.crossOrigin = 'anonymous';
    preloader.setAttribute('playsinline', '');
    preloader.setAttribute('aria-hidden', 'true');
    preloader.style.cssText = 'display:none!important';
    // Park in DOM — some browsers buffer more reliably when in document
    if (audio.parentNode) {
      audio.parentNode.appendChild(preloader);
    } else {
      document.body.appendChild(preloader);
    }

    bridge = createBridge();
    if (bridge) preloader.parentNode.appendChild(bridge);

    bindLifecycleResume();
    return audio;
  }

  function setStatus(status) {
    emit('status', status);
    const el = document.getElementById('player-status');
    if (el) {
      el.dataset.status = status;
      el.textContent =
        status === 'loading'
          ? 'Loading…'
          : status === 'error'
            ? 'Error'
            : status === 'playing'
              ? 'Playing'
              : status === 'paused'
                ? 'Paused'
                : '';
    }
    document.body.dataset.playerStatus = status;
  }

  function clearLoadTimer() {
    if (loadTimer) {
      clearTimeout(loadTimer);
      loadTimer = null;
    }
  }

  function clearStallTimer() {
    if (stallTimer) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  }

  function armLoadTimer(track, generation, autoplay) {
    clearLoadTimer();
    loadTimer = setTimeout(function () {
      loadTimer = null;
      if (generation !== loadGeneration) return;
      if (!audio || currentTrack !== track) return;
      // Still no usable media → try next CDN / path
      if (audio.readyState < PRELOAD_MIN_READY) {
        log('load-timeout', 'rs=' + audio.readyState);
        console.warn('Load timeout, trying alternate source for', track.name);
        urlAttempt += 1;
        keepPlace();
        // Paused from outside meanwhile: load it, but do not play over the other app
        applyUrl(track, autoplay && playbackIntent, generation);
      }
    }, document.hidden ? LOAD_TIMEOUT_HIDDEN_MS : LOAD_TIMEOUT_MS);
  }

  function armStallTimer() {
    clearStallTimer();
    if (!audio) return;
    const armedAt = audio.currentTime;
    const armedTrack = currentTrack;
    stallTimer = setTimeout(function () {
      stallTimer = null;
      if (!audio || !currentTrack || currentTrack !== armedTrack) return;
      if (audio.paused || audio.ended || loadTimer || blobAbort || offlineSince) return;
      // Playback kept moving (e.g. 'stalled' fired while data was still buffered):
      // leave it alone — the seek below would itself cause an audible glitch.
      if (audio.currentTime > armedAt + 0.5) return;
      // Mid-play stall recovery
      const t = audio.currentTime;
      const track = currentTrack;
      log('stall-recovery', 'rs=' + audio.readyState);
      console.warn('Playback stall recovery at', t, track && track.name);
      // 1) soft nudge
      try {
        if (Number.isFinite(t) && t > 0.25) {
          audio.currentTime = Math.max(0, t - 0.05);
        }
        const p = audio.play();
        if (p && p.catch) p.catch(function () {});
      } catch (_) {}

      // 2) if still starved shortly after, flip CDN while preserving position
      setTimeout(function () {
        if (!audio || currentTrack !== track || !playbackIntent) return;
        if (loadTimer || blobAbort || offlineSince) return;
        if (audio.currentTime > t + 0.5) return;
        if (audio.readyState >= 3 && !audio.paused) return;
        recoverWithAlternateUrl(track, t);
      }, 2500);
    }, document.hidden ? STALL_TIMEOUT_HIDDEN_MS : STALL_TIMEOUT_MS);
  }

  function recoverWithAlternateUrl(track, resumeAt) {
    const urls = MPUtils.getAudioUrlCandidates(track);
    if (!urls.length) return;
    urlAttempt = Math.min(urlAttempt + 1, urls.length - 1);
    const url = urls[urlAttempt] || urls[0];
    const gen = ++loadGeneration;
    log('switch-source', srcLabel(url) + ' resume=' + (Number.isFinite(resumeAt) ? resumeAt.toFixed(1) : '-'));
    startBridge('switch-source');
    suppressEnded = true;
    setStatus('loading');
    if (!resumePoint && resumeAt > 1) resumePoint = { id: track.id, pos: resumeAt, quiet: false };
    audio.crossOrigin = 'anonymous';
    audio.src = url;
    audio.load();
    const onMeta = function () {
      audio.removeEventListener('loadedmetadata', onMeta);
      if (gen !== loadGeneration) return;
      suppressEnded = false;
      if (playbackIntent) tryPlay(track);
    };
    audio.addEventListener('loadedmetadata', onMeta);
    armLoadTimer(track, gen, true);
  }

  function captureSessionScopeFromUI() {
    var genre = 'All';
    var artist = 'All';
    var artistMode = 'exact';
    var artistRules = [];
    if (window.MPLibrary && typeof MPLibrary.getGenre === 'function') {
      genre = MPLibrary.getGenre() || 'All';
    } else {
      genre = (document.getElementById('dropGenre') || {}).value || 'All';
    }
    if (window.MPLibrary && typeof MPLibrary.getArtistRules === 'function') {
      artistRules = MPLibrary.getArtistRules() || [];
    }
    if (window.MPLibrary && typeof MPLibrary.getArtist === 'function') {
      artist = MPLibrary.getArtist() || 'All';
    } else {
      artist = (document.getElementById('dropArtist') || {}).value || 'All';
    }
    if (window.MPLibrary && typeof MPLibrary.getArtistMatchMode === 'function') {
      artistMode = MPLibrary.getArtistMatchMode() || 'exact';
    }
    if (!artistRules.length) {
      artist = 'All';
      artistMode = 'exact';
    } else if (artistRules.length === 1) {
      artist = artistRules[0].value;
      artistMode = artistRules[0].mode === 'involves' ? 'involves' : 'exact';
    } else {
      artistMode = 'multi';
      if (window.MPLibrary && typeof MPLibrary.formatArtistRulesLabel === 'function') {
        artist = MPLibrary.formatArtistRulesLabel(artistRules);
      }
    }
    sessionScope = {
      genre: genre,
      artist: artist,
      artistMode: artistMode,
      artistRules: artistRules,
    };
  }

  function formatSessionScopeLabel(genre, artist, artistMode, artistRules) {
    genre = genre || 'All';
    artist = artist || 'All';
    artistMode = artistMode || 'exact';
    artistRules = artistRules || [];

    var artistLabel = '';
    if (artistRules.length) {
      if (window.MPLibrary && typeof MPLibrary.formatArtistRulesLabel === 'function') {
        artistLabel = MPLibrary.formatArtistRulesLabel(artistRules);
      } else {
        artistLabel = artistRules
          .map(function (r) {
            return r.mode === 'involves' ? r.value + '+' : r.value;
          })
          .join(' · ');
      }
    } else if (artist !== 'All') {
      artistLabel = artistMode === 'involves' ? artist + '+' : artist;
    }

    if (genre === 'All' && !artistLabel) return 'All Songs';
    if (genre === 'All') {
      // Multi: "A+ · B · C" already lists everyone; single: "A's Songs"
      if (artistRules.length > 1) return artistLabel;
      return artistLabel + "'s Songs";
    }
    if (!artistLabel) return genre + ' Songs';
    if (artistRules.length > 1) return artistLabel + ' · ' + genre;
    return artistLabel + "'s " + genre + ' Songs';
  }

  function setQueue(tracks, startId, preferredMode) {
    queue = (tracks || []).slice();
    if (preferredMode) mode = preferredMode;
    // New queue = new active session; scope follows filters *at apply time*
    captureSessionScopeFromUI();
    resetPlayCounts();
    clearShuffleState();
    upcomingTrack = null;
    clearPreloader();
    if (mode === 'Random' && queue.length) {
      // Build a full shuffle; optional start track is first so prev/next stay coherent
      rebuildShuffleOrder(startId != null ? startId : null, null);
      shufflePos = 0;
      queueIndex = shuffleOrder[0];
    } else if (startId != null) {
      const idx = queue.findIndex((t) => t.id === startId);
      queueIndex = idx >= 0 ? idx : 0;
    } else {
      queueIndex = queue.length ? 0 : -1;
    }
    updateModeUI();
    // Sleep timer is bound to the previous session queue — cancel on replace
    if (window.MPSleepTimer && typeof MPSleepTimer.onQueueChange === 'function') {
      MPSleepTimer.onQueueChange();
    }
    if (queueIndex >= 0) loadTrack(queue[queueIndex], true);
  }

  function setMode(newMode) {
    mode = newMode === 'Loop' ? 'Loop' : 'Random';
    resetPlayCounts();
    upcomingTrack = null;
    clearPreloader();
    if (mode === 'Random') {
      // Keep the song that is playing as the current shuffle position (first)
      const curId = currentTrack && currentTrack.id;
      rebuildShuffleOrder(curId != null ? curId : null, null);
      shufflePos = 0;
      if (shuffleOrder.length) queueIndex = shuffleOrder[0];
    } else {
      clearShuffleState();
      // Loop uses natural catalog order; snap queueIndex to current track
      if (currentTrack) {
        const idx = queue.findIndex(function (t) {
          return t.id === currentTrack.id;
        });
        if (idx >= 0) queueIndex = idx;
      }
    }
    updateModeUI();
    emit('mode', mode);
    persist();
    ensureUpcomingAndPreload();
  }

  function toggleMode() {
    setMode(mode === 'Random' ? 'Loop' : 'Random');
    MPUtils.toast(mode + ' mode');
  }

  /**
   * Mode control + session pill.
   * Pill always reflects the *playing* session (last applied queue scope + mode),
   * never the pending Library filter dropdowns.
   */
  /**
   * Mode icons — monochrome SVG (currentColor = gold).
   * Random: two thick S-ribbons crossing (Dreamstime shuffle style); both heads → right.
   * Loop: dual U-turns (Magnific media-loop style) — not a single ↻ like Replay.
   */
  const MODE_ICON_RANDOM =
    '<svg class="ctrl-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    // TL → BR: start/end same vertical span (y≈8.2↔16) so left isn’t taller than right
    '<path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="butt" stroke-linejoin="round" d="M2 8.2h2.6c2.5 0 4 1.6 5.6 3.9 1.5 2.3 3 3.9 5.4 3.9H18.6"/>' +
    '<path fill="currentColor" stroke="none" d="M16.8 13 22 16l-5.2 3z"/>' +
    // BL → TR: mirror — ends at y≈8.2
    '<path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="butt" stroke-linejoin="round" d="M2 15.8h2.6c2.5 0 4-1.6 5.6-3.9 1.5-2.3 3-3.9 5.4-3.9H18.6"/>' +
    '<path fill="currentColor" stroke="none" d="M16.8 11 22 8l-5.2-3z"/>' +
    '</svg>';
  const MODE_ICON_LOOP =
    '<svg class="ctrl-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    // Top: open U on left + clean triangle → right
    '<path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="M6 12.2C6 7.8 9 5.4 13.6 5.4H16.5"/>' +
    '<path fill="currentColor" stroke="none" d="M15.6 2.8 21.2 5.4l-5.6 2.6z"/>' +
    // Bottom: open U on right + clean triangle → left
    '<path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="M18 11.8c0 4.4-3 6.8-7.6 6.8H7.5"/>' +
    '<path fill="currentColor" stroke="none" d="M8.4 21.2 2.8 18.6l5.6-2.6z"/>' +
    '</svg>';

  function updateModeUI() {
    const btn = document.getElementById('mode-button');
    if (btn) {
      const isLoop = mode === 'Loop';
      btn.innerHTML = isLoop ? MODE_ICON_LOOP : MODE_ICON_RANDOM;
      btn.setAttribute('aria-label', 'Play mode: ' + mode);
      btn.title = isLoop
        ? 'Loop mode — click for Random'
        : 'Random mode — click for Loop';
    }
    const label = document.getElementById('current-play-mode');
    if (label) {
      const rules = sessionScope.artistRules || [];
      const scope = formatSessionScopeLabel(
        sessionScope.genre,
        sessionScope.artist,
        sessionScope.artistMode,
        rules
      );
      label.textContent = scope + ' · ' + mode;
      label.title = scope + ' · ' + mode;
      label.classList.toggle('is-long-scope', rules.length > 2 || String(scope).length > 42);
    }
  }

  function resetPlayCounts() {
    playCounts = new Map();
    for (const t of queue) playCounts.set(t.id, 0);
  }

  function clearShuffleState() {
    shuffleOrder = [];
    shufflePos = -1;
    nextShuffleOrder = null;
  }

  /**
   * Fisher–Yates permutation of queue indices.
   * @param {number|string|null} preferFirstId - place this track first (new session / pick)
   * @param {number|string|null} avoidFirstId - after a full pass, avoid starting with last song
   * @returns {number[]}
   */
  function makeShuffleOrder(preferFirstId, avoidFirstId) {
    const n = queue.length;
    const order = [];
    for (let i = 0; i < n; i++) order.push(i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }
    if (preferFirstId != null && n > 0) {
      const qi = queue.findIndex(function (t) {
        return t.id === preferFirstId;
      });
      if (qi >= 0) {
        const pos = order.indexOf(qi);
        if (pos > 0) {
          order.splice(pos, 1);
          order.unshift(qi);
        } else if (pos < 0) {
          order.unshift(qi);
        }
      }
    } else if (avoidFirstId != null && n > 1) {
      const qi = queue.findIndex(function (t) {
        return t.id === avoidFirstId;
      });
      if (qi >= 0 && order[0] === qi) {
        const j = 1 + Math.floor(Math.random() * (n - 1));
        const tmp = order[0];
        order[0] = order[j];
        order[j] = tmp;
      }
    }
    return order;
  }

  function rebuildShuffleOrder(preferFirstId, avoidFirstId) {
    shuffleOrder = makeShuffleOrder(preferFirstId, avoidFirstId);
    nextShuffleOrder = null;
  }

  /** Ensure Random has a valid order aligned with the current queue. */
  function ensureShuffleReady() {
    if (mode !== 'Random' || !queue.length) return false;
    if (
      !shuffleOrder.length ||
      shuffleOrder.length !== queue.length ||
      shuffleOrder.some(function (qi) {
        return qi < 0 || qi >= queue.length;
      })
    ) {
      const curId = currentTrack && currentTrack.id;
      rebuildShuffleOrder(curId != null ? curId : null, null);
      shufflePos = 0;
      if (curId != null) {
        const qi = queue.findIndex(function (t) {
          return t.id === curId;
        });
        const sp = shuffleOrder.indexOf(qi);
        if (sp >= 0) shufflePos = sp;
      }
    }
    if (shufflePos < 0 || shufflePos >= shuffleOrder.length) {
      // Snap pos to current track if possible
      if (currentTrack) {
        const qi = queue.findIndex(function (t) {
          return t.id === currentTrack.id;
        });
        const sp = shuffleOrder.indexOf(qi);
        shufflePos = sp >= 0 ? sp : 0;
      } else {
        shufflePos = 0;
      }
    }
    return shuffleOrder.length > 0;
  }

  function trackAtShufflePos(pos) {
    if (pos < 0 || pos >= shuffleOrder.length) return null;
    const qi = shuffleOrder[pos];
    return queue[qi] || null;
  }

  function revokeObjectUrl() {
    if (objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch (_) {}
      objectUrl = null;
    }
    if (blobAbort) {
      try {
        blobAbort.abort();
      } catch (_) {}
      blobAbort = null;
    }
  }

  function clearPreloader() {
    clearPrefetch();
    if (!preloader) return;
    try {
      preloader.removeAttribute('src');
      preloader.removeAttribute('data-track-id');
      preloader.load();
    } catch (_) {}
  }

  function clearPrefetch() {
    if (prefetchState.ctrl) {
      try {
        prefetchState.ctrl.abort();
      } catch (_) {}
    }
    if (prefetchState.url) {
      try {
        URL.revokeObjectURL(prefetchState.url);
      } catch (_) {}
    }
    prefetchState = { id: null, url: null, ctrl: null };
  }

  /** Download the whole upcoming track into memory (one at a time, CDN fallbacks in order). */
  function prefetchTrack(track) {
    if (!track || typeof fetch !== 'function' || typeof AbortController === 'undefined') return;
    if (prefetchState.id === track.id || Date.now() < prefetchNotBefore) return;
    if (currentTrack && currentTrack.id === track.id) return;
    clearPrefetch();
    const urls = MPUtils.getAudioUrlCandidates(track);
    if (!urls.length) return;
    const ctrl = new AbortController();
    prefetchState = { id: track.id, url: null, ctrl: ctrl };
    let i = 0;
    const attempt = function () {
      return MPUtils.fetchAsMpegObjectUrl(urls[i], ctrl.signal).catch(function (e) {
        i += 1;
        if ((e && e.name === 'AbortError') || i >= urls.length) throw e;
        return attempt();
      });
    };
    attempt()
      .then(function (blobUrl) {
        if (prefetchState.ctrl !== ctrl) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch (_) {}
          return;
        }
        prefetchState.url = blobUrl;
        prefetchDelay = 0;
      })
      .catch(function () {
        // Streaming still works; just no in-memory copy for this track (yet)
        if (prefetchState.ctrl !== ctrl) return;
        prefetchState = { id: null, url: null, ctrl: null };
        prefetchDelay = Math.min(120000, prefetchDelay ? prefetchDelay * 2 : 15000);
        prefetchNotBefore = Date.now() + prefetchDelay;
      });
  }

  /** Hand over a finished prefetch for this track (caller owns the blob: URL). */
  function takePrefetched(track) {
    if (!track || prefetchState.id !== track.id) return null;
    const url = prefetchState.url;
    if (!url) {
      // Still downloading: streaming takes over, so stop the duplicate download
      clearPrefetch();
      return null;
    }
    prefetchState = { id: null, url: null, ctrl: null };
    return url;
  }

  /**
   * Choose the track that will play after the current one (without advancing).
   */
  function computeUpcoming() {
    if (!queue.length || !currentTrack) return null;

    if (mode === 'Loop') {
      if (queueIndex < 0) return queue[0];
      return queue[(queueIndex + 1) % queue.length];
    }

    // Random: next slot in the fixed shuffle order (prepare a new order at the end)
    if (!ensureShuffleReady()) return null;
    if (shufflePos + 1 < shuffleOrder.length) {
      return trackAtShufflePos(shufflePos + 1);
    }
    // Last song in this pass — precompute the next cycle for preload
    if (!nextShuffleOrder || nextShuffleOrder.length !== queue.length) {
      nextShuffleOrder = makeShuffleOrder(null, currentTrack.id);
    }
    if (!nextShuffleOrder.length) return null;
    return queue[nextShuffleOrder[0]] || null;
  }

  function ensureUpcomingAndPreload() {
    if (!queue.length || !currentTrack) return;
    if (!upcomingTrack || !queue.some(function (t) {
      return t.id === upcomingTrack.id;
    })) {
      upcomingTrack = computeUpcoming();
    }
    // Avoid preloading the song already playing
    if (upcomingTrack && currentTrack && upcomingTrack.id === currentTrack.id) {
      upcomingTrack = computeUpcoming();
    }
    if (upcomingTrack) preloadTrack(upcomingTrack);
  }

  function preloadTrack(track) {
    if (!preloader || !track) return;
    const url = primaryUrl(track);
    if (!url) return;

    // Already warming this track
    if (preloader.getAttribute('data-track-id') === String(track.id)) {
      if (preloader.readyState >= PRELOAD_MIN_READY) return;
      // keep loading
      return;
    }

    try {
      preloader.setAttribute('data-track-id', String(track.id));
      preloader.crossOrigin = 'anonymous';
      // metadata only — avoid buffering a full second MP3 into memory
      preloader.preload = 'metadata';
      preloader.src = url;
      preloader.load();
    } catch (e) {
      console.warn('Preload failed', e);
    }
    // Intentionally no <link rel=preload> of full audio files (memory / bandwidth).
  }

  function isPreloaded(track) {
    if (!preloader || !track) return false;
    return (
      preloader.getAttribute('data-track-id') === String(track.id) &&
      preloader.readyState >= PRELOAD_MIN_READY &&
      preloader.error == null
    );
  }

  function loadTrack(track, autoplay) {
    if (!track || !audio) return;
    const gen = ++loadGeneration;
    currentTrack = track;
    endWait();
    // Only a reopened player goes on inside the song; a song that is chosen starts at 0
    if (resumePoint && (resumePoint.id !== track.id || !resumePoint.quiet)) resumePoint = null;
    urlAttempt = 0;
    blobMode = false;
    revokeObjectUrl();
    suppressEnded = true;
    dropStop();
    level = levelOf(track);
    setGain(1); // a song starts at its full volume
    clearLoadTimer();
    clearStallTimer();
    clearPlayRetries();

    if (autoplay) {
      playbackIntent = true;
      pendingPlayRetry = true;
      advancing = true;
      keepMediaSessionPlaying();
    } else {
      advancing = false;
    }

    // Invalidate upcoming if we're jumping elsewhere
    if (upcomingTrack && upcomingTrack.id === track.id) {
      upcomingTrack = null;
    }

    // IMPORTANT (Android Chrome / installed PWA):
    // Do NOT pause() before src change when auto-advancing. pause()+src+play()
    // in the background often loses continuous playback and requires a fresh
    // user gesture. Just assign the next URL and call play().
    if (!autoplay) {
      try {
        audio.pause();
      } catch (_) {}
    }

    // Fastest path: the whole file is already in memory (no network while playing)
    const urls = MPUtils.getAudioUrlCandidates(track);
    let startUrl = urls[0];
    const memoryUrl = takePrefetched(track);
    if (memoryUrl) {
      startUrl = memoryUrl;
    } else if (isPreloaded(track) && preloader.currentSrc) {
      // Fast path: promote warm preloader URL (HTTP cache already filled)
      startUrl = preloader.currentSrc || preloader.src || startUrl;
      // Use same host as preloaded for cache hit
      const preUrl = preloader.getAttribute('src') || preloader.src;
      if (preUrl) startUrl = preUrl;
    }

    setStatus(autoplay ? 'loading' : 'paused');
    applyUrl(track, autoplay, gen, startUrl);
    // Owned like the last-resort blob: revoked on the next track change / source switch
    if (memoryUrl) {
      if (audio.getAttribute('src') === memoryUrl) {
        objectUrl = memoryUrl;
      } else {
        try {
          URL.revokeObjectURL(memoryUrl);
        } catch (_) {}
      }
    }

    markPlayed(track.id);
    // After marking current, plan & warm the following track
    upcomingTrack = null;
    ensureUpcomingAndPreload();

    emit('trackchange', track);
    updateNowPlayingUI(track);
    persist();

    if (autoplay) {
      // Fire retries even if the first play() is deferred while backgrounded
      schedulePlayRetries();
    }
  }

  /**
   * Retry play when media becomes ready after next/prev/source failover.
   * Avoids "Tap to play" when the original click gesture has expired.
   */
  function maybeResumePlayback() {
    if (!audio || !currentTrack) return;
    if (!playbackIntent && !pendingPlayRetry) return;
    if (!audio.paused && !audio.ended) return;
    if (audio.readyState < PRELOAD_MIN_READY) return;
    tryPlay(currentTrack, true);
  }

  function applyUrl(track, autoplay, generation, forcedUrl) {
    if (generation != null && generation !== loadGeneration) return;

    const urls = MPUtils.getAudioUrlCandidates(track);
    if (!urls.length) {
      setStatus('error');
      MPUtils.toast('No audio URL for this track');
      return;
    }

    if (urlAttempt >= urls.length) {
      if (!blobMode) {
        blobMode = true;
        loadViaBlob(track, autoplay, generation);
        return;
      }
      skipBroken(track, generation);
      return;
    }

    setStatus(autoplay ? 'loading' : 'paused');
    const url = forcedUrl && urlAttempt === 0 ? forcedUrl : urls[urlAttempt];
    audio.crossOrigin = 'anonymous';
    // Prefer network stream (range requests); avoid long-lived full-file copies
    const prev = audio.getAttribute('src') || '';
    if (prev !== url || audio.error) {
      log('load', srcLabel(url) + ' attempt=' + urlAttempt);
      // Replacing the source removes the current player from Chrome's media session
      if (autoplay) startBridge('load');
      // Drop previous blob: URL if any (frees memory)
      revokeObjectUrl();
      audio.src = url;
      audio.load();
    }
    suppressEnded = false;
    armLoadTimer(track, generation != null ? generation : loadGeneration, autoplay);
    if (autoplay) tryPlay(track);
  }

  /**
   * @param {object} track
   * @param {boolean} [isRetry] silent retry from canplay
   */
  function tryPlay(track, isRetry) {
    if (!audio || !track || audio.error) return;
    if (window.MPAudioEnhance && MPAudioEnhance.resume) MPAudioEnhance.resume();

    // Keep OS media session alive during background transitions
    if (playbackIntent) keepMediaSessionPlaying();

    var p;
    try {
      p = audio.play();
    } catch (syncErr) {
      pendingPlayRetry = true;
      if (playbackIntent) {
        setStatus('loading');
        schedulePlayRetries();
      }
      return;
    }

    if (p && typeof p.then === 'function') {
      p.then(function () {
        if (stopping) return; // paused again meanwhile
        audioUnlocked = true;
        playbackIntent = true;
        pendingPlayRetry = false;
        advancing = false;
        clearPlayRetries();
        if (window.MPAudioEnhance) {
          if (MPAudioEnhance.ensureGraph) MPAudioEnhance.ensureGraph();
          if (MPAudioEnhance.resume) MPAudioEnhance.resume();
        }
        setStatus('playing');
        keepMediaSessionPlaying();
        ensureUpcomingAndPreload();
      }).catch(function (err) {
        const name = (err && err.name) || '';
        // New load aborted this play() — another loadTrack is in flight
        if (name === 'AbortError') return;
        if (!isRetry) log('play-rejected', name || String(err));

        // Not ready yet / autoplay policy / background freeze:
        // keep intent and retry (canplay + scheduled retries + visibility).
        pendingPlayRetry = true;
        if (name === 'NotAllowedError' && !audioUnlocked && !playbackIntent) {
          setStatus('paused');
          console.info('Autoplay blocked until a control is used');
          return;
        }
        // After a successful play earlier in the session, keep trying —
        // Android often rejects the first play() after a background src change.
        setStatus(audioUnlocked || playbackIntent ? 'loading' : 'paused');
        if (playbackIntent) {
          keepMediaSessionPlaying();
          if (!isRetry) schedulePlayRetries();
        }
        if (!isRetry) {
          console.warn('play() deferred, will retry when ready:', name || err);
        }
      });
    }
  }

  function loadViaBlob(track, autoplay, generation) {
    // Last resort only — full download is slower; prefer streaming
    const urls = MPUtils.getAudioUrlCandidates(track);
    const url = urls[0];
    if (!url) {
      setStatus('error');
      return;
    }
    setStatus(autoplay ? 'loading' : 'paused');
    clearLoadTimer();
    clearStallTimer();
    revokeObjectUrl();
    const ctrl = new AbortController();
    blobAbort = ctrl;
    blobMode = true;
    let noAnswer = false;
    let answerTimer = null;
    const waitForMore = function () {
      clearTimeout(answerTimer);
      answerTimer = setTimeout(function () {
        noAnswer = true;
        ctrl.abort();
      }, ANSWER_LIMIT_MS);
    };
    waitForMore();
    log('load', 'full-download ' + srcLabel(url));
    if (autoplay) startBridge('full-download');

    MPUtils.fetchAsMpegObjectUrl(url, ctrl.signal, waitForMore)
      .then(function (blobUrl) {
        clearTimeout(answerTimer);
        if (blobAbort !== ctrl) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        keepPlace();
        objectUrl = blobUrl;
        suppressEnded = false;
        audio.crossOrigin = 'anonymous';
        audio.src = objectUrl;
        audio.load();
        if (autoplay && playbackIntent) tryPlay(track);
        else setStatus('paused');
      })
      .catch(function (e) {
        clearTimeout(answerTimer);
        if (blobAbort !== ctrl) return; // another song or source meanwhile
        blobAbort = null;
        console.warn('Blob load failed', e);
        if (!playbackIntent) {
          setStatus('paused'); // play() tries again
        } else if (!noAnswer && /^HTTP 4(04|10)$/.test((e && e.message) || '')) {
          skipBroken(track, generation);
        } else {
          waitForNetwork(track, generation);
        }
      });
  }

  /** This song cannot be played at all: go on with the next one, if music is still wanted */
  function skipBroken(track, generation) {
    endWait();
    setStatus('error');
    MPUtils.toast('Could not play: ' + track.name);
    emit('loaderror', track);
    setTimeout(function () {
      if (playbackIntent && generation === loadGeneration) next(true);
    }, 800);
  }

  /**
   * Every address failed. Without network the song stays and is tried again. If the network
   * does work, it is tried once more and then skipped.
   */
  function waitForNetwork(track, generation) {
    clearLoadTimer();
    clearStallTimer();
    clearPlayRetries();
    if (!offlineSince) {
      offlineSince = Date.now();
      MPUtils.toast('No connection — waiting for the network');
    }
    document.body.classList.remove('is-playing');
    setStatus('loading');
    const token = ++waitToken;
    networkAnswers(track).then(function (answers) {
      if (token !== waitToken || generation !== loadGeneration) return;
      deadRounds = answers ? deadRounds + 1 : 0;
      if (deadRounds >= 2) {
        skipBroken(track, generation);
        return;
      }
      waitDelay = answers ? 1000 : Math.min(RETRY_MAX_MS, waitDelay ? waitDelay * 2 : 1000);
      log('no-network', (answers ? 'answers, ' : '') + 'again in ' + waitDelay / 1000 + 's');
      waitTimer = setTimeout(retryLoad, waitDelay);
    });
  }

  /** Does any of the song's servers answer at all, whatever it says? */
  function networkAnswers(track) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () {
      ctrl.abort();
    }, 5000);
    const asked = MPUtils.getAudioUrlCandidates(track).map(function (url) {
      return fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
    });
    return Promise.any(asked).then(
      function () {
        clearTimeout(timer);
        return true;
      },
      function () {
        clearTimeout(timer);
        return false;
      }
    );
  }

  function retryLoad() {
    clearTimeout(waitTimer);
    waitTimer = null;
    waitToken += 1;
    if (!currentTrack || !playbackIntent) return;
    if (offlineSince && Date.now() - offlineSince > WAIT_LIMIT_MS) {
      log('no-network', 'given up');
      pause(true);
      return;
    }
    keepPlace();
    urlAttempt = 0;
    blobMode = false;
    applyUrl(currentTrack, true, loadGeneration);
  }

  /** The song plays, was paused, or another one was chosen */
  function endWait() {
    clearTimeout(waitTimer);
    waitTimer = null;
    waitToken += 1;
    waitDelay = 0;
    deadRounds = 0;
    offlineSince = 0;
  }

  /** The same song is about to get another address: go on from where it is */
  function keepPlace() {
    if (resumePoint || !audio || !currentTrack || !(audio.currentTime > 1)) return;
    resumePoint = { id: currentTrack.id, pos: audio.currentTime, quiet: false };
  }

  function goToResumePoint() {
    if (!resumePoint || !currentTrack) return;
    // Another address in the last seconds: play the end, not the whole song again
    if (!resumePoint.quiet) resumePoint.pos = Math.min(resumePoint.pos, audio.duration - 0.5);
    else if (!(resumePoint.pos < audio.duration - 2)) resumePoint.pos = 0;
    if (resumePoint.id !== currentTrack.id || !(resumePoint.pos > 0)) {
      resumePoint = null;
      return;
    }
    if (resumePoint.quiet && canFade && !ramp) setGain(FADE_LOW); // 'playing' lets it rise
    audio.currentTime = resumePoint.pos;
  }

  /** The next load of this song starts there (the player was opened again) */
  function startAt(id, pos) {
    if (pos > 1) resumePoint = { id: id, pos: pos, quiet: true };
  }

  /** Leaving the page. Only the copy that played last: another one may be playing by now */
  function savePlace() {
    if (MPUtils.storageGet(LAST_COPY_KEY, COPY_ID) === COPY_ID) persist();
  }

  function onAudioError() {
    if (!currentTrack) return;
    log('error', 'code=' + (audio && audio.error ? audio.error.code : '-') + ' attempt=' + urlAttempt);
    if (blobMode && audio.getAttribute('src') !== objectUrl) return; // the last address, too late
    if (blobMode) {
      skipBroken(currentTrack, loadGeneration);
      return;
    }
    keepPlace();
    const urls = MPUtils.getAudioUrlCandidates(currentTrack);
    console.warn('Audio error on attempt', urlAttempt, urls[urlAttempt], audio && audio.error);
    urlAttempt += 1;
    const gen = loadGeneration;
    // After the last address applyUrl() turns to the blob. Paused meanwhile: load, but stay silent
    applyUrl(currentTrack, playbackIntent, gen);
  }

  function markPlayed(id) {
    playCounts.set(id, (playCounts.get(id) || 0) + 1);
  }

  function playById(id, newQueue) {
    playbackIntent = true;
    pendingPlayRetry = true;
    var queueReplaced = false;
    if (newQueue && newQueue.length) {
      queue = newQueue.slice();
      resetPlayCounts();
      clearShuffleState();
      queueReplaced = true;
    }
    if (!queue.length && window.MUSICS) {
      queue = window.MUSICS.slice();
      resetPlayCounts();
      clearShuffleState();
      queueReplaced = true;
    }
    upcomingTrack = null;
    clearPreloader();
    const idx = queue.findIndex((t) => t.id === id);
    if (idx >= 0) {
      queueIndex = idx;
      if (mode === 'Random') {
        // New shuffle of this selection with the chosen song first
        rebuildShuffleOrder(id, null);
        shufflePos = 0;
        queueIndex = shuffleOrder[0];
      }
      if (queueReplaced && window.MPSleepTimer && MPSleepTimer.onQueueChange) {
        MPSleepTimer.onQueueChange();
      }
      loadTrack(queue[queueIndex], true);
    } else {
      const track =
        (window.MPLibrary && MPLibrary.byId.get(id)) ||
        (window.MUSICS || []).find((m) => m.id === id);
      if (track) {
        queue = [track];
        queueIndex = 0;
        resetPlayCounts();
        if (mode === 'Random') {
          rebuildShuffleOrder(track.id, null);
          shufflePos = 0;
        } else {
          clearShuffleState();
        }
        if (window.MPSleepTimer && MPSleepTimer.onQueueChange) {
          MPSleepTimer.onQueueChange();
        }
        loadTrack(track, true);
      }
    }
  }

  function play() {
    if (!audio) return;
    log('play()');
    playbackIntent = true;
    advancing = false;
    riseMs = FADE_IN_MS;
    audio.muted = false;
    if (stopping) {
      // Pressed again during the fade-out: the song has never stopped
      dropStop();
      pendingPlayRetry = false;
      stoppedHere = false;
      rise();
      setStatus('playing');
      keepMediaSessionPlaying();
      document.body.classList.add('is-playing');
      return;
    }
    pendingPlayRetry = true;
    if (audio.paused) setGain(audio.currentTime > 1 ? FADE_LOW : 1);
    if (window.MPAudioEnhance) {
      if (MPAudioEnhance.ensureGraph) MPAudioEnhance.ensureGraph();
      if (MPAudioEnhance.resume) MPAudioEnhance.resume();
    }
    keepMediaSessionPlaying();
    if (currentTrack && (audio.error || (blobMode && !objectUrl && !blobAbort))) {
      retryLoad(); // it could not be loaded before
      return;
    }
    tryPlay(currentTrack || { name: '' }, false);
    schedulePlayRetries();
  }

  /** @param {boolean} [atOnce] without the fade (the sleep timer has its own) */
  function pause(atOnce) {
    log('pause()');
    playbackIntent = false;
    pendingPlayRetry = false;
    advancing = false;
    interruptedAt = 0;
    stoppedHere = true;
    stopAwake('pause');
    clearPlayRetries();
    stopBridge();
    endWait();
    if (!audio) return;
    if (audio.paused) {
      // Nothing is sounding (still loading, no network), so no 'pause' event will come
      document.body.classList.remove('is-playing');
      setStatus('paused');
      emit('pause', currentTrack);
    }
    if (atOnce || !worthFading()) {
      finishStop();
      return;
    }
    if (stopping) return;
    // The button answers at once; the media card follows the real pause
    stopping = true;
    document.body.classList.remove('is-playing');
    setStatus('paused');
    startRamp(FADE_LOW, FADE_OUT_MS, finishStop);
  }

  /** Pause and go back to the beginning */
  function stop() {
    pause();
    resumePoint = null;
    if (stopping) rewindAfterStop = true;
    else if (audio) audio.currentTime = 0;
  }

  function togglePlay() {
    if (!audio) return;
    if (offlineSince) {
      pause(true); // waiting for the network, nothing is sounding
      return;
    }
    // A tap just after the automatic start was still meant as "play"
    if (audio.paused || stopping || Date.now() - continuedAt < 700) play();
    else pause();
  }

  function replay() {
    if (!audio) return;
    resumePoint = null;
    try {
      audio.currentTime = 0;
    } catch (_) {}
    play();
  }

  function advanceTo(track) {
    if (!track) return;
    const idx = queue.findIndex(function (t) {
      return t.id === track.id;
    });
    if (idx >= 0) queueIndex = idx;
    loadTrack(track, true);
  }

  function next(fromEnded) {
    if (!queue.length) return;

    // Manual next: sleep timer may stop instead of advancing
    // (ended path already consulted shouldBlockNext before calling next(true))
    if (
      !fromEnded &&
      window.MPSleepTimer &&
      typeof MPSleepTimer.shouldBlockNext === 'function' &&
      MPSleepTimer.shouldBlockNext(false)
    ) {
      return;
    }

    // User clicked next / natural end — keep continuous playback intent
    playbackIntent = true;
    pendingPlayRetry = true;
    advancing = true;
    keepMediaSessionPlaying();

    // Prefer pre-planned (and ideally preloaded) next track
    let pick = upcomingTrack;
    upcomingTrack = null;

    if (mode === 'Loop') {
      if (!pick) {
        queueIndex = queueIndex < 0 ? 0 : (queueIndex + 1) % queue.length;
        pick = queue[queueIndex];
      } else {
        const idx = queue.findIndex(function (t) {
          return t.id === pick.id;
        });
        queueIndex = idx >= 0 ? idx : (queueIndex + 1) % queue.length;
        pick = queue[queueIndex];
      }
      advanceTo(pick);
      return;
    }

    // Random: walk the shuffle list; reshuffle after the last song
    if (!ensureShuffleReady()) return;

    if (shufflePos + 1 < shuffleOrder.length) {
      shufflePos += 1;
    } else {
      // Full pass done — new random order of the same selection
      const avoidId = currentTrack && currentTrack.id;
      if (nextShuffleOrder && nextShuffleOrder.length === queue.length) {
        shuffleOrder = nextShuffleOrder;
        nextShuffleOrder = null;
      } else {
        rebuildShuffleOrder(null, avoidId);
      }
      shufflePos = 0;
      if (queue.length > 1) MPUtils.toast('All played — reshuffling');
    }

    pick = trackAtShufflePos(shufflePos);
    if (!pick) return;
    queueIndex = shuffleOrder[shufflePos];
    advanceTo(pick);
  }

  function previous() {
    if (!queue.length) return;
    playbackIntent = true;
    pendingPlayRetry = true;
    upcomingTrack = null;
    clearPreloader();

    if (mode === 'Loop') {
      queueIndex = (queueIndex - 1 + queue.length) % queue.length;
      loadTrack(queue[queueIndex], true);
      return;
    }

    // Random: step backward on the same shuffle list (wrap to end)
    if (!ensureShuffleReady()) return;
    if (shuffleOrder.length <= 1) {
      loadTrack(queue[shuffleOrder[0] != null ? shuffleOrder[0] : 0], true);
      return;
    }
    shufflePos = (shufflePos - 1 + shuffleOrder.length) % shuffleOrder.length;
    // Stepping back invalidates a prepared next-cycle order
    nextShuffleOrder = null;
    queueIndex = shuffleOrder[shufflePos];
    loadTrack(queue[queueIndex], true);
  }

  function seek(ratioOrTime, isRatio) {
    if (!audio || !Number.isFinite(audio.duration)) return;
    if (isRatio) {
      audio.currentTime = Math.max(0, Math.min(1, ratioOrTime)) * audio.duration;
    } else {
      audio.currentTime = Math.max(0, Math.min(audio.duration, ratioOrTime));
    }
    if (resumePoint) resumePoint.pos = audio.currentTime;
    emit('timeupdate', getProgress());
  }

  /** @param {boolean} [passing] do not remember it (the sleep timer turning down) */
  function setVolume(v, passing) {
    if (!audio) return;
    userVolume = Math.max(0, Math.min(1, v));
    setGain(gain);
    audio.muted = false;
    if (!passing) MPUtils.storageSet('mp-volume', userVolume);
    const slider = document.getElementById('volume-slider');
    if (slider) {
      if (Number(slider.value) !== userVolume) slider.value = userVolume;
      MPUtils.paintSlider(slider);
    }
  }

  function getVolume() {
    return userVolume;
  }

  function getProgress() {
    return {
      current: audio ? audio.currentTime : 0,
      duration: audio && Number.isFinite(audio.duration) ? audio.duration : 0,
      paused: audio ? audio.paused : true,
      track: currentTrack,
    };
  }

  function updateNowPlayingUI(track) {
    const nameEl = document.getElementById('musicplaying');
    const artistEl = document.getElementById('artistplaying');
    const genreEl = document.getElementById('genreplaying');
    if (nameEl) {
      nameEl.textContent = track.name;
      nameEl.dataset.id = String(track.id);
    }
    if (artistEl) artistEl.textContent = track.artist;
    if (genreEl) genreEl.textContent = track.genre || '';

    document.querySelectorAll('.track-table tr[data-id]').forEach((tr) => {
      tr.classList.toggle('playing', tr.dataset.id === String(track.id));
    });
  }

  function getCurrentTrack() {
    return currentTrack;
  }

  function getAudio() {
    return audio;
  }

  function getMode() {
    return mode;
  }

  function getQueue() {
    return queue.slice();
  }

  /**
   * How many tracks remain in the *current* play-through, including the song
   * now playing. Used by sleep timer “end of selection”:
   *  - Loop: from queueIndex to the end of the catalog order
   *  - Random: from shufflePos to the end of this shuffle pass (not the next reshuffle)
   * @returns {number}
   */
  function getRemainingInSession() {
    if (!queue.length) return 0;
    if (mode === 'Random') {
      if (!ensureShuffleReady()) return queue.length;
      var pos = shufflePos;
      if (pos < 0) pos = 0;
      if (pos >= shuffleOrder.length) return 1;
      return shuffleOrder.length - pos;
    }
    // Loop (sequential order)
    var idx = queueIndex;
    if (idx < 0 && currentTrack) {
      idx = queue.findIndex(function (t) {
        return t.id === currentTrack.id;
      });
    }
    if (idx < 0) return queue.length;
    return Math.max(0, queue.length - idx);
  }

  /** Also while a song waits for the network: the button then offers Pause */
  function isPlaying() {
    if (offlineSince) return true;
    return audio && !audio.paused && !audio.ended && !stopping;
  }

  function persist() {
    if (!currentTrack) return;
    // Normalize rules so involves mode always round-trips (never rely on artist string alone)
    var rules = (sessionScope.artistRules || [])
      .map(function (r) {
        if (!r || !r.value) return null;
        var value = String(r.value).trim();
        if (value.charAt(value.length - 1) === '+') value = value.slice(0, -1).trim();
        if (!value || value === 'All') return null;
        return {
          value: value,
          mode: r.mode === 'involves' ? 'involves' : 'exact',
        };
      })
      .filter(Boolean);
    var artist = sessionScope.artist || 'All';
    var artistMode = sessionScope.artistMode || 'exact';
    if (rules.length === 1) {
      artist = rules[0].value;
      artistMode = rules[0].mode;
    } else if (!rules.length) {
      artist = 'All';
      artistMode = 'exact';
    } else {
      artistMode = 'multi';
    }
    savedAt = Date.now();
    MPUtils.storageSet(STORAGE_KEY, {
      id: currentTrack.id,
      mode,
      position: resumePoint ? resumePoint.pos : audio ? audio.currentTime : 0,
      // Persist *session* scope (what is playing), not pending dropdown filters
      genre: sessionScope.genre || 'All',
      artist: artist,
      artistMode: artistMode,
      artistRules: rules,
    });
  }

  function restore(allMusics) {
    const state = MPUtils.storageGet(STORAGE_KEY, null);
    const vol = MPUtils.storageGet('mp-volume', 0.9);
    if (audio && typeof vol === 'number') setVolume(vol);

    if (!state || !state.id) return null;
    if (state.mode) mode = state.mode === 'Loop' ? 'Loop' : 'Random';
    if (state.genre || state.artist || (state.artistRules && state.artistRules.length)) {
      var rules = Array.isArray(state.artistRules)
        ? state.artistRules
            .map(function (r) {
              if (!r || !r.value) return null;
              var value = String(r.value).trim();
              if (value.charAt(value.length - 1) === '+') value = value.slice(0, -1).trim();
              if (!value || value === 'All') return null;
              return {
                value: value,
                mode: r.mode === 'involves' ? 'involves' : 'exact',
              };
            })
            .filter(Boolean)
        : [];
      // Legacy: single artist + involves mode without rules array
      if (
        !rules.length &&
        state.artist &&
        state.artist !== 'All' &&
        state.artistMode === 'involves'
      ) {
        var solo = String(state.artist).trim();
        if (solo.charAt(solo.length - 1) === '+') solo = solo.slice(0, -1).trim();
        if (solo) rules = [{ value: solo, mode: 'involves' }];
      }
      sessionScope = {
        genre: state.genre || 'All',
        artist: state.artist || 'All',
        artistMode: state.artistMode || 'exact',
        artistRules: rules,
      };
      if (rules.length === 1) {
        sessionScope.artist = rules[0].value;
        sessionScope.artistMode = rules[0].mode;
      } else if (!rules.length) {
        sessionScope.artist = 'All';
        sessionScope.artistMode = 'exact';
      }
    }
    updateModeUI();
    return state;
  }

  window.MPPlayer = {
    init,
    startAt,
    on,
    setQueue,
    setMode,
    toggleMode,
    playById,
    play,
    pause,
    stop,
    togglePlay,
    replay,
    next,
    previous,
    seek,
    setVolume,
    getVolume,
    getProgress,
    getCurrentTrack,
    getAudio,
    getMode,
    getQueue,
    getRemainingInSession,
    isPlaying,
    updateModeUI,
    restore,
    persist,
  };
})();
