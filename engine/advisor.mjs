/* ADVISOR: suggests concrete edits that move an encounter into a target band of hero win probability.
   advise({ input, band | mode, simRuns, budgetMs, options, onProgress, ... }) -> { baseline, band, suggestions[], partial, elapsedMs, stats }
   Anytime: a wall-clock budget (budgetMs, default 6000) ends the search; the best suggestions found so far come back with partial: true.
   Simulations are sequential (batches that stop as soon as the win rate is clearly in / out of the band), repeated edit sets are cached, and the
   live fight state (options.startMidRound, per-combatant startTurn, statuses, injuries) reaches every what-if simulation and the model.
   1. enumerate single edits of the editable side (default: the enemies, plus EVERY challenge of input.challenges[] / input.challenge): minions +/-N, add/remove an enemy, one attribute step, one power level step, armor +/-1, Health +/-2,
   per challenge: time limit, CR, add a copy / remove it (edit descriptors of a challenge carry `challenge: <id>`; without it the first workable challenge, as before)
   2. rate every edit with the fast model (model.mjs), shift by the model's local bias at the baseline, keep the most promising ones (depth 2 beam if depth 1 cannot reach the band)
   3. confirm the best candidates with the simulator (sim.mjs) and rank: confirmed inside the band first, then by distance to the band centre and a small change cost.
   Every suggestion carries `text.{pl,en}` (label) and `reason.{pl,en}` strings. The input is never modified. */

import { simulate } from "./sim.mjs";
import { makeMap } from "./zones.mjs";
import { rateEncounter } from "./model.mjs";
import { registerAll } from "./effects/index.mjs";
import { sanitizeInput, normalizeBand } from "./sanitize.mjs";

export const BANDS = { balanced: [0.40, 0.60], hard: [0.25, 0.40], easy: [0.70, 0.85] };
const LEVELS = ["basic", "major", "massive", "monstrous"];
const ATTR_PL = { fighting: "WALKA", agility: "ZRĘCZNOŚĆ", strength: "SIŁA", reason: "ROZUM", intuition: "INTUICJA", presence: "OBECNOŚĆ" };
const ATTR_EN = { fighting: "FIGHTING", agility: "AGILITY", strength: "STRENGTH", reason: "REASON", intuition: "INTUITION", presence: "PRESENCE" };

const clone = (x) => { try { return structuredClone(x); } catch { return JSON.parse(JSON.stringify(x)); } };
/* Polish plural form: 1 -> one, 2-4 (not 12-14) -> few, else many */
const plN = (n, one, few, many) => (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const dc = (x, d = 1) => x.toFixed(d).replace(".", ",");
const pct = (p) => Math.round(p * 100);

/* the input an advise() / report works on: sanitised (see sanitize.mjs: NaN, null entries, duplicate ids, unknown zone -> Error), cloned, with the live state merged in.
   The sanitiser's warnings are on the non-enumerable property `warnings` of the returned object. */
export function prepare(input, options = null) {
  const san = sanitizeInput(input, { requireMap: false });
  const inp = { ...clone(san.input) };
  Object.defineProperty(inp, "warnings", { value: san.warnings, enumerable: false, writable: true, configurable: true });
  if (options) inp.options = { ...(inp.options ?? {}), ...clone(options) };   // live fight state (startMidRound ...), read by the model and by every simulation
  if (!inp.map) { inp.map = makeMap([{ id: "A", terrain: "street" }], []); for (const c of inp.combatants) { c.zone = "A"; c.alt = 0; } }
  // challenges get the ids the engine would give them (__challenge, __challenge2 ...), so edit descriptors can name one and keep naming it when another is added / removed
  if (Array.isArray(inp.challenges)) inp.challenges.forEach((c, i) => { c.id ??= chKey(c, i); });
  else if (inp.challenge) inp.challenge.id ??= chKey(inp.challenge, 0);
  syncChallenge(inp);
  return inp;
}

/* ------------------------------------------------------------------ challenges of an input ------------------------------------------------------------------ */
/* the engine reads `challenges` (any number) and only falls back to the single `challenge`; `challenge` is kept as the first workable one (what older readers know) */
const chList = (inp) => (Array.isArray(inp.challenges) ? inp.challenges : inp.challenge ? [inp.challenge] : []);
const workable = (c) => !c.hazardOnly && c.side !== null;
function chKey(c, i) { return c.id ?? `__challenge${i ? i + 1 : ""}`; }
function chOf(inp, key) { const l = chList(inp); return (key != null ? l.find((c, i) => chKey(c, i) === key) : l.find(workable) ?? l[0]) ?? null; }
function syncChallenge(inp) { if (Array.isArray(inp.challenges)) inp.challenge = inp.challenges.find(workable) ?? null; }
const chName = (inp, c) => (chList(inp).length > 1 ? ` «${c.name ?? c.id}»` : "");
const chSide = (c) => (c.side === "enemy" ? { pl: " przeciwnika", en: " (enemy side)" } : { pl: "", en: "" });

/* ------------------------------------------------------------------ edits ------------------------------------------------------------------ */

/* an edit = plain descriptor { type, id?, attr?, power?, by, cost, text:{pl,en} }; applyEdit(input, edit) performs it on a (cloned) input */
const find = (inp, id) => inp.combatants.find((c) => c.id === id);
function addOne(inp, e) {
  const src = find(inp, e.id); const k = clone(src); let i = 2; k.id = `${e.id}+`;
  while (inp.combatants.some((x) => x.id === k.id)) k.id = `${e.id}+${i++}`;
  k.name = `${src.name ?? src.id} (${i})`; k.health.value = k.health.max ?? k.health.value;
  // a new fighter is fresh: none of the live state of the one it copies (spent actions, conditions, injuries, flags of the round in progress)
  delete k.startTurn; delete k.live; k.statuses = []; k.crits = []; k.broken = false; k.stressedOut = false; k.dead = false;
  if (k.resolve) k.resolve.value = k.resolve.max ?? k.resolve.value;
  if (k.stats?.adapterTarget) k.stats.adapterTarget = { health: "full", resolve: "full" };      // the adapter's scanned current values are applied in prepare: a fresh copy is full
  if (k.flags) { const { sceneActions, ko, fled, dying, unaware, ...keep } = k.flags; k.flags = keep; }
  inp.combatants.push(k);
}
const APPLY = {
  minions(inp, e) { const c = find(inp, e.id); const n = Math.max(1, (c.minions?.count ?? c.health.value) + e.by); c.minions = { ...(c.minions ?? {}), count: n }; c.health.value = n; c.health.max = Math.max(c.health.max ?? 0, n); },
  addFighter(inp, e) { for (let n = 0; n < Math.max(1, e.by); n++) addOne(inp, e); },
  removeFighter(inp, e) { inp.combatants = inp.combatants.filter((x) => x.id !== e.id); },
  attr(inp, e) { find(inp, e.id).attrs[e.attr] += e.by; },
  armor(inp, e) { const c = find(inp, e.id); c.armor = (c.armor ?? 0) + e.by; },
  health(inp, e) { const x = find(inp, e.id); x.health.max = Math.max(1, (x.health.max ?? x.health.value) + e.by); x.health.value = Math.max(1, x.health.value + e.by); const t = x.stats?.adapterTarget; if (typeof t?.health === "number") t.health = Math.max(1, t.health + e.by); },
  power(inp, e) { const x = find(inp, e.id).powers.find((q) => q.name === e.power); x.level = LEVELS[Math.max(0, Math.min(LEVELS.length - 1, LEVELS.indexOf(x.level ?? "basic") + e.by))]; },
  timeLimit(inp, e) { const c = chOf(inp, e.challenge); c.timeLimit += e.by; if (c.timeLeft != null) c.timeLeft += e.by; },
  cr(inp, e) { const c = chOf(inp, e.challenge); c.cr = (c.cr ?? 0) + e.by; if (c.maxCr != null) c.maxCr += e.by; },
  addChallenge(inp, e) {
    const src = chOf(inp, e.challenge); const key = e.challenge ?? chKey(src, chList(inp).indexOf(src));
    if (!Array.isArray(inp.challenges)) inp.challenges = inp.challenge ? [inp.challenge] : [];
    for (let n = 0; n < Math.max(1, e.by); n++) {
      const k = clone(src); let i = 2; k.id = `${key}+`;
      while (inp.challenges.some((x) => x.id === k.id)) k.id = `${key}+${i++}`;
      k.name = `${src.name ?? src.id} (${i})`; k.cr = k.maxCr ?? k.cr; k.timeLeft = k.timeLimit; k.done = false; k.failed = false; k.resets = 0; k.penalty = 0; delete k.index;
      inp.challenges.push(k);
    }
  },
  removeChallenge(inp, e) { const c = chOf(inp, e.challenge); if (!Array.isArray(inp.challenges)) inp.challenges = inp.challenge ? [inp.challenge] : []; inp.challenges = inp.challenges.filter((x) => x !== c); },
};
export const applyEdit = (inp, e) => { APPLY[e.type](inp, e); syncChallenge(inp); };

function enumerateEdits(input, { editSide = "enemy", maxEnemies = 10, maxChallenges = 4 } = {}) {
  const out = [];
  const mine = input.combatants.filter((c) => c.side === editSide && c.kind !== "challenge" && !c.dead && !c.flags?.ko && !c.flags?.fled && !/\+\d*$/.test(c.id));   // copies made by an earlier "add fighter" step are not edited again (the copy count is merged instead)
  const npcs = mine.filter((c) => c.kind !== "minions");
  const groups = mine.filter((c) => c.kind === "minions");
  const nm = (c) => c.name ?? c.id;

  for (const g of groups) {
    const n0 = g.minions?.count ?? g.health.value;
    for (const by of [-6, -4, -3, -2, -1, 1, 2, 3, 4, 6, 8]) {
      if (n0 + by < 1) continue;
      out.push({ type: "minions", id: g.id, by, cost: Math.abs(by) * 0.4,
        text: by > 0 ? { pl: `Dodaj ${by} ${plN(by, "pachołka", "pachołki", "pachołków")} do grupy ${nm(g)}`, en: `Add ${by} minion${by === 1 ? "" : "s"} to ${nm(g)}` } : { pl: `Usuń ${-by} ${plN(-by, "pachołka", "pachołki", "pachołków")} z grupy ${nm(g)}`, en: `Remove ${-by} minion${-by === 1 ? "" : "s"} from ${nm(g)}` } });
    }
  }
  for (const c of npcs) {
    if (npcs.length < maxEnemies) out.push({ type: "addFighter", id: c.id, by: 1, cost: 3, text: { pl: `Dodaj kolejnego: ${nm(c)} (kopia)`, en: `Add another ${nm(c)} (copy)` } });
    if (npcs.length > 1 || groups.length || chList(input).some(workable)) out.push({ type: "removeFighter", id: c.id, by: -1, cost: 3, text: { pl: `Usuń: ${nm(c)}`, en: `Remove ${nm(c)}` } });
    for (const attr of Object.keys(ATTR_EN)) for (const by of [-1, 1]) {
      const v = c.attrs?.[attr] ?? 0;
      if (v + by < 1 || v + by > 12) continue;
      out.push({ type: "attr", id: c.id, attr, by, cost: 1,
        text: { pl: `${by > 0 ? "Podnieś" : "Obniż"} ${ATTR_PL[attr]} u: ${nm(c)} o 1 (${v} -> ${v + by})`, en: `${by > 0 ? "Raise" : "Lower"} ${nm(c)}'s ${ATTR_EN[attr]} by 1 (${v} -> ${v + by})` } });
    }
    for (const by of [-1, 1]) {
      const a = c.armor ?? 0;
      if (a + by < 0 || a + by > 6) continue;
      out.push({ type: "armor", id: c.id, by, cost: 1, text: { pl: `${by > 0 ? "Dodaj" : "Zabierz"} 1 punkt Pancerza u: ${nm(c)} (${a} -> ${a + by})`, en: `${by > 0 ? "Add" : "Remove"} 1 Armor on ${nm(c)} (${a} -> ${a + by})` } });
    }
    for (const by of [-3, -2, 2, 3]) {
      if ((c.health.max ?? c.health.value) + by < 2) continue;
      out.push({ type: "health", id: c.id, by, cost: 0.8, text: { pl: `${by > 0 ? "Dodaj" : "Odejmij"} ${Math.abs(by)} Zdrowia u: ${nm(c)}`, en: `${by > 0 ? "Add" : "Remove"} ${Math.abs(by)} Health ${by > 0 ? "to" : "from"} ${nm(c)}` } });
    }
    for (const p of c.powers ?? []) {
      const i = LEVELS.indexOf(p.level ?? "basic");
      for (const by of [-1, 1]) {
        const j = i + by;
        if (j < 0 || j >= LEVELS.length) continue;
        out.push({ type: "power", id: c.id, power: p.name, by, cost: 1.5,
          text: { pl: `${by > 0 ? "Podnieś" : "Obniż"} moc ${p.name} u: ${nm(c)} (${LEVELS[i]} -> ${LEVELS[j]})`, en: `${by > 0 ? "Raise" : "Lower"} ${nm(c)}'s ${p.name} (${LEVELS[i]} -> ${LEVELS[j]})` } });
      }
    }
  }
  const chs = chList(input);
  chs.forEach((ch, i) => {
    if (!workable(ch) || ch.done || ch.failed) return;
    if (ch.solved || (Number.isFinite(ch.cr) && ch.cr <= 0)) return;      // already overcome in Foundry: the fight starts it done (combat.mjs prepChallenge), so no edit of it changes the result
    const key = chKey(ch, i), tag = chName(input, ch), sd = chSide(ch), copy = /\+\d*$/.test(key);
    if (copy) return;                      // copies made by an earlier "add challenge" step are not edited again
    if (ch.timeLimit) for (const by of [-5, -4, -3, -2, -1, 1, 2, 3, 4]) {
      if (ch.timeLimit + by < 1) continue;
      out.push({ type: "timeLimit", challenge: key, by, cost: 0.8, text: { pl: `${by > 0 ? "Wydłuż" : "Skróć"} limit czasu wyzwania${tag}${sd.pl} o ${Math.abs(by)} (${ch.timeLimit} -> ${ch.timeLimit + by} rund)`, en: `${by > 0 ? "Lengthen" : "Shorten"} the time limit of the challenge${tag}${sd.en} by ${Math.abs(by)} (${ch.timeLimit} -> ${ch.timeLimit + by} rounds)` } });
    }
    for (const by of [-6, -4, -3, -2, -1, 1, 2, 3, 4, 6, 8]) {
      const cr = ch.maxCr ?? ch.cr;
      if (cr + by < 1) continue;
      out.push({ type: "cr", challenge: key, by, cost: 0.8, text: { pl: `${by > 0 ? "Podnieś" : "Obniż"} Poziom Trudności wyzwania${tag}${sd.pl} o ${Math.abs(by)} (CR ${cr} -> ${cr + by})`, en: `${by > 0 ? "Raise" : "Lower"} the challenge rating${tag}${sd.en} by ${Math.abs(by)} (CR ${cr} -> ${cr + by})` } });
    }
    if (chs.filter(workable).length < maxChallenges) out.push({ type: "addChallenge", challenge: key, by: 1, cost: 3, text: { pl: `Dodaj kolejne wyzwanie: kopia${tag}`, en: `Add another challenge: a copy of${tag || " it"}` } });
    const others = chs.some((x, j) => j !== i && workable(x) && x.side !== "enemy" && x.required !== false), foes = input.combatants.some((c) => c.side === "enemy" && c.kind !== "challenge" && !c.dead && !c.flags?.ko && !c.flags?.fled);
    if (others || foes) out.push({ type: "removeChallenge", challenge: key, by: -1, cost: 3, text: { pl: `Usuń wyzwanie${tag}`, en: `Remove the challenge${tag}` } });
  });
  return out;
}

function applyEdits(input, edits) {
  const inp = clone(input);
  for (const e of edits) applyEdit(inp, e);
  return inp;
}

/* ---- merging and wording of cumulative edits: several steps on the same knob become ONE edit with the summed change */
const keyOf = (e) => `${e.type}:${e.id ?? ""}:${e.attr ?? e.power ?? ""}:${e.challenge ?? ""}`;
const UNIT = { minions: 0.4, addFighter: 3, removeFighter: 3, attr: 1, armor: 1, health: 0.4, power: 1.5, timeLimit: 0.5, cr: 0.5, addChallenge: 3, removeChallenge: 3 };
export function mergeEdits(list) {
  const m = new Map();
  for (const e of list) { const k = keyOf(e); const o = m.get(k); if (o) o.by += e.by; else m.set(k, { type: e.type, id: e.id, attr: e.attr, power: e.power, challenge: e.challenge, by: e.by }); }
  return [...m.values()].filter((e) => e.by !== 0);
}
const costOf = (edits) => edits.reduce((s, e) => s + (UNIT[e.type] ?? 1) * Math.abs(e.by), 0);
export function describe(orig, e) {
  const c = e.id ? orig.combatants.find((x) => x.id === e.id) : null;
  const nm = c ? (c.name ?? c.id) : "";
  const up = e.by > 0, n = Math.abs(e.by);
  switch (e.type) {
    case "minions": return up ? { pl: `Dodaj ${n} ${plN(n, "pachołka", "pachołki", "pachołków")} do grupy ${nm}`, en: `Add ${n} minion${n === 1 ? "" : "s"} to ${nm}` } : { pl: `Usuń ${n} ${plN(n, "pachołka", "pachołki", "pachołków")} z grupy ${nm}`, en: `Remove ${n} minion${n === 1 ? "" : "s"} from ${nm}` };
    case "addFighter": return n === 1 ? { pl: `Dodaj kolejnego: ${nm} (kopia)`, en: `Add another ${nm} (copy)` } : { pl: `Dodaj ${n} ${plN(n, "kopię", "kopie", "kopii")}: ${nm}`, en: `Add ${n} more copies of ${nm}` };
    case "removeFighter": return { pl: `Usuń: ${nm}`, en: `Remove ${nm}` };
    case "attr": { const v = c.attrs[e.attr]; return { pl: `${up ? "Podnieś" : "Obniż"} ${ATTR_PL[e.attr]} u: ${nm} o ${n} (${v} -> ${v + e.by})`, en: `${up ? "Raise" : "Lower"} ${nm}'s ${ATTR_EN[e.attr]} by ${n} (${v} -> ${v + e.by})` }; }
    case "armor": { const a = c.armor ?? 0; return { pl: `${up ? "Dodaj" : "Zabierz"} ${n} Pancerza u: ${nm} (${a} -> ${a + e.by})`, en: `${up ? "Add" : "Remove"} ${n} Armor ${up ? "to" : "from"} ${nm} (${a} -> ${a + e.by})` }; }
    case "health": return { pl: `${up ? "Dodaj" : "Odejmij"} ${n} Zdrowia u: ${nm}`, en: `${up ? "Add" : "Remove"} ${n} Health ${up ? "to" : "from"} ${nm}` };
    case "power": { const p = c.powers.find((q) => q.name === e.power); const i = LEVELS.indexOf(p.level ?? "basic"); const j = Math.max(0, Math.min(LEVELS.length - 1, i + e.by)); return { pl: `${up ? "Podnieś" : "Obniż"} moc ${e.power} u: ${nm} (${LEVELS[i]} -> ${LEVELS[j]})`, en: `${up ? "Raise" : "Lower"} ${nm}'s ${e.power} (${LEVELS[i]} -> ${LEVELS[j]})` }; }
    case "timeLimit": { const ch = chOf(orig, e.challenge), tag = chName(orig, ch), sd = chSide(ch); return { pl: `${up ? "Wydłuż" : "Skróć"} limit czasu wyzwania${tag}${sd.pl} o ${n} (${ch.timeLimit} -> ${ch.timeLimit + e.by} rund)`, en: `${up ? "Lengthen" : "Shorten"} the time limit of the challenge${tag}${sd.en} by ${n} (${ch.timeLimit} -> ${ch.timeLimit + e.by} rounds)` }; }
    case "cr": { const ch = chOf(orig, e.challenge), tag = chName(orig, ch), sd = chSide(ch), cr = ch.maxCr ?? ch.cr; return { pl: `${up ? "Podnieś" : "Obniż"} Poziom Trudności wyzwania${tag}${sd.pl} o ${n} (CR ${cr} -> ${cr + e.by})`, en: `${up ? "Raise" : "Lower"} the challenge rating${tag}${sd.en} by ${n} (CR ${cr} -> ${cr + e.by})` }; }
    case "addChallenge": { const ch = chOf(orig, e.challenge), tag = chName(orig, ch); return n === 1 ? { pl: `Dodaj kolejne wyzwanie: kopia${tag}`, en: `Add another challenge: a copy of${tag || " it"}` } : { pl: `Dodaj ${n} ${plN(n, "kopię", "kopie", "kopii")} wyzwania${tag}`, en: `Add ${n} more copies of the challenge${tag}` }; }
    case "removeChallenge": { const ch = chOf(orig, e.challenge), tag = chName(orig, ch); return { pl: `Usuń wyzwanie${tag}`, en: `Remove the challenge${tag}` }; }
    default: return { pl: e.type, en: e.type };
  }
}

/* ------------------------------------------------------------------ sequential simulation ------------------------------------------------------------------ */

/* A resumable win-rate estimate: runs are added in batches (seed per batch), so a run can stop early and be topped up later with the same numbers. */
const BATCH = 50;
/* ms per simulated fight, measured on the fly (conservative: the slower of the last batch and a running blend); reset by every advise(). Lets sample() size a batch to the time left. */
const RATE = { per: 0, real: false };      // real: per comes from a measured batch (false while it is only the probe's estimate)
const MIN_BATCH = 8;
/* effect-model errors seen by every simulation of the advise() in progress: { errors: Map key -> runs, errorRuns, runs } */
const SINK = { on: false, errors: new Map(), errorRuns: 0, runs: 0 };
export class Acc {
  constructor(input, seed) { this.input = input; this.seed = seed; this.n = 0; this.wins = 0; this.draws = 0; this.rsum = 0; this.b = 0; }
  run(n) {
    const t = performance.now();
    const r = simulate({ build: () => clone(this.input), runs: n, seed: (this.seed + Math.imul(this.b++, 0x9E3779B1)) >>> 0 });
    this.wins += Math.round(r.winRate.friendly * n); this.draws += Math.round(r.winRate.draw * n); this.rsum += r.rounds.mean * n; this.n += n;
    if (SINK.on) { SINK.runs += n; SINK.errorRuns += r.errorRuns ?? 0; for (const [k, v] of Object.entries(r.errors ?? {})) SINK.errors.set(k, (SINK.errors.get(k) ?? 0) + v); }
    const dt = (performance.now() - t) / n; RATE.per = RATE.real ? Math.max(dt, RATE.per * 0.6 + dt * 0.4) : dt; RATE.real = true;
    return this;
  }
  get win() { return this.n ? this.wins / this.n : 0; }
  get draw() { return this.n ? this.draws / this.n : 0; }
  /* the band measure: a draw counts as half a hero win, like the window's headline (win stays friendly wins only: after.sim / baseline.sim) */
  get score() { return this.n ? (this.wins + this.draws / 2) / this.n : 0; }
  get rounds() { return this.n ? this.rsum / this.n : 0; }
  get ci() { const p = (this.wins + 1) / (this.n + 2); return 1.96 * Math.sqrt(p * (1 - p) / (this.n + 2)); }
  se() { const p = (this.wins + 1) / (this.n + 2); return Math.sqrt(p * (1 - p) / (this.n + 2)); }
}

/* "in" = the whole confidence interval lies inside the band, "out" = it lies clearly (margin) outside, null = undecided */
function verdict(acc, [lo, hi], z, margin) {
  const p = acc.score, q = (acc.wins + acc.draws / 2 + 1) / (acc.n + 2), d = z * Math.sqrt(q * (1 - q) / (acc.n + 2));
  if (p - d >= lo && p + d <= hi) return "in";
  if (p + d < lo - margin || p - d > hi + margin) return "out";
  return null;
}

/* sample until decided (or maxRuns / the deadline); minRuns first. -> verdict | null */
function sample(acc, band, { minRuns = 2 * BATCH, maxRuns = 300, z = 2.2, margin = 0.02, deadline = Infinity, stopWhenDecided = true } = {}) {
  let v = null;
  while (acc.n < maxRuns) {
    let n = Math.min(BATCH, maxRuns - acc.n);
    if (!RATE.per) n = 1;                            // the rate is unknown: ONE fight calibrates it before any batch is sized (a 50-a-side fight can take seconds)
    if (deadline < Infinity) {                       // strict: a batch is shrunk to what fits before the deadline, and never started when it cannot finish
      const left = deadline - performance.now(), per = RATE.per * 1.25;
      if (per > 0) { const fit = Math.floor(left / per); if (fit < n) { if (fit < (acc.n === 0 ? 1 : MIN_BATCH)) return { verdict: v, cut: true }; n = fit; } }
      else if (left <= 0) return { verdict: v, cut: true };
    }
    acc.run(n);
    if (stopWhenDecided && acc.n >= minRuns && (v = verdict(acc, band, z, margin))) return { verdict: v, cut: false };
  }
  return { verdict: stopWhenDecided ? verdict(acc, band, z, margin) : null, cut: false };
}

export function simWin(input, runs, seed) {
  const r = simulate({ build: () => clone(input), runs, seed });
  return { win: r.winRate.friendly, ci: r.winCI95, draw: r.winRate.draw, rounds: r.rounds.mean };
}
/* the same estimate the advisor reports for `runs` runs (batch seeds), for reproducing a suggestion's number: simWinBatched(applied, after.runs, seed + 1) */
export function simWinBatched(input, runs, seed) {
  const a = new Acc(input, seed); while (a.n < runs) a.run(Math.min(BATCH, runs - a.n));
  return { win: a.win, ci: a.ci, draw: a.draw, rounds: a.rounds };
}

const distToBand = (p, [lo, hi]) => (p < lo ? lo - p : p > hi ? p - hi : 0);

function reasonOf(base, after, edits, band, mode, model0, model1) {
  const b = pct(base.win), a = pct(after.win), [lo, hi] = band.map(pct);
  const dir = after.win < base.win ? "down" : "up";
  const inBand = after.win >= band[0] && after.win <= band[1];
  const pl = `Hero win ${b}% -> ${a}% (cel ${lo}-${hi}%)`.replace("Hero win", "Zwycięstwo bohaterów");
  const ruleOf = (side) => side;
  const en = `Hero win ${b}% -> ${a}% (target ${lo}-${hi}%)`;
  const why = { pl: "", en: "" };
  const e0 = edits[0];
  const worse = base.win > band[1];
  if (worse) { why.pl = "Starcie jest zbyt łatwe dla bohaterów, więc wzmacniamy stronę przeciwnika. "; why.en = "The fight is too easy for the heroes, so the opposition is strengthened. "; }
  else if (base.win < band[0]) { why.pl = "Starcie jest zbyt trudne dla bohaterów, więc osłabiamy stronę przeciwnika. "; why.en = "The fight is too hard for the heroes, so the opposition is weakened. "; }
  else { why.pl = "Starcie mieści się w paśmie; to zmiana w stronę wybranego poziomu trudności. "; why.en = "The fight is already inside the band; this nudges it toward the chosen difficulty. "; }
  const rd = Math.round((after.rounds - base.rounds) * 10) / 10 || 0;   // no "-0.0"
  const tail = { pl: ` Przewidywana długość walki: ${dc(after.rounds)} rundy (${rd >= 0 ? "+" : ""}${dc(rd)}).`, en: ` Expected length: ${after.rounds.toFixed(1)} rounds (${rd >= 0 ? "+" : ""}${rd.toFixed(1)}).` };
  void dir; void e0; void ruleOf; void model0; void model1; void inBand;
  return { pl: `${pl}. ${why.pl}${tail.pl}`, en: `${en}. ${why.en}${tail.en}` };
}

/* ------------------------------------------------------------------ the search ------------------------------------------------------------------ */

/* opts: { input, band | mode ("balanced"|"hard"|"easy"), options (live state: startMidRound ...), budgetMs (6000), onProgress(info), editSide, simRuns (full confirmation runs, 300),
   baselineRuns (max, 500), seed, maxSuggestions, maxConfirm (per step, 6), maxSteps (4), maxEnemies, alwaysSuggest, keepInput }
   -> { baseline, band, mode, suggestions[], partial, elapsedMs, stats, warnings[], errors{}, reason? }
   Budget (strict, the call returns within about budgetMs + 250 ms): a large encounter is first probed with a ONE-round fight to price a full fight; if a full fight cannot fit the budget the
   baseline is the fast model's estimate (baseline.source "model", runs 0, partial, reason.code "too-large-for-budget"), otherwise at least one full fight is simulated before anything is sized.
   Knobs are sanitised (warnings[]): budgetMs NaN -> 6000, <= 0 -> 1; baselineRuns / simRuns / maxSuggestions ... NaN -> default, < 1 -> 1 (0 for the counts); band: percent -> fraction, inverted -> swapped,
   NaN / out of range -> Error. No hero who can act -> no suggestions and reason.code "no-heroes". `warnings` also carries the input sanitiser's notes; `errors` the effect-model hooks that threw
   during the simulations ({ "talent:X.prepare: msg": runs }): the numbers are then computed without that effect. */
const knob = (opts, key, dflt, { min = 1, int = true } = {}, warnings) => {
  const v = opts[key];
  if (v === undefined || v === null) return dflt;
  let n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (Number.isNaN(n)) { warnings.push(`${key} ${JSON.stringify(v)} is not a number: using ${dflt}`); return dflt; }
  if (int && Number.isFinite(n)) n = Math.floor(n);
  if (n < min) { warnings.push(`${key} ${n} is below ${min}: using ${min}`); return min; }
  return n;
};
const heroCanAct = (c) => c.side === "friendly" && c.kind !== "challenge" && !c.dead && !c.broken && !c.flags?.ko && !c.flags?.fled && (c.health?.value ?? 1) > 0;
const bodiesOf = (inp) => inp.combatants.filter((c) => c.kind !== "challenge" && !c.dead && !c.flags?.ko && !c.flags?.fled).length;
const probeFight = (inp, seed) => { const t = performance.now(); simulate({ build: () => clone(inp), runs: 1, seed, options: { maxRounds: 1 } }); return performance.now() - t; };

export function advise(opts) {
  registerAll();
  const t0 = performance.now();
  const warnings = [];
  if (!opts || typeof opts !== "object") throw new Error("advise: pass { input, ... }");
  const budgetMs = knob(opts, "budgetMs", 6000, { min: 1, int: false }, warnings), hard = t0 + budgetMs, deadline = hard - Math.min(0.2 * budgetMs, 800);   // `deadline` ends the search; the rest up to `hard` (the budget, strict) tops up the shown numbers
  RATE.per = 0; RATE.real = false;
  SINK.on = true; SINK.errors = new Map(); SINK.errorRuns = 0; SINK.runs = 0;
  const input = prepare(opts.input, opts.options);
  warnings.push(...input.warnings);
  let mode = opts.mode ?? "balanced";
  if (!BANDS[mode]) { if (opts.mode !== undefined && !opts.band) warnings.push(`mode ${JSON.stringify(opts.mode)} is unknown: using balanced`); mode = "balanced"; }
  const nb = normalizeBand(opts.band, BANDS[mode]); warnings.push(...nb.warnings);
  const band = nb.band;
  const center = (band[0] + band[1]) / 2;
  const simRuns = knob(opts, "simRuns", 300, {}, warnings), seed = knob(opts, "seed", 11, { min: -Infinity }, warnings), baselineRuns = knob(opts, "baselineRuns", 500, {}, warnings);
  const maxConfirm = knob(opts, "maxConfirm", 6, { min: 0 }, warnings), maxOut = knob(opts, "maxSuggestions", 5, { min: 0 }, warnings), maxSteps = knob(opts.maxSteps !== undefined ? opts : { maxSteps: opts.depth }, "maxSteps", 4, { min: 0 }, warnings);
  const elapsed = () => Math.round(performance.now() - t0);
  const rank = (a, b) => (Number(b.inBand) - Number(a.inBand)) || ((distToBand(a.win, band) + 0.15 * Math.abs(a.win - center) + 0.01 * a.cost) - (distToBand(b.win, band) + 0.15 * Math.abs(b.win - center) + 0.01 * b.cost));
  const all = [];                 // every confirmed candidate (edits are cumulative from the original input)
  let stepConf = [], shapeOf = null;              // the candidates confirmed in the step in progress
  let partial = false, nCand = 0, nSim = 0, nRuns = 0, nCached = 0, steps = 0, found = 0;
  /* streaming: search / refine events carry the CURRENT ranking in `suggestions` (best first, at most maxSuggestions, the shape of a result suggestion plus rank and provisional) */
  const report = (phase, extra = {}) => { try { opts.onProgress?.({ phase, step: steps, steps: maxSteps, elapsedMs: elapsed(), budgetMs, simulated: nSim, found, ...(phase === "search" || phase === "refine" ? { suggestions: liveList() } : {}), ...extra }); } catch { /* a failing callback never stops the search */ } };
  const liveList = () => (shapeOf ? [...all, ...stepConf].sort(rank).slice(0, maxOut).map((c, i) => ({ ...shapeOf(c), rank: i + 1, provisional: true })) : []);

  report("baseline");
  // ---- calibration: how long does ONE fight take? A large encounter is priced with a one-round probe (a fight of 50 a side takes seconds), a small one by its first fight.
  let modelOnly = false;
  const bodies = bodiesOf(input);
  if (bodies >= 24 && Number.isFinite(hard)) {
    const gate = 109 * (bodies / 40) ** 2.2;                                   // rough one-round cost (ms) of that many fighters on the reference PC; only used to skip a probe that would itself eat the budget
    if (gate > 0.5 * budgetMs) modelOnly = true;
    else {
      const probe = probeFight(input, seed);
      const est = probe * 4;                                                    // a whole fight costs about 3-4 probes (later rounds are cheaper: fighters fall)
      if (est * 1.25 + probe * 0.6 > hard - performance.now()) modelOnly = true;   // a full fight (plus the model rating) cannot finish inside the budget
      else { RATE.per = est; RATE.real = false; }
    }
  }
  const baseAcc = new Acc(input, seed);
  if (!modelOnly) {
    if (sample(baseAcc, band, { minRuns: 120, maxRuns: Math.max(baselineRuns, 120), z: 2.5, margin: 0.03, deadline: t0 + 0.4 * budgetMs, stopWhenDecided: !opts.alwaysSuggest }).cut) partial = true;   // the baseline may use 40% of the budget (at least 120 runs)
    if (baseAcc.n === 0) { baseAcc.run(1); partial = true; }                     // a baseline always rests on at least one fight
  } else partial = true;
  nRuns += baseAcc.n;
  const m0 = rateEncounter(input);
  const base = modelOnly ? { win: m0.pWin, score: m0.pWin, ci: 1, draw: 0, rounds: m0.rounds } : { win: baseAcc.win, score: baseAcc.score, ci: baseAcc.ci, draw: baseAcc.draw, rounds: baseAcc.rounds };
  const res = { baseline: { sim: round3(base.win), ci: round3(base.ci), draw: round3(base.draw), model: m0.pWin, rounds: round2(base.rounds), runs: baseAcc.n, inBand: base.score >= band[0] && base.score <= band[1], ...(modelOnly ? { source: "model" } : {}) }, band, mode, suggestions: [], partial: false, elapsedMs: 0, stats: {}, warnings, errors: {} };
  shapeOf = (c) => ({
    key: c.key,
    edits: c.edits.map(({ type, id, attr, power, challenge, by }) => ({ type, id, attr, power, ...(challenge != null ? { challenge } : {}), by })),
    text: (() => { const t = c.edits.map((e) => describe(input, e)); return { pl: t.map((x) => x.pl).join(" oraz "), en: t.map((x) => x.en).join(" and ") }; })(),
    cost: round2(c.cost),
    before: { sim: round3(base.win), model: m0.pWin },
    after: { sim: round3(c.acc.win), ci: round3(c.acc.ci), model: c.model, draw: round3(c.acc.draw), rounds: round2(c.acc.rounds), runs: c.acc.n },
    inBand: c.inBand,
    reason: reasonOf({ ...base, win: base.score }, { win: c.win, rounds: c.acc.rounds }, c.edits, band, mode),
  });
  const finish = () => {
    res.partial = partial; res.elapsedMs = elapsed();
    SINK.on = false; res.errors = Object.fromEntries(SINK.errors);
    if (SINK.errors.size) warnings.push(`effect models failed in ${SINK.errorRuns} of ${SINK.runs} simulated fights (${[...SINK.errors.keys()].slice(0, 3).join("; ")}): the numbers are computed without those effects`);
    res.stats = { ms: res.elapsedMs, candidates: nCand, simulated: nSim, runs: nRuns, cached: nCached, steps, bias: round3(base.win - m0.pWin), budgetMs, errorRuns: SINK.errorRuns }; report("done", { partial, final: true, suggestions: res.suggestions.map((x, i) => ({ ...x, rank: i + 1, provisional: false })) }); return res; };
  if (modelOnly) { res.reason = { code: "too-large-for-budget", pl: `Starcie jest zbyt duże na budżet ${Math.round(budgetMs)} ms: pokazano tylko szybką ocenę modelu, bez symulacji i bez sugestii.`, en: `The encounter is too large for a ${Math.round(budgetMs)} ms budget: only the fast model's estimate is shown, no simulation and no suggestions.` }; return finish(); }
  if (!input.combatants.some(heroCanAct)) { res.reason = { code: "no-heroes", pl: "Brak bohatera zdolnego do walki: edycje po stronie przeciwnika niczego nie zmienią.", en: "No hero is able to act: edits on the enemy side cannot change the outcome." }; return finish(); }
  if (res.baseline.inBand && !opts.alwaysSuggest) return finish();

  const cache = new Map();        // edit-set key -> entry: the same combination is never simulated twice
  let cur = { input, edits: [], sim: base, model: m0.pWin, ease: (m0.margin ?? 0) - (m0.pressure ?? 0), cost: 0 };
  search: for (let step = 1; step <= maxSteps; step++) {
    steps = step;
    if (performance.now() > deadline && all.length) { partial = true; break; }
    const bias = cur.sim.score - cur.model;                           // local model bias at this point, assumed to carry over to a small edit
    const adj = (p) => Math.max(0, Math.min(1, p + bias * 0.85));
    // a saturated win rate (about 0% / 100%) hides the direction: the model's continuous "ease" (Health margin minus challenge pressure) breaks the tie
    const sat = cur.sim.score > 0.97 || cur.sim.score < 0.03, dir = cur.sim.score > band[1] ? 1 : cur.sim.score < band[0] ? -1 : 0;
    const tie = (x) => (sat ? 0.08 * dir * x.ease : 0);
    const score = (c) => distToBand(adj(c.pm), band) + 0.15 * Math.abs(adj(c.pm) - center) + 0.004 * c.cost + tie(c);
    const cands = [];
    for (const e of enumerateEdits(cur.input, opts)) {
      if (cands.length && performance.now() > (all.length ? deadline : t0 + 0.55 * budgetMs)) { partial = true; break; }                // rating the candidates is part of the budget too
      if (cur.edits.some((x) => x.type === e.type && x.id === e.id && x.attr === e.attr && x.power === e.power && x.challenge === e.challenge && x.by * e.by < 0)) continue;   // never undo a previous step
      try { const inp = applyEdits(cur.input, [e]); const m = rateEncounter(inp); cands.push({ edit: e, input: inp, pm: m.pWin, ease: (m.margin ?? 0) - (m.pressure ?? 0), cost: e.cost }); } catch { /* an edit that breaks the setup is skipped */ }
    }
    nCand += cands.length;
    cands.sort((a, b) => score(a) - score(b));
    // prune: at most 2 candidates of the same (type, target); nothing the model finds clearly worse than the best (the model is rough, so a generous margin)
    const best0 = cands.length ? score(cands[0]) : 0;
    const chosen = [];
    for (const cap of [1, 2]) {                                      // first one candidate per knob (type + target), then a second one per knob: the model is rough, so variety beats depth
      const seen = new Map();
      for (const c of cands) {
        if (chosen.length >= maxConfirm) break;
        if (chosen.includes(c) || (chosen.length >= 3 && score(c) > best0 + 0.2)) continue;
        const k1 = c.edit.type + ":" + (c.edit.id ?? "") + ":" + (c.edit.challenge ?? "");
        const have = chosen.filter((x) => x.edit.type + ":" + (x.edit.id ?? "") + ":" + (x.edit.challenge ?? "") === k1).length;
        if (have >= cap) continue;
        chosen.push(c);
      }
    }
    const confirmed = stepConf = [];
    const confirmOne = (c) => {                                      // simulate one candidate (cached) -> its entry, or null
      const edits = mergeEdits([...cur.edits, c.edit]);
      const key = edits.map((e) => `${keyOf(e)}:${e.by}`).sort().join("+");
      if (cache.has(key)) { nCached++; return null; }
      const have = all.length + confirmed.length;
      if (have && RATE.per && deadline - performance.now() < RATE.per * 1.25 * BATCH) { partial = true; return null; }   // a confirmation that cannot finish is never started
      const acc = new Acc(c.input, seed + 1);
      const { verdict: v, cut } = sample(acc, band, { maxRuns: simRuns, deadline: have ? deadline : hard });   // with nothing found yet the confirmation may use the rest of the budget (rating stops at 55% for that)
      nSim++; nRuns += acc.n;
      if (cut) partial = true;
      if (acc.n < (have ? 30 : MIN_BATCH)) return null;   // nothing found yet: even a rough number beats an empty answer
      const ent = { key, edit: c.edit, edits, input: c.input, acc, win: acc.score, model: c.pm, ease: c.ease, cost: costOf(edits), inBand: acc.score >= band[0] && acc.score <= band[1], verdict: v };   // win: the band measure (draw = half a win)
      cache.set(key, ent); confirmed.push(ent);
      found = all.filter((x) => x.inBand).length + confirmed.filter((x) => x.inBand).length;
      report("search", { win: acc.score, inBand: ent.inBand });
      return ent;
    };
    for (const c of chosen) {
      if (performance.now() > deadline && all.length + confirmed.length) { partial = true; break; }     // at least one candidate is always confirmed
      confirmOne(c);
      const nIn = confirmed.filter((x) => x.inBand).length;
      if (nIn >= 3 || (nIn >= 1 && confirmed.length >= 4)) break;      // enough clear in-band answers: the rest of the list would only repeat them
    }
    // bisect a numeric knob (minions, Health, time limit, CR) whose confirmed values straddle the band: the model is rough, the interpolated step between them usually lands inside
    for (let round = 0; round < 2 && !partial && !confirmed.some((x) => x.inBand); round++) {
      const knobs = new Map();
      for (const x of confirmed) { const k = keyOf(x.edit); (knobs.get(k) ?? knobs.set(k, []).get(k)).push(x); }
      let made = false;
      for (const list of knobs.values()) {
        if (performance.now() > deadline) { partial = true; break; }
        // the point we start this step from (by = 0 on this knob) is an anchor on its own side of the band: a knob that only overshoots can still be bisected against it
        const tpl = list[0].edit, here = { edit: { ...tpl, by: 0 }, win: cur.sim.score };
        const up = list.filter((x) => x.win > band[1]).sort((x, y) => x.win - y.win)[0] ?? (cur.sim.score > band[1] ? here : null), dn = list.filter((x) => x.win < band[0]).sort((x, y) => y.win - x.win)[0] ?? (cur.sim.score < band[0] ? here : null);
        if (!up || !dn) continue;
        const by = Math.round(up.edit.by + ((center - up.win) / (dn.win - up.win)) * (dn.edit.by - up.edit.by));
        if (!by || by === up.edit.by || by === dn.edit.by || (cur.edits.length === 0 && false)) continue;
        try {
          const e = { ...tpl, by, cost: Math.abs(by) * (UNIT[tpl.type] ?? 1) };
          const inp = applyEdits(cur.input, [e]), m = rateEncounter(inp);
          made = !!confirmOne({ edit: e, input: inp, pm: m.pWin, ease: (m.margin ?? 0) - (m.pressure ?? 0), cost: e.cost }) || made;
        } catch { /* an edit that breaks the setup is skipped */ }
        if (confirmed.some((x) => x.inBand)) break;
      }
      if (!made) break;
    }
    all.push(...confirmed); stepConf = [];
    if (confirmed.some((c) => c.inBand) || partial) break search;
    // nothing reached the band: continue from the confirmed candidate closest to it (if it moved toward the band)
    // (a win rate saturated at ~0% / 100% shows no movement in the simulator, so the model's predicted distance counts too)
    const md = (c) => distToBand(adj(c.model), band);
    confirmed.sort((a, b) => (distToBand(a.win, band) + 0.5 * md(a) + tie(a)) - (distToBand(b.win, band) + 0.5 * md(b) + tie(b)));
    const nxt = confirmed[0];
    if (!nxt || (distToBand(nxt.win, band) >= distToBand(cur.sim.score, band) - 0.01 && md(nxt) >= md({ model: cur.model }) - 0.003 && !(sat && dir * (nxt.ease - cur.ease) < -0.01))) break;
    cur = { input: nxt.input, edits: nxt.edits, sim: nxt.acc, model: nxt.model, ease: nxt.ease, cost: nxt.cost };
  }

  // refine: the suggestions that will be shown are topped up to the full confirmation size (early stops carry rough numbers); a refined one may drop out of the band
  report("refine");
  all.sort(rank);
  for (const c of all.slice(0, maxOut)) {
    const edge = Math.min(c.win - band[0], band[1] - c.win) < 0.05;                 // a number near the edge of the band needs twice the runs to be trusted
    const target = edge ? 2 * simRuns : simRuns;
    if (!c.inBand || c.acc.n >= target) continue;
    const r0 = c.acc.n;
    const { cut } = sample(c.acc, band, { maxRuns: target, deadline: hard, stopWhenDecided: false });   // the rest of the budget (never beyond it) makes the numbers honest
    nRuns += c.acc.n - r0;
    if (cut) partial = true;
    c.win = c.acc.score; c.inBand = c.win >= band[0] && c.win <= band[1];
    report("refine");
  }
  all.sort(rank);
  res.suggestions = all.slice(0, maxOut).map((c) => ({ ...shapeOf(c), ...(opts.keepInput ? { input: c.input } : {}) }));
  return finish();
}

const round2 = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000;

/* suggestion.edits is the contract for an UI "apply" button (plain descriptors) */
export { applyEdits, enumerateEdits };
/* apply the edit descriptors of a suggestion (from `suggestion.edits`) to a COPY of an input (pass the same `options` as to advise() to keep the live state) */
export const applyDescriptors = (input, descs, options = null) => applyEdits(prepare(input, options), descs);
