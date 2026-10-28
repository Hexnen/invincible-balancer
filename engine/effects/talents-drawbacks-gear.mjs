/* Effect models: ALL talents, ALL drawbacks, ALL gear (weapons, armor, tools), power sources (as data) and the generic boosts / limits.
   Rules source: data/book/ch3.md (Talents, Drawbacks, Power Source) and data/book/ch4.md (Weapons, Body Armor, Other Gear). Numbers are paraphrased, no book prose.
   Contract: engine/CONTRACT.md. This file only talks to the engine through the CONTRACT hooks, the CONTRACT api and the c.flags protocol listed in PROTOCOL below
   (everything the combat core must read/honour is listed there and in the coverage file under "needs"). */
import { pHit } from "../dice.mjs";
import { pNet } from "../tactics.mjs";
import { getModel } from "./registry.mjs";
import { lostTurnValue } from "./control.mjs";
import { guardReg, packOnly, liveFlag } from "./shared.mjs";

/* ------------------------------------------------------------------ protocol (c.flags / extra hooks) */
export const PROTOCOL = {
  flags: {
    "flags.maxPush[attr]": "number of pushes allowed for that attribute (default 1). Talents Coordinated/Mighty/Cunning/Formidable/Insightful/Compelling set 2.",
    "flags.pushBlock[]": "array of predicates (c, roll) => true when pushing is forbidden right now (Overconfident). Engine: no push if any returns true.",
    "flags.nextRollBonus": "dice banked for the NEXT roll of this combatant (Tactical Support +2/six, Commander +1/six, Warning Call). Engine adds and clears it, expires at end of round via flags.nextRollBonusRound.",
    "flags.helpBonus": "dice a helper gives with the help rule (default 1; Supportive = 2).",
    "flags.initiativeDraws": "cards drawn per round (Fast Reflexes 2). Engine may instead call the chooseInitiative hook.",
    "flags.disabledSources[] / flags.disabledPowers[]": "power sources / power names currently unusable (Gear Dependent, Power Loss, Super Suit, Alternate Form, Item Dependent). Use powerDisabled(c, power).",
    "flags.mustFight / flags.noSurrender": "Bloodlust: never flees, never accepts surrender, keeps attacking until broken or all enemies out.",
    "flags.sharpSlugfest": "Deadly Strike: slugfest attacks inflict sharp damage.",
    "flags.critImmuneBelow": "Impervious: critical injuries have no effect unless the final result is >= this number (12).",
    "flags.immuneStunts[]": "stunt ids the combatant is immune to (Impervious: 'deadly-hit').",
    "flags.stealthySurprisePenalty": "Stealthy: dice penalty the defenders get on the INTUITION roll against a surprise attack.",
    "flags.noResolveRecovery": "Reliant while the craving is unsatisfied.",
  },
  hooks: {
    "chooseInitiative(c, {draw(n)->cards, previous, round}, ctx) -> {card, returned[], stress}": "Fast Reflexes (draw 2 keep best) / Combat Veteran (pay 1 stress, keep last round's card).",
    "critRoll(c, {role:'attacker'|'victim', roll()}, ctx) -> number": "Killer (attacker rolls twice keeps higher) / Lucky Break (victim rolls twice keeps lower).",
    "adjustPushStress(c, {stress}, ctx) -> number": "Indomitable: ignore all stress from one pushed roll once per session.",
  },
  interruptResults: {
    "{defense:{type:'block'|'dodge', attr, free:true, bonus?, for?, counterattack?}}": "engine makes the defence roll WITHOUT spending the quick action (Defensive, Warning Call) and may allow a counterattack (Deflection).",
    "{redirect: combatant}": "the attack hits that combatant instead (Guardian, Discretion).",
  },
  offerExtensions: {
    "stressPaid": "true when run() already applied offer.stress through api.stress (engine must not charge it again).",
    "valid(state, c, target)": "optional extra target filter (altitude restrictions of vehicle weapons).",
    "hintDice": "informational dice bonus, already contributed through diceBonus hooks (do not add it again).",
  },
};

/* ------------------------------------------------------------------ tiny helpers */
const ATTRS = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
const SLUG = new Set(["slugfest", "charge", "grapple"]);
const MENTAL = ["reason", "intuition", "presence"];
const PHYS = ["fighting", "agility", "strength"];

export const tname = (t) => (typeof t === "string" ? t : t?.name);
export const hasTalent = (c, n) => (c.talents ?? []).some((t) => tname(t) === n);
export const talentCount = (c, n) => (c.talents ?? []).filter((t) => tname(t) === n).length;
export const drawbackOf = (c, n) => (c.drawbacks ?? []).find((d) => (typeof d === "string" ? d : d?.name) === n);
const dnote = (d) => (d && typeof d === "object" ? d.note : undefined);

const flags = (c) => (c.flags ??= {});
const tdg = (c) => (flags(c).tdg ??= { once: {} });
const once = (c, key) => { const s = tdg(c); if (s.once[key]) return false; s.once[key] = true; return true; };
const A = (state, ctx) => state?.api ?? ctx?.api;
const quickLeft = (c) => (c.turn?.quick ?? 0) > 0;       // MOD-TALENTS: the core's turn.quick = REMAINING quick actions
const fullLeft = (c) => (c.turn?.full ?? 0) > 0;
const alive = (x) => x && !x.dead && !x.broken;
const slugDamage = (c) => c.slugfestDamageOverride ?? Math.ceil((c.attrs?.strength ?? 0) / 2) + (c.slugfestBonus ?? 0);
export { slugDamage };
const sumBonus = (c, n) => (c.flags?.[n] ? c.flags[n] : 0);

export function atkKind(roll) {
  if (roll.attackKind) return roll.attackKind;
  if (roll.offer?.attackKind) return roll.offer.attackKind;
  if (roll.kind === "attack" && roll.attackerKind) return roll.attackerKind;
  if (roll.kind === "attack") return roll.attr === "fighting" ? "slugfest" : roll.attr === "strength" ? "charge" : roll.attr === "agility" ? "shooting" : null;
  return null;
}

/* which defences a combatant may use against an attack kind (book: slugfest blocked, shooting dodged, charge dodged only; talents widen it) */
export function defenceTypes(c, kind, event = {}) {
  const k = kind === "power" ? (event.defenceAs ?? "shooting") : kind;
  const out = [];
  if (k === "slugfest" || k === "grapple") { out.push("block"); if (hasTalent(c, "Duck & Weave")) out.push("dodge"); }
  else if (k === "charge") out.push("dodge");
  else if (k === "shooting") { out.push("dodge"); if (hasTalent(c, "Deflection")) out.push("block"); }
  return out;
}

export function stat(c, which, n) {
  const o = c[which];
  const before = o.max;
  o.max += n;
  if (o.value >= before) o.value = o.max; /* a full bar stays full */
  else o.value = Math.min(o.value, o.max);
}

export function powerDisabled(c, power) {
  const f = c.flags ?? {};
  return !!((f.disabledSources ?? []).some((s) => s === "*" || s === power.source) || (f.disabledPowers ?? []).includes(power.name));
}
const disableSource = (c, s) => { const f = flags(c); f.disabledSources ??= []; if (!f.disabledSources.includes(s)) f.disabledSources.push(s); };
const enableSource = (c, s) => { const f = flags(c); f.disabledSources = (f.disabledSources ?? []).filter((x) => x !== s); };
function sourceOf(c, d) {
  const n = dnote(d);
  return d?.source ?? (n && typeof n === "object" ? n.source : undefined) ?? (typeof n === "string" && n ? n : undefined) ?? c.powers?.find((p) => p.source)?.source ?? "*";
}

/* halve the highest `n` of the given attributes (round up); ties are broken so that mental scores are halved before physical ones */
export function halveTop(c, pool, n) {
  const order = ["presence", "intuition", "reason", "strength", "agility", "fighting"];
  const names = pool.slice().sort((a, b) => (c.attrs[b] - c.attrs[a]) || (order.indexOf(a) - order.indexOf(b))).slice(0, n);
  const before = {};
  for (const a of names) { before[a] = c.attrs[a]; c.attrs[a] = Math.ceil(c.attrs[a] / 2); }
  return before;
}
function recalcDerived(c, before) {
  const hp = (a) => Math.ceil((a.fighting + a.agility + a.strength) / 2);
  const rs = (a) => Math.ceil((a.reason + a.intuition + a.presence) / 2);
  const old = { ...c.attrs, ...before };
  const dH = hp(c.attrs) - hp(old), dR = rs(c.attrs) - rs(old);
  c.health.max += dH; c.health.value = Math.min(c.health.value, c.health.max);
  c.resolve.max += dR; c.resolve.value = Math.min(c.resolve.value, c.resolve.max);
  const dS = Math.ceil(c.attrs.strength / 2) - Math.ceil(old.strength / 2);
  // MOD-TALENTS: Slugfest Damage = ceil(STR / 2) + bonus already follows STRENGTH; only an explicit override has to be shifted by hand
  if (c.slugfestDamageOverride != null) c.slugfestDamageOverride = Math.max(0, c.slugfestDamageOverride + dS);
  return { dH, dR, dS };
}
/* put a combatant in a "reduced" form and remember how to undo it (Alternate Form, Super Suit, Item Dependent) */
function reduceForm(c, key, pool, n, source) {
  const f = flags(c);
  if (f[key]) return false;
  const before = halveTop(c, pool, n);
  const d = recalcDerived(c, before);
  f[key] = { before, ...d };
  if (source) disableSource(c, source);
  return true;
}
function restoreForm(c, key, source) {
  const f = flags(c), r = f[key];
  if (!r) return false;
  for (const [a, v] of Object.entries(r.before)) c.attrs[a] = v;
  c.health.max -= r.dH; c.resolve.max -= r.dR; if (c.slugfestDamageOverride != null) c.slugfestDamageOverride = Math.max(0, c.slugfestDamageOverride - r.dS);
  delete f[key];
  if (source) enableSource(c, source);
  return true;
}

const effArmor = (t, hit) => (hit?.bypassArmor ? 0 : hit?.armorHalve ? Math.ceil((t.armor ?? 0) / 2) : (t.armor ?? 0));
export { effArmor };

/* ------------------------------------------------------------------ weapon / armor / tool tables (book ch.4 Weapons, Body Armor, General Gear) */
/* bonus = dice bonus, damage = base Damage, range = [min,max] zones (null = slugfest only), cost = Cost rating (R = restricted) */
export const WEAPONS = {
  "Blunt melee weapon": { bonus: 1, damage: 2, range: null, cost: 1 },
  "Sharp melee weapon": { bonus: 1, damage: 2, range: null, sharp: true, cost: 1 },
  "Pepper Spray": { bonus: 2, damage: 1, range: [0, 0], stun: true, cost: 1 },
  "Taser": { bonus: 1, damage: 2, range: [0, 0], stun: true, cost: 2 },
  "Handgun": { bonus: 1, damage: 2, range: [0, 1], sharp: true, cost: 2 },
  "Shotgun": { bonus: 2, damage: 2, range: [0, 1], cost: 3 },
  "Submachine gun": { bonus: 1, damage: 2, range: [0, 2], fullAuto: true, sharp: true, cost: 3, restricted: true },
  "Hunting rifle": { bonus: 1, damage: 3, range: [1, 8], sharp: true, cost: 3 },
  "Assault rifle": { bonus: 1, damage: 3, range: [0, 4], fullAuto: true, sharp: true, cost: 4, restricted: true },
  "Sniper rifle": { bonus: 2, damage: 3, range: [1, 10], sharp: true, noMovement: true, cost: 4, restricted: true },
  "Plasma rifle": { bonus: 2, damage: 3, range: [0, 3], fullAuto: true, cost: 6, restricted: true },
  "Hand grenade": { bonus: 0, damage: 3, range: [0, 1], singleUse: true, area: true, cost: 2, restricted: true },
  "Smoke grenade": { bonus: 0, damage: 0, range: [0, 1], singleUse: true, smoke: true, cost: 2 },
  "Machinegun": { bonus: 2, damage: 3, range: [1, 6], fullAuto: true, sharp: true, noMovement: true, cost: 5, restricted: true },
  "Rocket launcher": { bonus: 0, damage: 5, range: [1, 4], singleUse: true, area: true, cost: 4, restricted: true },
  "Cruise missile": { bonus: 0, damage: 9, range: null, strategic: true, area: true, mounted: true, singleUse: true, cost: 7, restricted: true },
  "Nuclear missile": { bonus: 0, damage: 12, range: null, strategic: true, area: true, mounted: true, singleUse: true, cost: 8, restricted: true },
  /* vehicle weapons table */
  "Autocannon": { bonus: 2, damage: 4, range: [1, 10], fullAuto: true, sharp: true, mounted: true, cost: 5, restricted: true },
  "Tank cannon": { bonus: 1, damage: 6, range: [1, 20], area: true, mounted: true, cost: 6, restricted: true },
  "Plasma cannon": { bonus: 2, damage: 7, range: [1, 8], mounted: true, cost: 7, restricted: true },
  "Flamethrower": { bonus: 1, damage: 2, range: [0, 1], area: true, fire: 9, mounted: true, cost: 4, restricted: true },
  "Tactical missile launcher": { bonus: 2, damage: 7, range: [1, 30], area: true, mounted: true, only: "ground", cost: 6, restricted: true },
  "Air-to-air missile launcher": { bonus: 2, damage: 6, range: [1, 100], mounted: true, only: "aerial", cost: 6, restricted: true },
  "Ship laser": { bonus: 1, damage: 8, range: [0, 0], fullAuto: true, mounted: true, only: "space", cost: 7, restricted: true },
  "Turbolaser battery": { bonus: 2, damage: 9, range: [0, 0], fullAuto: true, mounted: true, only: "space", cost: 8, restricted: true },
  "Energy torpedo": { bonus: 1, damage: 10, range: [0, 0], mounted: true, only: "space", cost: 8, restricted: true },
};
export const ARMORS = {
  "Kevlar vest": { rating: 1, penalties: {}, cost: 2 },
  "Riot gear": { rating: 2, penalties: { intuition: -2 }, cost: 3, restricted: true },
  "Archaic armor": { rating: 2, penalties: { agility: -2, intuition: -2 }, cost: 3 },
};
/* tools: purpose strings are what the engine/scenario passes as roll.purpose */
export const TOOLS = {
  "Tools, general": { attr: "reason", bonus: 1, purposes: ["repair"], cost: 1 },
  "Tools, armor": { attr: "reason", bonus: 2, purposes: ["repair-armor"], cost: 2 },
  "Tools, weapons": { attr: "reason", bonus: 2, purposes: ["repair-weapon"], cost: 2 },
  "Tools, ground vehicle": { attr: "reason", bonus: 2, purposes: ["repair-ground-vehicle"], cost: 2 },
  "Tools, aerial vehicle": { attr: "reason", bonus: 2, purposes: ["repair-aerial-vehicle"], cost: 3 },
  "First aid kit": { attr: "reason", bonus: 1, purposes: ["stabilize"], cost: 2 },
  "Medical instruments": { attr: "reason", bonus: 2, purposes: ["stabilize"], needsTalent: "Medic", cost: 3 },
  "Laboratory instruments": { attr: "reason", bonus: 2, purposes: ["lab"], cost: 4 },
  "Drone, personal": { attr: "intuition", bonus: 2, purposes: ["observe"], cost: 3 },
  "Supercomputer": { attr: "reason", bonus: 2, purposes: ["computer"], cost: 5, notCarried: true },
  "Binoculars": { attr: "intuition", bonus: 2, purposes: ["spot-distance"], cost: 2 },
};
/* gear that is data only in a combat simulation */
export const INERT_GEAR = {
  "Comic book collection": { cost: 1, note: "Once per day, a few minutes: recover 1 Resolve (modelled as c.flags.comicBookResolve for the between-scene recovery step)." },
  "Handcuffs": { cost: 1, breakFree: -2 },
  "Electronic restraints": { cost: 2, breakFree: -3 },
  "Nano tracer": { cost: 3, detect: -3 },
  "Computer": { cost: 3 },
  "Compact mechanical gills (C.M.G.)": { cost: 4 },
};

/* the armor actually worn: book says only one armor at a time, so the best rating counts (ties: first listed) */
export function wornArmor(c) {
  let best = null;
  for (const g of c.gear ?? []) {
    const spec = ARMORS[g.name];
    if (!spec && g.kind !== "armor") continue;
    const rating = g.armor ?? spec?.rating ?? 0;
    if (!best || rating > best.rating) best = { item: g, rating, penalties: spec?.penalties ?? {} };
  }
  return best;
}

/* ------------------------------------------------------------------ attack profiles + a best-effort local attack resolver */
export function weaponProfile(item) {
  const s = WEAPONS[item.name];
  if (!s) return null;
  const range = item.range ?? s.range;
  return {
    id: `weapon:${item.name}`, label: item.name, source: "gear", item,
    kind: range ? "shooting" : "slugfest", attackKind: range ? "shooting" : "slugfest",
    attr: range ? "agility" : "fighting", bonus: s.bonus ?? 0, damage: item.damage ?? s.damage, sharp: item.sharp ?? !!s.sharp,
    range: range ?? [0, 0], fullAuto: !!s.fullAuto, area: !!s.area, singleUse: !!s.singleUse, stun: !!s.stun, noMovement: !!s.noMovement,
    only: s.only, strategic: !!s.strategic, smoke: !!s.smoke, fire: s.fire,
  };
}
export function unarmedProfile(c) {
  return { id: "unarmed", label: "Unarmed slugfest", source: "body", kind: "slugfest", attackKind: "slugfest", attr: "fighting", bonus: 0, damage: slugDamage(c), sharp: !!c.flags?.sharpSlugfest, range: [0, 0] };
}
export function attackProfiles(c) {
  const out = [unarmedProfile(c)];
  for (const g of c.gear ?? []) {
    if (g.spent) continue;
    const p = weaponProfile(g);
    if (p && !p.strategic && !p.smoke) out.push(p);
  }
  for (const p of c.flags?.attackProfiles ?? []) out.push({ attackKind: p.kind, ...p }); /* other effect files may push their own */
  return out;
}
const meleeProfiles = (c) => attackProfiles(c).filter((p) => p.kind === "slugfest" && p.id !== undefined);
const rangedProfiles = (c) => attackProfiles(c).filter((p) => p.kind === "shooting");

const targetAllowed = (profile, t) => {
  if (!profile.only) return true;
  const alt = t.alt ?? 0;
  if (profile.only === "ground") return alt === 0;
  if (profile.only === "aerial") return alt >= 1 && alt <= 2;
  if (profile.only === "space") return alt >= 3;
  return true;
};

export function* modelsOf(c) {
  for (const t of c.talents ?? []) { const m = getModel("talent", tname(t)); if (m) yield [m, {}]; }
  for (const d of c.drawbacks ?? []) { const m = getModel("drawback", typeof d === "string" ? d : d.name); if (m) yield [m, { drawback: d }]; }
  for (const g of c.gear ?? []) { const m = getModel("gear", g.name); if (m) yield [m, { item: g }]; }
  for (const p of c.powers ?? []) {
    for (const b of p.boosts ?? []) { const m = getModel("boost", b); if (m) yield [m, { level: p.level, power: p, boosts: p.boosts, limits: p.limits }]; }
    for (const l of p.limits ?? []) { const m = getModel("limit", l); if (m) yield [m, { level: p.level, power: p, boosts: p.boosts, limits: p.limits }]; }
  }
}

export function expectedDamage(c, t, profile, poolExtra = 0) {
  const pool = (c.attrs?.[profile.attr] ?? 0) + (profile.bonus ?? 0) + poolExtra;
  return pHit(pool) * Math.max(0, profile.damage - (t.armor ?? 0));
}

/* best-effort local attack. A real engine exposes api.attack(c, target, profile) which does defence, stunts, hooks; we delegate when present. */
export function runAttack(state, c, target, profile, mods = {}) {
  const api = state.api;
  if (typeof api.attack === "function") {
    // MOD-TALENTS: the core wants the weapon bonus as spec.dice (the hooks add Hard Hitter / Sniper / Rapid Fire on top), and the model has to mark single-use weapons spent
    if (profile.singleUse && profile.item) profile.item.spent = true;
    if (profile.noMovement) flags(c).noMoveThisRound = true;
    const stunHit = profile.stun ? (st, att, t, info) => {            // STUN effect (Taser, Pepper Spray): the Stun stunt for free when damage gets through
      if (!(info?.h?.taken > 0) || t.huge || !(t.health.value > 0 || t.kind === "minions")) return;
      const sv = api.roll(t, t.attrs.presence, { kind: "resist", attr: "presence", push: "never", passive: true });
      if (sv.sixes < 1) api.addStatus(t, { id: "stunned", rounds: 1, data: { by: att.id, via: profile.label } });
    } : undefined;
    return api.attack(c, target, { ...profile, ...mods, dice: (profile.bonus ?? 0) + (mods.dice ?? 0), ...(stunHit ? { onHit: stunHit } : {}) });
  }
  const enemies = () => api.enemiesOf(c).filter((e) => alive(e));
  let targets = [target];
  if (profile.area) targets = api.inZone(target.zone).filter((x) => !x.dead);
  else if (profile.fullAuto) {
    const mates = enemies().filter((e) => e !== target && e.zone === target.zone);
    const base = (c.attrs[profile.attr] ?? 0) + profile.bonus + (mods.dice ?? 0);
    let bestK = 1, bestV = -1;
    for (let k = 1; k <= mates.length + 1; k++) { const v = k * pHit(base - (k - 1)); if (v > bestV) { bestV = v; bestK = k; } }
    targets = [target, ...mates.slice(0, bestK - 1)];
  }
  let pool = (c.attrs[profile.attr] ?? 0) + (profile.bonus ?? 0) + (mods.dice ?? 0);
  const dist = api.distance ? api.distance(c, target) : 0;
  if (profile.range && dist < profile.range[0]) pool -= 3;
  if (profile.fullAuto && targets.length > 1) pool -= targets.length - 1;
  if (profile.singleUse && profile.item) profile.item.spent = true;
  if (profile.noMovement) flags(c).noMoveThisRound = true;
  const res = api.roll(c, Math.max(1, pool), { kind: "attack", attr: profile.attr, push: "auto", target, attackKind: profile.kind, offer: profile });
  const out = { attacker: c, profile, sixes: res.sixes, hit: false, hits: [] };
  if (res.sixes < 1) { fireResolved(state, c, out); return out; }
  out.hit = true;
  const extras = res.sixes - 1;
  const rollDesc = { kind: "attack", attr: profile.attr, target, offer: profile, attackKind: profile.kind, sixes: res.sixes };
  const hits = targets.map((t) => ({ target: t, hit: { amount: profile.damage, kind: profile.kind, sharp: profile.sharp || (SLUG.has(profile.kind) && !!c.flags?.sharpSlugfest), bypassArmor: false, from: c, stress: 0 } }));
  const primary = hits[0];
  const ar = { attacker: c, target, kind: profile.kind, sixes: res.sixes, extras, hit: primary.hit, profile, stunts: [] };
  {
    const opts = [{ id: "double-damage", label: "Double Damage", cost: 1, apply: (s, a) => { a.hit.amount *= 2; } }];
    for (const [m, ctx] of modelsOf(c)) for (const o of m.stuntBonus?.(c, rollDesc, ctx) ?? []) opts.push(o);
    let left = api.stuntsAllowed === false ? 0 : extras;
    const chosen = new Set();
    /* zero-cost options (Piercing Strike) need no extra 6 */
    for (const o of opts.filter((x) => (x.cost ?? 1) === 0 && (x.stress ?? 0) <= (c.resolve?.value ?? 0))) if (o.id === "piercing-strike" && (target.armor ?? 0) > 0) { chosen.add(o.id); o.apply(state, ar, api); ar.stunts.push(o.id); }
    while (left > 0) {
      const paid = opts.filter((o) => !chosen.has(o.id) && (o.cost ?? 1) === 1);
      const fw = paid.find((o) => o.id === "find-weakness" && (target.armor ?? 0) >= 2 && primary.hit.amount > (target.armor ?? 0) / 2);
      const pick = fw ?? paid.find((o) => o.id === "double-damage") ?? paid[0];
      if (!pick) break;
      chosen.add(pick.id); pick.apply(state, ar, api); ar.stunts.push(pick.id); left--;
    }
  }
  for (const h of hits) {
    const r = api.hit(h.target, h.hit);
    out.hits.push({ target: h.target, taken: r?.taken ?? 0, broken: !!r?.broken });
    if (profile.stun && (r?.taken ?? 0) > 0 && !h.target.huge) {
      const sv = api.roll(h.target, h.target.attrs.presence, { kind: "resist", attr: "presence", push: "never" });
      if (sv.sixes < 1) api.addStatus(h.target, { id: "stunned", rounds: 1, data: { by: c.id, via: profile.label } });
    }
  }
  out.hit = true;
  fireResolved(state, c, out);
  return out;
}
function fireResolved(state, c, result) {
  for (const [m, ctx] of modelsOf(c)) m.onAttackResolved?.(c, result, state, ctx);
}
export function newlyBroken(c, result, state) {
  if (!result) return 0;
  if (result.attacker && result.attacker !== c) return 0;                  // MOD-TALENTS: onAttackResolved also fires for the defender
  if (Array.isArray(result.targets) && state?.byId) return result.targets.filter((x) => x.broken && state.byId.get(x.id)?.side !== c.side).length;
  if (Array.isArray(result.hits)) return result.hits.filter((h) => h?.broken && h.target?.side !== c.side).length;
  if (Array.isArray(result.brokenTargets)) return result.brokenTargets.filter((t) => t.side !== c.side).length;
  return result.broken || result.hit?.broken ? 1 : 0;
}

/* [audit] STUN weapons (Taser, Pepper Spray): the Stun stunt fires when damage gets through and the target fails a PRESENCE resist; it costs the target its next turn */
function stunValue(st, cc, t, p, hint = 0) {
  if (!p.stun || t.huge || !(t.health?.value > 0 || t.kind === "minions") || (t.statuses ?? []).some((x) => x.id === "stunned")) return 0;
  const pool = (cc.attrs?.[p.attr] ?? 0) + (p.bonus ?? 0) + hint;
  const through = p.damage - (t.armor ?? 0) > 0 ? pHit(pool) : 0;
  return through * Math.pow(5 / 6, Math.max(1, t.attrs?.presence ?? 1)) * lostTurnValue(st, t);
}

const profileOffer = (c, p, over = {}) => ({
  id: `${over.idPrefix ?? "attack"}:${p.id}`, label: over.label ?? p.label, cost: over.cost ?? "full", kind: "attack", attr: p.attr, dice: 0, hintDice: (p.bonus ?? 0) + (over.hint ?? 0),
  targets: "enemy", range: p.range ?? [0, 0], attackKind: p.kind, extraAction: false, stress: 0,
  valid: (st, cc, t) => targetAllowed(p, t),
  score: (st, cc, t) => stunValue(st, cc, t, p, over.hint ?? 0) - (typeof over.penalty === "function" ? over.penalty(st, cc, t) : over.penalty ?? 0) + expectedDamage(cc, t, p, over.hint ?? 0) * (p.area ? 1 + 0.5 * Math.max(0, st.api.inZone(t.zone).filter((x) => x.side !== cc.side && !x.dead).length - 1) - 1.5 * st.api.inZone(t.zone).filter((x) => x.side === cc.side && x !== cc).length : 1),
  run: (st, cc, t) => {
    if (!targetAllowed(p, t)) return { skipped: "target not allowed for this weapon" };
    if (p.noMovement && cc.flags?.movedThisRound) return { skipped: "no movement weapon after moving" };
    over.before?.(st, cc);
    try { return runAttack(st, cc, t, p, over.mods); } finally { over.after?.(st, cc); }
  },
});

/* [audit] what keeping the quick action for a dodge/block is worth (the tactics module's incomingFor, kept in step with it): the damage the most dangerous enemy that still acts
   would lose to our defence, times saveQuickWeight 0.5. Zero when we hold no spare quick action (the aim burns the only one) or nobody can reach us. */
function keptQuickValue(st, cc) {
  if (!quickLeft(cc)) return 0;
  const api = st.api; let worst = 0;
  for (const e of api.enemiesOf(cc)) {
    if (!alive(e) || (e.flags?.turnsLeft ?? 1) <= 0) continue;
    const dist = api.distance ? api.distance(e, cc) : 0;
    for (const o of api.offers(e, { all: true })) {
      if (o.kind !== "attack") continue;
      const sp = o.spec ?? {}, dmg = sp.damage ?? o.damage ?? 0, attr = sp.attr ?? o.attr ?? "agility";
      if (dmg <= 0 || dist > (sp.range ? sp.range[1] : 0) + (api.moveZones ? api.moveZones(e) : 1)) continue;
      const block = (sp.kind ?? o.attackKind) === "slugfest" || attr === "fighting";
      const pool = (e.attrs[attr] ?? 0) + (sp.dice ?? o.dice ?? 0);
      let v = defenceValue(cc, { pool, damage: dmg }, block ? "block" : "dodge", 0);
      if (block) v += pNet(Math.max(1, cc.attrs.fighting ?? 1), pool, 1) * Math.max(0, slugDamage(cc) - (e.armor ?? 0)) * 0.6;       // a won block is a free counterattack (as in the tactics module)
      worst = Math.max(worst, v);
    }
  }
  return 0.5 * worst;
}

/* [F3] the shooting attacks of POWERS (Blast, Fire Control, Telekinesis hurl, Snare, Cold/Magnetism shots ...): Rapid Fire and Sniper apply to ANY shooting attack (book), not only to gear.
   The power models' own full-action shooting offers are collected here and re-offered as the Rapid Fire (quick, -2 dice) / Sniper (aim first, +2 dice) variants. */
const isPowerShot = (o) => !!o && typeof o.run === "function" && o.cost === "full" && !o.interrupt && !o.auto && (o.shooting === true || o.spec?.kind === "shooting" || o.attackKind === "shooting");
function powerShotOffers(c, state, ctx) {
  const api = A(state, ctx), out = [];
  const nul = (c.statuses ?? []).find((x) => x.id === "nullified");
  for (const p of c.powers ?? []) {
    if (powerDisabled(c, p) || nul?.data?.names?.includes(p.name)) continue;
    const m = getModel("power", p.name); if (!m?.offers) continue;
    let list; try { list = m.offers(c, state, { level: p.level ?? "basic", boosts: p.boosts ?? [], limits: p.limits ?? [], item: p, api }); } catch (e) { continue; }
    for (const o of list ?? []) if (isPowerShot(o)) out.push(o);
  }
  return out;
}
const aimPool = (c, o) => Math.max(0, (c.attrs?.[o.attr ?? "agility"] ?? 0) + (o.dice ?? 0));
const scaled = (c, o, st, cc, t, d) => { const base = typeof o.score === "function" ? o.score(st, cc, t) : 1; const a = aimPool(cc, o); return base * (pHit(Math.max(0, a + d)) / Math.max(1e-6, pHit(a))); };
function powerRapidOffers(c, state, ctx) {
  return powerShotOffers(c, state, ctx).map((o) => ({ ...o, id: `rapid-fire:${o.id}`, label: `Rapid Fire: ${o.label}`, cost: "quick", hintDice: (o.hintDice ?? 0) - 2,
    score: (st, cc, t) => scaled(c, o, st, cc, t, -2) - 0.05,
    run: (st, cc, t, api) => { flags(cc).rapidFire = true; try { return o.run(st, cc, t, api); } finally { flags(cc).rapidFire = false; } } }));
}
function powerAimedOffers(c, state, ctx) {
  return powerShotOffers(c, state, ctx).map((o) => ({ ...o, id: `sniper:${o.id}`, label: `Aimed shot: ${o.label}`, hintDice: (o.hintDice ?? 0) + 2,
    score: (st, cc, t) => scaled(c, o, st, cc, t, 2) - keptQuickValue(st, cc),
    run: (st, cc, t, api) => { sacrificeQuick(cc); flags(cc).aimed = true; try { return o.run(st, cc, t, api); } finally { flags(cc).aimed = false; } } }));
}

/* spend the quick action of the round (Hard Hitter, Sniper): returns false if it is already gone */
function sacrificeQuick(c) {
  if (!quickLeft(c)) return false;
  c.turn.quick = Math.max(0, c.turn.quick - 1);
  c.turn.spentQuick = (c.turn.spentQuick ?? 0) + 1;
  if (!quickLeft(c)) c.turn.interruptsLeft = 0;
  return true;
}

/* ------------------------------------------------------------------ rally helpers (Second Wind, Medic, Motivator) */
const critValue = (x) => (typeof x === "number" ? x : x?.n ?? x?.roll ?? x?.value ?? x?.result ?? 0);       // MOD-TALENTS: the core stores crit records as { n, id }
export const canRally = (t) => !!t && t.broken && !t.dead && !t.flags?.ko && !t.flags?.noRally && !(t.crits ?? []).some((x) => critValue(x) >= 9);
function rally(api, rollerC, t, attr, bonus, label) {
  const r = api.roll(rollerC, Math.max(1, (rollerC.attrs[attr] ?? 0) + bonus), { kind: "other", attr, push: "auto", target: t, purpose: "rally" });
  if (r.sixes > 0) {
    api.heal(t, r.sixes);
    if (t.health.value > 0) { t.broken = false; }
  }
  return { rally: label, sixes: r.sixes, target: t.id };
}
const brokenAllies = (state, c, ctx) => A(state, ctx).alliesOf(c, { all: true }).filter(canRally);       // MOD-TALENTS: broken allies are not "standing": ask for all
const stress1 = (api, c, n = 1) => api.stress(c, n);

/* AI hint for a defence offer: expected damage prevented (the same binomial maths as the tactics module); ev.pool/damage come from the declared attack */
function defenceValue(who, ev, type, bonus) {
  const attr = type === "block" ? "fighting" : "agility";
  const pool = Math.max(1, ev.pool ?? 4), dpool = Math.max(1, (who.attrs[attr] ?? 1) + bonus);
  const dmg = Math.max(0, (ev.damage ?? 2) - (who.armor ?? 0));
  return (pNet(pool, 0, 1) - pNet(pool, dpool, 1)) * dmg;
}

/* ------------------------------------------------------------------ TALENTS */
const T = {};
const pushTalent = (attr) => ({
  modelled: "full", notes: `Can push any ${attr.toUpperCase()} roll twice (book); the pack encodes this as maxPush.${attr} +2, read as a total of 2 pushes. Stress for the second re-roll is the engine's push logic.`,
  prepare(c) { if (!once(c, "push:" + attr)) return; const m = (flags(c).maxPush ??= {}); m[attr] = Math.max(m[attr] ?? 1, 2); },
  needs: ["engine honours c.flags.maxPush[attr] (>=2 allows a second push)"],
});
T["Coordinated"] = pushTalent("agility");
T["Mighty"] = pushTalent("strength");
T["Cunning"] = pushTalent("reason");
T["Formidable"] = pushTalent("fighting");
T["Insightful"] = pushTalent("intuition");
T["Compelling"] = pushTalent("presence");

T["Determined"] = { notes: "Max Resolve +2 per copy, up to 5 copies (book). Listed duplicates stack; current Resolve rises only if the bar was full.",
  prepare(c) { if (!once(c, "determined")) return; const n = Math.min(5, talentCount(c, "Determined")); stat(c, "resolve", 2 * n); },
  needs: ["adapter must hand over BASE max Resolve (without this bonus), otherwise it is counted twice"] };
T["Durable"] = { notes: "Max Health +2 per copy, up to 5 copies (book).",
  prepare(c) { if (!once(c, "durable")) return; const n = Math.min(5, talentCount(c, "Durable")); stat(c, "health", 2 * n); },
  needs: ["adapter must hand over BASE max Health (without this bonus)"] };
T["Windfall"] = { notes: "Resources +2 per copy (stat only, no combat effect).", ignored: ["no combat effect"],
  prepare(c) { if (!once(c, "windfall")) return; const n = talentCount(c, "Windfall"); c.stats.resources = (c.stats.resources ?? 0) + 2 * n; } };
T["Renowned"] = { notes: "Reputation +3 (stat only, no combat effect).", ignored: ["no combat effect"],
  prepare(c) { if (!once(c, "renowned")) return; c.stats.reputation = (c.stats.reputation ?? 0) + 3; } };

T["Evasive"] = { notes: "+2 dice to AGILITY rolls to dodge.",
  diceBonus(c, r) { return r.kind === "dodge" && (r.attr ?? "agility") === "agility" ? 2 : 0; } };
T["Charger"] = { notes: "+2 dice to the STRENGTH roll of a charge attack.",
  diceBonus(c, r) { return r.kind === "attack" && atkKind(r) === "charge" ? 2 : 0; } };
T["Bigger They Are"] = { notes: "+2 dice to slugfest attacks (read: slugfest, charge) against a huge target. The pack ships the effect disabled and as +2 Slugfest DAMAGE; the book says dice, the simulator applies +2 dice whenever the target is huge.",
  diceBonus(c, r) { return r.kind === "attack" && SLUG.has(atkKind(r)) && r.target?.huge ? 2 : 0; } };
T["Subdue"] = { notes: "+2 dice to a grapple attack and to the grappler's roll to resist breaking free.",
  diceBonus(c, r) { return (r.kind === "attack" && atkKind(r) === "grapple") || (r.purpose === "hold-grapple") ? 2 : 0; } };
T["Sharp-Tongued"] = { notes: "+2 dice to PRESENCE rolls for action banter.",
  diceBonus(c, r) { return r.kind === "banter" ? 2 : 0; } };
T["Hard Hitter"] = { notes: "+2 dice to a plain slugfest attack if the quick action of the round is sacrificed. Modelled as offers that consume the quick action (and with it every interrupt) and switch c.flags.hardHitter on during the roll; the pack ships it disabled.",
  diceBonus(c, r) { return c.flags?.hardHitter && r.kind === "attack" && atkKind(r) === "slugfest" ? 2 : 0; },
  offers(c, state, ctx) {
    if (!quickLeft(c) || !fullLeft(c)) return [];
    return meleeProfiles(c).map((p) => profileOffer(c, p, { idPrefix: "hard-hitter", label: `Hard Hitter: ${p.label}`, hint: 2, penalty: keptQuickValue,       // [audit] the sacrificed quick action (no block, no interrupt) is priced like the tactics module prices a kept dodge/block
      before: (st, cc) => { sacrificeQuick(cc); flags(cc).hardHitter = true; }, after: (st, cc) => { flags(cc).hardHitter = false; } }));
  } };
T["Martial Arts"] = { notes: "Unarmed slugfest attack as a quick action at -2 dice (pack: -2 Slugfest damage, disabled; book: dice). Only unarmed, so only the body profile is offered.",
  diceBonus(c, r) { return c.flags?.martialArts && r.kind === "attack" && atkKind(r) === "slugfest" ? -2 : 0; },
  offers(c) {
    if (!quickLeft(c)) return [];
    return [profileOffer(c, unarmedProfile(c), { idPrefix: "martial-arts", label: "Martial Arts (quick)", cost: "quick", hint: -2,
      before: (st, cc) => { flags(cc).martialArts = true; }, after: (st, cc) => { flags(cc).martialArts = false; } })];
  } };
T["Rapid Fire"] = { notes: "Shooting attack as a quick action at -2 dice (pack: bonus.agility -2, disabled). Applies to every shooting attack: gear weapons AND the shooting offers of powers (Blast, Fire Control, Telekinesis hurl, Snare ... collected from the power models) [F3]; not to slugfest, charge or interrupt shots.",
  diceBonus(c, r) { return c.flags?.rapidFire && r.kind === "attack" && atkKind(r) === "shooting" ? -2 : 0; },
  offers(c, state, ctx) {
    if (!quickLeft(c)) return [];
    return [...rangedProfiles(c).map((p) => profileOffer(c, p, { idPrefix: "rapid-fire", label: `Rapid Fire: ${p.label}`, cost: "quick", hint: -2,
      before: (st, cc) => { flags(cc).rapidFire = true; }, after: (st, cc) => { flags(cc).rapidFire = false; } })), ...powerRapidOffers(c, state, ctx)];
  } };
T["Sniper"] = { notes: "Spend the quick action aiming right before a shooting attack on the same turn: +2 dice. Offer = full-action shot that also consumes the quick action (pack: bonus.agility +2, disabled). Applies to gear weapons AND to the shooting offers of powers [F3].",
  diceBonus(c, r) { return c.flags?.aimed && r.kind === "attack" && atkKind(r) === "shooting" ? 2 : 0; },
  onTurnEnd(c) { flags(c).aimed = false; },
  offers(c, state, ctx) {
    if (!quickLeft(c) || !fullLeft(c)) return [];
    return [...rangedProfiles(c).map((p) => profileOffer(c, p, { idPrefix: "sniper", label: `Aimed shot: ${p.label}`, hint: 2, penalty: keptQuickValue,       // [audit] the aim costs the quick action: priced like the tactics module prices a kept dodge
      before: (st, cc) => { sacrificeQuick(cc); flags(cc).aimed = true; }, after: (st, cc) => { flags(cc).aimed = false; } })), ...powerAimedOffers(c, state, ctx)];
  } };

T["Find Weakness"] = { notes: "Slugfest stunt (one extra 6): halve the target's Armor, rounded up. Only plain slugfest attacks (charge and grapple have restricted stunt lists).",
  stuntBonus(c, r) {
    if (r.kind !== "attack" || atkKind(r) !== "slugfest") return [];
    return [{ id: "find-weakness", label: "Find Weakness (halve Armor)", cost: 1, apply(state, ar) { ar.hit.armorHalve = true; } }];
  },
  needs: ["api.hit honours hit.armorHalve (armor = ceil(armor / 2))"] };
T["Killer"] = { notes: "When you inflict a critical injury roll twice and choose; the sim keeps the higher (worse for the victim) result.",
  critRoll(c, { role, roll }) { if (role !== "attacker") return roll(); return Math.max(roll(), roll()); },
  needs: ["engine calls critRoll hook with role 'attacker'/'victim'"] };
T["Lucky Break"] = { notes: "When you suffer a critical injury you may re-roll once and choose; the sim keeps the lower result.",
  critRoll(c, { role, roll }) { if (role !== "victim") return roll(); return Math.min(roll(), roll()); },
  needs: ["engine calls critRoll hook with role 'attacker'/'victim'"] };
T["Merciless"] = { notes: "Regain 1 Resolve each time you cause an enemy to be broken (each broken enemy counts).",
  onAttackResolved(c, result, state) { const n = newlyBroken(c, result, state); if (n > 0 && state?.api) state.api.recoverResolve(c, n); },
  needs: ["onAttackResolved result carries hits[{target,broken}] (or broken / hit.broken)"] };
T["Resilience"] = { notes: "Damage to Health may be turned into stress, 1 stress per damage point removed, never when Resolve is 0. The sim converts as many points as Resolve allows (always when the hit would break it, otherwise keeping 1 Resolve in reserve). Armor is subtracted first by assuming c.armor is the armor in force.",
  modifyIncoming(c, hit, ctx) {
    if (!(c.resolve?.value > 0) || c.broken) return hit;
    const api = ctx?.api;
    const armorNow = ctx?.api?.armorOf ? ctx.api.armorOf(c, hit) : (c.armor ?? 0);       // MOD-TALENTS: all armor sources (gear, statuses, hooks)
    const afterArmor = Math.max(0, hit.amount - (hit.bypassArmor ? 0 : (hit.armorHalve ? Math.ceil(armorNow / 2) : armorNow)));
    if (afterArmor <= 0) return hit;
    const wouldBreak = afterArmor >= c.health.value;
    const spare = wouldBreak ? c.resolve.value : Math.max(0, c.resolve.value - 1);
    const n = Math.min(afterArmor, spare);
    if (n <= 0) return hit;
    hit.amount -= n;
    hit.resilience = n;
    if (api) api.stress(c, n);
    return hit;
  },
  needs: ["modifyIncoming receives ctx.api; armorBonus gear is not seen here (c.armor only)"] };

T["Duck & Weave"] = { notes: "May dodge slugfest attacks (and grapples) as well as shooting attacks (AGILITY, quick interrupt).",
  interrupts(c, state, ev) {
    if (ev.type !== "attacked" || (ev.target && ev.target !== c) || !quickLeft(c)) return [];
    if (!(ev.kind === "slugfest" || ev.kind === "grapple")) return [];
    if (c.attrs.agility <= c.attrs.fighting) return [];          // MOD-TALENTS: AI hint - a dodge only beats the ordinary block (which can counterattack) with the better attribute
    return [{ id: "duck-weave", label: "Duck & Weave (dodge slugfest)", cost: "quick", kind: "defend", attr: "agility", dice: 0, targets: "self", range: null, stress: 0, score: () => defenceValue(c, ev, "dodge", 0) - 0.1,
      run: () => ({ defense: { type: "dodge", attr: "agility" } }) }];
  },
  needs: ["interrupt result {defense:{type,attr}} is rolled by the engine"] };
T["Deflection"] = { notes: "May block shooting attacks (FIGHTING, quick interrupt) and counterattack when out-rolling the attacker.",
  interrupts(c, state, ev) {
    if (ev.type !== "attacked" || (ev.target && ev.target !== c) || !quickLeft(c) || ev.kind !== "shooting") return [];
    return [{ id: "deflection", label: "Deflection (block shooting)", cost: "quick", kind: "defend", attr: "fighting", dice: 0, targets: "self", range: null, stress: 0,
      run: () => ({ defense: { type: "block", attr: "fighting", counterattack: true } }) }];
  },
  needs: ["interrupt result {defense:{type,attr,counterattack}} is rolled by the engine"] };
T["Defensive"] = { notes: "When attacked, pay 1 stress to block or dodge without using an action; repeatable while Resolve lasts. Block/dodge availability follows the attack kind (Duck & Weave / Deflection widen it).",
  interrupts(c, state, ev, ctx) {
    if (ev.type !== "attacked" || (ev.target && ev.target !== c) || c.broken || !(c.resolve?.value >= 1)) return [];
    return defenceTypes(c, ev.kind, ev).map((type) => ({ id: `defensive-${type}`, label: `Defensive ${type} (1 stress, free)`, cost: "free", kind: "defend", attr: type === "block" ? "fighting" : "agility",
      dice: 0, targets: "self", range: null, stress: 1, stressPaid: true,
      score: (st, cc) => defenceValue(cc, ev, type, 0) + (quickLeft(cc) ? 0.4 : 0) - 0.5,          // MOD-TALENTS: hint = damage prevented + the quick action saved - the stress paid
      run: (st, cc) => { A(st, ctx).stress(cc, 1); return { defense: { type, attr: type === "block" ? "fighting" : "agility", free: true } }; } }));
  },
  needs: ["engine rolls the defence from the interrupt result and honours stressPaid"] };

T["Fast Reflexes"] = { notes: "Draw two initiative cards, keep the better (lower), shuffle the other back.",
  chooseInitiative(c, { draw }) { const [a, b] = draw(2); return a <= b ? { card: a, returned: [b], stress: 0 } : { card: b, returned: [a], stress: 0 }; },
  needs: ["engine calls chooseInitiative or reads flags.initiativeDraws"] };
T["Combat Veteran"] = { notes: "Pay 1 stress to keep last round's card instead of drawing. Sim keeps it when it is 5 or lower (the expected fresh card is 5.5, or 3 when it also has Fast Reflexes).",
  chooseInitiative(c, { draw, previous }, ) {
    const fr = hasTalent(c, "Fast Reflexes");
    if (previous != null && c.resolve?.value >= 1 && previous <= (fr ? 3 : 5)) return { card: previous, returned: [], stress: 1 };
    if (fr) { const [a, b] = draw(2); return a <= b ? { card: a, returned: [b], stress: 0 } : { card: b, returned: [a], stress: 0 }; }
    return { card: draw(1)[0], returned: [], stress: 0 };
  },
  needs: ["engine calls chooseInitiative(c,{draw,previous,round}) and applies the returned stress"] };

T["Indomitable"] = { notes: "Once per session ignore all stress from pushing a roll. The sim uses it the first time a push costs 2+ stress (or any stress while Resolve <= stress); `flags.indomitableUsed` persists across fights if the scenario keeps the combatant.",
  adjustPushStress(c, { stress }) {
    if (flags(c).indomitableUsed || stress <= 0) return stress;
    if (stress >= 2 || (c.resolve?.value ?? 0) <= stress) { flags(c).indomitableUsed = true; return 0; }
    return stress;
  },
  needs: ["engine calls adjustPushStress(c,{stress}) after each push"] };

T["Supportive"] = { notes: "Helpers give +2 dice instead of +1.", modelled: "partial", ignored: ["engine must read c.flags.helpBonus of the HELPER when computing help dice"],
  prepare(c) { if (!once(c, "sup")) return; flags(c).helpBonus = 1; }, needs: ["engine uses 1 + helper.flags.helpBonus (core reading): Supportive = +1 extra = 2 dice per help"] };       // MOD-TALENTS: extra die on top of the base 1
T["Stealthy"] = { notes: "Surprise attackers: defenders get -2 on the INTUITION roll only if the whole standing ambushing side is Stealthy (alone or with other Stealthy characters): flags.stealthySurprisePenalty is a live flag computed on read [F21].", modelled: "partial", ignored: ["only matters if the scenario starts with a surprise attack"],
  prepare(c) {
    if (!once(c, "st")) return;
    /* [F21] the penalty applies only when the Stealthy hero ambushes alone or with other Stealthy characters: live flag (static 2 without a fight state) */
    liveFlag(c, "stealthySurprisePenalty", (cc, st) => (st.combatants.filter((x) => x.side === cc.side && alive(x)).every((x) => hasTalent(x, "Stealthy")) ? 2 : 0), 2);
  }, needs: ["engine applies flags.stealthySurprisePenalty to defenders' surprise rolls"] };

T["Warning Call"] = { notes: "Quick interrupt: an attacked ally within hearing range (same/adjacent zone) blocks or dodges for free and gets +2 dice (the owner spends the quick action).",
  modelled: "partial", ignored: ["engine has to ask allies' models for interrupts when somebody else is attacked (event.target)"],
  interrupts(c, state, ev, ctx) {
    const tgt = ev.target;
    if (ev.type !== "attacked" || !tgt || tgt === c || tgt.side !== c.side || c.broken || !quickLeft(c)) return [];
    const api = A(state, ctx);
    if ((api?.distance?.(c, tgt) ?? 0) > 1) return [];
    const types = defenceTypes(tgt, ev.kind, ev);
    if (!types.length) return [];
    return [{ id: "warning-call", label: "Warning Call", cost: "quick", kind: "buff", attr: null, dice: 2, targets: "ally", range: [0, 1], stress: 0, score: () => defenceValue(tgt, ev, types[0], 2) - 0.2,
      run: () => ({ defense: { type: types[0], attr: types[0] === "block" ? "fighting" : "agility", bonus: 2, for: tgt } }) }];      // MOD-TALENTS: the warner spends the quick action, the ally rolls (+2) without spending theirs
  },
  needs: ["event.target = attacked combatant; engine requests interrupts from the target's allies"] };

T["Guardian"] = { notes: "Quick interrupt: an ally in your zone is attacked; roll FIGHTING (slugfest) or AGILITY (shooting); on a success you take the hit instead.",
  interrupts(c, state, ev, ctx) {
    const tgt = ev.target;
    if (ev.type !== "attacked" || !tgt || tgt === c || tgt.side !== c.side || tgt.zone !== c.zone || c.broken || !quickLeft(c)) return [];
    const attr = ev.kind === "shooting" || ev.kind === "power" ? "agility" : "fighting";
    return [{ id: "guardian", label: "Guardian (take the hit)", cost: "quick", kind: "defend", attr, dice: 0, targets: "ally", range: [0, 0], stress: 0,
      score: () => (tgt.health.value <= (ev.damage ?? 2) + 1 && c.health.value > tgt.health.value ? 4 : -1),          // MOD-TALENTS: only worth it for a weaker ally who would be broken
      run: (st, cc) => { const r = A(st, ctx).roll(cc, cc.attrs[attr], { kind: "other", attr, push: "auto", purpose: "guardian" }); return r.sixes > 0 ? { redirect: cc, sixes: r.sixes } : { failed: true }; } }];
  },
  needs: ["event.target + engine honours {redirect}"] };
T["Discretion"] = { notes: "When attacked with an ally in the zone: PRESENCE roll (no action), 1 stress per use, success makes the ally the target. Picks the toughest unbroken ally.",
  interrupts(c, state, ev, ctx) {
    if (ev.type !== "attacked" || (ev.target && ev.target !== c) || c.broken || !(c.resolve?.value >= 1)) return [];
    const api = A(state, ctx);
    const allies = api.alliesOf(c).filter((a) => a !== c && a.zone === c.zone && alive(a));
    if (!allies.length) return [];
    const pick = allies.slice().sort((x, y) => (y.health.value + (y.armor ?? 0)) - (x.health.value + (x.armor ?? 0)))[0];
    return [{ id: "discretion", label: `Discretion (redirect to ${pick.name ?? pick.id})`, cost: "free", kind: "defend", attr: "presence", dice: 0, targets: "ally", range: [0, 0], stress: 1, stressPaid: true,
      score: () => 6 * (1 - c.health.value / Math.max(1, c.health.max)),
      run: (st, cc) => { const a = A(st, ctx); a.stress(cc, 1); const r = a.roll(cc, cc.attrs.presence, { kind: "other", attr: "presence", push: "auto", purpose: "discretion" }); return r.sixes > 0 ? { redirect: pick, sixes: r.sixes } : { failed: true }; } }];
  },
  needs: ["engine honours {redirect}"] };

T["Second Wind"] = { notes: "When broken, rally yourself with STRENGTH instead of PRESENCE (book text: no bonus dice; full action, 1 Health per 6; not after a crit of 9+). The +2 dice come from the pack description only [F13]: offered with state.options.packOnly.secondWindBonus (default off).",
  offers(c, state, ctx) {
    if (!canRally(c)) return [];
    const bonus = packOnly(state, "secondWindBonus") ? 2 : 0;
    return [{ id: "second-wind", label: "Second Wind (rally self)", cost: "full", kind: "heal", attr: "strength", dice: bonus, targets: "self", range: null, stress: 0, usableWhileBroken: true, score: () => 100,
      run: (st, cc) => rally(A(st, ctx), cc, cc, "strength", bonus, "second-wind") }];
  },
  needs: ["engine asks offers() of broken combatants on their turn"] };
T["Medic"] = { notes: "+2 dice to REASON rolls to stabilize; rally a broken character in your zone with REASON instead of PRESENCE (full action).",
  diceBonus(c, r) { return r.purpose === "stabilize" && (r.attr ?? "reason") === "reason" ? 2 : 0; },
  offers(c, state, ctx) {
    if (!fullLeft(c)) return [];
    const down = brokenAllies(state, c, ctx).filter((a) => a.zone === c.zone);
    return down.length ? [{ id: "medic-rally", label: "Medic: rally with REASON", cost: "full", kind: "heal", attr: "reason", dice: 0, targets: "ally", brokenTargets: true, range: [0, 0], stress: 0, score: (s, cc, t) => 20 + t.health.max,
      valid: (s, cc, t) => canRally(t) && t.zone === cc.zone,
      run: (st, cc, t) => (canRally(t) ? rally(A(st, ctx), cc, t, "reason", 0, "medic") : { skipped: true }) }] : [];
  } };
T["Motivator"] = { notes: "Rally ANOTHER broken character as a quick action with +2 dice (PRESENCE).",
  offers(c, state, ctx) {
    if (!quickLeft(c)) return [];
    const down = brokenAllies(state, c, ctx).filter((a) => a !== c);
    return down.length ? [{ id: "motivator-rally", label: "Motivator: rally (quick, +2)", cost: "quick", kind: "heal", attr: "presence", dice: 2, targets: "ally", brokenTargets: true, range: [0, 1], stress: 0, score: (s, cc, t) => 22 + t.health.max,
      valid: (s, cc, t) => canRally(t) && t !== cc,
      run: (st, cc, t) => (canRally(t) ? rally(A(st, ctx), cc, t, "presence", 2, "motivator") : { skipped: true }) }] : [];
  } };

T["Leader"] = { notes: "Full action, 1 stress, PRESENCE roll: every ally you can communicate with (same or adjacent zone), not yourself, regains Resolve equal to the 6s rolled.",
  offers(c, state, ctx) {
    if (!fullLeft(c) || !(c.resolve?.value >= 1)) return [];
    const api = A(state, ctx);
    const team = api.alliesOf(c).filter((a) => a !== c && !a.dead && (api.distance(c, a) <= 1));
    const missing = team.reduce((s, a) => s + Math.max(0, a.resolve.max - a.resolve.value), 0);
    if (missing <= 0) return [];
    return [{ id: "leader", label: "Leader: rousing speech", cost: "full", kind: "buff", attr: "presence", dice: 0, targets: "self", range: null, stress: 1, stressPaid: true,
      score: (st, cc) => team.reduce((sum, a) => sum + Math.min(a.resolve.max - a.resolve.value, 1.2 * cc.attrs.presence / 6) * 0.5 * (a.stressedOut ? 2.2 : 1), 0) - 0.35,          // [audit] same scale as the tactics "recover" offer (0.5 per Resolve, x2.2 for an ally who is stressed out), minus ~0.35 for the stress
      run: (st, cc) => {
        const a = A(st, ctx); a.stress(cc, 1);
        const r = a.roll(cc, cc.attrs.presence, { kind: "other", attr: "presence", push: "auto", purpose: "leader" });
        if (r.sixes > 0) for (const m of team) a.recoverResolve(m, r.sixes);
        return { sixes: r.sixes, allies: team.length };
      } }];
  } };
T["Inspiration"] = { notes: "Quick action: take up to 5 stress to restore the same amount of Resolve to a communicating ally (same/adjacent zone). Sim moves min(5, ally's missing Resolve, own Resolve).",
  offers(c, state, ctx) {
    if (!quickLeft(c) || !(c.resolve?.value >= 1)) return [];
    const api = A(state, ctx);
    const cand = api.alliesOf(c).filter((a) => a !== c && !a.dead && api.distance(c, a) <= 1 && a.resolve.max - a.resolve.value > 0);
    return cand.length ? [{ id: "inspiration", label: "Inspiration (transfer Resolve)", cost: "quick", kind: "buff", attr: null, dice: 0, targets: "ally", range: [0, 1], stress: 0, stressPaid: true,
      valid: (s, cc, t) => t !== cc && t.resolve.max - t.resolve.value > 0,
      score: (s, cc, t) => Math.min(5, t.resolve.max - t.resolve.value, cc.resolve.value) * 0.3,       // MOD-TALENTS: a transfer, not a gain: small hint
      run: (st, cc, t) => { const a = A(st, ctx); const n = Math.min(5, t.resolve.max - t.resolve.value, cc.resolve.value); if (n <= 0) return { skipped: true }; a.stress(cc, n); a.recoverResolve(t, n); return { moved: n }; } }] : [];
  } };
T["Commander"] = { notes: "Give orders (PRESENCE) as a QUICK action instead of a full action; each 6 gives the ally +1 die on one roll later in the round (banked as flags.nextRollBonus).",
  offers(c, state, ctx) {
    if (!quickLeft(c)) return [];
    const allies = A(state, ctx).alliesOf(c).filter((a) => a !== c && alive(a));
    return allies.length ? [{ id: "commander-orders", label: "Commander: give orders (quick)", cost: "quick", kind: "buff", attr: "presence", dice: 0, targets: "ally", range: [0, 1], stress: 0,
      valid: (s, cc, t) => t !== cc && alive(t),
      score: (s, cc, t) => (t.attrs.fighting + t.attrs.agility) * 0.15 * (1 + pHit(cc.attrs.presence)),
      run: (st, cc, t) => {
        const r = A(st, ctx).roll(cc, cc.attrs.presence, { kind: "other", attr: "presence", push: "auto", purpose: "orders" });
        if (r.sixes > 0) { const f = flags(t); f.nextRollBonus = (f.nextRollBonus ?? 0) + r.sixes; f.nextRollBonusRound = st.round; }
        return { orders: r.sixes, ally: t.id };
      } }] : [];
  },
  needs: ["engine adds + clears flags.nextRollBonus on the ally's next roll"] };
T["Tactical Support"] = { notes: "Stunt on any roll in an action scene: each 6 spent gives an ally in the same/adjacent zone +2 dice on its next attribute roll (one stunt option per eligible ally, so several 6s can be spread).",
  stuntBonus(c, r, ctx) {
    const api = ctx?.api ?? r.api;
    if (!api) return [];
    const allies = api.alliesOf(c).filter((a) => a !== c && alive(a) && api.distance(c, a) <= 1);
    return allies.map((a) => ({ id: `tactical-support:${a.id}`, label: `Tactical Support -> ${a.name ?? a.id}`, cost: 1,
      apply(state) { const f = flags(a); f.nextRollBonus = (f.nextRollBonus ?? 0) + 2; f.nextRollBonusRound = state?.round; } }));
  },
  needs: ["stuntBonus must be called with ctx.api (the engine ctx carries api)"] };

/* knowledge / social talents: bonus dice only when the roll carries a matching purpose */
const SUBJECTS = { "Knowledgeable (Social Sciences)": "social sciences", "Knowledgeable (Humanities)": "humanities", "Knowledgeable (Natural Sciences)": "natural sciences",
  "Knowledgeable (Esoteric Lore)": "esoteric lore", "Knowledgeable (Technology)": "technology", "Knowledgeable (Current Events)": "current events" };
for (const [name, subject] of Object.entries(SUBJECTS)) {
  T[name] = { notes: `+3 dice to REASON rolls to recall/find/understand information on ${subject} (roll.purpose 'knowledge', roll.subject contains it).`, modelled: "partial", ignored: ["only relevant to challenges / information rolls"],
    diceBonus(c, r) { return r.purpose === "knowledge" && (r.attr ?? "reason") === "reason" && String(r.subject ?? "").toLowerCase().includes(subject) ? 3 : 0; } };
}
T["Knowledgeable"] = { notes: "+3 dice to REASON rolls on one chosen subject (c.flags.knowledgeSubjects, or any subject when none is given).", modelled: "partial", ignored: ["only relevant to challenges / information rolls"],
  diceBonus(c, r) {
    if (r.purpose !== "knowledge" || (r.attr ?? "reason") !== "reason") return 0;
    const subs = c.flags?.knowledgeSubjects;
    return !r.subject || !subs || subs.some((s) => String(r.subject).toLowerCase().includes(String(s).toLowerCase())) ? 3 : 0;
  } };
T["Streetwise"] = { notes: "+2 PRESENCE to find shady-district information (purpose 'streetwise') and +2 INTUITION to spot a surprise attack (purpose 'surprise').", modelled: "partial", ignored: ["restricted-item purchases / loans not simulated"],
  diceBonus(c, r) { return (r.purpose === "streetwise" && r.attr === "presence") || (r.purpose === "surprise" && r.attr === "intuition") ? 2 : 0; } };
T["Manipulator"] = { notes: "+2 PRESENCE to coerce, cheat or deceive (purpose 'manipulate').", modelled: "partial", ignored: ["social only"],
  diceBonus(c, r) { return r.purpose === "manipulate" && (r.attr ?? "presence") === "presence" ? 2 : 0; } };
T["Menacing"] = { notes: "Threatening uses STRENGTH instead of PRESENCE with +2 dice (purpose 'threaten'; c.flags.threatenAttr = 'strength').", modelled: "partial", ignored: ["social only"],
  prepare(c) { if (!once(c, "men")) return; flags(c).threatenAttr = "strength"; },
  diceBonus(c, r) { return r.purpose === "threaten" ? 2 : 0; } };
T["Pilot"] = { notes: "+2 dice to AGILITY rolls for piloting or driving (roll.purpose 'pilot' or roll.vehicle).", modelled: "partial", ignored: ["vehicle handling only"],
  diceBonus(c, r) { return (r.purpose === "pilot" || r.vehicle) && (r.attr ?? "agility") === "agility" ? 2 : 0; } };

for (const n of ["Analysis", "Investigator", "Unconventional Wisdom", "Loner"]) {
  T[n] = { modelled: "none", ignored: ["out-of-combat information / rest talent, no effect in an action scene"], notes: n === "Loner" ? "Rest-based Resolve recovery (PRESENCE rating in minutes, all in hours) without a social scene; flagged as c.flags.loner for the between-scenes step." : "Questions to the GM after a roll; nothing to simulate.",
    prepare(c) { if (n === "Loner" && once(c, "loner")) flags(c).loner = true; } };
}

/* ------------------------------------------------------------------ DRAWBACKS */
const D = {};
D["Phobic"] = { modelled: "partial", notes: "While exposed (c.flags.phobiaExposed or note.exposed) a PRESENCE roll at the start of each turn; failure loses the turn and the interrupts until the next turn.", ignored: ["when the phobia is present is a scenario input"],
  onTurnStart(c, state, ctx) {
    const d = drawbackOf(c, "Phobic"), n = dnote(d);
    if (!(c.flags?.phobiaExposed || (n && typeof n === "object" && n.exposed))) return;
    const api = A(state, ctx);
    const r = api.roll(c, c.attrs.presence, { kind: "other", attr: "presence", push: "never", purpose: "phobia" });
    if (r.sixes < 1) { c.turn.full = 0; c.turn.quick = 0; c.turn.interruptsLeft = 0; api.addStatus(c, { id: "phobia-frozen", rounds: 1 }); api.log?.(`${c.name ?? c.id} freezes in fear`); }
  } };
D["Stranger"] = { modelled: "partial", notes: "-3 dice on PRESENCE rolls dealing with people who do not know you: applied to banter against enemies and to social rolls (roll.strangers !== false) unless c.flags.knownBy lists the target.", ignored: ["social only otherwise"],
  diceBonus(c, r) { return strangerPenalty(c, r); } };
D["Frightful"] = { modelled: "partial", notes: "-3 dice on PRESENCE rolls against people who do not know you, except intimidation (purpose 'intimidate' or 'threaten'). Banter against enemy strangers is not intimidation, so it takes the penalty.", ignored: ["negative first attitude of NPCs"],
  diceBonus(c, r) { return r.purpose === "intimidate" || r.purpose === "threaten" ? 0 : strangerPenalty(c, r); } };
function strangerPenalty(c, r) {
  if ((r.attr ?? "presence") !== "presence") return 0;
  const social = r.kind === "banter" ? r.target?.side !== c.side : (r.purpose === "social" || r.purpose === "persuade" || r.purpose === "manipulate") && r.strangers !== false;
  if (!social) return 0;
  if (r.target && (c.flags?.knownBy ?? []).includes(r.target.id)) return 0;
  return -3;
}
const sourceDrawback = (name, activeWhen) => ({
  modelled: "partial",
  prepare(c) {
    if (!once(c, name)) return;
    const d = drawbackOf(c, name), src = sourceOf(c, d);
    tdg(c)["src:" + name] = src;
    if (activeWhen(c)) disableSource(c, src);
  },
});
/* scenario helpers: switch a source off / on during a fight */
export function loseGear(c) { const src = tdg(c)["src:Gear Dependent"] ?? sourceOf(c, drawbackOf(c, "Gear Dependent")); flags(c).gearLost = true; disableSource(c, src); return src; }
export function regainGear(c) { const src = tdg(c)["src:Gear Dependent"] ?? sourceOf(c, drawbackOf(c, "Gear Dependent")); flags(c).gearLost = false; enableSource(c, src); return src; }
export function setPowerLoss(c, on) { const src = tdg(c)["src:Power Loss"] ?? sourceOf(c, drawbackOf(c, "Power Loss")); flags(c).powerLossActive = !!on; if (on) disableSource(c, src); else enableSource(c, src); return src; }
D["Gear Dependent"] = { ...sourceDrawback("Gear Dependent", (c) => !!c.flags?.gearLost), notes: "If the gadget source is lost/neutralized/destroyed (c.flags.gearLost) all powers of that source are disabled; attributes untouched. The source is note.source or the first power's source.", ignored: ["how the gear is lost (Disarm stunt etc.) is a scenario input"],
  needs: ["engine skips powers for which powerDisabled(c, power) is true"] };
D["Power Loss"] = { ...sourceDrawback("Power Loss", (c) => !!c.flags?.powerLossActive), notes: "While the loss condition holds (c.flags.powerLossActive) no power of the chosen source works.", ignored: ["the condition itself is a scenario input"], needs: ["engine skips powers for which powerDisabled(c, power) is true"] };
D["Bloodlust"] = { modelled: "partial", notes: "In combat you fight until broken or every enemy is out, never flee or take surrender. Flags only; the calm-down PRESENCE roll is exported as calmBloodlust().", ignored: ["friendly-fire is not simulated"],
  prepare(c) { if (!once(c, "bl")) return; const f = flags(c); f.mustFight = true; f.noSurrender = true; f.noFlee = true; }, needs: ["AI never retreats when flags.mustFight"] };
export function calmBloodlust(state, helper, berserk) {
  const api = state.api;
  const r = api.roll(helper, helper.attrs.presence, { kind: "other", attr: "presence", push: "auto", purpose: "calm" });
  if (r.sixes > 0) { flags(berserk).mustFight = false; flags(berserk).calmed = true; return { calmed: true }; }
  flags(berserk).mustAttackId = helper.id; return { calmed: false };
}
D["Overconfident"] = { notes: "Cannot push while Health is above half of max (rounded up). The pack ships a disabled placeholder; the sim applies the condition live.",
  prepare(c) { if (!once(c, "oc")) return; (flags(c).pushBlock ??= []).push((cc) => cc.health.value > Math.ceil(cc.health.max / 2)); },
  needs: ["engine checks every c.flags.pushBlock predicate before a push"] };
D["Cursed"] = { modelled: "partial", notes: "-3 dice on all attribute rolls while the curse is triggered (c.flags.curseActive); the pack ships this disabled. Stress-increase variant not simulated.", ignored: ["triggers are a scenario input"],
  diceBonus(c, r) { return c.flags?.curseActive && ["attack", "block", "dodge", "banter", "resist", "other", "objective"].includes(r.kind) ? -3 : 0; } };
D["Obsessed"] = { modelled: "partial", notes: "[F-obsessed] The penalty exists only WHEN THE HERO IS PRESENTED WITH THE OBJECT of the obsession (book), so it is OFF by default in a fight and applies only while c.flags.obsessionPresent === true: -3 dice to INTUITION rolls to notice anything else and -1 die to all rolls not involving the obsession (targets in c.flags.obsessionTargets, or roll.involvesObsession). The pack effect is wrong (-3 REASON, -1 INTUITION); the book (-3 INTUITION, -1 others) is followed.", ignored: ["what the obsession is stays a scenario input"],
  diceBonus(c, r) {
    if (c.flags?.obsessionPresent !== true || r.involvesObsession) return 0;
    if (r.target && (c.flags?.obsessionTargets ?? []).includes(r.target.id)) return 0;
    if (r.attr === "intuition" && ["spot", "notice", "surprise", "scan"].includes(r.purpose)) return -3;
    return -1;
  } };
D["Vulnerable"] = { modelled: "partial", notes: "Damage from the chosen source is doubled and Armor ignored. The source is note (string or {source}); a hit matches by hit.element / hit.tags / 'sharp'.", ignored: ["hit.element must be set by the attacking effect model"],
  modifyIncoming(c, hit) {
    const d = drawbackOf(c, "Vulnerable"), n = dnote(d);
    const src = String((n && typeof n === "object" ? n.source : n) ?? "").toLowerCase();
    if (!src) return hit;
    const tags = [hit.element, hit.kind, ...(hit.tags ?? []), hit.sharp ? "sharp" : null].filter(Boolean).map((x) => String(x).toLowerCase());
    if (tags.some((t) => t === src || t.includes(src))) { hit.amount *= 2; hit.bypassArmor = true; hit.vulnerable = true; }
    return hit;
  } };
D["Reliant"] = { modelled: "partial", notes: "Unsatisfied craving: each failed PRESENCE check is -1 die to all attribute rolls (cumulative, c.flags.reliantStacks), +1 stress when it fails, no Resolve recovery. Scenario sets the stacks.", ignored: ["timing in hours is outside an action scene"],
  diceBonus(c, r) { return -(c.flags?.reliantStacks ?? 0); },
  prepare(c) { if (!once(c, "rel")) return; if ((c.flags.reliantStacks ?? 0) > 0) c.flags.noResolveRecovery = true; } };
D["Hard Times"] = { notes: "Resources -2 per copy, minimum 1 (book text). The pack effect only subtracts 1 although its text says 2: the book number wins.",
  prepare(c) { if (!once(c, "ht")) return; const n = (c.drawbacks ?? []).filter((d) => (typeof d === "string" ? d : d?.name) === "Hard Times").length || 1; const cur = c.stats.resources; c.stats.resources = cur == null ? -2 * n : Math.max(1, cur - 2 * n); c.stats.resourcesFloor = 1; }, ignored: ["no combat effect"] };
D["Targeted"] = { modelled: "none", notes: "Story hook: a dangerous opponent hunts the hero. Nothing to simulate in a single fight.", ignored: ["story only"] };

/* Alternate Form: the sim starts in the alternate (powered) form. c.flags.normalForm = true starts in the weak form. */
const FORM_KEY_AF = "altForm", FORM_KEY_SUIT = "suitForm", FORM_KEY_ITEM = "itemLostForm";
D["Alternate Form"] = { modelled: "partial", notes: "Normal form: powers of the source off and the three highest attributes halved (ties: mental first), max Health/Resolve/Slugfest Damage recomputed; current scores only drop to the new max. Transforming back is a full action + 1 stress. Sim starts powered unless c.flags.normalForm.", ignored: ["the few-hours time limit of the alternate form"],
  prepare(c) { if (!once(c, "af")) return; const d = drawbackOf(c, "Alternate Form"); tdg(c).afSource = sourceOf(c, d); if (c.flags.normalForm) reduceForm(c, FORM_KEY_AF, ATTRS, 3, tdg(c).afSource); },
  offers(c, state, ctx) {
    if (!c.flags?.[FORM_KEY_AF] || !fullLeft(c) || !(c.resolve?.value >= 1)) return [];
    return [{ id: "alternate-form", label: "Transform into alternate form", cost: "full", kind: "buff", attr: null, dice: 0, targets: "self", range: null, stress: 1, stressPaid: true, score: () => 50,
      run: (st, cc) => { A(st, ctx).stress(cc, 1); restoreForm(cc, FORM_KEY_AF, tdg(cc).afSource); return { transformed: true }; } }];
  }, needs: ["engine skips powers for which powerDisabled(c, power) is true"] };
D["Super Suit"] = { modelled: "partial", notes: "Without the suit: powers of the source off and FIGHTING/AGILITY/STRENGTH halved (round up); donning is a full action. When broken, a roll of 6 on a d6 damages the suit: it must be repaired (REASON roll, full action) first. Sim starts suited unless c.flags.suitOff.", ignored: ["few-hours limit"],
  prepare(c) { if (!once(c, "ss")) return; const d = drawbackOf(c, "Super Suit"); tdg(c).ssSource = sourceOf(c, d); if (c.flags.suitOff || c.flags.suitDamaged) reduceForm(c, FORM_KEY_SUIT, PHYS, 3, tdg(c).ssSource); },
  onBroken(c, state, ctx) {
    if (c.flags[FORM_KEY_SUIT]) return;
    const api = A(state, ctx);
    const d = Math.floor(api.rng() * 6) + 1;
    if (d === 6) { c.flags.suitDamaged = true; reduceForm(c, FORM_KEY_SUIT, PHYS, 3, tdg(c).ssSource); }
  },
  offers(c, state, ctx) {
    if (!c.flags?.[FORM_KEY_SUIT] || !fullLeft(c)) return [];
    const api = A(state, ctx);
    if (c.flags.suitDamaged) return [{ id: "repair-suit", label: "Repair Super Suit (REASON)", cost: "full", kind: "utility", attr: "reason", dice: 0, targets: "self", range: null, stress: 0, score: () => 40,
      run: (st, cc) => { const r = api.roll(cc, cc.attrs.reason, { kind: "other", attr: "reason", push: "auto", purpose: "repair-armor" }); if (r.sixes > 0) cc.flags.suitDamaged = false; return { repaired: r.sixes > 0 }; } }];
    return [{ id: "don-suit", label: "Don Super Suit", cost: "full", kind: "buff", attr: null, dice: 0, targets: "self", range: null, stress: 0, score: () => 50,
      run: (st, cc) => { restoreForm(cc, FORM_KEY_SUIT, tdg(cc).ssSource); return { suited: true }; } }];
  }, needs: ["engine calls onBroken hooks and skips disabled powers"] };

/* ------------------------------------------------------------------ GEAR */
const G = {};
for (const name of Object.keys(WEAPONS)) {
  const s = WEAPONS[name];
  const strategic = !!s.strategic;
  G[name] = {
    gearKind: "weapon", modelled: strategic || s.smoke ? "partial" : s.fire || s.only ? "partial" : "full",
    notes: `Weapon table: Bonus ${s.bonus >= 0 ? "+" : ""}${s.bonus}, Damage ${s.damage}, Range ${s.range ? s.range.join("/") : "slugfest only"}${s.sharp ? ", sharp" : ""}${s.fullAuto ? ", full auto" : ""}${s.area ? ", area effect" : ""}${s.singleUse ? ", single use" : ""}${s.noMovement ? ", no movement" : ""}${s.stun ? ", STUN effect (applied automatically when damage gets through, as the Stun stunt)" : ""}. Melee weapons use FIGHTING (book), the pack lists STRENGTH.`,
    ignored: [
      ...(strategic ? ["strategic scale (600+ miles): never offered in a battle"] : []),
      ...(s.smoke ? ["Blocks vision in the zone: no vision model, no offer"] : []),
      ...(s.fire ? ["Intensity 9 fire left in the zone"] : []),
      ...(s.only === "space" ? ["ranges are in miles; modelled as same-zone attacks against orbit-altitude targets"] : []),
    ],
    offers(c, state, ctx) {
      const item = ctx?.item ?? (c.gear ?? []).find((g) => g.name === name);
      if (!item || item.spent) return [];
      const p = weaponProfile(item);
      if (!p || p.strategic || p.smoke) return [];
      if (p.noMovement && c.flags?.movedThisRound) return [];
      return [profileOffer(c, p)];
    },
    needs: strategic ? [] : ["api.attack(c,target,profile) with defence/stunts (a basic local resolver is used otherwise)", "engine honours c.flags.noMoveThisRound for no-movement weapons"],
  };
}
for (const name of Object.keys(ARMORS)) {
  const s = ARMORS[name];
  G[name] = {
    gearKind: "armor", notes: `Armor ${s.rating}${Object.entries(s.penalties).map(([a, v]) => `, ${v} dice on ${a.toUpperCase()}`).join("")}. Only the best worn armor counts (book).`,
    armorBonus(c, hit, ctx) { const w = wornArmor(c); if (!w || (ctx?.item && ctx.item !== w.item)) return 0; return w.rating; },
    diceBonus(c, r, ctx) { const w = wornArmor(c); if (!w || (ctx?.item && ctx.item !== w.item)) return 0; return (w.penalties[r.attr] ?? 0); },
    needs: ["engine takes the best armorBonus of all sources (and ignores it when hit.bypassArmor)"],
  };
}
for (const [name, s] of Object.entries(TOOLS)) {
  G[name] = {
    gearKind: "tool", modelled: "partial", ignored: ["repairs, lab work and observation are not simulated in combat; the dice bonus applies when a roll carries the matching purpose"],
    notes: `+${s.bonus} dice to ${s.attr.toUpperCase()} rolls with purpose ${s.purposes.join("/")}${s.needsTalent ? ` (needs the ${s.needsTalent} talent)` : ""}${s.notCarried ? " (cannot be carried into a fight)" : ""}. Only the best tool for a purpose counts.`,
    diceBonus(c, r, ctx) {
      if (!s.purposes.includes(r.purpose) || (r.attr ?? s.attr) !== s.attr) return 0;
      if (s.needsTalent && !hasTalent(c, s.needsTalent)) return 0;
      const best = (c.gear ?? []).filter((g) => TOOLS[g.name]?.purposes.some((p) => p === r.purpose) && (!TOOLS[g.name].needsTalent || hasTalent(c, TOOLS[g.name].needsTalent))).sort((x, y) => TOOLS[y.name].bonus - TOOLS[x.name].bonus)[0];
      return !best || best.name === name || (ctx?.item && best === ctx.item) ? s.bonus : 0;
    },
  };
}
G["Comic book collection"] = { gearKind: "tool", modelled: "partial", notes: "Once per day, a few minutes: recover 1 Resolve. Between scenes only; recorded as c.flags.comicBookResolve = 1.", ignored: ["outside action scenes"],
  prepare(c) { if (once(c, "comic")) flags(c).comicBookResolve = 1; } };
G["Handcuffs"] = { gearKind: "tool", modelled: "none", notes: "Breaking out needs a STRENGTH or AGILITY roll at -2 dice. Constant INERT_GEAR.Handcuffs.breakFree.", ignored: ["no restrain action in the simulator"] };
G["Electronic restraints"] = { gearKind: "tool", modelled: "none", notes: "Breaking out needs a STRENGTH or AGILITY roll at -3 dice.", ignored: ["no restrain action in the simulator"] };
G["Nano tracer"] = { gearKind: "tool", modelled: "none", notes: "Tracks a target unless found (INTUITION -3).", ignored: ["tracking is out of scope"] };
G["Computer"] = { gearKind: "tool", modelled: "none", notes: "Access to the internet and stored data.", ignored: ["no information model"] };
G["Compact mechanical gills (C.M.G.)"] = { gearKind: "tool", modelled: "none", notes: "Breathe underwater.", ignored: ["environment not simulated"] };

/* ------------------------------------------------------------------ generic BOOSTS and LIMITS (no specific power named) */
/* DEAD CODE, kept for reference only: Impervious, Plasticity, Deadly Strike, Piercing Strike, Toxic Strike, Sudden Strike and Quick Blast are implemented in the power models
   (attack-defense.mjs / modification-movement-sensory.mjs), which register BEFORE this file, so register() below skips these copies ('safe'): their hooks never run and
   nothing is double counted. They are NOT the live implementation: change the power model instead (a test checks that no copy is registered). */
const DEAD_COPIES = ["Impervious", "Plasticity", "Deadly Strike", "Piercing Strike", "Toxic Strike", "Sudden Strike", "Quick Blast"];
const B = {};
B["Impervious"] = { notes: "Critical injuries have no effect unless the result is 12+ (instantly fatal); immune to the Deadly Hit stunt.",
  prepare(c) { if (!once(c, "imp")) return; const f = flags(c); f.critImmuneBelow = 12; (f.immuneStunts ??= []).push("deadly-hit"); },
  needs: ["engine honours c.flags.critImmuneBelow and c.flags.immuneStunts"] };
B["Plasticity"] = { notes: "Armor 3 against kinetic attacks (fists, bullets), not fire or electricity. Kinetic = hit.element absent or kinetic/physical/slugfest/shooting; counts as an armor source (the single best armor applies).",
  armorBonus(c, hit) { const el = String(hit?.element ?? "").toLowerCase(); return !el || ["kinetic", "physical", "slugfest", "shooting"].includes(el) ? 3 : 0; },
  needs: ["engine takes the best armorBonus of all sources"] };
B["Deadly Strike"] = { notes: "Your slugfest attacks count as sharp (unlocks the Deadly Hit stunt).",
  prepare(c) { if (once(c, "ds")) flags(c).sharpSlugfest = true; }, needs: ["engine reads c.flags.sharpSlugfest when building a slugfest hit"] };
B["Piercing Strike"] = { notes: "After a slugfest hit, 1 stress ignores all armor (not Knockback damage). Exposed as a zero-cost option: used when the target has armor and Resolve is left.",
  stuntBonus(c, r) {
    if (r.kind !== "attack" || !SLUG.has(atkKind(r)) || !(c.resolve?.value >= 1)) return [];
    return [{ id: "piercing-strike", label: "Piercing Strike (1 stress, ignore armor)", cost: 0, stress: 1,
      auto: (state, att, t) => (t.armor ?? 0) > 0 || (state.api.armorOf?.(t) ?? 0) > 0,           // MOD-TALENTS: zero-cost stunt, used when the target wears armor
      apply(state, ar, api) { (api ?? state.api).stress(c, 1); ar.hit.bypassArmor = true; } }];
  } };
B["Toxic Strike"] = { modelled: "partial", notes: "A slugfest hit that deals damage poisons the target: each of its turns STRENGTH roll (no action) or 1 damage ignoring armor; ends on a success or when broken. Resolved at the start of the owner's round as an approximation of the target's turn.", ignored: ["resolved on the owner's round start, not the target's own turn"],
  onAttackResolved(c, result, state) {
    const kind = result?.profile?.kind ?? result?.kind;       // MOD-TALENTS: core results carry kind / targets[{id, taken}]
    if (!kind || !SLUG.has(kind) || (result.attacker && result.attacker !== c)) return;
    for (const h of result.hits ?? []) if (h.taken > 0 && !h.target.dead) state.api.addStatus(h.target, { id: "toxic", rounds: 99, data: { by: c.id } });
    for (const h of result.targets ?? []) { const tg = state.byId?.get(h.id); if (tg && h.taken > 0 && !tg.dead && tg.side !== c.side) state.api.addStatus(tg, { id: "toxic", rounds: 99, data: { by: c.id } }); }
  },
  onRoundStart(c, state) {
    const api = state.api;
    for (const e of api.enemiesOf(c)) {
      if (!api.hasStatus(e, "toxic") || e.broken || e.dead) continue;
      const r = api.roll(e, e.attrs.strength, { kind: "resist", attr: "strength", push: "never", purpose: "toxic" });
      if (r.sixes > 0) api.removeStatus(e, "toxic"); else api.hit(e, { amount: 1, kind: "toxic", sharp: false, bypassArmor: true, from: c, stress: 0 });
    }
  }, needs: ["statuses survive between rounds; hasStatus/removeStatus by id"] };
B["Sudden Strike"] = { notes: "When attacked in slugfest: 1 stress, quick interrupt, slugfest attack on a target in reach before the attack resolves; counts as the quick action.",
  interrupts(c, state, ev, ctx) {
    if (ev.type !== "attacked" || (ev.target && ev.target !== c) || !["slugfest", "grapple", "charge"].includes(ev.kind) || !quickLeft(c) || !(c.resolve?.value >= 1) || !ev.attacker) return [];
    const api = A(state, ctx);
    if (api.distance(c, ev.attacker) > 0 && ev.kind !== "charge") return [];
    const p = meleeProfiles(c).sort((a, b) => b.damage + b.bonus - a.damage - a.bonus)[0];
    return [{ id: "sudden-strike", label: "Sudden Strike", cost: "quick", kind: "attack", attr: "fighting", dice: 0, targets: "enemy", range: [0, 0], stress: 1, stressPaid: true, attackKind: "slugfest", score: () => expectedDamage(c, ev.attacker, p),
      run: (st, cc) => { A(st, ctx).stress(cc, 1); return runAttack(st, cc, ev.attacker, p); } }];
  } };
B["Quick Blast"] = { notes: "When targeted by a shooting attack: 1 stress, quick interrupt, own shooting attack on the shooter before it resolves. Uses the best ranged profile (gear or c.flags.attackProfiles).",
  interrupts(c, state, ev, ctx) {
    if (ev.type !== "attacked" || (ev.target && ev.target !== c) || ev.kind !== "shooting" || !quickLeft(c) || !(c.resolve?.value >= 1) || !ev.attacker) return [];
    const api = A(state, ctx), d = api.distance(c, ev.attacker);
    const p = rangedProfiles(c).filter((x) => d >= 0 && d <= x.range[1]).sort((a, b) => b.damage + b.bonus - a.damage - a.bonus)[0];
    if (!p) return [];
    return [{ id: "quick-blast", label: "Quick Blast", cost: "quick", kind: "attack", attr: "agility", dice: 0, targets: "enemy", range: p.range, stress: 1, stressPaid: true, attackKind: "shooting", score: () => expectedDamage(c, ev.attacker, p),
      run: (st, cc) => { A(st, ctx).stress(cc, 1); return runAttack(st, cc, ev.attacker, p); } }];
  } };

const L = {};
L["Item Dependent"] = { modelled: "partial", notes: "If the item is lost (c.flags.itemLost) the three highest attributes are halved (round up, ties: mental first), max Health/Resolve/Slugfest Damage recomputed; current scores only drop to the new maximum.", ignored: ["losing the item is a scenario input"],
  prepare(c) { if (!once(c, "itemdep")) return; if (c.flags.itemLost) reduceForm(c, FORM_KEY_ITEM, ATTRS, 3, null); } };

/* ------------------------------------------------------------------ power sources: data only (the registry has no source kind) */
export const POWER_SOURCES = [
  "Freak accident", "Mysterious enhancements", "Extragalactic meteorite", "Magical legacy", "Martian physiology", "Spellcasting", "Mystical artifact", "Strange curse",
  "Experimental formula", "Artificial being", "Chi enlightenment", "Atlantean physiology", "Peerless skill", "Genetic recoding", "Mutation", "Enhanced clone physiology",
  "Stellar transformation", "Celestial endowment", "Shadowforce infusion", "Divine avatar", "Ley line connection", "Ingenious creation", "Scientific genius", "Half-Viltrumite physiology",
  "Techno-organic body", "Weapons proficiency", "Alien device", "Mythic heritage", "Superpowered bloodline", "Irradiated blood", "Vampirism", "Demonic physiology",
  "Extraterrestrial physiology", "Parasitic alien", "Cutting-edge inventions", "Otherworldly pact",
];
export const SOURCE_MODEL = { modelled: "full", notes: "A power source is flavour plus a grouping key: powers carry power.source, and Gear Dependent / Power Loss / Super Suit / Alternate Form disable all powers of one source (powerDisabled). No numbers of its own.", ignored: ["roleplay flavour"] };

/* ------------------------------------------------------------------ registration */
export const DEAD_GENERIC_COPIES = DEAD_COPIES;
export const GENERIC_BOOSTS = Object.keys(B);
export const GENERIC_LIMITS = Object.keys(L);
export const TALENT_NAMES = Object.keys(T);
export const DRAWBACK_NAMES = Object.keys(D);
export const GEAR_NAMES = Object.keys(G);

export default function register(reg0) {
  const reg = guardReg(reg0);      // F1: immobilised combatants get no shooting / slugfest offers (gear and talents included)
  const safe = (fn, kind, name, model) => { if (!getModel(kind, name)) fn(name, model); };
  for (const [n, m] of Object.entries(T)) safe(reg.registerTalent, "talent", n, m);
  for (const [n, m] of Object.entries(D)) safe(reg.registerDrawback, "drawback", n, m);
  for (const [n, m] of Object.entries(G)) safe(reg.registerGear, "gear", n, m);
  for (const [n, m] of Object.entries(B)) safe(reg.registerBoost, "boost", n, m);
  for (const [n, m] of Object.entries(L)) safe(reg.registerLimit, "limit", n, m);
}
