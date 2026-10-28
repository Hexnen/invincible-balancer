# Bug hunt - invincible-balancer (UI, bridge, scan, worker)

Foundry 14.363, world `invincible`, GM `claude`, built-in browser. Module files were NOT edited. All repros are live unless marked "code reading".
Console: no errors or warnings from `invincible-balancer` in any scenario except the intentional `BridgeError` warnings of finding 7 (the only other noise was yze-combat unhandled rejections when I started a combat, and Hot Pan warnings; neither is this module).

## Findings (numbered, by severity)

### 1. HIGH - Large scenes freeze the whole Foundry tab for minutes; Stop cannot help
- Repro: scene with 100 unlinked tokens (50 friendly / 50 hostile; mix of hero, npc, minions), open window, press Evaluate (`app.evaluate()`). The tab stopped answering (every `javascript_exec`, even `1`, timed out for > 6 minutes); only a page navigation recovered it.
- Measured cost per simulated fight (`Bridge.simulateChunked`, chunk 1): 6 tokens 53 ms, 12: 89 ms, 20: 186 ms, 30: 378 ms, 50: ~2230 ms, 100: ~10 s (super-linear). Fast model is fine (20: 119 ms, 40: 328 ms, 60: 516 ms), scan 60 tokens: 11 ms.
- Cause: first slice is a fixed 10 fights (`scripts/engine-bridge.mjs:193`, `size = opts.chunk ?? 10`); the adaptive size is only computed AFTER the slice (`:201`) and never below 2 fights. At 50 tokens the first slice blocks ~22 s, at 100 tokens ~100+ s, each later slice (2 fights) ~20 s. `shouldStop` is polled only between slices (`:195`), so Stop / closing the window are ignored for that long. Progress stays at "0 / 2000 fights" meanwhile.
- Expected: first slice of 1 fight (time it, then adapt), min size 1, a token cap or warning above ~30 fighters, ideally the Monte Carlo in the same Web Worker mechanism the advisor uses.
- Even 20 tokens: 2000 fights = ~6 min of ~0.4 s UI stalls.

### 2. MEDIUM - Concurrent `open()` / `toggle()` calls leave an orphan, unclosable window and leaked hooks
- Repro (fresh reload, window closed): `const api=game.modules.get("invincible-balancer").api; await Promise.all([api.open(), api.open()])` (or `api.toggle(); api.toggle();`, also `api.evaluate()` twice, i.e. two macros). Then `await api.close()`.
- Actual: a `div#invincible-balancer.application.ib-app` stays in the DOM, `api.app` is null, `foundry.applications.instances` has no entry, clicking its X (`[data-action=close]`) does nothing, and the 8 `REEVAL_HOOKS` stay registered (hook counts 6,7,4,8,5,2,4,14 -> 7,8,5,9,6,3,5,15 after close; stay until reload). The orphan keeps reacting to token/actor changes.
- Cause: `EncounterBalancerApp.instance` is only set in `_preFirstRender` (`app.mjs:70-74`), and `open()` reads it before the `await loadApp()` / render (`module.mjs:9-16`), so both calls create `new EncounterBalancerApp()` with the same `id`. Same race makes `close()` right after `open()` a no-op (`module.mjs:17-20`: instance still null).
- Fix idea: store the pending promise / instance synchronously in `open()` (`instance ??= new App()` before any await), and make `toggle` use it.
- Not reproduced with real clicks on the scene-control button (two clicks 0/30/80/150 ms apart ended closed, clean hooks; sequential clicks toggle correctly), so this is an API/macro race, not a double-click bug.

### 3. MEDIUM - Combat changes are not observed: window shows a fight that no longer exists / never updates
- Repro: window open with a result, `Combat.create` + combatants + `startCombat()` + `nextTurn()` (GM). Window: no "Fight in progress" line, no stale note, nothing re-scanned. After pressing Evaluate the line appears ("round 1, current: Battle Beast", chips Acting now / Yet to act). Then start Evaluate again and `combat.delete()` mid-run: when the run finishes the line "Fight in progress..." is still shown, `stale` false.
- Cause: `REEVAL_HOOKS` (`app.mjs:17`) has no `createCombat/updateCombat/deleteCombat/createCombatant/updateCombatant/deleteCombatant` hooks, although the scan reads `game.combats.active` (`scene-scan.mjs:181-184`) and the result depends on it. Turn advance / round change / defeated flag never mark the result stale; also not covered by `autoReevaluate`.

### 4. MEDIUM - `autoReevaluate` and the stale flag fire for unrelated documents (full simulation restart per edit)
- Repro: window open + result, update an actor that is not on the scene (`Doctor Legacy`, only `system.biography`): result becomes "scene changed since this result" after 0.7 s. With `autoReevaluate` on, 4 such updates 0.9 s apart caused 4 `evaluate()` starts (each cancelling a running 2000-fight simulation).
- Cause: `updateActor`, `create/update/deleteActiveEffect`, `createToken/updateToken/deleteToken` hooks are registered without any filter (`app.mjs:17,77`); no check that the document belongs to the viewed scene's tokens (`parent`/`isToken`/scene id) or that a relevant field changed (name, biography, sheet edits, token vision/light, etc.). Token/actor edits on another scene also trigger it. `canvasReady` also triggers it.

### 5. MEDIUM - A failed Evaluate leaves the previous result on screen as if it were current
- Repro: after a successful Evaluate, make the catalog fetch fail (`B.setCatalog(Promise.reject(new Error("HTTP 404")))` + fetch override for `catalog.json`), press Evaluate. Missing panel appears ("data/catalog.json ... HTTP 404") but headline, win %, per-card contributions and source line still show the OLD result ("Simulation, 2000 fights"), stale=false. Stage strip says `done,done,skipped,skipped` (fast model shows "done" although it threw).
- Cause: `evaluate()` never clears `#result` except in the two early-return cases (`app.mjs:194,196`); in the catch blocks `#noteBridgeError` (`:207,226,326`) the old result survives, and `this.#stage("fast", stop() ? "stopped" : "done")` (`:209`) runs after a caught error. Same applies to any engine error mid-run.

### 6. MEDIUM - Keyboard focus is lost whenever a setting is changed in the panel
- Repro: open "Settings" in the window, focus the `tactics` select (or `zoneRadius` number input), change it (`change` event). `document.activeElement` becomes `<body>`; the whole window is re-rendered (`settingChanged` -> `render()`, `app.mjs:101-105`) and the element is replaced (`stillThere:false`). `_onRender` only restores focus for `[data-ctl]` buttons (`:534-537`).
- Impact: keyboard-only and screen-reader users lose their place after every settings change (Chrome fires `change` on each arrow key for a closed select, so arrowing through options kicks focus out after the first step).
- Fix idea: remember `document.activeElement.dataset.setting` and refocus it in `_onRender`, or patch values in place instead of re-rendering.

### 7. LOW - Non-GM can call `api.scan()` and `api.status()` (and the module registers settings for everyone)
- Repro as `Test Gracz 1` (logs in without password): `game.modules.get("invincible-balancer").api` exists; `open()`/`evaluate()`/`toggle()` correctly refuse with "Only the GM can open the Encounter Balancer." and the scene-control tool is absent, but `await api.scan()` returns all 7 items including hostile actors' Health/Resolve and the full `actorData` snapshot (`module.mjs:38`, no `isGM` check), `api.status()` also works.
- Impact is limited: Foundry already sends world actors to every client (player had `permission 0` on Battle Beast but `game.actors.getName("Battle Beast")` was readable), so no new data leaks, but it is a convenient aggregation and not gated. The client-scope settings are also registered and shown in every player's settings screen.
- Fix idea: gate `scan/status/evaluate` on `game.user.isGM`, register settings only for GM or `config: game.user.isGM`.

### 8. LOW - Misleading notices when tokens exist but were ignored
- Only-neutral scene (2 neutral tokens, setting `neutral: ignore`): notice says "No tokens with a supported actor on this scene." and the scene label says "2 token(s) ignored" without reason. Token whose actor was deleted: notice "No friendly tokens: set at least one token's disposition to Friendly." although the cause is a missing actor. The ignore reasons (`noActor`, `type`, `hidden`, `neutral`, `secret`) are recorded in `scan.ignored` (`scene-scan.mjs:194-200`) but only the count is shown (`app.mjs:513`).
- Fix idea: list ignored tokens with their reason (details/tooltip) and pick the problem text from `scan.ignored` when `items` is empty.

### 9. LOW - Advice that changes nothing is offered
- Scene with a hero zero-attribute NPC enemy and 2 heroes (Heroes crush, 100%): all five suggestions read "Hero win 100% -> 100% (target 65-85%)" ("Add 2 Health to ...", "Raise ...'s STRENGTH by 1", ...). Suggestions that do not move the win rate should be filtered or the advisor should search stronger edits (engine/advisor.mjs; UI shows them as is).

### 10. LOW - Result of another scene stays Advise-able after a scene change
- Repro: start Evaluate on scene A, switch to scene B mid-run. Finished result (A's) is shown over B's cards with the note "scene changed since this result"; Advise stays enabled (`#controls`, `app.mjs:148`: only checks `source === "sim"`), and `advise()` uses B's scan with A's sim as baseline context. Should disable Advise while `#stale`.

### 11. LOW - Cosmetic / small
- Window can be resized to 200x100: 6 px of horizontal scroll at 200 px (`scrollWidth 194 > clientWidth 188`); no `minWidth`/`minHeight` in `DEFAULT_OPTIONS.position`.
- Long names are truncated with ellipsis (`.ib-card-name`) without a `title` attribute.
- Two tokens with the same name (two "Atom Eve", two "Battle Beast") are indistinguishable in the card list.
- "N zone(s)" / "token(s)" literal plurals (`IB.Scene.zones`, `IB.Scene.ignored`), `0 zone(s)` on empty scene.
- Empty / invalid scene: progress bar shows "Finished." at 100% after an Evaluate that did nothing.
- `module.json` has no `url`, `manifest`, `download`, `bugs` (standing user preference: every module installable by manifest URL). `version` 0.0.1.
- Typing an empty/garbage value in a numeric panel field silently snaps to the minimum (200 runs) instead of keeping the old value (`settings.mjs:40` maps non-finite to default only; `""` becomes 0 -> min).

## Verified OK
- 20 sequential `await open(); await close()` cycles: hook counts identical before/after (6,7,4,8,5,2,4,14), 1 DOM node max, no instances left, no errors. Heap 95.9 -> 100.9 MB (no GC forced, inconclusive but no growth pattern).
- Real scene-control button double click (0-150 ms) ends closed with clean hooks; single clicks toggle.
- Double Evaluate (`evaluate(); evaluate()`): second run supersedes the first via `runId`, one clean result, no errors.
- Stop: during advice (worker created 1 / terminated 1), closing the window during advice and during simulation (workers terminated 2/2, hooks removed, no errors), Evaluate superseding a running Advise (1/1).
- Scenes: empty scene, only friendly, only enemy, only neutral, neutral->friendly setting, deleted actor token (ignored), actors with all six attributes 0, vehicles + minions + hero mix, hero + challenges (neutral challenge still counted by design), unlinked tokens with `delta` changes (strength 12 vs 10 reflected in the scan snapshot), `zone:Alpha` / `zone:<i>Be</i>ta` regions (3 zones, challenge outside regions clustered separately), tokens close vs far apart. No console errors.
- XSS: token/actor names `<img src=x onerror=...>`, `"><script>...</script>{{7*7}}<b>b</b>` render as text in cards, advice list (live advisor text containing the name), zone labels from region names, scene label; `window.__xss`/`__xss2` stayed 0. No triple-stash anywhere in `balancer.hbs`; the `ibt` helper returns a plain string (escaped by Handlebars); streamed rows use `textContent`. Report text is plain text.
- Settings: Foundry range does not clamp `settings.set` (raw `runs=1`, `100000`, `-5`, `NaN`, `zoneRadius=0`, `adviceBudgetMs=1/999999` are stored), but the module's `Settings.get/clean` clamps everything on read (runs 200..50000, radius 1..30, budget 2000..60000), so the engine never sees extremes. Panel input `1e9` -> 50000, `2500.7` -> 2501.
- Settings choice labels are raw keys in the registration but Foundry localizes them on render (checked in Settings config: "Balanced / Aggressive / Cautious").
- Catalog fetch failure: handled, lists missing `data/catalog.json` with the HTTP error, no throw; recovers on the next Evaluate (cache reset). (But see finding 5.)
- Scene change mid-run: run finishes, result flagged stale, no errors.
- Window sizes 320, 480, 800, 1600 (clamped to 1024): no horizontal overflow.
- Non-GM: scene-control tool absent, `open/evaluate/toggle` refused with a localized warning, no window, no hooks registered.
- Language: en/pl key sets identical (178), placeholders identical, only `IB.Settings.minions.system` equal in both.
- Accessibility by reading template/CSS: `role=meter` with aria-valuetext, labelled `<progress>`, buttons are native, visible focus ring, text labels for sides, live region only for the final announcement. Focus move to Stop at run start and back at the end works (earlier live tests) except for finding 6.

## Unverified suspicions
- Language switch mid-run: Foundry needs a reload for a language change, so the window cannot change language live; I did not test a reload mid-run. `uiLang()` is read when the advisor result is mapped, so a pending run keeps the old language only until reload.
- Module disable/enable: needs a world reload; hook cleanup on disable relies on the page reload, nothing tested.
- Real clipboard copy with a real click (only reports from earlier live tests; programmatic click is refused by the browser). Large reports with 100 tokens not tested.
- Live combat with statuses (`slowAction`, stun) and real initiative values only exercised with a plain started combat; yze-combat raised unhandled rejections (`Cannot use 'in' operator to search for 'turn' in undefined`) on `startCombat`/`nextTurn` for my programmatically created combat; not caused by this module but the window kept working.
- Hex grids / gridless scenes: clustering uses pixel / `grid.size`; not tested.
- Token elevation / flying status mapping (`altOf`) not exercised live.
- 100-token scenes: the post-freeze behaviour (what the window shows when slices finally complete) was not observed because I reloaded the tab.
- Advisor with the ~60 s budget and very long runs (`Keep searching` x2 up to 60 s) not tested here.

## Test data / cleanup
Created and removed: scene `ZZ Bughunt` (with its tokens, 2 regions, up to 100 tokens), actors `<img onerror>` XSS hero, `"><script>` XSS npc, `ZZ Temp`, one combat (deleted during the test). Modified and restored: client settings of this module back to defaults (runs 2000, zoneRadius 3, adviceBudgetMs 6000, autoReevaluate off, tactics balanced, neutral ignore); `Doctor Legacy.system.biography` was edited to trigger hooks and was set back to an empty string (original value not recorded, other non-imported actors have an empty biography, so empty was assumed). Kept: users Test Gracz 1/2, `IB Test Scene` (7 tokens, as found, active/viewed again), the 6+ original actors, the pre-existing empty combat `K4osRqoZSfHXxLZR`. Foundry was not restarted; I reloaded the browser tab several times. Note: the built-in browser shares one session cookie, so logging in as Test Gracz 1 in a second tab switched the first tab's session to that user on its next reload (I re-logged in as `claude`).
