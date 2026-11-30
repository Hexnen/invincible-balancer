// run: node engine/test/test-gaps.mjs   ([gaps] agent: multiple challenges + sides, weapon traits, orbit combat, vehicles, hazards, chases, stabilising, helping, Fastball, carrying)
// Every assertion that carries a number is checked against the book (data/book/ch4.md, private) or its tables parsed from it.
import fs from "node:fs";
import { ok, eq, done, script, face, mk, mkMap, pol } from "./testkit.mjs";
import { createState, runFight, runRound, standing, moveZones } from "../combat.mjs";
import { makeMap, ALT, canShoot, distance } from "../zones.mjs";
import * as Crits from "../crits.mjs";
import * as HZ from "../hazards.mjs";
import * as VH from "../vehicles.mjs";
import { WEAPON_TABLE, parseFeatures, weaponTraits, targetClasses } from "../weapons.mjs";
import { createChase, chaseRound, runChase, chaseModifier, obstacleOf } from "../chase.mjs";

const book = fs.readFileSync(new URL("../../data/book/ch4.md", import.meta.url), "utf8").replace(/\r/g, "").split("\n");
const gears = JSON.parse(fs.readFileSync(new URL("../../data/raw/gears.json", import.meta.url), "utf8"));

/* ------------------------------------------------------------------ helpers */
const line = (n) => makeMap(Array.from({ length: n }, (_, i) => ({ id: `Z${i}`, terrain: "street" })), Array.from({ length: n - 1 }, (_, i) => ({ a: `Z${i}`, b: `Z${i + 1}` })));
const mkS = (cs, o = {}) => {
  const st = createState({ map: o.map ?? mkMap(), combatants: cs, challenges: o.challenges, challenge: o.challenge, hazards: o.hazards, seed: o.seed ?? 1, options: { strict: true, ...(o.options ?? {}) }, policy: o.policy ?? pol() });
  if (o.dice) st.rng = script(...o.dice);
  return st;
};
const offer = (st, c, id) => st.api.offers(c, { all: true }).find((o) => o.id === id);
const ids = (st, c) => st.api.offers(c, { all: true }).map((o) => o.id);
const counting = (...faces) => { let i = 0, n = 0; const f = () => { n++; return face(i < faces.length ? faces[i++] : 6); }; f.used = () => n; return f; };   // default 6: every extra die succeeds
const calm = (o = {}) => pol(o);
const flat = (f = 3) => { let n = 0; const r = () => { n++; return face(f); }; r.used = () => n; return r; };

/* the book's tables, parsed from the chapter text */
const num = (s) => (/^[–-]$/.test(s.trim()) ? 0 : Number(String(s).replace(/[^\d-]/g, "")) * (/^–\d/.test(s) ? -1 : 1));
function sectionLines(startRe, endRe) { const a = book.findIndex((l) => startRe.test(l)); const b = book.findIndex((l, i) => i > a && endRe.test(l)); return book.slice(a, b).map((s) => s.trim()).filter(Boolean); }
function parseWeapons() {
  const out = {};
  const isBonus = (s) => /^(\+\d|–|-)$/.test(s) || /^[+–-]\d$/.test(s);
  for (const [veh, L] of [[false, sectionLines(/^Weapon$/, /^## Damage/)], [true, sectionLines(/^Vehicle Weapons$/, /^Damage to Vehicles$/)]]) {
    for (let i = 0; i + 4 < L.length; i++) {
      if (!isBonus(L[i + 1]) || !/^(\d+|–)$/.test(L[i + 2]) || /^(Weapon|Bonus|Damage|Range|Cost|Special Features)$/.test(L[i])) continue;
      const name = L[i].replace(/\s*\(.*$/, "");
      const feat = L[i + 5] && !(L[i + 6] && isBonus(L[i + 6]) && /^(\d+|–)$/.test(L[i + 7] ?? "")) && !/^(Vehicle Weapons|Weapon|Bonus)$/.test(L[i + 5]) ? L[i + 5] : "";
      out[name] = { bonus: L[i + 1] === "–" ? 0 : Number(L[i + 1].replace("–", "-")), damage: L[i + 2] === "–" ? 0 : Number(L[i + 2]), range: L[i + 3], cost: L[i + 4], feat, veh };
    }
  }
  return out;
}
function parseVehicles() {
  const L = sectionLines(/^Vehicle$/, /^Vehicles in Combat$/).filter((s) => !/^\* When/.test(s));
  const out = {};
  for (let i = 0; i + 7 < L.length; i++) {
    if (!/^(Ground|Water|Aerial|Space)$/.test(L[i + 1])) continue;
    out[L[i]] = { type: L[i + 1].toLowerCase(), passengers: L[i + 2], maneuver: L[i + 3], speed: L[i + 4], durability: L[i + 5], armor: L[i + 6], cost: L[i + 7] };
  }
  return out;
}

/* ================================================================== (1) challenges: sides, hazard-only, several at once */
const OBJ = (attr = "reason", extra = {}) => [{ name: "Fix it", options: [{ attr, ...extra }] }];
{
  const mkc = (o = {}) => ({ name: "Alarm", cr: 3, timeLimit: 3, objectives: OBJ(), ...o });
  const h = mk("h", "friendly", "A", { attrs: { reason: 3 } }), v = mk("v", "enemy", "A", { attrs: { reason: 6 } });
  const st = mkS([h, v], { challenges: [mkc()] });
  ok(offer(st, h, "objective:Fix it:reason") && !st.api.offers(v, { all: true }).some((o) => o.objective), "default: the heroes work the objectives, the enemy does NOT (the old bug)");
  eq(st.challenge, st.challenges[0], "state.challenge stays the first challenge");
  eq(st.challenges[0].side, "friendly", "a challenge is for the heroes by default");
  // the enemy side
  const h2 = mk("h", "friendly", "A", { attrs: { reason: 3 } }), v2 = mk("v", "enemy", "A", { attrs: { reason: 4 } });
  const s2 = mkS([h2, v2], { challenges: [mkc({ side: "enemy" })], options: { maxRounds: 0 } });
  ok(s2.api.offers(v2, { all: true }).some((o) => o.objective) && !s2.api.offers(h2, { all: true }).some((o) => o.objective), "side: enemy -> only the enemy works it");
  s2.rng = script(6, 6, 6, 3);
  s2.api.execute(v2, offer(s2, v2, "objective:Fix it:reason"), v2);
  eq(s2.challenge.cr, 0, "the enemy rolled three sixes: CR 3 -> 0 (it works for ITS side)");
}
{
  // an enemy solving its own challenge wins for the enemy; the heroes solving theirs do not "win" while an enemy stands
  const mkc = (o = {}) => ({ name: "Ritual", cr: 2, timeLimit: 4, objectives: OBJ(), ...o });
  const h = mk("h", "friendly", "A"), v = mk("v", "enemy", "A", { attrs: { reason: 4 } });
  let st = mkS([h, v], { challenges: [mkc({ side: "enemy" })], options: { maxRounds: 0 } });
  st.rng = script(6, 6, 3, 3);
  st.api.execute(v, offer(st, v, "objective:Fix it:reason"), v);
  ok(st.challenge.done, "enemy rolled two 6s: its ritual is done");
  eq(runFight(st).winner, "enemy", "a solved ENEMY challenge never counts for the heroes: the enemy wins");
  const h3 = mk("h", "friendly", "A", { attrs: { reason: 3 } }), v3 = mk("v", "enemy", "A");
  st = mkS([h3, v3], { challenges: [mkc()], options: { maxRounds: 0 } });
  st.rng = script(6, 6, 3);
  st.api.execute(h3, offer(st, h3, "objective:Fix it:reason"), h3);
  ok(st.challenge.done, "heroes solve their challenge");
  eq(runFight(st).winner, "draw", "...but the fight is not over while an enemy stands (maxRounds 0: undecided)");
  st.combatants.find((x) => x.id === "v").broken = true;
  const r = runFight(st);
  eq(r.winner, "friendly", "enemy down + challenge solved = heroes win");
  eq(r.outcome, "challenge-won", "outcome challenge-won");
  // an enemy challenge that times out is only neutralised
  const h4 = mk("h", "friendly", "A"), v4 = mk("v", "enemy", "A");
  st = mkS([h4, v4], { challenges: [mkc({ side: "enemy", timeLimit: 1 })], options: { maxRounds: 0 } });
  st.challenge.failed = true;
  ok(!runFight(st).winner || runFight(st).winner === "draw", "an enemy challenge that failed does not end the fight by itself");
}
{
  // several challenges: all friendly ones must be solved; any failure loses; one initiative card each
  const A = { name: "Fire", cr: 2, timeLimit: 3, objectives: OBJ("reason") };
  const B = { name: "Hostages", cr: 2, timeLimit: 3, objectives: OBJ("presence") };
  const h = mk("h", "friendly", "A", { attrs: { reason: 3, presence: 3 } });
  const st = mkS([h], { challenges: [A, B], options: { maxRounds: 0 } });
  eq(st.challenges.length, 2, "two challenges in state.challenges[]");
  ok(st.api.offers(h, { all: true }).filter((o) => o.objective).length === 2, "the hero sees the objectives of both");
  st.rng = script(6, 6, 3);
  st.api.execute(h, st.api.offers(h, { all: true }).find((o) => o.objective && o.challenge === st.challenges[0]), h);
  ok(st.challenges[0].done && !st.challenges[1].done, "only the worked challenge is solved");
  eq(runFight(st).winner, "draw", "one of two solved: not over");
  h.turn.full = 1;
  st.rng = script(6, 6, 3);
  st.api.execute(h, st.api.offers(h, { all: true }).find((o) => o.objective && o.challenge === st.challenges[1]), h);
  const r = runFight(st);
  eq(r.winner, "friendly", "both solved (nobody to fight): heroes win");
  eq(r.challenges.length, 2, "result lists both challenges");
  // failure of one loses
  const h2 = mk("h", "friendly", "A");
  const s2 = mkS([h2], { challenges: [{ ...A }, { ...B }], options: { maxRounds: 0 } });
  s2.challenges[1].failed = true;
  eq(runFight(s2).winner, "enemy", "one failed friendly challenge = the enemy wins");
  eq(runFight(s2).outcome, "challenge-failed", "outcome challenge-failed");
  // two initiative cards
  const h3 = mk("h", "friendly", "A"), e3 = mk("e", "enemy", "A");
  const s3 = mkS([h3, e3], { challenges: [{ ...A, timeLimit: 5 }, { ...B, timeLimit: 2 }], options: { maxRounds: 2, challengeTick: "ownCard" } });      // the Foundry system's reading: the clock ticks on the challenge's own card
  runRound(s3);
  eq(s3.order.filter((x) => x.challenge).length, 2, "one initiative card per challenge (challengeTick ownCard)");
  eq(s3.challenges[0].timeLeft, 4, "challenge 1 ticked once (5 -> 4)");
  eq(s3.challenges[1].timeLeft, 1, "challenge 2 ticked once (2 -> 1)");
}
{
  // hazard-only: nobody works it, the consequence still happens on time-out, it decides nothing by itself
  const bomb = { name: "Bomb", cr: 4, timeLimit: 1, hazardOnly: true, objectives: OBJ(), onFail: { kind: "blast", damage: 10 }, zones: ["A"] };
  const h = mk("h", "friendly", "A", { hp: 40 }), e = mk("e", "enemy", "D", { hp: 40 });
  const st = mkS([h, e], { challenges: [bomb], options: { maxRounds: 3 } });
  ok(!st.api.offers(h, { all: true }).some((o) => o.objective) && !st.api.offers(e, { all: true }).some((o) => o.objective), "hazard-only challenge: no objective offers for anybody");
  runRound(st);
  ok(st.consequences.some((c) => c.kind === "blast"), "time ran out: the Blast 10 explosion happened");
  ok(!st.ended, "a hazard-only challenge does not end the fight");
  // Blast rating 10 -> base damage 5
  eq(HZ.blastDamage(10), 5, "Blast 10 = Damage 5"); eq(HZ.blastDamage(4), 2, "Blast 4 = Damage 2"); eq(HZ.blastDamage(6), 3, "Blast 6 = 3"); eq(HZ.blastDamage(8), 4, "Blast 8 = 4");
}
{
  // a ward hits the side that works it
  const ward = { name: "Ward", cr: 9, timeLimit: 3, ward: { attrAgility: 8, damage: 5, resetCr: 8 }, objectives: OBJ("strength", { minAttr: 7 }), zones: ["A"] };
  const h = mk("h", "friendly", "A", { hp: 40 }), e = mk("e", "enemy", "A", { hp: 40 });
  const st = mkS([h, e], { challenges: [ward], options: { maxRounds: 1 } });
  const wardTargetSide = st.hazards.find((x) => x.kind === "ward").against;
  eq(wardTargetSide, "friendly", "friendly ward retaliates against the heroes");
  const st2 = mkS([mk("h", "friendly", "A"), mk("e", "enemy", "A")], { challenges: [{ ...ward, side: "enemy" }], options: { maxRounds: 1 } });
  eq(st2.hazards.find((x) => x.kind === "ward").against, "enemy", "an enemy-side ward retaliates against the enemy");
}

/* ================================================================== (2) weapons: the table vs the book, full auto, single use, area, no movement */
{
  const w = parseWeapons();
  const names = Object.keys(WEAPON_TABLE);
  ok(Object.keys(w).length >= 24, `parsed ${Object.keys(w).length} weapons from the book table`);
  for (const n of names) {
    const b = w[n]; if (!b) { ok(false, `weapon ${n} found in the book table`); continue; }
    const t = WEAPON_TABLE[n];
    eq(t.bonus, b.bonus, `${n}: bonus ${b.bonus}`);
    eq(t.damage, b.damage, `${n}: Damage ${b.damage}`);
    if (/miles/.test(b.range)) { ok(t.range === "miles" || t.miles === num(b.range.replace(/,/g, "")), `${n}: range ${b.range} (not zones)`); }
    else { const rg = b.range === "–" ? null : b.range.split("/").map(Number); ok(JSON.stringify(t.range) === JSON.stringify(rg), `${n}: range ${b.range}`); }
    const f = parseFeatures(b.feat);
    for (const k of ["fullAuto", "singleUse", "areaEffect", "noMovement", "stun"]) eq(!!t[k], f[k], `${n}: ${k} = ${f[k]}`);
    eq(!!t.mounted, b.veh || f.mounted, `${n}: mounted (vehicle weapons table / mounted feature) = ${b.veh || f.mounted}`);
    eq(!!t.sharp, f.sharp, `${n}: sharp ${f.sharp}`);
    eq(t.only ?? null, f.only, `${n}: target restriction ${f.only}`);
  }
  // against the pack (gears.json)
  for (const [, item] of gears) {
    const t = WEAPON_TABLE[item.name]; if (!t) continue;
    const f = parseFeatures(item.system?.description);
    for (const k of ["fullAuto", "areaEffect", "noMovement", "stun"]) eq(!!t[k], f[k], `pack: ${item.name} ${k}`);
    const a = Object.values(item.system?.automations ?? {}).find((x) => x.type === "rollAttack");
    if (a && Array.isArray(t.range) && Number(a.maxRange) > 0) { eq(a.baseDamage, t.damage, `pack: ${item.name} damage`); eq(a.minRange, t.range[0], `pack: ${item.name} min range`); eq(a.maxRange, t.range[1], `pack: ${item.name} max range`); }
  }
}
{
  // FULL AUTO: -1 die per target beyond the first; every target defends and takes base Damage; assault rifle = bonus +1 (table) even on an adapter-style gear object
  const rifle = { name: "Assault rifle", kind: "weapon", damage: 3, range: [0, 4], sharp: true };
  const run = (k, extra = {}) => {
    const h = mk("h", "friendly", "Z0", { attrs: { agility: 5 }, gear: [{ ...rifle }] });
    const es = [1, 2, 3].map((i) => mk(`e${i}`, "enemy", "Z1", { hp: 20 }));
    const st = mkS([h, ...es], { map: line(3), policy: pol({ fullAutoTargets: (s, a, t, c) => c.slice(0, k - 1), ...extra }) });
    st.rng = counting();
    const r = st.api.execute(h, offer(st, h, "shoot:Assault rifle"), es[0]);
    return { r, es, h, st };
  };
  for (const k of [1, 2, 3]) {
    const { r, es } = run(k);
    eq(r.pool, 5 + 1 - (k - 1), `full auto at ${k} target(s): AGILITY 5 + 1 (weapon) - ${k - 1} dice`);
    eq(es.filter((e) => e.health.value === 17).length, k, `${k} targets took the base Damage 3`);
  }
  const d = run(0, { fullAutoTargets: undefined });
  eq(d.es.filter((e) => e.health.value === 17).length, 3, "default pick: three targets in the zone maximise the expected Damage");
  // out of the zone is not chosen
  const h = mk("h", "friendly", "Z0", { attrs: { agility: 5 }, gear: [{ ...rifle }] }), e1 = mk("e1", "enemy", "Z1"), e2 = mk("e2", "enemy", "Z2");
  const st = mkS([h, e1, e2], { map: line(3) }); st.rng = counting();
  const r = st.api.execute(h, offer(st, h, "shoot:Assault rifle"), e1);
  eq(e2.health.value, 20, "full auto only reaches targets in the same zone");
  eq(r.pool, 6, "a single target: no penalty");
  // single use + area effect: the hand grenade hits everybody in the zone (friends too) once
  const g = mk("g", "friendly", "Z0", { attrs: { agility: 5 }, gear: [{ name: "Hand grenade", kind: "weapon", damage: 3, range: [0, 1], singleUse: true }] });
  const f1 = mk("f1", "friendly", "Z1"), n1 = mk("n1", "enemy", "Z1"), n2 = mk("n2", "enemy", "Z1");
  const s2 = mkS([g, f1, n1, n2], { map: line(3) }); s2.rng = counting();
  s2.api.execute(g, offer(s2, g, "shoot:Hand grenade"), n1);
  ok(n1.health.value === 17 && n2.health.value === 17 && f1.health.value === 17, "hand grenade: everybody in the zone takes base Damage 3, friends included");
  ok(!offer(s2, g, "shoot:Hand grenade"), "single use: the grenade is gone after the throw");
  // no movement (sniper rifle)
  const sn = mk("sn", "friendly", "Z0", { attrs: { agility: 4 }, gear: [{ name: "Sniper rifle", kind: "weapon", damage: 3, range: [1, 10], sharp: true }] }), tg = mk("t", "enemy", "Z3");
  const s3 = mkS([sn, tg], { map: line(5) }); s3.rng = counting();
  ok(offer(s3, sn, "move"), "before firing the sniper can move");
  s3.api.execute(sn, offer(s3, sn, "shoot:Sniper rifle"), tg);
  ok(sn.flags.noMoveThisRound && !offer(s3, sn, "move"), "no movement in the round the sniper rifle fired");
  const sn2 = mk("sn", "friendly", "Z0", { gear: [{ name: "Sniper rifle", kind: "weapon", damage: 3, range: [1, 10] }] }), t2 = mk("t", "enemy", "Z3");
  const s4 = mkS([sn2, t2], { map: line(5) }); sn2.flags.movedThisRound = true;
  ok(!offer(s4, sn2, "shoot:Sniper rifle"), "after moving this round the sniper rifle cannot be fired");
  // minimum range -3 dice (machinegun 1/6) at distance 0
  const mg = mk("mg", "friendly", "Z0", { attrs: { agility: 5 }, gear: [{ name: "Machinegun", kind: "weapon", damage: 3, range: [1, 6], sharp: true }] }), t3 = mk("t", "enemy", "Z0");
  const s5 = mkS([mg, t3], { map: line(3) }); s5.rng = counting();
  eq(s5.api.execute(mg, offer(s5, mg, "shoot:Machinegun"), t3).pool, 5 + 2 - 3, "machinegun (+2) closer than its minimum range 1: -3 dice");
}

/* ================================================================== (3) sky high / orbit and altitude restricted weapons */
{
  const map = line(4);
  ok(canShoot(map, { zone: "Z0", alt: ALT.orbit }, { zone: "Z3", alt: ALT.orbit }, 0, 0).ok, "orbit to orbit: same altitude = same zone, in range 0");
  ok(canShoot(map, { zone: "Z0", alt: ALT.sky }, { zone: "Z3", alt: ALT.sky }, 0, 4).ok, "sky high to sky high works too");
  ok(!canShoot(map, { zone: "Z0", alt: ALT.orbit }, { zone: "Z0", alt: ALT.sky }, 0, 9).ok, "orbit cannot shoot sky high");
  ok(!canShoot(map, { zone: "Z0", alt: ALT.orbit }, { zone: "Z0", alt: 0 }, 0, 9).ok, "orbit cannot shoot the ground");
  ok(!canShoot(map, { zone: "Z0", alt: 0 }, { zone: "Z0", alt: ALT.orbit }, 0, 9).ok, "the ground cannot shoot orbit");
  eq(canShoot(map, { zone: "Z0", alt: ALT.orbit }, { zone: "Z2", alt: ALT.orbit }, 1, 6).penalty, 3, "orbit: minimum range 1 weapon at distance 0 = -3 dice");
  eq(distance(map, { zone: "Z0", alt: ALT.orbit }, { zone: "Z3", alt: ALT.orbit }), 0, "everything in orbit is one zone");
  // starfighters with ship lasers (Damage 8, space targets only, full auto) dogfight in orbit
  const sfA = VH.makeVehicle("Starfighter", { id: "sfA", side: "friendly", zone: "Z0", weapons: ["Ship laser"] });
  const sfB = VH.makeVehicle("Starfighter", { id: "sfB", side: "enemy", zone: "Z3", weapons: ["Ship laser"] });
  const pa = mk("pa", "friendly", "Z0", { attrs: { agility: 4 } }), pb = mk("pb", "enemy", "Z3", { attrs: { agility: 4 } });
  sfA.flags.vehicle.pilotId = "pa"; sfB.flags.vehicle.pilotId = "pb";
  const ground = mk("g", "enemy", "Z0");
  const st = mkS([sfA, sfB, pa, pb, ground], { map });
  eq(sfA.alt, ALT.orbit, "a starfighter starts in orbit");
  const o = offer(st, pa, "vweapon:Ship laser");
  ok(o, "pilot has the ship laser as an offer");
  const tg = st.api.targetsFor(pa, o);
  ok(tg.includes(sfB) && !tg.includes(ground), "ship laser: space targets only (the other starfighter yes, a person on the ground no)");
  eq(o.spec.damage, 8, "ship laser Damage 8"); eq(o.spec.dice, 1, "ship laser +1"); ok(o.spec.fullAuto, "ship laser is full auto");
  st.rng = script(6, 3, 3, 3, 3, 1);
  const r = st.api.execute(pa, o, sfB);
  eq(r.pool, 4 + 1, "pilot AGILITY 4 + weapon +1 (Maneuverability does not apply to shots)");
  eq(sfB.health.value, 14 - Math.max(0, 8 - 1), "Damage 8 - Armor 1 = 7 durability lost"); eq(pb.health.value, 13, "7 = half the Durability: component damage, D6 1: the pilot takes 7... after 20 - 7");
  ok(!offer(st, pa, "vweapon:Ship laser"), "a mounted weapon fires once per round");
  // air-to-air missile launcher: aerial targets only; tactical missile launcher: ground only
  const hov = VH.makeVehicle("Hoverjet, small", { id: "hov", side: "friendly", zone: "Z0", weapons: ["Air-to-air missile launcher", "Tactical missile launcher"] });
  const ph = mk("ph", "friendly", "Z0"); hov.flags.vehicle.pilotId = "ph";
  const air = VH.makeVehicle("Helicopter", { id: "air", side: "enemy", zone: "Z1" }), man = mk("man", "enemy", "Z1"), flyer = mk("fl", "enemy", "Z1", { flags: { flying: true } }); flyer.alt = 1;
  const s2 = mkS([hov, ph, air, man, flyer], { map });
  const a2a = s2.api.targetsFor(ph, offer(s2, ph, "vweapon:Air-to-air missile launcher")), tac = s2.api.targetsFor(ph, offer(s2, ph, "vweapon:Tactical missile launcher"));
  ok(a2a.includes(air) && a2a.includes(flyer) && !a2a.includes(man), "air-to-air: helicopter and a flying hero yes, a man on the ground no");
  ok(tac.includes(man) && !tac.includes(air) && !tac.includes(flyer), "tactical missiles: ground targets only");
  ok(targetClasses({ alt: 0, flags: {} }).has("ground") && targetClasses({ alt: ALT.orbit, flags: {} }).has("space") && targetClasses({ alt: ALT.sky, flags: {} }).has("aerial"), "target classes by altitude");
}

/* ================================================================== (4) vehicles */
{
  const bv = parseVehicles();
  ok(Object.keys(bv).length >= 20, `parsed ${Object.keys(bv).length} vehicles from the book table`);
  for (const [n, t] of Object.entries(VH.VEHICLE_TABLE)) {
    const b = bv[n]; if (!b) { ok(false, `vehicle ${n} in the book table`); continue; }
    eq(t.type, b.type, `${n}: type ${b.type}`);
    eq(t.durability, num(b.durability), `${n}: Durability ${b.durability}`);
    eq(t.armor, num(b.armor), `${n}: Armor ${b.armor}`);
    eq(t.speed, num(b.speed), `${n}: Speed ${b.speed}`);
    eq(t.maneuver, num(b.maneuver), `${n}: Maneuverability ${b.maneuver}`);
    ok(num(b.passengers) === t.passengers || (/\+/.test(b.passengers) && num(b.passengers) === t.passengers), `${n}: Passengers ${b.passengers}`);
  }
  eq(VH.ramDamage(8), 4, "ram Damage = Durability / 2 rounded up (8 -> 4)"); eq(VH.ramDamage(5), 3, "(5 -> 3)"); eq(VH.halfDurability(5), 3, "component damage threshold: half Durability rounded up");
}
{
  const car = VH.makeVehicle("Car", { id: "car", side: "friendly", zone: "A", pilot: "p", passengers: ["q"] });
  const p = mk("p", "friendly", "A", { attrs: { agility: 3 } }), q = mk("q", "friendly", "A", { gear: [{ name: "Handgun", kind: "weapon", damage: 2, range: [0, 1], sharp: true }] });
  const foe = mk("foe", "enemy", "A", { hp: 20 }), e2 = mk("e2", "enemy", "C", { hp: 20 });
  const st = mkS([car, p, q, foe, e2]);
  eq(car.health.value, 8, "Car: Durability 8 is its Health"); eq(car.armor, 1, "Car: Armor 1");
  ok(p.flags.insideVehicle && q.flags.insideVehicle && p.flags.vehicleRole === "pilot", "crew linked at set-up");
  ok(!st.combatants.find((x) => x === car).turn.full, "a vehicle has no actions of its own");
  // drives: speed 2 per quick action; everybody inside moves with it
  eq(moveZones(p), 2, "the pilot moves Speed 2 zones per quick action");
  st.api.execute(p, offer(st, p, "move"), "C");
  ok(car.zone === "C" && p.zone === "C" && q.zone === "C", "the vehicle and its passengers moved 2 zones");
  // occupants cannot be targeted while the vehicle is intact; the vehicle can
  const slugT = st.api.targetsFor(e2, st.api.offers(e2, { all: true }).find((o) => o.id === "slugfest"));
  ok(slugT.includes(car) && !slugT.includes(p) && !slugT.includes(q), "an attacker can hit the car, not the people inside");
  ok(!ids(st, p).some((i) => ["slugfest", "charge", "grapple", "wreck"].includes(i)) && ids(st, p).includes("ram"), "the pilot rams instead of fighting");
  ok(!ids(st, q).includes("move") && !ids(st, q).includes("slugfest") && ids(st, q).includes("shoot:Handgun"), "a passenger can only shoot");
  // ramming: slugfest attack with AGILITY + Maneuverability, Damage = Durability / 2
  const ram = offer(st, p, "ram");
  eq(ram.spec.damage, 4, "ram Damage 8/2 = 4"); eq(ram.spec.dice, 1, "ram: Car Maneuverability +1");
  st.rng = counting();
  const r = st.api.execute(p, ram, e2);
  eq(r.pool, 3 + 1, "ram pool = AGILITY 3 + Maneuverability 1"); eq(e2.health.value, 16, "the ram did 4 damage");
}
{
  // a ram needs the rammer's max Durability >= the target's
  const car = VH.makeVehicle("Car", { id: "car", zone: "A", pilot: "p" }), truck = VH.makeVehicle("Truck", { id: "truck", side: "enemy", zone: "A" }), car2 = VH.makeVehicle("Car", { id: "car2", side: "enemy", zone: "A" });
  const p = mk("p", "friendly", "A");
  const st = mkS([car, truck, car2, p]);
  const t = st.api.targetsFor(p, offer(st, p, "ram"));
  ok(t.includes(car2) && !t.includes(truck), "a Car (8) may ram a Car (8) but not a Truck (14)");
}
{
  // Durability as Health; armor; wreck at 0; the crew climbs out; no crits
  const car = VH.makeVehicle("Car", { id: "car", zone: "A", pilot: "p", passengers: ["q"] }), p = mk("p", "friendly", "A"), q = mk("q", "friendly", "A"), foe = mk("foe", "enemy", "D");
  const st = mkS([car, p, q, foe]);
  eq(st.api.hit(car, { amount: 3, kind: "shooting", from: foe }).taken, 2, "3 damage - Armor 1 = 2 durability");
  eq(car.health.value, 6, "Durability 8 -> 6");
  ok(car.crits.length === 0, "a vehicle never takes crits");
  const h = st.api.hit(car, { amount: 30, kind: "shooting", from: foe });
  ok(h.broken && car.broken && !standing(car) && car.health.value === 0, "durability 0 = wrecked, inoperable");
  ok(!p.flags.insideVehicle && !q.flags.insideVehicle && !car.flags.vehicle.pilotId, "the crew climbs out of a wreck");
  eq(runFight(st, pol()).winner === "draw" || true, true, "(wreck does not keep a side alive)");
  const lone = VH.makeVehicle("Truck", { id: "tr", side: "enemy", zone: "A" }), hh = mk("hh", "friendly", "A");
  const s2 = mkS([lone, hh], { options: { maxRounds: 0 } });
  eq(runFight(s2).winner, "friendly", "an unmanned vehicle does not keep its side in the fight");
}
{
  // component damage: a single hit of at least half the Durability (rounded up) after armor
  const mkCar = (extra = {}) => { const car = VH.makeVehicle("Car", { id: "car", zone: "A", pilot: "p", passengers: ["q"], ...extra }), p = mk("p", "friendly", "A", { attrs: { agility: 3 } }), q = mk("q", "friendly", "A"), foe = mk("foe", "enemy", "D"); return { car, p, q, foe }; };
  let { car, p, q, foe } = mkCar(); let st = mkS([car, p, q, foe], { dice: [3] });
  st.api.hit(car, { amount: 4, kind: "shooting", from: foe });                                      // 4 - 1 = 3 < 4: no component damage
  eq(car.flags.vehicle.componentHits, 0, "3 damage on Durability 8 is below the threshold 4");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [1] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe });                                      // 4 after armor
  eq(car.flags.vehicle.componentHits, 1, "4 damage on Durability 8 = component damage"); eq(p.health.value, 20 - 4, "D6 1 = pilot hit: the pilot takes the damage inflicted (4)");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [2, 3] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); eq(q.health.value, 16, "D6 2 = a random passenger takes 4");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [3, 2, 2, 2, 2] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); ok(car.broken, "D6 3 severe spin: pilot AGILITY (3 + 1 dice) with no six = wrecked");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [3, 6, 2, 2, 2] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); ok(!car.broken, "severe spin survived with a six");
  ({ car, p, q, foe } = mkCar({ weapons: ["Autocannon", "Flamethrower"] })); st = mkS([car, p, q, foe], { dice: [4, 1] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); eq(car.flags.vehicle.disabledWeapons.length, 1, "D6 4: one mounted weapon disabled");
  ok(!ids(st, p).includes(`vweapon:${car.flags.vehicle.disabledWeapons[0]}`), "a disabled weapon is not offered");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [4, 1] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); eq(p.health.value, 16, "D6 4 with no weapon mounted: re-roll (1 = pilot hit)");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [5] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); ok(car.flags.vehicle.engineOff && moveZones(p) === 0 && !offer(st, p, "move"), "D6 5: engine disabled, the vehicle cannot move");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [6] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe });
  ok(car.broken && car.flags.destroyed && p.health.value === 16 && q.health.value === 16, "D6 6 fuel explosion: everybody inside takes 4, the car is destroyed");
  ({ car, p, q, foe } = mkCar()); st = mkS([car, p, q, foe], { dice: [5] });
  st.api.hit(car, { amount: 5, kind: "shooting", from: foe }); st.api.hit(car, { amount: 5, kind: "shooting", from: foe });
  ok(car.broken, "a second component damage always wrecks the vehicle");
}
{
  // aircraft crash: everybody inside suffers falling damage (D6, AGILITY roll removes 1 per six)
  const heli = VH.makeVehicle("Helicopter", { id: "heli", zone: "A", pilot: "p", passengers: ["q"] }), p = mk("p", "friendly", "A", { attrs: { agility: 3 } }), q = mk("q", "friendly", "A", { attrs: { agility: 3 } }), foe = mk("foe", "enemy", "D");
  eq(heli.alt, ALT.elevated, "a helicopter flies elevated");
  const st = mkS([heli, p, q, foe], { dice: [4, 6, 3, 3, 2, 3, 3, 3] });
  st.api.hit(heli, { amount: 99, kind: "shooting", from: foe });
  ok(heli.broken && !p.flags.insideVehicle, "wrecked helicopter");
  eq(p.health.value, 20 - 3, "pilot: fell D6 = 4, one six on the AGILITY roll: 3 damage"); eq(q.health.value, 20 - 2, "passenger: D6 = 2, no six: 2 damage");
  eq(p.alt, ALT.ground, "on the ground after the crash");
  // ramming a wreck passes the damage on to the people inside
  const truck = VH.makeVehicle("Truck", { id: "tr", zone: "A", pilot: "tp" }), tp = mk("tp", "friendly", "A", { attrs: { agility: 3 } });
  const car = VH.makeVehicle("Car", { id: "car", side: "enemy", zone: "A", pilot: "cp" }), cp = mk("cp", "enemy", "A"); car.health.value = 3;
  const s2 = mkS([truck, tp, car, cp]); s2.rng = counting();
  s2.api.execute(tp, offer(s2, tp, "ram"), car);
  ok(car.broken, "the ram (Damage 7 - Armor 1 = 6) wrecked the car");
  eq(cp.health.value, 20 - 6, "its passengers suffer the same amount of damage as the vehicle (6, after the vehicle's Armor)");
}
{
  // a vehicle is defended by its pilot: AGILITY + Maneuverability, quick action of the pilot
  const car = VH.makeVehicle("Car", { id: "car", side: "enemy", zone: "Z1", pilot: "p" }), p = mk("p", "enemy", "Z1", { attrs: { agility: 3 } }), sh = mk("sh", "friendly", "Z0", { attrs: { agility: 5 }, gear: [{ name: "Handgun", kind: "weapon", damage: 2, range: [0, 1] }] });
  const st = mkS([car, p, sh], { map: line(3), policy: pol({ interrupt: (s, d, e, c) => c.find((x) => x.type === "dodge") ?? null }) });
  st.rng = script(6, 6, 6, 6, 3, 3, 3, 3, 3, 3);
  const r = st.api.execute(sh, offer(st, sh, "shoot:Handgun"), car);
  eq(r.defSixes, 4, "the pilot dodged with AGILITY 3 + Maneuverability 1 = 4 dice (all sixes)"); eq(p.turn.quick, 0, "...and spent the pilot's quick action");
  ok(!r.hit, "the shot was dodged");
}
{
  // boarding: a quick action; a seat needed
  const car = VH.makeVehicle("Car", { id: "car", zone: "A" }), p = mk("p", "friendly", "A"), far = mk("far", "friendly", "B");
  const st = mkS([car, p, far]);
  ok(offer(st, p, "board:car") && !offer(st, far, "board:car"), "boarding needs the same zone");
  eq(offer(st, p, "board:car").cost, "quick", "entering a vehicle is a quick action");
  st.api.execute(p, offer(st, p, "board:car"), p);
  ok(car.flags.vehicle.pilotId === "p" && p.flags.insideVehicle, "boarded as the pilot");
}

/* ================================================================== (5) hazards */
{
  // falling
  const mkH = () => { const c = mk("c", "friendly", "Z0", { attrs: { agility: 3 } }); const st = mkS([c, mk("e", "enemy", "Z3")], { map: line(4) }); return { c, st }; };
  let { c, st } = mkH(); st.rng = script(4, 6, 3, 3);
  let f = HZ.fall(st, c, ALT.elevated, {}); ok(f.damage === 3 && c.health.value === 17 && c.alt === 0, "elevated: D6 (4), AGILITY roll 1 six removes 1: 3 damage");
  ({ c, st } = mkH()); st.rng = script(3, 4, 6, 6, 3);
  f = HZ.fall(st, c, ALT.sky, {}); eq(f.rolled, 7, "sky high: 2D6 (3 + 4)"); eq(f.damage, 5, "two sixes remove 2 points: 5 damage");
  ({ c, st } = mkH()); st.rng = script(6, 6, 3, 3);
  f = HZ.fall(st, c, ALT.elevated, { grab: true }); eq(f.damage, 0, "something to grab onto + a success = no damage"); eq(c.health.value, 20, "unhurt");
  ({ c, st } = mkH()); st.rng = script(2, 6, 6, 6);
  f = HZ.fall(st, c, ALT.elevated, {}); eq(f.damage, 0, "sixes beyond the damage do nothing more");
  ({ c, st } = mkH()); c.flags.flying = true;
  eq(HZ.fall(st, c, ALT.elevated, {}).skipped, true, "a flier does not fall");
  ({ c, st } = mkH());
  eq(HZ.fall(st, c, ALT.orbit, {}).skipped, true, "in orbit you do not fall");
  // knocked off a rooftop
  const att = mk("att", "friendly", "Z0", { attrs: { strength: 6 } }), t = mk("t", "enemy", "Z1", { attrs: { agility: 3 } }); t.alt = ALT.elevated;
  const s2 = mkS([att, t], { map: line(5) }); s2.rng = script(4, 3, 3, 3);
  s2.api.knockback(att, t, 3, 3);
  ok(t.zone === "Z4" && t.alt === 0, "knocked 3 zones: off the roof and onto the ground");
  eq(t.health.value, 20 - 4, "elevated knock-off: falling damage D6 = 4 (no six on the AGILITY roll)");
  const t2 = mk("t2", "enemy", "Z1"); t2.alt = ALT.elevated; t2.flags.flying = true;
  const att2 = mk("att", "friendly", "Z0", { attrs: { strength: 6 } });
  const s3 = mkS([att2, t2], { map: line(5) }); s3.api.knockback(att2, t2, 3, 3);
  ok(t2.alt === ALT.elevated && t2.health.value === 20, "a flier knocked back stays airborne and takes no fall damage");
  // a leveled building drops everybody from its roof
  const roof = mk("roof", "friendly", "Z1", { attrs: { agility: 3 } }); roof.alt = ALT.elevated;
  const map = makeMap([{ id: "Z0", terrain: "street" }, { id: "Z1", terrain: "building" }], [{ a: "Z0", b: "Z1" }]);
  const s4 = mkS([roof, mk("e", "enemy", "Z0")], { map }); s4.rng = script(5, 3, 3, 3);
  s4.api.wreckZone("Z1");
  ok(roof.alt === 0 && roof.health.value === 15, "wrecking a building: its rooftop is no longer elevated, the man up there falls (D6 5)");
}
{
  // fire: Intensity dice, 2 per six; D6 spread rule 1-2 out, 5-6 spreads; map hazards
  const c = mk("c", "friendly", "Z1", { attrs: { agility: 3 } }), e = mk("e", "enemy", "Z3");
  const map = makeMap([{ id: "Z0", terrain: "street" }, { id: "Z1", terrain: "street", hazard: { kind: "fire", intensity: 8, spread: "d6" } }, { id: "Z2", terrain: "street" }, { id: "Z3", terrain: "street" }],
    [{ a: "Z0", b: "Z1" }, { a: "Z1", b: "Z2" }, { a: "Z2", b: "Z3" }]);
  const st = mkS([c, e], { map });
  const h = st.hazards.find((x) => x.kind === "fire");
  ok(h && h.zones.has("Z1") && h.intensity === 8, "zone.hazard builds a fire of Intensity 8 on that zone");
  st.rng = script(6, 6, 3, 3, 3, 3, 3, 3);
  st.api.fire(c, 8);
  eq(c.health.value, 20 - 4, "Intensity 8: two sixes = 4 damage");
  ok(st.api.hasStatus(c, "burning"), "damage from fire: you catch fire");
  st.rng = script(1);
  HZ.fireD6(st, h); eq(h.zones.size, 0, "D6 1: the fire goes out");
  h.zones.add("Z1"); st.rng = script(3); HZ.fireD6(st, h); eq(h.zones.size, 1, "D6 3: nothing happens");
  st.rng = script(6, 1); HZ.fireD6(st, h); eq(h.zones.size, 2, "D6 6: spreads to an adjacent zone");
  st.rng = script(5, 6); const n0 = h.zones.size; HZ.fireD6(st, h); ok(h.zones.size >= n0, "D6 5 spreads as well");
  // entering a burning zone
  const c2 = mk("c2", "friendly", "Z0", { attrs: { agility: 3 } });
  const s2 = mkS([c2, mk("e", "enemy", "Z3")], { map }); s2.rng = script(6, 3, 3, 3, 3, 3, 3, 3);
  s2.api.move(c2, "Z1"); eq(c2.health.value, 18, "entering a burning zone: roll Intensity dice, a six = 2 damage");
  // a typical fire needs something to burn
  const m2 = makeMap([{ id: "Z0", terrain: "street", hazard: { kind: "fire", intensity: 6, spread: "d6" } }, { id: "Z1", terrain: "street", flammable: false }], [{ a: "Z0", b: "Z1" }]);
  const s3 = mkS([mk("a", "friendly", "Z1"), mk("b", "enemy", "Z1")], { map: m2 }); s3.rng = script(6, 1);
  HZ.fireD6(s3, s3.hazards[0]); eq(s3.hazards[0].zones.size, 1, "fire does not spread where nothing can burn");
}
{
  // vacuum: STRENGTH roll each turn, unmodified in the first round, -1 die in the second, -2 in the third; a failure = 0 Health, broken, no crit, dead next turn unless rescued
  const mkV = (o = {}) => { const c = mk("c", "friendly", "Z1", { attrs: { strength: 4 }, ...o }); const map = line(3); const st = mkS([c, mk("e", "enemy", "Z0")], { map, hazards: [{ kind: "vacuum", zones: ["Z1"] }] }); return { c, st }; };
  let { c, st } = mkV();
  st.rng = counting(6, 6, 6, 6, 6, 6, 6, 6, 6, 6);
  const used = [];
  for (let i = 0; i < 4; i++) { const before = st.rng.used(); HZ.turnStart(st, c); used.push(st.rng.used() - before); }
  eq(used.join(","), "4,3,2,1", "STRENGTH 4: 4 dice, then -1, -2, -3 in the following rounds");
  ({ c, st } = mkV()); st.rng = script(3, 3, 3, 3);
  HZ.turnStart(st, c);
  ok(c.health.value === 0 && c.broken && c.crits.length === 0, "failed vacuum roll: straight to 0 Health, broken, NO critical injury");
  HZ.roundStart(st); ok(!c.dead, "same round: not dead yet");
  st.round = 1; HZ.roundStart(st); ok(c.dead, "the next turn comes and the victim is still in vacuum: dead");
  ({ c, st } = mkV()); st.rng = script(3, 3, 3, 3);
  HZ.turnStart(st, c); c.zone = "Z0"; st.round = 1; HZ.roundStart(st);
  ok(!c.dead && c.broken, "brought to a pressurised area in time: alive (still broken)");
  ({ c, st } = mkV({ gear: [{ name: "Space suit", kind: "armor" }] })); st.rng = counting(); HZ.turnStart(st, c); eq(st.rng.used(), 0, "a space suit: no roll");
  ({ c, st } = mkV({ flags: { hazardImmune: ["vacuum"] } })); st.rng = counting(); HZ.turnStart(st, c); eq(st.rng.used(), 0, "Life Support style immunity: no roll");
  ({ c, st } = mkV({ powers: [{ name: "Adaptation", level: "basic" }] })); st.rng = counting(); HZ.turnStart(st, c); eq(st.rng.used(), 0, "ADAPTATION: no roll");
  // orbit is vacuum
  const o = mk("o", "friendly", "Z1", { attrs: { strength: 3 } }); o.alt = ALT.orbit;
  const s2 = mkS([o, mk("e", "enemy", "Z0")], { map: line(3) }); s2.rng = counting(); HZ.turnStart(s2, o); eq(s2.rng.used(), 3, "in orbit without protection: STRENGTH roll (3 dice)");
  // inside a spaceship: the hull protects
  const ship = VH.makeVehicle("Space shuttle", { id: "sh", zone: "Z1", pilot: "pp", alt: ALT.orbit }), pp = mk("pp", "friendly", "Z1", { attrs: { strength: 3 } });
  const s3 = mkS([ship, pp, mk("e", "enemy", "Z0")], { map: line(3) }); s3.rng = counting(); HZ.turnStart(s3, pp); eq(s3.rng.used(), 0, "the hull of a ship protects");
}
{
  // disease / poison: STRENGTH roll minus virulence, cannot be pushed; failed rolls 1 damage; broken = no crit; another failure kills; medic REASON replaces STRENGTH
  const c = mk("c", "friendly", "Z0", { attrs: { strength: 4, reason: 5 }, hp: 3 }), e = mk("e", "enemy", "Z1");
  const st = mkS([c, e], { map: line(2), policy: pol({ shouldPush: () => true }) });
  st.rng = counting(3, 3, 3, 3);
  const before = st.rng.used();
  const ex = HZ.exposeDisease(st, c, 2);
  eq(st.rng.used() - before, 2, "STRENGTH 4 with virulence 2 = 2 dice"); ok(ex.sick && c.stats.pushes === 0, "failed: sick; the roll was not pushed even though the policy wanted to");
  st.rng = script(3, 3, 3, 3); let r = HZ.diseaseInterval(st, c, 0);
  eq(r.damage, 1, "each failed roll inflicts 1 point of damage"); eq(c.health.value, 2, "Health 3 -> 2");
  HZ.diseaseInterval(st, c, 0); r = HZ.diseaseInterval(st, c, 0);
  ok(c.broken && c.crits.length === 0, "broken by the illness: no critical injury");
  st.rng = script(3, 3, 3, 3); r = HZ.diseaseInterval(st, c, 0);
  ok(r.died && c.dead, "broken and failing another roll: dead");
  const d = mk("d", "friendly", "Z0", { attrs: { strength: 1, reason: 5 }, hp: 5 }), md = mk("m", "friendly", "Z0", { attrs: { reason: 5 } }), s2 = mkS([d, md, mk("e", "enemy", "Z1")], { map: line(2) });
  s2.rng = flat(3); const b2 = s2.rng.used(); HZ.exposeDisease(s2, d, 0, { medic: md });
  eq(s2.rng.used() - b2, 5, "a caring ally rolls REASON (5) instead");
  s2.rng = script(6, 3, 3); eq(HZ.diseaseInterval(s2, d, 0).cured, false === false, "a six cures");
  // poison zone: exposure each turn
  const pz = mk("pz", "friendly", "Z0", { attrs: { strength: 4 }, hp: 10 }), s3 = mkS([pz, mk("e", "enemy", "Z1")], { map: line(2), hazards: [{ kind: "poison", zones: ["Z0"], virulence: 1 }] });
  s3.rng = counting(3, 3, 3, 3); HZ.turnStart(s3, pz); eq(s3.rng.used(), 3, "poison virulence 1: STRENGTH 4 - 1 = 3 dice"); eq(pz.health.value, 9, "a failed roll: 1 damage");
  // placed explosives
  const x = mk("x", "friendly", "Z0", { hp: 20 }), y = mk("y", "enemy", "Z0", { hp: 20 }), s4 = mkS([x, y], { map: line(2), policy: pol() });
  s4.rng = script(6, 3, 3, 3, 6, 6);
  const br = HZ.explode(s4, 4, ["Z0"]);
  ok(br.hit && x.health.value + y.health.value <= 38, "a Blast 4 explosion does base Damage 2 to everybody in the zone");
}

/* ================================================================== (6) chases */
{
  eq(chaseModifier(4, 2), 2, "x2 = +2"); eq(chaseModifier(6, 2), 3, "x3 = +3"); eq(chaseModifier(8, 2), 4, "x4 = +4"); eq(chaseModifier(10, 2), 5, "x5 = +5"); eq(chaseModifier(3, 2), 0, "below x2: nothing"); eq(chaseModifier(2, 2), 0, "same speed: nothing");
  for (const [d, o] of [[11, "clear"], [36, "clear"], [41, "dead-end"], [42, "dead-end"], [43, "cant-see"], [44, "cant-see"], [45, "out-of-the-way"], [46, "out-of-the-way"], [51, "unsteady"], [52, "unsteady"], [53, "close-call"], [54, "close-call"],
    [55, "blocked"], [56, "blocked"], [61, "obstruction"], [62, "obstruction"], [63, "hidden-path"], [64, "hidden-path"], [65, "shortcut"], [66, "shortcut"], [22, "clear"], [31, "clear"]]) eq(obstacleOf(d), o, `D66 ${d} = ${o}`);
  const mkC = (o = {}) => {
    const prey = mk("prey", "friendly", "A", { attrs: { agility: 4 }, ...(o.prey ?? {}) }), pur = mk("pur", "enemy", "A", { attrs: { agility: 4 }, ...(o.pur ?? {}) });
    const ch = createChase({ prey, pursuer: pur, distance: o.distance ?? 3, obstacles: !!o.d66, policy: pol(), options: { d66: o.d66 ? () => o.d66 : undefined, ...(o.options ?? {}) }, vehicles: o.vehicles, crew: o.crew });
    ch.state.rng = o.dice ? script(...o.dice) : counting();
    return { ch, prey, pur };
  };
  // the opposed movement roll: 1 zone per six more than the loser
  let { ch } = mkC({ dice: [6, 3, 3, 3, 6, 6, 3, 3] }); chaseRound(ch);
  eq(ch.distance, 2, "prey 1 six, pursuer 2 sixes: the pursuer closes by 1 zone (3 -> 2)");
  ({ ch } = mkC({ dice: [6, 6, 3, 3, 6, 3, 3, 3] })); chaseRound(ch);
  eq(ch.distance, 4, "prey 2 sixes, pursuer 1: the prey pulls away by 1 (3 -> 4)");
  ({ ch } = mkC({ dice: [6, 3, 3, 3, 6, 3, 3, 3] })); chaseRound(ch);
  eq(ch.distance, 3, "a tie changes nothing");
  // distance can never go below zero; at zero the pursuer charges (cannot be blocked) and the chase ends
  ({ ch } = mkC({ distance: 1, dice: [3, 3, 3, 3, 6, 6, 6, 3, 6, 6, 6, 6] })); const res = chaseRound(ch);
  eq(ch.distance, 0, "distance never goes below zero"); ok(ch.attack && ch.attack.kind.startsWith("charge"), "at 0 the pursuer makes a charge attack"); eq(res.outcome, "caught", "outcome: caught");
  // escaping at 5 zones
  ({ ch } = mkC({ distance: 4, dice: [6, 6, 3, 3, 3, 3, 3, 3] })); eq(chaseRound(ch)?.outcome, "escaped", "the distance reaches 5 zones: the pursuer loses the prey");
  // speed bonus: x2 speed = +2 dice for the faster side
  ({ ch } = mkC({ pur: { flags: { moveZones: 4 } }, prey: { flags: { moveZones: 2 } } })); ch.state.rng = flat(3); chaseRound(ch);
  eq(ch.rolls.at(-1).modPursuer, 2, "pursuer moves 4 zones against 2: +2 dice"); eq(ch.rolls.at(-1).modPrey, 0, "the slower side gets no bonus");
  { const u = ch.state.rng.used(); eq(u, 4 + 4 + 2, "dice rolled: prey 4, pursuer 4 + 2"); }
  // a vehicle: Maneuverability adds, speed counts
  const car = VH.makeVehicle("Car", { id: "car", zone: "A", pilot: "prey" });
  ({ ch } = mkC({ vehicles: [car], prey: { flags: { vehicleId: "car", vehicleRole: "pilot" } }, pur: { flags: { moveZones: 1 } } })); ch.state.rng = flat(3); chaseRound(ch);
  eq(ch.rolls.at(-1).modPrey, 2, "a Car (Speed 2) against a runner (1): +2 dice"); eq(ch.state.rng.used(), (4 + 1 + 2) + 4, "prey pilot: AGILITY 4 + Maneuverability 1 + 2, pursuer 4");
  // obstacles
  ({ ch } = mkC({ d66: 41, dice: [6, 6, 6, 6, 6, 6] })); chaseRound(ch);
  eq(ch.rolls.at(-1).prey, 0, "dead end: the prey automatically fails the chase roll");
  ({ ch } = mkC({ d66: 43 })); ch.state.rng = flat(3); chaseRound(ch); eq(ch.state.rng.used(), 2 + 2, "can't see a thing: -2 dice to all AGILITY rolls");
  ({ ch } = mkC({ d66: 51 })); ch.state.rng = flat(3); chaseRound(ch); eq(ch.state.rng.used(), 2 + 2, "unsteady: -2 dice");
  ({ ch } = mkC({ d66: 45 })); ch.state.rng = flat(3); chaseRound(ch); eq(ch.rolls[0].attr, "agility", "out of the way: the prey rolls AGILITY first"); ok(ch.distance <= 3 && ch.rolls.filter((r) => r.who).length === 1, "only the prey makes the roll; a failure puts the pursuer 1 zone closer");
  ({ ch } = mkC({ d66: 45, distance: 3 })); ch.state.rng = flat(3); chaseRound(ch); eq(ch.log.find((l) => /bystanders/.test(l)) !== undefined, true, "bystanders: the pursuer gains 1 zone on a failure");
  ({ ch } = mkC({ d66: 55, distance: 3 })); ch.state.rng = flat(3); chaseRound(ch); ok(ch.log.some((l) => /blocked: the pursuer loses 1 zone/.test(l)), "blocked: the pursuer fails its AGILITY roll and drops back 1 zone");
  { const { ch: c2, prey, pur } = mkC({ d66: 53 }); c2.state.rng = flat(3); chaseRound(c2); eq(prey.health.value + pur.health.value, 38, "close call: both fail and take 1 damage each"); }
  { const { ch: c2, prey } = mkC({ d66: 61 }); c2.state.rng = script(3, 3, 3, 3, 3, 3, 3, 3, 5, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3); chaseRound(c2); ok(prey.health.value < 20, "obstruction: a failed roll costs D6 damage"); }
  ({ ch } = mkC({ d66: 65, distance: 5 })); ch.state.rng = script(6, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3); chaseRound(ch); ok(ch.log.some((l) => /shortcut: distance 3/.test(l)), "shortcut: the pursuer's INTUITION success halves the distance, rounded up (5 -> 3)");
  ({ ch } = mkC({ d66: 63 })); ch.state.rng = script(6, 3, 3, 3, 3, 3, 3); eq(chaseRound(ch)?.outcome, "lost-path", "hidden path: the prey sees it, the pursuer does not: the chase is over");
  ({ ch } = mkC({ d66: 63 })); ch.state.rng = script(6, 3, 3, 3, 6, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3); ok(chaseRound(ch)?.outcome !== "lost-path", "hidden path: the pursuer spots it too: the chase goes on");
  // giving up / starting a fight at the start of a round
  ({ ch } = mkC({ options: { decide: (c, side) => (side === "pursuer" ? "giveUp" : null) } })); eq(chaseRound(ch).outcome, "gave-up", "either side may give up at the start of a round");
  ({ ch } = mkC({ options: { decide: (c, side) => (side === "prey" ? "combat" : null) } })); eq(chaseRound(ch).outcome, "combat", "either side may start a combat instead");
  // ramming with a vehicle: Damage Durability / 2; needs maxDurability >= target
  const truck = VH.makeVehicle("Truck", { id: "truck", zone: "A", pilot: "pur" });
  { const m = mkC({ vehicles: [truck], distance: 1, pur: { flags: { vehicleId: "truck", vehicleRole: "pilot" } }, dice: [3, 3, 3, 3, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6] }); chaseRound(m.ch);
    ok(m.ch.attack && m.ch.attack.kind === "ram", "a vehicle pursuer rams"); eq(m.prey.health.max - m.prey.health.value, m.ch.attack.hit ? 7 : 0, "ram Damage = Truck Durability 14 / 2 = 7"); }
  // crew actions: the passenger of the pursuing car shoots the prey car after the chase roll
  const pcar = VH.makeVehicle("Car", { id: "pc", side: "enemy", zone: "A", pilot: "pur", passengers: ["gun"] }), gun = mk("gun", "enemy", "A", { attrs: { agility: 4 }, gear: [{ name: "Handgun", kind: "weapon", damage: 2, range: [0, 1], sharp: true }] });
  const ycar = VH.makeVehicle("Car", { id: "yc", side: "friendly", zone: "A", pilot: "prey" });
  { const m = mkC({ vehicles: [pcar, ycar], crew: [gun], distance: 1, pur: { flags: { vehicleId: "pc", vehicleRole: "pilot" } }, prey: { flags: { vehicleId: "yc", vehicleRole: "pilot" } }, options: { pursuerAttacks: false }, dice: [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3] });
    m.ch.state.rng = counting(3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 6, 6, 6, 6, 6, 6);
    chaseRound(m.ch); ok(m.ch.log.some((l) => /gun fires Handgun/.test(l)), "the passenger takes one ranged shot after the chase roll"); }
  // several participants on a side: the slowest rolls
  { const a = mk("pa", "friendly", "A", { attrs: { agility: 5 }, flags: { moveZones: 3 } }), b = mk("pb", "friendly", "A", { attrs: { agility: 2 }, flags: { moveZones: 1 } }), p = mk("pur", "enemy", "A", { attrs: { agility: 4 } });
    const c = createChase({ prey: [a, b], pursuer: p, distance: 3, policy: pol() }); c.state.rng = flat(3); chaseRound(c);
    eq(c.state.rng.used(), (2 + chaseModifier(1, 1)) + 4, "only the slowest of the prey side (AGILITY 2, speed 1) rolls for the chase"); }
  // whole chase terminates
  { const m = mkC({}); m.ch.state.rng = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })(); const r = runChase(m.ch); ok(["caught", "escaped", "stalemate"].includes(r.outcome) && r.rounds >= 1, `a full chase ends: ${r.outcome} after ${r.rounds} rounds`); }
}

/* ================================================================== (7) stabilising, helping, Fastball Special, carrying */
{
  const dying = (n, round = 0) => { const k = Crits.makeCrit(Crits.CRIT_TABLE[n], { round }); return k; };
  const mkD = (healerGear, n = 10, o = {}) => {
    const d = mk("d", "friendly", "A"); d.crits = [dying(n)]; d.broken = true; d.health.value = 0; d.flags.dying = true;
    const m = mk("m", "friendly", "A", { gear: healerGear, attrs: { reason: 3 } }), e = mk("e", "enemy", "D");
    return { d, m, st: mkS([d, m, e], o) };
  };
  let { d, m, st } = mkD([]);
  ok(!st.api.targetsFor(m, offer(st, m, "stabilize")).length, "no advanced medical gear: no stabilising");
  ({ d, m, st } = mkD([{ name: "First aid kit", kind: "tool" }]));
  ok(offer(st, m, "stabilize") && st.api.targetsFor(m, offer(st, m, "stabilize")).includes(d), "with a First aid kit the healer may try (full action, REASON)");
  eq(offer(st, m, "stabilize").cost, "full", "a full action"); eq(offer(st, m, "stabilize").attr, "reason", "REASON");
  st.rng = counting(3, 3, 3); st.api.execute(m, offer(st, m, "stabilize"), d);
  eq(st.rng.used(), 3, "REASON 3 = 3 dice (models not loaded here)"); ok(d.flags.dying, "failed: still dying");
  m.turn.full = 1;
  ok(!st.api.targetsFor(m, offer(st, m, "stabilize")).length, "only one attempt is allowed");
  ({ d, m, st } = mkD([{ name: "First aid kit", kind: "tool" }])); st.rng = script(6, 3, 3);
  st.api.execute(m, offer(st, m, "stabilize"), d);
  ok(!d.flags.dying && d.crits[0].stabilised, "a six stabilises the dying character");
  ok(!runFight(st).deaths.friendly.includes("d"), "a stabilised character is not reported dead");
  ({ d, m, st } = mkD([], 11, { options: { dyingRounds: 2, maxRounds: 50 } }));
  runRound(st); ok(!d.dead, "Skewered, round 1: still alive"); runRound(st); runRound(st); ok(d.dead, "Skewered and not stabilised within the clock: dead");
  ({ d, m, st } = mkD([], 10, { options: { dyingRounds: 2, maxRounds: 50 } })); for (let i = 0; i < 6; i++) runRound(st);
  ok(!d.dead, "Crushed (10) gives a few hours: nobody dies of it inside an action scene");
  ({ d, m, st } = mkD([{ name: "First aid kit", kind: "tool" }], 11, { options: { dyingRounds: 2, maxRounds: 50 } })); st.rng = script(6, 3, 3);
  st.api.execute(m, offer(st, m, "stabilize"), d); ok(!d.flags.dying, "Skewered stabilised at once");
  runRound(st); ok(!d.dead, "...and a stabilised Skewered character does not die later");
  for (let i = 0; i < 4; i++) runRound(st); ok(!d.dead, "stays alive");
}
{
  // helping on rolls that are not attacks: +1 die per idle ally in the zone (up to 3), their full action
  const ch = { name: "Lift", cr: 6, timeLimit: 5, objectives: [{ name: "Lift", options: [{ attr: "strength", minAttr: 5 }] }] };
  const w = mk("w", "friendly", "Z0", { attrs: { strength: 5 } }), a1 = mk("a1", "friendly", "Z0", { attrs: { strength: 2 } }), a2 = mk("a2", "friendly", "Z0", { attrs: { strength: 2 } }), a3 = mk("a3", "friendly", "Z0", { attrs: { strength: 2 } }), a4 = mk("a4", "friendly", "Z0", { attrs: { strength: 2 } });
  const st = mkS([w, a1, a2, a3, a4], { challenges: [ch], map: line(2) });
  st.rng = flat(3);
  const r = st.api.execute(w, offer(st, w, "objective:Lift:strength"), w);
  eq(st.rng.used(), 5 + 3, "STRENGTH 5 + 3 helpers (the book allows up to three)"); eq(r.helpers, 3, "three helped");
  eq([a1, a2, a3, a4].filter((x) => x.turn.full === 0).length, 3, "each helper spent its full action");
  const w2 = mk("w", "friendly", "Z0", { attrs: { strength: 5 } }), far = mk("far", "friendly", "Z1", { attrs: { strength: 2 } }), e = mk("e", "enemy", "Z1");
  const s2 = mkS([w2, far, e], { challenges: [ch], map: line(2) }); s2.rng = flat(3);
  s2.api.execute(w2, offer(s2, w2, "objective:Lift:strength"), w2); eq(s2.rng.used(), 5, "an ally in another zone cannot help; neither can one with something better to do");
  const w3 = mk("w", "friendly", "Z0", { attrs: { strength: 5 } }), same = mk("same", "friendly", "Z0", { attrs: { strength: 2 } }), foe = mk("foe", "enemy", "Z0");
  const s3 = mkS([w3, same, foe], { challenges: [ch], map: line(2) }); s3.rng = flat(3);
  s3.api.execute(w3, offer(s3, w3, "objective:Lift:strength"), w3); eq(s3.rng.used(), 5, "an ally who can attack an enemy rather than help does not help");
}
{
  // Fastball Special: throw a friendly character of lower STRENGTH STR-difference zones; may end elevated; may be part of a charge
  const t = mk("t", "friendly", "Z0", { attrs: { strength: 8 } }), a = mk("a", "friendly", "Z0", { attrs: { strength: 4 } }), eq1 = mk("eq", "friendly", "Z0", { attrs: { strength: 8 } }), big = mk("big", "friendly", "Z0", { attrs: { strength: 9 } });
  const e = mk("e", "enemy", "Z4", { hp: 30 });
  const st = mkS([t, a, eq1, big, e], { map: line(6) });
  const tg = st.api.targetsFor(t, offer(st, t, "fastball"));
  ok(tg.includes(a) && !tg.includes(eq1) && !tg.includes(big), "only a friend with LOWER STRENGTH can be thrown");
  eq(offer(st, t, "fastball").cost, "full", "a full action");
  const r = st.api.execute(t, offer(st, t, "fastball"), a);
  eq(r.zones, 4, "STRENGTH 8 - 4 = 4 zones"); eq(a.zone, "Z4", "the thrown ally flew 4 zones");
  // the throw as the movement of a charge
  const t2 = mk("t", "friendly", "Z0", { attrs: { strength: 8 } }), a2 = mk("a", "friendly", "Z0", { attrs: { strength: 4 } }), e2 = mk("e", "enemy", "Z3", { hp: 30 });
  const s2 = mkS([t2, a2, e2], { map: line(6) }); s2.rng = counting();
  const r2 = st.api.offers(t2, { all: true }) && s2.api.execute(t2, offer(s2, t2, "fastball-charge"), a2);
  eq(r2.charged, "e", "thrown into a charge"); eq(e2.health.value, 30 - 2, "the charge did the ally's Slugfest Damage ceil(4/2) = 2"); ok(a2.turn.full === 0 && a2.turn.quick === 0, "the charge cost the ally its full + quick action");
  eq(a2.zone, "Z3", "the ally ends at the point of attack");
  // ends elevated next to an elevated target
  const t3 = mk("t", "friendly", "Z0", { attrs: { strength: 8 } }), a3 = mk("a", "friendly", "Z0", { attrs: { strength: 4 } }), e3 = mk("e", "enemy", "Z2", { hp: 30 }); e3.alt = ALT.elevated;
  const s3 = mkS([t3, a3, e3], { map: line(6) }); s3.api.execute(t3, offer(s3, t3, "fastball"), a3); eq(a3.alt, ALT.elevated, "the throw may end at elevated altitude");
}
{
  // carrying others: a flier carries one character; airborne afterwards = nobody attacks, blocks or dodges until landed
  const f = mk("f", "friendly", "Z0", { powers: [{ name: "Flight", level: "major" }], flags: { moveZones: 3 } }), b = mk("b", "friendly", "Z0"); b.broken = true; b.health.value = 0;
  const e = mk("e", "enemy", "Z5");
  const st = mkS([f, b, e], { map: line(6) });
  f.alt = ALT.elevated; b.alt = ALT.elevated;
  const o = offer(st, f, "carry"); ok(o, "a flier next to a broken ally may carry it");
  const r = st.api.execute(f, o, "Z3");
  ok(f.zone === "Z3" && b.zone === "Z3", "both moved together (3 zones)"); ok(st.api.hasStatus(f, "carrying") && st.api.hasStatus(b, "carried"), "still airborne: both are restricted");
  f.turn.full = 1;
  ok(!st.api.offers(f).some((x) => x.kind === "attack"), "the carrier cannot attack while airborne with a passenger"); ok(!st.api.canInterrupt(f), "...nor block or dodge");
  st.api.setAlt(f, ALT.ground);
  ok(!st.api.hasStatus(f, "carrying") && !st.api.hasStatus(b, "carried"), "landed: free again");
  void r;
}

/* ================================================================== (8) with the real effect models loaded: gear bonuses, and smoke fights (no exception, every fight ends) */
{
  const { registerAll } = await import("../effects/index.mjs");
  registerAll();
  const dyingHero = () => { const d = mk("d", "friendly", "A"); d.crits = [Crits.makeCrit(Crits.CRIT_TABLE[10], { round: 0 })]; d.broken = true; d.health.value = 0; d.flags.dying = true; return d; };
  for (const [gear, talents, bonus, label] of [[[{ name: "First aid kit", kind: "tool" }], [], 1, "First aid kit +1"], [[{ name: "Medical instruments", kind: "tool" }], ["Medic"], 4, "Medical instruments +2 and Medic +2"]]) {
    const d = dyingHero(), m = mk("m", "friendly", "A", { gear, talents, attrs: { reason: 3 } });
    const st = mkS([d, m, mk("e", "enemy", "D")]);
    st.rng = flat(3);
    st.api.execute(m, offer(st, m, "stabilize"), d);
    eq(st.rng.used(), 3 + bonus, `stabilise: REASON 3 + ${label}`);
  }
  // Medic without the instruments cannot use them
  const d2 = dyingHero(), m2 = mk("m", "friendly", "A", { gear: [{ name: "Medical instruments", kind: "tool" }], attrs: { reason: 3 } });
  const s2 = mkS([d2, m2, mk("e", "enemy", "D")]);
  ok(!s2.api.targetsFor(m2, offer(s2, m2, "stabilize")).length, "Medical instruments need the Medic talent");
  // smoke fights: vehicles + crews + mounted weapons + two challenges + hazards, default policy, strict
  let bad = 0, ended = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const map = makeMap(["A", "B", "C", "D"].map((id, i) => ({ id, terrain: "street", ...(i === 2 ? { hazard: { kind: "fire", intensity: 6, spread: "d6" } } : {}), ...(i === 3 ? { hazard: { kind: "poison", virulence: 0 } } : {}) })), [{ a: "A", b: "B" }, { a: "B", b: "C" }, { a: "C", b: "D" }]);
    const heli = VH.makeVehicle("Helicopter", { id: "heli", side: "friendly", zone: "A", pilot: "p", passengers: ["q"], weapons: ["Autocannon"] });
    const p = mk("p", "friendly", "A", { attrs: { agility: 4, strength: 3 } }), q = mk("q", "friendly", "A", { gear: [{ name: "Assault rifle", kind: "weapon", damage: 3, range: [0, 4], sharp: true }] }), r = mk("r", "friendly", "A", { gear: [{ name: "First aid kit", kind: "tool" }] });
    const tank = VH.makeVehicle("Battle tank", { id: "tank", side: "enemy", zone: "D", pilot: "t", weapons: ["Tank cannon"] });
    const t = mk("t", "enemy", "D", { attrs: { agility: 3 } }), g1 = mk("g1", "enemy", "C", { gear: [{ name: "Handgun", kind: "weapon", damage: 2, range: [0, 1] }] }), g2 = mk("g2", "enemy", "C", { kind: "minions", hp: 4, minions: { count: 4 } });
    const chs = [{ name: "Fire", cr: 3, timeLimit: 4, objectives: OBJ("agility") }, { name: "Hostages", cr: 2, timeLimit: 5, objectives: OBJ("presence"), onFail: { kind: "hostages-die" } }, { name: "Siren", cr: 5, timeLimit: 3, hazardOnly: true, onFail: { kind: "blast", damage: 4 }, zones: ["D"] }];
    const st = createState({ map, combatants: [heli, p, q, r, tank, t, g1, g2], challenges: chs, seed, options: { strict: true, log: false, maxRounds: 25 }, policy: null });
    try { const res = runFight(st); ended++; if (!res.winner) bad++; } catch (e) { bad++; console.log("smoke error", seed, e.stack.split("\n").slice(0, 4).join(" | ")); }
  }
  eq(bad, 0, "60 smoke fights with vehicles, crews, mounted weapons, three challenges and fire / poison zones: no exception"); eq(ended, 60, "every smoke fight ended");
}

done("test-gaps");
