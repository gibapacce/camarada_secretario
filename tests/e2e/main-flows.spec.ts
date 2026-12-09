import { expect, test } from '@playwright/test';
import { login, makeTask, setupMockBackend } from './mock-backend.ts';

test('fluxo principal: login → criação → conclusão → desfazer', async ({ page }) => {
  await setupMockBackend(page);
  await login(page);

  await page
    .getByRole('link', { name: /Nova tarefa/i })
    .first()
    .click();
  await page.getByLabel(/Título/i).fill('Trocar o filtro da água');
  await page.getByRole('button', { name: 'Criar', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Trocar o filtro da água' })).toBeVisible();

  await page.getByRole('button', { name: /^Concluir$/i }).click();
  await expect(page.getByText('Tarefa concluída: "Trocar o filtro da água".')).toBeVisible();

  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByRole('button', { name: /^Concluir$/i })).toBeVisible();
});

test('conversa com rascunho e confirmação por botão', async ({ page }) => {
  await setupMockBackend(page);
  await login(page);

  await page.getByRole('link', { name: 'Conversar' }).click();
  const input = page.getByRole('textbox');
  await input.fill('comprar café amanhã');
  await page.getByRole('button', { name: 'Enviar' }).click();

  await expect(page.getByText(/Rascunho · revisar/i)).toBeVisible();
  // Troca de aba e volta: conversa, botão de confirmação e texto no campo continuam lá.
  await input.fill('observação pendente');
  await page.getByRole('link', { name: 'Tarefas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Tarefas' })).toBeVisible();
  await page.getByRole('link', { name: 'Conversar' }).click();

  await expect(page.getByText(/Rascunho · revisar/i)).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveValue('observação pendente');
  await page.getByRole('button', { name: '✅ Criar' }).click();

  await expect(page.getByText('Tarefa criada: Comprar café.')).toBeVisible();
});

test('resposta perdida → reenvio reutiliza a mesma Idempotency-Key', async ({ page }) => {
  const task = makeTask('00000000-0000-4000-8000-000000000099', 'Levar o lixo');
  const spy = await setupMockBackend(page, {
    initialTasks: [task],
    failFirstComplete: true,
    failFirstAssistant: true,
  });
  await login(page);

  await page.getByRole('link', { name: 'Tarefas', exact: true }).click();
  await page.getByRole('button', { name: 'Concluir "Levar o lixo"' }).click();

  const retryBtn = page.getByRole('button', { name: 'Reenviar' });
  await expect(retryBtn).toBeVisible();
  await retryBtn.click();

  await expect(page.getByRole('button', { name: 'Concluir "Levar o lixo"' })).toHaveCount(0);
  expect(spy.completeKeys).toHaveLength(2);
  expect(spy.completeKeys[0]).toBeTruthy();
  expect(spy.completeKeys[1]).toBe(spy.completeKeys[0]);

  await page.getByRole('link', { name: 'Conversar' }).click();
  await page.getByRole('textbox').fill('comprar café');
  await page.getByRole('button', { name: 'Enviar' }).click();

  const chatRetry = page.getByRole('button', { name: 'Reenviar' });
  await expect(chatRetry).toBeVisible();
  await chatRetry.click();

  await expect(page.getByText(/Rascunho · revisar/i)).toBeVisible();
  expect(spy.assistantKeys).toHaveLength(2);
  expect(spy.assistantKeys[0]).toBeTruthy();
  expect(spy.assistantKeys[1]).toBe(spy.assistantKeys[0]);
});
