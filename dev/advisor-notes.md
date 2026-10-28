# Advisor (engine/advisor.mjs, scripts/advisor-worker.mjs, advise part of scripts/engine-bridge.mjs)

Signature and return shape: `engine/CONTRACT.md`, section "Advise". Test: `node engine/test-advisor.mjs` (~35 s, includes the report tests and generous-budget runs).

## Speed work (before -> after, 5-fighter fixtures of test-advisor.mjs, this PC)
| encounter / mode | before | after |
|---|---|---|
| easy -> balanced | 7.1 s (16 confirmations x 400 runs + 600 baseline) | 2.4-3.1 s |
| hard -> balanced | 8.0 s | 1.7-2.3 s |
| challenge -> hard | 4.3 s | 1.6-1.8 s |
Quality sweep (3 encounters x 3 modes, independent 1500-run check, other seed): every shown in-band suggestion lands inside the band +-5pp (top ones within ~3pp).

What changed:
- Budget: `budgetMs` (default 6000). Checked between simulation batches (50 runs, ~50 ms). Out of budget -> `partial: true` and the best so far; the baseline may use 40% of the budget (min 120 runs), one candidate is always confirmed, the final top-up may use +15%.
- Sequential sampling (`Acc`, `sample`): a candidate stops as soon as its confidence interval (z 2.2) lies inside the band ("in") or clearly outside it by a 2pp margin ("out"), min 100 runs, max `simRuns`. Baseline: z 2.5, min 120, max 500.
- Pruning: one candidate per knob (type + target) first, then a second per knob; model scores more than 0.2 worse than the best are dropped (after 3 are chosen); a step ends as soon as 3 candidates (or 1 of 4) are confirmed in band. Repeated edit sets are cached (`cached` in stats).
- Refinement: only the shown in-band suggestions are topped up to `simRuns` runs (2x when within 5pp of the band edge); a top-up can move a suggestion out of the band.
- Saturated win rate (0% / 100%, a challenge fight often): the model's win rate does not move, so the continuous "ease" (model Health margin minus challenge pressure) breaks ties and counts as progress. Without it the challenge fixture wandered for 4 steps.
- Rough model: the beam still trusts the model only for ranking; the simulator decides.

## Live state
`options` is merged into `input.options`, so `simulate` (createState) and `rateEncounter` see `startMidRound`. Edits keep per-combatant live state; `addFighter` copies are reset (no `startTurn`, `statuses`, `crits`, `flags.sceneActions/ko/fled/dying`, full Health and Resolve). Dead / ko / fled enemies are not edited. `removeFighter` leaves its entry in `startMidRound.order`; the engine skips ids that are not in the fight.
Use `applyDescriptors(input, edits, options)` to rebuild an edited encounter with the same live state. Note: a copy added mid-round draws a card and acts after the current entry (engine `midOrder`), as a late arrival would.

## Bridge / worker
`advisor-worker.mjs` takes `options` and `budgetMs` in `args`, posts `{ id, progress }` while working and `{ id, ok, result }` at the end (result has `partial`, `elapsedMs`). `engine-bridge.advise(scan, items, settings, { shouldStop, onProgress, budgetMs })` still returns the suggestion array; the array carries non-enumerable `.partial`, `.elapsedMs`, `.baseline`. `settings.adviceBudgetMs` overrides the default budget. `app.mjs` does not use progress / partial yet (UI owner).

## Several challenges (2026-10-27)
`advise({ input })` takes `input.challenges[]` (what `createState({ challenges })` takes: each with `side`, `hazardOnly`, `required`, CR, time limit) next to the old single `input.challenge`; `challenges` wins when present (the engine's rule), `input.challenge` is kept pointing at the first workable one (`syncChallenge`).
`prepare()` gives every challenge the id the engine would give it (`__challenge`, `__challenge2` ... or the id it has) so that descriptors can name one and keep naming it when another is added or removed.
- Edit descriptors for a challenge: `{ type: "timeLimit" | "cr" | "addChallenge" | "removeChallenge", challenge: <id>, by }` (the `challenge` field is new and is only present on these; a descriptor WITHOUT it still means the first workable challenge, so old descriptors apply unchanged).
  `addChallenge` adds `by` fresh copies (ids `<id>+`, `<id>+2`; CR and time reset, not edited again, at most 4 workable challenges), `removeChallenge` drops it (offered only when something else still decides the fight). Hazard-only, solved and failed challenges are not edited.
  Edits of an enemy-side challenge work in the model's direction automatically (raising the CR of the enemies' ritual makes the fight easier for the heroes); the text says "(enemy side)" / "przeciwnika", and with more than one challenge the text names it («Name»).
- Ranges: time limit +-1..5 (was +-3: a fight whose challenge needs both knobs at once, 3 heroes / CR 3 / 6 rounds, could not reach the hard band in 4 steps at 5-7 s; now one step, 0.4-0.7 s), CR +-1..8.
- Bisection: a numeric knob (minions, Health, time limit, CR) is also bisected against the point the step STARTS from (by = 0 counts as the anchor on its own side of the band), not only between two confirmed edits that straddle the band. A knob that only overshoots (e.g. one more copy of a challenge took 82% to 42%, a further -3 rounds to 21%) now gets its in-between value simulated.
- `ease` (saturated win rates): `model.pressure` (sum of the goals' pressure minus the enemy challenges') replaces the lead challenge's pressure.
- Quality sweep (4 encounters x 3 modes; easy, hard, a single-challenge fixture, the 4-challenge fixture with an enemy ritual and a hazard; every shown in-band suggestion re-simulated with 1500 runs and another seed): 17 shown in-band suggestions, all 17 land inside the band +-5pp (worst miss 0.0pp beyond the band edge, e.g. 34% -> 29% against 25-40%); no in-band suggestion is shown only when the baseline is already in the band.
  Advisor time over the 12 runs: mean 1.65 s, max 4.2 s (easy encounter -> hard band). Multi-challenge fixture: 0.5-1.9 s.
- Bridge: nothing has to change. `scripts/advisor-worker.mjs` already passes `{ challenge, challenges }` (made with makeChallenge, `challenge` is the same object as `challenges[0]`) and the suggestions' `edits` are applied with `applyDescriptors(input, edits, options)`. If the UI lists edits by `e.id` to find a token, note that challenge edits have NO `id` and carry `challenge` instead (and the `text` is complete, so it can just be shown).
  For the fast model the bridge's `challenge` field alone is enough for a single challenge; to rate several at once pass `challenges` too (the model ignores `challenge` then). Model challenge entries carry `p` (the field results.mjs reads): pDone for a goal, 1 - pDone for an enemy-side challenge.
