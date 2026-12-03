// BLOOD SCREEN: red vignette around the screen edges when your HP gets low (like Free Fire / Blood Strike)
//  - below 50% HP the edges turn red, and the lower your HP the stronger the red
//  - at 30% HP or less it also pulses like a heartbeat
//  - every time you take damage the screen flashes red for a moment
// hud.js calls it from updateHud(). Cheap on phones: two static gradient layers, only their opacity changes.
(function () {
  var START = 0.5;        // HP fraction where the red starts to show
  var PULSE = 0.3;        // HP fraction where it starts pulsing
  var MIN_LEVEL = 0.25;   // how strong it is the moment it starts to show (0..1)
  var FLASH = 0.55;       // strength of the red flash when you are hit (0..1)
  var FLASH_MS = 380;

  var root = document.getElementById("bloodScreen");
  var hit = document.getElementById("bloodHit");
  if (!root) return;
  var last = null;        // last health we saw (percent), to know if it went down

  function setHealth(pct) {
    if (typeof pct !== "number" || isNaN(pct)) return;
    var p = Math.max(0, Math.min(1, pct / 100));
    var level = p >= START ? 0 : MIN_LEVEL + (1 - MIN_LEVEL) * ((START - p) / START);
    root.style.opacity = String(level);
    root.classList.toggle("pulse", p > 0 && p <= PULSE);
    if (last !== null && pct < last && hit && hit.animate) {
      hit.animate([{ opacity: FLASH }, { opacity: 0 }], { duration: FLASH_MS, easing: "ease-out" });
    }
    last = pct;
  }

  function clear() { last = null; root.style.opacity = "0"; root.classList.remove("pulse"); }

  window.BloodScreen = { setHealth: setHealth, clear: clear };

  // hud.js calls BloodScreen.setHealth(percent) from updateHud(), so every health change (hits, Soul Drain, heals, level up, respawn) is covered
})();