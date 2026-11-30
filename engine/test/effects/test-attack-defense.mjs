// run: node engine/test/effects/test-attack-defense.mjs
// Uses a tiny fake api (no combat core). Rolls are scripted with api.script = [sixes, sixes, ...] (defender rolls consume the script too, so tests keep targets without a free quick action).
import { rng } from "../../dice.mjs";
import { getModel } from "../../effects/registry.mjs";
import register, { statusModels, TABLE, setSlugfestSource, slugfestDamage, armorOf, powerModels, BOOST_NAMES, LIMIT_NAMES } from "../../effects/attack-defense.mjs";
import { registerPower, registerBoost, registerLimit, registerTalent, registerDrawback, registerGear } from "../../effects/registry.mjs";
import fs from "node:fs";

register({ registerPower, registerBoost, registerLimit, registerTalent, registerDrawback, registerGear });

export const names = [];
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL", m); } else console.log("ok  ", m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} == ${JSON.stringify(b)}`);
const LV = ["basic", "major", "massive", "monstrous"];

/* ---------- fake world ---------- */
function mk(id, side, o = {}) {
  return {
    id, name: id, side, kind: "hero", attrs: { fighting: 4, agility: 4, strength: 4, reason: 3, intuition: 3, presence: 4, ...(o.attrs ?? {}) },
    health: { value: 20, max: 20 }, resolve: { value: 10, max: 10 }, armor: o.armor ?? 0, huge: !!o.huge, minions: null, zone: o.zone ?? "A", alt: 0, speed: 1,
    slugfestBonus: 0, slugfestDamageOverride: null, powers: o.powers ?? [], talents: [], drawbacks: [], gear: [],
    turn: { full: 1, quick: o.quick ?? 0, spentQuick: 0, interruptsLeft: o.quick ? 1 : 0 }, statuses: [], crits: [], broken: false, stressedOut: false, dead: false, flags: {}, stats: {},
  };
}
const P = (name, level = "basic", boosts = [], limits = []) => ({ name, level, boosts, limits });
function ctxFor(api, p) { return { level: p.level, boosts: p.boosts, limits: p.limits, item: p, api }; }

function world(list) {
  const r = rng(7);
  const api = {
    script: [], rolls: [], logs: [], hits: [],
    rng: r,
    roll(c, pool, opts = {}) {
      let sixes;
      if (this.script.length) sixes = this.script.shift(); else sixes = 0;
      let bonus = 0;
      for (const p of c.powers) { const m = getModel("power", p.name); if (m?.diceBonus) bonus += m.diceBonus(c, opts, ctxFor(api, p)) || 0; }
      for (const s of c.statuses) { const m = statusModels[s.id]; if (m?.diceBonus) bonus += m.diceBonus(c, opts) || 0; }
      this.rolls.push({ who: c.id, pool, bonus, opts });
      return { sixes, ones: 0, stress: 0, dice: [] };
    },
    hit(t, h) {
      let hit = { sharp: false, bypassArmor: false, stress: false, ...h };
      for (const p of t.powers) { const m = getModel("power", p.name); if (m?.modifyIncoming) hit = m.modifyIncoming(t, hit, ctxFor(api, p)) ?? hit; }
      const arm = armorOf(api, t, hit);
      const taken = Math.max(0, hit.amount - arm);
      if (hit.stress) t.resolve.value = Math.max(0, t.resolve.value - taken); else t.health.value = Math.max(0, t.health.value - taken);
      if (!hit.stress && t.health.value === 0) t.broken = true;
      for (const p of t.powers) { const m = getModel("power", p.name); if (m?.onDamaged) m.onDamaged(t, taken, { api }, ctxFor(api, p)); }
      for (const s of [...t.statuses]) if (taken > 0) statusModels[s.id]?.onDamaged?.(t, taken, { api });      // the real core runs status models
      this.hits.push({ to: t.id, amount: hit.amount, taken, stress: hit.stress, bypass: hit.bypassArmor });
      return { taken, broken: t.broken };
    },
    stress(c, n) { c.resolve.value = Math.max(0, c.resolve.value - n); },
    heal(c, n) { c.health.value = Math.min(c.health.max, c.health.value + n); },
    addStatus(c, s) { c.statuses.push({ rounds: null, data: {}, ...s }); },
    hasStatus(c, id) { return c.statuses.some((s) => s.id === id); },
    removeStatus(c, id) { c.statuses = c.statuses.filter((s) => s.id !== id); },
    enemiesOf: (c) => list.filter((x) => x.side !== c.side && !x.dead),
    alliesOf: (c) => list.filter((x) => x.side === c.side && x !== c),
    inZone: (z) => list.filter((x) => x.zone === z),
    distance: (a, b) => Math.abs(a.zone.charCodeAt(0) - b.zone.charCodeAt(0)),
    log(m) { this.logs.push(m); },
  };
  for (const c of list) c.powers.forEach((p) => { const m = getModel("power", p.name); m?.prepare?.(c, ctxFor(api, p)); });
  return { api, state: { api, round: 1 } };
}
const hero = (powers, o = {}) => mk("hero", "friendly", { powers, ...o });
const foe = (o = {}) => mk("foe", "enemy", { zone: "A", ...o });
const model = (n) => getModel("power", n);
const offersOf = (c, state, i = 0) => model(c.powers[i].name).offers(c, state, ctxFor(state.api, c.powers[i]));
const intsOf = (c, state, event, i = 0) => model(c.powers[i].name).interrupts?.(c, state, event, ctxFor(state.api, c.powers[i])) ?? [];
const T = (name, fn) => { names.push(name); try { fn(); } catch (e) { fail++; console.log("FAIL (throw)", name, e.stack); } };

/* run an attack once with `sixes` attacker sixes; returns { c, t, api, res, offer } */
function shoot(power, { sixes = 1, tOpts = {}, offerId = null, cOpts = {}, extra = [] } = {}) {
  const c = hero([power], cOpts), t = foe(tOpts);
  const w = world([c, t, ...extra]);
  const offs = offersOf(c, w.state);
  const offer = offerId ? offs.find((o) => o.id === offerId) : offs[0];
  w.api.script = [sixes];
  const res = offer.run(w.state, c, t, w.api);
  return { c, t, api: w.api, res, offer, offs, w };
}

/* ============================ BLAST ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Blast ${lv}: Damage ${3 + i}, Range 0/${3 + i}`, () => {
    const r = shoot(P("Blast", lv));
    eq(r.offer.range, [0, 3 + i], "range");
    eq(r.offer.cost, "full", "shooting is a full action");
    eq(r.offer.attr, "agility", "agility");
    eq(r.t.health.value, 20 - (3 + i), "damage dealt");
  });
}
T("Blast: Double Damage stunt doubles before armor (Damage 4 x2 - Armor 2 = 6)", () => {
  const r = shoot(P("Blast", "major"), { sixes: 2, tOpts: { armor: 2 } });
  eq(r.t.health.value, 14, "6 damage");
  eq(r.res.targets[0].stunts, ["double"], "stunt used");
});
T("Blast: armor 5 stops a Damage 3 shot", () => { const r = shoot(P("Blast"), { tOpts: { armor: 5 } }); eq(r.t.health.value, 20, "no damage"); });
T("Blast: score is an expected damage and drops with armor", () => {
  const c = hero([P("Blast", "massive")]), t = foe(), t2 = foe({ armor: 4 }); const w = world([c, t]);
  const o = offersOf(c, w.state)[0];
  ok(o.score(w.state, c, t) > o.score(w.state, c, t2) && o.score(w.state, c, t) > 0, "score ordering");
});
T("Blast: Trick Shot hits another enemy in the zone for base damage", () => {
  const e2 = mk("foe2", "enemy"); const r = shoot(P("Blast", "basic"), { sixes: 3, extra: [e2] });
  // stunts available: double (first), trick (second)
  eq(r.t.health.value, 20 - 6, "main target doubled");
  eq(e2.health.value, 20 - 3, "ricochet base damage");
});
T("Burst Effect (Blast): costs 1 stress and hits everyone in the target zone", () => {
  const e2 = mk("foe2", "enemy"), al = mk("friend", "friendly");
  const r = shoot(P("Blast", "major", ["Burst Effect (Blast)"]), { offerId: "Blast:burst", extra: [e2, al] });
  eq(r.offer.stress, 1, "stress 1");
  eq([r.t.health.value, e2.health.value, al.health.value, r.c.health.value], [16, 16, 16, 20], "all but the shooter take Damage 4");
});
T("Quick Blast: quick interrupt shooting attack for 1 stress, only when shot at", () => {
  const c = hero([P("Blast", "basic", ["Quick Blast"])]), t = foe(); const w = world([c, t]);
  eq(intsOf(c, w.state, { type: "attacked", attacker: t, kind: "slugfest" }).length, 0, "not vs slugfest");
  const [o] = intsOf(c, w.state, { type: "attacked", attacker: t, kind: "shooting" });
  eq([o.cost, o.stress], ["quick", 1], "quick, 1 stress");
  w.api.script = [1]; o.run(w.state, c, undefined, w.api);
  eq(t.health.value, 17, "hits the shooter for 3");
});
T("Deadly Blast: damage is sharp and a spare six triggers Deadly Hit (critical injury)", () => {
  const r = shoot(P("Blast", "basic", ["Deadly Blast"]), { sixes: 3 });
  eq(r.res.targets[0].stunts.slice(0, 2), ["double", "deadly"], "double then deadly");
  eq(r.t.crits.length, 1, "critical injury recorded");
  const r2 = shoot(P("Blast", "basic"), { sixes: 3 });
  ok(!r2.res.targets[0].stunts.includes("deadly") && r2.t.crits.length === 0, "no deadly hit without sharp");
});
T("Exhausting Blast: +1 stress on every use", () => {
  const r = shoot(P("Blast", "basic", [], ["Exhausting Blast"]));
  eq(r.offer.stress, 1, "stress 1");
  const r2 = shoot(P("Blast", "basic", ["Burst Effect (Blast)"], ["Exhausting Blast"]), { offerId: "Blast:burst" });
  eq(r2.offer.stress, 2, "burst + exhausting");
});
T("Reduced Range (Blast): range 0/1 regardless of level", () => {
  const r = shoot(P("Blast", "monstrous", [], ["Reduced Range (Blast)"]));
  eq(r.offer.range, [0, 1], "range");
  eq(r.t.health.value, 14, "damage stays 6");
});

/* ============================ DISTRESS ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Distress ${lv}: Damage ${3 + i}, Range 0/${3 + i}, damage becomes stress`, () => {
    const r = shoot(P("Distress", lv));
    eq(r.offer.range, [0, 3 + i], "range");
    eq(r.t.resolve.value, 10 - (3 + i), "stress dealt");
    eq(r.t.health.value, 20, "no health damage");
  });
}
T("Distress: armor reduces the stress, hit is flagged stress", () => {
  const r = shoot(P("Distress", "basic"), { tOpts: { armor: 2 } });
  eq(r.t.resolve.value, 9, "3-2=1"); ok(r.api.hits[0].stress === true, "stress flag");
});
T("Distress: Double Damage is the only stunt (extra stress)", () => {
  const r = shoot(P("Distress", "basic"), { sixes: 4 });
  eq(r.res.targets[0].stunts, ["double"], "double only"); eq(r.t.resolve.value, 4, "6 stress");
});
T("Mental Distress: any mental attribute, armor has no effect", () => {
  const r = shoot(P("Distress", "basic", ["Mental Distress"]), { tOpts: { armor: 5 }, cOpts: { attrs: { agility: 2, presence: 6 } } });
  eq(r.offer.attr, "presence", "best attribute"); eq(r.t.resolve.value, 7, "armor ignored"); ok(r.api.hits[0].bypass, "bypassArmor");
});
T("Burst Effect (Distress): 1 stress, whole zone takes stress", () => {
  const e2 = mk("foe2", "enemy");
  const r = shoot(P("Distress", "basic", ["Burst Effect (Distress)"]), { offerId: "Distress:burst", extra: [e2] });
  eq(r.offer.stress, 1, "stress"); eq([r.t.resolve.value, e2.resolve.value], [7, 7], "both stressed");
});
T("Exhausting Distress: +1 stress", () => { eq(shoot(P("Distress", "basic", [], ["Exhausting Distress"])).offer.stress, 1, "stress"); });
T("Reduced Range (Distress): 0/1", () => { eq(shoot(P("Distress", "massive", [], ["Reduced Range (Distress)"])).offer.range, [0, 1], "range"); });

/* ============================ STUN ============================ */
T("Stun: Damage 3, Range 0/3; penetrating hit + failed PRESENCE = stunned, no interrupts", () => {
  const c = hero([P("Stun")]), t = foe({ quick: 1 }); t.turn.interruptsLeft = 1;
  const w = world([c, t]); t.turn.quick = 0;
  const o = offersOf(c, w.state)[0];
  eq(o.range, [0, 3], "range");
  w.api.script = [1, 0]; // hit, presence fail
  const res = o.run(w.state, c, t, w.api);
  eq(res.targets[0].stunned, true, "stunned"); ok(w.api.hasStatus(t, "stunned") && t.turn.interruptsLeft === 0, "status + no interrupts");
  eq(t.health.value, 20, "no damage");
});
T("Stun: passing the PRESENCE roll leaves the target unaffected", () => {
  const c = hero([P("Stun")]), t = foe(); const w = world([c, t]);
  w.api.script = [1, 1]; offersOf(c, w.state)[0].run(w.state, c, t, w.api);
  ok(!w.api.hasStatus(t, "stunned"), "no stun");
});
T("Stun: armor 3 blocks Damage 3, Double Damage (6) penetrates armor 5", () => {
  let r = shoot(P("Stun"), { tOpts: { armor: 3 } }); eq(r.res.targets[0].penetrated, false, "3 vs armor 3");
  r = shoot(P("Stun"), { sixes: 2, tOpts: { armor: 5 } }); eq(r.res.targets[0].penetrated, true, "6 vs armor 5");
});
T("Stun: huge creatures are immune", () => { const r = shoot(P("Stun"), { tOpts: { huge: true } }); eq(r.res.targets[0].immune, true, "immune"); });
T("Potent Stun: -2 dice to the PRESENCE roll", () => {
  const r = shoot(P("Stun", "basic", ["Potent Stun"]), {}); // script: attack six then default 0 -> fail
  const pr = r.api.rolls.find((x) => x.opts.kind === "resist");
  eq(pr.pool, 2, "presence 4 - 2");
});
T("Mental Stun: mental attribute allowed and armor ignored", () => {
  const r = shoot(P("Stun", "basic", ["Mental Stun"]), { tOpts: { armor: 6 }, cOpts: { attrs: { agility: 1, intuition: 5 } } });
  eq(r.offer.attr, "intuition", "attr"); eq(r.res.targets[0].penetrated, true, "armor ignored");
});
T("Requires Touch (Stun): slugfest attack, range 0/0, Fighting", () => {
  const r = shoot(P("Stun", "basic", [], ["Requires Touch (Stun)"]));
  eq([r.offer.range, r.offer.attr], [[0, 0], "fighting"], "touch");
});

/* ============================ AFFLICTION ============================ */
T("Affliction: Damage 3, Range 0/1; penetrating hit gives -3 dice and full-action movement", () => {
  const r = shoot(P("Affliction"));
  eq(r.offer.range, [0, 1], "range");
  const st = r.t.statuses.find((s) => s.id === "afflicted");
  eq([st.data.penalty, st.data.movementFull], [3, true], "status data"); eq(r.t.health.value, 20, "no damage");
});
T("Affliction: armor 3 blocks it, no stunts besides Double Damage", () => {
  let r = shoot(P("Affliction"), { tOpts: { armor: 3 } }); ok(!r.w.api.hasStatus(r.t, "afflicted"), "blocked");
  r = shoot(P("Affliction"), { sixes: 5, tOpts: { armor: 3 } }); eq(r.res.targets[0].stunts, ["double"], "only double"); ok(r.w.api.hasStatus(r.t, "afflicted"), "double penetrates");
});
T("Potent Affliction: -4 dice", () => { eq(shoot(P("Affliction", "basic", ["Potent Affliction"])).t.statuses[0].data.penalty, 4, "penalty"); });
T("Mental Affliction: mental attribute, ignores armor", () => {
  const r = shoot(P("Affliction", "basic", ["Mental Affliction"]), { tOpts: { armor: 6 }, cOpts: { attrs: { agility: 1, reason: 6 } } });
  eq(r.offer.attr, "reason", "attr"); ok(r.w.api.hasStatus(r.t, "afflicted"), "applied");
});
T("Requires Touch (Affliction): slugfest, range 0/0", () => { eq(shoot(P("Affliction", "basic", [], ["Requires Touch (Affliction)"])).offer.range, [0, 0], "range"); });
T("afflicted status: -3 dice on attribute rolls (not on the shake-off roll) and PRESENCE shake-off removes it", () => {
  const t = foe(); const w = world([hero([]), t]);
  w.api.addStatus(t, { id: "afflicted", data: { penalty: 3 } });
  eq(statusModels.afflicted.diceBonus(t, { attr: "strength" }), -3, "penalty"); eq(statusModels.afflicted.diceBonus(t, { attr: "presence", noStatusPenalty: true }), 0, "shake roll not double-penalised");
  w.api.script = [1]; statusModels.afflicted.onTurnStart(t, w.state);
  eq(w.api.rolls.at(-1).pool, 1, "PRESENCE 4 with the -3 penalty"); ok(!w.api.hasStatus(t, "afflicted"), "removed");
});

/* ============================ SNARE ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Snare ${lv}: range 0/1, break free with -${2 + i} dice`, () => {
    const r = shoot(P("Snare", lv));
    eq(r.offer.range, [0, 1], "range");
    const st = r.t.statuses.find((s) => s.id === "immobilised");
    eq(st.data.penalty, 2 + i, "break-free penalty"); eq(r.t.health.value, 20, "no damage");
  });
}
T("Snare: huge creatures immune, no stunts", () => {
  eq(shoot(P("Snare"), { tOpts: { huge: true } }).res.targets[0].immune, true, "huge");
  eq(shoot(P("Snare"), { sixes: 4 }).res.targets[0].stunts, [], "no stunts");
});
T("Snare: break free is a full STRENGTH roll with the penalty; success removes the status", () => {
  const r = shoot(P("Snare", "major")); const t = r.t; const w = { api: r.api, state: { api: r.api } };
  const [bf] = statusModels.immobilised.offers(t, w.state);
  eq([bf.cost, bf.dice], ["full", -3], "full action, -3");
  r.api.script = [1]; eq(bf.run(w.state, t, t, r.api).freed, true, "freed"); ok(!r.api.hasStatus(t, "immobilised"), "status gone");
  eq(r.api.rolls.at(-1).pool, 1, "STRENGTH 4 - 3");
});
T("Multiple Snares: one roll, up to 3 opponents", () => {
  const c = hero([P("Snare", "basic", ["Multiple Snares"])]); const es = [foe(), mk("f2", "enemy"), mk("f3", "enemy", {}), mk("f4", "enemy")]; const w = world([c, ...es]);
  const offs = offersOf(c, w.state); eq(offs.map((o) => o.id), ["Snare", "Snare:multi"], "two offers");
  w.api.script = [1]; const res = offs[1].run(w.state, c, es[0], w.api);
  eq(res.targets.length, 3, "three targets"); eq(es.filter((e) => w.api.hasStatus(e, "immobilised")).length, 3, "three snared");
  eq(w.api.rolls.filter((r) => r.opts.kind === "attack").length, 1, "single attack roll");
});
T("Immobilize Only: status marked move-only", () => { eq(shoot(P("Snare", "basic", [], ["Immobilize Only"])).t.statuses[0].data.moveOnly, true, "moveOnly"); });
T("Snare/Stun: an immobilised or stunned attacker gets no attack offers", () => {
  const c = hero([P("Blast")]), t = foe(); const w = world([c, t]); w.api.addStatus(c, { id: "immobilised", data: {} });
  eq(offersOf(c, w.state), [], "no offers");
});

/* ============================ STRIKE / EMANATION ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Strike ${lv}: Slugfest Damage +${1 + i}`, () => {
    const c = hero([P("Strike", lv)]); world([c]);
    eq(c.slugfestBonus, 1 + i, "bonus"); eq(slugfestDamage(c), 2 + 1 + i, "STR 4 -> 2 + bonus");
  });
}
T("Strike: Emanation/Strike/Size Alteration do not stack, the best counts", () => {
  const c = hero([P("Strike", "major"), P("Emanation")]); const w = world([c]);
  eq(c.slugfestBonus, 2, "strike 2");
  offersOf(c, w.state, 1)[0].run(w.state, c, c, w.api); eq(c.slugfestBonus, 2, "emanation +2 does not add");
  const c2 = hero([P("Strike", "basic"), P("Emanation")]); const w2 = world([c2]);
  offersOf(c2, w2.state, 1)[0].run(w2.state, c2, c2, w2.api); eq(c2.slugfestBonus, 2, "emanation 2 beats strike 1");
});
T("Strike [F6]: the book has no armor-halving option: no Strike attack offer without packOnly.strikeHalve", () => {
  const c = hero([P("Strike", "basic")]), t = foe({ armor: 4 }); const w = world([c, t]);
  eq(offersOf(c, w.state).map((x) => x.id), [], "no offers by default");
  w.state.options = { packOnly: { strikeHalve: false } }; eq(offersOf(c, w.state).map((x) => x.id), [], "explicitly off");
  w.state.options = { packOnly: { strikeHalve: true } }; eq(offersOf(c, w.state).map((x) => x.id), ["Strike:armor-half"], "pack-only option on");
});
T("Strike: 1 stress halves armor (armor 4 -> 2) for one attack", () => {   // pack-only option (packOnly.strikeHalve)
  const c = hero([P("Strike", "basic")]), t = foe({ armor: 4 }); const w = world([c, t]); w.state.options = { packOnly: { strikeHalve: true } };
  const o = offersOf(c, w.state).find((x) => x.id === "Strike:armor-half");
  eq([o.stress, o.cost, o.range, o.attr], [1, "full", [0, 0], "fighting"], "offer"); w.api.script = [1];
  o.run(w.state, c, t, w.api);
  eq(t.health.value, 20 - (3 - 2), "slugfest damage 3 - armor 2");
});
T("Piercing Strike: 1 stress, armor completely ignored", () => {   // [F15] zero-cost stunt, 1 stress paid only when the slugfest attack HITS an armored target (never on a miss)
  const c = hero([P("Strike", "basic", ["Piercing Strike"])]), t = foe({ armor: 5 }), t0 = foe({ armor: 0 }); const w = world([c, t, t0]);
  eq(offersOf(c, w.state).map((x) => x.id), [], "no pre-paid Strike:piercing offer any more");
  const ctx = ctxFor(w.api, c.powers[0]);
  eq(model("Strike").stuntBonus(c, { kind: "attack", attackerKind: "shooting" }, ctx), [], "slugfest only");
  const [sb] = model("Strike").stuntBonus(c, { kind: "attack", attackerKind: "slugfest" }, ctx);
  eq([sb.id, sb.cost, sb.stress], ["piercing-strike", 0, 1], "zero-cost stunt, 1 stress");
  eq([sb.auto({ api: w.api }, c, t), sb.auto({ api: w.api }, c, t0)], [true, false], "decided only for an armored target");
  eq(c.resolve.value, 10, "nothing paid until the hit");
  const ar = { hit: { amount: 3, bypassArmor: false } }; sb.apply({ api: w.api }, ar, w.api); eq([c.resolve.value, ar.hit.bypassArmor], [9, true], "on the hit: 1 stress, armor ignored");
  c.resolve.value = 0; eq(model("Strike").stuntBonus(c, { kind: "attack", attackerKind: "slugfest" }, ctx), [], "stressed out: not available");
});
T("Sudden Strike: quick interrupt slugfest attack for 1 stress when attacked in slugfest", () => {
  const c = hero([P("Strike", "massive", ["Sudden Strike"])]), t = foe(); const w = world([c, t]);
  eq(intsOf(c, w.state, { type: "attacked", attacker: t, kind: "shooting" }).length, 0, "not vs shooting");
  const [o] = intsOf(c, w.state, { type: "attacked", attacker: t, kind: "slugfest" }); eq([o.cost, o.stress], ["quick", 1], "quick 1 stress");
  w.api.script = [1]; o.run(w.state, c, undefined, w.api); eq(t.health.value, 20 - (2 + 3), "2 + 3 damage");
});
T("Windup Strike: bonus only after a quick windup, lost at turn end", () => {
  const c = hero([P("Strike", "major", [], ["Windup Strike"])]); const w = world([c]);
  eq(c.slugfestBonus, 0, "no bonus before windup");
  const wu = offersOf(c, w.state).find((o) => o.id === "Strike:windup"); eq(wu.cost, "quick", "quick");
  wu.run(w.state, c, c, w.api); eq(c.slugfestBonus, 2, "bonus after");
  model("Strike").onTurnEnd(c, w.state, ctxFor(w.api, c.powers[0])); eq(c.slugfestBonus, 0, "gone at turn end");
});
T("Deadly Strike: slugfest damage sharp, spare six causes a critical injury", () => {
  const c = hero([P("Strike", "basic", ["Deadly Strike"])]), t = foe(); const w = world([c, t]);
  eq(c.flags.sharp.slugfest, true, "flag");
  w.state.options = { packOnly: { strikeHalve: true } };
  const o = offersOf(c, w.state).find((x) => x.id === "Strike:armor-half"); w.api.script = [3]; o.run(w.state, c, t, w.api);
  eq(t.crits.length, 1, "crit");
});
T("Toxic Strike: damaging slugfest hit leaves toxic; STRENGTH fail = 1 damage ignoring armor; success ends it", () => {
  const c = hero([P("Strike", "basic", ["Toxic Strike"])]), t = foe({ armor: 9 }); const w = world([c, t]);
  model("Strike").onAttackResolved(c, { kind: "slugfest", taken: 2, target: t }, w.state, ctxFor(w.api, c.powers[0]));
  ok(w.api.hasStatus(t, "toxic"), "toxic applied");
  w.api.script = [0]; statusModels.toxic.onTurnStart(t, w.state); eq(t.health.value, 19, "1 armor-ignoring damage"); ok(w.api.hits.at(-1).bypass, "bypass");
  w.api.script = [1]; statusModels.toxic.onTurnStart(t, w.state); ok(!w.api.hasStatus(t, "toxic"), "ended on success");
});
T("Emanation: Slugfest Damage +2, quick action to activate (also as interrupt)", () => {
  const c = hero([P("Emanation")]), t = foe(); const w = world([c, t]);
  const [o] = offersOf(c, w.state); eq([o.cost, o.stress], ["quick", 0], "quick");
  eq(intsOf(c, w.state, { type: "attacked", attacker: t, kind: "slugfest" }).length, 1, "interrupt");
  o.run(w.state, c, c, w.api); eq([c.slugfestBonus, c.flags.emanation], [2, true], "active +2"); eq(offersOf(c, w.state), [], "no further offers");
});
T("Potent Emanation: +3 slugfest damage and attackers touching you take 4 damage", () => {
  const c = hero([P("Emanation", "basic", ["Potent Emanation"])]), t = foe(); const w = world([c, t]);
  offersOf(c, w.state)[0].run(w.state, c, c, w.api); eq(c.slugfestBonus, 3, "+3");
  model("Emanation").modifyIncoming(c, { amount: 3, kind: "slugfest", from: t }, ctxFor(w.api, c.powers[0]));
  eq(t.health.value, 16, "4 damage to the attacker");
  model("Emanation").modifyIncoming(c, { amount: 3, kind: "shooting", from: t }, ctxFor(w.api, c.powers[0])); eq(t.health.value, 16, "shooting does not touch");
});
T("Continual Emanation: always active from the start, no activation offer", () => {
  const c = hero([P("Emanation", "basic", [], ["Continual Emanation"])]); const w = world([c]);
  eq([c.slugfestBonus, c.flags.emanation, offersOf(c, w.state).length], [2, true, 0], "continual");
});

/* ============================ PROTECTION ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Protection ${lv}: Armor ${2 + i}`, () => {
    const c = hero([P("Protection", lv)]); const w = world([c]);
    eq(model("Protection").armorBonus(c, { amount: 9 }, ctxFor(w.api, c.powers[0])), 2 + i, "armorBonus");
    eq(armorOf(w.api, c, { amount: 9 }), 2 + i, "armorOf");
    eq(armorOf(w.api, c, { amount: 9, bypassArmor: true }), 0, "bypass");
  });
}
T("Protection: best single armor, not additive with gear armor", () => {
  const c = hero([P("Protection", "basic")], { armor: 3 }); const w = world([c]); eq(armorOf(w.api, c, { amount: 5 }), 3, "gear 3 > 2");
});
T("Requires Activation (Protection): no armor until activated (quick, interrupt allowed)", () => {
  const c = hero([P("Protection", "major", [], ["Requires Activation (Protection)"])]), t = foe(); const w = world([c, t]);
  eq(armorOf(w.api, c, { amount: 5 }), 0, "inactive");
  const [o] = offersOf(c, w.state); eq(o.cost, "quick", "quick");
  eq(intsOf(c, w.state, { type: "attacked", attacker: t, kind: "shooting" }).length, 1, "interrupt offer");
  o.run(w.state, c, c, w.api); eq(armorOf(w.api, c, { amount: 5 }), 3, "active"); eq(offersOf(c, w.state), [], "no more offers");
});
T("Energy Absorption: absorbed damage becomes bonus dice for FIGHTING/STRENGTH/AGILITY, lost after the next turn", () => {
  const c = hero([P("Protection", "massive", ["Energy Absorption"])], { quick: 0 }); const w = world([c]); const ctx = ctxFor(w.api, c.powers[0]); const m = model("Protection");
  m.modifyIncoming(c, { amount: 3, kind: "shooting", from: null }, ctx); m.modifyIncoming(c, { amount: 9, kind: "shooting", from: null }, ctx);
  eq(c.flags.energyDice, 3 + 4, "3 absorbed + 4 (armor 4) absorbed, stacks");
  eq(m.diceBonus(c, { attr: "fighting" }, ctx), 7, "dice"); eq(m.diceBonus(c, { attr: "presence" }, ctx), 0, "not for presence");
  m.onTurnStart(c, w.state, ctx); m.onTurnEnd(c, w.state, ctx); eq(c.flags.energyDice, 0, "lost");
});
T("Redirecting Blast: absorbing >=1 damage triggers a quick-interrupt shot (Damage = absorbed, Range 0/3)", () => {
  const c = hero([P("Protection", "major", ["Redirecting Blast"])], { quick: 1 }), t = foe({ zone: "C" }); const w = world([c, t]);
  w.api.script = [1]; model("Protection").modifyIncoming(c, { amount: 10, kind: "shooting", from: t }, ctxFor(w.api, c.powers[0]));
  eq(t.health.value, 17, "3 absorbed -> 3 damage"); eq(c.turn.quick, 0, "quick spent");
  const t2 = foe({ zone: "F" }), c2 = hero([P("Protection", "major", ["Redirecting Blast"])], { quick: 1 }); const w2 = world([c2, t2]);
  model("Protection").modifyIncoming(c2, { amount: 10, kind: "shooting", from: t2 }, ctxFor(w2.api, c2.powers[0])); eq(t2.health.value, 20, "out of range 3");
  // [F14] the book gives the shot Damage equal to the points absorbed: absorbing 1 point already triggers it
  const t3 = foe({ zone: "C" }), c3 = hero([P("Protection", "major", ["Redirecting Blast"])], { quick: 1 }); const w3 = world([c3, t3]); w3.api.script = [1];
  model("Protection").modifyIncoming(c3, { amount: 1, kind: "shooting", from: t3 }, ctxFor(w3.api, c3.powers[0])); eq(t3.health.value, 19, "absorbed 1 -> 1 damage back");
});
T("Impervious: sets the impervious flag (no critical effects below 12, immune to Deadly Hit)", () => {
  const c = hero([P("Protection", "basic", ["Impervious"])]); world([c]); eq(c.flags.impervious, true, "flag");
  const a = hero([P("Blast", "basic", ["Deadly Blast"])]); const w = world([a, c]); w.api.script = [3]; offersOf(a, w.state)[0].run(w.state, a, c, w.api); eq(c.crits.length, 0, "no crit");
});

/* ============================ BARRIER ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Barrier ${lv}: Armor ${3 + i}, up to ${3 + i} barriers`, () => {
    const c = hero([P("Barrier", lv)]); const w = world([c]);
    const [o] = offersOf(c, w.state); eq(o.cost, "quick", "quick action");
    for (let k = 0; k < 3 + i; k++) { const [of] = offersOf(c, w.state); of.run(w.state, c, c, w.api); }
    eq(c.statuses.filter((s) => s.id === "barrier").flatMap((s) => s.data.layers).length, 3 + i, "count at cap"); eq(offersOf(c, w.state), [], "cap reached");
    eq(armorOf(w.api, c, { amount: 20 }), 3 + i, "armor");
  });
}
T("Barrier: breached once (damage gets through) and consumed; fully absorbed hit leaves it", () => {
  const c = hero([P("Barrier", "basic")]); const w = world([c]); offersOf(c, w.state)[0].run(w.state, c, c, w.api);
  w.api.hit(c, { amount: 2 }); eq(c.statuses.length, 1, "absorbed 2 vs armor 3 -> barrier stays");
  w.api.hit(c, { amount: 5 }); eq([c.health.value, c.statuses.length], [18, 0], "5-3=2 damage and barrier gone");
});
T("Barrier: can be raised on an ally in the zone (quick), counted against the cap; barrier statusModel gives the ally the armor", () => {
  const c = hero([P("Barrier", "basic")]), al = mk("ally", "friendly"); const w = world([c, al]);
  const offs = offersOf(c, w.state); eq(offs.map((o) => o.targets), ["self", "ally"], "self + ally offers");
  offs[1].run(w.state, c, al, w.api); eq(al.statuses[0].data, { layers: [{ armor: 3, owner: "hero" }], armor: 3 }, "status on ally (one layer)");
  eq(statusModels.barrier.armorBonus(al, { amount: 5 }), 3, "ally armor"); statusModels.barrier.onDamaged(al, 2, w.state); eq(al.statuses.length, 0, "breached");
});
T("Barrier: interrupt offer when an ally in the zone is attacked", () => {
  const c = hero([P("Barrier", "basic")]), al = mk("ally", "friendly"), t = foe(); const w = world([c, al, t]);
  const offs = intsOf(c, w.state, { type: "attacked", attacker: t, kind: "shooting", target: al }); eq(offs.length, 1, "one"); eq(offs[0].targets, "ally", "ally");
});

/* ============================ DEFIANCE ============================ */
for (const [i, lv] of LV.entries()) {
  T(`Defiance ${lv}: Armor ${3 + i} vs stress attacks, +${3 + i} dice to resist mind powers`, () => {
    const c = hero([P("Defiance", lv)]), t = foe(); const w = world([c, t]); const m = model("Defiance"), ctx = ctxFor(w.api, c.powers[0]);
    eq(m.armorBonus(c, { amount: 5, stress: true, from: t }, ctx), 3 + i, "vs stress");
    eq(m.armorBonus(c, { amount: 5, stress: false, from: t }, ctx), 0, "not vs damage");
    eq(m.armorBonus(c, { amount: 5, stress: true, from: null }, ctx), 0, "not vs self-inflicted stress");
    eq(m.diceBonus(c, { kind: "resist", source: "Stun" }, ctx), 3 + i, "vs Stun");
    eq(m.diceBonus(c, { kind: "resist", source: "Toxic Strike" }, ctx), 0, "not vs poison");
  });
}
T("Defiance: a Distress hit is reduced by Defiance armor; PRESENCE vs Stun gets the dice bonus", () => {
  const r = shoot(P("Distress", "major"), {}); // baseline 4 stress
  const c = hero([P("Defiance", "basic")]), a = hero([P("Distress", "major")]); a.id = "att"; a.side = "enemy"; const w = world([a, c]);
  w.api.script = [1]; offersOf(a, w.state)[0].run(w.state, a, c, w.api); eq(c.resolve.value, 10 - (4 - 3), "4 - armor 3");
  const s = foe(); const w2 = world([s, c]); s.powers = [P("Stun")]; w2.api.script = [1, 1]; offersOf(s, w2.state)[0].run(w2.state, s, c, w2.api);
  eq(w2.api.rolls.find((x) => x.opts.kind === "resist").bonus, 3, "+3 dice on the PRESENCE roll"); ok(r.t.resolve.value === 6, "baseline");
});
T("Requires Activation (Defiance): inactive gives nothing; quick activation (interrupt allowed)", () => {
  const c = hero([P("Defiance", "basic", [], ["Requires Activation (Defiance)"])]), t = foe(); const w = world([c, t]); const m = model("Defiance"), ctx = ctxFor(w.api, c.powers[0]);
  eq(m.armorBonus(c, { stress: true, from: t }, ctx), 0, "off"); const [o] = m.offers(c, w.state, ctx); eq(o.cost, "quick", "quick");
  eq(m.interrupts(c, w.state, { type: "attacked" }, ctx).length, 1, "interrupt"); o.run(w.state, c, c, w.api); eq(m.armorBonus(c, { stress: true, from: t }, ctx), 3, "on");
});

/* ============================ OTHER DEFENSE ============================ */
T("Regeneration: heals 1 Health at the start of each own turn", () => {
  const c = hero([P("Regeneration")]); c.health.value = 10; const w = world([c]);
  model("Regeneration").onTurnStart(c, w.state, ctxFor(w.api, c.powers[0])); eq(c.health.value, 11, "+1");
  c.health.value = 20; model("Regeneration").onTurnStart(c, w.state, ctxFor(w.api, c.powers[0])); eq(c.health.value, 20, "capped");
});
T("Immunity: zeroes damage from the named non-kinetic source only", () => {
  const c = hero([{ ...P("Immunity"), element: "fire" }]); const w = world([c]);
  const ctx = ctxFor(w.api, c.powers[0]), m = model("Immunity");
  eq(m.modifyIncoming(c, { amount: 6, element: "fire" }, ctx).amount, 0, "fire");
  eq(m.modifyIncoming(c, { amount: 6, element: "electric" }, ctx).amount, 6, "other source");
  eq(m.modifyIncoming(c, { amount: 6, kind: "slugfest" }, ctx).amount, 6, "kinetic");
});
T("Full Immunity: every non-kinetic source, still not fists or bullets", () => {
  const c = hero([P("Immunity", "basic", ["Full Immunity"])]); const w = world([c]); const ctx = ctxFor(w.api, c.powers[0]), m = model("Immunity");
  eq([m.modifyIncoming(c, { amount: 6, element: "acid" }, ctx).amount, m.modifyIncoming(c, { amount: 6, element: "bullets" }, ctx).amount], [0, 6], "acid 0, bullets 6");
});
T("Adaptation: full action, 1 stress, makes the hero immune to the declared hazard", () => {
  const c = hero([P("Adaptation")]); const w = world([c]); w.state.hazard = "magma";
  const [o] = offersOf(c, w.state); eq([o.cost, o.stress], ["full", 1], "full + 1 stress"); o.run(w.state, c, c, w.api);
  eq(model("Adaptation").modifyIncoming(c, { amount: 5, environment: "magma" }, ctxFor(w.api, c.powers[0])).amount, 0, "immune");
  w.state.hazard = undefined; const c2 = hero([P("Adaptation")]); const w2 = world([c2]); eq(offersOf(c2, w2.state), [], "no hazard, no offer");
});
T("Immortality: dies and returns (monstrous after a few minutes = 30 rounds, lower levels not within a scene)", () => {
  for (const [lv, back] of [["basic", false], ["monstrous", true]]) {
    const c = hero([P("Immortality", lv)]); const w = world([c]); const m = model("Immortality"), ctx = ctxFor(w.api, c.powers[0]);
    c.dead = true; c.health.value = 0; c.broken = true; w.state.round = 3; m.onDeath(c, w.state, ctx);
    w.state.round = 20; m.onRoundStart(c, w.state, ctx); ok(c.dead, `${lv} still dead at round 20`);
    w.state.round = 33; m.onRoundStart(c, w.state, ctx); eq(!c.dead, back, `${lv} returned at round 33`);
    if (back) eq([c.health.value, c.broken], [20, false], "restored");
  }
});

/* ============================ framework ============================ */
T("registry: every power, boost and limit of the area is registered under its catalog name", () => {
  for (const n of Object.keys(powerModels)) ok(!!getModel("power", n), `power ${n}`);
  for (const n of BOOST_NAMES) ok(!!getModel("boost", n), `boost ${n}`);
  for (const n of LIMIT_NAMES) ok(!!getModel("limit", n), `limit ${n}`);
  eq([Object.keys(powerModels).length, BOOST_NAMES.length, LIMIT_NAMES.length], [14, 19, 11], "counts");
});
T("stunned status: skips the whole turn and clears after it", () => {
  const t = foe(); t.turn = { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }; const w = world([t]); w.api.addStatus(t, { id: "stunned" });
  statusModels.stunned.onTurnStart(t, w.state); eq([t.turn.full, t.turn.quick], [0, 0], "no actions");
  statusModels.stunned.onTurnEnd(t, w.state); ok(!w.api.hasStatus(t, "stunned"), "cleared");
});

/* coverage file references only existing tests */
{
  const cov = JSON.parse(fs.readFileSync(new URL("../../effects/attack-defense.coverage.json", import.meta.url), "utf8"));
  const missing = [];
  for (const [k, v] of Object.entries(cov)) for (const tn of v.tests ?? []) if (!names.includes(tn)) missing.push(`${k} -> ${tn}`);
  ok(missing.length === 0, "coverage test names exist " + missing.join("; "));
  const cat = JSON.parse(fs.readFileSync(new URL("../../../data/catalog.json", import.meta.url), "utf8"));
  const want = new Set();
  for (const p of cat.powers) if (["Attack", "Defense"].includes(p.category)) want.add("power:" + p.name);
  for (const n of BOOST_NAMES) want.add("boost:" + n);
  for (const n of LIMIT_NAMES) want.add("limit:" + n);
  const lacking = [...want].filter((k) => !cov[k]);
  ok(lacking.length === 0, "coverage lists every item " + lacking.join(", "));
  const noTest = Object.entries(cov).filter(([k, v]) => v.modelled !== "none" && !(v.tests?.length)).map(([k]) => k);
  ok(noTest.length === 0, "every modelled item has a test " + noTest.join(", "));
}

console.log(fail ? `\n${fail} FAILED` : "\nall ok");
process.exit(fail ? 1 : 0);
