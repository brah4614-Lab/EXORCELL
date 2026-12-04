// K5 memory-evidence fixtures: deterministic worst-case XLSX packages written to a directory.
// Usage: node scripts/k5/memFixtures.ts <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildZip, minimalXlsxEntries, validPackageXml, type EntrySpec } from '../../tests/io/zipBuilder.ts';
import { FILE_LIMITS } from '../../src/io/limits.ts';

const MB = 1024 * 1024;

/** xorshift32: fixed seed, so every run writes byte-identical fixtures. */
function prng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s & 255; };
}

/** Manifest XML padded with a comment to exactly `size` bytes (still well-formed, still valid OOXML). */
function padded(xml: string, size: number): string {
  const decl = xml.indexOf('?>') + 2;
  const head = xml.slice(0, decl);
  const body = xml.slice(decl);
  const fill = size - head.length - body.length - '<!---->'.length;
  return `${head}<!--${'x'.repeat(fill)}-->${body}`;
}

function maxManifests(): EntrySpec[] {
  const v = validPackageXml();
  return minimalXlsxEntries([], {
    contentTypes: padded(v.contentTypes, MB), rootRels: padded(v.rootRels, MB),
    workbook: padded(v.workbook, MB), workbookRels: padded(v.workbookRels, MB),
  });
}
const sizeOf = (e: EntrySpec) => (typeof e.data === 'string' ? Buffer.byteLength(e.data) : e.data?.length ?? 0);

/** Random byte at every `period`-th position, zeros elsewhere: compresses to roughly 1/(period/3.5). */
function sparse(size: number, period: number, seed: number): Uint8Array {
  const out = new Uint8Array(size);
  const r = prng(seed);
  for (let i = 0; i < size; i += period) out[i] = r();
  return out;
}

export function fixtures(): Record<string, () => Uint8Array> {
  const cap = FILE_LIMITS.maxTotalUncompressedBytes;
  return {
    // Tiny valid package: baseline.
    'S0-baseline': () => buildZip(minimalXlsxEntries()),
    // Largest accepted FILE: ~25 MB (stored incompressible entry) plus the four manifests at their 1 MB cap each.
    'S1-max-file-25MB-stored': () => {
      const man = maxManifests();
      const r = prng(1);
      const blob = new Uint8Array(FILE_LIMITS.maxFileBytes - 128 * 1024);
      for (let i = 0; i < blob.length; i++) blob[i] = r();
      return buildZip([...man, { name: 'xl/media/blob.bin', data: blob, method: 0 }]);
    },
    // Largest accepted EXPANSION from a tiny file: one 200 MB entry of zeros (total exactly at the actual-size cap).
    'S2-max-expansion-200MB-zeros': () => {
      const man = minimalXlsxEntries();
      const used = man.reduce((a, e) => a + sizeOf(e), 0);
      return buildZip([...man, { name: 'xl/sharedStrings.xml', data: new Uint8Array(cap - used) }]);
    },
    // Largest accepted file that ALSO expands to the 200 MB cap: eight ~25 MB sparse entries (about 25 MB compressed).
    'S3-25MB-compressed-expands-200MB': () => {
      const man = minimalXlsxEntries();
      const used = man.reduce((a, e) => a + sizeOf(e), 0);
      const each = Math.floor((cap - used) / 8);
      const parts: EntrySpec[] = Array.from({ length: 8 }, (_, i) => ({ name: `xl/media/part${i}.bin`, data: sparse(each, 17, 100 + i) }));
      const total = cap - used - each * 8;
      parts.push({ name: 'xl/media/rest.bin', data: sparse(total, 17, 999) });
      return buildZip([...man, ...parts]);
    },
    // Header lies: declares 1 MB, inflates 300 MB. Must stop at the first chunk past the declared size.
    'S4-lying-header-300MB-bomb': () => buildZip([...minimalXlsxEntries(), {
      name: 'xl/bomb.xml', data: new Uint8Array(300 * MB), central: { uncomp: MB }, local: { uncomp: MB },
    }]),
    // Four manifests at the 1 MB cap, nothing else: isolates manifest retention + decode + XML parse.
    'S5-max-manifests-4MB': () => buildZip(maxManifests()),
  };
}

if (process.argv[1]?.endsWith('memFixtures.ts')) {
  const dir = process.argv[2] ?? 'k5mem';
  mkdirSync(dir, { recursive: true });
  for (const [name, make] of Object.entries(fixtures())) {
    const b = make();
    writeFileSync(join(dir, `${name}.xlsx`), b);
    console.log(`${name}: ${b.length} bytes (${(b.length / MB).toFixed(2)} MiB)`);
  }
}
