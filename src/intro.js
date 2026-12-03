// CINEMATIC ENTRANCE: eyes open on a close-up of the face, then the camera pulls out into the sky dive
import { Vector3, Quaternion } from "@babylonjs/core";

// ---- numbers you can change ----
const BLACK = 0.8;        // seconds of black before the eyes move (raise if your loading screen fades slowly)
const OPEN = 2.4;         // eye opening with blinks
const HOLD = 1.8;         // close-up on the face
const PULL = 1.8;         // pull back to the normal camera
const CAM_FRONT = 0.12;   // metres in front of the face (0 = pure side view, bigger = turns toward a front view)
const CAM_SIDE = 0.85;    // metres to the side of the face (negative = other side)
const CAM_UP = -0.02;     // camera height vs the look point (negative = looking up at the face)
const LOOK_UP = 0.09;     // look point above the head bone, so the face is centred and not the chin
const SLOW = 0.15;        // animation speed during the close-up
// bend in degrees for each bone. Make them negative if she bends backwards
const BEND = [
  { names: ["spine_01", "Spine", "mixamorig:Spine"], deg: 10 },
  { names: ["spine_02", "Spine1", "mixamorig:Spine1"], deg: 12 },
  { names: ["spine_03", "Spine2", "mixamorig:Spine2"], deg: 10 },
  { names: ["neck_01", "neck", "Neck", "mixamorig:Neck"], deg: 15 },
  { names: ["head", "Head", "mixamorig:Head"], deg: 20 }
];

let s = null;   // the running intro, or null

const wrapPi = x => { while (x > Math.PI) x -= 2 * Math.PI; while (x < -Math.PI) x += 2 * Math.PI; return x; };
const smooth = u => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };

// how far the eyes are open (0 shut, 1 open) at each moment of OPEN: two blinks, then wide
const LIDS = [[0, 0], [0.22, 0.28], [0.34, 0], [0.55, 0.55], [0.66, 0.08], [1, 1]];
function lidAt(u) {
  for (let i = 1; i < LIDS.length; i++) {
    const [a, va] = LIDS[i - 1], [b, vb] = LIDS[i];
    if (u <= b) return va + (vb - va) * smooth((u - a) / (b - a));
  }
  return 1;
}

function makeOverlay() {
  const style = document.createElement("style");
  style.textContent = `
    body.cine * { visibility: hidden !important; }
    body.cine #game, body.cine #game canvas, body.cine .cine-layer, body.cine .cine-layer * { visibility: visible !important; }
    .cine-layer { position: fixed; inset: 0; z-index: 99999; overflow: hidden; pointer-events: none; }
    .cine-lid { position: absolute; left: -20%; width: 140%; height: 75%; background: #000; filter: blur(18px); }
    .cine-top { top: -12%; border-radius: 0 0 50% 50% / 0 0 30% 30%; }
    .cine-bot { bottom: -12%; border-radius: 50% 50% 0 0 / 30% 30% 0 0; }
    .cine-bar { position: absolute; left: 0; width: 100%; height: 9%; background: #000; }`;
  document.head.appendChild(style);
  const root = document.createElement("div");
  root.className = "cine-layer";
  const add = (cls, css) => {
    const d = document.createElement("div");
    d.className = cls;
    if (css) d.style.cssText = css;
    root.appendChild(d);
    return d;
  };
  const top = add("cine-lid cine-top"), bot = add("cine-lid cine-bot");
  const barT = add("cine-bar", "top:0"), barB = add("cine-bar", "bottom:0");
  document.body.appendChild(root);
  document.body.classList.add("cine");
  return { root, style, top, bot, barT, barB };
}

export function introActive() { return !!s; }

export function startIntro(scene, getChar, getFacing) {
  const ui = makeOverlay();
  s = { scene, getChar, getFacing, ui, t: 0, k: 1, bones: null, obs: null };
  scene.animationTimeScale = SLOW;
  s.obs = scene.onAfterAnimationsObservable.add(bendBody);   // runs after the animation, so the bend stays on top
  s.onTap = () => { if (s) s.t = Math.max(s.t, BLACK + OPEN + HOLD); };   // tap to skip to the pull back
  window.addEventListener("pointerdown", s.onTap, true);   // listens only: the touch still reaches the camera controls
}

function findBones() {
  const ch = s.getChar();
  if (!ch || !ch.charNodes || !Object.keys(ch.charNodes).length) return null;
  const list = [];
  for (const b of BEND) {
    const name = b.names.find(n => ch.charNodes[n]);
    if (name) list.push({ node: ch.charNodes[name], deg: b.deg, base: new Quaternion(), wrote: null });
  }
  console.log("intro: bending", list.length, "bones. Available:", Object.keys(ch.charNodes).join(", "));
  return list;
}

function bendBody() {
  if (!s) return;
  if (!s.bones) s.bones = findBones();
  if (!s.bones) return;
  const a = s.getFacing();
  const axis = new Vector3(Math.cos(a), 0, -Math.sin(a));   // her left-right axis
  const parentRot = new Quaternion();
  for (const b of s.bones) {
    const n = b.node;
    if (!n.rotationQuaternion) n.rotationQuaternion = Quaternion.FromEulerVector(n.rotation);
    // if the animation did not rewrite this bone, start from the old base so the bend never piles up
    if (!b.wrote || !n.rotationQuaternion.equals(b.wrote)) b.base.copyFrom(n.rotationQuaternion);
    n.parent.computeWorldMatrix(true);
    n.parent.getWorldMatrix().decompose(undefined, parentRot);
    const turn = Quaternion.RotationAxis(axis, b.deg * s.k * Math.PI / 180);
    const q = Quaternion.Inverse(parentRot).multiply(turn).multiply(parentRot).multiply(b.base);
    n.rotationQuaternion.copyFrom(q);
    b.wrote = q;
    n.computeWorldMatrix(true);
  }
}

function end() {
  const { scene, obs, ui, bones } = s;
  window.removeEventListener("pointerdown", s.onTap, true);
  scene.onAfterAnimationsObservable.remove(obs);
  if (bones) for (const b of bones) if (b.wrote) b.node.rotationQuaternion.copyFrom(b.base);
  scene.animationTimeScale = 1;
  ui.root.remove();
  ui.style.remove();
  document.body.classList.remove("cine");
  s = null;
}

// call every frame, AFTER the normal camera has been placed
export function tickIntro(dt, camera, feet, scale = 1) {
  if (!s) return;
  s.t += Math.min(dt, 0.05);   // a slow first frame must not skip the intro
  const open = lidAt((s.t - BLACK) / OPEN);
  const pull = smooth((s.t - BLACK - OPEN - HOLD) / PULL);
  s.k = 1 - pull;
  s.scene.animationTimeScale = SLOW + (1 - SLOW) * pull;

  s.ui.top.style.transform = "translateY(" + (-open * 115) + "%)";
  s.ui.bot.style.transform = "translateY(" + (open * 115) + "%)";
  s.ui.barT.style.transform = "translateY(" + (-pull * 100) + "%)";
  s.ui.barB.style.transform = "translateY(" + (pull * 100) + "%)";

  const head = s.getChar()?.charNodes?.["head"] || s.getChar()?.charNodes?.["Head"];
  const hp0 = head ? head.getAbsolutePosition() : feet.add(new Vector3(0, 1.5, 0));
  const hp = hp0.add(new Vector3(0, LOOK_UP * scale, 0));
  const a = s.getFacing(), fx = Math.sin(a), fz = Math.cos(a);
  const push = 1 - 0.15 * smooth((s.t - BLACK) / (OPEN + HOLD));   // slow creep toward the face
  const shot = new Vector3(
    hp.x + (fx * CAM_FRONT + fz * CAM_SIDE) * push * scale,
    hp.y + CAM_UP * scale,
    hp.z + (fz * CAM_FRONT - fx * CAM_SIDE) * push * scale
  );

  const gamePos = camera.position.clone();
  const gameLook = gamePos.add(camera.getForwardRay(1).direction.scale(Vector3.Distance(gamePos, hp)));
  const gameFov = camera.fov;
  // pull back by swinging AROUND her head (never through the front) from the side shot to the game camera
  const a1 = Math.atan2(shot.z - hp.z, shot.x - hp.x), a2 = Math.atan2(gamePos.z - hp.z, gamePos.x - hp.x);
  const r1 = Math.hypot(shot.x - hp.x, shot.z - hp.z), r2 = Math.hypot(gamePos.x - hp.x, gamePos.z - hp.z);
  let da = wrapPi(a2 - a1);
  const aFront = Math.atan2(fz, fx), toFront = wrapPi(aFront - a1);
  if (Math.sign(toFront) === Math.sign(da) && Math.abs(toFront) < Math.abs(da)) da -= Math.sign(da) * 2 * Math.PI;   // that arc crosses the front: go the other way
  const ang = a1 + da * pull, rad = r1 + (r2 - r1) * pull;
  camera.position.set(hp.x + Math.cos(ang) * rad, shot.y + (gamePos.y - shot.y) * pull, hp.z + Math.sin(ang) * rad);
  camera.setTarget(Vector3.Lerp(hp, gameLook, pull));
  camera.fov = 35 * Math.PI / 180 * (1 - pull) + gameFov * pull;

  if (pull >= 1) end();
}