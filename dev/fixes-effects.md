# Effect fixes after the adversarial review (dev/adversary-effects.md)

Scope: `engine/effects/*.mjs` (+ coverage JSON, effect tests), `engine/mt-*.mjs`, `engine/scn-*.mjs`, `engine/test-scenarios-*.mjs`. The book text is private: nothing below quotes it, numbers and structure only.
Every confirmed finding has a scripted-dice regression test on the REAL combat core in `engine/effects/test-fixes.mjs` (run: `node engine/effects/test-fixes.mjs`, 73 checks); the per-area unit tests were updated where the old expectation encoded the bug.
New shared module `engine/effects/shared.mjs`: central offer guard (F1), best-of Slugfest Damage sources (F4), `packOnly()` switches, `liveFlag()` (F21).

## Decisions: book vs pack text

| Item | Decision | Why |
|---|---|---|
| F6 Strike "1 stress: halve armor" | pack-only, behind `state.options.packOnly.strikeHalve` (default **off**) | the book's Strike is only +Slugfest Damage (+ the Piercing Strike boost, which ignores armor completely). Find Weakness (stunt) halves armor in the book. |
| F13 Second Wind "+2 dice" | pack-only, `state.options.packOnly.secondWindBonus` (default **off**) | book: roll STRENGTH instead of PRESENCE, no bonus. |
| Obsessed | default **off** in a fight; applies only while `c.flags.obsessionPresent === true` | the penalty is "when presented with the object of the obsession" (book); a fight does not present it by default. A scenario / the GM sets the flag (and `obsessionTargets` / `roll.involvesObsession` still exempt rolls involving it). Before: -1 die on every roll of the hero in every simulated fight. |
| F5 Size Alteration "huge" | no longer `c.huge`; `flags.hugeLike = true` + `flags.immuneStunts = [knockback, slam]` | the book lists only: attack elevated targets, immune to grapple, Knockback, Slam. The engine's `huge` also gave Stun / Snare / Mind Control / Illusion / blinding / Deadly Hit / banter immunity and "Bigger They Are". The core now reads `flags.hugeLike` for grapple immunity and elevated reach (see `engine/test-core-fixes.mjs`). |
| F17 Cold freeze / Magnetism pin vs huge | huge targets ARE immobilised | no huge clause in either text; only Snare, Stun, Light, Sound, Mind / Animal Control, Illusion, Water push and the grapple rule exclude huge creatures. Plant Control's immobilise is a grapple version: huge still cannot be grappled. |
| F10 Specific Location | destination = `ctx.item.destination` or `flags.teleportDestination`; none known -> no Teleportation offer | unknown destination = outside the fight; documented, not silent. Adapter request below. |
| F16 Invisibility first attack | unaware (+2, no block / dodge) only against enemies that failed the passive INTUITION -3 spotting roll | ch.4 "Unaware Opponents" needs an opponent that is actually unaware. |
| Defiance vs banter (suspicion 3) | not applied | banter is an opposed PRESENCE roll, not an attack that inflicts stress (ch.4 Action Banter). |
| Duplication and dodge (suspicion 4) | copies do not help a dodge | dodge is a personal roll; reading choice documented in the coverage notes. |
| Frightful / Stranger (suspicion 5) | unchanged | they only hit PRESENCE rolls against strangers (banter against enemies); `flags.knownBy` exempts enemies that know the hero. Harmless compared with Obsessed. |

## Findings

| # | Status | What changed |
|---|---|---|
| F1 | fixed | `shared.mjs guardReg` wraps `offers` of EVERY registered model (powers, talents, drawbacks, boosts, limits, gear): a combatant with a non-moveOnly `immobilised` status gets no `kind: "attack"` / shooting offer and no walking / flying offer (teleportation and Telekinesis rescue are not physical movement). `break-free` stays. Immobilize Only: attacks stay, movement is blocked. Applied in each area file's `register()`. Rapid Fire / Sniper wrappers go through the guarded models, so they obey it too. |
| F2 | fixed | Mind Control, Illusion (and Nullification, tag only) rolls carry `source`; Stun already did. Light / Sound blinding and Electricity shocks pass their own power name: they are not mind-altering (no Defiance dice). Defiance basic now rolls 4 + 3 = 7 dice against Mind Control and Illusion. |
| F3 | fixed | Rapid Fire / Sniper now also re-offer every full-action SHOOTING offer of the power models (Blast, Fire Control, Telekinesis hurl, Snare, Cold / Magnetism shots, Distress, Stun ...): `rapid-fire:<id>` (quick, -2 dice) and `sniper:<id>` (aim spends the quick action, +2 dice). Coverage stays `full`. Slugfest power attacks are not covered by the talents (book: shooting attacks only). |
| F4 | fixed | `shared.mjs recomputeSlugfest`: the size gain is a source like Strike / Emanation, best-of in any order of activation. STR 4 hero: grown 3, + Emanation 4 (was 5), + Potent Emanation 5 (was 6). |
| F5 | fixed | see decisions. The grown hero can be stunned, snared, mind controlled ... |
| F6 | fixed | see decisions. |
| F7 | fixed | Duplication uses `api.armorOf` (single best armor, halved for `armorHalve`) before depleting the copies: Protection Massive (armor 4), 3 copies, hit 6: 2 depletes the copies (left 1), 0 Health. |
| F8 | fixed | Telekinesis throw = the core's Knockback rules: raw impact (Damage, -1 per barrier after the first), the victim's own armor reduces each impact (`api.hit` without bypass), a barrier with Armor >= impact stops it. Armor 0/2/4 vs a wall of Armor 1: 3 / 1 / 0 Health lost. |
| F9 | fixed | Cold Control `interrupts`: ice barrier (Armor 3, self or an ally in the zone, up to 3) as a quick interrupt. |
| F10 | documented | see decisions; the destination must come from the adapter. |
| F11 | fixed | Guidance `interrupts`: a PRESENCE roll (needs a six) lets another hero block / dodge without its own action (Warning Call format `{defense: {for, type}}`); scored low while the ally can still defend itself. |
| F12 | fixed | wings: 2 zones, no `wings-boost-*` offer, `moveZones` 2/2. |
| F13 | fixed | see decisions. |
| F14 | fixed | Redirecting Blast triggers at >= 1 absorbed point. |
| F15 | fixed | Piercing Strike is a zero-cost stunt of the Strike model (`stuntBonus`): the core decides on a HIT against an armored target, so the stress is never paid on a miss. The pre-paid `Strike:piercing` offer is gone. The generic Piercing Strike copy in talents-drawbacks-gear.mjs remains dead code (below). |
| F16 | fixed | `spotRolls`: enemies roll a passive INTUITION -3 (no push) when the hero turns invisible and at each of its turns while still hidden; `flags.unawareTo` lists the failures, `flags.attacksUnaware` is set only when EVERY standing enemy failed. |
| F17 | fixed | see decisions. |
| F18 | request | Signature Spell choice, Summoning `alliesPower`, Animal Control `animalType` have no field in the pack item: adapter side (below). Coverage already says partial / notes it. |
| F19 | fixed | the shrink penalty skips mental attacks (attr REASON / INTUITION / PRESENCE), `attackerKind "mental"` and Distress (an assault on the mind). Blast: -2 dice, Distress: none. |
| F20 | fixed | `cycloneDest`: enemies are thrown to the adjacent zone farthest from the caster and from the caster's friends, friends / the caster close to the caster. |
| F21 | fixed (effect side) | `flags.spotPenalty` (Camouflage always 3, Invisibility 3 only when the invisible hero is the only standing ambusher of its side) and `flags.stealthySurprisePenalty` (2 only when every standing ambusher is Stealthy) are live flags (`liveFlag`), computed on read from `c.__state`; the core's `max over ambushers` in `surpriseRolls` then gives the right result with NO core change. Without a fight state the old static value is the fallback. |

Dead generic boost copies (`Impervious`, `Plasticity`, `Deadly Strike`, `Piercing Strike`, `Toxic Strike`, `Sudden Strike`, `Quick Blast` in `talents-drawbacks-gear.mjs`): kept but marked DEAD CODE in the source (`DEAD_COPIES`, exported `DEAD_GENERIC_COPIES`); a test asserts the registry holds the power-model markers, not these copies.

## The 11 unverified suspicions

1. Untouchable Speed / Quick Teleport / Quick Travel falling back to a dodge: **fixed**. The evade run returns `defenseSixes: 0` (the move IS the quick action, no dodge on top), the AI scores it negative when the move cannot leave the attack's range, and `outOfReach` now reads the range from `event.spec.range` (the core never sets `event.range`; it silently used 4 before).
2. Luck Control `luck:ward` in the real core: **fixed**. Result `{defense: {type, attr, for: ally, bonus: N}}`: the ally rolls its own block / dodge with +N dice, both quick actions are spent, 1 stress for the luck user (needs an ally that can still defend). Before: never offered.
3. Defiance vs banter: **closed**, not an attack (decisions).
4. Dodge not helped by Duplication copies: **closed**, reading choice (decisions).
5. Obsessed / Frightful / Stranger defaults: Obsessed **fixed**, the other two **closed** (decisions).
6. Gravity Control crash vs fliers: **fixed**; a flier is forced down but takes no falling damage (ch.4: some powers negate the risk of falling).
7. Intangibility phase-walk cost: **closed**; phasing is "no action", the movement itself is the quick action like any move, which is exactly what the offer costs (reproduced: `phase-walk-quick` quick, `phase-in` / `phase-out` free).
8. `pushDice` counting only re-rolled ones: **core**, not an effect; left to the core owner (request below).
9. Mimicry copies only physical attributes: **fixed**, all six attributes are copy candidates (weights: physical 0.8, PRESENCE 0.35, INTUITION 0.2, REASON 0.15 per point).
10. Hard Times `stats.resources = -2n` without a base: **closed**, no combat effect (stat only), the unit test pins the book numbers.
11. Live-state items reproduced on the real core and found correct: Controlled Phasing (1 stress, `phase-solid-part`, attack offers return), Traumatic Duplication (1 stress per reduction), Miraculous Recovery (`heal-crit-*` offer), Power Leech / Multiple Mimicry (touch first, target loses the power / half attribute, several records), Breathing Only (flag only, utility), Gliding (flight offers exist; altitude restriction lives in the mover plan), Air Control Only (challenge exclusion, unit-tested), Item Dependent (unit-tested). Sonar's book text is cut off in `ch3.md` and Tunneling is "others can follow the tunnel": no fight effect to reproduce.

## Requests

### to core (`engine/combat.mjs`, not edited by me)
- **Done by the core owner already**: `flags.hugeLike` (grapple immunity, elevated reach) is read in `combat.mjs` (`bigAttacker`, grapple `valid`); `engine/test-core-fixes.mjs` covers it. `huge` itself is untouched by Size Alteration now.
- Invisibility per target: read `att.flags.unawareTo` (array of enemy ids) instead of / in addition to the global `att.flags.attacksUnaware` in `attackFlow` (the +2 dice) and `declareDefense` (`aware`), so a hero attacking an enemy that DID spot it gets no bonus even if another enemy failed. The model keeps `attacksUnaware` at "every enemy failed" as the conservative fallback.
- Luck Control on the defender's own roll (the book adds the dice to the roll the target is about to make): a second interrupt pass after the defender's own block / dodge is chosen (`event.type "defence-roll"`) would let `luck:ward` stack with the defender's action without replacing it. The current model replaces the defender's roll by the ally's boosted roll and spends both quick actions.
- `pushDice` (suspicion 8): decide whether the initial 1s of a pushed roll count as stress, not only the dice that become 1 on the re-roll (core).
- `event.range` is never set on `attacked` events (only `event.spec.range`); the effect models were adapted, the event could carry it for convenience.

### to the adapter (`engine/adapter.mjs`, not edited by me)
- `ctx.item.destination` (zone id) for `Specific Location (Teleport)`; the model also accepts `c.flags.teleportDestination`.
- Signature Spell: the chosen power per boost (`c.flags.signatureSpells` / `item.signatureSpells`), Summoning `item.alliesPower`, Animal Control `item.animalType` (F18).
- A power named `Blast (Major)` / `Size Alteration (Massive)`: take the level from the note (only `Major Name` prefixes work today); spellings `Extra Limbs`, `Superspeed`, `Super Speed`, `Shape-shifting`, `Mind-Control`, `Duck and Weave`, `Sharp Tongued` do not resolve (the real pack actors do not use them).
- Options: pass `options.packOnly = { strikeHalve, secondWindBonus }` through to `simulate` / `createState` only if the table wants the pack text (default: book rules, both off). `c.flags.obsessionPresent = true` for a scenario that presents the obsession.

## Test and scenario impact

Final runs (all green): effect tests attack-defense / control (114) / modification (98) / talents-drawbacks-gear / fixes (73); `test-scenarios-ad-control` 907/907 (was 897/897: +10 new checks); `test-scenarios-mod-talents` 2183/2183 (was 2180/2180); `test-corpus` exceptions 0, model errors 0, NaN 0, not terminating 0 (unmatched kinds 15, suspicious 2: unchanged); `test-combat`, `test-gaps`, `test-adapter`, `test-core-fixes`, `test-sim`, `test-tactics`, `test-crits`, `test-integration` unaffected.

Expectations that changed because the fix is right (no A/B row had to be relaxed, no threshold moved):
- Strike armor-halving checks (scn-attack2): now run with `options.packOnly.strikeHalve`; the book default asserts the offer is ABSENT; the Piercing Strike check goes through a normal slugfest attack and asserts the stress is paid on a hit and not on a miss.
- Telekinesis throw impact (scn-control2, test-control): the wall's Armor 1 no longer reduces the impact (Damage 3 / 4 / 5 / 6 on an unarmored victim), the victim's own armor does (armor 2: Damage - 2).
- Size Alteration (mt-powers, test-modification): grown is not `huge` (hugeLike + Knockback / Slam immunity); Strike + grow and Emanation + grow use the shared best-of rule.
- Wings (mt-powers2, test-modification): no stress boost, 2 zones per action.
- Second Wind (mt-talents, test-talents): STRENGTH 5 = 5 dice (book); the +2 dice (7) is checked under the pack-only option.
- Obsessed (mt-gear, mt-items, test-talents): the default is no penalty; the A/B row now sets `flags.obsessionPresent = true` and still expects "harm".
- Redirecting Blast (test-attack-defense): absorbing 1 point already fires the shot.
