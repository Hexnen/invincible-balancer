// run: node engine/test/effects/test-modification-movement-sensory.mjs
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { reg, getModel } from "../../effects/registry.mjs";
import register, { POWER_MODELS, BOOST_NAMES, LIMIT_NAMES } from "../../effects/modification-movement-sensory.mjs";
import { makeMap, distance as zdist, ALT } from "../../zones.mjs";
import { setSlugfestSource } from "../../effects/shared.mjs";

register(reg);
const here = dirname(fileURLToPath(import.meta.url));

let fail = 0;
const passed = new Set();
function t(keys, desc, fn) {
  const name = `${[].concat(keys).join(" + ")}: ${desc}`;
  try { fn(); passed.add(name); console.log("ok  ", name); } catch (e) { fail++; console.log("FAIL", name, "->", e.message); }
}
const eq = (a, b, m = "") => { if (a !== b) throw new Error(`${m} expected ${b}, got ${a}`); };
const truthy = (v, m = "") => { if (!v) throw new Error(`${m} expected truthy`); };

/* ---------- fixtures ---------- */
const ATTRS = { fighting: 5, agility: 5, strength: 6, reason: 4, intuition: 4, presence: 4 };
function mk(id, side, zone, over = {}) {
  return {
    id, name: id, side, kind: "hero", attrs: { ...ATTRS, ...(over.attrs ?? {}) }, health: { value: 10, max: 10 }, resolve: { value: 6, max: 6 }, armor: 0, huge: false, minions: null,
    zone, alt: 0, speed: 1, slugfestBonus: 0, slugfestDamageOverride: null, powers: [], talents: [], drawbacks: [], gear: [],
    turn: { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }, statuses: [], crits: [], broken: false, stressedOut: false, dead: false, flags: {}, stats: {}, ...over, attrs: { ...ATTRS, ...(over.attrs ?? {}) },
  };
}
function line(n, zoneOver = () => ({}), borderOver = () => ({})) {
  const zones = Array.from({ length: n }, (_, i) => ({ id: `Z${i}`, ...zoneOver(i) }));
  const borders = Array.from({ length: n - 1 }, (_, i) => ({ a: `Z${i}`, b: `Z${i + 1}`, ...borderOver(i) }));
  return makeMap(zones, borders);
}
function world(map, units, { sixes = 1 } = {}) {
  const state = { map, units, round: 1, hazard: false };
  const log = { rolls: [], hits: [], heals: [], stress: [], recovers: [], granted: [] };
  const sx = typeof sixes === "function" ? sixes : () => sixes;
  const api = {
    rng: () => 0.5,
    roll(c, pool, o = {}) { log.rolls.push({ id: c.id, pool, ...o }); const s = sx(c, pool, o); return { sixes: s, ones: 0, stress: 0, dice: [] }; },
    hit(tg, h) { const taken = Math.max(0, h.amount - (h.bypassArmor ? 0 : tg.armor)); tg.health.value = Math.max(0, tg.health.value - taken); log.hits.push({ to: tg.id, ...h, taken }); return { taken, broken: tg.health.value === 0 }; },
    stress(c, n) { log.stress.push([c.id, n]); c.resolve.value = Math.max(0, c.resolve.value - n); if (c.resolve.value === 0) c.stressedOut = true; },
    heal(c, n) { log.heals.push([c.id, n]); c.health.value = Math.min(c.health.max, c.health.value + n); },
    recoverResolve(c, n) { log.recovers.push([c.id, n]); c.resolve.value = Math.min(c.resolve.max, c.resolve.value + n); },
    move(c, z) { c.zone = z; }, setAlt(c, a) { c.alt = a; },
    addStatus(c, s) { c.statuses.push({ ...s }); }, hasStatus: (c, id) => c.statuses.some((s) => s.id === id),
    removeStatus(c, id) { c.statuses = c.statuses.filter((s) => s.id !== id); },
    enemiesOf: (c) => units.filter((u) => u.side !== c.side && !u.dead), alliesOf: (c) => units.filter((u) => u.side === c.side && u !== c && !u.dead),
    inZone: (z) => units.filter((u) => u.zone === z), distance: (a, b) => zdist(map, a, b),
    grantAction(c, k) { log.granted.push([c.id, k]); }, log() {},
  };
  state.api = api;
  return { state, api, log };
}
const pw = (name, level = "basic", boosts = [], limits = [], source) => ({ name, level, boosts, limits, source });
const ctxOf = (p, api, item) => ({ level: p.level, boosts: p.boosts, limits: p.limits, item, api });
function setup(c, p, api, item) { const m = getModel("power", p.name); c.powers.push(p); const ctx = ctxOf(p, api, item); m.prepare?.(c, ctx); return { m, ctx }; }
const offerById = (offers, id) => offers.find((o) => o.id === id);

/* ======================= MOVEMENT TABLE ======================= */
const TABLE = [[2, 4], [4, 8], [8, 16], [16, 32]];
const LEVELS = ["basic", "major", "massive", "monstrous"];
for (const [name, idp, mode] of [["Flight", "fly", "move"], ["Super-Speed", "run"], ["Leaping", "leap"], ["Teleportation", "tele"]]) {
  LEVELS.forEach((lv, i) => {
    t(`power:${name}`, `${lv}: ${TABLE[i][0]} zones per action, ${TABLE[i][1]} with 1 stress`, () => {
      const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z39");
      const w = world(line(40), [hero, foe]);
      const { m, ctx } = setup(hero, pw(name, lv), w.api);
      const offers = m.offers(hero, w.state, ctx);
      const base = offerById(offers, `${idp}-base-quick`), boost = offerById(offers, `${idp}-boost-quick`);
      eq(base.stress, 0); eq(boost.stress, 1); eq(base.cost, "quick");
      const r1 = base.run(w.state, hero, foe, w.api);
      eq(r1.moved, TABLE[i][0], "base");
      hero.zone = "Z0";
      const r2 = boost.run(w.state, hero, foe, w.api);
      eq(r2.moved, TABLE[i][1], "boost");
      eq(hero.flags.moveZones.base, TABLE[i][0], "flag base"); eq(hero.flags.moveZones.boosted, TABLE[i][0] * 2, "flag boosted");
    });
  });
}
t("power:Flight", "full action offered when the quick action is spent", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9"); (hero.turn.quick = 0, hero.turn.spentQuick = 1);
  const w = world(line(10), [hero, foe]); const { m, ctx } = setup(hero, pw("Flight"), w.api);
  const o = m.offers(hero, w.state, ctx); truthy(offerById(o, "fly-base-full")); eq(offerById(o, "fly-base-quick"), undefined);
});
t("power:Flight", "boosted offer scores below zero when the plain move already reaches the target", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z2");
  const w = world(line(10), [hero, foe]); const { m, ctx } = setup(hero, pw("Flight"), w.api);
  const o = m.offers(hero, w.state, ctx);
  truthy(offerById(o, "fly-base-quick").score(w.state, hero, foe) > 0); eq(offerById(o, "fly-boost-quick").score(w.state, hero, foe), -1);
});
t("power:Flight", "flies over a wall; ends elevated next to an elevated enemy", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z2", { alt: 1 });
  const w = world(line(5, () => ({}), (i) => (i === 0 ? { open: false, armor: 3 } : {})), [hero, foe]); const { m, ctx } = setup(hero, pw("Flight"), w.api);
  const r = offerById(m.offers(hero, w.state, ctx), "fly-base-quick").run(w.state, hero, foe, w.api);
  eq(hero.zone, "Z2"); eq(hero.alt, 1); eq(r.moved, 2);
});
t("power:Flight", "sky high is a full action (zones.altitudeCost); orbit needs Life Support", () => {
  const hero = mk("h", "friendly", "Z0"), sky = mk("e", "enemy", "Z0", { alt: ALT.sky }), orb = mk("o", "enemy", "Z0", { alt: ALT.orbit });
  const w = world(line(5), [hero, sky]); const { m, ctx } = setup(hero, pw("Flight"), w.api);
  const o = offerById(m.offers(hero, w.state, ctx), "fly-alt-2"); eq(o.cost, "full"); o.run(w.state, hero, sky, w.api); eq(hero.alt, 2);
  const h2 = mk("h2", "friendly", "Z0"); const w2 = world(line(5), [h2, orb]); const s2 = setup(h2, pw("Flight"), w2.api);
  eq(offerById(s2.m.offers(h2, w2.state, s2.ctx), "fly-alt-3"), undefined, "no orbit without life support");
  h2.flags.lifeSupport = true; truthy(offerById(s2.m.offers(h2, w2.state, s2.ctx), "fly-alt-3"), "orbit with life support");
});
t("power:Flight", "from sky high a full action brings the flyer down to the enemy's altitude", () => {
  const hero = mk("h", "friendly", "Z0", { alt: ALT.sky }), foe = mk("e", "enemy", "Z0", { alt: 1 });
  const w = world(line(5), [hero, foe]); const { m, ctx } = setup(hero, pw("Flight"), w.api);
  const o = offerById(m.offers(hero, w.state, ctx), "fly-alt-1"); eq(o.cost, "full"); o.run(w.state, hero, foe, w.api); eq(hero.alt, 1);
});
t(["power:Flight", "limit:Gliding"], "Gliding: never ends higher than it started, no sky offers, lands at the end of a turn without a flight move", () => {
  const hero = mk("h", "friendly", "Z0", { alt: 1 }), foe = mk("e", "enemy", "Z5", { alt: 0 }), sky = mk("s", "enemy", "Z5", { alt: 2 });
  const w = world(line(8), [hero, foe, sky]); const { m, ctx } = setup(hero, pw("Flight", "basic", [], ["Gliding"]), w.api);
  const o = m.offers(hero, w.state, ctx);
  eq(o.filter((x) => x.id.startsWith("fly-alt")).length, 0);
  m.onTurnStart(hero, w.state, ctx); m.onTurnEnd(hero, w.state, ctx); eq(hero.alt, 0, "landed");
  hero.alt = 1; m.onTurnStart(hero, w.state, ctx); offerById(o, "fly-base-quick").run(w.state, hero, foe, w.api); m.onTurnEnd(hero, w.state, ctx); eq(hero.alt, 1, "moved, so it may stay in the air");
  const h2 = mk("h2", "friendly", "Z0", { alt: 0 }), up = mk("u", "enemy", "Z2", { alt: 1 });
  const w2 = world(line(8), [h2, up]); const s2 = setup(h2, pw("Flight", "basic", [], ["Gliding"]), w2.api);
  offerById(s2.m.offers(h2, w2.state, s2.ctx), "fly-base-quick").run(w2.state, h2, up, w2.api); eq(h2.alt, 0, "cannot gain height");
});
t(["power:Leaping"], "+2 dice on a charge, none on other attacks", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const { m, ctx } = setup(hero, pw("Leaping"), w.api);
  eq(m.diceBonus(hero, { kind: "attack", attackerKind: "charge" }, ctx), 2); eq(m.diceBonus(hero, { kind: "attack", attackerKind: "slugfest" }, ctx), 0);
  eq(hero.flags.chargeElevated, true);
});
t(["power:Swimming", "boost:Fast Swimmer"], "2/4 zones, Fast Swimmer 4/8, only through water", () => {
  const water = (i) => (i <= 12 ? { terrain: "water" } : {});
  for (const [boosts, n2, n4] of [[[], 2, 4], [["Fast Swimmer"], 4, 8]]) {
    const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z12");
    const w = world(line(20, water), [hero, foe]); const { m, ctx } = setup(hero, pw("Swimming", "basic", boosts), w.api);
    const o = m.offers(hero, w.state, ctx);
    eq(offerById(o, "swim-base-quick").run(w.state, hero, foe, w.api).moved, n2); hero.zone = "Z0";
    eq(offerById(o, "swim-boost-quick").run(w.state, hero, foe, w.api).moved, n4);
  }
  const hero = mk("h", "friendly", "Z0"), land = mk("e", "enemy", "Z18"); const w = world(line(20, water), [hero, land]); const { m, ctx } = setup(hero, pw("Swimming", "basic", ["Fast Swimmer"]), w.api);
  offerById(m.offers(hero, w.state, ctx), "swim-boost-quick").run(w.state, hero, land, w.api); eq(hero.zone, "Z8", "8 zones, still in water");
  const far = mk("f", "enemy", "Z19"); hero.zone = "Z10"; offerById(m.offers(hero, w.state, ctx), "swim-boost-quick").run(w.state, hero, far, w.api); eq(hero.zone, "Z12", "stops at the shore");
});
t(["power:Swinging", "boost:Fast Swinging", "limit:Brachiation"], "2/4 zones, Fast 4/8, anchors only; Brachiation needs an anchor zone itself and cannot pull", () => {
  const open = (i) => (i >= 3 && i <= 5 ? { elevatedPossible: false } : {});
  let hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9"), w = world(line(10, open), [hero, foe]); let s = setup(hero, pw("Swinging"), w.api);
  let o = s.m.offers(hero, w.state, s.ctx);
  eq(offerById(o, "swing-base-quick").run(w.state, hero, foe, w.api).moved, 2); hero.zone = "Z0";
  eq(offerById(o, "swing-boost-quick").run(w.state, hero, foe, w.api).moved, 3, "Z4 has no anchor next to it, so 3 zones to Z3"); eq(hero.zone, "Z3");
  hero = mk("h", "friendly", "Z0"); foe = mk("e", "enemy", "Z9"); w = world(line(10, () => ({})), [hero, foe]); s = setup(hero, pw("Swinging", "basic", ["Fast Swinging"]), w.api);
  o = s.m.offers(hero, w.state, s.ctx);
  eq(offerById(o, "swing-base-quick").run(w.state, hero, foe, w.api).moved, 4); hero.zone = "Z0"; eq(offerById(o, "swing-boost-quick").run(w.state, hero, foe, w.api).moved, 8);
  hero = mk("h", "friendly", "Z0"); foe = mk("e", "enemy", "Z9"); w = world(line(10, open), [hero, foe]); s = setup(hero, pw("Swinging", "basic", [], ["Brachiation"]), w.api);
  o = s.m.offers(hero, w.state, s.ctx);
  eq(offerById(o, "swing-boost-quick").run(w.state, hero, foe, w.api).moved, 2, "Z3 is not an anchor itself: stops at Z2"); eq(offerById(o, "swing-pull"), undefined);
});
t(["power:Swinging"], "pull: full action, shooting-style opposed roll, no damage, moves the target into the swinger's zone", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z1"); const w = world(line(4), [hero, foe], { sixes: (c) => (c.id === "h" ? 2 : 1) });
  const s = setup(hero, pw("Swinging"), w.api); const o = offerById(s.m.offers(hero, w.state, s.ctx), "swing-pull");
  eq(o.cost, "full"); o.run(w.state, hero, foe, w.api); eq(foe.zone, "Z0"); eq(w.log.hits.length, 0);
});
t(["power:Burrowing", "boost:Tunneling"], "2/4 zones through walls; Tunneling leaves the crossed borders open", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9");
  const w = world(line(10, () => ({}), (i) => (i === 1 ? { open: false, armor: 3 } : {})), [hero, foe]); const s = setup(hero, pw("Burrowing", "basic", [], []), w.api);
  const o = s.m.offers(hero, w.state, s.ctx);
  eq(offerById(o, "burrow-base-quick").run(w.state, hero, foe, w.api).moved, 2); eq(hero.zone, "Z2");
  hero.zone = "Z0"; eq(offerById(o, "burrow-boost-quick").run(w.state, hero, foe, w.api).moved, 4);
  const wallEdge = w.state.map.adj.get("Z1").find((x) => x.to === "Z2").edge; eq(wallEdge.open, false, "no tunnel without the boost");
  const h2 = mk("h", "friendly", "Z0"); const w2 = world(line(10, () => ({}), (i) => (i === 1 ? { open: false, armor: 3 } : {})), [h2, foe]); const s2 = setup(h2, pw("Burrowing", "basic", ["Tunneling"]), w2.api);
  offerById(s2.m.offers(h2, w2.state, s2.ctx), "burrow-base-quick").run(w2.state, h2, foe, w2.api);
  eq(w2.state.map.adj.get("Z1").find((x) => x.to === "Z2").edge.open, true, "tunnel left open");
});
t(["power:Teleportation", "limit:Specific Location (Teleport)"], "Specific Location: no teleport without a stored destination, only that zone with one", () => {
  let hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9"), w = world(line(10), [hero, foe]); let s = setup(hero, pw("Teleportation", "major", [], ["Specific Location (Teleport)"]), w.api);
  eq(s.m.offers(hero, w.state, s.ctx).length, 0);
  hero = mk("h", "friendly", "Z0"); w = world(line(10), [hero, foe]); s = setup(hero, pw("Teleportation", "major", [], ["Specific Location (Teleport)"]), w.api, { destination: "Z3" });
  const r = offerById(s.m.offers(hero, w.state, s.ctx), "tele-base-quick").run(w.state, hero, foe, w.api); eq(hero.zone, "Z3"); eq(r.moved, 3);
});
t(["power:Teleportation", "boost:Teleport Allies"], "one ally comes along free, each further ally costs 1 stress (max 4 with the boost's three extra)", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9"), a1 = mk("a1", "friendly", "Z0"), a2 = mk("a2", "friendly", "Z0"), a3 = mk("a3", "friendly", "Z0"), a4 = mk("a4", "friendly", "Z0"), far = mk("a5", "friendly", "Z5");
  const w = world(line(10), [hero, foe, a1, a2, a3, a4, far]); const s = setup(hero, pw("Teleportation", "basic", ["Teleport Allies"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx);
  eq(offerById(o, "tele-allies-1-base").stress, 0); eq(offerById(o, "tele-allies-4-base").stress, 3); eq(offerById(o, "tele-allies-4-boost").stress, 4);
  const r = offerById(o, "tele-allies-4-base").run(w.state, hero, foe, w.api); eq(r.carried.length, 4); eq(a3.zone, "Z2"); eq(far.zone, "Z5");
});
t(["power:Super-Speed", "boost:Untouchable Speed"], "1 stress quick interrupt: moves out of a slugfest attacker's zone, the attack misses", () => {
  const hero = mk("h", "friendly", "Z5"), foe = mk("e", "enemy", "Z5"); const w = world(line(12), [hero, foe]);
  const s = setup(hero, pw("Super-Speed", "basic", ["Untouchable Speed"]), w.api);
  const ev = { type: "attacked", attacker: foe, kind: "slugfest" };
  const os = s.m.interrupts(hero, w.state, ev, s.ctx); const o = os.find((x) => x.stress === 1);
  eq(o.cost, "quick"); eq(o.kind, "defend"); eq(os.find((x) => x.stress === 2).zones, 4);
  const r = o.run(w.state, hero, null, w.api); eq(ev.autoMiss, true); eq(zdist(w.state.map, hero, foe), 2); eq(r.autoMiss, true);
  eq(getModel("power", "Super-Speed").interrupts(mk("x", "friendly", "Z1"), w.state, ev, ctxOf(pw("Super-Speed"), w.api)).length, 0, "no boost, no interrupt");
});
t(["power:Teleportation", "boost:Quick Teleport"], "shooting attack at range 0/1: Major teleport (4 zones) ends beyond the range, the shot misses", () => {
  const hero = mk("h", "friendly", "Z5"), foe = mk("e", "enemy", "Z5"); const w = world(line(12), [hero, foe]);
  const s = setup(hero, pw("Teleportation", "major", ["Quick Teleport"]), w.api);
  const ev = { type: "attacked", attacker: foe, kind: "shooting", range: [0, 1] };
  const o = s.m.interrupts(hero, w.state, ev, s.ctx).find((x) => x.stress === 1); o.run(w.state, hero, null, w.api);
  eq(zdist(w.state.map, hero, foe), 4); eq(ev.autoMiss, true);
  const ev2 = { type: "attacked", attacker: foe, kind: "shooting", range: [0, 9] }; hero.zone = "Z5"; s.m.interrupts(hero, w.state, ev2, s.ctx)[0].run(w.state, hero, null, w.api); eq(ev2.autoMiss, undefined, "range 9 still reaches");
});

/* ======================= MODIFICATION ======================= */
LEVELS.forEach((lv, i) => {
  const n = 2 + i;
  t("power:Size Alteration", `${lv}: grow STRENGTH +${n} (max 12) / AGILITY -${n} (min 1), huge; shrink the reverse with -${n} dice for attackers`, () => {
    const hero = mk("h", "friendly", "Z0", { attrs: { strength: 6, agility: 6 } }); const w = world(line(3), [hero]); const s = setup(hero, pw("Size Alteration", lv), w.api);
    const o = s.m.offers(hero, w.state, s.ctx);
    const g = offerById(o, "size-grow"), sh = offerById(o, "size-shrink"); eq(g.cost, "full");
    g.run(w.state, hero, null, w.api); eq(hero.attrs.strength, 6 + n); eq(hero.attrs.agility, 6 - n); eq(hero.huge, false, "[F5] a grown hero is NOT a huge creature"); eq(hero.flags.hugeLike, true); eq(hero.flags.immuneStunts.includes("knockback") && hero.flags.immuneStunts.includes("slam"), true, "Knockback / Slam immune"); eq(s.m.attackPenalty(hero, { kind: "attack" }, s.ctx), 0);
    sh.run(w.state, hero, null, w.api); eq(hero.attrs.strength, 6 - n); eq(hero.attrs.agility, 6 + n); eq(hero.huge, false); eq(hero.flags.hugeLike, undefined, "grown immunities undone"); eq(hero.flags.immuneStunts.length, 0); eq(s.m.attackPenalty(hero, { kind: "attack" }, s.ctx), n);
  });
});
t("power:Size Alteration", "clamps: STRENGTH max 12, AGILITY min 1, shrink STRENGTH min 1; Slugfest Damage = half STRENGTH rounded up", () => {
  const hero = mk("h", "friendly", "Z0", { attrs: { strength: 10, agility: 3 } }); const w = world(line(3), [hero]); const s = setup(hero, pw("Size Alteration", "massive"), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "size-grow").run(w.state, hero, null, w.api); eq(hero.attrs.strength, 12); eq(hero.attrs.agility, 1); eq(Math.ceil(hero.attrs.strength / 2), 6);
  offerById(s.m.offers(hero, w.state, s.ctx), "size-shrink").run(w.state, hero, null, w.api); eq(hero.attrs.strength, 6); eq(hero.attrs.agility, 7);
  const h2 = mk("h2", "friendly", "Z0", { attrs: { strength: 3, agility: 11 } }); const s2 = setup(h2, pw("Size Alteration", "monstrous"), w.api);
  offerById(s2.m.offers(h2, w.state, s2.ctx), "size-shrink").run(w.state, h2, null, w.api); eq(h2.attrs.strength, 1); eq(h2.attrs.agility, 12);
});
t("power:Size Alteration", "grow: 2 zones per quick action; a Slugfest Damage override follows STRENGTH", () => {
  const hero = mk("h", "friendly", "Z0", { attrs: { strength: 6 }, slugfestDamageOverride: 3 }), foe = mk("e", "enemy", "Z9"); const w = world(line(10), [hero, foe]); const s = setup(hero, pw("Size Alteration"), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "size-grow").run(w.state, hero, null, w.api); eq(hero.slugfestDamageOverride, 4);
  const mv = offerById(s.m.offers(hero, w.state, s.ctx), "stride-base-quick"); eq(mv.run(w.state, hero, foe, w.api).moved, 2); eq(offerById(s.m.offers(hero, w.state, s.ctx), "stride-boost-quick"), undefined, "no stress option");
});
t("power:Size Alteration", "growth damage is not combined with a Strike bonus: the better one stays", () => {
  const hero = mk("h", "friendly", "Z0", { attrs: { strength: 6 } }); setSlugfestSource(hero, "Strike", 2); const w = world(line(3), [hero]); const s = setup(hero, pw("Size Alteration"), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "size-grow").run(w.state, hero, null, w.api);
  eq(Math.ceil(hero.attrs.strength / 2) + hero.slugfestBonus, 5, "3+2 (Strike) beats 4 (growth)");
  // [F4] Emanation switched on AFTER growing is best-of as well (STR 4: 2 + Emanation 2 = 4 beats the grown 3; before the fix: 5)
  const h3 = mk("h3", "friendly", "Z0", { attrs: { strength: 4 } }); const w3 = world(line(3), [h3]); const s3 = setup(h3, pw("Size Alteration"), w3.api);
  offerById(s3.m.offers(h3, w3.state, s3.ctx), "size-grow").run(w3.state, h3, null, w3.api); eq(Math.ceil(h3.attrs.strength / 2) + h3.slugfestBonus, 3, "grown: 3");
  setSlugfestSource(h3, "Emanation", 2); eq(Math.ceil(h3.attrs.strength / 2) + h3.slugfestBonus, 4, "Emanation +2 on the STR-4 base 2, not stacked on the grown 3");
  setSlugfestSource(h3, "Emanation", 0); eq(Math.ceil(h3.attrs.strength / 2) + h3.slugfestBonus, 3, "Emanation off: grown 3 again");
  offerById(s3.m.offers(h3, w3.state, s3.ctx), "size-shrink").run(w3.state, h3, null, w3.api); eq(Math.ceil(h3.attrs.strength / 2) + h3.slugfestBonus, 1, "shrink: STR 2");
  const h2 = mk("h2", "friendly", "Z0", { attrs: { strength: 6 }, slugfestBonus: 0 }); const s2 = setup(h2, pw("Size Alteration", "massive"), w.api);
  offerById(s2.m.offers(h2, w.state, s2.ctx), "size-grow").run(w.state, h2, null, w.api); eq(Math.ceil(h2.attrs.strength / 2) + h2.slugfestBonus, 5, "10 STR = 5");
});
t(["limit:Grow Only", "limit:Shrink Only"], "only the allowed direction is offered", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]);
  let s = setup(hero, pw("Size Alteration", "basic", [], ["Grow Only"]), w.api); const o = s.m.offers(hero, w.state, s.ctx);
  truthy(offerById(o, "size-grow")); eq(offerById(o, "size-shrink"), undefined);
  const h2 = mk("h2", "friendly", "Z0"); s = setup(h2, pw("Size Alteration", "basic", [], ["Shrink Only"]), w.api); const o2 = s.m.offers(h2, w.state, s.ctx);
  truthy(offerById(o2, "size-shrink")); eq(offerById(o2, "size-grow"), undefined);
});
LEVELS.forEach((lv, i) => {
  t("power:Extra Limb(s)", `${lv}: +${2 + i} dice to grapple and to resist breaking free`, () => {
    const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Extra Limb(s)", lv), w.api);
    eq(s.m.diceBonus(hero, { kind: "attack", attackerKind: "grapple" }, s.ctx), 2 + i); eq(s.m.diceBonus(hero, { kind: "resist", attr: "strength", target: "grapple" }, s.ctx), 2 + i);
    eq(s.m.diceBonus(hero, { kind: "attack", attackerKind: "slugfest" }, s.ctx), 0); eq(hero.flags.grappleFree, true);
  });
});
t(["power:Extra Limb(s)", "boost:Multiple Limbs"], "Multiple Limbs: three grapple targets", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); setup(hero, pw("Extra Limb(s)", "basic", ["Multiple Limbs"]), w.api); eq(hero.flags.multiGrapple, 3);
});
LEVELS.forEach((lv, i) => {
  const b = [3, 5, 7, 9][i];
  t("power:Duplication", `${lv}: full action + 1 stress, copy bonus +${b} added to attack rolls`, () => {
    const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Duplication", lv), w.api);
    const o = offerById(s.m.offers(hero, w.state, s.ctx), "copies-create"); eq(o.cost, "full"); eq(o.stress, 1);
    o.run(w.state, hero, null, w.api); eq(hero.flags.copyBonus, b); eq(s.m.diceBonus(hero, { kind: "attack", attr: "agility" }, s.ctx), b); eq(s.m.diceBonus(hero, { kind: "attack", attr: "fighting" }, s.ctx), b);
    eq(s.m.diceBonus(hero, { kind: "block" }, s.ctx), b); eq(s.m.diceBonus(hero, { kind: "dodge" }, s.ctx), 0);
    eq(offerById(s.m.offers(hero, w.state, s.ctx), "copies-create"), undefined, "cannot exceed the bonus");
  });
});
t("power:Duplication", "damage hits the copy bonus first, armor applied once; copies vanish at 0", () => {
  const hero = mk("h", "friendly", "Z0", { armor: 1 }); const w = world(line(3), [hero]); const s = setup(hero, pw("Duplication", "major"), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "copies-create").run(w.state, hero, null, w.api);
  let h = s.m.modifyIncoming(hero, { amount: 3, kind: "slugfest" }, s.ctx); eq(h.amount, 1, "3 - armor 1 = 2 absorbed by the copies; armor 1 then eats the rest"); eq(hero.flags.copyBonus, 3);
  h = s.m.modifyIncoming(hero, { amount: 6, kind: "slugfest" }, s.ctx); eq(h.amount, 3, "(6 - 1) = 5, copies soak 3, 3 left before armor"); eq(hero.flags.copyBonus, 0);
  eq(s.m.diceBonus(hero, { kind: "attack" }, s.ctx), 0);
  h = s.m.modifyIncoming(hero, { amount: 4, kind: "slugfest" }, s.ctx); eq(h.amount, 4);
});
t(["power:Duplication", "limit:Traumatic Duplication"], "1 stress each time the copy bonus is reduced", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Duplication", "basic", [], ["Traumatic Duplication"]), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "copies-create").run(w.state, hero, null, w.api);
  s.m.modifyIncoming(hero, { amount: 2, kind: "slugfest" }, s.ctx); eq(w.log.stress.length, 1); eq(w.log.stress[0][1], 1);
  const h2 = mk("h2", "friendly", "Z0"); const s2 = setup(h2, pw("Duplication", "basic"), w.api); offerById(s2.m.offers(h2, w.state, s2.ctx), "copies-create").run(w.state, h2, null, w.api);
  s2.m.modifyIncoming(h2, { amount: 2, kind: "slugfest" }, s2.ctx); eq(w.log.stress.length, 1, "no stress without the limit");
});
t("power:Duplication", "1 stress: extra full action instead of the copy bonus for the round; slugfest reach 1 while copies exist", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z1"); (foe.turn.quick = 0, foe.turn.spentQuick = 1); const w = world(line(3), [hero, foe]); const s = setup(hero, pw("Duplication"), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "copies-create").run(w.state, hero, null, w.api); eq(hero.flags.slugfestReach, 1);
  hero.turn.full = 0; const o = offerById(s.m.offers(hero, w.state, s.ctx), "copies-extra-action"); eq(o.stress, 1); eq(o.score(w.state, hero, null), 14);
  o.run(w.state, hero, null, w.api); eq(w.log.granted[0][1], "full"); eq(s.m.diceBonus(hero, { kind: "attack" }, s.ctx), 0); s.m.onRoundStart(hero, w.state, s.ctx); eq(s.m.diceBonus(hero, { kind: "attack" }, s.ctx), 3);
  hero.turn.full = 1; const reach = offerById(s.m.offers(hero, w.state, s.ctx), "copies-reach"); eq(reach.range[1], 1); truthy(reach.score(w.state, hero, foe) > 0);
  const r = reach.run(w.state, hero, foe, w.api); eq(r.hit, true); eq(w.log.hits[0].amount, 3, "STR 6 = slugfest damage 3");
});
t(["boost:Restorative Duplication"], "full action, 1 stress: heal Health equal to the copy bonus", () => {
  const hero = mk("h", "friendly", "Z0"); hero.health.value = 4; const w = world(line(3), [hero]); const s = setup(hero, pw("Duplication", "major", ["Restorative Duplication"]), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "copies-create").run(w.state, hero, null, w.api);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "copies-reabsorb"); eq(o.stress, 1); eq(o.cost, "full"); o.run(w.state, hero, null, w.api); eq(hero.health.value, 9); eq(hero.flags.copyBonus, 0);
});
t(["boost:Sequestered Original"], "broken: cannot be rallied, no critical injury (flags)", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Duplication", "basic", ["Sequestered Original"]), w.api);
  eq(hero.flags.noCrit, true); eq(hero.flags.noRally, true); s.m.onBroken(hero, w.state, s.ctx); eq(hero.flags.sequesteredDown, true);
});
LEVELS.forEach((lv, i) => {
  t("power:Signature Item", `${lv}: +${2 + i} dice to the chosen attribute only`, () => {
    const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Signature Item", lv), w.api, { attribute: "fighting" });
    eq(s.m.diceBonus(hero, { kind: "attack", attr: "fighting" }, s.ctx), 2 + i); eq(s.m.diceBonus(hero, { kind: "dodge", attr: "agility" }, s.ctx), 0);
  });
});
t("power:Signature Item", "item lost: no bonus, powers of the same source flagged", () => {
  const hero = mk("h", "friendly", "Z0"); hero.powers.push(pw("Blast", "basic", [], [], "magic")); const w = world(line(3), [hero]); const s = setup(hero, pw("Signature Item", "major", [], [], "magic"), w.api, { changes: [{ key: "bonus.strength" }] });
  eq(s.m.diceBonus(hero, { kind: "attack", attr: "strength" }, s.ctx), 3, "attribute from the effect key");
  hero.statuses.push({ id: "signature-item-lost" }); eq(s.m.diceBonus(hero, { kind: "attack", attr: "strength" }, s.ctx), 0); s.m.onRoundStart(hero, w.state, s.ctx); eq(hero.flags.disabledPowers.join(), "Blast");
});
t(["limit:Item Dependent"], "highest three attributes halved (rounded up); max Health / Resolve recomputed", () => {
  const hero = mk("h", "friendly", "Z0", { attrs: { fighting: 4, agility: 6, strength: 8, reason: 3, intuition: 5, presence: 2 } }); hero.health = { value: 9, max: 9 }; hero.resolve = { value: 5, max: 5 };
  const w = world(line(3), [hero]); const s = setup(hero, pw("Signature Item", "basic", [], ["Item Dependent"]), w.api, { attribute: "agility" });
  hero.statuses.push({ id: "signature-item-lost" }); s.m.onTurnStart(hero, w.state, s.ctx);
  eq(hero.attrs.strength, 4); eq(hero.attrs.agility, 3); eq(hero.attrs.intuition, 3); eq(hero.attrs.fighting, 4); eq(hero.attrs.reason, 3);
  eq(hero.health.max, 6, "(4+3+4)/2 rounded up"); eq(hero.health.value, 6, "capped"); eq(hero.resolve.max, 4, "(3+3+2)/2"); eq(hero.resolve.value, 4);
  s.m.onTurnStart(hero, w.state, s.ctx); eq(hero.attrs.strength, 4, "applied once");
});
t(["boost:Blocking Item"], "quick interrupt block with FIGHTING against shooting only", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z2"); const w = world(line(4), [hero, foe]); const s = setup(hero, pw("Signature Item", "basic", ["Blocking Item"]), w.api, { attribute: "fighting" });
  const ev = { type: "attacked", attacker: foe, kind: "shooting" }; const o = s.m.interrupts(hero, w.state, ev, s.ctx)[0];
  eq(o.cost, "quick"); eq(o.attr, "fighting"); eq(o.run(w.state, hero, null, w.api).block.attr, "fighting" /* core result: { block: { attr } } */); eq(s.m.interrupts(hero, w.state, { type: "attacked", attacker: foe, kind: "slugfest" }, s.ctx).length, 0);
});
t(["boost:Throwable Item"], "shooting attack with Damage and max Range = half STRENGTH rounded up, min range 0", () => {
  const hero = mk("h", "friendly", "Z0", { attrs: { strength: 7 } }), foe = mk("e", "enemy", "Z3"); (foe.turn.quick = 0, foe.turn.spentQuick = 1); const w = world(line(6), [hero, foe]); const s = setup(hero, pw("Signature Item", "basic", ["Throwable Item"]), w.api, { attribute: "agility" });
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "throw-item"); eq(o.range[0], 0); eq(o.range[1], 4); eq(o.attr, "agility"); truthy(o.score(w.state, hero, foe) > 0);
  const r = o.run(w.state, hero, foe, w.api); eq(r.hit, true); eq(w.log.hits[0].amount, 4); eq(w.log.hits[0].kind, "shooting");
  const far = mk("f", "enemy", "Z5"); eq(o.score(w.state, hero, far), -1, "out of range");
});
LEVELS.forEach((lv, i) => {
  const d = 3 + i, wt = 4 + 2 * i;
  t("power:Transformation", `${lv}: Damage ${d} against non-living targets ignoring Armor, weight rating ${wt}`, () => {
    const hero = mk("h", "friendly", "Z0"), bot = mk("bot", "enemy", "Z0", { armor: 4, name: "Combat robot" }); (bot.turn.quick = 0, bot.turn.spentQuick = 1); const w = world(line(3), [hero, bot]); const s = setup(hero, pw("Transformation", lv), w.api);
    eq(hero.flags.transformWeight, [4, 6, 8, 10][i]); const o = offerById(s.m.offers(hero, w.state, s.ctx), "transform-attack"); truthy(o.score(w.state, hero, bot) > 0);
    o.run(w.state, hero, bot, w.api); eq(w.log.hits[0].amount, d); eq(w.log.hits[0].bypassArmor, true); eq(w.log.hits[0].taken, d, "armor 4 ignored");
  });
});
t("power:Transformation", "living targets are not valid; barriers up to rating-2 armor, +1 stress per extra point (max 2)", () => {
  const hero = mk("h", "friendly", "Z0"), man = mk("m", "enemy", "Z0"); const w = world(line(4, () => ({}), (i) => (i === 0 ? { open: false, armor: 3 } : {})), [hero, man]); const s = setup(hero, pw("Transformation", "basic"), w.api);
  const o = s.m.offers(hero, w.state, s.ctx); eq(offerById(o, "transform-attack").score(w.state, hero, man), -1);
  const wall = offerById(o, "transform-wall-Z1"); eq(wall.stress, 1, "armor 3 needs rating 5: 1 stress"); wall.run(w.state, hero, null, w.api); eq(w.state.map.adj.get("Z0")[0].edge.open, true);
  const w2 = world(line(4, () => ({}), () => ({ open: false, armor: 5 })), [hero]); eq(offerById(s.m.offers(hero, w2.state, s.ctx), "transform-wall-Z1"), undefined, "armor 5 needs 3 stress");
  const w3 = world(line(4, () => ({}), () => ({ open: false, armor: 4 })), [hero]); eq(offerById(setup(mk("h2", "friendly", "Z0"), pw("Transformation", "major"), w3.api).m.offers(hero, w3.state, ctxOf(pw("Transformation", "major"), w3.api)), "transform-wall-Z1").stress, 0, "major: armor 4 free");
});
t("power:Healing", "full action PRESENCE roll, 3 Health per 6 (self)", () => {
  const hero = mk("h", "friendly", "Z0"); hero.health.value = 2; const w = world(line(3), [hero], { sixes: 2 }); const s = setup(hero, pw("Healing"), w.api);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "heal-self"); eq(o.cost, "full"); eq(o.attr, "presence"); o.run(w.state, hero, null, w.api); eq(hero.health.value, 8); eq(w.log.rolls[0].pool, 4);
});
t(["power:Healing", "boost:Distant Healing"], "touch needs the same zone; Distant Healing reaches an adjacent zone", () => {
  const hero = mk("h", "friendly", "Z0"), near = mk("n", "friendly", "Z0"), adj = mk("a", "friendly", "Z1"); near.health.value = 5; adj.health.value = 5;
  let w = world(line(4), [hero, near, adj]); let s = setup(hero, pw("Healing"), w.api); let o = s.m.offers(hero, w.state, s.ctx);
  truthy(offerById(o, "heal-n")); eq(offerById(o, "heal-a"), undefined);
  const h2 = mk("h2", "friendly", "Z0"); w = world(line(4), [h2, near, adj], { sixes: 1 }); s = setup(h2, pw("Healing", "basic", ["Distant Healing"]), w.api); o = s.m.offers(h2, w.state, s.ctx);
  truthy(offerById(o, "heal-a")); offerById(o, "heal-a").run(w.state, h2, adj, w.api); eq(adj.health.value, 8);
});
t(["power:Healing", "boost:Mass Healing"], "one more target per stress, one roll for all", () => {
  const hero = mk("h", "friendly", "Z0"), a = mk("a", "friendly", "Z0"), b = mk("b", "friendly", "Z0"); hero.health.value = 6; a.health.value = 3; b.health.value = 5;
  const w = world(line(3), [hero, a, b], { sixes: 1 }); const s = setup(hero, pw("Healing", "basic", ["Mass Healing"]), w.api);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "heal-mass-2"); eq(o.stress, 2); o.run(w.state, hero, null, w.api);
  eq(w.log.rolls.length, 1); eq(a.health.value, 6); eq(b.health.value, 8); eq(hero.health.value, 9);
});
t(["boost:Miraculous Recovery"], "a 6 removes a critical injury instead of healing Health", () => {
  const hero = mk("h", "friendly", "Z0"), a = mk("a", "friendly", "Z0"); a.crits = [{ severity: 3 }, { severity: 7 }]; a.health.value = 4;
  const w = world(line(3), [hero, a], { sixes: 1 }); const s = setup(hero, pw("Healing", "basic", ["Miraculous Recovery"]), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "heal-a").run(w.state, hero, a, w.api); eq(a.crits.length, 1); eq(a.crits[0].severity, 3); eq(a.health.value, 4, "no Health healed");
  const w0 = world(line(3), [hero, a], { sixes: 0 }); a.crits = [{ severity: 3 }]; offerById(s.m.offers(hero, w0.state, s.ctx), "heal-a").run(w0.state, hero, a, w0.api); eq(a.crits.length, 1, "no 6, no cure");
});
t(["boost:Cleansing Healing"], "removes poison / disease statuses instead of healing", () => {
  const hero = mk("h", "friendly", "Z0"), a = mk("a", "friendly", "Z0"); a.statuses.push({ id: "poison" }); a.health.value = 4;
  const w = world(line(3), [hero, a], { sixes: 1 }); const s = setup(hero, pw("Healing", "basic", ["Cleansing Healing"]), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "heal-cleanse-a").run(w.state, hero, a, w.api); eq(a.statuses.length, 0); eq(a.health.value, 4);
});
t(["limit:Life Leech"], "self only; the touched target loses the same Health, armor ignored", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0", { armor: 5 }); hero.health.value = 3; const w = world(line(3), [hero, foe], { sixes: 2 }); const s = setup(hero, pw("Healing", "basic", [], ["Life Leech"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx); eq(offerById(o, "heal-self"), undefined); const l = offerById(o, "life-leech"); eq(l.targets, "enemy");
  const r = l.run(w.state, hero, foe, w.api); eq(r.healed, 6); eq(hero.health.value, 9); eq(foe.health.value, 4); eq(w.log.hits[0].bypassArmor, true);
  const ally = mk("a", "friendly", "Z0"); ally.health.value = 1; const w2 = world(line(3), [hero, ally]); eq(offerById(setup(mk("x", "friendly", "Z0"), pw("Healing", "basic", [], ["Life Leech"]), w2.api).m.offers(hero, w2.state, s.ctx), "heal-a"), undefined);
});
t("power:Quickness", "1 stress, once per round: extra quick or full action on the turn", () => {
  const hero = mk("h", "friendly", "Z0"); hero.turn.full = 0; const w = world(line(3), [hero]); const s = setup(hero, pw("Quickness"), w.api);
  const o = s.m.offers(hero, w.state, s.ctx); const f = offerById(o, "quickness-full"); eq(f.stress, 1); eq(f.cost, "free"); eq(f.score(w.state, hero, null), 15);
  f.run(w.state, hero, null, w.api); eq(w.log.granted[0][1], "full"); eq(s.m.offers(hero, w.state, s.ctx).length, 0, "once per round"); s.m.onRoundStart(hero, w.state, s.ctx); eq(s.m.offers(hero, w.state, s.ctx).length, 2);
  hero.stressedOut = true; eq(s.m.offers(hero, w.state, s.ctx).length, 0, "no voluntary stress when stressed out");
});
t("power:Quickness", "as an interrupt: extra quick action when attacked with none left", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0"); const w = world(line(3), [hero, foe]); const s = setup(hero, pw("Quickness"), w.api);
  const ev = { type: "attacked", attacker: foe, kind: "slugfest" }; eq(s.m.interrupts(hero, w.state, ev, s.ctx).length, 0, "still has a quick action");
    hero.turn.quick = 0; hero.turn.full = 0; hero.turn.spentQuick = 1; ev.defense = "block"; const o = s.m.interrupts(hero, w.state, ev, s.ctx)[0]; eq(o.stress, 1); const rr = o.run(w.state, hero, null, w.api); eq(w.log.granted[0][1], "quick"); eq(rr.defense.type, "block");
});
t(["power:Life Support", "boost:Effective Support", "limit:Breathing Only"], "1 stress: hazard immunity flags; Breathing Only drops radiation and hunger; Effective Support marks weeks", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); w.state.hazard = true; const s = setup(hero, pw("Life Support", "basic", ["Effective Support"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx)[0]; eq(o.stress, 1); eq(o.score(w.state, hero, null), 50); o.run(w.state, hero, null, w.api);
  truthy(hero.flags.hazardImmune.includes("radiation")); eq(hero.statuses[0].data.weeks, true); eq(s.m.offers(hero, w.state, s.ctx).length, 0, "already active");
  const h2 = mk("h2", "friendly", "Z0"); const s2 = setup(h2, pw("Life Support", "basic", [], ["Breathing Only"]), w.api); s2.m.offers(h2, w.state, s2.ctx)[0].run(w.state, h2, null, w.api); eq(h2.flags.hazardImmune.join(), "vacuum,toxin,gas");
});
t("power:Intangibility", "1 stress quick interrupt makes a slugfest or shooting attack miss", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0"); const w = world(line(3), [hero, foe]); const s = setup(hero, pw("Intangibility"), w.api);
  for (const kind of ["slugfest", "shooting"]) { const ev = { type: "attacked", attacker: foe, kind }; const o = s.m.interrupts(hero, w.state, ev, s.ctx)[0]; eq(o.stress, 1); eq(o.cost, "quick"); o.run(w.state, hero, null, w.api); eq(ev.autoMiss, true); }
  eq(s.m.interrupts(hero, w.state, { type: "attacked", attacker: foe, kind: "mental" }, s.ctx).length, 0);
});
t("power:Intangibility", "walks through a wall as part of a one-zone move", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z3"); const w = world(line(5, () => ({}), (i) => (i === 0 ? { open: false, armor: 3 } : {})), [hero, foe]); const s = setup(hero, pw("Intangibility"), w.api);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "phase-walk-quick"); truthy(o.score(w.state, hero, foe) > 0); o.run(w.state, hero, foe, w.api); eq(hero.zone, "Z1");
  const h2 = mk("h2", "friendly", "Z1"); const w2 = world(line(5, () => ({}), (i) => (i === 0 ? { open: false, armor: 3 } : {})), [h2, foe]); const s2 = setup(h2, pw("Intangibility"), w2.api);
  eq(offerById(s2.m.offers(h2, w2.state, s2.ctx), "phase-walk-quick").score(w2.state, h2, foe), -1, "no wall in the way");
});
t(["boost:Prolonged Phasing", "boost:Controlled Phasing"], "intangible: immune to physical damage but not stress; Controlled Phasing solidifies for one action for 1 stress", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Intangibility", "basic", ["Prolonged Phasing", "Controlled Phasing"]), w.api);
  offerById(s.m.offers(hero, w.state, s.ctx), "phase-out").run(w.state, hero, null, w.api); eq(hero.flags.intangible, true);
  eq(s.m.modifyIncoming(hero, { amount: 5, kind: "shooting" }, s.ctx).amount, 0); eq(s.m.modifyIncoming(hero, { amount: 2, kind: "mental" }, s.ctx).amount, 2);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "phase-solid-part"); eq(o.stress, 1); o.run(w.state, hero, null, w.api); eq(hero.flags.intangible, false);
  eq(s.m.modifyIncoming(hero, { amount: 5, kind: "shooting" }, s.ctx).amount, 5); s.m.onTurnEnd(hero, w.state, s.ctx); eq(hero.flags.intangible, true, "phased again");
});
t(["boost:Environment Phasing"], "full action traps an enemy in the zone (break free: STRENGTH roll at -2 dice, quick action)", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0"); const w = world(line(3), [hero, foe]); const s = setup(hero, pw("Intangibility", "basic", ["Environment Phasing"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx).find((x) => x.id === "env-phase-e"); eq(o.cost, "full"); o.run(w.state, hero, foe, w.api);
  const st = foe.statuses.find((x) => x.id === "trapped"); eq(st.data.dicePenalty, 2); eq(st.data.breakAttr, "strength");
});
t(["power:Shapeshifting", "boost:Potent Form"], "full action shapeshift; wings fly 2 zones (no stress boost); Potent Form STRENGTH +2; undone when broken", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9"); const w = world(line(10), [hero, foe]); const s = setup(hero, pw("Shapeshifting", "basic", ["Potent Form"]), w.api);
  const sh = offerById(s.m.offers(hero, w.state, s.ctx), "shapeshift"); eq(sh.cost, "full"); sh.run(w.state, hero, null, w.api); eq(hero.attrs.strength, 8);
  const o = s.m.offers(hero, w.state, s.ctx); eq(offerById(o, "wings-base-quick").run(w.state, hero, foe, w.api).moved, 2); hero.zone = "Z0"; eq(offerById(o, "wings-boost-quick"), undefined, "[F12] the book gives wings 2 zones in one action, no stress boost"); eq(hero.flags.moveZones.boosted, 2);
  s.m.onBroken(hero, w.state, s.ctx); eq(hero.attrs.strength, 6);
});
t(["power:Elongation"], "slugfest across a border (range 1) with slugfest damage; reach flag", () => {
  const hero = mk("h", "friendly", "Z0", { attrs: { strength: 8 } }), foe = mk("e", "enemy", "Z1"); (foe.turn.quick = 0, foe.turn.spentQuick = 1); const w = world(line(4), [hero, foe]); const s = setup(hero, pw("Elongation"), w.api);
  eq(hero.flags.slugfestReach, 1); const o = offerById(s.m.offers(hero, w.state, s.ctx), "stretch-reach"); eq(o.range[0], 1); eq(o.range[1], 1); truthy(o.score(w.state, hero, foe) > 0);
  o.run(w.state, hero, foe, w.api); eq(w.log.hits[0].amount, 4);
  const far = mk("f", "enemy", "Z3"); eq(o.score(w.state, hero, far), -1);
  const up = mk("u", "enemy", "Z1", { alt: 1 }); eq(o.score(w.state, hero, up), -1, "ground cannot hit elevated");
});
t(["boost:Plasticity"], "Armor 3 against kinetic damage only", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Elongation", "basic", ["Plasticity"]), w.api);
  eq(s.m.armorBonus(hero, { kind: "slugfest", amount: 5 }, s.ctx), 3); eq(s.m.armorBonus(hero, { kind: "shooting", amount: 5 }, s.ctx), 3); eq(s.m.armorBonus(hero, { kind: "shooting", element: "fire", amount: 5 }, s.ctx), 0); eq(s.m.armorBonus(hero, { kind: "power", element: "electric", amount: 5 }, s.ctx), 0);
  const h2 = mk("h2", "friendly", "Z0"); const s2 = setup(h2, pw("Elongation"), w.api); eq(s2.m.armorBonus(h2, { kind: "slugfest" }, s2.ctx), 0);
});
t(["boost:Stretch Grapple"], "+3 dice to grapple and to resist breaking free", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Elongation", "basic", ["Stretch Grapple"]), w.api);
  eq(s.m.diceBonus(hero, { kind: "attack", attackerKind: "grapple" }, s.ctx), 3); eq(s.m.diceBonus(hero, { kind: "resist", attr: "strength", target: "grapple" }, s.ctx), 3); eq(s.m.diceBonus(hero, { kind: "attack" }, s.ctx), 0);
});
t(["boost:Elongated Stride"], "2 zones per quick or full action, 4 with 1 stress", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z9"); const w = world(line(10), [hero, foe]); const s = setup(hero, pw("Elongation", "basic", ["Elongated Stride"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx); eq(offerById(o, "stride-base-quick").run(w.state, hero, foe, w.api).moved, 2); hero.zone = "Z0"; eq(offerById(o, "stride-boost-quick").run(w.state, hero, foe, w.api).moved, 4);
});
t("power:Adhesion", "climbing to an elevated position next to a building", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3, (i) => (i === 1 ? { terrain: "building" } : { terrain: "open" })), [hero]); const s = setup(hero, pw("Adhesion"), w.api);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "adhesion-climb"); eq(o.cost, "quick"); o.run(w.state, hero, null, w.api); eq(hero.alt, 1);
  const h2 = mk("h2", "friendly", "Z2"); const w2 = world(line(5, () => ({ terrain: "open" })), [h2]); const s2 = setup(h2, pw("Adhesion"), w2.api); eq(offerById(s2.m.offers(h2, w2.state, s2.ctx), "adhesion-climb"), undefined, "nothing to climb");
});
t("power:Camouflage", "spotting rolls -3 (flag); after a still turn attackers roll INTUITION at -3 or forfeit", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0", { attrs: { intuition: 5 } }); const w = world(line(3), [hero, foe], { sixes: 0 }); const s = setup(hero, pw("Camouflage"), w.api);
  eq(hero.flags.spotPenalty, 3); const ev = { type: "attacked", attacker: foe, kind: "slugfest" }; const o = s.m.interrupts(hero, w.state, ev, s.ctx)[0]; eq(o.auto, true);
  const r = o.run(w.state, hero, null, w.api); eq(w.log.rolls[0].pool, 2, "INTUITION 5 - 3"); eq(w.log.rolls[0].push, "never"); eq(ev.cancel, true); eq(r.cancelled, true);
  const w2 = world(line(3), [hero, foe], { sixes: 1 }); const ev2 = { type: "attacked", attacker: foe, kind: "shooting" }; s.m.interrupts(hero, w2.state, ev2, s.ctx)[0].run(w2.state, hero, null, w2.api); eq(ev2.cancel, undefined);
});
t("power:Camouflage", "no passive roll after a turn spent moving or attacking", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0"); const w = world(line(3), [hero, foe]); const s = setup(hero, pw("Camouflage"), w.api);
  const ev = { type: "attacked", attacker: foe, kind: "slugfest" };
  s.m.onTurnStart(hero, w.state, s.ctx); hero.zone = "Z1"; s.m.onTurnEnd(hero, w.state, s.ctx); eq(s.m.interrupts(hero, w.state, ev, s.ctx).length, 0, "moved");
  s.m.onTurnStart(hero, w.state, s.ctx); s.m.onTurnEnd(hero, w.state, s.ctx); eq(s.m.interrupts(hero, w.state, ev, s.ctx).length, 1, "stood still");
  s.m.onTurnStart(hero, w.state, s.ctx); s.m.onAttackResolved(hero, { attacker: hero }, w.state, s.ctx); s.m.onTurnEnd(hero, w.state, s.ctx); eq(s.m.interrupts(hero, w.state, ev, s.ctx).length, 0, "attacked");
});
t(["boost:Shared Camouflage"], "quick action, 1 stress per ally (up to 3) in the zone gets the same protection", () => {
  const hero = mk("h", "friendly", "Z0"), a = mk("a", "friendly", "Z0"), b = mk("b", "friendly", "Z0"), c3 = mk("c", "friendly", "Z0"), d = mk("d", "friendly", "Z0"), far = mk("f", "friendly", "Z4");
  const w = world(line(6), [hero, a, b, c3, d, far]); const s = setup(hero, pw("Camouflage", "basic", ["Shared Camouflage"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx); eq(o.length, 3); const o3 = offerById(o, "shared-camouflage-3"); eq(o3.stress, 3); eq(o3.cost, "quick");
  o3.run(w.state, hero, null, w.api); eq(a.flags.spotPenalty, 3); eq(a.powers[0].name, "Camouflage"); eq(d.powers.length, 0); eq(far.powers.length, 0);
});
t("power:Invisibility", "quick action; attackers roll INTUITION at -3 or forfeit; first attack +2 dice then visible", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0", { attrs: { intuition: 6 } }); const w = world(line(3), [hero, foe], { sixes: 0 }); const s = setup(hero, pw("Invisibility"), w.api);
  const o = offerById(s.m.offers(hero, w.state, s.ctx), "turn-invisible"); eq(o.cost, "quick"); o.run(w.state, hero, null, w.api); truthy(hero.statuses.some((x) => x.id === "invisible"));
  eq(hero.flags.spotPenalty, 3); eq(hero.flags.attacksUnaware, true);
  const ev = { type: "attacked", attacker: foe, kind: "shooting" }; s.m.interrupts(hero, w.state, ev, s.ctx)[0].run(w.state, hero, null, w.api); eq(w.log.rolls[0].pool, 3, "6 - 3"); eq(ev.cancel, true);
  /* the +2 dice for the unaware opponent come from the core (flags.attacksUnaware), not from a diceBonus hook (it would count twice) */ eq(s.m.diceBonus, undefined);
  s.m.onAttackResolved(hero, { attacker: hero }, w.state, s.ctx); eq(hero.statuses.some((x) => x.id === "invisible"), false); eq(hero.flags.attacksUnaware, false);
});
t("power:Invisibility", "ends when broken; no passive roll when visible", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0"); const w = world(line(3), [hero, foe]); const s = setup(hero, pw("Invisibility"), w.api);
  eq(s.m.interrupts(hero, w.state, { type: "attacked", attacker: foe, kind: "slugfest" }, s.ctx).length, 0);
  offerById(s.m.offers(hero, w.state, s.ctx), "turn-invisible").run(w.state, hero, null, w.api); s.m.onBroken(hero, w.state, s.ctx); eq(hero.statuses.length, 0);
});
t("power:Danger Sense", "never surprised: flag and +60 dice on the surprise INTUITION roll", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); const s = setup(hero, pw("Danger Sense"), w.api);
  eq(hero.flags.noSurprise, true); eq(s.m.diceBonus(hero, { kind: "initiative", attr: "intuition", surprise: true }, s.ctx), 60); eq(s.m.diceBonus(hero, { kind: "attack", attr: "intuition" }, s.ctx), 0);
});
t("power:Empathy", "PRESENCE roll: each 6 takes 1 Resolve from an enemy or restores 3 Resolve to an ally; +3 dice to lie detection", () => {
  const hero = mk("h", "friendly", "Z0"), foe = mk("e", "enemy", "Z0"), pal = mk("p", "friendly", "Z0"); pal.resolve.value = 1; const w = world(line(3), [hero, foe, pal], { sixes: 2 }); const s = setup(hero, pw("Empathy"), w.api);
  const o = s.m.offers(hero, w.state, s.ctx); eq(offerById(o, "empathy-drain").cost, "full"); offerById(o, "empathy-drain").run(w.state, hero, foe, w.api); eq(foe.resolve.value, 4);
  offerById(o, "empathy-restore").run(w.state, hero, pal, w.api); eq(pal.resolve.value, 6, "capped at max, +6 given"); eq(w.log.recovers[0][1], 6);
  eq(s.m.diceBonus(hero, { kind: "objective", attr: "intuition", lying: true }, s.ctx), 3); eq(s.m.diceBonus(hero, { kind: "objective", attr: "intuition" }, s.ctx), 0);
});
t(["boost:Mass Empathy"], "1 stress, one roll applied to everyone in the zone (enemies lose Resolve / allies regain 3 per 6)", () => {
  const hero = mk("h", "friendly", "Z0"), e1 = mk("e1", "enemy", "Z0"), e2 = mk("e2", "enemy", "Z0"), p1 = mk("p1", "friendly", "Z0"), p2 = mk("p2", "friendly", "Z0"); p1.resolve.value = 0; p2.resolve.value = 2;
  const w = world(line(3), [hero, e1, e2, p1, p2], { sixes: 1 }); const s = setup(hero, pw("Empathy", "basic", ["Mass Empathy"]), w.api); const o = s.m.offers(hero, w.state, s.ctx);
  const d = offerById(o, "empathy-mass-drain"); eq(d.stress, 1); d.run(w.state, hero, null, w.api); eq(e1.resolve.value, 5); eq(e2.resolve.value, 5); eq(w.log.rolls.length, 1);
  offerById(o, "empathy-mass-restore").run(w.state, hero, null, w.api); eq(p1.resolve.value, 3); eq(p2.resolve.value, 5);
});
t(["power:Telepathy", "boost:Telepathic Link"], "full action, 1 stress, up to five allies linked", () => {
  const hero = mk("h", "friendly", "Z0"); const pals = Array.from({ length: 6 }, (_, i) => mk(`p${i}`, "friendly", `Z${i}`)); const w = world(line(8), [hero, ...pals]); const s = setup(hero, pw("Telepathy", "basic", ["Telepathic Link"]), w.api);
  const o = s.m.offers(hero, w.state, s.ctx)[0]; eq(o.stress, 1); eq(o.cost, "full"); o.run(w.state, hero, null, w.api); eq(hero.flags.telepathicLink.length, 5);
});
t(["power:Enhanced Senses", "boost:Penetrating Sense"], "sees through disguises and darkness; Penetrating Sense also barriers", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]); setup(hero, pw("Enhanced Senses", "basic", ["Penetrating Sense"]), w.api);
  eq(hero.flags.seesThroughDisguise, true); eq(hero.flags.ignoreDarkness, true); eq(hero.flags.sensesThroughBarriers, true);
});

t(["power:Precognition", "power:Postcognition", "power:Clairvoyance"], "narrative powers add no offers, interrupts or dice (0 bonus)", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]);
  for (const n of ["Precognition", "Postcognition", "Clairvoyance"]) {
    const s = setup(hero, pw(n), w.api); eq((s.m.offers?.(hero, w.state, s.ctx) ?? []).length, 0, n); eq(s.m.diceBonus?.(hero, { kind: "attack" }, s.ctx) ?? 0, 0, n); eq(s.m.modelled, "partial");
  }
});
t(["power:Detection", "power:Telepathy"], "informational powers: flags only, no offers", () => {
  const hero = mk("h", "friendly", "Z0"); const w = world(line(3), [hero]);
  const d = setup(hero, pw("Detection"), w.api); eq(hero.flags.detection, true); eq((d.m.offers?.(hero, w.state, d.ctx) ?? []).length, 0);
  const t2 = setup(hero, pw("Telepathy"), w.api); eq(hero.flags.telepathy, true); eq(t2.m.offers(hero, w.state, t2.ctx).length, 0, "no link boost, no offer");
});
/* ======================= coverage consistency ======================= */
t("coverage", "every catalog item of the area has an entry; every modelled item lists tests that ran", () => {
  const root = join(here, "..", "..", "..");
  const cat = JSON.parse(readFileSync(join(root, "data", "catalog.json"), "utf8"));
  const cov = JSON.parse(readFileSync(join(here, "..", "..", "effects", "modification-movement-sensory.coverage.json"), "utf8"));
  const cats = new Set(["Modification", "Movement", "Sensory"]);
  const powers = [...new Set(cat.powers.filter((p) => cats.has(p.category)).map((p) => p.name))];
  const keys = [...powers.map((n) => `power:${n}`), ...BOOST_NAMES.map((n) => `boost:${n}`), ...LIMIT_NAMES.map((n) => `limit:${n}`)];
  const missingK = keys.filter((k) => !cov[k]); if (missingK.length) throw new Error("missing coverage entries: " + missingK.join(", "));
  const extra = Object.keys(cov).filter((k) => !keys.includes(k)); if (extra.length) throw new Error("unknown coverage entries: " + extra.join(", "));
  for (const n of BOOST_NAMES) truthy(cat.boosts.some((b) => b.name === n), `boost ${n} is not in the catalog`);
  for (const n of LIMIT_NAMES) truthy(cat.limits.some((b) => b.name === n), `limit ${n} is not in the catalog`);
  for (const n of Object.keys(POWER_MODELS)) truthy(powers.includes(n), `power ${n} not in area`);
  for (const [k, v] of Object.entries(cov)) {
    const model = getModel(k.split(":")[0], k.slice(k.indexOf(":") + 1)); truthy(model, `${k} not registered`);
    eq(v.modelled, model.modelled, `${k} modelled`);
    if (v.modelled !== "none") { truthy((v.tests ?? []).length > 0, `${k} has no tests`); for (const tn of v.tests) truthy(passed.has(tn) || tn === "coverage", `${k}: test not run or failed: ${tn}`); }
  }
});

if (process.env.DUMP_TESTS) console.log("DUMP" + JSON.stringify([...passed]));
if (fail) { console.log(`\n${fail} FAILED`); process.exit(1); } else console.log(`\nall ok (${passed.size} tests)`);
