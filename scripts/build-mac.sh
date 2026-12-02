#!/usr/bin/env bash
# Build CodeDesk.app và cài vào /Applications (hoặc ~/Applications nếu không có quyền).
# Dùng: ./scripts/build-mac.sh   hoặc   npm run app
#
# Lưu ý: luôn viết biến dạng ${VAR}. Bash 3.2 của macOS có thể đọc ký tự UTF-8
# đứng sát sau $VAR (ví dụ "…") thành một phần tên biến -> lỗi "unbound variable".
set -euo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

cd "$(dirname "$0")/.."

say()  { printf '\033[1;38;5;173m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mLỗi:\033[0m %s\n' "$*" >&2; exit 1; }

[[ "$(uname -s)" == "Darwin" ]] || fail "Script này chỉ chạy trên macOS."
command -v node >/dev/null || fail "Chưa có Node.js. Cài bằng: brew install node"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
(( NODE_MAJOR >= 20 )) || fail "Cần Node.js >= 20 (đang có $(node -v))."

ARCH="$(uname -m)"           # arm64 hoặc x86_64
if [[ "${ARCH}" == "x86_64" ]]; then EB_ARCH="x64"; else EB_ARCH="arm64"; fi

say "Cài thư viện (không cần Python hay node-gyp)..."
if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

say "Đóng gói CodeDesk.app (${EB_ARCH})..."
rm -rf dist
npx --no-install electron-builder --mac dir "--${EB_ARCH}"

APP_SRC="$(find dist -maxdepth 2 -name 'CodeDesk.app' -type d | head -n 1)"
[[ -n "${APP_SRC}" ]] || fail "Không tìm thấy CodeDesk.app trong dist/."

say "Ký ad-hoc để macOS cho phép chạy..."
codesign --force --deep --sign - "${APP_SRC}"

DEST_DIR="/Applications"
if [[ ! -w "${DEST_DIR}" ]]; then DEST_DIR="${HOME}/Applications"; mkdir -p "${DEST_DIR}"; fi
DEST="${DEST_DIR}/CodeDesk.app"

say "Cài vào ${DEST} ..."
osascript -e 'quit app "CodeDesk"' >/dev/null 2>&1 || true
rm -rf "${DEST}"
ditto "${APP_SRC}" "${DEST}"
xattr -cr "${DEST}"

say "Xong! Mở CodeDesk bằng Spotlight/Launchpad, hoặc: open \"${DEST}\""
open "${DEST}"
