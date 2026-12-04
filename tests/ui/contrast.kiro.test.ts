// @vitest-environment node
// K2: WCAG 2.1 AA colour contrast (1.4.3, normal text, >= 4.5:1) for the haunted theme.
// Reads src/ui/theme.css as text; no DOM, no browser APIs, no dependencies.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const TEXT_PROPS = [
  '--ghost',
  '--imposter',
  '--wraith',
  '--confirmed',
  '--high',
  '--medium',
  '--note',
  '--ember',
  '--muted',
  '--focus',
] as const;
const BG_PROPS = ['--bg', '--panel', '--panel-2'] as const;
const THRESHOLD = 4.5;

const css = readFileSync(resolve(__dirname, '../../src/ui/theme.css'), 'utf8');

/** Returns the body of the first top-level `:root { ... }` block, or null. */
function rootBlock(source: string): string | null {
  const m = /(?:^|[^\w-]):root\s*\{([^{}]*)\}/.exec(source);
  return m ? m[1] : null;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Declaration matcher: `--name :` at a declaration start (after `{`, `;` or whitespace). */
function declRe(prop: string): RegExp {
  return new RegExp(`(?:^|[{;\\s])${escapeRe(prop)}\\s*:\\s*([^;}]*)`, 'g');
}

const root = rootBlock(css);

function extract(prop: string): string {
  if (root === null) throw new Error(':root block not found in src/ui/theme.css');
  const inRoot = [...root.matchAll(declRe(prop))];
  const anywhere = [...css.matchAll(declRe(prop))];
  if (inRoot.length === 0) throw new Error(`${prop} is missing from :root`);
  if (inRoot.length > 1) throw new Error(`${prop} is declared ${inRoot.length} times in :root`);
  if (anywhere.length !== 1) {
    throw new Error(`${prop} is declared ${anywhere.length} times in the file; expected exactly once, inside :root`);
  }
  const value = inRoot[0][1].trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`${prop} is not a #RRGGBB colour: "${value}"`);
  return value.toLowerCase();
}

// --- WCAG 2.x formulas -------------------------------------------------------
function channelToLinear(channel8bit: number): number {
  const c = channel8bit / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const r = channelToLinear(parseInt(hex.slice(1, 3), 16));
  const g = channelToLinear(parseInt(hex.slice(3, 5), 16));
  const b = channelToLinear(parseInt(hex.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

// --- Extraction (done once; failures surface in the dedicated tests below) ---
const colours = new Map<string, string>();
const extractionErrors: string[] = [];
for (const prop of [...TEXT_PROPS, ...BG_PROPS]) {
  try {
    colours.set(prop, extract(prop));
  } catch (e) {
    extractionErrors.push((e as Error).message);
  }
}

function ratioFor(text: string, bg: string): number {
  const t = colours.get(text);
  const b = colours.get(bg);
  if (t === undefined || b === undefined) {
    throw new Error(`cannot compute ${text} on ${bg}: colour was not extracted`);
  }
  return contrastRatio(t, b);
}

function buildTable(): { table: string; minText: string; minBg: string; min: number } {
  const w = 12;
  const pad = (s: string): string => s.padEnd(w);
  const lines = [pad('text \\ bg') + BG_PROPS.map((b) => pad(`${b} ${colours.get(b)}`.padEnd(w + 8))).join('')];
  let min = Infinity;
  let minText = '';
  let minBg = '';
  for (const t of TEXT_PROPS) {
    const cells = BG_PROPS.map((b) => {
      const r = ratioFor(t, b);
      if (r < min) {
        min = r;
        minText = t;
        minBg = b;
      }
      return r.toFixed(2).padEnd(w + 8);
    });
    lines.push(pad(`${t}`) + cells.join('') + ` ${colours.get(t)}`);
  }
  return { table: lines.join('\n'), minText, minBg, min };
}

describe('theme.css extraction', () => {
  it('finds the :root block', () => {
    expect(root, ':root block not found').not.toBeNull();
  });

  it.each([...TEXT_PROPS, ...BG_PROPS])('%s is declared once, in :root, as #RRGGBB', (prop) => {
    expect(() => extract(prop)).not.toThrow();
  });

  it('extracted all 13 required colours', () => {
    expect(extractionErrors).toEqual([]);
    expect(colours.size).toBe(TEXT_PROPS.length + BG_PROPS.length);
  });
});

describe('WCAG formulas (self-check)', () => {
  it('black on white is 21:1 and identical colours are 1:1', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 10);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 10);
  });
});

describe('WCAG 2.1 AA contrast >= 4.5:1 (10 text colours x 3 backgrounds)', () => {
  it('prints the full ratio table', () => {
    const { table, minText, minBg, min } = buildTable();
    const out = [
      'K2 contrast ratios (values read from src/ui/theme.css)',
      table,
      `MINIMUM: ${minText} (${colours.get(minText)}) on ${minBg} (${colours.get(minBg)}) = ${min.toFixed(2)}:1 (required ${THRESHOLD}:1)`,
    ].join('\n');
    console.log(out);
    expect(min).toBeGreaterThanOrEqual(THRESHOLD);
  });

  for (const text of TEXT_PROPS) {
    for (const bg of BG_PROPS) {
      it(`${text} on ${bg} has contrast ratio >= ${THRESHOLD}:1`, () => {
        const ratio = ratioFor(text, bg);
        expect(
          ratio,
          `${text} ${colours.get(text)} on ${bg} ${colours.get(bg)} = ${ratio.toFixed(2)}:1, required ${THRESHOLD}:1`,
        ).toBeGreaterThanOrEqual(THRESHOLD);
      });
    }
  }
});
