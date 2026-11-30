// run: node engine/test/test-crits.mjs  (ch.4 Critical Injuries, Multiple Crits, Rallying)
import { ok, eq, done } from "./testkit.mjs";
import { CRIT_TABLE, resolveCrit, critPenalty, canRally, isDying, isUnconscious } from "../crits.mjs";
eq(resolveCrit(3, [{ n: 6 }]).n, 7, "book example: battered 6 + roll 3 (+1 = 4) -> crushed arm 7");
eq(resolveCrit(3, [{ n: 6 }]).id, "crushed-arm", "named crushed arm");
eq(resolveCrit(5, []).n, 5, "no previous crit: as rolled");
eq(resolveCrit(5, [{ n: 2 }]).n, 6, "+1 per previous crit");
eq(resolveCrit(1, [{ n: 2 }, { n: 4 }]).n, 5, "two crits: roll 1 +2 = 3 <= worst 4 -> 5");
eq(resolveCrit(40, []).n, 13, "13+ is the top of the table");
eq(resolveCrit(20, [], 9).n, 9, "graphic cap");
eq(resolveCrit(0, []).n, 1, "floor at 1");
const c = { crits: [{ n: 2 }, { n: 4 }] };
eq(critPenalty(c, "fighting"), 2, "worst modifier only, not cumulative"); eq(critPenalty(c, "presence"), 0, "other attributes untouched");
eq(critPenalty({ crits: [{ n: 11 }] }, "reason"), 2, "skewered: all attributes -2"); eq(critPenalty({ crits: [{ n: 8 }] }, "strength"), 1, "crushed leg: -1 die");
ok(canRally({ crits: [{ n: 8 }] }) && !canRally({ crits: [{ n: 9 }] }), "rally only below the cracked skull");
ok(isDying({ crits: [{ n: 10 }] }) && isUnconscious({ crits: [{ n: 9 }] }), "dying / unconscious flags");
ok(CRIT_TABLE[12].dead && CRIT_TABLE[13].dead && !CRIT_TABLE[11].dead, "12+ is death");
done("test-crits");
