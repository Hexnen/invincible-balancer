/* High-power A/B mode (AB_RUNS_HI=12000 node engine/test/test-scenarios-mod-talents.mjs): the same seeded fights as the default A/B, but N seeds per side,
   spread over all CPU cores with worker_threads. Seeds 1..2000 are the default run (reported separately as "def"), the rest is split into chunks. */
import { Worker } from "node:worker_threads";
import os from "node:os";
import { fileURLToPath } from "node:url";

const DEF = 2000;
const merge = (xs) => xs.reduce((s, x) => ({ n: s.n + x.n, win: s.win + x.win, rounds: s.rounds + x.rounds, sum: s.sum + x.sum, sq: s.sq + x.sq }), { n: 0, win: 0, rounds: 0, sum: 0, sq: 0 });
export function summarize(w, b) {
  const N = w.n, mw = w.sum / w.n, mb = b.sum / b.n;
  const vw = (w.sq - w.n * mw * mw) / Math.max(1, w.n - 1), vb = (b.sq - b.n * mb * mb) / Math.max(1, b.n - 1);
  const se = Math.sqrt(vw / w.n + vb / b.n), d = mw - mb;
  const pw = w.win / w.n, pb = b.win / b.n, sew = Math.sqrt(pw * (1 - pw) / w.n + pb * (1 - pb) / b.n), dw = pw - pb;
  return { N, withMargin: mw, baseMargin: mb, delta: d, se, z: se > 0 ? d / se : 0, withWin: pw, baseWin: pb, dWin: dw, zWin: sew > 0 ? dw / sew : 0, withRounds: w.rounds / w.n, baseRounds: b.rounds / b.n };
}

/* indexes: item indexes of ITEMS to measure; returns Map idx -> { hi, def } (summaries of N seeds and of the first 2000) */
export async function abHi(indexes, N, onProgress) {
  const nW = Math.max(1, Math.min(os.cpus().length, 32));
  const file = fileURLToPath(new URL("./ab-hi-worker.mjs", import.meta.url));
  const jobs = [];
  const rest = Math.max(0, N - DEF), chunks = Math.max(1, Math.ceil(rest / 2500));
  for (const idx of indexes) {
    jobs.push({ idx, from: 1, to: Math.min(DEF, N), tag: "def" });
    for (let c = 0; c < chunks && rest > 0; c++) jobs.push({ idx, from: DEF + 1 + Math.floor(rest * c / chunks), to: DEF + Math.floor(rest * (c + 1) / chunks), tag: "rest" });
  }
  const parts = new Map();
  let next = 0, done = 0;
  await new Promise((resolve, reject) => {
    const pool = [];
    const feed = (wk) => { if (next < jobs.length) wk.postMessage(jobs[next++]); else { wk.terminate(); if (++finished === pool.length) resolve(); } };
    let finished = 0;
    for (let i = 0; i < nW; i++) {
      const wk = new Worker(file);
      pool.push(wk);
      wk.on("message", (m) => {
        const p = parts.get(m.idx) ?? { def: [], rest: [] };
        p[m.tag].push(m); parts.set(m.idx, p);
        done++; onProgress?.(done, jobs.length);
        feed(wk);
      });
      wk.on("error", reject);
      feed(wk);
    }
  });
  const out = new Map();
  for (const [idx, p] of parts) {
    const all = [...p.def, ...p.rest];
    out.set(idx, { hi: summarize(merge(all.map((x) => x.w)), merge(all.map((x) => x.b))), def: summarize(merge(p.def.map((x) => x.w)), merge(p.def.map((x) => x.b))) });
  }
  return out;
}
