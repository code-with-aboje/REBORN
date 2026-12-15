// record.js
// Records the 3D game picture to a video file and downloads it when you stop.
// Only the game canvas is captured, so the HTML HUD (health, buttons, minimap...) is NOT in the video.

const MAX_MINUTES = 15;          // auto-stop so a long recording can't run out of memory
const VIDEO_BITS = 6000000;      // ~6 Mbps, good quality

let rec = null;                  // the active MediaRecorder
let stream = null;               // the canvas stream it records
let chunks = [];
let startedAt = 0;
let tick = null;
let autoStop = null;
let btnEl = null;

function pickMime() {
  if (!window.MediaRecorder) return "";
  const list = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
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
  if (!on) btnEl.querySelector(".rec-time") && (btnEl.querySelector(".rec-time").textContent = "");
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

function start(canvas) {
  if (!window.MediaRecorder || typeof canvas.captureStream !== "function") {
    alert("Recording is not supported in this browser.");
    return;
  }
  const mime = pickMime();
  stream = canvas.captureStream(30);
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
    stream.getTracks().forEach(t => t.stop());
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
  setButton(false);
  if (rec && rec.state !== "inactive") rec.stop();
  rec = null;
}

export function initRecorder(canvas) {
  btnEl = document.getElementById("recBtn");
  if (!btnEl || !canvas) return;

  // the record button sits over the game: keep its taps from also shooting or moving
  btnEl.addEventListener("pointerdown", e => e.stopPropagation());
  btnEl.addEventListener("click", e => {
    e.stopPropagation();
    if (rec && rec.state !== "inactive") stop();
    else start(canvas);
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