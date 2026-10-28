/* Registers every effect model (one file per area, see engine/CONTRACT.md) and the status models the engine runs per status id. */
import { reg, coverage } from "./registry.mjs";
import attackDefense, { statusModels } from "./attack-defense.mjs";
import control from "./control.mjs";
import modification from "./modification-movement-sensory.mjs";
import talents from "./talents-drawbacks-gear.mjs";
import { registerStatusModels } from "../combat.mjs";

let done = false;
export function registerAll() {
  if (done) return coverage();
  done = true;
  for (const f of [attackDefense, control, modification, talents]) f(reg);
  registerStatusModels(statusModels);
  return coverage();
}
export { coverage };
