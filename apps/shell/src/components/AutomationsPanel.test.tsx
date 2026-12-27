// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { AutomationsPanel } from './AutomationsPanel';
import type { AutomationsApi } from '../hooks/useAutomations';

const OUTPUT = 'Criás alpacas.';

function fakeApi(): AutomationsApi {
  return {
    automations: [
      {
        id: 'a1',
        name: 'Alpacas',
        prompt: 'Decime algo de alpacas.',
        intervalMinutes: 60,
        enabled: true,
        createdAt: 0,
        lastRunAt: 0,
      },
    ],
    runs: [
      { id: 'r1', automationId: 'a1', automationName: 'Alpacas', at: 0, ok: true, output: OUTPUT },
    ],
    stats: { total: 1, successful: 1, failed: 0 },
    runningIds: [],
    create: vi.fn(),
    toggle: vi.fn(),
    remove: vi.fn(),
    runNow: vi.fn(async () => {}),
  };
}

afterEach(() => cleanup());

describe('AutomationsPanel: la salida de una automatización va marcada', () => {
  it('la salida de una automatización va marcada: el Observador no la lee', () => {
    const { container } = render(<AutomationsPanel api={fakeApi()} />);
    // El historial sólo se ve al abrirlo: lo abrimos para cubrir los dos lugares.
    fireEvent.click(screen.getByRole('button', { name: /Historial de ejecuciones/ }));

    const outputNodes = Array.from(container.querySelectorAll('*')).filter(
      (element) => element.children.length === 0 && element.textContent === OUTPUT,
    );
    expect(outputNodes.length).toBe(2);
    for (const node of outputNodes) {
      expect(node.closest('[data-private]')).not.toBeNull();
    }
  });
});
