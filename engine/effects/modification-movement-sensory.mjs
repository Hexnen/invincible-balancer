/* Effect models: Modification, Movement and Sensory powers (+ their boosts and limits) of the Invincible simulator.
   Rules: book ch.3 (power texts, paraphrased here, numbers only) and ch.4 (Movement, Maps & Zones, Slugfest, Charge, Grapple, Surprise Attack).
   Boosts and limits are implemented INSIDE their parent power model (read through ctx.boosts / ctx.limits); the registered boost / limit entries are
   markers that point to the parent, so the engine must not run them a second time.
   Conventions assumed of the engine (listed under `needs` in the coverage file):
   - Offer.stress is paid by the engine before run(); run() never calls api.stress for the offer's own stress.
   - Interrupt offers marked `auto: true` are resolved by the engine without the AI choosing (passive effects); they may set event.cancel (attack
     forfeited) or event.autoMiss (attack misses) on the event object.
   - Flags published for the core on c.flags: moveZones, spotPenalty, attackPenalty, slugfestReach, noSurprise, hazardImmune, ... (see each model). */
import { ALT, passable, distance as zdist, canSlugfest, altitudeCost } from "../zones.mjs";
import { opposed } from "../dice.mjs";
import { guardReg, setSlugfestSource, recomputeSlugfest, liveFlag } from "./shared.mjs";

/* ---------- small helpers ---------- */
const LV = ["basic", "major", "massive", "monstrous"];
const lvi = (ctx) => Math.max(0, LV.indexOf(ctx?.level ?? "basic"));
const hasB = (ctx, n) => (ctx?.boosts ?? []).includes(n);
const hasL = (ctx, n) => (ctx?.limits ?? []).includes(n);
const flags = (c) => (c.flags ??= {});
const half = (n) => Math.ceil(n / 2);
const RESOLVE_VALUE = 0.5;           // AI hint unit: Health points of swing per point of Resolve (tactics.mjs resolveValue / banterValue)
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const alive = (x) => x && !x.dead && !x.broken;
const offer = (o) => ({ cost: "free", stress: 0, kind: "utility", attr: null, dice: 0, targets: "self", range: null, ...o });
const apiOf = (ctx, state) => ctx?.api ?? state?.api;
const canStress = (c) => !c.stressedOut;
const quickLeft = (c) => (c.turn ? Math.max(0, c.turn.quick) : 1);       // MOD-TALENTS: the core's turn.quick is the REMAINING quick actions (spentQuick only counts)
const fullLeft = (c) => (c.turn ? Math.max(0, c.turn.full) : 1);
const mapOf = (state) => state?.map ?? state?.zoneMap ?? null;
const hasStatus = (c, id) => (c.statuses ?? []).some((s) => s.id === id);
const missing = (c) => (c.health ? c.health.max - c.health.value : 0);
const sixesOf = (r) => r?.sixes ?? 0;
const slugDamage = (c) => c.slugfestDamageOverride ?? half(c.attrs.strength) + (c.slugfestBonus ?? 0);
const isGrappleRoll = (r) => r?.attackerKind === "grapple" || r?.grapple === true || r?.target === "grapple" || r?.offer?.id === "grapple" || r?.offer?.grapple === true;
const isChargeRoll = (r) => r?.attackerKind === "charge" || r?.charge === true || r?.offer?.id === "charge" || r?.offer?.charge === true;
const physicalAttr = (a) => a === "fighting" || a === "agility" || a === "strength";

/* change one attribute (clamped 1..12) and keep Slugfest Damage override in step; returns the delta really applied */
function shiftAttr(c, key, delta) {
  const old = c.attrs[key];
  const nv = clamp(old + delta, 1, 12);
  c.attrs[key] = nv;
  if (key === "strength" && c.slugfestDamageOverride != null) c.slugfestDamageOverride = Math.max(0, c.slugfestDamageOverride + half(nv) - half(old));
  return nv - old;
}

/* ---------- zone / movement helpers ---------- */
const WATER = ["water", "river", "lake", "harbor", "sea", "ocean", "pool", "sewer"];
const isWater = (z) => z?.water === true || WATER.includes(z?.terrain);
/* a zone with something tall to anchor a line to (rooftop, trees, cranes); unknown terrain counts as city */
const isAnchor = (z) => z?.elevatedPossible ?? !["open", "field", "desert", "water", "sea", "ocean"].includes(z?.terrain);
function nearAnchor(map, id, strictOwn) {
  const z = map.zones.get(id);
  if (isAnchor(z)) return true;
  if (strictOwn) return false;
  return (map.adj.get(id) ?? []).some(({ to }) => isAnchor(map.zones.get(to)));
}
/* breadth first reach: Map zone -> { d, from }; `ignore` = cross any border (aerial / burrowing / phasing); ok(zoneObj, id) filters entered zones */
function reachMap(map, start, n, { ignore = false, ok = null } = {}) {
  const seen = new Map([[start, { d: 0, from: null }]]);
  const q = [start];
  while (q.length) {
    const cur = q.shift();
    const d = seen.get(cur).d;
    if (d >= n) continue;
    for (const { to, edge } of map.adj.get(cur) ?? []) {
      if (seen.has(to) || (!ignore && !passable(edge))) continue;
      if (ok && !ok(map.zones.get(to), to)) continue;
      seen.set(to, { d: d + 1, from: cur });
      q.push(to);
    }
  }
  return seen;
}
const pathOf = (seen, zone) => { const p = []; for (let z = zone; z != null; z = seen.get(z).from) p.push(z); return p.reverse(); };
function hdist(map, a, b) { return zdist(map, { zone: a, alt: 0 }, { zone: b, alt: 0 }); }

/* where would a movement of up to n zones bring c towards target t? returns { zone, alt, moved, reaches, path } or null when it does not help */
function plan(state, c, t, api, S, n) {
  if (c.alt >= ALT.sky || t.alt >= ALT.sky) return null;
  const map = mapOf(state);
  let zone = c.zone, moved = 0, path = [c.zone];
  if (map) {
    const seen = reachMap(map, c.zone, n, { ignore: S.ignore || flags(c).intangible, ok: S.jump ? null : S.ok });
    let best = null;
    for (const [z, info] of seen) {
      if (S.jump && S.ok && z !== c.zone && !S.ok(map.zones.get(z), z)) continue;   // teleport: only the destination has to be allowed
      const rem = hdist(map, z, t.zone);
      if (!best || rem < best.rem || (rem === best.rem && info.d < best.d)) best = { z, rem, d: info.d };
    }
    zone = best.z; moved = best.d; path = pathOf(seen, zone);
    if (hdist(map, zone, t.zone) >= hdist(map, c.zone, t.zone) && zone !== t.zone) return null;
  } else {
    const d = api?.distance ? api.distance(c, t) : 0;
    if (d > n) return null;
    zone = t.zone; moved = d;
  }
  const reaches = zone === t.zone;
  let alt = S.groundOnly ? ALT.ground : Math.min(c.alt, ALT.elevated);
  if (reaches && !S.groundOnly && t.alt <= ALT.elevated) alt = t.alt;
  if (S.glide) alt = Math.min(alt, c.alt);
  if (zone === c.zone && alt === c.alt) return null;
  return { zone, alt, moved, reaches, path };
}

function applyPlan(state, c, p, api, S) {
  if (p.zone !== c.zone) api.move(c, p.zone);
  if (p.alt !== c.alt) api.setAlt(c, p.alt);
  if (S.tunnel && mapOf(state)) {                       // Tunneling: the borders crossed stay open for a few minutes (everyone can follow)
    const map = mapOf(state);
    for (let i = 0; i + 1 < p.path.length; i++) {
      const e = (map.adj.get(p.path[i]) ?? []).find((x) => x.to === p.path[i + 1])?.edge;
      if (e && !passable(e)) { e.open = true; e.tunnel = true; }
    }
  }
  if (S.glide) flags(c).glidedThisTurn = true;
}

/* approach offers of one movement power: base zones for free, double zones for 1 stress; quick action, or full action when no quick one is left */
function moveOffers(c, state, ctx, S) {
  const out = [];
  if (c.alt >= ALT.sky || S.disabled) return out;
  const cost = quickLeft(c) > 0 ? "quick" : fullLeft(c) > 0 ? "full" : null;
  if (!cost) return out;
  const api = apiOf(ctx, state);
  for (const boosted of S.boostedN ? [false, true] : [false]) {
    if (boosted && !canStress(c)) continue;
    const n = boosted ? S.boostedN : S.n;
    out.push(offer({
      id: `${S.id}-${boosted ? "boost" : "base"}-${cost}`, label: `${S.label} ${n} zones${boosted ? " (1 stress)" : ""}`, cost, stress: boosted ? 1 : 0,
      kind: "move", targets: "enemy", zones: n,
      score: (st, cc, t) => {
        const p = plan(st, cc, t, api, S, n);
        if (!p) return -1;
        if (boosted) { const q = plan(st, cc, t, api, S, S.n); if (q && q.reaches) return -1; }
        return (p.reaches ? 10 : 4 + p.moved) - (cost === "full" ? 1 : 0) - (boosted ? 1 : 0);
      },
      run: (st, cc, t, a) => {
        const p = plan(st, cc, t, a, S, n);
        if (!p) return { moved: 0 };
        applyPlan(st, cc, p, a, S);
        return { moved: p.moved, zone: p.zone, alt: p.alt, power: S.power };
      },
    }));
  }
  return out;
}

/* Flight style altitude changes: sky high / orbit cost a full action, ground <-> elevated is free inside a move */
function altitudeOffers(c, state, ctx, S) {
  const out = [];
  if (S.glide || fullLeft(c) <= 0) return out;
  for (const e of (apiOf(ctx, state)?.enemiesOf(c) ?? []).filter(alive)) {
    if (e.alt === c.alt) continue;
    if (e.alt > ALT.elevated || c.alt > ALT.elevated) {
      const to = e.alt > ALT.elevated ? e.alt : Math.min(e.alt, ALT.elevated);
      if (to === ALT.orbit && !canBreatheInOrbit(c)) continue;
      if (altitudeCost(c.alt, to) !== "full") continue;
      out.push(offer({
        id: `${S.id}-alt-${to}`, label: `${S.label} to altitude ${to}`, cost: "full", kind: "move", targets: "enemy", altTo: to,
        score: (st, cc, t) => (t.alt === to ? 9 : -1),
        run: (st, cc, t, a) => { a.setAlt(cc, to); return { alt: to, power: S.power }; },
      }));
    }
  }
  const seen = new Set();
  return out.filter((o) => (seen.has(o.id) ? false : seen.add(o.id)));
}
const canBreatheInOrbit = (c) => !!flags(c).lifeSupport || (c.gear ?? []).some((g) => /space ?suit|life support/i.test(g.name ?? ""));

/* interrupt evasion (Untouchable Speed / Quick Teleport): move out of reach of the declared attack, which then misses */
function outOfReach(map, c, att, event) {
  if (att.alt >= ALT.sky || c.alt >= ALT.sky) return att.alt !== c.alt;
  const k = event?.kind;
  if (k === "shooting" || k === "power") return zdist(map, c, att) > ((event.range ?? event.spec?.range)?.[1] ?? 4);       // the core puts the attack range in event.spec
  if (k === "charge") return zdist(map, c, att) > (att.flags?.moveZones?.boosted ?? 2);
  return c.zone !== att.zone;
}
function evadeOffers(c, state, event, ctx, S) {
  if (event?.type !== "attacked" || !event.attacker || !canStress(c)) return [];
  const map = mapOf(state);
  if (!map) return [];
  const out = [];
  /* the farthest zone reachable with one move of n zones, and whether it is out of the attack's range */
  const plan = (cc, n) => {
    const seen = reachMap(map, cc.zone, n, { ignore: S.ignore });
    let best = null;
    for (const [z, info] of seen) {
      const d = zdist(map, { zone: z, alt: cc.alt }, event.attacker);
      if (!best || d > best.d || (d === best.d && info.d < best.steps)) best = { z, d, steps: info.d };
    }
    return { best, escapes: !!best && outOfReach(map, { ...cc, zone: best.z }, event.attacker, event) };
  };
  for (const [extra, n] of [[0, S.n], [1, S.n * 2]]) {
    out.push(offer({
      id: `${S.id}-evade-${n}`, label: `${S.label} out of reach (${n} zones)`, cost: "quick", stress: 1 + extra, kind: "defend", targets: "self", zones: n,
      /* [suspicion 1] the move IS the quick action: when it cannot leave the attack's range the attack goes ahead with no dodge, so such a move is never worth it */
      score: (st, cc) => (plan(cc, n).escapes ? (extra ? 10 : 14) : -5),
      run: (st, cc, _t, a) => {
        const { best } = plan(cc, n);
        if (best && best.z !== cc.zone) a.move(cc, best.z);
        const miss = outOfReach(map, cc, event.attacker, event);
        if (miss) event.autoMiss = true;
        return { moved: best?.steps ?? 0, autoMiss: miss, defenseSixes: 0 };      // no dodge roll on top of the movement
      },
    }));
  }
  return out;
}

/* the best movement a combatant can make per quick action, for the core's charges and plain moves */
function noteMove(c, base, boosted) {
  const f = flags(c);
  const m = (f.moveZones ??= { base: 1, boosted: 1 });
  m.base = Math.max(m.base, base);
  m.boosted = Math.max(m.boosted, boosted ?? base);
}

/* ---------- a simplified attack used by powers that make their own attacks (Elongation reach, Throwable Item, Transformation) ---------- */
function resolveAttack(state, c, t, api, { attr, dice = 0, damage, kind, sharp = false, bypassArmor = false, range = null, label }) {
  // MOD-TALENTS: the real core resolves defences, interrupts, stunts and hooks; the local resolver below is only the stub fallback
  if (typeof api.attack === "function") return api.attack(c, t, { kind, attr, dice, damage, sharp, bypassArmor, range, label });
  const att = api.roll(c, c.attrs[attr] + dice, { kind: "attack", attr, push: "auto", target: t });
  if (sixesOf(att) < 1) return { hit: false, sixes: sixesOf(att) };
  const defKind = kind === "shooting" ? "dodge" : "block";
  const defAttr = kind === "shooting" ? "agility" : "fighting";
  const left = t.turn ? t.turn.quick - t.turn.spentQuick : 0;
  if (alive(t) && left > 0) {
    t.turn.spentQuick += 1;                                // the defender spends the quick action it would use
    const def = api.roll(t, t.attrs[defAttr], { kind: defKind, attr: defAttr, push: "never" });
    if (opposed(sixesOf(att), sixesOf(def)) <= 0) return { hit: false, defended: defKind };
  }
  const res = api.hit(t, { amount: damage, kind, sharp, bypassArmor, from: c });
  return { hit: true, damage, ...res };
}

/* ---------- attack range helpers ---------- */
function reachOffers(c, state, ctx, id, label, bonusDice) {
  const api = apiOf(ctx, state);
  if (typeof api?.attack === "function") return [];     // MOD-TALENTS: the core's slugfest offer honours flags.slugfestReach (set by Elongation / Duplication); dice come from diceBonus hooks
  if (fullLeft(c) <= 0) return [];
  return [offer({
    id, label, cost: "full", kind: "attack", attr: "fighting", dice: bonusDice, targets: "enemy", range: [1, 1],
    score: (st, cc, t) => {
      const ok = api.distance(cc, t) === 1 && canSlugfest(null, { zone: "_", alt: cc.alt }, { zone: "_", alt: t.alt }, { aHuge: cc.huge });
      return ok ? slugDamage(cc) : -1;
    },
    run: (st, cc, t, a) => resolveAttack(st, cc, t, a, { attr: "fighting", dice: bonusDice, damage: slugDamage(cc), kind: "slugfest" }),
  })];
}

/* ====================================================================================================================================== */
/* ======================================================== POWER MODELS ================================================================ */
/* ====================================================================================================================================== */

/* ---- movement powers ---- */
const row = (ctx, boostedRow) => 2 * Math.pow(2, boostedRow ?? lvi(ctx)); // 2, 4, 8, 16 zones per single action (x2 with 1 stress)

function simpleMover(power, { id, label, mode, ignore, groundOnly, sky, ok, extraDisabled, boostName, tunnel, glideLimit }) {
  return {
    modelled: "full",
    prepare(c, ctx) {
      const n = rowFor(ctx, boostName);
      noteMove(c, n, n * 2);
      flags(c)["can" + mode] = true;
    },
    offers(c, state, ctx) {
      const n = rowFor(ctx, boostName);
      const S = { id, label, mode, power, n, boostedN: n * 2, ignore, groundOnly, ok: ok?.(ctx), tunnel: tunnel && hasB(ctx, "Tunneling"), glide: glideLimit && hasL(ctx, "Gliding"),
        disabled: extraDisabled?.(c, ctx) };
      return [...moveOffers(c, state, ctx, S), ...(sky ? altitudeOffers(c, state, ctx, S) : [])];
    },
  };
}
function rowFor(ctx, boostName) {
  const l = lvi(ctx);
  return row(ctx, boostName && hasB(ctx, boostName) ? Math.max(l, 1) : l);
}

const FLIGHT = simpleMover("Flight", { id: "fly", label: "Fly", mode: "fly", ignore: true, sky: true, glideLimit: true });
FLIGHT.notes = "Zones per single (quick or full) action 2/4/8/16 for basic/major/massive/monstrous, double with 1 stress. Aerial movement crosses every border (flying over buildings); " +
  "ends airborne (elevated) or on the ground; sky high / orbit and back cost a full action (zones.altitudeCost); orbit needs Life Support or a space suit. " +
  "Gliding limit: may not end higher than it started, cannot go sky high, and lands at the end of any turn without a flight move.";
FLIGHT.ignored = ["carrying another character", "falling damage", "interstellar travel"];
FLIGHT.onTurnStart = (c) => { flags(c).glidedThisTurn = false; };
FLIGHT.onTurnEnd = (c, state, ctx) => { if (hasL(ctx, "Gliding") && c.alt > ALT.ground && !flags(c).glidedThisTurn) { c.alt = ALT.ground; flags(c).glided = "landed"; } };

const LEAPING = simpleMover("Leaping", { id: "leap", label: "Leap", mode: "leap", ignore: true });
LEAPING.notes = "Same zone table as Flight; leaps over buildings and ends on the ground or a rooftop (elevated allowed), no sky. +2 dice to a charge; a charge may target elevated characters " +
  "(flag chargeElevated). The charge bonus is applied to every charge of a Leaping character.";
LEAPING.ignored = ["the charge bonus needs the movement to be the leap itself (every charge counts)"];
LEAPING.prepare = ((p) => (c, ctx) => { p(c, ctx); flags(c).chargeElevated = true; })(LEAPING.prepare);
LEAPING.diceBonus = (c, roll) => (roll.kind === "attack" && isChargeRoll(roll) ? 2 : 0);

const SPEED = simpleMover("Super-Speed", { id: "run", label: "Run", mode: "speed", ignore: true });
SPEED.notes = "Same zone table as Flight; runs over buildings, elevated zones and water but must end on the ground or a rooftop. Untouchable Speed: 1 stress, quick interrupt, move up to the " +
  "power's single-action zones (2x with 1 more stress); out of reach of the declared attack = it misses.";
SPEED.ignored = ["Fast Tasks (tasks of minutes done in one round: no combat effect)"];
SPEED.interrupts = (c, state, event, ctx) => (hasB(ctx, "Untouchable Speed") ? evadeOffers(c, state, event, ctx, { id: "run", label: "Untouchable Speed", n: row(ctx), ignore: true }) : []);

const SWIMMING = simpleMover("Swimming", { id: "swim", label: "Swim", mode: "swim", ignore: false, groundOnly: true, ok: () => isWater, boostName: "Fast Swimmer" });
SWIMMING.notes = "2/4 zones per action (Fast Swimmer: 4/8, i.e. the Major row), only through water zones (zone.water or a water terrain). Underwater endurance (hours; Surface Breather limit = minutes) is not simulated.";
SWIMMING.ignored = ["staying underwater (hours / Surface Breather minutes)"];

const SWINGING = simpleMover("Swinging", { id: "swing", label: "Swing", mode: "swing", ignore: true, boostName: "Fast Swinging" });
{ // swinging needs anchors: destination zone must be an anchor or next to one (Brachiation: an anchor itself)
  SWINGING.offers = (c, state, ctx) => {
    const map = mapOf(state), n = rowFor(ctx, "Fast Swinging");
    const strict = hasL(ctx, "Brachiation");
    const S = { id: "swing", label: "Swing", mode: "swing", power: "Swinging", n, boostedN: n * 2, ignore: true, jump: true,      // MOD-TALENTS: only the DESTINATION has to be an anchor
      ok: map ? (z, id) => nearAnchor(map, id, strict) : null };
    const out = moveOffers(c, state, ctx, S);
    if (!strict && fullLeft(c) > 0) {
      const api = apiOf(ctx, state);
      out.push(offer({
        id: "swing-pull", label: "Latch on and pull an enemy into the zone", cost: "full", kind: "control", attr: "agility", targets: "enemy", range: [1, 1],
        score: (st, cc, t) => (api.distance(cc, t) === 1 ? 3 : -1),
        run: (st, cc, t, a) => {
          const att = a.roll(cc, cc.attrs.agility, { kind: "attack", attr: "agility", push: "auto", target: t });
          const def = a.roll(t, t.attrs.agility, { kind: "dodge", attr: "agility", push: "never" });
          if (opposed(sixesOf(att), sixesOf(def)) <= 0) return { pulled: false };
          a.move(t, cc.zone);
          return { pulled: true };
        },
      }));
    }
    return out;
  };
}
SWINGING.notes = "2/4 zones per single action (Fast Swinging: 4/8); may only move into anchor zones (rooftops, trees, cranes: zone.elevatedPossible, unknown terrain counts as city) or zones next to one; " +
  "Brachiation: anchor zones only and no pull. Pull: full action, shooting-style AGILITY roll opposed by the target's AGILITY, no damage, moves the target into the swinger's zone.";
SWINGING.ignored = ["target weight rating <= STRENGTH check for the pull"];

const BURROW = simpleMover("Burrowing", { id: "burrow", label: "Burrow", mode: "burrow", ignore: true, groundOnly: true, tunnel: true });
BURROW.notes = "2/4 zones per action, like ground movement but ignoring walls and doors; ends on the ground. Tunneling: the borders crossed are opened (edge.open = true) so anyone can follow.";
BURROW.ignored = ["wrecking zones burrowed under (optional in the book)", "being unreachable while underground"];

const TELEPORT = {
  modelled: "full",
  notes: "2/4/8/16 zones per single action, 4/8/16/32 with 1 stress (x2). Jumps over any border; basic text says quick action, major+ 'single action': both quick and full are offered. " +
    "Quick Teleport boost: 1 stress quick interrupt, out of reach of the attack = miss. Teleport Allies: one willing ally in the zone, up to three more for an equal amount of stress. " +
    "Specific Location limit [F10]: only the stored destination (ctx.item.destination, or flags.teleportDestination = a zone id) is usable. The adapter does not supply a destination yet (requests to core / adapter in dev/fixes-effects.md): without one the destination is unknown and outside the fight, so no Teleportation offer exists (a deliberate, documented reading, not a silent no-op).",
  ignored: ["Portal (two-way portals)", "Distant Travel (outside combat)"],
  prepare(c, ctx) { const n = row(ctx); noteMove(c, n, n * 2); },
  offers(c, state, ctx) {
    const n = row(ctx), api = apiOf(ctx, state);
    const dest = ctx.item?.destination ?? c.flags?.teleportDestination;
    const specific = hasL(ctx, "Specific Location (Teleport)");
    const S = { id: "tele", label: "Teleport", mode: "teleport", power: "Teleportation", n, boostedN: n * 2, ignore: true, jump: true,
      ok: specific ? (z, id) => id === dest : null };
    if (specific && !dest) return [];
    const out = moveOffers(c, state, ctx, S);
    if (hasB(ctx, "Teleport Allies")) {
      const cost = quickLeft(c) > 0 ? "quick" : fullLeft(c) > 0 ? "full" : null;
      const buddies = (api?.alliesOf(c) ?? []).filter((x) => x !== c && alive(x) && x.zone === c.zone).sort((a, b) => a.health.value - b.health.value);
      if (cost && buddies.length) {
        for (const k of new Set([1, Math.min(4, buddies.length)])) {
          for (const boosted of [false, true]) {
            const stress = Math.max(0, k - 1) + (boosted ? 1 : 0);
            if (stress && !canStress(c)) continue;
            const nn = boosted ? n * 2 : n;
            out.push(offer({
              id: `tele-allies-${k}-${boosted ? "boost" : "base"}`, label: `Teleport with ${k} ally(ies) ${nn} zones`, cost, stress, kind: "move", targets: "enemy", carry: k,
              score: (st, cc, t) => { const p = plan(st, cc, t, api, S, nn); return p && p.reaches ? 9 + k : -1; },
              run: (st, cc, t, a) => {
                const p = plan(st, cc, t, a, S, nn);
                if (!p) return { moved: 0 };
                applyPlan(st, cc, p, a, S);
                const taken = buddies.slice(0, k);
                for (const b of taken) { a.move(b, p.zone); if (p.alt !== b.alt) a.setAlt(b, p.alt); }
                return { moved: p.moved, carried: taken.map((x) => x.id) };
              },
            }));
          }
        }
      }
    }
    return out;
  },
  interrupts: (c, state, event, ctx) => (hasB(ctx, "Quick Teleport") ? evadeOffers(c, state, event, ctx, { id: "tele", label: "Quick Teleport", n: row(ctx), ignore: true }) : []),
};

/* ---- Modification ---- */

/* Camouflage / Invisibility: the declaring attacker has to pass a passive INTUITION roll at -3 dice (cannot be pushed) or the attack is forfeited */
function spotCheck(api, attacker, event, label) {
  const pool = Math.max(1, attacker.attrs.intuition - 3);
  const r = api.roll(attacker, pool, { kind: "resist", attr: "intuition", push: "never", target: label });
  if (sixesOf(r) < 1) { event.cancel = true; event.forfeit = true; return { spotted: false, cancelled: true }; }
  return { spotted: true };
}
function hideOffer(id, label, c, event, ctx, state) {
  return offer({ id, label, cost: "free", kind: "defend", auto: true, passive: true, targets: "self", score: () => 1000, run: (st, cc, _t, a) => spotCheck(a ?? apiOf(ctx, state), event.attacker, event, id) });
}

/* [F21] the surprise roll of the defenders is penalised by the AMBUSHERS' spotPenalty (core: max over the ambushing side). Camouflage: always (3). Invisibility: only when the invisible
   hero ambushes ALONE (no other standing member on its side). Both feed ONE live flag spotPenalty (computed on read from the fight state; static fallback without a state). */
const standingC = (x) => x && !x.dead && !x.broken && !x.flags?.fled;
function installSpotPenalty(c) {
  const f = flags(c);
  if (f._spotLive) return;
  f._spotLive = true;
  const stat = () => Math.max(f._camo ? 3 : 0, f._invis ? 3 : 0);
  liveFlag(c, "spotPenalty", (cc, st) => Math.max(f._camo ? 3 : 0, f._invis && st.combatants.filter((x) => x.side === cc.side && standingC(x)).length <= 1 ? 3 : 0), stat);
}

const CAMOUFLAGE = {
  modelled: "full",
  notes: "Spotting rolls against you get -3 dice (flag spotPenalty = 3, also for the surprise roll when you ambush). After a turn in which you neither moved nor attacked, every enemy declaring an attack must pass a passive INTUITION roll at -3 dice or forfeit the action (auto interrupt offer). " +
    "A character with no previous turn counts as having stood still. Shared Camouflage: quick action, 1 stress per ally (max 3, same zone), allies get the same effect for the scene (a copy of this power is pushed on them).",
  ignored: ["Camouflage does not affect banter or area attacks differently"],
  prepare(c) { const f = flags(c); f._camo = true; installSpotPenalty(c); f.stillLast = true; },
  onTurnStart(c) { flags(c).camo = { zone: c.zone, alt: c.alt, attacked: false }; },
  onTurnEnd(c) {
    const f = flags(c), s = f.camo;
    if (s) f.stillLast = !(s.attacked || s.zone !== c.zone || s.alt !== c.alt);
  },
  onAttackResolved(c, result) { if (!result?.attacker || result.attacker === c || result.attacker?.id === c.id) { const s = flags(c).camo; if (s) s.attacked = true; } },
  interrupts(c, state, event, ctx) {
    if (event?.type !== "attacked" || !event.attacker || event.attacker.side === c.side || !flags(c).stillLast) return [];
    return [hideOffer("camouflage-passive", "Camouflage: passive INTUITION roll at -3", c, event, ctx, state)];
  },
  offers(c, state, ctx) {
    if (!hasB(ctx, "Shared Camouflage") || quickLeft(c) <= 0) return [];
    const api = apiOf(ctx, state);
    const pals = (api?.alliesOf(c) ?? []).filter((x) => x !== c && alive(x) && x.zone === c.zone && !(x.powers ?? []).some((p) => p.name === "Camouflage"));
    const out = [];
    for (let k = 1; k <= Math.min(3, pals.length); k++) {
      if (!canStress(c)) break;
      out.push(offer({
        id: `shared-camouflage-${k}`, label: `Share Camouflage with ${k} ally(ies)`, cost: "quick", stress: k, kind: "buff", targets: "self", score: () => 3 + k,
        run: (st, cc, _t, a) => {
          const given = pals.slice(0, k);
          for (const p of given) { (p.powers ??= []).push({ name: "Camouflage", level: "basic", boosts: [], limits: [], source: "shared-camouflage" }); const f = flags(p); f._camo = true; installSpotPenalty(p); f.stillLast = true; }
          return { shared: given.map((x) => x.id) };
        },
      }));
    }
    return out;
  },
};

const EXTRA_LIMBS = {
  modelled: "full",
  notes: "Grapple attack +2/+3/+4/+5 dice and the same bonus on the STRENGTH roll to resist being broken free of (basic..monstrous). Other actions are allowed while the grapple is held (flag grappleFree). " +
    "Multiple Limbs boost: up to three grapple targets with one attack roll, blocks rolled separately (flag multiGrapple = 3).",
  ignored: [],
  prepare(c, ctx) { const f = flags(c); f.grappleFree = true; f.grappleBonus = (f.grappleBonus ?? 0) + 2 + lvi(ctx); if (hasB(ctx, "Multiple Limbs")) f.multiGrapple = 3; },
  diceBonus(c, roll, ctx) {
    const b = 2 + lvi(ctx);
    if (roll.kind === "attack" && isGrappleRoll(roll)) return b;
    if (roll.kind === "resist" && roll.attr === "strength" && isGrappleRoll(roll)) return b;
    return 0;
  },
};

const SIZE_N = [2, 3, 4, 5];
const SIZE_STUNTS = ["knockback", "slam"];       // [F5] the ONLY stunt immunities the Size Alteration text lists (plus no grappling): NOT a huge creature
function applySize(c, mode, n, api) {
  const f = flags(c);
  const sz = (f.size ??= { orig: { str: c.attrs.strength, agi: c.attrs.agility, override: c.slugfestDamageOverride } });
  const o = sz.orig;
  if (f.slugfestBase === undefined) f.slugfestBase = c.slugfestBonus || 0;
  c.attrs.strength = o.str; c.attrs.agility = o.agi; c.slugfestDamageOverride = o.override;
  f.attackPenalty = 0; f.sizeMode = mode;
  f.immuneStunts = (f.immuneStunts ?? []).filter((x) => !SIZE_STUNTS.includes(x));
  delete f.hugeLike;
  if (mode === "grow") {
    shiftAttr(c, "strength", +n); shiftAttr(c, "agility", -n);
    f.hugeLike = true;                                            // [F5] documented in dev/fixes-effects.md "requests to core": grapple immunity + attacking elevated targets
    f.immuneStunts.push(...SIZE_STUNTS);
    noteMove(c, 2, 2);
  } else {
    shiftAttr(c, "agility", +n); shiftAttr(c, "strength", -n);
    f.attackPenalty = n;
  }
  recomputeSlugfest(c);            // [F4] best of Strike / Emanation / the size gain, whatever order they were switched on
  api?.removeStatus?.(c, "size-grow"); api?.removeStatus?.(c, "size-shrink");
  api?.addStatus?.(c, { id: `size-${mode}`, data: { n } });
}
const NON_PHYSICAL_POWERS = new Set(["Distress"]);         // [F19] "assault the mind": not a physical attack, the shrink penalty does not apply
const MENTAL_ATTRS = ["reason", "intuition", "presence"];
const SIZE = {
  modelled: "full",
  notes: "Full action each time, choose grow or shrink. Grow: STRENGTH +2/3/4/5 (max 12), AGILITY -n (min 1), Slugfest Damage follows STRENGTH (not combined with Strike/Emanation: the best one applies, in any order of switching them on), " +
    "2 zones per quick or full action, a grown character attacks elevated targets in slugfest and cannot be grappled (the core reads flags.hugeLike for both), and is immune to the Knockback and Slam stunts (flags.immuneStunts). " +
    "[F5] It is NOT modelled as a huge creature any more: the book lists only those immunities, so Stun, Suppressed, Deadly Hit, banter, Snare, Mind Control, Illusion, blinding... still work on a grown hero (flags.hugeLike is what the core reads for the grapple / elevated-reach rules). " +
    "Shrink: AGILITY +n, STRENGTH -n, all physical attacks against you lose n dice (flag attackPenalty, hook attackPenalty; mental attacks and Distress are not physical). Grow Only / Shrink Only limit: read as 'only that choice is available' " +
    "(the 'always huge / always tiny' alternative is not modelled). No armor change.",
  ignored: ["equipment not resizing", "always-huge / always-tiny alternative of the Grow Only / Shrink Only limits", "navigating tiny spaces"],
  prepare(c, ctx) { flags(c).sizeN = SIZE_N[lvi(ctx)]; },
  attackPenalty(c, roll) {
    if (flags(c).sizeMode !== "shrink") return 0;
    if (roll.attackerKind === "mental" || MENTAL_ATTRS.includes(roll.attr) || NON_PHYSICAL_POWERS.has(roll.spec?.power)) return 0;
    return flags(c).attackPenalty;
  },
  offers(c, state, ctx) {
    const n = SIZE_N[lvi(ctx)], f = flags(c), out = [];
    if (fullLeft(c) > 0) {
      const mk = (mode, score) => offer({ id: `size-${mode}`, label: `${mode === "grow" ? "Grow" : "Shrink"} (+${n}/-${n})`, cost: "full", kind: "buff", targets: "self", score,
        run: (st, cc, _t, a) => { applySize(cc, mode, n, a); return { mode, strength: cc.attrs.strength, agility: cc.attrs.agility }; } });
      if (!hasL(ctx, "Shrink Only") && f.sizeMode !== "grow" && c.attrs.strength < 12) out.push(mk("grow", () => 6));
      if (!hasL(ctx, "Grow Only") && f.sizeMode !== "shrink") out.push(mk("shrink", (st, cc) => (cc.health.value < cc.health.max / 2 ? 5 : 1)));
    }
    return out;
  },
};
{ // grown: 2 zones per quick or full action (no stress option)
  const base = SIZE.offers;
  SIZE.offers = (c, state, ctx) => {
    const out = base(c, state, ctx);
    if (flags(c).sizeMode === "grow") out.push(...moveOffers(c, state, ctx, { id: "stride", label: "Giant stride", mode: "walk", power: "Size Alteration", n: 2, boostedN: 0, ignore: false }));
    return out;
  };
}

const DUP_BONUS = [3, 5, 7, 9];
const DUPLICATION = {
  modelled: "full",
  notes: "Full action + 1 stress: copy bonus 3/5/7/9 (cannot exceed). Added to attack rolls (slugfest or shooting), blocks, STRENGTH resists and physical objective rolls where copies can help. Slugfest range 0/1 while copies exist (own reach attack offer). " +
    "1 stress: extra full action instead of the bonus (that round the bonus is off). Damage (after one application of armor) reduces the copy bonus first; at 0 the copies are gone. Traumatic Duplication: 1 stress each time the bonus is reduced. " +
    "Restorative Duplication: full action, 1 stress, heal Health equal to the current copy bonus, copies reabsorbed. Sequestered Original: when broken the primary is killed and cannot be rallied, no critical roll (flags noRally, noCrit; c.crits not trimmed).",
  ignored: ["copies lasting only a few minutes", "copies moving together (same zone)"],
  prepare(c, ctx) { const f = flags(c); f.copyMax = DUP_BONUS[lvi(ctx)]; f.copyBonus = f.copyBonus ?? 0; if (hasB(ctx, "Sequestered Original")) { f.noRally = true; f.noCrit = true; } },
  onRoundStart(c) { flags(c).copyBonusOff = false; },
  diceBonus(c, roll) {
    const f = flags(c);
    if (!(f.copyBonus > 0) || f.copyBonusOff) return 0;
    if (roll.kind === "attack" || roll.kind === "block") return f.copyBonus;
    if (roll.kind === "resist" && roll.attr === "strength") return f.copyBonus;
    if (roll.kind === "objective" && physicalAttr(roll.attr)) return f.copyBonus;
    return 0;
  },
  modifyIncoming(c, hit, ctx) {
    const f = flags(c);
    if (!(f.copyBonus > 0) || hit.kind === "stress" || hit.kind === "mental" || !(hit.amount > 0)) return hit;
    // [F7] the armor in force is the engine's single best armor (Protection, Barrier, gear, ... not only c.armor); it applies once, the rest depletes the copies first
    const arm = hit.bypassArmor ? 0 : (typeof ctx.api?.armorOf === "function" ? ctx.api.armorOf(c, hit) : (c.armor ?? 0));
    const eff = Math.max(0, hit.amount - (hit.armorHalve && !hit.bypassArmor ? Math.ceil(arm / 2) : arm));
    const absorbed = Math.min(f.copyBonus, eff);
    if (absorbed <= 0) return hit;
    hit.amount -= absorbed;
    f.copyBonus -= absorbed;
    if (hasL(ctx, "Traumatic Duplication")) ctx.api?.stress?.(c, 1);
    if (f.copyBonus === 0) { ctx.api?.removeStatus?.(c, "copies"); f.slugfestReach = 0; }
    return hit;
  },
  onBroken(c, state, ctx) {
    const f = flags(c);
    f.copyBonus = 0; f.slugfestReach = 0;
    if (hasB(ctx, "Sequestered Original")) { f.sequesteredDown = true; c.flags.noRally = true; }
  },
  offers(c, state, ctx) {
    const f = flags(c), max = DUP_BONUS[lvi(ctx)], out = [];
    const api = apiOf(ctx, state);
    if (canStress(c) && fullLeft(c) > 0 && (f.copyBonus ?? 0) < max) {
      out.push(offer({
        id: "copies-create", label: `Create copies (bonus +${max})`, cost: "full", stress: 1, kind: "buff", targets: "self", score: () => 9 + (max - (f.copyBonus ?? 0)) / 2,
        run: (st, cc, _t, a) => { const ff = flags(cc); ff.copyBonus = max; ff.slugfestReach = 1; a.addStatus(cc, { id: "copies", data: { bonus: max } }); return { copyBonus: max }; },
      }));
    }
    if (f.copyBonus > 0) {
      if (canStress(c)) out.push(offer({
        id: "copies-extra-action", label: "Copies take an extra full action (1 stress, no bonus this round)", cost: "free", stress: 1, kind: "buff", targets: "self",
        score: (st, cc) => (fullLeft(cc) <= 0 ? 14 : -1),
        run: (st, cc, _t, a) => { flags(cc).copyBonusOff = true; a.grantAction(cc, "full"); return { extraAction: "full" }; },
      }));
      if (hasB(ctx, "Restorative Duplication") && canStress(c) && fullLeft(c) > 0 && missing(c) > 0) out.push(offer({
        id: "copies-reabsorb", label: "Reabsorb copies to heal", cost: "full", stress: 1, kind: "heal", targets: "self",
        score: (st, cc) => Math.min(flags(cc).copyBonus, missing(cc)) * 1.5,
        run: (st, cc, _t, a) => { const ff = flags(cc), amt = ff.copyBonus; ff.copyBonus = 0; ff.slugfestReach = 0; a.removeStatus(cc, "copies"); a.heal(cc, amt); return { healed: amt }; },
      }));
      out.push(...reachOffers(c, state, ctx, "copies-reach", "Slugfest across the border (copies)", f.copyBonus));
    }
    return out;
  },
};

const SIGNATURE_BONUS = [2, 3, 4, 5];
function sigAttr(c, ctx) {
  const it = ctx.item ?? {};
  let a = it.attribute ?? it.attr ?? it.flags?.attribute;
  if (!a) for (const ch of it.changes ?? []) { const m = /^bonus\.(\w+)$/.exec(ch.key ?? ""); if (m && m[1] !== "attribute" && m[1] !== "grapple" && m[1] !== "charge") a = m[1] === "intuiton" ? "intuition" : m[1]; }
  if (!a) a = Object.entries(c.attrs).sort((x, y) => y[1] - x[1])[0][0];   // reading: the player's best attribute when none was chosen
  return a;
}
function itemLost(c) { return hasStatus(c, "signature-item-lost") || flags(c).itemLost; }
const SIGNATURE = {
  modelled: "full",
  notes: "+2/+3/+4/+5 dice to every roll of the chosen attribute (ctx.item.attribute, or the bonus.<attr> key of the pack effect; defaults to the best attribute). Lost / taken item (status 'signature-item-lost' or flags.itemLost): " +
    "no bonus, and every power sharing its source is flagged (flags.disabledPowers). Item Dependent: the three highest attributes are halved (rounded up, ties by attribute order) and max Health / Resolve recomputed from the book formulas, current scores kept when lower. " +
    "Blocking Item: quick interrupt block with FIGHTING also against shooting. Throwable Item: shooting attack, AGILITY, Damage and max Range half STRENGTH rounded up (min range 0), returns to the hand.",
  ignored: [],
  prepare(c, ctx) { const f = flags(c); f.signatureAttr = sigAttr(c, ctx); f.signatureBonus = SIGNATURE_BONUS[lvi(ctx)]; if (hasB(ctx, "Blocking Item")) f.blockShooting = true; },
  diceBonus(c, roll, ctx) { return !itemLost(c) && roll.attr && roll.attr === flags(c).signatureAttr ? SIGNATURE_BONUS[lvi(ctx)] : 0; },
  onTurnStart(c, state, ctx) { applyItemLoss(c, ctx); },
  onRoundStart(c, state, ctx) { applyItemLoss(c, ctx); },
  interrupts(c, state, event, ctx) {
    if (!hasB(ctx, "Blocking Item") || event?.type !== "attacked" || event.kind !== "shooting" || quickLeft(c) <= 0 || itemLost(c)) return [];
    return [offer({
      id: "block-shooting-item", label: "Block the shot with the signature item", cost: "quick", kind: "defend", attr: "fighting", dice: 0, targets: "self", score: () => 8,
      run: () => ({ block: { attr: "fighting" } }),            // MOD-TALENTS: the core rolls FIGHTING as a block defence
    })];
  },
  offers(c, state, ctx) {
    if (!hasB(ctx, "Throwable Item") || fullLeft(c) <= 0 || itemLost(c)) return [];
    const api = apiOf(ctx, state), d = half(c.attrs.strength);
    return [offer({
      id: "throw-item", label: `Throw the signature item (Damage ${d}, Range 0/${d})`, cost: "full", kind: "attack", attr: "agility", targets: "enemy", range: [0, d],
      score: (st, cc, t) => (api.distance(cc, t) <= d && t.alt < ALT.sky && cc.alt < ALT.sky ? d : -1),
      run: (st, cc, t, a) => resolveAttack(st, cc, t, a, { attr: "agility", damage: d, kind: "shooting" }),
    })];
  },
};
function applyItemLoss(c, ctx) {
  const f = flags(c);
  if (!itemLost(c) || f.itemLossApplied) return;
  f.itemLossApplied = true;
  const src = (c.powers ?? []).find((p) => p.name === "Signature Item")?.source;
  if (src) f.disabledPowers = (c.powers ?? []).filter((p) => p.source === src && p.name !== "Signature Item").map((p) => p.name);
  if (!hasL(ctx, "Item Dependent")) return;
  const order = ["fighting", "agility", "strength", "reason", "intuition", "presence"];
  const top = [...order].sort((a, b) => c.attrs[b] - c.attrs[a] || order.indexOf(a) - order.indexOf(b)).slice(0, 3);
  const oldH = half(c.attrs.fighting + c.attrs.agility + c.attrs.strength), oldR = half(c.attrs.reason + c.attrs.intuition + c.attrs.presence);
  f.itemDependentOld = {};
  for (const a of top) { f.itemDependentOld[a] = c.attrs[a]; if (a === "strength") { const old = c.attrs.strength; c.attrs.strength = half(old); if (c.slugfestDamageOverride != null) c.slugfestDamageOverride = Math.max(0, c.slugfestDamageOverride + half(c.attrs.strength) - half(old)); } else c.attrs[a] = half(c.attrs[a]); }
  const newH = half(c.attrs.fighting + c.attrs.agility + c.attrs.strength), newR = half(c.attrs.reason + c.attrs.intuition + c.attrs.presence);
  c.health.max = Math.max(1, c.health.max - (oldH - newH)); c.health.value = Math.min(c.health.value, c.health.max);
  c.resolve.max = Math.max(0, c.resolve.max - (oldR - newR)); c.resolve.value = Math.min(c.resolve.value, c.resolve.max);
}

const TRANS = [{ w: 4, d: 3 }, { w: 6, d: 4 }, { w: 8, d: 5 }, { w: 10, d: 6 }];
const isNonLiving = (t) => t.flags?.nonliving || t.flags?.robot || t.kind === "vehicle" || /robot|drone|android|machine|mech|turret/i.test(`${t.name ?? ""} ${(t.flags?.tags ?? []).join(" ")}`);
const TRANSFORMATION = {
  modelled: "partial",
  notes: "Full action. Weight limit rating 4/6/8/10 (+1 per stress, up to 2 extra). Weapon against non-living targets (robots, drones, vehicles: target.flags.nonliving / robot, kind 'vehicle' or a name match): shooting attack, AGILITY, Damage 3/4/5/6, Range 0, ignores all Armor. " +
    "Barrier removal: opens a border (edge.open = true, armor 0) with armor up to weight rating minus 2 (my reading: basic 2, major 4, massive 6, monstrous 8; each stress +1). Temporary Transformation limit only reverts the change after a few minutes (not simulated).",
  ignored: ["transmuting arbitrary matter", "reverting transformations (Temporary Transformation)", "GM-defined limits"],
  prepare(c, ctx) { flags(c).transformWeight = TRANS[lvi(ctx)].w; },
  offers(c, state, ctx) {
    if (fullLeft(c) <= 0) return [];
    const { w, d } = TRANS[lvi(ctx)], api = apiOf(ctx, state), out = [];
    out.push(offer({
      id: "transform-attack", label: `Transform a machine (Damage ${d}, ignores Armor)`, cost: "full", kind: "attack", attr: "agility", targets: "enemy", range: [0, 0],
      score: (st, cc, t) => (isNonLiving(t) && api.distance(cc, t) === 0 ? d + 2 : -1),
      run: (st, cc, t, a) => resolveAttack(st, cc, t, a, { attr: "agility", damage: d, kind: "shooting", bypassArmor: true }),
    }));
    const map = mapOf(state);
    if (map) {
      const seenE = new Set();
      for (const { to, edge } of map.adj.get(c.zone) ?? []) {
        if (passable(edge) || seenE.has(edge)) continue;
        seenE.add(edge);
        const stress = Math.max(0, edge.armor + 2 - w);          // armor up to rating - 2, each extra point costs 1 stress (max 2)
        if (stress > 2 || (stress && !canStress(c))) continue;
        out.push(offer({
          id: `transform-wall-${to}`, label: `Transform the barrier towards ${to}`, cost: "full", stress, kind: "utility", targets: "self", score: () => 2,
          run: () => { edge.open = true; edge.armor = 0; edge.door = false; return { opened: to }; },
        }));
      }
    }
    return out;
  },
};

const HEAL_PER_SIX = 3;
const HEALING = {
  modelled: "full",
  notes: "Full action, PRESENCE roll: target in the same zone (touch) regains 3 Health per 6. Distant Healing: target in an adjacent zone too. Mass Healing: +1 target (in the caster's zone) per stress, one roll applied to all. " +
    "Miraculous Recovery: one critical injury of the target removed on at least one 6 instead of healing Health (worst injury first). Life Leech: self only, the touched target loses the same Health (armor ignored), a FIGHTING roll to touch is combined into the action. " +
    "Cleansing Healing: removes disease / poison / toxin statuses instead of healing. Healing does not cure critical injuries otherwise.",
  ignored: ["healing diseases and poisons outside simple status ids (poison|toxin|toxic|disease|contagion)"],
  offers(c, state, ctx) {
    if (fullLeft(c) <= 0) return [];
    const api = apiOf(ctx, state), out = [];
    const leech = hasL(ctx, "Life Leech"), reachMax = hasB(ctx, "Distant Healing") ? 1 : 0;
    const roll = (cc, a) => a.roll(cc, cc.attrs.presence, { kind: "other", attr: "presence", push: "auto" });
    const hurt = (x) => !x.dead && missing(x) > 0;
    // self
    if (!hasB(ctx, "Cleansing Healing") && missing(c) > 0 && !leech) {
      out.push(offer({ id: "heal-self", label: "Heal yourself", cost: "full", kind: "heal", attr: "presence", targets: "self", score: (st, cc) => missing(cc) * 1.2,
        run: (st, cc, _t, a) => { const s = sixesOf(roll(cc, a)); if (s) a.heal(cc, HEAL_PER_SIX * s); return { healed: HEAL_PER_SIX * s }; } }));
    }
    if (leech) {
      out.push(offer({ id: "life-leech", label: "Leech Health from a touched enemy", cost: "full", kind: "heal", attr: "presence", targets: "enemy", range: [0, 0],
        score: (st, cc, t) => (missing(cc) > 0 && api.distance(cc, t) === 0 ? Math.min(missing(cc), 6) + 2 : -1),
        run: (st, cc, t, a) => {
          const touch = a.roll(cc, cc.attrs.fighting, { kind: "attack", attr: "fighting", push: "auto", target: t });
          if (sixesOf(touch) < 1) return { touched: false };
          const s = sixesOf(roll(cc, a));
          if (!s) return { touched: true, healed: 0 };
          const amt = HEAL_PER_SIX * s;
          a.hit(t, { amount: amt, kind: "power", sharp: false, bypassArmor: true, from: cc });
          a.heal(cc, amt);
          return { touched: true, healed: amt, drained: amt };
        } }));
      return out;
    }
    const clean = hasB(ctx, "Cleansing Healing");
    const tag = /poison|toxin|toxic|disease|contagion/i;
    const patients = (api?.alliesOf(c) ?? []).filter((x) => x !== c && !x.dead);
    for (const t of patients) {
      if (api.distance(c, t) > reachMax) continue;
      if (clean) { if (!(t.statuses ?? []).some((s) => tag.test(s.id))) continue; }
      else if (!hurt(t)) continue;
      out.push(offer({
        id: `heal-${clean ? "cleanse-" : ""}${t.id}`, label: `${clean ? "Cleanse" : "Heal"} ${t.name ?? t.id}`, cost: "full", kind: "heal", attr: "presence", targets: "ally", range: [0, reachMax],
        score: (st, cc, tt) => (tt.broken ? 30 : 0) + missing(tt) * 1.2,
        run: (st, cc, tt, a) => {
          const s = sixesOf(roll(cc, a));
          if (clean) { if (s) for (const st2 of [...(tt.statuses ?? [])]) if (tag.test(st2.id)) a.removeStatus(tt, st2.id); return { cleansed: s > 0 }; }
          if (hasB(ctx, "Miraculous Recovery") && (tt.crits?.length ?? 0) > 0) return healCrit(tt, s);
          if (s) a.heal(tt, HEAL_PER_SIX * s);
          return { healed: HEAL_PER_SIX * s };
        },
      }));
    }
    if (hasB(ctx, "Miraculous Recovery")) for (const t of [c, ...patients]) {
      if ((t.crits?.length ?? 0) === 0 || api.distance(c, t) > reachMax) continue;
      out.push(offer({ id: `heal-crit-${t.id}`, label: `Heal a critical injury of ${t.name ?? t.id}`, cost: "full", kind: "heal", attr: "presence", targets: t === c ? "self" : "ally", range: [0, reachMax],
        score: () => 10, run: (st, cc, tt, a) => healCrit(tt, sixesOf(roll(cc, a))) }));
    }
    if (hasB(ctx, "Mass Healing") && !clean) {
      const cands = [c, ...patients].filter((x) => api.distance(c, x) === 0 && missing(x) > 0).sort((a, b) => missing(b) - missing(a));
      for (let extra = 1; extra < cands.length && extra <= 4; extra++) {
        if (!canStress(c)) break;
        out.push(offer({
          id: `heal-mass-${extra}`, label: `Mass Healing (${extra + 1} targets)`, cost: "full", stress: extra, kind: "heal", attr: "presence", targets: "self",
          score: () => cands.slice(0, extra + 1).reduce((s, x) => s + missing(x), 0) * 0.9 - extra,
          run: (st, cc, _t, a) => { const s = sixesOf(roll(cc, a)); if (s) for (const x of cands.slice(0, extra + 1)) a.heal(x, HEAL_PER_SIX * s); return { healed: HEAL_PER_SIX * s, targets: extra + 1 }; },
        }));
      }
    }
    return out;
  },
};
function healCrit(t, sixes) {
  if (sixes < 1 || !t.crits?.length) return { critHealed: false };
  const sev = (x) => (typeof x === "object" ? x.severity ?? x.roll ?? x.value ?? 0 : Number(x) || 0);
  let wi = 0;
  t.crits.forEach((x, i) => { if (sev(x) > sev(t.crits[wi])) wi = i; });
  t.crits.splice(wi, 1);
  return { critHealed: true };
}

const QUICKNESS = {
  modelled: "full",
  notes: "Once per round, 1 stress: an extra quick or full action, on your turn (free offers) or as an interrupt (when attacked with no quick action left). Granted through api.grantAction. " +
    "The book's initiative chapter calls it an extra turn with its own initiative card; here it is an extra action (speed is not raised).",
  ignored: ["extra initiative card (reading: extra action only)"],
  onRoundStart(c) { flags(c).quicknessUsed = false; },
  offers(c, state, ctx) {
    const f = flags(c);
    if (f.quicknessUsed || !canStress(c)) return [];
    const mk = (kind) => offer({
      id: `quickness-${kind}`, label: `Quickness: extra ${kind} action`, cost: "free", stress: 1, kind: "buff", targets: "self",
      score: (st, cc) => (kind === "full" ? (fullLeft(cc) <= 0 ? 15 : -1) : quickLeft(cc) <= 0 ? 7 : -1),
      run: (st, cc, _t, a) => { flags(cc).quicknessUsed = true; a.grantAction(cc, kind); return { granted: kind }; },
    });
    return [mk("full"), mk("quick")];
  },
  interrupts(c, state, event, ctx) {
    const f = flags(c);
    if (event?.type !== "attacked" || (event.target && event.target !== c) || f.quicknessUsed || !canStress(c) || quickLeft(c) > 0 || fullLeft(c) > 0) return [];
    const dt = event.defense;
    if ((dt !== "block" && dt !== "dodge") || hasStatus(c, "stunned") || hasStatus(c, "grappled") || c.flags?.unaware) return [];
    // MOD-TALENTS: the extra quick action is granted and spent on the defence the attacker declared against (block / dodge)
    return [offer({
      id: "quickness-interrupt", label: "Quickness: extra quick action to defend", cost: "free", stress: 1, kind: "defend", targets: "self", score: () => 12,
      run: (st, cc, _t, a) => { flags(cc).quicknessUsed = true; a.grantAction(cc, "quick"); a.spendAction?.(cc, "quick"); return { granted: "quick", defense: { type: dt, attr: dt === "block" ? "fighting" : "agility" } }; },
    })];
  },
};

const LIFE_SUPPORT = {
  modelled: "partial",
  notes: "1 stress (no action) and you ignore breathing, food and sleep in hazards for days (Effective Support: weeks, 1 stress). Active state: status 'life-support', flags.lifeSupport and flags.hazardImmune (vacuum, toxin, gas, radiation) for the " +
    "challenge / hazard code and for orbit. Breathing Only limit: protects only against breathing hazards (vacuum, toxin, gas): food and sleep are irrelevant in an action scene.",
  ignored: ["days / weeks duration", "food and sleep"],
  prepare(c, ctx) { const f = flags(c); f.canLifeSupport = true; },
  offers(c, state, ctx) {
    if (hasStatus(c, "life-support") || !canStress(c)) return [];
    const need = state?.hazard || state?.environment?.hazard || (apiOf(ctx, state)?.enemiesOf(c) ?? []).some((e) => e.alt === ALT.orbit) || c.alt === ALT.orbit;
    return [offer({
      id: "life-support", label: "Life Support (1 stress)", cost: "free", stress: 1, kind: "buff", targets: "self", score: () => (need ? 50 : 0),
      run: (st, cc, _t, a) => {
        const f = flags(cc);
        f.lifeSupport = true; f.hazardImmune = hasL(ctx, "Breathing Only") ? ["vacuum", "toxin", "gas"] : ["vacuum", "toxin", "gas", "radiation", "starvation"];
        a.addStatus(cc, { id: "life-support", data: { weeks: hasB(ctx, "Effective Support") } });
        return { protected: f.hazardImmune };
      },
    })];
  },
};

const INTANGIBILITY = {
  modelled: "full",
  notes: "Passing a wall is part of normal movement (no action): offer 'phase-walk', one zone per quick action across any border. 1 stress, quick interrupt: the declared slugfest / shooting attack misses (event.autoMiss). " +
    "Prolonged Phasing: quick action, intangible for the scene (status 'intangible'): immune to all damage except mental / stress, cannot affect the physical world (core must forbid physical attacks while the status is on) and moves through walls. " +
    "Controlled Phasing: 1 stress, solid again until the end of this turn for one action (the status is restored at turn end). Environment Phasing: full action, no roll (the book states none), target gets status 'trapped' " +
    "(break free: STRENGTH roll at -2 dice as a quick action; until then no move / slugfest). Shared Intangibility is not simulated (extra bodies).",
  ignored: ["Shared Intangibility (up to four others for equal stress)", "dealing with armor-less area effects while phased"],
  prepare(c, ctx) { flags(c).canPhase = true; },
  modifyIncoming(c, hit) {
    if (!flags(c).intangible || hit.kind === "mental" || hit.kind === "stress") return hit;
    hit.amount = 0; return hit;
  },
  onTurnEnd(c, state, ctx) { const f = flags(c); if (f.rephase) { f.rephase = false; f.intangible = true; state?.api?.addStatus?.(c, { id: "intangible" }); } },
  interrupts(c, state, event, ctx) {
    if (event?.type !== "attacked" || !canStress(c) || quickLeft(c) <= 0) return [];
    const ok = ["slugfest", "shooting", "charge", "grapple"].includes(event.kind) || (event.kind === "power" && (event.shooting || event.ranged));
    if (!ok || flags(c).intangible) return [];
    return [offer({
      id: "phase-dodge", label: "Phase out of the attack (1 stress)", cost: "quick", stress: 1, kind: "defend", targets: "self", score: () => 13,
      run: () => { event.autoMiss = true; return { autoMiss: true }; },
    })];
  },
  offers(c, state, ctx) {
    const api = apiOf(ctx, state), out = [];
    const f = flags(c);
    if (quickLeft(c) > 0 || fullLeft(c) > 0) {
      const S = { id: "phase", label: "Phase", mode: "phase", power: "Intangibility", n: 1, boostedN: 0, ignore: true };
      const cost = quickLeft(c) > 0 ? "quick" : "full";
      out.push(offer({
        id: `phase-walk-${cost}`, label: "Phase through the wall", cost, kind: "move", targets: "enemy", zones: 1,
        score: (st, cc, t) => { const map = mapOf(st); if (!map || c.alt >= ALT.sky) return -1; const p = plan(st, cc, t, api, S, 1); if (!p) return -1; const w = plan(st, cc, t, api, { ...S, ignore: false }, 1); if (!w) return 7;
          /* a wall further along the way: phasing is worth it when walking alone would never get there (MOD-TALENTS: it used to score only right at the wall, so the hero never walked to it) */
          const pf = plan(st, cc, t, api, S, 30), wf = plan(st, cc, t, api, { ...S, ignore: false }, 30); return pf?.reaches && !wf?.reaches ? 7 : -1; },
        run: (st, cc, t, a) => { const p = plan(st, cc, t, a, S, 1); if (!p) return { moved: 0 }; applyPlan(st, cc, p, a, S); return { moved: p.moved }; },
      }));
    }
    if (hasB(ctx, "Prolonged Phasing")) {
      if (!f.intangible && quickLeft(c) > 0) out.push(offer({ id: "phase-out", label: "Become intangible", cost: "quick", kind: "buff", targets: "self", score: (st, cc) => (cc.health.value <= cc.health.max / 3 ? 8 : -1),       // MOD-TALENTS: an intangible hero cannot attack: only as a way out
        run: (st, cc, _t, a) => { flags(cc).intangible = true; a.addStatus(cc, { id: "intangible" }); return { intangible: true }; } }));
      if (f.intangible) out.push(offer({ id: "phase-in", label: "Become solid", cost: "free", kind: "buff", targets: "self", score: (st, cc) => (cc.health.value > cc.health.max / 3 ? 20 : -1),
        run: (st, cc, _t, a) => { flags(cc).intangible = false; a.removeStatus(cc, "intangible"); return { intangible: false }; } }));
      if (f.intangible && hasB(ctx, "Controlled Phasing") && canStress(c)) out.push(offer({ id: "phase-solid-part", label: "Solidify for one action (1 stress)", cost: "free", stress: 1, kind: "buff", targets: "self", score: () => 6,
        run: (st, cc, _t, a) => { const ff = flags(cc); ff.intangible = false; ff.rephase = true; a.removeStatus(cc, "intangible"); return { solid: true }; } }));
    }
    if (hasB(ctx, "Environment Phasing") && fullLeft(c) > 0) {
      for (const t of (api?.enemiesOf(c) ?? []).filter(alive)) {
        if (api.distance(c, t) !== 0 || t.alt >= ALT.sky) continue;
        out.push(offer({ id: `env-phase-${t.id}`, label: `Trap the feet of ${t.name ?? t.id}`, cost: "full", kind: "control", targets: "enemy", range: [0, 0], score: (st, cc, tt) => (hasStatus(tt, "trapped") ? -1 : 6),
          run: (st, cc, tt, a) => { a.addStatus(tt, { id: "trapped", data: { breakAttr: "strength", dicePenalty: 2, action: "quick", noMove: true, noSlugfest: true } }); return { trapped: tt.id }; } }));
      }
    }
    return out;
  },
};

const SHAPE = {
  modelled: "partial",
  notes: "Full action: assume another form (status 'shapeshifted') for the scene. Wings: fly up to 2 zones per quick or full action (no stress boost, [F12]) while shapeshifted. Potent Form: STRENGTH +2 while shapeshifted (reading: STRENGTH, the pack lets the player choose; " +
    "ctx.item.potentAttr = 'agility' overrides). Specific Form limit has no combat effect. Undone when broken.",
  ignored: ["impersonation and the INTUITION check against it", "other physical traits of the new form", "Enhanced Senses seeing through the disguise"],
  onBroken(c) { unshift(c); },
  offers(c, state, ctx) {
    const out = [], api = apiOf(ctx, state);
    if (!hasStatus(c, "shapeshifted") && fullLeft(c) > 0) {
      out.push(offer({ id: "shapeshift", label: "Shapeshift (wings)", cost: "full", kind: "buff", targets: "self", score: (st, cc) => ((api?.enemiesOf(cc) ?? []).some((e) => api.distance(cc, e) > 2) ? 5 : 2),
        run: (st, cc, _t, a) => {
          const f = flags(cc);
          a.addStatus(cc, { id: "shapeshifted" });
          if (hasB(ctx, "Potent Form") && !f.potentApplied) { const k = ctx.item?.potentAttr ?? "strength"; f.potentApplied = { key: k, delta: shiftAttr(cc, k, 2) }; }
          noteMove(cc, 2, 2);
          return { shapeshifted: true };
        } }));
    } else if (hasStatus(c, "shapeshifted")) {
      const S = { id: "wings", label: "Fly (wings)", mode: "fly", power: "Shapeshifting", n: 2, boostedN: 0, ignore: true };       // [F12] wings: up to 2 zones in one action, no stress option in the text
      out.push(...moveOffers(c, state, ctx, S), ...altitudeOffers(c, state, ctx, S));
    }
    return out;
  },
};
function unshift(c) {
  const f = flags(c);
  if (f.potentApplied) { shiftAttr(c, f.potentApplied.key, -f.potentApplied.delta); f.potentApplied = null; }
}

const ELONGATION = {
  modelled: "full",
  notes: "Slugfest attacks (and reaching items) against enemies in any adjacent zone without moving: own attack offer 'stretch-reach' (range 1, FIGHTING, slugfest damage) and flags.slugfestReach = 1. Plasticity: armorBonus 3 against kinetic damage (slugfest, shooting, charge; not fire / electric / energy elements). " +
    "Stretch Grapple: +3 dice to a grapple attack and to the STRENGTH roll to resist breaking free. Elongated Stride: 2 / 4 zones (1 stress) per action, through doors only, may end elevated (climbing walls).",
  ignored: [],
  prepare(c, ctx) {
    const f = flags(c); f.slugfestReach = 1;
    if (hasB(ctx, "Stretch Grapple")) f.grappleBonus = (f.grappleBonus ?? 0) + 3;
    if (hasB(ctx, "Elongated Stride")) noteMove(c, 2, 4);
  },
  armorBonus(c, hit, ctx) {
    if (!hasB(ctx, "Plasticity")) return 0;
    const el = hit.element ?? hit.type;
    if (el && !["kinetic", "physical", "slugfest", "shooting", "charge"].includes(el)) return 0;
    return ["slugfest", "shooting", "charge", "grapple", undefined].includes(hit.kind) ? 3 : 0;
  },
  diceBonus(c, roll, ctx) {
    if (!hasB(ctx, "Stretch Grapple")) return 0;
    return (roll.kind === "attack" && isGrappleRoll(roll)) || (roll.kind === "resist" && roll.attr === "strength" && isGrappleRoll(roll)) ? 3 : 0;
  },
  offers(c, state, ctx) {
    const out = reachOffers(c, state, ctx, "stretch-reach", "Stretch out and strike across the border", 0);
    if (hasB(ctx, "Elongated Stride")) out.push(...moveOffers(c, state, ctx, { id: "stride", label: "Elongated stride", mode: "stride", power: "Elongation", n: 2, boostedN: 4, ignore: false }));
    return out;
  },
};

const ADHESION = {
  modelled: "full",
  notes: "Climb walls: move to an elevated position in any zone next to a building (or onto its rooftop) as part of a move. Offers 'climb' (ground -> elevated, only where an anchor zone is at or next to the zone) and an approach of 1 zone that may end elevated. " +
    "Does not give extra movement distance.",
  ignored: ["clinging to ceilings and surfaces beyond building walls"],
  offers(c, state, ctx) {
    const map = mapOf(state), api = apiOf(ctx, state), out = [];
    if (c.alt >= ALT.sky) return out;
    if (c.alt === ALT.elevated) out.push(offer({ id: "adhesion-down", label: "Climb down", cost: "free", kind: "move", targets: "self", score: () => 0,
      run: (st, cc, _t, a) => { a.setAlt(cc, ALT.ground); return { alt: ALT.ground }; } }));
    if (quickLeft(c) <= 0) return out;
    const here = map ? nearAnchor(map, c.zone, false) : true;
    if (c.alt === ALT.ground && here) out.push(offer({ id: "adhesion-climb", label: "Climb the wall", cost: "quick", kind: "move", targets: "self", score: (st, cc) => ((api?.enemiesOf(cc) ?? []).some((e) => e.alt === ALT.elevated && api.distance(cc, e) <= 1) ? 5 : 0),
      run: (st, cc, _t, a) => { a.setAlt(cc, ALT.elevated); return { alt: ALT.elevated }; } }));
    return out;
  },
};

/* ---- Sensory ---- */
const DANGER = {
  modelled: "partial",
  notes: "Cannot be the target of a surprise attack: the INTUITION roll to spot it always succeeds (flag noSurprise, and a +60 dice bonus on initiative / surprise INTUITION rolls so the roll cannot fail).",
  ignored: ["adventure / GM defined detection of hidden threats outside combat"],
  prepare(c) { flags(c).noSurprise = true; },
  diceBonus(c, roll) { return roll.attr === "intuition" && (roll.surprise || roll.kind === "initiative") ? 60 : 0; },
};

const INVIS = {
  modelled: "full",
  notes: "Quick action: invisible for the scene (status 'invisible'). Every enemy declaring an attack against you must pass a passive INTUITION roll at -3 dice (no action, not pushable) or the attack is forfeited (auto interrupt, rolled for each declared attack: the most literal reading). " +
    "[F16] Your first attack from invisibility is 'unaware' (+2 dice, cannot be blocked: ch.4 Unaware Opponents) only against opponents that have not spotted you: every enemy rolls a passive INTUITION roll at -3 dice (no push) when you turn invisible and at the start of each of your later turns while you are still hidden; flags.unawareTo lists the enemies that failed, flags.attacksUnaware (the core reads it for the WHOLE attack) is set only when every standing enemy failed. The effect ends when you attack or are broken. Surprise ambushes: spotPenalty = 3 only while you are the only standing ambusher on your side [F21].",
  ignored: [],
  onBroken(c, state) { endInvisible(c, state?.api); },
  onAttackResolved(c, result, state) { if (!result?.attacker || result.attacker === c || result.attacker?.id === c.id) if (hasStatus(c, "invisible")) endInvisible(c, state?.api); },
  interrupts(c, state, event, ctx) {
    if (event?.type !== "attacked" || !event.attacker || event.attacker.side === c.side || !hasStatus(c, "invisible")) return [];
    return [hideOffer("invisibility-passive", "Invisibility: passive INTUITION roll at -3", c, event, ctx, state)];
  },
  onTurnStart(c, state, ctx) { if (hasStatus(c, "invisible")) spotRolls(c, apiOf(ctx, state)); },
  offers(c, state, ctx) {
    if (hasStatus(c, "invisible") || quickLeft(c) <= 0) return [];
    return [offer({ id: "turn-invisible", label: "Turn invisible", cost: "quick", kind: "buff", targets: "self", score: () => 7,
      run: (st, cc, _t, a) => { const f = flags(cc); f._invis = true; installSpotPenalty(cc); a.addStatus(cc, { id: "invisible" }); spotRolls(cc, a); return { invisible: true, unawareTo: f.unawareTo }; } })];
  },
};
/* [F16] who has not spotted the invisible hero: passive INTUITION roll at -3 dice per enemy */
function spotRolls(c, api) {
  const f = flags(c);
  if (!api) { f.attacksUnaware = true; return; }
  const foes = (api.enemiesOf(c) ?? []).filter(alive);
  f.unawareTo = foes.filter((e) => sixesOf(api.roll(e, Math.max(1, (e.attrs?.intuition ?? 1) - 3), { kind: "resist", attr: "intuition", push: "never", purpose: "spot", target: "invisible" })) < 1).map((e) => e.id);
  f.attacksUnaware = foes.length > 0 && f.unawareTo.length === foes.length;
}
function endInvisible(c, api) { const f = flags(c); f.attacksUnaware = false; f.unawareTo = []; f._invis = false; api?.removeStatus?.(c, "invisible"); if (!api) c.statuses = (c.statuses ?? []).filter((s) => s.id !== "invisible"); }

const EMPATHY = {
  modelled: "partial",
  notes: "Full action, PRESENCE roll against a target in your zone: each 6 takes 1 Resolve (stress) from an enemy, or restores 3 Resolve to an ally. Mass Empathy: 1 stress, one roll applied to every enemy (or every ally) in the zone except you. " +
    "+3 dice to INTUITION rolls to tell if an NPC lies (objective rolls with roll.lying). Detect Lies has no combat effect.",
  ignored: ["sensing emotional states", "Detect Lies (automatic lie detection)"],
  diceBonus(c, roll) { return roll.attr === "intuition" && (roll.lying || roll.target === "lying") ? 3 : 0; },
  offers(c, state, ctx) {
    if (fullLeft(c) <= 0) return [];
    const api = apiOf(ctx, state), out = [];
    const roll = (cc, a) => a.roll(cc, cc.attrs.presence, { kind: "other", attr: "presence", push: "auto" });
    out.push(offer({ id: "empathy-drain", label: "Implant despair (Resolve)", cost: "full", kind: "debuff", attr: "presence", targets: "enemy", range: [0, 0],
      score: (st, cc, t) => (api.distance(cc, t) === 0 && t.resolve.value > 0 && !t.huge ? Math.min(t.resolve.value, cc.attrs.presence / 6) * RESOLVE_VALUE : -1),       // MOD-TALENTS: expected sixes x value of 1 Resolve
      run: (st, cc, t, a) => { const s = sixesOf(roll(cc, a)); if (s) a.stress(t, s); return { stress: s }; } }));
    out.push(offer({ id: "empathy-restore", label: "Implant courage (restore Resolve)", cost: "full", kind: "heal", attr: "presence", targets: "ally", range: [0, 0],
      score: (st, cc, t) => (t !== cc && api.distance(cc, t) === 0 ? Math.min(t.resolve.max - t.resolve.value, 3 * cc.attrs.presence / 6) * RESOLVE_VALUE : -1),
      run: (st, cc, t, a) => { const s = sixesOf(roll(cc, a)); if (s) a.recoverResolve(t, 3 * s); return { restored: 3 * s }; } }));
    if (hasB(ctx, "Mass Empathy") && canStress(c)) {
      const foes = (api?.enemiesOf(c) ?? []).filter((x) => alive(x) && api.distance(c, x) === 0 && !x.huge);
      const pals = (api?.alliesOf(c) ?? []).filter((x) => x !== c && alive(x) && api.distance(c, x) === 0);
      if (foes.length > 1) out.push(offer({ id: "empathy-mass-drain", label: "Mass despair (1 stress)", cost: "full", stress: 1, kind: "debuff", attr: "presence", targets: "self", score: (st, cc) => foes.length * Math.min(3, cc.attrs.presence / 6) * RESOLVE_VALUE - RESOLVE_VALUE * 0.7,
        run: (st, cc, _t, a) => { const s = sixesOf(roll(cc, a)); if (s) for (const x of foes) a.stress(x, s); return { stress: s, targets: foes.length }; } }));
      if (pals.length > 1) out.push(offer({ id: "empathy-mass-restore", label: "Mass courage (1 stress)", cost: "full", stress: 1, kind: "heal", attr: "presence", targets: "self",
        score: (st, cc) => pals.reduce((s, x) => s + Math.min(x.resolve.max - x.resolve.value, 3 * cc.attrs.presence / 6), 0) * RESOLVE_VALUE - RESOLVE_VALUE * 0.7,
        run: (st, cc, _t, a) => { const s = sixesOf(roll(cc, a)); if (s) for (const x of pals) a.recoverResolve(x, 3 * s); return { restored: 3 * s, targets: pals.length }; } }));
    }
    return out;
  },
};

const TELEPATHY = {
  modelled: "partial",
  notes: "Reading and projecting thoughts, probing deeper (full action INTUITION roll, opposed by PRESENCE) and sensing life have no combat numbers. Telepathic Link: full action, 1 stress, up to five known allies linked for comms at any distance (flag telepathicLink = ids).",
  ignored: ["surface thoughts / projection", "deep probe", "sensing lifeforms within 3 zones", "Memory Alteration", "Distant Telepathy", "Read Only limit"],
  prepare(c) { flags(c).telepathy = true; },
  offers(c, state, ctx) {
    if (!hasB(ctx, "Telepathic Link") || fullLeft(c) <= 0 || !canStress(c) || flags(c).telepathicLink) return [];
    const api = apiOf(ctx, state), pals = (api?.alliesOf(c) ?? []).filter((x) => x !== c && alive(x)).slice(0, 5);
    if (!pals.length) return [];
    return [offer({ id: "telepathic-link", label: "Telepathic link", cost: "full", stress: 1, kind: "utility", targets: "self", score: () => 1,
      run: (st, cc) => { flags(cc).telepathicLink = pals.map((x) => x.id); for (const p of pals) flags(p).linkedTo = cc.id; return { linked: flags(cc).telepathicLink }; } })];
  },
};

const ENHANCED = {
  modelled: "partial",
  notes: "Senses through darkness, smoke and fog and through any disguise or shapeshift (flags seesThroughDisguise, ignoreDarkness). Penetrating Sense: also through walls (flag sensesThroughBarriers). Specific Sense / Reduced Sense limits only narrow the narrative use.",
  ignored: ["interpretation INTUITION rolls", "faraway detail detection", "darkness / smoke penalties (no such rules in the engine)"],
  prepare(c, ctx) { const f = flags(c); f.seesThroughDisguise = true; f.ignoreDarkness = true; if (hasB(ctx, "Penetrating Sense")) f.sensesThroughBarriers = true; },
};

/* the purely narrative sensory / modification powers */
const narrative = (notes, ignored, prepare) => ({ modelled: "partial", notes, ignored, prepare });

/* ====================================================================================================================================== */
/* =========================================================== REGISTRATION ============================================================= */
/* ====================================================================================================================================== */

export const POWER_MODELS = {
  "Camouflage": CAMOUFLAGE,
  "Extra Limb(s)": EXTRA_LIMBS,
  "Size Alteration": SIZE,
  "Duplication": DUPLICATION,
  "Signature Item": SIGNATURE,
  "Transformation": TRANSFORMATION,
  "Life Support": LIFE_SUPPORT,
  "Intangibility": INTANGIBILITY,
  "Adhesion": ADHESION,
  "Shapeshifting": SHAPE,
  "Elongation": ELONGATION,
  "Healing": HEALING,
  "Quickness": QUICKNESS,
  "Swinging": SWINGING,
  "Swimming": SWIMMING,
  "Burrowing": BURROW,
  "Flight": FLIGHT,
  "Teleportation": TELEPORT,
  "Super-Speed": SPEED,
  "Leaping": LEAPING,
  "Precognition": narrative("Yes / no question to the GM (full action, 1 stress) or visions (3 stress, minutes): no combat numbers.", ["GM questions", "visions of the future"]),
  "Empathy": EMPATHY,
  "Enhanced Senses": ENHANCED,
  "Postcognition": narrative("Visions of the past: no combat numbers.", ["visions of the past"]),
  "Detection": narrative("Senses invisible energies in the zone, INTUITION roll (quick action) within 3 zones: informational only.", ["sensing energies", "scan within 3 zones"], (c) => { flags(c).detection = true; }),
  "Invisibility": INVIS,
  "Telepathy": TELEPATHY,
  "Clairvoyance": narrative("Remote viewing (full action): informational only; levels extend range (few zones / miles / planet / universe).", ["remote viewing and its range levels", "Specific Location limit"]),
  "Danger Sense": DANGER,
};

const BOOSTS = {
  "Shared Camouflage": ["Camouflage", "full"], "Restorative Duplication": ["Duplication", "full"], "Sequestered Original": ["Duplication", "partial", ["critical injury not trimmed from c.crits", "return a few hours later"]],
  "Plasticity": ["Elongation", "full"], "Stretch Grapple": ["Elongation", "full"], "Elongated Stride": ["Elongation", "full"], "Multiple Limbs": ["Extra Limb(s)", "partial", ["core must allow three grapple targets (flag multiGrapple)"]],
  "Distant Healing": ["Healing", "full"], "Mass Healing": ["Healing", "full"], "Cleansing Healing": ["Healing", "partial", ["only status ids matching poison|toxin|toxic|disease|contagion"]],
  "Miraculous Recovery": ["Healing", "full"], "Prolonged Phasing": ["Intangibility", "full"], "Controlled Phasing": ["Intangibility", "full"],
  "Shared Intangibility": ["Intangibility", "none", ["sharing the effect with up to four others"]], "Environment Phasing": ["Intangibility", "partial", ["core must honour the 'trapped' status"]],
  "Effective Support": ["Life Support", "partial", ["duration (weeks instead of days)"]], "Potent Form": ["Shapeshifting", "full"],
  "Blocking Item": ["Signature Item", "full"], "Throwable Item": ["Signature Item", "full"], "Tunneling": ["Burrowing", "full"],
  "Interstellar Flight": ["Flight", "none", ["outside combat only"]], "Fast Tasks": ["Super-Speed", "none", ["tasks of minutes in one round: no combat effect"]],
  "Untouchable Speed": ["Super-Speed", "full"], "Fast Swimmer": ["Swimming", "full"], "Fast Swinging": ["Swinging", "full"],
  "Teleport Allies": ["Teleportation", "full"], "Quick Teleport": ["Teleportation", "full"], "Portal": ["Teleportation", "none", ["two-way portals"]],
  "Distant Travel": ["Teleportation", "none", ["outside combat only"]], "Mass Empathy": ["Empathy", "full"], "Detect Lies": ["Enhanced Senses", "none", ["automatic lie detection: no combat effect"]],
  "Penetrating Sense": ["Enhanced Senses", "partial", ["flag only"]], "Distant Telepathy": ["Telepathy", "none", ["range"]],
  "Telepathic Link": ["Telepathy", "partial", ["flag only (comms)"]], "Memory Alteration": ["Telepathy", "none", ["altering memories"]],
};
const LIMITS = {
  "Traumatic Duplication": ["Duplication", "full"], "Life Leech": ["Healing", "full"], "Breathing Only": ["Life Support", "partial", ["food and sleep"]],
  "Specific Form": ["Shapeshifting", "none", ["only one form: no combat effect"]], "Item Dependent": ["Signature Item", "full"],
  "Grow Only": ["Size Alteration", "partial", ["always-huge alternative"]], "Shrink Only": ["Size Alteration", "partial", ["always-tiny alternative"]],
  "Temporary Transformation": ["Transformation", "none", ["reverting after a few minutes"]], "Gliding": ["Flight", "full"], "Surface Breather": ["Swimming", "none", ["breath held for minutes"]],
  "Brachiation": ["Swinging", "full"], "Specific Location (Teleport)": ["Teleportation", "full"], "Specific Location (CLAIRVOYANCE)": ["Clairvoyance", "none", ["fixed viewing place"]],
  "Specific Sense": ["Enhanced Senses", "none", ["narrative"]], "Reduced Sense": ["Enhanced Senses", "none", ["narrative"]], "Read Only": ["Telepathy", "none", ["no projecting"]],
};
export const BOOST_NAMES = Object.keys(BOOSTS);
export const LIMIT_NAMES = Object.keys(LIMITS);

export default function register(reg0) {
  const reg = guardReg(reg0);      // F1: immobilised combatants get no shooting / slugfest / walking offers
  for (const [name, m] of Object.entries(POWER_MODELS)) reg.registerPower(name, { area: "modification-movement-sensory", ...m });
  for (const [name, [parent, modelled, ignored]] of Object.entries(BOOSTS)) reg.registerBoost(name, { modelled, parent, implementedIn: `power:${parent}`, ignored: ignored ?? [], notes: `Implemented inside the ${parent} model (read via ctx.boosts); this entry has no hooks.` });
  for (const [name, [parent, modelled, ignored]] of Object.entries(LIMITS)) reg.registerLimit(name, { modelled, parent, implementedIn: `power:${parent}`, ignored: ignored ?? [], notes: `Implemented inside the ${parent} model (read via ctx.limits); this entry has no hooks.` });
}
