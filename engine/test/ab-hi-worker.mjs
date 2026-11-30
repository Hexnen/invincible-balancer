/* Worker of the high-power A/B mode (engine/test/ab-hi.mjs): runs seeds [from..to] of one item, both sides, returns raw sums. */
import { parentPort } from "node:worker_threads";
import { ITEMS } from "./mt-items.mjs";
import { SCEN } from "./mt-benefit.mjs";
import * as K from "./mt-kit.mjs";

const stat = (st, res) => res.healthLeft.friendly - res.healthLeft.enemy;
function side(f, from, to) {
  const a = K.many(to - from + 1, f, { stat, seedBase: from - 1 });
  let sq = 0; for (const v of a.vals) sq += v * v;
  return { n: a.n, win: a.win, rounds: a.rounds, sum: a.extra, sq };
}
parentPort.on("message", ({ idx, from, to, tag }) => {
  const it = ITEMS[idx], scen = SCEN[it.scen];
  const f1 = scen(it.with, it.x), f0 = scen(it.without, it.x);
  parentPort.postMessage({ idx, tag, w: side(f1, from, to), b: side(f0, from, to) });
});
