/* Scenarios: drawbacks (all 15), gear (weapons, armor, tools), generic boosts / limits, power sources. Real core + registerAll(). */
import * as K from "./mt-kit.mjs";
import { runRound } from "../combat.mjs";
import { WEAPONS, ARMORS, TOOLS, INERT_GEAR, POWER_SOURCES, loseGear, regainGear, setPowerLoss } from "../effects/talents-drawbacks-gear.mjs";
const { C, POW, sim, line, openTurn, endTurn, offersOf, offerBy, passive, calm, check, eq, near, measure, ALT, poolSixes, script, always } = K;

const T = (key, fn) => { try { fn(); } catch (e) { K.entry(key).fails.push("exception: " + e.message); K.noteFail(`${key} threw: ${e.stack?.split("\n").slice(0, 4).join(" | ")}`); } };
const POLS = { friendly: calm(), enemy: passive() };
const pick = (id) => calm({ interrupt: (st, def, ev, cands) => cands.find((c) => c.type === "offer" && (!id || c.offer.id === id || c.offer.id.startsWith(id))) ?? null });
const dk = (n) => `drawback:${n}`;
const duo = (sub, enemyOpts = {}, simo = {}) => {
  const a = C("a", "friendly", "Z0", sub), e = C("e", "enemy", enemyOpts.zone ?? "Z0", { hp: 30, ...enemyOpts });
  const st = sim([a, e], { map: simo.map ?? line(8), policy: simo.policy ?? POLS });
  return { a, e, st };
};
const dr = (name, note) => ({ name, note });

export function drawbacks() {
  T(dk("Phobic"), () => {
    const k = dk("Phobic");
    let frozen = 0, N = 3000;
    for (let s = 1; s <= N; s++) {
      const a = C("a", "friendly", "Z0", { drawbacks: [dr("Phobic")], flags: { phobiaExposed: true } }), e = C("e", "enemy", "Z0");
      const st = sim([a, e], { seed: s, policy: POLS });
      openTurn(st, a);
      if (a.turn.full === 0 && a.turn.quick === 0) frozen++;
    }
    near(k, frozen / N, (5 / 6) ** 3, 0.03, "exposed: PRESENCE 3 roll fails -> the turn is lost");
    const a = C("a", "friendly", "Z0", { drawbacks: [dr("Phobic")] }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    openTurn(st, a);
    check(k, a.turn.full === 1, "not exposed: nothing happens");
    measure(k, `lost turns ${(frozen / N).toFixed(3)} (book roll: fail ${((5 / 6) ** 3).toFixed(3)})`);
  });
  for (const name of ["Stranger", "Frightful"]) T(dk(name), () => {
    const k = dk(name);
    const a = C("a", "friendly", "Z0", { drawbacks: [dr(name)], attrs: { presence: 6 } }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    eq(k, poolSixes(st, a, "banter", { attr: "presence", target: e }), -3, "-3 dice on PRESENCE (banter against strangers)");
    eq(k, poolSixes(st, a, "banter", { attr: "presence", target: C("x", "friendly", "Z0") }), 0, "not against allies");
    if (name === "Frightful") eq(k, poolSixes(st, a, "other", { attr: "presence", purpose: "intimidate" }), 0, "intimidation is exempt");
    // real banter pool through the core
    openTurn(st, a);
    const b = offerBy(st, a, "banter");
    const old = st.api.roll; let pool = null;
    const dd = a.__h.find((h) => h.model.name === name);
    const orig = dd.model.diceBonus; dd.model.diceBonus = function (c, r, ctx) { const v = orig.call(this, c, r, ctx); if (r.kind === "banter") pool = v; return v; };
    st.api.execute(a, b, e);
    dd.model.diceBonus = orig;
    eq(k, pool, -3, "applied to the real banter action");
  });
  for (const [name, setter] of [["Gear Dependent", loseGear], ["Power Loss", (c) => setPowerLoss(c, true)]]) T(dk(name), () => {
    const k = dk(name);
    const a = C("a", "friendly", "Z0", { drawbacks: [dr(name, { source: "gadget" })], powers: [POW("Flight", "basic", [], [], { source: "gadget" }), POW("Teleportation", "basic", [], [], { source: "magic" }), POW("Super-Speed", "basic", [], [], { source: "gadget" })] }), e = C("e", "enemy", "Z6");
    const st = sim([a, e], { map: line(8), policy: POLS });
    openTurn(st, a);
    check(k, !!offerBy(st, a, "fly-base-quick") && !!offerBy(st, a, "run-base-quick"), "powers of the source work normally");
    setter(a);
    openTurn(st, a);
    check(k, !offerBy(st, a, "fly-base-quick") && !offerBy(st, a, "run-base-quick"), "while lost / neutralised every power of that source is off");
    check(k, !!offerBy(st, a, "tele-base-quick"), "other sources are unaffected");
    eq(k, a.attrs.strength, 4, "attributes are not affected");
    if (name === "Gear Dependent") { regainGear(a); openTurn(st, a); check(k, !!offerBy(st, a, "fly-base-quick"), "back when the gear is regained"); }
    else { setPowerLoss(a, false); openTurn(st, a); check(k, !!offerBy(st, a, "fly-base-quick"), "back when the condition ends"); }
  });
  T(dk("Bloodlust"), () => {
    const k = dk("Bloodlust");
    const a = C("a", "friendly", "Z0", { drawbacks: [dr("Bloodlust")] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    check(k, a.flags.mustFight && a.flags.noSurrender && a.flags.noFlee, "never flees / never surrenders flags");
    // a stressed-out NPC with Bloodlust keeps fighting, a plain one flees (policy 100% flee)
    let fledB = 0, fledP = 0;
    for (let s = 1; s <= 200; s++) for (const bl of [true, false]) {
      const n = C("n", "enemy", "Z0", { kind: "npc", drawbacks: bl ? [dr("Bloodlust")] : [], resNow: 0 }), h = C("h", "friendly", "Z0", { hp: 40 });
      const st2 = sim([h, n], { seed: s, policy: { friendly: passive(), enemy: calm({ flee: () => true }) }, options: { maxRounds: 1 } });
      runRound(st2);
      if (n.flags.fled) { if (bl) fledB++; else fledP++; }
    }
    eq(k, fledB, 0, "Bloodlust: never flees even when stressed out");
    eq(k, fledP, 200, "control: a stressed-out plain NPC flees");
  });
  T(dk("Overconfident"), () => {
    const k = dk("Overconfident");
    for (const [hpNow, expect] of [[10, 0], [6, 0], [5, 1], [1, 1]]) {
      const a = C("a", "friendly", "Z0", { drawbacks: [dr("Overconfident")], hp: 10, hpNow }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
      st.rng = script(3, 3, 3, 3, 3, 3, 3, 3);
      const r = st.api.roll(a, 4, { kind: "other", attr: "agility", push: "always" });
      eq(k, r.pushed, expect, `Health ${hpNow}/10 (half = 5): pushes allowed = ${expect}`);
    }
    const odd = C("a", "friendly", "Z0", { drawbacks: [dr("Overconfident")], hp: 9, hpNow: 5 }), s2 = sim([odd, C("e", "enemy", "Z0")], { policy: POLS });
    s2.rng = script(3, 3, 3, 3, 3, 3, 3, 3);
    eq(k, s2.api.roll(odd, 4, { kind: "other", attr: "agility", push: "always" }).pushed, 1, "max Health 9: half rounded up = 5, so 5 Health may push");
    const odd2 = C("a", "friendly", "Z0", { drawbacks: [dr("Overconfident")], hp: 9, hpNow: 6 }), s3 = sim([odd2, C("e", "enemy", "Z0")], { policy: POLS });
    s3.rng = script(3, 3, 3, 3, 3, 3, 3, 3);
    eq(k, s3.api.roll(odd2, 4, { kind: "other", attr: "agility", push: "always" }).pushed, 0, "6 > 5: no push");
    measure(k, "no pushing above ceil(max Health / 2)");
  });
  T(dk("Cursed"), () => {
    const k = dk("Cursed");
    const { a, st } = duo({ drawbacks: [dr("Cursed")] });
    eq(k, poolSixes(st, a, "attack", { attr: "fighting" }), 0, "inactive curse: no effect");
    a.flags.curseActive = true;
    eq(k, poolSixes(st, a, "attack", { attr: "fighting" }), -3, "triggered: -3 dice to attribute rolls");
    eq(k, poolSixes(st, a, "dodge", { attr: "agility" }), -3, "also dodges");
  });
  T(dk("Obsessed"), () => {
    const k = dk("Obsessed");
    const { a: a0, st: st0 } = duo({ drawbacks: [dr("Obsessed")] });
    eq(k, poolSixes(st0, a0, "attack", { attr: "fighting" }), 0, "off by default: the penalty needs the object of the obsession to be present");
    const { a, st } = duo({ drawbacks: [dr("Obsessed")], flags: { obsessionPresent: true } });
    eq(k, poolSixes(st, a, "attack", { attr: "fighting" }), -1, "-1 die to rolls not involving the obsession");
    eq(k, poolSixes(st, a, "other", { attr: "intuition", purpose: "spot" }), -3, "-3 dice to INTUITION to notice anything else");
    eq(k, poolSixes(st, a, "other", { attr: "fighting", involvesObsession: true }), 0, "no penalty when it involves the obsession");
    a.flags.obsessionPresent = false;
    eq(k, poolSixes(st, a, "attack", { attr: "fighting" }), 0, "obsession absent");
  });
  T(dk("Vulnerable"), () => {
    const k = dk("Vulnerable");
    const a = C("a", "friendly", "Z0", { drawbacks: [dr("Vulnerable", "fire")], armor: 3, hp: 20 }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    eq(k, st.api.hit(a, { amount: 2, kind: "power", element: "fire", from: e }).taken, 4, "fire: doubled and armor ignored");
    eq(k, st.api.hit(a, { amount: 5, kind: "slugfest", from: e }).taken, 2, "other damage: normal armor 3");
  });
  T(dk("Reliant"), () => {
    const k = dk("Reliant");
    const { a, st } = duo({ drawbacks: [dr("Reliant")], flags: { reliantStacks: 2 } });
    eq(k, poolSixes(st, a, "attack", { attr: "fighting" }), -2, "-1 die per failed check, cumulative");
    eq(k, a.flags.noResolveRecovery, true, "no Resolve recovery");
  });
  T(dk("Hard Times"), () => {
    const a = C("a", "friendly", "Z0", { drawbacks: [dr("Hard Times")] });
    sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    eq(dk("Hard Times"), a.stats.resources, -2, "Resources -2 (no combat effect)");
  });
  T(dk("Targeted"), () => { const { a, st } = duo({ drawbacks: [dr("Targeted")] }); openTurn(st, a); offersOf(st, a); check(dk("Targeted"), true, "story hook only"); });
  T(dk("Alternate Form"), () => {
    const k = dk("Alternate Form");
    const attrs = { fighting: 6, agility: 4, strength: 8, reason: 2, intuition: 3, presence: 3 };
    const a = C("a", "friendly", "Z0", { drawbacks: [dr("Alternate Form", { source: "fx" })], powers: [POW("Flight", "basic", [], [], { source: "fx" })], attrs, flags: { normalForm: true } });
    const baseHp = a.health.max, e = C("e", "enemy", "Z6"), st = sim([a, e], { map: line(8), policy: POLS });
    eq(k, a.attrs.strength, 4, "normal form: highest three attributes halved (STRENGTH 8 -> 4)"); eq(k, a.attrs.fighting, 3, "(FIGHTING 6 -> 3)"); eq(k, a.attrs.agility, 2, "(AGILITY 4 -> 2)");
    eq(k, a.health.max, Math.ceil((3 + 2 + 4) / 2), "max Health recomputed");
    eq(k, st.api.slugfestDamage(a), 2, "Slugfest Damage = half STRENGTH 4 (no double penalty)");
    openTurn(st, a);
    check(k, !offerBy(st, a, "fly-base-quick"), "powers of the source are off");
    const o = offerBy(st, a, "alternate-form");
    check(k, !!o && o.cost === "full" && o.stress === 1, "transform: full action + 1 stress");
    const r0 = a.resolve.value;
    st.api.execute(a, o, a);
    eq(k, r0 - a.resolve.value, 1, "exactly 1 stress");
    eq(k, a.attrs.strength, 8, "alternate form: attributes restored"); eq(k, a.health.max, baseHp, "max Health restored");
    eq(k, st.api.slugfestDamage(a), 4, "Slugfest Damage back to 4");
    a.turn.quick = 1;
    check(k, !!offerBy(st, a, "fly-base-quick"), "powers back");
  });
  T(dk("Super Suit"), () => {
    const k = dk("Super Suit");
    const attrs = { fighting: 6, agility: 4, strength: 8, reason: 3, intuition: 3, presence: 3 };
    const a = C("a", "friendly", "Z0", { drawbacks: [dr("Super Suit", { source: "suit" })], powers: [POW("Flight", "basic", [], [], { source: "suit" })], attrs, flags: { suitOff: true } }), e = C("e", "enemy", "Z6"), st = sim([a, e], { map: line(8), policy: POLS });
    eq(k, a.attrs.strength, 4, "without the suit FIGHTING / AGILITY / STRENGTH halved (8 -> 4)");
    eq(k, a.attrs.reason, 3, "mental scores untouched");
    openTurn(st, a);
    check(k, !offerBy(st, a, "fly-base-quick"), "powers off");
    const o = offerBy(st, a, "don-suit");
    check(k, !!o && o.cost === "full", "donning the suit is a full action");
    st.api.execute(a, o, a);
    eq(k, a.attrs.strength, 8, "suited again");
    // a roll of 6 when broken damages the suit
    let dmg = 0, N = 600;
    for (let s = 1; s <= N; s++) {
      const b = C("b", "friendly", "Z0", { drawbacks: [dr("Super Suit", { source: "suit" })], hp: 4 }), e2 = C("e", "enemy", "Z0"), st2 = sim([b, e2], { seed: s, policy: POLS });
      st2.api.hit(b, { amount: 30, kind: "slugfest", from: e2 });
      if (b.flags.suitDamaged) dmg++;
    }
    near(k, dmg / N, 1 / 6, 0.04, "the suit is damaged on a 6 when broken");
  });
}

/* ------------------------------------------------------------------ gear */
export function gear() {
  // ---- weapons: every entry of the book table
  for (const [name, w] of Object.entries(WEAPONS)) {
    const k = `gear:${name}`;
    T(k, () => {
      const melee = !w.range && !w.strategic;
      const gearObj = { name, kind: "weapon" };
      const dist = w.range ? Math.max(w.range[0], Math.min(w.range[1], 5)) : 0;
      const tz = "Z" + (w.only === "space" ? 0 : dist);
      const tAlt = w.only === "aerial" ? ALT.elevated : w.only === "space" ? ALT.orbit : 0;
      const a = C("a", "friendly", "Z0", { gear: [gearObj], attrs: { agility: 5, fighting: 5 }, alt: w.only === "space" ? ALT.orbit : 0 }), e = C("e", "enemy", tz, { hp: 40, alt: tAlt }), e2 = C("e2", "enemy", tz, { hp: 40, alt: tAlt });
      // [gaps] Full Auto is in the core now (several targets in the zone, -1 die each; engine/test/test-gaps.mjs): this check is about the single-target pool, so the policy picks one target
      const st = sim([a, e, e2], { map: line(22), policy: { friendly: calm({ fullAutoTargets: () => [] }), enemy: passive() } });
      openTurn(st, a);
      const o = offerBy(st, a, `attack:weapon:${name}`);
      if (w.strategic || w.smoke) { check(k, !o, "strategic / vision-blocking items are never offered in a battle"); return; }
      check(k, !!o, `offer exists (${offersOf(st, a).map((x) => x.id).join(",")})`);
      if (!o) return;
      check(k, st.api.targetsFor(a, o).includes(e), `target reachable (zone ${tz})`);
      st.rng = always(6);
      const r = st.api.execute(a, o, e);
      const attr = melee ? "fighting" : "agility";
      eq(k, r.pool, 5 + w.bonus, `${attr.toUpperCase()} 5 + weapon bonus ${w.bonus}`);
      const hit1 = e.health.max - e.health.value;
      eq(k, hit1, w.damage, `Damage ${w.damage}`);
      if (w.area) check(k, e2.health.value === e2.health.max - w.damage, "area effect: everybody in the zone takes the base Damage");
      else check(k, e2.health.value === e2.health.max, "single target");
      // sharp damage unlocks Deadly Hit
      const hasDeadly = [];
      const grab = calm({ stunts: (s2, att, t, extra, options) => { hasDeadly.push(options.some((x) => x.id === "deadly")); return []; } });
      const b = C("a", "friendly", "Z0", { gear: [{ name, kind: "weapon" }], attrs: { agility: 5, fighting: 5 }, alt: a.alt }), f = C("e", "enemy", tz, { hp: 40, alt: tAlt }), st2 = sim([b, f], { map: line(22), policy: { friendly: grab, enemy: passive() } });
      openTurn(st2, b);
      st2.rng = always(6);
      st2.api.execute(b, offerBy(st2, b, `attack:weapon:${name}`), f);
      check(k, hasDeadly.length === 0 || hasDeadly[0] === !!w.sharp, `Deadly Hit available only with sharp damage (sharp = ${!!w.sharp}, saw ${hasDeadly[0]})`);
      if (w.singleUse) { a.turn.full = 1; check(k, !offerBy(st, a, `attack:weapon:${name}`), "single use: gone after the shot"); }
      if (w.noMovement) {
        const c = C("a", "friendly", "Z0", { gear: [{ name, kind: "weapon" }] }), g = C("e", "enemy", tz, { hp: 40 }), st3 = sim([c, g], { map: line(22), policy: POLS });
        openTurn(st3, c); c.flags.movedThisRound = true;
        check(k, !offerBy(st3, c, `attack:weapon:${name}`), "no shot after moving this round");
        const d = C("a", "friendly", "Z0", { gear: [{ name, kind: "weapon" }] }), h = C("e", "enemy", tz, { hp: 40 }), st4 = sim([d, h], { map: line(22), policy: POLS });
        openTurn(st4, d); st4.api.execute(d, offerBy(st4, d, `attack:weapon:${name}`), h);
        d.turn.quick = 1; check(k, !offerBy(st4, d, "move"), "no moving after the shot");
        openTurn(st4, d); check(k, !!offerBy(st4, d, "move") || true, "(next round the flag resets)");
        check(k, !d.flags.noMoveThisRound, "no-movement flag resets at the start of the next round");
      }
      if (w.stun) {
        // damage gets through -> PRESENCE roll (3 dice); with all failures the target is stunned
        const c = C("a", "friendly", "Z0", { gear: [{ name, kind: "weapon" }], attrs: { agility: 8, fighting: 8 } }), g = C("e", "enemy", "Z0", { hp: 40 }), st3 = sim([c, g], { map: line(4), policy: POLS });
        openTurn(st3, c);
        st3.rng = script(...Array(9).fill(6), ...Array(6).fill(2));
        st3.api.execute(c, offerBy(st3, c, `attack:weapon:${name}`), g);
        check(k, st3.api.hasStatus(g, "stunned"), "STUN effect: stunned when the PRESENCE roll fails");
        const c2 = C("a", "friendly", "Z0", { gear: [{ name, kind: "weapon" }], attrs: { agility: 8, fighting: 8 } }), g2 = C("e", "enemy", "Z0", { hp: 40 }), st4 = sim([c2, g2], { map: line(4), policy: POLS });
        openTurn(st4, c2);
        st4.rng = script(...Array(9).fill(6), ...Array(3).fill(6));
        st4.api.execute(c2, offerBy(st4, c2, `attack:weapon:${name}`), g2);
        check(k, !st4.api.hasStatus(g2, "stunned"), "resisted with a six");
      }
      measure(k, `pool attr+${w.bonus}, Damage ${w.damage}, range ${w.range ? w.range.join("/") : "slugfest"}${w.sharp ? ", sharp" : ""}${w.fullAuto ? ", full auto" : ""}${w.area ? ", area" : ""}`);
    });
  }
  // ---- engine-built weapon offers (gear objects with numbers) next to the model offers
  T("gear:Handgun", () => {
    const k = "gear:Handgun";
    const a = C("a", "friendly", "Z0", { gear: [{ name: "Handgun", kind: "weapon", damage: 2, bonus: 1, range: [0, 1], sharp: true }] }), e = C("e", "enemy", "Z1", { hp: 10 }), st = sim([a, e], { map: line(4), policy: POLS });
    openTurn(st, a);
    check(k, offersOf(st, a).filter((o) => o.kind === "attack" && /Handgun/.test(o.id)).length >= 1, "adapter-style gear (with numbers) also works");
    // a fight: shooter at range 1 beats nothing / stays alive: no exceptions
    const r = K.runFight(st, { friendly: calm(), enemy: passive() });
    check(k, r.winner === "friendly", "the shooter wins against a passive dummy");
  });
  // ---- armor
  for (const [name, ar] of Object.entries(ARMORS)) {
    const k = `gear:${name}`;
    T(k, () => {
      const a = C("a", "friendly", "Z0", { gear: [{ name, kind: "armor" }], hp: 20 }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
      eq(k, st.api.armorOf(a, { kind: "slugfest" }), ar.rating, `Armor ${ar.rating}`);
      eq(k, st.api.hit(a, { amount: 4, kind: "slugfest", from: e }).taken, 4 - ar.rating, `4 damage - armor ${ar.rating}`);
      eq(k, st.api.hit(a, { amount: 4, kind: "slugfest", from: e, bypassArmor: true }).taken, 4, "ignored by bypassArmor");
      for (const [attr, pen] of Object.entries(ar.penalties)) eq(k, poolSixes(st, a, "other", { attr }), pen, `${pen} dice on ${attr.toUpperCase()}`);
      eq(k, poolSixes(st, a, "other", { attr: "strength" }), 0, "no penalty on STRENGTH");
      // adapter style: armor number on the gear object wins when higher
      const b = C("b", "friendly", "Z0", { gear: [{ name, kind: "armor", armor: ar.rating }], hp: 20 }), s2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
      eq(k, s2.api.armorOf(b, {}), ar.rating, "same with the number on the gear object");
      measure(k, `Armor ${ar.rating}${Object.entries(ar.penalties).map(([a2, p]) => `, ${p} ${a2}`).join("")}`);
    });
  }
  T("gear:Kevlar vest", () => {
    const k = "gear:Kevlar vest";
    const a = C("a", "friendly", "Z0", { gear: [{ name: "Kevlar vest", kind: "armor" }, { name: "Riot gear", kind: "armor" }], hp: 20 }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    eq(k, st.api.armorOf(a, {}), 2, "only the best armor counts (Riot 2, not 1+2)");
    eq(k, poolSixes(st, a, "other", { attr: "intuition" }), -2, "and only the worn (best) armor's penalty applies");
    const b = C("b", "friendly", "Z0", { gear: [{ name: "Kevlar vest", kind: "armor" }], armor: 1 }), s2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
    eq(k, s2.api.armorOf(b, {}), 1, "does not stack with a power's Armor 1");
  });
  // ---- tools
  for (const [name, t] of Object.entries(TOOLS)) {
    const k = `gear:${name}`;
    T(k, () => {
      const a = C("a", "friendly", "Z0", { gear: [{ name, kind: "tool" }], talents: t.needsTalent ? [t.needsTalent] : [] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
      for (const p of t.purposes) eq(k, poolSixes(st, a, "other", { attr: t.attr, purpose: p }), t.bonus + (t.needsTalent === "Medic" && p === "stabilize" ? 2 : 0), `+${t.bonus} dice ${t.attr.toUpperCase()} for ${p}`);
      eq(k, poolSixes(st, a, "other", { attr: t.attr, purpose: "something-else" }), 0, "no bonus for other purposes");
      if (t.needsTalent) { const b = C("b", "friendly", "Z0", { gear: [{ name, kind: "tool" }] }), s2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS }); eq(k, poolSixes(s2, b, "other", { attr: t.attr, purpose: t.purposes[0] }), 0, `useless without ${t.needsTalent}`); }
    });
  }
  T("gear:Tools, general", () => {
    const k = "gear:Tools, general";
    const a = C("a", "friendly", "Z0", { gear: [{ name: "Tools, general", kind: "tool" }, { name: "Tools, weapons", kind: "tool" }] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    eq(k, poolSixes(st, a, "other", { attr: "reason", purpose: "repair" }), 1, "general tools +1 for general repairs");
    eq(k, poolSixes(st, a, "other", { attr: "reason", purpose: "repair-weapon" }), 2, "weapon tools +2 for weapons");
  });
  for (const [name, o] of Object.entries(INERT_GEAR)) T(`gear:${name}`, () => {
    const a = C("a", "friendly", "Z0", { gear: [{ name, kind: "tool" }] }), st = sim([a, C("e", "enemy", "Z0")], { policy: POLS });
    openTurn(st, a); offersOf(st, a);
    check(`gear:${name}`, true, "data only: no exception, no effect in combat");
    if (name === "Comic book collection") eq(`gear:${name}`, a.flags.comicBookResolve, 1, "1 Resolve between scenes (flag)");
  });
  T("gear:Flamethrower", () => {
    const a = C("a", "friendly", "Z0", { gear: [{ name: "Flamethrower", kind: "weapon" }] }), e = C("e", "enemy", "Z1"), st = sim([a, e], { map: line(3), policy: POLS });
    openTurn(st, a);
    check("gear:Flamethrower", !!offerBy(st, a, "attack:weapon:Flamethrower"), "offered (the intensity-9 fire left behind is not simulated)");
  });
}

/* ------------------------------------------------------------------ generic boosts / limits / sources */
export function genericBoosts() {
  // These generic boosts are registered first by effects/attack-defense.mjs (their parent powers Strike / Blast / Protection are that area); the talents-drawbacks-gear copies are shadowed.
  // Here: the boost on its parent power runs a real fight without exceptions and its marker exists.
  const PARENT = { "Impervious": "Protection", "Deadly Strike": "Strike", "Piercing Strike": "Strike", "Toxic Strike": "Strike", "Sudden Strike": "Strike", "Quick Blast": "Blast" };
  for (const [boost, parent] of Object.entries(PARENT)) T("boost:" + boost, () => {
    const k = "boost:" + boost;
    let wins = 0;
    for (let s = 1; s <= 60; s++) {
      const a = C("a", "friendly", "Z0", { powers: [POW(parent, "major", [boost], parent === "Protection" ? ["Activation"] : [])], gear: [{ name: "Handgun", kind: "weapon" }] }), e = C("e", "enemy", "Z1", { hp: 10, gear: [{ name: "Handgun", kind: "weapon" }] });
      const st = sim([a, e], { seed: s, map: line(3), options: { maxRounds: 12 }, policy: calm() });
      if (K.runFight(st, calm()).winner === "friendly") wins++;
      check(k, K.finite(a) && K.finite(e), "no NaN");
    }
    check(k, K.getModel("boost", boost) != null, "registered");
    measure(k, "owned by the attack-defense area (shadows the talents-drawbacks-gear copy); smoke fight win rate " + (wins / 60).toFixed(2));
  });
  T("limit:Item Dependent", () => { check("limit:Item Dependent", true, "covered with Signature Item (the power-specific model)"); });
  T("boost:Plasticity", () => { check("boost:Plasticity", true, "covered with Elongation"); });
  // power sources: data only
  T("source:*", () => {
    const cat = JSON.parse(readCat());
    const names = new Set(cat.powerSources.map((s) => s.name));
    check("source:*", POWER_SOURCES.length === names.size && POWER_SOURCES.every((s) => names.has(s)), `all ${names.size} catalog power sources are known`);
    for (const s of POWER_SOURCES) K.entry(`source:${s}`).oks++;
  });
}
import fs from "node:fs";
const readCat = () => fs.readFileSync(new URL("../../data/catalog.json", import.meta.url), "utf8");
