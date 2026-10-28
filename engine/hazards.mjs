/* [gaps] Environmental hazards of the book (ch.4 "Other Hazards" + "Falling" in Movement + fire / explosions): data + rules, applied BY ZONE and BY ROUND.
   Pure JS. Uses only `state` (state.api, state.rng, state.map, state.combatants, state.hazards, state.options). combat.mjs calls
     makeHazard / addHazard     build a hazard (a zone set + parameters) and register it in state.hazards (createState also reads createState({ hazards }) and zone.hazard)
     roundStart(state)          once at the start of every round: fire D6 rule, deaths from vacuum / drowning of the round before
     turnStart(state, c)        at the start of c's turn: vacuum / drowning STRENGTH roll, poison exposure
     enterZone(state, c)        when c enters a zone (fire)
   and exports fall(), exposeDisease(), explode(), protectedFrom(), vacuumNow().
   Reading choices are in dev/gaps-notes.md (falling armor, drowning = vacuum rule, poison = disease exposure per turn). */

import { roll as diceRoll, d6 } from "./dice.mjs";
import { ALT } from "./zones.mjs";

export const HAZARD_KINDS = new Set(["vacuum", "drowning", "poison", "disease"]);      // kinds handled here; fire / toxin / ward / blast / wreck stay in combat.mjs (challenge hazards)
export const FIRE_DAMAGE_PER_SIX = 2;           // ch.4 "Fire": every 6 = 2 points of damage
export const FALL_ELEVATED = 1;                 // ch.4 "Falling": elevated = D6
export const FALL_SKY = 2;                      // sky high = 2D6
const EMPTY = [];

/* ------------------------------------------------------------------ building hazards ------------------------------------------------------------------ */

export function makeHazard(def) {
  const everywhere = def.zones === "all" || (def.zones === undefined && def.kind !== "fire");
  const zones = def.zones instanceof Set ? def.zones : everywhere || def.zones === undefined ? new Set() : new Set([].concat(def.zones));
  return { ...def, zones, everywhere };
}
export function addHazard(state, def) {
  const h = def.zones instanceof Set && def.everywhere !== undefined ? def : makeHazard(def);
  state.hazards.push(h);
  return h;
}
/* zone.hazard = def | [def] in the zone list of makeMap / createState: one hazard per def covering that zone (same defs on several zones are merged) */
export function hazardsFromMap(state) {
  const merged = new Map();
  for (const [id, z] of state.map.zones) {
    for (const d of [].concat(z.hazard ?? EMPTY)) {
      const key = JSON.stringify({ ...d, zones: undefined });
      let h = merged.get(key);
      if (!h) { h = makeHazard({ ...d, zones: [] }); h.everywhere = false; merged.set(key, h); state.hazards.push(h); }
      h.zones.add(id);
    }
  }
}

/* ------------------------------------------------------------------ protection ------------------------------------------------------------------ */

const ADAPT_ENV = { vacuum: ["vacuum", "space"], drowning: ["water", "drowning", "underwater"], poison: ["toxin", "poison"], disease: ["toxin", "poison", "disease"] };
const GEAR_RE = { vacuum: /space ?suit|life support|pressure suit/i, drowning: /gills|c\.m\.g|diving|scuba|rebreather/i, poison: /gas mask|hazmat|life support/i, disease: /hazmat/i };
const POWER_RE = { vacuum: /^(life support|adaptation)$/i, drowning: /^(life support|adaptation)$/i, poison: /^(life support|adaptation)$/i, disease: /^(life support|adaptation|immunity)$/i };

/* protected by the book's list: space suit, hull of a ship, ADAPTATION, LIFE SUPPORT (+ the engine's flags.hazardImmune: true or a list of kinds) */
export function protectedFrom(c, kind) {
  const f = c.flags ?? {};
  const h = f.hazardImmune;
  if (h === true || (Array.isArray(h) && h.includes(kind))) return true;
  if (f.lifeSupport && (kind === "vacuum" || kind === "drowning" || kind === "poison")) return true;
  if (f.insideVehicle && (kind === "vacuum" || kind === "poison") && f.pressurised !== false) return true;       // the hull of a ship protects
  if ((c.gear ?? EMPTY).some((g) => GEAR_RE[kind]?.test(g.name ?? ""))) return true;
  if ((c.powers ?? EMPTY).some((p) => POWER_RE[kind]?.test(p.name))) return true;
  if ((c.statuses ?? EMPTY).some((s) => s.id === "adapted" && ADAPT_ENV[kind]?.includes(s.data?.env))) return true;
  return false;
}

/* is c in a vacuum right now? (orbit altitude, or a zone with a vacuum hazard) */
export function vacuumNow(state, c) {
  if (state.options.orbitVacuum !== false && c.alt >= ALT.orbit && !c.flags.insideVehicle) return true;
  for (const h of state.hazards) if (h.kind === "vacuum" && (h.everywhere || h.zones.has(c.zone)) && (c.alt < ALT.sky || h.anyAltitude)) return true;
  return false;
}
function hazardAt(state, c, kind) {
  for (const h of state.hazards) if (h.kind === kind && (h.everywhere || h.zones.has(c.zone))) return h;
  return null;
}

/* ------------------------------------------------------------------ falling ------------------------------------------------------------------ */

export const canFly = (c) => !!(c.flags?.flying || c.flags?.canFly || c.flags?.flight || c.flags?.noFall || (c.powers ?? EMPTY).some((p) => /^(flight|levitation|hover(ing)?)$/i.test(p.name)) || (c.flags?.vehicle && /aerial|space/i.test(c.flags.vehicle.type ?? "")));

/* ch.4 "Falling": D6 from elevated, 2D6 from sky high; AGILITY roll (no action), each 6 removes 1 point; anything to grab on the way down + a success = no damage;
   in orbit nobody falls. Armor works as for any damage (reading). opts: { grab: bool (something to grab onto), from: alt, dice: [fixed die results] (tests) }.
   Returns { damage, rolled, sixes, taken, grabbed }. Moves c to the ground (alt 0). */
export function fall(state, c, fromAlt = c.alt, opts = {}) {
  const api = state.api;
  if (c.dead || fromAlt >= ALT.orbit || fromAlt <= ALT.ground) return { damage: 0, rolled: 0, sixes: 0, taken: 0, skipped: true };
  if (!opts.force && canFly(c)) return { damage: 0, rolled: 0, sixes: 0, taken: 0, skipped: true, flies: true };
  const n = fromAlt >= ALT.sky ? FALL_SKY : FALL_ELEVATED;
  let rolled = 0;
  for (let i = 0; i < n; i++) rolled += opts.dice?.[i] ?? d6(state.rng);
  api.setAlt(c, ALT.ground);
  if (!(c.attrs?.agility >= 0) || c.broken) {                       // broken / unconscious characters cannot roll
    const h = api.hit(c, { amount: rolled, kind: "fall", from: null });
    return { damage: rolled, rolled, sixes: 0, taken: h.taken, broken: h.broken };
  }
  const r = api.roll(c, c.attrs.agility, { kind: "other", attr: "agility", push: "auto", need: opts.grab ? 1 : Math.max(1, rolled), value: rolled, purpose: "fall" });
  if (opts.grab && r.sixes > 0) return { damage: 0, rolled, sixes: r.sixes, taken: 0, grabbed: true };
  const dmg = Math.max(0, rolled - r.sixes);
  if (dmg <= 0) return { damage: 0, rolled, sixes: r.sixes, taken: 0 };
  const h = api.hit(c, { amount: dmg, kind: "fall", from: null });
  api.log?.(`${c.name} falls: ${rolled} - ${r.sixes} = ${dmg} (taken ${h.taken})`);
  return { damage: dmg, rolled, sixes: r.sixes, taken: h.taken, broken: h.broken };
}

/* a building zone was wrecked (ch.4 "Wrecking Buildings"): its rooftop is not an elevated position any more, so everybody standing up there falls */
export function leveled(state, zoneId) {
  const out = [];
  for (const c of state.combatants) if (c.zone === zoneId && c.alt === ALT.elevated && !c.dead && !c.flags.insideVehicle) out.push({ c, ...fall(state, c, ALT.elevated, { grab: false }) });
  return out;
}

/* ------------------------------------------------------------------ explosions ------------------------------------------------------------------ */

/* ch.4 "Explosions" Placed Explosives: Blast rating -> base Damage ceil(rating / 2) (4:2, 6:3, 8:4, 10:5); a roll of Blast dice, not pushable, dodgeable, armor works,
   extra 6s double the damage of random targets (one each) */
export const blastDamage = (rating) => Math.ceil(rating / 2);
export function explode(state, rating, zones) { return state.api.blast(state.api.pseudo({ id: "__explosive", name: "Explosive", attrs: {} }), rating, [].concat(zones), {}); }

/* ------------------------------------------------------------------ disease / poison ------------------------------------------------------------------ */

/* ch.4 "Disease": passive STRENGTH roll minus the virulence, cannot be pushed. A failure makes you sick. opts.medic: caring ally rolls REASON instead (+ gear bonus via purpose "medical-aid"). */
export function exposeDisease(state, c, virulence = 0, opts = {}) {
  const api = state.api;
  if (protectedFrom(c, "disease")) return { sick: false, protected: true };
  const roller = opts.medic ?? c, attr = opts.medic ? "reason" : "strength";
  const r = api.roll(roller, Math.max(0, roller.attrs[attr] - virulence), { kind: "resist", attr, push: "never", passive: true, purpose: opts.medic ? "medical-aid" : "disease" });
  if (r.sixes > 0) return { sick: false, sixes: r.sixes };
  api.addStatus(c, { id: "sick", data: { virulence, since: state.round } });
  return { sick: true, sixes: 0 };
}
/* one interval of an illness (typically hours; the simulation just calls it): a failed roll = 1 damage (armor does not help against illness, reading); broken by it = no crit,
   and a further failed roll = death; a success = cured. Returns { cured, damage, died } */
export function diseaseInterval(state, c, virulence = 0, opts = {}) {
  const api = state.api;
  const roller = opts.medic ?? c, attr = opts.medic ? "reason" : "strength";
  const r = api.roll(roller, Math.max(0, roller.attrs[attr] - virulence), { kind: "resist", attr, push: "never", passive: true, purpose: opts.medic ? "medical-aid" : "disease" });
  if (c.broken && !c.dead) {                                         // already broken by the illness: another failed roll kills
    if (r.sixes > 0) { api.removeStatus(c, "sick"); return { cured: true, damage: 0, died: false }; }
    api.kill(c, "disease"); return { cured: false, damage: 0, died: true };
  }
  if (r.sixes > 0) { api.removeStatus(c, "sick"); return { cured: true, damage: 0, died: false }; }
  const h = api.hit(c, { amount: 1, kind: "disease", bypassArmor: true, from: null, noCrit: true });
  return { cured: false, damage: h.taken, died: false, broken: h.broken };
}

/* ------------------------------------------------------------------ vacuum / drowning ------------------------------------------------------------------ */

/* ch.4 "Vacuum": STRENGTH roll (no action) at the start of each turn without protection; unmodified in the first round, -1 die in the second, -2 in the third...
   A failed roll drops you straight to 0 Health (broken, NO critical injury) and you die on your next turn unless brought to a pressurised area before then.
   Drowning has no rule of its own in the book: same procedure (reading choice). */
function suffocate(state, c, kind) {
  const api = state.api;
  const f = (c.flags[kind] ??= { rounds: 0, doomed: false });
  f.rounds++;
  if (f.doomed || c.dead) return;
  const r = api.roll(c, Math.max(0, c.attrs.strength - (f.rounds - 1)), { kind: "resist", attr: "strength", push: "never", passive: true, purpose: kind });
  if (r.sixes > 0) return;
  api.dropToZero(c);                                                 // 0 Health, broken, no crit
  f.doomed = true; f.doomedRound = state.round;
  api.log?.(`${c.name} fails the ${kind} roll: down to 0 Health, dies next turn unless rescued`);
}

export function turnStart(state, c) {
  if (c.dead) return;
  for (const kind of ["vacuum", "drowning"]) {
    const here = kind === "vacuum" ? vacuumNow(state, c) : !!hazardAt(state, c, "drowning");
    if (!here || protectedFrom(c, kind)) { if (c.flags[kind] && !c.flags[kind].doomed) delete c.flags[kind]; continue; }
    suffocate(state, c, kind);
  }
  const p = hazardAt(state, c, "poison");
  if (p && !protectedFrom(c, "poison") && !c.dead) {                  // exposed at the start of each turn: disease exposure roll, a failure = 1 damage now (reading) + sick
    const ex = exposeDisease(state, c, p.virulence ?? 0);
    if (ex.sick) state.api.hit(c, { amount: 1, kind: "poison", bypassArmor: true, from: null, noCrit: !!p.noCrit });
  }
}

export function roundStart(state) {
  const api = state.api;
  for (const c of state.combatants) {                                 // "die on your next turn": the doomed die at the start of the next round unless they were rescued
    for (const kind of ["vacuum", "drowning"]) {
      const f = c.flags[kind];
      if (!f || !f.doomed || c.dead) continue;
      if (f.doomedRound === state.round) continue;
      const still = kind === "vacuum" ? vacuumNow(state, c) : !!hazardAt(state, c, "drowning");
      if (still && !protectedFrom(c, kind)) api.kill(c, kind);
      else delete c.flags[kind];                                      // brought to a pressurised area / out of the water in time
    }
  }
  // ch.4 "Fire Spreading": a typical fire rolls a D6 at the start of each round: 1-2 it goes out, 5-6 it spreads to a random adjacent zone (same Intensity)
  for (const h of state.hazards) if (h.kind === "fire" && h.spread === "d6") fireD6(state, h);
}

export function fireD6(state, h) {
  const map = state.map;
  const burning = [...h.zones];
  for (const z of burning) {
    const d = d6(state.rng);
    if (d <= 2) { h.zones.delete(z); continue; }
    if (d >= 5) {
      const opts = [];
      for (const { to, edge } of map.adj.get(z) ?? EMPTY) if (!h.zones.has(to) && (edge.open || edge.door) && map.zones.get(to)?.flammable !== false) opts.push(to);
      if (opts.length) { const t = opts[Math.floor(state.rng() * opts.length)]; h.zones.add(t); h.spreadCount = (h.spreadCount ?? 0) + 1; }
    }
  }
}

/* a fire attack (ch.4 "Fire"): Intensity dice, every 6 = 2 damage, armor works. Returns damage taken or -1 when nothing happened (used by combat.mjs through its own fireAttack) */
export const fireDamage = (sixes) => FIRE_DAMAGE_PER_SIX * sixes;
export const fireRoll = (state, intensity) => diceRoll(state.rng, intensity);
