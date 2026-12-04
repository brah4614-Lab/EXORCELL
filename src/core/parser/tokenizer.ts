// Formula tokenizer for the supported subset. Anything it cannot read becomes
// a 'bad' token, which the parser turns into an Unsupported node.
import { ERROR_CODES, type ErrorCode } from './ast.ts';
import { hasNonZeroDecimalSignificand, MIN_WORKSHEET_NORMAL } from '../numericDomain.ts';

export type Token =
  | { t: 'num'; v: number; raw?: string }
  | { t: 'str'; v: string }
  | { t: 'err'; v: ErrorCode }
  | { t: 'op'; v: string }
  | { t: ',' | '(' | ')' | ':' | '{' | '}' }
  | { t: 'word'; v: string; sheet?: string }
  | { t: 'bad'; v: string };

const NUM_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const WORD_RE = /^[A-Za-z_\\$][A-Za-z0-9_.$\\]*/;

export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let pendingSheet: string | undefined;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') { i++; continue; }
    const rest = src.slice(i);

    if (ch === '"') {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) return [...out, { t: 'bad', v: 'unterminated-string' }];
        if (src[j] === '"') {
          if (src[j + 1] === '"') { s += '"'; j += 2; continue; }
          break;
        }
        s += src[j++];
      }
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (ch === "'") {
      // Quoted sheet name: 'My Sheet'!A1
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) return [...out, { t: 'bad', v: 'unterminated-sheet-name' }];
        if (src[j] === "'") {
          if (src[j + 1] === "'") { s += "'"; j += 2; continue; }
          break;
        }
        s += src[j++];
      }
      if (src[j + 1] !== '!') return [...out, { t: 'bad', v: 'bad-sheet-reference' }];
      if (s.includes('[')) return [...out, { t: 'bad', v: 'external-link' }];
      pendingSheet = s;
      i = j + 2;
      continue;
    }
    if (ch === '#') {
      const code = ERROR_CODES.find((c) => rest.toUpperCase().startsWith(c));
      if (!code) return [...out, { t: 'bad', v: 'unknown-error-literal' }];
      out.push({ t: 'err', v: code });
      i += code.length;
      continue;
    }
    if (ch === '[') return [...out, { t: 'bad', v: 'external-link' }];
    if (ch === '@') return [...out, { t: 'bad', v: 'implicit-intersection' }];
    const num = NUM_RE.exec(rest);
    if (num && !/^[A-Za-z_]/.test(rest.slice(num[0].length))) {
      const v = Number(num[0]);
      // Excel cannot store a numeric literal beyond the binary64 range (e.g. 1E+400).
      if (!Number.isFinite(v)) return [...out, { t: 'bad', v: 'number-out-of-range' }];
      // Preserve the source lexeme only when a non-zero decimal literal falls below
      // the worksheet range. Its unary sign must be applied before canonicalization.
      const underflowsInWorksheet = hasNonZeroDecimalSignificand(num[0])
        && (v === 0 || Math.abs(v) < MIN_WORKSHEET_NORMAL);
      out.push(underflowsInWorksheet ? { t: 'num', v, raw: num[0] } : { t: 'num', v });
      i += num[0].length;
      continue;
    }
    const word = WORD_RE.exec(rest);
    if (word) {
      const w = word[0];
      if (src[i + w.length] === '!') {
        if (pendingSheet !== undefined) return [...out, { t: 'bad', v: 'bad-sheet-reference' }];
        pendingSheet = w;
        i += w.length + 1;
        continue;
      }
      out.push(pendingSheet !== undefined ? { t: 'word', v: w, sheet: pendingSheet } : { t: 'word', v: w });
      pendingSheet = undefined;
      i += w.length;
      continue;
    }
    if (pendingSheet !== undefined) return [...out, { t: 'bad', v: 'bad-sheet-reference' }];
    const two = rest.slice(0, 2);
    if (two === '<>' || two === '<=' || two === '>=') { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/^&=<>%'.includes(ch)) { out.push({ t: 'op', v: ch }); i++; continue; }
    if (ch === ',' || ch === '(' || ch === ')' || ch === ':' || ch === '{' || ch === '}') {
      out.push({ t: ch });
      i++;
      continue;
    }
    return [...out, { t: 'bad', v: `unexpected-character` }];
  }
  if (pendingSheet !== undefined) out.push({ t: 'bad', v: 'bad-sheet-reference' });
  return out;
}
