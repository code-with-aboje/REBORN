// Shows the hologram once to a brand-new player, right after they land from the intro.
// The hologram is now a real 3D object in the game world (see hologram3d.js / spawnHologram in game.js):
// it stands a few metres in front of the player, like the portal. This script only starts it,
// shows a SKIP button, and removes it again when the voice ends (or after MAX_MS).
(function () {
  var KEY = "holoPending";
  var MAX_MS = 90000;   // safety: remove it even if the voice never ends (voice is about 75 s)

  function show() {
    if (document.getElementById("holoIntro")) return;

    var skip = document.createElement("button");
    skip.id = "holoIntro";
    skip.textContent = "SKIP";
    skip.style.cssText = "position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 18px);transform:translateX(-50%);" +
      "z-index:9000;padding:6px 14px;opacity:0;transition:opacity .6s;" +
      "border:1px solid #19c8ff;border-radius:16px;background:rgba(2,9,18,.6);color:#8fe6ff;" +
      "font:700 12px Orbitron,system-ui,sans-serif;letter-spacing:.15em";
    document.body.appendChild(skip);
    requestAnimationFrame(function () { skip.style.opacity = "1"; });

    var done = false;
    function finish() {
      if (done) return;
      done = true;
      window.removeEventListener("message", onMsg);
      skip.style.opacity = "0";
      setTimeout(function () { skip.remove(); }, 700);
      window.postMessage("hologram-hide", "*");   // game.js removes the 3D hologram
    }
    function onMsg(e) {
      if (e.data === "holo-done") finish();       // game.js posts this when the voice has ended
    }
    window.addEventListener("message", onMsg);
    skip.onclick = finish;
    setTimeout(finish, MAX_MS);

    window.postMessage("hologram-show", "*");     // game.js puts the hologram in front of the player
  }

  window.addEventListener("intro-land", function () {
    var pending = false;
    try { pending = localStorage.getItem(KEY) === "1"; } catch (e) {}
    if (!pending) return;
    try { localStorage.removeItem(KEY); } catch (e) {}   // only once
    setTimeout(show, 600);                                  // a beat after touching the ground
  });
})();