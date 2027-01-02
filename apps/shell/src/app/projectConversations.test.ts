// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { logger } from './logger';
import { __resetNotifyForTests, useNotices } from './notify';
import {
  openProjectChat,
  refreshProjectConversations,
  removeProjectConversation,
  resetProjectConversationsForTests,
  setOpenProjectChat,
  useProjectConversations,
} from './projectConversations';
import { deleteProjectConversation, listProjectConversations, type ProjectConversation } from './projectsApi';

vi.mock('./projectsApi', () => ({ deleteProjectConversation: vi.fn(), listProjectConversations: vi.fn() }));

const chat = { id: 'c1', project_id: 'p1' } as ProjectConversation;

beforeEach(() => {
  resetProjectConversationsForTests();
  __resetNotifyForTests();
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('si el host no pudo borrar el chat, vuelve a la lista y lo dice', async () => {
  vi.mocked(listProjectConversations).mockResolvedValueOnce({ conversations: [chat] });
  const list = renderHook(() => useProjectConversations());
  const notices = renderHook(() => useNotices());
  await waitFor(() => expect(list.result.current.conversations).toHaveLength(1));
  vi.mocked(deleteProjectConversation).mockRejectedValue(new Error('el host no respondió'));
  vi.mocked(listProjectConversations).mockRejectedValue(new Error('el host no respondió'));

  await act(async () => removeProjectConversation('p1', 'c1'));

  expect(list.result.current.conversations).toEqual([chat]);
  expect(notices.result.current).toMatchObject([{ tone: 'error', message: expect.stringContaining('el host no respondió') }]);
});

it('si el chat que no se pudo borrar era el abierto, sigue abierto; y no aparece dos veces', async () => {
  vi.mocked(listProjectConversations).mockResolvedValue({ conversations: [chat] });
  const list = renderHook(() => useProjectConversations());
  await waitFor(() => expect(list.result.current.conversations).toHaveLength(1));
  act(() => setOpenProjectChat({ projectId: 'p1', conversationId: 'c1' }));
  let fail = (_: Error) => {};
  vi.mocked(deleteProjectConversation).mockReturnValue(new Promise((_, reject) => (fail = reject)));

  await act(async () => {
    const removing = removeProjectConversation('p1', 'c1');
    // Mientras tanto llega la lista del host, que todavía lo tiene.
    await refreshProjectConversations();
    fail(new Error('No se pudo eliminar el chat (HTTP 500)'));
    await removing;
  });

  expect(list.result.current.conversations).toEqual([chat]);
  expect(list.result.current.target).toMatchObject({ projectId: 'p1', conversationId: 'c1' });
});

it('si mientras tanto abrió otro chat, el que no se pudo borrar no lo saca de ahí', async () => {
  vi.mocked(listProjectConversations).mockResolvedValue({ conversations: [chat] });
  const list = renderHook(() => useProjectConversations());
  await waitFor(() => expect(list.result.current.conversations).toHaveLength(1));
  act(() => setOpenProjectChat({ projectId: 'p1', conversationId: 'c1' }));
  let fail = (_: Error) => {};
  vi.mocked(deleteProjectConversation).mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await act(async () => {
    const removing = removeProjectConversation('p1', 'c1');
    openProjectChat('p1', 'c2');
    fail(new Error('sin conexión'));
    await removing;
  });
  expect(list.result.current.target).toMatchObject({ conversationId: 'c2' });
});

it('borrado bien, no avisa nada', async () => {
  vi.mocked(deleteProjectConversation).mockResolvedValue(undefined as never);
  vi.mocked(listProjectConversations).mockResolvedValue({ conversations: [] });
  const notices = renderHook(() => useNotices());
  await act(async () => removeProjectConversation('p1', 'c1'));
  expect(notices.result.current).toEqual([]);
});

it('si no se pudo leer la lista, la deja como estaba y queda en el registro', async () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const cause = new Error('el host no respondió');
  vi.mocked(listProjectConversations).mockRejectedValue(cause);
  await refreshProjectConversations();
  expect(warn).toHaveBeenCalledWith(expect.any(String), cause);
});
