/* [gaps] Vehicles of the book (ch.4 "Vehicles"): table as data, vehicle combatants, crew, component damage, crashes.
   A vehicle is a combatant of kind "vehicle" (actor type `vehicle` in the system): Durability is its Health (wrecked at 0, no critical injuries), Armor is its armor, it takes NO
   turn of its own (it never draws initiative). Its PILOT acts for it: moves it (the pilot's quick movement = the vehicle's Speed), fires its mounted weapons (a full action, AGILITY + weapon bonus),
   rams (slugfest attack with AGILITY + Maneuverability, Damage = Durability / 2 rounded up) and dodges for it (AGILITY + Maneuverability). Passengers ride along (their zone and altitude follow the vehicle) and
   can only use ranged attacks. Occupants are not targets while the vehicle is intact; they are hurt through component damage, a wreck, a ram that wrecks the target, or a crash.
   combat.mjs imports this file; this file imports nothing from combat.mjs (the engine passes `state`). Numbers only, no book prose. */

import { d6 } from "./dice.mjs";
import { ALT } from "./zones.mjs";
import { completeWeapon, weaponTraits } from "./weapons.mjs";

/* name: [type, passengers, maneuverability, speed, durability, armor, cost]; passengers 0 = "-" (the pilot only); "+" counts are minimums */
const T = (type, passengers, maneuver, speed, durability, armor, cost, extra = {}) => ({ type, passengers, maneuver, speed, durability, armor, cost, ...extra });
export const VEHICLE_TABLE = {
  "Horse": T("ground", 1, 0, 2, 4, 0, 3, { mount: true, note: "mount: the rider rolls the creature's AGILITY (typical horse 4) instead of its own" }),
  "Car": T("ground", 4, 1, 2, 8, 1, 4),
  "Truck": T("ground", 3, 0, 2, 14, 1, 5),
  "Van": T("ground", 7, 0, 2, 10, 1, 5),
  "Sport Utility Vehicle": T("ground", 5, 0, 2, 12, 1, 5),
  "Military Utility Vehicle": T("ground", 6, 0, 2, 16, 2, 5, { restricted: true }),
  "Motorcycle": T("ground", 1, 2, 3, 5, 0, 3),
  "Armored carrier": T("ground", 8, 0, 2, 16, 4, 6, { restricted: true }),
  "Battle tank": T("ground", 0, 0, 2, 20, 5, 7, { restricted: true }),
  "Rowboat": T("water", 4, 1, 1, 5, 0, 0),
  "Motorboat, small": T("water", 7, 2, 2, 6, 1, 4),
  "Helicopter": T("aerial", 5, 3, 3, 10, 1, 6),
  "Light airplane": T("aerial", 3, 1, 3, 8, 1, 6),
  "Jetliner": T("aerial", 160, 0, 4, 16, 1, 7),
  "Fighter jet": T("aerial", 1, 2, 6, 14, 2, 7, { restricted: true }),
  "Hoverjet, small": T("aerial", 5, 4, 4, 12, 1, 6),
  "Hoverjet, large": T("aerial", 12, 3, 3, 20, 2, 7),
  "Space shuttle": T("space", 16, 2, 6, 16, 1, 8),
  "Starfighter": T("space", 1, 4, 8, 14, 1, 8),
  "Space transport": T("space", 24, 2, 7, 20, 2, 8),
  "Capital starship": T("space", 1000, 0, 6, 30, 4, 9),
};

/* component damage D6 table (ch.4 "Damage to Vehicles") */
export const COMPONENT = { 1: "pilot", 2: "passenger", 3: "spin", 4: "weapon", 5: "engine", 6: "fuel" };

export const halfDurability = (max) => Math.ceil(max / 2);         // a single hit this big (after armor) = component damage
export const ramDamage = (durability) => Math.ceil(durability / 2); // ch.4 "Ramming": Durability / 2 rounded up

/* a vehicle combatant. def: a table name or { name, type, passengers, maneuver, speed, durability, armor }; o: { id, side, zone, alt, weapons: [name | gear], pilot, passengers: [id], name }.
   Aerial vehicles start elevated (alt 1) unless o.alt is given; space vehicles at orbit if o.alt is not given. */
export function makeVehicle(def, o = {}) {
  const base = typeof def === "string" ? { name: def, ...VEHICLE_TABLE[def] } : { ...(VEHICLE_TABLE[def.name] ?? {}), ...def };
  if (!base.durability) throw new Error(`makeVehicle: unknown vehicle ${typeof def === "string" ? def : def.name}`);
  const alt = o.alt ?? (base.type === "aerial" ? ALT.elevated : base.type === "space" ? ALT.orbit : ALT.ground);
  const gear = (o.weapons ?? []).map((w) => (typeof w === "string" ? completeWeapon({ name: w, kind: "weapon", mounted: true }) : { kind: "weapon", mounted: true, ...w }));
  return {
    id: o.id ?? String(base.name).toLowerCase().replace(/\W+/g, "-"), name: o.name ?? base.name, side: o.side ?? "friendly", kind: "vehicle",
    attrs: { fighting: 0, agility: 0, strength: 0, reason: 0, intuition: 0, presence: 0 },
    health: { value: base.durability, max: base.durability }, resolve: { value: 0, max: 0 }, armor: base.armor ?? 0, huge: false,
    zone: o.zone ?? "A", alt, speed: 1, gear, powers: [], talents: [], drawbacks: [],
    flags: {
      vehicle: { type: base.type, passengers: base.passengers ?? 0, maneuverability: base.maneuver ?? 0, speed: base.speed ?? 2, durability: base.durability,
        pilotId: o.pilot ?? null, passengerIds: [...(o.passengers ?? [])], componentHits: 0, engineOff: false, disabledWeapons: [], pressurised: base.type === "space" || base.type === "aerial" },
      immuneStunts: ["knockback", "stun", "slam", "suppressed", "deadly", "bang", "trap", "disarm"],     // no crits, too heavy to push / stun
      noCrit: true,
    },
  };
}

/* ------------------------------------------------------------------ crew ------------------------------------------------------------------ */

export const vehicleOf = (state, c) => (c?.flags?.vehicleId ? state.byId.get(c.flags.vehicleId) ?? null : null);
export const isPilot = (c) => c?.flags?.vehicleRole === "pilot";
export const operable = (v) => !!v && !v.dead && !v.broken && !v.flags.vehicle.engineOff;
export const occupants = (state, v) => [v.flags.vehicle.pilotId, ...v.flags.vehicle.passengerIds].map((id) => state.byId.get(id)).filter(Boolean);

/* put a combatant into a vehicle as pilot or passenger (does not cost an action: the engine's board offer does) */
export function board(state, v, c, role = "passenger") {
  const vi = v.flags.vehicle;
  if (role === "pilot") { if (vi.pilotId && vi.pilotId !== c.id) return false; vi.pilotId = c.id; }
  else { if (vi.passengerIds.length >= vi.passengers && vi.passengers > 0 && !vi.passengerIds.includes(c.id)) return false; if (!vi.passengerIds.includes(c.id)) vi.passengerIds.push(c.id); }
  c.flags.vehicleId = v.id; c.flags.vehicleRole = role; c.flags.insideVehicle = true;
  c.zone = v.zone; c.alt = v.alt;
  return true;
}
export function disembark(state, c) {
  const v = vehicleOf(state, c);
  if (!v) return;
  const vi = v.flags.vehicle;
  if (vi.pilotId === c.id) vi.pilotId = null;
  vi.passengerIds = vi.passengerIds.filter((id) => id !== c.id);
  delete c.flags.vehicleId; delete c.flags.vehicleRole; delete c.flags.insideVehicle;
}
/* createState: link crew declared on the vehicle (flags.vehicle.pilotId / passengerIds) or on the character (flags.vehicleId + flags.vehicleRole) */
export function linkCrew(state) {
  for (const c of state.combatants) {
    if (c.kind === "vehicle") continue;
    if (c.flags.vehicleId) {
      const v = state.byId.get(c.flags.vehicleId);
      if (v?.kind === "vehicle") { const vi = v.flags.vehicle; const role = c.flags.vehicleRole ?? "passenger"; if (role === "pilot") vi.pilotId = c.id; else if (!vi.passengerIds.includes(c.id)) vi.passengerIds.push(c.id); }
    }
  }
  for (const v of state.combatants) {
    if (v.kind !== "vehicle") continue;
    const vi = v.flags.vehicle;
    vi.passengerIds = vi.passengerIds ?? [];
    if (vi.pilotId) { const p = state.byId.get(vi.pilotId); if (p) { p.flags.vehicleId = v.id; p.flags.vehicleRole = "pilot"; p.flags.insideVehicle = true; p.zone = v.zone; p.alt = v.alt; } }
    for (const id of vi.passengerIds) { const p = state.byId.get(id); if (p) { p.flags.vehicleId = v.id; p.flags.vehicleRole = "passenger"; p.flags.insideVehicle = true; p.zone = v.zone; p.alt = v.alt; } }
  }
}

/* the vehicle's Speed for its pilot's quick movement action (zones) */
export const vehicleSpeed = (v) => v.flags.vehicle.speed ?? 2;
/* mounted weapons the pilot can still fire */
export const mountedWeapons = (v) => v.gear.filter((g) => g.kind === "weapon" && !(g.singleUse && (g.used || g.spent)) && !v.flags.vehicle.disabledWeapons.includes(g.name));

/* AGILITY dice bonus of the pilot for a manoeuvre (dodge, ram, severe spin): the vehicle's Maneuverability */
export const maneuverBonus = (v) => v.flags.vehicle.maneuverability ?? 0;

/* ------------------------------------------------------------------ component damage ------------------------------------------------------------------ */

/* Called by the engine after a hit that did `dmg` (after armor) to the vehicle `v` (not wrecked by it, or wrecked: then the wreck rules apply instead).
   ch.4 "Component Damage": a single hit of at least half the Durability (rounded up) = component damage, D6. The first one does not wreck the vehicle, a second one always does.
   Returns { rolled, effect, wrecked } or null. */
export function componentDamage(state, v, dmg) {
  const vi = v.flags.vehicle, api = state.api;
  if (v.dead || v.broken || dmg < halfDurability(vi.durability ?? v.health.max)) return null;
  vi.componentHits++;
  if (vi.componentHits >= 2) { api.wreck?.(v, "second component damage"); return { rolled: 0, effect: "wrecked-by-second-component-damage", wrecked: true }; }
  const rolled = d6(state.rng);
  const effect = COMPONENT[rolled];
  const crew = occupants(state, v).filter((x) => !x.dead);
  switch (effect) {
    case "pilot": { const p = state.byId.get(vi.pilotId); if (p && !p.dead) api.hit(p, { amount: dmg, kind: "component", from: null, vehicle: true }); break; }
    case "passenger": { const ps = vi.passengerIds.map((id) => state.byId.get(id)).filter((x) => x && !x.dead); if (ps.length) { const p = ps[Math.floor(state.rng() * ps.length)]; api.hit(p, { amount: dmg, kind: "component", from: null, vehicle: true }); } else return componentDamageReroll(state, v, dmg); break; }
    case "spin": {
      const p = state.byId.get(vi.pilotId);
      const r = p && !p.dead ? api.roll(p, Math.max(0, p.attrs.agility + maneuverBonus(v)), { kind: "other", attr: "agility", push: "auto", need: 1, value: 4, purpose: "vehicle-spin" }) : { sixes: 0 };
      if (r.sixes === 0) { api.wreck?.(v, "severe spin"); return { rolled, effect, wrecked: true }; }
      break;
    }
    case "weapon": {
      const ws = mountedWeapons(v);
      if (!ws.length) return componentDamageReroll(state, v, dmg);
      const w = ws[Math.floor(state.rng() * ws.length)];
      vi.disabledWeapons.push(w.name);
      break;
    }
    case "engine": vi.engineOff = true; if (v.alt === ALT.elevated || (v.alt === ALT.sky && vi.type === "aerial")) { api.setAlt(v, ALT.ground); for (const x of crew) api.setAlt(x, ALT.ground); } break;     // controlled landing, no damage
    case "fuel": {
      for (const x of crew) { if (x.dead) continue; api.hit(x, { amount: dmg, kind: "component", from: null, vehicle: true }); api.fire?.(x, 9); }
      api.wreck?.(v, "fuel explosion", { destroyed: true });
      return { rolled, effect, wrecked: true, destroyed: true };
    }
    default: break;
  }
  return { rolled, effect, wrecked: false };
}
/* "Re-roll if no passengers / weapons are present" */
function componentDamageReroll(state, v, dmg) {
  const vi = v.flags.vehicle;
  vi.componentHits--;
  return componentDamage(state, v, dmg);
}

/* ch.4 "Aircraft & Spacecraft" Crashes: a wrecked aircraft (or spacecraft inside the atmosphere) crashes: the vehicle and everyone inside suffer falling damage. Returns [{ who, ... }] */
export function crashes(state, v, fallFn) {
  if (v.alt <= ALT.ground || v.alt >= ALT.orbit) return [];
  const out = [];
  for (const x of occupants(state, v)) out.push({ who: x.id, ...fallFn(state, x, v.alt, { force: true }) });
  out.push({ who: v.id, ...fallFn(state, v, v.alt, { force: true }) });
  return out;
}
