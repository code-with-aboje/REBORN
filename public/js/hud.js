(function () {

  // ---------------------------------------------------------------
  //  GAME DATA  (put your own image paths in the "image" fields)
  //  e.g. image: "img/health_pack.png"   (leave "" to show the code)
  // ---------------------------------------------------------------
  const player = {
    name: null, level: 1, xp: 0,
    health: 70, maxHealth: 100, energy: 100, maxEnergy: 100,
    money: null, dc: null,
    strength: 70, speed: 85, defense: 50          // base stats, gear adds on top
  };

  // type: heal | energy | xp | key | misc
  // items are added by the game through HUD.addItem() when the player picks them up
  const items = [];
  const ITEM_LIMIT = 30;

  // rarity: COMMON | RARE | EPIC
  // weapons are added through HUD.setWeapons() or HUD.addItem-style calls later
  const weapons = [];
  const WEAPON_LIMIT = 12;

  // slot: armor | accessory   bonus: strength / speed / defense
  // gear is added through HUD.setGear() later
  const gear = [];

  const equipped = { weapon: null, armor: null, accessory: null };   // each holds a code

  const settings = { sound: true, music: 70, sfx: 80, vibration: true, graphics: "MEDIUM" };

  const SEGMENTS = 20;

  function buildBar(barId) {
    const bar = document.getElementById(barId);
    const fill = document.createElement("div");
    fill.className = "h-fill";
    bar.appendChild(fill);
  }

  // smooth fill: the bar width follows value / max
  function fillBar(barId, value, max) {
    const fill = document.getElementById(barId).firstElementChild;
    if (!fill) return;
    const pct = Math.max(0, Math.min(1, value / max)) * 100;
    fill.style.width = pct + "%";
  }

  function formatMoney(amount) {
    if (amount >= 1000000000) return (amount / 1000000000).toFixed(1) + "bn";
    if (amount >= 1000000) return (amount / 1000000).toFixed(1) + "m";
    if (amount >= 1000) return (amount / 1000).toFixed(1) + "k";
    return amount;
  }

  function updateHud() {
    // name and money are only written once you give them to HUD.setPlayer(), so main.js keeps control until then
    if (player.name) document.getElementById("playerName").textContent = player.name;   // the name on the player card
    if (player.money !== null) document.getElementById("money").textContent = formatMoney(player.money);
    if (player.dc !== null) document.getElementById("dcredits").textContent = formatMoney(player.dc);
    document.getElementById("playerLevel").textContent = "LV " + player.level;
    document.getElementById("healthNum").textContent = player.health;
    document.getElementById("energyNum").textContent = player.energy;

    fillBar("healthBar", player.health, player.maxHealth);
    const healFill = document.getElementById("healFill");   // green bar in the HEAL panel of the weapon card
    if (healFill) healFill.style.width = Math.max(0, Math.min(100, player.health / player.maxHealth * 100)) + "%";
    fillBar("energyBar", player.energy, player.maxEnergy);
    document.getElementById("healthBar").classList.toggle("h-low", player.health / player.maxHealth < 0.3);
    if (window.BloodScreen) window.BloodScreen.setHealth(player.health / player.maxHealth * 100);   // red screen edges when HP is low
  }

  buildBar("healthBar");
  buildBar("energyBar");
  updateHud();

  const toasts = document.getElementById("toasts");
  function showToast(text) {
    const toast = document.createElement("div");
    toast.className = "h-toast";
    toast.textContent = text;
    toasts.appendChild(toast);
    setTimeout(function () { toast.classList.add("h-hide"); }, 1800);
    setTimeout(function () { toast.remove(); }, 2300);
  }



  // ---------------------------------------------------------------
  //  helpers
  // ---------------------------------------------------------------
  const $ = function (id) { return document.getElementById(id); };
  function thumb(o) { return '<div class="h-thumb">' + (o.image ? '<img src="' + o.image + '" alt="">' : '<span class="h-ph">' + o.code + '</span>') + '</div>'; }
  function findIn(list, code) { for (let i = 0; i < list.length; i++) if (list[i].code === code) return list[i]; return null; }
  function equippedObj(slot) {
    const code = equipped[slot];
    if (!code) return null;
    return slot === "weapon" ? findIn(weapons, code) : findIn(gear, code);
  }
  function bonusOf(stat) {
    let total = 0;
    const w = equippedObj("weapon");
    if (stat === "strength" && w) total += w.damage;
    ["armor", "accessory"].forEach(function (s) {
      const g = equippedObj(s);
      if (g && g.bonus[stat]) total += g.bonus[stat];
    });
    return total;
  }
  // "RARE · DMG 40 · text", leaving out whatever a weapon does not have
  function weaponLine(o, first) {
    const parts = [];
    if (first) parts.push(first);
    if (o.rarity) parts.push(o.rarity);
    if (o.damage != null && o.damage !== "") parts.push("DMG " + o.damage);
    if (o.description) parts.push(o.description);
    return parts.join("  \u00B7  ");
  }
  function bonusText(b) {
    const out = [];
    const short = { strength: "STR", speed: "SPD", defense: "DEF" };
    for (const k in b) out.push("+" + b[k] + " " + short[k]);
    return out.join(" ");
  }

  // ---------------------------------------------------------------
  //  XP + level
  // ---------------------------------------------------------------
  const XP_SEGMENTS = 20;
  function xpNeeded(level) { return 100 + (level - 1) * 50; }
  function addXp(amount) {
    player.xp += amount;
    showToast("+" + amount + " XP");
    while (player.xp >= xpNeeded(player.level)) {
      player.xp -= xpNeeded(player.level);
      player.level++;
      player.maxHealth += 10;
      player.health = player.maxHealth;
      showToast("LEVEL UP! LV " + player.level);
    }
    updateHud();
    fillCharacterTab();
  }

  // ---------------------------------------------------------------
  //  overlay open / close / tabs
  // ---------------------------------------------------------------
  const orbScreen = $("orbScreen");
  const tabs = document.querySelectorAll(".h-tab");
  const panes = document.querySelectorAll(".h-pane");

  function renderAll() {
    renderItems(); renderWeapons(); renderEquip(); fillCharacterTab(); renderPreview();
  }
  function openOrb() { orbScreen.classList.add("h-open"); renderAll(); loadOwnedWeapons(false); }
  function closeOrb() { orbScreen.classList.remove("h-open"); }

  $("orb").onclick = openOrb;
  $("closeBtn").onclick = closeOrb;
  orbScreen.onclick = function (e) { if (e.target === orbScreen) closeOrb(); };

  tabs.forEach(function (tab) {
    tab.onclick = function () {
      tabs.forEach(function (t) { t.classList.remove("h-active"); });
      panes.forEach(function (p) { p.classList.remove("h-show"); });
      tab.classList.add("h-active");
      $(tab.dataset.pane).classList.add("h-show");
    };
  });

  // short screens: stretch the frame to fill instead of keeping 5:3
  const holo = $("holo");
  const shortScreen = window.matchMedia("(max-height: 500px)");
  function fitFrame() { holo.setAttribute("preserveAspectRatio", shortScreen.matches ? "none" : "xMidYMid meet"); }
  shortScreen.addEventListener("change", fitFrame);
  fitFrame();

  // ---------------------------------------------------------------
  //  selection + centre preview
  // ---------------------------------------------------------------
  let selected = { kind: null, code: null };

  function selectedObj() {
    if (selected.kind === "item") return findIn(items, selected.code);
    if (selected.kind === "weapon") return findIn(weapons, selected.code);
    if (selected.kind === "gear") return findIn(gear, selected.code);
    return null;
  }

  function renderPreview() {
    const o = selectedObj();
    const img = $("pvImg");
    if (!o) {
      img.innerHTML = '<span class="h-ph">&mdash;</span>';
      $("pvName").textContent = "NOTHING SELECTED";
      $("pvSub").textContent = "PICK AN ITEM OR WEAPON";
      return;
    }
    img.innerHTML = o.image ? '<img src="' + o.image + '" alt="">' : '<span class="h-ph">' + o.code + '</span>';
    $("pvName").textContent = o.name;
    if (selected.kind === "weapon") $("pvSub").textContent = weaponLine(o, "WEAPON");
    else if (selected.kind === "gear") $("pvSub").textContent = o.slot.toUpperCase() + " \u00B7 " + bonusText(o.bonus);
    else $("pvSub").textContent = "ITEM \u00B7 x" + o.amount;
  }

    function select(kind, code) {
    console.log("select:", kind, code);
    selected = { kind: kind, code: code };
    renderItems(); renderWeapons(); renderEquip(); renderPreview(); syncActionButtons();
  }


  function clearSelection() { selected = { kind: null, code: null }; }
  function syncActionButtons() {
    const o = selected.kind === "item" ? findIn(items, selected.code) : null;
    useBtn.disabled = !o;
    dropBtn.disabled = !o;
  }
  // ---------------------------------------------------------------
  //  ITEMS (left)
  // ---------------------------------------------------------------
  const itemGrid = $("itemGrid");
  const useBtn = $("useBtn");

  function renderItems() {
    const keep = itemGrid.scrollTop;
    itemGrid.innerHTML = "";
    items.forEach(function (it) {
      const card = document.createElement("div");
      card.className = "h-card" + (selected.kind === "item" && selected.code === it.code ? " h-selected" : "");
      card.innerHTML = thumb(it) + '<div class="h-nm">' + it.name + '</div><span class="h-amt">x' + it.amount + '</span>';
      card.onclick = function () { select("item", it.code); };
            card.onclick = function () { console.log("card tap", it.code); select("item", it.code); };
      itemGrid.appendChild(card);
    });
    itemGrid.scrollTop = keep;
    $("itemCount").textContent = "ITEMS  " + items.length + " / " + ITEM_LIMIT;

    const o = selected.kind === "item" ? findIn(items, selected.code) : null;
    $("detailName").textContent = o ? o.name : "SELECT AN ITEM";
    $("detailText").textContent = o ? o.description : "Tap an item to see what it does.";
    useBtn.disabled = !o;
    renderDrop();
  }

  useBtn.onclick = function () {
    const item = findIn(items, selected.code);
    if (!item) return;
    if (item.stack) {                                   // heal / grenade: game.js + the server handle it
      window.dispatchEvent(new CustomEvent("item-use", { detail: item.id }));
      if (item.id === "grenade") closeOrb();            // so the shoot button can throw it
      return;
    }
    if (item.type === "heal") {
      if (player.health >= player.maxHealth) { showToast("HEALTH IS FULL"); return; }
      player.health = Math.min(player.maxHealth, player.health + item.value);
      showToast("+" + item.value + " HP");
    } else if (item.type === "energy") {
      if (player.energy >= player.maxEnergy) { showToast("ENERGY IS FULL"); return; }
      player.energy = Math.min(player.maxEnergy, player.energy + item.value);
      showToast("+" + item.value + " EN");
    } else if (item.type === "xp") {
      addXp(item.value);
    } else {
      showToast("CAN'T USE THIS HERE");
      return;
    }
    emit("hud:use", { code: item.code, name: item.name, type: item.type, value: item.value });
    item.amount--;
    if (item.amount <= 0) {
      items.splice(items.indexOf(item), 1);
      clearSelection();
    }
    updateHud();
    renderItems(); renderPreview(); 
  };

    const dropBtn = $("dropBtn");
  function renderDrop() {
    const o = selected.kind === "item" ? findIn(items, selected.code) : null;
    dropBtn.disabled = !o;
    syncDropQty(o);
  }
  // how many to drop from a stack (grenades / heal packs):  [-] 1 [+]  DROP
  let dropQty = 1, dropQtyFor = null;
  const qtyBox = document.createElement("span");
  qtyBox.style.cssText = "display:none;align-items:center;gap:6px;margin-right:6px";
  const qMinus = document.createElement("button"), qPlus = document.createElement("button"), qNum = document.createElement("b");
  [qMinus, qPlus].forEach(function (b) { b.type = "button"; b.className = "h-action-btn"; b.style.minWidth = "34px"; });
  qMinus.textContent = "\u2212"; qPlus.textContent = "+"; qNum.textContent = "1";
  qNum.style.cssText = "min-width:22px;text-align:center";
  qtyBox.append(qMinus, qNum, qPlus);
  dropBtn.parentNode.insertBefore(qtyBox, dropBtn);
  qMinus.onclick = function () { dropQty = Math.max(1, dropQty - 1); const o = findIn(items, selected.code); syncDropQty(o); };
  qPlus.onclick = function () { dropQty += 1; const o = findIn(items, selected.code); syncDropQty(o); };
  function syncDropQty(o) {
    qtyBox.style.display = (o && o.amount > 1) ? "inline-flex" : "none";
    if (!o) { dropQtyFor = null; return; }
    if (dropQtyFor !== o.code) { dropQtyFor = o.code; dropQty = 1; }
    dropQty = Math.max(1, Math.min(o.amount, dropQty));
    qNum.textContent = dropQty;
  }

  dropBtn.onclick = function () {
    const item = findIn(items, selected.code);
    if (!item) return;
    if (item.stack) {                                   // drop only the number picked, never the whole pack
      const n = Math.max(1, Math.min(item.amount, dropQty));
      emit("hud:drop", { code: item.code, id: item.id, amount: n });
      window.dispatchEvent(new CustomEvent("item-drop", { detail: { id: item.id, amount: n } }));
      return;                                           // the server sends the new counts back
    }
    emit("hud:drop", { code: item.code });
    items.splice(items.indexOf(item), 1);
    clearSelection();
    renderItems(); renderPreview(); renderDrop();    
  };

  
  // ---------------------------------------------------------------
  //  WEAPONS (right)
  // ---------------------------------------------------------------
  const weaponGrid = $("weaponGrid");
  const equipBtn = $("equipBtn");

  function renderWeapons() {
    const keep = weaponGrid.scrollTop;
    weaponGrid.innerHTML = "";
    weapons.forEach(function (w) {
      const card = document.createElement("div");
      card.className = "h-card" + (selected.kind === "weapon" && selected.code === w.code ? " h-selected" : "");
      card.dataset.r = w.rarity || "COMMON";
      card.innerHTML = thumb(w) + '<div class="h-nm">' + w.name + '</div>' +
                       (equipped.weapon === w.code ? '<span class="h-eq-badge">E</span>' : '');
      card.onclick = function () { select("weapon", w.code); };
      weaponGrid.appendChild(card);
    });
    weaponGrid.scrollTop = keep;
    $("weaponCount").textContent = weapons.length + " / " + WEAPON_LIMIT;

    const o = selected.kind === "weapon" ? findIn(weapons, selected.code) : null;
    $("wName").textContent = o ? o.name : "SELECT A WEAPON";
    $("wText").textContent = o ? weaponLine(o, "") : "Tap a weapon to preview it in the circle.";
    equipBtn.disabled = !o;
    equipBtn.textContent = o && equipped.weapon === o.code ? "UNEQUIP" : "EQUIP";
  }

  equipBtn.onclick = function () {
    const w = findIn(weapons, selected.code);
    if (!w) return;
    if (equipped.weapon === w.code) { equipped.weapon = null; showToast("UNEQUIPPED " + w.name); }
    else { equipped.weapon = w.code; showToast("EQUIPPED " + w.name); }
    emit("hud:equip", { slot: "weapon", code: equipped.weapon });
    renderWeapons(); renderEquip(); fillCharacterTab();
  };

  // ---------------------------------------------------------------
  //  EQUIPMENT tab
  // ---------------------------------------------------------------
  function renderEquip() {
    const row = $("slotsRow");
    if (!row) return;                       // the EQUIP tab was removed from the menu
    row.innerHTML = "";
    ["weapon", "armor", "accessory"].forEach(function (slot) {
      const o = equippedObj(slot);
      const el = document.createElement("div");
      el.className = "h-eslot" + (o ? " h-filled" : "");
      el.innerHTML = '<span class="h-eslot-label">' + slot.toUpperCase() + '</span>' +
                     (o ? thumb(o) + '<div class="h-nm">' + o.name + '</div>' : '<div class="h-thumb"><span class="h-ph" style="opacity:.3">+</span></div><div class="h-nm" style="color:#9a96aa">EMPTY</div>');
      el.onclick = function () {
        if (!o) return;
        equipped[slot] = null;
        emit("hud:equip", { slot: slot, code: null });
        showToast("UNEQUIPPED " + o.name);
        renderWeapons(); renderEquip(); fillCharacterTab();
      };
      row.appendChild(el);
    });

    const grid = $("gearGrid");
    const keep = grid.scrollTop;
    grid.innerHTML = "";
    gear.forEach(function (g) {
      const card = document.createElement("div");
      card.className = "h-card" + (selected.kind === "gear" && selected.code === g.code ? " h-selected" : "");
      card.innerHTML = thumb(g) + '<div class="h-nm">' + g.name + '</div><div class="h-bonus">' + bonusText(g.bonus) + '</div>' +
                       (equipped[g.slot] === g.code ? '<span class="h-eq-badge">E</span>' : '');
      card.onclick = function () {
        selected = { kind: "gear", code: g.code };
        equipped[g.slot] = equipped[g.slot] === g.code ? null : g.code;
        emit("hud:equip", { slot: g.slot, code: equipped[g.slot] });
        renderWeapons(); renderEquip(); fillCharacterTab(); renderPreview();
      };
      grid.appendChild(card);
    });
    grid.scrollTop = keep;
  }

  // ---------------------------------------------------------------
  //  CHARACTER tab
  // ---------------------------------------------------------------
  const xpBar = $("xpBar");
  for (let i = 0; i < XP_SEGMENTS; i++) xpBar.appendChild(document.createElement("span"));

  function fillCharacterTab() {
    $("charTitle").textContent = player.name || $("playerName").textContent;

    const need = xpNeeded(player.level);
    $("xpLevel").textContent = "LV " + player.level;
    $("xpNum").textContent = player.xp + " / " + need + " XP";
    $("xpNext").textContent = (need - player.xp) + " XP TO LEVEL " + (player.level + 1);
    const lit = Math.round((player.xp / need) * XP_SEGMENTS);
    for (let i = 0; i < xpBar.children.length; i++) xpBar.children[i].classList.toggle("h-on", i < lit);

    [["Strength", "strength"], ["Speed", "speed"], ["Defense", "defense"]].forEach(function (s) {
      const base = player[s[1]], extra = bonusOf(s[1]);
      $("stat" + s[0]).style.width = Math.min(100, base + extra) + "%";
      $("val" + s[0]).innerHTML = base + (extra ? ' <b>+' + extra + '</b>' : "");
    });
  }

  // ---------------------------------------------------------------
  //  SETTINGS tab
  // ---------------------------------------------------------------
  function refreshSettings() {
    $("soundBtn").textContent = settings.sound ? "ON" : "OFF";
    $("musicRow").classList.toggle("h-off", !settings.sound);
    $("sfxRow").classList.toggle("h-off", !settings.sound);
    $("vibeBtn").textContent = settings.vibration ? "ON" : "OFF";
    $("gfxBtn").textContent = settings.graphics;
  }
  $("soundBtn").onclick = function () { settings.sound = !settings.sound; refreshSettings(); emit("hud:setting", { key: "sound", value: settings.sound }); };
  $("vibeBtn").onclick = function () {
    settings.vibration = !settings.vibration;
    if (settings.vibration && navigator.vibrate) navigator.vibrate(30);
    refreshSettings(); emit("hud:setting", { key: "vibration", value: settings.vibration });
  };
  $("gfxBtn").onclick = function () {
    const order = ["LOW", "MEDIUM", "HIGH"];
    settings.graphics = order[(order.indexOf(settings.graphics) + 1) % order.length];
    refreshSettings(); emit("hud:setting", { key: "graphics", value: settings.graphics });
  };
  $("musicVol").oninput = function () { settings.music = +this.value; $("musicVal").textContent = this.value; emit("hud:setting", { key: "music", value: settings.music }); };
  $("sfxVol").oninput = function () { settings.sfx = +this.value; $("sfxVal").textContent = this.value; emit("hud:setting", { key: "sfx", value: settings.sfx }); };
  refreshSettings();

  // ---------------------------------------------------------------
  //  extras: events, keyboard, and the HUD object main.js can call
  // ---------------------------------------------------------------
  function emit(name, detail) { document.dispatchEvent(new CustomEvent(name, { detail: detail })); }

  // taps inside the menu should not reach the game underneath
  ["pointerdown", "touchstart", "touchmove"].forEach(function (ev) {
    orbScreen.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeOrb(); });

  // ---- weapons the player owns: the same table the profile reads (owned_weapons) ----
  const R2 = window.ASSET_BASE || "https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev/";
  function assetUrl(p) {
    if (!p) return "";
    return /^(https?:|data:|blob:|\/\/)/i.test(p) ? p : R2.replace(/\/+$/, "") + "/" + String(p).replace(/^\/+/, "");
  }
  const WTYPE = { ar: "ASSAULT RIFLE", smg: "SMG", lmg: "LMG", sniper: "SNIPER RIFLE", shotgun: "SHOTGUN", pistol: "PISTOL" };
  let wLoading = false, wAt = 0;
  async function loadOwnedWeapons(force) {
    const sb = window.sb;
    if (!sb || wLoading) return;
    if (!force && Date.now() - wAt < 15000) return;
    wLoading = true; wAt = Date.now();
    try {
      const ses = await sb.auth.getSession();
      if (!(ses && ses.data && ses.data.session)) return;
      const r = await sb.from("owned_weapons").select("weapon_id, name, color, image_url, weapon_type").order("name");
      if (r.error || !r.data) return;
      replaceList(weapons, r.data.map(function (w) {
        return { code: String(w.weapon_id), name: w.name || "WEAPON", rarity: "", damage: null,
                 description: WTYPE[w.weapon_type] || String(w.weapon_type || "").toUpperCase(), image: assetUrl(w.image_url) };
      }));
    } catch (e) {} finally { wLoading = false; }
  }
  window.addEventListener("profile-ready", function () { loadOwnedWeapons(true); });

  // ---- bought packs (heal / grenade): the server keeps the counts, game.js calls setItemCount ----
  const STACKS = {
    heal:    { code: "HEAL",    name: "HEALTH PACK", description: "Restores HP. Drop some on the ground for a teammate.", image: "" },
    grenade: { code: "GRENADE", name: "GRENADE",     description: "Select it, then use the shoot button to throw. Drop some for a teammate.", image: "images/icons/hud_grenade.png" }
  };
  function setStack(id, n) {
    const d = STACKS[id];
    if (!d) return;
    n = Math.max(0, Math.floor(Number(n) || 0));
    const have = findIn(items, d.code);
    if (n <= 0) {
      if (have) { items.splice(items.indexOf(have), 1); if (selected.kind === "item" && selected.code === d.code) clearSelection(); }
    } else if (have) have.amount = n;
    else items.push(Object.assign({ amount: n, type: "misc", value: 0, stack: true, id: id }, d));
    renderAll();
  }

  function replaceList(list, next) {
    list.length = 0;
    next.forEach(function (x) { list.push(x); });
    if (selected.kind && !selectedObj()) clearSelection();
    renderAll();
  }

  window.HUD = {
    open: openOrb,
    close: closeOrb,
    toast: showToast,
    addXp: addXp,
    settings: settings,
    // HUD.setPlayer({ name, money, level, xp, health, maxHealth, energy, maxEnergy, strength, speed, defense })
    setPlayer: function (o) { Object.assign(player, o); updateHud(); fillCharacterTab(); },
    // HUD.setLocation("EARTH \u00B7 RIVER VILLAGE", "OBJECTIVE: FIND THE SIGNAL")
    setLocation: function (name, objective) {
      if (name != null) document.getElementById("locationName").textContent = name;
      if (objective != null) document.getElementById("objective").textContent = objective;
    },
    setItems: function (list) { replaceList(items, list); },
    setWeapons: function (list) { replaceList(weapons, list); },
    setGear: function (list) { replaceList(gear, list); },
    setStack: setStack,
    // HUD.setStackImage("grenade", url): the picture on the pack's card in the ITEMS tab
    setStackImage: function (id, url) {
      const d = STACKS[id];
      if (!d || !url) return;
      d.image = url;
      const have = findIn(items, d.code);
      if (have) have.image = url;
      renderAll();
    },
    loadWeapons: function () { loadOwnedWeapons(true); },
    addItem: function (item) {
      const have = findIn(items, item.code);
      if (have) have.amount += item.amount || 1;
      else items.push(Object.assign({ amount: 1, image: "", type: "misc", value: 0, description: "" }, item));
      renderAll();
    },
    equip: function (slot, code) { equipped[slot] = code; renderAll(); },
    getPlayer: function () { return player; }
  };

})();


// COMPASS: builds the number strip (every 15°) and exposes window.setCompass(deg)
(function () {
  const track = document.getElementById('compassTrack');
  if (!track) return;
  const STEP = 15, W = 48, PER = 360 / STEP;          // 24 labels per lap, 48px each
  const NAMES = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };

  let html = '';
  for (let lap = 0; lap < 3; lap++) {                  // 3 laps so it wraps smoothly past 0/360
    for (let d = 0; d < 360; d += STEP) {
      html += NAMES[d] ? `<span class="cardinal">${NAMES[d]}</span>` : `<span>${d}</span>`;
    }
  }
  track.innerHTML = html;

  let last = -1;
  window.setCompass = function (deg) {
    deg = ((deg % 360) + 360) % 360;
    const r = Math.round(deg);
    if (r === last) return;                            // skip when nothing changed
    last = r;
    const x = (PER + deg / STEP) * W + W / 2;          // centre of the current heading in the middle lap
    track.style.transform = `translateX(${-x}px)`;
    const readout = document.getElementById('compassDeg');
    if (readout) readout.textContent = r;
  };
  window.setCompass(0);
})();

// WEAPON BAR: [GUN | HAND] and [GRENADE | HEAL]
//   tap GUN or HAND  -> "weapon-select" event ("primary" or "hand"), game.js equips / puts the gun away
//   tap an item      -> "item-use" event ("heal" or "grenade")
//   setAmmo(slot, magazine, reserve) updates the gun numbers
//   setItemCount(id, n) updates the little number on top of an item
//   setWeaponTab(slot) lights up the selected weapon slot
//   setGunImage(url) shows another gun picture in the GUN panel
(function () {
  const editing = () => document.body.classList.contains('hud-editing');
  const tabs = document.querySelectorAll('.wtab');
  tabs.forEach(t => t.addEventListener('pointerdown', e => {
    if (editing()) return;
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('weapon-select', { detail: t.dataset.slot }));
  }));
  document.querySelectorAll('.itab').forEach(t => t.addEventListener('pointerdown', e => {
    if (editing()) return;
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('item-use', { detail: t.dataset.item }));
  }));

  window.setWeaponTab = function (slot) {
    tabs.forEach(x => x.classList.toggle('on', x.dataset.slot === slot));
  };

  window.setAmmo = function (slot, mag, reserve) {
    if (slot !== 'primary') return;
    const a = document.getElementById('ammoPrimary');
    const r = document.getElementById('reservePrimary');
    if (a) a.textContent = mag;
    if (r) r.textContent = reserve;
  };

  window.setGunImage = function (url) {          // show another gun picture in the GUN panel
    const g = document.getElementById('gunImage');
    if (g) g.src = url;
  };

  window.setItemCount = function (id, n) {
    const S = id.charAt(0).toUpperCase() + id.slice(1);
    const el = document.getElementById('count' + S);
    const tab = document.getElementById('itab' + S);
    if (el) el.textContent = n;
    if (tab) tab.classList.toggle('empty', n <= 0);
    if (window.HUD && window.HUD.setStack) window.HUD.setStack(id, n);   // and the ITEMS tab in the menu
  };
})();

// INTERACT ORB: replaces the old "PICK ..." button (#btnPick keeps its place, it just becomes a round orb).
//   InteractOrb.set(key, ["pickup", "open", "place", "push"])   shows those buttons, [] hides the orb
//   a tap fires window event "interact-action" with detail { action, key }
//   the orb keeps one size for up to 4 buttons and only grows outward when you add a 5th, 6th...
//   to add a new action: add one line to ACTIONS below
(function () {
  const ACTIONS = {
    pickup: "PICK UP",
    open:   "OPEN",
    place:  "PLACE",
    push:   "PUSH"
  };
  const BTN = 34, GAP = 4, PAD = 5, BASE_COUNT = 4;   // button size, space between, edge padding (px). Raise BTN for bigger buttons

  const css = document.createElement("style");
  css.textContent =
    "#btnPick.io-orb{border-radius:50%;padding:0;box-sizing:border-box;touch-action:none;" +
      "background:radial-gradient(circle at 35% 30%,rgba(120,200,255,.28),rgba(10,18,32,.78) 70%);" +
      "border:1.5px solid rgba(140,210,255,.55);box-shadow:0 0 14px rgba(80,170,255,.35),inset 0 0 12px rgba(120,200,255,.2);" +
      "transition:width .18s ease,height .18s ease}" +
    "#btnPick .io-ring{position:relative;width:100%;height:100%}" +
    "#btnPick .io-btn{position:absolute;width:" + BTN + "px;height:" + BTN + "px;margin:-" + (BTN / 2) + "px 0 0 -" + (BTN / 2) + "px;" +
      "border-radius:50%;border:1.5px solid rgba(160,220,255,.7);background:rgba(20,40,70,.85);color:#dff3ff;" +
      "font:800 8px/1.05 system-ui,sans-serif;letter-spacing:.3px;display:grid;place-items:center;padding:0;text-align:center;cursor:pointer}" +
    "#btnPick .io-btn:active{transform:scale(.92);background:rgba(60,140,220,.9)}";
  document.head.appendChild(css);

  // distance from the centre so n round buttons sit side by side on a ring without touching
  function ringRadius(n) {
    if (n <= 1) return 0;
    return (BTN + GAP) / (2 * Math.sin(Math.PI / n));
  }

  let shownKey = null;
  window.InteractOrb = {
    set: function (key, actions) {
      if (key === shownKey) return;                       // only touch the page when something changed
      shownKey = key;
      const orb = document.getElementById("btnPick");
      if (!orb) return;
      actions = (actions || []).filter(function (a) { return ACTIONS[a]; });
      if (!actions.length) { orb.style.display = "none"; orb.innerHTML = ""; return; }

      const n = actions.length;
      const R = Math.max(ringRadius(BASE_COUNT), ringRadius(n));   // fixed up to 4 buttons, bigger after that
      const D = Math.round(2 * (R + BTN / 2 + PAD));
      orb.className = "act io-orb";
      orb.style.display = "block";
      orb.style.width = D + "px";
      orb.style.height = D + "px";
      orb.textContent = "";
      const ring = document.createElement("div");
      ring.className = "io-ring";
      actions.forEach(function (a, i) {
        const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
        const r = n === 1 ? 0 : (n === 2 ? Math.max(R * 0.7, (BTN + GAP) / 2) : R);   // n = 2: tighter so it still looks like an orb
        const b = document.createElement("button");
        b.type = "button";
        b.className = "io-btn";
        b.textContent = ACTIONS[a];
        b.style.left = "calc(50% + " + (Math.cos(ang) * r).toFixed(1) + "px)";
        b.style.top = "calc(50% + " + (Math.sin(ang) * r).toFixed(1) + "px)";
        b.addEventListener("pointerdown", function (e) {
          e.preventDefault(); e.stopPropagation();
          if (document.body.classList.contains("hud-editing")) return;
          window.dispatchEvent(new CustomEvent("interact-action", { detail: { action: a, key: shownKey } }));
        });
        ring.appendChild(b);
      });
      ring.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
      orb.appendChild(ring);
    }
  };
})();