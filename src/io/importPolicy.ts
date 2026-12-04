/**
 * Release policy for untrusted user-supplied workbook files.
 *
 * This remains false until the XLSX Stage-A and XLS CFB/BIFF security-acceptance
 * gates are independently completed and the owner approves re-enabling imports.
 * Built-in replicas are generated in memory by EXORCELL and use a separate
 * internal-only import option; they do not expose a user-file ingestion path.
 */
export const USER_FILE_IMPORT_ENABLED = false;

export const USER_FILE_IMPORT_PAUSE_REASON =
  'Direct .xlsx/.xls file import is temporarily disabled while the ZIP/OOXML and CFB/BIFF security acceptance gates are completed. The in-browser illustrative replicas remain available.';
