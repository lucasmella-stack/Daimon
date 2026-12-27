import { expect, type Page } from '@playwright/test';

/** El input del chat: lo último en aparecer cuando ya se entró. */
export const mensaje = (page: Page) => page.getByRole('textbox', { name: /mensaje/i });

/**
 * Los ajustes de cada prueba viven en memoria: el host los guarda en la carpeta de la persona, y
 * una prueba no puede cambiarle el nombre a su Daimon ni depender de lo que dejó la anterior.
 */
async function ajustesPropios(page: Page) {
  let settings: Record<string, unknown> = {};
  await page.route('**/v1/settings', async (route) => {
    if (route.request().method() !== 'GET') {
      const { settings: changes } = route.request().postDataJSON() as { settings: Record<string, unknown> };
      settings = { ...settings, ...changes };
    }
    await route.fulfill({ json: { settings, updated_at: null } });
  });
  return () => settings;
}

/** Entra como la app de verdad: sin cuenta y recorriendo la bienvenida, tenga los pasos que tenga. */
export async function entrar(page: Page, name?: string) {
  const ajustes = await ajustesPropios(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Continuar sin cuenta' }).click();
  const next = page.getByRole('button', { name: 'Siguiente', exact: true });
  const finish = page.getByRole('button', { name: 'Listo', exact: true });
  await expect(next).toBeVisible();
  if (name) await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill(name);
  for (let step = 0; step < 10 && !(await finish.isVisible()); step++) await next.click();
  await expect(finish).toBeVisible();
  await finish.click();
  // Se guardan un instante después: sin esperar, recargar enseguida mostraba la bienvenida otra vez.
  await expect.poll(() => ajustes().identityOnboarded).toBe(true);
  await expect(mensaje(page)).toBeVisible();
}

/** Una respuesta del modelo, en los pedazos que manda el host. */
export const respuesta = (...parts: string[]) => ({
  status: 200,
  headers: { 'Content-Type': 'text/event-stream' },
  body: [...parts.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}`), 'data: [DONE]', ''].join('\n\n'),
});
