/* Shared fixtures of the mod/talents scenario suite (engine/test/test-scenarios-mod-talents.mjs): real combat core + registerAll() */
import { registerAll } from "../effects/index.mjs";
import { createState, runFight, modelErrors, standing } from "../combat.mjs";
import { makeMap, ALT } from "../zones.mjs";
import { makePolicy } from "../tactics.mjs";
import { getModel } from "../effects/registry.mjs";

export const COV = registerAll();
export { ALT, createState, runFight, modelErrors, standing, makePolicy, getModel };

/* ---------------- result collection (the report is generated from this) ---------------- */
export const REPORT = new Map();       // "kind:name" -> { fails: [], oks: 0, measured: [], status? }
let total = 0, failed = 0;
export const entry = (key) => { if (!REPORT.has(key)) REPORT.set(key, { fails: [], oks: 0, measured: [] }); return REPORT.get(key); };
export function check(key, cond, msg) {
  total++;
  const e = entry(key);
  if (cond) { e.oks++; } else { failed++; e.fails.push(msg); console.log("FAIL", key, "-", msg); }
  return !!cond;
}
export const measure = (key, text) => { entry(key).measured.push(text); };
export const eq = (key, a, b, msg) => check(key, a === b, `${msg}: expected ${b}, got ${a}`);
export const near = (key, a, b, tol, msg) => check(key, Math.abs(a - b) <= tol, `${msg}: expected ${b} +-${tol}, got ${typeof a === "number" ? a.toFixed(4) : a}`);
export const counts = () => ({ total, failed });
export const noteFail = (msg) => { total++; failed++; console.log("FAIL", msg); };

/* ---------------- fixtures ---------------- */
export const BASE_ATTRS = { fighting: 4, agility: 4, strength: 4, reason: 3, intuition: 3, presence: 3 };
export const POW = (name, level = "basic", boosts = [], limits = [], extra = {}) => ({ name, level, boosts, limits, ...extra });
export const hp = (a) => Math.ceil((a.fighting + a.agility + a.strength) / 2);

const cl = (x) => structuredClone(x);       // every fight gets its own copies (single-use gear, flags, statuses are mutated by the engine)
export function C(id, side, zone, o = {}) {
  const attrs = { ...BASE_ATTRS, ...(o.attrs ?? {}) };
  const h = o.hp ?? hp(attrs), r = o.res ?? Math.ceil((attrs.reason + attrs.intuition + attrs.presence) / 2);
  return {
    id, name: id, side, kind: o.kind ?? "hero", attrs, health: { value: o.hpNow ?? h, max: h }, resolve: { value: o.resNow ?? r, max: r },
    zone, alt: o.alt ?? 0, gear: cl(o.gear ?? []), powers: cl(o.powers ?? []), talents: cl(o.talents ?? []), drawbacks: cl(o.drawbacks ?? []), armor: o.armor ?? 0, huge: !!o.huge, speed: o.speed ?? 1,
    minions: o.minions ?? null, flags: cl(o.flags ?? {}), slugfestBonus: o.slugfestBonus ?? 0, slugfestDamageOverride: o.slugfestDamageOverride ?? null, statuses: cl(o.statuses ?? []),
  };
}

export const LETTERS = (n) => Array.from({ length: n }, (_, i) => "Z" + i);
/* straight line of n street zones; opts.walls = [indexes i meaning wall between Zi and Zi+1], opts.terrain */
export function line(n, o = {}) {
  const zones = LETTERS(n).map((id, i) => ({ id, terrain: o.terrain?.(i) ?? "street", ...(o.zone?.(i) ?? {}) }));
  const borders = [];
  for (let i = 0; i < n - 1; i++) {
    const wall = o.walls?.includes(i);
    borders.push({ a: "Z" + i, b: "Z" + (i + 1), ...(wall ? { open: false, armor: o.wallArmor ?? 3 } : {}), ...(o.border?.(i) ?? {}) });
  }
  return makeMap(zones, borders);
}

/* policies */
export const passive = () => Object.assign(makePolicy(), { chooseAction: () => null, interrupt: () => null, shouldPush: () => false, stunts: () => [], helpers: () => [], flee: () => false, dodgeMove: () => null });
export const calm = (o = {}) => Object.assign(makePolicy(), { shouldPush: () => false, interrupt: () => null, stunts: () => [], helpers: () => [], dodgeMove: () => null }, o);

export function sim(cs, o = {}) {
  const st = createState({ map: o.map ?? line(5), combatants: cs, seed: o.seed ?? 1, options: { strict: true, log: false, ...(o.options ?? {}) }, policy: o.policy ?? calm(), challenge: o.challenge ?? null });
  if (o.dice) st.rng = script(...o.dice);
  return st;
}
import { script, face } from "./testkit.mjs";
export { script, face };
export const always = (v) => () => face(v);

/* begin a turn of c (resets the action pool like the engine does at round start) so offers can be inspected / executed directly */
export function openTurn(st, c, { round = 1 } = {}) {
  st.round = round;
  for (const x of st.combatants) { x.turn.full = 1; x.turn.quick = 1; x.turn.spentQuick = 0; x.turn.interruptsLeft = 1; x.flags.movedThisRound = false; x.flags.noMoveThisRound = false; }
  for (const h of c.__h ?? []) h.model.onRoundStart?.call(h.model, c, st, h.ctx);
  for (const h of c.__h ?? []) h.model.onTurnStart?.call(h.model, c, st, h.ctx);
}
export const offersOf = (st, c, opts) => st.api.offers(c, opts);
export const offerBy = (st, c, pred) => offersOf(st, c).find(typeof pred === "string" ? (o) => o.id === pred : pred);
export const poolSixes = (st, c, kind, o = {}) => st.api.roll(c, 20, { kind, push: "never", ...o }).dice.length - 20;   // dice added by hooks to a pool of 20

/* aggregate N seeded fights; build(seed) -> { cs, map?, options?, policy? } ; stat(st, result) optional extra */
export function many(N, build, o = {}) {
  const agg = { n: 0, win: 0, draw: 0, rounds: 0, hpF: 0, hpE: 0, lostF: 0, lostE: 0, extra: 0, vals: [] };
  for (let s = 1; s <= N; s++) {
    const b = build(s);
    const st = sim(b.cs, { map: b.map, seed: o.seedBase ? o.seedBase + s : s, options: { maxRounds: o.maxRounds ?? 12, ...(b.options ?? {}) }, policy: b.policy });
    const res = runFight(st, b.policy);
    agg.n++; if (res.winner === "friendly") agg.win++; else if (res.winner === "draw") agg.draw++;
    agg.rounds += res.rounds; agg.hpF += res.healthLeft.friendly; agg.hpE += res.healthLeft.enemy;
    agg.lostF += res.healthLost.friendly; agg.lostE += res.healthLost.enemy;
    if (o.stat) { const v = o.stat(st, res, b); agg.extra += v; agg.vals.push(v); }
  }
  agg.winRate = agg.win / agg.n; agg.margin = (agg.hpF - agg.hpE) / agg.n; agg.avgRounds = agg.rounds / agg.n; agg.avgExtra = agg.extra / agg.n;
  return agg;
}
export const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
export const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };
export const finite = (c) => [c.health.value, c.health.max, c.resolve.value, c.resolve.max, ...Object.values(c.attrs)].every((v) => Number.isFinite(v));

export function endTurn(st, c) { for (const h of c.__h ?? []) h.model.onTurnEnd?.call(h.model, c, st, h.ctx); }
import { rng as _rng } from "../dice.mjs";
export const rngOf = _rng;
