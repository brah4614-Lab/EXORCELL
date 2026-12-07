/**
 * Release switch for direct, untrusted user-supplied workbook imports.
 *
 * Keep this enabled only while the XLSX/CFB-BIFF preflight, bounded parser path,
 * resource limits, browser flows and release checks remain accepted. Setting it
 * to false rejects direct user-file requests before bytes are inspected or parsed.
 * EXORCELL-generated illustrative replicas use a separate internal-only path.
 */
export const USER_FILE_IMPORT_ENABLED = true;

export const USER_FILE_IMPORT_PAUSE_REASON =
  'Direct .xlsx/.xls file import is not enabled in this build.';
