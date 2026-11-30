/* EncounterBalancerApp: the window. State machine: idle -> scan -> fast -> sim -> (advice) -> done. The scan is cheap and engine independent, so the
   cards show the moment the window opens; Evaluate adds the numbers (fast model + simulation); the advisor runs on demand (Advise button, "Keep searching") or
   after Evaluate when the setting autoAdvice is on. Long work never blocks: the Monte Carlo runs in ~40 ms slices (engine-bridge), the advisor in a Web Worker,
   and only the stage strip / progress / headline / advice-live line are patched in place while it runs (a full render per slice would steal keyboard focus from
   the Stop button and make the layout jump). One render happens when the run ends. */
import { MODULE_ID, t, tn } from "./lang.mjs";
import * as Settings from "./settings.mjs";
import * as Bridge from "./engine-bridge.mjs";
import { scanScene, scanProblem, fighters, challengesOf } from "./scene-scan.mjs";
import { normalize, normalizeAdvice, headline, dec } from "./results.mjs";
import { makeRelevance } from "./relevance.mjs";
import { latestOnly, scope } from "./scope.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const SCAN_KEYS = new Set(["zoneSource", "zoneRadius", "neutral", "includeHidden", "readActions", "minions"]);
const QUIET_KEYS = new Set(["adviceBudgetMs", "autoAdvice", "autoReevaluate", "runs"]);   // these never change the scene reading or the simulated fight (the next evaluation / advice run picks them up)
const BAND_KEYS = new Set(["difficulty"]);   // only the target band: the headline and the next advice run read it fresh, the simulated fight is unchanged (re-render, not stale)
const STAGES = ["scan", "fast", "sim", "advice"];
const MAX_BUDGET = 60000;
/* scale guard: more tokens than this, or a simulation estimated above SCALE_WARN_MS, asks before running; no run may be estimated above HARD_CAP_MS;
   "sample fewer" aims at SAMPLE_MS */
export const SCALE = { warnTokens: 40, warnMs: 45000, hardCapMs: 300000, sampleMs: 20000, minSample: 3 };
const viewedScene = () => globalThis.canvas?.scene ?? globalThis.game?.scenes?.viewed ?? null;
const camel = (k) => String(k).replace(/[-_](\w)/g, (m, c) => c.toUpperCase());
const pct = (x) => Math.round(Math.max(0, Math.min(1, x)) * 100);
const sec = (ms) => dec((ms / 1000).toFixed(ms < 10000 ? 1 : 0));
const words = (id) => String(id).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim();
const nowMs = () => (globalThis.performance?.now ? performance.now() : Date.now());

export class EncounterBalancerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "invincible-balancer",
    classes: ["ib-app"],
    tag: "div",
    window: { title: "IB.Title", icon: "fa-solid fa-scale-balanced", resizable: true },
    position: { width: 800, height: 720 },
    actions: {
      evaluate: EncounterBalancerApp.#onEvaluate,
      advise: EncounterBalancerApp.#onAdvise,
      keepSearching: EncounterBalancerApp.#onKeepSearching,
      cancel: EncounterBalancerApp.#onCancel,
      rescan: EncounterBalancerApp.#onRescan,
      copyReport: EncounterBalancerApp.#onCopyReport
    }
  };

  static PARTS = { main: { template: `modules/${MODULE_ID}/templates/balancer.hbs`, scrollable: [""] } };

  /* the one open window (null when closed) */
  static instance = null;

  #scan = null; #status = null; #result = null; #partial = false; #advice = null; #adviceError = null; #stale = false; #heldStale = false;
  #phase = "idle"; #latest = latestOnly(); #cancelled = false; #error = null; #warnings = []; #chDefs = new Map();
  #prog = { pct: 0, text: "" }; #stages = {}; #stageT = {};
  #advT0 = 0; #advLast = null; #adviceState = "idle"; #advicePartial = false; #adviceBudget = 0; #adviceElapsed = 0; #adviceLive = ""; #adviceFound = [];
  #hooks = scope(); #relevance = null; #focusSetting = null; #runsTarget = 0; #sizeNote = ""; #adviceFiltered = 0; #scaleDlg = null; #adviceBase = null; #resultScene = null; #dirty = false; #timer = 0; #settingsOpen = false; #announce = ""; #copyNote = ""; #lastAction = "evaluate"; #focusKey = null; #draft = null;

  static async #onEvaluate() { return this.evaluate(); }
  static async #onAdvise() { return this.advise(); }
  static async #onKeepSearching() { return this.advise({ budgetMs: Math.min(MAX_BUDGET, Math.max(this.#adviceBudget * 2, Settings.get("adviceBudgetMs") * 2)) }); }
  static async #onCancel() { return this.stop(); }
  static async #onRescan() { Bridge.reset(); await this.#rescan(); this.#stale = !!this.#result; return this.render(); }
  static async #onCopyReport() { return this.copyReport(); }

  get busy() { return ["scan", "fast", "sim", "advice"].includes(this.#phase); }

  /* Stop works in every phase: the flag is polled by the scan wait, the Monte Carlo slices and the advisor poll (150 ms); the fast model is one
     synchronous call of a few ms, so the run ends right after it. */
  /* the scale question of a run that is over (stopped, superseded by a new run, window closed) must not stay on screen */
  #closeScaleDlg() {
    const dlg = this.#scaleDlg; this.#scaleDlg = null;
    try { dlg?.close?.(); } catch { /* already closed */ }
  }
  stop() {
    if (!this.busy) return;
    this.#cancelled = true;
    this.#closeScaleDlg();
    this.#setProg(this.#prog.pct, t("IB.Progress.stopping"));
  }

  /* ---------------- lifecycle ---------------- */
  async _preFirstRender(context, options) {
    await super._preFirstRender?.(context, options);
    EncounterBalancerApp.instance = this;
    if (!this.#scan || !this.#status) await this.#rescan();   // _prepareContext (which runs first) has already read the scene
  }
  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#relevance = makeRelevance(viewedScene);
    for (const name of this.#relevance.names) this.#hooks.on(name, (...a) => { if (this.#relevance.test(name, ...a)) this.#onChange(); });
  }
  async _onClose(options) {
    this.#latest.begin(); this.#cancelled = true; clearTimeout(this.#timer); this.#closeScaleDlg();
    /* the run in progress is abandoned (its id is stale, so it never reaches #finish): leave the instance idle, because ApplicationV2 can render this same
       instance again (api.open() during the close animation queues a render behind the close), and a phase stuck on "sim" would keep Stop shown and Evaluate hidden forever */
    if (this.busy) {
      this.#phase = "done";
      for (const k of STAGES) { if (this.#stages[k] === "active") this.#stages[k] = "stopped"; else if (this.#stages[k] === "pending") this.#stages[k] = "skipped"; }
      if (this.#adviceState === "running") { this.#adviceState = "stopped"; this.#adviceLive = ""; }
      this.#prog = { pct: this.#prog.pct ?? 0, text: t("IB.Progress.stopped") };
    }
    this.#hooks.dispose();
    if (EncounterBalancerApp.instance === this) EncounterBalancerApp.instance = null;
    return super._onClose?.(options);
  }

  /* ---------------- scene changes ---------------- */
  #onChange() {   // any token / actor / effect change on the scene: debounce, then rescan (or re-evaluate)
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#sceneChanged(), 700);
  }
  async #sceneChanged() {
    if (!this.rendered) return;
    /* the result on screen no longer matches the scene: if this re-evaluation is stopped before it replaces that result, it must show as stale */
    if (Settings.get("autoReevaluate")) { if (this.#result) this.#stale = true; return this.evaluate(); }
    if (this.busy) { this.#dirty = true; return; }   // changed during a run: flag it when the run ends
    await this.#rescan();
    if (!this.rendered) return;
    if (this.busy) return;   // a run started while the scene was read: it read the scene after this change, so its result is not stale
    if (this.#result) this.#stale = true;
    this.render();
  }
  /* a setting changed (world settings screen or the panel here) */
  settingChanged(key) {
    if (!this.rendered || QUIET_KEYS.has(key)) return;
    if (BAND_KEYS.has(key)) return this.busy ? undefined : this.render();   // during a run: the run's own final render reads the new band
    if (this.busy) { this.#dirty = true; return; }
    this.#rescan(SCAN_KEYS.has(key)).then(() => {
      if (!this.rendered) return;
      if (this.busy) return;   // a run started meanwhile: it already uses the new setting
      if (this.#result) this.#stale = true;
      return this.render();
    }).catch((e) => console.error(`${MODULE_ID} | setting change`, e));
  }

  /* ---------------- scan ---------------- */
  async #rescan(read = true) {
    if (!read && this.#scan) return;
    const S = Settings.all();
    try { this.#scan = scanScene(canvas?.scene ?? game.scenes?.viewed, S); }
    catch (e) { console.error(`${MODULE_ID} | scan failed`, e); this.#scan = { items: [], zones: [], borders: [], ignored: [], zoneSource: "grid", sceneName: "", combat: null }; this.#error = t("IB.Error.scan", { msg: String(e?.message ?? e) }); }
    try { this.#status = await Bridge.status(); } catch (e) { this.#status = { missing: [{ name: "engine", what: "", detail: String(e?.message ?? e) }], canFast: false, canSim: false, canAdvise: false }; }
    try {
      const defs = this.#status.canConvert ? await Bridge.challengeDefs(this.#scan.items) : [];
      this.#chDefs = new Map(defs.map((d) => [d.id, d]));
    } catch { this.#chDefs = new Map(); }
  }

  /* ---------------- stages and progress (patched in place, no render) ---------------- */
  #resetStages() { this.#stages = {}; this.#stageT = {}; for (const k of STAGES) this.#stage(k, "pending"); }
  #stage(name, state) {
    const prev = this.#stages[name];
    if (state === "active") this.#stageT[name] = { t0: nowMs() };
    else if (prev === "active" && this.#stageT[name]) this.#stageT[name].ms = nowMs() - this.#stageT[name].t0;
    this.#stages[name] = state;
    const li = this.element?.querySelector?.(`[data-stage="${name}"]`);
    if (li) {
      li.dataset.state = state;
      if (state === "active") li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
      const st = li.querySelector("[data-ib=stageState]"); if (st) st.textContent = this.#stageStateText(name);
    }
  }
  #stageStateText(name) {
    const s = this.#stages[name] ?? "pending", ms = this.#stageT[name]?.ms;
    const base = t(`IB.Stage.state.${s}`);
    return ms != null && s === "done" ? `${base} ${sec(ms)} s` : base;
  }
  #setProg(p, text) {
    this.#prog = { pct: p, text };
    const el = this.element;
    if (!el) return;
    const pr = el.querySelector('[data-ib="progress"]');
    if (pr) { if (p == null) pr.removeAttribute("value"); else pr.value = p; }
    const tx = el.querySelector('[data-ib="progressText"]'); if (tx && tx.textContent !== text) tx.textContent = text;
  }
  #controls() {
    const busy = this.busy, sim = this.#result?.source === "sim" && !!this.#scan && !this.#stale && this.#resultScene === (this.#scan?.sceneId ?? null), canAdv = !!this.#status?.canAdvise;
    return {
      evaluate: { hidden: busy }, cancel: { hidden: !busy }, advise: { hidden: busy, disabled: !canAdv || !sim },
      rescan: { disabled: busy }, copy: { disabled: !this.#result },
      partial: { hidden: busy }, keep: { hidden: busy || !this.#advicePartial || this.#adviceState !== "done", disabled: this.#adviceBudget >= MAX_BUDGET }
    };
  }
  #syncControls() {
    const el = this.element;
    if (!el) return;
    const had = el.contains(document.activeElement) ? document.activeElement : null;
    const c = this.#controls();
    for (const b of el.querySelectorAll("[data-ctl]")) {
      const s = c[b.dataset.ctl]; if (!s) continue;
      b.hidden = !!s.hidden; b.disabled = !!s.disabled;
    }
    const root = el.querySelector(".ib-root");
    root?.setAttribute("aria-busy", String(this.busy));
    root?.setAttribute("data-phase", this.#phase);
    if (had && (had.hidden || had.closest?.("[hidden]"))) {   // the focused button just went away: keep the keyboard on a sensible control
      const want = this.busy ? "cancel" : this.#lastAction === "advise" ? "advise" : "evaluate";
      const target = el.querySelector(`[data-ctl="${want}"]:not([hidden]):not(:disabled)`) ?? el.querySelector('[data-ctl="evaluate"]:not([hidden])');
      target?.focus();
    }
  }
  /* run start: the Stop button takes the keyboard from the button that was pressed */
  #focusStop() {
    const el = this.element;
    if (el && el.contains(document.activeElement)) el.querySelector('[data-ctl="cancel"]')?.focus();
  }

  /* ---------------- evaluate ---------------- */
  /* opts.advice: true / false overrides the setting autoAdvice (default: the quick path, fast model + simulation only; the Advise button asks for advice on demand) */
  async evaluate({ advice } = {}) {
    const wantAdvice = advice ?? Settings.get("autoAdvice");
    const id = this.#latest.begin();
    this.#closeScaleDlg();   // a scale question still open belongs to the run this one replaces
    /* the result on screen stays until this run replaces it; a run stopped before it produced a result of its own must not clear that result's stale flag
       (an old, stale simulation would otherwise show as current and enable Advise on numbers that no longer match the scene) */
    /* a run that replaces one still in progress inherits what that run was holding: the old result it had not replaced yet keeps its own stale flag */
    const prevStale = this.#stale || (this.busy && this.#heldStale);
    this.#heldStale = prevStale;   // cleared below once this run puts a result of its own on screen
    let fresh = false;   // fresh: a result of THIS evaluation is on screen (an older one must not survive a failure)
    const end = () => { if (!fresh && this.#result && prevStale) this.#stale = true; this.#heldStale = false; return this.#finish(id); };
    clearTimeout(this.#timer);   // a debounced scene change from before this run is covered by its own rescan below
    this.#cancelled = false; this.#dirty = false; this.#error = null; this.#advice = null; this.#adviceError = null; this.#stale = false; this.#warnings = []; this.#sizeNote = ""; this.#adviceFiltered = 0;
    this.#adviceState = "idle"; this.#advicePartial = false; this.#adviceLive = ""; this.#adviceFound = []; this.#announce = ""; this.#copyNote = ""; this.#lastAction = advice === true ? "advise" : "evaluate";
    this.#resetStages();
    this.#phase = "scan"; this.#stage("scan", "active"); this.#setProg(null, t("IB.Progress.scan")); this.#syncControls(); this.#focusStop();
    await this.#rescan();
    const stop = () => !this.#latest.is(id) || this.#cancelled;
    if (!this.#latest.is(id)) return;
    const S = Settings.all(), band = Settings.band(S.difficulty);
    if (stop()) return end();
    this.#stage("scan", "done");
    if (scanProblem(this.#scan)) { this.#result = null; return end(); }
    const st = this.#status;
    if (!st.canFast && !st.canSim) { this.#result = null; return end(); }
    const items = this.#scan.items;
    let runner = null;
    this.#runsTarget = S.runs;
    try {
      let fast = null, sim = null;
      runner = await Bridge.createRunner(this.#scan, items, S, { shouldStop: stop });
      if (!this.#latest.is(id)) { runner.dispose(); return; }
      this.#addWarnings(runner.warnings);
      if (st.canFast) {
        this.#phase = "fast"; this.#stage("fast", "active"); this.#setProg(null, t("IB.Progress.fast")); this.#syncControls();
        let failed = false;
        try {
          const f = await runner.fast();
          if (!this.#latest.is(id)) { runner.dispose(); return; }
          if (f) { fast = normalize(f.raw, "fast"); if (fast) { this.#result = fast; this.#resultScene = this.#scan.sceneId ?? null; fresh = true; this.#heldStale = false; this.#partial = false; this.#patch(band); } }
        } catch (e) { if (!this.#latest.is(id)) { runner.dispose(); return; } failed = true; this.#noteBridgeError(e, "fast"); if (!fresh) this.#clearResult(); }
        if (!this.#latest.is(id)) { runner.dispose(); return; }
        this.#stage("fast", stop() ? "stopped" : failed ? "failed" : "done");
        if (stop()) { runner.dispose(); return end(); }
      } else this.#stage("fast", "skipped");
      if (st.canSim) {
        this.#phase = "sim"; this.#stage("sim", "active"); this.#setProg(0, t("IB.Progress.text", { done: 0, total: S.runs })); this.#syncControls();
        let failed = false;
        try {
          const merged = await runner.sim({
            runs: S.runs,
            onCalibrated: (ms, runs) => this.#scaleGuard(id, ms, runs, items.length),
            onProgress: (done, total, m) => {
              if (!this.#latest.is(id)) return;
              this.#runsTarget = total;
              const live = normalize(m, "sim");
              if (live) { this.#result = live; this.#resultScene = this.#scan.sceneId ?? null; fresh = true; this.#heldStale = false; this.#partial = done < total; }
              this.#setProg((100 * done) / total, this.#cancelled ? t("IB.Progress.stopping") : t("IB.Progress.text", { done, total }));
              this.#patch(band, { done, total });
            }
          });
          if (!this.#latest.is(id)) { runner.dispose(); return; }
          if (merged?.runs) { sim = normalize(merged, "sim"); this.#partial = merged.runs < this.#runsTarget; this.#result = sim; this.#resultScene = this.#scan.sceneId ?? null; fresh = true; this.#heldStale = false; this.#addWarnings(merged.warnings); }
        } catch (e) { if (!this.#latest.is(id)) { runner.dispose(); return; } failed = true; this.#noteBridgeError(e, "sim"); if (!fresh) this.#clearResult(); }
        if (!this.#latest.is(id)) { runner.dispose(); return; }
        this.#stage("sim", stop() ? "stopped" : sim ? "done" : failed ? "failed" : "skipped");
      } else this.#stage("sim", "skipped");
      runner.dispose(); runner = null;
      if (wantAdvice && st.canAdvise && sim && !stop()) await this.#runAdvice(id, { sim, fast, band, S, items });
      else if (!stop()) this.#stage("advice", "skipped");
    } catch (e) {
      runner?.dispose();
      if (!this.#latest.is(id)) return;
      this.#noteBridgeError(e, "evaluate");
      if (!fresh) this.#clearResult();
      for (const k of ["fast", "sim"]) if (this.#stages[k] === "active" || this.#stages[k] === "pending") this.#stage(k, "failed");
    }
    return end();
  }

  #clearResult() { this.#result = null; this.#partial = false; this.#resultScene = null; }
  /* the runner and the sim result carry the SAME conversion warnings (one list per conversion): add each token once, not twice. A multiset union, not a
     name match: two tokens of the same actor ("Goon", "Goon") that fail the same way are two warnings, and must stay two */
  #addWarnings(list) {
    const key = (w) => `${w?.name}\u0000${w?.detail}`, seen = new Map();
    for (const w of list ?? []) {
      const k = key(w), n = (seen.get(k) ?? 0) + 1; seen.set(k, n);
      if (this.#warnings.filter((x) => key(x) === k).length < n) this.#warnings.push(w);
    }
  }

  /* the scale guard: called with the cost of ONE fight (the calibration) -> the number of runs to simulate, or null to cancel.
     Always applies the hard cap (no simulation may be estimated above SCALE.hardCapMs); a scene above SCALE.warnTokens tokens, or an estimate above SCALE.warnMs,
     asks first (run them all / sample fewer / cancel) and says how long it will take. */
  async #scaleGuard(id, ms, runs, tokens) {
    const per = Math.max(0.01, ms);
    const hard = Math.max(1, Math.min(runs, Math.floor(SCALE.hardCapMs / per)));
    const est = per * runs;
    const fewer = Math.max(1, Math.min(hard, Math.max(SCALE.minSample, Math.floor(SCALE.sampleMs / per))));
    let target = hard;
    if (tokens > SCALE.warnTokens || est > SCALE.warnMs) {
      const info = { tokens, perFightMs: per, runs, estMs: est, hardRuns: hard, fewerRuns: fewer, fewerMs: fewer * per, allMs: hard * per };
      this.#setProg(null, t("IB.Scale.waiting"));
      const choice = await this.#askScale(info);
      if (!this.#latest.is(id)) return null;   // a newer run took over while the question was open: never cancel THAT run
      if (this.#cancelled || !choice || choice === "cancel") { this.#cancelled = true; return null; }
      target = choice === "fewer" ? fewer : hard;
    }
    if (target < runs) this.#sizeNote = t("IB.Scale.note", { tokens, per: sec(per), runs: target, asked: runs, est: sec(target * per), full: sec(est) });
    this.#runsTarget = target;
    return target;
  }
  async #askScale(info) {
    const D = globalThis.foundry?.applications?.api?.DialogV2;
    if (!D?.wait) return "fewer";
    const content = `<p>${t("IB.Scale.body", { tokens: info.tokens, per: sec(info.perFightMs), runs: info.runs, est: sec(info.estMs) })}</p><p>${t("IB.Scale.hint", { fewer: info.fewerRuns, fewerS: sec(info.fewerMs) })}</p>`;
    let mine = null;
    try {
      return await D.wait({
        window: { title: t("IB.Scale.title"), icon: "fa-solid fa-hourglass-half" }, content, rejectClose: false, modal: false,
        render: (ev, dlg) => { mine = dlg ?? ev?.target ?? null; this.#scaleDlg = mine; },
        buttons: [
          { action: "fewer", label: t("IB.Scale.fewer", { n: info.fewerRuns, s: sec(info.fewerMs) }), icon: "fa-solid fa-dice", default: true },
          { action: "all", label: t("IB.Scale.all", { n: info.hardRuns, s: sec(info.allMs) }), icon: "fa-solid fa-play" },
          { action: "cancel", label: t("IB.Scale.cancel"), icon: "fa-solid fa-xmark" }
        ]
      });
    } catch { return "cancel"; } finally { if (mine && this.#scaleDlg === mine) this.#scaleDlg = null; }
  }

  /* advice on demand, for the result that is on screen (needs a simulation result; otherwise it evaluates first). opts.budgetMs overrides the setting ("Keep searching") */
  async advise({ budgetMs } = {}) {
    if (this.busy) return;
    if (!this.#scan || this.#result?.source !== "sim" || this.#stale || this.#resultScene !== (this.#scan.sceneId ?? null) || !this.#status?.canAdvise) return this.evaluate({ advice: true });
    const id = this.#latest.begin();
    this.#cancelled = false; this.#error = null; this.#adviceError = null; this.#announce = ""; this.#lastAction = "advise"; this.#dirty = false;
    const S = Settings.all(), band = Settings.band(S.difficulty);
    await this.#runAdvice(id, { sim: this.#result, fast: null, band, S, items: this.#scan.items, budgetMs });
    return this.#finish(id);
  }

  async #runAdvice(id, { sim, fast, band, S, items, budgetMs }) {
    const stop = () => !this.#latest.is(id) || this.#cancelled;
    this.#phase = "advice"; this.#adviceState = "running"; this.#advice = null; this.#advicePartial = false; this.#adviceLive = ""; this.#adviceFound = [];
    const budget = budgetMs ?? S.adviceBudgetMs;
    this.#adviceBudget = budget; this.#adviceFiltered = 0;
    this.#adviceBase = sim ? sim.win.friendly + sim.win.draw / 2 : null;
    this.#stage("advice", "active"); this.#setProg(0, t("IB.Advice.phase.start", { b: sec(budget) })); this.#syncControls(); this.#focusStop(); this.#patchAdviceLive();
    for (const li of [...(this.element?.querySelectorAll?.('[data-ib="adviceStream"] > li') ?? [])]) li.remove();
    this.#syncAdviceView();
    /* the advisor reports sparsely (a baseline can take seconds), so a local clock keeps the bar moving between its messages */
    this.#advT0 = nowMs(); this.#advLast = null;
    const tick = setInterval(() => { if (!this.#cancelled && this.#latest.is(id)) this.#onAdviceProgress(this.#advLast ?? { phase: "baseline" }, budget); }, 250);
    try {
      const arr = await Bridge.advise(this.#scan, items, S, { sim, fast, target: band, shouldStop: stop, budgetMs: budget, onProgress: (p) => { if (this.#latest.is(id) && !this.#cancelled) this.#onAdviceProgress(p, budget); } });
      if (!this.#latest.is(id)) return;
      if (this.#cancelled) { this.#adviceState = "stopped"; this.#stage("advice", "stopped"); return; }
      const all = normalizeAdvice(arr);
      this.#advice = all.filter((a) => this.#moves(a.winAfter)); this.#adviceFiltered = all.length - this.#advice.length;
      this.#advicePartial = !!arr.partial; this.#adviceElapsed = arr.elapsedMs ?? 0;
      this.#adviceState = "done"; this.#stage("advice", "done");
    } catch (e) {
      if (!this.#latest.is(id)) return;
      this.#adviceError = e instanceof Bridge.BridgeError ? null : String(e?.message ?? e); this.#noteBridgeError(e, "advice");
      this.#adviceState = "idle"; this.#stage("advice", "failed");
    } finally { clearInterval(tick); this.#adviceLive = ""; this.#patchAdviceLive(); }
  }

  /* advice that leaves the hero win chance where it is ("100% -> 100%") changes nothing, so it is not offered */
  #moves(winAfter) { return winAfter == null || this.#adviceBase == null || pct(winAfter) !== pct(this.#adviceBase); }
  #usefulFound() { return this.#adviceFound.filter((s) => this.#moves(s.winAfter)); }

  /* progress from the advisor: { phase, step, steps, elapsedMs, budgetMs, simulated, found, win?, inBand?, partial? } */
  #onAdviceProgress(p, budget) {
    const b = p.budgetMs || budget || 1;
    if (p.elapsedMs != null) this.#advLast = p;
    const el = Math.max(p.elapsedMs ?? 0, nowMs() - this.#advT0);
    const pc = Math.max(0, Math.min(100, (100 * el) / b));
    const phase = ["baseline", "search", "refine", "done"].includes(p.phase) ? p.phase : "search";
    this.#setProg(pc, t("IB.Advice.phase.text", { phase: t(`IB.Advice.phase.${phase}`), step: p.step ?? 0, steps: p.steps ?? 0, s: sec(el), b: sec(b) }));
    if (p.elapsedMs != null) { this.#adviceLive = this.#liveText(p); this.#patchAdviceLive(); }
    if (Array.isArray(p.list) && p.phase !== "done") { this.#adviceFound = p.list; this.#patchAdviceStream(); }
  }
  /* the suggestions found so far appear one by one in the running list; rows are keyed, so a re-ranking only changes their CSS order and text (no node is rebuilt, nothing jumps) */
  #patchAdviceStream() {
    const ol = this.element?.querySelector?.('[data-ib="adviceStream"]');
    if (!ol) return;
    const found = this.#usefulFound();
    const keep = new Set(found.map((s) => s.key));
    for (const li of [...ol.children]) if (!keep.has(li.dataset.key)) li.remove();
    for (const s of found) {
      let li = [...ol.children].find((c) => c.dataset.key === s.key);
      if (!li) {
        li = document.createElement("li"); li.dataset.key = s.key; li.className = "ib-new";
        for (const [cls, tag] of [["ib-advice-text", "span"], ["ib-advice-reason", "span"], ["ib-advice-meta", "span"]]) { const n = document.createElement(tag); n.className = cls; li.append(n); }
        const meta = li.lastChild;
        for (const cls of ["ib-chip ib-advice-win", "ib-chip ib-advice-best", "ib-chip ib-advice-prov"]) { const c = document.createElement("span"); c.className = cls; meta.append(c); }
        ol.append(li);
      }
      const [tx, rs, meta] = li.children, [win, best, prov] = meta.children;
      const set = (n, v) => { if (n.textContent !== v) n.textContent = v; };
      set(tx, s.text); set(rs, s.reason);
      set(win, s.winAfter != null ? t("IB.Advice.after", { p: pct(s.winAfter) }) : "");
      set(best, t("IB.Advice.bestSoFar")); set(prov, t("IB.Advice.checking"));
      li.style.order = String(s.rank); li.dataset.inband = String(!!s.inBand); li.dataset.best = String(s.rank === 1); li.dataset.provisional = String(!!s.provisional);
    }
    this.#syncAdviceView();
  }
  /* which part of the advice panel shows: the running list (+ "working" line until the first row) or the final list / empty line */
  #syncAdviceView() {
    const running = this.#adviceState === "running", q = (k) => this.element?.querySelector?.(`[data-ib="${k}"]`);
    const set = (k, hide) => { const n = q(k); if (n) n.hidden = hide; };
    set("adviceStream", !running); set("adviceWorking", !running || this.#usefulFound().length > 0); set("adviceFinal", running); set("adviceEmpty", running);
  }
  #liveText(p) {
    if (!p) return "";
    if (!p.found) return t("IB.Advice.live.none", { n: p.simulated ?? 0 });
    const win = p.win != null ? t("IB.Advice.live.win", { p: pct(p.win), band: p.inBand ? t("IB.Advice.live.inBand") : t("IB.Advice.live.outBand") }) : "";
    return t("IB.Advice.live.found", { found: p.found, win });
  }
  #patchAdviceLive() {
    const n = this.element?.querySelector?.('[data-ib="adviceLive"]');
    if (n) { n.textContent = this.#adviceLive; }
  }

  #noteBridgeError(e, where) {
    console.warn(`${MODULE_ID} | ${where}`, e, ...(e?.workerStack ? [`\n(worker) ${e.workerStack}`] : []));
    if (e instanceof Bridge.BridgeError) {
      if (e.missing?.length && this.#status) {
        for (const m of e.missing) if (!this.#status.missing.some((x) => x.name === m.name)) this.#status.missing.push(m);
      }
      if (e.warnings?.length) this.#addWarnings(e.warnings);   // every token failed conversion: the warnings line says which and why
      if (!e.missing?.length) this.#error = e.message === "no combatants" ? t("IB.Error.noCombatants") : t("IB.Error.evaluate", { msg: e.message });
    } else this.#error = t("IB.Error.engine", { where, msg: String(e?.message ?? e) });
  }

  async #finish(id) {
    if (!this.#latest.is(id)) return;
    for (const k of STAGES) { if (this.#stages[k] === "active") this.#stage(k, "stopped"); else if (this.#stages[k] === "pending") this.#stage(k, "skipped"); }
    this.#phase = "done";
    if (this.#dirty) { this.#dirty = false; await this.#rescan(); this.#stale = !!this.#result; }
    const failed = STAGES.some((k) => this.#stages[k] === "failed");
    /* a stop during the scan / fast model / scale question leaves pct null (indeterminate): keep a still bar, never an endless "working" animation on an idle window */
    this.#setProg(this.#cancelled ? (this.#prog.pct ?? 0) : 100,this.#cancelled ? t("IB.Progress.stopped") : failed ? t("IB.Progress.failed") : t("IB.Progress.done"));
    if (this.#result) {
      const S = Settings.all(), h = headline(this.#result, Settings.band(S.difficulty), { partial: this.#partial, done: this.#result.runs, total: this.#runsTarget || S.runs });
      const adv = this.#adviceState === "done" ? ` ${t("IB.Advice.announce", { n: this.#advice?.length ?? 0 })}${this.#advicePartial ? ` ${t("IB.Advice.partialShort")}` : ""}` : "";
      this.#announce = `${h.label}. ${h.win}.${adv}`;
    }
    this.#syncControls();
    const a = this.element?.contains(document.activeElement) ? document.activeElement : null;
    this.#focusKey = a?.dataset?.ctl ?? null;
    return this.render();
  }

  /* update the headline in place (no re-render) */
  #patch(band, { done = 0, total = 0 } = {}) {
    const el = this.element;
    if (!el || !this.#result) return;
    const h = headline(this.#result, band, { partial: this.#partial, done, total });
    const q = (k) => el.querySelector(`[data-ib="${k}"]`);
    const text = (k, v) => { const n = q(k); if (n && n.textContent !== v) n.textContent = v; };
    const meter = q("meter");
    if (meter) { meter.setAttribute("aria-valuenow", String(h.pct)); meter.setAttribute("aria-valuetext", h.label); }
    q("neg")?.style.setProperty("width", `${h.neg}%`);
    q("pos")?.style.setProperty("width", `${h.pos}%`);
    const label = q("label"); if (label) { label.textContent = h.label; label.dataset.side = h.side; }
    text("win", h.win); text("rounds", h.rounds); text("lostF", h.lostF); text("lostE", h.lostE);
    text("sourceText", h.source);
    const v = q("verdict"); if (v) { v.textContent = h.verdict; v.dataset.verdict = h.verdictKey; v.hidden = !h.verdict; }
  }

  /* ---------------- report ---------------- */
  /* plain-text summary of what the window shows, in the current language */
  async reportText() {
    const c = await this._prepareContext({});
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
    L.push("", t("IB.Advice.Title"));
    if (c.advice.length) {
      c.advice.forEach((a, i) => L.push(`${i + 1}. ${a.text}${a.reason ? ` (${a.reason})` : ""}${a.winAfterText ? ` - ${a.winAfterText}` : ""}`));
      if (c.advicePartial) L.push(c.partialText);
    } else L.push(c.adviceEmpty);
    if (c.stale) L.push("", t("IB.Stale"));
    return L.join("\n");
  }
  async copyReport() {
    const text = await this.reportText();
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; }
    catch {
      try {
        const ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.append(ta); ta.select();
        ok = document.execCommand("copy"); ta.remove();
      } catch { ok = false; }
    }
    this.#copyNote = ok ? t("IB.Report.copied") : t("IB.Report.failed");
    try { (ok ? ui.notifications.info : ui.notifications.warn).call(ui.notifications, this.#copyNote); } catch { /* no UI (tests) */ }
    const n = this.element?.querySelector?.('[data-ib="copyNote"]'); if (n) n.textContent = this.#copyNote;
    return text;
  }

  /* ---------------- rendering ---------------- */
  /* compact chips for a token card: turn position, spent actions, conditions, critical injuries */
  #chipsOf(it, cb) {
    const chips = [], L = it.live, S = it.state ?? {};
    if (cb?.usable && L?.entry) {
      chips.push({ kind: "turn", text: t(L.entry === "current" ? "IB.Live.acting" : L.entry === "pending" ? "IB.Live.pending" : "IB.Live.acted") });
      if (L.turnKind === "interrupt" && L.turnMarks?.length) chips.push({ kind: "turn", text: t("IB.Live.interrupt") });
    }
    if (L?.mode === "single") { if (S.usedActions) chips.push({ kind: "spent", text: t("IB.Live.turnSpent") }); }
    else {
      if (S.usedSlow) chips.push({ kind: "spent", text: t("IB.Live.fullSpent") });
      if (S.usedFast) chips.push({ kind: "spent", text: t("IB.Live.quickSpent") });
    }
    const more = (list, max, kind, key) => {
      list.slice(0, max).forEach((x) => chips.push({ kind, text: x }));
      if (list.length > max) chips.push({ kind, text: t(key, { n: list.length - max }) });
    };
    more((S.statuses ?? []).map(words), 3, "cond", "IB.Live.moreConditions");
    const inj = (it.actorData?.items ?? []).filter((i) => i?.type === "criticalInjury").map((i) => i.name ?? t("IB.Live.injury"));
    more(inj, 2, "injury", "IB.Live.moreInjuries");
    return chips;
  }
  #fightLine(scan) {
    const cb = scan.combat;
    if (!cb) return "";
    const who = scan.items.find((i) => i.tokenId && i.tokenId === cb.current)?.name ?? "-";
    return cb.usable ? t("IB.Fight.line", { round: cb.round, current: who }) : cb.waiting ? t("IB.Fight.waiting", { round: cb.round }) : t("IB.Fight.noTurn", { round: cb.round });
  }

  async _prepareContext(options) {
    if (!this.#scan || !this.#status) await this.#rescan();   // _prepareContext runs BEFORE _preFirstRender in ApplicationV2
    const S = Settings.all(), band = Settings.band(S.difficulty), scan = this.#scan ?? { items: [], zones: [], ignored: [], zoneSource: "grid", combat: null };
    const st = this.#status ?? { missing: [] };
    const res = this.#result, tokens = res?.tokens ?? {};
    const problemKey = scanProblem(scan);
    const h = headline(res, band, { partial: this.#partial, done: res?.runs ?? 0, total: this.#runsTarget || S.runs });
    if (res && this.#stale) h.source = `${h.source} · ${t("IB.Stale")}`;

    const card = (it) => {
      const r = tokens[it.key];
      const hp = it.state?.health, rs = it.state?.resolve;
      const c = r?.contribution ?? null;
      return {
        key: it.key, name: it.name, img: it.img && !/\.(webm|mp4|m4v|ogv)(\?.*)?$/i.test(it.img) ? it.img : "", kindLabel: t(`IB.Kind.${it.kind}`),
        zone: it.zone, zoneText: t("IB.Card.zone", { zone: it.zone }), hp: hp ? `${hp.value}/${hp.max}` : "?", res: rs ? `${rs.value}/${rs.max}` : "?",
        chips: this.#chipsOf(it, scan.combat), hasResult: !!r && c !== null,
        contribPct: c === null ? 0 : pct(c), contribText: t("IB.Card.contribution", { p: c === null ? 0 : pct(c) }),
        riskText: r?.risk != null ? t("IB.Card.risk", { p: pct(r.risk) }) : "", role: r?.role ?? "", roleLabel: r?.role ? t(`IB.Role.${r.role}`) : ""
      };
    };
    const fs = fighters(scan);
    const col = (side) => ({ side, title: t(`IB.Side.${side}`), cards: fs.filter((i) => i.side === side).map(card), emptyText: t("IB.Card.none") });
    const columns = [col("enemy"), col("friendly")];

    const chs = challengesOf(scan);
    const chOdds = new Map((res?.challenges ?? []).map((c) => [c.id, c.p])), chOddsByName = new Map((res?.challenges ?? []).filter((c) => c.name).map((c) => [c.name, c.p]));
    const challenges = chs.map((it) => {
      const d = this.#chDefs.get(it.key);
      const odds = chOdds.get(it.key) ?? chOddsByName.get(it.name) ?? (chs.length === 1 ? chOdds.get("*") : undefined);
      const badges = [];
      if (d?.hazardOnly) badges.push({ kind: "hazard", text: t("IB.Challenges.hazard") }, { kind: "side", text: t("IB.Challenges.sideNone") });
      else badges.push({ kind: "side", text: t(d?.side === "enemy" ? "IB.Challenges.sideEnemy" : "IB.Challenges.sideFriendly") });
      return {
        name: it.name, cr: it.state?.health?.value ?? d?.cr ?? "?", time: it.state?.resolve?.value > 0 ? it.state.resolve.value : "-", badges, hazard: !!d?.hazardOnly,
        odds: odds != null ? `${pct(odds)}%` : ""
      };
    });
    const outcomes = Object.entries(res?.outcomes ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => ({ label: game.i18n.has?.(`IB.Outcome.${camel(k)}`) ? t(`IB.Outcome.${camel(k)}`) : k, pct: pct(v) }));

    const advice = (this.#advice ?? []).map((a, i) => ({
      text: a.key ? t(a.key, a.params ?? undefined) : a.text ?? "", reason: a.reason ?? "", best: i === 0, bestText: t("IB.Advice.bestFinal"), inBand: a.kind === "inBand", winAfter: a.winAfter, winAfterText: a.winAfter != null ? t("IB.Advice.after", { p: pct(a.winAfter) }) : ""
    }));
    const adviceEmpty = !st.canAdvise ? t("IB.Advice.unavailable")
      : this.#adviceError ? t("IB.Error.advice", { msg: this.#adviceError })
      : this.#adviceState === "running" ? t("IB.Advice.working")
      : !res || res.source !== "sim" ? t("IB.Advice.needsEval")
      : this.#adviceState === "stopped" ? t("IB.Advice.stopped")
      : this.#adviceState === "idle" ? t("IB.Advice.onDemand")
      : this.#adviceFiltered > 0 ? t("IB.Advice.noEffect")
      : t("IB.Advice.none");

    const ig = scan.ignored?.length ?? 0;
    const problem = this.#problemText(problemKey, st);
    const warn = this.#warnings.length ? t("IB.Warn.tokens", { n: this.#warnings.length, list: this.#warnings.map((w) => `${w.name}: ${w.detail}`).join("; ") }) : "";
    const counts = { friendly: fs.filter((i) => i.side === "friendly").length, enemy: fs.filter((i) => i.side === "enemy").length };
    const advicePartial = this.#advicePartial && this.#adviceState === "done";
    return {
      phase: this.#phase, busy: this.busy, h, columns, challenges, outcomes, advice, adviceEmpty, advicePartial, stale: this.#stale,
      adviceRunning: this.#adviceState === "running", adviceWorking: t("IB.Advice.working"), stream: this.#usefulFound().map((s) => ({ key: s.key, order: s.rank, text: s.text, reason: s.reason, inBand: !!s.inBand, best: s.rank === 1, provisional: !!s.provisional, winAfterText: s.winAfter != null ? t("IB.Advice.after", { p: pct(s.winAfter) }) : "" })),
      bestSoFar: t("IB.Advice.bestSoFar"), checking: t("IB.Advice.checking"),
      adviceLive: this.#adviceLive, partialText: t("IB.Advice.partial"), partialNote: advicePartial ? t("IB.Advice.partialNote", { s: sec(this.#adviceElapsed || this.#adviceBudget), b: sec(this.#adviceBudget) }) : "",
      fight: this.#fightLine(scan), ctl: this.#controls(), copyNote: this.#copyNote,
      stages: STAGES.map((k) => ({ key: k, label: t(`IB.Stage.${k}`), state: this.#stages[k] ?? "pending", active: this.#stages[k] === "active", stateText: this.#stageStateText(k) })),
      missing: st.missing ?? [], problem: [problem, warn, this.#sizeNote].filter(Boolean).join(" "), error: this.#error, announce: this.#announce, counts,
      progress: { has: this.#prog.pct != null, pct: this.#prog.pct ?? 0, text: this.#prog.text || t("IB.Progress.idle") },
      scene: {
        name: scan.sceneName,
        title: [scan.sceneName, ...(scan.ignored ?? []).slice(0, 30).map((i) => `${i.name}: ${t(`IB.Ignored.short.${i.reason}`)}`)].filter(Boolean).join("\n"),
        label: `${scan.sceneName || t("IB.Scene.none")} · ${tn("IB.Scene.zones", scan.zones.length, { mode: t(`IB.Scene.mode.${scan.zoneSource}`) })}${ig ? ` · ${tn("IB.Scene.ignored", ig)}` : ""}`
      },
      fields: Settings.fields(S), settingsOpen: this.#settingsOpen
    };
  }
  /* why tokens on the scene were left out: "2 with Neutral disposition (...)". reasons from scan.ignored */
  #ignoredWhy(scan) {
    const by = new Map();
    for (const i of scan?.ignored ?? []) by.set(i.reason, (by.get(i.reason) ?? 0) + 1);
    return [...by].map(([r, n]) => t(`IB.Ignored.${r}`, { n })).join("; ");
  }
  #problemText(key, st) {
    if (key) {
      const why = this.#ignoredWhy(this.#scan);
      return t(`IB.Problem.${key}`) + (why ? ` ${t("IB.Problem.ignoredWhy", { list: why })}` : "");
    }
    if (!st.canFast && !st.canSim) return t("IB.Problem.noEngine");
    return "";
  }

  /* a number being typed in the panel (no change event yet) must survive a re-render caused by something else (a token moved, a run ended): Foundry puts the
     focus back on the field (it has an id) but rebuilds it with the stored value, so the digits typed so far would silently revert */
  async _preRender(context, options) {
    await super._preRender?.(context, options);
    const a = this.element?.contains?.(document.activeElement) ? document.activeElement : null;
    const key = a?.type === "number" ? a.dataset?.setting : null;
    this.#draft = key && String(a.value) !== String(Settings.get(key)) ? { key, value: a.value } : null;
  }
  _onRender(context, options) {
    super._onRender?.(context, options);
    const root = this.element;
    if (this.#draft) {
      const { key, value } = this.#draft; this.#draft = null;
      const n = root.querySelector(`input[type="number"][data-setting="${key}"]`); if (n) n.value = value;
    }
    for (const input of root.querySelectorAll("[data-setting]")) {
      input.addEventListener("change", (ev) => {
        const el = ev.currentTarget, key = el.dataset.setting;
        if (el.type === "number" && (String(el.value).trim() === "" || !Number.isFinite(Number(el.value)))) { el.value = Settings.get(key); return; }   // garbage keeps the old value
        if (el.type === "number") el.value = String(Settings.clean(key, el.value));   // show the clamped value now: an out-of-range entry equal to the old value fires no onChange (no re-render)
        this.#focusSetting = key;   // the re-render replaces this control: _onRender puts the keyboard back
        Settings.set(key, el.type === "checkbox" ? el.checked : el.value);
      });
    }
    const d = root.querySelector("details.ib-settings");
    d?.addEventListener("toggle", () => { this.#settingsOpen = d.open; });
    if (this.#focusSetting) {   // a setting changed in the panel: the re-render replaced the control, so restore the keyboard unless the user already went elsewhere
      const key = this.#focusSetting; this.#focusSetting = null;
      const a = document.activeElement;
      if (!a || a === document.body || !root.contains(a)) root.querySelector(`[data-setting="${key}"]`)?.focus({ preventScroll: true });
    }
    if (this.#focusKey) {   // the render replaced the focused button: put the keyboard back
      const key = this.#focusKey; this.#focusKey = null;
      (root.querySelector(`[data-ctl="${key}"]:not([hidden]):not(:disabled)`) ?? root.querySelector('[data-ctl="evaluate"]:not([hidden])'))?.focus();
    }
  }
}
