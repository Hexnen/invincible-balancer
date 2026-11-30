// run: node engine/test/effects/test-talents-drawbacks-gear.mjs            (checks models + coverage file)
//      node engine/test/effects/test-talents-drawbacks-gear.mjs --write-coverage   (regenerates talents-drawbacks-gear.coverage.json from the models + the test names below)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { reg, getModel, coverage } from "../../effects/registry.mjs";
import register, * as X from "../../effects/talents-drawbacks-gear.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
register(reg);

/* ---------------------------------------------------------------- harness */
let fail = 0;
const ran = new Map();           // test name -> true
const covers = new Map();        // "kind:name" -> [test names]
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL", m); return false; } return true; };
function t(keys, name, fn) {
  const full = `${[].concat(keys)[0]} :: ${name}`;
  try { fn(); ran.set(full, true); console.log("ok  ", full); }
  catch (e) { fail++; console.log("FAIL", full, "-", e.message); return; }
  for (const k of [].concat(keys)) { if (!covers.has(k)) covers.set(k, []); covers.get(k).push(full); }
}
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m ?? "eq"}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };
const tr = (c, m) => { if (!c) throw new Error(m ?? "expected truthy"); };

/* ---------------------------------------------------------------- fakes */
let uid = 0;
function mk(o = {}) {
  return { id: o.id ?? `c${++uid}`, name: o.name ?? `C${uid}`, side: "friendly", kind: "hero",
    attrs: { fighting: 4, agility: 4, strength: 4, reason: 3, intuition: 3, presence: 3, ...(o.attrs ?? {}) },
    health: { value: 10, max: 10, ...(o.health ?? {}) }, resolve: { value: 5, max: 5, ...(o.resolve ?? {}) },
    armor: o.armor ?? 0, huge: !!o.huge, minions: null, zone: o.zone ?? "A", alt: o.alt ?? 0, speed: 1, slugfestBonus: o.slugfestBonus ?? 0, slugfestDamageOverride: null,
    powers: o.powers ?? [], talents: o.talents ?? [], drawbacks: o.drawbacks ?? [], gear: o.gear ?? [],
    turn: { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1, ...(o.turn ?? {}) }, statuses: [], crits: o.crits ?? [], broken: !!o.broken, stressedOut: false, dead: false,
    flags: o.flags ?? {}, stats: o.stats ?? {}, side2: o.side, ...(o.side ? { side: o.side } : {}) };
}
function rollBonus(c, spec) {
  let n = 0;
  for (const [m, ctx] of X.modelsOf(c)) n += m.diceBonus?.(c, spec, ctx) ?? 0;
  return n;
}
function mkApi(all, o = {}) {
  const a = {
    logs: [], log(m) { a.logs.push(m); }, script: o.script ?? [], rolls: [], hits: [], stressLog: [], recovered: [], healed: [],
    rng: o.rng ?? (() => 0.5),
    roll(c, pool, opts = {}) {
      const bonus = rollBonus(c, { kind: opts.kind, attr: opts.attr, target: opts.target, offer: opts.offer, attackKind: opts.attackKind, purpose: opts.purpose });
      const p = Math.max(1, pool + bonus);
      const sixes = a.script.length ? a.script.shift() : (o.defaultSixes ?? 0);
      a.rolls.push({ c, pool: p, raw: pool, bonus, opts, sixes });
      return { sixes, ones: 0, stress: 0, dice: [] };
    },
    hit(t, hit) {
      const arm = hit.bypassArmor ? 0 : hit.armorHalve ? Math.ceil(t.armor / 2) : t.armor;
      const taken = Math.max(0, hit.amount - arm);
      t.health.value = Math.max(0, t.health.value - taken);
      const broken = taken > 0 && t.health.value === 0 && !t.broken;
      if (broken) t.broken = true;
      a.hits.push({ t, hit: { ...hit }, taken, broken });
      return { taken, broken };
    },
    stress(c, n) { c.resolve.value = Math.max(0, c.resolve.value - n); a.stressLog.push([c.id, n]); },
    heal(c, n) { c.health.value = Math.min(c.health.max, c.health.value + n); a.healed.push([c.id, n]); },
    recoverResolve(c, n) { c.resolve.value = Math.min(c.resolve.max, c.resolve.value + n); a.recovered.push([c.id, n]); },
    addStatus(c, s) { c.statuses.push(s); }, hasStatus: (c, id) => c.statuses.some((s) => s.id === id),
    removeStatus(c, id) { c.statuses = c.statuses.filter((s) => s.id !== id); },
    enemiesOf: (c) => all.filter((x) => x.side !== c.side && !x.dead), alliesOf: (c) => all.filter((x) => x.side === c.side && !x.dead),
    inZone: (z) => all.filter((x) => x.zone === z), distance: (x, y) => (x.zone === y.zone ? 0 : 1),
  };
  return a;
}
const st = (api, extra = {}) => ({ api, round: 1, ...extra });
const talent = (n) => getModel("talent", n), drawback = (n) => getModel("drawback", n), gear = (n) => getModel("gear", n), boost = (n) => getModel("boost", n);
const db = (c, name, spec) => { const m = talent(name) ?? drawback(name) ?? gear(name); return m.diceBonus?.(c, spec, {}) ?? 0; };

/* ---------------------------------------------------------------- catalog / pack data */
const catalog = JSON.parse(readFileSync(join(root, "data", "catalog.json"), "utf8"));
const rawGears = JSON.parse(readFileSync(join(root, "data", "raw", "gears.json"), "utf8"));
/* own parsing of the gear pack (tools/build-catalog.js only does the other packs) */
const gearItems = rawGears.filter(([k]) => k.startsWith("!items!")).map(([, v]) => {
  const a = Object.values(v.system.automations ?? {})[0] ?? null;
  return { name: v.name, type: v.type, cost: v.system.cost, singleUse: v.system.singleUse, auto: a };
});

/* ================================================================= 0. structure */
t([], "talents: all 57 catalog talents registered", () => { eq(catalog.talents.length, 57); for (const x of catalog.talents) tr(talent(x.name), `missing talent ${x.name}`); });
t([], "drawbacks: all 15 catalog drawbacks registered", () => { eq(catalog.drawbacks.length, 15); for (const x of catalog.drawbacks) tr(drawback(x.name), `missing drawback ${x.name}`); });
t([], "gear: all 46 gear pack items registered", () => { eq(gearItems.length, 46); for (const g of gearItems) tr(gear(g.name), `missing gear ${g.name}`); eq(coverage().gear.length, 46); });
t([], "power sources: 36 catalog sources listed once", () => { eq(catalog.powerSources.length, 36); eq(X.POWER_SOURCES.length, 36); eq(new Set(X.POWER_SOURCES).size, 36); for (const p of catalog.powerSources) tr(X.POWER_SOURCES.includes(p.name), p.name); });

/* ================================================================= 1. talents */
t("talent:Bigger They Are", "+2 dice slugfest vs huge only", () => {
  const c = mk({ talents: ["Bigger They Are"] }), huge = mk({ huge: true, side: "enemy" }), small = mk({ side: "enemy" });
  eq(db(c, "Bigger They Are", { kind: "attack", attr: "fighting", target: huge }), 2);
  eq(db(c, "Bigger They Are", { kind: "attack", attr: "fighting", target: small }), 0);
  eq(db(c, "Bigger They Are", { kind: "attack", attr: "agility", target: huge }), 0);
});
t("talent:Charger", "+2 dice only on charge attacks", () => {
  const c = mk({ talents: ["Charger"] });
  eq(db(c, "Charger", { kind: "attack", attr: "strength", attackKind: "charge" }), 2);
  eq(db(c, "Charger", { kind: "attack", attr: "fighting", attackKind: "slugfest" }), 0);
});
for (const [name, attr] of [["Coordinated", "agility"], ["Mighty", "strength"], ["Cunning", "reason"], ["Formidable", "fighting"], ["Insightful", "intuition"], ["Compelling", "presence"]]) {
  t(`talent:${name}`, `second push on ${attr}`, () => {
    const c = mk({ talents: [name] });
    talent(name).prepare(c, {}); talent(name).prepare(c, {});
    eq(c.flags.maxPush[attr], 2); eq(Object.keys(c.flags.maxPush), [attr]);
  });
}
t("talent:Determined", "+2 max Resolve per copy, capped at 5 copies, value rises when full", () => {
  const c = mk({ talents: ["Determined"] }); talent("Determined").prepare(c, {});
  eq([c.resolve.max, c.resolve.value], [7, 7]);
  const c3 = mk({ talents: ["Determined", "Determined", "Determined"], resolve: { value: 2, max: 5 } }); talent("Determined").prepare(c3, {}); talent("Determined").prepare(c3, {});
  eq([c3.resolve.max, c3.resolve.value], [11, 2]);
  const c6 = mk({ talents: Array(6).fill("Determined") }); talent("Determined").prepare(c6, {}); eq(c6.resolve.max, 15);
});
t("talent:Durable", "+2 max Health per copy, capped at 5 copies", () => {
  const c = mk({ talents: ["Durable", "Durable"] }); talent("Durable").prepare(c, {}); eq([c.health.max, c.health.value], [14, 14]);
  const c6 = mk({ talents: Array(7).fill("Durable") }); talent("Durable").prepare(c6, {}); eq(c6.health.max, 20);
});
t("talent:Windfall", "Resources +2 per copy", () => { const c = mk({ talents: ["Windfall", "Windfall"], stats: { resources: 3 } }); talent("Windfall").prepare(c, {}); eq(c.stats.resources, 7); });
t("talent:Renowned", "Reputation +3", () => { const c = mk({ talents: ["Renowned"], stats: { reputation: 1 } }); talent("Renowned").prepare(c, {}); eq(c.stats.reputation, 4); });
t("talent:Evasive", "+2 dice when dodging", () => { const c = mk({ talents: ["Evasive"] }); eq(db(c, "Evasive", { kind: "dodge", attr: "agility" }), 2); eq(db(c, "Evasive", { kind: "block", attr: "fighting" }), 0); });
t("talent:Subdue", "+2 dice grappling and holding", () => {
  const c = mk({ talents: ["Subdue"] });
  eq(db(c, "Subdue", { kind: "attack", attr: "fighting", attackKind: "grapple" }), 2); eq(db(c, "Subdue", { kind: "resist", purpose: "hold-grapple" }), 2); eq(db(c, "Subdue", { kind: "attack", attackKind: "slugfest" }), 0);
});
t("talent:Sharp-Tongued", "+2 dice on banter", () => { const c = mk(); eq(db(c, "Sharp-Tongued", { kind: "banter", attr: "presence" }), 2); eq(db(c, "Sharp-Tongued", { kind: "attack" }), 0); });

t("talent:Hard Hitter", "+2 dice slugfest, burns the quick action and interrupts", () => {
  const c = mk({ talents: ["Hard Hitter"] }), e = mk({ side: "enemy" }), api = mkApi([c, e], { script: [1] });
  const offers = talent("Hard Hitter").offers(c, st(api), {});
  eq(offers.length, 1); eq(offers[0].cost, "full");
  offers[0].run(st(api), c, e);
  eq(api.rolls[0].raw, 4); eq(api.rolls[0].pool, 6); eq(c.turn.spentQuick, 1); eq(c.turn.interruptsLeft, 0); eq(c.flags.hardHitter, false);
  eq(api.hits[0].hit.amount, 2); /* strength 4 -> slugfest damage 2 */
  (c.turn.quick = 0, c.turn.spentQuick = 1); eq(talent("Hard Hitter").offers(c, st(api), {}).length, 0);
});
t("talent:Martial Arts", "unarmed slugfest as quick action at -2 dice", () => {
  const c = mk({ talents: ["Martial Arts"], gear: [{ name: "Sharp melee weapon", kind: "weapon" }] }), e = mk({ side: "enemy" }), api = mkApi([c, e], { script: [1] });
  const o = talent("Martial Arts").offers(c, st(api), {});
  eq(o.length, 1); eq(o[0].cost, "quick"); o[0].run(st(api), c, e);
  eq(api.rolls[0].pool, 2); eq(api.hits[0].hit.amount, 2); eq(api.hits[0].hit.sharp, false); eq(c.flags.martialArts, false);
});
t("talent:Rapid Fire", "shooting as quick action at -2 dice", () => {
  const c = mk({ talents: ["Rapid Fire"], gear: [{ name: "Handgun", kind: "weapon" }] }), e = mk({ side: "enemy" }), api = mkApi([c, e], { script: [1] });
  const o = talent("Rapid Fire").offers(c, st(api), {});
  eq(o.length, 1); eq(o[0].cost, "quick"); o[0].run(st(api), c, e);
  eq(api.rolls[0].pool, 4 + 1 - 2); eq(api.hits[0].hit.amount, 2); eq(api.hits[0].hit.sharp, true);
});
t("talent:Sniper", "+2 dice after aiming, aim uses the quick action", () => {
  const c = mk({ talents: ["Sniper"], gear: [{ name: "Sniper rifle", kind: "weapon" }] }), e = mk({ side: "enemy", zone: "A" }), api = mkApi([c, e], { script: [1] });
  const o = talent("Sniper").offers(c, st(api), {});
  eq(o.length, 1); o[0].run(st(api), c, e);
  eq(api.rolls[0].pool, 4 + 2 + 2 - 3); /* target at distance 0 is closer than the rifle's minimum range 1: -3 dice */
  eq(c.turn.spentQuick, 1); eq(c.flags.aimed, false);
});
t("talent:Sniper", "[audit] aimed shot scores above the plain shot when nobody can hurt us, below it when a dodge is worth more", () => {
  const c = mk({ talents: ["Sniper"], gear: [{ name: "Sniper rifle", kind: "weapon" }] }), e = mk({ side: "enemy", zone: "B", armor: 0 }), api = mkApi([c, e]);
  api.offers = () => [];
  const o = talent("Sniper").offers(c, st(api), {}).find((x) => x.id === "sniper:weapon:Sniper rifle"), plain = gear("Sniper rifle").offers(c, st(api), { item: c.gear[0] })[0];
  tr(o.score(st(api), c, e) > plain.score(st(api), c, e), "aim is free when nothing threatens: the +2 dice must win");
  api.offers = () => [{ kind: "attack", attr: "agility", dice: 2, spec: { damage: 6, kind: "shooting", attr: "agility", dice: 2, range: [0, 10] } }];
  tr(o.score(st(api), c, e) < plain.score(st(api), c, e), "a big incoming shot makes the kept dodge worth more than +2 dice");
});
t("talent:Hard Hitter", "[audit] the sacrificed quick action is priced by the incoming threat, not a flat 0.6", () => {
  const c = mk({ talents: ["Hard Hitter"] }), e = mk({ side: "enemy" }), api = mkApi([c, e]);
  api.offers = () => [];
  const o = talent("Hard Hitter").offers(c, st(api), {})[0];
  const free = o.score(st(api), c, e);
  api.offers = () => [{ kind: "attack", attr: "fighting", spec: { damage: 5, kind: "slugfest", attr: "fighting", range: [0, 0] } }];
  tr(o.score(st(api), c, e) < free, "an enemy that can hit back lowers the value of burning the quick action");
});
t("gear:Pepper Spray", "[audit] the STUN chance is part of the score (stun costs the target its turn)", () => {
  const c = mk({ gear: [{ name: "Pepper Spray", kind: "weapon" }, { name: "Taser", kind: "weapon" }] }), e = mk({ side: "enemy" }), api = mkApi([c, e]);
  const sp = gear("Pepper Spray").offers(c, st(api), { item: c.gear[0] })[0], plainDmg = X.expectedDamage(c, e, X.weaponProfile(c.gear[0]));
  tr(sp.score(st(api), c, e) > plainDmg + 0.5, "stun adds well over half a Health point to a 1-damage spray");
  const huge = mk({ side: "enemy", huge: true });
  eq(Math.abs(sp.score(st(api), c, huge) - X.expectedDamage(c, huge, X.weaponProfile(c.gear[0]))) < 1e-9, true);
});
t("talent:Find Weakness", "slugfest stunt halves armor rounding up", () => {
  const c = mk(), tgt = mk({ side: "enemy", armor: 5 });
  const o = talent("Find Weakness").stuntBonus(c, { kind: "attack", attr: "fighting", attackKind: "slugfest" }, {});
  eq(o.length, 1); eq(o[0].cost, 1);
  const ar = { hit: { amount: 6 } }; o[0].apply({}, ar, {});
  eq(X.effArmor(tgt, ar.hit), 3);
  eq(X.effArmor({ armor: 1 }, ar.hit), 1);
  eq(talent("Find Weakness").stuntBonus(c, { kind: "attack", attr: "agility", attackKind: "shooting" }, {}).length, 0);
  /* inside the local resolver: 2 sixes, armor 5, damage 6 */
  const a2 = mk({ talents: ["Find Weakness"], attrs: { strength: 12 } }), api = mkApi([a2, tgt], { script: [2] });
  X.runAttack(st(api), a2, tgt, X.unarmedProfile(a2));
  eq(api.hits[0].hit.armorHalve, true); eq(api.hits[0].taken, 3);
});
t("talent:Killer", "attacker rolls the crit twice and keeps the higher", () => {
  const c = mk(), seq = [2, 5]; let i = 0; const roll = () => seq[i++];
  eq(talent("Killer").critRoll(c, { role: "attacker", roll }, {}), 5); i = 0; eq(talent("Killer").critRoll(c, { role: "victim", roll }, {}), 2);
});
t("talent:Lucky Break", "victim re-rolls the crit once and keeps the lower", () => {
  const c = mk(), seq = [2, 5]; let i = 0; const roll = () => seq[i++];
  eq(talent("Lucky Break").critRoll(c, { role: "victim", roll }, {}), 2); i = 0; eq(talent("Lucky Break").critRoll(c, { role: "attacker", roll }, {}), 2);
});
t("talent:Merciless", "+1 Resolve per enemy broken", () => {
  const c = mk({ resolve: { value: 1, max: 5 } }), e1 = mk({ side: "enemy" }), e2 = mk({ side: "enemy" }), al = mk(), api = mkApi([c, e1, e2, al]);
  talent("Merciless").onAttackResolved(c, { hits: [{ target: e1, broken: true }, { target: e2, broken: true }, { target: al, broken: true }, { target: e2, broken: false }] }, st(api), {});
  eq(api.recovered, [[c.id, 2]]);
});
t("talent:Resilience", "damage becomes stress point for point, never at 0 Resolve", () => {
  const c = mk({ armor: 1, resolve: { value: 4, max: 5 } }), api = mkApi([c]);
  const h = talent("Resilience").modifyIncoming(c, { amount: 5, kind: "shooting", bypassArmor: false }, { api });
  eq(h.amount, 2); eq(api.stressLog, [[c.id, 3]]); eq(c.resolve.value, 1); /* 5 - armor 1 = 4 through, 3 converted, 1 Resolve kept */
  const low = mk({ health: { value: 3, max: 10 }, resolve: { value: 4, max: 5 } }), a2 = mkApi([low]);
  eq(talent("Resilience").modifyIncoming(low, { amount: 5 }, { api: a2 }).amount, 1); eq(low.resolve.value, 0);
  const zero = mk({ resolve: { value: 0, max: 5 } }), a3 = mkApi([zero]);
  eq(talent("Resilience").modifyIncoming(zero, { amount: 5 }, { api: a3 }).amount, 5);
});
t("talent:Duck & Weave", "dodge option against slugfest, none against shooting", () => {
  const c = mk({ talents: ["Duck & Weave"], attrs: { agility: 6 } /* AI hint: only offered when AGILITY beats FIGHTING */ }), a = mk({ side: "enemy" }), api = mkApi([c, a]);
  const o = talent("Duck & Weave").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a }, {});
  eq(o.length, 1); eq(o[0].run().defense, { type: "dodge", attr: "agility" }); eq(o[0].cost, "quick");
  eq(talent("Duck & Weave").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a }, {}).length, 0);
  eq(X.defenceTypes(c, "slugfest"), ["block", "dodge"]);
});
t("talent:Deflection", "block option against shooting", () => {
  const c = mk({ talents: ["Deflection"] }), a = mk({ side: "enemy" }), api = mkApi([c, a]);
  const o = talent("Deflection").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a }, {});
  eq(o.length, 1); eq(o[0].run().defense.type, "block"); eq(o[0].run().defense.counterattack, true);
  eq(talent("Deflection").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a }, {}).length, 0);
  eq(X.defenceTypes(c, "shooting"), ["dodge", "block"]);
});
t("talent:Defensive", "1 stress block/dodge without an action, several times per round", () => {
  const c = mk({ talents: ["Defensive"] }), a = mk({ side: "enemy" }), api = mkApi([c, a]);
  const ev = (kind) => ({ type: "attacked", kind, attacker: a });
  let o = talent("Defensive").interrupts(c, st(api), ev("slugfest"), { api });
  eq(o.map((x) => x.id), ["defensive-block"]); eq(o[0].cost, "free"); eq(o[0].stress, 1);
  const r = o[0].run(st(api), c); eq(r.defense.free, true); eq(c.resolve.value, 4);
  o = talent("Defensive").interrupts(c, st(api), ev("slugfest"), { api }); o[0].run(st(api), c); eq(c.resolve.value, 3); /* repeatable */
  eq(talent("Defensive").interrupts(c, st(api), ev("shooting"), { api }).map((x) => x.id), ["defensive-dodge"]);
  eq(talent("Defensive").interrupts(c, st(api), ev("charge"), { api }).map((x) => x.id), ["defensive-dodge"]); /* charge cannot be blocked */
  c.resolve.value = 0; eq(talent("Defensive").interrupts(c, st(api), ev("slugfest"), { api }).length, 0);
});
t("talent:Fast Reflexes", "draws two cards, keeps the lower, returns the other", () => {
  const c = mk(); eq(talent("Fast Reflexes").prepare, undefined /* two cards via chooseInitiative only, no extra draw */);
  eq(talent("Fast Reflexes").chooseInitiative(c, { draw: (n) => (eq(n, 2), [7, 3]) }), { card: 3, returned: [7], stress: 0 });
});
t("talent:Combat Veteran", "pays 1 stress to keep a good previous card, otherwise draws", () => {
  const c = mk({ talents: ["Combat Veteran"] });
  eq(talent("Combat Veteran").chooseInitiative(c, { draw: () => [9], previous: 2 }), { card: 2, returned: [], stress: 1 });
  eq(talent("Combat Veteran").chooseInitiative(c, { draw: () => [9], previous: 8 }), { card: 9, returned: [], stress: 0 });
  const fr = mk({ talents: ["Combat Veteran", "Fast Reflexes"] });
  eq(talent("Combat Veteran").chooseInitiative(fr, { draw: () => [6, 4], previous: 4 }).card, 4 && 4); /* previous 4 > 3: draws two, keeps 4 */
});
t("talent:Indomitable", "ignores the stress of one push, once", () => {
  const c = mk({ talents: ["Indomitable"] });
  eq(talent("Indomitable").adjustPushStress(c, { stress: 3 }), 0); eq(talent("Indomitable").adjustPushStress(c, { stress: 3 }), 3);
  const d = mk({ resolve: { value: 5, max: 5 } }); eq(talent("Indomitable").adjustPushStress(d, { stress: 1 }), 1);
});
t("talent:Supportive", "helpers give +2 dice", () => { const c = mk(); talent("Supportive").prepare(c, {}); eq(c.flags.helpBonus, 1 /* extra die on top of the base 1 the core adds */); });
t("talent:Stealthy", "surprise defenders get -2", () => { const c = mk(); talent("Stealthy").prepare(c, {}); eq(c.flags.stealthySurprisePenalty, 2); });
t("talent:Warning Call", "ally attacked in hearing range gets a free defence with +2 dice", () => {
  const c = mk({ talents: ["Warning Call"] }), ally = mk({ zone: "B" }), a = mk({ side: "enemy" }), api = mkApi([c, ally, a]);
  const o = talent("Warning Call").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a, target: ally }, { api });
  eq(o.length, 1); eq(o[0].cost, "quick"); const r = o[0].run(); eq(r.defense.bonus, 2); eq(r.defense.free, undefined /* the warner pays the quick action */); eq(r.defense.for, ally);
  ally.zone = "Z"; api.distance = () => 2; eq(talent("Warning Call").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a, target: ally }, { api }).length, 0);
});
t("talent:Guardian", "rolls FIGHTING vs slugfest / AGILITY vs shooting and takes the hit", () => {
  const c = mk({ talents: ["Guardian"] }), ally = mk(), a = mk({ side: "enemy" }), api = mkApi([c, ally, a], { script: [1, 0, 2] });
  let o = talent("Guardian").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a, target: ally }, { api });
  eq(o.length, 1); eq(o[0].run(st(api), c).redirect, c); eq(api.rolls[0].opts.attr, "fighting");
  o = talent("Guardian").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a, target: ally }, { api });
  eq(o[0].run(st(api), c).failed, true); eq(api.rolls[1].opts.attr, "agility");
  ally.zone = "Q"; eq(talent("Guardian").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a, target: ally }, { api }).length, 0);
});
t("talent:Discretion", "PRESENCE roll, 1 stress, ally becomes the target", () => {
  const c = mk({ talents: ["Discretion"] }), ally = mk({ health: { value: 20, max: 20 } }), weak = mk({ health: { value: 2, max: 2 } }), a = mk({ side: "enemy" }), api = mkApi([c, ally, weak, a], { script: [1] });
  const o = talent("Discretion").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a }, { api });
  eq(o.length, 1); eq(o[0].stress, 1); const r = o[0].run(st(api), c); eq(r.redirect, ally); eq(c.resolve.value, 4); eq(api.rolls[0].opts.attr, "presence");
});
t("talent:Second Wind", "broken: STRENGTH instead of PRESENCE (no bonus dice in the book), heals per six; +2 dice only with packOnly.secondWindBonus", () => {
  const c = mk({ talents: ["Second Wind"], broken: true, health: { value: 0, max: 10 } }), api = mkApi([c], { script: [3] });
  const o = talent("Second Wind").offers(c, st(api), { api }); eq(o.length, 1); o[0].run(st(api), c);
  eq(api.rolls[0].pool, 4, "[F13] book: STRENGTH 4, no +2"); eq(api.rolls[0].opts.attr, "strength"); eq(c.health.value, 3); eq(c.broken, false);
  const c2 = mk({ talents: ["Second Wind"], broken: true, health: { value: 0, max: 10 } }), api2 = mkApi([c2], { script: [1] }), stp = { ...st(api2), options: { packOnly: { secondWindBonus: true } } };
  talent("Second Wind").offers(c2, stp, { api: api2 })[0].run(stp, c2); eq(api2.rolls[0].pool, 6, "pack-only option: +2 dice");
  const dead = mk({ talents: ["Second Wind"], broken: true, crits: [{ roll: 9 }] }); eq(talent("Second Wind").offers(dead, st(api), { api }).length, 0);
});
t("talent:Medic", "+2 dice to stabilize, rallies with REASON", () => {
  const c = mk({ talents: ["Medic"] }), ally = mk({ broken: true, health: { value: 0, max: 8 } }), api = mkApi([c, ally], { script: [2] });
  eq(db(c, "Medic", { kind: "other", attr: "reason", purpose: "stabilize" }), 2); eq(db(c, "Medic", { kind: "other", attr: "reason", purpose: "repair" }), 0);
  const o = talent("Medic").offers(c, st(api), { api }); eq(o.length, 1); eq(o[0].cost, "full"); o[0].run(st(api), c, ally);
  eq(api.rolls[0].opts.attr, "reason"); eq(ally.health.value, 2); eq(ally.broken, false);
});
t("talent:Motivator", "rally another as a quick action with +2 dice", () => {
  const c = mk({ talents: ["Motivator"] }), ally = mk({ broken: true, health: { value: 0, max: 8 } }), api = mkApi([c, ally], { script: [1] });
  const o = talent("Motivator").offers(c, st(api), { api }); eq(o[0].cost, "quick"); o[0].run(st(api), c, ally);
  eq(api.rolls[0].pool, 5); eq(ally.health.value, 1);
  eq(talent("Motivator").offers(ally, st(api), { api }).length, 0); /* not themselves */
});
t("talent:Leader", "1 stress, PRESENCE full action, each 6 restores Resolve to the team", () => {
  const c = mk({ talents: ["Leader"] }), a1 = mk({ resolve: { value: 1, max: 6 } }), a2 = mk({ resolve: { value: 5, max: 6 }, zone: "B" }), api = mkApi([c, a1, a2], { script: [3] });
  const o = talent("Leader").offers(c, st(api), { api }); eq(o.length, 1); eq(o[0].cost, "full"); eq(o[0].stress, 1);
  o[0].run(st(api), c); eq(c.resolve.value, 4); eq([a1.resolve.value, a2.resolve.value], [4, 6]);
});
t("talent:Inspiration", "quick action, up to 5 stress moved to an ally", () => {
  const c = mk({ talents: ["Inspiration"], resolve: { value: 8, max: 8 } }), ally = mk({ resolve: { value: 0, max: 9 } }), api = mkApi([c, ally]);
  const o = talent("Inspiration").offers(c, st(api), { api }); eq(o[0].cost, "quick"); const r = o[0].run(st(api), c, ally);
  eq(r.moved, 5); eq(c.resolve.value, 3); eq(ally.resolve.value, 5);
  const c2 = mk({ talents: ["Inspiration"], resolve: { value: 2, max: 8 } }); eq(talent("Inspiration").offers(c2, st(api), { api })[0].run(st(api), c2, ally).moved, 2);
});
t("talent:Commander", "give orders as a quick action; each 6 banks +1 die", () => {
  const c = mk({ talents: ["Commander"] }), ally = mk(), api = mkApi([c, ally], { script: [2] });
  const o = talent("Commander").offers(c, st(api), { api }); eq(o[0].cost, "quick"); o[0].run(st(api), c, ally);
  eq(ally.flags.nextRollBonus, 2); eq(api.rolls[0].opts.attr, "presence");
});
t("talent:Tactical Support", "each six spent gives an adjacent ally +2 dice on the next roll", () => {
  const c = mk({ talents: ["Tactical Support"] }), n1 = mk({ zone: "B" }), far = mk({ zone: "Z" }), api = mkApi([c, n1, far]); api.distance = (x, y) => (x.zone === y.zone ? 0 : x.zone === "Z" || y.zone === "Z" ? 3 : 1);
  const o = talent("Tactical Support").stuntBonus(c, { kind: "attack" }, { api }); eq(o.length, 1); o[0].apply(st(api), {}); o[0].apply(st(api), {});
  eq(n1.flags.nextRollBonus, 4); eq(o[0].cost, 1);
});
for (const [name, subject] of [["Knowledgeable (Social Sciences)", "psychology and social sciences"], ["Knowledgeable (Humanities)", "humanities history"], ["Knowledgeable (Natural Sciences)", "natural sciences"], ["Knowledgeable (Esoteric Lore)", "esoteric lore"], ["Knowledgeable (Technology)", "technology"], ["Knowledgeable (Current Events)", "current events"]]) {
  t(`talent:${name}`, "+3 dice to REASON on its subject", () => {
    const c = mk(); eq(db(c, name, { kind: "other", attr: "reason", purpose: "knowledge", subject }), 3); eq(db(c, name, { kind: "other", attr: "reason", purpose: "knowledge", subject: "cooking" }), 0);
    eq(db(c, name, { kind: "other", attr: "intuition", purpose: "knowledge", subject }), 0);
  });
}
t("talent:Knowledgeable", "+3 dice to REASON on the chosen subject", () => {
  const c = mk({ flags: { knowledgeSubjects: ["chemistry"] } });
  eq(db(c, "Knowledgeable", { kind: "other", attr: "reason", purpose: "knowledge", subject: "Chemistry lab" }), 3); eq(db(c, "Knowledgeable", { kind: "other", attr: "reason", purpose: "knowledge", subject: "history" }), 0);
});
t("talent:Streetwise", "+2 PRESENCE street info, +2 INTUITION vs surprise", () => {
  const c = mk(); eq(db(c, "Streetwise", { attr: "presence", purpose: "streetwise" }), 2); eq(db(c, "Streetwise", { attr: "intuition", purpose: "surprise" }), 2); eq(db(c, "Streetwise", { attr: "intuition", purpose: "streetwise" }), 0);
});
t("talent:Manipulator", "+2 PRESENCE to coerce/cheat/deceive", () => { eq(db(mk(), "Manipulator", { attr: "presence", purpose: "manipulate" }), 2); });
t("talent:Menacing", "STRENGTH to threaten with +2 dice", () => { const c = mk(); talent("Menacing").prepare(c, {}); eq(c.flags.threatenAttr, "strength"); eq(db(c, "Menacing", { purpose: "threaten", attr: "strength" }), 2); });
t("talent:Pilot", "+2 AGILITY when piloting", () => { const c = mk(); eq(db(c, "Pilot", { attr: "agility", purpose: "pilot" }), 2); eq(db(c, "Pilot", { attr: "agility", kind: "dodge" }), 0); });

/* ================================================================= 2. drawbacks */
const dr = (name, note) => ({ name, ...(note !== undefined ? { note } : {}) });
t("drawback:Phobic", "failed PRESENCE roll at turn start costs the turn and interrupts", () => {
  const c = mk({ drawbacks: [dr("Phobic")], flags: { phobiaExposed: true } }), api = mkApi([c], { script: [0, 1] });
  drawback("Phobic").onTurnStart(c, st(api), {}); eq([c.turn.full, c.turn.quick, c.turn.interruptsLeft], [0, 0, 0]); eq(api.rolls[0].raw, 3);
  const d = mk({ drawbacks: [dr("Phobic")], flags: { phobiaExposed: true } }); drawback("Phobic").onTurnStart(d, st(api), {}); eq(d.turn.full, 1);
  const e = mk({ drawbacks: [dr("Phobic")] }); drawback("Phobic").onTurnStart(e, st(api), {}); eq(e.turn.full, 1);
});
t("drawback:Stranger", "-3 dice PRESENCE vs strangers", () => {
  const c = mk(), en = mk({ side: "enemy" });
  eq(db(c, "Stranger", { kind: "banter", attr: "presence", target: en }), -3);
  c.flags.knownBy = [en.id]; eq(db(c, "Stranger", { kind: "banter", attr: "presence", target: en }), 0);
  eq(db(mk(), "Stranger", { kind: "attack", attr: "fighting" }), 0);
});
t("drawback:Frightful", "-3 dice PRESENCE vs strangers unless intimidating", () => {
  const c = mk(), en = mk({ side: "enemy" });
  eq(db(c, "Frightful", { kind: "banter", attr: "presence", target: en }), -3); eq(db(c, "Frightful", { kind: "other", attr: "presence", purpose: "intimidate" }), 0);
  eq(db(c, "Frightful", { kind: "other", attr: "presence", purpose: "persuade" }), -3);
});
t("drawback:Gear Dependent", "lost gear disables every power of that source", () => {
  const c = mk({ drawbacks: [dr("Gear Dependent", { source: "Cutting-edge inventions" })], powers: [{ name: "Blast", level: "major", boosts: [], limits: [], source: "Cutting-edge inventions" }, { name: "Flight", level: "basic", boosts: [], limits: [], source: "Mutation" }] });
  drawback("Gear Dependent").prepare(c, {}); eq(X.powerDisabled(c, c.powers[0]), false);
  X.loseGear(c); eq(X.powerDisabled(c, c.powers[0]), true); eq(X.powerDisabled(c, c.powers[1]), false); eq(c.attrs.fighting, 4);
  X.regainGear(c); eq(X.powerDisabled(c, c.powers[0]), false);
});
t("drawback:Power Loss", "while the condition holds the source is off", () => {
  const c = mk({ drawbacks: [dr("Power Loss", "Mutation")], powers: [{ name: "Flight", level: "basic", boosts: [], limits: [], source: "Mutation" }] });
  drawback("Power Loss").prepare(c, {}); eq(X.powerDisabled(c, c.powers[0]), false); X.setPowerLoss(c, true); eq(X.powerDisabled(c, c.powers[0]), true); X.setPowerLoss(c, false); eq(X.powerDisabled(c, c.powers[0]), false);
  const d = mk({ drawbacks: [dr("Power Loss", "Mutation")], flags: { powerLossActive: true }, powers: [{ name: "Flight", level: "basic", boosts: [], limits: [], source: "Mutation" }] }); drawback("Power Loss").prepare(d, {}); eq(X.powerDisabled(d, d.powers[0]), true);
});
t("drawback:Bloodlust", "never flees or surrenders; calming roll", () => {
  const c = mk({ drawbacks: [dr("Bloodlust")] }); drawback("Bloodlust").prepare(c, {}); eq([c.flags.mustFight, c.flags.noSurrender, c.flags.noFlee], [true, true, true]);
  const h = mk(), api = mkApi([c, h], { script: [1] }); eq(X.calmBloodlust(st(api), h, c).calmed, true); eq(c.flags.mustFight, false);
  const api2 = mkApi([c, h], { script: [0] }); c.flags.mustFight = true; eq(X.calmBloodlust(st(api2), h, c).calmed, false); eq(c.flags.mustAttackId, h.id);
});
t("drawback:Overconfident", "cannot push above half Health (rounded up)", () => {
  const c = mk({ drawbacks: [dr("Overconfident")], health: { value: 10, max: 10 } }); drawback("Overconfident").prepare(c, {});
  const blocked = () => c.flags.pushBlock.some((f) => f(c, {}));
  c.health.value = 6; eq(blocked(), true); c.health.value = 5; eq(blocked(), false);
  c.health.max = 9; c.health.value = 5; eq(blocked(), false); c.health.value = 6; eq(blocked(), true); /* half of 9 rounded up = 5 */
});
t("drawback:Cursed", "-3 dice on attribute rolls while the curse is active", () => {
  const c = mk(); eq(db(c, "Cursed", { kind: "attack", attr: "fighting" }), 0); c.flags.curseActive = true; eq(db(c, "Cursed", { kind: "attack", attr: "fighting" }), -3);
});
t("drawback:Obsessed", "-3 INTUITION to notice, -1 die otherwise, none for the obsession", () => {
  const c0 = mk({}); eq(db(c0, "Obsessed", { kind: "attack", attr: "fighting" }), 0, "off by default: the penalty needs the object of the obsession to be present");
  const c = mk({ flags: { obsessionTargets: ["boss"], obsessionPresent: true } });
  eq(db(c, "Obsessed", { kind: "other", attr: "intuition", purpose: "spot" }), -3); eq(db(c, "Obsessed", { kind: "attack", attr: "fighting", target: { id: "x" } }), -1);
  eq(db(c, "Obsessed", { kind: "attack", attr: "fighting", target: { id: "boss" } }), 0); eq(db(c, "Obsessed", { kind: "attack", involvesObsession: true }), 0);
  c.flags.obsessionPresent = false; eq(db(c, "Obsessed", { kind: "attack", attr: "fighting" }), 0);
});
t("drawback:Vulnerable", "doubles damage from its source and ignores armor", () => {
  const c = mk({ armor: 3, drawbacks: [dr("Vulnerable", "fire")] });
  const h = drawback("Vulnerable").modifyIncoming(c, { amount: 4, kind: "power", element: "fire", bypassArmor: false }, {}); eq([h.amount, h.bypassArmor], [8, true]);
  const o = drawback("Vulnerable").modifyIncoming(c, { amount: 4, kind: "shooting", bypassArmor: false }, {}); eq([o.amount, o.bypassArmor], [4, false]);
  const s = mk({ drawbacks: [dr("Vulnerable", { source: "sharp" })] }); eq(drawback("Vulnerable").modifyIncoming(s, { amount: 3, sharp: true }, {}).amount, 6);
});
t("drawback:Reliant", "-1 die per failed check, cumulative", () => {
  const c = mk({ flags: { reliantStacks: 2 } }); eq(db(c, "Reliant", { kind: "attack" }), -2); drawback("Reliant").prepare(c, {}); eq(c.flags.noResolveRecovery, true);
});
t("drawback:Hard Times", "Resources -2 per copy, minimum 1", () => {
  const c = mk({ drawbacks: [dr("Hard Times")], stats: { resources: 4 } }); drawback("Hard Times").prepare(c, {}); eq(c.stats.resources, 2);
  const d = mk({ drawbacks: [dr("Hard Times"), dr("Hard Times")], stats: { resources: 3 } }); drawback("Hard Times").prepare(d, {}); eq(d.stats.resources, 1);
});
t("drawback:Alternate Form", "normal form halves the top three attributes and recomputes maxima; transforming restores", () => {
  const c = mk({ attrs: { fighting: 6, agility: 5, strength: 4, reason: 3, intuition: 2, presence: 1 }, health: { value: 8, max: 8 }, resolve: { value: 3, max: 3 }, slugfestBonus: 0,
    drawbacks: [dr("Alternate Form", { source: "Mutation" })], powers: [{ name: "Flight", level: "basic", boosts: [], limits: [], source: "Mutation" }], flags: { normalForm: true } });
  drawback("Alternate Form").prepare(c, {});
  eq([c.attrs.fighting, c.attrs.agility, c.attrs.strength], [3, 3, 2]); eq(c.health.max, 4); /* (6+5+4)/2 -> 8 ; (3+3+2)/2 -> 4 */ eq(c.health.value, 4);
  eq(X.powerDisabled(c, c.powers[0]), true); eq(c.slugfestBonus, 0 /* Slugfest Damage follows STRENGTH by itself */);
  const api = mkApi([c]); const o = drawback("Alternate Form").offers(c, st(api), { api }); eq(o.length, 1); eq(o[0].stress, 1); o[0].run(st(api), c);
  eq([c.attrs.fighting, c.attrs.agility, c.attrs.strength], [6, 5, 4]); eq(c.health.max, 8); eq(X.powerDisabled(c, c.powers[0]), false); eq(c.resolve.value, 2);
});
t("drawback:Super Suit", "no suit: physical attributes halved and powers off; broken + roll 6 damages the suit", () => {
  const c = mk({ attrs: { fighting: 6, agility: 5, strength: 4 }, health: { value: 8, max: 8 }, drawbacks: [dr("Super Suit", "Cutting-edge inventions")], powers: [{ name: "Blast", level: "major", boosts: [], limits: [], source: "Cutting-edge inventions" }], flags: { suitOff: true } });
  drawback("Super Suit").prepare(c, {}); eq([c.attrs.fighting, c.attrs.agility, c.attrs.strength], [3, 3, 2]); eq(X.powerDisabled(c, c.powers[0]), true);
  const api = mkApi([c]); const o = drawback("Super Suit").offers(c, st(api), { api }); eq(o[0].id, "don-suit"); o[0].run(st(api), c);
  eq(c.attrs.fighting, 6); eq(X.powerDisabled(c, c.powers[0]), false);
  /* broken, d6 = 6 (rng 0.99) damages the suit; 0.5 -> 4 does not */
  const api6 = mkApi([c], { rng: () => 0.99 }); drawback("Super Suit").onBroken(c, st(api6), { api: api6 });
  eq(c.flags.suitDamaged, true); eq(c.attrs.fighting, 3); eq(X.powerDisabled(c, c.powers[0]), true);
  const api1 = mkApi([c], { script: [1] }); const r = drawback("Super Suit").offers(c, st(api1), { api: api1 }); eq(r[0].id, "repair-suit"); r[0].run(st(api1), c); eq(c.flags.suitDamaged, false);
  const ok2 = mk({ drawbacks: [dr("Super Suit")], powers: [] }); drawback("Super Suit").prepare(ok2, {}); const apiN = mkApi([ok2], { rng: () => 0.5 }); drawback("Super Suit").onBroken(ok2, st(apiN), { api: apiN }); eq(!!ok2.flags.suitDamaged, false);
});

/* ================================================================= 3. gear */
/* independent copy of the book tables (ch.4): [bonus, damage, [min,max]|null, sharp, specials] */
const BOOK = {
  "Blunt melee weapon": [1, 2, null, false, []], "Sharp melee weapon": [1, 2, null, true, []], "Pepper Spray": [2, 1, [0, 0], false, ["stun"]], "Taser": [1, 2, [0, 0], false, ["stun"]],
  "Handgun": [1, 2, [0, 1], true, []], "Shotgun": [2, 2, [0, 1], false, []], "Submachine gun": [1, 2, [0, 2], true, ["fullAuto"]], "Hunting rifle": [1, 3, [1, 8], true, []],
  "Assault rifle": [1, 3, [0, 4], true, ["fullAuto"]], "Sniper rifle": [2, 3, [1, 10], true, ["noMovement"]], "Plasma rifle": [2, 3, [0, 3], false, ["fullAuto"]],
  "Hand grenade": [0, 3, [0, 1], false, ["singleUse", "area"]], "Machinegun": [2, 3, [1, 6], true, ["fullAuto", "noMovement"]], "Rocket launcher": [0, 5, [1, 4], false, ["singleUse", "area"]],
  "Autocannon": [2, 4, [1, 10], true, ["fullAuto"]], "Tank cannon": [1, 6, [1, 20], false, ["area"]], "Plasma cannon": [2, 7, [1, 8], false, []], "Flamethrower": [1, 2, [0, 1], false, ["area"]],
  "Tactical missile launcher": [2, 7, [1, 30], false, ["area"]], "Air-to-air missile launcher": [2, 6, [1, 100], false, []],
};
for (const [name, [bonus, damage, range, sharp, spec]] of Object.entries(BOOK)) {
  t(`gear:${name}`, `Bonus ${bonus}, Damage ${damage}, Range ${range ? range.join("/") : "-"}, sharp ${sharp}`, () => {
    const p = X.weaponProfile({ name, kind: "weapon" });
    eq([p.bonus, p.damage, p.sharp], [bonus, damage, sharp]);
    eq(range ? p.range : null, range); /* melee profiles have range [0,0] but table range null */
    if (!range) eq(p.kind, "slugfest"); else eq(p.kind, "shooting");
    eq(p.stun, spec.includes("stun")); eq(p.fullAuto, spec.includes("fullAuto")); eq(p.noMovement, spec.includes("noMovement")); eq(p.singleUse, spec.includes("singleUse")); eq(p.area, spec.includes("area"));
    /* offer exists and fires a hit with the table damage against an unarmoured target 2 zones... use zone A */
    const onlyAlt = { ground: 0, aerial: 1, space: 3 }[X.WEAPONS[name].only] ?? 0;
    const c = mk({ gear: [{ name, kind: "weapon" }] }), e = mk({ side: "enemy", alt: onlyAlt }), api = mkApi([c, e], { script: [1] });
    const o = gear(name).offers(c, st(api), { item: c.gear[0] }); eq(o.length, 1); eq(o[0].cost, "full");
    eq(o[0].range, range ?? [0, 0]);
    const r = o[0].run(st(api), c, e);
    if (range && range[0] > 0) eq(api.rolls[0].raw, 4 + bonus - 3); else eq(api.rolls[0].raw, (range ? 4 : 4) + bonus);
    const dmg = api.hits.find((h) => h.t === e); eq(dmg.hit.amount, damage); eq(dmg.hit.sharp, sharp);
    if (spec.includes("singleUse")) { eq(c.gear[0].spent, true); eq(gear(name).offers(c, st(api), { item: c.gear[0] }).length, 0); }
  });
}
t("gear:Hand grenade", "area effect hits everyone in the zone including allies", () => {
  const c = mk({ gear: [{ name: "Hand grenade", kind: "weapon" }] }), e1 = mk({ side: "enemy", zone: "B" }), e2 = mk({ side: "enemy", zone: "B" }), ally = mk({ zone: "B" }), api = mkApi([c, e1, e2, ally], { script: [1] });
  gear("Hand grenade").offers(c, st(api), { item: c.gear[0] })[0].run(st(api), c, e1);
  eq(api.hits.map((h) => h.t.id).sort(), [e1.id, e2.id, ally.id].sort()); eq(api.hits.every((h) => h.hit.amount === 3), true);
});
t("gear:Submachine gun", "full auto: -1 die per extra target in the zone", () => {
  const c = mk({ gear: [{ name: "Submachine gun", kind: "weapon" }], attrs: { agility: 6 } }), e1 = mk({ side: "enemy" }), e2 = mk({ side: "enemy" }), e3 = mk({ side: "enemy" }), api = mkApi([c, e1, e2, e3], { script: [1] });
  gear("Submachine gun").offers(c, st(api), { item: c.gear[0] })[0].run(st(api), c, e1);
  const n = api.hits.length; tr(n >= 2); eq(api.rolls[0].raw, 6 + 1 - (n - 1));
});
t("gear:Taser", "STUN effect: damaged target must pass a PRESENCE roll or miss its turn", () => {
  const c = mk({ gear: [{ name: "Taser", kind: "weapon" }] }), e = mk({ side: "enemy" }), api = mkApi([c, e], { script: [1, 0] });
  gear("Taser").offers(c, st(api), { item: c.gear[0] })[0].run(st(api), c, e); eq(e.statuses.map((s) => s.id), ["stunned"]);
  const e2 = mk({ side: "enemy", armor: 2 }), api2 = mkApi([c, e2], { script: [1] }); gear("Taser").offers(c, st(api2), { item: c.gear[0] })[0].run(st(api2), c, e2); eq(e2.statuses.length, 0);
});
t("gear:Pepper Spray", "1 damage, STUN only if damage gets through", () => {
  const c = mk({ gear: [{ name: "Pepper Spray", kind: "weapon" }] }), e = mk({ side: "enemy" }), api = mkApi([c, e], { script: [1, 0] });
  gear("Pepper Spray").offers(c, st(api), { item: c.gear[0] })[0].run(st(api), c, e); eq(e.statuses.map((s) => s.id), ["stunned"]);
  const arm = mk({ side: "enemy", armor: 1 }), api2 = mkApi([c, arm], { script: [1] }); gear("Pepper Spray").offers(c, st(api2), { item: c.gear[0] })[0].run(st(api2), c, arm); eq(arm.statuses.length, 0);
});
t(["gear:Sniper rifle", "gear:Machinegun"], "no-movement weapons are not offered after moving", () => {
  for (const n of ["Sniper rifle", "Machinegun"]) { const c = mk({ gear: [{ name: n, kind: "weapon" }], flags: { movedThisRound: true } }); eq(gear(n).offers(c, st(mkApi([c])), { item: c.gear[0] }).length, 0); }
});
t("gear:Autocannon", "vehicle weapon: +2, damage 4, range 1/10, full auto, sharp", () => { const p = X.weaponProfile({ name: "Autocannon" }); eq([p.bonus, p.damage, p.range, p.fullAuto, p.sharp], [2, 4, [1, 10], true, true]); });
t(["gear:Tactical missile launcher", "gear:Air-to-air missile launcher", "gear:Ship laser", "gear:Turbolaser battery", "gear:Energy torpedo"], "altitude restrictions of vehicle weapons", () => {
  const ground = mk({ side: "enemy", alt: 0 }), air = mk({ side: "enemy", alt: 1 }), orbit = mk({ side: "enemy", alt: 3 });
  const f = (n, e) => { const c = mk({ gear: [{ name: n }] }); return gear(n).offers(c, st(mkApi([c, e])), { item: c.gear[0] })[0].valid(null, c, e); };
  eq([f("Tactical missile launcher", ground), f("Tactical missile launcher", air)], [true, false]);
  eq([f("Air-to-air missile launcher", ground), f("Air-to-air missile launcher", air)], [false, true]);
  for (const n of ["Ship laser", "Turbolaser battery", "Energy torpedo"]) eq([f(n, ground), f(n, orbit)], [false, true]);
  eq([X.WEAPONS["Ship laser"].bonus, X.WEAPONS["Ship laser"].damage, X.WEAPONS["Turbolaser battery"].bonus, X.WEAPONS["Turbolaser battery"].damage, X.WEAPONS["Energy torpedo"].bonus, X.WEAPONS["Energy torpedo"].damage], [1, 8, 2, 9, 1, 10]);
});
t(["gear:Cruise missile", "gear:Nuclear missile"], "strategic weapons: Damage 9 / 12, never offered in battle", () => {
  eq([X.WEAPONS["Cruise missile"].damage, X.WEAPONS["Nuclear missile"].damage], [9, 12]);
  const c = mk({ gear: [{ name: "Cruise missile" }, { name: "Nuclear missile" }] }); eq(gear("Cruise missile").offers(c, st(mkApi([c])), { item: c.gear[0] }), []); eq(gear("Nuclear missile").offers(c, st(mkApi([c])), { item: c.gear[1] }), []);
});
t("gear:Smoke grenade", "no damage, single use, 0/1; no offer (no vision model)", () => { const s = X.WEAPONS["Smoke grenade"]; eq([s.damage, s.range, s.singleUse], [0, [0, 1], true]); const c = mk({ gear: [{ name: "Smoke grenade" }] }); eq(gear("Smoke grenade").offers(c, st(mkApi([c])), { item: c.gear[0] }), []); });
t("gear:Flamethrower", "area effect, Intensity 9 fire noted", () => { eq(X.WEAPONS["Flamethrower"].fire, 9); });
t("gear:Sharp melee weapon", "Deadly Strike makes unarmed attacks sharp", () => { const c = mk({ flags: { sharpSlugfest: true } }); eq(X.unarmedProfile(c).sharp, true); });
/* unarmed damage = half STRENGTH rounded up (ch.2); a weapon REPLACES it */
t("gear:Blunt melee weapon", "weapon damage replaces slugfest damage (STR 8 -> 4 unarmed, weapon 2)", () => { const c = mk({ attrs: { strength: 8 }, gear: [{ name: "Blunt melee weapon" }] }); eq(X.unarmedProfile(c).damage, 4); eq(X.weaponProfile(c.gear[0]).damage, 2); });

/* armor */
for (const [name, rating, pens] of [["Kevlar vest", 1, {}], ["Riot gear", 2, { intuition: -2 }], ["Archaic armor", 2, { agility: -2, intuition: -2 }]]) {
  t(`gear:${name}`, `Armor ${rating}, dice penalties ${JSON.stringify(pens)}`, () => {
    const c = mk({ gear: [{ name, kind: "armor" }] }), ctx = { item: c.gear[0] };
    eq(gear(name).armorBonus(c, { amount: 3 }, ctx), rating);
    for (const a of ["fighting", "agility", "strength", "reason", "intuition", "presence"]) eq(gear(name).diceBonus(c, { kind: "other", attr: a }, ctx), pens[a] ?? 0, a);
  });
}
t(["gear:Kevlar vest", "gear:Riot gear"], "only the best worn armor counts", () => {
  const c = mk({ gear: [{ name: "Kevlar vest", kind: "armor" }, { name: "Riot gear", kind: "armor" }] });
  eq(gear("Kevlar vest").armorBonus(c, {}, { item: c.gear[0] }), 0); eq(gear("Riot gear").armorBonus(c, {}, { item: c.gear[1] }), 2);
  eq(rollBonus(c, { kind: "other", attr: "intuition" }), -2); /* one penalty, not two */
});

/* tools */
const TOOL_BOOK = { "Tools, general": ["reason", 1, "repair"], "Tools, armor": ["reason", 2, "repair-armor"], "Tools, weapons": ["reason", 2, "repair-weapon"], "Tools, ground vehicle": ["reason", 2, "repair-ground-vehicle"],
  "Tools, aerial vehicle": ["reason", 2, "repair-aerial-vehicle"], "First aid kit": ["reason", 1, "stabilize"], "Laboratory instruments": ["reason", 2, "lab"], "Drone, personal": ["intuition", 2, "observe"],
  "Supercomputer": ["reason", 2, "computer"], "Binoculars": ["intuition", 2, "spot-distance"] };
for (const [name, [attr, bonus, purpose]] of Object.entries(TOOL_BOOK)) {
  t(`gear:${name}`, `+${bonus} dice to ${attr} rolls (${purpose})`, () => {
    const c = mk({ gear: [{ name, kind: "tool" }] });
    eq(rollBonus(c, { kind: "other", attr, purpose }), bonus); eq(rollBonus(c, { kind: "other", attr, purpose: "something-else" }), 0);
  });
}
t("gear:Medical instruments", "+2 dice to stabilize, only with the Medic talent", () => {
  const w = mk({ talents: ["Medic"], gear: [{ name: "Medical instruments", kind: "tool" }] }), wo = mk({ gear: [{ name: "Medical instruments", kind: "tool" }] });
  eq(rollBonus(wo, { kind: "other", attr: "reason", purpose: "stabilize" }), 0);
  eq(rollBonus(w, { kind: "other", attr: "reason", purpose: "stabilize" }), 2 + 2); /* +2 Medic talent, +2 instruments */
});
t(["gear:First aid kit", "gear:Medical instruments"], "best tool for a purpose counts once", () => {
  const c = mk({ talents: ["Medic"], gear: [{ name: "First aid kit" }, { name: "Medical instruments" }] });
  eq(rollBonus(c, { kind: "other", attr: "reason", purpose: "stabilize" }), 2 + 2);
});
t("gear:Comic book collection", "recover 1 Resolve once per day", () => { const c = mk({ gear: [{ name: "Comic book collection" }] }); gear("Comic book collection").prepare(c, { item: c.gear[0] }); eq(c.flags.comicBookResolve, 1); });
t([], "inert gear constants: Handcuffs -2, Electronic restraints -3, Nano tracer -3", () => { eq([X.INERT_GEAR["Handcuffs"].breakFree, X.INERT_GEAR["Electronic restraints"].breakFree, X.INERT_GEAR["Nano tracer"].detect], [-2, -3, -3]); });
t([], "gear pack numbers match the book tables (bonus/damage/range/cost)", () => {
  const diffs = [];
  for (const g of gearItems) {
    const w = X.WEAPONS[g.name];
    if (w && g.auto?.baseDamage !== undefined) {
      if (g.auto.rollBonus !== w.bonus && !(w.bonus === 0 && g.auto.rollBonus === 0)) diffs.push(`${g.name} bonus ${g.auto.rollBonus}/${w.bonus}`);
      if (g.auto.baseDamage !== w.damage) diffs.push(`${g.name} damage`);
      if (w.range && !w.only && (g.auto.minRange !== w.range[0] || g.auto.maxRange !== w.range[1])) diffs.push(`${g.name} range`);
    }
    const spec = w ?? X.ARMORS[g.name] ?? X.TOOLS[g.name];
    if (spec && spec.cost !== g.cost) diffs.push(`${g.name} cost ${g.cost}/${spec.cost}`);
  }
  eq(diffs, []);
});

/* ================================================================= 4. generic boosts / limits */
t("boost:Impervious", "crits only count from 12, immune to Deadly Hit", () => { const c = mk(); boost("Impervious").prepare(c, {}); boost("Impervious").prepare(c, {}); eq(c.flags.critImmuneBelow, 12); eq(c.flags.immuneStunts, ["deadly-hit"]); });
t("boost:Plasticity", "Armor 3 vs kinetic, 0 vs fire/electricity", () => {
  const c = mk(); eq(boost("Plasticity").armorBonus(c, { amount: 4 }), 3); eq(boost("Plasticity").armorBonus(c, { amount: 4, element: "kinetic" }), 3);
  eq(boost("Plasticity").armorBonus(c, { amount: 4, element: "fire" }), 0); eq(boost("Plasticity").armorBonus(c, { amount: 4, element: "electricity" }), 0);
});
t("boost:Deadly Strike", "slugfest attacks are sharp", () => {
  const c = mk({ powers: [{ name: "Strike", level: "major", boosts: ["Deadly Strike"], limits: [] }] }), e = mk({ side: "enemy" }), api = mkApi([c, e], { script: [1] });
  boost("Deadly Strike").prepare(c, {}); X.runAttack(st(api), c, e, X.unarmedProfile(c)); eq(api.hits[0].hit.sharp, true);
});
t("boost:Piercing Strike", "1 stress ignores armor on a slugfest hit", () => {
  const c = mk(), tgt = mk({ side: "enemy", armor: 3 }), api = mkApi([c, tgt]);
  const o = boost("Piercing Strike").stuntBonus(c, { kind: "attack", attackKind: "slugfest" }, {}); eq(o.length, 1); eq([o[0].cost, o[0].stress], [0, 1]);
  const ar = { hit: { amount: 4, bypassArmor: false } }; o[0].apply(st(api), ar, api); eq(ar.hit.bypassArmor, true); eq(c.resolve.value, 4);
  eq(boost("Piercing Strike").stuntBonus(c, { kind: "attack", attackKind: "shooting" }, {}).length, 0);
  const m = mk({ powers: [{ name: "Strike", level: "major", boosts: ["Piercing Strike"], limits: [] }], attrs: { strength: 4 } }), api2 = mkApi([m, tgt], { script: [2] });
  X.runAttack(st(api2), m, tgt, X.unarmedProfile(m)); eq(api2.hits[0].hit.bypassArmor, true); eq(api2.hits[0].taken, 4); /* damage 2 doubled by the spare 6, armor 3 ignored */
  const api3 = mkApi([m, tgt], { script: [1] }); X.runAttack(st(api3), m, tgt, X.unarmedProfile(m)); eq(api3.hits[0].taken, 2); eq(m.resolve.value, 3);
});
t("boost:Toxic Strike", "damaging slugfest hit poisons; 1 damage ignoring armor until a STRENGTH save", () => {
  const c = mk(), e = mk({ side: "enemy", armor: 4, health: { value: 6, max: 6 } }), api = mkApi([c, e]);
  boost("Toxic Strike").onAttackResolved(c, { profile: { kind: "slugfest" }, hits: [{ target: e, taken: 2 }] }, st(api), {}); eq(e.statuses[0].id, "toxic");
  api.script = [0]; boost("Toxic Strike").onRoundStart(c, st(api), {}); eq(e.health.value, 5); eq(api.hits[0].hit.bypassArmor, true);
  api.script = [1]; boost("Toxic Strike").onRoundStart(c, st(api), {}); eq(e.statuses.length, 0);
  boost("Toxic Strike").onAttackResolved(c, { profile: { kind: "shooting" }, hits: [{ target: e, taken: 2 }] }, st(api), {}); eq(e.statuses.length, 0);
});
t("boost:Sudden Strike", "1 stress quick interrupt slugfest attack on the attacker", () => {
  const c = mk({ attrs: { strength: 6 } }), a = mk({ side: "enemy" }), api = mkApi([c, a], { script: [1] });
  const o = boost("Sudden Strike").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a }, { api }); eq(o.length, 1); eq([o[0].cost, o[0].stress], ["quick", 1]);
  o[0].run(st(api), c); eq(c.resolve.value, 4); eq(api.hits[0].hit.amount, 3);
  eq(boost("Sudden Strike").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a }, { api }).length, 0);
});
t("boost:Quick Blast", "1 stress quick interrupt shooting attack on the shooter", () => {
  const c = mk({ gear: [{ name: "Handgun", kind: "weapon" }] }), a = mk({ side: "enemy", zone: "A" }), api = mkApi([c, a], { script: [1] });
  const o = boost("Quick Blast").interrupts(c, st(api), { type: "attacked", kind: "shooting", attacker: a }, { api }); eq(o.length, 1); eq([o[0].cost, o[0].stress], ["quick", 1]);
  o[0].run(st(api), c); eq(c.resolve.value, 4); eq(api.hits[0].hit.amount, 2);
  eq(boost("Quick Blast").interrupts(c, st(api), { type: "attacked", kind: "slugfest", attacker: a }, { api }).length, 0);
});
t("limit:Item Dependent", "lost item halves the three best attributes", () => {
  const c = mk({ attrs: { fighting: 6, agility: 5, strength: 4, reason: 3, intuition: 2, presence: 1 }, flags: { itemLost: true } });
  getModel("limit", "Item Dependent").prepare(c, {}); eq([c.attrs.fighting, c.attrs.agility, c.attrs.strength, c.attrs.reason], [3, 3, 2, 3]);
});
t("source:*", "36 power sources are data only", () => { eq(X.POWER_SOURCES.length, 36); eq(X.SOURCE_MODEL.modelled, "full"); });

/* ================================================================= coverage file */
const key = (kind, name) => `${kind}:${name}`;
const items = [];
for (const x of catalog.talents) items.push(["talent", x.name, getModel("talent", x.name)]);
for (const x of catalog.drawbacks) items.push(["drawback", x.name, getModel("drawback", x.name)]);
for (const g of gearItems) items.push(["gear", g.name, getModel("gear", g.name)]);
for (const n of X.GENERIC_BOOSTS) items.push(["boost", n, getModel("boost", n)]);
for (const n of X.GENERIC_LIMITS) items.push(["limit", n, getModel("limit", n)]);
const cov = {};
for (const [kind, name, m] of items) {
  const tests = (covers.get(key(kind, name)) ?? []);
  cov[key(kind, name)] = { modelled: m.modelled, ignored: m.ignored ?? [], notes: m.notes ?? "", needs: m.needs ?? [], tests };
}
for (const s of X.POWER_SOURCES) cov[key("source", s)] = { modelled: "full", ignored: X.SOURCE_MODEL.ignored, notes: X.SOURCE_MODEL.notes, needs: ["registry has no 'source' kind: consumers use power.source strings and powerDisabled()"], tests: covers.get("source:*") ?? [] };
const file = join(here, "..", "..", "effects", "talents-drawbacks-gear.coverage.json");
if (process.argv.includes("--write-coverage")) { writeFileSync(file, JSON.stringify(cov, null, 1) + "\n"); console.log("wrote", file, Object.keys(cov).length, "entries"); }
else {
  if (!existsSync(file)) { fail++; console.log("FAIL coverage file missing (run with --write-coverage)"); }
  else {
    const have = JSON.parse(readFileSync(file, "utf8"));
    ok(JSON.stringify(Object.keys(have).sort()) === JSON.stringify(Object.keys(cov).sort()), "coverage file lists exactly the items of this area");
    for (const [k, v] of Object.entries(cov)) {
      const h = have[k]; if (!h) continue;
      if (h.modelled !== v.modelled) { fail++; console.log("FAIL coverage modelled mismatch", k); }
      if (v.modelled !== "none" && !(h.tests?.length)) { fail++; console.log("FAIL modelled item without a test:", k); }
      for (const n of h.tests ?? []) if (!ran.has(n)) { fail++; console.log("FAIL coverage cites unknown test", k, n); }
    }
  }
}
const tally = {}; for (const v of Object.values(cov)) tally[v.modelled] = (tally[v.modelled] ?? 0) + 1;
console.log("coverage:", JSON.stringify(tally), "items:", Object.keys(cov).length);
console.log(fail ? `\n${fail} FAILED` : "\nall passed");
process.exit(fail ? 1 : 0);
