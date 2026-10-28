/* Critical injuries (book ch.4 "Damage": Critical Injuries table, Multiple Crits, Rallying, Broken NPCs).
   Penalties are dice modifiers stored with the combatant (c.crits) and applied in every roll pool of that attribute. Only the worst modifier per
   attribute counts (ch.4 "Multiple Crits"). Names are the table's short names; effects are encoded as numbers. */

const FAS = ["fighting", "agility", "strength"];
const RIP = ["reason", "intuition", "presence"];
const pen = (list, n) => Object.fromEntries(list.map((a) => [a, n]));

/* index = roll result (1..13). unconscious: knocked out, cannot rally (ch.4 "Rallying": 9+). dying: dies unless stabilised. dead: 12+. */
export const CRIT_TABLE = [
  null,
  { n: 1, id: "torn-suit", pen: {} },
  { n: 2, id: "bruised", pen: pen(FAS, 2) },
  { n: 3, id: "bloodied", pen: pen(RIP, 2) },
  { n: 4, id: "beaten-up", pen: pen(FAS, 2) },
  { n: 5, id: "concussed", pen: pen(RIP, 2) },
  { n: 6, id: "battered", pen: pen(FAS, 2) },
  { n: 7, id: "crushed-arm", pen: pen(FAS, 2), arm: true },
  { n: 8, id: "crushed-leg", pen: pen(FAS, 1), leg: true },               // ground movement becomes a full action
  { n: 9, id: "cracked-skull", pen: pen(RIP, 2), unconscious: true },
  { n: 10, id: "crushed", pen: pen(FAS, 2), unconscious: true, dying: true },
  { n: 11, id: "skewered", pen: { ...pen(FAS, 2), ...pen(RIP, 2) }, unconscious: true, dying: true },
  { n: 12, id: "head-crushed", pen: {}, unconscious: true, dead: true },
  { n: 13, id: "torn-apart", pen: {}, unconscious: true, dead: true },     // 13+
];

export const MAX_CRIT = 13;

/* Resolve a crit roll. `raw` = D6 + damage bonus (excess damage, or damage while broken, or deadly hit bonus), `prior` = crits already suffered.
   Rule (ch.4 "Multiple Crits"): +1 per previous crit; a result equal to or lower than the worst crit already suffered becomes one step worse than it.
   Example from the book: battered (6) already, raw 3 -> 4 -> shifted to 7 (crushed arm). `cap` implements the family-friendly cap (ch.4 "Graphic Injuries"). */
export function resolveCrit(raw, prior = [], cap = MAX_CRIT) {
  let n = raw + prior.length;
  if (prior.length) {
    let worst = 0;
    for (const p of prior) if (p.n > worst) worst = p.n;
    if (n <= worst) n = worst + 1;
  }
  n = Math.max(1, Math.min(MAX_CRIT, n));
  if (n > cap) n = cap;
  return CRIT_TABLE[n];
}

/* a stored crit record */
export const makeCrit = (entry, extra = {}) => ({ n: entry.n, id: entry.id, ...extra });

/* dice penalty to a roll of `attr`: worst modifier among all crits ("not cumulative") */
export function critPenalty(c, attr) {
  const crits = c.crits;
  if (!crits || crits.length === 0) return 0;
  let worst = 0;
  for (const k of crits) {
    const p = CRIT_TABLE[k.n].pen[attr];
    if (p > worst) worst = p;
  }
  return worst;
}

export const hasCrit = (c, id) => !!c.crits && c.crits.some((k) => k.id === id);
export const isUnconscious = (c) => !!c.crits && c.crits.some((k) => CRIT_TABLE[k.n].unconscious);
export const isDying = (c) => !!c.crits && c.crits.some((k) => CRIT_TABLE[k.n].dying);
export const isDeadCrit = (c) => !!c.crits && c.crits.some((k) => CRIT_TABLE[k.n].dead);
/* ch.4 "Rallying": a broken character can get up unless a cracked skull (9) or worse was suffered */
export const canRally = (c) => !isUnconscious(c);
/* crushed leg: ground movement is a full action */
export const legsHurt = (c) => hasCrit(c, "crushed-leg");
