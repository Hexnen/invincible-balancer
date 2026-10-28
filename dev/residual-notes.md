# Residual notes (mod-talents / corpus agent), 2026-10-27

## 1. A/B scenarios that were saturated (win rates of both sides under 8% or over 92%), now redesigned
Detection: every A/B row of `dev/scenario-report-mod-talents.md` with both win rates < 8% or both > 92%. Before: Extra Limb(s) x4 (brute), Intangibility walled, Duplication + Restorative / + Traumatic (even duel, 97%), Elongation + Stretch Grapple (brute), Signature Item + Throwable Item (chase), Rapid Fire, Sniper (chase, the subject had no gun), Subdue (brute). After: none (re-checked on the 2000-seed report).

New scenarios in `engine/mt-benefit.mjs`:
- `wrestle`: one zone, STR 7 subject against FIGHTING 7 / STRENGTH 3 / Health 9. A clear STRENGTH edge, so the default tactics grapples by itself; base win 37.5%. Extra Limb(s) basic win 55.6% (z 11.7), health margin z 9.5; monstrous 73.2%. `x: { pp: { grappleValue: 6 } }` is DROPPED (no longer needed; the old `brute` scenario simply was a lost fight, 1% win). Stretch Grapple (51% vs 37.5%) and Subdue (45% vs 37.5%) now measure a real benefit (expect raised from neutral to benefit).
- `walledNear` (wall Z1|Z2, shooter Z4, Health 4): Intangibility phase-walk 32% vs 0%.
- `thrower` (STR 8 subject, shooter 6 zones away, Health 6): Throwable Item 32% vs 16% (expect raised to benefit).
- `shootout` (both sides get the same gun; talent only on the subject): Rapid Fire 64% vs 51% (expect raised to benefit). Sniper: exactly 0 effect, see 3.
- `duelStrong` (enemy 5/5/4, Health 9; Duplication major wins 64%): Restorative (0.00 difference, neutral) and Traumatic (-0.3 Health, harm) are measurable.

## 2. Model change (engine/effects/modification-movement-sensory.mjs, Intangibility phase-walk)
The `phase-walk` offer scored only when ONE step across the wall was impossible without phasing, i.e. only standing right at the wall; a phase-walker never walked to the wall (rounds 10.4, 0 wins in the old walled row, whose strong-looking Health margin came from stalling). It now also scores when the whole route to the target exists only through the wall (plan with 30 zones, with and without ignoring borders). Effects tests pass (98).

## 3. Not fixed, outside the owned files
- `talent:Sniper` (talents-drawbacks-gear.mjs): the aimed-shot offer (`penalty: 0.6`, costs the quick action) is never chosen by the AI (shootout 57.7% vs 57.7%, identical to the seed). The +2 dice never fire in any sim. Needs a score / penalty re-tune by the gear owner.
  FIXED by the offers audit ([audit], dev/offers-audit.md): the flat 0.6 price of the burnt quick action is replaced by `keptQuickValue` (what the tactics module would pay for the kept dodge/block); shootout now 60.3% vs 59.0%, rounds 2.11 vs 2.35, aimed shots chosen in every position where nothing threatens.
- test-advisor ("easy band 70-85%") and test-model ("more minions lower the heroes' advantage") fail; both fail identically with my Intangibility edit reverted (tactics / advisor side, not this area).

## 4. Corpus draws: Damien Darkblood 56%, Octoboss 48% (traced; the effect models are faithful, no model change)
Method: 60 traced mirror fights each plus item ablations (100 mirror fights per row, draw %).
- Damien Darkblood: draws 57% full; without Sorcery (the Barrier spell) 64% (so Barrier is NOT the cause); without Quick Travel 14%, without Protection 10%, without Regeneration 7%, without Teleportation 51%. Trace: 24 of ~35 slugfests per fight "miss" (Quick Travel: 1 stress, the attack misses automatically; Resolve 10 plus Resolve recovery covers ~25 dodges), and once it runs dry the remaining hits are Damage 3 against Armor 2 (Protection) or 3 (Barrier from Sorcery; the book says only one armor at a time, the engine takes the best) = 0-1 damage against Regeneration 1 per turn. Damage dealt master to master: 16 per 30 rounds against Health 7 + 30 healed. All of it is the book arithmetic.
- Octoboss: draws 56% full; without Summoning 1%, without Protection 0%, without Regeneration 3%, without Durable x3 18%. Trace: Summoning is a legal full action every time the allies are gone (the book only forbids a second summon while allies are alive), 17 casts per fight; 2/3 of the masters' attacks go to the summoned minions (22 vs 8.6 per fight; damage 90 into minions vs 30 into masters), the other 4/5 of the damage a master takes is absorbed by Armor 2 and Regeneration 1/turn. Summoned allies already vanish when their master is broken and each point of damage kills one ally (Health = members), as the book says.
- Conclusion: draws come from the AI choosing to kill the cheap summons (and to shoot at a dodge-capable target) instead of the summoner / a softer target, which is a target-selection matter for tactics (see dev/integration-bugs.md, "Mod-talents agent"), not an effect-model error. Corpus after this pass: Damien 56%, Octoboss 48% (unchanged), Monster Girl and Dinosaurus 100% (zero-damage builds, unmatched drawbacks; known).
