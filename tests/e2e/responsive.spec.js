import { test, expect } from '@playwright/test';

const sizes = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 960 },
  { width: 1920, height: 1017 },
];

// Original-sized source photos can scroll inside their frame.
async function expectBoundedPage(page, screen) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(dimensions.document, `${screen}: ${JSON.stringify(dimensions)}`)
    .toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.body, `${screen}: ${JSON.stringify(dimensions)}`)
    .toBeLessThanOrEqual(dimensions.viewport + 1);
}

async function expectInlinePanel(page, panel, width) {
  const diagram = panel.locator('svg.led-panel:visible');
  await expect(diagram).toHaveCount(1);
  await expect(diagram).toBeInViewport({ ratio: 0.99 });
  expect(await diagram.evaluate(svg => {
    const housing = svg.closest('.ip-housing');
    const frame = housing.getBoundingClientRect();
    const view = svg.viewBox.baseVal;
    const transform = svg.getScreenCTM();
    const start = new DOMPoint(view.x, view.y).matrixTransform(transform);
    const end = new DOMPoint(view.x + view.width, view.y + view.height).matrixTransform(transform);
    return {
      fits: start.x >= frame.left - 1 && end.x <= frame.right + 1 && housing.scrollWidth <= housing.clientWidth + 1,
      centered: Math.abs((start.x + end.x) - (frame.left + frame.right)) <= 2,
    };
  })).toEqual({ fits: true, centered: true });

  const question = page.locator('.question-heading');
  const diagramBox = await diagram.boundingBox();
  const questionBox = await question.boundingBox();
  if (width >= 1280) {
    await expect(question).toBeInViewport();
    expect(diagramBox.x + diagramBox.width <= questionBox.x + 1 ||
      questionBox.x + questionBox.width <= diagramBox.x + 1).toBe(true);
  } else {
    expect(diagramBox.y + diagramBox.height).toBeLessThan(questionBox.y);
  }
}

// A visible DOM node may still be covered by a sticky header, bottom navigation
// or another control. Check the actual hit target after normal scrolling.
async function expectReachable(control) {
  await expect(control).toBeVisible();
  await control.scrollIntoViewIfNeeded();
  await expect.poll(() => control.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return rect.width > 0 && rect.height > 0 &&
      x >= 0 && x < innerWidth && y >= 0 && y < innerHeight &&
      (hit === element || element.contains(hit));
  }), { message: 'The control should be reachable without an overlay covering it' }).toBe(true);
}

async function expectVisibleNavigation(page) {
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' });
  // Do not scroll to the navigation: it should remain available after scrolling
  // long content on both the desktop rail and the phone's bottom navigation.
  for (const title of ['Пошаговая диагностика', 'Всё дерево', 'Памятка и источники']) {
    const button = navigation.getByRole('button', { name: title, exact: true });
    await expect(button).toBeInViewport();
    const hitIsButton = await button.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit === element || element.contains(hit);
    });
    expect(hitIsButton, `Navigation should remain usable: ${title}`).toBe(true);
  }
}

for (const viewport of sizes) {
  test.describe(`Responsive navigator ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test('Diagnosis, tree, sources and panel stay usable at this screen size', async ({ page }) => {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto('/#/navigator');
      await expect(page.locator('.options button')).toHaveCount(8);
      await expectBoundedPage(page, 'symptom selection');

      const readInline = viewport.width >= 1000;
      const inlinePanel = page.locator('.diagnostic-aside .indicator-panel');
      const panelDialog = page.getByRole('dialog');
      if (readInline) {
        await expect(panelDialog).toHaveCount(0);
        await expectInlinePanel(page, inlinePanel, viewport.width);
      } else {
        await expect(inlinePanel).toBeHidden();
        const shortcut = page.getByRole('button', { name: 'Открыть панель индикации', exact: true });
        await expect(shortcut).toBeInViewport();
        await expectReachable(shortcut);
        await shortcut.click();
        await expect(panelDialog).toBeVisible();
        await expectBoundedPage(page, 'expanded panel');
      }

      const panel = readInline ? inlinePanel : panelDialog.locator('.indicator-panel');
      await expect(panel.getByRole('button', { name: /Изменить состояние$/ })).toHaveCount(50);
      const indicatorState = panel.getByRole('combobox', { name: 'Состояние индикатора', exact: true });
      await expectReachable(indicatorState);
      await indicatorState.selectOption('blink');
      await expect(panel.getByRole('button', { name: /мигает\. Изменить состояние$/ })).toHaveCount(1);
      if (!readInline) {
        const closePanel = panelDialog.getByRole('button', { name: 'Закрыть', exact: true });
        await expectReachable(closePanel);
        await closePanel.click();
        await expect(panelDialog).toHaveCount(0);
      }

      await expectReachable(page.locator('.options button').last());
      if (viewport.width >= 1280) {
        await expect(inlinePanel.locator('svg.led-panel:visible')).toBeInViewport();
      }
      await expectVisibleNavigation(page);
      await page.locator('.options button').filter({
        has: page.getByText('Нет ТУ, приём ЦС нормальный', { exact: true }),
      }).click();
      await page.locator('.options button').filter({
        has: page.getByText('Нет, ПР ТУ не гаснет', { exact: true }),
      }).click();
      await expect(page.locator('.result-card')).toContainText('8СТ');
      await expectBoundedPage(page, 'diagnostic result');
      await expectReachable(page.getByRole('button', { name: 'Назад', exact: true }));

      const sourceButton = page.locator('.result-source').getByRole('button', { name: 'Сверить с оригиналом' });
      await expectReachable(sourceButton);
      await sourceButton.click();
      const sourceDialog = page.getByRole('dialog');
      await expect.poll(() => sourceDialog.getByRole('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
      await expectBoundedPage(page, 'source photograph');
      await sourceDialog.getByRole('button', { name: 'Оригинальный размер', exact: true }).click();
      await expectBoundedPage(page, 'original-sized source photograph');
      const closeSource = sourceDialog.getByRole('button', { name: 'Закрыть', exact: true });
      await expectReachable(closeSource);
      await closeSource.click();

      const navigation = page.getByRole('navigation', { name: 'Основная навигация' });
      await navigation.getByRole('button', { name: 'Всё дерево', exact: true }).click();
      await expect(page.locator('.tree-group')).toHaveCount(8);
      await expectBoundedPage(page, 'all branches');
      const treeSearch = page.getByRole('textbox', { name: 'Поиск по дереву', exact: true });
      await expectReachable(treeSearch);
      await treeSearch.fill('8СТ');
      await expectBoundedPage(page, 'filtered branches');
      const resultLink = page.locator('.tree-node-link').filter({ hasText: 'Нет, ПР ТУ не гаснет' });
      await expectReachable(resultLink);
      await resultLink.click();
      await expect(page.locator('.result-card')).toContainText('8СТ');

      await navigation.getByRole('button', { name: 'Памятка и источники', exact: true }).click();
      await expect(page.locator('.source-card')).toHaveCount(5);
      await expectBoundedPage(page, 'reference materials');
      await expectReachable(page.locator('.source-card').last());
      await expectVisibleNavigation(page);
      expect(errors).toEqual([]);
    });
  });
}
