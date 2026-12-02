function androidSubscription(plugin, eventName, callback) {
  let active = true;
  const listener = Promise.resolve(plugin.addListener(eventName, ({ value }) => {
    if (active) callback(value);
  }));
  listener.catch(() => {});
  return () => {
    active = false;
    listener.then(handle => handle.remove()).catch(() => {});
  };
}

function androidApi(plugin) {
  let publishing = Promise.resolve();
  return {
    device: 'android',
    getStatus: () => plugin.getStatus(),
    getDocument: async () => (await plugin.getDocument()).document,
    createInvite: async () => (await plugin.createInvite()).code,
    async join(code, address) {
      try {
        window.dcDutySyncInvite = code;
        return await plugin.join({ address });
      } finally {
        delete window.dcDutySyncInvite;
      }
    },
    search: address => plugin.search({ address }),
    disconnect: () => plugin.disconnect(),
    publish(document) {
      const task = publishing.catch(() => {}).then(async () => {
        try {
          window.dcDutySyncContents = JSON.stringify(document);
          await plugin.publish();
        } finally {
          delete window.dcDutySyncContents;
        }
      });
      publishing = task;
      return task;
    },
    onStatus: callback => androidSubscription(plugin, 'status', callback),
    onDocument: callback => androidSubscription(plugin, 'document', callback),
  };
}

const capacitor = window.Capacitor;
export const dutySyncApi = window.dutySync ??
  (capacitor?.getPlatform() === 'android' && capacitor.isPluginAvailable('DutySync')
    ? androidApi(capacitor.Plugins.DutySync)
    : undefined);
