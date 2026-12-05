// Package-part classification shared by the XML scan (sheetBudget.ts) and the package boundary
// (packageParts.ts). No imports, so it can be used from either side without an import cycle.

/**
 * Extensions of package parts that are opaque binary or foreign media payloads (images, printer
 * settings, OLE/VBA binaries, embedded packages, fonts). Only these are exempt from the strict XML
 * scan. Every other part, whatever its extension (or none), is scanned as XML before SheetJS,
 * because SheetJS 0.20.3 selects parts by content type and by relationship, not by extension.
 * packageParts.ts then proves that SheetJS can never be steered into reading an opaque part as XML.
 */
export const OPAQUE_PART_EXTENSIONS: ReadonlySet<string> = new Set([
  'png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'bmp', 'dib', 'tif', 'tiff', 'emf', 'wmf', 'emz', 'wmz',
  'ico', 'wdp', 'hdp', 'jxr', 'svg', 'bin', 'data', 'sigs', 'odttf', 'fntdata',
  'xlsx', 'xlsm', 'xlsb', 'xls', 'docx', 'docm', 'doc', 'pptx', 'pptm', 'ppt', 'sldx', 'pdf',
]);

export function partExtension(part: string): string {
  const name = part.slice(part.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function isOpaquePart(part: string): boolean {
  return OPAQUE_PART_EXTENSIONS.has(partExtension(part));
}
