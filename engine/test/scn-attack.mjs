/* ATTACK power scenarios (Blast, Distress, Stun, Affliction, Snare, Strike, Emanation) on the real combat core */
import { section, ok, eq, num, finite, compare, sixesFor, REC, RUNS, K, TABLE } from "./scn-util.mjs";
import { slugfestDamage, armorOf, standing } from "../combat.mjs";
const { LV, P, SIX, MISS, lineMap, hero, foe, scene, find, ids, use, spyRolls, recPolicy, duel, mk, pol, script, face, takeTurn, runRound, hasStatus, getStatus, modelErrors, NPC, A6 } = K;

/* ============================================================================================================================================ */
/* ATTACK POWERS                                                                                                                                  */
/* ============================================================================================================================================ */

/* ---------------------------------------------------------------- Blast */
section("power:Blast");
for (let L = 0; L < 4; L++) {
  const dmg = TABLE.Blast.damage[L], rng = TABLE.Blast.range[L];
  const h = hero([P("Blast", LV[L])]), d = foe({ armor: 1 });
  const st = scene([h, d]);
  const o = find(st, h, "Blast");
  ok(!!o && o.cost === "full" && o.stress === 0, `Blast ${LV[L]}: offer, full action, no stress`);
  eq(o.range, [0, rng], `Blast ${LV[L]} range`);
  const r = use(st, h, o, d);
  eq(r.dmg, dmg - 1, `Blast ${LV[L]}: Damage ${dmg} minus armor 1`);
  ok(h.turn.full === 0, `Blast ${LV[L]}: costs the full action`);
  ok(finite(st), `Blast ${LV[L]}: no NaN`);
  // range: reachable at the maximum distance, not beyond
  const h2 = hero([P("Blast", LV[L])]), far = foe({ zone: "ABCDEFGH"[rng], armor: 0 }), far2 = foe({ id: "far2", zone: "ABCDEFGH"[rng + 1] ?? "H", armor: 0 });
  const st2 = scene([h2, far, far2], { map: lineMap(8) });
  const tg = st2.api.targetsFor(h2, find(st2, h2, "Blast")).map((x) => x.id);
  ok(tg.includes("dummy") && (rng + 1 > 7 || !tg.includes("far2")), `Blast ${LV[L]}: reaches ${rng} zones but not ${rng + 1} (${tg})`);
  num(`Blast ${LV[L]} vs armor 1`, `${dmg - 1} dmg, range 0/${rng}`);
}
{ // double damage on a surplus six (the default test policy picks none; ask for it)
  const h = hero([P("Blast", "major")]), d = foe({ armor: 2 });
  const st = scene([h, d], { rng: script(6, 6, 6, 6), pol: { stunts: (s, a, t, extra, opts) => (opts.some((x) => x.id === "double") ? ["double"] : []) } });
  eq(use(st, h, "Blast", d).dmg, 2 * 4 - 2, "Blast Major: Double Damage stunt = 2x4 minus armor 2");
}
{ // Burst Effect: 1 stress, area, friendly fire, attacker excluded, everyone dodges separately
  const h = hero([P("Blast", "major", ["Burst Effect (Blast)"])]), e1 = foe({ id: "e1", armor: 0 }), e2 = foe({ id: "e2", armor: 0 }), al = hero([], { id: "ally" });
  al.zone = "A";
  const st = scene([h, e1, e2, al]);
  const o = find(st, h, "Blast:burst");
  ok(!!o && o.stress === 1, "Burst Effect: area offer costs 1 stress");
  const res0 = h.resolve.value;
  use(st, h, o, e1);
  ok(h.resolve.value === res0 - 1, "Burst: 1 stress paid");
  ok(e1.health.value === 16 && e2.health.value === 16 && al.health.value === 16 && h.health.value === 20, "Burst: Damage 4 to both enemies AND the ally, not the attacker");
}
{ // area attack: each target dodges on its own
  const h = hero([P("Blast", "major", ["Burst Effect (Blast)"])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" });
  const st = scene([h, e1, e2], { dice: [6, 6, 6, 6, /*e1 dodge*/ 6, 6, 6, 6, 3, 3, 3, 3], pol: { interrupt: (s, d, e, c) => c.find((x) => x.type === "dodge") ?? null } });
  // defences are declared first: e1 dodges (4 sixes? they consume the first 4 dice) -> make the dodge roll first then attack
  st.rng = script(6, 6, 6, 6, /*e2 dodge*/ 3, 3, 3, 3, /*attack*/ 6, 6, 6, 6);
  use(st, h, "Blast:burst", e1);
  ok(e1.health.value === 20 && e2.health.value === 16, "Burst: e1's dodge cancelled its hit, e2's failed dodge did not");
}
{ // Quick Blast: shooting interrupt when shot at, 1 stress, before the attack against me is resolved
  const h = hero([P("Blast", "basic", ["Quick Blast"])]), s = foe({ attrs: { agility: 4 }, gear: [{ name: "Pistol", kind: "weapon", damage: 3, range: [0, 3] }] });
  const st = scene([h, s], { pol: { interrupt: (st2, d, e, c) => c.find((x) => x.type === "offer") ?? null } });
  const res0 = h.resolve.value;
  st.api.attack(s, h, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3], label: "Pistol" });
  ok(s.health.value < 20, `Quick Blast: the shooter took the interrupt shot first (${s.health.value})`);
  ok(h.resolve.value === res0 - 1, "Quick Blast: 1 stress charged for the interrupt");
  ok(h.turn.quick === 0 && h.turn.full === 1, "Quick Blast: a quick action spent, the full action is kept");
  const h2 = hero([P("Blast", "basic")]), s2 = foe({});
  const st2 = scene([h2, s2], { pol: { interrupt: (st3, d, e, c) => c.find((x) => x.type === "offer") ?? null } });
  st2.api.attack(s2, h2, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3] });
  ok(s2.health.value === 20, "without the boost there is no interrupt shot");
  const h3 = hero([P("Blast", "basic", ["Quick Blast"])]), s3 = foe({});
  const st3 = scene([h3, s3], { pol: { interrupt: (st4, d, e, c) => c.find((x) => x.type === "offer") ?? null } });
  st3.api.attack(s3, h3, { kind: "slugfest", attr: "fighting", damage: 3 });
  ok(s3.health.value === 20, "Quick Blast only answers SHOOTING attacks (not slugfest)");
}
{ // Deadly Blast: sharp, the Deadly Hit stunt gives a critical injury without breaking
  const h = hero([P("Blast", "major", ["Deadly Blast"])]), d = foe({});
  const st = scene([h, d], { rng: script(6, 6, 6, 6, 4, 4, 4, 4), pol: { stunts: (s, a, t, extra, opts) => (opts.some((x) => x.id === "deadly") ? ["deadly"] : []) } });
  use(st, h, "Blast", d);
  ok(d.crits.length === 1 && !d.broken, `Deadly Blast: Deadly Hit crit without breaking (${d.crits.map((c) => c.id)})`);
  const h2 = hero([P("Blast", "major")]), d2 = foe({});
  const st2 = scene([h2, d2], { pol: { stunts: (s, a, t, extra, opts) => (opts.some((x) => x.id === "deadly") ? ["deadly"] : []) } });
  use(st2, h2, "Blast", d2);
  ok(d2.crits.length === 0, "plain Blast is not sharp: no Deadly Hit option");
}
{ // Exhausting Blast, Reduced Range
  const h = hero([P("Blast", "major", [], ["Exhausting Blast"])]), d = foe({});
  const st = scene([h, d]);
  const o = find(st, h, "Blast"); eq(o.stress, 1, "Exhausting Blast: 1 stress per use");
  const r0 = h.resolve.value; use(st, h, o, d); eq(h.resolve.value, r0 - 1, "Exhausting Blast: resolve lost");
  const h2 = hero([P("Blast", "monstrous", [], ["Reduced Range (Blast)"])]), n1 = foe({ zone: "B" }), n2 = foe({ id: "n2", zone: "C" });
  const st2 = scene([h2, n1, n2]);
  eq(find(st2, h2, "Blast").range, [0, 1], "Reduced Range: 0/1 regardless of level");
  const tg = st2.api.targetsFor(h2, find(st2, h2, "Blast")).map((x) => x.id);
  ok(tg.includes("dummy") && !tg.includes("n2"), "Reduced Range: cannot shoot 2 zones");
}
{ // wrong stress when stressed out: offer unavailable? (stress 1 with 0 resolve)
  const h = hero([P("Blast", "basic", ["Burst Effect (Blast)"])], { res: 0 }), d = foe({});
  const st = scene([h, d]);
  ok(!find(st, h, "Blast:burst") && !!find(st, h, "Blast"), "stressed out: no stress-paying Burst, plain Blast remains");
}
{ // tactics: chosen, and the power makes the hero stronger
  const c = compare("Blast basic", [P("Blast")], { strict: true });
  ok((c.w.counter.Blast ?? 0) > 0, "tactics choose Blast in duels");
  compare("Blast major", [P("Blast", "major")], { strict: true });
  compare("Blast massive", [P("Blast", "massive")], { strict: true });
  compare("Blast monstrous", [P("Blast", "monstrous")], { strict: true });
  const b = compare("Blast major + Burst Effect", [P("Blast", "major", ["Burst Effect (Blast)"])], {});
  compare("Blast major + Quick Blast", [P("Blast", "major", ["Quick Blast"])], {});
  compare("Blast major + Deadly Blast", [P("Blast", "major", ["Deadly Blast"])], {});
  compare("Blast major, Exhausting Blast (limit)", [P("Blast", "major", [], ["Exhausting Blast"])], {});
  compare("Blast major, Reduced Range (limit)", [P("Blast", "major", [], ["Reduced Range (Blast)"])], {});
}

/* ---------------------------------------------------------------- Distress */
section("power:Distress");
for (let L = 0; L < 4; L++) {
  const dmg = TABLE.Distress.damage[L];
  const h = hero([P("Distress", LV[L])]), d = foe({ armor: 1 });
  const st = scene([h, d]);
  const o = find(st, h, "Distress");
  ok(!!o, `Distress ${LV[L]}: offer`);
  eq(o.range, [0, TABLE.Distress.range[L]], `Distress ${LV[L]} range`);
  const r = use(st, h, o, d);
  eq(d.resolve.value, 8 - (dmg - 1), `Distress ${LV[L]}: Damage ${dmg} minus armor 1 becomes stress`);
  eq(d.health.value, 20, `Distress ${LV[L]}: no Health lost`);
  num(`Distress ${LV[L]} vs armor 1`, `${dmg - 1} stress`);
}
{ // Mental Distress: any mental attribute, armor has no effect
  const h = hero([P("Distress", "major", ["Mental Distress"])], { attrs: { agility: 1, reason: 6 } }), d = foe({ armor: 3 });
  const st = scene([h, d]);
  const rr = use(st, h, "Distress", d);
  eq(d.resolve.value, 8 - 4, "Mental Distress: armor 3 ignored, 4 stress");
  eq(rr.r.pool, 6, "Mental Distress: rolled the best mental attribute (REASON 6, not AGILITY 1)");
  const h2 = hero([P("Distress", "major")]), d2 = foe({ armor: 3 });
  const st2 = scene([h2, d2]); use(st2, h2, "Distress", d2);
  eq(d2.resolve.value, 8 - 1, "plain Distress: armor 3 reduces Damage 4 to 1 stress");
}
{ // Burst, Exhausting, Reduced Range
  const h = hero([P("Distress", "basic", ["Burst Effect (Distress)"], ["Exhausting Distress"])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" });
  const st = scene([h, e1, e2]);
  const o = find(st, h, "Distress:burst"); eq(o.stress, 2, "Distress: burst 1 + exhausting 1 stress");
  use(st, h, o, e1); ok(e1.resolve.value === 5 && e2.resolve.value === 5, "Distress burst: both targets take 3 stress");
  const h2 = hero([P("Distress", "massive", [], ["Reduced Range (Distress)"])]); eq(find(scene([h2, foe({})]), h2, "Distress").range, [0, 1], "Distress Reduced Range 0/1");
}
{ const c = compare("Distress basic", [P("Distress")], { strict: false }); ok(true, "Distress duel recorded");
  compare("Distress massive", [P("Distress", "massive")], { strict: false });
  compare("Distress major + Mental Distress", [P("Distress", "major", ["Mental Distress"])], { strict: false });
  compare("Distress major + Burst", [P("Distress", "major", ["Burst Effect (Distress)"])], { strict: false });
  compare("Distress major, Exhausting (limit)", [P("Distress", "major", [], ["Exhausting Distress"])], { strict: false });
  compare("Distress major, Reduced Range (limit)", [P("Distress", "major", [], ["Reduced Range (Distress)"])], { strict: false });
  const w = K.duel([P("Distress", "monstrous")], { runs: Math.min(RUNS, 500), foeAttrs: { ...NPC, presence: 2 }, foeHp: 14, foeRes: 3 });
  num("Distress monstrous vs low-Resolve foe: stress finishes it", `friendly win ${(w.r.winRate.friendly * 100).toFixed(0)}%`);
}

/* ---------------------------------------------------------------- Stun */
section("power:Stun");
{
  const h = hero([P("Stun")]), d = foe({ armor: 0, attrs: { presence: 3 } });
  const st = scene([h, d], { dice: [6, 6, 6, 6, 3, 3, 3] });
  const o = find(st, h, "Stun"); ok(!!o, "Stun: offer");
  eq(o.range, [0, 3], "Stun range 0/3 (all levels: no level table)");
  const log = spyRolls(st);
  use(st, h, o, d);
  eq(d.health.value, 20, "Stun: no actual damage");
  ok(hasStatus(d, "stunned"), "Stun: 3 > armor 0 and the PRESENCE roll failed -> stunned");
  const pr = log.find((x) => x.who === "dummy"); ok(pr && pr.opts.kind === "resist" && pr.opts.attr === "presence" && pr.pool === 3, "Stun: the target made a PRESENCE roll with its plain pool");
  ok(!st.api.canInterrupt(d), "stunned target cannot interrupt");
  takeTurn(st, d);
  ok(d.turn.full === 0 && !hasStatus(d, "stunned") && d.stats.attacks === 0, "Stun: the target misses its next turn (no attack) and is released afterwards");
  num("Stun", "Damage 3, range 0/3, PRESENCE roll or miss the next turn");
}
{ // resisted
  const h = hero([P("Stun")]), d = foe({ attrs: { presence: 3 } });
  const st = scene([h, d], { dice: [6, 6, 6, 6, 6, 3, 3] });
  use(st, h, "Stun", d); ok(!hasStatus(d, "stunned"), "Stun: one six on the PRESENCE roll resists");
}
{ // armor stops it: Damage 3 does not beat armor 3; Double Damage (6) does
  const h = hero([P("Stun")]), d = foe({ armor: 3, attrs: { presence: 1 } });
  const st = scene([h, d], { dice: [6, 6, 6, 6, 3, 3] }); use(st, h, "Stun", d);
  ok(!hasStatus(d, "stunned"), "Stun: Damage 3 does not penetrate Armor 3");
  const d2 = foe({ armor: 3, attrs: { presence: 1 } }), h2 = hero([P("Stun")]);
  const st2 = scene([h2, d2], { dice: [6, 6, 6, 6, 3, 3], pol: { stunts: (s, a, t, extra, opts) => (opts.some((x) => x.id === "double") ? ["double"] : []) } });
  use(st2, h2, "Stun", d2); ok(hasStatus(d2, "stunned"), "Stun: Double Damage (6) penetrates Armor 3");
}
{ // huge immune
  const h = hero([P("Stun")]), d = foe({ huge: true, attrs: { presence: 1 } });
  const st = scene([h, d]); use(st, h, "Stun", d); ok(!hasStatus(d, "stunned"), "Stun: huge creatures are immune");
}
{ // Potent Stun, Mental Stun, Requires Touch
  const h = hero([P("Stun", "basic", ["Potent Stun"])]), d = foe({ attrs: { presence: 5 } });
  const st = scene([h, d], { dice: [6, 6, 6, 6, 3, 3, 3] }); const log = spyRolls(st);
  use(st, h, "Stun", d);
  eq(log.find((x) => x.who === "dummy").pool, 3, "Potent Stun: -2 dice on the PRESENCE roll (5 -> 3)");
  const h2 = hero([P("Stun", "basic", ["Mental Stun"])], { attrs: { agility: 1, intuition: 6 } }), d2 = foe({ armor: 5, attrs: { presence: 1 } });
  const st2 = scene([h2, d2], { dice: [6, 6, 6, 6, 6, 6, 3, 3] }); use(st2, h2, "Stun", d2);
  ok(hasStatus(d2, "stunned"), "Mental Stun: armor 5 has no effect");
  const h3 = hero([P("Stun", "basic", [], ["Requires Touch (Stun)"])]), d3 = foe({ zone: "B" });
  const st3 = scene([h3, d3]); const o3 = find(st3, h3, "Stun");
  eq(o3.range, [0, 0], "Requires Touch: range 0/0 (slugfest)");
  ok(!st3.api.targetsFor(h3, o3).includes(d3), "Requires Touch: cannot stun from another zone");
  d3.zone = "A"; ok(st3.api.targetsFor(h3, o3).includes(d3), "Requires Touch: stuns in the same zone");
  const st4 = scene([h3, d3], { dice: [6, 6, 6, 6, 3, 3, 3] }); use(st4, h3, "Stun", d3); ok(hasStatus(d3, "stunned"), "Requires Touch: still stuns (slugfest roll)");
}
{ // regression: two Stun users scoring each other must not recurse forever (Mauler Twin mirror)
  const a = hero([P("Stun")]), b = foe({ powers: [P("Stun")], zone: "B" }); const sm = K.createState({ map: K.lineMap(3), combatants: [a, b], seed: 3, options: { log: false, maxRounds: 6 }, policy: K.makePolicy() });
  let threw = null; try { K.runFight(sm); } catch (e) { threw = e; } ok(!threw, `Stun mirror fight does not overflow the stack (${threw?.message ?? "ok"})`);
  compare("Stun", [P("Stun")], {}); compare("Stun + Potent Stun", [P("Stun", "basic", ["Potent Stun"])], {}); compare("Stun, Requires Touch (limit)", [P("Stun", "basic", [], ["Requires Touch (Stun)"])], {}); }
