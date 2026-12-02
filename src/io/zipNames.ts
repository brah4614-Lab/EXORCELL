// ZIP entry name normalization and safety checks.
import { caseFold } from './caseFolding.ts';

/** NFC -> Unicode Default Case Folding (pinned table, non-Turkic) -> NFC. */
export function normalizeEntryName(name: string): string {
  return caseFold(name.normalize('NFC')).normalize('NFC');
}

/** Returns a reason when the name is unsafe (traversal, absolute, control chars...), else null. */
export function unsafeNameReason(name: string): string | null {
  if (name.length === 0) return 'empty name';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'control character in name';
  if (name.includes('\\')) return 'backslash in name';
  if (name.startsWith('/')) return 'absolute path';
  if (/^[A-Za-z]:/.test(name)) return 'drive-letter path';
  const body = name.endsWith('/') ? name.slice(0, -1) : name;
  for (const seg of body.split('/')) {
    if (seg === '' ) return 'empty path segment';
    if (seg === '.' || seg === '..') return 'path traversal';
  }
  return null;
}

/** CP437 decoding for names without the UTF-8 flag (bytes 0x20-0x7e are ASCII). */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

export function decodeEntryName(bytes: Uint8Array, utf8: boolean): string | null {
  if (utf8) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }
  let s = '';
  for (const b of bytes) s += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  return s;
}
