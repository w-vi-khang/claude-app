const { contextBridge, ipcRenderer, webUtils } = require('electron');

function on(channel, cb) {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const invoke = (ch) => (arg) => ipcRenderer.invoke(ch, arg);

contextBridge.exposeInMainWorld('codedesk', {
  // xác thực
  getAuth: invoke('auth:get'),
  saveAuth: invoke('auth:save'),
  clearAuth: invoke('auth:clear'),

  // thư mục & file
  pickFolder: invoke('folder:pick'),
  scratchFolder: invoke('folder:scratch'),
  reveal: invoke('folder:reveal'),
  openFile: invoke('file:open'),
  listFiles: invoke('files:list'),
  gitInfo: invoke('git:info'),
  gitDiff: invoke('git:diff'),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },

  // phiên
  listSessions: invoke('sessions:list'),
  sessionMessages: (id, cwd) => ipcRenderer.invoke('sessions:messages', { id, cwd }),
  renameSession: invoke('sessions:rename'),
  deleteSession: invoke('sessions:delete'),

  // chat
  send: invoke('chat:send'),
  reset: invoke('chat:reset'),
  interrupt: invoke('chat:interrupt'),
  setModel: invoke('chat:set-model'),
  setMode: invoke('chat:set-mode'),
  setEffort: invoke('chat:set-effort'),
  contextUsage: invoke('chat:context'),
  rewind: invoke('chat:rewind'),
  confirmRewind: invoke('chat:confirm-rewind'),
  replyPermission: (reply) => ipcRenderer.send('chat:permission-reply', reply),

  // tài khoản, usage, MCP, plugin, CLI
  loadMeta: invoke('meta:load'),
  usage: invoke('usage:get'),
  mcpStatus: invoke('mcp:status'),
  mcpToggle: invoke('mcp:toggle'),
  mcpReconnect: invoke('mcp:reconnect'),
  listPlugins: invoke('plugins:list'),
  reloadPlugins: invoke('plugins:reload'),
  runCli: invoke('cli:run'),

  setTitle: (title) => ipcRenderer.send('window:title', title),

  onEvent: (cb) => on('chat:event', cb),
  onError: (cb) => on('chat:error', cb),
  onClosed: (cb) => on('chat:closed', cb),
  onPermission: (cb) => on('chat:permission', cb),
  onPermissionCancel: (cb) => on('chat:permission-cancel', cb),
  onMenu: (cb) => on('menu', cb),
});
