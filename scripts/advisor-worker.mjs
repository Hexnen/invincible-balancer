/* Web worker: runs engine/advisor.mjs off the main thread (the advisor is synchronous and CPU bound, which would freeze Foundry).
   In:  { id, args: { zones: [{ id }], borders: [{ a, b }], combatants, challenge (definition | null), options (live state: { startMidRound } | null), band, simRuns, baselineRuns, budgetMs, tactics (policy preset, the same one the Evaluate sim plays) } }
   Out: { id, progress: { phase, step, steps, elapsedMs, budgetMs, simulated, found, win?, inBand?, partial?, final?, suggestions?: [{ key, rank, text: {pl,en}, reason: {pl,en}, after, inBand, edits, provisional }] } }   (any number, while the advisor works; forwarded as they are)
        { id, ok: true, result: { baseline, band, suggestions, partial, elapsedMs, stats } } | { id, ok: false, error } */
self.onmessage = async (ev) => {
  const { id, args } = ev.data;
  try {
    const { advise } = await import("../engine/advisor.mjs");
    const { makeMap } = await import("../engine/zones.mjs");
    const { makeChallenge } = await import("../engine/challenge.mjs");
    (await import("../engine/adapter.mjs")).ensureAdapterModel();   // the "__adapter" gear model (current Health / Resolve) must exist in this worker's registry too
    const map = makeMap(args.zones.map((z) => ({ id: z.id, terrain: "street" })), args.borders);
    // several challenges: the lead one (`challenge`, the only one the advisor edits) is the same object as the first entry of `challenges`
    const list = Array.isArray(args.challenges) && args.challenges.length ? args.challenges.map((d) => makeChallenge(d)) : null;
    const challenge = args.challenge ? (list?.find((c) => c.name === args.challenge.name && c.cr === args.challenge.cr) ?? makeChallenge(args.challenge)) : null;
    const result = advise({
      input: { map, combatants: args.combatants, challenge, ...(list ? { challenges: list } : {}), ...(args.tactics ? { policy: args.tactics } : {}) }, options: args.options ?? null, band: args.band, simRuns: args.simRuns, baselineRuns: args.baselineRuns,
      ...(args.budgetMs != null ? { budgetMs: args.budgetMs } : {}),
      onProgress: (p) => { try { self.postMessage({ id, progress: p }); } catch { /* progress is best effort */ } },
    });
    self.postMessage({ id, ok: true, result: JSON.parse(JSON.stringify(result)) });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e), stack: e?.stack ? String(e.stack) : null });   // message for the window, stack for the console
  }
};
