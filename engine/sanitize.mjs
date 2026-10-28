/* INPUT SANITISING for the simulator / advisor / report (pure, no Foundry globals).
   sanitizeInput(input) -> { input, warnings: string[] }   input = { map, combatants, challenge?, challenges?, options?, ... } as createState takes it.
   The returned input shares everything with the original that did not need a change (copy on write: frozen inputs are fine, nothing given is mutated).
   What it does (each change gives ONE warning naming the combatant and the field):
   - null / non-object entries in combatants, powers, talents, drawbacks, gear, statuses, crits, startMidRound.order, challenges are skipped
   - NaN / +-Infinity / absurd numbers: attributes 0..12, armor 0..12, speed 1..10 (integer), altitude 0..3, Health / Resolve 0..1000 (a minion group up to 1e6 members),
     value <= max, minion count finite; NaN gets a default (attribute 2, Health max 1 ...) instead of poisoning the model
   - missing / duplicate combatant ids: unique ids ("id#2")
   - a side other than friendly / enemy: the combatant is skipped
   - a zone that is not on the map: Error naming the combatant and the zone (the engine would fail with a cryptic message)
   - a non-array where a list belongs becomes an empty list. */
import { CRIT_TABLE } from "./crits.mjs";

export const LIMITS = { attr: [0, 12], armor: [0, 12], speed: [1, 10], alt: [0, 3], pool: [0, 1000], group: [0, 1e6] };
const ATTRS = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const fin = (v) => (v !== null && v !== "" && v !== undefined && typeof v !== "boolean" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const clampTo = (v, [lo, hi]) => Math.max(lo, Math.min(hi, v));

/* read a number that must be finite and in range: -> { v, changed }. `dflt` replaces NaN / non-numbers, +-Infinity and out-of-range values are clamped */
function num(raw, range, dflt, int = false) {
  let n = typeof raw === "number" ? raw : fin(raw);
  let changed = false;
  if (Number.isNaN(n)) { n = dflt; changed = true; }
  else if (n === Infinity || n === -Infinity) { n = clampTo(n, range); changed = true; }
  const r = int ? Math.round(n) : n;
  const c = clampTo(r, range);
  return { v: c, changed: changed || c !== raw || (typeof raw !== "number") };
}

export function sanitizeInput(input, { maxWarnings = 50, requireMap = true } = {}) {
  const warnings = [];
  const warn = (m) => { if (warnings.length < maxWarnings && !warnings.includes(m)) warnings.push(m); };
  if (!isObj(input)) throw new Error("input must be an object { map, combatants, ... }");
  if (!Array.isArray(input.combatants)) throw new Error("input.combatants must be an array of combatants");
  if (requireMap && !(input.map && input.map.adj instanceof Map && input.map.zones instanceof Map)) throw new Error("input.map is missing or is not a zone map (build it with makeMap(zones, borders))");
  const out = { ...input };
  const used = new Set();
  const list = [];
  input.combatants.forEach((c0, idx) => {
    if (!isObj(c0)) { warn(`combatants[${idx}] is not an object: skipped`); return; }
    let c = c0, copied = false;
    const set = (k, v) => { if (!copied) { c = { ...c0 }; copied = true; } c[k] = v; };
    const label = () => `"${c0.name ?? c0.id ?? `#${idx + 1}`}"`;
    if (c0.side !== "friendly" && c0.side !== "enemy") { warn(`combatant ${label()}: unknown side ${JSON.stringify(c0.side)} (friendly | enemy): skipped`); return; }
    const special = c0.kind === "vehicle" || c0.kind === "challenge";
    // id
    let id = c0.id;
    if (id === undefined || id === null || id === "") { id = `combatant${idx + 1}`; warn(`combatant ${label()}: no id, using "${id}"`); set("id", id); }
    if (used.has(id)) { let k = 2; while (used.has(`${id}#${k}`)) k++; const nid = `${id}#${k}`; warn(`duplicate combatant id "${id}": the later one is now "${nid}"`); id = nid; set("id", id); }
    used.add(id);
    const lab = `combatant "${c.name ?? id}"`;
    // attributes
    if (c0.attrs !== undefined && !isObj(c0.attrs)) { warn(`${lab}: attrs is not an object, reset`); set("attrs", {}); }
    if (isObj(c.attrs)) {
      let na = null;
      for (const k of ATTRS) {
        if (c.attrs[k] === undefined) continue;
        const r = num(c.attrs[k], LIMITS.attr, special ? 0 : 2, true);
        if (r.changed && r.v !== c.attrs[k]) { warn(`${lab}: attribute ${k} ${String(c.attrs[k])} -> ${r.v}`); (na ??= { ...c.attrs })[k] = r.v; }
      }
      if (na) set("attrs", na);
    }
    // Health / Resolve
    const isGroup = c0.kind === "minions";
    for (const w of ["health", "resolve"]) {
      const p = c[w];
      if (p === undefined || p === null) {                                  // the engine reads a missing bar as 0 / 0; say so for Health
        if (w === "health" && c0.kind !== "challenge") warn(`${lab}: no Health, read as 0/0`);
        set(w, { value: 0, max: 0 });
        continue;
      }
      if (!isObj(p)) { warn(`${lab}: ${w} is not an object, reset`); set(w, { value: 0, max: 0 }); continue; }
      const range = isGroup && w === "health" ? LIMITS.group : LIMITS.pool;
      let mx = p.max === undefined ? undefined : num(p.max, range, NaN, false);
      let vl = p.value === undefined ? undefined : num(p.value, range, NaN, false);
      let max = mx?.v, val = vl?.v;
      if (mx && Number.isNaN(max)) max = Number.isNaN(val ?? NaN) ? 1 : val;
      if (vl && Number.isNaN(val)) val = max ?? 1;
      let ch = !!(mx?.changed || vl?.changed);
      if (!isGroup && max !== undefined && val !== undefined && val > max) { val = max; ch = true; }
      if (ch && (val !== p.value || max !== p.max)) { warn(`${lab}: ${w} ${p.value}/${p.max} -> ${val}/${max}`); set(w, { ...p, ...(val !== undefined ? { value: val } : {}), ...(max !== undefined ? { max } : {}) }); }
    }
    // armor, speed, altitude
    if (c.armor !== undefined && c.armor !== null) { const r = num(c.armor, LIMITS.armor, 0); if (r.v !== c.armor) { warn(`${lab}: armor ${String(c.armor)} -> ${r.v}`); set("armor", r.v); } }
    if (c.speed !== undefined && c.speed !== null) { const r = num(c.speed, LIMITS.speed, 1, true); if (r.v !== c.speed) { warn(`${lab}: speed ${String(c.speed)} -> ${r.v} (allowed 1..10)`); set("speed", r.v); } }
    if (c.alt !== undefined && c.alt !== null) { const r = num(c.alt, LIMITS.alt, 0, true); if (r.v !== c.alt) { warn(`${lab}: altitude ${String(c.alt)} -> ${r.v}`); set("alt", r.v); } }
    // minion count
    if (isGroup && isObj(c.minions) && c.minions.count !== undefined) {
      const r = num(c.minions.count, LIMITS.group, c.health?.value ?? 0, true);
      if (r.v !== c.minions.count) { warn(`${lab}: minion count ${String(c.minions.count)} -> ${r.v}`); set("minions", { ...c.minions, count: r.v }); }
    }
    // lists
    const listFix = (key, ok) => {
      const v = c[key];
      if (v === undefined || v === null) return;
      if (!Array.isArray(v)) { warn(`${lab}: ${key} is not a list, ignored`); set(key, []); return; }
      const f = v.filter((x, i) => { const good = ok(x); if (!good) warn(`${lab}: ${key}[${i}] is empty or invalid: skipped`); return good; });
      if (f.length !== v.length) set(key, f);
    };
    listFix("powers", (x) => isObj(x) && typeof x.name === "string");
    listFix("talents", (x) => typeof x === "string" || (isObj(x) && typeof x.name === "string"));
    listFix("drawbacks", (x) => isObj(x) && typeof x.name === "string");
    listFix("gear", (x) => isObj(x) && typeof x.name === "string");
    listFix("statuses", (x) => isObj(x) && typeof x.id === "string" && x.id !== "");
    if (c.crits !== undefined && c.crits !== null) {
      if (!Array.isArray(c.crits)) { warn(`${lab}: crits is not a list, ignored`); set("crits", []); }
      else {
        const f = [];
        for (const k of c.crits) {
          const e = isObj(k) ? (Number.isInteger(k.n) && CRIT_TABLE[k.n] ? CRIT_TABLE[k.n] : CRIT_TABLE.find((r) => r && r.id === k.id)) : null;
          if (!e) { warn(`${lab}: unknown critical injury ${JSON.stringify(k)?.slice(0, 40)}: skipped`); continue; }
          f.push(k.n === e.n && k.id === e.id ? k : { ...k, n: e.n, id: e.id });
        }
        if (f.length !== c.crits.length || f.some((k, i) => k !== c.crits[i])) set("crits", f);
      }
    }
    if (c.flags !== undefined && c.flags !== null && !isObj(c.flags)) { warn(`${lab}: flags is not an object, ignored`); set("flags", {}); }
    if (c0.kind === "vehicle" && !isObj(c.flags?.vehicle)) { warn(`${lab}: vehicle without flags.vehicle, defaults used`); set("flags", { ...(isObj(c.flags) ? c.flags : {}), vehicle: { type: "ground", passengers: 0, maneuverability: 0, speed: 0 } }); }
    // zone
    if (input.map?.adj && c0.kind !== "challenge" && !input.map.adj.has(c.zone)) {
      throw new Error(`combatant "${c.name ?? id}" is in unknown zone ${JSON.stringify(c.zone)}; the map has: ${[...input.map.adj.keys()].slice(0, 12).join(", ")}`);
    }
    list.push(c);
  });
  out.combatants = list;
  // challenges
  for (const key of ["challenges"]) if (input[key] !== undefined && input[key] !== null) {
    if (!Array.isArray(input[key])) { warn(`input.${key} is not a list, ignored`); out[key] = null; }
    else { const f = input[key].filter((x, i) => { const g = isObj(x); if (!g) warn(`${key}[${i}] is not a challenge: skipped`); return g; }); if (f.length !== input[key].length) out[key] = f; }
  }
  if (input.challenge !== undefined && input.challenge !== null && !isObj(input.challenge)) { warn("input.challenge is not an object, ignored"); out.challenge = null; }
  // live round state
  const smr = input.options?.startMidRound;
  if (smr !== undefined && smr !== null) {
    if (!isObj(smr)) { warn("options.startMidRound is not an object, ignored"); out.options = { ...input.options, startMidRound: null }; }
    else if (smr.order !== undefined && smr.order !== null) {
      if (!Array.isArray(smr.order)) { warn("options.startMidRound.order is not a list, ignored"); out.options = { ...input.options, startMidRound: { ...smr, order: [] } }; }
      else {
        const f = smr.order.filter((e, i) => { const g = isObj(e) && e.id !== undefined && e.id !== null; if (!g) warn(`startMidRound.order[${i}] has no id: skipped`); return g; });
        if (f.length !== smr.order.length) out.options = { ...input.options, startMidRound: { ...smr, order: f } };
      }
    }
  }
  return { input: out, warnings };
}

/* a band [lo, hi] of hero win probability -> { band, warnings } or throws a clear error. A percent band ([40, 60]) is divided by 100, an inverted one is swapped. */
export function normalizeBand(band, fallback) {
  const warnings = [];
  if (band === undefined || band === null) return { band: fallback, warnings };
  if (!Array.isArray(band) || band.length !== 2) throw new Error("band must be [lo, hi] with 0 <= lo <= hi <= 1 (win probability of the heroes)");
  let [lo, hi] = band.map((x) => (typeof x === "boolean" || x === null || x === "" ? NaN : Number(x)));
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Error(`band must be two finite numbers [lo, hi] (got ${JSON.stringify(band)})`);
  if ((lo > 1 || hi > 1) && lo >= 0 && hi <= 100) { warnings.push(`band ${JSON.stringify(band)} looks like percent, read as [${lo / 100}, ${hi / 100}]`); lo /= 100; hi /= 100; }
  if (lo > hi) { warnings.push(`band [${lo}, ${hi}] was inverted, swapped`); [lo, hi] = [hi, lo]; }
  if (lo < 0 || hi > 1) throw new Error(`band must lie within 0..1 (got [${lo}, ${hi}])`);
  return { band: [lo, hi], warnings };
}
