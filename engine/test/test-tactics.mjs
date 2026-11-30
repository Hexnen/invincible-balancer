// run: node engine/test/test-tactics.mjs
import { ok, eq, near, done, mk, mkState, script } from "./testkit.mjs";
import { makePolicy, pNet, pAtLeast, estimateAttack } from "../tactics.mjs";
import { pHit } from "../dice.mjs";
near(pNet(3, 0, 1), pHit(3), 1e-9, "no defense: P(net>=1) = pHit"); ok(pNet(3, 3, 1) < pNet(3, 1, 1), "more defense, fewer hits");
near(pNet(1, 1, 1), 5 / 36 * 0 + (1 / 6) * (5 / 6), 1e-9, "1 vs 1 dice: attacker needs a 6 while defender misses");
near(pAtLeast(4, 1), pHit(4), 1e-9, "pAtLeast");
const pol = makePolicy();
// pushes when a failure can become a success, not when already successful
const c = mk("c", "friendly", "A", { res: 5 }); const st = mkState([c, mk("e", "enemy", "A")], { policy: pol });
ok(pol.shouldPush(st, c, { sixes: 0, dice: [2, 3, 4, 5, 2], ones: 0 }, { need: 1, value: 3, kind: "attack" }), "push a failed attack with several re-rollable dice");
ok(!pol.shouldPush(st, c, { sixes: 1, dice: [2, 3], ones: 0 }, { need: 1 }), "no push when already successful");
ok(!pol.shouldPush(st, c, { sixes: 0, dice: [1, 1, 6][0] ? [1, 1] : [], ones: 2 }, { need: 1 }), "no push with nothing to re-roll");
// target choice: finishes the weak one
const h = mk("h", "friendly", "A", { attrs: { fighting: 6, strength: 6 } }), e1 = mk("e1", "enemy", "A", { hp: 30 }), e2 = mk("e2", "enemy", "A", { hp: 30 });
const s2 = mkState([h, e1, e2], { policy: pol }); e2.health.value = 2;
const ch = pol.chooseAction(s2, h); eq(ch.target.id, "e2", "focus fire on the low-Health target");
// keeps a quick action rather than banter when a strong enemy still acts
const est = estimateAttack(s2, h, e1, { kind: "slugfest", attr: "fighting", damage: 3 }); ok(est.exp > 0 && est.p1 <= 1, "estimate sane");
// flee probability
const n = mk("n", "enemy", "A", { kind: "npc" }); const s3 = mkState([mk("h2", "friendly", "A"), n], { policy: makePolicy({ fleeProb: { npc: 1 } }) }); ok(s3.policies.enemy.flee(s3, n), "flee probability parameter");
const maj = mk("m", "enemy", "A", { kind: "npc", flags: { major: true } }); ok(!s3.policies.enemy.flee(s3, maj), "major NPCs do not flee by default");
done("test-tactics");
