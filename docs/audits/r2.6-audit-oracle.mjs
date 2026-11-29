// EXORCELL r2.6 independent ROUND audit oracle (specification audit only).
// Oracle path: decode binary64 -> exact rational -> BigInt 15-digit normalization
// (ECMAScript larger-coefficient tie rule) -> independent BigInt ROUND split.
// Production mirror follows the specified toPrecision/toExponential path.

function decodeBinary64(absX) {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, absX, false);
  const hi = BigInt(view.getUint32(0, false));
  const lo = BigInt(view.getUint32(4, false));
  const bits = (hi << 32n) | lo;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0x000fffffffffffffn;
  const mantissa = expBits === 0 ? fraction : (1n << 52n) | fraction;
  const exp2 = expBits === 0 ? -1074n : BigInt(expBits - 1023 - 52);
  return exp2 >= 0n
    ? { num: mantissa * (2n ** exp2), den: 1n }
    : { num: mantissa, den: 2n ** (-exp2) };
}

function normalizeTo15SigDigits(num, den) {
  // For every positive finite binary64, num/den is in [~4.94e-324, ~1.80e308].
  // Multiplication by 10^400 therefore yields a nonzero integer with enough
  // decimal digits to determine floor(log10(x)) exactly.
  const P = 400n;
  const scaledFloor = (num * (10n ** P)) / den;
  const floorLog10 = scaledFloor.toString().length - 401;
  const shift = 14 - floorLog10;
  const numerator = shift >= 0 ? num * (10n ** BigInt(shift)) : num;
  const denominator = shift >= 0 ? den : den * (10n ** BigInt(-shift));
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  // ECMA-262 Number.prototype.toPrecision: exact ties choose the larger n.
  let coefficient = 2n * remainder >= denominator ? quotient + 1n : quotient;
  let decimalExponent = floorLog10 - 14;
  if (coefficient === 10n ** 15n) {
    coefficient /= 10n;
    decimalExponent += 1;
  }
  return { coefficient, decimalExponent };
}

function oracleRound(x, nInput) {
  if (!Number.isFinite(x) || !Number.isFinite(nInput)) return '#VALUE!';
  if (x === 0) return 0;
  const n = Math.trunc(nInput);
  if (Math.abs(x) >= 1e15 && n >= 0) return x;
  const sign = x < 0 ? -1 : 1;
  const { num, den } = decodeBinary64(Math.abs(x));
  const { coefficient, decimalExponent } = normalizeTo15SigDigits(num, den);
  const shift = decimalExponent + n;

  if (shift >= 0) {
    const digits = coefficient.toString();
    const sig = digits[0] + '.' + digits.slice(1);
    const value = Number(sig + 'e' + (decimalExponent + 14));
    return Number.isFinite(value) ? sign * value : '#NUM!';
  }
  if (shift <= -16) return 0;

  let k;
  if (shift === -15) {
    k = coefficient / (10n ** 14n) >= 5n ? 1n : 0n;
  } else {
    const p = BigInt(-shift);
    const intPart = coefficient / (10n ** p);
    const firstDropped = (coefficient / (10n ** (p - 1n))) % 10n;
    k = firstDropped >= 5n ? intPart + 1n : intPart;
  }
  if (k === 0n) return 0;
  const digits = k.toString();
  const sig = digits.length === 1 ? digits : digits[0] + '.' + digits.slice(1);
  const exp10 = (digits.length - 1) - n;
  const value = Number(sig + 'e' + exp10.toString());
  if (!Number.isFinite(value)) return '#NUM!';
  const result = sign * value;
  return Object.is(result, -0) ? 0 : result;
}

function productionRound(x, nInput) {
  if (!Number.isFinite(x) || !Number.isFinite(nInput)) return '#VALUE!';
  if (x === 0) return 0;
  const n = Math.trunc(nInput);
  if (Math.abs(x) >= 1e15 && n >= 0) return x;
  const sign = x < 0 ? -1 : 1;
  const d = Number(Math.abs(x).toPrecision(15));
  const expStr = d.toExponential(14);
  const eIdx = expStr.indexOf('e');
  const expNum = Number.parseInt(expStr.slice(eIdx + 1), 10);
  const M = BigInt(expStr[0] + expStr.slice(2, eIdx));
  const E = expNum - 14;
  const shift = E + n;
  if (shift >= 0) return sign * d;
  if (shift <= -16) return 0;
  let k;
  if (shift === -15) {
    k = M / (10n ** 14n) >= 5n ? 1n : 0n;
  } else {
    const p = BigInt(-shift);
    const intPart = M / (10n ** p);
    const firstDropped = (M / (10n ** (p - 1n))) % 10n;
    k = firstDropped >= 5n ? intPart + 1n : intPart;
  }
  if (k === 0n) return 0;
  const digits = k.toString();
  const sig = digits.length === 1 ? digits : digits[0] + '.' + digits.slice(1);
  const exp10 = (digits.length - 1) - n;
  const resultAbs = Number(sig + 'e' + exp10.toString());
  if (!Number.isFinite(resultAbs)) return '#NUM!';
  const result = sign * resultAbs;
  return Object.is(result, -0) ? 0 : result;
}

function same(a, b) {
  return a === b || (typeof a === 'number' && typeof b === 'number' && Object.is(a, b));
}

const fixed = [
  [1e-320,330], [1e-320,324], [1e-320,319], [1e-320,320], [-1e-320,330],
  [Number.MIN_VALUE,324], [1.2345678901234567e-300,309], [1.7e308,-308],
  [2.675,2], [1.005,2], [-0.125,2], [0.285,2], [1234.5,-2], [-1234.5,-1],
  [999.5,0], [5e-10,9], [2.5,0], [-2.5,0], [123,-20], [1e300,5],
  [1e-20,16], [1e300,-16], [1e-300,-1], [1e308,16],
  [1234567890123445,-1], [1000000000000005,-1],
];
let failures = 0;
for (const [x,n] of fixed) {
  const p = productionRound(x,n), o = oracleRound(x,n);
  if (!same(p,o)) { failures++; console.error('FIXED MISMATCH', x,n,p,o); }
}

// Deterministic 64-bit xorshift generator; sample arbitrary finite binary64 values.
let state = 0x9e3779b97f4a7c15n;
function next64() {
  state ^= state >> 12n; state ^= (state << 25n) & 0xffffffffffffffffn; state ^= state >> 27n;
  return (state * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
}
const viewBuffer = new ArrayBuffer(8), view = new DataView(viewBuffer);
let tested = 0;
for (let i=0; i<10000; i++) {
  const bits = next64();
  view.setUint32(0, Number((bits >> 32n) & 0xffffffffn), false);
  view.setUint32(4, Number(bits & 0xffffffffn), false);
  const x = view.getFloat64(0, false);
  if (!Number.isFinite(x)) continue;
  const n = Number(next64() % 801n) - 400;
  const p = productionRound(x,n), o = oracleRound(x,n);
  tested++;
  if (!same(p,o)) {
    failures++;
    if (failures <= 10) console.error('RANDOM MISMATCH', x,n,p,o);
  }
}
console.log(JSON.stringify({fixedCases: fixed.length, randomCases: tested, mismatches: failures,
  subnormalToPrecision: (1e-320).toPrecision(15),
  subnormalM: '999988867182683', subnormalE: -335,
  tieCases: fixed.slice(-2).map(([x,n]) => ({x,n,result:productionRound(x,n)}))}, null, 2));
if (failures) process.exit(1);
