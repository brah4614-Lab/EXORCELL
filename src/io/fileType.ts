// Container identification by magic bytes, then document-structure validation:
// XLSX only after the OOXML package relationships are semantically validated (ooxml.ts),
// XLS only after a CFB Workbook/Book stream with a BIFF BOF record is found.
import type { ContainerType } from '../core/model.ts';
import { isCfb } from './cfb.ts';
import { InvalidArchive, UnsupportedFile } from './limits.ts';
import { normalizeEntryName } from './zipNames.ts';
import { validateOoxml } from './ooxml.ts';
import { validatePackageBoundary } from './packageParts.ts';
import { REQUIRED_XLSX_PARTS, type StageAResult } from './guards.ts';

export type OuterContainer = 'zip' | 'cfb' | 'unknown';

export function outerContainer(bytes: Uint8Array): OuterContainer {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'zip';
  if (isCfb(bytes)) return 'cfb';
  return 'unknown';
}


/**
 * Confirms the ZIP is an XLSX package. Runs only after Stage A passed for every entry.
 * A ZIP lacking the required manifest parts is not a workbook (UnsupportedFile); a package
 * whose manifests are malformed, contradictory, dangling or unsafe is InvalidArchive.
 */
export function classifyXlsx(a: StageAResult): ContainerType {
  const parts = new Set(a.structure.entries.filter((e) => !e.isDirectory).map((e) => e.normalizedName));
  const missing = REQUIRED_XLSX_PARTS.filter((n) => !parts.has(n));
  if (missing.length) throw new UnsupportedFile(`This ZIP file is not an Excel workbook (missing ${missing.join(', ')}).`);
  const pkg = validateOoxml({ parts, manifests: a.manifests });
  validatePackageBoundary({ parts, contentTypes: pkg.contentTypes, scan: a.packageScan });
  for (const sheet of pkg.sheets) {
    if (sheet.kind === 'worksheet' && !a.worksheetBudgets.has(normalizeEntryName(sheet.part))) {
      throw new InvalidArchive('worksheet XML was not resource-preflighted', sheet.part);
    }
  }
  return 'xlsx';
}
