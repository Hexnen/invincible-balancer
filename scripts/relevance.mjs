/* Which document changes matter to the window? Pure (no Foundry globals at module level), so scripts/test-app.mjs can drive it with mocks.
   The window marks its result stale (or re-evaluates) ONLY for documents that feed the scan of the viewed scene: the scene itself, its tokens (and zone regions),
   the actors behind those tokens (with their effects / items), and the combat that applies to the scene (with its combatants), and only when a field the scan
   reads changed. Edits of a biography, ownership, folder, flags... or of any unrelated actor / scene do nothing. */

/* paths of an update diff, flattened ("system.attributes.strength" -> a leaf); operators like "-=key" count as the key they delete */
export function changedPaths(changes, prefix = "", depth = 0) {
  const out = [];
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return prefix ? [prefix] : [];
  for (const [k0, v] of Object.entries(changes)) {
    const k = String(k0).replace(/^(-=|==)/, "");
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v) && depth < 5 && Object.keys(v).length) out.push(...changedPaths(v, p, depth + 1));
    else out.push(p);
  }
  return out;
}
const under = (path, roots) => roots.some((r) => path === r || path.startsWith(`${r}.`));
const touches = (changes, { only = null, ignore = [], keep = [] } = {}) => {
  const paths = changedPaths(changes).filter((p) => p !== "_id" && !under(p, ["_stats"]));
  if (only) return paths.some((p) => under(p, only));
  return paths.some((p) => under(p, keep) || !under(p, ignore));
};

export const FIELDS = {
  token: ["x", "y", "elevation", "disposition", "hidden", "name", "width", "height", "actorId", "actorLink", "delta", "texture", "regions", "_regions"],   // _regions: the token entered / left a region (a zone:<name> region reshaped)
  scene: ["name", "grid", "width", "height"],
  combat: ["round", "turn", "started", "active", "scene", "turns"],
  combatant: ["initiative", "defeated", "tokenId", "actorId"],
  region: ["name"],
  /* an actor: everything except these (text, permissions, bookkeeping) */
  actorIgnore: ["ownership", "folder", "sort", "flags", "prototypeToken", "system.biography", "system.notes", "system.description", "system.details.biography", "img"],
  effectIgnore: ["flags", "duration", "origin", "description", "img", "tint", "sort"],
  itemIgnore: ["ownership", "folder", "sort", "flags", "system.description", "img"],
  /* flags the engine adapter DOES read (engine/adapter.mjs): this module's own overrides (major, book, side, hazard...) and the challenge time unit that
     invincible-plus-ultra writes (flags["invincible-plus-ultra"].timeUnit); a change there counts although "flags" is ignored */
  flagKeep: ["flags.invincible-balancer", "flags.invincible-plus-ultra.timeUnit"],
  /* a challenge's CR, time limit, objectives and book match are read from its subtitle, biography, item descriptions and prototype token name
     (adapter.challengeFromActor), so for a challenge actor those text fields are inputs, not cosmetics */
  challengeText: ["system.biography", "system.description", "system.details.biography", "prototypeToken"]
};
const isChallenge = (actor) => { try { return actor?.type === "challenge"; } catch { return false; } };
const actorChange = (actor, ch) => touches(ch, { ignore: FIELDS.actorIgnore, keep: isChallenge(actor) ? [...FIELDS.flagKeep, ...FIELDS.challengeText] : FIELDS.flagKeep });
const itemChange = (actor, ch) => touches(ch, { ignore: FIELDS.itemIgnore, keep: isChallenge(actor) ? FIELDS.challengeText : [] });

/* getScene() -> the viewed scene (or null). Returns { names: [hook names], test(name, ...hookArgs) -> boolean } */
export function makeRelevance(getScene) {
  const sceneOf = () => { try { return getScene?.() ?? null; } catch { return null; } };
  const toList = (c) => (!c ? [] : Array.isArray(c) ? c : Array.isArray(c.contents) ? c.contents : [...c]);
  const sceneActorIds = (scene) => {
    const ids = new Set();
    for (const td of toList(scene?.tokens)) { if (td?.actorId) ids.add(td.actorId); try { if (td?.actor?.id) ids.add(td.actor.id); } catch { /* none */ } }
    return ids;
  };
  const onScene = (td, scene) => !!scene && !!td && (td.parent?.id ?? td.parent) === scene.id;
  /* an actor document (world actor or the synthetic actor of an unlinked token) that stands on the viewed scene */
  const actorOnScene = (actor, scene) => {
    if (!actor || !scene) return false;
    try { if (actor.isToken || actor.token) return (actor.token?.parent?.id ?? actor.parent?.parent?.id) === scene.id; } catch { /* fall through */ }
    return sceneActorIds(scene).has(actor.id);
  };
  const actorOf = (doc) => { const p = doc?.parent; return !p ? null : p.documentName === "Item" ? p.parent ?? null : p; };   // an effect lives on an actor or on one of its items
  const combatApplies = (combat, scene) => !!scene && !!combat && (!combat.scene || (combat.scene.id ?? combat.scene) === scene.id);
  const regionOnScene = (r, scene) => !!scene && !!r && (r.parent?.id ?? r.parent) === scene.id;

  const rules = {
    createToken: (td) => onScene(td, sceneOf()),
    deleteToken: (td) => onScene(td, sceneOf()),
    updateToken: (td, ch) => onScene(td, sceneOf()) && (touches(ch, { only: FIELDS.token.filter((f) => f !== "delta") }) || (!!ch?.delta && actorChange(td?.actor, ch.delta))),   // delta = the unlinked actor's changes
    updateActor: (a, ch) => actorOnScene(a, sceneOf()) && actorChange(a, ch),
    deleteActor: (a) => actorOnScene(a, sceneOf()),
    createActiveEffect: (e) => actorOnScene(actorOf(e), sceneOf()),
    deleteActiveEffect: (e) => actorOnScene(actorOf(e), sceneOf()),
    updateActiveEffect: (e, ch) => actorOnScene(actorOf(e), sceneOf()) && touches(ch, { ignore: FIELDS.effectIgnore }),
    createItem: (i) => actorOnScene(i?.parent, sceneOf()),
    deleteItem: (i) => actorOnScene(i?.parent, sceneOf()),
    updateItem: (i, ch) => actorOnScene(i?.parent, sceneOf()) && itemChange(i?.parent, ch),
    updateScene: (s, ch) => !!sceneOf() && s?.id === sceneOf().id && touches(ch, { only: FIELDS.scene }),
    createRegion: (r) => regionOnScene(r, sceneOf()), deleteRegion: (r) => regionOnScene(r, sceneOf()),
    updateRegion: (r, ch) => regionOnScene(r, sceneOf()) && touches(ch, { only: FIELDS.region }),
    createCombat: (c) => combatApplies(c, sceneOf()), deleteCombat: (c) => combatApplies(c, sceneOf()),
    updateCombat: (c, ch) => combatApplies(c, sceneOf()) && touches(ch, { only: FIELDS.combat }),
    createCombatant: (c) => combatApplies(c?.parent, sceneOf()), deleteCombatant: (c) => combatApplies(c?.parent, sceneOf()),
    updateCombatant: (c, ch) => combatApplies(c?.parent, sceneOf()) && touches(ch, { only: FIELDS.combatant }),
    canvasReady: () => true,   // the viewed scene changed
    /* the canvas is torn down: a switch (canvasReady follows) but also the viewed scene deleted or deactivated, where Foundry draws a BLANK canvas and
       canvasReady never fires; without this the window kept that scene's tokens and result as current */
    canvasTearDown: () => true
  };
  return { names: Object.keys(rules), test: (name, ...args) => { try { return !!rules[name]?.(...args); } catch { return false; } } };
}
