/* Scenarios: Modification / Movement / Sensory powers, boosts and limits (real core + registerAll). Numbers are the book's (ch.3 power texts, ch.4). */
import * as K from "./mt-kit.mjs";
const { C, POW, sim, line, openTurn, offersOf, offerBy, passive, calm, check, eq, near, measure, ALT, poolSixes, many, script, always } = K;

const LV = ["basic", "major", "massive", "monstrous"];
const T = (key, fn) => { try { fn(); } catch (e) { K.entry(key).fails.push("exception: " + e.message); K.noteFail(`${key} threw: ${e.stack?.split("\n").slice(0, 4).join(" | ")}`); } };
const dist = (a, b) => Math.abs(+a.slice(1) - +b.slice(1));
const wide = (n = 70, o = {}) => line(n, o);
const enemyFar = (z = "Z69", o = {}) => C("e", "enemy", z, o);
const POLS = { friendly: calm(), enemy: passive() };

/* run a move offer by id from Z0 towards the far enemy; returns { zones, stress, quickLeft } */
function runMove(power, offerId, mapo = {}, extra = {}) {
  const a = C("a", "friendly", "Z0", { powers: [power], ...extra });
  const e = enemyFar();
  const st = sim([a, e], { map: wide(70, mapo), policy: POLS });
  openTurn(st, a);
  const o = offerBy(st, a, offerId);
  if (!o) return { missing: true, ids: offersOf(st, a).map((x) => x.id) };
  const r0 = a.resolve.value, q0 = a.turn.quick;
  const res = st.api.execute(a, o, e);
  return { zones: dist("Z0", a.zone), stress: r0 - a.resolve.value, quickUsed: q0 - a.turn.quick, cost: o.cost, res, a, st };
}

export function movementPowers() {
  const N = [2, 4, 8, 16];
  for (const [name, id] of [["Flight", "fly"], ["Leaping", "leap"], ["Super-Speed", "run"], ["Teleportation", "tele"]]) {
    for (let l = 0; l < 4; l++) {
      const key = `power:${name}`;
      T(key, () => {
        const pw = POW(name, LV[l]);
        const b = runMove(pw, `${id}-base-quick`);
        check(key, !b.missing, `${name} ${LV[l]}: base move offer missing (${b.ids})`);
        if (b.missing) return;
        eq(key, b.zones, N[l], `${name} ${LV[l]} zones per quick action`);
        eq(key, b.stress, 0, `${name} ${LV[l]} base move stress`);
        eq(key, b.quickUsed, 1, `${name} ${LV[l]} quick action used`);
        const s = runMove(pw, `${id}-boost-quick`);
        eq(key, s.zones, N[l] * 2, `${name} ${LV[l]} zones with 1 stress`);
        eq(key, s.stress, 1, `${name} ${LV[l]} boosted move costs exactly 1 stress`);
        measure(key, `${LV[l]}: ${b.zones} zones/action, ${s.zones} with 1 stress`);
        // full action also works when no quick left
        const a = C("a", "friendly", "Z0", { powers: [pw] }), e = enemyFar();
        const st = sim([a, e], { map: wide(70), policy: POLS });
        openTurn(st, a); a.turn.quick = 0;
        const o = offerBy(st, a, `${id}-base-full`);
        check(key, !!o, `${name} ${LV[l]} offers a full-action move when no quick action is left`);
      });
    }
  }
  // the engine's plain move uses the stress-free distance only
  T("power:Flight", () => {
    const a = C("a", "friendly", "Z0", { powers: [POW("Flight", "major")] }), e = enemyFar();
    const st = sim([a, e], { map: wide(70), policy: POLS });
    eq("power:Flight", st.api.moveZones(a), 4, "builtin move distance = base zones (Major Flight 4), boosted distance needs the power offer + 1 stress");
  });
  // ---- Flight specifics: over walls, sky high costs a full action, Gliding
  T("power:Flight", () => {
    const k = "power:Flight";
    const a = C("a", "friendly", "Z0", { powers: [POW("Flight", "basic")] }), e = C("e", "enemy", "Z3");
    const st = sim([a, e], { map: line(5, { walls: [0, 1] }), policy: POLS });
    openTurn(st, a);
    const walk = st.api.execute(a, offerBy(st, a, "move"), "Z3");
    eq(k, walk.moved, 0, "plain ground movement cannot cross the walls");
    a.turn.quick = 1; a.turn.spentQuick = 0;
    const o = offerBy(st, a, "fly-base-quick");
    const r = st.api.execute(a, o, e);
    eq(k, a.zone, "Z2", "flying crosses walls (2 zones)");
    // sky high
    const a2 = C("a", "friendly", "Z0", { powers: [POW("Flight", "major")] }), s2 = C("s", "enemy", "Z0", { alt: ALT.sky });
    const st2 = sim([a2, s2], { map: line(3), policy: POLS });
    openTurn(st2, a2);
    const up = offerBy(st2, a2, "fly-alt-2");
    check(k, !!up && up.cost === "full", "going sky high costs a full action");
    if (up) { st2.api.execute(a2, up, s2); eq(k, a2.alt, ALT.sky, "sky high reached"); eq(k, a2.turn.full, 0, "full action spent"); }
    // orbit needs life support
    const a3 = C("a", "friendly", "Z0", { powers: [POW("Flight", "major")] }), o3 = C("o", "enemy", "Z0", { alt: ALT.orbit });
    const st3 = sim([a3, o3], { map: line(3), policy: POLS });
    openTurn(st3, a3);
    check(k, !offerBy(st3, a3, "fly-alt-3"), "no orbit trip without Life Support / space suit");
  });
  T("limit:Gliding", () => {
    const k = "limit:Gliding";
    const a = C("a", "friendly", "Z0", { powers: [POW("Flight", "basic", [], ["Gliding"])], alt: ALT.elevated }), e = C("e", "enemy", "Z4");
    const st = sim([a, e], { map: line(5), policy: POLS });
    openTurn(st, a);
    check(k, !offerBy(st, a, "fly-alt-2"), "a glider never offers a climb to sky high");
    // end a turn without a flight move -> lands
    st.api.execute(a, offerBy(st, a, "move"), "Z2");
    for (const h of a.__h) h.model.onTurnEnd?.call(h.model, a, st, h.ctx);
    eq(k, a.alt, ALT.ground, "a glider lands at the end of a turn without a flight move");
    const b = C("b", "friendly", "Z0", { powers: [POW("Flight", "basic", [], ["Gliding"])], alt: ALT.elevated });
    const st2 = sim([b, C("e", "enemy", "Z4")], { map: line(5), policy: POLS });
    openTurn(st2, b);
    st2.api.execute(b, offerBy(st2, b, "fly-base-quick"), st2.combatants[1]);
    for (const h of b.__h) h.model.onTurnEnd?.call(h.model, b, st2, h.ctx);
    check(k, b.alt <= ALT.elevated && b.zone !== "Z0", `a glider that flew stays up (alt ${b.alt}) and may not rise above its start`);
  });
  // ---- Leaping: +2 dice to a charge, charge elevated targets, ends on ground / rooftop (no sky)
  T("power:Leaping", () => {
    const k = "power:Leaping";
    for (let l = 0; l < 4; l++) {
      const a = C("a", "friendly", "Z0", { powers: [POW("Leaping", LV[l])], attrs: { strength: 6 } }), e = C("e", "enemy", "Z1", { attrs: { agility: 1 } });
      const st = sim([a, e], { map: line(3), policy: POLS });
      const r = st.api.attack(a, e, { kind: "charge", attr: "strength", damage: 3, remaining: 0 });
      eq(k, r.pool, 6 + 2, `${LV[l]} charge pool = STRENGTH 6 + 2`);
    }
    const a = C("a", "friendly", "Z0", { powers: [POW("Leaping", "basic")], attrs: { fighting: 6 } }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    const r = st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2 });
    eq(k, r.pool, 6, "no charge bonus on a plain slugfest");
    measure(k, "charge +2 dice at every level; chargeElevated = " + a.flags.chargeElevated);
    check(k, a.flags.chargeElevated === true, "Leaping may charge elevated targets");
    // elevated target reachable by charge
    const t = C("t", "enemy", "Z2", { alt: ALT.elevated }), a2 = C("a", "friendly", "Z0", { powers: [POW("Leaping", "basic")] });
    const st2 = sim([a2, t], { map: line(4), policy: POLS });
    openTurn(st2, a2);
    const ch = offerBy(st2, a2, "charge");
    check(k, !!ch && st2.api.targetsFor(a2, ch).includes(t), "a leaper can charge a target on a rooftop");
    // leap ends on ground / elevated, never sky
    const o = offerBy(st2, a2, "leap-base-quick");
    st2.api.execute(a2, o, t);
    check(k, a2.alt <= ALT.elevated, "a leap never ends in the sky");
  });
  // ---- Super-Speed: runs over walls, Untouchable Speed
  T("power:Super-Speed", () => {
    const k = "power:Super-Speed";
    const a = C("a", "friendly", "Z0", { powers: [POW("Super-Speed", "basic")] }), e = C("e", "enemy", "Z3");
    const st = sim([a, e], { map: line(5, { walls: [0] }), policy: POLS });
    openTurn(st, a);
    st.api.execute(a, offerBy(st, a, "run-base-quick"), e);
    eq(k, a.zone, "Z2", "runs over the wall (2 zones, passing buildings)");
  });
  T("boost:Untouchable Speed", () => evade("Super-Speed", "Untouchable Speed", "boost:Untouchable Speed", "run-evade"));
  T("boost:Quick Teleport", () => evade("Teleportation", "Quick Teleport", "boost:Quick Teleport", "tele-evade"));
  T("power:Teleportation", () => {
    const k = "power:Teleportation";
    // jumps over walls and between ranges; Specific Location limit
    const a = C("a", "friendly", "Z0", { powers: [POW("Teleportation", "basic")] }), e = C("e", "enemy", "Z5");
    const st = sim([a, e], { map: line(8, { walls: [0, 1, 2] }), policy: POLS });
    openTurn(st, a);
    st.api.execute(a, offerBy(st, a, "tele-base-quick"), e);
    eq(k, a.zone, "Z2", "teleport ignores the walls in between");
  });
  T("limit:Specific Location (Teleport)", () => {
    const k = "limit:Specific Location (Teleport)";
    const pw = POW("Teleportation", "major", [], ["Specific Location (Teleport)"], { destination: "Z3" });
    const a = C("a", "friendly", "Z0", { powers: [pw] }), e = C("e", "enemy", "Z6");
    const st = sim([a, e], { map: line(8), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "tele-base-quick");
    check(k, !!o, "offers the stored destination");
    if (o) { st.api.execute(a, o, e); eq(k, a.zone, "Z3", "always lands on the chosen location"); }
    const pw2 = POW("Teleportation", "major", [], ["Specific Location (Teleport)"]);
    const a2 = C("a", "friendly", "Z0", { powers: [pw2] }), st2 = sim([a2, C("e", "enemy", "Z6")], { map: line(8), policy: POLS });
    openTurn(st2, a2);
    check(k, !offerBy(st2, a2, "tele-base-quick"), "without a destination there is no teleport offer");
  });
  T("boost:Teleport Allies", () => {
    const k = "boost:Teleport Allies";
    const a = C("a", "friendly", "Z0", { powers: [POW("Teleportation", "major", ["Teleport Allies"])] });
    const al = [1, 2, 3, 4].map((i) => C("al" + i, "friendly", "Z0")), e = C("e", "enemy", "Z6");
    const st = sim([a, ...al, e], { map: line(8), policy: POLS });
    openTurn(st, a);
    const o1 = offerBy(st, a, "tele-allies-1-base"), o4 = offerBy(st, a, "tele-allies-4-base");
    check(k, !!o1 && !!o4, "offers for 1 and 4 allies");
    let r0 = a.resolve.value;
    st.api.execute(a, o1, e);
    eq(k, r0 - a.resolve.value, 0, "one willing person comes along for free");
    check(k, a.zone === "Z4" && al[0].zone === "Z4", "the ally arrives with the teleporter (Major: 4 zones)");
    const a2 = C("a", "friendly", "Z0", { powers: [POW("Teleportation", "major", ["Teleport Allies"])] });
    const al2 = [1, 2, 3, 4].map((i) => C("al" + i, "friendly", "Z0")), e2 = C("e", "enemy", "Z6");
    const st2 = sim([a2, ...al2, e2], { map: line(8), policy: POLS });
    openTurn(st2, a2);
    const o = offerBy(st2, a2, "tele-allies-4-base");
    r0 = a2.resolve.value;
    st2.api.execute(a2, o, e2);
    eq(k, r0 - a2.resolve.value, 3, "three additional persons cost 3 stress");
    eq(k, al2.filter((x) => x.zone === "Z4").length, 4, "four allies arrived (the book allows 1 + 3)");
  });
  // ---- Swimming / Swinging / Burrowing
  T("power:Swimming", () => {
    const k = "power:Swimming";
    const water = { zone: () => ({ water: true }) };
    const b = runMove(POW("Swimming", "basic"), "swim-base-quick", water);
    eq(k, b.zones, 2, "swims 2 zones"); const s = runMove(POW("Swimming", "basic"), "swim-boost-quick", water);
    eq(k, s.zones, 4, "4 zones with 1 stress"); eq(k, s.stress, 1, "1 stress");
    const land = runMove(POW("Swimming", "basic"), "swim-base-quick");
    check(k, land.missing || land.zones === 0, "no swimming on dry land");
    measure(k, `2 zones, ${s.zones} with 1 stress, water only`);
  });
  T("boost:Fast Swimmer", () => {
    const k = "boost:Fast Swimmer", water = { zone: () => ({ water: true }) };
    const b = runMove(POW("Swimming", "basic", ["Fast Swimmer"]), "swim-base-quick", water);
    eq(k, b.zones, 4, "Fast Swimmer: 4 zones"); const s = runMove(POW("Swimming", "basic", ["Fast Swimmer"]), "swim-boost-quick", water);
    eq(k, s.zones, 8, "8 zones with 1 stress");
    measure(k, `${b.zones}/${s.zones} zones`);
  });
  T("power:Swinging", () => {
    const k = "power:Swinging";
    const b = runMove(POW("Swinging", "basic"), "swing-base-quick");
    eq(k, b.zones, 2, "swings 2 zones"); eq(k, runMove(POW("Swinging", "basic"), "swing-boost-quick").zones, 4, "4 with 1 stress");
    // pull
    const a = C("a", "friendly", "Z0", { powers: [POW("Swinging", "basic")] }), e = C("e", "enemy", "Z1");
    const st = sim([a, e], { map: line(3), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "swing-pull");
    check(k, !!o && o.cost === "full", "pull is a full action");
    st.rng = script(6, 6, 6, 6, 1, 1, 1, 1);
    const r = st.api.execute(a, o, e);
    check(k, r.pulled === true && e.zone === "Z0", "a won opposed roll pulls the target into the swinger's zone");
    measure(k, "2/4 zones, pull = full action opposed AGILITY");
  });
  T("boost:Fast Swinging", () => {
    const k = "boost:Fast Swinging";
    eq(k, runMove(POW("Swinging", "basic", ["Fast Swinging"]), "swing-base-quick").zones, 4, "Fast Swinging 4");
    eq(k, runMove(POW("Swinging", "basic", ["Fast Swinging"]), "swing-boost-quick").zones, 8, "8 with 1 stress");
  });
  T("limit:Brachiation", () => {
    const k = "limit:Brachiation";
    const mapo = { terrain: (i) => (i % 3 === 0 ? "street" : "open") };    // anchors at Z0, Z3, Z6 ...
    const a = C("a", "friendly", "Z0", { powers: [POW("Swinging", "major", [], ["Brachiation"])] }), e = C("e", "enemy", "Z30");
    const st = sim([a, e], { map: wide(40, mapo), policy: POLS });
    openTurn(st, a);
    st.api.execute(a, offerBy(st, a, "swing-base-quick"), e);
    check(k, a.zone === "Z3", `brachiation lands on an anchor zone only (Z${+a.zone.slice(1)})`);
    check(k, !offerBy(st, a, "swing-pull"), "no pulling with Brachiation");
    const b = C("b", "friendly", "Z0", { powers: [POW("Swinging", "major")] });
    const st2 = sim([b, C("e", "enemy", "Z30")], { map: wide(40, mapo), policy: POLS });
    openTurn(st2, b);
    st2.api.execute(b, offerBy(st2, b, "swing-base-quick"), st2.combatants[1]);
    check(k, dist("Z0", b.zone) === 4, "without the limit a swinger may also end next to an anchor (Major = 4 zones)");
  });
  T("power:Burrowing", () => {
    const k = "power:Burrowing";
    const a = C("a", "friendly", "Z0", { powers: [POW("Burrowing", "basic")] }), e = C("e", "enemy", "Z4");
    const st = sim([a, e], { map: line(6, { walls: [0, 1] }), policy: POLS });
    openTurn(st, a);
    st.api.execute(a, offerBy(st, a, "burrow-base-quick"), e);
    eq(k, a.zone, "Z2", "burrows 2 zones through walls");
    eq(k, a.alt, ALT.ground, "ends on the ground");
    eq(k, runMove(POW("Burrowing", "basic"), "burrow-boost-quick").zones, 4, "4 zones with 1 stress");
  });
  T("boost:Tunneling", () => {
    const k = "boost:Tunneling";
    const a = C("a", "friendly", "Z0", { powers: [POW("Burrowing", "basic", ["Tunneling"])] }), e = C("e", "enemy", "Z4"), f = C("f", "enemy", "Z4");
    const map = line(6, { walls: [0, 1] });
    const st = sim([a, e, f], { map, policy: POLS });
    openTurn(st, a);
    st.api.execute(a, offerBy(st, a, "burrow-base-quick"), e);
    const edges = [...map.adj.get("Z0")].map((x) => x.edge);
    check(k, edges[0].open === true && edges[0].tunnel === true, "the tunnel border stays open for followers");
    const w = new (class {})();
    const path = K.sim([C("x", "friendly", "Z0"), C("y", "enemy", "Z2")], { map, policy: POLS });
    check(k, path.api.distance({ zone: "Z0", alt: 0 }, { zone: "Z2", alt: 0 }) === 2, "tunnel zones are connected");
  });
  T("power:Adhesion", () => {
    const k = "power:Adhesion";
    const a = C("a", "friendly", "Z0", { powers: [POW("Adhesion", "basic")] }), e = C("e", "enemy", "Z1", { alt: ALT.elevated });
    const st = sim([a, e], { map: line(3), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "adhesion-climb");
    check(k, !!o && o.cost === "quick", "climbing a wall is a quick action");
    if (o) { st.api.execute(a, o, a); eq(k, a.alt, ALT.elevated, "ends elevated"); }
    check(k, !!offerBy(st, a, "adhesion-down"), "can climb down for free");
  });
}

function evade(power, boost, key, idPrefix) {
  const mk = () => {
    const a = C("a", "friendly", "Z1", { powers: [POW(power, "basic", [boost])] }), e = C("e", "enemy", "Z1", { attrs: { fighting: 12 } });
    return { a, e };
  };
  const pick = calm({ interrupt: (st, def, ev, cands) => cands.find((c) => c.type === "offer") ?? null });
  // slugfest from the same zone: moving away makes it miss; basic = 2 zones (1 stress)
  const { a, e } = mk();
  const st = sim([a, e], { map: line(8), policy: { friendly: pick, enemy: calm() } });
  openTurn(st, a);
  const r0 = a.resolve.value;
  const res = st.api.attack(e, a, { kind: "slugfest", attr: "fighting", damage: 5 });
  check(key, res.hit === false, `${boost}: the attack misses after moving out of reach`);
  check(key, a.zone !== "Z1", `${boost}: the target moved away (now ${a.zone})`);
  eq(key, r0 - a.resolve.value, 1, `${boost}: costs 1 stress`);
  eq(key, a.turn.quick, 0, `${boost}: uses the quick action`);
  eq(key, a.health.value, a.health.max, `${boost}: no damage taken`);
  measure(key, "1 stress, quick interrupt, attacker misses automatically");
}

export function sensoryAndModification() {
  // ---- Size Alteration (all levels, grow and shrink, limits)
  const SZ = [2, 3, 4, 5];
  for (let l = 0; l < 4; l++) {
    const k = "power:Size Alteration", n = SZ[l];
    T(k, () => {
      const mkA = (extra = {}) => C("a", "friendly", "Z0", { powers: [POW("Size Alteration", LV[l], extra.boosts ?? [], extra.limits ?? [])], attrs: { strength: 6, agility: 6, fighting: 6 }, ...extra.o });
      const a = mkA(), e = C("e", "enemy", "Z0", { attrs: { fighting: 12, agility: 12 } });
      const st = sim([a, e], { policy: POLS });
      openTurn(st, a);
      const g = offerBy(st, a, "size-grow"), s = offerBy(st, a, "size-shrink");
      check(k, !!g && !!s && g.cost === "full" && s.cost === "full", `${LV[l]}: grow / shrink are full actions`);
      st.api.execute(a, g, a);
      eq(k, a.attrs.strength, Math.min(12, 6 + n), `${LV[l]} grow STRENGTH +${n}`);
      eq(k, a.attrs.agility, Math.max(1, 6 - n), `${LV[l]} grow AGILITY -${n}`);
      eq(k, st.api.slugfestDamage(a), Math.ceil((6 + n) / 2), `${LV[l]} grow Slugfest Damage follows STRENGTH`);
      check(k, a.huge === false && a.flags.hugeLike === true && a.flags.immuneStunts.includes("knockback") && a.flags.immuneStunts.includes("slam"), "[F5] grown = NOT a huge creature: hugeLike (no grapple, reaches elevated) + Knockback / Slam immunity only");
      const stride = offerBy(st, a, "stride-base-quick") ?? offerBy(st, a, (o) => /stride/.test(o.id));
      check(k, !!stride, "a grown character moves 2 zones per action");
      // shrink
      const b = mkA(), e2 = C("e", "enemy", "Z0", { attrs: { fighting: 12, agility: 12 } });
      const st2 = sim([b, e2], { policy: POLS });
      openTurn(st2, b);
      st2.api.execute(b, offerBy(st2, b, "size-shrink"), b);
      eq(k, b.attrs.agility, Math.min(12, 6 + n), `${LV[l]} shrink AGILITY +${n}`);
      eq(k, b.attrs.strength, Math.max(1, 6 - n), `${LV[l]} shrink STRENGTH -${n}`);
      const r = st2.api.attack(e2, b, { kind: "slugfest", attr: "fighting", damage: 3, noDefense: true });
      eq(k, r.pool, 12 - n, `${LV[l]} attacks against a shrunk character lose ${n} dice`);
      const sh = st2.api.attack(e2, b, { kind: "shooting", attr: "agility", damage: 3, range: [0, 2], noDefense: true });
      eq(k, sh.pool, 12 - n, `${LV[l]} shooting at a shrunk character also loses ${n} dice`);
      const mm = st2.api.attack(b, e2, { kind: "slugfest", attr: "fighting", damage: 3, noDefense: true });
      eq(k, mm.pool, 6, `${LV[l]} the shrunk character's own attacks are not penalised`);
      measure(k, `${LV[l]}: STR/AGI +/-${n}, shrink -${n} dice vs you`);
    });
  }
  T("power:Size Alteration", () => {
    const k = "power:Size Alteration";
    const a = C("a", "friendly", "Z0", { powers: [POW("Size Alteration", "monstrous")], attrs: { strength: 10 } });
    const st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st, a); st.api.execute(a, offerBy(st, a, "size-grow"), a);
    eq(k, a.attrs.strength, 12, "STRENGTH capped at 12");
    const b = C("b", "friendly", "Z0", { powers: [POW("Size Alteration", "monstrous")], attrs: { agility: 3, strength: 3 } });
    const st2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st2, b); st2.api.execute(b, offerBy(st2, b, "size-grow"), b);
    eq(k, b.attrs.agility, 1, "AGILITY floor 1");
  });
  T("limit:Grow Only", () => {
    const k = "limit:Grow Only";
    const a = C("a", "friendly", "Z0", { powers: [POW("Size Alteration", "basic", [], ["Grow Only"])] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st, a);
    check(k, !!offerBy(st, a, "size-grow") && !offerBy(st, a, "size-shrink"), "only growing is offered");
  });
  T("limit:Shrink Only", () => {
    const k = "limit:Shrink Only";
    const a = C("a", "friendly", "Z0", { powers: [POW("Size Alteration", "basic", [], ["Shrink Only"])] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st, a);
    check(k, !offerBy(st, a, "size-grow") && !!offerBy(st, a, "size-shrink"), "only shrinking is offered");
  });

  // ---- Extra Limb(s)
  for (let l = 0; l < 4; l++) {
    const k = "power:Extra Limb(s)", b = 2 + l;
    T(k, () => {
      const a = C("a", "friendly", "Z0", { powers: [POW("Extra Limb(s)", LV[l])], attrs: { fighting: 6 } }), e = C("e", "enemy", "Z0", { attrs: { strength: 6, fighting: 6 } });
      const st = sim([a, e], { policy: POLS });
      const g = st.api.attack(a, e, { kind: "grapple", attr: "fighting", damage: 0, noDefense: true });
      eq(k, g.pool, 6 + b, `${LV[l]} grapple attack +${b} dice`);
      const a2 = C("a", "friendly", "Z0", { powers: [POW("Extra Limb(s)", LV[l])], attrs: { fighting: 6 } }), e3 = C("e", "enemy", "Z0"), st3 = sim([a2, e3], { policy: POLS });
      const s = st3.api.attack(a2, e3, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true });
      eq(k, s.pool, 6, `${LV[l]} no bonus on a plain slugfest`);
      // hold: grappler's STRENGTH roll when the victim tries to break free
      const t = C("t", "friendly", "Z0", { attrs: { strength: 4 } }), h = C("h", "enemy", "Z0", { powers: [POW("Extra Limb(s)", LV[l])], attrs: { strength: 4 } });
      const st2 = sim([t, h], { policy: POLS });
      st2.api.addStatus(t, { id: "grappled", data: { by: "h" } }); st2.api.addStatus(h, { id: "grappling", data: { target: "t" } }); h.flags.grapplingId = "t";
      let seen = null;
      const orig = st2.api.roll;
      const hm = h.__h.find((x) => x.model.name === "Extra Limb(s)");
      const dbs = [];
      const old = hm.model.diceBonus; hm.model.diceBonus = function (c, roll, ctx) { const v = old.call(this, c, roll, ctx); if (roll.kind === "resist" || roll.attr === "strength") dbs.push({ kind: roll.kind, v }); return v; };
      st2.rng = script(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1);
      openTurn(st2, t);
      const bf = offerBy(st2, t, "breakfree");
      st2.api.execute(t, bf, t);
      hm.model.diceBonus = old;
      check(k, dbs.some((x) => x.v === b), `${LV[l]} +${b} dice to the grappler's STRENGTH roll against breaking free (saw ${JSON.stringify(dbs)})`);
      measure(k, `${LV[l]}: +${b} dice grapple attack and hold`);
    });
  }
  T("power:Extra Limb(s)", () => {
    const k = "power:Extra Limb(s)";
    const a = C("a", "friendly", "Z0", { powers: [POW("Extra Limb(s)", "basic")] });
    check(k, a.flags.grappleFree === undefined, "(pre-check)");
    const st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    check(k, a.flags.grappleFree === true, "flag grappleFree set (other actions while holding)");
    // other actions while holding the grapple: the engine offers attacks while grappling? (core limits a grappler to a grapple attack / release / move)
    const e = st.combatants[1];
    st.api.addStatus(a, { id: "grappling", data: { target: "e" } }); a.flags.grapplingId = "e"; st.api.addStatus(e, { id: "grappled", data: { by: "a" } });
    openTurn(st, a);
    const ids = offersOf(st, a).map((o) => o.id);
    check(k, ids.some((i) => i === "slugfest" || i.startsWith("weapon:") || i === "banter"), `a grappler with Extra Limbs may do other things while holding (offers: ${ids.join(",")})`);
  });
  T("boost:Multiple Limbs", () => {
    const k = "boost:Multiple Limbs";
    const a = C("a", "friendly", "Z0", { powers: [POW("Extra Limb(s)", "major", ["Multiple Limbs"])] });
    sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    eq(k, a.flags.multiGrapple, 3, "flag multiGrapple = 3");
  });

  // ---- Elongation
  T("power:Elongation", () => {
    const k = "power:Elongation";
    const a = C("a", "friendly", "Z0", { powers: [POW("Elongation", "basic")] }), e = C("e", "enemy", "Z1");
    const st = sim([a, e], { map: line(3), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "slugfest");
    check(k, !!o && st.api.targetsFor(a, o).includes(e), "slugfest reaches the adjacent zone");
    const far = C("f", "enemy", "Z2");
    check(k, !st.api.targetsFor(a, o).includes(far) || false, "but not two zones");
    const hits = [0];
    const r = st.api.execute(a, o, e);
    eq(k, a.zone, "Z0", "attacks without moving");
    check(k, !!r, "attack happened");
  });
  T("boost:Plasticity", () => {
    const k = "boost:Plasticity";
    const a = C("a", "friendly", "Z0", { powers: [POW("Elongation", "basic", ["Plasticity"])] }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    eq(k, st.api.armorOf(a, { kind: "slugfest" }), 3, "Armor 3 against kinetic (slugfest)");
    eq(k, st.api.armorOf(a, { kind: "shooting" }), 3, "Armor 3 against bullets");
    eq(k, st.api.armorOf(a, { kind: "power", element: "fire" }), 0, "no armor against fire");
    eq(k, st.api.armorOf(a, { kind: "power", element: "electric" }), 0, "no armor against electricity");
    const r = st.api.hit(a, { amount: 5, kind: "slugfest", from: e });
    eq(k, r.taken, 2, "5 damage - armor 3 = 2");
    // generic Plasticity on a non-Elongation power
    const b = C("b", "friendly", "Z0", { powers: [POW("Strike", "basic", ["Plasticity"])] });
    sim([b, C("e", "enemy", "Z0")], { policy: POLS });
  });
  T("boost:Stretch Grapple", () => {
    const k = "boost:Stretch Grapple";
    const a = C("a", "friendly", "Z0", { powers: [POW("Elongation", "basic", ["Stretch Grapple"])], attrs: { fighting: 5 } }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    const g = st.api.attack(a, e, { kind: "grapple", attr: "fighting", damage: 0, noDefense: true });
    eq(k, g.pool, 8, "grapple attack +3");
    measure(k, "+3 dice grapple attack");
  });
  T("boost:Elongated Stride", () => {
    const k = "boost:Elongated Stride";
    const b = runMove(POW("Elongation", "basic", ["Elongated Stride"]), "stride-base-quick");
    eq(k, b.zones, 2, "2 zones per action"); const s = runMove(POW("Elongation", "basic", ["Elongated Stride"]), "stride-boost-quick");
    eq(k, s.zones, 4, "4 zones with 1 stress"); eq(k, s.stress, 1, "1 stress");
  });

}
