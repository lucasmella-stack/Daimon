import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AUTH_STORAGE_KEY,
  LOCAL_AUTH_USERS_KEY,
  authHeaders,
  clearAuthSession,
  createLocalAuthSession,
  getAuthConfig,
  login,
  normalizeEmail,
  readStoredAuthSession,
  register,
  validateCredentials,
  writeAuthSession,
} from './auth';

describe('auth helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubStorage(entries: Record<string, string> = {}) {
    const store = new Map<string, string>(Object.entries(entries));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    return store;
  }

  it('normalizes emails before storing a local session', () => {
    const session = createLocalAuthSession({ email: ' Lucas@DAIMON.Local ', name: 'Lucas' });
    expect(session.mode).toBe('local');
    expect(session.user.email).toBe('lucas@daimon.local');
    expect(session.user.name).toBe('Lucas');
    expect(session.token).toMatch(/^local\./);
  });

  it('validates login credentials', () => {
    expect(validateCredentials({ email: 'x', password: '12345678' })).toContain('usuario');
    expect(validateCredentials({ email: 'a@b.com', password: '123' })).toContain('8');
    expect(validateCredentials({ email: 'lucas', password: '12345678' })).toBeNull();
    expect(validateCredentials(
      { email: 'a@b.com', username: 'lucas', password: '12345678' },
      'register',
    )).toBeNull();
  });

  it('reads, writes and clears persisted sessions', () => {
    const store = stubStorage();
    const session = createLocalAuthSession({ email: 'a@b.com' });

    writeAuthSession(session);
    expect(store.has(AUTH_STORAGE_KEY)).toBe(true);
    expect(readStoredAuthSession()).toEqual(session);

    clearAuthSession();
    expect(readStoredAuthSession()).toBeNull();
  });

  it('builds a bearer header only when a token exists', () => {
    expect(authHeaders(null)).toEqual({});
    expect(authHeaders({
      token: 'abc',
      issuedAt: 1,
      mode: 'server',
      user: { id: 'u1', email: normalizeEmail('USER@HOST.COM') },
    })).toEqual({ Authorization: 'Bearer abc' });
  });

  it('registers and logs into a local account when no auth server is configured', async () => {
    const store = stubStorage();
    vi.stubGlobal('crypto', undefined);

    const registered = await register({
      email: ' Lucas@Daimon.Local ',
      password: 'secret123',
      name: 'Lucas',
    });

    expect(registered.mode).toBe('local');
    expect(registered.user).toMatchObject({
      id: 'local:lucas@daimon.local',
      email: 'lucas@daimon.local',
      name: 'Lucas',
    });
    expect(store.has(LOCAL_AUTH_USERS_KEY)).toBe(true);
    expect(store.get(LOCAL_AUTH_USERS_KEY)).not.toContain('secret123');

    const loggedIn = await login({ email: 'lucas@daimon.local', password: 'secret123' });
    expect(loggedIn.user).toEqual(registered.user);
    expect(loggedIn.token).toMatch(/^local\./);
  });

  it('rejects unknown local accounts and wrong local passwords', async () => {
    stubStorage();
    vi.stubGlobal('crypto', undefined);

    await expect(login({ email: 'missing@daimon.local', password: 'secret123' })).rejects.toThrow(
      'No existe',
    );

    await register({ email: 'a@b.com', password: 'secret123' });
    await expect(login({ email: 'a@b.com', password: 'wrong123' })).rejects.toThrow(
      'incorrectos',
    );
  });

  it('uses the configured tailnet host for server authentication', () => {
    stubStorage({ daimon_backend_host: JSON.stringify('http://lucas.tailnet.ts.net') });
    expect(getAuthConfig()).toMatchObject({
      baseUrl: 'http://lucas.tailnet.ts.net:8180',
      serverEnabled: true,
    });
  });

  it('posts password registration and login to the configured server', async () => {
    stubStorage({ daimon_backend_host: JSON.stringify('http://lucas.tailnet.ts.net') });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        token: 'registered-token',
        user: { id: 'account:1', email: 'lucas@example.com', username: 'lucas' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        token: 'login-token',
        user: { id: 'account:1', email: 'lucas@example.com', username: 'lucas' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const registered = await register({
      email: 'Lucas@Example.com',
      username: 'Lucas',
      password: 'safe-password',
      name: 'Lucas Mella',
    });
    const loggedIn = await login({ email: 'LUCAS', password: 'safe-password' });

    expect(registered.user.username).toBe('lucas');
    expect(loggedIn.token).toBe('login-token');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://lucas.tailnet.ts.net:8180/api/auth/register',
      expect.objectContaining({ method: 'POST' }),
    );
    const registrationOptions = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const registrationBody = JSON.parse(registrationOptions.body as string);
    expect(registrationBody).toMatchObject({
      email: 'lucas@example.com',
      username: 'lucas',
      password: 'safe-password',
    });
    const loginOptions = fetchMock.mock.calls[1]?.[1] as RequestInit;
    const loginBody = JSON.parse(loginOptions.body as string);
    expect(loginBody).toEqual({ identifier: 'lucas', password: 'safe-password' });
  });
});
