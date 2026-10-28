/* REPORT: turns the fast model, a simulator run and the advisor output into ONE serializable object for the UI (plain JSON, no Maps, no functions).
   buildReport({ input, runs, seed, band | mode, withAdvice })  runs everything;
   makeReport({ model, sim, advice, input })                    assembles the object from results the caller already has (sim made with keepResults:true gives the extra risk numbers).
   Shape (all numbers plain; probabilities 0..1):
   { version, source: "sim"|"model", advantage: { score, label: {level, favors}, text: {pl,en} },
     win: { friendly, enemy, draw, ci95, runs, model },
     rounds: { mean, sd, model },
     heroes: [{ id, name, health, expHealthLost, healthLostFrac, pBroken, pDying, pDead, pOut, offense, toughness, contribution, source }], enemies: [... same],
     risk: { anyHeroOut, expHeroesOut, allHeroesOut, anyHeroDying },
     mvp: { friendly, enemy }, weakest: { friendly, enemy },
     challenges: [{ index, id, name, side: "friendly"|"enemy"|null, role: "goal"|"threat"|"hazard"|"optional", hazardOnly, required, cr, timeLimit, pDone, pFail, source, modelPDone, pressure }]
       one entry per challenge (input.challenges[] / input.challenge): a "goal" (friendly) must be solved by the heroes, a "threat" (enemy side) is an enemy win if solved, a "hazard" only ticks (pDone null);
       p = chance the HEROES get what they want from it (goal: solved, threat: not solved), pDone = chance the challenge is SOLVED (by its own side) from the simulation's per-run results when kept (keepResults), otherwise the model's;
     factors: model.combatants, advice: [...], notes: [...] } */

import { simulate } from "./sim.mjs";
import { rateEncounter } from "./model.mjs";
import { advise, BANDS, prepare } from "./advisor.mjs";
import { registerAll } from "./effects/index.mjs";

const clone = (x) => { try { return structuredClone(x); } catch { return JSON.parse(JSON.stringify(x)); } };
const r3 = (x) => Math.round(x * 1000) / 1000;
const r2 = (x) => Math.round(x * 100) / 100;

const ADV_TEXT = {
  even: { pl: "Wyrównane starcie", en: "Evenly matched" },
  slight: { pl: "Niewielka przewaga", en: "Slight advantage" },
  clear: { pl: "Wyraźna przewaga", en: "Clear advantage" },
  overwhelming: { pl: "Przytłaczająca przewaga", en: "Overwhelming advantage" },
};
const SIDE_PL = { friendly: "bohaterów", enemy: "przeciwników" }, SIDE_EN = { friendly: "the heroes", enemy: "the enemies" };

function advText(label) {
  const t = ADV_TEXT[label.level];
  if (!label.favors) return t;
  return { pl: `${t.pl} ${SIDE_PL[label.favors]}`, en: `${t.en} for ${SIDE_EN[label.favors]}` };
}

export function makeReport({ model, sim = null, advice = null, input = null, warnings: extraWarnings = null }) {
  const src = sim ? "sim" : "model";
  const byId = sim?.byId ?? {};
  const mk = (c) => {
    const b = byId[c.id];
    const h0 = Math.max(1, c.health);
    const lost = b ? b.healthLost : c.expHealthLost;
    return {
      id: c.id, name: c.name, kind: c.kind, health: c.health, armor: c.armor,
      expHealthLost: r2(lost), healthLostFrac: r3(Math.min(1, lost / h0)),
      pBroken: r3(b ? b.pBroken : c.pOut), pDying: r3(b ? b.pDying : 0), pDead: r3(b ? b.pDead : 0), pOut: r3(b ? b.pOut : c.pOut),
      offense: c.offense, toughness: c.toughness, contribution: c.contribution,
      expDamageDealt: r2(b ? b.damageDealt : c.expDamageDealt),
      source: b ? "sim" : "model",
    };
  };
  const heroes = model.combatants.filter((c) => c.side === "friendly" && !c.out).map(mk);
  const enemies = model.combatants.filter((c) => c.side === "enemy" && !c.out).map(mk);
  // risk to the heroes (needs the per-run results for exact joint numbers, falls back to independence)
  let risk;
  const res = sim?.results;
  if (res && res.length) {
    const ids = new Set(heroes.map((h) => h.id));
    let any = 0, all = 0, dying = 0, sum = 0;
    for (const r of res) {
      const out = r.out.friendly.filter((i) => ids.has(i)).length;
      sum += out; if (out > 0) any++; if (out === ids.size && ids.size > 0) all++;
      if (r.deaths.friendly.some((i) => ids.has(i))) dying++;
    }
    risk = { anyHeroOut: r3(any / res.length), expHeroesOut: r2(sum / res.length), allHeroesOut: r3(all / res.length), anyHeroDying: r3(dying / res.length) };
  } else if (sim?.joint && sim.joint.n && sim.joint.heroes === heroes.length) {
    // the simulator tracked the joint outcome of the heroes who started standing: exact, no per-run results needed
    const J = sim.joint;
    risk = { anyHeroOut: r3(J.anyOut), expHeroesOut: r2(J.expOut), allHeroesOut: r3(J.allOut), anyHeroDying: r3(J.anyDead) };
  } else {
    // no joint data: independence between heroes is ASSUMED (it understates "everyone out" and overstates "anyone out"), so the numbers are flagged approximate
    const q = heroes.reduce((a, h) => a * (1 - h.pOut), 1), qd = heroes.reduce((a, h) => a * (1 - Math.min(1, h.pDead + h.pDying)), 1);
    risk = { anyHeroOut: r3(1 - q), expHeroesOut: r2(heroes.reduce((a, h) => a + h.pOut, 0)), allHeroesOut: r3(heroes.length ? heroes.reduce((a, h) => a * h.pOut, 1) : 0), anyHeroDying: r3(1 - qd), approximate: true };
  }
  const best = (list, f, dir = 1) => list.length ? list.slice().sort((a, b) => dir * (f(b) - f(a)))[0] : null;
  const pick = (c) => c && { id: c.id, name: c.name };
  const mvp = { friendly: pick(best(heroes, (h) => h.expDamageDealt + (model.combatants.find((x) => x.id === h.id)?.utility ?? 0))), enemy: pick(best(enemies, (h) => h.expDamageDealt + (model.combatants.find((x) => x.id === h.id)?.utility ?? 0))) };
  const weakest = { friendly: pick(best(heroes, (h) => h.pOut + h.healthLostFrac * 0.1)), enemy: pick(best(enemies, (h) => h.pOut + h.healthLostFrac * 0.1)) };
  const challenges = [];
  const mch = model.challenges ?? [];
  const runs = sim?.results?.filter((r) => Array.isArray(r.challenges)) ?? [];
  mch.forEach((ch, i) => {
    const fromRuns = runs.length ? runs.filter((r) => r.challenges[i]?.done).length / runs.length : null;
    const pDone = ch.hazardOnly ? null : fromRuns ?? ch.pDone;       // a hazard-only challenge is never worked: no odds
    const role = ch.hazardOnly ? "hazard" : !ch.required ? "optional" : ch.side === "enemy" ? "threat" : "goal";
    challenges.push({
      index: ch.index, id: ch.id ?? null, name: ch.name ?? input?.challenges?.[i]?.name ?? "challenge", side: ch.side, role, hazardOnly: ch.hazardOnly, required: ch.required,
      p: pDone == null ? null : r3(ch.side === "enemy" ? 1 - pDone : pDone), cr: ch.cr, timeLimit: ch.timeLimit, pDone: pDone == null ? null : r3(pDone), pFail: pDone == null ? null : r3(1 - pDone), source: fromRuns != null ? "sim" : "model",
      modelPDone: ch.pDone == null ? null : r3(ch.pDone), pressure: ch.pressure == null ? null : r3(ch.pressure),
    });
  });
  if (!mch.length && model.challenge) { const ch = model.challenge; challenges.push({ index: 0, id: null, name: input?.challenge?.name ?? "challenge", side: "friendly", role: "goal", hazardOnly: false, required: true, p: r3(ch.pDone), cr: ch.cr, timeLimit: ch.timeLimit, pDone: r3(ch.pDone), pFail: r3(1 - ch.pDone), source: "model", modelPDone: r3(ch.pDone), pressure: ch.pressure == null ? null : r3(ch.pressure) }); }
  const pWin = sim ? sim.winRate.friendly : model.pWin;
  const adv = sim ? sim.winRate.friendly - sim.winRate.enemy : model.advantage;
  const label = sim ? labelFor(adv) : model.label;
  const notes = [];
  if (sim && sim.winRate.draw > 0.05) notes.push({ pl: `${Math.round(sim.winRate.draw * 100)}% walk kończy się remisem (limit rund).`, en: `${Math.round(sim.winRate.draw * 100)}% of fights end in a draw (round limit).` });
  if (model.missing?.length) notes.push({ pl: `Brak modeli efektów dla: ${model.missing.join(", ")} (liczone bez nich).`, en: `No effect model for: ${model.missing.join(", ")} (counted without them).` });
  if (sim?.missing?.length) { /* same names as model.missing normally */ }
  if (risk.approximate) notes.push({ pl: "Ryzyko dla bohaterów jest przybliżone (zakłada niezależność bohaterów).", en: "The risk numbers are approximate (heroes are assumed to be independent)." });
  const errors = sim?.errors ?? {};
  for (const [k, n] of Object.entries(errors)) notes.push({ pl: `Efekt nie zadziałał (błąd modelu) w ${n} z ${sim.runs} symulacji: ${k}. Liczone bez niego.`, en: `Effect failed (model error) in ${n} of ${sim.runs} simulations: ${k}. Counted without it.` });
  const warnings = [...(extraWarnings ?? []), ...(sim?.warnings ?? []), ...(advice?.warnings ?? [])].filter((w, i, a) => a.indexOf(w) === i);
  for (const w of warnings) notes.push({ pl: `Ostrzeżenie: ${w}`, en: `Warning: ${w}` });
  if (advice?.reason?.pl) notes.push({ pl: advice.reason.pl, en: advice.reason.en });
  return {
    version: 1, source: src,
    advantage: { score: r3(adv), label, text: advText(label), model: { score: model.advantage, label: model.label } },
    win: { friendly: r3(pWin), enemy: r3(sim ? sim.winRate.enemy : 1 - pWin), draw: r3(sim ? sim.winRate.draw : 0), ci95: r3(sim ? sim.winCI95 : 0), runs: sim?.runs ?? 0, model: model.pWin },
    rounds: { mean: r2(sim ? sim.rounds.mean : model.rounds), sd: r2(sim ? sim.rounds.sd : 0), model: model.rounds },
    heroes, enemies, risk, mvp, weakest, challenges,
    sides: model.sides,
    factors: model.combatants,
    advice: advice ? advice.suggestions.map((s) => ({ edits: s.edits, text: s.text, reason: s.reason, before: s.before, after: s.after, inBand: s.inBand, cost: s.cost })) : [],
    band: advice?.band ?? null, mode: advice?.mode ?? null,
    warnings, errors, adviceReason: advice?.reason ?? null, advicePartial: advice ? !!advice.partial : null,
    notes,
  };
}

function labelFor(adv) {
  const a = Math.abs(adv);
  const level = a < 0.2 ? "even" : a < 0.5 ? "slight" : a < 0.8 ? "clear" : "overwhelming";
  return { level, favors: level === "even" ? null : adv > 0 ? "friendly" : "enemy" };
}

/* run model + simulator (+ advisor) and assemble the report. Everything is deterministic for a given seed. */
export function buildReport({ input, runs = 1000, seed = 1, mode = "balanced", band = null, withAdvice = true, withSim = true, advisorOptions = {} }) {
  registerAll();
  const inp = prepare(input);
  const model = rateEncounter(inp);
  const sim = withSim ? simulate({ build: () => clone(inp), runs, seed, keepResults: true }) : null;
  const advice = withAdvice ? advise({ input: inp, mode, band: band ?? undefined, seed, ...advisorOptions }) : null;
  return makeReport({ model, sim, advice, input: inp, warnings: inp.warnings });
}

export { BANDS };
