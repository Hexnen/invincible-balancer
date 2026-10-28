# Balancer UI notes

Files: `scripts/module.mjs` (init: settings, `ibt` helper, `api`; `getSceneControlButtons`: tool `invincibleBalancer` in the Tokens group, GM only, toggles the window),
`scripts/app.mjs` (EncounterBalancerApp), `scripts/scene-scan.mjs` (pure scan), `scripts/engine-bridge.mjs` (only importer of `engine/`), `scripts/results.mjs`
(merge / normalise / headline, pure), `scripts/settings.mjs`, `scripts/lang.mjs`, `templates/balancer.hbs`, `styles/balancer.css`, `lang/{en,pl}.json`.
Tests: `node scripts/test-scan.mjs` (pure + real engine through the bridge), `node scripts/test-app.mjs` (window class on stubbed Foundry globals).

API: `game.modules.get("invincible-balancer").api` = `{ open, close, toggle, app, scan(), evaluate(), status() }`.

Scan decisions
- Side from `TokenDocument.disposition`: FRIENDLY -> friendly, HOSTILE -> enemy, NEUTRAL / SECRET -> setting `neutral` (ignore | friendly | enemy).
- Actor types: superhero, npc, minions, vehicle -> fighters; challenge -> challenge (Health = CR, Resolve = time limit, from `system.derived`). Others skipped.
- `actor.toObject()` is source data, so `system.derived` (prepared, CURRENT Health / Resolve) is copied onto it. Unlinked tokens use `token.actor` (synthetic).
- Used actions: actor statuses `fastAction`, `slowAction`, `action1..9` -> `item.state` and, after conversion, `combatant.flags.sceneActions` (adapter and engine do not read them yet).
- Zones: regions named `zone:<name>` (setting zoneSource auto) else single-linkage clustering of token centres within `zoneRadius` squares (chains join). Tokens outside every
  region are clustered among themselves. Borders = minimum spanning tree over the smallest member gap + every pair with a gap <= 2 * radius.
- Altitude: elevation <= 0 ground; < 10 squares up elevated; else sky (heuristic, no setting).

Evaluate flow: rescan -> fast model (`model.rateEncounter`, instant) -> Monte Carlo in ~40 ms slices (`MessageChannel` yield, merged with `mergeSims`, headline patched in place,
Stop keeps the partial result) -> advisor (`advisor.advise|suggest|recommend`, optional). Missing engine pieces are listed in the window and never throw.
Advisor input: `({ combatants, challenges, map, scan, items }, { sim, fast, target: { low, high }, tactics, minions, runs })`; output: array (or `{suggestions}`) of strings or
`{ rank, text | key+params, winAfter | after.winRate, kind }`.

Settings (all client scope): runs, zoneSource, zoneRadius, tactics (balanced / aggressive / cautious -> `makePolicy` overrides in the bridge), minions (book | system -> adapter
`minionRule`), neutral, includeHidden, readActions, difficulty (band of hero win chance: easy 85-97, standard 65-85, hard 45-65, deadly 20-45), autoReevaluate (default off).

Accessibility: meter has `role="meter"` + aria-valuetext, progress is a `<progress>` with label, status text in a visually hidden live region (final result only, not per
slice), native buttons / inputs / details, focus ring, colour never the only cue (side names, MVP / Weakest badges as text), container queries for narrow widths, reduced motion.

Web worker: only the advisor runs in one (`scripts/advisor-worker.mjs`, module worker built by `engine-bridge.advise`; it takes 10-40 s and is synchronous). The Monte Carlo is still chunked on the main thread. Stop terminates the worker.
Advisor call (real signature): `advise({ input: { map, combatants, challenge }, band: [lo, hi], simRuns, baselineRuns })` -> `{ baseline, suggestions: [{ text: {pl,en}, reason: {pl,en}, after: { sim }, inBand, edits }] }`; the bridge picks the language.
Not done on purpose: Apply buttons for advice.
Gotcha: ApplicationV2 runs `_prepareContext` BEFORE `_preFirstRender`, so the first scan is done in `_prepareContext`.

## v2 (staged progress, advice on demand, live fight, report)
- Evaluate = scan -> fast model -> simulation; advice only on demand (Advise button, "Keep searching") or after Evaluate when `autoAdvice` is on. Stage strip `data-stage` + `<progress>`; everything during a run is patched in place (`#stage`, `#setProg`, `#syncControls`, `#patch`, `#patchAdviceLive`), one render in `#finish`. Buttons are always in the DOM and toggled via `data-ctl` hidden/disabled (focus moves to Stop on start, back on finish).
- Advisor progress `{phase, step, steps, elapsedMs, budgetMs, simulated, found, win?, inBand?}` -> label + "best so far" line; a 250 ms local clock fills the gaps. `partial` -> badge + Keep searching (budget x2, max 60 s). Settings `adviceBudgetMs` (2000-60000), `autoAdvice`.
- Cards show chips from `item.live` / `item.state` / injury items; `scan.combat` -> fight line; challenges list with side/hazard badges from `Bridge.challengeDefs`.
- `reportText()` / `copyReport()` build a plain-text report in the current language (needs user activation for the clipboard).

## v3 (worker simulation, scale guard, scene observation)
- `scripts/sim-worker.mjs` + `engine-bridge.createRunner(scan, items, settings, { shouldStop })` -> `{ fast(), sim({ runs, onProgress, onCalibrated }), dispose(), warnings }`. The window only uses the runner (`simulateChunked` is the no-Worker fallback and test API). Protocol documented in sim-worker.mjs header.
- Scale guard: `SCALE` exported from app.mjs (tests mutate it); dialog through `foundry.applications.api.DialogV2.wait` (closed by Stop); without DialogV2 (tests) it picks "sample fewer".
- `scripts/relevance.mjs`: which hook calls matter; `app.mjs` registers one Hooks.on per name and only schedules the 700 ms debounce when `relevance.test(name, ...args)` is true.
- Stage state `failed` (red); progress text "Failed."; `#clearResult()` unless the run already produced a result.
- Plurals: `tn(key, n, data)` in lang.mjs picks `<key>.<one|few|many|other>`; pl has all four, en one/other.
- Test helper `scripts/test-worker-shim.mjs` runs the worker in a Node worker_thread.
