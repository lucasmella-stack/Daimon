// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { ChatMessage } from '../../hooks/useChat';

const renders = vi.hoisted(() => ({ count: 0 }));

vi.mock('./MessageBubble', async (original) => {
  const actual = await original<typeof import('./MessageBubble')>();
  return {
    ...actual,
    MessageBubble: (props: Parameters<typeof actual.MessageBubble>[0]) => {
      renders.count += 1;
      return <actual.MessageBubble {...props} />;
    },
  };
});

import { MessageList as RealList } from './MessageList';

const MessageList = (props: Partial<Parameters<typeof RealList>[0]> & { history: ChatMessage[] }) => (
  <RealList streamingReply="" isThinking={false} chatError={null} voiceError={null} thinkingIndicator={null} onOpenArtifact={() => {}} {...props} />
);

afterEach(() => {
  cleanup();
  renders.count = 0;
});

const history: ChatMessage[] = [
  { role: 'user', content: 'hola' },
  { role: 'assistant', content: 'buenas' },
];

describe('MessageList: una conversación larga no se dibuja entera por cada tecla', () => {
  it('sin cambios en los mensajes, no los vuelve a dibujar aunque las funciones sean nuevas', () => {
    const { rerender } = render(<MessageList history={history} onRetry={() => {}} onEditMessage={() => {}} />);
    const first = renders.count;
    expect(first).toBe(2);

    rerender(<MessageList history={history} onRetry={() => {}} onEditMessage={() => {}} />);

    expect(renders.count).toBe(first);
  });

  it('mientras llega la respuesta, sólo se dibuja lo que está llegando', () => {
    const { rerender } = render(<MessageList history={history} streamingReply="uno" />);
    const first = renders.count;

    rerender(<MessageList history={history} streamingReply="uno dos" />);

    expect(renders.count).toBe(first + 1);
  });

  it('los botones usan siempre la función del último dibujo', () => {
    const vieja = vi.fn();
    const nueva = vi.fn();
    const { rerender } = render(<MessageList history={history} onRetry={vieja} />);
    rerender(<MessageList history={history} onRetry={nueva} />);

    fireEvent.click(screen.getByTitle('Reintentar esta respuesta'));

    expect(nueva).toHaveBeenCalledOnce();
    expect(vieja).not.toHaveBeenCalled();
  });

  it('Reintentar pasa a la última respuesta cuando llega una nueva', () => {
    const { rerender } = render(<MessageList history={history} onRetry={() => {}} />);
    rerender(<MessageList history={[...history, { role: 'user', content: 'otra' }, { role: 'assistant', content: 'dale' }]} onRetry={() => {}} />);

    expect(screen.getAllByTitle('Reintentar esta respuesta')).toHaveLength(1);
  });

  it('una pregunta que quedó sin respuesta se puede reintentar, y no la respuesta de antes', () => {
    const onRetry = vi.fn();
    const cut: ChatMessage[] = [...history, { role: 'user', content: 'detenida antes de contestar' }];
    const { rerender } = render(<MessageList history={cut} onRetry={onRetry} />);

    // En la respuesta anterior mandaba la pregunta nueva: decía una cosa y hacía otra.
    expect(screen.queryByTitle('Reintentar esta respuesta')).toBeNull();
    fireEvent.click(screen.getByTitle('Reintentar'));
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(<MessageList history={cut} isThinking onRetry={onRetry} />);
    expect(screen.queryByTitle('Reintentar')).toBeNull();
  });

  it('un error de la sesión se anuncia, no sólo se pinta', () => {
    render(<MessageList history={history} chatError="sin conexión" />);
    expect(screen.getByRole('alert').textContent).toContain('sin conexión');
  });
});
