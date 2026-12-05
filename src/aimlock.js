// AIM LOCK: is the crosshair on an enemy's body right now? (the crosshair dot turns red only then)
// It uses the SAME body shape the server uses to count a hit (server.js: BODY_STAND / BODY_CROUCH / BODY_LAY),
// so red means "a shot fired now would hit". If you change those numbers in server.js, change them here too.
const BODY_STAND = { len: 1.8, r: 0.38 };
const BODY_CROUCH = { len: 1.2, r: 0.38 };            // also used while sliding
const BODY_LAY = { len: 2.0, r: 0.4, y: 0.3 };        // lying down: flat along the way he faces, centred on his position

// ray (o, d) against a capsule from A to B with radius r. returns the distance to the hit, or -1 for a miss
function rayCapsule(o, d, A, B, r) {
  const bax = B.x - A.x, bay = B.y - A.y, baz = B.z - A.z;
  const oax = o.x - A.x, oay = o.y - A.y, oaz = o.z - A.z;
  const baba = bax * bax + bay * bay + baz * baz;
  const bard = bax * d.x + bay * d.y + baz * d.z;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = d.x * oax + d.y * oay + d.z * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  const a = baba - bard * bard;
  const b = baba * rdoa - baoa * bard;
  const c = baba * oaoa - baoa * baoa - r * r * baba;
  const h = b * b - a * c;
  if (h < 0) return -1;
  const sphere = (P) => {                      // ray against one rounded end
    const px = o.x - P.x, py = o.y - P.y, pz = o.z - P.z;
    const bb = d.x * px + d.y * py + d.z * pz;
    const hh = bb * bb - (px * px + py * py + pz * pz - r * r);
    if (hh < 0) return -1;
    const t = -bb - Math.sqrt(hh);
    return t >= 0 ? t : -1;
  };
  if (a < 1e-9) {                              // ray runs along the tube: only the ends can be hit
    const t1 = sphere(A), t2 = sphere(B);
    return t1 < 0 ? t2 : t2 < 0 ? t1 : Math.min(t1, t2);
  }
  const t = (-b - Math.sqrt(h)) / a;
  const y = baoa + t * bard;
  if (y > 0 && y < baba) return t >= 0 ? t : -1;   // side of the tube
  return sphere(y <= 0 ? A : B);                   // entered through one of the rounded ends
}

// the head: a ball that follows his real head bone (keep these two the same as server.js)
const HEAD_R = 0.2;      // head hit size (bigger = easier headshots)
const HEAD_UP = 0.08;    // the head bone sits low in the skull, so the ball is lifted a little
const NECK_DROP = 0.15;  // the neck is this far (m) below his head bone (keep the same as server.js)
const ZONE_HEAD = 0.86;  // used only when he sent no head position (same as server.js)
const ZONE_CHEST = 0.50; // hips: below this fraction of his height is legs (same as server.js)

function raySphere(o, d, C, r) {
  const px = o.x - C.x, py = o.y - C.y, pz = o.z - C.z;
  const b = d.x * px + d.y * py + d.z * pz;
  const h = b * b - (px * px + py * py + pz * pz - r * r);
  if (h < 0) return -1;
  return -b - Math.sqrt(h);
}

// which part would the ray (o, d) hit on a player standing at `feet`? "head", "chest", "legs" or null
// net = his last "state" message (stance, facing, sliding, head)
export function aimZone(o, d, maxDist, feet, net) {
  const st = net || {};
  const lay = st.stance === "lay" && !st.sliding;
  const body = lay ? BODY_LAY : (st.stance === "crouch" || st.sliding) ? BODY_CROUCH : BODY_STAND;
  const f = typeof st.facing === "number" ? st.facing : 0;
  const ax = lay ? Math.sin(f) : 0, ay = lay ? 0 : 1, az = lay ? Math.cos(f) : 0;
  const y0 = lay ? body.y : 0;
  const sx = feet.x - (lay ? ax * body.len / 2 : 0), sy = feet.y + y0, sz = feet.z - (lay ? az * body.len / 2 : 0);
  const r = body.r, e = body.len - r;
  const t = rayCapsule(o, d,
    { x: sx + ax * r, y: sy + ay * r, z: sz + az * r },
    { x: sx + ax * e, y: sy + ay * e, z: sz + az * e }, r);
  const h = st.head;
  if (h) {
    const th = raySphere(o, d, { x: feet.x + h[0], y: feet.y + h[1] + HEAD_UP, z: feet.z + h[2] }, HEAD_R);
    if (th >= 0 && th <= maxDist && (t < 0 || th <= t + 0.4)) return "head";
  }
  if (t < 0 || t > maxDist) return null;
  if (lay) return "chest";
  // same height rule as the server: measured where the ray passes closest to the middle of his body
  let hy = o.y + d.y * t;
  const dh2 = d.x * d.x + d.z * d.z;
  if (dh2 > 1e-6) {
    let tm = -((o.x - feet.x) * d.x + (o.z - feet.z) * d.z) / dh2;
    tm = Math.min(Math.max(tm, t), t + 2 * r);
    hy = o.y + d.y * tm;
  }
  const rel = hy - sy;
  const neckY = h ? h[1] - NECK_DROP : body.len * ZONE_HEAD;
  if (rel >= neckY) return h ? null : "head";     // above the neck but not on the head ball = a miss
  return rel >= body.len * ZONE_CHEST ? "chest" : "legs";
}