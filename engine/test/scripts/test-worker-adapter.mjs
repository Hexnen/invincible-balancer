/* The "__adapter" gear model (current Health / Resolve of a damaged token) must be registered inside the sim and advisor workers too:
   each worker loads its own copy of the engine, and before the fix only the main thread (actorToCombatant) registered it.
   Runs the REAL worker scripts inside Node worker_threads with the browser's `self` API. Run: node engine/test/scripts/test-worker-adapter.mjs */
import { Worker } from "node:worker_threads";
import { ok, done } from "../testkit.mjs";
import { actorToCombatant, makeCatalogIndex } from "../../adapter.mjs";
import { loadHeroes, loadNpcs, loadCatalog } from "../corpus.mjs";

const index = makeCatalogIndex(loadCatalog());
const heroes = loadHeroes(), npcs = loadNpcs();
const hurt = structuredClone(heroes.find((a) => a.name === "Omni-Man"));
hurt.system.derived.health.value = 5;
const hero = actorToCombatant(hurt, { index, side: "friendly", zone: "A", id: "om", state: "current" });
const foe = actorToCombatant(npcs.find((a) => a.type === "npc"), { index, side: "enemy", zone: "A", id: "n1", state: "current" });
const combatants = JSON.parse(JSON.stringify([hero, foe]));

/* a worker realm that loads `script`, sends it `msg`, then reports whether its own registry knows "__adapter" (plus the replies it got) */
function probe(script, msgs) {
  const code = `
    const { parentPort, workerData } = require("node:worker_threads");
    (async () => {
      const replies = [];
      globalThis.self = { postMessage: (m) => replies.push(m) };
      await import(workerData.script);
      for (const m of workerData.msgs) { await globalThis.self.onmessage({ data: m }); }
      const reg = await import(workerData.registry);
      parentPort.postMessage({ has: !!reg.getModel("gear", "__adapter"), replies: JSON.parse(JSON.stringify(replies)) });
    })().catch((e) => parentPort.postMessage({ error: String(e?.stack ?? e) }));`;
  const w = new Worker(code, { eval: true, workerData: { script: new URL(script, import.meta.url).href, registry: new URL("../../effects/registry.mjs", import.meta.url).href, msgs } });
  return new Promise((res, rej) => { w.once("message", (m) => { w.terminate(); res(m); }); w.once("error", rej); });
}

{
  const r = await probe("../../../scripts/sim-worker.mjs", [
    { id: 1, op: "init", args: { zones: [{ id: "A" }], borders: [], combatants, options: null, challenges: [], tactics: {} } },
    { id: 2, op: "sim", runs: 1, seed: 7 },
  ]);
  ok(!r.error, `sim worker ran (${r.error ?? ""})`);
  ok(r.has, "sim worker: the __adapter gear model is registered in the worker's own registry");
  const res = r.replies?.find((m) => m.id === 2)?.result;
  ok(res && !(res.missing ?? []).includes("gear:__adapter"), `sim worker: gear:__adapter is not reported missing (${JSON.stringify(res?.missing ?? null)})`);
}
{
  const r = await probe("../../../scripts/advisor-worker.mjs", [{ id: 1, args: { zones: [{ id: "A" }], borders: [], combatants, challenge: null, options: null, band: null, simRuns: 4, baselineRuns: 4, budgetMs: 200 } }]);
  ok(!r.error, `advisor worker ran (${r.error ?? ""})`);
  ok(r.has, "advisor worker: the __adapter gear model is registered in the worker's own registry");
}
done("test-worker-adapter");
