// src/grass.js
// Painted grass for build mode. The field is split into square chunks. Each chunk is its own
// mesh with its own thin-instance buffer that grows as needed, so there is no blade limit.
// Only chunks that changed are re-uploaded to the GPU.
import { Matrix, Quaternion, Vector3, Mesh, VertexData, Effect, ShaderMaterial } from "@babylonjs/core";

// ---- numbers you can change ----
const CHUNK = 8;                  // size of one grass chunk (metres)
const BLADE_W = 0.1;              // width at the root (metres). wider = blades join up more
const BLADE_H_MIN = 0.22;         // shortest blade (metres)
const BLADE_H_MAX = 0.36;         // tallest blade (metres)
const BLADES_PER_PAINT = 10;      // blades added each time the brush moves. more = denser
export const BRUSH_RADIUS = 0.55;  // paint and erase radius (metres)
const WIND = 1.0;                 // how much the blades sway (0 = still)
const SAVE_KEY = "reborn_grass";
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
  float gust = sin(root.x * 0.35 + time * 1.3) + 0.5 * sin(root.z * 0.5 + time * 0.9);
  float flutter = sin(time * 4.0 + h1 * 6.28) * 0.15;
  float bend = (gust * 0.5 + flutter) * wind * hh * hh * height * 0.6;
  vec4 wp = wm * vec4(position, 1.0);
  wp.x += bend;
  wp.z += bend * 0.4;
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

const r2 = v => Math.round(v * 100) / 100;

export function initGrass(sceneArg) {
  if (scene) return;
  scene = sceneArg;

  mat = new ShaderMaterial("grassMat", scene, "paintGrass", {
    attributes: ["position", "world0", "world1", "world2", "world3"],
    uniforms: ["viewProjection", "time", "wind"],
    defines: ["#define INSTANCES"],
    needAlphaBlending: false
  });
  mat.backFaceCulling = false;
  mat.setFloat("wind", WIND);
  mat.setFloat("time", 0);

  load();

  // time drives the wind, and changed chunks are uploaded once per frame
  scene.onBeforeRenderObservable.add(() => {
    mat.setFloat("time", performance.now() / 1000);
    if (dirty.size === 0) return;
    for (const c of dirty) flush(c);
    dirty.clear();
  });

  if (DEBUG) console.log("grass: ready, " + grassCount() + " blades loaded");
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

  const c = { key, mesh, blades: [], buf: null, cap: 0, reallocated: false, ready: false };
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
  c.mesh.setEnabled(visible);
}

// adds blades inside the brush circle. the optional blocked(x, z) check skips any blade
// that would land in a no-grass spot, since blades spread out up to BRUSH_RADIUS from the touch
export function paintAt(x, y, z, blocked) {
  if (!scene) return false;
  for (let i = 0; i < BLADES_PER_PAINT; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * BRUSH_RADIUS;
    const bx = x + Math.cos(a) * r;
    const bz = z + Math.sin(a) * r;
    if (blocked && blocked(bx, bz)) continue;
    addBlade({
      x: bx,
      y: y - 0.02,
      z: bz,
      h: BLADE_H_MIN + Math.random() * (BLADE_H_MAX - BLADE_H_MIN),
      a: Math.random() * Math.PI * 2
    });
  }
  return true;
}

// removes every blade inside the brush circle
export function eraseAt(x, y, z) {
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

export function clearGrass() {
  for (const c of chunks.values()) c.mesh.dispose();
  chunks.clear();
  dirty.clear();
  saveGrass();
}

export function grassCount() {
  let n = 0;
  for (const c of chunks.values()) n += c.blades.length;
  return n;
}

// zones where building is off also hide the grass
export function setGrassVisible(on) {
  visible = on;
  for (const c of chunks.values()) c.mesh.setEnabled(on && c.ready);
}

export function saveGrass() {
  const out = [];
  for (const c of chunks.values()) {
    for (const b of c.blades) out.push([r2(b.x), r2(b.y), r2(b.z), r2(b.h), r2(b.a)]);
  }
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(out));
  } catch (e) {
    console.warn("grass: too big to save", e);
    if (window.HUD) HUD.toast("GRASS TOO BIG TO SAVE");
  }
}

function load() {
  let packed = [];
  try { packed = JSON.parse(localStorage.getItem(SAVE_KEY)) || []; } catch (e) {}
  for (const [x, y, z, h, a] of packed) addBlade({ x, y, z, h, a });
}