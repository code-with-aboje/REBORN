/* js/player.js  (was profile.js)
   1) adds a PROFILE button right next to the SOCIAL button, which opens profile.html
   2) reuses the looping "fox draws itself" screen (#loading) while the profile or shop page loads
   Load it in index.html BEFORE js/main.js and js/hudedit.js.
   NOTE: index.html loads "js/profile.js" - change that line to "js/player.js" if you rename the file.
*/
(function () {
  var game   = document.getElementById('game');
  var social = document.getElementById('socialBtn');
  var loader = document.getElementById('loading');
  if (!game || !social) return;

  /* ---------- styles ---------- */
  var st = document.createElement('style');
  st.textContent =
    '#loading.over{z-index:99999 !important}' +
    '#profileFrame{position:absolute;top:0;right:0;bottom:0;left:0;z-index:80;display:none;background:#000}' +
    '#profileFrame.open{display:block}' +
    '#profileFrame iframe{width:100%;height:100%;border:0;display:block}' +
    '#profileBtn{cursor:pointer}';
  document.head.appendChild(st);

  /* ---------- loading screen (the one where the fox only draws itself) ---------- */
  var shownAt = 0, hideTimer = null, MIN_MS = 700;

  function showLoader() {
    if (!loader) return;
    clearTimeout(hideTimer);
    shownAt = Date.now();
    loader.classList.add('show', 'over');
  }
  function hideLoader() {
    if (!loader) return;
    clearTimeout(hideTimer);
    var wait = Math.max(0, MIN_MS - (Date.now() - shownAt)); // let the animation be seen at least a moment
    hideTimer = setTimeout(function () { loader.classList.remove('show', 'over'); }, wait);
  }
  window.showLoader = showLoader;   // you can call these from any other file too
  window.hideLoader = hideLoader;

  /* ---------- profile button ---------- */
  // use the button written in index.html; create it only if it is missing
  var btn = document.getElementById('profileBtn');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'profileBtn';
    btn.setAttribute('aria-label', 'profile');
    btn.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="currentColor">' +
      '<circle cx="12" cy="8" r="4.2"/><path d="M3.5 21c.8-4.6 4.4-7 8.5-7s7.7 2.4 8.5 7z"/></svg>';
    social.insertAdjacentElement('afterend', btn);
  }

  // look exactly like the social button, and sit just to its right
  var COPY = ['width', 'height', 'minWidth', 'minHeight', 'backgroundColor', 'backgroundImage',
    'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderRadius', 'color',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'boxShadow', 'opacity',
    'zIndex', 'display', 'alignItems', 'justifyContent', 'backdropFilter'];
  var GAP = 10;

  function place() {
    var cs = getComputedStyle(social);
    COPY.forEach(function (p) { btn.style[p] = cs[p]; });
    var r = social.getBoundingClientRect();
    if (!r.width) return;                       // game screen not visible yet
    var op = btn.offsetParent || game;
    var pr = op.getBoundingClientRect();
    btn.style.position = 'absolute';
    btn.style.right = 'auto';
    btn.style.bottom = 'auto';
    btn.style.left = (r.right - pr.left + GAP) + 'px';
    btn.style.top = (r.top - pr.top) + 'px';
  }
  place();
  setInterval(place, 500);
  window.addEventListener('resize', place);
  window.addEventListener('orientationchange', place);

  /* ---------- profile page (iframe, loaded the first time it is opened) ---------- */
  var frame = document.createElement('div');
  frame.id = 'profileFrame';
  var iframe = document.createElement('iframe');
  iframe.title = 'Profile';
  frame.appendChild(iframe);
  game.appendChild(frame);

  var loaded = false, isOpen = false;

  function openProfile() {
    if (isOpen) return;
    isOpen = true;
    window.dispatchEvent(new Event('profile-open'));
    frame.classList.add('open');
    if (!loaded) {
      // the loader hides when profile.html says its data is ready (see message listener below),
      // NOT on the iframe's load event, which fires before the Supabase request has finished
      showLoader();
      iframe.src = 'profile.html';
      setTimeout(hideLoader, 10000);            // safety: never get stuck on the loading screen
    }
  }
  function closeProfile() {
    window.dispatchEvent(new Event('profile-close'));
    isOpen = false;
    frame.classList.remove('open');
  }

  btn.addEventListener('click', openProfile);
  window.addEventListener('message', function (e) {
    if (e.source !== iframe.contentWindow || !e.data) return;
    if (e.data.type === 'closeProfile') closeProfile();
    if (e.data.type === 'profileReady') { loaded = true; hideLoader(); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen) closeProfile(); });

  /* ---------- shop: show the same loading screen until its page has loaded ---------- */
  var shopBtn = document.getElementById('shopBtn');
  if (shopBtn) {
    shopBtn.addEventListener('click', function () {
      showLoader();
      var done = false, hooked = false;
      var mo = new MutationObserver(function (muts) {
        muts.forEach(function (m) {
          m.addedNodes.forEach(function (n) {
            if (n.nodeType !== 1) return;
            var f = n.tagName === 'IFRAME' ? n : (n.querySelector && n.querySelector('iframe'));
            if (f) { hooked = true; f.addEventListener('load', finish, { once: true }); }
          });
        });
      });
      function finish() {
        if (done) return;
        done = true;
        mo.disconnect();
        hideLoader();
      }
      mo.observe(document.body, { childList: true, subtree: true });
      setTimeout(function () { if (!hooked) finish(); }, 900);   // no new page was created, so nothing to wait for
      setTimeout(finish, 10000);                                  // safety
    }, true);                                                     // capture: runs before shop.js handles the click
  }
})();