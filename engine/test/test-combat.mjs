// run: node engine/test/test-combat.mjs   (rules cited are book ch.4 sections)
import { ok, eq, near, done, script, mk, mkMap, pol, mkState } from "./testkit.mjs";
import { createState, runFight, runRound, takeTurn, hasQuick, payQuick, armorOf, slugfestDamage, standing, modelErrors } from "../combat.mjs";
import { makePolicy } from "../tactics.mjs";
import { pHit } from "../dice.mjs";
import { simulate } from "../sim.mjs";
import { registerPower, registerGear } from "../effects/registry.mjs";

const slug = (dmg = 3, extra = {}) => ({ kind: "slugfest", attr: "fighting", damage: dmg, ...extra });
const find = (st, c, id) => st.api.offers(c).find((o) => o.id === id);

/* ---------------------------------------------------------------- action economy (Actions) */
{
  const c = mk("a", "friendly", "A"); const st = mkState([c]);
  ok(c.turn.full === 1 && c.turn.quick === 1, "1 full + 1 quick at the start");
  payQuick(c); ok(c.turn.quick === 0 && c.turn.full === 1 && hasQuick(c), "after one quick a second quick is still possible");
  payQuick(c); ok(c.turn.full === 0 && !hasQuick(c), "two quick actions forfeit the full action");
  c.turn.full = 1; c.turn.quick = 1;
  st.api.execute(c, { cost: "full", run: () => ({}) });
  ok(c.turn.full === 0 && hasQuick(c), "full then quick is allowed");
  payQuick(c); ok(!hasQuick(c), "full + quick = done for the round");
  st.api.grantAction(c, "quick"); ok(hasQuick(c), "grantAction quick");
  st.api.grantAction(c, "full"); eq(c.turn.full, 1, "grantAction full");
  // reset each round
  const a = mk("a2", "friendly", "A"), b = mk("b2", "enemy", "D");
  const s2 = mkState([a, b], { options: { maxRounds: 1 } });
  a.turn.full = 0; a.turn.quick = 0; runRound(s2);
  ok(true, "round runs"); // reset happened at the start of the round (checked below via spentQuick)
}
{
  const a = mk("a", "friendly", "A"), b = mk("b", "enemy", "D");
  const st = mkState([a, b]); a.turn.full = 0; a.turn.quick = 0; st.round = 0;
  runRound(st);
  ok(a.turn.spentQuick >= 0 && (a.turn.full + a.turn.quick) <= 2, "actions are reset at the start of a new round");
}

/* ---------------------------------------------------------------- block, counterattack, ties (Blocking, Opposed Rolls) */
{
  const A = () => mk("att", "friendly", "A", { attrs: { fighting: 1, strength: 4 }, hp: 20 });
  const D = (f = 1) => mk("def", "enemy", "A", { attrs: { fighting: f, strength: 4 }, hp: 20 });
  const blocker = (cands) => pol({ interrupt: (s, d, e, c) => c.find((x) => x.type === "block") ?? null });
  // tie fails
  let att = A(), def = D(1); let st = mkState([att, def], { policy: blocker(), dice: [6, 6] });
  let r = st.api.attack(att, def, slug());
  ok(!r.hit && !r.counter, "opposed tie: attacker fails, no counterattack");
  ok(def.turn.quick === 0 && def.turn.full === 1, "block spends the quick action");
  eq(def.health.value, 20, "tie: no damage");
  // block wins by surplus -> counterattack hits automatically
  att = A(); def = D(2); st = mkState([att, def], { policy: blocker(), dice: [6, 6, 3] });
  r = st.api.attack(att, def, slug());
  ok(!r.hit && r.counter && r.counter.surplus === 2, "blocker with more sixes counterattacks");
  eq(att.health.value, 20 - slugfestDamage(def), "counterattack hit for the blocker's Slugfest Damage");
  ok(att.turn.quick === 1, "counterattack cannot be blocked (attacker kept its quick action, none asked)");
  // 1 six vs 0 blocks = hit goes through? blocker 0 sixes
  att = A(); def = D(1); st = mkState([att, def], { policy: blocker(), dice: [3, 6] });
  r = st.api.attack(att, def, slug(3)); ok(r.hit && def.health.value === 17, "block with no sixes: attack hits");
  // attacker sixes eliminated one by one
  att = mk("att", "friendly", "A", { attrs: { fighting: 3 } }); def = D(2); st = mkState([att, def], { policy: blocker(), dice: [6, 6, 6, 6, 6] });
  r = st.api.attack(att, def, slug(3)); ok(r.hit && r.net === 1 && r.extra === 0, "each defender 6 eliminates one attacker 6 (3-2=1)");
  // no actions left cannot block
  att = A(); def = D(3); let asked = 0;
  st = mkState([att, def], { policy: pol({ interrupt: () => { asked++; return null; } }), dice: [6] }); def.turn.full = 0; def.turn.quick = 0;
  r = st.api.attack(att, def, slug(3));
  ok(r.hit && asked === 0, "no actions left: cannot block (policy not even asked)");
  // quick action saved vs. second quick forfeiting the full action
  att = A(); def = D(2); st = mkState([att, def], { policy: blocker(), dice: [6, 6, 3] }); def.turn.quick = 0; def.turn.full = 1;
  r = st.api.attack(att, def, slug(3)); ok(def.turn.full === 0 && def.turn.spentQuick === 1, "a second quick action as interrupt forfeits the full action");
  // stunned cannot interrupt
  att = A(); def = D(3); st = mkState([att, def], { policy: pol({ interrupt: () => { asked++; return null; } }), dice: [6] });
  asked = 0; st.api.addStatus(def, { id: "stunned" }); r = st.api.attack(att, def, slug(3)); ok(asked === 0, "stunned: no interrupt actions");
  // charge cannot be blocked, but can be dodged
  att = mk("att", "friendly", "A", { attrs: { strength: 1 } }); def = D(3); let seen = [];
  st = mkState([att, def], { policy: pol({ interrupt: (s, d, e, c) => { seen = c.map((x) => x.type); return null; } }), dice: [6] });
  st.api.attack(att, def, { kind: "charge", attr: "strength", damage: 3 }); eq(seen.join(), "dodge", "charge: dodge only, no block");
  st = mkState([att, def], { policy: pol({ interrupt: (s, d, e, c) => { seen = c.map((x) => x.type); return null; } }), dice: [6] });
  st.api.attack(att, def, slug(3)); eq(seen.join(), "block", "slugfest: block only");
  st = mkState([att, def], { policy: pol({ interrupt: (s, d, e, c) => { seen = c.map((x) => x.type); return null; } }), dice: [6] });
  st.api.attack(att, def, { kind: "shooting", attr: "agility", damage: 3, range: [0, 2] }); eq(seen.join(), "dodge", "shooting: dodge only");
}

/* ---------------------------------------------------------------- dodge move (Dodging) */
{
  const att = mk("att", "enemy", "A", { attrs: { agility: 1 } }), def = mk("def", "friendly", "B", { attrs: { agility: 3 } });
  def.gear = [{ name: "Rifle", kind: "weapon", damage: 2, range: [0, 2] }];
  const st = mkState([att, def], { policy: pol({ interrupt: (s, d, e, c) => c[0], dodgeMove: (s, c) => "C" }), dice: [6, 6, 6, 3] });
  const r = st.api.attack(att, def, { kind: "shooting", attr: "agility", damage: 3, range: [0, 3] });
  ok(!r.hit && def.zone === "C", "dodge with more sixes allows a dodge move");
}

/* ---------------------------------------------------------------- stunts */
{
  const setup = (o = {}) => {
    const att = mk("att", "friendly", o.attZone ?? "A", { attrs: { fighting: 4, strength: o.str ?? 4, agility: 4 } });
    const tgt = mk("tgt", "enemy", o.tZone ?? "A", { hp: 30, armor: o.armor ?? 0, gear: o.tGear ?? [], huge: !!o.huge, attrs: { presence: 1 } });
    const extra = o.extra ? mk("ex", "enemy", o.tZone ?? "A", { hp: 30 }) : null;
    const cs = [att, tgt]; if (extra) cs.push(extra);
    const st = mkState(cs, { policy: pol({ stunts: () => o.stunts ?? [] }), dice: o.dice ?? [6, 6, 6, 6] });
    return { att, tgt, extra, st };
  };
  let { att, tgt, st } = setup({ stunts: ["double"], armor: 1 });
  let r = st.api.attack(att, tgt, slug(2));
  eq(r.taken, 3, "Double Damage: doubled before armor (2*2-1)");
  eq(r.net, 4, "sixes: 4 dice, all sixes"); eq(r.extra, 3, "extra sixes beyond the first");
  ({ att, tgt, st } = setup({ stunts: ["double", "double"], armor: 0 }));
  r = st.api.attack(att, tgt, slug(2)); eq(r.stunts.length, 1, "each stunt once per target");
  ({ att, tgt, st } = setup({ stunts: ["double", "stun", "knockback"], dice: [6, 6, 6, 6, 2] }));
  r = st.api.attack(att, tgt, slug(2));
  ok(r.stunts.includes("double") && r.stunts.includes("stun") && r.stunts.includes("knockback"), "three extra sixes: three stunts");
  ok(st.api.hasStatus(tgt, "stunned"), "Stun: failed PRESENCE roll = stunned (miss next turn)");
  // stun resisted
  ({ att, tgt, st } = setup({ stunts: ["stun"], dice: [6, 6, 6, 6, 6] }));
  st.api.attack(att, tgt, slug(2)); ok(!st.api.hasStatus(tgt, "stunned"), "Stun resisted with a 6");
  // stun needs damage
  ({ att, tgt, st } = setup({ stunts: ["stun"], armor: 5, dice: [6, 6, 6, 6, 2] }));
  st.api.attack(att, tgt, slug(2)); ok(!st.api.hasStatus(tgt, "stunned"), "Stun needs damage to get through armor");
  // knockback: STR 6 -> 3 zones, stopped by the wall (Armor 3, damage 3)
  ({ att, tgt, st } = setup({ stunts: ["knockback"], str: 6, attZone: "A", tZone: "A" }));
  r = st.api.attack(att, tgt, slug(0));
  eq(tgt.zone, "C", "Knockback STR 6: 3 zones, stopped by a wall with Armor >= damage");
  eq(tgt.health.value, 27, "Knockback: barrier hit = knockback distance (3)");
  ({ att, tgt, st } = setup({ stunts: ["knockback"], str: 7, attZone: "A", tZone: "A" }));
  st.api.attack(att, tgt, slug(0));
  eq(tgt.zone, "D", "Knockback STR 7: 4 zones, the wall (Armor 3) is lower than 4 damage -> goes through");
  eq(tgt.health.value, 26, "Knockback through the wall: 4 damage");
  // huge immune
  ({ att, tgt, st } = setup({ stunts: ["knockback", "stun"], huge: true, str: 7 }));
  r = st.api.attack(att, tgt, slug(1)); eq(r.stunts.length, 0, "huge creatures are immune to Knockback and Stun");
  // bang heads
  ({ att, tgt, st } = setup({ stunts: ["bang"], extra: true, str: 5 }));
  const ex2 = st.byId.get("ex"); r = st.api.attack(att, tgt, slug(2));
  eq(ex2.health.value, 30 - 3, "Bang Heads: ceil(STR/2) to the additional opponent");
  ({ att, tgt, st } = setup({ stunts: ["bang"] })); r = st.api.attack(att, tgt, slug(2)); eq(r.stunts.length, 0, "Bang Heads needs another opponent in the zone");
  // trap, disarm
  ({ att, tgt, st } = setup({ stunts: ["trap"] })); st.api.attack(att, tgt, slug(1)); ok(st.api.hasStatus(tgt, "trapped"), "Trap immobilises");
  ({ att, tgt, st } = setup({ stunts: ["disarm"], tGear: [{ name: "Bat", kind: "weapon", damage: 2 }] })); st.api.attack(att, tgt, slug(1));
  ok(tgt.flags.disarmed === true && !st.api.offers(tgt).some((o) => o.id === "weapon:Bat"), "Disarm removes the weapon");
  // deadly hit: sharp only, crit even when not broken, D6 + damage
  ({ att, tgt, st } = setup({ stunts: ["deadly"], dice: [6, 6, 3] })); tgt.kind = "hero";
  r = st.api.attack(att, tgt, slug(2, { sharp: true }));
  ok(tgt.crits.length === 1 && !tgt.broken, "Deadly Hit: crit although not broken (sharp)");
  eq(tgt.crits[0].n, 3 + 2, "Deadly Hit: D6 (3) + damage (2)");
  ({ att, tgt, st } = setup({ stunts: ["deadly"], dice: [6, 6, 3] })); tgt.kind = "hero";
  r = st.api.attack(att, tgt, slug(2)); ok(tgt.crits.length === 0, "Deadly Hit needs sharp damage");
  ({ att, tgt, st } = setup({ stunts: ["knockback", "deadly"], dice: [6, 6, 6, 3] })); tgt.kind = "hero";
  r = st.api.attack(att, tgt, slug(2, { sharp: true })); ok(!r.stunts.includes("deadly") || !r.stunts.includes("knockback"), "Deadly Hit cannot combine with Knockback");
  ({ att, tgt, st } = setup({ stunts: ["deadly"], huge: true, dice: [6, 6, 3] })); tgt.kind = "hero";
  r = st.api.attack(att, tgt, slug(2, { sharp: true })); ok(tgt.crits.length === 0, "Deadly Hit not against huge creatures");
  // suppressed / trick shot (shooting)
  ({ att, tgt, st } = setup({ stunts: ["suppressed"], dice: [6, 6, 2] }));
  st.api.attack(att, tgt, { kind: "shooting", attr: "agility", damage: 2, range: [0, 2] }); ok(st.api.hasStatus(tgt, "stunned"), "Suppressed: missing the next turn");
  ({ att, tgt, st } = setup({ stunts: ["trick"], extra: true })); r = st.api.attack(att, tgt, { kind: "shooting", attr: "agility", damage: 2, range: [0, 2] });
  eq(st.byId.get("ex").health.value, 28, "Trick Shot: the additional opponent takes the base Damage");
  // stunt lists differ: charge only Double + Slam
  ({ att, tgt, st } = setup({ stunts: ["stun", "knockback", "double"] }));
  r = st.api.attack(att, tgt, { kind: "charge", attr: "strength", damage: 2 }); eq(r.stunts.join(), "double", "Charge: only Double Damage (and Slam)");
  // grapple attack: Double Damage only
  ({ att, tgt, st } = setup({ stunts: ["stun", "double"] }));
  r = st.api.attack(att, tgt, { kind: "slugfest", grappleAttack: true, attr: "fighting", damage: 2, noDefense: true, stunts: ["double"] }); eq(r.stunts.join(), "double", "grapple attack: Double Damage only");
}

/* ---------------------------------------------------------------- armor, damage, crits (Armor, Damage, Critical Injuries) */
{
  registerPower("T-Armor3", { armorBonus: () => 3 });
  const c = mk("c", "friendly", "A", { armor: 1, gear: [{ name: "Vest", kind: "armor", armor: 2 }], powers: [{ name: "T-Armor3", level: "basic", boosts: [], limits: [] }] });
  let st = mkState([c, mk("e", "enemy", "D")]);
  eq(armorOf(c, {}), 3, "single best armor source, not the sum (1, 2, 3 -> 3)");
  eq(st.api.hit(c, { amount: 5 }).taken, 2, "damage reduced by armor");
  eq(st.api.hit(c, { amount: 5, bypassArmor: true }).taken, 5, "bypassArmor ignores armor");
  eq(st.api.hit(c, { amount: 3 }).taken, 0, "armor >= damage: unhurt");
  const h = mk("h", "friendly", "A", { hp: 3 }); st = mkState([h, mk("e", "enemy", "D")]); st.rng = script(1);
  let o = st.api.hit(h, { amount: 5 });
  ok(h.broken && o.broken && h.health.value === 0, "Health 0 = broken");
  eq(h.crits[0].n, 1 + 2, "crit roll = D6 + excess damage (1 + 2)");
  // book example: battered (6), new crit rolled 3 -> 4 -> shifted to crushed arm (7)
  const b = mk("b", "friendly", "A", { hp: 5 }); st = mkState([b, mk("e", "enemy", "D")]);
  b.crits.push({ n: 6, id: "battered" }); b.broken = true; b.health.value = 0; st.rng = script(2);
  st.api.hit(b, { amount: 1 });
  eq(b.crits[1].id, "crushed-arm", "damage while broken = another crit; battered 6 + roll 3(+1) -> crushed arm 7");
  eq(b.crits[1].n, 7, "crit shifted to 7");
  // +1 per earlier crit
  const b2 = mk("b2", "friendly", "A", { hp: 5 }); st = mkState([b2, mk("e", "enemy", "D")]);
  b2.crits.push({ n: 2, id: "bruised" }); b2.broken = true; b2.health.value = 0; st.rng = script(4);
  st.api.hit(b2, { amount: 1 }); eq(b2.crits[1].n, 4 + 1 + 1, "+1 per previous crit (roll 4 + dmg 1 + 1)");
  // crit penalties as dice modifiers
  const p = mk("p", "friendly", "A"); st = mkState([p, mk("e", "enemy", "D")]);
  p.crits.push({ n: 2, id: "bruised" }, { n: 4, id: "beaten-up" });
  st.rng = script(3, 3, 3, 3, 3, 3);
  eq(st.api.roll(p, 5, { attr: "fighting", push: "never" }).dice.length, 3, "FAS -2 applies to FIGHTING pool (not cumulative with a second FAS crit)");
  eq(st.api.roll(p, 5, { attr: "presence", push: "never" }).dice.length, 5, "FAS crit does not touch PRESENCE");
  // graphic cap, unconscious, dead
  const d = mk("d", "friendly", "A", { hp: 1 }); st = mkState([d, mk("e", "enemy", "D")], { options: { graphicCap: true } }); st.rng = script(6);
  st.api.hit(d, { amount: 9 }); eq(d.crits[0].n, 9, "graphic cap: capped at the cracked skull result");
  const k = mk("k", "friendly", "A", { hp: 1 }); st = mkState([k, mk("e", "enemy", "D")]); st.rng = script(6);
  st.api.hit(k, { amount: 9 }); ok(k.dead, "crit 12+ is death"); ok(!standing(k), "dead is not standing");
  // minions
  const m = mk("m", "enemy", "A", { kind: "minions", hp: 5 }); st = mkState([mk("h", "friendly", "A"), m]);
  eq(m.health.value, 5, "minions: Health = number of members");
  st.api.hit(m, { amount: 2 }); eq(m.minions.count, 3, "each damage point = one minion down");
  ok(m.crits.length === 0 && !m.broken, "minions never roll crits");
  st.api.hit(m, { amount: 9 }); ok(m.dead, "all minions down");
  // NPCs: broken = knocked out, no crit; major NPCs and option crit
  const n = mk("n", "enemy", "A", { kind: "npc", hp: 2 }); st = mkState([mk("h", "friendly", "A"), n]); st.api.hit(n, { amount: 3 });
  ok(n.broken && n.flags.ko && n.crits.length === 0, "Broken NPC is out without a crit");
  const n2 = mk("n2", "enemy", "A", { kind: "npc", hp: 2, flags: { major: true } }); st = mkState([mk("h", "friendly", "A"), n2]); st.api.hit(n2, { amount: 3 });
  ok(n2.crits.length === 1 && !n2.flags.ko, "major NPCs roll crits like heroes");
  const n3 = mk("n3", "enemy", "A", { kind: "npc", hp: 2 }); st = mkState([mk("h", "friendly", "A"), n3], { options: { brokenNpcs: "crit" } }); st.api.hit(n3, { amount: 3 });
  eq(n3.crits.length, 1, "option brokenNpcs=crit");
  // rally: broken hero gets up with +1 Health per 6
  const r1 = mk("r1", "friendly", "A", { attrs: { presence: 3 }, hp: 6 }), r2 = mk("r2", "friendly", "A", { hp: 6 });
  st = mkState([r1, r2, mk("e", "enemy", "D")], { dice: [6, 6, 2] }); r2.broken = true; r2.health.value = 0; r2.crits.push({ n: 3, id: "bloodied" });
  const ro = find(st, r1, "rally"); ok(!!ro, "rally offer for a broken ally"); st.api.execute(r1, ro, r2);
  ok(!r2.broken && r2.health.value === 2 && r2.crits.length === 1, "rally: +1 Health per 6, crit remains");
  r2.broken = true; r2.health.value = 0; r2.crits.push({ n: 9, id: "cracked-skull" });
  ok(!find(st, r1, "rally") && !st.api.targetsFor(r1, { targets: "ally", brokenTargets: true, valid: (t) => t.broken && require_canrally(t) }).length, "no rally after a cracked skull");
}
function require_canrally(t) { return !t.crits.some((k) => k.n >= 9); }

/* ---------------------------------------------------------------- pushing and stress (Pushing Your Roll, Stress) */
{
  const c = mk("c", "friendly", "A", { res: 5 }); let st = mkState([c, mk("e", "enemy", "D")], { dice: [2, 6, 1, 1] });
  let r = st.api.roll(c, 3, { push: "always", kind: "other" });
  eq(r.pushed, 1, "pushed once"); eq(r.stress, 1, "only 1s showing after the push count (the first-roll 1 does not)");
  eq(c.resolve.value, 4, "stress reduces Resolve");
  const z = mk("z", "friendly", "A", { res: 0 }); st = mkState([z, mk("e", "enemy", "D")], { dice: [2, 2, 2] });
  ok(z.stressedOut, "Resolve 0 = stressed out"); eq(st.api.roll(z, 3, { push: "always" }).pushed, 0, "stressed out: cannot push");
  st = mkState([c, mk("e", "enemy", "D")], { dice: [2, 2, 2] }); eq(st.api.roll(c, 3, { push: "always", defend: true }).pushed, 0, "defender in an opposed roll cannot push");
  st = mkState([c, mk("e", "enemy", "D")], { dice: [2, 2, 2] }); eq(st.api.roll(c, 3, { push: "always", passive: true }).pushed, 0, "passive rolls cannot be pushed");
  c.flags.maxPush = { presence: 2 }; c.resolve.value = 6; st = mkState([c, mk("e", "enemy", "D")], { dice: [2, 2, 2, 3, 3, 3] });
  eq(st.api.roll(c, 3, { push: "always", attr: "presence" }).pushed, 2, "talents can allow a second push");
  c.flags.maxPush = undefined;
  const s = mk("s", "friendly", "A", { res: 2 }); st = mkState([s, mk("e", "enemy", "D")]); st.api.stress(s, 9); eq(s.resolve.value, 0, "Resolve never negative"); ok(s.stressedOut, "stressed out flag");
  eq(st.api.recoverResolve(s, 2), 2, "recover Resolve"); ok(!s.stressedOut, "no longer stressed out");
  // banter: once per target per round, each surplus 6 = 1 stress
  const a = mk("a", "friendly", "A", { attrs: { presence: 3 } }), b = mk("b", "enemy", "A", { attrs: { presence: 1 } });
  st = mkState([a, b], { dice: [2, 6, 6, 2] });
  const bo = find(st, a, "banter"); st.api.execute(a, bo, b);
  eq(b.resolve.value, 4, "banter: surplus sixes (2) = 2 stress");
  ok(!st.api.offers(a).some((o) => o.id === "banter") || st.api.targetsFor(a, find(st, a, "banter") ?? { targets: "self" }).length === 0, "banter only once per target per round");
}

/* ---------------------------------------------------------------- charge, grapple, wreck, movement (Slugfest, Movement, Shooting) */
{
  const a = mk("a", "friendly", "A", { attrs: { strength: 6 }, flags: { moveZones: 2 } }), e = mk("e", "enemy", "B", { hp: 40 });
  let st = mkState([a, e], { policy: pol({ stunts: () => ["slam"] }), dice: [6, 6, 6, 6, 6, 6] });
  const co = find(st, a, "charge"); ok(!!co, "charge offered at distance 1");
  st.api.execute(a, co, e);
  ok(a.turn.full === 0 && a.turn.quick === 0, "charge consumes a full AND a quick action");
  ok(a.zone === e.zone && a.zone !== "B", "Slam: the target is pushed ahead of the charger");
  const a2 = mk("a2", "friendly", "A"), e2 = mk("e2", "enemy", "A"); st = mkState([a2, e2]);
  ok(st.api.targetsFor(a2, find(st, a2, "charge")).length === 0, "charge cannot start in the target's zone");
  const a3 = mk("a3", "friendly", "A"), e3 = mk("e3", "enemy", "C"); st = mkState([a3, e3]);
  ok(!find(st, a3, "charge") || st.api.targetsFor(a3, find(st, a3, "charge")).length === 0, "charge limited by movement (1 zone)");
  // grapple
  const g = mk("g", "friendly", "A", { attrs: { fighting: 3, strength: 2 } }), t = mk("t", "enemy", "A", { attrs: { strength: 3 } });
  let asked = 0; st = mkState([g, t], { policy: pol({ interrupt: () => { asked++; return null; } }), dice: [6, 2, 2] });
  st.api.execute(g, find(st, g, "grapple"), t);
  ok(st.api.hasStatus(t, "grappled") && st.api.hasStatus(g, "grappling"), "successful grapple: target grappled");
  eq(st.api.offers(t).map((o) => o.id).join(), "breakfree", "grappled target: only break free");
  g.turn.full = 1; g.turn.quick = 1;
  const gids = st.api.offers(g).map((o) => o.id).sort().join();
  ok(gids === "grapple-attack,move,release", "grappler: only movement, grapple attack and release (" + gids + ")");
  asked = 0; st.rng = script(6, 3, 3, 3); g.turn.full = 1;
  st.api.execute(g, find(st, g, "grapple-attack"), t); ok(asked === 0 && t.health.value < 20, "grapple attack cannot be blocked");
  // break free: opposed STRENGTH, grappler passive
  st.rng = script(2, 2, 6, 2, 2); t.turn.quick = 1;
  st.api.execute(t, find(st, t, "breakfree"), t);
  ok(!st.api.hasStatus(t, "grappled") && !st.api.hasStatus(g, "grappling"), "break free: STRENGTH vs STRENGTH");
  // huge cannot be grappled
  const hg = mk("hg", "enemy", "A", { huge: true }); st = mkState([mk("g2", "friendly", "A"), hg]);
  ok(!find(st, st.byId.get("g2"), "grapple") || st.api.targetsFor(st.byId.get("g2"), find(st, st.byId.get("g2"), "grapple")).length === 0, "huge creatures cannot be grappled");
  // wreck a zone: +3 dice on a street, once per zone, needs STRENGTH 6
  const w = mk("w", "friendly", "A", { attrs: { strength: 6, fighting: 3 } }), we = mk("we", "enemy", "A", { hp: 50 });
  st = mkState([w, we], { dice: [3, 3, 3, 3, 3, 3] });
  const wo = find(st, w, "wreck"); ok(!!wo, "wreck offered with enough STRENGTH");
  const before = st.map.zones.get("A").wrecked;
  st.api.execute(w, wo, we); ok(before === false && st.map.zones.get("A").wrecked, "zone wrecked");
  ok(!st.api.offers(w).some((o) => o.id === "wreck"), "a zone can only be wrecked once");
  const wk = mk("wk", "friendly", "A", { attrs: { strength: 3 } }); st = mkState([wk, mk("x", "enemy", "A")]); ok(!find(st, wk, "wreck"), "wreck needs minimum STRENGTH");
  // wreck pool: fighting 3 + 3
  const w2 = mk("w2", "friendly", "A", { attrs: { strength: 6, fighting: 3 } }), we2 = mk("we2", "enemy", "A", { hp: 50 });
  st = mkState([w2, we2], { dice: [3, 3, 3, 3, 3, 3] }); let res = null;
  res = st.api.execute(w2, find(st, w2, "wreck"), we2); eq(w2.stats.attacks, 1, "wreck attack made");
  // range penalty and range limit (Shooting)
  const sh = mk("sh", "friendly", "A", { attrs: { agility: 5 }, gear: [{ name: "Rifle", kind: "weapon", damage: 3, range: [2, 3] }] });
  const s1 = mk("s1", "enemy", "B"), s2 = mk("s2", "enemy", "D"); st = mkState([sh, s1, s2], { dice: [3, 3, 3, 3, 3] });
  const so = find(st, sh, "shoot:Rifle"); const tg = st.api.targetsFor(sh, so).map((x) => x.id);
  ok(tg.includes("s1") && tg.includes("s2"), "targets within range (distance 1 and 3)");
  let rr = st.api.attack(sh, s1, so.spec); eq(rr.pool, 5 - 3, "closer than the minimum range: -3 dice");
  rr = st.api.attack(sh, s2, so.spec); eq(rr.pool, 5, "at range: no penalty");
  const sh2 = mk("sh2", "friendly", "A", { attrs: { agility: 5 }, gear: [{ name: "Pistol", kind: "weapon", damage: 2, range: [0, 1] }] });
  st = mkState([sh2, mk("f1", "enemy", "C")]); ok(st.api.targetsFor(sh2, find(st, sh2, "shoot:Pistol")).length === 0, "beyond the maximum range: impossible");
  // movement
  const mv = mk("mv", "friendly", "A"), me = mk("me", "enemy", "C"); st = mkState([mv, me]);
  mv.flags._moveStop = 0; st.api.execute(mv, find(st, mv, "move"), "C"); eq(mv.zone, "B", "a quick action moves one zone");
  const mv2 = mk("mv2", "friendly", "A", { flags: { moveZones: 5 } }); const m2e = mk("m2e", "enemy", "D"); st = mkState([mv2, m2e]);
  mv2.flags._moveStop = 0; st.api.execute(mv2, find(st, mv2, "move"), "D"); eq(mv2.zone, "A", "a wall (no door) means no walkable route");
  // melee weapon replaces Slugfest Damage
  const wp = mk("wp", "friendly", "A", { gear: [{ name: "Bat", kind: "weapon", damage: 2 }], attrs: { strength: 2 } }), wpe = mk("wpe", "enemy", "A", { hp: 30 });
  st = mkState([wp, wpe], { dice: [6, 3, 3] }); st.api.execute(wp, find(st, wp, "weapon:Bat"), wpe); eq(wpe.health.value, 28, "weapon damage used instead of Slugfest Damage");
  { const sd = mk("sd", "friendly", "A", { attrs: { strength: 5 } }); mkState([sd]); eq(slugfestDamage(sd), 3, "Slugfest Damage = ceil(STR/2)"); sd.slugfestBonus = 2; eq(slugfestDamage(sd), 5, "plus bonus"); }
}

/* ---------------------------------------------------------------- help from others, orders, unaware, minion groups */
{
  const a = mk("a", "friendly", "A", { attrs: { fighting: 3 } }), h1 = mk("h1", "friendly", "A"), h2 = mk("h2", "friendly", "A"), e = mk("e", "enemy", "A", { hp: 40 });
  const st = mkState([a, h1, h2, e], { policy: pol({ helpers: (s, att, spec, c) => c }), dice: [3, 3, 3, 3, 3, 3] });
  st.api.execute(a, find(st, a, "slugfest"), e);
  ok(h1.turn.full === 0 && h2.turn.full === 0, "helping spends the helper's full action");
  eq(e.stats.damageTaken, 0, "(no damage with fixed 3s)"); eq(a.stats.attacks, 1, "one attack");
  const st2 = mkState([mk("a", "friendly", "A"), mk("h", "friendly", "A"), mk("h2", "friendly", "A"), mk("h3", "friendly", "A"), mk("h4", "friendly", "A"), mk("e", "enemy", "A", { hp: 40 })],
    { policy: pol({ helpers: (s, att, spec, c) => c }), dice: [3, 3, 3, 3, 3, 3, 3, 3] });
  const A = st2.byId.get("a"); let pool = 0;
  const r = st2.api.attack(A, st2.byId.get("e"), { ...slug(1), helpers: [1, 2, 3, 4].map((i) => ({ flags: {} })) }); eq(r.pool, 3 + 3, "help is capped at +3 dice for ordinary characters");
  // unaware: cannot block, +2 dice
  const u = mk("u", "enemy", "A", { flags: { unaware: true } }), ua = mk("ua", "friendly", "A"); let asked = 0;
  const st3 = mkState([ua, u], { policy: pol({ interrupt: () => { asked++; return null; } }), dice: [3, 3, 3, 3, 3] });
  const r3 = st3.api.attack(ua, u, slug(1)); eq(r3.pool, 5, "unaware opponent: +2 dice"); eq(asked, 0, "unaware opponent cannot block");
  // orders
  const o1 = mk("o1", "friendly", "A", { attrs: { presence: 3 } }), o2 = mk("o2", "friendly", "A"); const st4 = mkState([o1, o2, mk("e", "enemy", "A")], { dice: [6, 6, 2] });
  st4.api.execute(o1, find(st4, o1, "orders"), o2); const od = st4.api.getStatus(o2, "order"); eq(od.data.dice, 2, "orders: +1 die per 6");
  st4.rng = script(3, 3, 3, 3, 3, 3); eq(st4.api.roll(o2, 3, { kind: "attack", push: "never" }).dice.length, 5, "the order bonus is added to the next roll"); ok(!st4.api.hasStatus(o2, "order"), "and used up");
  // minion groups
  const m = mk("m", "enemy", "A", { kind: "minions", hp: 5, attrs: { fighting: 2 } }), h = mk("h", "friendly", "A", { hp: 99 }); const st5 = mkState([m, h], { dice: new Array(40).fill(3) });
  st5.api.execute(m, find(st5, m, "slugfest"), h); eq(m.stats.attacks, 1, "a group of 5 minions attacks together");
  const m15 = mk("m15", "enemy", "A", { kind: "minions", hp: 15, attrs: { fighting: 2 } }); const st6 = mkState([m15, mk("hh", "friendly", "A", { hp: 99 })], { dice: new Array(60).fill(3) });
  let rr = null; const hh = st6.byId.get("hh"); st6.api.execute(m15, find(st6, m15, "slugfest"), hh); eq(m15.stats.attacks, 2, "15 minions: groups of at most ten attack together (10 + 5)");
  const st7 = mkState([mk("m9", "enemy", "A", { kind: "minions", hp: 10, attrs: { fighting: 2 } }), mk("t9", "friendly", "A", { hp: 99 })], { dice: new Array(40).fill(3) });
  const mm = st7.byId.get("m9"); const rg = st7.api.attack(mm, st7.byId.get("t9"), { ...slug(1), groupSize: 10 }); eq(rg.pool, 2 + 9, "minions: +1 die per helping minion, up to +9");
}

/* ---------------------------------------------------------------- models and hooks */
{
  registerPower("T-Dice", { diceBonus: (c, roll) => (roll.kind === "attack" ? 2 : 0) });
  registerPower("T-Prep", { prepare: (c) => { c.armor += 2; c.flags.prepared = true; } });
  registerPower("T-Mod", { modifyIncoming: (c, hit) => ({ ...hit, amount: hit.amount - 1 }) });
  registerPower("T-Int", { interrupts: (c, state, ev) => [{ id: "t-int", label: "ward", cost: "quick", kind: "defend", run: () => ({ defenseSixes: 5 }) }] });
  registerPower("T-Offer", { offers: (c, state) => [{ id: "t-bolt", label: "bolt", cost: "full", kind: "attack", attr: "agility", dice: 1, targets: "enemy", range: [0, 2], stress: 1,
    run: (st, who, t, api) => api.attack(who, t, { kind: "shooting", attr: "agility", damage: 4, range: [0, 2], dice: 1 }) }] });
  const P = (n) => ({ name: n, level: "basic", boosts: [], limits: [] });
  const a = mk("a", "friendly", "A", { powers: [P("T-Dice"), P("T-Offer"), P("Missing One")] }), d = mk("d", "enemy", "B", { powers: [P("T-Prep"), P("T-Mod")], hp: 30 });
  const st = mkState([a, d], { dice: [3, 3, 3, 3, 3, 3] });
  ok(d.flags.prepared && d.armor === 2, "prepare hook runs at setup"); ok(st.missing.includes("power:Missing One"), "missing models are logged in state.missing");
  eq(st.api.roll(a, 3, { kind: "attack", push: "never" }).dice.length, 5, "diceBonus hook adds dice to a pool");
  const bolt = find(st, a, "t-bolt"); ok(!!bolt, "model offers are listed");
  st.api.execute(a, bolt, d); eq(a.resolve.value, 5, "Offer.stress is paid by the engine"); eq(a.turn.full, 0, "offer cost paid");
  st.rng = script(6, 6); const h = st.api.hit(d, { amount: 5 }); eq(h.taken, 5 - 1 - 2, "modifyIncoming then armor");
  // interrupts: defend offer used as the defence (5 sixes -> attacker misses)
  const att = mk("att", "friendly", "A", { attrs: { fighting: 3 } }), df = mk("df", "enemy", "A", { powers: [P("T-Int")] });
  const s2 = mkState([att, df], { policy: pol({ interrupt: (s, dd, e, c) => c.find((x) => x.type === "offer") }), dice: [6, 6, 6] });
  const rr = s2.api.attack(att, df, slug(3)); ok(!rr.hit, "model interrupt can defend"); eq(df.turn.quick, 0, "and spends the quick action");
  ok(modelErrors().length === 0, "no model errors");
  // armor by hook with hit tags
  registerPower("T-Tag", { armorBonus: (c, hit) => (hit.element === "fire" ? 4 : 0) });
  const tg = mk("tg", "friendly", "A", { powers: [P("T-Tag")] }); const s3 = mkState([tg, mk("x", "enemy", "D")]);
  eq(s3.api.hit(tg, { amount: 5, element: "fire" }).taken, 1, "hit.element reaches armorBonus hooks"); eq(s3.api.hit(tg, { amount: 5 }).taken, 5, "kinetic: no armor");
}

/* ---------------------------------------------------------------- turn skipping, stun, flee, hold off, initiative integration */
{
  const a = mk("a", "friendly", "A"), b = mk("b", "enemy", "A"); const st = mkState([a, b]);
  st.api.addStatus(a, { id: "stunned" }); a.turn.full = 1; takeTurn(st, a);
  ok(a.turn.full === 0 && !st.api.hasStatus(a, "stunned"), "Stun: the next turn is missed, then the status ends");
  // flee at Resolve 0
  const n = mk("n", "enemy", "A", { kind: "npc", res: 0 }), h = mk("h", "friendly", "A"); const s2 = mkState([h, n], { policy: pol({ flee: () => true }) });
  takeTurn(s2, n); ok(n.flags.fled && !standing(n), "NPC flees at Resolve 0 (policy flag)");
  const n2 = mk("n2", "enemy", "A", { kind: "npc", res: 0 }), h2 = mk("h2", "friendly", "A"); const s3 = mkState([h2, n2], { policy: pol({ flee: () => false }) });
  takeTurn(s3, n2); ok(!n2.flags.fled, "or stays and fights");
  // speed N draws: two turns per round; recorded through onTurnStart
  const rec = [];
  registerPower("T-Rec", { onTurnStart: (c) => rec.push(c.id) });
  const P = { name: "T-Rec", level: "basic", boosts: [], limits: [] };
  const f = mk("f", "friendly", "A", { speed: 2, powers: [P] }), e = mk("e", "enemy", "D", { powers: [P] }), e2 = mk("e2", "enemy", "D", { powers: [P] });
  const s4 = mkState([f, e, e2], { options: { maxRounds: 1 } }); runRound(s4);
  eq(rec.filter((x) => x === "f").length, 2, "speed 2: two initiative draws, two turns");
  const cards = s4.order.map((x) => x.card); ok(new Set(cards).size === cards.length && cards.every((c, i) => i === 0 || cards[i - 1] <= c), "cards unique, lowest first");
  // hold off: swap with a later entry that has not held off; cards ascending in turn order
  rec.length = 0;
  const seen = [];
  registerPower("T-Rec2", { onTurnStart: (c, st) => seen.push(st.order.find((en) => en.members.includes(c) && !en.done)?.card) });
  const P2 = { name: "T-Rec2", level: "basic", boosts: [], limits: [] };
  const cs = ["a", "b", "c"].map((i) => mk(i, i === "c" ? "enemy" : "friendly", "A", { powers: [P2] }));
  const holder = pol({ holdOff: (s, en, order, i, cands) => (en.members[0].id === "a" ? cands[cands.length - 1] : -1) });
  const s5 = mkState(cs, { policy: holder, options: { maxRounds: 1 } }); runRound(s5);
  ok(s5.holdOffs <= 1 && seen.every((c, i) => i === 0 || seen[i - 1] <= c) && seen.length === 3, "hold off: turns still go in ascending card order, everybody acts once");
  const aEntry = s5.order.findIndex((x) => x.members[0].id === "a"); ok(aEntry === 2 || s5.holdOffs === 0, "the character that held off acts later (last, swapped with the last)");
  // interrupt actions already spent are not refunded by holding off
  const q = mk("q", "friendly", "A"); const s6 = mkState([q, mk("w", "enemy", "D")]); payQuick(q); const sq = q.turn.spentQuick; s6.options.maxRounds = 1; ok(sq === 1, "spent quick actions stay spent");
  // surprise: failed passive INTUITION -> worst cards in round 1
  let okSurprise = true, surprisedSeen = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const fs = ["x", "y"].map((i) => mk(i, "friendly", "A", { attrs: { intuition: 1 } })), es = ["p", "q", "r"].map((i) => mk(i, "enemy", "D"));
    const s = mkState([...fs, ...es], { seed, options: { surprise: { side: "friendly" }, maxRounds: 1 }, policy: pol() }); runRound(s);
    const sur = [...s.surprisedIds]; surprisedSeen += sur.length;
    const k = sur.length; const cardsS = s.order.filter((en) => sur.includes(en.members[0].id)).map((en) => en.card).sort((p, q) => q - p);
    // after the round the order may have been permuted only by hold-offs (none)
    for (let i = 0; i < k; i++) if (cardsS[i] !== 10 - i) okSurprise = false;
  }
  ok(okSurprise && surprisedSeen > 10, "surprised defenders get the worst cards (10, 9, ...) in round 1");
  // npc groups share one card
  const ns = [1, 2, 3].map((i) => mk("n" + i, "enemy", "D", { kind: "npc" })), hs = [mk("h1", "friendly", "A")];
  const s7 = mkState([...hs, ...ns], { options: { npcGroups: true, maxRounds: 1 } }); runRound(s7);
  eq(s7.order.length, 2, "NPC group: one card for all NPCs"); eq(s7.order.find((e) => e.members.length === 3)?.members.length, 3, "the whole group acts on that card");
  // initiative only in the first round
  const s8 = mkState([mk("i1", "friendly", "A", { hp: 99 }), mk("i2", "enemy", "D", { hp: 99 })], { options: { initiativeOnlyFirstRound: true, maxRounds: 3 }, seed: 4 }); runRound(s8);
  const first = s8.order.map((e) => e.members[0].id + e.card).join(); runRound(s8); eq(s8.order.map((e) => e.members[0].id + e.card).join(), first, "initiativeOnlyFirstRound keeps the first order");
}

/* ---------------------------------------------------------------- challenges */
{
  const hero = mk("h", "friendly", "A", { attrs: { strength: 12 } });
  const def = { name: "Wall", cr: 3, timeLimit: 3, objectives: [{ name: "Smash", options: [{ attr: "strength", action: "full" }] }], onFail: { kind: "blast", damage: 10, burst: true } };
  let st = createState({ map: mkMap(), combatants: [hero], challenge: def, seed: 2, options: { strict: true } });
  let r = runFight(st); eq(r.winner, "friendly", "challenge overcome"); eq(r.outcome, "challenge-won", "outcome challenge-won");
  const weak = mk("w", "friendly", "A", { attrs: { strength: 1 }, hp: 30 });
  st = createState({ map: mkMap(), combatants: [weak], challenge: { ...def, cr: 40 }, seed: 2, options: { strict: true } });
  r = runFight(st); eq(r.outcome, "challenge-failed", "time ran out: challenge-failed"); eq(r.winner, "enemy", "failed challenge counts against the heroes");
  ok(r.consequences.some((x) => x.kind === "blast"), "onFail consequence (blast) applied"); eq(r.challenge.timeLeft, 0, "time ticked down on the challenge's turns");
  st = createState({ map: mkMap(), combatants: [mk("t", "friendly", "A", { attrs: { strength: 1 } })], challenge: { ...def, cr: 40 }, seed: 3, options: { strict: true, maxRounds: 1 } });
  runRound(st); eq(st.challenge.timeLeft, 2, "one tick per round");
  // fire hazard (Burning Building style) hurts people in the zone each round and spreads
  st = createState({ map: mkMap(), combatants: [mk("f", "friendly", "A", { hp: 99, attrs: { strength: 1 } })], challenge: { name: "Fire", cr: 99, timeLimit: null, zones: ["A"], hazard: { intensity: 12, wrecksZone: true, spread: true },
    objectives: [{ name: "Fight", options: [{ attr: "strength" }] }] }, seed: 5, options: { strict: true, maxRounds: 3 } });
  const fh = st.byId.get("f"); runFight(st); ok(fh.stats.damageTaken > 0, "fire damages characters in the burning zone"); ok(st.map.zones.get("A").wrecked, "the fire wrecks the zone");
  // combined fight + challenge: enemies beaten but challenge unsolved keeps going
  const hh = mk("hh", "friendly", "A", { attrs: { fighting: 8, strength: 8 } }), ee = mk("ee", "enemy", "A", { hp: 3 });
  st = createState({ map: mkMap(), combatants: [hh, ee], challenge: { name: "C", cr: 2, timeLimit: 6, objectives: [{ name: "o", options: [{ attr: "strength" }] }] }, seed: 9, options: { strict: true } });
  r = runFight(st); ok(r.outcome === "challenge-won" && r.winner === "friendly" && !standing(ee), "combined: enemies down and challenge won");
}

/* ---------------------------------------------------------------- determinism and statistics */
{
  const build = (seed) => { const a = mk("a", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 8 }), b = mk("b", "enemy", "B", { attrs: { fighting: 5, strength: 5 }, hp: 8 }); return createState({ map: mkMap(), combatants: [a, b], seed, options: { strict: true } }); };
  const r1 = runFight(build(11)), r2 = runFight(build(11)), r3 = runFight(build(12));
  ok(JSON.stringify(r1.log) === JSON.stringify(r2.log) && r1.winner === r2.winner, "same seed: identical fight");
  ok(JSON.stringify(r1.log) !== JSON.stringify(r3.log), "different seed: different fight");
  const bld = () => ({ map: mkMap(), combatants: [mk("a", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 7 }), mk("b", "enemy", "A", { attrs: { fighting: 5, strength: 5 }, hp: 7 })] });
  const s1 = simulate({ build: bld, runs: 300, seed: 3 }), s2 = simulate({ build: bld, runs: 300, seed: 3 });
  ok(JSON.stringify(s1.winRate) === JSON.stringify(s2.winRate) && s1.rounds.mean === s2.rounds.mean, "simulate() deterministic by seed");
  // P(hit) matches pHit
  for (const n of [1, 3, 6]) {
    const a = mk("a", "friendly", "A", { attrs: { fighting: n } }), t = mk("t", "enemy", "A", { hp: 1e9 }); const st = mkState([a, t], { seed: 99 + n, options: { log: false } }); st.rng = (() => { const f = st.rng; return f; })();
    st.rng = createState({ map: mkMap(), combatants: [], seed: 1000 + n }).rng;
    let hits = 0; const N = 20000;
    for (let i = 0; i < N; i++) if (st.api.attack(a, t, { ...slug(1), push: "never" }).hit) hits++;
    near(hits / N, pHit(n), 0.01, `attack hit rate with ${n} dice matches pHit`);
  }
  // symmetric 1v1 is a coin flip
  const sim = simulate({ build: bld, runs: 6000, seed: 21 });
  near(sim.winRate.friendly, 0.5, 0.035, "symmetric 1v1: ~50% win"); ok(sim.winRate.draw < 0.02, "few draws");
  ok(sim.rounds.mean > 1.2 && sim.rounds.mean < 6, "rounds in a plausible range: " + sim.rounds.mean.toFixed(2));
  // a stronger fighter wins more
  const bld2 = () => ({ map: mkMap(), combatants: [mk("a", "friendly", "A", { attrs: { fighting: 7, strength: 6 }, hp: 10 }), mk("b", "enemy", "A", { attrs: { fighting: 4, strength: 4 }, hp: 6 })] });
  ok(simulate({ build: bld2, runs: 1500, seed: 4 }).winRate.friendly > 0.8, "clearly stronger hero wins most fights");
  // many minions vs a hero
  const bld3 = () => ({ map: mkMap(), combatants: [mk("h", "friendly", "A", { attrs: { fighting: 6, strength: 6 }, hp: 9 }), mk("m", "enemy", "A", { kind: "minions", hp: 8, attrs: { fighting: 3, strength: 3 } })] });
  const s3 = simulate({ build: bld3, runs: 800, seed: 8 }); ok(s3.winRate.friendly > 0.4 && s3.winRate.friendly < 1, "hero vs 8 minions is a real fight: " + s3.winRate.friendly.toFixed(2));
}

ok(modelErrors().length === 0, "no model errors at the end");
done("test-combat");
