// run: node engine/test/test-zones.mjs
import { makeMap, route, distance, canSlugfest, canShoot, moveToward, canBreach, knockback, wreck, altitudeCost, ALT } from "../zones.mjs";
import { makeChallenge, applyRoll, tick, wardReset, severity, optionAvailable, BOOK_CHALLENGES } from "../challenge.mjs";

let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL", m); } else console.log("ok  ", m); };

// street A - B - C in a row, a wall (armor 3) between C and D, a door between D and E
const map = makeMap(
  [{ id: "A", terrain: "street" }, { id: "B" }, { id: "C" }, { id: "D" }, { id: "E" }],
  [{ a: "A", b: "B" }, { a: "B", b: "C" }, { a: "C", b: "D", open: false, armor: 3 }, { a: "D", b: "E", open: false, door: true, armor: 1 }]);

ok(distance(map, { zone: "A", alt: 0 }, { zone: "C", alt: 0 }) === 2, "distance counts borders");
ok(distance(map, { zone: "A", alt: 0 }, { zone: "A", alt: 0 }) === 0, "same zone = 0");
ok(route(map, "A", "D") === null, "walking route stops at a wall");
ok(route(map, "A", "D", { breach: true }).join("") === "ABCD", "route through a wall when breaching");
ok(distance(map, { zone: "A", alt: 0 }, { zone: "D", alt: 0 }) === 3, "distance ignores walls");
ok(route(map, "D", "E").join("") === "DE", "door is passable");
ok(distance(map, { zone: "A", alt: 0 }, { zone: "E", alt: ALT.sky }) === Infinity, "sky high is off the map");
ok(distance(map, { zone: "A", alt: ALT.sky }, { zone: "E", alt: ALT.sky }) === 0, "sky high: all one zone");

ok(canSlugfest(map, { zone: "A", alt: 0 }, { zone: "A", alt: 0 }), "slugfest same zone");
ok(!canSlugfest(map, { zone: "A", alt: 0 }, { zone: "B", alt: 0 }), "slugfest needs same zone");
ok(!canSlugfest(map, { zone: "A", alt: 0 }, { zone: "A", alt: 1 }), "ground cannot hit elevated");
ok(canSlugfest(map, { zone: "A", alt: 1 }, { zone: "A", alt: 1 }), "elevated hit elevated");
ok(canSlugfest(map, { zone: "A", alt: 0 }, { zone: "A", alt: 1 }, { aHuge: true }), "huge reaches elevated");

ok(canShoot(map, { zone: "A", alt: 0 }, { zone: "A", alt: 0 }, 0, 3).penalty === 0, "range 0 in same zone, min 0");
ok(canShoot(map, { zone: "A", alt: 0 }, { zone: "A", alt: 0 }, 1, 3).penalty === 3, "closer than min range: -3 dice");
ok(!canShoot(map, { zone: "A", alt: 0 }, { zone: "C", alt: 0 }, 0, 1).ok, "beyond max range");
ok(!canShoot(map, { zone: "A", alt: 0 }, { zone: "A", alt: ALT.orbit }, 0, 9).ok, "no shooting into orbit");

ok(moveToward(map, "A", "C", 1).zone === "B", "move limited by distance");
ok(moveToward(map, "A", "C", 9).moved === 2, "move stops at target");
ok(moveToward(map, "A", "D", 3).blockedBy === "no-route", "wall blocks walking");

ok(canBreach(6, 2) && !canBreach(6, 3), "breach: half STR rounded up must exceed Armor");
ok(canBreach(7, 3), "STR 7 breaches Armor 3");

{ // knockback 4 damage through the wall (armor 3): takes 1, goes through, then nothing more
  const k = knockback(map, "C", ["D", "E"], 2, 4);
  // wall (armor 3): 4-3 = 1 damage, goes through; next barrier is the door (armor 1) with damage 4-1 = 3 -> 2 damage, goes through
  ok(k.hits.join() === "1,2" && k.zone === "E", `knockback through wall then door: ${JSON.stringify(k)}`);
  const s = knockback(map, "C", ["D", "E"], 2, 3);
  ok(s.zone === "C" && s.hits[0] === 0, "knockback stopped by wall when armor >= damage");
}

ok(wreck(map, "A", 6).ok && wreck(map, "A", 6).ok === false, "a zone is wrecked only once");
ok(!wreck(map, "B", 9).ok, "zone without terrain cannot be wrecked");
ok(altitudeCost(0, 1) === "quick" && altitudeCost(1, 2) === "full" && altitudeCost(3, 0) === "full", "altitude change cost");

// challenges
{
  const c = makeChallenge(BOOK_CHALLENGES.doomsdayDevice);
  ok(c.cr === 6 && c.timeLeft === 3 && severity(c) === "serious", "doomsday: CR 6, TL 3, serious");
  applyRoll(c, 4); ok(c.cr === 2 && !c.done, "sixes remove CR");
  ok(tick(c) === null && tick(c) === null, "no consequence before time runs out");
  const f = tick(c); ok(f.kind === "blast" && f.damage === 10 && c.failed, "timeout triggers Blast 10");
  applyRoll(c, 5); ok(!c.done, "failed challenge cannot be overcome afterwards");
}
{
  const c = makeChallenge(BOOK_CHALLENGES.hostageNegotiation);
  applyRoll(c, 9); ok(c.cr === 0 && c.done, "overcome at CR 0");
  ok(tick(c) === null, "overcome challenge ignores time");
}
{
  const c = makeChallenge(BOOK_CHALLENGES.magicalWard);
  tick(c); tick(c); tick(c); wardReset(c);
  ok(c.cr === 8 && c.penalty === 2 && !c.failed, "ward resets to CR 8 with -2 dice");
  wardReset(c); ok(c.penalty === 4, "cumulative -2 dice");
}
ok(severity(makeChallenge(BOOK_CHALLENGES.toxicAccident)) === "serious" && severity(makeChallenge(BOOK_CHALLENGES.runawayTrain)) === "simple", "severity by CR / time limit");
ok(optionAvailable({ attr: "strength", minAttr: 5 }, { attrs: { strength: 5 } }) && !optionAvailable({ attr: "strength", minAttr: 5 }, { attrs: { strength: 4 } }), "attribute minimum");
ok(!optionAvailable({ attr: "reason", power: "Barrier" }, { attrs: { reason: 6 }, powers: [] }), "required power");

console.log(fail ? `${fail} FAILED` : "all passed");
process.exit(fail ? 1 : 0);
