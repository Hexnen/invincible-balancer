// The Polish interface speaks the vocabulary of the Invincible glossary (invincible-plus-ultra: dev/glossary-pl.md):   node dev/glossary.test.mjs
// 1) no Polish string (lang/pl.json, the `pl:` texts of engine/advisor.mjs and engine/report.mjs) uses a variant the glossary rejected.
//    dev/glossary-banned.mjs is a verbatim COPY of invincible-plus-ultra/scripts/i18n/glossary-banned.mjs: change that file first, copy it here;
// 2) the game terms are pinned, in the tables and in the advice the engine writes;
// 3) pl.json and en.json have the same keys and placeholders.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (p) => import(pathToFileURL(path.join(root, p)).href);
const { BANNED, bannedIn } = await load("dev/glossary-banned.mjs");
let n = 0, failed = 0;
const ok = (c, m) => { n++; if (!c) { failed++; console.error(`FAIL ${m}`); } };
const PL = JSON.parse(fs.readFileSync(path.join(root, "lang/pl.json"), "utf8")), EN = JSON.parse(fs.readFileSync(path.join(root, "lang/en.json"), "utf8"));
const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
const EXTRA = [
  [/(?<!\p{L})token/iu, "żeton"], [/(?<!\p{L})(BN|GM|PT|CR)(?!\p{L})/u, "NPC / MG / SW"], [/pachoł/iu, "sługus"], [/dyspozycj/iu, "nastawienie (as the core calls a token's disposition)"],
  [/Poziom\p{L}* Trudności/iu, "stopień wyzwania (SW)"], [/wyłączeni\p{L}* z walki/iu, "złamanie"], [/inicjatyw\p{L}* \p{L}* ?nie rzucon/iu, "karty inicjatywy nie dobrane"],
  [/(?<=[a-ząćęłńóśźż,;:] )(Twój|Twoj|Twoi|Ciebie)/u, "twój / ciebie in lower case"]
];
const test = (where, text) => {
  for (const h of bannedIn(text, where)) ok(false, `${where}: "${h.hit}" (${h.id}) -> ${h.use}   in: ${text.slice(0, 140)}`);
  const t = text.replace(/\$\{[^}]*\}/g, " ").replace(/\{\w+\}/g, " ");
  for (const [re, use] of EXTRA) ok(!re.test(t), `${where}: "${re.exec(t)?.[0]}" -> ${use}   in: ${text.slice(0, 140)}`);
};

ok(BANNED.length > 20, "the banned list is loaded");
for (const [k, v] of Object.entries(PL)) {
  test(k, v);
  const twin = EN[k] ?? EN[k.replace(/\.(one|few|many)$/, ".other")];          // Polish has more plural forms than English
  ok(twin !== undefined && ph(v) === ph(twin), `${k}: missing in en.json or other placeholders`);
}
for (const k of Object.keys(EN)) ok(k in PL, `${k}: no Polish text`);
let inline = 0;
for (const f of ["engine/advisor.mjs", "engine/report.mjs"]) {
  const src = fs.readFileSync(path.join(root, f), "utf8");
  for (const m of src.matchAll(/(?<![\w.$])pl\s*[:=]\s*(`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*")/g)) { inline++; test(`${f}:${src.slice(0, m.index).split("\n").length}`, m[1].slice(1, -1)); }
  for (const m of src.matchAll(/"[^"\n]*[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ][^"\n]*"/g)) { inline++; test(`${f}:${src.slice(0, m.index).split("\n").length}`, m[0].slice(1, -1)); }
}
ok(inline > 30, `the engine's Polish texts are found (${inline})`);

ok(PL["IB.Card.resolve"] === "Determinacja" && PL["IB.Card.health"] === "Zdrowie", "Health / Resolve = Zdrowie / Determinacja");
ok(PL["IB.Kind.npc"] === "NPC" && PL["IB.Kind.minions"] === "Sługusy" && PL["IB.Kind.challenge"] === "Wyzwanie", "the kinds are the system's type names");
ok(PL["IB.Challenges.cr"] === "SW" && PL["IB.Challenges.time"] === "LC", "CR / TL = SW / LC");
ok(PL["IB.Live.injury"] === "Rana krytyczna" && /złamania/.test(PL["IB.Card.risk"]), "critical injury, broken");
ok(PL["IB.Live.fullSpent"].startsWith("Pełna akcja") && PL["IB.Live.quickSpent"].startsWith("Szybka akcja") && PL["IB.Live.interrupt"] === "Akcja przerywająca", "the actions");

const { describe } = await load("engine/advisor.mjs");
const src = fs.readFileSync(path.join(root, "engine/advisor.mjs"), "utf8");
ok(/fighting: "Walka", agility: "Zwinność", strength: "Siła", reason: "Rozum", intuition: "Intuicja", presence: "Prezencja"/.test(src), "the advisor names the attributes as the glossary does");
ok(/basic: "Podstawowy", major: "Większy", massive: "Potężny", monstrous: "Monstrualny"/.test(src), "and the power levels");
ok(typeof describe === "function", "describe is exported");

if (failed) { console.error(`FAIL glossary: ${failed} of ${n} checks failed`); process.exit(1); }
console.log(`OK ${n} checks (glossary)`);
