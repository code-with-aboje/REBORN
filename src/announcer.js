// src/announcer.js
// Battle voice lines (headshot, double kill, ...). They live in your R2 bucket and are downloaded
// WHILE THE GAME LOADS (loadWorld in game.js waits for loadAnnouncer), so they play instantly later.
// The server decides when one is earned and sends { type:"announce", sound:"headshot" } (see announceKill in server.js).
//
// SETUP (2 things):
//  1) Put your R2 public address in SFX_BASE (the folder that holds the files, ending with "/").
//  2) R2 bucket > Settings > CORS policy: allow your game's address (http://localhost:5173 and your real site)
//     with method GET. Without CORS the browser blocks the download.
// If a file is missing or blocked, the game still loads, that one sound is just silent (see the console).

// ---- numbers you can change ----
const SFX_BASE = "https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev/models/sfx/battle/";
const EXT = ".mp3";            // the file ending of your sounds (.mp3, .wav, .ogg)
const VOLUME = 0.9;            // 0 to 1
// key (what the server sends) -> file name in the bucket, without the ending
const FILES = {
  contact: "Contact with enemy",
  double_kill: "double_kill",
  firstblood: "firstblood",
  god_like: "god_like",
  headshot: "headshot",
  revenge: "revenge",
  triple_kill: "triple_kill",
  unstoppable: "unstoppable"
};
// when two lines collide, the higher number wins (a low one never cuts a high one off)
const PRIORITY = { contact: 0, headshot: 1, revenge: 2, double_kill: 3, firstblood: 4, triple_kill: 5, unstoppable: 6, god_like: 7 };
// --------------------------------

import { sfxMul, onAudioChange } from "./audiosettings.js";   // SOUND on/off + EFFECTS slider from the settings screen

let ac = null;
let master = null;             // everything goes through this, so the settings can mute / turn it down
const buffers = {};            // key -> decoded sound
let current = null;            // { src, pri } what is playing right now

function getCtx() {
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ac = new AC();
    master = ac.createGain();
    master.gain.value = sfxMul();
    master.connect(ac.destination);
  }
  return ac;
}

onAudioChange(() => { if (master) master.gain.value = sfxMul(); });

// browsers keep audio asleep until the player clicks / presses something
function unlock() { if (ac && ac.state === "suspended") ac.resume().catch(() => {}); }
["pointerdown", "keydown", "touchstart"].forEach(ev => window.addEventListener(ev, unlock, { passive: true }));

// downloads and decodes every sound at once. Never rejects: a bad file must not stop the game from loading.
export async function loadAnnouncer() {
  const c = getCtx();
  if (!c) return;
  await Promise.all(Object.entries(FILES).map(async ([key, file]) => {
    const url = SFX_BASE + encodeURIComponent(file) + EXT;     // encodes the spaces in "Contact with enemy"
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      buffers[key] = await c.decodeAudioData(await res.arrayBuffer());
    } catch (err) {
      console.warn("announcer: could not load " + key + " (" + url + "):", err.message || err);
    }
  }));
}

// keys = one name or a list of names. A list plays one after the other (e.g. ["headshot", "double_kill"])
export function announce(keys) {
  const c = ac;
  const list = (Array.isArray(keys) ? keys : [keys]).filter(k => buffers[k]);
  if (!list.length || !c) return;
  const pri = Math.max(...list.map(k => PRIORITY[k] || 0));
  if (current && pri < current.pri) return;          // something bigger is talking
  if (current) { current.dead = true; try { current.src.stop(); } catch (e) {} }
  unlock();
  const me = { src: null, pri, dead: false };
  current = me;
  const next = (i) => {
    if (me.dead || i >= list.length) { if (current === me) current = null; return; }
    const src = c.createBufferSource(), gain = c.createGain();
    src.buffer = buffers[list[i]]; gain.gain.value = VOLUME;
    src.connect(gain); gain.connect(master);
    me.src = src;
    src.onended = () => next(i + 1);
    src.start();
  };
  next(0);
}