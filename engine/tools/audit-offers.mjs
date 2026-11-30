// run: node engine/tools/audit-offers.mjs [--fights=500] [--kind=power,boost,limit,talent,drawback,gear] [--only=Sniper,Blast] [--out=dev/offers-audit.data.json]
/* Offer audit: for every power / boost / limit / talent / drawback / gear model, run FIGHTS seeded fights (default 500) with the default tactics policy and record
   which of the item's offers are EVER available to the subject (payable, with at least one legal target) and which are EVER chosen
   (as an action by chooseAction, or as a defence by interrupt). Offers the item's models create that are available but never chosen are
   candidates for a bad `score` hint or a broken validity filter (or for a tactics change).
   Context per item: half of the fights in 3 generic setups (duel behind a wall vs a handgun shooter, a team with a hurt and a broken ally and a huge enemy, a brawl with minions)
   and half in the item's own A/B scenario of engine/test/mt-items.mjs when it has one. Offers that exist without the item (baseline: engine builtins and the Handgun) are subtracted.
   The subject is "s" of the friendly side; enemies and allies have no items. Writes engine/../dev/offers-audit.data.json (raw) and prints a summary. */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as K from "../test/mt-kit.mjs";
import { ITEMS } from "../test/mt-items.mjs";
import { SCEN } from "../test/mt-benefit.mjs";
import { coverage } from "../effects/index.mjs";

const { C, POW, line, makePolicy, getModel } = K;
const here = dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const FIGHTS = +arg("fights", 500);
const KINDS = arg("kind", "power,boost,limit,talent,drawback,gear").split(",");
const ONLY = arg("only", "").split(",").filter(Boolean);
const OUT = arg("out", join(here, "..", "..", "dev", "offers-audit.data.json"));
const LV = ["basic", "major", "massive", "monstrous"];
const dr = (name, note) => ({ name, note });
const DR_NOTE = { "Vulnerable": "slugfest", "Gear Dependent": { source: "x" }, "Power Loss": { source: "x" }, "Alternate Form": { source: "x" }, "Super Suit": { source: "x" } };
const DR_FLAGS = { "Phobic": { phobiaExposed: true }, "Reliant": { reliantStacks: 1 }, "Cursed": { curseActive: true }, "Alternate Form": { normalForm: true }, "Super Suit": { suitOff: true } };
const EXTRA = { destination: "Z2", attribute: "fighting" };

const SETUPS = [
  (sub) => ({ map: line(5, { walls: [1] }), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z4", { gear: [{ name: "Handgun", kind: "weapon" }] })] }),
  (sub) => ({ map: line(4), cs: [C("s", "friendly", "Z0", sub), C("a1", "friendly", "Z0", { hpNow: 2, resNow: 1 }), C("a2", "friendly", "Z1", { hpNow: 0, resNow: 3 }), C("e1", "enemy", "Z3", { huge: true, hp: 14 }), C("e2", "enemy", "Z2", { alt: 1, armor: 1 })] }),
  (sub) => ({ map: line(2), cs: [C("s", "friendly", "Z0", sub), C("e", "enemy", "Z0", { attrs: { strength: 7, fighting: 6 } }), C("m", "enemy", "Z1", { kind: "minions", minions: { count: 5 }, hp: 5 })] }),
];

/* the subject descriptors of one item: [{ label, sub, scen? }] ; sub = options passed to C() */
function subjects(kind, name) {
  const m = getModel(kind, name);
  const out = [];
  const pw = (n, lv, b = [], l = []) => POW(n, lv, b, l, EXTRA);
  if (kind === "power") for (const lv of LV) out.push({ lv, sub: { powers: [pw(name, lv)] } });
  else if (kind === "boost" || kind === "limit") {
    const parent = m?.parent; if (!parent) return [];
    for (const lv of LV) out.push({ lv, sub: { powers: [pw(parent, lv, kind === "boost" ? [name] : [], kind === "limit" ? [name] : [])] } });
  } else if (kind === "talent") out.push({ lv: "-", sub: { talents: [name], gear: [{ name: "Handgun", kind: "weapon" }] } });
  else if (kind === "drawback") out.push({ lv: "-", sub: { drawbacks: [dr(name, DR_NOTE[name])], powers: [POW("Flight", "basic", [], [], { source: "x" })], flags: DR_FLAGS[name] } });
  else if (kind === "gear") out.push({ lv: "-", sub: { gear: [{ name, kind: /vest|gear$|armor$/i.test(name) ? "armor" : "weapon" }] } });
  return out;
}

/* one fight with a recording policy; rec = { avail: Map id -> n, chosen: Map id -> n, labels: Map id -> label } */
function fight(build, seed, rec, skip) {
  const b = build(seed);
  const pol = makePolicy();
  const oc = pol.chooseAction, oi = pol.interrupt;
  const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  pol.chooseAction = (st, c) => {
    if (c.id === "s") for (const o of st.api.offers(c)) {
      if (o.builtin || skip.has(o.id)) continue;
      let ok = false;
      try { ok = st.api.targetsFor(c, o).length > 0 || o.targets === "self" || o.targets === "none"; } catch { ok = false; }
      if (ok) { bump(rec.avail, o.id); rec.labels.set(o.id, o.label ?? o.id); }
    }
    const ch = oc(st, c);
    if (ch && c.id === "s" && !ch.offer.builtin && !skip.has(ch.offer.id)) bump(rec.chosen, ch.offer.id);
    return ch;
  };
  pol.interrupt = (st, d, e, cands) => {
    const r = oi(st, d, e, cands);
    if (d.id === "s") {
      for (const cd of cands ?? []) if (cd.offer && !cd.offer.builtin && !skip.has(cd.offer.id)) { bump(rec.avail, "int:" + cd.offer.id); rec.labels.set("int:" + cd.offer.id, cd.offer.label ?? cd.offer.id); }
      if (r?.type === "offer" && r.offer && !r.offer.builtin) bump(rec.chosen, "int:" + r.offer.id);
    }
    return r;
  };
  const st = K.sim(b.cs, { map: b.map, seed: seed * 7 + 3, policy: pol, options: { maxRounds: 10 } });
  K.runFight(st, pol);
}

function audit(kind, name, skip) {
  const subs = subjects(kind, name);
  if (!subs.length) return null;
  const rec = { avail: new Map(), chosen: new Map(), labels: new Map(), fights: 0, errors: 0 };
  const own = ITEMS.find((i) => i.key === `${kind}:${name}`);
  for (let i = 0; i < FIGHTS; i++) {
    const s = subs[i % subs.length];
    const useOwn = own && i % 2 === 1;
    try {
      let build;
      if (useOwn) build = SCEN[own.scen](own.with);
      else { const sub = s.sub, k = i % SETUPS.length; build = () => SETUPS[k](sub); }
      fight(build, 1 + i, rec, skip);
      rec.fights++;
    } catch (e) { rec.errors++; rec.err = e.message; }
  }
  return rec;
}

/* baseline: offers that exist with no item at all (builtins are skipped already; the Handgun is in the talent setups) */
const baseSkip = new Set(["release"]);       // "release" (let go of a grapple) is skipped by the tactics module on purpose
{
  const rec = { avail: new Map(), chosen: new Map(), labels: new Map() };
  for (let i = 0; i < 60; i++) for (const sub of [{ gear: [{ name: "Handgun", kind: "weapon" }] }, {}]) fight(() => SETUPS[i % SETUPS.length](sub), 1 + i, rec, new Set());
  for (const id of rec.avail.keys()) baseSkip.add(id);
}

const cov = coverage();
const result = {};
const t0 = Date.now();
for (const kind of KINDS) for (const name of cov[kind] ?? []) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  const rec = audit(kind, name, baseSkip);
  if (!rec) continue;
  const ids = [...new Set([...rec.avail.keys(), ...rec.chosen.keys()])].sort();
  result[`${kind}:${name}`] = { fights: rec.fights, errors: rec.errors, err: rec.err, offers: Object.fromEntries(ids.map((id) => [id, { label: rec.labels.get(id), available: rec.avail.get(id) ?? 0, chosen: rec.chosen.get(id) ?? 0 }])) };
}
fs.writeFileSync(OUT, JSON.stringify({ fights: FIGHTS, baseline: [...baseSkip], result }, null, 1));

/* summary */
let never = 0, offers = 0, items = 0;
const lines = [];
for (const [key, r] of Object.entries(result)) {
  items++;
  for (const [id, o] of Object.entries(r.offers)) {
    offers++;
    if (o.available > 0 && o.chosen === 0) { never++; lines.push(`${key} :: ${id} (${o.label}) available ${o.available}x, chosen 0`); }
  }
}
console.log(lines.join("\n"));
console.log(`audit-offers: ${items} items, ${offers} offers seen, ${never} never chosen though available (${FIGHTS} fights each, ${((Date.now() - t0) / 1000).toFixed(0)}s) -> ${OUT}`);
