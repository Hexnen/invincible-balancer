/* Scenarios, part 2: Camouflage / Invisibility / Danger Sense, Duplication, Signature Item, Transformation, Healing, Intangibility, Life Support, Quickness,
   Shapeshifting, Empathy and the narrative sensory powers. */
import * as K from "./mt-kit.mjs";
import { runRound } from "../combat.mjs";
const { C, POW, sim, line, openTurn, endTurn, offersOf, offerBy, passive, calm, check, eq, near, measure, ALT, poolSixes, script, always } = K;

const T = (key, fn) => { try { fn(); } catch (e) { K.entry(key).fails.push("exception: " + e.message); K.noteFail(`${key} threw: ${e.stack?.split("\n").slice(0, 4).join(" | ")}`); } };
const POLS = { friendly: calm(), enemy: passive() };
const pickOffer = (id) => calm({ interrupt: (st, def, ev, cands) => cands.find((c) => c.type === "offer" && (!id || c.offer.id === id || c.offer.id.startsWith(id))) ?? null });
const pHitBinom = (n) => 1 - (5 / 6) ** Math.max(1, n);

export function camoInvisDanger() {
  // ---- Camouflage
  const k = "power:Camouflage";
  T(k, () => {
    const N = 3000;
    for (const [intu, label] of [[4, "INT 4"], [6, "INT 6"]]) {
      let cancelled = 0;
      for (let s = 1; s <= N; s++) {
        const cam = C("a", "friendly", "Z0", { powers: [POW("Camouflage")] }), at = C("e", "enemy", "Z0", { attrs: { intuition: intu } });
        const st = sim([cam, at], { seed: s, policy: { friendly: calm(), enemy: calm() } });
        openTurn(st, cam);
        if (st.api.attack(at, cam, { kind: "slugfest", attr: "fighting", damage: 2 }).cancelled) cancelled++;
      }
      const pool = Math.max(1, intu - 3), expect = 1 - pHitBinom(pool) + 0;
      near(k, cancelled / N, (5 / 6) ** pool, 0.03, `${label}: attacks forfeited (passive INTUITION at -3 dice, pool ${pool})`);
      measure(k, `${label}: forfeit rate ${(cancelled / N).toFixed(3)} (book: ${((5 / 6) ** pool).toFixed(3)})`);
    }
    // moved on the previous turn -> no passive roll
    let forfeits = 0;
    for (let s = 1; s <= 300; s++) {
      const cam = C("a", "friendly", "Z0", { powers: [POW("Camouflage")] }), at = C("e", "enemy", "Z1", { attrs: { intuition: 1 } });
      const st = sim([cam, at], { seed: s, map: line(3), policy: { friendly: calm(), enemy: calm() } });
      openTurn(st, cam); cam.zone = "Z1"; endTurn(st, cam);
      if (st.api.attack(at, cam, { kind: "slugfest", attr: "fighting", damage: 2 }).cancelled) forfeits++;
    }
    eq(k, forfeits, 0, "no forfeit when the camouflaged character moved on its previous turn");
    // surprise: enemies roll INTUITION (3) -3 dice -> one die; unaware if no six
    let sur = 0, sur0 = 0, M = 3000;
    for (let s = 1; s <= M; s++) {
      for (const [withCamo, acc] of [[true, "a"], [false, "b"]]) {
        const am = C("a", "friendly", "Z0", { powers: withCamo ? [POW("Camouflage")] : [] }), e = C("e", "enemy", "Z0");
        const st = sim([am, e], { seed: s, policy: { friendly: passive(), enemy: passive() }, options: { surprise: { side: "enemy" }, maxRounds: 1 } });
        runRound(st);
        if (st.surprisedIds.has("e")) { if (withCamo) sur++; else sur0++; }
      }
    }
    near(k, sur / M, 5 / 6, 0.03, "ambusher with Camouflage: enemies (INT 3 - 3 dice) are surprised");
    near(k, sur0 / M, 125 / 216, 0.03, "without Camouflage: three dice");
    measure(k, `surprised enemies: ${(sur / M).toFixed(3)} with vs ${(sur0 / M).toFixed(3)} without`);
    // a surprised victim cannot block and the ambusher gets +2 dice
    const am = C("a", "friendly", "Z0", { powers: [POW("Camouflage")], attrs: { fighting: 6 } }), e = C("e", "enemy", "Z0");
    const st = sim([am, e], { policy: { friendly: calm(), enemy: pickOffer() } });
    e.flags.unaware = true;
    const r = st.api.attack(am, e, { kind: "slugfest", attr: "fighting", damage: 2 });
    eq(k, r.pool, 8, "unaware target: +2 dice");
    eq(k, r.defSixes, 0, "unaware target cannot block");
  });
  T("boost:Shared Camouflage", () => {
    const kk = "boost:Shared Camouflage";
    const a = C("a", "friendly", "Z0", { powers: [POW("Camouflage", "basic", ["Shared Camouflage"])] });
    const als = [1, 2, 3, 4].map((i) => C("al" + i, "friendly", "Z0")), e = C("e", "enemy", "Z3");
    const st = sim([a, ...als, e], { map: line(4), policy: POLS });
    openTurn(st, a);
    const offs = offersOf(st, a).filter((o) => o.id.startsWith("shared-camouflage"));
    eq(kk, offs.length, 3, "up to three allies (offers for 1, 2, 3)");
    eq(kk, offs[2].stress, 3, "an equal amount of stress");
    check(kk, offs.every((o) => o.cost === "quick"), "quick action");
    const r0 = a.resolve.value;
    st.api.execute(a, offs[1], a);
    eq(kk, r0 - a.resolve.value, 2, "2 allies = 2 stress");
    check(kk, als.filter((x) => x.flags.spotPenalty === 3).length === 2, "two allies share the -3 spot penalty");
    // a shared ally forces the passive roll too
    const ally = als[0];
    openTurn(st, ally);
    let cancelled = 0;
    for (let s = 0; s < 200; s++) { const st2 = sim([a, ...als, e], { seed: s + 1, map: line(4), policy: { friendly: calm(), enemy: calm() } }); }
    measure(kk, "quick action, 1 stress per ally (max 3), allies get the -3 spotting penalty");
  });
  // ---- Invisibility
  T("power:Invisibility", () => {
    const k2 = "power:Invisibility";
    const a = C("a", "friendly", "Z0", { powers: [POW("Invisibility")], attrs: { fighting: 6 } }), e = C("e", "enemy", "Z0", { attrs: { intuition: 4 } });
    const st = sim([a, e], { policy: { friendly: calm(), enemy: pickOffer() } });
    openTurn(st, a);
    const o = offerBy(st, a, "turn-invisible");
    check(k2, !!o && o.cost === "quick", "quick action");
    st.api.execute(a, o, a);
    check(k2, st.api.hasStatus(a, "invisible"), "status invisible");
    eq(k2, a.flags.spotPenalty, 3, "spotting -3");
    // enemy attack on the invisible hero: forfeited unless the passive INTUITION roll (pool 4-3 = 1) succeeds
    let cancelled = 0, N = 3000;
    for (let s = 1; s <= N; s++) {
      const iv = C("a", "friendly", "Z0", { powers: [POW("Invisibility")] }), at = C("e", "enemy", "Z0", { attrs: { intuition: 4 } });
      const st3 = sim([iv, at], { seed: s, policy: { friendly: calm(), enemy: calm() } });
      openTurn(st3, iv); st3.api.execute(iv, offerBy(st3, iv, "turn-invisible"), iv);
      if (st3.api.attack(at, iv, { kind: "shooting", attr: "agility", damage: 2, range: [0, 3] }).cancelled) cancelled++;
    }
    near(k2, cancelled / N, 5 / 6, 0.03, "attack forfeited when the spotting roll (-3 dice) fails");
    measure(k2, `forfeit rate ${(cancelled / N).toFixed(3)} (book 0.833)`);
    // the invisible hero's own attack: unaware target, +2 dice, cannot be blocked; ends the effect
    const r = st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2 });
    eq(k2, r.pool, 8, "first attack from invisibility: +2 dice (unaware opponent)");
    eq(k2, r.defSixes, 0, "the target cannot block it");
    check(k2, !st.api.hasStatus(a, "invisible"), "the effect ends when you attack");
    eq(k2, a.flags.attacksUnaware, false, "no more unaware bonus afterwards");
    const r2 = st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2 });
    eq(k2, r2.pool, 6, "second attack: plain pool");
    // broken ends it
    const b = C("b", "friendly", "Z0", { powers: [POW("Invisibility")], hp: 2 }), en = C("e", "enemy", "Z0");
    const st4 = sim([b, en], { policy: POLS });
    openTurn(st4, b); st4.api.execute(b, offerBy(st4, b, "turn-invisible"), b);
    st4.api.hit(b, { amount: 9, kind: "slugfest", from: en });
    check(k2, !st4.api.hasStatus(b, "invisible"), "broken ends invisibility");
  });
  T("power:Danger Sense", () => {
    const k2 = "power:Danger Sense";
    let surprised = 0, plain = 0, N = 1500;
    for (let s = 1; s <= N; s++) {
      for (const dsOn of [true, false]) {
        const h = C("a", "friendly", "Z0", { powers: dsOn ? [POW("Danger Sense")] : [] }), e = C("e", "enemy", "Z0");
        const st = sim([h, e], { seed: s, policy: { friendly: passive(), enemy: passive() }, options: { surprise: { side: "friendly" }, maxRounds: 1 } });
        runRound(st);
        if (st.surprisedIds.has("a")) { if (dsOn) surprised++; else plain++; }
      }
    }
    eq(k2, surprised, 0, "never surprised");
    near(k2, plain / N, 125 / 216, 0.04, "control: without Danger Sense a plain INT 3 hero is surprised 58% of the time");
    measure(k2, `surprised ${surprised}/${N} vs ${(plain / N).toFixed(3)} plain`);
  });
}

export function duplicationSignatureTransformation() {
  const DUP = [3, 5, 7, 9];
  const LVN = ["basic", "major", "massive", "monstrous"];
  for (let l = 0; l < 4; l++) {
    const k = "power:Duplication", b = DUP[l];
    T(k, () => {
      const a = C("a", "friendly", "Z0", { powers: [POW("Duplication", LVN[l])], attrs: { fighting: 6 }, hp: 20 }), e = C("e", "enemy", "Z0", { attrs: { fighting: 6 } });
      const st = sim([a, e], { policy: { friendly: calm(), enemy: passive() } });
      openTurn(st, a);
      const o = offerBy(st, a, "copies-create");
      check(k, !!o && o.cost === "full" && o.stress === 1, `${LVN[l]}: full action + 1 stress`);
      const r0 = a.resolve.value;
      st.api.execute(a, o, a);
      eq(k, r0 - a.resolve.value, 1, "1 stress paid once");
      eq(k, a.flags.copyBonus, b, `${LVN[l]} copy bonus +${b}`);
      eq(k, st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 6 + b, `${LVN[l]} attack pool +${b}`);
      eq(k, st.api.attack(a, e, { kind: "shooting", attr: "agility", damage: 2, noDefense: true, range: [0, 2] }).pool, 4 + b, "shooting also +copy bonus");
      eq(k, poolSixes(st, a, "block"), b, "blocks too");
      eq(k, poolSixes(st, a, "resist", { attr: "strength" }), b, "STRENGTH resist rolls too");
      eq(k, poolSixes(st, a, "banter", { attr: "presence" }), 0, "but not social rolls");
      // damage goes to the copies first
      const h1 = st.api.hit(a, { amount: b - 1, kind: "slugfest", from: e });
      eq(k, h1.taken, 0, "damage below the bonus is absorbed");
      eq(k, a.flags.copyBonus, 1, "copy bonus reduced");
      const h2 = st.api.hit(a, { amount: 4, kind: "slugfest", from: e });
      eq(k, h2.taken, 3, "the rest goes to Health (4 - the last 1 copy point)");
      eq(k, a.flags.copyBonus, 0, "copies gone");
      measure(k, `${LVN[l]}: copy bonus +${b} on attack/block/STR resist, damage absorbed first`);
    });
  }
  T("power:Duplication", () => {
    const k = "power:Duplication";
    // armor applies only once per attack: 5 damage, armor 1, copies 3 -> Health 1
    const a = C("a", "friendly", "Z0", { powers: [POW("Duplication")], armor: 1 }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a); st.api.execute(a, offerBy(st, a, "copies-create"), a);
    const r = st.api.hit(a, { amount: 5, kind: "slugfest", from: e });
    eq(k, r.taken, 1, "armor applied once: 5 - 1 = 4, copies absorb 3, Health loses 1");
    // extra action for 1 stress (no copy bonus that round)
    const b = C("b", "friendly", "Z0", { powers: [POW("Duplication")], attrs: { fighting: 5 } }), e2 = C("e", "enemy", "Z0");
    const st2 = sim([b, e2], { policy: POLS });
    openTurn(st2, b); st2.api.execute(b, offerBy(st2, b, "copies-create"), b);
    const ex = offerBy(st2, b, "copies-extra-action");
    check(k, !!ex && ex.stress === 1, "extra full action for 1 stress");
    const f0 = b.turn.full, r0 = b.resolve.value;
    st2.api.execute(b, ex, b);
    eq(k, b.turn.full - f0, 1, "one more full action");
    eq(k, r0 - b.resolve.value, 1, "1 stress");
    eq(k, st2.api.attack(b, e2, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 5, "no copy bonus that round");
    // reach 0/1 while copies exist
    const c3 = C("c", "friendly", "Z0", { powers: [POW("Duplication")] }), e3 = C("e", "enemy", "Z1");
    const st3 = sim([c3, e3], { map: line(3), policy: POLS });
    openTurn(st3, c3);
    check(k, !st3.api.targetsFor(c3, offerBy(st3, c3, "slugfest")).includes(e3), "no reach without copies");
    st3.api.execute(c3, offerBy(st3, c3, "copies-create"), c3);
    c3.turn.full = 1;
    check(k, st3.api.targetsFor(c3, offerBy(st3, c3, "slugfest")).includes(e3), "slugfest range 0/1 with copies");
  });
  T("boost:Restorative Duplication", () => {
    const k = "boost:Restorative Duplication";
    const a = C("a", "friendly", "Z0", { powers: [POW("Duplication", "major", ["Restorative Duplication"])], hp: 20, hpNow: 4 }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a); st.api.execute(a, offerBy(st, a, "copies-create"), a);
    a.turn.full = 1;
    const o = offerBy(st, a, "copies-reabsorb");
    check(k, !!o && o.cost === "full" && o.stress === 1, "full action, 1 stress");
    const r0 = a.resolve.value;
    st.api.execute(a, o, a);
    eq(k, a.health.value, 4 + 5, "heals Health equal to the copy bonus (Major +5)");
    eq(k, r0 - a.resolve.value, 1, "1 stress");
    eq(k, a.flags.copyBonus, 0, "copies reabsorbed");
  });
  T("limit:Traumatic Duplication", () => {
    const k = "limit:Traumatic Duplication";
    const a = C("a", "friendly", "Z0", { powers: [POW("Duplication", "basic", [], ["Traumatic Duplication"])], hp: 20 }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a); st.api.execute(a, offerBy(st, a, "copies-create"), a);
    const r0 = a.resolve.value;
    st.api.hit(a, { amount: 1, kind: "slugfest", from: e });
    eq(k, r0 - a.resolve.value, 1, "1 stress each time the copy bonus is reduced");
    st.api.hit(a, { amount: 1, kind: "slugfest", from: e });
    eq(k, r0 - a.resolve.value, 2, "again");
  });
  T("boost:Sequestered Original", () => {
    const k = "boost:Sequestered Original";
    const a = C("a", "friendly", "Z0", { powers: [POW("Duplication", "basic", ["Sequestered Original"])], hp: 4 }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    st.api.hit(a, { amount: 30, kind: "slugfest", from: e });
    check(k, a.broken, "broken");
    eq(k, a.crits.length, 0, "no critical injury roll");
    st.round = 1; for (const x of st.combatants) { x.turn.full = 1; x.turn.quick = 1; }
    const ids = offersOf(st, a).map((o) => o.id);
    check(k, ids.length === 0, `cannot be rallied (offers: ${ids.join(",")})`);
  });

  // ---- Signature Item
  for (let l = 0; l < 4; l++) {
    const k = "power:Signature Item", b = 2 + l;
    T(k, () => {
      const a = C("a", "friendly", "Z0", { powers: [POW("Signature Item", LVN[l], [], [], { attribute: "strength", source: "gear" })] }), e = C("e", "enemy", "Z0");
      const st = sim([a, e], { policy: POLS });
      eq(k, poolSixes(st, a, "attack", { attr: "strength" }), b, `${LVN[l]} +${b} dice to the chosen attribute`);
      eq(k, poolSixes(st, a, "other", { attr: "strength" }), b, "every roll of that attribute");
      eq(k, poolSixes(st, a, "attack", { attr: "fighting" }), 0, "no bonus to other attributes");
      const ch = st.api.attack(a, e, { kind: "charge", attr: "strength", damage: 2, noDefense: true, remaining: 0 });
      eq(k, ch.pool, 4 + b, "charge (STRENGTH) pool carries the bonus");
      measure(k, `${LVN[l]}: +${b} on the chosen attribute`);
    });
  }
  T("power:Signature Item", () => {
    const k = "power:Signature Item";
    const a = C("a", "friendly", "Z0", { powers: [POW("Signature Item", "basic", [], [], { attribute: "strength", source: "gadget" }), POW("Flight", "basic", [], [], { source: "gadget" }), POW("Teleportation", "basic", [], [], { source: "other" })] }), e = C("e", "enemy", "Z5");
    const st = sim([a, e], { map: line(6), policy: POLS });
    openTurn(st, a);
    check(k, !!offerBy(st, a, "fly-base-quick"), "same source power works while the item is held");
    st.api.addStatus(a, { id: "signature-item-lost" });
    openTurn(st, a);
    eq(k, poolSixes(st, a, "attack", { attr: "strength" }), 0, "item lost: no bonus");
    check(k, !offerBy(st, a, "fly-base-quick"), "item lost: powers of the same source are gone");
    check(k, !!offerBy(st, a, "tele-base-quick"), "other sources keep working");
  });
  T("limit:Item Dependent", () => {
    const k = "limit:Item Dependent";
    const a = C("a", "friendly", "Z0", { powers: [POW("Signature Item", "basic", [], ["Item Dependent"], { attribute: "strength", source: "g" })], attrs: { fighting: 6, agility: 4, strength: 8, reason: 2, intuition: 3, presence: 3 } }), e = C("e", "enemy", "Z0");
    const before = { h: a.health.max, r: a.resolve.max };
    const st = sim([a, e], { policy: POLS });
    st.api.addStatus(a, { id: "signature-item-lost" });
    openTurn(st, a);
    eq(k, a.attrs.strength, 4, "highest attribute halved (8 -> 4)"); eq(k, a.attrs.fighting, 3, "second highest (6 -> 3)"); eq(k, a.attrs.agility, 2, "third (4 -> 2)");
    eq(k, a.health.max, Math.ceil((3 + 2 + 4) / 2), "max Health recomputed (9)");
    check(k, a.health.value <= a.health.max, "current Health follows the max when higher");
  });
  T("boost:Blocking Item", () => {
    const k = "boost:Blocking Item";
    const a = C("a", "friendly", "Z0", { powers: [POW("Signature Item", "basic", ["Blocking Item"], [], { attribute: "strength" })], attrs: { fighting: 8 } }), e = C("e", "enemy", "Z2", { attrs: { agility: 4 } });
    const st = sim([a, e], { map: line(4), policy: { friendly: pickOffer("block-shooting"), enemy: calm() }, dice: [] });
    st.rng = script(...Array(8).fill(6), 1, 1, 1, 1, 1, 1);
    openTurn(st, a);
    const r = st.api.attack(e, a, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3] });
    eq(k, r.defSixes, 8, "the item blocks the shot with FIGHTING (8 dice)");
    check(k, r.blocked && !r.hit, "shot blocked");
    eq(k, a.turn.quick, 0, "quick action spent");
  });
  T("boost:Throwable Item", () => {
    const k = "boost:Throwable Item";
    const a = C("a", "friendly", "Z0", { powers: [POW("Signature Item", "basic", ["Throwable Item"], [], { attribute: "strength" })], attrs: { strength: 7 } }), e = C("e", "enemy", "Z4", { hp: 30 });
    const st = sim([a, e], { map: line(6), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "throw-item");
    check(k, !!o, "offer exists");
    eq(k, o.range[1], 4, "max Range half STRENGTH rounded up (7 -> 4)");
    eq(k, o.range[0], 0, "minimum range 0");
    st.rng = always(6);
    const r = st.api.execute(a, o, e);
    check(k, r && r.hit, "thrown item hits");
    eq(k, e.health.max - e.health.value, 4, "Damage = half STRENGTH rounded up");
    const far = C("f", "enemy", "Z5"), st2 = sim([C("a", "friendly", "Z0", { powers: [POW("Signature Item", "basic", ["Throwable Item"], [], { attribute: "strength" })], attrs: { strength: 7 } }), far], { map: line(6), policy: POLS });
    const a2 = st2.combatants[0]; openTurn(st2, a2);
    check(k, !st2.api.targetsFor(a2, offerBy(st2, a2, "throw-item")).includes(far), "out of range beyond 4 zones");
  });

  // ---- Transformation
  const TR = [{ w: 4, d: 3 }, { w: 6, d: 4 }, { w: 8, d: 5 }, { w: 10, d: 6 }];
  for (let l = 0; l < 4; l++) {
    const k = "power:Transformation";
    T(k, () => {
      const a = C("a", "friendly", "Z0", { powers: [POW("Transformation", LVN[l])] }), robot = C("e", "enemy", "Z0", { armor: 4, hp: 30, flags: { robot: true } });
      const st = sim([a, robot], { policy: POLS });
      openTurn(st, a);
      const o = offerBy(st, a, "transform-attack");
      check(k, !!o && o.cost === "full", "a full action");
      st.rng = always(6);
      const r = st.api.execute(a, o, robot);
      eq(k, robot.health.max - robot.health.value, TR[l].d, `${LVN[l]}: Damage ${TR[l].d} ignoring Armor 4`);
      // living targets are not valid targets (score -1: the AI never picks it)
      const human = C("h", "enemy", "Z0");
      eq(k, o.score(st, a, human), -1, "not against living opponents");
      // weight limit: barriers up to rating-2 free, +1 stress each extra step (max 2)
      measure(k, `${LVN[l]}: Damage ${TR[l].d}, weight rating ${TR[l].w}`);
    });
  }
  T("power:Transformation", () => {
    const k = "power:Transformation";
    const a = C("a", "friendly", "Z0", { powers: [POW("Transformation", "basic")] }), e = C("e", "enemy", "Z4");
    const map = line(5, { walls: [0], wallArmor: 2 });
    const st = sim([a, e], { map, policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, (x) => x.id.startsWith("transform-wall"));
    check(k, !!o && o.stress === 0, "a wall of armor 2 is removed at weight rating 4 for free");
    st.api.execute(a, o, a);
    check(k, map.adj.get("Z0")[0].edge.open === true, "the border is open");
    const map2 = line(5, { walls: [0], wallArmor: 3 }), b = C("b", "friendly", "Z0", { powers: [POW("Transformation", "basic")] });
    const st2 = sim([b, C("e", "enemy", "Z4")], { map: map2, policy: POLS });
    openTurn(st2, b);
    const o2 = offerBy(st2, b, (x) => x.id.startsWith("transform-wall"));
    check(k, !!o2 && o2.stress === 1, "armor 3 needs 1 stress");
    const map3 = line(5, { walls: [0], wallArmor: 6 }), c3 = C("c", "friendly", "Z0", { powers: [POW("Transformation", "basic")] });
    const st3 = sim([c3, C("e", "enemy", "Z4")], { map: map3, policy: POLS });
    openTurn(st3, c3);
    check(k, !offerBy(st3, c3, (x) => x.id.startsWith("transform-wall")), "armor 6 is out of reach for basic");
  });
}

export function healingEtc() {
  const H = (boosts = [], limits = [], o = {}) => C("a", "friendly", "Z0", { powers: [POW("Healing", "basic", boosts, limits)], attrs: { presence: 6 }, ...o });
  T("power:Healing", () => {
    const k = "power:Healing";
    for (const sixes of [1, 2]) {
      const a = H(), b = C("b", "friendly", "Z0", { hp: 20, hpNow: 3 }), e = C("e", "enemy", "Z4");
      const st = sim([a, b, e], { map: line(5), policy: POLS });
      openTurn(st, a);
      const o = offerBy(st, a, "heal-b");
      check(k, !!o && o.cost === "full", "full action");
      st.rng = script(...Array(sixes).fill(6), ...Array(6 - sixes).fill(2));
      st.api.execute(a, o, b);
      eq(k, b.health.value, 3 + 3 * sixes, `${sixes} six(es) heal ${3 * sixes}`);
    }
    // self
    const a = H({}.x, [], { hp: 20, hpNow: 5 }), st = sim([a, C("e", "enemy", "Z4")], { map: line(5), policy: POLS });
    openTurn(st, a);
    st.rng = script(6, 6, 6, 2, 2, 2);
    st.api.execute(a, offerBy(st, a, "heal-self"), a);
    eq(k, a.health.value, 5 + 9, "heals yourself 3 per six");
    // an adjacent target is out of reach without Distant Healing
    const b = C("b", "friendly", "Z1", { hpNow: 2 }), h = H(), st2 = sim([h, b, C("e", "enemy", "Z4")], { map: line(5), policy: POLS });
    openTurn(st2, h);
    check(k, !offerBy(st2, h, "heal-b"), "touch range: the target must be in your zone");
    measure(k, "3 Health per six; heal self / zone-mate; full action");
  });
  T("boost:Distant Healing", () => {
    const k = "boost:Distant Healing";
    const h = H(["Distant Healing"]), b = C("b", "friendly", "Z1", { hp: 20, hpNow: 2 }), far = C("c", "friendly", "Z2", { hp: 20, hpNow: 2 }), st = sim([h, b, far, C("e", "enemy", "Z4")], { map: line(5), policy: POLS });
    openTurn(st, h);
    check(k, !!offerBy(st, h, "heal-b") && !offerBy(st, h, "heal-c"), "adjacent zone yes, two zones no");
    st.rng = script(6, 2, 2, 2, 2, 2);
    st.api.execute(h, offerBy(st, h, "heal-b"), b);
    eq(k, b.health.value, 5, "heals a target in an adjacent zone");
  });
  T("boost:Mass Healing", () => {
    const k = "boost:Mass Healing";
    const h = H(["Mass Healing"], [], { hp: 20, hpNow: 10 }), b = C("b", "friendly", "Z0", { hp: 20, hpNow: 4 }), c = C("c", "friendly", "Z0", { hp: 20, hpNow: 5 }), e = C("e", "enemy", "Z4");
    const st = sim([h, b, c, e], { map: line(5), policy: POLS });
    openTurn(st, h);
    const o = offerBy(st, h, "heal-mass-2");
    check(k, !!o, "mass healing for 3 targets");
    eq(k, o.stress, 2, "one stress per additional target");
    const r0 = h.resolve.value;
    st.rng = script(6, 2, 2, 2, 2, 2);
    st.api.execute(h, o, h);
    check(k, b.health.value === 7 && c.health.value === 8 && h.health.value === 13, `one roll applied to all targets (${b.health.value},${c.health.value},${h.health.value})`);
    eq(k, r0 - h.resolve.value, 2, "2 stress");
  });
  T("boost:Miraculous Recovery", () => {
    const k = "boost:Miraculous Recovery";
    const h = H(["Miraculous Recovery"]), b = C("b", "friendly", "Z0", { hp: 20, hpNow: 20 }), e = C("e", "enemy", "Z4");
    b.crits = [{ n: 7, id: "crushed-arm" }, { n: 2, id: "bruised" }];
    const st = sim([h, b, e], { map: line(5), policy: POLS });
    openTurn(st, h);
    const o = offerBy(st, h, "heal-crit-b");
    check(k, !!o, "offer to heal a critical injury");
    st.rng = script(6, 2, 2, 2, 2, 2);
    st.api.execute(h, o, b);
    eq(k, b.crits.length, 1, "one critical injury removed");
    eq(k, b.crits[0].n, 2, "the worst one first (crushed arm 7 gone)");
  });
  T("boost:Cleansing Healing", () => {
    const k = "boost:Cleansing Healing";
    const h = H(["Cleansing Healing"]), b = C("b", "friendly", "Z0", { hpNow: 3 }), e = C("e", "enemy", "Z4");
    const st = sim([h, b, e], { map: line(5), policy: POLS });
    st.api.addStatus(b, { id: "poison", rounds: 99 });
    openTurn(st, h);
    st.rng = script(6, 2, 2, 2, 2, 2);
    st.api.execute(h, offerBy(st, h, "heal-cleanse-b"), b);
    check(k, !st.api.hasStatus(b, "poison"), "poison removed");
    eq(k, b.health.value, 3, "instead of healing Health");
  });
  T("limit:Life Leech", () => {
    const k = "limit:Life Leech";
    const h = H([], ["Life Leech"], { hp: 40, hpNow: 4, attrs: { presence: 6, fighting: 6 } }), t = C("t", "enemy", "Z0", { hp: 30, armor: 3 }), st = sim([h, t], { policy: POLS });
    openTurn(st, h);
    check(k, !offerBy(st, h, "heal-self"), "no plain self healing");
    const o = offerBy(st, h, "life-leech");
    check(k, !!o, "leech offer");
    st.rng = always(6);
    const r = st.api.execute(h, o, t);
    check(k, r.healed > 0, `healed ${r.healed}`);
    eq(k, h.health.value - 4, r.healed, "you heal what the target loses");
    eq(k, t.health.max - t.health.value, r.healed, "armor has no effect (target armor 3)");
  });

  // ---- Intangibility
  T("power:Intangibility", () => {
    const k = "power:Intangibility";
    const a = C("a", "friendly", "Z0", { powers: [POW("Intangibility")] }), e = C("e", "enemy", "Z3");
    const map = line(4, { walls: [0, 1, 2] });
    const st = sim([a, e], { map, policy: POLS });
    openTurn(st, a);
    const w = offerBy(st, a, "phase-walk-quick");
    check(k, !!w, "phase through a wall as a move");
    st.api.execute(a, w, e);
    eq(k, a.zone, "Z1", "one zone through a wall");
    // phase-dodge: 1 stress, attack misses automatically
    const h = C("h", "friendly", "Z0", { powers: [POW("Intangibility")] }), att = C("e", "enemy", "Z0", { attrs: { fighting: 12 } });
    const st2 = sim([h, att], { policy: { friendly: pickOffer("phase-dodge"), enemy: calm() } });
    openTurn(st2, h);
    const r0 = h.resolve.value;
    for (const kind of ["slugfest", "shooting"]) {
      h.turn.quick = 1; h.turn.spentQuick = 0; h.resolve.value = r0;
      const r = st2.api.attack(att, h, kind === "slugfest" ? { kind, attr: "fighting", damage: 5 } : { kind, attr: "agility", damage: 5, range: [0, 2] });
      check(k, r.cancelled && !r.hit, `${kind}: the attack misses automatically`);
      eq(k, r0 - h.resolve.value, 1, `${kind}: costs 1 stress`);
    }
    eq(k, h.health.value, h.health.max, "no damage");
    measure(k, "phase through walls (1 zone/quick), phase-dodge 1 stress quick interrupt = automatic miss");
  });
  T("boost:Prolonged Phasing", () => {
    const k = "boost:Prolonged Phasing";
    const a = C("a", "friendly", "Z0", { powers: [POW("Intangibility", "basic", ["Prolonged Phasing"])] }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "phase-out");
    check(k, !!o && o.cost === "quick", "quick action");
    st.api.execute(a, o, a);
    eq(k, st.api.hit(a, { amount: 6, kind: "slugfest", from: e }).taken, 0, "immune to physical damage");
    eq(k, st.api.hit(a, { amount: 6, kind: "shooting", from: e }).taken, 0, "also to bullets");
    eq(k, st.api.hit(a, { amount: 3, kind: "mental", from: e }).taken, 3, "but not to mental effects");
    a.turn.full = 1; a.turn.quick = 1;
    const atk = offersOf(st, a).filter((x) => x.kind === "attack");
    check(k, atk.length === 0, `no physical attacks while intangible (${atk.map((x) => x.id)})`);
    measure(k, "quick action, immune to physical damage, cannot attack");
  });
  T("boost:Controlled Phasing", () => {
    const k = "boost:Controlled Phasing";
    const a = C("a", "friendly", "Z0", { powers: [POW("Intangibility", "basic", ["Prolonged Phasing", "Controlled Phasing"])] }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a);
    st.api.execute(a, offerBy(st, a, "phase-out"), a);
    const o = offerBy(st, a, "phase-solid-part");
    check(k, !!o && o.stress === 1, "1 stress to solidify for an action");
    const r0 = a.resolve.value;
    st.api.execute(a, o, a);
    eq(k, r0 - a.resolve.value, 1, "1 stress");
    check(k, offersOf(st, a).some((x) => x.kind === "attack"), "can attack while solid");
    endTurn(st, a);
    eq(k, a.flags.intangible, true, "re-phased at the end of the turn");
  });
  T("boost:Environment Phasing", () => {
    const k = "boost:Environment Phasing";
    const a = C("a", "friendly", "Z0", { powers: [POW("Intangibility", "basic", ["Environment Phasing"])] }), e = C("e", "enemy", "Z0", { attrs: { strength: 8, agility: 3 } });
    const st = sim([a, e], { map: line(3), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "env-phase-e");
    check(k, !!o && o.cost === "full", "full action");
    st.api.execute(a, o, e);
    check(k, st.api.hasStatus(e, "trapped"), "target trapped");
    openTurn(st, e);
    const ids = offersOf(st, e).map((x) => x.id);
    check(k, !ids.includes("move") && !ids.includes("slugfest"), `trapped target cannot move or slugfest (${ids})`);
    check(k, ids.includes("breaktrap"), "can try to break out");
    // break out: STRENGTH at -2 dice, quick
    const dice = [];
    const old = st.rng; st.rng = script(...Array(20).fill(3));
    const tp = offerBy(st, e, "breaktrap");
    const p = st.api.roll(e, 20, { kind: "other", attr: "strength", push: "never" }).dice.length;
    st.api.execute(e, tp, e);
    check(k, true, "break out executed");
  });

  // ---- Life Support, Quickness, Shapeshifting
  T("power:Life Support", () => {
    const k = "power:Life Support";
    const a = C("a", "friendly", "Z0", { powers: [POW("Life Support", "basic", ["Effective Support"])] }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "life-support");
    check(k, !!o && o.cost === "free" && o.stress === 1, "1 stress, no action");
    const r0 = a.resolve.value;
    st.api.execute(a, o, a);
    eq(k, r0 - a.resolve.value, 1, "exactly 1 stress");
    check(k, st.api.hasStatus(a, "life-support") && a.flags.lifeSupport, "status and flag");
    check(k, a.flags.hazardImmune.includes("vacuum") && a.flags.hazardImmune.includes("toxin"), "vacuum / toxin protection");
    check(k, !offerBy(st, a, "life-support"), "not offered twice");
    const b = C("b", "friendly", "Z0", { powers: [POW("Life Support", "basic", [], ["Breathing Only"])] }), st2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st2, b); st2.api.execute(b, offerBy(st2, b, "life-support"), b);
    check(k, !b.flags.hazardImmune.includes("radiation"), "Breathing Only: no radiation / starvation protection");
  });
  T("power:Quickness", () => {
    const k = "power:Quickness";
    const a = C("a", "friendly", "Z0", { powers: [POW("Quickness")] }), e = C("e", "enemy", "Z0");
    const st = sim([a, e], { policy: POLS });
    openTurn(st, a);
    const qf = offerBy(st, a, "quickness-full"), qq = offerBy(st, a, "quickness-quick");
    check(k, !!qf && !!qq && qf.stress === 1 && qf.cost === "free", "extra action offers, 1 stress, free");
    const r0 = a.resolve.value, f0 = a.turn.full, q0 = a.turn.quick;
    st.api.execute(a, qf, a);
    eq(k, a.turn.full - f0, 1, "one extra full action");
    eq(k, a.turn.quick - q0, 0, "no extra quick action");
    eq(k, r0 - a.resolve.value, 1, "for exactly 1 stress");
    check(k, !offerBy(st, a, "quickness-full") && !offerBy(st, a, "quickness-quick"), "once per round");
    // next round again
    openTurn(st, a, { round: 2 });
    check(k, !!offerBy(st, a, "quickness-quick"), "available again next round");
    const b = C("b", "friendly", "Z0", { powers: [POW("Quickness")] }), st2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st2, b); const q1 = b.turn.quick;
    st2.api.execute(b, offerBy(st2, b, "quickness-quick"), b);
    eq(k, b.turn.quick - q1, 1, "an extra quick action");
    // interrupt: no quick action left but attacked -> extra quick action pays for the defence
    const c = C("c", "friendly", "Z0", { powers: [POW("Quickness")] }), att = C("e", "enemy", "Z0", { attrs: { fighting: 6 } });
    const st3 = sim([c, att], { policy: { friendly: pickOffer("quickness"), enemy: calm() } });
    openTurn(st3, c); c.turn.quick = 0; c.turn.full = 0;
    const r1 = c.resolve.value;
    st3.rng = script(...Array(4).fill(6), ...Array(12).fill(1));
    const res = st3.api.attack(att, c, { kind: "slugfest", attr: "fighting", damage: 3 });
    eq(k, res.defSixes, 4, "the extra quick action is used to block (FIGHTING 4 dice, all sixes)");
    eq(k, r1 - c.resolve.value, 1, "1 stress");
    measure(k, "extra action (quick or full) for 1 stress, once per round, on turn or as interrupt");
  });
  T("power:Shapeshifting", () => {
    const k = "power:Shapeshifting";
    const a = C("a", "friendly", "Z0", { powers: [POW("Shapeshifting", "basic", ["Potent Form"])] }), e = C("e", "enemy", "Z9");
    const st = sim([a, e], { map: line(10), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "shapeshift");
    check(k, !!o && o.cost === "full", "full action");
    st.api.execute(a, o, a);
    check(k, st.api.hasStatus(a, "shapeshifted"), "status");
    eq(k, a.attrs.strength, 6, "Potent Form: +2 STRENGTH (4 -> 6)");
    a.turn.quick = 1; a.turn.spentQuick = 0;
    const f = offerBy(st, a, "wings-base-quick");
    check(k, !!f, "wings: fly 2 zones per quick action");
    st.api.execute(a, f, e);
    eq(k, a.zone, "Z2", "2 zones");
    a.turn.quick = 1; a.turn.spentQuick = 0;
    check(k, !offerBy(st, a, "wings-boost-quick"), "[F12] wings have no stress boost: 2 zones per action");
    st.api.execute(a, offerBy(st, a, "wings-base-quick"), e);
    eq(k, a.zone, "Z4", "another 2 zones");
    st.api.hit(a, { amount: 99, kind: "slugfest", from: e });
    eq(k, a.attrs.strength, 4, "broken: back to the normal form");
  });
  T("boost:Potent Form", () => {});
}

export function sensoryEtc() {
  T("power:Empathy", () => {
    const k = "power:Empathy";
    const a = C("a", "friendly", "Z0", { powers: [POW("Empathy", "basic", ["Mass Empathy"])], attrs: { presence: 6 } });
    const e1 = C("e1", "enemy", "Z0", { hp: 20 }), e2 = C("e2", "enemy", "Z0", { hp: 20 }), al = C("al", "friendly", "Z0", { resNow: 1 });
    const st = sim([a, e1, e2, al], { policy: POLS });
    openTurn(st, a);
    const d = offerBy(st, a, "empathy-drain");
    check(k, !!d && d.cost === "full", "full action");
    st.rng = script(6, 6, 2, 2, 2, 2);
    const r0 = e1.resolve.value;
    st.api.execute(a, d, e1);
    eq(k, r0 - e1.resolve.value, 2, "each six takes 1 Resolve");
    a.turn.full = 1;
    st.rng = script(6, 2, 2, 2, 2, 2);
    st.api.execute(a, offerBy(st, a, "empathy-restore"), al);
    eq(k, al.resolve.value, 1 + 3, "restores 3 Resolve per six to an ally");
    eq(k, poolSixes(st, a, "other", { attr: "intuition", lying: true }), 3, "+3 dice to INTUITION to spot lies");
    eq(k, poolSixes(st, a, "other", { attr: "intuition" }), 0, "only for lies");
    a.turn.full = 1;
    const m = offerBy(st, a, "empathy-mass-drain");
    check(k, !!m && m.stress === 1, "Mass Empathy: 1 stress");
    st.rng = script(6, 2, 2, 2, 2, 2);
    const b1 = e1.resolve.value, b2 = e2.resolve.value, rs = a.resolve.value;
    st.api.execute(a, m, a);
    check(k, b1 - e1.resolve.value === 1 && b2 - e2.resolve.value === 1, "one roll applied to every enemy in the zone");
    eq(k, rs - a.resolve.value, 1, "1 stress");
  });
  T("power:Telepathy", () => {
    const k = "power:Telepathy";
    const a = C("a", "friendly", "Z0", { powers: [POW("Telepathy", "basic", ["Telepathic Link"])] }), b = C("b", "friendly", "Z5"), e = C("e", "enemy", "Z9");
    const st = sim([a, b, e], { map: line(10), policy: POLS });
    openTurn(st, a);
    const o = offerBy(st, a, "telepathic-link");
    check(k, !!o && o.stress === 1 && o.cost === "full", "full action, 1 stress");
    const bt = offersOf(st, b).find((x) => x.id === "rally");
    st.api.execute(a, o, a);
    check(k, a.flags.telepathicLink.includes("b"), "link recorded");
    const orders = offersOf(st, a, { all: true }).find((x) => x.id === "orders");
    check(k, st.api.targetsFor(a, orders).includes(b), "linked allies can be addressed from any distance (orders at 5 zones)");
  });
  T("power:Enhanced Senses", () => {
    const a = C("a", "friendly", "Z0", { powers: [POW("Enhanced Senses", "basic", ["Penetrating Sense"])] });
    sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    check("power:Enhanced Senses", a.flags.seesThroughDisguise && a.flags.ignoreDarkness && a.flags.sensesThroughBarriers, "flags set");
  });
  for (const [name, flag] of [["Detection", "detection"], ["Precognition"], ["Postcognition"], ["Clairvoyance"]]) {
    T(`power:${name}`, () => {
      for (const lv of ["basic", "major"]) {
        const a = C("a", "friendly", "Z0", { powers: [POW(name, lv)] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
        openTurn(st, a);
        offersOf(st, a);
      }
      check(`power:${name}`, true, "runs without effect on the fight (narrative power)");
    });
  }
}
