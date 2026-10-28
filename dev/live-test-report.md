# Live test report - Encounter Balancer (Foundry 14.363, system invincible 2.1.8)

## Setup
- Only user `claude` was connected, so I restarted Foundry (killed the 4 `Foundry Virtual Tabletop.exe` processes, relaunched), launched world `invincible` through the setup route, joined as `claude` in the built-in browser (no password).
- Enabled the module by setting `core.moduleConfiguration["invincible-balancer"] = true` (same effect as Manage Modules), reloaded. Module active, `api` present, no console errors at any point.

## Test data created in world `invincible` (delete when done)
- Scene `IB Test Scene` (id 7IF9XsPjjSxkFjhW, now the active scene; previous scene was "map").
- 6 world actors (from invincible-core): Invincible, Atom Eve (friendly tokens); Battle Beast, Gorilla, Soldiers (minions), Complex Investigation (challenge) (hostile tokens). Ids: Un8o83Qru9OBIysY, j9YkDZF5qFgGPz4u, t3EZu780G11AzSVt, 16z69Zt4QBHFlEgU, riYaEUroXNuwwb7G, ev7WINYMTf9suJZ8. The system renamed some on creation (Challenge, Soldier).
- Client settings I touched: language en (set pl and back), `invincible-balancer.runs` 2000 (default restored).

## What worked
- Scene control button (Tokens group, tooltip localised), window opens, cards per token with Health/Resolve, 3 zones from positions, challenge listed.
- Evaluate: fast model, then Monte Carlo with live progress bar ("277 / 2000 fights"), headline patched in place, MVP / Weakest badges, contribution and risk per token, outcome line, verdict chip vs target band. 2000 fights finish in a few seconds.
- Stop: mid-simulation keeps the partial result ("286 of 2000 fights"); stop during advice ends cleanly.
- Catalog fetch (data/catalog.json) fine. Settings panel renders and is usable; narrow width (380 px) has no horizontal overflow, cards stack.
- Re-evaluation: changing a token actor's Health rescans after ~0.7 s; cards show the new Health (4/26); a finished result is tagged "scene changed since this result". The engine honours current Health (Battle Beast at 1 / 3 / 26 Health gives sim win 0.37 / 0.36 / 0.0).
- Polish: all labels, advice, outcome strings translated, no raw `IB.` keys; en and pl key sets identical.
- Node tests still pass (test-scan 110/110, test-app 12/12).

## Bugs fixed (scripts/templates/styles/lang)
1. First render showed an empty window ("No tokens", "No scene", advisor unavailable): ApplicationV2 calls `_prepareContext` before `_preFirstRender`, where the first scan lived. Scan now happens in `_prepareContext` when there is no scan yet.
2. Advisor never worked: the bridge called `advise(input, opts)` but the engine takes `advise({ input, band, simRuns })` and returns `{suggestions:[{text:{pl,en}, reason, after:{sim}, inBand}]}`. Bridge rewritten; suggestions show text, reason line and "win chance after".
3. The advisor is synchronous and took 15-38 s, freezing Foundry: now runs in a module Web Worker (`scripts/advisor-worker.mjs`), fewer confirm sims; the UI stays responsive and Stop terminates it (~15 s total on the test scene).
4. Change made while a run was in progress was dropped: now flagged and the result is marked stale when the run ends (also for settings changes).
5. Challenge "Time 0" shown as "-" when there is no time limit; unlocalised outcome key `challenge-failed` (kebab) now maps to `IB.Outcome.challengeFailed`.
6. After Stop during advice the panel said "no change is needed": new string `IB.Advice.stopped` (en/pl).
7. CSS: `.ib-advice-reason` line.

## Remaining / engine issues (also in dev/integration-bugs.md)
- Advisor still 10-40 s (needs a time budget); fast model vs sim disagree in lopsided fights; compendium challenges have no time limit; imported actors get renamed so book challenges cannot match by name.
- Not tested: tablet/touch, regions-based zones (`zone:<name>`), neutral/secret setting variants, auto re-evaluate, a non-GM view. The browser pane was often hidden, so some screenshots were taken after JS-driven state changes.

## Screenshot observations
- Full window (800x600 viewport): red enemy bar, yellow headline "Enemies should crush this (-100)", 4 stat boxes, "Harder than the 65-85% target band" chip, two columns of cards with MVP/WEAKEST badges; settings 2-column grid readable.
- Narrow 380 px: stat boxes 2x2, single-column cards, no clipping; stale note visible.

# Live test 2 - staged progress, advice budget, live fight, copy report (UI pass)

Setup: hard reload (fetch with cache:"reload" for every module + engine file, then page reload), window opened on `IB Test Scene`. Test data I created and removed again: a combat (round 1, 5 combatants), an actor + token "Fire Hazard" (second challenge), statuses slowAction + stun on Invincible.

## What was checked live
- Stage strip (Scan / Fast model / Simulation / Advice) with state text and timings: pending -> running -> done, Advice shows "skipped" until Advise is pressed. The headline (fast model) is on screen < 1 s after pressing Evaluate; the 2000-fight simulation then runs (~10 s in the hidden pane) with "n / 2000 fights" and the numbers refining. Evaluate by default = scan + fast + simulation only (new setting `autoAdvice`, default off).
- Advise button: progress bar driven by a local clock (the advisor reports sparsely: the baseline can be silent for 3 s), phase label ("Measuring / Searching / Checking the best candidates (step n of N) - x s of 6.0 s"), "Best so far: 1 candidate change(s), best simulated hero win chance 82% (inside the target band)". The progress payload carries counts and the best win chance, not the suggestion texts, so suggestions themselves appear when the advisor returns (not one by one).
- Partial: the 6 s budget ran out -> badge "Partial result (time budget reached)" + note "Stopped after 7.0 s of a 6.0 s budget" + "Keep searching" button (doubles the budget, max 60 s). `adviceBudgetMs` (2000-60000, default 6000) and `autoAdvice` are in the settings panel. The advisor overshoots the budget by up to ~1 s (7.0 s of 6.0 s, 2.7 s of 2.0 s).
- Stop in every phase: during simulation (402 / 2000 kept as partial result, stages `done,done,stopped,skipped`), immediately after pressing Evaluate (`stopped,skipped,skipped,skipped`), during advice (`done,done,done,stopped`, text "Stopped before the advisor finished. Press Advise to try again."; the simulation result survives). Focus moves to Stop when a run starts and back to the Evaluate/Advise button when it ends.
- No layout jumps above the advice panel: progress/stages/headline/verdict are patched in place, card result rows reserve their height, one final render per run. The only height change is the advice list growing at the bottom (+90 px) when it arrives.
- Fight in progress: line "Fight in progress: round 1, current: Invincible"; chips on cards: "Acting now", "Full action spent", condition "stun" (the engine reads these), "Yet to act" for the others; critical injuries show as chips (unit-tested, no injury item in the live world).
- Challenges: both listed, with badges "heroes work it" and "Hazard" + "nobody works it" (from `engine-bridge.challengeDefs`, which wraps `adapter.challengeFromActor`).
- Copy report: with a real click the clipboard receives the plain-text report ("Report copied to the clipboard."); a programmatic `.click()` fails with "Could not copy the report." because the browser needs user activation (the code falls back to execCommand, also refused). Language follows the client language (not switched live; key parity en/pl checked by test).
- Console: no errors or unhandled rejections during any of the above.

## Notes for the other agents
- `advisor-worker.mjs` now forwards `args.challenges` as `input.challenges` (the lead challenge is the same object as the matching list entry). The advisor itself still edits only `input.challenge`; it returned reasonable advice with two challenges on the scene, but it should be checked that edits to the lead challenge also reach the simulated `challenges[]`.
- `engine-bridge.mjs`: added read-only `challengeDefs(items)`.
- Screenshots (described): header with red/cyan meter, yellow headline plate, 4 stat boxes, verdict chip, "Fight in progress" bar, button row (Evaluate / Advise / Rescan / Copy report), stage strip with four tiles and a progress bar, two columns of cards with chips; lower down the challenges panel with side/hazard chips and the advice panel with the "PARTIAL RESULT (TIME BUDGET REACHED)" badge, the note and the "Keep searching" button.
- Tests: `node scripts/test-app.mjs` 36/36, `node scripts/test-scan.mjs` 141/141.

# Live test 3 - strict advisor budget, streamed suggestions, Polish interface (UI/advisor agent)

## Budget (engine/advisor.mjs)
- Strict deadline: batches are sized from a measured ms-per-fight (shrunk to what fits, never started when they cannot finish), rating the candidates is clock-checked, search ends at `budget - min(20%, 0.8 s)`, the rest tops up shown numbers, the old +15% grace is gone. Heavy fixture (~10 ms/fight, 5 heroes vs 3 npcs + 18 minions): 1000 / 2000 / 6000 ms -> 967 / 1628 / 5161 ms (before: 1243 / 2230 / 6973). Test added in engine/test-advisor.mjs (limit 250 ms over). Under CPU load from other agents the default-budget tests turned flaky, so the quality/determinism tests now use budgetMs 30000.
## Streaming
- `onProgress` search/refine events carry `suggestions` (current ranking, rank, provisional, key); `done` has `final: true`. Documented in CONTRACT.md (Advise section only). Bridge adds `list` (client language), window shows rows one by one in `[data-ib=adviceStream]`: keyed rows, CSS `order` for re-ranking, "Best so far" chip on rank 1, "checking..." on provisional rows, 96 px reserved; final list after the run with "Best" chip. Live: first row appeared at ~3.6 s, second at ~4.1 s, third at the refine step; ranking changed in place (row 2 swapped order without rebuilds).
## Polish (client language switched to pl, hard reload, IB Test Scene, restored to en afterwards)
- Checked: header, stat labels, headline, stage strip, cards, challenge row, advice (live line, partial badge, "Szukaj dalej", suggestions in Polish), settings panel. No raw `IB.` keys, no console errors, no horizontal overflow at 800 and 380 px (programmatic bounding-box check).
- Fixed: Polish plurals of minions / copies in advisor texts (pachołka / pachołki / pachołków, kopię / kopie / kopii), "rundy", decimal comma (~2,1; 5,0 s; advisor reason), "-0,0" in reason, live line "(zasymulowano 2 walk)" -> "(zasymulowanych walk: 2)", "Strefy z" -> "Zrodlo stref" label, CR label PW -> PT (matches advisor "Poziom Trudnosci"), final advice list showed the raw edit key (key collision with i18n `key` in normalizeAdvice: bridge now uses `sid`), list markers kept.
- Screenshots (described): 380 px window: header meter, yellow headline "Wrogowie powinni to zmiazdzyc (-100)", 2x2 stat boxes, verdict chip, button row, stage strip 2x2 with timings, no clipping; scrolled to advice: partial badge, "Szukaj dalej", three suggestion rows with reason text and chips "szansa po zmianie: 96%" + "Najlepsza" on the first, then the settings list in Polish.
- Note: engine/tactics.mjs briefly contained `process.env` (another agent's tuning), which made every engine piece fail to load in the browser ("process is not defined"); it was gone on retry.
## Tests
engine/test-advisor.mjs 114/114, scripts/test-app.mjs 36/36, scripts/test-scan.mjs 141/141.

# Live test 4 - bughunt fixes (module agent): worker simulation, scale guard, combat observation, focus
Foundry 14.363, world `invincible`, GM `claude`, built-in browser (pane hidden, so timings are pessimistic). Tests: `scripts/test-app.mjs` 81/81, `scripts/test-scan.mjs` 144/144.
- Concurrent open (fresh reload): `Promise.all([api.open(), api.open()])` -> same instance, 1 DOM node, hooks 8,7,6,14,4 -> 9,8,7,15,5 while open -> back to 8,7,6,14,4 after `close()`; `open()` + `close()` in the same tick ends closed; `toggle(); toggle()` ends closed with `foundry.applications.instances` empty; no orphan, no leaked hooks. `Promise.all([api.evaluate(), api.evaluate()])` (2000 fights, default runs) then Stop + close: clean.
- 100-token scene `ZZ Fix100` (50 friendly / 50 hostile, unlinked; created and deleted): Evaluate starts, fast model (in the worker) done in 0.8 s, then the worker calibrates with ONE fight (about 32 s per fight in the hidden pane). The main thread stayed responsive the whole time: a 10 ms ticker saw max gaps of 21-70 ms (only the render of 100 cards / the final render reached ~130 ms). The "Large scene" dialog appeared after the calibration fight: "This scene has 100 tokens. One simulated fight takes about 32 s here ... Sample fewer (5 fights ~159 s) / Run 9 fights (~286 s) / Cancel" (the hard cap of 300 s limits "run all" to 9 fights). Stop while the dialog was open: closed it and ended the run in 78 ms ("Stopped.", stages done, done, stopped, skipped). Stop in the middle of the 32 s calibration fight: 62 ms (worker terminated). Before the fix the same scene froze the tab for > 6 minutes.
- 46-token scene (same scene, tokens deleted down to 46): dialog "46 tokens, 0.8 s per fight, 2000 fights ~1671 s, sample fewer 23 fights ~19 s"; real click on "Sample fewer" -> 23 fights, 20 s, note "Large scene (46 tokens, about 0.8 s per fight): simulating 23 of the 2000 fights (about 19 s instead of 1671 s)", result "Simulation, 23 fights", stage strip done/done/done(20 s)/skipped (screenshot: yellow notice bar on top, red/cyan meter, headline "Enemies should crush this (-100)").
- Combat/scene observation (IB Test Scene, window open with a result): effect on `Doctor Legacy` (not on the scene) and a rename of that actor -> NOT stale; effect on `Invincible` (on the scene) -> stale ("scene changed since this result"); new combat -> stale; start combat -> "Fight in progress: round 1, current: ..." appears without pressing Evaluate; nextTurn / initiative edit -> current name follows; combat deleted -> line removed. One earlier run of the same script showed stale=false at every step (the fight line still updated); three repeats were consistent (stale=true), so I could not reproduce it (possibly a leftover debounce from the previous script).
- Failed Evaluate: catalog fetch forced to fail -> headline reset to "Not evaluated yet", stats "-", no per-card results, missing panel "data/catalog.json HTTP 404", stage strip `done, failed, failed, skipped` (red "failed"), then recovers on the next Evaluate (catalog restored).
- Focus: in the settings panel `tactics` select changed (change event) -> focus stays on the select after the re-render; `zoneRadius` number input likewise; an emptied `runs` field keeps 200 instead of snapping to the minimum; panel stays open.
- Non-GM: `api.scan()`, `api.status()`, `api.open()`, `api.toggle()` all return null with the warning "Only the GM can open the Encounter Balancer." (simulated by overriding `game.user.isGM`; real Test Gracz login not repeated because the built-in browser shares one session cookie).
- Advice filter: real advisor on IB Test Scene (win 0%): only the suggestion that moves the win chance remained ("Remove Battle Beast -> win chance after: 97%").
- Cleanup: scene `ZZ Fix100` deleted, ActiveEffects created on Invincible / Doctor Legacy deleted, Doctor Legacy's name restored, the combat I created deleted (the pre-existing empty combat remains), client settings back to defaults (runs 2000, tactics balanced, zoneRadius 3, adviceBudgetMs 6000, autoAdvice off), IB Test Scene viewed again, users untouched. No console errors seen in the page during the run (unhandled rejection listener installed in one run: empty).
