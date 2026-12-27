// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Conversation } from '@daimon/core';

import { ChatHistoryList, type ConversationTurn } from './ChatHistoryList';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const chat = (id: string, title: string): Conversation => ({
  id, title, createdAt: Date.now(), updatedAt: Date.now(), pinned: false, messages: [],
});

function renderList(conversationTurn: ConversationTurn | null) {
  render(
    <ChatHistoryList
      conversations={[chat('a', 'Activo'), chat('b', 'Otro')]}
      activeConversationId="a"
      conversationTurn={conversationTurn}
      collapsed={false}
      onSelect={() => undefined}
      onDelete={() => undefined}
      onTogglePin={() => undefined}
      onRename={() => undefined}
      onUpdateAppearance={() => undefined}
    />,
  );
}

describe('ChatHistoryList · el estado a la derecha', () => {
  it('la conversación que contesta lleva los anillos; las otras, sólo el título (la hora, en el tooltip)', () => {
    renderList({ id: 'a', state: 'working' });
    const activo = screen.getByText('Activo').closest('button') as HTMLElement;
    const otro = screen.getByText('Otro').closest('button') as HTMLElement;
    expect(activo.querySelector('[aria-label="Contestando"]')).not.toBeNull();
    expect(otro.textContent).toBe('Otro');
    expect(otro.getAttribute('title')).toBe('Otro · ahora');
  });

  it('las secciones se pliegan desde su encabezado', () => {
    renderList(null);
    fireEvent.click(screen.getByRole('button', { name: /Recientes/ }));
    expect(screen.queryByText('Otro')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Recientes/ }));
    expect(screen.getByText('Otro')).toBeTruthy();
  });

  it('si el último turno falló, un triángulo', () => {
    renderList({ id: 'a', state: 'failed' });
    expect(screen.getByLabelText('Falló')).toBeTruthy();
  });
});
