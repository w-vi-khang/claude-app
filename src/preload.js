const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('codedesk', {
  hasToken: () => ipcRenderer.invoke('token:has'),
  saveToken: (token) => ipcRenderer.invoke('token:save', token),

  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  scratchFolder: () => ipcRenderer.invoke('folder:scratch'),
  revealFolder: (dir) => ipcRenderer.invoke('folder:reveal', dir),

  listSessions: () => ipcRenderer.invoke('sessions:list'),
  sessionMessages: (id, cwd) => ipcRenderer.invoke('sessions:messages', { id, cwd }),

  send: (opts) => ipcRenderer.invoke('chat:send', opts),
  reset: () => ipcRenderer.invoke('chat:reset'),
  interrupt: () => ipcRenderer.invoke('chat:interrupt'),
  setModel: (model) => ipcRenderer.invoke('chat:set-model', model),
  setMode: (mode) => ipcRenderer.invoke('chat:set-mode', mode),
  replyPermission: (reply) => ipcRenderer.send('chat:permission-reply', reply),
  setTitle: (title) => ipcRenderer.send('window:title', title),

  onEvent: (cb) => on('chat:event', cb),
  onError: (cb) => on('chat:error', cb),
  onClosed: (cb) => on('chat:closed', cb),
  onPermission: (cb) => on('chat:permission', cb),
  onPermissionCancel: (cb) => on('chat:permission-cancel', cb),
  onMenu: (cb) => on('menu', cb),
});
