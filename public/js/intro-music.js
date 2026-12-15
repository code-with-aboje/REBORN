// public/js/intro-music.js
// Plays only while the fox loading icon AND the loading bar are showing.
// Loops. Fades out only when the character lands in the intro.
(function () {
  var SRC = '/sounds/intro/reborn_intro.mp3';
  var FADE_MS = 1200;
  var MAX_VOL = 1;

  // SOUND switch + MUSIC slider from the settings screen (hud.js sends "hud:setting" events)
  var soundOn = true;
  var musicLevel = 0.7;                        // slider default is 70
  function level() { return soundOn ? musicLevel : 0; }
  function clamp01(v) { return Math.min(1, Math.max(0, v)); }
  var goal = 0;                                // 1 = should be playing at full music level, 0 = fading out / stopped

  var audio = new Audio(SRC);
  audio.preload = 'auto';
  audio.loop = true;

  audio.addEventListener('error', function () {
    var e = audio.error;
    console.error('[intro] audio failed to load:', SRC, e && e.code, e && e.message);
  });

  var fadeTimer = null;
  var started = false;   // starts once per page load
  var landed = false;    // once she lands, the intro track never starts again this page load

  function fadeTo(frac, ms, onDone) {          // frac: 1 = up to the music level, 0 = silent
    clearInterval(fadeTimer);
    goal = frac;
    var start = audio.volume;
    var steps = Math.max(1, Math.round(ms / 50));
    var i = 0;
    fadeTimer = setInterval(function () {
      i++;
      var target = goal * MAX_VOL * level();   // re-read each step, so the slider works while it fades
      audio.volume = clamp01(start + (target - start) * (i / steps));
      if (i >= steps) {
        clearInterval(fadeTimer);
        fadeTimer = null;
        if (onDone) onDone();
      }
    }, 50);
  }

  function safePlay() {
    var p = audio.play();
    if (p && p.then) {
      p.then(function () { console.log('[intro] playing'); })
       .catch(function (err) { console.error('[intro] play() blocked or failed:', err.name, err.message); });
    }
  }

  // start from the beginning and fade in
  function begin() {
    if (started || landed) return;
    started = true;
    console.log('[intro] begin (icon and loading bar showing)');
    clearInterval(fadeTimer);
    audio.currentTime = 0;
    audio.volume = 0;
    safePlay();
    fadeTo(1, FADE_MS);
  }

  // the character touched the ground in the intro: fade out, then pause
  function toGame() {
    if (!started) return;
    console.log('[intro] fade out (landed)');
    fadeTo(0, FADE_MS, function () { audio.pause(); });
  }

  // profile / shop opened: continue from where it stopped, fade in
  function resumeFade() {
    console.log('[intro] resume');
    if (audio.paused) {
      audio.volume = 0;
      safePlay();
    }
    fadeTo(1, FADE_MS);
  }

  // profile / shop closed: fade out, then stop (keeps position)
  function stopFade() {
    console.log('[intro] stop');
    fadeTo(0, FADE_MS, function () { audio.pause(); });
  }

  document.addEventListener('hud:setting', function (e) {
    var d = e.detail || {};
    if (d.key === 'sound') soundOn = !!d.value;
    else if (d.key === 'music') musicLevel = (+d.value || 0) / 100;
    else return;
    if (!fadeTimer) audio.volume = clamp01(goal * MAX_VOL * level());   // not fading: apply at once
  });

  window.Intro = { begin: begin, toGame: toGame, resumeFade: resumeFade, stopFade: stopFade };

  // Start only when BOTH the fox icon (#loading.show) and the loading bar (#ffLoad, not hidden) are showing
  function barShowing() {
    var el = document.getElementById('ffLoad');
    return !!el && !el.hidden;
  }
  function iconShowing() {
    var el = document.getElementById('loading');
    return !!el && el.classList.contains('show');
  }
  // start as soon as the loading bar (#ffLoad) is showing
  function checkStart() {
    var el = document.getElementById('ffLoad');
    if (el && !el.hidden) begin();
  }

  var ffEl = document.getElementById('ffLoad');
  if (ffEl) new MutationObserver(checkStart).observe(ffEl, { attributes: true, attributeFilter: ['hidden'] });
  checkStart();

  function watch(id, filter) {
    var el = document.getElementById(id);
    if (!el) return;
    new MutationObserver(checkStart).observe(el, { attributes: true, attributeFilter: filter });
  }
  watch('ffLoad', ['hidden']);
  watch('loading', ['class']);
  checkStart();

  // game_1.js fires this when she touches the ground during the intro
  window.addEventListener('intro-land', function () {
    landed = true;
    toGame();
  });

  window.addEventListener('profile-open', resumeFade);
  window.addEventListener('profile-close', stopFade);
  window.addEventListener('shop-open', resumeFade);
  window.addEventListener('shop-close', stopFade);
})();