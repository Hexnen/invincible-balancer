# Fixes after dev/bughunt-module.md (module agent)

Tests: `node scripts/test-app.mjs` 81/81 (real `scripts/sim-worker.mjs` runs inside a Node worker_thread through `scripts/test-worker-shim.mjs`), `node scripts/test-scan.mjs` 144/144. Live results: dev/live-test-report.md "Live test 4".

1. HIGH large scenes: the fast model and the Monte Carlo run in `scripts/sim-worker.mjs` (Web Worker), driven by `engine-bridge.createRunner()` (init / fast / sim -> one calibration fight, reply `calib` / go -> ~120 ms slices with `progress`). Stop = `shouldStop` polled every 100 ms -> `worker.terminate()` (live: 62-78 ms, even inside a 32 s fight). The main thread only converts tokens (`toCombatants` now yields every ~30 ms). Scale guard in `app.mjs` (`SCALE`: warn above 40 tokens or an estimate above 45 s, hard cap 300 s of estimated cost, "sample fewer" aims at 20 s, min 3 runs): dialog Sample fewer / Run N / Cancel with the estimate, a notice with the numbers afterwards, headline total uses the sampled number. Without a Worker the same API falls back to `simulateChunked` (now: first slice 1 fight, min 1 fight per slice, `onCalibrated`).
2. Concurrent open/toggle: `module.mjs` creates the instance synchronously after the lazy import, shares a `pendingOpen` promise, `close()` waits for it, `toggle()` sees it.
3. Combat/scene observation: new `scripts/relevance.mjs` (pure) hooks create/update/delete Combat, Combatant, Actor, ActiveEffect, Item, Token, Scene, Region + canvasReady. The "Fight in progress" line follows the tracker without Evaluate.
4. Only documents on the viewed scene (scene tokens, their actors/effects/items, the scene, regions, the combat of this scene or a sceneless one) and only fields the scan reads (denylists: biography, ownership, folder, flags, duration ticks...).
5. Failed Evaluate: result cleared unless a fresh one of this run exists, stage `failed` (new state, red), progress text "Failed.", error / missing panel shown.
6. Settings focus: `#focusSetting` restored in `_onRender`; empty / garbage number input keeps the old value.
7. Smaller: non-GM `api.scan()/status()` refuse; "no tokens" notice lists why tokens were ignored (`IB.Ignored.*`) + tooltip on the scene label; plural-aware `tn()` (`IB.Scene.zones`, `IB.Scene.ignored`: one/few/many/other in pl); no-op advice filtered (pct(winAfter) == pct(baseline)), own empty message `IB.Advice.noEffect`; Advise disabled while the result is stale / belongs to another scene (API `advise()` re-evaluates instead); card names have a `title`; duplicate token ids get unique keys in `scanScene` (`out.duplicateIds`; bughunt-engine 13).
8. module.json: NO `url` / `manifest` / `download` / `bugs` added (no repository exists yet, and inventing one is not allowed). LEAD TODO after creating `Hexnen/invincible-balancer`: add url `https://github.com/Hexnen/invincible-balancer`, manifest `.../releases/latest/download/module.json`, download `.../releases/download/v<version>/module.zip`, bugs `.../issues`, then release + tag `foundry` (see the foundry-vtt-module skill).

## Not done / notes
- No minWidth/minHeight on the window and same-name tokens are still indistinguishable on the cards (cosmetic, bughunt 11).
- Registering settings only for GMs not changed (settings stay registered for everyone, client scope).
- Hook-based staleness does not look at embedded Items of unlinked token actors beyond `updateToken.delta`.

## Requests to engine
- Engine cost per fight is super-linear (100 tokens: ~10 s in Node, ~32 s in the hidden browser pane; 46 tokens 0.8 s). A cheaper path for big scenes (e.g. cap the number of simultaneous attackers considered per fight, or aggregate minion-like NPCs) would make 100-token scenes usable; today the guard samples ~3-9 fights.
- bughunt-engine item 1 (advisor first batch 10 fights) is still relevant for Advise on large scenes (the advisor worker is terminated on Stop, so the UI stays fine, but it returns nothing).
