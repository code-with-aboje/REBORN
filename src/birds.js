// src/birds.js
// Random bird flocks. Only in the day and evening (Nigeria time, same clock as sky.js).
// Birds shrink away with distance (fade in / fade out), and chirp after they pass you.
// Cheap: 3 shared meshes + instances, chirps are synthesized (no sound files).
import { MeshBuilder, StandardMaterial, Color3, Vector3, TransformNode, Matrix, Mesh } from "@babylonjs/core";
import { getNigeriaHour } from "./sky.js";

// ---- numbers you can change ----
const FROM_HOUR = 6;        // birds start (morning)
const TO_HOUR = 19.5;       // birds stop (end of evening)
const MAX_FLOCKS = 3;       // flocks in the sky at once
const POOL = 24;            // total birds made once (flocks borrow from this)
const FLOCK_MAX = 8;        // biggest flock (most flocks are small)
const SPAWN_MIN = 6;        // seconds between new flocks
const SPAWN_MAX = 20;
const SPEED_MIN = 12;
const SPEED_MAX = 20;
const FADE_START = 160;     // birds start shrinking away from here
const FADE_END = 240;       // gone from here
const SOUND_RANGE = 140;    // chirps can be heard inside this distance
const VOLUME = 0.5;         // chirp loudness
const BIRD_SIZE = 1.6;      // bigger = easier to see
// --------------------------------

const rand = (a, b) => a + Math.random() * (b - a);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------- sound (made with WebAudio, no files) ----------
let ac = null;
function unlock() {
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) ac = new AC();
  }
  if (ac && ac.state === "suspended") ac.resume();
}
["pointerdown", "touchend", "keydown"].forEach((e) => window.addEventListener(e, unlock, { passive: true }));

// vol 0..1, pan -1..1, far 0..1 (1 = far away: duller sound)
function chirp(vol, pan, far) {
  if (!ac || ac.state !== "running" || vol < 0.01) return;
  const t = ac.currentTime;
  const osc = ac.createOscillator();
  osc.type = "sine";
  const g = ac.createGain();
  g.gain.value = 0;
  const lp = ac.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 2500 + (1 - far) * 6000;   // far birds sound softer
  osc.connect(g);
  g.connect(lp);
  let last = lp;
  if (ac.createStereoPanner) {
    const p = ac.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    lp.connect(p);
    last = p;
  }
  last.connect(ac.destination);

  const notes = 2 + Math.floor(Math.random() * 3);
  const base = rand(2400, 3800);
  for (let i = 0; i < notes; i++) {
    const s = t + i * 0.1;
    osc.frequency.setValueAtTime(base * rand(0.9, 1.05), s);
    osc.frequency.exponentialRampToValueAtTime(base * rand(1.25, 1.6), s + 0.06);
    g.gain.setValueAtTime(0.0001, s);
    g.gain.linearRampToValueAtTime(vol, s + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.075);
  }
  osc.start(t);
  osc.stop(t + notes * 0.1 + 0.05);
  osc.onended = () => { try { last.disconnect(); } catch (e) { /* ignore */ } };
}

// ---------- bird meshes ----------
let bodyM, wingM;
function makeMasters(scene) {
  const mat = new StandardMaterial("birdMat", scene);
  mat.disableLighting = true;
  mat.emissiveColor = new Color3(0.08, 0.08, 0.1);
  mat.backFaceCulling = false;
  mat.fogEnabled = false;

  const b = MeshBuilder.CreateSphere("birdB", { diameter: 1, segments: 4 }, scene);
  b.bakeTransformIntoVertices(Matrix.Scaling(0.35, 0.3, 1.0));
  const tail = MeshBuilder.CreateBox("birdT", { width: 0.25, height: 0.03, depth: 0.4 }, scene);
  tail.bakeTransformIntoVertices(Matrix.Translation(0, 0, -0.65));
  bodyM = Mesh.MergeMeshes([b, tail], true);
  bodyM.material = mat;

  wingM = MeshBuilder.CreateBox("birdW", { width: 1, height: 0.03, depth: 0.4 }, scene);
  wingM.bakeTransformIntoVertices(Matrix.Translation(0.5, 0, 0.05));   // pivot at the shoulder
  wingM.material = mat;

  for (const m of [bodyM, wingM]) { m.isVisible = false; m.isPickable = false; m.applyFog = false; }
}

function makeBird(scene) {
  const root = new TransformNode("bird", scene);
  const body = bodyM.createInstance("bb");
  const wl = wingM.createInstance("wl");
  const wr = wingM.createInstance("wr");
  body.parent = root; wl.parent = root; wr.parent = root;
  wl.position.set(-0.12, 0.05, 0.05);
  wr.position.set(0.12, 0.05, 0.05);
  wl.scaling.x = -1;
  for (const m of [body, wl, wr]) m.isPickable = false;
  root.setEnabled(false);
  return { root, wl, wr, on: false, ox: 0, oy: 0, oz: 0, phase: 0, freq: 6, glide: 0 };
}

// ---------- main ----------
export function initBirds(scene, camera) {
  makeMasters(scene);
  const free = [];
  for (let i = 0; i < POOL; i++) free.push(makeBird(scene));

  const flocks = [];
  let spawnIn = rand(3, 8);
  let active = true;
  let hourIn = 0;
  let fadeAll = 0;   // 0..1, birds melt away at night
  let enabled = true; // false in Planet Doom: no birds, no chirps

  function spawnFlock(cp) {
    const n = Math.min(free.length, 1 + Math.floor(Math.pow(Math.random(), 1.6) * FLOCK_MAX));
    if (n < 1) return;
    const R = FADE_END - 10;
    const ang = rand(0, Math.PI * 2);
    const sx = cp.x + Math.cos(ang) * R, sz = cp.z + Math.sin(ang) * R;
    // aim near the player (some pass close, some pass wide)
    let dx = cp.x + rand(-80, 80) - sx, dz = cp.z + rand(-80, 80) - sz;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;

    const f = {
      x: sx, y: Math.max(35, cp.y + 20) + rand(0, 45), z: sz,
      heading: Math.atan2(dx, dz), turn: rand(-0.05, 0.05),
      speed: rand(SPEED_MIN, SPEED_MAX), climb: rand(-0.6, 0.6), seed: rand(0, 6.28),
      t: 0, prevD: R, passed: false, nextChirp: 0, birds: []
    };
    const vForm = Math.random() < 0.5;   // V shape or loose bunch
    for (let i = 0; i < n; i++) {
      const b = free.pop();
      if (vForm) {
        const side = i % 2 ? 1 : -1, rank = Math.ceil(i / 2);
        b.ox = side * rank * 2.4; b.oy = rand(-0.3, 0.3); b.oz = -rank * 2.6;
      } else {
        b.ox = rand(-6, 6); b.oy = rand(-2.5, 2.5); b.oz = rand(-6, 6);
      }
      b.phase = rand(0, 6.28); b.freq = rand(5, 7.5); b.glide = rand(0, 6.28);
      f.birds.push(b);
    }
    flocks.push(f);
  }

  function removeFlock(i) {
    for (const b of flocks[i].birds) {
      b.root.setEnabled(false);
      b.on = false;
      free.push(b);
    }
    flocks.splice(i, 1);
  }

  scene.onBeforeRenderObservable.add(() => {
    if (!enabled) return;
    const cam = scene.activeCamera || camera;
    const cp = cam.position;
    const dt = Math.min(0.1, scene.getEngine().getDeltaTime() / 1000);

    // day / evening check (once a second)
    hourIn -= dt;
    if (hourIn <= 0) {
      hourIn = 1;
      const h = getNigeriaHour();
      active = h >= FROM_HOUR && h < TO_HOUR;
    }
    fadeAll += ((active ? 1 : 0) - fadeAll) * Math.min(1, dt * 0.8);
    if (!active && fadeAll < 0.02) {
      fadeAll = 0;
      while (flocks.length) removeFlock(flocks.length - 1);
      return;
    }

    // new flocks at random times
    if (active) {
      spawnIn -= dt;
      if (spawnIn <= 0) {
        spawnIn = rand(SPAWN_MIN, SPAWN_MAX);
        if (flocks.length < MAX_FLOCKS) spawnFlock(cp);
      }
    }

    for (let i = flocks.length - 1; i >= 0; i--) {
      const f = flocks[i];
      f.t += dt;

      // wander: slow random curving, gentle climb / dive
      f.turn = Math.max(-0.12, Math.min(0.12, f.turn + rand(-0.1, 0.1) * dt));
      f.heading += f.turn * dt;
      const sh = Math.sin(f.heading), ch = Math.cos(f.heading);
      f.x += sh * f.speed * dt;
      f.z += ch * f.speed * dt;
      f.y += Math.sin(f.t * 0.3 + f.seed) * f.climb * dt;

      const ddx = f.x - cp.x, ddy = f.y - cp.y, ddz = f.z - cp.z;
      const d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);

      // gone: far away and still moving away
      if (d > FADE_END && d > f.prevD && f.t > 2) { removeFlock(i); continue; }

      // fade in / out with distance
      const k = (1 - smooth(FADE_START, FADE_END, d)) * fadeAll;

      // chirp after they pass you, softer and duller as they go far
      if (!f.passed && d > f.prevD && d < SOUND_RANGE) f.passed = true;
      f.prevD = d;
      if (f.passed && d < SOUND_RANGE) {
        f.nextChirp -= dt;
        if (f.nextChirp <= 0) {
          const near = 1 - d / SOUND_RANGE;
          const size = 0.5 + 0.5 * Math.min(1, f.birds.length / 4);
          const fw = cam.getForwardRay(1).direction;
          const right = scene.useRightHandedSystem
            ? Vector3.Cross(fw, Vector3.Up()) : Vector3.Cross(Vector3.Up(), fw);
          const hl = Math.hypot(ddx, ddz) || 1;
          const pan = (right.x * ddx + right.z * ddz) / hl;
          chirp(VOLUME * near * near * size * fadeAll, pan, 1 - near);
          f.nextChirp = rand(0.15, 0.6) / (0.6 + 0.15 * f.birds.length);
        }
      }

      // place + flap every bird
      const bank = -f.turn * 3;
      for (const b of f.birds) {
        const on = k > 0.02;
        if (on !== b.on) { b.root.setEnabled(on); b.on = on; }
        if (!on) continue;
        // formation offsets turn with the flock; small wobble so it looks alive
        const ox = b.ox + Math.sin(f.t * 0.7 + b.phase) * 0.6;
        const oz = b.oz + Math.sin(f.t * 0.5 + b.phase * 2) * 0.6;
        b.root.position.set(f.x + ch * ox + sh * oz, f.y + b.oy, f.z - sh * ox + ch * oz);
        b.root.rotation.y = f.heading;
        b.root.rotation.z = bank;
        b.root.scaling.setAll(BIRD_SIZE * k);
        const g = 0.5 + 0.5 * Math.sin(f.t * 0.5 + b.glide);     // sometimes glide, sometimes flap
        const amp = 0.15 + 0.6 * smooth(0.3, 0.7, g);
        const a = Math.sin(f.t * b.freq + b.phase) * amp;
        b.wr.rotation.z = a;
        b.wl.rotation.z = -a;
      }
    }
  });

  // zones.js turns the birds off in Planet Doom and back on in the city
  return {
    setEnabled(on) {
      enabled = !!on;
      if (!enabled) { while (flocks.length) removeFlock(flocks.length - 1); }
      else spawnIn = rand(3, 8);
    }
  };
}