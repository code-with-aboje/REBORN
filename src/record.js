// record.js
// Records the 3D game picture to a video file and downloads it when you stop.
// Only the game canvas and the game sound are captured, so the HTML HUD (health, buttons, minimap...) is NOT in the video.
//
// To keep the game smooth, each recorded frame is copied into a smaller 720p canvas right after the
// scene draws it, and only that small canvas is encoded. The copy runs at 30 fps, not every render frame.

// ---- sound ----
// Game sound goes through the Web Audio API. Every connection to the speakers is also copied to a silent
// "tap" node per AudioContext, which feeds the recording. Playback is not changed.
const taps = new Map();          // AudioContext -> MediaStreamAudioDestinationNode
let BaseAC = null;               // the real AudioContext class, used for the recording mixer
(function installAudioTap() {
  const Base = window.AudioContext || window.webkitAudioContext;
  if (!Base || window.__recAudioTap) return;
  BaseAC = Base;
  window.__recAudioTap = true;
  const Tapped = class extends Base {
    constructor(...args) {
      super(...args);
      try { taps.set(this, this.createMediaStreamDestination()); } catch (e) {}
    }
  };
  window.AudioContext = Tapped;
  if (window.webkitAudioContext) window.webkitAudioContext = Tapped;
  const origConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    const res = origConnect.call(this, dest, ...rest);
    const tap = taps.get(this.context);
    if (tap && dest instanceof AudioDestinationNode && dest.context === this.context) {
      try { origConnect.call(this, tap); } catch (e) {}
    }
    return res;
  };
})();

// Each AudioContext has its own tap. The game can have more than one (weapons, announcer...), so all taps
// are mixed into one track here. Contexts created after recording starts are not included.
let mixCtx = null;
function startSoundMix() {
  if (!BaseAC) return null;
  try {
    mixCtx = new BaseAC();
    const dest = mixCtx.createMediaStreamDestination();
    for (const tap of taps.values()) {
      const src = mixCtx.createMediaStreamSource(tap.stream);
      src.connect(dest);
    }
    const t = dest.stream.getAudioTracks()[0] || null;
    if (mixCtx.state === "suspended") mixCtx.resume().catch(() => {});
    return t;
  } catch (e) {
    console.warn("record: could not mix game sound", e);
    return null;
  }
}
function stopSoundMix() {
  if (mixCtx) { mixCtx.close().catch(() => {}); mixCtx = null; }
}

const MAX_MINUTES = 15;          // auto-stop so a long recording can't run out of memory
const REC_HEIGHT = 540;          // recorded video height (width follows the game's aspect ratio)
const REC_FPS = 24;
const VIDEO_BITS = 2500000;      // ~2.5 Mbps, enough for 720p gameplay

let rec = null;                  // the active MediaRecorder
let stream = null;               // the stream it records
let copyCanvas = null, copyCtx = null;
let sceneRef = null, copyHook = null;
let lastCopy = 0;
let chunks = [];
let startedAt = 0;
let tick = null;
let autoStop = null;
let btnEl = null;

function pickMime() {
  if (!window.MediaRecorder) return "";
  // MP4 (H.264) first: phones and many PCs can encode it in hardware, which costs far fewer frames
  const list = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  for (const m of list) if (MediaRecorder.isTypeSupported(m)) return m;
  return "";
}

function fileStamp() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function setButton(on) {
  if (!btnEl) return;
  btnEl.classList.toggle("rec-on", on);
  btnEl.setAttribute("aria-pressed", String(on));
  btnEl.setAttribute("aria-label", on ? "Stop recording" : "Record gameplay");
  btnEl.title = on ? "Stop recording" : "Record gameplay";
  const t = btnEl.querySelector(".rec-time");
  if (t && !on) t.textContent = "";
}

function saveBlob(blob, type) {
  const ext = type.indexOf("mp4") !== -1 ? "mp4" : "webm";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `reborn-${fileStamp()}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

// size of the 720p copy, same aspect ratio as the game, even numbers for the encoder
function copySize(src) {
  const h = Math.min(REC_HEIGHT, src.height) & ~1;
  const w = Math.round(h * (src.width / src.height)) & ~1;
  return { w, h };
}

function start(canvas, scene) {
  if (!window.MediaRecorder || typeof HTMLCanvasElement.prototype.captureStream !== "function") {
    console.warn("Recording is not supported in this browser.");
    setButton(false);
    if (btnEl) btnEl.disabled = true;
    return;
  }

  // 720p copy canvas, filled from the game picture after each scene render
  const size = copySize(canvas);
  copyCanvas = document.createElement("canvas");
  copyCanvas.width = size.w;
  copyCanvas.height = size.h;
  copyCtx = copyCanvas.getContext("2d", { alpha: false });
  lastCopy = 0;

  // onAfterRender runs in the same frame the game was just drawn, so the picture is still there
  copyHook = scene.onAfterRenderObservable.add(() => {
    const now = performance.now();
    if (now - lastCopy < 1000 / REC_FPS) return;
    lastCopy = now;
    copyCtx.drawImage(canvas, 0, 0, copyCanvas.width, copyCanvas.height);
  });
  sceneRef = scene;

  const mime = pickMime();
  stream = copyCanvas.captureStream(REC_FPS);
  const at = startSoundMix();
  if (at) stream.addTrack(at);   // game sound, all contexts mixed
  console.log("record: video tracks", stream.getVideoTracks().length, "audio tracks", stream.getAudioTracks().length, "taps", taps.size);
  if (!at) console.warn("record: no game sound track, the video will be silent");
  const opts = { videoBitsPerSecond: VIDEO_BITS };
  if (mime) opts.mimeType = mime;

  chunks = [];
  const r = new MediaRecorder(stream, opts);
  rec = r;
  r.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  r.onstop = () => {
    const type = r.mimeType || mime || "video/webm";
    const blob = new Blob(chunks, { type });
    chunks = [];
    stream.getVideoTracks().forEach(t => t.stop());   // audio track stays on: it belongs to the game
    copyCanvas = copyCtx = null;
    stopSoundMix();
    if (blob.size) saveBlob(blob, type);
  };
  r.start(1000);            // hand over data every second, so memory stays flat

  startedAt = Date.now();
  setButton(true);
  tick = setInterval(() => {
    const t = btnEl && btnEl.querySelector(".rec-time");
    if (t) t.textContent = fmt(Date.now() - startedAt);
  }, 500);
  autoStop = setTimeout(stop, MAX_MINUTES * 60 * 1000);
}

function stop() {
  clearInterval(tick);
  clearTimeout(autoStop);
  tick = autoStop = null;
  if (copyHook && sceneRef) sceneRef.onAfterRenderObservable.remove(copyHook);
  copyHook = sceneRef = null;
  setButton(false);
  if (rec && rec.state !== "inactive") rec.stop();
  rec = null;
}

export function initRecorder(canvas, scene) {
  btnEl = document.getElementById("recBtn");
  if (!btnEl || !canvas || !scene) return;

  // the record button sits over the game: keep its taps from also shooting or moving
  btnEl.addEventListener("pointerdown", e => e.stopPropagation());
  btnEl.addEventListener("click", e => {
    e.stopPropagation();
    if (rec && rec.state !== "inactive") stop();
    else start(canvas, scene);
  });

  // if the page is closed or hidden while recording, still save what was captured
  window.addEventListener("pagehide", () => { if (rec) stop(); });
}

// style for the button (top/left: move it here if it overlaps another HUD button)
const st = document.createElement("style");
st.textContent =
  "#recBtn{position:absolute;top:188px;left:16px;width:44px;height:44px;padding:0;" +
  "border:1px solid rgba(255,255,255,.45);border-radius:50%;background:rgba(10,12,18,.55);" +
  "color:#fff;pointer-events:auto;box-sizing:border-box;cursor:pointer;display:flex;" +
  "align-items:center;justify-content:center;-webkit-tap-highlight-color:transparent}" +
  "#recBtn .rec-dot{width:16px;height:16px;border-radius:50%;background:#e53935}" +
  "#recBtn.rec-on{border-color:#e53935;width:auto;min-width:44px;padding:0 12px;border-radius:22px;gap:8px}" +
  "#recBtn.rec-on .rec-dot{border-radius:2px;width:12px;height:12px;animation:recPulse 1s ease-in-out infinite}" +
  "#recBtn .rec-time{font:700 13px/1 system-ui,sans-serif;font-variant-numeric:tabular-nums}" +
  "#recBtn:active{transform:scale(.92)}" +
  "body.hud-editing #recBtn{pointer-events:none;opacity:.3}" +
  "@keyframes recPulse{50%{opacity:.35}}";
document.head.appendChild(st);