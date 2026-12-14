// KILL BANNER: FIRST BLOOD logo + victim name + RP earned (Free Fire style).
// Normal kills get a slim banner; first blood gets the big emblem on top.

// ---- change these to customise the banner ----
const TEXT_FIRST_BLOOD = "FIRST BLOOD";
const TEXT_KILL = "ELIMINATED";          // shown on a normal kill
const TEXT_HEADSHOT = "HEADSHOT";        // shown on top when the killing shot was to the head
const TEXT_RP = (n) => "+" + n + " RP";  // the RP line
const STREAK_TEXT = { 2: "DOUBLE KILL", 3: "TRIPLE KILL", 5: "UNSTOPPABLE", 8: "GODLIKE" };   // kills in a row
const BANNER_TOP = "15%";                // distance from the top of the screen
const SHOW_MS = 1800, SHOW_FIRST_BLOOD_MS = 2600;
// ----------------------------------------------

const EMBLEM = `
<svg viewBox="0 0 120 80" width="96" height="64" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="kbMetal" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#e8edf2"/><stop offset="1" stop-color="#5d6b78"/>
    </linearGradient>
    <linearGradient id="kbBlood" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff4a3d"/><stop offset="1" stop-color="#8c0f0a"/>
    </linearGradient>
  </defs>
  <path d="M60 6 L40 24 L6 14 L24 40 L8 62 L38 54 L60 74 L82 54 L112 62 L96 40 L114 14 L80 24 Z"
        fill="url(#kbMetal)" stroke="#1b232b" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M60 18 C60 18 44 36 44 46 A16 16 0 0 0 76 46 C76 36 60 18 60 18 Z"
        fill="url(#kbBlood)" stroke="#2a0705" stroke-width="2"/>
  <ellipse cx="54" cy="44" rx="3.5" ry="6" fill="#fff" opacity=".45" transform="rotate(18 54 44)"/>
</svg>`;

// ---- default icons (swap in your own SVG strings; keep them without width/height, the size comes from ICON_PX) ----
const ICON_PX = 64;
const KILL_ICON = `
<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <circle cx="50" cy="50" r="30" fill="rgba(10,20,40,.55)" stroke="#e8edf2" stroke-width="5"/>
  <path d="M50 6 V26 M50 74 V94 M6 50 H26 M74 50 H94" stroke="#e8edf2" stroke-width="6" stroke-linecap="round"/>
  <path d="M36 36 L64 64 M64 36 L36 64" stroke="#ff3b30" stroke-width="9" stroke-linecap="round"/>
</svg>`;
const HEADSHOT_ICON = `
<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="kbSkull" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f4f6f8"/><stop offset="1" stop-color="#9aa6b2"/>
    </linearGradient>
  </defs>
  <circle cx="50" cy="50" r="46" fill="none" stroke="#ff3b30" stroke-width="4" stroke-dasharray="14 8"/>
  <path d="M50 12 C29 12 17 28 17 46 C17 57 22 64 29 68 L29 80 L71 80 L71 68 C78 64 83 57 83 46 C83 28 71 12 50 12 Z"
        fill="url(#kbSkull)" stroke="#1b232b" stroke-width="3" stroke-linejoin="round"/>
  <circle cx="38" cy="47" r="8.5" fill="#1b232b"/><circle cx="62" cy="47" r="8.5" fill="#1b232b"/>
  <path d="M50 56 L44 67 H56 Z" fill="#1b232b"/>
  <path d="M39 80 V70 M50 80 V72 M61 80 V70" stroke="#1b232b" stroke-width="3"/>
</svg>`;

let box = null, timer = null;

function css() {
  const s = document.createElement("style");
  s.textContent = `
  #killBanner{position:fixed;left:50%;top:${BANNER_TOP};transform:translateX(-50%);z-index:9999;pointer-events:none;
    display:none;flex-direction:column;align-items:center;gap:3px;font-family:'Arial Black',Impact,sans-serif;text-align:center}
  #killBanner.on{display:flex;animation:kbIn .22s ease-out}
  #killBanner.out{animation:kbOut .35s ease-in forwards}
  #killBanner .ic{width:${ICON_PX}px;height:${ICON_PX}px;filter:drop-shadow(0 2px 4px rgba(0,0,0,.7))}
  #killBanner .ic svg{width:100%;height:100%;display:block}
  #killBanner .fb{font-size:20px;letter-spacing:2px;color:#e8f2ff;text-shadow:0 2px 6px #000,0 0 10px #2a7fff}
  #killBanner .lbl{font-size:15px;letter-spacing:2px;color:#ffd24a;text-shadow:0 2px 4px #000}
  #killBanner .name{min-width:120px;padding:2px 14px;font-size:14px;color:#fff;background:rgba(10,20,40,.75);
    border:1px solid rgba(120,170,255,.6);border-radius:3px}
  #killBanner .rp{min-width:90px;padding:2px 12px;font-size:14px;color:#ffd24a;background:rgba(10,20,40,.75);
    border:1px solid rgba(255,210,74,.6);border-radius:3px}
  @keyframes kbIn{from{opacity:0;transform:translateX(-50%) scale(1.6)}to{opacity:1;transform:translateX(-50%) scale(1)}}
  @keyframes kbOut{to{opacity:0;transform:translateX(-50%) translateY(-12px)}}`;
  document.head.appendChild(s);
}

export function showKillBanner({ name, rp, firstBlood, streak, headshot }) {
  if (!box) {
    css();
    box = document.createElement("div");
    box.id = "killBanner";
    document.body.appendChild(box);
  }
  // icon on top: first blood emblem, else the skull (headshot) or the default kill icon.
  // text: first blood title, headshot line (if any), streak line (if any), or the plain kill line
  let top = "", text = "";
  if (firstBlood) { top = EMBLEM; text = '<div class="fb">' + TEXT_FIRST_BLOOD + "</div>"; }
  else top = '<div class="ic">' + (headshot ? HEADSHOT_ICON : KILL_ICON) + "</div>";
  if (headshot) text += '<div class="lbl">' + TEXT_HEADSHOT + "</div>";
  if (STREAK_TEXT[streak]) text += '<div class="lbl">' + STREAK_TEXT[streak] + "</div>";
  if (!text) text = '<div class="lbl">' + TEXT_KILL + "</div>";
  top += text;
  box.innerHTML = top +
    '<div class="name">' + String(name || "").replace(/[<>&]/g, "") + "</div>" +
    (rp ? '<div class="rp">' + TEXT_RP(rp) + "</div>" : "");
  clearTimeout(timer);
  box.className = "";
  void box.offsetWidth;                       // restart the animation
  box.className = "on";
  timer = setTimeout(() => {
    box.className = "out";
    timer = setTimeout(() => { box.className = ""; }, 380);
  }, firstBlood ? SHOW_FIRST_BLOOD_MS : SHOW_MS);
}