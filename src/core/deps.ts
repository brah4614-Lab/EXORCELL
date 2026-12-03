// Dependency graph: precedents of each formula cell and the dependents closure of a set
// of cells, used to limit recomputation to the cells a change can affect.
import { rangeBounds } from './a1.ts';
import type { WorkbookView } from './model.ts';
import type { Node } from './parser/ast.ts';
import { cellKey } from './evaluator/evaluator.ts';

export interface CellAddr { readonly sheet: string; readonly row: number; readonly col: number }

interface RefArea { sheet: string; r0: number; r1: number; c0: number; c1: number }

function areasOf(node: Node, hostSheet: string, out: RefArea[]): void {
  switch (node.type) {
    case 'ref': {
      const s = node.sheet ?? hostSheet;
      out.push({ sheet: s, r0: node.row, r1: node.row, c0: node.col, c1: node.col });
      break;
    }
    case 'range': out.push({ sheet: node.sheet ?? hostSheet, ...rangeBounds(node) }); break;
    case 'unary': case 'percent': areasOf(node.arg, hostSheet, out); break;
    case 'binary': areasOf(node.left, hostSheet, out); areasOf(node.right, hostSheet, out); break;
    case 'call': node.args.forEach((a) => areasOf(a, hostSheet, out)); break;
    case 'unsupported': node.args?.forEach((a) => areasOf(a, hostSheet, out)); break;
    default: break;
  }
}

const COLUMN_BUCKET_MAX_WIDTH = 64;

export class DependencyGraph {
  /** Single-cell references: cell key -> readers. */
  readonly #points = new Map<string, CellAddr[]>();
  /** Narrow ranges bucketed per (sheet, column). */
  readonly #byColumn = new Map<string, { area: RefArea; addr: CellAddr }[]>();
  /** Wide ranges, checked individually. */
  readonly #wide: { area: RefArea; addr: CellAddr }[] = [];

  constructor(wb: WorkbookView) {
    for (const sheet of wb.sheets()) {
      for (const c of sheet.entries()) {
        if (!c.ast) continue;
        const areas: RefArea[] = [];
        areasOf(c.ast, sheet.name, areas);
        const addr = { sheet: sheet.name, row: c.row, col: c.col };
        for (const area of areas) {
          if (area.r0 === area.r1 && area.c0 === area.c1) {
            const k = cellKey(area.sheet, area.r0, area.c0);
            (this.#points.get(k) ?? this.#points.set(k, []).get(k)!).push(addr);
          } else if (area.c1 - area.c0 < COLUMN_BUCKET_MAX_WIDTH) {
            for (let col = area.c0; col <= area.c1; col++) {
              const k = `${area.sheet}\u0000${col}`;
              (this.#byColumn.get(k) ?? this.#byColumn.set(k, []).get(k)!).push({ area, addr });
            }
          } else {
            this.#wide.push({ area, addr });
          }
        }
      }
    }
  }

  /** Formula cells that read the given cell directly. */
  directDependents(a: CellAddr): CellAddr[] {
    const inside = (r: RefArea) => r.sheet === a.sheet && a.row >= r.r0 && a.row <= r.r1 && a.col >= r.c0 && a.col <= r.c1;
    const out = [...(this.#points.get(cellKey(a.sheet, a.row, a.col)) ?? [])];
    for (const e of this.#byColumn.get(`${a.sheet}\u0000${a.col}`) ?? []) if (inside(e.area)) out.push(e.addr);
    for (const e of this.#wide) if (inside(e.area)) out.push(e.addr);
    return out;
  }

  /**
   * All cells transitively affected by `changed` (including them), in an order where every
   * cell comes after the changed cells it depends on (breadth-first; cycles are cut).
   */
  dependentsClosure(changed: readonly CellAddr[]): CellAddr[] {
    const seen = new Set(changed.map((c) => cellKey(c.sheet, c.row, c.col)));
    const order: CellAddr[] = [...changed];
    for (let i = 0; i < order.length; i++) {
      for (const d of this.directDependents(order[i])) {
        const k = cellKey(d.sheet, d.row, d.col);
        if (!seen.has(k)) { seen.add(k); order.push(d); }
      }
    }
    return order;
  }
}
