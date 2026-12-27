// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Conversation } from '@daimon/core';

import { ChatHistoryList } from './ChatHistoryList';
import type { ProjectConversation } from '../../app/projectsApi';

afterEach(cleanup);

const chat = (id: string, title: string, updatedAt: number): Conversation => ({
  id, title, createdAt: updatedAt, updatedAt, pinned: false, messages: [],
});

const projectChat = (id: string, title: string, updatedAt: number): ProjectConversation => ({
  id, title, project_id: 'p1', project_name: 'Corpus ES', answer_count: 1,
  created_at: new Date(updatedAt).toISOString(), updated_at: new Date(updatedAt).toISOString(),
});

describe('ChatHistoryList con chats de Proyectos', () => {
  it('mezcla por fecha los chats de proyecto con los del chat y abre el suyo', () => {
    const now = Date.now();
    const onSelect = vi.fn();
    render(
      <ChatHistoryList
        conversations={[chat('a', 'Chat viejo', now - 60_000), chat('b', 'Chat nuevo', now)]}
        activeConversationId={null}
        collapsed={false}
        onSelect={() => undefined}
        onDelete={() => undefined}
        onTogglePin={() => undefined}
        onRename={() => undefined}
        onUpdateAppearance={() => undefined}
        projectChats={{ chats: [projectChat('c1', '¿Quién encabezó el Terror?', now - 30_000)], activeId: null, onSelect, onDelete: () => undefined }}
      />,
    );
    const titles = screen.getAllByText(/Chat viejo|Chat nuevo|Terror/).map((node) => node.textContent);
    expect(titles).toEqual(['Chat nuevo', '¿Quién encabezó el Terror?', 'Chat viejo']);
    // El proyecto va como ícono a la derecha, con su nombre para lectores de pantalla y en el tooltip.
    expect(screen.getByLabelText('Proyecto Corpus ES')).toBeTruthy();
    fireEvent.click(screen.getByText('¿Quién encabezó el Terror?'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', project_id: 'p1' }));
  });
});
