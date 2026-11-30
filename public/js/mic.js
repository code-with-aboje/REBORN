(function () {
  const btn = document.getElementById("micBtn");
  if (!btn) return;

  const MIC_ON = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg>';
  const MIC_OFF = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 11h-2a5 5 0 0 1-.1 1l-1.6-1.6V5a3 3 0 0 0-5.8-1.1L8.2 2.5A5 5 0 0 1 17 5v6zM3.3 2.3 2 3.6l4.2 4.2V11a5 5 0 0 0 7.1 4.5l1.5 1.5A6.9 6.9 0 0 1 5 11H3a9 9 0 0 0 7 8.9V23h2v-3.1a9 9 0 0 0 4.7-2.1l3.2 3.2 1.3-1.3z"/></svg>';

  // voice.js owns the mic. This file only draws the icon.
  // voice states: off | listen (can hear, no mic) | muted | live
  function render(state) {
    const look = state === "live" ? "on" : state === "off" ? "off" : "muted";
    btn.className = "mic-" + look;
    btn.innerHTML = look === "muted" ? MIC_OFF : MIC_ON;
  }

  // keep the press from also starting a camera drag underneath the button
  btn.addEventListener("pointerdown", e => {
    if (document.body.classList.contains("hud-editing")) return;   // let the HUD editor drag it
    e.stopPropagation();
  });

  window.addEventListener("voice-state", e => render(e.detail.state));
  render("off");
})();