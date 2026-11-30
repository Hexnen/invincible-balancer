# Tactics notes (engine/tactics.mjs, engine/test-tactics-tuning.mjs)

Owner: tactics agent, 2026-10-27. Regression tests: `node engine/test-tactics-tuning.mjs` (32 checks, ~4 s). Core edits in `combat.mjs` are marked `[tactics]` and listed in `dev/integration-bugs.md`.
The book text is not quoted; all numbers are the engine's.

## 1. What changed

### 1.1 A move is worth its gain, not the attack that follows it (`planMove`, `chooseAction`)
- Old: `planMove` returned the best attack score available AFTER the move and `chooseAction` used that as the value of the move. A fighter that could already attack scored "move, then attack" as high as "attack", spent its quick action on the move, and had no block / dodge left. With reach (Elongation, Duplication: `flags.slugfestReach`) it stepped into the enemy's zone although it could hit from where it stood.
- New:
  - gain = value after the move minus the best full-action attack available now (`full` = `bestFull`); moving AND attacking leaves no block / dodge, so it also pays `incomingFor` (the value of ONE kept quick action: damage a block / dodge prevents against the most dangerous enemy that can still reach us, plus the counterattack a block can win).
  - an attack can follow a move THIS turn only if both the quick action (the move) and the full action (the attack) are available. With no quick left the move is paid with the full action, so nothing follows. The old code counted a phantom attack there and double-moved.
  - if the enemy can already be attacked from the current position (reach, or the attack is only waiting for the next action) closing in is worth nothing (`canNow`); otherwise a destination that allows an attack next turn is worth `positionValue` (0.8) of that attack, an approach `approachValue` per zone.
  - a charge spends the quick action too: it pays `incomingQ` like a move (so reach slugfest beats a charge).
- Quick self-buffs that hint at "the next attack" (Strike's Windup) are worth nothing when the quick action would burn the full action, when no full action is left, and 0.2 when the next action is a grab (they were used 45% of the time without an attack following).
- Tests: "(1)" block of `test-tactics-tuning.mjs` (melee: attack first, quick kept; reach: slugfest, no move, no move after the attack, still approaches a far enemy; reach vs plain melee duel not worse).

### 1.2 Grapple valuation (`grappleScore`, `grappleGain`)
Value of a grab = P(grab) * (rounds held * (denied threat + own gain + allies' gain) - `grappleHurdle`), floored by the old flat formula (`params.grappleValue`, which the mod/talents scenarios still raise to force grapples).
- P(grab): the normal attack estimate with Damage 0 (+ `flags.grappleBonus`, Extra Limb(s)).
- Rounds held = min(`grappleHoldMax` 3, 1 / P(target wins the STRENGTH contest)); `flags.grappleBonus` also counts on the holder's side.
- Denied threat = (1 - P(break free)) * the target's best attack against OUR armor * `grappleDeny` (0.6) (a grappled character can only break free or use non body actions).
- Own gain = best attack afterwards minus best attack now. Afterwards = the grapple attack (no defence, +2 dice, Slugfest Damage; Windup's temporary bonus removed), or with Extra Limb(s) (`grappleFree`) every attack. The probe sets a hypothetical `grappled` status on the target so `estimateAttack` applies "restrained" (+2 dice, no block, no dodge) by itself (`withGrappled`).
- Allies' gain = for every ally that can reach the target this round: (P(hit with +2 dice, no defence) - P(hit now)) * damage, times `allyBoostWeight` (0.7).
- `grappleHurdle` (1.0 Health): measured with equal fighters a grab is a wash (equal 4/4/4 duel: 50.1% / 48.6% / 50.6% with / without grapple), so only a clear edge grapples (STRENGTH gap, Extra Limb(s), a dangerous weak-STRENGTH target, allies that profit). Without the hurdle the AI grappled in almost every melee and moved every A/B scenario baseline (see 3.).
- DEFENDING a grapple (found while testing): `pol.interrupt` valued a defence by prevented damage, which is 0 for a grab, so nobody ever blocked or dodged one (the old AI hardly grappled, so it did not show). The defender now values it by `grappleGain` of the attacker (`params.defendGrapple`), and model "defend" offers (Duck & Weave: its own hint is damage based = 0) are valued by the offer's attribute against the attacker's pool.
- The held side: `breakfree` / `release` handling is unchanged (a grappled fighter only has break free; the grappler uses `grapple-attack`).
- Tests: "(2)" block (dangerous weak-STR target is grappled and `gs > 1`; after the grab the grapple attack is available; weak grappler vs strong target values it lower; Extra Limb(s)-style fighter grapples; huge target is worth 0; no hypothetical status leaks; a STR 7 duelist that grapples wins at least as often as one that never does).

### 1.3 Stalemate rule (`progressOf`, pressure in `chooseAction`, `runFight` option)
- Progress = a side's total Health reaches a NEW LOW (healing / Regeneration that only undoes damage is not progress), somebody becomes broken, or a challenge moves. `progressOf(state).stalled` = rounds since the last progress; it is updated at every decision and by `runFight` after every round.
- Pressure (`press = stalled - stallGrace + 1`, `stallGrace` 1, max 10):
  - damaging attacks (an attack that can lower Health: not a grab, Damage > 0, effect "damage") get `+ stallAttackBonus * press` (0.8 each);
  - control offers (kinds control / debuff / utility, and attack-kind offers that do no damage: Snare, Stun, Affliction, grapple) are divided by `1 + stallDecay * press` (0.8) and by `1 + repeatDecay * k` (0.35) where k = how often this combatant chose that same offer since the last progress. Buffs, defences, healing, rally, break free, objectives and moves are exempt (Windup, Action Plan, Barrier must keep working);
  - if nothing at all is above `minScore` and a damaging attack exists, it is taken (`bestAtk`).
- Engine option (default off): `options.stalemateRounds = N` ends the fight as a draw with `outcome: "stalemate"` after N rounds without progress. `runFight` also labels a draw that hit the round cap `outcome: "stalemate"` (the winner stays "draw"). `sim.mjs` already counts `outcomes`.
- Tests: "(3)" block (a control loop draws 60% of the time without the rule, <10% with it; `progressOf` bookkeeping incl. Regeneration-like healing; the engine option; default cap labelled stalemate; the AI leaves a repeated loop offer).

### 1.4 Who strikes first (initiative / tempo) - not a bug
Traced in `initiative.mjs` / `combat.mjs`: `buildOrder` draws a fresh deck of cards 1..10 every round (book: initiative is redrawn each round), so P(the last actor of round n also acts first in round n+1) = 1/2 for two combatants - measured 0.505 in 4000 draws, no carry-over. Only round 1 is special: the surprised side gets the worst cards (10, 9, ...) and is `unaware` (no block / dodge, +2 dice for attackers) for that round.
The "last actor strikes first" effect in open-map duels is the rules plus the geometry: attacks need the same zone, a move is a quick action and a slugfest a full action. At distance 1 the one who acts first closes and hits. At distance 2 whoever steps to distance 1 gives the opponent the first attack, and there is no readied action; a surprised hero acts last in round 1, so the aggressor has to close in and the surprised hero hits first.
Measured (3000 duels, two equal 4/4/4 fighters, default policy, street map, friendly vs enemy %):

| setup | friendly | enemy |
|---|---|---|
| distance 2, no surprise | 47.2 | 51.7 |
| distance 2, enemy surprised | 46.2 | 53.0 |
| distance 2, friendly surprised | 53.0 | 46.3 |
| distance 1, enemy surprised | 50.5 | 48.7 |
| same zone, enemy surprised | 51.3 | 47.9 |

So: legitimate consequence of the rules, no code change. The ~6 point swing exists only at distance 2 (tempo); in the same zone the first strike is worth ~3 points (fights are long). Test "(4)" documents it (fresh draw each round = 1/2; unsurprised duel symmetric; surprised enemy at distance 2 is not worse off). Possible AI refinement (not done, would create standoffs and more draws): do not step to distance 1 of an enemy that has not yet acted this round.

## 2. Corpus before / after (`node engine/test-corpus.mjs`, 200 mirror fights per actor, seed 1)
Before = `dev/archive/corpus-report.before-tactics.md`, after = `dev/corpus-report.md`.

| metric | before | after |
|---|---|---|
| mirror draws (113 combatants, average) | 6% | 3% |
| fights that hit the round cap (60200 fights) | 5675 | 959 |
| actors with > 95% / < 5% friendly wins | Monster Girl, Damien Darkblood, Claire Voyant, Dinosaurus (4) | Monster Girl, Dinosaurus (2) |
| actors with > 20% draws | Octoboss 50, Titan 32, Monster Girl 100, Damien 95, Atom Eve 34, Darkwing 26, Claire Voyant 100, Dinosaurus 100, Mister Liu 21 (9) | Octoboss 48, Monster Girl 100, Damien 56, Dinosaurus 100 (4) |
| strong side bias | Octoboss, Atom Eve | Octoboss, Damien Darkblood (both mostly draws) |
| hero vs reference cells with a draw share | 10 | 6 |
| exceptions / model errors / NaN | 0 / 0 / 0 | 0 / 0 / 0 |

Cause of what is left (all checked in logs, none is a decision error):
- Monster Girl: Armor 3 (Protection major) against Damage 2; a double-damage stunt does 1 and Regeneration heals 1 per turn. Neither can ever lower the other's Health: a REAL mutual stalemate (reported as `outcome: "stalemate"`).
- Dinosaurus (base form): all attributes 2, Regeneration out-heals the 1-3 points a hit does through Armor. Same.
- Damien Darkblood: stacked Barrier layers (armor 3 against Damage 3 is never breached except by a double-damage stunt, and he re-casts them every round) plus Regeneration. 95% -> 56%: the remaining draws are the barrier loop.
- Octoboss: Summoning refills 5 allies every round and Regeneration; killing the summons counts as progress (broken count) but changes nothing.
- Claire Voyant, Atom Eve, Titan, Darkwing, Mister Liu: fixed or below 20% (the first was a Mind Control / banter loop, the others slow armored grinds plus grapple loops).
Hero vs reference win rates moved by a few points either way (e.g. Powerplex vs Invincible 12 -> 8, Dupli-Kate vs Invincible 31 -> 21, Doc Seismic vs Thug 41 -> 50): defence is kept, the AI no longer wastes the quick action on moves and banter.

## 3. Side effects on the scenario suites (and what is left)
`node engine/test-scenarios-ad-control.mjs` (2000 duels): 897/897. `AB_RUNS=2000 node engine/test-scenarios-mod-talents.mjs`: 2167/2169; `AB_RUNS=300`: 2164/2169. The original tactics + the current core passes 2169/2169 at 300, so the differences are caused by the policy. They are all A/B comparisons of "with the item" against "without it": the AI got better, so the baseline moved.
Fixed on the way (each was a real policy bug found by an A/B failure):
- Duck & Weave lost its whole benefit: tactics did not defend grapples, and the old double-move counted a phantom attack.
- Windup used 45% wasted windups (see 1.1), Snare / Stun loops counted as "damaging" and kept drawing (see 1.3), Extra Limb(s): `grappleValue: 6` in the scenario no longer reached the grab valuation (the legacy floor was restored), `flags.grappleBonus` is now read.
Still borderline (noise or a saturated scenario; not fixed):
- `talent:Evasive` (scenario `gunners`, expectation "weak": delta > 0): the hero dies in ~3 rounds either way (Health margin about -9.2 on both sides), so the dodge bonus cannot show; delta is +0.02 at 12000 seeds but flips sign at 2000.
- `power:Extra Limb(s)` basic (scenario `brute`, STR 8 enemy): win 2.8% vs 1.1% (z 3.8) but Health-margin z about 1.2-1.8 against the 1.64 threshold; major and above pass.
- At AB_RUNS=300 additionally Size Alteration basic, Healing, Intangibility miss z > 1.64 narrowly (all positive effects, win/margin deltas are in the right direction; 300 seeds are underpowered).
- `Action Plan` team duel (`scn-control.mjs`): passed in the last full run but is sensitive: the plan hint is a constant 3 (`control.mjs`), the baseline team now grapples / defends better. If it flips, lower the hint (effect side) rather than tactics.
Suggestions for the effect owners: let `defenceValue` (Duck & Weave, Defensive) use a lock value instead of `ev.damage` when `ev.kind === "grapple"`; make the Windup hint depend on a full action being available; give Action Plan a state dependent hint.

## 4. Parameter reference (DEFAULT_PARAMS additions)
`grappleWeight` 1, `grappleHurdle` 1.0, `grappleDeny` 0.6, `grappleHoldMax` 3, `allyBoostWeight` 0.7, `defendGrapple` true, `positionValue` 0.8, `buffHintWeight` 1, `stallGrace` 1, `stallAttackBonus` 0.8, `stallDecay` 0.8, `repeatDecay` 0.35, `stallPressureMax` 10. `grappleValue` (1.2) is now only the legacy floor. Exports added: `progressOf`, `grappleScore`, `grappleGain`, `explain(state, c)` (all considered offers with their scores, a debugging aid).
Not done: kiting / retreat for ranged builds, counterattack-risk in `scoreAttack` (a FIGHTING 2 hero gives the enemy free counterattacks), `multiGrapple` (3 targets), a standoff rule for the distance-2 tempo.

## 5. Target selection (2026-10-27, `scoreAttack`, `engine/test-targeting.mjs`, 22 checks)
Problem: the AI killed cheap summons instead of the summoner (Octoboss: 2/3 of attacks into minions, 17 re-summons per fight) and, in principle, attacked targets whose damage regeneration undoes.
Changes (all in `scoreAttack` / `estimateAttack`, params in `DEFAULT_PARAMS`):
- Dependents: a master with live groups (`flags.summonedBy === master.id`, Summoning) gets `dependentValue` = their threat * `dependentHorizon` (2.5); the value of hitting it is `dep * (pBreak * finisherWeight + dependentShare * expDamage / Health)` on top of the normal score (breaking it removes them for good).
- Summoned groups: while the master is alive AND attackable by the same offer the group is worth `summonDiscount` (0.5) of its score (it is re-cast; killing it only costs the master one full action). If the master cannot be reached the group is a normal target. Independent minion groups are not discounted.
- Overkill: `estimateAttack` caps damage on a minion group at the members left (`dmgNet`, double-damage part too), so spreading over groups / hitting the bigger group falls out of the numbers.
- Regeneration (`regenOf`: `flags.regenPerTurn`, else the Regeneration power = 1): `netShare` = the share of the expected damage that is not healed (team damage on the target, allies in reach included, versus its regeneration). If the team cannot out-damage the regeneration the attack keeps only `regenFloor` (0.12) of its value, so another target is preferred. Only applied when another enemy stands (a lone target is still attacked: nothing better exists, a push burns Resolve, a double can get through). `regenSoft` (0) can soften the case team damage > regeneration; measured: any softening makes Octoboss worse (it moves attacks to the minions), so it is off.
- `estimateAttack` honours `spec.armorHalve` / `armorHalved` (Find Weakness, Electricity) and `flags.immuneTo` vs `spec.element` (no damage = no value). `pol.stunts` values "find-weakness" by the damage it adds through the armor.
- `allyDanger` / `protectWeight` 0.35: bonus for hitting an enemy that can currently hurt the weakest (most wounded) ally in reach.
Tried and rejected (measured on the Damien / Octoboss mirrors): a push rule valuing by net damage (Damien draws 73%: pushing burns Resolve on both sides and that is what eventually opens Quick Travel / the fight), softened regeneration share (Octoboss 13%), stallGrace 0 + stallAttackBonus 1.5 (Damien 33% but pressure is on from round 1: breaks two grapple checks of test-tactics-tuning and shifts the scenario baselines), larger stall bonus at grace 1 (Damien 49-50% at best).

Results, mirror fights, seed 1:
| actor | draws before | draws after |
|---|---|---|
| Octoboss | 48% (600 runs: 40% ablated "old") | 0-1% (mean 10.3 rounds, was 23.7) |
| Damien Darkblood | 56% | 54-56% |
| Monster Girl, Dinosaurus | 100% | 100% (true impasses) |
Octoboss ablation on 400 runs: full 1%; no summon discount 40-47%; no dependent value 19%; regeneration softening 12%. Where the attacks go (40 fights, per fight): masters -> minions 25 -> 8.6, masters -> masters 13 -> 13.6 (plus grapples 5 -> 18).
Damien Darkblood stays a real impasse for tactics: both sides' Barrier / Protection give Armor 2-3 against Damage 3, Quick Travel dodges are free while Resolve lasts, there is one opponent (no other target), and the only damage is a double (3 net) against Health 7 + Regeneration. A lone-target stalemate pressure that starts from round 1 would cut it to ~33% but changes every fight's opening (see above), so it is NOT done.

## 6. Damien Darkblood draws: the defender burnt Resolve on Quick Travel for nothing (2026-10-27, `pol.interrupt`, `engine/test-targeting.mjs` block 6)
Question asked: is a lone Armor 2-3 target with Regeneration 1/turn, Quick Travel (1 stress, the attack misses) and Damage 3 attackers a real stalemate in the book? NO, not while Resolve is finite: Quick Travel costs 1 stress each time, a stressed-out character cannot take voluntary stress (so no more Quick Travel), and the attacker also has block / dodge-free hits, doubles (6 - Armor), grabs and pushes. The book makes it a stalemate only while the defender keeps paying Resolve, i.e. for roughly Resolve 10 + recovery dodges.
Root cause (traced, not a rules or effect-model bug): the Quick Travel interrupt offer carries a FLAT model hint (`score: 3 (+2 when hurt)`), and `pol.interrupt` used that hint instead of the damage the offer prevents. So the defender paid 1 stress on EVERY attack, including those that cannot hurt it (Damage 3 against Armor 2-3: 0-1 net damage, only a double gets through). 24 of ~35 slugfests per fight were dodged this way; Resolve lasted ~25 dodges, i.e. the whole 30-round cap. The attackers' side was fine (attacking is the right play; a push, banter or stress attack cannot beat a free dodge, but the dodge is not free once it is priced).
Fix (tactics only, effect numbers untouched): `isStressShield(cand)` = a stress-paid interrupt that makes the attack miss without a roll (Quick Travel, Intangibility's phase-dodge; NOT the evade-by-moving offers Untouchable Speed / Quick Teleport, `zones` set: they keep the model hint because their repositioning is not valued, and valuing them removed their scenario benefit). It is valued by the damage it prevents (P(hit) * net damage + P(double) * the extra) minus `shieldStress` (0.35 = the push stress price) per stress point times (1 + `shieldScarcity` (3) * (share of Resolve already spent)^2), and never when it would leave 0 Resolve (that costs 2 more). Plain block / dodge competes in the same comparison, so a cheap block is preferred when armor eats the hit. `shieldStress: 0` restores the old flat hint (control in the tests).
Damien's draw rate is flat (11-14%) for any shieldStress between 0.2 and 0.9 (scarcity 1.5-8): only 'a hit that cannot hurt is not dodged' matters (0.0001-0.01 gives 34%).
Results (mirror, seed 1, default 30 round cap):
| actor | draws before | draws after |
|---|---|---|
| Damien Darkblood | 57% (100 runs; 54-56% 200) | 11% (600 runs), 14% (200 runs, corpus), mean rounds 27.3 -> 16 |
| Octoboss | 1% | 0.5% (400 runs) |
| Monster Girl, Dinosaurus | 100% | 100% |
| mirror average (113 combatants) | 3% | 2% |
Fights that hit the round cap in the corpus: 959 -> 706.
Monster Girl (STR 4: Slugfest Damage 2, Protection major Armor 3, Regeneration 1): damage 2 against Armor 3 is 0, a double is 1 net, Regeneration heals 1 per turn, Knockback is STR/2 = 2 (also 0 through the Armor), grabs deal no damage; draining her Resolve (banter, stress) only removes pushing and voluntary stress, it does not lower Health. No rule produces progress: a TRUE impasse, kept as such. Dinosaurus (all attributes 2, Protection massive Armor 4, Strike major, Regeneration 1, Health 3): the same reasoning; only a double damage hit (2 net) beats a turn's Regeneration and it essentially never lands. True impasse.
Not added (the target was met by the fix, and each would move the scenario baselines): a Resolve-attrition valuation for attackers (banter / stress attacks as damage when Resolve is the only bar), baiting dodges, stunts for armor. `stalemateRounds` stays an engine option (default null: runs to the cap and labels the draw `outcome: "stalemate"`).
