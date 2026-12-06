// src/doom.js
// Planet Doom: swirling teal mist sky, dark snowy boulders, drifting dust, cold lights, teal haze,
// and now SNOW LANDS: patches of the planet that are snow-covered pine forest.
// You walk from one land into the other on one continuous ground. Everything below blends by
// snowWeight(player position): 0 = Doom, 1 = snow (see biome.js).
// initDoom(scene, { getPos }) builds it and RETURNS a function that removes everything again
// (zones.js calls it when she leaves the planet). That function also carries .tileFactory,
// which zones.js hands to startChunks() so the snow ground gets streamed like the Doom ground.
import { Effect, ShaderMaterial, Mesh, MeshBuilder, Vector2, Vector3, Color3, Color4, ParticleSystem, DynamicTexture } from "@babylonjs/core";
import { snowWeight } from "./biome.js";
import { createSnow } from "./snow.js";
import { createLeaderboard } from "./leaderboard.js";

// ---- switches ----
const USE_BOULDERS = true;  // dark snowy rocks around the spawn (decoration only, no collision)
const USE_DUST = true;      // pale dust drifting around you (fades out inside the snow lands)
const USE_LIGHTS = true;    // make the character lighting cold and dim to match the sky
const USE_FOG = true;       // the far ground fades into the haze
const USE_BOARD = true;     // the HIGH SCORES tower that follows the player (only exists in Planet Doom)
const USE_SNOW = true;      // the snow lands (set false to get the old Doom back, nothing else changes)
// ---- numbers you can change ----
const GROUND_Y = 0;                    // height of the ground
const BOULDER_COUNT = 18;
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

const NOISE = `
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p){ float v = 0.0, a = 0.5; mat2 r = mat2(1.6, 1.2, -1.2, 1.6); for (int i = 0; i < 5; i++){ v += a * noise(p); p = r * p; a *= 0.5; } return v; }`;

const v3 = a => "vec3(" + a.map(x => x.toFixed(3)).join(", ") + ")";

// ---------- sky ----------
const SKY_VERT = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vP;
void main(){ vP = position; gl_Position = worldViewProjection * vec4(position, 1.0); }`;

// sw = snow weight: 0 is the Doom sky, 1 is a pale overcast sky. Same cloud maths for both, so no extra cost.
const SKY_FRAG = `
precision highp float;
varying vec3 vP;
uniform float time;
uniform float sw;
` + NOISE + `
void main(){
  vec3 d = normalize(vP);
  vec3 fogc = mix(${FOGC}, ${SNOW_FOGC}, sw);
  vec3 top = mix(vec3(0.006, 0.02, 0.035), vec3(0.50, 0.60, 0.74), sw);
  vec3 col = mix(fogc, top, pow(clamp(d.y, 0.0, 1.0), 0.35));
  float up = smoothstep(0.0, 0.07, d.y);
  float ga = acos(clamp(dot(d, normalize(${v3(GLOW_DIR)})), -1.0, 1.0));
  float fa = acos(clamp(dot(d, normalize(${v3(FIRE_DIR)})), -1.0, 1.0));
  col += vec3(0.35, 0.75, 0.85) * exp(-ga * 2.8) * 0.9 * up * (1.0 - sw);      // misty glow
  col += vec3(1.0, 0.32, 0.08) * exp(-fa * 7.0) * 0.8 * up * (1.0 - sw);       // distant fire
  if (d.y > 0.0) {
    vec2 p = d.xz / (d.y * 0.6 + 0.25) * 1.1 + vec2(time * 0.015, time * 0.006);
    vec2 w = vec2(fbm(p * 0.7 + 3.0), fbm(p * 0.7 + 9.0));
    float f = fbm(p + w * 1.4);
    float den = smoothstep(0.35 - 0.1 * sw, 0.78 - 0.18 * sw, f);
    float lit = clamp(exp(-ga * 1.6) * 1.3 + f * 0.3, 0.0, 1.0);
    vec3 ccD = mix(vec3(0.012, 0.05, 0.07), vec3(0.28, 0.68, 0.78), lit);
    ccD += vec3(1.0, 0.3, 0.08) * exp(-fa * 5.0) * 0.35;
    vec3 ccS = mix(vec3(0.62, 0.68, 0.78), vec3(0.90, 0.93, 0.97), clamp(f * 1.1, 0.0, 1.0));
    vec3 cc = mix(ccD, ccS, sw);
    col = mix(col, cc, den * smoothstep(0.0, 0.09, d.y));
  } else { col = fogc; }
  gl_FragColor = vec4(col, 1.0);
}`;

// ---------- boulders: dark rock, snow on top, cyan rim light ----------
const PROP_VERT = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
uniform mat4 world, viewProjection;
varying vec3 vN, vRel, vWp, vC;
void main(){
  vec4 wp = world * vec4(position, 1.0);
  vWp = wp.xyz; vC = world[3].xyz; vRel = wp.xyz - vC;
  vN = (world * vec4(normal, 0.0)).xyz;
  gl_Position = viewProjection * wp;
}`;

// the haze now uses the SAME colour and distances as the scene fog (fed in every frame), so
// boulders fade out exactly like the ground does
const PROP_FRAG = `
precision highp float;
varying vec3 vN, vRel, vWp, vC;
uniform vec3 camPos;
uniform vec3 fogC;
uniform vec2 fogSE;
` + NOISE + `
void main(){
  vec3 n = normalize(vN);
  float sd = fract(vC.x * 0.137 + vC.z * 0.211) * 50.0;
  vec3 rock = vec3(0.05, 0.055, 0.065) * (0.6 + 0.8 * noise(vRel.xz * 0.9 + vRel.y * 0.6 + sd));
  vec3 c = mix(rock, vec3(0.55, 0.62, 0.68), smoothstep(0.4, 0.75, n.y + noise(vRel.xz * 1.5 + sd) * 0.3));
  c += vec3(0.12, 0.36, 0.44) * pow(1.0 - abs(dot(n, normalize(camPos - vWp))), 2.5) * 0.5;
  c = mix(c, fogC, clamp((length(vWp - camPos) - fogSE.x) / (fogSE.y - fogSE.x), 0.0, 1.0));
  gl_FragColor = vec4(c, 1.0);
}`;

export function initDoom(scene, opts = {}) {
  Effect.ShadersStore.doomSkyVertexShader = SKY_VERT;
  Effect.ShadersStore.doomSkyFragmentShader = SKY_FRAG;
  Effect.ShadersStore.doomPropVertexShader = PROP_VERT;
  Effect.ShadersStore.doomPropFragmentShader = PROP_FRAG;

  const cam = () => scene.activeCamera;
  const getPos = opts.getPos || (() => (cam() ? cam().position : { x: 0, z: 0 }));

  // sky dome (follows the camera)
  const skyMat = new ShaderMaterial("doomSkyMat", scene, "doomSky", { attributes: ["position"], uniforms: ["worldViewProjection", "time", "sw"] });
  skyMat.backFaceCulling = false;
  skyMat.setFloat("sw", 0);
  const dome = MeshBuilder.CreateSphere("doomDome", { diameter: 2800, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);
  dome.material = skyMat;
  dome.infiniteDistance = true;
  dome.isPickable = false;
  dome.applyFog = false;

  // boulders (around the spawn, which is always Doom land)
  const propMat = new ShaderMaterial("doomPropMat", scene, "doomProp", { attributes: ["position", "normal"], uniforms: ["world", "viewProjection", "camPos", "fogC", "fogSE"] });
  propMat.backFaceCulling = false;
  const rocks = [];
  if (USE_BOULDERS) {
    let seed = 11;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < BOULDER_COUNT; i++) {
      const a = rnd() * Math.PI * 2, dist = 8 + rnd() * 45;
      const r = MeshBuilder.CreateIcoSphere("doomRock" + i, { radius: 1, subdivisions: 2 }, scene);
      r.scaling.set(1 + rnd() * 3.5, 0.6 + rnd() * 2.2, 1 + rnd() * 3.5);
      r.rotation.y = rnd() * 6;
      r.position.set(Math.sin(a) * dist, GROUND_Y + r.scaling.y * 0.3, Math.cos(a) * dist);
      r.material = propMat;
      r.isPickable = false;
      rocks.push(r);
    }
  }

  // drifting dust around the camera (its own position vector, so it never depends on a camera object)
  const dustPos = new Vector3();
  const DUST_RATE = 90;
  let ps = null, dotTex = null;
  if (USE_DUST) {
    dotTex = new DynamicTexture("doomDot", 64, scene, false);
    const ctx = dotTex.getContext(), g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64); dotTex.update();
    ps = new ParticleSystem("doomDust", 1200, scene);
    ps.particleTexture = dotTex;
    ps.emitter = dustPos;
    ps.minEmitBox = new Vector3(-35, -1.5, -35); ps.maxEmitBox = new Vector3(35, 22, 35);
    ps.color1 = new Color4(0.5, 0.9, 1, 0.8); ps.color2 = new Color4(0.3, 0.7, 0.9, 0.6); ps.colorDead = new Color4(0.1, 0.3, 0.4, 0);
    ps.minSize = 0.03; ps.maxSize = 0.1; ps.minLifeTime = 5; ps.maxLifeTime = 10; ps.emitRate = DUST_RATE;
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

  const fogSE = new Vector2(FOG_START, FOG_END);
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
    skyMat.setFloat("time", t);
    skyMat.setFloat("sw", sw);
    propMat.setVector3("camPos", c.position);
    propMat.setColor3("fogC", scene.fogColor);
    fogSE.set(scene.fogStart, scene.fogEnd);
    propMat.setVector2("fogSE", fogSE);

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
    rocks.forEach(r => r.dispose());
    propMat.dispose();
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