// src/leaderboard.js
// The HIGH SCORES screen of Planet Doom: a big wide TV floating in the sky showing the Top 10.
// - Built by doom.js (so it only exists in Planet Doom and is removed when she leaves).
// - It hangs high in the sky, TV_DIST metres in front of where the camera looks, and it always
//   faces her. When she turns, it swings round with her (a little smoothed), so it is never left behind.
// - Server sends { type:"leaderboard", n, top:[{id,name,score}, ...] } (see server.js).
//   game.js passes it on with onLeaderboard(msg, myId). Rows slide into their new rank,
//   scores count up, and a row flashes when its score goes up.
// - Lightweight: 1 screen + a few boxes, 1 canvas texture that is only redrawn while something moves.
//   The screen uses a tiny unlit shader, so the Doom lights and fog can't make it dim.
// - The game uses useRightHandedSystem = true. The screen is turned so that its READABLE side faces her.
import { Effect, ShaderMaterial, MeshBuilder, TransformNode, DynamicTexture, Texture, Color3 } from "@babylonjs/core";

// ---- numbers you can change ----
const TV_W = 20;             // screen width (metres). Longer = more like a TV
const TV_H = 10;             // screen height (metres)
const TV_DIST = 55;          // how far in front of her it hangs (metres)
const TV_Y = 24;             // height of the middle of the screen above the ground (metres). Higher = more "in the sky"
const TURN_SPEED = 6;        // how fast it swings round when she turns (higher = sticks closer to the view)
const PX_PER_M = 80;         // texture sharpness. 80 = 1600x800. Use 64 for a lighter texture
const BRIGHT = 1.2;          // 1 = texture as drawn, higher = brighter
const ROWS = 10;             // top 10 (5 on the left, 5 on the right)
const GROUND_Y = 0;          // keep the same as GROUND_Y in doom.js
const SLIDE_SPEED = 9;       // how fast rows slide into their new rank
const COUNT_SPEED = 8;       // how fast scores count up
const REDRAW_FPS = 30;       // texture redraws per second while something is moving
// --------------------------------

const TEX_W = Math.round(TV_W * PX_PER_M);
const TEX_H = Math.round(TV_H * PX_PER_M);

// layout inside the texture (pixels for a 800 high texture. Everything scales with `u`)
const L = { margin: 40, colGap: 32, headTop: 28, headH: 90, subY: 144, rowsTop: 176, rowH: 108, rowGap: 12 };
const PER_COL = ROWS / 2;

// ---------- shaders ----------
const FACE_VERT = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vUV;
void main(){ vUV = uv; gl_Position = worldViewProjection * vec4(position, 1.0); }`;
const FACE_FRAG = `
precision highp float;
varying vec2 vUV;
uniform sampler2D tex;
uniform float bright;
void main(){ gl_FragColor = vec4(texture2D(tex, vUV).rgb * bright, 1.0); }`;
const SOLID_VERT = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
void main(){ gl_Position = worldViewProjection * vec4(position, 1.0); }`;
const SOLID_FRAG = `
precision highp float;
uniform vec3 color;
void main(){ gl_FragColor = vec4(color, 1.0); }`;

// ---------- drawing the screen ----------
function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function crown(ctx, cx, cy, s) {
  ctx.beginPath();
  const p = [[-16, 11], [-16, -6], [-8, 2], [0, -13], [8, 2], [16, -6], [16, 11]];
  p.forEach(([x, y], i) => (i ? ctx.lineTo(cx + x * s, cy + y * s) : ctx.moveTo(cx + x * s, cy + y * s)));
  ctx.closePath();
  ctx.fill();
}

const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

// st = { rows:[{name,disp,y,alpha,flash,id}], n, selfId, pulse }
export function drawFace(ctx, W, H, st) {
  const u = H / 800;                        // everything is laid out for 800 high
  const m = L.margin * u, gapC = L.colGap * u;
  const colW = (W - 2 * m - gapC) / 2;      // width of one column of 5 rows
  const step = (L.rowH + L.rowGap) * u, rowH = L.rowH * u, top = L.rowsTop * u;
  const fullW = W - 2 * m;

  // where a (possibly sliding) rank position y lands: ranks 1-5 left column, 6-10 right column
  const slot = (yv) => {
    const c = yv < PER_COL - 0.5 ? 0 : 1;
    return { x: m + c * (colW + gapC), y: top + (c ? yv - PER_COL : yv) * step };
  };

  // background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#0b0d12"); bg.addColorStop(1, "#06070a");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  // white glowing frame
  ctx.save();
  ctx.shadowColor = "rgba(255,255,255,0.9)"; ctx.shadowBlur = 22 * u;
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 8 * u;
  rr(ctx, 10 * u, 10 * u, W - 20 * u, H - 20 * u, 8 * u); ctx.stroke();
  ctx.restore();

  // header
  const pulse = st.pulse || 0;
  ctx.fillStyle = "#12151c"; rr(ctx, m, L.headTop * u, fullW, L.headH * u, 8 * u); ctx.fill();
  ctx.lineWidth = 2 * u;
  ctx.strokeStyle = pulse > 0 ? "rgba(255,196,20," + (0.35 + 0.65 * pulse) + ")" : "#4a4f5c";
  rr(ctx, m, L.headTop * u, fullW, L.headH * u, 8 * u); ctx.stroke();
  ctx.save();
  if (pulse > 0) { ctx.shadowColor = "#ffc414"; ctx.shadowBlur = 24 * u * pulse; }
  ctx.fillStyle = "#ffffff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.font = "800 " + Math.round(62 * u) + "px " + FONT;
  ctx.fillText("HIGH SCORES", W / 2, (L.headTop + L.headH / 2 + 2) * u);
  ctx.restore();
  ctx.fillStyle = "#c3c9d6"; ctx.font = "600 " + Math.round(26 * u) + "px " + FONT;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("PLAYERS IN DOOM: " + (st.n || 0), W / 2, L.subY * u);

  // empty slots (always there, rows slide over them)
  for (let i = 0; i < ROWS; i++) {
    const s = slot(i);
    ctx.fillStyle = "#0a0c10"; rr(ctx, s.x, s.y, colW, rowH, 6 * u); ctx.fill();
    ctx.strokeStyle = "#20232b"; ctx.lineWidth = 2 * u; rr(ctx, s.x, s.y, colW, rowH, 6 * u); ctx.stroke();
    ctx.fillStyle = "#2a2e38"; ctx.font = "700 " + Math.round(38 * u) + "px " + FONT;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(i + 1), s.x + 50 * u, s.y + rowH / 2 + 1 * u);
  }

  // the moving rows (clipped to the two lists, so sliding rows never leave the board)
  ctx.save();
  ctx.beginPath();
  for (let c = 0; c < 2; c++) ctx.rect(m + c * (colW + gapC) - 8 * u, top - 6 * u, colW + 16 * u, PER_COL * step + 2 * u);
  ctx.clip();
  const rows = st.rows.slice().sort((a, b) => b.y - a.y);   // higher ranks are drawn last (on top)
  for (const r of rows) {
    const rank = Math.max(0, Math.min(ROWS - 1, Math.round(r.y)));
    const s = slot(r.y), x0 = s.x, y = s.y;
    const gold = rank === 0, me = r.id === st.selfId;
    ctx.globalAlpha = Math.max(0, Math.min(1, r.alpha));

    // plate
    ctx.save();
    if (gold) {
      const g = ctx.createLinearGradient(x0, 0, x0 + colW, 0);
      g.addColorStop(0, "#3d2b00"); g.addColorStop(1, "#5e4400");
      ctx.fillStyle = g;
      ctx.shadowColor = "#ffb800"; ctx.shadowBlur = (16 + 14 * pulse) * u;
      ctx.strokeStyle = "#ffc414"; ctx.lineWidth = 4 * u;
    } else {
      ctx.fillStyle = "#0f1218";
      ctx.strokeStyle = me ? "#5fd4ff" : "#3a3f4b"; ctx.lineWidth = (me ? 3 : 2) * u;
    }
    rr(ctx, x0, y, colW, rowH, 6 * u); ctx.fill(); ctx.stroke();
    ctx.restore();

    // rank tile
    const tile = 82 * u, tx = x0 + 14 * u, ty = y + (rowH - tile) / 2;
    ctx.fillStyle = gold ? "#ffc414" : rank === 1 ? "#b4bac8" : rank === 2 ? "#c48a60" : "#3d414c";
    rr(ctx, tx, ty, tile, tile, 6 * u); ctx.fill();
    if (gold) { ctx.fillStyle = "#2a1c00"; crown(ctx, tx + tile / 2, ty + tile / 2, 1.8 * u); }
    else {
      ctx.fillStyle = rank <= 2 ? "#14161c" : "#e6e9f0";
      ctx.font = "800 " + Math.round(46 * u) + "px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(rank + 1), tx + tile / 2, ty + tile / 2 + 1 * u);
    }

    // score (right) and name (left, shrinks to fit)
    const score = Math.round(r.disp).toLocaleString("en-US");
    ctx.textBaseline = "middle";
    ctx.textAlign = "right"; ctx.fillStyle = gold ? "#ffd44d" : "#f2f4f8";
    ctx.font = "700 " + Math.round((gold ? 48 : 44) * u) + "px " + FONT;
    ctx.fillText(score, x0 + colW - 20 * u, y + rowH / 2 + 1 * u);
    const scoreW = ctx.measureText(score).width;
    const nameX = tx + tile + 22 * u, maxName = x0 + colW - 20 * u - scoreW - 18 * u - nameX;
    let size = (gold ? 52 : 46) * u;
    ctx.textAlign = "left"; ctx.fillStyle = gold ? "#fff1b8" : me ? "#8fe3ff" : "#ffffff";
    ctx.font = "800 " + Math.round(size) + "px " + FONT;
    const name = String(r.name || "PLAYER").toUpperCase();
    const w0 = ctx.measureText(name).width;
    if (w0 > maxName) { size = Math.max(size * (maxName / w0) * 0.96, 20 * u); ctx.font = "800 " + Math.round(size) + "px " + FONT; }
    let shown = name;
    while (shown.length > 1 && ctx.measureText(shown).width > maxName) shown = shown.slice(0, -1);
    if (shown !== name) shown = shown.slice(0, -1) + "\u2026";
    ctx.fillText(shown, nameX, y + rowH / 2 + 1 * u);

    // white flash when the score just went up
    if (r.flash > 0) {
      ctx.fillStyle = "rgba(255,255,255," + (0.28 * r.flash) + ")";
      rr(ctx, x0, y, colW, rowH, 6 * u); ctx.fill();
    }
  }
  ctx.restore();
}

// ---------- the latest message from the server (so it shows at once when the screen is built) ----------
let active = null;     // the screen that exists right now (only one)
let latest = null;     // { msg, selfId }

export function onLeaderboard(msg, selfId) {
  latest = { msg, selfId };
  if (active) active.set(msg.top || [], msg.n || 0, selfId);
}

// ---------- the TV ----------
export function createLeaderboard(scene) {
  Effect.ShadersStore.lbFaceVertexShader = FACE_VERT;
  Effect.ShadersStore.lbFaceFragmentShader = FACE_FRAG;
  Effect.ShadersStore.lbSolidVertexShader = SOLID_VERT;
  Effect.ShadersStore.lbSolidFragmentShader = SOLID_FRAG;

  const root = new TransformNode("lbRoot", scene);
  const owned = [];     // everything we must dispose
  const mk = (m) => { m.isPickable = false; owned.push(m); return m; };

  const solid = (name, r, g, b) => {
    const mat = new ShaderMaterial(name, scene, "lbSolid", { attributes: ["position"], uniforms: ["worldViewProjection", "color"] });
    mat.setColor3("color", new Color3(r, g, b));
    mat.backFaceCulling = false;
    return mat;
  };
  const matWhite = solid("lbWhite", 1, 1, 1);
  const matDark = solid("lbDark", 0.03, 0.035, 0.045);

  // one canvas for the screen
  const tex = new DynamicTexture("lbTex", { width: TEX_W, height: TEX_H }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
  tex.anisotropicFilteringLevel = 4;
  const matScreen = new ShaderMaterial("lbFace", scene, "lbFace", { attributes: ["position", "uv"], uniforms: ["worldViewProjection", "bright"], samplers: ["tex"] });
  matScreen.setTexture("tex", tex);
  matScreen.setFloat("bright", BRIGHT);
  matScreen.backFaceCulling = false;     // the readable side is chosen by how we turn the screen (see update)

  // The screen. Its readable side is local +z (we turn it to face her in update).
  // Everything is built around the middle of the screen, so root.position = middle of the TV.
  const screen = mk(MeshBuilder.CreatePlane("lbScreen", { width: TV_W, height: TV_H }, scene));
  screen.material = matScreen; screen.parent = root;

  // thin TV body behind the screen + a white outline around it
  const body = mk(MeshBuilder.CreateBox("lbBody", { width: TV_W + 0.5, height: TV_H + 0.5, depth: 0.4 }, scene));
  body.position.set(0, 0, -0.22); body.material = matDark; body.parent = root;
  const outline = mk(MeshBuilder.CreateBox("lbOutline", { width: TV_W + 0.8, height: TV_H + 0.8, depth: 0.1 }, scene));
  outline.position.set(0, 0, -0.3); outline.material = matWhite; outline.parent = root;

  // ---- the data and its animation ----
  const rows = new Map();        // id -> { id, name, score, disp, y, target, alpha, flash, leaving }
  let n = 0, selfId = null, topId = null, pulse = 0;
  let first = true, needsDraw = true, acc = 1;
  const ctx2d = tex.getContext();

  function set(entries, count, me) {
    const seen = new Set();
    entries.slice(0, ROWS).forEach((e, i) => {
      seen.add(e.id);
      let r = rows.get(e.id);
      if (!r) {
        r = { id: e.id, name: e.name, score: e.score, disp: e.score, target: i,
              y: first ? i : ROWS + 0.6, alpha: first ? 1 : 0, flash: first ? 0 : 1, leaving: false };
        rows.set(e.id, r);
      } else {
        if (e.score > r.score) r.flash = 1;
        r.score = e.score; r.name = e.name; r.target = i; r.leaving = false;
      }
    });
    for (const r of rows.values()) if (!seen.has(r.id)) { r.leaving = true; r.target = ROWS + 0.6; }
    const newTop = entries.length ? entries[0].id : null;
    if (!first && newTop !== null && newTop !== topId) pulse = 1;     // somebody took first place
    topId = newTop;
    n = count; selfId = me; first = false; needsDraw = true;
  }

  function redraw() {
    drawFace(ctx2d, TEX_W, TEX_H, { rows: [...rows.values()], n, selfId, pulse });
    tex.update();
  }

  let placed = false, ang = 0;     // ang = the direction (compass angle) the TV hangs in, around her
  function update(dt, pp, cam) {
    dt = Math.min(dt, 0.1);

    // where is she looking? (flat direction of the camera)
    let target = ang;
    if (cam && cam.getForwardRay) {
      const d = cam.getForwardRay(1).direction;
      if (Math.hypot(d.x, d.z) > 0.2) target = Math.atan2(d.x, d.z);
    }
    if (!placed) { ang = target; placed = true; }
    else {
      let diff = target - ang;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));          // shortest way round
      ang += diff * (1 - Math.exp(-dt * TURN_SPEED));
    }

    // hang it high in the sky in that direction, and turn it so the readable side faces her
    root.position.set(pp.x + Math.sin(ang) * TV_DIST, GROUND_Y + TV_Y, pp.z + Math.cos(ang) * TV_DIST);
    root.rotation.y = ang + Math.PI;

    // rows slide, fade, count up; flashes fade
    const ks = 1 - Math.exp(-dt * SLIDE_SPEED), ka = 1 - Math.exp(-dt * 7), kc = 1 - Math.exp(-dt * COUNT_SPEED);
    for (const r of rows.values()) {
      if (r.y !== r.target) { r.y += (r.target - r.y) * ks; if (Math.abs(r.y - r.target) < 0.003) r.y = r.target; needsDraw = true; }
      const ta = r.leaving ? 0 : 1;
      if (r.alpha !== ta) { r.alpha += (ta - r.alpha) * ka; if (Math.abs(r.alpha - ta) < 0.01) r.alpha = ta; needsDraw = true; }
      if (r.disp !== r.score) { r.disp += (r.score - r.disp) * kc; if (Math.abs(r.score - r.disp) < 0.6) r.disp = r.score; needsDraw = true; }
      if (r.flash > 0) { r.flash = Math.max(0, r.flash - dt / 0.9); needsDraw = true; }
      if (r.leaving && r.alpha === 0) rows.delete(r.id);
    }
    if (pulse > 0) { pulse = Math.max(0, pulse - dt / 1.4); needsDraw = true; }

    // redraw the texture (at most REDRAW_FPS times a second, and only if something changed)
    acc += dt;
    if (needsDraw && acc >= 1 / REDRAW_FPS) { acc = 0; needsDraw = false; redraw(); }
  }

  function dispose() {
    if (active === inst) active = null;
    latest = null;
    owned.forEach(m => m.dispose());
    [matWhite, matDark, matScreen].forEach(m => m.dispose());
    tex.dispose();
    root.dispose();
  }

  const inst = { set, update, dispose, root };
  active = inst;
  if (latest) set(latest.msg.top || [], latest.msg.n || 0, latest.selfId);   // data that arrived before we existed
  redraw();
  return inst;
}