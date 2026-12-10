// src/doom.js
// Planet Doom: swirling teal mist sky, drifting dust, cold lights, teal haze,
// and now SNOW LANDS: patches of the planet that are snow-covered pine forest.
// You walk from one land into the other on one continuous ground. Everything below blends by
// snowWeight(player position): 0 = Doom, 1 = snow (see biome.js).
// initDoom(scene, { getPos }) builds it and RETURNS a function that removes everything again
// (zones.js calls it when she leaves the planet). That function also carries .tileFactory,
// which zones.js hands to startChunks() so the snow ground gets streamed like the Doom ground.
import { Effect, ShaderMaterial, Mesh, MeshBuilder, Vector3, Color3, Color4, ParticleSystem, DynamicTexture, RawTexture, Texture } from "@babylonjs/core";
import { snowWeight } from "./biome.js";
import { createSnow } from "./snow.js";
import { createLeaderboard } from "./leaderboard.js";


// ---- switches ----
const USE_DUST = true;      // pale dust drifting around you (fades out inside the snow lands)
const USE_LIGHTS = true;    // make the character lighting cold and dim to match the sky
const USE_FOG = true;       // the far ground fades into the haze
const USE_BOARD = true;     // the HIGH SCORES tower that follows the player (only exists in Planet Doom)
const USE_SNOW = true;      // the snow lands (set false to get the old Doom back, nothing else changes)
const isPhone = /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent);   // phones get a lighter sky and less dust
// ---- numbers you can change ----
const GROUND_Y = 0;                    // height of the ground
const FOG_START = 20;                  // Doom: fog begins this far from the camera (meters)
const FOG_END = 58;                    // Doom: fully foggy here. Keep it a bit under VIEW_RADIUS x tile size in chunks.js
const SNOW_FOG_START = 16;             // snow lands: same idea, white haze
const SNOW_FOG_END = 60;
const GLOW_DIR = [-0.35, 0.1, -0.9];   // where the bright misty glow is in the sky (x, y, z)
const FIRE_DIR = [0.85, 0.12, -0.5];   // where the distant fire glow is in the sky
// haze colours: sky horizon and far objects all fade into these
const FOGC = "vec3(0.07, 0.2, 0.25)";          // Doom (teal)
const SNOW_FOGC = "vec3(0.77, 0.83, 0.90)";    // snow lands (pale grey-blue)
const DOOM_FOG = new Color3(0.07, 0.2, 0.25);
const SNOW_FOG = new Color3(0.77, 0.83, 0.90);
// --------------------------------

// Cloud noise is made ONCE into a small texture, so the sky only reads it (no maths per octave).
// R and G bend the clouds, B is the cloud shape. It repeats every 16 units.
let noiseData = null;
function makeNoiseData() {
  const S = 256, data = new Uint8Array(S * S * 4);
  let seed = 77;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let c = 0; c < 3; c++) {
    const sum = new Float32Array(S * S);
    for (let cells = 16, amp = 0.5; cells <= 256; cells *= 2, amp *= 0.5) {
      const grid = Float32Array.from({ length: cells * cells }, rnd);
      const size = S / cells;
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          const gx = (x + 0.5) / size, gy = (y + 0.5) / size;
          const i = Math.floor(gx), j = Math.floor(gy);
          let fx = gx - i, fy = gy - j;
          fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
          const x0 = i % cells, x1 = (i + 1) % cells, y0 = (j % cells) * cells, y1 = ((j + 1) % cells) * cells;
          const top = grid[y0 + x0] + (grid[y0 + x1] - grid[y0 + x0]) * fx;
          const bottom = grid[y1 + x0] + (grid[y1 + x1] - grid[y1 + x0]) * fx;
          sum[y * S + x] += amp * (top + (bottom - top) * fy);
        }
      }
    }
    for (let k = 0; k < S * S; k++) data[k * 4 + c] = Math.round(sum[k] * 255);
  }
  return data;
}

// call while the game loads, so the first visit to Doom does not hitch (phones do not use the clouds)
export function prewarmDoomNoise() {
  if (!isPhone && !noiseData) noiseData = makeNoiseData();
}

const v3 = a => "vec3(" + a.map(x => x.toFixed(3)).join(", ") + ")";

// ---------- sky ----------
const SKY_VERT = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vP;
void main(){ vP = position; gl_Position = worldViewProjection * vec4(position, 1.0); }`;

// sw = snow weight: 0 is the Doom sky, 1 is a pale overcast sky. Same cloud reads for both, so no extra cost.
const SKY_FRAG = `
precision highp float;
varying vec3 vP;
uniform float time;
uniform float sw;
uniform sampler2D noiseTex;
// angle between two directions, a cheap stand-in for acos
float angleTo(vec3 a, vec3 b){ float c = length(a - b); return c * (1.0 + c * c / 24.0); }
void main(){
  vec3 d = normalize(vP);
  vec3 fogc = mix(${FOGC}, ${SNOW_FOGC}, sw);
  vec3 top = mix(vec3(0.006, 0.02, 0.035), vec3(0.50, 0.60, 0.74), sw);
  vec3 col = mix(fogc, top, pow(clamp(d.y, 0.0, 1.0), 0.35));
  float up = smoothstep(0.0, 0.07, d.y);
  float ga = angleTo(d, normalize(${v3(GLOW_DIR)}));
  float fa = angleTo(d, normalize(${v3(FIRE_DIR)}));
  col += vec3(0.35, 0.75, 0.85) * exp(-ga * 2.8) * 0.9 * up * (1.0 - sw);      // misty glow
  col += vec3(1.0, 0.32, 0.08) * exp(-fa * 7.0) * 0.8 * up * (1.0 - sw);       // distant fire
#ifdef LITE
  if (d.y <= 0.0) col = fogc;   // phones: no clouds, so no texture reads
#else
  if (d.y > 0.0) {
    vec2 p = d.xz / (d.y * 0.6 + 0.25) * 1.1 + vec2(time * 0.015, time * 0.006);
    vec2 w = texture2D(noiseTex, p * (0.7 / 16.0)).rg;
    float f = texture2D(noiseTex, (p + w * 1.4) / 16.0).b;
    float den = smoothstep(0.35 - 0.1 * sw, 0.78 - 0.18 * sw, f);
    float lit = clamp(exp(-ga * 1.6) * 1.3 + f * 0.3, 0.0, 1.0);
    vec3 ccD = mix(vec3(0.012, 0.05, 0.07), vec3(0.28, 0.68, 0.78), lit);
    ccD += vec3(1.0, 0.3, 0.08) * exp(-fa * 5.0) * 0.35;
    vec3 ccS = mix(vec3(0.62, 0.68, 0.78), vec3(0.90, 0.93, 0.97), clamp(f * 1.1, 0.0, 1.0));
    vec3 cc = mix(ccD, ccS, sw);
    col = mix(col, cc, den * smoothstep(0.0, 0.09, d.y));
  } else { col = fogc; }
#endif
  gl_FragColor = vec4(col, 1.0);
}`;

export function initDoom(scene, opts = {}) {
  Effect.ShadersStore.doomSkyVertexShader = SKY_VERT;
  Effect.ShadersStore.doomSkyFragmentShader = SKY_FRAG;

  const cam = () => scene.activeCamera;
  const getPos = opts.getPos || (() => (cam() ? cam().position : { x: 0, z: 0 }));

  // sky dome (follows the camera)
  const skyMat = new ShaderMaterial("doomSkyMat", scene, "doomSky", { attributes: ["position"], uniforms: ["worldViewProjection", "time", "sw"], samplers: ["noiseTex"], defines: isPhone ? ["#define LITE"] : [] });
  skyMat.backFaceCulling = false;
  skyMat.setFloat("sw", 0);
  if (!isPhone && !noiseData) noiseData = makeNoiseData();
  const noiseTex = RawTexture.CreateRGBATexture(isPhone ? new Uint8Array(4) : noiseData, isPhone ? 1 : 256, isPhone ? 1 : 256, scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  noiseTex.wrapU = noiseTex.wrapV = Texture.WRAP_ADDRESSMODE;
  skyMat.setTexture("noiseTex", noiseTex);
  const dome = MeshBuilder.CreateSphere("doomDome", { diameter: 2800, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);
  dome.material = skyMat;
  dome.infiniteDistance = true;
  dome.isPickable = false;
  dome.applyFog = false;

  // drifting dust around the camera (its own position vector, so it never depends on a camera object)
  const dustPos = new Vector3();
  const DUST_RATE = isPhone ? 12 : 35;   // was 90: fewer particles to move every frame
  let ps = null, dotTex = null;
  if (USE_DUST) {
    dotTex = new DynamicTexture("doomDot", 64, scene, false);
    const ctx = dotTex.getContext(), g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64); dotTex.update();
    ps = new ParticleSystem("doomDust", 400, scene);
    ps.particleTexture = dotTex;
    ps.emitter = dustPos;
    ps.minEmitBox = new Vector3(-35, -1.5, -35); ps.maxEmitBox = new Vector3(35, 22, 35);
    ps.color1 = new Color4(0.5, 0.9, 1, 0.8); ps.color2 = new Color4(0.3, 0.7, 0.9, 0.6); ps.colorDead = new Color4(0.1, 0.3, 0.4, 0);
    ps.minSize = 0.04; ps.maxSize = 0.12; ps.minLifeTime = 5; ps.maxLifeTime = 10; ps.emitRate = DUST_RATE;
    ps.direction1 = new Vector3(-0.5, 0.05, -0.5); ps.direction2 = new Vector3(0.5, 0.4, 0.5);
    ps.minEmitPower = 0.2; ps.maxEmitPower = 0.7; ps.blendMode = ParticleSystem.BLENDMODE_ADD;
    ps.start();
  }

  // the snow lands: ground tiles, trees, snowfall
  const snow = USE_SNOW ? createSnow(scene) : null;

  // the HIGH SCORES tower (data comes from the server, see onLeaderboard in game.js)
  const board = USE_BOARD ? createLeaderboard(scene) : null;

  // cold, dim light on the character (we remember the old values so we can put them back)
  const hemi = scene.getLightByName("hemi");
  const sun = scene.getLightByName("sun");
  const saved = {};
  if (USE_LIGHTS) {
    if (hemi) saved.hemi = { i: hemi.intensity, d: hemi.diffuse.clone(), g: hemi.groundColor.clone() };
    if (sun) saved.sun = { i: sun.intensity, d: sun.diffuse.clone(), dir: sun.direction.clone() };
    if (sun) sun.direction = new Vector3(-GLOW_DIR[0], -0.5, -GLOW_DIR[2]);
  }
  // Doom and snow light settings, mixed by the weight every frame
  const L = {
    hemiI: [0.6, 0.7], sunI: [0.5, 0.95],
    hemiD: [new Color3(0.55, 0.75, 0.85), new Color3(0.82, 0.88, 1.0)],
    hemiG: [new Color3(0.12, 0.18, 0.22), new Color3(0.55, 0.6, 0.7)],
    sunD: [new Color3(0.7, 0.85, 1.0), new Color3(0.9, 0.94, 1.0)]
  };

  // haze on the ground tiles (we remember the old fog so we can put it back)
  const oldFog = { mode: scene.fogMode, color: scene.fogColor.clone(), start: scene.fogStart, end: scene.fogEnd };
  if (USE_FOG) {
    scene.fogMode = 3;                              // linear fog
    scene.fogColor = DOOM_FOG.clone();
    scene.fogStart = FOG_START;
    scene.fogEnd = FOG_END;
  }

  let t = 0;
  const observer = scene.onBeforeRenderObservable.add(() => {
    const dt = scene.getEngine().getDeltaTime() / 1000;
    t += dt;
    const c = cam();
    if (!c) return;
    const p = getPos();
    const sw = snow ? snowWeight(p.x, p.z) : 0;     // 0 = Doom, 1 = snow, where she stands right now

    // fog: colour and distances slide between the two lands
    if (USE_FOG) {
      Color3.LerpToRef(DOOM_FOG, SNOW_FOG, sw, scene.fogColor);
      scene.fogStart = FOG_START + (SNOW_FOG_START - FOG_START) * sw;
      scene.fogEnd = FOG_END + (SNOW_FOG_END - FOG_END) * sw;
    }
    skyMat.setFloat("time", t % 1066.667);   // wraps without a jump
    skyMat.setFloat("sw", sw);
    if (USE_LIGHTS) {
      if (hemi) {
        hemi.intensity = L.hemiI[0] + (L.hemiI[1] - L.hemiI[0]) * sw;
        Color3.LerpToRef(L.hemiD[0], L.hemiD[1], sw, hemi.diffuse);
        Color3.LerpToRef(L.hemiG[0], L.hemiG[1], sw, hemi.groundColor);
      }
      if (sun) {
        sun.intensity = L.sunI[0] + (L.sunI[1] - L.sunI[0]) * sw;
        Color3.LerpToRef(L.sunD[0], L.sunD[1], sw, sun.diffuse);
      }
    }
    if (ps) { dustPos.copyFrom(c.position); ps.emitRate = DUST_RATE * (1 - sw); }
    if (snow) snow.update(p, c.position, sw);
    if (board) board.update(dt, p, c);
  });

  // call this to remove Planet Doom again
  function disposeDoom() {
    scene.onBeforeRenderObservable.remove(observer);
    dome.dispose();
    skyMat.dispose();
    noiseTex.dispose();
    if (ps) { ps.stop(); ps.dispose(); }
    if (dotTex) dotTex.dispose();
    if (snow) snow.dispose();
    if (board) board.dispose();
    if (saved.hemi && hemi) { hemi.intensity = saved.hemi.i; hemi.diffuse = saved.hemi.d; hemi.groundColor = saved.hemi.g; }
    if (saved.sun && sun) { sun.intensity = saved.sun.i; sun.diffuse = saved.sun.d; sun.direction = saved.sun.dir; }
    scene.fogMode = oldFog.mode;
    scene.fogColor = oldFog.color;
    scene.fogStart = oldFog.start;
    scene.fogEnd = oldFog.end;
  }
  disposeDoom.tileFactory = snow ? snow.tileFactory : null;   // zones.js passes this to startChunks()
  return disposeDoom;
}