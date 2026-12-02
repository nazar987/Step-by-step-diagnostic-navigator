import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const dutyFrame = 'iframe[title="График дежурств"]';

test('Main menu opens both sections on a phone and stays accessible from either section', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');

  const navigator = page.getByRole('link', { name: 'ДЦ Навигатор', exact: true });
  const duty = page.getByRole('link', { name: 'График дежурств', exact: true });
  const home = page.getByRole('link', { name: 'Главное меню', exact: true });
  await expect(navigator).toBeInViewport();
  await expect(duty).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await navigator.click();
  await expect(page.locator('.question-heading h2')).toHaveText('Что наблюдаете на оборудовании?');
  await home.click();
  await duty.click();
  const schedule = page.frameLocator(dutyFrame);
  await expect(schedule.getByRole('heading', { name: 'График дежурств', exact: true })).toBeVisible();
  await expect(schedule.getByRole('button', { name: 'Сегодня', exact: true })).toBeInViewport();
  await expect(home).toBeInViewport();
  await home.click();
  await expect(navigator).toBeVisible();
  await expect(duty).toBeVisible();
});

test('Mobile calendar shows the selected period and brings today next to the frozen names', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.clock.setFixedTime(new Date(2026, 11, 30, 12));
  await page.goto('/');
  await page.getByRole('link', { name: 'График дежурств', exact: true }).click();

  const schedule = page.frameLocator(dutyFrame);
  const summary = schedule.locator('#today-duty');
  await expect(summary).toContainText('Сотрудник 2');
  await schedule.getByRole('button', { name: 'Выбрать месяц и год', exact: true }).click();
  const period = schedule.locator('#period-picker');
  await expect(period).toBeVisible();
  await period.getByLabel('Месяц', { exact: true }).selectOption({ label: 'Март' });
  await period.getByLabel('Год', { exact: true }).fill('2027');
  await period.getByRole('button', { name: 'Показать', exact: true }).click();
  await expect(period).not.toBeVisible();
  await expect(schedule.getByRole('heading', { name: 'Март 2027', exact: true })).toBeVisible();

  await schedule.locator('#previous').click();
  await expect(schedule.getByRole('heading', { name: 'Февраль 2027', exact: true })).toBeVisible();
  await schedule.locator('#next').click();
  await expect(schedule.getByRole('heading', { name: 'Март 2027', exact: true })).toBeVisible();

  await schedule.getByRole('button', { name: 'Сегодня', exact: true }).click();
  await expect(schedule.getByRole('heading', { name: 'Декабрь 2026', exact: true })).toBeVisible();
  await expect(schedule.locator('thead [aria-current="date"]')).toHaveAttribute('data-date', '2026-12-30');
  await expect.poll(() => schedule.locator('#schedule-scroll').evaluate(scroller => {
    const scrollBounds = scroller.getBoundingClientRect();
    const names = scroller.querySelector('thead th').getBoundingClientRect();
    const today = scroller.querySelector('thead [aria-current="date"]').getBoundingClientRect();
    const viewport = document.documentElement;
    return {
      scrolled: scroller.scrollLeft > 0,
      namesFrozen: Math.abs(names.left - scrollBounds.left) <= 1,
      todayUnobstructed: today.left >= names.right - 1 && today.right <= scrollBounds.right + 1,
      fitsViewport: viewport.scrollWidth <= viewport.clientWidth + 1,
    };
  })).toEqual({ scrolled: true, namesFrozen: true, todayUnobstructed: true, fitsViewport: true });

  await schedule.getByRole('button', { name: 'Сотрудник 2, 30 декабря 2026: Дежурство', exact: true }).click();
  await schedule.getByRole('button', { name: 'Без отметки', exact: true }).click();
  await expect(summary).toContainText('Дежурный не назначен');
});

test('Schedule edits survive reload and can be restored from a downloaded copy', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 2, 12));
  await page.goto('/');
  await page.getByRole('link', { name: 'График дежурств', exact: true }).click();

  const schedule = page.frameLocator(dutyFrame);
  const name = 'Иванов Иван';
  const empty = schedule.getByRole('button', { name: `${name}, 1 декабря 2026: Без отметки`, exact: true });
  const assigned = schedule.getByRole('button', { name: `${name}, 1 декабря 2026: Дежурство`, exact: true });
  const data = schedule.getByRole('button', { name: 'Данные', exact: true });
  await expect(schedule.getByRole('heading', { name: 'Декабрь 2026' })).toBeVisible();
  await schedule.getByRole('button', { name: 'Сотрудник 1', exact: true }).click();
  const employee = schedule.getByRole('dialog', { name: 'Данные сотрудника' });
  await employee.getByRole('textbox', { name: 'ФИО', exact: true }).fill(name);
  await employee.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(schedule.getByRole('rowheader', { name, exact: true })).toBeVisible();
  await empty.click();
  await schedule.getByRole('button', { name: 'Х · Дежурство', exact: true }).click();
  await expect(assigned).toBeVisible();
  await page.reload();
  await expect(assigned).toBeVisible();

  await data.click();
  const downloadCopy = schedule.getByRole('button', { name: 'Скачать копию', exact: true });
  const downloadEvent = page.waitForEvent('download');
  await downloadCopy.click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('копия-02-12-2026_12-00-00.json');
  const repeatEvent = page.waitForEvent('download');
  await downloadCopy.click();
  const repeated = await repeatEvent;
  expect(repeated.suggestedFilename()).toBe('копия-02-12-2026_12-00-00-2.json');
  const savedBackup = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(savedBackup.checksum).toMatch(/^sha256:[a-f0-9]{64}$/);
  await schedule.getByRole('button', { name: 'Закрыть', exact: true }).click();

  await assigned.click();
  await schedule.getByRole('button', { name: 'Без отметки', exact: true }).click();
  await expect(empty).toBeVisible();
  await data.click();
  const file = schedule.locator('input[type="file"]');
  savedBackup.shifts['sample-1']['2026-12-01'] = 'В';
  await file.setInputFiles({
    name: 'changed-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(savedBackup)),
  });
  await expect(schedule.locator('#data-error')).toContainText('Контрольная сумма копии не совпадает');
  await expect(schedule.getByRole('dialog', { name: 'Восстановление из копии' })).toHaveCount(0);
  await file.setInputFiles(await download.path());
  await schedule.getByRole('dialog', { name: 'Восстановление из копии' }).getByRole('button', { name: 'Заменить', exact: true }).click();
  await expect(assigned).toBeVisible();
});
