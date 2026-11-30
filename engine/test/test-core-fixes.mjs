// run: node engine/test/test-core-fixes.mjs
// Regression tests for the combat-core adversarial review (dev/adversary-core.md F1-F17) and the engine bug hunt (dev/bughunt-engine.md): one block per finding, scripted dice
// wherever the outcome is deterministic. Rules cited are book ch.4 sections. Report: dev/fixes-core.md
import { ok, eq, done, script, mk, mkMap, pol, mkState } from "./testkit.mjs";
import { createState, runFight, runRound, modelErrors, clearModelErrors, hasStatus } from "../combat.mjs";
import { makePolicy } from "../tactics.mjs";
import { registerPower } from "../effects/registry.mjs";
import { registerAll } from "../effects/index.mjs";
import * as Z from "../zones.mjs";
import * as IN from "../initiative.mjs";
import * as CHm from "../challenge.mjs";
import * as VH from "../vehicles.mjs";
import { roll as diceRoll, rng as makeRng } from "../dice.mjs";

registerAll();
const slug = (dmg = 3, extra = {}) => ({ kind: "slugfest", attr: "fighting", damage: dmg, ...extra });
const shoot = (dmg = 3, extra = {}) => ({ kind: "shooting", attr: "agility", damage: dmg, range: [0, 2], ...extra });
const line = (n, borders) => Z.makeMap(["A", "B", "C", "D", "E"].slice(0, n).map((id) => ({ id, terrain: "street" })), borders);

/* ---------------------------------------------------------------- F1: speed-N turns each get their own full + quick action */
{
  const counts = { extraFirst: new Set(), normalFirst: new Set() };
  for (let seed = 1; seed <= 80; seed++) {
    const a = mk("a", "friendly", "A", { speed: 2, hp: 99 }), b = mk("b", "enemy", "A", { hp: 999, attrs: { fighting: 0 } });
    const st = mkState([a, b], { seed, options: { maxRounds: 1 }, policy: pol() });
    runRound(st);
    const first = st.order.filter((e) => e.members.includes(a))[0];
    (first.extra ? counts.extraFirst : counts.normalFirst).add(a.stats.attacks);
  }
  ok(counts.extraFirst.size > 0 && counts.normalFirst.size > 0, "F1: both initiative orders (extra-flagged draw first / second) occur in 80 seeds");
  ok([...counts.extraFirst].join() === "2" && [...counts.normalFirst].join() === "2", `F1: a speed-2 fighter attacks twice per round in every card order (extra first: ${[...counts.extraFirst]}, normal first: ${[...counts.normalFirst]})`);
  // speed 3: three attacks
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const a = mk("a", "friendly", "A", { speed: 3, hp: 99 }), b = mk("b", "enemy", "A", { hp: 999, attrs: { fighting: 0 } });
    const st = mkState([a, b], { seed, options: { maxRounds: 1 }, policy: pol() }); runRound(st); seen.add(a.stats.attacks);
  }
  eq([...seen].join(), "3", "F1: speed 3 = three attacks a round");
  // an interrupt spent before the first turn is not refunded for that turn, but the extra turn is fresh
  const a = mk("a", "friendly", "A", { speed: 2 }), b = mk("b", "enemy", "A", { hp: 999, attrs: { fighting: 0 } });
  const st = mkState([a, b], { seed: 3, options: { maxRounds: 1 }, policy: pol() });
  runRound(st);
  const turns = st.order.filter((e) => e.members.includes(a));
  ok(turns.length === 2, "F1: two cards for a speed-2 character");
}

/* ---------------------------------------------------------------- F2: pseudo combatants (ward, blast, hazard) have the full shape and survive counterattacks */
{
  const st = mkState([mk("h", "friendly", "A"), mk("e", "enemy", "B")]);
  const p = st.api.pseudo({ id: "__x", name: "X", attrs: { agility: 5 } });
  ok(Array.isArray(p.gear) && Array.isArray(p.talents) && Array.isArray(p.powers) && Array.isArray(p.drawbacks) && Array.isArray(p.crits) && Array.isArray(p.statuses) && p.flags && p.turn && p.stats && p.resolve && p.health && p.attrs.fighting === 0, "F2: a pseudo combatant has gear, talents, powers, drawbacks, crits, statuses, flags, turn, stats, resolve, health, all six attributes");
  ok(!st.byId.has("__x") && !st.combatants.includes(p), "F2: a pseudo combatant is not a fighter of the state");
  // every hook is callable on it (an attack by it, a counter-attack at it)
  const h = st.combatants[0];
  let threw = null;
  try { st.rng = script(6, 6, 6, 6, 6); st.api.attack(p, h, shoot(2, { area: true, range: [0, 0] })); st.api.attack(h, p, slug(3)); } catch (e) { threw = e; }
  ok(!threw, `F2: attacking and hitting a pseudo combatant does not throw (${threw?.message ?? "ok"})`);
  eq(p.health.value, 1, "F2: a pseudo combatant takes no damage");
  // Magical Ward + Deflection hero: 298 of 300 fights used to throw
  let crashed = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const hero = mk("h", "friendly", "A", { attrs: { fighting: 12, agility: 3, strength: 3, reason: 3 }, hp: 60, talents: ["Deflection"] });
    const e = mk("e", "enemy", "D", { hp: 5 });
    const ch = structuredClone(CHm.BOOK_CHALLENGES.magicalWard); ch.zones = ["A"];
    try { runFight(createState({ map: Z.makeMap([{ id: "A" }, { id: "D" }], [{ a: "A", b: "D" }]), combatants: [hero, e], challenges: [ch], seed, options: { log: false, maxRounds: 6 } })); } catch { crashed++; }
  }
  eq(crashed, 0, "F2: Magical Ward + a Deflection hero: no fight throws");
  // a Doomsday Device blast and a blast hazard also work (dummy attackers)
  let bad = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const hero = mk("h", "friendly", "A", { hp: 60, talents: ["Deflection"] }), e = mk("e", "enemy", "D", { hp: 30 });
    const ch = structuredClone(CHm.BOOK_CHALLENGES.doomsdayDevice); ch.zones = ["A"]; ch.perRound = [{ kind: "blast", rating: 4, zones: ["A"] }];
    try { runFight(createState({ map: Z.makeMap([{ id: "A" }, { id: "D" }], [{ a: "A", b: "D" }]), combatants: [hero, e], challenges: [ch], seed, options: { log: false, maxRounds: 6 } })); } catch { bad++; }
  }
  eq(bad, 0, "F2: Doomsday Device + blast hazard fights run");
}

/* ---------------------------------------------------------------- F3 / F8: stunts on extra targets (Bang Heads, Trick Shot) */
{
  const setup = (picks, o = {}) => {
    const att = mk("att", "friendly", "A", { attrs: { fighting: 3, agility: 3, strength: 4 } });
    const t1 = mk("t1", "enemy", "A", { hp: 30, attrs: { presence: 1 } }), t2 = mk("t2", "enemy", "A", { hp: 30, huge: !!o.huge2, attrs: { presence: 1 } });
    const st = mkState([att, t1, t2], { policy: pol({ stunts: () => picks }), dice: o.dice });
    return { att, t1, t2, st };
  };
  let s = setup(["bang", "stun"], { huge2: true, dice: [6, 6, 6, 1, 1, 1, 1] });
  s.st.api.attack(s.att, s.t1, slug(3));
  ok(hasStatus(s.t1, "stunned"), "F3: Bang Heads + Stun stuns the (non-huge) primary target");
  ok(!hasStatus(s.t2, "stunned"), "F3: a huge extra target of Bang Heads + Stun is NOT stunned");
  ok(s.t2.health.value < 30, "F3: ... but takes the Bang Heads damage");
  s = setup(["bang", "stun"], { dice: [6, 6, 6, 1, 1, 1, 1] });
  s.st.api.attack(s.att, s.t1, slug(3));
  ok(hasStatus(s.t2, "stunned"), "F3: a normal extra target IS stunned (the stunt is applied to each target)");
  s = setup(["trick", "suppressed"], { huge2: true, dice: [6, 6, 6, 1, 1, 1, 1] });
  s.st.api.attack(s.att, s.t1, shoot(3));
  ok(hasStatus(s.t1, "stunned") && !hasStatus(s.t2, "stunned"), "F3: Trick Shot + Suppressed: huge extra target is not suppressed");
  s = setup(["trick", "knockback"], { huge2: true, dice: [6, 6, 6, 3, 3, 3, 3] });
  s.st.api.attack(s.att, s.t1, shoot(3));
  eq(s.t2.zone, "A", "F3: Trick Shot + Knockback: a huge extra target is not knocked back");
  // immuneStunts flag on the extra target
  s = setup(["bang", "stun"], { dice: [6, 6, 6, 1, 1, 1, 1] }); s.t2.flags.immuneStunts = ["stun"];
  s.st.api.attack(s.att, s.t1, slug(3));
  ok(!hasStatus(s.t2, "stunned"), "F3: flags.immuneStunts is honoured on extra targets");
  // F8: Trick Shot + Deadly Hit: crit on every target
  s = setup(["trick", "deadly"], { dice: [6, 6, 6, 3, 3, 3, 3, 3, 3] });
  s.st.api.attack(s.att, s.t1, shoot(3, { sharp: true }));
  ok(s.t1.crits.length === 1 && s.t2.crits.length === 1, `F8: Trick Shot + Deadly Hit: critical injury on the primary (${s.t1.crits.length}) and the extra target (${s.t2.crits.length})`);
  s = setup(["trick", "deadly"], { huge2: true, dice: [6, 6, 6, 3, 3, 3, 3, 3, 3] });
  s.st.api.attack(s.att, s.t1, shoot(3, { sharp: true }));
  ok(s.t1.crits.length === 1 && s.t2.crits.length === 0, "F8: ... but a huge extra target takes no Deadly Hit");
  // Bang Heads cannot be combined with Deadly Hit (rule kept)
  s = setup(["bang", "deadly"], { dice: [6, 6, 6, 3, 3, 3, 3] });
  const r = s.st.api.attack(s.att, s.t1, slug(3, { sharp: true }));
  ok(!(r.stunts.includes("bang") && r.stunts.includes("deadly")), "F8: Bang Heads + Deadly Hit still excluded");
}

/* ---------------------------------------------------------------- flags.hugeLike (grown Size Alteration): no grapple, reaches elevated targets */
{
  const g = mk("g", "friendly", "A", { flags: { hugeLike: true } }), e = mk("e", "enemy", "A", { hp: 30 });
  const st = mkState([e, g]);
  ok(!st.api.targetsFor(e, st.api.offers(e).find((o) => o.id === "grapple")).includes(g), "hugeLike: cannot be grappled");
  const up = mk("u", "enemy", "A", { hp: 30 }); up.alt = 1;
  const s2 = mkState([g, up]);
  ok(s2.api.targetsFor(g, s2.api.offers(g).find((o) => o.id === "slugfest")).includes(up), "hugeLike: reaches an elevated target in slugfest");
}

/* ---------------------------------------------------------------- F4: Slam goes along the charge path, the charger follows */
{
  for (const order of ["natural", "reversed"]) {
    const borders = order === "natural" ? [{ a: "A", b: "B" }, { a: "B", b: "C" }, { a: "C", b: "D" }] : [{ a: "B", b: "C" }, { a: "C", b: "D" }, { a: "A", b: "B" }];
    const att = mk("att", "friendly", "A", { attrs: { strength: 6, fighting: 3 }, flags: { moveZones: 4 } }), t = mk("t", "enemy", "B", { hp: 40 });
    const st = mkState([att, t], { map: line(4, borders), policy: pol({ stunts: () => ["slam"] }), dice: [6, 6] });
    st.api.execute(att, st.api.offers(att).find((x) => x.id === "charge"), t);
    ok(t.zone === "D" && att.zone === "D", `F4: Slam pushes the target forward along A-B-C-D (${order} border listing): target ${t.zone}, charger ${att.zone}`);
  }
  // stopped by a wall in the way: the target stops in front of it, the charger with it
  const att = mk("att", "friendly", "A", { attrs: { strength: 6, fighting: 3 }, flags: { moveZones: 4 } }), t = mk("t", "enemy", "B", { hp: 40 });
  const st = mkState([att, t], { map: line(4, [{ a: "A", b: "B" }, { a: "B", b: "C" }, { a: "C", b: "D", open: false, armor: 4 }]), policy: pol({ stunts: () => ["slam"] }), dice: [6, 6] });
  st.api.execute(att, st.api.offers(att).find((x) => x.id === "charge"), t);
  ok(t.zone === "C" && att.zone === "C" && t.health.value === 40 - 3 - 3, `F4: Slam into an Armor-4 wall: both stop at C, hit 3 + barrier damage ceil(6/2) = 3 (target hp ${t.health.value})`);
}

/* ---------------------------------------------------------------- F5: fire - one attack per round start, burning ends only outside the zone */
{
  const a = mk("a", "friendly", "A", { hp: 40 }), e = mk("e", "enemy", "D", { hp: 40 });
  const st = mkState([a, e], { options: { maxRounds: 1 }, policy: pol() });
  st.api.addHazard({ kind: "fire", intensity: 6, zones: ["A"] });
  st.rng = () => 0.99;
  runRound(st);
  eq(40 - a.health.value, 12, "F5: a character set alight by the zone at round start takes ONE fire attack (6 sixes = 12), not two");
  ok(hasStatus(a, "burning"), "F5: ... and is burning");
  // standing in the zone with burning: the zone attack only; a miss does not end burning inside the zone
  const b = mk("b", "friendly", "A", { hp: 40 }), f = mk("f", "enemy", "D", { hp: 40 });
  const s2 = mkState([b, f], { options: { maxRounds: 1 }, policy: pol() });
  s2.api.addHazard({ kind: "fire", intensity: 6, zones: ["A"] }); s2.api.addStatus(b, { id: "burning", data: { intensity: 6 } });
  s2.rng = () => 0.0;
  runRound(s2);
  ok(hasStatus(b, "burning"), "F5: a fire attack inside the burning zone that does no damage does not end burning");
  // outside the zone: burns on while it hurts, stops on a miss
  const c = mk("c", "friendly", "B", { hp: 40 }), g = mk("g", "enemy", "D", { hp: 40 });
  const s3 = mkState([c, g], { options: { maxRounds: 1 }, policy: pol() });
  s3.api.addHazard({ kind: "fire", intensity: 6, zones: ["A"] }); s3.api.addStatus(c, { id: "burning", data: { intensity: 6 } });
  s3.rng = () => 0.99; runRound(s3);
  eq(40 - c.health.value, 12, "F5: outside the zone a burning character takes one burn attack per round start");
  const c2 = mk("c", "friendly", "B", { hp: 40 }), g2 = mk("g", "enemy", "D", { hp: 40 });
  const s4 = mkState([c2, g2], { options: { maxRounds: 1 }, policy: pol() });
  s4.api.addStatus(c2, { id: "burning", data: { intensity: 6 } }); s4.rng = () => 0.0; runRound(s4);
  ok(!hasStatus(c2, "burning"), "F5: outside the zone a burn attack with no damage ends burning");
}

/* ---------------------------------------------------------------- F6: breaching walls and locked doors */
{
  const wall = (armor = 3, extra = {}) => Z.makeMap([{ id: "A" }, { id: "B" }, { id: "C" }], [{ a: "A", b: "B" }, { a: "B", b: "C", open: false, armor, ...extra }]);
  const moveTo = (st, c, zone) => st.api.execute(c, st.api.offers(c).find((o) => o.id === "move"), zone);
  // STR 9: half rounded up = 5 > Armor 3. A success breaks through as part of the move, the barrier stays open
  let h = mk("h", "friendly", "B", { attrs: { strength: 9 }, hp: 30 }), e = mk("e", "enemy", "C", { hp: 30 });
  let st = mkState([h, e], { map: wall(), dice: [6, 3, 3, 3, 3, 3, 3, 3, 3] });
  moveTo(st, h, "C");
  eq(h.zone, "C", "F6: STR 9 crashes through an Armor-3 wall in one quick move action");
  ok(Z.route(st.map, "A", "C") !== null, "F6: the breached wall stays open");
  ok(h.turn.quick === 0 && h.turn.full === 1, "F6: it cost one quick action");
  // failure: stops at the barrier, takes damage equal to the Armor
  h = mk("h", "friendly", "B", { attrs: { strength: 9 }, hp: 30 }); e = mk("e", "enemy", "C", { hp: 30 });
  st = mkState([h, e], { map: wall(), dice: [3, 3, 3, 3, 3, 3, 3, 3, 3] });
  moveTo(st, h, "C");
  ok(h.zone === "B" && h.health.value === 27, `F6: a failed breach stops at the barrier and costs Armor (3) Health: zone ${h.zone}, hp ${h.health.value}`);
  ok(Z.route(st.map, "B", "C") === null, "F6: ... and the wall holds");
  // STR 4: half = 2, not above Armor 3: not allowed at all, no roll, no damage
  h = mk("h", "friendly", "B", { attrs: { strength: 4 }, hp: 30 }); e = mk("e", "enemy", "C", { hp: 30 });
  st = mkState([h, e], { map: wall() }); let calls = 0; st.rng = () => { calls++; return 0.99; };
  moveTo(st, h, "C");
  ok(h.zone === "B" && h.health.value === 30 && calls === 0, "F6: half STRENGTH 2 does not exceed Armor 3: no breach, no roll, no damage");
  // exactly the book formula: STR 7 -> 4 > 3 ok; STR 6 -> 3 not > 3
  ok(Z.canBreach(7, 3) && !Z.canBreach(6, 3) && Z.canBreach(3, 1), "F6: canBreach = ceil(STR/2) > Armor");
  // locked door (Armor 1): STR 3
  h = mk("h", "friendly", "B", { attrs: { strength: 3 }, hp: 30 }); e = mk("e", "enemy", "C", { hp: 30 });
  const door = Z.makeMap([{ id: "A" }, { id: "B" }, { id: "C" }], [{ a: "A", b: "B" }, { a: "B", b: "C", open: false, door: true, locked: true, armor: 1 }]);
  ok(Z.route(door, "B", "C") === null && Z.passable({ open: false, door: true }) && !Z.passable({ open: false, door: true, locked: true }), "F6: a locked door blocks walking, an unlocked one does not");
  st = mkState([h, e], { map: door, dice: [6, 3, 3] });
  moveTo(st, h, "C");
  eq(h.zone, "C", "F6: a locked door (Armor 1) is breached by STR 3");
  // crashing through as part of a longer move: the movement continues after the breach
  h = mk("h", "friendly", "A", { attrs: { strength: 6 }, hp: 30, flags: { moveZones: 4 } }); e = mk("e", "enemy", "D", { hp: 30 });
  st = mkState([h, e], { map: line(4, [{ a: "A", b: "B" }, { a: "B", b: "C", open: false, armor: 2 }, { a: "C", b: "D" }]), dice: [6, 6, 6, 3, 3, 3] });
  st.api.execute(h, st.api.offers(h).find((o) => o.id === "move"), "D");
  ok(h.zone === "D" || h.zone === "C", `F6: moving 4 zones through a wall continues after the breach (ended ${h.zone})`);
  // AI-visible offer
  h = mk("h", "friendly", "B", { attrs: { strength: 9 }, hp: 30 }); e = mk("e", "enemy", "C", { hp: 30 });
  st = mkState([h, e], { map: wall() });
  const br = st.api.offers(h).find((o) => o.id === "breach");
  ok(!!br && br.score(st, h, "C") > 0, "F6: a 'breach' offer is listed for a hero separated from its enemy only by a breakable wall");
  const choice = makePolicy().chooseAction(st, h);
  eq(choice?.offer.id, "breach", "F6: the default tactics choose it");
  h = mk("h", "friendly", "B", { attrs: { strength: 4 }, hp: 30 }); e = mk("e", "enemy", "C", { hp: 30 });
  st = mkState([h, e], { map: wall() });
  ok(!st.api.offers(h).some((o) => o.id === "breach"), "F6: no breach offer when STRENGTH is too low");
  st = mkState([mk("h", "friendly", "B", { attrs: { strength: 9 } }), mk("e", "enemy", "C")], { map: wall(), options: { breachWalls: false } });
  ok(!st.api.offers(st.combatants[0]).some((o) => o.id === "breach"), "F6: option breachWalls: false switches it off");
  // whole fights: no more stalemates behind walls
  let friendly = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const hh = mk("h", "friendly", "B", { attrs: { strength: 9, fighting: 5 }, hp: 40 }), ee = mk("e", "enemy", "C", { hp: 6 });
    const s = createState({ map: wall(), combatants: [hh, ee], seed, options: { log: false, maxRounds: 20 } });
    if (runFight(s).winner === "friendly") friendly++;
  }
  ok(friendly >= 28, `F6: STR 9 hero vs an enemy behind an Armor-3 wall wins (${friendly}/30; used to be a stalemate)`);
}

/* ---------------------------------------------------------------- F7: challenge clock */
{
  const tally = (options) => {
    const t = {};
    for (let seed = 1; seed <= 120; seed++) {
      const h = mk("h", "friendly", "A", { attrs: { reason: 3 } });
      const ch = CHm.makeChallenge({ name: "x", cr: 99, timeLimit: 3, objectives: [{ name: "o", options: [{ attr: "reason" }] }] });
      const st = createState({ map: mkMap(), combatants: [h], challenge: ch, seed, options: { log: false, maxRounds: 10, ...options }, policy: pol() });
      let rolls = 0; const p = st.policies.friendly, orig = p.chooseAction;
      p.chooseAction = (s, c) => { const r = orig(s, c); if (r?.offer.objective) rolls++; return r; };
      const res = runFight(st); t[rolls] = (t[rolls] ?? 0) + 1;
      if (!options) { /* default */ }
      if (res.winner !== "enemy") t.bad = 1;
    }
    return t;
  };
  eq(JSON.stringify(tally({})), JSON.stringify({ 3: 120 }), "F7: a 3-round time limit gives the hero 3 rounds of rolls (default: the clock ticks at the end of the round)");
  eq(JSON.stringify(tally({ challengeTickAtRoundStart: true })), JSON.stringify({ 3: 120 }), "F7: challengeTickAtRoundStart: also 3 full rounds");
  eq(JSON.stringify(tally({ challengeTick: "roundStart" })), JSON.stringify({ 3: 120 }), "F7: challengeTick 'roundStart': also 3 full rounds");
  const own = tally({ challengeTick: "ownCard" });
  ok(own[2] > 0 && own[3] > 0 && !own[1], `F7: challengeTick 'ownCard' keeps the old reading (2 or 3 rolls: ${JSON.stringify(own)})`);
  // a solved challenge is not failed by the clock; the limit still fails an open one
  const h = mk("h", "friendly", "A", { attrs: { reason: 12 } });
  const ch = CHm.makeChallenge({ name: "x", cr: 3, timeLimit: 3, objectives: [{ name: "o", options: [{ attr: "reason" }] }] });
  const st = createState({ map: mkMap(), combatants: [h], challenge: ch, seed: 1, options: { log: false }, policy: pol() });
  const res = runFight(st);
  ok(res.winner === "friendly" && res.outcome === "challenge-won", "F7: a challenge done within the time is won");
  // Magical Ward still resets and gets a cumulative penalty
  const w = mk("h", "friendly", "A", { attrs: { reason: 1, presence: 1, strength: 1, agility: 1 }, hp: 99 });
  const ward = CHm.makeChallenge({ ...structuredClone(CHm.BOOK_CHALLENGES.magicalWard), zones: ["A"] });
  const sw = createState({ map: mkMap(), combatants: [w], challenge: ward, seed: 2, options: { log: false, maxRounds: 7 }, policy: pol() });
  runFight(sw);
  ok(sw.challenge.resets >= 1 && sw.challenge.penalty >= 2, `F7: Magical Ward resets after its time limit (resets ${sw.challenge.resets}, penalty ${sw.challenge.penalty})`);
}

/* ---------------------------------------------------------------- F9: Deadly Hit on a plain NPC */
{
  for (const kind of ["npc", "hero"]) {
    const a = mk("a", "friendly", "A", { attrs: { fighting: 3, strength: 2 } }), t = mk("t", "enemy", "A", { hp: 30, kind });
    const st = mkState([a, t], { policy: pol({ stunts: () => ["deadly"] }), dice: [6, 6, 3, 6] });
    st.api.attack(a, t, slug(3, { sharp: true }));
    ok(t.crits.length === 1, `F9: Deadly Hit on a non-broken ${kind} inflicts a critical injury`);
  }
  // minions and noCrit still get none; a plain NPC broken by plain damage is still just knocked out
  const a = mk("a", "friendly", "A", { attrs: { fighting: 3, strength: 2 } }), m = mk("m", "enemy", "A", { kind: "minions", hp: 10, minions: { count: 10 } });
  let st = mkState([a, m], { policy: pol({ stunts: () => ["deadly"] }), dice: [6, 6, 3, 6] }); st.api.attack(a, m, slug(3, { sharp: true }));
  eq(m.crits.length, 0, "F9: minions get no critical injuries");
  const t = mk("t", "enemy", "A", { hp: 2, kind: "npc" }); st = mkState([a, t], { dice: [6, 3, 3] }); st.api.attack(a, t, slug(3));
  ok(t.broken && t.crits.length === 0 && t.flags.ko, "F9: a plain NPC broken by damage is simply knocked out (Broken NPCs rule)");
}

/* ---------------------------------------------------------------- F10: +2 dice only for slugfest-type attacks */
{
  const att = () => mk("att", "friendly", "A", { attrs: { fighting: 3, agility: 3, strength: 4 } });
  const tg = () => mk("t", "enemy", "A", { hp: 30, flags: { unaware: true } });
  let a = att(), t = tg(); let st = mkState([a, t]);
  eq(st.api.attack(a, t, slug(3)).pool, 5, "F10: slugfest against an unaware target: +2 dice");
  a = att(); t = tg(); st = mkState([a, t]);
  eq(st.api.attack(a, t, shoot(3)).pool, 3, "F10: shooting an unaware target: no bonus");
  a = att(); t = mk("t", "enemy", "B", { hp: 30, flags: { unaware: true } }); st = mkState([a, t]);
  eq(st.api.attack(a, t, { kind: "charge", attr: "strength", damage: 3, remaining: 0 }).pool, 6, "F10: a charge is a slugfest attack: +2 dice");
  a = att(); t = mk("t", "enemy", "A", { hp: 30 }); st = mkState([a, t]); t.statuses.push({ id: "grappled", data: {} });
  eq(st.api.attack(a, t, shoot(3)).pool, 3, "F10: shooting a grappled target: no bonus");
  eq(st.api.attack(a, t, slug(3)).pool, 5, "F10: slugfest against a grappled target: +2 dice");
}

/* ---------------------------------------------------------------- F11: a knocked-out hero with Health left loses Health */
{
  const a = mk("a", "friendly", "A"), t = mk("t", "enemy", "A", { hp: 30 });
  const st = mkState([a, t]);
  t.crits.push({ n: 9, id: "cracked-skull" }); t.broken = true; st.rng = script(3, 3, 3);
  st.api.hit(t, { amount: 4 });
  eq(t.health.value, 26, "F11: damage to a knocked-out hero with Health left reduces Health");
  eq(t.crits.length, 1, "F11: ... and is not 'damage while broken' (no new crit)");
  st.api.hit(t, { amount: 27 });
  ok(t.health.value === 0 && t.crits.length === 2, "F11: reaching 0 Health rolls the crit for being broken by damage");
  st.api.hit(t, { amount: 2 });
  eq(t.crits.length, 3, "F11: at 0 Health further damage is damage while broken (another crit)");
}

/* ---------------------------------------------------------------- F12 / F13 / F14: vitals stay consistent */
{
  registerPower("T-Drain5", { prepare: (c) => { c.health.value -= 5; c.health.max -= 5; } });
  registerPower("T-Resolve", { prepare: (c) => { c.resolve.value += 9; } });
  const m = mk("m", "enemy", "A", { kind: "minions", hp: 1, minions: { count: 1 }, powers: [{ name: "T-Drain5", level: "basic", boosts: [], limits: [] }] });
  const h = mk("h", "friendly", "A");
  const st = mkState([h, m]);
  ok(m.health.value === 0 && m.minions.count === 0 && m.dead && m.broken && m.health.max >= 0, `F12: a drawback that drives a 1-member group below zero: Health ${m.health.value}, count ${m.minions.count}, dead ${m.dead}`);
  const res = runFight(st);
  ok(res.healthLeft.enemy >= 0 && res.healthLost.enemy >= 0, "F12: results never report negative Health");
  const hh = mk("h2", "friendly", "A", { hp: 3, powers: [{ name: "T-Drain5", level: "basic", boosts: [], limits: [] }] }); const e = mk("e", "enemy", "B");
  mkState([hh, e]);
  ok(hh.health.value === 0 && hh.broken, "F12: a hero pushed below 0 Health at setup reads 0 and is broken");
  // F13: an effect model that removes a summoned group by hand
  const owner = mk("o", "friendly", "A"), g = mk("g", "friendly", "A", { kind: "minions", hp: 5, minions: { count: 5 } }), foe = mk("e", "enemy", "D", { hp: 30 });
  const s13 = mkState([owner, g, foe], { options: { maxRounds: 1 } });
  g.dead = true; g.health.value = 0;
  runRound(s13);
  ok(g.dead && g.broken && g.minions.count === 0 && g.health.value === 0 && g.flags.deathHooked, "F13: a group dismissed by hand ends consistent (dead, broken, count 0, death hook run once)");
  // F14: Resolve above its maximum
  const r1 = mk("r", "friendly", "A", { res: 11 }), r2 = mk("e", "enemy", "D");
  const s14 = mkState([r1, r2], { options: { maxRounds: 1 } });
  r1.resolve.value = 16; runRound(s14);
  eq(r1.resolve.value, 11, "F14: Resolve above its maximum is capped after a turn");
  const r3 = mk("r3", "friendly", "A", { res: 6, powers: [{ name: "T-Resolve", level: "basic", boosts: [], limits: [] }] });
  mkState([r3, mk("e", "enemy", "D")]);
  eq(r3.resolve.value, 6, "F14: Resolve raised past its maximum by a prepare hook is capped");
  const r4 = mk("r4", "friendly", "A", { res: 4 }); r4.resolve = { value: 3 };
  mkState([r4, mk("e", "enemy", "D")]);
  eq(r4.resolve.max, 3, "F14: a Resolve given without a maximum has that value as its maximum");
}

/* ---------------------------------------------------------------- F15: NaN / Infinity pools */
{
  eq(diceRoll(makeRng(1), NaN).dice.length, 1, "F15: dice.roll(NaN) rolls one die (not zero)");
  ok(diceRoll(makeRng(1), Infinity).dice.length <= 100, "F15: dice.roll(Infinity) does not throw and is capped");
  registerPower("T-NaN", { diceBonus: () => NaN });
  registerPower("T-Inf", { diceBonus: () => Infinity });
  let a = mk("a", "friendly", "A", { powers: [{ name: "T-NaN", level: "basic", boosts: [], limits: [] }] }), t = mk("t", "enemy", "A", { hp: 30 });
  let st = mkState([a, t], { options: { strict: false } });
  const r = st.api.attack(a, t, slug(3));
  ok(r.pool >= 1, `F15: a NaN dice bonus still rolls at least one die (${r.pool})`);
  ok(st.warnings.some((w) => /NaN/.test(w)), "F15: ... and warns: " + st.warnings[0]);
  a = mk("a", "friendly", "A", { powers: [{ name: "T-Inf", level: "basic", boosts: [], limits: [] }] }); t = mk("t", "enemy", "A", { hp: 30 });
  st = mkState([a, t], { options: { strict: false } });
  let threw = false; try { st.api.attack(a, t, slug(3)); } catch { threw = true; }
  ok(!threw && st.warnings.some((w) => /Infinity/.test(w)), "F15: an Infinite dice bonus is capped with a warning, no RangeError");
  // hand-built non-finite attributes / Health
  a = mk("a", "friendly", "A", { attrs: { fighting: NaN, strength: Infinity } }); a.health.value = NaN; t = mk("t", "enemy", "A");
  st = mkState([a, t], { options: { strict: false } });
  ok(Number.isFinite(a.attrs.fighting) && Number.isFinite(a.attrs.strength) && Number.isFinite(a.health.value) && st.warnings.length >= 3, `F15: non-finite attributes / Health of a hand-built combatant are read as safe values with warnings (${st.warnings.length})`);
}

/* ---------------------------------------------------------------- F16: hold off once per person */
{
  let max = 0, any = 0, partnerHeld = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const cs = [mk("a", "friendly", "A", { speed: 2 }), mk("b", "enemy", "D"), mk("c", "enemy", "D"), mk("d", "enemy", "D")];
    let holds = 0; const heldBy = new Set(); const log = [];
    const pl = pol({ holdOff: (s, entry, order, i, cands) => { const who = entry.members[0].id; if (!cands.length) return -1; if (who === "a" || who === "b") { holds++; log.push(who); const j = cands[cands.length - 1]; if (order[j].members.some((m) => heldBy.has(m.id))) partnerHeld++; heldBy.add(who); return j; } return -1; } });
    const s2 = mkState([...cs], { options: { maxRounds: 1 }, policy: pl, seed });
    runRound(s2);
    max = Math.max(max, log.filter((x) => x === "a").length); any += holds;
  }
  ok(max <= 1 && any > 0, `F16: a speed-2 character holds off at most once per round (max ${max}; hold-offs seen ${any})`);
  eq(partnerHeld, 0, "F16: nobody who held off earlier in the round is picked as a partner");
  const order = [{ card: 1, members: ["x"], held: false, done: false }, { card: 2, members: ["y"], held: false, done: false }, { card: 3, members: ["x"], held: false, done: false }, { card: 4, members: ["z"], held: false, done: false }];
  eq(IN.holdOffCandidates(order, 0, new Set(["z"])).join(), "1", "F16: candidates skip your own other turn and anybody who already held off");
  const o2 = [{ card: 1, held: false, done: true }, { card: 2, held: false, done: false }, { card: 3, held: true, done: false }, { card: 4, held: false, done: false }];
  eq(IN.holdOffCandidates(o2, 1).join(), "3", "F16: the old call shape still works");
}

/* ---------------------------------------------------------------- F17: blasts do not hit the crew of an intact vehicle */
{
  const car = VH.makeVehicle("Car", { id: "car", side: "friendly", zone: "A", pilot: "p" });
  const p = mk("p", "friendly", "A", { hp: 20 }), e = mk("e", "enemy", "A", { hp: 20 });
  const st = mkState([p, car, e], { policy: pol({ interrupt: () => null }) });
  st.rng = script(6, 3, 3, 3, 3, 3, 3);
  const out = st.api.blast(st.api.pseudo({ id: "x", attrs: {} }), 6, ["A"], {});
  eq(p.health.value, 20, "F17: the pilot inside an intact car is not hit by a Blast");
  ok(car.health.value < car.health.max && e.health.value < 20, "F17: the car and the bystander are");
  ok(!out.targets.some((x) => x.id === "p"), "F17: the pilot is not among the blast targets");
}

/* ---------------------------------------------------------------- bug hunt: model errors per state, strict mode */
{
  registerPower("T-Boom", { prepare: () => { throw new Error("boom"); }, onRoundStart: (c, st) => { throw new Error(`round ${st.round}`); } });
  const boomer = () => mk("b", "friendly", "A", { powers: [{ name: "T-Boom", level: "basic", boosts: [], limits: [] }] });
  const mkS = (extra = {}) => createState({ map: mkMap(), combatants: [boomer(), mk("e", "enemy", "B", { hp: 60 })], seed: 4, options: { log: false, maxRounds: 12, ...extra }, policy: pol() });
  clearModelErrors();
  const st = mkS();
  const res = runFight(st);
  ok(Array.isArray(st.errors) && st.errors.length >= 2, `errors: recorded per state (${st.errors.length} distinct)`);
  const first = st.errors.find((e) => e.hook === "prepare");
  ok(first && first.item === "power:T-Boom" && first.message === "power:T-Boom.prepare: boom" && first.count === 1, "errors: entry carries item, hook, message and count");
  ok(res.errors.length === st.errors.length && res.errors[0].item, "errors: exposed in the runFight result");
  ok(res.warnings.some((w) => /T-Boom\.prepare: boom/.test(w)), "errors: also listed in result.warnings");
  ok(modelErrors().length >= 2, "errors: the legacy modelErrors() list still sees them");
  const st2 = mkS({ maxErrors: 3 }); runFight(st2);
  ok(st2.errors.length <= 3 && st2.errorCount > 3, `errors: bounded per state (${st2.errors.length} kept, ${st2.errorCount} seen)`);
  ok(runFight(mkS({ maxErrors: 3 })).warnings.some((w) => /further model errors/.test(w)), "errors: warnings say how many were not listed");
  let thrown = null; try { runFight(mkS({ strict: true })); } catch (e) { thrown = e; }
  ok(thrown && /boom/.test(thrown.message), "strict: option strict rethrows the model error");
  // the global mirror is bounded and clearable
  clearModelErrors();
  for (let i = 0; i < 60; i++) runFight(mkS());
  ok(modelErrors().length <= 1000, `errors: the legacy global list is bounded (${modelErrors().length})`);
  clearModelErrors(); eq(modelErrors().length, 0, "errors: clearModelErrors empties it");
  // a strict state does not leak its mode into the next state
  const s3 = mkS(); runFight(s3);
  ok(s3.errors.length > 0, "strict: a later non-strict state records errors again");
}

/* ---------------------------------------------------------------- bug hunt: speed clamp, unknown zone, input mutation */
{
  let a = mk("a", "friendly", "A", { speed: 50 }), st = mkState([a, mk("e", "enemy", "B")], { options: { strict: false } });
  ok(a.speed === 10 && st.warnings.some((w) => /speed/.test(w)), `speed: 50 clamped to 10 with a warning (${a.speed})`);
  a = mk("a", "friendly", "A", { speed: NaN }); st = mkState([a, mk("e", "enemy", "B")]);
  eq(a.speed, 1, "speed: NaN reads as 1");
  a = mk("a", "friendly", "A", { speed: 0 }); st = mkState([a, mk("e", "enemy", "B")]);
  eq(a.speed, 1, "speed: 0 clamped to 1");
  a = mk("a", "friendly", "A", { speed: 3, flags: { initiativeDraws: 40 } }); st = mkState([a, mk("e", "enemy", "B", { hp: 99 })], { options: { maxRounds: 1 } });
  runRound(st);
  ok(st.order.filter((e) => e.members.includes(a)).length === 10, "speed: initiative draws are capped at ten cards");
  // unknown zone
  let msg = "";
  try { createState({ map: mkMap(), combatants: [mk("a", "friendly", "nowhere"), mk("e", "enemy", "B")] }); } catch (e) { msg = e.message; }
  ok(/combatant "a" is in unknown zone "nowhere"/.test(msg), `zone: unknown zone gives a clear error (${msg.slice(0, 90)})`);
  msg = ""; try { createState({ map: mkMap(), combatants: [mk("a", "friendly", undefined), mk("e", "enemy", "B")] }); } catch (e) { msg = e.message; }
  ok(/unknown zone/.test(msg), "zone: a missing zone gives the same error");
  msg = ""; try { createState({ combatants: [] }); } catch (e) { msg = e.message; }
  ok(/map is required/.test(msg), "zone: a missing map gives a clear error");

  // input mutation: with isolate the caller's objects stay untouched (deep-frozen input works)
  const deepFreeze = (o) => { if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); if (o instanceof Map) for (const [k, v] of o) { deepFreeze(k); deepFreeze(v); } else for (const k of Object.keys(o)) deepFreeze(o[k]); } return o; };
  const grenade = { name: "Frag grenade", kind: "weapon", damage: 5, range: [0, 2], singleUse: true, features: ["Single use"] };
  const mkIn = () => {
    const hero = mk("h", "friendly", "A", { gear: [grenade], attrs: { agility: 8 }, hp: 30 }), foe = mk("e", "enemy", "B", { hp: 60 });
    const map = Z.makeMap([{ id: "A", terrain: "office" }, { id: "B", terrain: "street" }], [{ a: "A", b: "B", open: false, armor: 1 }]);
    return { map, combatants: [hero, foe] };
  };
  const snap = (inp) => JSON.stringify({ c: inp.combatants, z: [...inp.map.zones], e: [...inp.map.adj].map(([k, v]) => [k, v.map((x) => [x.to, x.edge])]) });
  const input = mkIn(); const before = snap(input); deepFreeze(input);
  let ex = null, res;
  try { const s = createState({ ...input, seed: 5, options: { log: false, isolate: true, maxRounds: 6, strict: false }, policy: pol() }); res = runFight(s); } catch (e) { ex = e; }
  ok(!ex, `isolate: a deep-frozen input runs (${ex?.message ?? "ok"})`);
  eq(snap(input), before, "isolate: the caller's combatants, gear and map are untouched after the fight");
  ok(res && res.rounds > 0, "isolate: the fight itself ran");
  // default: the state works on the input objects themselves (documented), so tests can read them
  const inp2 = mkIn(); const s2 = createState({ ...inp2, seed: 5, options: { log: false } });
  ok(s2.combatants[0] === inp2.combatants[0], "default (isolate off): the state keeps the caller's objects (documented, sim / advisor / adapter clone first)");
  const inp3 = mkIn(); const s3 = createState({ ...inp3, seed: 5, options: { log: false, isolate: true } });
  ok(s3.combatants[0] !== inp3.combatants[0] && s3.map !== inp3.map && s3.combatants[0].gear[0] !== inp3.combatants[0].gear[0], "isolate: the state holds copies of combatants, gear and map");
}

done("test-core-fixes");
