// ZURI: Phase Corridor (server side). Put this file next to server.js
const SEG_LEN = 4;        // length of one piece (m). Keep these 3 numbers the same in corridor.js
const WIDTH = 1;          // inside width
const HEIGHT = 4.2;       // roof height above her feet
const BEHIND = 1;         // pieces behind her
const AHEAD = 1;          // pieces in front of her
const TURN_SPEED = 8;     // how fast the corridor swings round (higher = faster, lower = smoother)
const REFRESH_MS = 50;    // how often the corridor checks where she is

const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export function createZuriCorridor(broadcast) {
  const live = new Map();   // owner socket -> corridor

  const publish = (s, c) => broadcast({ type: "corridor", id: s.id, segs: c.segs }, c.world);

  // THE FIXED RULE: she is always on the centre line. The corridor is one straight tube locked to her,
  // so there are no bends to bunch up. Turning swings it round smoothly.
  function update(p, grounded, c, dt) {
    if (grounded) c.y = p.y;                  // jumping doesn't lift the corridor
    if (!c.last) c.last = { x: p.x, z: p.z };
    const dx = p.x - c.last.x, dz = p.z - c.last.z, moved = Math.hypot(dx, dz);
    if (moved > 5) c.last = { x: p.x, z: p.z };      // teleport or respawn: not a step
    else if (moved > 0.05) {
      let want = Math.atan2(dx, dz);
      if (Math.abs(angleDiff(want, c.heading)) > Math.PI * 0.6) want += Math.PI;   // walking backwards: don't spin round
      c.want = want;
      c.travel += dx * Math.sin(c.heading) + dz * Math.cos(c.heading);
      c.last = { x: p.x, z: p.z };
    }
    c.heading += angleDiff(c.want, c.heading) * (1 - Math.exp(-TURN_SPEED * dt));

    const here = Math.round(c.travel / SEG_LEN);     // number of the piece she is in
    const segs = [];
    for (let n = here - BEHIND; n <= here + AHEAD; n++) {
      const off = n * SEG_LEN - c.travel;
      segs.push({ n, x: p.x + Math.sin(c.heading) * off, y: c.y, z: p.z + Math.cos(c.heading) * off, f: c.heading });
    }
    const changed = JSON.stringify(segs) !== JSON.stringify(c.segs);
    c.segs = segs;
    return changed;
  }

  // checks much more often than the server's normal 100ms skill tick
  function refresh(s, c) {
    if (c.world !== s.world) {                    // she went through a portal
      broadcast({ type: "corridor", id: s.id, segs: [] }, c.world);
      c.world = s.world; c.segs = []; c.last = null;
    }
    const changed = !!s.pos && update(s.pos, s.lastState?.grounded !== false, c, REFRESH_MS / 1000);
    if (changed || ++c.ticks % 15 === 0) publish(s, c);   // the repeat lets late arrivals see it
  }
  setInterval(() => { for (const [s, c] of live) refresh(s, c); }, REFRESH_MS);

  const effect = {
    start(s) {
      const c = { world: s.world, segs: [], travel: 0, heading: s.lastState?.facing || 0, want: s.lastState?.facing || 0, y: s.pos?.y || 0, last: null, ticks: 0 };
      live.set(s, c);
      refresh(s, c);
    },
    end(s) {
      const c = live.get(s);
      if (!c) return;
      live.delete(s);
      broadcast({ type: "corridor", id: s.id, segs: [] }, c.world);
    }
  };

  // distance at which a shot hits a corridor wall or roof (Infinity = nothing in the way)
  function blockDistance(world, o, d) {
    let best = Infinity;
    for (const c of live.values()) {
      if (c.world !== world) continue;
      for (const g of c.segs) {
        const cos = Math.cos(g.f), sin = Math.sin(g.f), rx = o.x - g.x, rz = o.z - g.z;
        // the shot as seen from this piece: x = across, y = up, z = along
        const ox = rx * cos - rz * sin, oy = o.y - g.y, oz = rx * sin + rz * cos;
        const vx = d.x * cos - d.z * sin, vy = d.y, vz = d.x * sin + d.z * cos;
        const test = (t, ok) => {
          if (t >= 0 && t < best && ok(ox + vx * t, oy + vy * t, oz + vz * t)) best = t;
        };
        for (const wall of [-WIDTH / 2, WIDTH / 2])
          test((wall - ox) / vx, (x, y, z) => y >= 0 && y <= HEIGHT && Math.abs(z) <= SEG_LEN / 2);
        test((HEIGHT - oy) / vy, (x, y, z) => Math.abs(x) <= WIDTH / 2 && Math.abs(z) <= SEG_LEN / 2);
      }
    }
    return best;
  }

  return { effect, blockDistance };
}