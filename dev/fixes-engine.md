# Fixes after the engine bug hunt (dev/bughunt-engine.md) and the adapter items of dev/adversary-effects.md

Date 2026-10-28. Owner of these files: adapter.mjs, corpus.mjs, sim.mjs, advisor.mjs, report.mjs, the new sanitize.mjs, their tests (test-adapter 272 checks, test-advisor 158, test-sim 32).
Not touched: model.mjs, combat.mjs, effects/*, tactics.mjs, scripts/**.

## What changed (finding numbers of the hunt in brackets)

### 1. Advisor budget is strict on large encounters [1]
- `sample()` no longer sizes a batch before it knows the rate: with an unknown rate it runs ONE fight first (was 10), and a batch is never started that cannot finish before the deadline. MIN_BATCH 8 stays for top-ups, but the very first batch may be 1 fight.
- Large encounters (>= 24 fighters) are priced first with a ONE-round probe fight (`probeFight`, `options.maxRounds: 1`); a whole fight is estimated as 4 probes. If one full fight (plus the model rating) cannot fit the budget the advisor does not start it: the baseline is the fast model's estimate (`baseline.source: "model"`, `runs: 0`, `ci: 1`), `partial: true`, no suggestions, `reason: { code: "too-large-for-budget", pl, en }`. A probe that would itself eat the budget is skipped by a size gate (the same outcome).
- Otherwise the baseline always rests on at least one full fight (`baseAcc.run(1)` when the 40 % baseline deadline was already past), also for `budgetMs <= 0`.
- Measured on this PC (one run each): 20 v 20 budget 1000 -> 750 ms (1 fight, partial); 30 v 30 budget 2000 -> 1830 ms; 50 v 50 budget 3000 -> 1170 ms (model baseline, reason too-large-for-budget; a single 50 v 50 fight alone costs 3.4 s so no simulated baseline is possible inside 3 s). Tests assert `<= budget + 250` for all three.
- Not fixed here (UI agent): `engine-bridge.simulateChunked` still never goes below 2 fights per slice (3 s per fight at 50 v 50 = a 6 s main-thread block); give it `Math.max(1, ...)` or run big encounters in the worker.

### 2. Hazard-name heuristic [2]
- A name makes a challenge a hazard only when it ENDS with the word hazard(s) / trap(s) ("Fire Trap", "Radiation Hazard", "Spike Traps (copy)", "Environmental Hazard 2") or is exactly "Environmental" / "Ambient" / "Scenery" / "Background" (+ optional " hazard"). Whole words, at most 3 words before. "Environmental Collapse", "Ambient Dread", "Background Check", "Scenery Chewing Villain", "Booby Trap Puzzle", "Hazard Pay Negotiation", "Trapdoor Escape", "Hazardous Waste" are normal challenges.
- Authority order: `flags["invincible-balancer"].hazard === false` (never a hazard, beats `hazardOnly: true` and the name) > `hazard === true` > `hazardOnly === true` > name rule.
- The definition carries `hazardRule` (the rule that fired: `name "Fire Trap" ends with hazard / trap`, `flag hazard = true` ...) and `warnings[]` with a sentence naming it and the override. `hazardRuleOf(name)` is exported. The UI can show `def.warnings` next to the challenge.

### 3. Effect-model errors are surfaced [3]
- `simulate()` returns `errors: { "talent:Name.prepare: message": number of runs it happened in }` (digits folded, max 20 keys), `errorRuns`, and a warning "effect models failed in N of M runs (...): the numbers are computed without those effects". Source: `state.errors` / `result.errors` when the core fills them (both read defensively), else the growth of the global `modelErrors()` log during the fight.
- The global log is capped (more than 500 entries are cut to the newest 100 after each fight), so a model that throws every fight cannot grow it without bound.
- `advise()` aggregates the errors of all its simulations: `result.errors`, `result.warnings`, `stats.errorRuns`. `buildReport` returns `report.errors`, `report.warnings`, `report.adviceReason`, and notes in both languages ("Efekt nie zadziałał (błąd modelu) ..."). `corpus.runBatch` also reads the per-fight list.

### 4. Sanitised inputs (new `engine/sanitize.mjs`) [4 5 7 8 9 10 11 12 13 14]
`sanitizeInput(input, { requireMap })` -> `{ input, warnings }` (copy on write: frozen inputs work, nothing is mutated). Used by `simulate` (every run) and `prepare()` (so advise / buildReport / applyDescriptors). It:
- clamps NaN / +-Infinity / absurd numbers: attributes 0..12 (NaN -> 2, 0 for vehicles), armor 0..12, speed 1..10 integer, altitude 0..3, Health / Resolve 0..1000 (minion group count up to 1e6), value <= max, minion count finite; one warning per field naming the combatant
- skips null / non-object entries in `combatants`, `powers`, `talents`, `drawbacks`, `gear`, `statuses` (also entries without an id), `crits` (unknown ids), `challenges`, `startMidRound.order` (entries without id); turns non-lists into empty lists
- gives missing ids a name and duplicate ids a unique suffix (`id#2`), with a warning; skips a combatant whose side is not friendly / enemy; fills a vehicle's missing `flags.vehicle`; reads a missing Health as 0/0 (warned)
- unknown zone -> `Error('combatant "E1" is in unknown zone "nowhere"; the map has: z0, z1, z2')`; missing map in `simulate` -> `input.map is missing ...`; `build()` returning nothing -> clear error
- `simulate({ runs: 0 })` (or negative) -> a zero-run result (rates 0, `winCI95: 1`, `rounds.mean 0`, warning), `runs: NaN` -> default 1000 with a warning, `runs: "5"` -> 5, fractional runs floored.
- Advisor knobs (`knob()` + `normalizeBand()`): `budgetMs` NaN / text -> 6000, `<= 0` -> 1 (a minimal run: one baseline fight, partial); `baselineRuns`, `simRuns`, `maxSuggestions`, `maxConfirm`, `maxSteps`, `seed` NaN -> default, below minimum -> minimum (counts 0 allowed), every change in `result.warnings`. Band: `[40, 60]` is read as percent, `[0.6, 0.4]` is swapped (both warned), NaN / wrong length / outside 0..1 -> `Error("band must ...")`. Unknown `mode` -> balanced with a warning.
- No hero able to act (none, or all dead / broken / ko / fled) -> no suggestions, `reason: { code: "no-heroes", pl, en }`, and the report note says so.
- Adapter outputs: `speed` clamped to 1..10 (warned), non-finite attributes warned (default 2), copies capped at 20 (`Durable x2000000`), invalid power level text warned and read as the closest level word (`Mayor` -> major, `majr` -> major, `monsterous` -> monstrous, `5` -> monstrous). Null items / effects / changes / automations / statuses / marks no longer throw: `actorToCombatant` reports them in `adapter.warnings` (also copied into `adapter.notes` with the prefix "warning:").

### 5. Linear regexes [6]
`stripHtml` uses `/<[^<>]*>/` and `/@UUID\[[^\[\]]*\]\{([^{}]*)\}/` and caps its input at 50 000 characters; `resolveName` has hand-written linear parsers for ` xN` and `(note)` (no backtracking regex over runs of spaces) and caps names at 2000. Tests run 100 000-character adversarial inputs (each took 0.7-20 s before): all under 250 ms (in practice < 5 ms).

### 6. Adapter mapping (adversary-effects) 
- Levels of Strike / Extra Limb(s) / Size Alteration are inferred from the effect changes (the descriptions are identical for the four levels): Strike `system.derived.slugfest.damage` +1..+4, Extra Limb(s) `bonus.grapple` +2..+5, Size Alteration the (disabled) Grow / Shrink STRENGTH / AGILITY +-2..5, or an effect label that names the level ("Massive Extra Limb(s)"). All 12 leveled catalog items of these three powers infer correctly (test). `inferLevel(name, desc, explicit, changes)` takes the changes as 4th argument.
- `Blast (Major)` / `Size Alteration (Massive)`: a level word as the parenthesised note is the level (and no longer kept as a free-text note).
- Signature Spell (Sorcery): the boost's chosen power is read from `system.extraConfiguration` (or the automation's, or the name note "Signature Spell (Blast)"); each copy is one more step (max 3): `power.signatureSpells = { Blast: 2 }`, which is what `sorceryLevel` reads (`ctx.item.signatureSpells`). A boost naming no known power is warned and does nothing.
- Teleportation + Specific Location (Teleport): `power.destination` comes from `opts.destination`, `opts.destinations.Teleportation` (or by item name), or the actor flag `flags["invincible-balancer"].destination` / `.teleportDestination`; without it the adapter warns that the power cannot be used (the model returns no offers). The bridge still has to pass a zone id (zone labels of the scan) if it wants the power to work: UI agent.
- Unmapped homebrew names: `adapter.unmatched[]` entries now carry `reason` ("not-in-catalog" | "orphan") and `closest` (nearest catalog name within edit distance 3), and every one is named in `adapter.notes` ("no model for power "Hive Mind" (not in the catalog; homebrew?): left out"). Also resolved now by a letters-only match: Extra Limbs, Superspeed / Super Speed, Mind-Control, Duck and Weave, Sharp Tongued, plural forms (`loose` match, reported). The 15 corpus names (Banishment, Hive Mind, Invulnerability ...) stay unmapped on purpose: they are homebrew with no model.

### 7. Report fallback risk [16]
`simulate` now tracks the exact joint outcome of the heroes who started standing (`sim.joint = { n, heroes, anyOut, allOut, expOut, anyDead }`) without `keepResults`; `makeReport` uses it (identical numbers to the per-run path, test). Only when no joint data exists (model-only report, or a hand-made sim object) the independence fallback is used: `risk.approximate: true`, a note "Ryzyko dla bohaterów jest przybliżone ...", and `anyHeroDying` is `1 - prod(1 - p)` (a probability, was a sum that could exceed 1).

## For the model owner (`model.mjs`) - not done by me
`rateEncounter` still takes RAW input (the advisor / report path is sanitised through `prepare()`, direct callers such as the bridge are not):
- NaN / Infinity in Health, minion count, speed or attributes give `pWin = NaN` or `sides.*.rating = NaN`; `speed` 1e6 costs 5.8 s per rating; `alt` NaN / -1 diverges from the sim.
- unknown zone -> `map.adj.get is not a function ...`; `side` other than friendly / enemy -> `reading 'health'`; `powers` null entry / not an array and null talents throw; a vehicle without `flags.vehicle` throws `passengerIds`.
- Easiest fix: call `sanitizeInput(input, { requireMap: false })` from `sanitize.mjs` at the top of `rateEncounter` (it is pure and idempotent), or have the bridge use `prepare()` from advisor.mjs before rating.
- The model still ignores `options.startMidRound` and `flags.fled` (the advisor corrects with its bias term); finding 17 (model saturates above ~50 minions: pWin flat 0.268 from 80 to 100 000 minions while the sim plateaus at 0.36) is unchanged.

## For the UI / bridge owner (scripts/**) - not done by me
- `scene-scan.mjs`: null token in `scene.tokens`, null entry in `combat.turns`, duplicate token ids (zones are keyed by token id, the later token overwrites the zone of the earlier one) - the engine side now makes ids unique, but scanning still mixes zones.
- Show `advice.reason`, `advice.warnings`, `advice.baseline.source === "model"` ("only the model's estimate, no simulation"), `report.warnings`, `report.errors`, `def.warnings` / `adapter.warnings`, `risk.approximate`.
- Pass `settings.runs` through a finite check (NaN used to give 0-run baselines; `simulate` / `advise` now default and warn instead).

## Not fixable / by design
- A single 50 v 50 fight takes 3.4 s here; below ~3.8 s of budget the advisor can only give the model's estimate (flagged), it cannot cut a fight short.
- A hand-built input whose `map` is a plain object (not the Maps of `makeMap`) is rejected by `simulate` with a clear error.
- Finding 15 (a 100 000-entry `startMidRound.order`) is only documented: the order is O(n^2) in the engine (combat.mjs), I only drop entries without an id.
- `flags` / `statuses` of a combatant that are objects but semantically wrong (an unknown status id with an id string) are passed to the engine unchanged.

## Test status (2026-10-28, other agents were editing model / combat / effects at the same time)
Pass: test-adapter 272/272, test-advisor 158/158, test-sim 32/32, test-corpus (0 exceptions, 0 model errors, 0 NaN; regenerated dev/corpus-report.md), test-combat, test-core-fixes, test-crits, test-dice, test-gaps, test-initiative, test-integration, test-tactics*, test-targeting, test-zones.
Failing, none in files I own, none touching sim / adapter / advisor / report:
- test-model: "tight pair" model 0.307 vs simulator 0.757 (two challenges; the sanitiser changes nothing on that fixture - verified, no warnings), plus the two per-rating timing asserts (8 ms vs 2.5 ms, rerun alone: the same, the PC is loaded).
- test-scenarios-ad-control: Strike "armor-reducing attack costs 1 stress" (effects: the Strike armor-half offer was apparently removed by the effects agent).
- test-scenarios-mod-talents 2170/2179: Size Alteration "grown = huge", Shapeshifting (`combat.mjs:1550 reading 'cost'`), Second Wind +2 dice, Obsessed -1 / -3 dice (effects / core in flux).
