import { useCallback, useEffect, useMemo, useState } from 'react';

import { changePassword as changeAccountPassword, updateProfile as updateAccountProfile, type ProfilePatch } from '../app/account';
import { messageOf } from '../app/errorText';
import {
  AuthServerError,
  clearAuthSession,
  createLocalAuthSession,
  fetchServerAuthConfig,
  getAuthConfig,
  login,
  pollGithubDevice,
  readStoredAuthSession,
  refreshServerUser,
  register,
  startGithubDevice,
  validateCredentials,
  writeAuthSession,
  type AuthConfig,
  type AuthSession,
  type GithubDeviceCode,
  type GithubDevicePollResult,
} from '../app/auth';

interface AuthInput {
  email: string;
  password: string;
  username?: string;
  name?: string;
}

export interface UseAuthSessionResult {
  config: AuthConfig;
  session: AuthSession | null;
  checking: boolean;
  error: string | null;
  signIn: (input: AuthInput) => Promise<void>;
  signUp: (input: AuthInput) => Promise<void>;
  startGithubSignIn: () => Promise<GithubDeviceCode>;
  pollGithubSignIn: (deviceCode: string) => Promise<GithubDevicePollResult>;
  continueLocal: () => void;
  signOut: () => void;
  clearError: () => void;
  /** Ajustes → Cuenta: guarda y deja la sesión con el usuario nuevo. */
  updateProfile: (patch: ProfilePatch) => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
}

export function useAuthSession(): UseAuthSessionResult {
  const initialConfig = useMemo(getAuthConfig, []);
  const [config, setConfig] = useState<AuthConfig>(initialConfig);
  const [session, setSession] = useState<AuthSession | null>(() => readStoredAuthSession());
  const [checking, setChecking] = useState(() => {
    const stored = readStoredAuthSession();
    return Boolean(stored && stored.mode === 'server' && initialConfig.serverEnabled);
  });
  const [error, setError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialConfig.serverEnabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const probe = async () => {
      try {
        const next = await fetchServerAuthConfig(initialConfig);
        if (!cancelled) { setConfig(next); setConnectionError(null); }
      } catch {
        if (!cancelled) {
          setConnectionError('No se pudo conectar con Daimon. Reintentando…');
          timer = setTimeout(() => { void probe(); }, 5000);
        }
      }
    };
    void probe();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [initialConfig]);

  const persist = useCallback((next: AuthSession) => {
    writeAuthSession(next);
    setSession(next);
    setError(null);
  }, []);

  const sessionToken = session?.token ?? null;
  const sessionMode = session?.mode ?? null;

  useEffect(() => {
    if (!sessionToken || sessionMode !== 'server' || !config.serverEnabled) {
      setChecking(false);
      return;
    }

    const stored = readStoredAuthSession();
    if (!stored || stored.mode !== 'server') {
      setChecking(false);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    setChecking(true);
    const refresh = async () => {
      try {
        const fresh = await refreshServerUser(stored);
        if (!cancelled) { persist(fresh); setChecking(false); }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof AuthServerError && (err.status === 401 || err.status === 403)) {
          clearAuthSession();
          setSession(null);
          setChecking(false);
        } else {
          setError('No se pudo verificar la sesión. Reintentando conexión con Daimon…');
          timer = setTimeout(() => { void refresh(); }, 5000);
        }
      }
    };
    void refresh();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [config.serverEnabled, persist, sessionMode, sessionToken]);

  const submit = useCallback(
    async (input: AuthInput, mode: 'login' | 'register') => {
      const validation = validateCredentials(input, mode);
      if (validation) {
        setError(validation);
        return;
      }

      try {
        setError(null);
        const next = mode === 'login' ? await login(input) : await register(input);
        persist(next);
      } catch (err) {
        setError(messageOf(err, 'No se pudo iniciar sesión.'));
      }
    },
    [persist],
  );

  const signOut = useCallback(() => {
    clearAuthSession();
    setSession(null);
  }, []);

  const startGithubSignIn = useCallback(async () => {
    try {
      setError(null);
      return await startGithubDevice();
    } catch (err) {
      const message = messageOf(err, 'No se pudo iniciar GitHub.');
      setError(message);
      throw err;
    }
  }, []);

  const pollGithubSignIn = useCallback(async (deviceCode: string) => {
    try {
      const result = await pollGithubDevice(deviceCode);
      if (result.status === 'complete') persist(result.session);
      return result;
    } catch (err) {
      const message = messageOf(err, 'No se pudo completar GitHub.');
      setError(message);
      throw err;
    }
  }, [persist]);

  // Memoizada a propósito: sin esto es una función nueva en cada render, y
  // cualquier efecto que la liste como dependencia se reinicia sin parar. Le
  // costó al login de GitHub no poder preguntar nunca si ya habías autorizado.
  const clearError = useCallback(() => setError(null), []);

  // Los errores vuelven a Ajustes (se muestran ahí), no al error del login.
  const updateProfile = useCallback(async (patch: ProfilePatch) => {
    const current = readStoredAuthSession();
    if (!current) throw new Error('No hay una sesión abierta.');
    persist(await updateAccountProfile(current, patch));
  }, [persist]);

  const changePassword = useCallback(async (current: string, next: string) => {
    const stored = readStoredAuthSession();
    if (!stored) throw new Error('No hay una sesión abierta.');
    await changeAccountPassword(stored, current, next);
  }, []);

  return {
    config,
    session,
    checking,
    error: error ?? connectionError,
    signIn: (input) => submit(input, 'login'),
    signUp: (input) => submit(input, 'register'),
    startGithubSignIn,
    pollGithubSignIn,
    continueLocal: () => persist(createLocalAuthSession({ email: 'sin-cuenta@daimon.local', name: 'Sin cuenta' })),
    signOut,
    clearError,
    updateProfile,
    changePassword,
  };
}
