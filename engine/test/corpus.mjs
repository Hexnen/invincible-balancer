/* Corpus loader + validation runner for the book's heroes / villains (64) and NPCs / creatures / minions / vehicles / challenges (81).
   Raw data: data/raw/*.json = LevelDB dumps, an array of [key, doc]:
     !actors!ID  /  !actors.items!ACTORID.ITEMID  /  !actors.items.effects!ACTORID.ITEMID.EFFID  /  !actors.effects!ACTORID.EFFID
   loadActors() assembles them into plain actor objects shaped like `actor.toObject()` (items embedded, item effects embedded, actor effects embedded). */
import fs from "node:fs";
import { actorToCombatant, challengeFromActor, makeCatalogIndex } from "../adapter.mjs";
import { registerAll } from "../effects/index.mjs";
import { createState, runFight, modelErrors } from "../combat.mjs";
import { makeMap } from "../zones.mjs";

const here = (p) => new URL(p, import.meta.url);
const readJson = (p) => JSON.parse(fs.readFileSync(here(p), "utf8"));

export function assembleActors(dump) {
  const actors = new Map(), items = new Map(), itemEffects = new Map(), actorEffects = new Map();
  for (const entry of Array.isArray(dump) ? dump : []) {
    if (!Array.isArray(entry)) continue;                                  // junk entries of a damaged dump are skipped
    const [key, doc] = entry;
    if (typeof key !== "string" || doc === null || typeof doc !== "object") continue;
    const [, coll, rest] = key.split("!");
    if (typeof rest !== "string") continue;
    if (coll === "actors") actors.set(rest, doc);
    else if (coll === "actors.items") items.set(rest, doc);
    else if (coll === "actors.items.effects") { const [aid, iid] = rest.split("."); const k = `${aid}.${iid}`; (itemEffects.get(k) ?? itemEffects.set(k, []).get(k)).push(doc); }
    else if (coll === "actors.effects") { const [aid] = rest.split("."); (actorEffects.get(aid) ?? actorEffects.set(aid, []).get(aid)).push(doc); }
  }
  const out = [];
  for (const [aid, a] of actors) {
    const own = (Array.isArray(a.items) ? a.items : []).map((iid) => {
      const it = items.get(`${aid}.${iid}`);
      if (!it) return null;
      const eff = (itemEffects.get(`${aid}.${iid}`) ?? []);
      const order = new Map((it.effects ?? []).map((id, n) => [id, n]));
      eff.sort((x, y) => (order.get(x._id) ?? 99) - (order.get(y._id) ?? 99));
      return { ...it, effects: eff };
    }).filter(Boolean);
    out.push({ ...a, items: own, effects: actorEffects.get(aid) ?? [] });
  }
  return out;
}

export function loadActors(file) { return assembleActors(readJson(`../../data/raw/${file}.json`)); }
export const loadHeroes = () => loadActors("heroes-villans");
export const loadNpcs = () => loadActors("npcs-creatures");
export const loadCatalog = () => readJson("../../data/catalog.json");
export const loadCatalogIndex = () => makeCatalogIndex(loadCatalog());

/* ------------------------------------------------------------------ fights */
export const corpusMap = () => makeMap(
  [{ id: "A", terrain: "street" }, { id: "B", terrain: "street" }, { id: "C", terrain: "street" }],
  [{ a: "A", b: "B" }, { a: "B", b: "C" }]);

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
function badNumbers(state, res) {
  const bad = [];
  for (const c of state.combatants) {
    for (const [k, v] of Object.entries({ health: c.health?.value, healthMax: c.health?.max, resolve: c.resolve?.value, resolveMax: c.resolve?.max, armor: c.armor, ...c.attrs })) {
      if (!isNum(v)) bad.push(`${c.name}.${k}=${v}`);
      else if (v < 0) bad.push(`${c.name}.${k}<0 (${v})`);
    }
    if (c.minions && !isNum(c.minions.count)) bad.push(`${c.name}.minions.count`);
  }
  for (const k of ["rounds"]) if (!isNum(res[k])) bad.push(`result.${k}=${res[k]}`);
  for (const s of ["friendly", "enemy"]) for (const k of ["healthLeft", "healthLost"]) if (!isNum(res[k]?.[s])) bad.push(`result.${k}.${s}=${res[k]?.[s]}`);
  return bad;
}

const errKey = (m) => String(typeof m === "string" ? m : m?.message ?? m).replace(/\d+(\.\d+)?/g, "N").slice(0, 200);

/* one side-vs-side batch. build() -> fresh { combatants, challenge? } each run. Returns aggregate + collected problems. */
export function runBatch({ build, runs = 200, seed = 1, options = {} }) {
  const agg = { runs, completed: 0, wins: { friendly: 0, enemy: 0, draw: 0 }, rounds: 0, maxRounds: 0, hitCap: 0, exceptions: new Map(), modelErrors: new Map(), nan: new Map(), missing: new Set() };
  const bump = (m, k, ex) => { const e = m.get(k) ?? { n: 0, example: ex }; e.n++; m.set(k, e); };
  const cap = options.maxRounds ?? 30;
  for (let i = 0; i < runs; i++) {
    const before = modelErrors().length;
    let state, ownErrors = false;
    try {
      const input = build(i);
      state = createState({ map: corpusMap(), ...input, seed: (seed * 1000003 + i * 7919) >>> 0, options: { log: false, ...options } });
      const res = runFight(state);
      const own = Array.isArray(state.errors) && state.errors.length ? state.errors : Array.isArray(res?.errors) && res.errors.length ? res.errors : null;   // the core's per-fight list, when it keeps one
      if (own) { ownErrors = true; for (const e of own) bump(agg.modelErrors, errKey(e), String(e?.message ?? e)); }
      agg.completed++;
      agg.wins[res.winner]++;
      agg.rounds += res.rounds; agg.maxRounds = Math.max(agg.maxRounds, res.rounds);
      if (res.rounds >= cap) agg.hitCap++;
      for (const m of res.missing) agg.missing.add(m);
      for (const b of badNumbers(state, res)) bump(agg.nan, b.replace(/-?\d+(\.\d+)?/g, "N"), b);
    } catch (e) {
      const msg = String(e?.message ?? e);
      bump(agg.exceptions, msg.replace(/\d+/g, "N").slice(0, 160), `${msg}\n${(e?.stack ?? "").split("\n").slice(1, 4).join("\n")}`);
    }
    if (!ownErrors) for (const m of modelErrors().slice(before)) bump(agg.modelErrors, errKey(m), m);
  }
  return agg;
}

/* every actor: mirror fights (the actor vs a copy of itself) + optional reference opponents */
export function buildCorpus() {
  registerAll();
  const index = loadCatalogIndex();
  const heroes = loadHeroes(), npcs = loadNpcs();
  return { index, heroes, npcs, all: [...heroes.map((a) => ({ a, group: "hero" })), ...npcs.map((a) => ({ a, group: "npc" }))] };
}

/* challenge actors are fought by two simple reference heroes against the actor's challenge definition */
export function referenceHeroes(index) {
  const mk = (id, attrs, extra = {}) => ({
    _id: id, name: id, type: "superhero",
    system: { attributes: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, { value: v }])), derived: {}, resources: 2 },
    items: [], effects: [], ...extra,
  });
  return [
    actorToCombatant(mk("Ref Brawler", { fighting: 5, agility: 4, strength: 5, reason: 3, intuition: 3, presence: 3 }), { index, side: "friendly", zone: "A", state: "full", id: "ref-brawler" }),
    actorToCombatant(mk("Ref Thinker", { fighting: 3, agility: 4, strength: 3, reason: 5, intuition: 4, presence: 5 }), { index, side: "friendly", zone: "A", state: "full", id: "ref-thinker" }),
  ];
}

export function mirrorBuild(actor, index, opts = {}) {
  return () => ({
    combatants: [
      actorToCombatant(actor, { index, side: "friendly", zone: "A", state: "full", id: "a", ...opts }),
      actorToCombatant(actor, { index, side: "enemy", zone: "B", state: "full", id: "b", ...opts }),
    ],
  });
}
export function versusBuild(actor, opp, index, opts = {}) {
  return () => ({
    combatants: [
      actorToCombatant(actor, { index, side: "friendly", zone: "A", state: "full", id: "a", ...opts }),
      actorToCombatant(opp, { index, side: "enemy", zone: "B", state: "full", id: "b", ...opts }),
    ],
  });
}
export function challengeBuild(actor, index) {
  return () => ({ combatants: referenceHeroes(index), challenge: challengeFromActor(actor) });
}
