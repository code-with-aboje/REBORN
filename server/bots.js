// server/bots.js  (SERVER side, plain ES module, no dependencies)
// Planet Doom bots. Each bot is a fake "socket": it has the same fields as a connected player
// (id, world, pos, hp, lastState, dirty, ...) and is added to wss.clients by the server's register() callback.
// That means your real server code does the rest with no special cases:
//   stateTick sends the bots' movement, updateSeen shows/hides them by distance, shoot rays can hit them,
//   damage() hurts them, kill / loot / announcer messages go out, name tags and hp bars work on the client.
// The client needs NO changes.
//
// Every bot is an enemy of EVERY other bot and of every real player (free for all). They hunt each other, so when you
// die and spectate, you watch a real fight instead of bots standing in a line.
//
// The bots think 20 times a second (bots.tick). They only exist while a real player is in Planet Doom
// (alive OR dead and spectating).

const TAU = Math.PI * 2;

// ---- numbers you can change ----
export const DEFAULTS = {
  count: 10,
  walk: 4.2,            // same as ZONES.doom.physics in zones.js
  sprint: 9,
  sight: 60,            // bots notice an enemy (player or bot) this close (m)
  forget: 85,           // ...and lose him when he is this far (m)
  engageMin: 12,        // inside this they back off (each bot gets its own random version of this, so they do not line up)
  engageMax: 24,        // outside this they close in (also randomised per bot)
  retarget: 2.5,        // about every this many seconds a bot may switch to a different enemy
  crowdPenalty: 12,     // each bot already aiming at an enemy makes him look this many metres farther away (bots spread out over targets)
  stickiness: 8,        // a bot prefers to keep his current enemy (metres of bonus)
  maxOnPlayer: 3,       // at most this many bots go after the SAME real player at once
  botAimMult: 1.6,      // aim error multiplier when shooting at another bot (fights last longer, nicer to watch)
  reaction: 0.3,        // seconds between seeing a target and the first shot
  burstMin: 3, burstMax: 6,
  shotInterval: 0.14,   // seconds between bullets inside a burst
  pauseMin: 0.25, pauseMax: 0.8,  // seconds between bursts (smaller = fights feel faster)
  slideTime: 0.7,       // a dodge slide lasts this long (s). Set it to SLIDE_TIME from your config.js so the clip and the movement end together
  slideEvery: [1.8, 3.5], // a bot may slide again after this many seconds (min, max)
  jumpSpeed: 6.5,       // upward speed of a jump (m/s). Copy JUMP_SPEED * sqrt(K) from your config.js so bots jump as high as you
  gravity: 20,          // copy GRAVITY from config.js (jump height = jumpSpeed^2 / (2 * gravity), air time = 2 * jumpSpeed / gravity)
  slideCancel: 0.4,     // chance that a slide is cut short by a jump halfway (slide cancel)
  landSlide: 0.6,       // chance that a bot slides the moment he lands from a jump
  jumpEvery: [2, 4.5],  // a bot may jump again after this many seconds (min, max)
  dashEvery: [2.5, 5],  // ...or sprint-dash sideways / diagonally after this many seconds
  maxShooters: 3,       // at most this many bots fire at a REAL player at the same time (bots shooting bots are not limited)
  mag: 30, reload: 1.8,
  aimBase: 0.035,       // aim error (radians) at point blank...
  aimPerMeter: 0.0018,  // ...plus this much per metre of distance (bigger = worse aim)
  turnRate: 7,          // rad/s
  respawnTime: 5,       // seconds dead
  spawnMin: 70, spawnMax: 200,    // spawn ring around a random player (m), never in view
  leash: 300,           // a bot this far from every player is moved back near one
  wanderRadius: 100,    // how far a roaming bot walks to its next spot (m)
  huntChance: 0.3,      // share of the time an idle bot heads toward an enemy; otherwise it roams (lower = more spread out)
  separation: 3,        // bots push apart inside this distance (m)
  eyeHeight: 1.5,       // bullets leave from here above the feet
  aimChest: 0.72,       // aim this fraction of the target's body height up (0.72 = upper chest) ...
  aimHead: 0.93,        // ...or this fraction for a head shot
  headChance: 0.25,     // how many bursts go for the head (the rest go for the chest)
  aimVertical: 0.4,     // up/down aim error is only this much of the sideways error (stops bullets going into the legs)
  camShift: 0.5,        // copy AIM_SHIFT from game.js: the spectator camera sits this far to the side of the bot's head, so we turn the view to make up for it
  lootRange: 45,        // a bot with no enemy walks to a pile of Doom Credits this close (m), so bots carry DC you can take by killing them. 0 = never
  weapon: "",           // equipped weapon path (a text, or a function that returns one). Without it a bot carries no gun
  character: "manikinn"
};

const rand = (a, b, r) => a + (b - a) * r();
const wrap = d => { while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; };

function makeRng(seed) {
  if (seed == null) return Math.random;
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// opts: { count?, groundY(x,z), players(), spectators?(), piles?(), register(bot), shoot(bot, o, d, dist), onRespawn?(bot), seed?, ...DEFAULTS }
//   piles()    -> piles of Doom Credits on the ground: [{ x, z, victim }] (bots walk to the nearest one when they have no enemy)
//   players()  -> living real players in Doom: [{ id, x, y, z }]
//   spectators() -> dead real players in Doom who are watching: [{ id, x, y, z }] (keeps the bots alive and fighting for them)
//   register() -> the server gives the bot an id and adds it to wss.clients / byId
//   shoot()    -> the server runs its normal bullet code with the bot as shooter
export function createBots(opts) {
  const cfg = { ...DEFAULTS, ...opts };
  const rng = makeRng(opts.seed);
  const NAMES = opts.names || ["Grim", "Vex", "Rook", "Ash", "Nox", "Kane", "Zed", "Mara", "Drift", "Hollow",
    "Crow", "Slate", "Rift", "Echo", "Wraith", "Brand"];

  const bots = [];
  let active = false;
  let time = 0;
  let made = 0;
  let bursting = 0;     // how many bots are in the middle of a burst at a REAL player right now
  let crowd = new Map(); // enemy id -> how many bots currently aim at him
  let entById = new Map();

  const nearestPlayer = (x, z, ps) => {
    let best = null, bd = Infinity;
    for (const p of ps) { const d = Math.hypot(p.x - x, p.z - z); if (d < bd) { bd = d; best = p; } }
    return best ? { p: best, d: bd } : null;
  };

  // the closest pile of Doom Credits this bot may take (never his own death pile)
  function lootNear(b) {
    if (!cfg.piles || !(cfg.lootRange > 0)) return null;
    let best = null, bd = cfg.lootRange;
    for (const p of cfg.piles()) {
      if (p.victim === b.id) continue;
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function spawnPoint(ps) {
    const anchor = ps.length ? ps[Math.floor(rng() * ps.length)] : { x: 0, z: 0 };
    for (let tries = 0; tries < 8; tries++) {
      const a = rng() * TAU, r = rand(cfg.spawnMin, cfg.spawnMax, rng);
      const x = anchor.x + Math.sin(a) * r, z = anchor.z + Math.cos(a) * r;
      if (ps.every(p => Math.hypot(p.x - x, p.z - z) > cfg.spawnMin * 0.8)) return { x, z };   // never in view of anybody
    }
    const a = rng() * TAU;
    return { x: anchor.x + Math.sin(a) * cfg.spawnMax, z: anchor.z + Math.cos(a) * cfg.spawnMax };
  }

  // the bot IS a socket-shaped object, so every loop in server.js that walks wss.clients just works on it
  function makeBot() {
    const n = made++;
    const b = {
      isBot: true,
      id: null,                                  // register() sets it
      name: "[BOT] " + NAMES[n % NAMES.length],
      world: "doom",
      character: cfg.character,
      readyState: 1, bufferedAmount: 0,
      send() {}, terminate() {}, on() {},
      ping() { this.pingAt = 0; },               // the ping loop treats a bot as always answering
      uid: null, voice: null, seen: null,        // seen: null = a bot never "looks at" other players (saves CPU)
      items: { heal: 0, grenade: 0 }, level: 1, xp: 0, score: 0, pendingDc: 0, streak: 0,
      pos: null, lastState: null, dirty: false,
      hp: 100, maxHp: 100, corpse: false,
      // brain
      x: 0, y: 0, z: 0, facing: 0, aimYaw: 0, aimPitch: 0.12,
      state: "idle", stateT: 0, goal: null,
      speed: 0, moving: false, sprint: false,
      targetId: null, seenAt: 0, lastAttacker: null,
      n,
      rMin: cfg.engageMin * rand(0.7, 1.3, rng), rMax: cfg.engageMax * rand(0.7, 1.2, rng),   // his own favourite fighting range
      retargetT: rand(0, cfg.retarget, rng), hurtAt: 0, lastHp: 100, tgtPlayer: false,
      strafeDir: rng() < 0.5 ? -1 : 1, strafeT: 0,
      slideT: 0, slideCd: rand(0.5, 2.5, rng), slideDir: 1, dashT: 0, dashCd: rand(1, 4, rng), dashX: 0, dashZ: 0, sliding: false, hitFlag: false,
      aimAtHead: false, jumpY: 0, jumpVy: 0, air: false, jumpCd: rand(1, 3, rng), cancelLeft: -1, wantSlide: false, cancels: 0, landSlides: 0,
      burstLeft: 0, shotT: 0, pauseT: 0, ammo: cfg.mag, reloadT: 0,
      shooting: false, shootingT: 0,
      dying: false, respawnAt: 0, deaths: 0, hidden: true
    };
    if (b.rMax < b.rMin + 6) b.rMax = b.rMin + 6;
    cfg.register(b);
    b.hp = b.maxHp; b.lastHp = b.maxHp;
    return b;
  }

  function place(b, ps) {
    const s = spawnPoint(ps);
    b.x = s.x; b.z = s.z; b.y = cfg.groundY(s.x, s.z);
    b.hp = b.maxHp; b.lastHp = b.maxHp; b.corpse = false; b.dying = false;
    b.air = false; b.jumpY = 0; b.jumpVy = 0;
    b.state = "idle"; b.stateT = rand(0.5, 2, rng); b.goal = null;
    b.targetId = null; b.lastAttacker = null;
    b.ammo = cfg.mag; b.reloadT = 0; b.burstLeft = 0; b.pauseT = 0; b.shooting = false;
    b.facing = rng() * TAU; b.aimYaw = b.facing; b.aimPitch = 0.12;
  }

  // what the server sends to everyone who sees this bot (same shape as a player's "move" message)
  function publish(b) {
    b.pos = { x: b.x, y: b.y, z: b.z };
    b.lastState = {
      type: "state", id: b.id, name: b.name, bot: true,
      x: b.x, y: b.y, z: b.z, facing: b.facing,
      // player.js only starts the slide clip when sprint is true and stance is "stand"
      // (the server still uses the small hit shape while sliding)
      // the camera a spectator gets (spectate.js): looks at the enemy, not where the body points (a slide turns the body)
      camYaw: b.aimYaw + Math.PI, camPitch: b.aimPitch,
      grounded: !b.air, vy: b.air ? b.jumpVy : 0, speed: b.speed, moving: b.moving, sprint: b.sprint || b.sliding,
      stance: "stand", sliding: b.sliding, gunHand: true, shooting: b.shooting,
      weapon: typeof cfg.weapon === "function" ? cfg.weapon() : (cfg.weapon || ""),
      reload: b.reloadT > 0 ? b.reloadT : 0, dropping: false
    };
    b.dirty = true;
  }

  // bots only exist while somebody is in Planet Doom
  function setActive(on, ps) {
    if (on === active) return;
    active = on;
    if (on) {
      while (bots.length < cfg.count) bots.push(makeBot());
      for (const b of bots) { b.hidden = false; place(b, ps); publish(b); }
    } else {
      for (const b of bots) {                    // no position = invisible, unhittable, ignored by every server loop
        b.hidden = true; b.pos = null; b.lastState = null; b.dirty = false; b.corpse = false; b.dying = false; b.targetId = null; b.lastAttacker = null;
        b.score = 0; b.pendingDc = 0; b.streak = 0;   // like a player leaving Doom: the board and his carried DC reset
      }
    }
  }

  // is a hill between the muzzle and the target? (the server has no map, the snow hills are the only cover it knows)
  function blocked(ox, oy, oz, dx, dy, dz, dist) {
    for (let t = 4; t < dist; t += 4) if (cfg.groundY(ox + dx * t, oz + dz * t) > oy + dy * t) return true;
    return false;
  }

  // how high above the target's feet to aim: upper chest or head, scaled to his stance (a slide or crouch is a short body)
  function aimUp(t, head) {
    if (t.st === "lay") return 0.55;
    const H = t.st === "crouch" ? 1.2 : 1.8;
    return H * (head ? cfg.aimHead : cfg.aimChest);
  }

  function shootAt(b, target, dist) {
    const aimMult = target.bot ? cfg.botAimMult : 1;
    const ox = b.x, oy = b.y + cfg.eyeHeight, oz = b.z;
    let dx = target.x - ox, dy = (target.y + aimUp(target, b.aimAtHead)) - oy, dz = target.z - oz;
    const len = Math.hypot(dx, dy, dz) || 1; dx /= len; dy /= len; dz /= len;
    if (blocked(ox, oy, oz, dx, dy, dz, len)) return false;
    // aim error: tilt the direction by a random angle that grows with distance
    const err = (cfg.aimBase + cfg.aimPerMeter * dist) * aimMult;
    const ang = rng() * TAU, mag = (rng() + rng()) * 0.5 * err;       // most shots land near the middle
    let ux = -dz, uz = dx; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;   // sideways
    const vx = dy * uz, vy = dz * ux - dx * uz, vz = -dy * ux;                       // up-ish
    const cx = Math.cos(ang) * mag, cy = Math.sin(ang) * mag * cfg.aimVertical;   // mostly sideways error
    dx += ux * cx + vx * cy; dy += vy * cy; dz += uz * cx + vz * cy;
    const l2 = Math.hypot(dx, dy, dz) || 1;
    cfg.shoot(b, { x: ox, y: oy, z: oz }, { x: dx / l2, y: dy / l2, z: dz / l2 }, Math.min(300, dist + 20));
    return true;
  }

  // a fixed "taste" per bot and enemy, so different bots like different enemies (0..15 m)
  const bias = (b, id) => (((b.n * 9301 + id * 49297) % 233280) / 233280) * 15;

  // ---------- one bot, one step ----------
  // anchors = real players, or the spectators when every real player is dead
  // ents    = everything that can be shot at: real players AND living bots
  function think(b, dt, anchors, ents) {
    // dead? (the server's damage() sets hp 0 and corpse = true, we only count down and bring him back)
    if (b.hp <= 0 || b.corpse) {
      b.sliding = false; b.slideT = 0; b.dashT = 0; b.air = false; b.jumpY = 0; b.jumpVy = 0;
      if (!b.dying) { b.dying = true; b.deaths++; b.respawnAt = time + cfg.respawnTime; b.shooting = false; b.moving = false; b.speed = 0; b.targetId = null; }
      else if (time >= b.respawnAt) { place(b, anchors); publish(b); if (cfg.onRespawn) cfg.onRespawn(b); }
      return;
    }

    // remember who hurt me, and for how long (6 s)
    b.hitFlag = b.hp < b.lastHp;
    if (b.hitFlag && b.lastAttacker != null) b.hurtAt = time;
    b.lastHp = b.hp;
    if (b.lastAttacker != null && time - b.hurtAt > 6) b.lastAttacker = null;

    // --- pick / keep an enemy (players and other bots alike) ---
    let target = b.targetId != null ? entById.get(b.targetId) || null : null;
    let dist = Infinity;
    if (target) { dist = Math.hypot(target.x - b.x, target.z - b.z); if (dist >= cfg.forget) target = null; }
    b.retargetT -= dt;
    if (!target || b.retargetT <= 0) {
      b.retargetT = cfg.retarget * rand(0.6, 1.4, rng);
      let best = null, bs = Infinity, bd = 0;
      for (const e of ents) {
        if (e.id === b.id) continue;
        const d = Math.hypot(e.x - b.x, e.z - b.z);
        const mine = e.id === b.targetId;
        const revenge = e.id === b.lastAttacker;
        if (d > cfg.sight && !revenge) continue;
        const others = (crowd.get(e.id) || 0) - (mine ? 1 : 0);        // bots aiming at him, not counting me
        if (!e.bot && others >= cfg.maxOnPlayer && !revenge) continue;   // enough bots on this player already
        let sc = d + bias(b, e.id) + others * cfg.crowdPenalty;
        if (mine) sc -= cfg.stickiness;
        if (revenge) sc -= 25;
        if (sc < bs) { bs = sc; best = e; bd = d; }
      }
      if (best) {
        if (best.id !== b.targetId) {
          if (b.targetId != null) crowd.set(b.targetId, Math.max(0, (crowd.get(b.targetId) || 1) - 1));
          crowd.set(best.id, (crowd.get(best.id) || 0) + 1);
          b.seenAt = time; b.burstLeft = 0;                // new enemy: react first, then shoot
        }
        target = best; dist = bd;
      } else if (target && b.targetId != null && !entById.has(b.targetId)) {
        target = null;
      }
    }
    if (!target && b.targetId != null) crowd.set(b.targetId, Math.max(0, (crowd.get(b.targetId) || 1) - 1));
    b.targetId = target ? target.id : null;
    b.tgtPlayer = !!target && !target.bot;

    if (!target) { b.slideT = 0; b.sliding = false; b.dashT = 0; b.wantSlide = false; b.cancelLeft = -1; }
    if (b.air && b.sliding) { b.sliding = false; b.slideT = 0; }
    let wantX = 0, wantZ = 0, speed = 0, sprint = false, faceTo = null;
    b.stateT -= dt;

    if (!target) {
      // nobody in sight: HUNT. Walk toward another bot or player, so fights actually start.
      if (b.state !== "wander" && b.state !== "idle") { b.state = "idle"; b.stateT = rand(0.2, 0.6, rng); }
      if (b.state === "idle") {
        if (b.stateT <= 0) {
          const others = ents.filter(e => e.id !== b.id);
          const e = others.length ? others[Math.floor(rng() * others.length)] : null;
          const anchor = nearestPlayer(b.x, b.z, anchors);
          const cx = e ? e.x : anchor ? anchor.p.x : b.x, cz = e ? e.z : anchor ? anchor.p.z : b.z;
          const a = rng() * TAU, r = rand(10, 25, rng);
          b.goal = { x: cx + Math.sin(a) * r, z: cz + Math.cos(a) * r };
          if (rng() >= cfg.huntChance) {                 // roam somewhere of his own, so bots don't bunch up
            const d = rand(cfg.wanderRadius * 0.4, cfg.wanderRadius, rng);
            b.goal = { x: b.x + Math.sin(a) * d, z: b.z + Math.cos(a) * d };
          }
          const pile = lootNear(b);
          if (pile) b.goal = { x: pile.x, z: pile.z };   // Doom Credits on the ground nearby: go and pick them up
          b.state = "wander"; b.stateT = 15;
        }
      } else {
        const dx = b.goal.x - b.x, dz = b.goal.z - b.z, d = Math.hypot(dx, dz);
        if (d < 2 || b.stateT <= 0) { b.state = "idle"; b.stateT = rand(0.2, 1, rng); }
        else { wantX = dx / d; wantZ = dz / d; sprint = d > 40; speed = sprint ? cfg.sprint * 0.85 : cfg.walk; }
      }
      b.burstLeft = 0;
    } else {
      const dx = target.x - b.x, dz = target.z - b.z;
      const nx = dx / (dist || 1), nz = dz / (dist || 1);
      faceTo = Math.atan2(dx, dz);
      const aimed = Math.abs(wrap(faceTo - b.facing)) < 0.25;
      b.strafeT -= dt;
      if (b.strafeT <= 0) { b.strafeDir = rng() < 0.5 ? -1 : 1; b.strafeT = rand(0.5, 1.4, rng); }

      if (dist > b.rMax) {                            // too far: close in
        b.state = "chase"; wantX = nx; wantZ = nz;
        sprint = dist > b.rMax + 10; speed = sprint ? cfg.sprint : cfg.walk;
      } else if (dist < b.rMin) {                     // too close: back off while strafing
        b.state = "attack";
        wantX = -nx * 0.7 - nz * b.strafeDir * 0.7; wantZ = -nz * 0.7 + nx * b.strafeDir * 0.7;
        speed = cfg.walk;
      } else {                                        // sweet spot: strafe
        b.state = "attack";
        wantX = -nz * b.strafeDir; wantZ = nx * b.strafeDir; speed = cfg.walk * 0.9;
      }

      // jump: hop while fighting (a real player jumps to dodge too)
      b.jumpCd -= dt;
      if (!b.air && !b.sliding && b.jumpCd <= 0 && (b.hitFlag ? rng() < 0.5 : rng() < 0.5 * dt)) {
        b.air = true; b.jumpVy = cfg.jumpSpeed; b.jumpCd = rand(cfg.jumpEvery[0], cfg.jumpEvery[1], rng);
      }

      // dodge moves: slide sideways when shot at, sprint-dash now and then (like a real player)
      b.slideCd -= dt; b.dashCd -= dt;
      if (b.slideT > 0) {
        b.slideT -= dt;
        wantX = -nz * b.slideDir; wantZ = nx * b.slideDir; speed = cfg.sprint * 1.15; sprint = false;
        faceTo = null;                                   // face where he slides, like a real player
        if (b.cancelLeft >= 0 && b.slideT <= b.cancelLeft) {   // SLIDE CANCEL: jump out of the slide, keeping the speed
          b.cancelLeft = -1; b.sliding = false; b.slideT = 0; b.cancels++;
          b.air = true; b.jumpVy = cfg.jumpSpeed; b.jumpCd = rand(cfg.jumpEvery[0], cfg.jumpEvery[1], rng);
          b.dashT = 0.6; b.dashX = wantX; b.dashZ = wantZ;
        } else if (b.slideT <= 0) b.sliding = false;
      } else if (b.dashT > 0) {
        b.dashT -= dt; wantX = b.dashX; wantZ = b.dashZ; speed = cfg.sprint; sprint = true;
      } else if (!b.air && (b.wantSlide || (b.slideCd <= 0 && (b.hitFlag || rng() < 0.6 * dt)))) {
        if (b.wantSlide) b.landSlides++;
        b.wantSlide = false;
        b.cancelLeft = rng() < cfg.slideCancel ? cfg.slideTime * (1 - rand(0.35, 0.65, rng)) : -1;
        b.slideT = cfg.slideTime; b.sliding = true; b.slideDir = rng() < 0.5 ? -1 : 1;
        b.facing = Math.atan2(-nz * b.slideDir, nx * b.slideDir);   // snap to the slide direction (the clip plays forward)
        b.slideCd = rand(cfg.slideEvery[0], cfg.slideEvery[1], rng);
      } else if (b.dashCd <= 0 && dist < b.rMax + 10) {
        const side = rng() < 0.5 ? -1 : 1, fwd = rng() < 0.5 ? 0.6 : -0.6;   // diagonal in or out
        const l = Math.hypot(fwd, 1);
        b.dashX = (nx * fwd - nz * side) / l; b.dashZ = (nz * fwd + nx * side) / l;
        b.dashT = rand(0.6, 1.2, rng); b.dashCd = rand(cfg.dashEvery[0], cfg.dashEvery[1], rng);
      }

      if (b.reloadT > 0) {
        b.reloadT -= dt; b.shooting = false;
        if (b.reloadT <= 0) b.ammo = cfg.mag;
      } else if (dist <= b.rMax + 8 && time - b.seenAt >= cfg.reaction && aimed) {
        if (b.burstLeft <= 0) {
          b.pauseT -= dt;
          const free = !b.tgtPlayer || bursting < cfg.maxShooters;    // the limit only protects real players
          if (b.pauseT <= 0 && free) { b.burstLeft = Math.floor(rand(cfg.burstMin, cfg.burstMax + 1, rng)); b.shotT = 0; b.aimAtHead = rng() < cfg.headChance; if (b.tgtPlayer) bursting++; }
        }
        if (b.burstLeft > 0) {
          b.shotT -= dt;
          if (b.shotT <= 0) {
            b.shotT = cfg.shotInterval;
            if (shootAt(b, target, dist)) {
              b.burstLeft--; b.ammo--; b.shootingT = 0.25; b.shooting = true;
              if (b.burstLeft <= 0) b.pauseT = rand(cfg.pauseMin, cfg.pauseMax, rng);
              if (b.ammo <= 0) { b.reloadT = cfg.reload; b.burstLeft = 0; }
            }
          }
        }
      }
    }
    if (b.shootingT > 0) { b.shootingT -= dt; if (b.shootingT <= 0) b.shooting = false; }

    // --- spectator camera: smoothly look at the enemy (pitch 0.12 = a little above, like a normal player camera) ---
    let aimTo = b.facing, pitchTo = 0.12;
    if (target) {
      const ax = target.x - b.x, az = target.z - b.z;
      aimTo = Math.atan2(ax, az) + Math.atan2(cfg.camShift, Math.hypot(ax, az) || 1);   // the camera is shifted sideways, so turn a little to put the crosshair ON him
      const elev = Math.atan2((target.y + aimUp(target, b.aimAtHead)) - (b.y + cfg.eyeHeight), Math.hypot(ax, az) || 1);
      pitchTo = Math.max(-0.6, Math.min(0.6, -elev));
    }
    const maxAim = cfg.turnRate * 1.5 * dt;
    b.aimYaw = wrap(b.aimYaw + Math.max(-maxAim, Math.min(maxAim, wrap(aimTo - b.aimYaw))));
    b.aimPitch += (pitchTo - b.aimPitch) * Math.min(1, dt * 8);

    // --- push apart from other bots ---
    for (const o of bots) {
      if (o === b || o.hidden || o.hp <= 0 || o.corpse) continue;
      const dx = b.x - o.x, dz = b.z - o.z, d = Math.hypot(dx, dz);
      if (d > 0.001 && d < cfg.separation) { wantX += dx / d * 0.8; wantZ += dz / d * 0.8; if (!speed) speed = cfg.walk * 0.5; }
    }

    // --- turn and move ---
    const moveLen = Math.hypot(wantX, wantZ);
    const lookAt = faceTo !== null ? faceTo : (moveLen > 0.01 ? Math.atan2(wantX, wantZ) : b.facing);
    const maxTurn = cfg.turnRate * dt;
    b.facing = wrap(b.facing + Math.max(-maxTurn, Math.min(maxTurn, wrap(lookAt - b.facing))));
    if (moveLen > 0.01 && speed > 0) {
      b.x += wantX / moveLen * speed * dt;
      b.z += wantZ / moveLen * speed * dt;
      b.moving = true; b.speed = speed; b.sprint = sprint;
    } else { b.moving = false; b.speed = 0; b.sprint = false; }
    if (b.air) {                                   // in the air: up, then down
      b.jumpVy -= cfg.gravity * dt;
      b.jumpY += b.jumpVy * dt;
      if (b.jumpY <= 0) {
        b.jumpY = 0; b.jumpVy = 0; b.air = false;
        if (target && rng() < cfg.landSlide) { b.wantSlide = true; b.dashT = 0; }   // landing slide
      }
    }
    b.y = cfg.groundY(b.x, b.z) + b.jumpY;

    // --- leash: far from every player -> a fresh spot near one (never in view) ---
    if (anchors.length) { const n = nearestPlayer(b.x, b.z, anchors); if (n && n.d > cfg.leash) place(b, anchors); }
  }

  // ---------- public ----------
  function tick(dt) {
    const ps = cfg.players();
    // when every real player is dead and spectating, the bots keep fighting around where they died
    const anchors = ps.length ? ps : (cfg.spectators ? cfg.spectators() : []);
    setActive(anchors.length > 0, anchors);
    if (!active) return;
    time += dt;

    // everything that can be shot at: real players and living bots
    const ents = ps.map(p => ({ id: p.id, x: p.x, y: p.y, z: p.z, bot: false, st: p.st || "stand" }));
    for (const b of bots) if (!b.hidden && b.hp > 0 && !b.corpse && !b.dying) ents.push({ id: b.id, x: b.x, y: b.y, z: b.z, bot: true, st: b.sliding ? "crouch" : "stand" });
    entById = new Map(ents.map(e => [e.id, e]));
    crowd = new Map();
    bursting = 0;
    for (const b of bots) {
      if (b.hidden || b.hp <= 0 || b.corpse || b.dying) continue;
      if (b.targetId != null) crowd.set(b.targetId, (crowd.get(b.targetId) || 0) + 1);
      if (b.burstLeft > 0 && b.tgtPlayer) bursting++;
    }
    for (const b of bots) {
      if (b.hidden) continue;
      think(b, dt, anchors, ents);
      if (!b.dying && b.hp > 0 && !b.corpse) publish(b);
    }
  }

  return {
    tick,
    isBot: s => !!(s && s.isBot),
    list: () => bots.slice()
  };
}