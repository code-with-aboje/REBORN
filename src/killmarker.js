// src/killmarker.js
// Skull icon + "HEADSHOT" / "ELIMINATED" under the crosshair when MY shot kills someone.
// Each sheet is 14 frames of 256x256 in one row.
// Use: import { showKillMarker, prewarmKillMarker } from "./killmarker.js";
//      showKillMarker(true /* headshot */);

const FRAMES = 14;
const FPS = 24;
const ICON_SIZE = 130;       // px on screen
const ICON_OFFSET_Y = -95;   // px from crosshair centre
const PATH = "/";
const SHEETS = {
  head: "kill_icon_headshot_sheet.webp",
  body: "kill_icon_body_sheet.webp"
};

const DURATION = (FRAMES / FPS) * 1000;
const layers = {};           // one permanent element per sheet
let active = null, anim = null, ready = false;

function build(key, file) {
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;left:50%;top:calc(50% + " + ICON_OFFSET_Y + "px);" +
    "width:" + ICON_SIZE + "px;height:" + ICON_SIZE + "px;" +
    "margin:" + (-ICON_SIZE / 2) + "px 0 0 " + (-ICON_SIZE / 2) + "px;" +
    "overflow:hidden;pointer-events:none;z-index:9999;visibility:hidden;";

  const img = new Image();               // kept alive, so the decoded bitmap stays cached
  img.decoding = "async";
  img.src = PATH + file;
  img.draggable = false;
  img.style.cssText =
    "display:block;width:" + ICON_SIZE * FRAMES + "px;height:" + ICON_SIZE + "px;" +
    "will-change:transform;";
  img.decode?.().catch(() => {});        // decode now, not on the first kill

  box.appendChild(img);
  document.body.appendChild(box);
  layers[key] = { box, img };
}

function init() {
  if (ready) return;
  ready = true;
  for (const key in SHEETS) build(key, SHEETS[key]);
}

export function showKillMarker(headshot) {
  init();
  const l = headshot ? layers.head : layers.body;

  anim?.cancel();
  if (active && active !== l) active.box.style.visibility = "hidden";
  active = l;

  l.box.style.visibility = "visible";
  anim = l.img.animate(
    [{ transform: "translateX(0)" },
     { transform: "translateX(" + -(FRAMES - 1) * ICON_SIZE + "px)" }],
    { duration: DURATION, easing: "steps(" + FRAMES + ", jump-none)" }
  );
  anim.onfinish = () => { l.box.style.visibility = "hidden"; };
}

// call once while the game loads
export function prewarmKillMarker() { init(); }