/* [gaps] VEHICLE RULES of the combat core and their neighbours: moving with a vehicle, altitude, removal without a crit, wrecks, stabilising, help on non-attack rolls, challenge defaults.
   Split out of combat.mjs verbatim; combat.mjs imports it back. Vehicle numbers live in vehicles.mjs. */
import * as Z from "./zones.mjs";
import * as Crits from "./crits.mjs";
import * as HZ from "./hazards.mjs";
import * as VH from "./vehicles.mjs";
import { EMPTY, hook, getStatus, hasStatus, enterZone, offersOf } from "./combat.mjs";
import { applyHit, becameOut } from "./damage.mjs";
import { rollPool } from "./rolls.mjs";

/* ------------------------------------------------------------------ [gaps] vehicles, falling, stabilising, challenges ------------------------------------------------------------------ */

/* moving a combatant: a pilot takes the vehicle and everybody inside with it; a vehicle takes its crew; a passenger who moves alone climbs out */
function moveCombatant(state, c, zone) {
  const v = c.kind === "vehicle" ? c : c.flags.vehicleRole === "pilot" ? VH.vehicleOf(state, c) : null;
  if (c.flags.vehicleRole === "passenger") VH.disembark(state, c);
  if (v) {
    v.zone = zone;
    for (const x of VH.occupants(state, v)) x.zone = zone;
    return;
  }
  c.zone = zone;
  if (c.flags.grapplingId) { const t = state.byId.get(c.flags.grapplingId); if (t) t.zone = zone; }
  if (!c.flags.insideVehicle) enterZone(state, c);
}
function setAltitude(state, c, alt) {
  const v = c.kind === "vehicle" ? c : c.flags.vehicleRole === "pilot" ? VH.vehicleOf(state, c) : null;
  if (v) { v.alt = alt; for (const x of VH.occupants(state, v)) x.alt = alt; return; }
  c.alt = alt;
  if (alt <= Z.ALT.ground && c.statuses.length) {                                 // landed: carrier and carried can act again
    const cr = getStatus(c, "carrying") ?? getStatus(c, "carried");
    if (cr) for (const x of [c, state.byId.get(cr.data.who), state.byId.get(cr.data.by)]) if (x) x.statuses = x.statuses.filter((s) => s.id !== "carrying" && s.id !== "carried");
  }
}

/* removal without a crit: dead (disease, vacuum ...) and "0 Health, broken" (ch.4 "Vacuum": no critical injury) */
function killCombatant(state, c, reason) {
  if (c.dead) return;
  c.dead = true; c.broken = true; c.health.value = 0;
  if (c.kind === "minions") c.minions.count = 0;
  state.api.log(`${c.name} dies (${reason ?? "hazard"})`);
  becameOut(state, c);
}
function dropToZero(state, c) {
  if (c.dead) return;
  c.health.value = 0; c.broken = true;
  if (c.kind === "minions") { c.minions.count = 0; c.dead = true; }
  becameOut(state, c);
}

/* ch.4 "Damage to Vehicles": wrecked = inoperable, the crew climbs out; an aircraft crashes (everybody inside suffers falling damage); ramming: the occupants take the damage the vehicle took */
function wreckVehicle(state, v, o = {}) {
  if (v.broken && v.flags.ko) return;
  v.health.value = 0; v.broken = true; v.flags.ko = true;
  if (o.destroyed) v.flags.destroyed = true;
  state.api.log(`${v.name} is wrecked (${o.reason ?? "damage"})`);
  const crew = VH.occupants(state, v), alt0 = v.alt;
  if (o.occupantDamage > 0) for (const x of crew) if (!x.dead) applyHit(state, x, { amount: o.occupantDamage, kind: "wreck", from: o.from ?? null });
  for (const x of crew) VH.disembark(state, x);                                    // climb out first: the fall of one must not move the others
  if (!o.noCrash && alt0 > Z.ALT.ground && alt0 < Z.ALT.orbit) {
    for (const x of crew) if (!x.dead) HZ.fall(state, x, alt0, { force: true });
    v.alt = Z.ALT.ground;
  }
  becameOut(state, v);
  hook(v, "onBroken", state);
}

/* vehicle hit: no crits, component damage on a big hit (ch.4 "Component Damage") */
function hitVehicle(state, v, dmg, h, out) {
  const vi = v.flags.vehicle ??= {};
  vi.componentHits ??= 0; vi.disabledWeapons ??= []; vi.passengerIds ??= []; vi.durability ??= v.health.max;
  if (dmg > 0) {
    v.stats.damageTaken += dmg;
    if (h.from?.stats && typeof h.from.stats.damageDealt === "number") h.from.stats.damageDealt += dmg;
    if (v.broken) return out;
    v.health.value = Math.max(0, v.health.value - dmg);
    if (v.health.value === 0) { out.broken = true; wreckVehicle(state, v, { reason: "durability 0", occupantDamage: h.ram ? dmg : 0, from: h.from }); }
    else { const cd = VH.componentDamage(state, v, dmg); if (cd) out.component = cd; if (cd?.wrecked) out.broken = true; }
    hook(v, "onDamaged", dmg, state);
  }
  return out;
}

/* ch.4 "Stabilizing": REASON roll, advanced medical gear needed; only one attempt per injury. Medic / First aid kit / Medical instruments add dice through their models (roll purpose "stabilize"). */
const dyingCrits = (c) => c.crits.filter((k) => Crits.CRIT_TABLE[k.n].dying && !k.stabilised);
function canStabilize(state, healer, t) {
  if (!state.options.stabilize || t.dead || !dyingCrits(t).length || dyingCrits(t).every((k) => k.tried)) return false;
  if (healer.broken || healer.dead || healer === t || hasStatus(healer, "stunned")) return false;
  if (Z.distance(state.map, healer, t) > 0) return false;                                  // hands-on: same zone
  if (!state.options.stabilizeNeedsGear) return true;
  return !!healer.flags.canStabilize || healer.gear.some((g) => /first aid kit|medical instruments/i.test(g.name ?? "") && (!/medical instruments/i.test(g.name) || healer.talents.some((x) => (x.name ?? x) === "Medic")))
    || healer.powers.some((p) => p.name === "Healing" && (p.boosts ?? []).includes("Miraculous Recovery"));
}
function stabilizeAction(state, healer, t) {
  const helpers = chooseNonAttackHelpers(state, healer, "stabilize");
  const r = rollPool(state, healer, healer.attrs.reason, { kind: "other", attr: "reason", purpose: "stabilize", need: 1, value: 6, bonus: helpers.length });
  const ks = dyingCrits(t);
  if (r.sixes > 0) { for (const k of ks) k.stabilised = true; t.flags.dying = false; state.api.log(`${healer.name} stabilises ${t.name}`); }
  else for (const k of ks) k.tried = true;
  t.stats.stabilised = (t.stats.stabilised ?? 0) + (r.sixes > 0 ? 1 : 0);
  return { sixes: r.sixes, stabilised: r.sixes > 0 };
}
/* death clock: Skewered (11) = "a few minutes" without stabilising; Crushed (10) = "a few hours": no death inside an action scene */
function dyingClock(state) {
  for (const c of state.combatants) {
    if (c.dead) continue;
    for (const k of c.crits) if (k.n === 11 && !k.stabilised && state.round - (k.round ?? 0) >= state.options.dyingRounds) { killCombatant(state, c, "skewered, not stabilised"); break; }
  }
}

/* ch.4 "Help From Others": up to three allies who can concretely support a roll that is not an attack give +1 die each and spend their full action.
   Here: allies in the same zone, with a full action left, who have nothing better to do (no attack target, cannot do the objective themselves). */
function chooseNonAttackHelpers(state, c, what, ch = null) {
  if (!state.options.helpNonAttack || c.kind === "minions") return EMPTY;
  const out = [];
  for (const a of state.api.alliesOf(c)) {
    if (out.length >= 3) break;
    if (a.kind === "minions" || a.kind === "vehicle" || a.turn.full <= 0 || a.flags.insideVehicle !== c.flags.insideVehicle || hasStatus(a, "stunned") || hasStatus(a, "grappled") || a.zone !== c.zone) continue;
    const offs = offersOf(state, a);
    if (offs.some((o) => o.kind === "attack" && state.api.targetsFor(a, o).length)) continue;                       // better things to do
    if (ch && offs.some((o) => o.objective && o.challenge === ch)) continue;                                        // would work the objective itself
    out.push(a);
  }
  for (const a of out) { a.turn.full--; a.flags.helped = state.round; }
  return out;
}

/* challenge defaults: side = who works the objectives (and benefits), against = who suffers its hazards, hazardOnly = nobody works it */
const OTHER = { friendly: "enemy", enemy: "friendly" };
function prepChallenge(ch, i) {
  ch.index = i;
  if (ch.hazardOnly || ch.side === null) { ch.hazardOnly = true; ch.side = null; }
  else ch.side = ch.side ?? ch.beneficiary ?? "friendly";
  ch.against = ch.against ?? ch.side ?? "friendly";                              // who its hazards (ward, explosion on failure) hit: the workers by default
  ch.required = ch.required ?? !ch.hazardOnly;
  ch.penalty = ch.penalty ?? 0; ch.resets = ch.resets ?? 0;
  ch.id = ch.id ?? `__challenge${i ? i + 1 : ""}`;
  if (!ch.hazardOnly && !ch.done && !ch.failed && (ch.solved || (Number.isFinite(ch.cr) && ch.cr <= 0))) ch.done = true;      // already overcome in Foundry (CR 0): no roll needed (model.mjs starts it done too)
}
const openChallenges = (state) => state.challenges.filter((ch) => !ch.done && !ch.failed);

export { moveCombatant, setAltitude, killCombatant, dropToZero, wreckVehicle, hitVehicle, dyingCrits, canStabilize, stabilizeAction, dyingClock, chooseNonAttackHelpers, OTHER, prepChallenge, openChallenges };
