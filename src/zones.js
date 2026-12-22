// src/zones.js
// The locations (zones) of the game, and the portals that switch between them.
// Each zone has its own ground, sky, physics numbers, building on/off, and portals.
import { SceneLoader } from "@babylonjs/core";
import * as C from "./config.js";
import { initDoom } from "./doom.js";
import { startChunks } from "./chunks.js";
import { setBuildEnabled } from "./build.js";

// ---- numbers you can change ----
const PORTAL_TRIGGER = 2.5;    // she goes through a portal when she is this close to its middle (meters)
// --------------------------------

// physics: gravity, jump (jump speed), walk / sprint / crouch / slide speeds, slideTime (seconds)
// portals: pos = [x, height above ground, z], to = the zone it leads to
export const ZONES = {
  city: {
    label: "EARTH \u00B7 MODERN CITY",
    objective:null,
    ground: null,                       // the city ground is loaded by game.js (MAP_URL)
    tile: 20,
    sky: "city",
    building: true,
    spawn: [0, 0],
    physics: { gravity: 30, jump: 10.6, walk: 4.2, sprint: 9, crouch: 1.2, slide: 15, slideTime: 0.9 },
    portals: []
  },
  doom: {
    label: "PLANET DOOM",
    objective: "OBJECTIVE: SURVIVE",
    ground: null,                       // no ground model: Doom uses the same endless ground as Earth (game.js).
                                        // Only the snow lands add their own ground on top (snow.js, via chunks.js)
    tile: 20,
    sky: "doom",
    building: false,
    spawn: [0, 0],
    physics: { gravity: 14, jump: 8.5, walk: 4.2, sprint: 9, crouch: 1.4, slide: 17, slideTime: 0.9 },
    portals: []
  }
};

let scene = null, ctx = null;
let current = null;            // the zone she is in
let busy = false;              // true while switching
let stopChunks = null;         // stops the ground streamer of the current zone
let skyOff = null;             // removes the sky of the current zone
let portalNodes = [];          // the portal copies of the current zone
let portalSpots = [];          // where each portal is: { x, z, to }
let portalRoot = null;         // the portal model (loaded once)
const roots = {};              // zone name -> its first ground tile (loaded once)
let cityEnv = null;
let fade = null;

// ---------------------------------------------------------------
//  black fade while switching
// ---------------------------------------------------------------
function makeFade() {
  fade = document.createElement("div");
  fade.style.cssText = "position:fixed;left:0;top:0;right:0;bottom:0;background:#000;opacity:0;" +
    "pointer-events:none;transition:opacity .35s;z-index:100";
  document.body.appendChild(fade);
}

function fadeTo(v) {
  fade.style.opacity = String(v);
  fade.style.pointerEvents = v ? "auto" : "none";
  return new Promise(r => setTimeout(r, 380));
}

// ---------------------------------------------------------------
//  pieces of a zone
// ---------------------------------------------------------------
function loadGlb(url) {
  const i = url.lastIndexOf("/") + 1;
  return SceneLoader.ImportMeshAsync("", url.slice(0, i), url.slice(i), scene);
}

// the first ground tile of a zone (the city one comes from game.js)
async function loadGround(z) {
  const res = await loadGlb(z.ground);
  res.animationGroups.forEach(g => g.stop());
  res.meshes.forEach(m => m.computeWorldMatrix(true));
  ctx.addStaticMap(res.meshes);          // the floor she walks on (only once per zone)
  return res.meshes[0];
}

function showCitySky(on) {
  const dome = scene.getMeshByName("skyBox");        // made by sky.js
  if (dome) dome.setEnabled(on);
  scene.environmentTexture = on ? cityEnv : null;
}

async function makePortals(z) {
   if (!z.portals.length || !C.PORTAL_URL) return;
  if (!portalRoot) {
    const res = await loadGlb(C.PORTAL_URL);
    portalRoot = res.meshes[0];
    portalRoot.setEnabled(false);          // hide the original, we only show copies
  }
  z.portals.forEach((p, n) => {
    const node = portalRoot.clone("portal_" + n, null);
    node.setEnabled(true);
    node.scaling.scaleInPlace(C.PORTAL_SCALE);
    node.position.set(p.pos[0], 0, p.pos[2]);
    node.computeWorldMatrix(true);
    const b = node.getHierarchyBoundingVectors(true);
    node.position.y = p.pos[1] - b.min.y - 0.05;     // bottom of the portal on the ground
    portalNodes.push(node);
    portalSpots.push({ x: (b.min.x + b.max.x) / 2, z: (b.min.z + b.max.z) / 2, to: p.to });
  });
}

// ---------------------------------------------------------------
//  entering and leaving a zone
// ---------------------------------------------------------------
async function setup(name) {
  const z = ZONES[name];
  C.setPhysics(z.physics);                       // this zone's gravity, jump and speeds

  if (z.ground && !roots[name]) roots[name] = await loadGround(z);
  if (roots[name]) roots[name].setEnabled(true);
  // sky / world first: Planet Doom also provides the snow-land ground builder (tileFactory)
  if (z.sky === "doom") {
    skyOff = initDoom(scene, { getPos: ctx.getPos });
  } else {
    showCitySky(true);
    skyOff = () => showCitySky(false);
  }

  // Earth and Doom both walk on the endless circle made in game.js. Tile streaming is only needed for
  // zones that add their own tiles (Doom's snow lands, through skyOff.tileFactory) or have a ground model
  stopChunks = (z.ground || skyOff.tileFactory) ? startChunks(scene, roots[name] || null,
    meshes => ctx.addStaticMap(meshes),
    col => ctx.removeStaticMap(col),
    ctx.getPos, z.tile, skyOff.tileFactory) : null;

  setBuildEnabled(z.building);                   // building is only allowed where the zone says so
  if (ctx.setBirds) ctx.setBirds(name === "city");   // birds only fly over the city
  await makePortals(z);

  current = name;
  window.currentWorld = name;                    // game.js sends this in its hello, so the server only resumes a world this page is really in
  if (window.HUD) HUD.setLocation(z.label, z.objective);
}

function teardown() {
  if (stopChunks) { stopChunks(); stopChunks = null; }
  if (skyOff) { skyOff(); skyOff = null; }
  portalNodes.forEach(n => n.dispose());
  portalNodes = [];
  portalSpots = [];
  if (current && roots[current]) roots[current].setEnabled(false);
}

export async function switchTo(name) {
  if (busy || name === current || !ZONES[name]) return;
  busy = true;
  try {
    teardown();   // no black fade: the wormhole already covers the screen

    await setup(name);
    const z = ZONES[name];
    ctx.teleport(z.spawn[0], z.spawn[1]);
    if (ctx.onArrive) ctx.onArrive();
    if (window.HUD) HUD.toast("ENTERING " + z.label);
  } catch (err) {
    console.error("zone switch failed:", err);
  }
  busy = false;
}

// ---------------------------------------------------------------
//  start (called once from game.js)
// ---------------------------------------------------------------
export function start(sceneArg, opts) {
  scene = sceneArg;
  ctx = opts;
  roots.city = opts.cityRoot;
  cityEnv = scene.environmentTexture;     // the city sky light, so we can bring it back
  makeFade();

  // walking into a portal switches zone (checked 10 times per second)
  let timer = 0;
  scene.onBeforeRenderObservable.add(() => {
    if (busy || !current) return;
    timer += scene.getEngine().getDeltaTime() / 1000;
    if (timer < 0.1) return;
    timer = 0;
    const p = ctx.getPos();
    for (const spot of portalSpots) {
      if (Math.hypot(p.x - spot.x, p.z - spot.z) < PORTAL_TRIGGER) {
        switchTo(spot.to);
        return;
      }
    }
  });

  setup("city");      // the city is where she starts
}