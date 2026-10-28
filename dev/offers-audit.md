# Offers audit (engine/audit-offers.mjs)

Run: `node engine/audit-offers.mjs [--fights=500] [--kind=power,boost,limit,talent,drawback,gear] [--only=Name,Name]` (about 4 minutes for everything). Raw numbers: `dev/offers-audit.data.json` (per item: every non-builtin offer id, how often it was available at a decision of the subject, how often the default policy chose it; defences are `int:<id>`).

Method: 238 items (powers at 4 levels, boosts / limits on their parent power, talents, drawbacks, gear), 500 seeded fights each with the default tactics policy, half in three generic setups (wall + handgun shooter, team with a hurt and a broken ally and a huge enemy, brawl with minions) and half in the item's own A/B scenario of `engine/mt-items.mjs`. "Available" = payable and at least one legal target; offers that exist without the item (Handgun, break free, release grapple, builtins) are subtracted.

## Result

First run: 78 offers available but never chosen. After the fixes below: 75. Four of the 78 were real effect-side defects (all of them in `engine/effects/talents-drawbacks-gear.mjs`); the other 74 are context: the offer cannot pay off in the audit arenas, or it is dominated by a sibling offer on purpose.

### Fixed (effect side, talents-drawbacks-gear.mjs, marked `[audit]`)
| Offer | Why it was never chosen | Fix | A/B afterwards (600 seeds, AB_RUNS=600) |
|---|---|---|---|
| `talent:Sniper` `sniper:*` | `penalty: 0.6` was a flat price for the burnt quick action, higher than the +2 dice gain (about +0.3 Health at pool 6) in every position, so the aimed shot never beat the plain shot (exactly 0 effect). | Price the aim like the tactics module prices a kept dodge/block: new `keptQuickValue` (0.5 x damage the most dangerous enemy that can still reach us would lose to our defence, counterattack of a won block included). Chosen when nothing threatens (275 of 275 times in the Sniper-rifle setup) or when +2 dice beat the dodge. | shootout: win 60.3% vs 59.0% (z 0.5), rounds 2.11 vs 2.35 (the shot kills faster). 8000 seeds: 59.4% vs 58.1% (z 1.7). Row stays `neutral` (the book's gain is small). |
| `talent:Hard Hitter` `hard-hitter:*` | same flat 0.6 | same `keptQuickValue` | brawl: win 54.3% vs 52.2% (z 0.8); 6000 seeds 52.1% vs 49.8% (z 2.5) |
| `gear:Pepper Spray` (and Taser) | score = expected damage only; the STUN (the target loses its next turn when damage gets through and its PRESENCE resist fails) was worth nothing, so a 1-damage spray lost to the unarmed slugfest. | new `stunValue` in `profileOffer`: P(damage gets through) x P(no six on the target's PRESENCE) x `lostTurnValue` (control.mjs, exported), 0 vs huge / already stunned targets. | duel: Pepper Spray win 57.2% vs 50.7% (z 2.3); Taser 62.7% vs 50.7% (z 4.2) |
| `talent:Leader` `leader` | the hint capped the benefit at the team total and ignored that a stressed-out ally is worth 2.2x, so a Resolve restore was never above the attack. | hint on the scale of the tactics `recover` offer (0.5 per Resolve, x2.2 stressed out, 1.2 x PRESENCE/6 expected), minus 0.35 stress. Chosen in the team setup now; the A/B `team` row has no ally low enough, so it stays 0.0 (26.8% vs 26.8%). |

### Not a defect (74 offers), by reason
- **Challenge-only** (`challenge:<Power>` for 28 powers, `fire:intensify` with score 0): objective offers for challenge scenes, there is no challenge in these fights. `challenge.mjs` picks them.
- **Longer-range variants of a movement offer** (`*-boost-full`, `*-boost-quick` 32 / 16 zones, `tele-allies-*`, `Interstellar Flight`, `Fast Tasks`, `Portal`, `Distant Travel`, `Specific Location`, `Brachiation`, `Gliding`, the Phobic / Alternate Form / Super Suit `fly-boost-full` carried over from the carrier Flight power): the arenas have 2 to 5 zones, the unboosted offer (no stress) already gets there, so the stress-paying one is correctly dominated. `tele-allies-1` ties with plain Teleport (9 + k vs 10) and loses the tie; teleporting a hurt ally into melee is also not obviously good. Surface Breather swim offers: no water in the arenas.
- **Evasion interrupts** `int:run-evade-16` (Untouchable Speed) and `int:tele-evade-16` (Quick Teleport): the 2-stress doubled-range copy (score 10) always loses to the 1-stress copy (score 14).
- **Conditional by design**: `nullify:passive` (needs an enemy passive power), `telekinesis:throw` (pays only next to a barrier), `plant:strike` / `plant:grapple` (score -1 without plants in the zone), `phase-in` (only when above a third Health), `adhesion-down`, `life-support`, `transform-attack` (machines only), `swing-pull` (score only when adjacent and the plain slugfest is stronger), `empathy-drain` / `empathy-mass-drain` (0.25 vs 2.0 for a slugfest: the book's effect really is weaker), `spell:*` Sorcery copies of other powers, `plan:defend` / `plan:misdirect` (siblings of `plan:attack`, score 0), `pickup` (nothing to pick up), `breaktrap` for Grow Only (4 times).

## Candidates that need a tactics change, not an effect change
- None found. Every offer whose score hint was wrong in the effect files I own is fixed above. Two soft spots worth a look by the tactics owner: a `kind: "buff"` self offer that burns the quick action but has `cost: "full"` (Sniper, Hard Hitter) is not charged `incomingQ` by the policy (only `cost: "quick"` or `alsoQuick` are), which is why the effect prices it itself; if the core grew an `alsoQuick` for these offers the policy would do it uniformly (needs `canPay` + `execute` to honour it for non-charge attacks and the unit test `Sniper` expects `spentQuick` after `run()`).
- Items from other effect files: no `score` / `valid` line was edited (no integration-bugs entry needed).

<!-- notes -->
