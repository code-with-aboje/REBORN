// src/snow.js
// The snow lands of Planet Doom: ground tiles, pine trees and snowfall.
// createSnow(scene) returns { tileFactory, update, dispose }.
//  - tileFactory goes to startChunks(): it builds the ground for any tile that has snow on it
//    (and tells chunks.js to use the normal Doom tile everywhere else).
//  - update(player, cameraPos, weight) is called every frame by doom.js.
import {
  Mesh, VertexData, VertexBuffer, TransformNode, StandardMaterial, DynamicTexture, Texture,
  MeshBuilder, ParticleSystem, Matrix, Quaternion, Vector3, Color3, Color4, Frustum, Plane
} from "@babylonjs/core";
import { TILE, sample, snowWeight, sstep, lerp, hash, fbm, vnoise } from "./biome.js";

// ---- numbers you can change ----
const coarse = typeof matchMedia === "function" && matchMedia("(pointer:coarse)").matches;
const MAX_TREES = coarse ? 100 : 150;     // trees drawn at once (one draw call, whatever the number)
const TREE_RADIUS = 65;                   // trees are not drawn beyond this (meters)
const TREE_FADE = 50;                     // ...and start shrinking away here
const TREE_CELL = coarse ? 28 : 26;       // one tree per square of this size (meters). Bigger = fewer, more spread out
const TREE_SKIP = 0.35;                   // chance (0 to 1) that a square gets no tree at all, so it is not a perfect grid
const SNOW_CAP = coarse ? 300 : 1000;        // snowfall particles at most
const SNOW_SPAN = coarse ? 18 : 36;       // how wide the snowfall box around the camera is
// --------------------------------

const G = 11;                // vertices per tile side: 20 m tile, one vertex every 2 meters (21 = every meter, 4x the triangles)
const STEP = TILE / (G - 1); // meters between vertices
const P = G + 2;             // plus a 1 m border, only used to get smooth normals across tile edges
const HALF = TILE / 2;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function createSnow(scene) {
  // ---------- shared ground material (made once, never per tile) ----------
  const tex = new DynamicTexture("snowGroundTex", { width: 256, height: 256 }, scene, true);
  {
    const c = tex.getContext(), id = c.createImageData(256, 256), d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      let v = 238 + Math.random() * 14 - 8;
      if (Math.random() < 0.006) v = 255;
      d[i] = v - 4; d[i + 1] = v; d[i + 2] = Math.min(255, v + 6); d[i + 3] = 255;
    }
    c.putImageData(id, 0, 0); tex.update();
    tex.wrapU = tex.wrapV = Texture.WRAP_ADDRESSMODE;
  }
  const groundMat = new StandardMaterial("snowGroundMat", scene);
  groundMat.diffuseTexture = tex;
  groundMat.specularColor = new Color3(0.12, 0.14, 0.18); groundMat.specularPower = 28;
  groundMat.emissiveColor = new Color3(0.12, 0.14, 0.18);
  groundMat.useSpecularOverAlpha = false;   // shine must not show where the snow is see-through
  groundMat.backFaceCulling = false;     // safe whichever way the triangles face
  groundMat.zOffset = -2;                // sits cleanly on top of the Doom tile underneath

  // triangles of one tile (the same for every tile)
  const IDX = new Uint16Array((G - 1) * (G - 1) * 6);
  for (let zi = 0, n = 0; zi < G - 1; zi++) for (let xi = 0; xi < G - 1; xi++) {
    const a = zi * G + xi, b = a + 1, c = a + G, d = c + 1;
    IDX[n++] = a; IDX[n++] = c; IDX[n++] = b;
    IDX[n++] = b; IDX[n++] = c; IDX[n++] = d;
  }

  const o = { w: 0, h: 0 };
  const hs = new Float32Array(P * P), ws = new Float32Array(P * P);

  // ---------- one ground tile ----------
  // Returns { node, meshes } for tiles with snow, or null when the tile is plain Doom ground.
  function tileFactory(cx, cz, firstTile) {
    const ox = cx * TILE, oz = cz * TILE;

    // quick check on 9 spots: no snow anywhere near this tile -> plain Doom tile, almost free
    let any = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) any = Math.max(any, snowWeight(ox + i * HALF, oz + j * HALF));
    if (any < 0.0005) return null;

    // heights and weights on a 1 m grid (one extra ring around the tile, for the normals)
    for (let zi = 0; zi < P; zi++) for (let xi = 0; xi < P; xi++) {
      sample(ox - HALF + (xi - 1) * STEP, oz - HALF + (zi - 1) * STEP, o);
      hs[zi * P + xi] = o.h; ws[zi * P + xi] = o.w;
    }

    const pos = new Float32Array(G * G * 3), nor = new Float32Array(G * G * 3);
    const uv = new Float32Array(G * G * 2), col = new Float32Array(G * G * 4);
    let minW = 1, maxW = 0;
    for (let zi = 0; zi < G; zi++) for (let xi = 0; xi < G; xi++) {
      const v = zi * G + xi, p = (zi + 1) * P + (xi + 1);
      const wx = ox - HALF + xi * STEP, wz = oz - HALF + zi * STEP, h = hs[p], w = ws[p];
      minW = Math.min(minW, w); maxW = Math.max(maxW, w);
      pos[v * 3] = xi * STEP - HALF; pos[v * 3 + 1] = h; pos[v * 3 + 2] = zi * STEP - HALF;

      const dx = (hs[p + 1] - hs[p - 1]) * 0.5 / STEP, dz = (hs[p + P] - hs[p - P]) * 0.5 / STEP;
      const il = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      nor[v * 3] = -dx * il; nor[v * 3 + 1] = il; nor[v * 3 + 2] = -dz * il;

      uv[v * 2] = wx * 0.16; uv[v * 2 + 1] = wz * 0.16;       // world-based, so the texture lines up between tiles

      const sh = 0.8 + 0.2 * vnoise(wx * 0.12, wz * 0.12) + 0.04 * (vnoise(wx * 0.9, wz * 0.9) - 0.5);
      const rock = sstep(0.34, 0.6, (1 - nor[v * 3 + 1]) + (vnoise(wx * 0.35, wz * 0.35) - 0.5) * 0.18);
      col[v * 4] = lerp(0.95 * sh, 0.34, rock);
      col[v * 4 + 1] = lerp(0.975 * sh, 0.35, rock);
      col[v * 4 + 2] = lerp(Math.min(1, sh + 0.07), 0.4, rock);
      col[v * 4 + 3] = sstep(0, 0.45, w);                      // snow fades in over the Doom ground
    }
    if (maxW < 0.002) return null;

    const m = new Mesh("snowTile_" + cx + "_" + cz, scene);
    const vd = new VertexData();
    vd.positions = pos; vd.normals = nor; vd.uvs = uv; vd.colors = col; vd.indices = IDX;
    vd.applyToMesh(m, false);
    m.material = groundMat;
    m.isPickable = false;
    m.hasVertexAlpha = minW < 0.995;       // only tiles with an edge to blend are transparent

    const node = new TransformNode("tile_" + cx + "," + cz, scene);
    node.position.set(ox, 0, oz);
    m.parent = node;

    // the Doom ground stays visible underneath wherever the snow is still thin
    if (minW < 0.995 && firstTile) {
      const under = firstTile.clone("doomUnder_" + cx + "," + cz, null);
      under.position.x = 0; under.position.z = 0;
      under.parent = node;
    }
    node.computeWorldMatrix(true);
    m.computeWorldMatrix(true);
    m.freezeWorldMatrix();
    return { node, meshes: [m] };     // the snow mesh is the floor she walks on
  }

  // ---------- pine trees: one mesh, one draw call, refilled around the player ----------
  function vcol(mesh, fn) {
    const p = mesh.getVerticesData(VertexBuffer.PositionKind), n = mesh.getVerticesData(VertexBuffer.NormalKind);
    const c = new Float32Array(p.length / 3 * 4);
    for (let i = 0; i < p.length / 3; i++) {
      const k = fn(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
      c[i * 4] = k[0]; c[i * 4 + 1] = k[1]; c[i * 4 + 2] = k[2]; c[i * 4 + 3] = 1;
    }
    mesh.setVerticesData(VertexBuffer.ColorKind, c, false);
  }
  const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const treeMat = new StandardMaterial("snowTreeMat", scene);
  treeMat.diffuseColor = new Color3(1, 1, 1); treeMat.specularColor = new Color3(0.04, 0.04, 0.04);
  treeMat.emissiveColor = new Color3(0.05, 0.05, 0.05);

  const parts = [], tess = coarse ? 8 : 10;
  const trunk = MeshBuilder.CreateCylinder("snowTr", { height: 2, diameterTop: 0.2, diameterBottom: 0.4, tessellation: 6 }, scene);
  trunk.position.y = 1; vcol(trunk, () => [0.26, 0.19, 0.14]); parts.push(trunk);
  [[2.8, 2.6, 3.5], [4.0, 2.4, 2.9], [5.2, 2.2, 2.3], [6.3, 2.0, 1.7], [7.3, 1.7, 1.0]].forEach((t, i) => {
    const c = MeshBuilder.CreateCylinder("snowCn" + i, { height: t[1], diameterTop: 0, diameterBottom: t[2], tessellation: tess }, scene);
    c.position.y = t[0];
    vcol(c, (x, y, z, nx, ny) => {
      const vf = (y + t[1] / 2) / t[1], j = vnoise(x * 3 + i, z * 3) * 0.5;
      const green = [0.07 + j * 0.05, 0.2 + j * 0.08, 0.14 + j * 0.04];
      const s = clamp(0.2 + 0.07 * i + (ny > 0 ? 0.28 * vf : 0) + (vnoise(x * 4, z * 4 + i) - 0.5) * 0.2, 0, 0.78);
      return mixc(green, [0.95, 0.97, 1], s);
    });
    parts.push(c);
  });
  const pine = Mesh.MergeMeshes(parts, true, true);
  pine.name = "snowPine"; pine.material = treeMat; pine.isPickable = false;
  pine.alwaysSelectAsActiveMesh = true;      // the buffer moves with the player, so never cull it as a whole

  const treeBuf = new Float32Array(MAX_TREES * 16);
  pine.thinInstanceSetBuffer("matrix", treeBuf, 16, false);
  const mtx = new Matrix(), sc = new Vector3(), tp = new Vector3();

  // Trees come from a fixed grid of world cells (position and size from a hash of the cell), so the
  // same cell always gives the same tree, however often this is rebuilt.
  let trees = [];                       // every tree around the player
  function rebuildTrees(cx, cz) {
    const px = cx * TILE, pz = cz * TILE, step = TREE_CELL, reach = TREE_RADIUS + TILE;
    const g0 = Math.floor((px - reach) / step), g1 = Math.ceil((px + reach) / step);
    const h0 = Math.floor((pz - reach) / step), h1 = Math.ceil((pz + reach) / step);
    trees = [];
    for (let gi = g0; gi <= g1; gi++) for (let gj = h0; gj <= h1; gj++) {
      // tree sits near the middle of its square (only +-25% off-center), so two trees are never closer than half a square
      const x = (gi + 0.5 + (hash(gi * 1.7 + 11.3, gj * 2.3 - 5.1) - 0.5) * 0.5) * step;
      const z = (gj + 0.5 + (hash(gi * 3.1 - 2.7, gj * 1.3 + 8.9) - 0.5) * 0.5) * step;
      if (Math.hypot(x - px, z - pz) > reach) continue;
      sample(x, z, o);
      if (o.w < 0.6) continue;                                    // no trees in the thin edge of the blend
      if (hash(gi * 5.9 + 0.3, gj * 7.7 + 0.9) < TREE_SKIP) continue;
      const s = 0.85 + hash(gi * 9.1, gj * 4.7) * 0.6;
      const ry = hash(gi * 2.9 + 4.1, gj * 6.3) * 6.28;
      trees.push({ x, z, y: o.h - 0.2, s, ry });
    }
  }

  // puts only the trees that are close enough AND in front of the camera into the buffer
  const ball = new Vector3();
  const planes = Array.from({ length: 6 }, () => new Plane(0, 0, 0, 0));   // reused, so no new objects on each redraw
  const rot = new Quaternion();
  function drawTrees(p, cam) {
    Frustum.GetPlanesToRef(cam.getTransformationMatrix(), planes);
    let n = 0;
    for (const t of trees) {
      const d = Math.hypot(t.x - p.x, t.z - p.z);
      if (d >= TREE_RADIUS || n >= MAX_TREES) continue;           // too far: not drawn
      ball.set(t.x, t.y + 4 * t.s, t.z);
      const r = 5 * t.s + 4 + d * 0.2;                            // a margin, so trees don't pop in at the screen edge
      if (planes.some(pl => pl.dotCoordinate(ball) < -r)) continue;   // behind or beside the view
      const s = t.s * Math.min(1, (TREE_RADIUS - d) / (TREE_RADIUS - TREE_FADE));   // shrinks away at the far edge
      sc.set(s * 0.9, s, s * 0.9); tp.set(t.x, t.y, t.z);
      Quaternion.RotationYawPitchRollToRef(t.ry, 0, 0, rot);
      Matrix.ComposeToRef(sc, rot, tp, mtx);
      mtx.copyToArray(treeBuf, n * 16);
      n++;
    }
    pine.thinInstanceCount = n;
    pine.setEnabled(n > 0);
    pine.thinInstanceBufferUpdated("matrix");
  }

  // ---------- snowfall (follows the camera; fades in and out with the weight) ----------
  const dot = new DynamicTexture("snowDot", 64, scene, false);
  {
    const c = dot.getContext(), g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.5, "rgba(255,255,255,.55)"); g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g; c.fillRect(0, 0, 64, 64); dot.update(); dot.hasAlpha = true;
  }
  const snowPos = new Vector3();
  const RATE = SNOW_CAP / 6.5;
  const snow = new ParticleSystem("snowfall", SNOW_CAP, scene);
  snow.particleTexture = dot; snow.emitter = snowPos;
  snow.minEmitBox = new Vector3(-SNOW_SPAN, 14, -SNOW_SPAN); snow.maxEmitBox = new Vector3(SNOW_SPAN, 20, SNOW_SPAN);
  snow.color1 = new Color4(1, 1, 1, 0.95); snow.color2 = new Color4(0.85, 0.92, 1, 0.75); snow.colorDead = new Color4(1, 1, 1, 0);
  snow.minSize = 0.07; snow.maxSize = 0.2; snow.minLifeTime = 5; snow.maxLifeTime = 7;
  snow.minEmitPower = 1; snow.maxEmitPower = 1.5; snow.emitRate = 0;
  snow.direction1 = new Vector3(-2.2, -5.2, -0.2); snow.direction2 = new Vector3(-0.2, -3.2, 1);
  snow.gravity = new Vector3(0, 0, 0);
  snow.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  snow.start();

  let lastCx = null, lastCz = null, lastX = 0, lastZ = 0, lastFx = 0, lastFy = 0, lastFz = 0;
  function update(p, camPos, weight) {
    const cx = Math.round(p.x / TILE), cz = Math.round(p.z / TILE);
    let redraw = false;
    if (cx !== lastCx || cz !== lastCz) { lastCx = cx; lastCz = cz; rebuildTrees(cx, cz); redraw = true; }
    const cam = scene.activeCamera;
    if (cam) {                                                    // redraw when she walks or the view turns
      const m = cam.getViewMatrix().m;
      if (redraw || Math.hypot(p.x - lastX, p.z - lastZ) > 1 || m[2] * lastFx + m[6] * lastFy + m[10] * lastFz < 0.995) {
        lastX = p.x; lastZ = p.z; lastFx = m[2]; lastFy = m[6]; lastFz = m[10];
        drawTrees(p, cam);
      }
    }
    snowPos.set(camPos.x + 3, camPos.y, camPos.z);
    snow.emitRate = weight > 0.03 ? RATE * weight : 0;
  }

  function dispose() {
    snow.stop(); snow.dispose(); dot.dispose();
    pine.dispose(); treeMat.dispose();
    groundMat.dispose(); tex.dispose();
  }

  return { tileFactory, update, dispose };
}