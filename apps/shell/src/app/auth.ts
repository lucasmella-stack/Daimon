
import { loadFromStorage, saveToStorage } from './storage';
import { getBackendHost } from './remote';
import { LOCAL_HOST_BASE_URL, PORTS } from '../voice/endpoints';

export interface AuthUser {
  id: string;
  email: string;
  username?: string;
  name?: string;
}

export interface AuthSession {
  user: AuthUser;
  token: string;
  issuedAt: number;
  mode: 'local' | 'server';
}

export interface AuthConfig {
  required: boolean;
  baseUrl: string;
  serverEnabled: boolean;
  githubEnabled: boolean | null;
}

export interface AuthCredentials {
  email: string;
  password: string;
  username?: string;
  name?: string;
}

interface ServerAuthPayload {
  token?: string;
  access_token?: string;
  user?: Partial<AuthUser>;
}

export interface GithubDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type GithubDevicePollResult =
  | { status: 'pending'; retryAfter: number }
  | { status: 'complete'; session: AuthSession };

export const AUTH_STORAGE_KEY = 'daimon_auth_session';
export const LOCAL_AUTH_USERS_KEY = 'daimon_local_auth_users';

export interface LocalAuthAccount {
  id: string;
  email: string;
  username?: string;
  name?: string;
  passwordHash: string;
  salt: string;
  createdAt: number;
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function normalizeBaseUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
}

export function getAuthConfig(): AuthConfig {
  const configuredUrl = normalizeBaseUrl(import.meta.env.VITE_DAIMON_AUTH_URL);
  const backendHost = getBackendHost();
  // El auth vive en host-rs, el MISMO backend que usa el resto de la app: una
  // sola resolución de URL (VITE_HOST_URL, host remoto, origen de la PWA).
  // Antes esto hardcodeaba :8080 por su cuenta y la app de escritorio le pegaba
  // a un puerto donde no hay nada — host-rs escucha en 8180 en el perfil
  // workbench — así que register, login y GitHub morían con "Load failed"
  // aunque el backend estuviera perfecto.
  // Tres casos, en orden: URL explícita; host remoto configurado (tailnet, en
  // el puerto estándar del deploy); app nativa hablando con el backend local.
  const baseUrl = configuredUrl || (backendHost ? `${backendHost}:${PORTS.host}` : nativeAuthBaseUrl());
  return {
    required: parseBoolean(import.meta.env.VITE_DAIMON_AUTH_REQUIRED, true),
    baseUrl,
    serverEnabled: baseUrl.length > 0,
    githubEnabled: null,
  };
}

/** La app de escritorio (Tauri) habla con el MISMO backend que el resto de
 *  la app: `LOCAL_HOST_BASE_URL` ya resuelve VITE_HOST_URL y el perfil. Antes
 *  esto devolvía `http://localhost:8080` hardcodeado, y en el perfil workbench
 *  host-rs escucha en 8180: el escritorio moría con "Load failed". */
function nativeAuthBaseUrl(): string {
  const runtime = typeof window === 'undefined'
    ? undefined
    : window as Window & { __TAURI_INTERNALS__?: unknown };
  return runtime?.__TAURI_INTERNALS__ ? normalizeBaseUrl(LOCAL_HOST_BASE_URL) : '';
}

export function readStoredAuthSession(): AuthSession | null {
  const parsed = loadFromStorage<Partial<AuthSession> | null>(AUTH_STORAGE_KEY, null);
  if (!parsed?.token || !parsed.user?.email || !parsed.issuedAt) return null;
  return {
    token: parsed.token,
    issuedAt: parsed.issuedAt,
    mode: parsed.mode === 'server' ? 'server' : 'local',
    user: {
      id: parsed.user.id || parsed.user.email,
      email: parsed.user.email,
      username: parsed.user.username,
      name: parsed.user.name,
    },
  };
}

export function writeAuthSession(session: AuthSession): void {
  saveToStorage(AUTH_STORAGE_KEY, session);
}

export function clearAuthSession(): void {
  localStorage.removeItem(AUTH_STORAGE_KEY);
}

export function authHeaders(session = readStoredAuthSession()): Record<string, string> {
  return session?.token ? { Authorization: `Bearer ${session.token}` } : {};
}

function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function makeLocalToken(email: string, issuedAt: number): string {
  return `local.${base64Utf8(`${email}:${issuedAt}`)}`;
}

function makeLocalId(email: string): string {
  return `local:${email}`;
}

function randomSalt(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}.${Math.random().toString(36).slice(2)}`;
}

async function hashLocalPassword(email: string, password: string, salt: string): Promise<string> {
  const payload = `${salt}:${normalizeEmail(email)}:${password}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
    const bytes = new Uint8Array(digest);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return `sha256.${btoa(binary)}`;
  }
  return `fallback.${base64Utf8(payload)}`;
}

export function readLocalAuthAccounts(): Record<string, LocalAuthAccount> {
  const parsed = loadFromStorage<Record<string, Partial<LocalAuthAccount>> | null>(
    LOCAL_AUTH_USERS_KEY,
    null,
  );
  if (!parsed || typeof parsed !== 'object') return {};
  const accounts: Record<string, LocalAuthAccount> = {};
  for (const account of Object.values(parsed)) {
    if (!account.email || !account.passwordHash || !account.salt || !account.createdAt) continue;
    const normalized = normalizeEmail(account.email);
    accounts[normalized] = {
      id: account.id || makeLocalId(normalized),
      email: normalized,
      username: account.username?.trim().toLowerCase(),
      name: account.name,
      passwordHash: account.passwordHash,
      salt: account.salt,
      createdAt: account.createdAt,
    };
  }
  return accounts;
}

function writeLocalAuthAccounts(accounts: Record<string, LocalAuthAccount>): void {
  saveToStorage(LOCAL_AUTH_USERS_KEY, accounts);
}

function sessionFromLocalAccount(account: LocalAuthAccount): AuthSession {
  const issuedAt = Date.now();
  return {
    user: {
      id: account.id,
      email: account.email,
      username: account.username,
      name: account.name || account.email.split('@')[0] || 'Local',
    },
    token: makeLocalToken(account.email, issuedAt),
    issuedAt,
    mode: 'local',
  };
}

export function createLocalAuthSession(credentials: Omit<AuthCredentials, 'password'>): AuthSession {
  const email = normalizeEmail(credentials.email);
  const issuedAt = Date.now();
  return {
    user: {
      id: makeLocalId(email),
      email,
      username: credentials.username?.trim().toLowerCase(),
      name: credentials.name?.trim() || email.split('@')[0] || 'Local',
    },
    token: makeLocalToken(email, issuedAt),
    issuedAt,
    mode: 'local',
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validateCredentials(
  credentials: AuthCredentials,
  mode: 'login' | 'register' = 'login',
): string | null {
  const identifier = credentials.email.trim();
  if (mode === 'register' || identifier.includes('@')) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(identifier))) {
      return 'Ingresá un email válido.';
    }
  } else if (!/^[a-zA-Z0-9._-]{3,32}$/.test(identifier)) {
    return 'Ingresá tu email o un usuario válido.';
  }
  if (mode === 'register' && !/^[a-zA-Z0-9._-]{3,32}$/.test(credentials.username?.trim() ?? '')) {
    return 'El usuario debe tener entre 3 y 32 caracteres.';
  }
  if (credentials.password.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
  return null;
}

function normalizeServerSession(payload: ServerAuthPayload, email: string): AuthSession {
  const token = payload.token ?? payload.access_token;
  if (!token) throw new Error('El servidor no devolvió token.');

  return {
    token,
    issuedAt: Date.now(),
    mode: 'server',
    user: {
      id: payload.user?.id || payload.user?.email || email,
      email: payload.user?.email || email,
      username: payload.user?.username,
      name: payload.user?.name,
    },
  };
}

async function postAuth(path: '/api/auth/login' | '/api/auth/register', credentials: AuthCredentials) {
  const config = getAuthConfig();
  if (!config.serverEnabled) {
    return path === '/api/auth/register'
      ? registerLocalAccount(credentials)
      : loginLocalAccount(credentials);
  }
  const registering = path === '/api/auth/register';
  const email = normalizeEmail(credentials.email);
  const response = await fetch(`${config.baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(registering
      ? {
          email,
          username: credentials.username?.trim().toLowerCase(),
          password: credentials.password,
          name: credentials.name?.trim() || undefined,
        }
      : {
          identifier: credentials.email.trim().toLowerCase(),
          password: credentials.password,
        }),
  });
  if (!response.ok) throw new AuthServerError(await readResponseError(response), response.status);
  return normalizeServerSession(await response.json(), registering ? email : credentials.email.trim());
}

/**
 * Un error que el servidor CONTESTÓ, con su status.
 *
 * La distinción importa en el device-flow de GitHub: si el host respondió, el
 * motivo no va a cambiar por reintentar (email sin verificar, autorización
 * cancelada, código vencido). Si en cambio `fetch` se rechaza sin respuesta,
 * es la red, y ahí sí conviene reintentar. Sin este tipo las dos cosas llegan
 * al `catch` como un Error pelado, indistinguibles.
 */
export class AuthServerError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AuthServerError';
    this.status = status;
  }
}

export async function readResponseError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { detail?: unknown };
    if (typeof body.detail === 'string') return body.detail;
    return `La cuenta contestó con un error (${response.status}).`;
  } catch {
    // A text response is still useful below.
  }
  const text = await response.text();
  return text || `La cuenta contestó con un error (${response.status}).`;
}

function validGithubDeviceCode(payload: unknown): payload is GithubDeviceCode {
  if (!payload || typeof payload !== 'object') return false;
  const value = payload as Record<string, unknown>;
  return typeof value.deviceCode === 'string'
    && typeof value.userCode === 'string'
    && typeof value.verificationUri === 'string'
    && typeof value.expiresIn === 'number'
    && typeof value.interval === 'number';
}

export async function fetchServerAuthConfig(config = getAuthConfig()): Promise<AuthConfig> {
  if (!config.serverEnabled) return config;
  const response = await fetch(`${config.baseUrl}/api/auth/config`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new AuthServerError(await readResponseError(response), response.status);
  const payload = await response.json() as { githubEnabled?: unknown };
  if (typeof payload.githubEnabled !== 'boolean') throw new Error('Respuesta de configuración inválida.');
  return { ...config, githubEnabled: payload.githubEnabled };
}

export async function startGithubDevice(): Promise<GithubDeviceCode> {
  const config = getAuthConfig();
  if (!config.serverEnabled) throw new Error('Configurá el host de Daimon antes de entrar con GitHub.');

  const response = await fetch(`${config.baseUrl}/api/auth/github/device`, {
    method: 'POST',
  });
  if (!response.ok) throw new AuthServerError(await readResponseError(response), response.status);
  const payload = await response.json();
  if (!validGithubDeviceCode(payload)) throw new Error('El servidor devolvió un código de GitHub inválido.');
  return payload;
}

export async function pollGithubDevice(deviceCode: string): Promise<GithubDevicePollResult> {
  const config = getAuthConfig();
  if (!config.serverEnabled) throw new Error('Configurá el host de Daimon antes de entrar con GitHub.');
  const response = await fetch(`${config.baseUrl}/api/auth/github/device/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_code: deviceCode }),
  });
  if (response.status === 202) {
    const payload = await response.json() as { retryAfter?: unknown };
    return { status: 'pending', retryAfter: typeof payload.retryAfter === 'number' ? payload.retryAfter : 5 };
  }
  if (!response.ok) throw new AuthServerError(await readResponseError(response), response.status);
  return { status: 'complete', session: normalizeServerSession(await response.json(), '') };
}

export function login(credentials: AuthCredentials): Promise<AuthSession> {
  return postAuth('/api/auth/login', credentials);
}

export function register(credentials: AuthCredentials): Promise<AuthSession> {
  return postAuth('/api/auth/register', credentials);
}

async function registerLocalAccount(credentials: AuthCredentials): Promise<AuthSession> {
  const email = normalizeEmail(credentials.email);
  const accounts = readLocalAuthAccounts();
  if (accounts[email]) throw new Error('Ya existe una cuenta local con ese email.');
  const username = credentials.username?.trim().toLowerCase() || email.split('@')[0];
  if (Object.values(accounts).some((account) => account.username === username)) {
    throw new Error('Ese nombre de usuario ya está en uso.');
  }

  const salt = randomSalt();
  const account: LocalAuthAccount = {
    id: makeLocalId(email),
    email,
    username,
    name: credentials.name?.trim() || email.split('@')[0] || 'Local',
    passwordHash: await hashLocalPassword(email, credentials.password, salt),
    salt,
    createdAt: Date.now(),
  };
  writeLocalAuthAccounts({ ...accounts, [email]: account });
  return sessionFromLocalAccount(account);
}

async function loginLocalAccount(credentials: AuthCredentials): Promise<AuthSession> {
  const identifier = credentials.email.trim().toLowerCase();
  const accounts = readLocalAuthAccounts();
  const account = identifier.includes('@')
    ? accounts[normalizeEmail(identifier)]
    : Object.values(accounts).find((candidate) => candidate.username === identifier);
  if (!account) throw new Error('No existe una cuenta local con ese email o usuario. Creala primero.');

  const passwordHash = await hashLocalPassword(account.email, credentials.password, account.salt);
  if (passwordHash !== account.passwordHash) {
    throw new Error('Email o contraseña incorrectos.');
  }
  return sessionFromLocalAccount(account);
}

export async function refreshServerUser(session: AuthSession): Promise<AuthSession> {
  const config = getAuthConfig();
  if (!config.serverEnabled || session.mode !== 'server') return session;

  const response = await fetch(`${config.baseUrl}/api/auth/me`, {
    headers: authHeaders(session),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new AuthServerError(`No se pudo comprobar la sesión (${response.status}).`, response.status);

  const user = await response.json() as Partial<AuthUser>;
  return {
    ...session,
    user: {
      id: user.id || user.email || session.user.id,
      email: user.email || session.user.email,
      username: user.username ?? session.user.username,
      name: user.name ?? session.user.name,
    },
  };
}
