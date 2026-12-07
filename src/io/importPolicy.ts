/**
 * Release policy for untrusted user-supplied workbook files.
 *
 * User uploads remain disabled until the K5 parser review, pinned compatibility
 * corpus, browser end-to-end coverage, resource acceptance gates and release
 * documentation all pass. Built-in replicas use their separate internal-only
 * path and do not rely on this flag.
 */
export const USER_FILE_IMPORT_ENABLED = false;

export const USER_FILE_IMPORT_PAUSE_REASON =
  'Direct .xlsx/.xls file import is temporarily disabled until the security and compatibility acceptance gates pass.';
