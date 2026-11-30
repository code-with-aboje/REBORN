// src/sky.js  (replaces the .env sky: no big cubemap, tiny cost on phone)
// Procedural cloud dome + sun light direction + optional ground fog.
import { Effect, ShaderMaterial, MeshBuilder, Mesh, Color3, Vector3, Scene } from "@babylonjs/core";

// ---- switches ----
const USE_SUN = true;     // move the "sun" light to match the sun in the sky
const USE_FOG = false;    // fog on the ground
// ---- numbers you can change ----
const SUN_ELEVATION = 45; // degrees above the horizon (5 = sunset, 80 = noon)
const SUN_AZIMUTH = 0;    // which way the sun is (0, 90, 180, 270)
const COVERAGE = 0.47;     // LOWER = MORE clouds (0.25 overcast, 0.5 few)
const WIND = 1;           // cloud speed
const FOG_START = 20;
const FOG_END = 160;
const FOG_COLOR = new Color3(0.72, 0.78, 0.85);
// --------------------------------

const VERT = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vP;
void main(){ vP = position; gl_Position = worldViewProjection * vec4(position, 1.0); }`;

const FRAG = `
precision highp float;
varying vec3 vP;
uniform float time, coverage;
uniform vec3 sunDir;
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5; mat2 r = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++){ v += a * noise(p); p = r * p; a *= 0.5; }
  return v;
}
void main(){
  vec3 d = normalize(vP);
  vec3 sun = normalize(sunDir);
  float day = smoothstep(0.0, 0.4, sun.y);
  vec3 zen = mix(vec3(0.05, 0.07, 0.18), vec3(0.15, 0.35, 0.75), day);
  vec3 hor = mix(vec3(0.9, 0.5, 0.3), vec3(0.72, 0.84, 0.96), day);
  vec3 sky = mix(hor, zen, pow(clamp(d.y, 0.0, 1.0), 0.5));
  float s = max(dot(d, sun), 0.0);
  sky += vec3(1.0, 0.7, 0.4) * (pow(s, 8.0) * 0.3 + pow(s, 600.0) * 3.0);
  vec3 col = sky;
  if (d.y > 0.0) {
   vec2 p = d.xz / (d.y * 0.7 + 0.3) * 1.4;
vec2 w = vec2(time * 0.03, time * 0.01);
vec2 ls = normalize(sun.xz + 0.0001) * 0.08;
vec2 up = -normalize(p + 0.0001) * 0.12;

float r0 = fbm(p + w);          // cloud here
float r1 = fbm(p + ls + w);     // toward the sun
float r2 = fbm(p + up + w);     // cloud above this spot

float den  = smoothstep(coverage, coverage + 0.12, r0);
float core = smoothstep(coverage + 0.05, coverage + 0.35, r0);
float side = clamp((r1 - r0) * 6.0, -1.0, 1.0);
float top  = clamp((r0 - r2) * 8.0, -1.0, 1.0);
float light = clamp(0.6 - side * 0.3 + top * 0.4 - core * 0.3, 0.0, 1.0);

    vec3 litCol = mix(vec3(1.0, 0.6, 0.35), vec3(1.0, 0.97, 0.9), day);
    vec3 shadowCol = mix(vec3(0.25, 0.2, 0.3), vec3(0.35, 0.4, 0.5), day);
    vec3 cc = mix(shadowCol, litCol, light);
    cc += vec3(1.0, 0.9, 0.8) * (1.0 - core) * 0.2 * day;           // bright thin edges

    float a = den * smoothstep(0.0, 0.08, d.y);
    cc = mix(hor, cc, smoothstep(0.0, 0.12, d.y));
    col = mix(sky, cc, a);
  } else {
    col = hor;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export function initSky(scene) {
  Effect.ShadersStore.cloudSkyVertexShader = VERT;
  Effect.ShadersStore.cloudSkyFragmentShader = FRAG;

  const e = SUN_ELEVATION * Math.PI / 180;
  const a = SUN_AZIMUTH * Math.PI / 180;
  const toSun = new Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));

  const mat = new ShaderMaterial("cloudSky", scene, "cloudSky", {
    attributes: ["position"],
    uniforms: ["worldViewProjection", "time", "coverage", "sunDir"]
  });
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  mat.fogEnabled = false;
  mat.setFloat("coverage", COVERAGE);
  mat.setVector3("sunDir", toSun);

  const dome = MeshBuilder.CreateSphere("skyDome",
    { diameter: 2800, segments: 16, sideOrientation: Mesh.BACKSIDE }, scene);   // camera.maxZ is 3000
  dome.material = mat;
  dome.infiniteDistance = true;   // follows the camera
  dome.isPickable = false;
  dome.applyFog = false;

  let t = 0;
  scene.onBeforeRenderObservable.add(() => {
    t += scene.getEngine().getDeltaTime() / 1000 * WIND;
    mat.setFloat("time", t);
  });

  if (USE_SUN) {
    const sun = scene.getLightByName("sun");
    if (sun) sun.direction = toSun.scale(-1);
  }

  if (USE_FOG) {
    scene.fogMode = Scene.FOGMODE_LINEAR;
    scene.fogStart = FOG_START;
    scene.fogEnd = FOG_END;
    scene.fogColor = FOG_COLOR;
  }
}