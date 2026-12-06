// ---------------------------------------------------------------
//  SETTINGS: change numbers here, nothing else needs touching
export const ASSET_BASE = "https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev/";
export const MAP_URL = ASSET_BASE + "models/buildings/ground_tile.glb";

export const TILE_SIZE = 20;
export const PORTAL_POSITIONS = [];
export const ZONE_SIZE = 1500;
export const HOUSE_COUNT = 10;
export const CLEAR_RADIUS = 40;   // no houses within this distance of the centre, so she can spawn
export const CHARACTER_URL = ASSET_BASE + "models/male/manikin_tiny.glb";

export const GUN_URL = ASSET_BASE + "models/weapons/gun_on_hand.glb";
export const GUN_SCALE = 1;   // gun looks too big or small in the hand? change this (1.2 = 20% bigger)

// ---- animations: one GLB per action, all inside public/animations/ ----
export const ANIM_DIR = ASSET_BASE + "animations/";
export const ANIMS = {
  idle:        "idle2.glb",
  walk:        "walking.glb",
  run:         "run4.glb",
  crouchIdle:  "crouch_idle.glb",
  crouchWalk:  "crouch_walk.glb",
  layIdle:     "laying_Idle.glb",
  jump:        "Standing_Torch_Jump.glb",
  fall:        "sky_dive.glb",
  land:        "falling_to_landing.glb",
  shoot:       "shoot.glb",
  standShoot:  "stand_shooting.glb",
  reload:      "reload.glb",
  standReload: "stand_reload.glb",
  slide:       "slide.glb",

  // rifle set (used while the gun is in her hand). Change the names to your real files.
  rifleIdle:        "rifle_idle.glb",
  rifleWalk:        "rifle_walk.glb",
  rifleRun:         "rifle_run.glb",
  rifleJump:        "rifle_jump.glb",
  rifleStrafeLeft:  "rifle_strafe_left.glb",
  rifleStrafeRight: "rifle_strafe_right.glb"
};
// helper so main code can do: loader.load(animUrl("idle"))
export const animUrl = (key) => ANIM_DIR + ANIMS[key];

export const PLAYER_HEIGHT = 2.6;     // character height in map meters
export let WALK_SPEED = 4.2;          // meters per second
export let SPRINT_SPEED = 7;
export let CROUCH_SPEED = 1.2;
export let JUMP_SPEED = 15;
export let GRAVITY = 30;
export const CAM_DIST = 5;            // how far the camera sits behind the player
export const FACING_OFFSET = 0;       // if she walks backwards or sideways, try Math.PI or Math.PI / 2
export const MOVE_KNOB = true;        // set to false if main.js already moves the joystick knob
export let SLIDE_SPEED = 15;          // how hard she is pushed forward during a slide (meters/second)
export let SLIDE_TIME = 0.9;          // how long the slide lasts (seconds). Raise it for a longer slide
// camera height above the feet for each stance
export const CAM_HEIGHT = { stand: 2.2, crouch: 1.5, lay: 0.8 };

// ---- derived values (scale with the character) ----
export const K = PLAYER_HEIGHT / 3;
export const RADIUS = 0.3 * K;        // capsule width
export const STEP = 0.45 * K;         // highest step she can walk up
export const STANCE_HEIGHT = {
  stand: PLAYER_HEIGHT,
  crouch: PLAYER_HEIGHT * 0.62,
  lay: RADIUS * 2 + 0.02
};

// things she can interact with. "node" must match the object name in Blender exactly
export const INTERACT_RANGE = 1.8;     // how close she must be (meters)
export const INTERACTABLES = [
  { id: "bag", node: "pickup_bag", type: "pickup", label: "BAG" }
];

// ---- Dario's Gloo Wall ----
export const GLOO_WALL_URL = ASSET_BASE + "models/skills/gloo_wall.glb";   // upload your "gloo wall.glb" here (rename it to gloo_wall.glb, no space)
export const GLOO_WALL_HEIGHT = 3.2;       // wall height in meters (the model is scaled to this)
export const GLOO_WALL_DIST = 2.5;         // how far in front of Dario the wall appears (meters)
export const GLOO_WALL_LIFETIME = 30;      // seconds before a wall disappears (change GLOO_LIFE_MS on the server too)
export const GLOO_WALL_YAW_OFFSET = 0;     // if the wall faces the wrong way, try Math.PI / 2

// each location sets its own physics here (called by zones.js)
export function setPhysics(p) {
  GRAVITY = p.gravity;
  JUMP_SPEED = p.jump;
  WALK_SPEED = p.walk;
  SPRINT_SPEED = p.sprint;
  CROUCH_SPEED = p.crouch;
  SLIDE_SPEED = p.slide;
  SLIDE_TIME = p.slideTime;
}

// Downloads every file once (4 at a time) and reports progress 0..1.
// Files go through the service worker, so they get saved for next time.
export async function preloadAll(urls, onProgress, concurrency = 4) {
  const queue = urls.slice();
  const total = urls.length;
  let done = 0;
  async function worker() {
    while (queue.length) {
      const u = queue.shift();
      try { const r = await fetch(u); await r.arrayBuffer(); } catch (e) {}
      done++;
      if (onProgress) onProgress(done / total);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
}