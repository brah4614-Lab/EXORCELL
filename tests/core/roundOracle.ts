// Independent ROUND oracle (design.md, Property 17). It decodes binary64 into an exact
// rational and normalises with BigInt quotient/remainder; it never calls toPrecision or
// toExponential. Only the final Number(decimalString) conversion is shared with production.
// The worksheet boundary rule (subnormal -> +0) is applied to inputs and to non-zero results.

const MIN_NORMAL = 2.22507385850721e-308;

function decodeBinary64(absX: number): { num: bigint; den: bigint } {
  if (absX !== 0 && absX < MIN_NORMAL) return { num: 0n, den: 1n };
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, absX, false);
  const bits = (BigInt(view.getUint32(0, false)) << 32n) | BigInt(view.getUint32(4, false));
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0x000fffffffffffffn;
  const mantissa = expBits === 0 ? fraction : (1n << 52n) | fraction;
  const exp2 = expBits === 0 ? -1074n : BigInt(expBits - 1023 - 52);
  return exp2 >= 0n ? { num: mantissa * 2n ** exp2, den: 1n } : { num: mantissa, den: 2n ** -exp2 };
}

function normalizeTo15SigDigits(num: bigint, den: bigint): { coefficient: bigint; decimalExponent: number } {
  const P = 400n;
  const scaledFloor = (num * 10n ** P) / den;
  const floorLog10 = scaledFloor.toString().length - Number(P) - 1;
  const shift = 14 - floorLog10;
  const numerator = shift >= 0 ? num * 10n ** BigInt(shift) : num;
  const denominator = shift >= 0 ? den : den * 10n ** BigInt(-shift);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  let coefficient = 2n * remainder >= denominator ? quotient + 1n : quotient;
  let decimalExponent = floorLog10 - 14;
  if (coefficient === 10n ** 15n) {
    coefficient /= 10n;
    decimalExponent += 1;
  }
  return { coefficient, decimalExponent };
}

function flush(v: number): number {
  return v !== 0 && Math.abs(v) < MIN_NORMAL ? 0 : v;
}

export function oracleRound(xIn: number, nInput: number): number | '#VALUE!' | '#NUM!' {
  if (!Number.isFinite(xIn) || !Number.isFinite(nInput)) return '#VALUE!';
  const x = flush(xIn);
  if (x === 0) return x;
  const n = Math.trunc(nInput);
  if (Math.abs(x) >= 1e15 && n >= 0) return x;
  const sign = x < 0 ? -1 : 1;
  const { num, den } = decodeBinary64(Math.abs(x));
  const { coefficient, decimalExponent } = normalizeTo15SigDigits(num, den);
  const shift = decimalExponent + n;
  if (shift >= 0) {
    const digits = coefficient.toString();
    const value = Number(`${digits[0]}.${digits.slice(1)}e${decimalExponent + 14}`);
    return Number.isFinite(value) ? flush(sign * value) : '#NUM!';
  }
  if (shift <= -16) return sign < 0 ? -0 : 0;
  let k: bigint;
  if (shift === -15) {
    k = coefficient / 10n ** 14n >= 5n ? 1n : 0n;
  } else {
    const p = BigInt(-shift);
    const intPart = coefficient / 10n ** p;
    const firstDropped = (coefficient / 10n ** (p - 1n)) % 10n;
    k = firstDropped >= 5n ? intPart + 1n : intPart;
  }
  if (k === 0n) return sign < 0 ? -0 : 0;
  const digits = k.toString();
  const sig = digits.length === 1 ? digits : `${digits[0]}.${digits.slice(1)}`;
  const value = Number(`${sig}e${digits.length - 1 - n}`);
  if (!Number.isFinite(value)) return '#NUM!';
  if (value === 0 || value < MIN_NORMAL) return 0;
  return sign * value;
}
