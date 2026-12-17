/* Test runner of the balancer (dev only, not part of the module runtime). Run from anywhere:
     npm test                      short suite (default)
     npm run test:long             short suite + the long ones (corpus, full power scenarios, mod/talents A/B)
     node engine/test/run.mjs [--long] [--only=name,name]
   Every test is its own Node process (they call process.exit); they run one after another because test-model has timing asserts that fail under load.
   Tests that read data/raw/*.json or data/book/*.md need those gitignored files (a fresh clone lacks them). */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const here = fileURLToPath(new URL(".", import.meta.url)), root = join(here, "..", "..");
const SHORT = [
  "test-adapter", "test-advisor", "test-combat", "test-core-fixes", "test-crits", "test-dice", "test-effect-errors", "test-gaps", "test-initiative", "test-integration",
  "test-model", "test-sim", "test-tactics", "test-tactics-tuning", "test-targeting", "test-zones",
  "effects/test-attack-defense", "effects/test-control", "effects/test-fixes", "effects/test-modification-movement-sensory", "effects/test-talents-drawbacks-gear",
  "scripts/test-app", "scripts/test-scan", "scripts/test-worker-adapter",
  ["test-scenarios-ad-control", "--quick"]
].map((t) => [].concat(t));
const LONG = [
  ["test-corpus", "--no-write"],               // whole book corpus; without --no-write it rewrites dev/corpus-report.md
  ["test-scenarios-ad-control"],               // full run (replaces the --quick one)
  ["test-scenarios-mod-talents"]               // A/B 2000 seeds per side; rewrites dev/scenario-report-mod-talents.md
];
const long = process.argv.includes("--long");
const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "").slice(7).split(",").filter(Boolean);
let list = long ? [...SHORT.filter(([n]) => n !== "test-scenarios-ad-control"), ...LONG] : SHORT;
if (only.length) list = [...SHORT, ...LONG].filter(([n]) => only.some((o) => n.endsWith(o)));
const results = [];
for (const [name, ...args] of list) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [join(here, name + ".mjs"), ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const out = r.stdout ?? "", lines = out.split(/\r?\n/).filter(Boolean);
  const fails = lines.filter((l) => /^FAIL\b/.test(l));
  const rec = { name: [name, ...args].join(" "), code: r.status, last: lines.at(-1) ?? "", s: ((Date.now() - t0) / 1000).toFixed(1) };
  results.push(rec);
  console.log(`${rec.code === 0 ? "pass" : "FAIL"}  ${rec.name.padEnd(48)} ${rec.s.padStart(6)}s  ${rec.last.slice(0, 120)}`);
  if (rec.code !== 0) { for (const f of fails.slice(0, 20)) console.log("      " + f.slice(0, 200)); if (r.stderr) console.log(r.stderr.split("\n").slice(-15).map((l) => "      " + l).join("\n")); }
}
const bad = results.filter((r) => r.code !== 0);
console.log(`\n${results.length - bad.length}/${results.length} test files passed${bad.length ? `; failed: ${bad.map((r) => r.name).join(", ")}` : ""}`);
process.exit(bad.length ? 1 : 0);
