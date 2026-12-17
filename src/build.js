// src/build.js
// Build mode. A menu button (three lines) opens one big panel split in two:
// materials on the left, the types of the selected material on the right.
// A tools bar (including scale) sits at the bottom and scrolls sideways. The middle stays open so you can see the world.
// Placing and editing happens in the real world with gizmos.
import {
  MeshBuilder, StandardMaterial, Color3, Matrix, Quaternion, Vector3,
  GizmoManager, PointerEventTypes, DynamicTexture, SceneLoader, Mesh, VertexBuffer, VertexData
} from "@babylonjs/core";
import "@babylonjs/loaders/glTF";   // lets Babylon read .glb files
import * as Physics from "./physics.js";
import * as Grass from "./grass.js";
import * as Mud from "./mud.js";
import { ASSET_BASE } from "./config.js";
// ---- numbers you can change ----
const ROT_STEP = Math.PI / 12;     // rotate in steps of 15 degrees
const SCALE_MIN = 0.5;             // smallest size on any side
const SCALE_MAX = 2;               // biggest size on any side
const SCALE_STEP = 0.05;           // scale moves in steps of this much
const GIZMO_SIZE = 1.5;            // bigger arrows are easier to grab with a finger
const PLACE_DISTANCE = 3;          // new pieces appear this far in front of her (meters)
const SAVE_KEY = "reborn_build";
const KEEP_CLEAR_RADIUS = 0.8;     // a piece can't be placed this close to her or the spawn point (meters)
const KEEP_CLEAR_HEIGHT = 2.6;     // ...up to this height above her feet
const SNAPS = [
  { label: "SNAP 1M", dist: 1 },
  { label: "SNAP 0.1M", dist: 0.1 },
  { label: "SNAP OFF", dist: 0 }
];

const CELL_SIZE = 10;        // metres per grid cell
const ACTIVE_RADIUS = 30;    // pieces within this distance of her get colliders
const CHECK_EVERY = 0.25;    // seconds between collider updates

// DRAWING DISTANCE: pieces fade out between DRAW_FADE_START and DRAW_DISTANCE, and are not drawn at all beyond it.
// Colliders are separate (ACTIVE_RADIUS above), so nothing changes for walking or shooting.
const DRAW_FADE_START = 90;  // metres: pieces start to fade here...
const DRAW_DISTANCE = 120;   // metres: ...and are gone here (keep it at or below the server's VIEW_RANGE if you like it to match)
const FADE_STEPS = 4;        // how many see-through levels the fade has (more = smoother, but more draw calls per type)
const DRAW_EVERY = 0.1;      // seconds between redraws while she moves
const DRAW_MOVE_MIN = 0.3;   // metres she must move before pieces are sorted again
// --------------------------------

// every piece is drawn this many times its listed size. Raise it to make beds, chairs, walls and the rest bigger.
const PIECE_SCALE = 1.5;   // plain box pieces (walls, floors, crates...)
const MODEL_SCALE = 2;     // real-world models are drawn this many times their file size

// pieces she owns. size = [width, height, depth] in metres. Real models replace these later.
// cat = the material group it is listed under in the menu.
// files(folder, name): the model and its picture share one file name, so they always match:
//   models/BUILDS/models/<folder>/<name>.glb   and   models/BUILDS/images/<folder>/<name>.png
const BUILDS = ASSET_BASE + "models/BUILDS/";
function files(folder, name, thumbName) {
  return {
    model: BUILDS + "models/" + folder + "/" + name + ".glb",
    thumb: BUILDS + "images/" + folder + "/" + (thumbName || name) + ".png"
  };
}

const CATALOG = [
  { id: "floor",  cat: "FLOORS",    name: "FLOOR",  pack: "Sci-fi pack", size: [2, 0.2, 2],      color: [0.55, 0.6, 0.7],   ...files("tiles", "white_tile") },

  { id: "wall",   cat: "WALLS",     name: "WALL",   pack: "Sci-fi pack", size: [2, 3, 0.2],      color: [0.75, 0.7, 0.6],   ...files("walls", "brick_wall") },
  { id: "wall2",  cat: "WALLS",     name: "WALL 2", pack: "Sci-fi pack", size: [2, 3, 0.2],      color: [0.35, 0.25, 0.18], ...files("walls", "brick_wall_2") },
  { id: "window", cat: "WALLS",     name: "WINDOW", pack: "Neon set",    size: [1.4, 1.2, 0.15], color: [0.5, 0.8, 0.95],   ...files("windows", "window"), small: true },

  // DOORS: not included yet

  { id: "roof",   cat: "ROOFS",     name: "ROOF",   pack: "Roof pack",   size: [2, 0.2, 2],      color: [0.25, 0.27, 0.3] },

  { id: "pillar", cat: "STRUCTURE", name: "PILLAR", pack: "Roof pack",   size: [0.5, 3, 0.5],    color: [0.8, 0.8, 0.82] },
  { id: "stairs", cat: "STRUCTURE", name: "STAIRS", pack: "Stair kit",   size: [2, 3, 2],        color: [0.6, 0.6, 0.62] },

  { id: "crate",  cat: "PROPS",     name: "CRATE",  pack: "Free",        size: [1, 1, 1],        color: [0.55, 0.4, 0.25] },
  { id: "bench",  cat: "PROPS",     name: "BENCH",  pack: "Free",        size: [2, 0.5, 0.6],    color: [0.5, 0.35, 0.2] },

  { id: "lamp",   cat: "LAMPS",     name: "LAMP",   pack: "City pack",   size: [0.3, 4, 0.3],    color: [0.9, 0.9, 0.7], pass: true },
  { id: "lamp_side",    cat: "LAMPS", name: "SIDE LAMP",    pack: "Home set", size: [0.5, 0.7, 0.5], color: [0.9, 0.85, 0.6], pass: true, ...files("lamps", "bed_side_table_with_lamp_tiny"), small: true },
  { id: "lamp_ceiling", cat: "LAMPS", name: "CEILING LAMP", pack: "Home set", size: [0.6, 0.5, 0.6], color: [0.9, 0.9, 0.8],  pass: true, ...files("lamps", "ceilling_lamp_tiny"), small: true },
  { id: "lamp_living",  cat: "LAMPS", name: "FLOOR LAMP",   pack: "Home set", size: [0.5, 1.6, 0.5], color: [0.9, 0.85, 0.6], pass: true, ...files("lamps", "living_room_lamps_tiny"), small: true },
  { id: "lamp_modern",  cat: "LAMPS", name: "MODERN LAMP",  pack: "Home set", size: [0.4, 1.5, 0.4], color: [0.85, 0.85, 0.85], pass: true, ...files("lamps", "modern_lamp_tiny"), small: true },
  { id: "lamp_study",   cat: "LAMPS", name: "STUDY LAMP",   pack: "Home set", size: [0.4, 0.5, 0.3], color: [0.2, 0.2, 0.22], pass: true, ...files("lamps", "study_lamp_tiny"), small: true },

  { id: "bed_01",       cat: "BEDS",  name: "BED 01",       pack: "Home set", size: [1.4, 0.6, 2.0],    color: [0.85, 0.85, 0.9], ...files("beds", "bed_01_tiny") },
  { id: "bed_06",       cat: "BEDS",  name: "BED 06",       pack: "Home set", size: [1.4, 0.6, 2.0],    color: [0.85, 0.85, 0.9], ...files("beds", "bed_06_tiny") },
  { id: "bed",          cat: "BEDS",  name: "BED",          pack: "Home set", size: [1.4, 0.6, 2.0],    color: [0.85, 0.85, 0.9], ...files("beds", "bed_tiny") },
  { id: "bed_lamp",     cat: "BEDS",  name: "BED + LAMP",   pack: "Home set", size: [1.6, 1.2, 2.0],  color: [0.85, 0.85, 0.9], ...files("beds", "bed_with_lamp_tiny") },
  { id: "bed_hospital", cat: "BEDS",  name: "HOSPITAL BED", pack: "Home set", size: [1.0, 1.0, 2.2],      color: [0.9, 0.95, 1.0],  ...files("beds", "hospital_bed_tiny") },

  { id: "chair_blue",          cat: "CHAIRS", name: "BLUE CHAIR",          pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.2, 0.4, 0.9],   ...files("chairs", "blue_chair_tiny") },
  { id: "chair_blue_plastic",  cat: "CHAIRS", name: "BLUE PLASTIC CHAIR",  pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.2, 0.4, 0.9],   ...files("chairs", "blue_plastic_chair_tiny") },
  { id: "chair_brown",         cat: "CHAIRS", name: "BROWN CHAIR",         pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.4, 0.25, 0.15], ...files("chairs", "brown_chair_tiny") },
  { id: "chair_green",         cat: "CHAIRS", name: "GREEN CHAIR",         pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.2, 0.6, 0.25],  ...files("chairs", "green_chair_tiny") },
  { id: "chair_green_plastic", cat: "CHAIRS", name: "GREEN PLASTIC CHAIR", pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.2, 0.6, 0.25],  ...files("chairs", "green_plastic_chair_tiny") },
  { id: "chair_red",           cat: "CHAIRS", name: "RED CHAIR",           pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.8, 0.15, 0.15], ...files("chairs", "red_chair_tiny") },
  { id: "chair_red_plastic",   cat: "CHAIRS", name: "RED PLASTIC CHAIR",   pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.8, 0.15, 0.15], ...files("chairs", "red_plastic_chair_tiny") },
  { id: "chair_white",         cat: "CHAIRS", name: "WHITE CHAIR",         pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.95, 0.95, 0.95], ...files("chairs", "white_chair_tiny") },
  { id: "chair_yellow",        cat: "CHAIRS", name: "YELLOW CHAIR",        pack: "Home set", size: [0.6, 1.0, 0.6], color: [0.95, 0.8, 0.2],  ...files("chairs", "yellow_chair_tiny") },

  { id: "table_brown",  cat: "TABLES", name: "BROWN TABLE", pack: "Home set", size: [1.6, 0.75, 0.9], color: [0.4, 0.25, 0.15], ...files("tables", "brown_table_tiny") },

  { id: "road_american",  cat: "ROADS", name: "AMERICAN ROAD",   pack: "Road set", size: [4, 0.1, 4], color: [0.2, 0.2, 0.22], ...files("roads", "american_road_tiny") },
  { id: "road_avenue",    cat: "ROADS", name: "AVENUE ROAD",     pack: "Road set", size: [4, 0.1, 4], color: [0.2, 0.2, 0.22], ...files("roads", "road__avenue__street_tiny") },
  { id: "road_hd",        cat: "ROADS", name: "ROAD HD",         pack: "Road set", size: [4, 0.1, 4], color: [0.2, 0.2, 0.22], ...files("roads", "road_hd_tiny") },
  { id: "road_street",    cat: "ROADS", name: "STREET ROAD",     pack: "Road set", size: [4, 0.1, 4], color: [0.2, 0.2, 0.22], ...files("roads", "street_road_tiny") },

  { id: "street_light", cat: "LAMPS",  name: "STREET LIGHT", pack: "City pack",  size: [0.5, 3, 0.5], color: [0.8, 0.8, 0.82],  pass: true, ...files("street_light", "street_light_tiny", "light1"), small: true },

  { id: "tree_1",       cat: "TREES",  name: "TREE",         pack: "Nature set", size: [3, 6, 3],     color: [0.2, 0.5, 0.2], pass: true, rootLift: 0.3, ...files("trees", "tree1_tiny", "tree1") },

  { id: "roof_1",       cat: "ROOFS",  name: "ROOF 1",       pack: "Roof pack",  size: [3, 1.2, 3],   color: [0.6, 0.3, 0.2],   ...files("roofs", "roof1_tiny", "roof1") },
  { id: "roof_2",       cat: "ROOFS",  name: "ROOF 2",       pack: "Roof pack",  size: [3, 1.2, 3],   color: [0.7, 0.35, 0.25], ...files("roofs", "roof2_tiny", "roof2") },
  { id: "roof_3",       cat: "ROOFS",  name: "ROOF 3",       pack: "Roof pack",  size: [3, 0.3, 3],   color: [0.2, 0.25, 0.3],  ...files("roofs", "roof3_tiny", "roof3") }
].map(def => def.model ? def : { ...def, size: def.size.map(v => v * PIECE_SCALE) });

// the material list in the menu, built from CATALOG: [{ name, defs: [...] }]
const MATERIALS = [];
for (const def of CATALOG) {
  let m = MATERIALS.find(x => x.name === def.cat);
  if (!m) { m = { name: def.cat, defs: [] }; MATERIALS.push(m); }
  m.defs.push(def);
}

// grass and terrain tools sit in the menu too. They are not pieces, so they have no size
MATERIALS.push({
  name: "GRASS",
  defs: [
    { id: "grass_paint", name: "PAINT", tool: "paint", kind: "grass", color: [0.35, 0.6, 0.2] },
    { id: "grass_erase", name: "ERASE", tool: "erase", kind: "grass", color: [0.45, 0.45, 0.45] }
  ]
});
MATERIALS.push({
  name: "TERRAIN",
  defs: [
    { id: "mud_paint", name: "MUD", tool: "paint", kind: "mud", color: [0.42, 0.28, 0.18] },
    { id: "mud_erase", name: "CLEAR MUD", tool: "erase", kind: "mud", color: [0.5, 0.5, 0.5] }
  ]
});

let scene = null, getPos = null, getFacing = null, getSpawn = null, gm = null;
let building = false;
let buildOn = true;   // false in zones where building is off (Doom)
let paintMode = false;     // PAINT GRASS tool is on
let eraseMode = false;     // ERASE GRASS tool is on
let brushKind = "grass";   // "grass" or "mud": what the paint and erase tools work on
let grassWarned = false;   // shows the "too close" message once per stroke
let grassDown = false;     // finger or mouse is held down while painting
let editing = null;          // { piece, isNew, proxy } while one piece is being edited
let currentMode = "move";
let snapIndex = 2;           // 0 = 1 m steps, 1 = 0.1 m steps, 2 = smooth
let matIndex = 0;            // which material is selected in the menu
let menuOpen = false;
let send = null;             // sends a message to the server (given by game.js)
const pieces = [];           // every placed piece: { uid, id, x, y, z, q, sx, sy, sz, col }

// a unique id for each piece. Random, so two players can never make the same one
function newUid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
const types = {};            // piece id -> { def, master, order: [uid, ...] }

// would this mesh's box trap a person standing at "feet"? thin floors she can step onto are allowed
function overlapsStandingAt(m, feet) {
  if (!feet) return false;
  m.computeWorldMatrix(true);
  m.refreshBoundingInfo();
  const b = m.getBoundingInfo().boundingBox;
  const r = KEEP_CLEAR_RADIUS;
  return b.maximumWorld.x > feet.x - r && b.minimumWorld.x < feet.x + r &&
         b.maximumWorld.z > feet.z - r && b.minimumWorld.z < feet.z + r &&
         b.maximumWorld.y > feet.y + 0.3 && b.minimumWorld.y < feet.y + KEEP_CLEAR_HEIGHT;
}

// the lowest point of a mesh in the world (keeps pieces from sinking into the ground)
function lowestY(m) {
  m.computeWorldMatrix(true);
  m.refreshBoundingInfo();
  return m.getBoundingInfo().boundingBox.minimumWorld.y;
}

// ---------------------------------------------------------------
//  pieces: drawing (thin instances) and colliders
// ---------------------------------------------------------------
function makeBoxMaster(def) {
  const master = MeshBuilder.CreateBox("buildMaster_" + def.id,
    { width: def.size[0], height: def.size[1], depth: def.size[2] }, scene);
  const mat = new StandardMaterial("buildMat_" + def.id, scene);
  mat.diffuseColor = new Color3(def.color[0], def.color[1], def.color[2]);
  mat.specularColor = new Color3(0.05, 0.05, 0.05);
  master.material = mat;
  return master;
}

// sets the master mesh up for picking and thin instances
function setMaster(def, master) {
  master.name = "buildMaster_" + def.id;
  master.isPickable = true;
  master.thinInstanceEnablePicking = true;
  master.alwaysSelectAsActiveMesh = true;
  master.setEnabled(false);
  types[def.id].master = master;
  makeFadeLayers(types[def.id]);
  rebuild(def.id);
}

function makeTypes() {
  const loads = [];
  for (const def of CATALOG) {
    types[def.id] = { def, master: null, order: [], fade: null };
    if (def.model) loads.push(loadModel(def));
    else setMaster(def, makeBoxMaster(def));
  }
  return Promise.all(loads);   // loadModel catches its own errors, so this never fails
}

// A .glb with several parts can have parts that carry different vertex data (one has UVs or colours, another does not).
// Babylon refuses to merge those. This makes every part carry exactly position + normal + uv, so the merge always works.
function unifyAttributes(parts) {
  const KEEP = [VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.UVKind];
  for (const m of parts) {
    for (const kind of m.getVerticesDataKinds()) {
      if (!KEEP.includes(kind)) m.removeVerticesData(kind);   // colours, tangents, second UV set...
    }
    const pos = m.getVerticesData(VertexBuffer.PositionKind);
    if (!pos) continue;
    if (!m.isVerticesDataPresent(VertexBuffer.NormalKind)) {
      const nor = new Float32Array(pos.length);
      VertexData.ComputeNormals(pos, m.getIndices(), nor);
      m.setVerticesData(VertexBuffer.NormalKind, nor);
    }
    if (!m.isVerticesDataPresent(VertexBuffer.UVKind)) {
      m.setVerticesData(VertexBuffer.UVKind, new Float32Array((pos.length / 3) * 2));
    }
  }
}

// loads the .glb, scales it to fit the piece's size, and uses it as the master mesh
async function loadModel(def) {
  const url = def.model;
  const cut = url.lastIndexOf("/") + 1;
  try {
    const res = await SceneLoader.ImportMeshAsync("", url.slice(0, cut), url.slice(cut), scene);

    // merge all the parts into one mesh (thin instances need exactly one mesh)
    const parts = res.meshes.filter(m => m.getTotalVertices() > 0);
    if (parts.length === 0) throw new Error("no geometry in " + url);
    unifyAttributes(parts);   // so models with mixed vertex data (like the door) can still be merged
    const master = Mesh.MergeMeshes(parts, true, true, undefined, false, true);

    // remove the leftover loader nodes
    res.meshes.forEach(m => { if (m !== master && !m.isDisposed()) m.dispose(); });
    res.transformNodes.forEach(n => n.dispose());

    // keep the model's own size and proportions (no stretching to the catalog box),
    // and move its centre to (0,0,0)
    master.computeWorldMatrix(true);
    master.refreshBoundingInfo();
    const bb = master.getBoundingInfo().boundingBox;
    const ext = bb.extendSize.scale(2);
    // small things (windows, lamps, lights) are fitted to their real height; everything else is MODEL_SCALE x its file size.
    // One number for all three axes, so the shape is kept
    const k = def.small ? def.size[1] / ext.y : MODEL_SCALE;
    const ky = k * (def.stretchY || 1);     // extra height only (e.g. trees); width and depth stay the same
    master.scaling = new Vector3(k, ky, k);
    const lift = def.rootLift || 0;          // moves the model UP so its roots sit on the ground
    master.position = bb.center.multiply(master.scaling).negate().add(new Vector3(0, lift, 0));
    master.bakeCurrentTransformIntoVertices();
    // the piece is now this size, so placing and collisions use it
    def.size = [ext.x * k, ext.y * ky, ext.z * k];

    setMaster(def, master);
    console.log("build: loaded", url);
  } catch (err) {
    console.error("build: could not load", url, err);
    setMaster(def, makeBoxMaster(def));   // fall back to the box so nothing breaks
  }
}

function pieceMatrix(p) {
  return Matrix.Compose(new Vector3(p.sx, p.sy, p.sz), p.q, new Vector3(p.x, p.y, p.z));
}

// ---------------------------------------------------------------
//  DRAWING: only pieces near her are drawn, and the far ones fade out.
//  rebuild() just says "something changed". The real work is drawRefresh(), which runs from
//  updateBuildColliders every frame, but only does anything when she moved or a piece changed.
//  Near pieces go in the type's own master (opaque, tappable).
//  Pieces in the fade band go into FADE_STEPS copies of the master with see-through materials.
// ---------------------------------------------------------------
let drawDirty = true, drawTimer = 0, drawX = 1e9, drawZ = 1e9;

// a see-through copy of a material (sub-materials too, for models that have several)
function makeTranslucent(mat, a) {
  if (!mat) return;
  if (mat.subMaterials) { mat.subMaterials.forEach(m => makeTranslucent(m, a)); return; }
  mat.alpha = a;
  mat.transparencyMode = 2;       // ALPHABLEND. Models saved as "opaque" ignore alpha unless this is set
  mat.needDepthPrePass = true;    // so the pieces don't show through themselves
}

// FADE_STEPS copies of the master, each with its own see-through level
function makeFadeLayers(t) {
  t.fade = null;
  try {
    const layers = [];
    for (let k = 0; k < FADE_STEPS; k++) {
      const a = 1 - (k + 0.5) / FADE_STEPS;   // e.g. 0.88, 0.63, 0.38, 0.13 for 4 steps
      const m = t.master.clone("buildFade_" + t.def.id + "_" + k);
      if (!m) throw new Error("clone failed");
      m.makeGeometryUnique();   // a clone shares geometry, and with it the piece positions: give it its own
      m.material = t.master.material.clone("buildFadeMat_" + t.def.id + "_" + k, true);
      makeTranslucent(m.material, a);
      m.isPickable = false;                   // only the opaque master can be tapped
      m.thinInstanceEnablePicking = false;
      m.alwaysSelectAsActiveMesh = true;
      m.setEnabled(false);
      layers.push({ master: m, order: [] });
    }
    t.fade = layers;
  } catch (err) {
    console.warn("build: no fade for", t.def.id, err);   // pieces then just stay solid until DRAW_DISTANCE
  }
}

function matOf(p) {
  return p._m || (p._m = Float32Array.from(pieceMatrix(p).m));   // cached; readProxy clears it when the piece changes
}

// puts a list of pieces into one mesh (slot = a type, or one fade layer). Skips the upload when nothing changed.
function applyList(slot, list, force) {
  const mesh = slot.master;
  if (!mesh) return;
  if (list.length === 0) {
    if (slot.order.length || force) { slot.order = []; mesh.setEnabled(false); }
    return;
  }
  if (!force && list.length === slot.order.length && list.every((p, i) => p.uid === slot.order[i])) return;
  const buf = new Float32Array(list.length * 16);
  list.forEach((p, i) => buf.set(matOf(p), i * 16));
  slot.order = list.map(p => p.uid);   // the tap code reads this to know which piece was hit
  mesh.setEnabled(true);
  mesh.thinInstanceSetBuffer("matrix", buf, 16, false);
  mesh.thinInstanceRefreshBoundingInfo(true);
}

// redraws pieces of one type. (skipUid is not needed any more: a piece being edited is not in the grid)
function rebuild(typeId, skipUid) {
  drawDirty = true;
}

function drawRefresh(dt, px, pz) {
  if (!buildOn) return;
  drawTimer -= dt;
  const moved = (px - drawX) * (px - drawX) + (pz - drawZ) * (pz - drawZ) > DRAW_MOVE_MIN * DRAW_MOVE_MIN;
  if (!drawDirty && (drawTimer > 0 || !moved)) return;
  drawTimer = DRAW_EVERY;
  const force = drawDirty;
  drawDirty = false;
  drawX = px; drawZ = pz;

  const near = {}, band = {};
  for (const id in types) {
    near[id] = [];
    band[id] = [];
    for (let k = 0; k < FADE_STEPS; k++) band[id].push([]);
  }

  const reach = Math.ceil(DRAW_DISTANCE / CELL_SIZE);
  const cx = Math.floor(px / CELL_SIZE), cz = Math.floor(pz / CELL_SIZE);
  const far2 = DRAW_DISTANCE * DRAW_DISTANCE, start2 = DRAW_FADE_START * DRAW_FADE_START;
  const span = Math.max(0.001, DRAW_DISTANCE - DRAW_FADE_START);
  for (let i = -reach; i <= reach; i++) {
    for (let j = -reach; j <= reach; j++) {
      const set = grid.get((cx + i) + "," + (cz + j));
      if (!set) continue;
      for (const p of set) {
        const dx = p.x - px, dz = p.z - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= far2) continue;                       // too far: not drawn at all
        const t = types[p.id];
        if (!t || !t.master) continue;                  // model still loading: it redraws when it arrives
        if (d2 <= start2 || !t.fade) near[p.id].push(p);
        else {
          const k = Math.min(FADE_STEPS - 1, Math.floor((Math.sqrt(d2) - DRAW_FADE_START) / span * FADE_STEPS));
          band[p.id][k].push(p);
        }
      }
    }
  }

  for (const id in types) {
    const t = types[id];
    if (!t.master) continue;
    applyList(t, near[id], force);
    if (t.fade) t.fade.forEach((slot, k) => applyList(slot, band[id][k], force));
  }
}

function addCollider(p) {
  if (types[p.id].def.pass) return;      // pass pieces (trees) never block her
  const d = types[p.id].def.size;
  p.col = Physics.addBox(p.x, p.y, p.z, d[0] * p.sx / 2, d[1] * p.sy / 2, d[2] * p.sz / 2,
    p.q.x, p.q.y, p.q.z, p.q.w);
}

function dropCollider(p) {
  if (p.col) { Physics.removeBox(p.col); p.col = null; }
}

// ---------------------------------------------------------------
//  spatial grid: pieces are stored by the 10 m cell they sit in
// ---------------------------------------------------------------
const grid = new Map();      // "cx,cz" -> Set of pieces
const activePieces = new Set();
let colliderTimer = 0;

function cellKey(x, z) {
  return Math.floor(x / CELL_SIZE) + "," + Math.floor(z / CELL_SIZE);
}

function gridAdd(p) {
  const k = cellKey(p.x, p.z);
  if (!grid.has(k)) grid.set(k, new Set());
  grid.get(k).add(p);
  p.cellKey = k;
}

function gridRemove(p) {
  const set = grid.get(p.cellKey);
  if (set) {
    set.delete(p);
    if (set.size === 0) grid.delete(p.cellKey);
  }
  p.cellKey = null;
}

// every piece in the cells around a point, within ACTIVE_RADIUS
function piecesNear(x, z) {
  const found = [];
  const reach = Math.ceil(ACTIVE_RADIUS / CELL_SIZE);
  const cx = Math.floor(x / CELL_SIZE), cz = Math.floor(z / CELL_SIZE);
  const r2 = ACTIVE_RADIUS * ACTIVE_RADIUS;

  for (let i = -reach; i <= reach; i++) {
    for (let j = -reach; j <= reach; j++) {
      const set = grid.get((cx + i) + "," + (cz + j));
      if (!set) continue;
      for (const p of set) {
        const dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz < r2) found.push(p);
      }
    }
  }
  return found;
}

// gives colliders to pieces near her, takes them away from pieces that are far
function updateColliders(dt, px, pz) {
  if (!buildOn) return;
  colliderTimer -= dt;
  if (colliderTimer > 0) return;
  colliderTimer = CHECK_EVERY;

  const nowNear = new Set(piecesNear(px, pz));

  // pieces that just left the radius
  for (const p of activePieces) {
    if (!nowNear.has(p)) {
      dropCollider(p);
      activePieces.delete(p);
    }
  }
  // pieces that just came into the radius
  for (const p of nowNear) {
    if (!activePieces.has(p)) {
      addCollider(p);
      activePieces.add(p);
    }
  }
}
// ---------------------------------------------------------------
//  shared building: the server keeps the pieces, everyone sees the same ones
// ---------------------------------------------------------------
function pieceData(p) {
  return {
    uid: p.uid, id: p.id, x: p.x, y: p.y, z: p.z,
    q: [p.q.x, p.q.y, p.q.z, p.q.w], sx: p.sx, sy: p.sy, sz: p.sz,
    locked: !!p.locked, grp: p.grp || null
  };
}

function pieceFromData(d) {
  return {
    uid: d.uid, id: d.id, x: d.x, y: d.y, z: d.z,
    q: new Quaternion(d.q[0], d.q[1], d.q[2], d.q[3]),
    sx: d.sx, sy: d.sy, sz: d.sz, col: null,
    locked: !!d.locked, grp: d.grp || null
  };
}

// redraws one type, but keeps hiding the piece she is editing right now
function rebuildKeep(typeId) {
  const skip = editing && !editing.isNew && editing.piece.id === typeId ? editing.piece.uid : undefined;
  rebuild(typeId, skip);
}

// takes a piece out of the world (drawing, collider, grid, list) without redrawing
function removePiece(p) {
  dropCollider(p);
  activePieces.delete(p);
  if (p.cellKey) gridRemove(p);
  pieces.splice(pieces.indexOf(p), 1);
}

// the whole list from the server (sent when you join)
export function netLoadAll(list) {
  if (editing) finishEdit(false);
  while (pieces.length) removePiece(pieces[0]);
  for (const d of list) {
    if (!types[d.id]) continue;
    const p = pieceFromData(d);
    pieces.push(p);
    gridAdd(p);
  }
  Object.keys(types).forEach(id => rebuild(id));
  refreshUi();
  if (list.length === 0) uploadOldLocalSave();
}

// shared grass and mud: the whole field when you join (in batches), and what other players paint or erase
export function netPaintAll(msg) { (msg.kind === "mud" ? Mud : Grass).netLoadAll(msg); }
export function netPaint(msg) { (msg.kind === "mud" ? Mud : Grass).netOps(msg.ops); }

// another player placed or changed a piece
export function netSet(d) {
  if (!types[d.id]) return;
  const old = pieces.find(x => x.uid === d.uid);
  if (old) {
    if (old.locked) return;                            // submitted pieces can't change
    if (editing && (editing.piece === old || editing.kids.some(k => k.piece === old))) return;      // she is editing this one right now, her version wins
    removePiece(old);
  }
  const p = pieceFromData(d);
  pieces.push(p);
  gridAdd(p);
  rebuildKeep(p.id);
  refreshUi();
}

// another player deleted a piece
export function netDel(uid) {
  const p = pieces.find(x => x.uid === uid);
  if (!p) return;
  if (editing && editing.kids.some(k => k.piece === p)) {   // a group member vanished: stop moving it
    const k = editing.kids.find(x => x.piece === p);
    removeProxy(k.proxy);
    editing.kids = editing.kids.filter(x => x !== k);
  }
  if (editing && editing.piece === p) {              // it vanished while she was editing it
    gm.attachToMesh(null);
    removeProxy(editing.proxy);
    editing = null;
    window.cameraLocked = false;
    if (window.HUD) HUD.toast("SOMEONE DELETED THAT PIECE");
  }
  removePiece(p);
  rebuildKeep(p.id);
  refreshUi();
}

// pieces saved on this device before building was shared: if the server is empty, send them up once
function uploadOldLocalSave() {
  let data = [];
  try { data = JSON.parse(localStorage.getItem(SAVE_KEY)) || []; } catch (e) {}
  if (!data.length || !send) return;
  for (const d of data) {
    if (!types[d.id]) continue;
    const old = d.s || 1;
    const q = Array.isArray(d.q) ? d.q : (() => {
      const e = Quaternion.FromEulerAngles(0, d.rot || 0, 0);
      return [e.x, e.y, e.z, e.w];
    })();
    const piece = {
      uid: newUid(), id: d.id, x: d.x, y: d.y, z: d.z, q,
      sx: d.sx || old, sy: d.sy || old, sz: d.sz || old
    };
    send({ type: "build_set", piece });
    netSet(piece);
  }
  try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
}
// ---------------------------------------------------------------
//  editing one piece: a see-through copy ("proxy") carries the gizmo
// ---------------------------------------------------------------
// a copy of a piece's real model, with its own geometry, so it can be moved, scaled and highlighted on its own
function copyModelMesh(p, name) {
  const tp = types[p.id];
  if (!tp || !tp.master) return null;
  const m = new Mesh(name, scene);
  VertexData.ExtractFromMesh(tp.master).applyToMesh(m);
  m.material = tp.master.material;     // shared material: never disposed with the copy
  m.isPickable = false;
  m.position.set(p.x, p.y, p.z);
  m.rotationQuaternion = p.q.clone();
  m.scaling.set(p.sx, p.sy, p.sz);
  return m;
}

// the piece being moved: the real model. Only if the model has not loaded yet is a see-through box used
function makeProxy(p) {
  const real = copyModelMesh(p, "buildProxy");
  if (real) return real;
  const def = types[p.id].def;
  const m = MeshBuilder.CreateBox("buildProxy",
    { width: def.size[0], height: def.size[1], depth: def.size[2] }, scene);
  const mat = new StandardMaterial("buildProxyMat", scene);
  mat.diffuseColor = new Color3(0.2, 0.9, 0.5);
  mat.emissiveColor = new Color3(0.05, 0.3, 0.15);
  mat.alpha = 0.6;
  m.material = mat;
  m.isPickable = false;
  m.position.set(p.x, p.y, p.z);
  m.rotationQuaternion = p.q.clone();
  m.scaling.set(p.sx, p.sy, p.sz);
  return m;
}

function readProxy(p, m) {
  p._m = null;   // the piece changed, so its cached matrix is out of date
  p.x = m.position.x;
  p.y = m.position.y;
  p.z = m.position.z;
  p.q = m.rotationQuaternion.clone();
  p.q.normalize();
  const step = v => Math.round(v / SCALE_STEP) * SCALE_STEP;
  p.sx = step(m.scaling.x);
  p.sy = step(m.scaling.y);
  p.sz = step(m.scaling.z);
}

function readProxyWorld(p, m) {
  m.computeWorldMatrix(true);
  const s = new Vector3(), q = new Quaternion(), tr = new Vector3();
  m.getWorldMatrix().decompose(s, q, tr);
  p._m = null;
  p.x = tr.x; p.y = tr.y; p.z = tr.z;
  p.q = q.normalize();
  const step = v => Math.round(v / SCALE_STEP) * SCALE_STEP;
  p.sx = step(s.x); p.sy = step(s.y); p.sz = step(s.z);
}

function removeProxy(m) {
  if (m.material && m.material.name === "buildProxyMat") m.material.dispose();
  m.dispose();
}

// ---------------------------------------------------------------
//  highlight: every piece picked while parenting gets a glowing blue shell around its real model
// ---------------------------------------------------------------
const parentHi = new Map();   // uid -> highlight mesh
let pickMat = null;

function pickMaterial() {
  if (!pickMat) {
    pickMat = new StandardMaterial("buildPickMat", scene);
    pickMat.emissiveColor = new Color3(0.1, 0.75, 1);
    pickMat.disableLighting = true;
    pickMat.alpha = 0.4;
  }
  return pickMat;
}

function syncHighlights() {
  const want = new Set(parentMode ? parentSel : []);
  for (const [uid, hi] of parentHi) {
    if (!want.has(uid)) { hi.dispose(); parentHi.delete(uid); }
  }
  for (const uid of want) {
    if (parentHi.has(uid)) continue;
    const p = pieces.find(x => x.uid === uid);
    if (!p) continue;
    const hi = copyModelMesh(p, "buildPick");
    if (!hi) continue;
    hi.material = pickMaterial();
    hi.scaling.scaleInPlace(1.04);      // a little bigger, so the shell sits around the model
    parentHi.set(uid, hi);
  }
}

function clearHighlights() {
  for (const hi of parentHi.values()) hi.dispose();
  parentHi.clear();
}

// ---------------------------------------------------------------
//  parenting: pieces in the same group move together when one of them is edited.
//  A group is just a shared id (p.grp). Tap PARENT, tap the pieces, tap JOIN.
// ---------------------------------------------------------------
let parentMode = false;
const parentSel = new Set();      // uids picked while parenting
let parentBtn = null, unparentBtn = null;

// the pieces that move with p: its group, minus anything locked (locked pieces can't move)
function groupMembers(p) {
  if (!p.grp) return [p];
  return pieces.filter(x => x.grp === p.grp && (x === p || !x.locked));
}

function startEdit(p, isNew) {
  if (editing) return;
  const members = isNew ? [p] : groupMembers(p);
  if (!isNew) {
    for (const m of members) {
      dropCollider(m);
      activePieces.delete(m);
      gridRemove(m);          // hidden while it is edited
    }
    rebuild(p.id);
  }
  const proxy = makeProxy(p);
  const kids = [];
  for (const m of members) {
    if (m === p) continue;
    const kp = makeProxy(m);
    kp.setParent(proxy);      // moves with the main piece
    kids.push({ piece: m, proxy: kp });
  }
  editing = { piece: p, isNew, proxy, kids };
  gm.attachToMesh(proxy);
  setMode("move");
  refreshUi();
}

function finishEdit(commit, lock = false) {
  if (!editing) return false;
  const { piece: p, isNew, proxy, kids } = editing;
  if (commit) {
    // never place a piece on top of her or on top of the spawn point: she would get trapped inside it
    const all = [proxy, ...kids.map(k => k.proxy)];
    const blocked = all.some(m => overlapsStandingAt(m, getPos()) || (getSpawn && overlapsStandingAt(m, getSpawn())));
    if (blocked) {
      if (window.HUD) HUD.toast("TOO CLOSE TO YOU. MOVE IT AWAY");
      return false;
    }
  }
  gm.attachToMesh(null);
  if (commit) {
    readProxy(p, proxy);
    for (const k of kids) readProxyWorld(k.piece, k.proxy);
    if (lock) { p.locked = true; for (const k of kids) k.piece.locked = true; }
    if (isNew) pieces.push(p);
  }
  for (const k of kids) removeProxy(k.proxy);
  removeProxy(proxy);
  editing = null;
  window.cameraLocked = false;
  if (commit || !isNew) gridAdd(p);      // back in the grid; colliders come from updateColliders
  if (!isNew) for (const k of kids) gridAdd(k.piece);
  rebuild(p.id);
  if (commit) {
    for (const x of [p, ...kids.map(k => k.piece)]) {
      pendingUids.add(x.uid);
      if (send) send({ type: "build_set", piece: pieceData(x) });
    }
  }
  refreshUi();
  return true;
}

// PARENT: first press starts picking, second press joins the picked pieces
function parentPress() {
  if (editing) return;
  if (!parentMode) {
    parentMode = true;
    parentSel.clear();
    if (parentBtn) parentBtn.textContent = "JOIN";
    if (window.HUD) HUD.toast("TAP THE PIECES TO JOIN, THEN TAP JOIN");
    return;
  }
  joinSelected();
  parentMode = false;
  parentSel.clear();
  clearHighlights();
  if (parentBtn) parentBtn.textContent = "PARENT";
  refreshUi();
}

function joinSelected() {
  const list = [...parentSel].map(uid => pieces.find(x => x.uid === uid)).filter(p => p && !p.locked);
  if (list.length < 2) { if (window.HUD) HUD.toast("NOT JOINED. PICK 2 OR MORE PIECES"); return; }
  const grp = newUid();
  for (const p of list) {
    p._m = null;
    p.grp = grp;
    pendingUids.add(p.uid);
    if (send) send({ type: "build_set", piece: pieceData(p) });
  }
  if (window.HUD) HUD.toast("JOINED " + list.length + " PIECES");
}

// UNPARENT: the piece being edited leaves its group (the others stay together)
function unparentEdit() {
  if (!editing) { if (window.HUD) HUD.toast("TAP A PIECE FIRST"); return; }
  const p = editing.piece;
  if (!p.grp) { if (window.HUD) HUD.toast("THAT PIECE IS NOT JOINED"); return; }
  finishEdit(false);        // no move: just leave the group
  p._m = null;
  p.grp = null;
  pendingUids.add(p.uid);
  if (send) send({ type: "build_set", piece: pieceData(p) });
  if (window.HUD) HUD.toast("LEFT THE GROUP");
  refreshUi();
}

// SUBMIT asks first, because a submitted piece can't be changed
// the pieces SUBMIT would lock: everything pending, plus the piece in hand (if any)
function submitList() {
  const uids = new Set(pendingUids);
  if (editing) uids.add(editing.piece.uid);
  return [...uids].map(uid => pieces.find(x => x.uid === uid)).filter(p => p && !p.locked);
}

function askSubmit() {
  if (!confirmEl) return;
  const n = submitList().length;
  if (n === 0) { if (window.HUD) HUD.toast("NOTHING TO SUBMIT. PLACE A PIECE FIRST"); return; }
  confirmTitleEl.textContent = n === 1 ? "SUBMIT THIS PIECE?" : "SUBMIT " + n + " PIECES?";
  confirmEl.classList.add("on");
}

function hideConfirm() {
  if (confirmEl) confirmEl.classList.remove("on");
}

// locks everything pending. A piece still in hand is finished first; if it is blocked, nothing is submitted
function doSubmit() {
  hideConfirm();
  if (editing && !finishEdit(true)) return;
  for (const p of submitList()) {
    p.locked = true;
    if (send) send({ type: "build_set", piece: pieceData(p) });
  }
  pendingUids.clear();
  refreshUi();
}

function deleteEdit() {
  if (!editing) return;
  const { piece: p, isNew, proxy, kids } = editing;
  gm.attachToMesh(null);
  for (const k of kids) { removeProxy(k.proxy); gridAdd(k.piece); }   // the rest of the group stays where it was
  removeProxy(proxy);
  editing = null;
  window.cameraLocked = false;
  if (!isNew) {
    pieces.splice(pieces.indexOf(p), 1);
    if (send) send({ type: "build_del", uid: p.uid });
  }
  rebuild(p.id);
  refreshUi();
}

function placeNew(def) {
  if (!building) return;
  if (editing) finishEdit(false);
  const pos = getPos();
  const f = getFacing();
  const s = 1;
  const base = Math.round(pos.y * 10) / 10;
  const p = {
    uid: newUid(), id: def.id, sx: s, sy: s, sz: s,
    x: Math.round(pos.x + Math.sin(f) * PLACE_DISTANCE),
    y: base + def.size[1] * s / 2,
    z: Math.round(pos.z + Math.cos(f) * PLACE_DISTANCE),
    q: Quaternion.Identity(), col: null
  };
  startEdit(p, true);
}

// DUPLICATE: the piece being edited is placed where it is, and a copy of it
// appears right beside it (one piece-width along its own length), ready to move.
// Tap DUPLICATE again and again to build a long wall or a big floor.
function duplicateEdit() {
  if (!editing) return;
  const src = editing.piece;
  if (!finishEdit(true)) return;                         // the original stays where it is
  const def = types[src.id].def;
  const side = new Vector3(1, 0, 0);
  side.rotateByQuaternionToRef(src.q, side);   // which way is "along its length"
  const gap = def.size[0] * src.sx;            // one piece-width, so the copy sits end to end
  const copy = {
    uid: newUid(), id: src.id,
    x: src.x + side.x * gap,
    y: src.y + side.y * gap,
    z: src.z + side.z * gap,
    q: src.q.clone(), sx: src.sx, sy: src.sy, sz: src.sz, col: null
  };
  startEdit(copy, true);
  const low = lowestY(editing.proxy);          // never start under the ground
  if (low < 0) editing.proxy.position.y -= low;
  updateFoot();
}

// ---------------------------------------------------------------
//  gizmos (the draggable arrows, rings and boxes in the real world)
// ---------------------------------------------------------------
function setupGizmos() {
  gm = new GizmoManager(scene);
  gm.usePointerToAttachGizmos = false;
  gm.positionGizmoEnabled = true;
  gm.rotationGizmoEnabled = true;
  gm.scaleGizmoEnabled = true;

  const pg = gm.gizmos.positionGizmo;
  const rg = gm.gizmos.rotationGizmo;
  const sg = gm.gizmos.scaleGizmo;
  if (!pg || !rg || !sg) { console.warn("build: gizmos could not be created"); return; }

  pg.snapDistance = SNAPS[snapIndex].dist;
  pg.scaleRatio = GIZMO_SIZE;
  pg.updateGizmoRotationToMatchAttachedMesh = false;

  rg.snapDistance = ROT_STEP;
  rg.scaleRatio = GIZMO_SIZE;
  rg.updateGizmoRotationToMatchAttachedMesh = false;

  sg.snapDistance = SCALE_STEP;
  sg.scaleRatio = GIZMO_SIZE;

  [pg, rg, sg].forEach(g => {
    g.onDragStartObservable.add(() => { window.cameraLocked = true; });
    g.onDragEndObservable.add(() => { window.cameraLocked = false; });
  });

  let lowBefore = 0;
  sg.onDragStartObservable.add(() => {
    if (!editing) return;
    lowBefore = lowestY(editing.proxy);
  });
  sg.onDragEndObservable.add(() => {
    if (!editing) return;
    const sc = editing.proxy.scaling;
    const fix = v => Math.round(Math.min(SCALE_MAX, Math.max(SCALE_MIN, v)) / SCALE_STEP) * SCALE_STEP;
    sc.set(fix(sc.x), fix(sc.y), fix(sc.z));
    editing.proxy.position.y += lowBefore - lowestY(editing.proxy);
    updateFoot();
  });

  const keepAboveGround = () => {
    if (!editing) return;
    const low = lowestY(editing.proxy);
    if (low < 0) editing.proxy.position.y -= low;
    updateFoot();
  };
  pg.onDragEndObservable.add(keepAboveGround);
  rg.onDragEndObservable.add(keepAboveGround);

  gm.positionGizmoEnabled = false;
  gm.rotationGizmoEnabled = false;
  gm.scaleGizmoEnabled = false;

  // keep the info strip in step with the piece being edited (throttled)
  let lastFoot = 0;
  scene.onBeforeRenderObservable.add(() => {
    if (!editing) return;
    const now = performance.now();
    if (now - lastFoot < 150) return;
    lastFoot = now;
    updateFoot();
  });
}

function cycleSnap() {
  snapIndex = (snapIndex + 1) % SNAPS.length;
  const g = gm && gm.gizmos.positionGizmo;
  if (g) g.snapDistance = SNAPS[snapIndex].dist;
  refreshUi();
}

function setMode(mode) {
  currentMode = mode;
  gm.positionGizmoEnabled = mode === "move";
  gm.rotationGizmoEnabled = mode === "rotate";
  gm.scaleGizmoEnabled = mode === "scale";
  refreshUi();
}

// tap a placed piece to edit it
function setupTapping() {
  scene.onPointerObservable.add(info => {
    if (!building || editing || paintMode || eraseMode) return;
    if (info.type !== PointerEventTypes.POINTERTAP) return;
    const pick = scene.pick(scene.pointerX, scene.pointerY, m => m.name.indexOf("buildMaster_") === 0);
    if (!pick || !pick.hit || pick.thinInstanceIndex === undefined || pick.thinInstanceIndex < 0) return;
    for (const id in types) {
      const t = types[id];
      if (pick.pickedMesh !== t.master) continue;
      const uid = t.order[pick.thinInstanceIndex];
      const p = pieces.find(x => x.uid === uid);
      if (p) {
        if (p.locked) {
          if (window.HUD) HUD.toast("SUBMITTED. CAN'T BE CHANGED");
          return;
        }
        if (parentMode) {
          if (parentSel.has(uid)) parentSel.delete(uid); else parentSel.add(uid);
          syncHighlights();
          if (window.HUD) HUD.toast(parentSel.size + " SELECTED");
          return;
        }
        startEdit(p, false);
      }
      return;
    }
  });
}

// how far around her feet (in metres) grass is not allowed to start
const NO_GRASS_RADIUS = 2.5;

// the ground point under the finger, or null if it isn't a flat floor surface.
// walls are skipped, and so are the piece previews and the placed pieces
const GROUND_Y = 0;   // height of the endless ground (same number as GROUND_Y in game.js)
function groundPoint() {
  const pick = scene.pick(scene.pointerX, scene.pointerY, m =>
    m.isPickable && m.isEnabled() &&
    m.name !== "buildProxy" &&
    m.name.indexOf("buildMaster_") !== 0);

  if (pick && pick.hit) {
    // only surfaces that face upward count as floor
    const n = pick.getNormal(true, false);
    if (!n || n.y < 0.6) return null;
    return pick.pickedPoint;
  }

  // nothing pickable under the finger. The endless ground made in game.js is not pickable,
  // so aim at the flat ground itself: where the finger's ray crosses the ground height
  const ray = scene.createPickingRay(scene.pointerX, scene.pointerY, Matrix.Identity(), scene.activeCamera);
  if (ray.direction.y > -0.0001) return null;          // looking at the sky
  const t = (GROUND_Y - ray.origin.y) / ray.direction.y;
  if (t <= 0 || t > 300) return null;
  return ray.origin.add(ray.direction.scale(t));
}

// true if a point on the ground is inside the clear circle around her feet
function tooCloseToHer(p) {
  const feet = getPos();
  if (!feet) return false;
  const dx = p.x - feet.x, dz = p.z - feet.z;
  return dx * dx + dz * dz < NO_GRASS_RADIUS * NO_GRASS_RADIUS;
}
// drag to paint or erase grass or mud while the tool is on.
// the camera only locks when the press starts on a spot that can be painted
function setupGrassPaint() {
  scene.onPointerObservable.add(info => {
    if (!building || editing || !(paintMode || eraseMode)) return;
    const mud = brushKind === "mud";
    const t = info.type;
    // a second finger is turning the camera: end any stroke and do nothing
    if (window.multiTouch) {
      if (grassDown) (mud ? Mud.saveMud() : Grass.saveGrass());
      grassDown = false;
      window.cameraLocked = false;
      return;
    }
    if (t === PointerEventTypes.POINTERDOWN) {
      grassWarned = false;
      const p = groundPoint();
      const canPaint = !!p && (eraseMode || !tooCloseToHer(p));
      grassDown = canPaint;
      window.cameraLocked = canPaint;
      if (p && !canPaint && paintMode && window.HUD && !grassWarned) {
        HUD.toast("TOO CLOSE TO YOU. PAINT FARTHER AWAY");
        grassWarned = true;
      }
      return;
    }

    if (t === PointerEventTypes.POINTERUP) {
      if (grassDown) (mud ? Mud.saveMud() : Grass.saveGrass());
      grassDown = false;
      window.cameraLocked = false;
      return;
    }

    if (t !== PointerEventTypes.POINTERMOVE || !grassDown) return;
    const p = groundPoint();
    if (!p) return;

    if (paintMode) {
      if (tooCloseToHer(p)) return;
      if (mud) Mud.paintMud(p.x, p.y, p.z);
      else Grass.paintAt(p.x, p.y, p.z, (x, z) => tooCloseToHer({ x, z }));
    } else {
      if (mud) Mud.eraseMud(p.x, p.y, p.z);
      else Grass.eraseAt(p.x, p.y, p.z);
    }
  });
}

// ---------------------------------------------------------------
//  grass brush cursor: a soft ring on the ground that follows the finger or mouse
// ---------------------------------------------------------------
const CURSOR_COLORS = {
  paint: [0.45, 0.95, 0.35],    // green while painting
  erase: [0.95, 0.95, 0.95],    // white while erasing
  blocked: [1.0, 0.35, 0.3],     // red when too close to her
  mud: [0.55, 0.38, 0.22],      // brown while painting mud
};
let cursorMesh = null;
const cursorMats = {};
let cursorState = "";
let cursorLast = 0;

// a soft disc: bright in the middle, fading out at the edge
function makeSoftTexture(rgb) {
  const size = 128;
  const dt = new DynamicTexture("softCursor", size, scene, false);
  dt.hasAlpha = true;
  const ctx = dt.getContext();
  const c = rgb.map(v => Math.round(v * 255));
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0.0,  `rgba(${c[0]},${c[1]},${c[2]},0.45)`);
  g.addColorStop(0.7,  `rgba(${c[0]},${c[1]},${c[2]},0.35)`);
  g.addColorStop(0.9,  `rgba(${c[0]},${c[1]},${c[2]},0.18)`);
  g.addColorStop(1.0,  `rgba(${c[0]},${c[1]},${c[2]},0.0)`);
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  dt.update();
  return dt;
}

function makeCursorMat(rgb) {
  const m = new StandardMaterial("cursorMat", scene);
  const dt = makeSoftTexture(rgb);
  m.disableLighting = true;
  m.emissiveTexture = dt;
  m.emissiveColor = new Color3(1, 1, 1);
  m.diffuseColor = new Color3(0, 0, 0);
  m.opacityTexture = dt;
  m.backFaceCulling = false;
  m.disableDepthWrite = true;
  return m;
}

function setupBrushCursor() {
  cursorMats.paint = makeCursorMat(CURSOR_COLORS.paint);
  cursorMats.erase = makeCursorMat(CURSOR_COLORS.erase);
  cursorMats.blocked = makeCursorMat(CURSOR_COLORS.blocked);
  cursorMats.mud = makeCursorMat(CURSOR_COLORS.mud);

  cursorMesh = MeshBuilder.CreateDisc("grassCursor",
    { radius: Grass.BRUSH_RADIUS, tessellation: 40 }, scene);
  cursorMesh.rotation.x = Math.PI / 2;   // lay the disc flat on the ground
  cursorMesh.isPickable = false;
  cursorMesh.material = cursorMats.paint;
  cursorMesh.setEnabled(false);

  scene.onBeforeRenderObservable.add(updateBrushCursor);
}

// runs every frame, but only picks the ground about 30 times a second
function updateBrushCursor() {
  if (!cursorMesh) return;
  const on = building && !editing && !menuOpen && (paintMode || eraseMode);
  if (!on) {
    cursorMesh.setEnabled(false);
    return;
  }

  const now = performance.now();
  if (now - cursorLast < 30) return;
  cursorLast = now;

  const p = groundPoint();
  if (!p) {
    cursorMesh.setEnabled(false);
    return;
  }

  cursorMesh.position.set(p.x, p.y + 0.03, p.z);   // slightly above the ground so it doesn't flicker

  let state = paintMode ? (brushKind === "mud" ? "mud" : "paint") : "erase";
  if (paintMode && tooCloseToHer(p)) state = "blocked";
  if (state !== cursorState) {
    cursorMesh.material = cursorMats[state];
    cursorState = state;
  }
  cursorMesh.setEnabled(true);
}
// switches the paint or erase tool on or off for grass or mud.
// tapping the same tool for the same kind again turns it off
function setPaint(which, kind = "grass") {
  if (editing) finishEdit(false);
  const wasOn = (which === "paint" ? paintMode : eraseMode) && brushKind === kind;
  paintMode = which === "paint" && !wasOn;
  eraseMode = which === "erase" && !wasOn;
  brushKind = kind;
  if (window.HUD && (paintMode || eraseMode)) {
    const what = kind === "mud" ? "MUD" : "GRASS";
    HUD.toast(paintMode ? "DRAG ON THE GROUND TO PAINT " + what : "DRAG OVER " + what + " TO ERASE");
  }
  refreshUi();
}
// ---------------------------------------------------------------
//  build UI: menu button -> one big panel (materials | types), tools bar at the bottom
// ---------------------------------------------------------------
const CSS = `
#bdRoot{position:absolute;top:0;left:0;right:0;bottom:0;z-index:15;pointer-events:none;font-family:'Orbitron',sans-serif}
#bdOpen{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);pointer-events:auto}
#bdRoot.building #bdOpen{display:none}

#bdMenu{position:absolute;top:0;left:0;width:40px;height:40px;padding:0;display:none;flex-direction:column;align-items:center;justify-content:center;gap:5px;box-sizing:border-box;border:1px solid #1fb6ef;background:rgba(6,12,22,.94);cursor:pointer;pointer-events:auto;touch-action:manipulation}
#bdMenu span{display:block;width:18px;height:2px;background:#7fdcff}
#bdRoot.building #bdMenu{display:flex}
#bdMenu.on{background:#1f6fd0}
#bdMenu.on span{background:#fff}

#bdBig{position:absolute;top:0;left:40px;right:0;bottom:var(--bd-bottom,34%);display:none;grid-template-columns:130px 1fr;grid-template-rows:minmax(0,1fr);box-sizing:border-box;background:rgba(10,18,32,.95);border:1px solid #1fb6ef;color:#cfeeff;pointer-events:auto}
#bdRoot.building.menu #bdBig{display:grid}
.bd-lcol{display:flex;flex-direction:column;min-height:0;border-right:1px solid rgba(31,182,239,.35)}
.bd-rcol{display:flex;flex-direction:column;min-height:0;min-width:0}
.bd-h{font-size:10px;letter-spacing:.2em;color:#7fdcff;padding:8px 10px;border-bottom:1px solid rgba(31,182,239,.35);flex:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bd-mlist{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:6px;padding:8px}
.bd-mat{flex:none;display:flex;align-items:center;gap:8px;padding:9px 8px;border:1px solid rgba(31,182,239,.4);background:rgba(31,111,208,.1);font-size:10px;letter-spacing:.06em;color:#cfeeff;cursor:pointer}
.bd-mat.sel{background:#1f6fd0;border-color:#1f6fd0;color:#fff}
.bd-sw{flex:none;width:12px;height:12px;border:1px solid rgba(255,255,255,.5)}
.bd-tgrid{flex:1;min-height:0;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:8px;padding:8px;align-content:start}
.bd-tile{aspect-ratio:1/1;box-sizing:border-box;border:1px solid rgba(31,182,239,.5);background:rgba(31,111,208,.12);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:10px;color:#fff;cursor:pointer;padding:4px;text-align:center;overflow:hidden;touch-action:manipulation}
.bd-tile small{font-size:8px;color:#8fb7d6;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bd-tile.sel{background:#1f6fd0;border-color:#5ec8ff}
.bd-sub{flex:none;padding:6px 8px;font-size:9px;color:#8fb7d6;border-top:1px solid rgba(31,182,239,.35)}

#bdRight{position:absolute;left:0;right:0;bottom:0;display:none;flex-direction:column;gap:6px;padding:6px 8px calc(8px + env(safe-area-inset-bottom,0px));box-sizing:border-box;background:rgba(6,12,22,.94);border-top:1px solid #1fb6ef;color:#cfeeff;pointer-events:auto}
#bdRoot.building #bdRight{display:flex}
.bd-head{display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;flex:none}
.bd-list{display:flex;flex-direction:row;gap:6px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;touch-action:pan-x;overscroll-behavior-x:contain}
.bd-list::-webkit-scrollbar{display:none}
.bd-mrow{flex:1;min-height:0;display:flex;flex-direction:row}
.bd-mlist{overflow-x:hidden}
.bd-mlist>*{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bd-vtrack{position:relative;flex:none;width:22px;margin:8px 6px 8px 0;box-sizing:border-box;border:1px solid rgba(31,182,239,.5);background:rgba(31,111,208,.1);touch-action:none}
.bd-vtrack.idle .bd-vknob{opacity:.25;cursor:default}
.bd-vknob{position:absolute;left:0;right:0;top:0;height:36px;box-sizing:border-box;background:#1f6fd0;border:1px solid #5ec8ff;cursor:grab;touch-action:none}
.bd-vknob.drag{background:#2b86f0;cursor:grabbing}
.bd-list>:first-child{margin-left:auto}
.bd-list>:last-child{margin-right:auto}
.bd-tool,.bd-btn{box-sizing:border-box;border:1px solid rgba(31,182,239,.5);background:transparent;color:#cfeeff;font:inherit;font-size:10px;letter-spacing:.06em;cursor:pointer;touch-action:manipulation}
.bd-btn{flex:none;height:26px;padding:0 14px;background:rgba(31,111,208,.15)}
.bd-tool{flex:none;height:40px;padding:0 16px;white-space:nowrap}
.bd-tool.on,.bd-btn.on{background:#1f6fd0;border-color:#1f6fd0;color:#fff}
.bd-tool.red{border-color:rgba(255,110,110,.7);color:#ff8a8a}
.bd-tool.green{border-color:rgba(125,255,176,.8);color:#7dffb0}
.bd-tool:disabled{opacity:.35;cursor:default}
.bd-foot{display:flex;gap:12px;flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;font-size:9px}
.bd-foot .lbl{color:#7fdcff;letter-spacing:.1em}
.bd-foot .dim{color:#8fb7d6}
.bd-track{position:relative;flex:none;height:22px;box-sizing:border-box;border:1px solid rgba(31,182,239,.5);background:rgba(31,111,208,.1);touch-action:none}
.bd-knob{position:absolute;left:0;top:0;bottom:0;box-sizing:border-box;background:#1f6fd0;border:1px solid #5ec8ff;cursor:grab;touch-action:none}
.bd-track.idle .bd-knob{opacity:.25;cursor:default}
.bd-knob.drag{background:#2b86f0;cursor:grabbing}
.bd-thumb{width:100%;height:70%;object-fit:contain;flex:none;pointer-events:none}
.bd-thumb{transition:opacity .25s}
.bd-tile.bd-skel{background:linear-gradient(90deg,rgba(31,111,208,.12) 25%,rgba(127,220,255,.3) 50%,rgba(31,111,208,.12) 75%);background-size:200% 100%;animation:bdShimmer 1.2s linear infinite}
@keyframes bdShimmer{from{background-position:200% 0}to{background-position:-200% 0}}
.bd-confirm{position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.55);pointer-events:auto;z-index:30}
.bd-confirm.on{display:flex}
.bd-cbox{width:min(300px,86%);box-sizing:border-box;padding:16px;background:rgba(10,18,32,.97);border:1px solid #1fb6ef;display:flex;flex-direction:column;gap:12px;text-align:center}
.bd-ctext{font-size:12px;letter-spacing:.12em;color:#7fdcff}
.bd-csub{font-size:10px;color:#8fb7d6;line-height:1.5}
.bd-crow{display:flex;gap:8px;justify-content:center}
`;

let root = null, openBtn = null, menuBtn = null, countEl = null;
let matListEl = null, tgridEl = null, rhEl = null;
let snapBtn = null, dupBtn = null, deleteBtn = null, cancelBtn = null, doneBtn = null, submitBtn = null;
let confirmEl = null, confirmTitleEl = null;
let pendingUids = new Set();   // pieces she placed or changed since her last SUBMIT (locked together by SUBMIT)
let paintBtn = null, eraseBtn = null;
let scrollSync = null;
let lScrollSync = null;
const modeBtns = {};
const tileEls = {};
let footName = null, footPos = null, footScl = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// buttons react on pointerdown and stop the press reaching the game underneath
function btn(text, cls, onPress) {
  const b = el("button", cls, text);
  b.addEventListener("pointerdown", e => { e.preventDefault(); e.stopPropagation(); if (!b.disabled) onPress(b); });
  return b;
}

// a plain element that reacts on pointerdown
function press(node, onPress) {
  node.addEventListener("pointerdown", e => { e.preventDefault(); e.stopPropagation(); onPress(); });
  return node;
}

// a tool button for the sideways-scrolling bar: it fires on release, and only if the finger did not slide,
// so swiping the row never triggers a tool by accident
function tbtn(text, cls, onPress) {
  const b = el("button", cls, text);
  let sx = 0, sy = 0, down = false;
  b.addEventListener("pointerdown", e => { e.stopPropagation(); sx = e.clientX; sy = e.clientY; down = true; });
  b.addEventListener("pointerup", e => {
    e.stopPropagation();
    if (down && !b.disabled && Math.abs(e.clientX - sx) < 10 && Math.abs(e.clientY - sy) < 10) onPress(b);
    down = false;
  });
  b.addEventListener("pointercancel", () => { down = false; });
  return b;
}

// keeps the bar from sitting on top of the joystick (only when the joystick is a small, visible knob)
function avoidStick(bar) {
  const j = document.getElementById("joystick");
  let left = 0;
  if (j && bar.offsetHeight) {
    const r = j.getBoundingClientRect();
    if (r.width > 0 && r.width < 260 && r.bottom > window.innerHeight - bar.offsetHeight) left = Math.ceil(r.right + 8);
  }
  bar.style.left = left + "px";
  bar.style.right = left + "px";
}

// a vertical scroll bar beside the materials list: drag the knob (or tap the track) to scroll up and down.
// Returns a function that re-measures it.
function makeVScrollKnob(row, scroller) {
  const track = el("div", "bd-vtrack");
  const knob = el("div", "bd-vknob");
  track.appendChild(knob);
  row.appendChild(track);

  const maxScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  function sync() {
    const th = track.clientHeight, sh = scroller.scrollHeight, ch = scroller.clientHeight;
    if (!th || !sh) return;
    const h = Math.min(th, Math.max(36, th * ch / sh));
    const max = maxScroll();
    track.classList.toggle("idle", max <= 0);
    knob.style.height = h + "px";
    knob.style.transform = "translateY(" + (max > 0 ? scroller.scrollTop / max * (th - h) : 0) + "px)";
  }
  function scrollToY(clientY, grab) {
    const r = track.getBoundingClientRect(), h = knob.offsetHeight, range = r.height - h;
    if (range <= 0) return;
    const y = Math.min(range, Math.max(0, clientY - r.top - grab));
    scroller.scrollTop = y / range * maxScroll();
  }

  let dragging = false, grab = 0;
  knob.addEventListener("pointerdown", e => {
    e.preventDefault(); e.stopPropagation();
    dragging = true; grab = e.clientY - knob.getBoundingClientRect().top;
    knob.setPointerCapture(e.pointerId); knob.classList.add("drag");
  });
  knob.addEventListener("pointermove", e => { if (dragging) scrollToY(e.clientY, grab); });
  const stop = () => { dragging = false; knob.classList.remove("drag"); };
  knob.addEventListener("pointerup", stop);
  knob.addEventListener("pointercancel", stop);
  track.addEventListener("pointerdown", e => {
    if (e.target !== track) return;
    e.preventDefault(); e.stopPropagation();
    scrollToY(e.clientY, knob.offsetHeight / 2);
  });

  scroller.addEventListener("scroll", sync);
  window.addEventListener("resize", sync);
  if (window.ResizeObserver) { const ro = new ResizeObserver(sync); ro.observe(scroller); ro.observe(track); }
  return sync;
}

// a scroll bar under the tools: drag the knob (or tap the track) to slide the row left and right.
// Returns a function that re-measures it (call it when the bar shows up or the size changes).
function makeScrollKnob(bar, scroller) {
  const track = el("div", "bd-track");
  const knob = el("div", "bd-knob");
  track.appendChild(knob);
  bar.appendChild(track);

  const maxScroll = () => Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  function sync() {
    avoidStick(bar);
    const tw = track.clientWidth, sw = scroller.scrollWidth, cw = scroller.clientWidth;
    if (!tw || !sw) return;
    const w = Math.min(tw, Math.max(44, tw * cw / sw));
    const max = maxScroll();
    track.classList.toggle("idle", max <= 0);
    knob.style.width = w + "px";
    knob.style.transform = "translateX(" + (max > 0 ? scroller.scrollLeft / max * (tw - w) : 0) + "px)";
  }
  function scrollToX(clientX, grab) {            // grab = where inside the knob the finger holds it
    const r = track.getBoundingClientRect(), w = knob.offsetWidth, range = r.width - w;
    if (range <= 0) return;
    const x = Math.min(range, Math.max(0, clientX - r.left - grab));
    scroller.scrollLeft = x / range * maxScroll();
  }

  let dragging = false, grab = 0;
  knob.addEventListener("pointerdown", e => {
    e.preventDefault(); e.stopPropagation();
    dragging = true; grab = e.clientX - knob.getBoundingClientRect().left;
    knob.setPointerCapture(e.pointerId); knob.classList.add("drag");
  });
  knob.addEventListener("pointermove", e => { if (dragging) scrollToX(e.clientX, grab); });
  const stop = () => { dragging = false; knob.classList.remove("drag"); };
  knob.addEventListener("pointerup", stop);
  knob.addEventListener("pointercancel", stop);
  track.addEventListener("pointerdown", e => {
    if (e.target !== track) return;
    e.preventDefault(); e.stopPropagation();
    scrollToX(e.clientX, knob.offsetWidth / 2);
  });

  scroller.addEventListener("scroll", sync);
  window.addEventListener("resize", sync);
  if (window.ResizeObserver) { const ro = new ResizeObserver(sync); ro.observe(scroller); ro.observe(track); }
  return sync;
}

function fmtSize(def) {
  if (def.tool) return "TOOL · DRAG TO USE";
  const f = v => String(Math.round(v * 100) / 100);
  return f(def.size[0]) + " x " + f(def.size[1]) + " x " + f(def.size[2]) + " m";
}

// draws the material list (left) and the types of the selected material (right)
function renderMenu() {
  matListEl.innerHTML = "";
  MATERIALS.forEach((m, i) => {
    const row = el("div", "bd-mat" + (i === matIndex ? " sel" : ""));
    const sw = el("span", "bd-sw");
    const c = m.defs[0].color;
    sw.style.background = "rgb(" + c.map(v => Math.round(v * 255)).join(",") + ")";
    row.appendChild(sw);
    row.appendChild(el("span", "", m.name));
    press(row, () => { matIndex = i; renderMenu(); });
    matListEl.appendChild(row);
  });

  const m = MATERIALS[matIndex];
  rhEl.textContent = m.name + " · " + m.defs.length + (m.defs.length === 1 ? " TYPE" : " TYPES");
  tgridEl.innerHTML = "";
  for (const k in tileEls) delete tileEls[k];
  m.defs.forEach(def => {
    const tile = el("div", "bd-tile");
  if (def.thumb) {
    tile.classList.add("bd-skel");               // shimmer until the picture is ready
    const img = el("img", "bd-thumb");
    img.crossOrigin = "anonymous";               // lets the service worker save the picture
    img.style.opacity = "0";
    img.alt = def.name;
    img.onload = () => { img.style.opacity = "1"; tile.classList.remove("bd-skel"); };
    img.onerror = () => {                        // picture missing: show the name instead of shimmering forever
      img.remove();
      tile.classList.remove("bd-skel");
      tile.insertBefore(el("span", "", def.name), tile.firstChild);
    };
    img.src = def.thumb;
    tile.appendChild(img);
  } else {
    tile.appendChild(el("span", "", def.name));
  }
    tile.appendChild(el("small", "", fmtSize(def)));
    const on = !!def.tool && (def.tool === "paint" ? paintMode : eraseMode) && brushKind === def.kind;
    if (on) tile.classList.add("sel");
    press(tile, () => {
      if (def.tool) {
        setPaint(def.tool, def.kind);   // turns the tool on or off
        setMenu(false);
        return;
      }
      selectTile(def.id);
      placeNew(def);
      setMenu(false);                // close the panel so you can see the piece in the world
    });
    tileEls[def.id] = tile;
    tgridEl.appendChild(tile);
  });
}

function setMenu(open) {
  menuOpen = open;
  if (!root) return;
  root.classList.toggle("menu", menuOpen);
  menuBtn.classList.toggle("on", menuOpen);
  if (open) renderMenu();
}

function buildUi() {
  const style = el("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  root = el("div"); root.id = "bdRoot";

  openBtn = btn("BUILD", "bd-btn", () => enterBuild());
  openBtn.id = "bdOpen";
  root.appendChild(openBtn);

  // menu button (three lines): opens and closes the big panel
  menuBtn = btn("", "", () => setMenu(!menuOpen));
  menuBtn.id = "bdMenu";
  for (let i = 0; i < 3; i++) menuBtn.appendChild(el("span"));
  root.appendChild(menuBtn);

  // BIG panel, split in two: materials (left) | types of the selected material (right)
  const big = el("div"); big.id = "bdBig";

  const lcol = el("div", "bd-lcol");
  lcol.appendChild(el("div", "bd-h", "MATERIALS"));
  matListEl = el("div", "bd-mlist");
  const mrow = el("div", "bd-mrow");
  mrow.appendChild(matListEl);
  lScrollSync = makeVScrollKnob(mrow, matListEl);   // scroll bar on the left, like the one under the tools
  lcol.appendChild(mrow);
  countEl = el("div", "bd-sub", "0 PLACED");
  lcol.appendChild(countEl);
  big.appendChild(lcol);

  const rcol = el("div", "bd-rcol");
  rhEl = el("div", "bd-h", "TYPES");
  rcol.appendChild(rhEl);
  tgridEl = el("div", "bd-tgrid");
  rcol.appendChild(tgridEl);
  big.appendChild(rcol);

  root.appendChild(big);

  // BOTTOM bar: EXIT and the selected piece's readout on top, the tools in one row that scrolls sideways,
  // and a draggable scroll knob under the row (handy on mobile when the list is long)
  const right = el("div"); right.id = "bdRight";
  const rhead = el("div", "bd-head");
  // EXIT works on click (not pointerdown): the panel hides after the tap, so the tap can't fall through to the shop + button
  const exitBtn = el("button", "bd-btn", "EXIT");
  exitBtn.addEventListener("pointerdown", e => { e.preventDefault(); e.stopPropagation(); });
  exitBtn.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); exitBuild();
      paintMode = false;
      eraseMode = false;
  });
  rhead.appendChild(exitBtn);

  const foot = el("div", "bd-foot");
  footName = el("span", "lbl", "NOTHING SELECTED");
  footPos = el("span", "dim", "");
  footScl = el("span", "dim", "");
  foot.appendChild(footName);
  foot.appendChild(footPos);
  foot.appendChild(footScl);
  rhead.appendChild(foot);
  right.appendChild(rhead);

  const tools = el("div", "bd-list");
  modeBtns.move = tbtn("MOVE", "bd-tool", () => setMode("move"));
  modeBtns.rotate = tbtn("ROTATE", "bd-tool", () => setMode("rotate"));
  modeBtns.scale = tbtn("SCALE", "bd-tool", () => setMode("scale"));
  dupBtn = tbtn("DUPLICATE", "bd-tool", () => duplicateEdit());
  snapBtn = tbtn(SNAPS[snapIndex].label, "bd-tool", () => cycleSnap());
  deleteBtn = tbtn("DELETE", "bd-tool red", () => deleteEdit());
  cancelBtn = tbtn("CANCEL", "bd-tool red", () => finishEdit(false));
  doneBtn = tbtn("DONE", "bd-tool green", () => finishEdit(true));
  submitBtn = tbtn("SUBMIT", "bd-tool green", () => askSubmit());
  parentBtn = tbtn("PARENT", "bd-tool", () => parentPress());
  unparentBtn = tbtn("UNPARENT", "bd-tool red", () => unparentEdit());
  paintBtn = tbtn("PAINT GRASS", "bd-tool", () => setPaint("paint"));
  eraseBtn = tbtn("ERASE GRASS", "bd-tool", () => setPaint("erase"));
  [modeBtns.move, modeBtns.rotate, modeBtns.scale, dupBtn, snapBtn, deleteBtn, cancelBtn, doneBtn, submitBtn, parentBtn, unparentBtn, paintBtn, eraseBtn]
    .forEach(b => tools.appendChild(b));
  right.appendChild(tools);
  scrollSync = makeScrollKnob(right, tools);

  // SUBMIT asks first, because a submitted piece can't be changed
  confirmEl = el("div", "bd-confirm");
  const cbox = el("div", "bd-cbox");
  confirmTitleEl = el("div", "bd-ctext", "SUBMIT THIS PIECE?");
  cbox.appendChild(confirmTitleEl);
  cbox.appendChild(el("div", "bd-csub", "Once submitted it can't be moved, changed or deleted."));
  const crow = el("div", "bd-crow");
  crow.appendChild(btn("KEEP EDITING", "bd-tool", () => hideConfirm()));
  crow.appendChild(btn("SUBMIT", "bd-tool green", () => doSubmit()));
  cbox.appendChild(crow);
  confirmEl.appendChild(cbox);
  root.appendChild(confirmEl);
  root.appendChild(right);
  document.getElementById("game").appendChild(root);

  renderMenu();
}

function selectTile(id) {
  for (const k in tileEls) tileEls[k].classList.toggle("sel", k === id);
}

function updateFoot() {
  if (!footName) return;
  if (editing) {
    const m = editing.proxy;
    footName.textContent = types[editing.piece.id].def.name;
    footPos.textContent = "X " + m.position.x.toFixed(1) + " · Y " + m.position.y.toFixed(1) + " · Z " + m.position.z.toFixed(1);
    footScl.textContent = "SCALE " + m.scaling.x.toFixed(2) + " x " + m.scaling.y.toFixed(2) + " x " + m.scaling.z.toFixed(2);
  } else {
    footName.textContent = "NOTHING SELECTED";
    footPos.textContent = "";
    footScl.textContent = "";
  }
}

function refreshUi() {
  if (!root) return;
  root.classList.toggle("building", building);
  countEl.textContent = pieces.length + " PLACED";
  for (const k in modeBtns) {
    modeBtns[k].classList.toggle("on", k === currentMode);
    modeBtns[k].disabled = !editing;
  }
  snapBtn.textContent = SNAPS[snapIndex].label;
  dupBtn.disabled = !editing;
  deleteBtn.disabled = !editing;
  cancelBtn.disabled = !editing;
  doneBtn.disabled = !editing;
  if (!editing) for (const k in tileEls) tileEls[k].classList.toggle("sel", false);
  updateFoot();
  if (scrollSync) scrollSync();
  if (lScrollSync) lScrollSync();

  if (paintBtn) {
  paintBtn.classList.toggle("on", paintMode);
  eraseBtn.classList.toggle("on", eraseMode);
}
}

function enterBuild() {
  if (building) return;
  building = true;
  scene.attachControl();
  refreshUi();
}

function exitBuild() {
  if (editing) finishEdit(false);
  building = false;
  setMenu(false);
  scene.detachControl();
  window.cameraLocked = false;
  refreshUi();
}

// ---------------------------------------------------------------
//  start everything (called once from game.js)
// ---------------------------------------------------------------
// building can be switched off for a zone (for example a battle planet):
// the build buttons and every placed piece disappear, and their colliders are removed.
// Switching it back on brings everything back.
export function setBuildEnabled(on) {
  if (!scene) return;
  buildOn = on;
  if (!on && building) exitBuild();
  if (root) root.style.display = on ? "" : "none";
  Grass.setGrassVisible(on);
  Mud.setMudVisible(on);
  if (!on) {
    for (const p of activePieces) dropCollider(p);
    activePieces.clear();
  }
  for (const id in types) {
    if (on) rebuild(id);
    else if (types[id].master) {
      types[id].master.setEnabled(false);
      types[id].order = [];
      if (types[id].fade) types[id].fade.forEach(sl => { sl.master.setEnabled(false); sl.order = []; });
    }
  }
}

export function leaveBuild() {
  if (building) exitBuild();
}

export function initBuild(sceneArg, opts) {
  if (scene) return;
  scene = sceneArg;
  getPos = opts.getPos;
  getFacing = opts.getFacing;
  getSpawn = opts.getSpawn || null;
  send = opts.send || null;
  const modelsReady = makeTypes();   // game.js waits for this behind the loading bar
  setupGizmos();
  setupTapping();
  buildUi();
  refreshUi();                // the pieces arrive from the server (see netLoadAll)
  Grass.initGrass(scene, send);   // grass and mud are shared through the server, like the pieces
  Mud.initMud(scene, send);
  setupGrassPaint();
  setupBrushCursor();
  return modelsReady;
}
export function updateBuildColliders(dt, px, pz) {
  if (!scene) return;
  updateColliders(dt, px, pz);
  drawRefresh(dt, px, pz);
}