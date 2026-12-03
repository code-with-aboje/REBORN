// src/grass.js
// Painted grass for build mode. The field is split into square chunks. Each chunk is its own
// mesh with its own thin-instance buffer that grows as needed, so there is no blade limit.
// Only chunks that changed are re-uploaded to the GPU.
import { Matrix, Quaternion, Vector2, Vector3, Mesh, VertexData, Effect, ShaderMaterial } from "@babylonjs/core";

// ---- numbers you can change ----
const CHUNK = 8;                  // size of one grass chunk (metres)
const BLADE_W = 0.1;              // width at the root (metres). wider = blades join up more
const BLADE_H_MIN = 0.22;         // shortest blade (metres)
const BLADE_H_MAX = 0.36;         // tallest blade (metres)
const BLADES_PER_PAINT = 10;      // blades added each time the brush moves. more = denser
export const BRUSH_RADIUS = 0.55;  // paint and erase radius (metres)
const WIND = 1.0;                 // how much the blades sway (0 = still)
const SAVE_KEY = "reborn_grass";   // only read once now: an old save on this device is moved to the server
// DRAWING DISTANCE: blades shrink away between FADE_START and DRAW_DISTANCE (metres from the camera) and are not drawn beyond it.
// Whole chunks past the distance are switched off, so far grass costs nothing.
const FADE_START = 30;
const DRAW_DISTANCE = 50;
const CULL_EVERY = 0.1;           // seconds between distance checks
const DEBUG = false;
// --------------------------------

Effect.ShadersStore.paintGrassVertexShader = `
precision highp float;
attribute vec3 position;
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
uniform mat4 viewProjection;
uniform float time;
uniform float wind;
uniform vec3 fadeCenter;
uniform vec2 fadeRange;           // x = fade start, y = draw distance
varying float vH;
varying float vR;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
void main(void) {
  mat4 wm = mat4(world0, world1, world2, world3);
  vec3 root = wm[3].xyz;
  float h1 = hash(root.xz);
  float h3 = hash(root.xz + 41.7);
  float height = length(wm[1].xyz);
  float hh = position.y;
  // far blades shrink to nothing (no see-through blending needed, so it stays cheap)
  float fade = 1.0 - smoothstep(fadeRange.x, fadeRange.y, distance(root.xz, fadeCenter.xz));
  float gust = sin(root.x * 0.35 + time * 1.3) + 0.5 * sin(root.z * 0.5 + time * 0.9);
  float flutter = sin(time * 4.0 + h1 * 6.28) * 0.15;
  float bend = (gust * 0.5 + flutter) * wind * hh * hh * height * 0.6;
  vec4 wp = wm * vec4(position.x * fade, position.y * fade, position.z, 1.0);
  wp.x += bend * fade;
  wp.z += bend * 0.4 * fade;
  gl_Position = viewProjection * wp;
  vH = hh;
  vR = h3;
}`;

Effect.ShadersStore.paintGrassFragmentShader = `
precision highp float;
varying float vH;
varying float vR;
void main(void) {
  vec3 tip = vec3(0.62, 0.80, 0.24);
  vec3 root = vec3(0.06, 0.20, 0.04);
  vec3 c = mix(root, tip, pow(vH, 0.7));
  c = mix(c, c * vec3(1.3, 1.12, 0.65), vR * 0.35);
  gl_FragColor = vec4(c, 1.0);
}`;

let scene = null;
let mat = null;
let visible = true;
const chunks = new Map();    // "cx,cz" -> { key, mesh, blades, buf, cap, reallocated, ready }
const dirty = new Set();     // chunks that need uploading this frame

const r2 = v => Math.round(v * 100) / 100;   // every number is rounded before it is used, so all players end up with identical blades

// ---------------------------------------------------------------
//  SHARED GRASS: the server keeps every blade, so all players see the same field.
//  Painting and erasing show on your screen at once, and go to the server in small batches.
//  What other players do arrives as "paint" messages and is applied a little each frame.
// ---------------------------------------------------------------
const NET_EVERY = 0.1;          // seconds between sends while painting
const MAX_OPS_PER_MSG = 200;    // operations in one message
const MSGS_PER_TICK = 2;        // at most this many messages per send, so a big upload can't flood the server
const LOAD_BUDGET_MS = 6;       // milliseconds per frame spent applying what the server sent
let send = null;
const outOps = [];              // [1, None] = blade added, [0, x, z] = erased around this spot. Sent in order.
const inQueue = [];             // what arrived from the server. A big field is applied over many frames, not all at once
let inHead = 0;
let outTimer = 0;
let loadCount = 0;
let lastEx = null, lastEz = null;
const RESET = "reset";

function flushOut(maxMsgs) {
  for (let m = 0; m < maxMsgs && outOps.length; m++) {
    const ops = outOps.splice(0, MAX_OPS_PER_MSG);
    if (send) send({ type: "paint", kind: "grass", ops });
  }
}

function applyOp(op) {
  if (op === RESET) { resetLocal(); return; }
  if (!Array.isArray(op)) return;
  if (op[0] === 1) addBlade({ x: op[1], y: op[2], z: op[3], h: op[4], a: op[5] });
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
    const op = [1, r2(it[0]), r2(it[1]), r2(it[2]), r2(it[3]), r2(it[4])];
    inQueue.push(op);   // shown over the next frames
    outQueueUp(op);     // and sent to the server
  }
  try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
}
function outQueueUp(op) { outOps.push(op); }


export function initGrass(sceneArg, sendFn) {
  if (scene) return;
  scene = sceneArg;
  send = sendFn || null;

  mat = new ShaderMaterial("grassMat", scene, "paintGrass", {
    attributes: ["position", "world0", "world1", "world2", "world3"],
    uniforms: ["viewProjection", "time", "wind", "fadeCenter", "fadeRange"],
    defines: ["#define INSTANCES"],
    needAlphaBlending: false
  });
  mat.backFaceCulling = false;
  mat.setFloat("wind", WIND);
  mat.setFloat("time", 0);
  mat.setVector2("fadeRange", new Vector2(FADE_START, DRAW_DISTANCE));
  mat.setVector3("fadeCenter", Vector3.Zero());

  // time drives the wind, and changed chunks are uploaded once per frame
  scene.onBeforeRenderObservable.add(() => {
    mat.setFloat("time", performance.now() / 1000);
    netTick(scene.getEngine().getDeltaTime() / 1000);
    updateCull();
    if (dirty.size === 0) return;
    for (const c of dirty) flush(c);
    dirty.clear();
  });

  if (DEBUG) console.log("grass: ready, " + grassCount() + " blades loaded");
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

// a chunk is drawn when grass is allowed here, its buffer is uploaded and it is within range
function applyEnabled(c) {
  c.mesh.setEnabled(visible && c.ready && c.near);
}

function keyOf(x, z) {
  return Math.floor(x / CHUNK) + "," + Math.floor(z / CHUNK);
}

// one blade: tapered strip, root at y = 0, tip at y = 1 (height is set per instance)
function makeChunk(key) {
  const w = BLADE_W / 2;
  const vd = new VertexData();
  vd.positions = [-w, 0, 0,  w, 0, 0,  -w * 0.6, 0.5, 0,  w * 0.6, 0.5, 0,  0, 1, 0];
  vd.indices = [0, 1, 2,  1, 3, 2,  2, 3, 4];

  const mesh = new Mesh("grass_" + key, scene);
  vd.applyToMesh(mesh);
  mesh.material = mat;
  mesh.isPickable = false;
  mesh.setEnabled(false);      // stays hidden until its buffer is uploaded

  const [cx, cz] = key.split(",").map(Number);
  const c = { key, mesh, blades: [], buf: null, cap: 0, reallocated: false, ready: false, cx, cz, near: true };
  chunks.set(key, c);
  return c;
}

// doubles the buffer when a chunk runs out of room
function grow(c) {
  const newCap = Math.max(256, c.cap * 2);
  const nb = new Float32Array(newCap * 16);
  if (c.buf) nb.set(c.buf);
  c.buf = nb;
  c.cap = newCap;
  c.reallocated = true;
}

function writeBlade(c, i) {
  const b = c.blades[i];
  const q = Quaternion.RotationAxis(Vector3.Up(), b.a);
  Matrix.Compose(new Vector3(1, b.h, 1), q, new Vector3(b.x, b.y, b.z)).copyToArray(c.buf, i * 16);
}

function addBlade(b) {
  const key = keyOf(b.x, b.z);
  let c = chunks.get(key);
  if (!c) c = makeChunk(key);
  c.blades.push(b);
  if (c.blades.length > c.cap) grow(c);
  writeBlade(c, c.blades.length - 1);
  dirty.add(c);
}

// uploads one chunk to the GPU
function flush(c) {
  if (c.reallocated) {
    c.mesh.thinInstanceSetBuffer("matrix", c.buf, 16, false);
    c.reallocated = false;
  } else {
    c.mesh.thinInstanceBufferUpdated("matrix");
  }
  c.mesh.thinInstanceCount = c.blades.length;
  c.mesh.thinInstanceRefreshBoundingInfo(false);
  c.ready = true;
  applyEnabled(c);
}

// adds blades inside the brush circle. the optional blocked(x, z) check skips any blade
// that would land in a no-grass spot, since blades spread out up to BRUSH_RADIUS from the touch
export function paintAt(x, y, z, blocked) {
  if (!scene) return false;
  lastEx = lastEz = null;
  for (let i = 0; i < BLADES_PER_PAINT; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * BRUSH_RADIUS;
    const bx = x + Math.cos(a) * r;
    const bz = z + Math.sin(a) * r;
    if (blocked && blocked(bx, bz)) continue;
    const b = {
      x: r2(bx),
      y: r2(y - 0.02),
      z: r2(bz),
      h: r2(BLADE_H_MIN + Math.random() * (BLADE_H_MAX - BLADE_H_MIN)),
      a: r2(Math.random() * Math.PI * 2)
    };
    addBlade(b);
    outOps.push([1, b.x, b.y, b.z, b.h, b.a]);
  }
  return true;
}

// removes every blade inside the brush circle (on this screen and, through the server, on everyone's)
export function eraseAt(x, y, z) {
  const ex = r2(x), ez = r2(z);
  if (ex === lastEx && ez === lastEz) return;   // same spot as a moment ago
  lastEx = ex; lastEz = ez;
  eraseCore(ex, ez);
  outOps.push([0, ex, ez]);
}

// the erase itself. The server runs exactly the same rule, so every screen ends up the same
function eraseCore(x, z) {
  const r2sq = BRUSH_RADIUS * BRUSH_RADIUS;
  const minCx = Math.floor((x - BRUSH_RADIUS) / CHUNK), maxCx = Math.floor((x + BRUSH_RADIUS) / CHUNK);
  const minCz = Math.floor((z - BRUSH_RADIUS) / CHUNK), maxCz = Math.floor((z + BRUSH_RADIUS) / CHUNK);

  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const key = cx + "," + cz;
      const c = chunks.get(key);
      if (!c) continue;

      const before = c.blades.length;
      c.blades = c.blades.filter(b => {
        const dx = b.x - x, dz = b.z - z;
        return dx * dx + dz * dz >= r2sq;
      });
      if (c.blades.length === before) continue;

      if (c.blades.length === 0) {
        c.mesh.dispose();
        chunks.delete(key);
        dirty.delete(c);
        continue;
      }
      for (let i = 0; i < c.blades.length; i++) writeBlade(c, i);
      dirty.add(c);
    }
  }
}

// clears the grass on this screen only (the server keeps it)
function resetLocal() {
  for (const c of chunks.values()) c.mesh.dispose();
  chunks.clear();
  dirty.clear();
}
export function clearGrass() { resetLocal(); }

export function grassCount() {
  let n = 0;
  for (const c of chunks.values()) n += c.blades.length;
  return n;
}

// zones where building is off also hide the grass
export function setGrassVisible(on) {
  visible = on;
  for (const c of chunks.values()) applyEnabled(c);
}

// called when a brush stroke ends: sends whatever has not gone to the server yet
export function saveGrass() {
  lastEx = lastEz = null;
  flushOut(5);
  outTimer = NET_EVERY;
}