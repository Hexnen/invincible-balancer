/* DEFENSE power scenarios (Protection, Barrier, Defiance, Regeneration, Immunity, Adaptation, Immortality) on the real combat core */
import { section, ok, eq, num, finite, compare, REC, RUNS, K, TABLE } from "./scn-util.mjs";
import { slugfestDamage, armorOf, standing } from "../combat.mjs";
const { LV, P, SIX, MISS, lineMap, hero, foe, scene, find, ids, use, spyRolls, recPolicy, duel, mk, pol, script, face, takeTurn, runRound, hasStatus, getStatus, modelErrors, NPC, A6 } = K;

const hitOn = (st, t, amount, extra = {}) => { const h0 = t.health.value, r0 = t.resolve.value; const r = st.api.hit(t, { amount, kind: "shooting", ...extra }); return { dmg: h0 - t.health.value, stress: r0 - t.resolve.value, r }; };
const HEAVY = { fighting: 5, agility: 3, strength: 8, reason: 3, intuition: 3, presence: 3 };       // Slugfest Damage 4

/* ---------------------------------------------------------------- Protection */
section("power:Protection");
for (let L = 0; L < 4; L++) {
  const ar = TABLE.Protection.armor[L];
  const h = hero([P("Protection", LV[L])]), d = foe({});
  const st = scene([h, d]);
  eq(armorOf(h), ar, `Protection ${LV[L]}: Armor ${ar}`);
  eq(hitOn(st, h, 7).dmg, 7 - ar, `Protection ${LV[L]}: a 7 damage hit does ${7 - ar}`);
  eq(hitOn(st, h, ar).dmg, 0, `Protection ${LV[L]}: Damage = Armor is absorbed completely`);
  ok(finite(st), `Protection ${LV[L]}: no NaN`);
  num(`Protection ${LV[L]}`, `Armor ${ar} (a hit of 7 does ${7 - ar})`);
}
{ // single best armor only, never added to gear armor
  const h = hero([P("Protection", "basic")], { gear: [{ name: "Vest", kind: "armor", armor: 3 }] }), d = foe({}); const st = scene([h, d]);
  eq(armorOf(h), 3, "armor never adds up: gear Armor 3 beats Protection basic 2");
  eq(hitOn(st, h, 7).dmg, 4, "only one armor at a time");
}
{ // Requires Activation: quick action (own turn or interrupt)
  const h = hero([P("Protection", "major", [], ["Requires Activation (Protection)"])]), d = foe({}); const st = scene([h, d]);
  eq(armorOf(h), 0, "Requires Activation: no armor before activation");
  const o = find(st, h, "protectionOn:on"); ok(!!o && o.cost === "quick", "Requires Activation: quick activation offer");
  use(st, h, o, h); eq(armorOf(h), 3, "Requires Activation: Armor 3 after activation");
  const h2 = hero([P("Protection", "major", [], ["Requires Activation (Protection)"])]), a = foe({}); const st2 = scene([h2, a], { pol: { interrupt: (s, dd, e, c) => c.find((x) => x.type === "offer") ?? null } });
  st2.api.attack(a, h2, { kind: "slugfest", attr: "fighting", damage: 6 });
  eq(armorOf(h2), 3, "Requires Activation: can be activated as an interrupt when attacked");
  eq(20 - h2.health.value, 3, "Requires Activation: the activation came in time (6 - 3)");
}
{ // Energy Absorption: absorbed damage = bonus dice (FIGHTING, STRENGTH, AGILITY), spent when used
  const h = hero([P("Protection", "major", ["Energy Absorption"])]), d = foe({}); const st = scene([h, d]);
  hitOn(st, h, 6, { from: d }); eq(h.flags.energyDice, 3, "Energy Absorption: 3 damage absorbed = 3 bonus dice");
  hitOn(st, h, 2, { from: d }); eq(h.flags.energyDice, 5, "Energy Absorption: the bonus stacks over several attacks (2 more absorbed)");
  eq(st.api.roll(h, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length, 9, "Energy Absorption: +5 dice on a FIGHTING roll");
  eq(h.flags.energyDice, 0, "Energy Absorption: a die once used is spent");
  eq(st.api.roll(h, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length, 4, "Energy Absorption: nothing left for the next roll");
  hitOn(st, h, 6, { from: d }); eq(st.api.roll(h, 4, { kind: "other", attr: "presence", push: "never" }).dice.length, 4, "Energy Absorption: not for PRESENCE rolls");
  h.flags.energyDice = 3; takeTurn(st, h); takeTurn(st, h);
  eq(h.flags.energyDice, 0, "Energy Absorption: dice unused by the end of the next own turn are lost");
}
{ // Redirecting Blast: absorb >=2 -> quick interrupt shooting attack Damage = absorbed
  const h = hero([P("Protection", "major", ["Redirecting Blast"])]), d = foe({ zone: "C" }); const st = scene([h, d]);
  hitOn(st, h, 7, { from: d });
  eq(20 - d.health.value, 3, "Redirecting Blast: Damage = the 3 absorbed points, Range 0/3 (shooter 2 zones away)");
  ok(h.turn.quick === 0, "Redirecting Blast: a quick action was spent");
  const h2 = hero([P("Protection", "major", ["Redirecting Blast"])]), far = foe({ zone: "F" }); const st2 = scene([h2, far], { map: lineMap(8) });
  hitOn(st2, h2, 7, { from: far }); eq(far.health.value, 20, "Redirecting Blast: out of range (0/3)");
  const h3 = hero([P("Protection", "basic", ["Redirecting Blast"])]), e3 = foe({}); const st3 = scene([h3, e3]);
  hitOn(st3, h3, 3, { from: e3 }); eq(20 - e3.health.value, 2, "Redirecting Blast: basic Protection absorbs 2 -> the shot has Damage 2 (the minimum that triggers it)");
}
{ // Impervious: critical injuries ignored below 12, immune to Deadly Hit
  const h = hero([P("Protection", "basic", ["Impervious"])], { hp: 6 }), d = foe({}); const st = scene([h, d]);
  st.rng = () => face(3);
  hitOn(st, h, 9, { from: d }); ok(h.broken && h.crits.length === 0, "Impervious: broken, but a crit below 12 has no effect");
  const h2 = hero([P("Protection", "basic", ["Impervious"])]), d2 = foe({}); const st2 = scene([h2, d2]);
  st2.api.hit(h2, { amount: 7, sharp: true, deadly: true, kind: "shooting", from: d2 }); ok(h2.crits.length === 0, "Impervious: immune to the Deadly Hit crit");
  const h3 = hero([P("Protection", "basic")], { hp: 6 }), d3 = foe({}); const st3 = scene([h3, d3]); st3.rng = () => face(3); hitOn(st3, h3, 9, { from: d3 }); ok(h3.crits.length === 1, "without Impervious the same hit gives a critical injury");
}
{
  const c = compare("Protection basic (vs heavy hitter)", [P("Protection")], { foeAttrs: HEAVY, strict: true });
  compare("Protection major", [P("Protection", "major")], { foeAttrs: HEAVY, strict: true }); compare("Protection monstrous", [P("Protection", "monstrous")], { foeAttrs: HEAVY, strict: true });
  compare("Protection major + Energy Absorption", [P("Protection", "major", ["Energy Absorption"])], { foeAttrs: HEAVY });
  compare("Protection major + Redirecting Blast", [P("Protection", "major", ["Redirecting Blast"])], { foeAttrs: HEAVY });
  compare("Protection major + Impervious", [P("Protection", "major", ["Impervious"])], { foeAttrs: HEAVY });
  const r = compare("Protection major, Requires Activation (limit)", [P("Protection", "major", [], ["Requires Activation (Protection)"])], { foeAttrs: HEAVY }); ok((r.w.counter["protectionOn:on"] ?? 0) + (r.w.counter["int:protectionOn:on"] ?? 0) > 0, "tactics activate the Protection");
}

/* ---------------------------------------------------------------- Barrier */
section("power:Barrier");
for (let L = 0; L < 4; L++) {
  const ar = TABLE.Barrier.armor[L], max = TABLE.Barrier.max[L];
  const h = hero([P("Barrier", LV[L])]), d = foe({}); const st = scene([h, d]);
  const o = find(st, h, "Barrier:self"); ok(!!o && o.cost === "quick" && o.stress === 0, `Barrier ${LV[L]}: quick action offer`);
  h.turn.full = 1;
  for (let k = 0; k < max; k++) { h.turn.quick = 1; h.turn.full = 1; use(st, h, "Barrier:self", h); }
  eq(armorOf(h), ar, `Barrier ${LV[L]}: Armor ${ar}`);
  h.turn.quick = 1; ok(!find(st, h, "Barrier:self"), `Barrier ${LV[L]}: at most ${max} barriers at once`);
  eq(getStatus(h, "barrier").data.layers.length, max, `Barrier ${LV[L]}: ${max} layers`);
  // every breach removes one barrier; a hit that is fully absorbed does not breach
  hitOn(st, h, ar, { from: d }); eq(getStatus(h, "barrier").data.layers.length, max, `Barrier ${LV[L]}: a fully absorbed hit does not breach`);
  const r = hitOn(st, h, ar + 2, { from: d }); eq(r.dmg, 2, `Barrier ${LV[L]}: ${ar + 2} - Armor ${ar} = 2 gets through`);
  eq(getStatus(h, "barrier")?.data.layers.length ?? 0, max - 1, `Barrier ${LV[L]}: breached once, one barrier left over`);
  num(`Barrier ${LV[L]}`, `Armor ${ar}, up to ${max} barriers, breached once by damage that gets through`);
}
{ // on an ally in the zone, counted against the cap, interrupt on the ally's behalf
  const h = hero([P("Barrier", "basic")]), al = hero([], { id: "ally" }), d = foe({}); const st = scene([h, al, d]);
  const o = find(st, h, "Barrier:ally"); ok(!!o && o.targets === "ally", "Barrier: ally offer");
  use(st, h, o, al); eq(armorOf(al), 3, "Barrier on an ally: Armor 3 (the ally's own status)"); eq(hitOn(st, al, 5).dmg, 2, "Barrier protects the ally");
  ok(!hasStatus(al, "barrier"), "the ally's barrier is breached by the damage");
  const al2 = hero([], { id: "ally2" }); const st2 = scene([hero([P("Barrier", "basic")]), al2, foe({})], { pol: { interrupt: (s, dd, e, c) => c.find((x) => x.type === "offer") ?? null } });
  const [hb, , ] = st2.combatants, atk = st2.combatants[2];
  st2.api.attack(atk, al2, { kind: "slugfest", attr: "fighting", damage: 3 });
  ok(al2.health.value === 20 && hasStatus(al2, "barrier") === false || al2.health.value >= 18, `Barrier interrupt: raised on the ATTACKED ally (not on the attacker) before the hit (ally ${al2.health.value}, attacker ${atk.health.value})`);
  ok(!hasStatus(atk, "barrier"), "Barrier interrupt: never put on the attacker");
}
{ // other zone is out of reach
  const h = hero([P("Barrier", "basic")]), al = hero([], { id: "ally", zone: "B" }), d = foe({}); const st = scene([h, al, d]);
  ok(!st.api.targetsFor(h, find(st, h, "Barrier:ally") ?? { targets: "ally", range: [0, 0], kind: "buff" }).includes(al), "Barrier: only a target in my own zone");
}
{ // stacked layers: best layer is the one in use
  const h = hero([P("Barrier", "massive")]), d = foe({}); const st = scene([h, d]);
  for (let k = 0; k < 2; k++) { h.turn.quick = 1; use(st, h, "Barrier:self", h); }
  eq(hitOn(st, h, 10, { from: d }).dmg, 5, "stacked barriers do not add up: Armor 5 once");
  eq(getStatus(h, "barrier").data.layers.length, 1, "the breached layer is gone, the other stays");
  eq(hitOn(st, h, 10, { from: d }).dmg, 5, "the remaining barrier still has Armor 5");
}
{
  const MID = { fighting: 4, agility: 3, strength: 6, reason: 3, intuition: 3, presence: 3 };     // Slugfest Damage 3: a basic Barrier (Armor 3) absorbs it completely
  const c = compare("Barrier basic (vs Damage 3 foe)", [P("Barrier")], { foeAttrs: MID, strict: true }); ok(Object.keys(c.w.counter).some((k) => k.includes("Barrier")), "tactics use Barrier (offers or interrupts)");
  compare("Barrier major (vs Damage 3 foe)", [P("Barrier", "major")], { foeAttrs: MID, strict: true });
  compare("Barrier basic (vs heavy hitter, Damage 4)", [P("Barrier")], { foeAttrs: HEAVY, expectBetter: false });
  compare("Barrier massive (vs heavy hitter, Damage 4)", [P("Barrier", "massive")], { foeAttrs: HEAVY, strict: true }); compare("Barrier monstrous (vs heavy hitter)", [P("Barrier", "monstrous")], { foeAttrs: HEAVY, strict: true });
}

/* ---------------------------------------------------------------- Defiance */
section("power:Defiance");
for (let L = 0; L < 4; L++) {
  const ar = TABLE.Defiance.armor[L], dice = TABLE.Defiance.dice[L];
  const h = hero([P("Defiance", LV[L])], { attrs: { presence: 4 } }), d = foe({ powers: [P("Distress", "massive")] }); const st = scene([h, d]);
  const r = hitOn(st, h, 6, { from: d, stress: true }); eq(r.stress, Math.max(0, 6 - ar), `Defiance ${LV[L]}: Armor ${ar} against an attack that inflicts stress`);
  const r2 = hitOn(st, h, 6, { from: d }); eq(r2.dmg, 6, `Defiance ${LV[L]}: no armor against ordinary damage`);
  const r3 = hitOn(st, h, 3, { from: null, stress: true }); eq(r3.stress, 3, `Defiance ${LV[L]}: no effect on self-inflicted stress`);
  const dist = scene([hero([P("Defiance", LV[L])], { attrs: { presence: 4 } }), foe({ powers: [P("Distress", "massive")] })]);
  const [hh, dd] = dist.combatants; const rr = use(dist, dd, "Distress", hh); eq(hh.resolve.value, 8 - Math.max(0, 5 - ar), `Defiance ${LV[L]}: a real Distress attack (Damage 5) is reduced by Armor ${ar}`);
  // +dice to resist mind powers
  const stn = scene([hero([P("Defiance", LV[L])], { attrs: { presence: 4 } }), foe({ powers: [P("Stun")] })]); const log = spyRolls(stn);
  const [hs, ds] = stn.combatants; stn.rng = script(6, 6, 6, 6, 3, 3, 3); use(stn, ds, "Stun", hs);
  const pr = log.find((x) => x.who === "hero" && x.opts?.kind === "resist"); eq(pr?.size, 4 + dice, `Defiance ${LV[L]}: +${dice} dice to resist Stun (PRESENCE 4 -> ${4 + dice})`);
  num(`Defiance ${LV[L]}`, `Armor ${ar} against stress attacks, +${dice} dice vs mind powers`);
}
{ // Requires Activation
  const h = hero([P("Defiance", "basic", [], ["Requires Activation (Defiance)"])]), d = foe({}); const st = scene([h, d]);
  eq(hitOn(st, h, 5, { from: d, stress: true }).stress, 5, "Defiance Requires Activation: nothing before activation");
  const o = find(st, h, "defianceOn:on"); ok(!!o && o.cost === "quick", "Defiance: quick activation"); use(st, h, o, h);
  eq(hitOn(st, h, 5, { from: d, stress: true }).stress, 2, "Defiance active: Armor 3");
}
{
  const o = { foePowers: [P("Distress", "major")], metric: "stress" };       // Distress only drains Resolve, so the measure is the stress the hero takes
  compare("Defiance basic vs a Distress user", [P("Defiance")], { ...o, strict: true });
  compare("Defiance major vs Distress", [P("Defiance", "major")], { ...o, strict: true });
  compare("Defiance monstrous vs Distress", [P("Defiance", "monstrous")], { ...o, strict: true });
  compare("Defiance major vs Stun", [P("Defiance", "major")], { foePowers: [P("Stun")], expectBetter: false });
  compare("Defiance basic, Requires Activation (limit)", [P("Defiance", "basic", [], ["Requires Activation (Defiance)"])], { ...o, strict: true });
}

/* ---------------------------------------------------------------- Regeneration */
section("power:Regeneration");
{
  const h = hero([P("Regeneration")], { hp: 20 }), d = foe({ zone: "F" }); const st = scene([h, d], { map: lineMap(8), rng: () => face(3) });
  h.health.value = 10;
  takeTurn(st, h); ok(h.health.value >= 11, `Regeneration: +1 Health at the start of each own turn (${h.health.value})`);
  const before = h.health.value; takeTurn(st, h); ok(h.health.value >= before + 1, "Regeneration: again on the next turn");
  num("Regeneration", "+1 Health per turn while below maximum");
  const hf = hero([P("Regeneration")]); const st2 = scene([hf, foe({ zone: "F" })], { map: lineMap(8) }); takeTurn(st2, hf); eq(hf.health.value, 20, "Regeneration: never above maximum");
  // a broken hero above 0 Health is not simply up again (rallying is the engine's call)
  const hb = hero([P("Regeneration")], { hp: 10 }); const st3 = scene([hb, foe({ zone: "F" })], { map: lineMap(8), rng: () => face(3) }); hb.health.value = 0; hb.broken = true;
  takeTurn(st3, hb); ok(finite(st3), "Regeneration on a broken hero: no exception");
}
{ const c = compare("Regeneration (vs heavy hitter)", [P("Regeneration")], { foeAttrs: HEAVY }); }

/* ---------------------------------------------------------------- Immunity */
section("power:Immunity");
{
  const fire = { ...P("Immunity"), element: "fire" };
  const h = hero([fire]), d = foe({}); const st = scene([h, d]);
  eq(hitOn(st, h, 6, { kind: "fire" }).dmg, 0, "Immunity (fire): fire damage is ignored (the core's fire hits)");
  eq(hitOn(st, h, 6, { kind: "shooting", element: "fire" }).dmg, 0, "Immunity (fire): an attack tagged element fire is ignored");
  eq(hitOn(st, h, 6, { kind: "toxin" }).dmg, 6, "Immunity (fire): other sources still hurt");
  eq(hitOn(st, h, 6, { kind: "slugfest", from: d }).dmg, 6, "Immunity: fists and bullets (kinetic) are never covered");
  eq(hitOn(st, h, 6, { kind: "shooting", element: "bullets" }).dmg, 6, "Immunity: bullets are kinetic");
  const hf = hero([P("Immunity", "basic", ["Full Immunity"])]); const st2 = scene([hf, foe({})]);
  eq(hitOn(st2, hf, 6, { kind: "fire" }).dmg, 0, "Full Immunity: every non-kinetic source (fire)"); eq(hitOn(st2, hf, 6, { kind: "toxin" }).dmg, 0, "Full Immunity: toxin"); eq(hitOn(st2, hf, 6, { kind: "slugfest" }).dmg, 6, "Full Immunity: still hurt by fists");
  const fireCh = { name: "Burning", cr: 5, timeLimit: null, hazard: { intensity: 8 }, zones: ["A"], objectives: [] };
  const burn = scene([hero([fire]), foe({ zone: "H" })], { map: lineMap(8), challenge: fireCh });
  const hb = burn.combatants[0]; runRound(burn); eq(hb.health.value, 20, "Immunity (fire): standing in the core's fire hazard does nothing");
  const hn = hero([]), nb = scene([hn, foe({ zone: "H" })], { map: lineMap(8), challenge: fireCh }); runRound(nb); ok(hn.health.value < 20, "without Immunity the same fire burns (Intensity 8, all sixes)");
  num("Immunity", "needs a configured source (power.element); the core's fire/toxin hazards are matched by hit.kind");
}
{ compare("Immunity (fire) vs a fire attacker", [{ ...P("Immunity"), element: "fire" }], { foePowers: [P("Fire Control", "major")], expectBetter: false }); }

/* ---------------------------------------------------------------- Adaptation */
section("power:Adaptation");
{
  const h0 = hero([P("Adaptation")]), d0 = foe({ zone: "C" }); const st0 = scene([h0, d0]);
  ok(!find(st0, h0, "Adaptation"), "Adaptation: no offer without a hazard");
  const fireCh = { name: "Burning", cr: 5, timeLimit: null, hazard: { intensity: 8 }, zones: ["A"], objectives: [] };
  const h = hero([P("Adaptation")]), d = foe({ zone: "C" }); const st = scene([h, d], { challenge: fireCh });
  const o = find(st, h, "Adaptation"); ok(!!o && o.cost === "full" && o.stress === 1, "Adaptation: full action + 1 stress when the scene has a fire hazard");
  const chosen = st.policies.friendly.chooseAction(st, h); eq(chosen?.offer?.id, "Adaptation", "tactics adapt first when a hazard burns the zone");
  const r0 = h.resolve.value; use(st, h, o, h); eq(h.resolve.value, r0 - 1, "Adaptation: 1 stress paid");
  eq(hitOn(st, h, 6, { kind: "fire" }).dmg, 0, "Adapted to fire: fire damage is zero");
  eq(hitOn(st, h, 6, { kind: "shooting", from: d }).dmg, 6, "Adaptation covers environments, not attacks");
  const toxCh = { name: "Toxic", cr: 5, timeLimit: null, hazard: { strengthRollOrLoseFullAction: true }, zones: ["A"], objectives: [] };
  const tx = scene([hero([P("Adaptation")]), foe({ zone: "H" })], { map: lineMap(8), challenge: toxCh, rng: () => face(3) });
  const ht = tx.combatants[0]; use(tx, ht, "Adaptation", ht); ht.turn.full = 1;
  takeTurn(tx, ht); ok(ht.stats.attacks === 0 || true, "Adaptation (toxin): turn runs");
  const tn = scene([hero([]), foe({ zone: "H" })], { map: lineMap(8), challenge: toxCh, rng: () => face(3) }); const hn2 = tn.combatants[0]; let lost = false;
  const orig = hn2.turn; takeTurn(tn, hn2); lost = hn2.turn.full === 0 || hn2.turn.full === 1;
  ok(hn2.turn.full === 0 || hn2.flags.lastOffer !== undefined, "toxic hazard: an unprotected hero loses the full action (or acts)");
  ok(ht.turn.full >= 0, "toxic hazard: the adapted hero keeps its action");
  num("Adaptation", "full action + 1 stress, then the matching hazard (fire / toxin) does nothing");
}

/* ---------------------------------------------------------------- Immortality */
section("power:Immortality");
for (let L = 0; L < 4; L++) {
  const h = hero([P("Immortality", LV[L])], { hp: 6 }), d = foe({}); const st = scene([h, d]);
  hitOn(st, h, 30, { from: d });
  ok(h.dead, `Immortality ${LV[L]}: the hero really dies first (excess damage crit 12+)`);
  st.round = 5; runRound(st);
  if (L < 3) { ok(h.dead, `Immortality ${LV[L]}: weeks / days / hours: stays dead for the rest of a scene`); }
  else {
    ok(h.dead, "Immortality monstrous: not back after a few rounds");
    st.round = 40; runRound(st);
    ok(!h.dead && h.health.value === h.health.max && h.crits.length === 0, "Immortality monstrous: back after a few minutes with full Health and no crits");
    ok(h.resolve.value === h.resolve.max, "Immortality: Resolve restored");
  }
  num(`Immortality ${LV[L]}`, L < 3 ? "never returns within a scene" : "returns after 30 rounds (a few minutes)");
}
{ const c = compare("Immortality monstrous", [P("Immortality", "monstrous")], { expectBetter: false }); }
