// src/leg-ring.js
// Footstep rings for Planet Doom: every step puts a small glowing ring on the floor that expands and fades.
// Only on the plain Doom floor: no rings once you walk into the snow lands (it reads the snow weight).
//
// Built to be nearly free on phones:
//  - ONE mesh, ONE draw call (thin instances), and it is switched off completely when no ring is alive.
//  - The expanding and fading happens on the GPU from each ring's birth time, so the CPU does nothing per
//    frame except count your steps. Only when a step happens, one small buffer is refreshed.
//  - A fixed pool of rings (MAX_RINGS), reused in a circle. Nothing is created or deleted while playing.
//  - Rings that are finished are thrown outside the screen in the vertex shader, so they cost no pixels.
//  - It needs only your position (steps are counted from the distance you walk), so game.js needs no change.
//
// createLegRing(scene) returns { update(p, weight, dt), dispose }. doom.js calls update every frame and
// dispose when she leaves the planet.
import { Effect, ShaderMaterial, MeshBuilder, Constants, Color3 } from "@babylonjs/core";

// ---- numbers you can change ----
const MAX_RINGS = 10;          // rings alive at once. 10 is plenty (steps are limited to about 5 a second)
const LIFE = 0.85;             // seconds a ring lives
const RADIUS = 0.95;           // metres: how big a ring gets at the end
const START = 0.5;            // how small it starts (0 to 1 of RADIUS)
const THICKNESS = 0.07;        // line thickness (0 to 1 of RADIUS)
const BRIGHTNESS = 0.7;        // 0 to 1, how bright a fresh ring is
const COLOR = [0.45, 0.9, 1.0];    // cold cyan, like the rest of Doom
const STRIDE = 1.8;            // metres you walk for one step
const MIN_GAP = 0.2;           // seconds between two steps at least (so sprinting and sliding stay light)
const FOOT_SIDE = 0.18;        // metres: left and right foot are this far to each side of the line you walk
const LIFT = 0.04;             // metres above the floor
const FORWARD = 0.8;   // metres: how far in front of you the ring appears
const SNOW_MAX = 0.02;         // no ring where the snow weight is above this (snow land edge)
// --------------------------------

const SIZE = RADIUS * 2;       // the square the ring is drawn in

const VERT = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
attribute float ring;            // birth time of this ring (one number per ring)
uniform mat4 viewProjection;
uniform float time;
varying vec2 vUV;
varying float vT;
void main(){
  float age = (time - ring) / ${LIFE.toFixed(3)};
  vUV = uv; vT = age;
  if (age < 0.0 || age >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }   // finished: outside the screen, no pixels
  mat4 finalWorld = mat4(world0, world1, world2, world3);
  gl_Position = viewProjection * finalWorld * vec4(position, 1.0);
}`;

const FRAG = `
precision mediump float;
varying vec2 vUV;
varying float vT;
uniform vec3 color;
void main(){
  float d = length(vUV - 0.5) * 2.0;                      // 0 in the middle, 1 at the edge of the square
  float e = 1.0 - (1.0 - vT) * (1.0 - vT);                // quick start, slow end
  float th = ${THICKNESS.toFixed(3)} * (1.0 - 0.5 * vT);  // the line gets thinner as it grows
  float rr = ${START.toFixed(3)} + (1.0 - ${START.toFixed(3)} - ${THICKNESS.toFixed(3)}) * e;
  float a = 1.0 - smoothstep(0.0, th, abs(d - rr));
  a *= (1.0 - vT) * (1.0 - vT) * ${BRIGHTNESS.toFixed(3)};
  if (a < 0.01) discard;
  gl_FragColor = vec4(color, a);
}`;

export function createLegRing(scene) {
  Effect.ShadersStore.legRingVertexShader = VERT;
  Effect.ShadersStore.legRingFragmentShader = FRAG;

  const mat = new ShaderMaterial("legRingMat", scene, "legRing", {
    attributes: ["position", "uv", "world0", "world1", "world2", "world3", "ring"],
    uniforms: ["viewProjection", "time", "color"],
    needAlphaBlending: true
  });
  mat.setFloat("time", 0);
  mat.setColor3("color", new Color3(COLOR[0], COLOR[1], COLOR[2]));
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;            // rings never hide each other or anything else
  mat.alphaMode = Constants.ALPHA_ADD;     // glows, no sorting problems
  mat.zOffset = -2;                        // sits cleanly on the floor

  const mesh = MeshBuilder.CreateGround("legRingMesh", { width: SIZE, height: SIZE, subdivisions: 1 }, scene);
  mesh.material = mat;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;    // the instances are all over the place, so never cull it as a whole
  mesh.applyFog = false;
  mesh.setEnabled(false);                  // off until the first step

  // the pool: one matrix (just a position) and one birth time per ring
  const mats = new Float32Array(MAX_RINGS * 16);
  const births = new Float32Array(MAX_RINGS).fill(-1000);   // -1000 = not alive
  for (let i = 0; i < MAX_RINGS; i++) { mats[i * 16] = mats[i * 16 + 5] = mats[i * 16 + 10] = mats[i * 16 + 15] = 1; }
  mesh.thinInstanceSetBuffer("matrix", mats, 16, false);
  mesh.thinInstanceSetBuffer("ring", births, 1, false);

  let t = 0, next = 0, aliveUntil = -1;
  let lx = 0, lz = 0, ly = 0, ldx = 0, ldz = 1, have = false;
  let acc = 0, lastStep = -1, side = 1;

  function spawn(x, y, z) {
    const i = next; next = (next + 1) % MAX_RINGS;
    mats[i * 16 + 12] = x; mats[i * 16 + 13] = y; mats[i * 16 + 14] = z;
    births[i] = t;
    mesh.thinInstanceBufferUpdated("matrix");
    mesh.thinInstanceBufferUpdated("ring");
    aliveUntil = t + LIFE;
    lastStep = t;
    if (!mesh.isEnabled()) mesh.setEnabled(true);
    mat.setFloat("time", t);
  }

  // p = where the player stands (feet), weight = snow weight there, dt = seconds since the last frame
  function update(p, weight, dt) {
    t += dt;
    if (mesh.isEnabled()) {
      if (t > aliveUntil) mesh.setEnabled(false);      // every ring is finished: no draw call at all
      else mat.setFloat("time", t);
    }

    if (!have || dt <= 0 || dt > 0.25) { lx = p.x; ly = p.y; lz = p.z; have = true; acc = 0; return; }   // first frame or a long hitch
    const dx = p.x - lx, dz = p.z - lz, dy = p.y - ly;
    lx = p.x; ly = p.y; lz = p.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > 3) { acc = 0; return; }                    // teleport or respawn: not a step
    if (Math.abs(dy) / dt > 1.5) { acc = 0; return; }  // jumping or falling: feet are not on the floor
    if (d < 0.0005) return;                            // standing still
    ldx = dx / d; ldz = dz / d;                        // direction she walks
    acc += d;
    if (acc < STRIDE) return;
    if (t - lastStep < MIN_GAP) { acc = STRIDE; return; }   // too soon: step as soon as the gap is over
    acc -= STRIDE;
    if (acc > STRIDE) acc = 0;                         // (a very long frame) never owe more than one step
    if (weight > SNOW_MAX) return;                     // snow land: no ring
    side = -side;                                      // left foot, right foot
    spawn(p.x + ldz * FOOT_SIDE * side + ldx * FORWARD, p.y + LIFT, p.z - ldx * FOOT_SIDE * side + ldz * FORWARD);
  }

  function dispose() {
    mesh.dispose();
    mat.dispose();
  }

  return { update, dispose };
}