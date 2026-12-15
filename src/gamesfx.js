// src/gamesfx.js
// Sounds for kills, coins, portals and the tunnel. Files are in R2, folder sounds/sfx/.
import { ASSET_BASE } from "./config.js";
import { sfxMul, onAudioChange } from "./audiosettings.js";   // SOUND on/off + EFFECTS slider from the settings screen

const DIR = ASSET_BASE + "sounds/sfx/";
// key -> [file name without .mp3, volume 0 to 1]
const FILES = {
  kill:         ["kill sfx", 0.9],
  coin:         ["coin_pickup", 1.2],
  portal_start: ["portal_start", 0.9],
  portal_idle:  ["portal_idle", 0.6],
  tunnel:       ["tunnel_slide", 0.8]
};

let ac = null;
let master = null;    // everything goes through this, so the settings can mute / turn it down
const buffers = {};   // key -> decoded sound
const loops = {};     // key -> { src, gain } while it is repeating
const wanted = {};    // key -> how loud a loop should be (0..1). Remembered in case the file is still downloading

function getCtx() {
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      ac = new AC();
      master = ac.createGain();
      master.gain.value = sfxMul();
      master.connect(ac.destination);
    }
  }
  return ac;
}

// browsers keep audio asleep until the player touches something
["pointerdown", "keydown", "touchstart"].forEach(ev => window.addEventListener(ev, () => {
  if (ac && ac.state === "suspended" && !document.hidden) ac.resume().catch(() => {});
}, { passive: true }));
// minimized tab: the game stops updating, so stop the sound too
document.addEventListener("visibilitychange", () => {
  if (!ac) return;
  (document.hidden ? ac.suspend() : ac.resume()).catch(() => {});
});
// the game pauses while the shop is open: the portal must not keep humming behind it
window.addEventListener("shop-open", () => loopSfx("portal_idle", 0));

onAudioChange(() => { if (master) master.gain.value = sfxMul(); });

export async function loadGameSfx() {
  const c = getCtx();
  if (!c) return;
  await Promise.all(Object.entries(FILES).map(async ([key, [file]]) => {
    const url = DIR + encodeURIComponent(file) + ".mp3";
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      buffers[key] = await c.decodeAudioData(await res.arrayBuffer());
    } catch (err) {
      console.warn("sfx: could not load " + url + ":", err.message || err);
    }
  }));
}

function start(key, volume, repeat) {
  const src = ac.createBufferSource(), gain = ac.createGain();
  src.buffer = buffers[key];
  src.loop = repeat;
  gain.gain.value = volume;
  src.connect(gain);
  gain.connect(master);
  src.start();
  return { src, gain };
}

export function playSfx(key) {
  if (ac && buffers[key]) start(key, FILES[key][1], false);
}

// repeats a sound while level > 0 (0..1 of its volume). level 0 stops it. Safe to call every frame
export function loopSfx(key, level) {
  wanted[key] = level;
  if (!ac || !buffers[key]) return;
  const l = loops[key];
  if (level <= 0.01) {
    if (l) { l.src.stop(); delete loops[key]; }
    return;
  }
  if (!l) loops[key] = start(key, level * FILES[key][1], true);
  else l.gain.gain.value = level * FILES[key][1];
}