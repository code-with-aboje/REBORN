// src/leaderboard.js
// The HIGH SCORES board of Planet Doom, PRINTED ON THE SKY (same trick as the "bluey" cloud name in sky.js).
// - One flat screen hangs in a fixed direction of the sky and follows the camera (infiniteDistance), so it never
//   gets closer or further: every player sees it from anywhere, however they move, like the sun or the moon.
// - Built by doom.js (so it only exists in Planet Doom and is removed when she leaves).
// - Server sends { type:"leaderboard", n, top:[{id,name,score}, ...] } (see server.js).
//   game.js passes it on with onLeaderboard(msg, myId). Rows slide into their new rank,
//   scores count up, and a row flashes when its score goes up.
// - Lightweight: 1 plane with ONE canvas texture that is only redrawn while something moves.
//   It uses a tiny unlit shader, so the Doom lights and fog can't make it dim.
// - The game uses useRightHandedSystem = true, so the picture is mirrored once (FLIP) to read correctly from inside the sky.
import { Effect, ShaderMaterial, MeshBuilder, TransformNode, DynamicTexture, Texture, Constants, Vector3 } from "@babylonjs/core";

// ---- numbers you can change ----
const AZIMUTH = 0;           // which way to look to see it. 0 = directly OPPOSITE the "bluey" name (NAME_AZIMUTH = 180 in sky.js). Use 90 or 270 for the sides
const ELEVATION = 28;        // degrees above the horizon
const BOARD_W = 560;         // size in the sky (bigger = larger board). Always 2 : 1
const BOARD_H = BOARD_W / 2;
const DIST = 800;            // distance of the board dome (must stay under the sky dome radius of 1400)
const FLOAT = 4;             // gentle up and down float (0 = still)
const BG_ALPHA = 0.7;        // 1 = solid black board, lower = more of the sky shows through behind it
const TEX_W = 1024;          // texture sharpness (keep 2 : 1). 2048 x 1024 is crisp, 1024 x 512 is lighter on phones
const TEX_H = TEX_W / 2;
const BRIGHT = 1.2;          // 1 = texture as drawn, higher = brighter
const FLIP = true;           // mirror the picture when the game is right-handed. If the words look backwards, set false
const ROWS = 10;             // top 10 (5 on the left, 5 on the right)
const SLIDE_SPEED = 9;       // how fast rows slide into their new rank
const COUNT_SPEED = 8;       // how fast scores count up
const REDRAW_FPS = 10;       // texture redraws per second while something is moving
// --------------------------------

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
void main(){ vec4 c = texture2D(tex, vUV); gl_FragColor = vec4(c.rgb * bright, c.a); }`;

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
  bg.addColorStop(0, "rgba(11,13,18," + BG_ALPHA + ")"); bg.addColorStop(1, "rgba(6,7,10," + BG_ALPHA + ")");
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);   // (the canvas is cleared first, so the sky shows through)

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
  ctx.font = "800 " + Math.round(78 * u) + "px " + FONT;
  ctx.fillText("HIGH SCORES", W / 2, (L.headTop + L.headH / 2 + 2) * u);
  ctx.restore();
  ctx.fillStyle = "#c3c9d6"; ctx.font = "700 " + Math.round(32 * u) + "px " + FONT;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("PLAYERS IN DOOM: " + (st.n || 0), W / 2, L.subY * u);

  // empty slots (always there, rows slide over them)
  for (let i = 0; i < ROWS; i++) {
    const s = slot(i);
    ctx.fillStyle = "#0a0c10"; rr(ctx, s.x, s.y, colW, rowH, 6 * u); ctx.fill();
    ctx.strokeStyle = "#20232b"; ctx.lineWidth = 2 * u; rr(ctx, s.x, s.y, colW, rowH, 6 * u); ctx.stroke();
    ctx.fillStyle = "#2a2e38"; ctx.font = "700 " + Math.round(44 * u) + "px " + FONT;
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
    const tile = 90 * u, tx = x0 + 14 * u, ty = y + (rowH - tile) / 2;
    ctx.fillStyle = gold ? "#ffc414" : rank === 1 ? "#b4bac8" : rank === 2 ? "#c48a60" : "#3d414c";
    rr(ctx, tx, ty, tile, tile, 6 * u); ctx.fill();
    if (gold) { ctx.fillStyle = "#2a1c00"; crown(ctx, tx + tile / 2, ty + tile / 2, 2.0 * u); }
    else {
      ctx.fillStyle = rank <= 2 ? "#14161c" : "#e6e9f0";
      ctx.font = "800 " + Math.round(54 * u) + "px " + FONT; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(rank + 1), tx + tile / 2, ty + tile / 2 + 1 * u);
    }

    // score (right) and name (left, shrinks to fit)
    const score = Math.round(r.disp).toLocaleString("en-US");
    ctx.textBaseline = "middle";
    ctx.textAlign = "right"; ctx.fillStyle = gold ? "#ffd44d" : "#f2f4f8";
    ctx.font = "700 " + Math.round((gold ? 58 : 54) * u) + "px " + FONT;
    ctx.fillText(score, x0 + colW - 20 * u, y + rowH / 2 + 1 * u);
    const scoreW = ctx.measureText(score).width;
    const nameX = tx + tile + 20 * u, maxName = x0 + colW - 20 * u - scoreW - 18 * u - nameX;
    let size = (gold ? 60 : 54) * u;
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

// ---------- the sky board ----------
export function createLeaderboard(scene) {
  Effect.ShadersStore.lbFaceVertexShader = FACE_VERT;
  Effect.ShadersStore.lbFaceFragmentShader = FACE_FRAG;

  const root = new TransformNode("lbRoot", scene);

  // one canvas for the board
  const tex = new DynamicTexture("lbTex", { width: TEX_W, height: TEX_H }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
  tex.anisotropicFilteringLevel = 8;
  tex.hasAlpha = true;
  const matScreen = new ShaderMaterial("lbFace", scene, "lbFace", {
    attributes: ["position", "uv"], uniforms: ["worldViewProjection", "bright"], samplers: ["tex"], needAlphaBlending: true
  });
  matScreen.setTexture("tex", tex);
  matScreen.setFloat("bright", BRIGHT);
  matScreen.backFaceCulling = false;
  matScreen.disableDepthWrite = true;
  matScreen.alphaMode = Constants.ALPHA_COMBINE;
  matScreen.fogEnabled = false;

  // one flat plane in the sky, placed exactly like the cloud name in sky.js
  const plane = MeshBuilder.CreatePlane("lbSky", { width: BOARD_W, height: BOARD_H }, scene);
  plane.material = matScreen;
  plane.parent = null;
  plane.isPickable = false;
  plane.infiniteDistance = true;     // follows the camera, so it stays fixed in the sky
  plane.applyFog = false;
  const el = ELEVATION * Math.PI / 180, az = AZIMUTH * Math.PI / 180;
  const base = new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).scale(DIST);
  plane.position.copyFrom(base);
  plane.rotation.set(-el, az, 0);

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
    ctx2d.clearRect(0, 0, TEX_W, TEX_H);
    ctx2d.save();
    if (FLIP && scene.useRightHandedSystem) { ctx2d.translate(TEX_W, 0); ctx2d.scale(-1, 1); }
    drawFace(ctx2d, TEX_W, TEX_H, { rows: [...rows.values()], n, selfId, pulse });
    ctx2d.restore();
    tex.update();
  }

  let bob = 0;

  function update(dt, pp, cam) {
    dt = Math.min(dt, 0.1);
    bob += dt;
    plane.position.y = base.y + Math.sin(bob * 0.6) * FLOAT;   // gentle float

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
    plane.dispose();
    matScreen.dispose();
    tex.dispose();
    root.dispose();
  }

  const inst = { set, update, dispose, root };
  active = inst;
  if (latest) set(latest.msg.top || [], latest.msg.n || 0, latest.selfId);   // data that arrived before we existed
  redraw();
  return inst;
}