/**
 * Release policy for untrusted user-supplied workbook files.
 *
 * User uploads are enabled only after the owner-authorized K5 parser review, the
 * pinned Apache POI compatibility run, browser end-to-end coverage, and resource
 * acceptance gates pass. Built-in replicas still use their separate internal-only
 * option and do not rely on this flag.
 */
export const USER_FILE_IMPORT_ENABLED = true;
