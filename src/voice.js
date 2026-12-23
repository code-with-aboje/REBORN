// PROXIMITY VOICE (peer to peer, WebRTC)
//
// The server decides who this player connects to (the closest players in range, a few at most)
// and tells us with "voice_peers". We open one audio connection to each of them, and fade each
// voice by distance on our side. The range, the peer cap and the ICE servers all come from
// server.js ("voice_config"), so VOICE_RANGE lives in exactly one place.
//
// Two separate switches: the SPEAKER button is for hearing, the MIC button is for talking.
// We are in voice while either one is on. The mic is only asked for when the mic button is used.
//
// Handshake rule: of two players, the one with the LOWER id sends the offer. No collisions.

import { sfxMul, onAudioChange } from "./audiosettings.js";   // SOUND switch + EFFECTS slider from the settings screen

export function initVoice({ socket, getMyId, getListener, getPeerPos, toast = () => {} }) {
  let cfg = null;               // { range, maxPeers, iceServers } from the server
  let ctx = null;               // Web Audio context
  let master = null;            // every voice goes through this, so the SOUND switch / EFFECTS slider can mute it
  let micStream = null, micTrack = null;
  let joined = false, micBusy = false;
  let speakerOn = false, micOn = false;
  let wanted = new Set();       // ids the server wants us connected to
  const peers = new Map();      // id -> { id, pc, ice, sender, el, nodes, initiator }
  const failures = new Map();   // id -> failed connection count

  const sendWS = obj => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(obj)); };
  const signal = (to, data) => sendWS({ type: "voice_signal", to, data });
  const plain = d => ({ type: d.type, sdp: d.sdp });

  // ---- volume by distance: full close up, smooth fade, silent at the range ----
  function fade(d) {
    const R = cfg.range, near = R * 0.1;     // full volume inside 10% of the range
    if (d <= near) return 1;
    if (d >= R) return 0;
    const t = (d - near) / (R - near);
    return 1 - t * t * (3 - 2 * t);          // smoothstep: no sudden drop at either end
  }

  // ---- connections ----
  function makePeer(id) {
    const pc = new RTCPeerConnection({ iceServers: cfg.iceServers });
    const peer = { id, pc, ice: [], sender: null, el: null, nodes: null, initiator: getMyId() < id };
    pc.onicecandidate = e => { if (e.candidate) signal(id, { candidate: e.candidate }); };
    pc.ontrack = e => playRemote(peer, e.streams[0] || new MediaStream([e.track]));
    pc.onconnectionstatechange = () => onState(peer);
    peers.set(id, peer);
    return peer;
  }

  function closePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    peers.delete(id);
    p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null;
    try { p.pc.close(); } catch (e) {}
    if (p.nodes) for (const n of Object.values(p.nodes)) { try { n.disconnect(); } catch (e) {} }
    if (p.el) p.el.srcObject = null;
  }

  async function startOffer(peer) {
    try {
      // one audio line, both directions. The mic (if we have one) is attached now, or later with replaceTrack
      const tx = peer.pc.addTransceiver(micTrack || "audio", { direction: "sendrecv" });
      peer.sender = tx.sender;
      await peer.pc.setLocalDescription();
      signal(peer.id, { sdp: plain(peer.pc.localDescription) });
    } catch (e) { console.log("voice: offer failed", e); }
  }

  async function flushIce(peer) {
    for (const c of peer.ice.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
  }

  async function onSignal(from, data) {
    if (!joined || !cfg || !data) return;
    let peer = peers.get(from);
    try {
      if (data.retry) {                                        // he gave up on the connection: start a new one
        if (peer && peer.initiator) { closePeer(from); reconnect(from); }
        return;
      }
      if (data.sdp && data.sdp.type === "offer") {
        if (peer && peer.pc.remoteDescription) { closePeer(from); peer = null; }   // he started over
        if (!peer) peer = makePeer(from);
        await peer.pc.setRemoteDescription(data.sdp);
        const tx = peer.pc.getTransceivers().find(t => t.receiver.track.kind === "audio");
        peer.sender = tx.sender;
        tx.direction = "sendrecv";
        if (micTrack) await tx.sender.replaceTrack(micTrack);
        await peer.pc.setLocalDescription();
        signal(from, { sdp: plain(peer.pc.localDescription) });
        await flushIce(peer);
      } else if (data.sdp && data.sdp.type === "answer") {
        if (!peer) return;
        await peer.pc.setRemoteDescription(data.sdp);
        await flushIce(peer);
      } else if (data.candidate) {
        if (!peer) peer = makePeer(from);                      // can arrive just before the offer
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate).catch(() => {});
        else peer.ice.push(data.candidate);
      }
    } catch (e) { console.log("voice: signal failed", e); }
  }

  function onState(peer) {
    if (peers.get(peer.id) !== peer) return;
    const s = peer.pc.connectionState;
    if (s === "connected") failures.delete(peer.id);
    if (s !== "failed") return;
    const n = (failures.get(peer.id) || 0) + 1;
    failures.set(peer.id, n);
    closePeer(peer.id);
    if (n > 3) return console.warn("voice: can't connect to", peer.id, "(probably needs a TURN server)");
    if (peer.initiator) setTimeout(() => reconnect(peer.id), 1000 * n);
    else signal(peer.id, { retry: true });
  }

  function reconnect(id) {
    if (!joined || !cfg || !wanted.has(id) || peers.has(id)) return;
    startOffer(makePeer(id));
  }

  // the server sent a new list of who we should be connected to
  function onPeers(ids) {
    if (!joined || !cfg) return;
    wanted = new Set(ids);
    for (const id of [...peers.keys()]) if (!wanted.has(id)) { closePeer(id); failures.delete(id); }
    for (const id of wanted) {
      if (peers.has(id)) continue;
      const peer = makePeer(id);
      if (peer.initiator) startOffer(peer);                    // the other side waits for our offer
    }
  }

  function getMaster() {
    if (!master) { master = ctx.createGain(); master.gain.value = volume(); master.connect(ctx.destination); }
    return master;
  }
  const volume = () => speakerOn ? sfxMul() : 0;               // speaker off: you hear nobody
  const applyVolume = () => { if (master) master.gain.value = volume(); };
  onAudioChange(applyVolume);

  // ---- playing a voice: stream -> pan (left/right) -> volume -> speakers ----
  function playRemote(peer, stream) {
    if (peer.nodes) return;
    // Chrome only feeds Web Audio from a remote stream while an element also holds it (muted, so no double sound)
    const el = new Audio();
    el.srcObject = stream;
    el.muted = true;
    el.play().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const panner = ctx.createPanner();
    panner.panningModel = "equalpower";
    panner.distanceModel = "linear";
    panner.rolloffFactor = 0;                                  // the panner only does direction. Distance volume is fade()
    const gain = ctx.createGain();
    gain.gain.value = 0;                                       // silent until we know where he is
    src.connect(panner); panner.connect(gain); gain.connect(getMaster());
    peer.el = el;
    peer.nodes = { src, panner, gain };
  }

  function setPos(node, p) {
    if (node.positionX) { node.positionX.value = p.x; node.positionY.value = p.y; node.positionZ.value = p.z; }
    else node.setPosition(p.x, p.y, p.z);
  }
  function setListener(L) {
    const l = ctx.listener;
    if (l.positionX) {
      l.positionX.value = L.x; l.positionY.value = L.y; l.positionZ.value = L.z;
      l.forwardX.value = L.fx; l.forwardY.value = L.fy; l.forwardZ.value = L.fz;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      l.setPosition(L.x, L.y, L.z);
      l.setOrientation(L.fx, L.fy, L.fz, 0, 1, 0);
    }
  }

  // 20 times a second: where am I, where is each speaker, how loud should he be
  setInterval(() => {
    if (!joined || !cfg || !ctx) return;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const L = getListener();
    if (!L) return;
    setListener(L);
    const now = ctx.currentTime;
    for (const peer of peers.values()) {
      if (!peer.nodes) continue;
      const P = getPeerPos(peer.id);
      let g = 0;
      if (P) {
        g = fade(Math.hypot(P.x - L.x, P.y - L.y, P.z - L.z));
        setPos(peer.nodes.panner, P);
      }
      peer.nodes.gain.gain.setTargetAtTime(g, now, 0.06);      // glide, so no clicks
    }
  }, 50);

  // ---- speaker, microphone, join, leave ----
  // must be called straight from a tap: browsers only start audio after one
  function ready() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!window.RTCPeerConnection || !AC) { toast("VOICE NOT SUPPORTED HERE"); return false; }
    if (socket.readyState !== WebSocket.OPEN) return false;
    ctx = ctx || new AC();
    ctx.resume().catch(() => {});
    return true;
  }

  // join or leave so that it matches the two switches
  function sync() {
    applyVolume();
    const want = speakerOn || micOn;
    if (want && !joined) {
      joined = true;
      sendWS({ type: "voice_join" });                          // the server answers with voice_config, then voice_peers
    } else if (!want && joined) {
      joined = false;
      wanted = new Set();
      sendWS({ type: "voice_leave" });
      for (const id of [...peers.keys()]) closePeer(id);
    }
    emit();
  }

  function setSpeaker(on) {
    if (on && !ready()) return;
    speakerOn = !!on;
    sync();
  }

  // turning the mic off really releases it, so the phone's "mic in use" sign goes away
  function stopMic() {
    for (const p of peers.values()) if (p.sender) p.sender.replaceTrack(null).catch(() => {});
    if (micStream) micStream.getTracks().forEach(t => t.stop());
    micStream = micTrack = null;
    micOn = false;
  }

  async function setMic(on) {
    if (micBusy || !!on === micOn) return;
    if (!on) { stopMic(); return sync(); }
    if (!ready()) return;
    if (!navigator.mediaDevices) return toast("MIC NOT SUPPORTED HERE");
    micBusy = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (socket.readyState !== WebSocket.OPEN) return stream.getTracks().forEach(t => t.stop());
      micStream = stream;
      micTrack = stream.getAudioTracks()[0];
      micOn = true;
      for (const p of peers.values()) if (p.sender) p.sender.replaceTrack(micTrack).catch(() => {});
      sync();
    } catch (e) {
      toast("MIC BLOCKED");
    } finally { micBusy = false; }
  }

  const toggle = () => setMic(!micOn);                         // the mic button
  const toggleSpeaker = () => setSpeaker(!speakerOn);          // the speaker button
  const join = () => { setSpeaker(true); return setMic(true); };
  function leave() { speakerOn = false; stopMic(); sync(); }

  // mic button: live | muted (only listening) | off (not in voice)
  function state() { return micOn ? "live" : joined ? "muted" : "off"; }
  function emit() {
    const btn = document.getElementById("micBtn");
    if (btn) btn.dataset.voice = state();                      // off | muted | live  (style it with CSS)
    const spk = document.getElementById("speakerBtn");
    if (spk) { spk.dataset.on = speakerOn ? "1" : "0"; spk.setAttribute("aria-pressed", String(speakerOn)); }
    window.dispatchEvent(new CustomEvent("voice-state", { detail: { state: state(), speaker: speakerOn } }));
  }

  // ---- server messages ----
  socket.addEventListener("message", ev => {
    if (typeof ev.data !== "string" || !ev.data.includes('"voice_')) return;   // cheap filter: don't parse every movement message
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.type === "voice_config") cfg = { range: m.range, maxPeers: m.maxPeers, iceServers: m.iceServers };
    else if (m.type === "voice_peers") onPeers(m.peers || []);
    else if (m.type === "voice_signal") onSignal(m.from, m.data);
  });
  socket.addEventListener("close", () => {
    for (const id of [...peers.keys()]) closePeer(id);
    joined = false;
    speakerOn = false;
    stopMic();
    emit();
  });

  const btn = document.getElementById("micBtn");
  if (btn) btn.addEventListener("click", toggle);
  const spk = document.getElementById("speakerBtn");
  if (spk) spk.addEventListener("click", toggleSpeaker);
  emit();

  const api = { join, leave, toggle, toggleSpeaker, setSpeaker, setMuted: m => setMic(!m), isMuted: () => !micOn, state };
  window.Voice = api;
  return api;
}