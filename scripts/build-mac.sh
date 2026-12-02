#!/usr/bin/env bash
# Build CodeDesk.app và cài vào /Applications (hoặc ~/Applications nếu không có quyền).
# Dùng: ./scripts/build-mac.sh   hoặc   npm run app
set -euo pipefail

cd "$(dirname "$0")/.."

say()  { printf '\033[1;38;5;173m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mLỗi:\033[0m %s\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == "Darwin" ]] || fail "Script này chỉ chạy trên macOS."
command -v node >/dev/null || fail "Chưa có Node.js. Cài bằng: brew install node"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
(( NODE_MAJOR >= 20 )) || fail "Cần Node.js >= 20 (đang có $(node -v))."

ARCH="$(uname -m)"           # arm64 hoặc x86_64
[[ "$ARCH" == "x86_64" ]] && EB_ARCH="x64" || EB_ARCH="arm64"

say "Cài thư viện (node-pty dùng bản build sẵn, không cần Python/node-gyp)…"
if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

say "Đóng gói CodeDesk.app ($EB_ARCH)…"
rm -rf dist
npx --no-install electron-builder --mac dir "--$EB_ARCH"

APP_SRC="$(find dist -maxdepth 2 -name 'CodeDesk.app' -type d | head -n 1)"
[[ -n "$APP_SRC" ]] || fail "Không tìm thấy CodeDesk.app trong dist/."

say "Ký ad-hoc để macOS cho phép chạy…"
codesign --force --deep --sign - "$APP_SRC"

DEST_DIR="/Applications"
[[ -w "$DEST_DIR" ]] || { DEST_DIR="$HOME/Applications"; mkdir -p "$DEST_DIR"; }
DEST="$DEST_DIR/CodeDesk.app"

say "Cài vào $DEST…"
osascript -e 'quit app "CodeDesk"' >/dev/null 2>&1 || true
rm -rf "$DEST"
ditto "$APP_SRC" "$DEST"
xattr -cr "$DEST"

if ! command -v claude >/dev/null && [[ ! -x "$HOME/.local/bin/claude" ]]; then
  printf '\033[33mChú ý:\033[0m chưa thấy Claude Code CLI. Cài bằng:\n  curl -fsSL https://claude.ai/install.sh | bash\n'
fi

say "Xong! Mở CodeDesk từ Launchpad/Spotlight, hoặc: open \"$DEST\""
open "$DEST"
