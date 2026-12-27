import { expect, test } from '@playwright/test';

import { entrar, mensaje, respuesta } from './entrar';

/** El nombre que la persona le pone en la bienvenida queda guardado y le llega al modelo. */

test('la bienvenida no vuelve a aparecer al recargar', async ({ page }) => {
  await entrar(page, 'Hesper');
  await page.reload();
  await expect(mensaje(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Siguiente', exact: true })).toHaveCount(0);
});

test('el nombre elegido llega al modelo', async ({ page }) => {
  let system = '';
  await page.route('**/chat/completions', async (route) => {
    const body = route.request().postDataJSON() as { messages: Array<{ role: string; content: string }> };
    system = body.messages.find((m) => m.role === 'system')?.content ?? '';
    await route.fulfill(respuesta('Soy Hesper, ', 'tu asistente.'));
  });
  await entrar(page, 'Hesper');
  await mensaje(page).fill('hola, ¿quién sos?');
  await mensaje(page).press('Enter');

  await expect(page.locator('main > :not(aside)').getByText('Soy Hesper, tu asistente.')).toBeVisible();
  expect(system).toContain('Me llamo Hesper');
  // El modelo copiaba «Sos Hesper» tal cual cuando iba en segunda persona.
  expect(system).not.toContain('Sos Hesper');
});

test('entrar no deja errores sin atender', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await entrar(page);
  expect(errors).toEqual([]);
});
