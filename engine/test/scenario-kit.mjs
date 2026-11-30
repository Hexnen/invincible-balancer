/* shared helpers for the real-core power scenarios (engine/test/test-scenarios-ad-control.mjs). Not a test itself.
   Everything runs the REAL combat core with registerAll(): scripted dice for exact numbers, seeded Monte Carlo for strength comparisons. */
import { registerAll } from "../effects/index.mjs";
import { mk, mkMap, pol, mkState, script, face } from "./testkit.mjs";
import { createState, runFight, modelErrors, takeTurn, runRound, hasStatus, getStatus } from "../combat.mjs";
import { makePolicy } from "../tactics.mjs";
import { makeMap } from "../zones.mjs";
import { simulate } from "../sim.mjs";

registerAll();
export { mk, mkMap, pol, mkState, script, face, createState, runFight, modelErrors, takeTurn, runRound, hasStatus, getStatus, makePolicy, makeMap, simulate };

export const LV = ["basic", "major", "massive", "monstrous"];
export const P = (name, level = "basic", boosts = [], limits = []) => ({ name, level, boosts, limits });
export const SIX = () => face(6);        // every die is a 6
export const MISS = () => face(3);       // no 6 and no 1

/* open line of n zones A.. with street terrain (range tests); zones may carry extra fields */
export const lineMap = (n = 8, extra = {}) => {
  const ids = "ABCDEFGHIJKL".slice(0, n).split("");
  return makeMap(ids.map((id) => ({ id, terrain: "street", ...(extra[id] ?? {}) })), ids.slice(1).map((id, i) => ({ a: ids[i], b: id })));
};

export const A6 = { fighting: 4, agility: 4, strength: 4, reason: 4, intuition: 4, presence: 4 };
export const hero = (powers = [], o = {}) => mk(o.id ?? "hero", "friendly", o.zone ?? "A", { powers, attrs: { ...A6, ...(o.attrs ?? {}) }, hp: o.hp ?? 20, res: o.res ?? 8, armor: o.armor ?? 0, gear: o.gear, kind: o.kind ?? "hero", huge: o.huge, flags: o.flags, talents: o.talents });
export const foe = (o = {}) => mk(o.id ?? "dummy", "enemy", o.zone ?? "A", { powers: o.powers ?? [], attrs: { ...A6, ...(o.attrs ?? {}) }, hp: o.hp ?? 20, res: o.res ?? 8, armor: o.armor ?? 0, gear: o.gear, kind: o.kind ?? "hero", huge: o.huge, flags: o.flags, minions: o.minions });

/* a state with scripted/constant dice. policy: overrides on the "never push, no interrupt, no stunts" test policy */
export function scene(cs, o = {}) {
  const st = mkState(cs, { map: o.map ?? lineMap(6), policy: o.policy ?? pol(o.pol), options: { log: true, ...(o.options ?? {}) }, seed: o.seed ?? 1, challenge: o.challenge });
  st.rng = o.rng ?? SIX;
  if (o.dice) st.rng = script(...o.dice);
  return st;
}
export const find = (st, c, id) => st.api.offers(c).find((o) => o.id === id);
export const ids = (st, c) => st.api.offers(c).map((o) => o.id);
/* run an offer through the engine (pays cost + stress) on a target; returns [result, healthLost] */
export function use(st, c, id, t) {
  const o = typeof id === "string" ? find(st, c, id) : id;
  if (!o) throw new Error(`offer ${id} not available: ${ids(st, c).join(",")}`);
  const before = t ? t.health.value : 0;
  const r = st.api.execute(c, o, t ?? c);
  return { r, dmg: t ? before - t.health.value : 0 };
}
/* a spy on api.roll: records every roll's pool and options (the models call api.roll on the shared state.api object) */
export function spyRolls(st) {
  const log = [], orig = st.api.roll;
  st.api.roll = (c, pool, opts) => { const res = orig(c, pool, opts); log.push({ who: c.id, pool, size: res.dice.length, opts, sixes: res.sixes }); return res; };
  return log;
}
/* policy that records which offers / interrupts a combatant (id "hero") chose */
export function recPolicy(counter, who = "hero", over = {}) {
  const p = Object.assign(makePolicy(), over);
  const ca = p.chooseAction, ci = p.interrupt;
  p.chooseAction = (s, c) => { const r = ca(s, c); if (r && c.id === who) counter[r.offer.id] = (counter[r.offer.id] || 0) + 1; return r; };
  p.interrupt = (s, d, e, cands) => { const r = ci(s, d, e, cands); if (r && d.id === who) { const k = "int:" + (r.type === "offer" ? r.offer.id : r.type); counter[k] = (counter[k] || 0) + 1; } return r; };
  return p;
}

/* ---- Monte Carlo: hero (with / without the power) vs one plain opponent ---- */
export const NPC = { fighting: 4, agility: 3, strength: 4, reason: 3, intuition: 3, presence: 3 };
export function duelBuild(heroPowers, o = {}) {
  return () => ({
    map: o.map ?? lineMap(3),
    combatants: [
      hero(heroPowers.map((p) => ({ ...p, boosts: [...p.boosts], limits: [...p.limits] })), { zone: "A", hp: o.heroHp ?? 10, res: o.heroRes ?? 8, attrs: o.heroAttrs, flags: o.heroFlags, armor: o.heroArmor }),
      foe({ zone: o.foeZone ?? "C", attrs: o.foeAttrs ?? NPC, hp: o.foeHp ?? 10, res: o.foeRes ?? 6, armor: o.foeArmor ?? 0, kind: "npc", powers: o.foePowers, gear: o.foeGear, huge: o.foeHuge }),
    ],
  });
}
export function duel(heroPowers, o = {}) {
  const counter = {}, intr = {};
  const pHero = recPolicy(counter, "hero", o.heroPolicy);
  const r = simulate({ build: duelBuild(heroPowers, o), runs: o.runs ?? 2000, seed: o.seed ?? 12345, policy: { friendly: pHero, enemy: makePolicy() }, options: { log: false, maxRounds: o.maxRounds ?? 20, ...(o.options ?? {}) } });
  void intr;
  return { r, counter, score: r.winRate.friendly + 0.5 * r.winRate.draw };
}
