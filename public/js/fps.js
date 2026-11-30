// js/fps.js
// Shows the real-time frame rate next to the player name. Counts browser frames
// over half-second windows, so it works whatever the game engine is doing.
(function () {
  const el = document.getElementById("fps");
  if (!el) return;

  let frames = 0;
  let last = performance.now();
  let shown = -1;

  function tick(now) {
    frames++;
    const elapsed = now - last;
    if (elapsed >= 500) {
      const fps = Math.round(frames * 1000 / elapsed);
      frames = 0;
      last = now;
      if (fps !== shown) {
        el.textContent = fps + " FPS";
        shown = fps;
      }
      el.classList.toggle("low", fps < 45 && fps >= 25);
      el.classList.toggle("bad", fps < 25);
    }
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
})();