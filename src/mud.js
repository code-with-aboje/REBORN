// src/mud.js
// Painted mud for build mode. Every touch adds a soft patch exactly where the brush hit the ground,
// the same way grass blades are placed, so the mud always sits on the surface you touched.
import { Matrix, Quaternion, Vector2, Vector3, Mesh, VertexData, Effect, ShaderMaterial, Texture, DynamicTexture } from "@babylonjs/core";
import { BRUSH_RADIUS } from "./grass.js";

// ---- numbers you can change ----
const CHUNK = 8;              // grid cell size for storing patches (metres)
const PATCH_SPACING = 0.12;   // a new patch is added only this far from the last one (metres)
const LIFT = 0.02;            // raises each patch slightly above the ground so it doesn't flicker
const SAVE_KEY = "reborn_mud";   // only read once now: an old save on this device is moved to the server
// DRAWING DISTANCE: patches fade out between FADE_START and DRAW_DISTANCE (metres from the camera) and are not drawn beyond it.
// Whole chunks past the distance are switched off.
const FADE_START = 30;
const DRAW_DISTANCE = 50;
const CULL_EVERY = 0.1;       // seconds between distance checks
// --------------------------------

// the look of the mud: the "cheap cracked ground" texture (one small tile, repeated across the world).
// Each patch samples it by WORLD position, so neighbouring patches line up into one continuous cracked surface.
const CRACK_TILE = 200 / 14;    // metres covered by one tile of the crack texture

Effect.ShadersStore.mudPatchVertexShader = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
uniform mat4 viewProjection;
uniform vec3 fadeCenter;
uniform vec2 fadeRange;       // x = fade start, y = draw distance
varying vec2 vUV;
varying vec2 vWorld;
varying float vFade;
void main(void) {
  mat4 wm = mat4(world0, world1, world2, world3);
  vec4 wp = wm * vec4(position, 1.0);
  vUV = uv;
  vWorld = wp.xz;
  vFade = 1.0 - smoothstep(fadeRange.x, fadeRange.y, distance(wm[3].xz, fadeCenter.xz));
  gl_Position = viewProjection * wp;
}`;

Effect.ShadersStore.mudPatchFragmentShader = `
precision highp float;
varying vec2 vUV;
varying vec2 vWorld;
varying float vFade;
uniform sampler2D groundTex;
void main(void) {
  vec2 p = vUV * 2.0 - 1.0;
  float d = length(p);
  float edge = smoothstep(1.0, 0.55, d) * vFade;   // soft round edge, and see-through with distance
  if (edge < 0.01) discard;
  vec3 col = texture2D(groundTex, vWorld / ${CRACK_TILE.toFixed(4)}).rgb;
  gl_FragColor = vec4(col, edge * 0.95);
}`;

// seeded random numbers: every screen builds the exact same cracks
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let x = Math.imul(a ^ a >>> 15, 1 | a);
    x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x;
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
}

// builds the small cracked-ground texture once (the same method as the Cracked Ground demo)
function makeCrackTexture(scene) {
  const S = 256, N = 8;
  const rnd = mulberry32(20260617);
  const tex = new DynamicTexture("mudCrack", S, scene, true);
  const ctx = tex.getContext();
  const img = ctx.createImageData(S, S);
  const pts = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++)
    pts.push([(i + 0.15 + rnd() * 0.7) * S / N, (j + 0.15 + rnd() * 0.7) * S / N, rnd()]);
  const wrap = d => (d > S / 2 ? S - d : d);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      let d1 = 1e9, d2 = 1e9, c = 0;
      for (const p of pts) {
        const dx = wrap(Math.abs(x - p[0])), dy = wrap(Math.abs(y - p[1]));
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < d1) { d2 = d1; d1 = d; c = p[2]; } else if (d < d2) d2 = d;
      }
      const i = (y * S + x) * 4, e = d2 - d1;
      if (e < 4) { img.data[i] = 70; img.data[i + 1] = 40; img.data[i + 2] = 20; }
      else {
        const k = Math.min(1, (e - 4) / 6), sh = 0.85 + 0.15 * k;
        img.data[i] = (185 + c * 35) * sh;
        img.data[i + 1] = (120 + c * 25) * sh;
        img.data[i + 2] = (75 + c * 15) * sh;
      }
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  tex.update();
  tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE;
  tex.anisotropicFilteringLevel = 8;
  return tex;
}

let scene = null;
let mat = null;
let visible = true;
let lastX = null, lastZ = null;
const chunks = new Map();     // "cx,cz" -> { key, mesh, dabs, buf, cap, reallocated, ready }
const dirty = new Set();

const r3 = v => Math.round(v * 1000) / 1000;   // every number is rounded before it is used, so all players end up with identical patches

// ---------------------------------------------------------------
//  SHARED MUD: the server keeps every patch, so all players see the same field.
//  Painting and erasing show on your screen at once, and go to the server in small batches.
//  What other players do arrives as "paint" messages and is applied a little each frame.
// ---------------------------------------------------------------
const NET_EVERY = 0.1;          // seconds between sends while painting
const MAX_OPS_PER_MSG = 200;    // operations in one message
const MSGS_PER_TICK = 2;        // at most this many messages per send, so a big upload can't flood the server
const LOAD_BUDGET_MS = 6;       // milliseconds per frame spent applying what the server sent
let send = null;
const outOps = [];              // [1, None] = patch added, [0, x, z] = erased around this spot. Sent in order.
const inQueue = [];             // what arrived from the server. A big field is applied over many frames, not all at once
let inHead = 0;
let outTimer = 0;
let loadCount = 0;
let lastEx = null, lastEz = null;
const RESET = "reset";

function flushOut(maxMsgs) {
  for (let m = 0; m < maxMsgs && outOps.length; m++) {
    const ops = outOps.splice(0, MAX_OPS_PER_MSG);
    if (send) send({ type: "paint", kind: "mud", ops });
  }
}

function applyOp(op) {
  if (op === RESET) { resetLocal(); return; }
  if (!Array.isArray(op)) return;
  if (op[0] === 1) addDab({ x: op[1], y: op[2], z: op[3], a: op[4], s: op[5] });
  else if (op[0] === 0) eraseCore(op[1], op[2]);
}

function netTick(dt) {
  outTimer -= dt;
  if (outOps.length && (outTimer <= 0 || outOps.length >= MAX_OPS_PER_MSG)) {
    flushOut(MSGS_PER_TICK);
    outTimer = NET_EVERY;
  }
  if (inHead >= inQueue.length) return;
  const t0 = performance.now();
  while (inHead < inQueue.length && performance.now() - t0 < LOAD_BUDGET_MS) {
    for (let k = 0; k < 64 && inHead < inQueue.length; k++) applyOp(inQueue[inHead++]);
  }
  if (inHead >= inQueue.length) { inQueue.length = 0; inHead = 0; }
}

// the whole field from the server, sent in batches when you join: { kind, items, first, last }
export function netLoadAll(msg) {
  if (msg.first) { inQueue.push(RESET); loadCount = 0; }
  for (const it of msg.items) inQueue.push([1, it[0], it[1], it[2], it[3], it[4]]);
  loadCount += msg.items.length;
  if (msg.last && loadCount === 0) migrateLocal();   // the server has none yet: send up what this device saved before
}

// what another player just painted or erased
export function netOps(ops) {
  if (Array.isArray(ops)) for (const op of ops) inQueue.push(op);
}

// an old save kept on this device (from before the field was shared) goes up to the server once
function migrateLocal() {
  let packed = [];
  try { packed = JSON.parse(localStorage.getItem(SAVE_KEY)) || []; } catch (e) {}
  if (!packed.length || !send) return;
  for (const it of packed) {
    if (!Array.isArray(it) || it.length < 5) continue;
    const op = [1, r3(it[0]), r3(it[1]), r3(it[2]), r3(it[3]), r3(it[4])];
    inQueue.push(op);   // shown over the next frames
    outQueueUp(op);     // and sent to the server
  }
  try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
}
function outQueueUp(op) { outOps.push(op); }

const keyOf = (x, z) => Math.floor(x / CHUNK) + "," + Math.floor(z / CHUNK);

export function initMud(sceneArg, sendFn) {
  if (scene) return;
  scene = sceneArg;
  send = sendFn || null;

  mat = new ShaderMaterial("mudMat", scene, "mudPatch", {
    attributes: ["position", "uv", "world0", "world1", "world2", "world3"],
    uniforms: ["viewProjection", "fadeCenter", "fadeRange"],
    samplers: ["groundTex"],
    defines: ["#define INSTANCES"],
    needAlphaBlending: true
  });
  mat.setTexture("groundTex", makeCrackTexture(scene));
  mat.backFaceCulling = false;
  mat.setVector2("fadeRange", new Vector2(FADE_START, DRAW_DISTANCE));
  mat.setVector3("fadeCenter", Vector3.Zero());

  // changed chunks are uploaded once per frame, not once per patch
  scene.onBeforeRenderObservable.add(() => {
    netTick(scene.getEngine().getDeltaTime() / 1000);
    updateCull();
    if (dirty.size === 0) return;
    for (const c of dirty) flush(c);
    dirty.clear();
  });
}

// distance culling: gives the shader the camera position, and switches off chunks that are past DRAW_DISTANCE
let cullTimer = 0;
function updateCull() {
  const cam = scene.activeCamera;
  if (!cam) return;
  const p = cam.globalPosition || cam.position;
  mat.setVector3("fadeCenter", p);                    // every frame, so the fade follows the camera smoothly
  cullTimer -= scene.getEngine().getDeltaTime() / 1000;
  if (cullTimer > 0 && dirty.size === 0) return;
  cullTimer = CULL_EVERY;
  const half = CHUNK / 2;
  for (const c of chunks.values()) {
    const dx = Math.max(Math.abs((c.cx + 0.5) * CHUNK - p.x) - half, 0);
    const dz = Math.max(Math.abs((c.cz + 0.5) * CHUNK - p.z) - half, 0);
    const near = dx * dx + dz * dz < DRAW_DISTANCE * DRAW_DISTANCE;
    if (near !== c.near) { c.near = near; applyEnabled(c); }
  }
}

// a chunk is drawn when mud is allowed here, its buffer is uploaded and it is within range
function applyEnabled(c) {
  c.mesh.setEnabled(visible && c.ready && c.near);
}

function makeChunk(key) {
  const vd = new VertexData();
  vd.positions = [-1, 0, -1,  1, 0, -1,  1, 0, 1,  -1, 0, 1];
  vd.uvs = [0, 0,  1, 0,  1, 1,  0, 1];
  vd.indices = [0, 2, 1,  0, 3, 2];

  const mesh = new Mesh("mud_" + key, scene);
  vd.applyToMesh(mesh);
  mesh.material = mat;
  mesh.isPickable = false;
  mesh.setEnabled(false);

  const [cx, cz] = key.split(",").map(Number);
  const c = { key, mesh, dabs: [], buf: null, cap: 0, reallocated: false, ready: false, cx, cz, near: true };
  chunks.set(key, c);
  return c;
}

function grow(c) {
  const cap = Math.max(128, c.cap * 2);
  const nb = new Float32Array(cap * 16);
  if (c.buf) nb.set(c.buf);
  c.buf = nb;
  c.cap = cap;
  c.reallocated = true;
}

function writeDab(c, i) {
  const d = c.dabs[i];
  const r = BRUSH_RADIUS * d.s;
  const q = Quaternion.RotationAxis(Vector3.Up(), d.a);
  Matrix.Compose(new Vector3(r, 1, r), q, new Vector3(d.x, d.y + LIFT, d.z)).copyToArray(c.buf, i * 16);
}

function addDab(d) {
  const key = keyOf(d.x, d.z);
  const c = chunks.get(key) || makeChunk(key);
  c.dabs.push(d);
  if (c.dabs.length > c.cap) grow(c);
  writeDab(c, c.dabs.length - 1);
  dirty.add(c);
}

function flush(c) {
  if (c.dabs.length === 0) {
    c.mesh.setEnabled(false);
    c.ready = false;
    return;
  }
  if (c.reallocated) {
    c.mesh.thinInstanceSetBuffer("matrix", c.buf, 16, false);
    c.reallocated = false;
  } else {
    c.mesh.thinInstanceBufferUpdated("matrix");
  }
  c.mesh.thinInstanceCount = c.dabs.length;
  c.mesh.thinInstanceRefreshBoundingInfo(false);
  c.ready = true;
  applyEnabled(c);
}

// adds one soft patch where the brush touched the ground
export function paintMud(x, y, z) {
  if (!scene) return false;
  if (lastX !== null && Math.hypot(x - lastX, z - lastZ) < PATCH_SPACING) return true;
  lastX = x;
  lastZ = z;
  lastEx = lastEz = null;
  const d = { x: r3(x), y: r3(y - 0.01), z: r3(z), a: r3(Math.random() * Math.PI * 2), s: r3(0.85 + Math.random() * 0.3) };
  addDab(d);
  outOps.push([1, d.x, d.y, d.z, d.a, d.s]);
  return true;
}

// removes every patch whose centre is inside the brush circle (on this screen and, through the server, on everyone's)
export function eraseMud(x, y, z) {
  if (!scene) return;
  const ex = r3(x), ez = r3(z);
  if (ex === lastEx && ez === lastEz) return;   // same spot as a moment ago
  lastEx = ex; lastEz = ez;
  eraseCore(ex, ez);
  outOps.push([0, ex, ez]);
}

// the erase itself. The server runs exactly the same rule, so every screen ends up the same
function eraseCore(x, z) {
  const r2 = BRUSH_RADIUS * BRUSH_RADIUS;
  const minCx = Math.floor((x - BRUSH_RADIUS) / CHUNK), maxCx = Math.floor((x + BRUSH_RADIUS) / CHUNK);
  const minCz = Math.floor((z - BRUSH_RADIUS) / CHUNK), maxCz = Math.floor((z + BRUSH_RADIUS) / CHUNK);

  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const c = chunks.get(cx + "," + cz);
      if (!c) continue;
      const before = c.dabs.length;
      c.dabs = c.dabs.filter(d => {
        const dx = d.x - x, dz = d.z - z;
        return dx * dx + dz * dz >= r2;
      });
      if (c.dabs.length === before) continue;
      if (c.dabs.length > 0) {
        for (let i = 0; i < c.dabs.length; i++) writeDab(c, i);
      }
      dirty.add(c);
    }
  }
}

// called when a brush stroke ends: sends whatever has not gone to the server yet
export function saveMud() {
  lastEx = lastEz = null;
  flushOut(5);
  outTimer = NET_EVERY;
}

// clears the mud on this screen only (the server keeps it)
function resetLocal() {
  for (const c of chunks.values()) c.mesh.dispose();
  chunks.clear();
  dirty.clear();
  lastX = null;
  lastZ = null;
}
export function clearMud() { resetLocal(); }

// zones where building is off also hide the mud
export function setMudVisible(on) {
  visible = on;
  for (const c of chunks.values()) applyEnabled(c);
}