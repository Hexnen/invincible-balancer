// run: node engine/test/test-corpus.mjs [--runs 200] [--ref-runs 100] [--seed 1] [--only "Name"] [--no-write]
// Validates the whole book corpus (64 heroes/villains + 81 NPCs/creatures/minions/vehicles/challenges) through the adapter and the engine and writes dev/corpus-report.md.
// Exit code 1 on: adapter exception, engine exception, NaN / negative numbers, a fight that does not terminate. Win-rate findings are reported, not failures.
import fs from "node:fs";
import { actorToCombatant } from "../adapter.mjs";
import { buildCorpus, runBatch, mirrorBuild, versusBuild, challengeBuild } from "./corpus.mjs";
import { coverage } from "../effects/index.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const RUNS = +arg("runs", 200), REF_RUNS = +arg("ref-runs", 100), SEED = +arg("seed", 1), ONLY = arg("only", null), WRITE = !process.argv.includes("--no-write");
const t0 = Date.now();
const corpus = buildCorpus();
const { index } = corpus;
const reg = coverage();
const pct = (x) => `${(100 * x).toFixed(0)}%`;
const md = [];

/* ------------------------------------------------------------------ 1. conversion */
const unmatched = new Map(), inferred = new Map(), customGear = new Map(), inertGear = new Map();
const addTo = (m, k, who) => { const e = m.get(k) ?? new Set(); e.add(who); m.set(k, e); };
const itemsOf = new Map(); // actor name -> ["power:Flight", ...]
let convErrors = 0, convCount = 0;
const kindCount = {};
for (const { a } of corpus.all) {
  kindCount[a.type] = (kindCount[a.type] ?? 0) + 1;
  try {
    const c = actorToCombatant(a, { index, state: "full", id: a._id, side: "friendly" });
    convCount++;
    for (const u of c.adapter.unmatched) addTo(unmatched, `${u.kind}:${u.name}${u.orphan ? " (orphan boost/limit)" : ""}`, a.name);
    for (const l of c.adapter.inferredLevels) addTo(inferred, l, a.name);
    for (const g of c.adapter.customGear) addTo(customGear, g, a.name);
    for (const g of c.adapter.inertGear) addTo(inertGear, g, a.name);
    const list = [];
    for (const p of c.powers) { list.push(`power:${p.name}`); for (const b of p.boosts) list.push(`boost:${b}`); for (const l of p.limits) list.push(`limit:${l}`); }
    for (const t of new Set(c.talents)) list.push(`talent:${t}`);
    for (const d of c.drawbacks) list.push(`drawback:${d.name}`);
    for (const g of c.gear) if (g.name !== "__adapter") list.push(`gear:${g.name}`);
    itemsOf.set(a.name, list);
  } catch (e) { convErrors++; console.log("CONVERT FAIL", a.name, e.stack); }
}

/* ------------------------------------------------------------------ 2. fights (jobs) */
/* A job is one fight series: an actor mirrored, an actor vs a reference opponent, or a challenge. run(exclude) -> aggregate. */
const isProp = (a) => !["vehicle", "challenge"].includes(a.type) && Object.values(a.system.attributes ?? {}).every((x) => !x.value) && !a.system.derived?.health?.value;
const REFS = ["Thug", "Shocktroopers", "Demon", "Invincible", "Thragg"];
const refActor = (n) => { const a = corpus.all.find((x) => x.a.name === n)?.a; if (!a) throw new Error(`reference opponent ${n} not in the corpus`); return a; };
const jobs = [];
for (const { a, group } of corpus.all) {
  if (ONLY && a.name !== ONLY) continue;
  if (isProp(a)) continue;
  jobs.push({ label: a.name, a, group, kind: a.type === "challenge" ? "challenge" : "mirror", runs: RUNS, items: itemsOf.get(a.name) ?? [],
    build: (ex) => (a.type === "challenge" ? challengeBuild(a, index) : mirrorBuild(a, index, { exclude: ex })) });
}
if (REF_RUNS > 0) for (const a of corpus.heroes) {
  if (ONLY && a.name !== ONLY) continue;
  for (const rn of REFS) {
    if (rn === a.name) continue;
    const o = refActor(rn);
    jobs.push({ label: `${a.name} vs ${rn}`, a, ref: rn, kind: "vs", runs: REF_RUNS, items: [...new Set([...(itemsOf.get(a.name) ?? []), ...(itemsOf.get(rn) ?? [])])],
      build: (ex) => versusBuild(a, o, index, { exclude: ex }) });
  }
}
const exceptions = new Map(), modelErr = new Map(), nans = new Map(), missing = new Map();
const note = (m, key, actor, ex, n = 1) => { const e = m.get(key) ?? { n: 0, actors: new Set(), example: ex }; e.n += n; e.actors.add(actor); m.set(key, e); };
const excCount = (agg) => [...agg.exceptions.values()].reduce((s, e) => s + e.n, 0);
let nonTerminating = 0;
const run = (j, ex = [], runs = j.runs) => runBatch({ build: j.build(ex), runs, seed: j.kind === "vs" ? SEED + 17 : SEED });
for (const j of jobs) {
  const agg = run(j);
  j.agg = agg;
  for (const [k, v] of agg.exceptions) note(exceptions, k, j.label, v.example, v.n);
  for (const [k, v] of agg.modelErrors) note(modelErr, k, j.label, v.example, v.n);
  for (const [k, v] of agg.nan) note(nans, k, j.label, v.example, v.n);
  for (const m of agg.missing) note(missing, m, j.label, m, 1);
  if (agg.completed + excCount(agg) !== j.runs) nonTerminating++;
}

/* culprit search: for every exception cause, the candidate items are those shared by all affected series (or every item of the only one); a candidate is the culprit
   when leaving it out removes >= 90% of that cause in EVERY sampled affected series that carries it (precision), picking the candidate that covers the most series */
const culprits = new Map(); // item -> { causes:Set, series }
const seenCause = new Set();
const SAMPLE = 6, PROBE_RUNS = 60;
for (const j of jobs) {
  for (const [cause] of j.agg.exceptions) {
    if (seenCause.has(cause)) continue;
    seenCause.add(cause);
    const hitJobs = jobs.filter((x) => x.agg.exceptions.has(cause)).sort((x, y) => x.items.length - y.items.length);
    const sample = hitJobs.slice(0, SAMPLE);
    const base = new Map(sample.map((x) => [x, run(x, [], PROBE_RUNS).exceptions.get(cause)?.n ?? 0]));
    const cands = new Set(sample.flatMap((x) => x.items));
    const good = [];
    for (const item of cands) {
      if (item.startsWith("gear:__adapter")) continue;
      const carry = sample.filter((x) => x.items.includes(item) && base.get(x) > 0);
      if (!carry.length) continue;
      if (carry.every((x) => (run(x, [item], PROBE_RUNS).exceptions.get(cause)?.n ?? 0) <= 0.1 * base.get(x))) good.push({ item, covers: carry.length });
    }
    good.sort((x, y) => y.covers - x.covers);
    const best = good.filter((g) => g.covers === good[0]?.covers).map((g) => g.item);
    for (const item of best) { const e = culprits.get(item) ?? { causes: new Set(), series: sample[0].label, covers: good[0].covers + "/" + sample.length }; e.causes.add(cause); culprits.set(item, e); }
    if (!best.length) culprits.set(`(unknown, cause: ${cause.slice(0, 60)})`, { causes: new Set([cause]), series: sample[0].label, covers: "0" });
  }
}
/* final pass without the culprits: this is what the win-rate sections show (it reaches fights that were masked by the exceptions) */
const excludeAll = [...culprits.keys()].filter((k) => !k.startsWith("("));
const residual = new Map();
const rows = [], refRows = new Map();
for (const j of jobs) {
  const agg = excludeAll.length && excCount(j.agg) ? run(j, excludeAll) : j.agg;
  j.final = agg;
  for (const [k, v] of agg.exceptions) note(residual, k, j.label, v.example, v.n);
  const w = agg.wins, n = Math.max(1, agg.completed);
  if (j.kind === "vs") { const r = refRows.get(j.a.name) ?? { name: j.a.name, vs: {} }; r.vs[j.ref] = { win: w.friendly / n, draw: w.draw / n, rounds: agg.rounds / n }; refRows.set(j.a.name, r); }
  else rows.push({ name: j.a.name, type: j.a.type, group: j.group, win: w.friendly / n, draw: w.draw / n, enemy: w.enemy / n, rounds: agg.rounds / n, cap: agg.hitCap, excluded: excCount(j.agg) ? excludeAll.filter((x) => j.items.includes(x)) : [] });
}
const refRowsList = [...refRows.values()];

/* ------------------------------------------------------------------ 4. top offending items */
const offence = new Map();
const hit = (key, n, why) => { const e = offence.get(key) ?? { n: 0, why: new Set() }; e.n += n; e.why.add(why); offence.set(key, e); };
for (const [k, v] of modelErr) { const m = /^(\w+):(.*?)\.(\w+): /.exec(k); if (m) hit(`${m[1]}:${m[2]}`, v.n, `model error in ${m[3]}: ${k.split(": ").slice(1).join(": ").slice(0, 80)}`); }
for (const [k, v] of missing) hit(k.replace(/^gear:__adapter$/, "gear:__adapter"), v.actors.size * 100, "no effect model (state.missing)");
/* exceptions: the culprit items of the search above, scored with the exceptions they cause */
for (const [item, e] of culprits) {
  if (item.startsWith("(")) continue;
  const n = [...e.causes].reduce((s, c) => s + (exceptions.get(c)?.n ?? 0), 0);
  hit(item, n, `culprit of exception "${[...e.causes].map((c) => c.slice(0, 60)).join(" / ")}"`);
}
const hard = [...offence].sort((x, y) => y[1].n - x[1].n);
/* then items that are over-represented in anomalous mirror series (>95% / <5% / >20% draws): an association, not proof */
const realRows = rows.filter((r) => r.type !== "challenge" && r.type !== "vehicle");
const anomalous = realRows.filter((r) => r.win > 0.95 || r.win < 0.05 || r.draw > 0.2);
const freq = new Map(), freqAn = new Map();
for (const r of realRows) for (const it of new Set(itemsOf.get(r.name) ?? [])) freq.set(it, (freq.get(it) ?? 0) + 1);
for (const r of anomalous) for (const it of new Set(itemsOf.get(r.name) ?? [])) freqAn.set(it, (freqAn.get(it) ?? 0) + 1);
const assoc = [...freqAn].filter(([it, k]) => k >= 2 && !offence.has(it)).map(([it, k]) => [it, { n: k * (k / anomalous.length) / ((freq.get(it) ?? k) / realRows.length), why: new Set([`association only: carried by ${k} of ${anomalous.length} anomalous series, ${freq.get(it)} of ${realRows.length} combatants overall`]) }]).sort((x, y) => y[1].n - x[1].n);
const top = [...hard, ...assoc].slice(0, 20);

/* ------------------------------------------------------------------ report */
const sec = (t) => md.push("", `## ${t}`, "");
md.push("# Corpus validation report", "", `Generated by \`node engine/test/test-corpus.mjs\` (runs ${RUNS} mirror fights per actor, ${REF_RUNS} per hero/reference pairing, seed ${SEED}). Runtime ${((Date.now() - t0) / 1000).toFixed(1)} s. The book text is not quoted anywhere.`);
sec("1. Counts");
const heroesN = corpus.heroes.length, npcN = corpus.npcs.length;
md.push(`- Actors converted: ${convCount}/${heroesN + npcN} (heroes/villains file ${heroesN}, NPC file ${npcN}); adapter exceptions: ${convErrors}`, `- Actor types: ${Object.entries(kindCount).map(([k, v]) => `${k} ${v}`).join(", ")}`);
md.push(`- Registered models: powers ${reg.power.length}, talents ${reg.talent.length}, drawbacks ${reg.drawback.length}, boosts ${reg.boost.length}, limits ${reg.limit.length}, gear ${reg.gear.length} (incl. the pseudo gear __adapter)`);
const totalFights = jobs.reduce((s, j) => s + j.runs, 0);
md.push(`- Fights run: ${totalFights} (mirror ${rows.length} x ${RUNS}, hero vs reference ${refRowsList.length} x ${REFS.length - 1}-${REFS.length} x ${REF_RUNS}); refs: ${REFS.join(", ")}`);
const totExc = [...exceptions.values()].reduce((s, e) => s + e.n, 0), totMerr = [...modelErr.values()].reduce((s, e) => s + e.n, 0), totNan = [...nans.values()].reduce((s, e) => s + e.n, 0);
md.push(`- Engine exceptions: ${totExc}; model errors caught by the engine: ${totMerr}; NaN / negative values: ${totNan}; fights that did not terminate: ${nonTerminating}; fights that hit the round cap: ${rows.reduce((s, r) => s + r.cap, 0)}`);

sec("2. Unmatched item names (not in the catalog, left out of the combatant)");
if (!unmatched.size) md.push("none");
else { md.push("| Item | Actors |", "|---|---|"); for (const [k, v] of [...unmatched].sort()) md.push(`| ${k} | ${[...v].join(", ")} |`); }
md.push("", `Resolved by rule (no action needed): \`Name xN\` -> N copies, \`Major Protection\` -> Protection major, \`Immunity (Heat)\` -> Immunity with element, \`Reduced Range\` -> \`Reduced Range (Blast)\`, boosts/limits that point at the pack power id are re-attached by catalog id.`);
if (inferred.size) { md.push("", "Power levels inferred from the item text (the pack leaves the level field empty):", ""); const byLevel = {}; for (const [k, v] of inferred) byLevel[k] = v.size; md.push(Object.entries(byLevel).sort().map(([k, n]) => `${k} (${n})`).join(", ")); }
if (customGear.size) md.push("", `Custom gear mapped onto the closest table entry with its own numbers: ${[...customGear.keys()].sort().join(", ")}`);
if (inertGear.size) md.push("", `Inert gear dropped (no combat effect): ${[...inertGear.keys()].sort().join(", ")}`);

const group = (title, m, fmt) => {
  sec(title);
  if (!m.size) { md.push("none"); return; }
  md.push("| Count | Actors | Cause | Example |", "|---|---|---|---|");
  for (const [k, v] of [...m].sort((x, y) => y[1].n - x[1].n)) md.push(`| ${v.n} | ${v.actors.size} (${[...v.actors].slice(0, 3).join(", ")}${v.actors.size > 3 ? ", ..." : ""}) | ${k.replace(/\|/g, "/")} | ${fmt(v.example).replace(/\|/g, "/").replace(/\n/g, " ").slice(0, 200)} |`);
};
group("3a. Engine exceptions grouped by cause", exceptions, (e) => e);
sec("3a2. Culprit search (which item, left out, makes each exception cause disappear)");
if (!culprits.size) md.push("none"); else { md.push("| Item | Cause | Series covered | Example series |", "|---|---|---|---|"); for (const [k, v] of culprits) md.push(`| ${k} | ${[...v.causes].map((c) => c.replace(/[|]/g, "/")).join("; ")} | ${v.covers} | ${v.series} |`); }
md.push("", `Final pass (used by sections 4 and 5) leaves these items out for every series that threw: ${excludeAll.join(", ") || "none"}. Exceptions that remain after that: ${[...residual.values()].reduce((s, e) => s + e.n, 0)}${residual.size ? " (" + [...residual.keys()].map((k) => k.slice(0, 80)).join(" | ") + ")" : ""}.`);
group("3b. Model errors caught inside the engine (hook failures)", modelErr, (e) => e);
group("3c. NaN / negative values", nans, (e) => e);
sec("3d. Items without an effect model (state.missing)");
if (!missing.size) md.push("none"); else for (const [k, v] of missing) md.push(`- ${k}: ${v.actors.size} actors (${[...v.actors].slice(0, 6).join(", ")})`);

sec("4. Suspicious win rates (mirror fights: the actor against a copy of itself, 50% expected)");
const real = rows.filter((r) => r.type !== "challenge" && r.type !== "vehicle");
const susp = real.filter((r) => r.win > 0.95 || r.win < 0.05);
const sideBias = real.filter((r) => (r.win > 0.65 || r.win < 0.35) && !(r.win > 0.95 || r.win < 0.05));
const draws = real.filter((r) => r.draw > 0.2);
const slow = real.filter((r) => r.rounds > 12 || r.rounds < 1.2);
const avg = (k) => real.reduce((s, r) => s + r[k], 0) / Math.max(1, real.length);
md.push(`Mirror average over ${real.length} combatants: friendly (zone A) wins ${pct(avg("win"))}, enemy ${pct(avg("enemy"))}, draws ${pct(avg("draw"))}. An asterisk marks series where the culprit items of section 3a2 were left out.`);
const tbl = (list) => { md.push("| Actor | Type | Friendly | Enemy | Draw | Mean rounds |", "|---|---|---|---|---|---|"); for (const r of list) md.push(`| ${r.name}${r.excluded.length ? " *" : ""} | ${r.type} | ${pct(r.win)} | ${pct(r.enemy)} | ${pct(r.draw)} | ${r.rounds.toFixed(1)} |`); };
md.push("", "**> 95% or < 5% (a copy of itself should be about 50/50):**", "");
if (susp.length) tbl(susp); else md.push("none");
md.push("", "**Strong side bias (> 65% or < 35%):**", "");
if (sideBias.length) tbl(sideBias); else md.push("none");
md.push("", "**More than 20% draws (round cap 30):**", "");
if (draws.length) tbl(draws); else md.push("none");
md.push("", "**Mean fight length > 12 or < 1.2 rounds:**", "");
if (slow.length) tbl(slow); else md.push("none");
md.push("", "Challenge actors (reference heroes Ref Brawler + Ref Thinker vs the book challenge; friendly = challenge overcome):", "", "| Challenge | Overcome | Failed | Mean rounds |", "|---|---|---|---|");
for (const r of rows.filter((x) => x.type === "challenge")) md.push(`| ${r.name} | ${pct(r.win)} | ${pct(r.enemy + r.draw)} | ${r.rounds.toFixed(1)} |`);
md.push("", `Vehicles (${rows.filter((r) => r.type === "vehicle").length}) have attributes 0 and no weapons in the pack, so their mirror fights are draws by construction. Props with zero attributes and Health (${corpus.all.filter((x) => isProp(x.a)).map((x) => x.a.name).join(", ") || "none"}) are not fought.`);

sec("5. Heroes vs reference opponents (win % of the hero, full state, 1 v 1 / 1 v group)");
if (refRowsList.length) {
  md.push(`| Hero | ${REFS.join(" | ")} |`, `|---|${REFS.map(() => "---").join("|")}|`);
  for (const r of refRowsList) md.push(`| ${r.name} | ${REFS.map((n) => (r.vs[n] ? `${pct(r.vs[n].win)}${r.vs[n].draw > 0.1 ? ` (${pct(r.vs[n].draw)} draw)` : ""}` : "-")).join(" | ")} |`);
  const weakLoses = refRowsList.filter((r) => r.vs.Thug && r.vs.Thug.win < 0.5);
  const strongWins = refRowsList.filter((r) => r.vs.Thragg && r.vs.Thragg.win > 0.9);
  const noWins = refRowsList.filter((r) => Object.values(r.vs).filter(Boolean).every((v) => v.win < 0.05));
  const sureWins = refRowsList.filter((r) => Object.values(r.vs).filter(Boolean).every((v) => v.win > 0.95));
  md.push("", `- Loses more than half of the time to a Thug group: ${weakLoses.map((r) => `${r.name} (${pct(r.vs.Thug.win)})`).join(", ") || "none"}`, `- Beats Thragg more than 90% of the time: ${strongWins.map((r) => `${r.name} (${pct(r.vs.Thragg.win)})`).join(", ") || "none"}`, `- Wins < 5% against all references: ${noWins.map((r) => r.name).join(", ") || "none"}`, `- Wins > 95% against all references: ${sureWins.map((r) => r.name).join(", ") || "none"}`);
}

sec("6. Top 20 offending items");
if (!top.length) md.push("none (no model errors, no missing models, no exception suspects)");
else { md.push("| # | Item | Score | Why |", "|---|---|---|---|"); top.forEach(([k, v], i) => md.push(`| ${i + 1} | ${k} | ${Number.isInteger(v.n) ? v.n : v.n.toFixed(1)} | ${[...v.why].slice(0, 3).join("; ").replace(/\|/g, "/")} |`)); }

sec("7. Adapter reading choices");
md.push(
  "- Max Health / Resolve are BASE values ceil(sum/2); only actor-level effects on derived.health/resolve.bonus (Powerplex -2 Health) are added. Talent bonuses (Durable, Determined) come from the models' `prepare`.",
  "- The requested current (or full) Health / Resolve is applied by the pseudo gear model `__adapter`, which `prepare`s last and clamps to the final max. Without it `stat()` refills any bar above the base max.",
  "- The compendium actors store Health/Resolve value = full effective value (base + talents), so 'current' and 'full' agree for them.",
  "- Actor-level `system.derived.slugfest.bonus` (Omni-Man -4, Reanimen -2) is a dice modifier on slugfest rolls in the system, so it is passed as flags.adapterSlugfestDice and applied by `__adapter`'s diceBonus (not as Slugfest Damage).",
  "- Powers with an empty level are basic unless the item text gives a number (Blast/Distress Damage, Protection/Barrier/Defiance Armor, Strike +N, Signature Item +N dice).",
  "- Minions: book rule (count = current Health, 1 Health per member). `minionRule: \"system\"` caps at 10 and sets flags.systemMinionBonus (engine does not read it).",
  "- Huge: explicit flag `flags[\"invincible-balancer\"].huge`, token width >= 2, or an NPC named whale/elephant/sauropod/tyrannosaur/triceratops (the dump has no token sizes).",
  "- Speed: `system.initiativeKept` (absent from the dump, so 1). Quickness and Fast Reflexes are the models' business.",
  "- Live fight state (used actions, tracker order, conditions, critical-injury items, speed from the tracker entries) IS read when the scene scan passes `opts.live` / `startMidRound`; the stored-actor corpus has none of it. Karma is ignored. Resources: the stored value (models apply Windfall / Hard Times). See dev/state-input-notes.md.",
  "- Gear: table names (plural/case tolerant) keep the table model; custom weapons (knife, katana, blasters) borrow Sharp/Blunt melee weapon or Handgun as the model but keep the item's own Damage and range, and their own roll bonus is lost (the table bonus of the borrowed entry applies); armor items use the `bonus.armorProtection` value on the Kevlar vest model; radios, phones etc. are dropped.",
);

if (WRITE && !ONLY) fs.writeFileSync(new URL("../../dev/corpus-report.md", import.meta.url), md.join("\n") + "\n");
console.log(md.slice(0, 14).join("\n"));
console.log(`\nexceptions ${totExc}, model errors ${totMerr}, NaN ${totNan}, not terminating ${nonTerminating}, unmatched kinds ${unmatched.size}, suspicious ${susp.length}, runtime ${((Date.now() - t0) / 1000).toFixed(1)}s${WRITE && !ONLY ? " | wrote dev/corpus-report.md" : ""}`);
process.exit(convErrors || totExc || totNan || nonTerminating ? 1 : 0);
