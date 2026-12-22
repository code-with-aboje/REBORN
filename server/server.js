import { WebSocketServer } from "ws";
import { award } from "./ranks.js";
import http from "http";
import fs from "fs";
import { timingSafeEqual } from "crypto";
import { createClient } from "@supabase/supabase-js";
import { createPaystack } from "./paystack-server.js";
import { createBots } from "./bots.js";                    // Planet Doom bots
import { sample as biomeSample } from "../src/biome.js";   // the SAME ground-height maths the game uses (pure maths, no Babylon)

// the SECRET service_role key lives only here, in .env on your computer. Never put it in public/
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Start with: node --env-file=.env server.js");
  process.exit(1);
}
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } });

// ---------------------------------------------------------------
//  THE CHARACTER: everybody plays "manikinn" (no skills, no choosing)
//  stat 5 = normal (x1.0). Each point moves things by a few percent.
// ---------------------------------------------------------------
const CHARACTER_ID = "manikinn";
const CHARACTERS = {
  manikinn: { strength: 5, speed: 5, defense: 5 },
};
const DEFAULT_STATS = { strength: 5, speed: 5, defense: 5 };

const dealtMult = s => 0.8 + 0.04 * s.stats.strength;   // 0.84 .. 1.20
const takenMult = s => 1.2 - 0.04 * s.stats.defense;    // 1.16 .. 0.80
const speedMult = s => 0.9 + 0.02 * s.stats.speed;      // 0.92 .. 1.10

function applyStats(s) {
  s.stats = CHARACTERS[s.character] || DEFAULT_STATS;
  s.maxHp = 200;
}

function profileMsg(s) {
  return { type: "profile", character: s.character, level: s.level, xp: s.xp,
           kills: s.kills || 0, rp: s.rp || 0,   // progression shown in the CHARACTER tab
           stats: s.stats, speedMult: speedMult(s), maxHp: s.maxHp };
}

// ---------------------------------------------------------------
//  ITEMS (heal + grenade): the server keeps the counts, so they can't be faked.
//  Counts = the packs bought in the shop (inventory.qty, kind from shop_items.kind), loaded at login.
//  Using, throwing, dropping and picking up change inventory.qty too, so nothing is lost on reconnect.
// ---------------------------------------------------------------
const START_ITEMS = { heal: 0, grenade: 0 };   // nothing is free: the counts come from the packs bought in the shop
const HEAL_AMOUNT = 25;   // HP given by one heal

function sendItems(s) {
  send(s, { type: "items", heal: s.items.heal, grenade: s.items.grenade });
}

// ---- PACKS in the database ----
const kindToItem = k => /grenade/i.test(String(k || "")) ? "grenade" : /heal|health/i.test(String(k || "")) ? "heal" : null;

// the player's pack rows: [{ item_id, qty, item: "heal" | "grenade" }]
async function packRows(authId) {
  const inv = await supabase.from("inventory").select("item_id, qty").eq("user_id", authId);
  if (inv.error || !inv.data || !inv.data.length) return [];
  const shop = await supabase.from("shop_items").select("id, kind").eq("category", "packs").in("id", inv.data.map(r => r.item_id));
  if (shop.error || !shop.data) return [];
  const kindOf = new Map(shop.data.map(r => [String(r.id), kindToItem(r.kind)]));
  return inv.data.filter(r => kindOf.get(String(r.item_id)))
                 .map(r => ({ item_id: r.item_id, qty: Number(r.qty) || 0, item: kindOf.get(String(r.item_id)) }));
}

async function loadPacks(s) {
  s.items = { heal: 0, grenade: 0 };
  try {
    for (const r of await packRows(s.authId)) s.items[r.item] += r.qty;
  } catch (e) { console.log("loadPacks failed:", e.message); }
  sendItems(s);
}

async function dbTake(authId, item, n) {
  for (const r of (await packRows(authId)).filter(r => r.item === item && r.qty > 0)) {
    if (n <= 0) break;
    const t = Math.min(r.qty, n);
    await supabase.from("inventory").update({ qty: r.qty - t }).eq("user_id", authId).eq("item_id", r.item_id);
    n -= t;
  }
}
async function dbGive(authId, item, n) {
  const rows = (await packRows(authId)).filter(r => r.item === item);
  if (rows.length) {
    await supabase.from("inventory").update({ qty: rows[0].qty + n }).eq("user_id", authId).eq("item_id", rows[0].item_id);
    return;
  }
  // he has no pack of this kind in his inventory yet: attach it to any active pack of that kind
  const shop = await supabase.from("shop_items").select("id, kind").eq("category", "packs").eq("is_active", true);
  const pack = (shop.data || []).find(r => kindToItem(r.kind) === item);
  if (!pack) return console.log("dbGive: no shop pack of kind", item);
  await supabase.from("inventory").insert({ user_id: authId, item_id: String(pack.id), source: "pickup", acquired_at: new Date().toISOString(), qty: n });
}

// saves go one after the other per player, so two quick changes can't overwrite each other
function queuePack(s, fn) {
  s.packQ = (s.packQ || Promise.resolve()).then(fn).catch(e => console.log("pack save failed:", e.message));
  return s.packQ;
}
function adjustItems(s, item, delta) {
  s.items[item] = Math.max(0, (s.items[item] || 0) + delta);
  if (s.authId) queuePack(s, () => delta < 0 ? dbTake(s.authId, item, -delta) : dbGive(s.authId, item, delta));
  sendItems(s);
}

function useItem(s, id) {
  if (!s.items || s.hp <= 0) return;
  const now = Date.now();
  if (id === "grenade") {                                                  // the client throws it, the server takes it off the count
    if (s.items.grenade <= 0) return send(s, { type: "item_fail", text: "NO GRENADES" });
    return adjustItems(s, "grenade", -1);
  }
  if (id !== "heal") return;
  if (s.lastHeal && now - s.lastHeal < 800) return;                       // no double taps
  if (s.items.heal <= 0) return send(s, { type: "item_fail", text: "NO HEALS LEFT" });
  if (s.hp >= s.maxHp) return send(s, { type: "item_fail", text: "HEALTH IS FULL" });
  s.lastHeal = now;
  s.hp = Math.min(s.maxHp, s.hp + HEAL_AMOUNT);
  send(s, { type: "heal", hp: s.hp, maxHp: s.maxHp });
  adjustItems(s, "heal", -1);
}

// ---- ITEMS ON THE GROUND (dropped from the menu). They live in memory only: a server restart clears them ----
const groundItems = new Map();   // uid -> { uid, id, amount, x, y, z, world }
let groundSeq = 1;
const GROUND_MAX = 300, DROP_REACH = 6, PICK_REACH = 4;
const groundMsg = g => ({ type: "ground_item", uid: g.uid, id: g.id, amount: g.amount, x: g.x, y: g.y, z: g.z });
function sendGround(s) {
  send(s, { type: "ground_items", list: [...groundItems.values()].filter(g => g.world === s.world).map(groundMsg) });
}
const nearPos = (s, x, z, r) => !!s.pos && Math.hypot(s.pos.x - x, s.pos.z - z) <= r;

function dropItem(s, msg) {
  const id = msg.id;
  if ((id !== "heal" && id !== "grenade") || !s.items) return;
  if (!num(msg.x) || !num(msg.y) || !num(msg.z)) return;
  if (!nearPos(s, msg.x, msg.z, DROP_REACH)) return;                      // can only drop next to himself
  const n = Math.floor(Number(msg.amount) || 0);
  if (n < 1) return;
  if (n > s.items[id]) return send(s, { type: "item_fail", text: "NOT ENOUGH TO DROP" });
  if (groundItems.size >= GROUND_MAX) return send(s, { type: "item_fail", text: "TOO MANY ITEMS ON THE GROUND" });
  adjustItems(s, id, -n);
  const g = { uid: "g" + (groundSeq++), id, amount: n, x: msg.x, y: msg.y, z: msg.z, world: s.world };
  groundItems.set(g.uid, g);
  broadcast(groundMsg(g), null, s.world);
}

function pickupItem(s, msg) {
  const g = groundItems.get(String(msg.uid));
  if (!g || g.world !== s.world || !nearPos(s, g.x, g.z, PICK_REACH)) return;
  groundItems.delete(g.uid);                                               // first one to ask gets it
  adjustItems(s, g.id, g.amount);
  broadcast({ type: "ground_item_gone", uid: g.uid }, null, s.world);
}

// the shop changed his balance directly in the database: read it again and tell his game
async function refreshBalance(s) {
  if (!s.authId) return;
  const { data } = await supabase.from("profiles").select(`coins, ${DC_COL}`).eq("id", s.authId).single();
  if (!data) return;
  s.coins = Number(data.coins);
  s.dc = Number(data[DC_COL] || 0);
  send(s, { type: "coins", amount: 0, total: s.coins });
  send(s, { type: "dc", amount: 0, total: s.dc });
}

// checks the player's login token and loads their saved profile
async function onHello(socket, msg) {
  if (typeof msg.token !== "string") return;
  try {
    const { data: { user }, error: authErr } = await supabase.auth.getUser(msg.token);
    if (!user) return console.log("hello rejected: bad/expired token:", authErr && authErr.message);
    const { data: prof, error: profErr } = await supabase.from("profiles")
    .select(`uid, username, coins, character, level, xp, kills, rp, ${DC_COL}`).eq("id", user.id).single();
    if (!prof) return console.log("hello rejected: no profile row:", profErr && profErr.message);
    socket.uid = String(prof.uid);   // always a string, so lookups match what clients send
    socket.authId = user.id;
    socket.name = prof.username;
    socket.coins = Number(prof.coins);
    socket.dc = Number(prof[DC_COL] || 0);
    socket.pendingDc = 0;
    // level and xp. Everybody is manikinn (older accounts that saved another character are switched too)
    socket.character = CHARACTER_ID;
    socket.level = prof.level || 1;
    socket.xp = prof.xp || 0;
    socket.kills = Number(prof.kills) || 0;   // lifetime kills (never resets)
    socket.rp = Number(prof.rp) || 0;         // rank points (soft reset every season)
    socket.aliveSince = Date.now();
    applyStats(socket);
    socket.hp = socket.maxHp;
    // RECONNECT: a player whose connection dropped (minimized tab, locked phone) comes back as a new socket.
    // Put him back in the world he was in. Only a recent drop counts, or a old socket that stopped answering pings.
    let resumeWorld = null;
    const old = online.get(socket.uid);
    if (old && old !== socket && old.pingAt && Date.now() - old.pingAt > 4000) {
      resumeWorld = old.world;                  // dead connection the server has not noticed yet
      try { old.terminate(); } catch (e) {}     // its "close" tells the other players he left
    } else {
      const r = recentWorld.get(socket.uid);
      if (r && Date.now() - r.at < 120000) resumeWorld = r.world;
    }
    // the client says which world its page is really in. A fresh page load (refresh, reopened app, new tab) is in the
    // city, so a stale remembered world (e.g. Doom) must not pull it back: the server would show him in Doom while his
    // own screen shows the city. Older clients that send no world keep the old behaviour.
    if (resumeWorld && typeof msg.world === "string" && msg.world.slice(0, 40) !== resumeWorld) {
      console.log("resume skipped (page is in " + msg.world.slice(0, 40) + ", not " + resumeWorld + "):", socket.uid);
      resumeWorld = null;
    }
    recentWorld.delete(socket.uid);
    online.set(socket.uid, socket);
    if (resumeWorld && resumeWorld !== socket.world) {
      broadcast({ type: "leave", id: socket.id }, socket, socket.world);
      socket.world = resumeWorld;
      socket.score = 0;
      socket.pos = null;
      socket.lastState = null;
      socket.seen = new Set();
      for (const c of wss.clients) if (c.seen) c.seen.delete(socket.id);
      boardDirty = true;
      if (resumeWorld === DOOM_WORLD) sendBoard(socket);
      for (const c of wss.clients) {
        if (c !== socket && c.world === socket.world && c.portal) send(socket, { type: "portal_open", id: c.id, ...c.portal });
      }
    }
    send(socket, { type: "resumed", world: socket.world });   // the client sends its position again
    console.log("hello from", socket.uid, socket.name);
    send(socket, { type: "coins", amount: 0, total: socket.coins });
    send(socket, { type: "dc", amount: 0, total: socket.dc });
    send(socket, profileMsg(socket));
    await loadPacks(socket);   // the packs he bought in the shop
    sendGround(socket);
    sendTeamState(socket);   // a player who reconnects gets his team back
    { const t = teams.get(teamOf.get(socket.uid)); if (t) broadcastTeam(t); }   // his teammates learn his new socket id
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
    for (const s of wss.clients) { if (s.readyState === 1 && !s.isBot) { connected++; if (s.authId) loggedIn++; } }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ connected, loggedIn }));
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ok");
});
const wss = new WebSocketServer({ server: httpServer, maxPayload: 64 * 1024 });   // no single message bigger than 64 KB (a voice handshake is at most 12 KB)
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
const recentWorld = new Map();   // uid -> { world, at }: where a player was when his connection dropped (see RECONNECT in onHello)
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
// ---------------------------------------------------------------
//  TEAM UP: teams of up to TEAM_MAX players. The server owns everything (the client only asks).
//    client -> server: team_online_query {uids}, team_invite {to}, team_accept {from}, team_decline {from}, team_leave
//    server -> client: team_online {list}, team_state {team}, team_hp {hp}, team_invite_in, team_invite_sent,
//                      team_invite_result, team_invite_gone, team_event {text}, team_fail {text}
//  Teams live in memory (like calls). A dropped connection keeps its seat for TEAM_GRACE_MS.
// ---------------------------------------------------------------
const TEAM_MAX = 4;               // players per team
const TEAM_INVITE_MS = 60000;     // an invite dies after this long
const TEAM_GRACE_MS = 30000;      // a player who dropped keeps his seat this long (minimized tab, bad signal)
const TEAM_MAX_PENDING = 8;       // invites one player can have waiting at the same time
const teams = new Map();          // teamId -> { id, leader, members: [uid], names: Map(uid -> name) }
const teamOf = new Map();         // uid -> teamId
const teamInvites = new Map();    // "from>to" -> { from, to, fromName, toName, timer }
let nextTeamId = 1;

const inviteKey = (from, to) => from + ">" + to;

function teamPayload(team) {
  if (!team) return { type: "team_state", team: null };
  return {
    type: "team_state",
    team: {
      id: team.id, max: TEAM_MAX,
      members: team.members.map(u => ({ uid: u, name: team.names.get(u) || "?", leader: u === team.leader, sid: online.get(u) ? online.get(u).id : null }))   // sid = socket id, so the client can tell who is a teammate
    }
  };
}
function sendTeamState(socket) {
  const team = teams.get(teamOf.get(socket.uid));
  if (team) team.hpKey = null;   // the next health tick resends everybody's health
  send(socket, teamPayload(team));
}
function broadcastTeam(team) {
  team.hpKey = null;             // members changed: resend health at the next tick
  for (const u of team.members) send(online.get(u), teamPayload(team));
}
function teamEvent(uid, text) { send(online.get(uid), { type: "team_event", text }); }
function teamFail(socket, text) { send(socket, { type: "team_fail", text }); }

// which of my friends (uids sent by the client) are online right now
function onTeamOnlineQuery(socket, msg) {
  if (!socket.uid || !Array.isArray(msg.uids)) return;
  const list = [];
  for (const u of msg.uids.slice(0, 200)) {
    const uid = String(u);
    const s = online.get(uid);
    if (!s || s === socket || s.readyState !== 1) continue;
    list.push({ uid, name: s.name, inTeam: teamOf.has(uid), invited: teamInvites.has(inviteKey(socket.uid, uid)) });
  }
  send(socket, { type: "team_online", list });
}

function takeInvite(key) {
  const inv = teamInvites.get(key);
  if (!inv) return null;
  clearTimeout(inv.timer);
  teamInvites.delete(key);
  return inv;
}
function expireInvite(key) {
  const inv = takeInvite(key);
  if (!inv) return;
  send(online.get(inv.to), { type: "team_invite_gone", from: inv.from });
  send(online.get(inv.from), { type: "team_invite_result", to: inv.to, name: inv.toName, result: "expired" });
}

function onTeamInvite(socket, msg) {
  if (!socket.uid) return;
  const to = String(msg.to);
  const target = online.get(to);
  if (!target || target === socket || target.readyState !== 1) return teamFail(socket, "PLAYER IS OFFLINE");
  if (teamOf.has(to)) {
    return teamFail(socket, teamOf.get(to) === teamOf.get(socket.uid) ? "ALREADY IN YOUR TEAM" : "PLAYER IS IN ANOTHER TEAM");
  }
  const mine = teams.get(teamOf.get(socket.uid));
  if (mine && mine.members.length >= TEAM_MAX) return teamFail(socket, "TEAM IS FULL");
  const key = inviteKey(socket.uid, to);
  if (teamInvites.has(key)) return teamFail(socket, "ALREADY INVITED");
  let pending = 0;
  for (const i of teamInvites.values()) if (i.from === socket.uid) pending++;
  if (pending >= TEAM_MAX_PENDING) return teamFail(socket, "TOO MANY INVITES");

  teamInvites.set(key, {
    from: socket.uid, to, fromName: socket.name, toName: target.name,
    timer: setTimeout(() => expireInvite(key), TEAM_INVITE_MS)
  });
  send(target, { type: "team_invite_in", from: socket.uid, name: socket.name, ttl: TEAM_INVITE_MS });
  send(socket, { type: "team_invite_sent", to, name: target.name });
}

function onTeamAccept(socket, msg) {
  if (!socket.uid) return;
  const from = String(msg.from);
  const inv = takeInvite(inviteKey(from, socket.uid));
  if (!inv) return teamFail(socket, "INVITE EXPIRED");
  const host = online.get(from);
  if (!host) return teamFail(socket, "PLAYER IS OFFLINE");
  if (teamOf.has(socket.uid)) return teamFail(socket, "YOU ARE ALREADY IN A TEAM");
  let team = teams.get(teamOf.get(from));
  if (team && team.members.length >= TEAM_MAX) return teamFail(socket, "TEAM IS FULL");

  if (!team) {   // the inviter had no team yet: he becomes the leader of a new one
    team = { id: nextTeamId++, leader: from, members: [from], names: new Map([[from, host.name]]) };
    teams.set(team.id, team);
    teamOf.set(from, team.id);
  }
  team.members.push(socket.uid);
  team.names.set(socket.uid, socket.name);
  teamOf.set(socket.uid, team.id);

  // every other invite that was waiting for me is void now
  for (const [k, i] of [...teamInvites]) {
    if (i.to !== socket.uid) continue;
    takeInvite(k);
    send(socket, { type: "team_invite_gone", from: i.from });
    send(online.get(i.from), { type: "team_invite_result", to: i.to, name: i.toName, result: "busy" });
  }

  broadcastTeam(team);
  for (const u of team.members) teamEvent(u, u === socket.uid ? "YOU JOINED " + host.name + "'S TEAM" : socket.name + " JOINED THE TEAM");
}

function onTeamDecline(socket, msg) {
  if (!socket.uid) return;
  const from = String(msg.from);
  const inv = takeInvite(inviteKey(from, socket.uid));
  if (!inv) return;
  send(online.get(from), { type: "team_invite_result", to: socket.uid, name: socket.name, result: "declined" });
}

// removes a player from his team (he left, or he has been offline too long)
function leaveTeam(uid, why) {
  const team = teams.get(teamOf.get(uid));
  if (!team) return;
  const name = team.names.get(uid) || "A PLAYER";
  team.members = team.members.filter(u => u !== uid);
  teamOf.delete(uid);
  const me = online.get(uid);
  send(me, teamPayload(null));
  if (why === "left") teamEvent(uid, "YOU LEFT THE TEAM");

  if (team.members.length < 2) {   // a team of one is not a team
    for (const u of team.members) {
      teamOf.delete(u);
      send(online.get(u), teamPayload(null));
      teamEvent(u, "TEAM DISBANDED");
    }
    teams.delete(team.id);
    return;
  }
  if (team.leader === uid) team.leader = team.members[0];
  broadcastTeam(team);
  for (const u of team.members) teamEvent(u, name + (why === "offline" ? " WENT OFFLINE" : " LEFT THE TEAM"));
}
function onTeamLeave(socket) { if (socket.uid) leaveTeam(socket.uid, "left"); }

// a player has been gone past the grace time: drop his seat and the invites that involve him
function teamPlayerGone(uid) {
  if (online.has(uid)) return;   // he came back
  for (const [k, i] of [...teamInvites]) {
    if (i.from !== uid && i.to !== uid) continue;
    takeInvite(k);
    if (i.to === uid) send(online.get(i.from), { type: "team_invite_result", to: uid, name: i.toName, result: "offline" });
    else send(online.get(i.to), { type: "team_invite_gone", from: uid });
  }
  leaveTeam(uid, "offline");
}

// TEAM HEALTH: a few times a second every team gets { team_hp, hp: { uid: percent } } (-1 = offline).
// It is only sent when something changed, so a calm team costs nothing.
const TEAM_HP_MS = 400;
setInterval(() => {
  for (const team of teams.values()) {
    const hp = {};
    let key = "";
    for (const u of team.members) {
      const s = online.get(u);
      const v = s ? Math.round(Math.max(0, s.hp) / (s.maxHp || 100) * 100) : -1;
      hp[u] = v;
      key += u + ":" + v + ",";
    }
    if (key === team.hpKey) continue;
    team.hpKey = key;
    for (const u of team.members) send(online.get(u), { type: "team_hp", hp });
  }
}, TEAM_HP_MS);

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
  let dropped = 0;
  for (const p of JSON.parse(fs.readFileSync(BUILD_FILE, "utf8"))) {
    // LAB 1.0 keeps only the tree and the shapes. Older assets (lamps, beds, roofs...) are removed from the world for good
    if (p && typeof p.id === "string" && (p.id === "tree_1" || p.id.startsWith("shape_"))) builds.set(p.uid, p);
    else dropped++;
  }
  console.log("loaded", builds.size, "pieces from", BUILD_FILE);
  if (dropped) { console.log("removed", dropped, "pieces of retired assets"); setTimeout(() => saveBuilds(), 1000); }
} catch (e) { /* no save file yet */ }

// the "build_all" message every new player gets, built once and reused until a piece changes (like paintCache)
let buildCache = null;
function buildAllMsg() {
  if (!buildCache) buildCache = JSON.stringify({ type: "build_all", pieces: [...builds.values()] });
  return buildCache;
}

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
  return { uid: p.uid, id: p.id, x: p.x, y: p.y, z: p.z, q: p.q, sx: p.sx, sy: p.sy, sz: p.sz,
           locked: p.locked === true,     // only ever turns a piece on (submit), never off
           mat: typeof p.mat === "string" && p.mat.length <= 300 ? p.mat : null,   // texture + tint + opacity of a shape
           grp: typeof p.grp === "string" && p.grp.length <= 40 ? p.grp : null };   // group id: pieces with the same id move together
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

const DAMAGE = 23;         // damage of one body-shot bullet
const HEAD_DAMAGE = 126;   // damage of one headshot bullet (the head multiplier in ZONE_MULT is worked out from these two)
const ARMOR_PEN = 0.37;    // armor penetration: a bullet ignores this share of the victim's damage reduction (his defense / armor)
const FIRE_INTERVAL_MS = 68;   // 800 shots a minute is one every 75 ms; a little slack so lag never blocks a real player
const FIRE_BURST = 6;          // shots that may arrive together after a lag spike
// a defense above 5 makes a player take less damage (takenMult < 1). Penetration takes 37% of that reduction away.
const armorMult = v => { const t = takenMult(v); return t < 1 ? 1 - (1 - t) * (1 - ARMOR_PEN) : t; };
const HIT_RADIUS = 0.6;   // how fat a player is for hit tests
const HIT_CENTER = 0.9;   // meters above her feet

// re-shows a player's bounty label to someone who just saw him come into range (Doom only)
function bountyTo(viewer, who) {
  if (who.world === DOOM_WORLD && (who.pendingDc || 0) >= DC_SHOW_MIN)
    viewer.send(JSON.stringify({ type: "dc_tag", id: who.id, amount: who.pendingDc }));
  if (who.portal) viewer.send(JSON.stringify({ type: "portal_open", id: who.id, ...who.portal }));   // his open portal too
  if (who.netBad) viewer.send(JSON.stringify({ type: "net", id: who.id, bad: true }));             // his red network bar too
}
// ---------------------------------------------------------------
//  MOVEMENT TICK: moves are NOT passed on one by one any more.
//  Each player's latest move is remembered, and 20 times a second every player gets ONE message
//  ({ type:"states", list:[...] }) with the players near him that moved since the last tick.
//  Each player only gets the MAX_SEEN closest players (a crowd of 300 can't melt anyone's game or the server).
//  The grid means only players in the 9 cells around you are checked, not everybody on the server.
// ---------------------------------------------------------------
const VIEW_RANGE = 120;          // metres. Raise it to see farther, lower it to save bandwidth (also the grid cell size)
const VIEW2 = VIEW_RANGE * VIEW_RANGE;
const STATE_TICK_MS = 50;        // 20 Hz: how often movement goes out
const SEEN_TICK_MS = 250;        // how often "who is closest to whom" is worked out again
const MAX_SEEN = 40;             // each player sees (and gets movement from) at most this many of the closest players
const SEEN_STICKY = 10;          // metres: players you already see count as this much closer, so the edge of the list doesn't flicker
const SLOW_CLIENT = 256 * 1024;  // bytes still waiting to go out: above this a player skips movement ticks until he catches up
const MOVE_MAX_BYTES = 4096;     // a move message bigger than this is ignored
let seenAt = 0;

// works out, for every player with a position, which players he sees. Sends "leave" for the ones he stops seeing
function updateSeen() {
  const grid = new Map();   // world -> Map("cx,cz" -> sockets)
  for (const c of wss.clients) {
    if (c.readyState !== 1 || !c.pos) continue;
    let g = grid.get(c.world);
    if (!g) grid.set(c.world, g = new Map());
    const k = Math.floor(c.pos.x / VIEW_RANGE) + "," + Math.floor(c.pos.z / VIEW_RANGE);
    let arr = g.get(k);
    if (!arr) g.set(k, arr = []);
    arr.push(c);
  }
  for (const v of wss.clients) {
    // a spectator sees what is around the player he watches
    const at = v.pos || (v.spectating && byId.get(v.watching)?.pos);
    if (v.readyState !== 1 || !v.seen || !at) continue;   // no position (dead, changing world): keep what he sees for now
    const g = grid.get(v.world);
    const cx = Math.floor(at.x / VIEW_RANGE), cz = Math.floor(at.z / VIEW_RANGE);
    const cand = [];
    if (g) {
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        for (let iz = cz - 1; iz <= cz + 1; iz++) {
          const arr = g.get(ix + "," + iz);
          if (!arr) continue;
          for (const c of arr) {
            if (c === v) continue;
            const dx = c.pos.x - at.x, dz = c.pos.z - at.z, d2 = dx * dx + dz * dz;
            if (d2 > VIEW2) continue;
            const d = Math.sqrt(d2);
            cand.push({ id: c.id, key: v.seen.has(c.id) ? d - SEEN_STICKY : d });
          }
        }
      }
    }
    if (cand.length > MAX_SEEN) { cand.sort((a, b) => a.key - b.key); cand.length = MAX_SEEN; }
    const next = new Set();
    for (const e of cand) next.add(e.id);
    for (const id of v.seen) {
      if (next.has(id)) continue;
      const t = byId.get(id);
      if (!t) continue;                                                        // disconnected: he already got the "leave"
      if (t.world === v.world && !t.pos && t.corpse) { next.add(id); continue; }   // dead / respawning: keep him, so his body isn't rebuilt
      if (t.world === v.world) send(v, { type: "leave", id });                // out of range, or no longer one of the closest
    }
    for (const id of next) {
      if (v.seen.has(id)) continue;
      const t = byId.get(id);
      if (!t) continue;
      (v.fresh || (v.fresh = new Set())).add(id);   // he just came into view: send his state on this tick even if he stands still
      bountyTo(v, t);
    }
    v.seen = next;
  }
}

function stateTick() {
  const now = Date.now();
  if (now - seenAt >= SEEN_TICK_MS) { seenAt = now; updateSeen(); }
  for (const c of wss.clients) if (c.dirty && c.lastState) c.stateStr = JSON.stringify(c.lastState);   // once per mover, not once per viewer
  for (const v of wss.clients) {
    if (v.readyState !== 1 || !v.seen || !v.seen.size) continue;
    if (v.bufferedAmount > SLOW_CLIENT) continue;   // he can't keep up: skip this tick (the next one has newer positions anyway)
    const parts = [];
    for (const id of v.seen) {
      const t = byId.get(id);
      if (!t || !t.lastState || !t.stateStr) continue;
      if (t.dirty || (v.fresh && v.fresh.has(id))) parts.push(t.stateStr);
    }
    v.fresh = null;
    if (parts.length) v.send('{"type":"states","list":[' + parts.join(",") + "]}");
  }
  for (const c of wss.clients) c.dirty = false;
}
setInterval(stateTick, STATE_TICK_MS);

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
const ZONE_MULT = { head: HEAD_DAMAGE / DAMAGE, chest: 1.0, legs: 0.6 };   // x damage. head = highest, legs = lowest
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
  if (killer === victim) return false;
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
  return quiet;   // true = this was first blood
}

// "contact with enemy": only when somebody SHOOTS AT you (the bullet hits you or passes close)
function contactCall(p) {
  const now = Date.now();
  if (now - (p.lastContact || 0) < CONTACT_COOLDOWN) return;
  p.lastContact = now;
  send(p, { type: "announce", sounds: ["contact"] });
}
// true when both players are in the same team (bullets pass through teammates)
const sameTeam = (a, b) => !!a.uid && !!b.uid && teamOf.has(a.uid) && teamOf.get(a.uid) === teamOf.get(b.uid);

function bulletContacts(shooter, o, d, dist) {
  const len = Math.hypot(d.x, d.y, d.z) || 1;
  const dx = d.x / len, dy = d.y / len, dz = d.z / len;
  for (const c of wss.clients) {
    if (c === shooter || c.readyState !== 1 || !c.pos || c.hp <= 0 || c.world !== shooter.world || sameTeam(c, shooter)) continue;
    const rx = c.pos.x - o.x, ry = c.pos.y + 1 - o.y, rz = c.pos.z - o.z;   // from the muzzle to his chest
    const t = rx * dx + ry * dy + rz * dz;                                   // how far along the bullet's path
    if (t < 0 || t > dist) continue;
    const px = rx - dx * t, py = ry - dy * t, pz = rz - dz * t;              // how far the path passes from him
    if (px * px + py * py + pz * pz < CONTACT_MISS * CONTACT_MISS) contactCall(c);
  }
}

// ---- DOOM RESPAWN: the server picks where a killed player comes back ----
const SPAWN_RADIUS = 200;       // metres from Doom's centre (0, 0)
const SPAWN_MIN_DEATH = 60;    // at least this far from where he died
const SPAWN_TRIES = 200;       // random spots compared each time
const BLINK_MS = 2500;         // how long he blinks after arriving

// returns { x, z } only: the player's game finds the ground height there
function pickDoomSpawn(victim, died) {
  const others = [];
  for (const c of wss.clients) {
    if (c === victim || c.readyState !== 1 || c.world !== DOOM_WORLD) continue;
    const p = c.pos || c.spawnSpot;   // spawnSpot: someone else who is still on his way back
    if (p) others.push(p);
  }
  let best = null, bestD = -1;
  for (let i = 0; i < SPAWN_TRIES; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * SPAWN_RADIUS;   // sqrt: spread evenly over the circle
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.hypot(x - died.x, z - died.z) < SPAWN_MIN_DEATH) continue;
    let nearest = Infinity;
    for (const p of others) nearest = Math.min(nearest, Math.hypot(x - p.x, z - p.z));
    if (nearest > bestD) { best = { x, z }; bestD = nearest; }
  }
  if (best) return best;
  const away = Math.atan2(-died.z, -died.x);   // backup: the edge on the far side from where he died
  return { x: Math.cos(away) * SPAWN_RADIUS, z: Math.sin(away) * SPAWN_RADIUS };
}

// one place for damage
function damage(victim, killer, dmg, kind = "bullet", zone = "chest") {
  if (victim.hp <= 0) return;
  victim.hp = Math.max(0, victim.hp - dmg);
  if (victim.isBot && killer !== victim) victim.lastAttacker = killer.id;   // a bot turns on whoever shot him (player or bot)
  broadcast({ type: "hit", id: victim.id, by: killer.id, hp: victim.hp, maxHp: victim.maxHp, dmg, kind, zone }, null, victim.world);   // dmg + kind let clients show the number and effect
  if (victim.hp > 0) return;

  const counts = !victim.isBot || BOT_KILLS_COUNT;   // killing a bot only gives score / rank / Doom Credits if BOT_KILLS_COUNT is true
  let rpBefore = killer.rp || 0;
  if (killer !== victim && (killer.uid || killer.isBot) && killer.world === DOOM_WORLD && counts) {
    killer.score = (killer.score || 0) + SCORE_PER_KILL;           // players AND bots get board score
    if (killer.uid) {                                              // a bot has no profile, so no saved rank or clan kills
      rpBefore = killer.rp || 0;
      award(killer, { kills: 1 });                                 // +1 lifetime kill, +RP
      killer.clanKills = (killer.clanKills || 0) + 1;              // +1 kill for his clan (saved with the rank, see saveRank)
      send(killer, { type: "rank", kills: killer.kills, rp: killer.rp });
    }
  }
  if (victim.uid && victim.world === DOOM_WORLD) {
    award(victim, { died: true, aliveMs: Date.now() - (victim.aliveSince || Date.now()) });   // time lasted, minus a little RP
    victim.aliveSince = Date.now();
    send(victim, { type: "rank", kills: victim.kills, rp: victim.rp });
  }
  boardDirty = true;
  const firstBlood = announceKill(victim, killer, kind, zone);
  if (killer !== victim) send(killer, { type: "kill_reward", name: victim.name, rp: Math.max(0, (killer.rp || 0) - rpBefore),
                                         firstBlood: !!firstBlood, streak: killer.streak, headshot: kind === "bullet" && zone === "head" });
  if (killer !== victim) for (const c of wss.clients) {   // spectators watching the killer (a bot, say) get the kill banner too
    if (c.spectating && c.watching === killer.id && c.readyState === 1)
      send(c, { type: "kill_reward", name: victim.name, rp: 0, firstBlood: !!firstBlood, streak: killer.streak, headshot: kind === "bullet" && zone === "head" });
  }
  broadcast({ type: "kill", victim: victim.id, killer: killer.id,
              x: victim.pos.x, y: victim.pos.y, z: victim.pos.z }, null, victim.world);
  const carried = victim.pendingDc || 0;     // everything the victim was carrying
  victim.pendingDc = 0;
  announceCarry(victim);                     // his bounty tag disappears
  // the kill reward goes into the pile too: nothing is carried until someone picks the pile up
  const reward = (killer.uid || killer.isBot) && counts ? DC_PER_KILL : 0;
  dropLoot(victim, killer, carried + reward);
  victim.corpse = true;                      // his moves are ignored until his game says it has respawned
  victim.diedAt = victim.pos;
  victim.pos = null;
  victim.lastState = null;
  if (victim.isBot) return;                  // bots.js brings him back after a few seconds (no spectating, no revive)
  // Planet Doom: stay dead and watch the killer until he presses REVIVE. Anywhere else: back at once
  if (victim.world === DOOM_WORLD) startSpectating(victim, killer);
  else revive(victim);
}

function revive(p) {
  p.spectating = false;
  p.watching = null;
  p.hp = p.maxHp;
  p.spawnSpot = p.world === DOOM_WORLD ? pickDoomSpawn(p, p.diedAt || { x: 0, z: 0 }) : null;
  p.lootBlock = Date.now() + 3000;
  p.aliveSince = Date.now();                 // time spent spectating does not count as time alive
  broadcast({ type: "respawn", id: p.id }, p, p.world);   // others: no spot
  send(p, { type: "respawn", id: p.id, spot: p.spawnSpot });   // only he learns where
}

// ---- SPECTATE: a dead player in Doom watches a living one ----
const canWatch = (v, t) => !!t && t !== v && t.readyState === 1 && t.world === DOOM_WORLD && !t.corpse && t.hp > 0 && !!t.pos;
const watchList = v => [...wss.clients].filter(t => canWatch(v, t)).sort((a, b) => a.id - b.id);

function startSpectating(p, killer) {
  p.spectating = true;
  p.hp = 0;                                  // can't shoot, be shot or pick anything up
  const list = watchList(p);
  setWatch(p, canWatch(p, killer) ? killer : list[0], list.length);
}

function setWatch(p, t, count) {
  p.watching = t ? t.id : null;
  p.watchCount = count;
  send(p, { type: "spectate", target: p.watching, name: t ? t.name || "PLAYER" : "", count });
}

// the watched player died or left: move on (to whoever he is watching now, if possible)
setInterval(() => {
  for (const p of wss.clients) {
    if (!p.spectating || p.readyState !== 1) continue;
    const list = watchList(p);
    let t = byId.get(p.watching);
    if (canWatch(p, t)) {
      if (list.length !== p.watchCount) setWatch(p, t, list.length);
      continue;
    }
    const theirs = t && byId.get(t.watching);
    t = canWatch(p, theirs) ? theirs : list[0];
    if ((t ? t.id : null) !== p.watching || list.length !== p.watchCount) setWatch(p, t, list.length);
  }
}, 250);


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
    if (c.readyState !== 1 || c.world !== DOOM_WORLD || (!c.uid && !c.isBot) || c.hidden) continue;   // logged-in players AND bots who are in Doom
    if (c.tunnelUntil && Date.now() < c.tunnelUntil) continue;             // still in the tunnel: not in Doom yet
    list.push({ id: c.id, name: c.name, score: Math.round((c.score || 0) / SCORE_PER_KILL) });   // the board shows KILLS (2 kills = 2), not score points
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

// ---------------------------------------------------------------
//  RANK SAVING: kills + RP go to Supabase every 10 s (only for players that changed)
//  and the season is rolled over when it ends (the database halves everybody's RP).
// ---------------------------------------------------------------
function saveClanKills(c) {
  if (!c.clanKills || !c.authId) return;
  const n = c.clanKills;
  c.clanKills = 0;
  supabase.rpc("add_clan_kills", { p_user: c.authId, p_n: n })   // does nothing when he is not in a clan
    .then(({ error }) => { if (error) { c.clanKills = (c.clanKills || 0) + n; console.log("clan kills save failed:", error.message); } });
}
function saveRank(c) {
  saveClanKills(c);
  if (!c.rankDirty || !c.authId) return;
  c.rankDirty = false;
  supabase.from("profiles").update({ kills: c.kills, rp: c.rp }).eq("id", c.authId)
    .then(({ error }) => { if (error) { c.rankDirty = true; console.log("rank save failed:", error.message); } });
}
setInterval(() => { for (const c of wss.clients) saveRank(c); }, 10000);
setInterval(async () => {
  const { data, error } = await supabase.rpc("rollover_season");
  if (error) return console.log("season check failed:", error.message);
  if (data === true) for (const c of wss.clients) if (c.rp) c.rp = Math.floor(c.rp * 0.5);   // same as the database
}, 60000);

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
      if (!p.uid && !p.isBot) continue;                                    // only logged-in players can collect saved coins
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
    if (s.pingAt) {
      netReading(s, Infinity);                      // the last ping was never answered
      s.missedPings = (s.missedPings || 0) + 1;
      if (s.missedPings >= 15) { try { s.terminate(); } catch (e) {} continue; }   // dead for 30 s: clean him up
    } else s.missedPings = 0;
    s.pingAt = now;
    try { s.ping(); } catch (e) {}
  }
}, NET_PING_MS);

// ---------------------------------------------------------------
//  RATE LIMITS: one player cannot flood the server
//  Extra moves are simply dropped (the next move replaces them anyway).
// ---------------------------------------------------------------
const MOVE_MAX_PER_SEC = 30;    // most "move" messages accepted per player per second
const MSG_MAX_PER_SEC = 150;    // most messages of any kind accepted per player per second
function overLimit(socket, key, max) {
  const now = Date.now();
  const w = socket[key];
  if (!w || now - w.t >= 1000) { socket[key] = { t: now, n: 1 }; return false; }
  w.n++;
  return w.n > max;
}

// ---------------------------------------------------------------
//  BOTS (Planet Doom): see bots.js. Each bot is a fake socket inside wss.clients, so every loop above treats him as a player.
// ---------------------------------------------------------------
const BOT_COUNT = 10;
const BOT_DAMAGE_SCALE = 0.4;      // bot bullets do this much of a player bullet (bots hit often, so keep it below 1)
const BOT_KILLS_COUNT = true;      // true = bots are treated like players: killing one gives score, rank points, kills and Doom Credits. false = no rewards (stops farming)
const botGround = { w: 0, h: 0 };

// one bullet from `shooter` along ray (o, d): finds who it hits and calls damage(). Players and bots both use this.
function shootFrom(shooter, o, d, dist) {
  bulletContacts(shooter, o, d, dist);                                 // anyone it hits or passes close to hears "contact with enemy"
  let best = null, bestT = Infinity, bestZone = "chest";
  for (const c of wss.clients) {
    if (c === shooter || c.readyState !== 1 || !c.pos || c.hp <= 0) continue;
    if (c.world !== shooter.world) continue;   // can only shoot players in the same world
    if (sameTeam(c, shooter)) continue;        // no friendly fire: the bullet passes through teammates
    const h = bodyHit(c, o, d, dist);
    if (h && h.t < bestT) { best = c; bestT = h.t; bestZone = h.zone; }
  }
  if (best) {
    // zone (head / chest / legs), strength of the shooter and defense of the victim change the damage
    let dmg = Math.max(1, Math.round(DAMAGE * ZONE_MULT[bestZone] * dealtMult(shooter) * armorMult(best)));
    if (shooter.isBot) dmg = Math.max(1, Math.round(dmg * BOT_DAMAGE_SCALE));
    damage(best, shooter, dmg, "bullet", bestZone);
  }
}

const bots = createBots({
  count: BOT_COUNT,
  weapon: () => {   // the gun every bot carries: the one a real player in Doom has equipped, or BOT_WEAPON from .env / Railway
    for (const c of wss.clients) {
      if (c.isBot || c.world !== DOOM_WORLD || !c.lastState) continue;
      const w = c.lastState.weapon;
      if (typeof w === "string" && w) return w;
    }
    return process.env.BOT_WEAPON || "models/weapons/gun_optimized.glb";   // backup gun (same file as GUN_URL in config.js). BOT_WEAPON in Railway can override it
  },
  groundY: (x, z) => biomeSample(x, z, botGround).h,
  players: () => {   // the living real players in Planet Doom
    const list = [];
    for (const c of wss.clients) {
      if (c.isBot || c.readyState !== 1 || c.world !== DOOM_WORLD || !c.pos || c.hp <= 0 || c.corpse) continue;
      if (c.tunnelUntil && Date.now() < c.tunnelUntil) continue;   // still in the wormhole
      const ls = c.lastState || {};   // his body shape, so bots aim at his chest even when he slides or crouches
      list.push({ id: c.id, x: c.pos.x, y: c.pos.y, z: c.pos.z,
                  st: ls.sliding || ls.stance === "crouch" ? "crouch" : ls.stance === "lay" ? "lay" : "stand" });
    }
    return list;
  },
  spectators: () => {   // dead players watching in Doom: the bots keep fighting around where they died
    const list = [];
    for (const c of wss.clients) {
      if (c.isBot || c.readyState !== 1 || c.world !== DOOM_WORLD || !(c.spectating || c.corpse)) continue;   // watching, or just revived and waiting for his game to say "alive"
      const at = c.diedAt || (byId.get(c.watching) || {}).pos;
      if (at) list.push({ id: c.id, x: at.x, y: at.y, z: at.z });
    }
    return list;
  },
  register: bot => {   // a bot gets an id and joins the player list, like a socket that just connected
    bot.id = nextId++;
    applyStats(bot);
    bot.hp = bot.maxHp;
    byId.set(bot.id, bot);
    wss.clients.add(bot);
  },
  shoot: (bot, o, d, dist) => shootFrom(bot, o, d, dist),
  piles: () => {   // piles with Doom Credits in them: bots walk to them and pick them up like players do
    const list = [];
    for (const p of piles.values()) if (p.world === DOOM_WORLD && p.dc > 0) list.push({ x: p.x, z: p.z, victim: p.victim });
    return list;
  },
  onRespawn: bot => {
    bot.lootBlock = Date.now() + 3000;   // like a player who just respawned: can't loot for 3 s
    broadcast({ type: "respawn", id: bot.id }, null, DOOM_WORLD);
    broadcast({ type: "blink", id: bot.id, ms: BLINK_MS }, null, DOOM_WORLD);
  }
});
let botsAt = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - botsAt) / 1000);   // real time since the last tick (a lag spike never makes them teleport)
  botsAt = now;
  try { bots.tick(dt); } catch (e) { console.log("bots tick failed:", e); }
  const here = bots.list().filter(b => b.pos).length;
  if (here !== botsShown) { botsShown = here; boardDirty = true; console.log("bots in Planet Doom:", here); }   // tells you when they appear / vanish
}, 50);
let botsShown = 0;
console.log("bots ready: up to " + BOT_COUNT + " bots will appear when a player is in Planet Doom");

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
  socket.character = CHARACTER_ID;
  socket.items = { ...START_ITEMS };
  socket.level = 1;
  socket.xp = 0;
  applyStats(socket);
  socket.hp = socket.maxHp;
  console.log("player connected:", socket.id);
  socket.seen = new Set();
  socket.send(JSON.stringify({ type: "welcome", id: socket.id, version: SERVER_VERSION }));
  socket.send(buildAllMsg());   // everything built so far (cached, not rebuilt for every player)
  sendPaintAll(socket);   // and all the grass and mud
  for (const c of wss.clients) {
    if (c !== socket && c.world === socket.world && c.portal) send(socket, { type: "portal_open", id: c.id, ...c.portal });
  }

  socket.on("message", (data) => {
    if (overLimit(socket, "msgWin", MSG_MAX_PER_SEC)) return;   // flood: ignore the extra messages
    let msg;
    try { msg = JSON.parse(data.toString()); } catch (e) { return; }
    if (msg && msg.type === "admin_update") { onAdminUpdate(socket, msg); return; }   // from watcher.js
    if (msg && msg.type === "hb") { send(socket, { type: "hb" }); return; }            // the client checks that the connection is alive

    if (msg.type === "move") {
      if (overLimit(socket, "moveWin", MOVE_MAX_PER_SEC)) return;   // too many moves this second: drop it
      if (socket.corpse) return;                                 // dead body: old moves must not bring it back
      if (socket.tunnelUntil && Date.now() < socket.tunnelUntil) {   // still in the tunnel: nobody may see him
        if (socket.tunnelLogged !== socket.tunnelUntil) console.log("move ignored, still in tunnel:", socket.id, socket.name);
        socket.tunnelLogged = socket.tunnelUntil;
        return;
      }
      if (data.length > MOVE_MAX_BYTES) return;                  // a normal move is a few hundred bytes
      if (!num(msg.x) || !num(msg.y) || !num(msg.z)) return;   // ignore bad positions
      socket.pos = { x: msg.x, y: msg.y, z: msg.z };
      socket.lastState = { ...msg, type: "state", id: socket.id, name: socket.name || "" };   // remembered, so players arriving later can see him
      socket.dirty = true;                                       // goes out on the next movement tick (see MOVEMENT TICK)
      return;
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
      if (socket.spectating) { socket.spectating = false; socket.corpse = false; socket.hp = socket.maxHp; }
      socket.world = newWorld;
      socket.tunnelUntil = Date.now() + 20000;           // in the wormhole until his game sends "arrived" (20 s failsafe)
      socket.score = 0;                                  // the score is per visit to Planet Doom
      boardDirty = true;                                 // the board changes for whoever is in Doom
      if (newWorld === DOOM_WORLD) sendBoard(socket);    // he gets the board straight away
      sendGround(socket);                                // and the items lying in this world
      socket.pos = null;
      socket.lastState = null;
      // new world: forget who he could see. The range filter shows him the ones near him on his first move
      socket.seen = new Set();
      for (const c of wss.clients) if (c.seen) c.seen.delete(socket.id);
      for (const c of wss.clients) {
        if (c !== socket && c.world === socket.world && c.portal) send(socket, { type: "portal_open", id: c.id, ...c.portal });
      }
    }

    // his game finished the tunnel ride: he is really in the new world now
    if (msg.type === "arrived") { socket.tunnelUntil = 0; boardDirty = true; return; }

    // his arrival ring (opens 2 s before he comes out of the tunnel): shown to everyone in the world he is arriving in.
    // It is only a picture, so it does NOT become socket.portal (that one is what allows a world change)
    if (msg.type === "arrival_ring") {
      if (![msg.x, msg.baseY, msg.z, msg.f].every(num) || typeof msg.dest !== "string") return;
      const now = Date.now();
      if (now - (socket.lastRing || 0) < 3000) return;               // not more than one every 3 s
      socket.lastRing = now;
      broadcast({ type: "portal_open", id: socket.id, x: msg.x, baseY: msg.baseY, z: msg.z, f: msg.f, dest: msg.dest.slice(0, 40) }, socket, socket.world);
      return;
    }
    if (msg.type === "arrival_ring_close") {
      broadcast({ type: "portal_close", id: socket.id }, socket, socket.world);
      return;
    }

    // a player opened / closed his portal: everyone in his world sees it too
    if (msg.type === "portal_open") {
      if (![msg.x, msg.baseY, msg.z, msg.f].every(num) || typeof msg.dest !== "string") return;
      socket.portal = { x: msg.x, baseY: msg.baseY, z: msg.z, f: msg.f, dest: msg.dest.slice(0, 40) };
      broadcast({ type: "portal_open", id: socket.id, ...socket.portal }, socket, socket.world);
    }
    if (msg.type === "emote" && typeof msg.model === "string" &&
        (msg.model.startsWith("https://assets.reborn.name.ng/") || msg.model.startsWith("https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev/"))) {   // new address, and the old one (links saved in the database)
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
      const cur = p && builds.get(p.uid);
      if (cur && cur.locked) { send(socket, { type: "build_set", piece: cur }); return; }   // submitted: can't change, send the real one back
      if (p && (builds.has(p.uid) || builds.size < MAX_PIECES)) {
        builds.set(p.uid, p);
        buildCache = null;
        saveBuilds();
        broadcast({ type: "build_set", piece: p }, socket);
      }
    }
    if (msg.type === "paint") onPaint(socket, msg);   // grass and mud strokes (works when dead, like building)
    if (msg.type === "build_del" && typeof msg.uid === "string") {
      const cur = builds.get(msg.uid);
      if (cur && cur.locked) send(socket, { type: "build_set", piece: cur });   // submitted: can't be deleted
      else if (builds.delete(msg.uid)) {
        buildCache = null;
        saveBuilds();
        broadcast({ type: "build_del", uid: msg.uid }, socket);
      }
    }

    if (msg.type === "chat") onChat(socket, msg);
    if (msg.type === "chat_history") onChatHistory(socket, msg);
    // the client sends this on login so the server knows which uid this socket belongs to
    if (msg.type === "hello") { onHello(socket, msg); return; }
    if (msg.type === "balance_refresh") { refreshBalance(socket).catch(e => console.log("balance refresh failed:", e.message)); return; }
    if (msg.type === "items_refresh") {   // he came back from the shop: count his packs again
      if (socket.authId) queuePack(socket, () => loadPacks(socket));
      return;
    }
    if (msg.type === "presence_query") { onPresenceQuery(socket, msg); return; }
    if (msg.type === "team_online_query") { onTeamOnlineQuery(socket, msg); return; }
    if (msg.type === "team_invite") { onTeamInvite(socket, msg); return; }
    if (msg.type === "team_accept") { onTeamAccept(socket, msg); return; }
    if (msg.type === "team_decline") { onTeamDecline(socket, msg); return; }
    if (msg.type === "team_leave") { onTeamLeave(socket); return; }

    if (msg.type === "call-invite") onCallInvite(socket, msg.to);
    if (msg.type === "call-accept") onCallAccept(socket);
    if (msg.type === "call-decline") onCallDecline(socket);
    if (msg.type === "call-hangup") onCallHangup(socket);
    if (msg.type === "voice_join") onVoiceJoin(socket);       // voice works even when dead, so it sits above the hp check
    if (msg.type === "voice_leave") onVoiceLeave(socket);
    if (msg.type === "voice_signal") onVoiceSignal(socket, msg);
    if (msg.type === "revive") { if (socket.spectating) revive(socket); return; }
    if (msg.type === "spectate_next") {
      if (!socket.spectating) return;
      const list = watchList(socket);
      if (!list.length) return;
      const dir = msg.dir === -1 ? -1 : 1;
      const i = list.findIndex(t => t.id === socket.watching);
      setWatch(socket, list[(i + dir + list.length) % list.length], list.length);
      return;
    }
    if (msg.type === "spectate_resume") {   // he reconnected while spectating
      if (socket.world !== DOOM_WORLD) return;
      socket.corpse = true;
      socket.pos = null;
      socket.lastState = null;
      startSpectating(socket, null);
      return;
    }
    if (msg.type === "alive") {   // his game has respawned him
      if (socket.spectating) return;
      if (socket.corpse && socket.world === DOOM_WORLD) broadcast({ type: "blink", id: socket.id, ms: BLINK_MS }, null, DOOM_WORLD);
      socket.corpse = false;
      socket.spawnSpot = null;
      return;
    }
    if (socket.hp <= 0) return;   // dead players can't shoot

    if (msg.type === "use_item") { useItem(socket, msg.id); return; }
    if (msg.type === "drop_item") { dropItem(socket, msg); return; }
    if (msg.type === "pickup_item") { pickupItem(socket, msg); return; }

    if (msg.type === "shoot") {
      if (socket.world !== DOOM_WORLD) return;   // nobody can be hurt anywhere but Planet Doom
      if (![msg.ox, msg.oy, msg.oz, msg.dx, msg.dy, msg.dz, msg.dist].every(num)) return;
      const now = Date.now();   // fire-rate limit: the gun fires every 75 ms, so a client sending faster than FIRE_INTERVAL_MS is cheating
      socket.shotTokens = Math.min(FIRE_BURST, (socket.shotTokens ?? FIRE_BURST) + (now - (socket.shotAt || now)) / FIRE_INTERVAL_MS);
      socket.shotAt = now;
      if (socket.shotTokens < 1) return;
      socket.shotTokens -= 1;
      const o = { x: msg.ox, y: msg.oy, z: msg.oz };
      const d = { x: msg.dx, y: msg.dy, z: msg.dz };
      let dist = Math.min(msg.dist, 300);
      shootFrom(socket, o, d, dist);
    }
  });

  socket.on("close", () => {
    console.log("player disconnected:", socket.id);
    saveRank(socket);   // his last kills are not lost
    if (socket.world === DOOM_WORLD) bankDc(socket);   // closed the game or lost connection in Doom: carried DC is saved, not lost
    byId.delete(socket.id);
    socket.voice = null;   // his voice peers are told on the next voice tick
    if (socket.uid && online.get(socket.uid) === socket) {
      online.delete(socket.uid);
      recentWorld.set(socket.uid, { world: socket.world, at: Date.now() });   // so he can come back to this world
    }
    boardDirty = true;   // he leaves the board
    if (socket.uid) { const gone = socket.uid; setTimeout(() => teamPlayerGone(gone), TEAM_GRACE_MS); }   // team seat is kept for a while
    const call = calls.get(socket.id);
    if (call) endCall(call, "call-ended");   // the other player is not left stuck on "Ringing"
    broadcast({ type: "leave", id: socket.id }, null, socket.world);
  });
});

console.log("server running on ws://localhost:8080");