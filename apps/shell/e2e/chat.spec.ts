import { expect, test, type Page } from '@playwright/test';

import { entrar, mensaje, respuesta } from './entrar';

/** El chat como lo usa una persona: mandar, esperar, equivocarse y seguir. El modelo va simulado. */

async function mandar(page: Page, text: string) {
  await mensaje(page).fill(text);
  await mensaje(page).press('Enter');
}

/** El hilo, sin la barra de la izquierda, que repite los títulos. */
const charla = (page: Page) => page.locator('main > :not(aside)');

test.beforeEach(async ({ page }) => {
  await entrar(page);
});

test('manda un mensaje y muestra la respuesta', async ({ page }) => {
  await page.route('**/chat/completions', (route) => route.fulfill(respuesta('¡Hola! ', 'Acá estoy.')));
  await mandar(page, 'Hola, ¿cómo estás?');
  await expect(charla(page).getByText('¡Hola! Acá estoy.')).toBeVisible();
  await expect(charla(page).getByText('Hola, ¿cómo estás?')).toBeVisible();
  await expect(mensaje(page)).toHaveValue('');
});

test('mientras piensa se puede detener, y se puede reintentar', async ({ page }) => {
  let turn = 0;
  await page.route('**/chat/completions', async (route) => {
    turn += 1;
    // La primera vuelta no contesta nunca: es la que se detiene.
    if (turn > 1) await route.fulfill(respuesta('Ahora sí.'));
  });
  await mandar(page, 'Contame algo');
  await page.getByRole('button', { name: /detener/i }).click();
  await expect(page.getByRole('button', { name: /detener/i })).toBeHidden();
  await page.getByRole('button', { name: /reintentar/i }).click();
  await expect(charla(page).getByText('Ahora sí.')).toBeVisible();
  await expect(charla(page).getByText('Contame algo')).toHaveCount(1);
});

test('si el host falla, lo dice y deja reintentar', async ({ page }) => {
  await page.route('**/chat/completions', (route) => route.fulfill({ status: 500, body: 'Internal Server Error' }));
  await mandar(page, 'Hola');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /reintentar/i })).toBeVisible();
});

test('la conversación sigue ahí después de recargar', async ({ page }) => {
  let turn = 0;
  await page.route('**/chat/completions', (route) => route.fulfill(respuesta(`Respuesta ${++turn}`)));
  await mandar(page, 'Primer mensaje');
  await expect(charla(page).getByText('Respuesta 1')).toBeVisible();
  await mandar(page, 'Segundo mensaje');
  await expect(charla(page).getByText('Respuesta 2')).toBeVisible();
  await expect(charla(page).getByText('Primer mensaje')).toBeVisible();

  await page.reload();
  await page.getByText('Primer mensaje').first().click();
  await expect(charla(page).getByText('Respuesta 2')).toBeVisible();
});

test('«Nuevo chat» empieza vacío', async ({ page }) => {
  await page.route('**/chat/completions', (route) => route.fulfill(respuesta('Respuesta única')));
  await mandar(page, 'Mensaje de prueba');
  await expect(charla(page).getByText('Respuesta única')).toBeVisible();
  await page.getByRole('button', { name: 'Menú', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archivo', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Nuevo chat/ }).click();
  await expect(charla(page).getByText('Respuesta única')).toBeHidden();
});
