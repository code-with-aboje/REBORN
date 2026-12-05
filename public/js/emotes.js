// =====================================================================
//  emotes.js : the emote button (#emoteBtn) and its 4-slot wheel
//
//  Tap the face button > a circle split into 4 sections appears with the emotes you own.
//  Tap an emote to use it, or tap anywhere else to close.
//
//  Give the wheel the player's emotes (max 4) from anywhere in the game:
//      Emotes.set([ { id: "laugh", emoji: "😂" }, { id: "gg", img: "images/emotes/gg.png" }, ... ]);
//  Listen for the pick:
//      window.addEventListener("emote-select", e => console.log(e.detail));   // { id, emoji, img, slot }
//  Less than 4 emotes: the empty sections are shown dimmed and can't be picked.
// =====================================================================
(function () {
  "use strict";

  var btn = document.getElementById("emoteBtn");
  var hud = document.getElementById("hud");
  if (!btn || !hud) return;

  // default set until the game feeds the real owned emotes in with Emotes.set()
  var owned = [
    { id: "laugh", emoji: "\uD83D\uDE02" },
    { id: "like",  emoji: "\uD83D\uDC4D" },
    { id: "angry", emoji: "\uD83D\uDE21" },
    { id: "wave",  emoji: "\uD83D\uDC4B" },
  ];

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
        t.textContent = em ? (em.emoji || "?") : "+";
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

  var openedAt = 0;
  function open() {
    if (document.body.classList.contains("hud-editing")) return;   // HUD layout edit: the button is only for dragging
    build();
    wheel.hidden = false;
    openedAt = Date.now();
  }
  function close() { wheel.hidden = true; }

  function pick(i) {
    var em = owned[i];
    if (!em) return;                                               // empty section: ignore
    window.dispatchEvent(new CustomEvent("emote-select", { detail: { id: em.id, emoji: em.emoji || null, img: em.img || null, slot: i } }));
    var f = document.createElement("div");                         // little pop so you see that it worked
    f.className = "ew-float";
    if (em.img) { var im = document.createElement("img"); im.src = em.img; im.style.cssText = "width:1.2em;height:1.2em"; f.appendChild(im); }
    else f.textContent = em.emoji || "";
    document.body.appendChild(f);
    setTimeout(function () { f.remove(); }, 1500);
  }

  // any tap closes the wheel; a tap on a filled section picks it first
  function onTap(e) {
    e.stopPropagation();
    if (Date.now() - openedAt < 250) return;                       // ignore the tap that opened it
    var slot = e.target.closest ? e.target.closest(".ew-slot") : null;
    if (slot) pick(Number(slot.getAttribute("data-i")));
    close();
  }
  wheel.addEventListener("pointerdown", onTap);
  ["touchstart", "mousedown"].forEach(function (ev) {              // keep the game's touch controls from reacting underneath
    wheel.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !wheel.hidden) close(); });

  btn.addEventListener("click", function () { wheel.hidden ? open() : close(); });

  window.Emotes = {
    set: function (list) { owned = (list || []).slice(0, 4); if (!wheel.hidden) build(); },
    open: open,
    close: close,
  };
})();