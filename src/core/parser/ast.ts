// Formula AST. Unsupported constructs are explicit typed nodes, never exceptions.

export type ErrorCode = '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#N/A' | '#NUM!' | '#NULL!';

export const ERROR_CODES: readonly ErrorCode[] = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#NULL!'];

export interface RefPart {
  readonly row: number;
  readonly col: number;
  readonly absRow: boolean;
  readonly absCol: boolean;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '>' | '<=' | '>=';

export type Node =
  | { readonly type: 'num'; readonly value: number; readonly raw?: string }
  | { readonly type: 'str'; readonly value: string }
  | { readonly type: 'bool'; readonly value: boolean }
  | { readonly type: 'err'; readonly value: ErrorCode }
  | ({ readonly type: 'ref'; readonly sheet?: string } & RefPart)
  | { readonly type: 'range'; readonly sheet?: string; readonly start: RefPart; readonly end: RefPart }
  | { readonly type: 'unary'; readonly op: '-' | '+'; readonly arg: Node }
  | { readonly type: 'percent'; readonly arg: Node }
  | { readonly type: 'binary'; readonly op: BinaryOp; readonly left: Node; readonly right: Node }
  | { readonly type: 'call'; readonly name: string; readonly args: readonly Node[] }
  | { readonly type: 'unsupported'; readonly reason: string; readonly args?: readonly Node[] };

export const SUPPORTED_FUNCTIONS: ReadonlySet<string> = new Set([
  'SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'IF', 'IFERROR', 'ROUND', 'ABS', 'AND', 'OR', 'NOT',
]);

export const AGGREGATE_FUNCTIONS: ReadonlySet<string> = new Set(['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA']);

/** Unsupported nodes reachable anywhere in the tree (syntactic, not path-sensitive). */
export function collectUnsupported(node: Node, out: string[] = []): string[] {
  switch (node.type) {
    case 'unsupported':
      out.push(node.reason);
      node.args?.forEach((a) => collectUnsupported(a, out));
      break;
    case 'unary':
    case 'percent':
      collectUnsupported(node.arg, out);
      break;
    case 'binary':
      collectUnsupported(node.left, out);
      collectUnsupported(node.right, out);
      break;
    case 'call':
      node.args.forEach((a) => collectUnsupported(a, out));
      break;
    default:
      break;
  }
  return out;
}
