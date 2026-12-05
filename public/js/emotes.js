// =====================================================================
//  emotes.js : the emote button (#emoteBtn) and its 4-slot wheel
//
//  Tap the face button > a circle split into 4 sections appears with the emotes you own.
//  Tap an emote to use it, or tap anywhere else to close.
//
//  The 4 sections are the 4 slots the player equipped in the PROFILE > Emotes tab:
//    - profile.html saves them in localStorage "reborn_emotes" and posts {type:"emoteLoadout", slots:[...]} to the game
//    - this file reads that on load and again whenever the message arrives
//    - a slot is { id, n:"name", img:"optional picture url" } or null (empty sections are shown dimmed)
//  When an emote is tapped the game gets an event, so the animation can be played:
//      window.addEventListener("emote-select", e => playEmote(e.detail.id));   // { id, n, emoji, img, slot }
//  (you can also set slots by hand:  Emotes.set([ {id:"wave", n:"Wave"}, null, null, null ]) )
// =====================================================================
(function () {
  "use strict";

  var btn = document.getElementById("emoteBtn");
  var hud = document.getElementById("hud");
  if (!btn || !hud) return;

  var STORE_KEY = "reborn_emotes";
  var owned = [null, null, null, null];          // the 4 equipped slots, in wheel order (top, right, bottom, left)
  function clean(list) {
    var out = [null, null, null, null];
    if (Array.isArray(list)) for (var i = 0; i < 4; i++) out[i] = (list[i] && list[i].id) ? list[i] : null;
    return out;
  }
  try { owned = clean(JSON.parse(localStorage.getItem(STORE_KEY) || "null")); } catch (e) {}

  var NS = "http://www.w3.org/2000/svg";
  var wheel = document.createElement("div");
  wheel.id = "emoteWheel";
  wheel.hidden = true;
  hud.appendChild(wheel);

  // slot centres: top, right, bottom, left (like a gamepad wheel); each is a 90 degree sector
  var CENTRES = [-90, 0, 90, 180];
  var GAP = 2, R_OUT = 96, R_IN = 30, R_TXT = 63;

  function pt(r, deg) { var a = deg * Math.PI / 180; return [100 + r * Math.cos(a), 100 + r * Math.sin(a)]; }
  function sector(c) {
    var a0 = c - 45 + GAP, a1 = c + 45 - GAP;
    var p1 = pt(R_OUT, a0), p2 = pt(R_OUT, a1), p3 = pt(R_IN, a1), p4 = pt(R_IN, a0);
    return "M" + p1 + " A" + R_OUT + " " + R_OUT + " 0 0 1 " + p2 + " L" + p3 + " A" + R_IN + " " + R_IN + " 0 0 0 " + p4 + " Z";
  }
  function el(name, attrs) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  function build() {
    wheel.textContent = "";
    var svg = el("svg", { viewBox: "0 0 200 200" });
    CENTRES.forEach(function (c, i) {
      var em = owned[i];
      var g = el("g", { "class": "ew-slot" + (em ? "" : " empty"), "data-i": i });
      g.appendChild(el("path", { d: sector(c) }));
      var p = pt(R_TXT, c);
      if (em && em.img) {
        g.appendChild(el("image", { href: em.img, x: p[0] - 16, y: p[1] - 16, width: 32, height: 32, "pointer-events": "none" }));
      } else {
        var t = el("text", { x: p[0], y: p[1] });
        if (em && !em.emoji) { t.setAttribute("class", "ew-name"); t.textContent = String(em.n || em.id).toUpperCase().slice(0, 9); }   // animation-only emote: show its name
        else t.textContent = em ? em.emoji : "+";
        g.appendChild(t);
      }
      svg.appendChild(g);
    });
    svg.appendChild(el("circle", { "class": "ew-hub", cx: 100, cy: 100, r: R_IN - 4 }));
    var hub = el("text", { "class": "ew-hubtxt", x: 100, y: 100 });
    hub.textContent = "EMOTE";
    svg.appendChild(hub);
    wheel.appendChild(svg);
  }

  var openedAt = 0, closedAt = 0;
  function open() {
    if (document.body.classList.contains("hud-editing")) return;   // HUD layout edit: the button is only for dragging
    build();
    wheel.hidden = false;
    openedAt = Date.now();
  }
  function close() { if (wheel.hidden) return; wheel.hidden = true; closedAt = Date.now(); }

  function pick(i) {
    var em = owned[i];
    if (!em) return;                                               // empty section: ignore
    window.dispatchEvent(new CustomEvent("emote-select", { detail: { id: em.id, n: em.n || "", model: em.model || em.url || null, emoji: em.emoji || null, img: em.img || null, slot: i } }));
    if ((em.model || em.url) || (!em.emoji && !em.img)) return;   // has an animation: the game plays it, nothing to float
    var f = document.createElement("div");                         // little pop so you see that it worked
    f.className = "ew-float";
    if (em.img) { var im = document.createElement("img"); im.src = em.img; im.style.cssText = "width:1.2em;height:1.2em"; f.appendChild(im); }
    else f.textContent = em.emoji || "";
    document.body.appendChild(f);
    setTimeout(function () { f.remove(); }, 1500);
  }

  // ANY tap while the wheel is open closes it (a tap on a filled section picks that emote first).
  // These listeners sit on the document in the capture phase, so it works wherever you tap, even on the
  // game buttons, and that tap does not also press the button underneath.
  document.addEventListener("pointerdown", function (e) {
    if (wheel.hidden) return;
    e.stopPropagation();
    if (Date.now() - openedAt < 250) return;                       // ignore the tap that opened it
    var slot = e.target.closest ? e.target.closest("#emoteWheel .ew-slot") : null;
    if (slot) pick(Number(slot.getAttribute("data-i")));
    close();
  }, true);
  ["touchstart", "mousedown"].forEach(function (ev) {              // the game's touch controls must not react to that tap
    document.addEventListener(ev, function (e) { if (!wheel.hidden) e.stopPropagation(); }, { capture: true, passive: true });
  });
  document.addEventListener("click", function (e) {                // the click that follows the closing tap must not press anything either
    if (!wheel.hidden || Date.now() - closedAt < 400) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !wheel.hidden) close(); });

  btn.addEventListener("click", function () { open(); });

  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (d && d.type === "emoteLoadout") window.Emotes.set(d.slots);
  });

  window.Emotes = {
    set: function (list) { owned = clean(list); if (!wheel.hidden) build(); },
    open: open,
    close: close,
  };
})();