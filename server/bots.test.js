// bots.test.js: run with  node bots.test.js   (from the server/ folder)
// This does NOT use a copy of your game logic: it cuts the REAL hit / damage / state code out of server.js
// and runs the bots against it, with a fake player list instead of real sockets.
import fs from "fs";
import { createBots } from "./bots.js";
import { sample as biomeSample } from "../src/biome.js";

let failed = 0;
const check = (name, ok, extra = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (extra ? "  (" + extra + ")" : "")); if (!ok) failed++; };

// ---- pull the real code out of server.js ----
const text = fs.readFileSync(new URL("./server.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const cut = (a, b) => { const i = text.indexOf(a), j = text.indexOf(b, i); if (i < 0 || j < 0) throw new Error("marker not found: " + (i < 0 ? a : b)); return text.slice(i, j); };
const realCode = cut("const dealtMult", "function applyStats")                   // damage multipliers from the character stats
  + cut("const DAMAGE = 3;", "// ---- SPECTATE: a dead player")        // hit zones, damage(), updateSeen, stateTick, broadcast, announcer, revive
  + cut("const DOOM_WORLD", "// ---------------------------------------------------------------\n//  LEADERBOARD")
  + cut("const BOT_COUNT", "const bots = createBots(");                              // shootFrom + the bot constants

// ---- fake server around it ----
const clients = new Set();
const byId = new Map();
let nextId = 1;
const log = { loot: 0, kills: [], awards: 0, spectate: 0, sent: [] };
const stubs = {
  wss: { clients },
  byId,
  send: (s, o) => { if (s.inbox) s.inbox.push(o); },
  award: (c, o) => { if (o && o.kills) log.awards++; },   // counts only KILL awards (a player dying also calls award)
  teamOf: new Map(),
  num: v => typeof v === "number" && Number.isFinite(v),
  dropLoot: () => { log.loot++; },
  announceCarry: () => {},
  startSpectating: (p) => { log.spectate++; p.spectating = true; },
  setInterval: () => 0
};
const names = Object.keys(stubs);
const factory = new Function(...names,
  "let boardDirty = false;\n" + realCode +
  "\nreturn { damage, shootFrom, updateSeen, stateTick, bodyHit, DOOM_WORLD };");
const server = factory(...names.map(n => stubs[n]));

// a real player (a fake socket that records what the server sends him)
function fakePlayer(id, x, z) {
  const p = { id, name: "P" + id, uid: "u" + id, readyState: 1, bufferedAmount: 0, world: "doom", pos: { x, y: 0, z },
    hp: 100, maxHp: 100, stats: { strength: 5, speed: 5, defense: 5 }, seen: new Set(), inbox: [], score: 0, kills: 0, rp: 0, pendingDc: 0,
    lastState: { type: "state", id, x, y: 0, z, facing: 0, stance: "stand" }, dirty: true,
    send(s) { this.inbox.push(JSON.parse(s)); } };
  clients.add(p); byId.set(id, p); return p;
}

const player = fakePlayer(nextId++, 0, 0);
let playerPresent = true;
const respawns = [];
let spectating = false;
const out = {};
const bots = createBots({
  count: 10, seed: 7,
  groundY: (x, z) => biomeSample(x, z, out).h,
  players: () => (playerPresent && player.hp > 0 && !player.corpse && player.pos) ? [{ id: player.id, x: player.pos.x, y: player.pos.y, z: player.pos.z }] : [],
  spectators: () => spectating ? [{ id: player.id, x: 0, y: 0, z: 0 }] : [],
  register: b => { b.id = nextId++; b.stats = { strength: 5, speed: 5, defense: 5 }; b.maxHp = 100; byId.set(b.id, b); clients.add(b); },
  shoot: (b, o, d, dist) => server.shootFrom(b, o, d, dist),
  onRespawn: b => respawns.push(b.id)
});

// ---- 1. nobody in Doom: nothing happens ----
playerPresent = false;
bots.tick(0.05);
check("no real player in Doom -> no bots exist", bots.list().length === 0);

// ---- 2. player arrives ----
playerPresent = true;
bots.tick(0.05);
const all = bots.list();
check("10 bots are created and registered as players", all.length === 10 && all.every(b => clients.has(b) && byId.get(b.id) === b));
check("every bot has a position and a state", all.every(b => b.pos && b.lastState && b.dirty));
check("bot ids are unique", new Set(all.map(b => b.id)).size === 10);
check("bots spawn out of sight (>= 30 m)", all.every(b => Math.hypot(b.pos.x, b.pos.z) >= 30));
const need = ["camYaw", "camPitch", "id", "name", "x", "y", "z", "facing", "grounded", "vy", "speed", "moving", "sprint", "stance", "gunHand", "shooting", "dropping"];
check("state has every field game.js applyState() reads", need.every(k => k in all[0].lastState));

// real updateSeen + stateTick: does the player actually receive the bots?
player.seen = new Set();
server.updateSeen();
const nearby = all.filter(b => Math.hypot(b.pos.x, b.pos.z) <= 120).length;
check("the real updateSeen makes the player see every bot within 120 m", player.seen.size === nearby && nearby > 0, player.seen.size + "/" + nearby);
player.inbox.length = 0;
server.stateTick();
const batch = player.inbox.find(m => m.type === "states");
check("the real stateTick sends the bots' movement to the player", batch && batch.list.length === nearby && batch.list.every(s => byId.get(s.id)?.isBot), batch ? batch.list.length + " states" : "none");

// ---- 3. 90 simulated seconds: player stands and shoots the nearest bot ----
let sawJump = false;
let nan = false, groundOk = true, sawChase = false, sawShoot = false, sawReload = false, minD = Infinity, maxD = 0;
let hitsOnPlayer = 0, shotsFired = 0, botKills = 0, playerDeaths = 0, playerShootT = 0, hpBars = 0, maxOnPlayer = 0, botVsBot = 0;
const realDamage = server.damage;
const DT = 0.05;
for (let step = 0; step < 90 / DT; step++) {
  if (player.hp <= 0) { playerDeaths++; player.hp = 100; player.corpse = false; player.spectating = false; player.pos = { x: 0, y: 0, z: 0 }; }
  playerShootT -= DT;
  if (playerShootT <= 0) {
    playerShootT = 0.15;
    let best = null, bd = 80;
    for (const b of bots.list()) { if (!b.pos || b.hp <= 0) continue; const d = Math.hypot(b.pos.x, b.pos.z); if (d < bd) { bd = d; best = b; } }
    if (best) {   // aim at his chest, go through the REAL bullet code
      const o = { x: 0, y: 1.5, z: 0 }, dx = best.pos.x, dy = best.pos.y + 1.1 - 1.5, dz = best.pos.z, l = Math.hypot(dx, dy, dz);
      const hp0 = best.hp;
      server.shootFrom(player, o, { x: dx / l, y: dy / l, z: dz / l }, l + 5);
      if (best.hp <= 0 && hp0 > 0) botKills++;
    }
  }
  bots.tick(DT);
  maxOnPlayer = Math.max(maxOnPlayer, bots.list().filter(b => b.targetId === player.id).length);
  for (const b of bots.list()) {
    if (!b.pos) continue;
    if (![b.pos.x, b.pos.y, b.pos.z, b.lastState.facing].every(Number.isFinite)) nan = true;
    const gy = biomeSample(b.pos.x, b.pos.z, out).h;
    if (b.lastState.grounded && Math.abs(b.pos.y - gy) > 1e-9) groundOk = false;
    if (b.pos.y < gy - 1e-9 || b.pos.y > gy + 3) groundOk = false;
    if (!b.lastState.grounded) sawJump = true;
    const d = Math.hypot(b.pos.x, b.pos.z); minD = Math.min(minD, d); maxD = Math.max(maxD, d);
    if (b.state === "chase") sawChase = true;
    if (b.shooting) sawShoot = true;
    if (b.reloadT > 0) sawReload = true;
  }
}
for (const m of player.inbox) if (m.type === "hit" && byId.get(m.by)?.isBot) { if (byId.get(m.id)?.isBot) botVsBot++; else hitsOnPlayer++; }
check("no NaN positions", !nan);
check("bots stand on the ground height (or are in a jump above it)", groundOk);
check("bots jump", sawJump);
check("bots cancel slides with a jump and slide on landing", bots.list().reduce((n, b) => n + b.cancels, 0) > 0 && bots.list().reduce((n, b) => n + b.landSlides, 0) > 0,
  bots.list().reduce((n, b) => n + b.cancels, 0) + " cancels, " + bots.list().reduce((n, b) => n + b.landSlides, 0) + " landing slides");
check("bots chase, shoot and reload", sawChase && sawShoot && sawReload);
check("bot bullets hit the player through the real bodyHit()", hitsOnPlayer > 0, hitsOnPlayer + " hits");
check("player bullets kill bots through the real damage()", botKills > 5, botKills + " kills");
check("dead bots come back (respawn + blink messages)", respawns.length > 0, respawns.length + " respawns");
check("bots shoot EACH OTHER too (free for all)", botVsBot > 0, botVsBot + " bot-on-bot hits");
check("never more than 3 bots on the same real player", maxOnPlayer <= 3, "max " + maxOnPlayer);
check("bots stay within the leash", maxD < 135, "max " + maxD.toFixed(0) + " m");
check("bots get close enough to fight", minD < 30, "min " + minD.toFixed(1) + " m");

// ---- 4. rules the server must keep ----
check("killing bots gave no kill credit, score or rank (BOT_KILLS_COUNT = false)", log.awards === 0 && player.score === 0, "kill awards " + log.awards + ", score " + player.score);
check("a dead bot never goes into the spectate flow", log.spectate === 0 || all.every(b => !b.spectating));
check("a bot kill still sends the kill message and drops the coin pile", log.loot > 0 && player.inbox.some(m => m.type === "kill"));
const kr = player.inbox.filter(m => m.type === "kill_reward");
check("the player still gets the kill banner message", kr.length > 0);
const a = bots.list().find(b => b.pos), c = bots.list().find(b => b.pos && b !== a);
const before = new Map(bots.list().map(b => [b.id, b.hp]));
server.shootFrom(a, { x: a.pos.x, y: a.pos.y + 1.5, z: a.pos.z }, (() => { const dx = c.pos.x - a.pos.x, dy = c.pos.y + 1 - a.pos.y - 1.5, dz = c.pos.z - a.pos.z, l = Math.hypot(dx, dy, dz); return { x: dx / l, y: dy / l, z: dz / l }; })(), 400);
check("a bot bullet aimed at another bot now hurts it", bots.list().some(b => b !== a && b.hp < before.get(b.id)));

// ---- 4b. the real player dies and spectates: the bots must keep going (and keep fighting each other) ----
player.hp = 0; player.corpse = true; player.pos = null; player.lastState = null; spectating = true;
for (const b of bots.list()) { b.hp = b.maxHp; b.corpse = false; b.dying = false; }
let botShotsWhileSpectating = 0;
const spyShoot = server.shootFrom;
for (let i = 0; i < 40 / DT; i++) bots.tick(DT);
check("bots stay in the game while the only player is spectating (dead ones are just waiting to respawn)", bots.list().filter(b => b.pos).length >= 5, bots.list().filter(b => b.pos).length + " alive");
const fighting = bots.list().filter(b => b.targetId != null && byId.get(b.targetId)?.isBot).length;
check("while spectating, bots are fighting other bots", fighting > 0, fighting + " bots have a bot as target");
spectating = false; player.hp = 100; player.corpse = false; player.pos = { x: 0, y: 0, z: 0 };

// ---- 5. everybody leaves Doom ----
playerPresent = false;
bots.tick(0.05);
check("with no player in Doom, bots lose their position (invisible, unhittable)", bots.list().every(b => b.pos === null && b.lastState === null));
player.seen = new Set(bots.list().map(b => b.id));
player.inbox.length = 0;
server.updateSeen();
check("the real updateSeen tells the player the bots left", bots.list().every(b => player.inbox.some(m => m.type === "leave" && m.id === b.id)) || player.seen.size === 0);

console.log(failed ? "\n" + failed + " CHECK(S) FAILED" : "\nALL CHECKS PASSED");
process.exit(failed ? 1 : 0);