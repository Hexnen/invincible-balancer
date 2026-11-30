/* DAMAGE of the combat core: stress, healing, hits, armor, crits, broken / out, grapple release (book ch.4 "Damage", "Stress", "Critical Injuries"). Split out of combat.mjs verbatim; combat.mjs imports it back. */
import { d6 } from "./dice.mjs";
import * as Crits from "./crits.mjs";
import { bindState, hook, armorOf, getStatus } from "./combat.mjs";
import { hitVehicle } from "./vehicles-rules.mjs";

/* ------------------------------------------------------------------ stress, heal ------------------------------------------------------------------ */

/* ch.4 "Stress": Resolve cannot go negative; at 0 the character is stressed out (cannot push) */
function addStress(state, c, n) {
  if (n <= 0 || c.dead) return 0;
  const lost = Math.min(c.resolve.value, n);
  c.resolve.value -= lost;
  c.stats.stressTaken += n;
  if (c.resolve.value <= 0) c.stressedOut = true;
  return lost;
}

function heal(state, c, n) {
  if (c.dead || n <= 0) return 0;
  const before = c.health.value;
  c.health.value = Math.min(c.health.max, before + n);
  if (c.kind === "minions") c.minions.count = c.health.value;
  if (c.broken && c.health.value > 0 && !c.flags.ko && Crits.canRally(c)) c.broken = false;       // ch.4 "Rallying" / "Recovering Health"
  return c.health.value - before;
}

/* ------------------------------------------------------------------ damage ------------------------------------------------------------------ */

/* h = { amount, kind, sharp, bypassArmor, from, stress, deadly }. ch.4 "Damage": armor, Health, broken, crits, minions */
function applyHit(state, target, h) {
  bindState(state, target);
  h = { amount: 0, kind: "other", sharp: false, bypassArmor: false, from: null, stress: 0, deadly: false, ...h };
  if (target.dead || target.flags.pseudo) return { taken: 0, broken: false, crit: null };      // a pseudo combatant (ward, blast, hazard) is not a fighter
  for (const r of hook(target, "modifyIncoming", h)) if (r && typeof r === "object") h = r;
  let armor = h.bypassArmor ? 0 : armorOf(target, h);
  if (h.armorHalve) armor = Math.ceil(armor / 2);
  let dmg = Math.max(0, h.amount - armor);
  if (h.stress === true) { addStress(state, target, dmg); h.stress = 0; target.stats.damageTaken += 0; const o = { taken: dmg, broken: false, crit: null, armor, amount: h.amount, toStress: true }; hook(target, "onDamaged", dmg, state); return o; }   // damage left after armor goes to Resolve
  const out = { taken: dmg, broken: false, crit: null, armor, amount: h.amount };
  const from = h.from;
  if (target.kind === "vehicle") {            // [gaps] ch.4 "Damage to Vehicles": Durability is its Health, wrecked at 0, no crits, component damage on a big hit
    hitVehicle(state, target, dmg, h, out);
    if (state.options.log && dmg > 0) state.api.log(`${target.name} takes ${dmg} (${h.amount} - armor ${armor})${out.broken ? " and is WRECKED" : ""}${out.component ? ` component: ${out.component.effect}` : ""}`);
    return out;
  }
  if (dmg > 0) {
    target.stats.damageTaken += dmg;
    if (from && from.stats && typeof from.stats.damageDealt === "number") from.stats.damageDealt += dmg;
    if (target.kind === "minions") {
      // ch.4 "Minions": 1 point of Health per member, each point of damage = one member out, no crits
      const lost = Math.min(target.health.value, dmg);
      target.health.value -= lost; target.minions.count = target.health.value;
      if (target.health.value <= 0) { target.dead = true; target.broken = true; out.broken = true; becameOut(state, target); }
    } else if (target.broken && target.health.value <= 0) {
      // ch.4 "Damage While Broken" (at 0 Health): any further damage = another crit, damage added to the D6
      if (!target.flags.ko && !target.dead && !h.noCrit && critsApply(state, target)) out.crit = addCrit(state, target, d6(state.rng) + dmg, h.from, dmg);
    } else {
      // (a character knocked out by a critical injury with Health left takes damage off its Health like anybody else; at 0 it is broken by damage and rolls the crit)
      const before = target.health.value;
      target.health.value = Math.max(0, before - dmg);
      if (target.health.value === 0) {
        target.broken = true; out.broken = true;
        const excess = dmg - before;                                        // ch.4 "Damage": D6 + damage in excess of what broke you
        if (h.noCrit) { /* [gaps] disease / poison: broken without a critical injury */ }
        else if (critsApply(state, target)) out.crit = addCrit(state, target, d6(state.rng) + excess, h.from, excess);
        else { target.flags.ko = true; }                                    // ch.4 "Broken NPCs": simply out
        becameOut(state, target);
      } else if (h.deadly && h.sharp && !target.huge && target.kind !== "minions" && target.kind !== "vehicle" && !target.flags.noCrit) {
        // ch.4 "Deadly Hit" / "Sharp Damage": critical injury even if not broken, D6 + damage inflicted (max +6). Only the BROKEN-NPC rule waives the roll: a plain NPC takes the stunt's crit too
        out.crit = addCrit(state, target, d6(state.rng) + Math.min(6, dmg), h.from, Math.min(6, dmg));
      }
    }
    hook(target, "onDamaged", dmg, state);
    if (out.broken) hook(target, "onBroken", state);
  }
  if (h.stress > 0) addStress(state, target, h.stress);
  if (state.options.log && dmg > 0) state.api.log(`${target.name} takes ${dmg} (${h.amount} - armor ${armor})${out.broken ? " and is BROKEN" : ""}${out.crit ? ` crit ${out.crit.id}` : ""}`);
  return out;
}

/* ch.4 "Broken NPCs": heroes and major NPCs roll crits; plain NPCs are knocked out unless the option says otherwise */
function critsApply(state, c) {
  if (c.kind === "minions" || c.kind === "vehicle" || c.flags.noCrit) return false;
  if (c.kind === "hero" || c.flags.major) return true;
  return state.options.brokenNpcs === "crit";
}

/* MOD-TALENTS: critRoll hook per contract = hook(c, { role: "attacker"|"victim", roll() }) -> number. roll() = a fresh D6 + the same bonus (the first call returns the die already rolled).
   Attacker models (Killer) are asked first; victim models (Lucky Break) then see that result as their first roll. */
function addCrit(state, c, raw, attacker = null, bonus = 0) {
  const fresh = () => d6(state.rng) + bonus;
  const asker = (who, role, first) => {
    let used = false;
    const roll = () => { if (!used) { used = true; return first; } return fresh(); };
    let out = first;
    for (const v of hook(who, "critRoll", { role, roll })) if (typeof v === "number") out = v; else if (v && typeof v.roll === "number") out = v.roll;
    return out;
  };
  if (attacker && attacker !== c && attacker.__h) raw = asker(attacker, "attacker", raw);
  raw = asker(c, "victim", raw);
  const entry = Crits.resolveCrit(raw, c.crits, state.options.graphicCap ? 9 : Crits.MAX_CRIT);
  if (c.flags.impervious && entry.n < 12) return null;
  if (c.flags.critImmuneBelow && entry.n < c.flags.critImmuneBelow) return null;
  return addCritEntry(state, c, entry);
}
function addCritEntry(state, c, entry) {
  c.crits.push(Crits.makeCrit(entry, { round: state.round }));
  c.stats.crits++;
  if (entry.dead) { c.dead = true; c.broken = true; }
  if (entry.unconscious) c.broken = true;                                    // ch.4 "Critical Injuries": knocked out
  if (c.broken && !critsApply(state, c)) c.flags.ko = true;                  // a plain NPC knocked out by a Deadly Hit crit stays out (no rallying)
  if (entry.dying) c.flags.dying = true;
  if (c.broken) becameOut(state, c);
  return entry;
}

/* broken characters let go of grapples (ch.4 "Damage": out of action) */
function becameOut(state, c) {
  if (c.dead && !c.flags.deathHooked) { c.flags.deathHooked = true; hook(c, "onDeath", state); }
  const g = getStatus(c, "grappling");
  if (g) releaseGrapple(state, c);
  const gd = getStatus(c, "grappled");
  if (gd) releaseGrapple(state, state.byId.get(gd.data.by));
  c.statuses = c.statuses.filter((s) => s.id !== "stunned" && s.id !== "order");
}

function releaseGrapple(state, grappler) {
  if (!grappler) return;
  const s = getStatus(grappler, "grappling");
  if (s) { const t = state.byId.get(s.data.target); if (t) t.statuses = t.statuses.filter((x) => x.id !== "grappled"); }
  grappler.statuses = grappler.statuses.filter((x) => x.id !== "grappling");
  delete grappler.flags.grapplingId;
}

export { addStress, heal, applyHit, critsApply, addCrit, addCritEntry, becameOut, releaseGrapple };
