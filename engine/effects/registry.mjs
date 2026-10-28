/* Effect model registry (see engine/CONTRACT.md). Models are keyed by kind + exact catalog name. */
const KINDS = ["power", "talent", "drawback", "boost", "limit", "gear"];
const store = Object.fromEntries(KINDS.map((k) => [k, new Map()]));

const add = (kind) => (name, model) => {
  if (store[kind].has(name)) throw new Error(`effect model registered twice: ${kind}:${name}`);
  store[kind].set(name, { name, kind, notes: "", modelled: "full", ignored: [], ...model });
};

export const registerPower = add("power");
export const registerTalent = add("talent");
export const registerDrawback = add("drawback");
export const registerBoost = add("boost");
export const registerLimit = add("limit");
export const registerGear = add("gear");

export const reg = { registerPower, registerTalent, registerDrawback, registerBoost, registerLimit, registerGear };

export const getModel = (kind, name) => store[kind]?.get(name) ?? null;

/* every registered name: { kind: [names] } */
export const coverage = () => Object.fromEntries(KINDS.map((k) => [k, [...store[k].keys()]]));
