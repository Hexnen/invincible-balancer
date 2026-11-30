/* shared test utilities of the power scenario files (scn-*.mjs), driven by test-scenarios-ad-control.mjs */
/* shared test utilities of the scenario files (scn-*.mjs); see test-scenarios-ad-control.mjs */
import fs from "node:fs";
import * as K from "./scenario-kit.mjs";
import { slugfestDamage, armorOf, standing } from "../combat.mjs";
const { LV, P, SIX, MISS, lineMap, hero, foe, scene, find, ids, use, spyRolls, recPolicy, duel, mk, pol, script, face, takeTurn, runRound, hasStatus, getStatus, modelErrors, NPC, A6 } = K;
import { TABLE } from "../effects/attack-defense.mjs";

const QUICK = process.argv.includes("--quick"), RUNS = QUICK ? 300 : 2000;
export const REC = new Map();
let cur = null; export const counts = { fails: 0, total: 0 };
export const section = (key) => { cur = REC.get(key) ?? REC.set(key, { pass: 0, fail: 0, fails: [], num: [], duels: [], extra: [] }).get(key); };
export const ok = (c, m) => { counts.total++; if (c) { cur.pass++; } else { counts.fails++; cur.fail++; cur.fails.push(m); console.log("FAIL", cur ? "[" + [...REC.entries()].find(([, v]) => v === cur)?.[0] + "]" : "", m); } };
export const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} === ${JSON.stringify(b)}`);
export const num = (label, v) => cur.num.push(`${label} = ${v}`);
export const finite = (st) => { for (const c of st.combatants) for (const v of [c.health.value, c.resolve.value, c.armor]) if (!Number.isFinite(v)) return false; return true; };
/* a duel: records the numbers and checks the hero with the power does not do worse than without */
const baselines = new Map();
export function compare(label, withPowers, o = {}) {
  const bkey = JSON.stringify([o.heroAttrs, o.foeAttrs, o.heroHp, o.foeHp, o.foeArmor, o.heroArmor, o.foeHuge, o.foePowers, o.heroFlags, o.foeZone, o.heroRes, o.foeRes, o.foeGear, o.map ? "map" : 0]);
  if (!baselines.has(bkey)) baselines.set(bkey, K.duel([], { runs: RUNS, ...o }));
  const base = baselines.get(bkey), w = K.duel(withPowers, { runs: RUNS, ...o });
  const ci = 1.96 * Math.sqrt(0.25 / RUNS) * Math.SQRT2;
  const d = w.score - base.score;
  const hl = w.r.healthLost.friendly - base.r.healthLost.friendly, fl = w.r.healthLost.enemy - base.r.healthLost.enemy;
  const hs = (w.r.byId.hero?.stress ?? 0) - (base.r.byId.hero?.stress ?? 0);          // change in stress the hero takes per fight
  const better = o.metric === "stress" ? hs < -0.3 : (d > ci || (d >= 0 && (fl > 0.3 || hl < -0.3)));
  cur.duels.push({ label, win: w.score, base: base.score, d, dHeroLost: hl, dFoeLost: fl, dStress: hs, rounds: w.r.rounds.mean, better, expectBetter: o.expectBetter !== false, metric: o.metric, chosen: w.counter });
  if (o.expectBetter !== false && o.metric !== "stress") ok(better || d >= -ci, `${label}: duel ${w.score.toFixed(3)} vs plain ${base.score.toFixed(3)} (not worse than plain)`);
  if (o.expectBetter !== false && o.strict && !(o.noisy && RUNS < 1000)) ok(better, `${label}: clearly better than the same hero without the power (${o.metric === "stress" ? "stress " + hs.toFixed(2) : (d * 100).toFixed(1) + " pts, Health lost " + hl.toFixed(2)})`);
  return { w, base, d, better };
}
export const sixesFor = (n) => Array(n).fill(6);

/* team duel: build(withPower) -> fresh combatants (hero first); the hero's team vs the same team without the power */
export function compareTeam(label, build, o = {}) {
  const run = (withP) => {
    const counter = {}, pH = K.recPolicy(counter, "hero");
    const r = K.simulate({ build: () => ({ map: o.map ?? K.lineMap(3), combatants: build(withP) }), runs: RUNS, seed: 777, policy: { friendly: pH, enemy: K.makePolicy() }, options: { log: false, maxRounds: o.maxRounds ?? 20 } });
    return { r, counter, score: r.winRate.friendly + 0.5 * r.winRate.draw };
  };
  const w = run(true), base = run(false), ci = 1.96 * Math.sqrt(0.25 / RUNS) * Math.SQRT2, d = w.score - base.score;
  const hl = w.r.healthLost.friendly - base.r.healthLost.friendly, fl = w.r.healthLost.enemy - base.r.healthLost.enemy;
  const better = d > ci || (d >= 0 && (fl > 0.3 || hl < -0.3));
  cur.duels.push({ label, win: w.score, base: base.score, d, dHeroLost: hl, dFoeLost: fl, dStress: 0, rounds: w.r.rounds.mean, better, expectBetter: o.expectBetter !== false, chosen: w.counter });
  if (o.expectBetter !== false) ok(better || d >= -ci, `${label}: team duel ${w.score.toFixed(3)} vs ${base.score.toFixed(3)} without (not worse)`);
  if (o.expectBetter !== false && o.strict && !(o.noisy && RUNS < 1000)) ok(better, `${label}: team clearly better with the power (${(d * 100).toFixed(1)} pts, Health lost ${hl.toFixed(2)})`);
  return { w, base, d, better };
}


export { K, TABLE, QUICK, RUNS };
