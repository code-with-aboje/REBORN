// src/killmarker.js
// Shows the KILL sprites when MY shot kills someone:
//   - a kill hitmarker on the crosshair (headshot = gold/red, body = red)
//   - a skull icon + "HEADSHOT" / "ELIMINATED" just under the crosshair
// Every sheet is 14 frames of 256x256 in one row. We play them with a CSS steps() animation,
// so there is no canvas, no per-frame JavaScript and nothing new is created per kill.
// Use: import { showKillMarker } from "./killmarker.js";  showKillMarker(true /* headshot */);

// ---- numbers you can change ----
const FRAMES = 14;
const FPS = 24;                         // 14 frames at 24 fps = about 0.6 s on screen
const MARKER_SIZE = 110;                // px, kill hitmarker on the crosshair
const ICON_SIZE = 130;                  // px, skull + text
const ICON_OFFSET_Y = -95;               // px below the crosshair centre
const PATH = "/";      // where the png sheets live
const SHEETS = {
  iconHead: "kill_icon_headshot_sheet.png",
  iconBody: "kill_icon_body_sheet.png"
};
// --------------------------------

const DURATION = FRAMES / FPS;
let marker = null, icon = null;

function makeLayer(size, offsetY) {
  const el = document.createElement("div");
  el.style.cssText =
    "position:fixed;left:50%;top:calc(50% + " + offsetY + "px);" +
    "width:" + size + "px;height:" + size + "px;margin:" + (-size / 2) + "px 0 0 " + (-size / 2) + "px;" +
    "pointer-events:none;z-index:9999;visibility:hidden;background-repeat:no-repeat;" +
    "background-size:" + size * FRAMES + "px " + size + "px;";
  el.style.setProperty("--end", -size * FRAMES + "px");
  document.body.appendChild(el);
  return el;
}

function init() {
  if (marker) return;
  const style = document.createElement("style");
  style.textContent =
    "@keyframes killSheet { from { background-position: 0 0; } to { background-position: var(--end) 0; } }";
  document.head.appendChild(style);
  marker = makeLayer(MARKER_SIZE, 0);
  icon = makeLayer(ICON_SIZE, ICON_OFFSET_Y);
  // load all four now so the first kill does not flash empty
  for (const k in SHEETS) { const img = new Image(); img.src = PATH + SHEETS[k]; }
  const hide = e => { e.target.style.visibility = "hidden"; };
  marker.addEventListener("animationend", hide);
  icon.addEventListener("animationend", hide);
}

function play(el, file) {
  el.style.backgroundImage = "url(" + PATH + file + ")";
  el.style.animation = "none";
  void el.offsetWidth;                  // restart the animation even if it is already playing
  el.style.animation = "killSheet " + DURATION + "s steps(" + FRAMES + ") forwards";
  el.style.visibility = "visible";
}

export function showKillMarker(headshot) {
  init();
  play(icon, headshot ? SHEETS.iconHead : SHEETS.iconBody);
}

// call once while the game loads (optional), so the images are already downloaded
export function prewarmKillMarker() { init(); }