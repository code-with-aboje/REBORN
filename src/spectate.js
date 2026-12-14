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
let ui = null, nameEl, prevBtn, nextBtn, reviveBtn;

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
  if (msg.target !== targetId) { targetId = msg.target; aimed = false; }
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

function buildUi() {
  if (ui) return;
  const style = document.createElement("style");
  style.textContent = `
    /* hide the whole HUD, keep only the game picture, this card and the reconnect spinner */
    body.spectating * { visibility: hidden !important; }
    body.spectating canvas.spectate-keep,
    body.spectating #spectateUI, body.spectating #spectateUI *,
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