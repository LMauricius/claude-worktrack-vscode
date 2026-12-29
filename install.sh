#!/usr/bin/env bash
# Build the extension and install it into the local editor, without prompts.
# Usage: ./install.sh            (editor CLI defaults to `code`)
#        CODE=codium ./install.sh
set -euo pipefail
cd "$(dirname "$0")"

CODE="${CODE:-code}"
VSIX="claude-worktrack.vsix"

# Dependencies: `npm ci` never prompts; skip when already installed.
[ -d node_modules ] || npm ci

# Package (runs vscode:prepublish: typecheck + production bundle).
#   --allow-missing-repository  no `repository` field in package.json
#   --no-dependencies           dist/ is a bundle; node_modules isn't shipped
npx --yes @vscode/vsce package \
    --allow-missing-repository --no-dependencies \
    --out "$VSIX"

# --force replaces an installed copy of the same version.
"$CODE" --install-extension "$VSIX" --force
