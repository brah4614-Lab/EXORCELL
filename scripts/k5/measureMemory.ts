// K5 worst-case memory measurement for Stage A (+ OOXML classification), Node worker_threads.
// Peak = the kernel's resident-set high-water mark (VmHWM) of the whole process, read from /proc;
// no sampling gaps. Each fixture runs in a fresh process. Baseline = RSS after the input is loaded.
// Usage: node scripts/k5/measureMemory.ts <fixtureDir>            (driver: runs every fixture)
//        node scripts/k5/measureMemory.ts one <fixtureFile>       (child: one fixture, prints JSON)
import { Worker } from 'node:worker_threads';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const status = (key: string): number => {
  const m = readFileSync('/proc/self/status', 'utf8').match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'));
  return m ? Number(m[1]) * 1024 : NaN;
};
const mib = (n: number) => Math.round((n / 1048576) * 10) / 10;

async function one(file: string) {
  const worker = new Worker(new URL('./memWorker.ts', import.meta.url), { workerData: { file } });
  const loaded = await new Promise<{ bytes: number }>((res, rej) => { worker.once('message', res); worker.once('error', rej); });
  const baseRss = status('VmRSS');
  const baseHwm = status('VmHWM');
  worker.postMessage('go');
  const done = await new Promise<Record<string, unknown>>((res, rej) => { worker.once('message', res); worker.once('error', rej); });
  const peak = status('VmHWM');
  const mu = process.memoryUsage();
  await worker.terminate();
  console.log(JSON.stringify({
    file, fileBytes: loaded.bytes, baseRssMiB: mib(baseRss), baseHwmMiB: mib(baseHwm), peakRssMiB: mib(peak), peakOverBaseMiB: mib(peak - baseRss),
    endRssMiB: mib(status('VmRSS')), arrayBuffersMiBAtEnd: mib(mu.arrayBuffers), node: process.version, result: done,
  }));
}

if (process.argv[2] === 'one') {
  await one(process.argv[3]);
} else {
  const dir = resolve(process.argv[2] ?? 'k5mem');
  console.log(`node ${process.version} ${process.platform}/${process.arch}`);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.xlsx')).sort()) {
    const out = execFileSync(process.execPath, [process.argv[1], 'one', join(dir, f)], { encoding: 'utf8', maxBuffer: 1 << 20 });
    console.log(out.trim());
  }
}
