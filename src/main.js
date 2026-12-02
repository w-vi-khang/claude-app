// CodeDesk — main process.
// Chạy Claude Code CLI chính thức (`claude`) trong một pseudo-terminal,
// truyền token qua biến môi trường CLAUDE_CODE_OAUTH_TOKEN.
// Token được mã hoá bằng safeStorage (khoá nằm trong macOS Keychain).

const { app, BrowserWindow, ipcMain, dialog, safeStorage, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const pty = require('node-pty');

const sessions = new Map(); // webContents.id -> IPty

// ---------- Token ----------
const tokenFile = () => path.join(app.getPath('userData'), 'token.bin');

function loadToken() {
  try {
    return safeStorage.decryptString(fs.readFileSync(tokenFile()));
  } catch {
    return null;
  }
}

function saveToken(token) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Keychain không khả dụng, không thể lưu token an toàn.');
  }
  fs.mkdirSync(path.dirname(tokenFile()), { recursive: true });
  fs.writeFileSync(tokenFile(), safeStorage.encryptString(token), { mode: 0o600 });
}

function clearToken() {
  try { fs.unlinkSync(tokenFile()); } catch { /* chưa có token */ }
}

// ---------- PTY session ----------
function killSession(id) {
  const p = sessions.get(id);
  if (p) {
    sessions.delete(id);
    try { p.kill(); } catch { /* đã thoát */ }
  }
}

function buildEnv(token) {
  const env = { ...process.env };
  // App GUI trên macOS không thừa hưởng PATH của shell -> thêm các vị trí cài `claude` phổ biến.
  const extra = [
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  env.PATH = [...extra, env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'].join(':');
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.LANG = env.LANG || 'en_US.UTF-8';
  env.CLAUDE_CODE_OAUTH_TOKEN = token;
  // API key sẽ được ưu tiên hơn OAuth token -> bỏ đi để chắc chắn đang test bằng token.
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

function startSession(win, { cwd, cols, rows, args = [] }) {
  const id = win.webContents.id;
  killSession(id);

  const token = loadToken();
  if (!token) throw new Error('Chưa có token.');
  if (!cwd || !fs.existsSync(cwd)) throw new Error('Thư mục không tồn tại.');

  const userShell = process.env.SHELL || '/bin/zsh';
  const quoted = args.map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`).join(' ');
  const script =
    'if ! command -v claude >/dev/null 2>&1; then ' +
    'echo "Không tìm thấy lệnh claude. Cài bằng: curl -fsSL https://claude.ai/install.sh | bash"; ' +
    'exit 127; fi; ' +
    `exec claude ${quoted}`;

  const p = pty.spawn(userShell, ['-l', '-c', script], {
    name: 'xterm-256color',
    cols: cols || 100,
    rows: rows || 30,
    cwd,
    env: buildEnv(token),
  });
  sessions.set(id, p);

  p.onData((data) => {
    if (!win.isDestroyed()) win.webContents.send('session:data', data);
  });
  p.onExit(({ exitCode }) => {
    if (sessions.get(id) === p) sessions.delete(id);
    if (!win.isDestroyed()) win.webContents.send('session:exit', exitCode);
  });
}

// ---------- Window ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 740,
    minWidth: 640,
    minHeight: 420,
    title: 'CodeDesk',
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#1a1918',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const id = win.webContents.id;
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => killSession(id));

  // Mở link ngoài bằng trình duyệt mặc định.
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
              for (const w of BrowserWindow.getAllWindows()) {
                killSession(w.webContents.id);
                w.webContents.send('menu', 'token-cleared');
              }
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
        { label: 'Cửa sổ mới', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        { label: 'Mở thư mục…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open-folder') },
        { label: 'Chạy lại phiên', accelerator: 'CmdOrCtrl+Shift+R', click: () => sendMenu('restart') },
        { label: 'Tiếp tục phiên gần nhất', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendMenu('continue') },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: () => sendMenu('copy') },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Xoá màn hình', accelerator: 'CmdOrCtrl+K', click: () => sendMenu('clear') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Phóng to chữ', accelerator: 'CmdOrCtrl+=', click: () => sendMenu('font+') },
        { label: 'Thu nhỏ chữ', accelerator: 'CmdOrCtrl+-', click: () => sendMenu('font-') },
        { label: 'Cỡ chữ mặc định', accelerator: 'CmdOrCtrl+0', click: () => sendMenu('font0') },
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

ipcMain.handle('token:has', () => !!loadToken());
ipcMain.handle('token:save', (_e, token) => {
  const t = String(token || '').trim();
  if (t.length < 20) throw new Error('Token không hợp lệ.');
  saveToken(t);
  return true;
});
ipcMain.handle('token:clear', (e) => {
  clearToken();
  killSession(e.sender.id);
  return true;
});
ipcMain.handle('folder:pick', async (e) => {
  const r = await dialog.showOpenDialog(winOf(e), {
    properties: ['openDirectory', 'createDirectory'],
    message: 'Chọn thư mục project để chạy Claude Code',
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('session:start', (e, opts) => {
  startSession(winOf(e), opts || {});
  return true;
});
ipcMain.handle('session:stop', (e) => {
  killSession(e.sender.id);
  return true;
});
ipcMain.on('session:input', (e, data) => {
  const p = sessions.get(e.sender.id);
  if (p) p.write(data);
});
ipcMain.on('session:resize', (e, { cols, rows }) => {
  const p = sessions.get(e.sender.id);
  if (p && cols > 0 && rows > 0) {
    try { p.resize(cols, rows); } catch { /* đã thoát */ }
  }
});
ipcMain.on('window:title', (e, title) => {
  const w = winOf(e);
  if (w) w.setTitle(String(title || 'CodeDesk'));
});

// ---------- App lifecycle ----------
app.whenReady().then(() => {
  // Khi chạy `npm start` (chưa đóng gói), hiện icon của app trên Dock thay cho icon Electron.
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
  for (const id of [...sessions.keys()]) killSession(id);
});
