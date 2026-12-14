// HIT FEEDBACK: when a player gets hurt, everyone in that world sees
//  - a floating damage number on the part that was hit
//      orange = head, white = chest, light blue = legs, yellow = Soul Drain, red = killing blow (all the same small size)
//  - a small burst of sparks + a quick flash on that part of the body
// Built to be cheap on phones, same idea as drain.js:
//  - numbers: ONE SpriteManager with a 0-9 digit sheet (one draw call), a small pool that is reused
//  - burst:   ONE SpriteManager, a small pool that is reused, animated in plain JS (no particle systems)
//  - nothing is created while playing, so no garbage and no stutter
import { Sprite, SpriteManager, DynamicTexture, Color4, Vector3, Engine } from "@babylonjs/core";

const NUM_POOL = 10;        // damage numbers on screen at once (the oldest gets reused)
const DIGITS = 3;           // sprites per number (shows up to 999)
const NUM_LIFE = 0.9;       // seconds a number lives
const NUM_RISE = 1.1;       // how far it floats up (m)
const COMBO_HOLD = 0.6;     // seconds: hits on the same spot within this time ADD to the same number, which stays put. It floats up and fades once you stop hitting (or hit somewhere else)
const WHITE_NUMBERS = false; // true = every number plain white. false = colored by body part (red head, yellow chest, white legs)
const NUM_SIZE = 0.3;       // size of one digit (m). Fixed: every number is this size, near or far. Raise it for bigger numbers

const BURST_POOL = 8;       // bursts on screen at once
const SPARKS = 6;           // sparks per burst
const BURST_LIFE = 0.32;    // seconds
const SPARK_SPEED = 2.6;    // m/s
const SPARK_GRAVITY = 6;
const SPARK_SIZE = 0.12;    // m
const FLASH_SIZE = 0.7;     // m, the quick glow on the body

const COL_BULLET = [1, 0.85, 0.1];   // chest = yellow
const COL_HEAD = [1, 0.15, 0.1];     // head = red
const COL_LEGS = [1, 1, 1];           // feet / lower body = white
const ZONE_Y = { head: 0.4, chest: 0, legs: -0.75 };        // metres from the chest, so it shows on the part that was hit
const COL_DRAIN = [1, 0.75, 0.1];
const COL_KILL = [1, 0.25, 0.2];

let sceneRef = null, numMgr = null, fxMgr = null;
let nums = [], bursts = [], nextNum = 0, nextBurst = 0, active = 0;
const right = new Vector3();
const RIGHT = new Vector3(1, 0, 0);

// The sprite managers are only handed to the renderer while something is showing.
// An idle manager still costs a render pass every frame (the numbers one sits in rendering group 1, which also clears the depth buffer).
function setVis(on) {
  if (numMgr) numMgr.isVisible = on;
  if (fxMgr) fxMgr.isVisible = on;
}

// call once when the scene is ready, so the first hit does not have to build the sprite sheet
export function prewarmHitFx(scene) {
  build(scene);
  setVis(false);
}

function build(scene) {
  if (sceneRef === scene) return;
  sceneRef = scene;
  nums = []; bursts = []; nextNum = nextBurst = active = 0;

  // digit sheet: 0..9 side by side, plain white, no outline (tinted per sprite).
  // Drawn upright on a plain canvas and handed over as a normal image, which is how sprite sheets are meant to be loaded
  // (a DynamicTexture comes out flipped inside sprites, and no flip trick is needed this way)
  const cv = document.createElement("canvas");
  cv.width = 640; cv.height = 64;
  const c = cv.getContext("2d");
  c.font = "bold 50px Arial";
  c.textAlign = "center";
  c.fillStyle = "#fff";
  for (let i = 0; i < 10; i++) {
    c.fillText(String(i), i * 64 + 32, 50);
  }
  numMgr = new SpriteManager("hitNums", cv.toDataURL("image/png"), NUM_POOL * DIGITS + 4, { width: 64, height: 64 }, scene);
  if (numMgr.texture) numMgr.texture.hasAlpha = true;
  numMgr.renderingGroupId = 1;      // drawn on top, so a number is never hidden inside the body
  numMgr.fogEnabled = false;
  numMgr.isPickable = false;

  // soft dot for the burst and the flash
  const dot = new DynamicTexture("hitDot", 64, scene, false);
  const d = dot.getContext();
  const g = d.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.4, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  d.fillStyle = g;
  d.fillRect(0, 0, 64, 64);
  dot.update();
  dot.hasAlpha = true;
  fxMgr = new SpriteManager("hitBursts", "", BURST_POOL * (SPARKS + 1) + 4, 64, scene);
  fxMgr.texture = dot;
  fxMgr.blendMode = Engine.ALPHA_ADD;
  fxMgr.disableDepthWrite = true;
  fxMgr.fogEnabled = false;
  fxMgr.isPickable = false;

  for (let i = 0; i < NUM_POOL; i++) {
    const digits = [];
    for (let k = 0; k < DIGITS; k++) {
      const s = new Sprite("hitDigit", numMgr);
      s.color = new Color4(1, 1, 1, 1);
      s.isVisible = false;
      digits.push(s);
    }
    nums.push({ digits, on: false, t: 0, idle: 0, key: "", n: 0, x: 0, y: 0, z: 0, ox: 0, base: NUM_SIZE });
  }
  for (let i = 0; i < BURST_POOL; i++) {
    const flash = new Sprite("hitFlash", fxMgr);
    flash.color = new Color4(1, 0.5, 0.15, 0.7);
    flash.isVisible = false;
    const sparks = [];
    for (let k = 0; k < SPARKS; k++) {
      const s = new Sprite("hitSpark", fxMgr);
      s.color = new Color4(1, 0.5, 0.1, 1);
      s.isVisible = false;
      sparks.push({ s, dx: 0, dy: 0, dz: 0 });
    }
    bursts.push({ flash, sparks, on: false, t: 0, x: 0, y: 0, z: 0, big: 1 });
  }
  setVis(false);
}

function spawnBurst(p, kill, col) {
  const b = bursts[nextBurst]; nextBurst = (nextBurst + 1) % BURST_POOL;
  if (!b.on) active++;
  b.on = true; b.t = 0; b.x = p.x; b.y = p.y; b.z = p.z;
  b.big = kill ? 1.8 : 1;
  b.flash.isVisible = true;
  for (const sp of b.sparks) {
    const a = Math.random() * Math.PI * 2, up = Math.random() * 1.2 - 0.2, r = Math.sqrt(Math.max(0, 1 - up * up));
    sp.dx = Math.cos(a) * r; sp.dy = up; sp.dz = Math.sin(a) * r;
    sp.s.color.r = col[0]; sp.s.color.g = 0.3 + Math.random() * 0.4; sp.s.color.b = 0.1;
    sp.s.isVisible = true;
  }
}

function setDigits(n, col) {
  const str = String(n.n);
  for (let k = 0; k < DIGITS; k++) {
    const s = n.digits[k];
    if (k < str.length) {
      s.cellIndex = str.charCodeAt(k) - 48;
      s.color.r = col[0]; s.color.g = col[1]; s.color.b = col[2];
      s.isVisible = true;
    } else s.isVisible = false;
  }
}

function spawnNumber(p, dmg, col, key) {
  // still showing a number for this same target + body part, and it has not started floating away: add to it, same spot
  for (const o of nums) {
    if (o.on && o.key === key && o.idle < COMBO_HOLD) {
      o.n = Math.min(999, o.n + Math.round(dmg));
      o.idle = 0; o.t = 0;
      o.x = p.x; o.y = p.y + 0.6; o.z = p.z;     // follows the body part if he moves
      setDigits(o, col);
      return;
    }
  }
  const n = nums[nextNum]; nextNum = (nextNum + 1) % NUM_POOL;
  if (!n.on) active++;
  n.on = true; n.t = 0; n.idle = 0; n.key = key;
  n.n = Math.min(999, Math.max(0, Math.round(dmg)));
  n.x = p.x; n.y = p.y + 0.6; n.z = p.z;
  n.ox = (Math.random() - 0.5) * 0.6;          // small sideways offset so numbers on different spots don't sit on top of each other
  n.base = NUM_SIZE;
  setDigits(n, col);
}

// message from the server: player `msg.id` just lost `msg.dmg` HP. p = chest position on your screen (or null)
export function onHitFx(scene, msg, p, noNumber = false) {
  if (!p) return;
  build(scene);
  setVis(true);
  const kill = msg.hp <= 0;
  const drain = msg.kind === "drain";
  const zone = !drain && (msg.zone === "head" || msg.zone === "legs") ? msg.zone : "chest";
  const at = { x: p.x, y: p.y + ZONE_Y[zone], z: p.z };
  const col = drain ? COL_DRAIN : zone === "head" ? COL_HEAD : zone === "legs" ? COL_LEGS : COL_BULLET;
  spawnBurst(at, kill || zone === "head", col);   // headshots and kills get the big burst
  if (!noNumber && typeof msg.dmg === "number") spawnNumber(at, msg.dmg, WHITE_NUMBERS ? [1, 1, 1] : col, msg.id + ":" + (drain ? "drain" : zone));
}

export function tickHitFx(dt, camera) {
  if (!active || !camera) return;
  camera.getDirectionToRef(RIGHT, right);

  for (const n of nums) {
    if (!n.on) continue;
    n.idle += dt;
    if (n.idle > COMBO_HOLD) n.t += dt;           // holds still while you keep hitting; only then floats up and fades
    const u = n.t / NUM_LIFE;
    if (u >= 1) { n.on = false; active--; for (const s of n.digits) s.isVisible = false; continue; }
    const ease = 1 - (1 - u) * (1 - u);
    const x = n.x + n.ox, y = n.y + NUM_RISE * ease, z = n.z;
    const size = n.base;                                           // fixed size, no growing
    const len = Math.max(1, String(n.n).length), step = size * 0.6;
    const alpha = u < 0.6 ? 1 : 1 - (u - 0.6) / 0.4;
    for (let k = 0; k < len; k++) {
      const s = n.digits[k], off = (k - (len - 1) / 2) * step;   // digits are centred on the number
      s.position.set(x + right.x * off, y + right.y * off, z + right.z * off);
      s.size = size;
      s.color.a = alpha;
    }
  }

  for (const b of bursts) {
    if (!b.on) continue;
    b.t += dt;
    const u = b.t / BURST_LIFE;
    if (u >= 1) { b.on = false; active--; b.flash.isVisible = false; for (const sp of b.sparks) sp.s.isVisible = false; continue; }
    b.flash.position.set(b.x, b.y, b.z);
    b.flash.size = FLASH_SIZE * b.big * (0.4 + 1.1 * u);
    b.flash.color.a = 0.7 * (1 - u);
    const t = b.t;
    for (const sp of b.sparks) {
      const d = SPARK_SPEED * b.big * t;
      sp.s.position.set(b.x + sp.dx * d, b.y + sp.dy * d - 0.5 * SPARK_GRAVITY * t * t, b.z + sp.dz * d);
      sp.s.size = SPARK_SIZE * b.big * (1 - u);
      sp.s.color.a = 1 - u;
    }
  }
  if (!active) setVis(false);   // nothing left on screen: stop drawing the managers
}

export function clearHitFx() {
  for (const n of nums) { n.on = false; for (const s of n.digits) s.isVisible = false; }
  for (const b of bursts) { b.on = false; b.flash.isVisible = false; for (const sp of b.sparks) sp.s.isVisible = false; }
  active = 0;
  setVis(false);
}