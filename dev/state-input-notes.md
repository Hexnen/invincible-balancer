# Live fight state: what the simulator reads from the table

The simulator starts from the CURRENT state of a fight, not from a fresh round of full-health actors. This file lists every Foundry data path read, who reads it,
and how it maps to the engine. Owner: adapter (`engine/adapter.mjs`) and scene scan (`scripts/scene-scan.mjs`); the engine edits are marked `[state]` in `engine/combat.mjs`.

Data flow: `scanScene(scene, settings)` -> `scan.combat` + per item `item.live` -> `engine-bridge.toCombatants(items, settings, scan)` -> `actorToCombatant(actorData, { live, ... })`
(per token) and `buildStartMidRound(scan.combat, ids)` (per fight) -> `createState({ combatants, options: { startMidRound } })`.
Master switch: the `readActions` setting (off = every token starts a fresh round with full actions, no tracker order, marks ignored; conditions and injuries are still read).

## 1. Speed
| source | path | use |
|---|---|---|
| actor | `actor.system.initiativeKept` (in `toObject()`) | `c.speed = max(1, round(initiativeKept))` = initiative draws per round |
| tracker | number of `combat.turns` entries with the token's `tokenId` (yze-combat duplicates a speed-N token into N combatants) | `opts.live.combatEntries`; `c.speed = max(initiativeKept, entries)` |
The engine draws `speed + flags.initiativeDraws` cards per round (Quickness etc. add to it in their `prepare`). In the round in progress a speed-N token with fewer tracker entries than N gets the missing draws after the current turn.

## 2. Round in progress (used actions, order, whose turn)
Tracker (read in `readCombat(combat, sceneId)`; combat = `game.combats.active ?? game.combat`, only if `started` and of this scene):
| path | meaning |
|---|---|
| `combat.turns[i]` (`id`, `tokenId`, `initiative`, `isDefeated`) | the live order (already sorted by the tracker: yze-combat sorts by the card) |
| `combat.turn` | index of the current entry. `i < turn` = acted, `i == turn` = current, `i > turn` = pending |
| `combat.round` | informational (the simulator's first round is always "round 1" = the rest of this round) |
`usable` = started, a turn is active, and at least one living combatant has an initiative (yze-combat nulls them all between rounds while the cards are redrawn = "waiting": the order is meaningless, the fight starts from a fresh round).
`buildStartMidRound` -> `options.startMidRound = { order: [{ id: tokenKey, card, status: "acted"|"current"|"pending", extra, challenge }], runRoundStartHooks }`.
`card` = the tracker's initiative when the live order is ascending (Combat Veteran reads it), otherwise the rank. Defeated entries, entries without an initiative and tokens outside the fight are dropped.

Action marks (statuses of the ACTOR, yze-combat): `fastAction` / `slowAction` (setting `slowAndFastActions`), `action1..9` (setting `singleAction`). Shared by all entries of a token and only trustworthy for the OWNER entry
(= the last entry of the token at or before `combat.turn`; see `invincible-plus-ultra/scripts/party/actions.mjs`). `liveOfToken` decides:
| situation | `live.turnKind` | meaning |
|---|---|---|
| owner entry is the current one | `current` (slot = its slot) | marks = actions spent so far in this turn |
| token has a pending entry, the owner is not current | `interrupt` (slot = first pending) | marks were spent OUT OF TURN (quick action used as an interrupt) |
| all entries acted | `null` | marks ignored (turn is over) |
| no usable combat | `current` slot 1 | marks travel anyway (a round with no tracker): the bridge then starts a mid-round with no order |
Mapping (`startTurnFromMarks`) -> `c.startTurn`, applied by the engine in the first round (`resetTurns(state, mid)`):
- fast/slow mode: `fastAction` = QUICK spent (`quick 0, spentQuick 1`), `slowAction` = FULL spent (`full 0`); `interrupt` kind also `interruptsLeft 0`.
- single mode: the entry's own `action<slot>` = whole turn spent (`full 0, quick 0`); as an interrupt = quick spent.
- Mode: `settings.actionMode`, else read from the marks, else yze-combat's own settings, default fast/slow.
Engine behaviour (`[state]` in combat.mjs): "acted" entries are skipped; the current entry keeps `startTurn` and does not get the fresh actions of an extra turn; combatants missing from the order draw a card and act after the current entry;
a lead challenge without an entry ticks last (card 11); surprise rolls, hazards and burning damage of the round start are NOT repeated; `onRoundStart` hooks DO run (per-round flags), set `runRoundStartHooks: false` to skip. Round 2 onwards is a normal round.
Not modelled: how many interrupts were really used (only "a mark was spent out of turn" is known), held-off cards, partial progress of Full Auto etc.

## 3. Conditions, critical injuries, broken state
Health / Resolve: `actor.system.derived.health.value` / `.resolve.value` (prepared data, copied by `actorSnapshot`). Karma is ignored.
Statuses: `opts.live.statusIds` (= `actor.statuses`) plus `effects[].statuses[]` of ENABLED active effects (plain data). Engine mapping (case-insensitive id):
| Foundry status id | engine |
|---|---|
| `stun`, `stunned`, `dazed` | `stunned` (misses its next turn, then removed) |
| `restrain(ed)`, `immobilize(d)`, `immobilise(d)`, `trapped`, `paralysis`, `entangled` | `trapped` (cannot move or slugfest until a break-out roll) |
| `burning`, `fire`, `onfire` | `burning` with `data.intensity = opts.burningIntensity ?? 3` (fire attack at each round start; the first one is skipped mid-round) |
| `unconscious`, `sleep` | `broken` + `flags.ko` (out, cannot rally) |
| `dead` | `dead`, `broken` |
| anything else (`prone`, `blind`, `fly`...) | not modelled, listed in `c.adapter.ignoredStatuses` (`fly` only lifts the altitude, section 4) |
`grappled` is not mapped: it needs the partner's id.
Critical injuries: embedded items of type `criticalInjury` (`system.healingTime`, `system.lethal`). `critFromItem`: the item name matches the engine's table by name ("Bloodied!" -> `bloodied`), otherwise the dice penalty in the
description ("-2 dice to ... FIGHTING, AGILITY, STRENGTH") picks the row with the same penalty (plus arm / leg / knocked out / die-unless-stabilised flags); unreadable ones go to `c.adapter.unmatchedInjuries`.
Result: `c.crits` rows (`{ n, id, from: "scene" }`): the worst dice penalty per attribute applies to every roll, crushed leg makes ground movement a full action, knocked-out rows set `broken` (cannot rally), dying rows set `flags.dying`,
dead rows `dead`; `system.lethal` on an unreadable-as-dying row also sets `flags.dying`. New crits in the simulation get +1 per existing one (book "Multiple Crits"). Health 0 = broken (already done by the engine).
`state: "full"` skips statuses, injuries and spent actions (a fresh, healthy copy).

## 4. Token elevation -> altitude (`altOf(elevation, gridDistance, rules)`)
`squares = token.elevation / scene.grid.distance` (elevation is in scene units). Engine altitudes (`zones.mjs` ALT): 0 ground, 1 elevated, 2 sky high, 3 orbit.
- elevation <= 0 -> 0 (ground); with a flight status (`fly`, `flying`, `hover`, `levitate`; setting `flyLifts`, default on) a token at 0 counts as 1 (flying low, drawn on the ground).
- 0 < squares < `skyAt` (default 10) -> 1 elevated (roofs, low flight: melee still possible against a huge creature, ranged attacks fine).
- squares >= `skyAt` -> 2 sky high; with `orbitAt` (default none) set and squares >= `orbitAt` -> 3 orbit.
- sky high / orbit: no ranged attacks across altitudes, altitude changes there are a full action (`zones.canShoot`, `altitudeCost`). Elevation never changes the zone; two tokens in one zone at different altitudes keep their altitude.
Settings read by the scan: `skyAt`, `orbitAt`, `flyLifts` (not yet in the settings panel: set by passing them to `scanScene`).

## 5. Resources / Hard Times
`actor.system.resources` (integer, minimum 1) is read from the STORED (source) data: `c.stats.resourcesStored` and `c.stats.resources`. The `Windfall` (+2 per copy) and `Hard Times` (-2 per copy, minimum 1) models adjust `c.stats.resources`
in `prepare`, so the value must NOT be the prepared one (the pack's own Hard Times effect only subtracts 1 and would be counted twice). `opts.resources` overrides the stored value. Resources have no effect on combat (book ch.2); it is kept as a stat for reports.

## Not read (by design)
Karma, reputation, biography; active effects that are not statuses and do not change attributes or `system.derived.*`; effect durations (`rounds` of a condition are unknown, stun is consumed by the next turn); positions inside a zone.
