// ---------------------------------------------------------------
//  PLAYER: the character model + all her animations
//  Now a class: every player (you and each remote player) is one Character.
//  The old exports at the bottom (group, update, playShoot...) still work
//  for YOUR character, so game.js keeps working.
// ---------------------------------------------------------------
import {
  Vector3, Quaternion, TransformNode, AnimationGroup, SceneLoader,
  MeshBuilder, StandardMaterial, Color3
} from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
// import { CHARACTER_URL, ANIM_DIR, ANIMS, PLAYER_HEIGHT, K, JUMP_SPEED, GRAVITY, SLIDE_SPEED, SLIDE_TIME } from "./config.js";
import { CHARACTER_URL, ANIM_DIR, ANIMS, PLAYER_HEIGHT, K, JUMP_SPEED, GRAVITY, SLIDE_SPEED, SLIDE_TIME, GUN_SCALE } from "./config.js";

// remote players send the weapon as a short path; it is loaded from this R2 address only
const WEAPON_BASE = (window.ASSET_BASE || "https://assets.reborn.name.ng/").replace(/\/+$/, "") + "/";

// GUN PLACEMENT: null = use the file's own placement.
// Press T in the game, adjust the sliders, press COPY, then paste the result over this line.
const GUN_FIX = { pos: [3.004, 10.99, 0.83441], rot: [1.5359, 2.9925, 1.705], scale: 100 };   // example: { pos: [0.001, 0.002, 0.000], rot: [0.1, 1.5, 0.0], scale: 0.01 }

// GUN ON THE BACK (default pose, the gun is only in the hand after the switch button is pressed).
// Press T in the game while the gun is on the back, adjust the sliders, press COPY, then paste the result over this line.
// scale: null = same visible size as in the hand. This is only a starting guess, tune it with T.
const BACK_FIX = { pos: [-5.7705, -2.6584, -22.987], rot: [-1.7802, 2.5307, 0.57596], scale: 100 };
// bone names (cleaned: lowercase, no punctuation) the gun can be slung on, first one found is used
const BACK_BONES = ["spine2", "spine3", "upperchest", "chest", "spine1", "spine"];

const JUMP_AIR_TIME = 2 * JUMP_SPEED * Math.sqrt(K) / GRAVITY;   // how long a jump lasts (seconds)
const JUMP_MAX_SPEED = 1;    // the jump clip never plays faster than this, however long the clip is (1 = normal speed)
const JUMP_ANIM_SCALE = 0.7;   // jump animation speed: 1 = clip fits the jump exactly, lower = slower, higher = faster
// ---- RIFLE ANIMATIONS (used while the gun is in her hand) ----
// These are DEFAULT file names inside your animation folder. Rename them to match your files,
// or add the same keys to ANIMS in config.js (config.js wins if both exist).
// A missing file is fine: that clip falls back to the normal one (see FALLBACK below).
const RIFLE_ANIMS = {
  rifleIdle: "rifleIdle.glb",
  rifleWalk: "rifleWalk.glb",
  rifleRun: "rifleRun.glb",
  rifleJump: "rifleJump.glb",
  rifleStrafeLeft: "rifleStrafeLeft.glb",
  rifleStrafeRight: "rifleStrafeRight.glb",
};
const ALL_ANIMS = { ...RIFLE_ANIMS, ...ANIMS };
const STRAFE_MIN = 0.7, STRAFE_MAX = 2.45;   // radians (about 40 to 140 degrees): how sideways the joystick must be to strafe
const FPS = 60;                                             // Babylon reads glTF animations at 60 frames per second
const DEBUG_ANIM = false;   // logs every animation switch in the console. Set to false when done testing
const BLEND = 0.08;                                         // how fast animations blend into each other
const ONCE = new Set(["jump", "rifleJump", "land", "slide", "reload", "standReload", "throwWall",
  "grenadeStand", "grenadeCrouch", "grenadeRun"]);
const FALLBACK = {
  run: "walk", crouchWalk: "crouchIdle", crouchIdle: "idle",
  layIdle: "idle", jump: "fall", fall: "idle", land: "idle",
  rifleIdle: "idle", rifleWalk: "walk", rifleRun: "run", rifleJump: "jump",
  rifleStrafeLeft: "rifleWalk", rifleStrafeRight: "rifleWalk",
  slide: "run", standShoot: "shoot", reload: "idle", standReload: "reload", throwWall: "idle",
  grenadeStand: "idle", grenadeCrouch: "crouchIdle", grenadeRun: "run"
};
// ground speed (m/s) at which each clip plays at normal speed. Raise a number = slower clip, lower = faster clip.
const ANIM_SPEED = { walk: 4.85, run: 8.1, crouchWalk: 1.4 };
// ---- ground fit: keeps the feet on the floor in EVERY animation, no setup per clip ----
const SOLE_HEIGHT = 0.04;    // metres between the lowest bone and the floor. Feet float = lower it, feet sink = raise it
const SOLE_OVERRIDE = {};    // per clip if one pose needs its own value, e.g. { layIdle: 0.1 }
const GROUND_RATE = 12;      // how fast the model slides to the right height

const dur = g => (g.to - g.from) / FPS;

// ---------- shared assets: every file is loaded and parsed ONCE, however many players there are ----------
const containerCache = new Map();   // url -> promise of an AssetContainer (never disposed, never added to the scene)
function loadContainer(scene, dir, file) {
  const url = dir + file;
  if (!containerCache.has(url)) containerCache.set(url, SceneLoader.LoadAssetContainerAsync(dir, file, scene)
    .catch(e => { containerCache.delete(url); throw e; }));
  return containerCache.get(url);
}
// a copy for one player. Meshes share their geometry, materials and textures; bones are its own
function copyModel(container) {
  const e = container.instantiateModelsToScene(n => n, false, { doNotInstantiate: true });
  const nodes = e.rootNodes.flatMap(r => [r, ...r.getDescendants(false)]);
  e.meshes = nodes.filter(n => n.getTotalVertices);
  e.transformNodes = nodes.filter(n => !n.getTotalVertices);
  return e;
}
const sharedAnims = new WeakMap();   // source track -> retargeted animation, used by every player
const sharedClipLow = {}, sharedClipSeen = {};   // foot height per clip: the same for every player, so measured once

// ---------- helpers ----------
function splitUrl(url) {
  const i = url.lastIndexOf("/");
  return [url.slice(0, i + 1), url.slice(i + 1)];
}

function updateTree(node) {
  node.computeWorldMatrix(true);
  const kids = node.getChildren();
  for (let i = 0; i < kids.length; i++) updateTree(kids[i]);
}

function boundsOf(meshes) {
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const m of meshes) {
    if (!m.getTotalVertices || m.getTotalVertices() === 0) continue;
    const b = m.getBoundingInfo().boundingBox;
    min.minimizeInPlace(b.minimumWorld);
    max.maximizeInPlace(b.maximumWorld);
  }
  return { min, max };
}

function cleanName(n) {
  return n.replace(/^mixamorig\d*[:_]?/i, "").replace(/[:._\s]/g, "").toLowerCase();
}

// total rotation of a node, from the top of its tree down to the node (stops at "stop")
function chainQuat(n, stop) {
  let q = Quaternion.Identity();
  for (let p = n; p && p !== stop; p = p.parent) {
    const l = p.rotationQuaternion || Quaternion.FromEulerAngles(p.rotation.x, p.rotation.y, p.rotation.z);
    q = l.multiply(q);
  }
  return q;
}

// ---- remote player smoothing ----
const INTERP_DELAY_MS = 150;   // draw other players this far behind real time (about one packet and a bit)
const MAX_GUESS_MS = 100;       // if an update is late, keep him moving for at most this long
const SNAP_KEEP = 20;          // how many recent positions to remember per player

// position at time t (ms), blended between the two packets around it.
// past the newest packet it holds the last position (no guessing), before the oldest it shows the oldest
function sampleSnaps(snaps, t) {
  if (!snaps || !snaps.length) return null;
  const n = snaps.length;
  if (t <= snaps[0].t) return snaps[0];
  if (t >= snaps[n - 1].t) {
    const a = snaps[n - 2], b = snaps[n - 1];
    const span = a ? b.t - a.t : 0;
    if (!b.moving || span < 10 || span > 150) return b;
    const k = Math.min(t - b.t, MAX_GUESS_MS) / span;
    return { x: b.x + (b.x - a.x) * k, y: b.y, z: b.z + (b.z - a.z) * k, f: b.f };
  }
  for (let i = 0; i < n - 1; i++) {
    const a = snaps[i], b = snaps[i + 1];
    if (t >= a.t && t <= b.t) {
      const k = (t - a.t) / Math.max(1, b.t - a.t);
      return {
        x: a.x + (b.x - a.x) * k,
        y: a.y + (b.y - a.y) * k,
        z: a.z + (b.z - a.z) * k,
        f: a.f + wrapAngle(b.f - a.f) * k
      };
    }
  }
  return snaps[n - 1];
}

function wrapAngle(d) {
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}


// ---------------------------------------------------------------
//  CHARACTER CLASS
// ---------------------------------------------------------------
let loadQueue = Promise.resolve();   // characters are copied one at a time, 50 ms apart

export class Character {
  constructor(scene, name = "player") {
    this.scene = scene;
    this.group = new TransformNode(name, scene);   // position = her feet

    this.model = null;
    this.nodeOrder = [];
    this.boneNodes = [];
    this.boneSet = new Set();
    this.charNodes = {};
    this.actions = {};
    this.current = null;
    this.currentName = "";
    this.loaded = false;
    this.disposed = false;
    this.gunInHand = false;   // false = gun on the back (default), true = gun in the right hand
    this.weaponUrl = "";      // model of the equipped weapon. "" = nothing equipped, so no gun at all
    this.gunToken = 0;        // bumps on every equip / unequip so a slow download can't bring back an old gun
    this.gunSkeletons = null;

    this.baseY = 0; this.fixY = 0; this.clipLow = sharedClipLow; this.clipSeen = sharedClipSeen; this.groundClip = null; this.groundT = 0;
    this.airTime = 0; this.minVy = 0; this.wasGrounded = true; this.landTimer = 0; this.inJump = false;
    this.sliding = false; this.slideTimer = 0; this.slideReq = false;
    this.slideDir = { x: 0, z: 0 };
    this.shootTimer = 0; this.reloadTimer = 0; this.reloadDur = 1; this.throwTimer = 0;
    this.grenadeTimer = 0; this.grenadeClip = "";

    // network (remote players only)
    this.target = null;     // where the server says her feet are
    this.net = null;        // latest state from the server
    this.placed = false;

    this.emote = null;       // the emote clip playing now (local character only)
    this.emoteCache = {};    // url -> loaded, retargeted clip
  }

  // ---------- bone matching ----------
  retarget(src, name) {
    const g = new AnimationGroup(name + "_" + this.group.name, this.scene);
    let matched = 0, unmatched = 0, fixed = 0;

    for (const ta of src.targetedAnimations) {
      if (ta.animation.targetProperty !== "rotationQuaternion") continue;
      const fromNode = ta.target;
      const cn = this.charNodes[cleanName(fromNode.name)];
      if (!cn) { unmatched++; continue; }

      const needsFix = cn.parent && fromNode.parent && !this.boneSet.has(cn.parent);
      let anim = sharedAnims.get(ta);
      if (anim) { g.addTargetedAnimation(anim, cn); matched++; continue; }
      anim = ta.animation.clone();

      if (needsFix) {
        const pc = chainQuat(cn.parent, this.group);
        const pf = chainQuat(fromNode.parent, null);
        const corr = Quaternion.Inverse(pc).multiply(pf);
        const keys = anim.getKeys().map(k => ({ frame: k.frame, value: corr.multiply(k.value) }));
        anim.setKeys(keys);
        fixed++;
      }

      sharedAnims.set(ta, anim);
      g.addTargetedAnimation(anim, cn);
      matched++;
    }

    if (matched < 10) {
      console.warn("Very few bones matched in '" + name + "' (" + matched + "), the animation skeleton and the character may not use the same bone names.");
      const sample = src.targetedAnimations.slice(0, 6).map(t => (t.target && t.target.name) + " [" + t.animation.targetProperty + "]");
      console.warn("First tracks in '" + name + "':", sample.join(", "), "| character bones look like:", Object.keys(this.charNodes).slice(0, 6).join(", "));
    }

    g.enableBlending = true;
    g.blendingSpeed = BLEND;
    return g;
  }

  // ---------- loading ----------
  fallbackCharacter() {
    const scene = this.scene;
    const body = MeshBuilder.CreateCapsule("fallbackBody", { height: PLAYER_HEIGHT, radius: 0.3 }, scene);
    const mat = new StandardMaterial("fallbackMat", scene);
    mat.diffuseColor = new Color3(0.23, 0.48, 0.84);
    body.material = mat;
    body.position.y = PLAYER_HEIGHT / 2;
    body.parent = this.group;

    const nose = MeshBuilder.CreateBox("fallbackNose", { width: 0.1, height: 0.1, depth: 0.25 }, scene);
    const mat2 = new StandardMaterial("fallbackMat2", scene);
    mat2.diffuseColor = new Color3(1, 0.33, 0.33);
    nose.material = mat2;
    nose.position.set(0, PLAYER_HEIGHT - 0.3, 0.3);
    nose.parent = this.group;
  }

  // loads one GLB per action and takes the first clip from each
  async loadClips() {
    const containers = {};
    const files = [...new Set(Object.values(ALL_ANIMS))];   // each file loaded once, even if used twice

    await Promise.all(files.map(async file => {
      try {
        containers[file] = await loadContainer(this.scene, ANIM_DIR, file);
      } catch (err) {
        console.warn("Animation file not loaded:", file, err);
      }
    }));

    if (this.disposed) return;

    for (const key of Object.keys(ALL_ANIMS)) {
      const container = containers[ALL_ANIMS[key]];
      const src = container && container.animationGroups[0];
      if (!src) { console.warn("No clip found for:", key, ANIMS[key]); continue; }
      this.actions[key] = this.retarget(src, key);
      if (key === "jump") console.log("jump clip is " + dur(this.actions[key]).toFixed(2) + " s long, a jump in the air lasts " + JUMP_AIR_TIME.toFixed(2) + " s");
    }
  }

  lowestBone() {
    this.group.computeWorldMatrix(true);
    this.model.computeWorldMatrix(true);
    for (const n of this.nodeOrder) n.computeWorldMatrix(true);
    let low = Infinity;
    for (const b of this.boneNodes) {
      const y = b.getAbsolutePosition().y;
      if (y < low) low = y;
    }
    return low - this.group.position.y;
  }

  // announce = true only for YOUR character (fires the "game-ready" event)
  async load(announce = false) {
    // this.fallbackCharacter(); return;
    const scene = this.scene;
    let res;
    try {
      const [dir, file] = splitUrl(CHARACTER_URL);
      res = await loadContainer(scene, dir, file);
    } catch (err) {
      console.error("Character failed to load (check the file name):", err);
      this.fallbackCharacter();
      return;
    }
    if (this.disposed) return;
    await (loadQueue = loadQueue.then(() => new Promise(r => setTimeout(r, 50))));
    if (this.disposed) return;
    res = copyModel(res);
    this.skeletons = res.skeletons;

    res.animationGroups.forEach(g => { g.stop(); g.dispose(); });

    const model = this.model = new TransformNode("model", scene);
    model.parent = this.group;

    // Measure the model with the group at 0,0,0 and not turned. A remote player's group is already at his
    // position, and measuring there moved his body away from him (towards the middle of the map).
    const savedPos = this.group.position.clone(), savedRotY = this.group.rotation.y;
    this.group.position.setAll(0);
    this.group.rotation.y = 0;
    this.group.computeWorldMatrix(true);

    for (const n of res.meshes.concat(res.transformNodes)) {
      if (!n.parent) n.parent = model;
    }

    updateTree(model);
    let box = boundsOf(res.meshes);
    const h = box.max.y - box.min.y;
    const s = PLAYER_HEIGHT / h;
    model.scaling.set(s, s, s);

    updateTree(model);
    box = boundsOf(res.meshes);
    model.position.x -= (box.min.x + box.max.x) / 2;
    model.position.z -= (box.min.z + box.max.z) / 2;
    model.position.y -= box.min.y;
    updateTree(model);
    this.baseY = model.position.y;

    this.group.position.copyFrom(savedPos);   // put him back where he really is
    this.group.rotation.y = savedRotY;
    updateTree(this.group);

    for (const m of res.meshes) {
      // only YOUR body skips the off-screen check, so players behind the camera are not drawn
      if (m.skeleton) m.alwaysSelectAsActiveMesh = this.group.name === "player";
    }

    this.nodeOrder = model.getChildTransformNodes(false);
    for (const n of res.transformNodes) this.charNodes[cleanName(n.name)] = n;
    const skel = res.skeletons[0];
    if (skel) {
      this.boneNodes = skel.bones.map(b => b.getTransformNode()).filter(Boolean);
      this.boneNodes.forEach(n => { this.charNodes[cleanName(n.name)] = n; this.boneSet.add(n); });
    }

    model.setEnabled(false);
    await this.loadClips();
    if (this.disposed) return;
    if (this.actions.idle) {
      this.actions.idle.start(true, 1.0);
      this.current = this.actions.idle; this.currentName = "idle";
    }
    model.setEnabled(true);
    this.loaded = true;
    if (this.weaponUrl) this.loadGun();   // nobody starts with a gun: only if a weapon was equipped before the character finished loading
    this.loadRest(announce);
  }

  async loadRest(announce) {
    if (announce) {
      console.log("animations loaded:", Object.keys(this.actions).join(", "));
      window.dispatchEvent(new Event("game-ready"));
    }
  }

    // attaches the gun to the right hand bone
  async loadGun() {
    const hand = this.charNodes["righthand"];
    const url = this.weaponUrl;
    if (!hand) console.warn("GUN: no righthand bone. Bones:", Object.keys(this.charNodes).join(", "));
    if (!hand || this.disposed || !url) return;
    const token = ++this.gunToken;

    let res;
    try {
      const [dir, file] = splitUrl(url);
      res = await loadContainer(this.scene, dir, file);
    } catch (err) {
      console.warn("Weapon failed to load:", url, err);
      return;
    }
    if (this.disposed || token !== this.gunToken) return;   // unequipped or swapped while it was downloading
    res = copyModel(res);
    this.gunSkeletons = res.skeletons.slice();
    this.skeletons.push(...res.skeletons);
    res.animationGroups.forEach(g => g.dispose());

    let gun = res.transformNodes.find(n => n.name === "Scorpion_Root");
    const tuned = !!gun;   // GUN_FIX / BACK_FIX numbers were made for the Scorpion only
    if (!gun) {   // any other weapon file: hold everything in it under one node
      const holder = new TransformNode("weaponRoot", this.scene);
      const top = res.rootNodes.find(n => n.name === "__root__");
      (top ? top.getChildren() : res.rootNodes).slice().forEach(n => { n.parent = holder; });
      gun = holder;
    }

    // the character is rescaled and its bones may carry their own scale, so measure the hand
    hand.computeWorldMatrix(true);
    const hs = new Vector3();
    hand.getWorldMatrix().decompose(hs);
    const f = this.model.scaling.x / hs.x;

    const offset = gun.position.clone();          // the hand offset saved from Blender
    gun.parent = hand;
    gun.position = offset.scale(0.01 * f);        // the file stores it in bone units (1 unit = 0.01 m)
    gun.scaling.setAll(f * GUN_SCALE);

    // remember the file's own placement (used when GUN_FIX is null)
    const filePose = {
      pos: gun.position.clone(), scale: gun.scaling.x,
      rotQ: gun.rotationQuaternion ? gun.rotationQuaternion.clone() : null,
      rot: gun.rotation.clone()
    };
    this.gunPoses = {
      hand: GUN_FIX && tuned ? { pos: GUN_FIX.pos, rot: GUN_FIX.rot, scale: GUN_FIX.scale } : { file: filePose, scale: filePose.scale }
    };

    // the back bone. Its own scale is measured so the gun keeps the same visible size as in the hand
    let back = null;
    for (const n of BACK_BONES) { if (this.charNodes[n]) { back = this.charNodes[n]; break; } }
    if (!back) console.warn("No back bone found for the gun (tried " + BACK_BONES.join(", ") + "), the gun will stay on the hand bone");
    let backScale = tuned ? BACK_FIX.scale : null;
    if (back && backScale == null) {
      back.computeWorldMatrix(true);
      const bs = new Vector3();
      back.getWorldMatrix().decompose(bs);
      backScale = this.gunPoses.hand.scale * hs.x / bs.x;
    }
    this.gunPoses.back = { pos: BACK_FIX.pos, rot: BACK_FIX.rot, scale: backScale == null ? this.gunPoses.hand.scale : backScale };
    this.gunHandBone = hand;
    this.gunBackBone = back || hand;

    this.gun = gun;                                 // game.js tuner (press T) uses this
    this.unitsPerMeter = 1 / hs.x;                  // how many hand-bone units make one metre
    this.applyGunPose();                            // starts on the back (or in the hand if a switch came in early)

    console.log("GUN loaded:", url, "tuned:", tuned, "meshes:", gun.getChildMeshes().length, "scale:", gun.scaling.x);

    // throw away the empty skeleton copy that came inside the gun file
    res.rootNodes.forEach(n => { if (n.name === "__root__") n.dispose(); });
  }

  // equip a weapon by its model URL, or pass "" / null to unequip (the gun is gone from the character)
  setWeapon(url) {
    url = url || "";
    if (url === this.weaponUrl) return;
    const inHand = this.gunInHand;
    this.removeGun();
    this.weaponUrl = url;
    this.gunInHand = inHand && !!url;          // swapping one gun for another keeps it in the hand
    if (url && this.loaded) this.loadGun();
  }

  removeGun() {
    this.gunToken++;                           // cancels a gun that is still downloading
    this.weaponUrl = "";
    if (this.gun) { this.gun.dispose(false, false); }
    if (this.gunSkeletons) {
      this.gunSkeletons.forEach(sk => sk.dispose());
      this.skeletons = this.skeletons.filter(sk => !this.gunSkeletons.includes(sk));
    }
    this.gun = null; this.gunPoses = null; this.gunSkeletons = null;
    this.gunHandBone = this.gunBackBone = null;
    this.gunInHand = false;
  }

  // true = gun in the right hand, false = gun on the back
  setGunInHand(v) {
    this.gunInHand = !!v;
    this.applyGunPose();
  }

  applyGunPose() {
    const gun = this.gun;
    if (!gun || !this.gunPoses) return;
    const p = this.gunInHand ? this.gunPoses.hand : this.gunPoses.back;
    gun.parent = this.gunInHand ? this.gunHandBone : this.gunBackBone;
    if (p.file) {                                   // no GUN_FIX: use the file's own placement
      gun.position.copyFrom(p.file.pos);
      if (p.file.rotQ) gun.rotationQuaternion = p.file.rotQ.clone();
      else { gun.rotationQuaternion = null; gun.rotation.copyFrom(p.file.rot); }
      gun.scaling.setAll(p.scale);
    } else {
      gun.position.set(...p.pos);
      gun.rotationQuaternion = null;
      gun.rotation.set(...p.rot);
      gun.scaling.setAll(p.scale);
    }
  }

  // ---------- actions ----------
  playShoot(t = 0.2) { this.shootTimer = t; }
  playThrow() { const a = this.actions.throwWall; this.throwTimer = a ? dur(a) : 0; }   // plays the whole clip once
  isThrowing() { return this.throwTimer > 0; }
  isShooting() { return this.shootTimer > 0; }
  // clip = "grenadeStand" | "grenadeCrouch" | "grenadeRun". Returns how long the throw lasts (seconds)
  playGrenade(clip) {
    const a = this.actions[clip];
    this.grenadeClip = clip;
    this.grenadeTimer = a ? dur(a) : 0.8;
    return this.grenadeTimer;
  }
  playReload(t) { this.reloadTimer = t; this.reloadDur = t; }
  stopReload() { this.reloadTimer = 0; }
  isReloading() { return this.reloadTimer > 0; }
  requestSlide() { this.slideReq = true; }
  slideVelocity() {
    return this.sliding ? { x: this.slideDir.x * SLIDE_SPEED, z: this.slideDir.z * SLIDE_SPEED } : null;
  }
  isSliding() { return this.sliding; }

  // ---------- every frame ----------
  // shooting while moving sideways with the rifle out: returns the strafe clip name, or null
  strafeName(s) {
    if (!this.gunInHand || !s.moving || this.shootTimer <= 0 || s.moveAngle === undefined || s.stance !== "stand") return null;
    let rel = s.moveAngle - s.facing;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    const side = Math.abs(rel);
    if (side > STRAFE_MIN && side < STRAFE_MAX) return rel > 0 ? "rifleStrafeRight" : "rifleStrafeLeft";
    return null;
  }

  pickState(s) {
    const rifle = this.gunInHand;   // gun in her hand = rifle animations
    if (!s.grounded) {
      if (s.dropping) return "fall";   // only the initial sky drop plays the fall animation
      if (this.airTime > 0.12) return rifle ? "rifleJump" : "jump";   // ignore tiny 1-frame "not grounded" flickers while running
    }
    if (this.landTimer > 0 && !s.moving) return "land";
    if (s.stance === "lay") return "layIdle";
    if (s.stance === "crouch") return s.moving ? "crouchWalk" : "crouchIdle";
    if (s.moving) {
      const strafe = this.strafeName(s);   // shooting while moving left/right: she faces the aim, so play the strafe clip
      if (strafe) return strafe;
      if (rifle) return s.sprint ? "rifleRun" : "rifleWalk";
      return s.sprint ? "run" : "walk";
    }
    return rifle ? "rifleIdle" : "idle";
  }

  switchTo(name) {
    if (name === this.currentName) return;
    const next = this.actions[name];
    if (!next) return;
    if (DEBUG_ANIM) console.log("anim:", this.currentName, "->", name);
    if (this.current) this.current.stop();
    next.start(!ONCE.has(name), 1.0);
    this.current = next; this.currentName = name;
  }

  // s = { grounded, vy, speed, moving, stance, sprint, facing, dropping }
  update(dt, s) {
    if (!this.model) return;

    if (s.grounded) {
      if (!this.wasGrounded && Math.min(this.minVy, s.vy) < -10 && this.actions.land) {
        this.landTimer = dur(this.actions.land) * 0.7;
      }
      this.minVy = 0; this.airTime = 0; this.inJump = false;
    } else {
      this.airTime += dt;
      this.minVy = Math.min(this.minVy, s.vy);
    }
    this.wasGrounded = s.grounded;
    if (this.landTimer > 0) this.landTimer -= dt;
    if (s.moving) this.landTimer = 0;

    if (this.sliding) {
      this.slideTimer -= dt;
      if (this.slideTimer <= 0 || this.airTime > 0.15) this.sliding = false;
    }
    if (this.slideReq && !this.sliding && this.actions.slide && s.grounded && s.moving && s.sprint && s.stance === "stand") {
      this.sliding = true;
      this.slideTimer = SLIDE_TIME;
      this.slideDir = { x: Math.sin(s.facing), z: Math.cos(s.facing) };
    }
    this.slideReq = false;

    if (this.shootTimer > 0) this.shootTimer -= dt;
    if (this.reloadTimer > 0) this.reloadTimer -= dt;
    if (this.throwTimer > 0) this.throwTimer -= dt;
    if (this.grenadeTimer > 0) this.grenadeTimer -= dt;

    const canAct = s.grounded && s.stance === "stand";
    let name = this.sliding ? "slide"
      : (this.grenadeTimer > 0 && s.grounded && s.stance !== "lay") ? this.grenadeClip
      : (this.throwTimer > 0 && canAct && this.actions.throwWall) ? "throwWall"
      : (this.reloadTimer > 0 && canAct) ? (s.moving ? "reload" : "standReload")
      : (this.shootTimer > 0 && canAct) ? (this.strafeName(s) || "standShoot")
      : this.pickState(s);
    while (!this.actions[name] && FALLBACK[name]) name = FALLBACK[name];
    // an emote keeps playing until it ends or the player moves, jumps, shoots, reloads, or lies down
    if (this.emote) {
      if (s.moving || !s.grounded || this.sliding || this.shootTimer > 0 || this.reloadTimer > 0 ||
          this.throwTimer > 0 || this.grenadeTimer > 0 || s.stance !== "stand") this.stopEmote();
    }
    if (!this.emote) this.switchTo(name);

    const cur = this.current, cn = this.currentName;
    if (cur) {
      if (cn === "run" || cn === "rifleRun") {
        cur.speedRatio = Math.min(2.5, Math.max(0.5, s.speed / (ANIM_SPEED.run * K)));
      } else if (cn === "rifleWalk" || cn === "rifleStrafeLeft" || cn === "rifleStrafeRight") {
        cur.speedRatio = Math.min(1.3, Math.max(0.4, s.speed / (ANIM_SPEED.walk * K)));
      } else if (ANIM_SPEED[cn]) {
        cur.speedRatio = Math.min(1.3, Math.max(0.4, s.speed / (ANIM_SPEED[cn] * K)));
      }
      if (cn === "jump" || cn === "rifleJump") cur.speedRatio = Math.min(JUMP_MAX_SPEED, dur(cur) / JUMP_AIR_TIME * JUMP_ANIM_SCALE);
      if (cn === "reload" || cn === "standReload") cur.speedRatio = Math.min(1, dur(cur) / this.reloadDur);
    }

    // Each clip remembers how low its lowest bone gets (measured with the model at its base height).
    // That number is fixed for the clip, so the character can't bob or float, and new clips just work.
    this.model.position.y = this.baseY;
    if (cn !== this.groundClip) { this.groundClip = cn; this.groundT = 0; }
    this.groundT += dt;
    if (!this.lowDetail && s.grounded && this.groundT > 0.2 && (this.clipSeen[cn] || 0) < 2.5) {   // skip the blend, measure ~2.5s per clip
      this.clipSeen[cn] = (this.clipSeen[cn] || 0) + dt;
      // PERF: lowestBone() recomputes the whole skeleton's matrices. Doing that EVERY frame for 2.5 s each time a new clip
      // first plays (standShoot, strafe clips...) made the first shots lag. 12 samples a second finds the same lowest point.
      this.measureAcc = (this.measureAcc || 0) + dt;
      if (this.measureAcc >= 1 / 12 || this.clipLow[cn] === undefined) {
        this.measureAcc = 0;
        const low = this.lowestBone();
        if (this.clipLow[cn] === undefined || low < this.clipLow[cn]) this.clipLow[cn] = low;
      }
    }
    if (s.grounded && this.clipLow[cn] !== undefined) {
      const sole = SOLE_OVERRIDE[cn] ?? SOLE_HEIGHT;
      const target = Math.max(-PLAYER_HEIGHT * 0.6, Math.min(0.3, sole - this.clipLow[cn]));
      this.fixY += (target - this.fixY) * Math.min(1, dt * GROUND_RATE);
    }
    this.model.position.y = this.baseY + this.fixY;
  }

  // ---------- emotes (animation-only GLB from R2, retargeted like every other clip) ----------
  async loadEmote(url) {
    const i = url.lastIndexOf("/");
    const c = await loadContainer(this.scene, url.slice(0, i + 1), url.slice(i + 1));
    const src = c.animationGroups[0];
    return src ? this.retarget(src, "emote") : null;
  }

  async playEmote(url) {
    if (!this.model || !url) return;
    url = String(url).replace(/\s+/g, "");                       // a stray space in the saved path would give "Not Found"
    if (!this.emoteCache[url]) this.emoteCache[url] = this.loadEmote(url).catch(e => { delete this.emoteCache[url]; console.warn("emote failed to load", url, e); return null; });
    const g = await this.emoteCache[url];
    if (!g || !this.model) return;
    if (this.current) this.current.stop();
    this.emote = g;
    this.current = g; this.currentName = "emote";
    g.start(false, 1.0);
    g.onAnimationGroupEndObservable.addOnce(() => { if (this.emote === g) this.stopEmote(); });
  }

  // the next frame's normal state takes over again
  stopEmote() {
    if (!this.emote) return;
    this.emote.stop();
    this.emote = null;
    this.current = null; this.currentName = "";
  }

  // ---------- remote players ----------
  // called when a "state" message arrives from the server
  applyNet(msg) {
    const prev = this.net;
    this.target = new Vector3(msg.x, msg.y, msg.z);
    this.net = msg;
    // keep recent positions with the time they arrived; tick() draws her a little behind real time
    // so the gaps between packets are filled in with smooth movement
    if (!this.snaps) this.snaps = [];
    const now = performance.now();
    let t = now;
    if (Number.isFinite(msg.ts)) {
      // turn his clock into mine, using the fastest delivery seen, so bunched packets keep their real spacing
      const off = now - msg.ts;
      if (this.clockOff === undefined || off - this.clockOff > 1000) this.clockOff = off;
      else this.clockOff = Math.min(this.clockOff + 1, off);
      t = msg.ts + this.clockOff;
    }
    let last = this.snaps[this.snaps.length - 1];
    if (last && Math.hypot(msg.x - last.x, msg.z - last.z) > 8) { this.snaps.length = 0; last = null; }   // real teleport: don't slide
    if (last && t - last.t > 200) this.snaps.push({ ...last, t: t - 50, moving: false });                // he was standing still: start from there
    this.snaps.push({ t, x: msg.x, y: msg.y, z: msg.z, f: msg.facing || 0, moving: !!msg.moving });
    while (this.snaps.length > SNAP_KEEP) this.snaps.shift();

    // which weapon this player has equipped (a path on R2, "" = none). Only files from our own R2 bucket are accepted.
    if (typeof msg.weapon === "string") {
      const p = msg.weapon.replace(/^\/+/, "");
      const ok = p && !p.includes("..") && /\.(glb|gltf)$/i.test(p);
      this.setWeapon(ok ? WEAPON_BASE + p : "");
    }

    // gun in hand / on back
    if (typeof msg.gunHand === "boolean" && msg.gunHand !== this.gunInHand) this.setGunInHand(msg.gunHand);

    // slide starts: only on the moment it begins
    if (msg.sliding && !(prev && prev.sliding)) this.requestSlide();

    // shooting: keep refreshing while messages say she's firing
    if (msg.shooting) this.playShoot(0.25);

    // gloo wall throw: only at the moment it starts
    if (msg.throwing && !(prev && prev.throwing)) this.playThrow();

    // grenade throw: only at the moment it starts
    if (msg.grenade && !(prev && prev.grenade)) this.playGrenade(msg.grenade);

    // reload starts / gets cancelled
    if (msg.reload > 0 && !(prev && prev.reload > 0)) this.playReload(msg.reload);
    if (!(msg.reload > 0) && prev && prev.reload > 0) this.stopReload();
  }

  // call every frame for remote players: glide to the position + play the animation
  tick(dt) {
    if (!this.loaded || !this.target || !this.net) return;
    const g = this.group, n = this.net;
    if (!this.placed) {
      g.position.copyFrom(this.target);
      g.rotation.y = n.facing || 0;
      this.placed = true;
      this.snaps = [this.snaps[this.snaps.length - 1]];   // start the buffer from the new spot
    } else {
      const p = sampleSnaps(this.snaps, performance.now() - INTERP_DELAY_MS);
      if (p) {
        g.position.set(p.x, p.y, p.z);
        g.rotation.y = p.f;
      }
    }
    this.update(dt, {
      grounded: n.grounded !== false, vy: n.vy || 0, speed: n.speed || 0,
      moving: !!n.moving, stance: n.stance || "stand", sprint: !!n.sprint, facing: n.facing || 0,
      moveAngle: n.moveAngle,
      dropping: !!n.dropping
    });
    this.freezeIfHidden();
  }

  // hidden players (too far away, or dead) stop animating: Babylon would otherwise keep moving their bones
  freezeIfHidden() {
    if (!this.group.isEnabled() || this.lowDetail) {
      if (this.current) { this.current.pause(); this.frozen = this.current; }
    } else if (this.frozen) {
      if (this.frozen === this.current) this.current.play(!ONCE.has(this.currentName) && this.currentName !== "emote");
      this.frozen = null;
    }
  }

  dispose() {
    this.disposed = true;
    for (const k in this.actions) this.actions[k].dispose();
    for (const url in this.emoteCache) this.emoteCache[url].then(g => g && g.dispose());
    this.skeletons?.forEach(s => s.dispose());
    this.group.dispose();
  }
}


// ---------------------------------------------------------------
//  YOUR character: same exports as before, so game.js keeps working
// ---------------------------------------------------------------
export let group = null;       // position = her feet (game.js moves this)
let local = null;

const CHARACTER_TIMEOUT = 60000;   // ms: give up if your character still isn't ready (raise it if slow phones hit this)

// throws when YOUR character can't be loaded, so nobody enters the game as a capsule
export async function loadCharacter(sc) {
  local = new Character(sc, "player");
  group = local.group;
  let timer;
  try {
    await Promise.race([
      local.load(true),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), CHARACTER_TIMEOUT); })
    ]);
    if (!local.loaded || !local.actions.idle) throw new Error("model or idle animation missing");
  } catch (e) {
    local.disposed = true;          // a download that finishes late is ignored
    const err = new Error("Character failed to load: " + (e && e.message || e));
    err.character = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function playShoot(t = 0.2) { local?.playShoot(t); }
export function playGrenade(clip) { return local ? local.playGrenade(clip) : 0; }
export function playThrow() { local?.playThrow(); }
export function isThrowing() { return local ? local.isThrowing() : false; }
export function isShooting() { return local ? local.isShooting() : false; }
export function playReload(t) { local?.playReload(t); }
export function stopReload() { local?.stopReload(); }
export function isReloading() { return local ? local.isReloading() : false; }
export function requestSlide() { local?.requestSlide(); }
export function slideVelocity() { return local ? local.slideVelocity() : null; }
export function isSliding() { return local ? local.isSliding() : false; }
export function update(dt, s) { local?.update(dt, s); }
export function getLocal() { return local; }
export function setWeapon(url) { local?.setWeapon(url); }