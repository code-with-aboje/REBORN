// =====================================================================
//  updates.js : the notification bell (#notifyBtn)
//
//  The bell turns RED only when the server has been redeployed / restarted AND is back up and ready.
//  Early warnings (the server's "I'm shutting down" notice, a dropped connection, the watcher) do not show
//  anything by themselves: they just make this page start asking the server "are you ready yet?".
//  Tap the bell > dropdown "UPDATE AVAILABLE" > GET > "GETTING UPDATE" bar >
//  the page refreshes and logs straight back in.
//
//  Needs: window.gameSocket (one line in game.js), SERVER_VERSION in the welcome message (server.js).
//  Console test:  UpdateBell.test()   (turns the bell red without a real update)
// =====================================================================
(function () {
  "use strict";

  // ---- settings you may want to change ----
  var WAIT_FOR_SERVER   = 5 * 60 * 1000;  // after a restart notice, keep asking for this long
  var PROBE_EVERY       = 2000;         // while GETTING UPDATE: how often to ask "is the server back?"
  var GIVE_UP_AFTER     = 120 * 1000;   // stop waiting after this long, offer GET again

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
  var waiting = false;           // asking the server if it is back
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
      var t = "The server was updated and is ready.";
      if (failedOnce) t = "The server is taking longer than usual. Try again.";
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
    if (state === "loading") { openPanel(); return; }               // getting the update: the panel stays open
    panel.hidden ? openPanel() : closePanel();
  });
  document.addEventListener("pointerdown", function (e) {          // tap anywhere else closes it
    if (panel.hidden || state === "loading") return;                // no closing while "GETTING UPDATE"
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
      if (m.type === "welcome") {
        if (m.version) {
          if (!currentVer) currentVer = m.version;                   // the version this page loaded with stays the reference
          else if (m.version !== currentVer) { if (state === "idle") setNote("ready"); }   // reconnected to a NEWER server: update available
          else socketClosed = false;                                 // reconnected to the same server: nothing happened
        }
      }
      else if (m.type === "update_available") waitForServer(true, m.text);   // a redeploy is coming: wait until it is ready
    });
    sock.addEventListener("close", function () {
      if (reloading) return;
      socketClosed = true;
      waitForServer(false);                                              // maybe a redeploy, check
    });
  }
  if (window.gameSocket) attach(window.gameSocket);
  window.addEventListener("game-socket", function () { attach(window.gameSocket); });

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

  // Asks the server every few seconds whether it is back with a NEW version. Only then does the bell turn red.
  // expectRestart = true when the server itself told us it is shutting down: then even an answer from the
  // old version (still alive for a moment) is ignored. If the connection simply dropped and the SAME server
  // answers, it was not a redeploy, so we stay quiet.
  function waitForServer(expectRestart, text) {
    if (waiting || state !== "idle") return;
    waiting = true;
    var t0 = Date.now();
    (function loop() {
      if (state !== "idle" || reloading) { waiting = false; return; }
      if (Date.now() - t0 > WAIT_FOR_SERVER) { waiting = false; return; }
      probe().then(function (p) {
        if (p.up) {
          if (currentVer && p.ver && p.ver !== currentVer) { waiting = false; setNote("ready", text); return; }   // new version is up
          if (!expectRestart) { waiting = false; return; }                                                         // same server: not a redeploy
        }
        setTimeout(loop, 3000);
      });
    })();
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
      probe().then(function (p) {
        if (over) return;
        var verChanged = !!(currentVer && p.ver && p.ver !== currentVer);       // server restarted with new code
        if (p.up && (verChanged || socketClosed)) return finish();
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