// run: node engine/tools/demo-combat.mjs   Bulletproof-style hero (+ ally) vs a villain, hand-built combatants, no effect models
import { simulate } from "../sim.mjs";
import { makeMap } from "../zones.mjs";
import { createState, runFight } from "../combat.mjs";

const map = () => makeMap([{ id: "street", terrain: "street" }, { id: "roof", terrain: "office" }, { id: "alley", terrain: "street" }],
  [{ a: "street", b: "roof" }, { a: "roof", b: "alley" }]);
const hero = (id, side, zone, a, hp, res, extra = {}) => ({ id, name: id, side, kind: "hero", attrs: a, health: { value: hp, max: hp }, resolve: { value: res, max: res }, zone, ...extra });
const build = () => ({
  map: map(),
  combatants: [
    hero("Bulletproof", "friendly", "street", { fighting: 6, agility: 4, strength: 7, reason: 3, intuition: 4, presence: 5 }, 9, 6, { armor: 2 }),
    hero("Atom Eve", "friendly", "street", { fighting: 3, agility: 5, strength: 4, reason: 5, intuition: 4, presence: 4 }, 6, 7,
      { gear: [{ name: "Energy bolt", kind: "weapon", damage: 3, range: [0, 3], sharp: false }] }),
    hero("Tether Tyrant", "enemy", "alley", { fighting: 6, agility: 4, strength: 6, reason: 4, intuition: 3, presence: 4 }, 8, 6, { armor: 1 }),
    { ...hero("Goon", "enemy", "alley", { fighting: 2, agility: 2, strength: 3, reason: 2, intuition: 2, presence: 2 }, 5, 2), kind: "minions", minions: { count: 5 } },
  ],
});
const r = simulate({ build, runs: 5000, seed: 2026 });
console.log("heroes win", (r.winRate.friendly * 100).toFixed(1) + "% +-" + (r.winCI95 * 100).toFixed(1), "| villains", (r.winRate.enemy * 100).toFixed(1) + "%", "| draws", (r.winRate.draw * 100).toFixed(1) + "%");
console.log("rounds mean", r.rounds.mean.toFixed(2), "sd", r.rounds.sd.toFixed(2), "hist", JSON.stringify(r.rounds.hist));
console.log("health lost per fight", JSON.stringify(r.healthLost));
for (const [id, b] of Object.entries(r.byId)) console.log(id.padEnd(14), "P(out)", b.pOut.toFixed(2), "P(dead)", b.pDead.toFixed(3), "P(dying)", b.pDying.toFixed(3), "health lost", b.healthLost.toFixed(1), "dmg dealt", b.damageDealt.toFixed(1));
console.log("\nsample fight:");
const st = createState({ ...build(), seed: 7 }); const one = runFight(st);
console.log(one.log.slice(0, 18).join("\n"), "\n...", one.winner, "after", one.rounds, "rounds");
