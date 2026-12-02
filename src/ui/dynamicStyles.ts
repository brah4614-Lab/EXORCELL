// CSP-friendly dynamic styling. The production CSP is `style-src 'self'` (no 'unsafe-inline'),
// so the UI never writes style attributes. Values that change at runtime (virtualized grid
// offsets, progress width) are set on rules of one constructed stylesheet via the CSSOM.
let sheet: CSSStyleSheet | null = null;
const rules = new Map<string, CSSStyleRule>();

function ensureSheet(): CSSStyleSheet | null {
  if (sheet) return sheet;
  if (typeof document === 'undefined' || typeof CSSStyleSheet === 'undefined' || !('adoptedStyleSheets' in document)) return null;
  sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  return sheet;
}

/** Sets declarations for a selector, creating the rule once and updating it afterwards. */
export function setRule(selector: string, decls: Record<string, string>): void {
  const s = ensureSheet();
  if (!s) return;
  let rule = rules.get(selector);
  if (!rule) {
    const idx = s.insertRule(`${selector} {}`, s.cssRules.length);
    rule = s.cssRules[idx] as CSSStyleRule;
    rules.set(selector, rule);
  }
  for (const [k, v] of Object.entries(decls)) rule.style.setProperty(k, v);
}
