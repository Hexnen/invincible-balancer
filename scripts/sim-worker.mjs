/* Web worker: the fast model and the Monte Carlo off the main thread (a fight costs ~10 s with 100 tokens and the engine is synchronous).
   One worker serves one evaluation. Messages in (every one carries an `id`, every reply echoes it):
     { op: "init", args: { zones: [{ id }], borders: [{ a, b }], combatants, options (live state | null), challenges: [definition] (lead first), tactics: policy preset } } -> { ok: true }
     { op: "fast" }                  -> { ok: true, result: <model.rateEncounter result> }
     { op: "sim", runs, seed }       -> ONE calibration fight first, then { calib: { ms, done: 1, merged } } and the worker waits for "go" (the window may lower `runs`)
     { op: "go", runs }              -> slices of ~SLICE_MS ms (adaptive, never below 1 fight), each followed by { progress: { done, total, merged } }; then { ok: true, result: merged }
   Failures come back as { ok: false, error }. Stop = the main thread terminates the worker, so the loop needs no cancel check. */
import { mergeSims } from "./results.mjs";

const SLICE_MS = 120;
const now = () => (globalThis.performance?.now ? performance.now() : Date.now());
const clone = (o) => { try { return structuredClone(o); } catch { return JSON.parse(JSON.stringify(o)); } };
const plain = (o) => JSON.parse(JSON.stringify(o));
const post = (m) => self.postMessage(m);

let ctx = null, job = null;

async function setup(args) {
  const [sim, zones, ch, fx, tc, md, ad] = await Promise.all([
    import("../engine/sim.mjs"), import("../engine/zones.mjs"), import("../engine/challenge.mjs"), import("../engine/effects/index.mjs"),
    import("../engine/tactics.mjs").catch(() => null), import("../engine/model.mjs"), import("../engine/adapter.mjs")
  ]);
  fx.registerAll();
  ad.ensureAdapterModel();   // the "__adapter" gear model (current Health / Resolve, slugfest dice) lives in this realm's registry too, not only on the main thread
  const rate = ["rateEncounter", "evaluate", "rate", "fastRate"].map((n) => md[n]).find((f) => typeof f === "function");
  const list = Array.isArray(args.challenges) ? args.challenges : [];
  const mkChallenge = () => {
    if (!list.length) return { challenge: null, challenges: [] };
    const all = list.map((d) => ch.makeChallenge(clone(d)));
    return { challenge: all.find((c) => !c.hazardOnly) ?? null, challenges: all };
  };
  const mkMap = () => zones.makeMap(args.zones.map((z) => ({ id: z.id, terrain: "street" })), args.borders ?? []);
  const policy = tc?.makePolicy ? tc.makePolicy(args.tactics ?? {}) : null;
  const build = () => ({ map: mkMap(), combatants: clone(args.combatants), ...mkChallenge(), ...(args.options ? { options: clone(args.options) } : {}) });
  ctx = { simulate: sim.simulate, rate, build, mkMap, mkChallenge, policy, args };
}

const seedOf = (base, chunk) => (base + Math.imul(chunk, 0x9E3779B1)) >>> 0;

self.onmessage = async (ev) => {
  const { id, op } = ev.data;
  try {
    if (op === "init") { await setup(ev.data.args); post({ id, ok: true, result: true }); return; }
    if (!ctx) throw new Error("worker not initialised");
    if (op === "fast") {
      if (!ctx.rate) throw new Error("fast model missing");
      const raw = ctx.rate({ map: ctx.mkMap(), combatants: clone(ctx.args.combatants), ...ctx.mkChallenge(), ...(ctx.args.options ? { options: clone(ctx.args.options) } : {}) });
      post({ id, ok: true, result: plain(raw) });
      return;
    }
    if (op === "sim") {
      const total = Math.max(1, Math.round(ev.data.runs)), seed = (ev.data.seed ?? 1) >>> 0;
      const t0 = now();
      const merged = ctx.simulate({ build: ctx.build, runs: 1, seed: seedOf(seed, 0), policy: ctx.policy });
      const ms = Math.max(0.01, now() - t0);
      job = { id, seed, total, done: 1, chunk: 1, merged, ms };
      if (total <= 1) { post({ id, ok: true, result: merged }); job = null; return; }
      post({ id, calib: { ms, done: 1, merged } });
      return;
    }
    if (op === "go") {
      if (!job || job.id !== id) throw new Error("no calibrated job");
      job.total = Math.max(job.done, Math.min(job.total, Math.round(ev.data.runs)));
      let perFight = job.ms;
      while (job.done < job.total) {
        const n = Math.max(1, Math.min(job.total - job.done, 400, Math.round(SLICE_MS / Math.max(0.01, perFight))));
        const t0 = now();
        const r = ctx.simulate({ build: ctx.build, runs: n, seed: seedOf(job.seed, job.chunk), policy: ctx.policy });
        job.merged = mergeSims(job.merged, r);
        job.done += n; job.chunk++;
        perFight = Math.max(0.01, (now() - t0) / n);
        if (job.done < job.total) post({ id, progress: { done: job.done, total: job.total, merged: job.merged } });
      }
      const out = job.merged; job = null;
      post({ id, ok: true, result: out });
    }
  } catch (e) {
    post({ id, ok: false, error: String(e?.message ?? e), stack: e?.stack ? String(e.stack) : null });   // the message is shown in the window, the stack only goes to the console
  }
};
