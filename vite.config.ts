import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

// Exact approved CSP — must not be weakened, expanded, or reordered.
const APPROVED_CSP =
  "default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

const CSP_META_TAG = `<meta http-equiv="Content-Security-Policy" content="${APPROVED_CSP}">`;

/**
 * Injects the production CSP meta tag into index.html at build time only.
 * Uses raw string insertion (not the tag-descriptor return form) because
 * Vite 8.4.0 encodes single quotes in directive values as &#39; in the
 * tag-descriptor path, which breaks the required exact-literal string.
 */
function cspPlugin(): Plugin {
  return {
    name: 'exorcell-csp',
    apply: 'build',
    transformIndexHtml(html: string): string {
      // Guard: fail the build if no <head> insertion point exists.
      if (!html.includes('<head>')) {
        throw new Error(
          '[exorcell-csp] Cannot inject CSP: <head> tag not found in index.html.'
        );
      }

      // Guard: fail the build if a CSP meta tag already exists.
      if (
        html.includes('Content-Security-Policy') ||
        html.includes('content-security-policy')
      ) {
        throw new Error(
          '[exorcell-csp] CSP meta tag already present in index.html. Remove it before building.'
        );
      }

      // Insert the CSP meta tag immediately after <head>.
      const result = html.replace('<head>', `<head>\n    ${CSP_META_TAG}`);

      // Guard: verify exactly one occurrence of the approved literal string.
      const occurrences = result.split(APPROVED_CSP).length - 1;
      if (occurrences !== 1) {
        throw new Error(
          `[exorcell-csp] Expected exactly 1 CSP occurrence after injection, found ${occurrences}.`
        );
      }

      return result;
    },
  };
}

export default defineConfig({
  // Relative asset URLs so the same static build works at a domain root or under a
  // sub-path (GitHub Pages project site: /EXORCELL/). Assets stay same-origin ('self').
  base: './',
  plugins: [react(), cspPlugin()],

  worker: {
    format: 'es',
  },

  build: {
    target: 'es2022',
  },
});
