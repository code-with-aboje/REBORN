// src/minimap.js
// 2D top-down minimap (Free Fire style) in the battle HUD's #mapView box.
// Green wireframe look: contour lines + grid. North is up. Your arrow moves on the map
// and turns with your camera. Other players show as dots.
//
//   initMiniMap();                                  once, after the game is created
//   updateMiniMap(x, z, headingRadians, dots);      every frame, dots = [{ x, z, color }]
//   setMapWorld(minX, minZ, size);                  optional: tell it where your world is
//   setMapHeight((x, z) => 0..1);                   optional: use your REAL ground height
//
// (same calls as the old minimap.js, so game.js does not change)

// ---------- settings ----------
const WORLD = { minX: -750, minZ: -750, size: 1500 };   // metres. 1500 x 1500 centred on 0,0
const VIEW = 260;         // metres visible across the box. Set = WORLD.size to see the whole map
const CELL = 5;           // contour detail in metres (bigger = faster)
const GRID = 50;          // grid line every N metres
const FPS = 30;
const LEVELS = [0.22, 0.32, 0.42, 0.52, 0.62, 0.72, 0.82];   // contour heights (0..1)
const LINE = [140, 255, 46];                                  // wire colour
const BG = "#010802";

let host = null, cv = null, ctx = null;
let W = 0, H = 0, dpr = 1, last = 0;
let field = null, N = 0;
let heightFn = fakeTerrain;
const SEED = 11;

// ---------- placeholder terrain (replace with setMapHeight) ----------
function hash(ix, iz) {
  let n = (ix * 374761393 + iz * 668265263 + SEED * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177 | 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}
const smooth = t => t * t * (3 - 2 * t);
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = smooth(x - ix), fz = smooth(z - iz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}
function fakeTerrain(x, z) {
  let h = 0, amp = 1, f = 0.006, sum = 0;
  for (let o = 0; o < 4; o++) {
    const n = 1 - Math.abs(vnoise(x * f, z * f) * 2 - 1);
    h += n * n * amp; sum += amp; amp *= 0.5; f *= 2.1;
  }
  return h / sum;
}

// ---------- height field (built once) ----------
function build() {
  N = Math.floor(WORLD.size / CELL) + 1;
  field = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++)
      field[j * N + i] = heightFn(WORLD.minX + i * CELL, WORLD.minZ + j * CELL);
}

export function setMapWorld(minX, minZ, size) {
  WORLD.minX = minX; WORLD.minZ = minZ; WORLD.size = size;
  if (host) build();
}
export function setMapHeight(fn) {
  heightFn = fn || fakeTerrain;
  if (host) build();
}

// ---------- setup ----------
export function initMiniMap() {
  host = document.getElementById("mapView");
  if (!host) { console.warn("minimap: #mapView not found"); return; }
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  host.style.background = BG;

  cv = document.createElement("canvas");
  cv.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;display:block;pointer-events:none;";
  host.insertBefore(cv, host.firstChild);
  ctx = cv.getContext("2d");
  build();

  if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
  window.addEventListener("resize", resize);
  resize();
}

function resize() {
  if (!host) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = Math.max(1, host.clientWidth); H = Math.max(1, host.clientHeight);
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// ---------- contour lines (marching squares, only the part you can see) ----------
// edges: 0 top, 1 right, 2 bottom, 3 left. each case lists pairs of edges to join
const SEG = [[], [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2],
             [3, 2], [0, 2], [0, 1, 3, 2], [1, 2], [3, 1], [0, 1], [3, 0], []];
let ex = 0, ey = 0;
function edge(e, i, j, lv, a, b, c, d) {
  let t;
  if (e === 0) { t = (lv - a) / (b - a); ex = i + t; ey = j; }
  else if (e === 1) { t = (lv - b) / (c - b); ex = i + 1; ey = j + t; }
  else if (e === 2) { t = (lv - d) / (c - d); ex = i + t; ey = j + 1; }
  else { t = (lv - a) / (d - a); ex = i; ey = j + t; }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function draw(px, pz, heading, dots) {
  const s = W / VIEW, vw = VIEW, vh = H / s;
  const wMaxX = WORLD.minX + WORLD.size, wMaxZ = WORLD.minZ + WORLD.size;

  // the view follows you, but stops at the map edge (so the arrow drifts off-centre there)
  const cx = vw >= WORLD.size ? WORLD.minX + WORLD.size / 2 : clamp(px, WORLD.minX + vw / 2, wMaxX - vw / 2);
  const cz = vh >= WORLD.size ? WORLD.minZ + WORLD.size / 2 : clamp(pz, WORLD.minZ + vh / 2, wMaxZ - vh / 2);
  const x0 = cx - vw / 2, z0 = cz - vh / 2;
  const toX = x => (x - x0) * s, toY = z => (z - z0) * s;
  const rgb = LINE.join(",");

  ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);

  // grid
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(" + rgb + ",.10)";
  ctx.beginPath();
  const gzA = toY(Math.max(z0, WORLD.minZ)), gzB = toY(Math.min(z0 + vh, wMaxZ));
  for (let gx = Math.ceil(Math.max(x0, WORLD.minX) / GRID) * GRID; gx <= Math.min(x0 + vw, wMaxX); gx += GRID) {
    ctx.moveTo(toX(gx), gzA); ctx.lineTo(toX(gx), gzB);
  }
  const gxA = toX(Math.max(x0, WORLD.minX)), gxB = toX(Math.min(x0 + vw, wMaxX));
  for (let gz = Math.ceil(Math.max(z0, WORLD.minZ) / GRID) * GRID; gz <= Math.min(z0 + vh, wMaxZ); gz += GRID) {
    ctx.moveTo(gxA, toY(gz)); ctx.lineTo(gxB, toY(gz));
  }
  ctx.stroke();

  // contour lines, brighter on higher ground
  const i0 = clamp(Math.floor((x0 - WORLD.minX) / CELL), 0, N - 2);
  const i1 = clamp(Math.ceil((x0 + vw - WORLD.minX) / CELL), 0, N - 2);
  const j0 = clamp(Math.floor((z0 - WORLD.minZ) / CELL), 0, N - 2);
  const j1 = clamp(Math.ceil((z0 + vh - WORLD.minZ) / CELL), 0, N - 2);
  ctx.lineJoin = "round";
  for (let L = 0; L < LEVELS.length; L++) {
    const lv = LEVELS[L];
    ctx.strokeStyle = "rgba(" + rgb + "," + (0.3 + 0.65 * L / (LEVELS.length - 1)).toFixed(2) + ")";
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const a = field[j * N + i], b = field[j * N + i + 1];
        const c = field[(j + 1) * N + i + 1], d = field[(j + 1) * N + i];
        const k = (a > lv ? 1 : 0) | (b > lv ? 2 : 0) | (c > lv ? 4 : 0) | (d > lv ? 8 : 0);
        if (k === 0 || k === 15) continue;
        const sg = SEG[k];
        for (let q = 0; q < sg.length; q += 2) {
          edge(sg[q], i, j, lv, a, b, c, d);
          ctx.moveTo(toX(WORLD.minX + ex * CELL), toY(WORLD.minZ + ey * CELL));
          edge(sg[q + 1], i, j, lv, a, b, c, d);
          ctx.lineTo(toX(WORLD.minX + ex * CELL), toY(WORLD.minZ + ey * CELL));
        }
      }
    }
    ctx.stroke();
  }

  // map border
  ctx.strokeStyle = "rgba(" + rgb + ",.9)"; ctx.lineWidth = 2;
  ctx.strokeRect(toX(WORLD.minX), toY(WORLD.minZ), WORLD.size * s, WORLD.size * s);

  // other players
  if (dots && dots.length) {
    for (const d of dots) {
      const x = toX(d.x), y = toY(d.z);
      if (x < 2 || x > W - 2 || y < 2 || y > H - 2) continue;
      const c = d.color || "#ff3b3b";
      ctx.fillStyle = c; ctx.shadowColor = c; ctx.shadowBlur = 8;
      ctx.beginPath(); ctx.arc(x, y, 3.2, 0, 6.2832); ctx.fill();
      ctx.shadowBlur = 0;
    }
  }

  // you: arrow on your real position, turning with the camera, with a small view cone
  const ax = clamp(toX(px), 6, W - 6), ay = clamp(toY(pz), 6, H - 6);
  ctx.save();
  ctx.translate(ax, ay); ctx.rotate(heading);
  const cone = ctx.createRadialGradient(0, 0, 0, 0, 0, 34);
  cone.addColorStop(0, "rgba(255,255,255,.35)"); cone.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = cone;
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, 34, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5); ctx.closePath(); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.shadowColor = "#8cff2e"; ctx.shadowBlur = 6;
  ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(5.5, 7); ctx.lineTo(0, 3.5); ctx.lineTo(-5.5, 7); ctx.closePath(); ctx.fill();
  ctx.restore();

  // soft dark edges
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.max(W, H) * 0.8);
  g.addColorStop(0, "rgba(1,8,2,0)"); g.addColorStop(1, "rgba(1,8,2,.7)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
}

// call every frame; it only draws in battle HUD mode, about 30 times a second
export function updateMiniMap(px, pz, heading, dots) {
  if (!host || document.body.dataset.hud !== "battle") return;
  const now = performance.now();
  if (now - last < 1000 / FPS) return;
  last = now;
  if (host.clientWidth !== W || host.clientHeight !== H) resize();
  if (W < 4 || H < 4) return;
  draw(px, pz, heading, dots);
}