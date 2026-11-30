/* Lifecycle helpers in the shape of S10 `scope` / `latestOnly` (dev-shared/sync-primitives.md §4), cleanup C6:
   the app's hook bag and run counter live behind these two, so the later moinen-sync migration swaps this file.
   Semantics are exactly those of the hand-written #hooks array and #runId counter they replace. */

/** Hook bag: `on(name, fn)` = Hooks.on (returns the id); `dispose()` unhooks everything registered so far. */
export function scope() {
  const hooks = [];
  return {
    on(name, fn) { const id = Hooks.on(name, fn); hooks.push([name, id]); return id; },
    dispose() { for (const [name, id] of hooks.splice(0)) Hooks.off(name, id); },
  };
}

/** Superseded-result guard: `const t = latest.begin(); ... if (!latest.is(t)) return;` — every begin() invalidates older tokens. */
export function latestOnly() {
  let n = 0;
  return { begin: () => ++n, is: (token) => token === n };
}
