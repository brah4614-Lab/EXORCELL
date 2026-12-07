/**
 * Release policy for untrusted user-supplied workbook files.
 *
 * This flag is true only on the isolated draft acceptance branch so automated
 * browser tests exercise the real upload path. The deployed main branch remains
 * false until this PR passes all gates and is intentionally merged for release.
 * Do not deploy this draft branch as a public preview.
 */
export const USER_FILE_IMPORT_ENABLED = true;

export const USER_FILE_IMPORT_PAUSE_REASON =
  'Direct .xlsx/.xls file import is temporarily disabled in the production release until the acceptance gates pass.';
