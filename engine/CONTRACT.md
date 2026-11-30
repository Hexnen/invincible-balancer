# Engine contract (binding for every agent)

Pure ES modules, Node 22, no Foundry globals, no dependencies. Tests are plain `node engine/test/test-*.mjs` scripts in the style of `engine/test/test-dice.mjs` (print ok/FAIL, exit 1 on fail).
Existing, finished and tested: `dice.mjs` (rng, roll, push, opposed, pHit), `zones.mjs` (map, route, distance, canSlugfest, canShoot, moveToward, knockback, wreck, altitudeCost),
`challenge.mjs` (makeChallenge, applyRoll, tick, wardReset, BOOK_CHALLENGES). Do not change their exported behaviour; extend only by adding exports.
Rules source: `data/book/ch3.md` (powers, talents, drawbacks), `data/book/ch4.md` (combat), `data/catalog.json` (every item: name, level, description, automations, effect changes, category,
coverage), `data/coverage.md`. The book text is PRIVATE: never paste its prose into code or comments; paraphrase numbers and structure only. The rules are the book's, not your intuition:
when the text is ambiguous pick the most literal reading, write the choice in the model's `notes` and list it in your coverage file.

## Combatant (plain object, built by the adapter, mutated by the engine)
```
{ id, name, side: "friendly"|"enemy", kind: "hero"|"npc"|"minions"|"challenge"|"vehicle",
  attrs: { fighting, agility, strength, reason, intuition, presence },      // 0..12 (dice pools)
  health: { value, max }, resolve: { value, max },                          // CURRENT state is the input (book: Health 0 = broken; Resolve 0 = stressed out)
  armor: 0, huge: false, minions: null | { count },                         // minions: Health value = members left
  zone: "A", alt: 0,                                                        // see zones.mjs ALT
  speed: 1,                                                                 // initiative draws per round
  slugfestBonus: 0, slugfestDamageOverride: null,
  powers:   [{ name, level: "basic"|"major"|"massive"|"monstrous", boosts: [name], limits: [name], source?: name }],
  talents:  [name], drawbacks: [{ name, note? }], gear: [{ name, kind: "weapon"|"armor"|"tool", damage?, armor?, range?: [min,max], sharp?: bool }],
  // runtime (engine owns these)
  turn: { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }, statuses: [{ id, rounds?, data }], crits: [], broken: false, stressedOut: false, dead: false,
  flags: {}, stats: {} }
```
## Registry (`engine/effects/registry.mjs`, written by the lead, do not edit)
`registerPower(name, model)`, `registerTalent(name, model)`, `registerDrawback(name, model)`, `registerBoost(name, model)`, `registerLimit(name, model)`, `registerGear(name, model)`;
`getModel(kind, name)`; `coverage()` returns every registered name. Each effect file default-exports `register(reg)` which calls those functions; the lead imports `engine/effects/index.mjs`
(each agent adds ONE line to its own area file only: you create `engine/effects/<area>.mjs`; the index is written by the lead).
Names are the exact catalog names ("Extra Limb(s)", "Size Alteration", ...). Per-level docs in the pack (Strike, Protection, Size Alteration, Extra Limb(s)) are ONE model keyed by name; the level
comes in `ctx.level`.

## Model = object with any of these hooks (all optional; `ctx.api` is the engine API below)
- `prepare(c, ctx)`   once at setup, mutate the combatant (armor, health/resolve bonus, speed, dice bonuses in `c.flags`, extra statuses...). ctx = `{ level, boosts, limits, item }`.
- `offers(c, state, ctx)` -> `Offer[]` the AI may choose this turn (see below). Called whenever the actor can act.
- `interrupts(c, state, event, ctx)` -> `Offer[]` usable OUT OF TURN (quick actions declared before the roll). `event = { type: "attacked", attacker, kind: "slugfest"|"shooting"|"charge"|"grapple"|"power", ... }`.
- `diceBonus(c, roll, ctx)` -> number added to a pool. `roll = { kind: "attack"|"block"|"dodge"|"banter"|"resist"|"push-check"|"initiative"|"objective"|"other", attr, target?, offer?, attackerKind? }`.
- `modifyIncoming(c, hit, ctx)` -> may change `hit = { amount, kind, sharp, bypassArmor, from, stress }` before armor is applied; return the hit.
- `armorBonus(c, hit, ctx)` -> number; engine takes the single best armor source (book: only one armor at a time).
- `onRoundStart(c, state, ctx)`, `onTurnStart`, `onTurnEnd`, `onDamaged(c, taken, state, ctx)`, `onBroken(c, state, ctx)`, `onAttackResolved(c, result, state, ctx)`.
- `stuntBonus(c, roll, ctx)` -> extra stunt options `[{ id, label, cost: 1, apply(state, attackResult, api) }]` or `[]`.
- `notes`: string of reading choices. `modelled: "full"|"partial"`, `ignored: [what is NOT simulated]`.
**Offer** = `{ id, label, cost: "full"|"quick"|"free", extraAction?: false, stress: 0, kind: "attack"|"defend"|"move"|"heal"|"control"|"buff"|"debuff"|"utility",
  attr, dice: 0, targets: "enemy"|"ally"|"self"|"zone"|"any", range: [min,max] | null, score?(state, c, target) -> number (AI hint, higher is better), run(state, c, target, api) }`.
`run` performs the effect through `api` and returns a short result object (for the log).

## Engine API (`ctx.api` / `state.api`, implemented by the combat-core agent in `engine/combat.mjs`)
`api.rng()` -> [0,1); `api.roll(c, pool, { kind, attr, push: "auto"|"never"|"always", target })` -> `{ sixes, ones, stress, dice }` (adds diceBonus hooks, applies stress to c);
`api.opposedRoll(att, def, ...)`; `api.hit(target, { amount, kind, sharp, bypassArmor, from })` (armor, Health, broken, crits, minions, hooks) -> `{ taken, broken }`;
`api.stress(c, n)`, `api.heal(c, n)`, `api.recoverResolve(c, n)`, `api.move(c, zone)`, `api.setAlt(c, alt)`, `api.addStatus(c, { id, rounds, data })`, `api.hasStatus(c, id)`, `api.removeStatus(c, id)`,
`api.enemiesOf(c)`, `api.alliesOf(c)`, `api.inZone(zone)`, `api.distance(a, b)`, `api.grantAction(c, "quick"|"full")`, `api.log(msg)`.
Anything an effect agent needs that is missing: implement a best-effort local version inside your own file and list it under `needs:` in your coverage file (never edit another agent's file).

## Coverage file (every effect agent, one per area): `engine/effects/<area>.coverage.json`
`{ "<kind>:<name>": { "modelled": "full"|"partial"|"none", "ignored": [...], "notes": "...", "needs": [...], "tests": ["test name", ...] } }` for EVERY catalog item of your area (none may be missing).
Every modelled item needs at least one test in `engine/test/effects/test-<area>.mjs` asserting a concrete number from the book text (e.g. Blast Major = Damage 4, Range 0/4).

## Advise (engine/advisor.mjs, owner: model / advisor agent)
```
advise({ input, band, mode, simRuns, budgetMs, options, onProgress }) -> { suggestions: [...], partial, elapsedMs, baseline, band, mode, stats }
```
- `input`: what a `simulate` build returns, `{ map?, combatants, challenge? }`, CURRENT Health / Resolve (never modified). No map = everybody in one zone.
- `band`: `[low, high]` hero win rate (default from `mode`); `mode`: `"balanced"` 40-60% (default), `"hard"` 25-40%, `"easy"` 70-85%.
- `simRuns` (default 300): size of the final confirmation of a shown suggestion (candidates are simulated in batches of 50 and stop early when clearly in / out of the band).
- `budgetMs` (default 6000): STRICT wall-clock budget (overshoot target < 0.25 s, normally none). Simulation batches are sized to the time left and a confirmation that cannot finish is not started; the search stops at `budget - min(20%, 0.8 s)`, the rest tops up the shown numbers. When it ends the best suggestions found so far are returned with `partial: true` (a baseline and, if at all possible, one candidate are always done).
- `options`: live fight state, merged into `input.options` and so given to every what-if simulation and to the model: `{ startMidRound: { order: [{ id, card, status: "acted"|"current"|"pending", extra?, challenge? }], runRoundStartHooks? } }`
  (see `dev/state-input-notes.md`). Per-combatant live state in `input.combatants` (`startTurn`, `statuses`, `crits`, current Health) is kept by every edit; a combatant ADDED by a suggestion is fresh (full Health, no spent actions, no conditions or injuries).
  Dead / out (`ko`, `fled`) enemies are not edited. Apply a suggestion with `applyDescriptors(input, suggestion.edits, options)` (same `options`).
- `onProgress(info)` (optional, called often, exceptions are ignored): `{ phase: "baseline"|"search"|"refine"|"done", step, steps, elapsedMs, budgetMs, simulated, found, win?, inBand?, partial? }` (`partial` on `done`).
  Streaming: `search` and `refine` events also carry `suggestions`: the CURRENT ranking (best first, at most `maxSuggestions`), each entry shaped like a result suggestion (`key`, `edits`, `text {pl,en}`, `reason {pl,en}`, `cost`, `before`, `after`, `inBand`) plus `rank` (1 = best so far) and `provisional: true` (numbers may still be refined and the order may change; `key` is stable per edit set, so a UI can update a row in place). The `done` event has `final: true` and the final ranking in `suggestions` (`provisional: false`). Result suggestions carry the same `key` (only added).
- Other knobs: `editSide` ("enemy"), `baselineRuns` (max, 500), `seed`, `maxSuggestions` (5), `maxConfirm` (per step, 6), `maxSteps` (4), `maxEnemies`, `alwaysSuggest` (advise although the baseline is in the band), `keepInput`.
- Return: `suggestions: [{ edits: [{ type, id?, attr?, power?, by }], text: { pl, en }, reason: { pl, en }, cost, before: { sim, model }, after: { sim, ci, model, draw, rounds, runs }, inBand }]`,
  confirmed-in-band first, then by closeness to the band centre and cost. `baseline: { sim, ci, draw, model, rounds, runs, inBand }`. `stats: { ms, candidates, simulated, runs, cached, steps, bias, budgetMs }`. All plain JSON.
- Determinism: same input, seed and a budget that is not hit give the same advice (a hit budget makes the result time dependent).
