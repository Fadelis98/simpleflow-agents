#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RAW_BIN_DIR="${SIMPLEFLOW_BIN_DIR:-$HOME/.local/bin}"
SKIP_BUILD=0
DRY_RUN=0
UNINSTALL=0
SHIM_MARKER="# simpleflow-managed-shim"

usage() {
  cat <<'EOF'
Usage: ./scripts/install.sh [options]

Install SimpleFlow globally from this checkout by building the workspace and
installing `simpleflow` and `simpleflow-server` shims into ~/.local/bin.

Options:
  --bin-dir <dir>   Target directory for CLI shims (default: ~/.local/bin or $SIMPLEFLOW_BIN_DIR)
  --skip-build      Skip `pnpm install` and `pnpm run build` (requires dist/ already built)
  --dry-run         Show planned steps without modifying files
  --uninstall       Remove SimpleFlow-managed shims from --bin-dir (refuses to delete foreign files)
  --help, -h        Show this help message
EOF
}

resolve_abs_dir() {
  local p="$1"
  if [[ "$p" == /* ]]; then
    printf '%s\n' "$p"
  else
    printf '%s/%s\n' "$(pwd)" "$p"
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bin-dir)
      [[ $# -ge 2 ]] || { echo "[INSTALL][ERROR] --bin-dir requires a path" >&2; exit 2; }
      RAW_BIN_DIR="$2"
      shift 2
      ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "[INSTALL][ERROR] Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

BIN_DIR="$(resolve_abs_dir "$RAW_BIN_DIR")"

if [[ "$UNINSTALL" -eq 1 ]]; then
  for name in simpleflow simpleflow-server; do
    target="$BIN_DIR/$name"
    if [[ ! -e "$target" && ! -L "$target" ]]; then
      echo "[INSTALL][INFO] Not found: $target"
      continue
    fi
    if [[ ! -f "$target" ]] || ! grep -qF "$SHIM_MARKER" "$target" 2>/dev/null; then
      echo "[INSTALL][ERROR] Refusing to remove $target: file was not created by SimpleFlow installer (missing marker '$SHIM_MARKER')." >&2
      exit 1
    fi
    if [[ "$DRY_RUN" -eq 1 ]]; then
      echo "[INSTALL][DRY-RUN] Would remove $target"
    else
      rm -f "$target"
      echo "[INSTALL][OK] Removed $target"
    fi
  done
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[INSTALL][ERROR] Node.js (>= 22.14.0) is required but 'node' was not found on PATH." >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_VER="$("$NODE_BIN" -v | sed 's/^v//')"
if [[ ! "$NODE_VER" =~ ^([0-9]+)\.([0-9]+) ]]; then
  echo "[INSTALL][ERROR] Could not parse Node.js version string: '$NODE_VER'." >&2
  exit 1
fi
NODE_MAJOR="${BASH_REMATCH[1]}"
NODE_MINOR="${BASH_REMATCH[2]}"
if [[ "$NODE_MAJOR" -lt 22 ]] || [[ "$NODE_MAJOR" -eq 22 && "$NODE_MINOR" -lt 14 ]]; then
  echo "[INSTALL][ERROR] Node.js >= 22.14.0 is required (found v$NODE_VER)." >&2
  exit 1
fi

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    if command -v corepack >/dev/null 2>&1; then
      echo "[INSTALL][INFO] pnpm not found; attempting to enable via corepack..."
      if [[ "$DRY_RUN" -eq 0 ]]; then
        if ! COREPACK_OUT="$(corepack enable 2>&1)"; then
          echo "[INSTALL][WARN] corepack enable failed: $COREPACK_OUT" >&2
          echo "[INSTALL][HINT] Try 'corepack enable --install-directory \"$BIN_DIR\"' or install pnpm directly ('npm i -g pnpm')." >&2
        fi
      fi
    fi
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "[INSTALL][ERROR] pnpm is required to build from source (run 'corepack enable --install-directory \"$BIN_DIR\"' or 'npm i -g pnpm')." >&2
    exit 1
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[INSTALL][DRY-RUN] Would run: pnpm install --frozen-lockfile && pnpm run build (in $ROOT)"
  else
    echo "[INSTALL][INFO] Installing dependencies and building SimpleFlow..."
    (cd "$ROOT" && pnpm install --frozen-lockfile && pnpm run build)
  fi
fi

CLI_ENTRY="$ROOT/packages/cli/dist/index.js"
SERVER_ENTRY="$ROOT/packages/server/dist/index.js"
ESCAPED_ROOT="$(printf '%q' "$ROOT")"
ESCAPED_NODE="$(printf '%q' "$NODE_BIN")"
ESCAPED_CLI="$(printf '%q' "$CLI_ENTRY")"
ESCAPED_SERVER="$(printf '%q' "$SERVER_ENTRY")"

if [[ "$DRY_RUN" -eq 0 ]]; then
  if [[ ! -f "$CLI_ENTRY" || ! -f "$SERVER_ENTRY" ]]; then
    echo "[INSTALL][ERROR] Build outputs missing ($CLI_ENTRY or $SERVER_ENTRY). Re-run without --skip-build." >&2
    exit 1
  fi
  mkdir -p "$BIN_DIR"

  for name in simpleflow simpleflow-server; do
    target="$BIN_DIR/$name"
    if [[ -e "$target" && ! -L "$target" ]] && ! grep -qF "$SHIM_MARKER" "$target" 2>/dev/null; then
      echo "[INSTALL][WARN] Overwriting existing non-SimpleFlow file at $target" >&2
    fi
  done

  cat >"$BIN_DIR/simpleflow" <<EOF
#!/usr/bin/env bash
$SHIM_MARKER
export SIMPLEFLOW_ROOT=\${SIMPLEFLOW_ROOT:-$ESCAPED_ROOT}
NODE_CMD="\${SIMPLEFLOW_NODE_BIN:-$ESCAPED_NODE}"
if [[ ! -x "\$NODE_CMD" ]]; then NODE_CMD="node"; fi
exec "\$NODE_CMD" $ESCAPED_CLI "\$@"
EOF
  chmod +x "$BIN_DIR/simpleflow"

  cat >"$BIN_DIR/simpleflow-server" <<EOF
#!/usr/bin/env bash
$SHIM_MARKER
export SIMPLEFLOW_ROOT=\${SIMPLEFLOW_ROOT:-$ESCAPED_ROOT}
NODE_CMD="\${SIMPLEFLOW_NODE_BIN:-$ESCAPED_NODE}"
if [[ ! -x "\$NODE_CMD" ]]; then NODE_CMD="node"; fi
exec "\$NODE_CMD" $ESCAPED_SERVER "\$@"
EOF
  chmod +x "$BIN_DIR/simpleflow-server"

  echo "[INSTALL][OK] Installed shims:"
  echo "  - $BIN_DIR/simpleflow"
  echo "  - $BIN_DIR/simpleflow-server"
else
  echo "[INSTALL][DRY-RUN] Would install shims into $BIN_DIR:"
  echo "  - $BIN_DIR/simpleflow -> $CLI_ENTRY"
  echo "  - $BIN_DIR/simpleflow-server -> $SERVER_ENTRY"
fi

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    echo ""
    echo "[INSTALL][NOTE] $BIN_DIR is not currently on your PATH. Add this to your shell profile:"
    echo "  export PATH=\"$BIN_DIR:\$PATH\""
    ;;
esac

echo ""
echo "Next steps:"
echo "  1. Check your environment:     simpleflow doctor"
echo "  2. Initialize global config:   simpleflow init --global"
echo "  3. Launch visual Studio UI:    simpleflow ui --open"
echo "  4. Try a safe read-only flow:  simpleflow run --flow diff-review-gate --input-json '{\"task\":\"Review current diff\"}'"
