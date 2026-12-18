/* Effect models: CONTROL powers + their boosts and limits (see engine/CONTRACT.md).
   Numbers come from the book (ch.3 "Control Powers", ch.4 combat); prose is paraphrased only.

   Conventions used here (all listed under `needs` in control.coverage.json because the engine API has no equivalent):
   - Offer.stress is paid by the engine BEFORE run (assumption); stress that depends on the outcome is paid inside run.
   - Effects on other combatants are statuses with a data payload:
       data.dice   = { n, kinds?: [rollKind], exceptKinds?: [rollKind], once?: bool }   dice bonus (+/-) while the status lasts (see statusDice)
       data.armor  = n                                                                   armor source (see statusArmor)
     status ids: "stunned" {skipNextTurn, noInterrupts}, "immobilised" {breakAttr:"strength", breakCost:"full"}, "deceived" {forfeitNextFull},
     "burning" {intensity, ownerId, ticked:"owner"}, "ice-barrier" {armor}, "nullified" {levelIdx}, "power-negated" {forfeitAction},
     "darkness:<owner>" {noAttackOutside, exitRoll:"agility"}, "storm:<owner>" {moveCostsFull, moveRoll:"strength", shootingDice:-3},
     "low-gravity" {actionGate:"agility"}, "high-gravity" {moveCostsFull, moveRoll:"strength", noAerial}.
   - Everything is single-file and uses only ctx.api (CONTRACT) plus best-effort local helpers (local shot / dodge resolution). */
import { getModel, coverage } from "./registry.mjs";
import { route, knockback as zKnockback, WRECK, ALT } from "../zones.mjs";
import { pNet } from "../tactics.mjs";
import { guardReg } from "./shared.mjs";

/* ------------------------------------------------------------------ small helpers */
const LV = ["basic", "major", "massive", "monstrous"];
export const lvIdx = (l) => Math.max(0, LV.indexOf(l ?? "basic"));
const T = (arr, ctx) => arr[Math.min(lvIdx(ctx?.level), arr.length - 1)];
const hasB = (ctx, n) => !!ctx?.boosts?.includes(n);
const hasL = (ctx, n) => !!ctx?.limits?.includes(n);
const apiOf = (ctx, state) => ctx?.api ?? state?.api;
const live = (t) => !!t && !t.dead && !t.broken;
const MENTAL = ["reason", "intuition", "presence"];
const bestOf = (c, attrs) => attrs.reduce((b, a) => ((c.attrs?.[a] ?? 0) > (c.attrs?.[b] ?? 0) ? a : b), attrs[0]);
const pH = (n) => 1 - Math.pow(5 / 6, Math.max(0, n));
const spare = (c) => c.resolve?.value ?? 0;
const canStress = (c, n = 1) => n <= 0 || spare(c) > 0;          // book: stressed out = cannot voluntarily take stress
const quickLeft = (t) => (t.turn?.quick ?? 0) - (t.turn?.spentQuick ?? 0);
const uniq = (a) => [...new Set(a)];
const offer = (o) => ({ extraAction: false, stress: 0, dice: 0, range: null, targets: "self", ...o });
const D6 = (api) => 1 + Math.floor(api.rng() * 6);
const sixesOf = (api, n) => { let s = 0; for (let i = 0; i < n; i++) if (D6(api) === 6) s++; return s; };   // hazard rolls (no combatant)

/* exported helpers for the engine */
export const statusDice = (c, roll) => (c.statuses ?? []).reduce((sum, s) => {
  const d = s.data?.dice; if (!d) return sum;
  if (d.kinds && !d.kinds.includes(roll.kind)) return sum;
  if (d.exceptKinds && d.exceptKinds.includes(roll.kind)) return sum;
  return sum + d.n;
}, 0);
export const statusArmor = (c) => Math.max(0, ...(c.statuses ?? []).map((s) => s.data?.armor ?? 0));
/* quick-action break free from immobilised/grappled: STRENGTH roll as a full action, one six frees */
export function breakFree(api, c) {
  const st = (c.statuses ?? []).find((s) => s.id === "immobilised");
  if (!st) return { freed: false, none: true };
  const r = api.roll(c, c.attrs.strength ?? 0, { kind: "other", attr: "strength", push: "auto" });
  if (r.sixes >= 1) { api.removeStatus(c, "immobilised"); return { freed: true }; }
  return { freed: false };
}

/* zones / map (best effort: state.map is a zones.mjs map) */
const zoneObj = (state, z) => state?.map?.zones?.get?.(z) ?? state?.zones?.[z] ?? null;
const neighbors = (state, z) => (state?.map?.adj?.get?.(z) ?? []).map((x) => x.to);
const envOf = (state, z, key, dflt) => {
  const o = zoneObj(state, z), v = o?.env?.[key];
  if (v !== undefined) return v;
  if (key === "plants") return o?.terrain === "woods";
  return dflt;
};
const wreckableTerrain = (state, z) => { const o = zoneObj(state, z); return !!o && !!WRECK[o.terrain]; };
const wreckableNow = (state, z) => wreckableTerrain(state, z) && !zoneObj(state, z).wrecked;
function wreckZone(state, api, z) {
  if (typeof api.wreckZone === "function") return api.wreckZone(z);
  const o = zoneObj(state, z); if (o) o.wrecked = true;
}
const allCombatants = (state, api, c) => state?.combatants ?? uniq([c, ...api.alliesOf(c), ...api.enemiesOf(c)]);
const near = (state, c) => [c.zone, ...neighbors(state, c.zone)];

/* choose `n` connected zones, one of them my zone or adjacent, scoring enemies +1 and allies/self negative */
function chooseZones(state, api, c, n, o = {}) {
  const cand = o.ownOnly ? [c.zone] : near(state, c);
  const score = o.score ?? ((z) => {
    let s = 0;
    for (const t of api.inZone(z)) {
      if (!live(t)) continue;
      if (t === c) { if (!o.immune) s -= 2; continue; }
      s += t.side === c.side ? -(o.allyW ?? 2) : 1;
    }
    return s;
  });
  let best = null;
  for (const z of cand) { const s = score(z); if (!best || s > best.s) best = { z, s }; }
  if (!best) return null;
  const zones = [best.z]; let total = best.s;
  while (zones.length < n) {
    const ns = new Set();
    for (const z of zones) for (const x of neighbors(state, z)) if (!zones.includes(x)) ns.add(x);
    let b = null;
    for (const x of ns) { const s = score(x); if (!b || s > b.s) b = { x, s }; }
    if (!b || (b.s <= 0 && !o.fill)) break;
    zones.push(b.x); total += b.s;
  }
  return { zones, score: total };
}
const occupants = (api, zones) => uniq(zones.flatMap((z) => api.inZone(z))).filter(live);

/* BFS over zones: map zone -> path array (excluding start), any border (knockback / telekinesis ignore walls) */
function reach(state, from, n) {
  const out = new Map([[from, []]]); let frontier = [from];
  for (let i = 0; i < n; i++) {
    const nx = [];
    for (const z of frontier) for (const y of neighbors(state, z)) if (!out.has(y)) { out.set(y, [...out.get(z), y]); nx.push(y); }
    frontier = nx;
  }
  return out;
}

/* ------------------------------------------------------------------ local attack resolution (CONTRACT has no shoot/dodge) */
function defendRoll(api, t, kind) {
  if (!live(t) || t.kind === "challenge" || !t.turn || quickLeft(t) <= 0) return 0;
  t.turn.spentQuick = (t.turn.spentQuick ?? 0) + 1;
  const attr = kind === "block" ? "fighting" : "agility";
  return api.roll(t, t.attrs[attr] ?? 0, { kind, attr, push: "never" }).sixes ?? 0;
}
function inflict(api, c, t, amount, o = {}) {
  let a = amount, bypass = !!o.bypassArmor;
  if (o.armorHalved && !bypass) {
    const arm = typeof api.armorOf === "function" ? api.armorOf(t, o) : (t.armor ?? 0);
    a = Math.max(0, a - Math.ceil(arm / 2)); bypass = true;
  }
  if (a <= 0) return { taken: 0, broken: false, amount: 0, penetrated: false };
  const r = api.hit(t, { amount: a, kind: o.hitKind ?? "shooting", sharp: !!o.sharp, bypassArmor: bypass, from: c, stress: 0 });
  return { taken: 0, broken: false, ...(r ?? {}), amount: a, penetrated: true };
}
/* penetration test used by the stun modes (does the amount exceed armor?) */
const penetrates = (api, t, amount, halved) => {
  const arm = typeof api.armorOf === "function" ? api.armorOf(t, {}) : (t.armor ?? 0);
  return amount - (halved ? Math.ceil(arm / 2) : arm) > 0;
};
/* one attack roll against several targets (area effect = several targets), each target defends separately.
   o: { id, attr, dice, defence: "dodge"|"block"|null, damage, noDamage, armorHalved, hitKind, stunts, after(t)->n, onHit(t, hit) } */
/* power name from an offer id prefix (so that Nullification and the stats see "power" attacks) */
const POWER_OF_ID = { cold: "Cold Control", earthquake: "Earthquake", electricity: "Electricity Control", fire: "Fire Control", light: "Light Control", magnetism: "Magnetism Control", matter: "Matter Control", plant: "Plant Control",
  sound: "Sound Control", tech: "Technology Control", telekinesis: "Telekinesis", water: "Water Control", weather: "Weather Control" };
const ELEMENT_OF_POWER = { "Cold Control": "cold", "Electricity Control": "electricity", "Fire Control": "fire" };

/* real core: one attack roll through api.attack (defences, interrupts, counters, stunts, stats are the core's); spec.onHit adapts the legacy per-target callback */
function strikeCore(state, c, targets, api, o) {
  const power = o.power ?? POWER_OF_ID[String(o.id ?? "").split(":")[0]] ?? null;
  const kind = o.hitKind === "slugfest" ? "slugfest" : "shooting", attr = o.attr ?? (kind === "slugfest" ? "fighting" : "agility");
  const hits = [];
  const spec = {
    kind, attr, dice: o.dice ?? 0, damage: o.damage ?? 0, sharp: !!o.sharp, power, level: (c.powers ?? []).find((p) => p.name === power)?.level ?? null, label: o.id,
    noDamage: !!o.noDamage, armorHalve: !!o.armorHalved, noCounter: !!o.noCounter, element: o.element ?? ELEMENT_OF_POWER[power],
    stunts: o.stunts === false || o.noDamage ? [] : null,
    targets: targets.length > 1 ? targets : undefined,
    bonusAtHit: o.after ? (st, att, t) => o.after(t) : undefined,
    onHit: (st, att, t, { amount, h, chosen }) => {
      const armor = api.armorOf(t, { amount, kind, from: att });
      const rec = { target: t, doubled: chosen.includes("double"), taken: h.taken ?? 0, broken: !!h.broken, amount, penetrated: o.armorHalved ? amount - Math.ceil(armor / 2) > 0 : amount > armor };
      hits.push(rec);
      o.onHit?.(t, rec);
    },
  };
  const res = api.attack(c, targets[0], spec);
  const hitSet = new Set(hits.map((h) => h.target));
  return { sixes: res.sixes ?? 0, pool: res.pool, hits, misses: targets.filter((t) => !hitSet.has(t)), result: res };
}

export function strike(state, c, targets, api, o) {
  if (typeof api.attack === "function" && targets.length) return strikeCore(state, c, targets, api, o);
  const attr = o.attr ?? "agility";
  const pool = Math.max(0, (c.attrs[attr] ?? 0) + (o.dice ?? 0));
  const r = api.roll(c, pool, { kind: "attack", attr, push: "auto", target: targets[0], offer: o.id });
  const out = { sixes: r.sixes ?? 0, pool, hits: [], misses: [] };
  if (out.sixes < 1) { out.misses = targets.slice(); return out; }
  for (const t of targets) {
    const d = o.defence ? defendRoll(api, t, o.defence) : 0;
    const net = out.sixes - d;
    if (net < 1) { out.misses.push(t); continue; }
    let amount = o.damage ?? 0, doubled = false;
    if (amount > 0 && !o.noDamage && o.stunts !== false && net - 1 >= 1) { amount *= 2; doubled = true; }   // extra six -> Double Damage
    const extra = o.after ? o.after(t) : 0;
    if (extra) amount += extra;
    const res = o.noDamage ? { taken: 0, amount, penetrated: penetrates(api, t, amount, o.armorHalved) } : inflict(api, c, t, amount, o);
    const h = { target: t, doubled, ...res };
    out.hits.push(h);
    o.onHit?.(t, h);
  }
  return out;
}
/* stun: immediate PRESENCE roll (no action); on failure miss the next turn and no interrupts. Huge: immune. */
/* source = the power that stuns (Defiance's +dice only apply to mind-altering sources: Light / Sound blinding and Electricity shocks are not) */
function stunTarget(api, c, t, source = "Stun") {
  if (t.huge) return false;
  const r = api.roll(t, t.attrs.presence ?? 0, { kind: "resist", attr: "presence", push: "auto", source });
  if ((r.sixes ?? 0) >= 1) return false;
  api.addStatus(t, { id: "stunned", data: { skipNextTurn: true, noInterrupts: true, source: c.id } });      // no 'rounds': the core removes it when the missed turn passes
  return true;
}
/* [F17] Cold Control freeze and Magnetism pin have NO huge clause in the book (only Snare, Stun, Light, Sound, Mind/Animal Control, Illusion, Water push and the grapple rule mention huge): huge targets ARE immobilised. Plant Control's version is a grapple, huge cannot be grappled (grappleVersion). */
const immobilise = (api, c, t, grappleVersion = false) => { if (!(grappleVersion && t.huge)) api.addStatus(t, { id: "immobilised", data: { breakAttr: "strength", breakCost: "full", penalty: 0, source: c.id } }); };

/* shooting offer factory. o: { id,label,power,damage,range,dice,attr,stress,area,armorHalved,noDamage,hitKind,defence,onHit,after,mode } */
function shotOffer(c, ctx, o) {
  const attr = o.attr ?? "agility", pool = (c.attrs[attr] ?? 0) + (o.dice ?? 0);
  const noDmg = !!o.noDamage;
  return offer({
    id: o.id, label: o.label, cost: "full", kind: noDmg ? "control" : "attack", attr, dice: o.dice ?? 0, stress: o.stress ?? 0, power: o.power,
    targets: "enemy", range: o.range, damage: o.damage ?? 0, area: !!o.area, mode: o.mode ?? "damage", shooting: true,
    score: (state, c2, t) => {
      const api = apiOf(ctx, state); let s = 0;
      const victims = o.area ? api.inZone(t.zone).filter(live) : [t];
      const real = typeof api.armorOf === "function" && typeof api.canInterrupt === "function";
      for (const v of victims) {
        if (!real) {        // legacy fake api
          const val = noDmg ? 2 : Math.max(0, (o.damage ?? 0) - (v.armor ?? 0)) + (v.health?.value <= (o.damage ?? 0) ? 2 : 0);
          s += (v.side === c2.side ? -1 : 1) * val * (o.mode === "immobilise" && api.hasStatus?.(v, "immobilised") ? 0 : 1); continue;
        }
        const dodge = api.canInterrupt(v) ? Math.max(1, v.attrs.agility ?? 1) : 0, p1 = pNet(pool, o.defence === "block" ? Math.max(1, v.attrs.fighting ?? 1) : dodge, 1), p2 = pNet(pool, dodge, 2);
        const arm = api.armorOf(v, { from: c2 }), eff = o.armorHalved ? Math.ceil(arm / 2) : arm, dmg = o.damage ?? 0;
        let val;
        if (!noDmg) { const net = Math.max(0, dmg - eff); val = (p1 * net + p2 * (Math.max(0, 2 * dmg - eff) - net)) / Math.max(p1, 0.01) + (v.health?.value <= dmg - eff ? 2 : 0); }
        else if (o.mode === "stun") { const pen = o.damage > 0 && !o.bypass ? (dmg > eff ? 1 : 0) : 1; const pFail = v.huge ? 0 : Math.pow(5 / 6, Math.max(1, v.attrs.presence ?? 1)); val = pen * pFail * lostTurnValue(state, v) * (api.hasStatus(v, "stunned") ? 0.05 : 1); }
        else if (o.mode === "immobilise") val = api.hasStatus(v, "immobilised") ? 0 : (o.grapple && v.huge ? 0 : 3.5);
        else val = 0.6;
        s += (v.side === c2.side ? -1.5 : 1) * p1 * val;
      }
      return s;
    },
    run: (state, c2, t, api) => {
      const targets = o.area ? api.inZone(t.zone).filter((v) => live(v) && !(o.immune && v === c2)) : [t];
      const res = strike(state, c2, targets, api, { ...o, defence: o.defence ?? "dodge" });
      return { id: o.id, sixes: res.sixes, hits: res.hits.map((h) => ({ id: h.target.id, taken: h.taken, doubled: h.doubled })), missed: res.misses.map((m) => m.id) };
    },
  });
}

/* value of the turn a target would lose = its own best action (re-entrancy guard: its own stunning offers would score us in turn) */
let scoringLost = false;
export function lostTurnValue(state, x) {
  if (scoringLost) return 4;
  scoringLost = true;
  try { return Math.max(1.5, state.api.policyOf?.(x)?.bestFull?.(state, x) ?? 4); } finally { scoringLost = false; }
}

/* challenge usage: Offer kind 'utility' that challenge.mjs optionAvailable can match by power name */
function challengeOffer(c, ctx, power, note, attrs = MENTAL, extra = {}) {
  return offer({
    id: `challenge:${power}`, label: `${power} (challenge)`, cost: "full", kind: "utility", attr: bestOf(c, attrs), attrs, power, challengePower: power,
    scope: "challenge", level: ctx.level ?? "basic", note, score: () => -1, run: () => ({ challenge: true, power }), ...extra,
  });
}

/* a blaze set by Fire Control: model-side zone.fire plus a real core fire hazard (burns whoever stands there at every round start / enters) */
function blazeZone(state, zone, intensity) {
  const o = zoneObj(state, zone); if (o) o.fire = Math.max(o.fire ?? 0, intensity);
  if (!Array.isArray(state?.hazards)) return;
  const h = state.hazards.find((x) => x.kind === "fire" && x.byPower && x.zones?.has(zone));
  if (h) h.intensity = Math.max(h.intensity, intensity); else state.hazards.push({ kind: "fire", intensity, zones: new Set([zone]), byPower: true });
}

/* statuses an owner put on others that last "until my next turn" (Action Plan, Nullification): released at the start of the owner's turn */
function releaseOwned(state, api, owner, idsList) {
  for (const t of allCombatants(state, api, owner)) for (const s of [...(t.statuses ?? [])]) if (idsList.includes(s.id) && s.data?.source === owner.id) api.removeStatus(t, s.id);
}

/* zone effects bound to an owner: statuses on every occupant, id "<key>:<ownerId>" */
const fxId = (key, c) => `${key}:${c.id}`;
function endFx(state, api, owner, key) {
  if (owner.flags?.fx) delete owner.flags.fx[key];
  for (const t of allCombatants(state, api, owner)) if (api.hasStatus(t, fxId(key, owner))) api.removeStatus(t, fxId(key, owner));
}
function startFx(owner, key, zones, ctx, extra = {}) {
  owner.flags ??= {}; owner.flags.fx ??= {};
  owner.flags.fx[key] = { zones, levelIdx: lvIdx(ctx.level), ...extra };
}
function refreshFx(state, api, owner, key, mkData, skip = () => false) {
  const fx = owner.flags?.fx?.[key]; if (!fx) return;
  const inside = new Set(occupants(api, fx.zones));
  for (const t of allCombatants(state, api, owner)) {
    const id = fxId(key, owner), has = api.hasStatus(t, id);
    if (t === owner || skip(t) || !inside.has(t)) { if (has) api.removeStatus(t, id); continue; }
    if (!has) api.addStatus(t, { id, data: { type: key, ownerId: owner.id, ownerSide: owner.side, fxKey: key, power: fx.power, levelIdx: fx.levelIdx, ...mkData(fx) } });
  }
}

/* delegation: powers that borrow other models (Sorcery, Mimicry) */
const FWD = ["diceBonus", "modifyIncoming", "armorBonus", "onRoundStart", "onTurnStart", "onTurnEnd", "onDamaged", "onBroken", "onAttackResolved", "stuntBonus", "interrupts"];
function innerCtx(ctx, rec) { return { ...ctx, level: rec.level, boosts: rec.boosts ?? [], limits: rec.limits ?? [], item: { ...(ctx.item ?? {}), borrowed: true } }; }
function wrapOffer(o, prefix, label) { return { ...o, id: `${prefix}:${o.id}`, label: `${o.label} (${label})` }; }
function spellValue(model, c, state, rec, api) {
  if (!model?.offers) return 0;
  let best = 0;
  try {
    const foes = api.enemiesOf(c).filter(live);
    for (const o of model.offers(c, state, innerCtx({ api }, rec)) ?? []) {
      if (typeof o.score !== "function") { best = Math.max(best, 1); continue; }
      for (const f of foes.length ? foes : [c]) best = Math.max(best, o.score(state, c, f) ?? 0);
    }
  } catch (e) { return 0; }
  return best;
}
function snapshot(c) { return { armor: c.armor, speed: c.speed, hmax: c.health?.max, rmax: c.resolve?.max, huge: c.huge, flags: { ...(c.flags ?? {}) } }; }
function restore(c, s) { if (!s) return; c.armor = s.armor; c.speed = s.speed; if (c.health) c.health.max = s.hmax; if (c.resolve) c.resolve.max = s.rmax; c.huge = s.huge; c.flags = s.flags; }
function forwardHooks(model, activeOf) {
  for (const name of FWD) {
    model[name] = (...args) => {
      const c = args[0], rec = activeOf(c); if (!rec) return name === "diceBonus" || name === "armorBonus" ? 0 : name === "interrupts" || name === "stuntBonus" ? [] : name === "modifyIncoming" ? args[1] : undefined;
      const ctx = args[args.length - 1], inner = getModel("power", rec.name), fn = inner?.[name];
      const r = fn ? fn(...args.slice(0, -1), innerCtx(ctx, rec)) : undefined;
      if (name === "diceBonus" || name === "armorBonus") return r ?? 0;
      if (name === "interrupts" || name === "stuntBonus") return (r ?? []).map((o) => wrapOffer(o, "borrowed", rec.name));
      if (name === "modifyIncoming") return r ?? args[1];
      return r;
    };
  }
}

/* ------------------------------------------------------------------ level tables (book numbers) */
const TBL = {
  coldDmg: [2, 3, 4, 5], coldRange: [1, 2, 3, 4],
  elecDmg: [3, 4, 5, 6], elecRange: [1, 2, 3, 4],
  fireDmg: [3, 4, 5, 6], fireRange: [1, 2, 3, 4], fireInt: [3, 4, 5, 6],
  magDmg: [3, 4, 5, 6], magRange: [2, 3, 4, 5], weight: [4, 6, 8, 10],
  matDmg: [3, 4, 5, 6],
  tkDmg: [3, 4, 5, 6], tkRange: [2, 3, 4, 5], tkMove: [2, 3, 4, 5],
  wxDmg: [3, 4, 5, 6], wxRange: [1, 2, 3, 4],
  watDmg: [1, 3, 4, 5],
  plantDmg: [3, 4, 5, 6],
  eqDmg: [2, 3, 4, 5], zones: [1, 2, 3, 4],
  luck: [1, 2, 3, 4], illusion: [0, 1, 2, 3], mimicAttr: [6, 8, 10, 12], features: [1, 2, 3, 4],
};
export const TABLES = TBL;
const ICE_BARRIER = 3, ICE_ARMOR = 2, DISCHARGE_DEFAULT = 3;   // DISCHARGE_DEFAULT: AI heuristic only (the book allows 0-10)

/* weight rating of a target (characters are not rated in the book: assumption 3, huge 7) */
const weightOf = (t) => t.weight ?? (t.huge ? 7 : 3);
/* stress needed to lift weight w with base limit `lim` (book: up to 2 steps, 1 stress per step); null = impossible */
const stressForWeight = (w, lim) => { const need = Math.max(0, w - lim); return need > 2 ? null : need; };

/* is there a barrier (wall / door with Armor) within n zones of this zone? */
function barrierNear(state, zone, n) {
  if (!state?.map) return false;
  const seen = new Set([zone]); let frontier = [zone];
  for (let i = 0; i < n; i++) { const nx = []; for (const z of frontier) for (const { to, edge } of state.map.adj.get(z) ?? []) { if (!edge.open || edge.armor > 0) return true; if (!seen.has(to)) { seen.add(to); nx.push(to); } } frontier = nx; }
  return false;
}

/* Telekinesis throw = the Knockback stunt rules of the core: the thrown target takes the power's Damage at the first barrier (-1 at every barrier after the first),
   reduced by the TARGET's own Armor on every impact (book: "just like the Knockback stunt ... 3 points of damage (minus Armor) on each impact"), and it is stopped by a barrier
   whose Armor is at least the impact. [F8] (before: the barrier's Armor reduced the damage and the target's armor was bypassed). */
function tkImpacts(map, start, path, zones, dmgStart) {
  let zone = start, dmg = dmgStart, barriers = 0; const impacts = [];
  for (let i = 0; i < zones; i++) {
    const next = path[i]; if (next === undefined) break;
    const edge = map.adj.get(zone)?.find((x) => x.to === next)?.edge;
    if (edge && (!edge.open || edge.armor > 0)) {
      const cur = Math.max(0, dmg - (barriers > 0 ? 1 : 0));
      if (barriers > 0) dmg = cur;
      barriers++; impacts.push(cur);
      if ((edge.armor ?? 0) >= cur) return { zone, impacts };       // stopped by the barrier
    }
    zone = next;
  }
  return { zone, impacts };
}
function throwTarget(state, api, c, t, n, dmg, mode = "enemy") {
  if (!state?.map) return { moved: 0, hits: [] };
  const arm = mode === "enemy" ? (typeof api.armorOf === "function" ? api.armorOf(t, { kind: "impact", from: c }) : (t.armor ?? 0)) : 0;
  const rc = reach(state, t.zone, n);
  let best = null;
  for (const [z] of rc) {
    if (z === t.zone) continue;
    const full = route(state.map, t.zone, z, { breach: true }); if (!full) continue;
    const k = tkImpacts(state.map, t.zone, full.slice(1), full.length - 1, dmg);
    const dist = api.distance({ zone: z, alt: 0 }, c);
    const val = mode === "enemy" ? k.impacts.reduce((s, h) => s + Math.max(0, h - arm), 0) * 2 + (Number.isFinite(dist) ? dist : 0) : -(api.enemiesOf(c).filter(live).reduce((s, e) => s + (e.zone === z ? 3 : 0), 0)) + (Number.isFinite(dist) ? -dist * 0.1 : 0);
    if (!best || val > best.val) best = { z: k.zone, k, val };
  }
  if (!best || best.z === t.zone) return { moved: 0, hits: [] };
  api.move(t, best.z);
  const done = [];
  if (mode === "enemy") for (const h of best.k.impacts) if (h > 0) { const r = api.hit(t, { amount: h, kind: "impact", sharp: false, bypassArmor: false, from: c, stress: 0 }); done.push(h); if (r?.broken) break; }
  return { moved: 1, zone: best.z, hits: done };
}

/* [F20] Cyclone: the caster chooses the adjacent zone a character is thrown into: enemies as far from me (and from my friends) as possible, my friends / myself close to me */
function cycloneDest(state, api, c, t, opts) {
  const dist = (y) => { const d = api.distance({ zone: y, alt: 0 }, c); return Number.isFinite(d) ? d : 0; };
  const foe = t.side !== c.side;
  const friendsThere = (y) => api.inZone(y).filter((x) => live(x) && x !== t && x.side === c.side).length;
  const score = (y) => (foe ? dist(y) * 2 - friendsThere(y) * 3 : -dist(y) * 2 + friendsThere(y));
  return opts.reduce((b, y) => (score(y) > score(b) ? y : b), opts[0]);
}

const fliesFree = (c) => !!(c.flags?.flying || c.flags?.canFly || c.flags?.canfly || c.flags?.flight || (c.powers ?? []).some((p) => /^(flight|levitation|hover(ing)?)$/i.test(p.name)));

/* ------------------------------------------------------------------ model factories */
function register(reg0) {
  const reg = guardReg(reg0);      // F1: immobilised combatants get no shooting / slugfest offers
  const P = reg.registerPower, B = reg.registerBoost, L = reg.registerLimit;
  const noteBoost = (power, notes, extra = {}) => ({ power, modelled: "full", notes, ...extra });

  /* ---------------- Action Plan ---------------- */
  P("Action Plan", {
    notes: "Full action, REASON roll; every six gives all OTHER teammates +1 die for attack / dodge+block / all other rolls until my next turn (status data.dice, rounds 1). Teammates must be able to hear: assumed yes. Minions/vehicles/challenges are not buffed.",
    ignored: ["hearing range / comms", "engine must read status data.dice (statusDice export)"], modelled: "full",
    offers(c, state, ctx) {
      const mk = (mode, kinds, exceptKinds, w) => offer({
        id: `plan:${mode}`, label: `Action Plan (${mode})`, cost: "full", kind: "buff", attr: "reason", power: "Action Plan",
        score: (s, cc) => w * apiOf(ctx, s).alliesOf(cc).filter(live).length,
        run(s, cc, _t, api) {
          const r = api.roll(cc, cc.attrs.reason ?? 0, { kind: "other", attr: "reason", push: "auto" });
          const n = r.sixes ?? 0; if (n < 1) return { ok: false, mode };
          const mates = api.alliesOf(cc).filter((a) => live(a) && a !== cc && !["minions", "vehicle", "challenge"].includes(a.kind));
          for (const a of mates) { api.removeStatus(a, "action-plan"); api.addStatus(a, { id: "action-plan", data: { source: cc.id, mode, dice: { n, kinds, exceptKinds } } }); }      // until the planner's next turn (onTurnStart below)
          return { ok: true, mode, bonus: n, buffed: mates.length };
        },
      });
      return [mk("attack", ["attack"], undefined, 3), mk("defend", ["block", "dodge"], undefined, 2), mk("misdirect", undefined, ["attack", "block", "dodge"], 0.5), challengeOffer(c, ctx, "Action Plan", "REASON roll; team bonus dice cover the plan's rolls", ["reason"])];
    },
    onTurnStart(c, state, ctx) { releaseOwned(state, apiOf(ctx, state), c, ["action-plan"]); },
  });

  /* ---------------- Animal Control ---------------- */
  P("Animal Control", {
    notes: "Full action: take control of animals in my zone / adjacent zone (state.animals = neutral/hostile animal combatants, or api.spawn). Several animals are controlled together as minions. Not on huge creatures. Out-of-ordinary orders need a PRESENCE roll (quick). Animal stats come from the creature list, not the power: none are invented here.",
    modelled: "partial", ignored: ["no animals exist in a scenario unless state.animals is supplied", "animal stats", "out-of-ordinary command roll"],
    offers(c, state, ctx) {
      const out = [challengeOffer(c, ctx, "Animal Control", "calm / command animals as a challenge approach")];
      const animals = (state?.animals ?? []).filter((a) => live(a) && !a.huge && a.side !== c.side && (!a.zone || near(state, c).includes(a.zone)));
      if (hasL(ctx, "Specific Animal Only")) { /* type filter: a.type must match ctx.item.animalType when given */ }
      const pick = animals.filter((a) => !ctx.item?.animalType || a.type === ctx.item.animalType);
      if (pick.length) out.push(offer({
        id: "animal:control", label: "Animal Control: take control of animals", cost: "full", kind: "control", attr: "presence", power: "Animal Control",
        score: () => pick.reduce((s, a) => s + (a.health?.value ?? 1), 0),
        run(s, cc, _t, api) {
          for (const a of pick) {
            a.flags = { ...(a.flags ?? {}), controlledBy: cc.id, actsWithOwner: true };
            if (typeof api.spawn === "function") { if (Array.isArray(s.animals)) s.animals.splice(s.animals.indexOf(a), 1); api.spawn([a], { owner: cc }); if (typeof api.takeTurn === "function") api.takeTurn(a); }      // joins the fight on my side and acts now
            else a.side = cc.side;
          }
          api.log?.(`${cc.name} takes control of ${pick.length} animal group(s)`); return { controlled: pick.map((a) => a.id) };
        },
      }));
      return out;
    },
  });
  B("Animal Mindlink", { power: "Animal Control", modelled: "none", notes: "Communication only (animal's simple senses), no fight effect.", ignored: ["communication"] });
  L("Specific Animal Only", { power: "Animal Control", modelled: "partial", notes: "Animal Control offers only match animals whose .type equals ctx.item.animalType.", ignored: ["type taxonomy"] });

  /* ---------------- Cold Control ---------------- */
  P("Cold Control", {
    notes: "Full action shooting attack Damage 2/3/4/5, Range 0/1..0/4, or immobilise instead of damage (STRENGTH roll as a full action frees). Quick/interrupt ice barrier Armor 3 on me or a target in my zone, up to 3 at once, ends on leaving the zone or when breached once. Frost/ice terrain and the water requirement are not simulated (water assumed present).",
    modelled: "full", ignored: ["frost/ice terrain in the zones", "water-source requirement", "ally barrier needs engine support for status data.armor"],
    prepare(c) { c.flags ??= {}; c.flags.barriers = []; },
    offers(c, state, ctx) {
      const dmg = T(TBL.coldDmg, ctx), rng = [0, T(TBL.coldRange, ctx)];
      const out = [shotOffer(c, ctx, { id: "cold:shoot", label: "Cold Control: ice shot", power: "Cold Control", damage: dmg, range: rng }),
        shotOffer(c, ctx, { id: "cold:immobilise", label: "Cold Control: freeze in place", power: "Cold Control", damage: 0, range: rng, noDamage: true, mode: "immobilise", onHit: (t) => immobilise(ctx.api ?? state.api, c, t) })];
      const barriers = (c.flags?.barriers ?? []).length;
      if (barriers < 3 && !c.flags?.iceBarrier) out.push(offer({
        id: "cold:barrier", label: `Cold Control: ice barrier (Armor ${ICE_BARRIER})`, cost: "quick", kind: "buff", targets: "self", power: "Cold Control", armor: ICE_BARRIER,
        score: (s, cc) => (cc.health.value < cc.health.max ? 2 : 0.5),
        run(s, cc, _t, api) { cc.flags.iceBarrier = true; cc.flags.iceBarrierZone = cc.zone; cc.flags.barriers.push(cc.id); return { barrier: ICE_BARRIER, on: cc.id }; },
      }));
      if (barriers < 3) {
        const mates = (state && apiOf(ctx, state) ? apiOf(ctx, state).alliesOf(c) : []).filter((a) => live(a) && a !== c && a.zone === c.zone && !a.statuses?.some((s) => s.id === "ice-barrier"));
        if (mates.length) out.push(offer({
          id: "cold:barrier-ally", label: `Cold Control: ice barrier on an ally`, cost: "quick", kind: "buff", targets: "ally", range: [0, 0], power: "Cold Control", armor: ICE_BARRIER,
          score: (s, cc, t) => (t.health.value < t.health.max ? 2 : 0.5) + 0.1,
          run(s, cc, t, api) { api.addStatus(t, { id: "ice-barrier", data: { armor: ICE_BARRIER, zone: t.zone, ownerId: cc.id, ownerSide: cc.side, power: "Cold Control", levelIdx: lvIdx(ctx.level) } }); cc.flags.barriers.push(t.id); return { barrier: ICE_BARRIER, on: t.id }; },
        }));
      }
      if (hasB(ctx, "Ice Armor") && !c.flags?.iceArmor) out.push(offer({
        id: "cold:ice-armor", label: `Cold Control: Ice Armor (Armor ${ICE_ARMOR})`, cost: "quick", kind: "buff", power: "Cold Control", armor: ICE_ARMOR,
        score: () => 1.5, run(s, cc) { cc.flags.iceArmor = true; return { armor: ICE_ARMOR }; },
      }));
      if (hasB(ctx, "Ice Slide")) out.push(...slideOffers(c, "cold", "Cold Control", "Ice Slide"));
      out.push(challengeOffer(c, ctx, "Cold Control", "freeze / chill as a challenge approach"));
      return out;
    },
    /* [F9] book: the ice barrier is a quick action on my turn OR an interrupt action (self or a target in my zone, up to three at once) */
    interrupts(c, state, event, ctx) {
      const api = apiOf(ctx, state);
      if (event?.type !== "attacked" || api.hasStatus(c, "stunned") || (c.flags?.barriers ?? []).length >= 3) return [];
      const tgt = event.target ?? c;
      const worth = (st, who) => { const have = typeof st.api?.armorOf === "function" ? st.api.armorOf(who, { from: event.attacker }) : (who.armor ?? 0); return have >= ICE_BARRIER ? ICE_BARRIER * 0.3 : ICE_BARRIER * 1.1 - have * 0.3; };
      if (tgt === c) {
        if (c.flags?.iceBarrier) return [];
        return [offer({ id: "cold:barrier:interrupt", label: `Cold Control: ice barrier (interrupt, Armor ${ICE_BARRIER})`, cost: "quick", kind: "buff", targets: "self", power: "Cold Control", armor: ICE_BARRIER, interrupt: true,
          score: (st) => worth(st, c),
          run(s, cc) { cc.flags.iceBarrier = true; cc.flags.iceBarrierZone = cc.zone; cc.flags.barriers.push(cc.id); return { barrier: ICE_BARRIER, on: cc.id }; } })];
      }
      if (tgt.side !== c.side || tgt.zone !== c.zone || !live(tgt) || api.hasStatus(tgt, "ice-barrier")) return [];
      return [offer({ id: `cold:barrier:interrupt:${tgt.id}`, label: `Cold Control: ice barrier on ${tgt.name ?? "ally"} (interrupt)`, cost: "quick", kind: "buff", targets: "ally", range: [0, 0], fixedTarget: tgt, power: "Cold Control", armor: ICE_BARRIER, interrupt: true,
        score: (st) => worth(st, tgt),
        run(s, cc, _t, a) { (a ?? api).addStatus(tgt, { id: "ice-barrier", data: { armor: ICE_BARRIER, zone: tgt.zone, ownerId: cc.id, ownerSide: cc.side, power: "Cold Control", levelIdx: lvIdx(ctx.level) } }); cc.flags.barriers.push(tgt.id); return { barrier: ICE_BARRIER, on: tgt.id }; } })];
    },
    armorBonus(c) {
      const a = [];
      if (c.flags?.iceBarrier && c.flags.iceBarrierZone === c.zone) a.push(ICE_BARRIER);
      if (c.flags?.iceArmor) a.push(ICE_ARMOR);
      return Math.max(0, ...a);
    },
    onDamaged(c, taken) { if (taken > 0 && c.flags?.iceBarrier) { c.flags.iceBarrier = false; c.flags.barriers = (c.flags.barriers ?? []).filter((x) => x !== c.id); } },
  });
  B("Ice Armor", noteBoost("Cold Control", "Quick/interrupt: Armor 2 for the whole action scene (flags.iceArmor; best single armor source applies)."));
  B("Ice Slide", noteBoost("Cold Control", "Move up to 2 zones as a quick or full action; 1 stress for up to 4 zones."));

  /* ---------------- Darkness Control ---------------- */
  P("Darkness Control", {
    notes: "Full action: total darkness in 1/2/3/4 zones (one of them mine or adjacent). Everybody inside but me: -2 dice on slugfest and shooting attacks against targets in the same zone, cannot attack targets in other zones, AGILITY roll (no action) to move out. Lasts until I am broken. Dreadful Darkness: 2 stress per turn on those inside, INTUITION roll (no action) removes 1 per six (applied at round start). Sonar users ignore it.",
    modelled: "full", ignored: ["agility roll to leave is engine side (status data.exitRoll)", "allies inside are affected as well (literal)"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), n = T(TBL.zones, ctx);
      const out = [challengeOffer(c, ctx, "Darkness Control", "cover the scene in darkness (stealth, escapes)")];
      if (c.flags?.fx?.darkness) return out;
      const dscore = (a) => (z) => a.inZone(z).reduce((s, t) => (!live(t) || t === c ? s : s + (t.side === c.side ? -2 : 1)), 0);
      const ch = chooseZones(state, api, c, n, { score: dscore(api) });
      if (!ch || ch.score <= 0) return out;
      out.unshift(offer({
        id: "darkness:cast", label: `Darkness Control: darkness over ${n} zone(s)`, cost: "full", kind: "control", power: "Darkness Control", score: () => ch.score * 1.5,
        run(s, cc, _t, a) { const pick = chooseZones(s, a, cc, n, { score: dscore(a) }); startFx(cc, "darkness", pick.zones, ctx, { power: "Darkness Control" }); refreshDarkness(s, a, cc); return { zones: pick.zones }; },
      }));
      return out;
    },
    onRoundStart(c, state, ctx) {
      const api = apiOf(ctx, state), fx = c.flags?.fx?.darkness; if (!fx) return;
      refreshDarkness(state, api, c);
      if (hasB(ctx, "Dreadful Darkness")) for (const t of occupants(api, fx.zones)) {
        if (t === c || isSonar(t)) continue;
        const r = api.roll(t, t.attrs.intuition ?? 0, { kind: "resist", attr: "intuition", push: "never" });
        const st = Math.max(0, 2 - (r.sixes ?? 0)); if (st > 0) api.stress(t, st);
      }
    },
    onBroken(c, state, ctx) { endFx(state, apiOf(ctx, state), c, "darkness"); },
  });
  const isSonar = (t) => (t.powers ?? []).some((p) => p.name === "Sound Control" && p.boosts?.includes("Sonar"));
  const refreshDarkness = (state, api, c) => refreshFx(state, api, c, "darkness", () => ({ dice: { n: -2, kinds: ["attack"] }, noAttackOutside: true, exitRoll: "agility" }), isSonar);
  B("Dreadful Darkness", noteBoost("Darkness Control", "2 stress per turn to everyone caught in the darkness; INTUITION roll (no action) cancels 1 per six. Applied once at my round start."));

  /* ---------------- Dimensional Travel ---------------- */
  P("Dimensional Travel", {
    notes: "Quick action: leave the fight (retreat, used only when badly hurt). Quick Travel boost: 1 stress, quick interrupt, the attack misses automatically (result.autoMiss); I come back on my next turn at the cost of a quick action. Travelling with others, portals and destinations are not simulated.",
    modelled: "partial", ignored: ["destination dimension", "additional travellers", "portals", "engine must honour result.autoMiss and flags.dimension"],
    prepare(c) { c.flags ??= {}; },
    offers(c, state, ctx) {
      const out = [challengeOffer(c, ctx, "Dimensional Travel", "cross to another dimension (shortcut / bypass)")];
      if (c.flags?.dimension !== "away") out.push(offer({
        id: "dimension:retreat", label: "Dimensional Travel: leave the fight", cost: "quick", kind: "move", power: "Dimensional Travel",
        score: (s, cc) => (cc.health.value <= cc.health.max * 0.3 ? 5 : -1),
        run(s, cc, _t, a) { cc.flags.dimension = "away"; cc.flags.leftFight = true; a.removeFromPlay?.(cc); return { away: true }; },
      }));
      return out;
    },
    interrupts(c, state, event, ctx) {
      if (!hasB(ctx, "Quick Travel") || event?.type !== "attacked" || c.flags?.dimension === "away" || !canStress(c, 1)) return [];
      return [offer({
        id: "dimension:quick-travel", label: "Dimensional Travel: slip away (attack misses)", cost: "quick", kind: "defend", stress: 1, power: "Dimensional Travel",
        score: (s, cc) => 3 + (cc.health.value <= cc.health.max * 0.5 ? 2 : 0),
        run(s, cc) { cc.flags.dimension = "away"; return { autoMiss: true }; },
      })];
    },
    modifyIncoming(c, hit) { if (c.flags?.dimension === "away") hit.amount = 0; return hit; },
    onTurnStart(c, state, ctx) { if (c.flags?.dimension === "away" && !c.flags.leftFight) { c.flags.dimension = null; const a = apiOf(ctx, state); if (a?.payQuick) a.payQuick(c); else if (c.turn) c.turn.spentQuick = (c.turn.spentQuick ?? 0) + 1; } },
  });
  B("Additional Travelers", { power: "Dimensional Travel", modelled: "none", notes: "Carries 1 willing target (+1 per stress up to 3). Not simulated.", ignored: ["carrying allies"] });
  B("Quick Travel", noteBoost("Dimensional Travel", "1 stress, quick interrupt travel; the attack in response misses automatically."));
  B("Create Portals", { power: "Dimensional Travel", modelled: "none", notes: "Full action two-way portal for a few minutes. Not simulated.", ignored: ["portals"] });
  L("Parallel Dimensions Only", { power: "Dimensional Travel", modelled: "none", notes: "Restricts destinations only; no fight effect.", ignored: ["destinations"] });
  L("Specific Dimension", { power: "Dimensional Travel", modelled: "none", notes: "Fixed destination; no fight effect.", ignored: ["destinations"] });

  /* ---------------- Earthquake ---------------- */
  P("Earthquake", {
    notes: "Full-action shooting attack with area effect, Damage 2/3/4/5, +2 dice, covers 1/2/3/4 zones (basic: my own zone; Major+: one covered zone must be mine or adjacent). I am immune to it. It automatically wrecks every covered zone, and cannot be used if any covered zone is already wrecked or cannot be wrecked (literal reading for multi-zone). Allies in the zone are hit. Shockwave: one target, base Damage +1, no wrecking, the zones between must be wreckable.",
    modelled: "full", ignored: ["wrecked zones' tactical effects belong to the combat core"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), n = T(TBL.zones, ctx), dmg = T(TBL.eqDmg, ctx), out = [challengeOffer(c, ctx, "Earthquake", "shake / collapse the ground (zones that can be wrecked)")];
      const ok = (z) => wreckableNow(state, z);
      const ch = chooseZones(state, api, c, n, { ownOnly: lvIdx(ctx.level) === 0, immune: true, score: (z) => (ok(z) ? api.inZone(z).reduce((s, t) => (!live(t) || t === c ? s : s + (t.side === c.side ? -2 : 1)), 0) : -99), fill: false });
      if (ch && ch.zones.every(ok) && ch.score > 0) out.unshift(offer({
        id: "earthquake:quake", label: `Earthquake: Damage ${dmg} over ${ch.zones.length} zone(s)`, cost: "full", kind: "attack", attr: "agility", dice: 2, power: "Earthquake", damage: dmg, area: true, targets: "self",
        score: () => ch.score * dmg * 0.6,
        run(s, cc, _t, api2) {
          const pick = chooseZones(s, api2, cc, n, { ownOnly: lvIdx(ctx.level) === 0, immune: true, score: (z) => (ok(z) ? api2.inZone(z).reduce((x, t) => (!live(t) || t === cc ? x : x + (t.side === cc.side ? -2 : 1)), 0) : -99) });
          if (!pick || !pick.zones.every(ok)) return { ok: false, reason: "zone cannot be wrecked" };
          const victims = occupants(api2, pick.zones).filter((v) => v !== cc);
          const res = strike(s, cc, victims, api2, { id: "earthquake:quake", dice: 2, damage: dmg, hitKind: "shooting" });
          for (const z of pick.zones) wreckZone(s, api2, z);
          return { zones: pick.zones, sixes: res.sixes, hits: res.hits.map((h) => ({ id: h.target.id, taken: h.taken })) };
        },
      }));
      if (hasB(ctx, "Shockwave")) {
        const reachMax = n;
        out.push(shotOffer(c, ctx, { id: "earthquake:shockwave", label: `Earthquake: Shockwave (Damage ${dmg + 1})`, power: "Earthquake", damage: dmg + 1, range: [0, reachMax], dice: 2, hitKind: "shooting" }));
        const sw = out[out.length - 1], orig = sw.run;
        sw.run = (s, cc, t, api2) => {
          const path = s?.map ? route(s.map, cc.zone, t.zone, { breach: true }) : null;
          if (path && !path.slice(1, -1).every((z) => wreckableTerrain(s, z))) return { ok: false, reason: "zones between are not wreckable" };
          return orig(s, cc, t, api2);
        };
      }
      if (hasB(ctx, "Earth Drift")) out.push(...slideOffers(c, "earth", "Earthquake", "Earth Drift"));
      return out;
    },
    modifyIncoming(c, hit) { if (hit.kind === "earthquake" && hit.from === c) hit.amount = 0; return hit; },
  });
  B("Shockwave", noteBoost("Earthquake", "One specific target, base Damage +1 step, no wrecking, zones between must be wreckable. Range reading: up to the number of zones the power covers (1/2/3/4)."));
  B("Earth Drift", noteBoost("Earthquake", "Move up to 2 zones in one quick or full action; 1 stress for up to 4."));

  /* ---------------- Electricity Control ---------------- */
  P("Electricity Control", {
    notes: "Full-action shooting attack Damage 3/4/5/6, Range 0/1..0/4; Armor halved (rounded up) against it; +2 dice against conductive targets (flags.conductive / flags.metal); alternative stun: if the shot penetrates Armor, PRESENCE roll or miss next turn + no interrupts. Needs electricity in my zone or an adjacent zone (assumed present unless the zone env.electric === false). Controlling currents (full action) is utility / challenge only.",
    modelled: "full", ignored: ["current manipulation in the scene", "electricity presence defaults to true"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.elecDmg, ctx), rng = [0, T(TBL.elecRange, ctx)];
      const out = [challengeOffer(c, ctx, "Electricity Control", "redirect / cut currents, shut down devices")];
      if (!near(state, c).some((z) => envOf(state, z, "electric", true))) return out;
      const conductive = (t) => !!(t.flags?.conductive || t.flags?.metal);
      // conductive bonus is per target: expose both variants through dice computed at run
      const shock = (stun, discharge) => {
        const o = shotOffer(c, ctx, { id: `electricity:${stun ? "stun" : discharge ? "discharge" : "shock"}`, label: `Electricity Control: ${stun ? "stun" : discharge ? "discharged shock" : "shock"}`, power: "Electricity Control", damage: dmg, range: rng, armorHalved: true, noDamage: stun, mode: stun ? "stun" : "damage" });
        o.run = (s, cc, t, a) => {
          const k = discharge ? Math.min(10, spare(cc)) : 0;
          const res = strike(s, cc, [t], a, {
            id: o.id, dice: conductive(t) ? 2 : 0, damage: dmg, armorHalved: true, noDamage: stun, defence: "dodge",
            after: discharge ? () => { const pay = Math.min(DISCHARGE_DEFAULT, k); if (pay > 0) a.stress(cc, pay); return pay; } : undefined,
            onHit: stun ? (tt, h) => { if (h.penetrated) h.stunned = stunTarget(a, cc, tt, "Electricity Control"); } : undefined,
          });
          return { sixes: res.sixes, hits: res.hits.map((h) => ({ id: h.target.id, taken: h.taken, stunned: h.stunned, amount: h.amount })), missed: res.misses.map((m) => m.id) };
        };
        o.dice = 0; o.conductiveDice = 2; return o;
      };
      out.unshift(shock(false, false), shock(true, false));
      if (hasB(ctx, "Discharge") && canStress(c, 1)) out.unshift(shock(false, true));
      if (hasB(ctx, "Body Battery") && near(state, c).some((z) => envOf(state, z, "electric", true)) && (c.resolve.value < c.resolve.max) && !c.flags?.bodyBattery?.includes?.(c.zone)) out.push(offer({
        id: "electricity:body-battery", label: "Body Battery: recharge Resolve (3 per six)", cost: "full", kind: "heal", attr: bestOf(c, MENTAL), power: "Electricity Control",
        score: (s, cc) => Math.min(6, cc.resolve.max - cc.resolve.value) * 0.4,
        run(s, cc, _t, a) {
          cc.flags.bodyBattery ??= []; cc.flags.bodyBattery.push(cc.zone);
          const attr = bestOf(cc, MENTAL), r = a.roll(cc, cc.attrs[attr] ?? 0, { kind: "other", attr, push: "auto" }), gain = 3 * (r.sixes ?? 0);
          cc.resolve.value += gain; return { gained: gain };          // may exceed max (dissipates later: not tracked)
        },
      }));
      return out;
    },
  });
  B("Discharge", noteBoost("Electricity Control", "When an electric attack hits, take up to 10 stress for +1 damage each, applied after Double Damage. The AI spends " + DISCHARGE_DEFAULT + " (heuristic)."));
  B("Body Battery", noteBoost("Electricity Control", "Full action, mental attribute roll, 3 Resolve per six (may exceed max); once per scene per zone."));

  /* ---------------- Fire Control ---------------- */
  P("Fire Control", {
    notes: "Full-action shooting attack Damage 3/4/5/6, Range 0/1..0/4 as long as there is fire in my zone or an adjacent zone (zone.fire > 0; Firestarter removes the need). A target that takes damage catches fire with Intensity equal to base Damage (burning status, ticked at my round start: Intensity dice, 2 damage per six, ends when a tick does no damage). 1 stress: also set the target zone ablaze at Intensity 6. Immune to fire damage (hit.kind === 'fire'). Full action utility: spread fire, raise Intensity by up to 3/4/5/6, extinguish.",
    modelled: "full", ignored: ["fire spreading/dying each round (zone hazard belongs to the combat core)", "fire availability must be provided by the scenario (zone.fire)"],
    prepare(c) { c.flags ??= {}; c.flags.immuneFire = true; c.flags.hazardImmune = true; },
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.fireDmg, ctx), rng = [0, T(TBL.fireRange, ctx)], incr = T(TBL.fireInt, ctx);
      const out = [challengeOffer(c, ctx, "Fire Control", "extinguish or steer fires", MENTAL, hasL(ctx, "Destructive Flames") ? { cannotExtinguish: true } : {})];
      const fireNear = near(state, c).some((z) => (zoneObj(state, z)?.fire ?? 0) > 0);
      const free = hasB(ctx, "Firestarter");
      if (fireNear || free) {
        const mk = (area, blaze) => {
          const stress = (area ? 1 : 0) + (blaze ? 1 : 0);
          if (stress && !canStress(c, stress)) return null;
          const o = shotOffer(c, ctx, {
            id: `fire:shoot${area ? "-area" : ""}${blaze ? "-blaze" : ""}`, label: `Fire Control: fire bolt${area ? " (area)" : ""}${blaze ? " + blaze" : ""}`, power: "Fire Control", damage: dmg, range: rng, area, stress, immune: true,
            onHit: (t, h) => { if (h.taken > 0 || (h.amount > 0 && typeof api.attack !== "function")) { api.addStatus(t, { id: "burning", data: { intensity: dmg, ownerId: c.id, ticked: typeof api.attack === "function" ? undefined : "owner" } }); } },
          });
          const run = o.run;
          o.run = (s, cc, t, a) => {
            const res = run(s, cc, t, a);
            if (blaze) blazeZone(s, t.zone, 6);
            return res;
          };
          return o;
        };
        const combos = [[false, false], [false, true]]; if (hasB(ctx, "Conflagration")) combos.push([true, false]);
        for (const [a, b] of combos) { const o = mk(a, b); if (o) out.unshift(o); }
      }
      if (free) out.push(offer({
        id: "fire:firestarter", label: "Firestarter: Intensity 6 blaze", cost: "full", kind: "control", power: "Fire Control",
        score: () => 0.5, run(s, cc) { blazeZone(s, cc.zone, 6); return { zone: cc.zone, intensity: 6 }; },
      }));
      if (!hasL(ctx, "Destructive Flames") && near(state, c).some((z) => (zoneObj(state, z)?.fire ?? 0) > 0)) out.push(offer({
        id: "fire:extinguish", label: "Fire Control: extinguish fire", cost: "full", kind: "utility", power: "Fire Control", score: () => 0,
        run(s, cc) { for (const z of near(s, cc)) { const o = zoneObj(s, z); if (o?.fire) o.fire = 0; if (Array.isArray(s.hazards)) s.hazards = s.hazards.filter((h) => !(h.kind === "fire" && h.zones?.has?.(z) && h.byPower)); } return { extinguished: true }; },
      }));
      out.push(offer({ id: "fire:intensify", label: `Fire Control: raise Intensity +${incr}`, cost: "full", kind: "utility", power: "Fire Control", score: () => 0,
        run(s, cc) { for (const z of near(s, cc)) { const o = zoneObj(s, z); if (o?.fire) o.fire += incr; } return { by: incr }; } }));
      return out;
    },
    modifyIncoming(c, hit) { if (hit.kind === "fire" || hit.fire) hit.amount = 0; return hit; },
    onRoundStart(c, state, ctx) {
      const api = apiOf(ctx, state);
      if (typeof api.attack === "function") return;       // real core: 'burning' is ticked by the core itself (fireAttack at the start of every round)
      for (const t of allCombatants(state, api, c)) {
        const st = (t.statuses ?? []).find((s) => s.id === "burning" && s.data?.ownerId === c.id && s.data?.ticked === "owner");
        if (!st || !live(t)) continue;
        const sx = sixesOf(api, st.data.intensity), amount = 2 * sx;
        const r = amount > 0 ? api.hit(t, { amount, kind: "fire", sharp: false, bypassArmor: false, from: c, stress: 0 }) : null;
        if (!r || (r.taken ?? 0) <= 0) api.removeStatus(t, "burning");
      }
    },
  });
  B("Conflagration", noteBoost("Fire Control", "Fire shot can be given area effect for 1 stress."));
  B("Firestarter", noteBoost("Fire Control", "Generates own fire: fire shots without existing fire, or an Intensity 6 blaze in my zone/adjacent zone."));
  L("Destructive Flames", { power: "Fire Control", modelled: "full", notes: "Fire Control cannot extinguish fire (extinguish offer removed; challenge offer flagged cannotExtinguish)." });

  /* ---------------- Gravity Control ---------------- */
  P("Gravity Control", {
    notes: "Full action on my zone or an adjacent zone (ground zone and the elevated zone above). Reduce: everyone there floats to elevated altitude and every action there needs an AGILITY roll first (status low-gravity, engine side). Increase: elevated characters crash taking falling damage (D6, AGILITY roll eliminates 1 per six), no aerial movement, ground movement becomes a full action with a STRENGTH roll (status high-gravity). Precise Control: affect only chosen (enemy) targets, otherwise everyone including allies.",
    modelled: "partial", ignored: ["AGILITY gate / STRENGTH movement are engine side (statuses)", "object weight +3", "flyers are NOT exempt from the crash (literal; set flags.noFall to exempt)"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), out = [challengeOffer(c, ctx, "Gravity Control", "alter gravity (lift / pin debris, slow vehicles)")];
      const precise = hasB(ctx, "Precise Control");
      const affected = (z) => api.inZone(z).filter((t) => live(t) && t !== c && (!precise || t.side !== c.side) && !t.huge);
      const sc = (z, f) => affected(z).reduce((s, t) => s + (t.side === c.side ? -2 : 1) * f(t), 0);
      const best = (f) => near(state, c).map((z) => ({ z, s: sc(z, f) })).sort((a, b) => b.s - a.s)[0];
      const lowest = best((t) => (t.alt === ALT.ground ? 1 : 0)), crash = best((t) => (t.alt === ALT.elevated ? 2 : 0));
      if (lowest && lowest.s > 0) out.unshift(offer({
        id: "gravity:reduce", label: "Gravity Control: reduce gravity", cost: "full", kind: "control", power: "Gravity Control", score: () => lowest.s * 0.8,
        run(s, cc, _t, a) {
          const z = best((t) => (t.alt === ALT.ground ? 1 : 0)).z, hit = [];
          for (const t of affected(z)) { if (t.alt === ALT.ground) a.setAlt(t, ALT.elevated); a.addStatus(t, { id: "low-gravity", data: { actionGate: "agility", ownerId: cc.id, ownerSide: cc.side, power: "Gravity Control", levelIdx: lvIdx(ctx.level) } }); hit.push(t.id); }
          return { zone: z, floated: hit };
        },
      }));
      if (crash && crash.s > 0) out.unshift(offer({
        id: "gravity:increase", label: "Gravity Control: increase gravity", cost: "full", kind: "control", power: "Gravity Control", score: () => crash.s * 2.5,
        run(s, cc, _t, a) {
          const z = best((t) => (t.alt === ALT.elevated ? 2 : 0)).z, falls = [];
          for (const t of affected(z)) {
            if (t.alt === ALT.elevated) {
              a.setAlt(t, ALT.ground);
              if (!t.flags?.noFall && !fliesFree(t)) {        // [suspicion 6] ch.4: "some powers fully negate the risk of falling" (Flight ...): the flier is still forced to the ground, but takes no falling damage
                const d = D6(a), r = a.roll(t, t.attrs.agility ?? 0, { kind: "other", attr: "agility", push: "never" }), amt = Math.max(0, d - (r.sixes ?? 0));
                if (amt > 0) a.hit(t, { amount: amt, kind: "fall", sharp: false, bypassArmor: false, from: cc, stress: 0 });
                falls.push({ id: t.id, damage: amt });
              }
            }
            a.addStatus(t, { id: "high-gravity", data: { moveCostsFull: true, moveRoll: "strength", noAerial: true, ownerId: cc.id, ownerSide: cc.side, power: "Gravity Control", levelIdx: lvIdx(ctx.level) } });
          }
          return { zone: z, falls };
        },
      }));
      return out;
    },
  });
  B("Precise Control", noteBoost("Gravity Control", "Choose which targets are affected: allies are skipped by both gravity offers."));

  /* ---------------- Guidance ---------------- */
  P("Guidance", {
    notes: "Also a quick interrupt (PRESENCE roll, needs a six): another hero blocks or dodges an attack without spending an action [F11]. Full action, PRESENCE roll: each six inspires one OTHER hero (kind hero, I can communicate with them) to take an immediate bonus action (full, chosen) on their turn via api.grantAction. Fewer heroes than sixes wastes sixes.",
    modelled: "full", ignored: ["communication range", "target may refuse (assumed accepts)"],
    offers(c, state, ctx) {
      return [offer({
        id: "guidance:inspire", label: "Guidance: inspire allies", cost: "full", kind: "buff", attr: "presence", power: "Guidance",
        score: (s, cc) => apiOf(ctx, s).alliesOf(cc).filter((a) => live(a) && a !== cc && a.kind === "hero").length * 2,
        run(s, cc, _t, api) {
          const r = api.roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto" }), n = r.sixes ?? 0;
          const heroes = api.alliesOf(cc).filter((a) => live(a) && a !== cc && a.kind === "hero");
          heroes.sort((a, b) => (b.attrs.fighting + b.attrs.agility + b.attrs.strength) - (a.attrs.fighting + a.attrs.agility + a.attrs.strength));
          const picked = heroes.slice(0, n);
          for (const h of picked) api.grantAction(h, "full");
          return { sixes: n, inspired: picked.map((h) => h.id) };
        },
      }), challengeOffer(c, ctx, "Guidance", "lead the team (extra bonus actions)", ["presence"])];
    },
    /* [F11] second half of the book text: as a quick interrupt, a PRESENCE roll lets ANOTHER hero block or dodge an attack without spending any action of their own.
       Reading: the PRESENCE roll must show at least one 6 (otherwise the interrupt is wasted); the ally then rolls its normal block / dodge (no bonus, its own quick action stays). */
    interrupts(c, state, event, ctx) {
      const tgt = event?.target;
      if (event?.type !== "attacked" || !tgt || tgt === c || tgt.side !== c.side || tgt.kind !== "hero" || !live(tgt) || quickLeft(c) <= 0) return [];
      const api = apiOf(ctx, state);
      if (api.hasStatus(tgt, "stunned") || api.hasStatus(tgt, "grappled")) return [];
      if (event.kind === "grapple" || event.defense === "none") return [];
      const type = event.defense === "block" ? "block" : "dodge", attr = type === "block" ? "fighting" : "agility";
      const own = typeof api.canInterrupt === "function" ? api.canInterrupt(tgt) : quickLeft(tgt) > 0;
      return [offer({ id: "guidance:defend", label: `Guidance: ${tgt.name ?? "ally"} ${type}s without an action`, cost: "quick", kind: "buff", attr: "presence", targets: "ally", range: [0, 0], fixedTarget: tgt, power: "Guidance", interrupt: true,
        score: () => (own ? 0.4 : 3.5),         // pointless while the ally can still defend with its own quick action
        run(s, cc, _t, a) {
          const r = (a ?? api).roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto", purpose: "guidance" });
          return (r.sixes ?? 0) >= 1 ? { defense: { type, attr, for: tgt } } : { failed: true };
        } })];
    },
  });

  /* ---------------- Illusion ---------------- */
  P("Illusion", {
    notes: "Full action, no roll for me: one target within my zone/adjacent zone (not huge) makes a passive INTUITION roll (no action, cannot be pushed) with -0/-1/-2/-3 dice by level; on failure it must act as if the illusion is real. Reading: a failed target forfeits its next full action (attacks the phantom), status deceived. Area Projection: 1 stress, any number of targets. Remote Projection: 1 stress, any distance. Terrifying Illusions: the target takes 3 stress minus its INTUITION sixes; with no sixes it also loses its next turn and cannot interrupt.",
    modelled: "full", ignored: ["what the illusion looks like", "illusion revealed by attacks", "Dream Projection"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), pen = T(TBL.illusion, ctx), out = [challengeOffer(c, ctx, "Illusion", "misdirect / conceal / fool guards")];
      const area = hasB(ctx, "Area Projection"), remote = hasB(ctx, "Remote Projection"), terr = hasB(ctx, "Terrifying Illusions");
      const mk = (id, label, stress, o) => (canStress(c, stress) ? offer({
        id, label, cost: "full", kind: "debuff", stress, power: "Illusion", targets: "enemy", range: o.range, score: (s, cc, t) => (t.huge ? -1 : 2 + (terr ? 1 : 0)) + (o.many ? 2 : 0),
        run(s, cc, t, a) {
          const victims = o.many ? a.enemiesOf(cc).filter((v) => live(v) && !v.huge && (remote || (a.distance(cc, v) <= 1))) : [t];
          const res = [];
          for (const v of victims) {
            if (v.huge) { res.push({ id: v.id, ignored: true }); continue; }
            const r = a.roll(v, Math.max(0, (v.attrs.intuition ?? 0) - pen), { kind: "resist", attr: "intuition", push: "never", source: "Illusion" }), sx = r.sixes ?? 0, fooled = sx < 1;
            if (fooled) a.addStatus(v, { id: "deceived", data: { forfeitNextFull: true, source: cc.id } });         // consumed by statusModels.deceived at the victim's next turn
            let stress = 0;
            if (terr) { stress = Math.max(0, 3 - sx); if (stress) a.stress(v, stress); if (sx < 1) a.addStatus(v, { id: "stunned", data: { skipNextTurn: true, noInterrupts: true, source: cc.id } }); }
            res.push({ id: v.id, fooled, stress });
          }
          return { targets: res };
        },
      }) : null);
      const rng = remote ? [0, 99] : [0, 1];
      for (const o of [mk("illusion:cast", "Illusion: fool a target", remote ? 1 : 0, { range: rng }), area ? mk("illusion:area", "Illusion: area projection", 1 + (remote ? 1 : 0), { range: rng, many: true }) : null]) if (o) out.unshift(o);
      return out;
    },
  });
  B("Area Projection", noteBoost("Illusion", "1 stress: the illusion affects any number of targets in my zone or an adjacent zone."));
  B("Terrifying Illusions", noteBoost("Illusion", "Target suffers 3 stress minus its INTUITION sixes; no sixes also loses its next turn and cannot interrupt."));
  B("Remote Projection", noteBoost("Illusion", "1 stress: project to any target I can perceive, regardless of distance (range [0,99])."));
  B("Dream Projection", { power: "Illusion", modelled: "none", notes: "Images in a sleeping target's mind. No fight effect.", ignored: ["dream projection"] });

  /* ---------------- Light Control ---------------- */
  const blindOffers = (c, ctx, power, boostName, label, flag) => {
    const out = [];
    for (const area of [false, true]) {
      if (area && (!hasB(ctx, boostName) || !canStress(c, 1))) continue;
      const o = shotOffer(c, ctx, {
        id: `${power}:${area ? "burst" : "beam"}`, label: `${power}: ${label}${area ? " (area)" : ""}`, power, damage: 0, range: [0, 1], noDamage: true, area, stress: area ? 1 : 0, mode: "stun",
        onHit: (t, h) => { if (flag(t)) h.stunned = false; else h.stunned = stunTarget(ctx.api ?? c.__api, c, t, power); },
      });
      const run = o.run;
      o.run = (s, cc, t, a) => {
        const targets = area ? a.inZone(t.zone).filter(live) : [t];
        const res = strike(s, cc, targets, a, { id: o.id, noDamage: true, defence: "dodge", onHit: (tt, h) => { h.stunned = flag(tt) ? false : stunTarget(a, cc, tt, power); } });
        return { sixes: res.sixes, hits: res.hits.map((h) => ({ id: h.target.id, stunned: h.stunned })), missed: res.misses.map((m) => m.id) };
      };
      void run; out.push(o);
    }
    return out.reverse();
  };
  P("Light Control", {
    notes: "Full action shooting attack, Range 0/1, no damage: on a hit PRESENCE roll or the target misses its next turn and cannot interrupt. Armor has no effect; huge creatures and characters not relying on sight (flags.noSight) are immune. Burst Effect: 1 stress, area. Shaping light is utility.",
    modelled: "full", ignored: ["dimming / intensifying light in the scene"],
    offers(c, state, ctx) { return [...blindOffers(c, ctx, "light", "Burst Effect (Light Control)", "blinding beam", (t) => t.huge || t.flags?.noSight), challengeOffer(c, ctx, "Light Control", "bend light (illuminate, blind, conceal)")]; },
  });
  B("Burst Effect (Light Control)", noteBoost("Light Control", "1 stress: the blinding attack gets area effect."));

  /* ---------------- Luck Control ---------------- */
  P("Luck Control", {
    notes: "Quick interrupt, 1 stress: give a target in my zone/adjacent zone -N or +N dice (N = 1/2/3/4 by level) on the roll it is about to make (status data.dice with once). Also 1 stress to force a critical-injury re-roll, choosing the better/worse result (event type 'critical'). Good Luck Only: only +dice (and choose the lower crit roll); Bad Luck Only: only -dice (choose the higher).",
    modelled: "partial", ignored: ["engine must consume statuses with data.dice.once and honour result.rerollCrit"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), n = T(TBL.luck, ctx), out = [challengeOffer(c, ctx, "Luck Control", "nudge random chance in the team's favour")];
      if (!hasL(ctx, "Bad Luck Only") && canStress(c, 1)) out.push(offer({
        id: "luck:boon", label: `Luck Control: +${n} dice for an ally`, cost: "quick", kind: "buff", stress: 1, targets: "ally", range: [0, 1], power: "Luck Control",
        score: (s, cc, t) => (live(t) ? 1.5 : 0),
        run(s, cc, t, a) { a.addStatus(t, { id: "luck-boon", rounds: 1, data: { source: cc.id, dice: { n, kinds: ["attack", "block", "dodge", "resist", "objective", "other"], once: true } } }); return { dice: n }; },
      }));
      return out;
    },
    interrupts(c, state, event, ctx) {
      if (!canStress(c, 1)) return [];
      const n = T(TBL.luck, ctx), out = [];
      if (event?.type === "attacked" && !hasL(ctx, "Good Luck Only")) {
        const att = event.attacker;
        if (att && att.side !== c.side) out.push(offer({
          id: "luck:hex", label: `Luck Control: -${n} dice on the attacker`, cost: "quick", kind: "debuff", stress: 1, power: "Luck Control",
          score: () => 2.5, run(s, cc, _t, a) { a.addStatus(att, { id: "luck-hex", rounds: 1, data: { source: cc.id, dice: { n: -n, kinds: ["attack"], once: true } } }); return { dice: -n, on: att.id }; },
        }));
      }
      /* [suspicion 2] real core: the ally defends with its OWN roll (and spends its own quick action) and gets +N dice from my interrupt: the defence is rolled as { defense: { for, bonus } } */
      { const api = apiOf(ctx, state), tg = event?.target;
        if (event?.type === "attacked" && !hasL(ctx, "Bad Luck Only") && typeof api?.attack === "function" && tg && tg !== c && tg.side === c.side && live(tg) && ["block", "dodge"].includes(event.defense)
          && (typeof api.canInterrupt === "function" ? api.canInterrupt(tg) : quickLeft(tg) > 0) && !api.hasStatus(tg, "stunned")) out.push(offer({
          id: "luck:ward", label: `Luck Control: +${n} dice for ${tg.name ?? "the defender"}'s ${event.defense}`, cost: "quick", kind: "buff", stress: 1, power: "Luck Control", targets: "ally", range: [0, 1], fixedTarget: tg, interrupt: true,
          score: () => 2.2,
          run(s, cc, _t, a) {
            if (tg.turn) { tg.turn.quick = Math.max(0, (tg.turn.quick ?? 0) - 1); tg.turn.spentQuick = (tg.turn.spentQuick ?? 0) + 1; tg.turn.interruptsLeft = Math.max(0, (tg.turn.interruptsLeft ?? 1) - 1); }
            return { defense: { type: event.defense, attr: event.defense === "block" ? "fighting" : "agility", for: tg, bonus: n } };
          } })); }
      if (event?.type === "attacked" && !hasL(ctx, "Bad Luck Only") && !ctx.api?.attack && event.target && event.target !== c && event.target.side === c.side) out.push(offer({
        id: "luck:ward", label: `Luck Control: +${n} dice for the defender`, cost: "quick", kind: "buff", stress: 1, power: "Luck Control",
        score: () => 2, run(s, cc, _t, a) { a.addStatus(event.target, { id: "luck-ward", rounds: 1, data: { source: cc.id, dice: { n, kinds: ["block", "dodge"], once: true } } }); return { dice: n }; },
      }));
      if (event?.type === "critical" && event.target) {
        const ally = event.target.side === c.side;
        const choose = hasL(ctx, "Good Luck Only") ? "low" : hasL(ctx, "Bad Luck Only") ? "high" : ally ? "low" : "high";
        out.push(offer({ id: "luck:crit", label: "Luck Control: re-roll a critical injury", cost: "quick", kind: "buff", stress: 1, power: "Luck Control", score: () => 3, run: () => ({ rerollCrit: true, choose }) }));
      }
      return out;
    },
  });
  L("Good Luck Only", { power: "Luck Control", modelled: "full", notes: "Only +dice offers; crit re-roll takes the lower result." });
  L("Bad Luck Only", { power: "Luck Control", modelled: "full", notes: "Only -dice offers; crit re-roll takes the higher result." });

  /* ---------------- Magnetism Control ---------------- */
  P("Magnetism Control", {
    notes: "Full-action shooting attack Damage 3/4/5/6, Range 0/2..0/5, needs magnetic metal in my zone or an adjacent zone (assumed present unless env.metal === false) or a metal opponent (flags.metal); or immobilise instead of damage. Interrupt: block any attack made with metal, even a shot; counterattack Damage 3/4/5/6 (scaled reading); block uses AGILITY (reading: the power's own attribute). Weight limit 4/6/8/10 (+2 steps for stress): used for lifting, not simulated.",
    modelled: "full", ignored: ["weight limit (utility)", "engine resolves the block (result.block) opposed roll"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.magDmg, ctx), rng = [0, T(TBL.magRange, ctx)];
      const out = [challengeOffer(c, ctx, "Magnetism Control", "move / bend metal (hulls, locks, rails)")];
      const metalHere = near(state, c).some((z) => envOf(state, z, "metal", true));
      const mkS = (id, label, o) => {
        const so = shotOffer(c, ctx, { id, label, power: "Magnetism Control", range: rng, ...o });
        const base = so.score; so.score = (s, cc, t) => (metalHere || t.flags?.metal ? base(s, cc, t) : -1);
        const run = so.run; so.run = (s, cc, t, a) => (metalHere || t.flags?.metal ? run(s, cc, t, a) : { ok: false, reason: "no metal" });
        return so;
      };
      out.unshift(mkS("magnetism:shoot", "Magnetism Control: metal projectile", { damage: dmg }),
        mkS("magnetism:immobilise", "Magnetism Control: pin with metal", { damage: 0, noDamage: true, mode: "immobilise", onHit: (t) => immobilise(api, c, t) }));
      return out;
    },
    interrupts(c, state, event, ctx) {
      if (event?.type !== "attacked") return [];
      const att = event.attacker;
      const metal = event.metal ?? (att?.gear ?? []).some((g) => g.kind === "weapon" && g.metal !== false) ?? false;
      if (!(metal || att?.flags?.metal)) return [];
      return [offer({
        id: "magnetism:block", label: "Magnetism Control: block the metal attack", cost: "quick", kind: "defend", attr: "agility", power: "Magnetism Control",
        score: () => 3, run: () => ({ defense: { type: "block", attr: "agility", counterattack: true }, block: { attr: "agility", counterDamage: T(TBL.magDmg, ctx), counter: "shooting-allowed" } }),
      })];
    },
  });

  /* ---------------- Matter Control ---------------- */
  P("Matter Control", {
    notes: "Full-action shooting attack Damage 3/4/5/6, Range 0/1 using matter in my zone or an adjacent zone; 1 stress for area effect; may wreck the source zone for bonus dice when the weight rating I can control (4/6/8/10, +1 per stress up to +2) reaches the terrain's minimum STRENGTH (zones.mjs WRECK table); an already wrecked zone cannot be used for such an attack. GM-defined versatility is not simulated.",
    modelled: "full", ignored: ["versatile manipulation (barriers, shelters) beyond challenge usage", "weight of targets"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.matDmg, ctx), base = T(TBL.weight, ctx), out = [challengeOffer(c, ctx, "Matter Control", "reshape matter (neutralise, shelter, short out)")];
      const variants = [];
      variants.push({ wreckZone: null, stress: 0, dice: 0 });
      for (const z of near(state, c)) {
        const o = zoneObj(state, z), w = o && WRECK[o.terrain];
        if (!w || o.wrecked) continue;
        const stress = Math.max(0, w[0] - base);
        if (stress > 2) continue;
        variants.push({ wreckZone: z, stress, dice: w[1] });
      }
      variants.sort((a, b) => b.dice - a.dice);
      const wreckBest = variants.find((v) => v.wreckZone && canStress(c, v.stress));
      const plan = [{ v: variants.find((v) => !v.wreckZone), tag: "plain" }];
      if (wreckBest) plan.push({ v: wreckBest, tag: "wreck" });
      for (const { v, tag } of plan) for (const area of [false, true]) {
        const stress = v.stress + (area ? 1 : 0);
        if (!canStress(c, stress)) continue;
        const o = shotOffer(c, ctx, { id: `matter:${tag}${area ? "-area" : ""}`, label: `Matter Control: hurled matter${tag === "wreck" ? ` (wreck ${v.wreckZone}, +${v.dice} dice)` : ""}${area ? " (area)" : ""}`, power: "Matter Control", damage: dmg, range: [0, 1], dice: v.dice, area, stress });
        const run = o.run;
        o.run = (s, cc, t, a) => { const r = run(s, cc, t, a); if (v.wreckZone) wreckZone(s, a, v.wreckZone); return { ...r, wrecked: v.wreckZone }; };
        out.unshift(o);
      }
      void api;
      return out;
    },
  });
  L("Specific Matter", { power: "Matter Control", modelled: "partial", notes: "Only one matter type (stone, wood, sand...): Matter Control shots need env.matter[type] in the zone; not enforced by default.", ignored: ["matter taxonomy"] });

  /* ---------------- Mimicry ---------------- */
  const mimicryModel = {
    notes: "Full action: copy ONE attribute or power (three with Multiple Mimicry) from a target in my zone for the rest of the fight: attribute up to 6/8/10/12, power at most basic/Major/Massive/Monstrous, including the target's boosts and limits. A copied power runs through the registered model of the same name (getModel at call time). Power Leech: needs a successful slugfest touch (FIGHTING, no damage); the target loses the power (or its attribute is halved, rounded up) until I am broken.",
    modelled: "partial", ignored: ["copy duration is the whole fight", "restoring leeched powers if I leave the scene"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), cap = T(TBL.mimicAttr, ctx), pcap = lvIdx(ctx.level), slots = hasB(ctx, "Multiple Mimicry") ? 3 : 1, leech = hasB(ctx, "Power Leech");
      const out = [challengeOffer(c, ctx, "Mimicry", "copy a target's ability to match a challenge")];
      const list = c.flags?.mimic ?? [];
      const W = { fighting: 0.8, agility: 0.8, strength: 0.8, presence: 0.35, intuition: 0.2, reason: 0.15 };
      /* copies held, oldest first; with all slots taken a new one replaces the oldest, so its worth is the gain minus what is lost */
      const held = c.flags?.mimicOrder ?? [];
      const oldest = held.length >= slots ? held[0] : null;
      const lost = !oldest ? 0 : oldest.attr ? ((c.attrs[oldest.attr] ?? 0) - (c.flags.mimicAttr?.[oldest.attr] ?? 0)) * W[oldest.attr] : spellValue(getModel("power", oldest.power), c, state, list.find((r) => r.name === oldest.power), api);
      const mkRec = (p) => ({ name: p.name, level: LV[Math.min(lvIdx(p.level), pcap)], boosts: [...(p.boosts ?? [])], limits: [...(p.limits ?? [])] });
      const cands = [];
      for (const t of api.enemiesOf(c).filter((e) => live(e) && e.zone === c.zone)) {
        for (const p of t.powers ?? []) { if (["Mimicry", "Sorcery"].includes(p.name)) continue; const m = getModel("power", p.name); if (!m?.offers) continue; const rec = mkRec(p); if (list.some((r) => r.name === rec.name && lvIdx(r.level) >= lvIdx(rec.level))) continue; cands.push({ t, rec, kind: "power", value: spellValue(m, c, state, rec, api) - lost }); }
        /* [suspicion 9] any of the six attributes can be copied; the AI values the three physical ones most (a mental score only helps resist rolls and banter) */
        for (const [a, w] of Object.entries(W)) { const to = Math.min(t.attrs[a] ?? 0, cap), gain = to - (c.attrs[a] ?? 0); if (gain > 0) cands.push({ t, attr: a, to, kind: "attr", value: gain * w - (held.some((h) => h.attr === a) ? 0 : lost) }); }
      }
      cands.sort((a, b) => b.value - a.value);
      const best = cands[0];
      if (best && best.value > 0) out.unshift(offer({
        id: "mimicry:copy", label: `Mimicry: copy ${best.kind === "power" ? best.rec.name : best.attr}${leech ? " (Power Leech)" : ""}`, cost: "full", kind: "buff", attr: leech ? "fighting" : "presence", power: "Mimicry", targets: "enemy", range: [0, 0],
        score: () => best.value,
        run(s, cc, t, a) {
          const pick = cands.find((x) => x.t === t && x.value > 0) ?? best, tgt = pick.t;
          if (leech) {
            if (typeof a.attack === "function") { if (!touchCore(a, cc, tgt)) return { ok: false, reason: "touch failed" }; }
            else { const r = a.roll(cc, cc.attrs.fighting ?? 0, { kind: "attack", attr: "fighting", push: "auto", target: tgt }), d = defendRoll(a, tgt, "block");
              if ((r.sixes ?? 0) - d < 1) return { ok: false, reason: "touch failed" }; }
          }
          cc.flags.mimic ??= []; cc.flags.mimicOrder ??= [];
          const key = pick.kind === "power" ? { power: pick.rec.name } : { attr: pick.attr };
          const same = cc.flags.mimicOrder.findIndex((h) => h.power === key.power && h.attr === key.attr);
          if (same >= 0) { cc.flags.mimicOrder.splice(same, 1); cc.flags.mimic = cc.flags.mimic.filter((r) => r.name !== key.power); }
          while (cc.flags.mimicOrder.length >= slots) {                 // one slot per copy, attribute or power
            const old = cc.flags.mimicOrder.shift();
            if (old.attr) { cc.attrs[old.attr] = cc.flags.mimicAttr[old.attr]; delete cc.flags.mimicAttr[old.attr]; }
            else cc.flags.mimic = cc.flags.mimic.filter((r) => r.name !== old.power);
          }
          cc.flags.mimicOrder.push(key);
          if (pick.kind === "power") {
            cc.flags.mimic.push({ ...pick.rec, snap: snapshot(cc) });
            const m = getModel("power", pick.rec.name); m?.prepare?.(cc, innerCtx({ api: a }, pick.rec));
            if (leech) { tgt.flags ??= {}; tgt.flags.suppressed ??= []; const i = tgt.powers.findIndex((p) => p.name === pick.rec.name); if (i >= 0) tgt.flags.suppressed.push({ by: cc.id, power: tgt.powers.splice(i, 1)[0] }); }
          } else {
            cc.flags.mimicAttr ??= {}; cc.flags.mimicAttr[pick.attr] ??= cc.attrs[pick.attr]; cc.attrs[pick.attr] = pick.to;
            if (leech) { tgt.flags ??= {}; tgt.flags.halved ??= {}; tgt.flags.halved[pick.attr] ??= tgt.attrs[pick.attr]; tgt.attrs[pick.attr] = Math.ceil(tgt.attrs[pick.attr] / 2); }
          }
          return { copied: pick.kind === "power" ? pick.rec.name : pick.attr, from: tgt.id };
        },
      }));
      for (const rec of list) { const m = getModel("power", rec.name); for (const o of m?.offers?.(c, state, innerCtx(ctx, rec)) ?? []) out.push(wrapOffer(o, "mimic", rec.name)); }
      void list;
      return out;
    },
    onBroken(c) {
      if (!c.flags) return;
      for (const [k, v] of Object.entries(c.flags.mimicAttr ?? {})) c.attrs[k] = v;
      c.flags.mimicAttr = {}; c.flags.mimic = []; c.flags.mimicOrder = [];
    },
  };
  // Mimicry forwards hooks of its copied power (first record wins for single-value hooks)
  const ownBroken = mimicryModel.onBroken;
  forwardHooks(mimicryModel, (c) => c.flags?.mimic?.[0] ?? null);
  const fwdBroken = mimicryModel.onBroken;
  mimicryModel.onBroken = (c, ...rest) => { fwdBroken(c, ...rest); ownBroken(c); };
  P("Mimicry", mimicryModel);
  B("Multiple Mimicry", noteBoost("Mimicry", "Up to 3 attributes/powers copied at once (Mimicry keeps up to 3 records; offers of all are available)."));
  B("Power Leech", noteBoost("Mimicry", "Touch (FIGHTING slugfest roll, no damage) required; the target loses the power / has the attribute halved while the copy lasts."));

  /* ---------------- Mind Control ---------------- */
  const touchCore = (api, c, t) => api.attack(c, t, { kind: "slugfest", attr: "fighting", damage: 0, noDamage: true, stunts: [], label: "touch" }).hit;       // real core: a slugfest touch, no damage
  const touchFirst = (api, c, t) => {
    if (typeof api.attack === "function") return touchCore(api, c, t); const r = api.roll(c, c.attrs.fighting ?? 0, { kind: "attack", attr: "fighting", push: "auto", target: t }); return (r.sixes ?? 0) - defendRoll(api, t, "block") >= 1; };
  P("Mind Control", {
    notes: "Full action, opposed PRESENCE vs a sentient non-huge target in my zone/adjacent zone (no action for the target). On a win the target immediately takes a full turn on my command (api.takeTurn, else its own power offers are fired at its friends), then loses its next ordinary turn and cannot interrupt (status stunned). Area Control: 1 stress per extra target, I roll once and each target rolls on its own. Requires Touch: a successful slugfest touch first. Hypnosis: only outside combat (no combat offer). Outside combat controlling for minutes is utility only.",
    modelled: "partial", ignored: ["command choice is AI-chosen by api.takeTurn or by the borrowed power offers", "break-control roll outside combat"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), out = [challengeOffer(c, ctx, "Mind Control", "control a person for a few minutes outside combat", ["presence"])];
      if (hasL(ctx, "Hypnosis")) return out;
      const touch = hasL(ctx, "Requires Touch"), area = hasB(ctx, "Area Control");
      const rng = touch ? [0, 0] : [0, 1];
      const mk = (extra) => {
        const stress = extra;
        if (!canStress(c, stress)) return null;
        return offer({
          id: `mind:${extra ? "area" + extra : "single"}`, label: `Mind Control${extra ? ` (+${extra} targets)` : ""}`, cost: "full", kind: "control", attr: "presence", stress, power: "Mind Control", targets: "enemy", range: rng,
          score: (s, cc, t) => (t.huge || t.kind === "minions" && false ? -1 : 4 + extra),
          run(s, cc, t, a) {
            const pool = [t, ...(extra ? a.enemiesOf(cc).filter((v) => v !== t && live(v) && !v.huge && a.distance(cc, v) <= 1).slice(0, extra) : [])].filter((v) => !v.huge);
            if (!pool.length) return { ok: false, reason: "huge" };
            if (touch && !touchFirst(a, cc, t)) return { ok: false, reason: "touch failed" };
            const mine = a.roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto" }).sixes ?? 0, res = [];
            for (const v of pool) {
              const theirs = a.roll(v, v.attrs.presence ?? 0, { kind: "resist", attr: "presence", push: "never", source: "Mind Control" }).sixes ?? 0, won = mine - theirs >= 1;
              if (won) { puppet(s, a, cc, v); a.addStatus(v, { id: "stunned", data: { skipNextTurn: true, noInterrupts: true, source: cc.id } }); }
              res.push({ id: v.id, won });
            }
            return { sixes: mine, targets: res };
          },
        });
      };
      for (const n of area ? [2, 1, 0] : [0]) { const o = mk(n); if (o) out.unshift(o); }
      return out;
    },
  });
  function puppet(state, api, c, v) {
    if (typeof api.takeTurn === "function") {
      const t = v.turn, keep = t ? { full: t.full, quick: t.quick, spentQuick: t.spentQuick } : null;
      if (t) { t.full = 1; t.quick = 1; t.spentQuick = 0; }                           // an extra full turn on my command
      try { return api.takeTurn(v, { controller: c, commandSide: c.side }); } finally { if (t) Object.assign(t, keep); }
    }
    const victims = api.alliesOf(v).filter((x) => live(x) && x !== v);
    const offs = [];
    for (const p of v.powers ?? []) { const m = getModel("power", p.name); for (const o of m?.offers?.(v, state, innerCtx({ api }, p)) ?? []) if (["attack", "control", "debuff"].includes(o.kind) && o.targets === "enemy" && o.cost !== "free") offs.push(o); }
    if (!offs.length || !victims.length) return { acted: false };
    const o = offs.sort((x, y) => (y.score?.(state, v, victims[0]) ?? 0) - (x.score?.(state, v, victims[0]) ?? 0))[0];
    const tgt = victims.find((x) => !o.range || (api.distance(v, x) >= o.range[0] && api.distance(v, x) <= o.range[1]));
    return tgt ? { acted: true, result: o.run(state, v, tgt, api) } : { acted: false };
  }
  B("Area Control", noteBoost("Mind Control", "1 stress per extra target; one PRESENCE roll for me, each target resists separately."));
  L("Hypnosis", { power: "Mind Control", modelled: "full", notes: "Only outside combat: no combat offer." });
  L("Requires Touch", { power: "Mind Control", modelled: "full", notes: "Needs a successful slugfest touch (FIGHTING roll) before the PRESENCE roll; range 0/0." });

  /* ---------------- Nullification ---------------- */
  P("Nullification", {
    onTurnStart(c, state, ctx) { releaseOwned(state, apiOf(ctx, state), c, ["nullified"]); },
    notes: "Quick action on my turn or as an interrupt, PRESENCE roll. Ongoing effect in my zone/adjacent zone (a status carrying data.power / data.levelIdx from an enemy source) ends on one six if its level is within mine (basic / Major / Massive / Monstrous). Interrupt: opposed PRESENCE vs the target about to use a power (declared before it rolls), win = the power is negated and the action forfeit (result.negate). Passive power: negated until my next turn (status nullified). Only powers up to my level are affected.",
    modelled: "partial", ignored: ["engine must honour status nullified / power-negated and result.negate"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), mine = lvIdx(ctx.level), out = [challengeOffer(c, ctx, "Nullification", "end / dispel a power effect (magic, toxins)", MENTAL)];
      const zones = near(state, c);
      const effects = [];
      for (const t of allCombatants(state, api, c)) for (const s of t.statuses ?? []) if (s.data?.power && (s.data.levelIdx ?? 0) <= mine && s.data.ownerSide && s.data.ownerSide !== c.side) effects.push({ t, s });
      const inZone = effects.filter((e) => zones.includes(e.t.zone) || (e.s.data.zone && zones.includes(e.s.data.zone)));
      if (inZone.length) out.unshift(offer({
        id: "nullify:effect", label: "Nullification: end an ongoing power effect", cost: "quick", kind: "debuff", attr: "presence", power: "Nullification", score: () => inZone.length * 1.5,
        run(s0, cc, _t, a) {
          const r = a.roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto" });
          if ((r.sixes ?? 0) < 1) return { ok: false };
          const ended = new Set();
          for (const e of inZone) { const key = e.s.data.fxKey, owner = allCombatants(s0, a, cc).find((x) => x.id === e.s.data.ownerId); if (key && owner && !ended.has(owner.id + key)) { endFx(s0, a, owner, key); ended.add(owner.id + key); } else if (a.hasStatus(e.t, e.s.id)) a.removeStatus(e.t, e.s.id); }
          return { ok: true, ended: inZone.length };
        },
      }));
      const passive = (t) => (t.powers ?? []).filter((p) => lvIdx(p.level) <= mine && (() => { const m = getModel("power", p.name); return !!(m?.armorBonus || m?.modifyIncoming || m?.diceBonus); })());
      out.push(offer({
        id: "nullify:passive", label: "Nullification: suppress passive powers", cost: "quick", kind: "debuff", attr: "presence", power: "Nullification", targets: "enemy", range: [0, 1],
        score: (s, cc, t) => passive(t).length * 2,
        run(s, cc, t, a) {
          const r = a.roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto" });
          if ((r.sixes ?? 0) < 1) return { ok: false };
          const names = passive(t).map((p) => p.name);
          a.addStatus(t, { id: "nullified", data: { levelIdx: mine, source: cc.id, names } }); return { ok: true, powers: names };       // until my next turn (onTurnStart below)
        },
      }));
      return out;
    },
    interrupts(c, state, event, ctx) {
      const mine = lvIdx(ctx.level);
      if (!event || !(event.isPower || ["power", "power-use"].includes(event.kind ?? event.type) || (event.type === "attacked" && event.kind === "power"))) return [];
      const att = event.attacker; if (!att || att.side === c.side) return [];
      const lv = lvIdx(event.level ?? event.power?.level);
      if (lv > mine) return [];
      return [offer({
        id: "nullify:negate", label: "Nullification: negate the power being used", cost: "quick", kind: "defend", attr: "presence", power: "Nullification", score: () => 4,
        run(s, cc, _t, a) {
          const m = a.roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto" }).sixes ?? 0;
          const th = a.roll(att, att.attrs.presence ?? 0, { kind: "resist", attr: "presence", push: "never", source: "Nullification" }).sixes ?? 0;
          if (m - th < 1) return { ok: false, defenseSixes: 0 };
          return { ok: true, negate: true };
        },
      })];
    },
  });

  /* ---------------- Plant Control ---------------- */
  P("Plant Control", {
    notes: "Full-action slugfest attack (FIGHTING) Damage 3/4/5/6 against a target in the affected zone(s) (1/2/3/4 zones, one mine or adjacent) as long as plants are there (terrain woods or env.plants; Lifeseed can bring plants to life). Can be blocked, cannot be counterattacked. Grapple version: on success the target is immobilised without me holding it (STRENGTH roll full action frees). Massive Growth: 1 stress, area effect.",
    modelled: "full", ignored: ["growing greenery as a terrain effect"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.plantDmg, ctx), n = T(TBL.zones, ctx), out = [challengeOffer(c, ctx, "Plant Control", "grow / command plants (barriers, rescues)")];
      const zs = chooseZones(state, api, c, n, { score: () => 1, fill: true });
      const covered = zs ? zs.zones : near(state, c).slice(0, n);
      const plantsIn = (z) => envOf(state, z, "plants", false);
      const mk = (grapple, area) => {
        const stress = area ? 1 : 0; if (!canStress(c, stress)) return null;
        const pool = (c.attrs.fighting ?? 0);
        return offer({
          id: `plant:${grapple ? "grapple" : "strike"}${area ? "-area" : ""}`, label: `Plant Control: ${grapple ? "entangle" : "lash"}${area ? " (area)" : ""}`, cost: "full", kind: grapple ? "control" : "attack", attr: "fighting", stress, power: "Plant Control", targets: "enemy", range: [0, 1], damage: grapple ? 0 : dmg,
          score: (s, cc, t) => (plantsIn(t.zone) && covered.includes(t.zone) ? pH(pool) * (grapple ? 3 : Math.max(0, dmg - (t.armor ?? 0)) * (area ? api.inZone(t.zone).length * 0.7 : 1)) : -1),
          run(s, cc, t, a) {
            if (!plantsIn(t.zone)) return { ok: false, reason: "no plants" };
            const victims = area ? a.inZone(t.zone).filter((v) => live(v) && v !== cc) : [t];
            const res = strike(s, cc, victims, a, { id: `plant`, attr: "fighting", damage: grapple ? 0 : dmg, noDamage: grapple, defence: "block", hitKind: "slugfest", noCounter: true, stunts: !grapple, onHit: (v, h) => { if (grapple && !v.huge) { immobilise(a, cc, v, true); h.immobilised = true; } } });
            return { sixes: res.sixes, hits: res.hits.map((h) => ({ id: h.target.id, taken: h.taken, immobilised: h.immobilised })), missed: res.misses.map((m) => m.id) };
          },
        });
      };
      for (const [g, ar] of [[false, false], [true, false], [false, hasB(ctx, "Massive Growth")]]) { const o = mk(g, ar); if (o) out.unshift(o); }
      if (hasB(ctx, "Lifeseed") && canStress(c, 1)) out.push(offer({ id: "plant:lifeseed", label: "Lifeseed: bring plants to life", cost: "quick", kind: "utility", stress: 1, power: "Plant Control", score: () => (plantsIn(c.zone) ? 0 : 1),
        run(s, cc) { const z = zoneObj(s, cc.zone); if (z) { z.env ??= {}; z.env.plants = true; } return { zone: cc.zone, plants: true }; } }));
      return out;
    },
  });
  B("Massive Growth", noteBoost("Plant Control", "Plant slugfest attack gets area effect for 1 stress."));
  B("Lifeseed", noteBoost("Plant Control", "1 stress, quick: plants spring up in my zone (sets zone.env.plants)."));

  /* ---------------- Sorcery ---------------- */
  const SORCERY_DEFAULT = ["Blast", "Fire Control", "Electricity Control", "Cold Control", "Telekinesis", "Matter Control", "Water Control", "Mind Control", "Illusion", "Barrier", "Flight", "Protection", "Healing", "Plant Control", "Earthquake"];
  const sorceryLevel = (c, ctx, name) => {
    const sig = ctx.item?.signatureSpells ?? c.flags?.signatureSpells ?? {};
    const steps = sig[name] ?? 0;
    return LV[Math.min(3, steps)];                 // no Signature Spell = basic; each pick of the boost = one more step (Major..Monstrous)
  };
  const sorceryModel = {
    notes: "Full action: PRESENCE roll to prepare a spell that duplicates one other power (basic level; Signature Spell raises the chosen power to Major/Massive/Monstrous; ctx.item.signatureSpells = {powerName: stepsOfBoost}). On success take 1 stress and use the power until I am broken; one power at a time; on failure I cannot retry the same power this scene. Repertoire = ctx.item.spells or a default list; the other power's model is fetched by name at call time (no numbers duplicated). Ritual Casting: preparation takes minutes so there is no in-combat preparation.",
    modelled: "partial", ignored: ["spell duration (minutes)", "powers lacking a registered model", "armor / health bonuses from a borrowed prepare() are restored when I am broken"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), out = [challengeOffer(c, ctx, "Sorcery", "cast a spell to match any approach", ["presence"])];
      const act = c.flags?.spell;
      if (act) {
        const m = getModel("power", act.name);
        for (const o of m?.offers?.(c, state, innerCtx(ctx, act)) ?? []) out.push(wrapOffer(o, "spell", act.name));
        return out;
      }
      if (hasL(ctx, "Ritual Casting")) return out;
      const pool = ctx.item?.spells ?? SORCERY_DEFAULT, failed = c.flags?.sorceryFailed ?? [];
      const cands = [];
      for (const name of pool) {
        if (name === "Sorcery" || name === "Mimicry" || failed.includes(name)) continue;
        const m = getModel("power", name); if (!m) continue;
        const rec = { name, level: sorceryLevel(c, ctx, name), boosts: [], limits: [] };
        const value = spellValue(m, c, state, rec, api);
        if (value > 0) cands.push({ name, rec, value });
      }
      cands.sort((a, b) => b.value - a.value);
      const best = cands[0];
      if (best) out.unshift(offer({
        id: `sorcery:prepare:${best.name}`, label: `Sorcery: prepare ${best.name}${best.rec.level !== "basic" ? ` (${best.rec.level})` : ""}`, cost: "full", kind: "buff", attr: "presence", power: "Sorcery",
        score: () => best.value * 0.8,
        run(s, cc, _t, a) {
          const r = a.roll(cc, cc.attrs.presence ?? 0, { kind: "other", attr: "presence", push: "auto" });
          if ((r.sixes ?? 0) < 1) { cc.flags.sorceryFailed = [...(cc.flags.sorceryFailed ?? []), best.name]; return { ok: false, failed: best.name }; }
          if (canStress(cc, 1)) a.stress(cc, 1);
          cc.flags.spell = { ...best.rec, snap: snapshot(cc) };
          getModel("power", best.name)?.prepare?.(cc, innerCtx({ api: a }, best.rec));
          return { ok: true, spell: best.name, level: best.rec.level };
        },
      }));
      return out;
    },
  };
  forwardHooks(sorceryModel, (c) => c.flags?.spell ?? null);
  sorceryModel.onBroken = (c, state, ctx) => { const rec = c.flags?.spell; if (rec) { getModel("power", rec.name)?.onBroken?.(c, state, innerCtx(ctx, rec)); const sn = rec.snap; delete c.flags.spell; restore(c, sn); } };
  P("Sorcery", sorceryModel);
  B("Signature Spell", { power: "Sorcery", modelled: "partial", notes: "Raises the chosen power's spell level: ctx.item.signatureSpells[powerName] = number of times the boost was taken (1 = Major, 2 = Massive, 3 = Monstrous).", ignored: ["boost does not carry the chosen power name by itself"] });
  L("Ritual Casting", { power: "Sorcery", modelled: "full", notes: "Preparation takes minutes: no in-combat spell preparation offers." });

  /* ---------------- Sound Control ---------------- */
  P("Sound Control", {
    notes: "Full action shooting attack, Range 0/1, no damage: on a hit PRESENCE roll or the target misses its next turn and cannot interrupt. Armor has no effect; huge creatures and targets not relying on hearing (flags.noHearing) are immune. Sonic Boom: 1 stress, area. Sonar: see in total darkness (immune to Darkness Control).",
    modelled: "full", ignored: ["imitating sounds (PRESENCE roll)", "sound shaping utility"],
    offers(c, state, ctx) { return [...blindOffers(c, ctx, "sound", "Sonic Boom", "sonic burst", (t) => t.huge || t.flags?.noHearing), challengeOffer(c, ctx, "Sound Control", "shape sound (distraction, mimicry, amplification)")]; },
  });
  B("Sonic Boom", noteBoost("Sound Control", "1 stress: the sonic burst gets area effect."));
  B("Sonar", noteBoost("Sound Control", "Perceive normally in total darkness: not affected by Darkness Control (checked in its model)."));

  /* ---------------- Summoning ---------------- */
  const BASE_ALLY = { fighting: 4, agility: 4, strength: 4, reason: 4, intuition: 4, presence: 4 };
  const resolveOf = (a) => Math.ceil((a.reason + a.intuition + a.presence) / 2);
  function buildAllies(c, ctx, choices, n) {
    const attrs = { ...BASE_ALLY }; let count = 3, powers = [], talents = [], stress = 0;
    for (const ch of choices) {
      if (ch === "more") count += 2;
      else if (ch === "versatile") { attrs.fighting += 2; attrs.strength += 2; }
      else if (ch === "powered") { stress += 1; powers.push({ name: ctx.item?.alliesPower ?? "Blast", level: "basic", boosts: [], limits: [] }); }
    }
    return { id: `${c.id}-summon-${n}`, name: `${c.name}'s allies`, side: c.side, kind: "minions", attrs, health: { value: count, max: count }, resolve: { value: resolveOf(attrs), max: resolveOf(attrs) },
      armor: 0, huge: false, minions: { count }, zone: c.zone, alt: 0, speed: 1, slugfestBonus: 0, slugfestDamageOverride: null, powers, talents, drawbacks: [], gear: [],
      turn: { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }, statuses: [], crits: [], broken: false, stressedOut: false, dead: false,
      flags: { summonedBy: c.id, actsWithOwner: true }, stats: {}, _stress: stress };
  }
  const defaultChoices = (k) => Array.from({ length: k }, (_, i) => (i % 2 === 0 ? "more" : "versatile"));
  function spawn(state, api, c, ctx, g) {
    const stress = g._stress; delete g._stress;
    if (stress && canStress(c, stress)) api.stress(c, stress);
    c.flags.summon ??= { groups: [], n: 0 }; c.flags.summon.groups.push(g);
    if (typeof api.spawn === "function") { g.flags.engineManaged = true; api.spawn([g], { owner: c }); if (typeof api.takeTurn === "function") api.takeTurn(g); }       // the allies can act on the turn they appear (their own card follows from the next round)
    else if (Array.isArray(state?.combatants)) state.combatants.push(g);
    return g;
  }
  const aliveGroups = (c) => (c.flags?.summon?.groups ?? []).filter((g) => !g.dead && !g.broken && g.health.value > 0);
  function alliesAct(state, api, c) {
    for (const g of aliveGroups(c)) {
      if (g.flags.engineManaged) continue;
      const foes = api.enemiesOf(g).filter(live); if (!foes.length) continue;
      let tgt = foes.find((f) => f.zone === g.zone && f.alt === g.alt);
      if (!tgt) {
        const nearest = foes.map((f) => ({ f, d: api.distance(g, f) })).sort((a, b) => a.d - b.d)[0];
        if (nearest && Number.isFinite(nearest.d)) { const p = state?.map ? route(state.map, g.zone, nearest.f.zone, { breach: false }) : null; api.move(g, p && p.length > 1 ? p[1] : nearest.f.zone); }
        tgt = foes.find((f) => f.zone === g.zone && f.alt === g.alt);
      }
      if (!tgt) continue;
      const helpers = Math.min(9, Math.max(0, g.health.value - 1)), pool = (g.attrs.fighting ?? 0) + helpers;
      const r = api.roll(g, pool, { kind: "attack", attr: "fighting", push: "never", target: tgt }), d = defendRoll(api, tgt, "block");
      if ((r.sixes ?? 0) - d >= 1) api.hit(tgt, { amount: Math.ceil((g.attrs.strength ?? 0) / 2) + (g.slugfestBonus ?? 0), kind: "slugfest", sharp: false, bypassArmor: false, from: g, stress: 0 });
    }
  }
  P("Summoning", {
    notes: "Full action: summon 3 allies with rating 4 in every attribute and Resolve 6 (ceil((REASON+INTUITION+PRESENCE)/2)) as one minion group (Health = members), arriving in my zone, acting on my turn. Features per use: 1/2/3/4 by level. Reading of the AI choice: alternate more allies (+2 members) and versatile allies (+2 FIGHTING and STRENGTH); override with ctx.item.summonFeatures (also 'powered' = 1 stress + ctx.item.alliesPower). No new summoning while any ally group lives. Delayed Summoning: they arrive at the start of my next turn. They last until broken, until I am broken, or until dismissed. Engine: api.spawn(group, { owner }) manages them; otherwise they are pushed into state.combatants and act at the end of my turn through a local routine (move one zone, slugfest attack FIGHTING + helpers, Damage = half STRENGTH rounded up).",
    modelled: "partial", ignored: ["powered allies' powers are not used by the local routine", "talent choice", "shared perception"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), out = [challengeOffer(c, ctx, "Summoning", "send helpers (bodies for rescue / labour)")];
      if (aliveGroups(c).length || c.flags?.summonPending) return out;
      const k = T(TBL.features, ctx), choices = ctx.item?.summonFeatures ?? defaultChoices(k), delayed = hasL(ctx, "Delayed Summoning");
      const preview = buildAllies(c, ctx, choices, 0);
      out.unshift(offer({
        id: "summon:allies", label: `Summoning: ${preview.health.max} allies (${choices.join(", ")})`, cost: "full", kind: "buff", power: "Summoning",
        score: () => preview.health.max * 1.2 + (preview.attrs.fighting - 4) * 0.5 - (delayed ? 2 : 0),
        run(s, cc, _t, a) {
          cc.flags.summon ??= { groups: [], n: 0 }; const idx = cc.flags.summon.n++;
          const g = buildAllies(cc, ctx, choices, idx);
          if (delayed) { cc.flags.summonPending = { choices, g }; return { delayed: true, members: g.health.max }; }
          spawn(s, a, cc, ctx, g); return { members: g.health.max, attrs: g.attrs, resolve: g.resolve.max };
        },
      }));
      return out;
    },
    onTurnStart(c, state, ctx) { const p = c.flags?.summonPending; if (p) { delete c.flags.summonPending; p.g.zone = c.zone; spawn(state, apiOf(ctx, state), c, ctx, p.g); } },
    onTurnEnd(c, state, ctx) { alliesAct(state, apiOf(ctx, state), c); },
    onBroken(c) { for (const g of aliveGroups(c)) { g.dead = true; g.health.value = 0; } },
  });
  L("Delayed Summoning", { power: "Summoning", modelled: "full", notes: "The allies arrive at the start of my next turn (flags.summonPending, spawned in onTurnStart)." });

  /* ---------------- Technology Control ---------------- */
  P("Technology Control", {
    notes: "Full action: operate any technology in my zone/adjacent zone (utility / challenge: REASON). Combat use: seize a weapon an enemy carries (gear kind weapon with a damage rating) and fire it at its holder with AGILITY, weapon Damage and sharp flag; REASON roll needed only for unusual use. Control lasts minutes or until broken.",
    modelled: "partial", ignored: ["restricted operations / unusual use roll", "operating vehicles and machinery in scenes"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), out = [challengeOffer(c, ctx, "Technology Control", "operate / shut down / override machinery", ["reason", "intuition", "presence"])];
      for (const e of api.enemiesOf(c).filter(live)) {
        const w = (e.gear ?? []).filter((g) => g.kind === "weapon" && (g.damage ?? 0) > 0).sort((a, b) => b.damage - a.damage)[0];
        if (!w) continue;
        out.unshift(offer({
          id: `tech:turn-weapon:${e.id}`, label: `Technology Control: turn ${w.name}`, cost: "full", kind: "attack", attr: "agility", power: "Technology Control", targets: "enemy", range: [0, 1], damage: w.damage,
          score: (s, cc, t) => (t === e ? pH(cc.attrs.agility ?? 0) * Math.max(0, w.damage - (t.armor ?? 0)) : -1),
          run(s, cc, t, a) { const res = strike(s, cc, [t], a, { id: "tech", damage: w.damage, sharp: !!w.sharp, defence: "dodge" }); return { weapon: w.name, sixes: res.sixes, hits: res.hits.map((h) => ({ id: h.target.id, taken: h.taken })) }; },
        }));
      }
      return out;
    },
  });

  /* ---------------- Telekinesis ---------------- */
  P("Telekinesis", {
    notes: "Full action: move a character or object up to weight rating 4/6/8/10 (+1 per stress, max +2) up to 2/3/4/5 zones. Against an unwilling character: AGILITY roll the target may dodge like a shot; on success throw it (knockback path rules from zones.mjs): impacts with barriers do 3/4/5/6 (level Damage) minus barrier Armor each. Also a shooting attack Damage 3/4/5/6, Range 0/2..0/5. Character weight rating is not in the book: assumed 3 (huge 7, or target.weight). Minion groups move as a single character. Multiple Targets is not simulated.",
    modelled: "full", ignored: ["precise object manipulation", "Multiple Targets (several movers)", "moving willing allies except as a rescue offer"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.tkDmg, ctx), rng = [0, T(TBL.tkRange, ctx)], base = T(TBL.weight, ctx), mv = T(TBL.tkMove, ctx);
      const out = [challengeOffer(c, ctx, "Telekinesis", "lift / move objects and people (rescue, debris)")];
      out.unshift(shotOffer(c, ctx, { id: "telekinesis:hurl", label: `Telekinesis: hurl objects (Damage ${dmg})`, power: "Telekinesis", damage: dmg, range: rng }));
      const throwOffer = offer({
        id: "telekinesis:throw", label: `Telekinesis: throw an enemy (up to ${mv} zones)`, cost: "full", kind: "control", attr: "agility", power: "Telekinesis", targets: "enemy", range: [0, 1],
        score: (s, cc, t) => (stressForWeight(weightOf(t), base) === null ? -1 : barrierNear(s, t.zone, mv) ? 0.9 * Math.max(0, dmg - 1) + 0.5 : 0.15),       // a throw only pays off when it slams the target into a barrier
        run(s, cc, t, a) {
          const need = stressForWeight(weightOf(t), base);
          if (need === null || !canStress(cc, need)) return { ok: false, reason: "too heavy" };
          if (need) a.stress(cc, need);
          const res = strike(s, cc, [t], a, { id: "telekinesis:throw", noDamage: true, defence: "dodge", stunts: false });
          if (!res.hits.length) return { ok: false, sixes: res.sixes };
          const th = throwTarget(s, a, cc, t, mv, dmg, "enemy");
          return { ok: true, thrown: th.moved, zone: th.zone, impacts: th.hits };
        },
      });
      out.push(throwOffer);
      out.push(offer({
        id: "telekinesis:rescue", label: "Telekinesis: pull an ally away", cost: "quick", kind: "move", power: "Telekinesis", targets: "ally", range: [0, 1],
        score: (s, cc, t) => (t.health.value <= t.health.max * 0.3 && state?.map ? 3 : -1),
        run(s, cc, t, a) { const th = throwTarget(s, a, cc, t, mv, 0, "ally"); return { moved: th.moved, zone: th.zone }; },
      }));
      return out;
    },
  });
  B("Multiple Targets", { power: "Telekinesis", modelled: "none", notes: "Several movers for 1 stress each beyond the first (same start/end zone, total weight within limit). Not simulated.", ignored: ["multi-target throws"] });

  /* ---------------- Water Control ---------------- */
  P("Water Control", {
    notes: "Full action shooting attack Damage 1/3/4/5, Range 0/1; 1 stress for area effect; alternatively move the target (not huge) into an adjacent zone of my choice instead of damage. Needs water in my zone or adjacent zone (assumed present unless env.water === false; Wellspring: 1 stress makes my own). Submersion limit: only usable while I am fully submerged (flags.submerged). Flooding / draining zones is utility. The Knockback stunt is not used (Double Damage only).",
    modelled: "full", ignored: ["Knockback stunt", "flood/drain as terrain"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.watDmg, ctx), out = [challengeOffer(c, ctx, "Water Control", "move / hold back water, put out fires")];
      const submerged = !!(c.flags?.submerged || envOf(state, c.zone, "submerged", false));
      if (hasL(ctx, "Submersion") && !submerged) return out;
      const waterHere = near(state, c).some((z) => envOf(state, z, "water", true));
      const wells = hasB(ctx, "Wellspring");
      if (!waterHere && !(wells && canStress(c, 1))) return out;
      const wst = !waterHere ? 1 : 0;
      for (const area of [false, true]) {
        const stress = wst + (area ? 1 : 0); if (!canStress(c, stress)) continue;
        out.unshift(shotOffer(c, ctx, { id: `water:jet${area ? "-area" : ""}`, label: `Water Control: jet${area ? " (area)" : ""}`, power: "Water Control", damage: dmg, range: [0, 1], area, stress }));
      }
      if (canStress(c, wst)) {
        const o = shotOffer(c, ctx, { id: "water:push", label: "Water Control: wash a target into an adjacent zone", power: "Water Control", damage: 0, range: [0, 1], noDamage: true, stress: wst, mode: "move" });
        o.run = (s, cc, t, a) => {
          const res = strike(s, cc, [t], a, { id: o.id, noDamage: true, defence: "dodge", stunts: false });
          if (!res.hits.length || t.huge) return { ok: false, sixes: res.sixes };
          const opts = neighbors(s, t.zone), enemies = a.enemiesOf(cc).filter(live);
          const dest = opts.map((z) => ({ z, v: -enemies.filter((e) => e.zone === z).length * 0 + (Number.isFinite(a.distance({ zone: z, alt: 0 }, cc)) ? a.distance({ zone: z, alt: 0 }, cc) : 0) })).sort((x, y) => y.v - x.v)[0];
          if (dest) a.move(t, dest.z);
          return { ok: true, moved: dest?.z ?? null };
        };
        out.unshift(o);
      }
      return out;
    },
  });
  B("Wellspring", noteBoost("Water Control", "1 stress: create my own water, so no water source is needed."));
  L("Submersion", { power: "Water Control", modelled: "full", notes: "Water Control offers only exist while flags.submerged (or zone env.submerged) is true." });

  /* ---------------- Weather Control ---------------- */
  P("Weather Control", {
    notes: "Full action: a storm over 1/2/3/4 zones (one mine or adjacent): all movement there becomes a full action with a STRENGTH roll and all shooting attacks in the zone get -3 dice; I am unaffected; lasts until I am broken. Weather shot (lightning, wind, hail): Damage 3/4/5/6, Range 0/1..0/4 (basic Damage 3 and Range 0/1 read from the Major pattern: the book text of the basic attack is cut). Hurricane: 1 stress, area. Cyclone: the storm wrecks its zones and everyone inside rolls STRENGTH or is thrown into an adjacent zone of my choice. Air Control Only: the general weather change is not available (challenge 'Tame the Weather').",
    modelled: "full", ignored: ["precipitation / temperature changes", "STRENGTH movement roll is engine side (status storm data.moveRoll)"],
    offers(c, state, ctx) {
      const api = apiOf(ctx, state), dmg = T(TBL.wxDmg, ctx), rng = [0, T(TBL.wxRange, ctx)], n = T(TBL.zones, ctx);
      const out = [challengeOffer(c, ctx, "Weather Control", "change the weather (storms, fog, rain)", MENTAL, hasL(ctx, "Air Control Only") ? { excludes: ["Tame the Weather"] } : {})];
      for (const area of [false, true]) {
        if (area && (!hasB(ctx, "Hurricane") || !canStress(c, 1))) continue;
        out.unshift(shotOffer(c, ctx, { id: `weather:bolt${area ? "-area" : ""}`, label: `Weather Control: lightning${area ? " (area)" : ""}`, power: "Weather Control", damage: dmg, range: rng, area, stress: area ? 1 : 0 }));
      }
      if (!c.flags?.fx?.storm) {
        const shoots = (z) => api.inZone(z).reduce((s, t) => (!live(t) || t === c ? s : s + (t.side === c.side ? -1 : 1)), 0);
        const ch = chooseZones(state, api, c, n, { score: shoots });
        if (ch && ch.score > 0) out.unshift(offer({
          id: "weather:storm", label: `Weather Control: storm over ${n} zone(s)`, cost: "full", kind: "control", power: "Weather Control", score: () => ch.score * 1.2,
          run(s, cc, _t, a) {
            const pick = chooseZones(s, a, cc, n, { score: shoots }) ?? ch;
            startFx(cc, "storm", pick.zones, ctx, { power: "Weather Control" });
            const thrown = [];
            if (hasB(ctx, "Cyclone")) {
              for (const z of pick.zones) {
                if (wreckableNow(s, z)) wreckZone(s, a, z);
                for (const t of a.inZone(z).filter((x) => live(x) && x !== cc)) {
                  const r = a.roll(t, t.attrs.strength ?? 0, { kind: "other", attr: "strength", push: "auto" });
                  if ((r.sixes ?? 0) < 1) { const opts = neighbors(s, z).filter((y) => !pick.zones.includes(y)); if (opts.length) { const dz = cycloneDest(s, a, cc, t, opts); a.move(t, dz); thrown.push(t.id); } }
                }
              }
            }
            refreshStorm(s, a, cc);
            return { zones: pick.zones, thrown };
          },
        }));
      }
      return out;
    },
    onRoundStart(c, state, ctx) { refreshStorm(state, apiOf(ctx, state), c); },
    onBroken(c, state, ctx) { endFx(state, apiOf(ctx, state), c, "storm"); },
  });
  const refreshStorm = (state, api, c) => refreshFx(state, api, c, "storm", () => ({ moveCostsFull: true, moveRoll: "strength", shootingDice: -3 }));     // shooting dice: statusModels.storm.diceBonus
  B("Hurricane", noteBoost("Weather Control", "Weather shot gets area effect for 1 stress."));
  B("Cyclone", noteBoost("Weather Control", "The storm wrecks its zone(s); each character inside rolls STRENGTH or is thrown into an adjacent zone."));
  L("Air Control Only", { power: "Weather Control", modelled: "full", notes: "No general weather change: the Weather Control challenge offer excludes the objective 'Tame the Weather'." });

  /* ---------------- shared slide offers (Ice Slide / Earth Drift) ---------------- */
  function slideOffers(c, tag, power, boost) {
    const mk = (zones, stress, cost) => (canStress(c, stress) ? offer({
      id: `${tag}:slide${zones}-${cost}`, label: `${boost}: move up to ${zones} zones`, cost, kind: "move", stress, power, score: () => 0.5,
      run(s, cc, t, a) { const foes = a.enemiesOf(cc).filter(live); if (!foes.length || !s?.map) return { ok: false }; const p = route(s.map, cc.zone, foes.sort((x, y) => a.distance(cc, x) - a.distance(cc, y))[0].zone); if (!p) return { ok: false }; const dest = p[Math.min(zones, p.length - 1)]; a.move(cc, dest); return { zone: dest, moved: Math.min(zones, p.length - 1) }; },
    }) : null);
    return [mk(2, 0, "quick"), mk(2, 0, "full"), mk(4, 1, "quick"), mk(4, 1, "full")].filter(Boolean);
  }
}

/* status models for the conditions control powers put on others (merged into the engine's status models by attack-defense.mjs) */
export const statusModels = {
  deceived: {         // Illusion: the victim wastes its next full action on the phantom
    onTurnStart(c) { const t = c.turn; if (t) t.full = 0; },
    onTurnEnd(c, state) { state.api.removeStatus(c, "deceived"); },
  },
  storm: {            // Weather Control: shooting attacks inside the storm get -3 dice
    diceBonus(c, roll) { return roll?.kind === "attack" && roll.attackerKind === "shooting" ? -3 : 0; },
  },
  "ice-barrier": {    // Cold Control barrier on an ally: Armor 3 (data.armor, counted by the core), breached once damage gets through
    onDamaged(c, taken, state) { if ((typeof taken === "number" ? taken : (taken?.taken ?? 0)) > 0) for (const s of [...(c.statuses ?? [])]) if (s.id === "ice-barrier") state.api.removeStatus(c, s.id); },
  },
};

export default register;
export { register };
void coverage;
