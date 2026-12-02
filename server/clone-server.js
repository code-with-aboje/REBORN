// KIAA: Clone Shift (server side). Put this file next to server.js
const FRONT_BACK = 6;   // how far the front and back clones stand from her (m)
const SIDE = 4.5;       // how far the left and right clones stand from her (m)

export function createKiaaClones(broadcast, rayHit) {
  const live = new Map();   // owner socket -> { world, offs: [[x, z] x4], ticks }

  const publish = (s, c, except = null, swap = null) =>
    broadcast({ type: "clones", id: s.id, offs: c.offs, swap }, c.world, except);

  const effect = {
    start(s) {
      const f = s.lastState?.facing || 0;
      // a plus shape with her in the middle: 1 front, 2 right, 3 back, 4 left (as she faces when she activates)
      const offs = [[0, FRONT_BACK], [90, SIDE], [180, FRONT_BACK], [-90, SIDE]].map(([deg, r]) => {
        const a = f + deg * Math.PI / 180;
        return [Math.sin(a) * r, Math.cos(a) * r];
      });
      const c = { world: s.world, offs, ticks: 0 };
      live.set(s, c);
      publish(s, c);
    },
    tick(s) {
      const c = live.get(s);
      if (!c) return;
      if (c.world !== s.world) {                       // she went through a portal
        broadcast({ type: "clones", id: s.id, offs: [] }, c.world);
        c.world = s.world;
        publish(s, c);
      } else if (++c.ticks % 10 === 0) publish(s, c, s);   // the repeat lets late arrivals see them
    },
    end(s) {
      const c = live.get(s);
      if (!c) return;
      live.delete(s);
      broadcast({ type: "clones", id: s.id, offs: [] }, c.world);
    }
  };

  // she trades places with clone i (0..3). Every other body stays exactly where it was
  function swap(s, i) {
    const c = live.get(s);
    if (!c || !s.pos || !Number.isInteger(i) || !c.offs[i]) return;
    const [dx, dz] = c.offs[i];
    c.offs = c.offs.map(([x, z], k) => k === i ? [-dx, -dz] : [x - dx, z - dz]);
    s.pos = { x: s.pos.x + dx, y: s.pos.y, z: s.pos.z + dz };
    publish(s, c, s, [dx, dz]);   // her own game has already moved her
  }

  // a clone soaks up a shot: nobody is hurt, and the bullet stops there
  function blockDistance(shooter, o, d, dist) {
    let best = Infinity;
    for (const [s, c] of live) {
      if (s === shooter || c.world !== shooter.world || !s.pos) continue;
      for (const [x, z] of c.offs) {
        const t = rayHit({ x: s.pos.x + x, y: s.pos.y, z: s.pos.z + z }, o, d, dist);
        if (t >= 0 && t < best) best = t;
      }
    }
    return best;
  }

  return { effect, swap, blockDistance };
}