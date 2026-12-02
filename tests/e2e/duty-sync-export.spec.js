import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { expect, test } from '@playwright/test';

const frame = 'iframe[title="График дежурств"]';
const chosenDate = new Date(2026, 11, 2, 12);

async function openSchedule(page) {
  await page.clock.setFixedTime(chosenDate);
  await page.goto('/#/duty');
  const schedule = page.frameLocator(frame);
  await expect(schedule.getByRole('heading', { name: 'Декабрь 2026' })).toBeVisible();
  return schedule;
}

test('Selected schedule exports styled XLSX and a PDF with the selected period', async ({ page }) => {
  const schedule = await openSchedule(page);
  await schedule.getByRole('button', { name: 'Данные', exact: true }).click();

  const xlsxEvent = page.waitForEvent('download', { timeout: 15000 });
  await schedule.getByRole('button', { name: 'Скачать Excel' }).click();
  const xlsx = await xlsxEvent;
  expect(xlsx.suggestedFilename()).toBe('dc-duty-2026-12.xlsx');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await xlsx.path());
  const sheet = workbook.getWorksheet('График дежурств');
  expect(sheet.getCell('B3').value).toContain('Декабрь 2026');
  expect(sheet.getCell('B7').value).toBe('Сотрудник 1');
  expect(sheet.getCell('AG5').value).toBe(31);
  expect(sheet.getCell('E7').value).toBe('Х');
  expect(sheet.getCell('E7').fill.fgColor.argb).toBe('FFD9EADD');
  expect(sheet.views[0]).toMatchObject({ state: 'frozen', xSplit: 2, ySplit: 6 });
  expect(sheet.pageSetup.orientation).toBe('landscape');

  const pdfEvent = page.waitForEvent('download', { timeout: 15000 });
  await schedule.getByRole('button', { name: 'Скачать PDF' }).click();
  const pdf = await pdfEvent;
  expect(pdf.suggestedFilename()).toBe('dc-duty-2026-12.pdf');
  const pdfBytes = await readFile(await pdf.path());
  expect(pdfBytes.toString('ascii', 0, 5)).toBe('%PDF-');
  expect(pdfBytes.length).toBeGreaterThan(5000);
  if (process.env.DUTY_REPORT_PREVIEW) {
    await xlsx.saveAs(path.join(process.env.DUTY_REPORT_PREVIEW, xlsx.suggestedFilename()));
    await pdf.saveAs(path.join(process.env.DUTY_REPORT_PREVIEW, pdf.suggestedFilename()));
  }
});

async function setupDevice(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let latest;
  await page.exposeFunction('saveTestReplica', document => { latest = document; });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    let status = { state: 'offline', paired: true };
    const statusCallbacks = new Set();
    const documentCallbacks = new Set();
    window.dutySync = {
      getStatus: async () => status,
      getDocument: async () => null,
      search: async () => {
        status = { ...status, state: 'searching' };
        statusCallbacks.forEach(callback => callback(status));
      },
      onStatus: callback => {
        statusCallbacks.add(callback);
        return () => statusCallbacks.delete(callback);
      },
      onDocument: callback => {
        documentCallbacks.add(callback);
        return () => documentCallbacks.delete(callback);
      },
      publish: document => window.saveTestReplica(document),
    };
    window.deliverTestReplica = document => documentCallbacks.forEach(callback => callback(document));
  });
  const schedule = await openSchedule(page);
  await expect.poll(() => latest?.version).toBe(1);
  return {
    page, context, schedule, document: () => latest,
    deliver: document => page.evaluate(value => window.deliverTestReplica(value), document),
  };
}

async function setShift(schedule, day, option) {
  await schedule.getByRole('button', { name: 'Сотрудник 1, ' + day + ' декабря 2026: Без отметки', exact: true }).click();
  await schedule.getByRole('button', { name: option, exact: true }).click();
}

test('Android sync accepts the native bridge listener handle and shows the search screen', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const callbacks = new Map();
    window.Capacitor = {
      getPlatform: () => 'android',
      isPluginAvailable: name => name === 'DutySync',
      Plugins: {
        DutySync: {
          getStatus: async () => ({ state: 'idle' }),
          getDocument: async () => ({ document: null }),
          publish: async () => {},
          createInvite: async () => {
            callbacks.get('status')?.({ value: { state: 'searching', paired: true } });
            return { code: 'DC1-test-invite' };
          },
          addListener: (name, callback) => {
            callbacks.set(name, callback);
            return { remove: () => callbacks.delete(name) };
          },
        },
      },
    };
  });
  await openSchedule(page);
  await page.getByRole('button', { name: 'Синхронизация графика' }).click();
  const dialog = page.getByRole('dialog', { name: 'Синхронизация по сети' });
  await dialog.getByRole('button', { name: 'Создать код' }).click();
  await expect(dialog.getByText('Ищем второе устройство')).toBeVisible();
  await expect(dialog.getByLabel('Код сопряжения', { exact: true })).toHaveValue('DC1-test-invite');
});

test('Offline devices merge separate shifts and resolve a same-cell conflict explicitly', async ({ browser }) => {
  const first = await setupDevice(browser);
  const second = await setupDevice(browser);
  try {
    await setShift(first.schedule, 1, 'Х · Дежурство');
    await setShift(second.schedule, 1, 'В · Выходной');
    await setShift(second.schedule, 2, 'Х · Дежурство');
    await expect.poll(() => second.document()?.records['shift/sample-1/2026-12-02']?.[0]?.value).toBe('Х');
    await expect.poll(() => first.document()?.records['shift/sample-1/2026-12-01']?.[0]?.value).toBe('Х');
    const firstOffline = first.document();
    const secondOffline = second.document();
    await first.schedule.getByRole('button', { name: 'Данные', exact: true }).click();
    await Promise.all([first.deliver(secondOffline), second.deliver(firstOffline)]);

    const status = first.page.getByRole('button', { name: 'Синхронизация графика' });
    await expect(status).toContainText('Конфликты · 1');
    await first.schedule.getByRole('button', { name: 'Скачать Excel' }).click();
    await expect(first.schedule.locator('#data-error')).toContainText('спорных записей');
    await first.schedule.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(first.schedule.getByRole('button', { name: 'Сотрудник 1, 2 декабря 2026: Дежурство', exact: true })).toBeVisible();
    await expect(first.schedule.locator('.sync-conflict')).toHaveCount(1);
    await status.click();
    const dialog = first.page.getByRole('dialog', { name: 'Синхронизация по сети' });
    await expect(dialog.getByRole('heading', { name: 'Конфликты графика' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Дежурство', exact: true })).toContainText('На этом ПК');
    await expect(dialog.getByRole('button', { name: 'Выходной', exact: true })).toContainText('На другом устройстве');
    await dialog.getByRole('button', { name: 'Дежурство', exact: true }).click();
    await expect.poll(() => first.document()?.records['shift/sample-1/2026-12-01']?.length).toBe(1);
    await second.deliver(first.document());
    await expect(second.page.getByRole('button', { name: 'Синхронизация графика' })).not.toContainText('Конфликты');
    await second.page.reload();
    await expect(second.schedule.getByRole('button', { name: 'Сотрудник 1, 1 декабря 2026: Дежурство', exact: true })).toBeVisible();
    await expect(second.schedule.getByRole('button', { name: 'Сотрудник 1, 2 декабря 2026: Дежурство', exact: true })).toBeVisible();
  } finally {
    await first.context.close();
    await second.context.close();
  }
});
