// src/sky.js  (replaces the .env sky: no big cubemap, tiny cost on phone)
// Procedural cloud dome + real Nigeria time (sun, moon, stars) + real Abuja weather + cloud name.
import {
  Effect, ShaderMaterial, StandardMaterial, MeshBuilder, Mesh, Color3, Vector3, Scene,
  RawTexture, DynamicTexture, Texture, ImageProcessingConfiguration
} from "@babylonjs/core";

// ---- switches ----
const USE_SUN = true;     // move the "sun" light to match the sun / moon in the sky
const USE_FOG = false;    // fog on the ground
const SHOW_NAME = true;   // cloud name with a Christmas hat
const REAL_SKY = false;   // true = real Abuja time + real Abuja weather. false = always a normal sunny day (DEFAULT_HOUR, no weather request)
// ---- numbers you can change ----
const TEST_HOUR = null;   // set to 2, 7, 12, 18 to test a time. null = real time
const DEFAULT_HOUR = 12;  // the hour of the sunny day used when REAL_SKY is false (12 = noon)
const LAT = 9.0765, LON = 7.3986;   // Abuja (weather comes from here)
const COVERAGE = 0.47;    // start cloud amount (LOWER = MORE clouds), weather changes it
const WIND = 1;           // cloud speed
const FOG_START = 20;
const FOG_END = 160;
const FOG_COLOR = new Color3(0.72, 0.78, 0.85);
// ---- name in the sky ----
const NAME = "bluey";
const NAME_AZIMUTH = 180;  // which way to look to see it (180 = where the camera starts)
const NAME_ELEVATION = 30; // degrees above the horizon
const NAME_WIDTH = 360;    // size (bigger = larger name)
// --------------------------------

// the switch: can also be flipped while the game runs, see setRealSky() below
let realSky = REAL_SKY;
export function setRealSky(on) {
  realSky = !!on;
  window.dispatchEvent(new Event("sky-mode"));   // initSky listens and updates the sky at once
}
window.setRealSky = setRealSky;   // in the console: setRealSky(true) / setRealSky(false)

// hour of the day in Nigeria (UTC+1), for example 14.5 = 2:30 pm
// (when the switch is off this always returns DEFAULT_HOUR)
export function getNigeriaHour() {
  if (TEST_HOUR !== null) return TEST_HOUR;
  if (!realSky) return DEFAULT_HOUR;
  const d = new Date();
  return (d.getUTCHours() + 1) % 24 + d.getUTCMinutes() / 60;
}

const VERT = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vP;
void main(){ vP = position / 1400.0; gl_Position = worldViewProjection * vec4(position, 1.0); }`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vP;
uniform float coverage, gloom;
uniform vec3 sunDir;
uniform vec2 drift[4];
uniform sampler2D noiseTex;

float noise(vec2 p){
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  vec4 c = texture2D(noiseTex, (mod(i, 256.0) + 0.5) / 256.0);
  return mix(mix(c.r, c.g, f.x), mix(c.b, c.a, f.x), f.y);
}
float fbm(vec2 p){
  mat2 r = mat2(1.6, 1.2, -1.2, 1.6);
  float v = 0.5 * noise(p + drift[0]);  p = r * p;
  v += 0.25 * noise(p + drift[1]);      p = r * p;
  v += 0.125 * noise(p + drift[2]);
  return v + 0.0625;
}
void main(){
  vec3 d = normalize(vP);
  vec3 sun = normalize(sunDir);
  vec3 moon = -sun;
  float day = smoothstep(0.0, 0.4, sun.y);
  float night = 1.0 - smoothstep(-0.25, 0.05, sun.y);

  vec3 zen = mix(vec3(0.05, 0.07, 0.18), vec3(0.15, 0.35, 0.75), day);
  vec3 hor = mix(vec3(0.9, 0.5, 0.3), vec3(0.72, 0.84, 0.96), day);
  zen = mix(zen, vec3(0.01, 0.015, 0.05), night);
  hor = mix(hor, vec3(0.04, 0.06, 0.13), night);
  // rainy / cloudy weather makes the sky grey
  vec3 grey = vec3(0.45, 0.5, 0.55) * (1.0 - night * 0.85);
  zen = mix(zen, grey, gloom * 0.6);
  hor = mix(hor, grey, gloom * 0.6);
  vec3 sky = mix(hor, zen, sqrt(clamp(d.y, 0.0, 1.0)));

  // round sun
  float s = clamp(dot(d, sun), 0.0001, 1.0);
  vec3 diff = d - sun;
  float glow = exp(-dot(diff, diff) * 300.0);
  sky += vec3(1.0, 0.7, 0.4) * (pow(s, 8.0) * 0.3 + glow * 3.0) * (1.0 - night) * (1.0 - gloom * 0.7);

  // moon and stars (only at night)
  if (night > 0.01 && d.y > 0.0) {
    vec3 dm = d - moon;
    float md = dot(dm, dm);
    float disk = 1.0 - smoothstep(0.0007, 0.0010, md);
    float halo = exp(-md * 250.0) * 0.35;
    vec2 sp = d.xz / (d.y + 0.25) * 70.0;
    vec4 sc = texture2D(noiseTex, (mod(floor(sp), 256.0) + 0.5) / 256.0);
    float star = step(0.985, sc.r) * (1.0 - smoothstep(0.1, 0.3, length(fract(sp) - 0.5)));
    sky += (vec3(0.95, 0.97, 1.0) * (disk + halo) + vec3(star) * 0.9)
           * night * (1.0 - gloom) * smoothstep(0.0, 0.1, d.y);
  }
  vec3 col = sky;

  if (d.y > 0.0) {
    vec2 p = d.xz / (d.y * 0.7 + 0.3) * 1.4;
    float r0 = fbm(p);

    // only do the expensive lighting where there is cloud
    if (r0 > coverage) {
      vec2 ls = sun.xz / (length(sun.xz) + 0.001) * 0.08;
      vec2 up = -p / (length(p) + 0.001) * 0.12;
      float r1 = fbm(p + ls);
      float r2 = fbm(p + up);

      float den  = smoothstep(coverage, coverage + 0.12, r0);
      float core = smoothstep(coverage + 0.05, coverage + 0.35, r0);
      float side = clamp((r1 - r0) * 6.0, -1.0, 1.0);
      float top  = clamp((r0 - r2) * 8.0, -1.0, 1.0);
      float light = clamp(0.6 - side * 0.3 + top * 0.4 - core * 0.3, 0.0, 1.0);

      vec3 litCol = mix(vec3(1.0, 0.6, 0.35), vec3(1.0, 0.97, 0.9), day);
      vec3 shadowCol = mix(vec3(0.25, 0.2, 0.3), vec3(0.35, 0.4, 0.5), day);
      litCol = mix(litCol, vec3(0.22, 0.27, 0.4), night);
      shadowCol = mix(shadowCol, vec3(0.03, 0.04, 0.08), night);
      vec3 cc = mix(shadowCol, litCol, light);
      cc += vec3(1.0, 0.9, 0.8) * (1.0 - core) * 0.2 * day;
      cc = mix(cc, cc * vec3(0.55, 0.58, 0.62), gloom);

      float a = den * smoothstep(0.0, 0.08, d.y);
      cc = mix(hor, cc, smoothstep(0.0, 0.12, d.y));
      col = mix(sky, cc, a);
    }
  } else {
    col = hor;
  }
  // tiny dither hides colour bands on phone screens
  float g = texture2D(noiseTex, gl_FragCoord.xy / 256.0).r;
  col += (g - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

// 256 x 256 random texture. Each pixel stores the 4 corners of one noise cell.
function makeNoiseData() {
  const N = 256;
  const v = new Uint8Array(N * N);
  let seed = 1234;
  for (let i = 0; i < v.length; i++) {
    seed = (seed * 16807) % 2147483647;
    v[i] = seed % 256;
  }
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const x1 = (x + 1) % N, y1 = (y + 1) % N;
      data.set([v[y * N + x], v[y * N + x1], v[y1 * N + x], v[y1 * N + x1]], (y * N + x) * 4);
    }
  }
  return data;
}

export function initSky(scene) {
  Effect.ShadersStore.cloudSkyVertexShader = VERT;
  Effect.ShadersStore.cloudSkyFragmentShader = FRAG;

  const toSun = new Vector3(0, 1, 0);

  const mat = new ShaderMaterial("cloudSky", scene, "cloudSky", {
    attributes: ["position"],
    uniforms: ["worldViewProjection", "coverage", "gloom", "sunDir", "drift"],
    samplers: ["noiseTex"]
  });
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  mat.fogEnabled = false;
  mat.setFloat("coverage", COVERAGE);
  mat.setFloat("gloom", 0);
  mat.setVector3("sunDir", toSun);
  mat.setTexture("noiseTex", RawTexture.CreateRGBATexture(
    makeNoiseData(), 256, 256, scene, false, false, Texture.NEAREST_SAMPLINGMODE));

  const dome = MeshBuilder.CreateSphere("skyDome",
    { diameter: 2800, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);   // camera.maxZ is 3000
  dome.material = mat;
  dome.infiniteDistance = true;   // follows the camera
  dome.isPickable = false;
  dome.applyFog = false;

  // ---- real time: sun and moon position ----
  const light = USE_SUN ? scene.getLightByName("sun") : null;
  const baseIntensity = light ? light.intensity : 1;
  function updateTime() {
    const h = getNigeriaHour();
    const e = 60 * Math.sin(Math.PI * (h - 6) / 12) * Math.PI / 180;   // up 6am-6pm, down at night
    const a = (90 + 15 * (h - 6)) * Math.PI / 180;
    toSun.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    mat.setVector3("sunDir", toSun);
    if (light) {
      light.direction = toSun.y > 0 ? toSun.scale(-1) : toSun.clone();   // night = moonlight
      light.intensity = baseIntensity * Math.max(0.12, Math.min(1, toSun.y * 3));
    }
  }

  // ---- real weather (Abuja) ----
  let coverage = COVERAGE, gloom = 0;
  let targetCoverage = COVERAGE, targetGloom = 0;
  async function updateWeather() {
    if (!realSky) { targetCoverage = COVERAGE; targetGloom = 0; return; }   // normal sunny day, no request
    try {
      const r = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + LAT +
        "&longitude=" + LON + "&current=cloud_cover,weather_code");
      const w = (await r.json()).current;
      const c = w.cloud_cover / 100;
      const rainy = w.weather_code >= 51;
      targetCoverage = rainy ? 0.25 : 0.6 - 0.35 * c;
      targetGloom = rainy ? 0.7 : 0.3 * c;
    } catch (err) { /* no internet: keep the normal sky */ }
  }

  updateTime();
  updateWeather();
  setInterval(updateTime, 60000);        // every minute
  setInterval(updateWeather, 900000);    // every 15 minutes
  window.addEventListener("sky-mode", () => { updateTime(); updateWeather(); });   // the switch was flipped

  // move the clouds; each layer wraps at 256 so numbers never grow large
  const drift = new Array(8).fill(0);
  let t = 0;
  scene.onBeforeRenderObservable.add(() => {
    t += scene.getEngine().getDeltaTime() / 1000 * WIND;
    let x = t * 0.03, y = t * 0.01;
    for (let i = 0; i < 4; i++) {
      drift[i * 2] = x % 256;
      drift[i * 2 + 1] = y % 256;
      [x, y] = [1.6 * x - 1.2 * y, 1.2 * x + 1.6 * y];
    }
    mat.setArray2("drift", drift);
    coverage += (targetCoverage - coverage) * 0.02;   // smooth weather change
    gloom += (targetGloom - gloom) * 0.02;
    mat.setFloat("coverage", coverage);
    mat.setFloat("gloom", gloom);
  });

  if (SHOW_NAME) addCloudName(scene);

  if (USE_FOG) {
    scene.fogMode = Scene.FOGMODE_LINEAR;
    scene.fogStart = FOG_START;
    scene.fogEnd = FOG_END;
    scene.fogColor = FOG_COLOR;
  }
}

// ---------- name in the clouds ----------
// Drawn once into one texture on one flat plane: very cheap on phones.
function addCloudName(scene) {
  const tex = new DynamicTexture("nameTex", { width: 1024, height: 512 }, scene, true);
  const g = tex.getContext();
  if (scene.useRightHandedSystem) {   // your game is right-handed: flip so it is not mirrored
    g.translate(1024, 0);
    g.scale(-1, 1);
  }
  drawName(g, NAME);
  tex.update();
  tex.hasAlpha = true;

  const mat = new StandardMaterial("nameMat", scene);
  mat.disableLighting = true;
  mat.imageProcessingConfiguration = new ImageProcessingConfiguration();   // no tone mapping: stays bright white
  mat.diffuseColor = Color3.Black();
  mat.emissiveTexture = tex;
  mat.opacityTexture = tex;
  mat.backFaceCulling = false;
  mat.fogEnabled = false;

  const plane = MeshBuilder.CreatePlane("skyName", { width: NAME_WIDTH, height: NAME_WIDTH / 2 }, scene);
  plane.material = mat;
  plane.infiniteDistance = true;
  plane.isPickable = false;
  plane.applyFog = false;

  const e = NAME_ELEVATION * Math.PI / 180;
  const a = NAME_AZIMUTH * Math.PI / 180;
  const pos = new Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).scale(800);
  plane.position.copyFrom(pos);
  plane.rotation.set(-e, a, 0);

  let t = 0;
  scene.onBeforeRenderObservable.add(() => {
    t += scene.getEngine().getDeltaTime() / 1000;
    plane.position.y = pos.y + Math.sin(t * 0.6) * 4;   // gentle float
  });
}

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
}

function drawName(g, text) {
  const K = 32, CX = 512, CY = 290;   // pixels per unit, centre of the name

  // find the filled pixels of the word
  const tg = makeCanvas(600, 240).getContext("2d", { willReadFrequently: true });
  tg.font = "bold 180px Arial";
  tg.textAlign = "center";
  tg.textBaseline = "middle";
  tg.lineWidth = 3;
  tg.lineJoin = "round";
  tg.strokeText(text, 300, 120, 560);
  tg.fillText(text, 300, 120, 560);
  const data = tg.getImageData(0, 0, 600, 240).data;
  const points = [];
  for (let y = 0; y < 240; y += 6)
    for (let x = 0; x < 600; x += 6)
      if (data[(y * 600 + x) * 4 + 3] > 128)
        points.push({ x: (x - 300) / 20, y: (120 - y) / 20 });

  // soft cloud puffs
  const puff = makeCanvas(128, 128);
  const pg = puff.getContext("2d");
  const grad = pg.createRadialGradient(64, 64, 8, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,255,255,0.95)");
  grad.addColorStop(0.55, "rgba(255,255,255,0.55)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  pg.fillStyle = grad;
  pg.fillRect(0, 0, 128, 128);

  g.clearRect(0, 0, 1024, 512);
  const put = (img, x, y, size) =>
    g.drawImage(img, CX + (x - size / 2) * K, CY - (y + size / 2) * K, size * K, size * K);
  const rand = (n) => (Math.random() - 0.5) * n;
  for (const p of points) put(puff, p.x + rand(0.2), p.y + rand(0.2), 0.75 + Math.random() * 0.4);

  // hat on the tip of the first letter
  const left = Math.min(...points.map((p) => p.x));
  const stem = points.filter((p) => p.x < left + 2.2);
  const stemTop = Math.max(...stem.map((p) => p.y));
  const tip = stem.filter((p) => p.y > stemTop - 0.5);
  const tipX = tip.reduce((sum, p) => sum + p.x, 0) / tip.length;
  put(drawHat(), tipX + 5 * 0.08, stemTop + 5 * 0.21, 5);
}

function drawHat() {
  const c = makeCanvas(512, 512);
  const g = c.getContext("2d");

  // red floppy body, folding over to the right
  const red = g.createLinearGradient(90, 90, 420, 380);
  red.addColorStop(0, "#f2453a");
  red.addColorStop(0.55, "#d6121a");
  red.addColorStop(1, "#8e060d");
  g.fillStyle = red;
  g.beginPath();
  g.moveTo(80, 375);
  g.bezierCurveTo(95, 230, 150, 105, 270, 90);
  g.bezierCurveTo(370, 80, 440, 170, 455, 310);
  g.lineTo(420, 320);
  g.bezierCurveTo(405, 260, 385, 225, 350, 210);
  g.bezierCurveTo(355, 265, 365, 320, 375, 375);
  g.closePath();
  g.fill();

  // soft fold shadow
  g.strokeStyle = "rgba(100,0,0,0.35)";
  g.lineWidth = 12;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(350, 210);
  g.bezierCurveTo(320, 170, 270, 160, 220, 185);
  g.stroke();

  // fluffy white fur made of many small soft dots
  function fur(x, y, r) {
    const f = g.createRadialGradient(x - r * 0.3, y - r * 0.3, 1, x, y, r);
    f.addColorStop(0, "rgba(255,255,255,1)");
    f.addColorStop(0.7, "rgba(244,244,246,0.95)");
    f.addColorStop(1, "rgba(215,215,225,0)");
    g.fillStyle = f;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  function fluff(cx, cy, rx, ry, count) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * 6.28, d = Math.sqrt(Math.random());
      fur(cx + Math.cos(a) * d * rx, cy + Math.sin(a) * d * ry, 9 + Math.random() * 12);
    }
  }
  for (let x = 75; x <= 380; x += 12) {          // thick band, slightly arched
    const y = 395 - Math.sin(((x - 75) / 305) * Math.PI) * 28;
    fur(x, y, 40);
    fluff(x, y, 22, 34, 12);
  }
  fur(442, 335, 52);                             // pom-pom
  fluff(442, 335, 44, 44, 90);

  return c;
}