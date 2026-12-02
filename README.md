# CodeDesk

App macOS (.app) giao diện giống Claude Code desktop, chạy trên **Claude Agent SDK** chính thức. SDK kèm sẵn bản Claude Code native, nên bạn có đúng các công cụ, system prompt, `CLAUDE.md`, MCP, plugin, skill và settings như Claude Code.

Đăng nhập bằng một trong hai cách:

| Cách | Lấy ở đâu | Tính phí |
|---|---|---|
| **Token đăng ký** | Chạy `claude setup-token` trên máy đã đăng nhập Claude Code | Theo hạn mức gói Pro/Max |
| **API key** | Tự tạo tại console.anthropic.com → API Keys | Theo lượng token dùng |

Thông tin đăng nhập được mã hoá bằng Keychain của macOS và chỉ lưu trên máy.

## Tính năng

**Hội thoại**
- Câu trả lời hiện dần theo thời gian thực, hiển thị markdown, có nút Copy trên mỗi khối code. Phần suy nghĩ của Claude được thu gọn.
- Mỗi lần Claude dùng công cụ (Bash, Read, Edit, Grep, WebFetch, Agent, Skill…) hiện thành một dòng có trạng thái và thời gian chạy. Lệnh Edit/Write hiện dạng diff, TodoWrite hiện dạng checklist.
- Thẻ **hỏi quyền** (Từ chối / Luôn cho phép / Cho phép), **câu hỏi từ Claude** và **duyệt kế hoạch** (Plan mode).
- **Đính kèm:** dán hoặc kéo thả ảnh. Kéo thả file khác sẽ chèn `@đường-dẫn`.
- Gõ **`/`** để gợi ý lệnh, gồm lệnh có sẵn, lệnh của plugin và skill.
- Gõ **`@`** để gợi ý file trong project (dùng `git ls-files` hoặc quét thư mục).
- **Khôi phục file** (rewind): đưa các file về trạng thái trước một tin nhắn bất kỳ trong phiên đang chạy.
- **Thông báo macOS** khi Claude làm xong hoặc cần bạn cho phép mà bạn đang ở cửa sổ khác.

**Điều khiển**
- **Model:** danh sách lấy trực tiếp từ Claude Code, đổi được giữa phiên.
- **Effort:** low / medium / high / xhigh / max (tự ẩn mức mà model không hỗ trợ).
- **Chế độ quyền:** Hỏi trước / Tự chấp nhận sửa / Lập kế hoạch / Bỏ qua quyền. ⇧Tab để chuyển nhanh.
- **Thư mục:** tuỳ chọn. Nếu không chọn, app tự tạo `~/CodeDesk/<ngày-giờ>`.

**Phiên**
- Thanh bên nhóm theo Hôm nay / Hôm qua / 7 ngày / Cũ hơn, có tìm kiếm (⌘K), đổi tên, xoá.
- Dùng chung lịch sử với Claude Code CLI: phiên tạo trong terminal cũng mở được ở đây.

**Thay đổi & git** (⇧⌘D)
- Khung bên phải liệt kê file thay đổi chưa commit kèm số dòng +/−, bấm để xem diff, nhấp đúp để mở file.
- Hiện nhánh git trên thanh tiêu đề.
- Thư mục không dùng git: liệt kê các file Claude đã sửa trong phiên.

**Usage & context** (bấm vào ô Usage/Context trên thanh tiêu đề, hoặc gõ `/usage`)
- Giới hạn 5 giờ, 7 ngày, theo model và extra usage, kèm thời điểm đặt lại (khi dùng token đăng ký).
- Context đang dùng, chia theo từng loại, có nút `/compact`.
- Chi phí ước tính của phiên.

**Cài đặt** (⌘,)
- **Tài khoản:** kiểu đăng nhập, email, gói, phiên bản Claude Code; đổi hoặc xoá token/API key.
- **MCP:** trạng thái từng server, bật/tắt, kết nối lại, thêm/gỡ server.
- **Plugin & skill:** plugin đã cài (bật/tắt/gỡ), tìm và cài plugin từ marketplace, thêm/cập nhật marketplace, xem skill đang nạp.
- **Lệnh Claude:** chạy bất kỳ lệnh `claude …` không tương tác (vd `plugin list`, `mcp add-json …`).

## Phím tắt

| Phím | Tác dụng |
|---|---|
| Enter / Shift+Enter | Gửi / xuống dòng |
| Esc | Dừng Claude, đóng popup |
| ⇧Tab | Đổi chế độ quyền |
| ⌘N / ⇧⌘N | Phiên mới / cửa sổ mới |
| ⌘O | Chọn thư mục |
| ⌘K | Tìm phiên |
| ⌘B | Ẩn/hiện thanh bên |
| ⇧⌘D | Ẩn/hiện khung thay đổi |
| ⌘, | Cài đặt |

## Cài đặt trên Mac

Yêu cầu: Node.js 20 trở lên (`brew install node`). Nên có `git` (Xcode Command Line Tools) để dùng khung thay đổi.

```bash
git clone https://github.com/w-vi-khang/claude-app.git
cd claude-app
./scripts/build-mac.sh        # hoặc: npm run app
```

Script cài thư viện, đóng gói `CodeDesk.app` đúng chip của máy, ký ad-hoc, cài vào `/Applications` (hoặc `~/Applications`) rồi mở app. App nặng khoảng 600 MB vì có kèm Electron và bản Claude Code native.

Muốn cập nhật lên bản mới:

```bash
cd claude-app && git pull && ./scripts/build-mac.sh
```

Lệnh khác:

```bash
npm start      # chạy thử khi sửa code
npm run dist   # tạo file .dmg trong dist/
```

## App và dữ liệu nằm ở đâu

- App: `/Applications/CodeDesk.app` (hoặc `~/Applications/CodeDesk.app`)
- Thông tin đăng nhập (đã mã hoá): `~/Library/Application Support/CodeDesk/auth.bin`
- Lịch sử phiên, plugin, MCP, skill: `~/.claude/` (dùng chung với Claude Code CLI)
- Thư mục tạm của các phiên không chọn thư mục: `~/CodeDesk/`

## Còn thiếu so với Claude Code desktop

- Terminal và trình duyệt preview tích hợp
- Tạo worktree, nhánh, commit và PR ngay trên giao diện (vẫn nhờ Claude làm được qua chat)
- Phiên chạy trên cloud, Remote Control
- Ký và notarize bởi Apple, tự cập nhật
- Đăng nhập trực tiếp bằng tài khoản claude.ai (app dùng token hoặc API key thay thế)

## Thư viện

| Thư viện | Phiên bản |
|---|---|
| Electron | 45.3.4 |
| electron-builder | 26.18.0 |
| @anthropic-ai/claude-agent-sdk (Claude Code 2.1.327) | 0.3.327 |
| marked | 18.2.1 |
| DOMPurify | 3.4.18 |

## Lưu ý

- Token đăng ký tính vào gói của chính bạn. Chỉ dùng cho bản thân, không chia sẻ hay phát hành app kèm token.
- Lỗi 401 nghĩa là token hoặc API key sai hay đã hết hạn. Vào Cài đặt → Tài khoản để đổi.
- Chế độ "Bỏ qua mọi quyền" cho phép Claude chạy lệnh và sửa file mà không hỏi. Chỉ dùng trong thư mục bạn chấp nhận rủi ro.
- Plugin và MCP server bên thứ ba chạy code trên máy bạn. Chỉ cài từ nguồn bạn tin tưởng.
