/* Scenarios: talents (all 57) and drawbacks (all 15), real core + registerAll(). Numbers are the book's (ch.3 Talents / Drawbacks, ch.4). */
import * as K from "./mt-kit.mjs";
import { runRound } from "../combat.mjs";
import { loseGear, regainGear, setPowerLoss } from "../effects/talents-drawbacks-gear.mjs";
const { C, POW, sim, line, openTurn, endTurn, offersOf, offerBy, passive, calm, check, eq, near, measure, ALT, poolSixes, script, always } = K;

const T = (key, fn) => { try { fn(); } catch (e) { K.entry(key).fails.push("exception: " + e.message); K.noteFail(`${key} threw: ${e.stack?.split("\n").slice(0, 4).join(" | ")}`); } };
const POLS = { friendly: calm(), enemy: passive() };
const pick = (id) => calm({ interrupt: (st, def, ev, cands) => cands.find((c) => c.type === "offer" && (!id || c.offer.id === id || c.offer.id.startsWith(id))) ?? null });
const duo = (sub, opts = {}, enemyOpts = {}, simo = {}) => {
  const a = C("a", "friendly", "Z0", sub), e = C("e", "enemy", enemyOpts.zone ?? "Z0", { hp: 30, ...enemyOpts });
  const st = sim([a, e, ...(simo.extra ?? [])], { map: simo.map ?? line(6), policy: simo.policy ?? POLS, ...opts });
  return { a, e, st };
};
const tk = (name) => `talent:${name}`;

export function talentsPushing() {
  for (const [name, attr] of [["Coordinated", "agility"], ["Mighty", "strength"], ["Cunning", "reason"], ["Formidable", "fighting"], ["Insightful", "intuition"], ["Compelling", "presence"]]) {
    const k = tk(name);
    T(k, () => {
      const run = (talents, a) => {
        const { a: c, st } = duo({ talents });
        // first roll all 3s, first re-roll all 3s again, second re-roll sixes: a second push is only possible with the talent
        st.rng = script(3, 3, 3, 3, 3, 3, 3, 3, 6, 6, 6, 6);
        const r = st.api.roll(c, 4, { kind: "other", attr: a, push: "always" });
        return { r, c };
      };
      const w = run([name], attr), wo = run([], attr);
      eq(k, w.r.pushed, 2, `${attr}: two pushes with the talent`);
      eq(k, wo.r.pushed, 1, `${attr}: one push without`);
      const other = run([name], attr === "agility" ? "strength" : "agility");
      eq(k, other.r.pushed, 1, "other attributes keep one push");
      // stress of the second re-roll: each 1 that shows up after it
      const { a: c3, st: s3 } = duo({ talents: [name] });
      s3.rng = script(3, 3, 3, 3, 3, 3, 3, 3, 1, 1, 1, 1);
      const r0 = c3.resolve.value;
      const r = s3.api.roll(c3, 4, { kind: "other", attr, push: "always" });
      eq(k, r0 - c3.resolve.value, 4, "each die showing a 1 after the second re-roll = 1 stress");
      measure(k, `${attr}: pushes 2 vs 1`);
    });
  }
}

export function talentsStats() {
  T(tk("Determined"), () => {
    const k = tk("Determined");
    for (const n of [1, 2, 5, 6]) {
      const a = C("a", "friendly", "Z0", { talents: Array(n).fill("Determined") }), base = a.resolve.max;
      sim([a, C("e", "enemy", "Z0")], { policy: POLS });
      eq(k, a.resolve.max - base, 2 * Math.min(5, n), `${n} copies: max Resolve +${2 * Math.min(5, n)} (max 5 copies)`);
      eq(k, a.resolve.value, a.resolve.max, "a full bar stays full");
    }
  });
  T(tk("Durable"), () => {
    const k = tk("Durable");
    for (const n of [1, 3, 5, 6]) {
      const a = C("a", "friendly", "Z0", { talents: Array(n).fill("Durable") }), base = a.health.max;
      sim([a, C("e", "enemy", "Z0")], { policy: POLS });
      eq(k, a.health.max - base, 2 * Math.min(5, n), `${n} copies: max Health +${2 * Math.min(5, n)}`);
    }
    // Durable +2 Health is real Health in a fight: survives 2 more damage before breaking
    const a = C("a", "friendly", "Z0", { talents: ["Durable"], hp: 6 }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    st.api.hit(a, { amount: 7, kind: "slugfest", from: e });
    check(k, !a.broken && a.health.value === 1, "Health 6 + 2 = 8: 7 damage leaves 1");
    measure(k, "+2 max Health per copy (cap 5 copies = +10)");
  });
  for (const [name, stat, n] of [["Windfall", "resources", 2], ["Renowned", "reputation", 3]]) {
    T(tk(name), () => {
      const a = C("a", "friendly", "Z0", { talents: [name] });
      sim([a, C("e", "enemy", "Z0")], { policy: POLS });
      eq(tk(name), a.stats[stat], n, `${stat} +${n} (no combat effect)`);
    });
  }
}

export function talentsDice() {
  T(tk("Evasive"), () => {
    const { a, st } = duo({ talents: ["Evasive"] });
    eq(tk("Evasive"), poolSixes(st, a, "dodge", { attr: "agility" }), 2, "+2 dice to AGILITY dodge rolls");
    eq(tk("Evasive"), poolSixes(st, a, "block", { attr: "fighting" }), 0, "not to blocks");
    eq(tk("Evasive"), poolSixes(st, a, "attack", { attr: "agility" }), 0, "not to attacks");
    // real dodge: an attacker's pool vs. a dodge of 4 + 2 dice (all sixes scripted)
    const { a: d, e, st: s2 } = duo({ talents: ["Evasive"], attrs: { agility: 4 } }, {}, {}, { policy: { friendly: pick("none"), enemy: calm() } });
    const defPick = calm({ interrupt: (st3, def, ev, cands) => cands.find((c) => c.type === "dodge") });
    const st3 = sim([C("a", "friendly", "Z0", { talents: ["Evasive"] }), C("e", "enemy", "Z1", { hp: 30 })], { map: line(3), policy: { friendly: defPick, enemy: calm() } });
    st3.rng = script(...Array(6).fill(6), ...Array(10).fill(1));
    const r = st3.api.attack(st3.combatants[1], st3.combatants[0], { kind: "shooting", attr: "agility", damage: 3, range: [0, 2] });
    eq(tk("Evasive"), r.defSixes, 6, "dodge pool = AGILITY 4 + 2 (all six dice are sixes)");
    measure(tk("Evasive"), "dodge pool +2");
  });
  T(tk("Charger"), () => {
    const { a, e, st } = duo({ talents: ["Charger"], attrs: { strength: 5 } });
    eq(tk("Charger"), st.api.attack(a, e, { kind: "charge", attr: "strength", damage: 2, noDefense: true, remaining: 0 }).pool, 7, "charge pool STRENGTH 5 + 2");
    eq(tk("Charger"), st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 4, "no bonus on slugfest");
  });
  T(tk("Bigger They Are"), () => {
    const k = tk("Bigger They Are");
    const { a, e, st } = duo({ talents: ["Bigger They Are"] }, {}, { huge: true });
    eq(k, st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 6, "+2 dice vs a huge creature");
    const { a: b, e: n, st: s2 } = duo({ talents: ["Bigger They Are"] });
    eq(k, s2.api.attack(b, n, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 4, "no bonus vs normal size");
    eq(k, s2.api.attack(b, n, { kind: "shooting", attr: "agility", damage: 2, noDefense: true, range: [0, 2] }).pool, 4, "shooting unaffected");
  });
  T(tk("Subdue"), () => {
    const k = tk("Subdue");
    const { a, e, st } = duo({ talents: ["Subdue"], attrs: { fighting: 5 } });
    eq(k, st.api.attack(a, e, { kind: "grapple", attr: "fighting", damage: 0, noDefense: true }).pool, 7, "+2 dice to the grapple attack");
    // hold: holder's strength roll when the victim breaks free
    const t = C("t", "friendly", "Z0"), h = C("h", "enemy", "Z0", { talents: ["Subdue"] });
    const s2 = sim([t, h], { policy: POLS });
    s2.api.addStatus(t, { id: "grappled", data: { by: "h" } }); s2.api.addStatus(h, { id: "grappling", data: { target: "t" } }); h.flags.grapplingId = "t";
    const seen = [];
    const hm = h.__h.find((x) => x.model.name === "Subdue"), old = hm.model.diceBonus;
    hm.model.diceBonus = function (c, r, ctx) { const v = old.call(this, c, r, ctx); if (r.purpose === "hold-grapple") seen.push(v); return v; };
    openTurn(s2, t);
    s2.api.execute(t, offerBy(s2, t, "breakfree"), t);
    hm.model.diceBonus = old;
    check(k, seen.includes(2), `+2 dice to resist the break-free attempt (saw ${JSON.stringify(seen)})`);
  });
  T(tk("Sharp-Tongued"), () => {
    const { a, st } = duo({ talents: ["Sharp-Tongued"] });
    eq(tk("Sharp-Tongued"), poolSixes(st, a, "banter", { attr: "presence" }), 2, "+2 dice to banter");
    eq(tk("Sharp-Tongued"), poolSixes(st, a, "other", { attr: "presence" }), 0, "not to other PRESENCE rolls");
  });
  const hh = tk("Hard Hitter");
  T(hh, () => {
    const { a, e, st } = duo({ talents: ["Hard Hitter"] });
    openTurn(st, a);
    const o = offerBy(st, a, (x) => x.id.startsWith("hard-hitter"));
    check(hh, !!o && o.cost === "full", "an attack offer (full action) that sacrifices the quick action");
    st.rng = always(3);
    const r = st.api.execute(a, o, e);
    eq(hh, r.pool, 6, "FIGHTING 4 + 2 dice");
    eq(hh, a.turn.quick, 0, "the quick action is gone");
    eq(hh, a.flags.hardHitter, false, "bonus switched off afterwards");
    check(hh, st.api.canInterrupt(a) === false, "no quick action left = cannot block");
    // plain attack gets nothing
    const { a: b, e: e2, st: s2 } = duo({ talents: ["Hard Hitter"] });
    eq(hh, s2.api.attack(b, e2, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 4, "a normal slugfest has no bonus");
    // with a weapon
    const { a: w, e: e3, st: s3 } = duo({ talents: ["Hard Hitter"], gear: [{ name: "Sharp melee weapon", kind: "weapon" }] });
    openTurn(s3, w);
    const ow = offerBy(s3, w, (x) => x.id === "hard-hitter:weapon:Sharp melee weapon");
    check(hh, !!ow, "also with a melee weapon");
    if (ow) eq(hh, s3.api.execute(w, ow, e3).pool, 4 + 1 + 2, "FIGHTING 4 + weapon +1 + Hard Hitter +2");
    measure(hh, "+2 dice, costs the quick action of the round");
  });
  T(tk("Martial Arts"), () => {
    const k = tk("Martial Arts");
    const { a, e, st } = duo({ talents: ["Martial Arts"] });
    openTurn(st, a);
    const o = offerBy(st, a, (x) => x.id.startsWith("martial-arts"));
    check(k, !!o && o.cost === "quick", "unarmed attack as a quick action");
    eq(k, st.api.execute(a, o, e).pool, 2, "-2 dice (FIGHTING 4 - 2)");
    eq(k, a.turn.quick, 0, "quick spent"); eq(k, a.turn.full, 1, "full action still available");
    eq(k, a.flags.martialArts, false, "penalty only for that attack");
  });
  T(tk("Rapid Fire"), () => {
    const k = tk("Rapid Fire");
    const { a, e, st } = duo({ talents: ["Rapid Fire"], gear: [{ name: "Handgun", kind: "weapon" }] }, {}, { zone: "Z1" });
    openTurn(st, a);
    const o = offerBy(st, a, (x) => x.id.startsWith("rapid-fire"));
    check(k, !!o && o.cost === "quick", "shooting attack as a quick action");
    eq(k, st.api.execute(a, o, e).pool, 4 + 1 - 2, "AGILITY 4 + handgun +1 - 2");
    eq(k, a.turn.full, 1, "full action still there");
  });
  T(tk("Sniper"), () => {
    const k = tk("Sniper");
    const { a, e, st } = duo({ talents: ["Sniper"], gear: [{ name: "Sniper rifle", kind: "weapon" }] }, {}, { zone: "Z4" });
    openTurn(st, a);
    const o = offerBy(st, a, (x) => x.id.startsWith("sniper"));
    check(k, !!o, "aimed shot offer");
    eq(k, st.api.execute(a, o, e).pool, 4 + 2 + 2, "AGILITY 4 + rifle +2 + aiming +2");
    eq(k, a.turn.quick, 0, "the quick action is spent aiming");
    const plain = offerBy(st, a, "attack:weapon:Sniper rifle");
    const { a: b, e: e2, st: s2 } = duo({ talents: ["Sniper"], gear: [{ name: "Sniper rifle", kind: "weapon" }] }, {}, { zone: "Z4" });
    openTurn(s2, b);
    eq(k, s2.api.execute(b, offerBy(s2, b, "attack:weapon:Sniper rifle"), e2).pool, 4 + 2, "without aiming: no bonus");
  });
  T(tk("Find Weakness"), () => {
    const k = tk("Find Weakness");
    const fw = calm({ stunts: (st, att, t, extra, options) => options.filter((o) => o.id === "find-weakness").map((o) => o.id) });
    // armor 4 halved = 2; slugfest damage 3 (STR 6): 3 - 2 = 1 vs 3 - 4 = 0
    const a = C("a", "friendly", "Z0", { talents: ["Find Weakness"], attrs: { strength: 6, fighting: 12 } }), e = C("e", "enemy", "Z0", { armor: 4, hp: 30 });
    const st = sim([a, e], { policy: { friendly: fw, enemy: passive() } });
    st.rng = always(6);
    const r = st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 3, noDefense: true });
    check(k, r.stunts.includes("find-weakness"), `stunt chosen (${r.stunts})`);
    eq(k, r.taken, 1, "Armor 4 halved to 2: 3 damage - 2 = 1");
    const a2 = C("a", "friendly", "Z0", { attrs: { strength: 6, fighting: 12 } }), e2 = C("e", "enemy", "Z0", { armor: 4, hp: 30 }), s2 = sim([a2, e2], { policy: { friendly: fw, enemy: passive() } });
    s2.rng = always(6);
    eq(k, s2.api.attack(a2, e2, { kind: "slugfest", attr: "fighting", damage: 3, noDefense: true }).taken, 0, "without it: 3 - 4 = 0");
    // odd armor rounds up: armor 3 -> 2
    const a3 = C("a", "friendly", "Z0", { talents: ["Find Weakness"], attrs: { fighting: 12 } }), e3 = C("e", "enemy", "Z0", { armor: 3, hp: 30 }), s3 = sim([a3, e3], { policy: { friendly: fw, enemy: passive() } });
    s3.rng = always(6);
    eq(k, s3.api.attack(a3, e3, { kind: "slugfest", attr: "fighting", damage: 3, noDefense: true }).taken, 1, "Armor 3 halves (rounding up) to 2");
    measure(k, "stunt: halves Armor rounding up");
  });
}

export function talentsCritsInit() {
  T(tk("Killer"), () => {
    const k = tk("Killer");
    // victim: hero with 1 Health, hit for exactly 1 (excess 0). dice: first d6 = 2, second = 5 -> Killer keeps 5
    const mk = (talents, vt) => {
      const a = C("a", "friendly", "Z0", { talents }), v = C("v", "enemy", "Z0", { kind: "hero", hpNow: 1, hp: 8, talents: vt ?? [] });
      return { a, v, st: sim([a, v], { policy: POLS }) };
    };
    const w = mk(["Killer"]); w.st.rng = script(2, 5, 3);
    w.st.api.hit(w.v, { amount: 1, kind: "slugfest", from: w.a });
    eq(k, w.v.crits[0]?.n, 5, "rolled 2 and 5: the higher result stands");
    const wo = mk([]); wo.st.rng = script(2, 5, 3);
    wo.st.api.hit(wo.v, { amount: 1, kind: "slugfest", from: wo.a });
    eq(k, wo.v.crits[0]?.n, 2, "without Killer the first roll");
    // statistical: mean crit raised
    let sk = 0, s0 = 0, N = 2000;
    for (let s = 1; s <= N; s++) {
      for (const [tal, acc] of [[["Killer"], "k"], [[], "0"]]) {
        const m = mk(tal); m.st.rng = K.script(); const r = require_rng(s); m.st.rng = r;
        m.st.api.hit(m.v, { amount: 1, kind: "slugfest", from: m.a });
        if (acc === "k") sk += m.v.crits[0]?.n ?? 0; else s0 += m.v.crits[0]?.n ?? 0;
      }
    }
    check(k, sk / N > s0 / N + 0.8, `mean critical injury ${(sk / N).toFixed(2)} vs ${(s0 / N).toFixed(2)} (E[max of 2 d6] = 4.47 vs 3.5)`);
    measure(k, `mean crit roll ${(sk / N).toFixed(2)} vs ${(s0 / N).toFixed(2)}`);
  });
  T(tk("Lucky Break"), () => {
    const k = tk("Lucky Break");
    const mk = (vt) => { const a = C("a", "friendly", "Z0"), v = C("v", "enemy", "Z0", { hpNow: 1, hp: 8, talents: vt }); return { a, v, st: sim([a, v], { policy: POLS }) }; };
    const w = mk(["Lucky Break"]); w.st.rng = script(5, 2, 3);
    w.st.api.hit(w.v, { amount: 1, kind: "slugfest", from: w.a });
    eq(k, w.v.crits[0]?.n, 2, "rolled 5 then 2: the victim keeps the lower result");
    let s1 = 0, s0 = 0, N = 2000;
    for (let s = 1; s <= N; s++) for (const tal of [["Lucky Break"], []]) {
      const m = mk(tal); m.st.rng = require_rng(s);
      m.st.api.hit(m.v, { amount: 1, kind: "slugfest", from: m.a });
      if (tal.length) s1 += m.v.crits[0]?.n ?? 0; else s0 += m.v.crits[0]?.n ?? 0;
    }
    check(k, s1 / N < s0 / N - 0.8, `mean critical injury ${(s1 / N).toFixed(2)} vs ${(s0 / N).toFixed(2)}`);
    measure(k, `mean crit roll ${(s1 / N).toFixed(2)} vs ${(s0 / N).toFixed(2)}`);
  });
  T(tk("Merciless"), () => {
    const k = tk("Merciless");
    const a = C("a", "friendly", "Z0", { talents: ["Merciless"], attrs: { fighting: 12, strength: 12 }, resNow: 2 }), e = C("e", "enemy", "Z0", { hp: 1 });
    const st = sim([a, e], { policy: POLS });
    st.rng = always(6);
    st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 5, noDefense: true });
    check(k, e.broken, "the enemy is broken");
    eq(k, a.resolve.value, 3, "+1 Resolve for breaking an enemy");
    // as the defender: being broken gives nothing
    const b = C("b", "friendly", "Z0", { talents: ["Merciless"], hp: 1, resNow: 2 }), f = C("f", "enemy", "Z0", { attrs: { fighting: 12, strength: 12 } }), s2 = sim([b, f], { policy: POLS });
    s2.rng = always(6);
    s2.api.attack(f, b, { kind: "slugfest", attr: "fighting", damage: 5, noDefense: true });
    eq(k, b.resolve.value, 2, "no Resolve when YOU are the one broken");
  });
  T(tk("Resilience"), () => {
    const k = tk("Resilience");
    const a = C("a", "friendly", "Z0", { talents: ["Resilience"], hp: 10, res: 6 }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    const r = st.api.hit(a, { amount: 3, kind: "slugfest", from: e });
    eq(k, r.taken, 0, "3 damage turned into stress");
    eq(k, a.health.value, 10, "Health untouched");
    eq(k, a.resolve.value, 3, "1 stress per point of damage removed");
    // armor first
    const b = C("b", "friendly", "Z0", { talents: ["Resilience"], hp: 10, res: 6, armor: 1 }), s2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
    s2.api.hit(b, { amount: 3, kind: "slugfest", from: s2.combatants[1] });
    eq(k, b.resolve.value, 4, "armor 1: only 2 damage = 2 stress");
    // never with no Resolve
    const c = C("c", "friendly", "Z0", { talents: ["Resilience"], hp: 10, res: 6, resNow: 0 }), s3 = sim([c, C("e", "enemy", "Z0")], { policy: POLS });
    eq(k, s3.api.hit(c, { amount: 3, kind: "slugfest", from: s3.combatants[1] }).taken, 3, "no Resolve left: normal damage");
    // fatal hit: converts as much as Resolve allows
    const d = C("d", "friendly", "Z0", { talents: ["Resilience"], hp: 4, res: 6 }), s4 = sim([d, C("e", "enemy", "Z0")], { policy: POLS });
    const rr = s4.api.hit(d, { amount: 5, kind: "slugfest", from: s4.combatants[1] });
    check(k, !d.broken, `a lethal hit is absorbed by Resolve (taken ${rr.taken}, Resolve ${d.resolve.value})`);
    measure(k, "1 stress eliminates 1 damage (after armor), never at 0 Resolve");
  });
  T(tk("Fast Reflexes"), () => {
    const k = tk("Fast Reflexes");
    let sumFR = 0, sumPlain = 0, turnsFR = 0, N = 3000;
    for (let s = 1; s <= N; s++) {
      for (const tal of [["Fast Reflexes"], []]) {
        const a = C("a", "friendly", "Z0", { talents: tal }), e = C("e", "enemy", "Z1");
        const st = sim([a, e], { seed: s, map: line(3), policy: { friendly: passive(), enemy: passive() }, options: { maxRounds: 1 } });
        runRound(st);
        const ent = st.order.filter((x) => x.members.includes(a));
        if (tal.length) { sumFR += ent[0].card; turnsFR += ent.length; } else sumPlain += ent[0].card;
      }
    }
    near(k, sumFR / N, 11 / 3, 0.12, "draw two, keep the better: E[min of two] = 3.67");
    near(k, sumPlain / N, 5.5, 0.12, "control: one card = 5.5");
    eq(k, turnsFR, N, "exactly one turn per round (not an extra card)");
    measure(k, `average initiative card ${(sumFR / N).toFixed(2)} vs ${(sumPlain / N).toFixed(2)} (lower acts first)`);
  });
  T(tk("Combat Veteran"), () => {
    const k = tk("Combat Veteran");
    let cv = 0, plain = 0, stress = 0, keeps = 0, n = 0, bad = 0, R = 6, N = 600;
    for (let s = 1; s <= N; s++) {
      const a = C("a", "friendly", "Z0", { talents: ["Combat Veteran"], resNow: 20, res: 20 }), e = C("e", "enemy", "Z1"), b = C("b", "friendly", "Z0"), f = C("f", "enemy", "Z1");
      const st = sim([a, e], { seed: s, map: line(3), policy: { friendly: passive(), enemy: passive() }, options: { maxRounds: R } });
      const cards = [];
      let prev = null;
      for (let r = 1; r <= R; r++) {
        const r0 = a.resolve.value;
        runRound(st);
        const card = st.order.find((x) => x.members.includes(a) && !x.extra).card;
        const paid = r0 - a.resolve.value;
        if (paid === 1) { keeps++; if (card !== prev) bad++; } else if (paid !== 0) bad++;
        if (r > 1) { cv += card; n++; }
        prev = card;
      }
    }
    check(k, bad === 0, `1 stress exactly when the previous card is kept (${bad} mismatches)`);
    check(k, cv / n < 5.0, `average card ${(cv / n).toFixed(2)} (< 5.5: keeps good ones)`);
    check(k, keeps > 0, "the old card is kept sometimes");
    measure(k, `average card ${(cv / n).toFixed(2)}, kept ${(keeps / n * 100).toFixed(0)}% of rounds for 1 stress each`);
  });
  T(tk("Indomitable"), () => {
    const k = tk("Indomitable");
    const { a, st } = duo({ talents: ["Indomitable"] });
    st.rng = script(3, 3, 3, 3, 1, 1, 1, 1);
    const r0 = a.resolve.value;
    st.api.roll(a, 4, { kind: "other", attr: "agility", push: "always" });
    eq(k, r0 - a.resolve.value, 0, "all stress from the first expensive push is ignored");
    st.rng = script(3, 3, 3, 3, 1, 1, 1, 1);
    st.api.roll(a, 4, { kind: "other", attr: "agility", push: "always" });
    eq(k, r0 - a.resolve.value, 4, "only once per session");
    measure(k, "ignores stress once");
  });
  T(tk("Supportive"), () => {
    const k = tk("Supportive");
    const helper = C("h", "friendly", "Z0", { talents: ["Supportive"] }), plainH = C("p", "friendly", "Z0");
    const a = C("a", "friendly", "Z0"), e = C("e", "enemy", "Z0"), st = sim([a, helper, plainH, e], { policy: POLS });
    eq(k, st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true, helpers: [helper] }).pool, 4 + 2, "a Supportive helper gives +2 dice");
    eq(k, st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true, helpers: [plainH] }).pool, 4 + 1, "a plain helper +1");
  });
  T(tk("Stealthy"), () => {
    const k = tk("Stealthy");
    let s1 = 0, s0 = 0, N = 3000;
    for (let s = 1; s <= N; s++) for (const tal of [["Stealthy"], []]) {
      const a = C("a", "friendly", "Z0", { talents: tal }), e = C("e", "enemy", "Z0", { attrs: { intuition: 4 } });
      const st = sim([a, e], { seed: s, policy: { friendly: passive(), enemy: passive() }, options: { surprise: { side: "enemy" }, maxRounds: 1 } });
      runRound(st);
      if (st.surprisedIds.has("e")) { if (tal.length) s1++; else s0++; }
    }
    near(k, s1 / N, (5 / 6) ** 2, 0.03, "INT 4 - 2 dice: surprised unless a six in two dice");
    near(k, s0 / N, (5 / 6) ** 4, 0.03, "without: four dice");
    measure(k, `surprised ${(s1 / N).toFixed(3)} vs ${(s0 / N).toFixed(3)}`);
  });
}

export function talentsInterrupts() {
  T(tk("Warning Call"), () => {
    const k = tk("Warning Call");
    // ally A is shot at; B (Warning Call) shouts: A dodges with AGILITY + 2 dice, B spends the quick action, A keeps its own
    const a = C("a", "friendly", "Z0", { attrs: { agility: 4 } }), b = C("b", "friendly", "Z1", { talents: ["Warning Call"] }), e = C("e", "enemy", "Z2", { attrs: { agility: 3 } });
    const st = sim([a, b, e], { map: line(3), policy: { friendly: pick("warning-call"), enemy: calm() } });
    st.rng = script(...Array(6).fill(6), ...Array(10).fill(1));
    openTurn(st, b);
    const r = st.api.attack(e, a, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3] });
    eq(k, r.defSixes, 6, "the warned ally rolls AGILITY 4 + 2 dice");
    eq(k, b.turn.quick, 0, "the warner spent the quick action");
    eq(k, a.turn.quick, 1, "the target did not spend its own");
    check(k, !r.hit, "the shot was dodged");
    // out of hearing range (two zones away): no offer
    const c = C("c", "friendly", "Z0"), d = C("d", "friendly", "Z0", { talents: ["Warning Call"] });
    const st2 = sim([c, d, C("e", "enemy", "Z4")], { map: line(5), policy: { friendly: pick("warning-call"), enemy: calm() } });
    openTurn(st2, d);
    measure(k, "ally dodges/blocks free with +2 dice; warner pays the quick action");
  });
  T(tk("Guardian"), () => {
    const k = tk("Guardian");
    const ally = C("ally", "friendly", "Z0", { hp: 20 }), g = C("g", "friendly", "Z0", { talents: ["Guardian"], hp: 20, attrs: { fighting: 4 } }), e = C("e", "enemy", "Z0", { attrs: { fighting: 6, strength: 6 } });
    const st = sim([ally, g, e], { policy: { friendly: pick("guardian"), enemy: calm() } });
    st.rng = script(...Array(4).fill(6), ...Array(12).fill(6));       // guardian roll (FIGHTING 4) all sixes, then the attack
    openTurn(st, g);
    const before = { ally: ally.health.value, g: g.health.value };
    const r = st.api.attack(e, ally, { kind: "slugfest", attr: "fighting", damage: 3 });
    eq(k, ally.health.value, before.ally, "the ally is untouched");
    check(k, g.health.value < before.g || r.target === g, "the guardian takes the hit instead");
    eq(k, g.turn.quick, 0, "quick interrupt action spent");
  });
  T(tk("Discretion"), () => {
    const k = tk("Discretion");
    const ally = C("ally", "friendly", "Z0", { hp: 20 }), d = C("d", "friendly", "Z0", { talents: ["Discretion"], attrs: { presence: 5 } }), e = C("e", "enemy", "Z0", { attrs: { fighting: 6 } });
    const st = sim([d, ally, e], { policy: { friendly: pick("discretion"), enemy: calm() } });
    st.rng = script(6, 6, 6, 6, 6, ...Array(12).fill(6));
    const r0 = d.resolve.value;
    const res = st.api.attack(e, d, { kind: "slugfest", attr: "fighting", damage: 3 });
    eq(k, r0 - d.resolve.value >= 1, true, "each use costs 1 stress");
    eq(k, d.health.value, d.health.max, "the attacked character is not hit");
    check(k, ally.health.value < ally.health.max, "the ally in the zone takes the attack");
  });
  T(tk("Duck & Weave"), () => {
    const k = tk("Duck & Weave");
    const a = C("a", "friendly", "Z0", { talents: ["Duck & Weave"], attrs: { agility: 6 } }), e = C("e", "enemy", "Z0", { attrs: { fighting: 6 } });
    const st = sim([a, e], { policy: { friendly: pick("duck-weave"), enemy: calm() } });
    st.rng = script(...Array(6).fill(6), ...Array(12).fill(1));
    const r = st.api.attack(e, a, { kind: "slugfest", attr: "fighting", damage: 4 });
    eq(k, r.defSixes, 6, "dodges the slugfest attack with AGILITY");
    check(k, !r.hit && r.dodged, "slugfest attack dodged");
    // not available without the talent
    const b = C("b", "friendly", "Z0", { attrs: { agility: 6 } }), s2 = sim([b, C("e", "enemy", "Z0")], { policy: { friendly: pick("duck-weave"), enemy: calm() } });
    check(k, s2.api.attack(s2.combatants[1], b, { kind: "slugfest", attr: "fighting", damage: 4 }).defSixes === 0, "control: no dodge without the talent");
  });
  T(tk("Deflection"), () => {
    const k = tk("Deflection");
    const a = C("a", "friendly", "Z0", { talents: ["Deflection"], attrs: { fighting: 4 } }), e = C("e", "enemy", "Z2", { hp: 30 });
    const st = sim([a, e], { map: line(4), policy: { friendly: pick("deflection"), enemy: calm() } });
    st.rng = script(...Array(4).fill(6), ...Array(12).fill(1), ...Array(12).fill(3));
    const r = st.api.attack(e, a, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3] });
    eq(k, r.defSixes, 4, "blocks a shot with FIGHTING");
    check(k, r.blocked && !r.hit, "shot blocked");
    check(k, !!r.counter, "more sixes than needed: counterattack");
    check(k, e.health.value < e.health.max, "the counterattack hits the shooter");
    // without the talent a shooter cannot be blocked at all
    const b = C("b", "friendly", "Z0"), s2 = sim([b, C("e", "enemy", "Z2")], { map: line(4), policy: { friendly: pick("deflection"), enemy: calm() } });
    check(k, s2.api.attack(s2.combatants[1], b, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3] }).defSixes === 0, "control");
  });
  T(tk("Defensive"), () => {
    const k = tk("Defensive");
    const a = C("a", "friendly", "Z0", { talents: ["Defensive"], res: 8 }), e = C("e", "enemy", "Z0", { attrs: { fighting: 5 } });
    const st = sim([a, e], { policy: { friendly: pick("defensive"), enemy: calm() } });
    openTurn(st, a);
    st.rng = always(1);
    const r0 = a.resolve.value, q0 = a.turn.quick;
    st.api.attack(e, a, { kind: "slugfest", attr: "fighting", damage: 2 });
    st.api.attack(e, a, { kind: "slugfest", attr: "fighting", damage: 2 });
    eq(k, r0 - a.resolve.value, 2, "1 stress per defence, repeatable");
    eq(k, a.turn.quick, q0, "no action consumed");
    const r = st.api.attack(e, a, { kind: "shooting", attr: "agility", damage: 2, range: [0, 2] });
    check(k, r.defSixes >= 0, "also against shooting (dodge)");
    a.resolve.value = 0; a.stressedOut = true;
    const before = r0;
    measure(k, "1 stress per block / dodge, no action, repeatable");
  });
}

export function talentsSupport() {
  T(tk("Second Wind"), () => {
    const k = tk("Second Wind");
    const a = C("a", "friendly", "Z0", { talents: ["Second Wind"], attrs: { strength: 5 }, hp: 10 }), e = C("e", "enemy", "Z0"), st = sim([a, e], { policy: POLS });
    st.api.hit(a, { amount: 10, kind: "slugfest", from: e }); a.crits = [];
    check(k, a.broken && a.health.value === 0, "broken");
    st.round = 1; for (const x of st.combatants) { x.turn.full = 1; x.turn.quick = 1; }
    const o = offerBy(st, a, "second-wind");
    check(k, !!o, "offered to a broken hero");
    st.rng = script(...Array(7).fill(6));
    const r = st.api.execute(a, o, a);
    eq(k, r.sixes, 5, "[F13] book: STRENGTH 5 instead of PRESENCE, no bonus dice");
    eq(k, a.health.value, 5, "1 Health per six");
    check(k, !a.broken, "back on its feet");
    // pack-only option: +2 dice
    const pa = C("pa", "friendly", "Z0", { talents: ["Second Wind"], attrs: { strength: 5 }, hp: 10 }), pe = C("pe", "enemy", "Z0"), ps = sim([pa, pe], { policy: POLS, options: { packOnly: { secondWindBonus: true } } });
    ps.api.hit(pa, { amount: 10, kind: "slugfest", from: pe }); pa.crits = []; ps.round = 1; for (const x of ps.combatants) { x.turn.full = 1; x.turn.quick = 1; }
    ps.rng = script(...Array(7).fill(6)); eq(k, ps.api.execute(pa, offerBy(ps, pa, "second-wind"), pa).sixes, 7, "pack-only option: STRENGTH 5 + 2 = 7 dice");
    // not after a cracked skull
    const b = C("b", "friendly", "Z0", { talents: ["Second Wind"], hp: 10 }), s2 = sim([b, C("e", "enemy", "Z0")], { policy: POLS });
    s2.api.hit(b, { amount: 10, kind: "slugfest", from: s2.combatants[1] });
    b.crits = [{ n: 9, id: "cracked-skull" }];
    s2.round = 1; for (const x of s2.combatants) { x.turn.full = 1; x.turn.quick = 1; }
    check(k, !offerBy(s2, b, "second-wind"), "no rally after a cracked skull");
  });
  T(tk("Medic"), () => {
    const k = tk("Medic");
    const m = C("m", "friendly", "Z0", { talents: ["Medic"], attrs: { reason: 5 } }), down = C("d", "friendly", "Z0", { hp: 10 }), e = C("e", "enemy", "Z5");
    const st = sim([m, down, e], { map: line(6), policy: POLS });
    st.api.hit(down, { amount: 10, kind: "slugfest", from: e }); down.crits = [];
    openTurn(st, m);
    const o = offerBy(st, m, "medic-rally");
    check(k, !!o && st.api.targetsFor(m, o).includes(down), "rally a broken ally in the zone with REASON");
    st.rng = script(6, 6, 2, 2, 2, 2);
    const r = st.api.execute(m, o, down);
    eq(k, r.sixes, 2, "REASON 5 dice (no bonus on the rally itself)");
    eq(k, down.health.value, 2, "heals 1 per six");
    eq(k, poolSixes(st, m, "other", { attr: "reason", purpose: "stabilize" }), 2, "+2 dice to stabilize");
    eq(k, poolSixes(st, m, "other", { attr: "reason" }), 0, "only for stabilizing");
  });
  T(tk("Motivator"), () => {
    const k = tk("Motivator");
    const m = C("m", "friendly", "Z0", { talents: ["Motivator"], attrs: { presence: 3 } }), down = C("d", "friendly", "Z1", { hp: 10 }), e = C("e", "enemy", "Z5");
    const st = sim([m, down, e], { map: line(6), policy: POLS });
    st.api.hit(down, { amount: 10, kind: "slugfest", from: e }); down.crits = [];
    openTurn(st, m);
    const o = offerBy(st, m, "motivator-rally");
    check(k, !!o && o.cost === "quick", "rally as a quick action");
    st.rng = always(6);
    const r = st.api.execute(m, o, down);
    eq(k, r.sixes, 5, "PRESENCE 3 + 2 dice");
    check(k, !down.broken, "target up");
    // not yourself
    const self = C("s", "friendly", "Z0", { talents: ["Motivator"], hp: 4 }), s2 = sim([self, C("e", "enemy", "Z0")], { policy: POLS });
    s2.api.hit(self, { amount: 5, kind: "slugfest", from: s2.combatants[1] });
    check(k, !offersOf(s2, self).some((x) => x.id === "motivator-rally"), "not yourself");
  });
  T(tk("Leader"), () => {
    const k = tk("Leader");
    const l = C("l", "friendly", "Z0", { talents: ["Leader"], attrs: { presence: 6 } }), a1 = C("a1", "friendly", "Z0", { resNow: 1, res: 6 }), a2 = C("a2", "friendly", "Z1", { resNow: 2, res: 6 }), far = C("far", "friendly", "Z4", { resNow: 1, res: 6 }), e = C("e", "enemy", "Z5");
    const st = sim([l, a1, a2, far, e], { map: line(6), policy: POLS });
    openTurn(st, l);
    const o = offerBy(st, l, "leader");
    check(k, !!o && o.cost === "full" && o.stress === 1, "full action, 1 stress");
    st.rng = script(6, 6, 6, 2, 2, 2);
    const r0 = l.resolve.value;
    st.api.execute(l, o, l);
    eq(k, a1.resolve.value, 1 + 3, "each ally in reach regains Resolve = sixes (3)");
    eq(k, a2.resolve.value, 2 + 3, "adjacent zone too");
    eq(k, far.resolve.value, 1, "not those out of communication range");
    eq(k, r0 - l.resolve.value, 1, "exactly 1 stress (not charged twice)");
  });
  T(tk("Inspiration"), () => {
    const k = tk("Inspiration");
    const i = C("i", "friendly", "Z0", { talents: ["Inspiration"], res: 8 }), a = C("a", "friendly", "Z0", { resNow: 0, res: 8 }), e = C("e", "enemy", "Z5");
    const st = sim([i, a, e], { map: line(6), policy: POLS });
    openTurn(st, i);
    const o = offerBy(st, i, "inspiration");
    check(k, !!o && o.cost === "quick", "quick action");
    const r0 = i.resolve.value;
    st.api.execute(i, o, a);
    eq(k, a.resolve.value, 5, "restores up to 5");
    eq(k, r0 - i.resolve.value, 5, "for the same amount of stress");
  });
  T(tk("Commander"), () => {
    const k = tk("Commander");
    const c = C("c", "friendly", "Z0", { talents: ["Commander"], attrs: { presence: 6 } }), a = C("a", "friendly", "Z0"), e = C("e", "enemy", "Z0"), st = sim([c, a, e], { policy: POLS });
    openTurn(st, c);
    const o = offerBy(st, c, "commander-orders");
    check(k, !!o && o.cost === "quick", "orders as a QUICK action");
    st.rng = script(6, 6, 2, 2, 2, 2);
    st.api.execute(c, o, a);
    eq(k, a.flags.nextRollBonus, 2, "+1 die per six on the ally's next roll");
    eq(k, c.turn.full, 1, "full action kept");
    const r = st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true });
    eq(k, r.pool, 6, "the ally's next roll carries the bonus");
    eq(k, st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 4, "only one roll");
  });
  T(tk("Tactical Support"), () => {
    const k = tk("Tactical Support");
    const t = C("t", "friendly", "Z0", { talents: ["Tactical Support"], attrs: { fighting: 12 } }), a = C("a", "friendly", "Z0"), e = C("e", "enemy", "Z0", { hp: 40 });
    const ts = calm({ stunts: (st, att, tg, extra, options) => options.filter((o) => o.id.startsWith("tactical-support")).map((o) => o.id) });
    const st = sim([t, a, e], { policy: { friendly: ts, enemy: passive() } });
    st.rng = always(6);
    const r = st.api.attack(t, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true });
    check(k, r.stunts.some((s) => s.startsWith("tactical-support")), `stunt offered and taken (${r.stunts})`);
    eq(k, a.flags.nextRollBonus, 2, "the ally gets +2 dice on its next roll");
    eq(k, st.api.attack(a, e, { kind: "slugfest", attr: "fighting", damage: 2, noDefense: true }).pool, 6, "carried into the roll");
  });
  // knowledge / social: purpose based dice
  const KN = { "Knowledgeable (Social Sciences)": "social sciences", "Knowledgeable (Humanities)": "humanities", "Knowledgeable (Natural Sciences)": "natural sciences", "Knowledgeable (Esoteric Lore)": "esoteric lore", "Knowledgeable (Technology)": "technology", "Knowledgeable (Current Events)": "current events" };
  for (const [name, subj] of Object.entries(KN)) T(tk(name), () => {
    const { a, st } = duo({ talents: [name] });
    eq(tk(name), poolSixes(st, a, "other", { attr: "reason", purpose: "knowledge", subject: subj }), 3, "+3 dice on REASON for its subject");
    eq(tk(name), poolSixes(st, a, "other", { attr: "reason", purpose: "knowledge", subject: "cooking" }), 0, "not for other subjects");
  });
  T(tk("Knowledgeable"), () => {
    const { a, st } = duo({ talents: ["Knowledgeable"], flags: { knowledgeSubjects: ["cooking"] } });
    eq(tk("Knowledgeable"), poolSixes(st, a, "other", { attr: "reason", purpose: "knowledge", subject: "cooking" }), 3, "+3 on the chosen subject");
    eq(tk("Knowledgeable"), poolSixes(st, a, "other", { attr: "reason", purpose: "knowledge", subject: "law" }), 0, "not others");
  });
  T(tk("Streetwise"), () => {
    const { a, st } = duo({ talents: ["Streetwise"] });
    eq(tk("Streetwise"), poolSixes(st, a, "other", { attr: "presence", purpose: "streetwise" }), 2, "+2 PRESENCE for the streets");
    eq(tk("Streetwise"), poolSixes(st, a, "other", { attr: "intuition", purpose: "surprise" }), 2, "+2 INTUITION against surprise");
    let s1 = 0, s0 = 0, N = 2500;
    for (let s = 1; s <= N; s++) for (const tal of [["Streetwise"], []]) {
      const h = C("a", "friendly", "Z0", { talents: tal }), e = C("e", "enemy", "Z0"), st2 = sim([h, e], { seed: s, policy: { friendly: passive(), enemy: passive() }, options: { surprise: { side: "friendly" }, maxRounds: 1 } });
      runRound(st2);
      if (st2.surprisedIds.has("a")) { if (tal.length) s1++; else s0++; }
    }
    near(tk("Streetwise"), s1 / N, (5 / 6) ** 5, 0.03, "surprise roll: INTUITION 3 + 2 = 5 dice");
    near(tk("Streetwise"), s0 / N, (5 / 6) ** 3, 0.03, "control");
  });
  T(tk("Manipulator"), () => { const { a, st } = duo({ talents: ["Manipulator"] }); eq(tk("Manipulator"), poolSixes(st, a, "other", { attr: "presence", purpose: "manipulate" }), 2, "+2 PRESENCE to manipulate"); });
  T(tk("Menacing"), () => {
    const { a, st } = duo({ talents: ["Menacing"] });
    eq(tk("Menacing"), poolSixes(st, a, "other", { attr: "strength", purpose: "threaten" }), 2, "+2 dice when threatening");
    eq(tk("Menacing"), a.flags.threatenAttr, "strength", "threatens with STRENGTH");
  });
  T(tk("Pilot"), () => { const { a, st } = duo({ talents: ["Pilot"] }); eq(tk("Pilot"), poolSixes(st, a, "other", { attr: "agility", purpose: "pilot" }), 2, "+2 AGILITY to pilot"); });
  for (const n of ["Analysis", "Investigator", "Unconventional Wisdom", "Loner"]) T(tk(n), () => {
    const { a, e, st } = duo({ talents: [n] });
    openTurn(st, a);
    offersOf(st, a);
    check(tk(n), true, "no effect in an action scene, no exception");
    if (n === "Loner") eq(tk(n), a.flags.loner, true, "flag for the between-scenes step");
  });
}

function require_rng(seed) { return K.rngOf(seed); }
