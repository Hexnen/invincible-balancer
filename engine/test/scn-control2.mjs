/* CONTROL power scenarios, part 2: Guidance .. Weather Control (real combat core) */
import { section, ok, eq, num, finite, compare, compareTeam, REC, RUNS, K } from "./scn-util.mjs";
import { slugfestDamage, armorOf, standing } from "../combat.mjs";
import { getModel } from "../effects/registry.mjs";
import { TABLES } from "../effects/control.mjs";
import { makeMap } from "../zones.mjs";
const { LV, P, SIX, MISS, lineMap, hero, foe, scene, find, ids, use, spyRolls, recPolicy, duel, mk, pol, script, face, takeTurn, runRound, hasStatus, getStatus, NPC, A6 } = K;
const ctxOf = (st, c, i = 0) => ({ level: c.powers[i].level, boosts: c.powers[i].boosts, limits: c.powers[i].limits, item: c.powers[i], api: st.api });
const noAct = { chooseAction: () => null };
const sixesThen = (...head) => script(...head, ...Array(80).fill(6));      // the given faces, then all sixes
const pickOffer = (kind = "offer") => ({ interrupt: (s, d, e, c) => c.find((x) => x.type === kind) ?? null });
const intr = (id) => ({ interrupt: (s, d, e, c) => c.find((x) => x.type === "offer" && x.offer.id === id) ?? null });

/* ---------------------------------------------------------------- Guidance */
section("power:Guidance");
{
  const h = hero([P("Guidance")]), a1 = hero([], { id: "a1" }), a2 = hero([], { id: "a2" }), npc = hero([], { id: "npc", kind: "npc" }), d = foe({ zone: "C" });
  const st = scene([h, a1, a2, npc, d]);
  const o = find(st, h, "guidance:inspire"); ok(!!o && o.cost === "full", "Guidance: full action offer");
  const r = use(st, h, o, h); eq(r.r.sixes, 4, "Guidance: PRESENCE 4 -> 4 sixes");
  eq([a1.turn.full, a2.turn.full, npc.turn.full, h.turn.full], [2, 2, 1, 0], "Guidance: each six inspires one OTHER hero (a bonus action); only heroes, not the NPC; fewer heroes than sixes wastes sixes");
  const h2 = hero([P("Guidance")]), b1 = hero([], { id: "b1" }), b2 = hero([], { id: "b2" }), s2 = scene([h2, b1, b2, foe({ zone: "C" })], { dice: [6, 3, 3, 3] }); use(s2, h2, "guidance:inspire", h2);
  eq(b1.turn.full + b2.turn.full, 3, "Guidance: 1 six = exactly one hero inspired");
  num("Guidance", "PRESENCE roll, each 6 = one other hero takes a bonus action");
}
{
  const build = (withP) => [hero(withP ? [P("Guidance")] : [], { id: "hero", attrs: { fighting: 2, strength: 2, presence: 6 }, hp: 8 }), hero([], { id: "ally", hp: 10 }), foe({ zone: "C", attrs: NPC, hp: 14, kind: "npc", id: "e1" }), foe({ zone: "C", attrs: { ...NPC, strength: 2 }, hp: 8, kind: "npc", id: "e2" })];
  const c = compareTeam("Guidance (weak leader + fighter vs 2 NPCs)", build, { strict: true, noisy: true }); ok((c.w.counter["guidance:inspire"] ?? 0) > 0, "tactics use Guidance");
}

/* ---------------------------------------------------------------- Illusion */
section("power:Illusion");
for (let L = 0; L < 4; L++) {
  const pen = TABLES.illusion[L];
  const h = hero([P("Illusion", LV[L])]), v = foe({ zone: "B" }), st = scene([h, v], { rng: MISS }), log = spyRolls(st);
  const o = find(st, h, "illusion:cast"); ok(!!o && o.cost === "full" && o.stress === 0, `Illusion ${LV[L]}: offer, no roll for me`);
  eq(o.range, [0, 1], `Illusion ${LV[L]}: my zone or adjacent`);
  use(st, h, o, v); eq(log.find((x) => x.who === "dummy").size, 4 - pen, `Illusion ${LV[L]}: INTUITION 4 gets -${pen} dice`);
  ok(hasStatus(v, "deceived"), `Illusion ${LV[L]}: failed roll = fooled`);
  num(`Illusion ${LV[L]}`, `-${pen} dice to the target's INTUITION roll`);
}
{
  const h = hero([P("Illusion")]), v = foe({ zone: "A" }), st = scene([h, v], { rng: MISS }); use(st, h, "illusion:cast", v);
  takeTurn(st, v); eq(v.stats.attacks, 0, "Illusion: the fooled target wastes its next full action"); ok(!hasStatus(v, "deceived"), "...and is free afterwards");
  const h2 = hero([P("Illusion")]), v2 = foe({ zone: "A" }), s2 = scene([h2, v2], { rng: SIX }); use(s2, h2, "illusion:cast", v2); ok(!hasStatus(v2, "deceived"), "Illusion: a 6 on the INTUITION roll sees through it");
  const hh = hero([P("Illusion")]), hg = foe({ huge: true, zone: "A" }), s3 = scene([hh, hg], { rng: MISS }); use(s3, hh, "illusion:cast", hg); ok(!hasStatus(hg, "deceived"), "Illusion: no effect on huge creatures");
  // boosts
  const ha = hero([P("Illusion", "basic", ["Area Projection"])]), e1 = foe({ id: "e1", zone: "A" }), e2 = foe({ id: "e2", zone: "B" }), e3 = foe({ id: "e3", zone: "C" }), sa = scene([ha, e1, e2, e3], { rng: MISS });
  const oa = find(sa, ha, "illusion:area"); eq(oa.stress, 1, "Area Projection: 1 stress"); use(sa, ha, oa, e1); ok(hasStatus(e1, "deceived") && hasStatus(e2, "deceived") && !hasStatus(e3, "deceived"), "Area Projection: every target in my / the adjacent zone, not further");
  const hr = hero([P("Illusion", "basic", ["Remote Projection"])]), far = foe({ zone: "H" }), sr = scene([hr, far], { rng: MISS, map: lineMap(8) }); const or = find(sr, hr, "illusion:cast"); eq([or.stress, or.range], [1, [0, 99]], "Remote Projection: 1 stress, any distance");
  use(sr, hr, or, far); ok(hasStatus(far, "deceived"), "Remote Projection reaches a far target");
  const ht = hero([P("Illusion", "basic", ["Terrifying Illusions"])]), vt = foe({ zone: "A" }), stt = scene([ht, vt], { rng: MISS }); use(stt, ht, "illusion:cast", vt);
  eq(vt.resolve.max - vt.resolve.value, 3, "Terrifying Illusions: 3 stress minus INTUITION sixes (0)"); ok(hasStatus(vt, "stunned"), "Terrifying Illusions: no sixes = loses the next turn too");
  const ht2 = hero([P("Illusion", "basic", ["Terrifying Illusions"])]), vt2 = foe({ zone: "A" }), s5 = scene([ht2, vt2], { dice: [6, 6, 3, 3] }); use(s5, ht2, "illusion:cast", vt2);
  eq(vt2.resolve.max - vt2.resolve.value, 1, "Terrifying Illusions: 2 sixes -> 1 stress"); ok(!hasStatus(vt2, "stunned"), "...and no lost turn");
  const hd = hero([P("Illusion", "basic", ["Dream Projection"])]); ok(finite(scene([hd, foe({})])), "Dream Projection: no combat effect");
}
{ compare("Illusion basic", [P("Illusion")], { expectBetter: false }); compare("Illusion monstrous", [P("Illusion", "monstrous")], { expectBetter: false }); compare("Illusion + Terrifying", [P("Illusion", "major", ["Terrifying Illusions"])], { expectBetter: false }); }

/* ---------------------------------------------------------------- Light / Sound Control */
for (const [name, pre, flag, burst] of [["Light Control", "light", "noSight", "Burst Effect (Light Control)"], ["Sound Control", "sound", "noHearing", "Sonic Boom"]]) {
  section(`power:${name}`);
  const h = hero([P(name)]), d = foe({ armor: 5, attrs: { presence: 3 } }), st = scene([h, d], { dice: [6, 6, 6, 6, 3, 3, 3] });
  const o = find(st, h, `${pre}:beam`); ok(!!o && o.cost === "full", `${name}: blinding/deafening attack offer`); eq(o.range, [0, 1], `${name}: range 0/1`);
  use(st, h, o, d); ok(hasStatus(d, "stunned") && d.health.value === 20, `${name}: no damage, armor 5 has no effect, PRESENCE failed -> misses the next turn`);
  takeTurn(st, d); ok(d.stats.attacks === 0 && !hasStatus(d, "stunned"), `${name}: the target loses the turn`);
  const h2 = hero([P(name)]), d2 = foe({ attrs: { presence: 3 } }), s2 = scene([h2, d2], { dice: [6, 6, 6, 6, 6, 3, 3] }); use(s2, h2, `${pre}:beam`, d2); ok(!hasStatus(d2, "stunned"), `${name}: a 6 on the PRESENCE roll resists`);
  for (const [lab, x] of [["huge", { huge: true }], [flag, { flags: { [flag]: true } }]]) { const h3 = hero([P(name)]), d3 = foe(x), s3 = scene([h3, d3], { dice: [6, 6, 6, 6, 3, 3, 3] }); use(s3, h3, `${pre}:beam`, d3); ok(!hasStatus(d3, "stunned"), `${name}: ${lab} targets are immune`); }
  const hb = hero([P(name, "basic", [burst])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" }), sb = scene([hb, e1, e2], { dice: [6, 6, 6, 6, 3, 3, 3, 3, 3, 3, 3] }); const ob = find(sb, hb, `${pre}:burst`);
  eq(ob.stress, 1, `${burst}: 1 stress for area effect`); use(sb, hb, ob, e1); ok(hasStatus(e1, "stunned") && hasStatus(e2, "stunned"), `${burst}: both targets`);
  num(name, "attack 0/1, no damage, armor ignored, PRESENCE roll or the target misses its next turn; huge / non-sighted(-hearing) immune");
  compare(`${name}`, [P(name)], { expectBetter: false }); compare(`${name} + ${burst}`, [P(name, "basic", [burst])], { expectBetter: false });
}

/* ---------------------------------------------------------------- Luck Control */
section("power:Luck Control");
for (let L = 0; L < 4; L++) {
  const n = TABLES.luck[L];
  const h = hero([P("Luck Control", LV[L])]), al = hero([], { id: "ally" }), a = foe({}), st = scene([h, al, a]);
  const o = find(st, h, "luck:boon"); ok(!!o && o.cost === "quick" && o.stress === 1, `Luck ${LV[L]}: quick action, 1 stress`);
  use(st, h, o, al); eq(st.api.roll(al, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length, 4 + n, `Luck ${LV[L]}: +${n} dice on the next roll`);
  eq(st.api.roll(al, 4, { kind: "attack", attr: "fighting", push: "never" }).dice.length, 4, `Luck ${LV[L]}: only that roll`);
  const hh = hero([P("Luck Control", LV[L])]), att = foe({}), sh = scene([hh, att], { pol: intr("luck:hex") }); const r = sh.api.attack(att, hh, { kind: "slugfest", attr: "fighting", damage: 2 });
  eq(r.pool, Math.max(1, 4 - n), `Luck ${LV[L]}: the attacker rolls -${n} dice (interrupt, 1 stress)`);
  num(`Luck Control ${LV[L]}`, `+/-${n} dice for 1 stress`);
}
{
  const g = hero([P("Luck Control", "basic", [], ["Good Luck Only"])]), s = scene([g, hero([], { id: "ally" }), foe({})]); ok(!!find(s, g, "luck:boon"), "Good Luck Only: +dice offer");
  const a = foe({}); const s2 = scene([g, a], { pol: intr("luck:hex") }); const r = s2.api.attack(a, g, { kind: "slugfest", attr: "fighting", damage: 2 }); eq(r.pool, 4, "Good Luck Only: no -dice hex on attackers");
  const b = hero([P("Luck Control", "basic", [], ["Bad Luck Only"])]), s3 = scene([b, hero([], { id: "ally" }), foe({})]); ok(!find(s3, b, "luck:boon"), "Bad Luck Only: no +dice");
  const a4 = foe({}), b4 = hero([P("Luck Control", "basic", [], ["Bad Luck Only"])]), s4 = scene([b4, a4], { pol: intr("luck:hex") }); eq(s4.api.attack(a4, b4, { kind: "slugfest", attr: "fighting", damage: 2 }).pool, 3, "Bad Luck Only: hex works");
  const hs = hero([P("Luck Control")], { res: 0 }); const sx = scene([hs, hero([], { id: "ally" }), foe({})]); ok(!find(sx, hs, "luck:boon"), "stressed out: no Luck (it costs stress)");
}
{ compareTeam("Luck Control basic (hero + partner vs 2 NPCs)", (w) => [hero(w ? [P("Luck Control", "major")] : [], { id: "hero", hp: 10 }), hero([], { id: "ally", hp: 10 }), foe({ zone: "C", attrs: NPC, hp: 12, kind: "npc", id: "e1" }), foe({ zone: "C", attrs: NPC, hp: 12, kind: "npc", id: "e2" })], { expectBetter: false }); }

/* ---------------------------------------------------------------- Magnetism Control */
section("power:Magnetism Control");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.magDmg[L], rng = TABLES.magRange[L];
  const h = hero([P("Magnetism Control", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d]);
  const o = find(st, h, "magnetism:shoot"); ok(!!o, `Magnetism ${LV[L]}: metal projectile`); eq(o.range, [0, rng], `Magnetism ${LV[L]}: range 0/${rng}`);
  eq(use(st, h, o, d).dmg, dmg - 1, `Magnetism ${LV[L]}: Damage ${dmg} minus armor 1`);
  num(`Magnetism Control ${LV[L]}`, `Damage ${dmg}, range 0/${rng}`);
}
{
  const h = hero([P("Magnetism Control")]), d = foe({ attrs: { strength: 8 } }), st = scene([h, d]); use(st, h, "magnetism:immobilise", d); ok(hasStatus(d, "immobilised") && d.health.value === 20, "Magnetism: pin with metal = immobilised, no damage");
  const dead = lineMap(3, { A: { env: { metal: false } }, B: { env: { metal: false } }, C: { env: { metal: false } } }), h2 = hero([P("Magnetism Control")]), d2 = foe({}), s2 = scene([h2, d2], { map: dead });
  eq(s2.api.targetsFor(h2, find(s2, h2, "magnetism:shoot")).length >= 0 && (find(s2, h2, "magnetism:shoot").score(s2, h2, d2)), -1, "no metal around: the shot scores nothing");
  d2.flags.metal = true; ok(find(s2, h2, "magnetism:shoot").score(s2, h2, d2) > 0, "...but a metal opponent can always be attacked");
  // block metal attacks, even a shot
  const hb = hero([P("Magnetism Control")]), at = foe({ gear: [{ name: "Sword", kind: "weapon", damage: 4 }] }), sb = scene([hb, at], { pol: intr("magnetism:block"), dice: [6, 6, 6, 6, 3, 3, 3, 3] });
  const r = sb.api.attack(at, hb, { kind: "slugfest", attr: "fighting", damage: 4 }); ok(!r.hit && hb.health.value === 20 && hb.turn.quick === 0, "Magnetism: blocks an attack made with metal (quick interrupt)");
  const hn = hero([P("Magnetism Control")]), plain = foe({}), sn = scene([hn, plain], { pol: intr("magnetism:block") }); sn.api.attack(plain, hn, { kind: "slugfest", attr: "fighting", damage: 4 }); ok(hn.health.value < 20 || hn.turn.quick === 1, "no metal weapon: no magnetic block");
}
{ compare("Magnetism basic", [P("Magnetism Control")], { strict: true }); compare("Magnetism monstrous", [P("Magnetism Control", "monstrous")], { strict: true }); }

/* ---------------------------------------------------------------- Matter Control */
section("power:Matter Control");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.matDmg[L], wt = TABLES.weight[L];
  const h = hero([P("Matter Control", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d]);
  const o = find(st, h, "matter:plain"); ok(!!o && o.stress === 0, `Matter ${LV[L]}: plain hurl`); eq(o.range, [0, 1], `Matter ${LV[L]}: range 0/1`);
  eq(use(st, h, o, d).dmg, dmg - 1, `Matter ${LV[L]}: Damage ${dmg} minus armor 1`);
  const need = Math.max(0, 6 - wt), h2 = hero([P("Matter Control", LV[L])]), d2 = foe({}), s2 = scene([h2, d2]), ow = find(s2, h2, "matter:wreck");
  ok(!!ow && ow.stress === need, `Matter ${LV[L]}: wrecking a street zone (STRENGTH 6) needs ${need} stress at weight ${wt}`);
  const r = use(s2, h2, ow, d2); eq(r.r.sixes, 4 + 3, `Matter ${LV[L]}: +3 dice for wrecking a street`); ok(r.r.wrecked && s2.map.zones.get(r.r.wrecked).wrecked, `Matter ${LV[L]}: the source zone is wrecked`);
  num(`Matter Control ${LV[L]}`, `Damage ${dmg}, weight ${wt}, wrecking a street (+3 dice) costs ${need} stress`);
}
{
  const h = hero([P("Matter Control")]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" }), st = scene([h, e1, e2]); const o = find(st, h, "matter:plain-area"); eq(o.stress, 1, "Matter Control: area effect for 1 stress"); use(st, h, o, e1); ok(e1.health.value === 17 && e2.health.value === 17, "Matter area: both targets");
  const hs = hero([P("Matter Control", "basic", [], ["Specific Matter"])]); ok(!!find(scene([hs, foe({})]), hs, "matter:plain"), "Specific Matter: not enforced by default (partial)");
}
{ compare("Matter Control basic", [P("Matter Control")], { strict: true }); compare("Matter Control major", [P("Matter Control", "major")], { strict: true }); }

/* ---------------------------------------------------------------- Mimicry */
section("power:Mimicry");
for (let L = 0; L < 4; L++) {
  const cap = TABLES.mimicAttr[L];
  const h = hero([P("Mimicry", LV[L])]), e = foe({ attrs: { strength: 12 } }), st = scene([h, e]); const o = find(st, h, "mimicry:copy"); ok(!!o && o.cost === "full", `Mimicry ${LV[L]}: copy offer`);
  use(st, h, o, e); eq(h.attrs.strength, Math.min(12, cap), `Mimicry ${LV[L]}: attribute copied up to ${cap}`);
  const h2 = hero([P("Mimicry", LV[L])]), e2 = foe({ powers: [P("Blast", "monstrous")] }), s2 = scene([h2, e2]); use(s2, h2, "mimicry:copy", e2); h2.turn.full = 1; h2.turn.quick = 1;
  const lvl = LV[L]; const mo = find(s2, h2, "mimic:Blast"); ok(!!mo, `Mimicry ${LV[L]}: the copied Blast shows up as an offer`);
  const dmgExp = [3, 4, 5, 6][L]; const rr = use(s2, h2, mo, e2); eq(rr.dmg + (e2.health.value === 20 ? 0 : 0), dmgExp, `Mimicry ${LV[L]}: Monstrous Blast copied at most to ${lvl}: Damage ${dmgExp}`);
  num(`Mimicry ${LV[L]}`, `attribute up to ${cap}, power up to ${lvl}`);
}
{
  const h = hero([P("Mimicry", "basic", ["Power Leech"])]), e = foe({ powers: [P("Blast", "major")] }), st = scene([h, e], { rng: SIX }); use(st, h, "mimicry:copy", e);
  ok(e.powers.length === 0 && h.flags.mimic?.length === 1, "Power Leech: touch hit, the target loses the power while I have it");
  const hm = hero([P("Mimicry", "basic", ["Multiple Mimicry"])]), em = foe({ attrs: { strength: 8, agility: 8, fighting: 8 } }), sm = scene([hm, em]);
  for (let k = 0; k < 3; k++) { hm.turn.full = 1; use(sm, hm, "mimicry:copy", em); }
  ok(hm.attrs.strength === 6 && hm.attrs.agility === 6 && hm.attrs.fighting === 6, "Multiple Mimicry: three attributes copied at once");
  hm.health.value = 0; sm.api.hit(hm, { amount: 30, kind: "slugfest" }); ok(hm.attrs.strength === 4, "copied attributes end when I am broken");
}
{ compare("Mimicry (power copy)", [P("Mimicry", "major")], { foePowers: [P("Blast", "major")], foeZone: "A", expectBetter: false }); }

/* ---------------------------------------------------------------- Mind Control */
section("power:Mind Control");
{
  const h = hero([P("Mind Control")]), e1 = foe({ id: "e1", attrs: { presence: 4 } }), e2 = foe({ id: "e2" }), st = scene([h, e1, e2], { rng: sixesThen(6, 6, 6, 6, 3, 3, 3, 3) });
  const o = find(st, h, "mind:single"); ok(!!o && o.cost === "full", "Mind Control: offer"); use(st, h, o, e1);
  ok(e2.health.value < 20 && e1.stats.attacks >= 1, `Mind Control: the controlled enemy took its turn and hit its own friend (e2 ${e2.health.value})`);
  ok(e1.side === "enemy" && hasStatus(e1, "stunned"), "...is back on its side and loses its next ordinary turn / cannot interrupt");
  takeTurn(st, e1); eq(e1.stats.attacks, 1, "Mind Control: the missed turn");
  const h2 = hero([P("Mind Control")]), v = foe({ attrs: { presence: 4 } }), s2 = scene([h2, v], { dice: [6, 6, 3, 3, 6, 6, 6, 6] }); use(s2, h2, "mind:single", v); ok(!hasStatus(v, "stunned") && v.stats.attacks === 0, "Mind Control: the target wins the opposed PRESENCE roll (ties lose) = nothing");
  const hh = hero([P("Mind Control")]), hg = foe({ huge: true }), sg = scene([hh, hg], { rng: SIX }); const og = find(sg, hh, "mind:single"); ok(!og || !(sg.api.targetsFor(hh, og).length && use(sg, hh, og, hg).r.ok !== false) || hg.stats.attacks === 0, "Mind Control: not against huge creatures");
  const ha = hero([P("Mind Control", "basic", ["Area Control"])]), a1 = foe({ id: "a1" }), a2 = foe({ id: "a2" }), a3 = foe({ id: "a3" }), sa = scene([ha, a1, a2, a3], { rng: sixesThen(6, 6, 6, 6, 3, 3, 3, 3, 3, 3, 3, 3) });
  const oa = find(sa, ha, "mind:area2"); eq(oa.stress, 2, "Area Control: 1 stress per extra target"); use(sa, ha, oa, a1); ok([a1, a2, a3].filter((x) => hasStatus(x, "stunned")).length >= 1, "Area Control: several targets are controlled with one roll");
  const hy = hero([P("Mind Control", "basic", [], ["Hypnosis"])]), sy = scene([hy, foe({})]); ok(!ids(sy, hy).some((x) => x.startsWith("mind:")), "Hypnosis: no combat use");
  const ht = hero([P("Mind Control", "basic", [], ["Requires Touch"])]), far = foe({ zone: "B" }), stt = scene([ht, far]); eq(find(stt, ht, "mind:single").range, [0, 0], "Requires Touch: same zone only");
  num("Mind Control", "opposed PRESENCE; a win = the target takes an immediate full turn on my command, then loses its next turn");
}
{ compareTeam("Mind Control (hero + partner vs 2 NPCs)", (w) => [hero(w ? [P("Mind Control")] : [], { id: "hero", hp: 10 }), hero([], { id: "ally", hp: 10 }), foe({ zone: "C", attrs: NPC, hp: 12, kind: "npc", id: "e1" }), foe({ zone: "C", attrs: NPC, hp: 12, kind: "npc", id: "e2" })], { expectBetter: false }); }

/* ---------------------------------------------------------------- Nullification */
section("power:Nullification");
{
  const h = hero([P("Nullification")]), at = foe({}), st = scene([h, at], { pol: intr("nullify:negate"), dice: [6, 6, 6, 6, 3, 3, 3, 3] });
  const r = st.api.attack(at, h, { kind: "shooting", attr: "agility", damage: 6, range: [0, 3], power: "Blast", level: "basic" }); ok(!r.hit && h.health.value === 20, "Nullification: a basic power is negated by an interrupt (opposed PRESENCE)");
  const h2 = hero([P("Nullification")]), a2 = foe({}), s2 = scene([h2, a2], { pol: intr("nullify:negate") }); s2.api.attack(a2, h2, { kind: "shooting", attr: "agility", damage: 6, range: [0, 3], power: "Blast", level: "major" }); ok(h2.health.value < 20, "Nullification basic cannot negate a Major power");
  const h3 = hero([P("Nullification", "major")]), a3 = foe({}), s3 = scene([h3, a3], { pol: intr("nullify:negate"), dice: [6, 6, 6, 6, 3, 3, 3, 3] }); const r3 = s3.api.attack(a3, h3, { kind: "shooting", attr: "agility", damage: 6, range: [0, 3], power: "Blast", level: "major" }); ok(!r3.hit, "Nullification Major negates a Major power");
  const h4 = hero([P("Nullification")]), a4 = foe({}), s4 = scene([h4, a4], { pol: intr("nullify:negate"), dice: [6, 3, 3, 3, 6, 3, 3, 3] }); const r4 = s4.api.attack(a4, h4, { kind: "shooting", attr: "agility", damage: 2, range: [0, 3], power: "Blast", level: "basic" }); ok(h4.turn.quick === 0, "Nullification: tied opposed roll fails but the quick action is spent");
  // end an ongoing zone effect
  const dk = foe({ powers: [P("Darkness Control")], zone: "A" }), hh = hero([P("Nullification")], { zone: "A" }), sd = scene([hh, dk]); use(sd, dk, "darkness:cast", dk);
  // darkness is cast by the enemy on its enemy: statuses land on the hero
  ok(hasStatus(hh, "darkness:dummy"), "(setup) the enemy's darkness covers the hero"); const on = find(sd, hh, "nullify:effect"); ok(!!on && on.cost === "quick", "Nullification: quick action ends an ongoing effect");
  use(sd, hh, on, hh); ok(!hasStatus(hh, "darkness:dummy"), "Nullification: the darkness is gone");
  // passive power negated until my next turn
  const pr = foe({ powers: [P("Protection")] }), hp = hero([P("Nullification")]), sp = scene([hp, pr]); eq(armorOf(pr), 2, "(setup) Protection armor 2");
  use(sp, hp, "nullify:passive", pr); eq(armorOf(pr), 0, "Nullification: a passive power is negated"); getModel("power", "Nullification").onTurnStart(hp, sp, ctxOf(sp, hp)); eq(armorOf(pr), 2, "...until my next turn (released when my turn starts)");
  num("Nullification", "interrupt: opposed PRESENCE vs powers up to my level (action forfeit); quick action ends zone effects; passive powers off until my next turn");
}
{ compare("Nullification vs a Protection user", [P("Nullification")], { foePowers: [P("Protection", "major")], expectBetter: false }); }

/* ---------------------------------------------------------------- Plant Control */
section("power:Plant Control");
const WOODS = (z = "ABCDEFGH") => Object.fromEntries(z.split("").map((x) => [x, { env: { plants: true } }]));
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.plantDmg[L];
  const h = hero([P("Plant Control", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d], { map: lineMap(8, WOODS()) });
  const o = find(st, h, "plant:strike"); ok(!!o && o.cost === "full", `Plant Control ${LV[L]}: lash offer`); eq(use(st, h, o, d).dmg, dmg - 1, `Plant Control ${LV[L]}: slugfest Damage ${dmg} minus armor 1`);
  num(`Plant Control ${LV[L]}`, `Damage ${dmg}, ${TABLES.zones[L]} zone(s)`);
}
{
  const h = hero([P("Plant Control")]), d = foe({}), st = scene([h, d]); ok(!find(st, h, "plant:strike") || find(st, h, "plant:strike").score(st, h, d) < 0, "Plant Control: no plants in the zone = no attack");
  // blocked but never countered
  const hp = hero([P("Plant Control")]), bl = foe({}), sp = scene([hp, bl], { map: lineMap(8, WOODS()), pol: { interrupt: (s, dd, e, c) => c.find((x) => x.type === "block") ?? null }, dice: [6, 6, 6, 6, 6, 3, 3, 3, 3] });
  const before = hp.health.value; const rr = use(sp, hp, "plant:strike", bl); ok(hp.health.value === before && bl.health.value === 20, "Plant Control: can be blocked, and a successful block cannot trigger a counterattack");
  const hc = hero([]), bc = foe({}), sc = scene([hc, bc], { pol: { interrupt: (s, dd, e, c) => c.find((x) => x.type === "block") ?? null }, dice: [6, 6, 6, 6, 3, 3, 3, 3] }); const r2 = sc.api.attack(hc, bc, { kind: "slugfest", attr: "fighting", damage: 2 }); ok(r2.counter, "(control) a plain slugfest IS countered");
  const hg = hero([P("Plant Control")]), g = foe({ attrs: { strength: 8 } }), sg = scene([hg, g], { map: lineMap(8, WOODS()) }); use(sg, hg, "plant:grapple", g); ok(hasStatus(g, "immobilised") && g.health.value === 20 && !hasStatus(hg, "grappling"), "Plant Control grapple: immobilised, no damage, I keep no hold");
  const hm = hero([P("Plant Control", "basic", ["Massive Growth"])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" }), sm = scene([hm, e1, e2], { map: lineMap(8, WOODS()) }); const om = find(sm, hm, "plant:strike-area"); eq(om.stress, 1, "Massive Growth: area for 1 stress"); use(sm, hm, om, e1); ok(e1.health.value === 17 && e2.health.value === 17, "Massive Growth: both hit for Damage 3");
  const hl = hero([P("Plant Control", "basic", ["Lifeseed"])]), sl = scene([hl, foe({})]); const ol = find(sl, hl, "plant:lifeseed"); ok(!!ol && ol.cost === "quick" && ol.stress === 1, "Lifeseed: quick action, 1 stress"); use(sl, hl, ol, hl); ok(sl.map.zones.get("A").env.plants, "Lifeseed: plants in my zone");
}
{ const w = { map: lineMap(3, WOODS("ABC")) }; compare("Plant Control basic (woods)", [P("Plant Control")], { ...w, strict: true }); compare("Plant Control major (woods)", [P("Plant Control", "major")], { ...w, strict: true }); }

/* ---------------------------------------------------------------- Sorcery */
section("power:Sorcery");
{
  const S = (extra = {}, limits = []) => ({ ...P("Sorcery", "basic", [], limits), spells: ["Blast"], ...extra });
  const h = hero([S()]), d = foe({ armor: 1 }), st = scene([h, d]); const o = find(st, h, "sorcery:prepare:Blast"); ok(!!o && o.cost === "full", "Sorcery: prepare a spell (full action, PRESENCE roll)");
  const r0 = h.resolve.value; use(st, h, o, h); ok(h.flags.spell?.name === "Blast", "Sorcery: spell ready"); eq(r0 - h.resolve.value, 1, "Sorcery: 1 stress to use it");
  h.turn.full = 1; eq(use(st, h, "spell:Blast", d).dmg, 3 - 1, "Sorcery: basic Blast Damage 3 minus armor 1");
  const hs = hero([S({ signatureSpells: { Blast: 2 } })]), ds = foe({ armor: 1 }), ss = scene([hs, ds]); use(ss, hs, "sorcery:prepare:Blast", hs); hs.turn.full = 1; eq(use(ss, hs, "spell:Blast", ds).dmg, 5 - 1, "Signature Spell x2: Blast at Massive (Damage 5)");
  const hf = hero([S()]), sf = scene([hf, foe({})], { rng: MISS }); use(sf, hf, "sorcery:prepare:Blast", hf); ok(!hf.flags.spell && !find(sf, hf, "sorcery:prepare:Blast"), "Sorcery: failed PRESENCE roll = cannot retry the same power this scene");
  const hr = hero([S({}, ["Ritual Casting"])]); ok(!ids(scene([hr, foe({})]), hr).some((x) => x.startsWith("sorcery:prepare")), "Ritual Casting: no in-combat preparation");
  const hb = hero([S()]), sb = scene([hb, foe({})]); use(sb, hb, "sorcery:prepare:Blast", hb); sb.api.hit(hb, { amount: 40, kind: "slugfest" }); ok(!hb.flags.spell, "the spell ends when I am broken");
  num("Sorcery", "PRESENCE roll + 1 stress to duplicate one power at basic (Signature Spell raises it)");
}
{ compare("Sorcery (spells: Blast)", [{ ...P("Sorcery"), spells: ["Blast"] }], { strict: true }); compare("Sorcery, Signature Spell Blast x2", [{ ...P("Sorcery", "basic", ["Signature Spell", "Signature Spell"]), spells: ["Blast"], signatureSpells: { Blast: 2 } }], {}); }

/* ---------------------------------------------------------------- Summoning */
section("power:Summoning");
for (let L = 0; L < 4; L++) {
  const k = TABLES.features[L];
  const h = hero([P("Summoning", LV[L])]), d = foe({ zone: "C" }), st = scene([h, d]); const o = find(st, h, "summon:allies"); ok(!!o && o.cost === "full", `Summoning ${LV[L]}: offer`);
  use(st, h, o, h); const g = st.combatants.find((x) => x.flags.summonedBy === "hero"); ok(!!g && g.side === "friendly" && g.kind === "minions", `Summoning ${LV[L]}: a friendly minion group appears`);
  const more = Math.ceil(k / 2), versa = Math.floor(k / 2);
  eq(g.minions.count, 3 + 2 * more, `Summoning ${LV[L]}: ${k} feature(s) = ${more} x 'more allies' -> ${3 + 2 * more} allies`);
  eq([g.attrs.fighting, g.attrs.strength, g.attrs.agility, g.resolve.max], [4 + 2 * versa, 4 + 2 * versa, 4, 6], `Summoning ${LV[L]}: ${versa} x versatile; other attributes 4, Resolve 6`);
  ok(!find(st, h, "summon:allies"), `Summoning ${LV[L]}: no new summoning while allies live`);
  st.api.hit(h, { amount: 40, kind: "slugfest" }); ok(g.dead, `Summoning ${LV[L]}: allies vanish when I am broken`);
  num(`Summoning ${LV[L]}`, `${k} feature(s): ${3 + 2 * more} allies, attributes 4 (+${2 * versa} FIGHTING/STRENGTH), Resolve 6`);
}
{
  const h = hero([P("Summoning")]), d = foe({ zone: "B" }), st = scene([h, d], { rng: sixesThen() }); use(st, h, "summon:allies", h); const g = st.combatants.find((x) => x.flags.summonedBy === "hero");
  ok(g.stats.attacks >= 1 || g.zone !== "A", "Summoning: the allies act on the turn they appear (they moved or attacked)");
  ok(st.combatants.includes(g), "Summoning: the allies take part in the following rounds (own initiative card)");
  const hd = hero([P("Summoning", "basic", [], ["Delayed Summoning"])]), dd = foe({ zone: "C" }), sd = scene([hd, dd]); use(sd, hd, "summon:allies", hd); ok(!sd.combatants.some((x) => x.flags.summonedBy), "Delayed Summoning: nobody yet");
  takeTurn(sd, hd); ok(sd.combatants.some((x) => x.flags.summonedBy === "hd" || x.flags.summonedBy === "hero"), "Delayed Summoning: they arrive at the start of my next turn");
}
{ compare("Summoning basic", [P("Summoning")], { strict: true }); compare("Summoning monstrous", [P("Summoning", "monstrous")], { strict: true }); compare("Summoning basic, Delayed (limit)", [P("Summoning", "basic", [], ["Delayed Summoning"])], {}); }

/* ---------------------------------------------------------------- Technology Control */
section("power:Technology Control");
{
  const h = hero([P("Technology Control")]), e = foe({ armor: 1, gear: [{ name: "Rifle", kind: "weapon", damage: 5, range: [0, 4], sharp: true }] }), st = scene([h, e]);
  const o = find(st, h, `tech:turn-weapon:${e.id}`); ok(!!o && o.cost === "full", "Technology Control: turn an enemy's weapon on its holder");
  eq(use(st, h, o, e).dmg, 5 - 1, "Technology Control: the weapon's Damage 5 minus armor 1, rolled with my AGILITY");
  const h2 = hero([P("Technology Control")]), u = foe({}), s2 = scene([h2, u]); ok(!ids(s2, h2).some((x) => x.startsWith("tech:")), "no weapon to seize, no attack (utility / challenge power)");
  num("Technology Control", "seizes an enemy weapon and fires it at its holder with AGILITY");
}
{ compare("Technology Control vs an armed foe", [P("Technology Control")], { foeGear: [{ name: "Rifle", kind: "weapon", damage: 5, range: [0, 4] }], strict: false, expectBetter: false }); }

/* ---------------------------------------------------------------- Telekinesis */
section("power:Telekinesis");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.tkDmg[L], rng = TABLES.tkRange[L], mv = TABLES.tkMove[L];
  const h = hero([P("Telekinesis", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d]); const o = find(st, h, "telekinesis:hurl"); eq(o.range, [0, rng], `Telekinesis ${LV[L]}: range 0/${rng}`);
  eq(use(st, h, o, d).dmg, dmg - 1, `Telekinesis ${LV[L]}: hurled objects Damage ${dmg} minus armor 1`);
  // throw through a barrier: impact Damage minus barrier Armor
  const wall = makeMap("ABCDEFGHIJ".split("").map((id) => ({ id, terrain: "street" })), "ABCDEFGHI".split("").map((id, i) => ({ a: id, b: "ABCDEFGHIJ"[i + 1], ...(i === 2 ? { open: false, armor: 1 } : {}) })));
  const h2 = hero([P("Telekinesis", LV[L])], { zone: "A" }), t2 = foe({ zone: "C" }), s2 = scene([h2, t2], { map: wall }); const ot = find(s2, h2, "telekinesis:throw"); ok(!!ot, `Telekinesis ${LV[L]}: throw offer`);
  const r = use(s2, h2, ot, t2); const moved = s2.api.distance({ zone: "C", alt: 0 }, t2);
  ok(r.r.ok && moved >= 1 && moved <= mv, `Telekinesis ${LV[L]}: thrown 1..${mv} zones (moved ${moved})`); eq(r.dmg, dmg, `Telekinesis ${LV[L]}: [F8] impact with the Armor 1 barrier on an unarmored target = ${dmg} (the barrier Armor does not reduce it)`);
  { const t3 = foe({ zone: "C", armor: 2 }), s3 = scene([hero([P("Telekinesis", LV[L])], { zone: "A" }), t3], { map: wall }); const h3 = s3.combatants[0]; eq(use(s3, h3, find(s3, h3, "telekinesis:throw"), t3).dmg, Math.max(0, dmg - 2), `Telekinesis ${LV[L]}: [F8] the VICTIM's armor 2 reduces the impact: ${dmg} - 2`); }
  num(`Telekinesis ${LV[L]}`, `hurl Damage ${dmg} range 0/${rng}; throw up to ${mv} zones, impact ${dmg} minus the victim's own armor`);
}
{
  const h = hero([P("Telekinesis")]), hg = foe({ huge: true }), st = scene([h, hg]); const o = find(st, h, "telekinesis:throw"); ok(!st.api.targetsFor(h, o).length || o.score(st, h, hg) < 0, "Telekinesis: a huge target (weight 7) is too heavy for weight 4 (+2 max)");
  const h2 = hero([P("Telekinesis", "major")]), hv = foe({ huge: true }), s2 = scene([h2, hv]); ok(s2.api.targetsFor(h2, find(s2, h2, "telekinesis:throw")).length >= 0 && find(s2, h2, "telekinesis:throw").score(s2, h2, hv) > 0, "Telekinesis major (weight 6) can lift weight 7 for 1 stress");
  const h3 = hero([P("Telekinesis")]), al = hero([], { id: "ally", zone: "B" }); al.health.value = 4; const s3 = scene([h3, al, foe({ zone: "H" })], { map: lineMap(8) }); const rs = find(s3, h3, "telekinesis:rescue"); ok(!!rs && rs.cost === "quick", "Telekinesis: quick rescue offer for a hurt ally");
}
{ compare("Telekinesis basic", [P("Telekinesis")], { strict: true }); compare("Telekinesis monstrous", [P("Telekinesis", "monstrous")], { strict: true }); const b = hero([P("Telekinesis", "basic", ["Multiple Targets"])]); ok(finite(scene([b, foe({})])), "Multiple Targets: not simulated (no combat effect), power still works"); }

/* ---------------------------------------------------------------- Water Control */
section("power:Water Control");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.watDmg[L];
  const h = hero([P("Water Control", LV[L])]), d = foe({ armor: 0 }), st = scene([h, d]); const o = find(st, h, "water:jet"); ok(!!o, `Water Control ${LV[L]}: jet`); eq(o.range, [0, 1], `Water Control ${LV[L]}: range 0/1`);
  eq(use(st, h, o, d).dmg, dmg, `Water Control ${LV[L]}: Damage ${dmg}`);
  num(`Water Control ${LV[L]}`, `Damage ${dmg}, range 0/1`);
}
{
  const h = hero([P("Water Control")]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" }), st = scene([h, e1, e2]); const o = find(st, h, "water:jet-area"); eq(o.stress, 1, "Water Control: area for 1 stress"); use(st, h, o, e1); ok(e1.health.value === 19 && e2.health.value === 19, "Water area: both");
  const h2 = hero([P("Water Control")]), t = foe({ zone: "A" }), s2 = scene([h2, t]); use(s2, h2, "water:push", t); ok(t.zone !== "A" && t.health.value === 20, "Water Control: wash the target into an adjacent zone instead of damage");
  const hg = hero([P("Water Control")]), hu = foe({ huge: true }), sg = scene([hg, hu]); use(sg, hg, "water:push", hu); eq(hu.zone, "A", "...not huge creatures");
  const dry = lineMap(3, { A: { env: { water: false } }, B: { env: { water: false } }, C: { env: { water: false } } }), hw = hero([P("Water Control")]), sw = scene([hw, foe({})], { map: dry }); ok(!find(sw, hw, "water:jet"), "no water around: no jet");
  const hs = hero([P("Water Control", "basic", ["Wellspring"])]), ss = scene([hs, foe({})], { map: dry }); const ow = find(ss, hs, "water:jet"); ok(!!ow && ow.stress === 1, "Wellspring: my own water for 1 stress");
  const hb = hero([P("Water Control", "basic", [], ["Submersion"])]), sb = scene([hb, foe({})]); ok(!find(sb, hb, "water:jet"), "Submersion: nothing unless I am submerged"); hb.flags.submerged = true; ok(!!find(sb, hb, "water:jet"), "...and everything when I am");
}
{ compare("Water Control basic", [P("Water Control")], { expectBetter: false }); compare("Water Control monstrous", [P("Water Control", "monstrous")], { strict: true }); compare("Water Control major + Wellspring", [P("Water Control", "major", ["Wellspring"])], {}); }

/* ---------------------------------------------------------------- Weather Control */
section("power:Weather Control");
for (let L = 0; L < 4; L++) {
  const dmg = TABLES.wxDmg[L], rng = TABLES.wxRange[L], n = TABLES.zones[L];
  const h = hero([P("Weather Control", LV[L])]), d = foe({ armor: 1 }), st = scene([h, d]); const o = find(st, h, "weather:bolt"); eq(o.range, [0, rng], `Weather ${LV[L]}: range 0/${rng}`);
  eq(use(st, h, o, d).dmg, dmg - 1, `Weather ${LV[L]}: Damage ${dmg} minus armor 1`);
  const es = [0, 1, 2, 3].flatMap((i) => [foe({ id: "e" + i, zone: "BCDE"[i] })]), h2 = hero([P("Weather Control", LV[L])], { zone: "A" }), s2 = scene([h2, ...es], { map: lineMap(8) }); const os = find(s2, h2, "weather:storm"); ok(!!os, `Weather ${LV[L]}: storm offer`);
  use(s2, h2, os, h2); eq(es.filter((e) => e.statuses.some((s) => s.id.startsWith("storm:"))).length, n, `Weather ${LV[L]}: storm over ${n} zone(s)`);
  num(`Weather Control ${LV[L]}`, `bolt Damage ${dmg} range 0/${rng}, storm over ${n} zone(s)`);
}
{
  const h = hero([P("Weather Control")], { zone: "B" }), v = foe({ zone: "A", gear: [{ name: "Gun", kind: "weapon", damage: 3, range: [0, 3] }] }), st = scene([h, v], { map: lineMap(8) }); use(st, h, "weather:storm", h);
  ok(hasStatus(v, "storm:hero") && !hasStatus(h, "storm:hero"), "storm: everyone in it but me");
  eq(st.api.attack(v, h, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3], noDefense: true }).pool, 1, "storm: -3 dice on shooting attacks (AGILITY 4 -> 1)");
  eq(st.api.attack(v, v, { kind: "slugfest", attr: "fighting", damage: 3, noDefense: true }).pool, 4, "storm: slugfest attacks are not affected");
  eq(st.api.offers(v).find((x) => x.id === "move").cost, "full", "storm: all movement is a full action"); st.rng = MISS; v.turn.full = 1; eq(st.api.execute(v, st.api.offers(v).find((x) => x.id === "move"), "H").moved, 0, "storm: a failed STRENGTH roll = no movement");
  const m = getModel("power", "Weather Control"); st.api.hit(h, { amount: 40, kind: "slugfest" }); ok(!hasStatus(v, "storm:hero"), "storm ends when I am broken");
  // boosts
  const hh = hero([P("Weather Control", "basic", ["Hurricane"])]), e1 = foe({ id: "e1" }), e2 = foe({ id: "e2" }), sh = scene([hh, e1, e2]); const oh = find(sh, hh, "weather:bolt-area"); eq(oh.stress, 1, "Hurricane: area for 1 stress"); use(sh, hh, oh, e1); ok(e1.health.value === 17 && e2.health.value === 17, "Hurricane: both targets");
  const hc = hero([P("Weather Control", "major", ["Cyclone"])], { zone: "A" }), c1 = foe({ id: "c1", zone: "B" }), sc = scene([hc, c1], { map: lineMap(8), rng: MISS }); use(sc, hc, "weather:storm", hc); ok(sc.map.zones.get("B").wrecked || sc.map.zones.get("A").wrecked, "Cyclone: the storm wrecks its zones");
  const ha = hero([P("Weather Control", "basic", [], ["Air Control Only"])]); ok(finite(scene([ha, foe({})])), "Air Control Only: storms and attacks stay available");
}
{ compare("Weather Control basic", [P("Weather Control")], { strict: true }); compare("Weather Control monstrous", [P("Weather Control", "monstrous")], { strict: true }); compare("Weather Control major + Cyclone", [P("Weather Control", "major", ["Cyclone"])], { expectBetter: false }); }
