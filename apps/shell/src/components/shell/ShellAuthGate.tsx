import type { AuthGateScreen } from "../../app/shell/authGate";
import type { UseAuthSessionResult } from "../../hooks/useAuthSession";
import { MinimalLoginScreen as LoginScreen } from "../auth/MinimalLoginScreen";

interface ShellAuthGateProps {
  screen: AuthGateScreen;
  auth: UseAuthSessionResult;
}

/** Lo único que se ve mientras la sesión no deja entrar al shell. */
export function ShellAuthGate({ screen, auth }: ShellAuthGateProps) {
  if (screen === "checking") {
    return (
      <main className="flex h-full w-full items-center justify-center bg-surface text-ink">
        <div className="rounded-2xl border border-edge bg-surface-raised px-5 py-4 text-sm text-ink-muted shadow-[0_16px_54px_rgba(0,0,0,0.28)]">
          {auth.error ?? 'Verificando sesión...'}
        </div>
      </main>
    );
  }

  return (
    <LoginScreen
      config={auth.config}
      error={auth.error}
      checking={auth.checking}
      onSignIn={auth.signIn}
      onSignUp={auth.signUp}
      onStartGithub={auth.startGithubSignIn}
      onPollGithub={auth.pollGithubSignIn}
      onContinueLocal={auth.continueLocal}
      onClearError={auth.clearError}
    />
  );
}
