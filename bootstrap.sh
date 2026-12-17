#!/usr/bin/env bash
# Sets up Ratcatcher on a fresh machine: checks Node, installs, builds, tests, links the rat command.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null; then
  echo "Node isn't installed. Run: brew install node"; exit 1
fi
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; then
  echo "Ratcatcher needs Node 22.18 or newer. You have $(node -v). Run: brew upgrade node"; exit 1
fi
if ! command -v pnpm >/dev/null; then
  echo "pnpm isn't installed. Run: brew install pnpm"; exit 1
fi

pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm test

chmod +x packages/engine/dist/cli.js
mkdir -p "$HOME/.local/bin"
ln -sf "$PWD/packages/engine/dist/cli.js" "$HOME/.local/bin/rat"
echo
echo "Done. The command is at ~/.local/bin/rat. Start the web app with: pnpm start"
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "Add it to your path, then open a new Terminal window:"
     echo "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.zshrc" ;;
esac
