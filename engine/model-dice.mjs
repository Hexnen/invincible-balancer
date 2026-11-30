/* DICE MATHS of the fast model (model.mjs): six-count distributions, P(hit) tables, expected sixes / net sixes. Split out of model.mjs verbatim; model.mjs imports and re-exports it. */

/* ------------------------------------------------------------------ dice maths ------------------------------------------------------------------ */

const MAXN = 36;
const PMF = [];
(function init() {
  for (let n = 0; n <= MAXN; n++) {
    const row = new Array(n + 1).fill(0);
    if (n === 0) row[0] = 1;
    else for (let k = 0; k <= n; k++) row[k] = (k <= n - 1 ? PMF[n - 1][k] * 5 / 6 : 0) + (k > 0 ? PMF[n - 1][k - 1] / 6 : 0);
    PMF.push(row);
  }
})();
const LOGF = [0]; for (let i = 1; i <= 80; i++) LOGF[i] = LOGF[i - 1] + Math.log(i);
const lchoose = (n, k) => LOGF[n] - LOGF[k] - LOGF[n - k];
const clampN = (n) => Math.max(1, Math.min(MAXN, Math.round(n)));

/* distribution of the attacker's FINAL six count when it pushes iff its first roll shows <= y sixes (it needs y + 1 to beat a defender with y sixes) */
const FD = new Map();
function finalDist(n, y) {
  const key = n * 64 + y, hit = FD.get(key);
  if (hit) return hit;
  const out = new Float64Array(n + 1);
  const l6 = Math.log(1 / 6), l46 = Math.log(4 / 6), l56 = Math.log(5 / 6);
  for (let s0 = 0; s0 <= n; s0++) {
    for (let o = 0; o + s0 <= n; o++) {
      const k = n - s0 - o;
      const pr = Math.exp(lchoose(n, s0) + lchoose(n - s0, o) + (s0 + o) * l6 + k * l46);
      if (s0 > y) out[s0] += pr;
      else for (let j = 0; j <= k; j++) out[s0 + j] += pr * Math.exp(lchoose(k, j) + j * l6 + (k - j) * l56);
    }
  }
  FD.set(key, out);
  return out;
}

const HC = new Array((MAXN + 1) * 64 * 8);
/* { p1, p2 }: P(attacker net sixes >= 1), P(>= 2) vs a defender pool d (0 = undefended); w = share of failed rolls that are pushed */
export function hitProbs(a, d, w = 0) {
  a = clampN(a); d = d <= 0 ? 0 : clampN(d);
  const key = (a * 64 + d) * 8 + Math.round(w * 7);
  const hit = HC[key];
  if (hit) return hit;
  let p1 = 0, p2 = 0, c1 = 0, c2 = 0;
  const wq = Math.round(w * 7) / 7;
  const pm = PMF[d];
  for (let y = 0; y <= d; y++) {
    const py = pm[y];
    if (py < 1e-12) continue;
    let q1 = 0, q2 = 0;
    const base = PMF[a];
    for (let s = y + 1; s <= a; s++) q1 += base[s];
    for (let s = y + 2; s <= a; s++) q2 += base[s];
    // counterattack side: the defender (y sixes) beats the attacker by >= 1 / >= 2 sixes
    let k1 = 0, k2 = 0;
    for (let s = 0; s <= Math.min(a, y - 1); s++) { k1 += base[s]; if (s <= y - 2) k2 += base[s]; }
    if (wq > 0) {
      const f = finalDist(a, y);
      let g1 = 0, g2 = 0, h1 = 0, h2 = 0;
      for (let s = y + 1; s <= a; s++) g1 += f[s];
      for (let s = y + 2; s <= a; s++) g2 += f[s];
      for (let s = 0; s <= Math.min(a, y - 1); s++) { h1 += f[s]; if (s <= y - 2) h2 += f[s]; }
      q1 = (1 - wq) * q1 + wq * g1; q2 = (1 - wq) * q2 + wq * g2;
      k1 = (1 - wq) * k1 + wq * h1; k2 = (1 - wq) * k2 + wq * h2;
    }
    p1 += py * q1; p2 += py * q2; c1 += py * k1; c2 += py * k2;
  }
  const r = { p1, p2, c1, c2 };
  HC[key] = r;
  return r;
}

/* expected sixes of a pool for a non-opposed roll (objectives), pushing a failed roll with share w */
export function expSixes(n, w = 0) {
  n = clampN(n);
  const p0 = Math.pow(5 / 6, n);
  return n / 6 + w * p0 * (2 * n / 15);
}

/* E[max(0, A - D)] for six counts of pools a and d (banter: every surplus six is one stress) */
const ENC = new Map();
export function expNet(a, d) {
  a = clampN(a); d = clampN(d);
  const key = a * 64 + d, hit = ENC.get(key);
  if (hit !== undefined) return hit;
  let e = 0;
  for (let x = 1; x <= a; x++) for (let y = 0; y < x && y <= d; y++) e += PMF[a][x] * PMF[d][y] * (x - y);
  ENC.set(key, e);
  return e;
}

/* Poisson tail P(X >= k) */
function poissonAtLeast(lambda, k) {
  if (k <= 0) return 1;
  if (lambda <= 0) return 0;
  let term = Math.exp(-lambda), cdf = term;
  for (let i = 1; i < k; i++) { term *= lambda / i; cdf += term; }
  return Math.max(0, Math.min(1, 1 - cdf));
}

export { clampN, poissonAtLeast };
