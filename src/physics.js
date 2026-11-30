// ---------------------------------------------------------------
//  PHYSICS (Rapier): the invisible world that handles collisions
//  - the map becomes one solid triangle mesh
//  - the player becomes a capsule driven by a character controller
//  game.js only talks to this file, never to Rapier directly
// ---------------------------------------------------------------
import { Vector3, VertexBuffer } from "@babylonjs/core";
import RAPIER from "@dimforge/rapier3d-compat";
import { RADIUS, STEP, STANCE_HEIGHT } from "./config.js";

let world = null, body = null, collider = null, controller = null;
let height = STANCE_HEIGHT.stand;
const feet = new Vector3();                // position of the feet (bottom of the capsule)
const NO_ROT = { x: 0, y: 0, z: 0, w: 1 };

// half length of the straight part of the capsule for a total height h
const halfOf = h => Math.max(0.01, (h - 2 * RADIUS) / 2);


export async function initPhysics() {
  await RAPIER.init();
  // no gravity here: game.js applies gravity itself because the player is "kinematic"
  world = new RAPIER.World({ x: 0, y: 0, z: 0 });
}


// Turns every mesh of the map into ONE static triangle collider.
// Tip: name a mesh with "nocol" in it (e.g. "grass_nocol") to make it walk-through.
// meshes = the list from the Babylon loader (world matrices must be up to date)
export function addStaticMap(meshes) {
  
  const vertParts = [], indexParts = [];
  let vertCount = 0;

  for (const m of meshes) {
    if (m.skeleton) continue;                         // skip animated (skinned) meshes
    if (!m.getTotalVertices || m.getTotalVertices() === 0) continue;
    if (/nocol/i.test(m.name)) continue;

    const pos = m.getVerticesData(VertexBuffer.PositionKind);
    if (!pos) continue;
    const count3 = pos.length / 3;

    // vertices in world space
    const w = m.getWorldMatrix().m;
    const verts = new Float32Array(pos.length);
    for (let i = 0; i < count3; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      verts[i * 3]     = x * w[0] + y * w[4] + z * w[8]  + w[12];
      verts[i * 3 + 1] = x * w[1] + y * w[5] + z * w[9]  + w[13];
      verts[i * 3 + 2] = x * w[2] + y * w[6] + z * w[10] + w[14];
    }

    // triangles (indexed or not)
    const ind = m.getIndices();
    const n = ind ? ind.length : count3;
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = (ind ? ind[i] : i) + vertCount;

    vertParts.push(verts);
    indexParts.push(idx);
    vertCount += count3;
  }

  if (!vertCount) { console.warn("Physics: the map has no meshes to collide with"); return null; }

  const allVerts = new Float32Array(vertCount * 3);
  let vo = 0;
  for (const p of vertParts) { allVerts.set(p, vo); vo += p.length; }
  let total = 0;
  for (const p of indexParts) total += p.length;
  const allIdx = new Uint32Array(total);
  let io = 0;
  for (const p of indexParts) { allIdx.set(p, io); io += p.length; }

  const col = world.createCollider(RAPIER.ColliderDesc.trimesh(allVerts, allIdx));
  world.step();      // lets Rapier index the map so raycasts work right away
  console.log("physics map: " + (total / 3) + " triangles");
  return col;
}

export function createPlayer(x, y, z) {
  height = STANCE_HEIGHT.stand;
  feet.set(x, y, z);
  body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y + height / 2, z)
  );
  collider = world.createCollider(RAPIER.ColliderDesc.capsule(halfOf(height), RADIUS), body);

  controller = world.createCharacterController(0.02);       // small gap kept from walls
  controller.setUp({ x: 0, y: 1, z: 0 });
  controller.setSlideEnabled(true);                         // slide along walls
  controller.enableAutostep(STEP, RADIUS * 0.5, false);     // walk up stairs and curbs
  controller.enableSnapToGround(STEP);                      // stick to ground going downhill
  controller.setMaxSlopeClimbAngle(50 * Math.PI / 180);
  controller.setMinSlopeSlideAngle(60 * Math.PI / 180);
}


// move the capsule by this much this frame; Rapier slides it around walls
export function move(dx, dy, dz) {
  controller.computeColliderMovement(collider, { x: dx, y: dy, z: dz });
  const m = controller.computedMovement();
  feet.x += m.x; feet.y += m.y; feet.z += m.z;
  body.setNextKinematicTranslation({ x: feet.x, y: feet.y + height / 2, z: feet.z });
  return { grounded: controller.computedGrounded(), dy: m.y };
}

export function step(dt) {
  world.timestep = Math.min(dt, 0.05);
  world.step();
}

export function getFeet() { return feet; }

export function teleport(x, y, z) {
  feet.set(x, y, z);
  body.setTranslation({ x, y: y + height / 2, z }, true);
}


// change the capsule height (stand / crouch / lay) while keeping the feet in place
export function setHeight(h) {
  height = h;
  collider.setHalfHeight(halfOf(h));
  body.setTranslation({ x: feet.x, y: feet.y + h / 2, z: feet.z }, true);
}

// is there enough space above for a capsule of height h? (used before standing up)
export function hasRoom(h) {
  const shape = new RAPIER.Capsule(halfOf(h), RADIUS * 0.9);
  const pos = { x: feet.x, y: feet.y + 0.08 + h / 2, z: feet.z };
  return !world.intersectionWithShape(pos, NO_ROT, shape, undefined, undefined, collider);
}


// shoots a ray, returns the distance to the first thing it hits, or -1 if nothing
export function raycast(ox, oy, oz, dx, dy, dz, maxDist) {
  if (!world) return -1;
  const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
  const hit = world.castRay(ray, maxDist, true, undefined, undefined, collider || undefined);
  if (!hit) return -1;
  return hit.timeOfImpact !== undefined ? hit.timeOfImpact : hit.toi;
}

// height of the ground under a point (or null)
export function groundBelow(x, fromY, z) {
  const d = raycast(x, fromY, z, 0, -1, 0, 10000);
  return d < 0 ? null : fromY - d;
}


// ---- build pieces: simple box colliders (used by build.js) ----
export function addBox(x, y, z, hx, hy, hz, qx, qy, qz, qw) {
  const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
    .setTranslation(x, y, z)
    .setRotation({ x: qx, y: qy, z: qz, w: qw });
  return world.createCollider(desc);
}

export function removeBox(c) {
  if (c && world) world.removeCollider(c, true);
}

// removes a floor made by addStaticMap
export function removeStaticMap(col) {
  if (col) world.removeCollider(col, true);
}