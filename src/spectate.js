// SPECTATE (Planet Doom): after you die you watch another player until you press REVIVE.
// The server decides WHO you watch (see "SPECTATE" in server.js); this file shows it.
import { Vector3 } from "@babylonjs/core";
import * as C from "./config.js";
import * as Physics from "./physics.js";

let ctx = null;          // what game.js gives us, see initSpectate
let active = false;
let targetId = null;
let aimed = false;       // has the camera jumped to this target's view yet?
let yaw = 0, pitch = 0.1; // the watched player's camera angle, smoothed
let reviveTimer = null;
let ui = null, nameEl, prevBtn, nextBtn, reviveBtn, cross = null, blood = null;
let bloodHp = 1;          // health (0..1) of the player I watch, from his last "hit" message

const hold = new Vector3();   // the point the camera looks around (stays put if the target vanishes)
const head = new Vector3(), dir = new Vector3();

export function initSpectate(options) { ctx = options; }   // { others, otherNet, send, shoulder }
export const spectating = () => active;
export const spectateTarget = () => active ? targetId : null;

// position of the player being watched, or null. game.js uses it to load and show things around HIM
export function spectateFocus() {
  if (!active) return null;
  const o = ctx.others[targetId];
  return o && o.group && ctx.otherNet[targetId] ? o.group.position : hold;
}

// message from the server: { target, name, count }
export function onSpectate(msg, canvas, myPos) {
  if (!active) {
    active = true;
    hold.copyFrom(myPos);
    buildUi();
    canvas.classList.add("spectate-keep");
    document.body.classList.add("spectating");
    ui.hidden = false;
    reviveBtn.disabled = false;
  }
  cross.hidden = msg.target === null;   // nobody to watch: no crosshair
  if (msg.target !== targetId) { targetId = msg.target; aimed = false; bloodHp = 1; showBlood(false); }   // new target: clear the blood
  nameEl.textContent = msg.target === null ? "No one to watch" : msg.name;
  prevBtn.disabled = nextBtn.disabled = msg.count < 2;
}

export function stopSpectate() {
  if (!active) return;
  active = false;
  targetId = null;
  clearTimeout(reviveTimer);
  document.body.classList.remove("spectating");
  ui.hidden = true;
  if (cross) cross.hidden = true;
  bloodHp = 1;
  if (blood) blood.style.opacity = 0;
}

// replaces the normal camera while spectating: it copies the watched player's camera, dragging does nothing
export function updateSpectateCamera(camera, dt) {
  const o = ctx.others[targetId], st = ctx.otherNet[targetId];
  if (o && o.group && st) {
    hold.copyFrom(o.group.position);
    // an older game that sends no camera angle: look from behind his back
    const wantYaw = st.camYaw ?? (st.facing || 0) - C.FACING_OFFSET + Math.PI;
    const wantPitch = st.camPitch ?? 0.15;
    // his angle arrives 10 times a second, so ease toward it (the short way round) to stay smooth
    const k = aimed ? Math.min(1, dt * 14) : 1;
    yaw += Math.atan2(Math.sin(wantYaw - yaw), Math.cos(wantYaw - yaw)) * k;
    pitch += (wantPitch - pitch) * k;
    aimed = true;
  }
  const stance = st ? (st.sliding ? "crouch" : st.stance) : "stand";
  head.set(hold.x, hold.y + (C.CAM_HEIGHT[stance] ?? C.CAM_HEIGHT.stand), hold.z);
  if (o && st) {
    const { side, rise } = ctx.shoulder();
    head.x += Math.cos(yaw) * side;
    head.z -= Math.sin(yaw) * side;
    head.y += rise;
  }

  dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
  const hit = Physics.raycast(head.x, head.y, head.z, dir.x, dir.y, dir.z, C.CAM_DIST + 0.4);
  const dist = hit >= 0 ? Math.min(C.CAM_DIST, Math.max(0.15, hit - 0.4)) : C.CAM_DIST;

  camera.fov = 45 * Math.PI / 180;
  camera.position.set(head.x + dir.x * dist, head.y + dir.y * dist, head.z + dir.z * dist);
  const down = Physics.raycast(camera.position.x, camera.position.y + 1, camera.position.z, 0, -1, 0, 5000);
  if (down >= 0) camera.position.y = Math.max(camera.position.y, camera.position.y + 1 - down + 0.4);
  camera.setTarget(head);
}

// BLOOD SCREEN: game.js calls this when the player I watch is hit. frac = his health left (0..1).
// A red flash on every hit, and a red glow around the screen that grows as his health drops under 30%.
export function spectateBloodHit(frac) {
  if (!active || !blood) return;
  bloodHp = frac;
  showBlood(true);
}
function showBlood(flash) {
  if (!blood) return;
  const glow = bloodHp > 0 && bloodHp < 0.3 ? 0.25 + 0.55 * (0.3 - bloodHp) / 0.3 : 0;   // the low-health glow that stays
  if (flash) blood.animate([{ opacity: 1 }, { opacity: glow }], { duration: 450, easing: "ease-out" });
  blood.style.opacity = glow;
}

// the crosshair dot turns red while the crosshair is on an enemy (game.js works that out, see updateAimLock)
export function setSpectateLock(on) { if (cross) cross.classList.toggle("locked", on); }

// the crosshair ring pulses wider for a moment: game.js calls this while the watched player shoots
let crossAnim = null;
export function pulseSpectateCrosshair() {
  if (!active || !cross || cross.hidden) return;
  crossAnim?.cancel();
  crossAnim = cross.firstElementChild.animate(
    [{ transform: "translate(-50%,-50%) scale(1.55)" }, { transform: "translate(-50%,-50%) scale(1)" }],
    { duration: 170, easing: "ease-out" });
}

function buildUi() {
  if (ui) return;
  const style = document.createElement("style");
  style.textContent = `
    /* hide the whole HUD, keep only the game picture, this card and the reconnect spinner */
    body.spectating *:not(.spec-fx) { visibility: hidden !important; }   /* .spec-fx = hit markers and damage numbers: they show and hide themselves */
    body.spectating canvas.spectate-keep,
    body.spectating #specCross, body.spectating #specCross *,   /* our own crosshair, see buildUi */
    body.spectating #spectateUI, body.spectating #spectateUI *,
    body.spectating #specBlood, body.spectating #killBanner, body.spectating #killBanner *,   /* blood screen + kill banner */
    body.spectating #rcBox, body.spectating #rcBox * { visibility: visible !important; }

    #spectateUI { position: fixed; left: 50%; transform: translateX(-50%);
      bottom: calc(14px + env(safe-area-inset-bottom, 0px)); z-index: 9000;
      width: min(340px, 92vw); display: flex; flex-direction: column; align-items: center; gap: 10px;
      font-family: Orbitron, sans-serif; user-select: none; -webkit-user-select: none; }
    #spectateUI[hidden] { display: none; }
    #spectateUI button { border: 0; padding: 0; cursor: pointer; touch-action: manipulation;
      -webkit-tap-highlight-color: transparent; font-family: inherit; }
    #spectateUI button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    #spectateUI button:disabled { opacity: .3; cursor: default; }
    #spectateUI .spec-card { width: 100%; display: flex; align-items: center; gap: 6px; padding: 6px;
      background: rgba(10,14,22,.72); border: 1px solid rgba(255,255,255,.16); border-radius: 10px; }
    #spectateUI .spec-arrow { flex: none; width: 52px; height: 48px; background: transparent; display: grid; place-items: center; }
    #spectateUI .spec-arrow i { width: 20px; height: 26px; background: #fff; }
    #spectateUI .spec-prev i { clip-path: polygon(100% 0, 0 50%, 100% 100%); }
    #spectateUI .spec-next i { clip-path: polygon(0 0, 100% 50%, 0 100%); }
    #spectateUI .spec-arrow:active:not(:disabled) i { background: #ffd21f; }
    #spectateUI .spec-who { flex: 1; min-width: 0; text-align: center; color: #fff; }
    #spectateUI .spec-label { font-size: 11px; opacity: .65; }
    #spectateUI .spec-name { font-size: 16px; font-weight: 700; margin-top: 3px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #spectateUI .spec-revive { width: 180px; height: 46px; border-radius: 8px; background: #ffd21f; color: #1b1600;
      font-size: 17px; font-weight: 900; box-shadow: 0 4px 0 #a88600; }
    #spectateUI .spec-revive:active:not(:disabled) { transform: translateY(3px); box-shadow: 0 1px 0 #a88600; }
  `;
  document.head.appendChild(style);

  // our own crosshair (a ring and a dot in the middle of the screen). The game's #crosshair belongs to the normal HUD
  // and is hidden by it while you are dead, so spectating gets a separate one that nothing else touches.
  const cs = document.createElement("style");
  cs.textContent = `
    #specCross { position: fixed; left: 50%; top: 50%; width: 0; height: 0; z-index: 59; pointer-events: none; }
    #specCross[hidden] { display: none; }
    #specCross .ring { position: absolute; left: 0; top: 0; width: 34px; height: 34px; box-sizing: border-box;
      border: 2px solid rgba(255,255,255,.9); border-radius: 50%; transform: translate(-50%,-50%);
      box-shadow: 0 0 0 1px rgba(0,0,0,.45), inset 0 0 0 1px rgba(0,0,0,.3); }
    #specCross .dot { position: absolute; left: 0; top: 0; width: 5px; height: 5px; border-radius: 50%;
      background: #fff; transform: translate(-50%,-50%); box-shadow: 0 0 0 1px rgba(0,0,0,.6); }
    #specCross.locked .ring { border-color: #ff3b30; }   /* the circle turns red on an enemy */
    #specCross.locked .dot { background: #ff3b30; }
    #specBlood { position: fixed; inset: 0; z-index: 58; pointer-events: none; opacity: 0;
      background: radial-gradient(ellipse at center, rgba(120,0,0,0) 40%, rgba(150,0,0,.55) 75%, rgba(110,0,0,.9) 100%); }`;
  document.head.appendChild(cs);
  cross = document.createElement("div");
  cross.id = "specCross";
  cross.hidden = true;
  cross.innerHTML = '<div class="ring"></div><div class="dot"></div>';
  document.body.appendChild(cross);
  blood = document.createElement("div");
  blood.id = "specBlood";
  document.body.appendChild(blood);

  ui = document.createElement("div");
  ui.id = "spectateUI";
  ui.hidden = true;
  ui.innerHTML = `
    <div class="spec-card">
      <button type="button" class="spec-arrow spec-prev" aria-label="Previous player"><i></i></button>
      <div class="spec-who"><div class="spec-label">Spectating</div><div class="spec-name"></div></div>
      <button type="button" class="spec-arrow spec-next" aria-label="Next player"><i></i></button>
    </div>
    <button type="button" class="spec-revive">REVIVE</button>`;
  document.body.appendChild(ui);
  nameEl = ui.querySelector(".spec-name");
  prevBtn = ui.querySelector(".spec-prev");
  nextBtn = ui.querySelector(".spec-next");
  reviveBtn = ui.querySelector(".spec-revive");

  prevBtn.addEventListener("click", () => ctx.send({ type: "spectate_next", dir: -1 }));
  nextBtn.addEventListener("click", () => ctx.send({ type: "spectate_next", dir: 1 }));
  reviveBtn.addEventListener("click", () => {
    reviveBtn.disabled = true;
    ctx.send({ type: "revive" });
    reviveTimer = setTimeout(() => { reviveBtn.disabled = false; }, 3000);   // no answer: let him try again
  });
}