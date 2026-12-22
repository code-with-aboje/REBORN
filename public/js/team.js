// js/team.js  TEAM UP (button + dropdown) and MAIL (button + full screen page)
// Talks to the server through the same socket game.js opens (window.gameSocket).
// Markup is in index.html, styles in css/team.css, server side is the TEAM UP block in server.js.
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var teamBtn = $("teamBtn"), drop = $("teamDrop"), badge = $("teamBadge");
  var panel = $("teamPanel");
  var squadBox = $("teamSquad"), memberBox = $("teamMembers"), leaveBtn = $("teamLeave");
  var search = $("teamSearch"), listBox = $("teamList"), countEl = $("teamCount");
  var mailBtn = $("mailBtn"), mailDot = $("mailDot"), mailScreen = $("mailScreen");
  var mailList = $("mailList"), mailClose = $("mailClose"), mailReadAll = $("mailReadAll"), mailClear = $("mailClear");
  if (!teamBtn || !drop || !mailBtn || !mailScreen) return;

  // ---------------------------------------------------------------
  //  small helpers
  // ---------------------------------------------------------------
  function toast(t) { try { if (window.HUD && window.HUD.toast) window.HUD.toast(t); } catch (e) {} }
  function myUid() { return window.player && window.player.uid != null ? String(window.player.uid) : ""; }
  function send(obj) {
    var s = window.gameSocket;
    if (!s || s.readyState !== 1) { toast("NOT CONNECTED"); return false; }
    s.send(JSON.stringify(obj));
    return true;
  }
  // everything that comes from other players is put on the page with textContent (never innerHTML)
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function ago(t) {
    var s = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (s < 45) return "JUST NOW";
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + " MIN AGO";
    if (s < 86400) return Math.round(s / 3600) + " H AGO";
    return Math.round(s / 86400) + " D AGO";
  }

  // ---------------------------------------------------------------
  //  WHO ARE MY FRIENDS
  //  Uses the same rpc as social.html (list_friends). It only needs the friend uids; the server says who is
  //  online. To use something else, set:  TeamUp.friendSource = async () => [...uids]
  // ---------------------------------------------------------------
  var friendUids = null, friendUidsAt = 0;
  function getFriendUids() {
    if (friendUids && Date.now() - friendUidsAt < 30000) return Promise.resolve(friendUids);   // cached 30 s
    var load;
    if (typeof TeamUp.friendSource === "function") {
      load = Promise.resolve(TeamUp.friendSource());
    } else {
      var sb = window.sb, uid = myUid();
      if (!sb || !uid) return Promise.resolve([]);
      // same call social.html uses: list_friends returns [{ uid, username }]
      load = Promise.resolve(sb.rpc("list_friends")).then(function (r) {
        if (r.error) throw r.error;
        return (r.data || []).map(function (x) { return x.uid; });
      });
    }
    return load.then(function (list) {
      friendUids = (list || []).map(String);
      friendUidsAt = Date.now();
      return friendUids;
    });
  }

  // ---------------------------------------------------------------
  //  TEAM UP state + rendering
  // ---------------------------------------------------------------
  var team = null;         // { id, max, members: [{uid, name, leader}] } or null
  var friends = [];        // online friends: [{uid, name, inTeam, invited}]
  var loading = false, listMsg = "";
  var dropOpen = false, refreshTimer = null;

  // ---------------------------------------------------------------
  //  TEAM PANEL: your teammates on the left side, name + health bar (like a match in Free Fire)
  // ---------------------------------------------------------------
  var hpMap = {};          // uid -> health percent (0..100), -1 = offline
  var panelRows = {};      // uid -> { row, fill }

  function paintHp(uid) {
    var r = panelRows[uid];
    if (!r) return;
    var v = hpMap[uid];
    var off = v === -1;
    var pct = off || v == null ? 0 : Math.max(0, Math.min(100, v));
    r.fill.style.width = pct + "%";
    r.row.classList.toggle("low", !off && pct <= 30);
    r.row.classList.toggle("off", off);
    r.row.title = off ? "Offline" : pct + " HP";
  }
  function renderPanel() {
    panel.textContent = "";
    panelRows = {};
    var me = myUid();
    var mates = team ? team.members.filter(function (m) { return m.uid !== me; }) : [];
    panel.hidden = !mates.length;
    mates.forEach(function (m) {
      var row = el("div", "tp-row");
      var top = el("div", "tp-top");
      top.appendChild(el("span", "tp-name", m.name));
      if (m.leader) top.appendChild(el("span", "tp-lead", "\u2605"));
      var bar = el("div", "tp-bar"), fill = el("i", "tp-fill");
      bar.appendChild(fill);
      row.appendChild(top); row.appendChild(bar);
      panel.appendChild(row);
      panelRows[m.uid] = { row: row, fill: fill };
      paintHp(m.uid);
    });
  }

  function teamFull() { return !!team && team.members.length >= team.max; }

  function renderSquad() {
    var n = team ? team.members.length : 0;
    badge.hidden = !n;
    badge.textContent = n ? String(n) : "";
    squadBox.hidden = !n;
    countEl.textContent = n ? "TEAM " + n + "/" + team.max : "";
    memberBox.textContent = "";
    if (!n) return;
    var me = myUid();
    team.members.forEach(function (m) {
      var row = el("div", "td-member");
      row.appendChild(el("span", "td-name", m.name));
      if (m.uid === me) row.appendChild(el("span", "td-tag", "YOU"));
      if (m.leader) row.appendChild(el("span", "td-tag", "\u2605 LEADER"));
      memberBox.appendChild(row);
    });
  }

  function note(text) { listBox.appendChild(el("div", "td-note", text)); }

  function renderList() {
    listBox.textContent = "";
    if (listMsg) return note(listMsg);
    if (loading && !friends.length) return note("LOADING...");
    var q = search.value.trim().toLowerCase();
    var rows = friends.filter(function (f) { return !q || f.name.toLowerCase().indexOf(q) !== -1; });
    if (!rows.length) return note(friends.length ? "NO MATCH" : "NO FRIENDS ONLINE");

    rows.forEach(function (f) {
      var row = el("div", "td-row");
      row.appendChild(el("span", "td-dot"));
      row.appendChild(el("span", "td-name", f.name));
      var b = el("button", "td-plus");
      b.type = "button";
      if (f.inTeam) {
        b.textContent = "IN TEAM"; b.className += " td-txt td-off"; b.disabled = true;
      } else if (f.invited) {
        b.textContent = "\u2713"; b.title = "Invite sent"; b.disabled = true;
      } else if (teamFull()) {
        b.textContent = "FULL"; b.className += " td-txt td-off"; b.disabled = true;
      } else {
        b.textContent = "+"; b.title = "Invite to team";
        b.addEventListener("click", function () {
          if (send({ type: "team_invite", to: f.uid })) { b.disabled = true; b.textContent = "\u2026"; }
        });
      }
      row.appendChild(b);
      listBox.appendChild(row);
    });
  }

  function refresh() {
    if (!dropOpen) return;
    getFriendUids().then(function (uids) {
      listMsg = "";
      if (!uids.length) { loading = false; friends = []; renderList(); return; }
      send({ type: "team_online_query", uids: uids });
    }).catch(function (e) {
      console.warn("team up: could not load the friends list. Check TeamUp.friendSource / the query in js/team.js", e);
      loading = false; listMsg = "COULDN'T LOAD FRIENDS"; renderList();
    });
  }

  // put the dropdown right under the button (works even if the HUD editor moved the button)
  function place() {
    var hud = $("hud") || drop.offsetParent;
    if (!hud) return;
    var h = hud.getBoundingClientRect(), b = teamBtn.getBoundingClientRect();
    var w = drop.offsetWidth, left = b.left - h.left, top = b.bottom - h.top + 6;
    if (left + w > h.width - 8) left = h.width - 8 - w;
    if (left < 8) left = 8;
    drop.style.left = left + "px";
    drop.style.top = top + "px";
    drop.style.maxHeight = Math.max(150, h.height - top - 8) + "px";
  }

  function openDrop() {
    if (document.body.classList.contains("hud-editing")) return;
    closeMail();
    dropOpen = true; loading = true; listMsg = "";
    drop.hidden = false;
    teamBtn.classList.add("open");
    renderSquad(); renderList(); place();
    refresh();
    clearInterval(refreshTimer);
    refreshTimer = setInterval(refresh, 8000);   // keep the online list fresh while it is open
  }
  function closeDrop() {
    if (!dropOpen) return;
    dropOpen = false;
    drop.hidden = true;
    teamBtn.classList.remove("open");
    clearInterval(refreshTimer);
    search.blur();
  }

  teamBtn.addEventListener("click", function () { dropOpen ? closeDrop() : openDrop(); });
  leaveBtn.addEventListener("click", function () { send({ type: "team_leave" }); });
  search.addEventListener("input", renderList);
  // typing in the search bar must not walk the character (WASD etc.)
  ["keydown", "keyup", "keypress"].forEach(function (t) {
    search.addEventListener(t, function (e) { e.stopPropagation(); if (t === "keydown" && e.key === "Escape") closeDrop(); });
  });
  // tap anywhere else closes it
  document.addEventListener("pointerdown", function (e) {
    if (dropOpen && !drop.contains(e.target) && !teamBtn.contains(e.target)) closeDrop();
  }, true);
  window.addEventListener("resize", function () { if (dropOpen) place(); });

  // ---------------------------------------------------------------
  //  MAIL: information + notifications, one full screen page
  //  Other scripts can add to it:  Mail.add({ title: "UPDATE", text: "New map is live!" })
  // ---------------------------------------------------------------
  var MAIL_MAX = 50, MAIL_KEEP = 30;
  var mails = [], mailSeq = 0, mailOpen = false, loadedFor = null;

  function mailKey() { return "reborn_mail_" + myUid(); }
  function saveMail() {
    if (!myUid()) return;
    try {
      var keep = mails.filter(function (m) { return m.kind !== "invite" && m.kind !== "clan"; }).slice(0, MAIL_KEEP)
        .map(function (m) { return { title: m.title, text: m.text, at: m.at, read: m.read }; });
      localStorage.setItem(mailKey(), JSON.stringify(keep));
    } catch (e) {}
  }
  function loadMail() {
    var uid = myUid();
    if (!uid || loadedFor === uid) return;
    loadedFor = uid;
    try {
      var raw = JSON.parse(localStorage.getItem(mailKey()) || "[]");
      if (Array.isArray(raw)) raw.forEach(function (r) {
        if (!r || typeof r !== "object") return;
        mails.push({ id: ++mailSeq, kind: "info", title: String(r.title || "").slice(0, 60), text: String(r.text || "").slice(0, 400),
                     at: Number(r.at) || Date.now(), read: !!r.read });
      });
    } catch (e) {}
    mails.sort(function (a, b) { return b.at - a.at; });
    renderBadge(); if (mailOpen) renderMail();
  }

  function unreadCount() { return mails.filter(function (m) { return !m.read; }).length; }
  function renderBadge() {
    var n = unreadCount();
    mailDot.hidden = !n;
    mailDot.textContent = n > 9 ? "9+" : String(n);
  }

  function addMail(o) {
    var m = { id: ++mailSeq, kind: o.kind || "info", title: String(o.title || "MESSAGE").slice(0, 60), text: String(o.text || "").slice(0, 400),
              at: Date.now(), read: mailOpen, from: o.from, state: o.state, };
    mails.unshift(m);
    if (mails.length > MAIL_MAX) mails.length = MAIL_MAX;
    saveMail(); renderBadge(); if (mailOpen) renderMail();
    return m;
  }

  function renderMail() {
    mailList.textContent = "";
    if (!mails.length) { mailList.appendChild(el("div", "ml-empty", "NO MESSAGES")); return; }
    mails.forEach(function (m) {
      var card = el("div", "ml-card" + (m.read ? "" : " unread") + (m.kind === "invite" || m.kind === "clan" ? " invite" : ""));
      var top = el("div", "ml-top");
      top.appendChild(el("div", "ml-title", m.title));
      top.appendChild(el("div", "ml-time", ago(m.at)));
      card.appendChild(top);
      if (m.text) card.appendChild(el("div", "ml-text", m.text));

      if (m.kind === "invite") {
        var act = el("div", "ml-actions");
        if (m.state === "pending") {
          var yes = el("button", "ml-btn ml-yes", "ACCEPT"), no = el("button", "ml-btn ml-no", "DECLINE");
          yes.type = no.type = "button";
          yes.addEventListener("click", function () { if (send({ type: "team_accept", from: m.from })) { m.state = "joining"; renderMail(); } });
          no.addEventListener("click", function () { send({ type: "team_decline", from: m.from }); m.state = "declined"; renderMail(); });
          act.appendChild(yes); act.appendChild(no);
        } else {
          act.appendChild(el("span", "ml-state", { joining: "JOINING...", accepted: "ACCEPTED", declined: "DECLINED", expired: "EXPIRED" }[m.state] || ""));
        }
        card.appendChild(act);
      }
      if (m.kind === "clan") {
        var cact = el("div", "ml-actions");
        if (m.state === "pending") {
          var ok = el("button", "ml-btn ml-yes", "ACCEPT"), nope = el("button", "ml-btn ml-no", "DECLINE");
          ok.type = nope.type = "button";
          ok.addEventListener("click", function () { answerClan(m, true); });
          nope.addEventListener("click", function () { answerClan(m, false); });
          cact.appendChild(ok); cact.appendChild(nope);
        } else {
          cact.appendChild(el("span", "ml-state", { sending: "PLEASE WAIT...", accepted: "ACCEPTED", declined: "DECLINED" }[m.state] || ""));
        }
        card.appendChild(cact);
      }
      mailList.appendChild(card);
    });
  }

  function openMail() {
    closeDrop();
    loadMail();
    mailOpen = true;
    mailScreen.classList.add("ml-open");
    renderMail();                                           // cards show as unread once...
    mails.forEach(function (m) { m.read = true; });         // ...then everything counts as read
    saveMail(); renderBadge();
    checkGifts(true);
    checkClan(true);
  }
  function closeMail() {
    if (!mailOpen) return;
    mailOpen = false;
    mailScreen.classList.remove("ml-open");
  }

  mailBtn.addEventListener("click", function () { mailOpen ? closeMail() : openMail(); });
  mailClose.addEventListener("click", closeMail);
  mailReadAll.addEventListener("click", function () { mails.forEach(function (m) { m.read = true; }); saveMail(); renderBadge(); renderMail(); });
  mailClear.addEventListener("click", function () {
    mails = mails.filter(function (m) { return (m.kind === "invite" || m.kind === "clan") && m.state === "pending"; });   // keep invites still waiting for an answer
    saveMail(); renderBadge(); renderMail();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (mailOpen) closeMail(); else closeDrop();
  });
  setInterval(function () { if (mailOpen) renderMail(); }, 30000);   // refresh the "5 MIN AGO" labels

  // ---------------------------------------------------------------
  //  messages from the server
  // ---------------------------------------------------------------
  function findInvite(uid) {
    for (var i = 0; i < mails.length; i++) if (mails[i].kind === "invite" && mails[i].from === uid && mails[i].state === "pending") return mails[i];
    return null;
  }
  function setFriend(uid, patch) {
    friends.forEach(function (f) { if (f.uid === uid) for (var k in patch) f[k] = patch[k]; });
    if (dropOpen) renderList();
  }
  var RESULT_TEXT = {
    declined: "DECLINED YOUR TEAM INVITE", expired: "DIDN'T ANSWER YOUR TEAM INVITE",
    busy: "JOINED ANOTHER TEAM", offline: "WENT OFFLINE"
  };

  function onMsg(ev) {
    var d = ev.data;
    if (typeof d !== "string" || d.indexOf('{"type":"team_') !== 0) return;   // cheap check first: movement messages never get parsed here
    var m; try { m = JSON.parse(d); } catch (e) { return; }

    if (m.type === "team_online") {
      loading = false;
      friends = (m.list || []).map(function (f) { return { uid: String(f.uid), name: String(f.name || "?"), inTeam: !!f.inTeam, invited: !!f.invited }; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      if (dropOpen) renderList();

    } else if (m.type === "team_state") {
      team = m.team || null;
      renderPanel();
      if (team) mails.forEach(function (x) { if (x.kind === "invite" && x.state === "joining") x.state = "accepted"; });
      renderSquad();
      if (dropOpen) { renderList(); place(); }
      if (mailOpen) renderMail();

    } else if (m.type === "team_hp") {
      if (m.hp && typeof m.hp === "object") {
        hpMap = m.hp;
        for (var u in panelRows) paintHp(u);
      }

    } else if (m.type === "team_invite_in") {
      var ttl = Number(m.ttl) || 60000, name = String(m.name || "A PLAYER");
      var mail = addMail({ kind: "invite", title: "TEAM INVITE", text: name + " invited you to team up.", from: String(m.from), state: "pending" });
      setTimeout(function () { if (mail.state === "pending") { mail.state = "expired"; if (mailOpen) renderMail(); } }, ttl);
      toast(name.toUpperCase() + " INVITED YOU TO TEAM UP");

    } else if (m.type === "team_invite_gone") {
      var inv = findInvite(String(m.from));
      if (inv) { inv.state = "expired"; if (mailOpen) renderMail(); }

    } else if (m.type === "team_invite_sent") {
      setFriend(String(m.to), { invited: true });
      toast("INVITE SENT TO " + String(m.name || "").toUpperCase());

    } else if (m.type === "team_invite_result") {
      setFriend(String(m.to), { invited: false });
      var who = String(m.name || "A PLAYER"), msg = RESULT_TEXT[m.result] || "ANSWERED YOUR TEAM INVITE";
      addMail({ title: "TEAM INVITE", text: who + " " + msg.toLowerCase() + "." });
      toast(who.toUpperCase() + " " + msg);

    } else if (m.type === "team_event") {
      addMail({ title: "TEAM", text: String(m.text || "") });
      toast(String(m.text || ""));
      if (dropOpen) refresh();

    } else if (m.type === "team_fail") {
      mails.forEach(function (x) { if (x.kind === "invite" && x.state === "joining") x.state = "expired"; });
      if (mailOpen) renderMail();
      toast(String(m.text || "TEAM ERROR"));
      if (dropOpen) refresh();
    }
  }

  // ---------------------------------------------------------------
  //  GIFT MAIL: gifts live in the database (inventory rows with source = 'gift'),
  //  so they arrive even if the player was offline. Each one becomes a mail once.
  // ---------------------------------------------------------------
  var giftBusy = false, giftAt = 0;
  function giftSeenKey() { return "reborn_gifts_seen_" + myUid(); }
  function giftSeenLoad() {
    try { var a = JSON.parse(localStorage.getItem(giftSeenKey()) || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch (e) { return []; }
  }
  function giftSeenSave(list) { try { localStorage.setItem(giftSeenKey(), JSON.stringify(list.slice(-200))); } catch (e) {} }

  // TOKEN MAIL: top ups and bank transfers (see token_mail.sql). Waits in the database while offline.
  var tokenBusy = false;
  function checkTokens() {
    var sb = window.sb;
    if (tokenBusy || !sb || !myUid()) return;
    tokenBusy = true;
    loadMail();
    (async function () {
      try {
        var r = await sb.rpc("take_token_mail");
        if (r.error || !r.data || !r.data.length) return;
        r.data.forEach(function (n) {
          var text = "You received " + Number(n.tokens).toLocaleString() + " tokens from " + n.sender + ".";
          addMail({ title: "TOKENS RECEIVED", text: text });
          toast(text.toUpperCase());
        });
        send({ type: "balance_refresh" });   // updates the token counter right away
      } catch (e) {} finally { tokenBusy = false; }
    })();
  }
  setInterval(checkTokens, 15000);

  function checkGifts(force) {
    var sb = window.sb;
    if (giftBusy || !sb || !myUid()) return;
    if (!force && Date.now() - giftAt < 20000) return;
    giftBusy = true; giftAt = Date.now();
    loadMail();                                   // saved mail must be in memory before we add anything
    (async function () {
      try {
        var ses = await sb.auth.getSession();
        var me = ses && ses.data && ses.data.session && ses.data.session.user.id;
        if (!me) return;
        var inv = await sb.from("inventory").select("item_id, acquired_at, gift_from, gift_msg")
          .eq("user_id", me).eq("source", "gift").order("acquired_at", { ascending: false }).limit(30);
        if (inv.error || !inv.data || !inv.data.length) return;
        var seen = giftSeenLoad();
        var fresh = inv.data.filter(function (g) { return seen.indexOf(String(g.item_id)) === -1; });
        if (!fresh.length) return;

        var names = {}, senders = {};
        var ids = fresh.map(function (g) { return String(g.item_id); });
        var froms = fresh.map(function (g) { return g.gift_from; }).filter(Boolean)
          .filter(function (v, i, a) { return a.indexOf(v) === i; });
        var q1 = await sb.from("shop_items").select("id, name").in("id", ids);
        if (!q1.error && q1.data) q1.data.forEach(function (r) { names[String(r.id)] = r.name; });
        if (froms.length) {
          var q2 = await sb.from("profiles").select("id, username").in("id", froms);
          if (!q2.error && q2.data) q2.data.forEach(function (r) { senders[r.id] = r.username; });
        }

        fresh.slice().reverse().forEach(function (g) {          // oldest first, so the newest ends on top
          var who = String(senders[g.gift_from] || "A FRIEND");
          var what = String(names[String(g.item_id)] || "an item");
          var txt = who + " gifted you " + what + ".";
          if (g.gift_msg) txt += ' "' + String(g.gift_msg).slice(0, 60) + '"';
          var m = addMail({ title: "GIFT RECEIVED", text: txt });
          var t = new Date(g.acquired_at).getTime();
          if (t) m.at = t;
          seen.push(String(g.item_id));
        });
        mails.sort(function (a, b) { return b.at - a.at; });
        giftSeenSave(seen);
        saveMail(); renderBadge(); if (mailOpen) renderMail();
        toast("NEW GIFT IN MAIL");
      } catch (e) {
      } finally { giftBusy = false; }
    })();
  }
  setInterval(function () { if (!document.hidden) checkGifts(false); }, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) checkGifts(false); });

  // ---------------------------------------------------------------
  //  CLAN MAIL: join requests (for the leader) and clan invites. They live in the
  //  database, so they arrive even if the player was offline.
  // ---------------------------------------------------------------
  var clanBusy = false, clanAt = 0;
  function tellPages() {                           // the profile page is in an iframe: make it reload the clan
    Array.prototype.forEach.call(document.querySelectorAll("iframe"), function (f) {
      try { f.contentWindow.postMessage({ type: "clanChanged" }, "*"); } catch (e) {}
    });
  }
  // Waits briefly for the login to be restored (it is restored a moment after the page loads),
  // then calls the database. No manual token refresh: supabase-js refreshes by itself, and
  // refreshing from several places at once can invalidate the login.
  function rpcSafe(fn, args) {
    var sb = window.sb;
    if (!sb) return Promise.resolve({ error: { message: "Not connected.", code: "no_client" } });
    function session() {
      return Promise.resolve(sb.auth.getSession()).then(function (x) {
        return (x && x.data && x.data.session) || null;
      }).catch(function () { return null; });
    }
    function call() { return Promise.resolve(sb.rpc(fn, args || {})); }
    function wait(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
    function waitSession(tries) {
      return session().then(function (s) {
        if (s || tries <= 0) return s;
        return wait(300).then(function () { return waitSession(tries - 1); });
      });
    }
    return waitSession(10).then(function (ses) {
      if (!ses) return { error: { message: "No session yet.", code: "no_session" } };
      return call().then(function (r) {
        if (r && r.error && r.error.code === "42501") {      // went out as anon: try once more
          return wait(1000).then(session).then(function (s2) { return s2 ? call() : r; });
        }
        return r;
      });
    });
  }
  function checkClan(force) {
    var sb = window.sb;
    if (clanBusy || !sb || !myUid()) return;
    if (!force && Date.now() - clanAt < 3000) return;
    clanBusy = true; clanAt = Date.now();
    loadMail();
    rpcSafe("my_clan_inbox").then(function (r) {
      if (r.error) { console.warn("clan mail:", r.error.message); return; }
      var list = (r.data || []).filter(function (x) { return x.dir === "in"; });
      var live = {}, have = {}, fresh = 0;
      list.forEach(function (x) { live[x.id] = true; });
      // drop the ones that were cancelled or answered somewhere else
      mails = mails.filter(function (m) { return !(m.kind === "clan" && m.state === "pending" && !live[m.cid]); });
      mails.forEach(function (m) { if (m.kind === "clan") have[m.cid] = true; });
      list.forEach(function (x) {
        if (have[x.id]) return;
        var invite = x.kind === "invite";
        var m = addMail({ kind: "clan", state: "pending",
          title: invite ? "CLAN INVITE" : "CLAN JOIN REQUEST",
          text: invite ? "You are invited to join " + x.clan_name + " [" + x.clan_tag + "]."
                       : x.username + " (Level " + x.level + ") wants to join " + x.clan_name + "." });
        m.cid = x.id;
        var t = new Date(x.at).getTime(); if (t) m.at = t;
        fresh++;
      });
      mails.sort(function (a, b) { return b.at - a.at; });
      renderBadge(); if (mailOpen) renderMail();
      if (fresh) toast("NEW CLAN MAIL");
    }).catch(function () {}).then(function () { clanBusy = false; });
  }
  function answerClan(m, accept) {
    m.state = "sending"; renderMail();
    rpcSafe("answer_clan_request", { p_id: m.cid, p_accept: accept }).then(function (r) {
      var err = r.error ? (r.error.code === "no_session" ? "Not logged in yet. Try again in a moment." : "Something went wrong. Try again.") : (r.data && r.data.error);
      if (err) { m.state = "pending"; toast(String(err).toUpperCase()); checkClan(true); }
      else { m.state = accept ? "accepted" : "declined"; tellPages(); }
      renderMail();
    }).catch(function () { m.state = "pending"; toast("NOT CONNECTED"); renderMail(); });
  }
  setInterval(function () { if (!document.hidden) checkClan(false); }, 5000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) checkClan(false); });
  setTimeout(function () { checkClan(true); }, 1500);
  window.addEventListener("focus", function () { checkClan(false); });

  // game.js replaces the socket when it reconnects and fires "game-socket": hook each socket once
  var hooked = typeof WeakSet === "function" ? new WeakSet() : null;
  function hook() {
    var s = window.gameSocket;
    if (!s || (hooked && hooked.has(s))) return;
    if (hooked) hooked.add(s);
    s.addEventListener("message", onMsg);
  }
  window.addEventListener("game-socket", hook);
  hook();
  window.addEventListener("profile-ready", function () { loadMail(); checkGifts(true); checkClan(true); });   // the player is known now: load saved mail

  // public hooks
  var TeamUp = window.TeamUp = window.TeamUp || {};
  TeamUp.open = openDrop; TeamUp.close = closeDrop; TeamUp.refresh = refresh;
  window.Mail = { add: addMail, open: openMail, close: closeMail };
  renderBadge();
  renderPanel();
})();