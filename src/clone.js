// KIAA: Clone Shift (what players see + the 4-part swap button). Put this file next to game.js
import { TransformNode, MeshBuilder, StandardMaterial, DynamicTexture, Color3, SceneLoader } from "@babylonjs/core";
import "@babylonjs/loaders/glTF";
import { CHARACTER_URL, PLAYER_HEIGHT } from "./config.js";

const FADE_IN = 0.5;      // seconds for a clone to appear
const FADE_OUT = 0.45;    // seconds for a clone to disappear
const SWAP_WAIT = 250;    // ms between two swaps

const sets = new Map();   // owner id -> { offs, dy, bodies, leaving }
const pool = new Map();   // owner id -> { source, bodies }: built clones kept hidden, ready for next time
let template = null, templateFor = null, lastSwap = 0;

function loadTemplate(scene) {
  if (templateFor === scene) return;
  templateFor = scene;
  template = null;
  SceneLoader.LoadAssetContainerAsync("", CHARACTER_URL, scene)
    .then(c => template = c)
    .catch(err => console.warn("clone model failed to load:", err));
}

// every node under a model, keyed by name, so a clone's bones can be matched to hers
function nodeMap(root) {
  const out = new Map(), seen = {};
  for (const n of root.getDescendants(false)) {
    if (!n.position) continue;
    seen[n.name] = (seen[n.name] || 0) + 1;
    out.set(n.name + "#" + seen[n.name], n);
  }
  return out;
}

// the small number above each clone (only Kiaa sees it)
function numberPlane(scene, n) {
  const tex = new DynamicTexture("cloneNum", 64, scene, true);
  tex.hasAlpha = true;
  tex.drawText(String(n), null, 48, "bold 48px sans-serif", "#ff7ab8", "transparent", true);
  const mat = new StandardMaterial("cloneNumMat", scene);
  mat.diffuseTexture = tex;
  mat.useAlphaFromDiffuseTexture = true;
  mat.emissiveColor = new Color3(1, 1, 1);
  mat.disableLighting = true;
  const p = MeshBuilder.CreatePlane("cloneNumPlane", { size: 0.5 }, scene);
  p.material = mat;
  p.billboardMode = 7;
  p.isPickable = false;
  return p;
}

// a light copy of the character: no animations of its own, it just copies her pose every frame
function makeBody(scene, source) {
  const copy = template.instantiateModelsToScene(n => n, false, { doNotInstantiate: true });
  copy.animationGroups.forEach(g => { g.stop(); g.dispose(); });
  const group = new TransformNode("clone", scene);
  const model = new TransformNode("cloneModel", scene);
  model.parent = group;
  model.scaling.copyFrom(source.model.scaling);
  for (const n of copy.rootNodes) n.parent = model;
  const mine = nodeMap(model), pairs = [];
  for (const [key, from] of nodeMap(source.model)) if (mine.has(key)) pairs.push([from, mine.get(key)]);
  const meshes = group.getChildMeshes();
  // FPS: every clone uses HER skeleton, so the bones are worked out once instead of 5 times
  const hers = new Map(source.model.getChildMeshes().filter(m => m.skeleton).map(m => [m.name, m.skeleton]));
  const spare = new Set();
  let needsPose = false;   // only true if some part of the model isn't skinned
  for (const m of meshes) {
    m.isPickable = false;
    const skel = m.skeleton && hers.get(m.name);
    if (skel) { spare.add(m.skeleton); m.skeleton = skel; }
    else if (m.getTotalVertices() > 0) needsPose = true;
    m.alwaysSelectAsActiveMesh = false;   // FPS: clones behind the camera aren't drawn
    if (m.skeleton) {                     // a roomy box so a moving clone doesn't vanish at the screen edge
      const b = m.getBoundingInfo().boundingBox, pad = b.extendSize.scale(0.6);
      m.getBoundingInfo().reConstruct(b.minimum.subtract(pad), b.maximum.add(pad), m.getWorldMatrix());
    }
  }
  spare.forEach(k => k.dispose());
  return { group, model, pairs: needsPose ? pairs : [], meshes, tag: null, tagFrom: null, num: null };
}

function copyPose(source, b) {
  b.model.position.copyFrom(source.model.position);
  for (const [from, to] of b.pairs) {
    to.position.copyFrom(from.position);
    to.scaling.copyFrom(from.scaling);
    if (from.rotationQuaternion) {
      if (to.rotationQuaternion) to.rotationQuaternion.copyFrom(from.rotationQuaternion);
      else to.rotationQuaternion = from.rotationQuaternion.clone();
    } else { to.rotationQuaternion = null; to.rotation.copyFrom(from.rotation); }
  }
}

function destroyBody(b) { b.tag?.dispose(); b.num?.dispose(false, true); b.group.dispose(); }

function hideBody(b) {
  b.group.setEnabled(false);
  b.tag?.setEnabled(false);
  b.num?.setEnabled(false);
}

function poolFor(id, source) {
  let p = pool.get(id);
  if (p && p.source !== source) { p.bodies.forEach(destroyBody); p = null; }
  if (!p) pool.set(id, p = { source, bodies: [] });
  return p;
}

// puts the clones away instead of destroying them, so the next activation costs nothing
function dropSet(id) {
  const c = sets.get(id);
  if (!c) return;
  const p = poolFor(id, c.source);
  c.bodies.forEach((b, i) => { if (b) { hideBody(b); p.bodies[i] = b; } });
  sets.delete(id);
}

function newBody(scene, source, i, own) {
  const b = makeBody(scene, source);
  if (own) b.num = numberPlane(scene, i + 1);
  b.k = 0;
  hideBody(b);
  return b;
}

// message from the server. `other` is that player's Character on your screen
export function onClones(scene, msg, other) {
  let c = sets.get(msg.id);
  if (!msg.offs.length) { if (c) c.leaving = true; return; }
  loadTemplate(scene);
  if (!c) sets.set(msg.id, c = { offs: msg.offs, dy: [0, 0, 0, 0], bodies: [], source: null, leaving: false });
  c.leaving = false;
  c.offs = msg.offs;
  if (msg.swap && other) {   // jump her straight to the new spot, a glide would give her away
    for (const v of [other.group.position, other.target]) if (v) { v.x += msg.swap[0]; v.z += msg.swap[1]; }
  }
}

// ctx = { myId, isKiaa, getChar(id), groundY(x, y, z), grounded(id), nameTag(id) }
export function tickClones(scene, dt, ctx) {
  loadTemplate(scene);
  let mayBuild = true;   // at most ONE clone is built per frame, so there is no big freeze

  // if you play Kiaa, your clones are built quietly before you ever press the skill
  const me = ctx.getChar(ctx.myId);
  if (ctx.isKiaa && template && me?.loaded && !sets.has(ctx.myId)) {
    const p = poolFor(ctx.myId, me), i = [0, 1, 2, 3].find(n => !p.bodies[n]);
    if (i !== undefined) { p.bodies[i] = newBody(scene, me, i, true); mayBuild = false; }
  }

  for (const [id, c] of sets) {
    const own = id === ctx.myId, source = ctx.getChar(id);
    if (!source) { c.bodies.forEach(b => b && destroyBody(b)); sets.delete(id); continue; }
    if (c.leaving && c.bodies.every(b => !b || b.k === 0)) { dropSet(id); continue; }
    if (!source.loaded || !template) continue;
    if (c.source !== source) { c.bodies.forEach(b => b && destroyBody(b)); c.bodies = []; c.source = source; }
    for (let i = 0; i < 4; i++) {
      if (c.bodies[i] || c.leaving) continue;
      const p = poolFor(id, source);
      let b = p.bodies[i];
      p.bodies[i] = null;
      if (!b) {
        if (!mayBuild) continue;
        b = newBody(scene, source, i, own);
        mayBuild = false;
      }
      b.k = 0;
      c.bodies[i] = b;
    }
    const p = source.group.position, shown = own || source.group.isEnabled();
    c.bodies.forEach((b, i) => {
      if (!b) return;
      b.k = Math.max(0, Math.min(1, b.k + (c.leaving ? -dt / FADE_OUT : dt / FADE_IN)));
      const v = b.k * b.k * (3 - 2 * b.k);   // soft start and soft finish
      const x = p.x + c.offs[i][0], z = p.z + c.offs[i][1];
      if (ctx.grounded(id)) c.dy[i] += (ctx.groundY(x, p.y, z) - p.y - c.dy[i]) * Math.min(1, dt * 15);
      b.group.position.set(x, p.y + c.dy[i], z);
      b.group.rotation.y = source.group.rotation.y;
      b.group.setEnabled(shown);
      copyPose(source, b);
      for (const m of b.meshes) m.visibility = v;
      if (b.num) { b.num.setEnabled(shown); b.num.visibility = v; }
      if (b.num) b.num.position.set(x, p.y + c.dy[i] + PLAYER_HEIGHT + 0.35, z);
      const tag = own ? null : ctx.nameTag(id);      // clones carry her name too
      if (tag) {
        if (b.tagFrom !== tag || b.tag?.isDisposed()) { b.tag?.dispose(); b.tag = tag.clone("cloneTag"); b.tagFrom = tag; }
        b.tag.position.set(tag.position.x + c.offs[i][0], tag.position.y + c.dy[i], tag.position.z + c.offs[i][1]);
        b.tag.setEnabled(shown);
        b.tag.visibility = v;
      }
    });
  }
}

// Kiaa trades places with clone i. Returns false if she can't
export function swapClone(i, myId, pos, blocked, teleport) {
  const c = sets.get(myId), now = performance.now();
  if (!c || c.leaving || now - lastSwap < SWAP_WAIT) return false;
  const [dx, dz] = c.offs[i], dy = c.dy[i];
  const to = { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz };
  if (blocked(pos, to)) return false;
  lastSwap = now;
  c.offs = c.offs.map(([x, z], k) => k === i ? [-dx, -dz] : [x - dx, z - dz]);
  c.dy = c.dy.map((v, k) => k === i ? -dy : v - dy);
  teleport(to.x, to.y + 0.05, to.z);
  return true;
}

// other players' clones, for the minimap
export function cloneDots(myId) {
  const out = [];
  for (const [id, c] of sets) if (id !== myId) for (const b of c.bodies)
    if (b?.group.isEnabled()) out.push({ x: b.group.position.x, z: b.group.position.z, color: "#ff3b3b" });
  return out;
}

export function clearClones() {
  for (const id of [...sets.keys()]) dropSet(id);
  for (const [id, p] of pool) { p.bodies.forEach(b => b && destroyBody(b)); pool.delete(id); }
}

// ---- the swap button: a circle cut into 4 parts, each with a person and a number ----
export function makeCloneButton(onPick) {
  const person = (x, y) => `<g transform="translate(${x} ${y})" fill="#fff"><circle cx="0" cy="-7" r="5"/><path d="M-9 11v-3a9 9 0 0 1 18 0v3z"/></g>`;
  const parts = [   // 1 top (front), 2 right, 3 bottom (back), 4 left
    { d: "M70 70L23.3 23.3A66 66 0 0 1 116.7 23.3Z", x: 70, y: 28 },
    { d: "M70 70L116.7 23.3A66 66 0 0 1 116.7 116.7Z", x: 108, y: 65 },
    { d: "M70 70L116.7 116.7A66 66 0 0 1 23.3 116.7Z", x: 70, y: 102 },
    { d: "M70 70L23.3 116.7A66 66 0 0 1 23.3 23.3Z", x: 32, y: 65 }
  ];
  const box = document.createElement("div");
  box.id = "btnClone";
    if (!document.getElementById("cloneBtnCss")) {
    const st = document.createElement("style");
    st.id = "cloneBtnCss";
    st.textContent = "#btnClone{position:fixed;right:16px;top:32%;width:140px;height:140px;z-index:50;display:none;touch-action:none;user-select:none;pointer-events:none}";
    document.head.appendChild(st);
    }
  box.innerHTML = '<svg viewBox="0 0 140 140" width="140" height="140">' + parts.map((p, i) =>
    `<g data-i="${i}" style="cursor:pointer;pointer-events:auto"><path d="${p.d}" fill="rgba(20,10,20,.65)" stroke="#ff7ab8" stroke-width="3"/>` +
    person(p.x, p.y) +
    `<text x="${p.x}" y="${p.y + 24}" fill="#ff7ab8" font-size="13" font-weight="bold" text-anchor="middle">${i + 1}</text></g>`
  ).join("") + "</svg>";
  box.querySelectorAll("g[data-i]").forEach(g => g.addEventListener("pointerdown", e => {
    if (document.body.classList.contains("hud-editing")) return;   // edit mode: let the HUD editor drag it
    e.preventDefault(); e.stopPropagation();
    const path = g.querySelector("path");
    path.setAttribute("fill", "rgba(255,122,184,.75)");
    setTimeout(() => path.setAttribute("fill", "rgba(20,10,20,.65)"), 150);
    onPick(Number(g.dataset.i));
  }));
  (document.getElementById("hud") || document.body).appendChild(box);
  // shows while the skill is on, and always for Kiaa in HUD edit mode so it can be moved
  let active = false;
  const refresh = () => {
    const editing = document.body.classList.contains("hud-editing") && window.selectedCharacter === "kiaa";
    box.style.display = active || editing ? "block" : "none";
    box.style.pointerEvents = editing ? "auto" : "none";   // in edit mode the whole circle can be grabbed
  };
  new MutationObserver(refresh).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  window.addEventListener("profile-ready", refresh);
  return show => { active = show; refresh(); };
}