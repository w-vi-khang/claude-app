const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const handler = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('codedesk', {
  hasToken: () => ipcRenderer.invoke('token:has'),
  saveToken: (token) => ipcRenderer.invoke('token:save', token),
  clearToken: () => ipcRenderer.invoke('token:clear'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  start: (opts) => ipcRenderer.invoke('session:start', opts),
  stop: () => ipcRenderer.invoke('session:stop'),
  input: (data) => ipcRenderer.send('session:input', data),
  resize: (cols, rows) => ipcRenderer.send('session:resize', { cols, rows }),
  setTitle: (title) => ipcRenderer.send('window:title', title),
  onData: (cb) => on('session:data', cb),
  onExit: (cb) => on('session:exit', cb),
  onMenu: (cb) => on('menu', cb),
});
