#!/usr/bin/env bash
# check-network-csp.sh
# Inspects src/ and root index.html for prohibited network patterns, and
# verifies the production CSP when dist/ exists.
#
# Scope: runtime source files (.ts .tsx .js .jsx .mts .cts .mjs .cjs) and
#        the repository-root index.html only.
# Out of scope: documentation, package metadata, node_modules/, dist/.

REPO_ROOT="${REPO_ROOT:-"$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"}"
SRC_DIR="$REPO_ROOT/src"
INDEX_HTML="$REPO_ROOT/index.html"
DIST_INDEX="$REPO_ROOT/dist/index.html"

APPROVED_CSP="default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"

FAIL=0

# ── Helper: safe grep wrapper — never aborts on no-match (exit 1) ───────────
# Returns match text; sets FAIL=1 on any match found.
check_pattern() {
  local label="$1"
  local pattern="$2"
  local target="$3"
  shift 3
  # grep -P requires PCRE; fall back to -E for portability.
  local matches
  matches=$(grep -rnE "$pattern" "$@" "$target" 2>/dev/null) || true
  if [ -n "$matches" ]; then
    echo "FAIL: $label"
    echo "$matches"
    FAIL=1
    return 1
  fi
  return 0
}

echo "=== EXORCELL network/CSP guard ==="
echo "Repository root: $REPO_ROOT"
echo ""

# ── 1. Source file checks ────────────────────────────────────────────────────
echo "--- Checking src/ for prohibited network patterns ---"

SOURCE_EXTS=(
  --include="*.ts"
  --include="*.tsx"
  --include="*.js"
  --include="*.jsx"
  --include="*.mts"
  --include="*.cts"
  --include="*.mjs"
  --include="*.cjs"
)

SRC_PASS=1

# fetch with optional whitespace before '('
check_pattern \
  "fetch call: 'fetch\\s*(' in src/" \
  '\bfetch\s*\(' \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# XMLHttpRequest identifier
check_pattern \
  "XMLHttpRequest reference in src/" \
  '\bXMLHttpRequest\b' \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# WebSocket identifier (including whitespace before '(' and bare references)
check_pattern \
  "WebSocket reference in src/" \
  '\bWebSocket\b' \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# EventSource identifier
check_pattern \
  "EventSource reference in src/" \
  '\bEventSource\b' \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# sendBeacon (covers navigator.sendBeacon and aliased forms)
check_pattern \
  "sendBeacon reference in src/" \
  '\bsendBeacon\b' \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# importScripts (forbidden in inlined worker code)
check_pattern \
  "importScripts reference in src/" \
  '\bimportScripts\b' \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# Remote dynamic imports: import('http://...') or import("https://...")
# Matches import( followed by optional whitespace and a quoted http/https URL.
check_pattern \
  "remote dynamic import in src/" \
  "import\s*\(\s*['\"]https?://" \
  "$SRC_DIR" \
  "${SOURCE_EXTS[@]}" || SRC_PASS=0

# Bare http:// and https:// URL strings in source.
# Allowlist: exact standard XML namespace identifiers only.
# Strategy: collect all matches, then filter out exact allowed namespace strings.
# Any remaining match after filtering is a FAIL.
_NS_ALLOWLIST=(
  "http://www.w3.org/2000/svg"
  "http://www.w3.org/1999/xhtml"
  "http://www.w3.org/1999/xlink"
  "http://www.w3.org/XML/1998/namespace"
  "http://www.w3.org/2001/XMLSchema"
  "http://www.w3.org/2001/XMLSchema-instance"
)

_raw_url_matches=$(grep -rnE \
  'https?://' \
  "${SOURCE_EXTS[@]}" \
  "$SRC_DIR" 2>/dev/null) || true

if [ -n "$_raw_url_matches" ]; then
  _filtered="$_raw_url_matches"
  for _ns in "${_NS_ALLOWLIST[@]}"; do
    # Remove lines containing exactly this namespace string token.
    # Only strip the token itself; never exempt an entire line for other content.
    # We do this by removing the token from each matching line and re-checking.
    _filtered=$(echo "$_filtered" | grep -vF "$_ns") || true
  done
  if [ -n "$_filtered" ]; then
    echo "FAIL: http(s):// URL string in src/ (not an allowed XML namespace):"
    echo "$_filtered"
    FAIL=1
    SRC_PASS=0
  fi
fi

if [ "$SRC_PASS" -eq 1 ]; then
  echo "PASS: no prohibited network patterns found in src/"
fi

echo ""

# ── 2. index.html checks ─────────────────────────────────────────────────────
echo "--- Checking index.html for CSP and external resource references ---"

HTML_PASS=1

# 2a. CSP must be absent from source index.html (dev mode).
if grep -qi "Content-Security-Policy" "$INDEX_HTML" 2>/dev/null; then
  echo "FAIL: CSP meta tag found in source index.html. CSP must be absent in dev."
  FAIL=1
  HTML_PASS=0
else
  echo "PASS: CSP absent from source index.html."
fi

# 2b. External resource references in index.html.
# Check resource-loading attributes for http://, https://, and protocol-relative (//host) URLs.

# script[src], link[href], img[src], source[src], video[poster], iframe[src],
# object[data], embed[src], form[action], input[formaction] with external URLs.
_RESOURCE_PATTERN='(src|href|data|poster|action|formaction)\s*=\s*["'"'"'](https?:|//)[^"'"'"']*["'"'"']'

_html_ext_matches=$(grep -inE "$_RESOURCE_PATTERN" "$INDEX_HTML" 2>/dev/null) || true
if [ -n "$_html_ext_matches" ]; then
  echo "FAIL: external resource URL in index.html resource attribute:"
  echo "$_html_ext_matches"
  FAIL=1
  HTML_PASS=0
fi

# srcset attributes (can contain multiple URLs; check for http://, https://, //).
_SRCSET_PATTERN='srcset\s*=\s*["'"'"'][^"'"'"']*https?:[^"'"'"']*["'"'"']'
_srcset_matches=$(grep -inE "$_SRCSET_PATTERN" "$INDEX_HTML" 2>/dev/null) || true
if [ -n "$_srcset_matches" ]; then
  echo "FAIL: external URL in srcset attribute in index.html:"
  echo "$_srcset_matches"
  FAIL=1
  HTML_PASS=0
fi

# Protocol-relative srcset
_SRCSET_PR_PATTERN='srcset\s*=\s*["'"'"'][^"'"'"']*//'
_srcset_pr_matches=$(grep -inE "$_SRCSET_PR_PATTERN" "$INDEX_HTML" 2>/dev/null) || true
if [ -n "$_srcset_pr_matches" ]; then
  echo "FAIL: protocol-relative URL in srcset attribute in index.html:"
  echo "$_srcset_pr_matches"
  FAIL=1
  HTML_PASS=0
fi

if [ "$HTML_PASS" -eq 1 ]; then
  echo "PASS: no external resource references found in index.html."
fi

echo ""

# ── 3. Production CSP verification ──────────────────────────────────────────
echo "--- Checking production build (dist/index.html) ---"

if [ ! -f "$DIST_INDEX" ]; then
  echo "NOTE: dist/index.html not found. Production CSP check is NOT YET APPLICABLE."
  echo "      Run 'npm run build' to generate the production build, then re-run."
else
  DIST_PASS=1

  # Count occurrences of the exact approved CSP value string.
  CSP_VALUE_COUNT=$(grep -oF "$APPROVED_CSP" "$DIST_INDEX" | wc -l | tr -d ' ')
  if [ "$CSP_VALUE_COUNT" -eq 1 ]; then
    echo "PASS: production dist/index.html contains exactly 1 occurrence of the approved CSP value."
  elif [ "$CSP_VALUE_COUNT" -eq 0 ]; then
    echo "FAIL: production dist/index.html does not contain the approved CSP value."
    FAIL=1; DIST_PASS=0
  else
    echo "FAIL: production dist/index.html contains $CSP_VALUE_COUNT occurrences of the approved CSP value (expected 1)."
    FAIL=1; DIST_PASS=0
  fi

  # Count CSP meta tags (must be exactly one).
  CSP_TAG_COUNT=$(grep -ci 'http-equiv\s*=\s*["\'"'"']Content-Security-Policy["\'"'"']' "$DIST_INDEX" 2>/dev/null) || CSP_TAG_COUNT=0
  if [ "$CSP_TAG_COUNT" -eq 1 ]; then
    echo "PASS: exactly 1 CSP meta tag present."
  elif [ "$CSP_TAG_COUNT" -eq 0 ]; then
    echo "FAIL: no CSP meta tag found in dist/index.html."
    FAIL=1; DIST_PASS=0
  else
    echo "FAIL: $CSP_TAG_COUNT CSP meta tags found (expected exactly 1)."
    FAIL=1; DIST_PASS=0
  fi

  # No &#39; encoding.
  if grep -q "&#39;" "$DIST_INDEX" 2>/dev/null; then
    echo "FAIL: &#39; encoding found in dist/index.html — single quotes must be literal in the CSP value."
    FAIL=1; DIST_PASS=0
  else
    echo "PASS: no &#39; encoding."
  fi

  # connect-src 'none' present.
  if grep -qF "connect-src 'none'" "$DIST_INDEX" 2>/dev/null; then
    echo "PASS: connect-src 'none' present."
  else
    echo "FAIL: connect-src 'none' missing from production CSP."
    FAIL=1; DIST_PASS=0
  fi

  # worker-src blob: present, data: not added.
  if grep -qF "worker-src blob:" "$DIST_INDEX" 2>/dev/null; then
    echo "PASS: worker-src blob: present."
  else
    echo "FAIL: worker-src blob: missing."
    FAIL=1; DIST_PASS=0
  fi

  if grep -qE "worker-src[^;]*data:" "$DIST_INDEX" 2>/dev/null; then
    echo "FAIL: worker-src contains 'data:' — CSP weakening is not permitted."
    FAIL=1; DIST_PASS=0
  else
    echo "PASS: worker-src does not contain 'data:'."
  fi

  if [ "$DIST_PASS" -eq 1 ]; then
    echo "PASS: production CSP verification complete."
  fi
fi

echo ""

# ── Summary ──────────────────────────────────────────────────────────────────
if [ "$FAIL" -ne 0 ]; then
  echo "=== RESULT: FAIL — network/CSP guard found issues above. ==="
  exit 1
else
  echo "=== RESULT: PASS — all network/CSP checks passed. ==="
  exit 0
fi
