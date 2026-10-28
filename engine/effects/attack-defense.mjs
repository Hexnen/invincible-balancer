/* Effect models: ATTACK powers (Blast, Strike, Emanation, Snare, Stun, Affliction, Distress) and DEFENSE powers
   (Adaptation, Regeneration, Immunity, Protection, Barrier, Immortality, Defiance) + their boosts and limits.
   Rules: data/book/ch3.md (power texts), ch4.md (shooting, slugfest, armor, stress). Numbers only, no book prose.
   See attack-defense.coverage.json for the per-item notes / needs.

   Conventions used here (the combat core is written concurrently, so these are best-effort and listed under "needs"):
   - Offer.stress is paid by the engine when the offer is chosen; run() never charges it a second time. Push stress comes from api.roll.
   - Conditions I put on combatants are statuses: "immobilised" (Snare), "stunned", "afflicted", "toxic" (Toxic Strike), "barrier", "adapted".
     Their per-turn behaviour lives in the exported `statusModels` (same hook names as a model) which the engine should run for every status.
   - Armor is a single best source: Protection/Barrier/Defiance expose `armorBonus`; I never write c.armor. */
import { getModel } from "./registry.mjs";
import { pHit } from "../dice.mjs";
import { statusModels as controlStatusModels, lostTurnValue } from "./control.mjs";
import { guardReg, setSlugfestSource, packOnly } from "./shared.mjs";
export { setSlugfestSource };

export const LEVELS = ["basic", "major", "massive", "monstrous"];
export const TABLE = {
  Blast: { damage: [3, 4, 5, 6], range: [3, 4, 5, 6] },
  Distress: { damage: [3, 4, 5, 6], range: [3, 4, 5, 6] },
  Strike: { bonus: [1, 2, 3, 4], halveStress: 1 },
  Snare: { range: 1, breakPenalty: [2, 3, 4, 5] },
  Stun: { damage: 3, range: 3, presencePenaltyPotent: 2 },
  Affliction: { damage: 3, range: 1, penalty: 3, potentPenalty: 4 },
  Emanation: { bonus: 2, potentBonus: 3, potentTouch: 4 },
  Protection: { armor: [2, 3, 4, 5] },
  Barrier: { armor: [3, 4, 5, 6], max: [3, 4, 5, 6] },
  Defiance: { armor: [3, 4, 5, 6], dice: [3, 4, 5, 6] },
  Regeneration: { perTurn: 1 },
  Adaptation: { stress: 1 },
  /* rounds until a dead Immortal returns, per level (a round is ~10 s; "a few minutes" = 30 rounds; weeks/days/hours never fit one scene) */
  Immortality: { returnRounds: [Infinity, Infinity, Infinity, 30] },
};
/* powers whose effects count as "mind-altering" for Defiance's dice bonus */
export const MIND_POWERS = ["Stun", "Mind Control", "Telepathy", "Affliction", "Illusion"];
const NON_KINETIC = new Set(["fire", "toxin", "poison", "disease", "electricity", "lightning", "cold", "radiation", "acid", "sonic"]);
const KINETIC = new Set(["kinetic", "physical", "fists", "bullets", "slugfest", "shooting", "blunt"]);

/* ---------- small helpers ---------- */
const lvOf = (ctx) => Math.max(0, LEVELS.indexOf(ctx?.level ?? "basic"));
const has = (list, n) => (list ?? []).includes(n);
const A = (state, ctx) => ctx?.api ?? state?.api;
const ctxOf = (api, p) => ({ level: p.level ?? "basic", boosts: p.boosts ?? [], limits: p.limits ?? [], item: p, api });
const turnOf = (c) => (c.turn ??= { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 });
const flags = (c) => (c.flags ??= {});
const bestAttr = (c, list) => list.reduce((b, a) => ((c.attrs?.[a] ?? 0) > (c.attrs?.[b] ?? 0) ? a : b), list[0]);
const stressedOut = (c) => !!c.stressedOut || (c.resolve && c.resolve.value <= 0);
const canInterrupt = (api, c) => !api.hasStatus(c, "stunned") && (turnOf(c).quick ?? 0) > 0 && (c.turn.interruptsLeft ?? 1) > 0;
const spendQuick = (c) => { const t = turnOf(c); t.quick = Math.max(0, (t.quick ?? 0) - 1); t.spentQuick = (t.spentQuick ?? 0) + 1; t.interruptsLeft = Math.max(0, (t.interruptsLeft ?? 1) - 1); };
const d6 = (api) => 1 + Math.floor(api.rng() * 6);

export const slugfestDamage = (c) => c.slugfestDamageOverride ?? Math.ceil((c.attrs?.strength ?? 0) / 2) + (c.slugfestBonus || 0);

/* best armor rating currently protecting `t` against `hit` (mirrors the engine rule "one armor at a time"); skip = power name to leave out */
export function armorOf(api, t, hit = {}, skip = null) {
  if (hit.bypassArmor) return 0;
  if (!skip && typeof api?.armorOf === "function") return api.armorOf(t, hit);     // real combat core: single best armor incl. statuses, gear, all power models
  let a = t.armor || 0;
  for (const g of t.gear ?? []) if (g.kind === "armor") a = Math.max(a, g.armor || 0);
  for (const p of t.powers ?? []) {
    if (p.name === skip) continue;
    const m = getModel("power", p.name);
    if (m?.armorBonus) a = Math.max(a, m.armorBonus(t, hit, ctxOf(api, p)) || 0);
  }
  for (const s of t.statuses ?? []) if (s.id === "barrier") a = Math.max(a, s.data?.armor || 0);
  return a;
}

/* ---------- local combat resolution (best-effort; the core's own resolver is preferred, see needs) ---------- */
function defendRoll(api, def, kind) {
  if (!canInterrupt(api, def)) return null;
  spendQuick(def);
  const attr = kind === "block" ? "fighting" : "agility";
  return api.roll(def, def.attrs?.[attr] ?? 1, { kind, attr, push: "never" });
}

/* an attack roll against one or more targets (area / several snares: one roll, each target defends on its own) */
function rollAgainst(api, c, targets, { attr, dice = 0, kind }) {
  const defs = targets.map((t) => defendRoll(api, t, kind === "slugfest" ? "block" : "dodge"));
  const att = api.roll(c, (c.attrs?.[attr] ?? 0) + dice, { kind: "attack", attr, push: "auto", target: targets[0] });
  return targets.map((t, i) => ({ target: t, att, def: defs[i], net: Math.max(0, att.sixes - (defs[i]?.sixes ?? 0)) }));
}

/* PRESENCE roll "no action" to resist a mind-affecting effect; true = resisted */
function resistPresence(api, t, source, penalty = 0) {
  const pool = Math.max(1, (t.attrs?.presence ?? 1) - penalty);
  const r = api.roll(t, pool, { kind: "resist", attr: "presence", source, push: "auto", noStatusPenalty: true });
  return r.sixes >= 1;
}

function stunOut(api, t, source, penalty) {
  if (t.huge) return { stunned: false, why: "huge" };
  if (resistPresence(api, t, source, penalty)) return { stunned: false };
  turnOf(t).interruptsLeft = 0;
  api.addStatus(t, { id: "stunned", data: { source } });   // no 'rounds': the core removes it when the missed turn passes (rounds:1 would expire at round end, before the turn)
  return { stunned: true };
}

function criticalHit(api, t, dmg) {
  if (t.flags?.impervious || t.huge) return false;
  const bonus = d6(api) + Math.min(6, dmg);
  if (typeof api.crit === "function") api.crit(t, bonus);
  else (t.crits ??= []).push({ source: "deadly-hit", roll: bonus });
  return true;
}

/* one target of an attack: base amount, stunts from the surplus sixes, then the power's own effect. spec fields:
   effect "damage"|"stress"|"stun"|"afflict"|"snare"; damage, sharp, bypassArmor, stunts[], armorHalf, penalty, kind */
function resolveOn(api, state, c, r, spec, hitSet = new Set()) {
  const t = r.target;
  const out = { target: t.id, hit: r.net > 0, damage: 0, stunts: [] };
  if (r.net <= 0) return out;
  let extra = r.net - 1;
  let amount = spec.damage;
  const allowed = spec.stunts ?? [];
  if (extra > 0 && allowed.includes("double")) { amount *= 2; extra--; out.stunts.push("double"); }
  let deadly = false;
  if (extra > 0 && allowed.includes("deadly") && spec.sharp && !t.huge) { deadly = true; extra--; out.stunts.push("deadly"); }
  const trickTargets = [];
  if (allowed.includes("trick")) {
    const pool = api.inZone(t.zone).filter((x) => x !== t && x !== c && !hitSet.has(x) && x.side !== c.side && !x.dead);
    while (extra > 0 && pool.length) { trickTargets.push(pool.shift()); extra--; out.stunts.push("trick"); }
  }
  let suppress = false;
  if (extra > 0 && allowed.includes("suppressed") && !t.huge) { suppress = true; extra--; out.stunts.push("suppressed"); }
  hitSet.add(t);

  const hitInfo = { amount, kind: spec.kind ?? "shooting", sharp: !!spec.sharp, bypassArmor: !!spec.bypassArmor, from: c, stress: spec.effect === "stress" };
  switch (spec.effect) {
    case "damage":
    case "stress": {
      let a = amount;
      if (spec.armorHalf && !spec.bypassArmor) { const ar = armorOf(api, t, hitInfo); a = amount + Math.floor(ar / 2); } // effective armor = ceil(armor/2)
      const res = api.hit(t, { ...hitInfo, amount: a });
      out.damage = res?.taken ?? 0; out.broken = !!res?.broken;
      if (out.damage > 0 && deadly) criticalHit(api, t, out.damage);
      if (out.damage > 0 && suppress) out.suppressed = stunOut(api, t, "Suppressed", 0).stunned;
      break;
    }
    case "stun":
    case "afflict": {
      if (t.huge && spec.effect === "stun") { out.immune = true; break; }
      const pen = spec.bypassArmor ? true : amount > armorOf(api, t, hitInfo);
      out.penetrated = pen;
      if (!pen) break;
      if (spec.effect === "stun") Object.assign(out, stunOut(api, t, "Stun", spec.presencePenalty ?? 0));
      else { api.addStatus(t, { id: "afflicted", data: { penalty: spec.penalty, movementFull: true, source: c.id } }); out.afflicted = true; }
      break;
    }
    case "snare": {
      if (t.huge) { out.immune = true; break; }
      api.addStatus(t, { id: "immobilised", data: { penalty: spec.penalty, moveOnly: !!spec.moveOnly, source: c.id } });
      out.immobilised = true;
      break;
    }
  }
  for (const x of trickTargets) {
    const rr = resolveOn(api, state, c, { target: x, net: 1, att: r.att }, { ...spec, stunts: [] }, hitSet);
    out.tricked = (out.tricked ?? []).concat(rr);
  }
  return out;
}

/* run one power attack: spec.burst (area), spec.multi (up to N snare targets) */
/* spec for the real core (api.attack): damage / stress / effect-only attacks all go through attackFlow so defences, interrupts, counters, stunts and stats are the core's */
function coreSpec(spec) {
  const s = { kind: spec.kind, attr: spec.attr, damage: spec.damage, sharp: !!spec.sharp, bypassArmor: !!spec.bypassArmor, range: spec.range, power: spec.power, level: spec.level, label: spec.label ?? spec.power,
    stunts: spec.stunts, armorHalve: !!spec.armorHalf };
  if (spec.burst) s.area = true;
  if (spec.effect === "stress") s.hitStress = true;
  if (spec.effect === "stun" || spec.effect === "afflict" || spec.effect === "snare") {
    s.noDamage = true;
    s.onHit = (state, att, t, { amount }) => {
      const api = state.api;
      if (spec.effect === "snare") { if (!t.huge) api.addStatus(t, { id: "immobilised", data: { penalty: spec.penalty, moveOnly: !!spec.moveOnly, source: att.id } }); return; }
      if (t.huge && spec.effect === "stun") return;
      const armor = api.armorOf(t, { amount, kind: spec.kind, from: att });
      if (!(spec.bypassArmor || amount > armor)) return;
      if (spec.effect === "stun") stunOut(api, t, "Stun", spec.presencePenalty ?? 0);
      else api.addStatus(t, { id: "afflicted", data: { penalty: spec.penalty, movementFull: true, source: att.id } });
    };
  }
  return s;
}

function perform(api, state, c, target, spec) {
  if (typeof api.attack === "function") {
    const cs = coreSpec(spec);
    if (spec.multi > 1) {
      const rest = api.enemiesOf(c).filter((x) => x !== target && !x.huge && api.distance(c, x) <= (spec.range?.[1] ?? 1));
      cs.targets = [target, ...rest.slice(0, spec.multi - 1)];
    }
    const res = api.attack(c, target, cs);
    return { handledBy: "attack-defense", power: spec.power, kind: spec.kind, hit: res.hit, taken: res.taken, sixes: res.sixes, pool: res.pool, defSixes: res.defSixes, stunts: res.stunts, targets: res.targets };
  }
  let targets = [target];
  if (spec.burst) targets = api.inZone(target.zone).filter((x) => x !== c && !x.dead);
  else if (spec.multi > 1) {
    const rest = api.enemiesOf(c).filter((x) => x !== target && !x.dead && !x.huge && api.distance(c, x) <= (spec.range?.[1] ?? 1));
    targets = [target, ...rest.slice(0, spec.multi - 1)];
  }
  const rolls = rollAgainst(api, c, targets, spec);
  const hitSet = new Set();
  const results = rolls.map((r) => resolveOn(api, state, c, r, spec, hitSet));
  const o = { handledBy: "attack-defense", power: spec.power, kind: spec.kind, targets: results, sixes: rolls[0].att.sixes };
  return o;
}

/* expected-damage style score for the AI */
const pTwo = (n) => 1 - Math.pow(5 / 6, n) - n * (1 / 6) * Math.pow(5 / 6, Math.max(0, n - 1));
const dodgeFactor = (t) => (t && (t.turn?.quick ?? 1) > 0 ? 0.8 : 1);
function expDamage(pool, dmg, armor, withDouble = true) {
  const base = Math.max(0, dmg - armor);
  const dbl = withDouble ? pTwo(pool) * (Math.max(0, 2 * dmg - armor) - base) : 0;
  return pHit(pool) * (base + dbl);
}
const zoneBalance = (state, c, t, dmgFn) => {
  const api = state.api;
  return api.inZone(t.zone).filter((x) => x !== c && !x.dead).reduce((s, x) => s + (x.side === c.side ? -dmgFn(x) : dmgFn(x)), 0);
};

/* ---------- Offer factory for shooting-type powers ---------- */
function attackOffer(c, state, ctx, o) {
  return {
    id: o.id, label: o.label, cost: o.cost ?? "full", extraAction: false, stress: o.stress ?? 0, kind: o.kind ?? "attack",
    attr: o.attr, dice: o.dice ?? 0, targets: "enemy", range: o.range, power: o.power, spec: o.spec,
    score: o.score,
    run: (st, cc, t, api) => perform(api ?? st.api, st, cc, t ?? o.fixedTarget, o.spec),
    fixedTarget: o.fixedTarget,
  };
}
const attackBlocked = (api, c) => api.hasStatus(c, "stunned") || (api.hasStatus(c, "immobilised") && !(c.statuses ?? []).some((s) => s.id === "immobilised" && s.data?.moveOnly));   // Immobilize Only: the victim can still act, only movement is blocked
const canInterruptNow = (api, c) => (typeof api.canInterrupt === "function" ? api.canInterrupt(c) : canInterrupt(api, c));

function mentalAttrs(c, boosts, name) {
  return has(boosts, name) ? bestAttr(c, ["agility", "reason", "intuition", "presence"]) : "agility";
}

/* ========================= ATTACK POWERS ========================= */

function shootingModel(name, { effect, mentalBoost, burstBoost, exhaustLimit, reducedLimit, touchLimit, deadlyBoost, quickBoost, extraStunts, baseDamage, baseRange, notes }) {
  const build = (c, ctx, { burst = false, fixedTarget = null, interrupt = false } = {}) => {
    const L = lvOf(ctx), boosts = ctx.boosts ?? [], limits = ctx.limits ?? [];
    const dmg = baseDamage ? baseDamage(L, boosts) : TABLE[name].damage[L];
    let maxR = baseRange ? baseRange(L) : TABLE[name].range[L];
    if (reducedLimit && has(limits, reducedLimit)) maxR = 1;
    const touch = touchLimit && has(limits, touchLimit);
    const attr = touch ? "fighting" : mentalAttrs(c, boosts, mentalBoost);
    const mental = mentalBoost && has(boosts, mentalBoost);
    const stress = (burst ? 1 : 0) + (exhaustLimit && has(limits, exhaustLimit) ? 1 : 0) + (interrupt ? 1 : 0);
    const spec = {
      power: name, effect, damage: dmg, attr, kind: touch ? "slugfest" : "shooting", stunts: extraStunts ?? ["double"],
      sharp: !!(deadlyBoost && has(boosts, deadlyBoost)), bypassArmor: !!mental, burst, range: touch ? [0, 0] : [0, maxR],
      penalty: effect === "afflict" ? (has(boosts, "Potent Affliction") ? TABLE.Affliction.potentPenalty : TABLE.Affliction.penalty) : 0,
      presencePenalty: effect === "stun" && has(boosts, "Potent Stun") ? TABLE.Stun.presencePenaltyPotent : 0,
    };
    const range = spec.range;
    const score = (st, cc, t) => {
      const api = st.api, pool = (cc.attrs?.[attr] ?? 0);
      const lost = (x) => (effect === "stun" ? lostTurnValue(st, x) : 4);       // shared re-entrancy guard lives in control.mjs
      const one = (x) => dodgeFactor(x) * expOnTarget(effect, pool, dmg, mental ? 0 : armorOf(api, x, { stress: effect === "stress", from: cc, kind: spec.kind }), x, spec, lost(x));
      if (burst) return zoneBalance(st, cc, t, one) - stress * 0.5;
      return one(t) - stress * 0.5;
    };
    return attackOffer(c, null, ctx, {
      id: `${name}${burst ? ":burst" : ""}${interrupt ? ":quick" : ""}`, label: `${name}${burst ? " (area)" : ""}${interrupt ? " (quick interrupt)" : ""}`,
      cost: interrupt ? "quick" : "full", stress, attr, range, power: name, spec, score, fixedTarget,
    });
  };
  return {
    notes,
    offers(c, state, ctx) {
      const api = A(state, ctx);
      if (attackBlocked(api, c)) return [];
      const out = [build(c, ctx)];
      if (burstBoost && has(ctx.boosts, burstBoost) && !stressedOut(c)) out.push(build(c, ctx, { burst: true }));
      return out;
    },
    interrupts(c, state, event, ctx) {
      const api = A(state, ctx);
      if (!quickBoost || !has(ctx.boosts, quickBoost) || event?.type !== "attacked" || event.kind !== "shooting") return [];
      if (stressedOut(c) || attackBlocked(api, c) || !event.attacker) return [];
      return [build(c, ctx, { interrupt: true, fixedTarget: event.attacker })];
    },
    onAttackResolved: undefined,
    _build: build,
  };
}

function expOnTarget(effect, pool, dmg, armor, t, spec, lostTurn = 4) {
  switch (effect) {
    case "damage": return expDamage(pool, dmg, armor);
    case "stress": return expDamage(pool, dmg, armor) * 0.8; // Resolve is worth less than Health
    case "stun": {
      const pen = spec.bypassArmor || dmg > armor ? 1 : (2 * dmg > armor ? pTwo(pool) / pHit(pool) : 0);
      const pFail = t.huge ? 0 : Math.pow(5 / 6, Math.max(1, (t.attrs?.presence ?? 1) - (spec.presencePenalty ?? 0)));
      return pHit(pool) * pen * pFail * lostTurn * ((t.statuses ?? []).some((s) => s.id === "stunned") ? 0.05 : 1);   // a target that already loses its turn gains nothing
    }
    case "afflict": {
      const pen = spec.bypassArmor || dmg > armor ? 1 : (2 * dmg > armor ? pTwo(pool) / pHit(pool) : 0);
      return pHit(pool) * pen * (spec.penalty ?? 3) * 1.1;
    }
    case "snare": return t.huge ? 0 : pHit(pool) * 3;
  }
  return 0;
}

const blast = shootingModel("Blast", {
  effect: "damage", burstBoost: "Burst Effect (Blast)", exhaustLimit: "Exhausting Blast", reducedLimit: "Reduced Range (Blast)", deadlyBoost: "Deadly Blast",
  quickBoost: "Quick Blast", extraStunts: ["double", "deadly", "trick", "suppressed"],
  notes: "Shooting attack, full action, Agility. Damage/range 3/3, 4/4, 5/5, 6/6 per level. Extra sixes: Double Damage, Deadly Hit (only with Deadly Blast), Trick Shot (another enemy in the same zone), Suppressed. Burst: +1 stress, hits everyone in the target zone (allies too, attacker excluded), each target dodges on its own. Quick Blast: shooting attack as a quick interrupt for 1 stress when shot at. Exhausting Blast: +1 stress on every use (also burst). Reduced Range limit: range 0/1.",
});

const distress = shootingModel("Distress", {
  effect: "stress", mentalBoost: "Mental Distress", burstBoost: "Burst Effect (Distress)", exhaustLimit: "Exhausting Distress", reducedLimit: "Reduced Range (Distress)",
  extraStunts: ["double"],
  notes: "Shooting attack, Damage 3/4/5/6, range 0/N. Damage left after armor becomes stress (sent to api.hit with stress:true). Only the Double Damage stunt. Mental Distress: roll best of agility/reason/intuition/presence and armor has no effect. Burst +1 stress hits the whole target zone (allies included).",
});

const stun = shootingModel("Stun", {
  effect: "stun", mentalBoost: "Mental Stun", touchLimit: "Requires Touch (Stun)", extraStunts: ["double"],
  baseDamage: () => TABLE.Stun.damage, baseRange: () => TABLE.Stun.range,
  notes: "Shooting attack Damage 3, range 0/3, no real damage: if the (possibly doubled) 3 beats armor the target rolls PRESENCE (no action, Defiance applies) or loses its next turn and cannot interrupt. Huge creatures immune. Potent Stun: -2 dice to the PRESENCE roll. Mental Stun: best mental attribute, armor ignored. Requires Touch: slugfest (Fighting, range 0/0), Damage stays 3 (reading choice).",
});

const affliction = shootingModel("Affliction", {
  effect: "afflict", mentalBoost: "Mental Affliction", touchLimit: "Requires Touch (Affliction)", extraStunts: ["double"],
  baseDamage: () => TABLE.Affliction.damage, baseRange: () => TABLE.Affliction.range,
  notes: "Shooting attack Damage 3, range 0/1, no real damage: if it beats armor the target gets -3 dice (-4 Potent Affliction) to all attribute rolls and movement costs a full action until a PRESENCE roll (with the penalty, own turn, once per round, no action) shakes it off. Only Double Damage. Requires Touch: slugfest attack, Damage stays 3.",
});

/* Snare: shooting range 0/1, no damage; no stunts at all */
const snareBuild = (c, ctx, { multi = false } = {}) => {
  const L = lvOf(ctx), limits = ctx.limits ?? [];
  const spec = { power: "Snare", effect: "snare", damage: 0, attr: "agility", kind: "shooting", stunts: [], range: [0, 1], penalty: TABLE.Snare.breakPenalty[L], moveOnly: has(limits, "Immobilize Only"), multi: multi ? 3 : 1 };
  return attackOffer(c, null, ctx, {
    id: multi ? "Snare:multi" : "Snare", label: multi ? "Snare (up to 3 targets)" : "Snare", cost: "full", stress: 0, attr: "agility", range: [0, 1], power: "Snare", spec,
    score: (st, cc, t) => {
      const n = multi ? [t, ...st.api.enemiesOf(cc).filter((x) => x !== t && !x.huge && st.api.distance(cc, x) <= 1)].slice(0, 3) : [t];
      return n.reduce((s, x) => s + dodgeFactor(x) * expOnTarget("snare", cc.attrs?.agility ?? 0, 0, 0, x, spec), 0);
    },
  });
};
const snare = {
  notes: "Shooting attack, range 0/1, no damage, no stunts. Hit => status immobilised (no movement/slugfest/shooting) until a STRENGTH roll (full action) with -2/-3/-4/-5 dice (by level) succeeds. Huge creatures immune. Multiple Snares: one roll, up to 3 opponents within range, each dodges separately. Immobilize Only: the victim can still act, only movement is blocked (status data.moveOnly).",
  offers(c, state, ctx) {
    const api = A(state, ctx);
    if (attackBlocked(api, c)) return [];
    const out = [snareBuild(c, ctx)];
    if (has(ctx.boosts, "Multiple Snares")) out.push(snareBuild(c, ctx, { multi: true }));
    return out;
  },
};

/* Strike: +N slugfest damage (best of Strike/Emanation/Size Alteration), armor-halving for 1 stress, boosts */
function slugfestOffer(c, ctx, o) {
  const attr = "fighting";
  const spec = { power: "Strike", effect: "damage", kind: "slugfest", damage: o.damage, sharp: o.sharp, bypassArmor: o.bypass, armorHalf: o.armorHalf, stunts: ["double", "deadly"] };
  return {
    id: o.id, label: o.label, cost: o.cost ?? "full", extraAction: false, stress: o.stress ?? 0, kind: "attack", attr, dice: 0, targets: "enemy", range: [0, 0], power: "Strike", spec,
    fixedTarget: o.fixedTarget,
    score: (st, cc, t) => {
      const ar = armorOf(st.api, t, {});
      const eff = o.bypass ? 0 : o.armorHalf ? Math.ceil(ar / 2) : ar;
      return dodgeFactor(t) * expDamage(cc.attrs?.fighting ?? 0, o.damage, eff) - (o.stress ?? 0) * 0.5;
    },
    run: (st, cc, t, api) => {
      api = api ?? A(st, ctx);
      const tt = t ?? o.fixedTarget;
      if (typeof api.attack === "function") {
        const res = api.attack(cc, tt, { kind: "slugfest", attr: "fighting", damage: api.slugfestDamage(cc), sharp: !!o.sharp, bypassArmor: !!o.bypass, armorHalve: !!o.armorHalf, power: "Strike", level: ctx.level, label: o.label });
        if (flags(cc).windup) { setSlugfestSource(cc, "Strike", 0); flags(cc).windup = false; }
        return { handledBy: "attack-defense", power: "Strike", hit: res.hit, taken: res.taken, sixes: res.sixes, stunts: res.stunts };
      }
      const rolls = rollAgainst(api, cc, [tt], { attr, kind: "slugfest" });
      const res = resolveOn(api, st, cc, rolls[0], { ...spec, damage: slugfestDamage(cc), sharp: spec.sharp }, new Set());
      const out = { handledBy: "attack-defense", power: "Strike", kind: "slugfest", targets: [res], sixes: rolls[0].att.sixes };
      applyToxin(api, cc, ctx, res, tt);
      if (flags(cc).windup) { setSlugfestSource(cc, "Strike", 0); flags(cc).windup = false; }
      return out;
    },
  };
}
function applyToxin(api, c, ctx, res, t) {
  if (has(ctx.boosts, "Toxic Strike") && res.damage > 0 && !t.broken) api.addStatus(t, { id: "toxic", data: { source: c.id } });
}
const strike = {
  notes: "Slugfest damage +1/+2/+3/+4 (basic..monstrous) via c.slugfestBonus, shared max-rule with Emanation/Size Alteration (c.flags.slugfestSources, shared.mjs). The pack-only 'Strike (armor halved)' attack (1 stress, effective armor = ceil(armor/2)) is offered only with state.options.packOnly.strikeHalve (default off, the book has no such option). Piercing Strike (zero-cost stunt, 1 stress paid only when the slugfest attack HITS and the target has armor; not for Knockback damage), Windup (quick action first, only with Windup Strike). Sudden Strike: quick interrupt slugfest attack for 1 stress when attacked in slugfest. Deadly Strike: slugfest damage is sharp (c.flags.sharp.slugfest). Toxic Strike: damaging slugfest hit leaves status toxic.",
  prepare(c, ctx) {
    const L = lvOf(ctx);
    const f = flags(c);
    f.sharp ??= {};
    if (has(ctx.boosts, "Deadly Strike")) f.sharp.slugfest = true;
    if (!has(ctx.limits, "Windup Strike")) setSlugfestSource(c, "Strike", TABLE.Strike.bonus[L]);
    else f.windupBonus = TABLE.Strike.bonus[L];
  },
  offers(c, state, ctx) {
    const api = A(state, ctx);
    const out = [];
    const sharp = has(ctx.boosts, "Deadly Strike");
    if (attackBlocked(api, c)) return out;
    const dmg = slugfestDamage(c);
    if (has(ctx.limits, "Windup Strike") && !flags(c).windup) {
      out.push({ id: "Strike:windup", label: "Windup (Strike)", cost: "quick", extraAction: false, stress: 0, kind: "buff", attr: "fighting", dice: 0, targets: "self", range: null,
        score: (st, cc) => (api.enemiesOf(cc).some((e) => api.distance(cc, e) === 0) ? 1 + 0.9 * (flags(cc).windupBonus || 0) : 0),       // worth the bonus damage of the attack that follows
        run: (st, cc) => { flags(cc).windup = true; setSlugfestSource(cc, "Strike", flags(cc).windupBonus); return { windup: true }; } });
    }
    /* [F6] the 1-stress "halve armor" attack is in the pack description of Strike only (book: Strike is just +Slugfest Damage): behind state.options.packOnly.strikeHalve, default off */
    if (!stressedOut(c) && packOnly(state, "strikeHalve")) out.push(slugfestOffer(c, ctx, { id: "Strike:armor-half", label: "Strike (armor halved, pack-only)", stress: TABLE.Strike.halveStress, damage: dmg, sharp, armorHalf: true }));
    return out;
  },
  /* [F15] Piercing Strike: "when you hit" 1 stress ignores armor. A zero-cost stunt the core decides on a HIT, so the stress is never paid on a miss (no pre-paid offer any more).
     Not for Knockback damage (the core applies that separately). */
  stuntBonus(c, roll, ctx) {
    if (!has(ctx.boosts, "Piercing Strike") || roll?.kind !== "attack" || !["slugfest", "charge", "grapple"].includes(roll.attackerKind ?? roll.attackKind)) return [];
    if (!(c.resolve?.value >= 1) || c.stressedOut) return [];
    return [{ id: "piercing-strike", label: "Piercing Strike (1 stress, ignore armor)", cost: 0, stress: 1,
      auto: (state, att, t) => (state.api.armorOf?.(t, { kind: "slugfest", from: att }) ?? t.armor ?? 0) > 0,
      apply(state, ar, api) { (api ?? state.api).stress(c, 1); ar.hit.bypassArmor = true; } }];
  },
  interrupts(c, state, event, ctx) {
    const api = A(state, ctx);
    if (!has(ctx.boosts, "Sudden Strike") || event?.type !== "attacked" || !["slugfest", "grapple", "charge"].includes(event.kind)) return [];
    if (stressedOut(c) || attackBlocked(api, c) || !event.attacker) return [];
    const off = slugfestOffer(c, ctx, { id: "Strike:sudden", label: "Sudden Strike (interrupt)", cost: "quick", stress: 1, damage: slugfestDamage(c), sharp: has(ctx.boosts, "Deadly Strike"), fixedTarget: event.attacker });
    if (typeof api.targetsFor === "function" && !api.targetsFor(c, { ...off, targets: "enemy" }).includes(event.attacker)) return [];   // target must be within reach
    return [off];
  },
  onTurnEnd(c, state, ctx) { if (flags(c).windup) { flags(c).windup = false; setSlugfestSource(c, "Strike", 0); } },
  onAttackResolved(c, result, state, ctx) {
    if (!has(ctx.boosts, "Toxic Strike") || result?.handledBy === "attack-defense") return;
    if (result?.attacker !== undefined && result.attacker !== c) return;       // the hook also runs for the defender
    if (result?.kind !== "slugfest" || !(result.taken > 0 || result.damage > 0) || !result.target) return;
    if (!result.target.broken) A(state, ctx).addStatus(result.target, { id: "toxic", data: { source: c.id } });
  },
};

/* Emanation: toggled aura, +2 slugfest damage (Potent +3, touch damage 4) */
const emanation = {
  notes: "Quick action (also as interrupt) turns the aura on: slugfest damage +2 (+3 Potent Emanation), not cumulative with Strike/Size Alteration (max rule). Potent Emanation: a hit on this combatant in slugfest/grapple also deals 4 damage (armor applies, reading choice) to the attacker. Continual Emanation: always on, no toggle. Touch damage of the basic aura is not quantified in the book and is not simulated.",
  prepare(c, ctx) {
    if (has(ctx.limits, "Continual Emanation")) { flags(c).emanation = true; setSlugfestSource(c, "Emanation", emBonus(ctx)); }
  },
  offers(c, state, ctx) {
    const api = A(state, ctx);
    if (has(ctx.limits, "Continual Emanation") || flags(c).emanation) return [];
    return [emOffer(c, ctx, api, false)];
  },
  interrupts(c, state, event, ctx) {
    const api = A(state, ctx);
    if (has(ctx.limits, "Continual Emanation") || flags(c).emanation || event?.type !== "attacked" || !["slugfest", "grapple"].includes(event.kind)) return [];
    return [emOffer(c, ctx, api, true)];
  },
  modifyIncoming(c, hit, ctx) {
    if (!has(ctx.boosts, "Potent Emanation") || !flags(c).emanation || !hit.from || !["slugfest", "grapple", "charge"].includes(hit.kind)) return hit;
    const api = ctx.api;
    if (api && !flags(c).inTouch) {
      flags(c).inTouch = true;
      api.hit(hit.from, { amount: TABLE.Emanation.potentTouch, kind: "emanation", sharp: false, bypassArmor: false, from: c });
      flags(c).inTouch = false;
    }
    return hit;
  },
};
const emBonus = (ctx) => (has(ctx.boosts, "Potent Emanation") ? TABLE.Emanation.potentBonus : TABLE.Emanation.bonus);
function emOffer(c, ctx, api, interrupt) {
  return {
    id: "Emanation:on", label: "Activate Emanation", cost: "quick", extraAction: false, stress: 0, kind: "buff", attr: null, dice: 0, targets: "self", range: null,
    score: (st, cc) => (st.api.enemiesOf(cc).some((e) => st.api.distance(cc, e) === 0) ? 2 + emBonus(ctx) * 0.5 : 0.5),
    run: (st, cc) => { flags(cc).emanation = true; setSlugfestSource(cc, "Emanation", emBonus(ctx)); return { emanation: emBonus(ctx) }; },
    interrupt,
  };
}

/* ========================= DEFENSE POWERS ========================= */

/* activation helper shared by Protection / Defiance with the "Requires Activation" limit */
const isActive = (c, key, ctx, limit) => !has(ctx.limits, limit) || !!flags(c)[key];
function activationOffer(c, ctx, key, label, score) {
  return {
    id: `${key}:on`, label, cost: "quick", extraAction: false, stress: 0, kind: "buff", attr: null, dice: 0, targets: "self", range: null, score: () => score,
    run: (st, cc) => { flags(cc)[key] = true; return { [key]: true }; },
  };
}

const protection = {
  notes: "Armor 2/3/4/5 (basic..monstrous) as armorBonus (single best armor). Requires Activation limit: armor only after a quick activation (own turn or interrupt, lasts the scene). Energy Absorption: absorbed damage becomes bonus dice (Fighting/Strength/Agility) usable until the end of the owner's next turn. Redirecting Blast: when armor absorbs >=1 damage and a quick interrupt is free, an automatic shooting attack (Agility, range 0/3) with Damage = absorbed. Impervious: sets c.flags.impervious (crit effects ignored below 12, immune to Deadly Hit).",
  prepare(c, ctx) {
    if (has(ctx.boosts, "Impervious")) flags(c).impervious = true;
  },
  armorBonus(c, hit, ctx) {
    if (hit?.bypassArmor) return 0;
    return isActive(c, "protectionOn", ctx, "Requires Activation (Protection)") ? TABLE.Protection.armor[lvOf(ctx)] : 0;
  },
  modifyIncoming(c, hit, ctx) {
    if (hit.bypassArmor || !hit.amount || hit.armorHalve) return hit;
    const mine = protection.armorBonus(c, hit, ctx);
    if (!mine) return hit;
    const api = ctx.api;
    const others = api ? armorOf(api, c, hit, "Protection") : (c.armor || 0);
    if (mine < others) return hit; // another armor is the one in use
    const absorbed = Math.min(hit.amount, mine);
    const f = flags(c);
    if (has(ctx.boosts, "Energy Absorption") && absorbed > 0) f.energyDice = (f.energyDice || 0) + absorbed;
    if (has(ctx.boosts, "Redirecting Blast") && absorbed >= 1 && hit.from && api && !f.redirecting && canInterruptNow(api, c) && api.distance(c, hit.from) <= 3 && hit.from.side !== c.side) {
      f.redirecting = true;
      try {
        if (typeof api.attack === "function") {
          api.payQuick(c);
          api.attack(c, hit.from, { kind: "shooting", attr: "agility", damage: absorbed, range: [0, 3], power: "Redirecting Blast", level: ctx.level, label: "Redirecting Blast" });
        } else {
          spendQuick(c);
          const spec = { power: "Redirecting Blast", effect: "damage", damage: absorbed, attr: "agility", kind: "shooting", stunts: [], range: [0, 3] };
          const [r] = rollAgainst(api, c, [hit.from], spec);
          resolveOn(api, null, c, r, spec, new Set());
        }
      } finally { f.redirecting = false; }
    }
    return hit;
  },
  /* Energy Absorption dice: every die is spent when it is rolled; dice not used by the end of the owner's next turn are lost */
  diceBonus(c, roll, ctx) {
    if (!has(ctx.boosts, "Energy Absorption")) return 0;
    if (!["fighting", "strength", "agility"].includes(roll?.attr)) return 0;
    const f = flags(c), n = f.energyDice || 0;
    if (n > 0 && ctx.api?.attack) { f.energyDice = 0; f.energyLive = 0; }        // real core: the hook runs once per roll, so the dice are spent here
    return n;
  },
  onTurnStart(c, state, ctx) { flags(c).energyLive = flags(c).energyDice || 0; },
  onTurnEnd(c, state, ctx) {
    const f = flags(c);
    if (f.energyDice) f.energyDice = Math.max(0, f.energyDice - (f.energyLive || 0));
    f.energyLive = 0;
  },
  onAttackResolved(c, result, state, ctx) { if (!state?.api?.attack && has(ctx.boosts, "Energy Absorption") && result?.attacker !== false) flags(c).energyDice = 0; },
  offers(c, state, ctx) {
    if (!has(ctx.limits, "Requires Activation (Protection)") || flags(c).protectionOn) return [];
    return [activationOffer(c, ctx, "protectionOn", "Activate Protection", 1.5)];
  },
  interrupts(c, state, event, ctx) {
    if (!has(ctx.limits, "Requires Activation (Protection)") || flags(c).protectionOn || event?.type !== "attacked") return [];
    return [{ ...activationOffer(c, ctx, "protectionOn", "Activate Protection (interrupt)", 3), interrupt: true }];
  },
};

const defiance = {
  notes: "Armor 3/4/5/6 only against hits that inflict stress from an outside attacker (hit.stress with hit.from; not self-inflicted push/power stress) and +3..+6 dice on resist rolls against mind-altering powers (roll.source in Stun, Mind Control, Telepathy, Affliction, Illusion, or roll.mental). Requires Activation: quick action on own turn or interrupt, lasts the scene.",
  armorBonus(c, hit, ctx) {
    if (!hit?.stress || !hit.from || hit.bypassArmor) return 0;
    return isActive(c, "defianceOn", ctx, "Requires Activation (Defiance)") ? TABLE.Defiance.armor[lvOf(ctx)] : 0;
  },
  diceBonus(c, roll, ctx) {
    if (roll?.kind !== "resist") return 0;
    if (!(roll.mental || MIND_POWERS.includes(roll.source))) return 0;
    return isActive(c, "defianceOn", ctx, "Requires Activation (Defiance)") ? TABLE.Defiance.dice[lvOf(ctx)] : 0;
  },
  offers(c, state, ctx) {
    if (!has(ctx.limits, "Requires Activation (Defiance)") || flags(c).defianceOn) return [];
    return [activationOffer(c, ctx, "defianceOn", "Activate Defiance", 1)];
  },
  interrupts(c, state, event, ctx) {
    if (!has(ctx.limits, "Requires Activation (Defiance)") || flags(c).defianceOn || event?.type !== "attacked") return [];
    return [{ ...activationOffer(c, ctx, "defianceOn", "Activate Defiance (interrupt)", 2), interrupt: true }];
  },
};

/* Barrier: quick action shield (self or ally in the zone); Armor 3/4/5/6; up to 3/4/5/6 at once; breached = damage gets through once.
   Stored as ONE status "barrier" per protected combatant: data.layers [{armor, owner}] and data.armor = best layer (the core takes status data.armor as an armor source).
   (api.addStatus merges statuses with the same id, so several barriers on one target live inside one status.) */
const layersOf = (c) => (c.statuses ?? []).filter((s) => s.id === "barrier").flatMap((s) => s.data?.layers ?? []);
const barrierCount = (api, c) => [...new Set([c, ...api.alliesOf(c, { all: true })])].reduce((n, x) => n + layersOf(x).filter((l) => l.owner === c.id).length, 0);
function addBarrierLayer(api, tt, armor, owner) {
  const layers = [...layersOf(tt), { armor, owner }];
  api.removeStatus(tt, "barrier");
  api.addStatus(tt, { id: "barrier", data: { layers, armor: Math.max(...layers.map((l) => l.armor)) } });
}
function barrierOffer(c, ctx, target, interrupt) {
  const L = lvOf(ctx), armor = TABLE.Barrier.armor[L], self = target === c;
  const fixed = interrupt ? target : null;
  return {
    id: interrupt ? `Barrier:interrupt:${self ? "self" : target.id}` : `Barrier:${self ? "self" : "ally"}`, label: self ? "Barrier (self)" : `Barrier (${target?.name ?? "ally"})`, cost: "quick", extraAction: false, stress: 0, kind: "buff", attr: null, dice: 0,
    targets: self ? "self" : "ally", range: [0, 0], fixedTarget: fixed, interrupt: !!interrupt,
    score: (st, cc, t) => {
      const tt = fixed ?? t, have = armorOf(st.api, tt, {}), stack = layersOf(tt).length;
      if (have >= armor && !stack) return armor * 0.4;
      return armor * (stack ? 0.7 : 1.2) - have * 0.3;
    },
    run: (st, cc, t, api) => {
      api = api ?? A(st, ctx);
      const tt = fixed ?? t ?? target;         // an interrupt offer is run with the ATTACKER as t: the protected combatant is the event's target
      if (barrierCount(api, cc) >= TABLE.Barrier.max[L]) return { barrier: false, why: "limit" };
      addBarrierLayer(api, tt, armor, cc.id);
      return { barrier: armor, target: tt.id };
    },
  };
}
const barrier = {
  notes: "Quick action (own turn or interrupt): Armor 3/4/5/6 shield on self or an ally in the zone, up to 3/4/5/6 barriers at once (counted over self + allies). Kept as ONE status 'barrier' per protected combatant with data.layers [{armor, owner}] and data.armor = the best layer (the core uses status data.armor as an armor source); the best layer is breached (removed) once damage gets through it (statusModels.barrier.onDamaged). Several barriers on one target stack as extra layers (best used first). Duration 'a few minutes' = rest of the scene.",
  offers(c, state, ctx) {
    const api = A(state, ctx);
    if (api.hasStatus(c, "stunned") || barrierCount(api, c) >= TABLE.Barrier.max[lvOf(ctx)]) return [];
    const out = [barrierOffer(c, ctx, c)];
    if (api.alliesOf(c).some((al) => al.zone === c.zone)) out.push(barrierOffer(c, ctx, { name: "ally" }));
    return out;
  },
  interrupts(c, state, event, ctx) {
    const api = A(state, ctx);
    if (event?.type !== "attacked" || api.hasStatus(c, "stunned") || barrierCount(api, c) >= TABLE.Barrier.max[lvOf(ctx)]) return [];
    const tgt = event.target ?? c;
    if (tgt !== c && (tgt.zone !== c.zone || tgt.side !== c.side)) return [];
    return [barrierOffer(c, ctx, tgt, true)];
  },
};
function breachBarrier(api, c) {
  const sts = (c.statuses ?? []).filter((s) => s.id === "barrier");
  if (!sts.length) return false;
  let best = null;                                   // the best layer (the one that was in use) is breached
  for (const s of sts) for (const l of s.data.layers ?? []) if (!best || l.armor > best.l.armor) best = { s, l };
  if (!best) { c.statuses.splice(c.statuses.indexOf(sts[0]), 1); return true; }
  const layers = best.s.data.layers.filter((l) => l !== best.l);
  if (!layers.length) c.statuses.splice(c.statuses.indexOf(best.s), 1);
  else best.s.data = { ...best.s.data, layers, armor: Math.max(...layers.map((l) => l.armor)) };
  return true;
}

const regeneration = {
  notes: "Heals 1 Health at the start of each of the owner's turns while below max (a broken combatant above 0 after healing still needs rallying, engine's call). Faster critical injury healing is out of scope.",
  ignored: ["critical injury healing time"],
  modelled: "full",
  onTurnStart(c, state, ctx) {
    if (c.dead || c.health.value >= c.health.max) return;
    A(state, ctx).heal(c, TABLE.Regeneration.perTurn);
  },
};

const immunity = {
  notes: "Zeroes incoming damage whose hit.element is the named non-kinetic source: the source comes from the power entry (power.element) or c.flags.immuneTo (array). Full Immunity: every hit with a non-kinetic hit.element. A hit without hit.element counts as kinetic. Without a configured source nothing is blocked (GM must specify).",
  ignored: ["GM approval per effect", "non-damage effects of the source"],
  modelled: "partial",
  modifyIncoming(c, hit, ctx) {
    const el = hit.element ?? (NON_KINETIC.has(hit.kind) ? hit.kind : null);       // the core tags fire / toxin hazards with hit.kind
    if (!el || KINETIC.has(el)) return hit;
    if (has(ctx.boosts, "Full Immunity")) return { ...hit, amount: 0 };
    const mine = [ctx.item?.element, ...(flags(c).immuneTo ?? [])].filter(Boolean);
    return mine.includes(el) ? { ...hit, amount: 0 } : hit;
  },
};

const adaptation = {
  notes: "Full action + 1 stress: status 'adapted' {env} for a few hours (rest of the scene). Damage from the matching environment (hit.environment === env) is zeroed. Only offered when the scene declares a hazard (state.hazard / state.environment.hazard); score 0 otherwise.",
  modelled: "partial",
  ignored: ["non-damage adaptations (breathing, vision, gills)"],
  offers(c, state, ctx) {
    const api = A(state, ctx);
    const hz = state?.hazard ?? state?.environment?.hazard ?? (state?.hazards ?? []).find((h) => ["fire", "toxin"].includes(h.kind) && h.zones?.has?.(c.zone))?.kind;     // real core: scene hazards (fire / toxin) in my zone
    if (!hz || stressedOut(c) || (c.statuses ?? []).some((s) => s.id === "adapted" && s.data?.env === hz)) return [];
    return [{ id: "Adaptation", label: `Adapt to ${hz}`, cost: "full", extraAction: false, stress: TABLE.Adaptation.stress, kind: "utility", attr: null, dice: 0, targets: "self", range: null,
      score: () => 6, run: (st, cc, t, a) => { (a ?? api).addStatus(cc, { id: "adapted", data: { env: hz } }); return { adapted: hz }; } }];
  },
  modifyIncoming(c, hit, ctx) {
    const env = hit.environment ?? hit.kind;
    if (env && (c.statuses ?? []).some((s) => s.id === "adapted" && s.data?.env === env)) return { ...hit, amount: 0 };
    return hit;
  },
};

const immortality = {
  notes: "A death does not stick: the combatant returns after weeks/days/hours (basic..massive: never within a scene) or a few minutes (monstrous, modelled as 30 rounds) with all Health and Resolve restored and criticals healed. Needs the engine to call onDeath(c, state, ctx) when the combatant dies (or to leave c.dead set and call onRoundStart, which also handles a late return).",
  modelled: "partial",
  ignored: ["conditions where the hero stays dead (GM-defined)", "additional damage while the body repairs itself"],
  prepare(c, ctx) { flags(c).immortal = { level: ctx.level ?? "basic", returnRounds: TABLE.Immortality.returnRounds[lvOf(ctx)] }; },
  onDeath(c, state, ctx) {
    const f = flags(c);
    f.diedAt = state?.round ?? 0;
    f.returnAt = f.immortal.returnRounds === Infinity ? Infinity : f.diedAt + f.immortal.returnRounds;
  },
  onRoundStart(c, state, ctx) {
    const f = flags(c);
    if (!c.dead) return;
    if (f.returnAt === undefined) immortality.onDeath(c, state, ctx);
    if ((state?.round ?? 0) >= f.returnAt) {
      c.dead = false; c.broken = false; c.stressedOut = false; c.crits = [];
      c.health.value = c.health.max; c.resolve.value = c.resolve.max;
      f.returnAt = undefined;
      A(state, ctx)?.log?.(`${c.name} returns to life (Immortality)`);
    }
  },
};

/* ========================= status models (conditions put on others) ========================= */
export const statusModels = {
  immobilised: {
    offers(c, state) {
      const api = state.api;
      const st = (c.statuses ?? []).find((s) => s.id === "immobilised");
      if (!st || api.hasStatus(c, "stunned")) return [];
      const pen = st.data?.penalty ?? 2;
      return [{ id: "break-free", label: "Break free (Snare)", cost: "full", extraAction: false, stress: 0, kind: "utility", attr: "strength", dice: -pen, targets: "self", range: null,
        score: () => 5 + pen * 0.1,
        run: (s, cc, t, a) => {
          a = a ?? api;
          const r = a.roll(cc, Math.max(1, (cc.attrs?.strength ?? 1) - pen), { kind: "other", attr: "strength", push: "auto", noStatusPenalty: true });
          if (r.sixes >= 1) { a.removeStatus(cc, "immobilised"); return { freed: true }; }
          return { freed: false };
        } }];
    },
  },
  afflicted: {
    diceBonus(c, roll) {
      if (roll?.noStatusPenalty || !roll?.attr) return 0;
      const st = (c.statuses ?? []).find((s) => s.id === "afflicted");
      return st ? -(st.data?.penalty ?? 3) : 0;
    },
    onTurnStart(c, state) {
      const api = state.api, st = (c.statuses ?? []).find((s) => s.id === "afflicted");
      if (!st) return;
      if (resistPresence(api, c, "Affliction", st.data?.penalty ?? 3)) api.removeStatus(c, "afflicted");
    },
  },
  stunned: {
    onTurnStart(c, state) {
      const st = (c.statuses ?? []).find((s) => s.id === "stunned");
      if (!st) return;
      const t = turnOf(c); t.full = 0; t.quick = 0; t.interruptsLeft = 0; st.data = { ...(st.data ?? {}), spent: true };
    },
    onTurnEnd(c, state) {
      const st = (c.statuses ?? []).find((s) => s.id === "stunned");
      if (st?.data?.spent) state.api.removeStatus(c, "stunned");
    },
  },
  toxic: {
    onTurnStart(c, state) {
      const api = state.api;
      if (!(c.statuses ?? []).some((s) => s.id === "toxic")) return;
      const r = api.roll(c, c.attrs?.strength ?? 1, { kind: "resist", attr: "strength", source: "Toxic Strike", push: "auto" });
      if (r.sixes >= 1) api.removeStatus(c, "toxic");
      else api.hit(c, { amount: 1, kind: "toxin", sharp: false, bypassArmor: true, from: null });
    },
    onBroken(c, state) { state.api.removeStatus(c, "toxic"); },
  },
  barrier: {
    /* the status carries data.armor (best layer): the core counts it as an armor source; the best layer is breached once damage gets through */
    armorBonus(c, hit) { return hit?.bypassArmor ? 0 : (c.statuses ?? []).find((s) => s.id === "barrier")?.data?.armor ?? 0; },
    onDamaged(c, taken, state) {
      const n = typeof taken === "number" ? taken : (taken?.taken ?? taken?.amount ?? 0);
      if (n > 0) breachBarrier(state.api, c);
    },
  },
};

Object.assign(statusModels, controlStatusModels);      // the engine registers ONE status-model map (effects/index.mjs): control.mjs statuses ride along

/* ========================= registration ========================= */
export const powerModels = {
  Blast: blast, Distress: distress, Stun: stun, Affliction: affliction, Snare: snare, Strike: strike, Emanation: emanation,
  Protection: protection, Defiance: defiance, Barrier: barrier, Regeneration: regeneration, Immunity: immunity, Adaptation: adaptation, Immortality: immortality,
};
const BOOSTS = {
  "Multiple Snares": ["Snare", "full"], "Toxic Strike": ["Strike", "full"], "Deadly Strike": ["Strike", "full"], "Piercing Strike": ["Strike", "full"], "Sudden Strike": ["Strike", "full"],
  "Potent Affliction": ["Affliction", "full"], "Mental Affliction": ["Affliction", "full"], "Potent Emanation": ["Emanation", "full"], "Mental Stun": ["Stun", "full"], "Potent Stun": ["Stun", "full"],
  "Burst Effect (Blast)": ["Blast", "full"], "Burst Effect (Distress)": ["Distress", "full"], "Deadly Blast": ["Blast", "full"], "Mental Distress": ["Distress", "full"], "Quick Blast": ["Blast", "full"],
  "Energy Absorption": ["Protection", "partial"], "Redirecting Blast": ["Protection", "partial"], "Impervious": ["Protection", "partial"], "Full Immunity": ["Immunity", "partial"],
};
const LIMITS = {
  "Immobilize Only": ["Snare", "full"], "Exhausting Blast": ["Blast", "full"], "Exhausting Distress": ["Distress", "full"], "Windup Strike": ["Strike", "full"],
  "Requires Touch (Affliction)": ["Affliction", "full"], "Requires Touch (Stun)": ["Stun", "full"], "Reduced Range (Blast)": ["Blast", "full"], "Reduced Range (Distress)": ["Distress", "full"],
  "Requires Activation (Defiance)": ["Defiance", "full"], "Requires Activation (Protection)": ["Protection", "full"], "Continual Emanation": ["Emanation", "full"],
};
export const BOOST_NAMES = Object.keys(BOOSTS);
export const LIMIT_NAMES = Object.keys(LIMITS);

export default function register(reg0) {
  const reg = guardReg(reg0);      // F1: an immobilised combatant is offered no shooting / slugfest attack of any kind
  for (const [name, m] of Object.entries(powerModels)) {
    const { _build, ...model } = m;
    for (const k of Object.keys(model)) if (model[k] === undefined) delete model[k];
    reg.registerPower(name, { modelled: "full", ...model });
  }
  /* boosts/limits are implemented inside their power model (they read ctx.boosts / ctx.limits); these entries are markers so lookups and coverage resolve */
  for (const [n, [power, modelled]] of Object.entries(BOOSTS)) reg.registerBoost(n, { modelled, implementedIn: `power:${power}`, notes: `Implemented in the ${power} model via ctx.boosts.` });
  for (const [n, [power, modelled]] of Object.entries(LIMITS)) reg.registerLimit(n, { modelled, implementedIn: `power:${power}`, notes: `Implemented in the ${power} model via ctx.limits.` });
}
