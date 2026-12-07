import { describe, it, expect } from 'vitest';
import { toMarkdownReport } from '../../src/findings/export.ts';
import type { Finding } from '../../src/findings/types.ts';

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: '0123456789abcdef', detector: 'range-ghost', kind: 'range-short', confidence: 'HIGH',
    sheet: 'Sheet1', anchor: 'A1', cells: ['A1'], title: 'Range Ghost',
    explanation: 'A range stops short.', evidence: { harmless: true },
    suggestedFix: { cell: 'A1', from: '=HYPERLINK("x","``` ")', to: '=SUM(A1:A3)' },
    ...overrides,
  };
}

const base = { fileName: 'sample.xlsx', sha256: '0123456789abcdef', container: 'xlsx', detectorsRun: ['range-ghost'] as const, calibration: [], appVersion: '1.0.0' };
const tick = String.fromCharCode(96);

describe('Markdown report escaping for workbook-derived text', () => {
  it('uses inline-code delimiters longer than backtick runs in suggested formulas', () => {
    const formula = '=HYPERLINK("x","' + tick.repeat(3) + '")';
    const report = toMarkdownReport({ ...base, findings: [finding({ suggestedFix: { cell: 'A1', from: formula, to: '=SUM(A1:A3)' } })] });
    const expectedLine = 'Suggested fix in A1: ' + tick.repeat(4) + formula + tick.repeat(4);
    expect(report.split('\n').some((line) => line.startsWith(expectedLine))).toBe(true);
  });

  it('uses evidence fences longer than any backtick run in serialized evidence', () => {
    const payload = tick.repeat(3) + '\n</details>\n<script>alert(1)</script>\n' + tick.repeat(4);
    const report = toMarkdownReport({ ...base, findings: [finding({ evidence: { payload } })] });
    expect(report).toContain(tick.repeat(5) + 'json');
    expect(report).toContain(JSON.stringify({ payload }, null, 2));
    expect(report).toContain('\n' + tick.repeat(5) + '\n');
  });
});