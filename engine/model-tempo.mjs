/* APPROACH TEMPO of the fast model (`dyn` in model.mjs dfight): zone distances per pair, moves, kiting. Split out of model.mjs verbatim; model.mjs imports it back. */
import * as Z from "./zones.mjs";
import { distOf, outcomeOf } from "./model.mjs";

/* ------------------------------------------------------------------ approach tempo (dyn) ------------------------------------------------------------------ */
/* Every pair of opposing fighters carries a distribution over their zone distance (0 .. DM). A fighter acts on its target at the distance it really is at its turn:
   - something to attack from where it stands (ranged within [min, max], a charge from 1..move, a blow in the same zone) -> attacks, no movement (the policy never closes in on a target it can already hit);
   - otherwise it moves toward the target (a quick action, a shooter stops at its maximum range) and, if the full action is left and the new place allows a blow, strikes after the move;
   - a charge or a move spends the quick action: no block / dodge until the next turn (closeDef);
   - the target of a dodge-defended attack (charge, shooting) that wins the dodge by surplus sixes steps away from the attacker (kiting), as far as the map has room. */

function clusterOf(M, i) {
  const c = (M.clusters ??= []);
  if (!c[i]) { const A = M.profs[i]; c[i] = M.profs.filter((x) => x.i !== i && distOf(M, A, x) === 0).map((x) => x.i); }
  return c[i];
}

/* extra zones the defender T can put between itself and an attacker standing at A's start position (map room behind T) */
/* zone-to-zone distances of a map (breadth-first, ground level), cached per map object */
const ZD = new WeakMap();
function zoneDists(map) {
  let t = ZD.get(map);
  if (!t) {
    const ids = [...map.zones.keys()], idx = new Map(ids.map((z, i) => [z, i]));
    const d = ids.map(() => new Array(ids.length).fill(Infinity));
    ids.forEach((z, i) => ids.forEach((w, j) => { if (j >= i) { const v = Z.distance(map, { zone: z, alt: 0 }, { zone: w, alt: 0 }); d[i][j] = d[j][i] = v; } }));
    ZD.set(map, (t = { ids, idx, d }));
  }
  return t;
}
function roomOf(M, T, A, post = 1) {
  if (post > 0) {          // the defender has walked toward the attacker from its start: that way back is free as well (a shooter that holds its place only has the room behind it)
    const d0 = distOf(M, T, A);
    return roomOf(M, T, A, -1) + (T.rangedMax > 0 || !M.P.roomShare ? 0 : Math.max(0, Math.min(d0, M.P.DM) - post) * M.P.roomShare);
  }
  if (post < 0) post = 1;
  if (post === 0) {      // the attacker stands in T's zone: any step away counts, as far as the map goes from T's zone
    const ek = -1 - T.i;
    let e = (M.roomCache ??= new Map()).get(ek);
    if (e === undefined) {
      e = 0;
      const zt = zoneDists(M.map), row = zt.d[zt.idx.get(T.zone)];
      for (let j = 0; j < row.length; j++) if (Number.isFinite(row[j]) && row[j] > e) e = row[j];
      e = Math.min(e, 6);
      M.roomCache.set(ek, e);
    }
    return e;
  }
  const key = T.i * 64 + A.i;
  let r = (M.roomCache ??= new Map()).get(key);
  if (r === undefined) {
    const d0 = distOf(M, T, A);
    if (!Number.isFinite(d0)) r = 0;
    else {
      r = 0;
      const zt = zoneDists(M.map), row = zt.d[zt.idx.get(A.zone)];
      for (let j = 0; j < row.length; j++) if (Number.isFinite(row[j]) && row[j] - d0 > r) r = row[j] - d0;
      r = Math.min(r, 6);
    }
    M.roomCache.set(key, r);
  }
  return r;
}

/* distance after A spends a quick action moving toward a target at distance k (a shooter stops at its maximum range) */
function destAfterMove(A, k) {
  const mv = Math.max(1, A.mv);
  let kd = Math.max(0, k - mv);
  if (A.rangedMax > 0 && k > A.rangedMax) kd = Math.max(A.rangedMax, kd);
  return kd;
}

/* per candidate pair: the best attack available at each distance (atK) and the best one after a move (mvK) */
function candTables(M, A, T, gsize, w) {
  const P = M.P, DM = P.DM;
  const key = ((A.i * 64 + T.i) * 16 + Math.min(15, gsize)) * 8 + Math.round(w * 7);
  const cache = (M.candCache ??= new Map());
  let ct = cache.get(key);
  if (ct !== undefined) return ct;
  const opts = A.attacks.filter((o) => !(o.charge && (P.noCharge || (A.flies && P.flyNoCharge)))).map((o) => {
    const oc0 = outcomeOf(M, A, o, T, gsize, w, 0);
    return { o, oc0, oc3: !o.charge && o.rmin > 0 ? outcomeOf(M, A, o, T, gsize, w, 3) : null };
  });
  if (!opts.length) { cache.set(key, null); return null; }
  const pickAt = (k, noCharge) => {
    let best = null;
    for (const x of opts) {
      const o = x.o;
      let ok, oc;
      if (o.charge) { ok = !noCharge && k >= 1 && k <= o.reach; oc = x.oc0; }
      else { ok = k <= o.reach; oc = x.oc3 && k < o.rmin ? x.oc3 : x.oc0; }
      if (!ok) continue;
      const ev = o.charge ? oc.evd * P.chargeW : oc.evd;
      if (!best || ev > best.ev) best = { o, oc, ev, charge: !!o.charge };
    }
    return best;
  };
  const atK = new Array(DM + 1).fill(null), mvK = new Array(DM + 1).fill(null), atNC = new Array(DM + 1).fill(null);
  for (let k = 0; k <= DM; k++) {
    atK[k] = A.flies && k >= 1 && P.flyClose ? null : pickAt(k, false);       // a mover's power move scores 10 against any attack: it closes with the power first, even with a gun in reach
    atNC[k] = atK[k] && atK[k].charge ? pickAt(k, true) : atK[k];
    if (k >= 1 && !atK[k]) { const kd = destAfterMove(A, k); const b = kd < k ? pickAt(kd, true) : null; if (b) mvK[k] = { ...b, kd }; }
  }
  let bo = null;
  for (const x of opts) { const ev = x.oc0.evd; if (!bo || ev > bo.ev) bo = { o: x.o, oc: x.oc0, pen: 0, ev }; }
  ct = { atK, mvK, atNC, bo };
  cache.set(key, ct);
  return ct;
}


/* move probability mass in the distance distributions: events [from bin, to bin, share of the bin], applied once per action to the pair (a, t) and to every foe of a standing in t's zone */
const SCR = new Float64Array(64), SUM = new Float64Array(64);
function foeGroup(M, a, t) {
  const key = a * 64 + t;
  const c = (M.foeGroups ??= new Map());
  let g = c.get(key);
  if (!g) { const side = M.profs[a].side; g = { key: t, xs: [t, ...clusterOf(M, t).filter((x) => M.profs[x].side !== side)] }; for (const x of g.xs) g.key = Math.min(g.key, x); c.set(key, g); }
  return g;
}
function applyEvents(v, evs, cap, DM) {
  if (!v) return;
  SCR.set(v); SUM.fill(0);
  for (let q = 0; q < evs.length; q++) SUM[evs[q][0]] += evs[q][2];
  for (let q = 0; q < evs.length; q++) {
    const e = evs[q], b = e[0];
    const sc = SUM[b] > cap ? cap / SUM[b] : 1;       // an actor moves once per action, however many candidate targets share the zone
    const m = e[2] * sc * SCR[b];
    if (m > 0) { v[b] -= m; v[e[1]] += m; }
  }
}
function addMoves(M, mvg, a, t, evs) {
  const g = foeGroup(M, a, t);
  let e = mvg.get(g.key);
  if (!e) mvg.set(g.key, (e = { xs: g.xs, evs: [] }));
  for (const ev of evs) e.evs.push(ev);
}
function flushMoves(M, ddk, a, mvg, cap) {
  const DM = M.P.DM;
  for (const e of mvg.values()) for (const x of e.xs) applyEvents(ddk[a][x], e.evs, cap, DM);
}
/* t wins a dodge against a's attack by surplus sixes and steps away: events [bin, mass, P(surplus 1), P(surplus >= 2), room, mass already moved into the bin] move t away from a (and a's zone mates) */
const RET = new Float64Array(96);
function retreatPair(M, ddk, profs, a, t, evs) {
  const DM = M.P.DM, q = ddk[a][t];
  let n = 0;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i], post = e[0], have = q[post] + e[5];
    if (have < 1e-9) continue;
    const f = Math.min(1, e[1] / have);
    if (e[2] > 0) { RET[n++] = post; RET[n++] = Math.min(DM, post + Math.min(1, e[4])); RET[n++] = f * e[2]; }
    if (e[3] > 0) { RET[n++] = post; RET[n++] = Math.min(DM, post + Math.min(2, e[4])); RET[n++] = f * e[3]; }
  }
  if (!n) return;
  const xs = foeGroup(M, t, a).xs;
  for (let j = 0; j < xs.length; j++) {
    const v = ddk[t][xs[j]];
    if (!v) continue;
    SCR.set(v);
    for (let k = 0; k < n; k += 3) { const b = RET[k] | 0, b2 = RET[k + 1] | 0, m = RET[k + 2] * SCR[b]; v[b] -= m; v[b2] += m; }
  }
}

export { clusterOf, zoneDists, roomOf, destAfterMove, candTables, foeGroup, applyEvents, addMoves, flushMoves, retreatPair };
