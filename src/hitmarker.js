// HIT MARKER: legs/feet = blue, chest = gold, head = red
const FRAMES = 14;
const SIZE = 50;
const TIME = 450;
const SHEETS = {
  legs:  "/hitmarker_hit_sheet.webp",
  chest: "/hitmarker_crit_sheet.webp",
  head:  "/hitmarker_kill_sheet.webp"
};

const markers = {};   // one wrapper per zone, created up front
let active = null, anim = null;

function build(zone, url) {
  const box = document.createElement("div");
  box.className = "spec-fx";   // spectate.js keeps elements with this class visible while you spectate
  box.style.cssText =
    "position:fixed;pointer-events:none;z-index:60;overflow:hidden;visibility:hidden;" +
    "transform:translate(-50%,-50%);width:" + SIZE + "px;height:" + SIZE + "px;";

  const strip = document.createElement("div");
  strip.className = "spec-fx";
  strip.style.cssText =
    "width:" + SIZE * FRAMES + "px;height:" + SIZE + "px;will-change:transform;" +
    "background:url(" + url + ") 0 0 / 100% 100% no-repeat;";

  box.appendChild(strip);
  document.body.appendChild(box);
  markers[zone] = { box, strip };

  // force download + decode now, not on the first hit
  const img = new Image();
  img.src = url;
  img.decode?.().catch(() => {});
}

function init() {
  for (const [zone, url] of Object.entries(SHEETS)) build(zone, url);
}
if (document.body) init();
else addEventListener("DOMContentLoaded", init);

export function showHitMarker(zone) {
  const m = markers[zone] || markers.legs;
  if (!m) return;

  // hide the previous marker, stop its animation
  anim?.cancel();
  if (active && active !== m) active.box.style.visibility = "hidden";
  active = m;

  const r = document.getElementById("crosshair")?.getBoundingClientRect();
  m.box.style.left = r && r.width ? r.left + r.width / 2 + "px" : "50%";
  m.box.style.top  = r && r.width ? r.top + r.height / 2 + "px" : "50%";
  m.box.style.visibility = "visible";

  anim = m.strip.animate(
    [{ transform: "translateX(0)" },
     { transform: "translateX(" + -(FRAMES - 1) * SIZE + "px)" }],
    { duration: TIME, easing: "steps(" + FRAMES + ", jump-none)" }
  );
  anim.onfinish = () => { m.box.style.visibility = "hidden"; };
}