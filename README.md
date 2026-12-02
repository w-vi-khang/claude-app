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

1. Node.js 20 trở lên (`brew install node`)
2. Claude Code CLI:
   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```
3. Token: trên máy đã đăng nhập Claude Code, chạy `claude setup-token` rồi copy token

Không cần Python, Xcode hay node-gyp: `node-pty` 1.1.0 có sẵn bản build cho cả Apple Silicon và Intel.

## Cài đặt: một lệnh, ra app dùng hằng ngày

```bash
git clone https://github.com/w-vi-khang/claude-app.git
cd claude-app
./scripts/build-mac.sh        # hoặc: npm run app
```

Script sẽ làm lần lượt:

1. Cài thư viện
2. Đóng gói `CodeDesk.app` đúng chip của máy (arm64 hoặc x64)
3. Ký ad-hoc và gỡ cờ cách ly (quarantine) để macOS không chặn
4. Cài app vào `/Applications` (hoặc `~/Applications` nếu không có quyền) rồi mở app

Từ đó, mở **CodeDesk** bằng Spotlight hoặc Launchpad như mọi app khác. Bạn cũng có thể kéo app vào Dock. Không cần mở Terminal nữa.

Muốn cập nhật lên bản mới:

```bash
cd claude-app && git pull && ./scripts/build-mac.sh
```

### Lệnh khác

```bash
npm start      # chạy thử khi sửa code (không đóng gói)
npm run dist   # tạo file .dmg trong dist/ để gửi sang máy khác
```

## Icon

Icon gốc nằm ở `build/icon.svg`, bản PNG 1024×1024 ở `build/icon.png`. Khi đóng gói, electron-builder tự chuyển PNG sang `.icns`. Muốn đổi icon thì thay `build/icon.png` (PNG vuông, tối thiểu 512×512, nền trong suốt) rồi chạy lại `./scripts/build-mac.sh`.

macOS có thể còn giữ icon cũ trong cache. Nếu vậy, chạy `killall Dock`.

## Thư viện đang dùng

| Thư viện | Phiên bản |
|---|---|
| Electron | 45.3.4 |
| electron-builder | 26.18.0 |
| node-pty (N-API, có bản build sẵn) | 1.1.0 |
| @xterm/xterm | 6.0.0 |

## Sử dụng

1. Mở app, dán token vào ô "Nhập token" rồi bấm **Lưu token**
2. Chọn thư mục project. Claude Code sẽ khởi động ngay trong cửa sổ
3. Khi phiên kết thúc (`/exit`), nhấn Enter để chạy lại
4. Đổi hoặc xoá token: menu **CodeDesk → Đổi token… / Xoá token đã lưu**

## Lưu ý

- Token này tính vào gói đăng ký của chính bạn. Chỉ dùng cho bản thân, không chia sẻ hay phát hành app kèm token.
- Nếu báo *"Không tìm thấy lệnh claude"*: app tìm `claude` trong `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin` và trong PATH của login shell. Kiểm tra bằng `which claude`.
- Token hết hạn hoặc bị lộ: chạy lại `claude setup-token` rồi dùng **Đổi token…**.
