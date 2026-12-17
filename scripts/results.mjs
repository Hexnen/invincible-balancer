import { t } from "./lang.mjs";
/* Pure helpers around results (no Foundry, no engine import): merge Monte Carlo chunks, normalise whatever the fast model / simulator / advisor
   returns into the one shape the app renders, label the advantage, compare with the difficulty band. */

const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const isNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ---------- merging sim.mjs outputs (each is an average over `runs`) ---------- */
const wavg = (a, wa, b, wb) => (a * wa + b * wb) / (wa + wb);
const mergeObj = (a, wa, b, wb) => {
  const out = {};
  for (const k of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) out[k] = wavg(n0(a?.[k]), wa, n0(b?.[k]), wb);
  return out;
};
const sumObj = (a, b) => { const out = { ...(a ?? {}) }; for (const [k, v] of Object.entries(b ?? {})) out[k] = n0(out[k]) + n0(v); return out; };
export function mergeSims(a, b) {
  if (!a) return b;
  if (!b) return a;
  const wa = a.runs, wb = b.runs, n = wa + wb;
  const winRate = mergeObj(a.winRate, wa, b.winRate, wb);
  const p = n0(winRate.friendly);
  const m2 = (x) => n0(x.rounds?.sd) ** 2 + n0(x.rounds?.mean) ** 2;
  const mean = wavg(n0(a.rounds?.mean), wa, n0(b.rounds?.mean), wb);
  const hist = { ...(a.rounds?.hist ?? {}) };
  for (const [k, v] of Object.entries(b.rounds?.hist ?? {})) hist[k] = (hist[k] ?? 0) + v;
  const byId = {};
  for (const id of new Set([...Object.keys(a.byId ?? {}), ...Object.keys(b.byId ?? {})])) {
    const x = a.byId?.[id], y = b.byId?.[id];
    byId[id] = !x ? y : !y ? x : { ...x, ...mergeObj(x, wa, y, wb), name: x.name, side: x.side };
  }
  return {
    runs: n, winRate, winCI95: 1.96 * Math.sqrt((p * (1 - p)) / n),
    rounds: { mean, sd: Math.sqrt(Math.max(0, wavg(m2(a), wa, m2(b), wb) - mean * mean)), hist },
    healthLost: mergeObj(a.healthLost, wa, b.healthLost, wb), healthLeft: mergeObj(a.healthLeft, wa, b.healthLeft, wb),
    deaths: mergeObj(a.deaths, wa, b.deaths, wb), survivors: mergeObj(a.survivors, wa, b.survivors, wb),
    byId, outcomes: mergeObj(a.outcomes, wa, b.outcomes, wb), missing: [...new Set([...(a.missing ?? []), ...(b.missing ?? [])])],
    errors: sumObj(a.errors, b.errors), errorRuns: n0(a.errorRuns) + n0(b.errorRuns)
  };
}

/* ---------- normalising ---------- */
const pick = (o, names) => { for (const k of names) if (o && o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };
const share = (v) => { const x = Number(v); return !Number.isFinite(x) ? null : x > 1 ? clamp(x / 100, 0, 1) : clamp(x, 0, 1); };   // accepts 0..1 or 0..100

/* raw: a sim.mjs result or a fast-model result (shapes are read defensively). source: "fast" | "sim".
   Normal form:
   { source, runs, win:{friendly,enemy,draw}, advantage (-1..1, + = friendly), ci (fraction), rounds, healthLost:{friendly,enemy},
     tokens: { [id]: { name, side, contribution (0..1 share of own side), risk (0..1), healthLost, role: "mvp"|"weakest"|null } },
     outcomes: { [key]: fraction }, challenges: [{ id, name, p }], missing: [] } */
export function normalize(raw, source = "sim") {
  if (!raw || typeof raw !== "object") return null;
  const wr = pick(raw, ["winRate", "win", "wins", "pWin"]);
  let f, e, d = 0;
  if (wr && typeof wr === "object") {
    f = share(pick(wr, ["friendly", "heroes", "f"])) ?? 0; e = share(pick(wr, ["enemy", "enemies", "e"])); d = share(pick(wr, ["draw", "d"])) ?? 0;
    if (e === null) e = clamp(1 - f - d, 0, 1);
  } else if (isNum(wr)) {
    // the fast model sends pWin / pEnemy / pDraw: its draws stay draws (the headline counts them as half a win, as for the sim), not enemy wins
    f = share(wr); d = isNum(raw.pDraw) ? share(raw.pDraw) : 0; e = isNum(raw.pEnemy) ? share(raw.pEnemy) : clamp(1 - f - d, 0, 1);
  }
  else if (isNum(raw.advantage)) { f = clamp((Number(raw.advantage) + 1) / 2, 0, 1); e = 1 - f; }
  else return null;
  const advantage = isNum(raw.advantage) && !(wr && typeof wr === "object") ? clamp(Number(raw.advantage), -1, 1) : clamp(f - e, -1, 1);
  const rounds = isNum(raw.rounds) ? Number(raw.rounds) : isNum(raw.rounds?.mean) ? Number(raw.rounds.mean) : isNum(raw.expectedRounds) ? Number(raw.expectedRounds) : null;
  const hl = pick(raw, ["healthLost", "expectedHealthLost"]) ?? (raw.sides ? { friendly: raw.sides.friendly?.expHealthLost, enemy: raw.sides.enemy?.expHealthLost } : {});
  const runs = isNum(raw.runs) ? Number(raw.runs) : 0;
  const ci = isNum(raw.winCI95) ? Number(raw.winCI95) : isNum(raw.ci) ? Number(raw.ci) : runs ? 1.96 * Math.sqrt((f * (1 - f)) / runs) : null;

  // per token
  const src = pick(raw, ["byId", "tokens", "combatants", "perToken"]);
  const list = Array.isArray(src) ? src.map((x) => [x.id, x]) : Object.entries(src ?? {});
  const tokens = {};
  const dmgBySide = { friendly: 0, enemy: 0 };
  for (const [id, x] of list) if (x && typeof x === "object") dmgBySide[x.side] = (dmgBySide[x.side] ?? 0) + n0(x.damageDealt);
  for (const [id, x] of list) {
    if (!x || typeof x !== "object") continue;
    const side = x.side;
    let c = share(pick(x, ["contribution", "share"]));
    if (c === null) c = dmgBySide[side] > 0 ? n0(x.damageDealt) / dmgBySide[side] : null;
    tokens[id] = {
      name: x.name ?? id, side, contribution: c, risk: share(pick(x, ["pBroken", "risk", "pOut", "pDown"])),
      healthLost: isNum(x.healthLost) ? Number(x.healthLost) : isNum(x.expHealthLost) ? Number(x.expHealthLost) : null, role: null
    };
  }
  // roles: best / worst contribution on a side with at least two members
  for (const side of ["friendly", "enemy"]) {
    const ids = Object.keys(tokens).filter((k) => tokens[k].side === side && tokens[k].contribution !== null);
    if (ids.length < 2) continue;
    ids.sort((a, b) => tokens[b].contribution - tokens[a].contribution);
    tokens[ids[0]].role = "mvp";
    const last = ids[ids.length - 1];
    if (tokens[last].contribution < tokens[ids[0]].contribution) tokens[last].role = "weakest";
  }
  const chRaw = pick(raw, ["challenges", "challengeOdds"]);
  let challenges = Array.isArray(chRaw) ? chRaw.map((c) => ({ id: c.id, name: c.name ?? c.id, p: share(pick(c, ["p", "pSuccess", "pOvercome", "odds"])) })) : [];
  if (!challenges.length && raw.challenge && typeof raw.challenge === "object" && isNum(raw.challenge.pDone)) {   // model.mjs: one challenge, the lead one
    const lead = raw.challengeNames?.[0];
    challenges = [{ id: lead?.id ?? "*", name: lead?.name ?? "", p: share(raw.challenge.pDone) }];
  }
  return {
    source, runs, win: { friendly: f, enemy: e, draw: d }, advantage, ci, rounds,
    healthLost: { friendly: n0(pick(hl, ["friendly", "f"])), enemy: n0(pick(hl, ["enemy", "e"])) },
    tokens, outcomes: raw.outcomes && typeof raw.outcomes === "object" ? raw.outcomes : {}, challenges, missing: Array.isArray(raw.missing) ? raw.missing : []
  };
}

/* the line for effect models that threw during the Monte Carlo (the engine goes on without the effect, so the numbers must not look complete); "" without errors */
export function effectNote(raw) {
  const names = Object.keys(raw?.errors ?? {});
  if (!names.length) return "";
  return t("IB.Warn.effects", { n: n0(raw.errorRuns), runs: n0(raw.runs), list: names.slice(0, 3).join("; ") });
}

/* ---------- labels ---------- */
/* -> { level: "even"|"slight"|"clear"|"crushing", side: "friendly"|"enemy"|null, pct: -100..100 } */
export function advantageInfo(adv) {
  const a = clamp(n0(adv), -1, 1), m = Math.abs(a);
  const level = m < 0.1 ? "even" : m < 0.3 ? "slight" : m < 0.6 ? "clear" : "crushing";
  return { level, side: level === "even" ? null : a > 0 ? "friendly" : "enemy", pct: Math.round(a * 100) };
}
/* the friendly win chance against the target band: "inside" | "above" (too easy) | "below" (too hard) */
export function bandVerdict(pFriendly, [lo, hi]) {
  const p = n0(pFriendly);
  return p < lo ? "below" : p > hi ? "above" : "inside";
}

/* ---------- advisor output ---------- */
/* Accepts an array of strings or objects (text | summary | label | description, or key + params for a localised line, optional winAfter / after.winRate,
   kind, target). Returns [{ rank, text, key, params, kind, winAfter }]. */
export function normalizeAdvice(raw) {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.suggestions) ? raw.suggestions : Array.isArray(raw?.advice) ? raw.advice : [];
  return arr.map((a, i) => {
    if (typeof a === "string") return { rank: i + 1, text: a, key: null, params: null, kind: null, reason: "", winAfter: null };
    const win = pick(a, ["winAfter", "winRateAfter"]) ?? a.after?.winRate ?? a.after?.win?.friendly ?? a.after?.win;
    return {
      rank: isNum(a.rank) ? Number(a.rank) : i + 1, key: a.key ?? a.i18n ?? null, params: a.params ?? a.data ?? null,
      text: pick(a, ["text", "summary", "label", "description", "title"]) ?? null, kind: a.kind ?? a.type ?? null, reason: typeof a.reason === "string" ? a.reason : "",
      winAfter: isNum(win) ? share(win) : null
    };
  }).sort((x, y) => x.rank - y.rank);
}

/* decimal comma in Polish */
export const dec = (s) => (globalThis.game?.i18n?.lang === "pl" ? String(s).replace(".", ",") : String(s));
const pct = (x) => Math.round(Math.max(0, Math.min(1, x)) * 100);

/* ---- headline numbers (pure of the DOM, used for render and for in-place patches) ---- */
export function headline(res, band, { partial = false, done = 0, total = 0 } = {}) {
  if (!res) return { has: false, pct: 0, neg: 0, pos: 0, label: t("IB.Advantage.none"), side: "", win: "-", rounds: "-", lostF: "-", lostE: "-", source: t("IB.Source.none"), verdict: "", verdictKey: "" };
  const info = advantageInfo(res.advantage);
  const label = info.level === "even" ? t("IB.Advantage.even") : t(`IB.Advantage.${info.level}.${info.side}`);
  const p = res.win.friendly + res.win.draw / 2;
  const v = bandVerdict(p, band);
  const sign = info.pct > 0 ? "+" : "";
  return {
    has: true, pct: info.pct, neg: Math.round(Math.max(0, -res.advantage) * 500) / 10, pos: Math.round(Math.max(0, res.advantage) * 500) / 10, side: info.side ?? "",
    label: `${label} (${sign}${info.pct})`,
    win: res.ci !== null && res.runs ? t("IB.Stat.winCI", { p: pct(p), ci: Math.max(1, Math.round(res.ci * 100)) }) : `${pct(p)}%`,
    rounds: res.rounds === null ? "-" : `~${dec(res.rounds.toFixed(1))}`,
    lostF: dec(res.healthLost.friendly.toFixed(1)), lostE: dec(res.healthLost.enemy.toFixed(1)),
    source: res.source === "fast" ? t("IB.Source.fast") : partial ? t("IB.Source.simPartial", { done, total }) : t("IB.Source.sim", { runs: res.runs }),
    verdict: t(`IB.Verdict.${v}`, { lo: Math.round(band[0] * 100), hi: Math.round(band[1] * 100) }), verdictKey: v
  };
}

