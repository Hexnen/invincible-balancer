// run: node engine/test/scripts/test-scan.mjs   (pure functions with mocked tokens / actors; no Foundry, no browser)
import fs from "node:fs";
import {
  scanScene, scanProblem, fighters, challengesOf, clusterPoints, linkZones, zoneLabel, altOf, sideOfDisposition, DISPOSITION, readCombat
} from "../../../scripts/scene-scan.mjs";
import { mergeSims, normalize, normalizeAdvice, advantageInfo, bandVerdict, headline } from "../../../scripts/results.mjs";
import { setTables, t } from "../../../scripts/lang.mjs";
import * as Settings from "../../../scripts/settings.mjs";

let fails = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (${JSON.stringify(a)} vs ${JSON.stringify(b)})`);
const near = (a, b, e, m) => ok(Math.abs(a - b) <= e, `${m} (${a} vs ${b})`);

/* ---------------- sides ---------------- */
eq([sideOfDisposition(1), sideOfDisposition(-1), sideOfDisposition(0), sideOfDisposition(-2)], ["friendly", "enemy", null, null], "dispositions: neutral and secret ignored by default");
eq([sideOfDisposition(0, { neutral: "friendly" }), sideOfDisposition(-2, { neutral: "enemy" }), sideOfDisposition(1, { neutral: "enemy" })], ["friendly", "enemy", "friendly"], "neutral toggle maps neutral/secret, never changes friendly");
eq([zoneLabel(0), zoneLabel(25), zoneLabel(26), zoneLabel(27)], ["A", "Z", "AA", "AB"], "zone labels");
eq([altOf(0), altOf(-5), altOf(5, 5), altOf(15, 5), altOf(100, 5), altOf(null)], [0, 0, 1, 1, 2, 0], "altitude from elevation");

/* ---------------- clustering ---------------- */
const P = (id, x, y) => ({ id, x, y });
let cl = clusterPoints([P("a", 0, 0), P("b", 2, 0), P("c", 4, 0), P("d", 20, 0)], 2.5);
eq(cl.map((c) => c.members.map((m) => m.id)), [["a", "b", "c"], ["d"]], "single linkage chains a-b-c, d apart");
cl = clusterPoints([P("a", 0, 0), P("b", 3, 0)], 2);
eq(cl.length, 2, "gap larger than the radius splits");
cl = clusterPoints([P("a", 0, 0), P("b", 3, 0)], 3);
eq(cl.length, 1, "distance equal to the radius joins");
eq(clusterPoints([], 3), [], "empty input");
eq(clusterPoints([P("a", 5, 5), P("b", 1, 1)], 1).map((c) => c.members[0].id), ["b", "a"], "clusters ordered left to right");
cl = clusterPoints([P("a", 0, 0), P("b", 10, 0), P("c", 20, 0)], 3);
const bd = linkZones(cl.map((c, i) => ({ ...c, id: zoneLabel(i) })), 3);
eq(bd.length, 2, "three far zones: spanning tree with two borders");
eq(linkZones(clusterPoints([P("a", 0, 0)], 3).map((c) => ({ ...c, id: "A" })), 3), [], "one zone has no borders");
const tri = linkZones([{ id: "A", members: [P("a", 0, 0)] }, { id: "B", members: [P("b", 5, 0)] }, { id: "C", members: [P("c", 2.5, 4)] }], 3);
eq(tri.length, 3, "close triangle adds the third border (gap <= 2 * radius)");

/* ---------------- mocked scene ---------------- */
const actor = (id, type, name, { hp = [5, 7], rs = [3, 4], statuses = [], src = {} } = {}) => ({
  id, name, type, img: `icons/${id}.png`, statuses: new Set(statuses),
  system: { derived: { health: { value: hp[0], max: hp[1] }, resolve: { value: rs[0], max: rs[1] } } },
  toObject() { return { _id: id, name, type, system: { attributes: {}, ...src }, items: [] }; }
});
let seq = 0;
const tok = (name, a, o = {}) => ({
  id: `t${++seq}`, name, actor: a, x: o.x ?? 0, y: o.y ?? 0, width: o.w ?? 1, height: o.h ?? 1, disposition: o.d ?? -1, hidden: !!o.hidden,
  elevation: o.elev ?? 0, texture: { src: `tokens/${name}.webp` }, regions: new Set(o.regions ?? [])
});
const scene = (tokens, extra = {}) => ({ id: "s1", name: "Rooftop", grid: { size: 100, distance: 5 }, tokens, regions: [], ...extra });

const A = (i) => 100 * i;   // grid square -> pixels
const tokens = [
  tok("Hero1", actor("h1", "superhero", "Hero1", { hp: [7, 9], rs: [2, 5], statuses: ["fastAction", "prone"] }), { x: A(0), y: A(0), d: 1 }),
  tok("Hero2", actor("h2", "superhero", "Hero2"), { x: A(2), y: A(0), d: 1 }),
  tok("Goon1", actor("g1", "npc", "Goon1", { hp: [4, 4] }), { x: A(12), y: A(0), d: -1 }),
  tok("Goon2", actor("g2", "npc", "Goon2"), { x: A(13), y: A(1), d: -1, elev: 10 }),
  tok("Mob", actor("m1", "minions", "Mob", { hp: [6, 10] }), { x: A(30), y: A(0), d: -1, hidden: true }),
  tok("Bystander", actor("b1", "npc", "Bystander"), { x: A(5), y: A(5), d: 0 }),
  tok("Spy", actor("s1", "npc", "Spy"), { x: A(6), y: A(5), d: -2 }),
  tok("Bomb", actor("c1", "challenge", "Bomb", { hp: [8, 8], rs: [4, 4] }), { x: A(8), y: A(0), d: -1 }),
  tok("Journalist", actor("j1", "journal-thing", "Journalist"), { x: A(1), y: A(1), d: 1 }),
  { id: "tz", name: "Empty", actor: null, x: 0, y: 0, disposition: -1 }
];
let r = scanScene(scene(tokens), { zoneRadius: 3 });
eq(r.items.map((i) => i.name), ["Hero1", "Hero2", "Goon1", "Goon2", "Mob", "Bomb"], "items: friendly + hostile (hidden included), neutral/secret/unknown type/no actor skipped");
eq(r.ignored.map((i) => `${i.name}:${i.reason}`), ["Bystander:neutral", "Spy:secret", "Journalist:type", "Empty:noActor"], "ignored reasons");
const byName = Object.fromEntries(r.items.map((i) => [i.name, i]));
eq([byName.Hero1.side, byName.Goon1.side, byName.Bomb.side], ["friendly", "enemy", "enemy"], "sides by disposition");
eq([byName.Hero1.kind, byName.Mob.kind, byName.Bomb.kind, byName.Goon1.kind], ["hero", "minions", "challenge", "npc"], "kinds by actor type");
eq(byName.Hero1.zone, byName.Hero2.zone, "two heroes 2 squares apart share a zone");
ok(byName.Goon1.zone !== byName.Hero1.zone, "goons far from heroes are another zone");
eq(byName.Goon1.zone, byName.Goon2.zone, "diagonal goons (1.4 squares) share a zone");
eq(r.zones.length, 4, "zones: heroes / bomb at 8 / goons at 12 / hidden mob at 30");
ok(byName.Bomb.zone !== byName.Hero1.zone && byName.Bomb.zone !== byName.Goon1.zone, "bomb at 8 squares is its own zone (radius 3)");
eq(byName.Goon1.alt + "," + byName.Goon2.alt, "0,1", "elevation -> altitude (10 units / 5 per square = 2 squares -> elevated)");
eq(byName.Hero1.state.health, { value: 7, max: 9 }, "CURRENT health from derived");
eq(byName.Hero1.state.resolve, { value: 2, max: 5 }, "CURRENT resolve from derived");
eq([byName.Hero1.state.usedFast, byName.Hero1.state.usedSlow, byName.Hero1.state.usedActions, byName.Hero1.state.statuses], [true, false, 1, ["prone"]], "used actions and conditions from statuses");
eq(byName.Hero1.actorData.system.derived.health.value, 7, "actor snapshot carries the prepared derived data");
{   // connectivity of the zone graph
  const seen = new Set([r.zones[0].id]); let grew = true;
  while (grew) { grew = false; for (const b of r.borders) { if (seen.has(b.a) !== seen.has(b.b)) { seen.add(b.a); seen.add(b.b); grew = true; } } }
  ok(seen.size === r.zones.length, "zone graph is connected");
}
eq(fighters(r).length + "," + challengesOf(r).length, "5,1", "fighters vs challenges split");
eq(scanProblem(r), null, "balanced scene has no problem");

r = scanScene(scene(tokens), { zoneRadius: 3, neutral: "friendly" });
ok(r.items.some((i) => i.name === "Bystander" && i.side === "friendly") && r.items.some((i) => i.name === "Spy" && i.side === "friendly"), "neutral toggle includes neutral and secret as friendly");
r = scanScene(scene(tokens), { includeHidden: false });
ok(!r.items.some((i) => i.name === "Mob") && r.ignored.some((i) => i.reason === "hidden"), "hidden tokens can be excluded");
r = scanScene(scene(tokens), { readActions: false });
eq(r.items[0].state.usedActions, 0, "reading used actions can be switched off");
r = scanScene(scene(tokens), { zoneRadius: 50 });
eq(r.zones.length, 1, "a huge radius makes one zone");
eq(r.borders, [], "one zone, no borders");

/* regions */
const reg = (name) => ({ name });
const rA = reg("zone:Rooftop"), rB = reg("zone:Stairs"), other = reg("Decor");
const rt = [
  tok("H", actor("h1", "superhero", "H"), { x: A(0), y: A(0), d: 1, regions: [rA, other] }),
  tok("H2", actor("h2", "superhero", "H2"), { x: A(15), y: A(0), d: 1, regions: [rA] }),
  tok("E", actor("e1", "npc", "E"), { x: A(2), y: A(0), d: -1, regions: [rB] }),
  tok("E2", actor("e2", "npc", "E2"), { x: A(40), y: A(0), d: -1 })
];
r = scanScene(scene(rt, { regions: [rA, rB, other] }), { zoneRadius: 3 });
eq(r.zoneSource, "regions", "regions used when zone:* exist");
const z = Object.fromEntries(r.items.map((i) => [i.name, i.zone]));
eq([z.H, z.H2, z.E], ["Rooftop", "Rooftop", "Stairs"], "region names become zones (even if tokens are far apart)");
ok(z.E2 !== "Rooftop" && z.E2 !== "Stairs", "a token outside every region is clustered by position");
r = scanScene(scene(rt, { regions: [rA, rB] }), { zoneSource: "grid", zoneRadius: 3 });
eq(r.zoneSource, "grid", "zoneSource grid ignores regions");
r = scanScene(scene(rt, { regions: [other] }), {});
eq(r.zoneSource, "grid", "no zone:* region -> grid clustering");

/* problems */
eq(scanProblem(scanScene(scene([]), {})), "empty", "problem: empty");
eq(scanProblem(scanScene(scene([tok("a", actor("h1", "superhero", "a"), { d: 1 })]), {})), "noEnemy", "problem: no enemy");
eq(scanProblem(scanScene(scene([tok("a", actor("g1", "npc", "a"), { d: -1 })]), {})), "noFriendly", "problem: no friendly");
eq(scanProblem(scanScene(scene([tok("a", actor("h1", "superhero", "a"), { d: 1 }), tok("c", actor("c1", "challenge", "c"), { d: 0 })]), { neutral: "enemy" })), null, "a challenge alone is something to face");
ok(scanScene(null, {}).items.length === 0, "no scene is an empty scan");
{   // a broken actor must not abort the scan
  const bad = actor("x1", "npc", "Bad"); bad.toObject = () => { throw new Error("boom"); };
  const rr = scanScene(scene([tok("Bad", bad, { d: -1 })]), {});
  ok(rr.items.length === 1 && rr.items[0].actorData.name === "Bad", "toObject failure falls back to a stub");
}
{   // missing derived data
  const bare = { id: "n", name: "Bare", type: "npc", statuses: new Set(), system: {}, toObject: () => ({ name: "Bare", type: "npc", system: {} }) };
  const rr = scanScene(scene([tok("Bare", bare, { d: -1 })]), {});
  eq(rr.items[0].state.health, null, "missing derived -> null health (the adapter decides)");
}

/* ---------------- results: merge, normalise ---------------- */
const mkSim = (runs, pf, mean, sd, dmg) => ({
  runs, winRate: { friendly: pf, enemy: 1 - pf, draw: 0 }, winCI95: 0, rounds: { mean, sd, hist: { 3: runs } },
  healthLost: { friendly: 2, enemy: 4 }, healthLeft: { friendly: 1, enemy: 0 }, deaths: { friendly: 0, enemy: 1 }, survivors: { friendly: 1, enemy: 0 },
  byId: { a: { name: "A", side: "friendly", pOut: 0.2, pBroken: 0.2, healthLost: 2, damageDealt: dmg }, b: { name: "B", side: "friendly", pOut: 0.1, pBroken: 0.1, healthLost: 1, damageDealt: 1 }, c: { name: "C", side: "enemy", pOut: 1, pBroken: 1, healthLost: 4, damageDealt: 3 } },
  outcomes: { x: 0.5 }, missing: ["m1"]
});
const m = mergeSims(mkSim(100, 0.6, 3, 1, 4), mkSim(300, 0.8, 5, 2, 8));
eq(m.runs, 400, "merge: runs add up");
near(m.winRate.friendly, 0.75, 1e-9, "merge: win rate is run-weighted");
near(m.rounds.mean, 4.5, 1e-9, "merge: mean rounds weighted");
near(m.rounds.sd, Math.sqrt((1 + 9) * 0.25 + (4 + 25) * 0.75 - 4.5 * 4.5), 1e-9, "merge: sd from pooled second moments");
eq(m.rounds.hist, { 3: 400 }, "merge: histograms add");
near(m.byId.a.damageDealt, 7, 1e-9, "merge: per token averages weighted");
eq(m.byId.a.name, "A", "merge: names kept");
eq(m.missing, ["m1"], "merge: missing deduped");
near(m.winCI95, 1.96 * Math.sqrt(0.75 * 0.25 / 400), 1e-9, "merge: CI from the merged rate");
eq(mergeSims(null, m), m, "merge with nothing returns the other");

const ns = normalize(m, "sim");
near(ns.advantage, 0.5, 1e-9, "normalize sim: advantage = friendly - enemy win rate");
eq([ns.tokens.a.role, ns.tokens.b.role], ["mvp", "weakest"], "normalize sim: MVP / weakest on a side of two");
eq(ns.tokens.c.role, null, "normalize sim: single enemy has no role");
near(ns.tokens.a.contribution + ns.tokens.b.contribution, 1, 1e-9, "normalize sim: contributions are shares of the side");
near(ns.tokens.a.risk, 0.2, 1e-9, "normalize sim: risk = pBroken");
// the real fast-model shape (engine/model.mjs rateEncounter)
const fast = normalize({ advantage: -0.4, pWin: 0.3, rounds: 4.2, sides: { friendly: { expHealthLost: 9 }, enemy: { expHealthLost: 5 } }, combatants: [{ id: "h", name: "H", side: "friendly", contribution: 0.7, pOut: 0.5, expHealthLost: 6 }, { id: "g", name: "G", side: "enemy", contribution: 1, pOut: 0.2, expHealthLost: 5 }], challenge: { pDone: 0.4 }, challengeNames: [{ id: "c1", name: "Bomb" }] }, "fast");
near(fast.advantage, -0.4, 1e-9, "normalize fast: advantage as given");
near(fast.win.friendly, 0.3, 1e-9, "normalize fast: pWin");
{ const fd = normalize({ advantage: 0.3, pWin: 0.55, pEnemy: 0.25, pDraw: 0.2, rounds: 3 }, "fast");
  ok(Math.abs(fd.win.draw - 0.2) < 1e-9 && Math.abs(fd.win.enemy - 0.25) < 1e-9, "normalize fast: pDraw stays a draw, pEnemy is the enemy share");
  eq(headline(fd, [0.65, 0.85]).verdictKey, headline(normalize({ winRate: { friendly: 0.55, enemy: 0.25, draw: 0.2 }, runs: 100 }, "sim"), [0.65, 0.85]).verdictKey, "normalize fast: same band verdict as a sim with the same shares (draw = half a win)"); }
eq([fast.healthLost.friendly, fast.rounds, fast.tokens.h.risk, fast.tokens.h.healthLost, fast.challenges[0].id, fast.challenges[0].p], [9, 4.2, 0.5, 6, "c1", 0.4], "normalize fast: sides, rounds, tokens, challenge");
eq(normalize(null), null, "normalize: null");
eq(normalize({ nothing: 1 }), null, "normalize: unknown shape is null, not a crash");
eq(advantageInfo(0.05).level, "even", "label even"); eq(advantageInfo(-0.25), { level: "slight", side: "enemy", pct: -25 }, "label slight enemy");
eq(advantageInfo(0.45).level, "clear", "label clear"); eq(advantageInfo(0.9).level, "crushing", "label crushing"); eq(advantageInfo(7).pct, 100, "advantage clamped");
eq([bandVerdict(0.5, [0.65, 0.85]), bandVerdict(0.7, [0.65, 0.85]), bandVerdict(0.9, [0.65, 0.85])], ["below", "inside", "above"], "band verdicts");
const adv = normalizeAdvice([{ rank: 2, text: "two", winAfter: 0.7 }, "plain", { key: "K", params: { a: 1 }, rank: 1, after: { winRate: 0.55 } }]);
eq(adv.map((a) => a.rank + ":" + (a.text ?? a.key)), ["1:K", "2:two", "2:plain"], "advice sorted by rank");
eq(normalizeAdvice({ suggestions: ["x"] }).length, 1, "advice accepts { suggestions }");
eq(normalizeAdvice(undefined), [], "advice: nothing -> empty");

setTables(en0(), en0());
function en0() { return JSON.parse(fs.readFileSync(new URL("../../../lang/en.json", import.meta.url), "utf8")); }
{
  const h0 = headline(null, [0.65, 0.85]);
  eq([h0.has, h0.pct, h0.label], [false, 0, "Not evaluated yet"], "headline: no result yet");
  const h1 = headline(normalize({ advantage: 0.5, pWin: 0.75, rounds: 3, runs: 0 }, "fast"), [0.65, 0.85]);
  eq([h1.pos, h1.neg, h1.side, h1.verdictKey, h1.win], [25, 0, "friendly", "inside", "75%"], "headline: fast result, bar fills the right half");
  ok(h1.label.startsWith("Heroes have a clear edge") && h1.label.endsWith("(+50)"), "headline label text");
  const h2 = headline(normalize(mergeSims(mkSim(100, 0.2, 3, 1, 4), mkSim(100, 0.2, 3, 1, 4)), "sim"), [0.65, 0.85], { partial: true, done: 200, total: 400 });
  eq([h2.neg, h2.verdictKey], [30, "below"], "headline: enemy edge fills the left half, below band");
  ok(h2.source.includes("200") && h2.source.includes("400"), "headline: partial source names progress");
  ok(h2.win.includes("20%") && h2.win.includes("±"), "headline: win with confidence interval");
}

/* ---------------- settings ---------------- */
eq(Settings.clean("runs", "5"), 200, "runs clamped to the minimum");
eq(Settings.clean("runs", 1e9), 50000, "runs clamped to the maximum");
eq(Settings.clean("runs", "abc"), 2000, "bad number -> default");
eq(Settings.clean("tactics", "weird"), "balanced", "bad choice -> default");
eq(Settings.clean("autoReevaluate", "on"), true, "checkbox value");
eq(Settings.get("runs"), 2000, "get() without Foundry returns the default");
eq(Settings.band("deadly"), [0.2, 0.45], "difficulty band");
ok(Settings.fields().every((f) => f.isNumber || f.isSelect || f.isBool), "every setting has a field type");

/* ---------------- localisation parity and key coverage ---------------- */
const here = new URL("../../../scripts/", import.meta.url), root = new URL("../../../", import.meta.url);
const en = JSON.parse(fs.readFileSync(new URL("lang/en.json", root), "utf8")), pl = JSON.parse(fs.readFileSync(new URL("lang/pl.json", root), "utf8"));
const plural = (k) => /.(one|few|many)$/.test(k);   // Polish has more CLDR plural forms than English (lang.mjs tn())
eq(Object.keys(en).sort(), Object.keys(pl).filter((k) => !plural(k) || k in en).sort(), "en.json and pl.json have the same keys (plural forms aside)");
ok(["IB.Scene.zones", "IB.Scene.ignored"].every((k) => ["one", "few", "many", "other"].every((f) => `${k}.${f}` in pl) && "${k}.other" && `${k}.other` in en && `${k}.one` in en), "plural keys: pl has one / few / many / other, en one / other");
ok(Object.entries(pl).every(([k, v]) => typeof v === "string" && v.length), "pl.json has no empty strings");
const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join();
ok(Object.keys(en).every((k) => ph(en[k]) === ph(pl[k])), "placeholders match between en and pl");
setTables(en, pl);
eq(t("IB.Card.zone", { zone: "B" }), "Strefa B", "t(): pl table, placeholders");
setTables(en, en);
eq(t("IB.Card.zone", { zone: "B" }), "Zone B", "t(): en table");
eq(t("IB.Not.There"), "IB.Not.There", "t(): unknown key falls back to the key");
{   // every literal key used in scripts / template exists; dynamic keys are expanded
  const src = fs.readdirSync(here).filter((f) => f.endsWith(".mjs") && !f.startsWith("test-")).map((f) => fs.readFileSync(new URL(f, here), "utf8")).join("\n") + fs.readFileSync(new URL("templates/balancer.hbs", root), "utf8");
  const lit = [...new Set([...src.matchAll(/["'`](IB\.[A-Za-z.]+[A-Za-z])["'`]/g)].map((x) => x[1]))];
  const miss = lit.filter((k) => !(k in en) && !(`${k}.other` in en));
  ok(miss.length === 0, `all ${lit.length} literal keys exist in en.json ${miss.join(",")}`);
  const dyn = ["Advantage.{level}.{side}", "Kind.{k}", "Role.{r}", "Side.{s}", "Verdict.{v}", "Scene.mode.{m}", "Problem.{p}"];
  const exp = (k) => k.replace("{level}", "slight").replace("{side}", "friendly");
  ok(["slight", "clear", "crushing"].every((l) => ["friendly", "enemy"].every((s) => `IB.Advantage.${l}.${s}` in en)), "all advantage labels exist");
  ok(["hero", "npc", "minions", "challenge", "vehicle"].every((k) => `IB.Kind.${k}` in en), "all kinds localised");
  ok(["inside", "above", "below"].every((k) => `IB.Verdict.${k}` in en), "all verdicts localised");
  ok(["empty", "noFriendly", "noEnemy"].every((k) => `IB.Problem.${k}` in en), "all scan problems localised");
  ok(Settings.SPEC.every((s) => `IB.Settings.${s.key}.Name` in en && `IB.Settings.${s.key}.Hint` in en && (s.choices ?? []).every((c) => `IB.Settings.${s.key}.${c}` in en)), "every setting has name, hint and choice labels");
  void dyn; void exp;
}
ok(fs.existsSync(new URL("templates/balancer.hbs", root)) && fs.existsSync(new URL("styles/balancer.css", root)), "template and stylesheet exist");
{   // module.json paths exist
  const mj = JSON.parse(fs.readFileSync(new URL("module.json", root), "utf8"));
  const paths = [...mj.esmodules, ...mj.styles, ...mj.languages.map((l) => l.path)];
  ok(paths.every((p) => fs.existsSync(new URL(p, root))), `module.json paths exist (${paths.length})`);
}

/* ---------------- bridge: degrades gracefully, and (when the engine is complete) runs a real chunked simulation ---------------- */
const Bridge = await import("../../../scripts/engine-bridge.mjs");
{ // winAfter is on the headline's scale (friendly + draw / 2), like the window's advice baseline
  const u = Bridge.uiSuggestion({ text: "x", after: { sim: 0.5, draw: 0.2 } }, 0, "en");
  ok(Math.abs(u.winAfter - 0.6) < 1e-9, `streamed suggestion: winAfter counts a draw as half a win (${u.winAfter})`);
  ok(Bridge.uiSuggestion({ text: "x", after: { sim: 0.5 } }, 0, "en").winAfter === 0.5 && Bridge.uiSuggestion({ text: "x" }, 0, "en").winAfter === null, "winAfter without draws / without after");
}
const st = await Bridge.status();
ok(typeof st.ok === "boolean" && Array.isArray(st.missing), "bridge.status() reports { ok, missing[] } instead of throwing");
console.log("     engine status:", JSON.stringify({ canFast: st.canFast, canSim: st.canSim, canAdvise: st.canAdvise, missing: st.missing.map((x) => x.name + (x.fn ? `:${x.detail}` : "")) }));
if (st.canSim) {
  const { loadHeroes, loadNpcs, loadCatalog } = await import("../corpus.mjs");
  Bridge.setCatalog(loadCatalog());
  const heroes = loadHeroes(), npcs = loadNpcs();
  const hero = heroes.find((h) => h.name === "Mark Grayson") ?? heroes[0], npc = npcs.find((a) => a.type === "npc") ?? npcs[0];
  const mockActor = (a, hp) => ({ id: a._id ?? a.name, name: a.name, type: a.type, img: "", statuses: new Set(), system: { derived: { health: { value: hp, max: hp }, resolve: { value: 3, max: 3 } } }, toObject: () => structuredClone(a) });
  const toks = [tok(hero.name, mockActor(hero, 6), { d: 1, x: 0 }), tok(npc.name + " 1", mockActor(npc, 4), { d: -1, x: A(3) }), tok(npc.name + " 2", mockActor(npc, 4), { d: -1, x: A(3), y: A(1) })];
  toks[2].actor = { ...toks[2].actor, id: "second" };
  const sc = scanScene(scene(toks), { zoneRadius: 2 });
  const prog = [];
  const sim = await Bridge.simulateChunked(sc, sc.items, { runs: 60, tactics: "aggressive", minions: "book" }, { runs: 60, seed: 5, chunk: 15, onProgress: (d, tt) => prog.push(d / tt) });
  ok(sim && sim.runs === 60, `chunked simulation ran all 60 fights (${sim?.runs})`);
  ok(prog.length >= 1 && prog.at(-1) === 1, `progress callback reached 100% in ${prog.length} chunk(s)`);
  const sim2 = await Bridge.simulateChunked(sc, sc.items, { runs: 60, tactics: "aggressive", minions: "book" }, { runs: 60, seed: 5, chunk: 15 });
  near(sim2.winRate.friendly, sim.winRate.friendly, 1e-9, "same seed gives the same chunked result");
  { // several challenge tokens: all reach the engine, a neutral token is not dropped, a hazard is hazardOnly
    const chAct = (id, name, cr, tl, extra = {}) => ({ id, name, type: "challenge", img: "", statuses: new Set(), system: { derived: { health: { value: cr, max: cr }, resolve: { value: tl, max: tl } } }, toObject: () => ({ _id: id, name, type: "challenge", system: { derived: { health: { value: cr, max: cr }, resolve: { value: tl, max: tl } } }, items: [], flags: {}, _stats: extra._stats ?? {} }) });
    const tk = [...toks, tok("Bomb", chAct("cb", "Doomsday Device", 6, 3), { d: -1, x: A(10) }), tok("Door", chAct("cd", "Challenge", 4, 2, { _stats: { compendiumSource: "Compendium.invincible-core.npcs-creatures.Actor.5ql3fKemn1Rnsb6G" } }), { d: 0, x: A(20) }), tok("Fire", chAct("cf", "Lava Trap", 3, 3), { d: -1, x: A(30) })];
    const scc = scanScene(scene(tk), { zoneRadius: 2 });
    eq(challengesOf(scc).length, 3, "scan: three challenge items (the neutral token included)");
    const conv = await Bridge.toCombatants(scc.items, { minions: "book" }, scc);
    eq(conv.challenges.length, 3, "bridge: every challenge is converted");
    eq(conv.challenges.map((c) => c.match?.book ?? "-").join(), "Doomsday Device,Runaway Train,-", "challenge definitions matched through the name / source id");
    eq(conv.challenges.map((c) => (c.hazardOnly ? "hazard" : c.side)).join(), "friendly,friendly,hazard", "sides: friendly by default, the trap is hazard-only");
    const simc = await Bridge.simulateChunked(scc, scc.items, { runs: 8, minions: "book" }, { runs: 8, seed: 4, chunk: 8 });
    ok(simc && simc.runs === 8, "bridge: Monte Carlo runs with several challenges");
    const fr = await Bridge.fastRate(scc, scc.items, { minions: "book" });
    ok(fr?.raw && fr.raw.challengeNames.length === 3, "bridge: the fast model rates with a challenge present");
  }
  let stopAfter = 0;
  { // a fight in progress: tracker order + spent actions reach the engine through the bridge
    const cmb = { started: true, round: 3, turn: 1, turns: [toks[1], toks[0], toks[2]].map((t, i) => ({ id: "k" + i, tokenId: t.id, initiative: i + 2, isDefeated: false })) };
    toks[0].actor.statuses = new Set(["slowAction"]);
    const scm = scanScene(scene(toks), { zoneRadius: 2, combat: cmb });
    const conv = await Bridge.toCombatants(scm.items, { minions: "book" }, scm);
    const mo = conv.options?.startMidRound;
    ok(mo && mo.order.map((o) => o.status).join() === "acted,current,pending", "bridge: tracker order becomes options.startMidRound");
    ok(conv.combatants[0].startTurn?.full === 0 && !conv.combatants[1].startTurn, "bridge: the hero with the turn has its full action spent");
    const simm = await Bridge.simulateChunked(scm, scm.items, { runs: 20, minions: "book" }, { runs: 20, seed: 2, chunk: 10 });
    ok(simm && simm.runs === 20, "bridge: Monte Carlo runs from the live state");
    const rm = await Bridge.toCombatants(scanScene(scene(toks), { zoneRadius: 2, combat: cmb, readActions: false }).items, { minions: "book", readActions: false });
    ok(rm.options === null && !rm.combatants[0].startTurn, "bridge: readActions off = a fresh round");
    toks[0].actor.statuses = new Set();
  }
  const part = await Bridge.simulateChunked(sc, sc.items, { runs: 5000, minions: "book" }, { runs: 5000, seed: 1, shouldStop: () => stopAfter++ >= 1 });
  ok(part && part.runs < 5000 && part.runs > 0, `shouldStop returns a partial result (${part?.runs} of 5000)`);
  const ns2 = normalize(sim, "sim");
  ok(ns2 && ns2.advantage >= -1 && ns2.advantage <= 1 && Object.keys(ns2.tokens).length === 3, "real sim result normalises with 3 tokens");
  if (st.canFast) {
    const fr = await Bridge.fastRate(sc, sc.items, { minions: "book" });
    const nf = normalize(fr.raw, "fast");
    ok(nf && Object.keys(nf.tokens).length === 3, `real fast model result normalises (advantage ${nf?.advantage})`);
  }
} else {
  let threw = null;
  try { await Bridge.simulateChunked({ zones: [], borders: [] }, [], {}, {}); } catch (e) { threw = e; }
  ok(threw && threw.name === "BridgeError" && threw.missing.length > 0, "simulateChunked without the engine throws a BridgeError listing what is missing");
}


/* ---------------- live combat state (dev/state-input-notes.md) ---------------- */
eq([altOf(0, 5, { flying: true }), altOf(10, 5, { flying: true }), altOf(60, 5, { orbitAt: 10 }), altOf(60, 5, { orbitAt: null }), altOf(30, 5, { skyAt: 5 }), altOf(30, 5, { skyAt: 7 })], [1, 1, 3, 2, 2, 1], "altitude rules: flying lifts elevation 0, orbitAt, skyAt");
{
  const hero = tok("H", actor("lh", "superhero", "H", { statuses: ["fastAction", "stun"] }), { x: A(0), y: A(0), d: 1 });
  const fast = tok("Fast", actor("lf", "superhero", "Fast", { statuses: ["slowAction", "action1"] }), { x: A(1), y: A(0), d: 1 });
  const foe = tok("Foe", actor("lg", "npc", "Foe", { statuses: ["fly"] }), { x: A(8), y: A(0), d: -1 });
  const idle = tok("Idle", actor("li", "npc", "Idle", { statuses: ["fastAction"] }), { x: A(9), y: A(0), d: -1 });
  const T = [hero, fast, foe, idle];
  // tracker order: Foe(1) Fast#1(3) H(4) Fast#2(6) Idle(8); turn = H (index 2)
  const turns = [[foe, 1], [fast, 3], [hero, 4], [fast, 6], [idle, 8]].map(([t, init], i) => ({ id: `c${i}`, tokenId: t.id, initiative: init, isDefeated: false }));
  const combat = { id: "cb", started: true, round: 2, turn: 2, turns, scene: { id: "s1" } };
  const rc = readCombat(combat, "s1");
  eq(rc.entries.map((e) => `${e.tokenId === foe.id ? "Foe" : e.tokenId === fast.id ? "Fast" : e.tokenId === hero.id ? "H" : "Idle"}${e.slot}/${e.slots}:${e.status}`), ["Foe1/1:acted", "Fast1/2:acted", "H1/1:current", "Fast2/2:pending", "Idle1/1:pending"], "combat entries: acted / current / pending, duplicate slots");
  ok(rc.usable && !rc.waiting && rc.current === hero.id && rc.round === 2, "combat usable, current token known");
  eq(readCombat({ ...combat, started: false }, "s1"), null, "an unstarted combat is not read");
  eq(readCombat({ ...combat, scene: { id: "other" } }, "s1"), null, "a combat of another scene is not read");
  eq(readCombat(null, "s1"), null, "no combat");
  const wait = readCombat({ ...combat, turns: turns.map((t) => ({ ...t, initiative: null })) }, "s1");
  ok(wait.waiting && !wait.usable, "everybody without initiative = the draw has not happened (not usable)");

  const sc = scanScene(scene(T), { zoneRadius: 3, combat, actionMode: "fastslow" });
  const by = Object.fromEntries(sc.items.map((i) => [i.name, i]));
  eq(sc.combat.entries.length, 5, "scan.combat attached");
  eq([by.H.live.turnKind, by.H.live.entry, by.H.live.turnMarks], ["current", "current", ["fastAction"]], "the token with the turn: marks are its own");
  eq(by.H.live.statusIds.sort(), ["fastAction", "stun"], "live.statusIds keeps every status");
  eq([by.Fast.live.turnKind, by.Fast.live.entry, by.Fast.live.slot, by.Fast.live.combatEntries], ["interrupt", "pending", 2, 2], "a token whose first entry acted and the next is pending: marks are out-of-turn spending, next slot");
  eq([by.Idle.live.turnKind, by.Idle.live.slot], ["interrupt", 1], "a pending token carrying a mark spent a quick action out of turn");
  eq([by.Foe.live.turnKind, by.Foe.live.turnMarks, by.Foe.live.combatEntries], [null, [], 1], "a token that finished all its entries: no marks apply");
  eq(by.Foe.alt, 1, "a flying token drawn on the ground counts as elevated");
  eq(scanScene(scene(T), { combat, flyLifts: false }).items.find((i) => i.name === "Foe").alt, 0, "flyLifts off");
  const off = scanScene(scene(T), { combat, readActions: false });
  ok(off.combat === null && off.items.every((i) => i.live.turnMarks.length === 0), "readActions off: no combat, no marks");
  const none = scanScene(scene(T), { combat: null });
  eq([none.combat, none.items[0].live.turnKind, none.items[0].live.turnMarks], [null, "current", ["fastAction"]], "no combat: the marks still travel (a round with no tracker)");

  // the adapter turns that into the simulator input
  const A2 = await import("../../adapter.mjs");
  const ids = new Set(sc.items.map((i) => i.key));
  const mid = A2.buildStartMidRound(sc.combat, ids);
  eq(mid.order.map((o) => `${o.status}:${o.card}${o.extra ? "x" : ""}`), ["acted:1", "acted:3", "current:4", "pending:6x", "pending:8"], "scan.combat -> startMidRound order");
  eq(A2.startTurnFromMarks(by.Idle.live.turnMarks, { mode: by.Idle.live.mode, kind: by.Idle.live.turnKind, slot: by.Idle.live.slot }), { quick: 0, spentQuick: 1, interruptsLeft: 0 }, "interrupt marks -> quick spent, no interrupt left");

  // single-action mode: the entry's own mark
  const single = tok("S", actor("ls", "superhero", "S", { statuses: ["action2"] }), { x: A(0), y: A(2), d: 1 });
  const turns2 = [[single, 2], [single, 5]].map(([t, init], i) => ({ id: `s${i}`, tokenId: t.id, initiative: init, isDefeated: false }));
  const s2 = scanScene(scene([single]), { combat: { started: true, round: 1, turn: 1, turns: turns2 }, actionMode: "single" });
  eq([s2.items[0].live.turnKind, s2.items[0].live.slot, s2.items[0].live.mode], ["current", 2, "single"], "single mode: the current entry is slot 2");
  eq(A2.startTurnFromMarks(s2.items[0].live.turnMarks, { mode: "single", kind: "current", slot: 2 }), { full: 0, quick: 0 }, "action2 spent on slot 2");
}

{   // two tokens sharing a document id: each keeps its own zone and a unique key (bughunt-engine 13)
  const d1 = tok("DupHero", actor("dh", "superhero", "DupHero"), { x: A(0), y: A(0), d: 1 }), d2 = tok("DupFoe", actor("df", "npc", "DupFoe"), { x: A(30), y: A(0), d: -1 });
  d2.id = d1.id;
  const sd = scanScene(scene([d1, d2]), { zoneRadius: 3 });
  eq(new Set(sd.items.map((i) => i.key)).size, 2, "duplicate token ids get unique keys");
  ok(sd.items[0].zone !== sd.items[1].zone && sd.duplicateIds.length === 1, "duplicate ids no longer collapse the zones of two far apart tokens");
}

console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
