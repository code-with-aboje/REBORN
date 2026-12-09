(function () {
  const $ = id => document.getElementById(id);
  const hud = $('hud'), bar = $('hudEditBar'), slider = $('hudSize');
  const IDS = ['joystick','orb','btnSprint','btnJump','btnCrouch','btnLay','btnSlide','btnShoot','btnPick','micBtn','btnReload','btnEye','btnPortal','btnSkill','btnGloo','btnGun','btnBag','bagBtn','socialBtn','profileBtn','shopBtn','bankBtn','fpsCard','fullScreenBtn','miniMap', 'btnClone','mailBtn', 'teamBtn'];
  const key = () => 'hudLayout_' + (document.body.dataset.hud || 'normal');

  let layout = {}, backup = '{}', sel = null, editing = false, drag = null;

  // put one element where the layout says (or clear it back to the CSS default)
  function put(id) {
    const el = $(id), p = layout[id];
    if (!el) return;
    if (!p) {
      ['left','top','right','bottom','margin','translate','scale'].forEach(k => el.style[k] = '');
      return;
    }
    el.style.left = p.x + '%';  el.style.top = p.y + '%';
    el.style.right = 'auto';    el.style.bottom = 'auto';
    el.style.margin = '0';
    el.style.translate = '-50% -50%';
    el.style.scale = p.s;
  }

  function load() {
    try { layout = JSON.parse(localStorage.getItem(key())) || {}; } catch (e) { layout = {}; }
    IDS.forEach(put);
  }

  function centerOf(el) {
    const h = hud.getBoundingClientRect(), r = el.getBoundingClientRect();
    return {
      x: (r.left + r.width / 2 - h.left) / h.width * 100,
      y: (r.top + r.height / 2 - h.top) / h.height * 100,
      s: 1
    };
  }

  function select(id) {
    if (sel) $(sel).classList.remove('hud-sel');
    sel = id;
    if (!id) { slider.disabled = true; return; }
    $(id).classList.add('hud-sel');
    slider.disabled = false;
    slider.value = layout[id] ? layout[id].s : 1;
  }

  function enter() {
    backup = JSON.stringify(layout);
    editing = true;
    document.body.classList.add('hud-editing');
    const pick = $('btnPick');
    if (pick) {
      pick.style.display = '';
      if (!pick.textContent) pick.textContent = 'PICK';   // placeholder label so the box is readable
    }
    bar.classList.add('show');
  }

  function exit() {
    editing = false;
    select(null);
    document.body.classList.remove('hud-editing');
    const pick = $('btnPick');
    if (pick) { pick.style.display = ''; pick.textContent = ''; }   // back to updateInteract() control
    bar.classList.remove('show');
  }

  // drag
  hud.addEventListener('pointerdown', e => {
    if (!editing) return;
    e.stopPropagation(); e.preventDefault();
    const el = e.target.closest('#joystick, #orb, .act, #micBtn, #btnPick, #bagBtn, #socialBtn, #profileBtn, #shopBtn, #bankBtn, #fullScreenBtn, #fpsCard, #miniMap, #btnClone, #mailBtn, #teamBtn');
    if (!el || !IDS.includes(el.id)) return;
    if (!layout[el.id]) { layout[el.id] = centerOf(el); put(el.id); }
    select(el.id);
    const h = hud.getBoundingClientRect();
    drag = {
      id: el.id,
      dx: (e.clientX - h.left) / h.width * 100 - layout[el.id].x,
      dy: (e.clientY - h.top) / h.height * 100 - layout[el.id].y
    };
  }, true);

  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const h = hud.getBoundingClientRect();
    const x = (e.clientX - h.left) / h.width * 100 - drag.dx;
    const y = (e.clientY - h.top) / h.height * 100 - drag.dy;
    layout[drag.id].x = Math.min(97, Math.max(3, x));
    layout[drag.id].y = Math.min(97, Math.max(3, y));
    put(drag.id);
  });
  window.addEventListener('pointerup', () => { drag = null; });
  window.addEventListener('pointercancel', () => { drag = null; });

  // while editing, the game must not react to these buttons
  ['touchstart','touchend','mousedown','mouseup','click'].forEach(t =>
    hud.addEventListener(t, e => { if (editing) e.stopPropagation(); }, true));

  // size
  slider.oninput = () => {
    if (!sel) return;
    layout[sel].s = +slider.value;
    put(sel);
  };

  // buttons
  $('editHudBtn').onclick = () => { $('closeBtn').click(); enter(); };

  $('hudSave').onclick = () => {
    localStorage.setItem(key(), JSON.stringify(layout));
    exit();
    if (window.HUD) HUD.toast('HUD SAVED');
  };

  $('hudCancel').onclick = () => {
    layout = JSON.parse(backup);
    IDS.forEach(put);
    exit();
  };

  $('hudReset').onclick = () => {
    layout = {};
    IDS.forEach(put);
    select(null);
  };

  // reload the layout whenever the HUD mode changes (normal / battle)
  new MutationObserver(() => { if (!editing) load(); })
    .observe(document.body, { attributes: true, attributeFilter: ['data-hud'] });

  load();
})();