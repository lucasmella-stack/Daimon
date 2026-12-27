/** Qué pantalla de sesión tapa el shell, o `null` cuando ya se puede entrar. */
export type AuthGateScreen = "checking" | "login";

export interface AuthGateInput {
  /** La sesión guardada todavía se está validando contra el server. */
  checking: boolean;
  /** El server exige login (el modo local no lo pide). */
  loginRequired: boolean;
  hasSession: boolean;
}

export function authGateScreen({
  checking,
  loginRequired,
  hasSession,
}: AuthGateInput): AuthGateScreen | null {
  if (checking) return "checking";
  if (loginRequired && !hasSession) return "login";
  return null;
}
