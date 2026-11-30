// src/biome.js
// One shared "where is snow?" map for the whole planet. Everything (ground tiles, trees, sky,
// fog, lights, particles) reads snowWeight(x, z): 0 = pure Doom, 1 = pure snow, in between = blend.
// It is pure math (no Babylon), and depends only on world position, so tiles can be thrown away
// and rebuilt at any time and always come out identical.

// ---- numbers you can change ----
export const TILE = 20;               // must match the zone's tile size (zones.js: tile: 20)
const PATCH_SCALE = 0.0032;           // lower = bigger snow patches (0.0032 is about 300 m wide)
const PATCH_FROM = 0.45;              // noise value where snow starts to appear
const PATCH_TO = 0.64;                // noise value where it is fully snow (wider gap = longer, gentler blend)
const PATCH_OFFSET_X = 10.4;          // moves the whole snow map around (try other numbers to get a different layout)
const PATCH_OFFSET_Z = 25.5;
const SPAWN_CLEAR_NEAR = 1100;   // was 35
const SPAWN_CLEAR_FAR  = 1300;   // was 80
const HILL_BASE = 2.0;                // average height of snow land above Doom ground (meters)
const HILL_AMOUNT = 4.5;              // how much the snow land rolls up and down (meters)
// --------------------------------

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function hash(x, z) { const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return n - Math.floor(n); }
export function vnoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash(xi, zi), b = hash(xi + 1, zi), c = hash(xi, zi + 1), d = hash(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x, z, o) {
  let a = 0.5, f = 1, s = 0, n = 0;
  for (let i = 0; i < o; i++) { s += a * vnoise(x * f + i * 17.3, z * f - i * 9.1); n += a; a *= 0.5; f *= 2.03; }
  return s / n;
}

// 0 = Doom, 1 = snow. Smooth everywhere, so walking across it never jumps.
export function snowWeight(x, z) {
  const patch = sstep(PATCH_FROM, PATCH_TO, fbm(x * PATCH_SCALE + PATCH_OFFSET_X, z * PATCH_SCALE + PATCH_OFFSET_Z, 3));
  if (patch <= 0) return 0;
  return patch * sstep(SPAWN_CLEAR_NEAR, SPAWN_CLEAR_FAR, Math.hypot(x, z));
}

// Height of the ground at (x, z). Exactly 0 (Doom's flat ground) wherever the weight is 0, and it
// rises gradually with the weight, so the two grounds meet with no step and no cliff.
// Writes the weight and the height into out.w and out.h (no allocations, it is called a lot).
export function sample(x, z, out) {
  const w = snowWeight(x, z);
  out.w = w;
  if (w <= 0) { out.h = 0; return out; }
  const hills = HILL_BASE + (fbm(x * 0.011 + 10, z * 0.011 + 3, 3) - 0.5) * HILL_AMOUNT +
    Math.pow(fbm(x * 0.03 + z * 0.01, z * 0.05 - x * 0.01, 2), 2) * 1.0;
  out.h = w * Math.max(hills, 0);
  return out;
}