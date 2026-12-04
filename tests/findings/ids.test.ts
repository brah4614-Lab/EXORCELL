import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { findingId } from '../../src/findings/ids.ts';

describe('finding ID invariant (Requirement 8.5)', () => {
  it('is the first 16 lowercase hexadecimal characters of SHA-256 over the four identity fields', () => {
    const fields = ['range-ghost', 'Data Sheet', 'L51', 'short-range'];
    const expected = createHash('sha256').update(fields.join('\u001f')).digest('hex').slice(0, 16);
    const actual = findingId('range-ghost', 'Data Sheet', 'L51', 'short-range');
    expect(actual).toBe(expected);
    expect(actual).toMatch(/^[0-9a-f]{16}$/);
  });

  it('is deterministic and changes when any identity field changes', () => {
    const base = findingId('range-ghost', 'S', 'A1', 'short-range');
    expect(findingId('range-ghost', 'S', 'A1', 'short-range')).toBe(base);
    expect(new Set([
      base,
      findingId('imposter-cell', 'S', 'A1', 'short-range'),
      findingId('range-ghost', 'Other', 'A1', 'short-range'),
      findingId('range-ghost', 'S', 'A2', 'short-range'),
      findingId('range-ghost', 'S', 'A1', 'different-kind'),
    ]).size).toBe(5);
  });
});
