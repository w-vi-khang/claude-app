// CodeDesk — main process.
// Giao diện chat kiểu Claude Code desktop, chạy trên Claude Agent SDK chính thức
// (SDK kèm sẵn bản Claude Code native). Xác thực bằng CLAUDE_CODE_OAUTH_TOKEN,
// token được mã hoá bằng safeStorage (khoá nằm trong macOS Keychain).

const { app, BrowserWindow, ipcMain, dialog, safeStorage, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

let sdkPromise = null;
const sdk = () => (sdkPromise ??= import('@anthropic-ai/claude-agent-sdk'));

// ---------- Token ----------
const tokenFile = () => path.join(app.getPath('userData'), 'token.bin');

async function loadToken() {
  let buf;
  try { buf = fs.readFileSync(tokenFile()); } catch { return null; }
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf);
    if (shouldReEncrypt) await saveToken(result);
    return result || null;
  } catch {
    return null;
  }
}

async function saveToken(token) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Keychain không khả dụng, không thể lưu token an toàn.');
  }
  fs.mkdirSync(path.dirname(tokenFile()), { recursive: true });
  fs.writeFileSync(tokenFile(), await safeStorage.encryptStringAsync(token), { mode: 0o600 });
}

function clearToken() {
  try { fs.unlinkSync(tokenFile()); } catch { /* chưa có token */ }
}

// ---------- Môi trường cho Claude Code ----------
let shellPath = null;
function loginShellPath() {
  if (shellPath !== null) return shellPath;
  shellPath = '';
  if (process.platform === 'win32') return shellPath;
  try {
    const out = execFileSync(process.env.SHELL || '/bin/zsh', ['-lc', 'printf "__P__%s__P__" "$PATH"'], {
      timeout: 4000,
      encoding: 'utf8',
    });
    const m = out.match(/__P__(.*)__P__/s);
    if (m) shellPath = m[1];
  } catch { /* dùng PATH mặc định */ }
  return shellPath;
}

function buildEnv(token) {
  const env = { ...process.env };
  const extra = [
    path.join(os.homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  env.PATH = [loginShellPath(), ...extra, env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin']
    .filter(Boolean)
    .join(path.delimiter);
  env.LANG = env.LANG || 'en_US.UTF-8';
  env.CLAUDE_CODE_OAUTH_TOKEN = token;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `codedesk/${app.getVersion()}`;
  // API key được ưu tiên hơn OAuth token -> bỏ đi để chắc chắn đang dùng token.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

// Bản Claude Code native đi kèm SDK. Khi đóng gói, file nằm trong app.asar.unpacked.
function claudeBinary() {
  try {
    const pkg = require.resolve(
      `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`,
    );
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const bin = path.join(path.dirname(pkg), name).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    if (fs.existsSync(bin)) return bin;
  } catch { /* thử CLI đã cài */ }
  for (const p of [
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return undefined; // để SDK tự tìm
}

// ---------- Hàng đợi tin nhắn (streaming input) ----------
function createQueue() {
  const items = [];
  let wake = null;
  let closed = false;
  return {
    push(v) { items.push(v); if (wake) { wake(); wake = null; } },
    close() { closed = true; if (wake) { wake(); wake = null; } },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (items.length) yield items.shift();
        if (closed) return;
        await new Promise((r) => { wake = r; });
      }
    },
  };
}

// ---------- Phiên chat (một phiên / cửa sổ) ----------
class ChatSession {
  constructor(win) {
    this.win = win;
    this.q = null;
    this.queue = null;
    this.abort = null;
    this.cwd = null;
    this.sessionId = null;
    this.pending = new Map();
  }

  send(channel, payload) {
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  async start({ cwd, model, mode, resume }) {
    const token = await loadToken();
    if (!token) throw new Error('Chưa có token.');
    if (!cwd || !fs.existsSync(cwd)) throw new Error('Thư mục không tồn tại: ' + cwd);

    const { query } = await sdk();
    this.close();
    this.cwd = cwd;
    this.sessionId = resume || null;
    this.queue = createQueue();
    this.abort = new AbortController();

    const q = query({
      prompt: this.queue,
      options: {
        cwd,
        model: model || undefined,
        permissionMode: mode || 'default',
        allowDangerouslySkipPermissions: true,
        resume: resume || undefined,
        includePartialMessages: true,
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        tools: { type: 'preset', preset: 'claude_code' },
        settingSources: ['user', 'project', 'local'],
        canUseTool: (toolName, input, opts) => this.askPermission(toolName, input, opts),
        env: buildEnv(token),
        pathToClaudeCodeExecutable: claudeBinary(),
        abortController: this.abort,
        stderr: (d) => console.error('[claude]', d),
      },
    });
    this.q = q;
    this.pump(q);
  }

  async pump(q) {
    try {
      for await (const m of q) {
        if (this.q !== q) break;
        if (m.type === 'stream_event' && m.parent_tool_use_id) continue; // bỏ stream của subagent
        if (m.type === 'system' && m.subtype === 'init') this.sessionId = m.session_id;
        this.send('chat:event', m);
      }
    } catch (err) {
      if (this.q === q) this.send('chat:error', String(err?.message || err));
    } finally {
      if (this.q === q) {
        this.q = null;
        this.queue = null;
        this.denyAllPending('Phiên đã đóng.');
        this.send('chat:closed', null);
      }
    }
  }

  async prompt({ text, cwd, model, mode, resume }) {
    if (!this.q || this.cwd !== cwd) {
      await this.start({ cwd, model, mode, resume: resume || this.sessionId || undefined });
    }
    this.queue.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: this.sessionId || '',
    });
  }

  askPermission(toolName, input, { signal, suggestions } = {}) {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      this.pending.set(id, { resolve, input, suggestions });
      signal?.addEventListener('abort', () => {
        if (this.pending.delete(id)) {
          resolve({ behavior: 'deny', message: 'Đã huỷ.' });
          this.send('chat:permission-cancel', id);
        }
      });
      this.send('chat:permission', { id, toolName, input, canAlways: !!suggestions?.length });
    });
  }

  answerPermission({ id, decision, updatedInput, message }) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (decision === 'deny') {
      p.resolve({ behavior: 'deny', message: message || 'Người dùng đã từ chối.' });
    } else {
      const res = { behavior: 'allow', updatedInput: updatedInput || p.input };
      if (decision === 'always' && p.suggestions?.length) res.updatedPermissions = p.suggestions;
      p.resolve(res);
    }
  }

  denyAllPending(message) {
    for (const [id, p] of this.pending) {
      p.resolve({ behavior: 'deny', message });
      this.send('chat:permission-cancel', id);
    }
    this.pending.clear();
  }

  async interrupt() {
    this.denyAllPending('Người dùng đã dừng.');
    try { await this.q?.interrupt(); } catch { /* đã dừng */ }
  }

  async setModel(model) { try { await this.q?.setModel(model || undefined); } catch { /* chưa chạy */ } }
  async setMode(mode) { try { await this.q?.setPermissionMode(mode); } catch { /* chưa chạy */ } }

  close() {
    const q = this.q;
    this.q = null;
    this.denyAllPending('Phiên đã đóng.');
    this.queue?.close();
    this.queue = null;
    try { this.abort?.abort(); } catch { /* bỏ qua */ }
    this.abort = null;
    if (q) q.return?.().catch(() => {});
  }

  reset() {
    this.close();
    this.cwd = null;
    this.sessionId = null;
  }
}

const sessions = new Map(); // webContents.id -> ChatSession

// ---------- Window ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    title: 'CodeDesk',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    backgroundColor: '#262624',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const id = win.webContents.id;
  sessions.set(id, new ChatSession(win));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => {
    sessions.get(id)?.close();
    sessions.delete(id);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  return win;
}

const sendMenu = (cmd) => {
  const win = BrowserWindow.getFocusedWindow();
  if (win) win.webContents.send('menu', cmd);
};

function buildMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Đổi token…', click: () => sendMenu('change-token') },
        {
          label: 'Xoá token đã lưu',
          click: async () => {
            const { response } = await dialog.showMessageBox({
              type: 'warning',
              buttons: ['Xoá', 'Huỷ'],
              defaultId: 1,
              message: 'Xoá token đã lưu trên máy này?',
            });
            if (response === 0) {
              clearToken();
              for (const s of sessions.values()) s.reset();
              for (const w of BrowserWindow.getAllWindows()) w.webContents.send('menu', 'token-cleared');
            }
          },
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'Phiên mới', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new-session') },
        { label: 'Cửa sổ mới', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { label: 'Chọn thư mục…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open-folder') },
        { label: 'Ẩn/hiện thanh bên', accelerator: 'CmdOrCtrl+B', click: () => sendMenu('toggle-sidebar') },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC ----------
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const sessionOf = (e) => sessions.get(e.sender.id);

ipcMain.handle('token:has', async () => !!(await loadToken()));
ipcMain.handle('token:save', async (_e, token) => {
  const t = String(token || '').trim();
  if (t.length < 20) throw new Error('Token không hợp lệ.');
  await saveToken(t);
  return true;
});

ipcMain.handle('folder:pick', async (e) => {
  const r = await dialog.showOpenDialog(winOf(e), {
    properties: ['openDirectory', 'createDirectory'],
    message: 'Chọn thư mục để Claude làm việc',
  });
  return r.canceled ? null : r.filePaths[0];
});

// Thư mục tạm cho phiên không chọn thư mục (giống "No folder" của Claude Code desktop).
ipcMain.handle('folder:scratch', () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const name = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const dir = path.join(os.homedir(), 'CodeDesk', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
});

ipcMain.handle('folder:reveal', (_e, dir) => {
  if (dir && fs.existsSync(dir)) shell.openPath(dir);
});

ipcMain.handle('sessions:list', async () => {
  const { listSessions } = await sdk();
  const list = await listSessions({ limit: 80 });
  return list
    .filter((s) => !s.archived)
    .map((s) => ({
      id: s.sessionId,
      title: s.customTitle || s.summary || s.firstPrompt || 'Phiên không tên',
      cwd: s.cwd || '',
      updated: s.lastModified,
    }));
});

ipcMain.handle('sessions:messages', async (_e, { id, cwd }) => {
  const { getSessionMessages } = await sdk();
  const msgs = await getSessionMessages(id, cwd ? { dir: cwd } : undefined);
  return msgs
    .filter((m) => !m.parent_tool_use_id && !m.parent_agent_id)
    .map((m) => ({ type: m.type, message: m.message }));
});

ipcMain.handle('chat:send', (e, opts) => sessionOf(e).prompt(opts));
ipcMain.handle('chat:reset', (e) => sessionOf(e).reset());
ipcMain.handle('chat:interrupt', (e) => sessionOf(e).interrupt());
ipcMain.handle('chat:set-model', (e, model) => sessionOf(e).setModel(model));
ipcMain.handle('chat:set-mode', (e, mode) => sessionOf(e).setMode(mode));
ipcMain.on('chat:permission-reply', (e, reply) => sessionOf(e)?.answerPermission(reply));
ipcMain.on('window:title', (e, title) => {
  const w = winOf(e);
  if (w) w.setTitle(String(title || 'CodeDesk'));
});

// ---------- App lifecycle ----------
app.whenReady().then(() => {
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
    const icon = path.join(__dirname, '..', 'build', 'icon.png');
    if (fs.existsSync(icon)) app.dock.setIcon(icon);
  }
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  for (const s of sessions.values()) s.close();
});
