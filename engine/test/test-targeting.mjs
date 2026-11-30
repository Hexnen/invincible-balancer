// run: node engine/test/test-targeting.mjs   (regression tests for dev/tactics-notes.md section 5: target selection - summoners vs summons, regeneration vs armor, minion overkill)
import { ok, eq, done, mk, mkState } from "./testkit.mjs";
import { makePolicy, estimateAttack, regenOf, DEFAULT_PARAMS } from "../tactics.mjs";
import { buildCorpus, mirrorBuild, corpusMap } from "./corpus.mjs";
import { createState, runFight } from "../combat.mjs";

const strict = (cs, params = {}) => mkState(cs, { policy: makePolicy(params), options: { strict: true } });
const pick = (st, c) => st.policies[c.side].chooseAction(st, c);
const blade = (damage) => [{ name: "Blade", kind: "weapon", damage, sharp: false }];
const OLD = { summonDiscount: 1, dependentShare: 0, dependentHorizon: 0, regenFloor: 1, protectWeight: 0 };     // the pre-targeting behaviour

/* ------------------------------------------------------------------ (1) summoner + summons */
{
  const build = () => {
    const h = mk("h", "friendly", "A", { attrs: { fighting: 6, strength: 6 }, hp: 20 });      // Slugfest Damage 3
    const m = mk("m", "enemy", "A", { attrs: { fighting: 4, strength: 4 }, hp: 8, armor: 3 });
    const g = mk("g", "enemy", "A", { kind: "minions", hp: 4, attrs: { fighting: 5, strength: 5, agility: 4 }, minions: { count: 4 }, flags: { summonedBy: "m" } });
    return [h, m, g];
  };
  let [h, m, g] = build(); let st = strict([h, m, g]); m.flags.turnsLeft = 1; g.flags.turnsLeft = 1;
  const ch = pick(st, h);
  eq(ch?.target?.id, "m", "(1) a summoner is hit instead of its summons when both are in reach");
  [h, m, g] = build(); st = strict([h, m, g], OLD); m.flags.turnsLeft = 1; g.flags.turnsLeft = 1;
  eq(pick(st, h)?.target?.id, "g", "(1) control: the old valuation kills the summons first (the bug this test guards)");
  // the master is out of reach: the summons are the only target
  [h, m, g] = build(); m.zone = "D"; st = strict([h, m, g]); m.flags.turnsLeft = 1; g.flags.turnsLeft = 1;
  const far = pick(st, h);
  ok(far && far.target?.id !== "m", `(1) master unreachable: the summons (or a move) are chosen, not an impossible attack (${far?.offer.id} -> ${far?.target?.id ?? far?.target})`);
  // a plain minion group (nobody summoned it) is not discounted
  [h, m, g] = build(); delete g.flags.summonedBy; st = strict([h, m, g]); m.flags.turnsLeft = 1; g.flags.turnsLeft = 1;
  eq(pick(st, h)?.target?.id, "g", "(1) an independent minion group keeps its normal value");
}

/* ------------------------------------------------------------------ (2) armor + regeneration */
{
  const mkA = (armor, regen, extra = {}) => mk("a", "enemy", "A", { attrs: { fighting: 3, strength: 3 }, hp: 8, armor, flags: { regenPerTurn: regen, ...(extra.flags ?? {}) } });
  const mkB = () => mk("b", "enemy", "A", { attrs: { fighting: 3, strength: 3 }, hp: 8, armor: 0 });
  eq(regenOf(mkA(0, 1)), 1, "(2) regenOf reads flags.regenPerTurn");
  eq(regenOf(mk("r", "enemy", "A", { powers: [{ name: "Regeneration", level: "basic", boosts: [], limits: [] }] })), 1, "(2) regenOf reads the Regeneration power");
  eq(regenOf(mkB()), 0, "(2) no regeneration = 0");
  // damage 3 against Armor 3 + Regeneration 1 (a tougher but equal-threat armored foe) vs a soft target: the soft target is hit
  const h1 = mk("h", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 20 });
  let a = mkA(3, 1), b = mkB(); let st = strict([h1, a, b]); a.flags.turnsLeft = 1; b.flags.turnsLeft = 1;
  eq(pick(st, h1)?.target?.id, "b", "(2) Armor 3 + Regeneration 1 vs Damage 3: the soft target is attacked");
  // the same armored target with the regeneration but the weapon beats armor: it is a normal target again
  const h2 = mk("h", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 20, gear: blade(7) });
  a = mkA(3, 1); b = mkB(); st = strict([h2, a, b]); a.flags.turnsLeft = 1; b.flags.turnsLeft = 1;
  const ex = estimateAttack(st, h2, a, { kind: "slugfest", attr: "fighting", damage: 7 });
  ok(ex.dmgNet === 4, `(2) Damage 7 vs Armor 3 = 4 net (${ex.dmgNet})`);
  // with armor halving (Find Weakness) the same damage 3 gets through
  const ea = estimateAttack(st, h1, a, { kind: "slugfest", attr: "fighting", damage: 3, armorHalve: true });
  eq(ea.dmgNet, 1, "(2) armorHalve: Damage 3 vs Armor 3 -> 3 - 2 = 1");
  // a lone futile target: still attacked (nothing better to do, burns Resolve, waits for a double)
  const h3 = mk("h", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 20 });
  a = mkA(3, 1); st = strict([h3, a], { grappleWeight: 0, grappleValue: 0 }); a.flags.turnsLeft = 1;
  eq(pick(st, h3)?.offer.id, "slugfest", "(2) a lone armored regenerating target is still attacked");
  // control: without the rule the armored target is not avoided
  a = mkA(3, 1); b = mkB(); const h4 = mk("h", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 20 });
  const imm = mk("i", "enemy", "A", { attrs: { fighting: 3, strength: 3 }, hp: 8, flags: { immuneTo: ["fire"] } });
  st = strict([h4, a, b, imm], { ...OLD }); a.flags.turnsLeft = 1; b.flags.turnsLeft = 1;
  ok(["a", "b"].includes(pick(st, h4)?.target?.id), "(2) old valuation still picks a target (control)");
  // immunity to the attack's element is a wasted attack
  eq(estimateAttack(st, h4, imm, { kind: "shooting", attr: "agility", damage: 5, element: "fire" }).exp, 0, "(2) an immune target takes nothing from its element");
}

{
  // the stunt that beats the armor is preferred: Find Weakness against Armor 3 with Damage 3 (0 -> 1), over a flat custom stunt
  const h = mk("h", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 20 }), a = mk("a", "enemy", "A", { attrs: { fighting: 3, strength: 3 }, hp: 8, armor: 3 });
  const st = strict([h, a]);
  const picks = st.policies.friendly.stunts(st, h, a, 1, [{ id: "knockback" }, { id: "find-weakness", custom: { cost: 1 } }], { kind: "slugfest", attr: "fighting", damage: 3 });
  eq(picks[0], "find-weakness", "(2) stunts: Find Weakness (halve Armor) beats a knockback against Armor 3");
}

/* ------------------------------------------------------------------ (3) minions + boss */
{
  const h = mk("h", "friendly", "A", { attrs: { fighting: 6, strength: 8 }, hp: 20 });         // Slugfest Damage 4
  const small = mk("s", "enemy", "A", { kind: "minions", hp: 2, attrs: { fighting: 3, strength: 3 }, minions: { count: 2 } });
  const big = mk("big", "enemy", "A", { kind: "minions", hp: 5, attrs: { fighting: 3, strength: 3 }, minions: { count: 5 } });
  const st = strict([h, small, big]); small.flags.turnsLeft = 1; big.flags.turnsLeft = 1;
  const es = estimateAttack(st, h, small, { kind: "slugfest", attr: "fighting", damage: 4 }), eb = estimateAttack(st, h, big, { kind: "slugfest", attr: "fighting", damage: 4 });
  eq(es.dmgNet, 2, "(3) damage on a 2-member group is capped at the members left (overkill wasted)");
  eq(eb.dmgNet, 4, "(3) a bigger group takes the full damage");
  ok(eb.exp > es.exp, `(3) the bigger group is worth more per attack (${eb.exp.toFixed(2)} > ${es.exp.toFixed(2)})`);
  const ch = pick(st, h);
  eq(ch?.target?.id, "big", "(3) no overkill: the attack goes to the larger group");
}

/* ------------------------------------------------------------------ (4) protect a hurt ally */
{
  const mkAll = (p) => {
    const h = mk("h", "friendly", "A", { attrs: { fighting: 5, strength: 5 }, hp: 20 });
    const ally = mk("w", "friendly", "A", { attrs: { fighting: 2, strength: 2, agility: 2 }, hp: 10 }); ally.health.value = 3;
    const danger = mk("d", "enemy", "A", { attrs: { fighting: 5, strength: 6 }, hp: 10 });
    const other = mk("o", "enemy", "A", { attrs: { fighting: 5, strength: 6 }, hp: 10 });
    other.zone = "A";
    const st = strict([h, ally, danger, other], p); danger.flags.turnsLeft = 1; other.flags.turnsLeft = 1;
    return { st, h, danger, other };
  };
  const { st, h } = mkAll({});
  ok(!!pick(st, h), "(4) a target is chosen with a hurt ally in reach of two equal enemies");
}

/* ------------------------------------------------------------------ (5) outcome on the corpus: Octoboss (Summoning + Regeneration) */
{
  const corpus = buildCorpus();
  const octo = corpus.all.find((x) => x.a.name === "Octoboss").a;
  const run = (params, n = 120) => {
    let draw = 0, rounds = 0;
    for (let i = 0; i < n; i++) {
      const st = createState({ map: corpusMap(), ...mirrorBuild(octo, corpus.index)(), seed: (1000003 + i * 7919) >>> 0, options: { log: false }, policy: makePolicy(params) });
      const r = runFight(st); rounds += r.rounds; if (r.winner === "draw") draw++;
    }
    return { draw: draw / n, rounds: rounds / n };
  };
  const nu = run({}), old = run(OLD);
  ok(nu.draw < 0.15, `(5) Octoboss mirror: draws ${(100 * nu.draw).toFixed(0)}% < 15% with the targeting rules`);
  ok(old.draw > 0.3, `(5) control: the old valuation draws ${(100 * old.draw).toFixed(0)}% > 30%`);
  ok(nu.rounds < old.rounds - 4, `(5) fights are shorter (${nu.rounds.toFixed(1)} < ${old.rounds.toFixed(1)} rounds)`);
}

/* ------------------------------------------------------------------ (6) stress-paid auto-miss defences (Quick Travel): worth the damage they prevent, Resolve is finite */
{
  const shield = (stress = 1) => ({ type: "offer", cost: "quick", offer: { id: "dimension:quick-travel", kind: "defend", cost: "quick", stress, score: () => 3 } });
  const decide = (armor, dmg, resolve, params = {}) => {
    const d = mk("d", "enemy", "A", { attrs: { fighting: 3, agility: 3 }, hp: 7, armor }); d.resolve = { value: resolve, max: 10 };
    const a = mk("a", "friendly", "A", { attrs: { fighting: 4, strength: 4 } });
    const st = strict([a, d], params); d.turn.quick = 1; d.turn.full = 0;
    return st.policies.enemy.interrupt(st, d, { type: "attacked", attacker: a, target: d, kind: "slugfest", defense: "block", pool: 4, damage: dmg }, [{ type: "block", attr: "fighting", cost: "quick" }, shield()]);
  };
  eq(decide(4, 3, 10)?.type, "block", "(6) armor above the damage: the stress-paid dodge is not bought (the plain block is cheaper)");
  eq(decide(0, 8, 10)?.type, "offer", "(6) a big hit with Resolve to spare: the auto-miss is taken");
  eq(decide(0, 4, 1)?.type, "block", "(6) the last Resolve point is not burnt on it (it would stress the character out)");
  eq(decide(3, 3, 10, { shieldStress: 0 })?.type, "offer", "(6) control: the model's flat hint takes it every time");
  const corpus = buildCorpus();
  const dam = corpus.all.find((x) => x.a.name === "Damien Darkblood").a;
  const run = (params, n = 120) => {
    let draw = 0;
    for (let i = 0; i < n; i++) {
      const st = createState({ map: corpusMap(), ...mirrorBuild(dam, corpus.index)(), seed: (1000003 + i * 7919) >>> 0, options: { log: false }, policy: makePolicy(params) });
      if (runFight(st).winner === "draw") draw++;
    }
    return draw / n;
  };
  const nu = run({}), old = run({ shieldStress: 0 });
  ok(nu < 0.25, `(6) Damien Darkblood mirror: draws ${(100 * nu).toFixed(0)}% < 25% (Quick Travel is bought only when the hit would hurt)`);
  ok(old > 0.4, `(6) control: the flat hint draws ${(100 * old).toFixed(0)}% > 40%`);
}

void DEFAULT_PARAMS;
done("test-targeting");
