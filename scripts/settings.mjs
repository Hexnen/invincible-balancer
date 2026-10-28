/* Settings: one descriptor list drives both game.settings.register (init) and the settings panel inside the app.
   All are CLIENT settings (what the GM wants to see on this machine); nothing here changes the world. */
import { MODULE_ID, t } from "./lang.mjs";

export const DIFFICULTY_BANDS = {   // target band of the FRIENDLY win chance for a crisis (fraction)
  easy: [0.85, 0.97], standard: [0.65, 0.85], hard: [0.45, 0.65], deadly: [0.2, 0.45]
};

export const SPEC = [
  { key: "runs", kind: "number", def: 2000, min: 200, max: 50000, step: 100 },
  { key: "zoneSource", kind: "select", def: "auto", choices: ["auto", "grid"] },
  { key: "zoneRadius", kind: "number", def: 3, min: 1, max: 30, step: 1 },
  { key: "tactics", kind: "select", def: "balanced", choices: ["balanced", "aggressive", "cautious"] },
  { key: "minions", kind: "select", def: "book", choices: ["book", "system"] },
  { key: "neutral", kind: "select", def: "ignore", choices: ["ignore", "friendly", "enemy"] },
  { key: "includeHidden", kind: "bool", def: true },
  { key: "readActions", kind: "bool", def: true },
  { key: "difficulty", kind: "select", def: "standard", choices: ["easy", "standard", "hard", "deadly"] },
  { key: "autoReevaluate", kind: "bool", def: false },
  { key: "autoAdvice", kind: "bool", def: false },
  { key: "adviceBudgetMs", kind: "number", def: 6000, min: 2000, max: 60000, step: 1000 }
];
const byKey = Object.fromEntries(SPEC.map((s) => [s.key, s]));

export function register(onChange = () => {}) {
  for (const s of SPEC) {
    const base = {
      name: `IB.Settings.${s.key}.Name`, hint: `IB.Settings.${s.key}.Hint`, scope: "client", config: true, default: s.def, onChange: () => onChange(s.key)
    };
    if (s.kind === "bool") game.settings.register(MODULE_ID, s.key, { ...base, type: Boolean });
    else if (s.kind === "number") game.settings.register(MODULE_ID, s.key, { ...base, type: Number, range: { min: s.min, max: s.max, step: s.step } });
    else game.settings.register(MODULE_ID, s.key, { ...base, type: String, choices: Object.fromEntries(s.choices.map((c) => [c, t(`IB.Settings.${s.key}.${c}`)])) });
  }
}

export function clean(key, v) {
  const s = byKey[key];
  if (!s) return v;
  if (s.kind === "bool") return v === true || v === "true" || v === "on";
  if (s.kind === "number") { const n = Number(v); return Number.isFinite(n) ? Math.min(s.max, Math.max(s.min, Math.round(n))) : s.def; }
  return s.choices.includes(v) ? v : s.def;
}
export function get(key) {
  try { return clean(key, game.settings.get(MODULE_ID, key)); } catch { return byKey[key]?.def; }
}
export async function set(key, v) { return game.settings.set(MODULE_ID, key, clean(key, v)); }
export const all = () => Object.fromEntries(SPEC.map((s) => [s.key, get(s.key)]));

/* the field list for the in-app panel */
export function fields(values = all()) {
  return SPEC.map((s) => ({
    key: s.key, label: t(`IB.Settings.${s.key}.Name`), hint: t(`IB.Settings.${s.key}.Hint`), value: values[s.key],
    isNumber: s.kind === "number", isSelect: s.kind === "select", isBool: s.kind === "bool", min: s.min, max: s.max, step: s.step,
    options: s.kind === "select" ? s.choices.map((c) => ({ value: c, label: t(`IB.Settings.${s.key}.${c}`), selected: c === values[s.key] })) : []
  }));
}

export const band = (difficulty) => DIFFICULTY_BANDS[difficulty] ?? DIFFICULTY_BANDS.standard;
