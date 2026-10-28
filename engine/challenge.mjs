/* Challenges (book ch.4 "Challenges"): a non-combat problem measured by a Challenge Rating (CR) and a Time Limit. Handling an objective always
   takes a roll; each 6 removes 1 point of CR. CR 0 before the time limit = overcome, otherwise failed (with the challenge's consequence).
   This repo's Foundry system models it as an actor of type "challenge": derived.health = CR, derived.resolve = Time Limit (see invincible-plus-ultra
   scripts/challenges: time passes on the challenge's own initiative, one point each time its turn arrives). */

export function makeChallenge(def) {
  // def: { name, cr, timeLimit (rounds, or null = special), objectives: [{ name, options: [{ attr, power?, minAttr?, action: "full"|"quick" }] }],
  //        onFail?: { kind, ... }, perRound?: [{ kind: "spread"|"blast", ... }], zones?: [zoneId] }
  return { ...def, cr: def.cr, maxCr: def.cr, timeLeft: def.timeLimit, done: false, failed: false, resets: 0, penalty: 0 };
}

/* ratio guide from the book: simple ~1x the time limit, serious ~2x, major crisis 3x or more */
export function severity(ch) {
  if (!ch.timeLimit) return "special";
  const k = ch.maxCr / ch.timeLimit;
  return k >= 3 ? "major" : k >= 2 ? "serious" : "simple";
}

/* an option is available to a character if the attribute minimum and the required power are met */
export function optionAvailable(option, hero) {
  if (option.minAttr && (hero.attrs[option.attr] ?? 0) < option.minAttr) return false;
  if (option.power && !hero.powers?.includes(option.power)) return false;
  return true;
}

/* apply the result of a roll made for an objective: sixes remove CR (rolls made with a cumulative penalty are the caller's job: see ch.penalty) */
export function applyRoll(ch, sixes) {
  if (ch.done || ch.failed) return ch;
  ch.cr = Math.max(0, ch.cr - sixes);
  if (ch.cr === 0) ch.done = true;
  return ch;
}

/* time passes by one round (called when the challenge's turn arrives). Returns the consequence once, when time runs out. */
export function tick(ch) {
  if (ch.done || ch.failed || ch.timeLeft == null) return null;
  ch.timeLeft -= 1;
  if (ch.timeLeft > 0) return null;
  ch.failed = true;
  return ch.onFail ?? { kind: "failed" };
}

/* Magical Ward behaviour from the book: on timeout it resets to CR 8 and later attempts get cumulative -2 dice */
export function wardReset(ch, resetCr = 8, timeLimit = ch.timeLimit) {
  ch.failed = false; ch.cr = resetCr; ch.timeLeft = timeLimit; ch.resets += 1; ch.penalty += 2;
  return ch;
}

/* the book's example challenges as data (numbers verified against ch.4 text; objectives are the suggested ones) */
export const BOOK_CHALLENGES = {
  burningBuilding: { name: "Burning Building", cr: 6, timeLimit: null, hazard: { intensity: 8, wrecksZone: true, spread: "one adjacent zone per round" },
    objectives: [{ name: "Fight Flames", options: [{ attr: "reason", power: "Water Control" }, { attr: "reason", power: "Telekinesis" }, { attr: "agility" }, { attr: "strength" }, { attr: "reason", power: "Transformation" }, { attr: "reason", power: "Weather Control" }] }] },
  complexInvestigation: { name: "Complex Investigation", cr: 4, timeLimit: 2, unit: "days",
    objectives: [{ name: "Gather Information", options: [{ attr: "presence" }, { attr: "intuition", power: "Telepathy" }] }, { name: "Research and Analyze", options: [{ attr: "reason" }] }] },
  doomsdayDevice: { name: "Doomsday Device", cr: 6, timeLimit: 3, onFail: { kind: "blast", damage: 10, burst: true },
    objectives: [{ name: "Smash the Mechanism", options: [{ attr: "strength", minAttr: 5 }] }, { name: "Override the System", options: [{ attr: "reason" }] }, { name: "Short Out the Console", options: [{ attr: "agility", power: "Blast" }, { attr: "reason", power: "Matter Control" }] }] },
  extremeWeather: { name: "Extreme Weather", cr: 8, timeLimit: 4, onFail: { kind: "bystanders-die" }, hazard: { wrecksZone: true, area: "zone + adjacent" },
    objectives: [{ name: "Tame the Weather", options: [{ attr: "reason", power: "Weather Control" }] }, { name: "Produce Shelter", options: [{ attr: "strength" }, { attr: "reason", power: "Matter Control" }] }, { name: "Rescue Bystanders", options: [{ attr: "agility" }] }] },
  hostageNegotiation: { name: "Hostage Negotiation", cr: 3, timeLimit: 3, onFail: { kind: "hostages-die" }, attackBeforeEndKillsHostages: true,
    objectives: [{ name: "Free Hostages", options: [{ attr: "agility" }], riskNote: "if not done within the round it starts, hostages are killed at end of round" }, { name: "Navigate Demands", options: [{ attr: "presence" }] }] },
  magicalWard: { name: "Magical Ward", cr: 9, timeLimit: 3, ward: { attrAgility: 8, damage: 5, range: 0, burst: true, resetCr: 8, penaltyPerReset: 2 },
    objectives: [{ name: "Dispel Magic", options: [{ attr: "presence", power: "Nullification" }, { attr: "presence", power: "Sorcery" }] }, { name: "Break the Seal", options: [{ attr: "strength", minAttr: 7 }, { attr: "agility", power: "Blast" }] }] },
  runawayTrain: { name: "Runaway Train", cr: 4, timeLimit: 3, onFail: { kind: "crash" },
    objectives: [{ name: "Slow the Train", options: [{ attr: "strength" }, { attr: "reason", power: "Barrier" }] }, { name: "Evacuate Passengers", options: [{ attr: "agility" }, { attr: "strength" }, { attr: "reason", power: "Telekinesis" }] }, { name: "Restore Systems Access", options: [{ attr: "reason" }] }] },
  toxicAccident: { name: "Toxic Accident", cr: 10, timeLimit: 5, onFail: { kind: "bystanders-die" }, hazard: { zones: 5, strengthRollOrLoseFullAction: true, protectedBy: ["Life Support"] },
    objectives: [{ name: "Neutralize the Toxin", options: [{ attr: "reason", power: "Matter Control" }, { attr: "reason", power: "Nullification" }] }, { name: "Create Containment", options: [{ attr: "strength" }, { attr: "reason", power: "Barrier" }] }, { name: "Rescue Bystanders", options: [{ attr: "agility" }] }] },
};
