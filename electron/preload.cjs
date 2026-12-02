const { contextBridge, ipcRenderer } = require('electron');

function request(operation, ...args) {
  return ipcRenderer.invoke('duty-sync:' + operation, ...args);
}

function subscribe(name, callback) {
  if (typeof callback !== 'function') throw new TypeError('Expected a callback');
  const channel = 'duty-sync:' + name;
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('dutySync', {
  getStatus: () => request('get-status'),
  getDocument: () => request('get-document'),
  createInvite: () => request('create-invite'),
  join: (code, address) => request('join', code, address),
  search: address => request('search', address),
  disconnect: () => request('disconnect'),
  publish: document => request('publish', document),
  onStatus: callback => subscribe('status', callback),
  onDocument: callback => subscribe('document', callback),
});
