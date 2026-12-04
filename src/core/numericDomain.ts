/**
 * Shared Excel worksheet numeric domain.
 *
 * Keep this module dependency-free: the tokenizer and workbook model both use it.
 */
export const MIN_WORKSHEET_NORMAL = 2.22507385850721e-308;

/** Non-zero subnormal worksheet values become +0; exact IEEE -0 is preserved. */
export function canonicalNumber(x: number): number {
  return x !== 0 && Math.abs(x) < MIN_WORKSHEET_NORMAL ? 0 : x;
}

/** Whether the decimal significand contains a non-zero digit (the exponent is irrelevant). */
export function hasNonZeroDecimalSignificand(text: string): boolean {
  const significand = text.trim().split(/[eE]/, 1)[0];
  return /[1-9]/.test(significand);
}
