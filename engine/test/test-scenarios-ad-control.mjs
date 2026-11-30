// run: node engine/test/test-scenarios-ad-control.mjs [--quick] [--report] [--only=attack,defense,control]
//   Real combat core + registerAll(): every power of the ATTACK / DEFENSE / CONTROL areas at every level, with boosts and limits.
//   (a) no exceptions / NaN  (b) offers appear and tactics choose them  (c) a measured effect equals the book number  (d) seeded duels: hero with the power vs the same hero without.
//   --quick = 300 duels per comparison instead of 2000.  --report = (re)write dev/scenario-report-ad-control.md from the measured numbers.
import fs from "node:fs";
import { REC, counts, RUNS } from "./scn-util.mjs";
import { modelErrors } from "../combat.mjs";
import { writeReport } from "./scn-report.mjs";

const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "").slice(7).split(",").filter(Boolean);
const parts = ["attack", "attack2", "defense", "control", "control2"].filter((p) => !only.length || only.includes(p) || only.includes(p.replace(/[0-9]+$/, "")));
const t0 = Date.now();
for (const p of parts) { const t = Date.now(); await import(`./scn-${p}.mjs`); console.log(`-- ${p} scenarios done in ${((Date.now() - t) / 1000).toFixed(1)}s`); }
const errs = modelErrors();
console.log(`model errors swallowed by the core: ${errs.length}${errs.length ? "\n  " + [...new Set(errs)].slice(0, 20).join("\n  ") : ""}`);
console.log(`test-scenarios-ad-control: ${counts.total - counts.fails}/${counts.total} passed (${RUNS} duels per comparison, ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
if (process.argv.includes("--report")) writeReport(fs, REC, { runs: RUNS, errs });
process.exit(counts.fails || errs.length ? 1 : 0);
