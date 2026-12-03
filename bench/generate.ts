// Seeded synthetic workbook generator with planted bugs and machine-readable ground truth.
// Clean structure: tables with a header row, numeric data columns, derived formula columns,
// and a totals row of sibling aggregates. Distractors that must NOT be reported are included
// on purpose: totals directly under data, blank-row separators, text interruptions, sparse
// formulas among constants and data ending just below a format limit.
import { addr } from '../src/core/a1.ts';
import type { CellInput, ContainerType } from '../src/core/model.ts';
import { mulberry32 } from '../src/demo/replicas.ts';
import type { GroundTruth } from './groundTruth.ts';

export const GENERATOR_VERSION = '1.1.0';

export interface BenchWorkbook {
  readonly id: string;
  readonly container: ContainerType;
  readonly sheets: { name: string; cells: CellInput[] }[];
  readonly truth: GroundTruth[];
  /**
   * Imposter Cell expectations dropped because, once every bug was planted, the run no longer
   * meets the documented rule (majority pattern shared by >= 2/3 of the run's formulas and by
   * >= 2 cells; a typed number needs majority-pattern formulas within 2 cells on both sides).
   * Reported separately by the runner so the exclusion stays visible.
   */
  readonly ineligible: GroundTruth[];
  readonly planted: string[];
}

/** Cells changed by planted bugs, keyed "sheet|row,col". */
type Modified = Map<string, 'formula' | 'const'>;
const mk = (sheet: string, row: number, col: number) => `${sheet}|${row},${col}`;

interface Expectation { readonly truth: GroundTruth; readonly eligible: (m: Modified) => boolean }

/** Majority check for a derived column: header + data rows; the totals row ends the run. */
function columnRunOk(t: Table, col: number, m: Modified): boolean {
  const n = t.lastData - t.firstData + 1;
  let consts = 0;
  let wrong = 0;
  for (let row = t.firstData; row <= t.lastData; row++) {
    const v = m.get(mk(t.sheet, row, col));
    if (v === 'const') consts++;
    if (v === 'formula') wrong++;
  }
  const formulas = n - consts;
  const shared = formulas - wrong;
  return formulas * 3 >= (n + 1) * 2 && shared >= 2 && shared * 3 >= formulas * 2;
}

type Rand = () => number;
const int = (r: Rand, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const L = (c: number) => addr(0, c).replace(/\d+$/, '');

interface Table {
  sheet: string;
  top: number; // header row (0-based)
  firstData: number;
  lastData: number;
  dataCols: number[];
  derivedCols: { col: number; kind: 'mul' | 'add' }[];
  totalsRow: number;
  totalFn: string;
}

/** Writes a table into `cells` (a map keyed by "row,col"); returns its layout. */
function buildTable(r: Rand, sheet: string, cells: Map<string, CellInput>, top: number, left: number): Table {
  const nData = int(r, 2, 5);
  const nRows = int(r, 6, 40);
  const dataCols = Array.from({ length: nData }, (_, i) => left + 1 + i);
  const derivedCount = int(r, 1, 2);
  const derivedCols = Array.from({ length: derivedCount }, (_, i) => ({ col: left + 1 + nData + i, kind: pick(r, ['mul', 'add'] as const) }));
  const put = (row: number, col: number, c: Omit<CellInput, 'row' | 'col'>) => cells.set(`${row},${col}`, { row, col, ...c });
  put(top, left, { value: 'Item' });
  dataCols.forEach((c, i) => put(top, c, { value: `Value ${i + 1}` }));
  derivedCols.forEach((d, i) => put(top, d.col, { value: `Derived ${i + 1}` }));
  const firstData = top + 1;
  const lastData = top + nRows;
  for (let row = firstData; row <= lastData; row++) {
    put(row, left, { value: `Row ${row - top}` });
    const vals = dataCols.map(() => int(r, 1, 999));
    dataCols.forEach((c, i) => put(row, c, { value: vals[i] }));
    for (const d of derivedCols) {
      const a = `${L(dataCols[0])}${row + 1}`;
      const b = `${L(dataCols[1])}${row + 1}`;
      put(row, d.col, d.kind === 'mul' ? { value: vals[0] * vals[1], formula: `${a}*${b}` } : { value: vals[0] + vals[1], formula: `${a}+${b}` });
    }
  }
  // Totals row: directly below the data (distractor) or after a blank separator row.
  const totalsRow = lastData + int(r, 1, 2);
  const totalFn = pick(r, ['SUM', 'SUM', 'AVERAGE', 'MAX']);
  put(totalsRow, left, { value: 'Total' });
  for (const c of [...dataCols, ...derivedCols.map((d) => d.col)]) {
    const range = `${L(c)}${firstData + 1}:${L(c)}${lastData + 1}`;
    put(totalsRow, c, { value: 0, formula: `${totalFn}(${range})` });
  }
  return { sheet, top, firstData, lastData, dataCols, derivedCols, totalsRow, totalFn };
}

function sparseDistractor(r: Rand, cells: Map<string, CellInput>, top: number, col: number): void {
  // A column of constants with formulas at both ends: density < 2/3, must not raise imposters.
  const n = int(r, 6, 12);
  for (let i = 0; i < n; i++) {
    const row = top + i;
    const isF = i === 0 || i === n - 1;
    cells.set(`${row},${col}`, isF ? { row, col, value: 0, formula: `${L(col - 1)}${row + 1}*2` } : { row, col, value: int(r, 1, 50) });
  }
}

type Bug = 'range-ghost' | 'imposter-inconsistent' | 'imposter-hardcoded' | 'truncation';

function plantRangeGhost(r: Rand, t: Table, cells: Map<string, CellInput>, truth: GroundTruth[], exp: Expectation[], mod: Modified): string {
  const cols = [...t.dataCols, ...t.derivedCols.map((d) => d.col)];
  const col = pick(r, cols);
  const n = t.lastData - t.firstData + 1;
  const k = int(r, 1, Math.min(3, n - 2));
  const atEnd = r() < 0.7;
  const s = atEnd ? t.firstData : t.firstData + k;
  const e = atEnd ? t.lastData - k : t.lastData;
  const cell = cells.get(`${t.totalsRow},${col}`)!;
  cells.set(`${t.totalsRow},${col}`, { ...cell, formula: `${t.totalFn}(${L(col)}${s + 1}:${L(col)}${e + 1})` });
  const anchor = addr(t.totalsRow, col);
  truth.push({ detector: 'range-ghost', sheet: t.sheet, cell: anchor });
  mod.set(mk(t.sheet, t.totalsRow, col), 'formula');
  // The totals row is itself a run of sibling aggregates; a shortened range also breaks the
  // row's copied pattern, so Imposter Cell is expected to flag the same cell, provided the
  // unchanged totals still hold the 2/3 majority once all bugs are planted.
  exp.push({
    truth: { detector: 'imposter-cell', sheet: t.sheet, cell: anchor },
    eligible: (m) => {
      const shared = cols.filter((c) => !m.has(mk(t.sheet, t.totalsRow, c))).length;
      return shared >= 2 && shared * 3 >= cols.length * 2;
    },
  });
  return `range-ghost ${t.sheet}!${anchor} (${atEnd ? 'end' : 'start'} -${k})`;
}

function plantImposter(r: Rand, t: Table, cells: Map<string, CellInput>, exp: Expectation[], mod: Modified, hard: boolean): string | null {
  const d = pick(r, t.derivedCols);
  const n = t.lastData - t.firstData + 1;
  if (n < 4) return null;
  const row = int(r, t.firstData + 1, t.lastData - 1);
  const key = `${row},${d.col}`;
  const cell = cells.get(key)!;
  if (hard) {
    cells.set(key, { row, col: d.col, value: cell.value });
  } else {
    const a = `${L(t.dataCols[0])}${row + 1}`;
    const wrong = `${L(t.dataCols[1])}${row + 2}`; // off-by-one row reference
    cells.set(key, { ...cell, formula: d.kind === 'mul' ? `${a}*${wrong}` : `${a}+${wrong}` });
  }
  mod.set(mk(t.sheet, row, d.col), hard ? 'const' : 'formula');
  const anchor = addr(row, d.col);
  exp.push({
    truth: { detector: 'imposter-cell', sheet: t.sheet, cell: anchor },
    eligible: (m) => {
      if (!columnRunOk(t, d.col, m)) return false;
      if (!hard) return true;
      // Nearest formula within 2 cells on each side must be an unchanged (majority) formula.
      const side = (dir: -1 | 1) => {
        for (let k = 1; k <= 2; k++) {
          const rr = row + dir * k;
          if (rr < t.firstData || rr > t.lastData) return false;
          const v = m.get(mk(t.sheet, rr, d.col));
          if (v === 'const') continue;
          return v === undefined;
        }
        return false;
      };
      return side(-1) && side(1);
    },
  });
  return `imposter-${hard ? 'hardcoded' : 'inconsistent'} ${t.sheet}!${anchor}`;
}

/** Cached values for totals: computed from the final ranges so calibration is consistent. */
function settleTotals(cells: Map<string, CellInput>): void {
  for (const c of cells.values()) {
    const m = c.formula && /^(SUM|AVERAGE|MAX)\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/.exec(c.formula);
    if (!m) continue;
    const col = c.col;
    const vals: number[] = [];
    for (let row = Number(m[3]) - 1; row <= Number(m[5]) - 1; row++) {
      const v = cells.get(`${row},${col}`)?.value;
      if (typeof v === 'number') vals.push(v);
    }
    const sum = vals.reduce((s, x) => s + x, 0);
    c.value = m[1] === 'SUM' ? sum : m[1] === 'AVERAGE' ? sum / vals.length : Math.max(...vals);
  }
}

function limitSheet(r: Rand, name: string, atLimit: boolean): { name: string; cells: CellInput[] } {
  const cells: CellInput[] = [{ row: 0, col: 0, value: 'Id' }, { row: 0, col: 1, value: 'Amount' }];
  const last = atLimit ? 65_535 : 65_535 - int(r, 1, 400);
  for (let row = last - int(r, 20, 120); row <= last; row++) {
    cells.push({ row, col: 0, value: `K${row}` }, { row, col: 1, value: int(r, 1, 999) });
  }
  return { name, cells };
}

export function generateWorkbook(seed: number, index: number, clean: boolean): BenchWorkbook {
  const r = mulberry32(seed * 1_000_003 + index);
  const truth: GroundTruth[] = [];
  const exp: Expectation[] = [];
  const mod: Modified = new Map();
  const planted: string[] = [];
  const nBugs = clean ? 0 : int(r, 1, 3);
  const bugs: Bug[] = Array.from({ length: nBugs }, () => pick(r, ['range-ghost', 'range-ghost', 'imposter-inconsistent', 'imposter-hardcoded', 'truncation'] as const));
  const wantsLimit = bugs.includes('truncation');
  const container: ContainerType = wantsLimit || r() < 0.25 ? 'xls' : 'xlsx';
  const sheets: { name: string; cells: CellInput[] }[] = [];
  const nSheets = int(r, 1, 2);
  const tables: Table[] = [];
  const maps: Map<string, CellInput>[] = [];
  for (let s = 0; s < nSheets; s++) {
    const name = `Sheet${s + 1}`;
    const cells = new Map<string, CellInput>();
    let top = int(r, 0, 3);
    const nTables = int(r, 1, 2);
    for (let t = 0; t < nTables; t++) {
      const table = buildTable(r, name, cells, top, int(r, 0, 2));
      tables.push(table);
      top = table.totalsRow + int(r, 2, 5);
    }
    if (r() < 0.5) sparseDistractor(r, cells, top + 2, int(r, 3, 6));
    maps.push(cells);
    sheets.push({ name, cells: [] });
  }
  for (const b of bugs) {
    const t = pick(r, tables);
    const cells = maps[sheets.findIndex((s) => s.name === t.sheet)];
    let note: string | null = null;
    if (b === 'range-ghost') note = plantRangeGhost(r, t, cells, truth, exp, mod);
    if (b === 'imposter-inconsistent') note = plantImposter(r, t, cells, exp, mod, false);
    if (b === 'imposter-hardcoded') note = plantImposter(r, t, cells, exp, mod, true);
    if (note) planted.push(note);
  }
  maps.forEach((m, i) => { settleTotals(m); sheets[i].cells = [...m.values()]; });
  if (container === 'xls') {
    const name = `Export${sheets.length + 1}`;
    const s = limitSheet(r, name, wantsLimit);
    sheets.push(s);
    if (wantsLimit) {
      truth.push({ detector: 'truncation', sheet: name, cell: 'A65536' });
      planted.push(`truncation ${name}!A65536`);
    }
  }
  const ineligible: GroundTruth[] = [];
  for (const e of exp) (e.eligible(mod) ? truth : ineligible).push(e.truth);
  // De-duplicate (two bugs can land on the same cell).
  const dedupe = (xs: GroundTruth[]) => {
    const seen = new Set<string>();
    return xs.filter((t) => { const k = `${t.detector}|${t.sheet}|${t.cell}`; if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const uniq = dedupe(truth);
  const keys = new Set(uniq.map((t) => `${t.detector}|${t.sheet}|${t.cell}`));
  return { id: `wb${String(index).padStart(3, '0')}`, container, sheets, truth: uniq, ineligible: dedupe(ineligible).filter((t) => !keys.has(`${t.detector}|${t.sheet}|${t.cell}`)), planted };
}

/** A dense sheet for the performance check (Requirement 13.2: 300,000 non-empty cells). */
export function denseSheet(seed: number, rows: number, cols: number): { name: string; cells: CellInput[] } {
  const r = mulberry32(seed);
  const cells: CellInput[] = [];
  for (let c = 0; c < cols; c++) cells.push({ row: 0, col: c, value: `C${c}` });
  for (let row = 1; row <= rows; row++) {
    for (let c = 0; c < cols - 2; c++) cells.push({ row, col: c, value: int(r, 1, 999) });
    // Row total directly after the data, then a derived column (the total ends the block).
    cells.push({ row, col: cols - 2, value: 0, formula: `SUM(A${row + 1}:${L(cols - 3)}${row + 1})` });
    cells.push({ row, col: cols - 1, value: 0, formula: `A${row + 1}*B${row + 1}` });
  }
  for (let c = 0; c < cols; c++) cells.push({ row: rows + 2, col: c, value: 0, formula: `SUM(${L(c)}2:${L(c)}${rows + 1})` });
  return { name: 'Dense', cells };
}
