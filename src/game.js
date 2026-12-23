// SET UP
import {
  Engine, Scene, FreeCamera, Vector3, Color3, Color4,
  HemisphericLight, DirectionalLight, SceneLoader,
  Effect, ShaderMaterial, StandardMaterial, MeshBuilder, TransformNode,
  ParticleSystem,Matrix, DynamicTexture, CubeTexture, Mesh, VertexData
} from "@babylonjs/core";
import { initSky } from "./sky.js";
import { startIntro, tickIntro, introActive } from "./intro.js";
import "@babylonjs/loaders/glTF";
import * as C from "./config.js";
import { initBirds } from "./birds.js";
import * as Physics from "./physics.js";
import * as Player from "./player.js";
import { Character } from "./player.js";
import { initBuild, leaveBuild, updateBuildColliders, netLoadAll, netSet, netDel, netPaintAll, netPaint } from "./build.js";
import * as Sfx from "./weapon.js";
import { initRecorder } from "./record.js";
// import { placeHouses } from "./zone.js";
// INTARACTABLES
import * as zones from "./zones.js";
import { INTERACTABLES, INTERACT_RANGE } from "./config.js";
import { startFaceView, stopFaceView, updateFaceView } from "./faceview.js";
import { initMiniMap, updateMiniMap } from "./minimap.js";
import { initVoice } from "./voice.js";
import { onHitFx, tickHitFx, clearHitFx, prewarmHitFx } from "./hitfx.js";
import { aimZone } from "./aimlock.js";
import { onLeaderboard } from "./leaderboard.js";
import { tuneNode } from "./guntune.js";
import { showHitMarker } from "./hitmarker.js";
import { showDamage } from "./dmgnumber.js";
import { sample as biomeSample } from "./biome.js";   // snow-land height, the same formula the ground tiles are built from
import { showKillBanner } from "./killbanner.js";
import { showKillMarker, prewarmKillMarker } from "./killmarker.js";
import * as Grenade from "./grenade.js";
import { createGroundItem, renderPickupIcon } from "./pickups.js";   // dropped packs lying in the world + the grenade picture for the menu
import { loadGameSfx, playSfx, loopSfx } from "./gamesfx.js";
import * as Announcer from "./announcer.js";   // kill-feed voice lines (loaded from R2 while the game loads)
import { buildHologram } from "./hologram3d.js";   // the talking hologram, a real 3D object in the world
import { startTunnel, tunnelActive } from "./tunnel.js";   // wormhole ride while a planet loads
import { initSpectate, onSpectate, stopSpectate, spectating, spectateFocus, spectateTarget, updateSpectateCamera, pulseSpectateCrosshair, spectateBloodHit, setSpectateLock } from "./spectate.js";

// SERVER CONNECTIVITY
// ---- server address ----
// Online (Vercel etc.) the game connects to PROD_SERVER. Put your Railway https domain here, written with wss://
// (not a ":port" TCP-proxy address: browsers block plain ws:// from an https page)
const PROD_SERVER = "wss://reborn-production-7d7daecc.up.railway.app";
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname) || location.hostname.startsWith("192.168.");
const SERVER_URL = isLocal ? "ws://" + location.hostname + ":8080" : PROD_SERVER;
let socket = new WebSocket(SERVER_URL);   // "let": the reconnect code below swaps in a fresh socket when the connection drops
window.gameSocket = socket;                               // js/updates.js listens to this socket (update bell)
window.dispatchEvent(new Event("game-socket"));
// tells the server who we are. The login token proves it (the server checks it with Supabase)
let helloOk = false;   // becomes true when the server confirms who we are
async function sendHello(attempt = 0) {
  if (helloOk) return;
  const token = window.getAccessToken ? await window.getAccessToken() : null;
  if (!token) return console.log("hello: no login token yet");
  const go = () => { console.log("hello sent"); socket.send(JSON.stringify({ type: "hello", token, world: window.currentWorld || "city" })); };   // world: so the server only resumes a world this page is really in
  if (socket.readyState === 1) go();
  else socket.addEventListener("open", go, { once: true });
  if (attempt < 4) setTimeout(() => { if (!helloOk) sendHello(attempt + 1); }, 2000);   // retry if no answer
}
window.sendHello = sendHello;
window.addEventListener("message", e => {
  const m = e.data;
  if (!m || !m.type) return;
  if (m.type === "call-invite") socket.send(JSON.stringify({ type: "call-invite", to: m.to }));
  if (m.type === "call-accept") socket.send(JSON.stringify({ type: "call-accept" }));
  if (m.type === "call-decline") socket.send(JSON.stringify({ type: "call-decline" }));
  if (m.type === "call-hangup") socket.send(JSON.stringify({ type: "call-hangup" }));
  if (m.type === "chat-send") { console.log("chat out ->", m.to, m.text); socket.send(JSON.stringify({ type: "chat", to: m.to, text: m.text })); }
  if (m.type === "chat-history") socket.send(JSON.stringify({ type: "chat_history", with: m.with }));
  // the friends list asks which friends are online (only when the socket is open)
  if (m.type === "presence-query" && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "presence_query", uids: m.uids }));
});


// mini call box vs social panel: only one of them shows the call
let pendingIncoming = null;   // a call that is ringing and not answered yet
const socialNode = document.getElementById("socialFrame");
function panelOpen() { return !!socialNode && socialNode.classList.contains("show"); }
function hideMini() { try { MiniCall.hide(); } catch (e) {} }
if (socialNode) new MutationObserver(() => {
  if (panelOpen()) hideMini();
  else if (pendingIncoming) window.dispatchEvent(new CustomEvent("call-state", { detail: pendingIncoming }));   // panel closed while ringing: mini box takes over
}).observe(socialNode, { attributes: true, attributeFilter: ["class"] });

const CALL_FORWARD = new Set(["incoming-call", "ringing", "call-accepted", "call-declined",
                              "call-timeout", "call-failed", "call-ended"]);
const onSocketCallMsg = ev => {
  // only call messages are parsed here. Every other message (movement 20x a second, the whole world on join)
  // is parsed once, in onSocketMessage, instead of twice
  const head = typeof ev.data === "string" ? /^\{"type":"([a-z-]+)"/.exec(ev.data) : null;
  if (!head || !CALL_FORWARD.has(head[1])) return;
  const m = JSON.parse(ev.data);
  {
    pendingIncoming = m.type === "incoming-call" ? m : null;
    window.dispatchEvent(new CustomEvent("call-state", { detail: m }));   // mini box listens for this
    if (panelOpen()) hideMini();   // panel open: the middle shows the call, not the mini box
    toSocial(m);
  }
};
socket.addEventListener("message", onSocketCallMsg);
const onSocketOpen = () => {
  console.log("connected to server");
  window.serverOpen = true;                              // main.js waits for this on TAP TO START
  const first = !wasEverOpen;
  wasEverOpen = true;
  if (first) window.dispatchEvent(new Event("server-open"));   // only the first time (a reconnect is not a new start)
  else onReconnected();
};
socket.onopen = onSocketOpen;
// posts to the social panel's iframe, if there is one
function toSocial(m) {
  const f = document.getElementById("socialFrame")?.querySelector("iframe");
  if (f && f.contentWindow) f.contentWindow.postMessage(m, "*");
}
const others = {};   // id -> capsule mesh

// ---------------------------------------------------------------
//  AUTO RECONNECT: phones kill the connection when the tab is minimized or the screen locks.
//  When the socket closes (or looks dead when the tab comes back) we open a new one, say hello again
//  and show a "reconnecting" spinner until the server answers. Dropped worlds are restored by server.js.
// ---------------------------------------------------------------
let wasEverOpen = false;      // has the first connection worked yet?
let lastRecvAt = Date.now();  // when the last message arrived
let reconnectTimer = null;
let reconnectTries = 0;
let hbTimer = null;
let reconnectUI = null;

function showReconnect(on) {
  if (on && !reconnectUI) {
    if (!document.getElementById("rcStyle")) {
      const st = document.createElement("style");
      st.id = "rcStyle";
      st.textContent =
        "#rcBox{position:fixed;inset:0;z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;" +
        "gap:18px;background:rgba(0,0,0,.35);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);" +
        "pointer-events:auto;animation:rcIn .25s ease-out}" +
        "#rcSpin{position:relative;width:72px;height:72px;animation:rcTurn 1.6s linear infinite}" +
        "#rcSpin i{position:absolute;left:50%;top:50%;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;" +
        "background:rgba(255,255,255,.85);box-shadow:0 0 8px rgba(255,255,255,.5)}" +
        "#rcTxt{font:700 13px sans-serif;letter-spacing:.28em;text-transform:uppercase;color:rgba(255,255,255,.85);" +
        "text-shadow:0 1px 6px rgba(0,0,0,.7);animation:rcPulse 1.6s ease-in-out infinite}" +
        "@keyframes rcTurn{to{transform:rotate(360deg)}}" +
        "@keyframes rcPulse{50%{opacity:.45}}" +
        "@keyframes rcIn{from{opacity:0}to{opacity:1}}";
      document.head.appendChild(st);
    }
    const box = document.createElement("div");
    box.id = "rcBox";
    const spin = document.createElement("div");
    spin.id = "rcSpin";
    const N = 12;   // 12 dots in a ring, fading and shrinking towards the tail
    for (let i = 0; i < N; i++) {
      const d = document.createElement("i");
      const a = (i / N) * Math.PI * 2;
      d.style.transform = "translate(" + (Math.sin(a) * 30).toFixed(1) + "px," + (-Math.cos(a) * 30).toFixed(1) + "px) scale(" + (0.35 + 0.65 * i / (N - 1)).toFixed(2) + ")";
      d.style.opacity = (0.15 + 0.85 * i / (N - 1)).toFixed(2);
      spin.appendChild(d);
    }
    const txt = document.createElement("div");
    txt.id = "rcTxt";
    txt.textContent = "reconnecting";
    box.appendChild(spin);
    box.appendChild(txt);
    document.body.appendChild(box);
    reconnectUI = box;
  } else if (!on && reconnectUI) {
    reconnectUI.remove();
    reconnectUI = null;
  }
}

function clearRemotePlayers() {   // our id changes with a new socket, so everybody we saw is forgotten (the server resends them)
  for (const id in others) { others[id].dispose(); delete others[id]; }
  for (const id in dcTags) removeDcTag(id);
  for (const id in nameTags) removeNameTag(id);
  for (const id in hpBars) removeHpBar(id);
  for (const id in netTags) removeNetTag(id);
  for (const id in remotePortals) removeRemotePortal(id);
}

function dropOldSocket() {
  const old = socket;
  old.removeEventListener("message", onSocketCallMsg);
  old.removeEventListener("close", onSocketClose);
  old.onopen = old.onmessage = old.onerror = null;
  try { old.close(); } catch (e) {}
}

function connectSocket() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) dropOldSocket();
  socket = new WebSocket(SERVER_URL);
  window.gameSocket = socket;
  window.dispatchEvent(new Event("game-socket"));   // js/updates.js picks up the new socket
  socket.addEventListener("message", onSocketCallMsg);
  socket.addEventListener("close", onSocketClose);
  socket.onopen = onSocketOpen;
  socket.onmessage = onSocketMessage;
}

function scheduleReconnect(now) {
  if (reconnectTimer && !now) return;
  clearTimeout(reconnectTimer);
  const wait = now ? 0 : Math.min(500 * Math.pow(1.6, reconnectTries++), 5000);
  reconnectTimer = setTimeout(connectSocket, wait);
}

function onSocketClose(ev) {
  if (ev && ev.target !== socket) return;   // a socket we already replaced
  console.log("connection lost, reconnecting");
  window.serverOpen = false;
  helloOk = false;
  if (wasEverOpen) showReconnect(true);
  scheduleReconnect(false);
}
socket.addEventListener("close", onSocketClose);

function onReconnected() {
  reconnectTries = 0;
  helloOk = false;
  lastRecvAt = Date.now();
  clearRemotePlayers();
  lastMove = "";
  sendHello();           // the server forgets who we were: log in again (it puts us back in our world)
  if (floorPortal && socket.readyState === WebSocket.OPEN)
  socket.send(JSON.stringify({ type: "portal_open", x: floorPortal.root.position.x, baseY: floorPortal.baseY, z: floorPortal.root.position.z, f: floorPortal.f ?? facing, dest: floorPortal.dest }));
  showReconnect(false);
}

// back from minimized / locked screen: is the connection still alive?
function checkConnection() {
  if (document.hidden) return;
  if (socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
    if (wasEverOpen) showReconnect(true);
    scheduleReconnect(true);
    return;
  }
  if (socket.readyState === WebSocket.CONNECTING) { if (wasEverOpen) showReconnect(true); return; }
  // it says OPEN, but after a long sleep that can be a lie: ask the server and wait for any answer
  const before = lastRecvAt;
  try { socket.send(JSON.stringify({ type: "hb" })); } catch (e) {}
  clearTimeout(hbTimer);
  hbTimer = setTimeout(() => {
    if (lastRecvAt !== before) return;   // something arrived: the connection is fine
    console.log("connection is dead, reconnecting");
    showReconnect(true);
    window.serverOpen = false;
    scheduleReconnect(true);
  }, 1500);
}
document.addEventListener("visibilitychange", checkConnection);
window.addEventListener("pageshow", checkConnection);
window.addEventListener("online", checkConnection);

// PERF: camera.getForwardRay() makes a new Ray every call. We read it once, then everyone reuses this vector.
const camFwd = new Vector3(0, 0, -1);
function refreshCamFwd() {
  if (camera) camFwd.copyFrom(camera.getForwardRay(1).direction);
}

// ---------------------------------------------------------------
//  DOOM CREDITS: my carried amount (HUD) and other players' bounty labels
// ---------------------------------------------------------------
let carryEl = null;
function setCarry(n) {
  if (!carryEl) {
    carryEl = document.createElement("div");
    carryEl.style.cssText = "position:fixed;top:64px;left:50%;transform:translateX(-50%);padding:4px 12px;" +
      "background:rgba(0,0,0,.55);color:#ffd23f;font:700 14px sans-serif;letter-spacing:.1em;" +
      "border:1px solid #ffd23f;border-radius:4px;z-index:50;pointer-events:none;display:none";
    document.body.appendChild(carryEl);
  }
  carryEl.textContent = "CARRYING: " + n.toLocaleString("en-US") + " DC";
  carryEl.style.display = n > 0 ? "block" : "none";
}

const remotePortals = {};   // player id -> portal that player opened (visual only)
const REMOTE_PORTAL_CLOSE = 0.6;   // seconds another player's portal takes to shrink away when it closes (same as my own arrival ring)
function removeRemotePortal(id, animate = false) {
  const p = remotePortals[id];
  if (!p) return;
  delete remotePortals[id];
  if (!animate) { disposePortal(p); return; }          // he left / we changed world: gone at once
  scene.onBeforeRenderObservable.remove(p.obs);        // stop its grow animation, we shrink it now
  let t = 0;
  const obs = scene.onBeforeRenderObservable.add(() => {
    t += scene.getEngine().getDeltaTime() / 1000;
    const k = 1 - t / REMOTE_PORTAL_CLOSE;
    if (k <= 0.02) { scene.onBeforeRenderObservable.remove(obs); disposePortal(p); return; }
    p.root.scaling.setAll(k);
  });
}
function showRemotePortal(m) {
  removeRemotePortal(m.id);
  remotePortals[m.id] = buildPortal(m.x, m.baseY, m.z, m.f, m.dest);
}
// the portal hum: loud next to any open portal, fading out as you walk away
const PORTAL_HEAR_NEAR = 4, PORTAL_HEAR_FAR = 30;   // metres: full volume inside NEAR, silent beyond FAR
function tickPortalSound() {
  let best = Infinity;
  const at = Player.group && (spectateFocus() || Player.group.position);
  if (at && !tunnelActive()) {
    const check = p => { if (p) best = Math.min(best, Math.hypot(p.root.position.x - at.x, p.root.position.z - at.z)); };
    check(floorPortal);
    check(arrivalRing);
    for (const id in remotePortals) check(remotePortals[id]);
  }
  loopSfx("portal_idle", Math.max(0, Math.min(1, (PORTAL_HEAR_FAR - best) / (PORTAL_HEAR_FAR - PORTAL_HEAR_NEAR))));
}
function tickRemotePortals() {
  const y = Math.sin(performance.now() / 600) * 0.08;   // same gentle float as mine
  for (const id in remotePortals) remotePortals[id].root.position.y = remotePortals[id].baseY + y;
}

const dcTags = {};   // player id -> { amt, plane, tex }

// ---- bounty label: numbers you can change ----
const DC_TAG_GAP = 0.6;        // metres from his head bone to the bottom tip. Raise it to lift the label
const DC_TAG_WIDTH = 1.15;     // label width in metres (smaller = smaller label)
// ----------------------------------------------
const DC_TAG_W = 384, DC_TAG_H = 240;                      // drawing size
const DC_TAG_SHARP = 1;                                    // picture is drawn at this many times that size
const DC_TAG_HEIGHT_M = DC_TAG_WIDTH * DC_TAG_H / DC_TAG_W;

function drawDcTag(t) {
  const c = t.tex.getContext();
  const W = DC_TAG_W, mid = W / 2;
  const font = "Orbitron, sans-serif";
  c.setTransform(DC_TAG_SHARP, 0, 0, DC_TAG_SHARP, 0, 0);
  c.clearRect(0, 0, W, DC_TAG_H);

  // plate with cut corners. inset = how far inside the outer edge
  const plate = inset => {
    const x0 = 14 + inset, x1 = W - 14 - inset, y0 = 22 + inset, y1 = 146 - inset, k = 24 - inset * 0.4;
    c.beginPath();
    c.moveTo(x0 + k, y0);  c.lineTo(x1 - k, y0);  c.lineTo(x1, y0 + k);  c.lineTo(x1, y1 - k);
    c.lineTo(x1 - k, y1);  c.lineTo(x0 + k, y1);  c.lineTo(x0, y1 - k);  c.lineTo(x0, y0 + k);
    c.closePath();
  };
  const diamond = (x, y, rx, ry) => {
    c.beginPath();
    c.moveTo(x, y - ry);  c.lineTo(x + rx, y);  c.lineTo(x, y + ry);  c.lineTo(x - rx, y);
    c.closePath();
  };

  const gold = c.createLinearGradient(0, 22, 0, 146);
  gold.addColorStop(0, "#fff1b8");
  gold.addColorStop(0.5, "#ffc93c");
  gold.addColorStop(1, "#b9770e");

  // dark glass body with a soft gold glow
  const body = c.createLinearGradient(0, 22, 0, 146);
  body.addColorStop(0, "rgba(24,16,6,.98)");
  body.addColorStop(1, "rgba(4,3,1,.98)");
  c.save();
  c.shadowColor = "rgba(0,0,0,.8)";  c.shadowBlur = 8;
  plate(0);  c.fillStyle = body;  c.fill();
  c.restore();

  // gold frame
  c.lineJoin = "miter";
  plate(0);  c.lineWidth = 6;  c.strokeStyle = gold;  c.stroke();

  // gem sitting on the top edge
  diamond(mid, 22, 16, 18);  c.fillStyle = "#ff6a2a";  c.fill();
  c.lineWidth = 3.5;  c.strokeStyle = gold;  c.stroke();

  // "BOUNTY" with a thin line on each side
  c.textAlign = "center";  c.textBaseline = "middle";
  c.font = "800 26px " + font;
  c.fillStyle = "#ffb978";
  const word = "B O U N T Y";
  c.fillText(word, mid, 56);
  const half = c.measureText(word).width / 2 + 14;
  c.beginPath();
  c.moveTo(42, 56);  c.lineTo(mid - half, 56);
  c.moveTo(mid + half, 56);  c.lineTo(W - 42, 56);
  c.lineWidth = 3;  c.strokeStyle = "rgba(255,164,92,.7)";  c.stroke();

  // the amount: shrinks to fit when the number is long
  const txt = t.amt.toLocaleString("en-US") + " DC";
  let size = 66;
  do { c.font = "900 " + size + "px " + font; size -= 2; }
  while (c.measureText(txt).width > W - 56 && size > 24);
  c.lineJoin = "round";
  c.lineWidth = 7;  c.strokeStyle = "#000";  c.strokeText(txt, mid, 106);
  c.fillStyle = "#ffe784";  c.fillText(txt, mid, 106);

  // thin stem down to a small point above his head
  const beam = c.createLinearGradient(0, 146, 0, 214);
  beam.addColorStop(0, "rgba(255,205,70,.95)");
  beam.addColorStop(1, "rgba(255,205,70,.25)");
  c.fillStyle = beam;
  c.fillRect(mid - 3, 148, 6, 66);
  c.save();
  c.shadowColor = "#ffc93c";  c.shadowBlur = 10;
  diamond(mid, 224, 9, 13);  c.fillStyle = "#ffe27a";  c.fill();
  c.restore();

  t.tex.update();
}
// if the Orbitron font arrives late, draw the labels again with it
document.fonts?.load("900 56px Orbitron").then(() => {
  for (const id in dcTags) if (dcTags[id].tex) drawDcTag(dcTags[id]);
}).catch(() => {});
function removeDcTag(id) {
  const t = dcTags[id];
  if (!t) return;
  if (t.plane) t.plane.dispose(false, true);   // also frees its material and texture
  delete dcTags[id];
}
function setDcTag(id, amt) {
  if (!(amt > 0)) { removeDcTag(id); return; }
  const t = dcTags[id] || (dcTags[id] = { amt, plane: null, tex: null });
  t.amt = amt;
  if (t.tex) drawDcTag(t);
}
// makes the label once the player's body exists, and keeps it above his head
function syncDcTags() {
  for (const id in dcTags) {
    const t = dcTags[id], o = others[id];
    if (!t.plane) {
      if (!o || !o.group || !scene) continue;
      t.tex = new DynamicTexture("dcTagTex" + id, { width: DC_TAG_W * DC_TAG_SHARP, height: DC_TAG_H * DC_TAG_SHARP }, scene, true);
      t.tex.hasAlpha = true;
      t.tex.anisotropicFilteringLevel = gfxIndex === 0 ? 2 : 8;
      const mat = new StandardMaterial("dcTagMat" + id, scene);
      mat.diffuseTexture = t.tex;
      mat.useAlphaFromDiffuseTexture = true;
      mat.emissiveColor = new Color3(1, 1, 1);
      mat.disableLighting = true;
      mat.backFaceCulling = false;
      t.plane = MeshBuilder.CreatePlane("dcTag" + id, { width: DC_TAG_WIDTH, height: DC_TAG_HEIGHT_M }, scene);
      t.plane.material = mat;
      t.plane.billboardMode = 7;        // always faces the camera
      t.plane.isPickable = false;
      t.plane.applyFog = false;         // Doom's haze doesn't fade the label
      drawDcTag(t);
    }
    if (!o || !o.group || !o.loaded || !o.placed) { t.plane.setEnabled(false); continue; }   // wait until his body is loaded and placed
    t.plane.setEnabled(o.group.isEnabled());
    t.plane.visibility = o.fadeA === undefined ? 1 : o.fadeA;   // fades with his body
    const gp = o.group.position;
    // follow his head, so the label moves down when he crouches or lies down
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = tagPoint(id, o, head);
    const x = hp ? hp.x : gp.x;
    const z = hp ? hp.z : gp.z;
    const tipY = hp ? hp.y + DC_TAG_GAP : gp.y + C.PLAYER_HEIGHT + 0.2;
    t.plane.position.set(x, tipY + DC_TAG_HEIGHT_M / 2, z);   // bottom tip stays just above his head
  }
}
// ---- health bar: floats above a player ONLY after you shoot him, drains as he loses HP and turns red ----
const hpBars = {};              // player id -> { bg, fill, fillMat, frac, shownFrac, t }
const HP_BAR_W = 0.9;           // bar width in metres
const HP_BAR_H = 0.09;          // bar height in metres
const HP_BAR_GAP = 0.95;        // metres above his head bone (the name tag sits at 0.55 - 0.80). Raise to lift the bar
const HP_BAR_SHOW = 2.5;        // seconds the bar stays after your LAST hit on him
const HP_BAR_FADE = 0.4;        // seconds it fades out at the end
let hpBgMat = null;
const hpRight = new Vector3(), hpToCam = new Vector3(), HP_RIGHT_AXIS = new Vector3(1, 0, 0);

function hpColor(f, out) {      // green -> yellow -> red as health drops
  if (f > 0.5) { const k = (1 - f) / 0.5; out.r = 0.2 + 0.8 * k; out.g = 0.9; out.b = 0.15; }
  else { const k = f / 0.5; out.r = 1; out.g = 0.15 + 0.75 * k; out.b = 0.1; }
}
function removeHpBar(id) {
  const b = hpBars[id];
  if (!b) return;
  b.bg.dispose(); b.fill.dispose(false, true);
  delete hpBars[id];
}
// called when MY bullet hits player `id`; frac = his health left, 0..1
function showHpBar(id, frac) {
  if (!scene) return;
  frac = Math.max(0, Math.min(1, frac));
  if (frac <= 0) { removeHpBar(id); return; }
  let b = hpBars[id];
  if (!b) {
    if (!hpBgMat) {
      hpBgMat = new StandardMaterial("hpBgMat", scene);
      hpBgMat.emissiveColor = new Color3(0.05, 0.05, 0.05);
      hpBgMat.disableLighting = true;
      hpBgMat.backFaceCulling = false;
    }
    const bg = MeshBuilder.CreatePlane("hpBg" + id, { width: HP_BAR_W + 0.04, height: HP_BAR_H + 0.04 }, scene);
    bg.material = hpBgMat;
    const fill = MeshBuilder.CreatePlane("hpFill" + id, { width: HP_BAR_W, height: HP_BAR_H }, scene);
    const fillMat = new StandardMaterial("hpFillMat" + id, scene);
    fillMat.disableLighting = true; fillMat.backFaceCulling = false;
    fill.material = fillMat;
    for (const m of [bg, fill]) { m.billboardMode = 7; m.isPickable = false; m.applyFog = false; }
    b = hpBars[id] = { bg, fill, fillMat, frac, shownFrac: Math.min(1, frac + 0.15), t: 0 };   // starts a bit fuller so you see it drop
  }
  b.frac = frac;
  b.t = 0;
  b.bg.setEnabled(true); b.fill.setEnabled(true);
}
function tickHpBars(dt, cam) {
  if (!cam) return;
  cam.getDirectionToRef(HP_RIGHT_AXIS, hpRight);
  for (const id in hpBars) {
    const b = hpBars[id], o = others[id];
    b.t += dt;
    if (!o || !o.group || !o.group.isEnabled() || b.t > HP_BAR_SHOW) { removeHpBar(id); continue; }
    b.shownFrac += (b.frac - b.shownFrac) * Math.min(1, dt * 12);   // smooth drain
    const f = Math.max(0.001, b.shownFrac);
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = head ? head.getAbsolutePosition() : null;
    const gp = o.group.position;
    const cx = hp ? hp.x : gp.x, cz = hp ? hp.z : gp.z;
    const cy = hp ? hp.y + HP_BAR_GAP : gp.y + C.PLAYER_HEIGHT + 0.5;
    b.bg.position.set(cx, cy, cz);
    // the fill shrinks toward the left edge; "right" is the camera's right so it works from any angle
    const off = -(HP_BAR_W * (1 - f)) / 2;
    hpToCam.set(cam.position.x - cx, cam.position.y - cy, cam.position.z - cz).normalize().scaleInPlace(0.01);   // a hair toward the camera so the fill draws over the back
    b.fill.scaling.x = f;
    b.fill.position.set(cx + hpRight.x * off + hpToCam.x, cy + hpRight.y * off + hpToCam.y, cz + hpRight.z * off + hpToCam.z);
    hpColor(b.frac, b.fillMat.emissiveColor);
    b.fill.visibility = b.bg.visibility = Math.min(1, (HP_BAR_SHOW - b.t) / HP_BAR_FADE);   // fades out at the end
  }
}
// ---- player name tags: the username floats above every other player's head ----
const nameTags = {};   // player id -> { name, plane, tex }
const NAME_TAG_GAP = 0.55;     // metres from his head bone to the bottom of the name. Raise it to lift the name
const NAME_TAG_WIDTH = 1.0;    // name width in metres (smaller = smaller name)
const NAME_TAG_W = 256, NAME_TAG_H = 64, NAME_TAG_SHARP = 1;
const NAME_TAG_HEIGHT_M = NAME_TAG_WIDTH * NAME_TAG_H / NAME_TAG_W;

function drawNameTag(t) {
  const c = t.tex.getContext();
  c.setTransform(NAME_TAG_SHARP, 0, 0, NAME_TAG_SHARP, 0, 0);
  c.clearRect(0, 0, NAME_TAG_W, NAME_TAG_H);
  c.textAlign = "center";  c.textBaseline = "middle";
  // long names shrink to fit
  let size = 30;
  do { c.font = "700 " + size + "px Orbitron, sans-serif"; size -= 2; }
  while (c.measureText(t.name).width > NAME_TAG_W - 28 && size > 14);
  c.lineJoin = "round";
  c.lineWidth = 7;  c.strokeStyle = "rgba(0,0,0,.85)";  c.strokeText(t.name, NAME_TAG_W / 2, NAME_TAG_H / 2);
  c.fillStyle = "#ffffff";  c.fillText(t.name, NAME_TAG_W / 2, NAME_TAG_H / 2);
  t.tex.update();
}
function removeNameTag(id) {
  const t = nameTags[id];
  if (!t) return;
  if (t.plane) t.plane.dispose(false, true);   // also frees its material and texture
  delete nameTags[id];
}
function setNameTag(id, name) {
  if (!name) { removeNameTag(id); return; }
  const t = nameTags[id];
  if (t && t.name === name) return;            // same name, nothing to redraw
  if (t) { t.name = name; if (t.tex) drawNameTag(t); }
  else nameTags[id] = { name, plane: null, tex: null };
}
// makes the name once the player's body exists, and keeps it above his head
// where a label sits over a player: on his head bone. For the player I am SPECTATING the camera is locked to his body,
// so the bone (it bobs as he runs, and is one frame old) makes the label shake: use a steady point over his body
function tagPoint(id, o, head) {
  if (!head) return null;
  const hp = head.getAbsolutePosition();
  if (spectateTarget() !== Number(id)) { o.tagLift = undefined; return hp; }
  const lift = hp.y - o.group.getAbsolutePosition().y;
  o.tagLift = o.tagLift === undefined ? lift : o.tagLift + (lift - o.tagLift) * 0.05;   // still follows crouch / lay
  const g = o.group.position;
  return { x: g.x, y: g.y + o.tagLift, z: g.z };
}
function syncNameTags() {
  for (const id in nameTags) {
    const t = nameTags[id], o = others[id];
    if (!t.plane) {
      if (!o || !o.group || !scene) continue;
      t.tex = new DynamicTexture("nameTagTex" + id, { width: NAME_TAG_W * NAME_TAG_SHARP, height: NAME_TAG_H * NAME_TAG_SHARP }, scene, true);
      t.tex.hasAlpha = true;
      const mat = new StandardMaterial("nameTagMat" + id, scene);
      mat.diffuseTexture = t.tex;
      mat.useAlphaFromDiffuseTexture = true;
      mat.emissiveColor = new Color3(1, 1, 1);
      mat.disableLighting = true;
      mat.backFaceCulling = false;
      t.plane = MeshBuilder.CreatePlane("nameTag" + id, { width: NAME_TAG_WIDTH, height: NAME_TAG_HEIGHT_M }, scene);
      t.plane.material = mat;
      t.plane.billboardMode = 7;        // always faces the camera
      t.plane.isPickable = false;
      t.plane.applyFog = false;
      drawNameTag(t);
    }
    if (!o || !o.group || !o.loaded || !o.placed) { t.plane.setEnabled(false); continue; }   // wait until his body is loaded and placed
    t.plane.setEnabled(o.group.isEnabled());
    t.plane.visibility = o.fadeA === undefined ? 1 : o.fadeA;   // fades with his body
    const gp = o.group.position;
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = tagPoint(id, o, head);
    const x = hp ? hp.x : gp.x;
    const z = hp ? hp.z : gp.z;
    const tipY = hp ? hp.y + NAME_TAG_GAP : gp.y + C.PLAYER_HEIGHT + 0.1;
    t.plane.position.set(x, tipY + NAME_TAG_HEIGHT_M / 2, z);
  }
}
// if the Orbitron font arrives late, draw the names again with it
document.fonts?.load("700 30px Orbitron").then(() => {
  for (const id in nameTags) if (nameTags[id].tex) drawNameTag(nameTags[id]);
}).catch(() => {});

// ---- network bar: a red signal icon over a player whose connection is bad (the server decides who) ----
const netTags = {};              // player id -> { plane }
const NET_TAG_SIZE = 0.34;       // icon size in metres
const NET_TAG_GAP = 0.04;        // metres above the name (or above his bounty label, if he has one)
let netTagMat = null;            // one picture and one material, shared by every bar

function getNetTagMat() {
  if (netTagMat) return netTagMat;
  const S = 128;
  const tex = new DynamicTexture("netTagTex", { width: S, height: S }, scene, true);
  tex.hasAlpha = true;
  const c = tex.getContext();
  c.clearRect(0, 0, S, S);
  const bw = 24, gap = 12, x0 = (S - (3 * bw + 2 * gap)) / 2, base = 104, hs = [28, 54, 80];
  c.lineJoin = "round"; c.lineWidth = 8; c.strokeStyle = "rgba(0,0,0,.85)";
  for (let i = 0; i < 3; i++) {
    const x = x0 + i * (bw + gap), y = base - hs[i];
    c.strokeRect(x, y, bw, hs[i]);
    c.fillStyle = i === 0 ? "#ff2d2d" : "rgba(255,45,45,.22)";   // only the first bar is lit: weak signal
    c.fillRect(x, y, bw, hs[i]);
  }
  tex.update();
  netTagMat = new StandardMaterial("netTagMat", scene);
  netTagMat.diffuseTexture = tex;
  netTagMat.useAlphaFromDiffuseTexture = true;
  netTagMat.emissiveColor = new Color3(1, 1, 1);
  netTagMat.disableLighting = true;
  netTagMat.backFaceCulling = false;
  return netTagMat;
}
function removeNetTag(id) {
  const t = netTags[id];
  if (!t) return;
  if (t.plane) t.plane.dispose(false, false);   // keep the shared material
  delete netTags[id];
}
function setNetTag(id, bad) {
  if (!bad) { removeNetTag(id); return; }
  if (!netTags[id]) netTags[id] = { plane: null };
}
// makes the bar once the player's body exists, and keeps it above his head
function syncNetTags() {
  for (const id in netTags) {
    const t = netTags[id], o = others[id];
    if (!t.plane) {
      if (!o || !o.group || !scene) continue;
      t.plane = MeshBuilder.CreatePlane("netTag" + id, { width: NET_TAG_SIZE, height: NET_TAG_SIZE }, scene);
      t.plane.material = getNetTagMat();
      t.plane.billboardMode = 7;        // always faces the camera
      t.plane.isPickable = false;
      t.plane.applyFog = false;
    }
    if (!o || !o.group || !o.loaded || !o.placed) { t.plane.setEnabled(false); continue; }   // wait until his body is loaded and placed
    t.plane.setEnabled(o.group.isEnabled());
    t.plane.visibility = o.fadeA === undefined ? 1 : o.fadeA;   // fades with his body
    const gp = o.group.position;
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = tagPoint(id, o, head);
    const x = hp ? hp.x : gp.x;
    const z = hp ? hp.z : gp.z;
    const lift = dcTags[id] ? DC_TAG_GAP + DC_TAG_HEIGHT_M : NAME_TAG_GAP + NAME_TAG_HEIGHT_M;
    const tipY = hp ? hp.y + lift : gp.y + C.PLAYER_HEIGHT + 0.1;
    t.plane.position.set(x, tipY + NET_TAG_GAP + NET_TAG_SIZE / 2, z);
  }
}

let netState = null;   // what we tell other players we're doing

// SHARED BUILDING: messages that arrive before build.js is ready wait in a queue
let buildReady = false;
const buildQueue = [];
function handleBuildMsg(msg) {
  if (msg.type === "build_all") netLoadAll(msg.pieces);
  else if (msg.type === "build_set") netSet(msg.piece);
  else if (msg.type === "build_del") netDel(msg.uid);
  else if (msg.type === "paint_all") netPaintAll(msg);   // shared grass and mud
  else if (msg.type === "paint") netPaint(msg);
}

// one other player's movement (from a "states" batch)
function applyState(msg) {
  let o = others[msg.id];
  if (!o) {
    o = new Character(scene, "other" + msg.id);
    others[msg.id] = o;
    o.group.position.set(msg.x, msg.y, msg.z);   // stand where he really is from the first frame (before this he sat at 0,0,0: the name flashed there and the distance culling hid him)
    o.group.rotation.y = msg.facing || 0;
    o.load(false);
  }
  // spectating: the crosshair ring pulses while the player I watch is shooting
  if (msg.shooting && spectating() && msg.id === spectateTarget()) pulseSpectateCrosshair();
  const revived = o.awaitingRespawn;   // first position after respawn
  o.applyNet(msg);
  if (revived) {
    o.awaitingRespawn = false;
    o.dead = false;
    o.culled = false;             // tickOthers hides him again if he is too far
    o.placed = false;             // jump to the new spot, don't slide from the old one
    o.tick(0);
    if (o.group) o.group.setEnabled(true);   // the kill message switched him off
  }
  otherNet[msg.id] = msg;   // kept for proximity voice
  if (msg.name) setNameTag(msg.id, msg.name);
}

// HP is shown as real points now (server maxHp, 200), not as a percent
const fullHp = () => window.myStats?.maxHp || 200;
const hudFullHealth = () => window.HUD?.setPlayer({ maxHealth: fullHp(), health: fullHp() });

const onSocketMessage = (e) => {
  lastRecvAt = Date.now();   // any message proves the connection is alive (see the reconnect code)
  const msg = JSON.parse(e.data);
  if (msg.type === "hb") return;   // reply to our "is anybody there?" check
  if (msg.type === "resumed") {    // the server has put us back in our world: send our position again
    lastMove = "";
    if (!dead) hudFullHealth();
    if (spectating()) {   // the connection dropped while spectating
      if (msg.world === "doom") socket.send(JSON.stringify({ type: "spectate_resume" }));
      else {              // the server forgot our world (it restarted): just come back to life here
        stopSpectate();
        dead = false;
        Player.group.setEnabled(true);
        playerShown = true;
        hudFullHealth();
      }
    }
    return;
  }


  if (msg.type === "welcome") { myId = msg.id; return; }
  if (msg.type === "leaderboard") { onLeaderboard(msg, myId); return; }   // HIGH SCORES tower in Planet Doom
  if (msg.type === "chat_history") { toSocial(msg); return; }
  if (msg.type === "presence") { toSocial(msg); return; }   // who is online, for the friends list
  if (msg.type === "coins") helloOk = true;   // the server only sends this after a good hello
  if (msg.type === "dc") {                    // saved Doom Credits (from the database)
    if (typeof msg.total === "number") {
      const el = document.getElementById("dcredits");
      if (el) el.textContent = msg.total.toLocaleString("en-US");
      if (msg.amount > 0) window.HUD?.toast("+" + msg.amount + " DC BANKED");
    }
    return;
  }
  if (msg.type === "carry") { setCarry(Number(msg.amount) || 0); return; }   // what I carry right now
  if (msg.type === "chat") {
    console.log("chat in <-", msg.from, msg.text);
    window.dispatchEvent(new CustomEvent("chat-in", { detail: msg }));   // index.html shows the slide-down banner
  toSocial(msg);
}
  if (msg.type === "build_all" || msg.type === "build_set" || msg.type === "build_del" || msg.type === "paint_all" || msg.type === "paint") {
    if (buildReady) handleBuildMsg(msg);
    else buildQueue.push(msg);
    return;
  }

if (msg.type === "profile") {
  window.selectedCharacter = msg.character;                   // the server is the truth (everybody is manikinn)
  window.myStats = msg;
  statSpeed = msg.speedMult;
  window.HUD?.setPlayer({ level: msg.level || 1, rp: msg.rp || 0, kills: msg.kills || 0, maxHealth: msg.maxHp || 200, health: msg.maxHp || 200 });   // rank + HP shown in the HUD
  window.dispatchEvent(new CustomEvent("profile-ready", { detail: msg }));
  return;
}
// items (heal + grenade): the server keeps the counts, we only show them
if (msg.type === "items") {
  window.setItemCount?.("heal", msg.heal);
  window.setItemCount?.("grenade", msg.grenade);
  if (grenadeSel && !(msg.grenade > 0)) setGrenade(false);   // none left: back to the gun
  return;
}
// items lying on the ground (dropped from the menu)
if (msg.type === "ground_items") { setGroundItems(msg.list); return; }
if (msg.type === "ground_item") { addGroundItem(msg); return; }
if (msg.type === "ground_item_gone") { removeGroundItem(msg.uid); return; }
if (msg.type === "heal") { window.HUD?.setPlayer({ maxHealth: msg.maxHp || 200, health: msg.hp }); window.HUD?.toast("HEALED"); return; }
// the server's rank update (after a kill / death): the CHARACTER tab and the player card follow it
if (msg.type === "rank") { window.HUD?.setRank?.(msg.rp, msg.kills); return; }
if (msg.type === "item_fail") { window.HUD?.toast(msg.text); return; }
  if (msg.type === "team_state") teamSids = new Set(((msg.team && msg.team.members) || []).map(m => m.sid).filter(v => v != null));   // who my teammates are (no aim lock / assist on them)
  if (!scene) return;

  // movement: the server sends one batch 20 times a second (only the players near us that moved)
  if (msg.type === "states") { for (const st of msg.list) applyState(st); return; }
  if (msg.type === "state") { applyState(msg); return; }

  if (msg.type === "dc_tag") { setDcTag(msg.id, msg.amount); return; }
  if (msg.type === "net") { setNetTag(msg.id, !!msg.bad); return; }   // server says his connection is bad / fine again
  if (msg.type === "emote") { others[msg.id]?.playEmote(msg.model); return; }
  if (msg.type === "portal_open") { showRemotePortal(msg); return; }
  if (msg.type === "portal_close") { removeRemotePortal(msg.id, true); return; }   // shrinks away, like mine

  if (msg.type === "leave") { removeDcTag(msg.id); removeNameTag(msg.id); removeHpBar(msg.id); removeNetTag(msg.id); removeRemotePortal(msg.id); }
  if (msg.type === "leave" && others[msg.id]) {
    others[msg.id].dispose();
    delete others[msg.id];
  }

  // sparks + flash on the body for every hit. The damage NUMBER on the body is only for hits by other players;
  // MY bullet hits show the number above my crosshair instead (other kinds like drain keep the body number)
  // while spectating, the player I watch counts as "me": his hits show the same effects, numbers and markers
  const watchedId = spectating() ? spectateTarget() : null;
  const byMe = msg.by === myId || (watchedId != null && msg.by === watchedId);
  const myBullet = byMe && msg.kind === "bullet";
  if (msg.type === "hit" && msg.id !== myId && scene) onHitFx(scene, msg, bodyPos(msg.id), true);   // true = never show the small number floating off the body (sparks stay). My damage numbers show above the crosshair (showDamage)
  if (msg.type === "hit" && msg.id !== myId && myBullet && msg.dmg > 0) showDamage(msg.dmg, msg.zone);
  if (msg.type === "hit" && msg.id !== myId && myBullet) showHpBar(msg.id, msg.hp / (msg.maxHp || 100));   // health bar only on players I shoot
  if (msg.type === "kill_reward") playSfx("kill");   // plays together with the announcer line
  if (msg.type === "kill_reward") showKillBanner(msg);   // first blood logo / kill banner + RP earned
  // my bullet hit someone: show the marker for the body part (the server tells us the zone)
  if (msg.type === "hit" && byMe && msg.kind === "bullet") showHitMarker(msg.zone);
  // the old skull picture is turned off: killbanner.js (kill_reward message) shows the kill text now
  // if (msg.type === "hit" && msg.by === myId && msg.id !== myId && msg.hp <= 0) showKillMarker(msg.kind === "bullet" && msg.zone === "head");

  if (msg.type === "hit" && watchedId != null && msg.id === watchedId) spectateBloodHit(msg.hp / (msg.maxHp || 100));   // spectating: blood screen when the player I watch is hurt
  if (msg.type === "hit" && msg.id === myId) {
    window.HUD?.setPlayer({ maxHealth: msg.maxHp || 200, health: Math.max(0, msg.hp) });   // real HP points (the HUD works out the percent)
    if (msg.hp <= 0 && !dead) {
      dead = true;
      firing = false;
      sprintOn = false;
      window.HUD?.toast("YOU DIED");
    }
  }

if (msg.type === "spectate") {   // Planet Doom: we are dead, the server tells us whom to watch
  dead = true;
  firing = false;
  sprintOn = false;
  gliding = false;
  freeLook = false;
  returning = false;
  Player.group.setEnabled(false);
  playerShown = false;
  onSpectate(msg, scene.getEngine().getRenderingCanvas(), Player.group.position);
}

if (msg.type === "kill") {
  removeHpBar(msg.victim);
  if (msg.victim === myId) { Player.group.setEnabled(false); playerShown = false; }
  else if (others[msg.victim]) { others[msg.victim].dead = true; others[msg.victim].group.setEnabled(false); }
}

// the server tells ME which voice line to play (headshot, double_kill, ...), see announceKill in server.js
if (msg.type === "announce") Announcer.announce(msg.sounds || msg.sound);   // a list plays one after the other

if (msg.type === "loot") {
  spawnLoot(msg.coins);
}

if (msg.type === "claim") {
  if (msg.by === myId) playSfx("coin");   // once per pile, not once per coin
  msg.ids.forEach((id, i) => {
    const c = lootCoins.get(id);
    if (c) { c.state = "wait"; c.by = msg.by; c.wait = i * 0.04; c.speed = 8; }
  });
}

if (msg.type === "coin_gone") {
  msg.ids.forEach(id => {
    const c = lootCoins.get(id);
    if (c) { c.m.dispose(); lootCoins.delete(id); }
  });
}
if (msg.type === "coins") {
  // the server sends the player's saved total, so the HUD always matches the database
  if (typeof msg.total === "number") {
    window.HUD?.setPlayer({ money: msg.total });
    const moneyEl = document.getElementById("money");
    if (moneyEl) moneyEl.textContent = msg.total.toLocaleString("en-US");
  }
}

if (msg.type === "blink") startBlink(msg.id, msg.ms);

if (msg.type === "respawn") {
  if (msg.id === myId) {
    stopSpectate();
    dead = false;
    Player.group.setEnabled(true);
    playerShown = true;
    hudFullHealth();
    if (msg.spot) {                 // Doom: the server chose the spot, appear standing on the ground
      // snow lands rise several metres: start the ground ray high above them, and never go lower than the real snow height
      // (the snow tile at this spot may not be built yet, because tiles are made around where the player is)
      const th = snowGroundY(msg.spot.x, msg.spot.z);
      const gy = Physics.groundBelow(msg.spot.x, Math.max(spawn.y, th) + 8, msg.spot.z);
      spawn.set(msg.spot.x, Math.max(gy === null ? spawn.y : gy, th) + 0.1, msg.spot.z);
      gliding = false;
      respawn();
    } else {
      spawn.x = (Math.random() - 0.5) * 16;
      spawn.z = (Math.random() - 0.5) * 16;
      startDrop();
    }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "alive" }));   // tells the server his moves count again
  } else if (others[msg.id]) {
    others[msg.id].awaitingRespawn = true;   // stays hidden until his first new position arrives
    others[msg.id].placed = false;
  }
}
};
socket.onmessage = onSocketMessage;

let lastMove = "";
setInterval(() => {
  if (socket.readyState !== WebSocket.OPEN || !Player.group || !ready) return;
  if (tunnelActive()) return;   // still in the wormhole: the server has no position for her, so nobody can see or shoot her
  const p = Player.group.position;
  const out = JSON.stringify({ type: "move", x: p.x, y: p.y, z: p.z, ...netState });
  if (out === lastMove) return;   // nothing changed, save bandwidth
  lastMove = out;
  socket.send(out.slice(0, -1) + ',"ts":' + Math.round(performance.now()) + "}");   // when it was sampled (added after the "unchanged" check)
}, 50);




// DOM ELEMENT
const game = document.getElementById("game");

let engine, scene, camera;
let ready = false;
const mapBox = { min: new Vector3(), max: new Vector3() };
const spawn = new Vector3();


const DROP_HEIGHT = 350;
const FALL_MAX = 12;       // was 32
const GLIDE_SPEED = 5;
const BRAKE_H = 35;
const GLIDE_STEER = 14;    // how fast she can move sideways while falling (m/s)
let glideGrace = 0;
let gliding = false;
let myId = null;
let dead = false;

// character stats (filled in by the server's profile message)
let statSpeed = 1;                 // passive speed stat multiplier

// ---- ARRIVAL BLINK: flashes a character's meshes on and off ----
const BLINK_STEP = 150;      // ms per on / off
const blinks = new Map();    // player id -> { start, until, hidden }

function stopBlink(id) {
  blinks.get(id)?.hidden.forEach(m => { m.isVisible = true; });
  blinks.delete(id);
}
function startBlink(id, ms) {
  stopBlink(id);
  const start = performance.now();
  blinks.set(id, { start, until: start + ms, hidden: new Set() });
}
setInterval(() => {
  const now = performance.now();
  for (const [id, b] of blinks) {
    if (now >= b.until) { stopBlink(id); continue; }
    const root = id === myId ? Player.group : others[id]?.group;   // may not exist yet
    if (!root) continue;
    const off = Math.floor((now - b.start) / BLINK_STEP) % 2 === 0;
    if (off) {
      for (const m of root.getChildMeshes()) if (m.isVisible) { m.isVisible = false; b.hidden.add(m); }
    } else {
      b.hidden.forEach(m => { m.isVisible = true; });
      b.hidden.clear();
    }
  }
}, 50);

function startDrop() {
  setupDropFx();
  dropBaseY = spawn.y;
  Physics.teleport(spawn.x, spawn.y + DROP_HEIGHT, spawn.z);
  Player.group.position.set(spawn.x, spawn.y + DROP_HEIGHT, spawn.z);
  vy = 0;
  gliding = true;
  glideGrace = 0.5;
}

let dropBaseY = 0;
const FOG_COLOR = new Color3(0.72, 0.84, 0.96);    // matches your sky's horizon color
const CLOUD_COLOR = new Color3(0.95, 0.96, 0.98);
const CLOUD_H = 110;       // height above the ground of the cloud layer
const CLOUD_THICK = 30;    // how thick it is, in meters

function updateDropFog() {
  if (!gliding) {
    // soft fade at the horizon so the ground edge blends into the sky
    scene.fogMode = Scene.FOGMODE_LINEAR;
    scene.fogColor.copyFrom(FOG_COLOR);
    scene.fogStart = 150;
    scene.fogEnd = 450;     // under GROUND_SIZE / 2 so the edge is always hidden
    return;
  }
  const h = Player.group.position.y - dropBaseY;
  const t = Math.min(1, Math.max(0, h / DROP_HEIGHT));

  // thick fog up high, clearing as she gets close to the ground
  let start = 15;
  let end = Math.min(450, 160 + 2840 * Math.pow(1 - t, 3));   // never see past the edge of the ground circle

  // passing through the cloud layer: very thick white fog for a moment
  let c = Math.max(0, 1 - Math.abs(h - CLOUD_H) / CLOUD_THICK);
  c = c * c * (3 - 2 * c);
  start = start * (1 - c);
  end = end * (1 - c) + 25 * c;

  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogStart = start;
  scene.fogEnd = end;
  scene.fogColor = Color3.Lerp(FOG_COLOR, CLOUD_COLOR, c);
}

let smoke = null, wind = null, fallFx = 0;
const fxPos = new Vector3();

function makeSoftTexture() {
  const t = new DynamicTexture("softDot", 64, scene, false);
  const ctx = t.getContext();
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  t.update();
  t.hasAlpha = true;
  return t;
}

function setupDropFx() {
  if (smoke) return;
  const tex = makeSoftTexture();

  // smoke trail: puffs stay in the air where she was
  smoke = new ParticleSystem("fallSmoke", 400, scene);
  smoke.particleTexture = tex;
  smoke.emitter = fxPos;
  smoke.minEmitBox = new Vector3(-0.25, -0.3, -0.25);
  smoke.maxEmitBox = new Vector3(0.25, 0.9, 0.25);
  smoke.color1 = new Color4(1, 1, 1, 0.5);
  smoke.color2 = new Color4(0.85, 0.9, 1, 0.35);
  smoke.colorDead = new Color4(1, 1, 1, 0);
  smoke.minSize = 0.4; smoke.maxSize = 1.1;
  smoke.minLifeTime = 0.8; smoke.maxLifeTime = 1.6;
  smoke.direction1 = new Vector3(-0.3, 0.5, -0.3);
  smoke.direction2 = new Vector3(0.3, 1.5, 0.3);
  smoke.minEmitPower = 0.5; smoke.maxEmitPower = 1.5;
  smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  smoke.emitRate = 0;
  smoke.start();

  // wind streaks: thin lines rushing upward past her
  wind = new ParticleSystem("fallWind", 300, scene);
  wind.particleTexture = tex;
  wind.emitter = fxPos;
  wind.minEmitBox = new Vector3(-2.5, -4, -2.5);
  wind.maxEmitBox = new Vector3(2.5, 1, 2.5);
  wind.color1 = new Color4(1, 1, 1, 0.55);
  wind.color2 = new Color4(0.9, 0.95, 1, 0.35);
  wind.colorDead = new Color4(1, 1, 1, 0);
  wind.minSize = 0.04; wind.maxSize = 0.1;
  wind.minScaleY = 12; wind.maxScaleY = 22;        // long thin streaks
  wind.minLifeTime = 0.35; wind.maxLifeTime = 0.6;
  wind.direction1 = new Vector3(0, 1, 0);
  wind.direction2 = new Vector3(0, 1, 0);
  wind.minEmitPower = 30; wind.maxEmitPower = 45;
  wind.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
  wind.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  wind.emitRate = 0;
  wind.start();
}

function updateDropFx() {
  if (!smoke) return;
  const p = Player.group.position;
  fxPos.set(p.x, p.y + 0.8, p.z);
  const f = gliding ? Math.min(1, Math.max(0, -vy / FALL_MAX)) : 0;
  smoke.emitRate = 90 * f;
  wind.emitRate = 160 * f * f;       // streaks only show up at real speed
}

const otherNet = {};            // player id -> their last "state" message
initSpectate({
  others, otherNet,
  send: m => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m)); },
  shoulder: () => ({ side: AIM_SHIFT, rise: AIM_RISE })   // same over-the-shoulder offset as the normal camera
});

// PROXIMITY VOICE: the mic button joins / mutes. Range, peer cap and ICE servers come from server.js
initVoice({
  socket,
  getMyId: () => myId,
  getListener: () => {                       // where I stand and which way I look (the scene is right-handed, like Web Audio)
    if (!Player.group || !camera) return null;
    const p = Player.group.position, f = camFwd;
    return { x: p.x, y: p.y, z: p.z, fx: f.x, fy: f.y, fz: f.z };
  },
  getPeerPos: id => otherNet[id] || null,    // their last movement message has x, y, z
  toast: t => window.HUD?.toast(t)
});
// forget the last state message of players who left
function updateOtherNet() {
  for (const key in otherNet) if (!others[key]) delete otherNet[key];
}

// SOUNDS OF OTHER PLAYERS (gun, running, slide, reload), louder when close. The listener is me, or the player I watch.
function tickRemoteSfx() {
  const at = spectating() ? spectateFocus() : (Player.group && Player.group.position);
  if (!at || !camera) return;
  const list = [];
  for (const id in otherNet) {
    const o = others[id], s = otherNet[id];
    if (!o || o.dead || Number(id) === myId) continue;
    list.push({ id, x: s.x, y: s.y + 1, z: s.z, shooting: !!s.shooting, moving: !!s.moving, sprint: !!s.sprint,
                grounded: s.grounded !== false, sliding: !!s.sliding, reload: s.reload || 0 });
  }
  Sfx.tickRemote(list, { x: at.x, y: at.y + 1.5, z: at.z, fx: camFwd.x, fy: camFwd.y, fz: camFwd.z });
}

const lootCoins = new Map();   // id -> coin
let coinBase = null;

function makeCoinBase() {
  const mat = new StandardMaterial("coinMat", scene);
  mat.diffuseColor = new Color3(1, 0.8, 0.1);
  mat.emissiveColor = new Color3(0.9, 0.6, 0.05);
  coinBase = MeshBuilder.CreateCylinder("coinBase", { height: 0.06, diameter: 0.3, tessellation: 20 }, scene);
  coinBase.bakeTransformIntoVertices(Matrix.RotationX(Math.PI / 2));   // stands upright like a real coin
  coinBase.material = mat;
  coinBase.isPickable = false;
  coinBase.isVisible = false;
}


function spawnLoot(list) {
  if (!coinBase) makeCoinBase();
  for (const c of list) {
    const m = coinBase.createInstance("coin" + c.id);
    m.position.set(c.x, c.y + 1, c.z);
    m.rotation.y = Math.random() * Math.PI * 2;
    lootCoins.set(c.id, {
      m, state: "toss", t: 0, by: null, speed: 0, wait: 0,
      delay: Math.random() * 0.25,
      dur: 0.55 + Math.random() * 0.3,
      sx: c.x, sy: c.y + 1, sz: c.z, rx: c.rx, rz: c.rz, ry: c.y + 0.2 + c.h,
      hop: 1.5 + Math.random() * 1.5,
      flips: (Math.random() < 0.5 ? -1 : 1) * (2 + Math.floor(Math.random() * 3)),
      tilt: (Math.random() - 0.5) * 2.4,                 // each coin rests at its own angle
      spinY: (2 + Math.random() * 3) * (Math.random() < 0.5 ? -1 : 1)
    });
  }
}

function updateLoot(dt) {
  for (const [id, c] of lootCoins) {
    const m = c.m;
    if (c.state === "toss") {
      c.t += dt;
      const u = Math.min(1, Math.max(0, (c.t - c.delay) / c.dur));
      m.position.x = c.sx + (c.rx - c.sx) * u;
      m.position.z = c.sz + (c.rz - c.sz) * u;
      m.position.y = c.sy + (c.ry - c.sy) * u + 4 * c.hop * u * (1 - u);
      m.rotation.x = c.flips * Math.PI * 2 * u + c.tilt * u;
      m.rotation.y += c.spinY * dt;
      if (u >= 1) c.state = "rest";
    } else if (c.state === "rest") {
      m.rotation.x = c.tilt;
      m.rotation.y += c.spinY * dt * 0.2;                // slow sparkle in the pile
    } else if (c.state === "wait") {
      c.wait -= dt;                                      // coins leave one after another
      if (c.wait <= 0) c.state = "fly";
    } else {
      const tp = c.by === myId ? Player.group.position : others[c.by]?.group.position;
      if (!tp) { m.dispose(); lootCoins.delete(id); continue; }
      c.speed += dt * 40;
      m.rotation.y += 20 * dt;
      const dx = tp.x - m.position.x, dy = tp.y + 1 - m.position.y, dz = tp.z - m.position.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 0.6) { m.dispose(); lootCoins.delete(id); continue; }
      const s = Math.min(d, c.speed * dt) / d;
      m.position.x += dx * s; m.position.y += dy * s; m.position.z += dz * s;
    }
  }
}



let facing = 0, vy = 0, grounded = false;
// ---- JUMP FEEL (Free Fire style) - tune these ----
const AIR_TURN_BOOST = 1.3;   // camera sensitivity while in the air (1 = same as ground, bigger = faster)
const AIR_MOVE_MULT = 1.6;    // how fast the joystick moves her in the air (bigger = more noticeable)
const AIR_MIN_SPEED = C.SPRINT_SPEED;   // in the air she never moves slower than this when you push the joystick
let jumpedUp = false;         // true from the moment she jumps until she lands
let stance = "stand";            // "stand" | "crouch" | "lay"
let sprintOn = false;
const eyeEl = document.getElementById("btnEye");
const reloadBtn = document.getElementById("btnReload");
const SHOOT_MOVE_SPEED = C.WALK_SPEED * 0.7;   // m/s she travels while shooting. 0 = she cannot move (and cannot strafe) while shooting. Raise for faster strafing
const RELOAD_MOVE_SPEED = C.WALK_SPEED * 2.0;   // m/s she travels while the reload clip plays
let eyeShown = false;
function showEye(on) {
  if (on === eyeShown) return;                        // only touch the DOM when it changes
  eyeShown = on;
  if (eyeEl) eyeEl.classList.toggle("run", on);
}
const inventory = [];
const worldNodes = {};   // id -> the Babylon node for that object
let nearby = null;       // the interactable she is currently close to
// ---------------------------------------------------------------
//  GRAPHICS: presets, saved in localStorage, cycled by the GRAPHICS button
// ---------------------------------------------------------------
const GFX_LEVELS = [
  { name: "LOW", maxPixels: 800 * 450 },
  { name: "MEDIUM", maxPixels: 1280 * 720 },
  { name: "HIGH",   maxPixels: 1920 * 1080 }
];

let gfxIndex = parseInt(localStorage.getItem("gfx"), 10);
const isPhone = /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent);
if (isNaN(gfxIndex) || gfxIndex < 0 || gfxIndex >= GFX_LEVELS.length) gfxIndex = isPhone ? 0 : 1;

// keeps the render size within the chosen preset, so fullscreen doesn't overload the GPU
function applyResolution() {
  if (!engine) return;
  const dpr = window.devicePixelRatio || 1;
  const pixels = game.clientWidth * game.clientHeight * dpr * dpr;
  // divided by dpr: the engine counts in screen (CSS) pixels, so without this phones render far below the preset
  const level = Math.max(1, Math.sqrt(pixels / GFX_LEVELS[gfxIndex].maxPixels)) / dpr;
  engine.setHardwareScalingLevel(level);
   console.log("graphics:", GFX_LEVELS[gfxIndex].name,
    "scale", level.toFixed(2),
    "render size", engine.getRenderWidth(), "x", engine.getRenderHeight());
  engine.maxFPS = gfxIndex === 0 ? 30 : 60;
}

// PERF: image-based lighting (environment texture) and tone mapping are heavy on phones,
// so they only run on MEDIUM and HIGH. LOW turns them off.
let envTex = null;
function applyLighting() {
  if (!scene) return;
if (gfxIndex >= 2 && window.currentWorld !== "doom") {
    if (!envTex) envTex = CubeTexture.CreateFromPrefilteredData(
      "https://assets.babylonjs.com/environments/environmentSpecular.env", scene);
    scene.environmentTexture = envTex;
    scene.environmentIntensity = 0.8;
  } else {
    scene.environmentTexture = null;
  }
  scene.imageProcessingConfiguration.toneMappingEnabled = gfxIndex >= 1;
}

// picks one of the three graphics levels (the LOW / MEDIUM / HIGH buttons in the settings screen)
function setGraphics(i) {
  if (i < 0 || i >= GFX_LEVELS.length || i === gfxIndex) return;
  gfxIndex = i;
  localStorage.setItem("gfx", gfxIndex);
  window.HUD?.setGraphics?.(GFX_LEVELS[gfxIndex].name);
  applyResolution();
  applyLighting();
}
document.addEventListener("hud:setting", e => {
  if (e.detail && e.detail.key === "graphics") setGraphics(GFX_LEVELS.findIndex(l => l.name === e.detail.value));
});


// ---------------------------------------------------------------
//  INPUT: joystick (left), camera drag, buttons (right), keyboard (testing)
// ---------------------------------------------------------------
let joyX = 0, joyY = 0, jumpReq = false;
const keys = {};
let yaw = 0, pitch = 0.10;
let freeLook = false, lockYaw = 0, returning = false;   // free look: movement stays relative to the camera angle at the moment you pressed the eye

const SAVE_KEY = "reborn_inventory";

function loadSavedInventory() {
  try {
    return JSON.parse(localStorage.getItem(SAVE_KEY)) || [];
  } catch (e) {
    return [];
  }
}

function saveInventory() {
  localStorage.setItem(SAVE_KEY, JSON.stringify(inventory));
}

// what the HUD shows for each pickup
const ITEM_DATA = {
  bag: { code: "BAG", name: "COFFEE BAG", type: "misc", description: "A sealed bag of coffee beans. Heavy, but worth something." }
};
// hides the object and puts it in the inventory
function pickUp(def) {
  const node = worldNodes[def.id];
  if (!node) { console.warn("pickup: no mesh for", def.id); window.HUD?.toast("CAN'T PICK UP"); return; }
  node.setEnabled(false);
  inventory.push(def.id);
  saveInventory();
  if (ITEM_DATA[def.id] && window.HUD) HUD.addItem({ ...ITEM_DATA[def.id], amount: 1 });
  nearby = null;
  if (window.HUD) HUD.toast("PICKED UP " + (def.label || def.id));
  console.log("inventory:", inventory);
}

// ---------------------------------------------------------------
//  GROUND ITEMS: packs dropped from the menu (built with pickups.js)
// ---------------------------------------------------------------
const HEALTH_IMG = "images/icons/hud_heart.png";   // the heart picture (same one pickups.js uses). Change the path if yours lives elsewhere
const ITEM_NAMES = { heal: "HEALTH PACK", grenade: "GRENADE" };
const groundNodes = new Map();     // uid -> { item: { dispose }, d: { uid, id, amount, x, y, z } }
let groundPending = null;          // ground items that arrived before the scene was ready

function addGroundItem(d) {
  if (!scene) { (groundPending = groundPending || []).push(d); return; }
  removeGroundItem(d.uid);
  const item = createGroundItem(scene, d.id, d.amount, new Vector3(d.x, d.y, d.z), { healthImage: HEALTH_IMG });
  groundNodes.set(d.uid, { item, d });
}
function removeGroundItem(uid) {
  const g = groundNodes.get(uid);
  if (!g) return;
  g.item.dispose();
  groundNodes.delete(uid);
}
function setGroundItems(list) {            // the full list for this world (login, portal)
  for (const uid of [...groundNodes.keys()]) removeGroundItem(uid);
  groundPending = null;
  (list || []).forEach(addGroundItem);
}

// the orb's buttons: the game does "pickup", other actions are announced by the event and handled by whoever owns them
window.addEventListener("interact-action", e => {
  const a = e.detail && e.detail.action;
  const t = nearby;
  if (!t || dead) return;
  if (a === "pickup") {
    if (t.kind === "ground") {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type: "pickup_item", uid: t.uid }));
      window.HUD?.toast("PICKED UP x" + t.data.amount + " " + ITEM_NAMES[t.data.id]);
    } else pickUp(t.def);
  } else {
    console.log("interact action:", a, t.key);   // open / place / push: hook your logic on the "interact-action" event
  }
});

// coming back from the shop: ask the server to count the packs again
window.addEventListener("shop-close", () => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "items_refresh" }));
});

// COMBAT //
// ---------------- SHOOTING ----------------
const GUNS = {
  primary:   { mag: 30, reserve: 10210, size: 30, delay: 0.075, reloadTime: 2.0 }   // delay 0.075 s = 800 rounds a minute
};
let gunSlot = "primary", firing = false, fireCd = 0, reloadT = 0;
const fireDir = new Vector3(), fireOrigin = new Vector3();
let hitMat = null;
// the weapon bar: GUN = gun in the hand, HAND = gun back on the back (empty hands)
window.addEventListener("weapon-select", e => { setGrenade(false); setGunHand(e.detail !== "hand"); });

// the item bar: heal is done by the server (it keeps the counts), the grenade is selected here
window.addEventListener("item-use", e => {
  if (dead || socket.readyState !== WebSocket.OPEN) return;
  if (e.detail === "heal") socket.send(JSON.stringify({ type: "use_item", id: "heal" }));
  else if (e.detail === "grenade") setGrenade(!grenadeSel);   // tap again to put it away
});

// DROP from the menu's ITEMS tab: the server takes that many off the player's count and puts them on the ground
window.addEventListener("item-drop", e => {
  if (dead || socket.readyState !== WebSocket.OPEN) return;
  const d = e.detail || {};
  if (d.id !== "heal" && d.id !== "grenade") return;
  const p = Player.group.position;
  const dx = p.x + Math.sin(facing) * 0.9, dz = p.z + Math.cos(facing) * 0.9;   // a bit in front of her
  const gy = Physics.groundBelow(dx, p.y + 1.5, dz);
  socket.send(JSON.stringify({ type: "drop_item", id: d.id, amount: Math.max(1, Math.floor(d.amount) || 1),
                               x: dx, y: gy === null ? p.y : gy, z: dz }));
});

// ---------------- GRENADE ----------------
let grenadeSel = false;      // grenade picked: the shoot button throws it
let grenadeAim = false;      // shoot button held: the arc is showing
let grenadeThrow = null;     // { clip, t, release, yaw, angle } while the throw animation plays
const nadeStart = new Vector3();

// grenade picture on the shoot button (added from here, so index.html stays the same)
const nadeIco = document.createElement("img");
nadeIco.className = "nade-ico";
nadeIco.src = "images/icons/hud_grenade.png";
nadeIco.alt = "";
document.getElementById("shootKnob")?.appendChild(nadeIco);
const nadeStyle = document.createElement("style");
nadeStyle.textContent =
  "#btnShoot #shootKnob img.nade-ico { display: none; object-fit: contain; filter: none; }" +
  "#btnShoot.grenade-mode #shootKnob img.bullet-ico, #btnShoot.grenade-mode #shootKnob img.hand-ico { display: none; }" +
  "#btnShoot.grenade-mode #shootKnob img.nade-ico { display: block; }";
document.head.appendChild(nadeStyle);

function syncGrenadeUi() {
  document.getElementById("btnShoot")?.classList.toggle("grenade-mode", grenadeSel);
  document.getElementById("itabGrenade")?.classList.toggle("on", grenadeSel);
  if (grenadeSel) document.getElementById("wtabHand")?.classList.remove("on");
}

function setGrenade(on) {
  if (on && (dead || gliding)) return;
  if (on && Number(document.getElementById("countGrenade")?.textContent) <= 0) {
    window.HUD?.toast("NO GRENADES");
    return;
  }
  grenadeSel = on;
  if (on) { firing = false; setGunHand(false); }     // gun goes on the back
  else { grenadeAim = false; Grenade.hideArc(); }
  syncWeaponUi();
}

// drag up = throw higher and farther, drag down = shorter
function grenadeAngle() { return Math.max(0.05, Math.min(1.1, 0.65 - pitch)); }

function grenadeHand() {
  const p = Player.group.position;
  return nadeStart.set(p.x, p.y + C.PLAYER_HEIGHT * (stance === "crouch" ? 0.5 : 0.8), p.z);
}

function releaseGrenade() {
  grenadeAim = false;
  Grenade.hideArc();
  if (dead || gliding || grenadeThrow || stance === "lay") return;
  const moving = !!netState?.moving;
  const clip = stance === "crouch" ? "grenadeCrouch" : moving ? "grenadeRun" : "grenadeStand";
  const t = Player.playGrenade(clip);
  if (!t) return;
  // release = when the grenade leaves her hand (0.5 = halfway through the animation)
  grenadeThrow = { clip, t, release: t * 0.5, yaw, angle: grenadeAngle() };
}

function updateGrenade(dt) {
  Grenade.tickGrenade(dt);
  if (grenadeSel && (dead || gliding)) setGrenade(false);
  if (grenadeAim) {
    if (stance === "lay") Grenade.hideArc();
    else Grenade.showArc(scene, grenadeHand(), yaw, grenadeAngle());
  }
  const g = grenadeThrow;
  if (!g) return;
  if (dead) { grenadeThrow = null; return; }
  g.t -= dt;
  if (g.release !== null && (g.release -= dt) <= 0) {
    g.release = null;
    Grenade.launch(scene, grenadeHand(), g.yaw, g.angle);
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "use_item", id: "grenade" }));   // the server takes one off the count
  }
  if (g.t <= 0) grenadeThrow = null;
}

// SWITCH: gun on the back (default) <-> gun in the right hand
const gunSwitchBtn = document.getElementById("btnGun");
// ===== EMOTES: the emote wheel plays the GLB animation on the local character (player.js) =====
window.addEventListener("emote-select", e => {
  if (!e.detail || !e.detail.model) return;
  Player.getLocal()?.playEmote(e.detail.model);
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "emote", model: e.detail.model }));
});

function gunInHand() { return !!Player.getLocal()?.gunInHand; }
function setGunHand(inHand) {
  if (inHand && grenadeSel) setGrenade(false);   // taking the gun out puts the grenade away
  const me = Player.getLocal();
  if (!me || !me.gun || dead || gliding || inHand === !!me.gunInHand) { syncWeaponUi(); return; }
  if (!inHand) {                                   // putting the gun away: stop shooting and reloading
    firing = false;
    if (reloadT > 0) { cancelReload(); Sfx.stopReload(); }
  } else {
    Sfx.setGun(gunSlot);
  }
  me.setGunInHand(inHand);
  syncWeaponUi(inHand);
}
function toggleGun() { setGunHand(!gunInHand()); }

// ===== WEAPON EQUIP: nobody carries a gun until one is claimed in the shop and equipped in the HUD =====
// hud.js sends "hud:equip" with the weapon (model path on R2). Unequip sends code null and the gun disappears.
let wantedWeapon = "";
function weaponPath() {
  const base = (window.ASSET_BASE || "https://assets.reborn.name.ng/").replace(/\/+$/, "") + "/";
  // weapon links saved before the move still start with the old r2.dev address: accept both
  for (const b of [base, "https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev/"]) if (wantedWeapon && wantedWeapon.startsWith(b)) return wantedWeapon.slice(b.length);
  return "";
}
function applyWeapon() {
  const me = Player.getLocal();
  if (!me) return;                               // character not made yet: "game-ready" below applies it
  if (!wantedWeapon) {                           // unequipped: stop shooting / reloading, then drop the gun
    firing = false;
    if (reloadT > 0) { cancelReload(); Sfx.stopReload(); }
  }
  me.setWeapon(wantedWeapon);
  syncWeaponUi();
}
document.addEventListener("hud:equip", e => {
  const d = e.detail;
  if (!d || d.slot !== "weapon") return;
  wantedWeapon = (d.code && d.weapon && d.weapon.model) || "";
  if (d.code && !wantedWeapon) window.HUD?.toast("THIS WEAPON HAS NO MODEL YET");
  applyWeapon();
});
window.addEventListener("game-ready", applyWeapon);

// keeps everything that shows "gun in hand or not" in step: the switch button, the GUN / HAND tabs
// and the shoot button (hand icon instead of the bullet while the gun is on the back)
let lastHandUi = null;
function syncWeaponUi(inHand = gunInHand()) {
  lastHandUi = inHand;
  gunSwitchBtn?.classList.toggle("on", inHand);
  document.getElementById("btnShoot")?.classList.toggle("hand-mode", !inHand);
  window.setWeaponTab?.(inHand ? "primary" : "hand");
  syncGrenadeUi();
}

function syncAmmo() {
  window.setAmmo?.(gunSlot, GUNS[gunSlot].mag, GUNS[gunSlot].reserve);
}

function startReload() {
  if (!gunInHand()) return;                        // gun is on the back
  const g = GUNS[gunSlot];
  if (reloadT > 0 || g.mag === g.size) return;
  reloadT = g.reloadTime;
  Player.playReload(g.reloadTime);
  Sfx.playReload();
  reloadBtn?.style.setProperty("--p", "0deg");
}

function cancelReload() {
  reloadT = 0;
  Player.stopReload();
  reloadBtn?.style.setProperty("--p", "0deg");
}

function finishReload() {
  const g = GUNS[gunSlot];
  g.mag = g.size;                                  // refill the magazine; the reserve is never used up
  syncAmmo();
  cancelReload();
}

let hitBase = null;

// bullet impact sparks: a small pool made once and reused (no new mesh / timer per shot, so no garbage and no hitch)
const HIT_POOL = 12, HIT_LIFE = 0.3;
let hitPool = null, hitPoolI = 0;
const hitPos = new Vector3();
function initHitPool() {
  if (hitPool || !scene) return;
  hitMat = new StandardMaterial("hitMat", scene);
  hitMat.emissiveColor = new Color3(1, 0.6, 0.1);
  hitMat.disableLighting = true;
  hitBase = MeshBuilder.CreateSphere("hitBase", { diameter: 0.15, segments: 4 }, scene);
  hitBase.material = hitMat;
  hitBase.isPickable = false;
  hitBase.isVisible = false;
  hitPool = [];
  for (let i = 0; i < HIT_POOL; i++) {
    const m = hitBase.createInstance("hit" + i);
    m.isPickable = false;
    m.setEnabled(false);
    hitPool.push({ m, t: 0 });
  }
  try { hitMat.forceCompilationAsync(hitBase).catch(() => {}); } catch (e) {}   // compile the shader now, not on the first shot
}
function spawnHit(pos) {
  if (!hitPool) initHitPool();
  const h = hitPool[hitPoolI];
  hitPoolI = (hitPoolI + 1) % HIT_POOL;
  h.m.position.copyFrom(pos);
  h.m.setEnabled(true);
  h.t = HIT_LIFE;
}
function tickHits(dt) {
  if (!hitPool) return;
  for (let i = 0; i < hitPool.length; i++) {
    const h = hitPool[i];
    if (h.t > 0 && (h.t -= dt) <= 0) h.m.setEnabled(false);
  }
}
// FF-style hit claim: who is under MY crosshair right now (same check as the red dot, on the exact ray being fired).
// Sent with the shot so the server counts what I saw. Returns { id, zone } or null.
function lockClaim(reach) {
  for (const id in others) {
    const ch = others[id];
    if (!ch.group || !ch.group.isEnabled()) continue;
    if (teamSids.has(Number(id))) continue;
    const zone = aimZone(fireOrigin, fireDir, reach, ch.group.position, otherNet[id]);
    if (zone) return { id: Number(id), zone };
  }
  return null;
}
function shoot() {
  if (dead || gliding) return;   // no shooting during the sky drop
  const g = GUNS[gunSlot];
  if (g.mag <= 0) {
    startReload();
    return;
  }
  g.mag--; fireCd = g.delay + Math.max(fireCd, -0.03); syncAmmo();   // keeps the leftover time of the frame, so the real rate is 800/min even at 30 or 60 fps
  crosshairSpread = Math.min(1, crosshairSpread + CROSSHAIR_KICK);
  Player.playShoot(g.delay + 0.1);
  // ray goes where the camera looks, starting just in front of the player
  fireDir.copyFrom(camFwd);
  const reach0 = camDistNow + 0.5;
  fireOrigin.set(camera.position.x + fireDir.x * reach0, camera.position.y + fireDir.y * reach0, camera.position.z + fireDir.z * reach0);
  const d = Physics.raycast(fireOrigin.x, fireOrigin.y, fireOrigin.z,
                            fireDir.x, fireDir.y, fireDir.z, 300);
  if (socket.readyState === WebSocket.OPEN) {
  socket.send(JSON.stringify({
    type: "shoot",
    ox: fireOrigin.x, oy: fireOrigin.y, oz: fireOrigin.z,
    dx: fireDir.x, dy: fireDir.y, dz: fireDir.z,
    dist: d >= 0 ? d : 300,    // a wall in the way shortens the shot
    lock: lockClaim(d >= 0 ? d : 300)   // who my red crosshair was on (or null)
  }));
}
  if (d >= 0) spawnHit(hitPos.copyFrom(fireDir).scaleInPlace(d).addInPlace(fireOrigin));
}


// hides every ".battle-only" element (buttons, minimap, compass, weapon bar) while she falls from the sky
const dropHudStyle = document.createElement("style");
dropHudStyle.textContent = "body.sky-drop .battle-only { display: none !important; }";
document.head.appendChild(dropHudStyle);
let dropHudOn = false;

// crosshair ring: 0 = resting, 1 = widest. Each shot widens it, then it settles back
let crosshairEl = null, crosshairSpread = 0, crosshairShown = -1;
const CROSSHAIR_KICK = 0.35;    // how much each shot widens the ring
const CROSSHAIR_SETTLE = 8;     // how fast it closes again (bigger = faster)

// the crosshair dot is red only while it is on an enemy's HEAD (css: #crosshair.locked). Checked 20 times a second
let lockTimer = 0, aimLocked = false;
const lockDir = new Vector3(), lockOrigin = new Vector3();
let teamSids = new Set();   // socket ids of my teammates (from team_state). The server lets bullets pass through them
function updateAimLock(dt) {
  lockTimer -= dt;
  if (lockTimer > 0) return;
  lockTimer = 0.05;
  if (spectating()) {   // spectating: is the spectate crosshair on an enemy? (the player I watch is not a target)
    let sOn = false;
    const watched = spectateTarget();
    const dir = camera.getForwardRay(1).direction;
    const head = camera.getTarget();   // the camera looks at the watched player's head
    lockDir.copyFrom(dir);
    lockOrigin.copyFrom(camera.position).addInPlace(lockDir.scale(Vector3.Distance(camera.position, head) + 0.5));   // start past his body
    const wall = Physics.raycast(lockOrigin.x, lockOrigin.y, lockOrigin.z, lockDir.x, lockDir.y, lockDir.z, 300);
    const reach = wall >= 0 ? wall : 300;
    for (const id in others) {
      const ch = others[id];
      if (Number(id) === watched || !ch.group || !ch.group.isEnabled()) continue;
      if (aimZone(lockOrigin, lockDir, reach, ch.group.position, otherNet[id])) { sOn = true; break; }
    }
    setSpectateLock(sOn);
    return;
  }
  let on = false;
  let anyOther = false;
  for (const id in others) { const g = others[id].group; if (g && g.isEnabled()) { anyOther = true; break; } }
  if (anyOther && document.body.dataset.hud === "battle" && !dead && !gliding) {
    // the same ray a shot would use (see shoot())
    lockDir.copyFrom(camFwd);
    lockOrigin.copyFrom(camera.position).addInPlace(lockDir.scale(camDistNow + 0.5));
    const wall = Physics.raycast(lockOrigin.x, lockOrigin.y, lockOrigin.z, lockDir.x, lockDir.y, lockDir.z, 300);
    const reach = wall >= 0 ? wall : 300;                  // a wall in the way ends the ray
    for (const id in others) {
      const ch = others[id];
      if (!ch.group || !ch.group.isEnabled()) continue;    // dead players are hidden
      if (teamSids.has(Number(id))) continue;              // teammates are not targets
      if (aimZone(lockOrigin, lockDir, reach, ch.group.position, otherNet[id])) { on = true; break; }
    }
  }
  if (on !== aimLocked) {
    aimLocked = on;
    if (crosshairEl) crosshairEl.classList.toggle("locked", on);
  }
}

// ---- AIM ASSIST: while you shoot, the aim is pulled to the chest of an enemy near the crosshair ----
const ASSIST_RANGE = 40;      // metres: enemies farther than this are not locked
const ASSIST_ANGLE = 20;       // degrees around the crosshair that can grab an enemy (bigger = stronger)
const ASSIST_SPEED = 10;      // how fast the aim moves onto him (bigger = snappier)
const assistDir = new Vector3();
const assistFrom = new Vector3(), assistTmp = new Vector3(), assistBest = new Vector3();   // reused every frame: no garbage
function aimAssist(dt) {
  if (!firing || !gunInHand() || reloadT > 0 || dead || freeLook || document.body.dataset.hud !== "battle") return;
  const look = camFwd;
  const from = assistFrom.copyFrom(camera.position).addInPlace(assistTmp.copyFrom(look).scaleInPlace(camDistNow + 0.5));
  let found = false, bestA = ASSIST_ANGLE * Math.PI / 180;
  for (const id in others) {
    const ch = others[id];
    if (!ch.group || !ch.group.isEnabled()) continue;
    if (teamSids.has(Number(id))) continue;                // aim assist never pulls onto a teammate
    const feet = ch.group.position, net = otherNet[id];
    // already on his body: leave the aim alone, so you can drag up to the head
    if (aimZone(from, look, ASSIST_RANGE, feet, net)) return;
    const chestY = net?.head ? net.head[1] * 0.75 : 1.15;
    assistDir.set(feet.x, feet.y + chestY, feet.z).subtractInPlace(from);
    const len = assistDir.length();
    if (len > ASSIST_RANGE || len < 1) continue;
    assistDir.scaleInPlace(1 / len);
    const a = Math.acos(Math.min(1, Vector3.Dot(look, assistDir)));
    if (a >= bestA) continue;
    const wall = Physics.raycast(from.x, from.y, from.z, assistDir.x, assistDir.y, assistDir.z, len);
    if (wall >= 0 && wall < len - 0.3) continue;          // never lock through walls
    bestA = a; assistBest.copyFrom(assistDir); found = true;
  }
  if (!found) return;
  const best = assistBest;
  let dy = Math.atan2(-best.x, -best.z) - yaw;
  while (dy > Math.PI) dy -= Math.PI * 2;
  while (dy < -Math.PI) dy += Math.PI * 2;
  const dp = Math.asin(-best.y) - Math.asin(-look.y);
  const k = Math.min(1, dt * ASSIST_SPEED);
  yaw += dy * k;
  pitch = Math.max(-0.5, Math.min(1.2, pitch + dp * k));
}

// where my own head is, measured from my feet (sent to others so headshots match the model)
function myHead() {
  const head = Player.getLocal()?.charNodes?.["head"];
  if (!head) return undefined;
  const h = head.getAbsolutePosition(), p = Player.group.position;
  const round = v => Math.round(v * 20) / 20;
  return [round(h.x - p.x), round(h.y - p.y), round(h.z - p.z)];
}

function updateFire(dt) {
  fireCd -= dt;
  if (gunInHand() !== lastHandUi) syncWeaponUi();   // something else moved the gun (respawn, drop...)
  if (!hitPool) {
    initHitPool();
    if (hitPool) { try { prewarmHitFx(scene); } catch (e) { console.warn("fx prewarm failed", e); } }
  }
  tickHits(dt);
  if (!crosshairEl) crosshairEl = document.getElementById("crosshair");
  if (crosshairEl) {
    crosshairSpread *= Math.max(0, 1 - dt * CROSSHAIR_SETTLE);
    const q = Math.round(crosshairSpread * 40) / 40;          // only touch the page when the ring really changed
    if (q !== crosshairShown) { crosshairShown = q; crosshairEl.style.setProperty("--spread", q.toFixed(3)); }
  }
  updateAimLock(dt);
  if (gliding !== dropHudOn) {
    dropHudOn = gliding;
    document.body.classList.toggle("sky-drop", gliding);
  }
  if (gliding) {                       // sky drop: stop shooting, reloading and the gun sound
    firing = false;
    if (reloadT > 0) { cancelReload(); Sfx.stopReload(); }
    Sfx.shootLoop(false);
    return;
  }
 if (reloadT > 0) {
  reloadT -= dt;
  const p = Math.min(1, Math.max(0, 1 - reloadT / GUNS[gunSlot].reloadTime));
  reloadBtn?.style.setProperty("--p", (p * 360) + "deg");
  if (reloadT <= 0) finishReload();
  return;
}
  aimAssist(dt);
  const armed = gunInHand();                       // no shooting while the gun is on the back
  if (firing && armed && fireCd <= 0 && document.body.dataset.hud === "battle") shoot();
  Sfx.shootLoop(firing && armed && document.body.dataset.hud === "battle" && reloadT <= 0 && GUNS[gunSlot].mag > 0);
}




function setupInput(canvas) {
  const stickEl = document.getElementById("joystick");
  const knobEl = document.getElementById("knob");
  let stickId = null;

  function stickUpdate(e) {
    const r = stickEl.getBoundingClientRect();
    const R = r.width / 2;
    const max = R * 0.6;
    let dx = e.clientX - (r.left + R);
    let dy = e.clientY - (r.top + R);
    const len = Math.hypot(dx, dy);
    if (len > max) { dx = dx / len * max; dy = dy / len * max; }
    joyX = dx / max;
    joyY = dy / max;
    if (C.MOVE_KNOB) knobEl.style.transform = "translate(" + dx + "px," + dy + "px)";
  }
  function stickEnd(e) {
    if (e.pointerId !== stickId) return;
    stickId = null; joyX = joyY = 0;
    if (C.MOVE_KNOB) knobEl.style.transform = "";
  }
  if (stickEl) {
    stickEl.addEventListener("pointerdown", e => { stickId = e.pointerId; stickEl.setPointerCapture(e.pointerId); cancelAutoRun(); stickUpdate(e); });
    stickEl.addEventListener("pointermove", e => { if (e.pointerId === stickId) stickUpdate(e); });
    stickEl.addEventListener("pointerup", stickEnd);
    stickEl.addEventListener("pointercancel", stickEnd);
  }

  // drag anywhere on the game to turn the camera.
  // one finger (or mouse) turns the view, two fingers turn it by their midpoint
  const pointers = new Map();          // pointerId -> { x, y }
  let lookId = null, lx = 0, ly = 0;
  let pinchPrev = null;                // midpoint of the two fingers last frame

  const midpoint = () => {
    let x = 0, y = 0;
    for (const p of pointers.values()) { x += p.x; y += p.y; }
    return { x: x / pointers.size, y: y / pointers.size };
  };
  const turn = (dx, dy, k = 1) => {
    const air = (jumpedUp && !grounded && !gliding) ? AIR_TURN_BOOST : 1;   // faster camera only during a real jump, never on the ground or when falling
    yaw -= dx * 0.006 * k * air;
    pitch = Math.max(gliding ? -1.3 : -1.0, Math.min(1.2, pitch + dy * 0.005 * k));
  };

  canvas.addEventListener("pointerdown", e => {
    if (returning) { returning = false, freeLook = false; }   // <-- add this line
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 1) {
      lookId = e.pointerId;
      lx = e.clientX; ly = e.clientY;
      window.multiTouch = false;
    } else {
      window.multiTouch = true;
      window.cameraLocked = false;
      lookId = null;
      pinchPrev = midpoint();
    }
  });

  canvas.addEventListener("pointermove", e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY;

    if (pointers.size >= 2) {
      const m = midpoint();
      if (pinchPrev) turn(m.x - pinchPrev.x, m.y - pinchPrev.y);
      pinchPrev = m;
      return;
    }

    if (e.pointerId !== lookId) return;
    if (window.cameraLocked) { lx = e.clientX; ly = e.clientY; return; }
    turn(e.clientX - lx, e.clientY - ly, 1);   // 1 = normal, lower = slower, higher = faster
    lx = e.clientX; ly = e.clientY;
  });

  const pointerEnd = e => {
    pointers.delete(e.pointerId);
    pinchPrev = null;
    if (pointers.size === 0) {
      lookId = null;
      window.multiTouch = false;
    } else if (pointers.size === 1) {
      // one finger left: carry on turning with it
      const [id, p] = pointers.entries().next().value;
      lookId = id;
      lx = p.x; ly = p.y;
      window.multiTouch = false;
    }
  };
  canvas.addEventListener("pointerup", pointerEnd);
  canvas.addEventListener("pointercancel", pointerEnd);
  // action buttons
  function bindButton(id, fn) {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("pointerdown", e => { e.preventDefault(); e.stopPropagation(); fn(); });
  }
  bindButton("btnJump", pressJump);
  bindButton("btnSprint", pressSprint);
  bindButton("btnCrouch", () => setStance(stance === "crouch" ? "stand" : "crouch"));
  bindButton("btnLay", () => setStance(stance === "lay" ? "stand" : "lay"));
  bindButton("btnSlide", () => Player.requestSlide());
  // btnPick is the interact orb now: its buttons are made in hud.js (InteractOrb) and arrive as "interact-action"
  bindButton("btnPortal", () => portalFrame.classList.add("show"));


bindButton("btnReload", startReload);
bindButton("btnGun", toggleGun);
const shootBtn = document.getElementById("btnShoot");
if (shootBtn) {
  const knob = document.getElementById("shootKnob");
  let shootId = null, sx = 0, sy = 0, ox = 0, oy = 0;
  let shootLim = 40;   // how far the knob can leave the circle, measured once per touch (measuring on every move forced a re-layout each time)
  const nudgeShoot = (dx, dy) => {
    const lim = shootLim;
    const len = Math.hypot(dx, dy) || 1, m = Math.min(len, lim);
    knob.style.transform = "translate(" + (dx / len * m) + "px," + (dy / len * m) + "px)";
  };
  shootBtn.addEventListener("pointerdown", e => {
    if (document.body.classList.contains("hud-editing")) return;
    e.preventDefault(); e.stopPropagation();
    shootId = e.pointerId; sx = ox = e.clientX; sy = oy = e.clientY;
    shootLim = shootBtn.getBoundingClientRect().width * 0.5;
    shootBtn.setPointerCapture(e.pointerId);
    if (grenadeSel) grenadeAim = true;   // hold = aim the grenade
    else firing = true;
  });
  shootBtn.addEventListener("pointermove", e => {
    if (e.pointerId !== shootId) return;
    turn(e.clientX - sx, e.clientY - sy);
    nudgeShoot(e.clientX - ox, e.clientY - oy);
    sx = e.clientX; sy = e.clientY;
  });
  const stopFire = e => {
    if (e.pointerId !== shootId) return;
    shootId = null; firing = false;
    knob.style.transform = "";
    if (grenadeAim) {
      if (e.type === "pointerup") releaseGrenade();
      else { grenadeAim = false; Grenade.hideArc(); }
    }
  };
  shootBtn.addEventListener("pointerup", stopFire);
  shootBtn.addEventListener("pointercancel", stopFire);
}

  // EYE: press and drag on the button to look around (free look)
  const eyeBtn = document.getElementById("btnEye");
  if (eyeBtn) {
    let eyeId = null, ex = 0, ey = 0, ox = 0, oy = 0;
    const nudge = (dx, dy) => {                       // icon follows the finger, clamped like the joystick knob
      const lim = eyeBtn.getBoundingClientRect().width * 0.1;
      const len = Math.hypot(dx, dy) || 1, m = Math.min(len, lim);
      eyeBtn.style.setProperty("--ix", (dx / len * m) + "px");
      eyeBtn.style.setProperty("--iy", (dy / len * m) + "px");
    };
    eyeBtn.addEventListener("pointerdown", e => {
      if (document.body.classList.contains("hud-editing")) return;
      e.preventDefault(); e.stopPropagation();
      eyeId = e.pointerId; ex = ox = e.clientX; ey = oy = e.clientY;   // ox/oy = where the press started
      eyeBtn.setPointerCapture(e.pointerId);
      eyeBtn.classList.add("on");
      if (!freeLook) lockYaw = yaw;
      freeLook = true;
      returning = false;
    });
    eyeBtn.addEventListener("pointermove", e => {
      if (e.pointerId !== eyeId) return;
      turn(e.clientX - ex, e.clientY - ey, 3.5);           // camera uses the movement since last frame
      nudge(e.clientX - ox, e.clientY - oy);           // icon uses the distance from the press point
      ex = e.clientX; ey = e.clientY;
    });
    const eyeEnd = e => {
      if (e.pointerId !== eyeId) return;
      eyeId = null;
      returning = true;
      eyeBtn.classList.remove("on");
      eyeBtn.style.setProperty("--ix", "0px");
      eyeBtn.style.setProperty("--iy", "0px");
    };
    eyeBtn.addEventListener("pointerup", eyeEnd);
    eyeBtn.addEventListener("pointercancel", eyeEnd);
  }
  // keyboard (for testing on a computer): WASD, Space, Shift (hold), C crouch, Z lay
  window.addEventListener("keydown", e => {
    keys[e.code] = true;
    if (e.repeat) return;
    if (e.code === "Space") pressJump();
    if (e.code === "KeyC") setStance(stance === "crouch" ? "stand" : "crouch");
    if (e.code === "KeyZ") setStance(stance === "lay" ? "stand" : "lay");
    if (e.code === "KeyT") {                       // gun tuner: sliders for position / rotation / scale
      const me = Player.getLocal();
      if (me && me.gun) tuneNode(me.gun, me.unitsPerMeter);
      else window.HUD?.toast("GUN NOT LOADED YET");
    }
  });
  window.addEventListener("keyup", e => { keys[e.code] = false; });
}

function pressJump() {
  if (stance !== "stand") setStance("stand");     // jump button also gets her up
  else jumpReq = true;
}

function pressSprint() {
  if (!sprintOn && stance !== "stand") setStance("stand");
  if (stance === "stand") sprintOn = !sprintOn;
  syncButtons();
}

// touching the joystick cancels auto-run, like a stick in a shooter
function cancelAutoRun() {
  if (sprintOn) {
    sprintOn = false;
    syncButtons();
  }
}

function setStance(next) {
  if (!ready || next === stance) return;
  const h = C.STANCE_HEIGHT[next];
  if (h > C.STANCE_HEIGHT[stance] && !Physics.hasRoom(h)) {      // standing up needs space above
    if (window.HUD) HUD.toast("NO ROOM TO STAND");
    return;
  }
  Physics.setHeight(h);
  stance = next;
  if (stance !== "stand") sprintOn = false;
  syncButtons();
}

// lights up the buttons that are ON
function syncButtons() {
  const set = (id, on) => { const el = document.getElementById(id); if (el) el.classList.toggle("on", on); };
  set("btnSprint", sprintOn);
  set("btnCrouch", stance === "crouch");
  set("btnLay", stance === "lay");
}


// ---------------------------------------------------------------
//  WORLD (map + character + physics)
// ---------------------------------------------------------------
function respawn() {
  Physics.teleport(spawn.x, spawn.y, spawn.z);
  Player.group.position.copyFrom(spawn);
  vy = 0;
}

// recalculates the world position of a node and everything under it (parents first)
function updateTree(node) {
  node.computeWorldMatrix(true);
  const kids = node.getChildren();
  for (let i = 0; i < kids.length; i++) updateTree(kids[i]);
}

// "models/buildings/lobby/map.glb" -> loads folder + file name
function loadModel(url) {
  const i = url.lastIndexOf("/");
  return SceneLoader.ImportMeshAsync("", url.slice(0, i + 1), url.slice(i + 1), scene);
}


// works out what a building part is from its name, since the exporter doesn't keep custom data
const MOVABLE = ["coffeeTable", "armchair", "floorLamp", "plant", "nightstand", "kitchen_table", "kitchen_stool"];

function partInfo(name) {
  const p = name.split("_").slice(1).join("_");   // "front_door", "living_window_L", ...
  if (p.includes("door"))            return { kind: "door", openAngle: 90 };
  if (p.includes("window"))          return { kind: "window", openAngle: 80 };
  if (p.endsWith("switch"))          return { kind: "switch" };
  if (p.endsWith("lampGlow"))        return { kind: "lampGlow" };
  if (p.endsWith("ceilingLight"))    return { kind: "lampFixture" };
  if (p.endsWith("lightPoint"))      return { kind: "lightPoint" };
  if (p.includes("tvUnit"))          return { kind: "tv" };
  if (p.includes("mirror"))          return { kind: "mirror" };
  if (p === "porch_lamp")            return { kind: "lamp" };
  const movable = MOVABLE.some(m => p.includes(m));
  return { kind: "furniture", movable: movable ? 1 : 0 };
}
// ENDLESS GROUND: one flat circle that follows the player, plus a huge invisible collider
const GROUND_TILE = 1, GROUND_SIZE = 1000, GROUND_Y = 0;   // GROUND_TILE = size of one grid square
let endlessGround = null;

function createEndlessGround() {
  const tex = new DynamicTexture("groundTex", 256, scene, true);
  const g = tex.getContext();
  g.fillStyle = "#3a3d45"; g.fillRect(0, 0, 256, 256);          // dark tile
  g.strokeStyle = "#2c2f36"; g.lineWidth = 8; g.strokeRect(0, 0, 256, 256);   // grid lines
  tex.update();
  tex.wrapU = tex.wrapV = 1;                                     // repeat
  tex.uScale = tex.vScale = GROUND_SIZE / GROUND_TILE;
  tex.anisotropicFilteringLevel = gfxIndex === 0 ? 2 : 8;

  endlessGround = MeshBuilder.CreateDisc("endless_ground", { radius: GROUND_SIZE / 2, tessellation: 64, sideOrientation: Mesh.DOUBLESIDE }, scene);
  endlessGround.rotation.x = Math.PI / 2;     // lay the circle flat
  const mat = new StandardMaterial("endless_ground_mat", scene);
  mat.diffuseTexture = tex;
  mat.specularColor = Color3.Black();
  endlessGround.material = mat;
  endlessGround.position.y = GROUND_Y;
  endlessGround.isPickable = false;

  updateGroundCollider(true);
}

// collision: a small flat patch (400 x 400 m, split into 40 m squares) that is moved to the player
// every 100 m. Small triangles are much safer for physics than one giant quad.
let groundColMesh = null, groundColHandle = null, groundColX = 0, groundColZ = 0;
function updateGroundCollider(force) {
  const p = Player.group.position;
  if (!force && Math.abs(p.x - groundColX) < 300 && Math.abs(p.z - groundColZ) < 300) return;   // PERF: bigger patch, so it is rebuilt 3x less often
  groundColX = p.x; groundColZ = p.z;
  const mesh = MeshBuilder.CreateGround("endless_ground_col", { width: 1200, height: 1200, subdivisions: 30 }, scene);
  mesh.position.set(p.x, GROUND_Y, p.z);
  mesh.isVisible = false;
  mesh.isPickable = false;
  mesh.computeWorldMatrix(true);
  const handle = Physics.addStaticMap([mesh]);            // add the new patch first, so there is never a gap
  if (groundColHandle) { try { Physics.removeStaticMap(groundColHandle); } catch (e) {} }
  if (groundColMesh) groundColMesh.dispose();
  groundColMesh = mesh; groundColHandle = handle;
}

// call every frame: snaps to the tile size so the grid never slides
function updateEndlessGround() {
  if (!endlessGround) return;
  const p = Player.group.position;
  endlessGround.position.x = Math.round(p.x / GROUND_TILE) * GROUND_TILE;
  endlessGround.position.z = Math.round(p.z / GROUND_TILE) * GROUND_TILE;
  updateGroundCollider(false);
}

async function loadWorld() {
  window.setLoadProgress?.(0.04);                     // loading bar (index.html)
  // prewarmKillMarker();   // old skull picture, turned off
  // no ground_tile.glb any more: the ground is made in code (createEndlessGround)
  await Promise.all([
    Physics.initPhysics(),
    Player.loadCharacter(scene),
    Announcer.loadAnnouncer(),     // downloads the battle sfx from R2 (never fails the load)
    loadGameSfx()                  // kill, coin, portal and tunnel sounds
  ]);
  window.setLoadProgress?.(0.55);
  window.setLoadProgress?.(0.62);
  const cityRoot = new TransformNode("city_root", scene);
  const mapRes = { meshes: [], animationGroups: [] };

  mapRes.animationGroups.forEach(g => g.stop());      // the map should not play any animation
  updateTree(cityRoot);
  // pickups are not part of the walkable map: they would leave an invisible wall behind after pickup
  const pickupNames = new Set(INTERACTABLES.map(d => d.node));
  const skip = new Set();
  for (const m of mapRes.meshes) {
    if (pickupNames.has(m.name)) {
      skip.add(m);
      m.getChildMeshes(false).forEach(c => skip.add(c));
    }
  }
  Physics.addStaticMap(mapRes.meshes.filter(m => !skip.has(m)));
  createEndlessGround();
  await initBuild(scene, {
    getPos: () => Player.group.position,
    getFacing: () => facing,
    send: msg => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg)); }
  });
  window.setLoadProgress?.(0.7);
  buildReady = true;                                   // build.js can take messages now
  buildQueue.splice(0).forEach(handleBuildMsg);        // play back what arrived early
   zones.start(scene, {
    applyLighting,
    addStaticMap: meshes => Physics.addStaticMap(meshes),
    removeStaticMap: col => Physics.removeStaticMap(col),
    cityRoot,
    getPos: () => spectateFocus() || Player.group.position,   // spectating: build the ground around the player we watch
    teleport: (x, z) => { spawn.set(x, spawn.y, z); respawn(); zoneArrived = true; },
    onArrive: () => onZoneArrive(),
    setBirds: on => { if (birds) birds.setEnabled(on); }
});
  window.setLoadProgress?.(0.8);
  // await placeHouses(scene);
    

  for (const def of INTERACTABLES) {
    const node = scene.getNodeByName(def.node);
    if (node) {
      worldNodes[def.id] = node;
      console.log("interactable found:", def.node);
    } else {
      console.warn("interactable NOT found:", def.node);
    }
  }

  // pictures for the packs in the ITEMS tab (the grenade is drawn from the same model as the one on the ground)
  window.HUD?.setStackImage?.("heal", HEALTH_IMG);
  renderPickupIcon("grenade").then(url => { if (url) window.HUD?.setStackImage?.("grenade", url); }).catch(() => {});

  // restore pickups from the last session: hide the objects and refill the inventory
  const saved = loadSavedInventory();
  for (const id of saved) {
    if (worldNodes[id]) worldNodes[id].setEnabled(false);
    inventory.push(id);
    if (ITEM_DATA[id]) HUD.addItem({ ...ITEM_DATA[id], amount: 1 });
  }
  // size of the map
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const m of mapRes.meshes) {
    if (!m.getTotalVertices || m.getTotalVertices() === 0) continue;
    const b = m.getBoundingInfo().boundingBox;
    min.minimizeInPlace(b.minimumWorld);
    max.maximizeInPlace(b.maximumWorld);
    m.freezeWorldMatrix();                            // the map never moves: saves work every frame
  }
  if (!isFinite(min.x)) {             // no map meshes: use the endless ground as the map box
    min.set(-GROUND_SIZE / 2, GROUND_Y, -GROUND_SIZE / 2);
    max.set(GROUND_SIZE / 2, GROUND_Y + 50, GROUND_SIZE / 2);
  }
  mapBox.min.copyFrom(min);
  mapBox.max.copyFrom(max);
  console.log("min", min, "max", max);

  // start on open ground, in front of the middle of the map
    // offset forward by a fraction of the map's depth, so it works for small and big maps
  const sx = (Math.random() - 0.5) * 16, sz = (Math.random() - 0.5) * 16;
  const gy = Physics.groundBelow(sx, mapBox.min.y + 2, sz);
  spawn.set(sx, gy === null ? 0 : gy + 0.1, sz);
  Physics.createPlayer(spawn.x, spawn.y, spawn.z);
  respawn();
  startDrop();
  
  // wait until Babylon has compiled the shaders, then announce ready
  const warm = buildPortal(0, -50, 0, 0, "default");   // hidden under the ground
  warm.vmat.forceCompilationAsync(warm.meshes[0]).then(() => {
    scene.onBeforeRenderObservable.remove(warm.obs);   // keep it (hidden) so the compiled shader stays
    warm.ps?.dispose(false);
    warm.root.setEnabled(false);
  }).catch(e => console.warn("portal warm-up failed", e));
  window.setLoadProgress?.(0.9);
  // never hang here: if something in the scene never becomes ready (a shader that fails to compile, a texture that never answers),
  // carry on after 8 s and print what it was, instead of freezing the loading bar
  await Promise.race([scene.whenReadyAsync(), new Promise(r => setTimeout(r, 8000))]);
  if (!scene.isReady()) {
    const bad = scene.meshes.filter(m => m.isEnabled() && m.subMeshes && m.subMeshes.length && !m.isReady(true)).map(m => m.name);
    console.warn("load: scene still not ready after 8 s. Meshes not ready:", bad.slice(0, 20), "| files still loading:", scene.getWaitingItemsCount(), "| all shaders compiled:", scene.getEngine().areAllEffectsReady());
  }
  window.setLoadProgress?.(0.97);

   const hudEl = document.querySelector("[data-hud]");
  if (hudEl) {
    new MutationObserver(() => {
      if (hudEl.dataset.hud === "battle") leaveBuild();
    }).observe(hudEl, { attributes: true, attributeFilter: ["data-hud"] });
  }
  // let the loading bar fill to 100% and disappear, THEN start the intro, so nobody sees the world while it loads
  if (window.ffLoadFinish) await Promise.race([window.ffLoadFinish(), new Promise(r => setTimeout(r, 6000))]);   // the bar must never block the game
  startIntro(scene, () => Player.getLocal(), () => facing - C.FACING_OFFSET);   // eyes-opening entrance
  ready = true;
  window.gameReady = true;
  window.dispatchEvent(new Event("game-ready"));
}


// ---------------------------------------------------------------
//  DISTANCE CULLING for other players (skinned + animated models are the most expensive thing on screen)
//  The server already stops sending players beyond its VIEW_RANGE (120 m in server.js) and sends only the
//  closest MAX_SEEN (40) players, so there are never more than 40 bodies here. Keep
//  CULL_HIDE below that, or this never kicks in. Far players are not dropped, just updated less often.
// ---------------------------------------------------------------
const CULL_FADE_START = 80;     // m: players start to fade out here...
const CULL_HIDE = 100;          // m: ...and are fully gone (hidden, updated only now and then) here
const CULL_FAR = 45;            // m: beyond this, animation updates run at a lower rate
const CULL_FAR_STEP = 1 / 15;   // s between updates for far players
const CULL_HIDDEN_STEP = 0.25;  // s between updates for hidden players (keeps their position current)
// fades every mesh of a player. Alpha blending is only on while a < 1, so just the 80-100 m band pays for it
function setFade(o, a) {
  a = Math.round(a * 20) / 20;                       // steps of 5%, so nothing is touched every frame
  if (o.fadeLoaded !== o.loaded) { o.fadeLoaded = o.loaded; o.fadeMeshes = null; o.fadeA = undefined; }   // model finished loading
  if (o.fadeA === undefined && a === 1) { o.fadeA = 1; return; }
  if (o.fadeA === a) return;
  o.fadeA = a;
  if (!o.fadeMeshes) o.fadeMeshes = o.group.getChildMeshes(false);
  for (const m of o.fadeMeshes) m.visibility = a;
}
function tickOthers(dt) {
  const me = Player.group && (spectateFocus() || Player.group.position);   // spectating: distances are from the player we watch
  for (const id in others) {
    const o = others[id];
    if (!me || !o.group) { o.tick(dt); continue; }   // body not ready yet
    const p = o.group.position;
    const dx = p.x - me.x, dy = p.y - me.y, dz = p.z - me.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const d = Math.sqrt(d2);
    o.lowDetail = gfxIndex === 0 && d > 60;   // LOW graphics: far players stop animating
    const fade = d <= CULL_FADE_START ? 1 : d >= CULL_HIDE ? 0 : 1 - (d - CULL_FADE_START) / (CULL_HIDE - CULL_FADE_START);
    if (!o.dead) setFade(o, fade);
    const nowCulled = fade <= 0;                     // fully faded: hide it (it is invisible, so no pop)
    if (nowCulled !== !!o.culled) {
      o.culled = nowCulled;
      if (!o.dead) o.group.setEnabled(!nowCulled);   // name and bounty tags follow group.isEnabled()
    }
    if (o.dead || (!nowCulled && d2 <= CULL_FAR * CULL_FAR)) { o.tick(dt); o.lodAcc = 0; continue; }   // close: every frame
    o.lodAcc = (o.lodAcc || 0) + dt;
    const step = nowCulled ? CULL_HIDDEN_STEP : CULL_FAR_STEP;
    if (o.lodAcc >= step) { o.tick(o.lodAcc); o.lodAcc = 0; }
  }
}

// ---------------------------------------------------------------
//  EACH FRAME
function update(dt) {
  dt = Math.min(dt, 0.05);
  updateLoot(dt);
  tickOthers(dt);
  syncDcTags();
  syncNameTags();
  syncNetTags();
  tickRemotePortals();
  tickPortalSound();
  tickRemoteSfx();
  if (!gliding && pitch < -0.5) pitch += (-0.5 - pitch) * Math.min(1, dt * 4);
  // free look release: ease the camera back to the angle she was running toward
  if (returning) {
    let diff = lockYaw - yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    if (Math.abs(diff) < 0.01) {
      yaw = lockYaw;
      returning = false;
      freeLook = false;                  // controls go back to normal here
    } else {
      yaw += diff * Math.min(1, dt * 8);
    }
  }
  // input: joystick + keyboard
  const ix = joyX + ((keys.KeyD || keys.ArrowRight) ? 1 : 0) - ((keys.KeyA || keys.ArrowLeft) ? 1 : 0);
  const iz = joyY + ((keys.KeyS || keys.ArrowDown) ? 1 : 0) - ((keys.KeyW || keys.ArrowUp) ? 1 : 0);
  // Free Fire style: in the air the joystick still moves her (forward = where the camera looks),
  // but her body does NOT turn while you rotate the camera. She turns only after landing.
  const airLocked = !grounded && !gliding;
  const my = freeLook ? lockYaw : yaw;
  let mx = ix * Math.cos(my) + iz * Math.sin(my);
  let mz = -ix * Math.sin(my) + iz * Math.cos(my);
  let len = Math.hypot(mx, mz);
  let wantsMove = len > 0.15;
  if (dead || tunnelActive()) wantsMove = false;
  // auto-run: sprint is on and the joystick is untouched, so run where the camera looks
  if (sprintOn && stance === "stand" && !wantsMove) {
    mx = -Math.sin(my);
    mz = -Math.cos(my);
    len = 1;
    wantsMove = true;
  }

  // moving while laying down gets her up; sprint button switches off when you stop
  if (wantsMove && stance === "lay") setStance("stand");
  // if (!wantsMove && sprintOn) { sprintOn = false; syncButtons(); }

  const sprinting = stance === "stand" && (sprintOn || keys.ShiftLeft);
const reloadingNow = Player.isReloading() && stance === "stand";
const shootingNow = Player.isShooting() && stance === "stand";
const baseTop = stance === "lay" ? 0
    : stance === "crouch" ? C.CROUCH_SPEED
    : reloadingNow ? RELOAD_MOVE_SPEED
    : shootingNow ? SHOOT_MOVE_SPEED
    : sprinting ? C.SPRINT_SPEED : C.WALK_SPEED;
  const topSpeed = baseTop * statSpeed;
  const moving = wantsMove && topSpeed > 0;
  showEye(moving || freeLook);                        // stays visible while you hold it, even if you stop
  let hx = 0, hz = 0, speed = 0;
  if (moving) {
    const amount = Math.min(len, 1);
    speed = topSpeed * amount;
    let moveSpeed = speed;
    if (airLocked) moveSpeed = Math.max(topSpeed, AIR_MIN_SPEED) * AIR_MOVE_MULT * amount;   // clear movement in the air
    hx = (mx / len) * moveSpeed * dt;
    hz = (mz / len) * moveSpeed * dt;

    // turn toward the walking direction (only on the ground: no turning in the air)
    // while shooting / aiming a grenade she keeps facing the aim (the block further down), so the strafe clip can tell left from right
    const aiming = (firing || grenadeAim || grenadeThrow) && stance !== "lay" && !Player.isSliding();
    if (!airLocked && !aiming) {
    const target = Math.atan2(mx, mz) + C.FACING_OFFSET;
    let diff = target - facing;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    facing += diff * Math.min(1, dt * 12);
    Player.group.rotation.y = facing;
    }
  }

  if ((firing || grenadeAim || grenadeThrow) && stance !== "lay" && !Player.isSliding()) {   // face the aim
  const aim = Math.atan2(-Math.sin(yaw), -Math.cos(yaw)) + C.FACING_OFFSET;
  let d = aim - facing;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  facing += d * Math.min(1, dt * 20);
  Player.group.rotation.y = facing;
}
  if (portalTurnT > 0) {                      // turn toward the portal she just opened
    portalTurnT -= dt;
    if (!moving && stance !== "lay" && !Player.isSliding()) {
      let d = portalTurnAng - facing;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      facing += d * Math.min(1, dt * 10);
      Player.group.rotation.y = facing;
    }
  }
    // slide push: adds forward speed while the slide clip is playing
  const slidePush = Player.slideVelocity();
  if (slidePush) {
    hx = slidePush.x * dt;
    hz = slidePush.z * dt;
  }

  // gravity + jumping, then let Rapier move the capsule (walls, stairs, slopes)
  if (jumpReq && grounded && stance === "stand") { vy = C.JUMP_SPEED * Math.sqrt(C.K); jumpedUp = true; }
  jumpReq = false;
  vy = Math.max(vy - C.GRAVITY * dt, -40);
if (gliding) {
  const h = Player.group.position.y - dropBaseY;
  const s = Math.min(1, Math.max(0, h / BRAKE_H));
  const limit = GLIDE_SPEED + (FALL_MAX - GLIDE_SPEED) * s * s * (3 - 2 * s);
  if (vy < -limit) vy += (-limit - vy) * Math.min(1, dt * 3);   // brakes smoothly
}
  const vyNow = vy;

  const res = Physics.move(hx, vy * dt, hz);
  grounded = res.grounded;
  if (grounded && vy <= 0) jumpedUp = false;
if (glideGrace > 0) glideGrace -= dt;
if (grounded && glideGrace <= 0) gliding = false;
  updateDropFog();
  updateEndlessGround();
  updateDropFx();
  if (grounded && vy < 0) vy = 0;                                   // standing on something
  else if (vy > 0 && res.dy < vy * dt * 0.5) vy = 0;                // bumped her head

  Player.group.position.copyFrom(Physics.getFeet());
  Physics.step(dt);
  const near = spectateFocus() || Player.group.position;
  updateBuildColliders(dt, near.x, near.z);
  if (Player.group.position.y < mapBox.min.y - 50) respawn();       // fell off the map

  Player.update(dt, { grounded, vy: vyNow, speed, moving, stance, sprint: sprinting, facing, dropping: gliding,
    moveAngle: moving ? Math.atan2(mx, mz) + C.FACING_OFFSET : facing });   // joystick direction, same convention as facing (for strafing)
netState = {
  facing, stance, moving, sprint: !!sprinting, grounded, speed,
  moveAngle: moving ? Math.round((Math.atan2(mx, mz) + C.FACING_OFFSET) * 1000) / 1000 : facing,   // so other players see your strafe clip too
  vy: vyNow,
  sliding: Player.isSliding(),
  shooting: Player.isShooting(),
  throwing: Player.isThrowing(),
  grenade: grenadeThrow ? grenadeThrow.clip : "",
  reload: reloadT > 0 ? GUNS[gunSlot].reloadTime : 0,
  gunHand: gunInHand(),
  weapon: weaponPath(),                        // equipped weapon (short R2 path) so others see the gun too
  camYaw: Math.round(yaw * 1000) / 1000,       // where my camera looks, so a spectator sees the same view
  camPitch: Math.round(pitch * 1000) / 1000,
  head: myHead()        // for headshots
};
  const slidingNow = Player.isSliding();
if (slidingNow && !wasSliding) Sfx.playSlide();
if (!slidingNow && wasSliding) Sfx.stopSlide();
wasSliding = slidingNow;
Sfx.runLoop(moving && grounded && sprinting && !shopOpen && !firing && !shootingNow && !reloadingNow && !Player.isSliding());
}

const camHead = new Vector3(), camWant = new Vector3(), camDir = new Vector3();
const CAM_MARGIN = 0.4;    // how far the camera stays away from walls and objects
let camDistNow = C.CAM_DIST;
let camHeightNow = C.CAM_HEIGHT.stand;
let camZoomNow = 1;
let playerShown = true;

let camGroundTick = 0, camGroundY = null;   // cached ground height under the camera
let aimBlend = 0;
const AIM_SHIFT = 0.50;  // battle mode: she stands this many meters to the LEFT of the crosshair (bigger = further apart, negative = right side)
const AIM_RISE = 0.05;      // battle mode: crosshair sits this many meters higher than her head. 0 = same height as her head (bigger = she appears lower on screen)
let recoil = 0;
let wasSliding = false;

function updateCamera(dt) {
  if (spectating()) { updateSpectateCamera(camera, dt); return; }
  // shoulder view: slide the camera sideways in battle mode only (no zoom, no shake)
  const inBattle = document.body.dataset.hud === "battle";
  aimBlend += ((inBattle ? 1 : 0) - aimBlend) * Math.min(1, dt * 8);
fallFx += ((gliding ? Math.min(1, -vy / FALL_MAX) : 0) - fallFx) * Math.min(1, dt * 4);
camera.fov = (45 + 14 * fallFx) * Math.PI / 180;
  const sliding = Player.isSliding();
  const wantH = sliding ? C.CAM_HEIGHT.crouch : C.CAM_HEIGHT[stance];
  camHeightNow += (wantH - camHeightNow) * Math.min(1, dt * 6);
  camZoomNow += ((sliding ? 1.0 : 1) - camZoomNow) * Math.min(1, dt * 6);

  const t = Player.group.position;
  camHead.set(t.x, t.y + camHeightNow, t.z);
  camHead.x += Math.cos(yaw) * AIM_SHIFT * aimBlend;
  camHead.z -= Math.sin(yaw) * AIM_SHIFT * aimBlend;
  camHead.y += AIM_RISE * aimBlend;
  const pr = pitch;
  camWant.set(
    camHead.x + Math.sin(yaw) * Math.cos(pr) * C.CAM_DIST * camZoomNow,
    camHead.y + Math.sin(pr) * C.CAM_DIST * camZoomNow,
    camHead.z + Math.cos(yaw) * Math.cos(pr) * C.CAM_DIST * camZoomNow
  );

  // is something between the player and where the camera wants to be?
  camDir.copyFrom(camWant).subtractInPlace(camHead);
  const dist = camDir.length();
  camDir.normalize();
  const hit = Physics.raycast(camHead.x, camHead.y, camHead.z, camDir.x, camDir.y, camDir.z, dist + CAM_MARGIN);

  let target = dist;
  if (hit >= 0) target = Math.min(dist, Math.max(0.15, hit - CAM_MARGIN));   // stop in front of it

  // move in instantly when blocked, ease back out when it is clear
  if (target < camDistNow) camDistNow = target;
  else camDistNow += (target - camDistNow) * Math.min(1, dt * 6);

  camera.position.set(
    camHead.x + camDir.x * camDistNow,
    camHead.y + camDir.y * camDistNow,
    camHead.z + camDir.z * camDistNow
  );
camera.position.x += (Math.random() - 0.5) * 0.05 * (fallFx);
camera.position.y += (Math.random() - 0.5) * 0.05 * (fallFx);
  // camera very close to her: hide her so we never see inside her head
  const show = !dead && camDistNow > 0.7 * C.K;
  if (show !== playerShown) { Player.group.setEnabled(show); playerShown = show; }

  // keep the camera above the ground when looking up
  // PERF: the long downward ray runs every 4th frame; the clamp itself uses the last answer every frame
  const p = camera.position;
  if ((camGroundTick++ & 3) === 0) {
    const d = Physics.raycast(p.x, p.y + 1, p.z, 0, -1, 0, 5000);
    camGroundY = d >= 0 ? p.y + 1 - d : null;
  }
  if (camGroundY !== null && p.y < camGroundY + 0.4) p.y = camGroundY + 0.4;

  camera.setTarget(camHead);
}



  // shows the interact orb when she is near something (a map object or a dropped pack)
// buttons shown on a dropped HP pack or grenade. Only PICK UP does something yet; the rest log to the console
const GROUND_ACTIONS = ["pickup", "push", "open", "place", "pull", "sit", "inspect"];

function updateInteract() {
  if (groundPending && scene) { const list = groundPending; groundPending = null; list.forEach(addGroundItem); }
  nearby = null;
  const p = Player.group.position;
  let best = INTERACT_RANGE;
  for (const def of INTERACTABLES) {
    const node = worldNodes[def.id];
    if (!node || !node.isEnabled()) continue;
    const c = node.getBoundingInfo().boundingBox.centerWorld;
    const d = Math.hypot(c.x - p.x, c.z - p.z);
    if (d < best) {
      best = d;
      // every map object shows PICK UP only
      nearby = { key: "def:" + def.id, kind: "def", def, actions: ["pickup"] };
    }
  }
  for (const [uid, gn] of groundNodes) {
    const d = Math.hypot(gn.d.x - p.x, gn.d.z - p.z);
    if (d < best) { best = d; nearby = { key: "ground:" + uid, kind: "ground", uid, data: gn.d, actions: GROUND_ACTIONS }; }
  }
  // PERF: only touch the page when the answer changed, not 60 times a second
  const key = nearby ? nearby.key : "";
  if (key === pickShown) return;
  pickShown = key;
  window.InteractOrb?.set(key, nearby ? nearby.actions : []);
}
let pickBtn = null, pickShown = null;


let birds = null;   // handle from initBirds: zones.js turns it off in Planet Doom
const miniDots = [], miniPool = [];   // reused every frame by the minimap code in the render loop

function createWorld() {
  
  // canvas
  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  game.appendChild(canvas);

  engine = new Engine(canvas, false);  // PERF: antialiasing is expensive on phones, so it is off there
  applyResolution();

  scene = new Scene(engine);
  scene.skipPointerMovePicking = true;   // PERF: no hover picking every frame (remove this line if the build gizmos stop reacting)
  window.scene = scene;
  scene.useRightHandedSystem = true;     // same directions as three.js, so the movement math stays the same
  scene.detachControl();                 // we handle touch and mouse ourselves in setupInput()
  scene.clearColor = new Color4(0.04, 0.05, 0.08, 1);

  // camera (we place it ourselves every frame in updateCamera)
  camera = new FreeCamera("cam", new Vector3(0, 10, 10), scene);
  camera.fov = 45 * Math.PI / 180;
  camera.minZ = 0.1;
  camera.maxZ = 3000;
  scene.activeCamera = camera;
  initMiniMap();   // green wireframe minimap (battle HUD)


  // lights
  const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.7;   // slightly lower so the sun can add shape
  hemi.groundColor = new Color3(0.35, 0.35, 0.4);
  const sun = new DirectionalLight("sun", new Vector3(-0.4, -0.8, -0.4), scene);
  sun.intensity = 1.4;    // was 0.6
  initSky(scene);
  birds = initBirds(scene, camera);
  applyLighting();   // image lighting + tone mapping, only on MEDIUM / HIGH graphics
  // keep the picture right when the phone rotates or the window changes
  const resize = () => {
    engine.resize();
    applyResolution();
  };
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", function () { setTimeout(resize, 200); });
  resize();

  // fullscreen changes the canvas size without always firing a normal resize in time,
  // so re-apply the render size after the transition finishes
  document.addEventListener("fullscreenchange", () => setTimeout(resize, 300));

  setupInput(canvas);
  initRecorder(canvas, scene);   // record button (record.js)

  // load map + character + physics
  loadWorld().catch(err => {
    console.error("World failed to load:", err);
    const t = document.getElementById("loadText");
    if (t) t.textContent = "LOAD FAILED";
    window.ffLoadFail?.();

    // the RETRY / EXIT card (#netBox in index.html, its buttons are wired in main.js)
    const box = document.getElementById("netBox");
    if (box) {
      box.querySelector(".nt-kind").textContent = "LOADING";
      box.querySelector(".nt-title").textContent = err && err.character ? "Character not loaded" : "Game not loaded";
      box.querySelector(".nt-reason").textContent = (err && err.character ? "Couldn't load your character." : "Couldn't load the game.") + " Check your connection, then retry.";
      box.hidden = false;
    }
  });

  // PERF PROBE: open the game with ?perf=1 and a small box shows, idle vs shooting: fps, game code ms, scene.render ms
  const PROBE = /[?&]perf=1/.test(location.search);
  const pr = { idle: { n: 0, js: 0, rd: 0, dt: 0 }, fire: { n: 0, js: 0, rd: 0, dt: 0 } };
  let probeEl = null, probeAt = 0;
  let hiddenFrame = 0;
  engine.runRenderLoop(function () {
     if (shopOpen) return;
    const dt = engine.getDeltaTime() / 1000;
    const t0 = PROBE ? performance.now() : 0;
    if (ready) {
      refreshCamFwd();                          // one Ray for the whole frame's aiming / shooting code
      update(introActive() ? dt * 0.05 : dt);   // she barely falls during the entrance
      updateFire(dt);
      updateGrenade(dt);
      updateCamera(dt);
      tickIntro(dt, camera, Player.group.position, C.K);
            // intro landing: she must have been in the air during the intro, for a real moment, before touching ground
      if (!grounded) {
        if (introActive()) window._introAirT = (window._introAirT || 0) + dt;
      } else if (!window._introLanded && (window._introAirT || 0) > 0.3) {
        window._introLanded = true;
        window.dispatchEvent(new Event("intro-land"));
      }
      if (document.body.dataset.hud === "battle") {          // minimap: other players as dots
        refreshCamFwd();                        // the camera just moved
        const f = camFwd;
        let n = 0;
        miniDots.length = 0;
        for (const id in others) {
          const g = others[id].group;
          if (g && g.isEnabled()) {
            const d = miniPool[n] || (miniPool[n] = { x: 0, z: 0, color: "#ff3b3b" });
            d.x = g.position.x; d.z = g.position.z;
            miniDots.push(d);
            n++;
          }
        }                                       // reused array and dot objects: no garbage per frame
        const pp = Player.group.position;
        updateMiniMap(pp.x, pp.z, Math.atan2(f.x, -f.z), miniDots);
      }
      updateFaceView();
      updateOtherNet();
      window.setCompass?.(-yaw * 180 / Math.PI);   // compass
      updateInteract();
      checkFloorPortal();
      tickHitFx(dt, camera);
      tickHpBars(dt, camera);
      tickArrivalRing(dt);
      tickSnowUnstick(dt);
    }
    // the tunnel covers the screen: until she is placed on the planet draw the hidden world only every 3rd frame;
    // after that draw every frame so the planet finishes loading fast
    if (tunnelActive() && !zoneArrived && ++hiddenFrame % 3) return;
    if (!PROBE) { scene.render(); return; }
    const t1 = performance.now();
    scene.render();
    const t2 = performance.now();
    const b = pr[firing ? "fire" : "idle"];
    b.n++; b.js += t1 - t0; b.rd += t2 - t1; b.dt += dt;
    if (t2 - probeAt > 1000) {
      probeAt = t2;
      if (!probeEl) {
        probeEl = document.createElement("div");
        probeEl.style.cssText = "position:fixed;left:6px;top:6px;z-index:999999;pointer-events:none;background:rgba(0,0,0,.7);color:#7CFC00;font:11px monospace;padding:4px 6px;white-space:pre";
        document.body.appendChild(probeEl);
      }
      const f = k => { const x = pr[k]; return x.n ? k + ": " + Math.round(x.n / x.dt) + "fps  game " + (x.js / x.n).toFixed(1) + "ms  render " + (x.rd / x.n).toFixed(1) + "ms" : k + ": -"; };
      probeEl.textContent = f("idle") + "\n" + f("fire");
      pr.idle = { n: 0, js: 0, rd: 0, dt: 0 }; pr.fire = { n: 0, js: 0, rd: 0, dt: 0 };
    }
  });
}   // <-- closes createWorld()



// ---------------------------------------------------------------
//  PORTALS: a floating rectangular portal in front of her
// ---------------------------------------------------------------
const portalFrame = document.getElementById("portalFrame");
let floorPortal = null;

// size and placement (meters)
const PORTAL_PAD = 1.25;   // the drawn square is this much bigger than the ring: room for glow + sparks. Must match R0 = 0.8 in the shader
// ---- fine tune the portal here ----
const PORTAL_SIZE = 1.5;        // radius of the portal in metres (1.5 = 3 m wide). Bigger = bigger portal
const PORTAL_IW = PORTAL_SIZE;  // (used by the code below, leave these two)
const PORTAL_IH = PORTAL_SIZE;
const PORTAL_SHOT_TIME = 0.6;   // seconds the shot flies to the spot. The portal starts appearing when it lands (bigger = slower shot)
const PORTAL_OPEN_TIME = 1.2;   // seconds the portal takes to grow to full size
const SPARK_RATE = 15;          // flying sparks per second once the portal is open (0 = none)
const SPARK_BURST = 30;         // extra sparks per second at the very start, fading out while it opens (0 = none)
const SPARK_SIZE = 0.05;        // biggest spark size in metres
const SPARK_SPEED = 3;          // fastest spark in m/s
const SPARK_LIFE = 0.8;         // longest spark life in seconds
// -----------------------------------
const PORTAL_T = 0.3;      // frame thickness
const PORTAL_D = 0.35;     // frame depth
const PORTAL_FLOAT = 0.4;  // gap between the ground and the bottom of the opening
const PORTAL_DIST = 10;     // how far in front of her it appears

Effect.ShadersStore["portalVortexVertexShader"] = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vUV;
void main(void) {
  gl_Position = worldViewProjection * vec4(position, 1.0);
  vUV = uv;
}`;

Effect.ShadersStore["portalVortexFragmentShader"] = `
precision highp float;
varying vec2 vUV;
uniform float time;
uniform float uOpen;
uniform vec3 colorA;   // main fire colour (orange)
uniform vec3 colorB;   // deep glow colour
uniform vec3 colorC;   // hot core colour (yellow-white)
const float TAU = 6.2831853;
const float R0 = 0.8;  // ring radius inside the square (the square is 1.25x bigger than the ring)
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i), b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0; float amp = 0.5;
  for (int i = 0; i < 3; i++) { v += amp * noise(p); p *= 2.0; amp *= 0.5; }
  return v;
}
// sparks that ride around the ring and get thrown outward. One spark per slice of the ring
float sparks(float r, float ang, float n, float spd, float seed) {
  float a = ang / TAU * n - time * spd;           // the slices slowly turn around the ring
  float id = mod(floor(a), n);                    // wraps, so there is no seam
  float f = fract(a) - 0.5;                       // position inside the slice (0 = middle)
  float h1 = hash(vec2(id, seed));
  float h2 = hash(vec2(id + 17.0, seed + 5.0));
  float life = fract(time * (0.4 + h1 * 0.6) + h2);
  float rad = R0 + (h1 - 0.5) * 0.04 + life * 0.02;   // stays on the ring
  float dr = r - rad;
  float s = exp(-f * f / 0.06 - dr * dr / 0.00012);                  // short streak along the ring
  float fade = (1.0 - life) * smoothstep(0.0, 0.08, life);
  return s * fade * step(0.12, h1) * (0.6 + h2);
}
void main(void) {
  vec2 p = vUV * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float tw = time * 1.1;
  vec2 pr = vec2(cos(tw) * p.x + sin(tw) * p.y, -sin(tw) * p.x + cos(tw) * p.y);   // p turned by time: the fire spins around the ring
  float g = fbm(pr * 6.0 + vec2(0.0, time * 0.7));
  float rr = r - R0 - (g - 0.5) * 0.05;                  // the ring edge wobbles a little

  float core = exp(-rr * rr / 0.00010) * (0.25 + 1.5 * g);   // thin white-hot line, broken up so it looks like sparks
  float band = exp(-rr * rr / 0.0022) * (0.3 + 1.4 * g); // wider fire band, uneven around the ring
  float halo = exp(-abs(r - R0) * 8.0);                  // soft glow on both sides
  float inner = smoothstep(R0 - 0.35, R0, r) * (1.0 - smoothstep(R0 - 0.02, R0 + 0.02, r));   // faint warm haze just inside
  float sp = sparks(r, ang, 40.0, 1.2, 1.0) + sparks(r, ang, 64.0, 2.0, 2.0);

  vec3 col = colorC * core * 1.5 + colorA * band * 1.4 + colorB * halo * 0.45
           + colorB * inner * 0.3 + mix(colorA, colorC, 0.6) * sp * 3.2;
  float edge = 1.0 - smoothstep(0.86, 1.0, r);           // nothing is drawn at the border of the square
  col *= edge * clamp(uOpen * 4.0, 0.0, 1.0);
  col += colorC * (1.0 - uOpen) * exp(-r * r * 3.0) * 0.5 * edge;   // flash while opening
  float a = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  gl_FragColor = vec4(col, a);                            // premultiplied: the middle stays see-through
}`;


// portal colours per destination (the key is the zone id); anything else uses "default"
// a = main fire, b = deep glow, c = hot core. Default is the Doctor Strange orange
const PORTAL_PALETTE = {
  default: { a: [1.0, 0.50, 0.08], b: [0.9, 0.25, 0.02], c: [1.0, 0.90, 0.55] },
  doom:    { a: [1.0, 0.30, 0.05], b: [0.6, 0.05, 0.0],  c: [1.0, 0.75, 0.40] },
};
function portalPalette(dest) { return PORTAL_PALETTE[dest] || PORTAL_PALETTE.default; }

function portalBaseY(groundY) {
  return groundY + PORTAL_FLOAT + PORTAL_IH;   // bottom of the opening floats PORTAL_FLOAT above the ground
}

// minimal sparks that fly off the ring (one soft dot texture shared by every portal). Numbers are at the top (SPARK_*)
let sparkTex = null;
const sparkDir = new Vector3();
function makeSparks(emitter, pal) {
  if (!sparkTex) sparkTex = makeSoftTexture();
  const ps = new ParticleSystem("portalSparks", 120, scene);
  ps.particleTexture = sparkTex;
  ps.emitter = emitter;                 // the portal quad: the ring turns and grows with it
  ps.updateSpeed = 1 / 60;              // lifetimes are seconds, speeds are m/s, gravity is m/s2
  ps.blendMode = ParticleSystem.BLENDMODE_ONEONE;   // bright, additive
  ps.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;   // short streaks along their direction
  ps.color1 = new Color4(pal.c[0], pal.c[1], pal.c[2], 1);
  ps.color2 = new Color4(pal.a[0], pal.a[1], pal.a[2], 1);
  ps.colorDead = new Color4(pal.b[0], pal.b[1], pal.b[2], 0);
  ps.minSize = SPARK_SIZE * 0.5; ps.maxSize = SPARK_SIZE;
  ps.minScaleY = 2; ps.maxScaleY = 4;
  ps.minLifeTime = SPARK_LIFE * 0.5; ps.maxLifeTime = SPARK_LIFE;
  ps.minEmitPower = SPARK_SPEED * 0.3; ps.maxEmitPower = SPARK_SPEED;
  ps.gravity = new Vector3(0, -4, 0);
  ps.emitRate = SPARK_RATE;
  ps.startPositionFunction = (wm, pos, particle, isLocal) => {      // start on the ring
    const a = Math.random() * Math.PI * 2;
    particle._pa = a;
    const x = Math.cos(a) * PORTAL_IW, y = Math.sin(a) * PORTAL_IH, z = (Math.random() - 0.5) * 0.06;
    if (isLocal) pos.set(x, y, z);
    else Vector3.TransformCoordinatesFromFloatsToRef(x, y, z, wm, pos);
  };
  ps.startDirectionFunction = (wm, dir, particle, isLocal) => {     // outward + a little around the ring
    const a = particle._pa || 0, ox = Math.cos(a), oy = Math.sin(a);
    const out = 0.5 + Math.random() * 0.8, swirl = 0.4 + Math.random() * 0.9;
    sparkDir.set(ox * out - oy * swirl + (Math.random() - 0.5) * 0.4,
                 oy * out + ox * swirl + (Math.random() - 0.5) * 0.4 + 0.2,
                 (Math.random() - 0.5) * 0.8).normalize();
    if (isLocal) dir.copyFrom(sparkDir);
    else Vector3.TransformNormalToRef(sparkDir, wm, dir);
  };
  ps.start();
  return ps;
}

// builds a Doctor Strange style portal at (x, baseY, z), its front facing direction f:
// a round ring of orange sparks with a few sparks flying off. It starts tiny and grows until it is fully open
function buildPortal(x, baseY, z, f, dest, opts) {
  const root = new TransformNode("portal", scene);
  root.position.set(x, baseY, z);
  root.rotation.y = f;
  root.scaling.setAll(0.02);

  const meshes = [];
  const pal = portalPalette(dest);

  const vmat = new ShaderMaterial("fpVortexMat", scene, "portalVortex", {
    attributes: ["position", "uv"],
    uniforms: ["worldViewProjection", "time", "uOpen", "colorA", "colorB", "colorC"],
    needAlphaBlending: true
  });
  vmat.setColor3("colorA", new Color3(...pal.a));
  vmat.setColor3("colorB", new Color3(...pal.b));
  vmat.setColor3("colorC", new Color3(...pal.c));
  vmat.setFloat("uOpen", 0);
  vmat.backFaceCulling = false;
  vmat.alphaMode = Engine.ALPHA_PREMULTIPLIED_PORTERDUFF;   // the shader outputs premultiplied colour
  vmat.disableDepthWrite = true;
  const vortex = MeshBuilder.CreatePlane("fpVortex", { width: 2 * PORTAL_IW * PORTAL_PAD, height: 2 * PORTAL_IH * PORTAL_PAD }, scene);
  vortex.parent = root;
  vortex.material = vmat;
  vortex.isPickable = false;
  meshes.push(vortex);

  const ps = (SPARK_RATE > 0 || SPARK_BURST > 0) ? makeSparks(vortex, pal) : null;

  const born = performance.now();
  const seed = Math.random() * 50;                  // every portal sparkles a bit differently
  const openDur = (opts && opts.dur) || PORTAL_OPEN_TIME;
  const obs = scene.onBeforeRenderObservable.add(() => {
    const now = performance.now();
    vmat.setFloat("time", (now - born) / 1000 + seed);
    const t = Math.min(1, (now - born) / 1000 / openDur);
    const c1 = 1.2, c3 = c1 + 1;                                   // grows with a small overshoot, then settles
    const k = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    root.scaling.setAll(Math.max(0.02, k));
    vmat.setFloat("uOpen", t);
    if (ps) ps.emitRate = SPARK_RATE + SPARK_BURST * (1 - t);        // a few extra sparks while it opens
  });

  return { root, obs, meshes, vmat, ps, f, baseY, born, openDur };
}

function disposePortal(p) {
  scene.onBeforeRenderObservable.remove(p.obs);
  if (p.ps) p.ps.dispose(false);        // false: keep the shared spark texture
  p.meshes.forEach(m => m.dispose());
  p.vmat.dispose();
  p.root.dispose();
}

// a laser bolt shot from `start` to `target`; calls onHit when it lands
function fireLaser(start, target, colorArr, onHit, dur) {
  const len = Vector3.Distance(start, target);
  const pivot = new TransformNode("laserPivot", scene);
  pivot.position.copyFrom(start);
  pivot.lookAt(target);

  const parts = [];
  const mk = (diam, alpha, color) => {
    const m = MeshBuilder.CreateCylinder("laser", { height: 1, diameter: diam, tessellation: 8 }, scene);
    m.rotation.x = Math.PI / 2;
    m.parent = pivot;
    m.isPickable = false;
    const mat = new StandardMaterial("laserMat", scene);
    mat.disableLighting = true;
    mat.emissiveColor = color;
    mat.alpha = alpha;
    mat.backFaceCulling = false;
    m.material = mat;
    parts.push(m);
    return m;
  };
  const core = mk(0.07, 1, new Color3(1, 1, 1));
  const glow = mk(0.24, 0.4, new Color3(...colorArr));

  const TRAIL = Math.min(5, len);   // length of the bolt in metres
  const speed = len / Math.max(0.05, dur || 0.16);   // reaches the target after `dur` seconds
  let head = 0, hit = false;
  const obs = scene.onBeforeRenderObservable.add(() => {
    head += speed * scene.getEngine().getDeltaTime() / 1000;
    const h = Math.min(head, len);
    const tail = Math.max(0, head - TRAIL);
    const seg = Math.max(0.01, h - tail);
    for (const m of [core, glow]) { m.scaling.y = seg; m.position.z = tail + seg / 2; }
    if (head >= len && !hit) { hit = true; onHit(); }
    if (tail >= len) {
      scene.onBeforeRenderObservable.remove(obs);
      parts.forEach(m => { m.material.dispose(); m.dispose(); });
      pivot.dispose();
    }
  });
}

// the portal she opens from the menu: it drops PORTAL_DIST metres ahead, where the CAMERA looks,
// shot first, then it grows until it is open, and the character turns to face it
let portalTurnAng = 0, portalTurnT = 0, portalFiring = false;
function spawnFloorPortal(id) {
  if (!zones.ZONES[id]) {
    if (window.HUD) HUD.toast("LOCATION NOT READY");
    return;
  }
  if (portalFiring) return;
  disposeFloorPortal();

  const p = Player.group.position;
  const f = Math.atan2(-Math.sin(yaw), -Math.cos(yaw));   // the direction the camera looks (flat on the ground)
  const x = p.x + Math.sin(f) * PORTAL_DIST;
  const z = p.z + Math.cos(f) * PORTAL_DIST;
  const gy = Physics.groundBelow(x, p.y + 2, z);
  const groundY = gy === null ? p.y : gy;
  const baseY = portalBaseY(groundY);

  portalTurnAng = f + C.FACING_OFFSET;   // the character turns toward the spot (see update())
  portalTurnT = PORTAL_SHOT_TIME + 0.4;

  // shoot from her chest to the spot, the portal starts appearing when the shot lands
  const start = new Vector3(p.x + Math.sin(f) * 0.5, p.y + 1.3, p.z + Math.cos(f) * 0.5);
  const target = new Vector3(x, baseY, z);
  portalFiring = true;
  fireLaser(start, target, portalPalette(id).a, () => {
    portalFiring = false;
    floorPortal = { ...buildPortal(x, baseY, z, f, id), dest: id };
    if (socket.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify({ type: "portal_open", x, baseY, z, f, dest: id }));
  }, PORTAL_SHOT_TIME);
}

function disposeFloorPortal() {
  if (!floorPortal) return;
  disposePortal(floorPortal);
  floorPortal = null;
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "portal_close" }));
}

// ---------------------------------------------------------------
//  HOLOGRAM: stands on the ground HOLOGRAM_DIST metres ahead, where the CAMERA looks (same spot logic as the portal)
// ---------------------------------------------------------------
const HOLOGRAM_DIST = 5;   // metres in front of her (the portal uses PORTAL_DIST). Size: HOLO_SCALE in hologram3d.js
let hologram = null;
function spawnHologram() {
  disposeHologram();
  const p = Player.group.position;
  const f = Math.atan2(-Math.sin(yaw), -Math.cos(yaw));   // the direction the camera looks (flat on the ground)
  const x = p.x + Math.sin(f) * HOLOGRAM_DIST;
  const z = p.z + Math.cos(f) * HOLOGRAM_DIST;
  const gy = Physics.groundBelow(x, p.y + 2, z);
  const groundY = gy === null ? p.y : gy;
  hologram = buildHologram(scene, x, groundY, z, {
    target: p,                                              // the face keeps turning toward her, and it follows her (see FOLLOW in hologram3d.js)
    groundAt: (gx, gz, py) => { const g = Physics.groundBelow(gx, py + 2, gz); return g === null ? py : g; },   // its feet stay on the ground while it follows
    onDone: () => window.postMessage("holo-done", "*")      // same message hologram.html used to send
  });
}
function disposeHologram() {
  if (!hologram) return;
  hologram.dispose();
  hologram = null;
}
window.spawnHologram = spawnHologram;      // call from anywhere: window.spawnHologram()
window.disposeHologram = disposeHologram;
window.addEventListener("message", e => {
  const m = e.data;
  if (m === "hologram-show" || (m && m.type === "hologram-show")) spawnHologram();
  if (m === "hologram-hide" || (m && m.type === "hologram-hide")) disposeHologram();
});

// ---------------------------------------------------------------
//  ARRIVAL: she appears standing at her landing spot
// ---------------------------------------------------------------
// called right after she is placed in a new location: put her feet on the ground
function startArrival() {
  loopSfx("tunnel", 0);
  const p = Player.group.position;
  const gy = Physics.groundBelow(p.x, p.y + 2, p.z);
  spawn.set(p.x, (gy === null ? p.y : gy) + 0.1, p.z);
  respawn();
}

// bobs the portal, and sends her to the destination when she walks or jumps through the opening
function checkFloorPortal() {
  if (!floorPortal) return;
  const fp = floorPortal;

  // gentle float
  fp.root.position.y = fp.baseY + Math.sin(performance.now() / 600) * 0.08;
  if (performance.now() - fp.born < fp.openDur * 1000) return;   // still opening

  const p = Player.group.position;
  const rx = fp.root.position.x, rz = fp.root.position.z;
  const dx = p.x - rx, dz = p.z - rz;

  // portal axes: "forward" is the direction she faced, "right" runs across the opening
  const fwdX = Math.sin(fp.f), fwdZ = Math.cos(fp.f);
  const rightX = Math.cos(fp.f), rightZ = -Math.sin(fp.f);
  const along = dx * fwdX + dz * fwdZ;
  const across = dx * rightX + dz * rightZ;
  const height = (p.y + 1) - fp.root.position.y;   // her body centre

  // she must be at the plane, inside the rectangle
  if (Math.abs(along) > 0.6) return;
  const nx = across / PORTAL_IW, ny = height / PORTAL_IH;
  if (nx * nx + ny * ny > 1) return;   // she must be inside the round opening

  disposeFloorPortal();
  window.currentWorld = fp.dest;   // remembered for the hello after a reconnect (a fresh page load starts as "city")
  // tell the server which world we are in, and remove the players of the old world
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "world", name: fp.dest }));
  for (const id in others) { others[id].dispose(); delete others[id]; }
  for (const id in dcTags) removeDcTag(id);
  for (const id in nameTags) removeNameTag(id);
  for (const id in hpBars) removeHpBar(id);
  for (const id in netTags) removeNetTag(id);
  for (const id in remotePortals) removeRemotePortal(id);
  disposeHologram();   // it stays behind in the old world
  clearHitFx();
  lastMove = "";   // makes sure our position is sent again right away
  enterTunnel();   // covers the screen before zones.js starts loading
  setTimeout(() => zones.switchTo(fp.dest), 60);   // let the white tunnel screen paint first, then zones.js does the teleport and the new ground
}

// ---------------- WORMHOLE (tunnel.js) ----------------
let zoneArrived = false;
let zoneArrivedAt = 0;   // when she was placed on the new planet (0 = not yet)

// ---------------------------------------------------------------
//  ARRIVAL RING: 2 s before the tunnel ends, the same portal ring opens behind her landing spot,
//  so she steps OUT of it when the white clears. It closes again a few seconds later
// ---------------------------------------------------------------
// ---- SNOW SAFETY: if she ever ends up UNDER the snow ground (spawned before its tile was built, a lag spike...), lift her out ----
const snowOut = { w: 0, h: 0 };
function snowGroundY(x, z) { return biomeSample(x, z, snowOut).h; }   // 0 on plain Doom ground
const SNOW_UNSTICK_DEPTH = 0.6;   // metres below the snow surface before she is lifted (bigger = more forgiving)
let snowUnstickT = 0;
function tickSnowUnstick(dt) {
  if (window.currentWorld !== "doom" || dead || gliding || tunnelActive() || !Player.group) return;
  snowUnstickT += dt;
  if (snowUnstickT < 0.1) return;                    // 10 checks a second is plenty
  snowUnstickT = 0;
  const p = Player.group.position;
  const h = snowGroundY(p.x, p.z);
  if (h > 0.3 && p.y < h - SNOW_UNSTICK_DEPTH) {
    Physics.teleport(p.x, h + 0.2, p.z);
    p.y = h + 0.2;
    vy = 0;
  }
}

const ARRIVAL_RING_BEHIND = 1.6;   // metres behind her (kept inside the camera distance, so the ring is always in view)
const ARRIVAL_RING_LIFE = 6;       // seconds from when it opens (2 of them are still hidden under the tunnel) until it starts to close
const ARRIVAL_RING_CLOSE = 0.6;    // seconds it takes to shrink away
let arrivalRing = null;
function disposeArrivalRing() {
  if (!arrivalRing) return;
  if (!arrivalRing.closeSent && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "arrival_ring_close" }));   // (normally sent when the shrink starts, see tickArrivalRing)
  scene.onBeforeRenderObservable.remove(arrivalRing.obs);   // (no-op when it was already removed for the closing)
  disposePortal(arrivalRing);
  arrivalRing = null;
}
function spawnArrivalRing() {
  if (!scene || !zoneArrived) return;                // she is not placed in the new world yet
  disposeArrivalRing();
  const p = Player.group.position;
  const f = Math.atan2(-Math.sin(yaw), -Math.cos(yaw));            // same direction the camera looks
  const d = Math.min(ARRIVAL_RING_BEHIND, camDistNow * 0.6);
  const x = p.x - Math.sin(f) * d, z = p.z - Math.cos(f) * d;
  const gy = Physics.groundBelow(x, p.y + 2, z);
  const baseY = portalBaseY(gy === null ? p.y : gy);
  // window.currentWorld is the world she is arriving in: same colours as the ring she walked through
  arrivalRing = { ...buildPortal(x, baseY, z, f, window.currentWorld), life: 0, closing: false };
  // everybody already in this world sees the same ring open (they see it as a normal remote portal)
  if (socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ type: "arrival_ring", x, baseY, z, f, dest: window.currentWorld }));
}
function tickArrivalRing(dt) {
  const r = arrivalRing;
  if (!r) return;
  r.life += dt;
  r.root.position.y = r.baseY + Math.sin(performance.now() / 600) * 0.08;   // same gentle float as the other portals
  if (r.life < ARRIVAL_RING_LIFE) return;
  if (!r.closing) {
    r.closing = true;
    scene.onBeforeRenderObservable.remove(r.obs);   // stop its grow animation, we shrink it now
    r.closeSent = true;                             // the others start shrinking theirs at the same moment
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "arrival_ring_close" }));
  }
  const k = 1 - (r.life - ARRIVAL_RING_LIFE) / ARRIVAL_RING_CLOSE;
  if (k <= 0.02) { disposeArrivalRing(); return; }
  r.root.scaling.setAll(k);
}


function enterTunnel() {
  zoneArrived = false;
  zoneArrivedAt = 0;
  loopSfx("tunnel", 1);   // repeats until she lands (startArrival)
  disposeArrivalRing();
  joyX = joyY = 0;
  firing = false;
  sprintOn = false;
  jumpReq = false;
  syncButtons();
  startTunnel({
    // placed on the planet, and its shaders / textures are done. After 2 s we stop waiting for a perfect "ready"
    isReady: () => zoneArrived && (scene.isReady() || (zoneArrivedAt > 0 && performance.now() - zoneArrivedAt > 2000)),
    onNearEnd: spawnArrivalRing,                       // 2 s before the end: the ring opens where she will land
    onExit: () => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "arrived" }));   // the server counts me in this world only now
      lastMove = "";                  // send our position straight away
      if (zoneArrived) startArrival();   // stand her on the ground where she landed
    }
  });
}

// zones.js calls this as soon as she is placed. During the ride this waits for the end
function onZoneArrive() {
  zoneArrived = true;
  zoneArrivedAt = performance.now();
  if (!tunnelActive()) startArrival();
}
// messages from portal.html
window.addEventListener("message", e => {
  if (e.data === "portal-close") portalFrame.classList.remove("show");
  if (e.data && e.data.type === "portal-enter") {
    playSfx("portal_start");
    portalFrame.classList.remove("show");
    spawnFloorPortal(e.data.id);
  }
});
// the shop (iframe) bought something: update the token / DC counters on the HUD at once
window.addEventListener("message", e => {
  const m = e.data;
  if (!m || m.type !== "shop-balance") return;
  if (Number.isFinite(m.coins)) {
    window.HUD?.setPlayer({ money: m.coins });
    const el = document.getElementById("money");
    if (el) el.textContent = m.coins.toLocaleString("en-US");
  }
  if (Number.isFinite(m.dc)) {
    window.HUD?.setPlayer({ dc: m.dc });
    const el = document.getElementById("dcredits");
    if (el) el.textContent = m.dc.toLocaleString("en-US");
  }
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "balance_refresh" }));   // the server's copy was out of date too
});
// pause the 3D game while the shop is open
let shopOpen = false;
window.addEventListener("shop-open", () => {
  shopOpen = true;
  joyX = joyY = 0;   // stop walking
  firing = false;    // stop shooting
});
window.addEventListener("shop-close", () => { shopOpen = false; });
function startGame() {
  showScreen("game");
  console.log("game started");
  createWorld();
}

// DROP from the menu: put the object back at her feet and forget it was picked up
document.addEventListener("hud:drop", function (e) {
  const id = Object.keys(ITEM_DATA).find(k => ITEM_DATA[k].code === e.detail.code);
  const node = id && worldNodes[id];
  if (!node) return;
  const p = Player.group.position;

  node.unfreezeWorldMatrix();
  node.setEnabled(true);

  // 0.5 m in front of her, measured to the bag's visible centre
  const tx = p.x + Math.sin(facing) * 0.5;
  const tz = p.z + Math.cos(facing) * 0.5;

  // move so the centre is on the target spot
  node.position.set(0, 0, 0);
  node.computeWorldMatrix(true);
  node.refreshBoundingInfo();
  const c = node.getBoundingInfo().boundingBox.centerWorld;
  node.position.x = tx - c.x;
  node.position.z = tz - c.z;
  node.computeWorldMatrix(true);
  node.refreshBoundingInfo();

  // rest the lowest point of the bag on the floor
  const low = node.getBoundingInfo().boundingBox.minimumWorld.y;
  node.position.y += (mapBox.min.y + 0.05) - low;
  node.computeWorldMatrix(true);

  const i = inventory.indexOf(id);
  if (i !== -1) inventory.splice(i, 1);
  saveInventory();
});

window.addEventListener("player-login", () => sendHello());
window.startGame = startGame;
// light the saved graphics level in the settings screen
window.HUD?.setGraphics?.(GFX_LEVELS[gfxIndex].name);

window.callFace = (el, id) => {
  if (!el) { stopFaceView(); return false; }
  const o = others[id];                  // the call partner, not just the first player
  if (!o) return false;
  let box = el;
  if (el.ownerDocument !== document) {
    // the box lives inside the social iframe, which measures from its own corner: add the iframe's position
    const fr = document.getElementById("socialFrame")?.querySelector("iframe");
    box = {
      getBoundingClientRect() {
        const r = el.getBoundingClientRect();
        const f = fr ? fr.getBoundingClientRect() : { left: 0, top: 0 };
        return { left: r.left + f.left, right: r.right + f.left, top: r.top + f.top, bottom: r.bottom + f.top, width: r.width, height: r.height };
      }
    };
  }
  startFaceView(scene, o, box);
  return true;
};

// where a player stands on your screen, for the hit numbers and sparks
const BODY_BELOW_HEAD = 0.35;   // metres under the head bone = chest. Raise/lower to move the attach point
function bodyPos(id) {
  const ch = id === myId ? Player.getLocal() : others[id];
  const head = ch && ch.charNodes ? ch.charNodes["head"] : null;
  if (head) {
    const hp = head.getAbsolutePosition();
    return { x: hp.x, y: hp.y - BODY_BELOW_HEAD, z: hp.z };
  }
  const g = id === myId ? Player.group : (others[id] && others[id].group);
  return g ? { x: g.position.x, y: g.position.y + 1.1, z: g.position.z } : null;
}


setInterval(() => {
  for (const id in others) {
    const o = others[id], g = o.group, p = g.position, me = Player.group.position;
    const meshes = g.getChildMeshes(false);
    console.log("OTHER", id, {
      dist: Math.hypot(p.x - me.x, p.z - me.z).toFixed(1),
      heightDiff: (p.y - me.y).toFixed(1),
      loaded: o.loaded,
      meshes: meshes.length,
      showing: meshes.filter(m => m.isEnabled() && m.isVisible && m.visibility > 0).length
    });
  }
}, 2000);