/* Calibration of the fast model (model.mjs) against the simulator (sim.mjs).
   run: node engine/tools/calibrate.mjs [--n 300] [--runs 300] [--seed 7] [--powers] [--challenge] [--wounded] [--distant] [--multi] [--tempo] [--cache file.json] [--fit] [--only key1,key2] [--fit-challenge] [--pool a.json,b.json] [--held c.json,d.json]
   --only restricts --fit to the named DIST_KEYS (the logistic is still refitted unless --keep-cal).
   --tempo = the approach-tempo family: pairings of the wounded table at full Health, 2-4 zones apart (`dist = 2 + seed % 3`), 40% of the fighters with a ranged weapon (point blank [0, 2-4] or minimum range [1, 4-6]),
   25% with a movement power (Flight, Leaping, Super-Speed), one minion group in 20% of the encounters.
   Generates a family of encounters (heroes 1-5, enemies 1-8, minion groups, ranks, armor, ranged gear, optional catalog powers, zone distance, optional challenge; --wounded = the
   'wounded and lopsided' family: 1v3, 3v1 ... pairings, rank mismatch -2..+3, current Health 10-100% of max), simulates each one `runs` times, and compares the model's predicted hero win
   probability with the simulated win rate: correlation, MAE, RMSE, bias, bias per stratum and the pairwise ranking agreement. With --fit it searches the constants of the distribution core
   (DIST_KEYS) and refits the logistic map to minimise the RMSE and prints the constants to paste into MODEL_PARAMS. --cache stores the simulated rows; --pool fits on several cached
   datasets pooled (no simulation) and --held reports other cached datasets with the fitted constants (held-out RMSE). Recipe used for the shipped constants: fit sets plain seed 71 (n 400),
   wounded seed 74 (n 400), challenge seed 72 (n 200), powers seed 73 (n 200), 300 runs each; held-out: plain 61 / 81, wounded 64 / 82, challenge 62 / 83, powers 63 / 84. */

import fs from "node:fs";
import { rng as makeRng } from "../dice.mjs";
import { simulate } from "../sim.mjs";
import { makeMap } from "../zones.mjs";
import { rateEncounter, MODEL_PARAMS } from "../model.mjs";
import { registerAll } from "../effects/index.mjs";

/* ------------------------------------------------------------------ generator ------------------------------------------------------------------ */

const ATTRS = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
const SAFE_POWERS = [
  ["Strike", ["basic", "major"]], ["Blast", ["basic", "major"]], ["Protection", ["basic", "major"]], ["Stun", ["basic"]], ["Distress", ["basic"]],
  ["Defiance", ["basic"]], ["Snare", ["basic"]], ["Affliction", ["basic"]],
];

const ri = (r, a, b) => a + Math.floor(r() * (b - a + 1));
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

function makeAttrs(r, points, minV = 1, maxV = 9) {
  const a = Object.fromEntries(ATTRS.map((k) => [k, minV]));
  let left = points - minV * 6;
  const w = ATTRS.map(() => 0.4 + r() * r() * 2.2);
  const ws = w.reduce((x, y) => x + y, 0);
  ATTRS.forEach((k, i) => { const add = Math.min(maxV - minV, Math.round(left * w[i] / ws * (0.75 + r() * 0.5))); a[k] += add; });
  // spend what is left one point at a time
  let guard = 200, tot = ATTRS.reduce((s, k) => s + a[k], 0);
  while (tot < points && guard--) { const k = pick(r, ATTRS); if (a[k] < maxV) { a[k]++; tot++; } }
  while (tot > points && guard--) { const k = pick(r, ATTRS); if (a[k] > minV) { a[k]--; tot--; } }
  return a;
}

let idc = 0;
function mkFighter(r, side, rank, opt) {
  const id = `${side[0]}${++idc}`;
  const points = 17 + rank * 3 + ri(r, -2, 3);
  const attrs = makeAttrs(r, points);
  const hp = 6 + Math.round(rank * 1.5 + r() * 4);
  const res = ri(r, 4, 8);
  const c = { id, name: id, side, kind: side === "friendly" ? "hero" : (r() < 0.35 ? "hero" : "npc"), attrs, health: { value: hp, max: hp }, resolve: { value: res, max: res }, armor: r() < 0.35 ? ri(r, 1, 1 + Math.floor(rank / 1.5 + 0.4)) : 0 };
  if (side === "enemy" && c.kind === "hero") c.flags = { major: true };
  if (opt.tempo) {
    // tempo family: ranged weapons of every kind (point blank allowed [0, n], or a minimum range [1, n] = sniper / launcher that is weak up close) and 25% movers
    if (r() < 0.4) { const mn = r() < 0.35 ? 1 : 0; c.gear = [{ name: "Blaster", kind: "weapon", damage: ri(r, 2, 4), range: [mn, mn ? ri(r, 4, 6) : ri(r, 2, 4)], sharp: false }]; }
  } else if (r() < 0.3) c.gear = [{ name: "Blaster", kind: "weapon", damage: ri(r, 2, 4), range: [0, 3], sharp: false }];
  if (opt.powers && r() < 0.7) {
    c.powers = [];
    for (let i = ri(r, 1, 2); i > 0; i--) { const [name, lv] = pick(r, SAFE_POWERS); if (!c.powers.some((p) => p.name === name)) c.powers.push({ name, level: pick(r, lv), boosts: [], limits: [] }); }
  }
  // distant family: a quarter of the fighters has a movement power (the policy closes with it and then strikes with a plain blow instead of charging)
  if (opt.distant && r() < 0.25) (c.powers ??= []).push({ name: pick(r, ["Flight", "Leaping", "Flight"]), level: pick(r, ["basic", "major"]), boosts: [], limits: [] });
  if (opt.tempo && r() < 0.25) (c.powers ??= []).push({ name: pick(r, ["Flight", "Leaping", "Super-Speed", "Flight"]), level: pick(r, ["basic", "major"]), boosts: [], limits: [] });
  return c;
}

function mkMinions(r, rank, count) {
  const id = `m${++idc}`;
  const base = 2 + (rank > 1 ? 1 : 0);
  return { id, name: id, side: "enemy", kind: "minions", attrs: { fighting: base, agility: ri(r, 2, 3), strength: ri(r, 2, 4), reason: 2, intuition: 2, presence: 2 }, health: { value: count, max: count }, resolve: { value: 2, max: 2 }, minions: { count }, armor: 0 };
}

/* a generated encounter spec: plain data, build() makes fresh combatants + map for each simulated fight */
export function generateEncounter(seed, opt = {}) {
  const r = makeRng(seed * 7919 + 13);
  // 'wounded and lopsided' family: counts from a table of uneven pairings (1v3, 3v1 ...), rank mismatch -2..+3, current Health 10-100% of max (12% of fighters at exactly 1)
  const WOUND_PAIRS = [[1, 3], [3, 1], [1, 1], [2, 2], [2, 3], [3, 2], [1, 2], [2, 1], [4, 2], [2, 4], [1, 1], [3, 3]];
  const wp = (opt.wounded || opt.distant || opt.tempo) ? pick(r, WOUND_PAIRS) : null;
  const nHeroes = opt.nHeroes ?? (wp ? wp[0] : ri(r, 1, 5));
  const rank = opt.rank ?? ri(r, 0, 3);
  const enemyRank = Math.max(0, opt.tempo ? rank + ri(r, -1, 1) : wp ? rank + ri(r, -2, 3) : rank + ri(r, -1, 1));
  const spec = { seed, nHeroes, rank, enemyRank, heroes: [], enemies: [], minions: [], dist: ri(r, 0, 3), challenge: null, powers: !!opt.powers, wounded: !!(opt.wounded || opt.distant), distant: !!opt.distant, tempo: !!opt.tempo };
  if (opt.distant) spec.dist = 1 + (seed % 3);       // "wounded and lopsided at distance": the first round starts with the sides 1-3 zones apart
  if (opt.tempo) spec.dist = 2 + (seed % 3);         // tempo family: 2-4 zones apart, mixed ranged / melee / movers (the approach decides who strikes first)
  idc = seed * 100;
  for (let i = 0; i < nHeroes; i++) spec.heroes.push(mkFighter(r, "friendly", rank, opt));
  // enemies: roughly match the party's power, with a wide spread
  const boss = wp ? false : r() < 0.2;
  const nEnemy = opt.nEnemies ?? (wp ? wp[1] : r() < 0.12 ? 0 : boss ? 1 : Math.max(1, Math.round(nHeroes * (0.4 + r() * 0.9))));
  for (let i = 0; i < nEnemy; i++) spec.enemies.push(mkFighter(r, 'enemy', enemyRank + (boss ? ri(r, 1, 3) : r() < 0.2 ? 1 : 0), opt));
  if (opt.tempo && r() < 0.2) spec.minions.push(mkMinions(r, enemyRank, ri(r, 3, 8)));
  if (!wp && (r() < 0.4 || nEnemy === 0)) for (let g = ri(r, 1, 2); g > 0; g--) spec.minions.push(mkMinions(r, enemyRank, ri(r, 3, nEnemy > 2 ? 6 : 10)));
  if (opt.challenge) {
    const cr = ri(r, 2, 8), tl = ri(r, 2, 5);
    spec.challenge = { name: "gen", cr, timeLimit: tl, objectives: [{ name: "Work", options: [{ attr: pick(r, ["strength", "agility", "reason"]), power: "Hero Tag" }, { attr: pick(r, ["reason", "presence", "intuition"]), power: "Hero Tag" }] }] };
    // the simulator lets EVERY combatant work an objective it qualifies for (see dev/integration-bugs.md): a marker power only the heroes carry keeps the family about the party's challenge
    for (const h of spec.heroes) (h.powers ??= []).push({ name: "Hero Tag", level: "basic", boosts: [], limits: [] });
    if (r() < 0.4) { spec.enemies = []; spec.minions = []; }
  }
  if (opt.multi) {
    // several challenges at once (engine: createState({ challenges })): friendly ones worked by the party, enemy ones worked by the opposition (a solved one is an enemy win), hazard-only ones only tick.
    // objectives need a marker power only the intended workers carry (see above)
    const k = ri(r, 2, 3), list = [];
    for (let i = 0; i < k; i++) {
      const kind = i === 0 ? "friendly" : r() < 0.15 ? "hazard" : r() < 0.3 ? "enemy" : "friendly";
      const cr = ri(r, 2, 7), tl = ri(r, 2, 5);
      if (kind === "hazard") { list.push({ name: `hz${i}`, cr: 3, timeLimit: tl, hazardOnly: true, side: null, objectives: [] }); continue; }
      const tag = kind === "enemy" ? "Foe Tag" : "Hero Tag";
      list.push({ name: `${kind[0]}ch${i}`, side: kind, cr: kind === "enemy" ? Math.max(2, cr - 1) : cr, timeLimit: tl, objectives: [{ name: "Work", options: [{ attr: pick(r, ["strength", "agility", "reason"]), power: tag }, { attr: pick(r, ["reason", "presence", "intuition"]), power: tag }] }] });
    }
    spec.challenges = list; spec.challenge = null;
    const tagP = (n) => ({ name: n, level: "basic", boosts: [], limits: [] });
    for (const h of spec.heroes) (h.powers ??= []).push(tagP("Hero Tag"));
    if (list.some((c) => c.side === "enemy")) for (const e of spec.enemies) (e.powers ??= []).push(tagP("Foe Tag"));
    if (!list.some((c) => c.side === "enemy") && r() < 0.35) { spec.enemies = []; spec.minions = []; }
  }
  if (spec.enemies.length + spec.minions.length === 0 && !spec.challenge && !spec.challenges) spec.enemies.push(mkFighter(r, "enemy", enemyRank, opt));
  if (wp && !opt.tempo) {
    for (const c of [...spec.heroes, ...spec.enemies]) {
      const f = r() < 0.12 ? 0 : 0.1 + 0.9 * r();
      c.health.value = f === 0 ? 1 : Math.max(1, Math.min(c.health.max, Math.round(c.health.max * f)));
      if (r() < 0.3) c.resolve.value = ri(r, 0, c.resolve.max);
    }
  }
  return spec;
}

const clone = (o) => JSON.parse(JSON.stringify(o));
export function inputOf(spec) {
  const ids = ["z0", "z1", "z2", "z3", "z4"];
  const map = makeMap(ids.map((id) => ({ id, terrain: "street" })), ids.slice(0, 4).map((a, i) => ({ a, b: ids[i + 1] })));
  const combatants = [];
  for (const h of spec.heroes) combatants.push({ ...clone(h), zone: "z0" });
  const ez = "z" + spec.dist;
  for (const e of spec.enemies) combatants.push({ ...clone(e), zone: ez });
  for (const m of spec.minions) combatants.push({ ...clone(m), zone: ez });
  return spec.challenges ? { map, combatants, challenge: null, challenges: spec.challenges.map(clone) } : { map, combatants, challenge: spec.challenge ? clone(spec.challenge) : null };
}

/* ------------------------------------------------------------------ evaluation ------------------------------------------------------------------ */

export function simulateSpec(spec, runs, seed = 1) {
  const r = simulate({ build: () => inputOf(spec), runs, seed: seed + spec.seed * 31 });
  return { win: r.winRate.friendly, ci: r.winCI95, rounds: r.rounds.mean };
}

export function metrics(rows, pred) {
  const n = rows.length;
  const xs = rows.map((r) => pred(r)), ys = rows.map((r) => r.sim);
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0, ae = 0, se = 0, bias = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    const e = xs[i] - ys[i]; ae += Math.abs(e); se += e * e; bias += e;
    if (Math.abs(e) <= 0.15) band++;
  }
  return { n, corr: sxy / Math.sqrt(sxx * syy || 1), mae: ae / n, rmse: Math.sqrt(se / n), bias: bias / n, within15: band / n };
}

const strata = {
  "heroes 1-2": (r) => r.spec.nHeroes <= 2, "heroes 3-5": (r) => r.spec.nHeroes >= 3,
  "no minions": (r) => r.spec.minions.length === 0, "with minions": (r) => r.spec.minions.length > 0,
  "ranged gear": (r) => [...r.spec.heroes, ...r.spec.enemies].some((c) => c.gear), "challenge": (r) => !!r.spec.challenge, "multi-challenge": (r) => !!r.spec.challenges, "enemy challenge": (r) => !!r.spec.challenges?.some((c) => c.side === "enemy"),
  "sim win <25%": (r) => r.sim < 0.25, "sim win 25-75%": (r) => r.sim >= 0.25 && r.sim <= 0.75, "sim win >75%": (r) => r.sim > 0.75,
  "wounded set": (r) => !!r.spec.wounded, "1-HP fighter": (r) => [...r.spec.heroes, ...r.spec.enemies].some((c) => c.health.value === 1),
  "distance 0": (r) => r.spec.dist === 0, "distance 1": (r) => r.spec.dist === 1, "distance 2": (r) => r.spec.dist === 2, "distance 3": (r) => r.spec.dist === 3, "distance 4": (r) => r.spec.dist === 4, "distance 2-3": (r) => r.spec.dist >= 2,
  "tempo set": (r) => !!r.spec.tempo,
};

export function evaluate(rows, params = null) {
  const t0 = performance.now();
  for (const r of rows) r.pred = rateEncounter(inputOf(r.spec), params).pWin;
  const ms = (performance.now() - t0) / rows.length;
  const total = metrics(rows, (r) => r.pred);
  const by = {};
  for (const [k, f] of Object.entries(strata)) { const sub = rows.filter(f); if (sub.length >= 5) by[k] = metrics(sub, (r) => r.pred); }
  return { total, by, msPerEval: ms };
}

/* ------------------------------------------------------------------ fitting ------------------------------------------------------------------ */

function nelderMead(f, x0, step, iters = 200) {
  const n = x0.length;
  let pts = [x0.slice()];
  for (let i = 0; i < n; i++) { const p = x0.slice(); p[i] += step[i]; pts.push(p); }
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    pts = idx.map((i) => pts[i]); vals = idx.map((i) => vals[i]);
    const c = Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const along = (t) => c.map((v, j) => v + t * (pts[n][j] - v));
    const xr = along(-1), fr = f(xr);
    if (fr < vals[0]) { const xe = along(-2), fe = f(xe); if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; } }
    else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; }
    else {
      const xc = along(fr < vals[n] ? -0.5 : 0.5), fc = f(xc);
      if (fc < Math.min(fr, vals[n])) { pts[n] = xc; vals[n] = fc; }
      else for (let i = 1; i <= n; i++) { pts[i] = pts[0].map((v, j) => v + 0.5 * (pts[i][j] - v)); vals[i] = f(pts[i]); }
    }
  }
  const b = vals.indexOf(Math.min(...vals));
  return { x: pts[b], f: vals[b] };
}

const sig = (z) => 1 / (1 + Math.exp(-z));
const logit = (p) => { p = Math.min(1 - 1e-4, Math.max(1e-4, p)); return Math.log(p / (1 - p)); };
/* refit the logistic map z = b0 + bL*L + bM*margin (and the challenge blend untouched) by least squares on the win rate, with the other constants fixed */
export function fitLogistic(rows, params) {
  const feats = rows.map((r) => { const m = rateEncounter(inputOf(r.spec), { ...params, cal: { b0: 0, bL: 1, bM: 0, bD: 1 } }); return { f: m.features, pCh: m.features.pCh, noEnemy: m.sides.enemy.standing === 0, y: r.sim, ch: !!(r.spec.challenge || r.spec.challenges), noHero: m.sides.friendly.standing === 0 }; });
  const loss = ([bD, bL, bM]) => {
    const b0 = 0;                    // symmetry: two identical sides must rate 0, so no intercept
    let s = 0;
    for (const x of feats) {
      let p = x.noHero ? 0 : x.noEnemy ? 1 : sig(b0 + (x.f.pD == null ? 0 : bD * logit(x.f.pD)) + bL * Math.max(-4, Math.min(4, x.f.L)) + bM * x.f.margin) * x.f.pFin;
      p *= x.pCh;
      s += (p - x.y) ** 2;
    }
    return s / feats.length;
  };
  const best = nelderMead(loss, [params.cal.bD ?? 1, params.cal.bL, params.cal.bM], [0.5, 0.5, 0.5], 200);
  return { b0: 0, bD: best.x[0], bL: best.x[1], bM: best.x[2], mse: best.f };
}

/* constants of the distribution core searched by --fit: [name, low, high] */
export const DIST_KEYS = [["defUse", 0, 1], ["dblP", 0.5, 1], ["closeFactor", 0, 1.5], ["corr", 0, 4], ["corrMute", 0, 3], ["rallyUse", 0, 1], ["actEff", 0.4, 1], ["utilW", 0.2, 1.2], ["banterUse", 0, 1],
  ["fleeP", 0, 1], ["pushStress", 0, 2], ["helpUse", 0, 1], ["focus", 0, 1.6], ["threatW", 0, 1.5], ["healW", 0.1, 1], ["closeDef", 0, 1], ["chargeW", 0, 1.5], ["fleeStart", 0, 1],
  ["retreat", 0, 2.5], ["quickLoss", 0, 1], ["move2", 0, 1], ["roomShare", 0, 1.5]];
/* the constants a fit prints (paste into MODEL_PARAMS) */
export const FIT_FIELDS = [...DIST_KEYS.map((k) => k[0]), "push", "challenge", "cal"];

/* share of pairs of encounters whose simulated win rates differ by more than `gap` that the model puts in the same order (rows need .pred) */
export function rankAgreement(rows, gap = 0.25) {
  let agree = 0, tot = 0;
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    const d = rows[i].sim - rows[j].sim;
    if (Math.abs(d) > gap) { tot++; if ((rows[i].pred - rows[j].pred) * d > 0) agree++; }
  }
  return { agree: tot ? agree / tot : 1, pairs: tot };
}

export function fitAll(rows, base = MODEL_PARAMS, rounds = 2, only = null, keepCal = false) {
  let params = { ...base, cal: { ...base.cal }, challenge: { ...base.challenge }, push: { ...base.push } };
  const setPath = (p, k, v) => { if (k.includes('.')) { const [a, b] = k.split('.'); return { ...p, [a]: { ...p[a], [b]: v } }; } return { ...p, [k]: v }; };
  const getPath = (p, k) => (k.includes('.') ? p[k.split('.')[0]][k.split('.')[1]] : p[k]);
  const keys = only ?? DIST_KEYS;
  const rmse = (p) => evaluate(rows, p).total.rmse;
  const refitCal = () => { if (keepCal) return; const cl = fitLogistic(rows, params); params.cal = { b0: cl.b0, bD: cl.bD, bL: cl.bL, bM: cl.bM }; };
  refitCal();
  for (let round = 0; round < rounds; round++) {
    for (const [k, lo, hi] of keys) {
      let bestV = getPath(params, k), bestE = rmse(params);
      for (let s = 0; s <= 6; s++) {
        const v = lo + (hi - lo) * s / 6;
        const p = setPath(params, k, v); const e = rmse(p);
        if (e < bestE - 1e-5) { bestE = e; bestV = v; }
      }
      params = setPath(params, k, bestV);
      refitCal();
    }
  }
  const pushKeys = only ? [] : ["hero", "npc", "minions"];
  for (const k of pushKeys) {
    let bestV = params.push[k], bestE = rmse(params);
    for (const v of [0, 0.25, 0.5, 0.75, 1]) { const p = { ...params, push: { ...params.push, [k]: v } }; const e = rmse(p); if (e < bestE - 1e-5) { bestE = e; bestV = v; } }
    params.push = { ...params.push, [k]: bestV };
  }
  refitCal();
  return params;
}

/* ------------------------------------------------------------------ dataset ------------------------------------------------------------------ */

export function buildDataset({ n = 300, runs = 300, seed = 7, powers = false, challenge = false, wounded = false, distant = false, multi = false, tempo = false, cache = null } = {}) {
  if (cache && fs.existsSync(cache)) { const d = JSON.parse(fs.readFileSync(cache, "utf8")); if (d.n === n && d.runs === runs && d.seed === seed && d.powers === powers && d.challenge === challenge && !!d.wounded === wounded && !!d.distant === distant && !!d.multi === multi && !!d.tempo === tempo) return d.rows; }
  registerAll();
  const rows = [], skipped = [];
  for (let i = 0; i < n; i++) {
    const spec = generateEncounter(seed * 100000 + i, { powers, challenge, wounded, distant, multi, tempo });
    let s;
    try { s = simulateSpec(spec, runs, seed); } catch (e) { skipped.push(`${spec.seed}: ${String(e.message).slice(0, 60)}`); continue; }   // an effect model crashing the simulator is reported, not fitted
    rows.push({ spec, sim: s.win, ci: s.ci, rounds: s.rounds });
  }
  if (skipped.length) console.log(`skipped ${skipped.length} encounters whose simulation threw (${skipped[0]})`);
  if (cache) fs.writeFileSync(cache, JSON.stringify({ n, runs, seed, powers, challenge, wounded, distant, multi, tempo, rows }));
  return rows;
}

const fmt = (m) => `n=${m.n} corr=${m.corr.toFixed(3)} MAE=${(m.mae * 100).toFixed(1)}pp RMSE=${(m.rmse * 100).toFixed(1)}pp bias=${(m.bias * 100 >= 0 ? "+" : "") + (m.bias * 100).toFixed(1)}pp within15pp=${(m.within15 * 100).toFixed(0)}%`;

export function report(rows, params = null) {
  const ev = evaluate(rows, params);
  const lines = ["TOTAL  " + fmt(ev.total)];
  for (const [k, m] of Object.entries(ev.by)) lines.push(k.padEnd(16) + fmt(m));
  const ra = rankAgreement(rows);
  lines.push(`rank agreement (pairs > 25pp apart) ${(ra.agree * 100).toFixed(1)}% of ${ra.pairs}`);
  lines.push(`model ${ev.msPerEval.toFixed(3)} ms / evaluation`);
  return { text: lines.join("\n"), ev };
}

async function main() {
  const a = process.argv.slice(2);
  const arg = (k, d) => { const i = a.indexOf("--" + k); return i < 0 ? d : (typeof d === "number" ? Number(a[i + 1]) : a[i + 1]); };
  const n = arg("n", 300), runs = arg("runs", 300), seed = arg("seed", 7);
  const powers = a.includes("--powers"), challenge = a.includes("--challenge"), wounded = a.includes("--wounded"), distant = a.includes("--distant"), multi = a.includes("--multi"), tempo = a.includes("--tempo");
  const t0 = performance.now();
  // --params '{"challenge":{...},"cal":{...}}' overrides the shipped constants as the starting point (the same one-level merge rateEncounter does)
  const po = arg("params", null) ? JSON.parse(arg("params", null)) : null;
  const BASE = po ? { ...MODEL_PARAMS, ...po, push: { ...MODEL_PARAMS.push, ...(po.push ?? {}) }, challenge: { ...MODEL_PARAMS.challenge, ...(po.challenge ?? {}) }, cal: { ...MODEL_PARAMS.cal, ...(po.cal ?? {}) } } : MODEL_PARAMS;
  // --pool a.json,b.json: skip the simulation and use cached datasets (written by --cache) pooled; --held c.json,d.json: reported separately after a fit
  const pool = arg("pool", null), held = arg("held", null);
  const loadRows = (list) => list.split(",").flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")).rows);
  const rows = pool ? loadRows(pool) : buildDataset({ n, runs, seed, powers, challenge, wounded, distant, multi, tempo, cache: arg("cache", null) });
  const simMs = pool ? 0 : (performance.now() - t0) / (n * runs);
  if (pool) console.log(`pooled ${rows.length} cached encounters from ${pool}`);
  else console.log(`simulated ${n} encounters x ${runs} runs in ${((performance.now() - t0) / 1000).toFixed(1)}s (${(simMs * 1000).toFixed(0)} us per fight, ${(simMs * runs).toFixed(1)} ms per 300-run evaluation)`);
  console.log("--- current constants\n" + report(rows, po ? BASE : null).text);
  const keepCal = a.includes("--keep-cal");
  if (a.includes("--refit-cal")) {
    const cl = fitLogistic(rows, BASE);
    const p = { ...BASE, cal: { b0: cl.b0, bD: cl.bD, bL: cl.bL, bM: cl.bM } };
    console.log("--- refitted logistic\n" + report(rows, p).text);
    if (held) for (const hf of held.split(",")) console.log("--- held-out " + hf + "\n" + report(loadRows(hf), p).text);
    console.log(JSON.stringify(p.cal));
  }
  if (a.includes("--fit") || a.includes("--fit-challenge")) {
    const p = a.includes("--fit-challenge") ? fitAll(rows, BASE, 2, [["challenge.outputMult", 0.6, 2.2], ["challenge.attackBias", 0.1, 3], ["challenge.pBlend", 0.3, 1.5], ["challenge.joint", 0, 1]], keepCal) : fitAll(rows, BASE, 2, arg("only", null) ? DIST_KEYS.filter((k) => arg("only", "").split(",").includes(k[0])) : null, keepCal);
    console.log("--- fitted constants\n" + report(rows, p).text);
    if (held) for (const hf of held.split(",")) console.log("--- held-out " + hf + "\n" + report(loadRows(hf), p).text);
    console.log(JSON.stringify(Object.fromEntries(FIT_FIELDS.map((k) => [k, p[k]])), null, 1));
  }
  if (a.includes("--rows")) console.log(rows.map((r) => `${r.spec.seed} H${r.spec.nHeroes} E${r.spec.enemies.length} M${r.spec.minions.length} sim=${r.sim.toFixed(2)} pred=${r.pred?.toFixed(2)}`).join("\n"));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) main();
