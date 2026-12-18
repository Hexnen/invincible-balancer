/* Foundry actor -> engine combatant (see engine/CONTRACT.md "Combatant").
   Input is a PLAIN actor object like `actor.toObject()` (system data, embedded `items` with embedded `effects`, actor-level `effects`).
   Pure ES module, no Foundry globals. The rules text is the book's; nothing here quotes it.

   Decisions (also listed in dev/corpus-report.md):
   - max Health / Resolve are BASE values ceil(sum/2) of the three attributes (+ actor-level effects that change derived.<x>.bonus). Talent bonuses
     (Durable, Determined...) are added by the effect models in `prepare`, so they are NOT added here.
   - The CURRENT value ('current') or "full" is applied by a tiny pseudo gear model "__adapter" (registered below) whose `prepare` runs last
     (gear models run after powers/talents/drawbacks): value = min(target, final max), or the final max for "full". Without it the talents'
     `stat()` helper would turn every bar above the base max into a full bar (an injured Omni-Man 18/21 would come out 21/21).
   - Level of a power: system.level; when empty it is inferred from the item text (Blast/Distress "Damage N", Protection/Barrier/Defiance "Armor N",
     Strike "+N", Signature Item "+N dice"), else "basic"; before the text: the automation names, as the system reads them (the pack leaves the level empty for basic powers).
   - Minions: the BOOK rule (1 Health per member, count = current Health, attack bonus through helping) is the default; `minionRule: "system"`
     caps the group at the system's forced Health 10 and sets flags.systemMinionBonus (the engine does not read it yet). */
import { WEAPONS, ARMORS, TOOLS, INERT_GEAR } from "./effects/talents-drawbacks-gear.mjs";
import { reg, getModel } from "./effects/registry.mjs";
import { BOOK_CHALLENGES } from "./challenge.mjs";
import * as Crits from "./crits.mjs";

export const LEVELS = ["basic", "major", "massive", "monstrous"];
const ATTRS = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
const KIND_OF_ACTOR = { superhero: "hero", npc: "npc", minions: "minions", challenge: "challenge", vehicle: "vehicle" };
const CAT_KEY = { power: "powers", talent: "talents", drawback: "drawbacks", boost: "boosts", limit: "limits" };

/* ------------------------------------------------------------------ pseudo model that applies the requested Health / Resolve */
export const ADAPTER_GEAR = "__adapter";
export function ensureAdapterModel() {
  if (getModel("gear", ADAPTER_GEAR)) return;
  reg.registerGear(ADAPTER_GEAR, {
    gearKind: "tool", modelled: "full", notes: "Adapter pseudo item: applies the requested starting Health / Resolve after every other prepare().", ignored: [],
    prepare(c) {
      const t = c.stats?.adapterTarget;
      if (!t) return;
      for (const w of ["health", "resolve"]) {
        if (t[w] === undefined || !c[w]) continue;
        c[w].value = t[w] === "full" ? c[w].max : Math.max(0, Math.min(t[w], c[w].max));
      }
    },
    /* actor-level effect "system.derived.slugfest.bonus" is a dice modifier on slugfest attack rolls in the system (sheet passes it as a roll bonus) */
    diceBonus(c, r) {
      const n = c.flags?.adapterSlugfestDice;
      if (!n || r.kind !== "attack") return 0;
      const k = r.attackKind ?? r.offer?.attackKind ?? (r.attr === "fighting" ? "slugfest" : null);
      return k === "slugfest" ? n : 0;
    },
  });
}

/* ------------------------------------------------------------------ text helpers */
/* every regex here is LINEAR on hostile text (100 000 "<" or "@UUID[" without a closing char): character classes exclude the opening delimiter, so a failed
   attempt never rescans the rest of the string; the text is also capped (a pasted 100 KB biography would only cost time, never meaning) */
export const TEXT_CAP = 50000;
export const stripHtml = (s) => String(s ?? "").slice(0, TEXT_CAP).replace(/<[^<>]*>/g, " ").replace(/@UUID\[[^\[\]]*\]\{([^{}]*)\}/g, "$1").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const norm = (s) => String(s ?? "").slice(0, 2000).toLowerCase().replace(/[‘’']/g, "'").replace(/\s+/g, " ").trim();
const num = (v, d = 0) => (v !== null && v !== "" && typeof v !== "boolean" && !Array.isArray(v) && Number.isFinite(Number(v)) ? Number(v) : d);
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
/* the objects of a list-ish value; a non-list or null entries are dropped (and reported through `warn` when given) */
const objs = (x, what, warn) => {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) { warn?.(`${what} is not a list: ignored`); return []; }
  const f = x.filter(isObj);
  if (f.length !== x.length) warn?.(`${what}: ${x.length - f.length} empty / invalid entr${x.length - f.length === 1 ? "y" : "ies"} skipped`);
  return f;
};
const changesOf = (e) => { const c = e?.system?.changes ?? e?.changes; return Array.isArray(c) ? c.filter(isObj) : []; };
const MAX_COPIES = 20;

/* ------------------------------------------------------------------ catalog index */
/* "Extra Limbs" / "Super Speed" / "Duck and Weave" / "Mind-Control" / "Sharp Tongued" -> letters and digits only ("&" = "and") */
const looseKey = (s) => norm(s).replace(/&/g, " and ").replace(/[^a-z0-9]/g, "");
export function makeCatalogIndex(catalog) {
  const idx = {};
  for (const [kind, key] of Object.entries(CAT_KEY)) {
    const m = new Map();
    const loose = new Map(), seen = new Set();
    for (const i of catalog[key] ?? []) {
      if (!i || typeof i.name !== "string") continue;
      if (!m.has(norm(i.name))) m.set(norm(i.name), i.name);
      const lk = looseKey(i.name);
      if (loose.has(lk) && loose.get(lk) !== i.name) seen.add(lk); else loose.set(lk, i.name);
    }
    for (const k of seen) loose.delete(k);     // two catalog names that differ only by punctuation: never guess
    idx[kind] = m;
    (idx.loose ??= {})[kind] = loose;
  }
  idx.powerNameById = new Map((catalog.powers ?? []).filter(Boolean).map((p) => [p.id, p.name])); // boosts / limits copied from the pack still point at the PACK power id
  return idx;
}

/* name -> { name, count, note, level, how } or null. Tries: exact, " xN" copies, "Major Protection" level prefix, "Name (note)" / "Name: note",
   and "Name (Parent)" for limits ("Reduced Range" under Blast -> "Reduced Range (Blast)") */
/* "Name x3" -> { base: "Name", n: 3 } or null. Linear (no backtracking regex over runs of spaces): walks back from the end. */
function splitCopies(s) {
  let i = s.length;
  while (i > 0 && s.charCodeAt(i - 1) >= 48 && s.charCodeAt(i - 1) <= 57) i--;
  if (i === s.length || i === 0) return null;
  const digits = s.slice(i);
  let j = i;
  while (j > 0 && /\s/.test(s[j - 1])) j--;
  if (j === 0 || (s[j - 1] !== "x" && s[j - 1] !== "X")) return null;
  const k = j - 1;
  if (k === 0 || !/\s/.test(s[k - 1])) return null;
  const base = s.slice(0, k).trim();
  return base ? { base, n: parseInt(digits.slice(0, 9), 10) } : null;
}
/* "Name (note)" -> { base, note } with the same result as /^(.*?)\s*\(([^)]*)\)\s*$/ but linear */
function splitParen(s) {
  const t = s.trimEnd();
  if (!t.endsWith(")")) return null;
  const j = t.length - 1, k = t.lastIndexOf(")", j - 1), o = t.indexOf("(", k + 1);
  if (o < 0 || o >= j) return null;
  return { base: t.slice(0, o).trimEnd(), note: t.slice(o + 1, j) };
}
/* name -> { name, count, note, level, how } or null. Tries: exact, " xN" copies, "Major Protection" level prefix, "Name (note)" / "Name: note" (a level word as the note is a level: "Blast (Major)"),
   "Name (Parent)" for limits ("Reduced Range" under Blast -> "Reduced Range (Blast)"), and last the letters-only spelling ("Extra Limbs", "Super Speed", "Duck and Weave").
   All linear in the length of the name (names are capped at 2000 characters). */
export function resolveName(idx, kind, raw, parent = null) {
  const m = idx[kind];
  if (!m) return null;
  const lm0 = idx.loose?.[kind];
  const hit = (s) => m.get(norm(s)) ?? null;
  const lhit = (s) => { const k = looseKey(s); return (k && (lm0?.get(k) ?? (k.endsWith("s") ? lm0?.get(k.slice(0, -1)) : null))) || null; };
  let s = String(raw ?? "").slice(0, 2000).trim();
  let count = 1, h = hit(s);
  if (h) return { name: h, count, how: "exact" };
  const xm = splitCopies(s);
  if (xm) { s = xm.base; count = xm.n; if ((h = hit(s))) return { name: h, count, how: "copies" }; }
  const lm = /^(basic|major|massive|monstrous)\s+(.*)$/i.exec(s);
  if (lm && (h = hit(lm[2]))) return { name: h, count, level: lm[1].toLowerCase(), how: "level-prefix" };
  const pm = splitParen(s) ?? (/^([^:]+):\s*(.*)$/.exec(s) ? { base: /^([^:]+):/.exec(s)[1], note: /^[^:]+:\s*(.*)$/.exec(s)[1] } : null);
  if (pm && (h = hit(pm.base.trim()))) { const note = pm.note.trim(), nl = LEVELS.find((l) => l === norm(note)); return { name: h, count, note, ...(nl ? { level: nl } : {}), how: "qualifier" }; }
  if (parent) for (const cand of [`${s} (${parent})`, `${pm ? pm.base.trim() : s} (${parent})`]) if ((h = hit(cand))) return { name: h, count, how: "parent-qualified" };
  if ((h = lhit(s))) return { name: h, count, how: "loose" };
  if (lm && (h = lhit(lm[2]))) return { name: h, count, level: lm[1].toLowerCase(), how: "level-prefix" };
  if (pm && (h = lhit(pm.base.trim()))) { const note = pm.note.trim(), nl = LEVELS.find((l) => l === norm(note)); return { name: h, count, note, ...(nl ? { level: nl } : {}), how: "qualifier" }; }
  return null;
}

/* ------------------------------------------------------------------ power level */
/* a power level written wrong ("Mayor", "majr", "monsterous", 5) -> the closest level word (edit distance <= 2) or a number 0..3 / 1..4 clamped, else null */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export function guessLevel(raw) {
  const t = norm(raw);
  if (!t) return null;
  if (/^\d+$/.test(t)) return LEVELS[Math.max(0, Math.min(3, +t > 3 ? 3 : +t))];
  let best = null, bd = 3;
  for (const l of LEVELS) { const d = editDistance(t.slice(0, 20), l); if (d < bd) { bd = d; best = l; } }
  return best;
}

/* level from an item's effect changes (all effects, also the disabled toggles): the pack encodes the level in the numbers while the description is the same for all four levels.
   Strike: slugfest.damage +N (N = 1..4); Extra Limb(s): bonus.grapple +N (2..5); Size Alteration: STRENGTH / AGILITY +-N (2..5); the effect label may name the level ("Major Extra Limb(s)"). */
function levelFromChanges(name, changes) {
  const list = (changes ?? []).filter(isObj);
  for (const c of list) { const w = /^(basic|major|massive|monstrous)\b/i.exec(String(c.effect ?? "").trim()); if (w && LEVELS.includes(w[1].toLowerCase())) return w[1].toLowerCase(); }
  const clamp = (n) => LEVELS[Math.max(0, Math.min(3, n))];
  const val = (re) => { const c = list.find((x) => re.test(x.key ?? "")); const v = c ? num(c.value, NaN) : NaN; return Number.isFinite(v) ? Math.abs(v) : null; };
  if (name === "Strike") { const v = val(/^system\.derived\.slugfest\.damage$/); if (v) return clamp(v - 1); }
  if (name === "Extra Limb(s)") { const v = val(/^bonus\.grapple$/); if (v) return clamp(v - 2); }
  if (name === "Size Alteration") { const v = val(/^system\.attributes\.(strength|agility)\.value$/); if (v) return clamp(v - 2); }
  return null;
}

/* the system's own rule for an empty level (InvinciblePower.setPowerLevel): the highest level word in the names of the selectable automations.
   A list reaching from basic to monstrous is the pack's generic template (all four to choose from) and says nothing about this actor. */
function levelFromAutomations(automations) {
  const found = new Set();
  for (const a of Object.values(isObj(automations) ? automations : {})) {
    if (!isObj(a) || !a.showAsSelection) continue;
    const n = norm(a.name);
    for (const l of LEVELS) if (n.includes(l)) found.add(l);
  }
  if (found.has("basic") && found.has("monstrous")) return null;
  const top = [...LEVELS].reverse().find((l) => found.has(l));
  return top && top !== "basic" ? top : null;
}

/* -> { level, inferred, unknown? }: explicit level word first; then the effect changes (Strike / Extra Limb(s) / Size Alteration), the automation names and the text; an explicit but unreadable level
   is guessed (unknown = the raw text) when nothing else says, always reported */
export function inferLevel(name, desc, explicit, changes = null, automations = null) {
  const e = norm(explicit);
  if (LEVELS.includes(e)) return { level: e, inferred: false };
  const bad = e && !LEVELS.includes(e) ? String(explicit) : null;
  const fc = levelFromChanges(name, changes) ?? levelFromAutomations(automations);
  if (fc) return { level: fc, inferred: true, ...(bad ? { unknown: bad } : {}) };
  const r = inferFromText(name, desc);
  if (r.inferred) return bad ? { ...r, unknown: bad } : r;
  if (bad) return { level: guessLevel(bad) ?? "basic", inferred: true, unknown: bad, guessed: true };
  return r;
}
function inferFromText(name, desc) {
  const d = stripHtml(desc);
  const clamp = (n) => LEVELS[Math.max(0, Math.min(3, n))];
  let m;
  switch (name) {
    case "Blast": if ((m = /damage\s+(\d+)/i.exec(d))) return { level: clamp(+m[1] - 3), inferred: true }; break;
    case "Distress": if ((m = /inflict\s+(\d+)\s+stress/i.exec(d) ?? /damage\s+(\d+)/i.exec(d))) return { level: clamp(+m[1] - 3), inferred: true }; break;
    case "Protection": if ((m = /armor\s+(\d+)/i.exec(d))) return { level: clamp(+m[1] - 2), inferred: true }; break;
    case "Barrier": case "Defiance": if ((m = /armor\s+(\d+)/i.exec(d))) return { level: clamp(+m[1] - 3), inferred: true }; break;
    case "Strike": if ((m = /slugfest damage by\s*\+\s*(\d+)/i.exec(d) ?? /adding\s*\+\s*(\d+)/i.exec(d))) return { level: clamp(+m[1] - 1), inferred: true }; break;
    case "Signature Item": if ((m = /\+\s*(\d+)\s+dice/i.exec(d))) return { level: clamp(+m[1] - 2), inferred: true }; break;
    default: break;
  }
  return { level: "basic", inferred: false };
}

const attrFromText = (s) => { const m = /\b(fighting|agility|strength|reason|intuition|presence)\b/i.exec(s ?? ""); return m ? m[1].toLowerCase() : undefined; };
const fixAttrKey = (k) => (k === "intuiton" ? "intuition" : k); /* the pack has this typo */

/* ------------------------------------------------------------------ gear */
const MELEE_ATTR = new Set(["fighting", "strength"]);
const SHARP_RE = /knife|blade|katana|dagger|spear|sword|axe|claw|fang|machete/i;
const TABLES = [WEAPONS, ARMORS, TOOLS, INERT_GEAR];
function lookupGear(raw) {
  const cands = [norm(raw)];
  const n = cands[0];
  if (n.endsWith("es")) cands.push(n.slice(0, -2));
  if (n.endsWith("s")) cands.push(n.slice(0, -1));
  for (const k of cands) for (const t of TABLES) for (const name of Object.keys(t)) if (norm(name) === k) return name;
  return null;
}
/* returns a combatant gear entry, or null (inert: radios, phones...) */
function gearFromItem(item, rep) {
  const sys = item.system ?? {};
  const raw = item.name ?? "";
  const name = lookupGear(raw);
  const auto = Object.values(isObj(sys.automations) ? sys.automations : {}).find((a) => isObj(a) && a.type === "rollAttack");
  const armorChange = (Array.isArray(item.effects) ? item.effects : []).filter((e) => isObj(e) && !e.disabled).flatMap((e) => changesOf(e)).find((c) => /armorProtection$/.test(c.key ?? ""));
  const label = name && name !== raw ? { label: raw } : {};
  if (name && WEAPONS[name]) {
    const s = WEAPONS[name];
    const melee = auto ? MELEE_ATTR.has(auto.attribute?.[0]) || !num(auto.maxRange) : !s.range;
    const g = { name, kind: "weapon", damage: auto ? num(auto.baseDamage, s.damage) : s.damage, sharp: !!s.sharp, range: melee ? null : [num(auto?.minRange, s.range?.[0] ?? 0), num(auto?.maxRange, s.range?.[1] ?? 1)], ...label };
    if (sys.singleUse || s.singleUse) g.singleUse = true;
    return g;
  }
  if (name && ARMORS[name]) return { name, kind: "armor", armor: armorChange ? num(armorChange.value) : ARMORS[name].rating, ...label };
  if (name && TOOLS[name]) return { name, kind: "tool", ...label };
  if (name) return { name, kind: "tool", ...label };
  if (auto && num(auto.baseDamage) > 0) { // custom weapon: borrow the closest table entry for the model's rules, keep the item's own numbers
    const melee = MELEE_ATTR.has(auto.attribute?.[0]) || !num(auto.maxRange);
    const sharp = melee ? SHARP_RE.test(raw) : true;
    const g = { name: melee ? (sharp ? "Sharp melee weapon" : "Blunt melee weapon") : "Handgun", label: raw, kind: "weapon", damage: num(auto.baseDamage), sharp, range: melee ? null : [num(auto.minRange), num(auto.maxRange)], custom: true };
    if (sys.singleUse) g.singleUse = true;
    rep.customGear.push(raw);
    return g;
  }
  if (armorChange) { rep.customGear.push(raw); return { name: "Kevlar vest", label: raw, kind: "armor", armor: num(armorChange.value), custom: true }; }
  rep.inertGear.push(raw);
  return null;
}

/* ------------------------------------------------------------------ LIVE STATE (fight in progress); data paths: dev/state-input-notes.md */
export const ACTION_MARK = /^(fastAction|slowAction|action[1-9])$/;

/* Foundry status id (core / modules, case-insensitive) -> what the engine models. Anything not listed is reported in c.adapter.ignoredStatuses. */
const STATUS_ALIASES = {
  stunned: ["stun", "stunned", "dazed"],
  trapped: ["restrain", "restrained", "immobilize", "immobilized", "immobilise", "immobilised", "trapped", "paralysis", "paralyzed", "paralysed", "entangled"],
  burning: ["burning", "onfire", "fire"],
  ko: ["unconscious", "sleep", "asleep", "knockedout"],
  dead: ["dead", "dying-dead"],
};
const STATUS_KIND = Object.fromEntries(Object.entries(STATUS_ALIASES).flatMap(([k, v]) => v.map((x) => [x, k])));

/* every status id on the actor: live ids (opts.live.statusIds) + the `statuses` of the actor's enabled active effects (plain data: effect.statuses[]) */
export function statusIdsOf(actorData, live = null) {
  const ids = new Set((Array.isArray(live?.statusIds) ? live.statusIds : []).filter((x) => x !== null && x !== undefined).map(String));
  for (const e of Array.isArray(actorData?.effects) ? actorData.effects : []) {
    if (!isObj(e) || e.disabled) continue;
    for (const s of Array.isArray(e.statuses) ? e.statuses : []) if (s !== null && s !== undefined) ids.add(String(s));
  }
  return [...ids];
}

/* critical-injury item -> { entry: CRIT_TABLE row, how } or null. Name first ("Bloodied!" -> bloodied); otherwise the description's dice penalty
   ("-2 dice to FIGHTING, AGILITY, STRENGTH") picks the table row with the same penalty (and arm / leg / knocked out / die-unless-stabilised flags). */
const critKey = (s) => norm(s).replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
export function critFromItem(item) {
  const key = critKey(item?.name);
  for (const e of Crits.CRIT_TABLE) if (e && critKey(e.id.replace(/-/g, " ")) === key) return { entry: e, how: "name" };
  const d = stripHtml(item?.system?.description).toLowerCase();
  const attrs = ATTRS.filter((a) => d.includes(a));
  const m = /[-–−]\s*(\d)\s+di(?:ce|e)/.exec(d);
  const mag = m ? +m[1] : 0;
  const ko = /knocked out|unconscious/.test(d), dying = /die unless|will die|dying/.test(d) || !!item?.system?.lethal, dead = /\b(dead|killed|instantly die|torn apart)\b/.test(d) && !dying;
  const cands = Crits.CRIT_TABLE.filter((e) => e && (mag ? Object.keys(e.pen).length === attrs.length && attrs.every((a) => e.pen[a] === mag) : !Object.keys(e.pen).length) && !!e.unconscious === (ko || dying || dead) && !!e.dying === dying && !!e.dead === dead);
  const arm = /\barm\b/.test(d), leg = /\bleg\b/.test(d);
  const best = cands.find((e) => !!e.arm === arm && !!e.leg === leg) ?? cands[0];
  return best && (mag || ko || dying || dead) ? { entry: best, how: "text" } : null;
}

/* action marks -> c.startTurn. mode "fastslow": fastAction = the QUICK action spent, slowAction = the FULL action spent; mode "single": the entry's own mark
   (action<slot>) = the whole turn spent. kind "current" = the marks belong to the entry that has the turn; "interrupt" = the token has not acted yet but carries
   marks, so they were spent out of turn (a quick action: interruptsLeft 0). Returns null when nothing is spent. */
export function startTurnFromMarks(marks, { mode = "auto", kind = "current", slot = 1 } = {}) {
  const ms = (Array.isArray(marks) ? marks : []).filter((m) => typeof m === "string" && ACTION_MARK.test(m));
  if (!ms.length) return null;
  const fs = ms.includes("fastAction") || ms.includes("slowAction");
  const m = mode === "fastslow" || mode === "single" ? mode : fs ? "fastslow" : "single";
  const t = {};
  if (m === "fastslow") {
    if (ms.includes("fastAction")) { t.quick = 0; t.spentQuick = 1; if (kind === "interrupt") t.interruptsLeft = 0; }
    if (ms.includes("slowAction")) t.full = 0;
  } else if (kind === "interrupt") { t.quick = 0; t.spentQuick = 1; t.interruptsLeft = 0; }
  else if (ms.includes(`action${slot}`)) { t.full = 0; t.quick = 0; }
  return Object.keys(t).length ? t : null;
}

/* conditions + critical injuries onto the combatant (mutates c; notes into rep) */
function applyLiveState(c, a, opts, rep) {
  const live = opts.live ?? {};
  c.statuses ??= []; c.crits ??= [];
  const ids = statusIdsOf(a, live);
  rep.statusIds = ids;
  const ignored = [];
  for (const raw of ids) {
    if (ACTION_MARK.test(raw)) continue;
    const kind = STATUS_KIND[String(raw).toLowerCase().replace(/[^a-z-]/g, "")];
    if (kind === "stunned") { if (!c.statuses.some((s) => s.id === "stunned")) c.statuses.push({ id: "stunned", data: { by: null, scene: true } }); }
    else if (kind === "trapped") { if (!c.statuses.some((s) => s.id === "trapped")) c.statuses.push({ id: "trapped", data: { by: null, scene: true } }); }
    else if (kind === "burning") { if (!c.statuses.some((s) => s.id === "burning")) c.statuses.push({ id: "burning", data: { intensity: num(opts.burningIntensity, 3) } }); }
    else if (kind === "ko") { c.broken = true; c.flags.ko = true; }
    else if (kind === "dead") { c.dead = true; c.broken = true; }
    else ignored.push(raw);
  }
  rep.ignoredStatuses = ignored;
  /* critical injuries: dice penalties, knocked out / dying / dead (engine: c.crits rows, normalised by crits.mjs) */
  for (const it of (a.items ?? []).filter((i) => isObj(i) && i.type === "criticalInjury")) {
    const r = critFromItem(it);
    if (!r) { (rep.unmatchedInjuries ??= []).push(it.name); continue; }
    const e = r.entry;
    c.crits.push(Crits.makeCrit(e, { from: "scene" }));
    if (r.how === "text") rep.notes.push(`critical injury "${it.name}" read from its text as ${e.id}`);
    if (e.dead) { c.dead = true; c.broken = true; }
    if (e.unconscious) c.broken = true;
    if (e.dying) c.flags.dying = true;
    if (it.system?.lethal && !e.dying && !e.dead) { c.flags.dying = true; rep.notes.push(`critical injury "${it.name}" is marked lethal: dying`); }
  }
  if (c.crits.length) rep.notes.push(`critical injuries: ${c.crits.map((k) => k.id).join(", ")}`);
  /* actions already spent in the round in progress */
  const tt = startTurnFromMarks(live.turnMarks ?? live.actionMarks ?? [], { mode: live.mode ?? "auto", kind: live.turnKind ?? "current", slot: live.slot ?? 1 });
  if (tt && opts.readActions !== false) { c.startTurn = tt; rep.notes.push(`actions already spent: ${JSON.stringify(tt)}`); }
}

/* The simulator's round-in-progress input from a scan's combat info (scripts/scene-scan.mjs `scan.combat`):
   combat = { entries: [{ key, initiative, status: "acted"|"current"|"pending", slot, slots, defeated }] }.
   ids = Set of combatant ids in the fight, challengeId = id of the lead challenge (or null), challengeIds = ids of every challenge in the fight (each one's card
   ticks its own clock; an entry keeps its id so the engine finds the matching challenge). -> options.startMidRound (or null: nothing usable). */
export function buildStartMidRound(combat, ids, { challengeId = null, challengeIds = null } = {}) {
  const chIds = new Set(challengeIds ?? []);
  if (challengeId != null) chIds.add(challengeId);
  const isCh = (k) => chIds.has(k);
  const raw = (Array.isArray(combat?.entries) ? combat.entries : []).filter((e) => isObj(e) && !e.defeated && (ids.has(e.key) || isCh(e.key)) && Number.isFinite(Number(e.initiative)) && e.initiative !== null);
  if (!raw.length) return null;
  const v = raw.map((e) => Number(e.initiative));
  const asc = v.every((x, i) => i === 0 || x >= v[i - 1]);   // an ascending live order keeps its card numbers (Combat Veteran reads them); anything else is ranked
  const order = raw.map((e, i) => ({ id: e.key, card: asc ? Number(e.initiative) : i + 1, status: e.status, extra: (e.slot ?? 1) > 1, challenge: isCh(e.key) }));
  if (!order.some((o) => o.status !== "acted")) return { order, runRoundStartHooks: false, allActed: true };
  return { order };
}

/* ------------------------------------------------------------------ main */
const HUGE_NAME = /\b(whale|elephant|sauropod|tyrannosaur|triceratops|kaiju|titanosaur)\b/i;

/* speed = initiative cards kept (or entries in the tracker), 1..10: a token with 40 tracker entries must not make every fight crawl */
const MAX_SPEED = 10;
function speedOf(sys, opts, warn) {
  const raw = Math.max(1, Math.round(num(sys.initiativeKept, 1)), Math.round(num(opts.live?.combatEntries, 1)));
  if (raw > MAX_SPEED) warn(`speed ${raw} is above ${MAX_SPEED}: clamped to ${MAX_SPEED}`);
  return Math.min(MAX_SPEED, raw);
}

/* nearest catalog name within edit distance 3 (null when none): shown next to an unmapped homebrew name */
function closestName(map, raw) {
  if (!map) return null;
  const t = norm(raw).slice(0, 40);
  let best = null, bd = 4;
  for (const [k, name] of map) { if (Math.abs(k.length - t.length) >= bd) continue; const d = editDistance(t, k.slice(0, 40)); if (d < bd) { bd = d; best = name; } }
  return best;
}

/* a plain actor with only usable entries: items / effects that are null or not objects are dropped, a non-list becomes [] (one warning each) */
function cleanActor(a0, warn) {
  const a = isObj(a0) ? a0 : (warn?.("actor data is not an object"), {});
  const items = objs(a.items, "items", warn).map((it) => (Array.isArray(it.effects) && it.effects.every(isObj) ? it : { ...it, effects: objs(it.effects, `item "${it.name}" effects`, warn) }));
  return { ...a, items, effects: objs(a.effects, "effects", warn) };
}

/* actorData: plain actor (toObject()). opts: { side, zone, alt, state: 'current'|'full', index | catalog, minionRule: 'book'|'system', minionCount,
   id, keepUnmatched, huge }. Returns the combatant; the adapter report (unmatched names, inferred levels, custom gear...) is c.adapter (non-enumerable). */
export function actorToCombatant(actorData, opts = {}) {
  const idx = opts.index ?? (opts.catalog ? makeCatalogIndex(opts.catalog) : null);
  if (!idx) throw new Error("actorToCombatant: pass opts.index (makeCatalogIndex) or opts.catalog");
  ensureAdapterModel();
  const rep = { actor: actorData?.name, unmatched: [], inertGear: [], customGear: [], inferredLevels: [], notes: [], warnings: [] };
  /* a warning is also a note (the UI shows notes): wrong container types, null entries, unknown levels, clamped numbers... */
  const warn = (m) => { if (rep.warnings.length < 40 && !rep.warnings.includes(m)) { rep.warnings.push(m); rep.notes.push(`warning: ${m}`); } };
  const a = cleanActor(actorData, warn);
  const sys = isObj(a.system) ? a.system : {};
  const state = opts.state ?? "current";
  const kind = KIND_OF_ACTOR[a.type] ?? "npc";
  const items = a.items;
  const special = kind === "vehicle" || kind === "challenge";

  const attrs = {};
  for (const k of ATTRS) {
    const raw = sys.attributes?.[k]?.value;
    attrs[k] = num(raw, special ? 0 : 2);
    if (raw !== undefined && raw !== null && raw !== "" && num(raw, NaN) !== attrs[k]) warn(`attribute ${k} ${String(raw)} is not a finite number: using ${attrs[k]}`);
    else if (attrs[k] > 12 || attrs[k] < 0) warn(`attribute ${k} ${attrs[k]} is outside 0..12: clamped`);
  }
  /* ENABLED effects that change attribute values (Knockout's / Kid Thor's signature item +3...). Disabled ones are toggles (transformations, Grow, Super Suit...):
     the stored attributes are the untransformed form, and the Alternate Form / Size Alteration / Super Suit models switch forms themselves. The stored
     derived values of the compendium actors already include the enabled effects, so this keeps current Health consistent. */
  {
    const chs = [];
    for (const e of [...(a.effects ?? []), ...items.flatMap((i) => i.effects ?? [])]) if (!e.disabled) for (const ch of changesOf(e)) { const m = /^system\.attributes\.(\w+)\.value$/.exec(ch.key ?? ""); if (m && ATTRS.includes(m[1])) chs.push({ attr: m[1], type: ch.type ?? "add", value: num(ch.value, ch.type === "multiply" ? 1 : 0) }); }
    const PRI = { multiply: 10, add: 20, downgrade: 30, upgrade: 40, override: 50 };
    chs.sort((x, y) => (PRI[x.type] ?? 20) - (PRI[y.type] ?? 20));
    for (const ch of chs) {
      const v = attrs[ch.attr];
      attrs[ch.attr] = ch.type === "multiply" ? v * ch.value : ch.type === "override" ? ch.value : ch.type === "upgrade" ? Math.max(v, ch.value) : ch.type === "downgrade" ? Math.min(v, ch.value) : v + ch.value;
    }
    for (const k of ATTRS) attrs[k] = Math.max(0, Math.min(12, Math.round(attrs[k])));
    if (chs.length) rep.notes.push(`enabled attribute effects applied: ${chs.map((c) => `${c.attr} ${c.type} ${c.value}`).join(", ")}`);
  }
  // a vehicle stores its Durability in derived.health.max and the damage in value (sheet edits both); a challenge actor is converted by challengeFromActor
  const baseHealth = kind === "vehicle" ? Math.max(num(sys.derived?.health?.max, 0), num(sys.derived?.health?.value, 0))
    : special ? num(sys.derived?.health?.value, 0) : Math.ceil((attrs.fighting + attrs.agility + attrs.strength) / 2);
  const baseResolve = special ? 0 : Math.ceil((attrs.reason + attrs.intuition + attrs.presence) / 2);

  /* actor-level (non-item) effects: the models know nothing about them */
  let hBonus = 0, rBonus = 0, slugBonus = 0;
  for (const e of a.effects ?? []) {
    if (e.disabled) continue;
    for (const ch of changesOf(e)) {
      const v = num(ch.value);
      if (ch.key === "system.derived.health.bonus") hBonus += v;
      else if (ch.key === "system.derived.resolve.bonus") rBonus += v;
      else if (ch.key === "system.derived.slugfest.bonus") slugBonus += v;
      else rep.notes.push(`actor effect ${ch.key} ignored`);
    }
  }
  const hMax = Math.max(0, baseHealth + hBonus), rMax = Math.max(0, baseResolve + rBonus);

  const c = {
    id: opts.id ?? a._id ?? a.name, name: a.name, side: opts.side ?? "enemy", kind, attrs,
    health: { value: hMax, max: hMax }, resolve: { value: rMax, max: rMax },
    armor: 0, huge: false, minions: null, zone: opts.zone ?? "A", alt: num(opts.alt, 0), speed: speedOf(sys, opts, warn),
    slugfestBonus: 0, slugfestDamageOverride: null,
    powers: [], talents: [], drawbacks: [], gear: [], flags: {}, stats: {},
  };
  const own = a.flags?.["invincible-balancer"] ?? {};
  if (slugBonus) c.flags.adapterSlugfestDice = slugBonus;
  c.flags.major = kind === "hero" || !!own.major;
  /* Resources: the STORED base value (actor.toObject(), NOT the prepared one: Windfall / Hard Times are applied by their models in prepare, see dev/state-input-notes.md) */
  c.stats.resourcesStored = Math.max(1, num(opts.resources ?? sys.resources, 1));
  c.stats.resources = c.stats.resourcesStored;

  /* ---- items */
  const byId = new Map(items.map((i) => [i._id, i]));
  const defaultSource = items.find((i) => i.type === "powerSource")?._id;
  const sourceName = (id) => (id && byId.get(id)?.type === "powerSource" ? byId.get(id).name : undefined);
  const unmatched = (k, raw, extra = {}) => rep.unmatched.push({ kind: k, name: raw, reason: extra.orphan ? "orphan" : "not-in-catalog", ...extra });
  const itemChanges = (i) => i.effects.filter((e) => !e.disabled).flatMap((e) => changesOf(e).map((ch) => ({ key: ch.key, value: ch.value })));
  const allChanges = (i) => i.effects.flatMap((e) => changesOf(e).map((ch) => ({ key: ch.key, value: ch.value, effect: ch.effect ?? e.name })));   // also the disabled toggles: the level of Size Alteration lives in Grow / Shrink
  const copiesOf = (r, raw) => { const n = Math.max(1, r?.count ?? 1); if (n > MAX_COPIES) { warn(`"${raw}": ${n} copies capped at ${MAX_COPIES}`); return MAX_COPIES; } return n; };
  const loose = (k, raw, r) => { if (r?.how === "loose") rep.notes.push(`${k} "${raw}" matched loosely as "${r.name}"`); };
  const note = (k, raw, r) => { loose(k, raw, r); };
  const boostItems = items.filter((i) => i.type === "boost");
  const limitItems = items.filter((i) => i.type === "limit");
  const claimed = new Set();
  /* Sorcery's "Signature Spell" boost names its power in the item's extraConfiguration (or in the name: "Signature Spell (Blast)"); every copy of the boost is one more level step (max 3) */
  const signatureSpell = (power, b, rb) => {
    const cfgs = [b.system?.extraConfiguration, ...Object.values(isObj(b.system?.automations) ? b.system.automations : {}).map((x) => x?.extraConfiguration), rb?.note];
    const chosen = cfgs.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean).map((x) => resolveName(idx, "power", x)?.name).find(Boolean);
    if (!chosen) { warn(`Signature Spell on Sorcery names no known power (extraConfiguration ${JSON.stringify(b.system?.extraConfiguration ?? "")}): the boost has no effect`); return; }
    const sig = (power.signatureSpells ??= {});
    sig[chosen] = Math.min(3, (sig[chosen] ?? 0) + 1);
    rep.notes.push(`Signature Spell: ${chosen} raised to ${LEVELS[sig[chosen]]}`);
  };
  const excl = new Set(opts.exclude ?? []); // "kind:Name" items to leave out (power:Summoning, talent:Find Weakness...): used to isolate engine bugs
  const skip = (k, n) => { if (!excl.has(`${k}:${n}`)) return false; (rep.excluded ??= []).push(`${k}:${n}`); return true; };

  for (const p of items.filter((i) => i.type === "power")) {
    const r = resolveName(idx, "power", p.name);
    if (!r) { unmatched("power", p.name); if (!opts.keepUnmatched) continue; }
    note("power", p.name, r);
    const name = r?.name ?? p.name;
    if (skip("power", name)) continue;
    const sysLevel = p.system?.level, explicit = LEVELS.includes(norm(sysLevel)) ? sysLevel : (r?.level ?? sysLevel);
    const lv = inferLevel(name, p.system?.description, explicit === null || explicit === undefined || explicit === false ? "" : explicit, allChanges(p), p.system?.automations);
    if (lv.inferred) rep.inferredLevels.push(`${name} -> ${lv.level}`);
    if (lv.unknown !== undefined) warn(`power "${p.name}": unknown power level ${JSON.stringify(lv.unknown)}, read as ${lv.level}${lv.guessed ? " (closest level word)" : ""}`);
    const power = { name, level: lv.level, boosts: [], limits: [] };
    const src = sourceName(p.system?.powerSource || defaultSource);
    if (src) power.source = src;
    if (r?.note && !(r.level && r.how === "qualifier")) power.note = r.note;
    if (name === "Immunity" && r?.note) power.element = norm(r.note);
    const chg = itemChanges(p);
    if (chg.length) power.changes = chg;
    if (!["Strike", "Emanation", "Size Alteration"].includes(name)) for (const ch of chg) if (ch.key === "system.derived.slugfest.damage") { c.slugfestBonus += num(ch.value); rep.notes.push(`${p.name}: enabled slugfest damage +${num(ch.value)} from its effect`); }
    if (name === "Signature Item") {
      const key = chg.map((ch) => /^bonus\.(\w+)$/.exec(ch.key ?? "")?.[1]).filter(Boolean).map(fixAttrKey).find((k) => ATTRS.includes(k));
      power.attribute = key ?? attrFromText(stripHtml(p.system?.description));
    }
    const collect = (list, kindName, target) => {
      for (const b of list) {
        const to = b.system?.power;
        if (to !== p._id && !(!byId.has(to) && idx.powerNameById?.get(to) === name)) continue;
        claimed.add(b._id);
        const rb = resolveName(idx, kindName, b.name, name);
        if (!rb) { unmatched(kindName, b.name, { power: p.name }); if (!opts.keepUnmatched) continue; }
        note(kindName, b.name, rb);
        const nm = rb?.name ?? b.name;
        if (skip(kindName, nm)) continue;
        if (!target.includes(nm)) target.push(nm);
        if (kindName === "boost" && nm === "Signature Spell" && name === "Sorcery") signatureSpell(power, b, rb);
      }
    };
    collect(boostItems, "boost", power.boosts);
    collect(limitItems, "limit", power.limits);
    if (name === "Teleportation" && power.limits.includes("Specific Location (Teleport)")) {
      const dest = opts.destinations?.[p.name] ?? opts.destinations?.[name] ?? opts.destination ?? own.destination ?? own.teleportDestination;
      if (dest !== undefined && dest !== null && dest !== "") power.destination = String(dest);
      else warn(`Teleportation with Specific Location: no destination zone given (opts.destination / opts.destinations.Teleportation / flag "destination"): the power cannot be used in the simulation`);
    }
    c.powers.push(power);
  }
  for (const b of [...boostItems, ...limitItems]) if (!claimed.has(b._id)) unmatched(b.type, b.name, { orphan: true });

  for (const t of items.filter((i) => i.type === "talent")) {
    const r = resolveName(idx, "talent", t.name);
    if (!r) { unmatched("talent", t.name); if (!opts.keepUnmatched) continue; }
    note("talent", t.name, r);
    if (skip("talent", r?.name ?? t.name)) continue;
    for (let k = 0, n = copiesOf(r, t.name); k < n; k++) c.talents.push(r?.name ?? t.name);
  }
  for (const d of items.filter((i) => i.type === "drawback")) {
    const r = resolveName(idx, "drawback", d.name);
    if (!r) { unmatched("drawback", d.name); if (!opts.keepUnmatched) continue; }
    note("drawback", d.name, r);
    if (skip("drawback", r?.name ?? d.name)) continue;
    for (let k = 0, n = copiesOf(r, d.name); k < n; k++) c.drawbacks.push({ name: r?.name ?? d.name, ...(r?.note ? { note: r.note } : {}) });
  }
  for (const g of items.filter((i) => i.type === "gear")) {
    const out = gearFromItem(g, rep);
    if (out && !skip("gear", out.name)) c.gear.push(out);
  }
  for (const u of rep.unmatched) {   // homebrew / unknown names are LEFT OUT of the combatant: say so, and name the nearest catalog entry when there is one
    const close = closestName(idx[u.kind], u.name);
    if (close) u.closest = close;
    rep.notes.push(u.orphan ? `${u.kind} "${u.name}" is attached to no power of this actor: ignored` : `no model for ${u.kind} "${u.name}" (not in the catalog; homebrew?): left out${close ? `, closest catalog name: "${close}"` : ""}`);
  }
  for (const g of c.gear) if (g.kind === "armor") c.armor = Math.max(c.armor, g.armor ?? 0); // gear armor models also read c.gear; this keeps plain readers honest

  if (!special && ATTRS.every((k) => attrs[k] === 0) && hMax === 0) { c.flags.prop = true; rep.notes.push("zero attributes and Health: a scenery prop (hazard / crowd), not a combatant"); }

  /* ---- vehicles / challenges */
  if (kind === "vehicle") {
    c.armor = num(sys.armour, 0);
    c.flags.vehicle = { type: String(sys.type ?? "").toLowerCase(), passengers: num(sys.passengers), maneuverability: num(sys.maneuverability), speed: num(sys.speed) };
    rep.notes.push("vehicle: attributes are 0, no crew modelled");
  }
  if (kind === "challenge") c.flags.challenge = { cr: num(sys.derived?.health?.value), timeLimit: num(sys.derived?.resolve?.value) || null };

  /* ---- huge (explicit flag > token size > a few named creatures) */
  c.huge = !!(opts.huge ?? own.huge ?? (num(a.prototypeToken?.width, 1) >= 2 || (kind === "npc" && HUGE_NAME.test(a.name))));

  /* ---- current / full state */
  const hv = Math.round(num(sys.derived?.health?.value, NaN)), rv = Math.round(num(sys.derived?.resolve?.value, NaN));
  if (kind === "minions") {
    const rule = opts.minionRule ?? "book";
    const cap = opts.minionCount ?? 10;
    let n = state === "full" || !Number.isFinite(hv) ? cap : hv;
    if (rule === "system") { n = Math.min(10, n); c.flags.systemMinionBonus = true; }
    n = Math.max(0, n);
    c.minions = { count: n };
    c.health = { value: n, max: Math.max(n, cap) };
    c.resolve.value = state === "full" || !Number.isFinite(rv) ? c.resolve.max : Math.max(0, Math.min(rv, c.resolve.max));
    if (slugBonus) c.gear.push({ name: ADAPTER_GEAR, kind: "tool" });
  } else if (special) {
    c.health.value = state === "full" || !Number.isFinite(hv) ? c.health.max : Math.max(0, Math.min(hv, c.health.max));
  } else {
    c.stats.adapterTarget = { health: state === "full" || !Number.isFinite(hv) ? "full" : hv, resolve: state === "full" || !Number.isFinite(rv) ? "full" : rv };
    c.gear.push({ name: ADAPTER_GEAR, kind: "tool" });
  }
  if (state !== "full" && !special) applyLiveState(c, a, opts, rep);
  Object.defineProperty(c, "adapter", { value: rep, enumerable: false, writable: true, configurable: true });
  return c;
}

/* ------------------------------------------------------------------ challenges
   A challenge actor (system 2.x): derived.health = Challenge Rating (value counts DOWN as sixes are rolled, max = starting CR), derived.resolve = Time Limit
   (value counts down, max = start; 0/0 = no limit OR a limit that is not counted in rounds: the pack stores Complex Investigation "two days" as 0).
   The unit of the time lives in the sibling module's actor flag `invincible-plus-ultra.timeUnit` (rounds | minutes | hours | days | weeks, missing = rounds).
   Only "rounds" are ticked by the combat; for any other unit the engine definition gets timeLimit null (special, never ticked) and the real figure in `timeIn`.

   ORDER of matching a book challenge (first hit wins; def.match = { how, book }):
     0. flags["invincible-balancer"].book = <BOOK_CHALLENGES key>                                                                              -> "flag"
     1. source id: flags.core.sourceId / _stats.compendiumSource / _stats.duplicateSource ending in a known pack actor id (BOOK_ACTOR_IDS)  -> "sourceId"
     2. exact name (the actor's name, then its prototype token's name)                                                                       -> "name"
     3. name with a copy suffix stripped ("Runaway Train 2", "Doomsday Device (copy)")                                                       -> "name-stripped"
     4. subtitle (the pack's one-liner, "The timer is counting down...")                                                                      -> "subtitle"
     5. biography text keywords (each book challenge has distinctive phrases; only when exactly one challenge matches)                       -> "biography"
     6. fuzzy name (>= 60% of the book name's words, or one name containing the other)                                                       -> "fuzzy"
   The portrait is NOT used: every challenge actor shares systems/invincible/assets/icons/challenge.svg.
   CR: Health value (current), else the biography's "Challenge Rating", else the book's. TIME: Resolve value > 0 (unit from the flag, else the biography, else
   the book's, else rounds) > Resolve 0 with max > 0 (time ran out: limit 1, def.expired) > biography ("within three rounds", "Time Limit: 3 rounds", "in two days")
   > the matching book challenge > null (special). OBJECTIVES: the book's when matched; otherwise read from the actor's items / biography
   ("Name: ... rolling for REASON"), else a generic "Handle it". */
const BOOK_ENTRIES = Object.entries(BOOK_CHALLENGES);
const BOOK_BY_NAME = Object.fromEntries(BOOK_ENTRIES.map(([k, d]) => [norm(d.name), k]));
export { BOOK_BY_NAME };
/* actor ids of the invincible-core `npcs-creatures` pack (Compendium.invincible-core.npcs-creatures.Actor.<id>), verified in the live world */
export const BOOK_ACTOR_IDS = {
  "3C5GbuoFQMkP20Dk": "complexInvestigation", "5ql3fKemn1Rnsb6G": "runawayTrain", Kl3vOLaEaOEmMSlD: "doomsdayDevice", QeQbg3dwWrmLoKqN: "extremeWeather",
  SNMuGNLDtJ3NLt1X: "magicalWard", hvEe4kO7q7AWxwuJ: "burningBuilding", kal2uGil1nDFOFmk: "toxicAccident", q1cFVet7VjqQ2EFZ: "hostageNegotiation",
};
const BOOK_SUBTITLES = {
  "the truth is out there": "complexInvestigation", "the track is broken, and the train can't stop": "runawayTrain", "the timer is counting down": "doomsdayDevice",
  "the forecast calls for impending death": "extremeWeather", "the spell must be broken": "magicalWard", "the building is engulfed in flames": "burningBuilding",
  "the people in the area won't stand a chance": "toxicAccident", "the lives of the hostages hang in the balance": "hostageNegotiation",
};
const BOOK_BIO = [
  ["complexInvestigation", /dig(?:ging)? deeper|gather information|research and analy[sz]e/i], ["runawayTrain", /broken tracks|slow the train|runaway train/i],
  ["doomsdayDevice", /clicking, whirring|smash the mechanism|doomsday|blast 10 explosion/i], ["extremeWeather", /hurricane, tornado|tame the weather|produce shelter/i],
  ["magicalWard", /magical defen[sc]e|dispel magic|break the seal|ward retaliates/i], ["burningBuilding", /intensity 8 fire|fight flames|building is covered in/i],
  ["toxicAccident", /neutrali[sz]e the toxin|toxic hazard|create containment/i], ["hostageNegotiation", /holds hostages|free hostages|navigate demands/i],
];
const UNITS = ["rounds", "minutes", "hours", "days", "weeks"];
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const toN = (w) => { const t = String(w).toLowerCase(); return /^\d+$/.test(t) ? parseInt(t, 10) : NUMBER_WORDS[t] ?? null; };
const unitName = (w) => { const t = String(w).toLowerCase().replace(/s$/, ""); return UNITS.find((u) => u.replace(/s$/, "") === t) ?? null; };
/* A name makes a challenge a hazard only when it IS one: the name ends with the word hazard(s) / trap(s) ("Fire Trap", "Radiation Hazard"), or is exactly "Environmental" /
   "Ambient" / "Scenery" / "Background" (+ " hazard"). Whole words only; "Hazard Pay Negotiation", "Booby Trap Puzzle", "Environmental Collapse", "Ambient Dread",
   "Background Check", "Scenery Chewing Villain" are NOT hazards. flags["invincible-balancer"].hazard === true / false is authoritative either way. */
const HAZARD_END = /^(?:[a-z0-9'-]+ ){0,3}(?:hazards?|traps?)$/;
const HAZARD_EXACT = /^(?:environmental|ambient|scenery|background)(?: hazards?)?$/;
export function hazardRuleOf(name) {
  const base = norm(name).replace(/\([^)]*\)/g, " ").replace(/[\s:#-]*\d+\s*$/, "").replace(/\s+/g, " ").trim();
  if (!base) return null;
  if (HAZARD_END.test(base)) return `name "${name}" ends with hazard / trap`;
  if (HAZARD_EXACT.test(base)) return `name "${name}" is a scenery word`;
  return null;
}
const strip = (s) => stripHtml(s).replace(/[‘’�]/g, "'");

const words = (s) => norm(s).replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean);
function fuzzyBook(name) {
  const t = words(name).filter((w) => !/^\d+$/.test(w));
  if (!t.length) return null;
  const stem = (w) => w.replace(/(ing|s)$/, "");
  let best = null, bestScore = 0;
  for (const [key, d] of BOOK_ENTRIES) {
    const b = words(d.name);
    const contains = norm(name).includes(norm(d.name)) || (norm(d.name).includes(norm(name)) && norm(name).length >= 6);
    const sc = contains ? 1 : b.filter((w) => t.some((x) => stem(x) === stem(w))).length / b.length;
    if (sc > bestScore) { best = key; bestScore = sc; }
  }
  return bestScore >= 0.6 ? best : null;
}

/* -> { key, how } or null */
export function matchBookChallenge(a) {
  const own = a?.flags?.["invincible-balancer"] ?? {};
  if (own.book && BOOK_CHALLENGES[own.book]) return { key: own.book, how: "flag" };
  const srcs = [a?.flags?.core?.sourceId, a?._stats?.compendiumSource, a?._stats?.duplicateSource, a?.flags?.core?.duplicateSource].filter(Boolean).map(String);
  for (const u of srcs) { const id = u.split(".").pop(); if (BOOK_ACTOR_IDS[id]) return { key: BOOK_ACTOR_IDS[id], how: "sourceId" }; }
  const names = [a?.name, a?.prototypeToken?.name].filter(Boolean);
  for (const n of names) if (BOOK_BY_NAME[norm(n)]) return { key: BOOK_BY_NAME[norm(n)], how: "name" };
  for (const n of names) {
    const base = norm(n).replace(/\([^)]*\)/g, " ").replace(/[\s:#-]*\d+(\s+\d+)*\s*$/g, "").replace(/\s+/g, " ").trim();
    if (base !== norm(n) && BOOK_BY_NAME[base]) return { key: BOOK_BY_NAME[base], how: "name-stripped" };
  }
  const sub = norm(strip(a?.system?.subtitle)).replace(/[!.?]+$/, "");
  if (sub) for (const [k, key] of Object.entries(BOOK_SUBTITLES)) if (sub.startsWith(k)) return { key, how: "subtitle" };
  const bio = strip(a?.system?.biography);
  if (bio) { const hits = BOOK_BIO.filter(([, re]) => re.test(bio)); if (hits.length === 1) return { key: hits[0][0], how: "biography" }; }
  for (const n of names) { const key = fuzzyBook(n); if (key) return { key, how: "fuzzy" }; }
  return null;
}

/* "within three rounds" / "Time Limit: 3 rounds" / "in two days" -> { n, unit } or null */
export function timeFromText(text) {
  const t = strip(text);
  const m = /time limit\s*:?\s*(\d+|[a-z]+)\s+(rounds?|minutes?|hours?|days?|weeks?)/i.exec(t)
    ?? /\b(?:within|in|after|before|over)\s+(?:the\s+next\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(rounds?|minutes?|hours?|days?|weeks?)\b/i.exec(t);
  if (!m) return null;
  const n = toN(m[1]), unit = unitName(m[2]);
  return n && unit ? { n, unit } : null;
}
export function crFromText(text) { const m = /challenge rating\s*:?\s*(\d+)/i.exec(strip(text)); return m ? parseInt(m[1], 10) : null; }

/* objectives from the actor's items (name + description naming attributes) or its biography ("Gather Information: ... rolling for PRESENCE") */
export function objectivesFromActor(a, idx = null) {
  const attrsIn = (s) => [...new Set([...String(s).matchAll(/\b(fighting|agility|strength|reason|intuition|presence)\b/gi)].map((m) => m[1].toLowerCase()))];
  const powersIn = (s) => (idx?.power ? [...new Set([...String(s).matchAll(/\b[A-Z][A-Z-]{2,}(?: [A-Z-]{3,})*\b/g)].map((m) => idx.power.get(norm(m[0]))).filter(Boolean))] : []);
  const mk = (name, text) => {
    const at = attrsIn(text), pw = powersIn(text);
    if (!at.length) return null;
    const options = at.map((attr) => ({ attr }));
    for (const p of pw) options.push({ attr: at.includes("reason") ? "reason" : at[0], power: p });
    return { name, options };
  };
  const out = [];
  for (const it of Array.isArray(a?.items) ? a.items : []) { if (!isObj(it)) continue; const o = mk(it.name, strip(it.system?.description)); if (o) out.push(o); }
  if (out.length) return { objectives: out, from: "items" };
  const bio = strip(a?.system?.biography);
  const re = /([A-Z][A-Za-z' ]{2,40}?)\s*[:.]\s+(Heroes (?:can|might|could)[\s\S]*?)(?=\s[A-Z][A-Za-z' ]{2,40}?\s*[:.]\s+Heroes (?:can|might|could)|$)/g;
  for (const m of bio.matchAll(re)) { const o = mk(m[1].trim(), m[2]); if (o) out.push(o); }
  return out.length ? { objectives: out, from: "biography" } : { objectives: [], from: null };
}

/* A challenge actor -> definition for createState({ challenges }). opts: { index (makeCatalogIndex: lets biography powers resolve), side }
   def.side: "friendly" (default: the party works it) unless flags["invincible-balancer"].side is "enemy"; def.hazardOnly: flag `hazard`, or a name with hazard / trap...
   def.match / def.source say where the numbers came from; def.unit is the time unit; def.timeIn = { n, unit } is the real limit when the unit is not rounds
   (timeLimit is then null and def.special true: the combat never ticks it). */
export function challengeFromActor(actorData, opts = {}) {
  const a = actorData ?? {}, sys = a.system ?? {};
  const own = a.flags?.["invincible-balancer"] ?? {};
  const m = matchBookChallenge(a);
  const book = m ? BOOK_CHALLENGES[m.key] : null;
  const text = `${strip(sys.subtitle)}. ${strip(sys.biography)}`;
  const hv = Number(sys.derived?.health?.value), hm = Number(sys.derived?.health?.max), rv = Number(sys.derived?.resolve?.value), rm = Number(sys.derived?.resolve?.max);
  const source = {};
  let cr;
  if (Number.isFinite(hv) && (hv > 0 || (Number.isFinite(hm) && hm > 0))) { cr = Math.max(0, hv); source.cr = "health"; }
  else if (crFromText(text) !== null) { cr = crFromText(text); source.cr = "biography"; }
  else if (book) { cr = book.cr; source.cr = "book"; }
  else { cr = Math.max(0, num(hv, num(hm, 0))); source.cr = "health"; }
  const flagUnit = a.flags?.["invincible-plus-ultra"]?.timeUnit, flagOk = UNITS.includes(flagUnit) ? flagUnit : null;
  const bt = timeFromText(text);
  let n = null, unit = "rounds";
  if (Number.isFinite(rv) && rv > 0) { n = rv; unit = flagOk ?? (bt && bt.n === rv ? bt.unit : book?.unit ?? "rounds"); source.time = "resolve"; }
  else if (Number.isFinite(rm) && rm > 0 && rv === 0) { n = 1; unit = flagOk ?? "rounds"; source.time = "resolve-expired"; }
  else if (bt) { n = bt.n; unit = bt.unit; source.time = "biography"; }
  else if (book?.timeLimit) { n = book.timeLimit; unit = book.unit ?? "rounds"; source.time = "book"; }
  else { source.time = "none"; if (flagOk) unit = flagOk; }
  const def = book ? structuredClone(book) : {};
  def.name = a.name ?? def.name ?? "Challenge";
  def.cr = cr;
  def.unit = unit;
  def.timeLimit = n !== null && unit === "rounds" ? n : null;
  if (n !== null && unit !== "rounds") def.timeIn = { n, unit };
  if (def.timeLimit === null) def.special = true;
  if (source.time === "resolve-expired") def.expired = true;
  if (cr === 0 && Number.isFinite(hm) && hm > 0) def.solved = true;
  if (!book) {
    const o = objectivesFromActor(a, opts.index ?? null);
    def.objectives = o.objectives.length ? o.objectives : [{ name: "Handle it", options: [{ attr: "reason" }, { attr: "agility" }, { attr: "strength" }, { attr: "presence" }] }];
    source.objectives = o.from ?? "generic";
  } else source.objectives = "book";
  def.side = own.side === "enemy" ? "enemy" : opts.side ?? "friendly";
  {
    const rule = own.hazard === false ? null : own.hazard === true ? "flag hazard = true" : own.hazardOnly === true ? "flag hazardOnly = true" : hazardRuleOf(a.name ?? "") ?? hazardRuleOf(a.prototypeToken?.name ?? "");
    if (rule) { def.hazardOnly = true; def.side = null; def.hazardRule = rule; (def.warnings ??= []).push(`treated as a hazard (nobody works it): ${rule}; set flags["invincible-balancer"].hazard = false to override`); }
    else if (own.hazard === false && (own.hazardOnly === true || hazardRuleOf(a.name ?? "") || hazardRuleOf(a.prototypeToken?.name ?? ""))) { def.hazardOnly = false; (def.warnings ??= []).push(`flag hazard = false: worked by the party even though the base data says hazard`); }
  }
  def.match = m ? { how: m.how, book: book.name } : null;
  def.source = source;
  return def;
}
