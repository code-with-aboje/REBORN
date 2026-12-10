import {
  MeshBuilder, Mesh, StandardMaterial, Texture, DynamicTexture,
  ParticleSystem, TransformNode, Color3, Color4, Vector3, VertexBuffer,
  Engine, Scene, ArcRotateCamera, HemisphericLight,
} from "@babylonjs/core";

// ---------- GRENADE (one merged low-poly mesh) ----------
export function createGrenade(scene, position = Vector3.Zero()) {
  const part = (mesh, c) => {
    const cols = [];
    for (let i = 0; i < mesh.getTotalVertices(); i++) cols.push(c[0], c[1], c[2], 1);
    mesh.setVerticesData(VertexBuffer.ColorKind, cols);
    return mesh;
  };
  const body = part(MeshBuilder.CreateSphere("b", { diameter: 0.5, segments: 8 }, scene), [0.25, 0.35, 0.2]);
  const neck = part(MeshBuilder.CreateCylinder("n", { diameter: 0.14, height: 0.1, tessellation: 8 }, scene), [0.5, 0.5, 0.52]);
  neck.position.y = 0.28;
  const lever = part(MeshBuilder.CreateBox("l", { width: 0.05, height: 0.04, depth: 0.3 }, scene), [0.65, 0.65, 0.68]);
  lever.position.set(0, 0.34, 0.06);
  const ring = part(MeshBuilder.CreateTorus("r", { diameter: 0.16, thickness: 0.025, tessellation: 8 }, scene), [0.85, 0.75, 0.3]);
  ring.position.set(0.1, 0.34, 0);
  ring.rotation.z = Math.PI / 2;

  const grenade = Mesh.MergeMeshes([body, neck, lever, ring], true);
  grenade.name = "grenade";
  const mat = new StandardMaterial("grenadeMat", scene);
  mat.specularColor = Color3.Black();
  grenade.material = mat;
  grenade.position.copyFrom(position);
  return grenade;
}

// ---------- HP (heart icon + faint glow + rising "+" signs) ----------
export function createHP(scene, position = Vector3.Zero(), imagePath = "health.png") {
  const root = new TransformNode("hp", scene);
  root.position.copyFrom(position);

  // heart
  const hTex = new Texture(imagePath, scene);
  hTex.hasAlpha = true;
  const hMat = new StandardMaterial("hpHeartMat", scene);
  hMat.disableLighting = true;
  hMat.emissiveTexture = hTex;
  hMat.opacityTexture = hTex;
  hMat.backFaceCulling = false;
  const heart = MeshBuilder.CreatePlane("hpHeart", { width: 0.7, height: 0.6 }, scene);
  heart.material = hMat;
  heart.billboardMode = Mesh.BILLBOARDMODE_ALL;
  heart.alphaIndex = 2;
  heart.parent = root;

  // glow
  const gTex = new DynamicTexture("hpGlowTex", 64, scene, false);
  const g = gTex.getContext();
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(80,255,120,0.5)");
  grad.addColorStop(1, "rgba(80,255,120,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  gTex.hasAlpha = true;
  gTex.update();
  const gMat = new StandardMaterial("hpGlowMat", scene);
  gMat.disableLighting = true;
  gMat.emissiveTexture = gTex;
  gMat.opacityTexture = gTex;
  gMat.alphaMode = 1;
  gMat.backFaceCulling = false;
  const glow = MeshBuilder.CreatePlane("hpGlow", { size: 1.1 }, scene);
  //glow.material = gMat;
  glow.billboardMode = Mesh.BILLBOARDMODE_ALL;
  glow.alphaIndex = 1;
  glow.parent = root;

  // "+" particles
  const pTex = new DynamicTexture("hpPlusTex", 32, scene, false);
  const p = pTex.getContext();
  p.fillStyle = "#8dffaa";
  p.fillRect(12, 2, 8, 28);
  p.fillRect(2, 12, 28, 8);
  pTex.hasAlpha = true;
  pTex.update();
  const ps = new ParticleSystem("hpPlus", 6, scene);
  ps.particleTexture = pTex;
  ps.emitter = position.clone();
  ps.minEmitBox = new Vector3(-0.3, 0, -0.3);
  ps.maxEmitBox = new Vector3(0.3, 0, 0.3);
  ps.direction1 = new Vector3(0, 1, 0);
  ps.direction2 = new Vector3(0, 1, 0);
  ps.gravity = Vector3.Zero();
  ps.minEmitPower = 0.5;
  ps.maxEmitPower = 0.9;
  ps.minLifeTime = 0.8;
  ps.maxLifeTime = 1.3;
  ps.minSize = 0.12;
  ps.maxSize = 0.2;
  ps.emitRate = 3;
  ps.color1 = new Color4(0.5, 1, 0.65, 1);
  ps.color2 = new Color4(0.4, 1, 0.5, 1);
  ps.colorDead = new Color4(0.4, 1, 0.5, 0);
  ps.blendMode = ParticleSystem.BLENDMODE_ADD;
  ps.start();

  // bob + heartbeat pulse
  const baseY = position.y;
  let t = 0;
  const bob = scene.onBeforeRenderObservable.add(() => {
    t += scene.getEngine().getDeltaTime() / 1000;
    root.position.y = baseY + Math.sin(t * 2) * 0.1;
    const s = 1 + Math.sin(t * 5) * 0.06;
    heart.scaling.set(s, s, 1);
  });

  // clean up when removed (root.dispose(false, true)): stops the bob, the particles and the textures
  root.onDisposeObservable.add(() => {
    scene.onBeforeRenderObservable.remove(bob);
    ps.dispose();
    hTex.dispose(); gTex.dispose(); pTex.dispose();
  });

  return root;
}

// ---------- AMOUNT TAG ("x3" floating above a pile) ----------
function createAmountTag(scene, amount, position) {
  const tex = new DynamicTexture("amtTex", { width: 128, height: 64 }, scene, false);
  const c = tex.getContext();
  c.font = "bold 44px sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.lineWidth = 7;
  c.strokeStyle = "rgba(0,0,0,0.85)";
  c.strokeText("x" + amount, 64, 34);
  c.fillStyle = "#ffffff";
  c.fillText("x" + amount, 64, 34);
  tex.hasAlpha = true;
  tex.update();
  const mat = new StandardMaterial("amtMat", scene);
  mat.disableLighting = true;
  mat.emissiveTexture = tex;
  mat.opacityTexture = tex;
  mat.backFaceCulling = false;
  const tag = MeshBuilder.CreatePlane("amtTag", { width: 0.7, height: 0.35 }, scene);
  tag.material = mat;
  tag.billboardMode = Mesh.BILLBOARDMODE_ALL;
  tag.isPickable = false;
  tag.alphaIndex = 3;
  tag.position.copyFrom(position);
  return tag;
}

// ---------- ITEM LYING ON THE GROUND ----------
// kind: "grenade" | "heal".  pos = the ground point.  Returns { dispose() }.
export function createGroundItem(scene, kind, amount, pos, opts = {}) {
  const parts = [];
  let spin = null;
  let tagY;
  if (kind === "grenade") {
    const g = createGrenade(scene, new Vector3(pos.x, pos.y + 0.28, pos.z));
    g.isPickable = false;
    spin = scene.onBeforeRenderObservable.add(() => { g.rotation.y += scene.getEngine().getDeltaTime() / 1000 * 1.2; });
    parts.push(g);
    tagY = 0.75;
  } else {
    parts.push(createHP(scene, new Vector3(pos.x, pos.y + 0.6, pos.z), opts.healthImage || "health.png"));
    tagY = 1.2;
  }
  if (amount > 1) parts.push(createAmountTag(scene, amount, new Vector3(pos.x, pos.y + tagY, pos.z)));
  return {
    dispose() {
      if (spin) scene.onBeforeRenderObservable.remove(spin);
      parts.forEach(p => p.dispose(false, true));
    },
  };
}

// ---------- HUD ICON: the same grenade, rendered once to a picture for the menu ----------
// Returns a Promise of a PNG data URL (or "" if it could not be drawn).
export function renderPickupIcon(kind, size = 128) {
  return new Promise(resolve => {
    if (kind !== "grenade") return resolve("");
    let engine = null;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      engine = new Engine(canvas, true, { preserveDrawingBuffer: true, alpha: true });
      const sc = new Scene(engine);
      sc.clearColor = new Color4(0, 0, 0, 0);
      const cam = new ArcRotateCamera("iconCam", Math.PI / 3, Math.PI / 2.6, 1.5, new Vector3(0, 0.12, 0), sc);
      new HemisphericLight("iconLight", new Vector3(0.4, 1, -0.6), sc).intensity = 1.1;
      const g = createGrenade(sc);
      g.rotation.y = 0.6;
      sc.executeWhenReady(() => {
        try {
          sc.render();
          resolve(canvas.toDataURL("image/png"));
        } catch (e) { resolve(""); }
        finally { sc.dispose(); engine.dispose(); }
      });
    } catch (e) {
      try { engine && engine.dispose(); } catch (_) {}
      resolve("");
    }
  });
}

// Usage:
// const grenade = createGrenade(scene, new Vector3(0, 1, 0));
// const hp = createHP(scene, new Vector3(2, 1, 0), "health.png");