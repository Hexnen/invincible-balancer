/* Shared helpers for the effect models (no book prose, numbers / structure only; see dev/fixes-effects.md).
   - guardReg(reg): wraps every registered model's `offers` so that conditions applying to ALL offers are enforced in one central place
     (an immobilised combatant cannot shoot or slugfest with ANY power, talent or gear offer).
   - Slugfest Damage bonus sources (Strike / Emanation / Size Alteration do not combine: best one counts).
   - packOnly(state, key): documented switches for rules that exist only in the pack text, never in the book (default off).
   - liveFlag(c, key, compute, fallback): a c.flags entry whose value is computed on read from the live fight state (falls back to a fixed value). */

const flags = (c) => (c.flags ??= {});
const half = (n) => Math.ceil(n / 2);

/* ---------------------------------------------------------------- packOnly options */
/* state.options.packOnly = { strikeHalve, secondWindBonus, ... }  (all default false). The book is authoritative; these keep the pack's extra text reachable. */
export const PACK_ONLY_KEYS = {
  strikeHalve: "Strike offers a 1-stress 'halve armor' attack (pack description of Strike; the book has only +Slugfest Damage and the Piercing Strike boost)",
  secondWindBonus: "Second Wind rallies with STRENGTH +2 dice (pack text; the book says STRENGTH instead of PRESENCE, no bonus)",
};
export const packOnly = (state, key) => !!(state?.options?.packOnly?.[key] ?? state?.api?.options?.packOnly?.[key]);

/* ---------------------------------------------------------------- immobilised (Snare, Cold, Magnetism, Plant): central offer guard */
const immobilisedFull = (c) => (c.statuses ?? []).some((s) => s.id === "immobilised" && !s.data?.moveOnly);   // Immobilize Only: only movement is blocked
const immobilisedAny = (c) => (c.statuses ?? []).some((s) => s.id === "immobilised");
const isShot = (o) => o.kind === "attack" || o.shooting === true;                                              // slugfest AND shooting attacks (powers, gear, borrowed spells)
const isTeleport = (o) => /^(tele|borrowed:tele)/.test(String(o.id)) || o.power === "Teleportation" || o.power === "Telekinesis";   // not physical movement of the body
export function immobilisedFilter(c, offers) {
  if (!Array.isArray(offers) || !c.statuses?.length || !immobilisedAny(c)) return offers;
  const full = immobilisedFull(c);
  return offers.filter((o) => {
    if (o.usableWhileBroken || o.id === "break-free") return true;
    if (full && isShot(o)) return false;
    if (o.kind === "move" && !isTeleport(o)) return false;
    return true;
  });
}
export function guardReg(reg) {
  const wrap = (fn) => (name, model) => {
    if (typeof model?.offers === "function") {
      const orig = model.offers;
      model = { ...model, offers(c, state, ctx) { return immobilisedFilter(c, orig.call(this, c, state, ctx)); } };
    }
    return fn(name, model);
  };
  return { ...reg, registerPower: wrap(reg.registerPower), registerTalent: wrap(reg.registerTalent), registerDrawback: wrap(reg.registerDrawback),
    registerBoost: wrap(reg.registerBoost), registerLimit: wrap(reg.registerLimit), registerGear: wrap(reg.registerGear) };
}

/* ---------------------------------------------------------------- Slugfest Damage bonus: best of Strike / Emanation / Size Alteration */
/* c.slugfestBonus = base + best source, where base = whatever was in c.slugfestBonus before the first source registered.
   A grown Size Alteration character already has the size gain inside its STRENGTH (ceil(STR/2)), so that part is subtracted again:
   damage = ceil(STR_original/2) + base + best(source), with the size gain itself counting as one source (the better of the two applies). */
export function recomputeSlugfest(c) {
  const f = flags(c);
  if (c.slugfestDamageOverride != null) return;
  const src = { ...(f.slugfestSources ?? {}) };
  const sz = f.size, grown = !!sz && f.sizeMode === "grow";
  const inStr = grown ? half(c.attrs.strength) - half(sz.orig.str) : 0;       // the part of the size gain that already sits in STRENGTH
  if (grown && inStr > 0) src["Size Alteration"] = inStr; else delete src["Size Alteration"];
  const best = Math.max(0, ...Object.values(src));
  c.slugfestBonus = (f.slugfestBase ?? 0) + best - inStr;
}
export function setSlugfestSource(c, name, n) {
  const f = flags(c);
  f.slugfestSources ??= {};
  if (f.slugfestBase === undefined) f.slugfestBase = c.slugfestBonus || 0;
  if (n > 0) f.slugfestSources[name] = n; else delete f.slugfestSources[name];
  recomputeSlugfest(c);
}

/* ---------------------------------------------------------------- live flags */
/* define c.flags[key] as an accessor: compute(c, state) when the fight state is bound (c.__state, set by the core), else `fallback` */
export function liveFlag(c, key, compute, fallback = 0) {
  const f = flags(c);
  Object.defineProperty(f, key, {
    enumerable: true, configurable: true,
    get() { const st = c.__state; if (!st) return typeof fallback === "function" ? fallback() : fallback; try { return compute(c, st); } catch { return typeof fallback === "function" ? fallback() : fallback; } },
    set(v) { Object.defineProperty(f, key, { value: v, enumerable: true, configurable: true, writable: true }); },
  });
}
