/* FAST ANALYTIC MODEL of an encounter (no Monte Carlo). rateEncounter(input, params?) -> rating object (shape documented in dev/model-notes.md).
   input = the same object a simulate() `build` returns: { map?, combatants, challenge?, options? } with CONTRACT combatants (CURRENT Health / Resolve).

   How it works (three layers):
   1. profiles: every combatant is run through the engine's own setup (createState -> `prepare` hooks of the effect models) on a CLONE, then its offers are read:
      attack offers become { pool, damage, defence type, reach }, other offers become "swing" values from their `score` hints (same unit as tactics.mjs: Health points).
   2. pair maths: exact P(hit) / P(two net sixes) from the six-count distributions (attacker pool vs defender block/dodge pool, optional push-on-failure),
      damage after the single best armor, Double Damage on the surplus six, minion groups (+1 die per helper, 10 per group, damage = members lost).
   3. the DISTRIBUTION CORE (`dfight`, default): every combatant carries a discrete Health distribution built from its CURRENT Health (members left for a minion group). A round is resolved
      action by action in a few initiative orders (every pair of actors acts first half of the time): an attack changes the target's distribution with the real hit chance and the real
      damage distribution after armor (single hit / Double Damage on the second net six), a winning block counterattacks, a fighter acts only with the probability that it is still
      standing at its turn, "Help From Others" and grapples (hold, restrained target, break free) follow the default policy's valuation, broken heroes / major NPCs keep a rallyable share
      (crit roll D6 + excess < 9), Resolve / banter / fleeing are expected values. The marginals are CONDITIONAL on "the fight is still running": when a side's "everybody is out" chance
      grows (one-factor shared-luck model for the correlation between its members) that mass ends the fight, so the first hit of a 1-Health duel decides it exactly. Output: P(heroes win),
      P(enemies win), the undecided remainder, expected rounds, final Health shares (margin) and undisturbed time-to-kill of both sides. A small logistic map (constants fitted against
      engine/sim.mjs by engine/calibrate.mjs) turns logit(P), ln(Tenemy / Thero) and the margin into the hero win probability; advantage = 2p - 1.
      Approach tempo (`dyn`, when some opponents start in different zones): every opposing pair carries a distribution over its zone distance; in each initiative order a fighter that can hit its target
      from where it stands does so, otherwise it walks (a shooter stops at its maximum range, a mover with a power closes completely first, a charge / move-and-strike spends both quick slots), and a
      defender that wins a dodge by surplus sixes steps away (kiting). See dev/model-notes.md 3d.
   4. the older expected-value "fluid" fight (`fluid`, core: "fluid"): still used for challenge objectives (capacity of the party by the deadline, who works an objective instead of attacking)
      and available for comparison. */

import { makeMap } from "./zones.mjs";
import * as Z from "./zones.mjs";
import { createState } from "./combat.mjs";
import { critPenalty } from "./crits.mjs";
import { registerAll } from "./effects/index.mjs";
import { sanitizeInput } from "./sanitize.mjs";

export const MODEL_PARAMS = {
  soft: 0.25,            // output stays full until Health falls below soft * initial, then fades linearly (stand-in for the variance of when a fighter breaks)
  defUse: 0.833,          // chance a defender spends its quick action on block / dodge when attacked
  closeFactor: 0.5,        // share of the target's own movement that counts as closing the distance
  utilW: 0.2,            // weight of an effect model's `score` hint when it is turned into damage-equivalent swing
  utilDefault: 0.5,      // swing of a non-attack offer that gives no hint
  healW: 0.5,            // weight of healing offers
  resolveHp: 0.6,        // Health-equivalent of one Resolve point (non heroes)
  push: { hero: 0.75, major: 1, npc: 0.5, minions: 0, vehicle: 0.5 },   // chance a failed roll is pushed (when Resolve allows)
  pushResolveNeed: 3,    // Resolve at which pushing is always available
  focus: 0, threatW: 0.5,   // target selection, same meaning as tactics.mjs
  maxRounds: 30,
  heroHp: 1.25, npcHp: 0.88,   // multipliers on Health (heroes and major NPCs rally and roll crits; plain NPCs are simply knocked out)
  outBelow: 1.33,         // a fighter with less than this much expected Health left counts as out (damage comes in whole points)
  banterUse: 0.833,        // share of rounds a free quick action goes into banter (stress on the foe's Resolve)
  fleeP: 0.333,            // chance a stressed-out plain NPC / minion group leaves the fight
  fleeStart: 0.5,          // the same for one that STARTS the fight at 0 Resolve (tactics.mjs fleeProb: it decides on its first turn)
  pushStress: 1.667,       // weight of the stress a pusher pays on its own Resolve
  finishR: 24, finishW: 3,   // P(the fight is decided within the round cap) = logistic((finishR - rounds) / finishW); a timed-out fluid fight counts as 40 rounds
  stuntW: 0.5,           // extra value of non-damage stunts on the 2nd net six (fraction of one hit)
  challenge: { objectiveValue: 2.2, attackBias: 0.83, pBlend: 1.2, outputMult: 1.13, joint: 0.333 },   // policy-like choice between objectives and attacks (tactics.mjs objectiveValue)
  cal: { b0: 0, bL: 0.7045, bM: 1.8164, bD: 0.1597 },   // logistic: z = b0 + bD * logit(P(heroes win | decided)) + bL * ln(Tenemy / Thero) + bM * margin  (bD only with the distribution core)
  core: "dist",          // "dist" = distribution-aware round resolution, "fluid" = the older expected-value fight
  dblP: 1,            // share of hits with a surplus six that take Double Damage (the rest picks a non-damage stunt)
  rallyUse: 0.333,         // how reliably a broken hero / major NPC rallies (a presence roll) while a team mate stands
  actEff: 0.9,             // share of the standing fighter's actions that go into the planned attack / utility
  orders: 2,             // initiative orders averaged per round (even: shuffles and their reverses)
  helpUse: 0,          // Help From Others (+1 die per idle ally in the zone): how often the helper is still unspent when the attacker acts
  grapW: 0.267,              // weight of the lock-down value of a grapple relative to the tactics valuation (the policy's own is 1; 0 = nobody grapples)
  grapHurdle: 0,         // Health points a grab must be worth before it is chosen (tactics.mjs grappleHurdle)
  grapLegacy: 1.2,       // flat floor of a grapple: hit chance * this * (1 + the foe's threat / 4) (tactics.mjs grappleValue)
  grapAlly: 0.7,         // weight of the extra damage allies deal to a restrained target (tactics.mjs allyBoostWeight)
  grapDeny: 0.6,         // share of the held foe's threat that is really denied per round
  grapHold: 3,           // cap of the expected rounds a grapple holds
  flyNoCharge: 1,        // a fighter with a movement power closes with it (quick action) and then strikes: no charge
  closeDef: 1,         // a fighter that closes the distance (move + melee attack, or a charge) has spent its quick action: share of the block / dodge it loses until its next turn
  chargeW: 1,          // weight of a charge against a plain melee blow when both are possible (tactics.mjs: a charge also pays the quick action)
  holdRanged: 1,         // 1 = a target that can already shoot at its attacker does not close the distance itself (static approach only, dyn: 0)
  dyn: 1,                // 1 = explicit approach tempo: a distance distribution per pair, who steps in / charges / is kited is resolved action by action in the initiative orders (0 = static delay)
  DM: 8,                 // largest zone distance tracked per pair
  stopMass: 0.002,       // the distribution core stops when this little of the fight is still running (approach tempo only; the static core uses 0.002)
  remMin: 0.01,          // a fighter's action is not spread over further candidate targets below this remaining share
  binMin: 0.015,         // distance bins below this probability are folded into the next one
  defTwice: 1,           // a fighter can defend twice in a round (the quick action and the full action as a quick one); 0 = once
  dynAll: 1,             // 1 = the approach tempo for every fight with a distance; 0 = only when somebody shoots or has a movement power (plain melee fights keep the static delay)
  dynMute: 0,            // 1 = the muted runs (undisturbed time to kill of each side) use the approach tempo too (0: static delay, a bit cheaper and not worse)
  flyClose: 1,           // a fighter with a movement power always closes with it before it strikes (never shoots from where it stands)
  quickLoss: 1,          // a fighter whose quick action went into a defence earlier in the round cannot charge or move before its blow (per-round quick action)
  move2: 0,              // a fighter that has nothing to attack even after its quick move walks again with its full action when no foe that still has a turn can reach it (tactics.planMove second move)
  roomShare: 0.5,          // share of the ground a defender has gained toward its attacker that it can step back over
  retreat: 0.4167,            // scale of the dodge-move kiting chance (a dodge won by surplus sixes moves the defender away, tactics.dodgeMove)
  corrMute: 0,        // the same for the undisturbed time-to-kill runs
  corr: 2.667,               // shared luck factor between the members of a side (logit shift per standard deviation) when estimating that a whole side is out
  leftW: 1,              // weight of the undecided remainder (round cap) in the draw chance
  labels: [0.2, 0.5, 0.8],           // |advantage| thresholds: even < slight < clear < overwhelming
};

const EPS = 1e-6;
const HMAX = 80;
const ATTR_LIST = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
let registered = false;
const ensureRegistered = () => { if (!registered) { registered = true; try { registerAll(); } catch { /* models optional */ } } };

/* ------------------------------------------------------------------ dice maths ------------------------------------------------------------------ */

const MAXN = 36;
const PMF = [];
(function init() {
  for (let n = 0; n <= MAXN; n++) {
    const row = new Array(n + 1).fill(0);
    if (n === 0) row[0] = 1;
    else for (let k = 0; k <= n; k++) row[k] = (k <= n - 1 ? PMF[n - 1][k] * 5 / 6 : 0) + (k > 0 ? PMF[n - 1][k - 1] / 6 : 0);
    PMF.push(row);
  }
})();
const LOGF = [0]; for (let i = 1; i <= 80; i++) LOGF[i] = LOGF[i - 1] + Math.log(i);
const lchoose = (n, k) => LOGF[n] - LOGF[k] - LOGF[n - k];
const clampN = (n) => Math.max(1, Math.min(MAXN, Math.round(n)));

/* distribution of the attacker's FINAL six count when it pushes iff its first roll shows <= y sixes (it needs y + 1 to beat a defender with y sixes) */
const FD = new Map();
function finalDist(n, y) {
  const key = n * 64 + y, hit = FD.get(key);
  if (hit) return hit;
  const out = new Float64Array(n + 1);
  const l6 = Math.log(1 / 6), l46 = Math.log(4 / 6), l56 = Math.log(5 / 6);
  for (let s0 = 0; s0 <= n; s0++) {
    for (let o = 0; o + s0 <= n; o++) {
      const k = n - s0 - o;
      const pr = Math.exp(lchoose(n, s0) + lchoose(n - s0, o) + (s0 + o) * l6 + k * l46);
      if (s0 > y) out[s0] += pr;
      else for (let j = 0; j <= k; j++) out[s0 + j] += pr * Math.exp(lchoose(k, j) + j * l6 + (k - j) * l56);
    }
  }
  FD.set(key, out);
  return out;
}

const HC = new Array((MAXN + 1) * 64 * 8);
/* { p1, p2 }: P(attacker net sixes >= 1), P(>= 2) vs a defender pool d (0 = undefended); w = share of failed rolls that are pushed */
export function hitProbs(a, d, w = 0) {
  a = clampN(a); d = d <= 0 ? 0 : clampN(d);
  const key = (a * 64 + d) * 8 + Math.round(w * 7);
  const hit = HC[key];
  if (hit) return hit;
  let p1 = 0, p2 = 0, c1 = 0, c2 = 0;
  const wq = Math.round(w * 7) / 7;
  const pm = PMF[d];
  for (let y = 0; y <= d; y++) {
    const py = pm[y];
    if (py < 1e-12) continue;
    let q1 = 0, q2 = 0;
    const base = PMF[a];
    for (let s = y + 1; s <= a; s++) q1 += base[s];
    for (let s = y + 2; s <= a; s++) q2 += base[s];
    // counterattack side: the defender (y sixes) beats the attacker by >= 1 / >= 2 sixes
    let k1 = 0, k2 = 0;
    for (let s = 0; s <= Math.min(a, y - 1); s++) { k1 += base[s]; if (s <= y - 2) k2 += base[s]; }
    if (wq > 0) {
      const f = finalDist(a, y);
      let g1 = 0, g2 = 0, h1 = 0, h2 = 0;
      for (let s = y + 1; s <= a; s++) g1 += f[s];
      for (let s = y + 2; s <= a; s++) g2 += f[s];
      for (let s = 0; s <= Math.min(a, y - 1); s++) { h1 += f[s]; if (s <= y - 2) h2 += f[s]; }
      q1 = (1 - wq) * q1 + wq * g1; q2 = (1 - wq) * q2 + wq * g2;
      k1 = (1 - wq) * k1 + wq * h1; k2 = (1 - wq) * k2 + wq * h2;
    }
    p1 += py * q1; p2 += py * q2; c1 += py * k1; c2 += py * k2;
  }
  const r = { p1, p2, c1, c2 };
  HC[key] = r;
  return r;
}

/* expected sixes of a pool for a non-opposed roll (objectives), pushing a failed roll with share w */
export function expSixes(n, w = 0) {
  n = clampN(n);
  const p0 = Math.pow(5 / 6, n);
  return n / 6 + w * p0 * (2 * n / 15);
}

/* E[max(0, A - D)] for six counts of pools a and d (banter: every surplus six is one stress) */
const ENC = new Map();
export function expNet(a, d) {
  a = clampN(a); d = clampN(d);
  const key = a * 64 + d, hit = ENC.get(key);
  if (hit !== undefined) return hit;
  let e = 0;
  for (let x = 1; x <= a; x++) for (let y = 0; y < x && y <= d; y++) e += PMF[a][x] * PMF[d][y] * (x - y);
  ENC.set(key, e);
  return e;
}

/* Poisson tail P(X >= k) */
function poissonAtLeast(lambda, k) {
  if (k <= 0) return 1;
  if (lambda <= 0) return 0;
  let term = Math.exp(-lambda), cdf = term;
  for (let i = 1; i < k; i++) { term *= lambda / i; cdf += term; }
  return Math.max(0, Math.min(1, 1 - cdf));
}

/* ------------------------------------------------------------------ profiles ------------------------------------------------------------------ */

const DEFENCE_BY_KIND = { slugfest: "block", grapple: "block", shooting: "dodge", charge: "dodge" };
function defenceType(spec) {
  if (spec.noDefense) return "none";
  if (spec.defense) return spec.defense;
  if (DEFENCE_BY_KIND[spec.kind]) return DEFENCE_BY_KIND[spec.kind];
  return spec.attr === "fighting" ? "block" : spec.attr === "agility" ? "dodge" : "none";
}
const SKIP_BUILTIN = new Set(["wreck", "grapple", "grapple-attack", "release", "move", "banter", "orders", "recover", "rally", "rally-self", "breakfree", "breaktrap", "pickup"]);
const baseMv = (c) => { const m = c.flags?.moveZones ?? c.flags?.move ?? 1; return Math.max(1, typeof m === "object" ? (m.base ?? 1) : m); };      // what the AI sees of an enemy's speed (tactics.incomingFor uses moveZones = the base)
const speedMv = (c) => { const m = c.flags?.moveZones ?? c.flags?.move ?? 1; return typeof m === "object" ? (m.boosted ?? m.base ?? 1) : m; };

function cloneCombatant(c) {
  try { return structuredClone(c); } catch { return JSON.parse(JSON.stringify(c)); }
}

export function buildModel(input, P = MODEL_PARAMS) {
  ensureRegistered();
  const combatants = (input.combatants ?? []).filter((c) => c.kind !== "challenge").map(cloneCombatant);
  let map = input.map ?? null;
  if (!map) { map = makeMap([{ id: "A", terrain: "street" }], []); for (const c of combatants) { c.zone = "A"; c.alt = 0; } }
  else for (const c of combatants) { c.zone ??= [...map.zones.keys()][0]; c.alt ??= 0; }
  // challenges exactly as the engine reads them: `challenges[]` wins over the single `challenge` (createState: challenges ?? [challenge])
  const chDefs = input.challenges ?? (input.challenge ? [input.challenge] : []);
  const challenges = chDefs.map(cloneCombatant);
  const state = createState({ map, combatants, challenges, seed: 1, options: { log: false, ...(input.options ?? {}) } });
  const api = state.api;
  const chs = state.challenges.filter((c) => !c.hazardOnly);       // workable ones (a hazard-only challenge only ticks and burns: nothing decided by it, nobody works it)
  const profs = state.combatants.map((c, i) => profileOf(state, c, i, P));
  // threat of each combatant (best expected damage vs an unarmored, undefended target) for target selection
  for (const p of profs) p.threat = p.attacks.reduce((m, o) => Math.max(m, hitProbs(o.pool, 0, 0).p1 * o.dmg), 0);
  // does any pair of opponents start in different zones? (everybody in one zone: the static fight is exact enough and cheaper; the approach tempo only matters with a distance)
  let apart = false;
  for (const a of profs) for (const b of profs) if (a.side !== b.side && (a.c.zone !== b.c.zone || (a.c.alt ?? 0) !== (b.c.alt ?? 0))) apart = true;
  const M = { state, api, map, chs, ch: chs[0] ?? null, apart, armed: false, profs, byId: new Map(profs.map((p) => [p.id, p])), P, pairCache: new Map(), chInfo: [] };
  for (const p of profs) {
    p.mv = Math.max(0, speedMv(p.c));
    if (p.rangedMax > 0 || p.flies) M.armed = true;
    p.mvBase = baseMv(p.c);
    if (!p.attacks.length) p.offense = 0;
  }
  // utility swing (needs the profiles to pick representative targets)
  for (const p of profs) buildUtils(M, p);
  M.chInfo = chs.map((ch) => buildChallenge(M, ch));
  for (const p of profs) p.offense = refOffense(M, p);
  return M;
}

function profileOf(state, c, i, P) {
  const api = state.api;
  const armor = api.armorOf(c, {});
  const kind = c.kind;
  const major = !!c.flags?.major;
  const pushBase = kind === "hero" ? P.push.hero : major ? P.push.major : P.push[kind] ?? P.push.npc;
  const resv = c.resolve?.value ?? 0;
  const pushW = c.stressedOut || resv <= 0 ? 0 : pushBase * Math.min(1, resv / P.pushResolveNeed);
  const canFlee = (kind === "npc" && !major) || kind === "minions";
  const p = {
    i, c, id: c.id, name: c.name, side: c.side, kind, zone: c.zone, alt: c.alt, hp: Math.max(0, c.health.value) * (kind === "hero" || major ? P.heroHp : kind === "minions" ? 1 : P.npcHp) + (kind === "minions" ? 0 : (P.resolveHp * Math.max(0, resv))),
    hp0: Math.max(1, c.health.value), armor, pushBase, canFlee, res: Math.max(0, resv), presence: Math.max(1, c.attrs.presence - critPenalty(c, "presence")), speed: Math.max(1, c.speed ?? 1), pushW, attacks: [], utils: [], obj: [], minions: kind === "minions",
    attrs: c.attrs, pen: Object.fromEntries(ATTR_LIST.map((a) => [a, critPenalty(c, a)])),
    out: c.broken || c.dead || c.health.value <= 0 && kind !== "minions",
    mv: 1, threat: 0, offense: 0, res0: Math.max(1, c.resolve?.max ?? resv), huge: !!c.huge,
  };
  if (p.minions) { p.hp = c.minions?.count ?? c.health.value; p.hp0 = Math.max(1, p.hp); }
  p.blockPool = Math.max(1, c.attrs.fighting - p.pen.fighting);
  p.dodgePool = Math.max(1, c.attrs.agility - p.pen.agility);
  for (const o of api.offers(c, { all: true })) {
    if (o.objective) continue;
    if (o.kind === "attack") {
      if (o.builtin && o.id === "grapple") { p.grapOk = true; continue; }
      if (o.builtin && SKIP_BUILTIN.has(o.id)) continue;
      const spec = o.spec ?? { kind: o.attr === "fighting" ? "slugfest" : "shooting", attr: o.attr, dice: o.dice ?? 0, damage: o.damage, range: o.range, sharp: false };
      const effect = spec.effect ?? "damage";
      const dmg = spec.damage ?? 0;
      if (effect === "damage" && dmg > 0 && spec.attr) {
        const range = spec.kind === "charge" ? [1, Math.max(1, speedMv(c))] : spec.range ?? o.range ?? [0, 0];
        p.attacks.push({ id: o.id, spec, attr: spec.attr, dice: spec.dice ?? 0, dmg, pool: c.attrs[spec.attr] + (spec.dice ?? 0) - p.pen[spec.attr], defence: defenceType(spec), reach: range[1] ?? 0, rmin: range[0] ?? 0, charge: spec.kind === "charge", area: !!spec.area, bypass: !!spec.bypassArmor, cost: o.cost, offer: o });
        continue;
      }
    }
    if (o.builtin) continue;
    if (o.kind === "move") { p.flies = true; continue; }       // a movement power (Flight, Leaping ...): the policy values it far above a charge (hint 10), closes with it and then strikes with a plain blow
    if (o.kind === "defend") continue;
    if (/extra full action|extra action/i.test(o.label ?? "") && o.cost === "free") { p.extraFull = true; continue; }       // Quickness: one more full action per round for 1 stress
    p.utils.push({ offer: o, value: 0, kind: o.kind, cost: o.cost, resolved: false });
  }
  // distribution core: whole-point Health state (members left for a minion group), the strongest melee blow (counterattack after a block), rally / crit eligibility
  const cur = p.minions ? p.hp : Math.max(0, Math.round(c.health.value));
  p.h0i = p.out ? 0 : Math.min(HMAX, cur);
  p.H = Math.max(1, Math.min(HMAX, p.minions ? cur : Math.max(cur, Math.round(c.health.max ?? cur))));
  p.counterDmg = p.attacks.reduce((m, o) => (o.spec?.kind === "slugfest" || (o.attr === "fighting" && !o.spec?.range?.[1]) ? Math.max(m, o.dmg) : m), 0);
  p.rallier = (kind === "hero" || major) && !p.minions;
  p.slugOpt = p.attacks.find((o) => o.id === "slugfest") ?? null;       // the grapple attack (while holding) is this blow, undefended, +2 dice
  p.hpInit = p.h0i;
  p.rangedMax = p.attacks.reduce((m, o) => (!o.charge && o.reach > 0 ? Math.max(m, o.reach) : m), 0);       // farthest zone it can shoot: a mover stops there and shoots
  return p;
}

/* swing value of non-attack offers: `score` hint maximised over a few representative targets */
function buildUtils(M, p) {
  const { state, P } = M, api = M.api;
  const enemies = M.profs.filter((x) => x.side !== p.side && !x.out), allies = M.profs.filter((x) => x.side === p.side && x.id !== p.id && !x.out);
  const keep = [];
  for (const u of p.utils) {
    const o = u.offer;
    let cands = [];
    try { cands = api.targetsFor(p.c, o); } catch { cands = []; }
    if (!cands.length) {
      const pool = o.targets === "enemy" ? enemies : o.targets === "self" ? [p] : o.targets === "ally" ? allies : [p, ...allies, ...enemies];
      cands = pool.slice(0, 5).map((x) => x.c);
    }
    let best = null;
    for (const t of cands.slice(0, 6)) {
      let v = null;
      try { if (o.score) v = o.score(state, p.c, t); } catch { v = null; }
      if (typeof v === "number" && Number.isFinite(v)) best = best === null ? v : Math.max(best, v);
    }
    if (best === null) best = P.utilDefault * (o.kind === "heal" ? 1.5 : 1);
    if (best <= 0.05) continue;
    u.value = best; keep.push(u);
  }
  p.utils = keep;
}

function buildChallenge(M, ch) {
  const { P } = M;
  const opts = [];
  for (const p of M.profs) {
    if (p.side !== ch.side || p.out || p.kind === "vehicle") continue;       // only the side the challenge is for works it (ch.side, default heroes)
    let best = null;
    for (const ob of ch.objectives ?? []) for (const op of ob.options ?? []) {
      if (op.minAttr && (p.attrs[op.attr] ?? 0) < op.minAttr) continue;
      if (op.power && !p.c.powers.some((x) => x.name === op.power)) continue;
      const pool = (p.attrs[op.attr] ?? 0) - (p.pen[op.attr] ?? 0) - (ch.penalty ?? 0);
      const per = expSixes(Math.max(1, pool), p.pushW) * P.challenge.outputMult;
      if (!best || per > best.per) best = { per, quick: op.action === "quick", attr: op.attr, pool };
    }
    if (best) {
      best.pool = Math.max(1, (p.attrs[best.attr] ?? 0) - (p.pen[best.attr] ?? 0) - (ch.penalty ?? 0));
      let delay = 0;
      const zs = ch.zones;
      if (zs && zs.length && !zs.includes(p.zone)) {
        let dmin = Infinity;
        for (const z of zs) { const r = Z.route(M.map, p.zone, z, { breach: true }); if (r) dmin = Math.min(dmin, r.length - 1); }
        delay = dmin === Infinity ? Infinity : Math.max(0, Math.ceil(dmin / Math.max(1, p.mv || 1)) - 1);
      }
      opts.push({ p, ...best, delay });
    }
  }
  return { opts };
}

/* ------------------------------------------------------------------ pair maths ------------------------------------------------------------------ */

/* expected damage of ONE attack of option o by attacker A (group size `size` for minions) against target T. Returns { u: undefended, d: defended } in Health points. */
function attackValue(M, A, o, T, size, w = A.pushW, pen = 0) {
  const P = M.P;
  let pool = o.pool - pen;
  if (A.minions) pool = A.attrs[o.attr] + (o.dice ?? 0) - pen + Math.min(9, Math.max(0, size - 1));
  if (T.restrained) pool += 2;
  const net = Math.max(0, o.dmg - (o.bypass ? 0 : T.armor)), dbl = Math.max(0, 2 * o.dmg - (o.bypass ? 0 : T.armor));
  const cap = T.minions ? T.hp : Infinity;
  const n1 = Math.min(net, cap), n2 = Math.min(dbl, cap);
  const val = (dpool) => { const { p1, p2 } = hitProbs(pool, dpool, w); return p1 * n1 + p2 * (n2 - n1 + P.stuntW * n1); };
  const u = val(0);
  const dpool = o.defence === "none" ? 0 : o.defence === "block" ? T.blockPool : T.dodgePool;
  const d = dpool > 0 ? val(dpool) : u;
  return { u, d };
}

/* attack options of A available against T in round r (delay < r) */
function optionsVs(M, A, T) {
  const key = A.i * 64 + T.i;
  let hit = M.pairCache.get(key);
  if (hit) return hit;
  const dist = distOf(M, A, T);
  // a target that can already shoot / strike A from where it stands keeps its position (it does not walk into melee): then only A closes the distance
  const tHolds = M.P.holdRanged && T.attacks.some((o) => !o.charge && o.reach >= dist && o.reach > 0);
  const close = Math.max(0.5, A.mv + (tHolds ? 0 : M.P.closeFactor * T.mv));
  hit = A.attacks.filter((o) => !(o.charge && (M.P.noCharge || (A.flies && M.P.flyNoCharge)))).map((o) => {
    let delay = 0, pen = 0;
    if (dist === Infinity) delay = Infinity;
    else if (o.charge && dist < 1) delay = Infinity;                       // a charge crosses at least one border
    else if (dist > o.reach) delay = Math.max(0, Math.ceil((dist - o.reach) / close) - 1);
    else if (!o.charge && o.rmin > 0 && dist < o.rmin) pen = 3;            // closer than the minimum range: -3 dice
    return { o, delay, pen };
  }).filter((x) => x.delay !== Infinity);
  M.pairCache.set(key, hit);
  return hit;
}

/* static reference offense: mean over standing enemies of the best defended expected damage per action (delay ignored) */
function refOffense(M, A) {
  const es = M.profs.filter((x) => x.side !== A.side && !x.out);
  if (!es.length || !A.attacks.length) return 0;
  let s = 0;
  A.dmgTo = new Float64Array(M.profs.length);
  for (const T of es) {
    let best = 0;
    for (const { o, pen } of optionsVs(M, A, T)) best = Math.max(best, attackValue(M, A, o, T, A.minions ? Math.min(10, A.hp) : 1, A.pushW, pen).d);
    A.dmgTo[T.i] = best;
    s += best;
  }
  const groups = A.minions ? Math.ceil(A.hp / 10) : 1;
  return (s / es.length) * A.speed * groups;
}

/* zone distance of two profiles, cached per pair (positions are static in the model) */
function distOf(M, A, T) {
  const key = A.i * 64 + T.i;
  let d = (M.distCache ??= new Map()).get(key);
  if (d === undefined) { d = Z.distance(M.map, { zone: A.zone, alt: A.alt }, { zone: T.zone, alt: T.alt }); M.distCache.set(key, d); }
  return d;
}

/* can A and T be in the same zone by round r (banter needs the same zone; closing the distance as for a melee attack) */
function meleeReady(M, A, T, r) {
  const dist = distOf(M, A, T);
  if (dist === Infinity) return false;
  if (dist === 0) return true;
  const close = Math.max(0.5, A.mv + M.P.closeFactor * T.mv);
  return Math.ceil(dist / close) - 1 <= r - 1;
}

/* ------------------------------------------------------------------ fluid fight ------------------------------------------------------------------ */

/* mute: side whose output is zeroed (undisturbed time-to-kill of the other side) */
function fluid(M, { mute = null, noChallenge = false } = {}) {
  const { P, profs } = M, n = profs.length;
  const hp = profs.map((p) => (p.out ? 0 : p.hp));
  const dealt = new Float64Array(n), taken = new Float64Array(n), breakAt = new Array(n).fill(null);
  profs.forEach((p, i) => { if (p.out) breakAt[i] = 0; });
  // challenges (any number): each has its own CR / time left, a side that works it and whether it decides the fight
  const cs = (noChallenge ? [] : M.chs).map((ch) => ({ ch, cr: ch.cr, timeLeft: ch.timeLeft ?? Infinity, delivered: 0, done: ch.cr <= 0, failed: false, lastRate: 0, deciding: ch.required !== false }));
  const fOpen = () => cs.some((c) => c.deciding && c.ch.side === "friendly" && !c.done);
  let chFailed = false;
  const res = profs.map((p) => p.res), fled = new Array(n).fill(false);
  const alive = (i) => hp[i] > EPS;
  const pushWOf = (i) => { const p = profs[i]; return res[i] <= 0 ? 0 : p.pushBase * Math.min(1, res[i] / P.pushResolveNeed); };
  const drain = new Float64Array(n);
  const sideIdx = (s) => profs.filter((p) => p.side === s).map((p) => p.i);
  const fI = sideIdx("friendly"), eI = sideIdx("enemy");
  let round = 0, winner = null;
  const objPlan = [], assign = [];
  const hpFracSum = (idx) => idx.reduce((s, i) => s + (alive(i) ? hp[i] : 0), 0);
  const hp0Sum = (idx) => idx.reduce((s, i) => s + profs[i].hp0, 0);
  while (round < P.maxRounds) {
    const fAlive = fI.filter(alive), eAlive = eI.filter(alive);
    if (!fAlive.length && !eAlive.length && round > 0) { winner = "draw"; break; }
    if (!fAlive.length) { winner = "enemy"; break; }
    if (cs.some((c) => c.deciding && c.ch.side === "enemy" && c.done)) { winner = "enemy"; break; }        // a solved enemy challenge is an enemy win
    if (!eAlive.length && !fOpen()) { winner = "friendly"; break; }
    if (mute === "enemy" && !eAlive.length && !fOpen()) { winner = "friendly"; break; }
    round++;
    const planned = new Float64Array(n), incoming = profs.map(() => []);
    const mult = (i) => { const p = profs[i]; if (p.minions) return 1; const f = hp[i] / (P.soft * p.hp0); return f >= 1 ? 1 : Math.max(0, f); };
    const heals = [];
    // ---- challenge: like the policy, a hero works on an objective while its value (sixes * objectiveValue, urgency, CR) beats its best attack
    // several challenges compete for the same workers: a fighter takes the best-scoring open challenge of its side (one objective action per round), or attacks
    const objSet = new Map();                 // i -> { k: challenge index, out: sixes expected this round, rate, quick }
    if (cs.length) {
      const cand = new Map();
      cs.forEach((c, k) => {
        if (c.done || c.failed) return;
        // the last round of a time limit counts in full when the clock ticks at the end of the round (book reading, default); only "ownCard" cuts it short
        const roundW = c.timeLeft <= 1 && M.state.options?.challengeTick === "ownCard" ? 0.5 : 1;
        const urg = c.timeLeft === Infinity ? 1 : 1 + 1 / Math.max(1, c.timeLeft);
        for (const o of M.chInfo[k].opts) {
          if (!alive(o.p.i) || o.delay > round - 1) continue;
          const score = Math.max(0, o.pool / 6 + 0.4) * P.challenge.objectiveValue * urg * Math.min(1.5, 0.6 + c.cr / 4);
          const cur = cand.get(o.p.i);
          if (!cur || score > cur.score) cand.set(o.p.i, { score, k, o, roundW });
        }
      });
      for (const [i, cd] of cand) {
        const alt = profs[i].offense * P.challenge.attackBias, foes = profs[i].side === "friendly" ? eAlive : fAlive;
        if (cd.score > alt || foes.length === 0) objSet.set(i, { k: cd.k, out: cd.o.per * mult(i) * cd.roundW, rate: cd.o.per * mult(i), quick: cd.o.quick });
      }
    }
    assign[round] = [...objSet].map(([i, ob]) => ({ i, k: ob.k, per: ob.rate / Math.max(1e-9, mult(i)), roundW: ob.out / Math.max(1e-9, ob.rate) }));
    objPlan[round] = [...objSet].filter(([, ob]) => !ob.quick).map(([i]) => i);       // heroes whose full action goes into the objective this round (the distribution core removes their attack)
    // ---- attack planning
    const act = [];
    for (const side of ["friendly", "enemy"]) {
      if (mute === side) continue;
      const me = side === "friendly" ? fAlive : eAlive, foes = (side === "friendly" ? eI : fI).filter(alive);
      if (!foes.length) continue;
      const order = me.slice().sort((a, b) => profs[b].offense - profs[a].offense);
      for (const ai of order) {
        const A = profs[ai], m = mult(ai);
        if (m <= 0) continue;
        const ob = objSet.get(ai);
        const attacksPossible = !(ob && !ob.quick);
        const groups = A.minions ? Math.max(1, Math.ceil(hp[ai] / 10)) : 1;
        const nAct = A.speed * groups;
        for (let k = 0; k < nAct; k++) {
          const gsize = A.minions ? (k % groups === groups - 1 ? hp[ai] - 10 * (groups - 1) : 10) : 1;
          let best = null;
          if (attacksPossible && A.attacks.length) {
            for (const ti of foes) {
              const T = profs[ti];
              const remain = hp[ti] - planned[ti];
              if (remain <= EPS * 10 && foes.some((x) => hp[x] - planned[x] > EPS * 10)) continue;
              let bo = null;
              for (const { o, delay, pen } of optionsVs(M, A, T)) {
                if (delay > round - 1) continue;
                const v = attackValue(M, A, o, T, gsize, pushWOf(ai), pen);
                if (!bo || v.d > bo.v.d) bo = { o, v, pen };
              }
              if (!bo) continue;
              const hpFrac = T.hp0 > 0 ? Math.max(0, hp[ti]) / T.hp0 : 1;
              const sc = bo.v.d * (1 + P.focus * (1 - Math.min(1, hpFrac))) * (1 + P.threatW * T.threat / (1 + T.threat));
              if (!best || sc > best.sc) best = { ti, bo, sc };
            }
          }
          // utility swing
          let util = null;
          for (const u of A.utils) {
            if (u.cost === "full" && !attacksPossible) continue;
            if (!util || u.value > util.value) util = u;
          }
          const atkVal = best ? best.bo.v.d : 0;
          if (util && util.value * P.utilW > atkVal && (util.cost !== "free" || true)) {
            if (util.kind === "heal") {
              const allies = (side === "friendly" ? fI : eI).filter(alive);
              let tgt = null, miss = 0;
              for (const x of allies) { const mm = profs[x].hp0 - hp[x]; if (mm > miss) { miss = mm; tgt = x; } }
              if (tgt !== null) { heals.push({ ti: tgt, v: Math.min(miss, util.value * P.healW) * m, from: ai }); continue; }
            } else {
              // swing applied against the most threatening foe
              let tgt = foes[0];
              for (const x of foes) if (hp[x] - planned[x] > EPS && (profs[x].threat > profs[tgt].threat || hp[tgt] - planned[tgt] <= EPS)) tgt = x;
              const v = util.value * P.utilW * m;
              act.push({ ai, ti: tgt, u: v, d: v, m: 1, area: false });
              planned[tgt] += v;
              continue;
            }
          }
          if (best) {
            const v = best.bo.v;
            act.push({ ai, ti: best.ti, u: v.u * m, d: v.d * m, m, area: best.bo.o.area, o: best.bo.o, gsize, pen: best.bo.pen });
            // a failed roll is pushed: the pusher pays stress
            const w = pushWOf(ai);
            if (w > 0) { const pool = A.minions ? A.attrs[best.bo.o.attr] + Math.min(9, gsize - 1) : best.bo.o.pool; drain[ai] += P.pushStress * w * (1 - hitProbs(pool, 0, 0).p1) * clampN(pool) / 9 * 0.8 * (A.minions ? 1 / groups : 1); }
            planned[best.ti] += 0.5 * (v.u + v.d) * m;
          }
        }
      }
    }
    // ---- banter: the free quick action pressures the Resolve of whoever can break
    const stressIn = new Float64Array(n);
    if (P.banterUse > 0) for (const side of ["friendly", "enemy"]) {
      if (mute === side) continue;
      const me = side === "friendly" ? fAlive : eAlive, foes = (side === "friendly" ? eI : fI).filter((i) => alive(i) && res[i] > 0 && !fled[i]);
      for (const ai of me) {
        const A = profs[ai];
        if (mult(ai) <= 0) continue;
        let best = null;
        for (const ti of foes) {
          const T = profs[ti];
          if (T.huge) continue;
          if (!meleeReady(M, A, T, round)) continue;
          const sc = expNet(A.presence, T.presence) * (T.canFlee ? 1 + P.fleeP : 0.6) * (1 + 0.5 * (1 - Math.min(1, res[ti] / Math.max(1, T.res0))));
          if (!best || sc > best.sc) best = { ti, sc, e: expNet(A.presence, T.presence) };
        }
        if (best) stressIn[best.ti] += best.e * P.banterUse * mult(ai);
      }
    }
    // ---- apply: one defence per round per target against the biggest saving
    for (const a of act) incoming[a.ti].push(a);
    const hpBefore = hp.slice();
    const dmgTotal = new Float64Array(n);
    for (let ti = 0; ti < n; ti++) {
      const list = incoming[ti];
      if (!list.length) continue;
      const T = profs[ti];
      let sumU = 0, bestSave = 0;
      for (const a of list) { sumU += a.u; bestSave = Math.max(bestSave, a.u - a.d); }
      const canDef = hp[ti] > EPS && mult(ti) > 0;
      const tot = sumU - (canDef ? P.defUse * bestSave : 0);
      dmgTotal[ti] += tot;
      const k = sumU > 0 ? tot / sumU : 1;
      for (const a of list) dealt[a.ai] += a.u * k;
      // area attacks hit the other foes in the target zone as well
      for (const a of list) if (a.area) {
        for (const oi of (profs[a.ai].side === "friendly" ? eI : fI)) {
          if (oi === ti || !alive(oi) || profs[oi].zone !== T.zone) continue;
          const v = attackValue(M, profs[a.ai], a.o, profs[oi], a.gsize, pushWOf(a.ai), a.pen).d * a.m;
          dmgTotal[oi] += v; dealt[a.ai] += v;
        }
      }
    }
    for (const h of heals) { dmgTotal[h.ti] -= h.v; }
    for (let i = 0; i < n; i++) {
      if (!dmgTotal[i] && !heals.length) continue;
      const before = hp[i];
      const after = Math.min(profs[i].hp0, Math.max(0, before - dmgTotal[i]));
      if (dmgTotal[i] > 0) taken[i] += Math.min(before, dmgTotal[i]);
      hp[i] = after < P.outBelow ? 0 : after;
      if (before > EPS && hp[i] <= EPS && breakAt[i] === null) breakAt[i] = round - 1 + Math.min(1, before / Math.max(EPS, dmgTotal[i]));
    }
    for (let i = 0; i < n; i++) {
      const stress = stressIn[i] + drain[i];
      if (stress <= 0 || !(hpBefore[i] > EPS)) continue;
      const before = res[i];
      res[i] = Math.max(0, before - stress);
      if (before > 0 && res[i] <= 0 && profs[i].canFlee && !fled[i]) {
        fled[i] = true;
        if (hp[i] > EPS) { const keep = 1 - P.fleeP; hp[i] *= keep; if (hp[i] <= EPS) { hp[i] = 0; } if (breakAt[i] === null && hp[i] <= EPS) breakAt[i] = round; }
      }
    }
    // ---- challenge progress
    if (cs.length) {
      const d = new Float64Array(cs.length), rate = new Float64Array(cs.length);
      for (const [i, ob] of objSet) if (hpBefore[i] > EPS) { d[ob.k] += ob.out; rate[ob.k] += ob.rate; }
      let lost = false;
      cs.forEach((c, k) => {
        if (c.done || c.failed) return;
        c.delivered += d[k]; c.cr -= d[k];
        if (rate[k] > 0) c.lastRate = rate[k];
        if (c.cr <= 0.05) c.done = true;
        c.timeLeft -= 1;
        if (!c.done && c.timeLeft <= 0) { c.failed = true; if (c.deciding && c.ch.side === "friendly") lost = true; }       // a failed friendly challenge is an enemy win, a failed enemy one is only neutralised
      });
      if (lost) { winner = "enemy"; chFailed = true; break; }
    }
    if (mute === "friendly" && !fI.some(alive)) { winner = "enemy"; break; }
  }
  let timedOut = false;
  if (!winner) {
    timedOut = true;
    const fa = hpFracSum(fI) / Math.max(1, hp0Sum(fI)), ea = hpFracSum(eI) / Math.max(1, hp0Sum(eI));
    winner = fa > ea ? "friendly" : ea > fa ? "enemy" : "draw";
  }
  const endTime = (idx) => { let t = 0; for (const i of idx) t = Math.max(t, breakAt[i] ?? (profs[i].out ? 0 : P.maxRounds)); return t; };
  const remain = winner === "friendly" ? hpFracSum(fI) / Math.max(1, hp0Sum(fI)) : winner === "enemy" ? hpFracSum(eI) / Math.max(1, hp0Sum(eI)) : 0;
  return {
    winner, rounds: timedOut ? 40 : round, timedOut, margin: timedOut ? 0 : winner === "friendly" ? remain : winner === "enemy" ? -remain : 0,
    hp, dealt, taken, breakAt, objPlan, assign, killTime: { friendly: endTime(eI), enemy: endTime(fI) },    // friendly kill time = when the last enemy fell
    // capacity: what the party could deliver by the deadline if it kept working (after an early finish the last rate carries on to the time limit)
    challenges: cs.map((c) => ({ done: c.done, failed: c.failed, cr: c.cr, delivered: c.delivered, total: c.ch.cr, capacity: c.delivered + (c.done && c.timeLeft !== Infinity ? Math.max(0, c.timeLeft - 0.5) * c.lastRate : 0) + (c.done && c.timeLeft === Infinity ? 1e3 * c.lastRate : 0) })),
    challenge: null, chFailed,
  };
}

/* ------------------------------------------------------------------ distribution core ------------------------------------------------------------------ */
/* Every combatant carries a discrete Health distribution D[h] (h = 0 means out: broken / knocked out / fled; for a minion group h = members left). A round is resolved action
   by action in K_ORD initiative orders (two shuffles and their reverses, so every pair of actors acts first exactly half of the time); an attack changes the target's distribution
   with the real chance to hit and the real damage after armor (single hit, Double Damage on a second net six), a block that wins by surplus sixes counterattacks, and a fighter
   only acts with the probability that it is still standing at its turn. Marginals are averaged over the orders at the end of the round (mean field). A hero / major NPC that is
   broken keeps a rallyable share (crit roll D6 + excess below 9) that returns to 1-2 Health at the rally chance while a team mate still stands. The fight is decided when one
   side is out: first-passage probabilities of the two sides' "everyone out" events give the win chances and the undecided remainder. */

const PERMS = new Map();
function perms(n, K) {
  const key = n * 16 + K;
  let hit = PERMS.get(key);
  if (hit) return hit;
  hit = [];
  let x = (Math.imul(n, 2654435761) + 12345) >>> 0;
  for (let k = 0; k < K; k += 2) {
    const a = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; const j = (x >>> 8) % (i + 1); const t = a[i]; a[i] = a[j]; a[j] = t; }
    hit.push(a, a.slice().reverse());
  }
  PERMS.set(key, hit);
  return hit;
}

/* what ONE attack of option o by A does to T: damage values and the probabilities of the damage outcomes (undefended / defended), plus the counterattack when T blocks */
function outcomeOf(M, A, o, T, size, w, pen) {
  const P = M.P;
  let pool = o.pool - pen;
  if (A.minions) pool = A.attrs[o.attr] + (o.dice ?? 0) - pen + Math.min(9, Math.max(0, size - 1));
  if (T.restrained) pool += 2;
  const arm = o.bypass ? 0 : T.armor;
  const n1 = Math.max(0, o.dmg - arm), n2 = Math.max(0, 2 * o.dmg - arm);
  const dpool = o.defence === "none" ? 0 : o.defence === "block" ? T.blockPool : T.dodgePool;
  const u = hitProbs(pool, 0, w), d = dpool > 0 ? hitProbs(pool, dpool, w) : u;
  const dp = P.dblP;
  const uq2 = u.p2 * dp, uq1 = u.p1 - uq2, dq2 = d.p2 * dp, dq1 = d.p1 - dq2;
  const oc = { n1, n2, uq1, uq2, dq1, dq2, evd: dq1 * n1 + dq2 * n2, evu: uq1 * n1 + uq2 * n2, cq1: 0, cq2: 0, cn1: 0, cn2: 0, dm1: 0, dm2: 0 };
  // a dodge won by surplus sixes moves the defender away from the attacker (tactics.dodgeMove: one zone per surplus six)
  if (dpool > 0 && o.defence === "dodge" && !T.restrained) { oc.dm2 = d.c2; oc.dm1 = d.c1 - d.c2; }
  if (dpool > 0 && o.defence === "block" && !o.charge && T.counterDmg > 0 && o.spec?.kind !== "shooting" && !o.spec?.noCounter) {
    const cq2 = d.c2 * dp;
    oc.cq2 = cq2; oc.cq1 = d.c1 - cq2;
    oc.cn1 = Math.max(0, T.counterDmg - A.armor); oc.cn2 = Math.max(0, 2 * T.counterDmg - A.armor);
  }
  return oc;
}


/* ------------------------------------------------------------------ approach tempo (dyn) ------------------------------------------------------------------ */
/* Every pair of opposing fighters carries a distribution over their zone distance (0 .. DM). A fighter acts on its target at the distance it really is at its turn:
   - something to attack from where it stands (ranged within [min, max], a charge from 1..move, a blow in the same zone) -> attacks, no movement (the policy never closes in on a target it can already hit);
   - otherwise it moves toward the target (a quick action, a shooter stops at its maximum range) and, if the full action is left and the new place allows a blow, strikes after the move;
   - a charge or a move spends the quick action: no block / dodge until the next turn (closeDef);
   - the target of a dodge-defended attack (charge, shooting) that wins the dodge by surplus sixes steps away from the attacker (kiting), as far as the map has room. */

function clusterOf(M, i) {
  const c = (M.clusters ??= []);
  if (!c[i]) { const A = M.profs[i]; c[i] = M.profs.filter((x) => x.i !== i && distOf(M, A, x) === 0).map((x) => x.i); }
  return c[i];
}

/* extra zones the defender T can put between itself and an attacker standing at A's start position (map room behind T) */
/* zone-to-zone distances of a map (breadth-first, ground level), cached per map object */
const ZD = new WeakMap();
function zoneDists(map) {
  let t = ZD.get(map);
  if (!t) {
    const ids = [...map.zones.keys()], idx = new Map(ids.map((z, i) => [z, i]));
    const d = ids.map(() => new Array(ids.length).fill(Infinity));
    ids.forEach((z, i) => ids.forEach((w, j) => { if (j >= i) { const v = Z.distance(map, { zone: z, alt: 0 }, { zone: w, alt: 0 }); d[i][j] = d[j][i] = v; } }));
    ZD.set(map, (t = { ids, idx, d }));
  }
  return t;
}
function roomOf(M, T, A, post = 1) {
  if (post > 0) {          // the defender has walked toward the attacker from its start: that way back is free as well (a shooter that holds its place only has the room behind it)
    const d0 = distOf(M, T, A);
    return roomOf(M, T, A, -1) + (T.rangedMax > 0 || !M.P.roomShare ? 0 : Math.max(0, Math.min(d0, M.P.DM) - post) * M.P.roomShare);
  }
  if (post < 0) post = 1;
  if (post === 0) {      // the attacker stands in T's zone: any step away counts, as far as the map goes from T's zone
    const ek = -1 - T.i;
    let e = (M.roomCache ??= new Map()).get(ek);
    if (e === undefined) {
      e = 0;
      const zt = zoneDists(M.map), row = zt.d[zt.idx.get(T.zone)];
      for (let j = 0; j < row.length; j++) if (Number.isFinite(row[j]) && row[j] > e) e = row[j];
      e = Math.min(e, 6);
      M.roomCache.set(ek, e);
    }
    return e;
  }
  const key = T.i * 64 + A.i;
  let r = (M.roomCache ??= new Map()).get(key);
  if (r === undefined) {
    const d0 = distOf(M, T, A);
    if (!Number.isFinite(d0)) r = 0;
    else {
      r = 0;
      const zt = zoneDists(M.map), row = zt.d[zt.idx.get(A.zone)];
      for (let j = 0; j < row.length; j++) if (Number.isFinite(row[j]) && row[j] - d0 > r) r = row[j] - d0;
      r = Math.min(r, 6);
    }
    M.roomCache.set(key, r);
  }
  return r;
}

/* distance after A spends a quick action moving toward a target at distance k (a shooter stops at its maximum range) */
function destAfterMove(A, k) {
  const mv = Math.max(1, A.mv);
  let kd = Math.max(0, k - mv);
  if (A.rangedMax > 0 && k > A.rangedMax) kd = Math.max(A.rangedMax, kd);
  return kd;
}

/* per candidate pair: the best attack available at each distance (atK) and the best one after a move (mvK) */
function candTables(M, A, T, gsize, w) {
  const P = M.P, DM = P.DM;
  const key = ((A.i * 64 + T.i) * 16 + Math.min(15, gsize)) * 8 + Math.round(w * 7);
  const cache = (M.candCache ??= new Map());
  let ct = cache.get(key);
  if (ct !== undefined) return ct;
  const opts = A.attacks.filter((o) => !(o.charge && (P.noCharge || (A.flies && P.flyNoCharge)))).map((o) => {
    const oc0 = outcomeOf(M, A, o, T, gsize, w, 0);
    return { o, oc0, oc3: !o.charge && o.rmin > 0 ? outcomeOf(M, A, o, T, gsize, w, 3) : null };
  });
  if (!opts.length) { cache.set(key, null); return null; }
  const pickAt = (k, noCharge) => {
    let best = null;
    for (const x of opts) {
      const o = x.o;
      let ok, oc;
      if (o.charge) { ok = !noCharge && k >= 1 && k <= o.reach; oc = x.oc0; }
      else { ok = k <= o.reach; oc = x.oc3 && k < o.rmin ? x.oc3 : x.oc0; }
      if (!ok) continue;
      const ev = o.charge ? oc.evd * P.chargeW : oc.evd;
      if (!best || ev > best.ev) best = { o, oc, ev, charge: !!o.charge };
    }
    return best;
  };
  const atK = new Array(DM + 1).fill(null), mvK = new Array(DM + 1).fill(null), atNC = new Array(DM + 1).fill(null);
  for (let k = 0; k <= DM; k++) {
    atK[k] = A.flies && k >= 1 && P.flyClose ? null : pickAt(k, false);       // a mover's power move scores 10 against any attack: it closes with the power first, even with a gun in reach
    atNC[k] = atK[k] && atK[k].charge ? pickAt(k, true) : atK[k];
    if (k >= 1 && !atK[k]) { const kd = destAfterMove(A, k); const b = kd < k ? pickAt(kd, true) : null; if (b) mvK[k] = { ...b, kd }; }
  }
  let bo = null;
  for (const x of opts) { const ev = x.oc0.evd; if (!bo || ev > bo.ev) bo = { o: x.o, oc: x.oc0, pen: 0, ev }; }
  ct = { atK, mvK, atNC, bo };
  cache.set(key, ct);
  return ct;
}


/* move probability mass in the distance distributions: events [from bin, to bin, share of the bin], applied once per action to the pair (a, t) and to every foe of a standing in t's zone */
const SCR = new Float64Array(64), SUM = new Float64Array(64);
function foeGroup(M, a, t) {
  const key = a * 64 + t;
  const c = (M.foeGroups ??= new Map());
  let g = c.get(key);
  if (!g) { const side = M.profs[a].side; g = { key: t, xs: [t, ...clusterOf(M, t).filter((x) => M.profs[x].side !== side)] }; for (const x of g.xs) g.key = Math.min(g.key, x); c.set(key, g); }
  return g;
}
function applyEvents(v, evs, cap, DM) {
  if (!v) return;
  SCR.set(v); SUM.fill(0);
  for (let q = 0; q < evs.length; q++) SUM[evs[q][0]] += evs[q][2];
  for (let q = 0; q < evs.length; q++) {
    const e = evs[q], b = e[0];
    const sc = SUM[b] > cap ? cap / SUM[b] : 1;       // an actor moves once per action, however many candidate targets share the zone
    const m = e[2] * sc * SCR[b];
    if (m > 0) { v[b] -= m; v[e[1]] += m; }
  }
}
function addMoves(M, mvg, a, t, evs) {
  const g = foeGroup(M, a, t);
  let e = mvg.get(g.key);
  if (!e) mvg.set(g.key, (e = { xs: g.xs, evs: [] }));
  for (const ev of evs) e.evs.push(ev);
}
function flushMoves(M, ddk, a, mvg, cap) {
  const DM = M.P.DM;
  for (const e of mvg.values()) for (const x of e.xs) applyEvents(ddk[a][x], e.evs, cap, DM);
}
/* t wins a dodge against a's attack by surplus sixes and steps away: events [bin, mass, P(surplus 1), P(surplus >= 2), room, mass already moved into the bin] move t away from a (and a's zone mates) */
const RET = new Float64Array(96);
function retreatPair(M, ddk, profs, a, t, evs) {
  const DM = M.P.DM, q = ddk[a][t];
  let n = 0;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i], post = e[0], have = q[post] + e[5];
    if (have < 1e-9) continue;
    const f = Math.min(1, e[1] / have);
    if (e[2] > 0) { RET[n++] = post; RET[n++] = Math.min(DM, post + Math.min(1, e[4])); RET[n++] = f * e[2]; }
    if (e[3] > 0) { RET[n++] = post; RET[n++] = Math.min(DM, post + Math.min(2, e[4])); RET[n++] = f * e[3]; }
  }
  if (!n) return;
  const xs = foeGroup(M, t, a).xs;
  for (let j = 0; j < xs.length; j++) {
    const v = ddk[t][xs[j]];
    if (!v) continue;
    SCR.set(v);
    for (let k = 0; k < n; k += 3) { const b = RET[k] | 0, b2 = RET[k + 1] | 0, m = RET[k + 2] * SCR[b]; v[b] -= m; v[b2] += m; }
  }
}

/* ch.4 "Help From Others": an idle ally in the same zone gives +1 die (up to 3) for its full action. Greedy like the policy: the strongest attackers claim the weakest allies
   while the extra dice are worth more than what the helper would do itself. The helped attack is blended with the unhelped one (helpUse = how often the helper is still unspent). */
function planHelp(M, entries, profs, w) {
  const P = M.P;
  const order = entries.filter((e) => e.cands.length && !e.ut && !profs[e.ai].minions).sort((a, b) => b.cands[0].bo.oc.evd - a.cands[0].bo.oc.evd);
  const taken = new Set();
  for (const e of order) {
    if (taken.has(e)) continue;
    const A = profs[e.ai], c0 = e.cands[0], T = profs[c0.ti];
    const hs = order.filter((h) => h !== e && !taken.has(h) && h.ai !== e.ai && profs[h.ai].side === A.side && profs[h.ai].zone === A.zone).sort((a, b) => a.cands[0].bo.oc.evd - b.cands[0].bo.oc.evd);
    let cur = c0.bo.oc.evd, k = 0, ocK = null;
    const chosen = [];
    for (const h of hs) {
      if (k >= 3) break;
      const oc2 = outcomeOf(M, A, c0.bo.o, T, 1, w(e.ai), c0.bo.pen - (k + 1));
      if (oc2.evd - cur > h.cands[0].bo.oc.evd) { chosen.push(h); cur = oc2.evd; k++; ocK = oc2; } else break;
    }
    if (!k) continue;
    taken.add(e);
    const t = P.helpUse, a = c0.bo.oc;
    for (const h of chosen) { taken.add(h); h.actP = (h.actP ?? 1) * (1 - t); }
    const bl = (x, y) => x * (1 - t) + y * t;
    c0.bo = { ...c0.bo, oc: { ...a, uq1: bl(a.uq1, ocK.uq1), uq2: bl(a.uq2, ocK.uq2), dq1: bl(a.dq1, ocK.dq1), dq2: bl(a.dq2, ocK.dq2), cq1: bl(a.cq1, ocK.cq1), cq2: bl(a.cq2, ocK.cq2), evd: bl(a.evd, ocK.evd), evu: bl(a.evu, ocK.evu) } };
  }
}

/* share of fighters broken by `e` excess damage that is not knocked unconscious by the crit (D6 + e < 9) */
const rallyFrac = (e) => (e <= 2 ? 1 : e >= 8 ? 0 : (8 - e) / 6);

/* damage to the standing states of D in place: probability a1 of n1 points, a2 of n2 points. Mass that reaches 0 is out; for heroes / majors part of it can rally (R[i]) */
function hurt(D, a1, n1, a2, n2, R, i, nl = false) {
  if (a1 + a2 <= 0) return;
  const rally = R !== null;
  const stay = 1 - a1 - a2;
  for (let h = 1; h < D.length; h++) {
    const m = D[h];
    if (m < 1e-15) continue;
    D[h] = m * stay;
    if (n1 > 0) { const t = nl ? Math.max(1, h - n1) : h - n1; if (t > 0) D[t] += m * a1; else { D[0] += m * a1; if (rally) R[i] += m * a1 * rallyFrac(-t); } } else D[h] += m * a1;
    if (n2 > 0) { const t = nl ? Math.max(1, h - n2) : h - n2; if (t > 0) D[t] += m * a2; else { D[0] += m * a2; if (rally) R[i] += m * a2 * rallyFrac(-t); } } else D[h] += m * a2;
  }
}
/* fractional damage (utility swing): floor / ceil mix, applied with probability `prob` to every standing state */
function hurtFrac(D, prob, amt, R, i) {
  const fl = Math.floor(amt), fr = amt - fl;
  hurt(D, prob * (1 - fr), fl, prob * fr, fl + 1, R, i, true);        // a swing (Barrier, Stun, ...) wears a fighter down but is not a hit: it never breaks anybody
}
function healDist(D, prob, amt, cap) {
  const fl = Math.floor(amt), fr = amt - fl;
  for (let h = Math.min(D.length - 1, cap); h >= 1; h--) {
    const m = D[h] * prob;
    if (m < 1e-15) continue;
    D[h] -= m;
    D[Math.min(cap, h + fl)] += m * (1 - fr); D[Math.min(cap, h + fl + 1)] += m * fr;
  }
}
const meanAlive = (d) => { let s = 0, m = 0; for (let h = 1; h < d.length; h++) { s += d[h]; m += h * d[h]; } return s > 1e-12 ? m / s : 0; };
const expHealth = (d) => { let m = 0; for (let h = 1; h < d.length; h++) m += h * d[h]; return m; };

/* The marginals are CONDITIONAL on "the fight is still running". When a side's "everybody is out" probability (product of its members' out masses) grows by `dlt`, that mass ends the
   fight (the other side wins); the side's marginals are conditioned on not having been all out (exact for a product measure) and the running mass S shrinks. This is what makes a
   1-Health duel exact: whoever lands the first hit ends the fight before the other acts. st = { S, wF, wE, Qb: [Pall-out F, E baseline], fin[], po[] }. */
/* P(everybody of a side is out) from the members' out masses: independent members would make a big side look nearly unbreakable, but real fights have a shared luck factor
   (the same dice, the same attackers). One-factor model: every member's out chance is shifted by corr * z on the logit scale, z at 5 Gauss-Hermite nodes. */
const GH_Z = [-2.8570, -1.3556, 0, 1.3556, 2.8570], GH_W = [0.011257, 0.222076, 0.533333, 0.222076, 0.011257];
const EZ = [0, 0, 0, 0, 0]; let ezCorr = -1;
function allOut(Wd, idx, corr) {
  if (idx.length === 1) return Wd[idx[0]][0];
  let lo = 1;
  for (const i of idx) { const o = Wd[i][0]; if (o < lo) lo = o; }
  if (lo < 1e-5) return 0;
  if (corr <= 0) { let q = 1; for (const i of idx) q *= Wd[i][0]; return q; }
  let ind = 1;
  for (const i of idx) ind *= Wd[i][0];
  if (corr !== ezCorr) { ezCorr = corr; for (let k = 0; k < 5; k++) EZ[k] = Math.exp(corr * GH_Z[k]); }
  let q = 0;
  for (let k = 0; k < 5; k++) {
    let pr = 1;
    const ez = EZ[k];
    for (const i of idx) { const odds = ez * Wd[i][0] / (1 - Wd[i][0] + 1e-12); pr *= odds / (1 + odds); }
    q += GH_W[k] * pr;
  }
  return Math.max(q, ind);
}
function settle(Wd, Rr, st, sides, corr, mask = 3) {
  for (let side = 0; side < 2; side++) {
    if (!(mask & (1 << side))) continue;
    const idx = sides[side];
    const Q = allOut(Wd, idx, corr);
    const dlt = Q - st.Qb[side];
    if (dlt <= 1e-9) { if (Q < st.Qb[side]) st.Qb[side] = Q; continue; }
    const m = st.S * dlt;                                  // newly ended mass: this side is out
    for (const i of sides[1 - side]) { st.fin[i] += m * expHealth(Wd[i]); st.po[i] += m * Wd[i][0]; }
    for (const i of idx) st.po[i] += m;
    if (side === 1) st.wF += m; else st.wE += m;
    st.S -= m;
    if (dlt > 1 - 1e-9) { st.S = 0; return; }
    const inv = 1 / (1 - dlt);
    for (const i of idx) {
      const d = Wd[i], o = d[0], no = Math.max(0, (o - dlt) * inv);
      let sum = no;
      for (let h = 1; h < d.length; h++) { d[h] *= inv; sum += d[h]; }
      d[0] = no;
      if (sum > 1.000001) { const f = 1 / sum; for (let h = 0; h < d.length; h++) d[h] *= f; }       // the shared-luck sum can exceed a member's own out mass; the ended mass stays (calibrated), the marginals stay a distribution
      if (Rr[i] > 0) Rr[i] = o > 1e-15 ? Math.min(Rr[i] * (no / o), no) : 0;
    }
    st.Qb[side] = allOut(Wd, idx, corr);
  }
}
const newSt = (n, Qb) => ({ S: 1, wF: 0, wE: 0, Qb: Qb.slice(), fin: new Float64Array(n), po: new Float64Array(n) });

/* a grappled target as seen by attackers: restrained (+2 dice, no defence) */
const restrainedView = (T) => (T.__r ??= { ...T, restrained: true });

/* ch.4 "Grapple" as the default policy (tactics.mjs grappleScore / scoreAttack) plays it. A grab (FIGHTING vs block) holds the foe: it can only try to break free (STRENGTH vs the holder's,
   quick action), is restrained (+2 dice, no block / dodge) and the holder's own action becomes an undefended slugfest blow (the grapple attack). The policy takes a grab when its score beats the
   best attack: score = max(legacy floor p * grapLegacy * (1 + threat / 4), p * rounds held * (denied threat + own gain + allies' gain * 0.7) - hurdle). Same quantities here (unpushed
   probabilities like the policy's estimates; the target's current Health from its distribution). A holder that already holds a foe (gl) spends its action on the grapple attack. */
function polScore(M, A, o, T, pen, gsize, dT, extra) {
  const P = M.P;
  const oc = outcomeOf(M, A, o, T, gsize, 0, pen);
  const exp = oc.dq1 * oc.n1 + oc.dq2 * oc.n2;
  const hpFrac = Math.min(1, meanAlive(dT) / Math.max(1, T.H));
  let fin = 0, al = 0;
  for (let h = 1; h < dT.length; h++) { const m = dT[h]; if (!m) continue; al += m; fin += m * (h <= oc.n1 ? oc.dq1 + oc.dq2 : h <= oc.n2 ? oc.dq2 : 0); }
  fin = al > 0 ? fin / al : 0;
  return exp * (1 + P.focus * (1 - hpFrac)) * (1 + P.threatW * T.threat / (1 + T.threat)) + fin * (1 + T.threat) + (extra ?? 0);
}
function planGrapple(M, entries, profs, S) {
  const P = M.P, { dist, pst, round, gp, gb, gl, gbPlan, pushWOf } = S;
  const extra = [];
  const done = new Set();
  for (const e of entries) {
    const ai = e.ai, A = profs[ai];
    if (e.fol || e.ut || A.minions || !A.slugOpt || done.has(ai)) continue;
    done.add(ai);
    const w = pushWOf(ai);
    // already holding: this action (gl share) is the grapple attack on the held foe
    if (gl[ai] > 0.02) {
      let held = -1, hv = 0;
      for (let t = 0; t < profs.length; t++) if (gb[t] === ai && gp[t] > hv) { hv = gp[t]; held = t; }
      if (held >= 0 && pst[held] > 0.02) {
        const ocG = outcomeOf(M, A, { ...A.slugOpt, defence: "none" }, restrainedView(profs[held]), 1, w, 0);
        extra.push({ ai, cands: [{ ti: held, bo: { o: A.slugOpt, pen: 0, oc: ocG }, sc: 1, area: null, noGrap: true }], ut: null, fol: true, actP: Math.min(1, gl[ai]) });
        e.actP = (e.actP ?? 1) * (1 - Math.min(1, gl[ai]));
      }
    }
    if (!A.grapOk || gl[ai] > 0.5) continue;
    // the policy's score of the best attack now (focus / threat weights, finisher bonus)
    let bestAtk = 0;
    for (const c of e.cands) bestAtk = Math.max(bestAtk, polScore(M, A, c.bo.o, profs[c.ti], c.bo.pen, c.gsize ?? 1, dist[c.ti]));
    const poolG = Math.max(1, A.attrs.fighting - A.pen.fighting);
    let best = null;
    for (const T of profs) {
      if (T.side === A.side || pst[T.i] < 1e-3 || T.huge || T.minions || T.kind === "vehicle" || gp[T.i] > 0.4) continue;
      const opts = optionsVs(M, A, T);
      let adj = Infinity;
      for (const x of opts) if (x.o.charge || x.o.reach === 0) adj = Math.min(adj, x.delay);
      const sOpt = opts.find((x) => x.o.id === "slugfest");
      if (!sOpt || (sOpt.delay > round - 1 && !(round - 1 > adj))) continue;
      // static part per pair: grab chance, hold time, denied threat, what each ally gains from a restrained target
      const key = ai * 64 + T.i;
      let cg = (M.gcache ??= new Map()).get(key);
      if (!cg) {
        const p1 = hitProbs(poolG, T.blockPool, 0).p1;
        const pBreak = hitProbs(Math.max(1, T.attrs.strength - T.pen.strength), Math.max(1, A.attrs.strength - A.pen.strength), 0).p1;
        let thr = 0;
        for (const o of T.attacks) thr = Math.max(thr, hitProbs(o.pool, 0, 0).p1 * Math.max(0, o.dmg - A.armor));
        const allies = [];
        for (const B of profs) {
          if (B.side !== A.side || B.i === ai || B.minions) continue;
          let g = 0, dl = Infinity;
          for (const { o, delay } of optionsVs(M, B, T)) {
            const d = o.reach > 0 ? T.attrs.agility : T.attrs.fighting;
            const v = (hitProbs(o.pool + 2, 0, 0).p1 - hitProbs(o.pool, d, 0).p1) * Math.max(0, o.dmg - T.armor);
            if (v > g) { g = v; dl = delay; }
          }
          if (g > 0) allies.push({ i: B.i, g, dl });
        }
        cg = { p1, pBreak, hold: Math.min(P.grapHold, 1 / Math.max(0.05, pBreak)), deny: (1 - pBreak) * thr * P.grapDeny * 0.8, legacy: p1 * P.grapLegacy * (1 + T.threat / 4), allies, pU: hitProbs(poolG, 0, w).p1, pD: hitProbs(poolG, T.blockPool, w).p1 };
        M.gcache.set(key, cg);
      }
      if (cg.p1 < 0.005) continue;
      const ocGA = { ...A.slugOpt, defence: "none" };
      const after = polScore(M, A, ocGA, restrainedView(T), 0, 1, dist[T.i]);
      let before = 0;
      for (const c of e.cands) if (c.ti === T.i) before = polScore(M, A, c.bo.o, T, c.bo.pen, c.gsize ?? 1, dist[T.i]);
      let ally = 0;
      for (const a of cg.allies) if (pst[a.i] > 0.2 && a.dl <= round - 1) ally += a.g;
      const gain = Math.max(0, cg.hold * (cg.deny + (after - before) + ally * P.grapAlly) * P.grapW);
      const score = Math.max(cg.legacy, Math.max(0, cg.p1 * gain - P.grapHurdle) + cg.p1 * 0.05);
      if (!best || score > best.score) best = { score, ti: T.i, pU: cg.pU, pD: cg.pD };
    }
    if (best && best.score > bestAtk) {
      e.fb = e.cands; e.cands = []; e.grap = { ti: best.ti, pU: best.pU, pD: best.pD };
      if (gp[best.ti] < 0.3) gbPlan[best.ti] = ai;
    }
  }
  entries.push(...extra);
}

/* mute: side that does nothing (undisturbed time to kill of the other side). objPlan[round] = heroes that spend the round on a challenge objective instead of attacking */
function dfight(M, { mute = null, objPlan = null } = {}) {
  const { P, profs } = M, n = profs.length, K_ORD = P.orders;
  const dist = profs.map((p) => { const d = new Float64Array(p.H + 1); d[p.h0i] = 1; return d; });
  const RR = new Float64Array(n);
  const res = profs.map((p) => p.res), fled = new Array(n).fill(false);
  const sideIdx = (s) => profs.filter((p) => p.side === s).map((p) => p.i);
  const fI = sideIdx("friendly"), eI = sideIdx("enemy"), sides = [fI, eI];
  const W = Array.from({ length: K_ORD }, () => profs.map((p) => new Float64Array(p.H + 1)));
  const WR = Array.from({ length: K_ORD }, () => new Float64Array(n));
  const dealt = new Float64Array(n), halfAt = new Array(n).fill(null);
  const prodOut = (idx) => allOut(dist, idx, mute ? P.corrMute : P.corr);
  const pushWOf = (i) => { const p = profs[i]; return res[i] <= 0 ? 0 : p.pushBase * Math.min(1, res[i] / P.pushResolveNeed); };
  const dealtK = new Float64Array(n);
  const gp = new Float64Array(n), gb = new Int16Array(n).fill(-1), gpK = Array.from({ length: K_ORD }, () => new Float64Array(n));       // grapple state: P(grappled | alive) and the holder
  const grapOn = !mute && P.grapW > 0;
  // engagement: eng[i][j] = chance that i and j stand in the same zone. Whoever has to close the distance does it with its attack (a move is a quick action, a charge costs the quick action too),
  // so it has no block / dodge left until its next turn and the fighter that did not need to move gets a free blow.
  const eng = profs.map((a, i) => Float64Array.from(profs, (b, j) => (i === j || distOf(M, a, b) === 0 ? 1 : 0)));
  const engK = Array.from({ length: K_ORD }, () => profs.map(() => new Float64Array(n)));
  // approach tempo (dyn): dd[i][j] = distribution of the zone distance of an opposing pair (the same array for [i][j] and [j][i]), kept per initiative order and averaged at the end of the round
  const DM = P.DM, dyn = !!P.dyn && (M.apart || P.forceDyn) && (P.dynAll || M.armed) && (!mute || !!P.dynMute);       // the undisturbed time-to-kill runs (mute) may use the static approach delay: cheaper
  const mkDD = () => { const m = profs.map(() => new Array(n).fill(null)); for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (profs[i].side !== profs[j].side) m[i][j] = m[j][i] = new Float64Array(DM + 1); return m; };
  const dd = mkDD(), ddK = Array.from({ length: K_ORD }, mkDD);
  // a shooter holds its place and can only step back over the ground behind it: room[i] = zones it still has (expected value over the scenarios; every retreat uses some of it)
  const bud = new Float64Array(n).fill(Infinity), budK = Array.from({ length: K_ORD }, () => new Float64Array(n));
  if (dyn && P.retreat > 0) for (const p of profs) if (p.rangedMax > 0) { let r = 0; for (const x of profs) if (x.side !== p.side) r = Math.max(r, roomOf(M, p, x, -1)); bud[p.i] = r; }
  if (dyn) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dd[i][j]) { const d = distOf(M, profs[i], profs[j]); dd[i][j][Number.isFinite(d) ? Math.min(DM, d) : DM] = 1; }
  let grapN = 0;
  const G = newSt(n, [prodOut(fI), prodOut(eI)]);
  // a plain NPC / minion group that starts at 0 Resolve (stressed out) leaves on its first turn with the policy's flee chance
  if (!mute && P.fleeStart > 0) {
    let any = false;
    for (const p of profs) if (p.canFlee && !p.out && p.res <= 0 && p.c.resolve?.max > 0) {
      fled[p.i] = true; any = true;
      const d = dist[p.i];
      for (let h = 1; h < d.length; h++) { const mv = d[h] * P.fleeStart; d[h] -= mv; d[0] += mv; }
    }
    if (any) settle(dist, RR, G, sides, P.corr);
  }
  const trace = { S: [], pst: [] };
  let rounds = 0, tKill = 0, round = 0, lastH = -1, PtPrev = mute ? prodOut(mute === "enemy" ? eI : fI) : 0;
  const maxR = P.maxRounds, sett = mute ? () => {} : settle;
  while (round < maxR) {
    const pRun = mute ? 1 - PtPrev : G.S;
    if (pRun < (dyn ? P.stopMass : 0.002)) break;
    round++;
    rounds += pRun; tKill += pRun;
    const pst = dist.map((d) => 1 - d[0]);
    if (!mute) { trace.S[round] = pRun; trace.pst[round] = pst; }
    const objNow = objPlan && objPlan[round] && objPlan[round].length ? new Set(objPlan[round]) : null;
    // ---- plan the actions of the round from the state at its start
    const entries = [], drain = new Float64Array(n);
    const pbOf = new Float64Array(n).fill(1), gl = new Float64Array(n), gbPlan = new Int16Array(n).fill(-1);
    if (grapOn) for (let t = 0; t < n; t++) if (gp[t] > 1e-4 && gb[t] >= 0) {
      const A = profs[gb[t]], T = profs[t];
      pbOf[t] = hitProbs(Math.max(1, T.attrs.strength - T.pen.strength), Math.max(1, A.attrs.strength - A.pen.strength), 0.5).p1;
      gl[gb[t]] += gp[t];
    }
    for (const ai of [...fI, ...eI]) {
      const A = profs[ai];
      if (mute === A.side || pst[ai] < 1e-4) continue;
      const foes = (A.side === "friendly" ? eI : fI).filter((x) => pst[x] > 1e-4);
      if (!foes.length) continue;
      const mAlive = meanAlive(dist[ai]);
      const groups = A.minions ? Math.max(1, Math.ceil(mAlive / 10 - 1e-9)) : 1;
      const xtra = A.extraFull && res[ai] >= 1 ? 1 : 0;       // an extra full action for 1 stress (Quickness)
      if (xtra) drain[ai] += pst[ai];
      const nAct = A.speed * groups + xtra, w = pushWOf(ai), atkOK = !(objNow && objNow.has(ai));
      let util = null;
      for (const u of A.utils) if (!util || u.value > util.value) util = u;
      for (let k = 0; k < nAct; k++) {
        const gsize = A.minions ? Math.max(1, Math.round(k % groups === groups - 1 ? mAlive - 10 * (groups - 1) : 10)) : 1;
        const cands = [];
        if (atkOK && A.attacks.length) for (const ti of foes) {
          const T = profs[ti];
          if (dyn) {
            if (!dd[ai][ti] || distOf(M, A, T) === Infinity) continue;
            const ct = candTables(M, A, T, gsize, w);
            if (!ct) continue;
            const sc = ct.bo.oc.evd * (1 + P.focus * (1 - Math.min(1, meanAlive(dist[ti]) / Math.max(1, T.hpInit)))) * (1 + P.threatW * T.threat / (1 + T.threat));
            let area = null;
            if (ct.bo.o.area) area = foes.filter((x) => x !== ti && profs[x].zone === T.zone).map((x) => ({ ti: x, oc: outcomeOf(M, A, ct.bo.o, profs[x], gsize, w, 0) }));
            cands.push({ ti, bo: ct.bo, sc, area, gsize, atK: ct.atK, mvK: ct.mvK, atNC: ct.atNC, dyn: true });
            continue;
          }
          let bo = null;
          const opts = optionsVs(M, A, T);
          // the first melee / charge attack closes the distance; from the next round on the two stand in the same zone: no more charges, plain slugfest without delay
          let adj = Infinity;
          for (const x of opts) if (x.o.charge || x.o.reach === 0) adj = Math.min(adj, x.delay);
          for (const { o, delay, pen } of opts) {
            if (o.charge) { if (round - 1 !== delay) continue; }
            else if (delay > round - 1 && !(o.reach === 0 && round - 1 > adj)) continue;
            const oc = outcomeOf(M, A, o, T, gsize, w, pen);
            const ev = o.charge ? oc.evd * P.chargeW : oc.evd;
            if (!bo || ev > bo.ev) bo = { o, pen, oc, ev };
          }
          if (!bo) continue;
          bo.closing = bo.o.charge || (bo.o.reach === 0 && distOf(M, A, T) > 0);
          const hpFrac = Math.min(1, meanAlive(dist[ti]) / Math.max(1, T.hpInit));
          const sc = bo.oc.evd * (1 + P.focus * (1 - hpFrac)) * (1 + P.threatW * T.threat / (1 + T.threat));
          let area = null;
          if (bo.o.area) area = foes.filter((x) => x !== ti && profs[x].zone === T.zone).map((x) => ({ ti: x, oc: outcomeOf(M, A, bo.o, profs[x], gsize, w, bo.pen) }));
          cands.push({ ti, bo, sc, area, gsize });
        }
        cands.sort((a, b) => b.sc - a.sc);
        if (cands.length > 4) cands.length = 4;
        const atkVal = cands.length ? cands[0].bo.oc.evd : 0;
        let ut = null;
        if (util && util.value * P.utilW > atkVal) {
          if (util.kind === "heal") {
            let tgt = -1, miss = 0;
            for (const x of (A.side === "friendly" ? fI : eI)) { if (pst[x] < 0.3) continue; const mm = profs[x].H - meanAlive(dist[x]); if (mm > miss) { miss = mm; tgt = x; } }
            if (tgt >= 0) ut = { heal: true, ti: tgt, v: Math.min(miss, util.value * P.healW) };
          } else {
            let tgt = foes[0];
            for (const x of foes) if (pst[x] > 0.3 && (profs[x].threat > profs[tgt].threat || pst[tgt] <= 0.3)) tgt = x;
            ut = { heal: false, ti: tgt, v: util.value * P.utilW };
          }
        }
        if (!ut && cands.length && w > 0) {
          const c0 = cands[0].bo.o, pool = A.minions ? A.attrs[c0.attr] + Math.min(9, gsize - 1) : c0.pool;
          drain[ai] += pst[ai] * P.pushStress * w * (1 - hitProbs(pool, 0, 0).p1) * clampN(pool) / 9 * 0.8 * (A.minions ? 1 / groups : 1);
        }
        if (ut || cands.length) entries.push({ ai, cands, ut, fol: xtra > 0 && k === nAct - 1 });       // the Quickness action is taken in the same turn: it follows the actor's first entry
      }
    }
    if (grapOn) planGrapple(M, entries, profs, { dist, pst, round, gp, gb, gl, gbPlan, pushWOf, foesOf: (A) => (A.side === "friendly" ? eI : fI), fI, eI });
    if (P.helpUse > 0 && entries.length > 1) planHelp(M, entries, profs, pushWOf);
    // ---- resolve the round in K_ORD initiative orders (conditional marginals, fight ends inside the order) and average
    if (entries.length) {
      const mains = []; for (let q = 0; q < entries.length; q++) if (!entries[q].fol) mains.push(q);
      const folOf = new Map(); for (let q = 0; q < entries.length; q++) if (entries[q].fol) { const host = mains.find((m) => entries[m].ai === entries[q].ai); if (host !== undefined) (folOf.get(host) ?? folOf.set(host, []).get(host)).push(q); else mains.push(q); }
      const ords = perms(mains.length, K_ORD);
      dealtK.fill(0);
      const sts = [];
      for (let k = 0; k < K_ORD; k++) {
        const Wk = W[k], Rk = WR[k];
        for (let i = 0; i < n; i++) Wk[i].set(dist[i]);
        Rk.set(RR);
        const st = newSt(n, G.Qb);
        sts.push(st);
        const used = new Float64Array(n), u1 = new Float64Array(n);       // used = P(both quick slots of the round are gone: no more defence), u1 = P(at least one is gone) (dyn: a fighter has a quick action and a full action that can be spent as a quick one)
        const slot = (i, c) => { used[i] += c * (u1[i] - used[i]); u1[i] += c * (1 - u1[i]); };       // one slot spent with probability c
        const gpk = gpK[k];
        gpk.set(gp);
        const engk = engK[k], ddk = ddK[k];
        for (let i = 0; i < n; i++) engk[i].set(eng[i]);
        if (dyn) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dd[i][j]) ddk[i][j].set(dd[i][j]);
        const budk = budK[k]; budk.set(bud);
        const acted = new Uint8Array(n);
        const seq = []; for (const mi of ords[k]) { seq.push(mains[mi]); const f = folOf.get(mains[mi]); if (f) seq.push(...f); }
        for (const ei of seq) {
          if (st.S < 1e-9) break;
          const e = entries[ei], ai = e.ai, A = profs[ai];
          acted[ai] = 1;
          const pa0 = 1 - Wk[ai][0];
          if (pa0 < 1e-7) continue;
          let able = 1;                                                               // a grappled fighter can only try to break free (quick action) and attacks only when that works
          if (gpk[ai] > 1e-6) { able = 1 - gpk[ai] * (1 - pbOf[ai]); if (!e.fol) gpk[ai] *= 1 - pbOf[ai]; }
          let pa = pa0 * P.actEff * (e.actP ?? 1) * able;                             // chance that a standing fighter really spends the action on this (movement, orders, rallying take turns too)
          let cl = e.cands;
          if (e.grap) {                                                               // grapple attack: the target is held with the chance the grab lands; if somebody was faster the action is a plain blow on the restrained foe
            const g = e.grap, gT0 = gpk[g.ti];
            if (1 - Wk[g.ti][0] < 1e-6) continue;
            const paG = pa * (1 - gT0);
            if (paG > 1e-9) {
              const pdg = P.defUse * (1 - used[g.ti]);
              if (dyn) {
                const vq = ddk[ai][g.ti];
                if (vq) {
                  const reach = Math.max(1, A.mv);
                  let moved = 0;
                  for (let b = 1; b <= reach && b <= DM; b++) moved += vq[b];
                  used[ai] += (1 - used[ai]) * paG * moved * P.closeDef; u1[ai] += (1 - u1[ai]) * paG * moved;
                  for (let b = 1; b <= reach && b <= DM; b++) { const m = paG * vq[b]; vq[b] -= m; vq[0] += m; }
                  for (const x of clusterOf(M, g.ti)) { const vx = profs[x].side !== A.side ? ddk[ai][x] : null; if (!vx) continue; for (let b = 1; b <= reach && b <= DM; b++) { const m = paG * vx[b]; vx[b] -= m; vx[0] += m; } }
                }
              } else if (distOf(M, A, profs[g.ti]) > 0) { const q = paG * (1 - engk[ai][g.ti]); used[ai] += (1 - used[ai]) * q * P.closeDef; engk[ai][g.ti] += (1 - engk[ai][g.ti]) * paG; engk[g.ti][ai] = engk[ai][g.ti]; }
              grapN += st.S * G.S * paG / K_ORD;
              if (dyn) slot(g.ti, pdg * paG); else used[g.ti] += pdg * paG;
              gpk[g.ti] += paG * ((1 - pdg) * g.pU + pdg * g.pD);
            }
            if (gT0 < 1e-3 || !e.fb.length) continue;
            cl = e.fb; pa *= gT0;
          }
          if (e.ut) {
            const T = profs[e.ut.ti];
            if (e.ut.heal) healDist(Wk[e.ut.ti], pa, e.ut.v, T.H);
            else { dealtK[ai] += st.S * pa * (1 - Wk[e.ut.ti][0]) * e.ut.v; hurtFrac(Wk[e.ut.ti], pa, e.ut.v, T.rallier ? Rk : null, T.i); sett(Wk, Rk, st, sides, P.corr, T.side === "friendly" ? 1 : 2); }
            continue;
          }
          let rem = 1;
          if (dyn && cl.length && cl[0].dyn) {
            const pm = pa / pa0;                                                       // chance the actor really spends the action (given that it stands)
            let first = null;
            let mvg = null;
            const agg = [];
            for (const c of cl) {
              if (rem < P.remMin) break;
              const ti = c.ti, T = profs[ti], D = Wk[ti];
              const s = 1 - D[0];
              if (s < 1e-6) continue;
              if (!first) first = c;
              const q = ddk[ai][ti];
              if (!q) continue;
              const gT = c.noGrap ? 0 : gpk[ti];
              let mvEv = null, retEv = null;
              let avail = 0, nAgg = 0, areaF = 0;
              const fm = pm * rem;                                                     // share of a distance bin whose actor acts on this target (the pair distances are conditional on both standing)
              let carry = 0;
              for (let b = 0; b <= DM; b++) {
                let qb = q[b];
                if (qb < 1e-7) continue;
                if (qb < P.binMin) { carry += qb; continue; }          // very unlikely distances are folded into the next likelier one (the Health loops are the expensive part)
                qb += carry; carry = 0;
                const ch0 = c.atK[b] ?? c.mvK[b];
                if (!ch0) continue;
                // the quick action a fighter spent defending earlier in the round is gone: no charge, no move before the blow (P.quickLoss scales it)
                const u0 = (ch0.charge || !c.atK[b]) ? u1[ai] * P.quickLoss : 0;
                for (let br = 0; br < 2; br++) {
                const ch = br === 0 ? ch0 : (u0 > 1e-6 ? c.atNC[b] : null), wBr = br === 0 ? 1 - u0 : u0;
                if (!ch || wBr < 1e-6) continue;
                avail += qb * wBr;
                const oc = ch.oc, closing = br === 0 && (ch.charge || !c.atK[b]);
                const pdef = P.defUse * (1 - used[ti]) * (1 - gT);
                const base = pa * rem * qb * wBr;
                let a1 = base * ((1 - pdef) * oc.uq1 + pdef * oc.dq1), a2 = base * ((1 - pdef) * oc.uq2 + pdef * oc.dq2);
                if (gT > 1e-4) {
                  const ocR = (ch.ocR ??= outcomeOf(M, A, { ...ch.o, defence: "none" }, restrainedView(T), c.gsize ?? 1, pushWOf(ai), 0));
                  a1 = (1 - gT) * a1 + gT * base * ocR.uq1; a2 = (1 - gT) * a2 + gT * base * ocR.uq2;
                }
                if (P.defTwice) slot(ti, pdef * base); else { used[ti] += pdef * base * (1 - used[ti]); u1[ti] += pdef * base * (1 - u1[ti]); }       // one defence per round (the policy keeps the full action for the blow) or two (a defence can also take the full action)
                let post = b, inMass = 0;
                if (!closing) slot(ai, base * s);                                      // the blow takes the full action: the quick action is still there for a defence
                if (closing) {                                                         // a charge / a move first: both are gone for the rest of the round
                  used[ai] += (1 - used[ai]) * base * s * P.closeDef; u1[ai] += (1 - u1[ai]) * base * s;
                  post = ch.charge ? 0 : ch.kd;
                  if (post !== b && fm * wBr > 1e-4) (mvEv ??= []).push([b, post, fm * wBr]);
                  inMass = post !== b ? fm * qb * wBr : 0;
                }
                if (oc.dm1 + oc.dm2 > 0 && P.retreat > 0 && pdef > 0) {                // the target wins its dodge by surplus sixes and steps away (kiting)
                  let room = (c.rooms ??= [])[post] ?? (c.rooms[post] = roomOf(M, T, A, post));
                  let m1 = oc.dm1, m2 = oc.dm2;
                  const bt = post > 0 ? budk[ti] : Infinity;                           // a shooter's room behind it is used up by its retreats
                  if (bt < room) { room = bt; m1 *= Math.min(1, bt); m2 *= Math.min(1, bt / 2); }
                  if (room > 0 && fm * qb * wBr * pdef * P.retreat * (m1 + m2) > 3e-3) {
                    (retEv ??= []).push([post, fm * qb * wBr * pdef * P.retreat, m1, m2, room, inMass]);
                    if (bt < Infinity) budk[ti] = Math.max(0, bt - fm * qb * wBr * pdef * P.retreat * (m1 * Math.min(1, room) + 2 * m2 * Math.min(1, room / 2)));
                  }
                }
                // the distance bins that use the same attack are applied as one blow (the Health loops are the expensive part)
                let g = null;
                for (let q = 0; q < nAgg; q++) if (agg[q].oc === oc) { g = agg[q]; break; }
                if (!g) { g = agg[nAgg++] ??= { oc: null, a1: 0, a2: 0, k1: 0, k2: 0 }; g.oc = oc; g.a1 = g.a2 = g.k1 = g.k2 = 0; }
                g.a1 += a1; g.a2 += a2;
                areaF += base * s;
                if (oc.cq1 + oc.cq2 > 0 && pdef > 0) { const wgt = rem * s * qb * wBr; g.k1 += wgt * pdef * oc.cq1; g.k2 += wgt * pdef * oc.cq2; }
                }
              }
              for (let q = 0; q < nAgg && st.S >= 1e-9; q++) {
                const g = agg[q], oc = g.oc;
                dealtK[ai] += st.S * s * (g.a1 * oc.n1 + g.a2 * oc.n2);
                const oBefore = D[0];
                hurt(D, g.a1, oc.n1, g.a2, oc.n2, T.rallier ? Rk : null, ti);
                let moved = D[0] - oBefore > 1e-4;
                if (c.area && q === 0) for (const ar of c.area) {
                  const T2 = profs[ar.ti], f = areaF, o2 = ar.oc;
                  dealtK[ai] += st.S * (1 - Wk[ar.ti][0]) * f * (o2.dq1 * o2.n1 + o2.dq2 * o2.n2);
                  const o2b = Wk[ar.ti][0];
                  hurt(Wk[ar.ti], f * o2.dq1, o2.n1, f * o2.dq2, o2.n2, T2.rallier ? Rk : null, ar.ti);
                  if (Wk[ar.ti][0] - o2b > 1e-4) moved = true;
                }
                if (moved) sett(Wk, Rk, st, sides, P.corr, T.side === "friendly" ? 1 : 2);
                if (st.S < 1e-9) break;
                if (g.k1 + g.k2 > 0) {
                  const oa = Wk[ai][0];
                  hurt(Wk[ai], g.k1, oc.cn1, g.k2, oc.cn2, A.rallier ? Rk : null, ai);
                  dealtK[ti] += st.S * pa * (g.k1 * oc.cn1 + g.k2 * oc.cn2);
                  if (Wk[ai][0] - oa > 1e-4) sett(Wk, Rk, st, sides, P.corr, A.side === "friendly" ? 1 : 2);
                }
              }
              if (st.S < 1e-9) break;
              if (mvEv) addMoves(M, (mvg ??= new Map()), ai, ti, mvEv);
              if (retEv) retreatPair(M, ddk, profs, ai, ti, retEv);
              rem *= 1 - s * avail;
            }
            // whatever could not attack anything walks toward the first target (a quick action: no block / dodge left)
            if (first && rem > 1e-4 && st.S > 1e-9) {
              const q = ddk[ai][first.ti];
              if (q) {
                let mvEv = null;
                let mass = 0, thr = 0;
                for (const x of A.side === "friendly" ? eI : fI) if (!acted[x] && 1 - Wk[x][0] > 0.2) { const X = profs[x]; const mvx = X.mvBase; thr = Math.max(thr, Math.max(X.rangedMax, mvx) + mvx); }
                for (let b = 1; b <= DM; b++) {
                  if (q[b] < 1e-7 || first.atK[b] || first.mvK[b]) continue;
                  const kd = destAfterMove(A, b);
                  const f2 = kd > 0 && kd > thr ? P.move2 * (1 - u1[ai]) : 0;       // a dodge / block spent earlier in the round took one of the two quick slots
                  if (f2 > 1e-6) { const kd2 = destAfterMove(A, kd); mvEv ??= []; if (kd2 < kd) { mvEv.push([b, kd2, pm * rem * f2]); if (f2 < 1) mvEv.push([b, kd, pm * rem * (1 - f2)]); } else mvEv.push([b, kd, pm * rem]); mass += q[b]; }
                  else if (kd < b) { (mvEv ??= []).push([b, kd, pm * rem]); mass += q[b]; }
                }
                if (mvEv) {
                  slot(ai, pa * rem * (1 - Wk[first.ti][0]) * mass);                 // a walk spends the quick action only: the full action can still defend
                  addMoves(M, (mvg ??= new Map()), ai, first.ti, mvEv);
                }
              }
            }
            if (mvg) flushMoves(M, ddk, ai, mvg, pm);
            continue;
          }
          for (const c of cl) {
            if (rem < 1e-5) break;
            const ti = c.ti, T = profs[ti], D = Wk[ti];
            const s = 1 - D[0];
            if (s < 1e-6) continue;
            const wgt = rem * s, oc = c.bo.oc;
            const gT = c.noGrap ? 0 : gpk[ti];                                         // a grappled target is restrained: +2 dice, no block, no dodge
            const pdef = P.defUse * (1 - used[ti]) * (1 - gT);
            const base = pa * rem;
            let a1 = base * ((1 - pdef) * oc.uq1 + pdef * oc.dq1), a2 = base * ((1 - pdef) * oc.uq2 + pdef * oc.dq2);
            if (gT > 1e-4) {
              const ocR = (c.ocR ??= outcomeOf(M, A, { ...c.bo.o, defence: "none" }, restrainedView(T), c.gsize ?? 1, pushWOf(ai), c.bo.pen));
              a1 = (1 - gT) * a1 + gT * base * ocR.uq1; a2 = (1 - gT) * a2 + gT * base * ocR.uq2;
            }
            used[ti] += pdef * base;
            if (c.bo.closing && P.closeDef > 0) {                                      // the attacker closes the distance with this blow: its quick action is gone for the rest of the round
              const q = base * s, open = 1 - engk[ai][ti];
              used[ai] += (1 - used[ai]) * q * open * P.closeDef;
              engk[ai][ti] += open * q; engk[ti][ai] = engk[ai][ti];
            }
            dealtK[ai] += st.S * s * (a1 * oc.n1 + a2 * oc.n2);
            const oBefore = D[0];
            hurt(D, a1, oc.n1, a2, oc.n2, T.rallier ? Rk : null, ti);
            let moved = D[0] - oBefore > 1e-4;
            if (c.area) for (const ar of c.area) {
              const T2 = profs[ar.ti], f = base * s, o2 = ar.oc;
              dealtK[ai] += st.S * (1 - Wk[ar.ti][0]) * f * (o2.dq1 * o2.n1 + o2.dq2 * o2.n2);
              const o2b = Wk[ar.ti][0];
              hurt(Wk[ar.ti], f * o2.dq1, o2.n1, f * o2.dq2, o2.n2, T2.rallier ? Rk : null, ar.ti);
              if (Wk[ar.ti][0] - o2b > 1e-4) moved = true;
            }
            if (moved) sett(Wk, Rk, st, sides, P.corr, T.side === "friendly" ? 1 : 2);        // the hit may end the fight before any counterattack
            if (st.S < 1e-9) break;
            if (oc.cq1 + oc.cq2 > 0 && pdef > 0) {
              const k1 = wgt * pdef * oc.cq1, k2 = wgt * pdef * oc.cq2;
              const oa = Wk[ai][0];
              hurt(Wk[ai], k1, oc.cn1, k2, oc.cn2, A.rallier ? Rk : null, ai);
              dealtK[ti] += st.S * pa * (k1 * oc.cn1 + k2 * oc.cn2);
              if (Wk[ai][0] - oa > 1e-4) sett(Wk, Rk, st, sides, P.corr, A.side === "friendly" ? 1 : 2);
              if (st.S < 1e-9) break;
            }
            rem *= 1 - s;
          }
        }
      }
      // merge: marginals weighted by the mass still running in each order, ended mass averaged
      let sS = 0;
      for (const st of sts) sS += st.S;
      if (sS < 1e-9) { G.wF += G.S * sts.reduce((a, s) => a + s.wF, 0) / K_ORD; G.wE += G.S * sts.reduce((a, s) => a + s.wE, 0) / K_ORD; G.S = 0; }
      else {
        for (let i = 0; i < n; i++) {
          const d = dist[i];
          d.fill(0); RR[i] = 0;
          for (let k = 0; k < K_ORD; k++) { const wk = W[k][i], wt = sts[k].S; if (wt < 1e-12) continue; for (let h = 0; h < d.length; h++) d[h] += wk[h] * wt; RR[i] += WR[k][i] * wt; }
          for (let h = 0; h < d.length; h++) d[h] /= sS;
          RR[i] /= sS;
          dealt[i] += G.S * dealtK[i] / K_ORD;
        }
        for (const st of sts) { G.wF += G.S * st.wF / K_ORD; G.wE += G.S * st.wE / K_ORD; for (let i = 0; i < n; i++) { G.fin[i] += G.S * st.fin[i] / K_ORD; G.po[i] += G.S * st.po[i] / K_ORD; } }
        G.S *= sS / K_ORD;
        G.Qb[0] = prodOut(fI); G.Qb[1] = prodOut(eI);
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { let a = 0; for (let k = 0; k < K_ORD; k++) a += engK[k][i][j] * sts[k].S; eng[i][j] = a / sS; }
        if (dyn) for (let i = 0; i < n; i++) if (bud[i] < Infinity) { let a = 0; for (let k = 0; k < K_ORD; k++) a += budK[k][i] * sts[k].S; bud[i] = a / sS; }
        if (dyn) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dd[i][j]) {
          const v = dd[i][j];
          v.fill(0);
          for (let k = 0; k < K_ORD; k++) { const u = ddK[k][i][j], wt = sts[k].S; if (wt < 1e-12) continue; for (let b = 0; b <= DM; b++) v[b] += u[b] * wt; }
          for (let b = 0; b <= DM; b++) v[b] /= sS;
        }
        if (grapOn) {
          for (let i = 0; i < n; i++) { let a = 0; for (let k = 0; k < K_ORD; k++) a += gpK[k][i] * sts[k].S; gp[i] = a / sS; }
          for (let t = 0; t < n; t++) if (gbPlan[t] >= 0 && gp[t] > 0) gb[t] = gb[t] >= 0 && gp[t] > 0.5 && pst[gb[t]] > 0.5 ? gb[t] : gbPlan[t];
        }
      }
    }
    if (G.S < 1e-9 && !mute) break;
    if (grapOn) for (let t = 0; t < n; t++) if (gp[t] > 0) {
      const h = gb[t];
      if (h < 0) { gp[t] = 0; continue; }
      const before = pst[h], after = 1 - dist[h][0];
      if (before > 1e-6 && after < before) gp[t] *= after / before;
      if (dist[t][0] > 0.999) gp[t] = 0;
    }
    // ---- banter / stress: expected Resolve loss; a stressed-out plain NPC or minion group leaves with fleeP
    const stressIn = new Float64Array(n);
    if (P.banterUse > 0) for (const side of ["friendly", "enemy"]) {
      if (mute === side) continue;
      const me = (side === "friendly" ? fI : eI).filter((i) => pst[i] > 0.05), foes = (side === "friendly" ? eI : fI).filter((i) => pst[i] > 0.05 && res[i] > 0 && !fled[i]);
      for (const ai of me) {
        const A = profs[ai];
        let best = null;
        for (const ti of foes) {
          const T = profs[ti];
          if (T.huge) continue;
          if (!meleeReady(M, A, T, round)) continue;
          const sc = expNet(A.presence, T.presence) * (T.canFlee ? 1 + P.fleeP : 0.6) * (1 + 0.5 * (1 - Math.min(1, res[ti] / Math.max(1, T.res0))));
          if (!best || sc > best.sc) best = { ti, sc, e: expNet(A.presence, T.presence) };
        }
        if (best) stressIn[best.ti] += best.e * P.banterUse * pst[ai];
      }
    }
    for (let i = 0; i < n; i++) {
      const stress = stressIn[i] + drain[i];
      if (stress <= 0 || !(pst[i] > 0.05)) continue;
      const before = res[i];
      res[i] = Math.max(0, before - stress);
      if (before > 0 && res[i] <= 0 && profs[i].canFlee && !fled[i]) {
        fled[i] = true;
        const d = dist[i];
        for (let h = 1; h < d.length; h++) { const mv = d[h] * P.fleeP; d[h] -= mv; d[0] += mv; }
      }
    }
    // ---- rally of broken heroes / major NPCs while a team mate still stands
    for (const p of profs) {
      if (!p.rallier || RR[p.i] < 1e-9 || mute === p.side) continue;
      const mates = p.side === "friendly" ? fI : eI;
      let allOut = 1; for (const j of mates) if (j !== p.i) allOut *= dist[j][0];
      const s = (1 - Math.pow(5 / 6, Math.max(1, p.presence))) * (1 - allOut) * P.rallyUse;
      const mv = RR[p.i] * s, d = dist[p.i];
      d[0] -= mv; d[1] += mv * 0.75; d[Math.min(2, d.length - 1)] += mv * 0.25; RR[p.i] -= mv;
    }
    if (mute) PtPrev = Math.max(PtPrev, prodOut(mute === "enemy" ? eI : fI));
    else settle(dist, RR, G, sides, P.corr);
    for (let i = 0; i < n; i++) if (halfAt[i] === null && dist[i][0] >= 0.5) halfAt[i] = round;
    let tot = 0; for (let i = 0; i < n; i++) tot += expHealth(dist[i]);
    if (dyn) for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dd[i][j]) { let e = 0; for (let b = 1; b <= DM; b++) e += b * dd[i][j][b]; tot += e; }       // closing the distance is progress too
    if (Math.abs(tot - lastH) < 1e-4 && round > 2 && !(objPlan && round < objPlan.length - 1)) break;     // stalled: nobody can hurt anybody (rounds spent on challenge objectives do not count)
    lastH = tot;
  }
  if (mute) {
    tKill += (1 - PtPrev) * Math.max(0, 40 - round);
    return { tKill, rounds, pFriendly: 0, pEnemy: 0, pLeft: 0 };
  }
  // the rest of the running mass: end-of-fight statistics of the undecided remainder
  for (let i = 0; i < n; i++) { G.fin[i] += G.S * expHealth(dist[i]); G.po[i] += G.S * dist[i][0]; }
  const hpMean = Array.from(G.fin);
  const frac = (idx) => { let a = 0, b = 0; for (const i of idx) { a += hpMean[i]; b += Math.max(1, profs[i].hpInit); } return b > 0 ? a / b : 0; };
  return {
    grapN, pFriendly: G.wF, pEnemy: G.wE, pLeft: Math.max(0, G.S), rounds, tKill, dist, RR, hpMean, dealt, pOut: Array.from(G.po),
    breakAt: halfAt, margin: frac(fI) - frac(eI), trace,
  };
}

/* ------------------------------------------------------------------ public API ------------------------------------------------------------------ */

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
export const labelOf = (adv, P = MODEL_PARAMS) => {
  const a = Math.abs(adv), L = P.labels;
  const level = a < L[0] ? "even" : a < L[1] ? "slight" : a < L[2] ? "clear" : "overwhelming";
  return { level, favors: level === "even" ? null : adv > 0 ? "friendly" : "enemy" };
};

/* the rating. params: partial overrides of MODEL_PARAMS (deep-merged one level). */
export function rateEncounter(input, params = null) {
  const P = params ? { ...MODEL_PARAMS, ...params, push: { ...MODEL_PARAMS.push, ...(params.push ?? {}) }, challenge: { ...MODEL_PARAMS.challenge, ...(params.challenge ?? {}) }, cal: { ...MODEL_PARAMS.cal, ...(params.cal ?? {}) } } : MODEL_PARAMS;
  const san = sanitizeInput(input, { requireMap: false });
  input = san.input;
  const M = buildModel(input, P);
  M.sanitizeWarnings = san.warnings;
  const { profs } = M;
  const side = (s) => profs.filter((p) => p.side === s);
  const fSide = side("friendly").filter((p) => !p.out), eSide = side("enemy").filter((p) => !p.out);
  // reference "best offense" per hero (for the comparative advantage of challenge assignment)
  M.refBest = {};
  for (const p of profs) M.refBest[p.i] = p.offense + 0.3;
  const both = fSide.length > 0 && eSide.length > 0;
  const useDist = P.core !== "fluid" && both;
  // the expected-value fluid fight: challenge objectives (and the whole model when core === "fluid"); the distribution core handles the combat itself
  const fl = useDist && !M.chs.length ? null : fluid(M);
  const D = useDist ? dfight(M, { objPlan: fl?.objPlan ?? null }) : null;
  const undF = useDist ? dfight(M, { mute: "enemy" }) : eSide.length ? fluid(M, { mute: "enemy", noChallenge: true }) : null;
  const undE = useDist ? dfight(M, { mute: "friendly" }) : fSide.length ? fluid(M, { mute: "friendly", noChallenge: true }) : null;
  const Tf = !eSide.length ? 0 : useDist ? undF.tKill : undF.killTime.friendly;          // rounds the heroes need to wipe the enemies undisturbed
  const Te = !fSide.length ? P.maxRounds : useDist ? undE.tKill : undE.killTime.enemy;   // rounds the enemies need to wipe the heroes undisturbed
  // the run statistics the report reads (distribution core, or the fluid fight)
  const full = useDist ? {
    rounds: D.rounds, margin: D.margin, winner: D.pFriendly > D.pEnemy && D.pFriendly > D.pLeft ? "friendly" : D.pEnemy > D.pLeft ? "enemy" : "draw",
    dealt: D.dealt, taken: profs.map((p, i) => Math.max(0, p.hpInit - D.hpMean[i])), breakAt: D.breakAt,
  } : fl ?? fluid(M);
  // ---- probability
  let pCombat, pFin = 1;
  if (!fSide.length) pCombat = 0;
  else if (!eSide.length) pCombat = 1;
  else if (useDist) {
    const dec = D.pFriendly + D.pEnemy;
    const r = dec > 1e-9 ? Math.min(1 - 1e-4, Math.max(1e-4, D.pFriendly / dec)) : 0.5;
    const L = Math.log(Math.max(0.05, Te) / Math.max(0.05, Tf));
    const z = P.cal.b0 + P.cal.bD * Math.log(r / (1 - r)) + P.cal.bL * Math.max(-4, Math.min(4, L)) + P.cal.bM * D.margin;
    pCombat = sigmoid(z);
    pFin = Math.min(1, Math.max(0, 1 - D.pLeft * P.leftW));
  } else {
    const L = Math.log(Math.max(0.05, Te) / Math.max(0.05, Tf));
    const z = P.cal.b0 + P.cal.bL * Math.max(-4, Math.min(4, L)) + P.cal.bM * full.margin;
    pCombat = sigmoid(z);
    pFin = sigmoid((P.finishR - full.rounds) / P.finishW);
  }
  pCombat *= pFin;
  // ---- challenges. Rules of the engine (checkEnd): a failed friendly challenge is an enemy win, a solved enemy challenge is an enemy win, the heroes win when no enemy stands and every
  // friendly challenge is solved; hazard-only challenges decide nothing; `required: false` ones are worked but do not decide. Each challenge is worked by its own side with the
  // capacity the fluid fight gives it (workers split their actions between challenges and attacks); the outcomes are combined as independent chances.
  let pF = 1, pEn = 0, chOut = null, chList = [];
  const allCh = M.state.challenges;
  if (allCh.length) {
    const fc = (fl ?? full).challenges ?? [];
    let kk = 0;
    chList = allCh.map((ch, idx) => {
      const base = { index: idx, id: ch.id, name: ch.name ?? `challenge ${idx + 1}`, side: ch.side ?? null, hazardOnly: !!ch.hazardOnly, required: ch.required !== false, cr: ch.cr, timeLimit: ch.timeLimit ?? null };
      if (ch.hazardOnly) return { ...base, p: null, pDone: null, pFail: null, pressure: null, capacity: 0, expectedDelivered: 0 };
      const k = kk++, f = fc[k], info = M.chInfo[k];
      const workers = ch.side === "enemy" ? eSide.length : fSide.length;
      const need = Math.max(0, Math.ceil(ch.cr - 1e-9));
      let capacity = f?.capacity ?? 0;
      // an enemy challenge is only worked while its workers stand and the heroes have not won yet: weigh every planned objective action by the distribution core's survival
      if (ch.side === "enemy" && D && fl?.assign) {
        capacity = 0;
        fl.assign.forEach((list, r) => {
          const S = D.trace.S[r] ?? 0, ps = D.trace.pst[r];
          if (!list || !ps) return;
          for (const a of list) if (a.k === k) capacity += a.per * a.roundW * S * ps[a.i];
        });
      }
      const pDone = workers ? poissonAtLeast(capacity, need) : (need <= 0 ? 1 : 0);
      const rate = info.opts.reduce((s, o) => s + o.per, 0);
      return { ...base, p: ch.side === "enemy" ? 1 - pDone : pDone, pDone, pFail: 1 - pDone, capacity, expectedDelivered: f?.delivered ?? 0, pressure: ch.timeLimit ? ch.cr / Math.max(0.01, rate * ch.timeLimit) : null };
    });
    const goals = [];
    for (const c of chList) {
      if (c.hazardOnly || !c.required) continue;
      if (c.side === "enemy") pEn = 1 - (1 - pEn) * (1 - c.pDone);
      else { pF *= c.pDone; goals.push(c); }
    }
    // the friendly challenges are worked by the SAME fighters: one lucky streak solves all of them, so they are positively correlated. The independent product is too pessimistic,
    // the chance that the pooled output covers the pooled CR (ignoring the single deadlines) too optimistic: blend the two
    if (goals.length > 1 && fSide.length) {
      const pTot = poissonAtLeast(goals.reduce((a, c) => a + c.capacity, 0), goals.reduce((a, c) => a + Math.max(0, Math.ceil(c.cr - 1e-9)), 0));
      pF = Math.pow(pF, 1 - P.challenge.joint) * Math.pow(pTot, P.challenge.joint);
    }
    const lead = chList.find((c) => !c.hazardOnly);
    if (lead) chOut = { cr: lead.cr, timeLimit: lead.timeLimit, expectedDelivered: lead.expectedDelivered, capacity: lead.capacity, pDone: lead.pDone, pressure: lead.pressure };
  }
  const pCh = Math.pow(pF, P.challenge.pBlend) * (1 - pEn);       // the multiplier the challenges put on the fight (calibrate.mjs fits against it)
  const pWin = Math.max(0, Math.min(1, pCombat * pCh));
  const pDraw = Math.min(1 - pWin, (1 - pFin) * (fSide.length && eSide.length ? 1 : 0));
  const pEnemy = Math.max(0, 1 - pWin - pDraw);
  const advantage = pWin - pEnemy;                      // hero win chance minus enemy win chance (a draw counts for neither)
  const sumTaken = (s) => side(s).reduce((a, p) => a + full.taken[p.i], 0);
  const sumDealt = (s) => side(s).reduce((a, p) => a + full.dealt[p.i], 0);
  const dealtShare = (p, s) => { const t = sumDealt(s); return t > 0 ? full.dealt[p.i] / t : 0; };
  const per = profs.map((p) => {
    const foes = profs.filter((x) => x.side !== p.side && !x.out);
    let incoming = 0;
    for (const A of foes) {
      let best;
      if (!p.out && A.dmgTo) best = A.dmgTo[p.i];            // already computed for the reference offense
      else { best = 0; for (const { o, pen } of optionsVs(M, A, p)) best = Math.max(best, attackValue(M, A, o, p, A.minions ? Math.min(10, A.hp) : 1, A.pushW, pen).d); }
      incoming += best * A.speed;
    }
    const avgIn = foes.length ? incoming / foes.length : 0;
    const toughness = avgIn > 0 ? Math.max(0, (p.hp)) / avgIn : Infinity;
    const share = dealtShare(p, p.side);
    const frac = p.hp0 > 0 ? full.taken[p.i] / p.hp0 : 0;
    const pOutD = useDist ? D.pOut[p.i] : sigmoid(6 * (frac - 0.9));
    return {
      id: p.id, name: p.name, side: p.side, kind: p.kind, out: p.out,
      offense: round2(p.offense), toughness: Number.isFinite(toughness) ? round2(toughness) : null,
      health: p.minions ? p.hp : p.c.health.value, armor: p.armor,
      expDamageDealt: round2(full.dealt[p.i]), dealtShare: round3(share),
      expHealthLost: round2(Math.min(full.taken[p.i], useDist ? p.hpInit : p.hp0)), pOut: round3(pOutD), breaksAtRound: full.breakAt[p.i] == null ? null : round2(full.breakAt[p.i]),
      utility: p.utils.length ? round2(Math.max(...p.utils.map((u) => u.value))) : 0,
      contribution: round3(share),
    };
  });
  const sideInfo = (s, Tkill, other) => {
    const list = per.filter((x) => x.side === s && !x.out);
    const mvp = list.slice().sort((a, b) => b.expDamageDealt + b.utility - (a.expDamageDealt + a.utility))[0] ?? null;
    const weak = list.slice().sort((a, b) => (a.breaksAtRound ?? 99) - (b.breaksAtRound ?? 99) || (a.toughness ?? 99) - (b.toughness ?? 99))[0] ?? null;
    return {
      standing: list.length,
      rating: round2(list.reduce((a, x) => a + x.offense, 0) * Math.max(0.01, list.reduce((a, x) => a + (x.toughness ?? 0), 0))),
      offense: round2(list.reduce((a, x) => a + x.offense, 0)),
      health: list.reduce((a, x) => a + x.health, 0),
      roundsToKill: round2(Tkill),          // rounds THIS side needs to wipe the other, undisturbed
      expHealthLost: round2(sumTaken(s)),
      mvp: mvp && { id: mvp.id, name: mvp.name }, weakest: weak && { id: weak.id, name: weak.name },
    };
  };
  return {
    version: 1,
    advantage: round3(advantage), label: labelOf(advantage, P), pWin: round3(pWin), pEnemy: round3(pEnemy), pDraw: round3(pDraw), pCombat: round3(pCombat),
    rounds: round2(full.rounds), margin: round3(full.margin), winner: full.winner,
    sides: { friendly: sideInfo("friendly", Tf, "enemy"), enemy: sideInfo("enemy", Te, "friendly") },
    combatants: per,
    challenge: chOut, challenges: chList,
    pressure: round3(chList.reduce((a, c) => a + (c.hazardOnly || !c.required || c.pressure == null ? 0 : c.side === "enemy" ? -c.pressure : c.pressure), 0)),
    features: { Tf: round2(Tf), Te: round2(Te), L: round3(Math.log(Math.max(0.05, Te) / Math.max(0.05, Tf))), margin: round3(full.margin), pCh: round3(pCh), pFin: round3(pFin), pD: useDist ? round3(D.pFriendly + D.pEnemy > 1e-9 ? D.pFriendly / (D.pFriendly + D.pEnemy) : 0.5) : null, pLeft: useDist ? round3(D.pLeft) : null },
    missing: M.state.missing,
  };
}

const round2 = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000;

/* feature vector only (used by calibrate.mjs) */
export function features(input, params = null) {
  const r = rateEncounter(input, params);
  return r.features;
}

/* internals for diagnostics and tests (not part of the public contract) */
export const _internals = { outcomeOf, optionsVs, dfight, hurt, allOut, buildModel };
