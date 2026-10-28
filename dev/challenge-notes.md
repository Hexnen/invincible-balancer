# Challenge actors: where the numbers live (adapter / scan agent, 2026-10-27)

Verified live (Foundry 14.363, world `invincible`, system 2.1.8) and in `data/raw/npcs-creatures.json`.

## Data
- `system.derived.health` = Challenge Rating (value counts DOWN, max = start). `system.derived.resolve` = Time Limit (value counts down, max = start).
- The compendium (`invincible-core.npcs-creatures`) DOES store the limit: Runaway Train 3, Doomsday Device 3, Extreme Weather 4, Magical Ward 3, Toxic Accident 5, Hostage Negotiation 3.
  Only two are 0/0: Burning Building (no limit in the book) and Complex Investigation (book: 2 DAYS; the text says "in two days").
  So the earlier "Resolve is always 0" was Complex Investigation (and fresh blank `Challenge` actors) only.
- The time UNIT is not in the system: it is the sibling module's actor flag `flags["invincible-plus-ultra"].timeUnit` (rounds | minutes | hours | days | weeks; missing = rounds).
  Its combat hook only ticks "rounds" challenges. The adapter does the same: a non-round unit gives `timeLimit: null`, `special: true`, `timeIn: { n, unit }`.
- Compendium challenge actors have NO items, no flags, no `compendiumSource` (null even for world copies made via `Actor.create(doc.toObject())`), the same portrait
  (`challenge.svg`), a `subtitle` (one-liner) and a `biography` (HTML with "Suggested objectives"). The system renames the token/actor on create ("Challenge").

## Matching a book challenge (`matchBookChallenge`, first hit wins; `def.match = { how, book }`)
flag `flags["invincible-balancer"].book` -> source id (`flags.core.sourceId` / `_stats.compendiumSource` / `duplicateSource` ending in a known pack actor id, `BOOK_ACTOR_IDS`)
-> exact name (actor, then prototype token) -> copy suffix stripped ("Runaway Train 2", "(copy)") -> subtitle -> biography keywords (exactly one challenge must match) -> fuzzy name.
The portrait is useless (shared). Unmatched challenges keep a generic definition; their objectives are read from items, else the biography ("Name: Heroes can ... rolling for STRENGTH"), else "Handle it".

## CR / time (`challengeFromActor(actor, { index?, side? })`)
- CR: Health value; else "Challenge Rating: N" in the text; else the book's. `solved: true` when value 0 with max > 0.
- Time: Resolve value > 0 (unit: flag, else text if it names the same number, else book unit, else rounds) > Resolve 0 with max > 0 (`expired: true`, limit 1)
  > text ("Time Limit: 3 rounds", "within three rounds", "in two days") > book > none (`special: true`, `source.time = "none"`).
- `def.source = { cr, time, objectives }` records which path was used (health | resolve | resolve-expired | biography | book | none | items | generic).

## Sides and hazards
- `def.side` is `"friendly"` (the party works it) unless the actor flag `invincible-balancer.side` is `"enemy"`. The token disposition does NOT set it.
- `def.hazardOnly` (side null, never worked, only its hazards act): flag `invincible-balancer.hazard` / `hazardOnly`, or a name / token name containing hazard, trap, environmental, ambient, scenery, background.
- Scene scan: a challenge token is kept whatever its disposition (neutral / secret too); the item's `side` is only informational.

## Bridge (challenges lines only)
All challenge definitions go to `createState({ challenges })` (sim). `challenge` (the first workable one, hardest CR/time first) is what `model.mjs` and `advisor.mjs` still rate (they read ONE challenge:
`model.mjs` line ~164, advisor edits `input.challenge`). `advisor-worker.mjs` ignores the new `challenges` arg; to feed it all, it would need `{ challenge, challenges }` into `advise({ input })`.
