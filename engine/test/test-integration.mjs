// run: node engine/test/test-integration.mjs  (all areas registered together, names checked against the catalog)
import fs from "node:fs";
import { registerAll } from "../effects/index.mjs";
const cat = JSON.parse(fs.readFileSync(new URL("../../data/catalog.json", import.meta.url)));
let cov; try { cov = registerAll(); } catch (e) { console.log("FAIL register:", e.message); process.exit(1); }
const kinds = { power: "powers", talent: "talents", drawback: "drawbacks", boost: "boosts", limit: "limits" };
let fail = 0;
for (const [k, key] of Object.entries(kinds)) {
  const names = new Set(cat[key].map((i) => i.name));
  const reg = new Set(cov[k]);
  const missing = [...names].filter((n) => !reg.has(n));
  const unknown = [...reg].filter((n) => !names.has(n));
  console.log(`${k}: catalog ${names.size}, registered ${reg.size}, missing ${missing.length}, unknown ${unknown.length}`);
  if (missing.length) { fail++; console.log("  missing:", missing.join(", ")); }
  if (unknown.length) console.log("  not in catalog:", unknown.join(", "));
}
console.log(`gear registered: ${cov.gear.length}`);
process.exit(fail ? 1 : 0);
