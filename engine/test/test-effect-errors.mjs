/* A model hook that throws is swallowed by the engine ("counted without it"), so the window has to SAY so: the error counts must survive the chunked
   merge (worker and main-thread paths both use mergeSims) and end up in a line of the window. Run: node engine/test/test-effect-errors.mjs */
import { ok, eq, done } from "./testkit.mjs";
import * as Bridge from "../../scripts/engine-bridge.mjs";
import { effectNote } from "../../scripts/results.mjs";
import { registerAll } from "../effects/index.mjs";
import { getModel } from "../effects/registry.mjs";

registerAll();
globalThis.MessageChannel ??= (await import("node:worker_threads")).MessageChannel;
getModel("talent", "Durable").prepare = () => { throw new Error("boom"); };
Bridge.setCatalog({ powers: [], talents: [{ name: "Durable" }], drawbacks: [], gear: [], boosts: [], limits: [] });

const attributes = Object.fromEntries(["fighting", "agility", "strength", "reason", "intuition", "presence"].map((a) => [a, { value: 3 }]));
const item = (key, side, items = []) => ({ key, tokenId: key, name: key, kind: "npc", side, zone: "A", alt: 0, actorData: { name: key, type: "npc", items, effects: [], system: { attributes } } });
const items = [item("h", "friendly", [{ _id: "t", type: "talent", name: "Durable", system: {}, effects: [] }]), item("e", "enemy")];
const scan = { zones: [{ id: "A" }], borders: [], combat: null };

const res = await Bridge.simulateChunked(scan, items, {}, { runs: 6, seed: 3, chunk: 2 });
eq(res.runs, 6, "all runs simulated");
eq(res.errorRuns, 6, "errorRuns survives the chunk merge");
eq(Object.values(res.errors ?? {}).join(), "6", "error counts survive the chunk merge");
const note = effectNote(res);
ok(note.includes("IB.Warn.effects") || note.includes("Durable"), `the window gets a line about the failed effect (${JSON.stringify(note)})`);
eq(effectNote({ runs: 5, errors: {} }), "", "no line without errors");
done("test-effect-errors");
