/* the plain-text report of the balancer window (Copy report button, app.reportText()). Split out of app.mjs verbatim; the app passes itself as `app`. */
import { t } from "./lang.mjs";

/* plain-text summary of what the window shows, in the current language */
export async function reportText(app) {
  const c = await app._prepareContext({});
  const L = [];
  L.push(`${t("IB.Title")} - ${c.scene.label}`);
  if (c.fight) L.push(`${t("IB.Fight.title")} ${c.fight}`);
  L.push(c.h.label);
  if (c.h.has) {
    L.push(`${t("IB.Stat.win")}: ${c.h.win} | ${t("IB.Stat.rounds")}: ${c.h.rounds} | ${t("IB.Stat.lostFriendly")}: ${c.h.lostF} | ${t("IB.Stat.lostEnemy")}: ${c.h.lostE}`);
    L.push(`${c.h.source}${c.h.verdict ? ` - ${c.h.verdict}` : ""}`);
  }
  for (const col of c.columns) {
    L.push("", `${col.title} (${col.cards.length})`);
    for (const k of col.cards) {
      const extra = [...k.chips.map((x) => x.text), ...(k.hasResult ? [k.contribText, k.riskText].filter(Boolean) : []), ...(k.roleLabel ? [k.roleLabel] : [])];
      L.push(`- ${k.name} [${k.kindLabel}, ${k.zoneText}] ${t("IB.Card.health")} ${k.hp}, ${t("IB.Card.resolve")} ${k.res}${extra.length ? ` | ${extra.join(", ")}` : ""}`);
    }
  }
  if (c.challenges.length) {
    L.push("", t("IB.Challenges.Title"));
    for (const ch of c.challenges) L.push(`- ${ch.name}: ${t("IB.Challenges.cr")} ${ch.cr}, ${t("IB.Challenges.time")} ${ch.time}${ch.badges.length ? ` | ${ch.badges.map((b) => b.text).join(", ")}` : ""}${ch.odds ? ` | ${t("IB.Challenges.odds")} ${ch.odds}` : ""}`);
  }
  if (c.outcomes.length) L.push(c.outcomes.map((o) => `${o.label} ${o.pct}%`).join(", "));
  if (c.effectNote) L.push(c.effectNote);
  L.push("", t("IB.Advice.Title"));
  if (c.advice.length) {
    c.advice.forEach((a, i) => L.push(`${i + 1}. ${a.text}${a.reason ? ` (${a.reason})` : ""}${a.winAfterText ? ` - ${a.winAfterText}` : ""}`));
    if (c.advicePartial) L.push(c.partialText);
  } else L.push(c.adviceEmpty);
  if (c.stale) L.push("", t("IB.Stale"));
  return L.join("\n");
}
