// bundled by the build tool, so the game's imports resolve.
// it only defines the function. nothing loads until it's called on tap.
window.loadGame = () => import("./game.js");