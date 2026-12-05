// =====================================================================
//  updates.js : the notification bell (#notifyBtn)
//
//  The bell turns RED when:
//    1. the server tells us an update is coming   ({type:"update_available"}: sent by watcher.js, or by the
//       server itself right before a redeploy / restart)
//    2. the connection to the server drops         (restart, redeploy, or lost signal: the game has no reconnect)
//    3. the game files on the site changed         (checked every minute with a cheap HEAD request)
//  Tap the bell > dropdown "UPDATE AVAILABLE" > GET > "GETTING UPDATE" bar >
//  when the server answers again with a new version the page refreshes and logs straight back in.
//
//  Needs: window.gameSocket (one line in game.js), SERVER_VERSION in the welcome message (server.js).
//  Console test:  UpdateBell.test()   (turns the bell red without a real update)
// =====================================================================
(function () {
  "use strict";

  // ---- settings you may want to change ----
  var CHECK_FILES_EVERY = 60 * 1000;    // how often to look for new game files
  var PROBE_EVERY       = 2000;         // while GETTING UPDATE: how often to ask "is the server back?"
  var GIVE_UP_AFTER     = 120 * 1000;   // stop waiting after this long, offer GET again
  var EXTRA_FILES = [                    // files to watch besides index.html and everything index.html loads
    // "/src/game.js", "/src/loader.js"
  ];

  var btn = document.getElementById("notifyBtn");
  var dot = document.getElementById("notifyDot");
  var hud = document.getElementById("hud");
  if (!btn || !hud) return;

  // ---------------- auto start after an update refresh ----------------
  try {
    if (sessionStorage.getItem("reborn_autostart")) {
      sessionStorage.removeItem("reborn_autostart");
      window.addEventListener("load", function () {
        setTimeout(function () { if (typeof window.beginStart === "function") window.beginStart(); }, 400);
      });
    }
  } catch (e) {}

  // ---------------- dropdown ----------------
  var panel = document.createElement("div");
  panel.id = "notifyPanel";
  panel.hidden = true;
  panel.innerHTML =
    '<div class="np-in">' +
      '<div class="np-empty" id="npIdle">NO NEW NOTIFICATIONS</div>' +
      '<div class="np-ready" id="npReady" hidden>' +
        '<div class="np-title">Update available</div>' +
        '<div class="np-sub" id="npSub"></div>' +
        '<button id="npGet" type="button">GET</button>' +
      '</div>' +
      '<div class="np-load" id="npLoad" hidden>' +
        '<div class="np-title">Getting update</div>' +
        '<div class="np-bar"><div id="npFill"></div></div>' +
        '<div class="np-pct" id="npPct">0%</div>' +
      '</div>' +
    '</div>';
  hud.appendChild(panel);
  ["touchstart", "pointerdown", "mousedown"].forEach(function (ev) {     // the game's touch controls must not grab these taps
    panel.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
  });

  var elIdle = panel.querySelector("#npIdle"), elReady = panel.querySelector("#npReady"), elLoad = panel.querySelector("#npLoad");
  var elSub = panel.querySelector("#npSub"), elGet = panel.querySelector("#npGet");
  var elFill = panel.querySelector("#npFill"), elPct = panel.querySelector("#npPct");

  // ---------------- state ----------------
  var state = "idle";            // idle | ready | loading
  var note = null;               // why the bell is red: { reason, text }
  var currentVer = null;         // server version we are connected to (from the welcome message)
  var socketClosed = false;
  var startSig = null;           // signature of the game files when we loaded
  var reloading = false;
  var failedOnce = false;

  function render() {
    elIdle.hidden  = state !== "idle";
    elReady.hidden = state !== "ready";
    elLoad.hidden  = state !== "loading";
    panel.classList.toggle("hot", state !== "idle");
    panel.classList.remove("fail");
    var red = state !== "idle";
    dot.hidden = !red;
    btn.classList.toggle("has-update", red);
    if (state === "ready") {
      var t = "A new version is ready.";
      if (failedOnce) t = "The server is taking longer than usual. Try again.";
      else if (note && note.reason === "closed") t = "Connection to the server was lost.";
      else if (note && note.reason === "restart") t = "The server is restarting.";
      else if (note && note.text) t = note.text;
      elSub.textContent = t;
      elGet.textContent = "GET";
    }
  }

  function setNote(reason, text) {
    if (state === "loading") return;            // already getting it
    note = { reason: reason, text: text || "" };
    state = "ready";
    render();
  }

  function openPanel()  { panel.hidden = false; }
  function closePanel() { panel.hidden = true; }

  btn.addEventListener("click", function () {
    if (document.body.classList.contains("hud-editing")) return;   // HUD layout edit: the button is only for dragging
    panel.hidden ? openPanel() : closePanel();
  });
  document.addEventListener("pointerdown", function (e) {          // tap anywhere else closes it
    if (panel.hidden) return;
    if (panel.contains(e.target) || btn.contains(e.target)) return;
    closePanel();
  }, true);

  // ---------------- listening to the game socket ----------------
  function attach(sock) {
    if (!sock || sock.__updBell) return;
    sock.__updBell = true;
    sock.addEventListener("message", function (e) {
      var m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (!m) return;
      if (m.type === "welcome") { if (m.version) currentVer = m.version; checkFilesSoon(); }
      else if (m.type === "update_available") setNote(m.reason || "server", m.text);
    });
    sock.addEventListener("close", function () {
      if (reloading) return;
      socketClosed = true;
      setNote("closed");
    });
  }
  if (window.gameSocket) attach(window.gameSocket);
  window.addEventListener("game-socket", function () { attach(window.gameSocket); });

  // ---------------- "did the game files change?" ----------------
  function hash(str) { var h = 5381; for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return String(h); }

  function filesToWatch() {
    var list = [location.pathname];
    var els = document.querySelectorAll("script[src], link[rel=stylesheet]");
    for (var i = 0; i < els.length; i++) {
      try {
        var u = new URL(els[i].src || els[i].href, location.href);
        if (u.origin === location.origin) list.push(u.pathname + u.search);
      } catch (e) {}
    }
    EXTRA_FILES.forEach(function (f) { list.push(f); });
    return list.filter(function (v, i, a) { return a.indexOf(v) === i; });
  }

  function sigOf(url) {
    return fetch(url, { method: "HEAD", cache: "no-store" }).then(function (r) {
      var tag = r.headers.get("etag") || r.headers.get("last-modified") || r.headers.get("content-length");
      if (tag) return url + "=" + tag;
      return fetch(url, { cache: "no-store" }).then(function (r2) { return r2.text(); }).then(function (t) { return url + "=" + hash(t); });
    }).catch(function () { return url + "=?"; });
  }

  // resolves to a string, or null if any file could not be checked (offline etc.)
  function getSig() {
    return Promise.all(filesToWatch().map(sigOf)).then(function (parts) {
      for (var i = 0; i < parts.length; i++) if (parts[i].slice(-2) === "=?") return null;
      return parts.join("|");
    });
  }

  function checkFilesSoon() { if (startSig === null) getSig().then(function (s) { if (startSig === null) startSig = s; }); }

  setInterval(function () {
    if (document.hidden || state !== "idle" || startSig === null) return;
    getSig().then(function (s) {
      if (s && startSig && s !== startSig) setNote("files");
    });
  }, CHECK_FILES_EVERY);

  // ---------------- GET: wait for the server, then refresh ----------------
  function probe() {                 // opens a throw-away connection; resolves with { up, ver }
    return new Promise(function (resolve) {
      var done = false, ws, timer;
      function fin(r) { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch (e) {} resolve(r); }
      try { ws = new WebSocket(window.gameSocket.url); } catch (e) { return resolve({ up: false }); }
      timer = setTimeout(function () { fin({ up: false }); }, 4000);
      ws.onmessage = function (e) {
        try { var m = JSON.parse(e.data); if (m.type === "welcome") fin({ up: true, ver: m.version || null }); } catch (err) {}
      };
      ws.onerror = function () { fin({ up: false }); };
      ws.onclose = function () { fin({ up: false }); };
    });
  }

  function startUpdate() {
    if (state === "loading") return;
    state = "loading";
    failedOnce = false;
    render();

    var t0 = Date.now(), shown = 0, target = 8, finishing = false, over = false;

    var bar = setInterval(function () {            // the bar eases toward ~90% and jumps to 100% when ready
      var elapsed = Date.now() - t0;
      if (!finishing) target = 8 + 84 * (1 - Math.exp(-elapsed / 20000));
      shown += (target - shown) * (finishing ? 0.35 : 0.08);
      if (finishing && shown > 99.5) shown = 100;
      elFill.style.width = shown.toFixed(1) + "%";
      elPct.textContent = Math.round(shown) + "%";
    }, 100);

    function giveUp() {
      over = true; clearInterval(bar);
      failedOnce = true; state = "ready"; render();
    }

    function loop() {
      if (over) return;
      if (Date.now() - t0 > GIVE_UP_AFTER) return giveUp();
      Promise.all([probe(), getSig()]).then(function (r) {
        if (over) return;
        var p = r[0], sig = r[1];
        var verChanged = !!(currentVer && p.ver && p.ver !== currentVer);       // server restarted with new code
        var filesChanged = !!(sig && startSig && sig !== startSig);             // new game files are live
        if (p.up && (verChanged || socketClosed || filesChanged)) return finish();
        setTimeout(loop, PROBE_EVERY);
      });
    }

    function finish() {
      over = true; finishing = true; target = 100;
      setTimeout(function () {
        clearInterval(bar);
        reloading = true;
        try { sessionStorage.setItem("reborn_autostart", "1"); } catch (e) {}
        location.reload();
      }, 700);
    }

    loop();
  }

  elGet.addEventListener("click", startUpdate);

  // ---------------- for testing from the browser console ----------------
  window.UpdateBell = {
    test: function (text) { setNote("watcher", text || "Test update."); },
    get state() { return state; },
  };

  render();
})();