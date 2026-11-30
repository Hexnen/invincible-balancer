/* The A/B item table of the mod/talents suite: key, scenario, subject with the item, same subject without it, expectation. */
import { POW } from "./mt-kit.mjs";

const pw = (name, level = "basic", boosts = [], limits = [], extra) => ({ powers: [POW(name, level, boosts, limits, extra)] });
const tl = (...t) => ({ talents: t });
const gr = (...g) => ({ gear: g.map((n) => ({ name: n, kind: n.includes("vest") || n.includes("gear") || n.includes("armor") ? "armor" : "weapon" })) });
const dbk = (name, note) => ({ drawbacks: [{ name, note }] });

/* expect: "benefit" (item must beat the baseline), "harm" (must not beat it), "neutral" (no combat effect expected; only reported) */
const RAW = [
  // ---- movement: a melee hero against a hunting-rifle shooter 8 zones away
  ...["Flight", "Leaping", "Super-Speed", "Teleportation", "Burrowing", "Swinging"].flatMap((n) => ["basic", "major", "massive"].map((lv) => ({ key: `power:${n}`, label: `${n} ${lv}`, scen: "chase", with: pw(n, lv), without: {}, expect: "benefit" }))),
  ...["Flight", "Teleportation", "Burrowing", "Super-Speed"].map((n) => ({ key: `power:${n}`, label: `${n} basic, wall in the way`, scen: "walled", with: pw(n, "basic"), without: {}, expect: "benefit" })),
  { key: "power:Intangibility", label: "Intangibility, wall in the way (phase-walk)", scen: "walledNear", with: pw("Intangibility"), without: {}, expect: "benefit" },
  { key: "power:Swimming", label: "Swimming basic (all water)", scen: "swim", with: pw("Swimming", "basic"), without: {}, expect: "benefit" },
  { key: "boost:Fast Swimmer", label: "Swimming + Fast Swimmer", scen: "swim", with: pw("Swimming", "basic", ["Fast Swimmer"]), without: pw("Swimming", "basic"), expect: "benefit" },
  { key: "boost:Fast Swinging", label: "Swinging + Fast Swinging", scen: "chase", with: pw("Swinging", "basic", ["Fast Swinging"]), without: pw("Swinging", "basic"), expect: "benefit" },
  { key: "boost:Elongated Stride", label: "Elongation + Elongated Stride", scen: "chase", with: pw("Elongation", "basic", ["Elongated Stride"]), without: pw("Elongation", "basic"), expect: "benefit" },
  { key: "boost:Tunneling", label: "Burrowing + Tunneling (followers)", scen: "chase", with: pw("Burrowing", "basic", ["Tunneling"]), without: pw("Burrowing", "basic"), expect: "neutral" },
  { key: "boost:Untouchable Speed", label: "Super-Speed major + Untouchable Speed", scen: "duel", with: pw("Super-Speed", "major", ["Untouchable Speed"]), without: pw("Super-Speed", "major"), expect: "weak" },
  { key: "boost:Quick Teleport", label: "Teleportation major + Quick Teleport", scen: "duel", with: pw("Teleportation", "major", ["Quick Teleport"]), without: pw("Teleportation", "major"), expect: "weak" },
  { key: "boost:Teleport Allies", label: "Teleportation + Teleport Allies", scen: "team", with: pw("Teleportation", "basic", ["Teleport Allies"]), without: pw("Teleportation", "basic"), expect: "neutral" },
  { key: "power:Adhesion", label: "Adhesion", scen: "duel", with: pw("Adhesion"), without: {}, expect: "neutral" },
  // ---- modification
  ...["basic", "major", "massive", "monstrous"].map((lv) => ({ key: "power:Size Alteration", label: `Size Alteration ${lv}`, scen: "duel", with: pw("Size Alteration", lv), without: {}, expect: "benefit" })),
  ...["basic", "major", "massive", "monstrous"].map((lv) => ({ key: "power:Extra Limb(s)", label: `Extra Limb(s) ${lv}`, scen: "wrestle", with: pw("Extra Limb(s)", lv), without: {}, expect: "benefit" })),
  ...["basic", "major", "massive", "monstrous"].map((lv) => ({ key: "power:Duplication", label: `Duplication ${lv}`, scen: "duel", with: pw("Duplication", lv), without: {}, expect: "benefit" })),
  { key: "boost:Restorative Duplication", label: "Duplication + Restorative", scen: "duelStrong", with: pw("Duplication", "major", ["Restorative Duplication"]), without: pw("Duplication", "major"), expect: "neutral" },
  { key: "limit:Traumatic Duplication", label: "Duplication + Traumatic", scen: "duelStrong", with: pw("Duplication", "major", [], ["Traumatic Duplication"]), without: pw("Duplication", "major"), expect: "harm" },
  ...["basic", "major", "massive", "monstrous"].map((lv) => ({ key: "power:Signature Item", label: `Signature Item ${lv} (FIGHTING)`, scen: "duel", with: pw("Signature Item", lv, [], [], { attribute: "fighting" }), without: {}, expect: "benefit" })),
  { key: "boost:Blocking Item", label: "Signature Item + Blocking Item", scen: "gunners", with: pw("Signature Item", "major", ["Blocking Item"], [], { attribute: "fighting" }), without: pw("Signature Item", "major", [], [], { attribute: "fighting" }), expect: "benefit" },
  { key: "boost:Throwable Item", label: "Signature Item + Throwable Item", scen: "thrower", with: pw("Signature Item", "major", ["Throwable Item"], [], { attribute: "fighting" }), without: pw("Signature Item", "major", [], [], { attribute: "fighting" }), expect: "benefit" },
  { key: "limit:Item Dependent", label: "Signature Item + Item Dependent (item lost)", scen: "duel", with: { ...pw("Signature Item", "major", [], ["Item Dependent"], { attribute: "fighting" }), flags: {}, statuses: [{ id: "signature-item-lost" }] }, without: pw("Signature Item", "major", [], [], { attribute: "fighting" }), expect: "harm" },
  ...["basic", "major", "massive", "monstrous"].map((lv) => ({ key: "power:Transformation", label: `Transformation ${lv} vs a robot`, scen: "robot", with: pw("Transformation", lv), without: {}, expect: "benefit" })),
  { key: "power:Healing", label: "Healing (heal the wounded ally)", scen: "team", with: pw("Healing", "basic"), without: {}, expect: "benefit" },
  { key: "boost:Distant Healing", label: "Healing + Distant Healing", scen: "team", with: pw("Healing", "basic", ["Distant Healing"]), without: pw("Healing", "basic"), expect: "neutral" },
  { key: "boost:Mass Healing", label: "Healing + Mass Healing", scen: "team", with: pw("Healing", "basic", ["Mass Healing"]), without: pw("Healing", "basic"), expect: "neutral" },
  { key: "limit:Life Leech", label: "Healing + Life Leech (self only)", scen: "duel", with: pw("Healing", "basic", [], ["Life Leech"]), without: pw("Healing", "basic"), expect: "neutral" },
  { key: "power:Quickness", label: "Quickness", scen: "duel", with: pw("Quickness"), without: {}, expect: "benefit" },
  { key: "power:Camouflage", label: "Camouflage (ambush)", scen: "ambush", with: pw("Camouflage"), without: {}, expect: "benefit" },
  { key: "power:Invisibility", label: "Invisibility", scen: "duel", with: pw("Invisibility"), without: {}, expect: "benefit" },
  { key: "power:Intangibility", label: "Intangibility (phase-dodge)", scen: "duel", with: pw("Intangibility"), without: {}, expect: "benefit" },
  { key: "boost:Prolonged Phasing", label: "Intangibility + Prolonged Phasing", scen: "duel", with: pw("Intangibility", "basic", ["Prolonged Phasing"]), without: pw("Intangibility"), expect: "benefit" },
  { key: "boost:Environment Phasing", label: "Intangibility + Environment Phasing", scen: "duel", with: pw("Intangibility", "basic", ["Environment Phasing"]), without: pw("Intangibility"), expect: "benefit" },
  { key: "power:Elongation", label: "Elongation (reach; geometry dependent, see report)", scen: "duel", with: pw("Elongation"), without: {}, expect: "benefit" },
  { key: "boost:Plasticity", label: "Elongation + Plasticity", scen: "duel", with: pw("Elongation", "basic", ["Plasticity"]), without: pw("Elongation"), expect: "benefit" },
  { key: "boost:Stretch Grapple", label: "Elongation + Stretch Grapple", scen: "wrestle", with: pw("Elongation", "basic", ["Stretch Grapple"]), without: pw("Elongation"), expect: "benefit" },
  { key: "power:Shapeshifting", label: "Shapeshifting + Potent Form", scen: "chase", with: pw("Shapeshifting", "basic", ["Potent Form"]), without: {}, expect: "benefit" },
  { key: "power:Empathy", label: "Empathy", scen: "duel", with: pw("Empathy"), without: {}, expect: "neutral" },
  { key: "power:Danger Sense", label: "Danger Sense (ambushed)", scen: "ambushed", with: pw("Danger Sense"), without: {}, expect: "benefit" },
  { key: "power:Life Support", label: "Life Support", scen: "duel", with: pw("Life Support"), without: {}, expect: "neutral" },
  { key: "power:Telepathy", label: "Telepathy", scen: "team", with: pw("Telepathy", "basic", ["Telepathic Link"]), without: {}, expect: "neutral" },
  { key: "power:Enhanced Senses", label: "Enhanced Senses", scen: "duel", with: pw("Enhanced Senses"), without: {}, expect: "neutral" },
  // ---- talents (duel unless stated)
  ...[["Evasive", "gunners"], ["Durable", "duel"], ["Determined", "duel"], ["Fast Reflexes", "brawl"], ["Combat Veteran", "brawl"], ["Defensive", "gunners"], ["Resilience", "duel"], ["Merciless", "duel"],
    ["Killer", "duel"], ["Lucky Break", "duel"], ["Charger", "duel"], ["Mighty", "duel"], ["Formidable", "duel"], ["Coordinated", "duel"], ["Indomitable", "duel"], ["Martial Arts", "brawl"],
    ["Hard Hitter", "brawl"], ["Second Wind", "duel"], ["Guardian", "team"], ["Supportive", "team"], ["Commander", "team"], ["Tactical Support", "team"], ["Leader", "team"], ["Inspiration", "team"], ["Motivator", "team"], ["Medic", "team"], ["Warning Call", "team"], ["Discretion", "team"],
    ["Stealthy", "ambush"], ["Streetwise", "ambushed"], ["Bigger They Are", "huge"], ["Find Weakness", "armor"], ["Subdue", "wrestle"], ["Sharp-Tongued", "duel"], ["Deflection", "gunners"], ["Rapid Fire", "shootout"], ["Sniper", "shootout"]]
    .map(([n, sc]) => ({ key: `talent:${n}`, label: n, scen: sc, with: sc === "shootout" ? { ...tl(n), ...gr(n === "Sniper" ? "Sniper rifle" : "Hunting rifle") } : tl(n), without: sc === "shootout" ? gr(n === "Sniper" ? "Sniper rifle" : "Hunting rifle") : {}, expect: ["Evasive"].includes(n) ? "weak" : ["Fast Reflexes", "Find Weakness", "Killer", "Elongation (reach)", "Hard Hitter", "Martial Arts", "Indomitable", "Mighty", "Formidable", "Coordinated", "Sharp-Tongued", "Streetwise", "Discretion", "Charger", "Warning Call", "Medic", "Leader", "Inspiration", "Supportive", "Commander", "Guardian", "Second Wind", "Merciless", "Determined", "Lucky Break", "Tactical Support", "Combat Veteran", "Sniper"].includes(n) ? "neutral" : "benefit" })),
  // ---- gear (the shooter / armored subject)
  ...["Handgun", "Shotgun", "Submachine gun", "Hunting rifle", "Assault rifle", "Sniper rifle", "Plasma rifle", "Taser", "Pepper Spray", "Hand grenade", "Rocket launcher", "Blunt melee weapon", "Sharp melee weapon"].map((n) => ({ key: `gear:${n}`, label: n, scen: "duel", with: gr(n), without: {}, expect: "benefit" })),
  ...["Kevlar vest", "Riot gear", "Archaic armor"].map((n) => ({ key: `gear:${n}`, label: n, scen: "gunners", with: gr(n), without: {}, expect: "benefit" })),
  // ---- drawbacks (must not help)
  { key: "talent:Duck & Weave", label: "Duck & Weave (AGILITY 7, FIGHTING 2)", scen: "duel", with: { talents: ["Duck & Weave"], attrs: { fighting: 2, agility: 7 } }, without: { attrs: { fighting: 2, agility: 7 } }, expect: "benefit" },
  { key: "drawback:Overconfident", label: "Overconfident", scen: "duel", with: dbk("Overconfident"), without: {}, expect: "harm" },
  { key: "drawback:Vulnerable", label: "Vulnerable (to slugfest)", scen: "duel", with: dbk("Vulnerable", "slugfest"), without: {}, expect: "harm" },
  { key: "drawback:Cursed", label: "Cursed (curse active)", scen: "duel", with: { ...dbk("Cursed"), flags: { curseActive: true } }, without: {}, expect: "harm" },
  { key: "drawback:Obsessed", label: "Obsessed (obsession present)", scen: "duel", with: { ...dbk("Obsessed"), flags: { obsessionPresent: true } }, without: {}, expect: "harm" },
  { key: "drawback:Reliant", label: "Reliant (2 failed checks)", scen: "duel", with: { ...dbk("Reliant"), flags: { reliantStacks: 2 } }, without: {}, expect: "harm" },
  { key: "drawback:Phobic", label: "Phobic (exposed)", scen: "duel", with: { ...dbk("Phobic"), flags: { phobiaExposed: true } }, without: {}, expect: "harm" },
  { key: "drawback:Stranger", label: "Stranger", scen: "duel", with: dbk("Stranger"), without: {}, expect: "neutral" },
  { key: "drawback:Frightful", label: "Frightful", scen: "duel", with: dbk("Frightful"), without: {}, expect: "neutral" },
  { key: "drawback:Gear Dependent", label: "Gear Dependent (gear lost, Flight off)", scen: "chase", with: { ...pw("Flight", "major", [], [], { source: "gadget" }), drawbacks: [{ name: "Gear Dependent", note: { source: "gadget" } }], flags: { gearLost: true } }, without: pw("Flight", "major", [], [], { source: "gadget" }), expect: "harm" },
  { key: "drawback:Power Loss", label: "Power Loss (condition active)", scen: "chase", with: { ...pw("Flight", "major", [], [], { source: "gadget" }), drawbacks: [{ name: "Power Loss", note: { source: "gadget" } }], flags: { powerLossActive: true } }, without: pw("Flight", "major", [], [], { source: "gadget" }), expect: "harm" },
  { key: "drawback:Alternate Form", label: "Alternate Form (starts in the normal form)", scen: "duel", with: { ...pw("Size Alteration", "major", [], [], { source: "fx" }), drawbacks: [{ name: "Alternate Form", note: { source: "fx" } }], flags: { normalForm: true } }, without: pw("Size Alteration", "major", [], [], { source: "fx" }), expect: "harm" },
  { key: "drawback:Super Suit", label: "Super Suit (suit off)", scen: "duel", with: { ...pw("Size Alteration", "major", [], [], { source: "suit" }), drawbacks: [{ name: "Super Suit", note: { source: "suit" } }], flags: { suitOff: true } }, without: pw("Size Alteration", "major", [], [], { source: "suit" }), expect: "harm" },
  { key: "drawback:Bloodlust", label: "Bloodlust", scen: "duel", with: dbk("Bloodlust"), without: {}, expect: "neutral" },
  { key: "drawback:Hard Times", label: "Hard Times", scen: "duel", with: dbk("Hard Times"), without: {}, expect: "neutral" },
  { key: "drawback:Targeted", label: "Targeted", scen: "duel", with: dbk("Targeted"), without: {}, expect: "neutral" },
];

/* High-power verdicts (AB_RUNS_HI, see dev/small-effects-notes.md) of the rows that stay "neutral" / "weak" at the default seed count.
   expect "benefit": measurable only with many seeds (z > 1.64 at 12000), asserted in AB_RUNS_HI mode only; "none": no measurable effect, the reason is the book text / the model; "negative": measurably worse (a finding, not asserted); "helps": a limit / drawback that improves the subject in this scenario (listed, not asserted). */
const HI = {
  "Healing + Mass Healing": { expect: "benefit" },
  "Charger": { expect: "benefit" }, "Formidable": { expect: "benefit" }, "Hard Hitter": { expect: "benefit" }, "Fast Reflexes": { expect: "benefit" },
  "Inspiration": { expect: "benefit" }, "Warning Call": { expect: "benefit" }, "Streetwise": { expect: "benefit" }, "Evasive": { expect: "benefit" },
  "Burrowing + Tunneling (followers)": { expect: "none", note: "Tunneling only lets followers use the tunnel; the A/B subject is alone, so the boost has nothing to carry." },
  "Super-Speed major + Untouchable Speed": { expect: "none", note: "Untouchable Speed adds a run-evade interrupt; the 2-stress copy always loses to the 1-stress copy and the default AI never needs the longer evade (offers audit). Win rate 44.3% vs 44.9% (z -1.0) against a Health margin +0.10 (z 1.7): the two disagree in sign, so it is not treated as a measurable benefit." },
  "Teleportation major + Quick Teleport": { expect: "none", note: "Quick Teleport doubles the range of the tele-evade interrupt; the 1-stress copy already dodges and wins the score tie (offers audit). Win rate 44.3% vs 44.9% (z -1.0) against a Health margin +0.10 (z 1.7): the two disagree in sign, so it is not treated as a measurable benefit." },
  "Adhesion": { expect: "none", note: "Adhesion only climbs to elevated positions next to buildings; the duel street has none and the power gives no extra distance." },
  "Teleportation + Teleport Allies": { expect: "none", note: "Teleporting a hurt ally into melee is not obviously good; tele-allies-1 ties with plain Teleport and loses the tie (offers audit)." },
  "Duplication + Restorative": { expect: "none", note: "Restorative Duplication only matters when a duplicate is destroyed while the original is hurt; the AI rarely loses a copy that way (difference exactly 0.00)." },
  "Healing + Distant Healing": { expect: "none", note: "Distant Healing lifts the range of Healing to one zone; the hurt ally stands in the same zone as the healer in the team scenario." },
  "Healing + Life Leech (self only)": { expect: "helps", note: "A LIMIT that helps (not harmful): Life Leech makes the touched enemy lose the Health healed, which in a duel with no ally to heal is a pure bonus (the limit costs the healing of allies, which this scenario never uses)." },
  "Empathy": { expect: "none", note: "Empathy takes 1 Resolve per 6 from an enemy; the 0.25 vs 2.0 slugfest score is the book's effect, the AI never prefers it and Resolve is not a win condition in a duel (exactly 0.00)." },
  "Life Support": { expect: "none", note: "Hazard / vacuum immunity only; the duel street has no hazard." },
  "Enhanced Senses": { expect: "none", note: "Seeing through darkness, disguises and walls; no darkness or disguise in the duel (exactly 0.00)." },
  "Telepathy": { expect: "none", note: "Telepathy / Telepathic Link have no combat numbers; the difference is noise (z -1.2)." },
  "Determined": { expect: "none", note: "+2 maximum Resolve; Resolve never runs dry in a short duel and the AI does not push, so the bar is never the limit (exactly 0.00)." },
  "Combat Veteran": { expect: "none", note: "Keeps last round's initiative card for 1 stress; positive but z 1.6 < 1.64 at 12000 seeds (win 50.5% vs 49.6%), an initiative edge of about 0.1 Health." },
  "Merciless": { expect: "none", note: "Regain 1 Resolve when an enemy breaks; in a 1-v-1 duel the fight ends at that moment (exactly 0.00)." },
  "Killer": { expect: "none", note: "Rolls a critical injury twice; the duel ends before critical injuries matter (exactly 0.00)." },
  "Lucky Break": { expect: "none", note: "Re-roll of the critical injury suffered; same as Killer, the duel is over before injuries matter (exactly 0.00)." },
  "Mighty": { expect: "none", note: "Second STRENGTH push; the default AI rarely pushes twice and stress is not the limit (win 50.4% vs 49.5%, z 1.6)." },
  "Coordinated": { expect: "none", note: "Second AGILITY push; the AI never pushes a second time in the duel (exactly 0.00)." },
  "Martial Arts": { expect: "none", note: "Unarmed slugfest as a quick action at -2 dice; the AI has the same attack as a full action and rarely spends the quick one (win 50.5% vs 49.6%, z 1.4)." },
  "Indomitable": { expect: "none", note: "Ignores the stress of one push per session; the AI does not push in the duel (exactly 0.00)." },
  "Second Wind": { expect: "none", note: "Applies only when the hero is broken; a broken hero has lost the duel (exactly 0.00)." },
  "Guardian": { expect: "negative", note: "Takes the hit of an ally in the zone; the hurt ally lives longer but the subject pays the Health (win 23.6% vs 26.9% at 12000 seeds): the AI interposes where it should not. Finding for the tactics / talent owner." },
  "Supportive": { expect: "none", note: "Helpers give +2 dice instead of +1; the default AI never uses the help rule in this fight (exactly 0.00)." },
  "Commander": { expect: "none", note: "Orders as a quick action give an ally +1 die per 6; roughly cancels the quick action the commander gives up (z -0.2)." },
  "Tactical Support": { expect: "none", note: "A stunt (a 6) gives an ally +2 dice; the 6 is worth about as much as the damage point it costs (z 0.1)." },
  "Leader": { expect: "none", note: "Restores Resolve to allies; the team scenario has no ally low on Resolve and the book effect is Resolve only (exactly 0.00, offers audit)." },
  "Medic": { expect: "none", note: "Stabilize / rally a broken ally with REASON; the ally is never broken in the A/B (z 0.9)." },
  "Discretion": { expect: "none", note: "PRESENCE roll to redirect an attack to an ally; it only moves the damage inside the team (z 1.1)." },
  "Sharp-Tongued": { expect: "none", note: "+2 dice for banter; banter has no combat effect in the sim (exactly 0.00)." },
  "Find Weakness": { expect: "none", note: "Stunt: spend a 6 to halve Armor (3 to 2); the 6 would have been 1 damage, so the stunt saves 1 and costs 1 (z -0.5)." },
  "Sniper": { expect: "none", note: "+2 dice on one shot for the quick action (a kept dodge or block); the book gain is small and the price is real (win 59.3% vs 58.3%, z 1.3, 12000 seeds)." },
  "Stranger": { expect: "none", note: "Drawback: -3 dice on PRESENCE vs strangers; social only, no combat effect (exactly 0.00)." },
  "Frightful": { expect: "none", note: "Drawback: -3 dice on PRESENCE vs strangers except intimidation; social only (exactly 0.00)." },
  "Bloodlust": { expect: "none", note: "Drawback: never flees or accepts surrender; the duel is fought to the end anyway (exactly 0.00)." },
  "Hard Times": { expect: "none", note: "Drawback: Resources -2; no resources in combat (exactly 0.00)." },
  "Targeted": { expect: "none", note: "Drawback: story hook, not simulated (exactly 0.00)." },
};
/* rows that were "neutral" / "weak" before the high-power pass and are plain "benefit" now (they pass at the default seed count too) */
const PROMOTED = new Set(["Swimming + Fast Swimmer", "Swinging + Fast Swinging", "Signature Item + Blocking Item", "Duck & Weave (AGILITY 7, FIGHTING 2)", "Intangibility + Prolonged Phasing", "Intangibility + Environment Phasing",
  "Elongation (reach; geometry dependent, see report)", "Stealthy", "Motivator", "Handgun", "Blunt melee weapon", "Sharp melee weapon", "Pepper Spray", "Hand grenade", "Archaic armor"]);
export const ITEMS = RAW.map((it) => ({ ...it, ...(HI[it.label] ? { hi: HI[it.label] } : {}), ...(PROMOTED.has(it.label) ? { wasSmall: true } : {}) }));
