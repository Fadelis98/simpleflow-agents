#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
chmod +x "$ROOT/scripts/lint-arch.sh" "$ROOT/scripts/lint_arch.py" "$ROOT/scripts/verify.sh" "$ROOT/scripts/install-hooks.sh" "$ROOT/.githooks/pre-commit"
git -C "$ROOT" config core.hooksPath .githooks
echo "[HOOKS][OK] Configured core.hooksPath=.githooks and verified executable permissions."
