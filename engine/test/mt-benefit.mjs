/* Seeded A/B runs of the mod/talents suite: the same subject with and without an item, N seeds each, real core + default tactics policy. */
import * as K from "./mt-kit.mjs";
const { C, POW, line, makePolicy, many, mean, sd } = K;

export const SCEN = {
  /* even duel: identical heroes at the two ends of a 4-zone street */
  duel: (sub, x = {}) => (s) => ({ map: line(4), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z3", { ...(x.e ?? {}) })], policy: makePolicy(x.pp ?? {}) }),
  /* melee subject against a hunting-rifle shooter 8 zones away (movement) */
  chase: (sub, x = {}) => (s) => ({ map: line(10, x.map ?? {}), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z8", { gear: [{ name: "Hunting rifle", kind: "weapon" }], ...(x.e ?? {}) })], policy: makePolicy(x.pp ?? {}) }),
  /* the same, with a wall (Armor 3) between Z4 and Z5: only fliers / teleporters / burrowers / phasers get across */
  walled: (sub, x = {}) => (s) => ({ map: line(10, { walls: [4] }), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z8", { gear: [{ name: "Hunting rifle", kind: "weapon" }] })], policy: makePolicy(x.pp ?? {}) }),
  swim: (sub, x = {}) => (s) => ({ map: line(10, { zone: () => ({ water: true }) }), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z8", { gear: [{ name: "Hunting rifle", kind: "weapon" }] })], policy: makePolicy(x.pp ?? {}) }),
  /* subject + badly hurt ally against two enemies, all in a 3-zone street */
  team: (sub, x = {}) => (s) => ({ map: line(3), cs: [C("s", "friendly", "Z0", sub), C("a", "friendly", "Z0", { hpNow: 2, resNow: 1 }), C("e1", "enemy", "Z2"), C("e2", "enemy", "Z2")], policy: makePolicy(x.pp ?? {}) }),
  /* strong subject (STR 8) against an enemy with Armor 3 */
  armor: (sub, x = {}) => (s) => ({ map: line(3), cs: [C("s", "friendly", "Z0", { attrs: { strength: 8, fighting: 5 }, ...sub }), C("e", "enemy", "Z2", { armor: 3, hp: 10 })], policy: makePolicy(x.pp ?? {}) }),
  huge: (sub, x = {}) => (s) => ({ map: line(3), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z2", { huge: true, hp: 10 })], policy: makePolicy(x.pp ?? {}) }),
  robot: (sub, x = {}) => (s) => ({ map: line(3), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z2", { armor: 3, hp: 10, flags: { robot: true } })], policy: makePolicy(x.pp ?? {}) }),
  /* ambush in ONE zone (the side that acts first strikes first): the enemy side / the subject's side is surprised */
  ambush: (sub, x = {}) => (s) => ({ map: line(1), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z0")], policy: makePolicy(x.pp ?? {}), options: { surprise: { side: "enemy" } } }),
  ambushed: (sub, x = {}) => (s) => ({ map: line(1), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z0")], policy: makePolicy(x.pp ?? {}), options: { surprise: { side: "friendly" } } }),
  /* strong brute enemy (STR 8, FIGHTING 5) */
  brute: (sub, x = {}) => (s) => ({ map: line(3), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z2", { attrs: { strength: 8, fighting: 5 }, hp: 10 })], policy: makePolicy(x.pp ?? {}) }),
  /* one zone, no surprise: the side that acts first strikes first (initiative talents) */
  brawl: (sub, x = {}) => (s) => ({ map: line(1), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z0")], policy: makePolicy(x.pp ?? {}) }),
  /* grapple fight in one zone: STR 7 subject against a skilled but weak-STRENGTH enemy (FIGHTING 7, STRENGTH 3, Health 9): a clear STRENGTH edge, so the default AI grapples by itself (no grappleValue override); base win rate about 37% */
  wrestle: (sub, x = {}) => (s) => ({ map: line(1), cs: [C("s", "friendly", "Z0", { attrs: { strength: 7 }, ...sub }), C("e", "enemy", "Z0", { attrs: { fighting: 7, strength: 3 }, hp: 9 })], policy: makePolicy(x.pp ?? {}) }),
  /* the walled street with the shooter close behind a wall (Z1|Z2 wall, shooter at Z4 with 4 Health): a phase-walker gets across in a few actions, base win rate 0% */
  walledNear: (sub, x = {}) => (s) => ({ map: line(5, { walls: [1] }), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z4", { hp: 4, gear: [{ name: "Hunting rifle", kind: "weapon" }] })], policy: makePolicy(x.pp ?? {}) }),
  /* STR 8 thrower against a 6 Health hunting-rifle shooter six zones away (Throwable Item reaches 4 zones); base win rate about 17% */
  thrower: (sub, x = {}) => (s) => ({ map: line(7), cs: [C("s", "friendly", "Z0", { attrs: { strength: 8 }, ...sub }), C("e", "enemy", "Z6", { hp: 6, gear: [{ name: "Hunting rifle", kind: "weapon" }] })], policy: makePolicy(x.pp ?? {}) }),
  /* the subject and a hunting-rifle shooter four zones apart, both shooting (talents of shooters are only measurable when the subject has a gun: put it in BOTH sides) */
  shootout: (sub, x = {}) => (s) => ({ map: line(5), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z4", { gear: [{ name: "Hunting rifle", kind: "weapon" }] })], policy: makePolicy(x.pp ?? {}) }),
  /* duel against a stronger enemy (5/5/4, Health 9): Duplication major wins about 64% instead of the 97% of the even duel */
  duelStrong: (sub, x = {}) => (s) => ({ map: line(4), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z3", { attrs: { strength: 5, fighting: 5, agility: 4 }, hp: 9 })], policy: makePolicy(x.pp ?? {}) }),
  /* two handgun shooters against the subject */
  gunners: (sub, x = {}) => (s) => ({ map: line(4), cs: [C("s", "friendly", "Z0", { hp: 24, ...sub }), C("e1", "enemy", "Z3", { gear: [{ name: "Handgun", kind: "weapon" }] }), C("e2", "enemy", "Z3", { gear: [{ name: "Handgun", kind: "weapon" }] })], policy: makePolicy(x.pp ?? {}) }),
};

/* run the A/B comparison; returns numbers */
export function ab(scen, withSub, withoutSub, N = 2000, extra) {
  const f1 = scen(withSub, extra), f0 = scen(withoutSub, extra);
  const stat = (st, res) => res.healthLeft.friendly - res.healthLeft.enemy;
  const a = many(N, f1, { stat }), b = many(N, f0, { stat });
  const d = a.avgExtra - b.avgExtra, se = Math.sqrt(sd(a.vals) ** 2 / N + sd(b.vals) ** 2 / N);
  const dw = a.winRate - b.winRate, sew = Math.sqrt(a.winRate * (1 - a.winRate) / N + b.winRate * (1 - b.winRate) / N);
  return { N, withMargin: a.avgExtra, baseMargin: b.avgExtra, delta: d, se, z: se > 0 ? d / se : 0, withWin: a.winRate, baseWin: b.winRate, dWin: dw, zWin: sew > 0 ? dw / sew : 0, withRounds: a.avgRounds, baseRounds: b.avgRounds };
}
export const fmt = (r) => `win ${(r.withWin * 100).toFixed(1)}% vs ${(r.baseWin * 100).toFixed(1)}% (z ${r.zWin.toFixed(1)}), Health margin ${r.withMargin.toFixed(2)} vs ${r.baseMargin.toFixed(2)} (d ${r.delta.toFixed(2)}, z ${r.z.toFixed(1)}), rounds ${r.withRounds.toFixed(2)} vs ${r.baseRounds.toFixed(2)}`;
