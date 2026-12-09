import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { login, makeTask, setupMockBackend } from './mock-backend.ts';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectNoViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => n.html),
  }));
  expect(summary).toEqual([]);
}

test('tela de login atende WCAG 2.1 AA', async ({ page }) => {
  await setupMockBackend(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Camarada Ho Chi Miau' })).toBeVisible();
  await expectNoViolations(page);
});

test('telas principais do painel atendem WCAG 2.1 AA', async ({ page }) => {
  await setupMockBackend(page, {
    initialTasks: [makeTask('00000000-0000-4000-8000-000000000099', 'Levar o lixo')],
  });
  await login(page);

  // Resumo
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectNoViolations(page);

  // Tarefas
  await page.getByRole('link', { name: 'Tarefas', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Levar o lixo' })).toBeVisible();
  await expectNoViolations(page);

  // Nova tarefa
  await page
    .getByRole('link', { name: /Nova tarefa/i })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Nova tarefa' })).toBeVisible();
  await expectNoViolations(page);

  // Conversar
  await page.getByRole('link', { name: 'Conversar' }).click();
  await expect(page.getByRole('textbox')).toBeVisible();
  await expectNoViolations(page);

  // Preferências
  await page.getByRole('link', { name: 'Preferências' }).click();
  await expect(page.getByRole('heading', { name: 'Preferências' })).toBeVisible();
  await expectNoViolations(page);

  // Primeiros passos
  await page.getByRole('link', { name: 'Primeiros passos' }).click();
  await expect(page.getByRole('heading', { name: 'Primeiros passos' })).toBeVisible();
  await expectNoViolations(page);
});

test('navegação por teclado: link "Pular para o conteúdo" funciona', async ({ page }) => {
  await setupMockBackend(page);
  await login(page);

  await page.keyboard.press('Tab');
  const skipLink = page.getByRole('link', { name: 'Pular para o conteúdo' });
  await expect(skipLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#conteudo')).toBeVisible();
});

test('modo escuro (prefers-color-scheme: dark) atende WCAG 2.1 AA', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await setupMockBackend(page, {
    initialTasks: [
      makeTask('00000000-0000-4000-8000-000000000099', 'Levar o lixo', { is_overdue: true }),
    ],
  });

  // Login em modo escuro
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Camarada Ho Chi Miau' })).toBeVisible();
  const bg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(bg).toBe('rgb(24, 19, 17)');
  await expectNoViolations(page);

  // Telas autenticadas em modo escuro
  await login(page);
  await expectNoViolations(page);

  await page.getByRole('link', { name: 'Tarefas', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Levar o lixo' })).toBeVisible();
  await expectNoViolations(page);

  await page.getByRole('link', { name: 'Preferências' }).click();
  await expect(page.getByRole('heading', { name: 'Preferências' })).toBeVisible();
  await expectNoViolations(page);
});

test('botão animado sol/lua alterna entre claro e escuro e salva a preferência', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await setupMockBackend(page);
  await login(page);

  const toggle = page.getByRole('switch', { name: /Alternar para modo escuro/i });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const darkBg = await page.evaluate(
    () => getComputedStyle(document.documentElement).backgroundColor,
  );
  expect(darkBg).toBe('rgb(24, 19, 17)');
  await expectNoViolations(page);

  const backToLight = page.getByRole('switch', { name: /Alternar para modo claro/i });
  await expect(backToLight).toHaveAttribute('aria-checked', 'true');
  await backToLight.click();

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expectNoViolations(page);
});
