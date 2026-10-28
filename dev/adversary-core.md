# Adversarial review of the combat core (ch.4 fidelity, crashes, cheating)

Reviewer: read-only adversarial pass. Scope: `engine/combat.mjs`, `initiative.mjs`, `crits.mjs`, `zones.mjs`, `dice.mjs`, `challenge.mjs`, `weapons.mjs`, `vehicles.mjs`, `hazards.mjs`, `chase.mjs`, CONTRACT.md, combat-notes.md (model.mjs ignored). Book text is private: rule sections are cited by name and numbers paraphrased.

All repro scripts are in `C:\Users\santa\AppData\Local\Temp\claude\C--Users-santa-AppData-Local-FoundryVTT-Data\c83b1102-3316-4b1f-ac96-15e1e69d4c9b\scratchpad\adv-core\` (shortened below as `adv-core\`). Run with `node adv-core\<file>`; shared helper `h.mjs`. Scripted dice use the engine's own `testkit` (`script(...faces)`), fixed seeds otherwise. All findings below were reproduced.

## Fuzz summary

- `adv-core\fuzz.mjs plain 20000`: 20000 seeded fights (2-10 combatants, attrs 0-12, armor 0-5 + gear armor, weapons from the table, huge, speed 1-3, minions, walls/doors, altitude, surprise, npcGroups, initiativeOnlyFirstRound, brokenNpcs, graphicCap, book challenges). Invariants: Health in [0,max], minion count == Health, Resolve in [0,max] and stressedOut consistent, no NaN, crit 1..13, zone/alt valid, no negative actions, terminates, no action after broken/dead/fled/KO, no attack on a non-standing target, no "two full actions", no "full + two quick", determinism (every 25th seed re-run: identical state). Result: 0 violations, 0 exceptions, ~3.3 ms/fight.
- `adv-core\fuzz.mjs powers 20000`: same plus 0-3 random catalog powers (random level, 0-2 boosts, 0-1 limit), a talent, a drawback. Result: findings F3 (crash), F12, F13, F14 below. Model errors captured by `modelErrors()`: none. ~8 ms/fight, no slow fight.
- `adv-core\fuzz_veh_chase.mjs 3000`: random vehicles with crews + random chases. No exception, no loop, every chase has an outcome; one soft inconsistency (U1).

## Findings (all reproduced)

### F1 [HIGH] Speed-N extra turns lose a whole turn's actions in about half of all rounds
- Rule: "Rounds & Initiative" (additional turns: a card per turn) and "Actions" (a full + quick per turn under the engine's own reading `extraTurnActions: true`, combat-notes.md).
- Repro: `adv-core\p12_speed.mjs`. A speed-2 fighter vs a punching bag, 60 seeds, one round: attacks made = 2 when the plain draw acts first (32 rounds), but only 1 when the extra-flagged draw acts first (28 rounds).
- Expected: 2 attacks per round regardless of card order. Actual: order-dependent, mean about 1.47, i.e. Quickness-like powers and any speed>1 are worth about 25% less than intended and the result flips with the card draw.
- Cause: the flag `extra` is attached to the SECOND DRAW (`combat.mjs:1639` `extra: k > 0`; `initiative.mjs` `mk()` copies it) and `takeTurn` restores a fresh full+quick only for `entry.extra` (`combat.mjs:1714`). When the "extra" draw has the lower card it acts first (restoring nothing new), and the later "normal" entry restores nothing, so the combatant plays one turn of actions in two entries. Fix idea: decide `extra` after sorting (every entry of a combatant after its first in turn order), or restore on every entry after the first one processed per combatant per round (same in `midOrder`, line 1611).

### F2 [HIGH] Magical Ward challenge crashes the engine when a hero blocks with Deflection
- Rule: "Challenges: Magical Ward" retaliation as a shooting area attack, plus the engine's Deflection counterattack.
- Repro: `adv-core\p15_ward_deflection.mjs`: 298 of 300 fights throw `TypeError: Cannot read properties of undefined (reading 'filter')` at `weaponsOf (combat.mjs:175)` <- `stuntOptions (832)` <- `resolveHit` <- counter `attackFlow (702)`. Also seen in fuzz seeds 1499, 16665, 19206 (`adv-core\dbgseed.mjs 1499`).
- Cause: the counterattack (`defense.counterattack`, line 699-702) targets the attacker, here the dummy `__ward` object built in `roundHazards` (line 1523) which has no `gear` (nor `powers`, `talents`, `drawbacks`, `minions`, `slugfestBonus`). `stuntOptions` calls `weaponsOf(t)` for the Disarm check. Non-strict mode does not catch core errors, so the whole `runFight` throws (a simulation/advise run dies). The same dummy shape is used for `__blast` (line 1481) and `__haz` (1528); anything that makes them an attack target will crash the same way. Fix: give the dummies the normalized shape (call `normalize`), or make `weaponsOf`/`stuntOptions` null-safe, or refuse counterattacks against synthetic attackers.

### F3 [MEDIUM] Stun / Suppressed (and any further stunt) ignore huge immunity on additional targets
- Rule: "Huge Creatures" (immune to Knockback, Stun, Slam, Suppressed, Deadly Hit) and "Slugfest Stunts: Bang Heads" / "Shooting Stunts: Trick Shot" (further stunts apply to each target).
- Repro: `adv-core\p02_stunts.mjs` check P2a: Bang Heads + Stun with a huge second opponent: the huge extra target is stunned.
- Expected: not stunned. Actual: `stuntOptions` filters huge/`immuneStunts` only for the PRIMARY target; `applyOne` (line 912-917) applies `stun`/`suppressed` to every extra target with no huge or `flags.immuneStunts` check (Knockback alone has the `!t.huge` guard, line 920). Suspected: `combat.mjs:881-890` (extras loop uses `rest` without filtering per target), `combat.mjs:903-921`.

### F4 [MEDIUM] Slam pushes in an arbitrary direction (can push back toward the charger and undo the charge)
- Rule: "Charge: Slam" (push the opponent before you, keep moving in the same direction).
- Repro: `adv-core\p05_slam.mjs`. Line A-B-C-D, charger A, target B, move 4. With the natural border order the target ends in A and the charger is moved back to A. With reversed border listing it ends in D. Result depends only on adjacency order.
- Cause: `knockbackTarget` (line 927-957) chooses "away from `att.zone`", but after the charge the attacker already stands in the target's zone (`singleAttack` walks to `t.zone`), so every neighbour has the same distance and the first adjacency entry wins. Slam should use the direction of travel (origin zone of the charge). Same-zone slugfest Knockback also picks the first adjacency entry (the attacker never chooses a direction, e.g. toward a barrier for extra damage), see U3.

### F5 [MEDIUM] Newly ignited characters take a second fire attack in the same round start
- Rule: "Fire" / "Catching Fire" (burning = another fire attack at the start of each NEW round).
- Repro: `adv-core\p06_fire.mjs` (P6a): character in an Intensity-6 fire zone at round 1 start, all dice sixes: takes 24 (two attacks of 12) instead of 12.
- Cause: `roundHazards` (line 1517) makes the zone attack and, if it did damage, adds the `burning` status; the very next loop (line 1674-1677) immediately rolls the burning attack in the same round start. Also, a character standing in a fire zone gets BOTH the zone attack and the burning attack every round (literal reading allows that, but the first-round double is plainly an artifact), and `burning` is dropped when the burn attack misses even inside the burning zone (book: only a miss outside the burning zone ends it).

### F6 [MEDIUM] No wall / locked-door breaching: sides separated by a wall can never meet
- Rule: "Doors & Walls" (STRENGTH roll as a quick action when half STRENGTH rounded up exceeds the barrier Armor; crashing through as part of movement; failure = damage equal to the Armor).
- Repro: `adv-core\p16_walls.mjs`: hero STR 9 vs an enemy behind an Armor 3 wall: 30 rounds, outcome draw. `Z.canBreach` and `route(..., {breach})` exist but `walk`/`moveAction` never use them (`combat.mjs:618-626`, `zones.route` without `breach`). Listed as "not done" in combat-notes.md (known gap) but it turns many wall maps into stalemates; a door has only `door: true` (passable) with no locked state.

### F7 [MEDIUM] Challenge time limit gives the heroes 2.5 rounds on average for a 3-round limit
- Rule: "Overcoming Challenges" (CR 0 before the time limit expires; e.g. a 3-round limit).
- Repro: `adv-core\p17_challenge_time.mjs`: a lone hero vs CR 99, limit 3: 2 rolls in 198 runs, 3 rolls in 202 runs (mean 2.50).
- Cause: `challengeTurn`/`CH.tick` (`challenge.mjs:35`, `combat.mjs:1543`) decrements on the challenge's own card and fails it in round N as soon as that card comes up, so every hero acting later in round N is cut off. This is a documented reading (challenge.mjs header, matches the Foundry system), but it biases all challenge win rates down (about -17% rolls for a 3-round limit, -12% at 4, -25% at 2).

### F8 [LOW-MEDIUM] Trick Shot drops Deadly Hit on the additional targets
- Rule: "Shooting Stunts: Trick Shot" (further stunts are applied to each target separately); Deadly Hit is only excluded against Knockback and Bang Heads.
- Repro: `adv-core\p02_stunts.mjs` P2b: Trick Shot + Deadly Hit with a sharp weapon: primary gets a critical injury, the extra target none.
- Cause: `rest = chosen.filter(x => x !== "bang" && x !== "trick" && x !== "deadly")` (`combat.mjs:881`); correct for Bang Heads (excluded by rule), wrong for Trick Shot.

### F9 [LOW-MEDIUM] Deadly Hit never produces a critical injury on a non-broken plain NPC
- Rule: "Sharp Damage" / "Deadly Hit" (critical injury even if the target is not broken); the NPC rule only waives the roll for BROKEN NPCs.
- Repro: `adv-core\p14_deadly.mjs`: Deadly Hit on a non-broken plain NPC: no crit (a hero gets one).
- Cause: `combat.mjs:406` gates the stunt crit on `critsApply()` (hero or `flags.major` or option `brokenNpcs: "crit"`), which is the broken-NPC rule, so the stunt is a wasted extra six against plain NPCs (and it shifts what the AI should value).

### F10 [LOW] Shooting/charging an unaware or restrained target gets +2 dice
- Rule: the +2 dice and "cannot block" are written under "Slugfest: Unaware Opponents"; Dodging only says you must be aware.
- Repro: `adv-core\p11_shoot.mjs`: shooting an unaware target pool 3 -> 5. `attackFlow` line 655 applies the bonus to every attack kind. Literal reading: slugfest (and grapple) only. Low because the reading is plausible.

### F11 [LOW] Knocked-out hero with Health left: damage does not reduce Health
- Rule: "Damage While Broken" applies at 0 Health; Deadly Hit crit 9+ knocks out without removing Health.
- Repro: `adv-core\p13_veh.mjs` P13a: hero hp 30 with crit 9 takes 4: hp stays 30, another crit is added. `applyHit` line 393 treats `c.broken` (set by `addCritEntry`) as "broken by damage". Reachable only through area / Trick Shot / knockback / fire since attackers do not target non-standing combatants.

### F12 [LOW] Drawback can drive a minion group's Health negative (nothing clamps after `prepare`)
- Repro: `adv-core\dbgseed.mjs 2042` (fuzz powers seed 2042): 1-member minion group with the "Super Suit" drawback ends with Health -1 / max -1 (the fight reports `health<0`). `createState` (lines 65-72) never clamps Health/Resolve after the `prepare` hooks (minions are also excluded from the `broken` initialisation).

### F13 [LOW] Summoned minion groups are dismissed inconsistently
- Repro: `adv-core\dbgseed.mjs 43` (795 of 20000 powers fights): when the owner of Summoning is broken the groups end `dead: true`, `health 0`, `broken: false`, `minions.count` still 5 (`effects/control.mjs:1195` sets `dead`/`health` by hand instead of `api.kill`). Harmless to `standing()` but inconsistent state (and `onDeath` never fires).

### F14 [LOW] Resolve can exceed its maximum
- Repro: `adv-core\dbgseed.mjs 9905`: Resolve 16/11 at the end (`effects/control.mjs:588`, "may exceed max ... not tracked"; documented in the model). The core has no cap on this path, so Resolve > max and `recoverResolve` (capped) disagree.

### F15 [LOW] NaN / Infinity pool is a silent auto-fail / a crash in `dice.roll`
- Repro: `adv-core\p01_dice.mjs`: `roll(r, NaN)` rolls ZERO dice (`Math.max(1, NaN)` is NaN) so the roll silently fails; `roll(r, Infinity)` throws RangeError. Not reachable from the 40000 fuzz fights (attrs were finite) but any model returning NaN dice turns into an unnoticed auto-miss. `dice.mjs:21` `poolSize`.

### F16 [LOW] Speed-N hold off can be used twice by the same character
- Rule: "Holding Off" (cannot swap with someone who held off earlier in the round).
- Repro: `adv-core\p07_init.mjs` P7f: with a forced hold-off policy a speed-2 combatant held off twice in one round (seed 11). `held` is tracked per entry (`initiative.mjs` `holdOffCandidates`/`swapCards`), not per combatant. Arguable (each turn is a turn) but the sentence reads per person.

### F17 [LOW] `resolveBlast` hits crew of an intact vehicle, area attacks do not
- Repro: `adv-core\p18_blastcrew.mjs`: a Blast roll in a zone damages the pilot inside an intact Car (pilot 20 -> 17, car 8 -> 6); an area shooting attack at the car hurts only the car. `resolveBlast` (line 973) filters on `standing` only; `inZone`/`enemiesOf` exclude `insideVehicle`. Used by Doomsday Device, placed explosives, hazards.

## Unverified suspicions / reading choices (not reproduced as defects)

- U1 (vehicles fuzz seed 114, 15/3000): a broken pilot can end in a different zone from its intact vehicle (`adv-core\dbgveh.mjs`); I did not find the move that desynchronises them.
- U2: a side with no STANDING hero loses at once (`sideLive`, `combat.mjs:1745`) even though a broken hero without a 9+ crit may rally on its own turn (book "Rallying"). `adv-core\p10_misc.mjs` prints `lone broken hero ... winner enemy rounds 0`. Reading choice, but it removes the "last hero rallies" comeback.
- U3: Knockback direction is "first adjacent zone farther from the attacker" for same-zone fights; the attacker cannot choose a barrier direction (book leaves the direction to the attacker). Likely underestimates knockback damage plans.
- U4: Falling damage and Knockback barrier damage are reduced by armor (book armor rule is written for external attacks; Fire/Explosions say armor works explicitly, Falling does not). `hazards.mjs:97` and `combat.mjs:946`. Reading choice.
- U5: `talks()` and `canShoot` ignore closed walls (distance uses breach routing) so allies rally/recover/give orders through a wall and snipers shoot through Armor 3 walls (`adv-core\p16_walls.mjs`). The book says communication needs nothing impeding it (a wall is the example); shooting through walls is unspecified.
- U6: Chase rules (`chase.mjs`: D66 obstacles, x2/x3/x4 chase modifier, distance 5) cannot be checked, those pages are not in `data/book/ch4.md` (grep: no chase section). Smoke-fuzzed only.
- U7: `chooseHelpers` (combat.mjs:1058) does not clamp a custom policy to three helpers: every returned ally spends its full action but only +3 dice count (default policy never returns more than 3).
- U8: `resultOf.healthLeft/healthLost` sum the remaining Health of dead / Deadly-Hit-killed heroes (a 12+ crit at Health > 0), which skews those metrics (code read only).
- U9: module-level state: `STRICT` is global (last `createState` wins) and `globalErrors` grows forever across fights unless `modelErrors()` is drained.
- U10: Bang Heads / Trick Shot extras are doubled when Double Damage is chosen (4 vs 2 at STR 4). Defensible ("further stunts apply to each target"), but the note says Bang damage is half STRENGTH regardless of Slugfest Damage.
- U11: flying attackers at Elevated cannot slugfest ground targets in the same zone (`canSlugfest`); the book only forbids ground attackers hitting elevated ones.
- U12: engine mutates its inputs (gear `used`, `map.zones[].wrecked`, statuses/flags arrays are shared with the input). `adv-core\p10_misc.mjs` shows a shared single-use grenade object / map stay spent. `sim`, `advisor`, `report` clone the input first, so only direct callers of `createState` are exposed.

## Rules verified correct (scripted dice, or code + fuzz)

Rolling: pool floor of 1 die (negative pools from crit penalties); push re-rolls only non-6/non-1 dice; stress = ones that show after the push only; no push when stressed out, passive, or defending; second push only with the extra-push flag; push with more ones than Resolve floors Resolve at 0 and the roll still counts; opposed roll: defender sixes cancel attacker sixes one-for-one, tie fails, surplus = net sixes; attribute 0 -> 1 die.
Initiative: deck 1..10 unique; surprised get the worst cards (8,9,10 for three) before others draw; speed-N draws N unique cards; NPC group single card; hold off swaps cards, partner after you, cannot be done/held (see F16/F1 for the gaps).
Actions: 1 full + 1 quick, two quick forfeit the full, charge = full + quick, interrupts need a quick (a second interrupt forfeits the full), nothing left = cannot block/dodge and the policy is not asked, stunned cannot interrupt, actions reset each round, helpers spend their full action (+1 each, capped 3, minions +9).
Slugfest/shooting: block only vs slugfest/grapple, dodge only vs shooting/charge, charge cannot be blocked; counterattack needs strictly more sixes, hits with the surplus, extra sixes = stunts, cannot be blocked; restrained (grappled/trapped) cannot block and gives +2; shooting under minimum range -3 dice (min 1), out of range not targetable; weapon bonus dice; full auto -1 die per extra target; area hits everyone in the zone incl. allies, each target defends separately.
Stunts: stunts = sixes beyond the first; each once per target; Deadly Hit excluded with Knockback and Bang Heads and needs sharp; huge immune to Knockback/Stun/Slam/Suppressed/Deadly (primary target); charge stunts only Double/Slam, grapple attack only Double, grapple on huge impossible; Disarm needs an armed target; Trap not in an empty zone.
Damage: Double Damage applies before armor (6-2=4); only the best single armor counts; Health = ceil((F+A+S)/2) and Resolve likewise (book example 8/5 holds); crit = D6 + excess damage; exact kill adds 0; damage while broken adds the damage to the D6 and a single point rolls a crit; armor absorbing everything = no crit; crit table penalties/unconscious/dying/dead flags match the table; "+1 per previous crit" and "must be one step worse than the worst crit" (book example battered + 3 -> 7), cap 13, family-friendly cap 9; only the worst penalty per attribute counts; crushed leg makes ground movement a full action; Deadly Hit adds min(6, damage); plain NPCs are knocked out without a crit, minions lose one member per damage point, no crits, wiped = dead.
Knockback: book example reproduced exactly (4 zones, Armor 3 wall passes because 3 < 4, damage 4 then 3, each reduced by target armor 2); a barrier with Armor >= damage stops the target; Slam barrier damage = half STRENGTH.
Movement/zones: distance in borders, sky high/orbit all one zone and unreachable from other altitudes, altitude change costs (ground<->elevated quick, sky/orbit full), breach formula ceil(STR/2) > Armor, wreck table (min STR and dice per terrain), wreck once per zone and range 1, falling D6 / 2D6 with AGILITY sixes removing damage, broken characters cannot roll for the fall, vacuum -1 die per turn (min 1) and failed roll = 0 Health without a crit.
Stress/recovery: Resolve never negative; extra stress at 0 has no effect; recover Resolve per six capped at max; rally per six, capped at max Health, impossible with a 9+ crit (self and ally); banter once per target per round, huge immune; no Health regeneration in the scene.
Challenges: CR/time values of the eight book challenges; each six removes 1 CR, floors at 0 and completes; Magical Ward resets to CR 8 with a cumulative -2 dice; Doomsday Blast 10 = base damage 5; placed-explosive extra sixes double damage at most once per target.
Weapons/vehicles tables: all weapon rows (bonus, damage, range, features) and vehicle weapon rows match; vehicle table columns match; component damage threshold (half Durability rounded up, single hit, after armor), second component damage wrecks, wreck exactly at Durability, ram damage = Durability / 2, ram needs Durability >= target's, stabilising allowed once per injury.
Robustness: 40000 combat fuzz fights + 3000 vehicle/chase runs: no non-termination, no NaN in state, determinism per seed, no action after broken/dead/fled/KO, no attack against a non-standing target.
