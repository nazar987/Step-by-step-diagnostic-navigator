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

test('Selected schedule can export styled XLSX and PDF repeatedly', async ({ page }) => {
  const schedule = await openSchedule(page);
  const contacts = {
    'Населённый пункт': 'Тестовый город',
    'Улица': 'ул. Примерная',
    'Дом, квартира': 'дом 7, кв. 8',
    'Мобильный телефон': '0001234567',
    'Ж. д. / городской телефон': '02-03-04',
  };
  const manage = schedule.getByRole('button', { name: 'Редактировать сотрудников', exact: true });
  const employees = schedule.getByRole('dialog', { name: 'Управление сотрудниками', exact: true });
  await expect(manage).toHaveCount(1);
  await expect(schedule.getByRole('button', { name: 'Добавить сотрудника', exact: true })).toHaveCount(0);
  await manage.click();
  await employees.getByRole('combobox', { name: 'Сотрудник', exact: true }).selectOption({ label: 'Сотрудник 1' });
  await employees.getByRole('button', { name: 'Изменить данные', exact: true }).click();
  const employee = schedule.getByRole('dialog', { name: 'Данные сотрудника' });
  for (const [label, value] of Object.entries(contacts)) {
    await employee.getByLabel(label, { exact: true }).fill(value);
  }
  await employee.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await manage.click();
  await employees.getByRole('button', { name: 'Добавить сотрудника', exact: true }).click();
  const newEmployee = schedule.getByRole('dialog', { name: 'Новый сотрудник' });
  await newEmployee.getByLabel('ФИО', { exact: true }).fill('Сотрудник без смен');
  await newEmployee.getByRole('button', { name: 'Сохранить', exact: true }).click();

  const directory = schedule.getByRole('table', { name: 'Сотрудники', exact: true });
  const headers = directory.getByRole('columnheader');
  await expect(headers).toHaveText(['ФИО', ...Object.keys(contacts)]);
  const positions = await headers.evaluateAll(cells => cells.map(cell => {
    const { left, top } = cell.getBoundingClientRect();
    return { left, top };
  }));
  expect(positions.every((position, index) => position.top === positions[0].top &&
    (index === 0 || position.left > positions[index - 1].left))).toBe(true);
  const contactCells = directory.getByRole('row').filter({ hasText: 'Сотрудник 1' }).getByRole('cell');
  await expect(contactCells).toHaveCount(Object.keys(contacts).length);
  for (const [index, value] of Object.values(contacts).entries()) {
    await expect(contactCells.nth(index)).toContainText(value);
  }

  await schedule.getByRole('button', { name: 'Данные', exact: true }).click();

  async function download(format) {
    const pending = page.waitForEvent('download', { timeout: 15000 });
    await schedule.getByRole('button', { name: 'Скачать ' + format, exact: true }).click();
    return pending;
  }

  const xlsx = await download('Excel');
  expect(xlsx.suggestedFilename()).toBe('дежурство-02-12-2026_12-00-00.xlsx');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await xlsx.path());
  const sheet = workbook.getWorksheet('График дежурств');
  expect(sheet.getCell('B3').value).toContain('Декабрь 2026');
  expect(sheet.getCell('B7').value).toBe('Сотрудник 1');
  expect(sheet.getCell('AG5').value).toBe(31);
  expect(sheet.getCell('E7').value).toBe('Х');
  expect(sheet.getCell('E7').fill.fgColor.argb).toBe('FFD9EADD');
  expect(sheet.views[0]).toMatchObject({ state: 'frozen', xSplit: 0, ySplit: 6 });
  expect(sheet.pageSetup.orientation).toBe('landscape');
  const rows = [];
  sheet.eachRow(row => {
    const values = [];
    row.eachCell(cell => {
      if (cell.master === cell) values.push(cell.value);
    });
    rows.push(values);
  });
  const titleIndex = rows.findIndex(row => row.includes('Контакты сотрудников'));
  expect(titleIndex).toBeGreaterThan(0);
  const contactRows = rows.slice(titleIndex + 1);
  expect(contactRows[0]).toEqual(['ФИО', ...Object.keys(contacts)]);
  expect(contactRows[1]).toEqual(['Сотрудник 1', ...Object.values(contacts)]);
  expect(contactRows[3][0]).toBe('Сотрудник без смен');
  expect(sheet.getCell('B20').value).toBe('Составил');
  for (const [column, label] of [['B', 'Должность'], ['L', 'Подпись'], ['S', 'ФИО']]) {
    const field = sheet.getCell(column + '21');
    expect(field.value).toBeNull();
    expect(field.border.bottom.style).toBe('thin');
    expect(sheet.getCell(column + '22').value).toBe(label);
  }
  expect(sheet.pageSetup.printArea).toBe('B2:AG22');

  const pdf = await download('PDF');
  expect(pdf.suggestedFilename()).toBe('дежурство-02-12-2026_12-00-00.pdf');
  const pdfBytes = await readFile(await pdf.path());
  expect(pdfBytes.toString('ascii', 0, 5)).toBe('%PDF-');
  expect(pdfBytes.length).toBeGreaterThan(5000);
  for (const suffix of [2, 3]) {
    const repeatedXlsx = await download('Excel');
    expect(repeatedXlsx.suggestedFilename()).toBe(`дежурство-02-12-2026_12-00-00-${suffix}.xlsx`);
    const repeatedPdf = await download('PDF');
    expect(repeatedPdf.suggestedFilename()).toBe(`дежурство-02-12-2026_12-00-00-${suffix}.pdf`);
    expect(await repeatedXlsx.failure()).toBeNull();
    expect(await repeatedPdf.failure()).toBeNull();
  }
  if (process.env.DUTY_REPORT_PREVIEW) {
    await xlsx.saveAs(path.join(process.env.DUTY_REPORT_PREVIEW, xlsx.suggestedFilename()));
    await pdf.saveAs(path.join(process.env.DUTY_REPORT_PREVIEW, pdf.suggestedFilename()));
  }
});

test('The schedule frame can send a report without a precomputed filename', async ({ page }) => {
  const schedule = await openSchedule(page);
  const pending = page.waitForEvent('download', { timeout: 15000 });
  await schedule.locator('body').evaluate(() => {
    window.parent.postMessage({
      channel: 'dc-duty-frame-v1',
      type: 'report',
      value: {
        format: 'xlsx', year: 2026, month: 12, monthLabel: 'Декабрь 2026',
        days: [{ number: 1, weekday: 'Вт', off: false }],
        employees: [{ name: 'Сотрудник 1', marks: ['Х'] }],
      },
    }, window.location.origin);
  });
  const file = await pending;
  expect(file.suggestedFilename()).toBe('дежурство-02-12-2026_12-00-00.xlsx');
  expect(await file.failure()).toBeNull();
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
    await first.schedule.getByRole('button', { name: 'Редактировать график', exact: true }).click();
    await second.schedule.getByRole('button', { name: 'Редактировать график', exact: true }).click();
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
    await expect(second.schedule.getByRole('cell', { name: 'Сотрудник 1, 1 декабря 2026: Дежурство', exact: true })).toBeVisible();
    await expect(second.schedule.getByRole('cell', { name: 'Сотрудник 1, 2 декабря 2026: Дежурство', exact: true })).toBeVisible();
  } finally {
    await first.context.close();
    await second.context.close();
  }
});
