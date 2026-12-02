# CodeDesk

App macOS (.app) có giao diện chat giống Claude Code desktop: thanh bên liệt kê các phiên, khung hội thoại, ô soạn tin, thẻ hỏi quyền. App xác thực bằng token từ `claude setup-token`, nên không cần đăng nhập qua trình duyệt.

Bên dưới, app dùng **Claude Agent SDK** chính thức. SDK kèm sẵn bản Claude Code native, nên bạn có đúng các công cụ (Read, Edit, Bash, Grep, WebFetch…), cùng system prompt, `CLAUDE.md`, MCP, skills và settings như Claude Code. Token được truyền qua biến `CLAUDE_CODE_OAUTH_TOKEN`.

## Tính năng

- **Không bắt chọn thư mục:** nhập token xong là chat được ngay. Nếu không chọn thư mục, app tự tạo thư mục tạm `~/CodeDesk/<ngày-giờ>`, giống tuỳ chọn "No folder" của Claude Code desktop. Muốn làm việc trên project thì bấm chip thư mục (⌘O).
- **Trả lời hiện dần theo thời gian thực**, hiển thị markdown. Phần suy nghĩ của Claude được thu gọn, bấm để mở.
- **Mỗi lần dùng công cụ hiện thành một dòng** (Bash, Read, Edit…), bấm để xem chi tiết. Lệnh Edit hiện dạng diff đỏ/xanh, TodoWrite hiện dạng danh sách việc.
- **Hỏi quyền ngay trong hội thoại:** Từ chối / Luôn cho phép / Cho phép.
- **Câu hỏi từ Claude** (AskUserQuestion) và **duyệt kế hoạch** (Plan mode) hiện thành thẻ để bạn trả lời.
- **Chế độ quyền:** Hỏi trước khi làm / Tự chấp nhận sửa file / Lập kế hoạch / Bỏ qua mọi quyền.
- **Chọn model:** mặc định / Opus / Sonnet / Haiku. Có thể đổi giữa chừng.
- **Danh sách phiên gần đây** dùng chung với Claude Code CLI: phiên tạo trong terminal cũng hiện ở đây và mở lại được.
- **Phím tắt:**
  - Esc: dừng Claude
  - ⌘N: phiên mới
  - ⇧⌘N: cửa sổ mới
  - ⌘B: ẩn/hiện thanh bên
- **Giao diện sáng/tối** tự theo cài đặt của macOS.
- **Token được mã hoá** bằng `safeStorage` (khoá nằm trong macOS Keychain).

## Yêu cầu trên Mac

1. Node.js 20 trở lên (`brew install node`)
2. Token: trên máy đã đăng nhập Claude Code, chạy `claude setup-token` rồi copy token

Không cần cài riêng Claude Code CLI vì SDK đã kèm sẵn. Cũng không cần Python, Xcode hay node-gyp.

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

App nặng khoảng 600 MB, vì có kèm Electron và bản Claude Code native.

Muốn cập nhật lên bản mới:

```bash
cd claude-app && git pull && ./scripts/build-mac.sh
```

### Lệnh khác

```bash
npm start      # chạy thử khi sửa code (không đóng gói)
npm run dist   # tạo file .dmg trong dist/ để gửi sang máy khác
```

## App nằm ở đâu

- Bản đã cài: `/Applications/CodeDesk.app` (hoặc `~/Applications/CodeDesk.app`)
- Bản build gốc: `dist/mac-arm64/CodeDesk.app` (Apple Silicon) hoặc `dist/mac/CodeDesk.app` (Intel)
- Token: `~/Library/Application Support/CodeDesk/token.bin` (đã mã hoá)
- Thư mục tạm của các phiên không chọn thư mục: `~/CodeDesk/`

## Icon

Icon gốc nằm ở `build/icon.svg`, bản PNG 1024×1024 ở `build/icon.png`. Muốn đổi icon thì thay `build/icon.png` (ảnh vuông, nền trong suốt) rồi build lại. Nếu Dock vẫn hiện icon cũ do macOS lưu cache, chạy `killall Dock`.

## Thư viện đang dùng

| Thư viện | Phiên bản |
|---|---|
| Electron | 45.3.4 |
| electron-builder | 26.18.0 |
| @anthropic-ai/claude-agent-sdk | 0.3.327 |
| marked | 18.2.1 |
| DOMPurify | 3.4.18 |

## Lưu ý

- Token này tính vào gói đăng ký của chính bạn. Chỉ dùng cho bản thân, không chia sẻ hay phát hành app kèm token.
- Nếu báo lỗi 401 hoặc "OAuth token": token sai hoặc đã hết hạn. Chạy lại `claude setup-token` rồi bấm **Đổi token**.
- Chế độ "Bỏ qua mọi quyền" cho phép Claude chạy lệnh và sửa file mà không hỏi. Chỉ dùng trong thư mục bạn chấp nhận rủi ro.
