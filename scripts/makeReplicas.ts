// Generate the same illustrative workbook replicas used by the browser demo.
// Outputs are written to a caller-supplied directory or a fresh OS temp directory.
// These are synthetic examples, never source incident files and never user uploads.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import {
  buildPHEReplica,
  buildRRReplica,
  PHE_CSV_NAME,
  PHE_EXTRA_RECORDS,
  PHE_FIRST_TEST_ID,
  PHE_SHEET_RECORDS,
  PHE_XLS_NAME,
  RR_FILE_NAME,
  type SheetJsWriter,
} from '../src/demo/replicas.ts';
import { validateXls } from '../src/io/cfb.ts';

const writer = XLSX as unknown as SheetJsWriter;
const outputDirectory = process.argv[2]
  ? resolve(process.argv[2])
  : mkdtempSync(join(tmpdir(), 'exorcell-replicas-'));

mkdirSync(outputDirectory, { recursive: true });

const rr = buildRRReplica(writer);
const phe = buildPHEReplica(writer);
const csvBytes = new TextEncoder().encode(phe.csv);

const xlsxSignature = [0x50, 0x4b, 0x03, 0x04]; // ZIP local-file header
const cfbSignature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

const outputs = [
  { name: RR_FILE_NAME, bytes: rr, signature: xlsxSignature },
  { name: PHE_XLS_NAME, bytes: phe.xls, signature: cfbSignature },
];

for (const file of outputs) {
  if (file.bytes.length === 0 || !startsWith(file.bytes, file.signature)) {
    throw new Error('Generated replica ' + file.name + ' is empty or has an invalid container signature.');
  }
  writeFileSync(join(outputDirectory, file.name), file.bytes);
}

if (phe.csv.length === 0 || !phe.csv.startsWith('TestId,SpecimenDate,Region\n')) {
  throw new Error('Generated PHE source CSV is empty or has an unexpected header.');
}
const csvLines = phe.csv.split('\n');
const expectedDataRecords = PHE_SHEET_RECORDS + PHE_EXTRA_RECORDS;
if (csvLines.length !== expectedDataRecords + 2 || csvLines[expectedDataRecords + 1] !== '') {
  throw new Error('Generated PHE source CSV does not have the expected row count and trailing newline.');
}
const firstId = Number(csvLines[1]?.split(',')[0]);
const firstMissingId = Number(csvLines[PHE_SHEET_RECORDS + 1]?.split(',')[0]);
const lastId = Number(csvLines[expectedDataRecords]?.split(',')[0]);
if (firstId !== PHE_FIRST_TEST_ID
  || firstMissingId !== PHE_FIRST_TEST_ID + PHE_SHEET_RECORDS
  || lastId !== PHE_FIRST_TEST_ID + expectedDataRecords - 1) {
  throw new Error('Generated PHE CSV keys are not a contiguous source sequence with the expected truncation boundary.');
}
const xlsInfo = validateXls(phe.xls);
if (xlsInfo.biff !== 'BIFF8') throw new Error('Generated PHE XLS replica is not BIFF8.');
writeFileSync(join(outputDirectory, PHE_CSV_NAME), csvBytes);

const report = [
  ...outputs.map((file) => ({ name: file.name, bytes: file.bytes.length, sha256: createHash('sha256').update(file.bytes).digest('hex') })),
  { name: PHE_CSV_NAME, bytes: csvBytes.length, sha256: createHash('sha256').update(csvBytes).digest('hex') },
];

process.stdout.write(JSON.stringify({ outputDirectory, files: report }, null, 2) + '\n');
