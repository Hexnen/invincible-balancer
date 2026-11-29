/* COMBAT CORE of the Invincible simulator (pure JS, no Foundry). Rules: book ch.4 (section names are cited in short comments).
   State + setup, action economy, interrupts, attacks, stunts, damage / crits, minions, stress, challenges, round loop, runFight.
   Decisions (what to do) live in tactics.mjs; rolling rules and effects live here. Effect models plug in through engine/effects/registry.mjs
   (hooks listed in engine/CONTRACT.md). Extra conventions added by this file are listed in engine/combat-notes.md. */

import { rng as makeRng, d6, roll as diceRoll } from "./dice.mjs";
import * as Z from "./zones.mjs";
import * as CH from "./challenge.mjs";
import * as Crits from "./crits.mjs";
import * as Init from "./initiative.mjs";
import { getModel } from "./effects/registry.mjs";
import { makePolicy, progressOf } from "./tactics.mjs";
import * as HZ from "./hazards.mjs";               // [gaps] falling, vacuum, disease, fire spread by D6
import * as VH from "./vehicles.mjs";              // [gaps] vehicles as combatants
import { weaponTraits, weaponMayTarget, completeWeapon } from "./weapons.mjs";     // [gaps] weapon table features (full auto, single use, area, no movement, target classes)
import { pHit } from "./dice.mjs";

export const ATTRS = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
const EMPTY = [];

export const DEFAULT_OPTIONS = {
  log: true,
  maxRounds: 30,
  stalemateRounds: null,       // [tactics] N: end the fight as a draw (outcome "stalemate") after N rounds in which no side reached a new Health low; null = off
  npcGroups: false,            // ch.4 "NPC Initiative": one card for a group of NPCs
  initiativeOnlyFirstRound: false, // ch.4 "Too Many Draws?"
  surprise: null,              // ch.4 "Surprise Attack": { side: "friendly"|"enemy" } = side that is surprised (passive INTUITION roll)
  holdOff: true,               // allow the policy to hold off
  brokenNpcs: "ko",            // ch.4 "Broken NPCs": "ko" (plain NPCs are out) | "crit" (roll crits for everybody). Heroes and flags.major NPCs always roll.
  graphicCap: false,           // ch.4 "Graphic Injuries": cap crit table at 9
  extraTurnActions: true,      // an extra turn from speed N gives a fresh full + quick (reading, see combat-notes.md)
  minionsAttackTogether: true, // ch.4 "Minions": +1 die per helping minion, up to +9
  restrainedBonus: true,       // ch.4 "Slugfest": restrained/unaware opponents cannot block and give +2 dice (grappled / trapped count as restrained)
  strict: false,               // rethrow errors from effect models (tests); otherwise they are recorded in state.errors / result.errors
  isolate: false,              // deep-clone map, combatants, challenges and hazards before use: createState then never mutates its input (the state holds copies). Off by default: tests and callers read the input objects after the fight; sim / advisor / adapter clone anyway
  challengeTick: "endOfRound", // ch.4 "Overcoming Challenges": a time limit of N rounds = N full rounds. "endOfRound" (default, book), "ownCard" (the Foundry system's reading: time passes when the challenge's own initiative card comes up, so the heroes after it lose that round), "roundStart"
  challengeTickAtRoundStart: false, // shorthand for challengeTick: "roundStart": time passes at the start of every round after the first (same total rounds as "endOfRound")
  breachWalls: true,           // ch.4 "Doors & Walls": characters breach locked doors / walls with a STRENGTH roll as part of a move
  maxErrors: 50,               // distinct model errors / warnings kept per state
  challengeRequired: true,
  // [gaps]
  orbitVacuum: true,           // ch.4 "Vacuum": characters in orbit without a space suit / Life Support / Adaptation roll STRENGTH every turn
  helpNonAttack: true,         // ch.4 "Help From Others": idle allies in the same zone help on objective / stabilise rolls (+1 die each, up to 3, full action)
  stabilize: true,             // ch.4 "Stabilizing": REASON roll with advanced medical gear (First aid kit / Medical instruments) or a stabilising power
  stabilizeNeedsGear: true,
  dyingRounds: 18,             // crit 11 (Skewered, "a few minutes"): rounds until death in the scene when nobody stabilises (crit 10 gives "a few hours": no death inside a scene)
};

/* ------------------------------------------------------------------ state ------------------------------------------------------------------ */

/* deep copy for options.isolate: plain objects / arrays / Map / Set are copied (shared references stay shared inside one copy through `memo`), functions and class instances are kept by reference.
   Non-enumerable own properties (the engine's __h / __state) are not copied. */
function deepClone(v, memo) {
  if (v === null || typeof v !== "object") return v;
  if (memo.has(v)) return memo.get(v);
  if (Array.isArray(v)) { const a = []; memo.set(v, a); for (let i = 0; i < v.length; i++) a[i] = deepClone(v[i], memo); return a; }
  if (v instanceof Map) { const m = new Map(); memo.set(v, m); for (const [k, x] of v) m.set(deepClone(k, memo), deepClone(x, memo)); return m; }
  if (v instanceof Set) { const s = new Set(); memo.set(v, s); for (const x of v) s.add(deepClone(x, memo)); return s; }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;
  const o = {}; memo.set(v, o);
  for (const k of Object.keys(v)) o[k] = deepClone(v[k], memo);
  return o;
}

/* per-state diagnostics. warnings: unique strings (clamped inputs ...), capped. errors: effect-model hooks that threw, one entry per distinct (item, hook, message) with a count, capped.
   The old module-global log is kept as a bounded mirror of the strings for callers that still read modelErrors(). */
function warn(state, text) {
  const cap = state.options.maxErrors ?? 50;
  if (state.warnings.length < cap && !state.warnings.includes(text)) state.warnings.push(text);
}
function recordError(state, item, hook, e) {
  const msg = String(e?.message ?? e);
  const message = `${item}.${hook}: ${msg}`;
  state.errorCount++;
  const old = state.errors.find((x) => x.message === message);
  if (old) old.count++;
  else if (state.errors.length < (state.options.maxErrors ?? 50)) state.errors.push({ item, hook, message, error: msg, count: 1, round: state.round });
  globalErrors.push(message);
  if (globalErrors.length > 1000) globalErrors.splice(0, globalErrors.length - 500);
}
/* the list handed to callers: one string per distinct warning / model error */
const warningsOf = (state) => [...state.warnings, ...state.errors.map((e) => `effect model failed: ${e.message}${e.count > 1 ? ` (x${e.count})` : ""}`),
  ...(state.errorCount > state.errors.reduce((s, e) => s + e.count, 0) ? [`${state.errorCount - state.errors.reduce((s, e) => s + e.count, 0)} further model errors not listed`] : [])];

const finiteOr = (state, c, what, v, lo, hi, dflt) => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  let n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (!(typeof n === "number") || Number.isNaN(n)) n = dflt;
  else if (n === Infinity) n = hi; else if (n === -Infinity) n = lo;
  warn(state, `${c.name ?? c.id}: ${what} was ${String(v)}, read as ${n}`);
  return n;
};

export function createState(input) {
  let { map, combatants, challenge = null, challenges = null, hazards = null, seed = 1, options = {}, policy = null } = input;
  if (!map || !map.zones || !map.adj) throw new Error("createState: map is required (use makeMap(zones, borders))");
  if (options?.isolate) {                              // the state works on copies; the caller's objects stay untouched
    const memo = new WeakMap();
    map = deepClone(map, memo); combatants = deepClone(combatants, memo); challenge = deepClone(challenge, memo); challenges = deepClone(challenges, memo); hazards = deepClone(hazards, memo);
  }
  const state = {
    map, combatants: [], byId: new Map(), challenge: null, challenges: [], options: { ...DEFAULT_OPTIONS, ...options }, seed, rng: makeRng(seed),
    round: 0, order: [], logLines: [], missing: [], errors: [], errorCount: 0, warnings: [], ended: null, hazards: [], consequences: [], policies: null, cache: {},
    holdOffs: 0, initial: { friendly: { health: 0, n: 0 }, enemy: { health: 0, n: 0 } },
  };
  state.api = makeApi(state);
  setPolicies(state, policy);
  const missing = new Set();
  for (const c of combatants) {
    if (c.kind === "challenge") continue;             // a challenge is passed separately; a challenge actor is not a combatant
    normalize(c, state);
    if (!map.zones.has(c.zone)) throw new Error(`createState: combatant "${c.id}" is in unknown zone ${JSON.stringify(c.zone)} (map zones: ${[...map.zones.keys()].slice(0, 12).join(", ")}${map.zones.size > 12 ? ", ..." : ""})`);
    state.combatants.push(c);
    state.byId.set(c.id, c);
  }
  VH.linkCrew(state);                                 // [gaps] pilots / passengers declared on the vehicle or on the character
  for (const c of state.combatants) buildHooks(c, missing);
  for (const c of state.combatants) bindState(state, c);   // [ad-control] models read ctx.api (set lazily by hook()) already in prepare
  for (const c of state.combatants) {
    hook(c, "prepare");                               // ch.4 setup: models mutate armor, speed, bonuses...
    clampVitals(state, c, true);                      // a drawback / power may push Health or Resolve out of range; speed stays 1..10
    c.stats.initialHealth = c.health.value;
    if (c.health.value <= 0 && c.kind !== "minions") c.broken = true;
    if (c.resolve.value <= 0) c.stressedOut = true;
    const side = state.initial[c.side];
    if (c.kind !== "vehicle") { side.health += c.health.value; side.n++; }      // [gaps] a vehicle's Durability is not a fighter's Health
  }
  state.missing = [...missing];
  // [gaps] any number of challenges (state.challenges[]); state.challenge stays the first one for readers that know only one
  const defs = challenges ?? (challenge ? [challenge] : []);
  for (const d of defs) {
    const ch = d.cr !== undefined && d.maxCr !== undefined ? d : CH.makeChallenge(d);
    prepChallenge(ch, state.challenges.length);
    state.challenges.push(ch);
  }
  state.challenge = state.challenges[0] ?? null;
  for (const ch of state.challenges) state.hazards.push(...buildHazards(state, ch));
  HZ.hazardsFromMap(state);                           // [gaps] zone.hazard = { kind: "fire" | "vacuum" | "drowning" | "poison", ... }
  for (const d of hazards ?? []) HZ.addHazard(state, d);
  return state;
}

function normalize(c, state = null) {
  c.attrs = { fighting: 0, agility: 0, strength: 0, reason: 0, intuition: 0, presence: 0, ...c.attrs };
  c.health = { value: 0, max: 0, ...c.health };
  c.resolve = { value: 0, max: 0, ...c.resolve };
  if (!c.resolve.max && c.resolve.value > 0) c.resolve.max = c.resolve.value;      // only the current value given: it is also the maximum
  c.armor = c.armor ?? 0; c.huge = !!c.huge; c.alt = c.alt ?? 0; c.speed = c.speed ?? 1;
  if (state) {   // hand-built inputs: non-finite numbers are read as a safe value with one warning (the adapter already sanitises its own)
    for (const a of ATTRS) c.attrs[a] = finiteOr(state, c, `attribute ${a}`, c.attrs[a], 0, 12, 0);
    for (const k of ["value", "max"]) { c.health[k] = finiteOr(state, c, `health.${k}`, c.health[k], 0, 999, 0); c.resolve[k] = finiteOr(state, c, `resolve.${k}`, c.resolve[k], 0, 99, 0); }
    c.armor = finiteOr(state, c, "armor", c.armor, 0, 10, 0);
    c.alt = Math.min(3, Math.max(0, Math.round(finiteOr(state, c, "altitude", c.alt, 0, 3, 0))));
    c.speed = clampSpeed(state, c, c.speed);
  }
  c.slugfestBonus = c.slugfestBonus ?? 0; c.slugfestDamageOverride = c.slugfestDamageOverride ?? null;
  c.powers = c.powers ?? []; c.talents = c.talents ?? []; c.drawbacks = c.drawbacks ?? []; c.gear = c.gear ?? [];
  c.turn = c.kind === "vehicle" ? { full: 0, quick: 0, spentQuick: 0, interruptsLeft: 0 } : { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 };      // [gaps] a vehicle has no actions of its own
  c.statuses = c.statuses ?? []; c.crits = c.crits ?? []; c.broken = !!c.broken; c.stressedOut = !!c.stressedOut; c.dead = !!c.dead;
  c.flags = c.flags ?? {};
  c.stats = {
    damageDealt: 0, damageTaken: 0, stressTaken: 0, attacks: 0, hits: 0, blocks: 0, dodges: 0, pushes: 0, crits: 0, rallies: 0, initialHealth: 0, ...c.stats,
  };
  if (c.kind === "minions") {
    const n = c.minions?.count ?? c.health.value;
    c.minions = { ...c.minions, count: n };
    c.health.value = n; if (!c.health.max) c.health.max = n;
  }
}

/* speed = initiative draws per round: an integer 1..10 (ten cards in the deck) */
function clampSpeed(state, c, v) {
  const n = finiteOr(state, c, "speed", v, 1, 10, 1);
  const r = Math.min(10, Math.max(1, Math.round(n)));
  if (r !== n && Number.isFinite(n) && (n < 1 || n > 10)) warn(state, `${c.name ?? c.id}: speed ${n} clamped to ${r} (1..10)`);
  return r;
}

/* keep the vitals consistent after models, hooks and hand-written state changes: Resolve in [0, max] (stressed out at 0), Health never negative, a minion group's
   count = its Health, a dead combatant is broken with nothing left (also when an effect model removed it by hand: the death hook runs once) */
function clampVitals(state, c, setup = false) {
  const h = c.health, r = c.resolve;
  if (!Number.isFinite(h.value)) h.value = 0;
  if (!Number.isFinite(r.value)) r.value = 0;
  if (!(h.max >= 0)) h.max = Math.max(0, h.value);
  if (!(r.max >= 0)) r.max = 0;
  if (h.value < 0) { if (setup) warn(state, `${c.name ?? c.id}: Health ${h.value} read as 0`); h.value = 0; }
  if (r.value > r.max) { if (setup) warn(state, `${c.name ?? c.id}: Resolve ${r.value} above its maximum ${r.max}, capped`); r.value = r.max; }
  if (r.value < 0) r.value = 0;
  if (r.value <= 0) c.stressedOut = true;
  if (c.kind === "minions") {
    if (h.value > h.max) h.max = h.value;
    c.minions.count = h.value;
    if (h.value <= 0 && !c.dead) { c.dead = true; c.broken = true; }       // a group without members is gone
  }
  if (c.dead) {
    c.broken = true;
    if (c.kind === "minions") { c.minions.count = 0; h.value = 0; }
    if (setup) c.flags.deathHooked = true;                          // dead from the start: no death event
    else if (!c.flags.deathHooked) becameOut(state, c);
  }
}

/* a complete combatant for effects that attack without being a fighter (Magical Ward, Doomsday Blast, hazards, placed explosives): every hook and every rule can treat it like any other
   combatant, but it is not in state.combatants / byId, takes no damage and cannot be countered. */
function makePseudo(state, def) {
  const c = { id: "__pseudo", name: "Effect", side: "enemy", kind: "npc", zone: [...state.map.zones.keys()][0], alt: 0, health: { value: 1, max: 1 }, resolve: { value: 1, max: 1 }, stressedOut: true, ...def };
  c.attrs = { ...def.attrs }; c.flags = { ...(def.flags ?? {}), pseudo: true };
  if (!state.map.zones.has(c.zone)) c.zone = [...state.map.zones.keys()][0];
  normalize(c);
  buildHooks(c, new Set()); bindState(state, c);
  return c;
}

function buildHooks(c, missing) {
  const list = [];
  const add = (kind, name, ctx, pw = null) => {
    const model = getModel(kind, name);
    if (model) list.push({ model, ctx, pw }); else missing.add(`${kind}:${name}`);       // pw = owning power: switched off at run time by flags.disabledPowers / disabledSources (Gear Dependent, Power Loss, lost Signature Item ...)
  };
  for (const p of c.powers) {
    if (c.flags.disabledPowers?.includes(p.name) || (p.source && c.flags.disabledSources?.includes(p.source))) continue;
    const ctx = { level: p.level, boosts: p.boosts ?? EMPTY, limits: p.limits ?? EMPTY, item: p };
    add("power", p.name, ctx, p);
    for (const b of ctx.boosts) add("boost", b, { ...ctx, power: p }, p);
    for (const l of ctx.limits) add("limit", l, { ...ctx, power: p }, p);
  }
  for (const t of c.talents) add("talent", typeof t === "string" ? t : t.name, { level: null, boosts: EMPTY, limits: EMPTY, item: t });
  for (const d of c.drawbacks) add("drawback", d.name, { level: null, boosts: EMPTY, limits: EMPTY, item: d });
  for (const g of c.gear) add("gear", g.name, { level: null, boosts: EMPTY, limits: EMPTY, item: g });
  Object.defineProperty(c, "__h", { value: list, enumerable: false, writable: true, configurable: true });
}

/* call a hook on every model of c; returns the array of non-undefined results */
function hook(c, name, ...args) {
  let hs = c.__h;
  if (c.statuses && c.statuses.length && STATUS_MODELS.size) {              // status models (immobilised, afflicted, stunned, toxic, barrier ...)
    for (const s of c.statuses) { const m = STATUS_MODELS.get(s.id) ?? (s.id.includes(":") ? STATUS_MODELS.get(s.id.split(":")[0]) : undefined);   // [ad-control] zone effects use ids "<key>:<ownerId>"
       if (m && m[name]) (hs === c.__h ? (hs = hs ? hs.slice() : []) : hs).push({ model: { kind: "status", name: s.id, ...m }, ctx: { level: null, boosts: EMPTY, limits: EMPTY, item: s, status: s, api: c.__state?.api } }); }
  }
  if (!hs || hs.length === 0) return EMPTY;
  let out = null;
  const nul = c.statuses && c.statuses.length ? c.statuses.find((s) => s.id === "nullified") : null;      // [ad-control] Nullification: named powers are switched off until the nullifier's next turn
  for (const h of hs) {
    const fn = h.model[name]; if (!fn) continue;
    if (nul && h.model.kind === "power" && nul.data?.names?.includes(h.model.name)) continue;
    if (h.pw && powerOff(c, h.pw)) continue;                           // MOD-TALENTS: powers switched off during the fight
    try {
      if (!h.ctx.api && c.__state) h.ctx.api = c.__state.api;      // [ad-control] CONTRACT: ctx.api for every hook (modifyIncoming/armorBonus/diceBonus have no state argument)
      const r = fn.call(h.model, c, ...args, h.ctx);
      if (r !== undefined) (out ??= []).push(r);
    } catch (e) {
      const st = c.__state;
      if (!st || st.options.strict) throw e;
      recordError(st, `${h.model.kind}:${h.model.name}`, name, e);       // never swallowed silently: state.errors, result.errors, result.warnings
    }
  }
  return out ?? EMPTY;
}
const globalErrors = [];          // legacy mirror (strings, bounded) of every recorded model error; the per-fight truth is state.errors
const powerOff = (c, p) => { const f = c.flags; return !!(f.disabledPowers?.includes(p.name) || (f.disabledSources && (f.disabledSources.includes("*") || (p.source && f.disabledSources.includes(p.source))))); };
const STATUS_MODELS = new Map();
/* models keyed by status id (exported statusModels of effects/attack-defense.mjs); hooks run for every combatant carrying that status */
export function registerStatusModels(map) { for (const [k, v] of Object.entries(map ?? {})) STATUS_MODELS.set(k, v); }
export const modelErrors = () => globalErrors;
export const clearModelErrors = () => { globalErrors.length = 0; };

const bindState = (state, c) => { if (!c.__state) Object.defineProperty(c, "__state", { value: state, enumerable: false, writable: true, configurable: true }); };

/* ------------------------------------------------------------------ small queries ------------------------------------------------------------------ */

/* standing = can act: not dead, not broken, not fled (ch.4 "Damage": broken = out of action) */
export const standing = (c) => !c.dead && !c.broken && !c.flags.fled;
export const slugfestDamage = (c) => c.slugfestDamageOverride ?? (Math.ceil(c.attrs.strength / 2) + c.slugfestBonus);   // ch.4 "Slugfest" Slugfest Damage
/* MOD-TALENTS fix: {base,boosted} -> the plain (stress-free) distance. The boosted distance costs 1 stress and is only reachable through the power's own move offers. */
export const moveZones = (c) => {
  if (c.flags.vehicleRole === "pilot" && c.__state) { const v = c.__state.byId.get(c.flags.vehicleId); return v && VH.operable(v) ? VH.vehicleSpeed(v) : 0; }      // [gaps] the pilot moves the vehicle: its Speed in zones per quick action
  const m = c.flags.moveZones ?? c.flags.move ?? 1; const base = typeof m === "object" ? (m.base ?? 1) : m;
  return c.flags.thrownMoveZones ? Math.max(base, c.flags.thrownMoveZones) : base;      // [gaps] Fastball Special: a thrown ally charges with the throw
};     // zones per quick movement action (powers raise this)
export const hasStatus = (c, id) => c.statuses.some((s) => s.id === id);
export const getStatus = (c, id) => c.statuses.find((s) => s.id === id) ?? null;
const weaponsOf = (c) => c.gear.filter((g) => g.kind === "weapon" && !(g.singleUse && g.used));
export const isMelee = (g) => !g.range;

/* ch.4 "Actions": a quick action is available if one is left, or the unused full action can be given up as the second quick action */
export const hasQuick = (c) => c.turn.quick > 0 || c.turn.full > 0;
export function payQuick(c) { if (c.turn.quick > 0) c.turn.quick--; else c.turn.full--; c.turn.spentQuick++; }
export function canPay(c, cost, alsoQuick = false) {
  if (cost === "free") return true;
  if (cost === "full") return c.turn.full > 0 && (!alsoQuick || c.turn.quick > 0);   // charge = full AND quick (ch.4 "Charge")
  return hasQuick(c);
}
function pay(c, cost, alsoQuick) {
  if (cost === "full") { c.turn.full--; if (alsoQuick) { c.turn.quick--; c.turn.spentQuick++; } }
  else if (cost === "quick") payQuick(c);
}

/* ch.4 "Blocking"/"Dodging": interrupts need a quick action, not be stunned/suppressed, and be aware; grappled characters cannot perform body actions */
function canInterrupt(c) {
  return standing(c) && hasQuick(c) && !hasStatus(c, "stunned") && !hasStatus(c, "grappled") && !((hasStatus(c, "carrying") || hasStatus(c, "carried")) && c.alt > Z.ALT.ground);      // [gaps] carried while airborne: no block / dodge
}
const isRestrained = (state, c) => c.flags.unaware || (state.options.restrainedBonus && (hasStatus(c, "grappled") || hasStatus(c, "trapped")));

/* single best armor, ch.4 "Armor": "you can only benefit from one armor at a time" */
export function armorOf(c, hit = {}) {
  let best = c.armor || 0;
  for (const g of c.gear) if (g.kind === "armor" && (g.armor || 0) > best) best = g.armor;
  for (const st of c.statuses) if (typeof st.data?.armor === "number" && st.data.armor > best) best = st.data.armor;
  for (const v of hook(c, "armorBonus", hit)) if (typeof v === "number" && v > best) best = v;
  return best;
}

/* ------------------------------------------------------------------ the API ------------------------------------------------------------------ */

function makeApi(state) {
  const api = {
    state,
    rng: () => state.rng(),
    log: (msg) => { if (state.options.log) state.logLines.push(`[R${state.round}] ${msg}`); },
    roll: (c, pool, opts) => rollPool(state, c, pool, opts),
    opposedRoll: (a, d, opts) => opposedRoll(state, a, d, opts),
    hit: (target, h) => applyHit(state, target, h),
    stress: (c, n) => addStress(state, c, n),
    heal: (c, n) => heal(state, c, n),
    recoverResolve: (c, n) => { const before = c.resolve.value; c.resolve.value = Math.min(c.resolve.max, before + n); if (c.resolve.value > 0) c.stressedOut = false; return c.resolve.value - before; },
    move: (c, zone) => moveCombatant(state, c, zone),
    setAlt: (c, alt) => setAltitude(state, c, alt),
    addStatus: (c, s) => { const old = c.statuses.find((x) => x.id === s.id); if (old) Object.assign(old, s); else c.statuses.push({ rounds: undefined, data: {}, ...s }); },
    hasStatus, getStatus,
    removeStatus: (c, id) => { c.statuses = c.statuses.filter((s) => s.id !== id); },
    enemiesOf: (c, opts) => state.combatants.filter((x) => x.side !== c.side && (opts?.all || standing(x)) && !x.flags.insideVehicle),      // [gaps] vehicle occupants are not targets while the vehicle is intact
    alliesOf: (c, opts) => state.combatants.filter((x) => x !== c && x.side === c.side && (opts?.all || standing(x))),     // excludes c itself
    inZone: (zone) => state.combatants.filter((x) => x.zone === zone && standing(x) && !x.flags.insideVehicle),
    distance: (a, b) => Z.distance(state.map, a, b),
    grantAction: (c, type) => { if (type === "full") c.turn.full++; else c.turn.quick++; },
    // ---- additions (see combat-notes.md)
    attack: (att, target, spec) => attackFlow(state, att, target, spec),
    offers: (c, opts) => offersOf(state, c, opts),
    targetsFor: (c, offer) => targetsFor(state, c, offer),
    execute: (c, offer, target) => execute(state, c, offer, target),
    knockback: (att, t, zones, dmg) => knockbackTarget(state, att, t, zones, dmg),
    blast: (from, rating, zones, opts) => resolveBlast(state, from, rating, zones, opts),
    hasQuick, canPay, payQuick, standing, slugfestDamage, moveZones, armorOf,
    canInterrupt, isRestrained: (c) => isRestrained(state, c),
    weapons: (c) => weaponsOf(c),
    policyOf: (c) => policyOf(state, c),
    crit: (target, bonus = 0) => {
      if (target.dead || target.kind === "minions") return null;
      const before = target.crits.length;
      const e = Crits.resolveCrit(d6(state.rng) + bonus, target.crits, state.options.graphicCap ? 9 : Crits.MAX_CRIT);
      if (target.flags.impervious && e.n < 12) return null;               // crit effects below 12 ignored
      void before; return addCritEntry(state, target, e);
    },
    shoot: (att, target, spec) => attackFlow(state, att, target, { kind: "shooting", attr: "agility", ...spec }),
    defend: (def, kind, opts = {}) => { const attr = kind === "block" ? "fighting" : "agility"; return rollPool(state, def, def.attrs[attr] + (opts.dice ?? 0), { kind, attr, push: "never", defend: true, target: opts.attacker }); },
    dodge: (def, opts) => api.defend(def, "dodge", opts),
    spawn: (group, opts = {}) => { const out = []; for (const c of group) { normalize(c, state); if (opts.owner) { c.side = opts.owner.side; c.zone = c.zone ?? opts.owner.zone; } if (!state.map.zones.has(c.zone)) throw new Error(`spawn: combatant "${c.id}" is in unknown zone ${JSON.stringify(c.zone)}`); buildHooks(c, new Set()); bindState(state, c); hook(c, "prepare"); clampVitals(state, c, true); c.stats.initialHealth = c.health.value; state.combatants.push(c); state.byId.set(c.id, c); out.push(c); } return out; },
    pseudo: (def) => makePseudo(state, def),
    wreckZone: (zone) => { const z = state.map.zones.get(zone); if (z) { const was = z.wrecked; z.wrecked = true; if (!was && z.terrain === "building") HZ.leveled(state, zone); } },       // [gaps] a leveled building: everybody on the roof falls
    takeTurn: (target, opts = {}) => { const old = target.side; if (opts.controller) target.side = opts.controller.side; try { takeTurn(state, target); } finally { target.side = old; } },
    removeFromPlay: (c) => { c.flags.fled = true; },
    spendAction: (c, type) => { if (type === "full") c.turn.full--; else payQuick(c); },
    // ---- [gaps]
    kill: (c, reason) => killCombatant(state, c, reason),
    dropToZero: (c) => dropToZero(state, c),
    wreck: (v, reason, opts) => wreckVehicle(state, v, { reason, ...(opts ?? {}) }),
    fire: (c, intensity) => fireAttack(state, c, intensity),
    fall: (c, from, opts) => HZ.fall(state, c, from, opts),
    stabilize: (healer, t) => stabilizeAction(state, healer, t),
    addHazard: (def) => HZ.addHazard(state, def),
    vehicleOf: (c) => VH.vehicleOf(state, c),
  };
  return api;
}

/* ------------------------------------------------------------------ policies ------------------------------------------------------------------ */

function asPolicy(p) { return !p ? makePolicy() : typeof p.chooseAction === "function" ? p : makePolicy(p); }
function setPolicies(state, p) {
  if (p && (p.friendly || p.enemy) && typeof p.chooseAction !== "function") state.policies = { friendly: asPolicy(p.friendly), enemy: asPolicy(p.enemy) };
  else { const one = asPolicy(p); state.policies = { friendly: one, enemy: one }; }
}
export const policyOf = (state, c) => state.policies[c.side] ?? state.policies.friendly;

/* ------------------------------------------------------------------ rolling ------------------------------------------------------------------ */

/* a dice pool is a finite number of dice, at least 1 (ch.4 "Rolling Dice") and in practice far below MAX_POOL: NaN / Infinity from a broken model must not silently roll nothing or crash */
const MAX_POOL = 60;
function safePool(state, c, n, what) {
  if (Number.isFinite(n)) { if (n <= MAX_POOL) return n; warn(state, `${c.name ?? c.id}: dice pool ${n} (${what}) capped at ${MAX_POOL}`); return MAX_POOL; }
  const r = n === Infinity ? MAX_POOL : 1;
  warn(state, `${c.name ?? c.id}: dice pool ${String(n)} (${what}) read as ${r}`);
  return r;
}

/* roll a pool: adds diceBonus hooks, crit penalties, pending orders; pushes by policy (ch.4 "Pushing Your Roll").
   opts: { kind, attr, push: "auto"|"never"|"always", target, offer, attackerKind, passive, defend, bonus, need, value, defSixes } */
function rollPool(state, c, pool, opts = {}) {
  bindState(state, c);
  const kind = opts.kind ?? "other", attr = opts.attr ?? null;
  let n = pool + (opts.bonus ?? 0);
  {
    const info = { involvesObsession: opts.involvesObsession, strangers: opts.strangers, vehicle: opts.vehicle, grapple: opts.grapple, charge: opts.charge, kind, attr, target: opts.target, offer: opts.offer, attackerKind: opts.attackerKind, source: opts.source, mental: opts.mental, surprise: opts.surprise, lying: opts.lying, purpose: opts.purpose, subject: opts.subject, noStatusPenalty: opts.noStatusPenalty };
    for (const v of hook(c, "diceBonus", info)) if (typeof v === "number") n += v;
  }
  if (c.flags.nextRollBonus) {                                    // ally-granted bonus on the next roll
    if (c.flags.nextRollBonusRound === undefined || c.flags.nextRollBonusRound === state.round) n += c.flags.nextRollBonus;
    c.flags.nextRollBonus = 0; c.flags.nextRollBonusRound = undefined;
  }
  for (const st of c.statuses) {                                   // statuses carrying dice (data.dice {n, kinds, exceptKinds, once})
    const d = st.data?.dice; if (!d || typeof d !== "object") continue;
    if (d.kinds && !d.kinds.includes(kind)) continue;
    if (d.exceptKinds && d.exceptKinds.includes(kind)) continue;
    n += d.n; if (d.once) st.data.dice = null;
  }
  if (attr) n -= Crits.critPenalty(c, attr);                      // ch.4 "Critical Injuries": penalties apply to rolls of those attributes
  if (kind !== "initiative" && kind !== "resist" && kind !== "push-check" && !opts.defend && c.statuses.length) {
    const o = getStatus(c, "order");                              // ch.4 "Giving Orders": +1 die per 6 to one later roll
    if (o) { n += o.data.dice; c.statuses = c.statuses.filter((s) => s !== o); }
  }
  n = safePool(state, c, n, `${kind}${attr ? " " + attr : ""}`);
  const r = state.rng;
  const first = diceRoll(r, n);
  const res = { dice: first.dice, sixes: first.sixes, ones: first.ones, stress: 0, pushed: 0, pool: first.dice.length };
  // ch.4 "Pushing": not passive, not as defender in an opposed roll, not stressed out; normally once
  const mode = opts.push ?? "auto";
  if (mode === "never" || opts.passive || opts.defend || kind === "initiative") return res;
  const maxPushes = Math.max(1 + (c.flags.extraPushes ?? 0), c.flags.maxPush?.[attr] ?? 1);     // talents may allow two pushes
  if (c.flags.pushBlock && c.flags.pushBlock.some((f) => f(c, { kind, attr, opts }))) return res;
  while (res.pushed < maxPushes && !c.stressedOut) {
    const want = mode === "always" ? true : policyOf(state, c).shouldPush(state, c, res, { need: opts.need ?? 1, value: opts.value, kind, defSixes: opts.defSixes ?? 0, opts });
    if (!want) break;
    pushDice(state, c, res);
  }
  return res;
}

/* ch.4 "Pushing Your Roll": re-roll every die that is neither 6 nor 1; each 1 that appears after the re-roll = 1 stress */
function pushDice(state, c, res) {
  const r = state.rng;
  let newOnes = 0, sixes = 0, ones = 0;
  const dice = res.dice;
  for (let i = 0; i < dice.length; i++) {
    let d = dice[i];
    if (d !== 6 && d !== 1) { d = d6(r); dice[i] = d; if (d === 1) newOnes++; }
    if (d === 6) sixes++; else if (d === 1) ones++;
  }
  for (const v of hook(c, "adjustPushStress", { stress: newOnes, roll: res })) if (typeof v === "number") newOnes = v;      // MOD-TALENTS: contract shape adjustPushStress(c, { stress }, ctx) (Indomitable)
  res.sixes = sixes; res.ones = ones; res.pushed++; res.stress += newOnes;
  c.stats.pushes++;
  if (newOnes) addStress(state, c, newOnes);
}

/* ch.4 "Opposed Rolls": defender (passive, cannot push) sixes cancel the attacker's; attacker needs strictly more. opts: attr, defAttr, dice, defDice, kind, defKind, push */
function opposedRoll(state, a, d, opts = {}) {
  const defAttr = opts.defAttr ?? opts.attr;
  const dr = rollPool(state, d, d.attrs[defAttr] + (opts.defDice ?? 0), { kind: opts.defKind ?? "other", attr: defAttr, push: "never", defend: true, target: a, ...(opts.defExtra ?? {}) });
  const ar = rollPool(state, a, a.attrs[opts.attr] + (opts.dice ?? 0), { kind: opts.kind ?? "other", attr: opts.attr, push: opts.push ?? "auto", target: d, need: dr.sixes + 1, defSixes: dr.sixes, value: opts.value });
  const surplus = Math.max(0, ar.sixes - dr.sixes);
  return { win: surplus > 0, surplus, att: ar, def: dr };
}

/* ------------------------------------------------------------------ stress, heal ------------------------------------------------------------------ */

/* ch.4 "Stress": Resolve cannot go negative; at 0 the character is stressed out (cannot push) */
function addStress(state, c, n) {
  if (n <= 0 || c.dead) return 0;
  const lost = Math.min(c.resolve.value, n);
  c.resolve.value -= lost;
  c.stats.stressTaken += n;
  if (c.resolve.value <= 0) c.stressedOut = true;
  return lost;
}

function heal(state, c, n) {
  if (c.dead || n <= 0) return 0;
  const before = c.health.value;
  c.health.value = Math.min(c.health.max, before + n);
  if (c.kind === "minions") c.minions.count = c.health.value;
  if (c.broken && c.health.value > 0 && !c.flags.ko && Crits.canRally(c)) c.broken = false;       // ch.4 "Rallying" / "Recovering Health"
  return c.health.value - before;
}

/* ------------------------------------------------------------------ damage ------------------------------------------------------------------ */

/* h = { amount, kind, sharp, bypassArmor, from, stress, deadly }. ch.4 "Damage": armor, Health, broken, crits, minions */
function applyHit(state, target, h) {
  bindState(state, target);
  h = { amount: 0, kind: "other", sharp: false, bypassArmor: false, from: null, stress: 0, deadly: false, ...h };
  if (target.dead || target.flags.pseudo) return { taken: 0, broken: false, crit: null };      // a pseudo combatant (ward, blast, hazard) is not a fighter
  for (const r of hook(target, "modifyIncoming", h)) if (r && typeof r === "object") h = r;
  let armor = h.bypassArmor ? 0 : armorOf(target, h);
  if (h.armorHalve) armor = Math.ceil(armor / 2);
  let dmg = Math.max(0, h.amount - armor);
  if (h.stress === true) { addStress(state, target, dmg); h.stress = 0; target.stats.damageTaken += 0; const o = { taken: dmg, broken: false, crit: null, armor, amount: h.amount, toStress: true }; hook(target, "onDamaged", dmg, state); return o; }   // damage left after armor goes to Resolve
  const out = { taken: dmg, broken: false, crit: null, armor, amount: h.amount };
  const from = h.from;
  if (target.kind === "vehicle") {            // [gaps] ch.4 "Damage to Vehicles": Durability is its Health, wrecked at 0, no crits, component damage on a big hit
    hitVehicle(state, target, dmg, h, out);
    if (state.options.log && dmg > 0) state.api.log(`${target.name} takes ${dmg} (${h.amount} - armor ${armor})${out.broken ? " and is WRECKED" : ""}${out.component ? ` component: ${out.component.effect}` : ""}`);
    return out;
  }
  if (dmg > 0) {
    target.stats.damageTaken += dmg;
    if (from && from.stats && typeof from.stats.damageDealt === "number") from.stats.damageDealt += dmg;
    if (target.kind === "minions") {
      // ch.4 "Minions": 1 point of Health per member, each point of damage = one member out, no crits
      const lost = Math.min(target.health.value, dmg);
      target.health.value -= lost; target.minions.count = target.health.value;
      if (target.health.value <= 0) { target.dead = true; target.broken = true; out.broken = true; becameOut(state, target); }
    } else if (target.broken && target.health.value <= 0) {
      // ch.4 "Damage While Broken" (at 0 Health): any further damage = another crit, damage added to the D6
      if (!target.flags.ko && !target.dead && !h.noCrit && critsApply(state, target)) out.crit = addCrit(state, target, d6(state.rng) + dmg, h.from, dmg);
    } else {
      // (a character knocked out by a critical injury with Health left takes damage off its Health like anybody else; at 0 it is broken by damage and rolls the crit)
      const before = target.health.value;
      target.health.value = Math.max(0, before - dmg);
      if (target.health.value === 0) {
        target.broken = true; out.broken = true;
        const excess = dmg - before;                                        // ch.4 "Damage": D6 + damage in excess of what broke you
        if (h.noCrit) { /* [gaps] disease / poison: broken without a critical injury */ }
        else if (critsApply(state, target)) out.crit = addCrit(state, target, d6(state.rng) + excess, h.from, excess);
        else { target.flags.ko = true; }                                    // ch.4 "Broken NPCs": simply out
        becameOut(state, target);
      } else if (h.deadly && h.sharp && !target.huge && target.kind !== "minions" && target.kind !== "vehicle" && !target.flags.noCrit) {
        // ch.4 "Deadly Hit" / "Sharp Damage": critical injury even if not broken, D6 + damage inflicted (max +6). Only the BROKEN-NPC rule waives the roll: a plain NPC takes the stunt's crit too
        out.crit = addCrit(state, target, d6(state.rng) + Math.min(6, dmg), h.from, Math.min(6, dmg));
      }
    }
    hook(target, "onDamaged", dmg, state);
    if (out.broken) hook(target, "onBroken", state);
  }
  if (h.stress > 0) addStress(state, target, h.stress);
  if (state.options.log && dmg > 0) state.api.log(`${target.name} takes ${dmg} (${h.amount} - armor ${armor})${out.broken ? " and is BROKEN" : ""}${out.crit ? ` crit ${out.crit.id}` : ""}`);
  return out;
}

/* ch.4 "Broken NPCs": heroes and major NPCs roll crits; plain NPCs are knocked out unless the option says otherwise */
function critsApply(state, c) {
  if (c.kind === "minions" || c.kind === "vehicle" || c.flags.noCrit) return false;
  if (c.kind === "hero" || c.flags.major) return true;
  return state.options.brokenNpcs === "crit";
}

/* MOD-TALENTS: critRoll hook per contract = hook(c, { role: "attacker"|"victim", roll() }) -> number. roll() = a fresh D6 + the same bonus (the first call returns the die already rolled).
   Attacker models (Killer) are asked first; victim models (Lucky Break) then see that result as their first roll. */
function addCrit(state, c, raw, attacker = null, bonus = 0) {
  const fresh = () => d6(state.rng) + bonus;
  const asker = (who, role, first) => {
    let used = false;
    const roll = () => { if (!used) { used = true; return first; } return fresh(); };
    let out = first;
    for (const v of hook(who, "critRoll", { role, roll })) if (typeof v === "number") out = v; else if (v && typeof v.roll === "number") out = v.roll;
    return out;
  };
  if (attacker && attacker !== c && attacker.__h) raw = asker(attacker, "attacker", raw);
  raw = asker(c, "victim", raw);
  const entry = Crits.resolveCrit(raw, c.crits, state.options.graphicCap ? 9 : Crits.MAX_CRIT);
  if (c.flags.impervious && entry.n < 12) return null;
  if (c.flags.critImmuneBelow && entry.n < c.flags.critImmuneBelow) return null;
  return addCritEntry(state, c, entry);
}
function addCritEntry(state, c, entry) {
  c.crits.push(Crits.makeCrit(entry, { round: state.round }));
  c.stats.crits++;
  if (entry.dead) { c.dead = true; c.broken = true; }
  if (entry.unconscious) c.broken = true;                                    // ch.4 "Critical Injuries": knocked out
  if (c.broken && !critsApply(state, c)) c.flags.ko = true;                  // a plain NPC knocked out by a Deadly Hit crit stays out (no rallying)
  if (entry.dying) c.flags.dying = true;
  if (c.broken) becameOut(state, c);
  return entry;
}

/* broken characters let go of grapples (ch.4 "Damage": out of action) */
function becameOut(state, c) {
  if (c.dead && !c.flags.deathHooked) { c.flags.deathHooked = true; hook(c, "onDeath", state); }
  const g = getStatus(c, "grappling");
  if (g) releaseGrapple(state, c);
  const gd = getStatus(c, "grappled");
  if (gd) releaseGrapple(state, state.byId.get(gd.data.by));
  c.statuses = c.statuses.filter((s) => s.id !== "stunned" && s.id !== "order");
}

function releaseGrapple(state, grappler) {
  if (!grappler) return;
  const s = getStatus(grappler, "grappling");
  if (s) { const t = state.byId.get(s.data.target); if (t) t.statuses = t.statuses.filter((x) => x.id !== "grappled"); }
  grappler.statuses = grappler.statuses.filter((x) => x.id !== "grappling");
  delete grappler.flags.grapplingId;
}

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

/* ------------------------------------------------------------------ movement helpers ------------------------------------------------------------------ */

/* where is the combatant willing to stand: ranged attackers prefer their weapon's far range, others 0 (ch.4 "Shooting" Range) */
export function preferredDistance(c) {
  let pref = 0;
  for (const g of weaponsOf(c)) if (g.range && !c.flags.disarmed) pref = Math.max(pref, g.range[1]);
  for (const r of c.flags.ranges ?? EMPTY) pref = Math.max(pref, r[1]);
  return pref;
}

function enterZone(state, c) {
  if (c.kind === "vehicle") return;
  // a burning zone hurts anyone entering it (ch.4 "Fire")
  for (const h of state.hazards) if (h.kind === "fire" && h.zones.has(c.zone)) fireAttack(state, c, h.intensity);
}

/* can c crash through barriers as part of a move? (ch.4 "Doors & Walls": on foot / by itself; a vehicle does not) */
const canCrash = (state, c) => state.options.breachWalls !== false && c.kind !== "vehicle" && !c.flags.vehicleRole && !c.flags.insideVehicle;

/* ch.4 "Doors & Walls": a locked door or a wall is breached by a STRENGTH roll, but only when half STRENGTH (rounded up) exceeds the barrier's Armor; it is part of the move (one quick action).
   Success: the barrier is broken for good and the move goes on. Failure: stop at the barrier and take damage equal to its Armor (reading: not reduced by armor, the armor rule is for external attacks). */
function breachBarrier(state, c, edge) {
  const armor = edge.armor ?? 0;
  const r = rollPool(state, c, c.attrs.strength, { kind: "other", attr: "strength", need: 1, value: 1 });
  c.stats.breaches = (c.stats.breaches ?? 0) + 1;
  if (r.sixes > 0) { edge.open = true; edge.locked = false; edge.breached = true; state.api.log(`${c.name} breaks through the barrier (Armor ${armor})`); return true; }
  if (armor > 0) applyHit(state, c, { amount: armor, kind: "breach", bypassArmor: true, from: null });
  state.api.log(`${c.name} fails to break the barrier (Armor ${armor}) and takes ${armor}`);
  return false;
}

function walk(state, c, zone, stop = 0, max = moveZones(c)) {
  let path = Z.route(state.map, c.zone, zone);
  if (!path && canCrash(state, c)) {                              // no way around: crash through (every barrier on the way must be breakable)
    const bp = Z.route(state.map, c.zone, zone, { breach: true });
    if (bp && Z.barriersOn(state.map, bp).every((e) => Z.canBreach(c.attrs.strength, e.armor ?? 0))) path = bp;
  }
  if (!path) return 0;
  const limit = Math.max(0, Math.min(max, path.length - 1 - stop));
  let steps = 0;
  for (let i = 1; i <= limit; i++) {
    const edge = Z.edgeBetween(state.map, path[i - 1], path[i]);
    if (!Z.passable(edge)) { if (!canCrash(state, c) || !Z.canBreach(c.attrs.strength, edge.armor ?? 0) || !breachBarrier(state, c, edge)) break; }
    steps = i;
  }
  if (steps <= 0) return 0;
  state.api.move(c, path[steps]);
  c.flags.movedThisRound = true;
  return steps;
}

/* the nearest goal (standing enemy, challenge zone) a character cannot reach on foot but could by breaching: { zone, via } or null. Used for the AI-visible "breach" offer */
function breachPlan(state, c) {
  if (!canCrash(state, c) || c.alt > Z.ALT.elevated) return null;
  const goals = new Set();
  for (const e of state.combatants) if (e.side !== c.side && standing(e) && !e.flags.insideVehicle && e.alt <= Z.ALT.elevated && e.zone !== c.zone) goals.add(e.zone);
  for (const ch of state.challenges) if (!ch.done && !ch.failed && !ch.hazardOnly && ch.side === c.side) for (const z of ch.zones ?? EMPTY) if (z !== c.zone) goals.add(z);
  let best = null;
  for (const z of goals) {
    if (Z.route(state.map, c.zone, z)) return null;                // something is reachable on foot: nothing to break
    const bp = Z.route(state.map, c.zone, z, { breach: true });
    if (!bp || !Z.barriersOn(state.map, bp).every((e) => Z.canBreach(c.attrs.strength, e.armor ?? 0))) continue;
    if (!best || bp.length < best.len) best = { zone: z, len: bp.length };
  }
  return best;
}

/* ------------------------------------------------------------------ attacks ------------------------------------------------------------------ */

const SLUG_STUNTS = ["double", "knockback", "stun", "bang", "trap", "disarm", "deadly"];
const SHOOT_STUNTS = ["double", "suppressed", "trick", "disarm", "deadly"];
const STUNT_LABEL = { double: "Double Damage", knockback: "Knockback", stun: "Stun", bang: "Bang Heads", trap: "Trap", disarm: "Disarm", deadly: "Deadly Hit", slam: "Slam", suppressed: "Suppressed", trick: "Trick Shot" };

const defaultDefense = (spec) => spec.defense ?? (spec.kind === "slugfest" || spec.kind === "grapple" ? "block" : spec.kind === "shooting" || spec.kind === "charge" ? "dodge"
  : spec.attr === "fighting" ? "block" : spec.attr === "agility" ? "dodge" : "none");           // ch.4 "Blocking" / "Dodging" / "Charge"

/* a full attack: defenses declared first (ch.4 "Interrupt Action"), roll + push, opposed comparison, stunts, damage, counterattack / dodge move.
   spec: { kind: "slugfest"|"shooting"|"charge"|"grapple"|"power", attr, dice, damage, sharp, bypassArmor, range:[min,max]|null, defense, stunts: null|[ids],
           helpers: [c], groupSize, wreck, area, fixedSixes, isCounter, noDefense, label, grappleAttack, hitStress, push, offer, remaining (charge movement left) } */
export function attackFlow(state, att, target, spec) {
  bindState(state, att); bindState(state, target);
  const api = state.api;
  if (!spec.kind || !spec.attr) spec = { ...spec, attr: spec.attr ?? "agility", kind: spec.kind ?? spec.attackKind ?? (spec.attr === "fighting" ? "slugfest" : "shooting") };
  if (spec.attackKind && !spec.defense && spec.kind === "power") spec = { ...spec, kind: spec.attackKind };
  const result = { kind: spec.kind, label: spec.label ?? spec.kind, attacker: att, target, hit: false, sixes: 0, defSixes: 0, net: 0, extra: 0, stunts: [], damage: 0,
    taken: 0, broken: false, blocked: false, dodged: false, counter: null, targets: [], spec };
  att.stats.attacks++;
  // ch.4 "Hostage Negotiation": attacking before the time limit (without surprise) kills the remaining hostages
  if (att.side === "friendly" && target.side === "enemy" && state.options.surprise?.side !== "enemy") for (const hc of state.challenges) if (hc.attackBeforeEndKillsHostages && !hc.done) failChallenge(state, hc, { kind: "hostages-die" });      // [gaps] every challenge
  const defType = spec.noDefense || spec.fixedSixes != null ? "none" : defaultDefense(spec);
  // ---- dice pool (ch.4 "Rolling Dice" Roll Modifiers, "Help From Others", "Minions", "Shooting" Range, "Slugfest" Unaware, "Wrecking a Zone")
  let bonus = spec.dice ?? 0;
  const shooting = !!spec.range && spec.range[1] > 0 || spec.kind === "shooting";
  if (shooting && spec.range && api.distance(att, target) < spec.range[0]) bonus -= 3;
  // ch.4 "Slugfest": Unaware Opponents (cannot block, +2 dice) is written under slugfest; charge and grapple are slugfest attacks. Shooting gets no bonus (the target just cannot dodge when unaware).
  const slugLike = spec.kind === "slugfest" || spec.kind === "grapple" || spec.kind === "charge" || (spec.kind === "power" && spec.attr === "fighting") || (!!spec.range && spec.range[1] === 0 && spec.kind !== "shooting");
  if (slugLike && (isRestrained(state, target) || att.flags.attacksUnaware)) bonus += 2;
  if (spec.helpers) bonus += Math.min(spec.helpers.reduce((s, h) => s + 1 + (h.flags.helpBonus ?? 0), 0), att.kind === "minions" ? 9 : 3);
  if (spec.groupSize > 1) bonus += Math.min(9, spec.groupSize - 1);
  if (spec.wreckBonus) bonus += spec.wreckBonus;
  {   // MOD-TALENTS: attackPenalty describes attacks AGAINST its owner (Size Alteration shrink: -n dice). Hook result wins over the plain flag (the model publishes both).
    const hp = hook(target, "attackPenalty", { kind: "attack", attr: spec.attr, attacker: att, attackerKind: spec.kind, spec }).filter((v) => typeof v === "number");
    bonus -= hp.length ? Math.max(...hp) : (target.flags.attackPenalty ?? 0);
  }
  if (spec.noMovement) att.flags.noMoveThisRound = true;                                       // [gaps] ch.4 "No Movement": no moving in the round the weapon is fired
  if (spec.mounted) spec.mounted.firedRound = state.round;                                      // [gaps] a mounted weapon fires once per round
  // [gaps] ch.4 "Full Auto": choose targets in the same zone, -1 die for each target beyond the first; then as for area effect (each target defends on its own, stunts only for the named target)
  let faTargets = null;
  if (spec.fullAuto && !spec.targets && !spec.area) { faTargets = fullAutoTargets(state, att, target, spec, att.attrs[spec.attr] + bonus); bonus -= faTargets.length - 1; }
  const pool = att.attrs[spec.attr] + bonus;
  // ---- area attacks hit everybody in the zone, each target dodges individually (ch.4 "Weapons" Area Effect)
  // [ad-control] spec.targets = explicit target list (several snares, multi-zone Earthquake): one roll, each target defends on its own, stunts only for the named target
  const targets = spec.targets ? (spec.targets.includes(target) ? spec.targets.slice() : [target, ...spec.targets]) : spec.area ? api.inZone(target.zone).filter((x) => x !== att) : faTargets ?? [target];
  if (spec.area && !targets.includes(target)) targets.unshift(target);
  const defs = targets.map((t) => declareDefense(state, att, t, spec, defType, pool));
  const red = defs.find((d) => d && d.redirect);
  if (red && !spec.noRedirect) { att.stats.attacks--; return attackFlow(state, att, red.redirect, { ...spec, noRedirect: true }); }
  const pd = defs[targets.indexOf(target)];
  if (pd?.cancel) result.cancelled = true;            // MOD-TALENTS: attack forfeited / auto-miss by an interrupt (Camouflage, Invisibility, Intangibility, Untouchable Speed ...)
  for (let i = 0; i < defs.length; i++) if (defs[i]?.cancel && defs[i].type === "auto") { /* auto-miss */ }
  let r;
  if (spec.fixedSixes != null) r = { sixes: spec.fixedSixes, dice: [], ones: 0, stress: 0, pushed: 0 };                    // counterattack: auto-hit, ch.4 "Blocking"
  else r = rollPool(state, att, pool, { kind: "attack", attr: spec.attr, push: spec.push ?? "auto", target, offer: spec.offer, attackerKind: spec.kind,
    need: (pd?.sixes ?? 0) + 1, defSixes: pd?.sixes ?? 0, spec, value: spec.value });
  result.sixes = r.sixes; result.pool = r.dice.length; result.pushed = r.pushed ?? 0;
  result.defSixes = pd?.sixes ?? 0;
  let primaryHit = false;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i], d = defs[i];
    const net = r.sixes - (d?.sixes ?? 0);
    if (d?.cancel) continue;
    if (t === target) {
      result.net = net;
      if (d) {
        if (d.type === "block") { result.blocked = d.sixes >= 1; t.stats.blocks++; }
        if (d.type === "dodge") { result.dodged = d.sixes >= 1; t.stats.dodges++; }
      }
    }
    if (net <= 0) {
      if (d && d.sixes > r.sixes) {
        if (d.type === "block" && spec.kind !== "charge" && !spec.noCounter && standing(t) && !att.flags.pseudo && (spec.kind !== "shooting" || d.counterattack)) {      // [ad-control] spec.noCounter: Plant Control cannot trigger a counterattack.       // MOD-TALENTS: a blocked shot is only countered with Deflection (defense.counterattack)
          // ch.4 "Counterattack": blocker has MORE sixes -> normal slugfest hitting automatically with the surplus sixes, cannot be blocked, extra sixes = stunts
          result.counter = { by: t.id, surplus: d.sixes - r.sixes };
          if (t === target) attackFlow(state, t, att, counterSpec(t, att, d.sixes - r.sixes));
        } else if (d.type === "dodge" && standing(t)) {
          // ch.4 "Dodge Move": one zone per surplus six
          const dest = policyOf(state, t).dodgeMove(state, t, d.sixes - r.sixes, att);
          if (dest != null && dest !== t.zone) api.move(t, dest);
        }
      }
      continue;
    }
    // ---- a hit
    if (t === target) { primaryHit = true; result.hit = true; att.stats.hits++; }
    const extra = t === target ? net - 1 : 0;
    resolveHit(state, att, t, spec, extra, result, d);
  }
  result.damage = result.taken;
  hook(att, "onAttackResolved", result, state);
  if (target !== att) hook(target, "onAttackResolved", result, state);
  if (state.options.log) api.log(`${att.name} ${spec.label ?? spec.kind} -> ${target.name}: ${r.sixes}x6 vs ${result.defSixes}${result.hit ? ` HIT ${result.taken}${result.stunts.length ? " +" + result.stunts.join(",") : ""}` : " miss"}`);
  return result;
}

/* ch.4 "Full Auto": the shooter picks targets in the target's zone, -1 die per target beyond the first. Default pick: the k targets that maximise the expected Damage
   (k hit chances at pool - (k - 1) dice); a policy may override with fullAutoTargets(state, att, target, candidates, spec, pool) -> [targets] (the named target stays first). */
function fullAutoTargets(state, att, target, spec, pool) {
  const rg = spec.range ?? [0, 99];
  const cands = state.combatants.filter((x) => x !== target && x !== att && x.zone === target.zone && x.alt === target.alt && x.side !== att.side && standing(x) && !x.flags.insideVehicle
    && Z.canShoot(state.map, att, x, rg[0], rg[1]).ok && (!spec.only || weaponMayTarget({ only: spec.only }, x, Z.ALT)));
  if (!cands.length) return [target];
  const pol = policyOf(state, att);
  if (typeof pol.fullAutoTargets === "function") { const r = pol.fullAutoTargets(state, att, target, cands, spec, pool); if (Array.isArray(r)) return r[0] === target ? r : [target, ...r.filter((x) => x !== target)]; }
  const dmg = spec.damage ?? 0;
  const net = (x) => Math.max(0, dmg - (spec.bypassArmor ? 0 : armorOf(x)));
  cands.sort((a, b) => net(b) - net(a));
  let bestK = 1, bestV = -1;
  for (let k = 1; k <= cands.length + 1; k++) {
    const chosen = [target, ...cands.slice(0, k - 1)];
    const v = pHit(pool - (k - 1)) * chosen.reduce((s, x) => s + net(x), 0);
    if (v > bestV + 1e-9) { bestV = v; bestK = k; }
  }
  return [target, ...cands.slice(0, bestK - 1)];
}

function counterSpec(blocker, victim, surplus) {
  const w = bestMeleeWeapon(blocker);
  return { kind: "slugfest", attr: "fighting", damage: w ? w.damage : slugfestDamage(blocker), sharp: !!w?.sharp, fixedSixes: surplus, isCounter: true, noDefense: true, label: "counterattack" };
}
function bestMeleeWeapon(c) {
  if (c.flags.disarmed) return null;
  let best = null;
  for (const g of weaponsOf(c)) if (isMelee(g) && (g.damage ?? 0) > Math.max(best?.damage ?? 0, slugfestDamage(c))) best = g;
  return best;
}

/* the defender declares block / dodge / model interrupt before the attacker rolls (ch.4 "Interrupt Action", "Blocking", "Dodging") */
function declareDefense(state, att, t, spec, defType, attPool) {
  if (spec.fixedSixes != null || spec.noDefense) return null;
  if (t.kind === "challenge" || !standing(t)) return null;
  const cands = [];
  const aware = !t.flags.unaware && !att.flags.attacksUnaware;     // MOD-TALENTS: an attacker the target cannot perceive (Invisibility) -> no block / dodge (ch.4 "Unaware Opponents")
  if (t.kind === "vehicle") {
    // [gaps] a vehicle cannot block; its pilot can dodge for it (quick action of the pilot, AGILITY + the vehicle's Maneuverability)
    const pilot = state.byId.get(t.flags.vehicle?.pilotId);
    if (defType === "dodge" && pilot && VH.operable(t) && canInterrupt(pilot)) cands.push({ type: "dodge", attr: "agility", cost: "quick", owner: pilot, roller: pilot, bonus: VH.maneuverBonus(t) });
  } else if (canInterrupt(t)) {
    if (defType === "block" && aware && !isRestrained(state, t)) cands.push({ type: "block", attr: "fighting", cost: "quick" });
    if (defType === "dodge" && aware) cands.push({ type: "dodge", attr: "agility", cost: "quick" });
  }
  const event = { type: "attacked", attacker: att, target: t, kind: spec.kind, spec, defense: defType, pool: attPool, damage: spec.damage, power: spec.power ?? null, level: spec.level ?? null, isPower: !!spec.power };   // [ad-control] power/level for Nullification
  // models of the target and of its allies may offer interrupts (events carry `target`; allies protect another combatant)
  for (const who of [t, ...state.combatants.filter((x) => x !== t && x.side === t.side && standing(x) && x !== att)]) {
    if (hasStatus(who, "stunned") || !standing(who)) continue;
    for (const list of hook(who, "interrupts", state, event)) for (const o of list ?? EMPTY) {
      if (o.auto) { o.run(state, who, att, state.api); continue; }                          // MOD-TALENTS: passive interrupts (Camouflage / Invisibility spotting roll) run at once and may set event.cancel
      if (canPay(who, o.cost ?? "quick") && !(o.stress > 0 && !o.stressPaid && who.stressedOut)) cands.push({ type: "offer", offer: o, cost: o.cost ?? "quick", owner: who });
    }
  }
  if (event.cancel || event.forfeit || event.autoMiss) return { type: "auto", sixes: 99, cancel: true };      // e.g. Untouchable Speed, Quick Teleport
  if (!cands.length) return null;
  const choice = policyOf(state, t).interrupt(state, t, event, cands);
  if (!choice) return null;
  const owner = choice.owner ?? t;
  const snap = { full: owner.turn.full, quick: owner.turn.quick, spentQuick: owner.turn.spentQuick };
  pay(owner, choice.cost);
  if (choice.type === "offer" && choice.offer.stress > 0 && !choice.offer.stressPaid) addStress(state, owner, choice.offer.stress);   // [ad-control] interrupt offers paid their stress nowhere
  if (choice.type === "offer") {
    const rr = choice.offer.run(state, owner, att, state.api) ?? {};
    if (!standing(att)) return { type: "auto", sixes: 99, cancel: true };                  // MOD-TALENTS: Sudden Strike / Quick Blast put the attacker down first
    if (rr.redirect) return { type: "offer", sixes: 0, redirect: rr.redirect };           // the attack hits somebody else
    if (rr.block && !rr.defense) rr.defense = { type: "block", attr: rr.block.attr };
    if (rr.defense) {
      const df = rr.defense;
      if (df.free) Object.assign(owner.turn, snap);                                         // does not spend the quick action
      const attr = df.attr ?? (df.type === "block" ? "fighting" : "agility");
      const roller = df.for ?? owner;                                                       // MOD-TALENTS: Warning Call - the warned ally rolls (the warner only paid the quick action)
      const rd = rollPool(state, roller, roller.attrs[attr] + (df.bonus ?? 0), { kind: df.type ?? "dodge", attr, push: "never", defend: true, target: att });
      return { type: df.type ?? "dodge", sixes: rd.sixes, byAlly: owner !== t, counterattack: !!df.counterattack };
    }
    if (choice.offer.kind === "defend" && rr.defenseSixes === undefined && !rr.cancel && !rr.autoMiss && !rr.negate) {          // a defend offer is the defence roll (e.g. Blocking Item)
      const attr = choice.offer.attr ?? (defType === "block" ? "fighting" : "agility");
      const rd = rollPool(state, owner, owner.attrs[attr] + (choice.offer.dice ?? 0), { kind: defType === "block" ? "block" : "dodge", attr, push: "never", defend: true, target: att });
      return { type: defType === "block" ? "block" : "dodge", sixes: rd.sixes };
    }
    return { type: "offer", sixes: (rr.defenseSixes ?? 0), cancel: !!(rr.cancel || rr.autoMiss || rr.negate) };
  }
  const attr = choice.attr;
  const roller = choice.roller ?? t;                                                      // [gaps] a vehicle is defended by its pilot
  const rd = rollPool(state, roller, roller.attrs[attr] + (choice.bonus ?? 0) + (t.kind === "minions" && state.options.minionDefenseHelp ? Math.min(9, t.health.value - 1) : 0),
    { kind: choice.type, attr, push: "never", defend: true, target: att });
  return { type: choice.type, sixes: rd.sixes };
}

/* stunts for one target (ch.4 "Slugfest Stunts", "Shooting Stunts", "Charge", "Grapple", "Huge Creatures") */
function stuntOptions(state, att, t, spec) {
  let list;
  if (spec.stunts) list = spec.stunts;
  else if (spec.kind === "charge") list = ["double", "slam"];
  else if (spec.grappleAttack) list = ["double"];
  else if (spec.kind === "grapple") list = [];
  else if (spec.kind === "shooting") list = SHOOT_STUNTS;
  else if (spec.kind === "slugfest") list = SLUG_STUNTS;
  else list = spec.attr === "fighting" ? SLUG_STUNTS : SHOOT_STUNTS;      // powers: stunts follow the attribute used
  const out = [];
  for (const id of list) {
    if (stuntImmune(t, id)) continue;
    if (id === "deadly" && !spec.sharp) continue;
    if (id === "slam" && !(spec.remaining > 0)) continue;
    if (id === "bang" && !others(state, att, t).length) continue;
    if (id === "trick" && !others(state, att, t).length) continue;
    if (id === "trap" && state.map.zones.get(t.zone)?.terrain === "empty") continue;
    if (id === "disarm" && !(weaponsOf(t).length && !t.flags.disarmed)) continue;
    out.push({ id, label: STUNT_LABEL[id] });
  }
  {
    for (const lst of hook(att, "stuntBonus", { kind: "attack", attr: spec.attr, target: t, spec, attackerKind: spec.kind, attackKind: spec.kind })) for (const s of lst ?? EMPTY) out.push({ id: s.id, label: s.label, custom: s });
  }
  return out;
}
/* ch.4 "Huge Creatures": Knockback, Stun, Slam, Suppressed and Deadly Hit cannot be used against them (plus flags.immuneStunts): checked for EVERY target of a stunt */
const HUGE_IMMUNE = new Set(["knockback", "stun", "slam", "suppressed", "deadly"]);
/* flags.hugeLike (Size Alteration, grown): reaches elevated targets in slugfest and cannot be grappled; its stunt immunities (Knockback, Slam) are listed in flags.immuneStunts by the model */
const bigAttacker = (c) => !!(c.huge || c.flags.hugeLike);
const stuntImmune = (t, id) => !!(t.flags.immuneStunts?.includes(id) || (t.huge && HUGE_IMMUNE.has(id)));
const others = (state, att, t) => state.combatants.filter((x) => x !== t && x !== att && x.zone === t.zone && standing(x) && x.side !== att.side && !x.flags.insideVehicle && x.kind !== "vehicle");   // Bang Heads / Trick Shot: additional opponent in the zone

function resolveHit(state, att, t, spec, extra, result, def) {
  const api = state.api;
  let chosen = [];
  const options = stuntOptions(state, att, t, spec);        // MOD-TALENTS: also needed when no extra six was rolled (zero-cost model stunts such as Piercing Strike)
  if (extra > 0) {
    if (options.length) {
      const picks = policyOf(state, att).stunts(state, att, t, extra, options, spec) ?? EMPTY;
      const used = new Set(); let spent = 0, hasDeadly = false, hasKB = false, hasBang = false;
      for (const id of picks) {
        if (spent >= extra) break;
        const opt = options.find((o) => o.id === id); if (!opt) continue;
        const repeat = id === "bang" || id === "trick";
        if (used.has(id) && !repeat) continue;                                                 // each stunt once per target
        if (id === "deadly" && (hasKB || hasBang)) continue;                                   // ch.4 Deadly Hit exclusions
        if ((id === "knockback" || id === "bang") && hasDeadly) continue;
        if (repeat && chosen.filter((x) => x === id).length >= others(state, att, t).length) continue;
        used.add(id); chosen.push(id); spent++;
        if (id === "deadly") hasDeadly = true; if (id === "knockback") hasKB = true; if (id === "bang") hasBang = true;
      }
    }
  }
  for (const o of options) if (o.custom && o.custom.cost === 0 && !chosen.includes(o.id) && typeof o.custom.auto === "function" && o.custom.auto(state, att, t, spec)) chosen.push(o.id);   // MOD-TALENTS: zero-cost stunts decide themselves
  result.extra = extra; result.stunts.push(...chosen);
  const base = spec.damage ?? 0;
  const has = (id) => chosen.includes(id);
  const mult = has("double") ? 2 : 1;
  const bonusDmg = typeof spec.bonusAtHit === "function" ? (spec.bonusAtHit(state, att, t) || 0) : 0;   // [ad-control] e.g. Discharge: +damage after Double Damage, stress paid by the callback
  // MOD-TALENTS: model stunts (stuntBonus hook) change the hit BEFORE it lands: apply(state, ar, api) with ar.hit = { amount, bypassArmor, armorHalve, element ... } (Find Weakness, Piercing Strike); Tactical Support etc. ignore it
  let hitSpec = spec, hitAmount = base * mult + bonusDmg;
  const customs = chosen.map((id) => (STUNT_LABEL[id] ? null : options.find((o) => o.id === id && o.custom)?.custom)).filter(Boolean);
  if (customs.length) {
    const ar = { attacker: att, target: t, kind: spec.kind, sixes: result.sixes, extras: extra, stunts: chosen, result, spec, hit: { amount: hitAmount, kind: spec.kind, sharp: !!spec.sharp, bypassArmor: !!spec.bypassArmor, armorHalve: !!spec.armorHalve, element: spec.element, from: att } };
    for (const cu of customs) cu.apply?.(state, ar, api);
    hitAmount = ar.hit.amount; hitSpec = { ...spec, bypassArmor: ar.hit.bypassArmor, armorHalve: ar.hit.armorHalve };
  }
  const h = applyOne(state, att, t, hitSpec, hitAmount, has("deadly"), chosen, result);
  result.taken += h.taken; result.broken = result.broken || h.broken;
  // Bang Heads: ceil(STR/2) to an additional opponent per choice; Trick Shot: base damage; further stunts apply to each target separately
  const extras = others(state, att, t);
  const rest = chosen.filter((x) => x !== "bang" && x !== "trick");      // Deadly Hit cannot be combined with Bang Heads, so it only reaches extra targets through Trick Shot
  let k = 0;
  for (const id of chosen) {
    if (id !== "bang" && id !== "trick") continue;
    const o = extras[k++]; if (!o || !standing(o)) continue;
    const dmg = id === "bang" ? Math.ceil(att.attrs.strength / 2) : base;
    const restO = rest.filter((x) => !stuntImmune(o, x));            // huge / immune extra targets ignore Stun, Suppressed, Knockback, Deadly Hit ...
    const hh = applyOne(state, att, o, spec, dmg * mult, id === "trick" && restO.includes("deadly"), restO, result);
    result.targets.push({ id: o.id, taken: hh.taken, broken: hh.broken, via: id });
    result.taken += hh.taken;
  }
  for (const cu of customs) cu.after?.(state, result, api);
  if (spec.kind === "charge" && has("slam") && spec.remaining > 0) slam(state, att, t, spec);
  if (spec.kind === "grapple" && !spec.grappleAttack) {
    // ch.4 "Grapple": on a successful attack the opponent cannot move or attack (except to break free); no weapon, no damage on the grab itself
    if (!t.huge && !t.flags.hugeLike) {
      state.api.addStatus(t, { id: "grappled", data: { by: att.id } });
      state.api.addStatus(att, { id: "grappling", data: { target: t.id } });
      att.flags.grapplingId = t.id;
    }
  }
}

function applyOne(state, att, t, spec, amount, deadly, chosen, result) {
  const api = state.api;
  if (spec.kind === "grapple" && !spec.grappleAttack) return { taken: 0, broken: false };       // the grab itself does no damage
  // [ad-control] spec.noDamage = effect-only attack (Stun, Snare, Light Control...), spec.onHit(state, att, t, {amount, h, chosen, spec, result}) runs for every target that is hit,
  // spec.armorHalve / spec.element are passed to the hit (Strike armor reduction, Immunity)
  const h = spec.noDamage ? { taken: 0, broken: false, armor: 0, amount } : api.hit(t, { amount, kind: spec.kind, sharp: !!spec.sharp, bypassArmor: !!spec.bypassArmor, armorHalve: !!spec.armorHalve, element: spec.element, from: att, deadly, stress: spec.hitStress ?? 0, ram: !!spec.ram });
  result.targets.push({ id: t.id, taken: h.taken, broken: h.broken });
  if (typeof spec.onHit === "function") spec.onHit(state, att, t, { amount, h, chosen, spec, result });
  if (h.taken > 0 && standing(t)) {
    if (chosen.includes("stun") || chosen.includes("suppressed")) {
      // ch.4 "Stun" / "Suppressed": immediate PRESENCE roll (no action) or miss the next turn and cannot interrupt
      const rr = rollPool(state, t, t.attrs.presence, { kind: "resist", attr: "presence", push: "never", passive: true, target: att });
      if (rr.sixes === 0) api.addStatus(t, { id: "stunned", data: { by: att.id } });
    }
  }
  if (chosen.includes("trap")) api.addStatus(t, { id: "trapped", data: { by: att.id } });      // ch.4 "Trap"
  if (chosen.includes("disarm") && weaponsOf(t).length) t.flags.disarmed = true;               // ch.4 "Disarm"
  if (chosen.includes("knockback") && standing(t) !== undefined && !t.huge) knockbackTarget(state, att, t, Math.ceil(att.attrs.strength / 2), Math.ceil(att.attrs.strength / 2));
  return h;
}

/* ch.4 "Knockback": target flies `zones` away from the attacker, hits barriers for damage equal to the distance (armor reduces it),
   continues if the barrier Armor is lower than that damage, damage -1 at each barrier after the first. (zones.mjs knockback() reduces by the barrier, the
   book's example reduces by the target's armor; this version follows the example.) */
function knockbackTarget(state, att, t, zones, dmgStart, originZone = null) {
  const map = state.map;
  let zone = t.zone, prev = null, dmg = dmgStart, barriers = 0;
  const startZone = originZone ?? att.zone;      // "away from": the attacker's zone, for a Slam the zone the charge started in (the direction of travel)
  const distFrom = (z) => { const rt = Z.route(map, z, startZone, { breach: true }); return rt ? rt.length - 1 : 0; };
  for (let i = 0; i < zones; i++) {
    let best = null, bestD = distFrom(zone);
    for (const { to, edge } of map.adj.get(zone)) {
      if (to === prev) continue;
      const dd = distFrom(to);
      if (dd > bestD) { best = { to, edge }; bestD = dd; }
    }
    if (!best) break;
    const edge = best.edge;
    const barrier = !edge.open || edge.armor > 0;
    if (barrier) {
      const cur = Math.max(0, dmg - (barriers > 0 ? 1 : 0));
      if (barriers > 0) dmg = cur;
      barriers++;
      state.api.hit(t, { amount: cur, kind: "knockback", from: att });
      if ((edge.armor ?? 0) >= cur) break;                       // stopped by the barrier
    }
    prev = zone; zone = best.to;
  }
  if (zone !== t.zone) {
    const fromAlt = t.alt;
    t.zone = zone;
    if (!HZ.canFly(t)) { t.alt = 0; if (fromAlt > Z.ALT.ground) HZ.fall(state, t, fromAlt, {}); }       // [gaps] ch.4 "Falling": knocked off a rooftop / out of the air = falling damage (D6 elevated, 2D6 sky high, AGILITY roll)
  }
  return zone;
}

/* ch.4 "Slam": extra six + movement left -> push the target along while moving; barrier damage ceil(STR/2) */
function slam(state, att, t, spec) {
  const n = spec.remaining;
  const dest = knockbackTarget(state, att, t, n, Math.ceil(att.attrs.strength / 2), spec.chargeFrom ?? null);      // pushed along the charge's direction of travel, not back toward the charger
  if (dest !== att.zone) state.api.move(att, dest);                                                          // the attacker keeps moving behind the target until the move ends
}

/* ---------- blasts (ch.4 "Explosions": Placed Explosives) */
function resolveBlast(state, from, rating, zones, opts = {}) {
  const api = state.api;
  const dmg = opts.damage ?? Math.ceil(rating / 2);
  const r = rollPool(state, from, rating, { kind: "other", push: "never", passive: true });
  if (r.sixes < 1) return { hit: false, targets: [] };
  const zset = new Set(zones);
  const tg = state.combatants.filter((x) => zset.has(x.zone) && standing(x) && !x.flags.insideVehicle);      // the crew of an intact vehicle is inside it (like area attacks, only the vehicle is hit)
  const doubled = new Set();
  // extra sixes are spread randomly among the targets, never more than one per target (ch.4 "Placed Explosives")
  const pool = tg.slice();
  for (let k = 0; k < r.sixes - 1 && pool.length; k++) { const i = Math.floor(state.rng() * pool.length); doubled.add(pool[i]); pool.splice(i, 1); }
  const out = [];
  for (const t of tg) {
    let dodgeSixes = 0;
    if (opts.dodgeable !== false && canInterrupt(t) && !t.flags.unaware) {
      const ev = { type: "attacked", attacker: from, target: t, kind: "shooting", defense: "dodge", pool: rating, damage: dmg };
      const choice = policyOf(state, t).interrupt(state, t, ev, [{ type: "dodge", attr: "agility", cost: "quick" }]);
      if (choice) { pay(t, "quick"); dodgeSixes = rollPool(state, t, t.attrs.agility, { kind: "dodge", attr: "agility", push: "never", defend: true }).sixes; }
    }
    if (r.sixes - dodgeSixes < 1) { out.push({ id: t.id, taken: 0, dodged: true }); continue; }
    const h = api.hit(t, { amount: dmg * (doubled.has(t) ? 2 : 1), kind: "blast", from });
    out.push({ id: t.id, taken: h.taken, broken: h.broken });
  }
  return { hit: true, targets: out, sixes: r.sixes };
}

/* ---------- fire (ch.4 "Fire") */
function fireAttack(state, c, intensity) {
  if (!standing(c) || hazardImmune(c, "fire")) return;
  c.flags.fireRound = state.round;                                    // one fire attack per character per round start (see runRound: burning)
  const r = diceRoll(state.rng, safePool(state, c, intensity, "fire intensity"));
  let burned = false;
  if (r.sixes > 0) {
    const h = state.api.hit(c, { amount: 2 * r.sixes, kind: "fire" });
    if (h.taken > 0) { burned = true; state.api.addStatus(c, { id: "burning", data: { intensity } }); }
  }
  return burned;
}

/* ------------------------------------------------------------------ offers ------------------------------------------------------------------ */

const mkOffer = (o) => ({ cost: "full", extraAction: false, stress: 0, dice: 0, range: null, targets: "enemy", ...o });

function attackOffer(state, c, id, label, spec, extra = {}) {
  const alsoQuick = spec.kind === "charge";
  return mkOffer({ id, label, cost: "full", alsoQuick, kind: "attack", attr: spec.attr, dice: spec.dice ?? 0, spec, builtin: true, ...extra,
    run: (st, who, t) => runAttackSpec(st, who, t, spec, alsoQuick) });
}

/* run a builtin attack: minions in groups of ten (ch.4 "Minions"), helpers, charge movement, area, wreck */
function runAttackSpec(state, c, t, spec, alsoQuick) {
  const api = state.api;
  if (c.kind === "minions" && state.options.minionsAttackTogether) {
    const members = c.health.value;
    let res = null, left = members;
    while (left > 0 && standing(c)) {
      const size = Math.min(10, left); left -= size;
      let tgt = t;
      if (!standing(tgt)) { tgt = api.enemiesOf(c).find((e) => canTarget(state, c, spec, e)); if (!tgt) break; }
      res = singleAttack(state, c, tgt, { ...spec, groupSize: size });
    }
    return res;
  }
  return singleAttack(state, c, t, spec);
}

function singleAttack(state, c, t, spec) {
  const api = state.api;
  let s = spec;
  if (s.kind === "charge") {
    const d = api.distance(c, t);
    const mv = moveZones(c);
    const from = c.zone;
    walk(state, c, t.zone, 0, d);                                    // movement stops at the point of attack (ch.4 "Charge")
    s = { ...s, remaining: Math.max(0, mv - d), chargeFrom: from };
  }
  if (s.wreck) {
    const w = Z.wreck(state.map, c.zone, c.attrs.strength);          // ch.4 "Wrecking a Zone": bonus dice, once per zone
    if (w.ok) { s = { ...s, wreckBonus: w.bonus }; if (state.map.zones.get(c.zone)?.terrain === "building") HZ.leveled(state, c.zone); }      // [gaps] a leveled building: everybody on the roof falls
  }
  if (!s.helpers && c.kind !== "minions") {
    const hs = chooseHelpers(state, c, t, s);
    if (hs.length) s = { ...s, helpers: hs };
  }
  if (s.singleUseGear) s.singleUseGear.used = true;
  return attackFlow(state, c, t, s);
}

/* ch.4 "Help From Others": up to three allies, each gives +1 die and spends THEIR full action on this turn */
function chooseHelpers(state, c, t, spec) {
  const cands = state.api.alliesOf(c).filter((a) => a.kind !== "minions" && a.turn.full > 0 && !hasStatus(a, "stunned") && !hasStatus(a, "grappled") &&
    a.zone === c.zone);
  if (!cands.length) return EMPTY;
  const chosen = policyOf(state, c).helpers(state, c, spec, cands, t) ?? EMPTY;
  for (const a of chosen) { a.turn.full--; a.flags.helped = state.round; }
  return chosen;
}

function canTarget(state, c, spec, t) {
  const m = state.map;
  if (spec.only && !weaponMayTarget({ only: spec.only }, t, Z.ALT)) return false;      // [gaps] "ground / aerial / space targets only" weapons
  if (spec.kind === "slugfest" || spec.kind === "grapple" || (spec.range && spec.range[1] === 0 && spec.kind !== "shooting")) {
    if (Z.canSlugfest(m, c, t, { aHuge: bigAttacker(c) })) return true;
    if (c.flags.slugfestReach && c.alt === t.alt && Z.distance(m, c, t) <= c.flags.slugfestReach) return true;
    return !!spec.wreck && Z.distance(m, c, t) <= 1 && c.alt === t.alt;                   // wrecking: range 1
  }
  if (spec.kind === "charge") {
    const d = Z.distance(m, c, t);
    return d >= 1 && d <= moveZones(c) && !!Z.route(m, c.zone, t.zone) && (c.flags.chargeElevated || Z.canSlugfest(m, { zone: t.zone, alt: c.alt }, t, { aHuge: bigAttacker(c) }));
  }
  const rg = spec.range ?? [0, 0];
  return Z.canShoot(m, c, t, rg[0], rg[1]).ok;
}

/* ---- [gaps] vehicle crew offers, Fastball Special, carrying, stabilising */
const MELEE_ID = (o) => o.id === "slugfest" || o.id === "wreck" || o.id === "charge" || o.id === "grapple" || o.id === "grapple-attack" || (typeof o.id === "string" && o.id.startsWith("weapon:"))
  || (o.kind === "attack" && o.range && o.range[1] === 0 && o.attr === "fighting");

function extraOffers(state, c, out, all) {
  if (c.kind === "vehicle") return out;
  const keep = (o) => { if (all || (canPay(c, o.cost, o.alsoQuick))) out.push(o); };
  const role = c.flags.vehicleRole;
  // ---- vehicles (ch.4 "Vehicles in Combat"): the pilot drives (quick, Speed zones), fires mounted weapons (full action), rams; passengers shoot
  if (role) {
    const v = VH.vehicleOf(state, c);
    out = out.filter((o) => !MELEE_ID(o) && !(o.kind === "move" && o.id !== "move") && !(o.id === "move" && (role !== "pilot" || !VH.operable(v))));
    if (v && !v.broken) {
      const vi = v.flags.vehicle;
      for (const g0 of VH.mountedWeapons(v)) {
        const g = completeWeapon(g0), tr = weaponTraits(g);
        if (!g.range || tr.strategic || tr.smoke || g0.firedRound === state.round) continue;
        const ss = { kind: "shooting", attr: "agility", dice: g.bonus ?? 0, damage: g.damage, sharp: !!g.sharp, range: g.range, area: tr.areaEffect, fullAuto: tr.fullAuto, only: tr.only, singleUseGear: tr.singleUse ? g0 : null,
          label: g0.name, mounted: g0, onHit: tr.fire ? ignite(tr.fire) : undefined };
        keep(attackOffer(state, c, `vweapon:${g0.name}`, g0.name, ss, { range: g.range, valid: (t) => canTarget(state, c, ss, t) }));
      }
      if (role === "pilot" && VH.operable(v)) {
        const rs = { kind: "slugfest", attr: "agility", dice: VH.maneuverBonus(v), damage: VH.ramDamage(vi.durability ?? v.health.max), label: "ram", ram: true };
        keep(attackOffer(state, c, "ram", "ram", rs, { range: [0, 0], valid: (t) => t !== v && canTarget(state, c, rs, t) && (t.kind !== "vehicle" || v.health.max >= t.health.max) }));
      }
      if (!(v.alt > Z.ALT.ground && v.alt < Z.ALT.orbit)) keep(mkOffer({ id: "disembark", label: "leave the vehicle", cost: "quick", kind: "utility", targets: "self", builtin: true, score: () => -1, run: (st, who) => { VH.disembark(st, who); return { left: true }; } }));
    }
  } else if (state.combatants.some((x) => x.kind === "vehicle")) {
    for (const v of state.combatants) {
      if (v.kind !== "vehicle" || v.side !== c.side || !VH.operable(v) || v.zone !== c.zone || v.alt !== c.alt) continue;
      const vi = v.flags.vehicle;
      const seat = !vi.pilotId ? "pilot" : (vi.passengerIds.length < (vi.passengers ?? 0) ? "passenger" : null);
      if (!seat || (seat === "pilot" && c.kind === "minions")) continue;
      keep(mkOffer({ id: `board:${v.id}`, label: `board ${v.name} as ${seat}`, cost: "quick", kind: "utility", targets: "self", builtin: true, score: () => -1, run: (st, who) => ({ boarded: VH.board(st, v, who, seat) }) }));
    }
  }
  // ---- Fastball Special (ch.4 "Movement"): a full action, throw a friendly character of lower STRENGTH STR-difference zones; can end elevated and be part of a charge
  if (!role && !hasStatus(c, "grappled") && !hasStatus(c, "grappling") && !hasStatus(c, "trapped") && !c.flags.disarmed && !c.flags.noThrow) {
    const okAlly = (t) => t !== c && t.side === c.side && standing(t) && t.kind !== "minions" && t.kind !== "vehicle" && !t.huge && c.attrs.strength - t.attrs.strength > 0 && t.zone === c.zone && t.alt === c.alt
      && !hasStatus(t, "grappled") && !hasStatus(t, "trapped") && !t.flags.insideVehicle;
    if (state.combatants.some(okAlly)) keep(mkOffer({ id: "fastball", label: "Fastball Special (throw ally)", cost: "full", kind: "utility", attr: "strength", targets: "ally", builtin: true, valid: okAlly,
      score: (st, who, t) => fastballScore(st, who, t, false), run: (st, who, t) => fastballRun(st, who, t, false) }));
    if (state.combatants.some(okAlly)) keep(mkOffer({ id: "fastball-charge", label: "Fastball Special + charge", cost: "full", kind: "utility", attr: "strength", targets: "ally", builtin: true,
      valid: (t) => okAlly(t) && t.turn.full > 0 && t.turn.quick > 0 && !hasStatus(t, "stunned") && !t.flags.disarmed,
      score: (st, who, t) => fastballScore(st, who, t, true), run: (st, who, t) => fastballRun(st, who, t, true) }));
  }
  // ---- carrying others (ch.4 "Movement"): a flier carries one character who starts and ends the move in its zone; airborne afterwards = nobody attacks, blocks or dodges until landed
  if (!role && HZ.canFly(c) && !hasStatus(c, "grappling") && !hasStatus(c, "grappled") && !hasStatus(c, "trapped")) {
    const mz = moveZones(c);
    const rider = () => state.api.alliesOf(c, { all: true }).find((a) => !a.dead && a.zone === c.zone && a.kind !== "minions" && a.kind !== "vehicle" && !a.huge && a.alt === c.alt && !a.flags.insideVehicle && (a.broken || a.flags.carryMe));
    if (rider() && (all || hasQuick(c))) keep(mkOffer({ id: "carry", label: "carry an ally", cost: "quick", kind: "move", targets: "zone", builtin: true, score: () => -1,
      run: (st, who, zone) => carryRun(st, who, zone, rider(), mz) }));
  }
  // ---- Stabilising (ch.4 "Stabilizing")
  if (!c.broken && state.options.stabilize && state.combatants.some((x) => x.crits.length && x !== c && dyingCrits(x).length)) {
    keep(mkOffer({ id: "stabilize", label: "stabilise a dying ally", cost: "full", kind: "heal", attr: "reason", targets: "any", builtin: true, brokenTargets: true,
      valid: (t) => canStabilize(state, c, t), score: () => 5, run: (st, who, t) => stabilizeAction(st, who, t) }));
  }
  return out;
}

const ignite = (intensity) => (state, att, t) => {                 // Flamethrower: "triggers Intensity 9 fire" in the target zone (once per zone)
  const z = t.zone;
  if (state.hazards.some((h) => h.kind === "fire" && h.zones.has(z))) return;
  state.api.addHazard({ kind: "fire", intensity, zones: [z], spread: "d6" });
};

function fastballTargetEnemy(state, c, t, n) {
  let best = null;
  for (const e of state.combatants) {
    if (e.side === c.side || !standing(e) || e.flags.insideVehicle) continue;
    const d = Z.distance(state.map, t, e);
    if (!(d >= 0 && d <= n)) continue;
    const score = 100 - e.health.value - d;
    if (!best || score > best.v) best = { e, d, v: score };
  }
  return best;
}
function fastballScore(state, c, t, charge) {
  const n = c.attrs.strength - t.attrs.strength;
  const b = fastballTargetEnemy(state, c, t, n);
  if (!b) return -1;
  const own = moveZones(t);
  if (b.d <= own) return -1;                                  // only when the ally could not get there on its own
  const ev = pHit(t.attrs[charge ? "strength" : "fighting"]) * Math.max(0, slugfestDamage(t) - armorOf(b.e));      // the ally's expected hit once it is there
  return charge ? ev : 0.4 * ev;
}
function fastballRun(state, c, t, charge) {
  const n = c.attrs.strength - t.attrs.strength;
  const b = fastballTargetEnemy(state, c, t, n);
  const out = { zones: n };
  const toward = b ? b.e : state.combatants.find((e) => e.side !== c.side && standing(e));
  if (charge && b && b.d >= 1 && t.turn.full > 0 && t.turn.quick > 0) {
    // the throw is the movement of a charge: the thrown ally spends its own full + quick action (out of its turn) and charges with the throw's distance
    t.flags.thrownMoveZones = n;
    const spec = { kind: "charge", attr: "strength", damage: slugfestDamage(t), sharp: false, label: "charge (thrown)" };
    try { pay(t, "full", true); runAttackSpec(state, t, b.e, spec, true); } finally { t.flags.thrownMoveZones = 0; }
    out.charged = b.e.id;
    return out;
  }
  let steps = 0;
  if (toward) { const path = Z.route(state.map, t.zone, toward.zone); if (path) { steps = Math.min(n, path.length - 1); if (steps > 0) state.api.move(t, path[steps]); } }
  out.moved = steps;
  if (toward && toward.alt === Z.ALT.elevated && t.zone === toward.zone) { t.alt = Z.ALT.elevated; out.elevated = true; }     // "the throw movement can end at elevated altitude"
  return out;
}
function carryRun(state, c, zone, who, mz) {
  if (!who) return { carried: false };
  const path = Z.route(state.map, c.zone, zone);
  const steps = path ? Math.min(mz, path.length - 1) : 0;
  if (steps > 0) { const dest = path[steps]; state.api.move(c, dest); moveCombatant(state, who, dest); }
  who.alt = c.alt;
  if (c.alt > Z.ALT.ground) {                                   // still airborne: neither of them can attack, block or dodge until landed
    state.api.addStatus(c, { id: "carrying", data: { who: who.id } }); state.api.addStatus(who, { id: "carried", data: { by: c.id } });
  }
  return { carried: who.id, moved: steps };
}

/* all offers a combatant could take right now: builtin + models. opts.all = ignore action availability (for threat estimates) */
function offersOf(state, c, opts = {}) {
  bindState(state, c);
  let out = [];
  const all = !!opts.all;
  if (c.dead) return out;
  // ch.4 "Damage": broken = out of action; the only thing they can do is rally (ch.4 "Rallying")
  if (c.broken) {
    if (!all && !c.flags.ko && !c.flags.noRally && Crits.canRally(c) && c.health.value === 0) {
      out.push(rallyOffer(state, c));
      for (const lst of hook(c, "offers", state)) for (const o of lst ?? EMPTY) if (o.usableWhileBroken) out.push(mkOffer(o));      // MOD-TALENTS: Second Wind (rally with STRENGTH + 2 dice)
    }
    return out;
  }
  const imm = getStatus(c, "immobilised");
  const grappled = hasStatus(c, "grappled"), grappling = hasStatus(c, "grappling"), trapped = hasStatus(c, "trapped") || (!!imm && !imm.data?.moveOnly);   // immobilised: no move / slugfest / shoot (moveOnly: movement only)
  const noMove = trapped || !!imm || !!c.flags.noMoveThisRound;
  const keep = (o) => { if (all || (canPay(c, o.cost, o.alsoQuick) && !(o.stress > 0 && c.stressedOut))) out.push(o); };
  const legs = Crits.legsHurt(c) || hasStatus(c, "afflicted") || c.statuses.some((s) => s.data?.moveCostsFull);     // [ad-control] storm / high gravity: ground movement is a full action too          // afflicted / crushed leg: ground movement is a full action
  if (grappled) {
    // ch.4 "Grapple": only trying to break free (STRENGTH vs STRENGTH, quick) and non body actions
    keep(mkOffer({ id: "breakfree", label: "break free", cost: "quick", kind: "control", attr: "strength", targets: "self", run: (st, who) => breakFree(st, who) }));
  } else if (grappling && !c.flags.grappleFree) {
    const gt = state.byId.get(getStatus(c, "grappling").data.target);
    keep(mkOffer({ id: "grapple-attack", label: "grapple attack", cost: "full", kind: "attack", attr: "fighting", targets: "enemy", builtin: true,
      spec: { kind: "slugfest", grappleAttack: true, attr: "fighting", damage: slugfestDamage(c), noDefense: true, stunts: ["double"], label: "grapple attack" },
      only: gt, run: (st, who, t) => singleAttack(st, who, t, { kind: "slugfest", grappleAttack: true, attr: "fighting", damage: slugfestDamage(c), noDefense: true, stunts: ["double"], label: "grapple attack" }) }));
    keep(mkOffer({ id: "release", label: "release grapple", cost: "free", kind: "utility", targets: "self", run: (st, who) => { releaseGrapple(st, who); return { released: true }; } }));
    pushMove(state, c, keep, legs);
  } else {
    if (!trapped) {
      const unarmed = { kind: "slugfest", attr: "fighting", damage: slugfestDamage(c), sharp: !!(c.flags.sharp?.slugfest || c.flags.sharpSlugfest), label: "slugfest" };
      keep(attackOffer(state, c, "slugfest", "slugfest", unarmed, { range: [0, 0], valid: (t) => canTarget(state, c, unarmed, t) }));
      const wspec = { ...unarmed, wreck: true, label: "slugfest+wreck" };
      if (c.attrs.strength >= 4) keep(attackOffer(state, c, "wreck", "slugfest (wreck zone)", wspec, { range: [0, 1], valid: (t) => canTarget(state, c, wspec, t) && wreckable(state, c) }));
      if (!c.flags.disarmed) for (const g of weaponsOf(c)) if (isMelee(g) && g.damage !== undefined) {
        const ms = { kind: "slugfest", attr: "fighting", dice: g.bonus ?? 0, damage: g.damage, sharp: !!g.sharp, label: g.name };
        keep(attackOffer(state, c, `weapon:${g.name}`, g.name, ms, { range: [0, 0], valid: (t) => canTarget(state, c, ms, t) }));
      }
      const cspec = { kind: "charge", attr: "strength", damage: slugfestDamage(c), sharp: false, label: "charge" };
      keep(attackOffer(state, c, "charge", "charge", cspec, { range: [1, moveZones(c)], valid: (t) => canTarget(state, c, cspec, t) }));
    }
    const gspec = { kind: "grapple", attr: "fighting", damage: 0, label: "grapple" };
    const immFull = !!imm && !imm.data?.moveOnly;      // [ad-control] Snare: an immobilised character cannot do ANY action that needs physical movement (grapple, shooting included)
    if (!immFull) keep(attackOffer(state, c, "grapple", "grapple", gspec, { range: [0, 0], valid: (t) => !t.huge && !t.flags.hugeLike && !hasStatus(t, "grappled") && canTarget(state, c, gspec, t) }));
    if (!c.flags.disarmed && !immFull) for (const g0 of weaponsOf(c)) if (g0.range && g0.damage !== undefined) {
      const g = completeWeapon(g0), tr = weaponTraits(g);                        // [gaps] features from the weapon table: full auto, single use, area, no movement, target classes
      if (tr.smoke || tr.strategic || tr.mounted || !Array.isArray(g.range)) continue;
      if (tr.noMovement && c.flags.movedThisRound) continue;
      const ss = { kind: "shooting", attr: "agility", dice: g.bonus ?? 0, damage: g.damage, sharp: !!g.sharp, range: g.range, area: tr.areaEffect, fullAuto: tr.fullAuto, noMovement: tr.noMovement, only: tr.only,
        singleUseGear: tr.singleUse ? g0 : null, label: g0.name };
      keep(attackOffer(state, c, `shoot:${g0.name}`, g0.name, ss, { range: g.range, valid: (t) => canTarget(state, c, ss, t) }));
    }
    if (c.flags.disarmed) keep(mkOffer({ id: "pickup", label: "pick up item", cost: "quick", kind: "utility", targets: "self", run: (st, who) => { who.flags.disarmed = false; return { pickedUp: true }; } }));
    if (noMove && !hasStatus(c, "trapped") && imm) { /* model lists its own break-out offers */ }
    if (hasStatus(c, "trapped")) keep(mkOffer({ id: "breaktrap", label: "break out", cost: "quick", kind: "control", attr: "strength", targets: "self", run: (st, who) => breakTrap(st, who) }));
    else if (!noMove) pushMove(state, c, keep, legs);
    // other builtin actions
    keep(mkOffer({ id: "banter", label: "banter", cost: "quick", kind: "debuff", attr: "presence", targets: "enemy", range: [0, 0], builtin: true,
      valid: (t) => t.zone === c.zone && !t.huge && t.flags.bantered !== state.round && t.resolve.value > 0,
      run: (st, who, t) => banter(st, who, t) }));
    keep(mkOffer({ id: "orders", label: "give orders", cost: "full", kind: "buff", attr: "presence", targets: "ally", builtin: true,
      valid: (t) => talks(state, c, t) && t.turn.full > 0 && !hasStatus(t, "order"), run: (st, who, t) => giveOrders(st, who, t) }));
    keep(mkOffer({ id: "recover", label: "recover Resolve", cost: "full", kind: "heal", attr: "presence", targets: "any", builtin: true,
      valid: (t) => (t === c || talks(state, c, t)) && t.resolve.value < t.resolve.max, run: (st, who, t) => recoverResolveAction(st, who, t) }));
    keep(mkOffer({ id: "rally", label: "rally broken ally", cost: "full", kind: "heal", attr: "presence", targets: "ally", builtin: true, brokenTargets: true,
      valid: (t) => t.broken && !t.dead && !t.flags.ko && !t.flags.noRally && Crits.canRally(t) && talks(state, c, t), run: (st, who, t) => rallyAction(st, who, t) }));
    if (grappling) {       // MOD-TALENTS: Extra Limb(s) (flags.grappleFree): other actions while the grapple is held, on top of the grapple attack / release
      const gt = state.byId.get(getStatus(c, "grappling").data.target);
      const gsp = { kind: "slugfest", grappleAttack: true, attr: "fighting", damage: slugfestDamage(c), noDefense: true, stunts: ["double"], label: "grapple attack" };
      keep(mkOffer({ id: "grapple-attack", label: "grapple attack", cost: "full", kind: "attack", attr: "fighting", targets: "enemy", builtin: true, spec: gsp, only: gt, run: (st, who, t) => singleAttack(st, who, t, gsp) }));
      keep(mkOffer({ id: "release", label: "release grapple", cost: "free", kind: "utility", targets: "self", run: (st, who) => { releaseGrapple(st, who); return { released: true }; } }));
    }
  }
  if (!grappling || c.flags.grappleFree) {
    // challenge objectives. [gaps] any number of challenges; only the side the challenge is for works it (ch.side, default heroes); a hazard-only challenge has no workers
    if (!grappled) for (const ch of state.challenges) {
      if (ch.done || ch.failed || ch.hazardOnly || ch.side !== c.side || c.kind === "vehicle") continue;
      for (const ob of ch.objectives ?? EMPTY) for (const op of ob.options) {
        if (op.minAttr && c.attrs[op.attr] < op.minAttr) continue;
        if (op.power && !c.powers.some((p) => p.name === op.power)) continue;
        const o = mkOffer({ id: `objective:${ob.name}:${op.attr}${op.power ? ":" + op.power : ""}${ch.index ? "#" + ch.index : ""}`, label: ob.name, cost: op.action ?? "full", kind: "utility", attr: op.attr, targets: "self", builtin: true,
          objective: true, challenge: ch, valid: () => inChallengeZone(state, c, ch), run: (st, who) => doObjective(st, who, op, ob, ch) });
        if (ch !== state.challenge) o.score = (st, who) => objectiveScore(st, who, o, ch);        // tactics.mjs only knows state.challenge (the first one)
        keep(o);
      }
    }
  }
  // model offers (not while grappling: ch.4 "Grapple"; Extra Limb(s) may)
  if (!grappling || c.flags.grappleFree) {
    for (const lst of hook(c, "offers", state)) for (const o of lst ?? EMPTY) {
      if (grappled && (o.kind === "attack" || o.kind === "move")) continue;
      const oo = mkOffer(o);
      keep(oo);
    }
  }
  out = extraOffers(state, c, out, all);                                          // [gaps] vehicles, Fastball Special, carrying, stabilising
  if ((hasStatus(c, "carrying") || hasStatus(c, "carried")) && c.alt > Z.ALT.ground) out = out.filter((o) => o.kind !== "attack" && o.kind !== "defend" && !o.objective);      // [gaps] carried / carrying while airborne: no attacks
  if (c.flags.intangible) return out.filter((o) => o.kind !== "attack");       // MOD-TALENTS: intangible (Prolonged Phasing): cannot physically affect the world
  return out;
}

function pushMove(state, c, keep, legs) {
  keep(mkOffer({ id: "move", label: "move", cost: legs ? "full" : "quick", kind: "move", targets: "zone", builtin: true, run: (st, who, zone) => moveAction(st, who, zone) }));
  // ch.4 "Doors & Walls": when walls / locked doors are all that separates c from its goal, crashing through them is an offer the AI can score (the plain move offer only plans along open routes)
  if (state.options.breachWalls !== false) {
    const plan = breachPlan(state, c);
    if (plan) keep(mkOffer({ id: "breach", label: "break through the wall", cost: legs ? "full" : "quick", kind: "move", attr: "strength", targets: "zone", builtin: true,
      valid: (z) => z === plan.zone, score: (st, who, z) => (z === plan.zone ? 1.5 : -1), run: (st, who, zone) => moveAction(st, who, zone) }));
  }
}

const wreckable = (state, c) => { const z = state.map.zones.get(c.zone); const t = Z.WRECK[z.terrain]; return !!t && !z.wrecked && c.attrs.strength >= t[0]; };
const talks = (state, c, t) => t !== c && !t.dead && (Z.distance(state.map, c, t) <= 1 || !!c.flags.telepathicLink);       // ch.4 "Communication in Combat": same or adjacent zone

function inChallengeZone(state, c, ch = state.challenge) {
  const zs = ch?.zones;
  if (!zs || !zs.length) return true;
  return zs.includes(c.zone);
}

/* candidate targets for an offer */
function targetsFor(state, c, offer) {
  const api = state.api;
  switch (offer.targets) {
    case "self": return [c];
    case "enemy": {
      const tg = [];
      for (const e of state.combatants) {
        if (e.side === c.side || !standing(e) || e.flags.insideVehicle) continue;      // [gaps] vehicle occupants cannot be targeted while the vehicle is intact
        if (offer.only && offer.only !== e) continue;
        if (offer.kind === "attack" && e.zone !== c.zone && c.statuses.some((s) => s.data?.noAttackOutside)) continue;       // [ad-control] Darkness Control: no attacks against other zones
        if (!okValid(state, c, offer, e)) continue;
        tg.push(e);
      }
      return tg;
    }
    case "ally": {
      const tg = [];
      for (const e of state.combatants) {
        if (e === c || e.side !== c.side || e.dead) continue;
        if (!offer.brokenTargets && !standing(e)) continue;
        if (!okValid(state, c, offer, e)) continue;
        tg.push(e);
      }
      return tg;
    }
    case "any": {
      const tg = [];
      for (const e of state.combatants) if (!e.dead && (e === c || e.side === c.side) && (standing(e) || offer.brokenTargets) && (!offer.valid || (offer.builtin ? offer.valid(e) : offer.valid(state, c, e)))) tg.push(e);
      return tg;
    }
    case "zone": {
      const zs = new Set([c.zone]);
      for (const e of state.combatants) if (standing(e) && e !== c) zs.add(e.zone);
      for (const e of state.combatants) if (e.side === c.side && e.broken && !e.dead) zs.add(e.zone);
      for (const z of state.challenge?.zones ?? EMPTY) zs.add(z);
      for (const { to } of state.map.adj.get(c.zone)) zs.add(to);
      return [...zs];
    }
    default: return [];
  }
}

function okValid(state, c, offer, e) {
  if (!offer.valid) return genericRangeOk(state, c, offer, e);
  return offer.builtin ? offer.valid(e) : offer.valid(state, c, e) && genericRangeOk(state, c, offer, e);      // model offers: valid(state, c, target)
}
function genericRangeOk(state, c, offer, t) {
  if (!offer.range) return true;
  const [mn, mx] = offer.range;
  if (offer.kind === "attack" || offer.kind === "debuff") {
    if (mx === 0) return Z.canSlugfest(state.map, c, t, { aHuge: bigAttacker(c) });
    return Z.canShoot(state.map, c, t, mn, mx).ok;
  }
  const d = Z.distance(state.map, c, t);
  return d <= mx;
}

function execute(state, c, offer, target) {
  bindState(state, c);
  pay(c, offer.cost, offer.alsoQuick);
  if (offer.stress > 0 && !offer.stressPaid) addStress(state, c, offer.stress);
  c.flags.lastOffer = offer.id;
  // [ad-control] Gravity Control (reduced): every action in the zone needs an AGILITY roll first (no action), a failed roll forfeits the action
  const gate = offer.cost !== "free" && !offer.builtinMove ? c.statuses.find((s) => s.data?.actionGate) : null;
  if (gate) {
    const attr = gate.data.actionGate, r = rollPool(state, c, c.attrs[attr], { kind: "resist", attr, push: "auto", need: 1, passive: false });
    if (r.sixes === 0) return { forfeited: true, gate: gate.id };
  }
  return offer.run(state, c, target, state.api) ?? {};
}

/* ------------------------------------------------------------------ builtin actions ------------------------------------------------------------------ */

/* ch.4 "Ground Movement" */
function moveAction(state, c, zone) {
  const enemyThere = state.combatants.some((e) => e.side !== c.side && standing(e) && e.zone === zone);
  const stop = enemyThere ? (c.flags._moveStop ?? preferredDistance(c)) : 0;      // tactics sets _moveStop = how far from the enemy to stop
  c.flags._moveStop = undefined;
  // [ad-control] status roll gates: storm / high gravity (data.moveRoll: STRENGTH roll to move), darkness (data.exitRoll: AGILITY roll to get out); a failed roll = no movement
  for (const s of c.statuses) {
    const attr = s.data?.moveRoll ?? s.data?.exitRoll; if (!attr) continue;
    const r = rollPool(state, c, c.attrs[attr], { kind: "other", attr, need: 1, value: 1, noStatusPenalty: false });
    if (r.sixes === 0) return { moved: 0, gated: s.id };
  }
  return { moved: walk(state, c, zone, stop) };
}

/* ch.4 "Action Banter": opposed PRESENCE in the same zone, each surplus 6 = 1 stress, once per target per round */
function banter(state, c, t) {
  t.flags.bantered = state.round;
  const r = opposedRoll(state, c, t, { attr: "presence", kind: "banter", defKind: "banter", value: 1 });
  if (r.surplus > 0) addStress(state, t, r.surplus);
  return { stress: r.surplus };
}

/* ch.4 "Giving Orders": +1 die per 6 to one later roll of the target in the same round */
function giveOrders(state, c, t) {
  const r = rollPool(state, c, c.attrs.presence, { kind: "other", attr: "presence", need: 1, value: 1 });
  if (r.sixes > 0) state.api.addStatus(t, { id: "order", rounds: 1, data: { dice: r.sixes } });
  return { sixes: r.sixes };
}

/* ch.4 "Recovering Resolve": PRESENCE roll by self or a character who can communicate, gain Resolve per 6 */
function recoverResolveAction(state, c, t) {
  const r = rollPool(state, c, c.attrs.presence, { kind: "other", attr: "presence", need: 1, value: 1 });
  const got = state.api.recoverResolve(t, r.sixes);
  return { sixes: r.sixes, got };
}

/* ch.4 "Rallying": full action PRESENCE roll, +1 Health per 6; crit stays; only if no cracked skull or worse */
function rallyAction(state, c, t) {
  const r = rollPool(state, c, c.attrs.presence, { kind: "other", attr: "presence", need: 1, value: 2 });
  if (r.sixes > 0) {
    t.stats.rallies++;
    state.api.heal(t, r.sixes);
    if (t.health.value > 0 && t.kind !== "minions") t.broken = false;
  }
  return { sixes: r.sixes };
}
function rallyOffer(state, c) {
  return mkOffer({ id: "rally-self", label: "rally", cost: "full", kind: "heal", attr: "presence", targets: "self", builtin: true, run: (st, who) => rallyAction(st, who, who) });
}

/* ch.4 "Grapple": break free = opposed STRENGTH vs STRENGTH, quick action for the grappled, no action for the grappler */
function breakFree(state, c) {
  const gs = state.byId.get(getStatus(c, "grappled").data.by);
  // MOD-TALENTS: the holder's roll is a grapple "resist" roll (Extra Limb(s), Stretch Grapple, Subdue add dice to it)
  const r = opposedRoll(state, c, gs, { attr: "strength", kind: "other", defKind: "resist", value: 3, defExtra: { attackerKind: "grapple", purpose: "hold-grapple" } });
  if (r.win) releaseGrapple(state, gs);
  return { freed: r.win };
}
/* ch.4 "Trap": AGILITY or STRENGTH roll (quick action) to get out */
function breakTrap(state, c) {
  const td = getStatus(c, "trapped")?.data ?? {};           // MOD-TALENTS: Environment Phasing = STRENGTH roll at -2 dice (status data breakAttr / dicePenalty)
  const attr = td.breakAttr ?? (c.attrs.strength >= c.attrs.agility ? "strength" : "agility");
  const r = rollPool(state, c, c.attrs[attr], { kind: "other", attr, need: 1, value: 2, bonus: -(td.dicePenalty ?? 0) });
  if (r.sixes > 0) state.api.removeStatus(c, "trapped");
  return { freed: r.sixes > 0 };
}

/* ------------------------------------------------------------------ challenges ------------------------------------------------------------------ */

function doObjective(state, c, op, ob, ch = state.challenge) {
  const helpers = chooseNonAttackHelpers(state, c, "objective", ch);      // [gaps] ch.4 "Help From Others": +1 die per helper (up to 3)
  const r = rollPool(state, c, c.attrs[op.attr] - ch.penalty + helpers.length, { kind: "objective", attr: op.attr, need: 1, value: 1 });   // ch.4 "Overcoming Challenges"; Magical Ward penalty
  CH.applyRoll(ch, r.sixes);
  state.api.log(`${c.name} works on ${ob.name}: ${r.sixes}x6, CR ${ch.cr}`);
  return { sixes: r.sixes, cr: ch.cr, helpers: helpers.length, challenge: ch.name };
}
/* same value as tactics.mjs gives an objective of state.challenge (objectiveValue 2.2), for the challenges after the first */
function objectiveScore(state, c, o, ch) {
  const urgency = ch.timeLeft != null ? 1 + 1 / Math.max(1, ch.timeLeft) : 1;
  return Math.max(0, (c.attrs[o.attr] - ch.penalty) / 6 + 0.4) * 2.2 * urgency * Math.min(1.5, 0.6 + ch.cr / 4);
}

function failChallenge(state, ch, consequence) {
  if (!ch || ch.failed || ch.done) return;
  ch.failed = true;
  applyConsequence(state, consequence, ch);
}

function applyConsequence(state, f, ch = state.challenge) {
  state.consequences.push({ ...f, round: state.round, challenge: ch?.name });
  state.api.log(`challenge failed: ${f.kind}`);
  if (f.kind === "blast") {
    // ch.4 Doomsday Device: a Blast explosion; Blast rating -> base damage ceil(rating/2) (ch.4 "Explosions")
    const rating = f.blast ?? f.damage;
    const zones = ch.zones?.length ? ch.zones : [...new Set(state.combatants.filter((x) => x.side === (ch.against ?? "friendly")).map((x) => x.zone))];
    const src = makePseudo(state, { id: "__blast", name: "Blast", side: OTHER[ch.against ?? "friendly"] ?? "enemy", attrs: { agility: rating }, zone: zones[0] });
    resolveBlast(state, src, rating, zones, {});
  }
}

function buildHazards(state, ch) {
  const hz = [];
  const zones = ch.zones?.length ? ch.zones : [...new Set(state.combatants.filter((x) => x.side === "enemy").map((x) => x.zone))];
  const h = ch.hazard;
  const tag = () => { for (const x of hz) { x.challenge ??= ch; x.against ??= ch.against; } return hz; };       // [gaps] hazards belong to their challenge (they stop when it is done / failed)
  if (h?.intensity) hz.push({ kind: "fire", intensity: h.intensity, zones: new Set(zones.slice(0, 1)), wreck: !!h.wrecksZone, spread: !!h.spread });
  if (h?.strengthRollOrLoseFullAction) hz.push({ kind: "toxin", zones: new Set(zones), protectedBy: h.protectedBy ?? EMPTY });
  if (h?.wrecksZone && !h.intensity) hz.push({ kind: "wreck", zones: new Set(zones) });
  if (ch.ward) hz.push({ kind: "ward", ...ch.ward, zones: new Set(zones) });
  for (const p of ch.perRound ?? EMPTY) {
    if (p.kind === "spread" || p.kind === "fire") hz.push({ kind: "fire", intensity: p.intensity ?? 6, zones: new Set(p.zones ?? zones.slice(0, 1)), spread: p.kind === "spread" || !!p.spread });
    else if (p.kind === "blast") hz.push({ kind: "blast", rating: p.rating ?? p.damage, zones: new Set(p.zones ?? zones) });
    else if (p.kind === "ward") hz.push({ kind: "ward", ...p, zones: new Set(p.zones ?? zones) });
    else if (p.kind === "toxin") hz.push({ kind: "toxin", zones: new Set(p.zones ?? zones), protectedBy: p.protectedBy ?? EMPTY });
  }
  return tag();
}

/* hazards at the start of each round (ch.4 Burning Building: spreads each round; Magical Ward: retaliation; fire damage) */
function roundHazards(state) {
  if (!state.hazards.length) return;       // [ad-control] hazards started by powers (Fire Control blaze) exist without a challenge
  for (const h of state.hazards) {
    if (h.challenge && (h.challenge.done || h.challenge.failed)) continue;       // [gaps] per challenge: a solved / failed challenge stops only its own hazards
    if (HZ.HAZARD_KINDS.has(h.kind)) continue;                                  // [gaps] vacuum / drowning / poison act at the start of turns (hazards.mjs)
    if (h.kind === "wreck" || (h.kind === "fire" && h.wreck)) for (const z of h.zones) { const zz = state.map.zones.get(z); if (zz) zz.wrecked = true; }
    if (h.kind === "fire") {
      if (h.spread && h.spread !== "d6" && state.round > 1) {
        const opts = [];
        for (const z of h.zones) for (const { to, edge } of state.map.adj.get(z)) if (!h.zones.has(to) && (edge.open || edge.door)) opts.push(to);
        if (opts.length) { const z = opts[Math.floor(state.rng() * opts.length)]; h.zones.add(z); if (h.wreck) { const zz = state.map.zones.get(z); if (zz) zz.wrecked = true; } }
      }
      for (const c of state.combatants) if (standing(c) && h.zones.has(c.zone)) fireAttack(state, c, h.intensity);      // ch.4 "Fire"
    }
    if (h.kind === "ward") {
      const wsd = h.against ?? "friendly";
      const targets = state.combatants.filter((x) => standing(x) && h.zones.has(x.zone) && x.side === wsd && !x.flags.insideVehicle);
      if (targets.length) {
        const ward = makePseudo(state, { id: "__ward", name: "Ward", side: OTHER[wsd], attrs: { agility: h.attrAgility ?? 8 }, zone: [...h.zones][0] });
        attackFlow(state, ward, targets[0], { kind: "shooting", attr: "agility", damage: h.damage ?? 5, area: true, range: [0, 0], label: "ward", push: "never" });
      }
    }
    if (h.kind === "blast") resolveBlast(state, makePseudo(state, { id: "__haz", name: "Hazard", attrs: {}, zone: [...h.zones][0] }), h.rating, [...h.zones], {});
  }
}

/* ch.4 Toxic Accident: exposed heroes roll STRENGTH at the start of their turn or lose the full action */
/* MOD-TALENTS: flags.hazardImmune = true (everything) or a list of hazard kinds (Life Support: vacuum, toxin, gas ...; NOT fire) */
function hazardImmune(c, kind) { const h = c.flags.hazardImmune; return h === true || (Array.isArray(h) && h.includes(kind)); }
function toxinCheck(state, c) {
  for (const h of state.hazards) if (h.kind === "toxin" && h.zones.has(c.zone) && !(h.challenge && (h.challenge.done || h.challenge.failed))) {
    if (hazardImmune(c, "toxin") || c.powers.some((p) => h.protectedBy.includes(p.name)) || c.statuses.some((s) => s.id === "adapted" && s.data?.env === "toxin")) continue;   // [ad-control] Adaptation
    const r = rollPool(state, c, c.attrs.strength, { kind: "resist", attr: "strength", push: "never", passive: true });
    if (r.sixes === 0) c.turn.full = 0;
  }
}

/* ch.4 "Overcoming Challenges": a time limit of N rounds gives the heroes N full rounds. When does the clock tick? challengeTick: "endOfRound" (default: after everybody has acted),
   "roundStart" (at the start of every round after the first; challengeTickAtRoundStart: true), "ownCard" (the Foundry system: when the challenge's own initiative card comes up, which cuts
   the heroes after it out of the last round: on average N - 0.5 rounds). The book has no initiative card for a challenge, so the default follows the plain rounds count. */
const tickMode = (state) => state.options.challengeTickAtRoundStart ? "roundStart" : state.options.challengeTick === "ownCard" ? "ownCard" : state.options.challengeTick === "roundStart" ? "roundStart" : "endOfRound";
function tickChallenges(state) {
  for (const ch of state.challenges) { if (ch.tickedRound === state.round) continue; ch.tickedRound = state.round; challengeTurn(state, ch); }
}

function challengeTurn(state, ch = state.challenge) {
  if (!ch || ch.done || ch.failed) return;
  const f = CH.tick(ch);                                            // time passes by one round
  if (f) {
    if (ch.ward) { CH.wardReset(ch, ch.ward.resetCr ?? 8); state.api.log("ward resets"); }
    else applyConsequence(state, f, ch);
  }
}

/* ------------------------------------------------------------------ rounds ------------------------------------------------------------------ */

function resetTurns(state, mid = null) {
  for (const c of state.combatants) {
    if (mid && c.startTurn) { c.turn = { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1, ...c.startTurn }; delete c.startTurn; }   // [state] actions already spent in the round in progress (adapter: c.startTurn)
    else { c.turn.full = 1; c.turn.quick = 1; c.turn.spentQuick = 0; c.turn.interruptsLeft = 1; }   // ch.4 "Action Reset"
    if (c.kind === "vehicle") { c.turn.full = 0; c.turn.quick = 0; }                                // [gaps] a vehicle has no actions: its pilot acts for it
    c.flags.turnsLeft = 0; c.flags.helped = 0; c.flags.movedThisRound = false; c.flags.noMoveThisRound = false;      // MOD-TALENTS: no-movement weapons only bind for the round they were fired
  }
}

/* MOD-TALENTS: chooseInitiative(c, { draw(n), previous, round }) -> { card, returned[], stress }. Combat Veteran (keeps last card) wins over Fast Reflexes. Returns d.choose for drawOrder. */
function initChooser(state, c) {
  const hs = (c.__h ?? []).filter((h) => h.model.chooseInitiative);
  if (!hs.length) return null;
  const h = hs.find((x) => x.model.name === "Combat Veteran") ?? hs[0];
  return ({ draw }) => {
    const previous = state.round > 1 ? c.flags.lastInitCard : undefined;
    let res;
    try { res = h.model.chooseInitiative.call(h.model, c, { draw, previous, round: state.round }, h.ctx); } catch (e) { if (state.options.strict) throw e; recordError(state, `${h.model.kind}:${h.model.name}`, "chooseInitiative", e); }
    if (!res || typeof res.card !== "number") res = { card: draw(1)[0], returned: [] };
    if (res.stress > 0) addStress(state, c, res.stress);
    if (previous != null && res.card === previous && !(res.returned ?? []).length) res.keptFromBefore = true;
    return res;
  };
}

/* [state] the first round of a fight that is already in progress: the order comes from the live combat instead of a draw.
   options.startMidRound = { order: [{ id, card, status: "acted"|"current"|"pending", extra?, challenge? }], runRoundStartHooks?: true }.
   Entries of listed combatants keep their card; "acted" entries are skipped; "current" keeps the actions spent so far (c.startTurn). Combatants (or extra draws of a
   speed-N combatant) missing from the list draw a card and act after the current entry. A challenge without an entry ticks last (card 11). Surprise, hazards and burning
   of the round start are NOT repeated (they already happened). */
function midOrder(state, mid) {
  const entries = [], listed = new Map();
  let curCard = 0, maxCard = 0;
  const chEntry = new Set();                                                                                                       // challenges that already have their card this round
  const eligible = (c) => !(c.dead || c.flags.fled || c.flags.ko || (c.broken && !Crits.canRally(c)) || c.kind === "vehicle");      // vehicles draw no initiative (as in buildOrder)
  const chMember = (ch) => ({ id: ch.id ?? "__challenge", kind: "challenge", name: ch.name ?? "Challenge", flags: {}, challenge: ch });
  const ownCard = tickMode(state) === "ownCard";
  const chLive = (ch) => ownCard && ch && !ch.done && !ch.failed;
  // a tracker entry stands for the challenge with its id; an entry without a matching id stands for the lead one (older callers sent only the lead)
  const chOf = (o) => (o.id != null ? state.challenges.find((ch) => ch.id === o.id) : null) ?? state.challenge;
  for (const o of mid.order ?? []) {
    const card = Number(o.card);
    if (!Number.isFinite(card)) continue;
    if (o.challenge) {
      const ch = chOf(o);
      if (!ownCard) { if (o.status !== "pending" && ch) ch.tickedRound = state.round; continue; }      // the live challenge card already ticked this round: the end-of-round tick must not count it twice
      if (chLive(ch) && !chEntry.has(ch)) { chEntry.add(ch); maxCard = Math.max(maxCard, card); entries.push({ card, members: [chMember(ch)], held: false, done: o.status === "acted", extra: false, challenge: true, group: null, seq: 0 }); if (o.status === "current") curCard = card; }
      continue;
    }
    const c = state.byId.get(o.id);
    if (!c) continue;
    listed.set(c.id, (listed.get(c.id) ?? 0) + 1);
    if (!eligible(c)) continue;
    maxCard = Math.max(maxCard, card);
    if (o.status === "current") curCard = card;
    entries.push({ card, members: [c], held: false, done: o.status === "acted", extra: !!o.extra, challenge: false, group: null, seq: 0, keepTurn: o.status === "current" });
  }
  let deck = Init.shuffledDeck(state.rng).filter((x) => !entries.some((e) => !e.challenge && e.card === x));
  const draw = () => { if (!deck.length) deck = Init.shuffledDeck(state.rng); return deck.pop(); };
  for (const c of state.combatants) {
    if (!eligible(c)) continue;
    const have = listed.get(c.id) ?? 0, need = drawsOf(state, c) - have;
    for (let k = 0; k < need; k++) entries.push({ card: Math.max(draw(), curCard) + 0.001 * entries.length, members: [c], held: false, done: false, extra: have + k > 0, challenge: false, group: null, seq: 0 });
  }
  let late = 0;
  for (const ch of state.challenges) if (chLive(ch) && !chEntry.has(ch)) entries.push({ card: Math.max(11, maxCard + 1) + 0.001 * late++, members: [chMember(ch)], held: false, done: false, extra: false, challenge: true, group: null, seq: 0 });      // [gaps] one card per open challenge
  state.order = Init.sortOrder(entries);
  for (const e of state.order) if (!e.done) for (const m of e.members) { m.flags.turnsLeft = (m.flags.turnsLeft || 0) + 1; if (!e.extra && !e.challenge) m.flags.lastInitCard = e.card; }
  return state.order;
}

/* initiative draws per round: speed + extra draws, an integer 1..10 (a hero with 11 draws would need a second deck) */
function drawsOf(state, c) {
  const raw = (c.speed ?? 1) + (c.flags.initiativeDraws ?? 0);
  if (!Number.isFinite(raw)) { warn(state, `${c.name ?? c.id}: speed ${raw} read as 1`); return 1; }
  const n = Math.min(10, Math.max(1, Math.round(raw)));
  if (n !== Math.round(raw)) warn(state, `${c.name ?? c.id}: ${raw} initiative draws clamped to ${n} (1..10)`);
  return n;
}

function buildOrder(state, mid = null) {
  if (mid) return midOrder(state, mid);
  const o = state.options;
  if (state.round > 1 && o.initiativeOnlyFirstRound && state.order.length) {
    // ch.4 "Too Many Draws?": keep the first order, holding off still possible
    state.order = state.order.filter((e) => e.members.some((m) => m.kind === "challenge" || !(m.dead || m.flags.fled || m.flags.ko)));
    for (const e of state.order) { e.held = false; e.done = false; for (const m of e.members) m.flags.turnsLeft = (m.flags.turnsLeft || 0) + 1; }
    return state.order;
  }
  const draws = [], groups = new Map(), surprised = [];
  for (const c of state.combatants) {
    if (c.dead || c.flags.fled || c.flags.ko || (c.broken && !Crits.canRally(c)) || c.kind === "vehicle") continue;      // [gaps] vehicles draw no initiative
    const n = drawsOf(state, c);
    for (let k = 0; k < n; k++) {
      let d;
      if (o.npcGroups && k === 0 && c.side === "enemy" && (c.kind === "npc" || c.kind === "minions")) {
        const key = c.flags.group ?? "enemy-npcs";
        d = groups.get(key);
        if (d) { d.members.push(c); continue; }                     // ch.4 "NPC Initiative": one card for the group
        d = { members: [c], group: key }; groups.set(key, d);
      } else d = { members: [c], extra: k > 0 };
      if (k === 0 && !d.group) { const ch = initChooser(state, c); if (ch) d.choose = ch; }          // MOD-TALENTS: chooseInitiative hook (Fast Reflexes, Combat Veteran)
      draws.push(d);
      if (state.round === 1 && state.surprisedIds?.has(c.id) && k === 0) surprised.push(d);
    }
  }
  if (tickMode(state) === "ownCard") for (const ch of state.challenges) if (!ch.done && !ch.failed) draws.push({ members: [{ id: ch.id ?? "__challenge", kind: "challenge", name: ch.name ?? "Challenge", flags: {}, challenge: ch }], challenge: true });      // [gaps] one initiative card per challenge
  state.order = Init.drawOrder(state.rng, draws, surprised);        // ch.4 "Drawing the Initiative", "Surprise Attack"
  for (const e of state.order) for (const m of e.members) { m.flags.turnsLeft = (m.flags.turnsLeft || 0) + 1; if (!e.extra && !e.challenge) m.flags.lastInitCard = e.card; }
  return state.order;
}

function surpriseRolls(state) {
  const s = state.options.surprise; state.surprisedIds = new Set();
  if (!s) return;
  for (const c of state.combatants) {
    if (c.side !== s.side || !standing(c) || c.flags.noSurprise) continue;
    // MOD-TALENTS: the ambushers' spotPenalty (Camouflage / Invisibility: 3 dice) and stealthySurprisePenalty (Stealthy: 2 dice) reduce the surprised side's roll
    const amb = state.combatants.filter((x) => x.side !== c.side && standing(x));
    const pen = Math.max(0, ...amb.map((x) => x.flags.spotPenalty ?? 0)) + Math.max(0, ...amb.map((x) => x.flags.stealthySurprisePenalty ?? 0));
    const r = rollPool(state, c, c.attrs.intuition, { kind: "other", attr: "intuition", passive: true, push: "never", surprise: true, purpose: "surprise", bonus: -pen });     // passive, cannot be pushed
    if (r.sixes === 0) { state.surprisedIds.add(c.id); c.flags.unaware = true; }
  }
}

export function runRound(state) {
  state.round++;
  const api = state.api;
  const mid = state.round === 1 && state.options.startMidRound ? state.options.startMidRound : null;       // [state]
  if (state.round === 1 && !mid) surpriseRolls(state);
  resetTurns(state, mid);
  if (state.round > 1 && !mid && tickMode(state) === "roundStart") tickChallenges(state);
  if (!mid || mid.runRoundStartHooks !== false) for (const c of state.combatants) if (standing(c) || c.broken) hook(c, "onRoundStart", state);
  if (!mid) roundHazards(state);
  if (!mid) { HZ.roundStart(state); dyingClock(state); }                 // [gaps] fire D6 rule, deaths from vacuum / drowning of the round before; Skewered (11) death clock
  // burning: another fire attack at the start of each round (ch.4 "Catching Fire")
  if (!mid) for (const c of state.combatants) {
    const b = getStatus(c, "burning");
    // one fire attack per character per round start: a character the zone just set alight (or still stands in) was attacked above; only the ones outside the zone burn on (and stop when that attack does no damage)
    if (b && standing(c) && c.flags.fireRound !== state.round) { const burned = fireAttack(state, c, b.data.intensity); if (!burned) api.removeStatus(c, "burning"); }
  }
  buildOrder(state, mid);
  const order = state.order;
  // turns taken so far this round per combatant: every turn after the first one (whatever its card, also after hold-offs) restores a full + quick action (speed N / Quickness, option extraTurnActions)
  const turnsTaken = new Map(), heldOff = new Set();
  if (mid) for (const e of order) if (e.done && !e.challenge) for (const m of e.members) turnsTaken.set(m, (turnsTaken.get(m) ?? 0) + 1);
  for (let i = 0; i < order.length; i++) {
    if (checkEnd(state)) break;
    let e = order[i];
    if (e.done) continue;                                                                                      // [state] already acted in the live round
    // ch.4 "Holding Off": whoever held off earlier in the round (any of their turns) cannot hold off again and cannot be the partner
    if (state.options.holdOff && !e.held && !e.challenge && !e.members.some((m) => heldOff.has(m))) {
      const cands = Init.holdOffCandidates(order, i, heldOff);
      if (cands.length) {
        const first = e.members.find((m) => standing(m)) ?? e.members[0];
        const j = policyOf(state, first).holdOff(state, e, order, i, cands.filter((k) => !order[k].challenge));
        if (j != null && j >= 0 && cands.includes(j)) { const initiator = e; Init.swapCards(order, i, j); for (const m of initiator.members) heldOff.add(m); state.holdOffs++; e = order[i]; }
      }
    }
    for (const m of e.members) {
      m.flags.turnsLeft = Math.max(0, (m.flags.turnsLeft || 1) - 1);
      if (e.challenge) { if (tickMode(state) === "ownCard") challengeTurn(state, m.challenge ?? state.challenge); }
      else { const n = turnsTaken.get(m) ?? 0; turnsTaken.set(m, n + 1); takeTurn(state, m, { extra: n > 0, keepTurn: !!e.keepTurn }); }
      if (checkEnd(state)) break;
    }
    e.done = true;
  }
  if (tickMode(state) === "endOfRound" && !checkEnd(state)) tickChallenges(state);                                                 // the round is over: time passes (a limit of N rounds = N full rounds)
  // end of round
  for (const c of state.combatants) {
    c.flags.unaware = false;
    if (c.statuses.length) c.statuses = c.statuses.filter((s) => { if (s.rounds === undefined) return true; s.rounds--; return s.rounds > 0; });
    clampVitals(state, c);
  }
  api.log(`-- end of round ${state.round}`);
}

export function takeTurn(state, c, entry) {
  bindState(state, c);
  const api = state.api;
  if (c.dead || c.flags.fled) return;
  c.flags.turnActive = true;
  try {
    if (entry?.extra && !entry.keepTurn && state.options.extraTurnActions) { c.turn.full = Math.max(c.turn.full, 1); c.turn.quick = Math.max(c.turn.quick, 1); }
    hook(c, "onTurnStart", state);
    toxinCheck(state, c);
    HZ.turnStart(state, c);                                              // [gaps] vacuum / drowning STRENGTH roll, poison exposure
    for (const o of offersOf(state, c, { all: true })) if (o.auto && o.cost !== "full") { /* auto offers resolve without the AI (below) */ }
    for (const o of offersOf(state, c, { all: true })) if (o.auto) o.run(state, c, c, api);
    // ch.4 "Stun": miss the next turn
    if (hasStatus(c, "stunned")) { api.removeStatus(c, "stunned"); c.turn.full = 0; api.log(`${c.name} misses the turn`); return; }
    // ch.4 "Stressed Out": NPCs will often give up or flee
    if (c.stressedOut && (c.kind === "npc" || c.kind === "minions") && c.flags.fleeDecided === undefined && !c.flags.noFlee && !c.flags.mustFight) {      // MOD-TALENTS: Bloodlust never flees
      c.flags.fleeDecided = policyOf(state, c).flee(state, c) ? 1 : 0;
      if (c.flags.fleeDecided) { c.flags.fled = true; api.log(`${c.name} flees`); return; }
    }
    if (c.broken && c.flags.ko) return;
    const pol = policyOf(state, c);
    for (let guard = 0; guard < 12; guard++) {
      if (!(standing(c) || (c.broken && !c.dead))) break;
      const choice = pol.chooseAction(state, c);
      if (!choice) break;
      const { offer, target } = choice;
      if (!canPay(c, offer.cost, offer.alsoQuick)) break;
      const r = execute(state, c, offer, target);
      if (state.options.log && !offer.spec) api.log(`${c.name}: ${offer.label}${target && target.name ? " -> " + target.name : ""} ${JSON.stringify(r ?? {})}`);
      if (offer.cost === "free" && guard > 6) break;
    }
    hook(c, "onTurnEnd", state);
  } finally { c.flags.turnActive = false; for (const x of state.combatants) clampVitals(state, x); }
}

/* ------------------------------------------------------------------ end of fight ------------------------------------------------------------------ */

function sideLive(state, side) { for (const c of state.combatants) if (c.side === side && c.kind !== "vehicle" && standing(c)) return true; return false; }      // [gaps] an (unmanned) vehicle does not keep a side in the fight

/* returns the end condition once decided */
function checkEnd(state) {
  if (state.ended) return state.ended;
  // [gaps] challenges are worked by ch.side (default: the heroes). A friendly challenge that fails = the enemy wins; an enemy challenge that is solved = the enemy wins (a failed one is only neutralised);
  // the heroes win when no enemy is left standing and every friendly challenge is solved. Hazard-only challenges never decide anything.
  const f = sideLive(state, "friendly"), e = sideLive(state, "enemy");
  const chs = state.challenges.filter((c) => !c.hazardOnly && c.required !== false);
  const fOpen = chs.some((c) => c.side === "friendly" && !c.done);
  let w = null;
  if (!f) w = (e || fOpen) ? "enemy" : "draw";
  else if (chs.some((c) => c.side === "friendly" && c.failed)) w = "enemy";
  else if (chs.some((c) => c.side === "enemy" && c.done)) w = "enemy";
  else if (!e && !fOpen) w = "friendly";
  if (w) state.ended = { winner: w };
  return state.ended;
}

const sumHealth = (state, side) => state.combatants.filter((c) => c.side === side && c.kind !== "vehicle").reduce((s, c) => s + c.health.value, 0);

export function resultOf(state, winner) {
  const ch = state.challenge, chs = state.challenges;
  for (const c of state.combatants) clampVitals(state, c);
  const surv = { friendly: [], enemy: [] }, deaths = { friendly: [], enemy: [] }, out = { friendly: [], enemy: [] };
  for (const c of state.combatants) {
    if (standing(c)) surv[c.side].push(c.id); else out[c.side].push(c.id);
    if (c.dead || c.flags.dying) deaths[c.side].push(c.id);
  }
  const res = {
    winner, rounds: state.round, survivors: surv, out, deaths,
    healthLeft: { friendly: sumHealth(state, "friendly"), enemy: sumHealth(state, "enemy") },
    healthLost: { friendly: state.initial.friendly.health - sumHealth(state, "friendly"), enemy: state.initial.enemy.health - sumHealth(state, "enemy") },
    log: state.logLines, missing: state.missing, outcome: null, consequences: state.consequences,
    errors: state.errors.map((e) => ({ ...e })), warnings: warningsOf(state),      // model hooks that threw (item, hook, message, count) and clamped inputs: never swallowed silently
  };
  if (ch) {
    const goals = chs.filter((c) => !c.hazardOnly && c.required !== false && c.side === "friendly");
    res.outcome = winner === "friendly" && goals.every((c) => c.done) ? "challenge-won" : "challenge-failed";
    res.challenge = { cr: ch.cr, maxCr: ch.maxCr, timeLeft: ch.timeLeft, done: ch.done, failed: ch.failed, resets: ch.resets };
    res.challenges = chs.map((c) => ({ name: c.name, side: c.side, hazardOnly: !!c.hazardOnly, cr: c.cr, maxCr: c.maxCr, timeLeft: c.timeLeft, done: c.done, failed: c.failed, resets: c.resets }));
  }
  const vs = state.combatants.filter((c) => c.kind === "vehicle");
  if (vs.length) res.vehicles = vs.map((v) => ({ id: v.id, side: v.side, wrecked: v.broken, durability: v.health.value, max: v.health.max, destroyed: !!v.flags.destroyed, componentHits: v.flags.vehicle?.componentHits ?? 0 }));
  return res;
}

/* run rounds until one side is out or the round limit (draw). policy: policy object, tactics params, or { friendly, enemy } */
export function runFight(state, policy) {
  if (policy) setPolicies(state, policy);
  // [tactics] option stalemateRounds (default null = off): the fight ends as a draw with outcome "stalemate" when this many rounds pass without any side reaching a new Health low (tactics.progressOf)
  const sr = state.options.stalemateRounds;
  while (!checkEnd(state) && state.round < state.options.maxRounds) {
    runRound(state);
    if (sr && !checkEnd(state) && progressOf(state).stalled >= sr) { state.ended = { winner: "draw", stalemate: true }; break; }
  }
  const w = state.ended?.winner ?? "draw";
  const res = resultOf(state, w);
  if (w === "draw" && !res.outcome && (state.ended?.stalemate || state.round >= state.options.maxRounds)) res.outcome = "stalemate";      // [tactics] cap reached with both sides standing is a stalemate too
  return res;
}
