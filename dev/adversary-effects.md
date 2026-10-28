# Adversarial review of the effect models vs the rulebook (ch3 + ch4 numbers)

Scope: `engine/effects/{attack-defense,control,modification-movement-sensory,talents-drawbacks-gear}.mjs`, their coverage JSON, `engine/adapter.mjs` name/level mapping, against `data/book/ch3.md` (+ ch4 for weapons, armor, stunts, huge, knockback), `data/catalog.json` (pack text) and `data/raw/gears.json`. The book text is private: nothing below quotes it, only item names and paraphrased numbers.
Method: every power (all 4 levels), talent, drawback, boost, limit and gear item was compared with the model by code reading, then each suspicion was reproduced with a scripted-dice probe on the real core (`registerAll()` + `engine/scenario-kit.mjs`). Probes live in
`C:\Users\santa\AppData\Local\Temp\claude\C--Users-santa-AppData-Local-FoundryVTT-Data\c83b1102-3316-4b1f-ac96-15e1e69d4c9b\scratchpad\adv-effects\` (call it `$S`; run with `node $S/<file>`; helpers `_env.mjs`, `_k.mjs`).
No project file other than this report was changed. `engine/model.mjs` / `engine/tactics.mjs` were ignored as requested.

Severity: HIGH = changes fight outcomes for a common build; MED = clear rule deviation on a mid-common item; LOW = rare / cosmetic / reading choice.

## 1. Confirmed discrepancies (each reproduced)

### F1 (MED) Snare / immobilised: the victim can still shoot with powers and gear
- Book (Snare, Cold/Magnetism/Plant immobilise): an immobilised target cannot perform actions that need physical movement, explicitly including slugfest AND shooting attacks, until it breaks free.
- Model: only the core-built offers and `attack-defense.mjs` powers check it (`attackBlocked`, attack-defense.mjs:239; core combat.mjs:1212/1240). Power models in `control.mjs` (Fire Control, Telekinesis hurl, Cold, Electricity, Magnetism, Weather, Water, Matter...) and every gear weapon offer (`talents-drawbacks-gear.mjs:824-831`, `profileOffer`) never look at the status.
- Measured (`$S/p13-batch9.mjs`): snared enemy with Blast + Fire Control + Telekinesis + Strike + Handgun + Sharp melee weapon keeps `fire:shoot`, `fire:shoot-blaze`, `telekinesis:hurl`, `attack:weapon:Handgun`, `attack:weapon:Sharp melee weapon`; only Blast/Strike/slugfest/charge/grapple disappear. Snared gun-wielders therefore shoot normally. (With the Immobilize Only limit everything stays available, which is correct.)

### F2 (MED) Defiance's +dice against mind powers is never applied to Mind Control or Illusion
- Book: Defiance gives +3/+4/+5/+6 dice to resist powers such as Stun, Mind Control, Telepathy.
- Model: `attack-defense.mjs:552-556` adds the dice only when `roll.source` is in `MIND_POWERS` (or `roll.mental`). Only the Stun power passes `source`. `control.mjs:958` (Mind Control target roll) and `:731` (Illusion INTUITION roll) and `:1032` (Nullification) roll with no `source`.
- Measured (`$S/p03-batch1.mjs`, `p05-batch3.mjs`): Defiance basic target resisting Mind Control rolls 4 dice (pool 4, no bonus; book 7); Illusion the same; against Stun it correctly gets 7.

### F3 (MED) Rapid Fire and Sniper never work with power attacks (Blast, Fire Control, ...)
- Book: Rapid Fire = a shooting attack as a quick action at -2 dice; Sniper = +2 dice when a quick action is spent aiming right before a shooting attack. Both apply to any shooting attack.
- Model: offers are built only from gear weapons (`rangedProfiles`, talents file:244; offers :471-485). Nothing else registers `flags.attackProfiles`; no other file mentions the talents (grep of combat/tactics/model/adapter).
- Measured (`$S/p10-batch7.mjs`): hero with Blast + Rapid Fire + Sniper: offers contain no `rapid-fire:*` / `sniper:*`; with a Handgun they do appear. The coverage says `modelled: full, ignored: []`.

### F4 (MED) Emanation after Size Alteration stacks (should be best-of)
- Book: Strike, Emanation and Size Alteration bonuses to Slugfest Damage cannot be combined.
- Model: `setSlugfestSource` (attack-defense.mjs:52-58) recomputes `c.slugfestBonus = base + best source` and ignores the Size Alteration contribution that `applySize` (modification:440-460) wrote directly into `c.slugfestBonus`. Strike registered before growing is handled; Emanation toggled after growing is not.
- Measured (`$S/p03-batch1.mjs` P2): STR 4, grow (STR 6): damage 3; then Emanation on: damage 5 = ceil(6/2)+2. Best-of reading gives 4 (STR-4 base 2 + Emanation 2, or grown 3). Overshoot +1; with Potent Emanation (+3) +1 as well.

### F5 (MED) Size Alteration grow is modelled as `huge`, which grants far more than the book gives
- Book: grown = attack elevated targets, immune to grappling, Knockback and Slam. Nothing else.
- Model (modification:448 `c.huge = true`, acknowledged in the notes as "documented over-reading"): also immune to the Stun power / Stun & Suppressed stunts, Snare, Mind Control, Light/Sound blinding, Illusion, Animal Control, Deadly Hit, banter, Water-push, and it gives attackers with Bigger They Are +2 dice.
- Measured (`$S/p04-batch2.mjs` P7): a grown hero hit by a Stun power by an all-sixes attacker keeps no `stunned` status (huge immune).

### F6 (MED) Strike's "1 stress: halve armor" is not in the book text (pack-only)
- Book (ch3.md): Strike basic..monstrous = +1/+2/+3/+4 Slugfest Damage, nothing about armor. The pack description (catalog Strike basic/major/massive/monstrous) adds a stress-for-half-armor option; the model offers `Strike:armor-half` (attack-defense.mjs:19, :416) at every level, so every Strike hero gets a free armor-halving attack option (Find Weakness stunt in the book does that on an extra six).
- Repro `$S/p03-batch1.mjs` P1 (offer list contains `Strike:armor-half`). Decide which source is authoritative; the model follows the pack. Same category: F13.

### F7 (MED) Duplication: copy bonus is eaten by armor that does not come from `c.armor`
- Book: armor applies once per attack; the remaining damage depletes the copy bonus first.
- Model (modification:506-517) subtracts only `c.armor`, but the engine's single best armor comes from `armorOf` (Protection, Barrier, gear...). With Protection Massive (armor 4) and copy bonus 3, a hit of 6 should take 6-4 = 2 off the copies (copy left 1, no Health lost); the model removes all 3 (copy left 0). The copies are over-depleted whenever the armor is power- or gear-based.
- Measured (`$S/p03-batch1.mjs` P3): `armorOf` = 4, `copyBonus` after the hit 0 (expected 1), Health lost 0 in both.

### F8 (LOW-MED) Telekinesis throw impact uses the barrier's armor, not the target's
- Book (Telekinesis): the target thrown into barriers takes the power's Damage minus ARMOR on each impact (like Knockback; the ch4 Knockback example reduces by the victim's own armor, and the core's own `knockbackTarget` follows that).
- Model: `control.mjs:342-359` uses `zones.knockback` (which subtracts the BARRIER armor, zones.mjs:96) and then applies it with `bypassArmor: true`.
- Measured (`$S/p14-tk.mjs`), basic TK (Damage 3), one wall of armor 1: target armor 0 -> 2 lost (book 3); armor 2 -> 2 lost (book 1); armor 4 -> 2 lost (book 0).

### F9 (LOW-MED) Cold Control ice barrier is quick-only, never an interrupt
- Book: ice barrier (Armor 3, self or a target in the zone, up to three) as a quick action on the turn OR as an interrupt action.
- Model: `Cold Control` has no `interrupts` hook (control.mjs:415-452), unlike Barrier.
- Measured (`$S/p16-interrupts.mjs`): shot at a Barrier hero with an interrupt-happy policy: 0 damage; Cold Control hero: 3 damage (no barrier raised).

### F10 (LOW-MED) Specific Location (Teleport) limit removes every Teleportation offer
- `modification:344` `if (specific && !dest) return []`, and the adapter never fills `ctx.item.destination` (grep of adapter/model/tactics). Probe `$S/p12-batch8.mjs`: Teleportation + limit -> `offers []` (plain Teleportation -> `tele-base-quick`, `tele-boost-quick`). The book power teleports to its fixed destination; the model silently does nothing in a fight.

### F11 (LOW) Guidance: the interrupt half is missing
- Book: Guidance also lets, as a quick interrupt with a PRESENCE roll, another hero block or dodge without spending their own action. Model has only the full-action bonus-action part (control.mjs:698-715, no `interrupts`). Coverage says `modelled: full`, ignored lists only range/refusal.

### F12 (LOW) Shapeshifting wings can fly 4 zones for 1 stress
- Book: wings let you fly up to 2 zones in a single action (no stress option stated). Model `modification:835,839` uses n 2 / boostedN 4 and `noteMove(cc, 2, 4)`. Probe `$S/p06-batch4.mjs` P12: offers `wings-base-quick` and `wings-boost-quick`.

### F13 (LOW, pack-vs-book) Second Wind: +2 dice
- Book text of ch3.md: roll STRENGTH instead of PRESENCE to rally yourself. Pack text adds +2 dice. Model offers `second-wind` with `dice: 2` (talents file:611). Probe `$S/p06-batch4.mjs` P10. The coverage notes do not flag this as a pack-vs-book choice (they flag Hard Times/Obsessed etc.). The ch3.md file may simply be cut short here; decide.

### F14 (LOW) Redirecting Blast needs 2 absorbed points
- Book: shot with Damage equal to the points absorbed. Model requires `absorbed >= 2` (attack-defense.mjs:505). Absorbing 1 gives no shot. Probe `$S/p04-batch2.mjs` P8: absorbed 1 -> enemy 20 -> 20, absorbed 2 -> 18.

### F15 (LOW) Piercing Strike / Strike armor-halve pay their stress on a miss
- Book: the stress is taken "when you hit". Model offers pre-pay 1 stress through the engine (`attack-defense.mjs:417`). Probe `$S/p26-piercing.mjs`: all-miss dice, stress paid 1. (Burst Effect-style "declare then pay" is right; Piercing is a post-hit choice.)

### F16 (LOW) Invisibility: the first attack is "unaware" (+2 dice, cannot be blocked or dodged) regardless of what the defender perceives
- Book (Invisibility): spotting you needs a -3 INTUITION roll; enemies who fail cannot attack you; surprise attack (alone) gives opponents -3 to their roll; ends when you attack. The +2 dice / no defence comes from the ch4 "Unaware Opponents" rule, which needs an actually unaware target. Model: `modification:918` sets `attacksUnaware`, read at combat.mjs:655 and :760 for every first attack from invisibility (probe `$S/p06-batch4.mjs` P11: flag set). Assassin-style first strike is granted unconditionally. Reading choice, probably generous.

### F17 (LOW) Cold Control freeze and Magnetism pin ignore huge creatures
- Book: only Snare, Stun, Light, Sound, Mind Control, Animal Control, Illusion, Water-push mention huge immunity (plus the generic grapple rule). Cold Control and Magnetism immobilise have no such clause; the model's shared `immobilise()` (control.mjs:193) skips huge targets. Probe `$S/p09-batch6.mjs` P26: huge target not frozen/pinned. (Plant Control grapple version: huge cannot be grappled, so correct.)

### F18 (LOW) Signature Spell boost cannot work from an adapted actor
- The boost has no field for the chosen power; Sorcery reads `ctx.item.signatureSpells` / `c.flags.signatureSpells`, nothing in the adapter fills them. A Sorcery hero with Signature Spell casts basic versions (probe `$S/p12-batch8.mjs`). Coverage says `partial`, noted. Related: Summoning "powered allies" (`ctx.item.alliesPower`) and Animal Control "Specific Animal Only" (`ctx.item.animalType`) are also never supplied, so Summoning never picks the powered feature.

### F19 (LOW) Shrink penalty applies to Distress
- Shrink: "all physical attacks against you" get -2/-3/-4/-5 dice. Model (`modification:469`) skips only `attackerKind === "mental"`; the core passes `spec.kind` ("shooting") for Distress, a psychic assault, so the penalty applies to it. Not measured end to end (hook returns 2 for shooting, 0 for "mental" per `$S/p10-batch7.mjs`).

### F20 (LOW) Cyclone throws to an arbitrary zone
- Book: thrown into adjacent zones "of your choice". Model (`control.mjs:1309`) takes `opts[0]` of the neighbour list (can be toward the caster). Probe `$S/p25-boosts.mjs`: enemy from B thrown to A (the hero's own zone).

### F21 (LOW) Stealthy / Invisibility "alone" conditions are not checked in the surprise roll
- Stealthy: penalty only when attacking alone or with other Stealthy characters; Invisibility surprise: "alone". Core (`combat.mjs:1658`, outside the effect files) takes the MAX penalty over all ambushers, so one Stealthy member penalises the whole surprised side even with non-Stealthy attackers.

## 2. Pack-vs-book decisions checked (coverage notes)
- Hard Hitter / Martial Arts / Rapid Fire / Sniper as DICE (pack ships them as disabled bonuses): matches the book text. Rapid Fire/Sniper coverage claim is wrong for power attacks (F3).
- Bigger They Are as +2 dice vs huge: matches the book (pack ships +2 Slugfest Damage, disabled).
- Melee weapons roll FIGHTING (pack: STRENGTH): matches ch4 Slugfest.
- Hard Times -2 per copy, min 1: matches the book; pack effect (-1) correctly ignored. `stats.resources` becomes `-2n` when the base is unknown (no combat effect).
- Obsessed: -3 INTUITION to notice, -1 others (pack has -3 REASON, -1 on the rest): model follows the book. CAUTION: the default is "obsession present" so the hero gets -1 die on every roll including dodge/block/attack in every simulated fight (`talents:761-767`, probe `$S/p08-batch5.mjs` P16: attack -1, dodge -1, intuition -1). The book only applies it when "presented with the object" (reading choice, harsh).
- Smoke grenade: book says single use, vision-blocking, damage "-": model marks singleUse, no offer (no vision model). Consistent.
- Second Wind and Strike armor-halving: pack-only additions, not flagged as decisions (F13, F6).
- Impervious / Plasticity / Deadly Strike / Piercing Strike / Toxic Strike / Sudden Strike / Quick Blast exist twice (power-model implementation + generic copies in `talents-drawbacks-gear.mjs` B/L tables). `safe()` registration skips the generic copies because the earlier area files already registered the marker, so there is NO double counting; the generic copies are dead code (their hooks never run). Checked by registry + probes.

## 3. Silent-no-op / mapping checks
- Names: every catalog power (69), talent (57), drawback (15), boost (85), limit (40) and every pack gear name (46) has a registered model (`$S/p02-names.mjs`: 0 missing, 0 extra).
- Real data audit (`$S/p22-realnames.mjs`, 391 power / 347 talent / 42 drawback / 114 boost / 23 limit items on the 1560 pack actors): only 15 distinct unmatched names, all homebrew (Banishment, Lunar Frenzy, Invulnerability, Hive Mind, Mindless, Reverse Aging, ... one limit "Reduced Hearing"). No pack item of the book power list fails to map.
- Level mapping: pack levels for Strike/Protection/Extra Limb(s)/Size Alteration are explicit per item. `inferLevel` cannot recover levels for Strike, Extra Limb(s), Size Alteration from the description (`$S/p01-levels.mjs`: 9 of 16 leveled catalog items infer basic) but it is only a fallback for an empty `system.level`; "Major Protection"/"Massive Strike" name prefixes map correctly (`$S/p21-names.mjs`).
- Adapter weakness: a power named "Blast (Major)" or "Size Alteration (Massive)" resolves with `note: "Major"` but the level is NOT taken from the note (only the `Major Name` prefix is), so it falls back to description inference / basic. "Extra Limbs", "Superspeed", "Super Speed", "Shape-shifting", "Mind-Control", "Duck and Weave", "Sharp Tongued" do not resolve (the book spells "Extra Limbs"). Real pack actors do not use these spellings (see audit).
- Boosts/limits modelled as markers: all names are referenced by their parent (`hasB`/`hasL`). Reference-only (no observable effect without more input): Signature Spell, Specific Matter, Specific Animal Only (F18), Specific Location (Teleport) (F10).

## 4. Verified correct (code read + probe where marked P)
Level tables, ranges, damage and zone counts at all four levels, checked end to end with scripted dice (`$S/p15-levels.mjs`, `p18-tables.mjs`, `p19-strike.mjs`): Blast, Cold Control, Electricity Control, Fire Control, Magnetism Control, Telekinesis (hurl), Weather Control, Water Control (1/3/4/5, range 0/1), Matter Control (P); Protection 2/3/4/5, Defiance armor 3-6 vs stress only and dice 3-6 vs Stun, Barrier armor 3-6 and 3-6 simultaneous barriers, Strike +1..+4 and best-of with Emanation when Emanation is switched on first, Snare break penalties 2-5, Size Alteration +/-2..5 (AGILITY floor 1, STRENGTH cap 12), Extra Limb(s) +2..+5, Duplication 3/5/7/9, Signature Item +2..+5 (P). Read only: Distress, Earthquake (Damage 2-5, +2 dice, area, immunity), Luck 1-4 dice, Illusion -0..-3, Mimicry caps 6/8/10/12, Summoning (rating 4, Resolve 6, features 1-4, +2 allies), Nullification levels, movement rows 2/4/8/16 with x2 for 1 stress (Flight, Leaping, Super-Speed, Teleportation, Swinging with Fast Swinging, Swimming with Fast Swimmer), Burrowing, Transformation (weight 4/6/8/10, Damage 3-6, ignores armor, range 0).
Mechanics probed correct:
- Electricity Control: armor halved rounding up (armor 3 -> damage 1), +2 dice vs conductive, Discharge stress/boost, stun needs penetration after halving (P).
- Stun power: Damage 3 must beat armor (armor 3 no penetration, armor 2 stuns); huge immune; Potent Stun -2 on target roll (P).
- Distress: stress = damage - armor (3 vs armor 1 -> 2); Mental Distress ignores armor; Defiance armor 3 zeroes it (P).
- Affliction: -3 (-4 Potent) to all attribute rolls, movement becomes a full action, PRESENCE roll with penalty at the victim's own turn; Snare: status, break roll full action with level penalty, huge immune (P).
- Barrier breach only when damage gets through (hit 3 vs armor 3 keeps it, hit 5 breaches one layer); single best armor between Barrier and Protection (P).
- Energy Absorption dice = absorbed points, spent on FIGHTING/STRENGTH/AGILITY only; Impervious (crit ignored below 12, immune to Deadly Hit); Regeneration +1 per turn; Healing 3 per six; Quickness once per round, 1 stress (P).
- Potent Emanation touch damage 4 (armor of the attacker applies: reading choice), Toxic Strike (STR roll each turn else 1 damage ignoring armor), Sudden Strike (interrupt, 1 stress, hits first), Terrifying Illusions (3 minus sixes, lose turn on none), Dreadful Darkness (2 per round, sixes cancel), Full Immunity / Immunity element, Wellspring, Delayed Summoning (P).
- Weather Control storm -3 dice on shooting attacks only, Darkness Control -2 dice and no attacks into other zones (P).
- Fire Control: burning Intensity equals base Damage; Intangibility / Quick Travel / Quick Teleport / Barrier interrupts auto-miss or armor as designed (P).
- Weapons table (all 17 hand weapons + 9 vehicle weapons: bonus, Damage, range, sharp, full auto, area, single use, no movement), armor table (Kevlar 1, Riot 2 with -2 INTUITION, Archaic 2 with -2 AGILITY/INTUITION), tool bonuses (+1/+2) and talent numbers (Evasive +2 dodge, Charger +2 charge, Hard Hitter/Martial Arts/Rapid Fire/Sniper numbers, Determined/Durable +2 up to 5, Find Weakness halve rounding up, Resilience, Killer/Lucky Break, Merciless, Warning Call +2, Tactical Support +2 per six, Commander, Leader, Inspiration, Medic, Motivator, Overconfident threshold, Phobic, Vulnerable, Reliant, Cursed, Alternate Form / Super Suit / Gear Dependent / Power Loss) read against the text, no deviation beyond the items in section 1.

## 5. Unverified suspicions (not reproduced, or reading-dependent)
1. Untouchable Speed / Quick Teleport that cannot get out of range still fall back to a normal dodge roll inside the same quick action (combat.mjs:799 treats a `defend` offer without `autoMiss` as the dodge). Probe `$S/p17-sp.mjs`: shooter in the next zone, Untouchable basic: hit false, stress 1, hero did not leave. Book: the move IS the quick action; no dodge. Equal to a plain dodge plus 1 stress, so mostly harmless; not rated.
2. Luck Control: the real core never offers `luck:ward` (`!ctx.api?.attack`), so +dice for a defending ally as an interrupt is not available; only the own-turn `luck:boon` and the -dice on the attacker.
3. Defiance vs action banter stress: unclear whether banter is "an attack that inflicts stress"; not modelled either way.
4. Dodge not included in the Duplication copy bonus (only attack, block, STR resist, physical objective rolls); the book says any roll where copies can help.
5. Obsessed / Frightful / Stranger apply at "always on" / banter level by default (see section 2).
6. Gravity Control: flyers are not exempt from the crash (note says literal reading); ch4 says some powers negate falling risk.
7. Explicit Interrupt cost of Intangibility phase-walk: book says no action, model uses a quick (or full) action offer (`modification:792-800`).
8. Pushing: `pushDice` (combat.mjs) counts only dice that become 1 on the re-roll as stress; whether initial 1s also count is rule text dependent (core, not effect).
9. Mimicry only considers FIGHTING/AGILITY/STRENGTH for attribute copies.
10. `Hard Times` writes `stats.resources = -2n` when no base is known; harmless today.
11. Caveat of the sweep: a state-independent signature diff (`$S/p24-noop.mjs`) cannot see effects that need a live state (Cyclone, Sonar, Tunneling, Controlled Phasing, Miraculous Recovery, Item Dependent...). Those were checked by reading, and Cyclone/Terrifying/Dreadful/Wellspring/Delayed by `p25-boosts.mjs`; Sonar, Tunneling, Controlled Phasing, Miraculous Recovery, Traumatic Duplication, Breathing Only, Gliding, Item Dependent, Multiple Mimicry, Power Leech, Air Control Only were only read.

## 6. File index (probes)
`p01-levels` (inferLevel vs catalog), `p02-names` (registry vs catalog), `p03-batch1` (Strike halving, Emanation+grow, Duplication+Protection, Defiance vs Mind Control, storm), `p04-batch2` (storm/darkness/grown-Stun/Redirecting/Cold interrupt), `p05-batch3` (storm, darkness, Defiance vs Illusion/Stun), `p06-batch4` (Second Wind, Invisible, wings, Affliction, Snare), `p08-batch5` (Obsessed, Electricity, Stun, Distress, Energy Absorption, Impervious), `p09-batch6` (Impervious, Fire, Barrier, Regeneration, huge immunities), `p10-batch7` (Rapid Fire/Sniper, Hard Hitter, Shrink), `p12-batch8` (Specific Location, Signature Spell), `p13-batch9` (snared offers), `p14-tk` (Telekinesis impact), `p15-levels` (damage/range tables), `p16-interrupts`, `p17-sp`, `p18-tables`, `p19-strike`, `p20-misc`, `p21-names`, `p22-realnames`, `p23-lvdesc`, `p24-noop`, `p25-boosts`, `p26-piercing`, `p07-diffdesc` (pack-only sentences: Strike halving, Second Wind +2 are the only gameplay differences).
