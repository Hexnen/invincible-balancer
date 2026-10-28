/* [gaps] CHASES (book ch.4 "Chases"): a separate mini-engine. No action map: only the relative distance in zones is tracked; the rounds are played like combat,
   but every round starts with the movement contest. Participants are ordinary engine combatants (heroes, npcs, vehicle pilots with crews), the dice / damage / attack machinery is the
   combat core's: a throw-away line map z0 .. zN is built so that the crew's ranged attacks respect their weapon ranges against the CURRENT chase distance.

   Round: [obstacle roll] -> [attribute rolls to navigate it, prey first, then pursuer, no action] -> movement: opposed AGILITY (+ Maneuverability for vehicles, + chase modifier for the faster
   side), both sides active (both may push: first the prey, then the pursuer); the winner changes the distance by 1 zone per 6 more than the loser (never below 0) -> distance 0: the pursuer may charge / ram
   (cannot be blocked) -> crew attacks (pursuer crew first, then prey crew; mounted weapons once per round) -> end checks (too far = escaped; either side may give up or start a combat at the start of a round).
   Result: { outcome: "caught" | "escaped" | "combat" | "gave-up" | "lost-path" | "stalemate", reason, rounds, distance, log, rolls, attack?, obstacles[], damage... }.
   Numbers only from the book table: chase modifier x2 +2, x3 +3, x4 +4 ...; D66 obstacles 11-36 clear, 41-42 dead end, 43-44 can't see (-2), 45-46 out of the way, 51-52 unsteady (-2),
   53-54 close call (1 damage), 55-56 blocked, 61-62 obstruction (D6 damage), 63-64 hidden path, 65-66 shortcut. */

import { createState, standing, slugfestDamage } from "./combat.mjs";
import { makeMap } from "./zones.mjs";
import { d6 } from "./dice.mjs";
import { estimateAttack } from "./tactics.mjs";
import * as VH from "./vehicles.mjs";

export const END_DISTANCE = 5;           // "5 zones is a useful default"

/* chase modifier for the faster side (ch.4 "Movement Speed in Chases"): x2 or more = +2, x3 = +3, x4 = +4, etc. */
export function chaseModifier(fast, slow) {
  if (!(slow > 0) || !(fast > slow)) return 0;
  const ratio = fast / slow;
  return ratio >= 2 ? Math.floor(ratio) : 0;
}

/* D66 -> obstacle id (ch.4 "Chase Obstacles") */
export function obstacleOf(d66) {
  const tens = Math.floor(d66 / 10), ones = d66 % 10;
  if (tens >= 1 && tens <= 3) return "clear";
  const k = tens * 10 + (ones <= 2 ? 1 : ones <= 4 ? 3 : 5);
  return { 41: "dead-end", 43: "cant-see", 45: "out-of-the-way", 51: "unsteady", 53: "close-call", 55: "blocked", 61: "obstruction", 63: "hidden-path", 65: "shortcut" }[k] ?? "clear";
}
export const OBSTACLES = ["clear", "dead-end", "cant-see", "out-of-the-way", "unsteady", "close-call", "blocked", "obstruction", "hidden-path", "shortcut"];

const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
const pilotOf = (c) => c;                                    // a participant IS the pilot / runner; its vehicle is found through its flags
const vehicleOfC = (state, c) => VH.vehicleOf(state, c);

/* build a chase. cfg: { prey: combatant | [..], pursuer: combatant | [..], vehicles: [vehicle combatants with their crews in flags], distance, endDistance, obstacles: bool,
   seed, options: { mode: "sides" | "individual", maxRounds, pursuerAttacks, decide(chase, side) -> null | "giveUp" | "combat", d66: fn() -> number (tests), boost: bool, policy } } */
export function createChase(cfg) {
  const prey = arr(cfg.prey), pursuer = arr(cfg.pursuer);
  const dist0 = cfg.distance ?? 3;
  const endDistance = cfg.endDistance ?? END_DISTANCE;
  const n = Math.max(endDistance, dist0) + 2;
  const zones = Array.from({ length: n + 1 }, (_, i) => ({ id: `z${i}`, terrain: "street" }));
  const map = makeMap(zones, zones.slice(1).map((z, i) => ({ a: `z${i}`, b: z.id })));
  const all = [...(cfg.vehicles ?? []), ...(cfg.crew ?? []), ...prey, ...pursuer];
  for (const c of prey) c.side = "friendly";                  // the chase has its own sides: prey = friendly, pursuer = enemy (cosmetic, the chase decides who is who)
  for (const c of pursuer) c.side = "enemy";
  for (const v of cfg.vehicles ?? []) { const p = v.flags.vehicle?.pilotId; const o = all.find((x) => x.id === p); if (o) v.side = o.side; for (const id of v.flags.vehicle?.passengerIds ?? []) { const x = all.find((y) => y.id === id); if (x) x.side = v.side; } }
  for (const c of all) if (!map.zones.has(c.zone)) c.zone = "z0";                 // the chase places everybody itself (place()); createState only needs a real zone to start with
  const options = { mode: "sides", maxRounds: 30, pursuerAttacks: true, obstacles: !!cfg.obstacles, ...(cfg.options ?? {}) };
  const state = createState({ map, combatants: all, seed: cfg.seed ?? 1, policy: cfg.policy ?? null, options: { log: true, strict: !!cfg.strict, maxRounds: 999, ...(cfg.engineOptions ?? {}) } });
  const chase = { state, api: state.api, prey, pursuer, endDistance, options, round: 0, distance: dist0, ended: null, rolls: [], obstacles: [], log: [], damage: { prey: 0, pursuer: 0 }, attack: null, positions: null };
  if (options.mode === "individual") chase.positions = new Map([...prey, ...pursuer].map((c, i) => [c.id, c.flags.chasePos ?? 0]));
  place(chase);
  return chase;
}

function place(chase) {
  const { state, prey, pursuer } = chase;
  const at = (c, z) => { c.zone = `z${Math.min(z, state.map.zones.size - 1)}`; const v = vehicleOfC(state, c); if (v) { v.zone = c.zone; for (const o of VH.occupants(state, v)) o.zone = c.zone; } };
  if (chase.positions) { const lead = Math.max(...[...chase.positions.values()]); for (const c of [...prey, ...pursuer]) at(c, Math.round(lead - chase.positions.get(c.id))); return; }
  for (const c of pursuer) at(c, 0);
  for (const c of prey) at(c, chase.distance);
  for (const v of state.combatants) if (v.kind === "vehicle") { /* followed with their pilot */ }
}

const speedOf = (state, c, boosted = false) => {
  const v = vehicleOfC(state, c);
  if (v) return VH.operable(v) ? VH.vehicleSpeed(v) : 0;
  const m = c.flags.moveZones ?? c.flags.move ?? 1;
  return typeof m === "object" ? (boosted ? (m.boosted ?? m.base ?? 1) : (m.base ?? 1)) : m;
};
const maneuverOf = (state, c) => { const v = vehicleOfC(state, c); return v ? VH.maneuverBonus(v) : 0; };
/* the member of a side that rolls the movement: the slowest, lowest AGILITY on a tie (ch.4 "Multiple Participants") */
function roller(chase, side) {
  const live = side.filter((c) => standing(c));
  if (!live.length) return null;
  return live.slice().sort((a, b) => speedOf(chase.state, a) - speedOf(chase.state, b) || a.attrs.agility - b.attrs.agility)[0];
}
const log = (chase, m) => { chase.log.push(`[R${chase.round}] ${m}`); };
const dmgTo = (chase, c, amount, why) => {
  const v = vehicleOfC(chase.state, c);
  const t = v ?? c;
  const r = chase.api.hit(t, { amount, kind: "chase", from: null });
  log(chase, `${t.name} takes ${r.taken} (${why})`);
  return r.taken;
};

/* an attribute roll made to navigate an obstacle: AGILITY (or INTUITION) + Maneuverability of the vehicle, with the round's dice penalty; returns the sixes */
function navRoll(chase, c, attr, penalty) {
  const r = chase.api.roll(c, Math.max(0, c.attrs[attr] + (attr === "agility" ? maneuverOf(chase.state, c) : 0) - penalty), { kind: "other", attr, push: "auto", need: 1, value: 2, purpose: "chase-obstacle" });
  chase.rolls.push({ round: chase.round, who: c.id, attr, sixes: r.sixes });
  return r.sixes;
}

function rollD66(chase) {
  if (chase.options.d66) return chase.options.d66();
  return d6(chase.state.rng) * 10 + d6(chase.state.rng);
}

/* ------------------------------------------------------------------ one round ------------------------------------------------------------------ */
export function chaseRound(chase) {
  if (chase.ended) return chase.ended;
  const { state, api, options } = chase;
  chase.round++; state.round = chase.round;
  for (const c of state.combatants) { c.turn.full = c.kind === "vehicle" ? 0 : 1; c.turn.quick = c.kind === "vehicle" ? 0 : 1; c.turn.spentQuick = 0; }
  // either side may give up or start a combat at the start of a round
  const choose = options.decide;
  if (choose) for (const side of ["prey", "pursuer"]) { const d = choose(chase, side); if (d === "giveUp") return end(chase, "gave-up", `${side} gives up`); if (d === "combat") return end(chase, "combat", `${side} starts a fight`); }
  const preyR = roller(chase, chase.prey), purR = roller(chase, chase.pursuer);
  if (!preyR) return end(chase, "caught", "the prey is out of action");
  if (!purR) return end(chase, "escaped", "the pursuers are out of action");
  if (chase.positions) return individualRound(chase);
  // ---- obstacle
  let penalty = 0, preyAuto = false;
  if (options.obstacles) {
    const ob = obstacleOf(rollD66(chase));
    chase.obstacles.push(ob);
    log(chase, `obstacle: ${ob}`);
    switch (ob) {
      case "dead-end": preyAuto = true; break;                                           // double back: the prey automatically fails the chase roll (no push)
      case "cant-see": case "unsteady": penalty = 2; break;                              // -2 dice to all AGILITY rolls
      case "out-of-the-way": if (navRoll(chase, preyR, "agility", 0) === 0) { chase.distance = Math.max(0, chase.distance - 1); log(chase, "bystanders: the pursuer gains 1 zone"); } break;
      case "close-call": for (const [c, who] of [[preyR, "prey"], [purR, "pursuer"]]) if (navRoll(chase, c, "agility", 0) === 0) chase.damage[who] += dmgTo(chase, c, 1, "close call"); break;
      case "blocked": if (navRoll(chase, purR, "agility", 0) === 0) { chase.distance += 1; log(chase, "blocked: the pursuer loses 1 zone"); } break;
      case "obstruction": for (const [c, who] of [[preyR, "prey"], [purR, "pursuer"]]) if (navRoll(chase, c, "agility", 0) === 0) chase.damage[who] += dmgTo(chase, c, d6(state.rng), "obstruction"); break;
      case "hidden-path": if (navRoll(chase, preyR, "intuition", 0) > 0 && navRoll(chase, purR, "intuition", 0) === 0) return end(chase, "lost-path", "the prey found a hidden path"); break;
      case "shortcut": if (navRoll(chase, purR, "intuition", 0) > 0) { chase.distance = Math.ceil(chase.distance / 2); log(chase, `shortcut: distance ${chase.distance}`); } break;
      default: break;
    }
    if (!chase.prey.some(standing) || !chase.pursuer.some(standing)) return afterRound(chase);
  }
  // ---- movement contest (both active, prey first)
  const boostFor = (c, other) => {
    if (!options.boost) return false;
    const m = c.flags.moveZones; if (!m || typeof m !== "object" || !(m.boosted > m.base) || c.resolve.value < 1 || c.stressedOut) return false;
    return chaseModifier(m.boosted, speedOf(state, other)) > chaseModifier(m.base, speedOf(state, other)) || chaseModifier(speedOf(state, other), m.boosted) < chaseModifier(speedOf(state, other), m.base);
  };
  const bP = boostFor(preyR, purR), bU = boostFor(purR, preyR);
  if (bP) { api.stress(preyR, 1); log(chase, `${preyR.name} pushes the speed (1 stress)`); }
  if (bU) { api.stress(purR, 1); log(chase, `${purR.name} pushes the speed (1 stress)`); }
  const sPrey = speedOf(state, preyR, bP), sPur = speedOf(state, purR, bU);
  const modPrey = chaseModifier(sPrey, sPur), modPur = chaseModifier(sPur, sPrey);
  let preySixes = 0;
  if (preyAuto) log(chase, "dead end: the prey fails the chase roll");
  else preySixes = api.roll(preyR, Math.max(0, preyR.attrs.agility + maneuverOf(state, preyR) + modPrey - penalty), { kind: "other", attr: "agility", push: "auto", need: 1, value: 3, purpose: "chase" }).sixes;
  const purSixes = api.roll(purR, Math.max(0, purR.attrs.agility + maneuverOf(state, purR) + modPur - penalty), { kind: "other", attr: "agility", push: "auto", need: preySixes + 1, value: 3, purpose: "chase" }).sixes;
  const diff = purSixes - preySixes;
  chase.rolls.push({ round: chase.round, kind: "movement", prey: preySixes, pursuer: purSixes, modPrey, modPursuer: modPur, penalty });
  const before = chase.distance;
  if (diff > 0) chase.distance = Math.max(0, chase.distance - diff);                 // the pursuer closes in
  else if (diff < 0) chase.distance += -diff;                                         // the prey pulls away
  log(chase, `movement: prey ${preySixes} x6 (+${modPrey}), pursuer ${purSixes} x6 (+${modPur}): distance ${before} -> ${chase.distance}`);
  place(chase);
  // ---- caught: charge / ram, cannot be blocked
  if (chase.distance === 0 && options.pursuerAttacks) catchAttack(chase, purR, preyR);
  // ---- crew attacks: the pursuing side first, then the prey side
  crewAttacks(chase, chase.pursuer, chase.prey);
  crewAttacks(chase, chase.prey, chase.pursuer);
  return afterRound(chase);
}

function catchAttack(chase, att, target) {
  const { state, api } = chase;
  const v = vehicleOfC(state, att), tv = vehicleOfC(state, target);
  const victim = tv ?? target;
  let spec, who = att;
  if (v && VH.operable(v)) {
    if (tv && v.health.max < tv.health.max) { log(chase, `${v.name} is too light to ram ${tv.name}`); chase.attack = { rammed: false, reason: "too light" }; return; }
    spec = { kind: "charge", attr: "agility", dice: VH.maneuverBonus(v), damage: VH.ramDamage(v.flags.vehicle.durability ?? v.health.max), ram: true, label: "ram", noBlock: true };
  } else spec = { kind: "charge", attr: "strength", damage: slugfestDamage(att), label: "charge (chase)" };
  if (target.flags.insideVehicle && !tv) return;
  const res = api.attack(who, victim, spec);
  chase.attack = { kind: spec.label, hit: res.hit, taken: res.taken, victim: victim.id, broken: res.broken };
  log(chase, `${att.name} ${spec.label} ${victim.name}: ${res.hit ? `hit ${res.taken}` : "miss"}`);
}

/* ch.4 "Crew Actions": everyone but the driver / pilot may make one ranged attack after the chase roll; mounted weapons are fired by the pilot once per round */
function crewAttacks(chase, mine, theirs) {
  const { state, api } = chase;
  const members = new Set();
  for (const c of mine) {
    if (!standing(c)) continue;
    const v = vehicleOfC(state, c);
    if (v) { for (const o of VH.occupants(state, v)) members.add(o); } else members.add(c);
  }
  for (const c of members) {
    if (!standing(c) || c.turn.full <= 0) continue;
    const pilotOnly = c.flags.vehicleRole === "pilot";
    let best = null;
    for (const o of api.offers(c)) {
      if (o.kind !== "attack" || o.cost !== "full" || !o.spec) continue;
      const mounted = String(o.id).startsWith("vweapon:");
      if (pilotOnly && !mounted) continue;                            // the driver only fires the vehicle's weapons
      if (!pilotOnly && !mounted && !(o.spec.range && o.spec.range[1] >= 0 && o.spec.kind === "shooting") && !(o.spec.kind === "power" && o.spec.range)) continue;
      for (const t of api.targetsFor(c, o)) {
        const e = estimateAttack(state, c, t, o.spec).exp;
        if (e > 0 && (!best || e > best.e)) best = { o, t, e };
      }
    }
    if (best) { api.execute(c, best.o, best.t); log(chase, `${c.name} fires ${best.o.label} at ${best.t.name}`); }
  }
}

function afterRound(chase) {
  const { prey, pursuer, state } = chase;
  const out = (side) => side.every((c) => !standing(c));
  const crippled = (side) => side.some((c) => { const v = vehicleOfC(state, c); return (!v ? false : !VH.operable(v)); }) && !side.some((c) => !vehicleOfC(state, c) && standing(c));
  if (out(prey) || crippled(prey)) return end(chase, "caught", "the prey is stopped (out of action / wrecked)");
  if (out(pursuer) || crippled(pursuer)) return end(chase, "escaped", "the pursuer is stopped (out of action / wrecked)");
  if (chase.distance === 0 && chase.attack) return end(chase, "caught", "the pursuer catches the prey");
  if (chase.distance >= chase.endDistance) return end(chase, "escaped", `the distance reached ${chase.distance} zones`);
  if (chase.round >= chase.options.maxRounds) return end(chase, "stalemate", "round limit");
  return null;
}

function end(chase, outcome, reason) {
  chase.ended = { outcome, reason };
  log(chase, `chase over: ${outcome} (${reason})`);
  return chase.ended;
}

/* ch.4 "Multiple Participants", the complex way: everybody rolls separately, each 6 moves you 1 zone forward relative to all the others. Positions are kept per participant;
   you are the pursuer of everyone ahead of you and the prey of everyone behind. The chase ends for a participant who falls END_DISTANCE behind the leader. */
function individualRound(chase) {
  const { state, api } = chase;
  const members = [...chase.prey, ...chase.pursuer].filter((c) => standing(c));
  const order = [...chase.prey, ...chase.pursuer].filter((c) => standing(c));        // prey first, then the pursuers
  const sixes = new Map();
  for (const c of order) {
    const others = order.filter((x) => x !== c);
    const slow = Math.max(1, ...others.map((x) => speedOf(state, x)));
    const mod = chaseModifier(speedOf(state, c), Math.min(...others.map((x) => speedOf(state, x)), speedOf(state, c) + 0));
    const r = api.roll(c, Math.max(0, c.attrs.agility + maneuverOf(state, c) + mod), { kind: "other", attr: "agility", push: "auto", need: 1, value: 3, purpose: "chase" });
    sixes.set(c.id, r.sixes); void slow;
    chase.positions.set(c.id, (chase.positions.get(c.id) ?? 0) + r.sixes);
  }
  const lead = Math.max(...members.map((c) => chase.positions.get(c.id)));
  chase.rolls.push({ round: chase.round, kind: "individual", sixes: Object.fromEntries(sixes) });
  place(chase);
  chase.gaps = Object.fromEntries(members.map((c) => [c.id, lead - chase.positions.get(c.id)]));
  // a pursuer level with someone ahead of it (same position) charges
  for (const p of chase.pursuer) if (standing(p)) {
    const pos = chase.positions.get(p.id);
    const ahead = members.filter((x) => x !== p && chase.positions.get(x.id) <= pos && x.side !== p.side && standing(x));
    if (ahead.length && chase.options.pursuerAttacks) { catchAttack(chase, p, ahead[0]); chase.distance = 0; }
  }
  const behind = chase.pursuer.filter((p) => standing(p) && lead - chase.positions.get(p.id) < chase.endDistance);
  if (chase.attack) return end(chase, "caught", "a pursuer catches a prey");
  if (!behind.length) return end(chase, "escaped", "every pursuer fell too far behind");
  if (chase.round >= chase.options.maxRounds) return end(chase, "stalemate", "round limit");
  return null;
}

/* run to the end */
export function runChase(chase) {
  while (!chase.ended) chaseRound(chase);
  return chaseResult(chase);
}
export function chaseResult(chase) {
  return { outcome: chase.ended?.outcome ?? null, reason: chase.ended?.reason ?? null, rounds: chase.round, distance: chase.distance, obstacles: chase.obstacles, rolls: chase.rolls, attack: chase.attack, damage: chase.damage, log: chase.log,
    gaps: chase.gaps ?? null };
}
