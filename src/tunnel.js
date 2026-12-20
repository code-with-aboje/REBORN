// src/tunnel.js
// The wormhole ride (from Tunnel Rush.html) shown between entering a portal and arriving on a planet.
// It draws on its OWN canvas above the game and HUD, so the planet keeps loading underneath.
// It lasts at least MIN_SECONDS, and longer if the planet is not ready yet.
import {
  Engine, Scene, FreeCamera, Vector3, Color3, Color4, Curve3, Mesh, VertexData,
  DynamicTexture, Texture, StandardMaterial, GlowLayer
} from "@babylonjs/core";

// ---- numbers you can change ----
const MIN_SECONDS = 3;      // shortest ride
const MAX_SECONDS = 90;     // safety: never stay stuck in the tunnel longer than this
const END_LIGHT = 1.5;      // seconds the white light grows before she comes out
const LATE_LIGHT = 1.5;     // same, when loading finishes after the minimum
const SETTLE = 0.5;         // the planet must stay ready this long (seconds)
const FADE_OUT = 600;       // ms for the white screen to clear on arrival
const NEAR_END = 1;         // seconds before the end when onNearEnd() is called (the arrival ring opens)
// --------------------------------

let active = false;
export function tunnelActive() { return active; }

// isReady(): true once the planet can be shown. onExit(): called while the screen is fully white.
// onNearEnd() (optional): called once, NEAR_END seconds before the exit, while the screen is still white.
export function startTunnel({ isReady, onExit, onNearEnd }) {
  if (active) return;
  active = true;

  const root = document.createElement("div");
  root.style.cssText = "position:fixed;inset:0;z-index:99990;background:#fff;touch-action:none;" +
    "transition:opacity " + FADE_OUT + "ms ease-out";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block;touch-action:none";
  const ov = document.createElement("div");
  ov.style.cssText = "position:absolute;inset:0;pointer-events:none;background:#fff;opacity:1";
  root.append(canvas, ov);
  document.body.appendChild(root);

  let engine = null, scene = null, closed = false;

  function close() {
    if (closed) return;
    closed = true;
    ov.style.opacity = "1";
    try { onExit(); } catch (e) { console.error("tunnel exit failed:", e); }
    engine?.stopRenderLoop();
    window.removeEventListener("resize", onResize);
    // the last frame is covered by the white sheet, so the 3D can be freed right away
    scene?.dispose();
    engine?.dispose();
    canvas.remove();
    active = false;
    root.style.pointerEvents = "none";
    requestAnimationFrame(() => requestAnimationFrame(() => { root.style.opacity = "0"; }));
    setTimeout(() => root.remove(), FADE_OUT + 100);
  }
  const onResize = () => engine?.resize();

  // ---- timing (real clock, so slow frames don't stretch the ride) ----
  const startedAt = performance.now();
  let readySince = null, endAt = null, lightFrom = 0, nearFired = false;
  function progress() {                       // 0 = no end light yet, 1 = come out now
    const t = (performance.now() - startedAt) / 1000;
    if (endAt === null) {
      let ok = false;
      try { ok = !!isReady(); } catch (e) {}
      if (!ok) readySince = null;
      else if (readySince === null) readySince = t;
      if ((readySince !== null && t - readySince >= SETTLE) || t >= MAX_SECONDS - LATE_LIGHT) {
        endAt = Math.max(MIN_SECONDS, t + LATE_LIGHT);
        lightFrom = Math.max(t, endAt - END_LIGHT);
      }
    }
    if (endAt !== null && !nearFired && t >= endAt - NEAR_END) {
      nearFired = true;
      try { onNearEnd && onNearEnd(); } catch (e) { console.error("tunnel onNearEnd failed:", e); }
    }
    if (endAt === null || t < lightFrom) return 0;
    return Math.min(1, (t - lightFrom) / (endAt - lightFrom));
  }
  // backup: leaves even if the drawing stops (failed WebGL, lost context)
  const watchdog = setInterval(() => {
    if (closed) return clearInterval(watchdog);
    if (progress() >= 1) { clearInterval(watchdog); close(); }
  }, 500);

  try {
    engine = new Engine(canvas, false);   // no antialiasing: the tunnel is fogged anyway, and this is cheaper
    // virtual: this scene never becomes Babylon's "last created scene", so the planet
    // being built at the same time cannot end up inside the tunnel by accident
    scene = new Scene(engine, { virtual: true });
    buildRide(engine, scene, ov, progress, close);
    window.addEventListener("resize", onResize);
  } catch (e) {
    console.error("tunnel failed to start:", e);   // white screen stays until the watchdog lets her out
  }
}

// ---------------------------------------------------------------
//  THE RIDE: same path, grid, light and camera tumble as Tunnel Rush.html
// ---------------------------------------------------------------
function buildRide(engine, scene, ov, progress, done) {
  const V = Vector3;
  const fogC = Color3.FromHexString("#1a7894");
  scene.clearColor = new Color4(fogC.r, fogC.g, fogC.b, 1);
  scene.fogMode = Scene.FOGMODE_EXP2; scene.fogColor = fogC.clone(); scene.fogDensity = 0.02;
  const cam = new FreeCamera("cam", new V(0, 0, 0), scene); cam.minZ = 0.1; cam.maxZ = 400; cam.fov = 1.05;
  const glowL = new GlowLayer("glow", scene, { mainTextureRatio: 0.5 }); glowL.intensity = 0.8;

  /* ---- bent closed path ---- */
  const ctrl = [];
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2, r = 75 + 22 * Math.sin(3 * a + 0.5);
    ctrl.push(new V(Math.cos(a) * r, 20 * Math.sin(2 * a) + 12 * Math.cos(3 * a + 1), Math.sin(a) * r));
  }
  const raw = Curve3.CreateCatmullRomSpline(ctrl, 60, true).getPoints();
  if (V.Distance(raw[0], raw[raw.length - 1]) > 1e-3) raw.push(raw[0].clone());
  const cum = [0]; for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + V.Distance(raw[i], raw[i - 1]));
  const len = cum[cum.length - 1], N = 450, sp = len / N;
  const P = []; let k = 0;
  for (let j = 0; j < N; j++) {
    const d = j * sp; while (cum[k + 1] < d) k++;
    P.push(V.Lerp(raw[k], raw[k + 1], (d - cum[k]) / (cum[k + 1] - cum[k])));
  }
  P.push(P[0].clone());

  /* ---- frames (transport + twist fix so the loop closes cleanly) ---- */
  const T = []; for (let i = 0; i < N; i++) T.push(P[(i + 1) % N].subtract(P[(i - 1 + N) % N]).normalize()); T.push(T[0].clone());
  const proj = (v, t) => v.subtract(t.scale(V.Dot(v, t))).normalize();
  const rot = (v, a, ang) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    return v.scale(c).add(V.Cross(a, v).scale(s)).add(a.scale(V.Dot(a, v) * (1 - c)));
  };
  const Nn = [proj(new V(0, 1, 0), T[0])];
  for (let i = 1; i <= N; i++) Nn.push(proj(Nn[i - 1], T[i]));
  const n0 = Nn[0], nw = Nn[N];
  const theta = Math.atan2(V.Dot(V.Cross(nw, n0), T[0]), V.Dot(nw, n0));
  for (let i = 0; i <= N; i++) Nn[i] = rot(Nn[i], T[i], theta * i / N);
  const B = Nn.map((n, i) => V.Cross(T[i], n));

  /* ---- tube mesh ---- */
  const R = 4, M = 24, pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) for (let a = 0; a <= M; a++) {
    const ang = a / M * Math.PI * 2, c = Math.cos(ang) * R, s = Math.sin(ang) * R;
    pos.push(P[i].x + Nn[i].x * c + B[i].x * s, P[i].y + Nn[i].y * c + B[i].y * s, P[i].z + Nn[i].z * c + B[i].z * s);
    uv.push(a / M, i / N);
  }
  for (let i = 0; i < N; i++) for (let a = 0; a < M; a++) {
    const v0 = i * (M + 1) + a, v2 = v0 + M + 1;
    idx.push(v0, v2, v0 + 1, v0 + 1, v2, v2 + 1);
  }
  const tube = new Mesh("tube", scene);
  const vd = new VertexData(); vd.positions = pos; vd.indices = idx; vd.uvs = uv; vd.applyToMesh(tube);

  const S = 512, tex = new DynamicTexture("grid", { width: S, height: S }, scene, true);
  const g = tex.getContext(), gr = g.createLinearGradient(0, 0, S, S);
  gr.addColorStop(0, "#06303d"); gr.addColorStop(1, "#02141b");
  g.fillStyle = gr; g.fillRect(0, 0, S, S); g.strokeStyle = "#eaf7ff"; g.lineWidth = 8; g.strokeRect(0, 0, S, S); tex.update();
  tex.uScale = 24; tex.vScale = Math.round(len / (2 * Math.PI * R / 24));
  tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE; tex.anisotropicFilteringLevel = 8;
  const m = new StandardMaterial("tm", scene);
  m.emissiveTexture = tex; m.disableLighting = true; m.backFaceCulling = false; tube.material = m;

  /* ---- sample path at fractional index ---- */
  function at(f) {
    f = ((f % N) + N) % N; const i = Math.floor(f), t = f - i;
    const p = V.Lerp(P[i], P[i + 1], t), n = V.Lerp(Nn[i], Nn[i + 1], t).normalize(), tg = V.Lerp(T[i], T[i + 1], t).normalize();
    return { p, n, b: V.Cross(tg, n) };
  }

  let f = 0, time = 0;
  scene.onBeforeRenderObservable.add(() => {
    const dt = Math.min(engine.getDeltaTime() / 1000, 0.05); time += dt;
    const x = progress(), lt = x * x * (3 - 2 * x);                    // end light
    const ix = Math.max(0, 1 - time / 2.5), il = ix * ix * (3 - 2 * ix); // intro light: 2.5s
    const light = Math.max(lt, il);
    ov.style.opacity = Math.min(1, Math.max(0, (light - 0.8) * 5));

    glowL.intensity = 0.8 + 1.2 * light;
    const wc = Color3.Lerp(fogC, Color3.White(), Math.min(1, light * 1.6));
    scene.fogColor = wc; scene.clearColor = new Color4(wc.r, wc.g, wc.b, 1);
    scene.fogDensity = 0.02 + 0.16 * light * light;
    const speed = (40 + 14 * Math.sin(time * 0.7)) * Math.min(1, 0.15 + time / 2) * (1 + 0.4 * lt);
    f += speed * dt / sp;
    const phi = time * 0.9 + Math.sin(time * 0.6), off = 1.1;
    const a = at(f), b = at(f + 14 / sp);
    cam.position = a.p.add(a.n.scale(Math.cos(phi) * off)).add(a.b.scale(Math.sin(phi) * off));
    const look = b.p.add(b.n.scale(Math.cos(phi) * off * 0.6)).add(b.b.scale(Math.sin(phi) * off * 0.6));
    cam.setTarget(look);
    cam.rotation.z = 0.5 * Math.sin(time * 1.1) + 0.25 * Math.sin(time * 2.7);
    cam.position.addInPlace(new V((Math.random() - 0.5) * 0.05, (Math.random() - 0.5) * 0.05, (Math.random() - 0.5) * 0.05));
    cam.fov = 1.05 + speed * 0.0025 + Math.sin(time * 9) * 0.01;
  });

  engine.runRenderLoop(() => {
    scene.render();
    if (progress() >= 1) done();
  });
}