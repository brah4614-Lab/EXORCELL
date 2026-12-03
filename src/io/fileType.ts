// Container identification by magic bytes, then document-structure validation:
// XLSX only after the OOXML parts and workbook relationships are confirmed,
// XLS only after a CFB Workbook/Book stream with a BIFF BOF record is found.
import type { ContainerType } from '../core/model.ts';
import { isCfb } from './cfb.ts';
import { UnsupportedFile } from './limits.ts';
import type { StageAResult } from './guards.ts';

export type OuterContainer = 'zip' | 'cfb' | 'unknown';

export function outerContainer(bytes: Uint8Array): OuterContainer {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'zip';
  if (isCfb(bytes)) return 'cfb';
  return 'unknown';
}

const WORKBOOK_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml',
];

/** Confirms the ZIP is an XLSX package (after Stage A). Throws UnsupportedFile otherwise. */
export function classifyXlsx(a: StageAResult): ContainerType {
  const names = new Set(a.structure.entries.map((e) => e.normalizedName));
  const missing = ['[content_types].xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels'].filter((n) => !names.has(n));
  if (missing.length) throw new UnsupportedFile(`This ZIP file is not an Excel workbook (missing ${missing.join(', ')}).`);
  const ct = a.manifests.get('[content_types].xml') ?? '';
  const declares = WORKBOOK_TYPES.some((t) => ct.includes(t)) && /PartName\s*=\s*"\/xl\/workbook\.xml"/i.test(ct);
  if (!declares) throw new UnsupportedFile('This ZIP file does not declare an Excel workbook part.');
  const rels = a.manifests.get('xl/_rels/workbook.xml.rels') ?? '';
  if (!/<Relationships\b/.test(rels)) throw new UnsupportedFile('The workbook relationships part is missing or empty.');
  return 'xlsx';
}
