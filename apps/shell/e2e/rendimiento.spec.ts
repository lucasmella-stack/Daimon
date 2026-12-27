import { expect, test } from '@playwright/test';

import { entrar } from './entrar';

/**
 * Rendimiento con una historia grande. Se cuenta lo que siente quien usa la app: cuánto
 * tarda en abrir una conversación larga y si escribir sigue siendo fluido.
 */

const MESSAGES = 1000;
const LONG = 'Una respuesta larga de ejemplo con varias frases para que pese como una de verdad. '.repeat(8);

function conversation(id: string, messages: number) {
  return {
    id,
    title: `Conversación ${id}`,
    pinned: false,
    updatedAt: Date.now(),
    createdAt: Date.now(),
    messages: Array.from({ length: messages }, (_, i) =>
      i % 2 === 0 ? { role: 'user', content: `Pregunta ${i}` } : { role: 'assistant', content: `${LONG}\n\`\`\`python\nprint(${i})\n\`\`\`` },
    ),
  };
}

test('una conversación de 1000 mensajes abre rápido y se puede escribir', async ({ page }) => {
  test.setTimeout(120_000);
  await entrar(page);
  await page.evaluate(
    (stored) => localStorage.setItem('daimon.chat.conversations', JSON.stringify(stored)),
    [conversation('larga', MESSAGES), ...Array.from({ length: 50 }, (_, i) => conversation(`c${i}`, 4))],
  );
  await page.reload();
  const row = page.getByText('Conversación larga', { exact: true }).first();
  await row.waitFor({ timeout: 30_000 });

  const opening = Date.now();
  await row.click();
  await expect(page.getByText('Pregunta 998', { exact: true })).toBeVisible({ timeout: 30_000 });
  const openMs = Date.now() - opening;

  const longTasks = await page.evaluate(async () => {
    const input = document.querySelector('textarea') as HTMLTextAreaElement;
    input.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    const times: number[] = [];
    for (let i = 1; i <= 20; i++) {
      const start = performance.now();
      set.call(input, 'x'.repeat(i));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return { median: times[10], worst: times[19], nodes: document.querySelectorAll('*').length };
  });

  console.log(`RENDIMIENTO abrir=${openMs}ms tecla=${Math.round(longTasks.median!)}ms peor=${Math.round(longTasks.worst!)}ms nodos=${longTasks.nodes}`);
  expect(openMs).toBeLessThan(5000);
  expect(longTasks.median).toBeLessThan(100);
});
