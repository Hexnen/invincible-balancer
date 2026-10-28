/* Dice layer of the Invincible simulator (pure JS, no Foundry). Rules: book ch.4 "Rolling Dice".
   A roll is a pool of d6 (never fewer than 1). Each 6 is a success, each 1 is a "bane". Pushing re-rolls every die that is neither 6 nor 1 (all dice
   count afterwards) and each 1 showing AFTER the push costs 1 stress (ones from the first roll do not). */

/* seedable PRNG (mulberry32): same seed, same fight */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const d6 = (r) => 1 + Math.floor(r() * 6);

/* pool size: at least one die */
export const MAX_DICE = 100;
export const poolSize = (n) => (Number.isFinite(n) ? Math.min(MAX_DICE, Math.max(1, Math.floor(n))) : n === Infinity ? MAX_DICE : 1);      // NaN / -Infinity = 1 die, Infinity = MAX_DICE (the combat core also warns)

/* roll a pool; returns { dice, sixes, ones, pushed, stress } */
export function roll(r, pool) {
  const dice = Array.from({ length: poolSize(pool) }, () => d6(r));
  return tally(dice, false, 0);
}

function tally(dice, pushed, stress) {
  let sixes = 0, ones = 0;
  for (const d of dice) { if (d === 6) sixes++; else if (d === 1) ones++; }
  return { dice, sixes, ones, pushed, stress };
}

/* push: re-roll dice that are not 6 or 1; stress = number of 1s after the push (not counting earlier ones) */
export function push(r, res) {
  if (res.pushed) return res;
  const dice = res.dice.map((d) => (d === 6 || d === 1 ? d : d6(r)));
  const before = res.dice.filter((d) => d === 1).length;
  const after = dice.filter((d) => d === 1).length;
  // dice that were 1 stay 1 and are not re-rolled; the stress is for every 1 showing after the push (book: "each 1 rolled after a push")
  return tally(dice, true, after - before > 0 ? after - before : 0);
}

/* opposed roll: every defender 6 cancels one attacker 6. Attacker wins only with strictly more sixes left than the defender has
   (book: roll successfully AND more sixes than the adversary; a tie fails). Returns the surplus sixes (0 = attacker failed). */
export function opposed(attackSixes, defendSixes) {
  const net = attackSixes - defendSixes;
  return net > 0 ? net : 0;
}

/* exact P(at least one 6) with n dice, used by the tests and later by the fast model */
export const pHit = (n) => 1 - Math.pow(5 / 6, poolSize(n));
