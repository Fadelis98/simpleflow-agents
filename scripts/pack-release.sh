#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$ROOT/dist-release"
SKIP_BUILD=0

usage() {
  cat <<'EOF'
Usage: ./scripts/pack-release.sh [--out-dir <dir>] [--skip-build] [--help]

Build a self-contained, relocatable SimpleFlow release archive (no pnpm or
TypeScript compiler required on target machines — only Node.js >= 22.14.0):
  - dist-release/simpleflow-v<version>.tar.gz
  - dist-release/SHA256SUMS.txt
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir)
      [[ $# -ge 2 ]] || { echo "[PACK][ERROR] --out-dir requires a path" >&2; exit 2; }
      OUT_DIR="$2"
      shift 2
      ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "[PACK][ERROR] Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

VERSION="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$ROOT/package.json")"
BUNDLE_NAME="simpleflow-v${VERSION}"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[PACK][INFO] Building SimpleFlow workspace for v${VERSION}..."
  (cd "$ROOT" && pnpm -r run build)
fi

for req in \
  "$ROOT/packages/core/dist/index.js" \
  "$ROOT/packages/cli/dist/index.js" \
  "$ROOT/packages/server/dist/index.js" \
  "$ROOT/packages/web/dist/index.html"; do
  if [[ ! -f "$req" ]]; then
    echo "[PACK][ERROR] Missing required build artifact: $req" >&2
    exit 1
  fi
done

STAGE_PARENT="$(mktemp -d "${TMPDIR:-/tmp}/simpleflow-pack-XXXXXX")"
trap 'rm -rf "$STAGE_PARENT"' EXIT
STAGE="$STAGE_PARENT/$BUNDLE_NAME"
mkdir -p "$STAGE/bin" "$STAGE/packages/core" "$STAGE/packages/cli" "$STAGE/packages/server" "$STAGE/packages/web" "$STAGE/node_modules/@simpleflow"

# Copy compiled package outputs & manifests
for pkg in core cli server; do
  cp -R "$ROOT/packages/$pkg/dist" "$STAGE/packages/$pkg/dist"
  cp "$ROOT/packages/$pkg/package.json" "$STAGE/packages/$pkg/package.json"
done
cp -R "$ROOT/packages/web/dist" "$STAGE/packages/web/dist"

# Wire internal @simpleflow/core link + copy runtime-only dependencies (yaml, zod) dereferencing pnpm symlinks
ln -s "../../packages/core" "$STAGE/node_modules/@simpleflow/core"
for dep in yaml zod; do
  dep_src="$ROOT/packages/core/node_modules/$dep"
  if [[ ! -e "$dep_src" ]]; then
    echo "[PACK][ERROR] Missing runtime dependency '$dep' at $dep_src" >&2
    exit 1
  fi
  cp -RL "$dep_src" "$STAGE/node_modules/$dep"
done

# Copy runtime assets & public release docs
cp -R "$ROOT/presets" "$STAGE/presets"
cp -R "$ROOT/skills" "$STAGE/skills"
if [[ -d "$ROOT/examples" ]]; then
  cp -R "$ROOT/examples" "$STAGE/examples"
fi
for doc in LICENSE README.md README.zh-CN.md CHANGELOG.md SECURITY.md .env.example; do
  if [[ -f "$ROOT/$doc" ]]; then
    cp "$ROOT/$doc" "$STAGE/$doc"
  fi
done

# Write release manifest so core asset locator recognizes the relocatable bundle root
cat >"$STAGE/release-manifest.json" <<EOF
{
  "name": "simpleflow",
  "version": "$VERSION",
  "layout": "relocatable-bundle",
  "nodeEngine": ">=22.14.0"
}
EOF

# Write relocatable bin wrappers (derive SIMPLEFLOW_ROOT dynamically from script path)
cat >"$STAGE/bin/simpleflow" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE" ]]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
BUNDLE_ROOT="$(cd -P "$(dirname "$SOURCE")/.." && pwd)"
export SIMPLEFLOW_ROOT="$BUNDLE_ROOT"
exec node "$BUNDLE_ROOT/packages/cli/dist/index.js" "$@"
EOF
chmod +x "$STAGE/bin/simpleflow"

cat >"$STAGE/bin/simpleflow-server" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE" ]]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
BUNDLE_ROOT="$(cd -P "$(dirname "$SOURCE")/.." && pwd)"
export SIMPLEFLOW_ROOT="$BUNDLE_ROOT"
exec node "$BUNDLE_ROOT/packages/server/dist/index.js" "$@"
EOF
chmod +x "$STAGE/bin/simpleflow-server"

# Write bundle installer (zero-build, installs managed shims into ~/.local/bin)
cat >"$STAGE/install.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
BUNDLE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAW_BIN_DIR="${SIMPLEFLOW_BIN_DIR:-$HOME/.local/bin}"
UNINSTALL=0
SHIM_MARKER="# simpleflow-managed-shim"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bin-dir) RAW_BIN_DIR="$2"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    --help|-h)
      echo "Usage: ./install.sh [--bin-dir <dir>] [--uninstall]"
      exit 0
      ;;
    *) echo "[INSTALL][ERROR] Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ "$RAW_BIN_DIR" == /* ]]; then BIN_DIR="$RAW_BIN_DIR"; else BIN_DIR="$(pwd)/$RAW_BIN_DIR"; fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  for name in simpleflow simpleflow-server; do
    target="$BIN_DIR/$name"
    if [[ ! -e "$target" && ! -L "$target" ]]; then continue; fi
    if [[ ! -f "$target" ]] || ! grep -qF "$SHIM_MARKER" "$target" 2>/dev/null; then
      echo "[INSTALL][ERROR] Refusing to remove non-SimpleFlow file: $target" >&2
      exit 1
    fi
    rm -f "$target"
    echo "[INSTALL][OK] Removed $target"
  done
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[INSTALL][ERROR] Node.js (>= 22.14.0) is required." >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
ESCAPED_BUNDLE="$(printf '%q' "$BUNDLE_ROOT")"
for name in simpleflow simpleflow-server; do
  cat >"$BIN_DIR/$name" <<SHIM
#!/usr/bin/env bash
$SHIM_MARKER
exec $ESCAPED_BUNDLE/bin/$name "\$@"
SHIM
  chmod +x "$BIN_DIR/$name"
done

echo "[INSTALL][OK] Installed SimpleFlow shims in $BIN_DIR"
echo "Run: simpleflow doctor"
EOF
chmod +x "$STAGE/install.sh"

mkdir -p "$OUT_DIR"
TARBALL="$OUT_DIR/${BUNDLE_NAME}.tar.gz"
tar -czf "$TARBALL" -C "$STAGE_PARENT" "$BUNDLE_NAME"

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$OUT_DIR" && sha256sum "${BUNDLE_NAME}.tar.gz" > SHA256SUMS.txt)
elif command -v shasum >/dev/null 2>&1; then
  (cd "$OUT_DIR" && shasum -a 256 "${BUNDLE_NAME}.tar.gz" > SHA256SUMS.txt)
fi

echo "[PACK][OK] Created release bundle:"
echo "  - $TARBALL"
if [[ -f "$OUT_DIR/SHA256SUMS.txt" ]]; then
  echo "  - $OUT_DIR/SHA256SUMS.txt"
fi
