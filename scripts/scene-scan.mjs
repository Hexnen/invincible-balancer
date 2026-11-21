/* Scene scan (pure: no Foundry globals at module level, so scripts/test-scan.mjs can run it in Node with mocked tokens).
   scanScene(scene, settings) reads the tokens of a scene and returns what the engine bridge needs:
     items   one entry per fighter / challenge: { key, tokenId, actorId, name, img, kind, side, zone, alt, disposition, hidden, actorData, state }
     zones   [{ id, name, x, y, count, source }]   (x, y in grid squares)
     borders [{ a, b }]                            (zone graph: every zone reachable, see linkZones)
     ignored [{ name, reason }]                    (tokens that were skipped and why)
   Side: token disposition (FRIENDLY -> friendly, HOSTILE -> enemy; NEUTRAL / SECRET only when the settings map them).
   Zones: Scene regions named "zone:<name>" when present (settings.zoneSource "auto" | "regions"), otherwise single-linkage clustering of the
   token centres: tokens closer than `zoneRadius` grid squares (chain: A near B, B near C -> one zone) share a zone. */

export const DISPOSITION = { SECRET: -2, HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1 };
const KINDS = { superhero: "hero", npc: "npc", minions: "minions", challenge: "challenge", vehicle: "vehicle" };
export const ACTION_STATUS = /^(fastAction|slowAction|action[1-9])$/;
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/* ---------- sides ---------- */
export function sideOfDisposition(d, { neutral = "ignore" } = {}) {
  const dispo = typeof d === "number" ? d : DISPOSITION.NEUTRAL;
  if (dispo === DISPOSITION.FRIENDLY) return "friendly";
  if (dispo === DISPOSITION.HOSTILE) return "enemy";
  return neutral === "friendly" || neutral === "enemy" ? neutral : null;   // NEUTRAL and SECRET
}

/* ---------- zones ---------- */
export function zoneLabel(i) {   // A..Z, then AA, AB...
  let s = "", n = i;
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/* points: [{ id, x, y }] in grid squares. Single linkage within `radius`. Clusters are ordered left to right, top to bottom. */
export function clusterPoints(points, radius) {
  const n = points.length, parent = points.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const r = Math.max(0, Number(radius) || 0);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dist(points[i], points[j]) <= r + 1e-9) parent[find(i)] = find(j);
  const groups = new Map();
  points.forEach((p, i) => { const k = find(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); });
  const out = [...groups.values()].map((m) => ({ members: m, x: m.reduce((s, p) => s + p.x, 0) / m.length, y: m.reduce((s, p) => s + p.y, 0) / m.length }));
  out.sort((a, b) => a.x - b.x || a.y - b.y);
  return out;
}

/* Zone graph. Distance between two zones = the smallest gap between any two of their members (grid squares). A minimum spanning tree keeps the map
   connected; every other pair with a gap <= 2 * radius is a border too. (Wider gaps are still ONE border: the simulator has no notion of an
   empty zone in between.) */
export function linkZones(zones, radius) {
  const n = zones.length, gap = (a, b) => {
    let m = Infinity;
    for (const p of a.members) for (const q of b.members) m = Math.min(m, dist(p, q));
    return m;
  };
  const edges = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) edges.push({ i, j, d: gap(zones[i], zones[j]) });
  edges.sort((a, b) => a.d - b.d);
  const parent = zones.map((_, i) => i), find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const out = [], lim = 2 * Math.max(0, Number(radius) || 0);
  for (const e of edges) {
    const a = find(e.i), b = find(e.j);
    if (a !== b) { parent[a] = b; out.push({ a: zones[e.i].id, b: zones[e.j].id }); }
    else if (e.d <= lim) out.push({ a: zones[e.i].id, b: zones[e.j].id });
  }
  return out;
}

/* elevation (scene units) -> the engine's altitude (zones.mjs ALT): 0 ground, 1 elevated, 2 sky high, 3 orbit.
   squares = elevation / grid distance. rules: { skyAt = 10 (squares at which "elevated" becomes sky high), orbitAt = null (squares for orbit; none by default),
   flying = false (the token has a flight status: at elevation 0 it counts as elevated, a flying hero drawn on the ground) } */
export const ALT_RULES = { skyAt: 10, orbitAt: null };
export function altOf(elevation, gridDistance = 1, rules = {}) {
  const e = num(elevation) ?? 0, g = num(gridDistance) > 0 ? Number(gridDistance) : 1;
  const R = { ...ALT_RULES, ...rules }, sq = e / g;
  if (e <= 0) return rules.flying ? 1 : 0;
  if (num(R.orbitAt) > 0 && sq >= Number(R.orbitAt)) return 3;
  return sq < (num(R.skyAt) > 0 ? Number(R.skyAt) : 10) ? 1 : 2;
}
export const FLY_STATUS = /^(fly|flying|hover|hovering|levitate|levitating)$/i;

/* ---------- reading tokens ---------- */
const toArray = (c) => (!c ? [] : Array.isArray(c) ? c : Array.isArray(c.contents) ? c.contents : [...c]);

export function readStatuses(actor) {
  const ids = [];
  try { for (const id of actor?.statuses ?? []) ids.push(String(id)); } catch { /* none */ }
  return ids;
}

export function tokenState(actor, { readActions = true } = {}) {
  const d = actor?.system?.derived ?? {};
  const pair = (r) => { const v = num(r?.value), max = num(r?.max); return v === null && max === null ? null : { value: v ?? max ?? 0, max: max ?? v ?? 0 }; };
  const ids = readStatuses(actor);
  const marks = ids.filter((id) => ACTION_STATUS.test(id));
  return {
    health: pair(d.health), resolve: pair(d.resolve),
    statuses: ids.filter((id) => !ACTION_STATUS.test(id)),
    usedFast: readActions && marks.includes("fastAction"), usedSlow: readActions && marks.includes("slowAction"),
    usedActions: readActions ? marks.length : 0, actionMarks: readActions ? marks : []
  };
}

/* ---------- the live combat (yze-combat / core tracker); see dev/state-input-notes.md ---------- */
/* mode of the action marks: settings.actionMode "fastslow" | "single" | "none", else the marks themselves, else yze-combat's own settings */
function actionModeOf(S, marksSeen) {
  if (["fastslow", "single", "none"].includes(S.actionMode)) return S.actionMode;
  if (marksSeen.some((m) => m === "fastAction" || m === "slowAction")) return "fastslow";
  if (marksSeen.some((m) => /^action[1-9]$/.test(m))) return "single";
  try {
    const g = globalThis.game;
    if (g?.settings?.get("yze-combat", "slowAndFastActions")) return "fastslow";
    if (g?.settings?.get("yze-combat", "singleAction")) return "single";
  } catch { /* module not installed */ }
  return "fastslow";
}

/* combat: a Foundry Combat (or a mock with started, round, turn, turns[{ id, tokenId, initiative, isDefeated }], scene?). -> null or
   { id, round, turn, started, waiting, usable, entries: [{ combatantId, tokenId, initiative, status: "acted"|"current"|"pending", slot, slots, defeated }], current }
   usable = started, the round's initiative is drawn (at least one living combatant has a value) and a turn is active. Entries keep the tracker's order. */
export function readCombat(combat, sceneId = null) {
  if (!combat || !combat.started) return null;
  try { if (sceneId && combat.scene?.id && combat.scene.id !== sceneId) return null; } catch { /* scene-less */ }
  const turns = toArray(combat.turns), turn = num(combat.turn);
  const live = turns.filter((c) => !c.isDefeated);
  const waiting = live.length > 0 && live.every((c) => num(c.initiative) === null);
  const slotOf = new Map(), total = new Map();
  for (const c of turns) total.set(c.tokenId, (total.get(c.tokenId) ?? 0) + 1);
  const entries = turns.map((c, i) => {
    const slot = (slotOf.get(c.tokenId) ?? 0) + 1; slotOf.set(c.tokenId, slot);
    return { combatantId: c.id ?? null, tokenId: c.tokenId ?? null, key: c.tokenId ?? null, initiative: num(c.initiative), status: turn === null ? "pending" : i < turn ? "acted" : i === turn ? "current" : "pending", slot, slots: total.get(c.tokenId) ?? 1, defeated: !!c.isDefeated };
  });
  return { id: combat.id ?? null, round: num(combat.round) ?? 0, turn, started: true, waiting, usable: !waiting && turn !== null && entries.length > 0, entries, current: entries.find((e) => e.status === "current")?.tokenId ?? null };
}

/* what one token carries of the round in progress. The marks (fastAction / slowAction / action<n>, statuses of the ACTOR, shared by all entries of a token)
   are only trustworthy for the entry that owns them (scripts/party/actions.mjs of invincible-plus-ultra): the LAST entry of the token at or before the turn.
   current: the token has the turn / its owner entry is the current one. interrupt: it has not acted yet (or only earlier entries did) but carries marks,
   so they were spent out of turn. null: it already finished all its entries. */
export function liveOfToken(actor, tokenId, cb, S = {}) {
  const ids = readStatuses(actor), marks = ids.filter((id) => ACTION_STATUS.test(id));
  const mine = (cb?.entries ?? []).filter((e) => e.tokenId === tokenId);
  const live = { statusIds: ids, actionMarks: marks, mode: actionModeOf(S, marks), combatEntries: mine.length || null, entry: null, turnKind: "current", slot: 1, turnMarks: marks };
  if (!cb?.usable || !mine.length) return live;
  const idx = (e) => cb.entries.indexOf(e);
  const cur = cb.turn;
  const owner = [...mine].reverse().find((e) => idx(e) <= cur);
  const pending = mine.find((e) => e.status === "pending");
  live.entry = owner && owner.status === "current" ? owner.status : pending ? "pending" : "acted";
  if (owner && owner.status === "current") { live.turnKind = "current"; live.slot = owner.slot; }
  else if (pending) { live.turnKind = "interrupt"; live.slot = pending.slot; }
  else { live.turnKind = null; live.turnMarks = []; }
  return live;
}

function actorSnapshot(actor) {
  let data;
  try { data = actor.toObject(); } catch { data = { name: actor.name, type: actor.type, system: {}, items: [] }; }
  // toObject() is the SOURCE data; the current Health / Resolve live in the prepared data, so carry them along
  try {
    data.system ??= {};
    if (actor.system?.derived) data.system.derived = JSON.parse(JSON.stringify(actor.system.derived));
  } catch { /* no derived data */ }
  return data;
}

function regionZoneOf(td) {
  const names = [];
  try { for (const r of td.regions ?? []) { const m = /^\s*zone\s*:\s*(.+?)\s*$/i.exec(r?.name ?? ""); if (m) names.push(m[1]); } } catch { /* none */ }
  return names.sort()[0] ?? null;
}

export function sceneHasZoneRegions(scene) {
  try { return toArray(scene?.regions).some((r) => /^\s*zone\s*:\s*\S/i.test(r?.name ?? "")); } catch { return false; }
}

/* the combat to read for a scene. game.combats.active is the combat flagged active on game.scenes.current (the VIEWED scene once the canvas is ready,
   the ACTIVE scene without a canvas), so it can miss the scanned scene's fight: without a canvas, or when the active-flagged combat of the scene is not
   started while another one is. Prefer a started combat of the scanned scene, then fall back to the old lookup. */
function combatOfScene(g, sceneId) {
  let list = [];
  try { const c = g?.combats; list = Array.isArray(c?.contents) ? c.contents : typeof c?.[Symbol.iterator] === "function" ? [...c] : []; } catch { list = []; }
  const here = (c) => !!c?.started && !!sceneId && (c.scene?.id ?? null) === sceneId;
  return list.find((c) => c?.active && here(c)) ?? list.find(here) ?? g?.combats?.active ?? g?.combat ?? null;
}

/* settings: { neutral, includeHidden, readActions, zoneSource: "auto"|"grid"|"regions", zoneRadius, minions } */
/* settings: also { combat (a Combat to read; default game.combats.active / game.combat), actionMode, skyAt, orbitAt, flyLifts (default true) }. out.combat = readCombat(...) or null. */
export function scanScene(scene, settings = {}) {
  const S = { neutral: "ignore", includeHidden: true, readActions: true, zoneSource: "auto", zoneRadius: 3, flyLifts: true, ...settings };
  const out = { sceneId: scene?.id ?? null, sceneName: scene?.name ?? "", items: [], zones: [], borders: [], ignored: [], duplicateIds: [], zoneSource: "grid", combat: null };
  if (!scene) return out;
  if (S.readActions) {
    let cmb = S.combat;
    if (cmb === undefined) { try { cmb = combatOfScene(globalThis.game, scene.id ?? null); } catch { cmb = null; } }
    out.combat = readCombat(cmb, scene.id ?? null);
  }
  const size = num(scene.grid?.size) > 0 ? Number(scene.grid.size) : 100, gridDist = num(scene.grid?.distance) > 0 ? Number(scene.grid.distance) : 1;
  const useRegions = S.zoneSource !== "grid" && sceneHasZoneRegions(scene);
  out.zoneSource = useRegions ? "regions" : "grid";

  const raw = [], seenKeys = new Set();
  for (const td of toArray(scene.tokens)) {
    const name = td.name ?? td.actor?.name ?? "?";
    const actor = td.actor;
    if (!actor) { out.ignored.push({ name, reason: "noActor" }); continue; }
    const kind = KINDS[actor.type];
    if (!kind) { out.ignored.push({ name, reason: "type" }); continue; }
    if (td.hidden && !S.includeHidden) { out.ignored.push({ name, reason: "hidden" }); continue; }
    let side = sideOfDisposition(td.disposition, S);
    if (!side && kind === "challenge") side = "friendly";   // a challenge is always part of the scene whatever its token disposition says (the engine side comes from the definition, see adapter.challengeFromActor)
    if (!side) { out.ignored.push({ name, reason: td.disposition === DISPOSITION.SECRET ? "secret" : "neutral" }); continue; }
    const w = num(td.width) ?? 1, h = num(td.height) ?? 1;
    const px = (num(td.x) ?? 0) + (w * size) / 2, py = (num(td.y) ?? 0) + (h * size) / 2;
    let key = td.id ?? `${actor.id}-${raw.length}`;
    if (seenKeys.has(key)) { const base = key; let n = 2; while (seenKeys.has(`${base}#${n}`)) n++; key = `${base}#${n}`; out.duplicateIds.push({ name, id: base }); }   // two tokens sharing an id would share a zone and a combatant id
    seenKeys.add(key);
    raw.push({
      td, name, actor, kind, side, key, x: px / size, y: py / size, regionZone: useRegions ? regionZoneOf(td) : null
    });
  }

  // zones: region names first, the rest clustered by position
  const zones = [], zoneOf = new Map();
  if (useRegions) {
    const byName = new Map();
    for (const r of raw) if (r.regionZone) { if (!byName.has(r.regionZone)) byName.set(r.regionZone, []); byName.get(r.regionZone).push(r); }
    for (const [name, members] of [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))) {
      const z = { id: name, name, source: "region", members: members.map((m) => ({ id: m.key, x: m.x, y: m.y })) };
      zones.push(z); for (const m of members) zoneOf.set(m.key, z);
    }
  }
  const loose = raw.filter((r) => !zoneOf.has(r.key));
  const taken = new Set(zones.map((z) => z.id));
  let li = 0;
  for (const c of clusterPoints(loose.map((r) => ({ id: r.key, x: r.x, y: r.y })), S.zoneRadius)) {
    let id; do { id = zoneLabel(li++); } while (taken.has(id));
    taken.add(id);
    const z = { id, name: id, source: "grid", members: c.members };
    zones.push(z); for (const m of c.members) zoneOf.set(m.id, z);
  }
  for (const z of zones) { z.x = z.members.reduce((s, p) => s + p.x, 0) / z.members.length; z.y = z.members.reduce((s, p) => s + p.y, 0) / z.members.length; }
  out.borders = linkZones(zones, S.zoneRadius);
  out.zones = zones.map((z) => ({ id: z.id, name: z.name, x: z.x, y: z.y, count: z.members.length, source: z.source }));

  for (const r of raw) {
    const state = tokenState(r.actor, S);
    state.minions = S.minions ?? "book";
    const flying = !!S.flyLifts && readStatuses(r.actor).some((id) => FLY_STATUS.test(id));
    out.items.push({
      key: r.key, tokenId: r.td.id ?? null, actorId: r.actor.id ?? null, name: r.name, img: r.td.texture?.src ?? r.actor.img ?? "",
      live: S.readActions ? liveOfToken(r.actor, r.td.id ?? null, out.combat, S) : { statusIds: readStatuses(r.actor), actionMarks: [], turnMarks: [], combatEntries: null },
      kind: r.kind, side: r.side, zone: zoneOf.get(r.key)?.id ?? "A", alt: altOf(r.td.elevation, gridDist, { skyAt: S.skyAt, orbitAt: S.orbitAt, flying }),
      disposition: r.td.disposition ?? 0, hidden: !!r.td.hidden, actorData: actorSnapshot(r.actor), state
    });
  }
  return out;
}

export const fighters = (scan) => scan.items.filter((i) => i.kind !== "challenge");
export const challengesOf = (scan) => scan.items.filter((i) => i.kind === "challenge");
/* the encounter can be rated when at least one fighter stands on the friendly side and something opposes it (an enemy or a challenge) */
export function scanProblem(scan) {
  const f = fighters(scan), c = challengesOf(scan);
  if (!scan.items.length) return "empty";
  const fr = f.filter((i) => i.side === "friendly").length, en = f.filter((i) => i.side === "enemy").length;
  if (!fr) return "noFriendly";
  if (!en && !c.length) return "noEnemy";
  return null;
}
