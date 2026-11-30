// public/js/shop.js
// Works with the #shopBtn button you add inside #hud in index.html.
// Opens shop.html full screen on top of the game. Back inside the shop closes it.

(function () {
  var btn = document.getElementById("shopBtn");
  var game = document.getElementById("game");
  if (!btn || !game) return;

  // ---- styles (button copies #socialBtn; it sits under it on the left) ----
  // To move the button, change top and left below.
  var style = document.createElement("style");
  style.textContent =
    "#shopBtn{position:absolute;top:136px;left:16px;width:44px;height:44px;padding:10px;" +
    "border:1px solid rgba(255,255,255,.45);border-radius:50%;background:rgba(10,12,18,.55);" +
    "color:#fff;pointer-events:auto;box-sizing:border-box;cursor:pointer;" +
    "-webkit-tap-highlight-color:transparent}" +
    "#shopBtn svg{width:100%;height:100%;display:block;fill:none;stroke:currentColor;stroke-width:2}" +
    "#shopBtn:active{transform:scale(.92)}" +
    "body.hud-editing #shopBtn{pointer-events:none;opacity:.3}" +
    "#shopFrame{position:absolute;inset:0;z-index:26;display:none;background:#070605}" +
    "#shopFrame.show{display:block}" +
    "#shopFrame iframe{width:100%;height:100%;border:0;display:block}";
  document.head.appendChild(style);

  // ---- the shop screen ----
  var layer = document.createElement("div");
  layer.id = "shopFrame";
  var frame = document.createElement("iframe");
  frame.title = "Shop";
  layer.appendChild(frame);
  game.appendChild(layer);

  // The shop is loaded only while it is open, and unloaded when closed
  // (a hidden iframe still runs its page and costs speed).
  function openShop() {
    frame.src = "shop.html";
    layer.classList.add("show");
    window.dispatchEvent(new Event("shop-open")); // optional: listen to pause the game
  }

  function closeShop() {
    layer.classList.remove("show");
    frame.src = "about:blank";
    window.dispatchEvent(new Event("shop-close"));
  }

  btn.addEventListener("click", openShop);

  // shop.html sends "close-shop" when Back is pressed on its main page
  window.addEventListener("message", function (e) {
    if (e.data === "close-shop") closeShop();
  });

  // Esc closes it too (desktop)
  window.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && layer.classList.contains("show")) closeShop();
  });
})();