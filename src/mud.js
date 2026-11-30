// src/mud.js
// Painted mud for build mode. Every touch adds a soft patch exactly where the brush hit the ground,
// the same way grass blades are placed, so the mud always sits on the surface you touched.
import { Matrix, Quaternion, Vector3, Mesh, VertexData, Effect, ShaderMaterial } from "@babylonjs/core";
import { BRUSH_RADIUS } from "./grass.js";

// ---- numbers you can change ----
const CHUNK = 8;              // grid cell size for storing patches (metres)
const PATCH_SPACING = 0.12;   // a new patch is added only this far from the last one (metres)
const LIFT = 0.02;            // raises each patch slightly above the ground so it doesn't flicker
const SAVE_KEY = "reborn_mud";
// --------------------------------

Effect.ShadersStore.mudPatchVertexShader = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
uniform mat4 viewProjection;
varying vec2 vUV;
varying float vSeed;
void main(void) {
  mat4 wm = mat4(world0, world1, world2, world3);
  vec4 wp = wm * vec4(position, 1.0);
  vSeed = fract(sin(dot(wm[3].xz, vec2(127.1, 311.7))) * 43758.5453);
  vUV = uv;
  gl_Position = viewProjection * wp;
}`;

Effect.ShadersStore.mudPatchFragmentShader = `
precision highp float;
varying vec2 vUV;
varying float vSeed;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main(void) {
  vec2 p = vUV * 2.0 - 1.0;
  float d = length(p);
  float edge = smoothstep(1.0, 0.55, d);       // soft round edge
  if (edge < 0.01) discard;

  vec2 q = (p + vSeed * 3.0) * 9.0;
  float n = vnoise(q) * 0.6 + vnoise(q * 2.7) * 0.4;   // clumps of dirt
  float grit = vnoise(q * 6.0);                        // small grit

  vec3 dark = vec3(0.20, 0.13, 0.08);
  vec3 mid = vec3(0.40, 0.28, 0.18);
  vec3 light = vec3(0.58, 0.44, 0.31);
  vec3 col = mix(dark, mid, n);
  col = mix(col, light, smoothstep(0.6, 0.9, n) * 0.5);
  col *= 0.8 + 0.35 * grit;

  // dried cracks: thin dark lines where the noise crosses a narrow band
  float crack = 1.0 - smoothstep(0.0, 0.035, abs(vnoise(q * 0.8 + 3.0) - 0.5));
  col = mix(col, vec3(0.08, 0.05, 0.03), crack * 0.6);

  gl_FragColor = vec4(col, edge * 0.95);
}`;

let scene = null;
let mat = null;
let visible = true;
let lastX = null, lastZ = null;
const chunks = new Map();     // "cx,cz" -> { key, mesh, dabs, buf, cap, reallocated, ready }
const dirty = new Set();

const r3 = v => Math.round(v * 1000) / 1000;
const keyOf = (x, z) => Math.floor(x / CHUNK) + "," + Math.floor(z / CHUNK);

export function initMud(sceneArg) {
  if (scene) return;
  scene = sceneArg;

  mat = new ShaderMaterial("mudMat", scene, "mudPatch", {
    attributes: ["position", "uv", "world0", "world1", "world2", "world3"],
    uniforms: ["viewProjection"],
    defines: ["#define INSTANCES"],
    needAlphaBlending: true
  });
  mat.backFaceCulling = false;

  load();

  // changed chunks are uploaded once per frame, not once per patch
  scene.onBeforeRenderObservable.add(() => {
    if (dirty.size === 0) return;
    for (const c of dirty) flush(c);
    dirty.clear();
  });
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

  const c = { key, mesh, dabs: [], buf: null, cap: 0, reallocated: false, ready: false };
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
  c.mesh.setEnabled(visible);
}

// adds one soft patch where the brush touched the ground
export function paintMud(x, y, z) {
  if (!scene) return false;
  if (lastX !== null && Math.hypot(x - lastX, z - lastZ) < PATCH_SPACING) return true;
  lastX = x;
  lastZ = z;
  addDab({ x, y: y - 0.01, z, a: Math.random() * Math.PI * 2, s: 0.85 + Math.random() * 0.3 });
  return true;
}

// removes every patch whose centre is inside the brush circle
export function eraseMud(x, y, z) {
  if (!scene) return;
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

export function saveMud() {
  const out = [];
  for (const c of chunks.values()) {
    for (const d of c.dabs) out.push([r3(d.x), r3(d.y), r3(d.z), r3(d.a), r3(d.s)]);
  }
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(out));
  } catch (e) {
    console.warn("mud: too big to save", e);
    if (window.HUD) HUD.toast("MUD TOO BIG TO SAVE");
  }
}

function load() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(SAVE_KEY)) || []; } catch (e) {}
  for (const e of saved) {
    if (!Array.isArray(e)) continue;          // skips the old mud format
    const [x, y, z, a, s] = e;
    addDab({ x, y, z, a, s });
  }
}

export function clearMud() {
  for (const c of chunks.values()) c.mesh.dispose();
  chunks.clear();
  dirty.clear();
  lastX = null;
  lastZ = null;
  saveMud();
}

// zones where building is off also hide the mud
export function setMudVisible(on) {
  visible = on;
  for (const c of chunks.values()) c.mesh.setEnabled(on && c.ready);
}