/* ATTACK power scenarios, part 2 (Affliction, Snare, Strike, Emanation) on the real combat core */
import { section, ok, eq, num, finite, compare, sixesFor, REC, RUNS, K, TABLE } from "./scn-util.mjs";
import { slugfestDamage, armorOf, standing } from "../combat.mjs";
const { LV, P, SIX, MISS, lineMap, hero, foe, scene, find, ids, use, spyRolls, recPolicy, duel, mk, pol, script, face, takeTurn, runRound, hasStatus, getStatus, modelErrors, NPC, A6 } = K;

/* ---------------------------------------------------------------- Affliction */
section("power:Affliction");
{
  const h = hero([P("Affliction")]), d = foe({ armor: 1, attrs: { presence: 3 } });
  const st = scene([h, d]);
  const o = find(st, h, "Affliction"); ok(!!o, "Affliction: offer");
  eq(o.range, [0, 1], "Affliction range 0/1");
  use(st, h, o, d);
  eq(d.health.value, 20, "Affliction: no damage");
  ok(hasStatus(d, "afflicted") && getStatus(d, "afflicted").data.penalty === 3, "Affliction: 3 > armor 1 -> afflicted, -3 dice");
  const st2 = scene([hero([]), d]);
  const pool = (x) => st2.api.roll(x, 6, { kind: "other", attr: "strength", push: "never" }).dice.length;
  eq(pool(d), 3, "afflicted: a pool of 6 becomes 3");
  const offs = st2.api.offers(d); eq(offs.find((x) => x.id === "move").cost, "full", "afflicted: movement costs a full action");
  const log = spyRolls(st2); st2.rng = script(6, 3, 3, 3);
  takeTurn(st2, d);
  const pr = log.find((x) => x.opts?.source === "Affliction");
  ok(pr && pr.pool === 1 && pr.opts.attr === "presence", `Affliction: shake-off roll is PRESENCE (4) with the -3 penalty (pool ${pr?.pool})`);
  num("Affliction", "Damage 3, range 0/1, -3 dice to attribute rolls, movement = full action, PRESENCE roll (with the penalty) to shake off");
}
{
  const h = hero([P("Affliction")]), d = foe({ armor: 3 }); const st = scene([h, d]); use(st, h, "Affliction", d);
  ok(!hasStatus(d, "afflicted"), "Affliction: Armor 3 stops Damage 3");
  const h2 = hero([P("Affliction", "basic", ["Potent Affliction"])]), d2 = foe({}); const st2 = scene([h2, d2]); use(st2, h2, "Affliction", d2);
  eq(getStatus(d2, "afflicted").data.penalty, 4, "Potent Affliction: -4 dice");
  const h3 = hero([P("Affliction", "basic", ["Mental Affliction"])], { attrs: { agility: 1, presence: 6 } }), d3 = foe({ armor: 5 }); const st3 = scene([h3, d3]); const r3 = use(st3, h3, "Affliction", d3);
  ok(hasStatus(d3, "afflicted") && r3.r.pool === 6, "Mental Affliction: best mental attribute, armor 5 ignored");
  const h4 = hero([P("Affliction", "basic", [], ["Requires Touch (Affliction)"])]), d4 = foe({ zone: "B" }); const st4 = scene([h4, d4]);
  eq(find(st4, h4, "Affliction").range, [0, 0], "Affliction Requires Touch: range 0/0");
}
{
  compare("Affliction", [P("Affliction")], {}); compare("Affliction + Potent", [P("Affliction", "basic", ["Potent Affliction"])], {});
  compare("Affliction + Mental", [P("Affliction", "basic", ["Mental Affliction"])], {}); compare("Affliction, Requires Touch (limit)", [P("Affliction", "basic", [], ["Requires Touch (Affliction)"])], {});
}

/* ---------------------------------------------------------------- Snare */
section("power:Snare");
for (let L = 0; L < 4; L++) {
  const pen = [2, 3, 4, 5][L];
  const h = hero([P("Snare", LV[L])]), d = foe({ attrs: { strength: 8 } });
  const st = scene([h, d]);
  const o = find(st, h, "Snare"); ok(!!o, `Snare ${LV[L]}: offer`);
  eq(o.range, [0, 1], `Snare ${LV[L]}: range 0/1`);
  use(st, h, o, d);
  ok(hasStatus(d, "immobilised"), `Snare ${LV[L]}: hit -> immobilised`);
  ok(d.health.value === 20, `Snare ${LV[L]}: no damage`);
  const dOffers = ids(st, d);
  ok(!dOffers.includes("slugfest") && !dOffers.includes("move") && !dOffers.includes("charge") && !dOffers.includes("grapple"), `Snare ${LV[L]}: the victim cannot slugfest, move, charge or grapple (${dOffers})`);
  const bf = find(st, d, "break-free");
  ok(!!bf && bf.cost === "full", `Snare ${LV[L]}: break free is a full action`);
  const log = spyRolls(st); st.rng = script(3, 3, 3, 3, 3, 3);
  use(st, d, bf, d);
  eq(log.find((x) => x.who === "dummy").size, 8 - pen, `Snare ${LV[L]}: STRENGTH 8 -${pen} dice to break free`);
  ok(hasStatus(d, "immobilised"), `Snare ${LV[L]}: failed roll keeps the victim bound`);
  st.rng = script(6, 3, 3, 3, 3, 3); d.turn.full = 1; use(st, d, "break-free", d);
  ok(!hasStatus(d, "immobilised"), `Snare ${LV[L]}: one six frees it`);
  num(`Snare ${LV[L]}`, `range 0/1, -${pen} dice to break free (STRENGTH, full action)`);
}
{
  const h = hero([P("Snare")]), d = foe({ huge: true }); const st = scene([h, d]); use(st, h, "Snare", d); ok(!hasStatus(d, "immobilised"), "Snare: huge creatures are immune");
  const sh = foe({ gear: [{ name: "Rifle", kind: "weapon", damage: 3, range: [0, 4] }] }), h2 = hero([P("Snare")]); const st2 = scene([h2, sh]); use(st2, h2, "Snare", sh);
  ok(!ids(st2, sh).includes("shoot:Rifle"), "immobilised: no shooting attack either");
  const h3 = hero([P("Snare", "basic", [], ["Immobilize Only"])]), d3 = foe({ gear: [{ name: "Rifle", kind: "weapon", damage: 3, range: [0, 4] }] }); const st3 = scene([h3, d3]); use(st3, h3, "Snare", d3);
  const o3 = ids(st3, d3); ok(hasStatus(d3, "immobilised") && o3.includes("slugfest") && o3.includes("shoot:Rifle") && !o3.includes("move"), `Immobilize Only: attacks still possible, movement is not (${o3})`);
  const h4 = hero([P("Snare", "basic", ["Multiple Snares"])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2", zone: "B" }), e3 = foe({ id: "e3" }), e4 = foe({ id: "e4" });
  const st4 = scene([h4, e1, e2, e3, e4]); const o4 = find(st4, h4, "Snare:multi"); ok(!!o4, "Multiple Snares: offer");
  use(st4, h4, o4, e1); ok([e1, e2, e3].every((x) => hasStatus(x, "immobilised")) && !hasStatus(e4, "immobilised"), "Multiple Snares: up to 3 opponents, also in the adjacent zone, one attack roll");
  const hh = hero([P("Snare", "basic", ["Multiple Snares"])]), f1 = foe({ id: "f1" }), f2 = foe({ id: "f2" });
  const st5 = scene([hh, f1, f2], { pol: { interrupt: (s, d, e, c) => c.find((x) => x.type === "dodge") ?? null } });
  st5.rng = script(6, 6, 6, 6, 3, 3, 3, 3, 6, 6, 6, 6); // f1 dodges with 4 sixes, f2 fails; the attack roll has 4 sixes
  use(st5, hh, "Snare:multi", f1);
  ok(!hasStatus(f1, "immobilised") && hasStatus(f2, "immobilised"), "Multiple Snares: every target dodges on its own (f1 dodged, f2 did not)");
}
{
  const c = compare("Snare basic", [P("Snare")], { strict: true }); ok((c.w.counter.Snare ?? 0) > 0, "tactics choose Snare");
  compare("Snare monstrous", [P("Snare", "monstrous")], {}); compare("Snare + Multiple Snares", [P("Snare", "basic", ["Multiple Snares"])], {}); compare("Snare, Immobilize Only (limit)", [P("Snare", "basic", [], ["Immobilize Only"])], {});
}

/* ---------------------------------------------------------------- Strike */
section("power:Strike");
for (let L = 0; L < 4; L++) {
  const bonus = TABLE.Strike.bonus[L];
  const h = hero([P("Strike", LV[L])], { attrs: { strength: 4 } }), d = foe({ armor: 1 });
  const st = scene([h, d]);
  eq(slugfestDamage(h), 2 + bonus, `Strike ${LV[L]}: Slugfest Damage 2 +${bonus}`);
  const r = use(st, h, "slugfest", d);
  eq(r.dmg, 2 + bonus - 1, `Strike ${LV[L]}: plain slugfest hit = Slugfest Damage ${2 + bonus} minus armor 1`);
  const h0 = hero([P("Strike", LV[L])]), st0 = scene([h0, foe({ armor: 4 })]);
  ok(!find(st0, h0, "Strike:armor-half"), `Strike ${LV[L]}: [F6] the book gives Strike no armor-reducing attack (pack-only option, default off)`);
  const h2 = hero([P("Strike", LV[L])]), d2 = foe({ armor: 4 }); const st2 = scene([h2, d2], { options: { packOnly: { strikeHalve: true } } });
  const o = find(st2, h2, "Strike:armor-half"); ok(!!o && o.stress === 1, `Strike ${LV[L]}: pack-only armor-reducing attack costs 1 stress`);
  const r2 = use(st2, h2, o, d2);
  eq(r2.dmg, Math.max(0, 2 + bonus - 2), `Strike ${LV[L]}: armor 4 halved to 2`);
  num(`Strike ${LV[L]}`, `Slugfest Damage ${2 + bonus}; vs armor 4 with the reduce-armor action: ${Math.max(0, 2 + bonus - 2)}`);
}
{
  const h = hero([P("Strike", "major")]), d = foe({ armor: 3 }); const st = scene([h, d], { options: { packOnly: { strikeHalve: true } } }); eq(use(st, h, "Strike:armor-half", d).dmg, 4 - 2, "Strike (pack-only option): armor 3 halved (rounded up) = 2");
  const h2 = hero([P("Strike", "major", ["Piercing Strike"])]), d2 = foe({ armor: 5 }); const st2 = scene([h2, d2]); const q0 = h2.resolve.value;
  eq(use(st2, h2, "slugfest", d2).dmg, 4, "Piercing Strike: armor 5 ignored completely");
  ok(h2.resolve.value === q0 - 1, "Piercing Strike: [F15] 1 stress, paid because the attack hit an armored target");
  const h2m = hero([P("Strike", "major", ["Piercing Strike"])]), d2m = foe({ armor: 5 }); const st2m = scene([h2m, d2m], { rng: MISS }); const q1 = h2m.resolve.value;
  use(st2m, h2m, "slugfest", d2m); ok(h2m.resolve.value === q1 && d2m.health.value === 20, "Piercing Strike: [F15] no stress on a miss");
  const h3 = hero([P("Strike", "basic"), P("Emanation", "basic")]); const st3 = scene([h3, foe({})]); use(st3, h3, "Emanation:on", h3);
  eq(slugfestDamage(h3), 2 + 2, "Strike +1 and Emanation +2 do not combine: the best one (+2)");
}
{
  const h = hero([P("Strike", "major", ["Sudden Strike"])]), a = foe({}); const st = scene([h, a], { pol: { interrupt: (s, d, e, c) => c.find((x) => x.type === "offer") ?? null } });
  const r0 = h.resolve.value; st.api.attack(a, h, { kind: "slugfest", attr: "fighting", damage: 2 });
  ok(a.health.value === 20 - 4, `Sudden Strike: the attacker took Slugfest Damage 4 first (${a.health.value})`);
  ok(h.resolve.value === r0 - 1 && h.turn.quick === 0, "Sudden Strike: 1 stress, a quick action");
  const h2 = hero([P("Strike", "major", ["Sudden Strike"])]), far = foe({ zone: "C" }); const st2 = scene([h2, far], { pol: { interrupt: (s, d, e, c) => c.find((x) => x.type === "offer") ?? null } });
  st2.api.attack(far, h2, { kind: "shooting", attr: "agility", damage: 2, range: [0, 5] }); ok(far.health.value === 20, "Sudden Strike answers only slugfest attacks");
}
{
  const h = hero([P("Strike", "major", [], ["Windup Strike"])]), d = foe({}); const st = scene([h, d]);
  eq(slugfestDamage(h), 2, "Windup Strike: no bonus before winding up");
  ok(!!find(st, h, "Strike:windup"), "Windup Strike: windup offer (quick)");
  use(st, h, "Strike:windup", h); eq(slugfestDamage(h), 4, "Windup Strike: +2 after the quick windup");
  eq(use(st, h, "slugfest", d).dmg, 4, "Windup Strike: the next slugfest hits for 4");
  h.flags.windup = h.flags.windup; // spent by the next Strike offer or at turn end
  takeTurn(st, h); eq(slugfestDamage(h), 2, "Windup Strike: the bonus is gone at the end of the turn");
}
{
  const h = hero([P("Strike", "basic", ["Deadly Strike"])]), d = foe({}); const st = scene([h, d], { rng: script(6, 6, 6, 6, 3, 3), pol: { stunts: (s, a, t, e, o) => (o.some((x) => x.id === "deadly") ? ["deadly"] : []) } });
  use(st, h, "slugfest", d); ok(d.crits.length === 1, "Deadly Strike: slugfest damage is sharp (Deadly Hit crit)");
  const h2 = hero([P("Strike", "basic", ["Toxic Strike"])]), d2 = foe({ armor: 3, attrs: { strength: 2 } }); const st2 = scene([h2, d2]);
  use(st2, h2, "slugfest", d2); ok(!hasStatus(d2, "toxic"), "Toxic Strike: no poison when armor absorbs the hit (damage 3 vs armor 3)");
  const d3 = foe({ armor: 0, attrs: { strength: 2 } }); const st3 = scene([h2, d3]); use(st3, h2, "slugfest", d3); ok(hasStatus(d3, "toxic"), "Toxic Strike: damaging hit -> toxic");
  const hp0 = d3.health.value; st3.rng = script(3, 3); d3.armor = 5; takeTurn(st3, d3);
  ok(d3.health.value <= hp0 - 1, `Toxic Strike: failed STRENGTH roll costs 1 damage ignoring armor 5 (${hp0} -> ${d3.health.value})`);
  st3.rng = script(6, 3); takeTurn(st3, d3); ok(!hasStatus(d3, "toxic"), "Toxic Strike: a successful STRENGTH roll ends it");
}
{
  compare("Strike basic", [P("Strike")], { strict: true }); compare("Strike monstrous", [P("Strike", "monstrous")], { strict: true });
  compare("Strike + Piercing", [P("Strike", "major", ["Piercing Strike"])], { foeArmor: 3 }); compare("Strike + Sudden", [P("Strike", "major", ["Sudden Strike"])], {});
  compare("Strike + Toxic", [P("Strike", "major", ["Toxic Strike"])], {}); compare("Strike + Deadly", [P("Strike", "major", ["Deadly Strike"])], {});
  compare("Strike major, Windup (limit)", [P("Strike", "major", [], ["Windup Strike"])], {});
  const c = compare("Strike major vs armor 4 (pack-only armor-halving on)", [P("Strike", "major")], { foeArmor: 4, options: { packOnly: { strikeHalve: true } } }); ok((c.w.counter["Strike:armor-half"] ?? 0) > 0, "tactics choose the (pack-only) armor-reducing Strike against armor 4");
  compare("Strike major vs armor 4 (book rules)", [P("Strike", "major")], { foeArmor: 4 });
}

/* ---------------------------------------------------------------- Emanation */
section("power:Emanation");
{
  const h = hero([P("Emanation")]), d = foe({ armor: 0 }); const st = scene([h, d]);
  const o = find(st, h, "Emanation:on"); ok(!!o && o.cost === "quick", "Emanation: quick-action offer");
  eq(slugfestDamage(h), 2, "Emanation off: normal Slugfest Damage");
  use(st, h, o, h); eq(slugfestDamage(h), 4, "Emanation: Slugfest Damage +2");
  ok(!find(st, h, "Emanation:on"), "Emanation: once active no second activation");
  eq(use(st, h, "slugfest", d).dmg, 4, "Emanation: a slugfest hit now does 4");
  num("Emanation", "+2 Slugfest Damage (+3 Potent), quick action, also as an interrupt");
}
{
  const h = hero([P("Emanation")]), a = foe({}); const st = scene([h, a], { pol: { interrupt: (s, d, e, c) => c.find((x) => x.type === "offer") ?? null } });
  st.rng = () => face(3); st.api.attack(a, h, { kind: "slugfest", attr: "fighting", damage: 2 });
  ok(h.flags.emanation === true && slugfestDamage(h) === 4, "Emanation: can be activated as an interrupt when attacked in slugfest");
}
{
  const h = hero([P("Emanation", "basic", ["Potent Emanation"])]), a = foe({ armor: 1 }); const st = scene([h, a]); use(st, h, "Emanation:on", h);
  eq(slugfestDamage(h), 5, "Potent Emanation: +3");
  st.api.attack(a, h, { kind: "slugfest", attr: "fighting", damage: 2 });
  eq(20 - a.health.value, 4 - 1, "Potent Emanation: touching me costs the attacker 4 damage (armor 1 applies)");
  const h2 = hero([P("Emanation", "basic", [], ["Continual Emanation"])]); const st2 = scene([h2, foe({})]);
  eq(slugfestDamage(h2), 4, "Continual Emanation: active from the start"); ok(!find(st2, h2, "Emanation:on"), "Continual Emanation: no toggle");
}
{
  compare("Emanation", [P("Emanation")], { strict: true }); compare("Emanation + Potent", [P("Emanation", "basic", ["Potent Emanation"])], {}); compare("Emanation, Continual (limit)", [P("Emanation", "basic", [], ["Continual Emanation"])], {});
}
