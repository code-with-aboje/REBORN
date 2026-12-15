(function () {
  const $ = id => document.getElementById(id);
  const screen = $('settingsScreen');

  // move the old settings rows into the new pages (their buttons keep working)
  const move = (id, page) => {
    const el = $(id);
    if (el) $(page).appendChild(el.closest('.h-setting-row'));
  };
  move('soundBtn', 'stSound');
  move('musicVol', 'stSound');
  move('sfxVol',   'stSound');
  move('vibeBtn',  'stSound');
  move('gfxSeg',   'stGraphics');
  move('logout',   'stAccount');

  // open / close
  const open  = () => screen.classList.add('st-open');
  const close = () => screen.classList.remove('st-open');

  // the SETTINGS tab in the SYSTEM menu now opens this screen
  document.querySelector('.h-tab[data-pane="settingsPane"]').addEventListener('click', e => {
    e.stopImmediatePropagation();
    $('closeBtn').click();
    open();
  }, true);

  $('stClose').onclick = close;
  $('editHudBtn').addEventListener('click', close);   // edit mode needs the HUD visible

  // side tabs
  const tabs = document.querySelectorAll('.st-tab');
  const pages = document.querySelectorAll('.st-page');
  tabs.forEach(t => t.onclick = () => {
    tabs.forEach(x => x.classList.toggle('st-active', x === t));
    pages.forEach(p => p.classList.toggle('st-show', p.id === t.dataset.page));
  });

  // button opacity
  const op = $('opacityVol'), opv = $('opacityVal');
  const setOp = v => {
    document.documentElement.style.setProperty('--hud-op', v / 100);
    opv.textContent = v;
  };
  op.value = localStorage.getItem('hudOpacity') || 60;
  setOp(op.value);
  op.oninput = () => {
    setOp(op.value);
    localStorage.setItem('hudOpacity', op.value);
  };
})();