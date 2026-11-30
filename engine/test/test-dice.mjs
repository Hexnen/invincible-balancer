// run: node engine/test/test-dice.mjs
import { rng, roll, push, opposed, pHit } from "../dice.mjs";

let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL", m); } else console.log("ok  ", m); };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m}: ${a.toFixed(4)} ~ ${b.toFixed(4)}`);

const N = 200000, r = rng(12345);

// P(>=1 six) for 1..6 dice
for (const n of [1, 3, 6]) {
  let h = 0;
  for (let i = 0; i < N; i++) if (roll(r, n).sixes > 0) h++;
  near(h / N, pHit(n), 0.005, `P(hit) ${n}d6`);
}

// pool floor of one die
ok(roll(r, 0).dice.length === 1 && roll(r, -3).dice.length === 1, "pool never below 1");

// push: only non-6 non-1 dice are re-rolled; 6s and 1s are kept
{
  let kept = true;
  for (let i = 0; i < 2000; i++) {
    const a = roll(r, 8), b = push(r, a);
    a.dice.forEach((d, k) => { if ((d === 6 || d === 1) && b.dice[k] !== d) kept = false; });
    if (b.sixes < a.sixes) kept = false;
  }
  ok(kept, "push keeps 6s and 1s, never loses sixes");
}

// push stress: expected new ones per die rerolled = 1/6; dice in 2..5 are 4 of 6 faces
{
  let stress = 0, rerolled = 0;
  for (let i = 0; i < N; i++) {
    const a = roll(r, 6), b = push(r, a);
    stress += b.stress; rerolled += a.dice.filter((d) => d > 1 && d < 6).length;
  }
  near(stress / rerolled, 1 / 6, 0.005, "stress per re-rolled die");
}

// a second push does nothing
{ const a = push(r, roll(r, 5)); ok(push(r, a) === a, "only one push"); }

// opposed: tie fails, surplus returned
ok(opposed(3, 3) === 0, "tie fails");
ok(opposed(3, 1) === 2, "surplus sixes");
ok(opposed(0, 0) === 0, "no sixes fails");
ok(opposed(1, 2) === 0, "defender wins");

// determinism by seed
{ const a = roll(rng(7), 6).dice.join(), b = roll(rng(7), 6).dice.join(); ok(a === b, "same seed same roll"); }

console.log(fail ? `${fail} FAILED` : "all passed");
process.exit(fail ? 1 : 0);
