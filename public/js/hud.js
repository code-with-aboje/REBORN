(function () {

  // ---------------------------------------------------------------
  //  GAME DATA  (put your own image paths in the "image" fields)
  //  e.g. image: "img/health_pack.png"   (leave "" to show the code)
  // ---------------------------------------------------------------
  const player = {
    name: null, level: 1, rp: 0, kills: 0,   // the SERVER owns these (rank: see server/ranks.js)
    health: 200, maxHealth: 200,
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

  // ---------------------------------------------------------------
  //  RANK (RP). The server awards RP and kills, the HUD only shows them.
  //  This is a copy of RANKS + rankOf() from profile.html: if you change the numbers there
  //  (and APEX_RP in server/ranks.js) change them here too.
  //  8 ranks x 3 divisions. Apex needs the RP AND 1,000,000 kills, its 3 divisions come from kills.
  // ---------------------------------------------------------------
  const APEX_KILLS = [1000000, 1250000, 1500000];
  const RANKS = [
    { n: "Bronze", at: 0 }, { n: "Silver", at: 300 }, { n: "Gold", at: 750 }, { n: "Platinum", at: 1350 },
    { n: "Emerald", at: 2100 }, { n: "Diamond", at: 3000 }, { n: "Mythic", at: 4200 }, { n: "Apex", at: 5700 }
  ];
  function rankOf(rp, kills) {
    rp = Math.max(0, Number(rp) || 0); kills = Math.max(0, Number(kills) || 0);
    const last = RANKS.length - 1;
    let i = 0;
    for (let k = 0; k < last; k++) if (rp >= RANKS[k].at) i = k;
    if (rp >= RANKS[last].at && kills >= APEX_KILLS[0]) {                    // APEX: RP + 1M kills
      const a = kills >= APEX_KILLS[2] ? 2 : kills >= APEX_KILLS[1] ? 1 : 0, nk = APEX_KILLS[a + 1];
      return { label: "APEX " + (a + 1), pct: nk ? (kills - APEX_KILLS[a]) / (nk - APEX_KILLS[a]) : 1,
               num: nk ? kills.toLocaleString() + " / " + nk.toLocaleString() + " KILLS" : kills.toLocaleString() + " KILLS",
               next: nk ? (nk - kills).toLocaleString() + " KILLS TO APEX " + (a + 2) : "HIGHEST RANK REACHED" };
    }
    const t = RANKS[i], nx = RANKS[i + 1], span = nx.at - t.at;
    const into = Math.min(rp - t.at, span - 1);                              // held below the next rank
    const dSpan = span / 3, d = Math.min(2, Math.floor(into / dSpan));
    const nextAt = d < 2 ? Math.round(t.at + (d + 1) * dSpan) : nx.at;
    const nextName = d < 2 ? t.n.toUpperCase() + " " + (d + 2) : nx.n.toUpperCase() + (nx.n === "Apex" ? "" : " 1");
    const gated = nx.n === "Apex" && rp >= nx.at - 1 && kills < APEX_KILLS[0];   // Mythic 3: only the kills are missing
    return { label: t.n.toUpperCase() + " " + (d + 1), pct: (into - d * dSpan) / dSpan,
             num: rp + " / " + nextAt + " RP",
             next: gated ? kills.toLocaleString() + " / " + APEX_KILLS[0].toLocaleString() + " KILLS FOR APEX"
                         : (nextAt - rp) + " RP TO " + nextName };
  }
  const RANK_SEGMENTS = 20;
  // kept so old calls (HUD.addXp, "xp" items) don't crash. XP no longer exists, the server awards RP.
  function addXp() {}

  function updateHud() {
    // name and money are only written once you give them to HUD.setPlayer(), so main.js keeps control until then
    if (player.name) document.getElementById("playerName").textContent = player.name;   // the name on the player card
    if (player.money !== null) document.getElementById("money").textContent = formatMoney(player.money);
    if (player.dc !== null) document.getElementById("dcredits").textContent = formatMoney(player.dc);
    document.getElementById("playerLevel").textContent = "LV " + player.level + " \u00B7 " + rankOf(player.rp, player.kills).label;
    document.getElementById("healthNum").textContent = player.health;

    fillBar("healthBar", player.health, player.maxHealth);
    const healFill = document.getElementById("healFill");   // green bar in the HEAL panel of the weapon card
    if (healFill) healFill.style.width = Math.max(0, Math.min(100, player.health / player.maxHealth * 100)) + "%";
    document.getElementById("healthBar").classList.toggle("h-low", player.health / player.maxHealth < 0.3);
    if (window.BloodScreen) window.BloodScreen.setHealth(player.health / player.maxHealth * 100);   // red screen edges when HP is low
  }

  buildBar("healthBar");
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
  //  overlay open / close / tabs
  // ---------------------------------------------------------------
  const orbScreen = $("orbScreen");
  const tabs = document.querySelectorAll(".h-tab");
  const panes = document.querySelectorAll(".h-pane");

  function renderAll() {
    renderBag(); renderWeapons(); renderEquip(); fillCharacterTab(); renderPreview();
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
      $("pvSub").textContent = "PICK A WEAPON";
      return;
    }
    img.innerHTML = o.image ? '<img src="' + o.image + '" alt="">' : '<span class="h-ph">' + o.code + '</span>';
    $("pvName").textContent = o.name;
    if (selected.kind === "weapon") $("pvSub").textContent = weaponLine(o, "WEAPON");
    else if (selected.kind === "gear") $("pvSub").textContent = o.slot.toUpperCase() + " \u00B7 " + bonusText(o.bonus);
    else $("pvSub").textContent = "ITEM \u00B7 x" + o.amount;
  }

  function select(kind, code) {
    selected = { kind: kind, code: code };
    renderWeapons(); renderEquip(); renderPreview();
  }


  function clearSelection() { selected = { kind: null, code: null }; }
  // ---------------------------------------------------------------
  //  BAG CARD: opened by the bag button next to the portal button.
  //  Shows the packs, how many to drop, and the USE / DROP buttons.
  // ---------------------------------------------------------------
  const bagCss = document.createElement("style");
  bagCss.textContent = `
#bagScreen{position:fixed;inset:0;display:none;align-items:center;justify-content:center;box-sizing:border-box;
  padding:max(8px,env(safe-area-inset-top)) max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));
  background:radial-gradient(ellipse at center,rgba(20,12,4,.6),rgba(0,0,0,.9));backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);
  font-family:Orbitron,system-ui,sans-serif;pointer-events:auto}
#bagScreen.bg-open{display:flex}
#bagCard{--ac:#f5a623;--cut:14px;position:relative;width:min(100%,640px);max-height:100%;display:flex;flex-direction:column;box-sizing:border-box;color:#fff;
  background:var(--ac);padding:1px;
  clip-path:polygon(var(--cut) 0,100% 0,100% calc(100% - var(--cut)),calc(100% - var(--cut)) 100%,0 100%,0 var(--cut))}
#bagInner{display:flex;flex-direction:column;min-height:0;max-height:calc(100vh - 20px);overflow:hidden;
  background:repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 1px,transparent 1px 3px),radial-gradient(circle at 0 0,rgba(245,166,35,.16),transparent 60%),linear-gradient(160deg,#16161a,#08080a 70%);
  clip-path:polygon(var(--cut) 0,100% 0,100% calc(100% - var(--cut)),calc(100% - var(--cut)) 100%,0 100%,0 var(--cut))}
#bagScreen .bg-head{display:flex;align-items:center;gap:10px;padding:8px 12px 8px 22px;border-bottom:1px solid rgba(245,166,35,.25);flex:0 0 auto;
  background:linear-gradient(90deg,rgba(245,166,35,.16),transparent)}
#bagScreen .bg-title{flex:1;font-weight:900;font-size:14px;letter-spacing:3px;color:#f5a623;text-shadow:0 0 8px rgba(245,166,35,.7)}
#bagScreen .bg-count{font-size:11px;letter-spacing:2px;opacity:.75}
#bagClose{flex:0 0 auto;width:34px;height:34px;padding:0;border:0;color:#000;background:linear-gradient(180deg,#ffc14d,#f5a623);font-size:22px;font-weight:900;line-height:1;cursor:pointer;
  clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%)}
#bagScreen .bg-body{display:flex;gap:12px;padding:12px 16px 14px 22px;flex:1 1 auto;min-height:0;overflow:hidden}
#bagScreen .bg-list{flex:1 1 52%;min-width:0;display:flex;flex-direction:column;gap:8px;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y}
#bagScreen .bg-side{flex:1 1 48%;min-width:0;display:flex;flex-direction:column;gap:10px;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y}
#bagScreen .bg-row{flex:0 0 auto;display:flex;align-items:center;gap:10px;min-height:56px;padding:6px 12px;box-sizing:border-box;cursor:pointer;
  border-left:3px solid rgba(245,166,35,.35);background:rgba(255,255,255,.04);transition:background .15s,border-color .15s}
#bagScreen .bg-row.bg-on{border-left-color:#f5a623;background:linear-gradient(90deg,rgba(245,166,35,.25),rgba(245,166,35,.04));box-shadow:0 0 12px rgba(245,166,35,.2)}
#bagScreen .bg-th{flex:0 0 42px;width:42px;height:42px;display:grid;place-items:center;background:rgba(0,0,0,.45);overflow:hidden;font-size:8px;letter-spacing:1px;
  clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%)}
#bagScreen .bg-th img{max-width:75%;max-height:75%;object-fit:contain}
#bagScreen .bg-nm{flex:1;min-width:0;font-weight:700;font-size:12px;letter-spacing:1px}
#bagScreen .bg-x{font-weight:900;font-size:16px;color:#f5a623}
#bagScreen .bg-empty{padding:16px 8px;text-align:center;font-size:11px;line-height:1.7;opacity:.7;letter-spacing:1px}
#bagScreen .bg-info{padding:10px 12px;background:rgba(255,255,255,.04);border-left:3px solid #f5a623;font-family:system-ui,"Segoe UI",sans-serif}
#bagScreen .bg-iname{font-family:Orbitron,system-ui,sans-serif;font-weight:900;font-size:12px;letter-spacing:1.5px;margin-bottom:4px}
#bagScreen .bg-itext{font-size:12px;line-height:1.45;color:#e6e6ea}
#bagScreen .bg-qty{display:flex;align-items:center;gap:8px}
#bagScreen .bg-qty-l{flex:1;font-size:10px;letter-spacing:1.5px;opacity:.75}
#bagScreen .bg-q{width:34px;height:34px;padding:0;border:1px solid rgba(245,166,35,.6);background:rgba(245,166,35,.1);color:#f5a623;font-size:18px;font-weight:900;line-height:1;cursor:pointer;
  clip-path:polygon(6px 0,100% 0,calc(100% - 6px) 100%,0 100%)}
#bagScreen .bg-q.bg-max{width:auto;padding:0 12px;font-size:10px;letter-spacing:1px;font-family:inherit}
#bagScreen .bg-qn{min-width:28px;text-align:center;font-weight:900;font-size:16px}
#bagScreen .bg-acts{display:flex;gap:10px;margin-top:auto}
#bagScreen .bg-act{flex:1;min-height:42px;padding:0 8px;border:0;font-weight:900;font-size:12px;letter-spacing:3px;cursor:pointer;font-family:inherit;
  clip-path:polygon(10px 0,100% 0,calc(100% - 10px) 100%,0 100%);transition:filter .15s}
#bagScreen .bg-use{background:linear-gradient(180deg,#ffc14d,#f5a623);color:#000}
#bagScreen .bg-drop{background:linear-gradient(180deg,#444,#222);color:#f5a623;box-shadow:inset 0 0 0 1px #f5a623}
#bagScreen button:disabled{opacity:.35;cursor:default;filter:grayscale(.6)}
#bagScreen .bg-act:not(:disabled):hover{filter:brightness(1.15)}
#bagScreen .bg-act:not(:disabled):active,#bagScreen .bg-q:not(:disabled):active{transform:scale(.96)}
@media (max-width:560px){
  #bagScreen .bg-body{flex-direction:column;overflow-y:auto}
  #bagScreen .bg-list,#bagScreen .bg-side{flex:0 0 auto;overflow:visible}
}
@media (max-height:420px){
  #bagScreen .bg-head{padding-top:4px;padding-bottom:4px}
  #bagScreen .bg-body{padding-top:8px;padding-bottom:8px;gap:10px}
  #bagScreen .bg-row{min-height:46px}
  #bagScreen .bg-act{min-height:36px}
}
`;
  document.head.appendChild(bagCss);

  const bagScreen = document.createElement("div");
  bagScreen.id = "bagScreen";
  bagScreen.innerHTML =
    '<div id="bagCard" role="dialog" aria-label="items"><div id="bagInner">' +
      '<div class="bg-head"><span class="bg-title">ITEMS</span><span class="bg-count" id="bagCount">0 / 30</span>' +
        '<button type="button" id="bagClose" aria-label="close">&times;</button></div>' +
      '<div class="bg-body">' +
        '<div class="bg-list" id="bagList"></div>' +
        '<div class="bg-side">' +
          '<div class="bg-info"><div class="bg-iname" id="bagName">SELECT AN ITEM</div><div class="bg-itext" id="bagText">Tap an item to see what it does.</div></div>' +
          '<div class="bg-qty" id="bagQty"><span class="bg-qty-l">AMOUNT TO DROP</span>' +
            '<button type="button" class="bg-q" id="bagMinus" aria-label="less">&minus;</button><b class="bg-qn" id="bagQn">1</b>' +
            '<button type="button" class="bg-q" id="bagPlus" aria-label="more">+</button>' +
            '<button type="button" class="bg-q bg-max" id="bagMax">MAX</button></div>' +
          '<div class="bg-acts"><button type="button" class="bg-act bg-use" id="bagUse" disabled>USE</button>' +
            '<button type="button" class="bg-act bg-drop" id="bagDrop" disabled>DROP</button></div>' +
        '</div>' +
      '</div>' +
    '</div></div>';
  orbScreen.parentNode.appendChild(bagScreen);
  bagScreen.style.zIndex = String((parseInt(getComputedStyle(orbScreen).zIndex, 10) || 50) + 1);   // same layer as the menu, on top of it

  let bagSel = null;          // code of the selected item
  let dropQty = 1;

  function renderBag() {
    const list = $("bagList");
    if (!list) return;
    if (bagSel && !findIn(items, bagSel)) bagSel = null;
    if (!bagSel && items.length) bagSel = items[0].code;   // something is always selected
    list.innerHTML = "";
    items.forEach(function (it) {
      const row = document.createElement("div");
      row.className = "bg-row" + (it.code === bagSel ? " bg-on" : "");
      row.innerHTML = '<div class="bg-th">' + (it.image ? '<img src="' + it.image + '" alt="">' : '<span>' + it.code + '</span>') + '</div>' +
                      '<div class="bg-nm">' + it.name + '</div><span class="bg-x">x' + it.amount + '</span>';
      row.onclick = function () { bagSel = it.code; dropQty = 1; renderBag(); };
      list.appendChild(row);
    });
    if (!items.length) {
      const e = document.createElement("div");
      e.className = "bg-empty";
      e.innerHTML = "NOTHING HERE YET<br>Packs you buy in the shop show up here.";
      list.appendChild(e);
    }
    $("bagCount").textContent = items.length + " / " + ITEM_LIMIT;

    const o = findIn(items, bagSel);
    $("bagName").textContent = o ? o.name : "SELECT AN ITEM";
    $("bagText").textContent = o ? o.description : "Tap an item to see what it does.";
    $("bagUse").disabled = !o;
    $("bagDrop").disabled = !o;
    const many = !!o && o.amount > 1;
    $("bagQty").style.display = many ? "flex" : "none";
    dropQty = o ? Math.max(1, Math.min(o.amount, dropQty)) : 1;
    $("bagQn").textContent = dropQty;
  }

  let bagOpenedAt = 0;        // the tap that opens the bag must not also close it
  function openBag() {
    bagOpenedAt = Date.now();
    renderBag();
    bagScreen.classList.add("bg-open");
  }
  function closeBag() { bagScreen.classList.remove("bg-open"); }

  $("bagClose").onclick = closeBag;
  bagScreen.onclick = function (e) { if (e.target === bagScreen && Date.now() - bagOpenedAt > 450) closeBag(); };
  ["pointerdown", "touchstart", "touchmove"].forEach(function (ev) {
    bagScreen.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeBag(); });

  $("bagMinus").onclick = function () { dropQty = Math.max(1, dropQty - 1); renderBag(); };
  $("bagPlus").onclick = function () { dropQty += 1; renderBag(); };      // renderBag keeps it within what you have
  $("bagMax").onclick = function () { const o = findIn(items, bagSel); if (o) { dropQty = o.amount; renderBag(); } };

  $("bagUse").onclick = function () {
    const item = findIn(items, bagSel);
    if (!item) return;
    if (item.stack) {                                   // heal / grenade: game.js + the server handle it
      window.dispatchEvent(new CustomEvent("item-use", { detail: item.id }));
      if (item.id === "grenade") closeBag();            // so the shoot button can throw it
      return;
    }
    if (item.type === "heal") {
      if (player.health >= player.maxHealth) { showToast("HEALTH IS FULL"); return; }
      player.health = Math.min(player.maxHealth, player.health + item.value);
      showToast("+" + item.value + " HP");
    } else if (item.type === "xp") {
      addXp(item.value);
    } else {
      showToast("CAN'T USE THIS HERE");
      return;
    }
    emit("hud:use", { code: item.code, name: item.name, type: item.type, value: item.value });
    item.amount--;
    if (item.amount <= 0) { items.splice(items.indexOf(item), 1); bagSel = null; }
    updateHud();
    renderBag();
  };

  $("bagDrop").onclick = function () {
    const item = findIn(items, bagSel);
    if (!item) return;
    if (item.stack) {                                   // drop only the number picked, never the whole pack
      const n = Math.max(1, Math.min(item.amount, dropQty));
      emit("hud:drop", { code: item.code, id: item.id, amount: n });
      window.dispatchEvent(new CustomEvent("item-drop", { detail: { id: item.id, amount: n } }));
      dropQty = 1;
      return;                                           // the server sends the new counts back
    }
    emit("hud:drop", { code: item.code });
    items.splice(items.indexOf(item), 1);
    bagSel = null;
    renderBag();
  };

  // the bag button next to the portal button
  (function () {
    const btn = document.getElementById("btnBag");
    if (!btn) return;
    btn.addEventListener("pointerdown", function (e) {
      if (document.body.classList.contains("hud-editing")) return;
      e.preventDefault(); e.stopPropagation();
      openBag();
    });
  })();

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
  for (let i = 0; i < RANK_SEGMENTS; i++) xpBar.appendChild(document.createElement("span"));

  function fillCharacterTab() {
    $("charTitle").textContent = player.name || $("playerName").textContent;

    const r = rankOf(player.rp, player.kills);
    $("xpTag").textContent = "LV " + player.level;
    $("xpLevel").textContent = r.label;
    $("xpNum").textContent = r.num;
    $("xpNext").textContent = r.next;
    const lit = Math.round(Math.max(0, Math.min(1, r.pct)) * RANK_SEGMENTS);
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
    $("gfxSeg").querySelectorAll("button").forEach(function (b) { b.classList.toggle("h-sel", b.dataset.q === settings.graphics); });
  }
  $("soundBtn").onclick = function () { settings.sound = !settings.sound; refreshSettings(); emit("hud:setting", { key: "sound", value: settings.sound }); };
  $("vibeBtn").onclick = function () {
    settings.vibration = !settings.vibration;
    if (settings.vibration && navigator.vibrate) navigator.vibrate(30);
    refreshSettings(); emit("hud:setting", { key: "vibration", value: settings.vibration });
  };
  // GRAPHICS: three buttons (LOW / MEDIUM / HIGH), the chosen one is lit. Tapping one picks it, no cycling.
  $("gfxSeg").querySelectorAll("button").forEach(function (b) {
    b.onclick = function () {
      if (settings.graphics === b.dataset.q) return;
      settings.graphics = b.dataset.q;
      refreshSettings(); emit("hud:setting", { key: "graphics", value: settings.graphics });
    };
  });
  $("musicVol").oninput = function () { settings.music = +this.value; $("musicVal").textContent = this.value; emit("hud:setting", { key: "music", value: settings.music }); };
  $("sfxVol").oninput = function () { settings.sfx = +this.value; $("sfxVal").textContent = this.value; emit("hud:setting", { key: "sfx", value: settings.sfx }); };
  refreshSettings();

  // ---------------------------------------------------------------
  //  extras: events, keyboard, and the HUD object main.js can call
  // ---------------------------------------------------------------
  function emit(name, detail) {
    // a weapon equip carries the whole weapon (model path included) so game.js can put it in the character's hands,
    // and the choice is remembered for this account so it is still equipped after a reload
    if (name === "hud:equip" && detail && detail.slot === "weapon") {
      detail.weapon = detail.code ? findIn(weapons, detail.code) : null;
      saveEquippedWeapon(detail.code);
      if (window.setWeaponEquipped) window.setWeaponEquipped(!!(detail.weapon && detail.weapon.model));   // GUN button: normal when equipped, greyed out when not
    }
    document.dispatchEvent(new CustomEvent(name, { detail: detail }));
  }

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
  let wLoading = false, wAt = 0, wUid = "";
  const EQ_KEY = function () { return "equippedWeapon:" + wUid; };
  function saveEquippedWeapon(code) {
    if (!wUid) return;
    try { if (code) localStorage.setItem(EQ_KEY(), String(code)); else localStorage.removeItem(EQ_KEY()); } catch (e) {}
  }
  // the weapons you claimed in the shop: your inventory rows joined to shop_items (category "weapons")
  async function loadOwnedWeapons(force) {
    const sb = window.sb;
    if (!sb || wLoading) return;
    if (!force && Date.now() - wAt < 15000) return;
    wLoading = true; wAt = Date.now();
    try {
      const ses = await sb.auth.getSession();
      const user = ses && ses.data && ses.data.session && ses.data.session.user;
      if (!user) return;
      wUid = user.id;
      const inv = await sb.from("inventory").select("item_id").eq("user_id", user.id);
      if (inv.error || !inv.data) return;
      const ids = inv.data.map(function (x) { return String(x.item_id); });
      let rows = [];
      if (ids.length) {
        const r = await sb.from("shop_items").select("id, name, color, img, kind, model_url")
                          .in("id", ids).eq("category", "weapons").order("name");
        if (r.error || !r.data) return;
        rows = r.data;
      }
      replaceList(weapons, rows.map(function (w) {
        return { code: String(w.id), name: w.name || "WEAPON", rarity: "", damage: null,
                 description: WTYPE[w.kind] || String(w.kind || "").toUpperCase(),
                 image: assetUrl(w.img), model: assetUrl(w.model_url) };
      }));
      // put back what was equipped last time, but only if you still own it; otherwise nothing is equipped
      let saved = null;
      try { saved = localStorage.getItem(EQ_KEY()); } catch (e) {}
      const w = saved ? findIn(weapons, saved) : null;
      if (w) { if (equipped.weapon !== w.code) { equipped.weapon = w.code; emit("hud:equip", { slot: "weapon", code: w.code }); } }
      else if (equipped.weapon) { equipped.weapon = null; emit("hud:equip", { slot: "weapon", code: null }); }
      renderAll();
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
    openBag: openBag,
    closeBag: closeBag,
    toast: showToast,
    addXp: addXp,
    // HUD.setGraphics("LOW" | "MEDIUM" | "HIGH"): lights that button in the settings screen (game.js uses it for the saved level)
    setGraphics: function (name) { settings.graphics = name; refreshSettings(); },
    // HUD.setRank(rp, kills): call it when the server sends { type: "rank", kills, rp } (and from the "profile" message)
    setRank: function (rp, kills) { player.rp = rp || 0; if (kills != null) player.kills = kills; updateHud(); fillCharacterTab(); },
    settings: settings,
    // HUD.setPlayer({ name, money, level, rp, kills, health, maxHealth, strength, speed, defense })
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
    if (t.classList.contains('empty')) return;        // no weapon equipped: the GUN button does nothing
    window.dispatchEvent(new CustomEvent('weapon-select', { detail: t.dataset.slot }));
  }));
  document.querySelectorAll('.itab').forEach(t => t.addEventListener('pointerdown', e => {
    if (editing()) return;
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('item-use', { detail: t.dataset.item }));
  }));

  // GUN button greyed out (like HEAL / GRENADE at 0) while no weapon is equipped; nothing happens when it is tapped
  const gunTab = document.querySelector('.wtab[data-slot="primary"]');
  const st = document.createElement('style');
  st.textContent = '.wtab.empty[data-slot="primary"]{opacity:.35;filter:grayscale(1);}';
  document.head.appendChild(st);
  window.setWeaponEquipped = function (on) { if (gunTab) gunTab.classList.toggle('empty', !on); };
  window.setWeaponEquipped(false);                    // nobody starts with a gun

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

// INTERACT WHEEL: the menu that opens when she is near something.
// Dark glass wedges with a cyan rim; the wedge under your finger turns green. Buttons only, no text in the centre.
//   InteractOrb.set(key, ["pickup"])   shows the wheel with those buttons
//   InteractOrb.set(key, [])           hides it
//   a tap on a wedge fires window event "interact-action" with detail { action, key }
//   to add an action: add one entry to ACTIONS below. The wedges always split the circle evenly.
(function () {
  const SVGI = function (d) {
    return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
  };
  const ACTIONS = {
    pickup:  { label: "PICK UP", icon: SVGI('<path d="M12 14V4M8 8l4-4 4 4M5 19h14"/>') },
    open:    { label: "OPEN",    icon: SVGI('<path d="M7 21V4h10v17M5 21h14M13.5 12.5h.01"/>') },
    place:   { label: "PLACE",   icon: SVGI('<path d="M12 4v10M8 10l4 4 4-4M5 19h14"/>') },
    push:    { label: "PUSH",    icon: SVGI('<path d="M4 12h12M12 7l5 5-5 5M20 5v14"/>') },
    pull:    { label: "PULL",    icon: SVGI('<path d="M11 6l-5 6 5 6M18 6l-5 6 5 6"/>') },
    sit:     { label: "SIT",     icon: SVGI('<path d="M7 4v8h10M7 12v8"/>') },
    inspect: { label: "INSPECT", icon: SVGI('<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/>') }
  };

  // only these can be used for now; the rest are greyed out. Add a name here when its action works
  const AVAILABLE = ["pickup"];

  const SIZE = 210, C = SIZE / 2;     // wheel size in px, and its centre
  const R_OUT = 100, R_IN = 52;       // outer and inner radius of the ring (px)
  const GAP = 3;                      // gap between wedges (degrees)

  // a point on the wheel. Angle 0 is straight up, going clockwise
  function pt(r, deg) {
    const a = (deg - 90) * Math.PI / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  }
  function wedge(a1, a2) {
    const p1 = pt(R_OUT, a1), p2 = pt(R_OUT, a2), p3 = pt(R_IN, a2), p4 = pt(R_IN, a1);
    const big = a2 - a1 > 180 ? 1 : 0;
    return "M" + p1 + " A" + R_OUT + " " + R_OUT + " 0 " + big + " 1 " + p2 +
           " L" + p3 + " A" + R_IN + " " + R_IN + " 0 " + big + " 0 " + p4 + " Z";
  }

  const css = document.createElement("style");
  css.textContent =
    "#btnPick.io-orb{background:none!important;border:none!important;box-shadow:none!important;padding:0;overflow:visible;box-sizing:border-box}" +
    "body:not(.hud-editing) #btnPick.io-orb{pointer-events:none}" +
    "#btnPick .io-wheel{position:relative;width:100%;height:100%}" +
    "#btnPick .io-ring{position:absolute;inset:0;width:100%;height:100%;overflow:visible}" +
"#btnPick .io-seg{fill:rgba(8,18,30,.78);stroke:#3fd0ff;stroke-width:1.4;pointer-events:auto;cursor:pointer;transition:fill .08s,stroke .08s}" +
"#btnPick .io-seg.on{fill:rgba(90,255,150,.32);stroke:#9dffc0}" +
    "#btnPick .io-lbl{position:absolute;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;gap:3px;color:#e9f8ff;font:700 9px/1 Orbitron,system-ui,sans-serif;letter-spacing:1px;white-space:nowrap;pointer-events:none;text-shadow:0 0 6px rgba(60,200,255,.8)}" +
    "#btnPick .io-lbl svg{display:block}" +
    "#btnPick .io-lbl.on{color:#b9ffd0;text-shadow:0 0 8px rgba(120,255,170,1)}" +
    "#btnPick .io-seg.off{fill:rgba(40,44,48,.6);stroke:#6b7278;cursor:default}" +
    "#btnPick .io-lbl.off{color:#7d848a;opacity:.6;text-shadow:none}";
  document.head.appendChild(css);

  const NS = "http://www.w3.org/2000/svg";
  let shownKey = null;
  window.InteractOrb = {
    set: function (key, actions) {
      if (key === shownKey) return;                       // only touch the page when something changed
      shownKey = key;
      const orb = document.getElementById("btnPick");
      if (!orb) return;
      actions = (actions || []).filter(function (a) { return ACTIONS[a]; });
      orb.textContent = "";
      if (!actions.length) { orb.style.display = "none"; return; }

      orb.className = "act io-orb";
      orb.style.display = "block";
      orb.style.width = SIZE + "px";
      orb.style.height = SIZE + "px";

      const wheel = document.createElement("div");
      wheel.className = "io-wheel";
      const ring = document.createElementNS(NS, "svg");
      ring.setAttribute("class", "io-ring");
      ring.setAttribute("viewBox", "0 0 " + SIZE + " " + SIZE);
      wheel.appendChild(ring);

      const span = 360 / actions.length;
      const segs = [], lbls = [];
      function setOn(i, on) {
        segs[i].classList.toggle("on", on);
        lbls[i].classList.toggle("on", on);
      }

      actions.forEach(function (a, i) {
        const mid = i * span;                              // first wedge starts at the top
        const seg = document.createElementNS(NS, "path");
        seg.setAttribute("d", wedge(mid - span / 2 + GAP / 2, mid + span / 2 - GAP / 2));
        seg.setAttribute("class", "io-seg");
        ring.appendChild(seg);
        segs.push(seg);

        const p = pt((R_OUT + R_IN) / 2, mid);
        const lbl = document.createElement("div");
        lbl.className = "io-lbl";
        lbl.style.left = p[0].toFixed(1) + "px";
        lbl.style.top = p[1].toFixed(1) + "px";
        lbl.innerHTML = ACTIONS[a].icon + "<span>" + ACTIONS[a].label + "</span>";
        wheel.appendChild(lbl);
        lbls.push(lbl);

        const off = AVAILABLE.indexOf(a) === -1;
        if (off) { seg.classList.add("off"); lbl.classList.add("off"); }

        seg.addEventListener("pointerdown", function (e) {
          e.preventDefault(); e.stopPropagation();
          if (off || document.body.classList.contains("hud-editing")) return;
          setOn(i, true);
          window.dispatchEvent(new CustomEvent("interact-action", { detail: { action: a, key: shownKey } }));
        });
        seg.addEventListener("pointerup", function () { setOn(i, false); });
        seg.addEventListener("pointerleave", function () { setOn(i, false); });
      });

      orb.appendChild(wheel);
    }
  };
})();