/* Invincible - Encounter Balancer: entry point. Registers settings, the scene control button (GM only), the Handlebars helper and the public API.
   The window (app.mjs) and the engine bridge are imported lazily so a problem there can never stop Foundry from loading the module. */
import { MODULE_ID, t, loadLang } from "./lang.mjs";
import * as Settings from "./settings.mjs";

let appModule = null;
const loadApp = async () => (appModule ??= await import("./app.mjs"));

/* The window is a singleton, and the instance is stored SYNCHRONOUSLY (right after the lazy import resolves, before any render), so two concurrent open() / toggle()
   calls (macros, api.evaluate() twice) share one instance instead of each creating an application with the same id. pendingOpen also lets close() / toggle() see
   an open() that has not finished yet. */
let pendingOpen = null;
const isGM = () => !!game.user?.isGM;
const gmOnly = () => { ui.notifications.warn(t("IB.GmOnly")); return null; };
function open() {
  if (!isGM()) return Promise.resolve(gmOnly());
  return (pendingOpen ??= (async () => {
    const { EncounterBalancerApp } = await loadApp();
    const app = (EncounterBalancerApp.instance ??= new EncounterBalancerApp());
    try { await app.render({ force: true }); }
    catch (e) { if (!app.rendered && EncounterBalancerApp.instance === app) EncounterBalancerApp.instance = null; throw e; }
    app.bringToFront?.();
    return app;
  })().finally(() => { pendingOpen = null; }));
}
async function close() {
  if (pendingOpen) { try { await pendingOpen; } catch { /* a failed open leaves nothing to close */ } }
  const inst = appModule?.EncounterBalancerApp?.instance;
  if (inst) await inst.close();
}
async function toggle() {
  if (!isGM()) return gmOnly();
  if (pendingOpen || appModule?.EncounterBalancerApp?.instance) return close();
  return open();
}

Hooks.once("init", () => {
  Settings.register((key) => appModule?.EncounterBalancerApp?.instance?.settingChanged(key));
  Handlebars.registerHelper("ibt", function (key, options) {
    const hash = options?.hash && Object.keys(options.hash).length ? options.hash : undefined;
    return t(String(key), hash);
  });
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = {
    open, close, toggle,
    /** the window instance (or null) */
    get app() { return appModule?.EncounterBalancerApp?.instance ?? null; },
    /** scan the viewed scene without opening the window */
    async scan() { if (!isGM()) return gmOnly(); const { scanScene } = await import("./scene-scan.mjs"); return scanScene(canvas.scene, Settings.all()); },
    /** run the whole evaluation in the open window (opens it first) */
    async evaluate() { const app = await open(); return app?.evaluate(); },
    /** what the engine bridge can and cannot do right now */
    async status() { if (!isGM()) return gmOnly(); return (await import("./engine-bridge.mjs")).status(); }
  };
});

Hooks.once("setup", () => { loadLang(); });

Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM) return;
  const group = controls.tokens;
  if (!group?.tools) return;
  group.tools.invincibleBalancer = {
    name: "invincibleBalancer",
    title: "IB.Control.Title",
    icon: "fa-solid fa-scale-balanced",
    order: Object.keys(group.tools).length,
    button: true,
    visible: game.user.isGM,
    onChange: () => { toggle()?.catch?.((e) => { console.error(`${MODULE_ID} | open failed`, e); ui.notifications?.error(t("IB.Error.open", { msg: String(e?.message ?? e) })); }); }
  };
});

/* cleanup: the window removes its own hooks in _onClose; nothing else is global */
