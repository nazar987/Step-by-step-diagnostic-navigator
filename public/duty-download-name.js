(() => {
  const lastDownloads = new Map();
  const pad = value => String(value).padStart(2, '0');

  globalThis.nextDutyDownloadName = format => {
    const now = new Date();
    const date = [pad(now.getDate()), pad(now.getMonth() + 1), now.getFullYear()].join('-');
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('-');
    const stamp = date + '_' + time;
    const previous = lastDownloads.get(format);
    const count = previous?.stamp === stamp ? previous.count + 1 : 1;
    lastDownloads.set(format, { stamp, count });

    const prefix = format === 'json' ? 'копия-' : 'дежурство-';
    const suffix = count === 1 ? '' : '-' + count;
    return prefix + stamp + suffix + '.' + format;
  };
})();
