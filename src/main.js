// CodeDesk — main process.
// Giao diện kiểu Claude Code desktop, chạy trên Claude Agent SDK chính thức
// (SDK kèm sẵn bản Claude Code native). Xác thực bằng CLAUDE_CODE_OAUTH_TOKEN
// (từ `claude setup-token`) hoặc ANTHROPIC_API_KEY (tạo ở console.anthropic.com).
// Thông tin xác thực được mã hoá bằng safeStorage (khoá nằm trong macOS Keychain).

const {
  app, BrowserWindow, ipcMain, dialog, safeStorage, Menu, shell, Notification,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');

let sdkPromise = null;
const sdk = () => (sdkPromise ??= import('@anthropic-ai/claude-agent-sdk'));

// ====================================================================
// Xác thực
// ====================================================================
const authFile = () => path.join(app.getPath('userData'), 'auth.bin');
const legacyTokenFile = () => path.join(app.getPath('userData'), 'token.bin');

async function decryptFile(file) {
  const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(fs.readFileSync(file));
  return { result, shouldReEncrypt };
}

async function saveAuth(auth) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Keychain không khả dụng, không thể lưu thông tin xác thực an toàn.');
  }
  fs.mkdirSync(path.dirname(authFile()), { recursive: true });
  const buf = await safeStorage.encryptStringAsync(JSON.stringify(auth));
  fs.writeFileSync(authFile(), buf, { mode: 0o600 });
}

async function loadAuth() {
  try {
    const { result, shouldReEncrypt } = await decryptFile(authFile());
    const auth = JSON.parse(result);
    if (shouldReEncrypt) await saveAuth(auth);
    return auth?.value ? auth : null;
  } catch { /* thử định dạng cũ */ }
  try {
    const { result } = await decryptFile(legacyTokenFile());
    if (result) {
      const auth = { type: 'token', value: result };
      await saveAuth(auth);
      fs.unlinkSync(legacyTokenFile());
      return auth;
    }
  } catch { /* chưa có */ }
  return null;
}

function clearAuth() {
  for (const f of [authFile(), legacyTokenFile()]) {
    try { fs.unlinkSync(f); } catch { /* không có */ }
  }
}

function mask(v) {
  v = String(v || '');
  return v.length > 16 ? `${v.slice(0, 12)}…${v.slice(-4)}` : '••••';
}

// ====================================================================
// Môi trường cho Claude Code
// ====================================================================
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

function buildEnv(auth) {
  const env = { ...process.env };
  const extra = [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  env.PATH = [loginShellPath(), ...extra, env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin']
    .filter(Boolean)
    .join(path.delimiter);
  env.LANG = env.LANG || 'en_US.UTF-8';
  env.CLAUDE_AGENT_SDK_CLIENT_APP = `codedesk/${app.getVersion()}`;
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  if (auth.type === 'apikey') env.ANTHROPIC_API_KEY = auth.value;
  else env.CLAUDE_CODE_OAUTH_TOKEN = auth.value;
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
  return undefined;
}

async function requireAuth() {
  const auth = await loadAuth();
  if (!auth) throw new Error('Chưa có token hoặc API key.');
  return auth;
}

function baseOptions(auth, cwd) {
  return {
    cwd,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    tools: { type: 'preset', preset: 'claude_code' },
    settingSources: ['user', 'project', 'local'],
    env: buildEnv(auth),
    pathToClaudeCodeExecutable: claudeBinary(),
    stderr: (d) => console.error('[claude]', d),
  };
}

// ====================================================================
// Hàng đợi tin nhắn (streaming input)
// ====================================================================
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

// Query tạm (không gửi prompt) để đọc model, lệnh, tài khoản, usage khi chưa có phiên.
async function withProbe(fn) {
  const auth = await requireAuth();
  const { query } = await sdk();
  const queue = createQueue();
  const abort = new AbortController();
  const q = query({
    prompt: queue,
    options: { ...baseOptions(auth, os.homedir()), abortController: abort, persistSession: false },
  });
  const drain = (async () => { try { for await (const _ of q) { /* bỏ qua */ } } catch { /* đóng */ } })();
  try {
    return await fn(q);
  } finally {
    queue.close();
    try { abort.abort(); } catch { /* bỏ qua */ }
    drain.catch(() => {});
  }
}

// ====================================================================
// Phiên chat (một phiên / cửa sổ)
// ====================================================================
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

  async start({ cwd, model, effort, mode, resume }) {
    const auth = await requireAuth();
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
        ...baseOptions(auth, cwd),
        model: model || undefined,
        effort: effort || undefined,
        permissionMode: mode || 'default',
        allowDangerouslySkipPermissions: true,
        resume: resume || undefined,
        includePartialMessages: true,
        enableFileCheckpointing: true,
        canUseTool: (toolName, input, opts) => this.askPermission(toolName, input, opts),
        abortController: this.abort,
      },
    });
    this.q = q;
    this.pump(q);
  }

  async pump(q) {
    try {
      for await (const m of q) {
        if (this.q !== q) break;
        if (m.type === 'stream_event' && m.parent_tool_use_id) continue;
        if (m.type === 'system' && m.subtype === 'init') this.sessionId = m.session_id;
        this.send('chat:event', m);
        if (m.type === 'result') this.notify('Claude đã xong', m.is_error ? 'Lượt vừa rồi gặp lỗi.' : 'Bấm để xem kết quả.');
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

  notify(title, body) {
    if (this.win.isDestroyed() || this.win.isFocused()) return;
    if (Notification.isSupported()) {
      const n = new Notification({ title, body, silent: false });
      n.on('click', () => { this.win.show(); this.win.focus(); });
      n.show();
    }
    if (process.platform === 'darwin') app.dock?.bounce('informational');
  }

  async prompt({ text, images, uuid, cwd, model, effort, mode, resume }) {
    if (!this.q || this.cwd !== cwd) {
      await this.start({ cwd, model, effort, mode, resume: resume || this.sessionId || undefined });
    }
    const content = [];
    for (const img of images || []) {
      content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
    }
    if (text) content.push({ type: 'text', text });
    this.queue.push({
      type: 'user',
      uuid: uuid || crypto.randomUUID(),
      message: { role: 'user', content: content.length === 1 && text ? text : content },
      parent_tool_use_id: null,
      session_id: this.sessionId || '',
    });
  }

  askPermission(toolName, input, { signal, suggestions, blockedPath, decisionReason } = {}) {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      this.pending.set(id, { resolve, input, suggestions });
      signal?.addEventListener('abort', () => {
        if (this.pending.delete(id)) {
          resolve({ behavior: 'deny', message: 'Đã huỷ.' });
          this.send('chat:permission-cancel', id);
        }
      });
      this.send('chat:permission', {
        id, toolName, input, canAlways: !!suggestions?.length, blockedPath, reason: decisionReason,
      });
      this.notify('Claude cần bạn cho phép', `Công cụ: ${toolName}`);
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

  async control(fn, fallback) {
    if (!this.q) return fallback;
    try { return await fn(this.q); } catch (err) { console.error('[control]', err); return fallback; }
  }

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

// ====================================================================
// Git & file
// ====================================================================
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, timeout: 15000, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function gitInfo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return { isRepo: false };
  const r = await run('git', ['status', '--porcelain=v1', '-b', '-uall'], { cwd });
  if (!r.ok) return { isRepo: false };
  const lines = r.stdout.split('\n').filter(Boolean);
  let branch = '';
  const files = [];
  for (const l of lines) {
    if (l.startsWith('## ')) {
      branch = l.slice(3).split('...')[0].replace(/^No commits yet on /, '');
    } else {
      const status = l.slice(0, 2);
      let file = l.slice(3);
      if (file.includes(' -> ')) file = file.split(' -> ')[1];
      files.push({ status: status.trim() || status, path: file.replace(/^"|"$/g, ''), untracked: status === '??' });
    }
  }
  const stat = await run('git', ['diff', 'HEAD', '--numstat'], { cwd });
  const counts = {};
  for (const l of stat.stdout.split('\n').filter(Boolean)) {
    const [a, d, f] = l.split('\t');
    counts[f] = { add: Number(a) || 0, del: Number(d) || 0 };
  }
  for (const f of files) Object.assign(f, counts[f.path] || {});
  return { isRepo: true, branch, files };
}

async function gitDiff(cwd, file, untracked) {
  if (untracked) {
    const r = await run('git', ['diff', '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', file], { cwd });
    return r.stdout || r.stderr;
  }
  let r = await run('git', ['diff', 'HEAD', '--', file], { cwd });
  if (!r.ok) r = await run('git', ['diff', '--', file], { cwd });
  return r.stdout || r.stderr;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'target', '.venv', 'venv', '__pycache__', '.cache', 'Pods', 'DerivedData']);

async function listFiles(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const g = await run('git', ['ls-files', '-co', '--exclude-standard'], { cwd });
  if (g.ok && g.stdout.trim()) return g.stdout.split('\n').filter(Boolean).slice(0, 20000);
  const out = [];
  const walk = (dir, relDir, depth) => {
    if (out.length >= 8000 || depth > 8) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.claude') continue;
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), rel, depth + 1); }
      else out.push(rel);
      if (out.length >= 8000) return;
    }
  };
  walk(cwd, '', 0);
  return out;
}

// ====================================================================
// Chạy lệnh CLI `claude …` (plugin, mcp, marketplace…)
// ====================================================================
function splitArgs(s) {
  const out = [];
  let cur = '';
  let q = null;
  let has = false;
  for (const ch of String(s || '')) {
    if (q) {
      if (ch === q) q = null; else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch; has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) { out.push(cur); cur = ''; has = false; }
    } else {
      cur += ch;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

async function runCli(args, { cwd, timeoutMs = 300000 } = {}) {
  const auth = await requireAuth();
  const bin = claudeBinary();
  if (!bin) throw new Error('Không tìm thấy Claude Code.');
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(),
      env: buildEnv(auth),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* đã thoát */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + String(err.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

function parseJson(s, fallback) {
  try { return JSON.parse(s); } catch { /* tìm khối JSON */ }
  const m = String(s).match(/[[{][\s\S]*[\]}]/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* bỏ qua */ } }
  return fallback;
}

// ====================================================================
// Cửa sổ & menu
// ====================================================================
function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 500,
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
        { label: 'Cài đặt…', accelerator: 'CmdOrCtrl+,', click: () => sendMenu('settings') },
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
        { type: 'separator' },
        { label: 'Ẩn/hiện thanh bên', accelerator: 'CmdOrCtrl+B', click: () => sendMenu('toggle-sidebar') },
        { label: 'Ẩn/hiện thay đổi', accelerator: 'CmdOrCtrl+Shift+D', click: () => sendMenu('toggle-changes') },
        { label: 'Tìm phiên', accelerator: 'CmdOrCtrl+K', click: () => sendMenu('search') },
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

// ====================================================================
// IPC
// ====================================================================
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const sessionOf = (e) => sessions.get(e.sender.id);

// --- xác thực
ipcMain.handle('auth:get', async () => {
  const a = await loadAuth();
  return a ? { type: a.type, masked: mask(a.value) } : null;
});
ipcMain.handle('auth:save', async (_e, { type, value }) => {
  const v = String(value || '').trim();
  if (!['token', 'apikey'].includes(type)) throw new Error('Kiểu xác thực không hợp lệ.');
  if (v.length < 20) throw new Error(type === 'apikey' ? 'API key không hợp lệ.' : 'Token không hợp lệ.');
  await saveAuth({ type, value: v });
  for (const s of sessions.values()) s.reset();
  return true;
});
ipcMain.handle('auth:clear', async (e) => {
  const { response } = await dialog.showMessageBox(winOf(e), {
    type: 'warning',
    buttons: ['Xoá', 'Huỷ'],
    defaultId: 1,
    message: 'Xoá token/API key đã lưu trên máy này?',
  });
  if (response !== 0) return false;
  clearAuth();
  for (const s of sessions.values()) s.reset();
  return true;
});

// --- thư mục & file
ipcMain.handle('folder:pick', async (e) => {
  const r = await dialog.showOpenDialog(winOf(e), {
    properties: ['openDirectory', 'createDirectory'],
    message: 'Chọn thư mục để Claude làm việc',
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('folder:scratch', () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const name = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const dir = path.join(os.homedir(), 'CodeDesk', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
});
ipcMain.handle('folder:reveal', (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); });
ipcMain.handle('file:open', (_e, { cwd, file }) => {
  const p = path.isAbsolute(file) ? file : path.join(cwd || '', file);
  if (fs.existsSync(p)) shell.openPath(p);
});
ipcMain.handle('files:list', (_e, cwd) => listFiles(cwd));
ipcMain.handle('git:info', (_e, cwd) => gitInfo(cwd));
ipcMain.handle('git:diff', (_e, { cwd, file, untracked }) => gitDiff(cwd, file, untracked));

// --- phiên
ipcMain.handle('sessions:list', async () => {
  const { listSessions } = await sdk();
  const list = await listSessions({ limit: 200 });
  return list
    .filter((s) => !s.archived)
    .map((s) => ({
      id: s.sessionId,
      title: s.customTitle || s.summary || s.firstPrompt || 'Phiên không tên',
      cwd: s.cwd || '',
      branch: s.gitBranch || '',
      updated: s.lastModified,
    }));
});
ipcMain.handle('sessions:messages', async (_e, { id, cwd }) => {
  const { getSessionMessages } = await sdk();
  const msgs = await getSessionMessages(id, cwd ? { dir: cwd } : undefined);
  return msgs
    .filter((m) => !m.parent_tool_use_id && !m.parent_agent_id)
    .map((m) => ({ type: m.type, uuid: m.uuid, message: m.message }));
});
ipcMain.handle('sessions:rename', async (_e, { id, cwd, title }) => {
  const { renameSession } = await sdk();
  await renameSession(id, String(title || '').slice(0, 200), cwd ? { dir: cwd } : undefined);
  return true;
});
ipcMain.handle('sessions:delete', async (e, { id, cwd, title }) => {
  const { response } = await dialog.showMessageBox(winOf(e), {
    type: 'warning',
    buttons: ['Xoá', 'Huỷ'],
    defaultId: 1,
    message: `Xoá phiên "${String(title || '').slice(0, 80)}"?`,
    detail: 'Lịch sử hội thoại của phiên này sẽ bị xoá vĩnh viễn (file trong thư mục project không bị ảnh hưởng).',
  });
  if (response !== 0) return false;
  const { deleteSession } = await sdk();
  await deleteSession(id, cwd ? { dir: cwd } : undefined);
  return true;
});

// --- chat
ipcMain.handle('chat:send', (e, opts) => sessionOf(e).prompt(opts));
ipcMain.handle('chat:reset', (e) => sessionOf(e).reset());
ipcMain.handle('chat:interrupt', (e) => sessionOf(e).interrupt());
ipcMain.handle('chat:set-model', (e, model) => sessionOf(e).control((q) => q.setModel(model || undefined)));
ipcMain.handle('chat:set-mode', (e, mode) => sessionOf(e).control((q) => q.setPermissionMode(mode)));
ipcMain.handle('chat:set-effort', (e, effort) =>
  sessionOf(e).control((q) => q.applyFlagSettings({ effortLevel: effort || null })));
ipcMain.handle('chat:context', (e) => sessionOf(e).control((q) => q.getContextUsage(), null));
ipcMain.handle('chat:rewind', async (e, { uuid, dryRun }) => {
  const s = sessionOf(e);
  if (!s.q) throw new Error('Chỉ khôi phục được trong phiên đang chạy.');
  return s.q.rewindFiles(uuid, { dryRun: !!dryRun });
});
ipcMain.handle('chat:confirm-rewind', async (e, { files }) => {
  const { response } = await dialog.showMessageBox(winOf(e), {
    type: 'warning',
    buttons: ['Khôi phục', 'Huỷ'],
    defaultId: 1,
    message: 'Khôi phục file về trạng thái trước tin nhắn này?',
    detail: (files || []).slice(0, 15).join('\n') || 'Không có file nào thay đổi.',
  });
  return response === 0;
});
ipcMain.on('chat:permission-reply', (e, reply) => sessionOf(e)?.answerPermission(reply));

// --- thông tin tài khoản, model, lệnh, usage
ipcMain.handle('meta:load', async () =>
  withProbe(async (q) => {
    const init = await q.initializationResult();
    return { models: init.models || [], commands: init.commands || [], account: init.account || {} };
  }));
ipcMain.handle('usage:get', async (e) => {
  const s = sessionOf(e);
  const get = (q) => q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
  if (s?.q) { try { return await get(s.q); } catch { /* thử query tạm */ } }
  return withProbe(async (q) => { await q.initializationResult(); return get(q); });
});

// --- MCP & plugin
ipcMain.handle('mcp:status', async (e) => {
  const s = sessionOf(e);
  if (s?.q) { try { return { live: true, servers: await s.q.mcpServerStatus() }; } catch { /* dùng CLI */ } }
  const r = await runCli(['mcp', 'list'], { cwd: s?.cwd, timeoutMs: 60000 });
  return { live: false, text: (r.stdout || r.stderr).trim() };
});
ipcMain.handle('mcp:toggle', (e, { name, enabled }) => sessionOf(e).control((q) => q.toggleMcpServer(name, enabled)));
ipcMain.handle('mcp:reconnect', (e, name) => sessionOf(e).control((q) => q.reconnectMcpServer(name)));
ipcMain.handle('plugins:list', async () => {
  const r = await runCli(['plugin', 'list', '--available', '--json'], { timeoutMs: 120000 });
  const j = parseJson(r.stdout, null);
  const m = await runCli(['plugin', 'marketplace', 'list', '--json'], { timeoutMs: 60000 });
  return {
    installed: j?.installed || (Array.isArray(j) ? j : []),
    available: j?.available || [],
    marketplaces: parseJson(m.stdout, []),
    error: j ? '' : (r.stderr || r.stdout).trim(),
  };
});
ipcMain.handle('plugins:reload', (e) => sessionOf(e).control((q) => q.reloadPlugins(), null));
ipcMain.handle('cli:run', async (e, line) => {
  const args = Array.isArray(line) ? line : splitArgs(line);
  if (args[0] === 'claude') args.shift();
  if (!args.length) throw new Error('Nhập lệnh, ví dụ: plugin install ten-plugin@marketplace');
  return runCli(args, { cwd: sessionOf(e)?.cwd });
});

// --- khác
ipcMain.on('window:title', (e, title) => {
  const w = winOf(e);
  if (w) w.setTitle(String(title || 'CodeDesk'));
});

// ====================================================================
// Vòng đời app
// ====================================================================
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
