// HIT MARKER: legs/feet = blue, chest = gold, head = red
const FRAMES = 14;
const SIZE = 50;        // size on screen in pixels (bigger = bigger marker)
const TIME = 450;        // how long one marker lasts, in ms
const SHEETS = {
  legs:  "/hitmarker_hit_sheet.png",
  chest: "/hitmarker_crit_sheet.png",
  head:  "/hitmarker_kill_sheet.png"
};

// load the pictures early, so the first hit shows right away
for (const url of Object.values(SHEETS)) new Image().src = url;

let el = null, anim = null;

export function showHitMarker(zone) {
  if (!el) {
    el = document.createElement("div");
    el.style.cssText = "position:fixed;pointer-events:none;z-index:60;opacity:0;" +
      "transform:translate(-50%,-50%);background-repeat:no-repeat;" +
      "width:" + SIZE + "px;height:" + SIZE + "px;background-size:" + FRAMES * 100 + "% 100%";
    document.body.appendChild(el);
  }
  // sit exactly on the crosshair (middle of the screen if there is none)
  const r = document.getElementById("crosshair")?.getBoundingClientRect();
  el.style.left = r && r.width ? r.left + r.width / 2 + "px" : "50%";
  el.style.top = r && r.width ? r.top + r.height / 2 + "px" : "50%";
  el.style.backgroundImage = "url(" + (SHEETS[zone] || SHEETS.legs) + ")";
  anim?.cancel();   // a new hit restarts the animation
  anim = el.animate(
    [{ backgroundPositionX: "0%", opacity: 1 }, { backgroundPositionX: "100%", opacity: 1 }],
    { duration: TIME, easing: "steps(" + FRAMES + ", jump-none)" }
  );
}