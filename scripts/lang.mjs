/* Localisation helper. Strings live in lang/en.json and lang/pl.json (declared in module.json, so game.i18n has them after a server restart).
   As a safety net t() falls back to the JSON files fetched at setup, then to English, then to the key, so a stale language list never shows raw keys. */
export const MODULE_ID = "invincible-balancer";
const fb = { en: {}, cur: {} };

const fmt = (s, data) => (data ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in data ? String(data[k]) : m)) : String(s));

export async function loadLang() {
  const base = `modules/${MODULE_ID}/lang/`;
  const get = async (l) => { try { const r = await fetch(`${base}${l}.json`); return r.ok ? await r.json() : {}; } catch { return {}; } };
  fb.en = await get("en");
  let lang = "en";
  try { lang = game.i18n.lang ?? "en"; } catch { /* keep en */ }
  fb.cur = lang === "en" ? fb.en : await get(lang);
}

export function setTables(en, cur = en) { fb.en = en; fb.cur = cur; }   // tests

export function t(key, data) {
  try {
    if (game.i18n.has(key)) return data ? game.i18n.format(key, data) : game.i18n.localize(key);
  } catch { /* no game (tests) */ }
  return fmt(fb.cur[key] ?? fb.en[key] ?? key, data);
}

/* plural-aware: keys "<key>.one" / ".few" / ".many" / ".other" (CLDR categories of the client language, "other" as the fallback); {n} is filled in */
export function tn(key, n, data = {}) {
  let lang = "en"; try { lang = game.i18n.lang ?? "en"; } catch { /* tests */ }
  let cat = "other"; try { cat = new Intl.PluralRules(lang).select(n); } catch { /* keep other */ }
  const has = (k) => { try { if (game.i18n.has(k)) return true; } catch { /* tests */ } return k in fb.cur || k in fb.en; };
  return t(has(`${key}.${cat}`) ? `${key}.${cat}` : `${key}.other`, { n, ...data });
}
