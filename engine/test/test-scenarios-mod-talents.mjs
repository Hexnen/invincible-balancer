// run: node engine/test/test-scenarios-mod-talents.mjs   (AB_RUNS=2000 seeds per side by default; AB_RUNS=300 for a quick run)
// high power: AB_RUNS_HI=12000 node engine/test/test-scenarios-mod-talents.mjs   (re-measures every A/B row with that many seeds per side on all CPU cores, asserts the "hi" expectations of engine/test/mt-items.mjs
//             and writes the table into dev/small-effects-notes.md; about 5 minutes on 20 cores, not part of the default run)
/* Scenario suite of the modification / movement / sensory powers, all talents, drawbacks and gear, run on the REAL combat core with registerAll().
   Parts: (1) per-item concrete measurements with the book's numbers (scn-powers*.mjs, scn-talents.mjs, scn-gear.mjs),
          (2) a smoke fight of EVERY item (no exceptions / NaN, hooks and offers fire),
          (3) 2000 seeded A/B fights: the item must beat the same subject without it (drawbacks must not),
   and writes dev/scenario-report-mod-talents.md. */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as K from "./mt-kit.mjs";
import * as P from "./mt-powers.mjs";
import * as P2 from "./mt-powers2.mjs";
import * as TL from "./mt-talents.mjs";
import * as G from "./mt-gear.mjs";
import { ITEMS } from "./mt-items.mjs";
import { SCEN, ab, fmt } from "./mt-benefit.mjs";
import { FIXED, REMAINING } from "./mt-fixed.mjs";
import { abHi } from "./ab-hi.mjs";
import { POWER_MODELS, BOOST_NAMES, LIMIT_NAMES } from "../effects/modification-movement-sensory.mjs";
import { TALENT_NAMES, DRAWBACK_NAMES, GEAR_NAMES, GENERIC_BOOSTS, GENERIC_LIMITS } from "../effects/talents-drawbacks-gear.mjs";

const { C, POW, sim, line, makePolicy, check, measure, entry, REPORT, getModel, modelErrors, finite } = K;
const here = dirname(fileURLToPath(import.meta.url));
const AB_RUNS = +(process.env.AB_RUNS ?? 2000);
const AB_RUNS_HI = +(process.env.AB_RUNS_HI ?? 0);
const t0 = Date.now();
const covFiles = ["../effects/modification-movement-sensory.coverage.json", "../effects/talents-drawbacks-gear.coverage.json"].map((f) => JSON.parse(fs.readFileSync(join(here, f), "utf8")));
const COVERAGE = Object.assign({}, ...covFiles);

/* ============================================================ (1) concrete measurements */
P.movementPowers(); P.sensoryAndModification();
P2.camoInvisDanger(); P2.duplicationSignatureTransformation(); P2.healingEtc(); P2.sensoryEtc();
TL.talentsPushing(); TL.talentsStats(); TL.talentsDice(); TL.talentsCritsInit(); TL.talentsInterrupts(); TL.talentsSupport();
G.drawbacks(); G.gear(); G.genericBoosts();
console.log(`measurements: ${K.counts().total} checks, ${K.counts().failed} failed (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

/* ============================================================ (2) smoke fight of every item */
const calls = new Map();
function instrument(kind, name) {
  const m = getModel(kind, name);
  if (!m || m.__instrumented) return;
  m.__instrumented = true;
  for (const k of Object.keys(m)) {
    if (typeof m[k] !== "function") continue;
    const f = m[k];
    m[k] = function (...a) { const key = `${kind}:${name}`; let o = calls.get(key); if (!o) calls.set(key, (o = {})); o[k] = (o[k] ?? 0) + 1; return f.apply(this, a); };
  }
}
const parentName = (kind, name) => { const m = getModel(kind, name); return m?.parent ?? m?.implementedIn?.replace(/^power:/, "") ?? null; };
const parentOf = (kind, name) => { const p = parentName(kind, name); return p ? `power:${p}` : null; };
const hasHooks = (kind, name) => { const m = getModel(kind, name); return !!m && Object.values(m).some((v) => typeof v === "function"); };
const LV = ["basic", "major", "massive", "monstrous"];
const dr = (name, note) => ({ name, note });
const DR_NOTE = { "Vulnerable": "slugfest", "Gear Dependent": { source: "x" }, "Power Loss": { source: "x" }, "Alternate Form": { source: "x" }, "Super Suit": { source: "x" } };
const DR_FLAGS = { "Phobic": { phobiaExposed: true }, "Reliant": { reliantStacks: 1 }, "Cursed": { curseActive: true }, "Alternate Form": { normalForm: true }, "Super Suit": { suitOff: true } };

const smokeItems = [];
for (const name of Object.keys(POWER_MODELS)) for (const lv of LV) smokeItems.push({ key: `power:${name}`, label: `${name} ${lv}`, opts: { powers: [POW(name, lv, [], [], { destination: "Z2", attribute: "fighting" })] } });
for (const [list, kind] of [[BOOST_NAMES, "boost"], [LIMIT_NAMES, "limit"]]) for (const name of list) {
  const parent = getModel(kind, name)?.parent; if (!parent) continue;
  for (const lv of ["basic", "monstrous"]) smokeItems.push({ key: `${kind}:${name}`, label: `${parent} ${lv} + ${name}`, opts: { powers: [POW(parent, lv, kind === "boost" ? [name] : [], kind === "limit" ? [name] : [], { destination: "Z2", attribute: "fighting" })] } });
}
for (const name of GENERIC_BOOSTS) { const par = parentName("boost", name) ?? "Strike"; smokeItems.push({ key: `boost:${name}`, label: `${par} + ${name}`, opts: { powers: [POW(par, "major", [name], par === "Protection" ? ["Activation"] : [])] } }); }
for (const name of TALENT_NAMES) smokeItems.push({ key: `talent:${name}`, label: name, opts: { talents: [name], gear: [{ name: "Handgun", kind: "weapon" }] } });
for (const name of DRAWBACK_NAMES) smokeItems.push({ key: `drawback:${name}`, label: name, opts: { drawbacks: [dr(name, DR_NOTE[name])], powers: [POW("Flight", "basic", [], [], { source: "x" })], flags: DR_FLAGS[name] } });
for (const name of GEAR_NAMES) smokeItems.push({ key: `gear:${name}`, label: name, opts: { gear: [{ name, kind: /vest|gear$|armor$/i.test(name) ? "armor" : "weapon" }] } });

const SETUPS = [
  /* duel on a street with a wall in the middle, enemy has a handgun */
  (sub, s) => ({ map: line(5, { walls: [1] }), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z4", { gear: [{ name: "Handgun", kind: "weapon" }] })] }),
  /* team: a hurt ally, a broken ally, two enemies one of them huge, an elevated one */
  (sub, s) => ({ map: line(4), cs: [C("s", "friendly", "Z0", sub), C("a1", "friendly", "Z0", { hpNow: 2, resNow: 1 }), C("a2", "friendly", "Z1", { hpNow: 0, resNow: 3 }), C("e1", "enemy", "Z3", { huge: true, hp: 14 }), C("e2", "enemy", "Z2", { alt: 1, armor: 1 })] }),
  /* one zone brawl against a brute with a grapple-happy AI, minions as a third enemy */
  (sub, s) => ({ map: line(2), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z0", { attrs: { strength: 7, fighting: 6 } }), C("m", "enemy", "Z1", { kind: "minions", minions: { count: 5 }, hp: 5 })] }),
];
const smoke = new Map();     // key -> { runs, exceptions: [], nan, offered:Set, chosen:Set, rounds }
let smokeRuns = 0;
for (const it of smokeItems) {
  const m = getModel(it.key.split(":")[0], it.key.slice(it.key.indexOf(":") + 1)); if (!m) { check(it.key, false, `no model registered for ${it.key}`); continue; }
  instrument(it.key.split(":")[0], it.key.slice(it.key.indexOf(":") + 1));
  for (const p of it.opts.powers ?? []) { instrument("power", p.name); for (const b of p.boosts ?? []) instrument("boost", b); for (const l of p.limits ?? []) instrument("limit", l); }
  const rec = smoke.get(it.key) ?? { runs: 0, exceptions: [], nan: 0, offered: new Set(), chosen: new Set(), rounds: 0, labels: new Set() };
  smoke.set(it.key, rec); rec.labels.add(it.label);
  for (let si = 0; si < SETUPS.length; si++) for (let seed = 1; seed <= 25; seed++) {
    try {
      const b = SETUPS[si](it.opts, seed);
      const pol = makePolicy();
      const orig = pol.chooseAction;
      pol.chooseAction = (st, c) => {
        if (c.id === "s") for (const o of st.api.offers(c, { all: true })) if (!o.builtin) rec.offered.add(o.id);
        const ch = orig(st, c);
        if (ch && c.id === "s" && !ch.offer.builtin) rec.chosen.add(ch.offer.id);
        return ch;
      };
      const st = sim(b.cs, { map: b.map, seed: seed * 7 + si, policy: pol, options: { maxRounds: 10 } });
      const res = K.runFight(st, pol);
      rec.runs++; smokeRuns++; rec.rounds += res.rounds;
      if (st.combatants.some((c) => !finite(c))) rec.nan++;
      if (res.rounds > 10) rec.exceptions.push("fight did not stop");
    } catch (e) { rec.exceptions.push(`${e.message} @${e.stack?.split("\n")[1]?.trim().slice(0, 90)}`); if (rec.exceptions.length > 3) break; }
  }
}
for (const [key, rec] of smoke) {
  const cov = COVERAGE[key];
  const mod = cov?.modelled ?? "full";
  check(key, rec.exceptions.length === 0, `smoke fights threw: ${rec.exceptions.slice(0, 2).join(" | ")}`);
  check(key, rec.nan === 0, "NaN / non-finite value after a fight");
  check(key, rec.runs > 0, "no smoke fight ran");
  const own = calls.get(key) ?? {}, par = calls.get(parentOf(key.split(":")[0], key.slice(key.indexOf(":") + 1))) ?? {};
  const fired = Object.keys(own).length + Object.keys(par).length;
  const [kk, nn] = [key.split(":")[0], key.slice(key.indexOf(":") + 1)];
  const parentHooks = parentName(kk, nn) ? hasHooks("power", parentName(kk, nn)) : false;
  if (mod !== "none" && (hasHooks(kk, nn) || parentHooks)) check(key, fired > 0, "no hook of the model (or of its parent power) ever ran");
  const a = Object.entries(own).map(([h, n]) => `${h}x${n}`).join(" ");
  measure(key, `smoke: ${rec.runs} fights, hooks ${a || "(marker, see parent)"}${rec.offered.size ? `; offers ${[...rec.offered].slice(0, 6).join(", ")}${rec.offered.size > 6 ? "..." : ""}` : ""}${rec.chosen.size ? `; used ${[...rec.chosen].slice(0, 6).join(", ")}` : ""}`);
}
check("engine", modelErrors().length === 0, `model errors recorded by the core: ${modelErrors().slice(0, 3)}`);
console.log(`smoke: ${smokeRuns} fights over ${smoke.size} items (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

/* ============================================================ (3) A/B fights, AB_RUNS seeds per side */
const abRows = [];
for (const it of ITEMS) {
  let r;
  try { r = ab(SCEN[it.scen], it.with, it.without, AB_RUNS, it.x); } catch (e) { check(it.key, false, `A/B run threw: ${e.message}`); continue; }
  abRows.push({ it, r });
  const txt = `A/B ${it.label} [${it.scen}${it.note ? ", " + it.note : ""}]: ${fmt(r)}`;
  measure(it.key, txt);
  if (it.expect === "benefit") check(it.key, r.delta > 0 && r.z > 1.64, `${it.label}: expected a measurable benefit (z>1.64), got ${fmt(r)}`);
  else if (it.expect === "weak") check(it.key, r.delta > 0, `${it.label}: expected a (small) benefit, got ${fmt(r)}`);
  else if (it.expect === "harm") check(it.key, r.delta < 0 || r.z < 0.5, `${it.label}: a drawback / limit must not help, got ${fmt(r)}`);
}
console.log(`A/B: ${abRows.length} comparisons x ${AB_RUNS} seeds x 2 (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
/* ---- optional high-power mode: same seeds (1..AB_RUNS_HI), all cores. Asserts: promoted "hi" rows are measurable, benefit rows are not negative, harm rows do not help. */
const hiRows = [];
if (AB_RUNS_HI > 0) {
  const tHi = Date.now();
  const res = await abHi(ITEMS.map((_, i) => i), AB_RUNS_HI);
  ITEMS.forEach((it, i) => {
    const h = res.get(i); if (!h) { check(it.key, false, `${it.label}: no high-power result`); return; }
    const r = h.hi; hiRows.push({ it, r, def: h.def });
    measure(it.key, `A/B hi (${AB_RUNS_HI} seeds) ${it.label} [${it.scen}]: ${fmt(r)}`);
    if (it.expect === "benefit") check(it.key, r.delta > 0 && r.z > 1.64, `${it.label}: at ${AB_RUNS_HI} seeds expected a benefit (z>1.64), got ${fmt(r)}`);
    else if (it.expect === "weak") check(it.key, r.delta > 0, `${it.label}: at ${AB_RUNS_HI} seeds expected a (small) benefit, got ${fmt(r)}`);
    else if (it.expect === "harm") check(it.key, r.delta < 0 || r.z < 0.5, `${it.label}: at ${AB_RUNS_HI} seeds a drawback / limit must not help, got ${fmt(r)}`);
    if (it.hi?.expect === "benefit") check(it.key, r.delta > 0 && r.z > 1.64, `${it.label}: high-power expectation (z>1.64 at ${AB_RUNS_HI} seeds), got ${fmt(r)}`);
  });
  console.log(`A/B high power: ${ITEMS.length} rows x ${AB_RUNS_HI} seeds x 2 on all cores (${((Date.now() - tHi) / 1000).toFixed(0)}s)`);
  writeSmallEffectsTable(hiRows, AB_RUNS_HI);
}

function writeSmallEffectsTable(rows, N) {
  const pct = (x) => (x * 100).toFixed(1) + "%";
  const cell = (s) => String(s).replace(/\|/g, "/");
  const line = (it, r, def, verdict) => `| ${cell(it.label)} | ${it.scen} | ${pct(r.withWin)} / ${pct(r.baseWin)} | ${r.delta.toFixed(2)} | ${r.z.toFixed(1)} | ${r.zWin.toFixed(1)} | ${r.N} | ${def.z.toFixed(1)} | ${cell(verdict)} |`;
  const head = "| item | scenario | win with / without | d Health | z (Health) | z (win) | seeds | z at default seeds | verdict |\n|---|---|---|---|---|---|---|---|---|";
  const verdictOf = (it, def) => {
    if (it.hi?.expect === "benefit") return `benefit, high power only (default z ${def.z.toFixed(1)} is below 1.64)`;
    if (it.hi?.expect === "negative") return `NEGATIVE: ${it.hi.note}`;
    if (it.hi?.expect === "none") return `no measurable effect: ${it.hi.note}`;
    if (it.hi?.expect === "helps") return `limit that helps, not harmful: ${it.hi.note}`;
    return it.expect;
  };
  const still = rows.filter(({ it }) => it.hi).map(({ it, r, def }) => line(it, r, def, verdictOf(it, def)));
  const promoted = rows.filter(({ it }) => !it.hi && it.wasSmall).map(({ it, r, def }) => line(it, r, def, "benefit (promoted; also passes at the default seed count)"));
  const signs = rows.filter(({ it }) => !it.hi && !it.wasSmall);
  const bad = signs.filter(({ it, r }) => (it.expect === "benefit" && !(r.delta > 0)) || (it.expect === "harm" && r.delta > 0 && r.z >= 0.5));
  const nBenefit = signs.filter(({ it }) => it.expect === "benefit").length, nHarm = signs.filter(({ it }) => it.expect === "harm").length;
  const list = (kind) => bad.filter(({ it }) => it.expect === kind).map(({ it, r }) => `${it.label} (d ${r.delta.toFixed(2)}, z ${r.z.toFixed(1)})`).join("; ") || "none";
  const file = join(here, "..", "..", "dev", "small-effects-notes.md");
  const start = "<!-- hi-table:start -->", end = "<!-- hi-table:end -->";
  let doc = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# Small effects at high power\n\n";
  if (!doc.includes(start)) doc += `\n${start}\n${end}\n`;
  const body = [start,
    `_Generated by \`AB_RUNS_HI=${N} node engine/test/test-scenarios-mod-talents.mjs\` on ${new Date().toISOString().slice(0, 10)}; do not edit between the markers._`, "",
    "### Rows that were neutral / weak and are now promoted to benefit (pass at the default seed count too)", "", head, ...promoted, "",
    "### Rows that stay neutral / weak (high-power verdict)", "", head, ...still, "",
    `### Sign check of the other rows at ${N} seeds`, "",
    `- ${nBenefit} benefit rows; zero, negative or not significant at high power: ${list("benefit")}.`,
    `- ${nHarm} harm rows (drawbacks / limits); helping at high power: ${list("harm")}.`, end].join("\n");
  fs.writeFileSync(file, doc.replace(start + doc.split(start)[1].split(end)[0] + end, () => body));
}

/* ============================================================ report */
const { total, failed } = K.counts();
const kindOrder = ["power", "boost", "limit", "talent", "drawback", "gear", "source", "engine"];
const keys = [...REPORT.keys()].sort((a, b) => kindOrder.indexOf(a.split(":")[0]) - kindOrder.indexOf(b.split(":")[0]) || a.localeCompare(b));
const statusOf = (key, e) => {
  const cov = COVERAGE[key];
  if (e.fails.length) return e.fails.some((f) => /exception|threw|NaN|no hook/.test(f)) ? "broken" : "partial";
  if (key === "power:Elongation") return "partial";       // model checks pass, but the default AI does worse with reach (finding below)
  if (cov?.modelled === "none") return "not simulated";
  if (cov?.modelled === "partial") return "partial";
  return "works";
};
const sum = { works: 0, partial: 0, broken: 0, "not simulated": 0 };
const rows = [];
for (const key of keys) {
  const e = REPORT.get(key), st = statusOf(key, e);
  sum[st] = (sum[st] ?? 0) + 1;
  const cov = COVERAGE[key];
  const remaining = [REMAINING[key], ...(cov?.ignored ?? [])].filter(Boolean).join("; ");
  rows.push(`### ${key} - ${st.toUpperCase()}\n` +
    `- checks: ${e.oks} passed, ${e.fails.length} failed${e.fails.length ? "\n  - FAILED: " + e.fails.slice(0, 6).join("\n  - FAILED: ") : ""}\n` +
    `- fixed: ${FIXED[key] || "nothing needed (worked against the real core as written)"}\n` +
    `- remaining: ${remaining || "-"}\n` +
    `- measured:\n${e.measured.map((m) => "  - " + m).join("\n") || "  - (no measurement)"}\n`);
}
const head = `# Scenario report: modification / movement / sensory powers, talents, drawbacks, gear

Generated by \`node engine/test/test-scenarios-mod-talents.mjs\` (${new Date().toISOString().slice(0, 10)}), real combat core + registerAll(), plain node.

- Concrete measurements + smoke + A/B: **${total} checks, ${failed} failed.**
- Smoke: ${smokeRuns} fights (75 per item: 3 maps x 25 seeds, default tactics policy, strict mode = every model exception is thrown) over ${smoke.size} items.
- A/B: ${abRows.length} comparisons, ${AB_RUNS} seeded fights per side (same seeds with and without the item), Health margin = Health left of my side minus Health left of the enemy, z = difference / standard error.
- Status counts: works ${sum.works}, partial ${sum.partial}, broken ${sum.broken}, not simulated ${sum["not simulated"]}.

Status rules: **works** = every check passed and the coverage file says the item is fully modelled; **partial** = passes but the model is documented partial (ignored list below) or a check failed softly; **broken** = exception / NaN / hook never fires; **not simulated** = no combat effect by design.

## Core changes made for this area (engine/combat.mjs, initiative.mjs; details in dev/integration-bugs.md)
moveZones = stress-free distance; critRoll hook with attacker + roll(); chooseInitiative (Fast Reflexes, Combat Veteran); attackPenalty read from the target; \`auto\` interrupts run at once (Camouflage / Invisibility); interrupt autoMiss / negate; result.cancelled; unaware attacker cannot be blocked/dodged; surprise penalty (spotPenalty, Stealthy); dynamic power disabling (disabledPowers / disabledSources at hook time); flags.grappleFree; holder's break-free roll tagged; counterattack against shooting only with Deflection; model stunts change the hit before it lands + zero-cost stunts; defense.for (Warning Call); model offers for broken heroes (Second Wind); noFlee; attacker put down by an interrupt cancels the attack; noRally; intangible = no attack offers; hazardImmune lists; trapped break-out data; adjustPushStress shape; roll info passthrough; noMoveThisRound reset.

## Findings for other owners (not fixed here)
- tactics.planMove values a move by the attack available AFTER it, not by the gain: a hero that can already attack (reach, ranged weapon) still spends its quick action on a pointless move and then cannot block. Visible as Elongation reach doing worse than plain melee at distance 1 and 3 in an even duel (+1.06 Health at distance 2).
- (resolved by the tactics rewrite) grapple valuation now grapples on a clear STRENGTH edge: the grapple items are measured in the \`wrestle\` scenario (STR 7 against a weak-STRENGTH skilled enemy) with the default policy, no grappleValue override.
- In open-map duels the side that acts LAST seems to get the first real strike (the first mover only closes the distance): a hero that is surprised (worst initiative) wins 59% against 50% unsurprised on a 3-zone street. Surprise items are therefore measured in a single zone.
- zones.canShoot refuses every shot when either shooter is sky high or in orbit (also same altitude): space weapons only work for slugfest-range 0/0 weapons.
- Boosts Impervious / Deadly Strike / Piercing Strike / Toxic Strike / Sudden Strike / Quick Blast are registered first by attack-defense.mjs; the talents-drawbacks-gear copies are shadowed (smoke-tested on their parent power only).

## Summary table
| item | status | checks |
|---|---|---|
${keys.map((k) => { const e = REPORT.get(k); return `| ${k} | ${statusOf(k, e)} | ${e.oks}/${e.oks + e.fails.length} |`; }).join("\n")}

## Items
`;
fs.writeFileSync(join(here, "..", "..", "dev", "scenario-report-mod-talents.md"), head + rows.join("\n"));
console.log(`report written: dev/scenario-report-mod-talents.md (${keys.length} items); ${total - failed}/${total} passed${failed ? `, ${failed} FAILED` : ""}; ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
