/* ROLLS of the combat core: dice pools, pushing, opposed rolls (book ch.4 "Rolling Dice" / "Pushing Your Roll" / "Opposed Rolls"). Split out of combat.mjs verbatim; combat.mjs imports it back. */
import { d6, roll as diceRoll } from "./dice.mjs";
import * as Crits from "./crits.mjs";
import { warn, bindState, hook, getStatus, policyOf } from "./combat.mjs";
import { addStress } from "./damage.mjs";

/* ------------------------------------------------------------------ rolling ------------------------------------------------------------------ */

/* a dice pool is a finite number of dice, at least 1 (ch.4 "Rolling Dice") and in practice far below MAX_POOL: NaN / Infinity from a broken model must not silently roll nothing or crash */
const MAX_POOL = 60;
function safePool(state, c, n, what) {
  if (Number.isFinite(n)) { if (n <= MAX_POOL) return n; warn(state, `${c.name ?? c.id}: dice pool ${n} (${what}) capped at ${MAX_POOL}`); return MAX_POOL; }
  const r = n === Infinity ? MAX_POOL : 1;
  warn(state, `${c.name ?? c.id}: dice pool ${String(n)} (${what}) read as ${r}`);
  return r;
}

/* roll a pool: adds diceBonus hooks, crit penalties, pending orders; pushes by policy (ch.4 "Pushing Your Roll").
   opts: { kind, attr, push: "auto"|"never"|"always", target, offer, attackerKind, passive, defend, bonus, need, value, defSixes } */
function rollPool(state, c, pool, opts = {}) {
  bindState(state, c);
  const kind = opts.kind ?? "other", attr = opts.attr ?? null;
  let n = pool + (opts.bonus ?? 0);
  {
    const info = { involvesObsession: opts.involvesObsession, strangers: opts.strangers, vehicle: opts.vehicle, grapple: opts.grapple, charge: opts.charge, kind, attr, target: opts.target, offer: opts.offer, attackerKind: opts.attackerKind, source: opts.source, mental: opts.mental, surprise: opts.surprise, lying: opts.lying, purpose: opts.purpose, subject: opts.subject, noStatusPenalty: opts.noStatusPenalty };
    for (const v of hook(c, "diceBonus", info)) if (typeof v === "number") n += v;
  }
  if (c.flags.nextRollBonus) {                                    // ally-granted bonus on the next roll
    if (c.flags.nextRollBonusRound === undefined || c.flags.nextRollBonusRound === state.round) n += c.flags.nextRollBonus;
    c.flags.nextRollBonus = 0; c.flags.nextRollBonusRound = undefined;
  }
  for (const st of c.statuses) {                                   // statuses carrying dice (data.dice {n, kinds, exceptKinds, once})
    const d = st.data?.dice; if (!d || typeof d !== "object") continue;
    if (d.kinds && !d.kinds.includes(kind)) continue;
    if (d.exceptKinds && d.exceptKinds.includes(kind)) continue;
    n += d.n; if (d.once) st.data.dice = null;
  }
  if (attr) n -= Crits.critPenalty(c, attr);                      // ch.4 "Critical Injuries": penalties apply to rolls of those attributes
  if (kind !== "initiative" && kind !== "resist" && kind !== "push-check" && !opts.defend && c.statuses.length) {
    const o = getStatus(c, "order");                              // ch.4 "Giving Orders": +1 die per 6 to one later roll
    if (o) { n += o.data.dice; c.statuses = c.statuses.filter((s) => s !== o); }
  }
  n = safePool(state, c, n, `${kind}${attr ? " " + attr : ""}`);
  const r = state.rng;
  const first = diceRoll(r, n);
  const res = { dice: first.dice, sixes: first.sixes, ones: first.ones, stress: 0, pushed: 0, pool: first.dice.length };
  // ch.4 "Pushing": not passive, not as defender in an opposed roll, not stressed out; normally once
  const mode = opts.push ?? "auto";
  if (mode === "never" || opts.passive || opts.defend || kind === "initiative") return res;
  const maxPushes = Math.max(1 + (c.flags.extraPushes ?? 0), c.flags.maxPush?.[attr] ?? 1);     // talents may allow two pushes
  if (c.flags.pushBlock && c.flags.pushBlock.some((f) => f(c, { kind, attr, opts }))) return res;
  while (res.pushed < maxPushes && !c.stressedOut) {
    const want = mode === "always" ? true : policyOf(state, c).shouldPush(state, c, res, { need: opts.need ?? 1, value: opts.value, kind, defSixes: opts.defSixes ?? 0, opts });
    if (!want) break;
    pushDice(state, c, res);
  }
  return res;
}

/* ch.4 "Pushing Your Roll": re-roll every die that is neither 6 nor 1; each 1 that appears after the re-roll = 1 stress */
function pushDice(state, c, res) {
  const r = state.rng;
  let newOnes = 0, sixes = 0, ones = 0;
  const dice = res.dice;
  for (let i = 0; i < dice.length; i++) {
    let d = dice[i];
    if (d !== 6 && d !== 1) { d = d6(r); dice[i] = d; if (d === 1) newOnes++; }
    if (d === 6) sixes++; else if (d === 1) ones++;
  }
  for (const v of hook(c, "adjustPushStress", { stress: newOnes, roll: res })) if (typeof v === "number") newOnes = v;      // MOD-TALENTS: contract shape adjustPushStress(c, { stress }, ctx) (Indomitable)
  res.sixes = sixes; res.ones = ones; res.pushed++; res.stress += newOnes;
  c.stats.pushes++;
  if (newOnes) addStress(state, c, newOnes);
}

/* ch.4 "Opposed Rolls": defender (passive, cannot push) sixes cancel the attacker's; attacker needs strictly more. opts: attr, defAttr, dice, defDice, kind, defKind, push */
function opposedRoll(state, a, d, opts = {}) {
  const defAttr = opts.defAttr ?? opts.attr;
  const dr = rollPool(state, d, d.attrs[defAttr] + (opts.defDice ?? 0), { kind: opts.defKind ?? "other", attr: defAttr, push: "never", defend: true, target: a, ...(opts.defExtra ?? {}) });
  const ar = rollPool(state, a, a.attrs[opts.attr] + (opts.dice ?? 0), { kind: opts.kind ?? "other", attr: opts.attr, push: opts.push ?? "auto", target: d, need: dr.sixes + 1, defSixes: dr.sixes, value: opts.value });
  const surplus = Math.max(0, ar.sixes - dr.sixes);
  return { win: surplus > 0, surplus, att: ar, def: dr };
}

export { safePool, rollPool, opposedRoll };
