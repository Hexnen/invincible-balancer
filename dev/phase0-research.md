# Invincible Balancer: phase 0 research (2026-10-27)

Decisions (user): module is SEPARATE (`invincible-balancer`), FAITHFUL simulation of every power/talent/drawback, input = CURRENT state of tokens
(Health, Resolve, used actions), the tool must also ADVISE (suggest changes to even out an encounter). Reuses the chargen engine of
`invincible-plus-ultra` (scripts/chargen: rules.mjs, catalog.mjs, random.mjs, rng.mjs) to generate test heroes.
Book rules are paraphrased (numbers and structure only); read prose at runtime via `fromUuid`, never paste it into code.

## 1. Combat rules the simulator must implement (book ch.4, journal uGzAZuMcLWF9J1v0)
- Roll: pool of d6 = attribute (+ power bonus dice, helpers +1 each, max 3; minions up to +9). Success = at least one 6. Min 1 die.
  Extra 6s beyond the first = stunts. Push: re-roll all dice that are not 6 or 1 (once); every 1 after the push = 1 stress. Cannot push at Resolve 0,
  when passive, or when defending in an opposed roll. Some talents allow a second push.
- Opposed roll (block, dodge, banter, grapple break): each defender 6 cancels one attacker 6. Attacker needs >= 1 left and strictly more than defender; tie = attacker fails.
- Initiative: each combatant draws a card 1-10 each round (unique, lowest first). Extra turns (Quickness etc.) draw extra cards. NPC groups may share one card.
  Hold off = swap card with someone later in order (cannot refuse; not with someone who already held off). Surprise: failed passive INTUITION roll = worst cards in round 1.
- Actions per round: 1 full + 1 quick, or 2 quick (two quick = forfeit full). Full actions only on own turn. Quick actions can be interrupts (declared before dice).
  Unused quick action can be saved for an interrupt later in the round. All reset each round.
- Quick: move 1 zone, block (FIGHTING), dodge (AGILITY), banter (PRESENCE), item, scan, handle vehicle. Full: slugfest (FIGHTING), charge (STRENGTH, needs a quick too),
  shoot (AGILITY), use power, give orders (PRESENCE, +1 die per 6 to a later roll), rally (PRESENCE), recover Resolve (PRESENCE), help another (spent on THEIR turn).
- Slugfest: same zone only, damage = Slugfest Damage = ceil(STR/2)+bonus (or weapon). Stunts (one per extra 6, each once per target): Double Damage (before armor),
  Knockback (zones = ceil(STR/2), hits barrier for same damage), Stun (target PRESENCE roll or loses next turn and interrupts), Bang Heads (ceil(STR/2) to extra target),
  Trap, Disarm, Deadly Hit (needs sharp; crit even if not broken; excluded with Knockback/Bang Heads), Special/Own. Charge: stunts only Double Damage and Slam; cannot be blocked, can be dodged.
  Grapple: FIGHTING, blockable, then opposed STR to break free (quick), grappler only moves/grapple-attacks; grapple damage cannot be blocked, stunt Double Damage only.
  Block = interrupt quick action; if blocker has MORE 6s than attacker -> automatic counterattack with the surplus 6s (cannot be blocked).
  Wrecking a zone: bonus dice by terrain (+1..+6, needs min STR), range 1, once per zone.
- Shooting: AGILITY, power/weapon Damage, range min/max (closer than min = -3 dice). Stunts: Double Damage, Suppressed, Trick Shot, Disarm, Deadly Hit.
  Dodge = interrupt quick action (opposed); winning by n 6s = dodge move n zones.
- Damage: reduced by ONE armor only. Health 0 = broken (out of action) + critical injury roll D6 + excess damage; more damage while broken = another crit (+1 per earlier crit,
  must be worse than previous). Crit table 1-13+ (dice penalties, 9+ unconscious, 10-11 dying, 12+ dead). Broken NPCs: GM may just KO/kill. Rally = full action PRESENCE roll, +1 Health per 6.
  Minions: 1 Health per member, 1 damage = 1 member down, no crits, one Resolve.
- Stress: Resolve 0 = stressed out (cannot push, cannot voluntarily take stress for power boosts); NPCs often flee/give up. Banter: opposed PRESENCE in same zone, each surplus 6 = 1 stress, once per target per round.
- Recovery in a fight: only powers (Healing, Regeneration), rally, Resolve recovery roll. Falling D6/2D6.
- Zones/altitude: distance in zone borders; elevated cannot be hit in slugfest from ground; sky high/orbit removed from map.
- STILL TO READ (not yet extracted): Challenges, Other Hazards, Vehicles, Weapons, Other Gear, Chases pages of ch.4; chapter 3 power texts (81 powers), talents (57), drawbacks (15), boosts (85), limits (40); ch.6 NPC profiles.

## 2. Corpus and data (all in `invincible-core` packs, verified live)
- powers 81 docs (many per-level docs for Protection, Strike, Size Alteration, Extra Limb(s)), talents 57, drawbacks 15, boosts 85, limits 40, power-sources 36, gears 46, effects 24.
- Power automation types in pack: usePower 94, rollAttack 66, rollAttribute 16, toggleActiveEffect 11, modifyUsePower 2, modifyRollAttack 1.
  rollAttack carries attribute, rollBonus, baseDamage, min/maxRange, stressCost, conditionToApply, bypassArmor -> machine-readable attacks (Blast Basic: AGI, dmg 3, range 0/3).
  Most other effects (Flight, Barrier, Quickness, Action Plan, Defiance...) are PROSE ONLY: need a hand-written effect model per power.
- Talents: ~28 have automations (*) or effects (~) (Durable, Determined, Hard Hitter, Rapid Fire, Fast Reflexes, Evasive, Martial Arts, Sniper...). The rest are prose.
- Validation corpus: `heroes-villans` 64 superhero actors (284 powers, 240 talents, 29 drawbacks), `npcs-creatures` 81 actors (35 npc, 15 minions, 8 challenge, 21 vehicle, 2 superhero).
- Test heroes: unlimited via the chargen engine (random mode with seed).
- Token state: Health/Resolve at `system.derived.{health,resolve}.value/.max`; actions via yze-combat statuses (fastAction/slowAction or action1..9); speed N = N combatants (system.initiativeKept).
  Minions: Health max 10 forced by model, attack bonus = Health-1 (system quirk, differs from book: 1 Health per member).

## 3. Proposed architecture
1. `engine/` pure JS (no Foundry): dice, opposed rolls, zones, action economy, interrupts, initiative, stunt chooser, damage/crit, effect handlers per power/talent.
2. `data/` extractor: pack -> normalised JSON catalog (attack numbers from automations, hand-written effect models for prose-only powers, coverage report).
3. `sim/` Monte Carlo: N fights (seeded), AI policy (target choice, save quick for block/dodge, push rules, stunt choice, hold off, flee at Resolve 0), outputs win %, rounds, Health left, who dies.
4. `model/` fast analytic rating (damage per round, ability to be hit, action economy) calibrated against sim. Used for live UI and for advice search.
5. `advisor/` search over changes (add/remove minions, +/- power level, rank of an enemy) until sim win rate is in a target band.
6. `ui/` Foundry app: friendly/enemy from tokens on scene (disposition), current state, button Evaluate, advantage bar, per-token contribution, advice list.
7. `tests/` one scenario per power/talent/drawback with expected numbers + coverage table (modelled / partially / not modelled).

## 4. Open risks
- Faithful = every prose power needs a hand-written model; map/position (zones, altitude, range, movement powers) must be modelled, not only 1v1 dice math.
- Book vs system discrepancies (e.g. minions Health, Hard Times -1 vs -2) -> sim must pick one, make it a switch.
- AI policy dominates results: need a documented, tunable tactics model.

## 5. Extraction done (2026-10-27)
- `tools/build-catalog.js` (formerly `tools_build_catalog.js`) reads `data/raw/*.json` (LevelDB dump of invincible-core packs via Foundry's classic-level; copy the pack dir without LOCK first) and writes
  `data/catalog.json` (powers 81, talents 57, drawbacks 15, boosts 85, limits 40, power sources 36: plain-text description, automations, effect changes, category, coverage class),
  `data/book/ch{2,3,4,6,7}.md` + `appx-crisis.md` (book text for reading; PRIVATE, do not ship or paste into code) and `data/coverage.md`.
- Coverage: numeric (rollAttack or effect changes) powers 39/81, talents 19/57, drawbacks 6/15, boosts 8/85, limits 0/40. "automation-only" items (usePower etc.) still need a hand model;
  prose-only: Immortality, 16 talents (Combat Veteran, Defensive, Deflection, Find Weakness, Killer, Merciless, Resilience...), 4 drawbacks, 3 boosts, 3 limits.
- Hardware note from user: RTX 3070 is available, long simulation runs are fine.

## 6. Scope additions and parallel build (2026-10-27)
- User added: CHALLENGES (CR counts down by sixes, time limit in rounds, objectives with attribute/power options, consequences) and ZONE MOVEMENT (borders, walls/doors, altitude, range, knockback, wrecking).
  Done and tested: `engine/zones.mjs` (+ test-zones), `engine/challenge.mjs` (8 book challenges as data). User: "do everything", max 5 agents at once.
- Binding interfaces: `engine/CONTRACT.md` + `engine/effects/registry.mjs`. Five agents launched: combat core; Attack+Defense powers; Control powers; Modification+Movement+Sensory powers;
  talents+drawbacks+gear+generic boosts/limits. Each owns separate files and writes `engine/effects/<area>.coverage.json`.
- Next (lead): effects index, actor->combatant adapter (Foundry data), validation on the 64 heroes + 81 NPCs, fast model, advisor, UI.
