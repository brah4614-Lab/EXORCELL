#!/usr/bin/env bash
# check-network-csp.sh
# Inspects src/ and root index.html for prohibited network patterns, and
# verifies the production CSP when dist/ exists.
#
# Scope: runtime source files (.ts .tsx .js .jsx .mts .cts .mjs .cjs) and
#        the repository-root index.html only.
# Out of scope: documentation, package metadata, node_modules/, dist/.
#
# REPO_ROOT may be overridden via environment for isolated testing.
# Default: derived from this script's own location.

set -euo pipefail

REPO_ROOT="${REPO_ROOT:-"$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"}"
SRC_DIR="$REPO_ROOT/src"
INDEX_HTML="$REPO_ROOT/index.html"
DIST_INDEX="$REPO_ROOT/dist/index.html"

APPROVED_CSP="default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"

FAIL=0

# ── Helper: safe grep wrapper compatible with set -euo pipefail ─────────────
# grep exit 0 = match found (may be a FAIL depending on caller)
# grep exit 1 = no match (expected for negative checks, never an error)
# grep exit >1 = I/O or usage error (always a scan FAIL)
#
# Usage: safe_grep LABEL FAIL_REF [-OPTIONS...] [--include=...] TARGET
# Sets the named variable FAIL_REF to 1 on match or scan error.
# Prints the matching lines (or scan error message) to stdout.
# Never aborts the script regardless of grep's exit code.
safe_grep() {
  local label="$1"
  local -n _sg_fail="$2"
  shift 2
  local _sg_out="" _sg_exit=0
  _sg_out=$(grep "$@" 2>&1) || _sg_exit=$?
  if [ "$_sg_exit" -gt 1 ]; then
    echo "SCAN ERROR [$label]: grep exited with code $_sg_exit"
    echo "$_sg_out"
    _sg_fail=1
    return 0
  fi
  if [ "$_sg_exit" -eq 0 ] && [ -n "$_sg_out" ]; then
    echo "FAIL: $label"
    echo "$_sg_out"
    _sg_fail=1
  fi
}

# ── Helper: safe sed-pipe wrapper ────────────────────────────────────────────
# Runs: echo INPUT | sed ARGS
# Returns processed output. Treats sed error as FAIL.
safe_sed_pipe() {
  local label="$1"
  local -n _sp_fail="$2"
  local input="$3"
  shift 3
  local _sp_out="" _sp_exit=0
  _sp_out=$(echo "$input" | sed "$@" 2>&1) || _sp_exit=$?
  if [ "$_sp_exit" -ne 0 ]; then
    echo "SCAN ERROR [$label]: sed exited with code $_sp_exit"
    _sp_fail=1
    echo ""
    return 0
  fi
  echo "$_sp_out"
}

echo "=== EXORCELL network/CSP guard ==="
echo "Repository root: $REPO_ROOT"
echo ""

# ── Fail-closed: verify required inputs exist and are readable ───────────────
echo "--- Precondition checks ---"
PRE_PASS=1

if [ ! -d "$SRC_DIR" ]; then
  echo "FAIL: src/ directory not found or not a directory: $SRC_DIR"
  FAIL=1; PRE_PASS=0
elif [ ! -r "$SRC_DIR" ]; then
  echo "FAIL: src/ directory not readable: $SRC_DIR"
  FAIL=1; PRE_PASS=0
fi

if [ ! -f "$INDEX_HTML" ]; then
  echo "FAIL: index.html not found or not a regular file: $INDEX_HTML"
  FAIL=1; PRE_PASS=0
elif [ ! -r "$INDEX_HTML" ]; then
  echo "FAIL: index.html not readable: $INDEX_HTML"
  FAIL=1; PRE_PASS=0
fi

# Detect symlinked source files (symlinks are suspect — they may point outside src/)
# Any non-zero find exit (unreadable subdirectory, I/O error) fails closed.
_symlinks="" _find_exit=0
_symlinks=$(find "$SRC_DIR" -type l 2>&1) || _find_exit=$?
if [ "$_find_exit" -ne 0 ]; then
  echo "SCAN ERROR [symlink scan]: find exited with code $_find_exit"
  echo "$_symlinks"
  FAIL=1; PRE_PASS=0
elif [ -n "$_symlinks" ]; then
  echo "FAIL: symlinked files found in src/ — symlinks are not permitted in runtime source:"
  echo "$_symlinks"
  FAIL=1; PRE_PASS=0
fi

if [ "$PRE_PASS" -eq 1 ]; then
  echo "PASS: preconditions met."
fi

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

# fetch with optional whitespace before '(' — identifier-aware (\b)
safe_grep "fetch\\s*( in src/" FAIL \
  -rnP --include="*.ts" --include="*.tsx" --include="*.js" --include="*.jsx" \
  --include="*.mts" --include="*.cts" --include="*.mjs" --include="*.cjs" \
  '\bfetch\s*\(' "$SRC_DIR" || SRC_PASS=0

# XMLHttpRequest identifier
safe_grep "XMLHttpRequest in src/" FAIL \
  -rnP "${SOURCE_EXTS[@]}" '\bXMLHttpRequest\b' "$SRC_DIR" || SRC_PASS=0

# WebSocket identifier (bare reference or call)
safe_grep "WebSocket in src/" FAIL \
  -rnP "${SOURCE_EXTS[@]}" '\bWebSocket\b' "$SRC_DIR" || SRC_PASS=0

# EventSource identifier
safe_grep "EventSource in src/" FAIL \
  -rnP "${SOURCE_EXTS[@]}" '\bEventSource\b' "$SRC_DIR" || SRC_PASS=0

# sendBeacon (aliased or direct)
safe_grep "sendBeacon in src/" FAIL \
  -rnP "${SOURCE_EXTS[@]}" '\bsendBeacon\b' "$SRC_DIR" || SRC_PASS=0

# importScripts (forbidden in inlined worker)
safe_grep "importScripts in src/" FAIL \
  -rnP "${SOURCE_EXTS[@]}" '\bimportScripts\b' "$SRC_DIR" || SRC_PASS=0

# Remote dynamic imports: import( "https://..." ) — case-insensitive scheme
safe_grep "remote dynamic import in src/" FAIL \
  -rnPi "${SOURCE_EXTS[@]}" "import\s*\(\s*['\"]https?://" "$SRC_DIR" || SRC_PASS=0

# ── URL allowlist check ──────────────────────────────────────────────────────
# Allowed: exact quoted standard XML namespace identifiers only.
# Approach:
#  1. Collect all lines with case-insensitive http(s):// (grep exit 1 = no URLs = fine).
#  2. For each allowed namespace, strip only the exact quoted token (both " and ')
#     using sed. This removes the token but not the rest of the line.
#  3. After all removals, re-check the remaining text for http(s):// (case-insensitive).
#  4. Any surviving match is a FAIL.
_NS_ALLOWLIST=(
  "http://www.w3.org/2000/svg"
  "http://www.w3.org/1999/xhtml"
  "http://www.w3.org/1999/xlink"
  "http://www.w3.org/XML/1998/namespace"
  "http://www.w3.org/2001/XMLSchema"
  "http://www.w3.org/2001/XMLSchema-instance"
)

_raw_url_out="" _raw_url_exit=0
_raw_url_out=$(grep -rnPi "${SOURCE_EXTS[@]}" 'https?://' "$SRC_DIR" 2>&1) \
  || _raw_url_exit=$?

if [ "$_raw_url_exit" -gt 1 ]; then
  echo "SCAN ERROR [http(s):// URL scan]: grep exited with code $_raw_url_exit"
  echo "$_raw_url_out"
  FAIL=1; SRC_PASS=0
elif [ "$_raw_url_exit" -eq 0 ] && [ -n "$_raw_url_out" ]; then
  # Lines with URLs found — apply allowlist token removal.
  _filtered="$_raw_url_out"
  for _ns in "${_NS_ALLOWLIST[@]}"; do
    # Strip only the exact quoted token ("ns", 'ns' or `ns`) using bash literal
    # string replacement (quoted patterns are matched literally, never as a
    # regex or glob: '.' in the namespace is not a wildcard). A prefix, suffix,
    # near-miss host or any additional URL on the same line survives.
    _filtered="${_filtered//"\"${_ns}\""/__NS_REMOVED__}"
    _filtered="${_filtered//"'${_ns}'"/__NS_REMOVED__}"
    _filtered="${_filtered//"\`${_ns}\`"/__NS_REMOVED__}"
  done
  # Re-check for any surviving http(s):// (case-insensitive) in the filtered output.
  _residual="" _res_exit=0
  _residual=$(echo "$_filtered" | grep -iP 'https?://' 2>&1) || _res_exit=$?
  if [ "$_res_exit" -gt 1 ]; then
    echo "SCAN ERROR [residual URL check]: grep exited with $_res_exit"
    FAIL=1; SRC_PASS=0
  elif [ "$_res_exit" -eq 0 ] && [ -n "$_residual" ]; then
    echo "FAIL: http(s):// URL in src/ not covered by XML namespace allowlist:"
    echo "$_residual"
    FAIL=1; SRC_PASS=0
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
_csp_check_exit=0
grep -qi "Content-Security-Policy" "$INDEX_HTML" 2>/dev/null || _csp_check_exit=$?
if [ "$_csp_check_exit" -gt 1 ]; then
  echo "SCAN ERROR [CSP presence check]: grep exited $_csp_check_exit"
  FAIL=1; HTML_PASS=0
elif [ "$_csp_check_exit" -eq 0 ]; then
  echo "FAIL: CSP meta tag found in source index.html. CSP must be absent in dev."
  FAIL=1; HTML_PASS=0
else
  echo "PASS: CSP absent from source index.html."
fi

# 2b. Flatten index.html (collapse newlines) for multi-line attribute scanning.
# This catches attributes split across lines.
_flat_html="" _flat_exit=0
_flat_html=$(tr -s ' \t\r\n' ' ' < "$INDEX_HTML" 2>&1) || _flat_exit=$?
if [ "$_flat_exit" -ne 0 ]; then
  echo "SCAN ERROR [flatten index.html]: tr exited with $_flat_exit"
  FAIL=1; HTML_PASS=0
fi

if [ "$HTML_PASS" -eq 1 ] || [ -n "$_flat_html" ]; then

  # 2c. Resource attribute scan on flattened HTML.
  # Covers: src, href, data, poster, action, formaction (quoted and unquoted).
  # Excludes data-* attributes via negative lookbehind (?<![a-z-]).
  # Detects: http://, https://, protocol-relative (//host).
  # Case-insensitive on attribute names and URL schemes.
  #
  # Pattern breakdown:
  #   (?<![a-z0-9_-])   — not preceded by identifier chars (excludes data-src etc.)
  #   (src|href|data|poster|action|formaction|xlink:href)  — attribute names
  #   \s*=\s*           — = with optional whitespace
  #   (?:               — value is either:
  #     ["\']           —   quoted: opening quote
  #     \s*             —   optional leading whitespace inside quote
  #     (https?:|//)    —   http://, https://, or //
  #   |                 — or:
  #     (https?:|//)    —   unquoted: starts directly with scheme
  #   )
  _ATTR_PAT='(?<![a-z0-9_-])(src|href|data|poster|action|formaction)\s*=\s*(?:["\'"'"']\s*(https?:|//)|https?:|//)'
  _XLINK_PAT='xlink:href\s*=\s*(?:["\'"'"']\s*(https?:|//)|https?:|//)'

  _attr_out="" _attr_exit=0
  _attr_out=$(echo "$_flat_html" | grep -iPo "$_ATTR_PAT" 2>&1) || _attr_exit=$?
  if [ "$_attr_exit" -gt 1 ]; then
    echo "SCAN ERROR [resource attribute scan]: grep exited $_attr_exit"
    FAIL=1; HTML_PASS=0
  elif [ "$_attr_exit" -eq 0 ] && [ -n "$_attr_out" ]; then
    echo "FAIL: external URL in resource attribute in index.html:"
    echo "$_attr_out"
    # Also show line context from original file for usability
    _attr_ctx_out="" _attr_ctx_exit=0
    _attr_ctx_out=$(grep -inP "$_ATTR_PAT" "$INDEX_HTML" 2>&1) || _attr_ctx_exit=$?
    [ "$_attr_ctx_exit" -le 1 ] && [ -n "$_attr_ctx_out" ] && echo "$_attr_ctx_out"
    FAIL=1; HTML_PASS=0
  fi

  _xlink_out="" _xlink_exit=0
  _xlink_out=$(echo "$_flat_html" | grep -iPo "$_XLINK_PAT" 2>&1) || _xlink_exit=$?
  if [ "$_xlink_exit" -gt 1 ]; then
    echo "SCAN ERROR [xlink:href scan]: grep exited $_xlink_exit"
    FAIL=1; HTML_PASS=0
  elif [ "$_xlink_exit" -eq 0 ] && [ -n "$_xlink_out" ]; then
    echo "FAIL: external URL in xlink:href in index.html:"
    echo "$_xlink_out"
    FAIL=1; HTML_PASS=0
  fi

  # 2d. srcset: inspect every candidate URL in srcset attribute values.
  # Flatten: collect all srcset="..." values, split by comma, check each candidate.
  # Detects: http://, https://, protocol-relative (//host) in any candidate.
  # Quoted ("..." or '...') and unquoted values; data-srcset is excluded.
  _SRCSET_VAL_PAT='(?<![a-z0-9_-])srcset\s*=\s*(?:"[^"]*"|'"'"'[^'"'"']*'"'"'|[^\s"'"'"'>]+)'
  _srcset_raw="" _srcset_exit=0
  _srcset_raw=$(echo "$_flat_html" | grep -iPo "$_SRCSET_VAL_PAT" 2>&1) || _srcset_exit=$?
  if [ "$_srcset_exit" -gt 1 ]; then
    echo "SCAN ERROR [srcset scan]: grep exited $_srcset_exit"
    FAIL=1; HTML_PASS=0
  elif [ "$_srcset_exit" -eq 0 ] && [ -n "$_srcset_raw" ]; then
    # Check the entire srcset value for external URLs
    _srcset_ext="" _srcset_ext_exit=0
    _srcset_ext=$(echo "$_srcset_raw" | grep -iP 'https?:|//' 2>&1) || _srcset_ext_exit=$?
    if [ "$_srcset_ext_exit" -gt 1 ]; then
      echo "SCAN ERROR [srcset external URL check]: grep exited $_srcset_ext_exit"
      FAIL=1; HTML_PASS=0
    elif [ "$_srcset_ext_exit" -eq 0 ] && [ -n "$_srcset_ext" ]; then
      echo "FAIL: external URL in srcset in index.html:"
      echo "$_srcset_ext"
      FAIL=1; HTML_PASS=0
    fi
  fi

  # 2e. Meta refresh: detect external destinations.
  # Covers: http://, https://, protocol-relative, and HTML-encoded schemes
  # (e.g., https&#58;// or https&#x3A;//).
  # This is a static check of root index.html only.
  # http-equiv value may be double-quoted, single-quoted or unquoted, in any
  # attribute order; content= may likewise be quoted or unquoted.
  _META_REFRESH_PAT='<\s*meta\b[^>]*(?<![a-z0-9_-])http-equiv\s*=\s*(?:"\s*refresh\s*"|'"'"'\s*refresh\s*'"'"'|refresh(?=[\s/>]))[^>]*>'
  _SCHEME_PAT='(https?://|//[^/]|https?&#[x0-9][^;]*;)'

  _meta_raw="" _meta_exit=0
  _meta_raw=$(echo "$_flat_html" | grep -iPo "$_META_REFRESH_PAT" 2>&1) || _meta_exit=$?
  if [ "$_meta_exit" -gt 1 ]; then
    echo "SCAN ERROR [meta refresh scan]: grep exited $_meta_exit"
    FAIL=1; HTML_PASS=0
  elif [ "$_meta_exit" -eq 0 ] && [ -n "$_meta_raw" ]; then
    # Found meta refresh tags — check their content= values for external URLs
    _meta_ext="" _meta_ext_exit=0
    _meta_ext=$(echo "$_meta_raw" | grep -iPo '(?<![a-z0-9_-])content\s*=\s*(?:"[^"]*"|'"'"'[^'"'"']*'"'"'|[^\s"'"'"'>]+)' 2>&1) \
      || _meta_ext_exit=$?
    if [ "$_meta_ext_exit" -gt 1 ]; then
      echo "SCAN ERROR [meta refresh content extract]: grep exited $_meta_ext_exit"
      FAIL=1; HTML_PASS=0
    elif [ "$_meta_ext_exit" -eq 0 ] && [ -n "$_meta_ext" ]; then
      _scheme_out="" _scheme_exit=0
      _scheme_out=$(echo "$_meta_ext" | grep -iPo "$_SCHEME_PAT" 2>&1) || _scheme_exit=$?
      if [ "$_scheme_exit" -gt 1 ]; then
        echo "SCAN ERROR [meta refresh scheme check]: grep exited $_scheme_exit"
        FAIL=1; HTML_PASS=0
      elif [ "$_scheme_exit" -eq 0 ] && [ -n "$_scheme_out" ]; then
        echo "FAIL: external or protocol-relative URL in meta-refresh in index.html:"
        echo "$_scheme_out"
        FAIL=1; HTML_PASS=0
      fi
    fi
  fi

fi  # end if HTML_PASS or flat_html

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
  _csv_out="" _csv_exit=0
  _csv_out=$(grep -oF "$APPROVED_CSP" "$DIST_INDEX" 2>&1) || _csv_exit=$?
  if [ "$_csv_exit" -gt 1 ]; then
    echo "SCAN ERROR [CSP value count]: grep exited $_csv_exit"
    FAIL=1; DIST_PASS=0
  else
    CSP_VALUE_COUNT=$(echo "$_csv_out" | grep -c . 2>/dev/null) || CSP_VALUE_COUNT=0
    [ -z "$_csv_out" ] && CSP_VALUE_COUNT=0
    if [ "$CSP_VALUE_COUNT" -eq 1 ]; then
      echo "PASS: exactly 1 occurrence of the approved CSP value."
    elif [ "$CSP_VALUE_COUNT" -eq 0 ]; then
      echo "FAIL: approved CSP value not found in dist/index.html."
      FAIL=1; DIST_PASS=0
    else
      echo "FAIL: $CSP_VALUE_COUNT occurrences of the approved CSP value (expected 1)."
      FAIL=1; DIST_PASS=0
    fi
  fi

  # Count CSP meta tags (must be exactly one).
  _ctag_out="" _ctag_exit=0
  _ctag_out=$(grep -ci 'http-equiv\s*=\s*["\'"'"']Content-Security-Policy["\'"'"']' \
    "$DIST_INDEX" 2>&1) || _ctag_exit=$?
  if [ "$_ctag_exit" -gt 1 ]; then
    echo "SCAN ERROR [CSP tag count]: grep exited $_ctag_exit"
    FAIL=1; DIST_PASS=0
  else
    CSP_TAG_COUNT="${_ctag_out:-0}"
    if [ "$CSP_TAG_COUNT" -eq 1 ]; then
      echo "PASS: exactly 1 CSP meta tag present."
    elif [ "$CSP_TAG_COUNT" -eq 0 ]; then
      echo "FAIL: no CSP meta tag found in dist/index.html."
      FAIL=1; DIST_PASS=0
    else
      echo "FAIL: $CSP_TAG_COUNT CSP meta tags found (expected exactly 1)."
      FAIL=1; DIST_PASS=0
    fi
  fi

  # No &#39; encoding — single quotes must be literal.
  _enc_exit=0
  grep -qF "&#39;" "$DIST_INDEX" 2>/dev/null || _enc_exit=$?
  if [ "$_enc_exit" -gt 1 ]; then
    echo "SCAN ERROR [&#39; encoding check]: grep exited $_enc_exit"
    FAIL=1; DIST_PASS=0
  elif [ "$_enc_exit" -eq 0 ]; then
    echo "FAIL: &#39; encoding in dist/index.html — single quotes must be literal."
    FAIL=1; DIST_PASS=0
  else
    echo "PASS: no &#39; encoding."
  fi

  # connect-src 'none' present.
  _csrc_exit=0
  grep -qF "connect-src 'none'" "$DIST_INDEX" 2>/dev/null || _csrc_exit=$?
  if [ "$_csrc_exit" -gt 1 ]; then
    echo "SCAN ERROR [connect-src check]: grep exited $_csrc_exit"
    FAIL=1; DIST_PASS=0
  elif [ "$_csrc_exit" -eq 0 ]; then
    echo "PASS: connect-src 'none' present."
  else
    echo "FAIL: connect-src 'none' missing from production CSP."
    FAIL=1; DIST_PASS=0
  fi

  # worker-src blob: present.
  _wsrc_exit=0
  grep -qF "worker-src blob:" "$DIST_INDEX" 2>/dev/null || _wsrc_exit=$?
  if [ "$_wsrc_exit" -gt 1 ]; then
    echo "SCAN ERROR [worker-src check]: grep exited $_wsrc_exit"
    FAIL=1; DIST_PASS=0
  elif [ "$_wsrc_exit" -eq 0 ]; then
    echo "PASS: worker-src blob: present."
  else
    echo "FAIL: worker-src blob: missing."
    FAIL=1; DIST_PASS=0
  fi

  # worker-src must not contain data:.
  _wdata_exit=0
  grep -qE "worker-src[^;]*data:" "$DIST_INDEX" 2>/dev/null || _wdata_exit=$?
  if [ "$_wdata_exit" -gt 1 ]; then
    echo "SCAN ERROR [worker-src data: check]: grep exited $_wdata_exit"
    FAIL=1; DIST_PASS=0
  elif [ "$_wdata_exit" -eq 0 ]; then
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

# ── 4. Test-only worker exclusion ────────────────────────────────────────────
echo "--- Checking production dist excludes the test-only browser memory worker ---"
PROBE_WORKER_SENTINEL='EXORCELL_TEST_ONLY_PROBE_WORKER_SENTINEL_20261207'
if [ -d "$REPO_ROOT/dist" ]; then
  _probe_out="" _probe_exit=0
  _probe_out=$(grep -R -I -n -F "$PROBE_WORKER_SENTINEL" "$REPO_ROOT/dist" 2>&1) || _probe_exit=$?
  if [ "$_probe_exit" -gt 1 ]; then
    echo "SCAN ERROR [test-only worker exclusion]: grep exited $_probe_exit"
    echo "$_probe_out"
    FAIL=1
  elif [ "$_probe_exit" -eq 0 ] && [ -n "$_probe_out" ]; then
    echo "FAIL: test-only browser memory worker sentinel found in production dist:"
    echo "$_probe_out"
    FAIL=1
  else
    echo "PASS: test-only browser memory worker is absent from production dist."
  fi
else
  echo "NOTE: dist/ not found; test-only worker exclusion check is NOT YET APPLICABLE."
  echo "      Run 'npm run build' to generate the production bundle, then re-run."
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
