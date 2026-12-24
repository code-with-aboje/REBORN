// public/js/community.js
// Opens community.html full screen on top of the game, like the shop. Call openCommunity() from your button.
(function () {
  var game = document.getElementById("game");
  if (!game) return;

  var style = document.createElement("style");
  style.textContent =
    "#communityFrame{position:absolute;inset:0;z-index:26;display:none;background:#fff;pointer-events:auto}" +
    "#communityFrame.show{display:block}" +
    "#communityFrame iframe{width:100%;height:100%;border:0;display:block}";
  document.head.appendChild(style);

  var layer = document.createElement("div");
  layer.id = "communityFrame";
  var frame = document.createElement("iframe");
  frame.title = "Community";
  layer.appendChild(frame);
  game.appendChild(layer);

  // loaded only while open, unloaded when closed (a hidden page still costs speed)
  window.openCommunity = function () {
    frame.src = "community.html";
    layer.classList.add("show");
  };
  function close() {
    layer.classList.remove("show");
    frame.src = "about:blank";
  }
  // the COMMUNITY button is a link: open it here instead of in a new page
  var btn = document.getElementById("communityBtn");
  if (btn) btn.addEventListener("click", function (e) {
    e.preventDefault();
    window.openCommunity();
  });

  window.addEventListener("message", function (e) {
    if (e.data === "close-community" && e.source === frame.contentWindow) close();
  });
  window.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && layer.classList.contains("show")) close();
  });
})();