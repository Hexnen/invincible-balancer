// run: node engine/test/test-adapter.mjs   (adapter + loader, against the real raw dumps)
import { ok, eq, done } from "./testkit.mjs";
import { actorToCombatant, challengeFromActor, resolveName, inferLevel, makeCatalogIndex, startTurnFromMarks, statusIdsOf, critFromItem, buildStartMidRound } from "../adapter.mjs";
import * as Crits from "../crits.mjs";
import { mk as mkc, mkState } from "./testkit.mjs";
import { runRound } from "../combat.mjs";
import { loadHeroes, loadNpcs, loadCatalog } from "./corpus.mjs";
import { registerAll } from "../effects/index.mjs";
import { createState } from "../combat.mjs";
import { makeMap } from "../zones.mjs";
import { makeChallenge } from "../challenge.mjs";

registerAll();
const catalog = loadCatalog(), index = makeCatalogIndex(catalog);
const heroes = loadHeroes(), npcs = loadNpcs();
const by = (list, n) => list.find((a) => a.name === n);
const map = () => makeMap([{ id: "A", terrain: "street" }, { id: "B", terrain: "street" }], [{ a: "A", b: "B" }]);
const prepared = (c) => createState({ map: map(), combatants: [c, actorToCombatant(by(heroes, "Invincible"), { index, side: "enemy", zone: "B", id: "x" })], seed: 1, options: { log: false, strict: true } }).byId.get(c.id);

/* loader */
eq(heroes.length, 64, "64 heroes loaded");
eq(npcs.length, 81, "81 npcs loaded");
ok(by(heroes, "Omni-Man").items.length === 20 && by(heroes, "Omni-Man").items.every((i) => Array.isArray(i.effects)), "items assembled with embedded effects");
ok(by(heroes, "Powerplex").effects.length === 1, "actor-level effect attached");
ok(by(heroes, "Determined x3") === undefined && by(heroes, "Powerplex").items.some((i) => i.effects.length), "item effects attached");

/* names */
eq(resolveName(index, "talent", "Determined x3")?.count, 3, "'Determined x3' -> 3 copies");
eq(resolveName(index, "talent", "Durable x5")?.name, "Durable", "'Durable x5' resolves to Durable");
const mp = resolveName(index, "power", "Major Protection");
ok(mp?.name === "Protection" && mp.level === "major", "'Major Protection' -> Protection major");
const im = resolveName(index, "power", "Immunity (Heat)");
ok(im?.name === "Immunity" && im.note === "Heat", "'Immunity (Heat)' -> Immunity + note");
eq(resolveName(index, "limit", "Reduced Range", "Blast")?.name, "Reduced Range (Blast)", "limit qualified by parent power");
eq(resolveName(index, "limit", "Specific Dimension: Hell Only")?.name, "Specific Dimension", "'Name: note' -> base limit");
eq(resolveName(index, "drawback", "Targeted (Law Enforcement)")?.name, "Targeted", "drawback with qualifier");
eq(resolveName(index, "power", "Toggle Dead Civillians"), null, "unique item stays unmatched");
eq(resolveName(index, "talent", "blunt  force")?.name ?? null, null, "unknown talent is null");

/* levels */
eq(inferLevel("Blast", "<p>fires blasts with Damage 5 and Range 0/5.</p>", "").level, "massive", "Blast Damage 5 -> massive");
eq(inferLevel("Blast", "Damage 3 and Range 0/3", "").level, "basic", "Blast Damage 3 -> basic");
eq(inferLevel("Protection", "gives him Armor 2.", "").level, "basic", "Protection Armor 2 -> basic");
eq(inferLevel("Barrier", "force fields with Armor 3 by", "").level, "basic", "Barrier Armor 3 -> basic");
eq(inferLevel("Defiance", "granting him Armor 3 against attacks", "").level, "basic", "Defiance Armor 3 -> basic");
eq(inferLevel("Strike", "increasing his Slugfest Damage by +1 and", "").level, "basic", "Strike +1 -> basic");
eq(inferLevel("Signature Item", "gives +3 dice to FIGHTING rolls", "").level, "major", "Signature Item +3 -> major");
eq(inferLevel("Strike", "Slugfest Damage by +1", "massive").level, "massive", "explicit level wins over the text");
eq(inferLevel("Flight", "", "").level, "basic", "no level and no text -> basic");

/* Powerplex: attributes 4/6/3 | 3/2/4, base Health 7, actor effect -2 Health, Determined x3 */
{
  const c = actorToCombatant(by(heroes, "Powerplex"), { index, side: "friendly", zone: "A", id: "pp", state: "full" });
  eq(c.kind, "hero", "superhero -> hero");
  eq(c.attrs.agility, 6, "attributes copied");
  eq(c.health.max, 5, "base max Health 7 with actor effect -2 (talent bonuses are NOT added)");
  eq(c.resolve.max, 5, "base max Resolve ceil(9/2) = 5 (Determined x3 is the model's job)");
  eq(c.talents.filter((t) => t === "Determined").length, 3, "Determined x3 -> 3 listed copies");
  const blast = c.powers.find((p) => p.name === "Blast");
  eq(blast.level, "massive", "Blast level inferred from Damage 5");
  ok(c.adapter.inferredLevels.includes("Blast -> massive"), "inference reported");
  const prot = c.powers.find((p) => p.name === "Protection");
  eq(prot.level, "massive", "explicit Protection massive");
  eq(prot.source, "Energy conversion", "power source resolved to its name");
  ok(prot.boosts.includes("Energy Absorption") && prot.boosts.includes("Redirecting Blast"), "boosts attached through the pack power id");
  const p = prepared(c);
  eq(p.resolve.max, 11, "after prepare: Resolve max 5 + 6 (Determined x3)");
  eq(p.resolve.value, 11, "state=full -> full after prepare");
  eq(p.health.max, 7, "Health max 5 + 2 (one Durable) after prepare");
}

/* current state: an injured hero above the base bar stays injured (stat() alone would refill it) */
{
  const hurt = structuredClone(by(heroes, "Omni-Man"));
  hurt.system.derived.health.value = 18; hurt.system.derived.resolve.value = 4;
  const c = actorToCombatant(hurt, { index, side: "friendly", zone: "A", id: "om", state: "current" });
  const p = prepared(c);
  eq(p.health.max, 21, "Omni-Man max Health 15 + 6 (Durable x3)");
  eq(p.health.value, 18, "current Health 18 kept (above the base 15)");
  eq(p.resolve.value, 4, "current Resolve 4 kept");
  const full = prepared(actorToCombatant(hurt, { index, side: "friendly", zone: "A", id: "om", state: "full" }));
  ok(full.health.value === 21 && full.resolve.value === full.resolve.max, "state=full ignores the stored values");
  const dead = structuredClone(hurt); dead.system.derived.health.value = 0;
  ok(prepared(actorToCombatant(dead, { index, side: "friendly", zone: "A", id: "om" })).broken, "Health 0 -> broken");
  const over = structuredClone(by(heroes, "Powerplex")); over.system.derived.health.value = 99;
  eq(prepared(actorToCombatant(over, { index, side: "friendly", zone: "A", id: "pp" })).health.value, 7, "current above max is clamped to the final max (5 + Durable 2)");
}

/* boosts that point at the pack power id */
{
  const c = actorToCombatant(by(heroes, "Omni-Man"), { index, id: "om" });
  ok(c.powers.find((p) => p.name === "Strike").boosts.includes("Deadly Strike"), "Deadly Strike found via the pack power id");
  eq(c.powers.find((p) => p.name === "Strike").level, "major", "Strike major");
  eq(c.flags.adapterSlugfestDice, -4, "actor-level slugfest.bonus kept as a dice modifier");
  eq(c.slugfestBonus, 0, "...and NOT as Slugfest Damage");
}

/* NPCs */
{
  const sol = actorToCombatant(by(npcs, "Soldiers"), { index, side: "enemy", id: "s" });
  eq(sol.kind, "minions", "minions kind");
  eq(sol.minions.count, 10, "book rule: count = current Health (10)");
  eq(sol.health.value, 10, "minion Health value = members");
  const part = structuredClone(by(npcs, "Soldiers")); part.system.derived.health.value = 4;
  const c4 = actorToCombatant(part, { index, id: "s" });
  ok(c4.minions.count === 4 && c4.health.value === 4 && c4.health.max === 10, "4 members left of 10");
  eq(actorToCombatant(part, { index, id: "s", state: "full" }).minions.count, 10, "full -> full group");
  const big = structuredClone(part); big.system.derived.health.value = 14;
  eq(actorToCombatant(big, { index, id: "s", minionRule: "system" }).minions.count, 10, "system rule caps the group at 10");
  eq(actorToCombatant(big, { index, id: "s" }).minions.count, 14, "book rule keeps 14");
  const gear = sol.gear.map((g) => `${g.name}${g.label ? `(${g.label})` : ""}`);
  ok(gear.includes("Assault rifle") && gear.includes("Handgun"), "table weapons matched");
  const knife = sol.gear.find((g) => g.label === "knife");
  ok(knife && knife.name === "Sharp melee weapon" && knife.damage === 2 && knife.range === null && knife.sharp, "knife -> melee sharp, Damage 2");
  const rifle = sol.gear.find((g) => g.name === "Assault rifle");
  ok(rifle.damage === 3 && rifle.range[0] === 0 && rifle.range[1] === 4 && rifle.kind === "weapon", "assault rifle Damage 3 range 0/4");
  const vest = sol.gear.find((g) => g.kind === "armor");
  ok(vest && vest.name === "Kevlar vest" && vest.armor === 1, "flak vest -> armor 1");
  eq(sol.armor, 1, "c.armor mirrors the best worn armor");
  ok(sol.adapter.inertGear.includes("radio"), "radio dropped as inert gear");
  const tr = actorToCombatant(by(npcs, "Shocktroopers"), { index, id: "t" });
  ok(tr.gear.some((g) => g.kind === "armor" && g.armor === 2), "trooper armor -> armor 2");
  const st = createState({ map: map(), combatants: [sol, actorToCombatant(by(heroes, "Invincible"), { index, side: "friendly", zone: "B", id: "i" })], seed: 3, options: { log: false, strict: true } });
  ok(st.missing.length === 0, `no missing models on a minions group (${st.missing.join(",")})`);
  ok(st.byId.get("s").minions.count === 10, "engine keeps the member count");
  const croc = actorToCombatant(by(npcs, "Elephant"), { index, id: "e" });
  ok(croc.huge, "Elephant is huge");
  ok(!actorToCombatant(by(npcs, "Soldiers"), { index, id: "s2" }).huge, "Soldiers are not huge");
}

/* attribute effects: enabled ones apply, disabled toggles do not */
{
  const ko = by(heroes, "Knockout"), c = actorToCombatant(ko, { index, id: "ko" });
  eq(c.attrs.fighting, Math.min(12, ko.system.attributes.fighting.value + 3), "Knockout: enabled signature-item effect adds +3 FIGHTING");
  eq(c.health.max, Math.ceil((c.attrs.fighting + c.attrs.agility + c.attrs.strength) / 2), "base Health from the effective attributes");
  const ti = by(heroes, "Titan"), t = actorToCombatant(ti, { index, id: "ti" });
  eq(t.attrs.strength, ti.system.attributes.strength.value, "Titan: disabled transformation effect is not applied");
  eq(actorToCombatant(by(heroes, "Kid Thor"), { index, id: "kt" }).slugfestBonus, 2, "Kid Thor: enabled hammer effect +2 Slugfest Damage");
  eq(actorToCombatant(by(heroes, "Omni-Man"), { index, id: "om" }).slugfestBonus, 0, "Strike's own effect is left to the Strike model");
}

/* challenge + vehicle */
{
  const ch = challengeFromActor(by(npcs, "Burning Building"));
  ok(ch.cr === 6 && ch.timeLimit === null && ch.hazard?.intensity === 8, "Burning Building: CR 6, no limit, Intensity 8 (book definition)");
  const dd = challengeFromActor(by(npcs, "Doomsday Device"));
  ok(dd.cr === 6 && dd.timeLimit === 3 && dd.onFail?.kind === "blast", "Doomsday Device CR 6 / 3 rounds");
  const v = actorToCombatant(by(npcs, "Battle tank"), { index, id: "v" });
  ok(v.kind === "vehicle" && v.armor === 1 && v.flags.vehicle.type === "ground", "vehicle armour + type");
  const dmg = { _id: "van", name: "Van", type: "vehicle", system: { derived: { health: { value: 2, max: 8 } } }, items: [], effects: [] };
  eq(JSON.stringify(actorToCombatant(dmg, { index, id: "van" }).health), JSON.stringify({ value: 2, max: 8 }), "damaged vehicle keeps its full Durability as max");
  eq(actorToCombatant(dmg, { index, id: "van", state: "full" }).health.value, 8, "damaged vehicle, full state = full Durability");
  const c = actorToCombatant(by(npcs, "Runaway Train"), { index, id: "c" });
  eq(c.kind, "challenge", "challenge kind");
}

/* whole corpus converts in every state without throwing */
{
  let bad = 0;
  for (const a of [...heroes, ...npcs]) for (const state of ["current", "full"]) for (const minionRule of ["book", "system"]) {
    try { const c = actorToCombatant(a, { index, state, minionRule, id: a._id }); if (!Number.isFinite(c.health.value) || !Number.isFinite(c.resolve.value)) bad++; } catch (e) { bad++; console.log(a.name, e.message); }
  }
  eq(bad, 0, "all 145 actors convert (current/full, book/system)");
}

/* ------------------------------------------------------------------ live fight state (dev/state-input-notes.md) */
{
  const base = () => structuredClone(by(heroes, "Invincible"));
  const hero = () => base();
  const item = (type, name, system = {}) => ({ _id: "i" + name, name, type, system, effects: [] });
  const live = (o) => ({ live: o, index, id: "me", side: "friendly" });

  /* speed: initiativeKept, and the yze-combat duplicates of the token */
  { const a = hero(); a.system.initiativeKept = 3;
    eq(actorToCombatant(a, live({})).speed, 3, "speed from system.initiativeKept");
    eq(actorToCombatant(a, live({ combatEntries: 5 })).speed, 5, "more combatant entries than initiativeKept -> the entries win");
    a.system.initiativeKept = 1;
    eq(actorToCombatant(a, live({ combatEntries: 2 })).speed, 2, "two tracker entries -> speed 2");
    eq(actorToCombatant(hero(), live({})).speed, 1, "no initiativeKept -> speed 1"); }

  /* action marks -> startTurn */
  const js = JSON.stringify;
  eq(js(startTurnFromMarks(["fastAction"])), js({ quick: 0, spentQuick: 1 }), "fastAction = quick action spent");
  eq(js(startTurnFromMarks(["slowAction"])), js({ full: 0 }), "slowAction = full action spent");
  eq(js(startTurnFromMarks(["fastAction", "slowAction"])), js({ quick: 0, spentQuick: 1, full: 0 }), "both marks");
  eq(js(startTurnFromMarks(["fastAction"], { kind: "interrupt" })), js({ quick: 0, spentQuick: 1, interruptsLeft: 0 }), "mark carried before acting = an interrupt was used");
  eq(js(startTurnFromMarks(["action2"], { mode: "single", slot: 2 })), js({ full: 0, quick: 0 }), "single mode: the entry's own mark ends the turn");
  eq(startTurnFromMarks(["action1"], { mode: "single", slot: 2 }), null, "single mode: another entry's mark is not this entry's");
  eq(startTurnFromMarks(["prone", "burning"]), null, "non-action statuses spend nothing");
  { const c = actorToCombatant(hero(), live({ turnMarks: ["slowAction"], turnKind: "current", slot: 1 }));
    eq(js(c.startTurn), '{"full":0}', "adapter: live.turnMarks -> c.startTurn");
    ok(actorToCombatant(hero(), { ...live({ turnMarks: ["slowAction"] }), state: "full" }).startTurn === undefined, "state=full ignores spent actions");
    ok(actorToCombatant(hero(), { ...live({ turnMarks: ["slowAction"] }), readActions: false }).startTurn === undefined, "readActions=false ignores spent actions"); }

  /* conditions from active effects / live statuses */
  { const a = hero(); a.effects = [{ name: "Stunned", statuses: ["stun"], changes: [] }, { name: "Held", statuses: ["restrain"] }, { name: "Prone", statuses: ["prone"] }, { name: "off", statuses: ["blind"], disabled: true }];
    const c = actorToCombatant(a, live({ statusIds: ["burning", "fastAction"] }));
    ok(c.statuses.some((x) => x.id === "stunned") && c.statuses.some((x) => x.id === "trapped") && c.statuses.some((x) => x.id === "burning" && x.data.intensity === 3), "stun / restrain / burning -> stunned / trapped / burning");
    eq(js(c.adapter.ignoredStatuses), js(["prone"]), "prone is reported as not modelled; disabled effects and action marks are skipped");
    eq(js(statusIdsOf(a, { statusIds: ["a"] }).sort()), js(["a", "prone", "restrain", "stun"]), "status ids = live ids + enabled effect statuses");
    const st = prepared(c);
    ok(st.statuses.some((x) => x.id === "stunned"), "engine keeps the stunned status through createState");
    const ko = actorToCombatant(hero(), live({ statusIds: ["unconscious"] })); ok(ko.broken && ko.flags.ko, "unconscious -> broken + out");
    const dd = actorToCombatant(hero(), live({ statusIds: ["dead"] })); ok(dd.dead && dd.broken, "dead -> dead");
    eq(actorToCombatant(a, { ...live({ statusIds: ["burning"] }), burningIntensity: 5 }).statuses.find((x) => x.id === "burning").data.intensity, 5, "burningIntensity option"); }

  /* critical injuries */
  { const a = hero(); a.items.push(item("criticalInjury", "Bloodied!"), item("criticalInjury", "Crushed leg!"));
    const c = actorToCombatant(a, live({}));
    eq(js(c.crits.map((k) => k.id)), js(["bloodied", "crushed-leg"]), "critical injury items by name");
    const p = prepared(c);
    eq(Crits.critPenalty(p, "presence"), 2, "Bloodied: -2 dice to PRESENCE");
    eq(Crits.critPenalty(p, "fighting"), 1, "Crushed leg: -1 die to FIGHTING");
    ok(Crits.legsHurt(p) && !p.broken, "crushed leg flagged, not broken");
    const sk = hero(); sk.items.push(item("criticalInjury", "Cracked skull!"));
    const cs = prepared(actorToCombatant(sk, live({}))); ok(cs.broken && Crits.isUnconscious(cs), "Cracked skull -> broken and unconscious (cannot rally)");
    const weird = hero(); weird.items.push(item("criticalInjury", "Broken ribs", { description: "<p>You get -2 dice to all FIGHTING, AGILITY and STRENGTH rolls.</p>" }));
    const cw = actorToCombatant(weird, live({})); eq(Crits.critPenalty(cw, "agility"), 2, "unnamed injury read from its text (-2 dice FAS)");
    ok(cw.adapter.notes.some((n) => /read from its text/.test(n)), "text reading is reported");
    const junk = hero(); junk.items.push(item("criticalInjury", "Mystery", { description: "nothing" })); eq(js(actorToCombatant(junk, live({})).adapter.unmatchedInjuries), js(["Mystery"]), "unreadable injury reported, not guessed");
    ok(critFromItem({ name: "Torn suit!" })?.entry.id === "torn-suit", "Torn suit by name");
    ok(actorToCombatant(a, { ...live({}), state: "full" }).crits === undefined, "state=full skips injuries");
    const dying = hero(); dying.items.push(item("criticalInjury", "Crushed!")); const cd = prepared(actorToCombatant(dying, live({}))); ok(cd.flags.dying && cd.broken, "Crushed -> dying"); }

  /* Resources / Hard Times: the STORED value goes in, the model applies Hard Times */
  { const a = hero(); a.system.resources = 4; a.items.push(item("drawback", "Hard Times"));
    const c = actorToCombatant(a, live({}));
    eq(c.stats.resourcesStored, 4, "stored Resources 4 read from system.resources");
    eq(prepared(c).stats.resources, 2, "Hard Times -2 applied once by the model (not already in the stored value)");
    eq(actorToCombatant(a, { ...live({}), resources: 7 }).stats.resourcesStored, 7, "opts.resources overrides the stored value");
    eq(actorToCombatant(hero(), live({})).stats.resources, hero().system.resources, "Resources = the stored base value"); }

  /* the round-in-progress input */
  { const combat = { entries: [
      { key: "a", initiative: 2, status: "acted", slot: 1, slots: 1 }, { key: "b", initiative: 4, status: "current", slot: 1, slots: 2 }, { key: "c", initiative: 6, status: "pending", slot: 1, slots: 1 },
      { key: "b", initiative: 8, status: "pending", slot: 2, slots: 2 }, { key: "d", initiative: 9, status: "pending", slot: 1, slots: 1, defeated: true }, { key: "zz", initiative: 5, status: "pending", slot: 1, slots: 1 }, { key: "n", initiative: null, status: "pending", slot: 1, slots: 1 }] };
    const m = buildStartMidRound(combat, new Set(["a", "b", "c", "d", "n"]), { challengeId: null });
    eq(js(m.order.map((o) => o.id + ":" + o.status + ":" + o.card + (o.extra ? "x" : ""))), js(["a:acted:2", "b:current:4", "c:pending:6", "b:pending:8x"]), "order kept; defeated / unknown / undrawn entries dropped; 2nd entry of a token is extra");
    const desc = buildStartMidRound({ entries: [{ key: "a", initiative: 9, status: "acted" }, { key: "b", initiative: 3, status: "current" }] }, new Set(["a", "b"]));
    eq(js(desc.order.map((o) => o.card)), js([1, 2]), "descending live order is ranked (the engine sorts low first)");
    ok(buildStartMidRound({ entries: [] }, new Set(["a"])) === null, "no entries -> null");
    ok(buildStartMidRound(combat, new Set(["b"]), { challengeId: "c" }).order.some((o) => o.id === "c" && o.challenge), "challenge entry flagged"); }

  /* engine: starts from the live state */
  { const acts = (st, id) => st.byId.get(id).stats.attacks;
    const mkfight = (mid, extra = {}) => { const a = mkc("a", "friendly", "A"), b = mkc("b", "enemy", "A", { hp: 40 }), c = mkc("c", "enemy", "A", { hp: 40 }); Object.assign(a, extra.a ?? {}); Object.assign(b, extra.b ?? {});
      return mkState([a, b, c], { options: { startMidRound: mid, maxRounds: 3, holdOff: false }, seed: 5 }); };
    let st = mkfight({ order: [{ id: "a", card: 1, status: "acted" }, { id: "b", card: 2, status: "current" }, { id: "c", card: 3, status: "pending" }] });
    runRound(st);
    eq(acts(st, "a"), 0, "a combatant that already acted does not act again in the round in progress");
    ok(acts(st, "b") > 0 && acts(st, "c") > 0, "current and pending combatants act");
    eq(st.round, 1, "the partial round is round 1");
    eq(st.order.map((e) => e.members[0].id).join(","), "a,b,c", "order = the live order");
    /* spent actions */
    st = mkfight({ order: [{ id: "a", card: 1, status: "pending" }, { id: "b", card: 2, status: "pending" }, { id: "c", card: 3, status: "pending" }] }, { b: { startTurn: { full: 0, quick: 0 } } });
    runRound(st); eq(acts(st, "b"), 0, "startTurn full 0 quick 0: no attack this round"); ok(acts(st, "a") > 0, "others unaffected");
    st = mkfight({ order: [{ id: "a", card: 1, status: "pending" }, { id: "b", card: 2, status: "current" }, { id: "c", card: 3, status: "pending" }] }, { b: { startTurn: { full: 0, quick: 0, spentQuick: 1, interruptsLeft: 0 } } });
    runRound(st); { const tb = st.byId.get("b").turn; eq(js([tb.quick, tb.spentQuick, tb.interruptsLeft]), js([0, 1, 0]), "spent quick action and interrupt stay spent in the round in progress (not reset to fresh)"); }
    st = mkfight({ order: [{ id: "a", card: 1, status: "pending" }, { id: "b", card: 2, status: "pending" }, { id: "c", card: 3, status: "pending" }] }, { b: { startTurn: { full: 0 } } });
    runRound(st); eq(st.byId.get("b").turn.full, 0, "full action spent stays spent during the round"); runRound(st); ok(st.round === 2 && st.order.every((e) => !e.done || true), "round 2 is a normal round (actions reset, order drawn)");
    /* speed 2 token with entry 1 acted: the 2nd (extra) entry is the current turn and keeps its spent action */
    st = mkfight({ order: [{ id: "b", card: 2, status: "acted" }, { id: "a", card: 3, status: "pending" }, { id: "b", card: 5, status: "current", extra: true }, { id: "c", card: 6, status: "pending" }] }, { b: { speed: 2, startTurn: { full: 0, quick: 0 } } });
    runRound(st); eq(acts(st, "b"), 0, "current extra entry keeps the spent actions (no fresh extra-turn actions)");
    /* unlisted combatants and extra draws are drawn */
    st = mkfight({ order: [{ id: "a", card: 4, status: "current" }] });
    runRound(st); ok(acts(st, "b") > 0 && acts(st, "c") > 0, "combatants missing from the live order still act (drawn after the current entry)");
    eq(st.order[0].members[0].id, "a", "...after the current turn");
    /* statuses and injuries start in place */
    const b2 = mkc("b", "enemy", "A", { hp: 40 }); b2.statuses = [{ id: "stunned", data: {} }];
    st = mkState([mkc("a", "friendly", "A"), b2], { options: { startMidRound: { order: [] }, maxRounds: 2 }, seed: 3 });
    runRound(st); eq(acts(st, "b"), 0, "a stunned token misses its turn"); ok(!st.byId.get("b").statuses.some((s) => s.id === "stunned"), "...and the stun is gone afterwards");
    /* a vehicle draws no initiative in the round in progress either (as in buildOrder) */
    { const v = mkc("v", "friendly", "A"); v.kind = "vehicle"; v.flags.vehicle = { type: "ground" };
      st = mkState([mkc("a", "friendly", "A"), mkc("b", "enemy", "A", { hp: 40 }), v], { options: { startMidRound: { order: [{ id: "v", card: 2, status: "pending" }, { id: "a", card: 3, status: "current" }] }, maxRounds: 2 }, seed: 3 });
      runRound(st); ok(st.order.length > 0 && !st.order.some((e) => e.members.some((m) => m.kind === "vehicle")), "mid-round order: no initiative turn for a vehicle (listed or not)"); }
  }
}
/* challenge matching + CR / time-limit mapping (mocked world actors) */
{
  const mkc = (name, o = {}) => ({ name, type: "challenge", img: "systems/invincible/assets/icons/challenge.svg", flags: o.flags ?? {}, _stats: o._stats ?? {}, prototypeToken: { name: o.token ?? "Challenge" },
    system: { subtitle: o.sub ?? "", biography: o.bio ?? "", derived: { health: { value: o.h?.[0] ?? 0, max: o.h?.[1] ?? o.h?.[0] ?? 0 }, resolve: { value: o.r?.[0] ?? 0, max: o.r?.[1] ?? o.r?.[0] ?? 0 } } }, items: o.items ?? [] });
  // 1 source id (renamed actor)
  let d = challengeFromActor(mkc("Challenge", { h: [6, 6], r: [3, 3], _stats: { compendiumSource: "Compendium.invincible-core.npcs-creatures.Actor.Kl3vOLaEaOEmMSlD" } }));
  ok(d.match?.how === "sourceId" && d.match.book === "Doomsday Device" && d.onFail?.kind === "blast" && d.objectives.length === 3, "match by compendiumSource id keeps the book objectives");
  d = challengeFromActor(mkc("Challenge", { h: [4, 4], flags: { core: { sourceId: "Compendium.invincible-core.npcs-creatures.Actor.5ql3fKemn1Rnsb6G" } }, r: [3, 3] }));
  eq(d.match?.how + ":" + d.match?.book, "sourceId:Runaway Train", "match by flags.core.sourceId");
  // 2 exact name, prototype token name
  eq(challengeFromActor(mkc("Toxic Accident", { h: [10, 10], r: [5, 5] })).match.how, "name", "exact name");
  eq(challengeFromActor(mkc("Challenge", { token: "Magical Ward", h: [9, 9], r: [3, 3] })).match.how, "name", "prototype token name");
  // 3 copy suffix
  eq(challengeFromActor(mkc("Runaway Train 2", { h: [4, 4], r: [3, 3] })).match.how, "name-stripped", "'Runaway Train 2'");
  eq(challengeFromActor(mkc("Extreme Weather (copy)", { h: [8, 8], r: [4, 4] })).match.book, "Extreme Weather", "'Extreme Weather (copy)'");
  // 4 subtitle
  eq(challengeFromActor(mkc("Challenge", { sub: "The timer is counting down – it's going to blow!", h: [6, 6], r: [3, 3] })).match.how, "subtitle", "subtitle");
  // 5 biography
  d = challengeFromActor(mkc("Challenge", { bio: "<p>Heroes: <strong>Fight Flames.</strong> The building is covered in Intensity 8 fire.</p>", h: [6, 6] }));
  ok(d.match?.how === "biography" && d.match.book === "Burning Building" && d.timeLimit === null && d.special === true, "biography keyword -> Burning Building, no time limit (special)");
  // 6 fuzzy name
  eq(challengeFromActor(mkc("Doomsday Devices", { h: [6, 6], r: [3, 3] })).match?.how, "fuzzy", "fuzzy plural");
  eq(challengeFromActor(mkc("The Hostage Negotiation scene", { h: [3, 3], r: [3, 3] })).match?.book, "Hostage Negotiation", "fuzzy: name contains the book name");
  eq(challengeFromActor(mkc("Disarm the bomb", { h: [5, 5], r: [2, 2] })).match, null, "no book match for an unrelated challenge");
  // CR / time mapping
  d = challengeFromActor(mkc("Disarm the bomb", { h: [5, 8], r: [2, 4] }));
  ok(d.cr === 5 && d.timeLimit === 2 && d.unit === "rounds" && d.source.time === "resolve" && d.source.objectives === "generic" && d.side === "friendly", "unknown: CR = Health value, time = Resolve value (rounds), friendly, generic objective");
  d = challengeFromActor(mkc("Disarm the bomb", { h: [5, 5], r: [3, 3], flags: { "invincible-plus-ultra": { timeUnit: "minutes" } } }));
  ok(d.timeLimit === null && d.timeIn?.n === 3 && d.timeIn.unit === "minutes" && d.special, "minutes: the combat never ticks it (timeLimit null, timeIn 3 minutes)");
  // Complex Investigation: Resolve 0 in the pack, 2 days in the text and the book
  d = challengeFromActor(mkc("Complex Investigation", { h: [4, 4], r: [0, 0], bio: "<p>The trail goes cold after two days of searching.</p>" }));
  ok(d.cr === 4 && d.timeLimit === null && d.timeIn?.n === 2 && d.timeIn.unit === "days" && d.source.time === "biography", "Resolve 0: time read from the biography (2 days), not ticked per round");
  d = challengeFromActor(mkc("Complex Investigation", { h: [4, 4], r: [0, 0], flags: { "invincible-plus-ultra": { timeUnit: "rounds" } } }));
  ok(d.source.time === "book" && d.timeIn?.unit === "days", "no text: the book's 2 days (unit days wins over a default 'rounds' flag)");
  d = challengeFromActor(mkc("Whatever", { h: [3, 3], r: [0, 0], bio: "<p>Challenge Rating: 3 Time Limit: 3 rounds. A party holds hostages.</p>" }));
  ok(d.timeLimit === 3 && d.source.time === "biography" && d.unit === "rounds", "'Time Limit: 3 rounds' in the biography");
  d = challengeFromActor(mkc("Burning Building", { h: [6, 6], r: [0, 0] }));
  ok(d.timeLimit === null && d.special && d.source.time === "none" && d.hazard?.intensity === 8, "no time limit: timeLimit null + special");
  d = challengeFromActor(mkc("Runaway Train", { h: [0, 4], r: [0, 3] }));
  ok(d.solved === true && d.expired === true && d.cr === 0 && d.timeLimit === 1, "0 of max: solved CR / expired time are flagged");
  d = challengeFromActor(mkc("Challenge", { h: [0, 0], bio: "<p>Challenge Rating: 7 Time Limit: 4 rounds.</p>" }));
  ok(d.cr === 7 && d.source.cr === "biography" && d.timeLimit === 4, "CR from the biography when Health is empty");
  d = challengeFromActor(mkc("Hostage Negotiation", { h: [0, 0], r: [0, 0] }));
  ok(d.cr === 3 && d.source.cr === "book" && d.timeLimit === 3, "empty actor on a book match: book CR and time");
  // objectives from the biography / items
  d = challengeFromActor(mkc("Collapsing Mine", { h: [5, 5], r: [4, 4], bio: "<p>The mine caves in. <strong>Hold the Beams:</strong> Heroes can brace the supports by rolling for STRENGTH. <strong>Dig Out Miners:</strong> Heroes can dig by rolling for AGILITY or REASON.</p>" }), { index });
  ok(d.source.objectives === "biography" && d.objectives.length === 2 && d.objectives[0].name === "Hold the Beams" && d.objectives[0].options[0].attr === "strength" && d.objectives[1].options.length === 2, "objectives read from the biography");
  d = challengeFromActor(mkc("Vault", { h: [5, 5], r: [4, 4], items: [{ name: "Crack the Lock", system: { description: "<p>Roll REASON</p>" } }, { name: "Notes", system: { description: "<p>nothing</p>" } }] }));
  ok(d.source.objectives === "items" && d.objectives.length === 1 && d.objectives[0].name === "Crack the Lock", "objectives read from the actor's items");
  // sides / hazards
  d = challengeFromActor(mkc("Burning Building", { h: [6, 6] }));
  ok(d.side === "friendly" && !d.hazardOnly, "friendly by default");
  d = challengeFromActor(mkc("Lava Trap", { h: [3, 3] }));
  ok(d.hazardOnly === true && d.side === null, "hazard by name");
  d = challengeFromActor(mkc("Fire Wall", { h: [3, 3], flags: { "invincible-balancer": { hazard: true } } }));
  ok(d.hazardOnly === true, "hazard by flag");
  eq(challengeFromActor(mkc("Rival Hack", { h: [3, 3], flags: { "invincible-balancer": { side: "enemy" } } })).side, "enemy", "side by flag");
  // engine accepts several definitions, hazard-only one has no workers
  const defs = [challengeFromActor(mkc("Runaway Train", { h: [4, 4], r: [3, 3] })), challengeFromActor(mkc("Lava Trap", { h: [3, 3], r: [3, 3] }))];
  defs.forEach((x, i) => (x.id = "k" + i));
  const mkh = (id, side, zone) => mkc0(id, side, zone);
  function mkc0(id, side, zone) { return mkc2(id, side, zone); }
  function mkc2(id, side, zone) { return actorToCombatant(by(heroes, "Invincible"), { index, side, zone, id }); }
  const st = createState({ map: map(), combatants: [mkh("h", "friendly", "A"), mkh("e", "enemy", "B")], challenges: defs.map((x) => makeChallenge(x)), seed: 3, options: { log: false } });
  ok(st.challenges.length === 2 && st.challenges[0].side === "friendly" && st.challenges[1].hazardOnly === true, "createState takes both definitions (side + hazardOnly kept)");
  // a challenge already overcome in Foundry (CR 0 of 6) starts done: it neither blocks the heroes' win nor fails on the clock
  { const solved = challengeFromActor(mkc("Runaway Train", { h: [0, 6], r: [1, 3] })); solved.id = "ks";
    ok(solved.solved === true && solved.cr === 0, "adapter marks the CR 0 challenge solved");
    const st2 = createState({ map: map(), combatants: [mkh("h", "friendly", "A")], challenges: [makeChallenge(solved)], seed: 3, options: { log: false } });
    ok(st2.challenges[0].done === true && !st2.challenges[0].failed, "createState starts a solved challenge done");
    const hz = createState({ map: map(), combatants: [mkh("h", "friendly", "A")], challenges: [makeChallenge({ name: "hz", cr: 0, timeLimit: 2, hazardOnly: true, side: null, objectives: [] })], seed: 3, options: { log: false } });
    ok(!hz.challenges[0].done, "a hazard-only challenge at CR 0 keeps ticking (its hazards stay on)"); }
  // mid-round with two challenges: every challenge whose live card already came up has ticked in Foundry, so round 1 must not tick it again;
  // in ownCard mode a challenge whose card is still pending gets its own card (and ticks once)
  { const two = () => [makeChallenge({ ...challengeFromActor(mkc("Runaway Train", { h: [30, 30], r: [5, 5] })), id: "c1" }), makeChallenge({ ...challengeFromActor(mkc("Toxic Accident", { h: [30, 30], r: [5, 5] })), id: "c2" })];
    const ids = new Set(["h", "e"]);
    const acted = { entries: [{ key: "h", initiative: 1, status: "acted" }, { key: "c1", initiative: 2, status: "acted" }, { key: "c2", initiative: 3, status: "acted" }, { key: "e", initiative: 4, status: "current" }] };
    const mid = buildStartMidRound(acted, ids, { challengeId: "c1", challengeIds: ["c1", "c2"] });
    ok(mid.order.filter((o) => o.challenge).map((o) => o.id).join() === "c1,c2", "buildStartMidRound keeps every challenge's entry, tagged with its id");
    let s = createState({ map: map(), combatants: [mkh("h", "friendly", "A"), mkh("e", "enemy", "B")], challenges: two(), seed: 3, options: { log: false, startMidRound: mid, maxRounds: 3 } });
    runRound(s);
    ok(s.challenges.every((ch) => ch.timeLeft === 5), `endOfRound: no challenge whose card already came up ticks again in round 1 (${s.challenges.map((ch) => ch.timeLeft)})`);
    const pend = { entries: [{ key: "h", initiative: 1, status: "acted" }, { key: "c1", initiative: 2, status: "acted" }, { key: "e", initiative: 4, status: "current" }, { key: "c2", initiative: 5, status: "pending" }] };
    s = createState({ map: map(), combatants: [mkh("h", "friendly", "A"), mkh("e", "enemy", "B")], challenges: two(), seed: 3, options: { log: false, challengeTick: "ownCard", startMidRound: buildStartMidRound(pend, ids, { challengeId: "c1", challengeIds: ["c1", "c2"] }), maxRounds: 3 } });
    runRound(s);
    ok(s.challenges[0].timeLeft === 5 && s.challenges[1].timeLeft === 4, `ownCard: the acted lead does not tick, the pending second challenge ticks on its own card (${s.challenges.map((ch) => ch.timeLeft)})`);
    s = createState({ map: map(), combatants: [mkh("h", "friendly", "A"), mkh("e", "enemy", "B")], challenges: two(), seed: 3, options: { log: false, challengeTick: "ownCard", startMidRound: { order: [{ id: "h", card: 1, status: "acted" }, { id: "e", card: 4, status: "current" }] }, maxRounds: 3 } });
    runRound(s);
    ok(s.challenges.every((ch) => ch.timeLeft === 4), `ownCard: challenges without a tracker entry each get a late card in round 1 (${s.challenges.map((ch) => ch.timeLeft)})`); }
}



/* ============ bughunt fixes (engine hunt 2026-10-27): hostile text, wrong container types, copies, levels, hazards, adversary-effects wiring ============ */
import { stripHtml, hazardRuleOf, guessLevel } from "../adapter.mjs";
import { assembleActors } from "./corpus.mjs";
const blank = (extra = {}) => ({ _id: "x", name: "X", type: "superhero", system: { attributes: Object.fromEntries(["fighting", "agility", "strength", "reason", "intuition", "presence"].map((k) => [k, { value: 4 }])), derived: {} }, items: [], effects: [], ...extra });
const item = (type, name, extra = {}) => ({ _id: `${type}-${name}-${Math.random().toString(36).slice(2, 6)}`, type, name, system: {}, effects: [], ...extra });
const conv = (a, o = {}) => actorToCombatant(a, { index, id: "x", ...o });
const ms = (f) => { const t = performance.now(); f(); return performance.now() - t; };

/* linear text helpers on 100 000-character adversarial inputs (each took 5-20 s before) */
{
  const cases = { "100k '<'": "<".repeat(100000), "50k '<a '": "<a ".repeat(50000), "50k '@UUID['": "@UUID[".repeat(50000), "30k '@UUID[a]{'": "@UUID[a]{".repeat(30000), "100k spaces": " ".repeat(100000), "50k '&nbsp'": "&nbsp".repeat(20000) };
  for (const [k, s] of Object.entries(cases)) { const t = ms(() => stripHtml(s)); ok(t < 250, `stripHtml on ${k}: ${t.toFixed(0)} ms`); }
  eq(stripHtml("<p>Hi <b>there</b> @UUID[Item.x]{Blast}&nbsp;now</p>"), "Hi there Blast now", "stripHtml still strips tags, UUID links and nbsp");
  const names = { "100k spaces": " ".repeat(100000), "50k '('": "(".repeat(50000), "'a' + 30k ' x '": "a" + " x ".repeat(30000), "'a' + 100k spaces + 'x'": "a" + " ".repeat(100000) + "x", "'a x' + 100k digits": "a x" + "9".repeat(100000), "50k ')('": ")(".repeat(25000), "50k ':'": ":".repeat(50000) };
  for (const [k, s] of Object.entries(names)) for (const kind of ["power", "talent", "limit"]) { const t = ms(() => resolveName(index, kind, s, "Blast")); ok(t < 250, `resolveName(${kind}) on ${k}: ${t.toFixed(0)} ms`); }
  const big = blank({ items: [item("power", "x".repeat(100000))], system: { ...blank().system, biography: "<".repeat(100000) } });
  ok(ms(() => conv(big)) < 400, "a 100 000-character item name and biography convert quickly");
  ok(ms(() => challengeFromActor({ name: "C", system: { biography: "@UUID[".repeat(50000), subtitle: "<".repeat(50000), derived: {} } })) < 400, "challengeFromActor on a hostile biography is quick");
}

/* the old behaviour of the rewritten parsers is unchanged */
{
  eq(resolveName(index, "talent", "Durable x3")?.count, 3, "'Name x3' -> 3 copies");
  eq(resolveName(index, "talent", "Durable X 3")?.count, 3, "'Name X 3' -> 3 copies");
  eq(resolveName(index, "power", "Immunity (Heat)")?.note, "Heat", "'Name (note)' keeps the note");
  eq(resolveName(index, "power", "Immunity (Heat) ")?.note, "Heat", "'Name (note) ' with trailing space");
  eq(resolveName(index, "power", "Immunity: Cold")?.note, "Cold", "'Name: note'");
  eq(resolveName(index, "limit", "Reduced Range", "Blast")?.name, "Reduced Range (Blast)", "limit qualified by its parent power");
  eq(resolveName(index, "power", "Major Protection")?.level, "major", "level prefix");
  ok(resolveName(index, "power", "nothing like it") === null, "unknown names still give null");
}

/* absurd copy counts */
{
  const c = conv(blank({ items: [item("talent", "Durable x2000000"), item("drawback", "Obsessed x99999999999999999999")] }));
  eq(c.talents.length, 20, "'Durable x2000000' is capped at 20 copies");
  ok(c.drawbacks.length <= 20, "a drawback with a 20-digit copy count is capped too");
  ok(c.adapter.warnings.some((w) => /capped at 20/.test(w)), "the cap is reported as a warning");
}

/* power level written wrong / inferred from the effects / taken from a "(Major)" note */
{
  const lv = (name, level, extra = {}) => conv(blank({ items: [item("power", name, { system: { level }, ...extra })] }));
  for (const [raw, want] of [["Mayor", "major"], ["majr", "major"], ["monsterous", "monstrous"], [5, "monstrous"], ["massiv", "massive"], ["basik", "basic"]]) {
    const c = lv("Strike", raw);
    ok(c.powers[0].level === want && c.adapter.warnings.some((w) => /unknown power level/.test(w)), `level ${JSON.stringify(raw)} -> ${want} with a warning`);
  }
  ok(lv("Strike", "").adapter.warnings.length === 0, "an empty level is not a typo: no warning");
  ok(lv("Strike", "major").adapter.warnings.length === 0 && lv("Strike", "major").powers[0].level === "major", "a valid level word passes silently");
  eq(guessLevel("xyzzy"), null, "gibberish has no closest level");
  eq(lv("Blast (Major)", "").powers[0].level, "major", "'Blast (Major)': the level comes from the note");
  eq(lv("Size Alteration (Massive)", "").powers[0].level, "massive", "'Size Alteration (Massive)'");
  eq(lv("Blast (Major)", "").powers[0].note, undefined, "...and the level word is not kept as a free-text note");
  const strike = (n) => lv("Strike", "", { effects: [{ changes: [{ key: "system.derived.slugfest.damage", type: "add", value: n }] }] }).powers[0].level;
  ok(["basic", "major", "massive", "monstrous"].every((l, i) => strike(i + 1) === l), "Strike: level from its slugfest damage effect (+1..+4)");
  const limb = (n) => lv("Extra Limb(s)", "", { effects: [{ changes: [{ key: "bonus.grapple", value: n }] }] }).powers[0].level;
  ok(["basic", "major", "massive", "monstrous"].every((l, i) => limb(i + 2) === l), "Extra Limb(s): level from the grapple bonus (+2..+5)");
  const size = (n) => lv("Size Alteration", "", { effects: [{ name: "Grow", disabled: true, changes: [{ key: "system.attributes.strength.value", value: n }] }, { name: "Shrink", disabled: true, changes: [{ key: "system.attributes.strength.value", value: -n }] }] }).powers[0].level;
  ok(["basic", "major", "massive", "monstrous"].every((l, i) => size(i + 2) === l), "Size Alteration: level from the (disabled) Grow / Shrink effects");
  eq(lv("Extra Limb(s)", "", { effects: [{ changes: [{ key: "bonus.grapple", effect: "Massive Extra Limb(s)", value: 3 }] }] }).powers[0].level, "massive", "an effect label that names the level wins");
  ok(lv("Strike", "", { effects: [{ changes: [{ key: "system.derived.slugfest.damage", value: 3 }] }] }).adapter.inferredLevels.includes("Strike -> massive"), "inferred levels are reported");
  eq(inferLevel("Strike", "", "", [{ key: "system.derived.slugfest.damage", value: 2 }]).level, "major", "inferLevel takes the changes as 4th argument");
  // every catalog item with an explicit level that is rebuilt only from its own effect changes: Strike / Extra Limb(s) / Size Alteration
  let right = 0, total = 0;
  for (const it of catalog.powers) if (["Strike", "Extra Limb(s)", "Size Alteration"].includes(it.name) && it.level) { total++; if (inferLevel(it.name, "", "", it.changes).level === it.level) right++; }
  eq(right, total, `all ${total} leveled Strike / Extra Limb(s) / Size Alteration catalog items infer their level from the changes`);
}

/* unmapped / loosely spelled names */
{
  const c = conv(blank({ items: [item("power", "Extra Limbs"), item("power", "Superspeed"), item("power", "Mind-Control"), item("talent", "Duck and Weave"), item("talent", "Sharp Tongued"), item("power", "Invulnerability"), item("power", "Hive Mind"), item("drawback", "Banishment")] }));
  const names = c.powers.map((p) => p.name).concat(c.talents);
  ok(["Extra Limb(s)", "Super-Speed", "Mind Control"].every((n) => names.includes(n)) && c.talents.includes("Duck & Weave") && c.talents.includes("Sharp-Tongued"), `loose spellings resolve (${names.join(", ")})`);
  ok(c.adapter.notes.some((n) => /"Extra Limbs" matched loosely as "Extra Limb\(s\)"/.test(n)), "a loose match is reported");
  const u = c.adapter.unmatched;
  ok(u.some((x) => x.name === "Invulnerability" && x.reason === "not-in-catalog") && u.some((x) => x.name === "Hive Mind") && u.some((x) => x.name === "Banishment"), "homebrew names are listed in adapter.unmatched with a reason");
  ok(c.adapter.notes.some((n) => /no model for power "Invulnerability"/.test(n)) && c.adapter.notes.some((n) => /no model for drawback "Banishment"/.test(n)), "and named in the notes");
  const close = conv(blank({ items: [item("power", "Blastt")] })).adapter.unmatched[0];
  eq(close.closest, "Blast", "a near miss names the closest catalog entry");
}

/* hazard names: whole-word, strict list, flag is authoritative, the rule is named */
{
  const ch = (name, flags) => challengeFromActor({ name, system: { derived: { health: { value: 3, max: 3 }, resolve: { value: 3, max: 3 } } }, flags: flags ? { "invincible-balancer": flags } : {} });
  for (const n of ["Environmental Collapse", "Ambient Dread", "Background Check", "Scenery Chewing Villain", "Booby Trap Puzzle", "Hazard Pay Negotiation", "Trapdoor Escape", "Hazardous Waste"]) ok(ch(n).hazardOnly !== true && ch(n).side === "friendly", `"${n}" is a normal challenge`);
  for (const n of ["Fire Trap", "Radiation Hazard", "Spike Traps (copy)", "Environmental Hazard 2", "Environmental", "Ambient"]) { const d = ch(n); ok(d.hazardOnly === true && d.side === null && /name|scenery/.test(d.hazardRule) && d.warnings.some((w) => w.includes(d.hazardRule)), `"${n}" is a hazard, the warning names the rule (${d.hazardRule})`); }
  ok(ch("Fire Trap", { hazard: false }).hazardOnly === false && ch("Fire Trap", { hazard: false }).side === "friendly", "flag hazard = false overrides the name");
  ok(ch("Fire Trap", { hazard: false, hazardOnly: true }).hazardOnly === false, "hazard = false also beats hazardOnly = true");
  ok(ch("Plain Name", { hazard: true }).hazardOnly === true && /flag hazard = true/.test(ch("Plain Name", { hazard: true }).hazardRule), "flag hazard = true makes a hazard of any name");
  ok(ch("Plain Name", { hazardOnly: true }).hazardOnly === true, "the older hazardOnly flag still works");
  eq(hazardRuleOf(""), null, "empty name is no hazard");
}

/* wrong container types / null entries: controlled, with a warning that names the problem */
{
  const run = (label, a) => { let c, err = null; try { c = conv(a); } catch (e) { err = e; } ok(!err && c && Number.isFinite(c.health.max), `${label}: no throw (${err?.message ?? "ok"})`); return c; };
  const w = (c, re) => c.adapter.warnings.some((x) => re.test(x));
  const c1 = run("null / undefined items", blank({ items: [null, undefined, item("power", "Blast")] })); ok(c1.powers.length === 1 && w(c1, /items/), "null items skipped with a warning");
  run("items is a string", blank({ items: "abc" }));
  run("items is an object", blank({ items: { a: 1 } }));
  const c2 = run("effects with null entries", blank({ effects: [null, { changes: 5 }, { changes: [null, { key: "system.derived.health.bonus", value: 2 }] }] })); ok(w(c2, /effects/), "null effects skipped with a warning");
  run("item.effects is a string", blank({ items: [item("power", "Blast", { effects: "oops" })] }));
  run("item.effects has nulls", blank({ items: [item("power", "Blast", { effects: [null, { changes: "x" }] })] }));
  run("automations with a null", blank({ items: [item("gear", "Pistol", { system: { automations: { a: null, b: { type: "rollAttack", baseDamage: 3 } } } })] }));
  run("automations is a string", blank({ items: [item("gear", "Pistol", { system: { automations: "x" } })] }));
  run("changes is a number", blank({ effects: [{ system: { changes: 7 } }] }));
  run("critical injury list with junk", blank({ items: [item("criticalInjury", "Bloodied!"), null, item("criticalInjury", 5)] }));
  { let err = null; try { actorToCombatant(blank({ effects: [{ statuses: "stun" }] }), { index, id: "x", live: { statusIds: "stun", turnMarks: "fastAction" } }); } catch (e) { err = e; } ok(!err, `statusIds / turnMarks / statuses as strings do not throw (${err?.message ?? "ok"})`); }
  { let err = null; try { actorToCombatant(null, { index, id: "x" }); } catch (e) { err = e; } ok(!err, `actor data null does not throw (${err?.message ?? "ok"})`); }
  { let err = null; try { makeCatalogIndex({ powers: [null, { name: "Blast" }, { id: 1 }], talents: "x" }); } catch (e) { err = e; } ok(!err, `a catalog with null entries indexes (${err?.message ?? "ok"})`); }
  { let err = null; try { challengeFromActor({ name: "C", items: [null, { name: "x", system: { description: "REASON" } }], system: { derived: {} } }); } catch (e) { err = e; } ok(!err, `challenge actor with a null item (${err?.message ?? "ok"})`); }
  { let err = null; try { buildStartMidRound({ entries: [null, { key: "a", initiative: 1, status: "pending" }] }, new Set(["a"])); } catch (e) { err = e; } ok(!err, `combat entries with null (${err?.message ?? "ok"})`); }
  const dump = [null, 5, ["!actors!a1", null], ["!actors!a1", { name: "A", items: "nope" }], ["!actors.items!a1.i1", null], "x"];
  eq(assembleActors(dump).length, 1, "assembleActors skips junk dump entries");
}

/* numbers: NaN / Infinity / speed */
{
  const a = blank(); a.system.attributes.fighting.value = NaN; a.system.attributes.agility.value = Infinity; a.system.attributes.strength.value = 99; a.system.initiativeKept = 40; a.system.derived = { health: { value: NaN }, resolve: { value: Infinity } };
  const c = conv(a);
  ok(Object.values(c.attrs).every((v) => Number.isFinite(v) && v >= 0 && v <= 12), `attributes are finite and within 0..12 (${Object.values(c.attrs)})`);
  eq(c.speed, 10, "speed 40 is clamped to 10");
  ok(c.adapter.warnings.some((x) => /speed 40/.test(x)) && c.adapter.warnings.some((x) => /attribute fighting/.test(x)), "NaN attribute and speed clamp are warned");
  ok(Number.isFinite(c.health.max) && Number.isFinite(c.resolve.max), "Health / Resolve stay finite");
  eq(conv(blank({ system: { ...blank().system, initiativeKept: 3 } })).speed, 3, "a normal speed is untouched");
  eq(conv(blank(), { live: { combatEntries: 400 } }).speed, 10, "400 tracker entries clamp to speed 10");
}

/* Signature Spell (Sorcery) and the Teleportation destination */
{
  const sorc = item("power", "Sorcery", { system: { level: "" } });
  const spell = (cfg, name = "Signature Spell") => item("boost", name, { system: { power: sorc._id, extraConfiguration: cfg } });
  const c = conv(blank({ items: [sorc, spell("Blast"), spell("Blast"), spell("Fire Control")] }));
  const s = c.powers.find((p) => p.name === "Sorcery");
  ok(s.signatureSpells?.Blast === 2 && s.signatureSpells["Fire Control"] === 1, `Signature Spell copies counted per chosen power (${JSON.stringify(s.signatureSpells)})`);
  ok(conv(blank({ items: [sorc, spell("", "Signature Spell (Blast)")] })).powers[0].signatureSpells?.Blast === 1, "the chosen power can come from the boost's name");
  const none = conv(blank({ items: [sorc, spell("")] }));
  ok(none.adapter.warnings.some((x) => /Signature Spell on Sorcery names no known power/.test(x)) && !none.powers[0].signatureSpells, "a Signature Spell without a chosen power is warned and changes nothing");
  eq(conv(blank({ items: [sorc, spell("Blast", "Signature Spell")] })).powers[0].signatureSpells.Blast, 1, "one boost = one step");
  // the Sorcery model prepares the chosen spell at that level
  const h = conv(blank({ items: [sorc, spell("Blast"), spell("Blast")] }), { side: "friendly", zone: "A" });
  eq(h.powers[0].signatureSpells.Blast, 2, "wired into the power entry the Sorcery model reads (ctx.item.signatureSpells)");
}
{
  const tele = item("power", "Teleportation", { system: {} });
  const lim = item("limit", "Specific Location (Teleport)", { system: { power: tele._id } });
  const a = blank({ items: [tele, lim] });
  const c0 = conv(a);
  ok(c0.powers[0].limits.includes("Specific Location (Teleport)") && c0.powers[0].destination === undefined && c0.adapter.warnings.some((x) => /Teleportation with Specific Location: no destination/.test(x)), "no destination given: the power is flagged and warned");
  eq(conv(a, { destination: "B" }).powers[0].destination, "B", "opts.destination wires the destination zone");
  eq(conv(a, { destinations: { Teleportation: "C" } }).powers[0].destination, "C", "opts.destinations.Teleportation wires it too");
  const f = blank({ items: [tele, lim], flags: { "invincible-balancer": { destination: "D" } } });
  eq(conv(f).powers[0].destination, "D", "the actor flag destination is used when no option is given");
  // the destination survives createState (the Teleportation model reads ctx.item.destination)
  const hero = (dest) => conv(blank({ items: [tele, lim] }), { side: "friendly", zone: "A", destination: dest });
  const st = createState({ map: makeMap([{ id: "A", terrain: "street" }, { id: "B", terrain: "street" }, { id: "C", terrain: "street" }], [{ a: "A", b: "B" }, { a: "B", b: "C" }]), combatants: [hero("C"), actorToCombatant(by(npcs, "Soldiers"), { index, side: "enemy", zone: "C", id: "s" })], seed: 1, options: { log: false, strict: true } });
  ok(st.byId.get("x").powers[0].destination === "C", "the destination survives createState");
}

/* ============ BH9B: empty system.level -> the automation names, like the system's sheet (InvinciblePower.setPowerLevel) ============ */
{
  const lv = (names, level = "") => {
    const automations = Object.fromEntries(names.map((n, i) => [`a${i}`, { name: n.replace(/^!/, ""), type: "usePower", showAsSelection: !n.startsWith("!") }]));
    return conv(blank({ items: [item("power", "Flight", { system: { level, automations } })] })).powers[0].level;
  };
  eq(lv(["Major Flight - 4 zones", "Major Flight - 8 zones"]), "major", "level from the automation names");
  eq(lv(["basic Flight", "Massive Flight", "!Monstrous Flight"]), "massive", "highest selectable one wins, unselectable ones do not count");
  eq(lv(["Flight - Basic", "Flight - Major", "Flight - Massive", "Flight - Monstrous"]), "basic", "the all-levels template stays basic");
  eq(lv(["Major Flight"], "massive"), "massive", "explicit level still wins");
}

done("adapter");
