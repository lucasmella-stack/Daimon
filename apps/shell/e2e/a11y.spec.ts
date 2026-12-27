import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { entrar } from './entrar';

/**
 * La revisión automática de accesibilidad de las pantallas principales. Frena lo
 * grave ("serious" y "critical") en tema claro y oscuro: lo menor queda para mirar a mano.
 */

async function serious(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) =>
      v.nodes.map((n) => {
        const d = (n.any[0]?.data ?? {}) as { fgColor?: string; bgColor?: string; contrastRatio?: number };
        return `${v.id} ${d.fgColor}/${d.bgColor} ${d.contrastRatio}: ${n.target.join(' ')}`;
      }),
    );
}

const THEMES = ['light', 'dark', 'auro', 'auro-dark', 'monokai', 'monokai-classic', 'monokai-machine', 'monokai-octagon', 'monokai-ristretto', 'monokai-spectrum', 'monokai-light'];

test('el chat no tiene problemas graves de accesibilidad en ningún tema', async ({ page }) => {
  test.setTimeout(120_000);
  await entrar(page);
  const found: Record<string, string[]> = {};
  for (const theme of THEMES) {
    await page.evaluate((id) => document.documentElement.setAttribute('data-theme', id), theme);
    // Los colores cambian con transición: medir antes da los del tema anterior.
    await page.waitForTimeout(600);
    const problems = await serious(page);
    if (problems.length > 0) found[theme] = problems;
  }
  expect(found).toEqual({});
});

test('Ajustes no tiene problemas graves de accesibilidad', async ({ page }) => {
  test.setTimeout(120_000);
  await entrar(page);
  await page.getByRole('button', { name: 'Lucas', exact: true }).click({ timeout: 8000 });
  await page.getByRole('menuitem', { name: /^(Configuraci|Ajustes)/ }).or(page.getByRole('button', { name: /^(Configuraci|Ajustes)/ })).first().click({ timeout: 8000 });
  const nav = page.getByRole('navigation', { name: 'Pasos de ajustes' });
  const found: Record<string, string[]> = {};
  for (const step of ['Tu compañero', 'Vos', 'Cómo te habla', 'Proactividad', 'La app']) {
    await nav.getByRole('button', { name: step }).click({ timeout: 8000 });
    await page.waitForTimeout(300);
    const problems = await serious(page);
    if (problems.length > 0) found[step] = problems;
  }
  expect(found).toEqual({});
});
