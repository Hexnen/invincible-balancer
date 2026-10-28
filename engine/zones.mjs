/* Zone map of the Invincible simulator (pure JS). Rules: book ch.4 "Maps & Zones", "Movement", "Slugfest" (altitude, doors, walls).
   A map is a set of zones joined by borders. A border is open, or blocked by a barrier with an Armor rating (door 1-2, wall 2-4+); a blocked border
   with a door can be passed, a plain wall only by being breached. Distance = number of borders on the shortest route (same zone = 0).
   Altitude per character: "ground", "elevated" (one zone above the ground; all elevated characters of one horizontal zone share it), "sky" and "orbit"
   (removed from the map, all in one zone, cannot attack or be attacked from any other altitude). */

export const ALT = { ground: 0, elevated: 1, sky: 2, orbit: 3 };

export function makeMap(zones, borders) {
  // zones: [{ id, terrain?: "street"|..., wrecked?: false, elevatedPossible?: true }]
  // borders: [{ a, b, open?: true, armor?: 0, door?: false }]
  const z = new Map(zones.map((x) => [x.id, { wrecked: false, ...x }]));
  const adj = new Map(zones.map((x) => [x.id, []]));
  for (const b of borders) {
    const e = { open: true, armor: 0, door: false, ...b };
    adj.get(e.a).push({ to: e.b, edge: e });
    adj.get(e.b).push({ to: e.a, edge: e });
  }
  return { zones: z, adj };
}

/* can this border be walked through without breaking it? (open, or a door) */
export const passable = (edge) => edge.open || (edge.door && !edge.locked);      // a locked door (edge.locked) is a barrier like a wall until breached

/* the border between two neighbouring zones: the passable one when there are several, else the weakest */
export function edgeBetween(map, a, b) {
  let best = null;
  for (const { to, edge } of map.adj.get(a) ?? []) {
    if (to !== b) continue;
    if (passable(edge)) return edge;
    if (!best || (edge.armor ?? 0) < (best.armor ?? 0)) best = edge;
  }
  return best;
}
/* the blocked borders along a route [zone, zone, ...] */
export function barriersOn(map, path) {
  const out = [];
  for (let i = 1; i < path.length; i++) { const e = edgeBetween(map, path[i - 1], path[i]); if (e && !passable(e)) out.push(e); }
  return out;
}

/* shortest route in borders. mode "walk": only passable borders; "ignoreWalls": any border (flying through walls does not exist, but knockback does) */
export function route(map, from, to, { breach = false } = {}) {
  if (from === to) return [from];
  const prev = new Map([[from, null]]);
  const q = [from];
  while (q.length) {
    const cur = q.shift();
    for (const { to: nx, edge } of map.adj.get(cur)) {
      if (prev.has(nx) || (!breach && !passable(edge))) continue;
      prev.set(nx, cur);
      if (nx === to) {
        const path = [nx];
        for (let c = cur; c !== null; c = prev.get(c)) path.push(c);
        return path.reverse();
      }
      q.push(nx);
    }
  }
  return null;
}

/* distance in zones between two characters {zone, alt}. Elevated characters count as being on the horizontal zone below them.
   Sky high / orbit are off the map: distance 0 between characters of the same altitude, Infinity otherwise. */
export function distance(map, a, b) {
  if (a.alt >= ALT.sky || b.alt >= ALT.sky) return a.alt === b.alt ? 0 : Infinity;
  const r = route(map, a.zone, b.zone, { breach: true });
  return r ? r.length - 1 : Infinity;
}

/* can attacker hit target in slugfest? same horizontal zone, same altitude band; huge creatures on the ground reach elevated targets */
export function canSlugfest(map, a, b, { aHuge = false } = {}) {
  if (a.alt >= ALT.sky || b.alt >= ALT.sky) return a.alt === b.alt;
  if (a.zone !== b.zone) return false;
  if (a.alt === b.alt) return true;
  return aHuge && a.alt === ALT.ground && b.alt === ALT.elevated;
}

/* shooting: range [min, max] in zones; closer than min = -3 dice, beyond max = impossible. Altitude band rule as above. Returns { ok, penalty } */
export function canShoot(map, a, b, minRange, maxRange) {
  // [gaps] sky high / orbit: characters at DIFFERENT altitudes cannot attack each other, even with ranged weapons; at the SAME altitude they all share one zone (distance 0),
  // so orbit-to-orbit / sky-to-sky shots work like same-zone shots (a weapon with a minimum range above 0 gets the -3 dice, a maximum below 0 is impossible).
  if (a.alt >= ALT.sky || b.alt >= ALT.sky) {
    if (a.alt !== b.alt) return { ok: false, penalty: 0 };
    return maxRange >= 0 ? { ok: true, penalty: minRange > 0 ? 3 : 0 } : { ok: false, penalty: 0 };
  }
  const d = distance(map, a, b);
  if (d > maxRange) return { ok: false, penalty: 0 };
  return { ok: true, penalty: d < minRange ? 3 : 0 };
}

/* movement along the shortest walkable route, up to `zones` borders. Returns { zone, moved, blockedBy } */
export function moveToward(map, from, to, zones) {
  const path = route(map, from, to);
  if (!path) return { zone: from, moved: 0, blockedBy: "no-route" };
  const n = Math.min(zones, path.length - 1);
  return { zone: path[n], moved: n, blockedBy: null };
}

/* breaching a barrier: a STRENGTH roll succeeds only if ceil(STR / 2) > armor (book: half STRENGTH rounded up must exceed the Armor).
   Failing while crashing through costs damage equal to the barrier's Armor. */
export const canBreach = (strength, armor) => Math.ceil(strength / 2) > armor;

/* knockback: push `zones` along a straight route away from `from`. Each barrier with Armor >= remaining damage stops the target; the hit does
   `damage` (reduced by that Armor) and damage drops by 1 for each barrier passed after the first. Returns { zone, hits: [damage...] } */
export function knockback(map, start, path, zones, damage) {
  let zone = start, dmg = damage, hits = [], passed = 0;
  for (let i = 0; i < zones; i++) {
    const next = path[i];
    if (next === undefined) break;
    const edge = map.adj.get(zone).find((x) => x.to === next)?.edge;
    if (edge && !edge.open && !edge.door || edge && edge.armor > 0) {
      const taken = Math.max(0, dmg - edge.armor);
      hits.push(taken);
      if (edge.armor >= dmg) return { zone, hits };            // stopped by the barrier
      passed++; dmg = Math.max(0, dmg - 1);                    // went through: -1 for each barrier after the first
    }
    zone = next;
  }
  return { zone, hits };
}

/* wrecking a zone (slugfest attack option): needs terrain minimum STRENGTH, gives bonus dice, once per zone, range 1 */
export const WRECK = { office: [4, 1], warehouse: [5, 2], street: [6, 3], woods: [7, 4], building: [8, 5], cliffs: [9, 6] };
export function wreck(map, zoneId, strength) {
  const z = map.zones.get(zoneId), t = WRECK[z.terrain];
  if (!t || z.wrecked || strength < t[0]) return { ok: false, bonus: 0 };
  z.wrecked = true;
  return { ok: true, bonus: t[1] };
}

/* moving between altitudes: ground <-> elevated is a quick action (part of a move); to or from sky / orbit one FULL action */
export function altitudeCost(fromAlt, toAlt) {
  if (fromAlt === toAlt) return "none";
  return fromAlt >= ALT.sky || toAlt >= ALT.sky ? "full" : "quick";
}
