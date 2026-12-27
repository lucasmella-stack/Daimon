// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({ suggestIdea: vi.fn() }));
vi.mock('../../app/observerApi', () => api);
vi.mock('../bubble/CrtMonitor', () => ({ CrtMonitor: ({ state }: { state: string }) => <div data-testid="monitor" data-state={state} /> }));
vi.mock('../bubble/DialogBubble', () => ({
  DialogBubble: ({ text, thinking, thinkingLabel }: { text: string | null; thinking: boolean; thinkingLabel?: string }) => (
    <div data-testid="bubble">{thinking ? `pensando: ${thinkingLabel ?? ''}` : text}</div>
  ),
}));

import { setHelpOpen } from '../../hooks/useHelpOpen';
import { dismissObserver, observe } from '../../hooks/useObserver';
import { DaimonObserver } from './DaimonObserver';

const idea = (suggestion: string | null) => ({ suggestion, source: 'local', model: 'qwen3-vl', memories: 0 });
const mount = () => render(<DaimonObserver corner="bottom-right" section="Editor" name="Marvin" />);

afterEach(() => {
  act(() => {
    dismissObserver();
    setHelpOpen(false);
  });
  vi.clearAllMocks();
  cleanup();
});

describe('DaimonObserver: el monitor que ofrece una idea', () => {
  it('sin nada que decir no aparece', () => {
    mount();
    expect(screen.queryByTestId('daimon-observer')).toBeNull();
  });

  // "Que aparezca con un globito de notificación y ofrezca ideas".
  it('una idea que salió sola espera con un globito; tocar el monitor la cuenta', async () => {
    api.suggestIdea.mockResolvedValue(idea('Ese error ya pasó el 27/9.'));
    mount();
    await act(async () => { await observe('error', 'Editor', 'Marvin'); });

    expect(screen.getByTestId('observer-dot')).toBeTruthy();
    expect(screen.queryByTestId('bubble')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Marvin tiene una idea' }));

    expect(screen.getByTestId('bubble').textContent).toBe('Ese error ya pasó el 27/9.');
    expect(screen.queryByTestId('observer-dot')).toBeNull();
  });

  it('Alt+I la pide a mano: piensa y abre la respuesta', async () => {
    let resolve!: (value: unknown) => void;
    api.suggestIdea.mockReturnValue(new Promise((r) => (resolve = r)));
    mount();

    fireEvent.keyDown(document, { key: 'i', altKey: true });
    // Mientras piensa lo dice: el local tarda unos segundos y un globo mudo parece roto.
    expect(screen.getByTestId('bubble').textContent).toBe('pensando: Mirando lo que estás haciendo…');
    expect(screen.getByTestId('monitor').getAttribute('data-state')).toBe('thinking');
    expect(api.suggestIdea.mock.calls[0]![0]).toMatchObject({ trigger: 'manual', section: 'Editor', name: 'Marvin' });

    await act(async () => { resolve(idea('Corré el test del lanzador.')); });
    expect(screen.getByTestId('bubble').textContent).toBe('Corré el test del lanzador.');
  });

  it('a mano y sin idea, lo dice en vez de desaparecer', async () => {
    api.suggestIdea.mockResolvedValue(idea(null));
    mount();
    await act(async () => { await observe('manual', 'Editor', 'Marvin'); });
    expect(screen.getByTestId('bubble').textContent).toContain('no se me ocurre nada útil');
  });

  it('la X y Esc lo cierran', async () => {
    api.suggestIdea.mockResolvedValue(idea('Una idea.'));
    mount();
    await act(async () => { await observe('manual', 'Editor', 'Marvin'); });
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la idea' }));
    expect(screen.queryByTestId('daimon-observer')).toBeNull();

    await act(async () => { await observe('manual', 'Editor', 'Marvin'); });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('daimon-observer')).toBeNull();
  });

  // Comparten rincón y monitor: dos Daimon a la vez sería un bug visible.
  it('con la ayuda abierta no se dibuja', async () => {
    api.suggestIdea.mockResolvedValue(idea('Una idea.'));
    mount();
    await act(async () => { await observe('error', 'Editor', 'Marvin'); });
    act(() => setHelpOpen(true));
    expect(screen.queryByTestId('daimon-observer')).toBeNull();
  });
});
