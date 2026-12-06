// Formula text that SheetJS 0.20.3 builds from defined-name and external-name tokens in legacy
// XLS (BIFF8 / BIFF5), modeled before SheetJS runs.
//
// stringify_formula() turns a 5-byte PtgName (15 in BIFF5) into the defined name's full text
// (supbooks.names[idx - 1].Name, up to 255 characters) and a 7-byte PtgNameX into an external
// name, or into get_ixti_raw()'s sheet-name string of an external SupBook (up to 65,535
// characters per name). Reproduced at 137a98b, each accepted by the byte-based Stage A budget
// and rejected only after the parse: 500 formulas of 1,300 PtgName tokens (3.9 MB) produced
// 166,399,500 characters; 2 formulas of 1,025 PtgNameX tokens (84 KB) produced 134,348,798.
// PtgExp is expanded recursively by SheetJS wherever it appears, so a chain of SHRFMLA records
// that each reference the previous one twice doubled the work per level (19 levels in 3 KB took
// 0.6 s; ~30 would take tens of minutes).
//
// This module walks every rgce exactly as parse_Rgce() does, charges each name token the length
// SheetJS will emit at the moment it stringifies the formula, follows PtgExp to the shared or
// array formula SheetJS will expand (PtgExp is accepted only where MS-XLS allows it: as the
// first token of a cell formula), and enforces the existing budgets before SheetJS:
//  - name text against FILE_LIMITS.maxFormulaCharacters (it is part of the cell formula text
//    Stage B counts, so this never rejects a workbook Stage B would accept);
//  - the token bytes SheetJS walks again for each PtgExp expansion against
//    BIFF_PREFLIGHT_LIMITS.maxFormulaBytes (independently of the existing per-record budget).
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

/** A parsed rgce: what stringify_formula() reads from it. */
export interface Rgce {
  readonly bytes: number;
  readonly names: readonly number[];      // PtgName name indexes
  readonly namex: readonly number[];      // PtgNameX (ixti, name index) pairs, flattened
  readonly exp: readonly [number, number] | null; // first-token PtgExp (row, column)
}

interface NameEntry { readonly length: number | undefined; readonly xlfn: boolean }
interface SupBookGroup { readonly kind: number | null; readonly entries: NameEntry[]; runBytes: number }
interface ArrayFormula { readonly r1: number; readonly r2: number; readonly c1: number; readonly c2: number; readonly rgce: Rgce }

const byte = (p: Uint8Array, at: number): number => (at >= 0 && at < p.length ? p[at] : NaN);
const u16 = (p: Uint8Array, at: number): number => byte(p, at) + byte(p, at + 1) * 256;
const u32 = (p: Uint8Array, at: number): number => u16(p, at) + u16(p, at + 2) * 65536;
const i16 = (p: Uint8Array, at: number): number => { const v = u16(p, at); return v >= 0x8000 ? v - 0x10000 : v; };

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
  const names: number[] = []; const namex: number[] = [];
  let exp: [number, number] | null = null;
  let pos = start; let index = 0;
  while (pos !== end) {
    if (pos < 0 || pos >= p.length) break; // parsenoop(blob, negative or past the record) -> end
    const size = tokenSize(p, pos, biff8);
    if (size === null) break;
    const base = p[pos] === 0x18 || p[pos] === 0x19 ? undefined : baseToken(p[pos]);
    if (base === 0x01) {
      if (!cellFormula || index > 0) fail(`${record}: shared or array formula reference (PtgExp) outside the first token of a cell formula`);
      exp = [u16(p, pos + 1), u16(p, pos + 3)];
    } else if (base === 0x23) {
      names.push(biff8 ? u32(p, pos + 1) : u16(p, pos + 1));
    } else if (base === 0x39) {
      if (biff8) namex.push(u16(p, pos + 1), u32(p, pos + 3));
      else namex.push(Math.abs(i16(p, pos + 1)), u16(p, pos + 11));
    }
    pos += size;
    index++;
  }
  return { bytes: Math.max(0, cce), names, namex, exp };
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
  /** Name characters SheetJS will emit (charged against FILE_LIMITS.maxFormulaCharacters). */
  chars = 0;
  /** Token bytes SheetJS walks again for PtgExp expansions. */
  expansionBytes = 0;
  private readonly names: NameEntry[] = [];      // supbooks.names
  private readonly groups: SupBookGroup[] = [];  // supbooks
  private readonly xti: Array<[number, number, number]> = [];
  private longestSheetName = 0;
  private lastSupBookKind = -1;
  private readonly shared = new Map<string, Rgce>(); // sharedf (workbook-wide)
  private arrays: ArrayFormula[] = [];               // arrayf (per top-level substream)
  private lastFormula: { r: number; c: number; rgce: Rgce } | null = null;

  constructor(biff8: boolean) { this.biff8 = biff8; }

  sheetName(length: number): void { this.longestSheetName = Math.max(this.longestSheetName, length); }

  /** A top-level BOF: SheetJS starts a new arrayf. */
  substream(): void { this.arrays = []; }

  /** A CONTINUE record SheetJS appends to the preceding record. */
  continued(owner: number, length: number): void {
    if (owner === RID.SUPBOOK && this.groups.length > 0) this.groups[this.groups.length - 1].runBytes += length;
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
    // FormulaValue with fExprO 0xFFFF and type 0: a string result, stringified at its STRING record.
    if (u16(p, 12) === 0xffff && byte(p, 6) === 0) { this.lastFormula = { r, c, rgce }; return; }
    let stringified = true;
    if (rgce.exp !== null && !this.shared.has(key(rgce.exp[0], rgce.exp[1]))) stringified = false; // only .F is set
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
    if (this.lastFormula === null) return;
    this.shared.set(key(this.lastFormula.r, this.lastFormula.c), rgce);
    this.stringify(rgce); // the master cell's text
  }

  private array(p: Uint8Array): void {
    const rgce = walkRgce(p, 14, u16(p, 12), this.biff8, false, 'ARRAY');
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
    if (cce > 0 && p.length > rgceStart) this.stringify(walkRgce(p, rgceStart, cce, this.biff8, false, 'NAME')); // its Ref
    this.names.push(entry);
    if (this.groups.length === 0) this.groups.push({ kind: null, entries: [], runBytes: 0 });
    this.groups[this.groups.length - 1].entries.push(entry);
  }

  private supBook(p: Uint8Array): void {
    const kind = u16(p, 2);
    this.lastSupBookKind = kind;
    this.groups.push({ kind, entries: [{ length: undefined, xlfn: false }], runBytes: p.length });
  }

  private externName(p: Uint8Array): void {
    if (this.groups.length === 0) return; // SheetJS throws (no supbook to push to)
    // parse_ExternName gives a Name only for an add-in SupBook: AddinUdf's ShortXLUnicodeString.
    const length = this.lastSupBookKind === 0x3a01 && p.length > 6 ? p[6] : undefined;
    this.groups[this.groups.length - 1].entries.push({ length, xlfn: false });
  }

  private externSheet(p: Uint8Array): void {
    if (this.groups.length === 0) this.groups.push({ kind: null, entries: [], runBytes: 0 });
    if (!this.biff8) return; // BIFF5 PtgNameX does not use get_ixti_raw()
    const count = u16(p, 0);
    for (let i = 0; i < count && 2 + 6 * i + 6 <= p.length; i++) this.xti.push([u16(p, 2 + 6 * i), u16(p, 4 + 6 * i), u16(p, 6 + 6 * i)]);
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
    let chars = this.nameChars(rgce);
    if (rgce.exp !== null) {
      const [r, c] = rgce.exp;
      const target = this.shared.get(key(r, c)) ?? this.arrays.find((a) => !(c < a.c1 || c > a.c2 || r < a.r1 || r > a.r2))?.rgce;
      if (target !== undefined) {
        chars += this.nameChars(target);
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
    const x = this.xti[ixti];
    let raw = ERROR_TEXT; // "SH33TJSERR1" without an XTI
    if (x !== undefined) {
      const g = this.groups[x[0]];
      if (g === undefined || g.entries.length === 0) return 0; // SheetJS throws a TypeError
      if (g.kind === 0x0401) raw = 2 * Math.max(sheet, ERROR_TEXT) + 1;          // "A:B"
      else if (g.kind === 0x3a01) { raw = 0; for (let i = 1; i < g.entries.length; i++) raw = Math.max(raw, g.entries[i].length ?? 0); } // one add-in name
      else if (g.kind === null) raw = ERROR_TEXT;                                 // "SH33TJSERR2"
      else raw = 2 * Math.max(g.runBytes, ERROR_TEXT) + 1;                       // rgst[a] ":" rgst[b]
    }
    return Math.max(raw, prefix + ERROR_TEXT); // the piece replaces the prefix, else "SH33TJSERRX" is appended
  }
}

const key = (r: number, c: number): string => `${r},${c}`;
