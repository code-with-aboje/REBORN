// src/weapon.js  (sounds only)
var SOUNDS = {
  primary:   "/sounds/combat/smg.wav",
  secondary: "/sounds/combat/smg.wav"
};

import { sfxMul, onAudioChange } from "./audiosettings.js";   // SOUND on/off + EFFECTS slider from the settings screen

var ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
var master = ctx.createGain();   // gun / run / slide / reload all go through this, so the settings can mute them
master.gain.value = sfxMul();
master.connect(ctx.destination);
onAudioChange(function () { master.gain.value = sfxMul(); });

// Browsers keep audio switched off until the player touches the screen, and phones only allow it to start
// from inside the touch itself. The game starts sounds later (from its frame loop), so the FIRST shot had to wait
// for the audio to wake up = the lag. This wakes it up on the very first touch / click / key press instead,
// so by the time you shoot it is already running.
var UNLOCK_EVENTS = ["pointerdown", "touchstart", "touchend", "mousedown", "click", "keydown"];
function unlock() {
  try {
    ctx.resume().then(function () { if (ctx.state === "running") removeUnlock(); }).catch(function () {});
    var s = ctx.createBufferSource();            // a tiny silent sound, which also warms up the output
    s.buffer = ctx.createBuffer(1, 1, 22050);
    s.connect(ctx.destination);
    s.start(0);
  } catch (e) {}
}
function addUnlock() { UNLOCK_EVENTS.forEach(function (n) { window.addEventListener(n, unlock, { passive: true }); }); }
function removeUnlock() { UNLOCK_EVENTS.forEach(function (n) { window.removeEventListener(n, unlock); }); }
addUnlock();
ctx.onstatechange = function () { if (ctx.state !== "running") addUnlock(); };   // phone paused the audio (call, app switch): wake it on the next touch
var buffers = {};
var currentGun = "primary";
var shootSource = null;
var reloadSource = null;
var shootOn = false;

function load(name, url, tries) {
  tries = tries === undefined ? 3 : tries;
  fetch(url)
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
    .then(function (data) { return ctx.decodeAudioData(data); })
    .then(function (buf) { buffers[name] = buf; })
    .catch(function () {
      if (tries > 1) setTimeout(function () { load(name, url, tries - 1); }, 1500);
    });
}
load("primary", SOUNDS.primary);
load("secondary", SOUNDS.secondary);
load("reload", "/sounds/combat/reload.mp3");
load("empty", "/sounds/combat/empty.mp3");

function playOnce(name) {
  if (!buffers[name]) return null;
  var src = ctx.createBufferSource();
  src.buffer = buffers[name];
  src.connect(master);
  src.start();
  return src;
}

export function setGun(slot) {
  if (SOUNDS[slot]) currentGun = slot;
}

export function playReload() {
  ctx.resume();
  stopReload();
  reloadSource = playOnce("reload");
}

export function stopReload() {
  if (reloadSource) {
    try { reloadSource.stop(); } catch (e) {}
    reloadSource = null;
  }
}

export function playEmpty() {
  ctx.resume();
  playOnce("empty");
}

export function shootLoop(on) {
  if (on === shootOn) return;
  if (on) {
    if (!buffers[currentGun]) return;
    ctx.resume();
    shootSource = ctx.createBufferSource();
    shootSource.buffer = buffers[currentGun];
    shootSource.loop = true;
    shootSource.connect(master);
    shootSource.start();
  } else if (shootSource) {
    shootSource.stop();
    shootSource = null;
  }
  shootOn = on;
}

load("run", "/sounds/combat/run.mp3");   // your trimmed file

var RUN_LOOP_START = 0;   // seconds to skip at the start of each loop
var RUN_LOOP_END = 0;     // seconds to cut from the end of each loop

var runSource = null;
var runOn = false;

export function runLoop(on) {
  if (on === runOn) return;
  if (on) {
    if (!buffers["run"]) return;
    ctx.resume();
    runSource = ctx.createBufferSource();
    runSource.buffer = buffers["run"];
    runSource.loop = true;
    runSource.loopStart = RUN_LOOP_START;
    runSource.loopEnd = buffers["run"].duration - RUN_LOOP_END;
    runSource.connect(master);
    runSource.start(0, RUN_LOOP_START);
  } else if (runSource) {
    runSource.stop();
    runSource = null;
  }
  runOn = on;
}

// SLIDE
load("slide", "/sounds/combat/slide.wav");

var slideSource = null;

export function playSlide() {
  ctx.resume();
  stopSlide();
  slideSource = playOnce("slide");
}

export function stopSlide() {
  if (slideSource) {
    try { slideSource.stop(); } catch (e) {}
    slideSource = null;
  }
}

// ---------------------------------------------------------------
//  OTHER PLAYERS' SOUNDS (proximity): gun fire, running, slide, reload.
//  game.js calls tickRemote() every frame with the players around and where the listener is.
//  The listener is you, or the player you are watching while you spectate. Louder when close, quieter far away, and it
//  pans left / right by where the sound is. Nothing is heard beyond its range.
// ---------------------------------------------------------------
var R_RANGE = { shoot: 110, run: 28, slide: 35, reload: 30 };   // metres: how far each sound carries
var R_MAX = { shoot: 6, run: 4 };                                // at most this many guns / footsteps play at once (the nearest ones)
var R_VOL = { shoot: 1, run: 0.45, slide: 0.8, reload: 0.8 };
var voices = {};                                                 // player id -> { p: panner, g: gain, shoot, run, sliding, reload }

function setPanPos(node, x, y, z) {
  if (node.positionX) { node.positionX.value = x; node.positionY.value = y; node.positionZ.value = z; }
  else node.setPosition(x, y, z);
}

function setListener(l) {
  var L = ctx.listener;
  setPanPos(L, l.x, l.y, l.z);
  if (L.forwardX) {
    L.forwardX.value = l.fx; L.forwardY.value = l.fy; L.forwardZ.value = l.fz;
    L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
  } else L.setOrientation(l.fx, l.fy, l.fz, 0, 1, 0);
}

function voiceFor(id) {
  var v = voices[id];
  if (v) return v;
  var p = ctx.createPanner();
  p.panningModel = "equalpower";
  p.distanceModel = "inverse";
  p.refDistance = 5;          // full volume inside 5 m, then it fades with distance
  p.rolloffFactor = 1.3;
  p.maxDistance = 10000;
  var g = ctx.createGain();   // fades a sound out near the end of its range, so it never cuts off suddenly
  p.connect(g); g.connect(master);
  v = voices[id] = { p: p, g: g, shoot: null, run: null, sliding: false, reload: 0 };
  return v;
}

function startLoop(v, name, vol) {
  if (!buffers[name]) return null;
  var src = ctx.createBufferSource();
  src.buffer = buffers[name];
  src.loop = true;
  var gn = ctx.createGain();
  gn.gain.value = vol;
  src.connect(gn); gn.connect(v.p);
  src.start(0, Math.random() * buffers[name].duration);   // different players do not play in step with each other
  return { src: src, gn: gn };
}

function stopLoop(l) {
  if (!l) return;
  try {
    var t = ctx.currentTime;
    l.gn.gain.cancelScheduledValues(t);
    l.gn.gain.setTargetAtTime(0, t, 0.015);   // short fade, no click
    l.src.stop(t + 0.08);
  } catch (e) {}
  setTimeout(function () { try { l.gn.disconnect(); } catch (e) {} }, 250);
}

function playOneAt(v, name, vol) {
  if (!buffers[name]) return;
  var src = ctx.createBufferSource();
  src.buffer = buffers[name];
  var gn = ctx.createGain();
  gn.gain.value = vol;
  src.connect(gn); gn.connect(v.p);
  src.onended = function () { try { gn.disconnect(); } catch (e) {} };
  src.start();
}

function dropVoice(id) {
  var v = voices[id];
  if (!v) return;
  stopLoop(v.shoot); stopLoop(v.run);
  setTimeout(function () { try { v.p.disconnect(); v.g.disconnect(); } catch (e) {} }, 400);
  delete voices[id];
}

var fade = function (d, range) { return Math.max(0, Math.min(1, (range - d) / (range * 0.25))); };

// list: [{ id, x, y, z, shooting, moving, sprint, grounded, sliding, reload }]   l: { x, y, z, fx, fy, fz }
export function tickRemote(list, l) {
  if (ctx.state !== "running") return;     // audio is not unlocked yet (no tap / key so far)
  setListener(l);

  var seen = {}, i, s;
  for (i = 0; i < list.length; i++) {
    s = list[i];
    s.d = Math.sqrt((s.x - l.x) * (s.x - l.x) + (s.y - l.y) * (s.y - l.y) + (s.z - l.z) * (s.z - l.z));
    seen[s.id] = true;
  }

  // the nearest shooters / runners get a sound, the rest stay quiet (keeps it cheap and not a wall of noise)
  var shooters = {}, runners = {};
  list.filter(function (x) { return x.shooting && x.d < R_RANGE.shoot; })
      .sort(function (a, b) { return a.d - b.d; }).slice(0, R_MAX.shoot).forEach(function (x) { shooters[x.id] = true; });
  list.filter(function (x) { return x.moving && x.sprint && x.grounded && !x.sliding && !x.shooting && x.d < R_RANGE.run; })
      .sort(function (a, b) { return a.d - b.d; }).slice(0, R_MAX.run).forEach(function (x) { runners[x.id] = true; });

  for (i = 0; i < list.length; i++) {
    s = list[i];
    var wantShoot = !!shooters[s.id], wantRun = !!runners[s.id];
    var v = voices[s.id];
    if (!v) {
      if (!wantShoot && !wantRun && s.d >= 40) continue;   // far and quiet: nothing to do
      v = voiceFor(s.id);
    }
    setPanPos(v.p, s.x, s.y, s.z);
    v.g.gain.value = fade(s.d, R_RANGE.shoot);

    if (wantShoot && !v.shoot) v.shoot = startLoop(v, "primary", R_VOL.shoot);
    else if (!wantShoot && v.shoot) { stopLoop(v.shoot); v.shoot = null; }

    if (wantRun && !v.run) v.run = startLoop(v, "run", R_VOL.run);
    else if (!wantRun && v.run) { stopLoop(v.run); v.run = null; }
    if (v.run) v.run.gn.gain.value = R_VOL.run * fade(s.d, R_RANGE.run);

    if (s.sliding && !v.sliding && s.d < R_RANGE.slide) playOneAt(v, "slide", R_VOL.slide * fade(s.d, R_RANGE.slide));
    v.sliding = !!s.sliding;
    var rl = s.reload > 0 ? 1 : 0;
    if (rl && !v.reload && s.d < R_RANGE.reload) playOneAt(v, "reload", R_VOL.reload * fade(s.d, R_RANGE.reload));
    v.reload = rl;

    if (!v.shoot && !v.run && s.d >= 45) dropVoice(s.id);    // walked far away
  }
  for (var id in voices) if (!seen[id]) dropVoice(id);       // left the game, died, or too far to be sent to us
}

export function stopRemote() {
  for (var id in voices) dropVoice(id);
}