// ROUND(x, n): the BigInt decimal-coefficient algorithm from .kiro/steering/tech.md.
// No floating-point power of ten is ever computed; the result is built as an exact
// decimal string and converted once with Number().
import { canonicalNumber, MIN_WORKSHEET_NORMAL } from '../model.ts';

export type RoundResult = number | '#VALUE!' | '#NUM!';

export function excelRound(xIn: number, nIn: number): RoundResult {
  if (!Number.isFinite(xIn) || !Number.isFinite(nIn)) return '#VALUE!';
  // Worksheet boundary: non-zero subnormal inputs are +0 before evaluation.
  const x = canonicalNumber(xIn);
  // Step 1: early exits.
  if (x === 0) return x; // preserves exact -0
  const n = Math.trunc(nIn);
  // Step 2: large-integer guard.
  if (Math.abs(x) >= 1e15 && n >= 0) return x;
  // Step 3: 15-significant-digit normalisation (ECMAScript toPrecision tie rule).
  const sign = x < 0 ? -1 : 1;
  // Step 4: coefficient M (15 digits) and exponent E, read directly from the toPrecision
  // string. (Converting it back to a Number first would overflow to Infinity for values
  // within 0.5e293 of MAX_VALUE, whose 15-digit normalisation exceeds MAX_VALUE.)
  const precStr = Math.abs(x).toPrecision(15);
  const ePos = precStr.indexOf('e');
  const mant = ePos < 0 ? precStr : precStr.slice(0, ePos);
  const exp = ePos < 0 ? 0 : parseInt(precStr.slice(ePos + 1), 10);
  const dot = mant.indexOf('.');
  const fracLen = dot < 0 ? 0 : mant.length - dot - 1;
  const bigM = BigInt(mant.replace('.', ''));
  const E = exp - fracLen;
  // Step 5.
  const shift = E + n;
  // Step 6: cases.
  if (shift >= 0) return finish(sign * Number(`${bigM}e${E}`)); // Case A: d itself
  if (shift <= -16) return sign < 0 ? -0 : 0; // Case B
  let k: bigint;
  if (shift === -15) {
    k = bigM / 10n ** 14n >= 5n ? 1n : 0n; // Case C
  } else {
    const p = BigInt(-shift); // Case D: p in [1, 14]
    const intPart = bigM / 10n ** p;
    const firstDrop = (bigM / 10n ** (p - 1n)) % 10n;
    k = firstDrop >= 5n ? intPart + 1n : intPart;
  }
  // Step 7: exact decimal string -> Number.
  if (k === 0n) return sign < 0 ? -0 : 0;
  const ks = k.toString();
  const exp10 = ks.length - 1 - n;
  const sig = ks.length === 1 ? ks : `${ks[0]}.${ks.slice(1)}`;
  const resultAbs = Number(`${sig}e${exp10}`);
  if (!Number.isFinite(resultAbs)) return '#NUM!';
  if (resultAbs === 0 || resultAbs < MIN_WORKSHEET_NORMAL) return 0;
  return sign * resultAbs;
}

function finish(v: number): RoundResult {
  if (!Number.isFinite(v)) return '#NUM!';
  return v !== 0 && Math.abs(v) < MIN_WORKSHEET_NORMAL ? 0 : v;
}
