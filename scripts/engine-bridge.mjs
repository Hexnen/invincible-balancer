/* ENGINE BRIDGE: the only file of the UI that imports the engine. Everything is lazy and defensive: the engine is built by other agents and may
   miss pieces or change names, so every piece is probed with a dynamic import and every function by several candidate names. status() says what is
   missing (the app lists it); the evaluate functions throw a BridgeError with `missing` filled instead of failing obscurely.

   Expected engine surface (see engine/CONTRACT.md):
     adapter.mjs   actorToCombatant(actorData, { side, zone, alt, state: "current", index, minionRule, id }), makeCatalogIndex(catalog), challengeFromActor(actorData)
     model.mjs     rateEncounter({ map, combatants, challenge }) -> { advantage, pWin, rounds, combatants: [...], sides, challenge } (aliases evaluate | rate | fastRate)
     advisor.mjs   advise({ input, band, mode, simRuns, budgetMs, options, onProgress }) -> { suggestions, partial, elapsedMs, ... } (run in advisor-worker.mjs)
     report.mjs    optional, only reported by status()
     sim.mjs       simulate({ build, runs, seed, policy, options })     zones.mjs makeMap      challenge.mjs makeChallenge     tactics.mjs makePolicy
     effects/index.mjs registerAll() */
import { mergeSims } from "./results.mjs";

const PIECES = {
  adapter: { file: "adapter.mjs", need: "actorToCombatant", what: "actor -> combatant conversion" },
  model: { file: "model.mjs", need: ["rateEncounter", "evaluate", "rate", "fastRate"], what: "fast analytic model" },
  advisor: { file: "advisor.mjs", need: ["advise", "suggest", "recommend"], what: "advisor" },
  report: { file: "report.mjs", need: null, what: "report writer" },
  sim: { file: "sim.mjs", need: "simulate", what: "Monte Carlo simulation" },
  combat: { file: "combat.mjs", need: "createState", what: "combat core" },
  zones: { file: "zones.mjs", need: "makeMap", what: "zone map" },
  challenge: { file: "challenge.mjs", need: "makeChallenge", what: "challenges" },
  tactics: { file: "tactics.mjs", need: "makePolicy", what: "tactics policy" },
  effects: { file: "effects/index.mjs", need: "registerAll", what: "power / talent effect models" }
};
const cache = new Map();   // name -> { mod?, error? }

export class BridgeError extends Error {
  constructor(message, missing = [], warnings = []) { super(message); this.name = "BridgeError"; this.missing = missing; this.warnings = warnings; }
}

async function load(name) {
  if (cache.has(name)) return cache.get(name);
  const p = PIECES[name];
  let rec;
  try { rec = { mod: await import(`../engine/${p.file}`) }; } catch (e) { rec = { error: String(e?.message ?? e) }; }
  cache.set(name, rec);
  return rec;
}
export function reset() { cache.clear(); }   // a rescan retries missing pieces (the browser may still hold a stale module)

const firstFn = (mod, names) => {
  for (const n of [].concat(names ?? [])) if (typeof mod?.[n] === "function") return { name: n, fn: mod[n] };
  return null;
};

/* -> { ok, canFast, canSim, canAdvise, missing: [{ name, what, detail }], pieces } */
export async function status() {
  const mods = {};
  const missing = [];
  for (const name of Object.keys(PIECES)) {
    const p = PIECES[name], rec = await load(name);
    if (rec.error) { missing.push({ name: p.file, what: p.what, detail: rec.error, piece: name }); continue; }
    mods[name] = rec.mod;
    if (p.need && !firstFn(rec.mod, p.need)) missing.push({ name: p.file, what: p.what, detail: [].concat(p.need).join(" | "), piece: name, fn: true });
  }
  const has = (n) => !!mods[n] && !missing.some((m) => m.piece === n);
  const canConvert = has("adapter");
  const canSim = canConvert && has("sim") && has("zones") && has("combat") && has("effects");
  return {
    ok: missing.length === 0, canConvert, canFast: canConvert && has("model"), canSim, canAdvise: canSim && has("advisor"),
    missing: missing.filter((m) => m.piece !== "report")   // the report writer is optional, pieces: Object.keys(mods)
  };
}

const need = (list) => { throw new BridgeError("engine pieces missing", list); };
/* a worker failure { error, stack } -> an Error whose message is the short text the window shows; the worker's stack stays on the error for the console */
function workerError(m, fallback) {
  const e = new Error(m?.error || fallback);
  if (m?.stack) e.workerStack = m.stack;
  return e;
}

/* ---------- scan items -> engine objects ---------- */
export const TACTICS_PRESETS = {
  balanced: {},
  aggressive: { focusFire: 1.0, threatWeight: 0.3, saveQuickWeight: 0.2, quickOpportunity: 0.2, minPushP: 0.1, pushForStunts: true },
  cautious: { saveQuickWeight: 0.9, quickOpportunity: 0.6, minPushP: 0.35, resolveReserve: 1, threatWeight: 0.8 }
};
const ATTRS = ["fighting", "agility", "strength", "reason", "intuition", "presence"];

/* The adapter needs the item catalog (data/catalog.json) to resolve names: fetched once. Tests inject it with setCatalog(). */
let catalogP = null;
export function setCatalog(c) { catalogP = Promise.resolve(c); }
async function catalog() {
  catalogP ??= fetch(`modules/invincible-balancer/data/catalog.json`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
  try { return await catalogP; } catch (e) { catalogP = null; need([{ name: "data/catalog.json", what: "item catalog for the adapter", detail: String(e?.message ?? e) }]); }
}
let indexCache = null;

/* Convert every item. A challenge actor is not a combatant: adapter.challengeFromActor gives the definition for createState({ challenge }).
   -> { combatants, challenges: [definition], warnings } (a failing token is a warning, not an abort) */
export async function toCombatants(items, settings = {}, scan = null) {
  const ad = await load("adapter");
  const fn = firstFn(ad.mod, "actorToCombatant");
  if (!fn) need([{ name: "adapter.mjs", what: PIECES.adapter.what, detail: ad.error ?? "actorToCombatant" }]);
  const cat = await catalog();
  if (!indexCache || indexCache.cat !== cat) {
    if (typeof ad.mod.makeCatalogIndex !== "function") need([{ name: "adapter.mjs", what: PIECES.adapter.what, detail: "makeCatalogIndex" }]);
    indexCache = { cat, index: ad.mod.makeCatalogIndex(cat) };
  }
  const combatants = [], challenges = [], warnings = [];
  let lastYield = now();
  for (const it of items) {
    if (now() - lastYield > 30) { await yieldToUi(); lastYield = now(); }   // 100 tokens: never hold the UI thread for more than ~30 ms
    try {
      if (it.kind === "challenge") {
        const def = typeof ad.mod.challengeFromActor === "function" ? ad.mod.challengeFromActor(it.actorData, { index: indexCache.index }) : null;   // the index lets powers named in the objectives ("... with TELEPATHY") resolve
        if (!def) { warnings.push({ name: it.name, detail: "adapter.challengeFromActor missing" }); continue; }
        def.id = it.key; challenges.push(def);
        continue;
      }
      const c = await fn.fn(it.actorData, { side: it.side, zone: it.zone, alt: it.alt, state: "current", index: indexCache.index, minionRule: settings.minions ?? "book", id: it.key, live: it.live, readActions: settings.readActions !== false });   // [state] live = scene-scan item.live
      if (!c) { warnings.push({ name: it.name, detail: "adapter returned nothing" }); continue; }
      c.id = it.key; c.tokenId = it.tokenId; c.name ??= it.name; c.side = it.side; c.zone = it.zone;
      // used actions of a round in progress: the adapter has no field for them, so they travel in flags for the engine to pick up
      c.flags ??= {};
      c.flags.sceneActions = { fast: !!it.state?.usedFast, slow: !!it.state?.usedSlow, used: it.state?.usedActions ?? 0, statuses: it.state?.statuses ?? [] };
      combatants.push(c);
    } catch (e) { warnings.push({ name: it.name, detail: String(e?.message ?? e) }); }
  }
  /* [state] a fight in progress: the tracker's order (scan.combat) or, without a usable tracker, just the actions already spent (marks on the tokens) */
  let options = null;
  if (settings.readActions !== false) {
    const lead = leadChallenge(challenges);
    const mid = typeof ad.mod.buildStartMidRound === "function" && scan?.combat?.usable ? ad.mod.buildStartMidRound(scan.combat, new Set(combatants.map((c) => c.id)), { challengeId: lead?.id ?? null, challengeIds: challenges.map((c) => c.id).filter((x) => x != null) }) : null;
    if (mid) options = { startMidRound: mid };
    else if (combatants.some((c) => c.startTurn)) options = { startMidRound: { order: [] } };
  }
  return { combatants, challenges, warnings, options };
}

async function buildMap(scan) {
  const zn = await load("zones");
  if (!zn.mod?.makeMap) need([{ name: "zones.mjs", what: PIECES.zones.what, detail: zn.error ?? "makeMap" }]);
  const zones = scan.zones.length ? scan.zones : [{ id: "A" }];
  return () => zn.mod.makeMap(zones.map((z) => ({ id: z.id, terrain: "street" })), scan.borders.map((b) => ({ a: b.a, b: b.b })));
}

/* Every challenge token goes into the fight (createState({ challenges })): friendly ones are worked by the party, hazardOnly ones only burn / explode.
   The workable ones come first (hardest first: highest CR per time limit), so `challenge` (= the first) is what the fast model and the advisor, which still
   read ONE challenge, rate; the Monte Carlo sim gets all of them. */
const pressure = (c) => c.cr / (c.timeLimit || 99);
function orderChallenges(challenges) { return challenges.slice().sort((a, b) => (a.hazardOnly ? 1 : 0) - (b.hazardOnly ? 1 : 0) || pressure(b) - pressure(a)); }
const leadChallenge = (challenges) => orderChallenges(challenges).find((c) => !c.hazardOnly) ?? null;
async function challengeFactory(challenges) {
  if (!challenges.length) return () => ({ challenge: null, challenges: [] });
  const list = orderChallenges(challenges);
  const chm = await load("challenge");
  const mk = chm.mod?.makeChallenge;
  if (!mk) need([{ name: "challenge.mjs", what: PIECES.challenge.what, detail: chm.error ?? "makeChallenge" }]);
  return () => { const all = list.map((d) => mk(structuredCloneSafe(d))); return { challenge: all.find((c) => !c.hazardOnly) ?? null, challenges: all }; };
}
function structuredCloneSafe(o) { try { return structuredClone(o); } catch { return JSON.parse(JSON.stringify(o)); } }

/* Read-only description of the challenge tokens for the window: [{ id, name, cr, timeLimit, side: "friendly"|"enemy"|null, hazardOnly }] (empty without the adapter). */
export async function challengeDefs(items) {
  try {
    const ad = await load("adapter");
    if (typeof ad.mod?.challengeFromActor !== "function") return [];
    return items.filter((i) => i.kind === "challenge").map((it) => {
      const d = ad.mod.challengeFromActor(it.actorData) ?? {};
      return { id: it.key, name: it.name, cr: d.cr ?? null, timeLimit: d.timeLimit ?? null, side: d.hazardOnly ? null : d.side ?? "friendly", hazardOnly: !!d.hazardOnly };
    });
  } catch { return []; }
}

/* ---------- fast model ---------- */
export async function fastRate(scan, items, settings) {
  const md = await load("model");
  const f = firstFn(md.mod, PIECES.model.need);
  if (!f) need([{ name: "model.mjs", what: PIECES.model.what, detail: md.error ?? PIECES.model.need.join(" | ") }]);
  const ef = await load("effects");
  try { ef.mod?.registerAll?.(); } catch (e) { need([{ name: "effects/index.mjs", what: PIECES.effects.what, detail: String(e?.message ?? e) }]); }
  const conv = await toCombatants(items, settings, scan);
  if (!conv.combatants.length) throw new BridgeError("no combatants", [], conv.warnings);   // the warnings say WHY every token failed
  const map = await buildMap(scan), mkChallenge = await challengeFactory(conv.challenges);
  // model.mjs: rateEncounter(input) takes the same object a simulate() build returns
  const raw = await f.fn({ map: map(), combatants: conv.combatants, ...mkChallenge(), ...(conv.options ? { options: conv.options } : {}) });
  if (raw && typeof raw === "object") raw.challengeNames = conv.challenges.map((c) => ({ id: c.id, name: c.name }));
  return { raw, warnings: conv.warnings };
}

/* ---------- Monte Carlo, in chunks ---------- */
const yieldToUi = () => new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); res(); }; ch.port2.postMessage(0); });
const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

/* opts: { runs, seed, chunk?, onProgress(done, total, merged), shouldStop(), onCalibrated(msOneFight, total) -> runs | null }. Returns the merged sim result (partial when stopped).
   MAIN-THREAD FALLBACK (the window uses createRunner(), which runs this in a Web Worker): the first slice is ONE fight (timed, and offered to onCalibrated so the caller
   can cap the runs), later slices adapt to ~40 ms and never go below 1 fight. */
export async function simulateChunked(scan, items, settings, opts = {}) {
  const st = await status();
  if (!st.canSim) need(st.missing.filter((m) => ["adapter", "sim", "zones", "combat", "effects"].includes(m.piece)));
  const [ef, sm, tc] = [await load("effects"), await load("sim"), await load("tactics")];
  try { ef.mod.registerAll(); } catch (e) { throw new BridgeError(`registerAll failed: ${e?.message ?? e}`, [{ name: "effects/index.mjs", what: PIECES.effects.what, detail: String(e?.message ?? e) }]); }
  const conv = await toCombatants(items, settings, scan);
  if (!conv.combatants.length) throw new BridgeError("no combatants", [], conv.warnings);   // the warnings say WHY every token failed
  const mkMap = await buildMap(scan), mkChallenge = await challengeFactory(conv.challenges);
  const policy = tc.mod?.makePolicy ? tc.mod.makePolicy(TACTICS_PRESETS[settings.tactics] ?? {}) : null;
  const build = () => ({ map: mkMap(), combatants: structuredCloneSafe(conv.combatants), ...mkChallenge(), ...(conv.options ? { options: structuredCloneSafe(conv.options) } : {}) });
  let total = Math.max(1, opts.runs ?? settings.runs ?? 2000);
  const seedBase = (opts.seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
  let merged = null, done = 0, chunk = 0, size = opts.chunk ?? 1;   // opts.chunk fixes the slice (reproducible for a seed; adaptive slices change the seed split)
  while (done < total) {
    if (opts.shouldStop?.()) break;
    const n = Math.min(size, total - done), t0 = now();
    const r = sm.mod.simulate({ build, runs: n, seed: (seedBase + Math.imul(chunk, 0x9E3779B1)) >>> 0, policy });
    merged = mergeSims(merged, r);
    done += n; chunk++;
    const dt = Math.max(1, now() - t0);
    if (!opts.chunk) size = Math.max(1, Math.min(400, Math.round((n * 40) / dt)));   // ~40 ms slices keep the UI responsive
    if (chunk === 1 && opts.onCalibrated) {
      const decided = await opts.onCalibrated(dt / n, total);
      if (decided == null) { merged = null; break; }
      total = Math.max(done, Math.min(total, decided));
    }
    opts.onProgress?.(done, total, merged);
    await yieldToUi();
  }
  if (merged) merged.warnings = conv.warnings;
  return merged;
}

/* ---------- runner: fast model + Monte Carlo in a Web Worker ---------- */
/* One fight costs ms to seconds on a big scene (100 tokens: ~10 s) and the engine is synchronous, so NOTHING of it may run on the UI thread: the worker
   (scripts/sim-worker.mjs) does the fast model and the whole Monte Carlo; the main thread only converts the tokens (yielding every ~30 ms) and receives progress.
   Protocol (see sim-worker.mjs): init -> fast | sim (ONE calibration fight, reply { calib: { ms, merged } }) -> go { runs } (slices of ~120 ms, { progress } each, then { ok, result }).
   Stop = shouldStop() polled every 100 ms -> worker.terminate(), so it takes effect within ~100 ms whatever a fight costs.
   Without a Worker (tests / locked down browsers) the same API runs on the main thread (fast model in one go, simulateChunked slices). */
export const SIM_POLL_MS = 100;
const STOPPED = Symbol("stopped");
export async function createRunner(scan, items, settings, { shouldStop, useWorker = true } = {}) {
  const st = await status();
  const conv = await toCombatants(items, settings, scan);
  if (!conv.combatants.length) throw new BridgeError("no combatants", [], conv.warnings);   // the warnings say WHY every token failed
  const challenges = orderChallenges(conv.challenges);
  const args = {
    zones: (scan.zones.length ? scan.zones : [{ id: "A" }]).map((z) => ({ id: z.id })), borders: scan.borders.map((b) => ({ a: b.a, b: b.b })),
    combatants: conv.combatants, options: conv.options ?? null, challenges, tactics: TACTICS_PRESETS[settings.tactics] ?? {}
  };
  const challengeNames = conv.challenges.map((c) => ({ id: c.id, name: c.name }));
  let w = null, inited = null, nextId = 1, usingWorker = false;
  const pending = new Map();
  const kill = () => { try { w?.terminate(); } catch { /* gone */ } w = null; inited = null; const all = [...pending.values()]; pending.clear(); for (const p of all) p.abort?.(); };
  const ensure = () => {
    if (w) return w;
    if (!useWorker || typeof Worker !== "function") return null;
    try { w = new Worker(new URL("./sim-worker.mjs", import.meta.url), { type: "module" }); } catch { w = null; return null; }
    const mine = w;
    w.onmessage = (ev) => {
      if (w !== mine) return;
      const m = ev.data ?? {}, p = pending.get(m.id);
      if (!p) return;
      if (m.progress) p.onProgress?.(m.progress);
      else if (m.calib) p.onCalib?.(m.calib);
      else if (m.ok) { pending.delete(m.id); p.resolve(m.result); }
      else { pending.delete(m.id); p.reject(workerError(m, "simulation worker failed")); }
    };
    w.onerror = (ev) => {
      if (w !== mine) return;
      const e = new Error(ev?.message || "simulation worker failed"), all = [...pending.values()];
      pending.clear(); w = null; inited = null;
      try { mine.terminate(); } catch { /* gone */ }
      for (const p of all) p.reject(e);
    };
    usingWorker = true;
    return w;
  };
  /* one request: resolves with the worker's result, or STOPPED when shouldStop() fired (the worker is then terminated) */
  const ask = (msg) => new Promise((resolve, reject) => {
    const id = nextId++;
    let over = false;
    const finish = (fn, v) => { if (over) return; over = true; clearInterval(poll); pending.delete(id); fn(v); };
    const poll = setInterval(() => { if (shouldStop?.()) { kill(); finish(resolve, STOPPED); } }, SIM_POLL_MS);
    pending.set(id, { id, resolve: (v) => finish(resolve, v), reject: (e) => finish(reject, e), abort: () => finish(resolve, STOPPED) });
    try { w.postMessage({ id, ...msg }); } catch (e) { finish(reject, e); }
  });
  const init = () => (inited ??= ask({ op: "init", args }));

  return {
    warnings: conv.warnings, usingWorker: () => usingWorker, dispose: kill,
    /* -> { raw } | null (stopped) */
    async fast() {
      const mdl = await load("model");
      if (!firstFn(mdl.mod, PIECES.model.need)) need([{ name: "model.mjs", what: PIECES.model.what, detail: mdl.error ?? PIECES.model.need.join(" | ") }]);
      if (!ensure()) { const f = await fastRate(scan, items, settings); return { raw: f.raw }; }
      if ((await init()) === STOPPED) return null;
      const res = await ask({ op: "fast" });
      if (res === STOPPED) return null;
      if (res && typeof res === "object") res.challengeNames = challengeNames;
      return { raw: res };
    },
    /* opts: { runs, seed, onProgress(done, total, merged), onCalibrated(msPerFight, runs) -> runs | null | Promise } -> merged result (partial when stopped) or null */
    async sim(opts = {}) {
      if (!st.canSim) need(st.missing.filter((m) => ["adapter", "sim", "zones", "combat", "effects"].includes(m.piece)));
      const runs = Math.max(1, Math.round(opts.runs ?? settings.runs ?? 2000));
      if (!ensure()) return simulateChunked(scan, items, settings, { runs, seed: opts.seed, shouldStop, onProgress: opts.onProgress, onCalibrated: opts.onCalibrated });
      if ((await init()) === STOPPED) return null;
      const seed = (opts.seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
      let last = null;
      const res = await new Promise((resolve, reject) => {
        const id = nextId++;
        let over = false;
        const finish = (fn, v) => { if (over) return; over = true; clearInterval(poll); pending.delete(id); fn(v); };
        const poll = setInterval(() => { if (shouldStop?.()) { kill(); finish(resolve, last); } }, SIM_POLL_MS);
        pending.set(id, {
          id,
          onCalib: async (c) => {
            const calib = c.merged ?? null;      // kept out of `last` until the run goes on: a stop while the scale question is open returns null (as Cancel does), not a 1-fight result
            try {
              const decided = opts.onCalibrated ? await opts.onCalibrated(c.ms, runs) : runs;
              if (over) return;
              if (decided == null) { kill(); finish(resolve, null); return; }
              last = calib;
              const target = Math.max(1, Math.min(runs, Math.round(decided)));
              try { opts.onProgress?.(c.done ?? 1, Math.max(c.done ?? 1, target), last); } catch { /* UI callback */ }
              w?.postMessage({ id, op: "go", runs: target });
            } catch (e) { kill(); finish(reject, e); }
          },
          onProgress: (p) => { last = p.merged; try { opts.onProgress?.(p.done, p.total, p.merged); } catch { /* a failing UI callback never stops the run */ } },
          resolve: (v) => { last = v; finish(resolve, v); }, reject: (e) => finish(reject, e), abort: () => finish(resolve, last)
        });
        try { w.postMessage({ id, op: "sim", runs, seed }); } catch (e) { finish(reject, e); }
      });
      if (res) res.warnings = conv.warnings;
      return res;
    }
  };
}

/* ---------- advisor ---------- */
/* The advisor is synchronous and CPU bound, so it runs in a module Web Worker (scripts/advisor-worker.mjs) under a time budget (opts.budgetMs, default 6000: best-so-far
   suggestions come back with partial = true). opts.shouldStop() is polled; a stop terminates the worker. opts.onProgress(info) gets the advisor's progress
   ({ phase: "baseline"|"search"|"refine"|"done", step, steps, elapsedMs, budgetMs, simulated, found, win?, inBand?, partial? } plus `list`: the current ranking of the suggestions found so far in the client language, [{ key, rank, text, reason, winAfter, inBand, provisional, edits }]; `final` on done).
   Returns the array of suggestions; the array also carries .partial (budget ran out), .elapsedMs and .baseline (non-enumerable, so plain array use is unchanged). */
const uiLang = () => (globalThis.game?.i18n?.lang === "pl" ? "pl" : "en");
const locOf = (v, lang) => (v && typeof v === "object" ? v[lang] ?? v.en ?? v.pl ?? "" : v ?? "");
/* the advisor's after.sim counts friendly wins only (draws are in after.draw); the window's headline and its advice baseline count a draw as half a win, so winAfter does too */
const winAfterOf = (after) => (after && typeof after.sim === "number" ? after.sim + (typeof after.draw === "number" ? after.draw : 0) / 2 : null);
/* a streamed advisor suggestion -> what the window shows: { key, rank, text, reason, winAfter, inBand, provisional, edits } in the client language */
export function uiSuggestion(s, i = 0, lang = uiLang()) {
  return { key: s.key ?? String(i), rank: s.rank ?? i + 1, text: locOf(s.text, lang), reason: locOf(s.reason, lang), winAfter: winAfterOf(s.after), inBand: !!s.inBand, provisional: s.provisional !== false, edits: s.edits };
}
export async function advise(scan, items, settings, { sim, fast, target, shouldStop, onProgress, budgetMs } = {}) {
  const ad = await load("advisor");
  const f = firstFn(ad.mod, PIECES.advisor.need);
  if (!f) need([{ name: "advisor.mjs", what: PIECES.advisor.what, detail: ad.error ?? PIECES.advisor.need.join(" | ") }]);
  const conv = await toCombatants(items, settings, scan);
  const lead = leadChallenge(conv.challenges), more = orderChallenges(conv.challenges);
  const args = {
    zones: (scan.zones.length ? scan.zones : [{ id: "A" }]).map((z) => ({ id: z.id })), borders: scan.borders.map((b) => ({ a: b.a, b: b.b })),
    combatants: conv.combatants, options: conv.options ? structuredCloneSafe(conv.options) : null, challenge: lead ? structuredCloneSafe(lead) : null, challenges: more.map(structuredCloneSafe), band: [target[0], target[1]],
    tactics: TACTICS_PRESETS[settings.tactics] ?? {},
    simRuns: Math.max(100, Math.min(300, Math.round(settings.runs / 6))), baselineRuns: Math.max(200, Math.min(500, Math.round(settings.runs / 4))),
    ...(budgetMs != null ? { budgetMs } : settings.adviceBudgetMs != null ? { budgetMs: settings.adviceBudgetMs } : {})
  };
  // engine/advisor.mjs: advise({ input, band, simRuns, budgetMs, options, onProgress }) -> { baseline, suggestions: [{ text: {pl,en}, reason: {pl,en}, after: { sim }, inBand, edits }], partial, elapsedMs }
  const res = await new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(new URL("./advisor-worker.mjs", import.meta.url), { type: "module" }); } catch (e) { return reject(new BridgeError(`worker: ${e?.message ?? e}`, [])); }
    const poll = setInterval(() => { if (shouldStop?.()) { done(); resolve({ suggestions: [] }); } }, 150);
    const done = () => { clearInterval(poll); w.terminate(); };
    w.onmessage = (ev) => {
      if (ev.data.progress) { try { const p = ev.data.progress; onProgress?.(Array.isArray(p.suggestions) ? { ...p, list: p.suggestions.map((x, i) => uiSuggestion(x, i)) } : p); } catch { /* a failing UI callback never stops the advisor */ } return; }
      done(); ev.data.ok ? resolve(ev.data.result) : reject(workerError(ev.data, "advisor worker failed"));
    };
    w.onerror = (ev) => { done(); reject(new Error(ev.message || "advisor worker failed")); };
    w.postMessage({ id: 1, args });
  });
  const lang = uiLang(), loc = (v) => locOf(v, lang);
  const out = (res?.suggestions ?? []).map((s, i) => ({
    sid: s.key ?? null, rank: s.rank ?? i + 1, text: loc(s.text), reason: loc(s.reason), kind: s.inBand ? "inBand" : s.kind ?? null, winAfter: winAfterOf(s.after) ?? s.winAfter ?? null, edits: s.edits
  }));
  Object.defineProperties(out, { partial: { value: !!res?.partial }, elapsedMs: { value: res?.elapsedMs ?? null }, baseline: { value: res?.baseline ?? null } });
  return out;
}
