const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const testRoot = path.resolve('test-results/electron-profile');
fs.mkdirSync(testRoot, { recursive: true });
assert.equal(fs.existsSync(path.join(testRoot, 'duty-peers.json')), false, 'Desktop smoke profile must be unpaired');
app.setPath('userData', testRoot);
app.on('browser-window-created', (_event, win) => win.hide());
require('../electron/main.cjs');

async function waitFor(read, description) {
  const deadline = Date.now() + 5000;
  do {
    const value = await read();
    if (value) return value;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

function clickMenuLink(web, fragment) {
  const selector = JSON.stringify(`a[href="${fragment}"]`);
  return waitFor(() => web.executeJavaScript(`(() => {
    const link = [...document.querySelectorAll(${selector})].find(candidate => candidate.getClientRects().length);
    if (!link) return false;
    link.click();
    return true;
  })()`), `menu link to ${fragment}`);
}

app.whenReady().then(async () => {
  try {
    const win = BrowserWindow.getAllWindows()[0];
    const web = win.webContents;
    if (web.isLoading()) await new Promise((resolve, reject) => {
      web.once('did-finish-load', resolve);
      web.once('did-fail-load', (_event, code, message) => reject(new Error(`${code}: ${message}`)));
    });
    const dutyFrame = await waitFor(() => web.mainFrame.frames.find(frame => frame.url.endsWith('/duty-schedule.html')), 'schedule frame');
    const duty = await waitFor(() => dutyFrame.executeJavaScript(`(() => {
      const month = document.querySelector('#month');
      if (!month?.options.length) return null;
      const saved = JSON.parse(localStorage.getItem('dc-duty-schedule-v1'));
      if (!saved?.sync) return null;
      return {
        title: document.querySelector('h1').textContent,
        months: month.options.length,
        replicaVersion: saved.sync.version,
        replicaPersisted: typeof saved.sync.actor === 'string' && Object.keys(saved.sync.records).length > 0,
        bridgeExposed: typeof window.dutySync !== 'undefined',
      };
    })()`), 'persisted schedule replica in the hidden renderer');
    assert.equal(duty.title, 'График дежурств');
    assert.equal(duty.months, 12);
    assert.equal(duty.replicaVersion, 1);
    assert.equal(duty.replicaPersisted, true);
    assert.equal(duty.bridgeExposed, false);
    const sync = await web.executeJavaScript(`(async () => {
      const bridge = window.dutySync;
      const status = await bridge.getStatus();
      const remote = await bridge.getDocument();
      return { methods: Object.keys(bridge).sort(), state: status.state, paired: status.paired, remote };
    })()`);
    assert.deepEqual(sync.methods, [
      'createInvite', 'disconnect', 'getDocument', 'getStatus', 'join', 'onDocument', 'onStatus', 'publish', 'search',
    ]);
    assert.equal(sync.state, 'idle');
    assert.equal(sync.paired, false);
    assert.equal(sync.remote, null);
    await clickMenuLink(web, '#/duty');
    await waitFor(() => web.executeJavaScript(`(() => {
      const button = document.querySelector('.duty-sync-button');
      if (!button?.getClientRects().length) return false;
      button.click();
      return true;
    })()`), 'sync dialog button');
    const bootErrors = await waitFor(() => web.executeJavaScript(`(() => {
      const dialog = document.querySelector('.duty-sync-dialog[open]');
      if (!dialog) return null;
      const errors = dialog.innerText.match(/Синхронизация недоступна\\.|Не удалось передать журнал синхронизации\\./g) ?? [];
      dialog.querySelector('.duty-sync-close').click();
      return errors;
    })()`), 'sync dialog ready without IPC errors');
    assert.deepEqual(bootErrors, []);
    await clickMenuLink(web, '#/');
    await clickMenuLink(web, '#/navigator');
    const renderer = await waitFor(() => web.executeJavaScript(`(() => {
      const heading = document.querySelector('.question-heading h2');
      if (!heading) return null;
      return {title: document.title, leds: document.querySelectorAll('.led-panel [role=button]').length, options: document.querySelectorAll('.options button').length, heading: heading.textContent, nodeExposed: typeof window.require !== 'undefined'};
    })()`), 'navigator renderer');
    assert.equal(renderer.leds, 50);
    assert.equal(renderer.options, 8);
    assert.equal(renderer.heading, 'Что наблюдаете на оборудовании?');
    assert.equal(renderer.nodeExposed, false);
    const preferences = web.getLastWebPreferences();
    assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.sandbox, true);
    const report = { passed: true, electron: process.versions.electron, renderer, duty, sync, security: { nodeIntegration: false, contextIsolation: true, sandbox: true } };
    fs.writeFileSync(path.resolve('test-results/desktop-smoke.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
