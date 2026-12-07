// SET UP
import {
  Engine, Scene, FreeCamera, Vector3, Color3, Color4,
  HemisphericLight, DirectionalLight, SceneLoader,
  Effect, ShaderMaterial, StandardMaterial, MeshBuilder, TransformNode,
  ParticleSystem,Matrix, DynamicTexture, CubeTexture, Mesh, VertexData, SceneInstrumentation
} from "@babylonjs/core";
import { initSky } from "./sky.js";
import { startIntro, tickIntro, introActive } from "./intro.js";
import "@babylonjs/loaders/glTF";
import * as C from "./config.js";
import * as Physics from "./physics.js";
import * as Player from "./player.js";
import { Character } from "./player.js";
import { initBuild, leaveBuild, updateBuildColliders, netLoadAll, netSet, netDel, netPaintAll, netPaint } from "./build.js";
import * as Sfx from "./weapon.js";
// import { placeHouses } from "./zone.js";
// INTARACTABLES
import * as zones from "./zones.js";
import { INTERACTABLES, INTERACT_RANGE } from "./config.js";
import { startFaceView, stopFaceView, updateFaceView } from "./faceview.js";
import { initMiniMap, updateMiniMap } from "./minimap.js";
import { initVoice } from "./voice.js";
import { onCorridor, tickCorridors, clearCorridors, corridorCamera, selfCorridor } from "./corridor.js";
import { onClones, tickClones, swapClone, cloneDots, clearClones, makeCloneButton } from "./clone.js";
import { onDrain, tickDrain, clearDrain, prewarmDrain } from "./drain.js";
import { onHitFx, tickHitFx, clearHitFx, prewarmHitFx } from "./hitfx.js";
import { aimZone } from "./aimlock.js";
import { onLeaderboard } from "./leaderboard.js";
import { tuneNode } from "./guntune.js";
import { showHitMarker } from "./hitmarker.js";
import * as Announcer from "./announcer.js";   // kill-feed voice lines (loaded from R2 while the game loads)

// SERVER CONNECTIVITY
// ---- server address ----
// Online (Vercel etc.) the game connects to PROD_SERVER. Put your Railway https domain here, written with wss://
// (not a ":port" TCP-proxy address: browsers block plain ws:// from an https page)
const PROD_SERVER = "wss://reborn-production-b99f19ef.up.railway.app";
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname) || location.hostname.startsWith("192.168.");
const socket = new WebSocket(isLocal ? "ws://" + location.hostname + ":8080" : PROD_SERVER);
window.gameSocket = socket;                               // js/updates.js listens to this socket (update bell)
window.dispatchEvent(new Event("game-socket"));
// tells the server who we are. The login token proves it (the server checks it with Supabase)
let helloOk = false;   // becomes true when the server confirms who we are
async function sendHello(attempt = 0) {
  if (helloOk) return;
  const token = window.getAccessToken ? await window.getAccessToken() : null;
  if (!token) return console.log("hello: no login token yet");
  const go = () => { console.log("hello sent"); socket.send(JSON.stringify({ type: "hello", token })); };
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

socket.addEventListener("message", ev => {
  const m = JSON.parse(ev.data);
  const forward = ["incoming-call", "ringing", "call-accepted", "call-declined",
                   "call-timeout", "call-failed", "call-ended"];
  if (forward.includes(m.type)) {
    pendingIncoming = m.type === "incoming-call" ? m : null;
    window.dispatchEvent(new CustomEvent("call-state", { detail: m }));   // mini box listens for this
    if (panelOpen()) hideMini();   // panel open: the middle shows the call, not the mini box
    toSocial(m);
  }
});
socket.onopen = () => {
  console.log("connected to server");
  window.serverOpen = true;                              // main.js waits for this on TAP TO START
  window.dispatchEvent(new Event("server-open"));
};
// posts to the social panel's iframe, if there is one
function toSocial(m) {
  const f = document.getElementById("socialFrame")?.querySelector("iframe");
  if (f && f.contentWindow) f.contentWindow.postMessage(m, "*");
}
const others = {};   // id -> capsule mesh

// TEMPORARY TEST SWITCHES: open the game with ?off=sfx,cross,ammo,anim,send,ray (or ?off=all) in the address bar
// and each named part of shooting is skipped, so you can see which one costs the FPS.
const OFF_RAW = (new URLSearchParams(location.search).get("off") || "").toLowerCase();
const OFF = new Set(OFF_RAW === "all" ? ["sfx", "cross", "ammo", "anim", "send", "ray"] : OFF_RAW.split(",").filter(Boolean));
const sfxLoop = on => { if (!OFF.has("sfx")) Sfx.shootLoop(on); };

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
function removeRemotePortal(id) {
  if (!remotePortals[id]) return;
  disposePortal(remotePortals[id]);
  delete remotePortals[id];
}
function showRemotePortal(m) {
  removeRemotePortal(m.id);
  remotePortals[m.id] = buildPortal(m.x, m.baseY, m.z, m.f);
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
const DC_TAG_SHARP = 2;                                    // picture is drawn at this many times that size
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
      t.tex.anisotropicFilteringLevel = 8;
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
    if (!o || !o.group) { t.plane.setEnabled(false); continue; }
    t.plane.setEnabled(o.group.isEnabled());
    t.plane.visibility = o.fadeA === undefined ? 1 : o.fadeA;   // fades with his body
    const gp = o.group.position;
    // follow his head, so the label moves down when he crouches or lies down
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = head ? head.getAbsolutePosition() : null;
    const x = hp ? hp.x : gp.x;
    const z = hp ? hp.z : gp.z;
    const tipY = hp ? hp.y + DC_TAG_GAP : gp.y + C.PLAYER_HEIGHT + 0.2;
    t.plane.position.set(x, tipY + DC_TAG_HEIGHT_M / 2, z);   // bottom tip stays just above his head
  }
}
// ---- player name tags: the username floats above every other player's head ----
const nameTags = {};   // player id -> { name, plane, tex }
const NAME_TAG_GAP = 0.55;     // metres from his head bone to the bottom of the name. Raise it to lift the name
const NAME_TAG_WIDTH = 1.0;    // name width in metres (smaller = smaller name)
const NAME_TAG_W = 256, NAME_TAG_H = 64, NAME_TAG_SHARP = 2;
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
    if (!o || !o.group) { t.plane.setEnabled(false); continue; }
    t.plane.setEnabled(o.group.isEnabled());
    t.plane.visibility = o.fadeA === undefined ? 1 : o.fadeA;   // fades with his body
    const gp = o.group.position;
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = head ? head.getAbsolutePosition() : null;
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
    if (!o || !o.group) { t.plane.setEnabled(false); continue; }
    t.plane.setEnabled(o.group.isEnabled());
    t.plane.visibility = o.fadeA === undefined ? 1 : o.fadeA;   // fades with his body
    const gp = o.group.position;
    const head = o.loaded ? o.charNodes["head"] : null;
    const hp = head ? head.getAbsolutePosition() : null;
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

socket.onmessage = (e) => {
  const msg = JSON.parse(e.data);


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
  const pick = window.selectedCharacter;                      // what they chose on the select screen
  if (!msg.character && pick) {                               // brand-new account: save the choice
    socket.send(JSON.stringify({ type: "choose_character", id: pick }));
    return;
  }
  window.selectedCharacter = msg.character;                   // existing account: server is the truth
  window.myStats = msg;
  statSpeed = msg.speedMult;
  window.HUD?.setPlayer({ level: msg.level });                // only if setPlayer accepts level
  window.mySkillInfo = msg.skill;                             // name, description, duration, cooldown for the HUD
  window.dispatchEvent(new CustomEvent("profile-ready", { detail: msg }));
  return;
}
// skill state from the server: ready / active / cooldown
if (msg.type === "skill") {
  mySkill = msg;
  // Kaito: the server sends fx.speedBoost only while the skill is active, so it resets to 1 on its own
  skillMult = (msg.state === "active" && msg.fx && msg.fx.speedBoost) ? msg.fx.speedBoost : 1;
  console.log("skill:", msg.state, "speed x" + skillMult);   // open the browser console to see this
  if (msg.state === "active" && msg.fx && msg.fx.boosts) skyBoostReq = true;   // Maeto: Skybreak
  // per-character effects are added here one by one
  window.dispatchEvent(new CustomEvent("skill-state", { detail: msg }));   // HUD button listens for this
  return;
}
// Dario's Gloo Walls: the server says where a wall stands, or that one is gone
if (msg.type === "gloo_add") { addGlooWall(msg); return; }
if (msg.type === "gloo_del") { removeGlooWall(msg.id); return; }
// Kiaa's Clone Shift: where her clones stand
if (msg.type === "clones") { if (scene) onClones(scene, msg, others[msg.id]); return; }
// Selene's Soul Drain: who she is draining right now (the purple ropes are in drain.js)
if (msg.type === "drain") { if (scene) onDrain(msg); return; }
// Zuri's Phase Corridor: the server sends the pieces that should exist right now
if (msg.type === "corridor") { if (scene && msg.id !== myId) onCorridor(scene, msg); return; }   // yours is placed by selfCorridor
  if (!scene) return;

  if (msg.type === "state") {
    let o = others[msg.id];
    if (!o) {
      o = new Character(scene, "other" + msg.id);
      others[msg.id] = o;
      o.load(false);
    }
    if (o.awaitingRespawn) { o.awaitingRespawn = false; o.dead = false; }   // first position after respawn: show him at the new spot
    o.applyNet(msg);
    otherNet[msg.id] = msg;   // kept so we can draw their Velocity effects
    if (msg.name) setNameTag(msg.id, msg.name);
  }

  if (msg.type === "dc_tag") { setDcTag(msg.id, msg.amount); return; }
  if (msg.type === "net") { setNetTag(msg.id, !!msg.bad); return; }   // server says his connection is bad / fine again
  if (msg.type === "emote") { others[msg.id]?.playEmote(msg.model); return; }
  if (msg.type === "portal_open") { showRemotePortal(msg); return; }
  if (msg.type === "portal_close") { removeRemotePortal(msg.id); return; }

  if (msg.type === "leave") { removeDcTag(msg.id); removeNameTag(msg.id); removeNetTag(msg.id); removeRemotePortal(msg.id); }
  if (msg.type === "leave" && others[msg.id]) {
    others[msg.id].dispose();
    delete others[msg.id];
  }

  if (msg.type === "hit" && msg.id !== myId && scene) onHitFx(scene, msg, drainPos(msg.id));   // number + sparks on the body of whoever got hit
  // my bullet hit someone: show the marker for the body part (the server tells us the zone)
  if (msg.type === "hit" && msg.by === myId && msg.kind === "bullet") showHitMarker(msg.zone);

  if (msg.type === "hit" && msg.id === myId) {
    window.HUD?.setPlayer({ health: Math.round(msg.hp / (msg.maxHp || 100) * 100) });   // always a percent
    if (msg.hp <= 0 && !dead) {
      dead = true;
      firing = false;
      sprintOn = false;
      window.HUD?.toast("YOU DIED");
    }
  }

if (msg.type === "kill") {
  if (msg.victim === myId) { Player.group.setEnabled(false); playerShown = false; }
  else if (others[msg.victim]) { others[msg.victim].dead = true; others[msg.victim].group.setEnabled(false); }
}

// the server tells ME which voice line to play (headshot, double_kill, ...), see announceKill in server.js
if (msg.type === "announce") Announcer.announce(msg.sounds || msg.sound);   // a list plays one after the other

if (msg.type === "loot") {
  spawnLoot(msg.coins);
}

if (msg.type === "claim") {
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

if (msg.type === "respawn") {
  if (msg.id === myId) {
    dead = false;
    Player.group.setEnabled(true);
    playerShown = true;
    window.HUD?.setPlayer({ health: 100 });
    spawn.x = (Math.random() - 0.5) * 16;
    spawn.z = (Math.random() - 0.5) * 16;
    startDrop();
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "alive" }));   // tells the server his moves count again
  } else if (others[msg.id]) {
    others[msg.id].awaitingRespawn = true;   // stays hidden until his first new position arrives
    others[msg.id].placed = false;
  }
}
};
let lastMove = "";
setInterval(() => {
  if (socket.readyState !== WebSocket.OPEN || !Player.group || !ready) return;
  const p = Player.group.position;
  const out = JSON.stringify({ type: "move", x: p.x, y: p.y, z: p.z, ...netState });
  if (out === lastMove) return;   // nothing changed, save bandwidth
  lastMove = out;
  socket.send(out);
}, 100);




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

// character stats + skill (filled in by the server's profile and skill messages)
let statSpeed = 1;                 // passive speed stat multiplier
let skillMult = 1;                 // active skill speed multiplier (Kaito's Velocity will use this)
const slowNow = () => 1;           // slow from enemy skills (Yuki's Time Lock will use this)
let mySkill = { state: "ready", activeMs: 0, cooldownMs: 0, fx: {} };

// Maeto's Skybreak: the server says "boost now", then the next frame applies the upward push
let skyBoostReq = false;
let boostCount = 0;        // goes up on every boost, other players use it to draw the burst on us
const SKY_BOOST = 3.2;     // push strength compared to a normal jump (bigger = higher)
const SKY_RISE_TIME = 0.35;    // fast rise, seconds
const SKY_RISE_ACCEL = 1.5;    // how hard she is pushed up during the rise (x gravity)
const SKY_HANG_TIME = 0.25;    // brief hang at the top, seconds
const SKY_HANG_MULT = 0.15;    // gravity during the hang (smaller = floatier)
const SKY_FALL_MULT = 2.2;     // gravity after the hang (bigger = faster drop)
const SKY_FORWARD = 5;         // sideways speed in the direction she faces during the thrust
let skyActive = false, skyAge = 0;   // Skybreak: is it running, and how long ago it fired

function useSkill() {
  if (dead || socket.readyState !== WebSocket.OPEN) return;
  // Skybreak only works in mid-air, so don't waste the cooldown on the ground or during the sky drop
  if (window.selectedCharacter === "maeto" && (grounded || gliding)) {
    window.HUD?.toast("SKYBREAK: MID-AIR ONLY");
    return;
  }
  socket.send(JSON.stringify({ type: "skill" }));
}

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
    scene.fogColor = FOG_COLOR;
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
let turbo = 0;   // 0..1, turns on while Kaito runs with Velocity (wind streaks, wider view, shake)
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

// ---------------------------------------------------------------
//  TURBO FX: Flash-style (yellow + red) effects for Kaito's Velocity.
//  Every player who has Velocity on gets a set of these, so everyone sees them.
// ---------------------------------------------------------------
let turboTex = null;
let speedLines = null;          // full-screen speed lines (only you see these)
const turboFx = {};             // "me" or a player id -> particle systems
const otherNet = {};            // player id -> their last "state" message
const otherK = {};              // player id -> 0..1 fade of their turbo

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
const T_YEL = new Color4(1, 0.85, 0.1, 0.9);
const T_RED = new Color4(1, 0.25, 0.05, 0.7);
const T_OUT = new Color4(1, 0.2, 0, 0);

function turboSystem(name, cap, emitter) {
  const s = new ParticleSystem(name, cap, scene);
  s.particleTexture = turboTex;
  s.emitter = emitter;
  s.emitRate = 0;
  s.direction1 = new Vector3(); s.direction2 = new Vector3();
  return s;
}

function makeTurboFx() {
  if (!turboTex) turboTex = makeSoftTexture();
  const fx = { wp: new Vector3(), dp: new Vector3(), tp: new Vector3() };

  // wind streaks: long thin lines rushing back past the runner
  const w = fx.wind = turboSystem("tWind", 200, fx.wp);
  w.minEmitBox = new Vector3(-1.5, -0.8, -1.5); w.maxEmitBox = new Vector3(1.5, 1.8, 1.5);
  w.color1 = T_YEL; w.color2 = T_RED; w.colorDead = T_OUT;
  w.minSize = 0.04; w.maxSize = 0.09; w.minScaleY = 10; w.maxScaleY = 18;
  w.minLifeTime = 0.3; w.maxLifeTime = 0.5;
  w.minEmitPower = 25; w.maxEmitPower = 35;
  w.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
  w.blendMode = ParticleSystem.BLENDMODE_ADD;

  // (the lightning sparks system was removed: it was permanently switched off but still cost an update every frame)

  // dust kicked up at the feet
  const d = fx.dust = turboSystem("tDust", 150, fx.dp);
  d.minEmitBox = new Vector3(-0.3, 0, -0.3); d.maxEmitBox = new Vector3(0.3, 0.1, 0.3);
  d.color1 = new Color4(0.75, 0.65, 0.5, 0.35); d.color2 = new Color4(0.6, 0.55, 0.45, 0.25);
  d.colorDead = new Color4(0.6, 0.55, 0.45, 0);
  d.minSize = 0.3; d.maxSize = 0.7;
  d.minLifeTime = 0.5; d.maxLifeTime = 0.9;
  d.minEmitPower = 1; d.maxEmitPower = 2;
  d.blendMode = ParticleSystem.BLENDMODE_STANDARD;

  // glow trail: soft light blobs that stay behind where he ran
  const t = fx.trail = turboSystem("tTrail", 150, fx.tp);
  t.minEmitBox = new Vector3(-0.15, -0.7, -0.15); t.maxEmitBox = new Vector3(0.15, 0.7, 0.15);
  t.color1 = new Color4(1, 0.8, 0.1, 0.35); t.color2 = new Color4(1, 0.3, 0.05, 0.25); t.colorDead = T_OUT;
  t.minSize = 0.5; t.maxSize = 0.8;
  t.minLifeTime = 0.25; t.maxLifeTime = 0.4;
  t.minEmitPower = 0; t.maxEmitPower = 0;
  t.blendMode = ParticleSystem.BLENDMODE_ADD;

  fx.list = [w, d, t];
  fx.on = false;           // systems start stopped; stepTurbo starts them only while the effect is visible
  return fx;
}

// one runner: p = feet position, (dx, dz) = direction of travel, k = 0..1 strength
function stepTurbo(key, p, dx, dz, k, onGround) {
  let fx = turboFx[key];
  if (!fx) {
    if (k < 0.05) return;            // nothing to show yet, don't build anything
    fx = turboFx[key] = makeTurboFx();
  }
  // PERF: effect is off and stays off -> stop the systems so they cost nothing; start them again when it returns
  if (k < 0.02) {
    if (fx.on) { fx.on = false; fx.list.forEach(x => { x.emitRate = 0; x.stop(); }); }
    return;
  }
  if (!fx.on) { fx.on = true; fx.list.forEach(x => x.start()); }
  fx.wp.set(p.x + dx * 2, p.y + 1, p.z + dz * 2);
  fx.wind.direction1.set(-dx, 0, -dz); fx.wind.direction2.set(-dx, 0.05, -dz);
  fx.wind.emitRate = 120 * k;
  fx.dp.set(p.x - dx * 0.3, p.y + 0.05, p.z - dz * 0.3);
  fx.dust.direction1.set(-dx - 0.3, 0.3, -dz - 0.3); fx.dust.direction2.set(-dx + 0.3, 0.8, -dz + 0.3);
  fx.dust.emitRate = onGround ? 45 * k : 0;
  fx.tp.set(p.x, p.y + 1, p.z);
  fx.trail.emitRate = 70 * k;
}

// Skybreak: a sharp jet of streaks shooting down + a fast ring of smoke at the feet
// (used for you and for other players)
// PERF: the burst systems are built once and reused (a pool of SKY_POOL pairs), so a Skybreak never builds or compiles anything after the first few
const SKY_POOL = 4;
const skyPool = [];
function makeSkyPair() {
  if (!turboTex) turboTex = makeSoftTexture();

  // smoke: grey puffs that shoot out along the ground, then fade slowly
  const smoke = new ParticleSystem("skySmoke", 80, scene);
  smoke.particleTexture = turboTex;
  smoke.emitter = new Vector3();
  smoke.minEmitBox = new Vector3(-0.2, 0, -0.2); smoke.maxEmitBox = new Vector3(0.2, 0.1, 0.2);
  smoke.direction1 = new Vector3(-1, 0.1, -1); smoke.direction2 = new Vector3(1, 0.5, 1);
  smoke.color1 = new Color4(0.9, 0.9, 0.92, 0.7); smoke.color2 = new Color4(0.55, 0.58, 0.62, 0.55);
  smoke.colorDead = new Color4(0.5, 0.5, 0.55, 0);
  smoke.minSize = 0.6; smoke.maxSize = 1.5;
  smoke.minLifeTime = 0.6; smoke.maxLifeTime = 1.1;
  smoke.minEmitPower = 5; smoke.maxEmitPower = 10;
  smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  smoke.emitRate = 0;

  // jet: thin bright streaks that blast downward past the feet (the "sharp" part)
  const jet = new ParticleSystem("skyJet", 40, scene);
  jet.particleTexture = turboTex;
  jet.emitter = new Vector3();
  jet.minEmitBox = new Vector3(-0.25, 0, -0.25); jet.maxEmitBox = new Vector3(0.25, 0.1, 0.25);
  jet.direction1 = new Vector3(-0.15, -1, -0.15); jet.direction2 = new Vector3(0.15, -1, 0.15);
  jet.color1 = new Color4(1, 1, 1, 0.9); jet.color2 = new Color4(0.7, 0.9, 1, 0.7);
  jet.colorDead = new Color4(1, 1, 1, 0);
  jet.minSize = 0.05; jet.maxSize = 0.12; jet.minScaleY = 8; jet.maxScaleY = 14;
  jet.minLifeTime = 0.15; jet.maxLifeTime = 0.3;
  jet.minEmitPower = 12; jet.maxEmitPower = 20;
  jet.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
  jet.blendMode = ParticleSystem.BLENDMODE_ADD;
  jet.emitRate = 0;

  return { smoke, jet, freeAt: 0 };
}

// Skybreak: a sharp jet of streaks shooting down + a fast ring of smoke at the feet
// (used for you and for other players)
function skyBurst(x, y, z) {
  const now = performance.now();
  let pair = skyPool.find(p => p.freeAt <= now);
  if (!pair) {
    if (skyPool.length >= SKY_POOL) return;       // all busy: skip this burst rather than build more
    pair = makeSkyPair();
    skyPool.push(pair);
  }
  pair.freeAt = now + 2000;                       // busy until its particles have died

  pair.smoke.emitter.set(x, y + 0.1, z);
  pair.smoke.manualEmitCount = 45;
  pair.smoke.start();

  pair.jet.emitter.set(x, y + 0.9, z);
  pair.jet.manualEmitCount = 30;
  pair.jet.start();
}
const lastBoostN = {};   // player id -> last boost count we saw

function updateTurboAll(dt) {
  if (!scene) return;
  // you
  const a = facing - C.FACING_OFFSET;
  stepTurbo("me", Player.group.position, Math.sin(a), Math.cos(a), turbo, grounded);
  if (speedLines) {
    const show = turbo > 0.02;
    speedLines.style.display = show ? "block" : "none";
    if (show) speedLines.style.opacity = (turbo * 0.6).toFixed(2);
  }
  // the other players
  for (const id in others) {
    const m = otherNet[id];
    const on = m && m.turbo && m.moving ? 1 : 0;
    otherK[id] = (otherK[id] || 0) + (on - (otherK[id] || 0)) * Math.min(1, dt * 6);
    if (!m) continue;
    // Skybreak: the count went up, so they just boosted
    const bn = m.boostN || 0;
    if (lastBoostN[id] !== undefined && bn !== lastBoostN[id]) {
      const gp = others[id].group.position;
      skyBurst(gp.x, gp.y, gp.z);
    }
    lastBoostN[id] = bn;
    const a2 = m.facing - C.FACING_OFFSET;
    stepTurbo(id, others[id].group.position, Math.sin(a2), Math.cos(a2), otherK[id], !!m.grounded);
  }
  // players who left: remove their effects
  for (const key in turboFx) {
    if (key === "me" || others[key]) continue;
    const fx = turboFx[key];
    [fx.wind, fx.dust, fx.trail].forEach(x => x.dispose());
    delete turboFx[key]; delete otherNet[key]; delete otherK[key];
  }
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
const SHOOT_MOVE_SPEED = 0;   // m/s she travels while the shoot clip plays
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
  { name: "LOW", maxPixels: 960 * 550 },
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
}

// PERF: image-based lighting (environment texture) and tone mapping are heavy on phones,
// so they only run on MEDIUM and HIGH. LOW turns them off.
let envTex = null;
function applyLighting() {
  if (!scene) return;
  if (gfxIndex >= 1) {
    if (!envTex) envTex = CubeTexture.CreateFromPrefilteredData(
      "https://assets.babylonjs.com/environments/environmentSpecular.env", scene);
    scene.environmentTexture = envTex;
    scene.environmentIntensity = 0.8;
  } else {
    scene.environmentTexture = null;
  }
  scene.imageProcessingConfiguration.toneMappingEnabled = gfxIndex >= 1;
}

function cycleGraphics() {
  gfxIndex = (gfxIndex + 1) % GFX_LEVELS.length;
  localStorage.setItem("gfx", gfxIndex);
  const btn = document.getElementById("gfxBtn");
  if (btn) btn.textContent = GFX_LEVELS[gfxIndex].name;
  applyResolution();
  applyLighting();
}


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
  if (!node) return;
  node.setEnabled(false);
  inventory.push(def.id);
  saveInventory();
  if (ITEM_DATA[def.id] && window.HUD) HUD.addItem({ ...ITEM_DATA[def.id], amount: 1 });
  nearby = null;
  if (window.HUD) HUD.toast("PICKED UP " + def.label);
  console.log("inventory:", inventory);
}
// COMBAT //
// ---------------- SHOOTING ----------------
const GUNS = {
  primary:   { mag: 30, reserve: 10210, size: 30, delay: 0.10, reloadTime: 2.0 },
  secondary: { mag: 12, reserve: 48,  size: 12, delay: 0.25, reloadTime: 1.5 }
};
let gunSlot = "primary", firing = false, fireCd = 0, reloadT = 0;
const fireDir = new Vector3(), fireOrigin = new Vector3();
let hitMat = null;
window.addEventListener("weapon-select", e => { gunSlot = e.detail; cancelReload(); Sfx.stopReload(); Sfx.setGun(gunSlot); });

// SWITCH: gun on the back (default) <-> gun in the right hand
const gunSwitchBtn = document.getElementById("btnGun");
// ===== EMOTES: the emote wheel plays the GLB animation on the local character (player.js) =====
window.addEventListener("emote-select", e => {
  if (!e.detail || !e.detail.model) return;
  Player.getLocal()?.playEmote(e.detail.model);
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "emote", model: e.detail.model }));
});

function gunInHand() { return !!Player.getLocal()?.gunInHand; }
function toggleGun() {
  const me = Player.getLocal();
  if (!me || !me.gun || dead || gliding) return;
  const inHand = !me.gunInHand;
  if (!inHand) {                                   // putting the gun away: stop shooting and reloading
    firing = false;
    if (reloadT > 0) { cancelReload(); Sfx.stopReload(); }
  }
  me.setGunInHand(inHand);
  gunSwitchBtn?.classList.toggle("on", inHand);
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
function shoot() {
  if (dead || gliding) return;   // no shooting during the sky drop
  const g = GUNS[gunSlot];
  if (g.mag <= 0) {
    startReload();
    return;
  }
  g.mag--; fireCd = g.delay; if (!OFF.has("ammo")) syncAmmo();
  crosshairSpread = Math.min(1, crosshairSpread + CROSSHAIR_KICK);
  if (!OFF.has("anim")) Player.playShoot(g.delay + 0.1);
  // ray goes where the camera looks, starting just in front of the player
  fireDir.copyFrom(camFwd);
  fireOrigin.copyFrom(camera.position).addInPlace(fireDir.scale(camDistNow + 0.5));
  const d = OFF.has("ray") ? -1 : Physics.raycast(fireOrigin.x, fireOrigin.y, fireOrigin.z,
                            fireDir.x, fireDir.y, fireDir.z, 300);
  if (socket.readyState === WebSocket.OPEN && !OFF.has("send")) {
  socket.send(JSON.stringify({
    type: "shoot",
    ox: fireOrigin.x, oy: fireOrigin.y, oz: fireOrigin.z,
    dx: fireDir.x, dy: fireDir.y, dz: fireDir.z,
    dist: d >= 0 ? d : 300     // a wall in the way shortens the shot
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
function updateAimLock(dt) {
  lockTimer -= dt;
  if (lockTimer > 0) return;
  lockTimer = 0.05;
  let on = false;
  if (document.body.dataset.hud === "battle" && !dead && !gliding) {
    // the same ray a shot would use (see shoot())
    lockDir.copyFrom(camFwd);
    lockOrigin.copyFrom(camera.position).addInPlace(lockDir.scale(camDistNow + 0.5));
    const wall = Physics.raycast(lockOrigin.x, lockOrigin.y, lockOrigin.z, lockDir.x, lockDir.y, lockDir.z, 300);
    const reach = wall >= 0 ? wall : 300;                  // a wall in the way ends the ray
    for (const id in others) {
      const ch = others[id];
      if (!ch.group || !ch.group.isEnabled()) continue;    // dead players are hidden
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
  if (!hitPool) {
    initHitPool();
    if (hitPool) { try { prewarmHitFx(scene); prewarmDrain(scene); } catch (e) { console.warn("fx prewarm failed", e); } }
  }
  tickHits(dt);
  if (!crosshairEl) crosshairEl = document.getElementById("crosshair");
  if (crosshairEl && !OFF.has("cross")) {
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
    sfxLoop(false);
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
  sfxLoop(firing && armed && document.body.dataset.hud === "battle" && reloadT <= 0 && GUNS[gunSlot].mag > 0);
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
    pitch = Math.max(gliding ? -1.3 : -0.5, Math.min(1.2, pitch + dy * 0.005 * k));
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
  bindButton("gfxBtn", cycleGraphics);
  bindButton("btnSlide", () => Player.requestSlide());
  bindButton("btnPick", () => { if (nearby) pickUp(nearby); });
  bindButton("btnPortal", () => portalFrame.classList.add("show"));
  bindButton("btnSkill", useSkill);
  // btnGloo: hold-to-aim + release-to-drop is wired in the GLOO section below


bindButton("btnReload", startReload);
bindButton("btnGun", toggleGun);
const shootBtn = document.getElementById("btnShoot");
if (shootBtn) {
  const knob = document.getElementById("shootKnob");
  let shootId = null, sx = 0, sy = 0, ox = 0, oy = 0;
  const nudgeShoot = (dx, dy) => {
    const lim = shootBtn.getBoundingClientRect().width * 0.5;   // how far it can leave the circle
    const len = Math.hypot(dx, dy) || 1, m = Math.min(len, lim);
    knob.style.transform = "translate(" + (dx / len * m) + "px," + (dy / len * m) + "px)";
  };
  shootBtn.addEventListener("pointerdown", e => {
    if (document.body.classList.contains("hud-editing")) return;
    e.preventDefault(); e.stopPropagation();
    shootId = e.pointerId; sx = ox = e.clientX; sy = oy = e.clientY;
    shootBtn.setPointerCapture(e.pointerId);
    firing = true;
    if (!gunInHand()) window.HUD?.toast("GUN ON BACK - TAP SWITCH");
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
    if (e.code === "KeyQ") useSkill();
    if (e.code === "KeyG") placeGlooWall(GLOO_DEFAULT);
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
  tex.anisotropicFilteringLevel = 8;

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
  // no ground_tile.glb any more: the ground is made in code (createEndlessGround)
  await Promise.all([
    Physics.initPhysics(),
    Player.loadCharacter(scene),
    Announcer.loadAnnouncer()      // downloads the battle sfx from R2 (never fails the load)
  ]);
  window.setLoadProgress?.(0.55);
  // warm up Dario's gloo wall now (download + parse, kept hidden) so the first throw doesn't lag
  if (window.selectedCharacter === "dario") { await loadGlooTemplate(); await getGlooGhost(); }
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
    addStaticMap: meshes => Physics.addStaticMap(meshes),
    removeStaticMap: col => Physics.removeStaticMap(col),
    cityRoot,
    getPos: () => Player.group.position,
    teleport: (x, z) => { spawn.set(x, spawn.y, z); respawn(); },
    onArrive: () => startArrival()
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
  window.setLoadProgress?.(0.9);
  await scene.whenReadyAsync();
  window.setLoadProgress?.(0.97);

   const hudEl = document.querySelector("[data-hud]");
  if (hudEl) {
    new MutationObserver(() => {
      if (hudEl.dataset.hud === "battle") leaveBuild();
    }).observe(hudEl, { attributes: true, attributeFilter: ["data-hud"] });
  }
  // let the loading bar fill to 100% and disappear, THEN start the intro, so nobody sees the world while it loads
  if (window.ffLoadFinish) await window.ffLoadFinish();
  startIntro(scene, () => Player.getLocal(), () => facing - C.FACING_OFFSET);   // eyes-opening entrance
  ready = true;
  window.gameReady = true;
  window.dispatchEvent(new Event("game-ready"));
}


// ---------------------------------------------------------------
//  DISTANCE CULLING for other players (skinned + animated models are the most expensive thing on screen)
//  The server already stops sending players beyond its VIEW_RANGE (120 m in server.js), so keep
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
  const me = Player.group && Player.group.position;
  for (const id in others) {
    const o = others[id];
    if (!me || !o.group) { o.tick(dt); continue; }   // body not ready yet
    const p = o.group.position;
    const dx = p.x - me.x, dy = p.y - me.y, dz = p.z - me.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    const d = Math.sqrt(d2);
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
  const airLocked = !grounded && !gliding && !skyActive && !emerging;
  const my = freeLook ? lockYaw : yaw;
  let mx = ix * Math.cos(my) + iz * Math.sin(my);
  let mz = -ix * Math.sin(my) + iz * Math.cos(my);
  let len = Math.hypot(mx, mz);
  let wantsMove = len > 0.15;
  if (dead) wantsMove = false;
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
  const topSpeed = baseTop * skillMult * slowNow() * statSpeed;
  const moving = wantsMove && topSpeed > 0;
  showEye(moving || freeLook);                        // stays visible while you hold it, even if you stop
  const turboWant = (skillMult > 1 && moving && stance === "stand" && grounded) ? 1 : 0;   // Velocity + running
  turbo += (turboWant - turbo) * Math.min(1, dt * 6);
  let hx = 0, hz = 0, speed = 0;
  if (moving) {
    const amount = Math.min(len, 1);
    speed = topSpeed * amount;
    let moveSpeed = speed;
    if (airLocked) moveSpeed = Math.max(topSpeed, AIR_MIN_SPEED) * AIR_MOVE_MULT * amount;   // clear movement in the air
    hx = (mx / len) * moveSpeed * dt;
    hz = (mz / len) * moveSpeed * dt;

    // turn toward the walking direction (only on the ground: no turning in the air)
    if (!airLocked) {
    const target = Math.atan2(mx, mz) + C.FACING_OFFSET;
    let diff = target - facing;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    facing += diff * Math.min(1, dt * 12);
    Player.group.rotation.y = facing;
    }
  }

  if (firing && stance !== "lay" && !Player.isSliding()) {
  const aim = Math.atan2(-Math.sin(yaw), -Math.cos(yaw)) + C.FACING_OFFSET;
  let d = aim - facing;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  facing += d * Math.min(1, dt * 20);
  Player.group.rotation.y = facing;
}
    // slide push: adds forward speed while the slide clip is playing
  const slidePush = Player.slideVelocity();
  if (slidePush) {
    hx = slidePush.x * dt;
    hz = slidePush.z * dt;
  }

  // arrival: she is pushed straight out of the portal, ignoring the controls
  if (emerging) {
    facing = emerging.f;
    Player.group.rotation.y = facing;
    hx = Math.sin(facing) * EMERGE_SPEED * dt;
    hz = Math.cos(facing) * EMERGE_SPEED * dt;
  }
  // gravity + jumping, then let Rapier move the capsule (walls, stairs, slopes)
  if (jumpReq && grounded && stance === "stand") { vy = C.JUMP_SPEED * Math.sqrt(C.K); jumpedUp = true; }
  if (skyBoostReq) {                                   // Maeto's Skybreak
    skyBoostReq = false;
    vy = C.JUMP_SPEED * Math.sqrt(C.K) * SKY_BOOST;
    skyActive = true; skyAge = 0;
    boostCount++;
    skyBurst(Player.group.position.x, Player.group.position.y, Player.group.position.z);
  }
  jumpReq = false;
  if (skyActive) {
    skyAge += dt;
    if (grounded && skyAge > 0.1) skyActive = false;          // landed: back to normal
    else if (skyAge < SKY_RISE_TIME) {                         // 1. fast rise
      vy += C.GRAVITY * SKY_RISE_ACCEL * dt;
      hx += Math.sin(facing) * SKY_FORWARD * dt;
      hz += Math.cos(facing) * SKY_FORWARD * dt;
    } else if (skyAge < SKY_RISE_TIME + SKY_HANG_TIME) {       // 2. brief hang at the top
      vy += C.GRAVITY * (1 - SKY_HANG_MULT) * dt;
      hx += Math.sin(facing) * SKY_FORWARD * dt;
      hz += Math.cos(facing) * SKY_FORWARD * dt;
    } else {                                                    // 3. fast drop
      vy -= C.GRAVITY * (SKY_FALL_MULT - 1) * dt;
    }
  }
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
  updateBuildColliders(dt, Player.group.position.x, Player.group.position.z);
  if (Player.group.position.y < mapBox.min.y - 50) respawn();       // fell off the map

  Player.update(dt, { grounded, vy: vyNow, speed, moving, stance, sprint: sprinting, facing, dropping: gliding,
    moveAngle: moving ? Math.atan2(mx, mz) + C.FACING_OFFSET : facing });   // joystick direction, same convention as facing (for strafing)
netState = {
  facing, stance, moving, sprint: !!sprinting, grounded, speed,
  vy: vyNow,
  turbo: turbo > 0.3,   // other players read this to draw Velocity effects on us
  boostN: boostCount,   // other players read this to draw the Skybreak burst on us
  sliding: Player.isSliding(),
  shooting: Player.isShooting(),
  throwing: Player.isThrowing(),
  reload: reloadT > 0 ? GUNS[gunSlot].reloadTime : 0,
  gunHand: gunInHand(),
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
const AIM_SHIFT = 0.65;  // battle mode: she stands this many meters to the LEFT of the crosshair (bigger = further apart, negative = right side)
const AIM_RISE = -0.3;      // battle mode: crosshair sits this many meters higher than her head. 0 = same height as her head (bigger = she appears lower on screen)
let recoil = 0;
let wasSliding = false;

function updateCamera(dt) {
  // shoulder view: slide the camera sideways in battle mode only (no zoom, no shake)
  const inBattle = document.body.dataset.hud === "battle";
  aimBlend += ((inBattle ? 1 : 0) - aimBlend) * Math.min(1, dt * 8);
fallFx += ((gliding ? Math.min(1, -vy / FALL_MAX) : 0) - fallFx) * Math.min(1, dt * 4);
camera.fov = (45 + 14 * fallFx + 10 * turbo) * Math.PI / 180;   // wider view at speed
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
  target = corridorCamera(camHead, camDir, target);   // in Zuri's corridor: the camera stays inside

  // move in instantly when blocked, ease back out when it is clear
  if (target < camDistNow) camDistNow = target;
  else camDistNow += (target - camDistNow) * Math.min(1, dt * 6);

  camera.position.set(
    camHead.x + camDir.x * camDistNow,
    camHead.y + camDir.y * camDistNow,
    camHead.z + camDir.z * camDistNow
  );
camera.position.x += (Math.random() - 0.5) * 0.05 * (fallFx + turbo * 0.4);
camera.position.y += (Math.random() - 0.5) * 0.05 * (fallFx + turbo * 0.4);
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



  // shows the PICK button when she is near an interactable
function updateInteract() {
  nearby = null;
  const p = Player.group.position;
  for (const def of INTERACTABLES) {
    const node = worldNodes[def.id];
    if (!node || !node.isEnabled()) continue;
    const c = node.getBoundingInfo().boundingBox.centerWorld;
    if (Math.hypot(c.x - p.x, c.z - p.z) < INTERACT_RANGE) {
      nearby = def;
      break;
    }
  }
  // PERF: only touch the page when the answer changed, not 60 times a second
  const key = nearby ? nearby.id : "";
  if (key === pickShown) return;
  pickShown = key;
  const btn = pickBtn || (pickBtn = document.getElementById("btnPick"));
  if (btn) {
    btn.style.display = nearby ? "block" : "none";
    btn.textContent = nearby ? "PICK " + nearby.label : "";
  }
}
let pickBtn = null, pickShown = null;


const PERF_LOG = true;   // TEMPORARY timing log. Set to false (or delete the PERF lines) when you are done testing
const perfStat = { js: 0, upd: 0, fire: 0, cam: 0, rn: 0, anim: 0, act: 0, part: 0, shader: 0, draw: 0, frame: 0, sum: 0, slow: 0, n: 0, fired: 0 };
let perfInst = null, perfBox = null;
const perfShown = { fire: "", idle: "" };
const miniDots = [], miniPool = [];   // reused every frame by the minimap code in the render loop

function createWorld() {
  
  // canvas
  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  game.appendChild(canvas);

  engine = new Engine(canvas, !isPhone);   // PERF: antialiasing is expensive on phones, so it is off there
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

  // load map + character + physics
  loadWorld().catch(err => {
    console.error("World failed to load:", err);
    const t = document.getElementById("loadText");
    if (t) t.textContent = "LOAD FAILED";
    window.ffLoadFail?.();

  });

  engine.runRenderLoop(function () {
     if (shopOpen) return;
    const dt = engine.getDeltaTime() / 1000;
    if (PERF_LOG && !perfInst) {                // TEMPORARY: Babylon's own timers, to see where render time goes
      try {
        perfInst = new SceneInstrumentation(scene);
        perfInst.captureAnimationsTime = true;
        perfInst.captureActiveMeshesEvaluationTime = true;
        perfInst.captureParticlesRenderTime = true;
        perfInst.captureShaderCompilationTime = true;
      } catch (e) { perfInst = {}; }
    }
    const perfA = performance.now();
    let perfFire = 0, perfUpd = 0, perfCam = 0;
    if (ready) {
      refreshCamFwd();                          // one Ray for the whole frame's aiming / shooting code
      const perfU0 = performance.now();
      update(introActive() ? dt * 0.05 : dt);   // she barely falls during the entrance
      perfUpd = performance.now() - perfU0;
      const perfF0 = performance.now();
      updateFire(dt);
      perfFire = performance.now() - perfF0;
      const perfC0 = performance.now();
      updateCamera(dt);
      perfCam = performance.now() - perfC0;
      tickIntro(dt, camera, Player.group.position, C.K);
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
        const cd = cloneDots(myId);
        for (let i = 0; i < cd.length; i++) miniDots.push(cd[i]);
        updateMiniMap(pp.x, pp.z, Math.atan2(f.x, -f.z), miniDots);
      }
      updateFaceView();
      updateTurboAll(dt);
      window.setCompass?.(-yaw * 180 / Math.PI);   // compass
      updateInteract();
      checkFloorPortal();
      updateArrival(dt);
      selfCorridor(scene, window.selectedCharacter === "zuri" && mySkill?.state === "active", Player.group.position, facing, grounded);
      tickCorridors(dt);
      tickClones(scene, dt, cloneCtx);
      tickDrain(scene, dt, drainPos);
      tickHitFx(dt, camera);
    }
    const perfB = performance.now();
    scene.render();
    const perfC = performance.now();
    if (PERF_LOG) {                              // TEMPORARY: prints a summary of every 60 frames (open the browser console)
      const P = perfStat, I = perfInst || {};
      const mx = (k, v) => { if (v > P[k]) P[k] = v; };
      const cur = c => (c && c.current) || 0;
      const ms = dt * 1000;
      mx("js", perfB - perfA); mx("upd", perfUpd); mx("fire", perfFire); mx("cam", perfCam); mx("rn", perfC - perfB); mx("frame", ms);
      mx("anim", cur(I.animationsTimeCounter)); mx("act", cur(I.activeMeshesEvaluationTimeCounter));
      mx("part", cur(I.particlesRenderTimeCounter)); mx("shader", cur(I.shaderCompilationTimeCounter)); mx("draw", cur(I.drawCallsCounter));
      P.sum += ms; if (ms > 33.4) P.slow++;
      if (firing) P.fired = 1;
      if (++P.n >= 60) {
        const f = v => v.toFixed(1);
        const lines = [
          "avg " + f(P.sum / P.n) + " | worst " + f(P.frame) + " | slow " + P.slow + "/60",
          "JS " + f(P.js) + " (upd " + f(P.upd) + " fire " + f(P.fire) + " cam " + f(P.cam) + ")",
          "render " + f(P.rn) + " (anim " + f(P.anim) + " mesh " + f(P.act) + " part " + f(P.part) + " shader " + f(P.shader) + " draw " + P.draw + ")"
        ];
        if (performance.memory) lines.push("heap " + (performance.memory.usedJSHeapSize / 1048576).toFixed(0) + " MB");
        perfShown[P.fired ? "fire" : "idle"] = lines.join("\n");
        console.log("PERF " + (P.fired ? "[FIRING] " : "[idle] ") + lines.join(" | "));
        // on-screen copy for phones (no console there): newest FIRING and newest IDLE reading, to screenshot
        if (!perfBox) {
          perfBox = document.createElement("div");
          perfBox.style.cssText = "position:fixed;top:2px;left:2px;z-index:99999;pointer-events:none;white-space:pre;" +
            "font:10px/1.25 monospace;color:#7CFF7C;background:rgba(0,0,0,.65);padding:3px 5px;border-radius:3px";
          document.body.appendChild(perfBox);
        }
        perfBox.textContent = "OFF: " + (OFF_RAW || "none") + "\nFIRING\n" + (perfShown.fire || "(not fired yet)") + "\n\nIDLE\n" + (perfShown.idle || "(waiting)");
        for (const k in P) P[k] = 0;
      }
    }
  });
}   // <-- closes createWorld()



// ---------------------------------------------------------------
//  PORTALS: a floating rectangular portal in front of her
// ---------------------------------------------------------------
const portalFrame = document.getElementById("portalFrame");
let floorPortal = null;

// size and placement (meters)
const PORTAL_IW = 1.1;     // inner half-width
const PORTAL_IH = 1.7;     // inner half-height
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
uniform vec3 colorA;
uniform vec3 colorB;
uniform vec3 colorC;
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
  for (int i = 0; i < 4; i++) { v += amp * noise(p); p *= 2.0; amp *= 0.5; }
  return v;
}
void main(void) {
  vec2 p = vUV * 2.0 - 1.0;
  float r = length(p);
  float box = max(abs(p.x), abs(p.y));          // square edge so the vortex fills the rectangle
  float ang = atan(p.y, p.x);
  float swirl = ang + (1.0 - r) * 4.0 - time * 1.5;
  vec2 q = vec2(cos(swirl), sin(swirl)) * r;
  float n = fbm(q * 3.0 + vec2(time * 0.3, -time * 0.2));
  vec3 col = mix(colorB, colorA, n);
  col = mix(col, colorC, smoothstep(0.6, 0.9, n));
  col *= smoothstep(0.15, 0.6, r);
  float alpha = smoothstep(1.0, 0.85, box);
  gl_FragColor = vec4(col * 2.0, alpha);
}`;


// builds a rectangular portal at (x, baseY, z), its front facing direction f
function portalBaseY(groundY) {
  return groundY + PORTAL_FLOAT + PORTAL_IH + PORTAL_T;   // puts the bottom bar PORTAL_FLOAT above the ground
}

function buildPortal(x, baseY, z, f) {
  const root = new TransformNode("portal", scene);
  root.position.set(x, baseY, z);
  root.rotation.y = f;

  const meshes = [];

  const metal = new StandardMaterial("fpMetal", scene);
  metal.diffuseColor = new Color3(0.05, 0.05, 0.06);
  metal.specularColor = new Color3(0.6, 0.6, 0.6);
  const bars = [
    { w: 2 * (PORTAL_IW + PORTAL_T), h: PORTAL_T,       x: 0,                          y:  PORTAL_IH + PORTAL_T / 2 },
    { w: 2 * (PORTAL_IW + PORTAL_T), h: PORTAL_T,       x: 0,                          y: -(PORTAL_IH + PORTAL_T / 2) },
    { w: PORTAL_T,                   h: 2 * PORTAL_IH,  x: -(PORTAL_IW + PORTAL_T / 2), y: 0 },
    { w: PORTAL_T,                   h: 2 * PORTAL_IH,  x:  (PORTAL_IW + PORTAL_T / 2), y: 0 },
  ];
  bars.forEach((b, i) => {
    const m = MeshBuilder.CreateBox("fpBar" + i, { width: b.w, height: b.h, depth: PORTAL_D }, scene);
    m.position.set(b.x, b.y, 0);
    m.parent = root;
    m.material = metal;
    meshes.push(m);
  });

  const gemMat = new StandardMaterial("fpGem", scene);
  gemMat.diffuseColor = new Color3(0.05, 0.6, 0.6);
  gemMat.emissiveColor = new Color3(0.02, 0.2, 0.2);
  const ox = PORTAL_IW + PORTAL_T / 2, oy = PORTAL_IH + PORTAL_T / 2;
  [[-ox, oy], [ox, oy], [-ox, -oy], [ox, -oy], [0, oy], [0, -oy], [-ox, 0], [ox, 0]]
    .forEach(([gx, gy2], i) => {
      const g = MeshBuilder.CreateBox("fpGem" + i, { size: 0.22 }, scene);
      g.position.set(gx, gy2, 0);
      g.rotation.z = Math.PI / 4;
      g.parent = root;
      g.material = gemMat;
      meshes.push(g);
    });

  const vmat = new ShaderMaterial("fpVortexMat", scene, "portalVortex", {
    attributes: ["position", "uv"],
    uniforms: ["worldViewProjection", "time", "colorA", "colorB", "colorC"],
    needAlphaBlending: true
  });
  vmat.setColor3("colorA", new Color3(0.3, 0.8, 1.0));
  vmat.setColor3("colorB", new Color3(0.0, 0.2, 0.9));
  vmat.setColor3("colorC", new Color3(0.8, 1.0, 1.0));
  vmat.backFaceCulling = false;
  const vortex = MeshBuilder.CreatePlane("fpVortex", { width: 2 * PORTAL_IW, height: 2 * PORTAL_IH }, scene);
  vortex.parent = root;
  vortex.material = vmat;
  vortex.isPickable = false;
  meshes.push(vortex);

  const obs = scene.onBeforeRenderObservable.add(() => {
    vmat.setFloat("time", performance.now() / 1000);
  });

  return { root, obs, meshes, vmat, metal, f, baseY };
}

function disposePortal(p) {
  scene.onBeforeRenderObservable.remove(p.obs);
  p.meshes.forEach(m => m.dispose());
  p.vmat.dispose();
  if (p.metal) p.metal.dispose();
  p.root.dispose();
}

// the portal she opens from the menu, placed PORTAL_DIST metres ahead of her
function spawnFloorPortal(id) {
  if (!zones.ZONES[id]) {
    if (window.HUD) HUD.toast("LOCATION NOT READY");
    return;
  }
  disposeFloorPortal();

  const p = Player.group.position;
  const f = facing;
  const x = p.x + Math.sin(f) * PORTAL_DIST;
  const z = p.z + Math.cos(f) * PORTAL_DIST;
  const gy = Physics.groundBelow(x, p.y + 2, z);
  const groundY = gy === null ? p.y : gy;

  floorPortal = { ...buildPortal(x, portalBaseY(groundY), z, f), dest: id };
  if (socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ type: "portal_open", x, baseY: floorPortal.baseY, z, f, dest: id }));
}

function disposeFloorPortal() {
  if (!floorPortal) return;
  disposePortal(floorPortal);
  floorPortal = null;
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "portal_close" }));
}

// ---------------------------------------------------------------
//  ARRIVAL: she steps out of a portal at her landing spot, then it closes
// ---------------------------------------------------------------
const EMERGE_TIME = 0.8;     // seconds the portal stays open
const EMERGE_SPEED = 2.4;    // how fast she walks out (m/s)
const EMERGE_START = 1.2;    // how far behind the portal she starts

let arrivalPortal = null;
let emerging = null;         // { f, t } while she is being pushed out

// called by zones.js right after she is placed in a new location
function startArrival() {
  const p = Player.group.position;
  const f = facing;

  if (arrivalPortal) { disposePortal(arrivalPortal); arrivalPortal = null; }

  // start her behind the portal, on the side she came from
  const sx = p.x - Math.sin(f) * EMERGE_START;
  const sz = p.z - Math.cos(f) * EMERGE_START;
  const gy = Physics.groundBelow(sx, p.y + 2, sz);
  spawn.set(sx, (gy === null ? p.y : gy) + 0.1, sz);
  respawn();

  arrivalPortal = buildPortal(p.x, portalBaseY(p.y), p.z, f);
  emerging = { f, t: EMERGE_TIME };
}

// closes the arrival portal when its time is up
function updateArrival(dt) {
  if (!emerging) return;
  emerging.t -= dt;
  if (emerging.t <= 0) {
    emerging = null;
    if (arrivalPortal) { disposePortal(arrivalPortal); arrivalPortal = null; }
  }
}

// bobs the portal, and sends her to the destination when she walks or jumps through the opening
function checkFloorPortal() {
  if (!floorPortal) return;
  const fp = floorPortal;

  // gentle float
  fp.root.position.y = fp.baseY + Math.sin(performance.now() / 600) * 0.08;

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
  if (Math.abs(across) > PORTAL_IW) return;
  if (Math.abs(height) > PORTAL_IH) return;

  disposeFloorPortal();
  // tell the server which world we are in, and remove the players of the old world
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "world", name: fp.dest }));
  for (const id in others) { others[id].dispose(); delete others[id]; }
  for (const id in dcTags) removeDcTag(id);
  for (const id in nameTags) removeNameTag(id);
  for (const id in netTags) removeNetTag(id);
  for (const id in remotePortals) removeRemotePortal(id);
  clearGlooWalls();   // walls of the old world
  clearCorridors();
  clearClones();
  clearDrain();
  clearHitFx();
  lastMove = "";   // makes sure our position is sent again right away
  zones.switchTo(fp.dest);   // zones.js does the fade, the teleport and the new ground
}
// messages from portal.html
window.addEventListener("message", e => {
  if (e.data === "portal-close") portalFrame.classList.remove("show");
  if (e.data && e.data.type === "portal-enter") {
    portalFrame.classList.remove("show");
    spawnFloorPortal(e.data.id);
  }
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
// show the saved graphics level on the button
const gfxBtnEl = document.getElementById("gfxBtn");
if (gfxBtnEl) gfxBtnEl.textContent = GFX_LEVELS[gfxIndex].name;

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

const skillBtn = document.getElementById("btnSkill");
let skillTimer = null;

// SKILL LOOK: icon + color for each character (swap the svg strings for your own art later)
const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
const SKILL_LOOK = {
  // Velocity: speed chevrons
  kaito:  { color: "#ffd400", svg: SVG_OPEN + '<path d="M4 5l7 7-7 7M12 5l7 7-7 7"/></svg>' },
  // Barrier Architect: brick wall
  dario:  { color: "#ff8a1f", svg: SVG_OPEN + '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9.3h18M3 14.6h18M9 4v5.3M15 9.3v5.3M9 14.6V20"/></svg>' },
  // Hunter's Mark: crosshair
  soren:  { color: "#ff4d4d", svg: SVG_OPEN + '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/></svg>' },
  // Skybreak: boost arrow
  maeto:  { color: "#19c8ff", svg: SVG_OPEN + '<path d="M12 20V5M6 11l6-6 6 6M7 20h10"/></svg>' },
  // Phantom: ghost
  remy:   { color: "#3dff9a", svg: SVG_OPEN + '<path d="M5 21V11a7 7 0 0 1 14 0v10l-3.5-2.5L12 21l-3.5-2.5z"/><circle cx="9.5" cy="11" r=".8" fill="currentColor"/><circle cx="14.5" cy="11" r=".8" fill="currentColor"/></svg>' },
  // System Breach: broken screen
  anika:  { color: "#ff3df0", svg: SVG_OPEN + '<rect x="3" y="4" width="18" height="13" rx="1.5"/><path d="M8 21h8M12 17v4M6 12l3-3 3 3 3-3 3 3"/></svg>' },
  // Phase Corridor: protective box
  zuri:   { color: "#2f7bff", svg: SVG_OPEN + '<rect x="4" y="4" width="16" height="16" rx="1" stroke-dasharray="3 3"/><rect x="9" y="9" width="6" height="6"/></svg>' },
  // Soul Drain: drop
  selene: { color: "#a64dff", svg: SVG_OPEN + '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/></svg>' },
  // Clone Shift: overlapping bodies
  kiaa:   { color: "#ff7ab8", svg: SVG_OPEN + '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><circle cx="17" cy="9" r="2.5" stroke-dasharray="2 2"/><path d="M18 14.5a4 4 0 0 1 3 3.5v2" stroke-dasharray="2 2"/></svg>' },
  // Time Lock: clock
  yuki:   { color: "#c8d6ff", svg: SVG_OPEN + '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg>' },
};

// swaps the button icon and ring color to match the chosen character
function applySkillLook(id) {
  const look = SKILL_LOOK[id];
  if (!skillBtn || !look) return;
  skillBtn.innerHTML = look.svg;
  skillBtn.style.setProperty("--skill-color", look.color);
}
window.addEventListener("profile-ready", e => applySkillLook(e.detail && e.detail.character));
if (window.selectedCharacter) applySkillLook(window.selectedCharacter);

window.addEventListener("skill-state", e => {
  if (!skillBtn) return;
  const s = e.detail;
  clearInterval(skillTimer);
  skillBtn.classList.toggle("on", s.state === "active");
  const set = deg => skillBtn.style.setProperty("--p", deg + "deg");

  // animates the ring from one angle to another over `ms`
  const run = (ms, from, to) => {
    const start = performance.now();
    set(from);
    skillTimer = setInterval(() => {
      const u = Math.min(1, (performance.now() - start) / ms);
      set(from + (to - from) * u);
      if (u >= 1) clearInterval(skillTimer);
    }, 50);
  };

  if (s.state === "active" && s.activeMs > 0) run(s.activeMs, 360, 0);        // drains while the skill is on
  else if (s.state === "cooldown" && s.cooldownMs > 0) run(s.cooldownMs, 0, 360); // fills while recharging
  else set(360);                                                                // ready = full ring
});


// ---------------------------------------------------------------
//  DARIO'S GLOO WALL
//  The button only shows for Dario while Barrier Architect is active. Pressing it asks the server
//  to place a wall in front of him; the server tells everyone (him included) with "gloo_add".
// ---------------------------------------------------------------
const glooBtn = document.getElementById("btnGloo");
const glooWalls = new Map();     // id -> { idx, holder, col, timer }   (idx = this wall's slot in the thin-instance buffer)
const glooIds = [];              // slot -> wall id (same order as the thin-instance matrices)
let glooTpl = null, glooLoading = null;
let glooLast = 0;

// button visible = Dario + skill active
function updateGlooBtn() {
  if (!glooBtn) return;
  const show = window.selectedCharacter === "dario" && mySkill.state === "active";
  glooBtn.style.display = show ? "" : "none";
}
window.addEventListener("skill-state", updateGlooBtn);
window.addEventListener("profile-ready", updateGlooBtn);
updateGlooBtn();
// HUD edit mode: Dario's shield must not appear for other characters
function guardGlooBtn() {
  if (!glooBtn) return;
  if (window.selectedCharacter !== "dario") {
    if (glooBtn.style.getPropertyPriority("display") !== "important") glooBtn.style.setProperty("display", "none", "important");
  } else if (glooBtn.style.getPropertyPriority("display") === "important") {
    glooBtn.style.removeProperty("display");
    updateGlooBtn();
  }
}
if (glooBtn) {
  new MutationObserver(guardGlooBtn).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  new MutationObserver(guardGlooBtn).observe(glooBtn, { attributes: true, attributeFilter: ["style", "class"] });
  window.addEventListener("profile-ready", guardGlooBtn);
  guardGlooBtn();
}

// loads the wall model once, measures it, and keeps it hidden as a template for the copies
function loadGlooTemplate() {
  if (glooTpl) return Promise.resolve(glooTpl);
  if (glooLoading) return glooLoading;
  glooLoading = loadModel(C.GLOO_WALL_URL).then(res => {
    res.animationGroups.forEach(g => g.stop());
    const root = res.meshes[0];
    updateTree(root);
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const m of res.meshes) {
      if (!m.getTotalVertices || m.getTotalVertices() === 0) continue;
      const b = m.getBoundingInfo().boundingBox;
      min.minimizeInPlace(b.minimumWorld);
      max.maximizeInPlace(b.maximumWorld);
    }
    const h = max.y - min.y;
    // THIN INSTANCES: every wall is one more matrix on this single mesh, so all walls cost ONE draw call
    const src = res.meshes.find(m => m.getTotalVertices && m.getTotalVertices() > 0);
    let thin = null, W = Matrix.Identity();
    if (src) {
      src.computeWorldMatrix(true);
      W = src.getWorldMatrix().clone();                    // the model's own transform, applied inside every wall matrix
      thin = src.clone("gloo_thin", null);
      thin.parent = null;
      thin.position.setAll(0); thin.rotationQuaternion = null; thin.rotation.setAll(0); thin.scaling.setAll(1);   // identity: the matrices carry everything
      thin.setEnabled(true);
      thin.isPickable = false;
      thin.checkCollisions = false;
      thin.freezeWorldMatrix();
    }
    root.setEnabled(false);   // the template itself is never drawn (the ghost copies it)
    glooTpl = {
      root, thin, W,
      cap: 64, buf: new Float32Array(64 * 16),     // room for 64 walls, grows by itself
      scale: h > 0 ? C.GLOO_WALL_HEIGHT / h : 1,    // makes the wall GLOO_WALL_HEIGHT meters tall
      depth: (h > 0 ? C.GLOO_WALL_HEIGHT / h : 1) * (max.z - min.z),   // how thick the wall is, in metres
      cx: (min.x + max.x) / 2, cz: (min.z + max.z) / 2, baseY: min.y   // centre of the base
    };
    if (!thin) return glooTpl;
    // compile the wall shader now (with one instance, so the thin-instance version is built), not on the first throw
    thin.thinInstanceSetBuffer("matrix", glooTpl.buf, 16, false);
    thin.thinInstanceCount = 1;
    const compiled = thin.material && thin.material.forceCompilationAsync ? thin.material.forceCompilationAsync(thin).catch(() => {}) : Promise.resolve();
    return compiled.then(() => { thin.thinInstanceCount = glooIds.length; return glooTpl; });
  }).catch(err => {
    console.warn("gloo wall model failed to load:", err);
    glooLoading = null;
    return null;
  });
  return glooLoading;
}

// ---- HOLD TO AIM, RELEASE TO DROP (like Free Fire) ----
// Hold the button: a see-through ghost wall appears in front of Dario.
// Drag the knob UP to push it farther, DOWN to pull it closer (or behind you), LEFT / RIGHT to move it sideways. Let go and the wall drops there.
// A quick tap drops it at the default distance.
const GLOO_DEFAULT = 6;      // meters in front of Dario on a plain tap
const GLOO_THROW_DELAY = 0; // ms between the throw animation starting and the wall appearing (match it to the moment his hand lets go)
const GLOO_MIN = 3;          // closest the wall can be dropped
const GLOO_MAX = 16;         // farthest the wall can be dropped
const GLOO_BACK = 3;         // how far BEHIND Dario it can be dropped (drag down past the middle). 0 = never behind him
const GLOO_SIDE_MAX = 8;     // farthest left / right
const GLOO_DRAG_PX = 180;    // finger travel in pixels for the full range = size of the ring. SMALLER = MORE SENSITIVE
let glooAim = null;          // { id, startX, startY, dist, side, ghost, raf } while the button is held
let glooNub = null;          // the ring + knob shown under the finger while aiming

// where a wall at `dist` meters in front of Dario would stand
function glooSpot(dist, side = 0) {      // dist = forward (negative = behind), side = right (negative = left)
  const p = Player.group.position;
  // measured from where the CAMERA looks (yaw), not from where Dario's body points.
  // forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw): the same directions the joystick uses
  const x = p.x - Math.sin(yaw) * dist + Math.cos(yaw) * side;
  const z = p.z - Math.cos(yaw) * dist - Math.sin(yaw) * side;
  const gy = Physics.groundBelow(x, p.y + 3, z);
  return { x, y: gy === null ? p.y : gy, z };
}

// If a wall already stands on this spot, push the new one further along the way it faces, one wall-thickness at a time,
// so you can always see there are two walls.
function glooSeparate(s, f) {
  const step = glooTpl ? Math.max(0.5, glooTpl.depth * 0.8) : 0.7;   // how far each push is (metres)
  let moved = false;
  for (let i = 0; i < 12; i++) {
    let clash = false;
    for (const w of glooWalls.values()) {
      if (w && Math.hypot(w.x - s.x, w.z - s.z) < step * 0.75) { clash = true; break; }
    }
    if (!clash) break;
    s.x += Math.sin(f) * step;
    s.z += Math.cos(f) * step;
    moved = true;
  }
  if (moved) {
    const gy = Physics.groundBelow(s.x, Player.group.position.y + 3, s.z);
    if (gy !== null) s.y = gy;
  }
  return s;
}

// the wall faces the direction it was dragged to (Dario -> wall), not where Dario's body points.
// A plain tap drops it straight ahead, same as before.
function glooYaw(s) {
  const p = Player.group.position;
  const dx = s.x - p.x, dz = s.z - p.z;
  if (Math.hypot(dx, dz) < 0.5) return Math.atan2(-Math.sin(yaw), -Math.cos(yaw));   // straight where the camera looks
  return Math.atan2(dx, dz);
}

// builds the see-through preview (own materials, so the real walls are not affected)
// 1 = the preview looks exactly like the real wall (cheapest). Lower, like 0.6, = see-through, but see-through is slow on phones
const GLOO_GHOST_ALPHA = 1;
let glooGhostNode = null, glooGhostBuilding = null;
function getGlooGhost() {                       // built once, then reused: pressing the button never has to build anything
  if (glooGhostNode) return Promise.resolve(glooGhostNode);
  if (!glooGhostBuilding) glooGhostBuilding = makeGlooGhost().then(g => { glooGhostNode = g; return g; });
  return glooGhostBuilding;
}
async function makeGlooGhost() {
  const tpl = await loadGlooTemplate();
  if (!tpl) return null;
  const holder = new TransformNode("gloo_ghost", scene);
  const copy = tpl.root.instantiateHierarchy(holder, { doNotInstantiate: true });
  if (!copy) { holder.dispose(); return null; }
  copy.setEnabled(true);
  copy.position.set(-tpl.cx, -tpl.baseY, -tpl.cz);
  holder.scaling.setAll(tpl.scale);
  updateTree(holder);
  for (const m of holder.getChildMeshes(false)) {
    m.isPickable = false;
    m.checkCollisions = false;
    if (GLOO_GHOST_ALPHA < 1 && m.material) {       // only when you ask for a see-through preview
      const mat = m.material.clone("gloo_ghost_mat");
      mat.alpha = GLOO_GHOST_ALPHA;
      m.material = mat;
      if (mat.forceCompilationAsync) mat.forceCompilationAsync(m).catch(() => {});
    }
  }
  holder.setEnabled(false);                    // hidden until the button is held
  return holder;
}

function updateGlooGhost() {
  if (!glooAim) return;
  if (glooAim.ghost) {
    const s = glooSpot(glooAim.dist, glooAim.side);
    const wf = glooYaw(s);
    glooSeparate(s, wf);                                         // the preview shows where it will REALLY land
    glooAim.ghost.position.set(s.x, s.y, s.z);
    glooAim.ghost.rotation.y = wf + C.GLOO_WALL_YAW_OFFSET;
  }
  glooAim.raf = requestAnimationFrame(updateGlooGhost);
}

function startGlooAim(e) {
  if (document.body.classList.contains("hud-editing")) return;
  if (dead || !ready) return;
  if (window.selectedCharacter !== "dario" || mySkill.state !== "active") return;
  e.preventDefault(); e.stopPropagation();
  if (glooAim) endGlooAim(false);
  glooBtn.setPointerCapture(e.pointerId);
  glooAim = { id: e.pointerId, startX: e.clientX, startY: e.clientY, dist: GLOO_DEFAULT, side: 0, ghost: null, raf: 0 };
  const mine = glooAim;
  getGlooGhost().then(g => {
    if (!g || glooAim !== mine) return;
    mine.ghost = g;
    g.setEnabled(true);
  });
  updateGlooGhost();
}

// the knob is the icon INSIDE the button, exactly like the shoot button: it slides around in the button while you drag
function glooKnob() {
  if (glooNub) return glooNub;
  // move the icon itself (no wrapper added), so the button's own CSS keeps sizing it exactly the same
  glooNub = glooBtn.querySelector("svg, img") || glooBtn.firstElementChild;
  glooNub.style.willChange = "transform";
  return glooNub;
}
function nudgeGlooKnob(fx, fy) {          // fx, fy = -1..1 (fy up = positive)
  const lim = glooBtn.getBoundingClientRect().width * 0.5;   // how far it can leave the circle (same as the shoot button)
  glooKnob().style.transform = "translate(" + (fx * lim) + "px," + (-fy * lim) + "px)";
}

function moveGlooAim(e) {
  if (!glooAim || e.pointerId !== glooAim.id) return;
  let dx = e.clientX - glooAim.startX;
  let dy = glooAim.startY - e.clientY;                             // up = forward
  const len = Math.hypot(dx, dy);
  if (len > GLOO_DRAG_PX) { dx = dx / len * GLOO_DRAG_PX; dy = dy / len * GLOO_DRAG_PX; }   // never past the full range
  nudgeGlooKnob(dx / GLOO_DRAG_PX, dy / GLOO_DRAG_PX);
  const tx = dx / GLOO_DRAG_PX, ty = dy / GLOO_DRAG_PX;            // -1 .. 1
  const lowest = GLOO_BACK > 0 ? -GLOO_BACK : GLOO_MIN;            // how close/behind a full pull-down goes
  let dist = ty >= 0 ? GLOO_DEFAULT + ty * (GLOO_MAX - GLOO_DEFAULT) : GLOO_DEFAULT + ty * (GLOO_DEFAULT - lowest);
  let side = tx * GLOO_SIDE_MAX;
  const reach = Math.hypot(dist, side);                            // never farther than GLOO_MAX from him
  if (reach > GLOO_MAX) { dist *= GLOO_MAX / reach; side *= GLOO_MAX / reach; }
  glooAim.dist = dist; glooAim.side = side;
}

function endGlooAim(drop, e) {
  if (!glooAim || (e && e.pointerId !== glooAim.id)) return;
  const a = glooAim;
  glooAim = null;
  if (glooNub) glooNub.style.transform = "";                     // knob springs back to the centre
  cancelAnimationFrame(a.raf);
  if (a.ghost) a.ghost.setEnabled(false);
  if (drop) {
    if (dead || window.selectedCharacter !== "dario" || mySkill.state !== "active") return;
    facing = Math.atan2(-Math.sin(yaw), -Math.cos(yaw)) + C.FACING_OFFSET;   // Dario turns to where the camera looks, then throws
    Player.group.rotation.y = facing;
    Player.playThrow();                                          // throw animation
    if (GLOO_THROW_DELAY > 0) setTimeout(() => placeGlooWall(a.dist, a.side), GLOO_THROW_DELAY);
    else placeGlooWall(a.dist, a.side);                          // instantly
  }
}

if (glooBtn) {
  glooBtn.style.touchAction = "none";                    // dragging on the button must not scroll the page
  glooBtn.addEventListener("pointerdown", startGlooAim);
  glooBtn.addEventListener("pointermove", moveGlooAim);
  glooBtn.addEventListener("pointerup", e => endGlooAim(true, e));
  glooBtn.addEventListener("pointercancel", e => endGlooAim(false, e));
}

// asks the server for a wall `dist` meters in front of Dario
function placeGlooWall(dist, side = 0) {
  if (dead || !ready || socket.readyState !== WebSocket.OPEN) return;
  if (window.selectedCharacter !== "dario" || mySkill.state !== "active") return;
  const now = performance.now();
  if (now - glooLast < 300) return;     // no accidental double taps
  glooLast = now;
  const s = glooSpot(typeof dist === "number" ? dist : GLOO_DEFAULT, side);
  const wf = glooYaw(s);                // the wall faces the way it was dragged
  glooSeparate(s, wf);                  // already a wall there? this one lands a bit further out
  socket.send(JSON.stringify({ type: "gloo", x: s.x, y: s.y, z: s.z, f: wf }));
  predictGlooWall(s, wf);           // show it right now, without waiting for the server
}

// walls shown before the server confirmed them. When the server's "gloo_add" for the same spot arrives
// the wall just takes the server's id. If the server never answers (refused), it is taken back.
const glooPending = [];
let glooTmp = 0;
function predictGlooWall(s, f) {
  const tmp = "tmp" + (++glooTmp);
  glooPending.push({ tmp, x: s.x, z: s.z, f });
  addGlooWall({ id: tmp, x: s.x, y: s.y, z: s.z, f, life: C.GLOO_WALL_LIFETIME * 1000 });
  setTimeout(() => {
    const i = glooPending.findIndex(p => p.tmp === tmp);
    if (i >= 0) { glooPending.splice(i, 1); removeGlooWall(tmp); }
  }, 2500);
}

// Low-poly stand-in for collision only (256 triangles). Same shape as the ice gloo_wall.glb (3 m wide, 1.9 m tall, curved),
// built in the model's own coordinates and parented to the wall, so it moves and turns with it.
function makeGlooCollider(parent) {
  const A = 1.5, B = 1.0, D = 0.12, R = 2.4, E1 = 0.40, E2 = 0.45, NT = 8, NP = 16;
  const sp = (w, m) => Math.sign(w) * Math.pow(Math.abs(w), m);
  const pos = [], idx = [];
  for (let i = 0; i <= NT; i++) {
    const th = -Math.PI / 2 + Math.PI * i / NT;
    const ct = Math.pow(Math.max(Math.cos(th), 0), E1), st = sp(Math.sin(th), E1);
    for (let j = 0; j < NP; j++) {
      const ph = -Math.PI + 2 * Math.PI * j / NP;
      const x = A * ct * sp(Math.cos(ph), E2), z = D * ct * sp(Math.sin(ph), E2);
      const y = Math.max(B * st + B - 0.10, 0);   // flat base on the ground
      const ang = x / R, r = R + z;
      pos.push(r * Math.sin(ang), y, r * Math.cos(ang) - R);
    }
  }
  for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) {
    const a = i * NP + j, b = i * NP + (j + 1) % NP, c = (i + 1) * NP + j, d = (i + 1) * NP + (j + 1) % NP;
    idx.push(a, c, b, b, c, d);
  }
  const mesh = new Mesh("gloo_collider", scene);
  const vd = new VertexData();
  vd.positions = pos; vd.indices = idx;
  vd.applyToMesh(mesh);
  mesh.parent = parent;
  mesh.isVisible = false;
  mesh.isPickable = false;
  return mesh;
}

// the world matrix of a wall: model transform, centre the base, scale to GLOO_WALL_HEIGHT, turn, move
function glooMatrix(tpl, x, y, z, yaw) {
  return tpl.W
    .multiply(Matrix.Translation(-tpl.cx, -tpl.baseY, -tpl.cz))
    .multiply(Matrix.Scaling(tpl.scale, tpl.scale, tpl.scale))
    .multiply(Matrix.RotationY(yaw))
    .multiply(Matrix.Translation(x, y, z));
}
// tells the GPU that the wall matrices changed
function glooThinUpdate(tpl) {
  if (!tpl.thin) return;
  tpl.thin.thinInstanceCount = glooIds.length;
  tpl.thin.thinInstanceBufferUpdated("matrix");
  if (glooIds.length) tpl.thin.thinInstanceRefreshBoundingInfo(false);   // so the walls are never culled by mistake
}

async function addGlooWall(m) {
  if (!scene || glooWalls.has(m.id)) return;
  // is this the server confirming a wall I already showed? Then keep that wall and just give it the server's id
  // loose match: the server may round the numbers a little, so an exact match would never be found
  const pi = glooPending.findIndex(p => Math.hypot(p.x - m.x, p.z - m.z) < 0.5 && Math.abs(Math.atan2(Math.sin(p.f - m.f), Math.cos(p.f - m.f))) < 0.1);
  if (pi >= 0) {
    const p = glooPending.splice(pi, 1)[0];
    const w = glooWalls.get(p.tmp);
    if (w) {
      glooWalls.delete(p.tmp);
      glooIds[w.idx] = m.id;                              // same slot, now under the server's id
      clearTimeout(w.timer);
      w.timer = setTimeout(() => removeGlooWall(m.id), (m.life > 0 ? m.life : C.GLOO_WALL_LIFETIME * 1000) + 500);
      glooWalls.set(m.id, w);
      return;
    }
  }
  glooWalls.set(m.id, null);   // reserve the id so a repeat message can't build it twice
  const tpl = await loadGlooTemplate();
  if (!tpl || !glooWalls.has(m.id)) { glooWalls.delete(m.id); return; }   // failed, or removed while loading

  const yaw = m.f + C.GLOO_WALL_YAW_OFFSET;               // wall faces the way Dario faces

  // the look: one more thin instance (no new mesh, no new draw call)
  const idx = glooIds.length;
  if (tpl.thin) {
    if (idx >= tpl.cap) {                                  // buffer full: make it twice as big
      const bigger = new Float32Array(tpl.cap * 2 * 16);
      bigger.set(tpl.buf);
      tpl.buf = bigger; tpl.cap *= 2;
      tpl.thin.thinInstanceSetBuffer("matrix", tpl.buf, 16, false);
    }
    glooMatrix(tpl, m.x, m.y, m.z, yaw).copyToArray(tpl.buf, idx * 16);
  }
  glooIds.push(m.id);
  glooThinUpdate(tpl);

  // collision uses a small hidden copy (256 triangles), not the visual wall
  const holder = new TransformNode("gloo_" + m.id, scene);
  holder.position.set(m.x, m.y, m.z);
  holder.rotation.y = yaw;
  holder.scaling.setAll(tpl.scale);
  const collider = makeGlooCollider(holder);
  collider.position.set(-tpl.cx, -tpl.baseY, -tpl.cz);     // base centre sits on the holder
  updateTree(holder);
  const col = Physics.addStaticMap([collider]);            // solid: nobody walks through it
  holder.freezeWorldMatrix(); collider.freezeWorldMatrix();   // walls never move: saves work every frame
  const timer = setTimeout(() => removeGlooWall(m.id), (m.life > 0 ? m.life : C.GLOO_WALL_LIFETIME * 1000) + 500);
  glooWalls.set(m.id, { idx, holder, col, timer, x: m.x, z: m.z });
}

function removeGlooWall(id) {
  const w = glooWalls.get(id);
  glooWalls.delete(id);
  if (!w) return;
  clearTimeout(w.timer);
  try { Physics.removeStaticMap(w.col); } catch (e) {}
  w.holder.dispose(false, false);   // the hidden collider only. false = never free materials (walls share one)
  // thin instance: the last wall's matrix moves into the freed slot, then the count goes down by one
  const last = glooIds.length - 1, i = w.idx;
  if (i !== last) {
    glooTpl.buf.copyWithin(i * 16, last * 16, last * 16 + 16);
    const lastId = glooIds[last];
    glooIds[i] = lastId;
    const lw = glooWalls.get(lastId);
    if (lw) lw.idx = i;
  }
  glooIds.pop();
  glooThinUpdate(glooTpl);
}

function clearGlooWalls() {
  for (const id of [...glooWalls.keys()]) removeGlooWall(id);
}

// ---------------------------------------------------------------
//  KIAA'S CLONE SHIFT (the clones themselves are in clone.js)
// ---------------------------------------------------------------
function groundUnder(x, y, z) {
  const d = Physics.raycast(x, y + 2, z, 0, -1, 0, 8);
  return d >= 0 ? y + 2 - d : y;
}
// where a player stands on your screen, for the drain ropes
const DRAIN_BELOW_HEAD = 0.35;   // metres under the head bone = chest. Raise/lower to move the attach point
function drainPos(id) {
  const ch = id === myId ? Player.getLocal() : others[id];
  const head = ch && ch.charNodes ? ch.charNodes["head"] : null;
  if (head) {
    const hp = head.getAbsolutePosition();
    return { x: hp.x, y: hp.y - DRAIN_BELOW_HEAD, z: hp.z };
  }
  const g = id === myId ? Player.group : (others[id] && others[id].group);
  return g ? { x: g.position.x, y: g.position.y + 1.1, z: g.position.z } : null;
}
const cloneCtx = {
  get myId() { return myId; },
  get isKiaa() { return window.selectedCharacter === "kiaa"; },
  getChar: id => id === myId ? Player.getLocal() : others[id],
  grounded: id => id === myId ? grounded : otherNet[id]?.grounded !== false,
  groundY: groundUnder,
  nameTag: id => nameTags[id]?.plane
};
const showCloneButton = makeCloneButton(i => {
  if (dead || socket.readyState !== WebSocket.OPEN) return;
  const blocked = (a, b) => {   // is there a wall between her and that clone?
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, len = Math.hypot(dx, dy, dz);
    if (len < 0.1) return false;
    const hit = Physics.raycast(a.x, a.y + 1.2, a.z, dx / len, dy / len, dz / len, len);
    return hit >= 0 && hit < len;
  };
  const teleport = (x, y, z) => {
    Physics.teleport(x, y, z);
    Player.group.position.set(x, y, z);
    vy = 0;
    socket.send(JSON.stringify({ type: "clone_swap", i }));   // sent before her next position, so everyone stays in step
  };
  if (!swapClone(i, myId, Player.group.position, blocked, teleport)) window.HUD?.toast("CAN'T SWAP THERE");
});
window.addEventListener("skill-state", e => showCloneButton(window.selectedCharacter === "kiaa" && e.detail.state === "active"));