// run: node engine/test/test-sim.mjs
import { ok, eq, near, done, mk, mkMap } from "./testkit.mjs";
import { simulate } from "../sim.mjs";
const build = () => ({ map: mkMap(), combatants: [mk("h", "friendly", "A", { hp: 7, attrs: { fighting: 5, strength: 5 } }), mk("v", "enemy", "B", { hp: 7, attrs: { fighting: 5, strength: 5 } })] });
const a = simulate({ build, runs: 500, seed: 9 }), b = simulate({ build, runs: 500, seed: 9 }), c = simulate({ build, runs: 500, seed: 10 });
ok(JSON.stringify(a.winRate) === JSON.stringify(b.winRate), "deterministic by seed"); ok(a.healthLost.friendly !== c.healthLost.friendly, "another seed differs");
near(a.winRate.friendly + a.winRate.enemy + a.winRate.draw, 1, 1e-9, "rates sum to 1");
ok(a.byId.h && a.byId.v && a.byId.h.pOut >= 0, "per-combatant stats"); ok(Object.keys(a.rounds.hist).length > 1, "rounds histogram");
const t = Date.now(); simulate({ build, runs: 3000, seed: 1 }); const dt = Date.now() - t; ok(dt < 20000, `3000 fights in ${dt} ms`);


/* ---- bughunt fixes: zero runs, numeric junk, ids, null entries, unknown zone, effect-model errors ---- */
import { sanitizeInput, normalizeBand } from "../sanitize.mjs";
import { modelErrors } from "../combat.mjs";
import { registerAll } from "../effects/index.mjs";
import { reg } from "../effects/registry.mjs";
registerAll();
const base = () => ({ map: mkMap(), combatants: [mk("h", "friendly", "A", { hp: 7, attrs: { fighting: 5, strength: 5 } }), mk("v", "enemy", "B", { hp: 7, attrs: { fighting: 5, strength: 5 } })] });
const finite = (o) => { const bad = []; const w = (x, p) => { if (typeof x === "number" && !Number.isFinite(x)) bad.push(p); else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) w(v, `${p}.${k}`); }; w(o, ""); return bad; };
{
  const z = simulate({ build: base, runs: 0 });
  ok(z.runs === 0 && finite(z).length === 0 && z.winRate.friendly === 0 && z.rounds.mean === 0 && z.winCI95 === 1, "runs: 0 -> a zero-run result, no NaN");
  ok(z.warnings.some((w) => /zero runs/.test(w)), "zero-run result carries a warning");
  const n = simulate({ build: base, runs: NaN });
  ok(n.runs === 1000 && n.warnings.some((w) => /not a finite number/.test(w)), "runs: NaN -> default 1000 with a warning");
  eq(simulate({ build: base, runs: "5" }).runs, 5, "runs given as the string '5'");
  eq(simulate({ build: base, runs: -3 }).runs, 0, "negative runs -> zero-run result");
}
{ // NaN / Infinity / absurd values are clamped with ONE warning each and the result is finite
  const dirty = () => { const i = base(); const h = i.combatants[0]; h.health = { value: NaN, max: 7 }; h.attrs.fighting = Infinity; h.attrs.agility = NaN; h.speed = 1e6; h.alt = NaN; h.armor = 1e9; i.combatants[1].resolve = { value: Infinity, max: Infinity }; return i; };
  const r = simulate({ build: dirty, runs: 40, seed: 3 });
  ok(finite(r).length === 0, `dirty numbers: every result is finite (${finite(r).join(",")})`);
  ok(r.warnings.some((w) => /attribute fighting/.test(w)) && r.warnings.some((w) => /speed 1000000 -> 10/.test(w)) && r.warnings.some((w) => /armor/.test(w)), `warnings name the combatant fields (${r.warnings.length})`);
  const s = sanitizeInput(dirty());
  const h = s.input.combatants[0];
  ok(h.speed === 10 && h.attrs.fighting === 12 && h.attrs.agility === 2 && h.health.value === 7 && h.armor === 12 && h.alt === 0, "clamps: speed 10, attribute 12, NaN attribute 2, Health to max, armor 12, altitude 0");
  const hp = base(); hp.combatants[0].health = { value: 99, max: 10 };
  eq(sanitizeInput(hp).input.combatants[0].health.value, 10, "Health value above max is clamped to max");
}
{ // structure junk
  const i = base(); i.combatants.splice(1, 0, null, 7); i.combatants[0].powers = [null, { name: "Blast", level: "basic" }]; i.combatants[0].statuses = [null, { data: {} }, { id: "stunned" }]; i.combatants[0].talents = "Durable"; i.combatants[0].crits = [null, { n: 99 }];
  i.options = { startMidRound: { order: [null, { card: 1 }, { id: "h", status: "pending" }] } };
  const r = simulate({ build: () => structuredClone(i), runs: 5, seed: 1 });
  ok(finite(r).length === 0 && r.runs === 5, "null / invalid entries in combatants, powers, statuses, talents, crits and startMidRound.order do not throw");
  ok(r.warnings.length >= 6, `each skipped entry is reported (${r.warnings.length} warnings)`);
  const d = base(); d.combatants.push(mk("h", "friendly", "A", { hp: 5 })); d.combatants.push({ ...mk("x", "friendly", "A"), id: undefined });
  const sd = sanitizeInput(d), ids = sd.input.combatants.map((c) => c.id);
  ok(new Set(ids).size === ids.length && ids.includes("h#2"), `duplicate / missing ids become unique (${ids.join(",")})`);
  const sb = sanitizeInput({ ...base(), combatants: [...base().combatants, { ...mk("n", "neutral", "A") }] });
  ok(sb.input.combatants.length === 2 && sb.warnings.some((w) => /unknown side/.test(w)), "a side other than friendly / enemy is skipped with a warning");
  let msg = ""; try { const z = base(); z.combatants[1].zone = "nowhere"; simulate({ build: () => z, runs: 1 }); } catch (e) { msg = e.message; }
  ok(/combatant "v" is in unknown zone "nowhere"/.test(msg), `unknown zone -> a clear error (${msg})`);
  msg = ""; try { const z = base(); delete z.map; simulate({ build: () => z, runs: 1 }); } catch (e) { msg = e.message; }
  ok(/map is missing/.test(msg), "missing map -> a clear error");
  msg = ""; try { simulate({ build: () => undefined, runs: 1 }); } catch (e) { msg = e.message; }
  ok(/build\(\) returned nothing/.test(msg), "build returning nothing -> a clear error");
}
{ // a model hook that throws is surfaced, and the global log stays bounded
  reg.registerTalent("__Boom", { prepare() { throw new Error("boom prepare"); }, onRoundStart() { throw new Error("boom round 7"); } });
  const boom = () => { const i = base(); i.combatants[0].talents = ["__Boom"]; return i; };
  const r = simulate({ build: boom, runs: 60, seed: 2 });
  const keys = Object.keys(r.errors);
  ok(keys.length >= 2 && keys.some((k) => /__Boom\.prepare: boom prepare/.test(k)) && keys.some((k) => /onRoundStart: boom round N/.test(k)), `errors: { key: runs } (${keys.join(" | ")})`);
  ok(r.errors[keys.find((k) => /prepare/.test(k))] === 60 && r.errorRuns === 60, "prepare failed in all 60 runs");
  ok(r.warnings.some((w) => /effect models failed in 60 of 60 runs/.test(w)), "and a warning says the numbers are computed without the effect");
  simulate({ build: boom, runs: 400, seed: 2 });
  ok(modelErrors().length <= 600, `the global model-error log is bounded (${modelErrors().length})`);
  const clean = simulate({ build: base, runs: 20, seed: 1 });
  ok(Object.keys(clean.errors).length === 0 && clean.errorRuns === 0, "a clean simulation reports no errors");
}
{ // exact joint risk without keepResults
  const i = () => ({ map: mkMap(), combatants: [mk("a", "friendly", "A", { hp: 6 }), mk("b", "friendly", "A", { hp: 6 }), mk("e", "enemy", "B", { hp: 14, attrs: { fighting: 6, strength: 6 } })] });
  const r = simulate({ build: i, runs: 300, seed: 5, keepResults: true });
  let any = 0, all = 0; for (const x of r.results) { const o = x.out.friendly.length; if (o > 0) any++; if (o === 2) all++; }
  ok(r.joint && Math.abs(r.joint.anyOut - any / 300) < 1e-9 && Math.abs(r.joint.allOut - all / 300) < 1e-9 && r.joint.heroes === 2, `sim.joint equals the per-run results (any ${r.joint.anyOut.toFixed(3)}, all ${r.joint.allOut.toFixed(3)})`);
}
{ // band normalisation
  eq(normalizeBand([40, 60]).band.join(), "0.4,0.6", "percent band is read as a fraction");
  eq(normalizeBand([0.6, 0.4]).band.join(), "0.4,0.6", "inverted band is swapped");
  let m = ""; try { normalizeBand([NaN, 0.5]); } catch (e) { m = e.message; } ok(/finite/.test(m), "NaN band -> error");
  m = ""; try { normalizeBand([0.2, 7000]); } catch (e) { m = e.message; } ok(/within 0..1/.test(m), "an absurd band is rejected with a clear error");
}
done("test-sim");
