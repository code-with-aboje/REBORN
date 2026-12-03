// SELENE: Soul Drain (what players see: a glowing yellow/orange rope from her chest to every enemy she drains,
// with small sparks at both ends). Built to be cheap on phones:
//  - rope = two tiny tubes (bright core + soft additive glow), about 10 points each
//  - sparks = sprites from ONE SpriteManager (one draw call for all of them), animated in plain JS, no particle systems
//  - at most MAX_ROPES ropes per drainer
import { MeshBuilder, StandardMaterial, Color3, Color4, Vector3, SpriteManager, Sprite, DynamicTexture, Engine } from "@babylonjs/core";

const POINTS = 10;          // bends in the rope (fewer = faster, more = smoother)
const CORE_R = 0.012;       // thickness of the bright core (m)
const GLOW_R = 0.045;       // thickness of the soft glow around it (m)
const GLOW_ALPHA = 0.3;     // how strong the glow is
const WAVE = 0.07;          // sideways wiggle (m)
const WAVE_SPEED = 7;
const TIMEOUT = 0.6;        // seconds without a server message before the ropes vanish
const MAX_ROPES = 8;        // never draw more than this many ropes per drainer (mobile safety)

const SPARKS_PER_END = 3;   // sparks at each end of a rope
const SPARK_LIFE = 0.35;    // seconds a spark lives
const SPARK_SPREAD = 0.35;  // how far a spark flies (m)
const SPARK_SIZE = 0.16;    // spark size (m)
const HALO_SIZE = 0.5;      // soft glow ball at each end (m)

const YELLOW = new Color3(1, 0.9, 0.15);
const ORANGE = new Color3(1, 0.45, 0.05);

const sets = new Map();     // owner id -> { targets, ropes: Map(target id -> rope), end, age }
let coreMat = null, glowMat = null, mgr = null;

function materials(scene) {
  if (coreMat && coreMat.getScene() === scene) return;
  coreMat = new StandardMaterial("drainCore", scene);
  coreMat.emissiveColor = YELLOW.clone();
  coreMat.disableLighting = true;
  coreMat.backFaceCulling = false;
  coreMat.fogEnabled = false;

  glowMat = new StandardMaterial("drainGlow", scene);
  glowMat.emissiveColor = new Color3(1, 0.6, 0.1);
  glowMat.disableLighting = true;
  glowMat.backFaceCulling = false;
  glowMat.fogEnabled = false;
  glowMat.alpha = GLOW_ALPHA;
  glowMat.alphaMode = Engine.ALPHA_ADD;   // adds light instead of blending, so it glows
  glowMat.disableDepthWrite = true;
}

function spriteManager(scene) {
  if (mgr && mgr.scene === scene) return mgr;
  const tex = new DynamicTexture("drainDot", 64, scene, false);
  const c = tex.getContext();
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.35, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  tex.update();
  tex.hasAlpha = true;
  mgr = new SpriteManager("drainSprites", "", 300, 64, scene);
  mgr.texture = tex;
  mgr.blendMode = Engine.ALPHA_ADD;
  mgr.disableDepthWrite = true;
  mgr.fogEnabled = false;
  mgr.isPickable = false;
  return mgr;
}

// ---- one rope end: a soft glow ball + a few sparks, all sprites ----
function newSparkDir(sp) {
  const a = Math.random() * Math.PI * 2, b = Math.random() * 2 - 1, r = Math.sqrt(1 - b * b);
  sp.dx = Math.cos(a) * r; sp.dy = b; sp.dz = Math.sin(a) * r;
  sp.sprite.color.r = 1;
  sp.sprite.color.g = 0.45 + Math.random() * 0.45;   // orange .. yellow
  sp.sprite.color.b = 0.1;
}

function makeEnd(scene) {
  const m = spriteManager(scene);
  const halo = new Sprite("drainHalo", m);
  halo.color = new Color4(1, 0.6, 0.1, 0.5);
  halo.size = HALO_SIZE;
  const sparks = [];
  for (let i = 0; i < SPARKS_PER_END; i++) {
    const sprite = new Sprite("drainSpark", m);
    sprite.color = new Color4(1, 0.7, 0.1, 1);
    const sp = { sprite, t: Math.random() * SPARK_LIFE, dx: 0, dy: 1, dz: 0 };
    newSparkDir(sp);
    sparks.push(sp);
  }
  return { halo, sparks };
}

function setEndVisible(e, on) {
  e.halo.isVisible = on;
  for (const sp of e.sparks) sp.sprite.isVisible = on;
}

function disposeEnd(e) {
  e.halo.dispose();
  for (const sp of e.sparks) sp.sprite.dispose();
}

function tickEnd(e, p, dt, t) {
  setEndVisible(e, true);
  e.halo.position.set(p.x, p.y, p.z);
  e.halo.size = HALO_SIZE * (0.85 + 0.15 * Math.sin(t * 14));
  for (const sp of e.sparks) {
    sp.t += dt;
    if (sp.t >= SPARK_LIFE) { sp.t = 0; newSparkDir(sp); }
    const u = sp.t / SPARK_LIFE, d = SPARK_SPREAD * u;
    sp.sprite.position.set(p.x + sp.dx * d, p.y + sp.dy * d, p.z + sp.dz * d);
    sp.sprite.size = SPARK_SIZE * (1 - u);
    sp.sprite.color.a = 1 - u;
  }
}

// ---- the rope: bright core + soft glow, sharing one path ----
function makeRope(scene) {
  materials(scene);
  const path = [];
  for (let i = 0; i < POINTS; i++) path.push(new Vector3(0, 0, 0));
  const core = MeshBuilder.CreateTube("drainCore", { path, radius: CORE_R, tessellation: 5, updatable: true }, scene);
  core.material = coreMat;
  const glow = MeshBuilder.CreateTube("drainGlow", { path, radius: GLOW_R, tessellation: 5, updatable: true }, scene);
  glow.material = glowMat;
  for (const m of [core, glow]) {
    m.isPickable = false;
    m.alwaysSelectAsActiveMesh = true;   // it changes shape every frame, so never skip drawing it
  }
  return { core, glow, path, end: makeEnd(scene) };
}

function setRopeVisible(r, on) {
  r.core.setEnabled(on);
  r.glow.setEnabled(on);
  setEndVisible(r.end, on);
}

function disposeRope(r) {
  r.core.dispose();
  r.glow.dispose();
  disposeEnd(r.end);
}

function disposeSet(id) {
  const c = sets.get(id);
  if (!c) return;
  c.ropes.forEach(disposeRope);
  if (c.end) disposeEnd(c.end);
  sets.delete(id);
}

// message from the server: owner `msg.id` is draining the players in `msg.t` (empty = skill over)
export function onDrain(msg) {
  if (!Array.isArray(msg.t) || !msg.t.length) { disposeSet(msg.id); return; }
  let c = sets.get(msg.id);
  if (!c) sets.set(msg.id, c = { targets: [], ropes: new Map(), end: null, age: 0 });
  c.targets = msg.t.slice(0, MAX_ROPES);
  c.age = 0;
}

const side = new Vector3(), up2 = new Vector3(), dir = new Vector3(), UP = new Vector3(0, 1, 0);

// pos(id) = the attach point (chest) of that player on your screen, or null if they aren't here
export function tickDrain(scene, dt, pos) {
  if (!sets.size) { if (mgr) mgr.isVisible = false; return; }   // idle: the sprite manager is not drawn at all
  if (mgr) mgr.isVisible = true;
  const t = performance.now() / 1000;
  materials(scene);
  Color3.LerpToRef(YELLOW, ORANGE, 0.5 + 0.5 * Math.sin(t * 12), coreMat.emissiveColor);   // core flickers yellow <-> orange

  for (const [id, c] of sets) {
    c.age += dt;
    const from = pos(id);
    if (c.age > TIMEOUT || !from) { disposeSet(id); continue; }
    if (!c.end) c.end = makeEnd(scene);
    tickEnd(c.end, from, dt, t);

    for (const [tid, r] of c.ropes) if (!c.targets.includes(tid)) { disposeRope(r); c.ropes.delete(tid); }

    for (const tid of c.targets) {
      const to = pos(tid);
      let r = c.ropes.get(tid);
      if (!to) { if (r) setRopeVisible(r, false); continue; }
      if (!r) c.ropes.set(tid, r = makeRope(scene));
      setRopeVisible(r, true);

      dir.set(to.x - from.x, to.y - from.y, to.z - from.z);
      const len = dir.length() || 1;
      dir.scaleInPlace(1 / len);
      Vector3.CrossToRef(dir, UP, side);
      if (side.lengthSquared() < 1e-4) side.set(1, 0, 0);
      side.normalize();
      Vector3.CrossToRef(side, dir, up2);

      for (let i = 0; i < POINTS; i++) {
        const u = i / (POINTS - 1), env = Math.sin(Math.PI * u);   // wiggle is zero at both ends, so it stays attached
        const w1 = Math.sin(u * 10 - t * WAVE_SPEED) * WAVE * env;
        const w2 = Math.cos(u * 8 - t * WAVE_SPEED * 0.8) * WAVE * env;
        r.path[i].set(
          from.x + (to.x - from.x) * u + side.x * w1 + up2.x * w2,
          from.y + (to.y - from.y) * u + side.y * w1 + up2.y * w2,
          from.z + (to.z - from.z) * u + side.z * w1 + up2.z * w2
        );
      }
      MeshBuilder.CreateTube(null, { path: r.path, radius: CORE_R, tessellation: 5, instance: r.core });
      MeshBuilder.CreateTube(null, { path: r.path, radius: GLOW_R, tessellation: 5, instance: r.glow });
      tickEnd(r.end, to, dt, t);
    }
  }
}

// call once when the scene is ready: builds the materials and compiles their shaders now, so the first Soul Drain does not hitch
export function prewarmDrain(scene) {
  materials(scene);
  spriteManager(scene).isVisible = false;
  const tmp = MeshBuilder.CreateTube("drainWarm", { path: [new Vector3(0, 0, 0), new Vector3(0, 0, 1)], radius: CORE_R, tessellation: 5 }, scene);
  tmp.isPickable = false;
  const done = () => tmp.dispose();
  try { Promise.all([coreMat.forceCompilationAsync(tmp), glowMat.forceCompilationAsync(tmp)]).then(done, done); }
  catch (e) { done(); }
}

export function clearDrain() {
  for (const id of [...sets.keys()]) disposeSet(id);
}