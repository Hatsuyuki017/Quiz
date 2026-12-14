#!/bin/sh
set -eu
cd "$(dirname "$0")"
if command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
  exec node server/local.mjs --open
fi
# Optional fallback on macOS when Node is bundled with the desktop client.
runtime=/Applications/ChatGPT.app/Contents/Resources/node
if [ -x "$runtime" ] && "$runtime" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
  exec "$runtime" server/local.mjs --open
fi
echo '请先安装 Node.js 24 或更高版本，然后重新打开此文件。'
exit 1
