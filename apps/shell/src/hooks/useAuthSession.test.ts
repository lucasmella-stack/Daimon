// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as auth from '../app/auth';
import { useAuthSession } from './useAuthSession';

vi.mock('../app/auth', async (original) => ({
  ...await original<typeof import('../app/auth')>(),
  getAuthConfig: vi.fn(() => ({ required: true, baseUrl: 'http://host', serverEnabled: true, githubEnabled: null })),
  fetchServerAuthConfig: vi.fn(), readStoredAuthSession: vi.fn(() => null),
  refreshServerUser: vi.fn(), clearAuthSession: vi.fn(), writeAuthSession: vi.fn(),
}));

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('recovers GitHub configuration when the host starts after the app', async () => {
  vi.mocked(auth.fetchServerAuthConfig).mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue({ ...auth.getAuthConfig(), githubEnabled: true });
  const { result, unmount } = renderHook(useAuthSession);
  await act(async () => {});
  expect(result.current.config.githubEnabled).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(result.current.config.githubEnabled).toBe(true);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('only reports GitHub disabled when the host explicitly says so', async () => {
  vi.mocked(auth.fetchServerAuthConfig).mockResolvedValue({ ...auth.getAuthConfig(), githubEnabled: false });
  const { result } = renderHook(useAuthSession);
  await act(async () => {});
  expect(result.current.config.githubEnabled).toBe(false);
});

it('keeps the stored session through an outage and retries validation', async () => {
  const session: auth.AuthSession = { mode: 'server', token: 'test-token', issuedAt: 1, user: { id: '1', email: 'test@example.com' } };
  vi.mocked(auth.readStoredAuthSession).mockReturnValue(session);
  vi.mocked(auth.fetchServerAuthConfig).mockResolvedValue({ ...auth.getAuthConfig(), githubEnabled: true });
  vi.mocked(auth.refreshServerUser).mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(session);
  const { result } = renderHook(useAuthSession);
  await act(async () => {});
  expect(auth.clearAuthSession).not.toHaveBeenCalled();
  expect(result.current.checking).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(result.current.session).toEqual(session);
  expect(result.current.checking).toBe(false);
  vi.mocked(auth.readStoredAuthSession).mockReturnValue(null);
});

it('removes a session rejected by the server', async () => {
  const session: auth.AuthSession = { mode: 'server', token: 'expired', issuedAt: 1, user: { id: '1', email: 'test@example.com' } };
  vi.mocked(auth.readStoredAuthSession).mockReturnValue(session);
  vi.mocked(auth.refreshServerUser).mockRejectedValue(new auth.AuthServerError('expired', 401));
  const { result } = renderHook(useAuthSession);
  await act(async () => {});
  expect(auth.clearAuthSession).toHaveBeenCalledOnce();
  expect(result.current.session).toBeNull();
  vi.mocked(auth.readStoredAuthSession).mockReturnValue(null);
});

it('continuar sin cuenta no le pone a nadie el nombre de otro', async () => {
  vi.mocked(auth.fetchServerAuthConfig).mockResolvedValue(auth.getAuthConfig());
  const { result } = renderHook(useAuthSession);
  await act(async () => result.current.continueLocal());
  expect(result.current.session?.user).toMatchObject({ name: 'Sin cuenta', email: 'sin-cuenta@daimon.local' });
  expect(JSON.stringify(result.current.session)).not.toMatch(/lucas/i);
});
