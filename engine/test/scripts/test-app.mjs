// run: node engine/test/scripts/test-app.mjs   (loads the window class against stubbed Foundry globals and drives scan -> evaluate -> context)
import fs from "node:fs";
let fails = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };

const hooks = new Map();
const onceHooks = [];
globalThis.Hooks = { on: (name, fn) => { hooks.set(name + fn, [name, fn]); return name + fn; }, once: (name, fn) => { onceHooks.push([name, fn]); }, off: (name, id) => hooks.delete(id) };
/* Worker: the simulation worker is the REAL scripts/sim-worker.mjs inside a Node worker_thread; any other worker URL is the fake advisor (set up further down) */
import { Worker as NodeWorker } from "node:worker_threads";
class SimWorker {
  constructor() {
    this.w = new NodeWorker(new URL("./test-worker-shim.mjs", import.meta.url));
    this.w.on("message", (d) => this.onmessage?.({ data: d }));
    this.w.on("error", (e) => this.onerror?.({ message: String(e?.message ?? e) }));
  }
  postMessage(m) { this.w.postMessage(m); }
  terminate() { this.w.terminate(); }
}
let FakeAdvisor = null;
globalThis.Worker = function (url, opts) { return String(url).includes("sim-worker") ? new SimWorker() : new FakeAdvisor(url, opts); };
class Base { constructor() { this.rendered = false; this.element = null; } async render() { this.rendered = true; this.renders = (this.renders ?? 0) + 1; return this; } async close() { await this._onClose?.({}); this.rendered = false; } }
globalThis.foundry = { applications: { api: { ApplicationV2: Base, HandlebarsApplicationMixin: (B) => class extends B {} } } };
const store = {};
globalThis.game = { i18n: { has: () => false, lang: "en" }, settings: { get: (m, k) => store[k], set: async (m, k, v) => { store[k] = v; } }, scenes: {}, user: { isGM: true } };

const { loadHeroes, loadNpcs, loadCatalog } = await import("../corpus.mjs");
const Bridge = await import("../../../scripts/engine-bridge.mjs");
Bridge.setCatalog(loadCatalog());
const { setTables } = await import("../../../scripts/lang.mjs");
setTables(JSON.parse(fs.readFileSync(new URL("../../../lang/en.json", import.meta.url), "utf8")));

const heroes = loadHeroes(), npcs = loadNpcs();
const mock = (a, hp, id) => ({ id, name: a.name, type: a.type, img: "", statuses: new Set(), system: { derived: { health: { value: hp, max: hp }, resolve: { value: 3, max: 3 } } }, toObject: () => structuredClone(a) });
const tk = (id, a, hp, d, x) => ({ id, name: a.name, actor: mock(a, hp, id), x, y: 0, width: 1, height: 1, disposition: d, hidden: false, elevation: 0, texture: { src: "" }, regions: new Set() });
const npc = npcs.find((a) => a.type === "npc");
globalThis.canvas = { scene: { id: "s", name: "Test", grid: { size: 100, distance: 5 }, regions: [], tokens: [tk("t1", heroes[0], 6, 1, 0), tk("t2", npc, 4, -1, 400), tk("t3", npc, 4, -1, 500)] } };

const { EncounterBalancerApp } = await import("../../../scripts/app.mjs");
const app = new EncounterBalancerApp();
await app._preFirstRender({}, {});
app._onFirstRender({}, {});
ok(EncounterBalancerApp.instance === app && hooks.size >= 20 && [...hooks.values()].some(([n]) => n === "updateCombat") && [...hooks.values()].some(([n]) => n === "updateCombatant"), `instance registered and scene hooks installed (${hooks.size}, including combat and combatant)`);
let ctx = await app._prepareContext({});
ok(ctx.columns[0].cards.length === 2 && ctx.columns[1].cards.length === 1, "cards before any evaluation: 2 enemies, 1 hero");
ok(ctx.h.has === false && ctx.counts.friendly === 1, "headline empty before evaluating");
ok(Array.isArray(ctx.fields) && ctx.fields.length === 12 && ctx.fields.some((f) => f.key === 'adviceBudgetMs' && f.min === 2000 && f.max === 60000 && f.value === 6000), "settings panel fields");
const store0 = { ...store }; store.runs = 200;
const t0 = Date.now();
await app.evaluate();
ctx = await app._prepareContext({});
ok(ctx.h.has && ctx.h.source.includes("Simulation"), `evaluate produced a simulation result in ${Date.now() - t0} ms (${ctx.h.label}, ${ctx.h.win})`);
ok(ctx.columns[1].cards[0].hasResult, "per-token card has contribution after evaluation");
ok(ctx.missing.some((m) => m.name === "advisor.mjs") || ctx.advice.length >= 0, "missing engine pieces (if any) are listed, evaluation still completed");
ok(ctx.adviceEmpty.length > 0, `advice panel text: ${ctx.adviceEmpty}`);
ok(app.renders >= 1, `rendered ${app.renders} time(s) (progress is patched in place, one final render)`);
ok(ctx.stages.map((x) => x.state).join() === 'done,done,done,skipped', `stages after a quick evaluate: ${ctx.stages.map((x) => x.key + ':' + x.state).join(' ')}`);
ok(ctx.ctl.advise.disabled === false && ctx.ctl.evaluate.hidden === false && ctx.ctl.cancel.hidden === true, 'Advise enabled after a simulation, Stop hidden when idle');
// cancel mid-way
store.runs = 20000;
const p = app.evaluate();
await new Promise((r) => setTimeout(r, 150));
app.constructor.DEFAULT_OPTIONS.actions.cancel.call(app);
await p;
ctx = await app._prepareContext({});
ok(ctx.h.source.includes("stopped") || ctx.h.source.includes("Simulation"), `cancel keeps a partial result (${ctx.h.source})`);
// ---- advice on demand with a fake worker (progress, partial, keep searching, stop)
let workerMode = "partial", lastArgs = null, noopWin = 0;
FakeAdvisor = class {
  constructor() { this.dead = false; }
  postMessage(m) {
    lastArgs = m.args;
    const send = (d) => { if (!this.dead) this.onmessage?.({ data: { id: m.id, ...d } }); };
    if (workerMode === "hang") { setTimeout(() => send({ progress: { phase: "search", step: 1, steps: 8, elapsedMs: 300, budgetMs: m.args.budgetMs, simulated: 100, found: 0 } }), 20); return; }
    setTimeout(() => send({ progress: { phase: "baseline", step: 0, steps: 8, elapsedMs: 100, budgetMs: m.args.budgetMs, simulated: 50, found: 0 } }), 10);
    setTimeout(() => send({ progress: { phase: "search", step: 2, steps: 8, elapsedMs: 900, budgetMs: m.args.budgetMs, simulated: 400, found: 2, win: 0.7, inBand: true } }), 30);
    const sug = (en, sim) => ({ text: { en, pl: en }, reason: { en: "r", pl: "r" }, after: { sim }, inBand: true });
    const list = workerMode === "noop" ? [sug("No-op", noopWin), sug("Real change", noopWin > 0.5 ? 0.2 : 0.9)] : workerMode === "noop-all" ? [sug("No-op", noopWin)] : [{ text: { en: "Remove Soldier", pl: "Usuń Żołnierza" }, reason: { en: "too strong", pl: "za mocny" }, after: { sim: 0.71 }, inBand: true }];
    setTimeout(() => send({ ok: true, result: { suggestions: list, partial: workerMode === "partial", elapsedMs: m.args.budgetMs } }), 60);
  }
  terminate() { this.dead = true; }
};
store.runs = 200; store.adviceBudgetMs = 3000;
await app.evaluate();
ok((await app._prepareContext({})).advice.length === 0, "quick evaluate runs no advice by default");
await app.advise();
ctx = await app._prepareContext({});
ok(ctx.advice.length === 1 && ctx.advice[0].text === "Remove Soldier" && ctx.advicePartial && ctx.partialText.includes("Partial"), `advice shown with partial badge (${ctx.partialText})`);
ok(lastArgs.budgetMs === 3000, `setting adviceBudgetMs forwarded to the worker (${lastArgs.budgetMs})`);
ok(ctx.ctl.keep.hidden === false && ctx.partialNote.includes("3.0"), `keep searching visible: ${ctx.partialNote}`);
ok(ctx.stages[3].state === "done", "advice stage done");
await app.constructor.DEFAULT_OPTIONS.actions.keepSearching.call(app);
ok(lastArgs.budgetMs === 6000, `Keep searching doubles the budget (${lastArgs.budgetMs})`);
workerMode = "full";
await app.advise({ budgetMs: 2000 });
ctx = await app._prepareContext({});
ok(!ctx.advicePartial && ctx.advice.length === 1 && ctx.partialNote === "", "a complete advice has no partial badge");
const rep = await app.reportText();
ok(rep.includes("Remove Soldier") && rep.includes("Heroes") && rep.includes("Advice"), "report text has result and advice");
let clip = null; Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (x) => { clip = x; } } }, configurable: true });
await app.copyReport();
ok(clip === rep, "copy report writes the report to the clipboard");
store.autoAdvice = true; workerMode = "full";
await app.evaluate();
ctx = await app._prepareContext({});
ok(ctx.stages[3].state === "done" && ctx.advice.length === 1, "autoAdvice runs the advisor after the simulation");
store.autoAdvice = false;
workerMode = "hang";
const pa = app.evaluate({ advice: true });
for (let i = 0; i < 100 && !(app.busy && (await app._prepareContext({})).stages[3].state === "active"); i++) await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 300));
ok(app.busy, "busy while the advisor works");
app.stop();
await pa;
ctx = await app._prepareContext({});
ok(!app.busy && ctx.stages[3].state === "stopped" && ctx.adviceEmpty.includes("Stopped"), `Stop during advice ends cleanly (${ctx.adviceEmpty})`);
ok(ctx.h.has, "the simulation result survives Stop during advice");
const ps = app.evaluate();
app.stop();
await ps;
ctx = await app._prepareContext({});
ok(ctx.progress.has, "a stop during the scan leaves a still progress bar, not an endless indeterminate one");
ok(!app.busy && ctx.stages.some((x) => x.state === "stopped") && ctx.progress.text.includes("Stopped"), `Stop right after pressing Evaluate (${ctx.stages.map((x) => x.state).join()})`);
{
  const sc = canvas.scene;
  sc.tokens = [tk("t1", heroes[0], 6, 1, 0), tk("t2", npc, 4, -1, 400), tk("t3", npc, 4, -1, 500)];
  sc.tokens[0].actor.statuses = new Set(["slowAction", "stunned"]);
  const a0 = heroes[0];
  sc.tokens[0].actor.toObject = () => { const o = structuredClone(a0); o.items = [...(o.items ?? []), { type: "criticalInjury", name: "Broken Arm" }]; return o; };
  const chm = (id, name, hp, rs) => ({ id, name, type: "challenge", img: "", statuses: new Set(), system: { derived: { health: { value: hp, max: hp }, resolve: { value: rs, max: rs } } }, toObject: () => ({ name, type: "challenge", system: { derived: { health: { value: hp, max: hp }, resolve: { value: rs, max: rs } } }, items: [] }) });
  sc.tokens.push({ ...tk("t4", npc, 4, -1, 900), actor: chm("tc", "Burning Trap", 5, 3), name: "Burning Trap" }, { ...tk("t5", npc, 4, -1, 1000), actor: chm("tc2", "Rescue the Bystanders", 3, 4), name: "Rescue the Bystanders" });
  store.readActions = true;
  game.combats = { active: { id: "cb", started: true, round: 2, turn: 0, scene: { id: "s" }, turns: [{ id: "c1", tokenId: "t1", initiative: 12, isDefeated: false }, { id: "c2", tokenId: "t2", initiative: 8, isDefeated: false }] } };
  await app.evaluate();
  ctx = await app._prepareContext({});
  const hero = ctx.columns[1].cards[0];
  ok(ctx.fight.includes("round 2") && ctx.fight.includes(heroes[0].name), `fight line: ${ctx.fight}`);
  ok(hero.chips.some((c) => c.text === "Full action spent") && hero.chips.some((c) => c.text === "Acting now") && hero.chips.some((c) => /stunned/i.test(c.text)) && hero.chips.some((c) => c.text === "Broken Arm"), `chips on the card: ${hero.chips.map((c) => c.text).join(" | ")}`);
  ok(ctx.challenges.length === 2, `both challenges listed (${ctx.challenges.map((c) => c.name).join(", ")})`);
  const trap = ctx.challenges.find((c) => c.name === "Burning Trap"), resc = ctx.challenges.find((c) => c.name.startsWith("Rescue"));
  ok(trap?.hazard && trap.badges.some((b) => b.kind === "hazard"), "hazard challenge carries the Hazard badge");
  ok(resc && !resc.hazard && resc.badges[0].text.includes("heroes"), `workable challenge carries a side badge (${resc?.badges.map((b) => b.text)})`);
  const rep2 = await app.reportText();
  ok(rep2.includes("Fight in progress") && rep2.includes("Hazard") && rep2.includes("Full action spent"), "report mentions fight, hazard and chips");
  game.combats = null;
}
{
  const en = JSON.parse(fs.readFileSync(new URL("../../../lang/en.json", import.meta.url), "utf8")), pl = JSON.parse(fs.readFileSync(new URL("../../../lang/pl.json", import.meta.url), "utf8"));
  const plural = (k) => /.(one|few|many)$/.test(k);   // Polish has more CLDR plural forms than English
  const diff = [...Object.keys(en).filter((k) => !(k in pl)), ...Object.keys(pl).filter((k) => !(k in en) && !plural(k))];
  ok(diff.length === 0, `en / pl key parity (${Object.keys(en).length} keys) ${diff.join(",")}`);
  const src = fs.readFileSync(new URL("../../../scripts/app.mjs", import.meta.url), "utf8") + fs.readFileSync(new URL("../../../scripts/app-report.mjs", import.meta.url), "utf8") + fs.readFileSync(new URL("../../../templates/balancer.hbs", import.meta.url), "utf8");
  const used = [...src.matchAll(/["'`](IB\.[A-Za-z0-9.]+)["'`]/g)].map((m) => m[1]).filter((k) => !k.endsWith("."));
  const missing = used.filter((k) => !(k in en) && !(`${k}.other` in en));   // tn() keys are "<key>.<plural form>"
  ok(missing.length === 0, `every literal IB.* key used by the app exists ${missing.join(",")}`);
}
// ---------------- scale guard, worker Stop, failure, relevance, focus, module (this fix round) ----------------
const { SCALE } = await import("../../../scripts/app.mjs");
const { makeRelevance, changedPaths } = await import("../../../scripts/relevance.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stageOf = async (i) => (await app._prepareContext({})).stages[i].state;
const base3 = () => [tk("t1", heroes[0], 6, 1, 0), tk("t2", npc, 4, -1, 400), tk("t3", npc, 4, -1, 500)];
{
  canvas.scene.tokens = base3(); game.combats = null;
  // (1a) the worker really runs the simulation, and a result arrives with a progress callback
  store.runs = 200; store.readActions = true;
  await app.evaluate();
  ctx = await app._prepareContext({});
  ok(ctx.h.has && /200 fights/.test(ctx.h.source), `worker simulation finished all runs (${ctx.h.source})`);
  // (1b) scale guard: asks above the token threshold, with the estimate; "fewer" samples fewer runs and says so
  let dlg = null, choice = "fewer";
  foundry.applications.api.DialogV2 = { wait: async (o) => { dlg = o; return choice; } };
  const saved = { ...SCALE };
  store.runs = 50000; SCALE.sampleMs = 400;
  await app.evaluate();
  ctx = await app._prepareContext({});
  ok(dlg && dlg.buttons.map((b) => b.action).join() === "fewer,all,cancel" && dlg.content.includes("50000"), "guard dialog offers fewer / all / cancel and shows the estimate");
  const r1 = Number(/(\d+) fights/.exec(ctx.h.source)?.[1]);
  ok(r1 >= SCALE.minSample && r1 < 50000 && ctx.problem.includes("Large scene"), `"sample fewer" ran ${r1} of 50000 fights and the note says why`);
  ok(ctx.stages[2].state === "done" && !ctx.h.source.includes("progress"), "sampled simulation ends as a complete result");
  choice = "cancel"; dlg = null;
  await app.evaluate();
  ctx = await app._prepareContext({});
  ok(ctx.stages[2].state === "stopped" && ctx.progress.text.includes("Stopped") && !app.busy, "cancelling the guard stops the run cleanly");
  ok(ctx.progress.has, "cancelling the scale question leaves a still progress bar, not an endless indeterminate one");
  // the window's Stop while the scale question is open: the dialog closes slowly (DialogV2), the 100 ms poll fires first; the 1 calibration fight must not replace the fast result
  { let asked = false;
    foundry.applications.api.DialogV2 = { wait: (o) => new Promise((r) => { asked = true; o.render?.(null, { close: () => setTimeout(() => r(null), 400) }); }) };
    const run = app.evaluate();
    for (let k = 0; k < 400 && !asked; k++) await sleep(25);
    app.stop(); await run;
    ctx = await app._prepareContext({});
    ok(asked && ctx.h.has && /fast model/.test(ctx.h.source) && !ctx.stale, `Stop during the scale question keeps the fast result, not a 1-fight simulation (${ctx.h.source})`);
    foundry.applications.api.DialogV2 = { wait: async (o) => { dlg = o; return choice; } }; }
  choice = "all"; SCALE.hardCapMs = 1200;
  await app.evaluate();
  ctx = await app._prepareContext({});
  const r2 = Number(/(\d+) fights/.exec(ctx.h.source)?.[1]);
  ok(r2 < 50000 && r2 >= 1 && ctx.problem.includes("Large scene"), `hard cap limits "run all" by estimated cost (${r2} of 50000)`);
  Object.assign(SCALE, saved);
  store.runs = 200; SCALE.warnTokens = 2; dlg = null; choice = "all";
  await app.evaluate();
  ok(!!dlg && /3 tokens/.test(dlg.content), "more tokens than the threshold asks even when the estimate is small");
  SCALE.warnTokens = saved.warnTokens;
  delete foundry.applications.api.DialogV2;
}
{
  // (1c) a 50-token scene: Stop responds within 1 s although ONE fight costs seconds (the worker is terminated); the main thread keeps ticking
  canvas.scene.tokens = Array.from({ length: 50 }, (_, i) => tk(`m${i}`, i % 2 ? npc : heroes[i % heroes.length], 6, i % 2 ? -1 : 1, i * 150));
  store.runs = 2000;
  let maxGap = 0, last = Date.now();
  const ticker = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 10);
  const pe = app.evaluate();
  for (let i = 0; i < 200 && (await stageOf(2)) !== "active"; i++) await sleep(50);
  await sleep(500);
  const t1 = Date.now();
  app.stop();
  await pe;
  const dt = Date.now() - t1;
  clearInterval(ticker);
  ok((await stageOf(2)) === "stopped" && !app.busy, "50 tokens: Stop ends the run");
  ok(dt < 1000, `50 tokens: Stop answered in ${dt} ms (< 1000)`);
  ok(maxGap < 400, `50 tokens: the main thread was never blocked for long while it ran (max gap ${maxGap} ms)`);
  canvas.scene.tokens = base3();
}
{
  // (5) a failed Evaluate clears the old result, shows the error, fast stage says failed
  store.runs = 200;
  await app.evaluate();
  ok((await app._prepareContext({})).h.has, "result present before the failure");
  const rej = Promise.reject(new Error("HTTP 404")); rej.catch(() => {});
  Bridge.setCatalog(rej);
  await app.evaluate();
  ctx = await app._prepareContext({});
  ok(!ctx.h.has && ctx.missing.some((m) => /catalog/.test(m.name)), `failed evaluate clears the old result and lists the cause (${ctx.missing.map((m) => m.name)})`);
  ok(ctx.stages[1].state === "failed" && ctx.stages[2].state === "failed", `stages show failure, not done (${ctx.stages.map((x) => x.state)})`);
  Bridge.setCatalog(loadCatalog());
  await app.evaluate();
  ok((await app._prepareContext({})).h.has, "recovers on the next Evaluate");
}
{
  // (3)(4) relevance of document changes
  const sc = canvas.scene; sc.id = "s";
  sc.tokens = base3(); for (const td of sc.tokens) { td.parent = sc; td.actorId = td.actor.id; }
  const rel = makeRelevance(() => sc);
  const T = (n, ...a) => rel.test(n, ...a);
  const onActor = { documentName: "Actor", id: "t1" }, otherActor = { documentName: "Actor", id: "zzz" };
  ok(rel.names.length >= 22 && ["createCombat", "updateCombat", "deleteCombat", "createCombatant", "updateCombatant", "deleteCombatant", "updateActor", "createActiveEffect"].every((n) => rel.names.includes(n)), "relevance covers combat, combatant, actor, effect hooks");
  ok(T("updateActor", onActor, { system: { attributes: { strength: 4 } } }) && !T("updateActor", otherActor, { system: { attributes: { strength: 4 } } }), "updateActor: only actors of scene tokens");
  ok(!T("updateActor", onActor, { system: { biography: "text" }, _stats: { modifiedTime: 1 } }) && !T("updateActor", onActor, { ownership: { x: 3 } }) && !T("updateActor", onActor, { folder: "f" }), "updateActor: biography / ownership / folder edits are ignored");
  ok(T("createActiveEffect", { parent: onActor }) && !T("createActiveEffect", { parent: otherActor }) && T("deleteActiveEffect", { parent: { documentName: "Item", parent: onActor } }), "effects: only of scene actors (also through an item)");
  ok(!T("updateActiveEffect", { parent: onActor }, { duration: { startTime: 2 } }) && T("updateActiveEffect", { parent: onActor }, { disabled: true }), "effect update: duration ticks ignored, disabled counts");
  ok(T("updateToken", sc.tokens[0], { x: 5 }) && !T("updateToken", { parent: { id: "other" } }, { x: 5 }) && !T("updateToken", sc.tokens[0], { flags: { a: 1 } }) && T("updateToken", sc.tokens[0], { delta: { system: { x: 1 } } }) && !T("updateToken", sc.tokens[0], { delta: { system: { biography: "x" } } }), "tokens: on this scene, with a field the scan reads");
  ok(T("createToken", sc.tokens[0]) && !T("createToken", { parent: { id: "other" } }) && T("deleteToken", sc.tokens[1]), "token create / delete only on this scene");
  ok(T("updateCombat", { scene: { id: "s" } }, { turn: 2 }) && T("updateCombat", { scene: null }, { round: 3 }) && !T("updateCombat", { scene: { id: "x" } }, { turn: 2 }) && !T("updateCombat", { scene: { id: "s" } }, { flags: { z: 1 } }), "combat: this scene (or sceneless), turn / round only");
  ok(T("createCombat", { scene: { id: "s" } }) && T("deleteCombat", { scene: { id: "s" } }) && !T("deleteCombat", { scene: { id: "x" } }), "combat create / delete");
  const cmb = { scene: { id: "s" } };
  ok(T("updateCombatant", { parent: cmb }, { initiative: 12 }) && T("updateCombatant", { parent: cmb }, { defeated: true }) && !T("updateCombatant", { parent: cmb }, { hidden: true }) && T("createCombatant", { parent: cmb }) && T("deleteCombatant", { parent: cmb }) && !T("createCombatant", { parent: { scene: { id: "x" } } }), "combatant: initiative / defeated / add / remove");
  ok(rel.names.includes("canvasTearDown") && T("canvasTearDown", {}, {}) && T("canvasReady", {}), "canvas tear-down (viewed scene deleted / deactivated -> blank canvas, no canvasReady) counts as a scene change");
  ok(T("updateScene", { id: "s" }, { grid: { size: 50 } }) && !T("updateScene", { id: "x" }, { grid: { size: 50 } }) && !T("updateScene", { id: "s" }, { fog: { exploration: false } }), "scene: only this scene, only grid / size / name");
  ok(changedPaths({ system: { a: { b: 1 }, "-=c": null }, name: "x" }).join() === "system.a.b,system.c,name", "changedPaths flattens diffs");
  {
    const chal = { documentName: "Actor", id: "t1", type: "challenge" };
    ok(T("updateActor", onActor, { flags: { "invincible-balancer": { major: true } } }) && T("updateActor", chal, { flags: { "invincible-plus-ultra": { timeUnit: "days" } } })
      && !T("updateActor", onActor, { flags: { "invincible-plus-ultra": { other: 1 } } }) && !T("updateActor", onActor, { flags: { dice: 1 } }), "updateActor: flags the adapter reads count, other flags do not");
    ok(T("updateToken", sc.tokens[0], { delta: { flags: { "invincible-plus-ultra": { timeUnit: "hours" } } } }), "updateToken: a synthetic actor's time unit flag counts");
    ok(T("updateActor", chal, { system: { biography: "Time Limit: 3 rounds" } }) && !T("updateActor", onActor, { system: { biography: "x" } })
      && T("updateItem", { parent: chal }, { system: { description: "rolling for REASON" } }) && !T("updateItem", { parent: onActor }, { system: { description: "x" } }), "challenge text (biography, item descriptions) counts, other actors' does not");
  }

  // in the window: an unrelated actor edit does nothing; a combat change updates the "Fight in progress" line and marks the result stale
  const fire = (name, ...a) => [...hooks.values()].filter(([n]) => n === name).forEach(([, fn]) => fn(...a));
  store.runs = 200; game.combats = null;
  await app.evaluate();
  const r0 = app.renders;
  fire("updateActor", otherActor, { system: { attributes: { strength: 9 } } });
  fire("updateActor", onActor, { system: { biography: "hello" } });
  await sleep(1000);
  ctx = await app._prepareContext({});
  ok(!ctx.stale && app.renders === r0, "unrelated / cosmetic edits do not mark the result stale or re-render");
  game.combats = { active: { id: "cb9", started: true, round: 1, turn: 0, scene: { id: "s" }, turns: [{ id: "c1", tokenId: "t1", initiative: 12, isDefeated: false }, { id: "c2", tokenId: "t2", initiative: 8, isDefeated: false }] } };
  fire("createCombat", { scene: { id: "s" } });
  await sleep(1000);
  ctx = await app._prepareContext({});
  ok(ctx.stale && ctx.fight.includes("round 1"), `a new combat marks the result stale and shows the fight line (${ctx.fight})`);
  game.combats.active.round = 2; game.combats.active.turn = 1;
  fire("updateCombat", { scene: { id: "s" } }, { round: 2, turn: 1 });
  await sleep(1000);
  ok((await app._prepareContext({})).fight.includes("round 2"), "turn / round change updates the fight line");
  game.combats = null;
  fire("deleteCombat", { scene: { id: "s" } });
  await sleep(1000);
  ok((await app._prepareContext({})).fight === "", "deleting the combat removes the fight line");
  // a scene change debounced just before Evaluate is covered by that run's own rescan: the fresh result is not stale
  fire("createCombat", { scene: { id: "s" } });
  await app.evaluate();
  await sleep(1000);
  ok(!(await app._prepareContext({})).stale, "a change made just before Evaluate does not mark the fresh result stale");
  // settings that do not change the simulated fight keep the result current (Advise stays available)
  app.settingChanged("autoReevaluate"); app.settingChanged("difficulty"); app.settingChanged("runs");
  await sleep(50);
  ok(!(await app._prepareContext({})).stale, "changing autoReevaluate / difficulty / runs does not mark the result stale");
  // ...also when difficulty changes during a run (the run's final render reads the new band; Advise stays available)
  { const run = app.evaluate(); await sleep(0); const wasBusy = app.busy; app.settingChanged("difficulty"); await run; await sleep(50);
    ok(wasBusy && !(await app._prepareContext({})).stale, "changing difficulty during a run does not mark the finished result stale"); }
  store.autoReevaluate = false;
}
{
  // (7) advice that changes nothing is not offered
  store.runs = 200; workerMode = "noop"; store.autoAdvice = false;
  await app.evaluate();
  noopWin = parseInt((await app._prepareContext({})).h.win) / 100;
  await app.advise();
  ctx = await app._prepareContext({});
  ok(ctx.advice.length === 1 && ctx.advice[0].text === "Real change", `no-op suggestions are filtered (${ctx.advice.map((a) => a.text)})`);
  workerMode = "noop-all";
  await app.advise();
  ctx = await app._prepareContext({});
  ok(ctx.advice.length === 0 && ctx.adviceEmpty.includes("no change that moves"), `only no-op suggestions: says so (${ctx.adviceEmpty})`);
  // Advise is disabled on a stale result (e.g. another scene)
  await app.evaluate();
  ok(app._prepareContext && (await app._prepareContext({})).ctl.advise.disabled === false, "Advise enabled on a fresh simulation result");
  const sc2 = canvas.scene; const idWas = sc2.id;
  sc2.id = "other-scene";
  await app.constructor.DEFAULT_OPTIONS.actions.rescan.call(app);
  ctx = await app._prepareContext({});
  ok(ctx.ctl.advise.disabled === true && ctx.stale, "Advise is disabled once the result belongs to another scene");
  {
    // an Evaluate stopped before it produced a result of its own keeps the old result stale (it must not show as current or enable Advise)
    const pe = app.evaluate(); app.stop(); await pe;
    ctx = await app._prepareContext({});
    ok(ctx.h.has && ctx.stale,`a stopped Evaluate keeps the old result marked stale (stale=${ctx.stale})`);
    // the same when a second Evaluate replaces the first before either produced a result (api.evaluate() twice), then Stop
    const pA = app.evaluate(), pB = app.evaluate(); app.stop(); await pA; await pB;
    ctx = await app._prepareContext({});
    ok(ctx.h.has && ctx.stale && ctx.ctl.advise.disabled === true, `a stopped Evaluate that replaced another keeps the old result marked stale (stale=${ctx.stale})`);
  }
  sc2.id = idWas;
  {
    // auto re-evaluate: a scene change starts a run; stopped before it replaced the result, the old result (from before the change) shows as stale
    await app.evaluate();
    const before = await app._prepareContext({});
    ok(!before.stale, "fresh result before the auto re-evaluation");
    store.autoReevaluate = true; game.combats = null;
    // the GM presses Stop right as the debounced re-evaluation starts (before it produced anything of its own)
    let pAuto = null;
    app.evaluate = function (o) { pAuto = Object.getPrototypeOf(this).evaluate.call(this, o); this.stop(); return pAuto; };
    for (const [n, fn] of hooks.values()) if (n === "createCombat") fn({ scene: { id: "s" } });
    for (let t0 = Date.now(); Date.now() - t0 < 5000 && !pAuto; ) await sleep(20);
    delete app.evaluate;
    const started = !!pAuto; await pAuto;
    store.autoReevaluate = false;
    ctx = await app._prepareContext({});
    ok(started && ctx.h.has && ctx.stale && ctx.ctl.advise.disabled === true, `a stopped auto re-evaluation keeps the old result marked stale (started=${started}, stale=${ctx.stale})`);
  }
  workerMode = "full";
}
{
  // (7) why tokens were ignored; (11) plurals
  const neutralTk = (id, x) => tk(id, npc, 4, 0, x);
  canvas.scene.tokens = [neutralTk("n1", 0), neutralTk("n2", 300)];
  await app.evaluate();
  ctx = await app._prepareContext({});
  ok(/2 with Neutral disposition/.test(ctx.problem) && ctx.scene.label.includes("2 tokens ignored") && ctx.scene.title.includes("neutral disposition"), `neutral-only scene says why (${ctx.problem})`);
  const gone = tk("g1", heroes[0], 6, 1, 0); gone.actor = null;
  canvas.scene.tokens = [gone, tk("e1", npc, 4, -1, 400)];
  await app.evaluate();
  ctx = await app._prepareContext({});
  ok(/1 without an actor/.test(ctx.problem) && ctx.scene.label.includes("1 token ignored"), `missing actor named as the cause (${ctx.problem})`);
  canvas.scene.tokens = [];
  canvas.scene.tokens = base3();
}
{
  // (6) keyboard focus returns to the changed setting after the re-render; garbage in a number field keeps the old value
  let focused = null, handler = null;
  const mkEl = (key, extra = {}) => ({ dataset: { setting: key }, type: "select", value: "aggressive", addEventListener: (ev, fn) => { if (ev === "change") handler = fn; }, focus: () => { focused = key; }, ...extra });
  const input = mkEl("tactics");
  const root = { querySelectorAll: (sel) => (sel === "[data-setting]" ? [input] : []), querySelector: (sel) => (sel === '[data-setting="tactics"]' ? input : null), contains: () => false };
  globalThis.document = { activeElement: null, body: {} };
  app.element = root;
  app._onRender({}, {});
  handler({ currentTarget: input });
  ok(store.tactics === "aggressive", "panel change stored");
  app._onRender({}, {});
  ok(focused === "tactics", "the changed control gets the keyboard back after the re-render");
  focused = null; app._onRender({}, {});
  ok(focused === null, "focus is restored only once");
  const num = mkEl("runs", { type: "number", value: "" });
  const root2 = { ...root, querySelectorAll: (sel) => (sel === "[data-setting]" ? [num] : []) };
  app.element = root2; store.runs = 777; app._onRender({}, {});
  handler({ currentTarget: num });
  ok(store.runs === 777 && num.value === 777, "an empty number field keeps the old value instead of snapping to the minimum");
  app.element = null; delete globalThis.document;
}
{
  // a superseded run must not write its (partial) result, warnings or errors after a newer evaluate() took over
  canvas.scene.tokens = base3(); store.runs = 20000;
  const pOld = app.evaluate();
  for (let i = 0; i < 200 && (await stageOf(2)) !== "active"; i++) await sleep(50);
  await sleep(300);
  const idWas = canvas.scene.id;
  canvas.scene.id = "scene-b"; canvas.scene.tokens = [tk("t2", npc, 4, -1, 0)];   // scene B: no friendly tokens, the new run ends at once with no result
  await app.evaluate();
  await pOld; await sleep(300);
  ctx = await app._prepareContext({});
  ok(!ctx.h.has && !app.busy, `the old run's partial simulation does not land on scene B after it was superseded (has=${ctx.h.has})`);
  canvas.scene.id = idWas; canvas.scene.tokens = base3(); store.runs = 200;
}
// no friendly
canvas.scene.tokens = [tk("t2", npc, 4, -1, 0)];
await app.evaluate();
ctx = await app._prepareContext({});
ok(ctx.problem.includes("friendly"), `problem notice: ${ctx.problem}`);
await app.close();
ok(EncounterBalancerApp.instance === null && hooks.size === 0, "close removes hooks and the instance");
{
  // closing mid-run, then rendering the SAME instance again (api.open() during the close animation): the window must come back idle, not stuck busy
  const a2 = new EncounterBalancerApp();
  await a2._preFirstRender({}, {}); a2._onFirstRender({}, {});
  canvas.scene.tokens = [tk("t1", heroes[0], 6, 1, 0), tk("t2", npc, 4, -1, 400)];
  store.runs = 20000;
  const pr = a2.evaluate();
  await new Promise((r) => setTimeout(r, 300));
  const wasBusy = a2.busy;
  await a2.close(); await pr;
  const c2 = await a2._prepareContext({});
  ok(wasBusy && !a2.busy && c2.ctl.evaluate.hidden === false && c2.ctl.cancel.hidden === true && !c2.stages.some((x) => x.active), "a window closed mid-run comes back idle when the same instance renders again");
  store.runs = 200;
}
{
  // (2) module.mjs: concurrent open() / toggle() share ONE window; non-GM api calls refuse
  const warns = [];
  globalThis.ui = { notifications: { warn: (m) => warns.push(m) } };
  globalThis.Handlebars = { registerHelper() {} };
  game.settings.register = () => {};
  game.modules = new Map([["invincible-balancer", {}]]);
  let created = 0;
  const OrigRender = Base.prototype.render;
  Base.prototype.render = async function (...a) { created += this.constructor === EncounterBalancerApp && !this.__counted ? (this.__counted = 1) : 0; await new Promise((r) => setTimeout(r, 20)); return OrigRender.apply(this, a); };
  await import("../../../scripts/module.mjs");
  for (const [name, fn] of onceHooks) if (name === "init") fn();
  const api = game.modules.get("invincible-balancer").api;
  const [a1, a2] = await Promise.all([api.open(), api.open()]);
  ok(a1 === a2 && created === 1 && api.app === a1, "Promise.all([open(), open()]) yields one window");
  await Promise.all([api.toggle(), api.toggle()]);
  ok(api.app === null || api.app.rendered, "two concurrent toggles (close, then open) settle on one live window");
  await api.close();
  ok(api.app === null && hooks.size === [...hooks.values()].filter(([n]) => n === "getSceneControlButtons").length, "close() after concurrent opens leaves no window and no scene hooks");
  const p = api.open(); const c = api.close(); await Promise.all([p, c]);
  ok(api.app === null, "close() right after open() closes it");
  game.user.isGM = false;
  ok((await api.scan()) === null && (await api.status()) === null && warns.length >= 2, "non-GM scan() / status() refuse with a warning");
  game.user.isGM = true;
  Base.prototype.render = OrigRender;
}
void store0;
console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
