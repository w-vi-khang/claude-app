# CodeDesk

App macOS (.app) mở **Claude Code CLI chính thức** trong một cửa sổ riêng. App xác thực bằng token từ `claude setup-token`, nên không cần đăng nhập qua trình duyệt.

CodeDesk không tự gọi API Claude. Nó chỉ là "vỏ" cửa sổ: chạy lệnh `claude` thật trong một terminal nhúng (xterm.js + node-pty) và truyền token qua biến `CLAUDE_CODE_OAUTH_TOKEN`. Vì vậy mọi tính năng (slash command, tool, MCP, `CLAUDE.md`, permission…) giống hệt Claude Code và tự cập nhật theo CLI.

## Tính năng

- Màn hình chọn thư mục project, kèm danh sách thư mục gần đây
- Token mã hoá bằng `safeStorage` (khoá nằm trong macOS Keychain), lưu ở `~/Library/Application Support/CodeDesk/token.bin`
- Nhiều cửa sổ, mỗi cửa sổ là một phiên riêng (⌘N)
- ⌘O mở thư mục, ⇧⌘R chạy lại, ⇧⌘C tiếp tục phiên gần nhất (`claude --continue`)
- ⌘K xoá màn hình, ⌘= / ⌘- / ⌘0 chỉnh cỡ chữ
- Link trong terminal mở bằng trình duyệt mặc định
- Bỏ `ANTHROPIC_API_KEY` khỏi môi trường để chắc chắn đang dùng token

## Yêu cầu trên Mac

1. Node.js 18 trở lên (`brew install node`)
2. Xcode Command Line Tools để build node-pty (`xcode-select --install`)
3. Claude Code CLI:
   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```
4. Token: trên máy đã đăng nhập Claude Code, chạy `claude setup-token` rồi copy token

## Chạy thử và build

```bash
git clone https://github.com/w-vi-khang/claude-app.git
cd claude-app
npm install          # tự rebuild node-pty cho Electron
npm start            # chạy thử không cần đóng gói
npm run dist         # tạo .app + .dmg trong thư mục dist/
```

Kết quả:

- `dist/mac-arm64/CodeDesk.app` (Apple Silicon) hoặc `dist/mac/CodeDesk.app` (Intel)
- `dist/CodeDesk-0.1.0-arm64.dmg`

App chưa được ký (code sign). Lần đầu mở, macOS có thể chặn. Hãy click phải vào app → **Open**, hoặc chạy:

```bash
xattr -cr /Applications/CodeDesk.app
```

## Sử dụng

1. Mở app, dán token vào ô "Nhập token" rồi bấm **Lưu token**
2. Chọn thư mục project. Claude Code sẽ khởi động ngay trong cửa sổ
3. Khi phiên kết thúc (`/exit`), nhấn Enter để chạy lại
4. Đổi hoặc xoá token: menu **CodeDesk → Đổi token… / Xoá token đã lưu**

## Lưu ý

- Token này tính vào gói đăng ký của chính bạn. Chỉ dùng cho bản thân, không chia sẻ hay phát hành app kèm token.
- Nếu báo *"Không tìm thấy lệnh claude"*: app tìm `claude` trong `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin` và trong PATH của login shell. Kiểm tra bằng `which claude`.
- Token hết hạn hoặc bị lộ: chạy lại `claude setup-token` rồi dùng **Đổi token…**.
