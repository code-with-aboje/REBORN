// src/faceview.js
// Live face view for calls: a small second camera looks at a player's head,
// and its picture is drawn inside a box on the screen.
// The box is any HTML element (for example the call box). If you give none, a test box appears.
import { FreeCamera, Vector3, Viewport } from "@babylonjs/core";
import { FACING_OFFSET, PLAYER_HEIGHT } from "./config.js";

// ---- numbers you can change ----
const FACE_DIST = 0.4;     // how far the camera is from the face (times her height). Bigger = see more
const FACE_UP = 0.05;      // look a little above the head bone (times her height)
const FACE_FOV = 0.6;      // how wide the view is (radians)
const FACE_FLIP = 1;       // if you see the BACK of the head, change this to -1
const SMOOTH_HEIGHT = 3;   // lower = smoother (less bounce when she walks), higher = follows faster
const SMOOTH_TURN = 6;     // same, for when she turns
// --------------------------------

let scene = null, cam = null, mainCam = null, who = null, box = null, ownBox = false;
let hSmooth = null, aSmooth = 0, lastT = 0;   // eased head height and facing
const look = new Vector3();

// a plain box used for testing, when no element is given
function makeBox() {
  const b = document.createElement("div");
  b.style.cssText = "position:absolute;left:50%;top:140px;transform:translateX(-50%);" +
    "width:110px;height:110px;border:2px solid #19c8ff;box-shadow:0 0 12px rgba(25,200,255,.6);" +
    "pointer-events:none;z-index:5";
  document.getElementById("game").appendChild(b);
  return b;
}

// character = a Character from player.js, el = the box to draw inside (optional)
export function startFaceView(sceneArg, character, el) {
  stopFaceView();
  scene = sceneArg;
  who = character;
  mainCam = scene.activeCamera;
  hSmooth = null;
  lastT = performance.now();

  cam = new FreeCamera("faceCam", new Vector3(0, 2, 0), scene);
  cam.fov = FACE_FOV;
  cam.minZ = 0.05;
  cam.maxZ = 3000;
  cam.viewport = new Viewport(0, 0, 0.01, 0.01);   // moved into the box every frame

  box = el || makeBox();
  ownBox = !el;
  scene.activeCameras = [mainCam, cam];             // draw the normal view, then the face on top
}

export function stopFaceView() {
  if (!cam) return;
  scene.activeCameras = [];
  scene.activeCamera = mainCam;
  cam.dispose();
  if (ownBox && box) box.remove();
  cam = null; box = null; who = null; ownBox = false;
}

// call this every frame, just before the scene is drawn
export function updateFaceView() {
  if (!cam) return;
  if (!who || who.disposed) { stopFaceView(); return; }   // that player left
  if (!who.loaded) return;

  scene.activeCamera = mainCam;     // keeps tapping and picking working on the main view

  const now = performance.now();
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;

  // where the head is. The sideways position follows her body (which glides smoothly),
  // and the height is eased, so the bounce of her steps is not shown
  const g = who.group.position;
  const head = who.charNodes["head"];
  const headH = head ? head.getAbsolutePosition().y - g.y : PLAYER_HEIGHT * 0.9;
  const target = who.group.rotation.y - FACING_OFFSET;
  if (hSmooth === null) { hSmooth = headH; aSmooth = target; }
  hSmooth += (headH - hSmooth) * Math.min(1, dt * SMOOTH_HEIGHT);
  let diff = target - aSmooth;                       // which way she faces, also eased
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  aSmooth += diff * Math.min(1, dt * SMOOTH_TURN);
  look.set(g.x, g.y + hSmooth + PLAYER_HEIGHT * FACE_UP, g.z);

  // the camera stands in front of the face, looking at it
  const a = aSmooth;
  const d = PLAYER_HEIGHT * FACE_DIST * FACE_FLIP;
  cam.position.set(look.x + Math.sin(a) * d, look.y, look.z + Math.cos(a) * d);
  cam.setTarget(look);

  // put the camera's picture exactly inside the box
  const r = box.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  const c = scene.getEngine().getRenderingCanvas().getBoundingClientRect();
  const vp = cam.viewport;
  vp.x = (r.left - c.left) / c.width;
  vp.y = 1 - (r.bottom - c.top) / c.height;
  vp.width = r.width / c.width;
  vp.height = r.height / c.height;
}