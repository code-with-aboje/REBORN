// DAMAGE NUMBER above the crosshair (Free Fire style). Hits in quick succession add up into one number.
const ACC_MS = 700;        // hits closer together than this are added into the same number
const RISE = 46;           // px above the crosshair centre
const COLORS = { head: "#ff3b30", chest: "#ffc933", legs: "#ffffff" };

let el = null, total = 0, lastT = 0, anim = null;

function make() {
  el = document.createElement("div");
  el.className = "spec-fx";   // spectate.js keeps elements with this class visible while you spectate
  el.style.cssText =
    "position:fixed;pointer-events:none;z-index:61;visibility:hidden;transform:translate(-50%,-50%);" +
    "font:900 26px/1 'Arial Black',Impact,sans-serif;letter-spacing:1px;" +
    "-webkit-text-stroke:1px rgba(0,0,0,.65);text-shadow:0 2px 4px rgba(0,0,0,.7);";
  document.body.appendChild(el);
}

export function showDamage(dmg, zone) {
  if (!el) make();
  const now = performance.now();
  total = now - lastT < ACC_MS ? total + dmg : dmg;
  lastT = now;

  const r = document.getElementById("crosshair")?.getBoundingClientRect();
  el.style.left = r && r.width ? r.left + r.width / 2 + "px" : "50%";
  el.style.top  = r && r.width ? r.top + r.height / 2 - RISE + "px" : "42%";
  el.textContent = Math.round(total);
  el.style.color = COLORS[zone] || COLORS.legs;
  el.style.visibility = "visible";

  anim?.cancel();
  anim = el.animate(
    [{ opacity: 1, transform: "translate(-50%,-50%) scale(1.5)" },
     { opacity: 1, transform: "translate(-50%,-50%) scale(1)", offset: 0.15 },
     { opacity: 1, transform: "translate(-50%,-50%) scale(1)", offset: 0.75 },
     { opacity: 0, transform: "translate(-50%,-80%) scale(1)" }],
    { duration: ACC_MS + 300, easing: "ease-out" }
  );
  anim.onfinish = () => { el.style.visibility = "hidden"; };
}