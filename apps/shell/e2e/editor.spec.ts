import { test, expect, type Page } from '@playwright/test';

import { entrar } from './entrar';

/**
 * E2E del editor: árbol de archivos, abrir, guardar y errores.
 *
 * El árbol vive en el panel Carpeta, a la derecha, y el archivo elegido se edita
 * en el panel Editor.
 *
 * Reescrito el 25/9/2026 por /optimus: la versión anterior no llegaba nunca al
 * editor — se quedaba en la pantalla de login, buscaba testids de un onboarding
 * que ya no existe — y el test de guardar pasaba en vacío (`if (isVisible)`
 * sobre testids inexistentes). Estos tests fallan si la app no hace lo que dicen.
 */

async function mockTree(page: Page, files: object[]) {
  await page.route('**/v1/editor/files', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(files) }),
  );
}

/** Va al editor y abre el panel Carpeta. */
async function openFilesView(page: Page) {
  await page.goto('/?view=editor');
  await page.getByRole('button', { name: 'Carpeta', exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await entrar(page);
});

test('el árbol de archivos aparece en el panel Carpeta', async ({ page }) => {
  await mockTree(page, [
    { name: 'src', path: 'src', isDir: true, children: [{ name: 'index.ts', path: 'src/index.ts', isDir: false }] },
    { name: 'package.json', path: 'package.json', isDir: false },
  ]);
  await openFilesView(page);

  await expect(page.getByText('src', { exact: true })).toBeVisible();
  await expect(page.getByText('package.json', { exact: true })).toBeVisible();
});

test('elegir un archivo lo abre en el panel Editor', async ({ page }) => {
  await mockTree(page, [{ name: 'test.ts', path: 'test.ts', isDir: false }]);
  await page.route('**/v1/editor/read?path=test.ts', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: 'const x = 42;' }) }),
  );
  await openFilesView(page);
  await page.getByText('test.ts', { exact: true }).click();

  await expect(page.getByRole('tabpanel', { name: 'Editor' })).toBeVisible();
  await expect(page.getByText('const x = 42;')).toBeVisible();
});

test('editar y guardar manda el contenido nuevo al host', async ({ page }) => {
  let saved: string | null = null;
  await mockTree(page, [{ name: 'test.ts', path: 'test.ts', isDir: false }]);
  await page.route('**/v1/editor/read?path=test.ts', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: 'original' }) }),
  );
  await page.route('**/v1/editor/write', async (route) => {
    saved = (route.request().postDataJSON() as { content: string }).content;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) });
  });
  await openFilesView(page);
  await page.getByText('test.ts', { exact: true }).click();

  const editorPane = page.getByRole('tabpanel', { name: 'Editor' });
  await editorPane.getByText('original').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' editado');
  await editorPane.getByRole('button', { name: 'Guardar' }).click();

  await expect.poll(() => saved).toBe('original editado');
});

test('un error al leer el archivo se muestra, no se traga', async ({ page }) => {
  await mockTree(page, [{ name: 'missing.ts', path: 'missing.ts', isDir: false }]);
  await page.route('**/v1/editor/read?path=missing.ts', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'File not found' }) }),
  );
  await openFilesView(page);
  await page.getByText('missing.ts', { exact: true }).click();

  await expect(page.getByRole('tabpanel', { name: 'Editor' }).getByRole('alert')).toBeVisible();
});
