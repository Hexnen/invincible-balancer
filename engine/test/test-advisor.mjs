// run: node engine/test/test-advisor.mjs   (advisor lands in the band when confirmed by an independent simulation; report object is plain JSON)
import { ok, eq, near, done } from "./testkit.mjs";
import { advise, describe, BANDS, applyDescriptors, applyEdit, enumerateEdits, simWin, simWinBatched, prepare, Acc } from "../advisor.mjs";
import { buildReport, makeReport } from "../report.mjs";
import { rateEncounter } from "../model.mjs";
import { simulate } from "../sim.mjs";
import { makeMap } from "../zones.mjs";
import { registerAll } from "../effects/index.mjs";
import { createState } from "../combat.mjs";
import { ensureAdapterModel, ADAPTER_GEAR } from "../adapter.mjs";
registerAll();
const same = (a, b, m) => ok(a === b, m);

const line = () => makeMap(["z0", "z1", "z2"].map((id) => ({ id, terrain: "street" })), [{ a: "z0", b: "z1" }, { a: "z1", b: "z2" }]);
const mk = (id, side, zone, a, hp, res, extra = {}) => ({ id, name: id, side, kind: extra.kind ?? "hero", attrs: { fighting: 4, agility: 4, strength: 4, reason: 3, intuition: 3, presence: 3, ...a }, health: { value: hp, max: hp }, resolve: { value: res, max: res }, zone, armor: extra.armor ?? 0, ...extra });
const mins = (id, n, zone) => ({ ...mk(id, "enemy", zone, { fighting: 3, agility: 2, strength: 3, reason: 2, intuition: 2, presence: 2 }, n, 2, { kind: "minions" }), minions: { count: n } });
// heroes clearly stronger than the opposition
const easy = () => ({ map: line(), combatants: [
  mk("Bulletproof", "friendly", "z1", { fighting: 6, agility: 4, strength: 7, presence: 5 }, 9, 6, { armor: 2 }),
  mk("Atom Eve", "friendly", "z1", { fighting: 3, agility: 5, strength: 4, reason: 5 }, 8, 7, { gear: [{ name: "Bolt", kind: "weapon", damage: 3, range: [0, 3] }] }),
  mk("Brute", "enemy", "z2", { fighting: 5, strength: 5 }, 8, 6, { armor: 1 }),
  mins("Goon", 4, "z2"),
] });
// heroes clearly weaker
const hard = () => ({ map: line(), combatants: [
  mk("Hero A", "friendly", "z1", { fighting: 4, strength: 3 }, 7, 6),
  mk("Hero B", "friendly", "z1", { agility: 5 }, 7, 6),
  mk("Villain", "enemy", "z2", { fighting: 7, strength: 7, agility: 5 }, 16, 7, { armor: 2 }),
  mk("Lieutenant", "enemy", "z2", { fighting: 5, strength: 5 }, 10, 6, { armor: 1 }),
  mins("Thugs", 8, "z2"),
] });
const TAG = { name: "Hero Tag", level: "basic", boosts: [], limits: [] };
const challengeEnc = () => ({ map: line(), combatants: [
  // the objective needs a marker power only the heroes have (the simulator offers objectives to every combatant, see dev/integration-bugs.md)
  mk("Hero A", "friendly", "z1", { reason: 6, strength: 5 }, 9, 6, { powers: [TAG] }), mk("Hero B", "friendly", "z1", { reason: 5, agility: 5 }, 9, 6, { powers: [TAG] }), mk("Hero C", "friendly", "z1", { reason: 4 }, 9, 6, { powers: [TAG] }),
  mk("Guard", "enemy", "z1", { fighting: 3, strength: 3 }, 6, 4, { kind: "npc" }),
], challenge: { name: "Defuse", cr: 3, timeLimit: 6, objectives: [{ name: "Work", options: [{ attr: "reason", power: "Hero Tag" }] }] } });

const snap = (x) => JSON.stringify(x, (k, v) => (v instanceof Map ? [...v] : v));

// ---- an easy encounter is made balanced
{
  const inp = easy(), before = snap(inp);
  const t0 = performance.now();
  const r = advise({ input: inp, budgetMs: 30000, mode: "balanced" });
  const ms = performance.now() - t0;
  same(snap(inp), before, "advise does not modify the input");
  ok(r.baseline.sim > BANDS.balanced[1], `baseline is too easy: hero win ${(r.baseline.sim * 100).toFixed(0)}%`);
  ok(r.suggestions.length >= 1, `suggestions returned (${r.suggestions.length}) in ${ms.toFixed(0)} ms, ${r.stats.candidates} candidates, ${r.stats.simulated} simulated`);
  const top = r.suggestions[0];
  ok(top.inBand, `top suggestion confirmed in band by the advisor's simulation: ${(top.after.sim * 100).toFixed(0)}% (${top.text.en})`);
  // independent confirmation: other seed, more runs, applied through the public descriptors
  const applied = applyDescriptors(inp, top.edits);
  const chk = simWin(applied, 1500, 4242);
  ok(chk.win >= BANDS.balanced[0] - 0.05 && chk.win <= BANDS.balanced[1] + 0.05, `independent 1500-run check: ${(chk.win * 100).toFixed(1)}% lands in 40-60% (+-5pp)`);
  // same descriptors + same seed + the same number of runs reproduce the advisor's number exactly
  same(Math.round(simWinBatched(applied, top.after.runs, 12).win * 1000) / 1000, top.after.sim, "applyDescriptors reproduces the confirmed win rate");
  ok(top.before.sim === r.baseline.sim && typeof top.before.model === "number" && typeof top.after.model === "number", "before/after carry sim and model numbers");
  ok(r.suggestions.every((s) => s.text.pl && s.text.en && s.reason.pl && s.reason.en), "every suggestion has Polish and English text and reason");
  ok(/Zwycięstwo|zwycięstwo|bohater/i.test(top.reason.pl) && /Hero win/.test(top.reason.en), "reason strings are in the right language");
  let seenOut = false, order = true;
  for (const s of r.suggestions) { if (!s.inBand) seenOut = true; else if (seenOut) order = false; }
  ok(order, "confirmed-in-band suggestions come first");
  ok(r.suggestions.every((s, i) => i === 0 || s.cost >= 0), "costs are non-negative");
  ok(new Set(r.suggestions.map((s) => JSON.stringify(s.edits.map((e) => e).sort((a, b) => (a.type + a.id).localeCompare(b.type + b.id))))).size === r.suggestions.length, "no duplicate suggestions");
  ok(ms < 9000 && r.elapsedMs === r.stats.ms && r.partial === false, `advisor runtime ${ms.toFixed(0)} ms within a generous budget, not partial (elapsedMs ${r.elapsedMs})`);
  ok(r.stats.runs < 4000, `adaptive run counts: ${r.stats.runs} simulated fights in ${r.stats.simulated} confirmations`);
  const j = JSON.stringify(r);
  same(JSON.stringify(JSON.parse(j)), j, "advice is plain JSON");
  // determinism
  same(JSON.stringify(advise({ input: easy(), budgetMs: 30000, mode: "balanced" }).suggestions), JSON.stringify(r.suggestions), "same input and seed -> same advice");
  // already in band -> nothing to do
  const again = advise({ input: applied, mode: "balanced", band: [top.after.sim - 0.12, top.after.sim + 0.12] });
  ok(again.baseline.inBand && again.suggestions.length === 0, "an encounter already inside the band gets no suggestions");
}

// ---- a hard encounter is made easier, the 'hard' / 'easy' modes move the right way
{
  const inp = hard();
  const r = advise({ input: inp, budgetMs: 30000, mode: "balanced" });
  ok(r.baseline.sim < BANDS.balanced[0], `baseline is too hard: ${(r.baseline.sim * 100).toFixed(0)}%`);
  const top = r.suggestions[0];
  ok(top && top.after.sim > r.baseline.sim + 0.1, `top suggestion raises the hero win rate: ${(r.baseline.sim * 100).toFixed(0)}% -> ${(top.after.sim * 100).toFixed(0)}% (${top.text.en})`);
  ok(top.inBand, "and lands in the band");
  const chk = simWin(applyDescriptors(inp, top.edits), 1500, 99);
  ok(chk.win >= 0.35 && chk.win <= 0.65, `independent check ${(chk.win * 100).toFixed(1)}%`);
}
{
  const r = advise({ input: easy(), budgetMs: 30000, mode: "hard" });
  ok(r.suggestions[0] && r.suggestions[0].after.sim < r.baseline.sim - 0.3, `'hard' mode pushes the easy encounter down: ${(r.baseline.sim * 100).toFixed(0)}% -> ${(r.suggestions[0].after.sim * 100).toFixed(0)}%`);
  ok(r.suggestions[0].inBand && r.band[0] === 0.25 && r.band[1] === 0.40, "hard band 25-40%");
  const e = advise({ input: hard(), budgetMs: 30000, mode: "easy" });
  ok(e.suggestions[0] && e.suggestions[0].after.sim > e.baseline.sim + 0.3, `'easy' mode lifts the hard encounter: ${(e.baseline.sim * 100).toFixed(0)}% -> ${(e.suggestions[0].after.sim * 100).toFixed(0)}%`);
  ok(e.suggestions[0].inBand && e.band[0] === 0.70 && e.band[1] === 0.85, "easy band 70-85%");
  const custom = advise({ input: easy(), budgetMs: 30000, band: [0.2, 0.3] });
  ok(custom.band[0] === 0.2 && custom.suggestions[0].after.sim < 0.45, "custom band is honoured");
}

// ---- candidate edits cover the requested kinds
{
  const kinds = new Set(enumerateEdits(prepare(easy())).map((e) => e.type));
  for (const k of ["minions", "addFighter", "removeFighter", "attr", "power", "armor", "health"]) if (k !== "power") ok(kinds.has(k), `edit kind: ${k}`);
  const withPower = easy(); withPower.combatants[2].powers = [{ name: "Strike", level: "basic", boosts: [], limits: [] }];
  ok(enumerateEdits(prepare(withPower)).some((e) => e.type === "power" && e.by === 1), "edit kind: power level step");
  const ck = new Set(enumerateEdits(prepare(challengeEnc())).map((e) => e.type));
  ok(ck.has("timeLimit") && ck.has("cr"), "edit kinds for a challenge: time limit and CR");
  // a challenge already solved in Foundry (CR 0, solved; makeChallenge leaves done false) starts done in every fight: no edits are offered on it
  const solved = challengeEnc(); Object.assign(solved.challenge, { cr: 0, maxCr: 0, solved: true, done: false });
  ok(!enumerateEdits(prepare(solved)).some((e) => ["cr", "timeLimit", "addChallenge", "removeChallenge"].includes(e.type)), "no CR / time-limit / copy edits on a challenge already solved in Foundry");
}

// ---- challenge advice
{
  const inp = challengeEnc();
  const r = advise({ input: inp, budgetMs: 30000, mode: "hard", alwaysSuggest: true });
  ok(r.suggestions.length > 0, "challenge encounter yields suggestions");
  const tops = r.suggestions[0];
  ok(tops.after.sim < r.baseline.sim - 0.2, `harder mode lowers the hero win rate on a challenge encounter: ${(r.baseline.sim * 100).toFixed(0)}% -> ${(tops.after.sim * 100).toFixed(0)}%`);
}

// ---- time budget, anytime behaviour, progress
{
  const calls = [];
  const t0 = performance.now();
  const r = advise({ input: hard(), mode: "balanced", budgetMs: 350, onProgress: (p) => calls.push(p) });
  const ms = performance.now() - t0;
  ok(r.partial === true && ms < 1800, `tiny budget (350 ms): partial result after ${ms.toFixed(0)} ms`);
  ok(r.suggestions.length >= 1 && r.suggestions.every((s) => s.text.en && typeof s.inBand === "boolean" && typeof s.after.sim === "number"), "a partial result still carries best-so-far suggestions");
  ok(calls.length >= 3 && calls[0].phase === "baseline" && calls.at(-1).phase === "done" && calls.at(-1).partial === true, `progress callback: ${calls.map((c) => c.phase).filter((x, i, a) => a.indexOf(x) === i).join(" > ")}`);
  ok(calls.every((c, i) => i === 0 || c.elapsedMs >= calls[i - 1].elapsedMs) && calls.every((c) => c.budgetMs === 350), "progress reports a monotonic elapsedMs and the budget");
  const thrower = advise({ input: easy(), mode: "balanced", budgetMs: 2000, onProgress: () => { throw new Error("boom"); } });
  ok(thrower.suggestions.length > 0, "a throwing progress callback does not stop the advisor");
  // a longer budget is not partial and not worse
  const full = advise({ input: hard(), mode: "balanced", budgetMs: 20000 });
  ok(full.partial === false && full.suggestions[0].inBand, "a generous budget finishes (not partial) with an in-band answer");
}

// ---- a fight in progress: options (startMidRound, startTurn, live Health / conditions) reach every simulation and the model
{
  const hurt = () => {
    const e = easy();
    e.combatants[0].health.value = 3;                          // Bulletproof is hurt
    e.combatants[1].health.value = 2;                          // Atom Eve too
    e.combatants[2].startTurn = { full: 0, quick: 0 };         // Brute already used its whole turn
    e.combatants[2].statuses = [{ id: "stunned", data: {} }];  // and is stunned
    e.options = undefined; delete e.options;
    return e;
  };
  const mid = { startMidRound: { order: [
    { id: "Brute", card: 12, status: "current" }, { id: "Goon", card: 11, status: "acted" }, { id: "Bulletproof", card: 7, status: "pending" }, { id: "Atom Eve", card: 4, status: "pending" } ] } };
  const inp = hurt(), before = snap(inp), optBefore = snap(mid);
  const rMid = advise({ input: inp, options: mid, mode: "balanced", alwaysSuggest: true, budgetMs: 15000 });
  same(snap(inp), before, "mid-round: advise does not modify the input");
  same(snap(mid), optBefore, "mid-round: advise does not modify the options");
  const rFresh = advise({ input: inp, mode: "balanced", alwaysSuggest: true, budgetMs: 15000 });
  ok(rMid.baseline.sim !== rFresh.baseline.sim || rMid.baseline.model !== rFresh.baseline.model, `options change the baseline (mid-round ${(rMid.baseline.sim * 100).toFixed(1)}% vs fresh round ${(rFresh.baseline.sim * 100).toFixed(1)}%)`);
  // the baseline of the advisor equals a direct simulation of the same live encounter with the same options
  const direct = simulate({ build: () => ({ ...structuredClone(prepare(inp, mid)) }), runs: rMid.baseline.runs, seed: 11 });
  ok(Math.abs(direct.winRate.friendly - rMid.baseline.sim) < 0.12, `baseline matches a direct mid-round simulation (${(direct.winRate.friendly * 100).toFixed(1)}% vs ${(rMid.baseline.sim * 100).toFixed(1)}%)`);
  ok(prepare(inp, mid).options.startMidRound.order.length === 4 && rateEncounter(prepare(inp, mid)).pWin !== undefined, "prepare keeps options on the input (read by the model)");
  // edits keep the live state of the existing combatants; a copy is fresh
  const top = rMid.suggestions[0];
  ok(top, "mid-round suggestions returned: " + top?.text.en);
  const addAll = applyDescriptors(inp, [{ type: "addFighter", id: "Brute", by: 1 }], mid);
  const brute = addAll.combatants.find((c) => c.id === "Brute"), copy = addAll.combatants.find((c) => c.id === "Brute+");
  ok(brute.startTurn && brute.statuses.length === 1 && addAll.options.startMidRound.order.length === 4, "the original keeps its spent actions, conditions and the round order");
  ok(copy && !copy.startTurn && copy.statuses.length === 0 && copy.health.value === copy.health.max, "an added copy starts fresh (no spent actions, no conditions, full Health)");
  const chk = simWin(applyDescriptors(inp, top.edits, mid), 1500, 777);
  const lo = BANDS.balanced[0] - 0.05, hi = BANDS.balanced[1] + 0.05;
  ok(top.inBand ? chk.win >= lo && chk.win <= hi : true, `independent 1500-run check of the mid-round advice (live state kept): ${(chk.win * 100).toFixed(1)}% vs advisor ${(top.after.sim * 100).toFixed(1)}%`);
  // a dead enemy is not edited
  const dead = hurt(); dead.combatants[2].dead = true;
  ok(!enumerateEdits(prepare(dead)).some((e) => e.id === "Brute"), "a dead combatant is not edited");
}

// ---- the web worker wrapper (scripts/advisor-worker.mjs) with a shim for self: progress messages, then the result
{
  const msgs = [];
  globalThis.self = { postMessage: (m) => msgs.push(m) };
  await import("../../scripts/advisor-worker.mjs");
  const e = easy();
  await globalThis.self.onmessage({ data: { id: 7, args: { zones: ["z0", "z1", "z2"].map((id) => ({ id })), borders: [{ a: "z0", b: "z1" }, { a: "z1", b: "z2" }], combatants: e.combatants, challenge: null, options: null, band: [0.4, 0.6], simRuns: 200, baselineRuns: 300, budgetMs: 4000 } } });
  const last = msgs.at(-1);
  ok(msgs.some((m) => m.progress) && msgs.filter((m) => m.progress).every((m) => m.id === 7), `worker forwards progress (${msgs.filter((m) => m.progress).length} messages)`);
  ok(last.ok && last.id === 7 && Array.isArray(last.result.suggestions) && last.result.suggestions.length > 0 && typeof last.result.partial === "boolean" && last.result.elapsedMs > 0, "worker result carries suggestions, partial, elapsedMs");
  delete globalThis.self;
}

// ---- report
{
  const rep = buildReport({ input: easy(), runs: 600, seed: 5, withAdvice: true });
  const j = JSON.stringify(rep);
  same(JSON.stringify(JSON.parse(j)), j, "report is plain JSON (no Maps, no functions)");
  ok(rep.win.friendly >= 0 && rep.win.friendly <= 1 && rep.win.ci95 > 0 && rep.win.runs === 600, `win ${(rep.win.friendly * 100).toFixed(1)}% +- ${(rep.win.ci95 * 100).toFixed(1)} over ${rep.win.runs} runs`);
  ok(Math.abs(rep.win.friendly + rep.win.enemy + rep.win.draw - 1) < 0.01, "win + loss + draw = 1");
  ok(rep.advantage.score > 0 && rep.advantage.label.favors === "friendly" && rep.advantage.text.pl && rep.advantage.text.en, "advantage score, label and texts");
  ok(rep.rounds.mean > 0 && rep.rounds.sd >= 0 && rep.rounds.model > 0, "rounds");
  ok(rep.heroes.length === 2 && rep.enemies.length === 2, "heroes and enemies listed");
  ok(rep.heroes.every((h) => h.expHealthLost >= 0 && h.pOut >= 0 && h.pOut <= 1 && h.pBroken <= 1 && h.pDead <= 1 && h.source === "sim"), "per-hero expected Health lost, broken / dying / dead risk");
  ok(rep.risk.anyHeroOut >= Math.max(...rep.heroes.map((h) => h.pOut)) - 0.001 && rep.risk.allHeroesOut <= rep.risk.anyHeroOut, "risk that a hero is out is consistent with the per-hero numbers");
  ok(rep.mvp.friendly && rep.mvp.enemy && rep.weakest.friendly && rep.weakest.enemy, "MVP and weakest link on both sides");
  ok(rep.advice.length > 0 && rep.advice[0].text.pl && rep.band[0] === 0.4, "advice list in the report");
  ok(rep.factors.length === 4 && rep.sides.friendly.roundsToKill > 0, "factor breakdown and rounds-to-kill estimates");
  same(JSON.stringify(buildReport({ input: easy(), runs: 600, seed: 5, withAdvice: true })), j, "report is deterministic");
  const modelOnly = buildReport({ input: easy(), withSim: false, withAdvice: false });
  ok(modelOnly.source === "model" && modelOnly.win.runs === 0 && modelOnly.heroes.every((h) => h.source === "model"), "model-only report");
  near(modelOnly.win.friendly, rateEncounter(easy()).pWin, 0.002, "model-only win equals the fast model");
  const ch = buildReport({ input: challengeEnc(), runs: 400, seed: 3, withAdvice: false });
  ok(ch.challenges.length === 1 && ch.challenges[0].pDone >= 0 && ch.challenges[0].pDone <= 1 && ch.challenges[0].source === "sim" && ch.challenges[0].cr === 3, `per-challenge odds: ${(ch.challenges[0].pDone * 100).toFixed(0)}% done (model ${(ch.challenges[0].modelPDone * 100).toFixed(0)}%)`);
  const m = makeReport({ model: rateEncounter(prepare(easy())), sim: null, advice: null });
  ok(m.advice.length === 0 && m.band === null, "makeReport without sim / advice");
}

// ---- several challenges: edits for any challenge, add / remove a challenge, per-challenge odds in the report
const FTAG = { name: "Foe Tag", level: "basic", boosts: [], limits: [] };
const multiEnc = () => ({ map: line(), combatants: [
  mk("Hero A", "friendly", "z1", { reason: 6, strength: 5 }, 9, 6, { powers: [TAG] }), mk("Hero B", "friendly", "z1", { reason: 5, agility: 5 }, 9, 6, { powers: [TAG] }), mk("Hero C", "friendly", "z1", { reason: 4 }, 9, 6, { powers: [TAG] }),
  mk("Guard", "enemy", "z1", { fighting: 3, strength: 3, reason: 4 }, 6, 4, { kind: "npc", powers: [FTAG] }),
], challenge: null, challenges: [
  { id: "bomb", name: "Defuse", cr: 3, timeLimit: 5, objectives: [{ name: "Work", options: [{ attr: "reason", power: "Hero Tag" }] }] },
  { id: "doors", name: "Open doors", cr: 4, timeLimit: 4, objectives: [{ name: "Work", options: [{ attr: "strength", power: "Hero Tag" }, { attr: "agility", power: "Hero Tag" }] }] },
  { id: "ritual", name: "Ritual", side: "enemy", cr: 5, timeLimit: 6, objectives: [{ name: "Work", options: [{ attr: "reason", power: "Foe Tag" }] }] },
  { id: "fire", name: "Fire", hazardOnly: true, side: null, cr: 3, timeLimit: 3, objectives: [] },
] });
{
  const inp = multiEnc(), before = snap(inp);
  const ed = enumerateEdits(prepare(inp));
  for (const id of ["bomb", "doors", "ritual"]) for (const t of ["timeLimit", "cr", "addChallenge", "removeChallenge"]) ok(ed.some((e) => e.type === t && e.challenge === id), `edit ${t} for challenge ${id}`);
  ok(!ed.some((e) => e.challenge === "fire"), "a hazard-only challenge is not edited");
  ok(ed.filter((e) => e.type === "cr").every((e) => /«/.test(e.text.en) && /«/.test(e.text.pl)), "with several challenges the text names the challenge");
  // descriptors reach the right challenge; the single `challenge` field follows the first workable one
  const a1 = applyDescriptors(inp, [{ type: "cr", challenge: "doors", by: 2 }, { type: "timeLimit", challenge: "ritual", by: -2 }]);
  ok(a1.challenges.find((c) => c.id === "doors").cr === 6 && a1.challenges.find((c) => c.id === "ritual").timeLimit === 4 && a1.challenges.find((c) => c.id === "bomb").cr === 3, "cr / timeLimit descriptors change only the named challenge");
  ok(a1.challenge === a1.challenges[0], "input.challenge stays the first workable challenge");
  const a2 = applyDescriptors(inp, [{ type: "addChallenge", challenge: "bomb", by: 2 }]);
  ok(a2.challenges.length === 6 && a2.challenges.filter((c) => /^bomb[+]/.test(c.id)).length === 2 && new Set(a2.challenges.map((c) => c.id)).size === 6, "addChallenge adds fresh copies with their own ids");
  const a3 = applyDescriptors(inp, [{ type: "removeChallenge", challenge: "ritual", by: -1 }]);
  ok(a3.challenges.length === 3 && !a3.challenges.some((c) => c.id === "ritual"), "removeChallenge removes it");
  same(snap(inp), before, "editing does not modify the input");
  // a descriptor without `challenge` still means the first workable one (older callers)
  const old = { map: line(), combatants: challengeEnc().combatants, challenge: challengeEnc().challenge };
  ok(applyDescriptors(old, [{ type: "cr", by: 1 }]).challenge.cr === 4, "an old cr descriptor (no challenge field) edits input.challenge");
  // advice: a hard mode on a multi-challenge fight, confirmed by an independent run
  const t0 = performance.now();
  const r = advise({ input: inp, budgetMs: 30000, mode: "hard", alwaysSuggest: true });
  const ms = performance.now() - t0;
  ok(r.suggestions.length > 0 && r.suggestions.every((x) => x.edits.every((e) => !["timeLimit", "cr", "addChallenge", "removeChallenge"].includes(e.type) || typeof e.challenge === "string")), `multi-challenge advice (${r.suggestions.length} suggestions in ${ms.toFixed(0)} ms): ${r.suggestions[0]?.text.en}`);
  ok(ms < 9000, "multi-challenge advice finishes in reasonable time");
  const top = r.suggestions[0];
  ok(top.inBand && top.after.sim < r.baseline.sim - 0.2, `'hard' lowers the hero win rate: ${(r.baseline.sim * 100).toFixed(0)}% -> ${(top.after.sim * 100).toFixed(0)}%`);
  const chk = simWin(applyDescriptors(inp, top.edits), 1500, 4243);
  ok(chk.win >= BANDS.hard[0] - 0.05 && chk.win <= BANDS.hard[1] + 0.05, `independent 1500-run check ${(chk.win * 100).toFixed(1)}% inside the hard band (+-5pp)`);
  same(JSON.stringify(advise({ input: multiEnc(), budgetMs: 30000, mode: "hard", alwaysSuggest: true }).suggestions), JSON.stringify(r.suggestions), "multi-challenge advice is deterministic");
  // easy mode on a fight whose challenges are too hard
  const tight = multiEnc(); tight.challenges[0].cr = 9; tight.challenges[0].timeLimit = 3;
  const e = advise({ input: tight, budgetMs: 30000, mode: "easy" });
  ok(e.suggestions[0] && e.suggestions[0].after.sim > e.baseline.sim + 0.2, `easy mode lifts a fight with an impossible challenge: ${(e.baseline.sim * 100).toFixed(0)}% -> ${(e.suggestions[0]?.after.sim * 100).toFixed(0)}% (${e.suggestions[0]?.text.en})`);
  const chk2 = simWin(applyDescriptors(tight, e.suggestions[0].edits), 1500, 99);
  ok(chk2.win >= BANDS.easy[0] - 0.05 && chk2.win <= BANDS.easy[1] + 0.05, `independent check of the easy advice ${(chk2.win * 100).toFixed(1)}%`);
  // the report lists every challenge with its own odds
  const rep = buildReport({ input: inp, runs: 400, seed: 3, withAdvice: false });
  ok(rep.challenges.length === 4 && rep.challenges.map((c) => c.role).join() === "goal,goal,threat,hazard", "report: one entry per challenge with its role");
  ok(rep.challenges.slice(0, 3).every((c) => c.pDone >= 0 && c.pDone <= 1 && c.source === "sim" && c.modelPDone >= 0) && rep.challenges[3].pDone === null, "report: per-challenge odds from the simulation (hazard: none)");
  ok(rep.challenges[2].pDone < 0.5 && rep.challenges[0].pDone > 0.8, `report: goals likely solved (${rep.challenges[0].pDone}, ${rep.challenges[1].pDone}), the enemy ritual rarely (${rep.challenges[2].pDone})`);
  const mo = buildReport({ input: inp, withSim: false, withAdvice: false });
  ok(mo.challenges.length === 4 && mo.challenges.every((c) => c.source === "model"), "model-only report lists the challenges too");
}

// ---- the budget is strict (heavy fixture: ~10 ms per simulated fight) and suggestions stream through onProgress
{
  const heavy = () => ({ map: line(), combatants: [
    ...[1, 2, 3, 4, 5].map((i) => mk("Hero" + i, "friendly", "z1", { fighting: 4 + (i % 3), strength: 4 }, 10, 6, { armor: 1 })),
    mk("Villain", "enemy", "z2", { fighting: 7, strength: 7, agility: 5 }, 20, 7, { armor: 2 }),
    mk("Lt1", "enemy", "z2", { fighting: 5, strength: 5 }, 12, 6, { armor: 1 }), mk("Lt2", "enemy", "z2", { fighting: 5, strength: 5 }, 12, 6, { armor: 1 }),
    mins("Thugs", 10, "z2"), mins("Goons", 8, "z2"),
  ] });
  for (const b of [1000, 2000, 6000]) {
    const t0 = performance.now();
    const r = advise({ input: heavy(), mode: "balanced", budgetMs: b });
    const ms = performance.now() - t0;
    ok(ms < b + 250, `budget ${b} ms on a heavy fixture: finished after ${ms.toFixed(0)} ms (overshoot ${(ms - b).toFixed(0)} ms, limit 250), ${r.suggestions.length} suggestion(s), partial ${r.partial}`);
    ok(r.suggestions.length >= 1 && r.elapsedMs <= b + 250, "a strict budget still returns a best-so-far suggestion");
  }
  // streaming
  const ev = [];
  const r = advise({ input: hard(), mode: "balanced", budgetMs: 20000, onProgress: (p) => ev.push(p) });
  const withS = ev.filter((p) => Array.isArray(p.suggestions));
  ok(withS.length >= 2 && withS.every((p) => ["search", "refine", "done"].includes(p.phase)), `streaming: ${withS.length} progress events carry suggestions`);
  ok(withS.every((p) => p.suggestions.every((x, i) => x.rank === i + 1 && x.key && x.text.pl && x.text.en && x.reason.pl && x.reason.en && typeof x.inBand === "boolean" && typeof x.after.sim === "number" && Array.isArray(x.edits))), "streamed suggestions carry rank, key, text pl/en, reason pl/en, after, inBand, edits");
  const firstIn = withS.find((p) => p.suggestions.some((x) => x.inBand));
  ok(!!firstIn && firstIn.phase !== "done", "an in-band suggestion is streamed before the search is over");
  const last = ev.at(-1);
  ok(last.phase === "done" && last.final === true && JSON.stringify(last.suggestions.map((x) => x.key)) === JSON.stringify(r.suggestions.map((x) => x.key)) && last.suggestions.every((x) => x.provisional === false), "the done event carries the final ranking");
  ok(r.suggestions.every((x) => typeof x.key === "string"), "result suggestions carry a stable key too (only added)");
}

// ---- Polish plural forms in the advice text
{
  const inp = hard();
  const pl = (by) => describe(inp, { type: "minions", id: "Thugs", by }).pl;
  ok(/1 pachołka /.test(pl(1)) && /3 pachołki /.test(pl(3)) && /5 pachołków /.test(pl(5)) && /12 pachołków /.test(pl(12)) && /22 pachołki /.test(pl(22)), "Polish plurals of minions: 1 pachołka, 3 pachołki, 5 / 12 pachołków, 22 pachołki");
  ok(/2 kopie:/.test(describe(inp, { type: "addFighter", id: "Villain", by: 2 }).pl) && /5 kopii:/.test(describe(inp, { type: "addFighter", id: "Villain", by: 5 }).pl), "Polish plurals of copies");
}



// ============ bughunt fixes: strict budget on large encounters, sanitised knobs, no heroes, surfaced errors, honest risk numbers ============
const bigEnc = (n) => { const c = []; for (let i = 0; i < n; i++) c.push(mk("H" + i, "friendly", "z1", { fighting: 5 }, 9, 6)); for (let i = 0; i < n; i++) c.push(mk("E" + i, "enemy", "z2", { fighting: 4 }, 9, 5, { kind: "npc" })); return { map: line(), combatants: c }; };
{
  for (const [n, b] of [[20, 1000], [30, 2000], [50, 3000]]) {
    const t0 = performance.now();
    const r = advise({ input: bigEnc(n), budgetMs: b, alwaysSuggest: true });
    const ms = performance.now() - t0;
    ok(ms <= b + 250, `${n} v ${n} with budget ${b} ms returned after ${ms.toFixed(0)} ms (limit budget + 250), partial ${r.partial}, baseline runs ${r.baseline.runs}${r.baseline.source ? ` (${r.baseline.source})` : ""}`);
    ok(r.partial === true || r.baseline.runs >= 1, "a large encounter on a short budget is marked partial or rests on at least one fight");
    ok(Number.isFinite(r.baseline.sim) && r.baseline.sim >= 0 && r.baseline.sim <= 1, "the baseline is a finite probability");
    if (r.baseline.runs === 0) ok(r.baseline.source === "model" && r.reason?.code === "too-large-for-budget" && r.suggestions.length === 0 && r.reason.en && r.reason.pl, "no fight fits the budget: model baseline, labelled, with a reason in both languages");
  }
  // a generous budget on the same size still simulates
  const r = advise({ input: bigEnc(20), budgetMs: 8000, alwaysSuggest: true, baselineRuns: 120, simRuns: 60 });
  ok(r.baseline.runs >= 5 && !r.baseline.source, `20 v 20 with 8 s: a simulated baseline of ${r.baseline.runs} runs`);
}
{ // tiny budgets: still a baseline from at least one fight, no NaN, partial
  for (const b of [0, -5, 1]) {
    const r = advise({ input: easy(), budgetMs: b });
    ok(r.baseline.runs >= 1 && Number.isFinite(r.baseline.sim) && r.partial === true, `budgetMs ${b}: baseline from ${r.baseline.runs} run(s), partial`);
    ok(b > 0 || r.warnings.some((w) => /budgetMs/.test(w)), `budgetMs ${b}: ${b > 0 ? "no warning needed" : "a warning says it was raised to 1"}`);
  }
  const r = advise({ input: easy(), budgetMs: NaN, maxSteps: 0 });
  ok(r.warnings.some((w) => /budgetMs/.test(w)) && r.elapsedMs < 7000, "budgetMs NaN -> default 6000 with a warning");
}
{ // knobs
  const nan = advise({ input: hard(), budgetMs: 4000, baselineRuns: NaN, simRuns: NaN, maxSuggestions: NaN, maxConfirm: NaN, seed: NaN });
  ok(nan.baseline.runs >= 120 && nan.warnings.length >= 4 && Number.isFinite(nan.baseline.sim), `NaN knobs fall back to defaults with warnings (${nan.warnings.length}), baseline ${nan.baseline.runs} runs`);
  const pct = advise({ input: easy(), band: [40, 60], budgetMs: 3000, baselineRuns: 120 });
  eq(pct.band.join(), "0.4,0.6", "percent band normalised");
  ok(pct.warnings.some((w) => /percent/.test(w)), "percent band: a warning");
  const inv = advise({ input: easy(), band: [0.6, 0.4], budgetMs: 3000, baselineRuns: 120 });
  eq(inv.band.join(), "0.4,0.6", "inverted band swapped");
  for (const bad of [[NaN, NaN], [undefined, undefined], "x", [0.1], [-1, 0.5], [0.2, 2000]]) {
    let m = ""; try { advise({ input: easy(), band: bad, budgetMs: 1000 }); } catch (e) { m = e.message; }
    ok(/band must/.test(m), `band ${JSON.stringify(bad)} -> a clear error`);
  }
  const mode = advise({ input: easy(), mode: "bogus", budgetMs: 2000, baselineRuns: 120 });
  ok(mode.mode === "balanced" && mode.warnings.some((w) => /mode/.test(w)), "unknown mode -> balanced with a warning");
}
{ // no hero can act
  const noHeroes = easy(); noHeroes.combatants = noHeroes.combatants.filter((c) => c.side !== "friendly");
  const a = advise({ input: noHeroes, alwaysSuggest: true, budgetMs: 3000 });
  ok(a.suggestions.length === 0 && a.reason?.code === "no-heroes" && a.reason.en && a.reason.pl, "no heroes -> no suggestions and a reason");
  const broken = easy(); for (const c of broken.combatants) if (c.side === "friendly") { c.broken = true; }
  const b = advise({ input: broken, alwaysSuggest: true, budgetMs: 3000 });
  ok(b.suggestions.length === 0 && b.reason?.code === "no-heroes", "every hero broken -> no suggestions and a reason");
  const r = buildReport({ input: noHeroes, runs: 40, withAdvice: true, advisorOptions: { budgetMs: 2000 } });
  ok(r.notes.some((n) => /Brak bohatera/.test(n.pl)) && r.adviceReason?.code === "no-heroes", "the report says why there is no advice");
}
{ // dirty inputs reach the advisor: controlled, finite, warned
  const dirty = easy();
  dirty.combatants[0].health = { value: NaN, max: 9 }; dirty.combatants[2].speed = 1e6; dirty.combatants[2].attrs.fighting = Infinity; dirty.combatants.push(null); dirty.combatants.push({ ...dirty.combatants[3], id: "Brute" });
  const r = advise({ input: dirty, budgetMs: 4000, baselineRuns: 120, simRuns: 60 });
  const bad = []; const w = (x, p) => { if (typeof x === "number" && !Number.isFinite(x)) bad.push(p); else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) w(v, `${p}.${k}`); }; w(r, "");
  ok(bad.length === 0, `advise on dirty input: no NaN anywhere (${bad.join(",")})`);
  ok(r.warnings.length >= 4 && r.warnings.some((x) => /speed/.test(x)) && r.warnings.some((x) => /duplicate combatant id "Brute"/.test(x)), `advise on dirty input: ${r.warnings.length} warnings name the fields`);
  const ids = prepare(dirty).combatants.map((c) => c.id);
  ok(new Set(ids).size === ids.length, "ids are unique after prepare()");
  let m = ""; try { const z = easy(); z.combatants[2].zone = "nowhere"; advise({ input: z, budgetMs: 1000 }); } catch (e) { m = e.message; }
  ok(/unknown zone "nowhere"/.test(m), `unknown zone -> clear error (${m})`);
  const frozen = (o) => { Object.freeze(o); for (const v of Object.values(o)) if (v && typeof v === "object" && !Object.isFrozen(v)) frozen(v); return o; };
  ok(advise({ input: frozen(easy()), budgetMs: 2000, baselineRuns: 120 }).baseline.runs >= 1, "a deeply frozen input is accepted");
}
{ // errors of the effect models are surfaced through advise and the report
  const { reg } = await import("../effects/registry.mjs");
  reg.registerTalent("__Boom2", { prepare() { throw new Error("boom in prepare"); } });
  const e = easy(); e.combatants[0].talents = ["__Boom2"];
  const r = advise({ input: e, budgetMs: 3000, baselineRuns: 120, simRuns: 60 });
  ok(Object.keys(r.errors).some((k) => /__Boom2\.prepare: boom in prepare/.test(k)), `advise reports the failing hook: ${Object.keys(r.errors)[0]}`);
  ok(r.warnings.some((x) => /effect models failed/.test(x)) && r.stats.errorRuns > 0, "and a warning says the numbers are computed without it");
  const rep = buildReport({ input: e, runs: 60, seed: 1, withAdvice: false });
  ok(Object.keys(rep.errors).length >= 1 && rep.notes.some((n) => /boom in prepare/.test(n.en)) && rep.notes.some((n) => /boom in prepare/.test(n.pl)), "the report lists the failure in both languages");
  const clean = advise({ input: easy(), budgetMs: 2000, baselineRuns: 120 });
  ok(Object.keys(clean.errors).length === 0 && !clean.warnings.some((x) => /effect models failed/.test(x)), "a clean advise has no errors");
}
{ // report risk numbers: exact joint numbers from the simulator even without keepResults, labelled approximate only when nothing joint is known
  const inp = hard();
  const model = rateEncounter(prepare(inp));
  const withRes = simulate({ build: () => structuredClone(prepare(inp)), runs: 300, seed: 9, keepResults: true });
  const without = { ...withRes, results: undefined };
  const exact = makeReport({ model, sim: withRes }).risk, viaJoint = makeReport({ model, sim: without }).risk;
  ok(exact.anyHeroOut === viaJoint.anyHeroOut && exact.allHeroesOut === viaJoint.allHeroesOut && exact.expHeroesOut === viaJoint.expHeroesOut && exact.anyHeroDying === viaJoint.anyHeroDying && !viaJoint.approximate, `risk without keepResults equals the exact joint numbers (all out ${viaJoint.allHeroesOut}, any ${viaJoint.anyHeroOut})`);
  const approx = makeReport({ model, sim: { ...without, joint: null } });
  ok(approx.risk.approximate === true && approx.notes.some((n) => /przybliż/.test(n.pl)) && approx.risk.anyHeroDying <= 1, "no joint data: flagged approximate, anyHeroDying is a probability (<= 1)");
  const noSim = makeReport({ model });
  ok(noSim.risk.approximate === true && noSim.risk.anyHeroDying >= 0 && noSim.risk.anyHeroDying <= 1, "model-only report: risk flagged approximate");
}
{ // the Tactics preset reaches the advisor's simulations: input.policy (a plain preset, as the advisor worker passes it) survives prepare / edits and plays like simulate({ policy })
  const AGG = { focusFire: 1.0, threatWeight: 0.3, saveQuickWeight: 0.2, quickOpportunity: 0.2, minPushP: 0.1, pushForStunts: true };
  const inp = prepare({ ...hard(), policy: AGG });
  ok(inp.policy && inp.policy.focusFire === 1.0, "prepare keeps input.policy");
  const acc = new Acc(inp, 21).run(200);
  const ref = simulate({ build: () => structuredClone(prepare(hard())), runs: 200, seed: 21, policy: AGG });
  ok(Math.abs(acc.win - ref.winRate.friendly) < 1e-9 && Math.abs(acc.draw - ref.winRate.draw) < 1e-9, `advisor sims play the input's tactics preset (${acc.win} vs ${ref.winRate.friendly})`);
  const edited = applyDescriptors({ ...hard(), policy: AGG }, []);
  ok(edited.policy && edited.policy.focusFire === 1.0, "edited what-if inputs keep the tactics preset");
}
{ // the band is judged on win + draw/2 (the window's headline measure); after.sim / baseline.sim stay friendly wins only
  const acc = new Acc(prepare(easy()), 1); acc.n = 100; acc.wins = 80; acc.draws = 20;
  near(acc.win, 0.8, 1e-9, "Acc.win counts friendly wins only");
  near(acc.score, 0.9, 1e-9, "Acc.score counts a draw as half a win");
  const r = advise({ input: easy(), band: [0.02, 0.98], budgetMs: 3000, seed: 5 });
  const s = r.baseline.sim + r.baseline.draw / 2;
  ok(r.baseline.inBand === (s >= r.band[0] && s <= r.band[1]), `baseline.inBand follows win + draw/2 (${s.toFixed(3)})`);
}
{ // BH9B: fighters from the scene scan carry their current Health in stats.adapterTarget (applied by the adapter's prepare): the health edit and a fresh copy must reach it
  ensureAdapterModel();
  const hurt = () => ({ ...mk("e", "enemy", "z0", {}, 9, 6, { kind: "npc" }), gear: [{ name: ADAPTER_GEAR, kind: "tool" }], stats: { adapterTarget: { health: 2, resolve: 1 } } });
  const run = (edit) => { const i = prepare({ map: line(), combatants: [mk("h", "friendly", "z0", {}, 6, 6), hurt()] }); applyEdit(i, edit); return createState({ map: i.map, combatants: i.combatants, seed: 1, options: { log: false } }).combatants; };
  same(run({ type: "health", id: "e", by: 3 }).find((c) => c.id === "e").health.value, 5, "health +3 raises a wounded fighter's current Health");
  const copy = run({ type: "addFighter", id: "e", by: 1 }).find((c) => c.id === "e+");
  ok(copy.health.value === copy.health.max && copy.resolve.value === copy.resolve.max, "a copy of a wounded fighter is fresh");
}
done("test-advisor");
