# Integration bugs (append only, one heading per agent)

## Adapter / corpus agent (engine/adapter.mjs, engine/corpus.mjs, engine/test-corpus.mjs), 2026-10-27

Found by `node engine/test-corpus.mjs` (145 book actors, 200 mirror fights each + every hero vs 5 references). Re-run it to refresh dev/corpus-report.md.

### OPEN: infinite recursion between Stun's offer score and the tactics policy (RangeError)
- Files: `engine/effects/attack-defense.mjs` ~line 264-268 (`score` of the shooting/attack offers: `lost = (x) => effect === "stun" ? ... st.api.policyOf?.(x)?.bestFull?.(st, x) ...`), `engine/tactics.mjs` `bestFull` (line ~255) -> `scoreOffer` -> `offer.score`.
- Input: mirror fight of the book actor "Mauler Twin" (Blast, Stun, Affliction, Distress), any seed, e.g. `mirrorBuild(actor, index)` in engine/corpus.mjs. Also any fight where BOTH sides own Stun.
- Expected: a score estimate always terminates (the value of the turn a stunned target would lose is a number).
- Actual: stun `score(x)` calls `bestFull(target)`, which scores the target's own Stun offer, which calls `bestFull(attacker)` ... -> `RangeError: Maximum call stack size exceeded`; in non-strict mode it surfaces as 4 caught model errors `power:Stun|Blast|Affliction|Distress.offers` and in `runFight` as a thrown exception (200 of 200 fights).
- Suggested fix: a re-entrancy guard (e.g. `state.cache.inBestFull`) that makes the nested call return the fallback 4, or skip Stun/stun-effect offers inside `bestFull`.

### Seen in earlier runs, NOT reproducing any more (kept for the record)
- `api.spawn(group)` in `engine/combat.mjs` iterated `group` while `engine/effects/control.mjs` Summoning (spawn helper ~line 1065) passes ONE combatant: `TypeError: group is not iterable` for every fight with the Demon (npc) summoning and the heroes carrying Summoning (3128 exceptions in the first run).
- `talent Find Weakness` (`talents-drawbacks-gear.mjs` ~line 436) wrote `ar.hit.armorHalve = true` on a boolean `result.hit` (`TypeError: Cannot create property 'armorHalve' on boolean 'true'`, 254 exceptions, 18 series).

### Stalemates: mirror fights that never end (round cap 30), policy / model behaviour
These are not exceptions but make "win rate" meaningless, so the advisor should know (all 200 mirror fights each, draw = 100% unless noted):
- Dinosaurus (Dinosaurus Form not applied, base form): the two copies grapple each other and keep rolling `break free` (STRENGTH opposed) without ever using Strike/Slugfest damage; 100% draws. Grapple lock has no exit in the AI.
- Claire Voyant (Mind Control, Telekinesis, Telepathy; no damage power): the AI casts Mind Control / banters every turn, never slugfests; 100% draws. Same shape for Green Ghost and Kinetic: `Telekinesis: throw an enemy (up to 2 zones)` + `Fly` + `Barrier (self)` loop, no damaging action ever chosen.
- Monster Girl: Protection major (Armor 3) + Regeneration; a slugfest of Damage 4 deals 1 per hit and Regeneration heals it back: 100% draws. Probably real per the numbers, but the sim then needs a stalemate rule (e.g. resolve by stress / a time limit) to produce a verdict.
- Damien Darkblood (Sorcery loops: `Sorcery: prepare X` then Barrier on self/ally, Mind Control, banter) 96% draws. Octoboss 50% draws, Titan 32%, Darkwing 26%, Mister Liu 21%.
- Suggested handling: policy fallback "if no damaging offer was used for N rounds, use the best plain slugfest/shooting offer", and make `runFight` report `outcome: "stalemate"` instead of `draw` when the cap is hit with both sides standing.

### Smaller notes
- `offers[].run` result of `Hard Hitter: <profile>` puts the whole attacker object into the result (`{kind, label, attacker:{id, name, side, ... }}`), so every log line with it is enormous (log only, results are fine).
- Minions: the engine implements the BOOK rule only (1 Health per member, attack bonus through helping). The adapter option `minionRule: "system"` caps the group at 10 and sets `flags.systemMinionBonus = true` (system quirk: attack bonus = Health - 1), but nothing in `combat.mjs` reads that flag yet.
- `Signature Item` reads `ctx.item.changes` for the attribute: the adapter copies the embedded effect changes onto the power as `power.changes` and sets `power.attribute` (also fixes the pack typo key `bonus.intuiton`). The pack's own Knockout / Kid Thor Signature Item effects ALSO add +3 to the attribute VALUES (enabled effect); the adapter applies those to `attrs`, so those two heroes get the attribute bump plus the model's +dice (as the Foundry sheet would).

## Balancer model / advisor / calibration agent (model.mjs, advisor.mjs, report.mjs, calibrate.mjs)

1. **Stack overflow in the simulator with some power combinations** (not in my files). Reproduce:
   `node -e "import('./engine/calibrate.mjs').then(async m=>{const {registerAll}=await import('./engine/effects/index.mjs');registerAll();m.simulateSpec(m.generateEncounter(2100004,{powers:true}),50)})"`
   -> `RangeError: Maximum call stack size exceeded` at `offersOf` <- `tactics.mjs bestFull` <- `pol.bestFull` <- `lost()` in `effects/attack-defense.mjs:266` <- `one` <- `offer.score` <- `scoreOffer` <- `bestFull` ...
   Cause: a power offer's `score` hint calls `policy.bestFull`, which scores every offer of the actor, including the same power offer again. ~9% of random 1-2 power fighters hit it
   (single powers are fine; needs two score-hinting offers on one side). Fix idea: pass a reentrancy guard (e.g. `state.cache._inScore`) in `bestFull`, or let the hint use a cached `c.flags._bestFull` for the round.
2. **Challenge objectives are offered to every combatant, enemies included** (`combat.mjs offersOf`, block "challenge objectives": no side check). In a fight with a challenge the NPCs work the party's objective too
   ("e310002504: Work -> CR 6" in a log) and a challenge solved by the enemies counts as `challenge-won` for the heroes. If the challenge is meant to be the party's, filter by `c.side === "friendly"`
   (or by an `objective.sides` field). My fast model assumes heroes only; `calibrate.mjs --challenge` works around it by tagging the objective options with a power only the heroes carry.
3. `api.offers(c, {all:true})` returns builtin offers (`banter`, `orders`, `recover`, `rally`, grapple...) mixed with model offers: the fast model recognises builtins by `offer.builtin` and ids; a model offer that also sets `builtin:true` would be skipped by it.

## Attack/Defense/Control integration agent (engine/combat.mjs edits, all marked `[ad-control]` in the source)
Each is a contract mismatch that could not be fixed on the effect side. Effect-side fixes are listed in scenario-report-ad-control.md.
1. `hook()` / `createState`: `ctx.api` was never set (modifyIncoming / armorBonus / diceBonus have no `state` argument, prepare ran unbound). Now combatants are bound before `prepare` and `ctx.api` is filled lazily; status-model ctx carries api too.
2. `declareDefense`: interrupt offers (Quick Blast, Sudden Strike, Quick Travel, Luck...) never paid their `stress` (only `execute` did). Now charged after the quick action; unaffordable (stressed out) ones are not candidates.
3. `attackFlow` spec additions: `targets` (explicit target list: several Snares, multi-zone Earthquake), `noDamage` + `onHit(state, att, t, {amount,h,chosen})` (Stun/Affliction/Snare/Light/Sound/Cold freeze...), `bonusAtHit` (Discharge), `armorHalve`, `element`, `noCounter` (Plant Control), `power`/`level` on the spec and `event.power/level/isPower` on the attacked event (Nullification).
4. `offersOf`: an immobilised (Snare, not "Immobilize Only") character was still offered grapple and weapon shooting; now only break-free / non body actions remain. `targetsFor`: `noAttackOutside` status data (Darkness Control).
5. `hook()`: status models are found by id prefix (`storm:<owner>`, `darkness:<owner>`); `nullified` status (data.names) switches the named power models off (Nullification vs passive powers).
6. `moveAction` / `execute` / `legs`: status data `moveRoll` / `exitRoll` (STRENGTH / AGILITY roll to move: storm, high gravity, darkness), `moveCostsFull` (movement is a full action) and `actionGate` (low gravity: AGILITY roll before every action or it is forfeited).
7. `roundHazards`: ran only with a challenge; hazards created by powers (Fire Control blaze) now burn without one. `toxinCheck`: an Adaptation-adapted combatant skips the toxin roll.
8. Stun recursion (reported by the adapter agent): `Stun` score called `policyOf(x).bestFull`, which scored the target's own Stun offer -> RangeError. Fixed in the effect (shared re-entrancy guard `lostTurnValue` in control.mjs); regression in scn-attack.mjs ("Stun mirror"), `node engine/test-corpus.mjs` exits 0. Only that one place calls policyOf from a score.
Not done in the core (reported): `event.type "critical"` (Luck Control crit re-roll), interrupt on top of a defence (Luck "ward" is switched off in the real core, an interrupt replaces the defence roll), counterattack Damage override (Magnetism block counters use the blocker's Slugfest Damage), summoned groups get their own initiative card only from the next round (they act once immediately).

## Mod / movement / sensory + talents / drawbacks / gear agent (engine/test-scenarios-mod-talents.mjs, dev/scenario-report-mod-talents.md)

Core edits in `engine/combat.mjs` / `engine/initiative.mjs`, all marked `MOD-TALENTS` in the code. Each was a contract mismatch that could not be fixed on the effect side. Effect-side fixes are listed per item in the scenario report.

1. `moveZones()` returned `flags.moveZones.boosted` (the 1-stress distance) for every plain move and charge -> free double speed. Now the base distance; the boosted distance only through the power's own offers (engine charges the stress).
2. `critRoll` hook was called as `{role:"victim", roll: <number>}` and never for the attacker -> contract shape `{role, roll()}`, attacker (Killer) first, then victim (Lucky Break); `addCrit(state, c, raw, attacker, bonus)`.
3. No `chooseInitiative` -> implemented in `buildOrder` + `initiative.drawOrder` (`d.choose({draw})`: draw N, keep one, return the rest and reshuffle; Combat Veteran keeps `flags.lastInitCard`, stress charged). Fast Reflexes no longer also sets `initiativeDraws` (that gave 3 cards).
4. `attackPenalty` (flag + hook) was read from the ATTACKER; the Size Alteration shrink penalty is "attacks against you" -> read from the target, hook result wins over the flag (the model publishes both).
5. Interrupt offers with `auto: true` (Camouflage / Invisibility passive spotting roll) were collected as AI candidates and never forfeited the attack -> run immediately in `declareDefense`; `event.cancel` honoured; `result.cancelled` marks an attack that was forfeited / auto-missed.
6. A "defend" interrupt offer that returned `autoMiss` / `negate` (Untouchable Speed, Quick Teleport, phase-dodge) was rolled as a defence -> `autoMiss` / `negate` / `cancel` skip the defence roll.
7. An attacker with `flags.attacksUnaware` (invisible) could still be blocked / dodged -> no block / dodge (ch.4 Unaware Opponents); the +2 dice stays in the core (the Invisibility model's own +2 removed, it counted twice).
8. `surpriseRolls` ignored `spotPenalty` (Camouflage / Invisibility -3 dice) and `stealthySurprisePenalty` (Stealthy -2) and the surprise roll carried no `purpose: "surprise"` (Streetwise).
9. Powers switched off during a fight (Gear Dependent, Power Loss, Super Suit, Alternate Form, lost Signature Item) stayed active: `buildHooks` remembers the owning power and `hook()` skips it when `flags.disabledPowers` / `disabledSources` (also `"*"`) say so.
10. `flags.grappleFree` (Extra Limb(s)): a grappler may do other actions; the holder's break-free roll is now a `resist` roll tagged `attackerKind: "grapple"`, `purpose: "hold-grapple"` (Extra Limb(s), Stretch Grapple, Subdue add dice to it). `opposedRoll` accepts `defExtra` / `extra`.
11. Counterattack after a block also fired against shooting attacks -> only when the defence result says `counterattack` (Deflection).
12. Custom stunts (`stuntBonus` hook) were applied AFTER the damage, with a result that has no `hit` object (Find Weakness / Piercing Strike crashed or did nothing) -> `apply(state, ar, api)` runs before the hit with `ar.hit`; optional `after(state, result, api)`; zero-cost stunts (`cost: 0`, `auto()`) need no extra six; `stuntBonus` gets `attackerKind`.
13. `defense: {for: ally}` (Warning Call) was rolled with the WARNER's attribute -> the warned ally rolls.
14. Broken heroes were never asked for model offers -> `offers` with `usableWhileBroken` (Second Wind); `flags.noRally` also stops the self-rally offer (Sequestered Original).
15. An interrupt that puts the attacker down (Sudden Strike, Quick Blast) did not cancel the attack -> cancelled.
16. Stressed-out NPC flee ignored `flags.noFlee` / `mustFight` (Bloodlust).
17. `flags.intangible` did not stop attacks -> attack offers removed while intangible (Prolonged Phasing).
18. `flags.hazardImmune` is now `true` or a list of hazard kinds (Life Support set a list that the core read as immunity to fire too).
19. `breakTrap` ignores the `trapped` status data (`breakAttr`, `dicePenalty`): Environment Phasing = STRENGTH roll at -2 dice.
20. `adjustPushStress` hook was called `(c, number, res)`; contract is `(c, {stress})` (Indomitable never worked).
21. `rollPool` roll info did not pass `involvesObsession`, `strangers`, `vehicle`, `grapple`, `charge` (models read them).
22. `flags.noMoveThisRound` (no-movement weapons) was never reset -> reset in `resetTurns`.

Not fixed (reported only): tactics `planMove` values a move by the attack available after it (not the gain), so a hero that can already attack wastes its quick action; the default AI never grapples; `zones.canShoot` refuses all shots from / to sky high and orbit; Full Auto weapons and Multiple Limbs (3 grapple targets) are not in the core.


## Live test agent (UI / bridge), 2026-10-27

Engine-side observations from the live run in Foundry 14.363 (full detail in dev/live-test-report.md). Not edited by me.

1. `engine/advisor.mjs` `advise()` is synchronous and takes 10-40 s for a 5-fighter scene (700 baseline sims + up to 8 candidates x 4 steps). The bridge now runs it in a Web Worker so Foundry stays responsive; a lower default `maxConfirm` / `maxSteps` or a time budget option (`opts.maxMs`) would still help.
2. `engine/CONTRACT.md` and the bridge's old call `advise(input, opts)` did not match the real `advise({ input, band, simRuns })` (threw "inp.combatants is not iterable"). Bridge fixed; the contract doc should be updated.
3. Fast model and simulator disagree strongly in a lopsided fight: Invincible + Atom Eve vs Battle Beast at 1 Health: fast pWin 0.958, sim 0.373; at 3 Health: 0.654 vs 0.36; at full Health 0.068 vs 0.0.
4. Challenge actors carry Health = CR and Resolve = 0 in this system version (time limit lives elsewhere, `slugfest` 2 = days?), so `challengeFromActor` gets `timeLimit: null` for every compendium challenge; a challenge with no time limit was "challenge-failed 100%" in my run.
5. World actors created from the compendium via `Actor.create(doc.toObject())` were renamed by the system ("Complex Investigation" -> "Challenge", "Soldiers" -> "Soldier"), so the adapter's `BOOK_BY_NAME[norm(actorData.name)]` lookup cannot match real world actors made that way (generic objectives are used).

## [state] live fight state (adapter / scene scan agent)
Engine edits in `engine/combat.mjs`, all marked `[state]`: `resetTurns(state, mid)` applies `c.startTurn` (actions already spent) in the first round; new `midOrder()` + `buildOrder(state, mid)` build the first round's order from `options.startMidRound`;
`runRound` skips surprise rolls, hazards and burning damage of the round start when mid-round (onRoundStart hooks still run) and skips entries with `done`; `takeTurn` does not give fresh extra-turn actions to the entry that keeps its spent actions (`entry.keepTurn`).
Without `options.startMidRound` nothing changes. Bridge (`scripts/engine-bridge.mjs`): `toCombatants(items, settings, scan)` passes `item.live` and returns `options.startMidRound`; fastRate / simulateChunked / advise pass it on (advisor-worker args carry `options`; advisor.mjs does not read it yet: its what-if sims start from a fresh round). Details: `dev/state-input-notes.md`.

## [gaps] combat-core gaps agent (engine/test-gaps.mjs, dev/gaps-notes.md)
All edits in `engine/combat.mjs` are marked `[gaps]` (about 45 spots: createState, api additions, applyHit vehicle branch, attackFlow full auto / no movement / vehicle dodging, canTarget `only`, offersOf objective loop + `extraOffers`, knockback fall, wreck, challenge helpers, roundHazards per challenge, buildOrder one card per challenge, checkEnd / resultOf for several challenges, takeTurn / runRound hazard hooks). `zones.canShoot` changed (same altitude in sky / orbit may shoot).
Found and fixed:
1. BUG (reported by the lead): objective offers were built for EVERY combatant, enemies worked the challenge, `ch.done` counted for the heroes. Now only `ch.side` works it (default friendly); `state.challenges[]`.
2. Hazards of a challenge stopped when the (single) challenge ended, including fires made by powers; now per challenge (`h.challenge`).
3. `Full Auto`, single use `spent` mark of the gear model, no-movement for builtin weapon offers, gear objects without the table's `bonus` / traits (adapter): completed from `engine/weapons.mjs`.
4. Knockback of an elevated character put it on the ground without falling damage; a knocked-back flier lost its altitude. Wrecking a building left its rooftop elevated.
5. `zones.canShoot` refused every shot from / to sky high and orbit, including same-altitude ones.
Note for the tactics agent: `tactics.scoreOffer` / `planMove` / `progressOf` read `state.challenge` only; objective offers of the 2nd+ challenge carry their own `score` (combat.mjs `objectiveScore`) and every objective offer has `o.challenge`. `progressOf` ignores `state.challenges[1..]` and counts vehicles in the Health sums.
Adapter note: vehicle actors (`kind: "vehicle"`, `flags.vehicle`) used to be zero-attribute combatants that took initiative and kept a side alive; they are now passive (pilot acts), so a corpus fight with a vehicle actor but no pilot behaves differently.

## Tactics agent (engine/tactics.mjs, engine/test-tactics-tuning.mjs, dev/tactics-notes.md), 2026-10-27

Core edits in `engine/combat.mjs`, all marked `[tactics]`: (1) `import { makePolicy, progressOf } from "./tactics.mjs"`; (2) `DEFAULT_OPTIONS.stalemateRounds: null`; (3) `runFight`: new option `stalemateRounds` (draw with `outcome: "stalemate"` after N rounds without a new Health low of either side) and a cap-reached draw is now also labelled `outcome: "stalemate"` (the winner is still "draw"). Nothing else in the core was touched.

Found and fixed on the policy side (details and numbers in dev/tactics-notes.md):
1. `planMove` valued a move by the whole attack that follows it and ignored that the move itself spends the quick action (and, as a second quick, the full action): a fighter that could already attack still moved, lost its block / dodge, and a reach fighter (Elongation, Duplication) stepped into melee for nothing.
2. `pol.interrupt` valued a defence by the damage it prevents, which is 0 for a grapple, so NOBODY ever blocked or dodged a grapple (the default AI hardly ever grappled, so it never showed). Duck & Weave's own score hint (`talents-drawbacks-gear.mjs` `defenceValue(ev.damage = 0)`) has the same blind spot: tactics now values model "defend" offers against a grapple with the offer's own attribute. Effect-side suggestion: let `defenceValue` use the lock value (or a constant) when `ev.kind === "grapple"`.
3. Stalemates: control / banter / grapple loops (Claire Voyant, Damien Darkblood's Sorcery, Green Ghost, Kinetic) are now broken by the stalemate pressure in the policy. The remaining 100% draws are real: Monster Girl (Armor 3 against Damage 2, a double-damage stunt does 1 and Regeneration heals it) and Dinosaurus (Regeneration out-heals the damage; base form has all attributes at 2).

Not fixed (reported): Octoboss (Summoning + Regeneration refill every round), Damien Darkblood (stacked Barrier layers: armor 3 against Damage 3 cannot be breached except by a double-damage stunt) and Darkwing (Snare / break-free loop) still draw 20-60% of mirror fights; these are board-state loops of the models, not decision errors. `scoreAttack` does not price the counterattack risk of attacking a better blocker (a FIGHTING 2 hero gives the enemy free counterattacks), which hurts low-FIGHTING heroes.

## Mod-talents agent (corpus draws, 2026-10-27)
Octoboss (48% draws) and Damien Darkblood (56%) were traced (details and ablations in dev/residual-notes.md): the effect models match the book (summon re-use only after the allies are gone, allies die with the master, one barrier / armor at a time, Quick Travel costs 1 stress). Suggestions for the tactics owner: (1) target priority should prefer the summoner (breaking it dispels every ally) over a freshly cast minion group when the group is replaced every round (Octoboss: 2/3 of attacks go to minions, 17 re-summons per fight); (2) do not keep attacking a target whose expected damage after armor is <= its regeneration (Damage 3 vs Armor 3 + Regeneration 1): use stunts / switch to a softer target or a grapple. Model edit made: Intangibility phase-walk score (modification-movement-sensory.mjs) so a hero walks to a wall it can only cross by phasing.

## Tactics agent: target selection (2026-10-27)
Mod-talents suggestions (1) and (2) are implemented in `engine/tactics.mjs` only (no `combat.mjs` edit needed): summoner preferred over its re-summoned group, futile attacks against armor + regeneration avoided when another target exists. Octoboss mirror draws 48% -> 0-1%. Damien Darkblood stays 54-56% (single opponent, Armor 2-3 vs Damage 3, free Quick Travel dodges): not a decision error, see dev/tactics-notes.md section 5. Tests: `node engine/test-targeting.mjs`.

## Offers audit (engine/audit-offers.mjs, dev/offers-audit.md), 2026-10-27
No `score` / `valid` line of attack-defense.mjs, control.mjs or modification-movement-sensory.mjs was edited. Fixed in talents-drawbacks-gear.mjs only (`[audit]`): Sniper and Hard Hitter (quick action priced by `keptQuickValue`), Pepper Spray / Taser (stun worth `lostTurnValue`), Leader (hint on the tactics recover scale). New import: talents-drawbacks-gear.mjs now imports `lostTurnValue` from control.mjs (export unchanged).

## Tactics agent (2026-10-27, Damien Darkblood draws)
No core (combat.mjs) edit. `pol.interrupt` (tactics.mjs) valued stress-paid auto-miss interrupts (Quick Travel, phase-dodge) by the effect model's flat hint (3 / 13) instead of the damage prevented, so Damien Darkblood spent 1 Resolve on every attack, even Damage 3 vs Armor 2-3 (0-1 net damage). Now priced (`shieldStress`, `shieldScarcity`); Damien mirror draws 57% -> 11-14%. Evade-by-moving offers (Untouchable Speed, Quick Teleport) are left on the model hint. Suggestion for effect owners: the flat hints in control.mjs (Quick Travel) and modification-movement-sensory.mjs (phase-dodge, evade) could be dropped now that the policy ignores them for the first two.
