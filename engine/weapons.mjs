/* [gaps] Weapon table of the book (ch.4 "Weapons" + "Vehicle Weapons") as DATA, so the combat core can honour the special features
   (full auto, single use, area effect, no movement, mounted, target restrictions) for gear objects that carry only numbers (the adapter keeps
   name / damage / range / sharp / singleUse). Numbers only, no book prose. A gear object's own fields always win over the table.
   range: [min, max] zones | null = slugfest only | "miles" = strategic / space ranges that are not zones. */

export const WEAPON_TABLE = {
  "Blunt melee weapon": { bonus: 1, damage: 2, range: null },
  "Sharp melee weapon": { bonus: 1, damage: 2, range: null, sharp: true },
  "Pepper Spray": { bonus: 2, damage: 1, range: [0, 0], stun: true },
  "Taser": { bonus: 1, damage: 2, range: [0, 0], stun: true },
  "Handgun": { bonus: 1, damage: 2, range: [0, 1], sharp: true },
  "Shotgun": { bonus: 2, damage: 2, range: [0, 1] },
  "Submachine gun": { bonus: 1, damage: 2, range: [0, 2], fullAuto: true, sharp: true },
  "Hunting rifle": { bonus: 1, damage: 3, range: [1, 8], sharp: true },
  "Assault rifle": { bonus: 1, damage: 3, range: [0, 4], fullAuto: true, sharp: true },
  "Sniper rifle": { bonus: 2, damage: 3, range: [1, 10], sharp: true, noMovement: true },
  "Plasma rifle": { bonus: 2, damage: 3, range: [0, 3], fullAuto: true },
  "Hand grenade": { bonus: 0, damage: 3, range: [0, 1], singleUse: true, areaEffect: true },
  "Smoke grenade": { bonus: 0, damage: 0, range: [0, 1], singleUse: true, smoke: true },
  "Machinegun": { bonus: 2, damage: 3, range: [1, 6], fullAuto: true, sharp: true, noMovement: true },
  "Rocket launcher": { bonus: 0, damage: 5, range: [1, 4], singleUse: true, areaEffect: true },
  "Cruise missile": { bonus: 0, damage: 9, range: "miles", areaEffect: true, mounted: true, singleUse: true, strategic: true },
  "Nuclear missile": { bonus: 0, damage: 12, range: "miles", areaEffect: true, mounted: true, singleUse: true, strategic: true },
  /* vehicle weapons */
  "Autocannon": { bonus: 2, damage: 4, range: [1, 10], fullAuto: true, sharp: true, mounted: true },
  "Tank cannon": { bonus: 1, damage: 6, range: [1, 20], areaEffect: true, mounted: true },
  "Plasma cannon": { bonus: 2, damage: 7, range: [1, 8], mounted: true },
  "Flamethrower": { bonus: 1, damage: 2, range: [0, 1], areaEffect: true, mounted: true, fire: 9 },
  "Tactical missile launcher": { bonus: 2, damage: 7, range: [1, 30], areaEffect: true, mounted: true, only: "ground" },
  "Air-to-air missile launcher": { bonus: 2, damage: 6, range: [1, 100], mounted: true, only: "aerial" },
  "Ship laser": { bonus: 1, damage: 8, range: [0, 0], fullAuto: true, mounted: true, only: "space", miles: 10 },
  "Turbolaser battery": { bonus: 2, damage: 9, range: [0, 0], fullAuto: true, mounted: true, only: "space", miles: 300 },
  "Energy torpedo": { bonus: 1, damage: 10, range: [0, 0], mounted: true, only: "space", miles: 100 },
};

/* the features the combat core reads: fullAuto, singleUse, areaEffect (alias area), noMovement, mounted, only, fire, stun, smoke, strategic */
export function weaponTraits(g) {
  const t = WEAPON_TABLE[g?.name] ?? {};
  const pick = (k) => (g && g[k] !== undefined ? g[k] : t[k]);
  return {
    fullAuto: !!pick("fullAuto"),
    singleUse: !!pick("singleUse"),
    areaEffect: !!(pick("areaEffect") || g?.area || t.area),
    noMovement: !!pick("noMovement"),
    mounted: !!pick("mounted"),
    only: pick("only") ?? null,
    fire: pick("fire") ?? null,
    stun: !!pick("stun"),
    smoke: !!pick("smoke"),
    strategic: !!pick("strategic"),
  };
}

/* a gear weapon object completed from the table (numbers of the object win) */
export function completeWeapon(g) {
  const t = WEAPON_TABLE[g?.name];
  if (!t) return g;
  const r = t.range === "miles" ? null : t.range;
  return { bonus: t.bonus, damage: t.damage, sharp: !!t.sharp, range: r, ...g, kind: "weapon" };
}

/* parse a "Special Features" text of the pack (gears.json) into feature flags: used by the tests to check this table against the pack */
export function parseFeatures(text = "") {
  const s = String(text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase();
  return {
    fullAuto: /full auto/.test(s), singleUse: /single use/.test(s), areaEffect: /area effect/.test(s), sharp: /sharp damage/.test(s),
    noMovement: /no movement/.test(s), mounted: /mounted/.test(s), stun: /stun effect/.test(s),
    only: /ground targets only/.test(s) ? "ground" : /aerial targets only/.test(s) ? "aerial" : /space targets only/.test(s) ? "space" : null,
  };
}

/* which target classes does a combatant belong to, for "ground / aerial / space targets only" weapons */
export function targetClasses(t, ALT = { ground: 0, elevated: 1, sky: 2, orbit: 3 }) {
  const out = new Set();
  const v = t.flags?.vehicle;
  if (v) {
    const ty = String(v.type ?? "").toLowerCase();
    if (ty === "space") { out.add("space"); if ((t.alt ?? 0) < ALT.orbit) out.add("aerial"); }
    else if (ty === "aerial") out.add("aerial");
    else out.add("ground");                    // ground and water vehicles
    return out;
  }
  const alt = t.alt ?? 0;
  const flies = !!(t.flags?.flying || t.flags?.canFly || t.flags?.flight);
  if (alt >= ALT.orbit) out.add("space");
  else if (alt === ALT.sky) out.add("aerial");
  else if (alt === ALT.elevated) out.add(flies ? "aerial" : "ground");
  else out.add("ground");
  return out;
}
export const weaponMayTarget = (traits, t, ALT) => !traits.only || targetClasses(t, ALT).has(traits.only);
