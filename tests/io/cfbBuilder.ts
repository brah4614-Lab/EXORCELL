// Test-only minimal CFB (v3, 512-byte sectors) writer: one stream, regular or mini.
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const FREESECT = 0xffffffff;

export function bofBiff8(): Uint8Array {
  const b = new Uint8Array(20);
  const dv = new DataView(b.buffer);
  dv.setUint16(0, 0x0809, true); dv.setUint16(2, 16, true); dv.setUint16(4, 0x0600, true); dv.setUint16(6, 0x0005, true);
  return b;
}

export function buildCfb(streamName: string, content: Uint8Array): Uint8Array {
  const S = 512;
  const mini = content.length < 4096;
  // Sector layout: 0 FAT, 1 directory, [2 mini FAT, 3.. mini stream container] or [2.. stream]
  const dataSectors = Math.ceil((mini ? Math.ceil(content.length / 64) * 64 : content.length) / S) || 1;
  const total = 2 + (mini ? 1 : 0) + dataSectors;
  const out = new Uint8Array(S * (total + 1));
  const dv = new DataView(out.buffer);
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((v, i) => { out[i] = v; });
  dv.setUint16(24, 0x003e, true); dv.setUint16(26, 3, true); dv.setUint16(28, 0xfffe, true);
  dv.setUint16(30, 9, true); dv.setUint16(32, 6, true);
  dv.setUint32(44, 1, true); // one FAT sector
  dv.setUint32(48, 1, true); // directory at sector 1
  dv.setUint32(56, 4096, true);
  dv.setUint32(60, mini ? 2 : ENDOFCHAIN, true); dv.setUint32(64, mini ? 1 : 0, true);
  dv.setUint32(68, ENDOFCHAIN, true); dv.setUint32(72, 0, true);
  for (let i = 0; i < 109; i++) dv.setUint32(76 + i * 4, i === 0 ? 0 : FREESECT, true);
  const sec = (n: number) => (n + 1) * S;
  // FAT
  const fat = (i: number, v: number) => dv.setUint32(sec(0) + i * 4, v, true);
  for (let i = 0; i < S / 4; i++) fat(i, FREESECT);
  fat(0, FATSECT); fat(1, ENDOFCHAIN);
  const first = mini ? 3 : 2;
  if (mini) fat(2, ENDOFCHAIN);
  for (let i = 0; i < dataSectors; i++) fat(first + i, i === dataSectors - 1 ? ENDOFCHAIN : first + i + 1);
  // Directory
  const entry = (idx: number, name: string, type: number, start: number, size: number) => {
    const p = sec(1) + idx * 128;
    for (let i = 0; i < name.length; i++) dv.setUint16(p + i * 2, name.charCodeAt(i), true);
    dv.setUint16(p + 64, (name.length + 1) * 2, true);
    out[p + 66] = type;
    dv.setUint32(p + 68, FREESECT, true); dv.setUint32(p + 72, FREESECT, true); dv.setUint32(p + 76, idx === 0 ? 1 : FREESECT, true);
    dv.setUint32(p + 116, start, true); dv.setUint32(p + 120, size, true);
  };
  if (mini) {
    entry(0, 'Root Entry', 5, first, Math.ceil(content.length / 64) * 64);
    entry(1, streamName, 2, 0, content.length);
    const n = Math.ceil(content.length / 64);
    for (let i = 0; i < S / 4; i++) dv.setUint32(sec(2) + i * 4, i < n ? (i === n - 1 ? ENDOFCHAIN : i + 1) : FREESECT, true);
  } else {
    entry(0, 'Root Entry', 5, ENDOFCHAIN, 0);
    entry(1, streamName, 2, first, content.length);
  }
  out.set(content, sec(first));
  return out;
}
