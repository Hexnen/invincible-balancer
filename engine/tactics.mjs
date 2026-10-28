/* TACTICS v1: the decision policy of the simulator (what to do, never how the rules work: that is combat.mjs).
   makePolicy(params) returns a policy object. All tunables are in ONE object, DEFAULT_PARAMS, so the advisor can search over them.

   Units: every score is in "Health points of expected swing". An attack scores its expected damage after armor (hit chance from the exact binomial
   convolution of the attacker's and the defender's six counts, plus the Double Damage stunt on surplus sixes), multiplied by focus-fire and threat factors,
   plus a finisher bonus when the hit is likely to break the target. Effect models can hint with `offer.score(state, c, target)` in the same units
   (scaled by params.modelScoreWeight). Offers without hint get a default by `kind` from the attribute/dice/damage fields.

   Policy interface used by combat.mjs:
     chooseAction(state, c) -> { offer, target } | null      pick the best affordable (offer, target) or null to end the turn
     shouldPush(state, c, res, info) -> bool                 push rule (see params.minPushP, resolveReserve, stressCost)
     stunts(state, att, target, extra, options, spec) -> ids spend extra sixes, best value first
     interrupt(state, def, event, candidates) -> candidate|null   block / dodge / model interrupt (keeps a quick action only if worth it)
     holdOff(state, entry, order, i, candidates) -> index|-1
     flee(state, c) -> bool ; helpers(state, att, spec, cands, target) -> [allies] ; dodgeMove(state, c, n, attacker) -> zone|null */

import { pHit } from "./dice.mjs";
import * as Z from "./zones.mjs";
import { critPenalty } from "./crits.mjs";

export const DEFAULT_PARAMS = {
  focusFire: 0.8,            // multiplier growth for targets with low Health fraction
  threatWeight: 0.5,         // preference for dangerous targets
  finisherWeight: 1.0,       // bonus for likely breaking a target (times its threat)
  saveQuickWeight: 0.5,      // value of keeping the last quick action for block/dodge (times expected incoming damage)
  quickOpportunity: 0.4,     // cost of spending the quick action on an interrupt while the own turn is still to come
  minScore: 0.05,            // do nothing below this
  minPushP: 0.2,             // push only if it turns a failure into success with at least this probability
  resolveReserve: 0,         // never push if Resolve is at or below this (the engine already forbids pushing at 0)
  stressCost: 0.35,          // value of one point of stress when deciding to push
  pushForStunts: false,      // push for extra sixes when the roll already succeeded
  npcMinP: 0.35,             // plain NPCs push only when this likely to succeed
  modelScoreWeight: 1.0,     // weight of effect-model score hints
  buffHintWeight: 1.0,       // [tactics] extra weight of the hints of "buff" offers (they tend to be optimistic: a plan / windup is only worth what the team / next attack gets out of it)
  unknownDamage: 3,          // assumed damage of model attacks that give no number
  positionValue: 0.8,        // [tactics] share of the best attack available from a destination that a move is worth when the attack cannot follow this turn
  approachValue: 0.3,        // value per zone of closing in when no attack is possible yet
  objectiveValue: 2.2,       // value of one challenge point (one 6)
  banterValue: 0.45,         // value of one stress dealt by banter
  resolveValue: 0.5,         // value of one Resolve recovered
  recoverBelow: 0.34,        // recover Resolve only below this fraction
  grappleValue: 1.2,         // [legacy] flat floor of a grapple (times hit chance); the real value is grappleScore() below
  grappleWeight: 1.0,        // [tactics] multiplier of the lock-down valuation of a grapple (0 = old behaviour: nearly never grapples)
  grappleHurdle: 1.0,        // [tactics] Health points a grab must be worth before it is chosen: between equal fighters it is a wash (measured), so only a clear edge (STRENGTH gap, Extra Limb(s), a dangerous weak-STRENGTH target, allies that profit) grapples
  grappleDeny: 0.6,          // [tactics] share of the held target's threat that is really denied per round (it can still use non body actions)
  grappleHoldMax: 3,         // [tactics] cap of the expected number of rounds a grapple holds
  allyBoostWeight: 0.7,      // [tactics] weight of the extra damage allies deal to a restrained target (+2 dice, no block / dodge)
  stallGrace: 1,             // [tactics] rounds without any Health lost by anybody before the stalemate pressure starts
  stallAttackBonus: 0.8,     // [tactics] per pressure round: bonus (Health points) added to every damaging attack
  stallDecay: 0.8,           // [tactics] per pressure round: non-damaging offers (control / buff / banter / grapple) are divided by 1 + stallDecay * pressure
  repeatDecay: 0.35,         // [tactics] a non-damaging offer repeated k times in a row without any Health lost is divided by 1 + repeatDecay * k
  stallPressureMax: 10,
  defendGrapple: true,       // [tactics] value block / dodge against a grapple by the lock it avoids (false = old behaviour: never defend)
  summonDiscount: 0.5,       // [tactics] a minion group whose master is alive (and can be attacked instead) is worth this share: it is re-summoned, the master's break removes it for good
  dependentHorizon: 2.5,     // [tactics] rounds of a dependent group's threat that a master's removal is worth
  dependentShare: 1.0,       // [tactics] weight of the progress toward breaking a master with dependents (share of its damage / Health times their value)
  regenSoft: 0,              // [tactics] while the team damage out-paces regeneration the attack keeps 1 - regenSoft * regen / damage of its value (damage arrives in bursts)
  regenFloor: 0.12,          // [tactics] an attack that cannot out-damage the target's regeneration keeps at least this share of its value
  protectWeight: 0.35,       // [tactics] bonus for hitting an enemy that currently threatens the weakest ally in reach (times that ally's missing Health share)
  shieldStress: 0.35,         // [tactics] value of one Resolve point when a stress-paid auto-miss defence (Quick Travel, phase-dodge) is weighed against the damage it prevents (replaces the effect model's flat hint)
  shieldScarcity: 3,       // [tactics] that value grows by this factor times the share of Resolve already spent (a stressed-out character loses its powers)
  helpEnabled: true,
  holdOff: "never",          // "never" | "smart"
  fleeProb: { npc: 0.5, minions: 0.5, major: 0 },   // chance to flee when stressed out (ch.4 "Stressed Out")
  stuntValues: { knockback: 0.6, trap: 0.4, disarm: 0.7, slam: 0.3, custom: 0.5, deadlyHero: 2.5 },
  dodgeMoveAway: true,
};

/* ------------------------------------------------------------------ probability helpers ------------------------------------------------------------------ */

const MAXN = 40;
const PMF = [], CDF = [];                  // PMF[n][k] = P(k sixes in n dice), CDF[n][k] = P(<= k)
(function init() {
  for (let n = 0; n <= MAXN; n++) {
    const row = new Array(n + 1).fill(0);
    if (n === 0) row[0] = 1;
    else { const prev = PMF[n - 1]; for (let k = 0; k <= n; k++) row[k] = (k <= n - 1 ? prev[k] * 5 / 6 : 0) + (k > 0 ? prev[k - 1] / 6 : 0); }
    PMF.push(row);
    const c = []; let s = 0; for (const p of row) { s += p; c.push(s); }
    CDF.push(c);
  }
})();
const cdf = (n, k) => (k < 0 ? 0 : k >= n ? 1 : CDF[n][k]);

/* P(attacker net sixes >= m) when attacker rolls a dice and the defender d dice (d = 0: no defense). Unpushed. */
export function pNet(a, d, m = 1) {
  a = Math.max(1, Math.min(MAXN, Math.round(a))); d = Math.max(0, Math.min(MAXN, Math.round(d)));
  let p = 0;
  for (let x = m; x <= a; x++) p += PMF[a][x] * cdf(d, x - m);
  return p;
}
/* P(Binomial(k, 1/6) >= m) */
export function pAtLeast(k, m) { if (m <= 0) return 1; k = Math.min(MAXN, k); return 1 - cdf(k, m - 1); }

/* ------------------------------------------------------------------ estimation ------------------------------------------------------------------ */

const specOf = (P, o) => o.spec ?? { kind: o.attr === "fighting" ? "slugfest" : "shooting", attr: o.attr, dice: o.dice ?? 0, damage: o.damage ?? P.unknownDamage, range: o.range, sharp: false };

function attackPool(state, att, t, spec) {
  let n = att.attrs[spec.attr] + (spec.dice ?? 0) - critPenalty(att, spec.attr);
  if (spec.range && spec.range[1] > 0 && state.api.distance(att, t) < spec.range[0]) n -= 3;
  if (state.api.isRestrained(t)) n += 2;
  if (spec.wreck) { const z = state.map.zones.get(att.zone); const w = Z.WRECK[z?.terrain]; if (w) n += w[1]; }
  if (att.kind === "minions") n += Math.min(9, att.health.value - 1, 9);
  return Math.max(1, n);
}

function defensePool(state, t, spec) {
  const type = spec.noDefense ? "none" : spec.defense ?? (spec.kind === "slugfest" || spec.kind === "grapple" ? "block" : spec.kind === "shooting" || spec.kind === "charge" ? "dodge" : spec.attr === "fighting" ? "block" : spec.attr === "agility" ? "dodge" : "none");
  if (type === "none" || !state.api.canInterrupt(t) || t.flags.unaware) return 0;
  if (type === "block" && state.api.isRestrained(t)) return 0;
  const attr = type === "block" ? "fighting" : "agility";
  return Math.max(1, t.attrs[attr] - critPenalty(t, attr));
}

/* expected result of one attack: { p1, p2, dmgNet, exp } */
export function estimateAttack(state, att, t, spec, P = DEFAULT_PARAMS) {
  const a = attackPool(state, att, t, spec), d = defensePool(state, t, spec);
  const p1 = pNet(a, d, 1), p2 = pNet(a, d, 2);
  const dmg = spec.damage ?? 0;
  const imm = immuneTo(t, spec);
  let armor = spec.bypassArmor || imm ? 0 : state.api.armorOf(t);
  if (spec.armorHalve || spec.armorHalved) armor = Math.ceil(armor / 2);
  let dmgNet = imm ? 0 : Math.max(0, dmg - armor);
  let dbl = (imm ? 0 : Math.max(0, 2 * dmg - armor)) - dmgNet;
  if (t.kind === "minions") {            // [tactics] a member is one Health point: damage beyond the members left is wasted (overkill)
    const left = Math.max(1, t.health.value);
    dbl = Math.min(left, dmgNet + dbl) - Math.min(left, dmgNet);
    dmgNet = Math.min(left, dmgNet);
  }
  return { p1, p2, dmgNet, exp: p1 * dmgNet + p2 * dbl, a, d };
}

/* [tactics] the target ignores this attack's element completely (Immunity names the element in flags.immuneTo) */
function immuneTo(t, spec) { return !!spec.element && Array.isArray(t.flags?.immuneTo) && t.flags.immuneTo.includes(spec.element); }

/* profile of what an enemy can do to someone: [{ pool, dmg, reach }] cached per round */
function profilesOf(state, e, P) {
  const key = state.round + ":" + e.id + ":" + e.health.value;
  const cache = state.cache.profiles ??= new Map();
  const hit = cache.get(key); if (hit) return hit;
  const list = [];
  for (const o of state.api.offers(e, { all: true })) {
    if (o.kind !== "attack") continue;
    const s = specOf(P, o);
    if ((s.damage ?? 0) <= 0 && !o.damage) continue;
    const def = s.defense ?? (s.kind === "slugfest" || s.kind === "grapple" ? "block" : s.kind === "shooting" || s.kind === "charge" ? "dodge" : s.attr === "fighting" ? "block" : "dodge");
    list.push({ def, pool: e.attrs[s.attr] + (s.dice ?? 0), dmg: s.damage ?? P.unknownDamage, reach: s.kind === "charge" ? state.api.moveZones(e) : (s.range ? s.range[1] : 0) + (s.kind === "shooting" ? 0 : 0), mv: state.api.moveZones(e) });
  }
  cache.set(key, list);
  if (cache.size > 400) cache.clear();
  return list;
}

/* threat of a combatant: best expected damage per round against an unarmored, undefended target */
export function threatOf(state, e, P) {
  let best = 0;
  for (const p of profilesOf(state, e, P)) best = Math.max(best, pNet(p.pool, 0, 1) * p.dmg);
  return best;
}

/* [tactics] threat of e against a victim with this armor (the plain threatOf ignores the victim's armor) */
function threatAgainst(state, e, armor, P) {
  let best = 0;
  for (const p of profilesOf(state, e, P)) best = Math.max(best, pNet(p.pool, 0, 1) * Math.max(0, p.dmg - armor));
  return best;
}

/* damage the combatant is expected to take from enemies that still act this round (decides whether to keep a quick action for block / dodge) */
function incomingFor(state, c, P) {
  // [tactics] what ONE kept quick action is worth: for the most dangerous enemy that can still reach us, the damage a block / dodge prevents
  // plus (block only) the counterattack it can win (surplus sixes = a free hit with our Slugfest Damage, weighted 0.6 like in pol.interrupt)
  let worst = 0;
  const armor = state.api.armorOf(c), sd = state.api.slugfestDamage(c);
  const blockPool = Math.max(1, c.attrs.fighting - critPenalty(c, "fighting")), dodgePool = Math.max(1, c.attrs.agility - critPenalty(c, "agility"));
  for (const e of state.combatants) {
    if (e.side === c.side || !state.api.standing(e) || (e.flags.turnsLeft || 0) <= 0) continue;
    const dist = state.api.distance(e, c);
    for (const p of profilesOf(state, e, P)) {
      if (dist > p.reach + p.mv || !Number.isFinite(p.pool)) continue;
      const d = p.def === "block" ? blockPool : dodgePool;
      let v = (pNet(p.pool, 0, 1) - pNet(p.pool, d, 1)) * Math.max(0, p.dmg - armor);
      if (p.def === "block") v += pNet(d, p.pool, 1) * Math.max(0, sd - state.api.armorOf(e)) * 0.6;
      worst = Math.max(worst, v);
    }
  }
  return worst;
}

/* ------------------------------------------------------------------ scoring ------------------------------------------------------------------ */

/* [tactics] evaluate fn() as if `t` were grappled by `c` (restrained: +2 dice for attackers, no block, no dodge) */
function withGrappled(c, t, fn) {
  const st = { id: "grappled", rounds: undefined, data: { by: c.id, hypothetical: true } };
  t.statuses.push(st);
  try { return fn(); } finally { const i = t.statuses.indexOf(st); if (i >= 0) t.statuses.splice(i, 1); }
}

/* [tactics] value of a grapple attempt, in Health points of expected swing.
   p(grab) * rounds held * (denied threat of the target + own gain + gain of the allies), where
   - denied threat = (1 - chance the target breaks free this round) * its threat * grappleDeny (a grappled character can only break free / use non body actions),
   - own gain = best attack the grappler has afterwards (grapple attack: no defence, +2 dice; with Extra Limb(s) every attack) minus the best attack it has now,
     so a grappler with a better power attack pays the opportunity cost of the lock,
   - allies gain = (+2 dice, no block / dodge) for every ally that can reach the target this round.
   Rounds held = min(grappleHoldMax, 1 / P(target wins the STRENGTH contest)). */
export function grappleScore(state, c, t, spec, P) {
  const gb = c.flags.grappleBonus ?? 0;                               // Extra Limb(s) / Stretch Grapple: dice on the grab (and on holding it)
  const g = estimateAttack(state, c, t, { ...spec, damage: 0, dice: (spec.dice ?? 0) + gb }, P);
  if (g.p1 <= 0.005 || t.huge || state.api.hasStatus(t, "grappled") || state.api.hasStatus(c, "grappling")) return 0;
  // legacy floor (the old flat valuation, still tunable by params.grappleValue: the mod/talents scenarios raise it to force a grapple)
  const legacy = g.p1 * P.grappleValue * (1 + threatOf(state, t, P) / 4);
  return Math.max(legacy, Math.max(0, g.p1 * grappleGain(state, c, t, P) - P.grappleHurdle) + g.p1 * 0.05);
}

/* what a successful grab is worth to the grappler (and costs the target): rounds held * (denied threat + own gain + allies' gain). Also the loss the defender weighs in pol.interrupt. */
export function grappleGain(state, c, t, P) {
  const api = state.api;
  if (t.huge || api.hasStatus(t, "grappled") || api.hasStatus(c, "grappling")) return 0;
  const sT = Math.max(1, t.attrs.strength - critPenalty(t, "strength")), sC = Math.max(1, c.attrs.strength - critPenalty(c, "strength") + (c.flags.grappleBonus ?? 0));
  const pBreak = Math.max(0.05, pNet(sT, sC, 1));
  const hold = Math.min(P.grappleHoldMax, 1 / pBreak);
  const free = !!c.flags.grappleFree;
  const own = (specs) => { let top = 0; for (const sp of specs) top = Math.max(top, scoreAttack(state, c, { kind: "attack", spec: sp }, t, P)); return top; };
  const atk = api.offers(c, { all: true }).filter((x) => x.kind === "attack" && x.spec?.kind !== "grapple" && !x.spec?.grappleAttack && x.spec && api.targetsFor(c, x).includes(t));
  const before = own(atk.map((x) => x.spec));
  // a bonus that only lasts this turn (Strike's Windup) is gone when the grapple attack comes next turn
  const tempBonus = c.flags.windup ? (c.flags.windupBonus ?? 0) : 0;
  const gaSpec = { kind: "slugfest", attr: "fighting", damage: Math.max(0, api.slugfestDamage(c) - tempBonus), noDefense: true, label: "grapple attack" };
  const after = withGrappled(c, t, () => free ? own([gaSpec, ...atk.map((x) => x.spec)]) : own([gaSpec]));
  const ownGain = after - before;
  // allies
  let allyGain = 0;
  const armor = api.armorOf(t);
  for (const a of api.alliesOf(c)) {
    if (a.kind === "minions" || (a.flags.turnsLeft || 0) <= 0 && a.turn.full <= 0) continue;
    const dist = api.distance(a, t);
    let best = 0;
    for (const p of profilesOf(state, a, P)) {
      if (dist > p.reach + p.mv) continue;
      const d = p.reach > 0 ? t.attrs.agility : t.attrs.fighting;
      best = Math.max(best, (pNet(p.pool + 2, 0, 1) - pNet(p.pool, d, 1)) * Math.max(0, p.dmg - armor));
    }
    allyGain += best;
  }
  const turnsLeft = (t.flags.turnsLeft || 0) > 0 ? 1 : 0.6;
  const deny = (1 - pBreak) * threatAgainst(state, t, api.armorOf(c), P) * P.grappleDeny * turnsLeft;
  const perRound = deny + ownGain + allyGain * P.allyBoostWeight;
  return Math.max(0, hold * perRound * P.grappleWeight);
}

/* [tactics] Health the combatant gets back each of its own turns (Regeneration; flags.regenPerTurn for anything else) */
export function regenOf(t) {
  if (typeof t.flags?.regenPerTurn === "number") return t.flags.regenPerTurn;
  return t.powers?.some((p) => p.name === "Regeneration") && !(t.flags?.disabledPowers ?? []).includes?.("Regeneration") ? 1 : 0;
}

/* [tactics] the live groups that vanish when t is broken (Summoning: flags.summonedBy) */
function dependentsOf(state, t) {
  if (t.kind === "minions") return [];
  return state.combatants.filter((x) => x.flags?.summonedBy === t.id && state.api.standing(x));
}

/* [tactics] what removing the dependents is worth: rounds of their threat */
function dependentValue(state, t, P) {
  let v = 0;
  for (const d of dependentsOf(state, t)) v += threatOf(state, d, P) * P.dependentHorizon;
  return v;
}

/* [tactics] expected damage per round that the allies of c (including c's own attack `own`) deal to t; used to see whether the damage can ever beat t's regeneration */
function teamDamageOn(state, c, t, own, P) {
  const api = state.api, armor = api.armorOf(t);
  let tot = own;
  for (const a of api.alliesOf(c)) {
    if (a === c || (a.turn.full <= 0 && (a.flags.turnsLeft || 0) <= 0)) continue;
    const dist = api.distance(a, t);
    let best = 0;
    for (const p of profilesOf(state, a, P)) {
      if (dist > p.reach + p.mv) continue;
      const d = p.def === "block" ? t.attrs.fighting : t.attrs.agility;
      best = Math.max(best, pNet(Math.max(1, p.pool + (a.kind === "minions" ? Math.min(9, a.health.value - 1) : 0)), t.flags.unaware ? 0 : d, 1) * Math.max(0, p.dmg - armor));
    }
    tot += best;
  }
  return tot;
}

/* [tactics] how much of an attack's damage is real progress: its share that is not undone by the target's regeneration (floor regenFloor) */
function netShare(state, c, t, exp, P) {
  const rg = regenOf(t);
  if (rg <= 0 || exp <= 0) return 1;
  if (state.api.enemiesOf(c).filter((x) => x !== t && state.api.standing(x)).length === 0) return 1;     // a lone target: nothing better to hit, a futile attack still burns Resolve / waits for a double
  const team = teamDamageOn(state, c, t, exp, P);
  return team <= rg ? P.regenFloor : Math.max(P.regenFloor, 1 - P.regenSoft * rg / team);
}

/* [tactics] the weakest ally that t can currently reach, and how badly t can hurt it: bonus for taking down whoever threatens it */
function allyDanger(state, c, t, P) {
  const api = state.api, ps = profilesOf(state, t, P);
  if (!ps.length) return 0;
  let worst = 0;
  for (const a of api.alliesOf(c)) {
    if (a.kind === "minions" || a.kind === "vehicle") continue;
    const miss = 1 - a.health.value / Math.max(1, a.health.max);
    if (miss <= 0.2) continue;
    const dist = api.distance(t, a), armor = api.armorOf(a);
    for (const p of ps) {
      if (dist > p.reach + p.mv) continue;
      const dmg = Math.max(0, p.dmg - armor);
      const hit = pNet(p.pool, p.def === "block" ? a.attrs.fighting : a.attrs.agility, 1) * dmg;
      worst = Math.max(worst, hit * miss * Math.min(1, 2 * dmg / Math.max(1, a.health.value)));
    }
  }
  return worst;
}

function scoreAttack(state, c, o, t, P) {
  const spec = specOf(P, o);
  if (spec.kind === "grapple") return grappleScore(state, c, t, spec, P);
  const e = estimateAttack(state, c, t, spec, P);
  const threat = threatOf(state, t, P);
  const hpFrac = t.health.max > 0 ? t.health.value / t.health.max : 1;
  const focus = 1 + P.focusFire * (1 - hpFrac);
  const th = 1 + P.threatWeight * (threat / (1 + threat));
  const pBreak = e.dmgNet >= t.health.value ? e.p1 : 0;
  const share = netShare(state, c, t, e.exp, P);                     // damage that regeneration would heal anyway is no progress
  let s = e.exp * share * focus * th + P.finisherWeight * pBreak * (1 + threat);
  // a master whose broken state removes its summons: breaking it is worth their threat as well
  const dep = dependentValue(state, t, P);
  if (dep > 0) s += dep * (pBreak * P.finisherWeight + P.dependentShare * (e.exp * share) / Math.max(1, t.health.value));
  // a summoned group is replaced by its master: worth less while the master itself can be hit
  const owner = t.kind === "minions" && t.flags?.summonedBy ? state.byId.get(t.flags.summonedBy) : null;
  if (owner && state.api.standing(owner) && state.api.targetsFor(c, o).includes(owner)) s *= P.summonDiscount;
  // an enemy that threatens a hurt ally of ours right now
  if (P.protectWeight > 0 && e.exp > 0) s += P.protectWeight * allyDanger(state, c, t, P) * Math.min(1, e.p1 + 0.2);
  if (spec.area) {
    // area: everybody in the zone is hit; allies count negatively
    for (const x of state.api.inZone(t.zone)) {
      if (x === t || x === c) continue;
      const ex = estimateAttack(state, c, x, spec, P).exp;
      s += x.side === c.side ? -ex * 1.5 : ex;
    }
  }
  return s;
}

function scoreOffer(state, c, o, t, P) {
  const api = state.api;
  if (o.score) { const v = o.score(state, c, t); if (typeof v === "number") return v * P.modelScoreWeight * (o.kind === "buff" ? P.buffHintWeight : 1); }
  if (o.kind === "attack") return scoreAttack(state, c, o, t, P);
  switch (o.id) {
    case "banter": {
      const r = pNet(c.attrs.presence - critPenalty(c, "presence"), t.attrs.presence, 1);
      const sat = Math.min(1, t.resolve.value / 2);
      return r * P.banterValue * (1 + 0.5 * (1 - sat)) * (t.kind === "hero" ? 0.7 : 1.1);
    }
    case "breakfree": return 0.5 + 2.5 * pNet(c.attrs.strength, state.byId.get(api.getStatus(c, "grappled").data.by)?.attrs.strength ?? 0, 1);
    case "breaktrap": return 0.4 + 1.5 * pHit(Math.max(c.attrs.strength, c.attrs.agility));
    case "release": return -1;
    case "pickup": return 1.4;
    case "rally-self": return 6;
    case "rally": return 2.2 * pHit(c.attrs.presence) + 0.4 * c.attrs.presence / 6;
    case "recover": {
      const missing = t.resolve.max - t.resolve.value;
      if (t.resolve.max > 0 && t.resolve.value / t.resolve.max > P.recoverBelow) return -1;
      return Math.min(missing, c.attrs.presence / 6 * 1.2) * P.resolveValue * (t.stressedOut ? 2.2 : 1);
    }
    case "orders": return 0.25 * (c.attrs.presence / 6) * (t.attrs.fighting + t.attrs.agility) / 6;
    default: break;
  }
  if (o.objective) {
    const ch = state.challenge;
    let pool = c.attrs[o.attr] - ch.penalty;
    const urgency = ch.timeLeft != null ? 1 + 1 / Math.max(1, ch.timeLeft) : 1;
    return Math.max(0, pool / 6 + 0.4) * P.objectiveValue * urgency * Math.min(1.5, 0.6 + ch.cr / 4);
  }
  switch (o.kind) {
    case "heal": return 1.0;
    case "buff": case "control": case "debuff": return 0.8;
    case "defend": return 0.3;
    default: return 0.2;
  }
}

/* plan value of moving to `zone`: best attack score available after the move (an attack is still possible with the full action) */
function planMove(state, c, o, P) {
  const api = state.api, map = state.map;
  const mz = api.moveZones(c);
  const enemies = api.enemiesOf(c);
  const ranges = new Set([0]);
  for (const x of api.offers(c, { all: true })) if (x.kind === "attack" && x.range && x.range[1] > 0 && x.range[1] < 99) ranges.add(x.range[1]);
  let best = null;
  const seen = new Set();
  const here = api.offers(c, { all: true }).filter((x) => x.kind === "attack");
  const canNow = (e) => here.some((x) => api.targetsFor(c, x).includes(e));
  for (const e of enemies) {
    if (seen.has(e.zone)) continue; seen.add(e.zone);
    const path = Z.route(map, c.zone, e.zone);
    if (!path) continue;
    for (const stop of ranges) {
      const steps = Math.min(mz, path.length - 1 - stop);
      if (steps <= 0) continue;
      const dest = path[steps];
      // evaluate the best full-action attack from the destination
      const z0 = c.zone;
      c.zone = dest;
      let topAny = 0;
      try {
        for (const a of api.offers(c, { all: true })) {
          if (a.kind !== "attack" || a.alsoQuick) continue;
          for (const t of api.targetsFor(c, a)) topAny = Math.max(topAny, scoreOffer(state, c, a, t, P));
        }
      } finally { c.zone = z0; }
      // [tactics] the move itself spends the quick (or, with no quick left, the full) action: an attack can follow it THIS turn only with both available.
      // Otherwise the destination is only worth a share of the attack it allows next turn (positionValue), never the whole attack.
      const top = c.turn.full > 0 && c.turn.quick > 0 ? topAny : 0;
      let val = top;
      if (top <= 0 && canNow(e)) continue;                      // [tactics] it can be attacked from here already: closing in gains nothing (reach, or the full action is spent)
      if (top <= 0) val = Math.max(P.approachValue * steps * (stop === Math.max(...ranges) ? 1 : 0.9), P.positionValue * topAny);
      if (!best || val > best.val) best = { val, zone: e.zone, stop, attackAfter: top > 0 };
    }
  }
  // challenge zones
  for (const z of state.challenge?.zones ?? []) {
    if (c.zone === z) continue;
    const path = Z.route(map, c.zone, z);
    if (path) { const v = P.objectiveValue * 0.8; if (!best || v > best.val) best = { val: v, zone: z, stop: 0, attackAfter: false }; }
  }
  // broken ally to rally
  for (const a of api.alliesOf(c, { all: true })) if (a.broken && !a.dead && !a.flags.ko && Z.distance(map, c, a) > 1) {
    const v = 1.0; if (!best || v > best.val) best = { val: v, zone: a.zone, stop: 1, attackAfter: false };
  }
  return best;
}

/* [tactics] is the best full-action attack right now a grab? (then a quick self-buff that boosts "the next attack", e.g. Windup, is wasted) */
function bestFullIsGrab(state, c, P) {
  let top = -1, grab = false;
  for (const o of state.api.offers(c, { all: true })) {
    if (o.cost !== "full" || o.kind !== "attack" || (o.alsoQuick && c.turn.quick <= 0)) continue;
    for (const t of state.api.targetsFor(c, o)) { const v = scoreOffer(state, c, o, t, P); if (v > top) { top = v; grab = o.spec?.kind === "grapple"; } }
  }
  return grab;
}

/* the best full-action score available right now (used for hold-off and for quick-vs-full decisions) */
function bestFull(state, c, P) {
  let top = 0;
  for (const o of state.api.offers(c, { all: true })) {
    if (o.cost !== "full" || (o.kind !== "attack" && !o.objective)) continue;
    if (o.alsoQuick && c.turn.quick <= 0) continue;
    for (const t of state.api.targetsFor(c, o)) top = Math.max(top, scoreOffer(state, c, o, t, P));
  }
  return top;
}

/* ------------------------------------------------------------------ stalemate bookkeeping ------------------------------------------------------------------ */

/* [tactics] "progress" = a side's total Health reaches a NEW LOW (so Regeneration / healing that just undoes the damage is not progress), somebody is broken, or a
   challenge moves. Called at every decision and by runFight after every round (option stalemateRounds); cheap. stalled = rounds since the last progress. */
export function progressOf(state) {
  const t = (state.cache.tac ??= { lows: null, broken: 0, ch: 0, last: state.round, streak: new Map(), prev: new Map() });
  const side = { friendly: 0, enemy: 0 };
  let broken = 0;
  for (const x of state.combatants) { side[x.side] = (side[x.side] ?? 0) + Math.max(0, x.health.value); if (x.broken || x.dead) broken++; }
  const ch = state.challenge;
  const chv = ch ? (ch.maxCr - ch.cr) + (ch.done ? 100 : 0) + (ch.resets ?? 0) * 0.5 : 0;
  let prog = false;
  if (!t.lows) t.lows = { ...side };
  for (const k of ["friendly", "enemy"]) if (side[k] < t.lows[k]) { t.lows[k] = side[k]; prog = true; }
  if (broken > t.broken) { t.broken = broken; prog = true; }
  if (chv !== t.ch) { t.ch = chv; prog = true; }
  if (prog) t.last = state.round;
  return { stalled: Math.max(0, state.round - t.last), total: t.lows.friendly + t.lows.enemy + t.broken * 1000 + t.ch * 7, t };
}

/* [tactics] offer kinds that can loop without progress (control / banter / utility / grapple); buffs and defences are not decayed: they set up an attack (Windup, Action Plan) or protect */
/* [tactics] an interrupt offer that costs stress and makes the attack miss without a roll and without moving (Quick Travel, Intangibility's phase-dodge); the evade-by-moving offers (Untouchable Speed, Quick Teleport: `zones`) keep the model's hint, their repositioning is not valued here */
const isStressShield = (cand) => cand.type === "offer" && cand.offer.kind === "defend" && cand.offer.stress > 0 && !cand.offer.stressPaid && !cand.offer.attr && cand.offer.zones == null && cand.cost !== "free";

const LOOPY = new Set(["control", "debuff", "utility"]);
const ESSENTIAL = new Set(["breakfree", "breaktrap", "rally-self", "rally", "pickup", "recover", "move", "release"]);

/* ------------------------------------------------------------------ the policy ------------------------------------------------------------------ */

export function makePolicy(overrides = {}) {
  const P = { ...DEFAULT_PARAMS, ...overrides, fleeProb: { ...DEFAULT_PARAMS.fleeProb, ...(overrides.fleeProb ?? {}) }, stuntValues: { ...DEFAULT_PARAMS.stuntValues, ...(overrides.stuntValues ?? {}) } };
  const pol = { params: P };

  pol.chooseAction = (state, c) => {
    const api = state.api;
    const offers = api.offers(c);
    if (!offers.length) return null;
    const full = c.turn.full > 0 ? bestFull(state, c, P) : 0;
    const fullUsed = c.turn.full > 0 && full > P.minScore;                       // [tactics] the full action will be spent on an attack, so a quick action spent now is the last one for block / dodge
    const lastQuick = c.turn.quick + (c.turn.full > 0 ? 1 : 0) <= 1;            // spending this leaves no further quick action (other quick offers: a quick buff before the attack is the plan, as before)
    const incomingQ = c.turn.quick <= 1 ? incomingFor(state, c, P) * P.saveQuickWeight : 0;   // [tactics] cost of a MOVE that leaves nothing for a block / dodge
    const incoming = lastQuick ? incomingQ : 0;
    // [tactics] stalemate pressure + repeat bookkeeping
    const pr = progressOf(state), tac = pr.t;
    const press = Math.min(P.stallPressureMax, Math.max(0, pr.stalled - P.stallGrace + 1));
    const pv = tac.prev.get(c.id);
    if (pv && pv.total === pr.total) tac.streak.set(c.id + ":" + pv.id, (tac.streak.get(c.id + ":" + pv.id) ?? 0) + 1);
    else for (const k of [...tac.streak.keys()]) if (k.startsWith(c.id + ":")) tac.streak.delete(k);
    let best = null, bestS = P.minScore, bestAtk = null, bestAtkS = 0;
    const grabNext = c.turn.full > 0 && offers.some((x) => x.cost === "quick" && x.kind === "buff" && x.targets === "self" && x.score) && bestFullIsGrab(state, c, P);
    for (const o of offers) {
      if (o.id === "move") {
        const plan = planMove(state, c, o, P);
        if (!plan) continue;
        // [tactics] a move is worth its GAIN over what the fighter can already do (best attack now), not the attack that follows it
        let s;
        if (c.turn.quick <= 0) s = plan.val * 0.97 - full - incomingQ;         // would forfeit the full action (second quick) and leave no block / dodge
        else {
          s = (plan.val - (plan.attackAfter ? full : 0)) * 0.97;
          if (plan.attackAfter && full > P.minScore) s -= incomingQ;           // moving AND attacking leaves nothing for a block: only worth it for a real gain
          else if (!plan.attackAfter && c.turn.quick + (c.turn.full > 0 && !fullUsed ? 1 : 0) <= 1) s -= incomingQ;
        }
        if (s > bestS) { bestS = s; best = { offer: o, target: plan.zone, stop: plan.stop }; }
        continue;
      }
      if (o.id === "release") continue;
      const targets = api.targetsFor(c, o);
      // [tactics] damaging = an attack that can lower Health; a Snare / Stun / Affliction / grab is control (effect other than "damage", or Damage 0)
      const damaging = o.kind === "attack" && !(o.spec?.kind === "grapple") && !(o.spec && ((o.spec.damage ?? 1) <= 0 || (o.spec.effect && o.spec.effect !== "damage")));
      const essential = ESSENTIAL.has(o.id) || o.objective || o.kind === "defend" || o.kind === "heal" || o.kind === "move";
      for (const t of targets) {
        let s = scoreOffer(state, c, o, t, P);
        if ((grabNext || !fullUsed || c.turn.quick <= 0) && o.cost === "quick" && o.kind === "buff" && o.targets === "self" && o.score) s *= c.turn.full <= 0 || c.turn.quick <= 0 ? 0 : 0.2;       // [tactics] a self-buff that hints at "the next attack" (Windup) is wasted when the next action is a grab or there is no full attack left
        if (o.cost === "quick" || o.alsoQuick) { s -= o.alsoQuick ? incomingQ : incoming; if (c.turn.quick <= 0 && o.cost === "quick") s -= full; }      // [tactics] a charge spends the quick action too: no block / dodge left
        if (damaging) {
          if (s > 0.01 && press > 0) s += P.stallAttackBonus * press;                 // [tactics] stalemate: damage is the only real progress
          if (s > bestAtkS) { bestAtkS = s; bestAtk = { offer: o, target: t }; }
        } else if (!essential && s > 0 && (LOOPY.has(o.kind) || o.kind === "attack")) {
          const k = tac.streak.get(c.id + ":" + o.id) ?? 0;
          s /= 1 + P.repeatDecay * k + P.stallDecay * press;                          // [tactics] repeated / stalled non-progress actions lose value
        }
        if (s > bestS) { bestS = s; best = { offer: o, target: t }; }
      }
    }
    if (!best && bestAtk && press > 0) best = bestAtk;                          // [tactics] nothing else makes progress: hit something
    if (best) tac.prev.set(c.id, { id: best.offer.id, total: pr.total });
    if (best && best.stop !== undefined) c.flags._moveStop = best.stop;
    return best;
  };

  pol.shouldPush = (state, c, res, info) => {
    const need = info.need ?? 1;
    if (res.sixes >= need) return false && P.pushForStunts;
    if (c.resolve.value <= P.resolveReserve) return false;
    let k = 0;
    for (const d of res.dice) if (d !== 6 && d !== 1) k++;
    if (k === 0) return false;
    const p = pAtLeast(k, need - res.sixes);
    const minP = (c.kind === "npc" && !c.flags.major) || c.kind === "minions" ? Math.max(P.minPushP, P.npcMinP) : P.minPushP;
    if (p < minP) return false;
    const spec = info.opts?.spec;
    const value = info.value ?? (spec ? Math.max(1, (spec.damage ?? 2) * 0.9) : info.kind === "objective" ? P.objectiveValue : 1.5);
    return p * value >= P.stressCost * (k / 6);
  };

  pol.stunts = (state, att, t, extra, options, spec) => {
    const api = state.api, sv = P.stuntValues;
    const dmg = spec.damage ?? 0, armor = api.armorOf(t);
    const net = Math.max(0, dmg - armor);
    const threat = threatOf(state, t, P);
    const others = state.combatants.filter((x) => x !== t && x !== att && x.zone === t.zone && api.standing(x) && x.side !== att.side);
    const scored = [];
    for (const o of options) {
      let v = 0;
      switch (o.id) {
        case "double": v = Math.max(0, 2 * dmg - armor) - net; break;
        case "find-weakness": v = Math.max(0, dmg - Math.ceil(armor / 2)) - net; break;         // [tactics] halves the Armor: worth what it adds to the damage that gets through
        case "knockback": v = sv.knockback * (api.weapons(att).some((g) => g.range) ? 1.3 : 1); break;
        case "stun": case "suppressed": v = (1 - pHit(t.attrs.presence)) * (0.6 + threat) * (net > 0 ? 1 : 0.3); break;
        case "bang": { const a = others[0]; v = a ? Math.max(0, Math.ceil(att.attrs.strength / 2) - api.armorOf(a)) : 0; break; }
        case "trick": { const a = others[0]; v = a ? Math.max(0, dmg - api.armorOf(a)) : 0; break; }
        case "trap": v = sv.trap * (0.5 + threat / 2); break;
        case "disarm": v = sv.disarm; break;
        case "deadly": v = (t.kind === "hero" || t.flags.major) ? sv.deadlyHero + net * 0.2 : t.kind === "minions" ? 0 : 0.5; break;
        case "slam": v = sv.slam; break;
        default: v = o.custom?.score ? o.custom.score(state, att, t) : sv.custom;
      }
      if (v > 0.05) scored.push({ id: o.id, v });
    }
    scored.sort((a, b) => b.v - a.v);
    const out = []; let kb = false, dh = false, bg = false;
    for (const s of scored) {
      if (out.length >= extra) break;
      if (s.id === "deadly" && (kb || bg)) continue;
      if ((s.id === "knockback" || s.id === "bang") && dh) continue;
      if (s.id === "deadly") dh = true; if (s.id === "knockback") kb = true; if (s.id === "bang") bg = true;
      out.push(s.id);
      if (s.id === "bang" || s.id === "trick") for (let k = 1; k < others.length && out.length < extra; k++) out.push(s.id);
    }
    return out;
  };

  pol.interrupt = (state, def, event, cands) => {
    const api = state.api;
    let best = null, bestV = 0;
    const turnsLeft = def.flags.turnsLeft || 0;
    const forfeit = def.turn.quick <= 0;                                 // would give up the full action as a second quick action
    let cost = turnsLeft > 0 ? P.quickOpportunity : 0.02;
    if (forfeit) cost = turnsLeft > 0 ? 50 : 0.02;
    const dmg = event.damage ?? P.unknownDamage;
    const armor = api.armorOf(def);
    let dn = Math.max(0, dmg - armor);
    if (event.kind === "grapple" && event.attacker) dn = !P.defendGrapple ? 0 : grappleGain(state, event.attacker, def, P);       // [tactics] a grab does no damage: what the defender avoids is the lock (the old value was 0, so nobody ever defended against a grapple)
    const aPool = Math.max(1, event.pool ?? 4);
    for (const cand of cands) {
      let v;
      if (cand.type === "offer") {
        const sc = cand.offer.score ? cand.offer.score(state, def, event.attacker) : null;
        if (P.shieldStress > 0 && isStressShield(cand)) {
          // [tactics] a stress-paid auto-miss (Quick Travel, phase-dodge): worth the damage it prevents, not the model's flat hint, and Resolve is a finite bar
          const aDmg = event.kind === "grapple" ? 0 : dmg, net1 = Math.max(0, aDmg - armor), net2 = Math.max(0, 2 * aDmg - armor);
          const prevented = event.kind === "grapple" && event.attacker ? pNet(aPool, 0, 1) * dn : pNet(aPool, 0, 1) * net1 + pNet(aPool, 0, 2) * (net2 - net1);
          const frac = def.resolve.max > 0 ? def.resolve.value / def.resolve.max : 0;
          const price = cand.offer.stress * P.shieldStress * (1 + P.shieldScarcity * (1 - frac) * (1 - frac)) + (def.resolve.value - cand.offer.stress <= 0 ? 2 : 0);
          v = prevented - price - (cand.cost === "free" ? 0 : cost);
        } else
        if (P.defendGrapple && event.kind === "grapple" && cand.offer.kind === "defend" && cand.offer.attr) {
          // [tactics] model defences (Duck & Weave...) score by damage prevented, which is 0 for a grab: value them like a block / dodge with their attribute
          const dPool = Math.max(1, def.attrs[cand.offer.attr] + (cand.offer.dice ?? 0) - critPenalty(def, cand.offer.attr));
          v = (pNet(aPool, 0, 1) - pNet(aPool, dPool, 1)) * dn - (cand.cost === "free" ? 0 : cost);
        } else
        v = (typeof sc === "number" ? sc * P.modelScoreWeight : dn * 0.4) - (cand.cost === "free" ? 0 : cost);
      } else {
        const attr = cand.attr;
        const dPool = Math.max(1, def.attrs[attr] - critPenalty(def, attr));
        const p0 = pNet(aPool, 0, 1), p1 = pNet(aPool, dPool, 1);
        v = (p0 - p1) * dn - cost;
        if (cand.type === "block") v += pNet(dPool, aPool, 1) * Math.max(0, api.slugfestDamage(def)) * 0.6;
      }
      if (v > bestV) { bestV = v; best = cand; }
    }
    return best;
  };

  pol.holdOff = (state, entry, order, i, cands) => {
    if (P.holdOff !== "smart" || !cands.length) return -1;
    const c = entry.members.find((m) => state.api.standing(m));
    if (!c) return -1;
    if (bestFull(state, c, P) > P.minScore) return -1;
    return cands[cands.length - 1];
  };

  pol.flee = (state, c) => {
    const p = c.flags.major ? P.fleeProb.major : c.kind === "minions" ? P.fleeProb.minions : P.fleeProb.npc;
    return p > 0 && state.rng() < p;
  };

  pol.helpers = (state, att, spec, cands, t) => {
    if (!P.helpEnabled || !t) return [];
    const chosen = [];
    const base = estimateAttack(state, att, t, spec, P);
    const scored = cands.map((a) => ({ a, own: bestFull(state, a, P) })).sort((x, y) => x.own - y.own);
    let cur = base.exp;
    for (const s of scored) {
      if (chosen.length >= 3) break;
      const next = estimateAttack(state, att, t, { ...spec, dice: (spec.dice ?? 0) + chosen.length + 1 }, P).exp;
      if (next - cur > s.own) { chosen.push(s.a); cur = next; } else break;
    }
    return chosen;
  };

  pol.dodgeMove = (state, c, n, attacker) => {
    if (!P.dodgeMoveAway || n <= 0) return null;
    const api = state.api;
    const ranged = api.offers(c, { all: true }).some((o) => o.kind === "attack" && o.range && o.range[1] > 0);
    if (!ranged) return null;
    const map = state.map;
    let best = c.zone, bestD = Z.distance(map, { zone: c.zone, alt: 0 }, { zone: attacker.zone, alt: 0 });
    const seen = new Set([c.zone]);
    let frontier = [c.zone];
    for (let step = 0; step < n; step++) {
      const next = [];
      for (const z of frontier) for (const { to, edge } of map.adj.get(z)) {
        if (seen.has(to) || !(edge.open || edge.door)) continue;
        seen.add(to); next.push(to);
        const d = Z.distance(map, { zone: to, alt: 0 }, { zone: attacker.zone, alt: 0 });
        if (d > bestD) { bestD = d; best = to; }
      }
      frontier = next;
    }
    return best;
  };

  pol.bestFull = (state, c) => bestFull(state, c, P);
  return pol;
}

/* [tactics] debugging aid: every (offer, target) the policy would consider with its raw score, best first */
export function explain(state, c, P = DEFAULT_PARAMS) {
  const out = [];
  for (const o of state.api.offers(c, { all: true })) {
    if (o.id === "move" || o.id === "release") continue;
    for (const t of state.api.targetsFor(c, o)) out.push({ id: o.id, target: t.id ?? t.name, score: +scoreOffer(state, c, o, t, P).toFixed(3) });
  }
  return out.sort((a, b) => b.score - a.score);
}

export const defaultPolicy = makePolicy();
