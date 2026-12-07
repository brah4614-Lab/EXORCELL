// Regression tests for scripts/kiro-hooks/check-network-csp.sh.
// Each case builds an isolated REPO_ROOT tree and runs the real guard script.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const GUARD = resolve(__dirname, '../../scripts/kiro-hooks/check-network-csp.sh');
const BASE_HTML =
  '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <title>EXORCELL</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n    <!--EXTRA-->\n  </body>\n</html>\n';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) {
    try { chmodSync(join(r, 'src', 'locked'), 0o755); } catch { /* not present */ }
    rmSync(r, { recursive: true, force: true });
  }
});

interface Tree { src?: string; html?: string; setup?: (root: string) => void }

function runGuard(tree: Tree): { code: number; out: string } {
  const root = mkdtempSync(join(tmpdir(), 'exo-guard-'));
  roots.push(root);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'App.tsx'), `export const ok = 1;\n${tree.src ?? ''}\n`);
  writeFileSync(join(root, 'index.html'), BASE_HTML.replace('<!--EXTRA-->', tree.html ?? ''));
  tree.setup?.(root);
  const r = spawnSync('bash', [GUARD], { env: { ...process.env, REPO_ROOT: root }, encoding: 'utf8' });
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}

const pass = (t: Tree) => expect(runGuard(t).code).toBe(0);
const fail = (t: Tree) => expect(runGuard(t).code).toBe(1);

describe('guard: baseline', () => {
  it('passes a clean tree', () => pass({}));

  it('passes a production dist without the test-only worker marker', () => pass({
    setup: (r) => {
      mkdirSync(join(r, 'dist', 'assets'), { recursive: true });
      writeFileSync(join(r, 'dist', 'assets', 'app.js'), 'const appReady = true;\\n');
    },
  }));

  it('rejects the test-only worker marker if it enters production dist', () => fail({
    setup: (r) => {
      mkdirSync(join(r, 'dist', 'assets'), { recursive: true });
      writeFileSync(join(r, 'dist', 'assets', 'probe.js'), 'EXORCELL_TEST_ONLY_PROBE_WORKER_SENTINEL_20261207\\n');
    },
  }));
});

const NAMESPACES = [
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
  'http://www.w3.org/2001/XMLSchema',
  'http://www.w3.org/2001/XMLSchema-instance',
];

describe('guard: all six approved namespace tokens', () => {
  for (const ns of NAMESPACES) {
    it(`allows exactly "${ns}"`, () => pass({ src: `const ns = "${ns}";` }));
    it(`rejects a same-line external URL next to "${ns}"`, () =>
      fail({ src: `const ns = "${ns}", u = "https://evil.example/x";` }));
    it(`rejects a lookalike host for "${ns}"`, () =>
      fail({ src: `const ns = "${ns.replace('www.w3.org', 'www.w3.org.evil.example')}";` }));
    it(`rejects "${ns}" with an extra suffix`, () => fail({ src: `const ns = "${ns}x";` }));
  }
});

describe('guard: XML namespace allowlist uses exact literal matching', () => {
  it('allows a quoted namespace alone (double, single, backtick)', () => {
    pass({ src: 'const a = "http://www.w3.org/2000/svg";' });
    pass({ src: "const a = 'http://www.w3.org/1999/xlink';" });
    pass({ src: 'const a = `http://www.w3.org/1999/xhtml`;' });
  });
  it('rejects a malicious URL on the same line, before or after the namespace', () => {
    fail({ src: 'const a = "http://www.w3.org/2000/svg", b = "https://evil.example/x";' });
    fail({ src: 'const b = "https://evil.example/x", a = "http://www.w3.org/2000/svg";' });
  });
  it('rejects a near-miss host where "." would match any character in a regex', () => {
    fail({ src: 'const a = "http://wwwXw3Xorg/2000/svg";' });
    fail({ src: 'const a = "http://www.w3.org/2000/svgX";' });
  });
  it('rejects the namespace followed by an unapproved path', () => {
    fail({ src: 'const a = "http://www.w3.org/2000/svg/../../evil";' });
  });
  it('rejects an unquoted namespace mention next to a URL', () => {
    fail({ src: '// see http://www.w3.org/2000/svg and https://evil.example' });
  });
  it('rejects upper- and mixed-case schemes', () => {
    fail({ src: 'const a = "HTTPS://evil.example/x";' });
    fail({ src: 'const a = "Http://evil.example/x";' });
  });
});

describe('guard: fail-closed inputs', () => {
  it('fails when src/ is missing', () => fail({ setup: (r) => rmSync(join(r, 'src'), { recursive: true }) }));
  it('fails when index.html is missing', () => fail({ setup: (r) => rmSync(join(r, 'index.html')) }));
  it('fails when src/ contains a symlink', () =>
    fail({ setup: (r) => symlinkSync('/nonexistent/x.ts', join(r, 'src', 'link.ts')) }));
  // chmod(000) exercises POSIX directory permissions; Windows chmod does not model Windows ACLs.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('fails when find cannot read a subdirectory of src/', () =>
    fail({
      setup: (r) => {
        mkdirSync(join(r, 'src', 'locked'));
        writeFileSync(join(r, 'src', 'locked', 'a.ts'), 'export {};\n');
        chmodSync(join(r, 'src', 'locked'), 0o000);
      },
    }));
});

describe('guard: srcset (quoted and unquoted, protocol-relative)', () => {
  it('passes local srcset candidates', () => pass({ html: '<img src="/a.png" srcset="/a.png 1x, /b.png 2x">' }));
  it('rejects an external second candidate in a quoted srcset', () => {
    fail({ html: '<img src="/a.png" srcset="/a.png 1x, https://evil.example/b.png 2x">' });
    fail({ html: "<img src=\"/a.png\" srcset='/a.png 1x, https://evil.example/b.png 2x'>" });
  });
  it('rejects a protocol-relative candidate in a quoted srcset', () =>
    fail({ html: '<img src="/a.png" srcset="/a.png 1x, //evil.example/b.png 2x">' }));
  it('rejects unquoted external and protocol-relative srcset values', () => {
    fail({ html: '<img src="/a.png" srcset=https://evil.example/b.png>' });
    fail({ html: '<img src="/a.png" srcset=//evil.example/b.png>' });
    fail({ html: '<picture><source srcset=HTTPS://evil.example/b.webp><img src="/a.png"></picture>' });
  });
  it('does not treat data-srcset as a loading attribute', () =>
    pass({ html: '<div data-srcset="https://example.com/doc"></div>' }));
});

describe('guard: meta refresh (quoted and unquoted attributes)', () => {
  it('rejects quoted http-equiv with an external URL', () =>
    fail({ html: '<meta http-equiv="refresh" content="0;url=https://evil.example/">' }));
  it('rejects unquoted http-equiv and unquoted content', () => {
    fail({ html: '<meta http-equiv=refresh content=0;url=https://evil.example/>' });
    fail({ html: '<meta http-equiv=refresh content="0; url=//evil.example/">' });
  });
  it('rejects single-quoted values and reversed attribute order', () => {
    fail({ html: "<meta http-equiv='refresh' content='0;URL=HTTPS://evil.example/'>" });
    fail({ html: '<meta content="0;url=https://evil.example/" http-equiv="REFRESH">' });
  });
  it('rejects a meta refresh split across lines', () =>
    fail({ html: '<meta\n  http-equiv="refresh"\n  content="0;url=https://evil.example/">' }));
  it('rejects plain http and encoded-scheme destinations', () => {
    fail({ html: '<meta http-equiv="refresh" content="0;url=http://evil.example/">' });
    fail({ html: '<meta http-equiv="refresh" content="0;url=https&#58;//evil.example/">' });
    fail({ html: '<meta http-equiv=refresh content="0;url=https&#x3A;//evil.example/">' });
  });
  it('passes a same-origin relative refresh target', () =>
    pass({ html: '<meta http-equiv="refresh" content="5;url=/index.html">' }));
});
