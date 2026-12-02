#!/usr/bin/env bash
# check-network-csp.sh
# Inspects src/ and index.html for prohibited network patterns, and verifies
# the production CSP when dist/ exists.
#
# This script inspects runtime source files and the root index.html only.
# It does not inspect documentation, package metadata, or the SheetJS
# installation URL in package.json.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC_DIR="$REPO_ROOT/src"
INDEX_HTML="$REPO_ROOT/index.html"
DIST_INDEX="$REPO_ROOT/dist/index.html"

APPROVED_CSP="default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"

FAIL=0

echo "=== EXORCELL network/CSP guard ==="
echo "Repository root: $REPO_ROOT"
echo ""

# ── 1. Check source files for prohibited network patterns ───────────────────
echo "--- Checking src/ for prohibited network patterns ---"

# Patterns that must not appear in runtime source files.
PROHIBITED_PATTERNS=(
  "fetch("
  "XMLHttpRequest"
  "navigator.sendBeacon"
  "WebSocket("
  "new EventSource"
  "import.meta.resolve"
)

for PATTERN in "${PROHIBITED_PATTERNS[@]}"; do
  MATCHES=$(grep -rn --include="*.ts" --include="*.tsx" --include="*.js" --include="*.jsx" \
    "$PATTERN" "$SRC_DIR" 2>/dev/null || true)
  if [ -n "$MATCHES" ]; then
    echo "FAIL: prohibited network pattern '$PATTERN' found in src/:"
    echo "$MATCHES"
    FAIL=1
  fi
done

if [ $FAIL -eq 0 ]; then
  echo "PASS: no prohibited network patterns found in src/"
fi

echo ""

# ── 2. Check root index.html for unexpected CSP in dev source ────────────────
echo "--- Checking index.html (source / dev) ---"
if grep -qi "Content-Security-Policy" "$INDEX_HTML" 2>/dev/null; then
  echo "FAIL: CSP meta tag found in source index.html. CSP must be absent in dev; it is injected only at build time."
  FAIL=1
else
  echo "PASS: CSP absent from source index.html (correct for dev mode)"
fi

echo ""

# ── 3. Verify production CSP in dist/ if it exists ──────────────────────────
echo "--- Checking production build (dist/index.html) ---"
if [ ! -f "$DIST_INDEX" ]; then
  echo "NOTE: dist/index.html not found. Production CSP check is NOT YET APPLICABLE."
  echo "      Run 'npm run build' to generate the production build, then re-run this check."
else
  # Count occurrences of the approved literal string.
  COUNT=$(grep -oF "$APPROVED_CSP" "$DIST_INDEX" | wc -l | tr -d ' ')
  if [ "$COUNT" -eq 1 ]; then
    echo "PASS: production dist/index.html contains exactly 1 CSP meta tag with the approved literal string."
  elif [ "$COUNT" -eq 0 ]; then
    echo "FAIL: production dist/index.html does not contain the approved CSP string."
    FAIL=1
  else
    echo "FAIL: production dist/index.html contains $COUNT occurrences of the CSP string (expected exactly 1)."
    FAIL=1
  fi

  # Check for &#39; encoding (must be absent — single quotes must be literal).
  if grep -q "&#39;" "$DIST_INDEX"; then
    echo "FAIL: CSP in dist/index.html contains &#39; encoding. Single quotes must be literal in the CSP value."
    FAIL=1
  else
    echo "PASS: no &#39; encoding in dist/index.html."
  fi

  # Verify connect-src 'none' is present.
  if grep -qF "connect-src 'none'" "$DIST_INDEX"; then
    echo "PASS: connect-src 'none' present."
  else
    echo "FAIL: connect-src 'none' missing from production CSP."
    FAIL=1
  fi

  # Verify worker-src blob: is present and data: is NOT added.
  if grep -qF "worker-src blob:" "$DIST_INDEX"; then
    echo "PASS: worker-src blob: present."
  else
    echo "FAIL: worker-src blob: missing from production CSP."
    FAIL=1
  fi

  if grep -qE "worker-src[^;]*data:" "$DIST_INDEX"; then
    echo "FAIL: worker-src contains 'data:' — this weakens the CSP and must not be added."
    FAIL=1
  else
    echo "PASS: worker-src does not contain 'data:'."
  fi
fi

echo ""

# ── Summary ─────────────────────────────────────────────────────────────────
if [ $FAIL -ne 0 ]; then
  echo "=== RESULT: FAIL — network/CSP guard found issues above. ==="
  exit 1
else
  echo "=== RESULT: PASS — all network/CSP checks passed. ==="
  exit 0
fi
