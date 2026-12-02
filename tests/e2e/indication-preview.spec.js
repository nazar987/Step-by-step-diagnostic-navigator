import { test, expect } from '@playwright/test';

const lpQuestion = 'Какая индикация сопровождает потерю контроля?';
const generatorAnswer = 'Постоянно горит ВКЛ. ЛГ или необычно работают Г1–Г8';
const previewName = label => `Показать индикацию: ${label}`;
const indicators = panel => panel.getByRole('button', { name: /Изменить состояние$/ });
const led = (panel, label, state) => panel.getByRole('button', { name: `${label}: ${state}. Изменить состояние`, exact: true });
const glowingLeds = panel => panel.getByRole('button', { name: /: (горит|мигает|часто мигает)\. Изменить состояние$/ });
const route = page => page.evaluate(() => JSON.parse(localStorage.getItem('dc-navigator-session-v1')).path);

async function answer(page, label) {
  await page.locator('.options button').filter({ has: page.getByText(label, { exact: true }) }).click();
}
async function openLp(page) {
  await page.goto('/#/navigator');
  await answer(page, 'Нет контроля ЛП');
  await expect(page.locator('.question-heading h2')).toHaveText(lpQuestion);
}

test('Question focuses relevant LEDs; preview illustrates an answer without advancing the route', async ({ page }) => {
  await openLp(page);
  const panel = page.locator('.diagnostic-aside .indicator-panel');
  await expect(indicators(panel)).toHaveCount(50);
  await expect(panel.locator('.is-context-focus[aria-hidden="false"]').first()).toBeVisible();
  await expect(panel.locator('.ip-context')).toBeVisible();
  // An unanswered question must not invent a running light pattern.
  await expect(glowingLeds(panel)).toHaveCount(0);
  const before = await route(page);

  await page.getByRole('button', { name: previewName(generatorAnswer), exact: true }).click();
  await expect(panel.locator('.ip-context')).toContainText(generatorAnswer);
  await expect(panel.locator('.ip-context-detail')).toBeVisible();
  await expect(led(panel, 'ВКЛ. ЛГ', 'горит')).toBeVisible();
  await expect(led(panel, 'Г1', 'горит')).toHaveCount(1);
  await expect(indicators(panel)).toHaveCount(50);
  await expect(page.locator('.question-heading h2')).toHaveText(lpQuestion);
  expect(await route(page)).toEqual(before);

  await panel.getByRole('button', { name: 'Как на фото 1', exact: true }).click();
  await expect(panel.locator('.ip-context')).toHaveCount(0);
  await expect(led(panel, 'ВКЛ. ЛГ', 'выключен')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Текущий шаг', exact: true }).click();
  await expect(panel.locator('.ip-context')).toContainText(generatorAnswer);
  await expect(led(panel, 'ВКЛ. ЛГ', 'горит')).toHaveCount(1);

  // Reset the preview after a manual override: both preview and override must clear.
  await panel.getByRole('combobox', { name: 'Индикатор', exact: true }).selectOption('ПР ТУ');
  await panel.getByRole('combobox', { name: 'Состояние индикатора' }).selectOption('on');
  await expect(led(panel, 'ПР ТУ', 'горит')).toBeVisible();
  await expect(indicators(panel)).toHaveCount(50);
  await panel.getByRole('button', { name: 'К вопросу', exact: true }).click();
  await expect(panel.locator('.ip-context.is-preview')).toHaveCount(0);
  await expect(led(panel, 'ПР ТУ', 'состояние не задано')).toHaveCount(1);
  await expect(panel.locator('.is-context-focus[aria-hidden="false"]').first()).toBeVisible();
  await expect(indicators(panel)).toHaveCount(50);
  expect(await route(page)).toEqual(before);

  // Advancing to another question must not carry manual lamp settings into it.
  await panel.getByRole('combobox', { name: 'Индикатор', exact: true }).selectOption('ПР ТУ');
  await panel.getByRole('combobox', { name: 'Состояние индикатора' }).selectOption('on');
  await answer(page, 'Распределители ТС заторможены');
  await expect(page.locator('.question-heading h2')).toHaveText('Реле ЦС щёлкает?');
  await expect(led(panel, 'ПР ТУ', 'состояние не задано')).toHaveCount(1);
  await expect(indicators(panel)).toHaveCount(50);
});

test('Normal-indication preview keeps the missing reference-pattern explanation visible', async ({ page }) => {
  await openLp(page);
  await page.getByRole('button', { name: 'Найти индикаторы на панели: Индикация нормальная', exact: true }).click();
  const panel = page.locator('.diagnostic-aside .indicator-panel');
  await expect(panel.locator('.ip-context')).toContainText('Индикация нормальная');
  await expect(panel.locator('.ip-context-detail')).toContainText(/эталон|нормальн|не задан/i);
  await expect(glowingLeds(panel)).toHaveCount(0);
  await expect(page.locator('.question-heading h2')).toHaveText(lpQuestion);
});

for (const width of [320, 390]) {
  test(`Mobile ${width}px: preview opens the panel and manual state survives section/full-view switching`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openLp(page);
    await page.getByRole('button', { name: previewName(generatorAnswer), exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const panel = dialog.locator('.indicator-panel');
    await expect(panel.locator('.ip-context')).toContainText(generatorAnswer);
    await expect(panel.locator('.ip-bank-tile')).toHaveCount(5);
    await expect(indicators(panel)).toHaveCount(50);
    await expect(led(panel, 'ВКЛ. ЛГ', 'горит')).toHaveCount(1);
    expect(await indicators(panel).evaluateAll(elements => elements.every(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && bounds.left >= -1 && bounds.right <= innerWidth + 1;
    }))).toBe(true);

    const indicator = panel.getByRole('combobox', { name: 'Индикатор', exact: true });
    const bank = panel.getByRole('combobox', { name: 'Секция панели', exact: true });
    await expect(bank).toHaveCount(0);
    await indicator.selectOption('ПР ТУ');
    await expect(indicators(panel)).toHaveCount(50);
    await indicator.selectOption('ВКЛ. ЛГ');
    await panel.getByRole('combobox', { name: 'Состояние индикатора' }).selectOption('blink');
    await panel.getByRole('button', { name: 'Крупнее по секциям', exact: true }).click();
    await expect(indicators(panel)).toHaveCount(10);
    await expect(bank).toBeVisible();
    await expect(indicator).toHaveValue('ВКЛ. ЛГ');
    await expect(panel.getByRole('combobox', { name: 'Состояние индикатора' })).toHaveValue('blink');
    await expect(led(panel, 'ВКЛ. ЛГ', 'мигает')).toBeVisible();
    await panel.getByRole('button', { name: 'Предыдущая секция панели', exact: true }).click();
    await expect(led(panel, 'ВКЛ. ЛГ', 'мигает')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Вся панель', exact: true }).click();
    await expect(bank).toHaveCount(0);
    await expect(indicators(panel)).toHaveCount(50);
    await expect(led(panel, 'ВКЛ. ЛГ', 'мигает')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('.question-heading h2')).toHaveText(lpQuestion);
    await answer(page, 'Распределители ТС заторможены');
    await expect(page.locator('.question-heading h2')).toHaveText('Реле ЦС щёлкает?');
    await page.getByRole('button', { name: 'Открыть панель индикации', exact: true }).click();
    await expect(led(panel, 'ВКЛ. ЛГ', 'состояние не задано')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [1440, 390]) {
  test(`Missing-group location ${width}px: unknown lamps stay distinct from off and manual states`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1050 });
    await page.goto('/#/navigator');
    await answer(page, 'Отсутствует или появилась лишняя группа');
    const label = 'Отсутствует одна или несколько групп';
    await expect(page.getByRole('button', { name: previewName(label), exact: true })).toHaveCount(0);
    const before = await route(page);
    await page.getByRole('button', { name: `Найти индикаторы на панели: ${label}`, exact: true }).click();
    const panel = width < 1000 ? page.getByRole('dialog').locator('.indicator-panel') : page.locator('.diagnostic-aside .indicator-panel');
    const unknown = panel.getByRole('button', { name: /состояние не задано\. Изменить состояние$/ });
    await expect(panel.locator('.ip-location-note')).toContainText('В источнике режим ламп не указан');
    await expect(panel.locator('.ip-context-label')).toHaveText('РАСПОЛОЖЕНИЕ ИНДИКАТОРОВ');
    await expect(led(panel, 'ГР1', 'состояние не задано')).toBeVisible();
    await expect(unknown).toHaveCount(50);
    await expect(panel.getByRole('combobox', { name: 'Состояние индикатора' })).toHaveValue('unknown');
    await expect(panel.locator('.ip-active-count')).toHaveText('Задано: 0 / 50');
    expect(await route(page)).toEqual(before);

    await panel.getByRole('combobox', { name: 'Состояние индикатора' }).selectOption('on');
    await expect(panel.locator('.ip-location-note')).toHaveCount(0);
    await expect(panel.locator('.ip-active-count')).toHaveText('Задано: 1 / 50');
    await panel.getByRole('button', { name: 'Сбросить ручные изменения' }).click();
    await expect(panel.locator('.ip-location-note')).toBeVisible();
    await expect(unknown).toHaveCount(50);

    await panel.getByRole('button', { name: 'Все выключены', exact: true }).click();
    await expect(panel.getByRole('button', { name: /выключен\. Изменить состояние$/ })).toHaveCount(50);
    await expect(panel.locator('.ip-location-note')).toHaveCount(0);
    await expect(panel.locator('.ip-active-count')).toHaveText('0 / 50 активны');
    await panel.getByRole('button', { name: 'Текущий шаг', exact: true }).click();
    await expect(panel.locator('.ip-location-note')).toBeVisible();
    await expect(unknown).toHaveCount(50);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('Documented off and blinking previews still demonstrate their actual states', async ({ page }) => {
  await page.goto('/#/navigator');
  await answer(page, 'Нет ТУ, приём ЦС нормальный');
  const panel = page.locator('.diagnostic-aside .indicator-panel');
  const unknown = panel.getByRole('button', { name: /состояние не задано\. Изменить состояние$/ });
  await expect(unknown).toHaveCount(50);
  // The answer, unlike the question, explicitly describes ПР ТУ going off.
  await page.getByRole('button', { name: previewName('Да, ПР ТУ гаснет'), exact: true }).click();
  await expect(led(panel, 'ПР ТУ', 'выключен')).toBeVisible();
  await expect(unknown).toHaveCount(49);
  await expect(panel.locator('.ip-active-count')).toHaveText('Задано: 1 / 50');
  await expect(panel.locator('.ip-location-note')).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Разделы диагностики' }).getByRole('button', { name: /Контроль ЛП/ }).click();
  await page.getByRole('button', { name: previewName('Сбой периодический; периодически горят Г1–Г8'), exact: true }).click();
  const blinking = led(panel, 'Г1', 'мигает');
  await expect(blinking).toBeVisible();
  expect(await blinking.locator('.led-bulb').evaluate(el => getComputedStyle(el).animationName)).toBe('ip-blink');
});
