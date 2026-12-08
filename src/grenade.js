// ---------------------------------------------------------------
//  GRENADE: the dotted aim arc and the flying grenade (looks only, no damage yet)
// ---------------------------------------------------------------
import { Vector3, Color3, MeshBuilder, StandardMaterial } from "@babylonjs/core";
import * as Physics from "./physics.js";

const POWER = 18;      // throw speed: bigger = farther
const GRAVITY = 20;    // bigger = the arc drops sooner
const STEP = 0.05;     // seconds between two points of the path
const MAX_STEPS = 60;

let dots = null, ball = null, flight = null;
const path = Array.from({ length: MAX_STEPS + 1 }, () => new Vector3());
let count = 0;

function init(scene) {
  if (dots) return;
  const mat = new StandardMaterial("nadeDotMat", scene);
  mat.emissiveColor = new Color3(1, 1, 1);
  mat.disableLighting = true;
  dots = path.map((_, i) => {
    const d = MeshBuilder.CreateSphere("nadeDot" + i, { diameter: 0.12, segments: 4 }, scene);
    d.material = mat;
    d.isPickable = false;
    d.setEnabled(false);
    return d;
  });
  const green = new StandardMaterial("nadeMat", scene);
  green.diffuseColor = new Color3(0.2, 0.35, 0.15);
  ball = MeshBuilder.CreateSphere("nade", { diameter: 0.25, segments: 8 }, scene);
  ball.material = green;
  ball.isPickable = false;
  ball.setEnabled(false);
}

// works out the curve from "start", toward yaw (left/right) and angle (up/down)
function buildPath(start, yaw, angle) {
  const flat = Math.cos(angle) * POWER;
  const vx = -Math.sin(yaw) * flat, vz = -Math.cos(yaw) * flat;
  let vy = Math.sin(angle) * POWER;
  path[0].copyFrom(start);
  count = 1;
  while (count <= MAX_STEPS) {
    const a = path[count - 1], b = path[count];
    vy -= GRAVITY * STEP;
    b.set(a.x + vx * STEP, a.y + vy * STEP, a.z + vz * STEP);
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    const hit = Physics.raycast(a.x, a.y, a.z, dx / len, dy / len, dz / len, len);
    if (hit >= 0) {                       // stop the line at the ground or a wall
      b.set(a.x + dx / len * hit, a.y + dy / len * hit, a.z + dz / len * hit);
      count++;
      return;
    }
    count++;
  }
}

export function showArc(scene, start, yaw, angle) {
  init(scene);
  buildPath(start, yaw, angle);
  dots.forEach((d, i) => {
    const on = i > 0 && i < count && (i % 2 === 0 || i === count - 1);   // every 2nd point = dotted
    d.setEnabled(on);
    if (on) d.position.copyFrom(path[i]);
  });
}

export function hideArc() {
  dots?.forEach(d => d.setEnabled(false));
}

export function launch(scene, start, yaw, angle) {
  init(scene);
  buildPath(start, yaw, angle);
  flight = { t: 0, pts: path.slice(0, count).map(p => p.clone()) };
  ball.position.copyFrom(start);
  ball.setEnabled(true);
}

export function tickGrenade(dt) {
  if (!flight) return;
  flight.t += dt;
  const f = flight.t / STEP, i = Math.floor(f);
  if (i >= flight.pts.length - 1) { flight = null; ball.setEnabled(false); return; }
  Vector3.LerpToRef(flight.pts[i], flight.pts[i + 1], f - i, ball.position);
}