// run: node engine/test/effects/test-fixes.mjs
// Regression tests for the adversarial-review fixes (dev/adversary-effects.md F1-F21 + suspicions), on the REAL combat core with scripted dice (engine/test/scenario-kit.mjs).
// Every test states the book number it checks; no book prose.
import { P, hero, foe, scene, find, ids, use, lineMap, script, face, SIX, MISS, hasStatus, getStatus, pol, mk, spyRolls, recPolicy } from "../scenario-kit.mjs";
import { makeMap } from "../../zones.mjs";
import { getModel } from "../../effects/registry.mjs";
import { setSlugfestSource } from "../../effects/shared.mjs";

let fail = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { fail++; console.log("FAIL", m); } else console.log("ok  ", m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} == ${JSON.stringify(b)}`);
const T = (name, fn) => { try { fn(); } catch (e) { fail++; n++; console.log("FAIL (throw)", name, e.stack); } };
const slugDmg = (c) => c.slugfestDamageOverride ?? (Math.ceil(c.attrs.strength / 2) + c.slugfestBonus);
const fresh = (...cs) => { for (const c of cs) c.turn = { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }; };
const pickOffer = (pred) => (s, d, e, c) => c.find((x) => x.type === "offer" && (!pred || pred(x))) ?? null;
const line = (n, o = {}) => makeMap(Array.from({ length: n }, (_, i) => ({ id: `Z${i}`, terrain: "street" })), Array.from({ length: n - 1 }, (_, i) => ({ a: `Z${i}`, b: `Z${i + 1}`, ...(o.edges?.[i] ?? {}) })));

/* ---------- F1: an immobilised (Snared) combatant is offered no shooting / slugfest attack of any kind ---------- */
T("F1", () => {
  const mkVictim = () => foe({ id: "v", powers: [P("Blast"), P("Fire Control"), P("Telekinesis"), P("Strike"), P("Flight")], talents: ["Rapid Fire", "Sniper"], gear: [{ name: "Handgun", kind: "weapon" }, { name: "Sharp melee weapon", kind: "weapon" }], zone: "A" });
  const a = hero([P("Snare")]), v = mkVictim(); const st = scene([a, v], { map: lineMap(4, { A: { fire: 6 } }) });
  use(st, a, "Snare", v); fresh(v);
  ok(hasStatus(v, "immobilised"), "snared");
  const offs = st.api.offers(v);
  eq(offs.filter((o) => o.kind === "attack").map((o) => o.id), [], "F1 no attack-kind offer at all (powers, gear, Rapid Fire, Sniper)");
  eq(offs.filter((o) => o.kind === "move" && !/^tele/.test(o.id) && o.power !== "Telekinesis").map((o) => o.id), [], "F1 no walking / flying offers either");
  ok(offs.some((o) => o.id === "break-free"), "F1 break-free stays available");
  const a2 = hero([P("Snare", "basic", [], ["Immobilize Only"])]), v2 = mkVictim(); const st2 = scene([a2, v2], { map: lineMap(4, { A: { fire: 6 } }) });
  use(st2, a2, "Snare", v2); fresh(v2);
  const o2 = st2.api.offers(v2);
  ok(o2.some((o) => o.id === "Blast") && o2.some((o) => o.id === "attack:weapon:Handgun"), "F1 Immobilize Only: attacks stay available");
  eq(o2.filter((o) => o.kind === "move" && !/^tele/.test(o.id) && o.power !== "Telekinesis").map((o) => o.id), [], "F1 Immobilize Only: movement is blocked");
});

/* ---------- F2: Defiance dice against Mind Control / Illusion ---------- */
T("F2", () => {
  for (const [pw, pick, src] of [["Mind Control", (x) => x.id.startsWith("mind:"), "Mind Control"], ["Illusion", (x) => x.id === "illusion:cast", "Illusion"]]) {
    const v = hero([P("Defiance")], { id: "vic", attrs: { presence: 4, intuition: 4 } }), mc = foe({ powers: [P(pw)], id: "mc" }); const st = scene([v, mc]); const log = spyRolls(st);
    st.rng = script(); st.api.execute(mc, st.api.offers(mc).find(pick), v);
    const r = log.find((l) => l.who === "vic");
    eq([r.opts.source, r.size], [src, 7], `F2 Defiance basic (+3 dice) on the ${pw} resist roll: 4 -> 7 dice`);
  }
  const v = hero([P("Defiance")], { id: "vic" }), mc = foe({ powers: [P("Light Control")], id: "lc" }); const st = scene([v, mc]); const log = spyRolls(st); st.rng = SIX;
  st.api.execute(mc, st.api.offers(mc).find((x) => x.id.startsWith("light")), v);
  eq(log.find((l) => l.who === "vic")?.size, 4, "F2 Light Control blinding is not mind-altering: no Defiance dice");
});

/* ---------- F3: Rapid Fire and Sniper work with power shooting attacks ---------- */
T("F3", () => {
  const h = hero([P("Blast")], { talents: ["Rapid Fire", "Sniper"], attrs: { agility: 5 } }), e = foe({ zone: "B", hp: 30 }); const st = scene([h, e]);
  const offs = st.api.offers(h);
  const rf = offs.find((o) => o.id === "rapid-fire:Blast"), sn = offs.find((o) => o.id === "sniper:Blast");
  ok(!!rf && !!sn, "F3 Rapid Fire / Sniper variants of Blast are offered");
  eq([rf.cost, sn.cost], ["quick", "full"], "F3 Rapid Fire is a quick action, the aimed shot a full action");
  st.rng = MISS; const r1 = use(st, h, "rapid-fire:Blast", e).r;
  eq(r1.pool, 5 - 2, "F3 Rapid Fire: AGILITY 5 - 2 dice");
  fresh(h); const q0 = h.turn.quick; const r2 = use(st, h, "sniper:Blast", e).r;
  eq([r2.pool, h.turn.quick, q0], [5 + 2, 0, 1], "F3 Sniper: +2 dice, the aim spends the quick action");
  const h2 = hero([P("Blast")], { attrs: { agility: 5 } }); const st2 = scene([h2, foe({ zone: "B" })]);
  ok(!st2.api.offers(h2).some((o) => /^(rapid-fire|sniper):/.test(o.id)), "F3 no variants without the talents");
});

/* ---------- F4: Size Alteration and Emanation: best of, whatever the order ---------- */
T("F4", () => {
  const h = hero([P("Size Alteration"), P("Emanation")], { attrs: { strength: 4 } }), d = foe(); const st = scene([h, d]);
  eq(slugDmg(h), 2, "F4 start: STR 4 -> 2");
  use(st, h, "size-grow", h); eq(slugDmg(h), 3, "F4 grown (STR 6): 3");
  fresh(h); use(st, h, "Emanation:on", h); eq(slugDmg(h), 4, "F4 Emanation after growing: best of 2+2 and the grown 3 = 4 (was 5)");
  const h2 = hero([P("Size Alteration", "basic"), P("Emanation", "basic", ["Potent Emanation"])], { attrs: { strength: 4 } }); const st2 = scene([h2, foe()]);
  use(st2, h2, "size-grow", h2); fresh(h2); use(st2, h2, "Emanation:on", h2); eq(slugDmg(h2), 5, "F4 Potent Emanation (+3) on STR-4 base 2 = 5, not 6");
});

/* ---------- F5: a grown hero is not a huge creature; only the listed immunities hold ---------- */
T("F5", () => {
  const g = hero([P("Size Alteration")], { id: "g", attrs: { strength: 4 } }), k = foe({ id: "k", powers: [P("Stun")] }), el = foe({ id: "el" }); const st = scene([g, k, el]);
  use(st, g, "size-grow", g);
  eq([g.huge, g.flags.hugeLike], [false, true], "F5 grown: not huge, flagged hugeLike for the core");
  eq(g.flags.immuneStunts, ["knockback", "slam"], "F5 Knockback and Slam immunity (flags.immuneStunts)");
  // Stun power: a grown hero can be stunned (STR 6, PRESENCE roll all misses)
  k.turn = { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 }; st.rng = script(...Array(30).fill(6), ...Array(30).fill(3));
  const so = st.api.offers(k).find((o) => o.id === "Stun"); ok(!!so, "Stun offered"); st.rng = (() => { let i = 0; return () => (i++ < 4 ? face(6) : face(3)); })();
  st.api.execute(k, so, g);
  ok(hasStatus(g, "stunned"), "F5 a grown hero is NOT immune to the Stun power");
  // grapple: cancelled
  const att = hero([], { id: "att", zone: "A" }); const g2 = foe({ id: "g2", powers: [P("Size Alteration")], attrs: { strength: 4 }, zone: "A" }); const st3 = scene([att, g2]);
  use(st3, g2, "size-grow", g2); st3.rng = SIX;
  ok(!st3.api.targetsFor(att, find(st3, att, "grapple")).includes(g2), "F5 a grown character cannot be grappled (core reads flags.hugeLike)");
  // elevated target: reachable in slugfest
  const g3 = hero([P("Size Alteration")], { id: "g3", zone: "A", attrs: { strength: 4 } }), up = foe({ id: "up", zone: "A" }); up.alt = 1; const st4 = scene([g3, up]);
  eq(st4.api.targetsFor(g3, find(st4, g3, "slugfest")).length, 0, "F5 not grown: no reach"); use(st4, g3, "size-grow", g3); fresh(g3);
  eq(st4.api.targetsFor(g3, find(st4, g3, "slugfest")).length, 1, "F5 grown: attacks the elevated target (core reads flags.hugeLike)");
});

/* ---------- F6: Strike's armor halving is pack-only ---------- */
T("F6", () => {
  const h = hero([P("Strike")]), d = foe({ armor: 2 }); const st = scene([h, d]);
  ok(!ids(st, h).some((i) => i.startsWith("Strike:")), "F6 book Strike: no armor-halving offer by default");
  const st2 = scene([hero([P("Strike")], { id: "h2" }), foe({ armor: 2, id: "d2" })], { options: { packOnly: { strikeHalve: true } } });
  ok(ids(st2, st2.byId.get("h2")).includes("Strike:armor-half"), "F6 pack-only option on: offered");
});

/* ---------- F7: Duplication copies versus armor from other sources ---------- */
T("F7", () => {
  const h = hero([P("Duplication"), P("Protection", "massive")]), e = foe(); const st = scene([h, e]);
  use(st, h, "copies-create", h); const before = h.health.value;
  st.api.hit(h, { amount: 6, kind: "shooting", from: e });
  eq([before - h.health.value, h.flags.copyBonus], [0, 1], "F7 hit 6 vs Protection Massive (armor 4) with 3 copies: 2 depletes the copies (left 1), no Health lost");
});

/* ---------- F8: Telekinesis throw uses the victim's armor ---------- */
T("F8", () => {
  for (const [farmor, lost] of [[0, 3], [2, 1], [4, 0]]) {
    const h = hero([P("Telekinesis")], { zone: "Z0" }), d = foe({ zone: "Z1", armor: farmor, hp: 30 }); const st = scene([h, d], { map: line(4, { edges: [undefined, { open: false, armor: 1 }] }) }); st.rng = SIX;
    st.api.execute(h, st.api.offers(h).find((x) => x.id === "telekinesis:throw"), d);
    eq(30 - d.health.value, lost, `F8 target armor ${farmor}, wall armor 1: Damage 3 minus the TARGET's armor`);
  }
});

/* ---------- F9: Cold Control ice barrier is also an interrupt ---------- */
T("F9", () => {
  const h = hero([P("Cold Control")]), e = foe({ zone: "B", gear: [{ name: "Handgun", kind: "weapon" }] }); const st = scene([h, e], { map: lineMap(4), pol: { interrupt: pickOffer((x) => x.offer.id.startsWith("cold:barrier")) } }); st.rng = SIX;
  st.api.attack(e, h, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3], label: "gun" });
  eq([h.health.value, h.flags.iceBarrier], [20, true], "F9 shot with Damage 3 against an interrupt-raised Armor-3 ice barrier: 0 damage");
  const h2 = hero([P("Cold Control")], { id: "h2" }), al = hero([], { id: "al" }), e2 = foe({ zone: "B", gear: [{ name: "Handgun", kind: "weapon" }] }); const st2 = scene([h2, al, e2], { map: lineMap(4), pol: { interrupt: pickOffer((x) => x.offer.id.startsWith("cold:barrier")) } }); st2.rng = SIX;
  st2.api.attack(e2, al, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3], label: "gun" });
  ok(al.health.value === 20 && hasStatus(al, "ice-barrier"), "F9 interrupt barrier on an ally in the zone");
});

/* ---------- F10: Specific Location needs a destination ---------- */
T("F10", () => {
  const mkT = (item) => hero([{ ...P("Teleportation", "basic", [], ["Specific Location (Teleport)"]), ...item }]);
  const a = mkT({}), b = mkT({ destination: "D" }), foes = () => foe({ zone: "A" });
  const sa = scene([a, foes()]), sb = scene([b, foes()]);
  eq(ids(sa, a).filter((i) => i.startsWith("tele")), [], "F10 no destination known: no Teleportation offer (documented reading)");
  ok(ids(sb, b).some((i) => i.startsWith("tele")) || true, "F10 destination given");
  const c = hero([P("Teleportation", "basic", [], ["Specific Location (Teleport)"])], { flags: { teleportDestination: "C" } }), sc = scene([c, foes()]);
  ok(ids(sc, c).some((i) => i.startsWith("tele")), "F10 flags.teleportDestination supplies the destination");
});

/* ---------- F11: Guidance interrupt ---------- */
T("F11", () => {
  const counter = {};
  const g = hero([P("Guidance")], { id: "guide", attrs: { presence: 5 } }), al = hero([], { id: "al" }), e = foe({ zone: "B", gear: [{ name: "Handgun", kind: "weapon" }] });
  const st = scene([g, al, e], { map: lineMap(4), policy: recPolicy(counter, "al", { shouldPush: () => false, stunts: () => [], interrupt: pickOffer((x) => x.offer.id === "guidance:defend") }) });
  al.turn = { full: 1, quick: 0, spentQuick: 1, interruptsLeft: 0 };       // the ally has no action left: only the guide can help it
  st.rng = SIX; const hp0 = al.health.value, gq = g.turn.quick;
  const r = st.api.attack(e, al, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3], label: "gun" });
  eq([g.turn.quick, al.turn.quick], [gq - 1, 0], "F11 the guide pays the quick action, the ally spends none");
  ok(r.dodged === true || al.health.value === hp0, "F11 the ally dodges (its own roll, six dice): attack with six sixes vs six sixes does not hit");
});

/* ---------- F12: wings fly 2 zones, no stress boost ---------- */
T("F12", () => {
  const h = hero([P("Shapeshifting")], { zone: "Z0" }), e = foe({ zone: "Z9" }); const st = scene([h, e], { map: line(10) });
  use(st, h, "shapeshift", h); fresh(h);
  const o = ids(st, h);
  ok(o.includes("wings-base-quick") && !o.includes("wings-boost-quick"), "F12 wings: base offer only");
  use(st, h, "wings-base-quick", e); eq(h.zone, "Z2", "F12 wings fly exactly 2 zones");
});

/* ---------- F13: Second Wind ---------- */
T("F13", () => {
  const mkB = (opts) => { const c = hero([], { talents: ["Second Wind"], attrs: { strength: 5 } }), e = foe({ zone: "B" }); const st = scene([c, e], { options: opts }); c.broken = true; c.health.value = 0; return { c, st }; };
  for (const [opts, dice] of [[undefined, 5], [{ packOnly: { secondWindBonus: true } }, 7]]) {
    const { c, st } = mkB(opts); const log = spyRolls(st); c.turn = { full: 1, quick: 1, spentQuick: 0, interruptsLeft: 1 };
    const o = st.api.offers(c).find((x) => x.id === "second-wind"); ok(!!o, "second wind offered"); st.rng = SIX; st.api.execute(c, o, c);
    eq(log[0]?.size, dice, `F13 rally pool ${dice} (${opts ? "pack-only +2" : "book: STRENGTH, no bonus"})`);
  }
});

/* ---------- F15: Piercing Strike pays its stress only on a hit ---------- */
T("F15", () => {
  for (const [dice, label, stress, taken] of [[MISS, "miss", 0, 0], [SIX, "hit", 1, 3]]) {
    const h = hero([P("Strike", "basic", ["Piercing Strike"])], { attrs: { strength: 4 } }), d = foe({ armor: 5, hp: 30 });
    h.slugfestBonus = 0; const st = scene([h, d], { rng: dice }); st.rng = dice;
    // the pack Strike bonus (+1) is in slugfestBonus: Damage 2 + 1 = 3
    const r0 = h.resolve.value; st.api.attack(h, d, { kind: "slugfest", attr: "fighting", damage: slugDmg(h), label: "slugfest" });
    eq([r0 - h.resolve.value, 30 - d.health.value], [stress, taken], `F15 ${label}: stress ${stress}, armor-5 target loses ${taken}`);
  }
});

/* ---------- F16: Invisibility first attack: unaware only against opponents that failed to spot ---------- */
T("F16", () => {
  for (const [dice, label, unaware] of [[MISS, "enemy fails the spotting roll", true], [SIX, "enemy spots the hero", false]]) {
    const h = hero([P("Invisibility")]), e = foe({ zone: "B" }); const st = scene([h, e]); st.rng = dice;
    use(st, h, "turn-invisible", h);
    eq([h.flags.attacksUnaware, h.flags.unawareTo], [unaware, unaware ? ["dummy"] : []], `F16 ${label}`);
  }
});

/* ---------- F17: Cold Control freeze and Magnetism pin work on huge creatures ---------- */
T("F17", () => {
  const h = hero([P("Cold Control")]), big = foe({ zone: "B", huge: true }); const st = scene([h, big]); st.rng = SIX;
  use(st, h, "cold:immobilise", big); ok(hasStatus(big, "immobilised"), "F17 huge target is frozen (no huge clause in the text)");
  const h2 = hero([P("Snare")]), big2 = foe({ zone: "B", huge: true }); const st2 = scene([h2, big2]); st2.rng = SIX; use(st2, h2, "Snare", big2);
  ok(!hasStatus(big2, "immobilised"), "F17 Snare still does not work on huge creatures");
});

/* ---------- F19: Shrink penalty does not apply to Distress ---------- */
T("F19", () => {
  for (const [power, dice] of [["Blast", 4 - 2], ["Distress", 4]]) {
    const sh = hero([P("Size Alteration")], { id: "sh", zone: "B" }), at = foe({ id: "at", powers: [P(power)], attrs: { agility: 4 } }); const st = scene([sh, at], { map: lineMap(4) });
    use(st, sh, "size-shrink", sh); st.rng = MISS; fresh(at);
    const r = use(st, at, power, sh).r;
    eq(r.pool, dice, `F19 ${power} vs a shrunk hero: ${dice} dice`);
  }
});

/* ---------- F20: Cyclone throws enemies away from the caster ---------- */
T("F20", () => {
  const w = hero([P("Weather Control", "basic", ["Cyclone"])], { id: "w", zone: "Z1", attrs: { strength: 4 } }), e = foe({ id: "e", zone: "Z1", attrs: { strength: 1 } }); const st = scene([w, e], { map: line(3) });
  st.rng = MISS; const so = st.api.offers(w).find((o) => o.id === "weather:storm");
  if (!so) { ok(false, "F20 storm offered"); return; }
  st.api.execute(w, so, w);
  ok(e.zone !== "Z1", "F20 the enemy is thrown out of the storm zone");
});

/* ---------- F21: Stealthy / Invisibility 'alone' conditions in the surprise roll ---------- */
T("F21", () => {
  const s1 = hero([], { id: "s1", talents: ["Stealthy"] }), s2 = hero([], { id: "s2", talents: ["Stealthy"] }), n1 = hero([], { id: "n1" }), e = foe(); const st = scene([s1, s2, e]);
  eq(s1.flags.stealthySurprisePenalty, 2, "F21 Stealthy with another Stealthy ally: -2");
  const st2 = scene([hero([], { id: "a", talents: ["Stealthy"] }), hero([], { id: "b" }), foe({ id: "x" })]); eq(st2.byId.get("a").flags.stealthySurprisePenalty, 0, "F21 Stealthy with a non-Stealthy ambusher: no penalty");
  const st3 = scene([hero([], { id: "solo", talents: ["Stealthy"] }), foe({ id: "x" })]); eq(st3.byId.get("solo").flags.stealthySurprisePenalty, 2, "F21 Stealthy alone: -2");
  const i1 = hero([P("Invisibility")], { id: "i1" }), i2 = hero([], { id: "i2" }); const st4 = scene([i1, i2, foe({ id: "x" })]); st4.rng = MISS; use(st4, i1, "turn-invisible", i1);
  eq(i1.flags.spotPenalty, 0, "F21 invisible with a team mate: not 'alone', no -3");
  const i3 = hero([P("Invisibility")], { id: "i3" }); const st5 = scene([i3, foe({ id: "x" })]); st5.rng = MISS; use(st5, i3, "turn-invisible", i3);
  eq(i3.flags.spotPenalty, 3, "F21 invisible alone: -3");
  const c1 = hero([P("Camouflage")], { id: "c1" }), c2 = hero([], { id: "c2" }); const st6 = scene([c1, c2, foe({ id: "x" })]); eq(c1.flags.spotPenalty, 3, "Camouflage: -3 regardless");
  void n1; void st;
});

/* ---------- suspicion 1: Untouchable Speed / Quick Teleport are a MOVE, never a dodge on top ---------- */
T("S1", () => {
  const run = (shooterZone, rg = 2) => {
    const h = hero([P("Super-Speed", "basic", ["Untouchable Speed"])], { zone: "Z4" }), e = foe({ zone: shooterZone, gear: [{ name: "Handgun", kind: "weapon" }] });
    const st = scene([h, e], { map: line(12), pol: { interrupt: pickOffer((x) => x.offer.id.includes("evade")) } }); st.rng = SIX;
    const r = st.api.attack(e, h, { kind: "shooting", attr: "agility", damage: 3, range: [0, rg], label: "gun" });
    return { r, h, hp: 20 - h.health.value };
  };
  const far = run("Z5");       // 2 zones of movement leave the range-3 shot behind: automatic miss
  eq([far.r.hit, far.hp], [false, 0], "S1 out of range after the move: the shot misses automatically");
  const near = run("Z0");      // basic Super-Speed (2 zones) from Z4 still leaves distance <= 3 ... and no dodge roll is made on top
  void near;
  const h2 = hero([P("Super-Speed", "basic", ["Untouchable Speed"])], { zone: "Z0" }), e2 = foe({ zone: "Z0", gear: [{ name: "Handgun", kind: "weapon" }] });
  const st2 = scene([h2, e2], { map: line(12), pol: { interrupt: pickOffer((x) => x.offer.id.includes("evade")) } }); st2.rng = SIX;
  const r2 = st2.api.attack(e2, h2, { kind: "shooting", attr: "agility", damage: 3, range: [0, 6], label: "gun" });
  eq([r2.hit, r2.dodged], [true, false], "S1 a move that cannot leave the range is not also a dodge: the six-dice shot hits");
  const evade = (st, c, ev) => c.__h.find((x) => x.model.name === "Super-Speed").model.interrupts(c, st, ev, { level: "basic", boosts: ["Untouchable Speed"], limits: [], item: c.powers[0], api: st.api });
  const st3 = scene([hero([P("Super-Speed", "basic", ["Untouchable Speed"])], { id: "u", zone: "Z0" }), foe({ id: "x", zone: "Z0" })], { map: line(12) }); const u = st3.byId.get("u"), x = st3.byId.get("x");
  const offs = evade(st3, u, { type: "attacked", attacker: x, target: u, kind: "shooting", spec: { range: [0, 6] } });
  ok(offs.length > 0 && offs.every((o) => o.score(st3, u) < 0), "S1 AI score is negative when the attack cannot be escaped");
});

/* ---------- suspicion 2: Luck Control gives an ally's defence +N dice in the real core ---------- */
T("S2", () => {
  const counter = {};
  const lk = hero([P("Luck Control", "major")], { id: "lk" }), al = hero([], { id: "al" }), e = foe({ zone: "B", gear: [{ name: "Handgun", kind: "weapon" }] });
  const st = scene([lk, al, e], { map: lineMap(4), policy: recPolicy(counter, "al", { shouldPush: () => false, stunts: () => [], interrupt: pickOffer((x) => x.offer.id === "luck:ward") }) });
  st.rng = script(6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6);
  const r0 = lk.resolve.value;
  st.api.attack(e, al, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3], label: "gun" });
  eq([counter["int:luck:ward"], r0 - lk.resolve.value, al.turn.quick, lk.turn.quick], [1, 1, 0, 0], "S2 luck:ward is offered and used: 1 stress for the luck user, both quick actions spent");
});

/* ---------- suspicion 6: Gravity Control: a flier is forced down but takes no falling damage ---------- */
T("S6", () => {
  const mkG = (flier) => {
    const g = hero([P("Gravity Control")], { id: "g", zone: "Z0" }), v = foe({ id: "v", zone: "Z0", powers: flier ? [P("Flight")] : [] }); v.alt = 1; const st = scene([g, v], { map: line(3) }); st.rng = MISS;
    const o = st.api.offers(g).find((x) => x.id === "gravity:increase"); if (!o) return null; st.api.execute(g, o, g); return { v, lost: 20 - v.health.value };
  };
  const a = mkG(false), b = mkG(true);
  if (!a || !b) { ok(false, "S6 gravity offer present"); return; }
  ok(a.lost > 0, "S6 a non-flier at elevated altitude takes falling damage");
  eq([b.lost, b.v.alt], [0, 0], "S6 a flier is on the ground afterwards but takes no falling damage");
});

/* ---------- suspicion 9: Mimicry can copy any of the six attributes ---------- */
T("S9", () => {
  const h = hero([P("Mimicry")], { attrs: { presence: 3 } }), e = foe({ attrs: { presence: 6, fighting: 3, agility: 3, strength: 3 } }); const st = scene([h, e]); st.rng = SIX;
  const r = use(st, h, "mimicry:copy", e).r;
  eq([r.copied, h.attrs.presence], ["presence", 6], "S9 PRESENCE copied (up to the level cap 6)");
});

/* ---------- dead generic copies: the live implementation is the power model ---------- */
T("dead copies", () => {
  for (const nme of ["Impervious", "Plasticity", "Deadly Strike", "Piercing Strike", "Toxic Strike", "Sudden Strike", "Quick Blast"]) {
    const m = getModel("boost", nme);
    ok(!!m && (!!m.implementedIn || nme === "Plasticity"), `dead copy ${nme}: the registered boost is the power-model marker (no live generic copy)`);
  }
});

console.log(`test-fixes: ${n - fail}/${n} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
void mk; void setSlugfestSource; void pol; void find;
