# Fast model, calibration, advisor, report (engine/model.mjs, calibrate.mjs, advisor.mjs, report.mjs)

Own files: `engine/model.mjs`, `advisor.mjs`, `report.mjs`, `calibrate.mjs`, `test-model.mjs`, `test-advisor.mjs`. Run: `node engine/test-model.mjs` (~45 s, includes a 5000-run Battle Beast simulation and three fresh 40-encounter families),
`node engine/test-advisor.mjs` (~60 s), `node engine/calibrate.mjs [--n 300 --runs 300 --seed 7 --powers --challenge --wounded --distant --multi --tempo --cache file.json --fit --only key1,key2 --fit-challenge --keep-cal --refit-cal --params '{json}' --pool a.json,b.json --held c.json]`
(`--pool` / `--held` take paths with forward slashes, `C:/...`, when run from Git Bash).

## 1. model.mjs: `rateEncounter(input, params?)`
Input = what `simulate`'s `build()` returns (`{ map?, combatants, challenge?, challenges? }`, CURRENT Health / Resolve). Challenges are read exactly as the engine reads them: `challenges[]` (any number) wins, the single `challenge` is only the fallback (`createState`: `challenges ?? [challenge]`). Input is cloned, never modified; no map = everybody in one zone. Public shape unchanged
(`features` gained `pD` and `pLeft`); `params.core = "fluid"` runs the previous expected-value fight (kept for comparison and for challenge objectives).

Layers:
1. **Profiles.** Every combatant goes through the engine's own setup (`createState` -> `prepare` hooks of the effect models) on a clone, then `api.offers(c,{all:true})` is read: attack offers with damage
   become `{pool, damage, defence (block/dodge/none), reach/range}`; the strongest melee blow is the counterattack damage; the builtin grapple offer marks a fighter that can grab; an offer labelled
   "extra full action" (Quickness) is one more action per round for 1 stress; other model offers become "swing" values from their `score` hints (Health points, weight `utilW`).
2. **Pair maths** (exact). `hitProbs(a, d, w)` = P(attacker net sixes >= 1 / >= 2) and P(defender wins by >= 1 / >= 2 sixes) from the six-count distributions, ties fail, optional
   push-on-failure with share `w`. Damage after the single best armor, Double Damage on the second net six (`dblP`), charge needs distance >= 1, -3 dice under minimum range, minion groups
   (+1 die per helper, 10 per group, damage = members lost), `speed N` = N actions.
3. **Distribution core (`dfight`, default).**
   - State: a discrete Health distribution per combatant from its CURRENT Health (members left for a minion group); a rallyable share of the "out" mass for heroes / major NPCs; Resolve as an
     expected value (pushing stress, banter stress, plain NPCs / minion groups leave with `fleeP`).
   - A round is planned from the state at its start (targets by the tactics.mjs score: focus on hurt, threat; approach delay from zone distance; a charge is only the closing attack, afterwards the
     two stand in the same zone and fight with slugfest; a target that can already shoot does not walk into melee) and resolved action by action in `orders` initiative orders (a shuffle and
     its reverse, so every pair of actors acts first exactly half of the time); the marginals are averaged at the end of the round.
   - An attack changes the target's distribution with the true hit chance (defender spends its quick action with `defUse`, once per round) and the damage distribution after armor (miss / single hit /
     Double Damage); a block that wins by surplus sixes counterattacks the attacker; a swing from a power is damage-like but never takes the last Health point. Fighters act only with the
     probability that they are still standing at their turn (`actEff` = share of actions that really go into the planned attack).
   - Marginals are CONDITIONAL on "the fight is still running". When the probability that a whole side is out grows (shared-luck one-factor model with `corr` for the correlation between members, 5 Gauss-Hermite
     nodes) that mass ends the fight (`settle`), the side's marginals are conditioned on not being all out, the running mass shrinks. Consequence: the first hit of a 1-Health duel decides it
     before the other fighter acts (1v1 at 1 Health each = 0.50, hero at 1 Health vs a healthy foe = 0.04-0.07, as in the simulator).
   - Crits / rally folded into broken-state probabilities: a hero or major NPC brought to 0 keeps a rallyable share P(D6 + excess damage < 9) that comes back at 1-2 Health with the PRESENCE rally chance
     (`rallyUse`) while a team mate still stands; plain NPCs are simply out (book "Broken NPCs"). No flat Health multiplier (the old `heroHp` / `npcHp` apply to the fluid core only).
   - Help From Others (`helpUse`, off after fitting), counterattack, area attacks, Quickness, heals and swings are in; grapples follow the default policy's valuation (`planGrapple`: legacy floor
     `p * grapLegacy * (1 + threat / 4)` or `p * hold * (denied threat + own gain + allies' gain) - hurdle`, compared with the policy's own attack score incl. the finisher bonus). A held foe can only
     break free (STRENGTH vs the holder's, quick action), is restrained (+2 dice, no block / dodge); the holder's action becomes an undefended slugfest blow.
   - Output: P(heroes win), P(enemies win), the undecided remainder (round cap 30), expected rounds, expected final Health shares (`margin` = heroes' share minus enemies' share), undisturbed
     time-to-kill of both sides (a muted run of the same core), per-combatant expected Health lost / damage dealt / P(out).
   - `pWin = sigmoid(bD logit(P(heroes win | decided)) + bL ln(Te / Tf) + bM margin) * (1 - leftW * pLeft) * P(challenge)^pBlend`. b0 = 0 on purpose (two identical sides rate 0). The margin is the
     strongest single feature; the raw core probability alone is sharp in the tails and needs `bD` ~ 0.1 (a mean-field model of 5-10 interacting fighters is always overconfident).
3b. **Engagement phase** (distance, 2026-10-27; the 'opponent one zone away' fix). Positions are static, so a pair is either engaged (same zone) or not; `eng[i][j]` is the chance they stand in the same zone, kept per initiative order and averaged at the end of the round (like the grapple state).
   - Whoever has to close the distance does it WITH its attack (a move is a quick action, a charge costs the quick action too, tactics-notes 1.1). So in the order loop a *closing* blow (a charge, or a melee blow from another zone) takes the attacker's quick action: for the rest of the round it has no
     block / dodge (`used[]`, share `closeDef` 0.67), and the pair becomes engaged. The fighter that did NOT have to move therefore gets a free blow, and the fighter that acts second at distance 1 is the one that strikes with its defence intact.
   - A fighter with a movement power (non-builtin offer of kind `move`: Flight, Leaping ...) closes with it and then strikes with a plain blow: the policy values the power's hint (10) far above a charge (traced: Battle Beast fight, `fly-base-quick` 10 vs `charge` 2.1), so no charge is offered to it (`flyNoCharge`).
     This one rule was the whole Beast gap: the model let the heroes charge (pool 9 against the Beast's dodge) while the simulated heroes fly in and grapple / slug.
   - `chargeW` weighs a charge against a plain blow when both are possible (fit 1.5, a charge is dodge-defended and cannot be countered); `fleeStart` 0.5: a plain NPC / minion group that STARTS at 0 Resolve leaves on its first turn with the policy's flee chance (tactics fleeProb 0.5);
     the fight can end on that mass at once (`settle` after the flee).
   - The static pair state described here is the fallback (`dyn: 0`, and the only mode when every fighter starts in one zone); the tempo of the approach (who steps in, who is kited) is the dynamic state of 3d.
3c. **Several challenges** (`input.challenges[]`; each has `side`: "friendly" (default, the heroes work it) or "enemy" (the enemies work it), `hazardOnly` (nobody works it, it only ticks and burns) and `required: false` (worked but decides nothing)).
   - The fluid fight keeps CR / time left / delivered per challenge. Every fighter of the right side takes the best-scoring OPEN challenge of its side (same score as the policy's objective value: pool, urgency, CR) or attacks when that beats `attackBias` x its offense:
     several challenges compete for the same workers and actions (one objective action per round; quick-action options also attack). The plan (who works what, each round) is `objPlan` for the distribution core, which removes those workers' attacks.
   - Outcome rules = the engine's `checkEnd`: a failed friendly challenge is an enemy win, a solved enemy challenge is an enemy win (a failed one is only neutralised), the heroes win when no enemy stands and every required friendly challenge is solved; hazard-only ones decide nothing.
   - `pWin = pCombat * pF^pBlend * (1 - pEn)`: `pF` = the friendly goals' chances combined (the independent product blended with the pooled-output chance, `challenge.joint` 0.33: the same fighters work all of them, so one lucky streak solves all), `pEn` = the chance some enemy challenge is solved.
     The capacity of an ENEMY challenge is weighted by the distribution core's survival of its workers (running mass x P(standing) per planned objective action): a lone weak worker that the heroes kill in round 3 does not finish a 6-round ritual.
   - Output: `challenge` (the lead one, as before), `challenges[]` (`index, id, name, side, hazardOnly, required, cr, timeLimit, p, pDone, pFail, pressure, capacity, expectedDelivered`; `pDone` = chance it is solved by its own side, `p` = chance the HEROES get what they want: pDone for a goal, 1 - pDone for an enemy
     challenge, null for a hazard), `pressure` (sum over goals minus threats: the advisor's tie-break when the win rate is saturated). `features.pCh` is now the whole multiplier `pF^pBlend * (1 - pEn)`.
   - Bug found on the way: the distribution core stopped when 'nobody can hurt anybody' (health unchanged for a round); with every fighter on an objective the first rounds are exactly that, so the fight looked undecided (pWin 0). It only stops once the planned objective rounds are over.3d. **Approach tempo** (`dyn`, 2026-10-28; runs when some opponents start in different zones, otherwise the static fight above runs unchanged). What the simulator does at a distance (traced with `tactics.planMove`, `combat.mjs`, 1v1 duels of equal fighters with a gun / rifle / Flight / Super-Speed / nothing at 0-4 zones, and per-round action histograms):
   - A fighter that can hit a target from where it stands does so and never moves (`canNow`): ranged within [min, max] (closer than the minimum = -3 dice), a charge from 1..move, a blow in the same zone. Otherwise it MOVES toward the target (quick action; a shooter stops at its maximum range) and strikes with its full action if the new place allows it. A walker that has nothing to hit even after the move walks a second time with the full action only when no foe that still has a turn can reach it (`move2`; the fit wants it off). Nothing in the policy retreats on its own.
   - A charge costs the quick AND the full action; a move + blow costs both as well (`closeDef`: share of the block / dodge lost until the next turn); a plain blow takes the full action only. Every fighter has TWO quick slots per round (the quick action, and the full action spent as a quick one): a defence costs one, a move one, so a pure walk leaves the full action free for a defence. A fighter that defended before its own turn cannot charge or move before its blow (`quickLoss`): a melee fighter at distance 1 that is shot at first loses its charge most of the time (histogram: its round-1 charge rate is 50%, not 100%).
   - Kiting exists only as `tactics.dodgeMove`: a defender that WINS a dodge by surplus sixes moves one zone per surplus six away from the attacker (any fighter with a charge offer counts as 'ranged' there, so everybody does it). Dodge-defended attacks = shooting and charges. That is why a shooter keeps a melee fighter out (gun vs melee at 3 zones: simulator 0.96 for the shooter, the melee fighter lands 1.3 damage in a whole fight) and why a melee fighter that is shot at drifts back (`retreat` weight, `roomShare`; a shooter that holds its place only has the ground behind it: `bud` = expected room left, used up by its retreats).
   - A fighter with a movement power ALWAYS closes with it first (the move offer's hint 10 beats any attack), even with a gun in reach: Flight + gun is not a sniper (`flyClose`; simulator: flier + gun vs melee 0.75, plain gun vs melee 0.96; before the rule the model had 0.88). Closing in one action is worth little by itself (flier vs walker 0.51 at 4 zones; the first version of the model said 0.70).
   - Model: every opposing pair carries a distribution over its zone distance (0..`DM` 8; one array per pair, shared by [i][j] and [j][i], kept per initiative order and merged at the end of the round like the grapple state). In each order a fighter acts on its candidate targets at the distance the pair really is at (`candTables`: best attack per distance `atK`, best attack after a move `mvK`, the no-charge variant `atNC` for a fighter whose quick slot is gone); whatever cannot attack walks toward its first target. Distance mass is moved by events [from, to, share] applied once per action to the pair and to the foes in the same zone (`addMoves` / `flushMoves`); a defender's retreat shifts its own distances (`retreatPair`). Distance bins below `binMin` are folded into the next one; an action is not spread over further targets below `remMin`.
   - Stall detection counts closing the distance as progress. `dynMute` 0: the muted undisturbed-time runs keep the static delay (cheaper, not worse). `dynAll` 1 (0 = only fights where somebody shoots or has a movement power), `forceDyn` (diagnostics: dynamic state also in one zone), `defTwice` (a defender can defend twice per round).
   - Probability bookkeeping fixed on the way (static fight too): the shared-luck sum of `allOut` can exceed the smallest member's own out mass, and `settle` then created probability (Health distributions summing to 1.1, P(out) up to 2.4 in dynamic fights). The ended mass is untouched (it is calibrated), the members' marginals are renormalised.
   - Constants (restricted fit: only the tempo constants + `closeDef`, `chargeW`, `closeFactor` and the logistic; every other constant keeps its shipped value, so fights in one zone are unchanged): `retreat` 0.4167, `quickLoss` 1, `move2` 0, `roomShare` 0.5, `closeDef` 1, `chargeW` 1, logistic bD 0.1597 / bL 0.7045 / bM 1.8164 (was 0.139 / 0.402 / 2.14). A free fit of every constant gave the tempo family 0.3pp better and the powers family ~1pp worse (powers 63: 13.6pp), so it was not shipped.
   - Duel check, model / simulator (equal 8-Health fighters; rm = gun vs melee, mb = melee vs range-4 gun, fm = flier vs melee): rm at 0 / 2 / 4 zones 0.72 / 0.82 / 0.88 vs 0.87 / 0.95 / 0.97 (static model: 0.71 / 0.67 / 0.75); mb at 3 zones 0.13 vs 0.04 (static 0.25); melee vs melee 0.50 at every distance (simulator 0.46-0.52); fm at 4 zones 0.49 vs 0.51. Gun vs melee in ONE zone is still 0.72 vs 0.87 (the gun user's damage per action is underrated; not a tempo effect, unchanged).

4. **Fluid fight** (`fluid`): expected-value rounds as before. Only used for challenge objectives (capacity of the party by the deadline -> `P(challenge done)`, which heroes spend their full action on an objective
   and therefore do not attack in the distribution core) and with `core: "fluid"`.

Labels: |adv| < 0.2 even, < 0.5 slight, < 0.8 clear, else overwhelming (+ `favors`). `advantage = pWin - pEnemy` in [-1, 1].
Output per side: `rating`, `offense`, `roundsToKill` (undisturbed), `expHealthLost`, `mvp`, `weakest`; per combatant: `offense`, `toughness`, `expDamageDealt`, `dealtShare`/`contribution`, `expHealthLost`,
`pOut` (now the distribution's P(out at the end of the fight), not a heuristic), `breaksAtRound` (round where P(out) passes 50%), `utility`; `challenge` (cr, timeLimit, pDone, pressure).

Not modelled: surprise, initiative cards of groups, knockback / slam / stun stunts beyond `dblP`, Help From Others is ignored in the final constants (the fit prefers 0), "give orders", banter beyond
expected stress, per-round power buffs that need state, hazards and challenge consequences, vehicles, `diceBonus` hooks of talents (only what `prepare` writes into armor / attributes / offers is seen),
crit penalties of the hurt (the old Health multiplier stood in for them), grapples by minions or on huge foes.

## 2. Calibration (calibrate.mjs)
Generator (`generateEncounter`): heroes 1-5, enemies 0-8 (boss or crowd), 0-2 minion groups of 3-12, rank 0-3, armor, 30% ranged weapons, zone distance 0-3 on a 5-zone line, optional catalog powers
(`--powers`: Strike, Blast, Protection, Stun, Distress, Defiance, Snare, Affliction), optional challenge (`--challenge`), and the new **wounded / lopsided family** (`--wounded`): pairings from a table
(1v3, 3v1, 1v1, 2v2, 2v3, 3v2, 1v2, 2v1, 4v2, 2v4, 3v3), enemy rank -2..+3 from the party's, every fighter at 10-100% of its max Health (12% at exactly 1), 30% with reduced Resolve, no minion groups.
New families (2026-10-27): **`--distant`** = the wounded / lopsided pairings with the sides 1-3 zones apart at the start (`dist = 1 + seed % 3`) and a quarter of the fighters with Flight or Leaping; **`--multi`** = 2-3 challenges per encounter (first friendly, then friendly / enemy side / hazard-only; marker powers "Hero Tag" / "Foe Tag" keep each challenge to its side's fighters, 35% without enemies).
Each encounter is simulated 300 times (simulation noise alone ~2.5pp); the model's `pWin` is compared with the simulated hero win rate. `--fit` coordinate-searches the constants (`DIST_KEYS`) and refits
the logistic (`bD`, `bL`, `bM`); `--pool` fits on cached datasets pooled, `--held` reports held-out sets with the fitted constants.

Datasets used (300 runs each; regenerated with the engine of 2026-10-27, scratch copies are not kept in the repo: `node engine/calibrate.mjs --n N --seed S [family flag] --cache f.json`): FIT plain seed 71 (n 400), wounded 74 (400), challenge 72 (200), powers 73 (200), distant 75 (400), multi 76 (300). HELD-OUT (never fitted): plain 61 (200) and 81 (250),
wounded 64 (300) and 82 (300), challenge 62 (120) and 83 (150), powers 63 (120) and 84 (150), distant 65 (300) and 85 (300), multi 66 (200) and 86 (200).
Fitting recipe used: `--fit` on the pooled plain + wounded + powers + distant sets (DIST_KEYS incl. the new closeDef, chargeW, fleeStart), then `--fit-challenge --keep-cal` on challenge + multi (outputMult, attackBias, pBlend, joint), then `--refit-cal` on all six fit sets for the logistic (bD, bL, bM).

RMSE of the hero win rate in percentage points (before = the previous model with its previous constants, re-run on the same regenerated datasets; for the multi-challenge sets 'before' is what the old model saw: only the lead challenge, no sides / hazards = the old bridge input; after = this version):

| set | before | after |
|---|---|---|
| held-out plain 61 / 81 (pooled n=450) | 9.3 / 12.3 (10.9) | **9.3 / 11.8** (10.8) |
| held-out wounded + lopsided 64 / 82 (pooled n=600) | 10.7 / 10.2 (10.5) | **10.4 / 10.0** (10.2) |
| held-out challenge 62 / 83 | 7.2 / 8.2 | **6.6 / 8.4** |
| held-out powers 63 / 84 | 13.2 / 11.3 | **11.8 / 11.2** |
| held-out wounded + lopsided at distance 65 / 85 (new) | 12.2 / 11.2 | **11.2 / 9.8** |
| held-out multi-challenge 66 / 86 (new) | 40.7 / 36.5 (bias +26 / +24pp: the other challenges are invisible) | **10.0 / 9.8** (enemy-challenge fights 10.3 / 8.1) |
| fit sets: plain 71, wounded 74, challenge 72, powers 73, distant 75, multi 76 | 9.7, 9.3, 6.8, 11.9, 10.0, 39.4 | 9.0, 9.8, 6.6, 11.5, 9.4, 10.5 |

Every held-out family is under 12pp (target; the plain set seed 81 was 12.3 and is 11.8). The wounded fit sets got ~0.5pp worse than the previous fit because `push.hero` was put back to 0.75: the fit wanted 1.0, but that made 'more heroes' non-monotonic at the top (test 'adding heroes raises the advantage').
Fitted constants that moved (all in MODEL_PARAMS): `focus` 1.33 -> 0 (target selection by hurt share no longer helps), `corrMute` 3 -> 0, `rallyUse` 0.5 -> 0.33, `banterUse` 0.67 -> 0.83, `push.minions` 0.75 -> 0, new `closeDef` 0.67, `chargeW` 1.5 (the grid's upper bound), `fleeStart` 0.5, `challenge.joint` 0.33, logistic bD 0.139, bL 0.402, bM 2.14 (b0 stays 0).

Pairwise ranking agreement (two encounters whose simulated win rates differ by more than 25pp, the model puts them in the same order): held-out sets 97.0-99.9% (plain 99.2 / 98.3, wounded 99.5 / 99.3, challenge 99.9 / 99.1, powers 98.1 / 98.6, distant 99.2 / 99.5, multi 99.1 / 97.0).
Bias: plain -0.5pp, wounded -3pp / -2pp, distant -2pp, multi -0.1 / -0.9pp. Sim win < 25%: RMSE ~6pp; sim win > 75%: ~7pp; the 25-75% band is still the weak zone (RMSE ~15pp).
Fresh 40-encounter families in test-model (150 runs, noise ~4pp): plain seed 91 RMSE ~13pp, wounded 92 ~11pp, distant 93 ~8pp, multi 94 ~8pp.
Residual by distance (distant set before the starting-Resolve fix): distance 1 8pp, distance 2 14pp (the unmodelled tempo effect), distance 3 11pp; 3v3 and 1v1 are the weakest pairings.

### Approach tempo calibration (2026-10-28, `--tempo`)
New family **`--tempo`** (`calibrate.mjs`): the wounded pairing table (1v3, 3v1, 1v1, 2v2 ... 3v3) at full Health, enemy rank -1..+1, **2-4 zones apart** (`dist = 2 + seed % 3`), 40% of the fighters with a ranged weapon (point blank [0, 2-4] or a minimum range [1, 4-6], damage 2-4), 25% with a movement power (Flight, Leaping, Super-Speed), one minion group (3-8) in 20% of the encounters. Strata `distance 1..4` and `tempo set` were added to the report.
Datasets (300 runs each): FIT tempo 77 (n 400), 78 (n 300), distant 75, wounded 74, plain 71, powers 73 / 93 / 94 (n 200 each; the powers sets are in the fit so the tempo state cannot hurt them), challenge 72 and multi 76 for the challenge fit; HELD-OUT tempo 67 / 87 / 97 / 107 / 117 (n 160 each, five seeds), distant 65 / 85, wounded 64 / 82, plain 61 / 81, powers 63 / 84, challenge 62 / 83, multi 66 / 86.
**The simulator changed under this work** (other agents edited `effects/control.mjs`, `effects/modification-movement-sensory.mjs` and the challenge handling at ~00:11 on 2026-10-28): the original model on the challenge sets went from 6.7 / 8.6 to 11.3 / 12.7pp and on multi from 10.0 / 9.8 to 14.0 / 17.2pp with no change of its own. The table below therefore uses datasets regenerated with the engine of 2026-10-28 for every held-out set; before = the model of 2026-10-27 with its constants, after = this version.
Recipe: generate all sets (`node engine/calibrate.mjs --n N --seed S [family flag] --cache f.json`, forward slashes), then `node engine/calibrate.mjs --pool tempo77.json,tempo78.json,dist75.json,wound74.json,plain71.json,pow73.json,pow93.json,pow94.json --fit --only retreat,quickLoss,move2,roomShare,closeDef,chargeW,closeFactor --held <held files>` (2 rounds; the logistic is refitted, the other constants stay). A fit of every constant (`--fit` without `--only`) improves the tempo sets 0.3pp but costs the powers sets ~1pp (powers 63: 13.6pp); the powers family alone wants the older constants. Not refitted: the challenge constants (a refit on the changed engine, `--fit-challenge --keep-cal` on challenge 72 + multi 76, brought challenge 62 / 83 to 8.1 / 8.9 but made 'a second friendly challenge lowers the odds' and 'a challenge that is not required does not decide the fight' fail by saturating the odds: not shipped).

| held-out set (fresh engine) | before | after |
|---|---|---|
| **tempo 67 / 87 / 97 / 107 / 117** | 11.0 / 12.4 / 13.2 / 12.3 / 11.6 (pooled n=800: 12.1) | **9.8 / 11.5 / 10.7 / 10.9 / 9.1** (pooled 10.4) |
| tempo pooled by distance 2 / 3 / 4 | 10.5 / 13.4 / 12.2 | **8.4 / 11.8 / 10.9** |
| distant 65 / 85 (pooled n=600) | 11.2 / 9.8 (10.5) | 10.7 / 10.4 (10.6); distance 1 / 2 / 3: 7.7 / 13.1 / 10.1 before, 8.2 / 13.1 / 9.8 after |
| plain 61 / 81 | 8.7 / 11.5 | 9.2 / 9.9 |
| wounded 64 / 82 | 10.2 / 10.2 | 10.2 / 10.1 |
| powers 63 / 84 | 11.8 / 10.7 | 12.3 / 11.6 (fit sets 73 / 93 / 94: 11.7 / 10.7 / 10.7 after, 11.7 / 11.6 / 11.5 before) |
| challenge 62 / 83 (engine changed) | 11.3 / 12.7 | 11.2 / 12.2 |
| multi-challenge 66 / 86 (engine changed) | 14.0 / 17.2 | 14.0 / 17.0 |
| fit sets: tempo 77, plain 71, wounded 74, distant 75 | 11.5, 8.7, 9.9, 9.5 | 10.2, 9.0, 8.6, 9.8 |

Reading: the tempo family is under 11pp on three of the five held-out seeds and 10.4 pooled (87: 11.5); every distance >= 2 stratum of it improved by 1.6-2pp. Distance 2 of the distant set (13.1pp, wounded / lopsided pairings with several fighters at 1-2 Health) did not move: those fights are decided by who lands the first hit on a 1-Health fighter and by Resolve / flight chances, not by the approach. Powers 63 / 84 lost 0.5-0.9pp (12.3 / 11.6: 63 is 0.3 over the 12pp line; the original model needs constants fitted on the powers sets themselves for 11.8). The challenge / multi sets are above 12pp for the old and the new model alike because the engine moved; they need a recalibration by whoever owns the challenge model (recipe above).

Where the remaining tempo error sits (five held-out tempo sets, rmse by group, dynamic vs static fight with the same constants): 1v1 9.9pp (static 14.2), 2v2 16.3 (18.6) and 3v3 16.3 (19.4) = balanced mid-size fights with several shooters, still the weak zone; both sides armed 12.0 (14.3), one armed side 9.3 (10.0); 1 / 2 / 3 movers in the encounter 10.2 / 11.2 / 12.1 (12.1 / 13.3 / 15.4); no movers 10.0 (9.9); three shooters 13.1 (14.8).

Battle Beast at 1 Health vs Invincible + Atom Eve (book actors via the adapter, 5000-run simulation; the Beast in the same zone / one zone away / two zones away):

| | simulator | model before | model after |
|---|---|---|---|
| same zone | 0.210 | 0.255 | 0.241 |
| one zone away | 0.180 | **0.427** | **0.222** |
| two zones away | 0.268 | 0.427 | 0.222 |
| 3 Health, same zone / one away (3000 runs) | 0.187 / 0.166 | 0.283 / 0.464 | 0.268 / 0.252 |

What the trace showed (the question 'why do the simulated heroes spend the first round flying'): at distance 1 the policy's per-offer scores are Invincible `fly-base-quick` 10, `charge` 2.1, `wreck` 1.8; Atom Eve `fly-base-quick` 10 (then 'give orders' / Barrier); the Beast `wreck` 20 > `leap-base-quick` 10. A movement power carries a constant hint of 10 (the effect model's move offer),
so a fighter with Flight / Leaping always closes with the power (quick action) and then strikes with its full action (slugfest / grapple, no charge); the model had offered the charge with 9 dice against the Beast's dodge, which is why its heroes did so much better at distance than at distance 0. The Beast itself is the same: both are in melee range after the first move, with no defence left for the mover.

Findings about the simulator that explain most of the residual error (from `engine/tactics.mjs` and logs, relevant when reading disagreements):
- Grapples are everywhere: 73% of the generated fights contain at least one, 3.4 grab attempts and 2.8 break-free actions per fight; the error of the fast model correlates with that count (RMSE 15.8pp when
  more than 2 break-free actions per fight, 5.6pp when none, before the grapple model was added). The default policy grabs whenever its legacy floor `1.2 * p * (1 + threat / 4)` beats the best attack,
  i.e. whenever damage is hopeless (armor). A grabbed foe loses its attacks and all defence. The model now copies that valuation; with the policy's own constants it grabs about twice as often as the
  simulator, so the fit lowered the weight (`grapW` 0.27, `grapHurdle` 0).
- Rallies (~3 per fight), banter (~3) and "recover Resolve" take a large share of the heroes' actions: `actEff` ~0.9 and the shared-luck factor stand in for them.
- Quickness (Battle Beast, Invincible): the Beast takes its extra full action in the same turn as its first one; heroes mostly use the quick variant.
- Between very different Health / armor the fights last 20+ rounds (armor 2-3 against Damage 2-3): the outcome then depends on Resolve, banter, rallies and flight; the model's P(undecided at the cap) is
  a draw chance (`pLeft`).
- The previous model's iteration notes still hold: ensembles over perturbed Health and extra logistic features (counts, offense, Health totals, the old fluid prediction) give at most 0.3pp now.

Model-side bugs found and fixed on the way: a charge was allowed in every round without delay (the sim only charges to close the distance); a utility "swing" could kill a 1-Health foe; the 2nd round
of a Quickness user was a separate initiative card; `hitProbs` gained the counterattack tails. Effects of known-simulator quirks on calibration: `dev/integration-bugs.md` (stack overflow with two
score-hinting powers; objectives offered to enemies, fixed in the core since).

## 3. Runtime
- model with the approach tempo (2026-10-28, quiet machine, 5 v 5 incl. build, min of 30 batches): same zone 1.7 ms (unchanged: the static fight runs when nobody is apart), unarmed fighters 1 / 3 zones apart 1.9 / 2.3 ms, fighters with guns 1 / 3 zones apart 2.6 / 2.4 ms (the static fight: 1.6 / 1.7). test-model asserts < 2.5 ms for the same zone and < 3.5 ms for the armed distance cases (best of six batches); on a loaded machine every number doubles. What it costs: distance bins, retreat shifts and the second quick slot; retreat alone is ~40% of the extra.
- model (2026-10-27, after the engagement state and the challenge lists): 5 v 5 1.5-1.6 ms warm in the same zone, one zone away or three away (asserted < 2.5 ms; 1.3-1.5 ms in test-model), 5 v 5 + 10 minions 3-4 ms (asserted < 15). Earlier figures: 5 v 5 about 1.2-1.6 ms per rating once warm (2-2.5 ms on the first calls), 5 v 5 + 10 minions 1.7-3.5 ms, 1v1 0.7 ms (was 0.2-0.6 ms; asserted < 2.5 ms for 5v5 and < 15 ms with minions);
- simulator: 0.8-1.3 ms per plain fight (up to 6 ms with powers), i.e. 250-400 ms for a 300-run evaluation: the model is still ~200x faster per evaluation;
- advisor: ~1.5-3.5 s (600-run baseline + up to 8 confirmations x 400 runs per step, up to 4 steps); report: ~2.5 s with 1000 runs + advice.

## 4. Advisor (advisor.mjs)
`advise({ input, mode: "balanced"|"hard"|"easy", band?, editSide: "enemy", simRuns: 400, maxConfirm: 8, maxSteps: 4, maxSuggestions: 5, seed, alwaysSuggest })` -> `{ baseline: {sim, ci, model, ...}, band, suggestions[] }`.
Bands (hero win): balanced 40-60%, hard 25-40%, easy 70-85%. Edits (single steps, enemy side + EVERY challenge): minions +-1..8, add / remove a fighter, attribute +-1, armor +-1, Health +-2/3, power level +-1 step,
per challenge: time limit +-1..5, CR +-1..8, add a copy, remove it (descriptors carry `challenge: <id>`; see dev/advisor-notes.md). Each step: rate all edits with the model, shift by the model's local bias at the current point (x0.85), send the 8 best (max 2 per target) to the simulator; if none lands
in the band, continue from the confirmed edit closest to it (a win rate stuck at 0 / 100% also counts the model's predicted movement). Several steps on the same knob merge into one edit (`mergeEdits`).
Suggestion = `{ edits[] (plain descriptors for applyDescriptors), text:{pl,en}, reason:{pl,en}, cost, before:{sim,model}, after:{sim,ci,model,draw,rounds}, inBand }`, sorted: confirmed in band first, then closeness to the band centre and cost.
`applyDescriptors(input, suggestion.edits)` rebuilds the edited encounter (test: same descriptors + seed reproduce the confirmed win rate exactly; an independent 1500-run simulation lands in the band +- 5pp).

## 5. report.mjs
`buildReport({ input, runs, seed, mode, band, withAdvice, withSim })` or `makeReport({ model, sim, advice, input })` -> plain JSON: `advantage` (score, label, pl/en text), `win` (friendly/enemy/draw, ci95, runs, model),
`rounds`, `heroes[]` / `enemies[]` (expected Health lost, share lost, pBroken / pDying / pDead / pOut from the simulation, offense, toughness), `risk` (any hero out, expected heroes out, all out, any dying; exact joint numbers
when the simulation kept its results), `mvp` / `weakest` per side, `challenges[]` (one per challenge of `input.challenges[]` / `input.challenge`: `index, id, name, side, role` = goal | threat (enemy side) | hazard | optional, `hazardOnly, required, cr, timeLimit, p, pDone, pFail, source, modelPDone, pressure`; `pDone` per challenge from the simulation's per-run results when the simulation was made with `keepResults` (buildReport does), otherwise the model's; `p` = chance the HEROES get what they want: pDone for a goal, 1 - pDone for a threat, null for a hazard), `factors` (model per combatant), `sides`, `advice[]`, `notes[]` (pl/en).
Without a simulation the same fields come from the model (`source: "model"`).

## Known gap (end of 2026-10-28)
Challenge family RMSE 11-12pp and multi 14-17pp: the model was calibrated before the simulator moved to the book challenge clock ("endOfRound"). Fixture "tight pair" in test-model.mjs: model 0.41 vs simulator 0.76. Needs a challenge recalibration (calibrate.mjs --only challenge keys).
