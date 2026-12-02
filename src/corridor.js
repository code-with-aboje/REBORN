// ZURI: Phase Corridor (what players see). Put this file next to game.js
import { MeshBuilder, StandardMaterial, TransformNode, Color3, SceneLoader } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { ASSET_BASE } from "./config.js";

const MODEL_URL = ASSET_BASE + "models/skills/corridor.glb";   // change this if your file is somewhere else
const MODEL_YAW = 0;   // if your corridor sits sideways, use Math.PI / 2

const SEG_LEN = 4, WIDTH = 5, HEIGHT = 4.2;   // same as corridor-server.js
const FADE_IN = 0.35;   // seconds for a new piece to appear
const FADE_OUT = 0.45;  // seconds for an old piece to disappear
const CAM_MAX = 4;     // farthest the camera sits behind her inside the corridor (m)
const CAM_PAD = 0.25;  // gap kept between the camera and the walls and roof (m)
const spare = [];      // finished pieces, kept hidden and reused so nothing is rebuilt (less lag)

const pieces = new Map();   // "owner:n" -> { owner, root, y, k, leaving }
let glass = null, edge = null, madeFor = null;
let model = null, modelFor = null;   // your corridor.glb, loaded once

function loadCorridorModel(scene) {
  if (modelFor === scene) return;
  modelFor = scene;
  model = null;
  SceneLoader.LoadAssetContainerAsync("", MODEL_URL, scene).then(c => {
    model = c;
    for (const p of pieces.values()) if (p.root.getScene() === scene) dress(p);   // swap out any stand-in boxes
  }).catch(err => console.warn("corridor.glb failed to load, showing blue boxes:", err));
}

// puts a copy of your model in this piece, stretched to exactly WIDTH x HEIGHT x SEG_LEN
function dress(p) {
  const scene = p.root.getScene();
  const holder = new TransformNode("corFit", scene), turn = new TransformNode("corTurn", scene);
  turn.parent = holder;
  turn.rotation.y = MODEL_YAW;
  const copy = model.instantiateModelsToScene(name => name, false, { doNotInstantiate: true })   // copies, so each can fade on its own;
  for (const n of copy.rootNodes) n.parent = turn;
  for (const g of copy.animationGroups) g.start(true);
  holder.computeWorldMatrix(true);
  for (const n of holder.getDescendants(false)) n.computeWorldMatrix(true);
  const { min, max } = holder.getHierarchyBoundingVectors(true);
  const sx = WIDTH / (max.x - min.x || 1), sy = HEIGHT / (max.y - min.y || 1), sz = SEG_LEN / (max.z - min.z || 1);
  holder.scaling.set(sx, sy, sz);
  holder.position.set(-(min.x + max.x) / 2 * sx, -min.y * sy, -(min.z + max.z) / 2 * sz);   // centred, floor at her feet
  for (const m of p.root.getChildMeshes()) m.dispose();   // remove stand-in boxes
  holder.parent = p.root;
  for (const m of holder.getChildMeshes()) m.isPickable = false;
  p.anims = copy.animationGroups;
  p.dressed = true;
  p.shown = -1;   // new meshes: apply the current fade to them
}

function materials(scene) {
  if (madeFor === scene) return;
  madeFor = scene;
  glass = new StandardMaterial("corGlass", scene);
  glass.emissiveColor = new Color3(0.18, 0.48, 1);
  glass.disableLighting = true;
  glass.alpha = 0.22;
  glass.backFaceCulling = false;
  edge = new StandardMaterial("corEdge", scene);
  edge.emissiveColor = new Color3(0.5, 0.8, 1);
  edge.disableLighting = true;
}

function makePiece(scene, owner, g) {
  while (spare.length) {
    const p = spare.pop();
    if (p.root.isDisposed() || p.root.getScene() !== scene) continue;
    p.root.position.set(g.x, g.y, g.z);
    p.root.rotation.y = g.f;
    p.root.setEnabled(true);
    Object.assign(p, { owner, g, y: g.y, k: 0, leaving: false, shown: -1 });
    return p;
  }
  materials(scene);
  const root = new TransformNode("corridor", scene);
  root.position.set(g.x, g.y, g.z);
  root.rotation.y = g.f;
  const box = (w, h, d, x, y, z, mat) => {
    const m = MeshBuilder.CreateBox("corBox", { width: w, height: h, depth: d }, scene);
    m.position.set(x, y, z);
    m.parent = root;
    m.material = mat;
    m.isPickable = false;
  };
  for (const x of [-WIDTH / 2, WIDTH / 2]) {
    box(0.06, HEIGHT, SEG_LEN - 0.1, x, HEIGHT / 2, 0, glass);          // side wall
    box(0.1, 0.1, SEG_LEN - 0.1, x, HEIGHT, 0, edge);                   // top rail
    box(0.1, HEIGHT, 0.1, x, HEIGHT / 2, SEG_LEN / 2 - 0.1, edge);      // post
  }
  box(WIDTH, 0.06, SEG_LEN - 0.1, 0, HEIGHT, 0, glass);                 // roof
  box(WIDTH, 0.1, 0.1, 0, HEIGHT, SEG_LEN / 2 - 0.1, edge);             // roof beam
  return { owner, root, g, y: g.y, k: 0, leaving: false, anims: [], dressed: false };
}

function removePiece(p) {
  p.root.setEnabled(false);
  spare.push(p);
}

// ---- YOUR OWN corridor: placed by your game every frame, with no internet delay ----
// Same rule as corridor-server.js, so keep these numbers the same in both files.
const BEHIND = 1;         // pieces behind her
const AHEAD = 1;          // pieces in front of her
const TURN_SPEED = 8;     // how fast the corridor swings round (higher = faster, lower = smoother)
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
let mine = null;

// THE FIXED RULE: she is always on the centre line. The corridor is one straight tube locked to her,
// so there are no bends to bunch up. Turning swings it round smoothly.
function update(p, grounded, c, dt) {
  if (grounded) c.y = p.y;                  // jumping doesn't lift the corridor
  if (!c.last) c.last = { x: p.x, z: p.z };
  const dx = p.x - c.last.x, dz = p.z - c.last.z, moved = Math.hypot(dx, dz);
  if (moved > 5) c.last = { x: p.x, z: p.z };      // teleport or respawn: not a step
  else if (moved > 0.05) {
    let want = Math.atan2(dx, dz);
    if (Math.abs(angleDiff(want, c.heading)) > Math.PI * 0.6) want += Math.PI;   // walking backwards: don't spin round
    c.want = want;
    c.travel += dx * Math.sin(c.heading) + dz * Math.cos(c.heading);
    c.last = { x: p.x, z: p.z };
  }
  c.heading += angleDiff(c.want, c.heading) * (1 - Math.exp(-TURN_SPEED * dt));

  const here = Math.round(c.travel / SEG_LEN);     // number of the piece she is in
  const segs = [];
  for (let n = here - BEHIND; n <= here + AHEAD; n++) {
    const off = n * SEG_LEN - c.travel;
    segs.push({ n, x: p.x + Math.sin(c.heading) * off, y: c.y, z: p.z + Math.cos(c.heading) * off, f: c.heading });
  }
  const changed = JSON.stringify(segs) !== JSON.stringify(c.segs);
  c.segs = segs;
  return changed;
}

export function selfCorridor(scene, active, pos, facing, grounded) {
  if (!active) {
    if (mine) { mine = null; onCorridor(scene, { id: "me", segs: [] }); }
    return;
  }
  const now = performance.now();
  if (!mine) mine = { segs: [], travel: 0, heading: facing, want: facing, y: pos.y, last: null, time: now };
  const dt = Math.min(0.1, (now - mine.time) / 1000);
  mine.time = now;
  if (update(pos, grounded, mine, dt)) onCorridor(scene, { id: "me", segs: mine.segs });
}

export function onCorridor(scene, msg) {
  loadCorridorModel(scene);
  const keep = new Set();
  for (const g of msg.segs) {
    const key = msg.id + ":" + g.n;
    keep.add(key);
    const old = pieces.get(key);
    if (old) { old.g = g; old.y = g.y; old.leaving = false; }   // it moved: glide to the new spot
    else {
      const p = makePiece(scene, msg.id, g);
      pieces.set(key, p);
      if (model && !p.dressed) dress(p);
    }
  }
  for (const [key, p] of pieces) if (p.owner === msg.id && !keep.has(key)) p.leaving = true;
}

export function tickCorridors(dt) {
  for (const [key, p] of pieces) {
    p.k = Math.max(0, Math.min(1, p.k + (p.leaving ? -dt / FADE_OUT : dt / FADE_IN)));
    if (p.leaving && p.k === 0) { removePiece(p); pieces.delete(key); continue; }
    if (!p.leaving) {
      const a = p.owner === "me" ? 1 : 1 - Math.exp(-15 * dt), r = p.root;   // yours is locked on, others glide
      r.position.x += (p.g.x - r.position.x) * a;
      r.position.z += (p.g.z - r.position.z) * a;
      r.rotation.y += Math.atan2(Math.sin(p.g.f - r.rotation.y), Math.cos(p.g.f - r.rotation.y)) * a;
    }
    p.root.position.y = p.y;
    const v = p.k * p.k * (3 - 2 * p.k);   // soft start and soft finish
    if (v !== p.shown) {
      p.shown = v;
      for (const m of p.root.getChildMeshes()) m.visibility = v;
    }
  }
}

export function clearCorridors() {
  mine = null;
  for (const p of pieces.values()) removePiece(p);
  pieces.clear();
}

function insideCorridor(x, y, z) {
  for (const p of pieces.values()) {
    if (p.leaving) continue;
    const r = p.root ? p.root.position : p.g, f = p.root ? p.root.rotation.y : p.g.f;   // where it is drawn
    const g = p.g, cos = Math.cos(f), sin = Math.sin(f), rx = x - r.x, rz = z - r.z;
    if (Math.abs(rx * cos - rz * sin) <= WIDTH / 2 - CAM_PAD &&
        Math.abs(rx * sin + rz * cos) <= SEG_LEN / 2 + 0.1 &&
        y >= g.y && y <= g.y + HEIGHT - CAM_PAD) return true;
  }
  return false;
}

// how far the camera may sit from her head and still be inside the corridor
export function corridorCamera(head, dir, dist) {
  if (!insideCorridor(head.x, head.y, head.z)) return dist;   // she isn't in a corridor: normal camera
  const max = Math.min(dist, CAM_MAX);
  let t = 0;
  while (t < max) {
    const n = Math.min(max, t + 0.1);
    if (!insideCorridor(head.x + dir.x * n, head.y + dir.y * n, head.z + dir.z * n)) break;
    t = n;
  }
  return t;
}