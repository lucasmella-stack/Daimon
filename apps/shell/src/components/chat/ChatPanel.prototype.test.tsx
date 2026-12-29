// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { ChatPanel } from './ChatPanel';
import { CANVAS_STATE_MESSAGE } from './artifacts';

/**
 * Con el modelo de la PC una página tarda minutos, y «Ver prototipo» aparece con la primera línea de código.
 * Al abrirlo antes de tiempo decía que la respuesta había quedado cortada y que la pidieras de nuevo.
 */

vi.mock('./ChatComposer', () => ({ ChatComposer: () => null }));
vi.mock('../../hooks/useProviderConnections', () => ({ useProviderConnections: () => [] }));

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollTo = vi.fn() as never;
});
afterEach(cleanup);

const HALF = 'Acá va.\n```html\n<!DOCTYPE html>\n<html><head><title>Cafetería</title><style>body { margin: 0;';
const WHOLE = `${HALF} }</style></head><body><h1>Cafetería</h1></body></html>\n\`\`\``;

const props = {
  history: [], streamingReply: '', model: '', models: [], onSelectModel: vi.fn(), modelMode: 'local' as const,
  onSelectModelMode: vi.fn(), remoteReady: false, cloudStatusText: '', onManageModels: vi.fn(), isThinking: false,
  onSend: vi.fn(), onStop: vi.fn(), onRetry: vi.fn(), chatError: null, transcript: '', mode: 'chat' as const,
};
const panel = (more: object) => <ChatPanel {...(props as unknown as React.ComponentProps<typeof ChatPanel>)} {...more} />;

/** El marco avisa que no tiene nada para mostrar, como hace el prototipo a medio escribir. */
function comesOutEmpty() {
  const source = (screen.getByTitle('Cafetería') as HTMLIFrameElement).contentWindow;
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: CANVAS_STATE_MESSAGE, empty: true }, source }));
  });
}

it('abierto mientras se escribe, lo dice; al terminar aparece la página', () => {
  const view = render(panel({ streamingReply: HALF, isThinking: true }));
  fireEvent.click(screen.getByText('Ver prototipo'));
  comesOutEmpty();
  expect(screen.getByText('Todavía lo está escribiendo.')).toBeTruthy();
  expect(screen.queryByText(/quedó cortada/)).toBeNull();

  // Sigue llegando texto: lo abierto sigue siendo parte de lo que se escribe.
  view.rerender(panel({ streamingReply: `${HALF} padding: 0;`, isThinking: true }));
  expect(screen.getByText('Todavía lo está escribiendo.')).toBeTruthy();

  view.rerender(panel({ history: [{ role: 'assistant', content: WHOLE }] }));
  expect(screen.queryByText('Todavía lo está escribiendo.')).toBeNull();
  expect((screen.getByTitle('Cafetería') as HTMLIFrameElement).getAttribute('srcdoc')).toContain('<h1>Cafetería</h1>');
});

it('uno que de verdad quedó cortado lo sigue diciendo, aunque Daimon esté escribiendo otra cosa', () => {
  render(panel({ history: [{ role: 'assistant', content: HALF }], streamingReply: 'Otra cosa.', isThinking: true }));
  comesOutEmpty();
  expect(screen.getByText(/quedó cortada/)).toBeTruthy();
});
