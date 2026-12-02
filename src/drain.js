// SELENE: Soul Drain (what players see: a purple rope from her to every enemy she is draining). Put this file next to game.js
import { MeshBuilder, StandardMaterial, Color3, Vector3 } from "@babylonjs/core";

const POINTS = 14;        // how many bends the rope has (more = smoother)
const RADIUS = 0.05;      // thickness of the rope (m)
const WAVE = 0.2;         // how far the rope wiggles sideways (m)
const WAVE_SPEED = 7;     // how fast the wiggle travels along the rope
const CHEST = 1.1;        // height above the feet where the rope is attached (m)
const TIMEOUT = 0.6;      // seconds without a message from the server before the ropes vanish

const sets = new Map();   // owner id -> { targets: [ids], ropes: Map(target id -> rope), age }
let mat = null;

function material(scene) {
  if (mat && mat.getScene() === scene) return mat;
  mat = new StandardMaterial("drainMat", scene);
  mat.emissiveColor = new Color3(0.72, 0.28, 1);
  mat.diffuseColor = new Color3(0.4, 0.1, 0.7);
  mat.disableLighting = true;
  mat.alpha = 0.85;
  mat.backFaceCulling = false;
  mat.fogEnabled = false;   // Doom's haze doesn't fade the rope
  return mat;
}

function makeRope(scene, owner, target) {
  const path = [];
  for (let i = 0; i < POINTS; i++) path.push(new Vector3(0, 0, 0));
  const mesh = MeshBuilder.CreateTube("drainRope", { path, radius: RADIUS, tessellation: 6, updatable: true }, scene);
  mesh.material = material(scene);
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;   // it changes shape every frame, so never skip drawing it
  return { mesh, path, target };
}

function disposeRope(r) { r.mesh.dispose(); }

function disposeSet(id) {
  const c = sets.get(id);
  if (!c) return;
  c.ropes.forEach(disposeRope);
  sets.delete(id);
}

// message from the server: owner `msg.id` is draining the players in `msg.t` (empty = skill over)
export function onDrain(msg) {
  if (!Array.isArray(msg.t) || !msg.t.length) { disposeSet(msg.id); return; }
  let c = sets.get(msg.id);
  if (!c) sets.set(msg.id, c = { targets: [], ropes: new Map(), age: 0 });
  c.targets = msg.t;
  c.age = 0;
}

const side = new Vector3(), up2 = new Vector3(), dir = new Vector3(), UP = new Vector3(0, 1, 0);

// pos(id) = feet position of that player on your screen (or null if they aren't here)
export function tickDrain(scene, dt, pos) {
  const t = performance.now() / 1000;
  for (const [id, c] of sets) {
    c.age += dt;
    const from = pos(id);
    if (c.age > TIMEOUT || !from) { disposeSet(id); continue; }

    // ropes for players who are no longer drained go away
    for (const [tid, r] of c.ropes) if (!c.targets.includes(tid)) { disposeRope(r); c.ropes.delete(tid); }

    for (const tid of c.targets) {
      const to = pos(tid);
      let r = c.ropes.get(tid);
      if (!to) { if (r) r.mesh.setEnabled(false); continue; }
      if (!r) c.ropes.set(tid, r = makeRope(scene, id, tid));
      r.mesh.setEnabled(true);

      dir.set(to.x - from.x, to.y - from.y, to.z - from.z);
      const len = dir.length() || 1;
      dir.scaleInPlace(1 / len);
      Vector3.CrossToRef(dir, UP, side);                       // sideways from the rope's direction
      if (side.lengthSquared() < 1e-4) side.set(1, 0, 0);
      side.normalize();
      Vector3.CrossToRef(side, dir, up2);                      // the other sideways direction

      for (let i = 0; i < POINTS; i++) {
        const u = i / (POINTS - 1), env = Math.sin(Math.PI * u);   // wiggle is zero at both ends, so it stays attached
        const w1 = Math.sin(u * 10 - t * WAVE_SPEED) * WAVE * env;
        const w2 = Math.cos(u * 8 - t * WAVE_SPEED * 0.8) * WAVE * env;
        r.path[i].set(
          from.x + (to.x - from.x) * u + side.x * w1 + up2.x * w2,
          from.y + CHEST + (to.y - from.y) * u + side.y * w1 + up2.y * w2,
          from.z + (to.z - from.z) * u + side.z * w1 + up2.z * w2
        );
      }
      MeshBuilder.CreateTube(null, { path: r.path, radius: RADIUS, tessellation: 6, instance: r.mesh });
    }
  }
}

export function clearDrain() {
  for (const id of [...sets.keys()]) disposeSet(id);
}