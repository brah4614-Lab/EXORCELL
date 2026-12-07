// Formula text that SheetJS 0.20.3 builds while parsing legacy XLS (BIFF8 / BIFF5),
// modeled before SheetJS runs. This includes ordinary tokens, names, 3-D references and array data.
//
// stringify_formula() turns a 5-byte PtgName (15 in BIFF5) into the defined name's full text
// (supbooks.names[idx - 1].Name, up to 255 characters) and a 7-byte PtgNameX into an external
// name, or into get_ixti_raw()'s sheet-name string of an external SupBook (up to 65,535
// characters per name). Reproduced at 137a98b, each accepted by the byte-based Stage A budget
// and rejected only after the parse: 500 formulas of 1,300 PtgName tokens (3.9 MB) produced
// 166,399,500 characters; 2 formulas of 1,025 PtgNameX tokens (84 KB) produced 134,348,798.
// SheetJS resolves PtgExp only as the first token of a cell FORMULA. Stage A rejects PtgExp in
// NAME / SHRFMLA / ARRAY records and after the first formula token, preventing nested expansion chains.
//
// PtgRef3d / PtgArea3d (7 / 11 bytes) are stringified as get_ixti() + "!" + the reference, where
// get_ixti() quotes get_ixti_raw()'s sheet text (formula_quote_sheet_name(): "'" + doubled
// apostrophes + "'"). For an external SupBook that text is rgst[itab] (up to 65,535 characters,
// the declared count even when the record ends early). Reproduced at 5ff3866: one formula of 40
// 3-D tokens against a 65,535-apostrophe external sheet name (68 KB file) was charged 0 by Stage A
// and produced 5,243,119 characters in SheetJS before Stage B rejected it.
//
// PtgNameX's fallback emits one ";;" piece of the unquoted get_ixti_raw() text. Reproduced at
// 50d4053: an external SupBook that declares a 65,535-character rgst name it does not hold (3 KB
// file, 80 PtgNameX tokens) was estimated at 1,840 from the SupBook's byte length and produced
// 5,242,879 characters in SheetJS before Stage B rejected it. The fallback now uses the same
// XTI resolution and declared rgst counts as 3-D references.
//
// This module walks every rgce exactly as parse_Rgce() does, charges formula-token, array-constant,
// defined-name and 3-D-reference output at the point SheetJS stringifies it, follows PtgExp to the
// shared or array formula SheetJS will expand, and enforces the existing budgets before SheetJS:
//  - rendered formula text against FILE_LIMITS.maxFormulaCharacters (it is part of
//    the cell formula text Stage B counts; 3-D text is computed exactly from the BoundSheet names,
//    the SupBook rgst strings and the token bytes, so a workbook Stage B accepts is not rejected);
//  - the token bytes SheetJS walks again for each PtgExp expansion against
//    BIFF_PREFLIGHT_LIMITS.maxFormulaBytes (independently of the existing per-record budget).
import { fixedFunctionArgCount, fixedFunctionFormulaChars, variableFunctionFormulaChars } from './biffFunctionText.ts';
import { BIFF_PREFLIGHT_LIMITS, FILE_LIMITS, InvalidArchive, LimitExceeded } from './limits.ts';

const fail = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };

/** XLSLblBuiltIn from SheetJS 0.20.3: names of built-in NAME records by their first character. */
const BUILT_IN_NAMES = [
  '_xlnm.Consolidate_Area', '_xlnm.Auto_Open', '_xlnm.Auto_Close', '_xlnm.Extract', '_xlnm.Database',
  '_xlnm.Criteria', '_xlnm.Print_Area', '_xlnm.Print_Titles', '_xlnm.Recorder', '_xlnm.Data_Form',
  '_xlnm.Auto_Activate', '_xlnm.Auto_Deactivate', '_xlnm.Sheet_Title', '_xlnm._FilterDatabase',
];
const LONGEST_BUILT_IN = Math.max(...BUILT_IN_NAMES.map((n) => n.length));
/** String(undefined): what SheetJS emits for a name entry without a Name. */
const UNDEFINED_TEXT = 9;
/** "SH33TJSERR1", "SH33TJSERR2", "SH33TJSERR3", "SH33TJSERRX", "SH33TJSERRY". */
const ERROR_TEXT = 11;

const MAX_NUMBER_TEXT = 24;
const ERROR_LENGTHS: readonly number[] = (() => {
  const lengths = Array(256).fill(16); // Conservative for unknown SH33TJSERR codes plus a numeric suffix.
  lengths[0x00] = 6; lengths[0x07] = 7; lengths[0x0f] = 8; lengths[0x17] = 5;
  lengths[0x1d] = 6; lengths[0x24] = 6; lengths[0x2a] = 4; lengths[0x2b] = 13;
  return lengths;
})();

/** Conservative formula-text length for one SheetJS 0.20.3 token. */
function tokenFormulaChars(p: Uint8Array, at: number, base: number | undefined, biff8: boolean): number {
  const id = byte(p, at);
  if (id === 0x18 && byte(p, at + 1) === 0x19) return 30; // PtgList -> Table<10 digits>[#<RT>]
  if (id === 0x19) return byte(p, at + 1) === 0x10 ? 5 : 0; // PtgAttrSum; spacing handled in walkRgce.

  // Classed tokens >= 0x20 must be classified using the resolved base opcode. Name / NameX
  // and 3-D references are charged by the separate name/XTI resolver below.
  if (id >= 0x20) {
    if (base === 0x20) return 0; // PtgArray output is charged from RgbExtra.
    if (base === 0x21) return fixedFunctionFormulaChars(u16(p, at + 1));
    if (base === 0x22) {
      const args = byte(p, at + 1) & 0x7f;
      const flags = byte(p, at + 3);
      const functionId = u16(p, at + 2) & 0x7fff;
      return variableFunctionFormulaChars(functionId, (flags & 0x80) !== 0, args);
    }
    if (base === 0x2a || base === 0x2b || base === 0x3c || base === 0x3d) return 5;
    if (base === 0x24) return refFormulaChars(p, at, biff8); // PtgRef is relative to the zero origin
    if (base === 0x2c) return MAX_CELL_TEXT; // PtgRefN shifts against the current formula cell
    if (base === 0x25) return areaFormulaChars(p, at, biff8); // PtgArea is relative to the zero origin
    if (base === 0x2d) return MAX_RANGE_TEXT; // PtgAreaN shifts against the current formula cell
    return 0; // Name, NameX, Ref3d and Area3d are accounted for separately.
  }

  switch (base) {
    case 0x03: case 0x04: case 0x05: case 0x06: case 0x07: case 0x08: case 0x09: case 0x0b: case 0x0d:
    case 0x0f: case 0x10: case 0x11: case 0x12: case 0x13: case 0x14: return 1;
    case 0x0a: case 0x0c: case 0x0e: return 2;
    case 0x15: return 2; // parentheses
    case 0x17: {
      const count = byte(p, at + 1);
      if (!Number.isFinite(count)) return 512;
      const wide = biff8 && byte(p, at + 2) !== 0;
      const textStart = biff8 ? at + 3 : at + 2;
      let quotes = 0;
      for (let i = 0; i < count; i++) if ((wide ? u16(p, textStart + 2 * i) : byte(p, textStart + i)) === 0x22) quotes++;
      return 2 + count + quotes;
    }
    case 0x1c: return ERROR_LENGTHS[byte(p, at + 1)] ?? 9;
    case 0x1d: return byte(p, at + 1) !== 0 ? 4 : 5;
    case 0x1e: return String(u16(p, at + 1)).length;
    case 0x1f: {
      if (at + 9 > p.length) return MAX_NUMBER_TEXT;
      return String(new DataView(p.buffer, p.byteOffset + at + 1, 8).getFloat64(0, true)).length;
    }
    default: return 0;
  }
}

/** A parsed rgce: what stringify_formula() reads from it. */
export interface Rgce {
  readonly bytes: number;
  readonly names: readonly number[];      // PtgName name indexes
  readonly namex: readonly number[];      // PtgNameX (ixti, name index) pairs, flattened
  readonly refs3d: readonly number[];     // PtgRef3d / PtgArea3d (ixti, reference characters) pairs, flattened
  readonly exp: readonly [number, number] | null; // first-token PtgExp (row, column)
  /** Upper-bound characters emitted by the ordinary BIFF formula tokens. */
  readonly textChars: number;
  /** Extra-data structures parsed by SheetJS's parse_RgbExtra, in token order. */
  readonly extras: readonly ('array' | 'mem-area')[];
  /** Offset where parse_RgbExtra starts after the Rgce parser finishes. */
  readonly extraStart: number;
}

interface NameEntry { readonly length: number | undefined; readonly xlfn: boolean }
interface SupBookGroup {
  readonly kind: number | null; readonly entries: NameEntry[];
  readonly parts?: Uint8Array[];   // the SupBook record and its CONTINUE data (slurp())
  sheets?: SheetText[];            // parse_SupBook()'s rgst, computed on first use
}
/** A sheet-name string as formula_quote_sheet_name() sees it. */
interface SheetText { readonly length: number; readonly quotes: number; readonly plain: boolean }
/** A BIFF8 supbooks.XTI entry: a parse_XTI() triple, or a string (parse_ExternSheet's issue-2907 path). */
type Xti = readonly [number, number, number] | 'string';
interface ArrayFormula { readonly r1: number; readonly r2: number; readonly c1: number; readonly c2: number; readonly rgce: Rgce }

const byte = (p: Uint8Array, at: number): number => (at >= 0 && at < p.length ? p[at] : NaN);
const u16 = (p: Uint8Array, at: number): number => byte(p, at) + byte(p, at + 1) * 256;
const u32 = (p: Uint8Array, at: number): number => u16(p, at) + u16(p, at + 2) * 65536;
const i16 = (p: Uint8Array, at: number): number => { const v = u16(p, at); return v >= 0x8000 ? v - 0x10000 : v; };

// ---- 3-D references (PtgRef3d / PtgArea3d) -----------------------------------------------------

/** A code unit formula_quote_sheet_name() leaves unquoted: /[\w\u4E00-\u9FFF\u3040-\u30FF]/. */
const plainUnit = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95
  || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff);
function textOf(s: string): SheetText {
  let quotes = 0; let plain = true;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c === 39) quotes++; if (!plainUnit(c)) plain = false; }
  return { length: s.length, quotes, plain };
}
const ERR_TEXT = textOf('SH33TJSERR1'); // also ERR2 / ERR3 / ERR4: 11 plain characters
const UNDEFINED = textOf('undefined');
const REF = textOf('#REF');
/** get_ixti_raw()'s "a:b" form (the ":" always makes it quoted). */
const range3d = (a: SheetText, b: SheetText): SheetText => ({ length: a.length + 1 + b.length, quotes: a.quotes + b.quotes, plain: false });
/** formula_quote_sheet_name(): unchanged, or "'" + apostrophes doubled + "'". */
const quoted = (t: SheetText): number => (t.plain ? t.length : t.length + 2 + t.quotes);

/** encode_col(): letters of a 0-based column. */
const colLetters = (c: number): number => (c < 26 ? 1 : c < 702 ? 2 : 3);
const digits = (n: number): number => String(n).length;
/** encode_cell_xls() of a cell address ("$" for each absolute part). */
const cellText = (r: number, c: number, cRel: number, rRel: number): number => (cRel ? 0 : 1) + colLetters(c) + (rRel ? 0 : 1) + digits(r + 1);
/** The longest A1 cell text ("$XFD$1048576") and range text: used when a token runs past its record. */
const MAX_CELL_TEXT = 12;
const MAX_RANGE_TEXT = 2 * MAX_CELL_TEXT + 1;

/**
 * Characters of the reference after "!" for a PtgRef3d (area = false) or PtgArea3d at `at`
 * (stringify_formula: encode_cell_xls(shift_cell_xls(loc, {s: {r: 0, c: 0}})) or
 * encode_range_xls(area)).
 */
function ref3dText(p: Uint8Array, at: number, area: boolean, biff8: boolean): number {
  if (biff8) {
    if (!area) {
      const r = u16(p, at + 3); const f = u16(p, at + 5);
      if (Number.isNaN(r + f)) return MAX_CELL_TEXT;
      return cellText(r, (f & 0x3fff) % 0x100, (f >> 14) & 1, (f >> 15) & 1); // column wraps below 0x100
    }
    const r1 = u16(p, at + 3); const r2 = u16(p, at + 5); const f1 = u16(p, at + 7); const f2 = u16(p, at + 9);
    if (Number.isNaN(r1 + r2 + f1 + f2)) return MAX_RANGE_TEXT;
    return rangeText(r1, f1 & 0x3fff, (f1 >> 14) & 1, (f1 >> 15) & 1, r2, f2 & 0x3fff, (f2 >> 14) & 1, (f2 >> 15) & 1);
  }
  // BIFF5: ixti(2) + 12 reserved bytes, then RgceLoc / RgceArea with the flags on the rows.
  if (!area) {
    const f = u16(p, at + 15); const c = byte(p, at + 17);
    if (Number.isNaN(f + c)) return MAX_CELL_TEXT;
    return cellText(f & 0x3fff, c, (f >> 14) & 1, (f >> 15) & 1);
  }
  const f1 = u16(p, at + 15); const f2 = u16(p, at + 17); const c1 = byte(p, at + 19); const c2 = byte(p, at + 20);
  if (Number.isNaN(f1 + f2 + c1 + c2)) return MAX_RANGE_TEXT;
  return rangeText(f1 & 0x3fff, c1, (f1 >> 14) & 1, (f1 >> 15) & 1, f2 & 0x3fff, c2, (f2 >> 14) & 1, (f2 >> 15) & 1);
}

/** encode_range_xls() for BIFF5/8 (the whole-column form needs a row SheetJS cannot read here). */
function rangeText(r1: number, c1: number, cRel1: number, rRel1: number, r2: number, c2: number, cRel2: number, rRel2: number): number {
  if (c1 === 0 && !cRel1 && c2 === 0xff && !cRel2) return (rRel1 ? 0 : 1) + digits(r1 + 1) + 1 + (rRel2 ? 0 : 1) + digits(r2 + 1);
  return cellText(r1, c1, cRel1, rRel1) + 1 + cellText(r2, c2, cRel2, rRel2);
}

/** Formula text for PtgRef using SheetJS's BIFF5 / BIFF8 coordinate layout (zero-origin shift). */
function refFormulaChars(p: Uint8Array, at: number, biff8: boolean): number {
  if (biff8) {
    const r = u16(p, at + 1); const f = u16(p, at + 3);
    if (Number.isNaN(r + f)) return MAX_CELL_TEXT;
    return cellText(r, (f & 0x3fff) % 0x100, (f >> 14) & 1, (f >> 15) & 1);
  }
  const f = u16(p, at + 1); const c = byte(p, at + 3);
  if (Number.isNaN(f + c)) return MAX_CELL_TEXT;
  return cellText(f & 0x3fff, c, (f >> 14) & 1, (f >> 15) & 1);
}

/** Formula text for PtgArea / PtgAreaN using SheetJS's BIFF5 / BIFF8 coordinate layout. */
function areaFormulaChars(p: Uint8Array, at: number, biff8: boolean): number {
  if (biff8) {
    const r1 = u16(p, at + 1); const r2 = u16(p, at + 3); const f1 = u16(p, at + 5); const f2 = u16(p, at + 7);
    if (Number.isNaN(r1 + r2 + f1 + f2)) return MAX_RANGE_TEXT;
    return rangeText(r1, (f1 & 0x3fff) % 0x100, (f1 >> 14) & 1, (f1 >> 15) & 1,
      r2, (f2 & 0x3fff) % 0x100, (f2 >> 14) & 1, (f2 >> 15) & 1);
  }
  const f1 = u16(p, at + 1); const f2 = u16(p, at + 3); const c1 = byte(p, at + 5); const c2 = byte(p, at + 6);
  if (Number.isNaN(f1 + f2 + c1 + c2)) return MAX_RANGE_TEXT;
  return rangeText(f1 & 0x3fff, c1, (f1 >> 14) & 1, (f1 >> 15) & 1,
    f2 & 0x3fff, c2, (f2 >> 14) & 1, (f2 >> 15) & 1);
}

/**
 * parse_SupBook() over SheetJS's merged record (slurp(): the record followed by its CONTINUE data;
 * XLUnicodeString characters re-read their width byte at each CONTINUE boundary): the rgst sheet
 * names. A string that runs past the merged data still has its declared count of characters
 * (SheetJS reads U+0000 there).
 */
function supBookSheets(parts: readonly Uint8Array[]): SheetText[] {
  let total = 0; const bounds = new Set<number>();
  for (const q of parts) { bounds.add(total); total += q.length; }
  const b = new Uint8Array(total); let at = 0;
  for (const q of parts) { b.set(q, at); at += q.length; }
  const r8 = (i: number): number => (i < total ? b[i] : 0);
  let l = 4;
  const chars = (n: number): SheetText => {
    let wide = r8(l) !== 0; l++;
    let length = 0; let quotes = 0; let plain = true;
    for (; length < n; length++) {
      if (l >= total) { if (length < n) plain = false; length = n; break; } // U+0000 to the end
      while (bounds.has(l) && l < total) { wide = b[l] !== 0; l++; }
      const c = wide ? r8(l) | (r8(l + 1) << 8) : r8(l);
      l += wide ? 2 : 1;
      if (c === 39) quotes++;
      if (!plainUnit(c)) plain = false;
    }
    return { length, quotes, plain };
  };
  chars(r8(2) | (r8(3) << 8)); // virtPath
  const rgst: SheetText[] = [];
  while (total > l) {
    const n = r8(l) | (r8(l + 1) << 8); l += 2;
    if (n === 0) { l++; rgst.push({ length: 0, quotes: 0, plain: true }); } else rgst.push(chars(n));
  }
  return rgst;
}

/** parse_BIFF5ExternSheet(): the ShortXLUnicodeString (cch incremented before a 0x03 marker, which is then dropped). */
function biff5ExternSheet(p: Uint8Array): SheetText {
  const marker = byte(p, 1) === 0x03;
  const cch = ((Number.isNaN(byte(p, 0)) ? 0 : p[0]) + (marker ? 1 : 0)) & 0xff;
  let length = 0; let quotes = 0; let plain = true;
  for (let i = marker ? 1 : 0; i < cch; i++) { // characters at p[1 + i]; U+0000 past the record
    const c = 1 + i < p.length ? p[1 + i] : 0;
    length++;
    if (c === 39) quotes++;
    if (!plainUnit(c)) plain = false; // a byte >= 0x80 is assumed quoted (exact for Latin-1)
  }
  return { length, quotes, plain };
}

/** PtgTypes / PtgDupes from SheetJS 0.20.3: base token for an id, or undefined (parsenoop). */
function baseToken(id: number): number | undefined {
  if (id >= 0x01 && id <= 0x17) return id;
  if (id >= 0x1a && id <= 0x2f) return id;
  if (id >= 0x39 && id <= 0x3d) return id;
  if (id >= 0x40 && id <= 0x7d) {
    const low = id & 0x1f;
    if (low <= 0x0f) return 0x20 + low;           // 0x40-0x4F / 0x60-0x6F -> 0x20-0x2F
    if (low === 0x18) return 0x22;                // 0x58 / 0x78 -> PtgFuncVar
    if (low >= 0x19 && low <= 0x1d) return 0x20 + low; // 0x59-0x5D / 0x79-0x7D -> 0x39-0x3D
  }
  return undefined; // incl. 0xFF ({} without a parser) and unknown ids
}

/**
 * Bytes one token consumes in parse_Rgce() (SheetJS 0.20.3, BIFF8 or BIFF5), or null when SheetJS
 * calls parsenoop() for it, which consumes the rest of the rgce.
 */
function tokenSize(p: Uint8Array, at: number, biff8: boolean): number | null {
  const id = p[at];
  if (id === 0x18) {
    const sub = byte(p, at + 1);
    if (sub === 0x01 || sub === 0x02 || sub === 0x03 || sub === 0x06 || sub === 0x07 || sub === 0x0a || sub === 0x0b
      || sub === 0x0d || sub === 0x0f || sub === 0x10 || sub === 0x1d) return 6;
    if (sub === 0x19) return 14; // PtgList
    return null;
  }
  if (id === 0x19) {
    const sub = byte(p, at + 1);
    if (sub === 0x04) { // PtgAttrChoose: 2 + offset(2) + (offset + 1) x 2
      const offset = u16(p, at + 2);
      return 4 + (offset >= 0 ? (offset + 1) * 2 : 0);
    }
    if ([0x00, 0x01, 0x02, 0x08, 0x10, 0x20, 0x21, 0x40, 0x41, 0x80].includes(sub)) return 4;
    return null;
  }
  const base = baseToken(id);
  if (base === undefined) return null;
  switch (base) {
    case 0x01: return 5;                                   // PtgExp
    case 0x02: return null;                                // PtgTbl: parsenoop
    case 0x17: {                                           // PtgStr
      const cch = byte(p, at + 1);
      if (!biff8) return 2 + (cch > 0 ? cch : 0);
      const wide = byte(p, at + 2);
      return 3 + (cch > 0 ? cch * (wide ? 2 : 1) : 0);
    }
    case 0x1a: return 11;                                  // PtgSheet
    case 0x1b: return 5;                                   // PtgEndSheet
    case 0x1c: case 0x1d: return 2;                        // PtgErr, PtgBool
    case 0x1e: return 3;                                   // PtgInt
    case 0x1f: return 9;                                   // PtgNum
    case 0x20: return 8;                                   // PtgArray
    case 0x21: return 3;                                   // PtgFunc
    case 0x22: return 4;                                   // PtgFuncVar
    case 0x23: return biff8 ? 5 : 15;                      // PtgName
    case 0x24: case 0x2a: case 0x2c: return biff8 ? 5 : 4; // PtgRef, PtgRefErr, PtgRefN
    case 0x25: case 0x2b: case 0x2d: return biff8 ? 9 : 7; // PtgArea, PtgAreaErr, PtgAreaN
    case 0x26: return 7;                                   // PtgMemArea
    case 0x27: case 0x28: return null;                     // PtgMemErr, PtgMemNoMem: parsenoop
    case 0x29: case 0x2e: case 0x2f: return 3;             // PtgMemFunc, PtgMemAreaN, PtgMemNoMemN
    case 0x39: return biff8 ? 7 : 25;                      // PtgNameX
    case 0x3a: case 0x3c: return biff8 ? 7 : 18;           // PtgRef3d, PtgRefErr3d
    case 0x3b: case 0x3d: return biff8 ? 11 : 21;          // PtgArea3d, PtgAreaErr3d
    default: return 1;                                     // 0x03-0x16 operators
  }
}

/**
 * parse_Rgce(): walks from `start` until the position equals start + cce. A token that crosses
 * the end is followed by further tokens read from the bytes after it (SheetJS keeps going until
 * a parsenoop() resets the position), so those are read here too. PtgExp is accepted only as the
 * first token of a cell formula (MS-XLS 2.5.198.58).
 */
export function walkRgce(p: Uint8Array, start: number, cce: number, biff8: boolean, cellFormula: boolean, record: string): Rgce {
  const end = start + cce;
  const names: number[] = []; const namex: number[] = []; const refs3d: number[] = [];
  const extras: Array<'array' | 'mem-area'> = [];
  let exp: [number, number] | null = null;
  let textChars = 0;
  // Track SheetJS stringify_formula()'s RPN stack so malformed pop operations cannot expand
  // undefined into nine unbudgeted characters per operand before Stage B.
  let stackDepth = 0;
  let pendingSpace: { type: number; chars: number } | null = null;
  let pos = start; let index = 0;
  while (pos !== end) {
    if (pos < 0 || pos >= p.length) break; // parsenoop(blob, negative or past the record) -> end
    const size = tokenSize(p, pos, biff8);
    if (size === null) break;
    const id = p[pos];
    const subtype = id === 0x19 ? byte(p, pos + 1) : -1;
    const base = id === 0x18 || id === 0x19 ? undefined : baseToken(id);

    // Match the stack effects used by SheetJS 0.20.3 stringify_formula(). In particular,
    // binary operators (including intersection/union/range) pop two values; unary operators
    // and PtgAttrSum pop one; function tokens consume their declared arguments. A pop from an
    // empty stack becomes the string "undefined" in SheetJS instead of throwing.
    let pops = 0;
    if (base !== undefined && base >= 0x03 && base <= 0x11) pops = 2;
    else if (base !== undefined && base >= 0x12 && base <= 0x15) pops = 1;
    else if (id === 0x19 && subtype === 0x10) pops = 1; // PtgAttrSum
    else if (base === 0x21) pops = fixedFunctionArgCount(u16(p, pos + 1)); // PtgFunc
    else if (base === 0x22) pops = byte(p, pos + 1) & 0x7f; // PtgFuncVar

    const isFunctionToken = base === 0x21 || base === 0x22;
    if (isFunctionToken || pops > 0) {
      if (stackDepth < pops) {
        fail(`${record}: formula RPN stack underflow at token 0x${id.toString(16)} (needs ${pops}, has ${stackDepth})`);
      }
      // A zero-argument function still pushes its rendered function call onto SheetJS's
      // formula stack (e.g. NOW() followed by +1). Do not skip the push when pops === 0.
      stackDepth = stackDepth - pops + 1;
    } else if (
      (id === 0x18 && subtype === 0x19) // PtgList
      || [0x01, 0x16, 0x17, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x23, 0x24, 0x25,
        0x2a, 0x2b, 0x2c, 0x2d, 0x39, 0x3a, 0x3b, 0x3c, 0x3d].includes(base ?? -1)
    ) {
      // PtgExp, scalar constants, names, references, and error references push one value.
      stackDepth++;
    }

    const nonDisplaySpaceToken = id === 0x19 && (subtype === 0x40 || subtype === 0x41 || subtype === 0x08);
    if (pendingSpace !== null && !nonDisplaySpaceToken) {
      const binary = id >= 0x03 && id <= 0x0e;
      const paren = id === 0x15;
      const type = pendingSpace.type;
      if ((binary && (type === 0 || type === 1)) || (paren && type >= 2 && type <= 5)
        || (!binary && !paren && (type === 0 || type === 1 || type === 4 || type === 5))) textChars += pendingSpace.chars;
      pendingSpace = null;
    }
    if (id === 0x19 && (subtype === 0x40 || subtype === 0x41)) pendingSpace = { type: byte(p, pos + 2), chars: byte(p, pos + 3) };
    else textChars += tokenFormulaChars(p, pos, base, biff8);
    if (base === 0x20) {
      extras.push('array');
    } else if (base === 0x26) {
      extras.push('mem-area');
    } else if (base === 0x01) {
      if (!cellFormula || index > 0) fail(`${record}: shared or array formula reference (PtgExp) outside the first token of a cell formula`);
      exp = [u16(p, pos + 1), u16(p, pos + 3)];
    } else if (base === 0x23) {
      names.push(biff8 ? u32(p, pos + 1) : u16(p, pos + 1));
    } else if (base === 0x39) {
      if (biff8) namex.push(u16(p, pos + 1), u32(p, pos + 3));
      else namex.push(Math.abs(i16(p, pos + 1)), u16(p, pos + 11));
    } else if (base === 0x3a || base === 0x3b) {
      // PtgRef3d reads ixti unsigned, PtgArea3d signed; BIFF5 folds both to |ixti| in get_ixti_raw().
      let ixti = base === 0x3a || !biff8 ? u16(p, pos + 1) : i16(p, pos + 1);
      if (!biff8) { if (ixti > 10000) ixti -= 65536; ixti = Math.abs(ixti); }
      refs3d.push(ixti, ref3dText(p, pos, base === 0x3b, biff8));
    }
    pos += size;
    index++;
  }
  return { bytes: Math.max(0, cce), names, namex, refs3d, exp, textChars, extras, extraStart: Math.max(pos, end) };
}

const RID = {
  FORMULA: new Set([0x0006, 0x0206, 0x0406]), STRING: new Set([0x0007, 0x0207]), ARRAY: new Set([0x0021, 0x0221]),
  SHRFMLA: 0x04bc, LBL: new Set([0x0018, 0x0218]), EXTERNNAME: new Set([0x0023, 0x0223]), EXTERNSHEET: 0x0017, SUPBOOK: 0x01ae,
};
/** Records this model reads. */
export const FORMULA_TEXT_RECORDS = new Set<number>([
  ...RID.FORMULA, ...RID.STRING, ...RID.ARRAY, RID.SHRFMLA, ...RID.LBL, ...RID.EXTERNNAME, RID.EXTERNSHEET, RID.SUPBOOK,
]);
/** Records whose fields the model reads and which SheetJS would merge with a following CONTINUE. */
export const FORMULA_TEXT_UNCONTINUED = new Set<number>([...RID.LBL, ...RID.EXTERNNAME, RID.EXTERNSHEET]);

export class BiffFormulaText {
  private readonly biff8: boolean;
  /** Rendered formula characters SheetJS will emit (charged against FILE_LIMITS.maxFormulaCharacters). */
  chars = 0;
  /** Token bytes SheetJS walks again for PtgExp expansions. */
  expansionBytes = 0;
  private readonly names: NameEntry[] = [];      // supbooks.names
  private readonly groups: SupBookGroup[] = [];  // supbooks
  private longestSheetName = 0;
  private readonly sheets: SheetText[] = [];                        // supbooks.SheetNames (BoundSheet order)
  private readonly xti3d: Array<Xti | SheetText> = [];              // supbooks.XTI (BIFF8 triples, BIFF5 strings)
  private lastSupBookKind = -1;
  private readonly shared = new Map<string, Rgce>(); // sharedf (workbook-wide)
  private readonly arrayFormulaChars = new WeakMap<Rgce, number>();
  private arrayConstantElements = 0;
  private externalSheetRefs = 0;
  private extraMemoryRanges = 0;
  private arrays: ArrayFormula[] = [];               // arrayf (per top-level substream)
  private lastFormula: { r: number; c: number; rgce: Rgce } | null = null;

  constructor(biff8: boolean) { this.biff8 = biff8; }

  sheetName(name: string): void {
    this.longestSheetName = Math.max(this.longestSheetName, name.length);
    this.sheets.push(textOf(name));
  }

  /** A top-level BOF: SheetJS starts a new arrayf. */
  substream(): void { this.arrays = []; }

  /** A CONTINUE record (`rid`, body `p`) SheetJS appends to the preceding record. */
  continued(owner: number, rid: number, body: () => Uint8Array): void {
    if (owner !== RID.SUPBOOK || this.groups.length === 0) return;
    const g = this.groups[this.groups.length - 1];
    const p = body();
    // slurp() skips the FRT header of ContinueFrt (4 bytes) and ContinueFrt11/12 (12 bytes).
    g.parts?.push(p.subarray(Math.min(p.length, rid === 0x0812 ? 4 : rid === 0x0875 || rid === 0x087f ? 12 : 0)));
    g.sheets = undefined;
  }

  record(rid: number, p: Uint8Array): void {
    if (RID.FORMULA.has(rid)) this.formula(p);
    else if (RID.STRING.has(rid)) this.stringRecord();
    else if (RID.ARRAY.has(rid)) this.array(p);
    else if (rid === RID.SHRFMLA) this.sharedFormula(p);
    else if (RID.LBL.has(rid)) this.name(p);
    else if (RID.EXTERNNAME.has(rid)) this.externName(p);
    else if (rid === RID.EXTERNSHEET) this.externSheet(p);
    else if (rid === RID.SUPBOOK) this.supBook(p);
  }

  // ---- records -------------------------------------------------------------------------------

  private formula(p: Uint8Array): void {
    const r = u16(p, 0); const c = u16(p, 2);
    const rgce = walkRgce(p, 22, u16(p, 20), this.biff8, true, 'FORMULA');
    this.formulaExtras(p, rgce, 'FORMULA');
    // FormulaValue with fExprO 0xFFFF and type 0: a string result, stringified at its STRING record.
    if (u16(p, 12) === 0xffff && byte(p, 6) === 0) { this.lastFormula = { r, c, rgce }; return; }
    const stringified = rgce.exp === null || this.shared.has(key(rgce.exp[0], rgce.exp[1])); // PtgExp only stringifies shared formulas; array masters are stringified by their ARRAY record.
    if (stringified) { this.stringify(rgce); this.addcell(r, c); }
    this.lastFormula = { r, c, rgce };
  }

  private stringRecord(): void {
    if (this.lastFormula === null) return; // SheetJS throws "String record expects Formula"
    this.stringify(this.lastFormula.rgce);
    this.addcell(this.lastFormula.r, this.lastFormula.c);
    this.lastFormula = null;
  }

  private sharedFormula(p: Uint8Array): void {
    const rgce = walkRgce(p, 10, u16(p, 8), this.biff8, false, 'SHRFMLA');
    this.formulaExtras(p, rgce, 'SHRFMLA');
    if (this.lastFormula === null) return;
    this.shared.set(key(this.lastFormula.r, this.lastFormula.c), rgce);
    this.stringify(rgce); // the master cell's text
  }

  private array(p: Uint8Array): void {
    const rgce = walkRgce(p, 14, u16(p, 12), this.biff8, false, 'ARRAY');
    this.formulaExtras(p, rgce, 'ARRAY');
    this.arrays.push({ r1: u16(p, 0), r2: u16(p, 2), c1: byte(p, 4), c2: byte(p, 5), rgce });
    if (this.lastFormula !== null) this.stringify(rgce); // the top-left cell's text
  }

  private name(p: Uint8Array): void {
    const flags = u16(p, 0); const cch = byte(p, 3); const cce = u16(p, 4);
    let entry: NameEntry;
    let rgceStart: number;
    if (this.biff8) {
      const wide = byte(p, 14) ? 2 : 1;
      rgceStart = 15 + (cch > 0 ? cch * wide : 0);
      const ch = (i: number) => (wide === 2 ? u16(p, 15 + 2 * i) : byte(p, 15 + i));
      if (flags & 0x20) {
        const builtIn = cch > 0 ? BUILT_IN_NAMES[ch(0)] : undefined;
        entry = { length: builtIn?.length, xlfn: false };
      } else {
        const xlfn = cch >= 6 && [0x5f, 0x78, 0x6c, 0x66, 0x6e, 0x2e].every((code, i) => ch(i) === code); // "_xlfn."
        entry = { length: cch, xlfn };
      }
    } else {
      // BIFF5 names are codepage strings (never longer than cch); built-ins charged at the longest.
      rgceStart = 14 + (cch > 0 ? cch : 0);
      entry = { length: flags & 0x20 ? LONGEST_BUILT_IN : cch, xlfn: false };
    }
    if (cce > 0 && p.length > rgceStart) {
      const rgce = walkRgce(p, rgceStart, cce, this.biff8, false, 'NAME');
      this.formulaExtras(p, rgce, 'NAME');
      this.stringify(rgce); // its Ref
    }
    this.names.push(entry);
    if (this.groups.length === 0) this.groups.push({ kind: null, entries: [] });
    this.groups[this.groups.length - 1].entries.push(entry);
  }

  private supBook(p: Uint8Array): void {
    const kind = u16(p, 2);
    this.lastSupBookKind = kind;
    this.groups.push({ kind, entries: [{ length: undefined, xlfn: false }], parts: [p] });
  }

  private externName(p: Uint8Array): void {
    if (this.groups.length === 0) return; // SheetJS throws (no supbook to push to)
    // parse_ExternName gives a Name only for an add-in SupBook: AddinUdf's ShortXLUnicodeString.
    const length = this.lastSupBookKind === 0x3a01 && p.length > 6 ? p[6] : undefined;
    this.groups[this.groups.length - 1].entries.push({ length, xlfn: false });
  }

  private externSheet(p: Uint8Array): void {
    if (this.groups.length === 0) this.groups.push({ kind: null, entries: [] });
    // supbooks.XTI (3-D references, PtgNameX fallback): one string per BIFF5 record (and per BIFF8 record of the
    // issue-2907 shape), otherwise the parse_XTI() triples (signed itabs).
    if (!this.biff8) { this.addExternalSheetRefs(1); this.xti3d.push(biff5ExternSheet(p)); return; }
    if (p.length === byte(p, 0) + (byte(p, 1) === 0x03 ? 1 : 0) + 1) {
      this.addExternalSheetRefs(1);
      this.xti3d.push('string');
      return;
    }
    if (p.length < 2) fail('truncated EXTERNSHEET record');
    const count = u16(p, 0);
    const expectedLength = 2 + count * 6;
    if (p.length !== expectedLength) fail(`EXTERNSHEET declares ${count} XTI entries but record length is ${p.length} (expected ${expectedLength})`);
    this.addExternalSheetRefs(count);
    for (let i = 0; i < count; i++) this.xti3d.push([u16(p, 2 + 6 * i), i16(p, 4 + 6 * i), i16(p, 6 + 6 * i)]);
  }

  private addExternalSheetRefs(count: number): void {
    this.externalSheetRefs += count;
    if (this.externalSheetRefs > BIFF_PREFLIGHT_LIMITS.maxExternalSheetRefs) {
      throw new LimitExceeded('A', 'biff-external-sheet-refs', this.externalSheetRefs, BIFF_PREFLIGHT_LIMITS.maxExternalSheetRefs);
    }
  }

  // ---- RgbExtra (PtgExtraArray / PtgExtraMem) -------------------------------------------------

  /**
   * SheetJS 0.20.3 parse_RgbExtra walks PtgArray and PtgMemArea tokens and materializes data from
   * the tail of the same formula record. The dimensions / range count are file-controlled, so
   * Stage A validates both the work budget and the exact bytes the pinned parser will consume.
   */
  private formulaExtras(p: Uint8Array, rgce: Rgce, record: string): void {
    if (!this.biff8 || rgce.extras.length === 0) return;
    let at = rgce.extraStart;
    let formulaChars = 0;
    if (at >= p.length) fail(`${record}: missing formula extra-data payload`);
    for (const extra of rgce.extras) {
      if (extra === 'array') {
        if (at + 3 > p.length) fail(`${record}: truncated PtgExtraArray dimensions`);
        const columns = byte(p, at) + 1;
        const rows = u16(p, at + 1) + 1;
        at += 3;
        const elements = rows * columns;
        formulaChars += 2 + rows * Math.max(0, columns - 1) + Math.max(0, rows - 1); // array braces, commas, and semicolons
        this.arrayConstantElements += elements;
        if (this.arrayConstantElements > BIFF_PREFLIGHT_LIMITS.maxArrayConstantElements) {
          throw new LimitExceeded('A', 'biff-array-constant-elements', this.arrayConstantElements, BIFF_PREFLIGHT_LIMITS.maxArrayConstantElements);
        }
        for (let i = 0; i < elements; i++) {
          const value = this.skipSerAr(p, at, record);
          at = value.next;
          formulaChars += value.chars;
        }
      } else {
        if (at + 2 > p.length) fail(`${record}: truncated PtgExtraMem count`);
        const count = u16(p, at);
        at += 2;
        this.extraMemoryRanges += count;
        if (this.extraMemoryRanges > BIFF_PREFLIGHT_LIMITS.maxExtraMemoryRanges) {
          throw new LimitExceeded('A', 'biff-extra-memory-ranges', this.extraMemoryRanges, BIFF_PREFLIGHT_LIMITS.maxExtraMemoryRanges);
        }
        const bytes = count * 8; // parse_Ref8U consumes eight bytes and allocates one range object per entry
        if (at + bytes > p.length) fail(`${record}: truncated PtgExtraMem ranges`);
        at += bytes;
      }
    }
    this.arrayFormulaChars.set(rgce, (this.arrayFormulaChars.get(rgce) ?? 0) + formulaChars);
  }

  /** Advance over one BIFF8 SerAr value and count its stringify_array() output. */
  private skipSerAr(p: Uint8Array, at: number, record: string): { next: number; chars: number } {
    if (at >= p.length) fail(`${record}: truncated PtgExtraArray value`);
    const type = byte(p, at++);
    let chars = 0;
    switch (type) {
      case 0x00: at += 8; break; // SerNil
      case 0x01: { // SerNum (Xnum)
        if (at + 8 > p.length) fail(`${record}: truncated PtgExtraArray number`);
        chars = String(new DataView(p.buffer, p.byteOffset + at, 8).getFloat64(0, true)).length;
        at += 8;
        break;
      }
      case 0x04: // SerBool
        if (at + 8 > p.length) fail(`${record}: truncated PtgExtraArray boolean`);
        chars = byte(p, at) !== 0 ? 4 : 5;
        at += 8;
        break;
      case 0x10: case 0x25: // SerErr / SheetJS alias
        if (at + 8 > p.length) fail(`${record}: truncated PtgExtraArray error`);
        chars = ERROR_LENGTHS[byte(p, at)] ?? 0;
        at += 8;
        break;
      case 0x02: { // SerStr (XLUnicodeString)
        if (at + 2 > p.length) fail(`${record}: truncated PtgExtraArray string length`);
        const characters = u16(p, at);
        at += 2;
        if (characters === 0) { at += 1; chars = 2; }
        else {
          if (at >= p.length) fail(`${record}: truncated PtgExtraArray string flags`);
          const wide = byte(p, at++) !== 0;
          const width = wide ? 2 : 1;
          if (at + characters * width > p.length) fail(`${record}: truncated PtgExtraArray string characters`);
          let quotes = 0;
          for (let i = 0; i < characters; i++) if ((wide ? u16(p, at + 2 * i) : byte(p, at + i)) === 0x22) quotes++;
          chars = 2 + characters + quotes;
          at += characters * width;
        }
        break;
      }
      default: fail(`${record}: invalid SerAr type 0x${type.toString(16)}`);
    }
    if (at > p.length) fail(`${record}: truncated PtgExtraArray value`);
    return { next: at, chars };
  }

  // ---- stringify_formula() -------------------------------------------------------------------

  /** Every array formula containing a formula cell that is its top-left is stringified again (addcell). */
  private addcell(r: number, c: number): void {
    for (const a of this.arrays) {
      if (a.c1 > c || a.r1 > r || a.c2 < c || a.r2 < r) continue;
      if (a.r1 !== r || a.c1 !== c) return; // SheetJS deletes .f; later arrays are not stringified
      this.stringify(a.rgce);
    }
  }

  private stringify(rgce: Rgce): void {
    let chars = this.nameChars(rgce) + rgce.textChars + (this.arrayFormulaChars.get(rgce) ?? 0);
    if (rgce.exp !== null) {
      const [r, c] = rgce.exp;
      const target = this.shared.get(key(r, c)) ?? this.arrays.find((a) => !(c < a.c1 || c > a.c2 || r < a.r1 || r > a.r2))?.rgce;
      if (target !== undefined) {
        chars += this.nameChars(target) + target.textChars + (this.arrayFormulaChars.get(target) ?? 0);
        this.expansionBytes += target.bytes;
        if (this.expansionBytes > BIFF_PREFLIGHT_LIMITS.maxFormulaBytes) {
          throw new LimitExceeded('A', 'biff-formula-bytes', this.expansionBytes, BIFF_PREFLIGHT_LIMITS.maxFormulaBytes);
        }
      }
    }
    this.chars += chars;
    if (this.chars > FILE_LIMITS.maxFormulaCharacters) {
      throw new LimitExceeded('A', 'formula-characters', this.chars, FILE_LIMITS.maxFormulaCharacters);
    }
  }

  private nameChars(rgce: Rgce): number {
    let total = 0;
    for (const idx of rgce.names) total += this.ptgName(idx);
    for (let i = 0; i < rgce.namex.length; i += 2) total += this.ptgNameX(rgce.namex[i], rgce.namex[i + 1]);
    for (let i = 0; i < rgce.refs3d.length; i += 2) total += this.ref3d(rgce.refs3d[i], rgce.refs3d[i + 1]);
    return total;
  }

  /** case 'PtgName': (supbooks.names || [])[idx - 1] || (supbooks[0] || [])[idx], else SH33TJSNAME<idx>. */
  private ptgName(idx: number): number {
    const entry = idx >= 1 && idx <= this.names.length ? this.names[idx - 1] : this.groups[0]?.entries[idx];
    if (entry === undefined) return 'SH33TJSNAME'.length + String(idx).length;
    if (entry.length === undefined) return UNDEFINED_TEXT;
    return entry.length - (entry.xlfn ? 6 : 0);
  }

  /** case 'PtgNameX' (BIFF8: prefix + name, or a piece of get_ixti_raw(); BIFF5: externbook.Name). */
  private ptgNameX(ixti: number, idx: number): number {
    if (!this.biff8) {
      const entry = this.groups[ixti]?.entries[idx];
      return entry === undefined ? ERROR_TEXT : entry.length ?? UNDEFINED_TEXT;
    }
    const group = this.groups[ixti];
    const sheet = Math.max(this.longestSheetName, UNDEFINED_TEXT); // SheetNames[i] or "undefined"
    const prefix = group?.kind === 0x3a01 ? 0 : sheet + 1;           // "<sheet>!" (0x0401 only with itab)
    const entry = group?.entries[idx] ?? this.groups[0]?.entries[idx];
    if (entry !== undefined) return prefix + (entry.length ?? UNDEFINED_TEXT);
    // Fallback: (get_ixti_raw(supbooks, ixti) || "").split(";;")[idx - 1], unquoted, resolved
    // through supbooks.XTI like a 3-D reference; a piece is never longer than the raw text.
    const x = this.xti3d[ixti];
    let raw = ERROR_TEXT; // "SH33TJSERR1" without an XTI
    if (x === 'string') raw = (this.anyIxti8() - 2) / 2;  // issue-2907 string XTI: longest raw text
    else if (Array.isArray(x)) {
      const g = this.groups[x[0]];
      if (g === undefined || g.entries.length === 0) return 0; // SheetJS throws a TypeError
      if (g.kind === 0x3a01) { raw = 0; for (let i = 1; i < g.entries.length; i++) raw = Math.max(raw, g.entries[i].length ?? 0); } // one add-in name
      else raw = this.xtiText(x as readonly [number, number, number])?.length ?? 0; // exact: sheet names / declared rgst counts
    }
    return Math.max(raw, prefix + ERROR_TEXT); // the piece replaces the prefix, else "SH33TJSERRX" is appended
  }

  /** case 'PtgRef3d' / 'PtgArea3d': get_ixti(ixti) + "!" + the reference (0 where SheetJS throws). */
  private ref3d(ixti: number, ref: number): number {
    const sheet = this.biff8 ? this.ixti8(ixti) : this.ixti5(ixti);
    return sheet === null ? 0 : sheet + 1 + ref;
  }

  /** BIFF5 get_ixti(): "" for ixti 0, else formula_quote_sheet_name(supbooks.XTI[ixti - 1]). */
  private ixti5(ixti: number): number {
    if (ixti === 0) return 0;
    const x = this.xti3d[ixti - 1]; // BIFF5 entries are all strings
    return x === undefined || x === 'string' || Array.isArray(x) ? UNDEFINED.length : quoted(x as SheetText);
  }

  /** BIFF8 get_ixti(): get_ixti_raw() quoted ("#REF" as is), or null where SheetJS throws. */
  private ixti8(ixti: number): number | null {
    const x = this.xti3d[ixti];
    if (x === undefined) return ERR_TEXT.length; // "SH33TJSERR1"
    if (x === 'string') return this.anyIxti8();
    if (!Array.isArray(x)) return null;
    const g = this.groups[(x as readonly number[])[0]];
    if (g?.kind === 0x3a01 && g.entries.length > 0) return this.addInIxti(g);
    const t = this.xtiText(x as readonly [number, number, number]);
    if (t === null) return null;
    if (t === REF) return REF.length; // "#REF" is returned unquoted
    return t.length === 0 ? null : quoted(t);
  }

  /** BIFF8 get_ixti_raw() text for a parse_XTI() triple (add-in SupBooks excepted), or null where SheetJS throws. */
  private xtiText([book, a, b]: readonly [number, number, number]): SheetText | null {
    const g = this.groups[book];
    if (g === undefined || g.entries.length === 0) return null; // supbooks[XTI[0]][0][0] throws
    if (g.kind === null) return ERR_TEXT; // "SH33TJSERR2"
    const at = g.kind === 0x0401 ? (i: number) => this.sheets[i] : (i: number) => this.rgst(g)[i];
    if (a === -1 && b === -1) return REF;
    const found = a === -1 ? REF : at(a);
    const first = found?.length ? found : ERR_TEXT; // SheetNames[a] || "SH33TJSERR3", rgst[a] || "SH33TJSERR4"
    if (a === b) return first;
    return range3d(first, (b >= 0 ? at(b) : undefined) ?? UNDEFINED);
  }

  private rgst(g: SupBookGroup): SheetText[] {
    if (g.sheets === undefined) g.sheets = supBookSheets(g.parts ?? []);
    return g.sheets;
  }

  /** An add-in SupBook: its names joined with ";;" (charged as if every character were an apostrophe). */
  private addInIxti(g: SupBookGroup): number {
    let length = 0;
    for (let i = 1; i < g.entries.length; i++) length += (g.entries[i].length ?? 0) + (i > 1 ? 2 : 0);
    return 2 * length + 2;
  }

  /** A string XTI (issue-2907 shape): its characters index supbooks, so charge the longest text any XTI could give. */
  private anyIxti8(): number {
    let longest = Math.max(ERR_TEXT.length, UNDEFINED.length);
    for (const s of this.sheets) longest = Math.max(longest, s.length);
    for (const g of this.groups) {
      if (g.kind === 0x3a01) longest = Math.max(longest, this.addInIxti(g));
      else if (g.kind !== null && g.kind !== 0x0401) for (const s of this.rgst(g)) longest = Math.max(longest, s.length);
    }
    return 2 * (2 * longest + 1) + 2;
  }
}

const key = (r: number, c: number): string => `${r},${c}`;
