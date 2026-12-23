// src/chunks.js
// Keeps ground tiles around the player on all 4 sides, and removes far ones.
// A tile's walkable floor is removed together with its visuals.
// startChunks() returns a function that stops it (used when she changes zone).

// ---- numbers you can change ----
const VIEW_RADIUS = 2;        // tiles kept around her: 3 means 7 x 7 tiles. Use 2 for weak phones
const TILES_PER_FRAME = 1;    // how many tiles to add per frame (lower = smoother on phones)
// --------------------------------

// scene: your scene
// firstTile: the ground tile of the zone (centered at 0,0), or null when the zone has no ground model
//   (Doom: the endless ground of game.js is the floor, and only tileFactory tiles are added on top)
// addColliderFn(meshes): makes the walkable collider, returns a handle
// removeColliderFn(handle): removes that collider
// getPos: returns where the player is (needs .x and .z)
// tileSize: size of one tile in meters
// tileFactory (optional): tileFactory(cx, cz, firstTile) returns { node, meshes } to build a special tile
//   (e.g. snow ground, meshes = its walkable floor), or null to use the normal copy of firstTile
export function startChunks(scene, firstTile, addColliderFn, removeColliderFn, getPos, tileSize, tileFactory) {
  const tiles = new Map();       // "cx,cz" -> { cx, cz, node }
  const colliders = new Map();   // "cx,cz" -> collider handle from physics
  const queued = new Set();
  const queue = [];
  const removeQueue = [];   // far tiles waiting to be removed
  const key = (cx, cz) => cx + "," + cz;

  // the original tile at 0,0 stays; its collider is made by whoever loaded the zone
  if (firstTile) tiles.set(key(0, 0), { cx: 0, cz: 0, node: null, keep: true });

  function makeTile(cx, cz) {
    const k = key(cx, cz);
    if (tiles.has(k)) return;

    // biome tile (snow ground)? the factory builds it and gives us its floor meshes
    const custom = tileFactory ? tileFactory(cx, cz, firstTile) : null;
    if (custom) {
      if (!colliders.has(k) && custom.meshes && custom.meshes.length) {
        const col = addColliderFn(custom.meshes);
        if (col) colliders.set(k, col);
      }
      tiles.set(k, { cx, cz, node: custom.node });
      return;
    }

    // no ground model and no special tile: nothing to build here (the endless ground is the floor).
    // We still remember the tile, so the factory is not asked about it again and again
    if (!firstTile) { tiles.set(k, { cx, cz, node: null }); return; }

    // copy the whole first tile (copies share the same mesh and texture, so it is cheap)
    const copy = firstTile.clone("tile_" + k, null);
    copy.position.x = cx * tileSize;
    copy.position.z = cz * tileSize;
    copy.computeWorldMatrix(true);

    const meshes = copy.getChildMeshes().filter(m => m.getTotalVertices() > 0);
    meshes.forEach(m => m.computeWorldMatrix(true));

    // make this tile's floor collider and remember it, so it can be removed later
    if (!colliders.has(k)) {
      const col = addColliderFn(meshes);
      if (col) colliders.set(k, col);
    }
    tiles.set(k, { cx, cz, node: copy });
  }

  // removes a tile's visuals and its floor collider together
  function removeTile(k, t) {
    if (t.node) t.node.dispose();
    tiles.delete(k);
    const col = colliders.get(k);
    if (col) {
      removeColliderFn(col);
      colliders.delete(k);
    }
  }

  let timer = 0;
  let lastCx = null, lastCz = null;

  const observer = scene.onBeforeRenderObservable.add(() => {
    // add a few waiting tiles every frame, so nothing freezes
    for (let n = 0; n < TILES_PER_FRAME && queue.length > 0; n++) {
      const t = queue.shift();
      queued.delete(key(t[0], t[1]));
      makeTile(t[0], t[1]);
    }

    const oldKey = removeQueue.pop();                 // at most one removal per frame
    const old = oldKey && tiles.get(oldKey);
    if (old && Math.max(Math.abs(old.cx - lastCx), Math.abs(old.cz - lastCz)) > VIEW_RADIUS + 1) removeTile(oldKey, old);

    timer += scene.getEngine().getDeltaTime() / 1000;
    if (timer < 0.25) return;   // check 4 times per second, not every frame
    timer = 0;

    const p = getPos();
    const cx = Math.round(p.x / tileSize);
    const cz = Math.round(p.z / tileSize);
    if (cx === lastCx && cz === lastCz) return;   // still on the same tile, nothing to do
    lastCx = cx;
    lastCz = cz;

    // 1) remove tiles that are too far away (visuals and floor together)
    for (const [k, t] of tiles) {
      if (t.keep) continue;   // never remove the original tile
      const far = Math.max(Math.abs(t.cx - cx), Math.abs(t.cz - cz));
      if (far > VIEW_RADIUS + 1) removeQueue.push(k);
    }

    // 1b) drop queued tiles she has already walked away from
    for (let i = queue.length - 1; i >= 0; i--) {
      const [qx, qz] = queue[i];
      if (Math.max(Math.abs(qx - cx), Math.abs(qz - cz)) > VIEW_RADIUS) {
        queued.delete(key(qx, qz));
        queue.splice(i, 1);
      }
    }

    // 2) queue the tiles she needs around her (all 4 sides)
    for (let dx = -VIEW_RADIUS; dx <= VIEW_RADIUS; dx++) {
      for (let dz = -VIEW_RADIUS; dz <= VIEW_RADIUS; dz++) {
        const k = key(cx + dx, cz + dz);
        if (!tiles.has(k) && !queued.has(k)) {
          queued.add(k);
          queue.push([cx + dx, cz + dz]);
        }
      }
    }

    // closest tiles first, so the ground under her appears before the far ground
    queue.sort((a, b) =>
      Math.max(Math.abs(a[0] - cx), Math.abs(a[1] - cz)) -
      Math.max(Math.abs(b[0] - cx), Math.abs(b[1] - cz))
    );
  });

  // stop: remove every copied tile and its floor (the original stays, zones.js hides it)
  return function stop() {
    scene.onBeforeRenderObservable.remove(observer);
    for (const t of tiles.values()) if (t.node) t.node.dispose();
    for (const col of colliders.values()) removeColliderFn(col);
    tiles.clear();
    colliders.clear();
    queue.length = 0;
    removeQueue.length = 0;
    queued.clear();
  };
}