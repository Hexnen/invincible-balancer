// run: node engine/test/test-tactics-tuning.mjs   (regression tests for dev/tactics-notes.md: quick-action value of moves, grapple valuation, stalemate rule, initiative tempo)
import { ok, eq, near, done, mk, mkState, mkMap } from "./testkit.mjs";
import { makePolicy, progressOf, grappleScore } from "../tactics.mjs";
import { createState, runFight } from "../combat.mjs";
import { simulate } from "../sim.mjs";
import { registerPower } from "../effects/registry.mjs";
import { drawOrder } from "../initiative.mjs";
import { rng } from "../dice.mjs";

const strict = (cs, o = {}) => mkState(cs, { policy: makePolicy(o.params ?? {}), options: { strict: true, ...(o.options ?? {}) }, ...(o.state ?? {}) });
const strong = (id, side, zone, o = {}) => mk(id, side, zone, { attrs: { fighting: 5, strength: 5, agility: 4 }, ...o });
const pol = (st, c) => st.policies[c.side];

/* ------------------------------------------------------------------ (1) a move is worth its gain, not the attack that follows it */
{
  const h = strong("h", "friendly", "A"), e = strong("e", "enemy", "A");
  const st = strict([h, e]); e.flags.turnsLeft = 1;                                   // the enemy still acts this round
  const ch = pol(st, h).chooseAction(st, h);
  ok(ch && ch.offer.id !== "move", "(1) already in melee: the first choice is an attack, not a move");
  st.api.execute(h, ch.offer, ch.target);
  const ch2 = pol(st, h).chooseAction(st, h);
  ok(!ch2 || ch2.offer.id !== "move", "(1) after the attack the quick action is kept (no pointless move)");
  eq(h.turn.quick, 1, "(1) quick action still unspent for block / dodge");
}
{
  // reach 1 (Elongation, Duplication): the enemy is one zone away, the attack is possible without moving
  const h = strong("h", "friendly", "A", { flags: { slugfestReach: 1 } }), e = strong("e", "enemy", "B");
  const st = strict([h, e], { params: { grappleWeight: 0 } }); e.flags.turnsLeft = 1;
  const ch = pol(st, h).chooseAction(st, h);
  eq(ch?.offer.id, "slugfest", "(1) reach: slugfest from the adjacent zone, no move");
  st.api.execute(h, ch.offer, ch.target);
  const ch2 = pol(st, h).chooseAction(st, h);
  ok(!ch2 || ch2.offer.id !== "move", "(1) reach: no move after the attack either");
  eq(h.zone, "A", "(1) reach: the fighter stayed where it was");
  const h2 = strong("h2", "friendly", "A"), e2 = strong("e2", "enemy", "C"); const s2 = strict([h2, e2]);
  eq(pol(s2, h2).chooseAction(s2, h2)?.offer.id, "move", "(1) nothing to attack yet: closing in is still chosen");
  const h3 = strong("h3", "friendly", "A"), e3 = strong("e3", "enemy", "B"); const s3 = strict([h3, e3]);
  ok(["move", "charge"].includes(pol(s3, h3).chooseAction(s3, h3)?.offer.id), "(1) adjacent enemy without reach: moves in / charges");
}
{
  // duel: reach must not lose to plain melee (enemy 2 zones away, both equal otherwise)
  const build = () => ({ map: mkMap(), combatants: [mk("r", "friendly", "A", { attrs: { fighting: 4, strength: 4 }, flags: { slugfestReach: 1 } }), mk("p", "enemy", "C", { attrs: { fighting: 4, strength: 4 } })] });
  const r = simulate({ build, runs: 800, seed: 11, policy: makePolicy() });
  ok(r.winRate.friendly + r.winCI95 >= r.winRate.enemy, `(1) reach does not lose to plain melee: ${(100 * r.winRate.friendly).toFixed(0)}% vs ${(100 * r.winRate.enemy).toFixed(0)}%`);
}

/* ------------------------------------------------------------------ (2) grapple valuation */
{
  const P = makePolicy().params;
  const G = { kind: "grapple", attr: "fighting", damage: 0 };
  const g = mk("g", "friendly", "A", { attrs: { fighting: 6, strength: 5, agility: 3 }, hp: 20 });          // STRENGTH 5: no zone wrecking (street needs 6), so the choice is slugfest vs grab
  const t = mk("t", "enemy", "A", { attrs: { fighting: 6, strength: 1, agility: 3 }, hp: 20, gear: [{ name: "Blade", kind: "weapon", damage: 5, sharp: true }] });
  const st = strict([g, t]); t.flags.turnsLeft = 1;
  const gs = grappleScore(st, g, t, G, P);
  ok(gs > 1, `(2) grapple of a dangerous weak-STR target is valued (${gs.toFixed(2)})`);
  eq(pol(st, g).chooseAction(st, g)?.offer.id, "grapple", "(2) the default AI grapples it");
  st.rng = () => 0.99; g.attrs.fighting = 12;                                // all sixes and a huge pool: the grab works
  const go = st.api.offers(g).find((o) => o.id === "grapple"); st.api.execute(g, go, t);
  ok(st.api.hasStatus(t, "grappled"), "(2) the target is grappled");
  const nx = pol(st, g).chooseAction(st, g);
  ok(!nx || nx.offer.id === "grapple-attack" || nx.offer.id === "move", `(2) after the grab: ${nx?.offer.id}`);
  ok(!t.statuses.some((s) => s.data?.hypothetical), "(2) no hypothetical status leaks");
  // a weak grappler vs a strong target values the grapple lower
  const w = mk("w", "friendly", "A", { attrs: { fighting: 4, strength: 2 } }), big = mk("big", "enemy", "A", { attrs: { fighting: 3, strength: 9 } }); const s2 = strict([w, big]);
  const sc = grappleScore(s2, w, big, G, P);
  ok(sc < gs, `(2) a weak grappler vs a strong target values it lower (${sc.toFixed(2)} < ${gs.toFixed(2)})`);
  // Extra Limb(s) (grappleFree): the lock costs nothing, so it is chosen against a dangerous foe
  const el = mk("el", "friendly", "A", { attrs: { fighting: 5, strength: 6, agility: 3 }, flags: { grappleFree: true } });
  const foe = mk("foe", "enemy", "A", { attrs: { fighting: 5, strength: 3, agility: 3 }, gear: [{ name: "Axe", kind: "weapon", damage: 5 }] });
  const s3 = strict([el, foe]); foe.flags.turnsLeft = 1;
  eq(pol(s3, el).chooseAction(s3, el)?.offer.id, "grapple", "(2) Extra Limb(s)-style fighter grapples");
  // never a huge target
  const hg = mk("hg", "enemy", "A", { huge: true }); const s4 = strict([mk("m", "friendly", "A"), hg]);
  eq(grappleScore(s4, s4.byId.get("m"), hg, G, P), 0, "(2) huge target: no value");
  // grappling must pay off
  const bld = () => ({ map: mkMap(), combatants: [mk("a", "friendly", "A", { attrs: { fighting: 5, strength: 7, agility: 3 } }), mk("b", "enemy", "A", { attrs: { fighting: 5, strength: 3, agility: 3 } })] });
  const on = simulate({ build: bld, runs: 600, seed: 5, policy: { friendly: makePolicy({ grappleWeight: 1 }), enemy: makePolicy({ grappleWeight: 0 }) } });
  const off = simulate({ build: bld, runs: 600, seed: 5, policy: { friendly: makePolicy({ grappleWeight: 0 }), enemy: makePolicy({ grappleWeight: 0 }) } });
  ok(on.winRate.friendly + on.winCI95 >= off.winRate.friendly - 0.02, `(2) grappling pays: ${(100 * on.winRate.friendly).toFixed(0)}% with vs ${(100 * off.winRate.friendly).toFixed(0)}% without grapple valuation`);
}

/* ------------------------------------------------------------------ (3) stalemate rule */
{
  registerPower("T-Loop", { offers: () => [{ id: "t-loop", label: "loop", cost: "full", kind: "control", targets: "enemy", range: [0, 1], score: () => 2, run: () => ({}) }] });
  const loop = () => ({ name: "T-Loop", level: "basic", boosts: [], limits: [] });
  const build = () => ({ map: mkMap(), combatants: [mk("a", "friendly", "A", { powers: [loop()], hp: 8, attrs: { fighting: 3, strength: 3 } }), mk("b", "enemy", "B", { powers: [loop()], hp: 8, attrs: { fighting: 3, strength: 3 } })] });
  const off = simulate({ build, runs: 60, seed: 3, policy: makePolicy({ stallDecay: 0, repeatDecay: 0, stallAttackBonus: 0 }), options: { maxRounds: 25 } });
  const on = simulate({ build, runs: 60, seed: 3, policy: makePolicy(), options: { maxRounds: 25 } });
  ok(off.winRate.draw > 0.5, `(3) without the stalemate rule a control loop draws (${(100 * off.winRate.draw).toFixed(0)}%)`);
  ok(on.winRate.draw < 0.1, `(3) with the rule the AI falls back to damage (${(100 * on.winRate.draw).toFixed(0)}% draws)`);
  // progress bookkeeping
  const a = mk("a", "friendly", "A"), b = mk("b", "enemy", "A"); const st = strict([a, b]);
  st.round = 1; eq(progressOf(st).stalled, 0, "(3) stalled = 0 at the start");
  st.round = 4; eq(progressOf(st).stalled, 3, "(3) three rounds without a new Health low");
  b.health.value -= 2; eq(progressOf(st).stalled, 0, "(3) a new Health low is progress");
  st.round = 6; b.health.value += 2; eq(progressOf(st).stalled, 2, "(3) healing back is not progress");
  b.health.value -= 1; eq(progressOf(st).stalled, 2, "(3) damage that only undoes the healing is not progress either");
  // the engine option
  const sa = mk("sa", "friendly", "A", { armor: 9, hp: 5 }), sb = mk("sb", "enemy", "A", { armor: 9, hp: 5 });
  const s2 = createState({ map: mkMap(), combatants: [sa, sb], seed: 1, options: { log: false, stalemateRounds: 4, strict: true }, policy: makePolicy() });
  const res = runFight(s2);
  ok(res.winner === "draw" && res.outcome === "stalemate" && res.rounds <= 6, `(3) stalemateRounds: draw with outcome stalemate after ${res.rounds} rounds`);
  const sc = mk("sc", "friendly", "A", { armor: 9, hp: 5 }), sd = mk("sd", "enemy", "A", { armor: 9, hp: 5 });
  const s3 = createState({ map: mkMap(), combatants: [sc, sd], seed: 1, options: { log: false, maxRounds: 7 }, policy: makePolicy() });
  const r3 = runFight(s3); ok(r3.rounds === 7 && r3.outcome === "stalemate", "(3) default: runs to the cap, the draw is labelled stalemate");
  // repeating the same non-progress action loses value: a loop offer is not chosen forever (the fighter can hurt the target)
  const rp = mk("rp", "friendly", "A", { powers: [loop()] }); const s4 = strict([rp, mk("rq", "enemy", "A")]);
  const seq = []; for (let i = 0; i < 6; i++) { s4.round = 1 + i; const c = pol(s4, rp).chooseAction(s4, rp); seq.push(c?.offer.id); rp.turn.full = 1; rp.turn.quick = 1; }
  ok(seq.includes("slugfest"), `(3) the AI leaves the loop and attacks: ${seq.join(",")}`);
}

/* ------------------------------------------------------------------ (4) initiative / tempo */
{
  // the deck is redrawn EVERY round: P(the last actor of round n acts first in round n+1) is 1/2 for two combatants, not a carry-over
  const r = rng(77); let same = 0; const n = 4000;
  for (let i = 0; i < n; i++) {
    const a = {}, b = {};
    const o1 = drawOrder(r, [{ members: [a] }, { members: [b] }]), o2 = drawOrder(r, [{ members: [a] }, { members: [b] }]);
    if (o1[1].members[0] === o2[0].members[0]) same++;
  }
  near(same / n, 0.5, 0.03, "(4) last actor of a round acts first in the next one with probability 1/2 (fresh draw each round)");
  // two equal duelists 2 zones apart, no surprise: the sides are symmetric (the first mover is random)
  const build = () => ({ map: mkMap(), combatants: [mk("a", "friendly", "A", { attrs: { fighting: 4, strength: 4 } }), mk("b", "enemy", "C", { attrs: { fighting: 4, strength: 4 } })] });
  const sym = simulate({ build, runs: 1500, seed: 21, policy: makePolicy() });
  ok(sym.winRate.friendly + sym.winRate.enemy > 0.9, "(4) the duel is decisive");
  near(sym.winRate.friendly, sym.winRate.enemy, 0.07, "(4) open-map duel without surprise is symmetric");
}

{
  // tempo, documented in dev/tactics-notes.md: with a surprise attack at distance 2 the surprised side acts last in round 1, so the aggressor has to close in
  // and the surprised side strikes first. This is the rules (no readied actions), not a bug: it is measured here so a change in the core is noticed.
  const mkMap3 = () => mkMap();
  const bd = () => ({ map: mkMap3(), combatants: [mk("a", "friendly", "A", { attrs: { fighting: 4, strength: 4 } }), mk("b", "enemy", "C", { attrs: { fighting: 4, strength: 4 } })] });
  const sur = simulate({ build: bd, runs: 3000, seed: 9, policy: makePolicy(), options: { surprise: { side: "enemy" } } });
  ok(sur.winRate.enemy >= sur.winRate.friendly - sur.winCI95, `(4) tempo: the surprised enemy at distance 2 is not worse off (${(100 * sur.winRate.enemy).toFixed(1)}% vs ${(100 * sur.winRate.friendly).toFixed(1)}%)`);
}

done("test-tactics-tuning");
