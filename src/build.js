// src/build.js
// Build mode. A menu button (three lines) opens one big panel split in two:
// materials on the left, the types of the selected material on the right.
// A tools bar (including scale) sits at the bottom and scrolls sideways. The middle stays open so you can see the world.
// Placing and editing happens in the real world with gizmos.
import { Frustum } from "@babylonjs/core";
import {
  MeshBuilder, StandardMaterial, Color3, Matrix, Quaternion, Vector3,
  GizmoManager, PointerEventTypes, DynamicTexture, SceneLoader, Mesh, VertexBuffer, VertexData, Color4, Scene, ArcRotateCamera, Viewport, Texture
} from "@babylonjs/core";
import "@babylonjs/loaders/glTF";   // lets Babylon read .glb files
import { vnoise } from "./biome.js";
import * as Physics from "./physics.js";
import * as Grass from "./grass.js";
import * as Mud from "./mud.js";
import { ASSET_BASE } from "./config.js";
// ---- numbers you can change ----
const ROT_STEP = Math.PI / 12;     // rotate in steps of 15 degrees
const SCALE_MIN = 0.0001;          // smallest size on any side
const SCALE_MAX = 2;               // biggest size on any side
const SCALE_STEP = 0.0001;          // scale moves in steps of this much
const GIZMO_SIZE = 2;            // bigger arrows are easier to grab with a finger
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
  // OTHERS: the one pre-built asset kept
  { id: "tree_1", cat: "OTHERS", name: "TREE", pack: "Nature set", size: [5.25, 12.2, 5.25], color: [0.2, 0.5, 0.2], pass: true, pine: true, thumb: BUILDS + "images/trees/tree1.png" },

  // SHAPES: the building blocks for LAB 1.0. shape = which mesh is made. size = [width, height, depth] in metres
  { id: "shape_box",      cat: "SHAPES", name: "BOX",      shape: "box",      size: [1, 1, 1],     color: [0.7, 0.7, 0.72] },
  { id: "shape_sphere",   cat: "SHAPES", name: "SPHERE",   shape: "sphere",   size: [1, 1, 1],     color: [0.7, 0.7, 0.72] },
  { id: "shape_cylinder", cat: "SHAPES", name: "CYLINDER", shape: "cylinder", size: [1, 2, 1],     color: [0.7, 0.7, 0.72] },
  { id: "shape_cone",     cat: "SHAPES", name: "CONE",     shape: "cone",     size: [1, 2, 1],     color: [0.7, 0.7, 0.72] },
  { id: "shape_pyramid",  cat: "SHAPES", name: "PYRAMID",  shape: "pyramid",  size: [1, 1.5, 1],   color: [0.7, 0.7, 0.72] },
  { id: "shape_capsule",  cat: "SHAPES", name: "CAPSULE",  shape: "capsule",  size: [1, 2, 1],     color: [0.7, 0.7, 0.72] },
  { id: "shape_torus",    cat: "SHAPES", name: "TORUS",    shape: "torus",    size: [2, 0.5, 2],   color: [0.7, 0.7, 0.72] },
  { id: "shape_plane",    cat: "SHAPES", name: "PLANE",    shape: "plane",    size: [2, 0.05, 2],  color: [0.7, 0.7, 0.72] },

  // Forge shapes: built with the same geometry as forge.html (forge: true). Their size is measured from the mesh
  ...["prism", "hexagon", "dome", "disc", "icosphere", "knot", "stairs"].map(k =>
    ({ id: "shape_" + k, cat: "SHAPES", name: k.toUpperCase(), shape: k, forge: true, size: [1, 1, 1], color: [0.7, 0.7, 0.72] })),
  // the Forge's pyramid is wider and turned 45 degrees compared with ours, so it has its own id (old pyramids stay as they are)
  { id: "shape_forge_pyramid", cat: "SHAPES", name: "PYRAMID", shape: "forge_pyramid", forge: true, hidden: true, size: [1, 1, 1], color: [0.7, 0.7, 0.72] }
].map(def => def.model || def.pine ? def : { ...def, size: def.size.map(v => v * PIECE_SCALE) });

// the material list in the menu, built from CATALOG: [{ name, defs: [...] }]
const MATERIALS = [];
for (const def of CATALOG) {
  if (def.hidden) continue;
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
// makes the mesh for a shape (box, sphere, cylinder, ...). Centred on (0,0,0) so it sits on the same point as before
// built-in textures from the Forge (t=proc:Name). Drawn here, so no hosted image is needed. Seeded, so every player sees the same pattern
let procSeed = 1234;
const procRnd = () => (procSeed = (procSeed * 1664525 + 1013904223) >>> 0) / 4294967296;
const PROC_TEX ={
 Checker:g=>{for(let y=0;y<8;y++)for(let x=0;x<8;x++){g.fillStyle=(x+y)%2?'#26282c':'#eceff3';g.fillRect(x*32,y*32,32,32)}},
 Bricks:g=>{g.fillStyle='#9a4130';g.fillRect(0,0,256,256);g.fillStyle='#d8cdbb';for(let y=0;y<8;y++){g.fillRect(0,y*32,256,4);for(let x=0;x<5;x++)g.fillRect(x*64+(y%2?32:0)-64+64,y*32,4,32)}},
 Wood:g=>{for(let y=0;y<256;y+=3){g.fillStyle=`hsl(28,${45+procRnd()*12}%,${30+procRnd()*14}%)`;g.fillRect(0,y,256,3)}},
 Grass:g=>{for(let i=0;i<5000;i++){g.fillStyle=`hsl(${95+procRnd()*20},55%,${18+procRnd()*30}%)`;g.fillRect(procRnd()*256,procRnd()*256,4,4)}},
 Concrete:g=>{for(let i=0;i<6000;i++){const v=110+procRnd()*70|0;g.fillStyle=`rgb(${v},${v},${v+4})`;g.fillRect(procRnd()*256,procRnd()*256,3,3)}},
 Grid:g=>{g.fillStyle='#1c3c5a';g.fillRect(0,0,256,256);g.strokeStyle='#6fc3ff';g.lineWidth=2;for(let i=0;i<=256;i+=32){g.beginPath();g.moveTo(i,0);g.lineTo(i,256);g.moveTo(0,i);g.lineTo(256,i);g.stroke()}}
};
// ---- extra textures: every pattern in every colour, made on the phone (nothing to download) ----
const TX_COL={red:[5,55,40],orange:[26,70,48],yellow:[46,70,55],green:[105,40,35],blue:[212,55,42],purple:[275,40,42],brown:[25,45,30],grey:[220,6,50],white:[40,15,82]};
const TX_PAT={
 brick:(g,c,r)=>{g.fillStyle=c(28);g.fillRect(0,0,256,256);for(let y=0;y<8;y++)for(let x=-1;x<4;x++){g.fillStyle=c(r()*10-5);g.fillRect(x*64+(y%2)*32+2,y*32+2,60,28)}},
 planks:(g,c,r)=>{for(let x=0;x<8;x++){g.fillStyle=c(r()*14-7);g.fillRect(x*32,0,32,256);g.fillStyle=c(-18);g.fillRect(x*32,0,2,256);g.fillRect(x*32,(r()*8|0)*32,32,2);for(let i=0;i<9;i++){g.fillStyle=c(-10);g.fillRect(x*32+4+r()*24,r()*200,1,20+r()*36)}}},
 tile:(g,c,r)=>{g.fillStyle=c(25);g.fillRect(0,0,256,256);for(let y=0;y<4;y++)for(let x=0;x<4;x++){g.fillStyle=c(r()*8-4);g.fillRect(x*64+2,y*64+2,60,60)}},
 checker:(g,c)=>{for(let y=0;y<8;y++)for(let x=0;x<8;x++){g.fillStyle=c((x+y)%2?-12:14);g.fillRect(x*32,y*32,32,32)}},
 rough:(g,c,r)=>{g.fillStyle=c(0);g.fillRect(0,0,256,256);for(let i=0;i<3500;i++){g.fillStyle=c(r()*30-15);g.fillRect(r()*253,r()*253,3,3)}},
 stone:(g,c,r)=>{g.fillStyle=c(-22);g.fillRect(0,0,256,256);for(let y=0;y<6;y++){const h=256/6;let x=0;while(x<256){let w=30+r()*50|0;if(256-x-w<30)w=256-x;g.fillStyle=c(r()*18-9);g.beginPath();g.roundRect(x+2,y*h+2,w-4,h-4,10);g.fill();x+=w}}},
 metal:(g,c,r)=>{g.fillStyle=c(0);g.fillRect(0,0,256,256);for(let i=0;i<500;i++){g.fillStyle=c(r()*24-12);g.fillRect(0,r()*255,256,1)}},
 plate:(g,c)=>{g.fillStyle=c(0);g.fillRect(0,0,256,256);for(let y=0;y<8;y++)for(let x=0;x<8;x++){g.save();g.translate(x*32+16,y*32+16);g.rotate((x+y)%2?.78:-.78);g.fillStyle=c(20);g.fillRect(-11,-3,22,6);g.restore()}},
 panel:(g,c)=>{for(let y=0;y<2;y++)for(let x=0;x<2;x++){const X=x*128,Y=y*128;g.fillStyle=c(-18);g.fillRect(X,Y,128,128);g.fillStyle=c(2);g.fillRect(X+4,Y+4,120,120);g.fillStyle=c(22);for(const a of[12,110])for(const d of[12,110])g.fillRect(X+a,Y+d,6,6)}},
 stripes:(g,c)=>{for(let i=0;i<8;i++){g.fillStyle=c(i%2?-14:12);g.fillRect(i*32,0,32,256)}},
 roof:(g,c,r)=>{g.fillStyle=c(-20);g.fillRect(0,0,256,256);for(let y=0;y<8;y++)for(let x=-1;x<8;x++){g.fillStyle=c(r()*12-6);g.beginPath();g.roundRect(x*32+(y%2)*16+1,y*32,30,30,[0,0,15,15]);g.fill()}},
 fabric:(g,c)=>{for(let y=0;y<32;y++)for(let x=0;x<32;x++){g.fillStyle=c((x+y)%2?-7:7);g.fillRect(x*8,y*8,8,8);g.fillStyle=c(-14);(x+y)%2?g.fillRect(x*8+3,y*8,1,8):g.fillRect(x*8,y*8+3,8,1)}},
 hex:(g,c)=>{g.fillStyle=c(0);g.fillRect(0,0,256,256);g.strokeStyle=c(-22);g.lineWidth=3;const h=256/6;for(let y=-1;y<=6;y++)for(let x=-1;x<=8;x++){const X=x*32+(y&1)*16,Y=y*h;g.beginPath();g.moveTo(X,Y);g.lineTo(X+16,Y+h/3);g.lineTo(X+16,Y+h);g.moveTo(X,Y);g.lineTo(X-16,Y+h/3);g.stroke()}}
};
const TX_ALL={};
for(const[pn,fn]of Object.entries(TX_PAT))for(const[cn,[h,s,l]]of Object.entries(TX_COL))
  TX_ALL[pn+"-"+cn]=(g,r)=>fn(g,d=>`hsl(${h},${s}%,${Math.max(5,Math.min(95,l+d))}%)`,r);
for (const [k, f] of Object.entries(TX_ALL)) PROC_TEX[k] = ctx => f(ctx, procRnd);

function procTexture(name) {
  const fn = PROC_TEX[name];
  if (!fn) return null;
  procSeed = 1234;
  const dt = new DynamicTexture("proc_" + name, { width: 256, height: 256 }, scene, true);
  fn(dt.getContext());
  dt.update();
  return dt;
}

// same numbers as SH in forge.html. Keep the two in step
function makeForgeMesh(shape, name) {
  const cyl = o => MeshBuilder.CreateCylinder(name, o, scene);
  switch (shape) {
    case "prism":         return cyl({ height: 2, diameter: 2, tessellation: 3 });
    case "hexagon":       return cyl({ height: 1, diameter: 2, tessellation: 6 });
    case "forge_pyramid": return cyl({ height: 2, diameterTop: 0, diameterBottom: 2.8, tessellation: 4 });
    case "dome":          return MeshBuilder.CreateSphere(name, { diameter: 2, slice: 0.5, segments: 32 }, scene);
    case "disc":          return MeshBuilder.CreateDisc(name, { radius: 1, tessellation: 48 }, scene);
    case "icosphere":     return MeshBuilder.CreateIcoSphere(name, { radius: 1, subdivisions: 3 }, scene);
    case "knot":          return MeshBuilder.CreateTorusKnot(name, { radius: 1, tube: 0.3, radialSegments: 128, tubularSegments: 24 }, scene);
    case "stairs": {
      const steps = [];
      for (let i = 0; i < 5; i++) {
        const b = MeshBuilder.CreateBox("s", { width: 2, height: 0.4 * (i + 1), depth: 0.4 }, scene);
        b.position.set(0, 0.2 * (i + 1), i * 0.4);
        steps.push(b);
      }
      const m = Mesh.MergeMeshes(steps, true);
      m.name = name;
      return m;
    }
  }
}

// moves the mesh's middle to (0,0,0), because pieces and their colliders are placed by the centre.
// def.center remembers how far it moved (placeFromForge needs it); def.size is the real size
function centreForgeMesh(def, mesh) {
  mesh.refreshBoundingInfo();
  const bb = mesh.getBoundingInfo().boundingBox;
  const c = bb.center.clone(), e = bb.extendSize;
  def.center = [c.x, c.y, c.z];
  def.size = [e.x, e.y, e.z].map(v => Math.max(0.05, v * 2 * PIECE_SCALE));   // never a zero-thick collider
  mesh.position.copyFrom(c.scale(-PIECE_SCALE));
  mesh.scaling.setAll(PIECE_SCALE);
}

function makeShapeMaster(def) {
  if (def.pine) return makePineMaster(def);
  const [w, h, d] = def.size;
  const name = "buildMaster_" + def.id;
  let master;
  if (def.forge) {
    master = makeForgeMesh(def.shape, name);
    centreForgeMesh(def, master);
  } else switch (def.shape) {
    case "sphere":   master = MeshBuilder.CreateSphere(name, { diameterX: w, diameterY: h, diameterZ: d, segments: 16 }, scene); break;
    case "cylinder": master = MeshBuilder.CreateCylinder(name, { height: h, diameterTop: w, diameterBottom: w, tessellation: 24 }, scene); break;
    case "cone":     master = MeshBuilder.CreateCylinder(name, { height: h, diameterTop: 0, diameterBottom: w, tessellation: 24 }, scene); break;
    case "pyramid":  master = MeshBuilder.CreateCylinder(name, { height: h, diameterTop: 0, diameterBottom: w * Math.SQRT2, tessellation: 4 }, scene);
                     master.rotation.y = Math.PI / 4; break;   // turns the 4 corners so the faces line up with the axes
    case "capsule":  master = MeshBuilder.CreateCapsule(name, { height: h, radius: w / 2, tessellation: 16 }, scene); break;
    case "torus":    master = MeshBuilder.CreateTorus(name, { diameter: w, thickness: h, tessellation: 32 }, scene); break;
    case "plane":    master = MeshBuilder.CreatePlane(name, { width: w, height: d }, scene);
                     master.rotation.x = Math.PI / 2; break;   // lies flat on the ground
    default:         master = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
  }
  master.bakeCurrentTransformIntoVertices();
  const mat = new StandardMaterial("buildMat_" + def.id, scene);
  mat.diffuseColor = new Color3(def.color[0], def.color[1], def.color[2]);
  mat.specularColor = new Color3(0.05, 0.05, 0.05);
  const s = def.spec;
  if (s) {
    if (s.c) mat.diffuseColor = Color3.FromHexString("#" + s.c);
    if (s.t) {
      const tx = s.t.indexOf("proc:") === 0 ? procTexture(s.t.slice(5)) : new Texture(s.t, scene);   // built-in, or loaded from its URL (R2)
      if (tx) {
        tx.uScale = s.u; tx.vScale = s.v;
        mat.diffuseTexture = tx;
        mat.diffuseColor = new Color3(1, 1, 1);
      }
    }
    if (s.o < 1) mat.alpha = s.o;
  }
  // open or flat shapes must show from both sides, as they do in the Forge
  if (def.shape === "disc" || def.shape === "dome") {
    mat.backFaceCulling = false;
    mat.twoSidedLighting = true;
  }
  master.material = mat;
  return master;
}

function makeBoxMaster(def) {
  const master = MeshBuilder.CreateBox("buildMaster_" + def.id,
    { width: def.size[0], height: def.size[1], depth: def.size[2] }, scene);
  const mat = new StandardMaterial("buildMat_" + def.id, scene);
  mat.diffuseColor = new Color3(def.color[0], def.color[1], def.color[2]);
  mat.specularColor = new Color3(0.05, 0.05, 0.05);
  master.material = mat;
  return master;
}

// the Planet Doom pine (same shape as snow.js): solid cones and a trunk, no see-through leaves
const PINE_SCALE = 1.5;   // 1 = about 8 m tall
const PINE_SNOW = 1;      // 1 = snowy like Planet Doom, 0 = plain green
function makePineMaster(def) {
  const paint = (mesh, fn) => {
    const p = mesh.getVerticesData(VertexBuffer.PositionKind), n = mesh.getVerticesData(VertexBuffer.NormalKind);
    const c = new Float32Array(p.length / 3 * 4);
    for (let i = 0; i < p.length / 3; i++) {
      const k = fn(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], n[i * 3 + 1]);
      c.set([k[0], k[1], k[2], 1], i * 4);
    }
    mesh.setVerticesData(VertexBuffer.ColorKind, c, false);
  };
  const tess = matchMedia("(pointer:coarse)").matches ? 8 : 10;
  const trunk = MeshBuilder.CreateCylinder("pineTrunk", { height: 2, diameterTop: 0.2, diameterBottom: 0.4, tessellation: 6 }, scene);
  trunk.position.y = 1;
  paint(trunk, () => [0.26, 0.19, 0.14]);
  const parts = [trunk];
  [[2.8, 2.6, 3.5], [4.0, 2.4, 2.9], [5.2, 2.2, 2.3], [6.3, 2.0, 1.7], [7.3, 1.7, 1.0]].forEach((t, i) => {
    const c = MeshBuilder.CreateCylinder("pineCone" + i, { height: t[1], diameterTop: 0, diameterBottom: t[2], tessellation: tess }, scene);
    c.position.y = t[0];
    paint(c, (x, y, z, ny) => {
      const vf = (y + t[1] / 2) / t[1], j = vnoise(x * 3 + i, z * 3) * 0.5;
      const green = [0.07 + j * 0.05, 0.2 + j * 0.08, 0.14 + j * 0.04];
      const s = PINE_SNOW * Math.max(0, Math.min(0.78, 0.2 + 0.07 * i + (ny > 0 ? 0.28 * vf : 0) + (vnoise(x * 4, z * 4 + i) - 0.5) * 0.2));
      return [0.95, 0.97, 1].map((white, a) => green[a] + (white - green[a]) * s);
    });
    parts.push(c);
  });
  const master = Mesh.MergeMeshes(parts, true, true);
  const mat = new StandardMaterial("buildMat_" + def.id, scene);
  mat.specularColor = new Color3(0.04, 0.04, 0.04);
  mat.emissiveColor = new Color3(0.05, 0.05, 0.05);
  master.material = mat;
  // pieces are placed by their centre, so move the tree's middle to (0,0,0)
  master.position.y = -8.15 / 2;
  master.bakeCurrentTransformIntoVertices();
  master.scaling.setAll(PINE_SCALE);
  master.bakeCurrentTransformIntoVertices();
  def.size = [3.5 * PINE_SCALE, 8.15 * PINE_SCALE, 3.5 * PINE_SCALE];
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

// a shape piece with a material (texture, tint, opacity) gets its own batch of thin instances.
// Pieces with the same shape AND material share one batch, so they stay thin instances and keep their look in the world.
function tkey(p) { return p.mat && String(p.id).indexOf("shape_") === 0 ? p.id + "#" + p.mat : p.id; }

// "t=<texture url>|u=1|v=1|c=rrggbb|o=1"  (all parts optional)
function parseMat(s) {
  const o = { t: null, u: 1, v: 1, c: null, o: 1 };
  for (const part of String(s).split("|")) {
    const i = part.indexOf("="); if (i < 0) continue;
    const k = part.slice(0, i), v = part.slice(i + 1);
    if (k === "t") o.t = v; else if (k === "c") o.c = /^[0-9a-fA-F]{6}$/.test(v) ? v : null;
    else if (k === "u" || k === "v" || k === "o") o[k] = Number(v) || o[k];
  }
  return o;
}

// makes the batch for a piece's shape + material the first time it is needed. Returns its key, or null
function ensureType(p) {
  const key = tkey(p);
  if (types[key]) return key;
  const base = types[p.id];          // the plain shape this piece is made from
  if (!base) return null;
  if (key === p.id || !base.def.shape) return p.id;     // models and plain shapes already exist
  const def = { ...base.def, id: key, spec: parseMat(p.mat) };
  types[key] = { def, master: null, order: [], fade: null };
  setMaster(def, makeShapeMaster(def));
  return key;
}

function makeTypes() {
  const loads = [];
  for (const def of CATALOG) {
    types[def.id] = { def, master: null, order: [], fade: null };
    if (def.model) loads.push(loadModel(def));
    else setMaster(def, makeShapeMaster(def));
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
    setMaster(def, makeShapeMaster(def));   // fall back to the box so nothing breaks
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
let drawFx = 0, drawFy = 0, drawFz = 0;   // where the camera looked at the last redraw
const viewBall = new Vector3();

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
  // only pieces in front of the camera are drawn (not in LAB, which has a second camera)
  const cam = scene.activeCameras && scene.activeCameras.length > 1 ? null : scene.activeCamera;
  const v = cam ? cam.getViewMatrix().m : null;
  const turned = v ? v[2] * drawFx + v[6] * drawFy + v[10] * drawFz < 0.995 : !!(drawFx || drawFy || drawFz);   // also true on entering LAB
  if (!drawDirty && !turned && (drawTimer > 0 || !moved)) return;
  const planes = cam ? Frustum.GetPlanes(cam.getTransformationMatrix()) : null;
  drawFx = v ? v[2] : 0; drawFy = v ? v[6] : 0; drawFz = v ? v[10] : 0;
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
        const key = tkey(p);
        const t = types[key];
        if (!t || !t.master) continue;                  // model still loading: it redraws when it arrives
        if (planes) {
          const s = t.def.size;
          const r = 0.5 * Math.hypot(s[0] * p.sx, s[1] * p.sy, s[2] * p.sz) + 4 + Math.sqrt(d2) * 0.2;   // with a margin
          viewBall.set(p.x, p.y, p.z);
          if (planes.some(pl => pl.dotCoordinate(viewBall) < -r)) continue;   // behind or beside the view
        }
        if (d2 <= start2 || !t.fade) near[key].push(p);
        else {
          const k = Math.min(FADE_STEPS - 1, Math.floor((Math.sqrt(d2) - DRAW_FADE_START) / span * FADE_STEPS));
          band[key][k].push(p);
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
  if (types[tkey(p)].def.pass) return;      // pass pieces (trees) never block her
  const d = types[tkey(p)].def.size;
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
    locked: !!p.locked, grp: p.grp || null, mat: p.mat || null
  };
}

function pieceFromData(d) {
  return {
    uid: d.uid, id: d.id, x: d.x, y: d.y, z: d.z,
    q: new Quaternion(d.q[0], d.q[1], d.q[2], d.q[3]),
    sx: d.sx, sy: d.sy, sz: d.sz, col: null,
    locked: !!d.locked, grp: d.grp || null, mat: d.mat || null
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
    if (!ensureType(d)) continue;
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
  if (!ensureType(d)) return;
  const old = pieces.find(x => x.uid === d.uid);
  if (old) {
    if (old.locked) return;                            // submitted pieces can't change
    if (editing && (editing.piece === old || editing.kids.some(k => k.piece === old))) return;      // she is editing this one right now, her version wins
    removePiece(old);
  }
  const p = pieceFromData(d);
  pieces.push(p);
  gridAdd(p);
  rebuildKeep(tkey(p));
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
  rebuildKeep(tkey(p));
  refreshUi();
}

// pieces saved on this device before building was shared: if the server is empty, send them up once
function uploadOldLocalSave() {
  let data = [];
  try { data = JSON.parse(localStorage.getItem(SAVE_KEY)) || []; } catch (e) {}
  if (!data.length || !send) return;
  for (const d of data) {
    if (!ensureType(d)) continue;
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
  const tp = types[tkey(p)];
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
  const def = types[tkey(p)].def;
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
    pickMat.emissiveColor = new Color3(0.1, 0.9, 1);
    pickMat.disableLighting = true;
    pickMat.cullBackFaces = false;     // only the far side of the copy is drawn, so it shows as a rim around the piece
    pickMat.fogEnabled = false;
  }
  return pickMat;
}

const OUTLINE = 0.08;   // thinnest outline, in metres
// a slightly bigger copy of the piece, attached to it, so it follows every move, turn and resize
function addOutline(mesh, p) {
  const tp = types[tkey(p)];
  if (!tp || !tp.master) return null;
  const hull = new Mesh("buildPickOutline", scene);
  VertexData.ExtractFromMesh(tp.master).applyToMesh(hull);
  hull.material = pickMaterial();
  hull.isPickable = false;
  hull.useVertexColors = false;   // otherwise the tree colours would darken the outline
  hull.parent = mesh;
  const s = tp.def.size;
  const t = Math.max(OUTLINE, 0.025 * Math.max(s[0] * p.sx, s[1] * p.sy, s[2] * p.sz));   // thicker on big pieces
  const grow = (size, scale) => 1 + 2 * t / Math.max(0.05, size * scale);
  hull.scaling.set(grow(s[0], p.sx), grow(s[1], p.sy), grow(s[2], p.sz));
  return hull;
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
    hi.visibility = 0.01;               // the real piece is already drawn, only the outline should show
    addOutline(hi, p);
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
    rebuild(tkey(p));
  }
  const proxy = makeProxy(p);
  const kids = [];
  for (const m of members) {
    if (m === p) continue;
    const kp = makeProxy(m);
    addOutline(kp, m);
    kp.setParent(proxy);      // moves with the main piece
    kids.push({ piece: m, proxy: kp });
  }
  addOutline(proxy, p);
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
  rebuild(tkey(p));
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
  rebuild(tkey(p));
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
  const def = types[tkey(src)].def;
  const side = new Vector3(1, 0, 0);
  side.rotateByQuaternionToRef(src.q, side);   // which way is "along its length"
  const gap = def.size[0] * src.sx;            // one piece-width, so the copy sits end to end
  const copy = {
    uid: newUid(), id: src.id, mat: src.mat || null,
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

// true when the piece in hand is new, or was moved, turned or resized
function editChanged() {
  const { piece: p, isNew, proxy: m } = editing;
  if (isNew) return true;
  const q = m.rotationQuaternion;
  return Math.hypot(m.position.x - p.x, m.position.y - p.y, m.position.z - p.z) > 0.001 ||
         Math.hypot(m.scaling.x - p.sx, m.scaling.y - p.sy, m.scaling.z - p.sz) > 0.0001 ||
         Math.abs(q.x * p.q.x + q.y * p.q.y + q.z * p.q.z + q.w * p.q.w) < 0.99999;
}

// tap a placed piece to edit it
function setupTapping() {
  scene.onPointerObservable.add(info => {
    if (!building || paintMode || eraseMode) return;
    if (info.type !== PointerEventTypes.POINTERTAP) return;
    // the piece in hand is in the test too, so tapping it never picks something behind it
    const pick = scene.pick(scene.pointerX, scene.pointerY, m => m.name.indexOf("buildMaster_") === 0 || m.name === "buildProxy");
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
        if (editing && !finishEdit(editChanged())) return;   // keep what she had first (stays if it is too close to her)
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

#bdBig{position:absolute;top:0;left:40px;right:0;bottom:var(--bd-bottom,34%);display:none;grid-template-columns:130px 1fr;grid-template-rows:minmax(0,1fr);box-sizing:border-box;background:transparent;border:1px solid #1fb6ef;color:#cfeeff;pointer-events:none}
#bdRoot.building.menu #bdBig{display:grid}
#bdRcol{pointer-events:none}
.bd-tgrid{pointer-events:auto}
.bd-lcol{display:flex;flex-direction:column;min-height:0;border-right:1px solid rgba(31,182,239,.35);background:rgba(10,18,32,.95);pointer-events:auto}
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
let paintBtn = null, eraseBtn = null, mudBtn = null, mudEraseBtn = null;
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

  openBtn = btn("BUILD", "bd-btn", () => showChoice());
  openBtn.id = "bdOpen";
  root.appendChild(openBtn);

  // menu button (three lines): opens and closes the big panel
  menuBtn = btn("", "", () => setMenu(!menuOpen));
  menuBtn.id = "bdMenu";
  for (let i = 0; i < 3; i++) menuBtn.appendChild(el("span"));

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
  rcol.id = "bdRcol";   // the lab draws inside this rectangle
  rhEl = el("div", "bd-h", "TYPES");
  rcol.appendChild(rhEl);
  tgridEl = el("div", "bd-tgrid");
  rcol.appendChild(tgridEl);
  big.appendChild(rcol);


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
  mudBtn = tbtn("PAINT MUD", "bd-tool", () => setPaint("paint", "mud"));
  mudEraseBtn = tbtn("ERASE MUD", "bd-tool", () => setPaint("erase", "mud"));
  [modeBtns.move, modeBtns.rotate, modeBtns.scale, dupBtn, snapBtn, deleteBtn, cancelBtn, doneBtn, submitBtn, parentBtn, unparentBtn, paintBtn, eraseBtn, mudBtn, mudEraseBtn]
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
    footName.textContent = types[tkey(editing.piece)].def.name;
    footPos.textContent = "X " + m.position.x.toFixed(1) + " · Y " + m.position.y.toFixed(1) + " · Z " + m.position.z.toFixed(1);
    footScl.textContent = "SCALE " + +m.scaling.x.toFixed(4) + " x " + +m.scaling.y.toFixed(4) + " x " + +m.scaling.z.toFixed(4);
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
  paintBtn.classList.toggle("on", paintMode && brushKind === "grass");
  eraseBtn.classList.toggle("on", eraseMode && brushKind === "grass");
  mudBtn.classList.toggle("on", paintMode && brushKind === "mud");
  mudEraseBtn.classList.toggle("on", eraseMode && brushKind === "mud");
}
}

// ---------------------------------------------------------------
//  THE LAB: the BUILD panel shows a small 3D view of an empty floor (inside the panel, on the right).
//  The city keeps drawing everywhere else. Two cameras: the city camera, and the lab camera that only draws
//  the lab floor and your built pieces (layers keep the city out of the lab view).
// ---------------------------------------------------------------
const LAY_CITY = 0x0001, LAY_LAB = 0x0004;
const LAB_CAM_MASK = 0x0006;          // lab camera sees the lab floor and the pieces, not the city
const MAIN_CAM_MASK = 0x0FFFFFFB;     // city camera sees everything except the lab floor
let labCam = null, labFloor = null, mainCam = null, labDrag = null, mainDetached = false;
const labLayer = new Map();           // city mesh -> its layer before the lab changed it

function isBuildMesh(name) {
  return name.indexOf("buildMaster_") === 0 || name.indexOf("buildProxy") === 0 || name.indexOf("buildPick") === 0 || name === "labFloor";
}

function labRect() {
  const region = document.getElementById("bdRcol");
  return region ? region.getBoundingClientRect() : null;
}
function inLab(e) {
  const r = labRect();
  return !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

function setupLab() {
  const canvas = scene.getEngine().getRenderingCanvas();
  labCam = new ArcRotateCamera("labCam", -Math.PI / 2, 1.1, 14, Vector3.Zero(), scene);
  labCam.inputs.clear();                // the drag below moves it, not the default inputs
  labCam.layerMask = LAB_CAM_MASK;
  labCam.lowerRadiusLimit = 3;
  labCam.upperRadiusLimit = 80;
  labCam.lowerBetaLimit = 0.1;
  labCam.upperBetaLimit = 1.5;

  // a mesh created while the lab is open is city, unless it is a build piece
  scene.onNewMeshAddedObservable.add(m => { if (labFloor && !isBuildMesh(m.name)) m.layerMask = LAY_CITY; });

  // the lab camera draws exactly into the types rectangle, every frame (it follows the panel's size and position)
  scene.onBeforeRenderObservable.add(() => {
    if (!building || !labCam) return;
    const r = labRect();
    const c = canvas.getBoundingClientRect();
    if (!r || c.width <= 0 || c.height <= 0) return;
    labCam.viewport = new Viewport((r.left - c.left) / c.width, (c.bottom - r.bottom) / c.height,
                                   r.width / c.width, r.height / c.height);
  });
}

function labEnter() {
  if (labFloor || !labCam) return;
  mainCam = scene.activeCamera;
  for (const m of scene.meshes) {
    if (isBuildMesh(m.name)) continue;
    labLayer.set(m, m.layerMask);
    m.layerMask = LAY_CITY;
  }
  if (mainCam) mainCam.layerMask = MAIN_CAM_MASK;
  const p = getPos();
  labFloor = MeshBuilder.CreateGround("labFloor", { width: 200, height: 200 }, scene);
  const mat = new StandardMaterial("labFloorMat", scene);
  mat.diffuseColor = new Color3(0.22, 0.24, 0.28);
  mat.specularColor = new Color3(0.05, 0.05, 0.05);
  labFloor.material = mat;
  labFloor.layerMask = LAY_LAB;
  labFloor.position.set(p.x, p.y, p.z);
  labCam.setTarget(new Vector3(p.x, p.y, p.z));
  scene.activeCameras = mainCam ? [mainCam, labCam] : [labCam];
}

function labExit() {
  if (!labFloor) return;
  labFloor.dispose();
  labFloor = null;
  for (const [m, mask] of labLayer) if (!m.isDisposed()) m.layerMask = mask;
  labLayer.clear();
  scene.activeCameras = null;
  if (mainCam) {
    mainCam.layerMask = 0x0FFFFFFF;
    scene.activeCamera = mainCam;
    if (mainDetached) { mainCam.attachControl(scene.getEngine().getRenderingCanvas(), true); mainDetached = false; }
  }
  labDrag = null;
}

// ---------------------------------------------------------------
//  THE EDITOR: BUILD opens the Forge editor (public/forge.html) full screen.
//  It works locally until DONE. DONE sends its pieces here, and they appear in the world in front of you,
//  as thin instances (same shape + same material = one batch). EXIT just closes it.
// ---------------------------------------------------------------
const FORGE_TO_GAME = { Cube: "box", Sphere: "sphere", Cylinder: "cylinder", Cone: "cone", Pyramid: "pyramid", Capsule: "capsule", Torus: "torus", Plane: "plane",
  Prism: "prism", Hexagon: "hexagon", Dome: "dome", Disc: "disc", Icosphere: "icosphere", Knot: "knot", Stairs: "stairs" };
FORGE_TO_GAME.Pyramid = "forge_pyramid";
let forgeFrame = null;
let forgeOpen = false;

function forgeMat(o) {
  const parts = [];
  if (o.tex) parts.push("t=" + o.tex, "u=" + (o.tu || 1), "v=" + (o.tv || 1));
  if (o.color && o.color !== "c8ccd4") parts.push("c=" + o.color);
  if (typeof o.opacity === "number" && o.opacity < 1) parts.push("o=" + o.opacity);
  return parts.length ? parts.join("|") : null;
}

function placeFromForge(list) {
  console.log('[LAB] DONE received', list.length, 'pieces', list.slice(0, 2));
  const pos = getPos(), f = getFacing();
  const ax = pos.x + Math.sin(f) * PLACE_DISTANCE, az = pos.z + Math.cos(f) * PLACE_DISTANCE;
  const ay = Math.round(pos.y * 10) / 10;
  let made = 0, skipped = 0;
  const groups = new Map();
  for (const o of list) {
    const gameShape = FORGE_TO_GAME[o.shape];
    const id = gameShape ? "shape_" + gameShape : String(o.shape).startsWith("model:") ? o.shape.slice(6) : null;
    if (!id || !types[id] || !Array.isArray(o.pos) || !Array.isArray(o.scale) || !Array.isArray(o.base)) { console.log('[LAB] skipped', o.shape, id, !!types[id]); skipped++; continue; }
    const { size, forge, center } = types[id].def;
    const q = new Quaternion(o.q[0], o.q[1], o.q[2], o.q[3]);
    // Forge shapes: the master is the Forge mesh times PIECE_SCALE, centred. Undo both here
    const offset = new Vector3(0, 0, 0);
    if (forge) new Vector3(center[0] * o.scale[0], center[1] * o.scale[1], center[2] * o.scale[2]).rotateByQuaternionToRef(q, offset);
    const fit = i => forge ? o.scale[i] / PIECE_SCALE : o.scale[i] * o.base[i] / size[i];
    const p = {
      uid: newUid(), id, mat: forgeMat(o),
      x: Math.round((ax + o.pos[0] + offset.x) * 100) / 100,
      y: Math.round((ay + o.pos[1] + offset.y) * 100) / 100,
      z: Math.round((az + o.pos[2] + offset.z) * 100) / 100,
      q,
      sx: fit(0),
      sy: fit(1),
      sz: fit(2),
      col: null,
      grp: o.grp ? (groups.get(o.grp) || (groups.set(o.grp, newUid()), groups.get(o.grp))) : null
    };
    const key = ensureType(p);
    if (!key) { console.log('[LAB] no type for', p); skipped++; continue; }
    console.log('[LAB] placed', key, p.x, p.y, p.z, 'size', p.sx, p.sy, p.sz);
    pieces.push(p);
    gridAdd(p);
    rebuild(key);
    pendingUids.add(p.uid);
    if (send) send({ type: "build_set", piece: pieceData(p) });
    made++;
  }
  if (window.HUD) HUD.toast(made + " PIECES PLACED" + (skipped ? " · " + skipped + " SKIPPED" : ""));
}

function setupForge() {
  forgeFrame = document.createElement("iframe");
  forgeFrame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:40;display:none;background:#16181c";
  document.body.appendChild(forgeFrame);
  window.addEventListener("message", e => {
    if (!forgeFrame || e.source !== forgeFrame.contentWindow) return;
    console.log('[LAB] message from editor', e.data && e.data.type);
    const d = e.data || {};
    if (d.type === "forge-ready") forgeFrame.contentWindow.postMessage({ type: "forge-models", models: CATALOG.filter(x => x.model || x.pine).map(x => ({ id: x.id, name: x.name, size: x.size, thumb: x.thumb })) }, "*");
    if (d.type === "forge-done") {
      // DONE: the pieces go into the world, the editor closes, and BUILD stays on so the bottom bar can move them
      placeFromForge(Array.isArray(d.pieces) ? d.pieces : []);
      forgeOpen = false;
      forgeFrame.style.display = "none";
      refreshUi();
    }
    else if (d.type === "forge-exit") exitBuild();
  });
}

// BUILD asks: EDIT (bottom bar only, to move and rotate pieces in the world) or LAB (the Forge editor)
let choiceEl = null;
function hideChoice() { if (choiceEl) choiceEl.style.display = "none"; }
function showChoice() {
  if (building) return;
  if (!choiceEl) {
    choiceEl = document.createElement("div");
    choiceEl.style.cssText = "position:fixed;inset:0;z-index:45;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.45)";
    choiceEl.addEventListener("pointerdown", e => { if (e.target === choiceEl) hideChoice(); });
    const box = el("div");
    box.style.cssText = "display:flex;flex-direction:column;gap:12px;padding:18px;min-width:220px;background:rgba(10,18,32,.97);border:1px solid #1fb6ef";
    box.appendChild(el("div", "bd-ctext", "BUILD"));
    box.appendChild(btn("EDIT", "bd-tool", () => { hideChoice(); enterEdit(); }));
    box.appendChild(btn("LAB", "bd-tool green", () => { hideChoice(); enterBuild(); }));
    box.appendChild(btn("CANCEL", "bd-tool", () => hideChoice()));
    choiceEl.appendChild(box);
    document.body.appendChild(choiceEl);
  }
  choiceEl.style.display = "flex";
}

// EDIT: the bottom bar only, for moving and rotating the pieces in the world
function enterEdit() {
  if (building) return;
  building = true;
  scene.attachControl();   // exitBuild() detaches the scene's input, so taps and gizmos need it back
  refreshUi();
}

function enterBuild() {
  if (building) return;
  building = true;
  scene.attachControl();   // exitBuild() detaches the scene's input, so taps and gizmos need it back
  forgeOpen = true;
  if (!forgeFrame.getAttribute("src")) forgeFrame.src = "/forge.html";   // loaded the first time BUILD opens
  forgeFrame.style.display = "";
  if (forgeFrame.contentWindow) forgeFrame.contentWindow.postMessage({ type: "forge-show" }, "*");   // the editor re-measures its canvas
  refreshUi();
}

function exitBuild() {
  if (editing) finishEdit(false);
  building = false;
  forgeOpen = false;
  if (forgeFrame) forgeFrame.style.display = "none";
  labExit();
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
  setupLab();
  setupTapping();
  buildUi();
  setupForge();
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