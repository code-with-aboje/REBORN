(function () {
  const friends = ["Ada", "Tunde", "Chidi", "Zainab", "Emeka", "Femi", "Ngozi", "Seun"];
  const root = document.getElementById("socialFrame");
  const list = document.getElementById("socialList");
  const mid = document.getElementById("socialMid");
  if (!root || !list || !mid) return;

  const USER = '<svg viewBox="0 0 64 64"><circle cx="32" cy="22" r="11"/><path d="M10 56c2-13 12-19 22-19s20 6 22 19"/></svg>';

  friends.forEach(function (n) {
    const li = document.createElement("li");
    li.innerHTML = '<button class="sf-nm"></button><div class="sf-opts"><button data-a="call">Call</button><button data-a="ping">Ping</button><button data-a="locate">Locate</button></div>';
    li.querySelector(".sf-nm").textContent = n;
    li.querySelector(".sf-nm").onclick = function () {
      const was = li.classList.contains("open");
      list.querySelectorAll("li").forEach(function (x) { x.classList.remove("open"); });
      if (!was) li.classList.add("open");
    };
    li.querySelectorAll(".sf-opts button").forEach(function (b) {
      b.onclick = function () { show(b.dataset.a, n); };
    });
    list.appendChild(li);
  });

  function idle() {
    mid.innerHTML = '<p class="sf-hint">Select a friend to call, ping or locate</p>';
  }

  function show(a, n) {
    if (a === "call") {
      mid.innerHTML = '<div class="sf-callbox">' + USER + '</div><p class="sf-calling">Calling <b></b></p><button class="sf-end">End call</button>';
      mid.querySelector("b").textContent = n;
      mid.querySelector(".sf-end").onclick = idle;
    } else if (a === "locate") {
      mid.innerHTML = '<div class="sf-loc"></div><p class="sf-calling">Locating <b></b></p><button class="sf-end">Cancel</button>';
      mid.querySelector("b").textContent = n;
      mid.querySelector(".sf-end").onclick = idle;
    } else {
      openChat(n);
    }
  }

  function openChat(n) {
    mid.innerHTML = '<div class="sf-chat"><div class="sf-chead"><span></span><button aria-label="Close chat">&times;</button></div><div class="sf-msgs"></div><div class="sf-typed"></div></div>';
    mid.querySelector(".sf-chead span").textContent = n;
    mid.querySelector(".sf-chead button").onclick = idle;
  }

  idle();
})();