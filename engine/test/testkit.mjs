/* shared helpers for the combat tests (not a test itself) */
import { createState } from "../combat.mjs";
import { makeMap } from "../zones.mjs";
import { makePolicy } from "../tactics.mjs";

let fail = 0, count = 0;
export const ok = (c, m) => { count++; if (!c) { fail++; console.log("FAIL", m); } else console.log("ok  ", m); };
export const eq = (a, b, m) => ok(a === b, `${m}: ${a} === ${b}`);
export const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m}: ${a.toFixed(4)} ~ ${b.toFixed(4)}`);
export const done = (name) => { console.log(`${name}: ${count - fail}/${count} passed${fail ? `, ${fail} FAILED` : ""}`); process.exit(fail ? 1 : 0); };

/* scripted dice: faces are consumed in order, then a constant 3 */
export const face = (f) => (f - 1 + 0.5) / 6;
export const script = (...faces) => { let i = 0; return () => (i < faces.length ? face(faces[i++]) : face(3)); };

export const mk = (id, side, zone, o = {}) => ({
  id, name: id, side, kind: o.kind ?? "hero",
  attrs: { fighting: 3, agility: 3, strength: 4, reason: 3, intuition: 3, presence: 3, ...o.attrs },
  health: { value: o.hp ?? 20, max: o.hp ?? 20 }, resolve: { value: o.res ?? 6, max: o.res ?? 6 },
  zone, gear: o.gear ?? [], powers: o.powers ?? [], talents: o.talents ?? [], drawbacks: o.drawbacks ?? [], armor: o.armor ?? 0, huge: !!o.huge, speed: o.speed ?? 1,
  minions: o.minions ?? null, flags: o.flags ?? {}, alt: 0,
});

/* line A-B-C-D, wall (Armor 3) between C and D, street terrain everywhere */
export const mkMap = () => makeMap(["A", "B", "C", "D"].map((id) => ({ id, terrain: "street" })),
  [{ a: "A", b: "B" }, { a: "B", b: "C" }, { a: "C", b: "D", open: false, armor: 3 }]);

/* a policy that never pushes, never interrupts and picks no stunts unless overridden */
export const pol = (o = {}) => Object.assign(makePolicy(), { shouldPush: () => false, interrupt: () => null, stunts: () => [] }, o);

export function mkState(cs, o = {}) {
  const st = createState({ map: o.map ?? mkMap(), combatants: cs, seed: o.seed ?? 1, options: { strict: true, ...(o.options ?? {}) }, policy: o.policy ?? pol(), challenge: o.challenge ?? null });
  if (o.dice) st.rng = script(...o.dice);
  return st;
}
