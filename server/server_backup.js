import { WebSocketServer } from "ws";
import http from "http";
import fs from "fs";
import { timingSafeEqual } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { createZuriCorridor } from "./corridor-server.js";
import { createKiaaClones } from "./clone-server.js";
import { createPaystack } from "./paystack-server.js";

// the SECRET service_role key lives only here, in .env on your computer. Never put it in public/
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Start with: node --env-file=.env server.js");
  process.exit(1);
}
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } });

// ---------------------------------------------------------------
//  CHARACTER STATS (passive, always on)
//  stat 5 = normal (x1.0). Each point moves things by a few percent.
// ---------------------------------------------------------------
const CHARACTERS = {
  kaito:  { strength: 5, speed: 9, defense: 4 },
  dario:  { strength: 4, speed: 5, defense: 9 },
  soren:  { strength: 7, speed: 6, defense: 5 },
  maeto:  { strength: 6, speed: 7, defense: 5 },
  remy:   { strength: 5, speed: 8, defense: 4 },
  anika:  { strength: 5, speed: 6, defense: 6 },
  zuri:   { strength: 4, speed: 5, defense: 9 },
  selene: { strength: 6, speed: 5, defense: 6 },
  kiaa:   { strength: 5, speed: 6, defense: 6 },
  yuki:   { strength: 5, speed: 6, defense: 7 },
};
const DEFAULT_STATS = { strength: 5, speed: 5, defense: 5 };

const dealtMult = s => 0.8 + 0.04 * s.stats.strength;   // 0.84 .. 1.20
const takenMult = s => 1.2 - 0.04 * s.stats.defense;    // 1.16 .. 0.80
const speedMult = s => 0.9 + 0.02 * s.stats.speed;      // 0.92 .. 1.10

function applyStats(s) {
  s.stats = CHARACTERS[s.character] || DEFAULT_STATS;
  s.maxHp = 100;   // later: 100 + (level - 1) * 5
}

// ---------------------------------------------------------------
//  CHARACTER SKILLS (the register: data only, effects come later)
//  duration: seconds the skill stays active (0 = instant, one-shot)
//  ends:     "timer" = ends when duration is over
//            "range" = ends when no enemy is inside `range` (Selene)
//  cooldown: seconds, starts when the skill ENDS
//  range:    meters, only for skills that use it
//  params:   numbers the effect code will read later
// ---------------------------------------------------------------
const SKILLS = {
  kaito:  { name: "Velocity",         desc: "40% increased running speed",                                  duration: 5,  ends: "timer", cooldown: 35, params: { speedBoost: 4.4 } },
  dario:  { name: "Barrier Architect", desc: "Deploy unlimited indestructible Gloo Walls",                   duration: 20, ends: "timer", cooldown: 40, params: {} },
  soren:  { name: "Hunter's Mark",    desc: "Reveals all enemies within 100m on the minimap",               duration: 5,  ends: "timer", cooldown: 40, range: 100, params: {} },
  maeto:  { name: "Skybreak",         desc: "Powerful additional upward mid-air boost",                     duration: 0,  ends: "timer", cooldown: 10, params: { boosts: 1 } },
  remy:   { name: "Phantom",          desc: "Temporary optical camouflage",                                 duration: 6,  ends: "timer", cooldown: 40, params: {} },
  anika:  { name: "System Breach",    desc: "Disrupts enemy HUD and minimap within 80m",                    duration: 5,  ends: "timer", cooldown: 40, range: 80, params: {} },
  zuri:   { name: "Phase Corridor",   desc: "Creates a moving, indestructible protective box",              duration: 8,  ends: "timer", cooldown: 40, params: {} },
  selene: { name: "Soul Drain",       desc: "Drains 3 HP/s from every enemy within 25m",                    duration: 10, ends: "range", cooldown: 35, range: 25, params: { dps: 3 } },
  kiaa:   { name: "Clone Shift",      desc: "Creates 5 bodies; unlimited swaps, only the real body takes damage", duration: 8, ends: "timer", cooldown: 45, params: { clones: 5 } },
  yuki:   { name: "Time Lock",        desc: "Slows enemy movement by 50% and turning/aiming by 40% within 30m", duration: 6, ends: "timer", cooldown: 45, range: 30, params: { moveSlow: 0.5, aimSlow: 0.4 } },
};

// One slot per character. Fill these in one at a time.
//   start(s, now)      runs when the skill turns on
//   tick(s, now, dt)   runs every 100ms while it is on
//   end(s, now)        runs when it turns off (timer, range, or death)
// Leave a slot out and that character's skill simply does nothing yet.
const corridor = createZuriCorridor((msg, world) => broadcast(msg, null, world));
const clones = createKiaaClones((msg, world, except) => broadcast(msg, except, world), (p, o, d, dist) => rayHit(p, o, d, dist));
const SKILL_EFFECTS = {
  kiaa: clones.effect,     // Clone Shift
  zuri: corridor.effect,   // Phase Corridor
  // kaito:  { start(s) {}, end(s) {} },
  selene: {                // Soul Drain
    start(s) { s.drainAcc = 0; s.drainHadTargets = false; },
    tick(s, now, dt) {
      if (s.world !== DOOM_WORLD) { endSkill(s); return; }   // damage only exists in Planet Doom
      const def = SKILLS.selene;
      const victims = enemiesInRange(s, def.range);
      const ids = victims.map(v => v.id);
      if (ids.length || s.drainHadTargets) broadcast({ type: "drain", id: s.id, t: ids }, null, s.world);   // clients draw a rope to each one (an empty list is sent once, to clear the ropes)
      s.drainHadTargets = ids.length > 0;
      s.drainAcc = (s.drainAcc || 0) + def.params.dps * dt;
      const whole = Math.floor(s.drainAcc);                  // apply whole HP, so there are about 3 hit messages a second, not 10
      if (whole < 1 || !victims.length) return;
      s.drainAcc -= whole;
      for (const v of victims) damage(v, s, whole, "drain");
    },
    end(s) { broadcast({ type: "drain", id: s.id, t: [] }, null, s.world); }   // ropes disappear
  },
};

// what the client is allowed to know about a skill
function skillPublic(id) {
  const k = SKILLS[id];
  return k ? { id, name: k.name, desc: k.desc, duration: k.duration, cooldown: k.cooldown, range: k.range || 0 } : null;
}

// ---------------------------------------------------------------
//  Skill state machine: ready -> active -> cooldown -> ready
// ---------------------------------------------------------------
function sendSkill(s) {
  const k = s.skill, now = Date.now();
  send(s, {
    type: "skill",
    state: k.state,
    activeMs: k.state === "active" && k.endsAt ? Math.max(0, k.endsAt - now) : 0,
    cooldownMs: k.state === "cooldown" ? Math.max(0, k.readyAt - now) : 0,
    fx: k.state === "active" ? (SKILLS[s.character]?.params || {}) : {}   // numbers the client may need (e.g. speedBoost)
  });
}

function enemiesInRange(s, range) {
  const out = [];
  if (!s.pos) return out;
  for (const c of wss.clients) {
    if (c === s || c.readyState !== 1 || !c.pos || c.hp <= 0 || c.world !== s.world) continue;
    if (Math.hypot(c.pos.x - s.pos.x, c.pos.y - s.pos.y, c.pos.z - s.pos.z) <= range) out.push(c);
  }
  return out;
}

function startSkill(s) {
  const def = SKILLS[s.character];
  if (!def || !s.skill || s.skill.state !== "ready" || s.hp <= 0) return;
  const now = Date.now();
  if (def.ends === "range" && (s.world !== DOOM_WORLD || enemiesInRange(s, def.range).length === 0)) return;   // nothing to drain (and no damage outside Doom)
  s.skill.state = "active";
  s.skill.startedAt = now;
  s.skill.lastTick = now;
  s.skill.endsAt = def.duration > 0 ? now + def.duration * 1000 : null;   // range skills can have a time cap too
  SKILL_EFFECTS[s.character]?.start?.(s, now);
  sendSkill(s);
  if (def.ends === "timer" && def.duration === 0) endSkill(s);   // instant skills go straight to cooldown
}

function endSkill(s) {
  const def = SKILLS[s.character];
  if (!def || !s.skill || s.skill.state !== "active") return;
  const now = Date.now();
  SKILL_EFFECTS[s.character]?.end?.(s, now);
  s.skill.state = "cooldown";
  s.skill.endsAt = null;
  s.skill.readyAt = now + def.cooldown * 1000;   // cooldown starts when the skill ends
  sendSkill(s);
}

// runs every 100ms: ends skills, finishes cooldowns, calls tick effects
setInterval(() => {
  const now = Date.now();
  for (const s of wss.clients) {
    if (s.readyState !== 1 || !s.skill) continue;
    const def = SKILLS[s.character];
    if (!def) continue;
    const k = s.skill;
    if (k.state === "active") {
      const dt = (now - k.lastTick) / 1000;
      k.lastTick = now;
      SKILL_EFFECTS[s.character]?.tick?.(s, now, dt);
      if (k.endsAt && now >= k.endsAt) endSkill(s);   // Soul Drain keeps running until its timer ends, even if nobody is in range
    } else if (k.state === "cooldown" && now >= k.readyAt) {
      k.state = "ready";
      sendSkill(s);
    }
  }
}, 100);

function profileMsg(s) {
  return { type: "profile", character: s.character, level: s.level, xp: s.xp,
           stats: s.stats, speedMult: speedMult(s), maxHp: s.maxHp,
           skill: skillPublic(s.character) };
}

async function onChooseCharacter(socket, id) {
  id = String(id || "").toLowerCase();
  if (!socket.authId || !CHARACTERS[id] || socket.character) return;   // set once; remove the last check to allow changing
  const { error } = await supabase.from("profiles").update({ character: id }).eq("id", socket.authId);
  if (error) return console.log("character save failed:", error.message);
  socket.character = id;
  applyStats(socket);
  socket.hp = socket.maxHp;
  socket.skill = { state: "ready", endsAt: null, readyAt: 0, startedAt: 0, lastTick: 0 };
  send(socket, profileMsg(socket));
  sendSkill(socket);
}

// checks the player's login token and loads their saved profile
async function onHello(socket, msg) {
  if (typeof msg.token !== "string") return;
  try {
    const { data: { user }, error: authErr } = await supabase.auth.getUser(msg.token);
    if (!user) return console.log("hello rejected: bad/expired token:", authErr && authErr.message);
    const { data: prof, error: profErr } = await supabase.from("profiles")
    .select(`uid, username, coins, character, level, xp, ${DC_COL}`).eq("id", user.id).single();
    if (!prof) return console.log("hello rejected: no profile row:", profErr && profErr.message);
    socket.uid = String(prof.uid);   // always a string, so lookups match what clients send
    socket.authId = user.id;
    socket.name = prof.username;
    socket.coins = Number(prof.coins);
    socket.dc = Number(prof[DC_COL] || 0);
    socket.pendingDc = 0;
    // saved character, level and xp, so stats and skill are ready right after login
    socket.character = prof.character || null;
    socket.level = prof.level || 1;
    socket.xp = prof.xp || 0;
    applyStats(socket);
    socket.hp = socket.maxHp;
    socket.skill = socket.character ? { state: "ready", endsAt: null, readyAt: 0, startedAt: 0, lastTick: 0 } : null;
    online.set(socket.uid, socket);
    console.log("hello from", socket.uid, socket.name, socket.character || "(no character yet)");
    send(socket, { type: "coins", amount: 0, total: socket.coins });
    send(socket, { type: "dc", amount: 0, total: socket.dc });
    send(socket, profileMsg(socket));
    if (socket.skill) sendSkill(socket);
  } catch (e) {
    console.log("hello failed:", e.message);
  }
}

// HTTP (Paystack top-ups) and the game WebSocket share one port
const paystackHandler = createPaystack({
  supabase,
  // a top-up was credited: if the player is online, update their token counter live
  onCredited: (authId, tokens, total) => {
    for (const sock of wss.clients) {
      if (sock.authId === authId) { sock.coins = total; send(sock, { type: "coins", amount: tokens, total }); }
    }
  },
});
const httpServer = http.createServer(async (req, res) => {
  if (await paystackHandler(req, res)) return;
  // live player count for the admin panel (needs ADMIN_STATS_KEY set in Railway; the panel sends its access key)
  if (req.url.split("?")[0] === "/admin/stats") {
    res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN?.split(",")[0].trim() || "*");
    res.setHeader("Access-Control-Allow-Headers", "x-admin-key");
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    const want = process.env.ADMIN_STATS_KEY || "";
    const got = String(req.headers["x-admin-key"] || "");
    const ok = want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
    if (!ok) { res.writeHead(401); return res.end(); }
    let connected = 0, loggedIn = 0;
    for (const s of wss.clients) { if (s.readyState === 1) { connected++; if (s.authId) loggedIn++; } }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ connected, loggedIn }));
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ok");
});
const wss = new WebSocketServer({ server: httpServer });
httpServer.listen(process.env.PORT || 8080);

// ---------------------------------------------------------------
//  UPDATE SIGNAL (notification bell on the client)
//  - every player gets SERVER_VERSION in the welcome message
//  - watcher.js (or anything that knows UPDATE_TOKEN) can send { type:"admin_update", token, text }
//    and every connected player gets { type:"update_available" }
//  - on a redeploy / restart (SIGTERM from Railway, Ctrl+C locally) players are told BEFORE the socket drops
//  Set UPDATE_TOKEN in Railway > Variables (any long random string). Without it, admin_update is ignored.
// ---------------------------------------------------------------
const SERVER_VERSION = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.SERVER_VERSION || "dev") + "-" + Date.now().toString(36);
const UPDATE_TOKEN = process.env.UPDATE_TOKEN || "";

function tokenOk(t) {
  if (!UPDATE_TOKEN || typeof t !== "string") return false;
  const a = Buffer.from(t), b = Buffer.from(UPDATE_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

function onAdminUpdate(socket, msg) {
  if (!tokenOk(msg.token)) { console.log("admin_update refused (bad token)"); return; }
  const text = typeof msg.text === "string" ? msg.text.slice(0, 120) : "";
  console.log("update signal from watcher:", text || "(no text)");
  broadcast({ type: "update_available", reason: "watcher", text });
}

let shuttingDown = false;
function onShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("shutting down: telling players an update is coming");
  broadcast({ type: "update_available", reason: "restart" });
  setTimeout(() => process.exit(0), 700);   // lets the message leave before the process ends
}
process.on("SIGTERM", onShutdown);
process.on("SIGINT", onShutdown);
// ---------------------------------------------------------------
//  CALLS: routes ring / accept / decline / hang up between two players
// ---------------------------------------------------------------
const RING_TIME = 30000;    // ms before an unanswered call times out
const online = new Map();   // uid -> socket
const calls = new Map();    // socket.id -> call (both players point at the same call)

function send(sock, obj) {
  if (sock && sock.readyState === 1) sock.send(JSON.stringify(obj));
}

// ends a call and tells both sides, using each side's view of the other player
function endCall(call, typeA, typeB = typeA) {
  clearTimeout(call.timer);
  calls.delete(call.a.id);
  calls.delete(call.b.id);
  send(call.a, { type: typeA, with: call.b.uid, name: call.b.name });
  send(call.b, { type: typeB, with: call.a.uid, name: call.a.name });
}

function onCallInvite(socket, toUid) {
  if (calls.has(socket.id)) return send(socket, { type: "call-failed", reason: "busy" });
  const target = toUid != null ? online.get(String(toUid)) : null;
  if (!target || target === socket) {
    // debug: shows who the server thinks is online, to find out why a call says "offline"
    console.log("call says offline: caller", socket.uid, "wants", toUid, "| online uids:", [...online.keys()]);
    return send(socket, { type: "call-failed", reason: "offline" });
  }
  if (calls.has(target.id)) return send(socket, { type: "call-failed", reason: "busy" });

  const call = { a: socket, b: target, state: "ringing", timer: null };
  call.timer = setTimeout(() => endCall(call, "call-timeout", "call-ended"), RING_TIME);
  calls.set(socket.id, call);
  calls.set(target.id, call);

  send(target, { type: "incoming-call", from: socket.uid, fromId: socket.id, name: socket.name });
  send(socket, { type: "ringing", to: target.uid, name: target.name });
}

function onCallAccept(socket) {
  const call = calls.get(socket.id);
  if (!call || call.state !== "ringing" || call.b !== socket) return;   // only the callee can accept
  clearTimeout(call.timer);
  call.state = "active";
  send(call.a, { type: "call-accepted", with: call.b.uid, withId: call.b.id, name: call.b.name });
  send(call.b, { type: "call-accepted", with: call.a.uid, withId: call.a.id, name: call.a.name });
}

function onCallDecline(socket) {
  const call = calls.get(socket.id);
  if (!call || call.state !== "ringing" || call.b !== socket) return;
  endCall(call, "call-declined");
}

function onCallHangup(socket) {
  const call = calls.get(socket.id);
  if (call) endCall(call, "call-ended");
}

// the friends list asks "which of these uids are online?" and gets back only the online ones
function onPresenceQuery(socket, msg) {
  if (!socket.uid || !Array.isArray(msg.uids)) return;   // must be logged in
  const out = [];
  for (const u of msg.uids.slice(0, 200)) {
    const s = online.get(String(u));
    if (s && s.readyState === 1) out.push(String(u));
  }
  send(socket, { type: "presence", online: out });
}
let nextId = 1;

// ---------------------------------------------------------------
//  PROXIMITY VOICE: audio goes peer to peer (WebRTC). The server only decides WHO connects
//  to WHOM (the closest players in range, a few per player) and relays the handshake.
// ---------------------------------------------------------------
const VOICE_RANGE = 30;        // metres. THE number to change. Voices fade smoothly and are silent at this distance
const VOICE_MAX_PEERS = 8;     // each player connects to at most this many of the closest players (keep 6 to 8)
const VOICE_MARGIN = 5;        // metres: an existing connection survives until RANGE + this, so walking along the edge doesn't flap
const VOICE_STICKY = 3;        // metres: current peers count as this much closer when picking the closest N
const VOICE_TICK_MS = 500;     // how often the matching runs
// STUN alone fails for some players (mobile networks, strict routers). For those you need a TURN server:
// set VOICE_ICE_SERVERS in .env to a JSON list, e.g. [{"urls":"stun:..."},{"urls":"turn:...","username":"...","credential":"..."}]
const VOICE_ICE_SERVERS = (() => {
  try { const v = JSON.parse(process.env.VOICE_ICE_SERVERS); if (Array.isArray(v) && v.length) return v; } catch (e) {}
  return [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
})();

const byId = new Map();   // socket.id -> socket (for relaying handshakes)

// players: sockets in ONE world that are in voice and have a position.
// Returns Map(id -> Set of ids) = the connections each player should have.
// A connection exists only if BOTH players have each other in their closest N, so nobody ever goes over the cap.
function pickVoicePeers(players) {
  const wants = new Map();
  for (const a of players) {
    const cand = [];
    for (const b of players) {
      if (a === b) continue;
      const had = a.voice.peers.has(b.id);
      const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z);
      if (d > VOICE_RANGE + (had ? VOICE_MARGIN : 0)) continue;
      cand.push({ id: b.id, key: had ? d - VOICE_STICKY : d });
    }
    cand.sort((p, q) => p.key - q.key);
    wants.set(a.id, new Set(cand.slice(0, VOICE_MAX_PEERS).map(c => c.id)));
  }
  const out = new Map();
  for (const a of players) {
    const keep = new Set();
    for (const id of wants.get(a.id)) if (wants.get(id).has(a.id)) keep.add(id);
    out.set(a.id, keep);
  }
  return out;
}

function setVoicePeers(s, next) {
  const prev = s.voice.peers;
  if (prev.size === next.size && [...next].every(id => prev.has(id))) return;   // nothing changed
  s.voice.peers = next;
  send(s, { type: "voice_peers", peers: [...next] });
}

function voiceTick() {
  const worlds = new Map();
  for (const c of wss.clients) {
    if (c.readyState !== 1 || !c.voice || !c.pos) continue;
    if (!worlds.has(c.world)) worlds.set(c.world, []);
    worlds.get(c.world).push(c);
  }
  const handled = new Set();
  for (const list of worlds.values()) {
    const next = pickVoicePeers(list);
    for (const s of list) { handled.add(s); setVoicePeers(s, next.get(s.id)); }
  }
  // voice players who dropped out of the lists above (changed world, no position yet): disconnect them
  for (const c of wss.clients) if (c.voice && !handled.has(c) && c.voice.peers.size) setVoicePeers(c, new Set());
}
setInterval(voiceTick, VOICE_TICK_MS);

function onVoiceJoin(s) {
  if (!s.uid || s.voice) return;   // logged-in players only
  s.voice = { peers: new Set() };
  send(s, { type: "voice_config", range: VOICE_RANGE, maxPeers: VOICE_MAX_PEERS, iceServers: VOICE_ICE_SERVERS });
}

function onVoiceLeave(s) {
  if (!s.voice) return;
  s.voice = null;
  voiceTick();   // the players he was connected to hear about it now
}

// relays a WebRTC handshake message, but only between two players the server matched
function onVoiceSignal(s, msg) {
  if (!s.voice || !num(msg.to) || !msg.data || typeof msg.data !== "object") return;
  if (!s.voice.peers.has(msg.to)) return;
  const t = byId.get(msg.to);
  if (!t || t.readyState !== 1) return;
  if (JSON.stringify(msg.data).length > 12000) return;
  send(t, { type: "voice_signal", from: s.id, data: msg.data });
}

// ---------------------------------------------------------------
//  BUILDING: every placed piece lives here, so all players see the same world
// ---------------------------------------------------------------
const BUILD_FILE = process.env.BUILD_FILE || "builds.json";   // pieces are saved here, so they survive a server restart
const MAX_PIECES = 100000;
const builds = new Map();           // uid -> piece

try {
  for (const p of JSON.parse(fs.readFileSync(BUILD_FILE, "utf8"))) builds.set(p.uid, p);
  console.log("loaded", builds.size, "pieces from", BUILD_FILE);
} catch (e) { /* no save file yet */ }

let saveTimer = null;
function saveBuilds() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {      // wait a moment, so many quick changes become one write
    saveTimer = null;
    fs.writeFile(BUILD_FILE, JSON.stringify([...builds.values()]), err => {
      if (err) console.log("could not save builds:", err.message);
    });
  }, 1000);
}

const num = v => typeof v === "number" && Number.isFinite(v);

// checks a piece sent by a player and returns a clean copy, or null if it looks wrong
function cleanPiece(p) {
  if (!p || typeof p.uid !== "string" || p.uid.length > 40) return null;
  if (typeof p.id !== "string" || p.id.length > 40) return null;
  if (!Array.isArray(p.q) || p.q.length !== 4 || !p.q.every(num)) return null;
  if (![p.x, p.y, p.z, p.sx, p.sy, p.sz].every(num)) return null;
  return { uid: p.uid, id: p.id, x: p.x, y: p.y, z: p.z, q: p.q, sx: p.sx, sy: p.sy, sz: p.sz };
}

// ---------------------------------------------------------------
//  TERRAIN PAINT: grass and mud. The server keeps every blade and patch, so all players see the same field.
//  Players send small batches of operations: [1, x, y, z, a, b] adds one, [0, x, z] erases around a spot.
//  The server checks them, stores them, and passes them on to everyone else.
//  Grass item = [x, y, z, height, angle]     Mud item = [x, y, z, angle, size]
// ---------------------------------------------------------------
const PAINT_FILE = process.env.PAINT_FILE || "paint.json";   // saved here, so it survives a restart
const PAINT_CELL = 8;        // metres per storage cell (same as CHUNK in grass.js / mud.js)
const PAINT_BRUSH = 0.55;    // erase radius in metres. KEEP IN STEP with BRUSH_RADIUS in grass.js
const PAINT_MAX_OPS = 300;   // most operations accepted in one message
const PAINT_RATE = 6000;     // most operations one player may send per second
const PAINT_BATCH = 3000;    // items per message when a player joins
const PAINT_KINDS = {
  grass: { max: 400000, ok: it => it[3] > 0 && it[3] <= 2 },   // height 0..2 m
  mud:   { max: 150000, ok: it => it[4] > 0 && it[4] <= 3 }    // size 0..3
};
const paint = { grass: new Map(), mud: new Map() };   // kind -> Map("cx,cz" -> items)
const paintCount = { grass: 0, mud: 0 };
let paintCache = null;       // the join messages, built once and reused until something changes
let paintSaveTimer = null;

const paintKey = (x, z) => Math.floor(x / PAINT_CELL) + "," + Math.floor(z / PAINT_CELL);

function paintAdd(kind, item) {
  const k = paintKey(item[0], item[2]);
  let arr = paint[kind].get(k);
  if (!arr) { arr = []; paint[kind].set(k, arr); }
  arr.push(item);
  paintCount[kind]++;
}

// the same rule the clients use, so every screen ends up identical
function paintErase(kind, x, z) {
  const store = paint[kind], r2 = PAINT_BRUSH * PAINT_BRUSH;
  const c0x = Math.floor((x - PAINT_BRUSH) / PAINT_CELL), c1x = Math.floor((x + PAINT_BRUSH) / PAINT_CELL);
  const c0z = Math.floor((z - PAINT_BRUSH) / PAINT_CELL), c1z = Math.floor((z + PAINT_BRUSH) / PAINT_CELL);
  for (let cx = c0x; cx <= c1x; cx++) {
    for (let cz = c0z; cz <= c1z; cz++) {
      const key = cx + "," + cz;
      const arr = store.get(key);
      if (!arr) continue;
      const keep = arr.filter(it => { const dx = it[0] - x, dz = it[2] - z; return dx * dx + dz * dz >= r2; });
      if (keep.length === arr.length) continue;
      paintCount[kind] -= arr.length - keep.length;
      if (keep.length) store.set(key, keep); else store.delete(key);
    }
  }
}

// checks one operation from a player and returns a clean copy, or null if it looks wrong
function cleanPaintOp(kind, op) {
  if (!Array.isArray(op)) return null;
  if (op[0] === 0) {
    if (op.length !== 3 || !num(op[1]) || !num(op[2]) || Math.abs(op[1]) > 20000 || Math.abs(op[2]) > 20000) return null;
    return [0, op[1], op[2]];
  }
  if (op[0] === 1) {
    if (op.length !== 6 || !op.every(num)) return null;
    const it = op.slice(1);
    if (Math.abs(it[0]) > 20000 || Math.abs(it[2]) > 20000 || Math.abs(it[1]) > 2000) return null;
    if (!PAINT_KINDS[kind].ok(it)) return null;
    return [1, ...it];
  }
  return null;
}

try {
  const saved = JSON.parse(fs.readFileSync(PAINT_FILE, "utf8"));
  for (const kind in PAINT_KINDS) {
    for (const it of saved[kind] || []) {
      if (Array.isArray(it) && it.length === 5 && it.every(num)) paintAdd(kind, it);
    }
  }
  console.log("loaded", paintCount.grass, "grass blades and", paintCount.mud, "mud patches from", PAINT_FILE);
} catch (e) { /* no save file yet */ }

function savePaint() {
  if (paintSaveTimer) return;
  paintSaveTimer = setTimeout(() => {      // wait a few seconds, so a whole brush stroke is one write
    paintSaveTimer = null;
    const out = {};
    for (const kind in paint) {
      out[kind] = [];
      for (const arr of paint[kind].values()) for (const it of arr) out[kind].push(it);
    }
    const tmp = PAINT_FILE + ".tmp";       // write to a temp file first, so a crash can't leave half a save
    fs.writeFile(tmp, JSON.stringify(out), err => {
      if (err) return console.log("could not save paint:", err.message);
      fs.rename(tmp, PAINT_FILE, err2 => { if (err2) console.log("could not save paint:", err2.message); });
    });
  }, 3000);
}

function onPaint(socket, msg) {
  const K = PAINT_KINDS[msg.kind];
  if (!K || !Array.isArray(msg.ops)) return;
  const now = Date.now();
  if (!socket.paintWin || now - socket.paintWin.t >= 1000) socket.paintWin = { t: now, n: 0 };
  const clean = [];
  for (const op of msg.ops.slice(0, PAINT_MAX_OPS)) {
    if (socket.paintWin.n >= PAINT_RATE) break;
    const o = cleanPaintOp(msg.kind, op);
    if (!o) continue;
    socket.paintWin.n++;
    if (o[0] === 1) {
      if (paintCount[msg.kind] >= K.max) continue;   // the field is full
      paintAdd(msg.kind, o.slice(1));
    } else {
      paintErase(msg.kind, o[1], o[2]);
    }
    clean.push(o);
  }
  if (!clean.length) return;
  paintCache = null;
  savePaint();
  broadcast({ type: "paint", kind: msg.kind, ops: clean }, socket);
}

// everything painted so far, in batches (built once, reused for every player who joins)
function sendPaintAll(sock) {
  if (!paintCache) {
    paintCache = [];
    for (const kind in paint) {
      const items = [];
      for (const arr of paint[kind].values()) for (const it of arr) items.push(it);
      if (!items.length) { paintCache.push(JSON.stringify({ type: "paint_all", kind, items: [], first: true, last: true })); continue; }
      for (let i = 0; i < items.length; i += PAINT_BATCH) {
        paintCache.push(JSON.stringify({ type: "paint_all", kind, items: items.slice(i, i + PAINT_BATCH), first: i === 0, last: i + PAINT_BATCH >= items.length }));
      }
    }
  }
  for (const m of paintCache) if (sock.readyState === 1) sock.send(m);
}

const DAMAGE = 3;
const HIT_RADIUS = 0.6;   // how fat a player is for hit tests
const HIT_CENTER = 0.9;   // meters above her feet

// re-shows a player's bounty label to someone who just saw him come into range (Doom only)
function bountyTo(viewer, who) {
  if (who.world === DOOM_WORLD && (who.pendingDc || 0) >= DC_SHOW_MIN)
    viewer.send(JSON.stringify({ type: "dc_tag", id: who.id, amount: who.pendingDc }));
  if (who.portal) viewer.send(JSON.stringify({ type: "portal_open", id: who.id, ...who.portal }));   // his open portal too
  if (who.netBad) viewer.send(JSON.stringify({ type: "net", id: who.id, bad: true }));             // his red network bar too
}
// ---- range filter: a player's movement only goes to players who are near him ----
const VIEW_RANGE = 120;                 // metres. Raise it to see farther, lower it to save bandwidth
const VIEW2 = VIEW_RANGE * VIEW_RANGE;
function sendState(state, from) {
  const out = JSON.stringify(state);
  for (const c of wss.clients) {
    if (c === from || c.readyState !== 1 || c.world !== from.world || !c.pos || !c.seen) continue;
    const dx = c.pos.x - from.pos.x, dz = c.pos.z - from.pos.z;
    if (dx * dx + dz * dz <= VIEW2) {
      if (!c.seen.has(from.id)) { c.seen.add(from.id); bountyTo(c, from); }   // he just came into c's view
      c.send(out);
      if (!from.seen.has(c.id)) {                 // a player standing still comes into view
        from.seen.add(c.id);
        if (c.lastState) from.send(JSON.stringify(c.lastState));
        bountyTo(from, c);
      }
    } else {
      if (c.seen.delete(from.id)) c.send(JSON.stringify({ type: "leave", id: from.id }));
      if (from.seen.delete(c.id)) from.send(JSON.stringify({ type: "leave", id: c.id }));
    }
  }
}

// sends to everyone, or only to players in `world` when a world is given
function broadcast(obj, except = null, world = null) {
  const out = JSON.stringify(obj);
  for (const c of wss.clients) {
    if (c === except || c.readyState !== 1) continue;
    if (world !== null && c.world !== world) continue;
    c.send(out);
  }
}

// does the ray (o, d) hit this player within `dist`? returns distance or -1
function rayHit(p, o, d, dist) {
  const cx = p.x - o.x, cy = p.y + HIT_CENTER - o.y, cz = p.z - o.z;
  const t = cx * d.x + cy * d.y + cz * d.z;               // distance along the ray
  if (t < 0 || t > dist) return -1;
  const closest = cx * cx + cy * cy + cz * cz - t * t;    // squared gap from the ray
  return closest <= HIT_RADIUS * HIT_RADIUS ? t : -1;
}

// ---------------------------------------------------------------
//  HIT ZONES: a bullet hits the head, chest or legs, and the damage changes with the zone
// ---------------------------------------------------------------
const ZONE_MULT = { head: 2.0, chest: 1.0, legs: 0.6 };   // x damage. head = highest, legs = lowest
const ZONE_HEAD = 0.86;    // the top 14% of the body is the head
const ZONE_CHEST = 0.50;   // from the hips up to the head is the chest, below the hips is the legs
// body size per stance (metres). len = feet to top of head, r = how thick the hit shape is (bigger = easier to hit)
const BODY_STAND = { len: 1.8, r: 0.38 };
const BODY_CROUCH = { len: 1.2, r: 0.38 };   // also used while sliding
const BODY_LAY = { len: 2.0, r: 0.4, y: 0.3 };   // lying down: flat along the way he faces, centred on his position, always counts as chest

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
  if (a < 1e-9) {                              // shot runs along the tube: only the ends can be hit
    const t1 = sphere(A), t2 = sphere(B);
    return t1 < 0 ? t2 : t2 < 0 ? t1 : Math.min(t1, t2);
  }
  const t = (-b - Math.sqrt(h)) / a;
  const y = baoa + t * bard;                   // where along the tube the ray enters
  if (y > 0 && y < baba) return t >= 0 ? t : -1;   // side of the tube
  return sphere(y <= 0 ? A : B);               // otherwise it entered through the A end or the B end
}

// the head: a ball that follows his real head bone (keep these two the same as aimlock.js)
const HEAD_R = 0.2;
const HEAD_UP = 0.08;
const NECK_DROP = 0.15;   // the neck is this far (m) below his head bone. Body shots stop here, the head ball takes over above it (keep the same as aimlock.js)

// distance along the ray (o, d) to his head, or -1. null = his game sent no head position
function headHit(c, o, d) {
  const h = c.lastState && c.lastState.head;
  if (!Array.isArray(h) || h.length !== 3 || !h.every(num) || h.some(v => Math.abs(v) > 2.5)) return null;
  const px = o.x - (c.pos.x + h[0]), py = o.y - (c.pos.y + h[1] + HEAD_UP), pz = o.z - (c.pos.z + h[2]);
  const b = d.x * px + d.y * py + d.z * pz;
  const k = b * b - (px * px + py * py + pz * pz - HEAD_R * HEAD_R);
  return k < 0 ? -1 : -b - Math.sqrt(k);
}

// where does the ray (o, d) hit player c within `dist`? returns { t, zone } or null
function bodyHit(c, o, d, dist) {
  const p = c.pos, st = c.lastState || {};
  const lay = st.stance === "lay" && !st.sliding;
  const body = lay ? BODY_LAY : (st.stance === "crouch" || st.sliding) ? BODY_CROUCH : BODY_STAND;
  const f = typeof st.facing === "number" ? st.facing : 0;
  const ax = lay ? Math.sin(f) : 0, ay = lay ? 0 : 1, az = lay ? Math.cos(f) : 0;   // which way the body points
  const y0 = lay ? body.y : 0;
  const sx = p.x - (lay ? ax * body.len / 2 : 0), sy = p.y + y0, sz = p.z - (lay ? az * body.len / 2 : 0);   // feet end
  const r = body.r, e = body.len - r;
  const t = rayCapsule(o, d,
    { x: sx + ax * r, y: sy + ay * r, z: sz + az * r },
    { x: sx + ax * e, y: sy + ay * e, z: sz + az * e }, r);
  const th = headHit(c, o, d);
  if (th !== null && th >= 0 && th <= dist && (t < 0 || th <= t + 0.4)) return { t: th, zone: "head" };
  if (t < 0 || t > dist) return null;
  if (lay) return { t, zone: "chest" };
  // How high on his body is the shot? Measured where the shot passes closest to the middle of his body, not where it
  // first touches the (wider) hit shape, so the answer is the same from the front, the back, the sides, from above or below.
  let hy = o.y + d.y * t;
  const dh2 = d.x * d.x + d.z * d.z;
  if (dh2 > 1e-6) {
    let tm = -((o.x - p.x) * d.x + (o.z - p.z) * d.z) / dh2;
    tm = Math.min(Math.max(tm, t), t + 2 * r);
    hy = o.y + d.y * tm;
  }
  const rel = hy - sy;                                              // metres above his feet
  const hd = c.lastState && c.lastState.head;
  const neckY = th !== null ? hd[1] - NECK_DROP : body.len * ZONE_HEAD;   // follows his real head bone, so crouch / slide are right too
  if (rel >= neckY) return th !== null ? null : { t, zone: "head" };      // above the neck but not on the head ball = a miss
  return { t, zone: rel >= body.len * ZONE_CHEST ? "chest" : "legs" };    // neck down to the hips = body (chest), hips down to the toes = legs
}

// ---------------------------------------------------------------
//  ANNOUNCER: voice lines for the killer (the client plays them, see announcer.js)
//  Sent only to the player who earned it: { type:"announce", sound:"headshot" }
// ---------------------------------------------------------------
const STREAK_DOUBLE = 2;                // kills in a row (without dying): no timer, only dying resets it
const STREAK_TRIPLE = 3;
const STREAK_UNSTOPPABLE = 5;           // kills in a row (without dying)
const STREAK_GODLIKE = 8;
const FIRSTBLOOD_QUIET = 10 * 60 * 1000; // ms without any kill in a world: the next kill is "first blood"
const CONTACT_MISS = 3;                 // metres: a bullet passing this close to you (or hitting you) = "contact with enemy"
const CONTACT_COOLDOWN = 8000;          // ms between two contact calls for the same player
const lastKillIn = {};                  // world -> time of its last kill

function announceKill(victim, killer, kind, zone) {
  const now = Date.now();
  victim.streak = 0;
  if (killer === victim) return;
  victim.lastKiller = killer.id;                       // so he can get "revenge" later
  const quiet = now - (lastKillIn[victim.world] || 0) > FIRSTBLOOD_QUIET;
  lastKillIn[victim.world] = now;
  killer.streak = (killer.streak || 0) + 1;
  const revenge = killer.lastKiller === victim.id;     // he just killed the one who killed him last
  if (revenge) killer.lastKiller = null;
  // a headshot kill plays "headshot" FIRST, then the biggest other line (if the kill earned one)
  let sound = null;
  if (quiet) sound = "firstblood";
  else if (killer.streak === STREAK_GODLIKE) sound = "god_like";
  else if (killer.streak === STREAK_UNSTOPPABLE) sound = "unstoppable";
  else if (killer.streak === STREAK_TRIPLE) sound = "triple_kill";
  else if (killer.streak === STREAK_DOUBLE) sound = "double_kill";
  else if (revenge) sound = "revenge";
  const sounds = [];
  if (kind === "bullet" && zone === "head") sounds.push("headshot");
  if (sound) sounds.push(sound);
  if (sounds.length) send(killer, { type: "announce", sounds });
}

// "contact with enemy": only when somebody SHOOTS AT you (the bullet hits you or passes close)
function contactCall(p) {
  const now = Date.now();
  if (now - (p.lastContact || 0) < CONTACT_COOLDOWN) return;
  p.lastContact = now;
  send(p, { type: "announce", sounds: ["contact"] });
}
function bulletContacts(shooter, o, d, dist) {
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const dx = d.x / len, dy = d.y / len, dz = d.z / len;
  for (const c of wss.clients) {
    if (c === shooter || c.readyState !== 1 || !c.pos || c.hp <= 0 || c.world !== shooter.world) continue;
    const rx = c.pos.x - o.x, ry = c.pos.y + 1 - o.y, rz = c.pos.z - o.z;   // from the muzzle to his chest
    const t = rx * dx + ry * dy + rz * dz;                                   // how far along the bullet's path
    if (t < 0 || t > dist) continue;
    const px = rx - dx * t, py = ry - dy * t, pz = rz - dz * t;              // how far the path passes from him
    if (px * px + py * py + pz * pz < CONTACT_MISS * CONTACT_MISS) contactCall(c);
  }
}

// one place for damage: shooting and Soul Drain both use it
function damage(victim, killer, dmg, kind = "bullet", zone = "chest") {
  if (victim.hp <= 0) return;
  victim.hp = Math.max(0, victim.hp - dmg);
  broadcast({ type: "hit", id: victim.id, by: killer.id, hp: victim.hp, maxHp: victim.maxHp, dmg, kind, zone }, null, victim.world);   // dmg + kind let clients show the number and effect
  if (victim.hp > 0) return;

  endSkill(victim);   // an active skill stops when its owner dies, cooldown starts
  if (killer !== victim && killer.uid && killer.world === DOOM_WORLD) killer.score = (killer.score || 0) + SCORE_PER_KILL;
  boardDirty = true;
  announceKill(victim, killer, kind, zone);
  broadcast({ type: "kill", victim: victim.id, killer: killer.id,
              x: victim.pos.x, y: victim.pos.y, z: victim.pos.z }, null, victim.world);
  const carried = victim.pendingDc || 0;     // everything the victim was carrying
  victim.pendingDc = 0;
  announceCarry(victim);                     // his bounty tag disappears
  // the kill reward goes into the pile too: nothing is carried until someone picks the pile up
  const reward = killer.uid ? DC_PER_KILL : 0;
  dropLoot(victim, killer, carried + reward);
  // respawn right away: he was hidden by the kill message above, and comes back at once
  victim.corpse = true;                      // his moves are ignored until his game says it has respawned
  victim.hp = victim.maxHp;
  victim.pos = null;
  victim.lastState = null;
  victim.lootBlock = Date.now() + 3000;
  broadcast({ type: "respawn", id: victim.id }, null, victim.world);
}


// ---------------------------------------------------------------
//  DOOM CREDITS: carried (at risk) until you leave Planet Doom
// ---------------------------------------------------------------
const DOOM_WORLD = "doom";       // zone id from zones.js
const DC_PER_KILL = 25;
const DC_SHOW_MIN = 100;         // others only see your bounty from this much carried DC
const DC_COL = "doom_credits";   // your DC column in profiles

// ---------------------------------------------------------------
//  LEADERBOARD: the HIGH SCORES tower in Planet Doom
//  Score = kills x SCORE_PER_KILL, counted only while the player is in Planet Doom (it resets when he leaves).
//  Everyone in Doom gets the Top 10 whenever it changes (checked 4 times a second, sent only if different).
// ---------------------------------------------------------------
const SCORE_PER_KILL = 100;   // THE number to change
const BOARD_SIZE = 10;        // keep the same as ROWS in leaderboard.js
const BOARD_TICK_MS = 250;
let boardDirty = false;
let boardLast = "";

function boardMsg() {
  const list = [];
  for (const c of wss.clients) {
    if (c.readyState !== 1 || c.world !== DOOM_WORLD || !c.uid) continue;   // logged-in players who are in Doom
    list.push({ id: c.id, name: c.name, score: c.score || 0 });
  }
  list.sort((a, b) => b.score - a.score || a.id - b.id);   // same score: the one who came first stays higher
  return JSON.stringify({ type: "leaderboard", n: list.length, top: list.slice(0, BOARD_SIZE) });
}

function sendBoard(s) {
  if (s.readyState === 1) s.send(boardMsg());
}

setInterval(() => {
  if (!boardDirty) return;
  boardDirty = false;
  const out = boardMsg();
  if (out === boardLast) return;
  boardLast = out;
  for (const c of wss.clients) if (c.readyState === 1 && c.world === DOOM_WORLD) c.send(out);
}, BOARD_TICK_MS);

// tells the owner what they carry, and (above the threshold) tells everyone in Doom
function announceCarry(s) {
  const amt = s.pendingDc || 0;
  send(s, { type: "carry", amount: amt });
  if (s.world !== DOOM_WORLD) return;
  broadcast({ type: "dc_tag", id: s.id, amount: amt >= DC_SHOW_MIN ? amt : 0 }, s, DOOM_WORLD);
}

function saveDc(s, amount, tries = 0) {
  supabase.rpc("add_doom_credits", { p_uid: s.uid, p_amount: amount }).then(({ data, error }) => {
    if (error) {
      console.log("dc save failed:", error.message);
      if (tries < 3) setTimeout(() => saveDc(s, amount, tries + 1), 2000);   // try again, don't lose it
      return;
    }
    s.dc = Number(data);
    send(s, { type: "dc", amount, total: s.dc });
  });
}

// carried DC becomes saved DC (called when leaving Doom)
function bankDc(s) {
  const amount = s.pendingDc || 0;
  if (!amount || !s.uid) return;
  s.pendingDc = 0;
  announceCarry(s);
  saveDc(s, amount);
}

const COIN_PIECES = 12;       // coins per kill (fewer = less lag on every client)
const COIN_VALUE = 25;        // 12 x 25 = 300, same payout as before (30 x 10)
const PICKUP_R = 10;           // meters from the pile to grab all of it
const LANDING = 1.3;          // seconds before the pile can be grabbed
const KILLER_LOCK = 0;
const PILE_LIFE = 30;         // seconds before an untouched pile vanishes
let nextCoin = 1, nextPile = 1;
const piles = new Map();

function dropLoot(victim, killer, dc = 0) {
  const px = victim.pos.x, py = victim.pos.y, pz = victim.pos.z;
  const coins = [];
  for (let i = 0; i < COIN_PIECES; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 0.45 * Math.sqrt(Math.random());               // tight pile
    coins.push({
      id: nextCoin++,
      x: px, y: py, z: pz,
      rx: px + Math.cos(a) * r, rz: pz + Math.sin(a) * r,
      h: (1 - r / 0.45) * 0.4 + Math.random() * 0.08          // taller in the middle, like a heap
    });
  }
  piles.set(nextPile++, { x: px, y: py, z: pz, killer: killer.id, world: victim.world, born: Date.now(), ids: coins.map(c => c.id), dc, victim: victim.id });
  broadcast({ type: "loot", coins }, null, victim.world);
}

setInterval(() => {
  const now = Date.now();
  for (const [pid, pile] of piles) {
    const age = (now - pile.born) / 1000;
    if (age > PILE_LIFE) {
      piles.delete(pid);
      broadcast({ type: "coin_gone", ids: pile.ids }, null, pile.world);
      continue;
    }
    if (age < LANDING) continue;

    let best = null, bestD = PICKUP_R;
    for (const p of wss.clients) {
      if (p.readyState !== 1 || !p.pos || p.hp <= 0) continue;
      if (!p.uid) continue;                                    // only logged-in players can collect saved coins
      if (p.world !== pile.world) continue;                    // must be in the same world as the pile
      if (p.lootBlock && now < p.lootBlock) continue;          // just respawned: can't loot
      if (age < KILLER_LOCK && p.id !== pile.killer) continue;
      if (p.id === pile.victim) continue;                      // you can never take back your own death pile
      const d = Math.hypot(p.pos.x - pile.x, p.pos.z - pile.z);
      if (d < bestD && Math.abs(p.pos.y - pile.y) < 3) { best = p; bestD = d; }
    }

    if (best) {
      piles.delete(pid);
      broadcast({ type: "claim", ids: pile.ids, by: best.id }, null, pile.world);   // the coin shatter is visual only now
      if (pile.dc) {
        best.pendingDc = (best.pendingDc || 0) + pile.dc;   // carried, not saved
        announceCarry(best);
      }
    }
  }
}, 100);

const authIdCache = new Map();   // uid -> auth uuid
async function authIdOf(uid) {
  uid = String(uid);
  const live = online.get(uid);
  if (live && live.authId) return live.authId;
  if (authIdCache.has(uid)) return authIdCache.get(uid);
  const { data } = await supabase.from("profiles").select("id").eq("uid", uid).single();
  if (data) authIdCache.set(uid, data.id);
  return data ? data.id : null;
}

async function onChat(socket, msg) {
  const text = typeof msg.text === "string" ? msg.text.trim().slice(0, 120) : "";
  if (!socket.uid || !socket.authId || !text) return;
  const toUid = String(msg.to);
  const toId = await authIdOf(toUid);
  if (!toId) return;

  const { error } = await supabase.from("messages")
    .insert({ sender_id: socket.authId, recipient_id: toId, body: text });
  if (error) return console.log("chat save failed:", error.message);

  const target = online.get(toUid);
  if (target) send(target, { type: "chat", from: socket.uid, name: socket.name, text });
}

// last 50 messages between me and a friend, oldest first
async function onChatHistory(socket, msg) {
  if (!socket.authId) return;
  const toUid = String(msg.with);
  const otherId = await authIdOf(toUid);
  if (!otherId) return;
  const me = socket.authId;

  const { data, error } = await supabase.from("messages")
    .select("sender_id, body, created_at")
    .or(`and(sender_id.eq.${me},recipient_id.eq.${otherId}),and(sender_id.eq.${otherId},recipient_id.eq.${me})`)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return console.log("history failed:", error.message);

  send(socket, {
    type: "chat_history",
    with: toUid,
    messages: data.reverse().map(m => ({
      mine: m.sender_id === me, text: m.body, at: m.created_at
    }))
  });

  // mark theirs as read
  supabase.from("messages").update({ read_at: new Date().toISOString() })
    .eq("sender_id", otherId).eq("recipient_id", me).is("read_at", null).then(() => {});
}

// ---------------------------------------------------------------
//  DARIO'S GLOO WALLS (server decides if a wall may be placed, then tells everyone in that world)
// ---------------------------------------------------------------
const GLOO_LIFE_MS = 30000;        // how long a wall lasts (keep in step with GLOO_WALL_LIFETIME in config.js)
const GLOO_MAX_PER_PLAYER = 4;     // each player can have this many walls at once. Placing one more removes his oldest wall
const GLOO_REACH = 20;              // a wall must be placed this close to its owner (meters)
const glooWalls = new Map();       // id -> { id, world, owner, x, y, z, f, expiresAt }
let glooSeq = 1;

const glooPublic = w => ({ type: "gloo_add", id: w.id, x: w.x, y: w.y, z: w.z, f: w.f, life: Math.max(0, w.expiresAt - Date.now()) });

function removeGloo(id) {
  const w = glooWalls.get(id);
  if (!w) return;
  glooWalls.delete(id);
  broadcast({ type: "gloo_del", id }, null, w.world);
}

function placeGloo(s, msg) {
  if (s.character !== "dario" || !s.skill || s.skill.state !== "active" || s.hp <= 0) return;   // Dario, skill on, alive
  if (![msg.x, msg.y, msg.z, msg.f].every(num)) return;
  const now = Date.now();
  if (s.lastGloo && now - s.lastGloo < 200) return;                                         // no spamming
  if (s.pos && Math.hypot(msg.x - s.pos.x, msg.z - s.pos.z) > GLOO_REACH) return;           // must be near him
  s.lastGloo = now;

  const mine = [...glooWalls.values()].filter(w => w.owner === s.id);
  while (mine.length >= GLOO_MAX_PER_PLAYER) removeGloo(mine.shift().id);   // oldest first, until there is room for the new one

  const w = { id: String(glooSeq++), world: s.world, owner: s.id, x: msg.x, y: msg.y, z: msg.z, f: msg.f, expiresAt: now + GLOO_LIFE_MS };
  glooWalls.set(w.id, w);
  broadcast(glooPublic(w), null, s.world);   // everyone in the world, including Dario
}

// shows the walls that already stand in the world this player is in
function sendGlooTo(s) {
  for (const w of glooWalls.values()) if (w.world === s.world) send(s, glooPublic(w));
}

setInterval(() => {
  const now = Date.now();
  for (const w of [...glooWalls.values()]) if (now >= w.expiresAt) removeGloo(w.id);
}, 1000);

// ---------------------------------------------------------------
//  NETWORK QUALITY: the server pings every player. A player with a bad connection gets a red
//  bar over his head for everyone who can see him (the client draws it when it gets a "net" message).
//  The server measures it (not the player), so a laggy connection can't hide itself.
// ---------------------------------------------------------------
const NET_PING_MS = 2000;     // how often every player is pinged
const NET_BAD_RTT = 300;      // ms. A round trip slower than this counts as a bad reading
const NET_BAD_AFTER = 2;      // this many bad readings in a row turns the bar ON (about 4 s)
const NET_GOOD_AFTER = 3;     // this many good readings in a row turns it OFF (about 6 s), so it doesn't flicker

function netReading(s, rtt) {
  const bad = rtt > NET_BAD_RTT;        // a ping that never came back is Infinity, so it counts as bad
  s.netBadN = bad ? (s.netBadN || 0) + 1 : 0;
  s.netGoodN = bad ? 0 : (s.netGoodN || 0) + 1;
  let next = !!s.netBad;
  if (!next && s.netBadN >= NET_BAD_AFTER) next = true;
  if (next && s.netGoodN >= NET_GOOD_AFTER) next = false;
  if (next === !!s.netBad) return;
  s.netBad = next;
  const out = JSON.stringify({ type: "net", id: s.id, bad: next });
  for (const c of wss.clients) {                    // only players who currently see him need to know
    if (c !== s && c.readyState === 1 && c.seen && c.seen.has(s.id)) c.send(out);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const s of wss.clients) {
    if (s.readyState !== 1) continue;
    if (s.pingAt) netReading(s, Infinity);          // the last ping was never answered
    s.pingAt = now;
    try { s.ping(); } catch (e) {}
  }
}, NET_PING_MS);

wss.on("connection", (socket) => {
  socket.id = nextId++;
  socket.netBad = false;
  socket.pingAt = 0;
  socket.on("pong", () => {
    if (!socket.pingAt) return;
    const rtt = Date.now() - socket.pingAt;
    socket.pingAt = 0;
    netReading(socket, rtt);
  });
  byId.set(socket.id, socket);
  socket.voice = null;     // becomes { peers } when the player joins voice
  socket.world = "city";   // every player starts in the city
  socket.pos = null;
  socket.coins = 0;
  socket.dc = 0;
  socket.pendingDc = 0;
  socket.score = 0;        // Planet Doom score (see LEADERBOARD)
  socket.portal = null;
  socket.uid = null;
  socket.name = "PLAYER";
  socket.character = null;
  socket.level = 1;
  socket.xp = 0;
  socket.skill = null;
  applyStats(socket);      // default stats until hello loads the real character
  socket.hp = socket.maxHp;
  console.log("player connected:", socket.id);
  socket.seen = new Set();
  socket.send(JSON.stringify({ type: "welcome", id: socket.id, version: SERVER_VERSION }));
  socket.send(JSON.stringify({ type: "build_all", pieces: [...builds.values()] }));   // everything built so far
  sendPaintAll(socket);   // and all the grass and mud
  sendGlooTo(socket);
  for (const c of wss.clients) {
    if (c !== socket && c.world === socket.world && c.portal) send(socket, { type: "portal_open", id: c.id, ...c.portal });
  }

  socket.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch (e) { return; }
    if (msg && msg.type === "admin_update") { onAdminUpdate(socket, msg); return; }   // from watcher.js

    if (msg.type === "move") {
      if (socket.corpse) return;                                 // dead body: old moves must not bring it back
      if (!num(msg.x) || !num(msg.y) || !num(msg.z)) return;   // ignore bad positions
      socket.pos = { x: msg.x, y: msg.y, z: msg.z };
      const state = { ...msg, type: "state", id: socket.id, name: socket.name || "" };
      socket.lastState = state;   // remembered, so players arriving later can see him
      sendState(state, socket);
    }

    // the player went through a portal into another world
    if (msg.type === "world" && typeof msg.name === "string") {
      const newWorld = msg.name.slice(0, 40);
      // only through a portal: an open one to that world, or one closed in the last 3 seconds
      const now = Date.now();
      const viaPortal = (socket.portal && socket.portal.dest === newWorld) ||
                        (socket.lastPortal && socket.lastPortal.dest === newWorld && now - socket.lastPortal.at < 3000);
      if (!viaPortal) { console.log("world change refused (no portal):", socket.id, newWorld); return; }
      if (socket.world === DOOM_WORLD && newWorld !== DOOM_WORLD) bankDc(socket);   // left Doom: carried DC is saved
      if (socket.portal) {                                                   // his open portal closes with him
        socket.portal = null;
        broadcast({ type: "portal_close", id: socket.id }, socket, socket.world);
      }
      broadcast({ type: "leave", id: socket.id }, socket, socket.world);   // old world: he disappears
      socket.world = newWorld;
      socket.score = 0;                                  // the score is per visit to Planet Doom
      boardDirty = true;                                 // the board changes for whoever is in Doom
      if (newWorld === DOOM_WORLD) sendBoard(socket);    // he gets the board straight away
      socket.pos = null;
      socket.lastState = null;
      // new world: forget who he could see. The range filter shows him the ones near him on his first move
      socket.seen = new Set();
      for (const c of wss.clients) if (c.seen) c.seen.delete(socket.id);
      for (const c of wss.clients) {
        if (c !== socket && c.world === socket.world && c.portal) send(socket, { type: "portal_open", id: c.id, ...c.portal });
      }
      sendGlooTo(socket);   // walls standing in the new world
    }

    // a player opened / closed his portal: everyone in his world sees it too
    if (msg.type === "portal_open") {
      if (![msg.x, msg.baseY, msg.z, msg.f].every(num) || typeof msg.dest !== "string") return;
      socket.portal = { x: msg.x, baseY: msg.baseY, z: msg.z, f: msg.f, dest: msg.dest.slice(0, 40) };
      broadcast({ type: "portal_open", id: socket.id, ...socket.portal }, socket, socket.world);
    }
    if (msg.type === "emote" && typeof msg.model === "string" &&
        msg.model.startsWith("https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev/")) {
      broadcast({ type: "emote", id: socket.id, model: msg.model.slice(0, 300) }, socket, socket.world);
    }
    if (msg.type === "portal_close" && socket.portal) {
      socket.lastPortal = { dest: socket.portal.dest, at: Date.now() };   // kept briefly: the client sends "world" right after closing
      socket.portal = null;
      broadcast({ type: "portal_close", id: socket.id }, socket, socket.world);
    }

    // building works even when dead, so it sits above the "dead players can't shoot" line
    if (msg.type === "build_set") {
      const p = cleanPiece(msg.piece);
      if (p && (builds.has(p.uid) || builds.size < MAX_PIECES)) {
        builds.set(p.uid, p);
        saveBuilds();
        broadcast({ type: "build_set", piece: p }, socket);
      }
    }
    if (msg.type === "paint") onPaint(socket, msg);   // grass and mud strokes (works when dead, like building)
    if (msg.type === "build_del" && typeof msg.uid === "string") {
      if (builds.delete(msg.uid)) {
        saveBuilds();
        broadcast({ type: "build_del", uid: msg.uid }, socket);
      }
    }

    if (msg.type === "chat") onChat(socket, msg);
    if (msg.type === "chat_history") onChatHistory(socket, msg);
    // the client sends this on login so the server knows which uid this socket belongs to
    if (msg.type === "hello") { onHello(socket, msg); return; }
    if (msg.type === "choose_character") { onChooseCharacter(socket, msg.id); return; }
    if (msg.type === "presence_query") { onPresenceQuery(socket, msg); return; }

    if (msg.type === "call-invite") onCallInvite(socket, msg.to);
    if (msg.type === "call-accept") onCallAccept(socket);
    if (msg.type === "call-decline") onCallDecline(socket);
    if (msg.type === "call-hangup") onCallHangup(socket);
    if (msg.type === "voice_join") onVoiceJoin(socket);       // voice works even when dead, so it sits above the hp check
    if (msg.type === "voice_leave") onVoiceLeave(socket);
    if (msg.type === "voice_signal") onVoiceSignal(socket, msg);
    if (msg.type === "alive") { socket.corpse = false; return; }   // his game has respawned him
    if (socket.hp <= 0) return;   // dead players can't shoot or use skills

    if (msg.type === "skill") { startSkill(socket); return; }
    if (msg.type === "gloo") { placeGloo(socket, msg); return; }
    if (msg.type === "clone_swap") { clones.swap(socket, msg.i); return; }

    if (msg.type === "shoot") {
      if (socket.world !== DOOM_WORLD) return;   // nobody can be hurt anywhere but Planet Doom
      if (![msg.ox, msg.oy, msg.oz, msg.dx, msg.dy, msg.dz, msg.dist].every(num)) return;
      const o = { x: msg.ox, y: msg.oy, z: msg.oz };
      const d = { x: msg.dx, y: msg.dy, z: msg.dz };
      let dist = Math.min(msg.dist, 300);
      dist = Math.min(dist, corridor.blockDistance(socket.world, o, d));   // corridor walls stop shots
      dist = Math.min(dist, clones.blockDistance(socket, o, d, dist));    // clones soak up shots
      bulletContacts(socket, o, d, dist);                                 // anyone it hits or passes close to hears "contact with enemy"

      let best = null, bestT = Infinity, bestZone = "chest";
      for (const c of wss.clients) {
        if (c === socket || c.readyState !== 1 || !c.pos || c.hp <= 0) continue;
        if (c.world !== socket.world) continue;   // can only shoot players in the same world
        const h = bodyHit(c, o, d, dist);
        if (h && h.t < bestT) { best = c; bestT = h.t; bestZone = h.zone; }
      }

      if (best) {
        // zone (head / chest / legs), strength of the shooter and defense of the victim change the damage
        const dmg = Math.max(1, Math.round(DAMAGE * ZONE_MULT[bestZone] * dealtMult(socket) * takenMult(best)));
        damage(best, socket, dmg, "bullet", bestZone);
      }
    }
  });

  socket.on("close", () => {
    console.log("player disconnected:", socket.id);
    endSkill(socket);   // removes anything his skill left in the world
    for (const w of [...glooWalls.values()]) if (w.owner === socket.id) removeGloo(w.id);   // his gloo walls go with him (a page refresh = a new player id, so old walls would never count toward the limit)
    byId.delete(socket.id);
    socket.voice = null;   // his voice peers are told on the next voice tick
    if (socket.uid && online.get(socket.uid) === socket) online.delete(socket.uid);
    boardDirty = true;   // he leaves the board
    const call = calls.get(socket.id);
    if (call) endCall(call, "call-ended");   // the other player is not left stuck on "Ringing"
    broadcast({ type: "leave", id: socket.id }, null, socket.world);
  });
});

console.log("server running on ws://localhost:8080");