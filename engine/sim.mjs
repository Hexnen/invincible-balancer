/* Monte Carlo driver. simulate({ build, runs, seed, policy, options }) runs many fights; build(i) returns a FRESH createState input
   ({ map, combatants, challenge?, options? }); the seed of fight i is derived from `seed` and i, so the same call gives the same numbers. */

import { createState, runFight, modelErrors } from "./combat.mjs";
import { sanitizeInput } from "./sanitize.mjs";

const mix = (seed, i) => (Math.imul(seed ^ 0x9E3779B9, 0x85EBCA6B) + Math.imul(i + 1, 0xC2B2AE35)) >>> 0;

/* error text of a model hook -> a stable key (numbers folded), so 2000 identical failures count as one entry */
const errKey = (e) => String(typeof e === "string" ? e : e?.message ?? e).replace(/(?<![A-Za-z_])-?\d+(\.\d+)?/g, "N").slice(0, 200);
const MAX_ERROR_KEYS = 20;

/* -> { runs, winRate, ..., warnings: string[], errors: { "talent:X.prepare: msg": number of runs it happened in }, errorRuns, joint }
   `errors` lists the effect-model hooks that threw (the engine swallows them and goes on without the effect): a non-empty `errors` means the numbers
   are computed as if that effect did not exist. `warnings` also carries what sanitizeInput changed in the inputs. runs <= 0 gives a zero-run result
   (rates 0, winCI95 1), never NaN. `joint` = exact joint risk of the heroes who started standing { n, heroes, anyOut, allOut, expOut, anyDead } (no keepResults needed). */
export function simulate({ build, runs = 1000, seed = 1, policy = null, options = null, keepResults = false }) {
  const warnings = [];
  const warnOnce = (m) => { if (warnings.length < 50 && !warnings.includes(m)) warnings.push(m); };
  if (typeof build !== "function") throw new Error("simulate: build must be a function returning a fresh input { map, combatants, ... }");
  if (typeof runs === "string" && runs.trim() !== "" && Number.isFinite(Number(runs))) runs = Number(runs);
  if (typeof runs !== "number" || !Number.isFinite(runs)) { warnOnce(`runs ${String(runs)} is not a finite number: using 1000`); runs = 1000; }
  runs = Math.max(0, Math.floor(runs));
  const agg = {
    runs, wins: { friendly: 0, enemy: 0, draw: 0 }, rounds: { sum: 0, sumSq: 0, hist: {} }, healthLost: { friendly: 0, enemy: 0 }, healthLeft: { friendly: 0, enemy: 0 },
    deaths: { friendly: 0, enemy: 0 }, survivors: { friendly: 0, enemy: 0 }, byId: {}, outcomes: {}, missing: new Set(), results: keepResults ? [] : undefined,
    errors: new Map(), errorRuns: 0, joint: { n: 0, heroes: 0, any: 0, all: 0, out: 0, dead: 0 },
  };
  for (let i = 0; i < runs; i++) {
    const raw = build(i);
    if (raw === undefined || raw === null) throw new Error("simulate: build() returned nothing (it must return a fresh input object)");
    const san = sanitizeInput(raw);
    for (const w of san.warnings) warnOnce(w);
    const input = san.input;
    const g0 = modelErrors().length;
    const state = createState({ ...input, seed: mix(seed, i), options: { log: false, ...(input.options ?? {}), ...(options ?? {}) }, policy: policy ?? input.policy });
    const alive0 = new Set(state.combatants.filter((c) => c.side === "friendly" && c.kind !== "vehicle" && !c.dead && !c.broken && !c.flags?.ko && !c.flags?.fled).map((c) => c.id));
    const res = runFight(state);
    // errors of the model hooks: the core's per-fight list (state.errors / result.errors) when it has one, else the global log's growth during this fight
    const own = Array.isArray(state.errors) && state.errors.length ? state.errors : Array.isArray(res?.errors) && res.errors.length ? res.errors : null;
    const g = modelErrors();
    const errs = own ?? (g.length > g0 ? g.slice(g0) : []);
    if (errs.length) {
      agg.errorRuns++;
      for (const k of new Set(errs.map(errKey))) if (agg.errors.has(k) || agg.errors.size < MAX_ERROR_KEYS) agg.errors.set(k, (agg.errors.get(k) ?? 0) + 1);
    }
    if (g.length > 500) g.splice(0, g.length - 100);                      // the global log never grows without bound
    agg.wins[res.winner]++;
    agg.rounds.sum += res.rounds; agg.rounds.sumSq += res.rounds * res.rounds;
    agg.rounds.hist[res.rounds] = (agg.rounds.hist[res.rounds] ?? 0) + 1;
    for (const s of ["friendly", "enemy"]) {
      agg.healthLost[s] += res.healthLost[s]; agg.healthLeft[s] += res.healthLeft[s];
      agg.deaths[s] += res.deaths[s].length; agg.survivors[s] += res.survivors[s].length;
    }
    let outN = 0;
    for (const c of state.combatants) {
      const b = (agg.byId[c.id] ??= { name: c.name, side: c.side, dead: 0, dying: 0, broken: 0, out: 0, healthLost: 0, stress: 0, damageDealt: 0 });
      if (c.dead) b.dead++;
      if (c.flags.dying) b.dying++;
      if (c.broken) b.broken++;
      const out = c.broken || c.dead || c.flags.fled;
      if (out) { b.out++; if (alive0.has(c.id)) outN++; }
      b.healthLost += c.stats.initialHealth - c.health.value; b.stress += c.stats.stressTaken; b.damageDealt += c.stats.damageDealt;
    }
    {   // joint outcome of the heroes who started the fight standing
      const J = agg.joint; J.n++; J.heroes = alive0.size; J.out += outN;
      if (outN > 0) J.any++;
      if (alive0.size > 0 && outN === alive0.size) J.all++;
      if ((res.deaths?.friendly ?? []).some((id) => alive0.has(id))) J.dead++;
    }
    if (res.outcome) agg.outcomes[res.outcome] = (agg.outcomes[res.outcome] ?? 0) + 1;
    for (const m of res.missing) agg.missing.add(m);
    if (keepResults) agg.results.push(res);
  }
  if (runs === 0) warnOnce("zero runs: no results");
  const errors = Object.fromEntries(agg.errors);
  if (agg.errors.size) warnOnce(`effect models failed in ${agg.errorRuns} of ${runs} runs (${[...agg.errors.keys()].slice(0, 3).join("; ")}): the numbers are computed without those effects`);
  const n = Math.max(1, runs), p = agg.wins.friendly / n;
  const mean = agg.rounds.sum / n;
  const J = agg.joint;
  return {
    runs,
    winRate: { friendly: p, enemy: agg.wins.enemy / n, draw: agg.wins.draw / n },
    winCI95: runs ? 1.96 * Math.sqrt(p * (1 - p) / n) : 1,
    rounds: { mean, sd: Math.sqrt(Math.max(0, agg.rounds.sumSq / n - mean * mean)), hist: agg.rounds.hist },
    healthLost: { friendly: agg.healthLost.friendly / n, enemy: agg.healthLost.enemy / n },
    healthLeft: { friendly: agg.healthLeft.friendly / n, enemy: agg.healthLeft.enemy / n },
    deaths: { friendly: agg.deaths.friendly / n, enemy: agg.deaths.enemy / n },
    survivors: { friendly: agg.survivors.friendly / n, enemy: agg.survivors.enemy / n },
    byId: Object.fromEntries(Object.entries(agg.byId).map(([k, b]) => [k, { name: b.name, side: b.side, pDead: b.dead / n, pDying: b.dying / n, pBroken: b.broken / n, pOut: b.out / n, healthLost: b.healthLost / n, stress: b.stress / n, damageDealt: b.damageDealt / n }])),
    outcomes: Object.fromEntries(Object.entries(agg.outcomes).map(([k, v]) => [k, v / n])),
    missing: [...agg.missing],
    warnings, errors, errorRuns: agg.errorRuns,
    joint: J.n ? { n: J.n, heroes: J.heroes, anyOut: J.any / J.n, allOut: J.all / J.n, expOut: J.out / J.n, anyDead: J.dead / J.n } : null,
    results: agg.results,
  };
}
