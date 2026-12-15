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