// src/audiosettings.js
// Keeps the SOUND / MUSIC / EFFECTS values from the settings screen (hud.js sends "hud:setting" events).
// Every sound file asks this module how loud it should be, so the Sound switch really mutes the game.
// The default slider values (music 70, effects 80) mean "as loud as before": the multiplier is 1.
const S = { sound: true, music: 70, sfx: 80 };
const subs = [];

document.addEventListener("hud:setting", e => {
  const d = e.detail || {};
  if (!(d.key in S)) return;
  S[d.key] = d.value;
  subs.forEach(f => f(S));
});

export const sfxMul = () => (S.sound ? S.sfx / 80 : 0);       // gun, kill, coin, portal, announcer
export const musicMul = () => (S.sound ? S.music / 70 : 0);   // background music
export const soundOn = () => S.sound;
export function onAudioChange(fn) { subs.push(fn); }