// Shared helpers: recognising aggregate formulas over a single 1-D range on the same sheet.
import { rangeBounds } from '../core/a1.ts';
import type { CellModel } from '../core/model.ts';
import { AGGREGATE_FUNCTIONS, type Node, type RefPart } from '../core/parser/ast.ts';

export interface AggregateInfo {
  readonly fn: string;
  readonly start: RefPart;
  readonly end: RefPart;
  readonly r0: number;
  readonly r1: number;
  readonly c0: number;
  readonly c1: number;
  /** 'v' = one column, 'h' = one row, null = single cell or 2-D. */
  readonly axis: 'v' | 'h' | null;
}

/** Root call is SUM/AVERAGE/MIN/MAX/COUNT/COUNTA with exactly one range argument on the host sheet. */
export function aggregateOf(cell: CellModel | undefined, hostSheet: string): AggregateInfo | null {
  const ast: Node | undefined = cell?.ast;
  if (!ast || ast.type !== 'call' || !AGGREGATE_FUNCTIONS.has(ast.name) || ast.args.length !== 1) return null;
  const arg = ast.args[0];
  if (arg.type !== 'range' || (arg.sheet !== undefined && arg.sheet !== hostSheet)) return null;
  const b = rangeBounds(arg);
  const axis = b.c0 === b.c1 && b.r1 > b.r0 ? 'v' : b.r0 === b.r1 && b.c1 > b.c0 ? 'h' : null;
  return { fn: ast.name, start: arg.start, end: arg.end, ...b, axis };
}

/** True when the aggregate's range overlaps the given rectangle. */
export function overlaps(a: AggregateInfo, r0: number, r1: number, c0: number, c1: number): boolean {
  return a.r0 <= r1 && a.r1 >= r0 && a.c0 <= c1 && a.c1 >= c0;
}
