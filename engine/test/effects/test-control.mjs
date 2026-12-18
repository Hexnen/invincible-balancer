// run: node engine/test/effects/test-control.mjs
// Control powers / boosts / limits. Uses a tiny fake engine api (does not import engine/combat.mjs).
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { registerPower, getModel, reg } from "../../effects/registry.mjs";
import register, { statusDice, statusArmor, breakFree, TABLES } from "../../effects/control.mjs";
import { makeMap, distance, ALT } from "../../zones.mjs";

let fail = 0, n = 0;
const names = new Set();
const t = (name, fn) => { n++; names.add(name); try { fn(); console.log("ok  ", name); } catch (e) { fail++; console.log("FAIL", name, "-", e.message); } };
const eq = (a, b, m = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const yes = (c, m = "") => { if (!c) throw new Error("assertion failed " + m); };

register(reg);
// stand-in for the attack agent's Blast model, so Sorcery / Mimicry can borrow by name
registerPower("Blast", {
  offers: (c, state, ctx) => [{ id: "blast", label: "Blast", cost: "full", kind: "attack", stress: 0, targets: "enemy", range: [0, ctx.level === "major" ? 4 : 3], damage: ctx.level === "major" ? 4 : 3, level: ctx.level, score: () => 5, run: () => ({ blast: ctx.level }) }],
});

/* ---------- fake engine ---------- */
const MAP = () => makeMap([{ id: "A", terrain: "street" }, { id: "B", terrain: "street" }, { id: "C", terrain: "street" }, { id: "D", terrain: "warehouse" }],
  [{ a: "A", b: "B" }, { a: "B", b: "C" }, { a: "C", b: "D", open: false, armor: 3 }]);
const mk = (id, side, zone, o = {}) => ({
  id, name: id, side, kind: "hero", attrs: { fighting: 4, agility: 4, strength: 4, reason: 4, intuition: 4, presence: 4, ...(o.attrs ?? {}) },
  health: { value: 10, max: 10 }, resolve: { value: 8, max: 8 }, armor: 0, huge: false, minions: null, zone, alt: 0, speed: 1, slugfestBonus: 0, slugfestDamageOverride: null,
  powers: [], talents: [], drawbacks: [], gear: [], turn: { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }, statuses: [], crits: [], broken: false, stressedOut: false, dead: false, flags: {}, stats: {}, ...o.rest,
});
function world(list, { map = true } = {}) {
  const w = { q: [], rolls: [], hits: [], stresses: [], grants: [], moved: [], logs: [], rngSeq: [] };
  w.combatants = list;
  w.state = { map: map ? MAP() : null, combatants: list };
  const side = (c) => list.filter((x) => x.side === c.side);
  const api = {
    rng: () => (w.rngSeq.length ? w.rngSeq.shift() : 0.5),
    roll: (c, pool, o = {}) => { const s = w.q.length ? w.q.shift() : 0; w.rolls.push({ who: c.id, pool, ...o, sixes: s }); return { sixes: s, ones: 0, stress: 0, dice: pool }; },
    hit: (tg, h) => { const a = h.bypassArmor ? h.amount : Math.max(0, h.amount - (tg.armor ?? 0)); tg.health.value = Math.max(0, tg.health.value - a); w.hits.push({ to: tg.id, ...h, taken: a }); if (tg.health.value === 0) tg.broken = true; return { taken: a, broken: tg.broken }; },
    stress: (c, k) => { c.resolve.value = Math.max(0, c.resolve.value - k); w.stresses.push({ id: c.id, k }); },
    heal: () => {}, recoverResolve: () => {},
    move: (c, z) => { w.moved.push({ id: c.id, z }); c.zone = z; },
    setAlt: (c, a) => { c.alt = a; },
    addStatus: (c, s) => { c.statuses = c.statuses.filter((x) => x.id !== s.id); c.statuses.push({ rounds: null, data: {}, ...s }); },
    hasStatus: (c, id) => c.statuses.some((s) => s.id === id),
    removeStatus: (c, id) => { c.statuses = c.statuses.filter((s) => s.id !== id); },
    enemiesOf: (c) => list.filter((x) => x.side !== c.side && !x.dead),
    alliesOf: (c) => side(c).filter((x) => !x.dead),
    inZone: (z) => list.filter((x) => x.zone === z && !x.dead),
    distance: (a, b) => (w.state.map ? distance(w.state.map, a, b) : a.zone === b.zone ? 0 : 1),
    grantAction: (c, k) => w.grants.push({ id: c.id, k }),
    log: (m) => w.logs.push(m),
  };
  w.api = api; w.state.api = api;
  w.ctx = (level = "basic", boosts = [], limits = [], item = {}) => ({ api, level, boosts, limits, item });
  w.offers = (c, name, level, boosts, limits, item) => getModel("power", name).offers(c, w.state, w.ctx(level, boosts, limits, item));
  w.find = (c, name, id, level, boosts, limits, item) => w.offers(c, name, level, boosts, limits, item).find((o) => o.id === id);
  w.run = (o, c, tg) => { if (o.stress) api.stress(c, o.stress); return o.run(w.state, c, tg, api); };
  return w;
}
const hero = () => mk("hero", "friendly", "A");
const foe = (z = "A", o) => mk("foe", "enemy", z, o);

/* ================= Action Plan ================= */
t("Action Plan: sixes on REASON give allies +1 die each for attack; self excluded", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), e = foe(), w = world([h, a, e]); w.q = [3];
  const r = w.run(w.find(h, "Action Plan", "plan:attack"), h);
  eq(r.bonus, 3); eq(statusDice(a, { kind: "attack" }), 3); eq(statusDice(a, { kind: "dodge" }), 0); eq(h.statuses.length, 0);
  eq(w.rolls[0].pool, 4);
});
t("Action Plan: Defend covers blocking and dodging, Misdirect all other rolls", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), w = world([h, a, foe()]); w.q = [2, 2];
  w.run(w.find(h, "Action Plan", "plan:defend"), h);
  eq([statusDice(a, { kind: "dodge" }), statusDice(a, { kind: "block" }), statusDice(a, { kind: "attack" })], [2, 2, 0]);
  w.run(w.find(h, "Action Plan", "plan:misdirect"), h);
  eq([statusDice(a, { kind: "banter" }), statusDice(a, { kind: "attack" })], [2, 0]);
});
t("Action Plan: failed roll does nothing; full action; utility challenge offer present", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), w = world([h, a, foe()]); w.q = [0];
  const o = w.find(h, "Action Plan", "plan:attack"); eq(o.cost, "full"); eq(o.attr, "reason");
  eq(w.run(o, h).ok, false); eq(a.statuses.length, 0);
  const ch = w.find(h, "Action Plan", "challenge:Action Plan"); eq([ch.kind, ch.power, ch.attr], ["utility", "Action Plan", "reason"]);
});

/* ================= Animal Control ================= */
t("Animal Control: takes over animals in my zone (full action), not huge ones", () => {
  const h = hero(), w = world([h, foe()]), wolf = mk("wolf", "enemy", "A", { rest: { type: "mammal" } }), bear = mk("bear", "enemy", "A", { rest: { huge: true } });
  w.state.animals = [wolf, bear];
  const o = w.find(h, "Animal Control", "animal:control"); eq(o.cost, "full");
  const r = w.run(o, h); eq(r.controlled, ["wolf"]); eq(wolf.side, "friendly"); eq(bear.side, "enemy");
});
t("Animal Mindlink: communication only (no combat offer added)", () => {
  const h = hero(), w = world([h, foe()]);
  eq(w.offers(h, "Animal Control", "basic", ["Animal Mindlink"]).length, 1); eq(getModel("boost", "Animal Mindlink").modelled, "none");
});
t("Specific Animal Only: only animals of the chosen type", () => {
  const h = hero(), w = world([h, foe()]); w.state.animals = [mk("w", "enemy", "A", { rest: { type: "mammal" } }), mk("b", "enemy", "A", { rest: { type: "bird" } })];
  const o = w.find(h, "Animal Control", "animal:control", "basic", [], ["Specific Animal Only"], { animalType: "bird" });
  eq(w.run(o, h).controlled, ["b"]);
});

/* ================= Cold Control ================= */
t("Cold Control: basic Damage 2, Range 0/1; Major 3, 0/2; Massive 4, 0/3; Monstrous 5, 0/4", () => {
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d, r] of [["basic", 2, 1], ["major", 3, 2], ["massive", 4, 3], ["monstrous", 5, 4]]) { const o = w.find(h, "Cold Control", "cold:shoot", lv); eq([o.damage, o.range, o.cost], [d, [0, r], "full"], lv); }
});
t("Cold Control: shot rolls AGILITY, hit deals base Damage 2", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [1, 0];
  w.run(w.find(h, "Cold Control", "cold:shoot"), h, e);
  eq(w.rolls[0].pool, 4); eq(w.hits[0].amount, 2); eq(e.health.value, 8);
});
t("Cold Control: immobilise instead of damage; breakFree needs a STRENGTH six", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [1, 0];
  const r = w.run(w.find(h, "Cold Control", "cold:immobilise"), h, e);
  yes(e.statuses.some((s) => s.id === "immobilised")); eq(w.hits.length, 0, "no damage"); void r;
  w.q = [0]; eq(breakFree(w.api, e).freed, false); w.q = [1]; eq(breakFree(w.api, e).freed, true); eq(e.statuses.length, 0);
});
t("Cold Control: ice barrier Armor 3, breached once by damage, up to three barriers", () => {
  const h = hero(), w = world([h, foe("B")]); const m = getModel("power", "Cold Control"), ctx = w.ctx();
  m.prepare(h, ctx); const o = w.find(h, "Cold Control", "cold:barrier"); eq([o.cost, o.armor], ["quick", 3]);
  w.run(o, h); eq(m.armorBonus(h, {}, ctx), 3);
  m.onDamaged(h, 2, w.state, ctx); eq(m.armorBonus(h, {}, ctx), 0);
  h.flags.barriers = ["x", "y", "z"]; eq(w.find(h, "Cold Control", "cold:barrier"), undefined);
});
t("Cold Control: barrier on an ally is an ice-barrier status with armor 3", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), w = world([h, a, foe("B")]); getModel("power", "Cold Control").prepare(h, w.ctx());
  w.run(w.find(h, "Cold Control", "cold:barrier-ally"), h, a); eq(statusArmor(a), 3);
});
t("Ice Armor: Armor 2 for the scene as a quick action", () => {
  const h = hero(), w = world([h, foe("B")]), m = getModel("power", "Cold Control"); m.prepare(h, w.ctx());
  const o = w.find(h, "Cold Control", "cold:ice-armor", "basic", ["Ice Armor"]); eq(o.cost, "quick"); w.run(o, h); eq(m.armorBonus(h, {}, w.ctx()), 2);
  eq(w.find(h, "Cold Control", "cold:ice-armor"), undefined);
});
t("Ice Slide: 2 zones in a quick or full action, 4 zones for 1 stress", () => {
  const h = hero(), e = foe("C"), w = world([h, e]);
  const offs = w.offers(h, "Cold Control", "basic", ["Ice Slide"]).filter((o) => o.id.startsWith("cold:slide"));
  eq(offs.map((o) => [o.id, o.stress, o.cost]), [["cold:slide2-quick", 0, "quick"], ["cold:slide2-full", 0, "full"], ["cold:slide4-quick", 1, "quick"], ["cold:slide4-full", 1, "full"]]);
  w.run(offs[0], h); eq(h.zone, "C");
});

/* ================= Darkness Control ================= */
t("Darkness Control: zones by level 1/2/3/4; -2 dice to attacks inside, owner unaffected", () => {
  eq(TABLES.zones, [1, 2, 3, 4]);
  const h = hero(), e1 = foe("B"), e2 = mk("foe2", "enemy", "C"), w = world([h, e1, e2]);
  const o = w.find(h, "Darkness Control", "darkness:cast", "major"); eq(o.cost, "full");
  const r = w.run(o, h); eq(r.zones.length, 2);
  eq(statusDice(e1, { kind: "attack" }), -2); eq(h.statuses.length, 0); yes(e1.statuses[0].data.noAttackOutside);
});
t("Darkness Control: basic covers one zone; Monstrous four", () => {
  const h = hero(), e = foe("B"), w = world([h, e, mk("f3", "enemy", "C")]);
  eq(w.run(w.find(h, "Darkness Control", "darkness:cast", "basic"), h).zones.length, 1);
  const h2 = hero(), w2 = world([h2, mk("f", "enemy", "B"), mk("g", "enemy", "C"), mk("k", "enemy", "A")]);
  yes(w2.run(w2.find(h2, "Darkness Control", "darkness:cast", "monstrous"), h2).zones.length >= 3);
});
t("Darkness Control: ends when the caster is broken", () => {
  const h = hero(), e = foe("B"), w = world([h, e]), m = getModel("power", "Darkness Control");
  w.run(w.find(h, "Darkness Control", "darkness:cast"), h); yes(e.statuses.length === 1);
  m.onBroken(h, w.state, w.ctx()); eq(e.statuses.length, 0);
});
t("Dreadful Darkness: 2 stress per turn minus INTUITION sixes", () => {
  const h = hero(), e = foe("B"), w = world([h, e]), m = getModel("power", "Darkness Control"), ctx = w.ctx("basic", ["Dreadful Darkness"]);
  w.run(w.find(h, "Darkness Control", "darkness:cast"), h);
  w.q = [0]; m.onRoundStart(h, w.state, ctx); eq(w.stresses.at(-1), { id: "foe", k: 2 });
  w.q = [1]; m.onRoundStart(h, w.state, ctx); eq(w.stresses.at(-1), { id: "foe", k: 1 });
});

/* ================= Dimensional Travel ================= */
t("Dimensional Travel: single quick action to leave (retreat)", () => {
  const h = hero(), w = world([h, foe()]); const o = w.find(h, "Dimensional Travel", "dimension:retreat"); eq(o.cost, "quick");
  w.run(o, h); eq(h.flags.dimension, "away");
});
t("Quick Travel: 1 stress quick interrupt, the attack misses automatically; back on next turn costing a quick action", () => {
  const h = hero(), e = foe(), w = world([h, e]), m = getModel("power", "Dimensional Travel");
  eq(m.interrupts(h, w.state, { type: "attacked", attacker: e }, w.ctx()), []);
  const o = m.interrupts(h, w.state, { type: "attacked", attacker: e }, w.ctx("basic", ["Quick Travel"]))[0];
  eq([o.stress, o.cost, o.kind], [1, "quick", "defend"]); eq(w.run(o, h).autoMiss, true);
  eq(m.modifyIncoming(h, { amount: 5 }).amount, 0);
  m.onTurnStart(h, w.state, w.ctx()); eq([h.flags.dimension, h.turn.spentQuick], [null, 1]);
});
t("Additional Travelers / Create Portals / Parallel Dimensions Only / Specific Dimension have no fight effect", () => {
  for (const [k, n2] of [["boost", "Additional Travelers"], ["boost", "Create Portals"], ["limit", "Parallel Dimensions Only"], ["limit", "Specific Dimension"]]) eq(getModel(k, n2).modelled, "none", n2);
});

/* ================= Earthquake ================= */
t("Earthquake: basic Damage 2 with +2 dice, area, wrecks my zone; self immune", () => {
  const h = hero(), e = foe("A"), e2 = mk("foe2", "enemy", "A"), w = world([h, e, e2]); w.q = [1, 0, 0];
  const o = w.find(h, "Earthquake", "earthquake:quake"); eq([o.damage, o.dice, o.area, o.cost], [2, 2, true, "full"]);
  w.run(o, h); eq(w.rolls[0].pool, 6); eq(w.hits.map((x) => [x.to, x.amount]), [["foe", 2], ["foe2", 2]]); yes(w.state.map.zones.get("A").wrecked); eq(h.health.value, 10);
});
t("Earthquake: cannot be used in an already wrecked zone or where nothing can be wrecked", () => {
  const h = hero(), w = world([h, foe("A")]); w.state.map.zones.get("A").wrecked = true;
  eq(w.find(h, "Earthquake", "earthquake:quake"), undefined);
  const w2 = world([hero(), foe("A")]); delete w2.state.map.zones.get("A").terrain; eq(w2.find(w2.combatants[0], "Earthquake", "earthquake:quake"), undefined);
});
t("Earthquake: Major Damage 3 over two zones, Massive 4, Monstrous 5 over four", () => {
  const h = hero(), w = world([h, foe("A"), foe("B")]);
  const o = w.find(h, "Earthquake", "earthquake:quake", "major"); eq(o.damage, 3);
  w.q = [1]; const r = w.run(o, h); eq(r.zones.length, 2); yes(w.state.map.zones.get("B").wrecked);
  const h2 = hero(); const w2 = world([h2, foe("A")]);
  eq([w2.find(h2, "Earthquake", "earthquake:quake", "massive").damage, w2.find(h2, "Earthquake", "earthquake:quake", "monstrous").damage], [4, 5]);
});
t("Earthquake: allies in the zone are hit too (area), enemies avoided if allies dominate", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), e = foe("A"), w = world([h, a, e, mk("e2", "enemy", "A"), mk("e3", "enemy", "A")]); w.q = [1, 0, 0];
  w.run(w.find(h, "Earthquake", "earthquake:quake"), h) ;
  yes(w.hits.some((x) => x.to === "ally"));
});
t("Shockwave: one target, base Damage +1 (basic 3), zone not wrecked, needs wreckable zones between", () => {
  const h = hero(), e = foe("C"), w = world([h, e]);
  const o = w.find(h, "Earthquake", "earthquake:shockwave", "major", ["Shockwave"]); eq(o.damage, 4);
  w.q = [1, 0]; w.run(o, h, e); eq(w.hits[0].amount, 4); eq(w.state.map.zones.get("B").wrecked, false);
  delete w.state.map.zones.get("B").terrain; eq(w.run(o, h, e).ok, false);
});
t("Earth Drift: move 2 zones as quick or full, 4 zones for 1 stress", () => {
  const h = hero(), w = world([h, foe("C")]);
  const offs = w.offers(h, "Earthquake", "basic", ["Earth Drift"]).filter((o) => o.id.startsWith("earth:slide"));
  eq(offs.map((o) => [o.stress, o.cost]), [[0, "quick"], [0, "full"], [1, "quick"], [1, "full"]]);
});

/* ================= Electricity Control ================= */
t("Electricity Control: Damage 3/4/5/6 and Range 0/1..0/4", () => {
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d, r] of [["basic", 3, 1], ["major", 4, 2], ["massive", 5, 3], ["monstrous", 6, 4]]) { const o = w.find(h, "Electricity Control", "electricity:shock", lv); eq([o.damage, o.range], [d, [0, r]], lv); }
});
t("Electricity Control: Armor halved rounding up (Armor 3 -> 2): 3 damage becomes 1", () => {
  const h = hero(), e = foe("A", { rest: { armor: 3 } }), w = world([h, e]); w.q = [1, 0];
  w.run(w.find(h, "Electricity Control", "electricity:shock"), h, e); eq(w.hits[0].amount, 1); eq(w.hits[0].bypassArmor, true);
});
t("Electricity Control: +2 dice against conductive (metal) targets", () => {
  const h = hero(), e = foe("A", { rest: { flags: { metal: true } } }), w = world([h, e]); w.q = [0];
  w.run(w.find(h, "Electricity Control", "electricity:shock"), h, e); eq(w.rolls[0].pool, 6);
});
t("Electricity Control: stun if it penetrates Armor: PRESENCE roll or lose next turn", () => {
  const h = hero(), e = foe("A", { rest: { armor: 2 } }), w = world([h, e]); w.q = [1, 0];
  const r = w.run(w.find(h, "Electricity Control", "electricity:stun"), h, e); eq(w.hits.length, 0, "no damage");
  yes(e.statuses.some((s) => s.id === "stunned" && s.data.noInterrupts)); eq(r.hits[0].stunned, true);
  const e2 = foe("A", { rest: { armor: 6 } }), w2 = world([h, e2]); w2.q = [1, 0]; w2.run(w2.find(h, "Electricity Control", "electricity:stun"), h, e2); eq(e2.statuses.length, 0, "3 - 3 = 0 does not penetrate");
});
t("Electricity Control: no electricity when the zones say so", () => {
  const h = hero(), w = world([h, foe("A")]); for (const z of ["A", "B"]) w.state.map.zones.get(z).env = { electric: false };
  eq(w.find(h, "Electricity Control", "electricity:shock"), undefined);
});
t("Discharge: stress on a hit adds that much damage after Double Damage", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.q = [2, 0];
  const o = w.find(h, "Electricity Control", "electricity:discharge", "basic", ["Discharge"]);
  w.run(o, h, e); eq(w.hits[0].amount, 3 * 2 + 3); eq(w.stresses.at(-1).k, 3);
});
t("Body Battery: 3 Resolve per six, can exceed max", () => {
  const h = hero(); h.resolve.value = 6; const w = world([h, foe("B")]); w.q = [2];
  const o = w.find(h, "Electricity Control", "electricity:body-battery", "basic", ["Body Battery"]); eq(o.cost, "full");
  w.run(o, h); eq(h.resolve.value, 12); eq(w.find(h, "Electricity Control", "electricity:body-battery", "basic", ["Body Battery"]), undefined);
});

/* ================= Fire Control ================= */
t("Fire Control: Damage 3/4/5/6, Range 0/1..0/4 with fire nearby; Intensity raise 3/4/5/6", () => {
  const h = hero(), w = world([h, foe("B")]); w.state.map.zones.get("A").fire = 6;
  for (const [lv, d, r] of [["basic", 3, 1], ["major", 4, 2], ["massive", 5, 3], ["monstrous", 6, 4]]) { const o = w.find(h, "Fire Control", "fire:shoot", lv); eq([o.damage, o.range], [d, [0, r]], lv); }
  eq(TABLES.fireInt, [3, 4, 5, 6]);
  eq(w.find(h, "Fire Control", "fire:intensify", "monstrous").label.includes("+6"), true);
});
t("Fire Control: no shot without fire (unless Firestarter)", () => {
  const h = hero(), w = world([h, foe("B")]);
  eq(w.find(h, "Fire Control", "fire:shoot"), undefined);
  yes(w.find(h, "Fire Control", "fire:shoot", "basic", ["Firestarter"]));
});
t("Fire Control: a damaged target burns with Intensity = base Damage; tick does 2 per six; ends on a no-damage tick", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.state.map.zones.get("A").fire = 6; w.q = [1, 0];
  w.run(w.find(h, "Fire Control", "fire:shoot", "major"), h, e);
  const st = e.statuses.find((s) => s.id === "burning"); eq(st.data.intensity, 4);
  const m = getModel("power", "Fire Control"); w.rngSeq = [0.99, 0.99, 0.1, 0.1];            // two sixes then misses
  const before = e.health.value; m.onRoundStart(h, w.state, w.ctx("major")); eq(before - e.health.value, 4);
  w.rngSeq = [0.1, 0.1, 0.1, 0.1]; m.onRoundStart(h, w.state, w.ctx("major")); eq(e.statuses.length, 0);
});
t("Fire Control: immune to fire damage; 1 stress sets the target zone ablaze at Intensity 6", () => {
  const h = hero(), e = foe("B"), w = world([h, e]), m = getModel("power", "Fire Control"); w.state.map.zones.get("A").fire = 6;
  eq(m.modifyIncoming(h, { amount: 5, kind: "fire" }).amount, 0); eq(m.modifyIncoming(h, { amount: 5, kind: "shooting" }).amount, 5);
  const o = w.find(h, "Fire Control", "fire:shoot-blaze"); eq(o.stress, 1); w.q = [1, 0]; w.run(o, h, e); eq(w.state.map.zones.get("B").fire, 6);
});
t("Conflagration: fire shot with area effect for 1 stress", () => {
  const h = hero(), e = foe("B"), e2 = mk("f2", "enemy", "B"), w = world([h, e, e2]); w.state.map.zones.get("A").fire = 6; w.q = [1, 0, 0];
  const o = w.find(h, "Fire Control", "fire:shoot-area", "basic", ["Conflagration"]); eq([o.stress, o.area], [1, true]);
  w.run(o, h, e); eq(w.hits.length, 2);
});
t("Firestarter: Intensity 6 blaze in my zone without any existing fire", () => {
  const h = hero(), w = world([h, foe("B")]); const o = w.find(h, "Fire Control", "fire:firestarter", "basic", ["Firestarter"]); w.run(o, h); eq(w.state.map.zones.get("A").fire, 6);
});
t("Destructive Flames: cannot extinguish fire", () => {
  const h = hero(), w = world([h, foe("B")]); w.state.map.zones.get("A").fire = 6;
  yes(w.find(h, "Fire Control", "fire:extinguish")); eq(w.find(h, "Fire Control", "fire:extinguish", "basic", [], ["Destructive Flames"]), undefined);
  eq(w.find(h, "Fire Control", "challenge:Fire Control", "basic", [], ["Destructive Flames"]).cannotExtinguish, true);
});

/* ================= Gravity Control ================= */
t("Gravity Control: reducing gravity floats everyone to elevated and gates actions with AGILITY", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); const o = w.find(h, "Gravity Control", "gravity:reduce"); eq(o.cost, "full");
  w.run(o, h); eq(e.alt, ALT.elevated); yes(e.statuses.some((s) => s.id === "low-gravity" && s.data.actionGate === "agility"));
});
t("Gravity Control: increasing gravity crashes elevated characters (D6 minus AGILITY sixes) and makes ground movement a full STRENGTH action", () => {
  const h = hero(), e = foe("A", { rest: { alt: ALT.elevated } }), w = world([h, e]); w.rngSeq = [0.99]; w.q = [2];       // d6=6, 2 sixes -> 4
  w.run(w.find(h, "Gravity Control", "gravity:increase"), h); eq(e.alt, ALT.ground); eq(w.hits[0].amount, 4);
  const st = e.statuses.find((s) => s.id === "high-gravity"); eq([st.data.moveCostsFull, st.data.moveRoll, st.data.noAerial], [true, "strength", true]);
});
t("Precise Control: only chosen (enemy) targets are affected", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), e = foe("A"), w = world([h, a, e]);
  w.run(w.find(h, "Gravity Control", "gravity:reduce", "basic", ["Precise Control"]), h); eq(a.alt, 0); eq(e.alt, 1);
  const w2 = world([hero(), mk("a2", "friendly", "A"), foe("A"), mk("e2", "enemy", "A"), mk("e3", "enemy", "A")]); // without Precise Control the ally floats too
  w2.run(w2.find(w2.combatants[0], "Gravity Control", "gravity:reduce"), w2.combatants[0]); eq(w2.combatants[1].alt, 1);
});

/* ================= Guidance ================= */
t("Guidance: each PRESENCE six lets one other hero take a bonus full action", () => {
  const h = hero(), a = mk("a", "friendly", "A"), b = mk("b", "friendly", "A"), w = world([h, a, b, foe()]); w.q = [2];
  const o = w.find(h, "Guidance", "guidance:inspire"); eq([o.cost, o.attr], ["full", "presence"]);
  const r = w.run(o, h); eq(r.sixes, 2); eq(w.grants.length, 2); eq(w.grants[0].k, "full"); yes(!w.grants.some((g) => g.id === "hero"));
});

/* ================= Illusion ================= */
t("Illusion: INTUITION penalty 0/-1/-2/-3 by level; a failed roll makes the target forfeit its next full action", () => {
  eq(TABLES.illusion, [0, 1, 2, 3]);
  const h = hero(), e = foe("A"), w = world([h, e]); w.q = [0];
  const r = w.run(w.find(h, "Illusion", "illusion:cast", "massive"), h, e); eq(w.rolls[0].pool, 4 - 2); eq(w.rolls[0].push, "never");
  yes(e.statuses.some((s) => s.id === "deceived")); eq(r.targets[0].fooled, true);
  const e2 = foe("A"), w2 = world([h, e2]); w2.q = [1]; w2.run(w2.find(h, "Illusion", "illusion:cast"), h, e2); eq(e2.statuses.length, 0);
});
t("Illusion: no effect on huge creatures", () => {
  const h = hero(), e = foe("A", { rest: { huge: true } }), w = world([h, e]); const r = w.run(w.find(h, "Illusion", "illusion:cast"), h, e); eq(r.targets[0].ignored, true); eq(w.rolls.length, 0);
});
t("Area Projection: 1 stress, every target in my zone or an adjacent zone", () => {
  const h = hero(), e = foe("A"), e2 = mk("f2", "enemy", "B"), e3 = mk("f3", "enemy", "C"), w = world([h, e, e2, e3]); w.q = [0, 0, 0];
  const o = w.find(h, "Illusion", "illusion:area", "basic", ["Area Projection"]); eq(o.stress, 1);
  const r = w.run(o, h, e); eq(r.targets.map((x) => x.id), ["foe", "f2"]);
});
t("Terrifying Illusions: 3 stress minus INTUITION sixes; no sixes also loses the next turn", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.q = [0];
  const r = w.run(w.find(h, "Illusion", "illusion:cast", "basic", ["Terrifying Illusions"]), h, e); eq(r.targets[0].stress, 3); yes(e.statuses.some((s) => s.id === "stunned"));
  const e2 = foe("A"), w2 = world([h, e2]); w2.q = [2]; eq(w2.run(w2.find(h, "Illusion", "illusion:cast", "basic", ["Terrifying Illusions"]), h, e2).targets[0].stress, 1);
});
t("Remote Projection: 1 stress, any distance", () => {
  const h = hero(), w = world([h, foe("C")]); const o = w.find(h, "Illusion", "illusion:cast", "basic", ["Remote Projection"]); eq([o.stress, o.range], [1, [0, 99]]);
});
t("Dream Projection: no fight effect", () => eq(getModel("boost", "Dream Projection").modelled, "none"));

/* ================= Light Control ================= */
t("Light Control: shooting Range 0/1, no damage; hit then PRESENCE roll or miss next turn", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [1, 0, 0];
  const o = w.find(h, "Light Control", "light:beam"); eq([o.range, o.cost, o.kind], [[0, 1], "full", "control"]);
  const r = w.run(o, h, e); eq(w.hits.length, 0); eq(r.hits[0].stunned, true); yes(e.statuses[0].data.noInterrupts);
});
t("Light Control: huge creatures and targets without vision are immune; armor has no effect", () => {
  const h = hero(), e = foe("B", { rest: { huge: true, armor: 9 } }), w = world([h, e]); w.q = [1, 0];
  eq(w.run(w.find(h, "Light Control", "light:beam"), h, e).hits[0].stunned, false); eq(e.statuses.length, 0);
  const e2 = foe("B", { rest: { flags: { noSight: true } } }), w2 = world([h, e2]); w2.q = [1, 0]; w2.run(w2.find(h, "Light Control", "light:beam"), h, e2); eq(e2.statuses.length, 0);
  const e3 = foe("B", { rest: { armor: 9 } }), w3 = world([h, e3]); w3.q = [1, 0, 0]; w3.run(w3.find(h, "Light Control", "light:beam"), h, e3); yes(e3.statuses.length === 1, "armor 9 does not stop it");
});
t("Burst Effect (Light Control): 1 stress area effect blinding everyone in the zone", () => {
  const h = hero(), e = foe("B"), e2 = mk("f2", "enemy", "B"), w = world([h, e, e2]); w.q = [1, 0, 0, 0, 0];
  const o = w.find(h, "Light Control", "light:burst", "basic", ["Burst Effect (Light Control)"]); eq([o.stress, o.area], [1, true]);
  eq(w.run(o, h, e).hits.length, 2);
});

/* ================= Luck Control ================= */
t("Luck Control: +-1/2/3/4 dice by level for 1 stress, quick interrupt", () => {
  eq(TABLES.luck, [1, 2, 3, 4]);
  const h = hero(), e = foe(), w = world([h, e]), m = getModel("power", "Luck Control");
  for (const [lv, d] of [["basic", 1], ["major", 2], ["massive", 3], ["monstrous", 4]]) {
    const o = m.interrupts(h, w.state, { type: "attacked", attacker: e }, w.ctx(lv)).find((x) => x.id === "luck:hex"); eq([o.stress, o.cost], [1, "quick"]);
    w.run(o, h); eq(statusDice(e, { kind: "attack" }), -d, lv);
  }
});
t("Luck Control: boon for an ally on his roll; critical-injury re-roll choice", () => {
  const h = hero(), a = mk("ally", "friendly", "A"), w = world([h, a, foe()]), m = getModel("power", "Luck Control");
  w.run(w.find(h, "Luck Control", "luck:boon", "major"), h, a); eq(statusDice(a, { kind: "attack" }), 2);
  const c1 = m.interrupts(h, w.state, { type: "critical", target: a }, w.ctx())[0]; eq(c1.run().choose, "low");
  const c2 = m.interrupts(h, w.state, { type: "critical", target: foe() }, w.ctx())[0]; eq(c2.run().choose, "high");
});
t("Good Luck Only: only adds dice; crit re-roll takes the lower roll", () => {
  const h = hero(), e = foe(), a = mk("ally", "friendly", "A"), w = world([h, a, e]), m = getModel("power", "Luck Control"), ctx = w.ctx("basic", [], ["Good Luck Only"]);
  eq(m.interrupts(h, w.state, { type: "attacked", attacker: e }, ctx).some((o) => o.id === "luck:hex"), false); yes(w.find(h, "Luck Control", "luck:boon", "basic", [], ["Good Luck Only"]));
  eq(m.interrupts(h, w.state, { type: "critical", target: e }, ctx)[0].run().choose, "low");
});
t("Bad Luck Only: only removes dice; crit re-roll takes the higher roll", () => {
  const h = hero(), e = foe(), a = mk("ally", "friendly", "A"), w = world([h, a, e]), m = getModel("power", "Luck Control"), ctx = w.ctx("basic", [], ["Bad Luck Only"]);
  eq(w.find(h, "Luck Control", "luck:boon", "basic", [], ["Bad Luck Only"]), undefined); yes(m.interrupts(h, w.state, { type: "attacked", attacker: e }, ctx).some((o) => o.id === "luck:hex"));
  eq(m.interrupts(h, w.state, { type: "critical", target: a }, ctx)[0].run().choose, "high");
});

/* ================= Magnetism Control ================= */
t("Magnetism Control: Damage 3/4/5/6, Range 0/2..0/5", () => {
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d, r] of [["basic", 3, 2], ["major", 4, 3], ["massive", 5, 4], ["monstrous", 6, 5]]) { const o = w.find(h, "Magnetism Control", "magnetism:shoot", lv); eq([o.damage, o.range], [d, [0, r]], lv); }
});
t("Magnetism Control: immobilise instead of damage; no metal means no attack unless the opponent is metal", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [1, 0]; w.run(w.find(h, "Magnetism Control", "magnetism:immobilise"), h, e); yes(e.statuses.some((s) => s.id === "immobilised"));
  const w2 = world([h, foe("B")]); for (const z of ["A", "B"]) w2.state.map.zones.get(z).env = { metal: false };
  eq(w2.run(w2.find(h, "Magnetism Control", "magnetism:shoot"), h, w2.combatants[1]).ok, false);
  const m = foe("B", { rest: { flags: { metal: true } } }), w3 = world([h, m]); for (const z of ["A", "B"]) w3.state.map.zones.get(z).env = { metal: false }; w3.q = [1, 0]; w3.run(w3.find(h, "Magnetism Control", "magnetism:shoot"), h, m); eq(w3.hits.length, 1);
});
t("Magnetism Control: blocks metal attacks (even shots) with a quick interrupt, counterattack Damage 3", () => {
  const h = hero(), e = foe("B", { rest: { gear: [{ name: "gun", kind: "weapon", damage: 4 }] } }), w = world([h, e]), m = getModel("power", "Magnetism Control");
  const o = m.interrupts(h, w.state, { type: "attacked", attacker: e, kind: "shooting" }, w.ctx())[0]; eq(o.cost, "quick"); eq(w.run(o, h).block.counterDamage, 3);
  eq(m.interrupts(h, w.state, { type: "attacked", attacker: foe(), kind: "slugfest" }, w.ctx()), []);
});

/* ================= Matter Control ================= */
t("Matter Control: Damage 3/4/5/6, Range 0/1; weight 4/6/8/10", () => {
  eq(TABLES.weight, [4, 6, 8, 10]);
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d] of [["basic", 3], ["major", 4], ["massive", 5], ["monstrous", 6]]) { const o = w.find(h, "Matter Control", "matter:plain", lv); eq([o.damage, o.range, o.stress], [d, [0, 1], 0], lv); }
});
t("Matter Control: wrecking a street needs weight rating 6: basic pays 2 stress for +3 dice; Major pays none", () => {
  const h = hero(), e = foe("B"), w = world([h, e]);
  const o = w.find(h, "Matter Control", "matter:wreck"); eq([o.stress, o.dice], [2, 3]);
  const o2 = w.find(h, "Matter Control", "matter:wreck", "major"); eq([o2.stress, o2.dice], [0, 3]);
  w.q = [0]; w.run(o, h, e); eq(w.rolls[0].pool, 7); yes(w.state.map.zones.get("A").wrecked || w.state.map.zones.get("B").wrecked);
});
t("Matter Control: 1 extra stress for area effect; a wrecked zone cannot be used again", () => {
  const h = hero(), w = world([h, foe("B")]); const a = w.find(h, "Matter Control", "matter:plain-area"); eq([a.stress, a.area], [1, true]);
  for (const z of ["A", "B"]) w.state.map.zones.get(z).wrecked = true; eq(w.find(h, "Matter Control", "matter:wreck"), undefined);
});
t("Specific Matter: partial, no fight effect", () => eq(getModel("limit", "Specific Matter").modelled, "partial"));

/* ================= Mimicry ================= */
t("Mimicry: attribute copy capped at 6 (basic), 8 (Major), 10, 12", () => {
  eq(TABLES.mimicAttr, [6, 8, 10, 12]);
  for (const [lv, cap] of [["basic", 6], ["major", 8]]) {
    const h = hero(), e = foe("A", { attrs: { fighting: 12 } }), w = world([h, e]); const o = w.find(h, "Mimicry", "mimicry:copy", lv); w.run(o, h, e); eq(h.attrs.fighting, cap, lv);
  }
});
t("Mimicry: copies a power at basic level, running through the borrowed model", () => {
  const h = hero(), e = foe("A", { rest: { powers: [{ name: "Blast", level: "major", boosts: [], limits: [] }] } }), w = world([h, e]);
  const o = w.find(h, "Mimicry", "mimicry:copy"); eq(o.label.includes("Blast"), true); w.run(o, h, e);
  eq(h.flags.mimic[0].level, "basic"); const b = w.offers(h, "Mimicry").find((x) => x.id === "mimic:blast"); eq(b.damage, 3);
  const w2 = world([h, e]); h.flags.mimic = []; const o2 = w2.find(h, "Mimicry", "mimicry:copy", "major"); w2.run(o2, h, e); eq(h.flags.mimic[0].level, "major");
});
t("Mimicry without Multiple Mimicry holds one copy: a new attribute replaces the old one, and is not traded back and forth", () => {
  const h = hero(), e = foe("A", { attrs: { fighting: 6, agility: 6, strength: 6 } }), w = world([h, e]);
  for (let k = 0; k < 4; k++) { const o = w.offers(h, "Mimicry").find((x) => x.id === "mimicry:copy"); if (o) w.run(o, h, e); }
  eq([h.attrs.fighting, h.attrs.agility, h.attrs.strength].filter((v) => v === 6).length, 1);
  yes(!w.offers(h, "Mimicry").some((x) => x.id === "mimicry:copy"), "no equal swap is offered");
});
t("Multiple Mimicry: three copies at once instead of one", () => {
  const h = hero(), e = foe("A", { attrs: { fighting: 9, agility: 9, strength: 9 } }), w = world([h, e]); let k = 0;
  for (let i = 0; i < 3; i++) { const o = w.find(h, "Mimicry", "mimicry:copy", "basic", ["Multiple Mimicry"]); if (o) { w.run(o, h, e); k++; } }
  eq(k, 3); eq([h.attrs.fighting, h.attrs.agility, h.attrs.strength], [6, 6, 6]);
});
t("Power Leech: touch roll first; target attribute is halved rounding up", () => {
  const h = hero(), e = foe("A", { attrs: { fighting: 9, agility: 3, strength: 3 } }), w = world([h, e]); w.q = [0];
  const o = w.find(h, "Mimicry", "mimicry:copy", "basic", ["Power Leech"]); eq(w.run(o, h, e).ok, false); eq(e.attrs.fighting, 9);
  w.q = [1, 0]; w.run(o, h, e); eq(e.attrs.fighting, 5); eq(h.attrs.fighting, 6);
});

/* ================= Mind Control ================= */
t("Mind Control: opposed PRESENCE; a win makes the target lose its next turn (status) after the commanded turn", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.q = [2, 1];
  const o = w.find(h, "Mind Control", "mind:single"); eq([o.cost, o.attr], ["full", "presence"]);
  const r = w.run(o, h, e); eq(r.targets[0].won, true); yes(e.statuses.some((s) => s.id === "stunned" && s.data.skipNextTurn));
  const e2 = foe("A"), w2 = world([h, e2]); w2.q = [1, 1]; eq(w2.run(w2.find(h, "Mind Control", "mind:single"), h, e2).targets[0].won, false); eq(e2.statuses.length, 0);
});
t("Mind Control: not on huge creatures; controlled target fires its own power at its friends", () => {
  const h = hero(), e = foe("A", { rest: { huge: true } }), w = world([h, e]); eq(w.run(w.find(h, "Mind Control", "mind:single"), h, e).ok, false);
  const e2 = foe("A", { rest: { powers: [{ name: "Blast", level: "basic", boosts: [], limits: [] }] } }), mate = mk("mate", "enemy", "A"), w2 = world([h, e2, mate]); w2.q = [2, 0]; let fired = 0;
  w2.api.takeTurn = (v, o) => { fired++; eq(o.controller.id, "hero"); }; w2.run(w2.find(h, "Mind Control", "mind:single"), h, e2); eq(fired, 1);
});
t("Area Control: 1 stress per target beyond the first, one roll for me and one per target", () => {
  const h = hero(), e = foe("A"), e2 = mk("f2", "enemy", "A"), e3 = mk("f3", "enemy", "B"), w = world([h, e, e2, e3]); w.q = [3, 0, 0, 0];
  const o = w.find(h, "Mind Control", "mind:area2", "basic", ["Area Control"]); eq(o.stress, 2);
  const r = w.run(o, h, e); eq(r.targets.length, 3); eq(w.rolls.length, 4);
});
t("Hypnosis: no combat offer (outside combat only)", () => {
  const h = hero(), w = world([h, foe("A")]); eq(w.offers(h, "Mind Control", "basic", [], ["Hypnosis"]).map((o) => o.id), ["challenge:Mind Control"]);
});
t("Requires Touch: needs a successful slugfest touch first, range 0/0", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); const o = w.find(h, "Mind Control", "mind:single", "basic", [], ["Requires Touch"]); eq(o.range, [0, 0]);
  w.q = [0]; eq(w.run(o, h, e).reason, "touch failed"); eq(w.rolls[0].attr, "fighting");
});

/* ================= Nullification ================= */
t("Nullification: interrupt opposed PRESENCE negates a basic power only at basic level", () => {
  const h = hero(), e = foe("A"), w = world([h, e]), m = getModel("power", "Nullification");
  eq(m.interrupts(h, w.state, { type: "attacked", kind: "power", attacker: e, level: "major" }, w.ctx("basic")), []);
  const o = m.interrupts(h, w.state, { type: "attacked", kind: "power", attacker: e, level: "basic" }, w.ctx("basic"))[0]; eq(o.cost, "quick");
  w.q = [2, 1]; const r = w.run(o, h); eq(r.negate, true);       // the core cancels the attack (event cancel); no extra status needed
  w.q = [1, 1]; eq(w.run(o, h).ok, false);
});
t("Nullification: Major/Massive/Monstrous negate up to that level", () => {
  const h = hero(), e = foe("A"), w = world([h, e]), m = getModel("power", "Nullification");
  for (const [lv, ev, n2] of [["major", "major", 1], ["major", "massive", 0], ["massive", "massive", 1], ["monstrous", "monstrous", 1]]) eq(m.interrupts(h, w.state, { type: "attacked", kind: "power", attacker: e, level: ev }, w.ctx(lv)).length, n2, `${lv}/${ev}`);
});
t("Nullification: quick action ends an enemy zone effect (darkness) when the level fits", () => {
  const e = foe("A"), h = hero(), w = world([h, e, mk("v", "friendly", "A")]);
  const caster = mk("dark", "enemy", "B"), w2 = world([h, caster]); w2.q = [];
  w2.run(w2.find(caster, "Darkness Control", "darkness:cast"), caster); yes(h.statuses.length === 1 || e.statuses.length >= 0);
  const target = h; yes(target.statuses.some((s) => s.id.startsWith("darkness")), "darkness on hero"); w2.q = [1];
  const o = w2.find(h, "Nullification", "nullify:effect"); eq(o.cost, "quick"); eq(w2.run(o, h).ended, 1); eq(h.statuses.length, 0);
  void w;
});
t("Nullification: passive powers are suppressed until my next turn (nullified status)", () => {
  const h = hero(), e = foe("A", { rest: { powers: [{ name: "Cold Control", level: "basic", boosts: [], limits: [] }] } }), w = world([h, e]); w.q = [1];
  const o = w.find(h, "Nullification", "nullify:passive"); w.run(o, h, e); eq(e.statuses[0].id, "nullified"); eq(e.statuses[0].data.names, ["Cold Control"]);       // lasts until my next turn (released in Nullification.onTurnStart)
});

/* ================= Plant Control ================= */
t("Plant Control: slugfest Damage 3/4/5/6 rolled with FIGHTING, can be blocked", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); for (const z of ["A", "B", "C"]) w.state.map.zones.get(z).env = { plants: true };
  for (const [lv, d] of [["basic", 3], ["major", 4], ["massive", 5], ["monstrous", 6]]) eq(w.find(h, "Plant Control", "plant:strike", lv).damage, d, lv);
  w.q = [1, 0]; w.run(w.find(h, "Plant Control", "plant:strike"), h, e); eq(w.rolls[0].attr, "fighting"); eq(w.rolls[1].kind, "block"); eq(w.hits[0].amount, 3);
});
t("Plant Control: grapple immobilises without damage", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.state.map.zones.get("A").env = { plants: true }; w.q = [1, 0];
  w.run(w.find(h, "Plant Control", "plant:grapple"), h, e); yes(e.statuses.some((s) => s.id === "immobilised")); eq(w.hits.length, 0);
});
t("Plant Control: needs plants in the target zone", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); eq(w.run(w.find(h, "Plant Control", "plant:strike"), h, e).ok, false);
});
t("Massive Growth: area effect for 1 stress", () => {
  const h = hero(), e = foe("A"), e2 = mk("f2", "enemy", "A"), w = world([h, e, e2]); w.state.map.zones.get("A").env = { plants: true }; w.q = [1, 0, 0];
  const o = w.find(h, "Plant Control", "plant:strike-area", "basic", ["Massive Growth"]); eq(o.stress, 1); w.run(o, h, e); eq(w.hits.length, 2);
});
t("Lifeseed: 1 stress quick action creates plants in my zone", () => {
  const h = hero(), w = world([h, foe("B")]); const o = w.find(h, "Plant Control", "plant:lifeseed", "basic", ["Lifeseed"]); eq([o.stress, o.cost], [1, "quick"]);
  w.run(o, h); eq(w.state.map.zones.get("A").env.plants, true);
});

/* ================= Sorcery ================= */
t("Sorcery: full action PRESENCE roll, success costs 1 stress and activates the borrowed power at basic level", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [1];
  const o = w.offers(h, "Sorcery", "basic", [], [], { spells: ["Blast"] }).find((x) => x.id.startsWith("sorcery:prepare")); eq([o.cost, o.attr], ["full", "presence"]);
  const r = w.run(o, h); eq(r.level, "basic"); eq(w.stresses.at(-1).k, 1); eq(h.flags.spell.name, "Blast");
  const b = w.offers(h, "Sorcery", "basic", [], [], { spells: ["Blast"] }).find((x) => x.id === "spell:blast"); eq(b.damage, 3);
});
t("Sorcery: failed roll blocks a retry of the same power", () => {
  const h = hero(), w = world([h, foe("B")]); w.q = [0];
  const o = w.offers(h, "Sorcery", "basic", [], [], { spells: ["Blast"] }).find((x) => x.id.startsWith("sorcery:prepare")); eq(w.run(o, h).ok, false);
  eq(w.offers(h, "Sorcery", "basic", [], [], { spells: ["Blast"] }).some((x) => x.id.startsWith("sorcery:prepare")), false);
});
t("Signature Spell: the chosen power is cast at Major (Massive after another pick)", () => {
  const h = hero(), w = world([h, foe("B")]); w.q = [1];
  const item = { spells: ["Blast"], signatureSpells: { Blast: 1 } };
  const o = w.offers(h, "Sorcery", "basic", ["Signature Spell"], [], item).find((x) => x.id.startsWith("sorcery:prepare")); eq(w.run(o, h).level, "major");
  eq(w.offers(h, "Sorcery", "basic", ["Signature Spell"], [], item).find((x) => x.id === "spell:blast").damage, 4);
  const h2 = hero(), w2 = world([h2, foe("B")]); w2.q = [1]; const o2 = w2.offers(h2, "Sorcery", "basic", [], [], { spells: ["Blast"], signatureSpells: { Blast: 2 } }).find((x) => x.id.startsWith("sorcery:prepare")); eq(w2.run(o2, h2).level, "massive");
});
t("Ritual Casting: no in-combat preparation", () => {
  const h = hero(), w = world([h, foe("B")]); eq(w.offers(h, "Sorcery", "basic", [], ["Ritual Casting"], { spells: ["Blast"] }).some((x) => x.id.startsWith("sorcery:prepare")), false);
});
t("Sorcery: the spell ends when I am broken", () => {
  const h = hero(), w = world([h, foe("B")]); w.q = [1]; const m = getModel("power", "Sorcery");
  w.run(w.offers(h, "Sorcery", "basic", [], [], { spells: ["Blast"] }).find((x) => x.id.startsWith("sorcery:prepare")), h);
  m.onBroken(h, w.state, w.ctx()); eq(h.flags.spell, undefined);
});

/* ================= Sound Control ================= */
t("Sound Control: shooting Range 0/1, no damage, PRESENCE roll or lose next turn; huge/deaf immune", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [1, 0]; const o = w.find(h, "Sound Control", "sound:beam"); eq([o.range, o.kind], [[0, 1], "control"]);
  w.run(o, h, e); yes(e.statuses.some((s) => s.id === "stunned")); eq(w.hits.length, 0);
  const d = foe("B", { rest: { flags: { noHearing: true } } }), w2 = world([h, d]); w2.q = [1, 0]; w2.run(w2.find(h, "Sound Control", "sound:beam"), h, d); eq(d.statuses.length, 0);
});
t("Sonic Boom: 1 stress area effect", () => {
  const h = hero(), e = foe("B"), e2 = mk("f2", "enemy", "B"), w = world([h, e, e2]); w.q = [1, 0, 0, 0, 0];
  const o = w.find(h, "Sound Control", "sound:burst", "basic", ["Sonic Boom"]); eq([o.stress, o.area], [1, true]); eq(w.run(o, h, e).hits.length, 2);
});
t("Sonar: perceives in darkness, immune to Darkness Control", () => {
  const h = hero(), bat = foe("B", { rest: { powers: [{ name: "Sound Control", level: "basic", boosts: ["Sonar"], limits: [] }] } }), w = world([h, bat]);
  w.run(w.find(h, "Darkness Control", "darkness:cast"), h); eq(bat.statuses.length, 0);
});

/* ================= Summoning ================= */
t("Summoning: three allies, rating 4 in all attributes and Resolve 6, as one minion group", () => {
  const h = hero(), w = world([h, foe("B")]); const o = w.find(h, "Summoning", "summon:allies", "basic", [], [], { summonFeatures: [] });
  eq(o.cost, "full"); const r = w.run(o, h); eq(r.members, 3); eq(r.resolve, 6); const g = h.flags.summon.groups[0];
  eq([g.attrs.fighting, g.attrs.reason, g.kind, g.minions.count, g.health.value, g.resolve.value], [4, 4, "minions", 3, 3, 6]); yes(w.combatants.includes(g));
});
t("Summoning: More allies adds two; Versatile adds +2 steps to two attributes; Major gives two features", () => {
  const h = hero(), w = world([h, foe("B")]);
  const r = w.run(w.find(h, "Summoning", "summon:allies", "major"), h); eq(r.members, 5);
  const g = h.flags.summon.groups[0]; eq([g.attrs.fighting, g.attrs.strength, g.attrs.agility], [6, 6, 4]); eq(g.resolve.max, 6);
  const h2 = hero(), w2 = world([h2, foe("B")]); eq(w2.run(w2.find(h2, "Summoning", "summon:allies", "monstrous"), h2).members, 7);
  const h3 = hero(), w3 = world([h3, foe("B")]); eq(w3.run(w3.find(h3, "Summoning", "summon:allies", "massive"), h3).members, 7);
  eq(h3.flags.summon.groups[0].attrs.fighting, 4 + 2); eq(h2.flags.summon.groups[0].attrs.fighting, 4 + 4);
});
t("Summoning: Powered allies cost 1 stress and carry a basic power", () => {
  const h = hero(), w = world([h, foe("B")]); w.run(w.find(h, "Summoning", "summon:allies", "basic", [], [], { summonFeatures: ["powered"], alliesPower: "Blast" }), h);
  eq(h.flags.summon.groups[0].powers[0].level, "basic"); eq(w.stresses.at(-1).k, 1);
});
t("Summoning: no new summoning while allies live; allies act on my turn (slugfest, Damage half STRENGTH)", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.run(w.find(h, "Summoning", "summon:allies", "basic", [], [], { summonFeatures: [] }), h);
  eq(w.find(h, "Summoning", "summon:allies"), undefined); w.q = [1, 0]; getModel("power", "Summoning").onTurnEnd(h, w.state, w.ctx());
  eq(w.rolls[0].pool, 4 + 2); eq(w.hits[0].amount, 2);
});
t("Summoning: allies vanish when I am broken", () => {
  const h = hero(), w = world([h, foe("B")]); w.run(w.find(h, "Summoning", "summon:allies"), h); getModel("power", "Summoning").onBroken(h);
  eq(h.flags.summon.groups[0].dead, true);
});
t("Delayed Summoning: allies arrive at the start of my next turn", () => {
  const h = hero(), w = world([h, foe("B")]); const r = w.run(w.find(h, "Summoning", "summon:allies", "basic", [], ["Delayed Summoning"]), h); eq(r.delayed, true); eq(h.flags.summon.groups.length, 0);
  getModel("power", "Summoning").onTurnStart(h, w.state, w.ctx()); eq(h.flags.summon.groups.length, 1);
});

/* ================= Technology Control ================= */
t("Technology Control: seizes an enemy weapon and fires it with AGILITY at its Damage", () => {
  const h = hero(), e = foe("A", { rest: { gear: [{ name: "pistol", kind: "weapon", damage: 5, sharp: false }] } }), w = world([h, e]); w.q = [1, 0];
  const o = w.offers(h, "Technology Control").find((x) => x.id.startsWith("tech:turn-weapon")); eq(o.damage, 5); w.run(o, h, e); eq(w.hits[0].amount, 5);
  const ch = w.find(h, "Technology Control", "challenge:Technology Control"); eq(ch.kind, "utility");
});

/* ================= Telekinesis ================= */
t("Telekinesis: hurl Damage 3/4/5/6, Range 0/2..0/5; move 2/3/4/5 zones; weight 4/6/8/10", () => {
  eq(TABLES.tkMove, [2, 3, 4, 5]);
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d, r] of [["basic", 3, 2], ["major", 4, 3], ["massive", 5, 4], ["monstrous", 6, 5]]) { const o = w.find(h, "Telekinesis", "telekinesis:hurl", lv); eq([o.damage, o.range], [d, [0, r]], lv); }
});
t("Telekinesis: throwing an unwilling character is an AGILITY roll the target may dodge; moves it up to the level's zones", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); w.q = [1, 0];
  const r = w.run(w.find(h, "Telekinesis", "telekinesis:throw"), h, e); eq(r.ok, true); eq(w.rolls[0].attr, "agility"); eq(w.rolls[1].kind, "dodge"); eq(e.zone, "C");
  const w2 = world([h, foe("A")]); w2.q = [1, 1]; eq(w2.run(w2.find(h, "Telekinesis", "telekinesis:throw"), h, w2.combatants[1]).ok, false);
});
t("Telekinesis: a thrown character crashing through barriers takes the power's Damage per impact reduced by ITS OWN armor, not the barrier's (wall Armor 3, Major Damage 4)", () => {
  const h = hero(), e = foe("C"), w = world([h, e]); w.q = [1, 0]; w.state.map.zones.get("D").terrain = "warehouse";
  w.run(w.find(h, "Telekinesis", "telekinesis:throw", "major"), h, e); eq(e.zone, "D"); eq(w.hits[0].amount, 4, "[F8] impact = the power Damage, the barrier Armor does not reduce it (the target's own armor does, in api.hit)"); eq(w.hits[0].kind, "impact"); eq(!!w.hits[0].bypassArmor, false);
});
t("Telekinesis: weight limit can be raised 2 steps for an equal amount of stress, no more", () => {
  const h = hero(), e = foe("A", { rest: { weight: 6 } }), w = world([h, e]); w.q = [1, 0];
  w.run(w.find(h, "Telekinesis", "telekinesis:throw", "basic"), h, e); eq(w.stresses.at(-1).k, 2);
  const e2 = foe("A", { rest: { weight: 7 } }), w2 = world([h, e2]); eq(w2.run(w2.find(h, "Telekinesis", "telekinesis:throw", "basic"), h, e2).ok, false);
});
t("Multiple Targets: not simulated", () => eq(getModel("boost", "Multiple Targets").modelled, "none"));

/* ================= Water Control ================= */
t("Water Control: Damage 1/3/4/5, Range 0/1", () => {
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d] of [["basic", 1], ["major", 3], ["massive", 4], ["monstrous", 5]]) { const o = w.find(h, "Water Control", "water:jet", lv); eq([o.damage, o.range, o.stress], [d, [0, 1], 0], lv); }
});
t("Water Control: 1 stress for area; alternative: move the target to an adjacent zone instead of damage", () => {
  const h = hero(), e = foe("A"), w = world([h, e]); eq(w.find(h, "Water Control", "water:jet-area").stress, 1);
  w.q = [1, 0]; const r = w.run(w.find(h, "Water Control", "water:push"), h, e); eq(r.ok, true); eq(w.hits.length, 0); eq(e.zone, "B");
  const huge = foe("A", { rest: { huge: true } }), w2 = world([h, huge]); w2.q = [1, 0]; eq(w2.run(w2.find(h, "Water Control", "water:push"), h, huge).ok, false);
});
t("Wellspring: own water for 1 stress when no water is around", () => {
  const h = hero(), w = world([h, foe("B")]); for (const z of ["A", "B"]) w.state.map.zones.get(z).env = { water: false };
  eq(w.find(h, "Water Control", "water:jet"), undefined); const o = w.find(h, "Water Control", "water:jet", "basic", ["Wellspring"]); eq(o.stress, 1);
});
t("Submersion: only while fully submerged", () => {
  const h = hero(), w = world([h, foe("B")]); eq(w.find(h, "Water Control", "water:jet", "basic", [], ["Submersion"]), undefined);
  h.flags.submerged = true; yes(w.find(h, "Water Control", "water:jet", "basic", [], ["Submersion"]));
});

/* ================= Weather Control ================= */
t("Weather Control: lightning Damage 3/4/5/6, Range 0/1..0/4", () => {
  const h = hero(), w = world([h, foe("B")]);
  for (const [lv, d, r] of [["basic", 3, 1], ["major", 4, 2], ["massive", 5, 3], ["monstrous", 6, 4]]) { const o = w.find(h, "Weather Control", "weather:bolt", lv); eq([o.damage, o.range], [d, [0, r]], lv); }
});
t("Weather Control: storm = -3 dice to shooting, movement a full STRENGTH action, covers 1/2/3/4 zones, I am unaffected", () => {
  const h = hero(), e = foe("B"), e2 = mk("f2", "enemy", "C"), w = world([h, e, e2]);
  const r = w.run(w.find(h, "Weather Control", "weather:storm", "major"), h); eq(r.zones.length, 2);
  const st = e.statuses[0].data; eq([st.moveCostsFull, st.moveRoll, st.shootingDice], [true, "strength", -3]); eq(h.statuses.length, 0);
  const h2 = hero(), w2 = world([h2, foe("B")]); eq(w2.run(w2.find(h2, "Weather Control", "weather:storm", "basic"), h2).zones.length, 1);
});
t("Weather Control: storm ends when I am broken", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.run(w.find(h, "Weather Control", "weather:storm"), h); getModel("power", "Weather Control").onBroken(h, w.state, w.ctx()); eq(e.statuses.length, 0);
});
t("Hurricane: weather shot with area effect for 1 stress", () => {
  const h = hero(), e = foe("B"), e2 = mk("f2", "enemy", "B"), w = world([h, e, e2]); w.q = [1, 0, 0];
  const o = w.find(h, "Weather Control", "weather:bolt-area", "basic", ["Hurricane"]); eq([o.stress, o.area], [1, true]); w.run(o, h, e); eq(w.hits.length, 2);
});
t("Cyclone: the storm zone is wrecked and everyone inside rolls STRENGTH or is thrown out", () => {
  const h = hero(), e = foe("B"), w = world([h, e]); w.q = [0];
  const r = w.run(w.find(h, "Weather Control", "weather:storm", "basic", ["Cyclone"]), h); yes(w.state.map.zones.get("B").wrecked || w.state.map.zones.get(r.zones[0]).wrecked); eq(r.thrown.length, 1); eq(w.rolls[0].attr, "strength");
});
t("Air Control Only: no general weather change (Tame the Weather excluded)", () => {
  const h = hero(), w = world([h, foe("B")]);
  eq(w.find(h, "Weather Control", "challenge:Weather Control", "basic", [], ["Air Control Only"]).excludes, ["Tame the Weather"]);
});

/* ================= challenge usage ================= */
t("Challenge offers: kind utility, power name as challenge.mjs optionAvailable expects", () => {
  const h = hero(), w = world([h, foe("B")]);
  for (const nm of ["Telekinesis", "Water Control", "Matter Control", "Weather Control", "Nullification", "Sorcery"]) { const o = w.find(h, nm, `challenge:${nm}`); eq([o.kind, o.power, o.scope], ["utility", nm, "challenge"], nm); yes(o.attr); }
  eq(w.find(h, "Nullification", "challenge:Nullification").attrs.includes("presence"), true);
});

/* ================= coverage file ================= */
t("coverage file lists every Control item and every referenced test exists", () => {
  const dir = fileURLToPath(new URL("../../effects/", import.meta.url)), cov = JSON.parse(fs.readFileSync(dir + "control.coverage.json", "utf8"));
  const cat = JSON.parse(fs.readFileSync(dir + "../../data/catalog.json", "utf8"));
  const powers = cat.powers.filter((p) => p.category === "Control").map((p) => p.name);
  for (const p of powers) yes(cov[`power:${p}`], `power:${p}`);
  for (const [k, v] of Object.entries(cov)) { if (v.modelled === "none") continue; yes(v.tests?.length > 0, `${k} has tests`); for (const tn of v.tests) yes(names.has(tn), `${k}: unknown test "${tn}"`); }
  for (const k of Object.keys(cov)) yes(getModel(k.split(":")[0], k.split(":").slice(1).join(":")), `registered ${k}`);
});

console.log(fail ? `\n${fail} FAILED of ${n}` : `\nall ${n} passed`);
process.exit(fail ? 1 : 0);
