/**
 * Editar la cuenta desde Ajustes → Cuenta: nombre, usuario, email y
 * contraseña, contra `PATCH /api/auth/me` y `POST /api/auth/password`.
 *
 * Sólo existe para sesiones del host (`mode: 'server'`): una sesión local
 * ("Continuar sin cuenta") no tiene una cuenta donde guardar esto.
 */
import { authHeaders, getAuthConfig, readResponseError, type AuthSession } from './auth';

export interface ProfilePatch {
  name?: string;
  username?: string;
  email?: string;
  /** Sólo hace falta para cambiar el email. */
  currentPassword?: string;
}

/** Una sesión `server` salió del host, así que ahí hay una cuenta que editar. */
export function canEditAccount(session: AuthSession): boolean {
  return session.mode === 'server';
}

async function send(session: AuthSession, path: string, method: 'PATCH' | 'POST', body: object) {
  const response = await fetch(`${getAuthConfig().baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...authHeaders(session) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(await readResponseError(response));
  return response;
}

/** Guarda los cambios y devuelve la sesión con el usuario tal como quedó en el host. */
export async function updateProfile(session: AuthSession, patch: ProfilePatch): Promise<AuthSession> {
  const response = await send(session, '/api/auth/me', 'PATCH', {
    name: patch.name,
    username: patch.username,
    email: patch.email,
    current_password: patch.currentPassword,
  });
  const user = (await response.json()) as Partial<AuthSession['user']>;
  // Un cuerpo corto no puede dejar la sesión sin id ni email.
  return {
    ...session,
    user: {
      id: user.id || session.user.id,
      email: user.email || session.user.email,
      username: user.username ?? session.user.username,
      name: user.name ?? session.user.name,
    },
  };
}

/** Cambia la contraseña; el host cierra las demás sesiones de la cuenta. */
export async function changePassword(session: AuthSession, current: string, next: string): Promise<void> {
  await send(session, '/api/auth/password', 'POST', { current_password: current, new_password: next });
}
