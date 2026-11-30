(() => {
  const frame  = document.getElementById('bankFrame');
  const iframe = frame.querySelector('iframe');
  const btn    = document.getElementById('bankBtn');

  function openBank() {
    iframe.src = 'bank.html';          // only load the page when opened (perf)
    frame.classList.add('show');
  }
  function closeBank() {
    frame.classList.remove('show');
    iframe.src = 'about:blank';        // stop the page running while hidden
  }

  // give the card the player's uid + balance once it has loaded
  iframe.addEventListener('load', () => {
    if (!frame.classList.contains('show')) return;
    iframe.contentWindow.postMessage({
      type: 'bank-init',
      uid: window.player?.uid ?? 'PLAYER-4821',          // <- use your real uid here
      balance: Number((document.getElementById('money').textContent || '0').replace(/,/g, ''))
    }, location.origin);
  });

  btn.addEventListener('click', openBank);
  frame.addEventListener('click', e => { if (e.target === frame) closeBank(); }); // tap outside

  addEventListener('message', e => {
    if (e.origin !== location.origin) return;
    if (e.data?.type === 'bank-close') closeBank();
    if (e.data?.type === 'bank-balance')
      document.getElementById('money').textContent = e.data.balance.toLocaleString('en-US');
  });
})();