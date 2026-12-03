// Relative R1C1 pattern of a formula: references become offsets from the host cell,
// absolute parts stay absolute, function names are upper-case and whitespace is gone.
// Two cells share a pattern exactly when one formula is a fill-copy of the other.
import type { Node, RefPart } from './parser/ast.ts';

function part(p: RefPart, hostRow: number, hostCol: number): string {
  const r = p.absRow ? `R${p.row + 1}` : `R[${p.row - hostRow}]`;
  const c = p.absCol ? `C${p.col + 1}` : `C[${p.col - hostCol}]`;
  return r + c;
}

function sheetPrefix(sheet: string | undefined): string {
  return sheet === undefined ? '' : `'${sheet.replace(/'/g, "''")}'!`;
}

export function patternOf(node: Node, hostRow: number, hostCol: number): string {
  const p = (n: Node): string => patternOf(n, hostRow, hostCol);
  switch (node.type) {
    case 'num': return `N(${node.value})`;
    case 'str': return `S(${JSON.stringify(node.value)})`;
    case 'bool': return node.value ? 'TRUE' : 'FALSE';
    case 'err': return node.value;
    case 'ref': return sheetPrefix(node.sheet) + part(node, hostRow, hostCol);
    case 'range':
      return `${sheetPrefix(node.sheet)}${part(node.start, hostRow, hostCol)}:${part(node.end, hostRow, hostCol)}`;
    case 'unary': return `(${node.op}${p(node.arg)})`;
    case 'percent': return `(${p(node.arg)}%)`;
    case 'binary': return `(${p(node.left)}${node.op}${p(node.right)})`;
    case 'call': return `${node.name}(${node.args.map(p).join(',')})`;
    case 'unsupported': return `U[${node.reason}](${(node.args ?? []).map(p).join(',')})`;
  }
}
