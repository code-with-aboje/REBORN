// server/ranks.js  (put this file next to server.js)
// Planet Doom ranking. The SERVER awards everything, the game only displays it.
//  - lifetime kills never reset and gate Apex (1,000,000 kills)
//  - RP moves players through Bronze 1 ... Mythic 3, and soft-resets every season (see rollover_season in the SQL)
// Keep APEX_RP the same as RANKS[Apex].at in profile.html.
export const RP_KILL = 10;        // RP for a kill
export const RP_DEATH = -5;       // dying costs a little RP
export const RP_PER_MIN = 1;      // RP for every full minute alive (paid when you die)
export const RP_MIN_CAP = 10;     // at most this many minutes count per life (no parking for hours)
export const APEX_RP = 5700;      // RP where Apex starts
export const APEX_KILLS = 1_000_000;

// s = the player's socket. Changes s.kills and s.rp and marks him to be saved.
export function award(s, { kills = 0, died = false, aliveMs = 0 }) {
  const mins = Math.min(RP_MIN_CAP, Math.floor(aliveMs / 60000));
  s.kills = (s.kills || 0) + kills;
  let rp = (s.rp || 0) + kills * RP_KILL + mins * RP_PER_MIN + (died ? RP_DEATH : 0);
  rp = Math.max(0, rp);                                    // can't go under Bronze 1
  if (s.kills < APEX_KILLS) rp = Math.min(rp, APEX_RP - 1); // held at the top of Mythic 3 until 1M kills
  s.rp = rp;
  s.rankDirty = true;
}