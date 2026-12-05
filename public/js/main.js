// ---------- screens ----------
function showScreen(name) {
  const screens = document.querySelectorAll(".screen");

  for (let i = 0; i < screens.length; i++) {
    if (screens[i].id == name) {
      screens[i].classList.add("show");
    } else {
      screens[i].classList.remove("show");
    }
  }
}


// ---------- auth ----------
let mode = "signup";
let currentStep = 0;

const choices = { character: ""};

const authTitle   = document.getElementById("authTitle");
const accountBtn  = document.getElementById("accountBtn");
const usernameBox = document.getElementById("username");
const emailBox    = document.getElementById("email");
const passwordBox = document.getElementById("password");
const switchText  = document.getElementById("switch");
const track       = document.getElementById("track");
const dots        = document.querySelectorAll(".dot");

// ---------- Supabase ----------
const SUPABASE_URL = "https://uofckfczijzudppqhzdq.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVvZmNrZmN6aWp6dWRwcHFoemRxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ2NDc0MjAsImV4cCI6MjExMDIyMzQyMH0.dTcuQV8ETUcAnkvznybDLdqACIY661p2KQJSueCnt2s";
// the Supabase library is downloaded only when the player taps TAP TO START (not on page load)
let sb = null;
let sbLoading = null;
function loadSupabase() {
  if (sbLoading) return sbLoading;
  sbLoading = new Promise(function (resolve, reject) {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js";
    s.onload = function () {
      sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      window.sb = sb;   // social.html (an iframe on the same site) reuses this client
      resolve(sb);
    };
    s.onerror = function () { reject(new Error("could not load the login library")); };
    document.head.appendChild(s);
  });
  return sbLoading;
}

// text shown to a banned player
function banText(b) {
  const until = b.banned_until ? "until " + new Date(b.banned_until).toLocaleString() : "permanently";
  return "Your account is banned " + until + ".\n\nReason: " + (b.reason || "No reason given.");
}

// loads this player's saved profile from the database
async function fetchProfile() {
  const { data: ses } = await sb.auth.getSession();
  if (!ses.session) return null;
  const { data, error } = await sb.from("profiles")
    .select("uid, username, character, coins")
    .eq("id", ses.session.user.id).single();
  if (error) {
    if (isNetworkError(error)) throw networkError();   // connection problem, not a missing profile
    console.log("profile error:", error.message);
    return null;
  }

  // banned accounts can't play: sign them out and report why
  const st = await sb.rpc("my_standing", { p_uid: String(data.uid) });
  if (st.error && isNetworkError(st.error)) throw networkError();
  if (!st.error && st.data && st.data.banned) {
    await sb.auth.signOut();
    const err = new Error("banned");
    err.banned = st.data;
    throw err;
  }
  // the name shown on the player card: the saved username, or the one typed at sign up (kept in the account) if the profile row has none
  let name = String(data.username || "").trim();
  if (!name) {
    name = String((ses.session.user.user_metadata || {}).username || "").trim();
    if (name) {   // save it into the profile so the server and other players see it too
      sb.from("profiles").update({ username: name }).eq("id", ses.session.user.id)
        .then(({ error: e }) => { if (e) console.log("could not save username:", e.message); });
    }
  }
  return {
    uid: data.uid,
    name: name,
    character: data.character,
    coins: data.coins,
    location: "RIVER VILLAGE"
  };
}

// a request that failed because the connection is down or too slow
function networkError() {
  const e = new Error("network");
  e.network = true;
  return e;
}
function isNetworkError(err) {
  if (!navigator.onLine) return true;
  if (!err) return false;
  const text = String(err.message || err || "");
  return err.name === "AuthRetryableFetchError" ||
    /fetch|network|timeout|timed out|load failed|aborted|connection/i.test(text);
}

// returns the profile if the player is still logged in, null if logged out or banned.
// throws a network error when the server can't be reached, so the start screen can offer RETRY / EXIT
async function restoreSession() {
  try {
    const { data } = await sb.auth.getSession();
    return data.session ? await fetchProfile() : null;
  } catch (e) {
    if (e.banned) alert(banText(e.banned));
    if (e.network || isNetworkError(e)) throw e;
    console.log("could not restore session:", e.message);
    return null;
  }
}

// the game / WebSocket code uses this to prove who the player is
window.getAccessToken = async function () {
  const { data } = await sb.auth.getSession();
  return data.session ? data.session.access_token : null;
};

function goToStep(number) {
  currentStep = number;
  track.style.transform = "translateX(-" + (number * 100) + "%)";

  for (let i = 0; i < dots.length; i++) {
    if (i == number) {
      dots[i].classList.add("active");
    } else {
      dots[i].classList.remove("active");
    }
  }

  if (number == 2) {
    fillSummary();
  }
}

function fillSummary() {
  document.getElementById("sumName").textContent = usernameBox.value;
  const picked = findCharacter(choices.character);
  document.getElementById("sumCharacter").textContent = picked ? picked.name : "";
}
document.getElementById("accountForm").onsubmit = function (e) {
  e.preventDefault();

  if (mode === "signup") {
    goToStep(1);
  } else {
    logIn();
  }
};



// ---------- step 2: character select ----------
// Edit this list to change the characters, powers and stats.
// Stats go from 0 to 100. These powers and numbers are placeholders.
const characters = [
  // strength / speed / defense bars = the server's stat x 10 (server.js CHARACTERS, 5 = normal)
  { id: "kaito",  name: "KAITO",  image: "images/characters/kaito.png",  power: "VELOCITY",
    description: "40% increased running speed.", timing: "ACTIVE 5 SEC \u00B7 COOLDOWN 35 SEC",
    strength: 50, speed: 90, defense: 40 },
  { id: "dario",  name: "DARIO",  image: "images/characters/dario.png",  power: "BARRIER ARCHITECT",
    description: "Deploy unlimited indestructible Gloo Walls.", timing: "ACTIVE 10 SEC \u00B7 COOLDOWN 40 SEC",
    strength: 40, speed: 50, defense: 90 },
  { id: "soren",  name: "SOREN",  image: "images/characters/soren.png",  power: "HUNTER'S MARK",
    description: "Reveals all enemies within 100m on the minimap.", timing: "REVEAL 5 SEC \u00B7 COOLDOWN 40 SEC",
    strength: 70, speed: 60, defense: 50 },
  { id: "maeto",  name: "MAETO",  image: "images/characters/maeto.png",  power: "SKYBREAK",
    description: "Powerful additional upward mid-air boost.", timing: "1 BOOST \u00B7 COOLDOWN 30 SEC",
    strength: 60, speed: 70, defense: 50 },
  { id: "remy",   name: "REMY",   image: "images/characters/remy.png",   power: "PHANTOM",
    description: "Temporary optical camouflage.", timing: "ACTIVE 6 SEC \u00B7 COOLDOWN 40 SEC",
    strength: 50, speed: 80, defense: 40 },
  { id: "anika",  name: "ANIKA",  image: "images/characters/anika.png",  power: "SYSTEM BREACH",
    description: "Disrupts enemy HUD and minimap within 80m.", timing: "ACTIVE 5 SEC \u00B7 COOLDOWN 40 SEC",
    strength: 50, speed: 60, defense: 60 },
  { id: "zuri",   name: "ZURI",   image: "images/characters/zuri.png",   power: "PHASE CORRIDOR",
    description: "Creates a moving, indestructible protective box.", timing: "ACTIVE 8 SEC \u00B7 COOLDOWN 40 SEC",
    strength: 40, speed: 50, defense: 90 },
  { id: "selene", name: "SELENE", image: "images/characters/selene.png", power: "SOUL DRAIN",
    description: "Drains 3 HP/s from every enemy within 25m.", timing: "UNTIL ENEMIES LEAVE RANGE \u00B7 COOLDOWN 35 SEC AFTER ENDING",
    strength: 60, speed: 50, defense: 60 },
  { id: "kiaa",   name: "KIAA",   image: "images/characters/female/kiaa.png", power: "CLONE SHIFT",
    description: "Creates 5 bodies; unlimited swaps, only the real body takes damage.", timing: "ACTIVE 8 SEC \u00B7 COOLDOWN 45 SEC",
    strength: 50, speed: 60, defense: 60 },
  { id: "yuki",   name: "YUKI",   image: "images/characters/yuki.png",   power: "TIME LOCK",
    description: "Slows enemy movement by 50% and turning/aiming by 40% within 30m.", timing: "ACTIVE 6 SEC \u00B7 COOLDOWN 45 SEC",
    strength: 50, speed: 60, defense: 70 },
];

// finds a character from its server id ("kiaa") or display name ("KIAA"), any case
function findCharacter(value) {
  const v = String(value || "").toLowerCase();
  for (let i = 0; i < characters.length; i++) {
    if (characters[i].id === v || characters[i].name.toLowerCase() === v) return characters[i];
  }
  return null;
}

let charIndex = 0;   // which character is showing

const charStage     = document.getElementById("charStage");
const charImage     = document.getElementById("charImage");
const charName      = document.getElementById("charName");
const charPower     = document.getElementById("charPower");
const charPowerText = document.getElementById("charPowerText");
const barStrength   = document.getElementById("barStrength");
const barSpeed      = document.getElementById("barSpeed");
const barDefense    = document.getElementById("barDefense");

// shows the character at this position in the list
function showCharacter(index) {

  // go around: after the last one comes the first, before the first comes the last
  if (index < 0) {
    index = characters.length - 1;
  }
  if (index >= characters.length) {
    index = 0;
  }

  charIndex = index;
  const c = characters[index];

  choices.character = c.id;          // the server id (lowercase), saved to the database
  window.selectedCharacter = c.id;   // game.js reads this as its fallback

  // text
  charName.textContent = c.name;
  charPower.textContent = c.power;
  charPowerText.textContent = c.description;
  document.getElementById("charTimes").textContent = c.timing;

  // stat bars (the CSS animates the width)
  barStrength.style.width = c.strength + "%";
  barSpeed.style.width = c.speed + "%";
  barDefense.style.width = c.defense + "%";

  // image: fade out, swap the picture, fade back in
  charImage.style.opacity = 0;
  setTimeout(function () {
    charImage.src = c.image;
    charImage.style.opacity = 1;
  }, 150);
}

// the two triangle arrows
document.getElementById("charPrevBtn").onclick = function () {
  showCharacter(charIndex - 1);
};

document.getElementById("charNextBtn").onclick = function () {
  showCharacter(charIndex + 1);
};

// swipe left or right on the picture
let touchStartX = 0;

charStage.ontouchstart = function (e) {
  touchStartX = e.touches[0].clientX;
};

charStage.ontouchend = function (e) {
  const distance = e.changedTouches[0].clientX - touchStartX;

  if (distance > 50) {
    showCharacter(charIndex - 1);   // swiped right
  } else if (distance < -50) {
    showCharacter(charIndex + 1);   // swiped left
  }
};

// SELECT goes to the next step
document.getElementById("characterNext").onclick = function () {
  goToStep(currentStep + 1);
};

showCharacter(0);   // start with the first character


const backButtons = document.querySelectorAll(".back-btn");
for (let i = 0; i < backButtons.length; i++) {
  backButtons[i].onclick = function () {
    goToStep(currentStep - 1);
  };
}

document.getElementById("beginBtn").onclick = function () {
  createAccount();
};

// spinner cover (#authSpinner in index.html) while an account request is running
let authBusy = false;
function setAuthBusy(on) {
  authBusy = on;
  const cover = document.getElementById("authSpinner");
  if (cover) cover.hidden = !on;
}

async function createAccount() {
  if (authBusy) return;          // ignore extra taps while working
  setAuthBusy(true);
  try {
    const { data, error } = await sb.auth.signUp({
      email: emailBox.value,
      password: passwordBox.value,
      options: { data: { username: usernameBox.value, character: choices.character } }
    });
    if (error) { setAuthBusy(false); alert(error.message); goToStep(0); return; }
    if (!data.session) {
      setAuthBusy(false);
      alert("Check your email to confirm your account, then log in.");
      return;
    }
    enterGame(await fetchProfile());
  } catch (e) {
    console.log("sign up failed:", e.message);
  } finally {
    setAuthBusy(false);          // the fox loading screen (or an error) takes over from here
  }
}

async function logIn() {
  if (authBusy) return;          // ignore extra taps / Enter presses while working
  setAuthBusy(true);
  try {
    const { error } = await sb.auth.signInWithPassword({
      email: emailBox.value,
      password: passwordBox.value
    });
    if (error) { setAuthBusy(false); alert(error.message); return; }
    enterGame(await fetchProfile());
  } catch (e) {
    if (e.banned) alert(banText(e.banned));
    console.log("log in failed:", e.message);
  } finally {
    setAuthBusy(false);          // the fox loading screen (or an error) takes over from here
  }
}

switchText.onclick = function () {
  if (mode === "signup") {
    mode = "login";
    authTitle.textContent = "LOG IN";
    accountBtn.textContent = "LOG IN";
    usernameBox.style.display = "none";
    usernameBox.required = false;
    document.getElementById("dots").style.visibility = "hidden";
    switchText.innerHTML = 'New here? <span>Create account</span>';
  } else {
    mode = "signup";
    authTitle.textContent = "CREATE ACCOUNT";
    accountBtn.textContent = "NEXT";
    usernameBox.style.display = "";
    usernameBox.required = true;
    document.getElementById("dots").style.visibility = "visible";
    switchText.innerHTML = 'Already have an account? <span>Log in</span>';
  }
};

// fullscreen toggle (button in the HUD)
function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().then(function () {
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock("landscape").catch(function () {});
      }
    }).catch(function () {});
  } else {
    document.exitFullscreen().catch(function () {});
  }
}

// keep the button icon in sync when fullscreen changes (including Esc)
document.addEventListener("fullscreenchange", function () {
  const btn = document.getElementById("fsBtn");
  if (btn) btn.textContent = document.fullscreenElement ? "X" : "FS";
});

// ---------- game ----------
// startGame() lives in game.js
function preloadGame() {
  console.log("preloading game assets...");
}

// waits until game.js fires "game-ready" (world + character loaded)
function waitForGameReady() {
  return new Promise(function (resolve) {
    if (window.gameReady) {
      resolve();
    } else {
      window.addEventListener("game-ready", resolve, { once: true });
    }
  });
}

// fills the HUD (name, character power and stats, location) and then starts the game
function enterGame(profile) {

  if (!profile) { alert("Could not load your profile. Please try again."); return; }

  window.player = { uid: profile.uid };   // bank.js reads window.player.uid
  document.getElementById("money").textContent = Number(profile.coins || 0).toLocaleString("en-US");
  window.dispatchEvent(new CustomEvent("player-login", { detail: profile }));
  if (window.HUD && profile) {
    let c = characters[0];
    for (let i = 0; i < characters.length; i++) {
      if (characters[i] === findCharacter(profile.character)) {
        c = characters[i];
      }
    }

    HUD.setPlayer({
      name: (profile.name || "PLAYER").toUpperCase(),
      level: 1, xp: 0,
      health: 100, maxHealth: 100,
      energy: 100, maxEnergy: 100,
      power: c.power,
      strength: c.strength,
      speed: c.speed,
      defense: c.defense,
      money: Number(profile.coins || 0)
    });
    HUD.setLocation("EARTH \u00B7 " + (profile.location || "RIVER VILLAGE"));
  }

  // FF loading bar (index.html) covers everything while the world loads; game.js then
  // waits for it to finish and goes straight into the intro
  if (window.ffLoadStart) window.ffLoadStart();

  (function waitForGame() {
    if (window.startGame) {
      startGame();                          // calls showScreen("game"), hidden under the FF bar
    } else {
      setTimeout(waitForGame, 100);
    }
  })();
}

// log out now lives in the SYSTEM menu > SETTINGS (same id)
document.getElementById("logout").onclick = async function () {
  await sb.auth.signOut();
  location.reload();
};

// the + next to the money (shop comes later)
document.getElementById("addMoneyBtn").onclick = function () {
  if (window.HUD) {
    HUD.toast("SHOP COMING SOON");
  }
};
document.getElementById("fsBtn").onclick = function () {
  console.log("fs click, fullscreenElement =", document.fullscreenElement);
  toggleFullscreen();
};

// ---------- intro ----------
const introTimers = [];

function playIntro() {
  document.getElementById("skip").classList.add("show");
  document.getElementById("logo").classList.add("run");
  showScreen("logo");

  introTimers.push(setTimeout(function () { showScreen(null); }, 6000));
  introTimers.push(setTimeout(function () { showScreen("title"); }, 7200));
  introTimers.push(setTimeout(function () { showScreen(null); }, 10200));
  introTimers.push(setTimeout(finishIntro, 11700));
}

function finishIntro() {
  for (let i = 0; i < introTimers.length; i++) {
    clearTimeout(introTimers[i]);
  }
  document.getElementById("skip").classList.remove("show");
  showScreen("auth");
}

document.getElementById("skip").onclick = finishIntro;


// ---------- start ----------
const startText    = document.getElementById("startText");
const startSpinner = document.getElementById("startSpinner");
startText.textContent = "TAP TO START";   // always shown on load; tapping connects to the server

// small spinner shown while connecting
function showStartSpinner() {
  startText.hidden = true;
  startSpinner.hidden = false;
}
function hideStartSpinner() {
  startText.hidden = false;
  startSpinner.hidden = true;
}

// stops a request that never answers from leaving the spinner up forever
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise(function (_, reject) { setTimeout(function () { reject(new Error("timeout")); }, ms); })
  ]);
}

// resolves once game.js has its WebSocket to the game server open (game.js sets window.serverOpen)
function waitForServer() {
  return new Promise(function (resolve) {
    if (window.serverOpen) resolve();
    else window.addEventListener("server-open", resolve, { once: true });
  });
}

const CONNECT_TIMEOUT = 15000;   // ms to wait for the server before showing the network error

// network error box (#netBox in index.html): RETRY reloads the page so the connection is made again, EXIT closes the game
const netBox   = document.getElementById("netBox");
const netRetry = document.getElementById("netRetry");
const netExit  = document.getElementById("netExit");
function showNetError() { netBox.hidden = false; }

netRetry.onclick = function () {
  location.reload();
};

netExit.onclick = function () {
  netBox.hidden = true;
  window.close();   // browsers only close tabs that the script itself opened
  // if the tab is still open, show a message instead
  setTimeout(function () {
    const note = document.createElement("div");
    note.style.cssText = "position:fixed;inset:0;z-index:100002;display:flex;align-items:center;" +
      "justify-content:center;background:#000;color:#f2f4ff;font:900 16px Orbitron,system-ui,sans-serif;letter-spacing:.2em";
    note.textContent = "YOU CAN CLOSE THIS TAB";
    document.body.appendChild(note);
  }, 300);
};

let starting = false;
async function beginStart() {
  if (starting) return;          // ignore extra taps while connecting
  starting = true;
  showStartSpinner();            // immediate feedback

  if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().then(function () {
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock("landscape").catch(function () {});
      }
    }).catch(function () {});
  }

  preloadGame();

  let profile;
  let step = "login library";
  try {
    await withTimeout(loadSupabase(), CONNECT_TIMEOUT);   // login library
    step = "game code";
    await window.loadGame();                               // game code: 3D engine + server connection (loader.js)
    step = "server connection";
    await withTimeout(waitForServer(), CONNECT_TIMEOUT);   // game server (WebSocket) is open
    step = "login check";
    profile = await withTimeout(restoreSession(), CONNECT_TIMEOUT); // login check (Supabase)
  } catch (e) {
    console.log("start failed at step:", step, "-", e && (e.message || e));   // shows in the browser console
    hideStartSpinner();
    starting = false;
    showNetError();              // could not connect: RETRY / EXIT
    return;
  }

  hideStartSpinner();
  starting = false;
  if (profile) {
    enterGame(profile);
  } else {
    playIntro();
  }
}

document.getElementById("start").onclick = function () {
  beginStart();
};

function setHud(mode) {
  document.body.dataset.hud = mode;
  localStorage.setItem("hud", mode);
  document.querySelectorAll("#hudOptions .hex").forEach(b =>
    b.classList.toggle("active", b.dataset.mode === mode));
}
document.getElementById("hudHex").onclick = () =>
  document.getElementById("hudOptions").classList.toggle("open");
document.querySelectorAll("#hudOptions .hex").forEach(b => b.onclick = () => {
  setHud(b.dataset.mode);
  document.getElementById("hudOptions").classList.remove("open");
});
setHud(localStorage.getItem("hud") || "normal");

   document.getElementById("bagBtn").onclick = function () {
     document.getElementById("orbScreen").classList.add("h-open");
     document.querySelector('.h-tab[data-pane="itemsPane"]').click();
   };

// SOCIAL button: opens and closes the social panel
let activeCall = null;
let callStart = 0;

document.getElementById("socialBtn").addEventListener("pointerdown", function (e) {
  e.preventDefault();
  e.stopPropagation();
  if (socialFrame.classList.contains("show")) {
    closeSocial();
  } else {
    socialFrame.classList.add("show");
    MiniCall.hide();                  // hide mini box when panel opens
  }
});

function closeSocial() {
  socialFrame.classList.remove("show");
  if (activeCall) MiniCall.show(activeCall, null, callStart);
}

window.addEventListener("message", function (e) {
  if (e.data === "social-close") closeSocial();
  if (e.data && e.data.type === "call-start") {
    activeCall = e.data.name;
    callStart = Date.now();
  }
  if (e.data && e.data.type === "call-end") {
    activeCall = null;
    MiniCall.hide();
  }
});

socialFrame.addEventListener("pointerdown", function (e) {
  if (e.target === socialFrame) closeSocial();
});

MiniCall.onOpen = function () {
  socialFrame.classList.add("show");
  MiniCall.hide();
};

MiniCall.onEnd = function (name) {
  activeCall = null;
  // tell the social page to end the call too
  socialFrame.querySelector("iframe").contentWindow.postMessage("call-ended-remote", "*");
  console.log("call ended with", name);
};