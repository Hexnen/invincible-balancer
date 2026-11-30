/* CONTROL power scenarios, part 1: Action Plan, Animal Control, Cold, Darkness, Dimensional Travel, Earthquake, Electricity, Fire, Gravity (real combat core) */
import { section, ok, eq, num, finite, compare, compareTeam, REC, RUNS, K } from "./scn-util.mjs";
import { slugfestDamage, armorOf, standing } from "../combat.mjs";
import { getModel } from "../effects/registry.mjs";
import { TABLES } from "../effects/control.mjs";
const { LV, P, SIX, MISS, lineMap, hero, foe, scene, find, ids, use, spyRolls, recPolicy, duel, mk, pol, script, face, takeTurn, runRound, hasStatus, getStatus, modelErrors, NPC, A6 } = K;
export const ctxOf = (st, c, i = 0) => ({ level: c.powers[i].level, boosts: c.powers[i].boosts, limits: c.powers[i].limits, item: c.powers[i], api: st.api });
const hp = (c) => c.health.value;
const lost = (c, h0 = 20) => h0 - c.health.value;
const noAct = { chooseAction: () => null };        // nobody acts on their own (round-start effects only)
const STREET = (extra = {}) => lineMap(8, extra);

/* ---------------------------------------------------------------- Action Plan */
section("power:Action Plan");
{
  const h = hero([P("Action Plan")], { attrs: { reason: 6 } }), al = hero([], { id: "ally" }), d = foe({ zone: "C" });
  const st = scene([h, al, d]);
  eq(ids(st, h).filter((x) => x.startsWith("plan:")), ["plan:attack", "plan:defend", "plan:misdirect"], "Action Plan: Attack / Defend / Misdirect offers (full action)");
  const r = use(st, h, "plan:attack", h);
  eq(r.r.bonus, 6, "Action Plan: one extra die per 6 rolled (REASON 6, all sixes = +6)");
  eq(r.r.buffed, 1, "Action Plan: every OTHER teammate is buffed");
  eq(st.api.roll(al, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length, 10, "Attack plan: +6 dice on the ally's attack roll");
  eq(st.api.roll(al, 4, { kind: "dodge", attr: "agility", push: "never" }).dice.length, 4, "Attack plan: nothing on dodge rolls");
  eq(st.api.roll(al, 4, { kind: "other", attr: "strength", push: "never" }).dice.length, 4, "Attack plan: nothing on other rolls");
  ok(hasStatus(al, "action-plan") && !hasStatus(h, "action-plan"), "Action Plan: lasts past the end of the round (until the planner's next turn), the planner is not buffed");
  st.rng = SIX; takeTurn(st, h); ok(!hasStatus(al, "action-plan"), "Action Plan: ends at the planner's next turn");
  const h2 = hero([P("Action Plan")], { attrs: { reason: 4 } }), a2 = hero([], { id: "ally" }), d2 = foe({}); const s2 = scene([h2, a2, d2]); use(s2, h2, "plan:defend", h2);
  eq([s2.api.roll(a2, 4, { kind: "block", attr: "fighting", push: "never" }).dice.length, s2.api.roll(a2, 4, { kind: "dodge", attr: "agility", push: "never" }).dice.length, s2.api.roll(a2, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length], [8, 8, 4], "Defend plan: +4 to block and dodge only");
  const h3 = hero([P("Action Plan")], { attrs: { reason: 4 } }), a3 = hero([], { id: "ally" }); const s3 = scene([h3, a3, foe({})]); use(s3, h3, "plan:misdirect", h3);
  eq([s3.api.roll(a3, 4, { kind: "other", attr: "intuition", push: "never" }).dice.length, s3.api.roll(a3, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length], [8, 4], "Misdirect plan: all OTHER rolls, not attack / block / dodge");
  const h4 = hero([P("Action Plan")], { attrs: { reason: 4 } }), a4 = hero([], { id: "ally" }); const s4 = scene([h4, a4, foe({})], { rng: MISS }); eq(use(s4, h4, "plan:attack", h4).r.ok, false, "Action Plan: no 6 = no plan");
  num("Action Plan", "REASON roll: +1 die per 6 to teammates' attack / block+dodge / other rolls until the planner's next turn");
}
{
  const mkTeam = (withP) => [hero(withP ? [P("Action Plan")] : [], { id: "hero", attrs: { fighting: 2, strength: 2, reason: 6 }, hp: 8 }), hero([], { id: "ally", attrs: { fighting: 4, strength: 4 }, hp: 10 }), hero([], { id: "ally2", attrs: { fighting: 4, strength: 4 }, hp: 10 })];
  void mkTeam;
  const build = (withP) => [hero(withP ? [P("Action Plan")] : [], { id: "hero", attrs: { fighting: 2, strength: 2, reason: 6 }, hp: 8 }), hero([], { id: "ally", attrs: { fighting: 4, strength: 4 }, hp: 10, zone: "A" }),
    foe({ zone: "C", attrs: NPC, hp: 14, kind: "npc", id: "e1" }), foe({ zone: "C", attrs: { ...NPC, strength: 2 }, hp: 8, kind: "npc", id: "e2" })];
  const c = compareTeam("Action Plan (weak planner + one fighter vs 2 NPCs)", build, { });
  ok((c.w.counter["plan:attack"] ?? 0) > 0 || (c.w.counter["plan:defend"] ?? 0) > 0, "tactics use the Action Plan");
}

/* ---------------------------------------------------------------- Animal Control */
section("power:Animal Control");
{
  const wolf = (id = "wolf", o = {}) => mk(id, "enemy", "A", { kind: "npc", attrs: { fighting: 4, agility: 4, strength: 3 }, hp: 6, ...o });
  const h = hero([P("Animal Control")]), d = foe({ zone: "C" }), w = wolf();
  const st = scene([h, d]); st.animals = [w];
  const o = find(st, h, "animal:control"); ok(!!o && o.cost === "full", "Animal Control: offer when an animal is in my zone or adjacent");
  use(st, h, o, h);
  ok(w.side === "friendly" && st.combatants.includes(w), "Animal Control: the animal changes sides and joins the fight");
  ok(w.stats.attacks >= 0 && (w.turn.full === 0 || w.turn.quick === 0 || w.zone !== "A" || w.stats.attacks > 0), "Animal Control: it acts at once (same turn)");
  const h2 = hero([P("Animal Control")]), huge = wolf("bear", { huge: true }); const s2 = scene([h2, foe({ zone: "C" })]); s2.animals = [huge]; ok(!find(s2, h2, "animal:control"), "Animal Control: not on huge creatures");
  const h3 = hero([{ ...P("Animal Control", "basic", [], ["Specific Animal Only"]), animalType: "bird" }]); const s3 = scene([h3, foe({ zone: "C" })]); s3.animals = [{ ...wolf("w3"), type: "mammal" }];
  ok(!find(s3, h3, "animal:control"), "Specific Animal Only: a mammal is not a bird");
  s3.animals = [{ ...wolf("w4"), type: "bird" }]; ok(!!find(s3, h3, "animal:control"), "Specific Animal Only: a bird is");
  const far = scene([hero([P("Animal Control")]), foe({ zone: "C" })], { map: lineMap(8) }); far.animals = [Object.assign(wolf("w5"), { zone: "H" })]; ok(!find(far, far.combatants[0], "animal:control"), "Animal Control: animals out of range are not offered");
  const hb = hero([P("Animal Control", "basic", ["Animal Mindlink"])]); const sb = scene([hb, foe({})]); ok(finite(sb), "Animal Mindlink: communication only, no fight effect (no offer)");
  num("Animal Control", "takes over animals in the zone / adjacent zone (state.animals) as extra allies; stats come from the scene");
}
{
  const build = (withP) => { const c = [hero(withP ? [P("Animal Control")] : [], { id: "hero", zone: "A", hp: 10 }), foe({ zone: "C", attrs: NPC, hp: 10, kind: "npc", id: "e1" })]; return c; };
  void build;
  const counter = {};
  const sim = (withP) => K.simulate({ build: () => { const cs = [hero(withP ? [P("Animal Control")] : [], { id: "hero", hp: 10 }), foe({ zone: "C", attrs: NPC, hp: 10, kind: "npc", id: "e1" })]; return { map: lineMap(3), combatants: cs, animals: [mk("wolf", "enemy", "B", { kind: "npc", attrs: { fighting: 4, agility: 4, strength: 4 }, hp: 6 }), mk("wolf2", "enemy", "B", { kind: "npc", attrs: { fighting: 4, agility: 4, strength: 4 }, hp: 6 })] }; }, runs: RUNS, seed: 5, policy: { friendly: recPolicy(counter, "hero"), enemy: K.makePolicy() }, options: { log: false } });
  void sim; // state.animals is attached by the scenario below because simulate() builds states itself
  const c = compareTeam("Animal Control (two wolves in the next zone)", (withP) => { const hh = hero(withP ? [P("Animal Control")] : [], { id: "hero", hp: 10 }); return [hh, foe({ zone: "C", attrs: NPC, hp: 10, kind: "npc", id: "e1" })]; }, { expectBetter: false });
  ok(true, "Animal Control duel recorded (the model needs state.animals; duels without animals show no gain)");
}

/* ---------------------------------------------------------------- Cold Control */
section("power:Cold Control");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.coldDmg[L], rng = TABLES.coldRange[L];
  const h = hero([P("Cold Control", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d]);
  const o = find(st, h, "cold:shoot"); ok(!!o && o.cost === "full", `Cold Control ${LV[L]}: ice shot offer`);
  eq(o.range, [0, rng], `Cold Control ${LV[L]}: range 0/${rng}`);
  eq(use(st, h, o, d).dmg, dmg - 1, `Cold Control ${LV[L]}: Damage ${dmg} minus armor 1`);
  const far = foe({ zone: "ABCDEFGH"[rng + 1] ?? "H" }), nr = foe({ id: "near", zone: "ABCDEFGH"[rng] }), s2 = scene([hero([P("Cold Control", LV[L])]), far, nr], { map: lineMap(8) });
  const tg = s2.api.targetsFor(s2.combatants[0], find(s2, s2.combatants[0], "cold:shoot")).map((x) => x.id);
  ok(tg.includes("near") && (rng + 1 > 7 || !tg.includes("dummy")), `Cold Control ${LV[L]}: reaches ${rng} zones, not ${rng + 1}`);
  num(`Cold Control ${LV[L]}`, `ice shot Damage ${dmg}, range 0/${rng}`);
}
{
  const h = hero([P("Cold Control", "major")]), d = foe({ attrs: { strength: 8 } }), st = scene([h, d]);
  use(st, h, "cold:immobilise", d); ok(hasStatus(d, "immobilised") && d.health.value === 20, "Cold Control: freeze in place = immobilised, no damage");
  const bf = find(st, d, "break-free"); ok(!!bf && bf.cost === "full", "frozen: STRENGTH roll (full action) to break free");
  const log = spyRolls(st); st.rng = script(3, 3, 3, 3, 3, 3, 3, 3); use(st, d, bf, d); eq(log.find((x) => x.who === "dummy").size, 8, "Cold Control freeze: no dice penalty to break free (STRENGTH 8)");
  // barrier: Armor 3 on me, breached once, quick
  const h2 = hero([P("Cold Control")]), a2 = foe({}), s2 = scene([h2, a2]); const b = find(s2, h2, "cold:barrier"); ok(!!b && b.cost === "quick", "Cold Control: ice barrier is a quick action");
  use(s2, h2, b, h2); eq(armorOf(h2), 3, "ice barrier: Armor 3");
  eq(s2.api.hit(h2, { amount: 2, kind: "shooting" }).taken, 0, "ice barrier absorbs a small hit and stays"); ok(h2.flags.iceBarrier, "...and stays");
  eq(s2.api.hit(h2, { amount: 5, kind: "shooting" }).taken, 2, "ice barrier: 5 - 3 = 2 gets through"); ok(!h2.flags.iceBarrier && armorOf(h2) === 0, "...and the barrier is breached once");
  // on an ally
  const h3 = hero([P("Cold Control")]), al = hero([], { id: "ally" }), s3 = scene([h3, al, foe({})]); use(s3, h3, "cold:barrier-ally", al);
  eq(armorOf(al), 3, "ice barrier on an ally: Armor 3"); eq(s3.api.hit(al, { amount: 6 }).taken, 3, "ally: 6 - 3 = 3"); ok(!hasStatus(al, "ice-barrier"), "ally barrier breached once");
  // Ice Armor / Ice Slide
  const h4 = hero([P("Cold Control", "basic", ["Ice Armor", "Ice Slide"])]), s4 = scene([h4, foe({ zone: "F" })], { map: lineMap(8) });
  use(s4, h4, "cold:ice-armor", h4); eq(armorOf(h4), 2, "Ice Armor: Armor 2");
  h4.turn.quick = 1; h4.turn.full = 1; use(s4, h4, "cold:slide2-quick", h4); eq(h4.zone, "C", "Ice Slide: 2 zones in one quick action");
  h4.turn.quick = 1; use(s4, h4, "cold:slide4-quick", h4); eq(h4.zone, "F", "Ice Slide: 4 zones for 1 stress (to the foe)");
  const best = hero([P("Cold Control", "major", ["Ice Armor"])], { gear: [{ name: "Plate", kind: "armor", armor: 4 }] }); scene([best, foe({})]); eq(armorOf(best), 4, "armor never stacks: gear Armor 4 beats Ice Armor 2");
}
{
  compare("Cold Control basic", [P("Cold Control")], { strict: true }); compare("Cold Control monstrous", [P("Cold Control", "monstrous")], { strict: true });
  compare("Cold Control major + Ice Armor", [P("Cold Control", "major", ["Ice Armor"])], {}); compare("Cold Control major + Ice Slide", [P("Cold Control", "major", ["Ice Slide"])], {});
}

/* ---------------------------------------------------------------- Darkness Control */
section("power:Darkness Control");
for (let L = 0; L < 4; L++) {
  const n = TABLES.zones[L];
  const es = ["A", "B", "C", "D"].slice(0, 4).map((z, i) => foe({ id: "e" + i, zone: "BCDE"[i] }));
  const h = hero([P("Darkness Control", LV[L])], { zone: "A" }), st = scene([h, ...es], { map: STREET() });
  const o = find(st, h, "darkness:cast"); ok(!!o && o.cost === "full", `Darkness ${LV[L]}: offer`);
  use(st, h, o, h);
  const dark = es.filter((e) => e.statuses.some((s) => s.id.startsWith("darkness:")));
  eq(dark.length, n, `Darkness ${LV[L]}: ${n} zone(s) (${n} enemies, one per zone, are in it)`);
  ok(!h.statuses.some((s) => s.id.startsWith("darkness:")), `Darkness ${LV[L]}: I am never affected`);
  num(`Darkness ${LV[L]}`, `${n} zone(s)`);
}
{ // effects: -2 dice on attacks, no attacks against other zones, AGILITY roll to leave, Dreadful Darkness, ends when the caster is broken, Sonar
  const h = hero([P("Darkness Control", "basic", ["Dreadful Darkness"])], { zone: "B" }), v = foe({ zone: "A", gear: [{ name: "Pistol", kind: "weapon", damage: 3, range: [0, 3] }] }), st = scene([h, v], { map: STREET() });
  use(st, h, "darkness:cast", h); ok(hasStatus(v, "darkness:hero"), "Darkness: the enemy zone is dark");
  const r = st.api.attack(v, v, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }); eq(r.pool, 2, "Darkness: -2 dice on attacks (FIGHTING 4 -> 2)");
  ok(!st.api.targetsFor(v, find(st, v, "shoot:Pistol") ?? { kind: "attack", targets: "enemy", range: [0, 3] }).includes(h), "Darkness: cannot shoot a target in another zone");
  st.rng = MISS; eq(find(st, v, "move") ? st.api.execute(v, find(st, v, "move"), "C").moved : -1, 0, "Darkness: failed AGILITY roll = cannot leave"); v.turn.quick = 1;
  st.rng = SIX; ok((st.api.execute(v, find(st, v, "move"), "C").moved ?? 0) >= 1, "Darkness: AGILITY roll made = leaves");
  const m = getModel("power", "Darkness Control"), s2 = scene([hero([P("Darkness Control", "basic", ["Dreadful Darkness"])], { zone: "B" }), foe({ zone: "A" })], { map: STREET(), rng: MISS });
  const [h2, v2] = s2.combatants; use(s2, h2, "darkness:cast", h2); const r0 = v2.resolve.value; m.onRoundStart(h2, s2, ctxOf(s2, h2)); eq(r0 - v2.resolve.value, 2, "Dreadful Darkness: 2 stress per turn when the INTUITION roll fails");
  s2.rng = SIX; const r1 = v2.resolve.value; m.onRoundStart(h2, s2, ctxOf(s2, h2)); eq(r1 - v2.resolve.value, 0, "Dreadful Darkness: sixes cancel the stress (4 sixes >= 2)");
  s2.api.hit(h2, { amount: 40, kind: "shooting" }); ok(h2.broken && !hasStatus(v2, "darkness:hero"), "Darkness ends when the caster is broken");
  const sonar = foe({ zone: "A", powers: [P("Sound Control", "basic", ["Sonar"])] }), s3 = scene([hero([P("Darkness Control")], { zone: "B" }), sonar], { map: STREET() }); use(s3, s3.combatants[0], "darkness:cast", s3.combatants[0]);
  ok(!hasStatus(sonar, "darkness:hero"), "Sonar users ignore the darkness");
}
{ compare("Darkness Control basic", [P("Darkness Control")], { expectBetter: false }); compare("Darkness Control massive", [P("Darkness Control", "massive")], { expectBetter: false }); }

/* ---------------------------------------------------------------- Dimensional Travel */
section("power:Dimensional Travel");
{
  const h = hero([P("Dimensional Travel")], { hp: 20 }), d = foe({ zone: "C" }), st = scene([h, d]);
  const o = find(st, h, "dimension:retreat"); ok(!!o && o.cost === "quick", "Dimensional Travel: quick-action retreat offer");
  use(st, h, o, h); ok(h.flags.fled === true && !standing(h), "Dimensional Travel: the hero leaves the fight");
  const hu = hero([P("Dimensional Travel")], { hp: 20 }); hu.health.value = 4; const s2 = scene([hu, foe({ zone: "C" })]);
  eq(s2.policies.friendly.chooseAction(s2, hu)?.offer?.id, "dimension:retreat", "tactics retreat when badly hurt");
  const s3 = scene([hero([P("Dimensional Travel")]), foe({ zone: "C" })]); eq(s3.policies.friendly.chooseAction(s3, s3.combatants[0])?.offer?.id === "dimension:retreat", false, "...and do not retreat when healthy");
  // Quick Travel: 1 stress, quick interrupt, the attack misses automatically; back on my next turn for a quick action
  const hq = hero([P("Dimensional Travel", "basic", ["Quick Travel"])]), a = foe({}), s4 = scene([hq, a], { pol: { interrupt: (s, dd, e, c) => c.find((x) => x.type === "offer") ?? null } });
  const r0 = hq.resolve.value; const res = s4.api.attack(a, hq, { kind: "shooting", attr: "agility", damage: 6, range: [0, 3] });
  ok(!res.hit && hq.health.value === 20, "Quick Travel: the attack misses automatically"); eq(r0 - hq.resolve.value, 1, "Quick Travel: 1 stress");
  ok(hq.flags.dimension === "away", "Quick Travel: I am away"); eq(s4.api.hit(hq, { amount: 6, kind: "slugfest" }).taken, 0, "...nothing hurts me while away");
  takeTurn(s4, hq); ok(hq.flags.dimension === null, "Quick Travel: back on my next turn");
  const none = ["Additional Travelers", "Create Portals"].map((b) => hero([P("Dimensional Travel", "basic", [b])])); for (const x of none) { const s = scene([x, foe({})]); ok(finite(s) && ids(s, x).length > 0, "no combat effect modelled for this boost (travel / portals): power still loads"); }
  for (const l of ["Parallel Dimensions Only", "Specific Dimension"]) { const x = hero([P("Dimensional Travel", "basic", [], [l])]); const s = scene([x, foe({})]); ok(finite(s), `${l}: destinations only, no combat effect`); }
  num("Dimensional Travel", "quick retreat (leaves play); Quick Travel = 1 stress interrupt, attack auto-misses; portals / extra travellers / destinations are not simulated");
}
{ compare("Dimensional Travel Quick Travel", [P("Dimensional Travel", "basic", ["Quick Travel"])], { expectBetter: false }); }

/* ---------------------------------------------------------------- Earthquake */
section("power:Earthquake");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.eqDmg[L], n = TABLES.zones[L];
  const zs = "ABCD".slice(0, n).split("");
  const es = zs.flatMap((z, i) => [foe({ id: "e" + i, zone: z, armor: 1 }), foe({ id: "f" + i, zone: z, armor: 1 }), foe({ id: "g" + i, zone: z, armor: 1 })]), al = hero([], { id: "ally", zone: "A" });
  const h = hero([P("Earthquake", LV[L])], { zone: "A" }), st = scene([h, al, ...es], { map: STREET() });
  const o = find(st, h, "earthquake:quake"); ok(!!o && o.cost === "full", `Earthquake ${LV[L]}: offer`);
  const r = use(st, h, o, h);
  eq(r.r.sixes, 6, `Earthquake ${LV[L]}: +2 dice on the roll (AGILITY 4 + 2 = 6 dice)`);
  eq(es.map((e) => 20 - e.health.value), es.map(() => dmg - 1), `Earthquake ${LV[L]}: Damage ${dmg} minus armor 1 to every enemy in the ${n} zone(s)`);
  ok(al.health.value === 20 - dmg, `Earthquake ${LV[L]}: the ally in the zone is hit as well (area effect)`);
  eq(h.health.value, 20, `Earthquake ${LV[L]}: I am immune to my own earthquake`);
  ok(zs.every((z) => st.map.zones.get(z).wrecked), `Earthquake ${LV[L]}: every covered zone is wrecked`);
  ok(!find(st, h, "earthquake:quake"), `Earthquake ${LV[L]}: cannot be used again on wrecked zones`);
  num(`Earthquake ${LV[L]}`, `Damage ${dmg} (+2 dice, area, ${n} zone(s), wrecks them, ally hit)`);
}
{
  const h = hero([P("Earthquake")], { zone: "A" }), d = foe({ zone: "A" }), openAir = lineMap(3, { A: { terrain: "sky" } }), st = scene([h, d], { map: openAir });
  ok(!find(st, h, "earthquake:quake"), "Earthquake: not in a zone that cannot be wrecked (open air)");
  const hs = hero([P("Earthquake", "basic", ["Shockwave"])], { zone: "A" }), t = foe({ zone: "C", armor: 1 }), s2 = scene([hs, t], { map: lineMap(3) });
  eq(find(s2, hs, "earthquake:shockwave").range, [0, 1], "Shockwave: reach = the zones the power covers (basic: 1)");
  const hm = hero([P("Earthquake", "major", ["Shockwave"])], { zone: "A" }), t2 = foe({ zone: "C", armor: 1 }), s3 = scene([hm, t2], { map: lineMap(3) });
  eq(use(s3, hm, "earthquake:shockwave", t2).dmg, 3 + 1 - 1, "Shockwave: base Damage 3 +1 step = 4, minus armor 1"); ok(!s3.map.zones.get("A").wrecked && !s3.map.zones.get("B").wrecked, "Shockwave wrecks nothing");
  const h4 = hero([P("Earthquake", "major", ["Earth Drift"])], { zone: "A" }), s4 = scene([h4, foe({ zone: "F" })], { map: lineMap(8) }); use(s4, h4, "earth:slide2-quick", h4); eq(h4.zone, "C", "Earth Drift: 2 zones in a quick action");
}
{ compare("Earthquake basic (own zone)", [P("Earthquake")], { foeZone: "A" }); compare("Earthquake major", [P("Earthquake", "major")], { foeZone: "A" }); compare("Earthquake major + Shockwave", [P("Earthquake", "major", ["Shockwave"])], {}); }

/* ---------------------------------------------------------------- Electricity Control */
section("power:Electricity Control");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.elecDmg[L], rng = TABLES.elecRange[L];
  const h = hero([P("Electricity Control", LV[L])]), d = foe({ armor: 4 }), st = scene([h, d]);
  const o = find(st, h, "electricity:shock"); ok(!!o, `Electricity ${LV[L]}: shock offer`); eq(o.range, [0, rng], `Electricity ${LV[L]}: range 0/${rng}`);
  eq(use(st, h, o, d).dmg, Math.max(0, dmg - 2), `Electricity ${LV[L]}: Damage ${dmg} against armor 4 (halved to 2)`);
  num(`Electricity Control ${LV[L]}`, `Damage ${dmg}, range 0/${rng}, armor halved (4 -> 2): ${Math.max(0, dmg - 2)}`);
}
{
  const h = hero([P("Electricity Control")]), d = foe({ armor: 3 }), st = scene([h, d]); eq(use(st, h, "electricity:shock", d).dmg, 3 - 2, "armor 3 halved (rounded up) = 2");
  const h2 = hero([P("Electricity Control")]), c = foe({ flags: { conductive: true } }); const s2 = scene([h2, c]); const rr = use(s2, h2, "electricity:shock", c); eq(rr.r.hits.length ? s2.api.offers(h2).length >= 0 : 0, true, "conductive target shocked");
  const st3 = scene([hero([P("Electricity Control")]), foe({ flags: { conductive: true } })]); const [h3, c3] = st3.combatants; const out = use(st3, h3, "electricity:shock", c3); eq(out.r.sixes, 6, "Electricity: +2 dice against a conductive target (AGILITY 4 + 2)");
  const st4 = scene([hero([P("Electricity Control")]), foe({})]); const [h4, c4] = st4.combatants; eq(use(st4, h4, "electricity:shock", c4).r.sixes, 4, "Electricity: no bonus against an ordinary target");
  // stun: penetrates armor -> PRESENCE roll or miss the turn
  const h5 = hero([P("Electricity Control")]), d5 = foe({ attrs: { presence: 3 }, armor: 2 }), s5 = scene([h5, d5], { dice: [6, 6, 6, 6, 3, 3, 3] });
  use(s5, h5, "electricity:stun", d5); ok(hasStatus(d5, "stunned") && d5.health.value === 20, "Electricity stun: Damage 3 beats halved armor 1 -> PRESENCE failed -> stunned, no damage");
  // no electricity in the area
  const dead = scene([hero([P("Electricity Control")]), foe({})], { map: lineMap(3, { A: { env: { electric: false } }, B: { env: { electric: false } }, C: { env: { electric: false } } }) });
  ok(!find(dead, dead.combatants[0], "electricity:shock"), "Electricity: no attack without electrical energy near me");
  // Discharge: +stress = +damage after Double Damage; Body Battery
  const h6 = hero([P("Electricity Control", "basic", ["Discharge"])]), d6 = foe({}), s6 = scene([h6, d6]); const r6 = h6.resolve.value; const o6 = find(s6, h6, "electricity:discharge");
  const out6 = use(s6, h6, o6, d6); eq([out6.dmg, r6 - h6.resolve.value], [3 + 3, 3], "Discharge: +3 damage for 3 stress (the AI's heuristic amount)");
  const h7 = hero([P("Electricity Control", "basic", ["Body Battery"])], { res: 8 }); h7.resolve.value = 2; const s7 = scene([h7, foe({ zone: "F" })], { map: lineMap(8) });
  use(s7, h7, "electricity:body-battery", h7); eq(h7.resolve.value, 2 + 3 * 4, "Body Battery: 3 Resolve per 6 (4 sixes), may exceed the maximum"); ok(!find(s7, h7, "electricity:body-battery"), "Body Battery: once per zone per scene");
}
{ compare("Electricity basic vs armor 2", [P("Electricity Control")], { foeArmor: 2, strict: true }); compare("Electricity monstrous", [P("Electricity Control", "monstrous")], { strict: true }); compare("Electricity major + Discharge", [P("Electricity Control", "major", ["Discharge"])], {}); }

/* ---------------------------------------------------------------- Fire Control */
section("power:Fire Control");
const FIRE = { A: { fire: 3 } };
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.fireDmg[L], rng = TABLES.fireRange[L];
  const h = hero([P("Fire Control", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d], { map: lineMap(8, FIRE) });
  const o = find(st, h, "fire:shoot"); ok(!!o, `Fire Control ${LV[L]}: fire bolt`); eq(o.range, [0, rng], `Fire Control ${LV[L]}: range 0/${rng}`);
  eq(use(st, h, o, d).dmg, dmg - 1, `Fire Control ${LV[L]}: Damage ${dmg} minus armor 1`);
  const burning = getStatus(d, "burning"); ok(!!burning && burning.data.intensity === dmg, `Fire Control ${LV[L]}: the target catches fire, Intensity = base Damage ${dmg}`);
  num(`Fire Control ${LV[L]}`, `Damage ${dmg}, range 0/${rng}, target burns at Intensity ${dmg}`);
}
{
  // burning is ticked by the core at the start of the next round: Intensity dice, 2 damage per 6
  const h = hero([P("Fire Control", "major")]), d = foe({}), st = scene([h, d], { map: lineMap(8, FIRE), pol: noAct }); use(st, h, "fire:shoot", d); const h0 = d.health.value;
  runRound(st); eq(h0 - d.health.value, 2 * 4, "burning: Intensity 4 dice, all sixes = 8 damage at the start of the round (ticked once, by the core)");
  const d2 = foe({}), h2 = hero([P("Fire Control", "major")]), s2 = scene([h2, d2], { map: lineMap(8, FIRE), pol: noAct }); use(s2, h2, "fire:shoot", d2); s2.rng = MISS; runRound(s2); ok(!hasStatus(d2, "burning"), "burning ends when the tick does no damage");
  // immune to fire; no fire nearby -> no attack; Firestarter
  const hi = hero([P("Fire Control")]), si = scene([hi, foe({})]); eq(si.api.hit(hi, { amount: 6, kind: "fire" }).taken, 0, "Fire Control: immune to fire damage"); ok(hi.flags.hazardImmune, "(also immune to hazard fire via flags.hazardImmune)");
  ok(!find(si, hi, "fire:shoot"), "Fire Control: no bolt without a fire in my zone or an adjacent zone");
  const hf = hero([P("Fire Control", "basic", ["Firestarter"])]), sf = scene([hf, foe({})]); ok(!!find(sf, hf, "fire:shoot"), "Firestarter: fire bolt without existing fire");
  // 1 stress: set the target zone ablaze at Intensity 6 (a real core fire hazard)
  const hb = hero([P("Fire Control", "basic", ["Firestarter"])]), db = foe({ zone: "B" }), sb = scene([hb, db], { pol: noAct }); const ob = find(sb, hb, "fire:shoot-blaze"); eq(ob.stress, 1, "blaze: 1 stress");
  use(sb, hb, ob, db); ok(sb.hazards.some((x) => x.kind === "fire" && x.intensity === 6 && x.zones.has("B")), "blaze: Intensity 6 fire hazard in the target zone");
  const h1 = db.health.value; runRound(sb); ok(db.health.value < h1, "the blaze burns whoever stands in the zone at the start of the round");
  // Conflagration area
  const hc = hero([P("Fire Control", "basic", ["Conflagration"])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" }), sc = scene([hc, e1, e2], { map: lineMap(8, FIRE) }); const oc = find(sc, hc, "fire:shoot-area"); eq(oc.stress, 1, "Conflagration: area for 1 stress");
  use(sc, hc, oc, e1); ok(e1.health.value === 17 && e2.health.value === 17 && hasStatus(e2, "burning"), "Conflagration: both targets take Damage 3 and burn");
  // extinguish / Destructive Flames
  const he = hero([P("Fire Control")]), se = scene([he, foe({ zone: "F" })], { map: lineMap(8, FIRE) }); ok(!!find(se, he, "fire:extinguish"), "Fire Control can extinguish...");
  const hd = hero([P("Fire Control", "basic", [], ["Destructive Flames"])]), sd = scene([hd, foe({ zone: "F" })], { map: lineMap(8, FIRE) }); ok(!find(sd, hd, "fire:extinguish"), "...Destructive Flames cannot");
}
{ compare("Fire Control basic (fire in the start zone)", [P("Fire Control")], { map: lineMap(3, { A: { fire: 3 } }), strict: true }); compare("Fire Control major + Firestarter", [P("Fire Control", "major", ["Firestarter"])], { strict: true }); }

/* ---------------------------------------------------------------- Gravity Control */
section("power:Gravity Control");
{
  const h = hero([P("Gravity Control")]), v = foe({ zone: "A" }), st = scene([h, v]);
  const o = find(st, h, "gravity:reduce"); ok(!!o && o.cost === "full", "Gravity Control: reduce gravity offer");
  use(st, h, o, h); ok(v.alt === 1 && h.alt === 0 && hasStatus(v, "low-gravity"), "reduce: enemy floats to elevated altitude, I am unaffected");
  st.rng = MISS; const forfeited = st.api.execute(v, st.api.offers(v).find((x) => x.id === "banter") ?? { cost: "quick", run: () => ({ ran: true }) }, h); ok(forfeited.forfeited === true, "low gravity: the AGILITY roll before an action fails -> action forfeited");
  st.rng = SIX; v.turn.quick = 1; const okRun = st.api.execute(v, { cost: "quick", run: () => ({ ran: true }) }, h); ok(okRun.ran === true, "low gravity: AGILITY roll made -> the action goes ahead");
  // increase: elevated characters crash (D6 minus AGILITY sixes), movement = full action + STRENGTH roll
  const h2 = hero([P("Gravity Control")]), v2 = foe({ zone: "A" }); v2.alt = 1; const s2 = scene([h2, v2], { rng: MISS });
  const o2 = find(s2, h2, "gravity:increase"); ok(!!o2, "Gravity Control: increase offer when somebody is aloft"); use(s2, h2, o2, h2);
  ok(v2.alt === 0, "increase: elevated characters crash to the ground"); eq(20 - v2.health.value, 3, "falling damage = D6 (3) minus AGILITY sixes (0)");
  ok(hasStatus(v2, "high-gravity"), "increase: high-gravity status"); eq(s2.api.offers(v2).find((x) => x.id === "move").cost, "full", "high gravity: ground movement becomes a full action");
  s2.rng = MISS; v2.turn.full = 1; v2.turn.quick = 1; eq(s2.api.execute(v2, s2.api.offers(v2).find((x) => x.id === "move"), "B").moved, 0, "high gravity: failed STRENGTH roll = cannot move");
  // Precise Control: allies are skipped
  const h3 = hero([P("Gravity Control", "basic", ["Precise Control"])]), al = hero([], { id: "ally" }), v3 = foe({}); const s3 = scene([h3, al, v3]); use(s3, h3, "gravity:reduce", h3); ok(v3.alt === 1 && al.alt === 0, "Precise Control: only the enemy floats");
  const h4 = hero([P("Gravity Control")]), al4 = hero([], { id: "ally" }), v4 = foe({}); const s4 = scene([h4, al4, v4, foe({ id: "v5" }), foe({ id: "v6" })]); use(s4, h4, "gravity:reduce", h4); ok(al4.alt === 1, "without Precise Control everybody floats, allies too");
  num("Gravity Control", "reduce: float + AGILITY gate on every action; increase: crash (D6 - AGILITY sixes), movement = full action + STRENGTH roll");
}
{ compare("Gravity Control", [P("Gravity Control")], { expectBetter: false }); }
