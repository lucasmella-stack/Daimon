import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  IconArrowRight,
  IconBrandGithub,
  IconExternalLink,
  IconLock,
  IconMail,
  IconUser,
} from '@tabler/icons-react';

import { AuthServerError } from '../../app/auth';
import type { AuthConfig, GithubDeviceCode, GithubDevicePollResult } from '../../app/auth';
import { openGithubVerification } from '../../app/externalBrowser';
import { BrandMark } from '../BrandMark';

interface MinimalLoginScreenProps {
  config: AuthConfig;
  error: string | null;
  checking: boolean;
  onSignIn: (input: { email: string; password: string }) => Promise<void>;
  onSignUp: (input: { email: string; username: string; password: string; name?: string }) => Promise<void>;
  onStartGithub: () => Promise<GithubDeviceCode>;
  onPollGithub: (deviceCode: string) => Promise<GithubDevicePollResult>;
  onContinueLocal: () => void;
  onClearError: () => void;
}

export function MinimalLoginScreen({
  config,
  error,
  checking,
  onSignIn,
  onSignUp,
  onStartGithub,
  onPollGithub,
  onContinueLocal,
  onClearError,
}: MinimalLoginScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [githubDevice, setGithubDevice] = useState<GithubDeviceCode | null>(null);
  const [githubStatus, setGithubStatus] = useState('');
  const serverMode = config.serverEnabled;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    try {
      if (mode === 'login') await onSignIn({ email, password });
      else await onSignUp({ email, username, password, name });
    } finally {
      setSubmitting(false);
    }
  }

  async function startGithub() {
    setSubmitting(true);
    try {
      const device = await onStartGithub();
      setGithubDevice(device);
      setGithubStatus('Esperando la autorización de GitHub…');
      try {
        await openGithubVerification(device.verificationUri);
      } catch {
        setGithubStatus('Código listo. Tocá “Abrir GitHub” para continuar.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  // El bucle de abajo NO puede listar estas callbacks como dependencias: si
  // quien nos usa las recrea en cada render —`useAuthSession` devolvía
  // `clearError: () => setError(null)` sin memoizar—, el efecto se desmonta y
  // se rearma en cada render, el `clearTimeout` mata el temporizador de 5s
  // antes de que dispare, y NUNCA se pregunta si ya autorizaste. Quedó en el
  // log del host: 5 device-flows iniciados y cero polls. Las guardamos en refs
  // para usar siempre la última sin reiniciar el bucle.
  const pollRef = useRef(onPollGithub);
  const clearErrorRef = useRef(onClearError);
  useEffect(() => {
    pollRef.current = onPollGithub;
    clearErrorRef.current = onClearError;
  });

  // "Ya autoricé": preguntar ahora y decir que se está comprobando.
  const confirmRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!githubDevice) return;
    let cancelled = false;
    const expiresAt = Date.now() + githubDevice.expiresIn * 1000;
    let timer: number | undefined;
    let inFlight = false;
    // Lo que GitHub pidió esperar entre preguntas: antes de eso contesta `slow_down` y lo alarga.
    let wait = githubDevice.interval;
    let lastAskedAt = Date.now();
    // La persona dijo que ya autorizó: la próxima respuesta se le cuenta, sea cual sea.
    let claimed = false;

    const schedule = (delaySeconds: number) => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => void ask(), Math.max(1, delaySeconds) * 1000);
    };

    const ask = async () => {
      if (cancelled || inFlight) return;
      if (Date.now() >= expiresAt) {
        setGithubDevice(null);
        setGithubStatus('El código venció. Pedí uno nuevo.');
        return;
      }
      inFlight = true;
      lastAskedAt = Date.now();
      try {
        const result = await pollRef.current(githubDevice.deviceCode);
        if (cancelled) return;
        if (result.status === 'complete') {
          setGithubStatus('Sesión iniciada.');
          setGithubDevice(null);
          return;
        }
        if (claimed) {
          claimed = false;
          setGithubStatus('GitHub todavía no lo confirma. Terminá de autorizar en el navegador.');
        }
        wait = result.retryAfter;
        schedule(wait);
      } catch (motivo) {
        if (cancelled) return;
        // Si el host CONTESTÓ, el motivo es definitivo y reintentar sólo
        // esconde la razón: email sin verificar, autorización cancelada,
        // código vencido. Antes esto caía en el mismo reintento de abajo y
        // la app se quedaba en "Reconectando…" hasta que el código vencía a
        // los 15 minutos, sin decir nunca qué había pasado.
        if (motivo instanceof AuthServerError) {
          setGithubDevice(null);
          setGithubStatus(motivo.message);
          return;
        }
        // Sin respuesta del servidor no se puede concluir nada: un celular
        // pierde la ruta de la tailnet mientras mira el navegador. Se
        // conserva el código válido y se reintenta, en vez de obligar a
        // empezar el OAuth de cero.
        clearErrorRef.current();
        setGithubStatus('Reconectando con Daimon…');
        wait = 5;
        schedule(wait);
      } finally {
        inFlight = false;
      }
    };

    // Autorizar es irse al navegador, y una ventana tapada tiene los
    // temporizadores congelados (WebKitGTK): el 5/10/2026 el host vio tres
    // preguntas y después ninguna. Al volver se pregunta en el momento, sin
    // esperar a que el temporizador despierte, y nunca antes de `wait`.
    const askNow = () => {
      if (cancelled || inFlight || document.visibilityState === 'hidden') return;
      if (Date.now() - lastAskedAt >= wait * 1000) void ask();
    };
    // El botón contesta siempre, aunque GitHub todavía no deje preguntar de
    // nuevo: el 5/10 se tocó y la pantalla no cambió en nada, y parecía colgada.
    confirmRef.current = () => {
      if (cancelled) return;
      claimed = true;
      setGithubStatus('Comprobando con GitHub…');
      askNow();
    };

    schedule(wait);
    window.addEventListener('focus', askNow);
    document.addEventListener('visibilitychange', askNow);
    return () => {
      cancelled = true;
      confirmRef.current = () => {};
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('focus', askNow);
      document.removeEventListener('visibilitychange', askNow);
    };
    // Sólo el código de dispositivo reinicia el bucle.
  }, [githubDevice]);

  return (
    <main className="relative flex h-dvh min-h-0 w-full items-center justify-center overflow-hidden bg-surface px-4 py-3 text-ink sm:px-6 sm:py-8">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{
          background: 'radial-gradient(circle at 50% 38%, rgb(127 127 122 / 0.08), transparent 34rem)',
        }}
      />

      <section className="relative z-10 flex max-h-full w-full max-w-[28rem] flex-col overflow-hidden px-1 py-1 sm:rounded-[2rem] sm:bg-surface-raised/95 sm:px-8 sm:pb-7 sm:pt-8 sm:shadow-[0_28px_90px_rgba(0,0,0,0.16)] sm:backdrop-blur-xl">
        <BrandLockup />

        <AccountLogin
          mode={mode}
          serverMode={serverMode}
          name={name}
          username={username}
          email={email}
          password={password}
          submitting={submitting || checking}
          onModeChange={(nextMode) => {
            setMode(nextMode);
            onClearError();
          }}
          onNameChange={setName}
          onUsernameChange={setUsername}
          onEmailChange={setEmail}
          onPasswordChange={setPassword}
          onSubmit={submit}
        />

        {serverMode && (
          <>
            <div className="my-3 flex items-center gap-3 text-2xs font-medium uppercase tracking-[0.18em] text-ink-faint sm:my-4">
              <span className="h-px flex-1 bg-edge" />
              <span className="h-px flex-1 bg-edge" />
            </div>
            <GithubLogin
              device={githubDevice}
              enabled={config.githubEnabled !== false}
              status={githubStatus}
              submitting={submitting || checking}
              onStart={() => void startGithub()}
              onAuthorized={() => confirmRef.current()}
              onOpen={(url) => void openGithubVerification(url).catch(() => {
                setGithubStatus('No se pudo abrir el navegador. Copiá la dirección de GitHub.');
              })}
            />
          </>
        )}

        {error && (
          <div className="mt-2 max-h-8 overflow-hidden rounded-xl border border-rose-400/25 bg-rose-500/8 px-3 py-2 text-center text-xs text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}

        {!serverMode && (
          <button
            type="button"
            onClick={onContinueLocal}
            className="mt-4 w-full rounded-2xl border border-edge px-4 py-3 text-sm font-medium text-ink-soft transition hover:bg-field hover:text-ink"
          >
            Continuar sin cuenta
          </button>
        )}
      </section>
    </main>
  );
}

function BrandLockup() {
  return (
    <div className="flex flex-col items-center" aria-label="Daimon">
      <div className="relative flex h-[5.1rem] w-[5.1rem] items-center justify-center sm:h-28 sm:w-28">
        <div className="login-screen-float relative z-10">
          <BrandMark
            className="h-[4.15rem] w-[4.15rem] object-contain [filter:drop-shadow(0_8px_20px_rgba(0,0,0,0.35))] sm:h-[5.6rem] sm:w-[5.6rem]"
          />
        </div>
        <div className="login-screen-shadow absolute bottom-0.5 h-2 w-10 rounded-[50%] bg-black/25 blur-md dark:bg-black/60 sm:bottom-1 sm:h-2.5 sm:w-12" />
      </div>
      <img
        src="/daimon-palabra.png"
        alt="Daimon"
        width={1231}
        height={220}
        className="daimon-wordmark mt-2 h-auto w-28 sm:mt-2.5 sm:w-36"
      />
    </div>
  );
}

interface AccountLoginProps {
  mode: 'login' | 'register';
  serverMode: boolean;
  name: string;
  username: string;
  email: string;
  password: string;
  submitting: boolean;
  onModeChange: (mode: 'login' | 'register') => void;
  onNameChange: (value: string) => void;
  onUsernameChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

function AccountLogin(props: AccountLoginProps) {
  return (
    <>
      <div className="mb-5 mt-5 grid grid-cols-2 rounded-2xl border border-edge bg-field p-1 sm:mt-7">
        <AuthTab active={props.mode === 'login'} label="Entrar" onClick={() => props.onModeChange('login')} />
        <AuthTab active={props.mode === 'register'} label="Crear cuenta" onClick={() => props.onModeChange('register')} />
      </div>

      <form onSubmit={props.onSubmit} className="mx-auto w-full space-y-2" data-testid="login-form">
        {props.mode === 'register' && (
          <>
            <LoginInput
              icon={<IconUser size={17} />}
              label="Nombre de usuario"
              value={props.username}
              placeholder="tu_usuario"
              autoComplete="username"
              onChange={props.onUsernameChange}
            />
          </>
        )}
        <LoginInput
          icon={props.mode === 'login' && props.serverMode
            ? <IconUser size={17} />
            : <IconMail size={17} />}
          label={props.mode === 'login' && props.serverMode ? 'Email o usuario' : 'Email'}
          type={props.mode === 'register' ? 'email' : 'text'}
          value={props.email}
          placeholder={props.mode === 'login' && props.serverMode ? 'tu_usuario o nombre@email.com' : 'nombre@email.com'}
          autoComplete={props.mode === 'login' ? 'username' : 'email'}
          onChange={props.onEmailChange}
        />
        <LoginInput
          icon={<IconLock size={17} />}
          label="Contraseña"
          type="password"
          value={props.password}
          placeholder="Mínimo 8 caracteres"
          autoComplete={props.mode === 'login' ? 'current-password' : 'new-password'}
          onChange={props.onPasswordChange}
        />
        <button
          type="submit"
          disabled={props.submitting}
          className="group mt-1 flex w-full items-center justify-center gap-2 rounded-2xl bg-ink px-4 py-2.5 text-sm font-semibold text-surface transition hover:opacity-88 disabled:cursor-not-allowed disabled:opacity-45 sm:py-3"
        >
          {props.submitting ? 'Validando…' : props.mode === 'login' ? 'Entrar' : 'Crear y entrar'}
          <IconArrowRight size={17} className="transition group-hover:translate-x-0.5" />
        </button>
      </form>
    </>
  );
}

function GithubLogin({
  device,
  enabled,
  status,
  submitting,
  onStart,
  onAuthorized,
  onOpen,
}: {
  device: GithubDeviceCode | null;
  /** El host declara si hay una OAuth App configurada (`/api/auth/config`). */
  enabled: boolean;
  status: string;
  submitting: boolean;
  onStart: () => void;
  /** La persona dice que ya puso el código: se pregunta sin esperar al temporizador. */
  onAuthorized: () => void;
  onOpen: (url: string) => void;
}) {
  // Sin `DAIMON_GITHUB_CLIENT_ID` el device-flow no puede arrancar. Ofrecer el
  // botón igual era prometer algo que falla al tocarlo: se dice por qué y se
  // deja el resto del login (email, o entrar sin cuenta) intacto.
  if (!enabled && !device) {
    return (
      <p className="text-center text-xs leading-4 text-ink-faint">
        Entrar con GitHub no está configurado en este host.
      </p>
    );
  }
  if (device) {
    return (
      <div className="rounded-2xl border border-edge bg-field p-4 text-center">
        <p className="text-xs text-ink-muted">Ingresá este código en GitHub</p>
        <p className="my-3 font-mono text-2xl font-bold tracking-[0.22em] text-ink">{device.userCode}</p>
        <button
          type="button"
          onClick={() => onOpen(device.verificationUri)}
          className="inline-flex items-center gap-1 text-xs font-semibold text-ink-soft transition hover:text-ink"
        >
          Abrir GitHub <IconExternalLink size={14} />
        </button>
        <button
          type="button"
          onClick={onAuthorized}
          className="ml-4 text-xs font-semibold text-ink-soft transition hover:text-ink"
        >
          Ya autoricé
        </button>
        <p aria-live="polite" className="mt-3 text-xs text-ink-muted">{status}</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={submitting}
        onClick={onStart}
        className="mx-auto flex w-fit items-center justify-center gap-2 rounded-xl bg-ink px-3.5 py-2 text-xs font-semibold text-surface transition hover:opacity-88 disabled:cursor-not-allowed disabled:opacity-45"
      >
        <IconBrandGithub size={19} />
        {submitting ? 'Conectando…' : 'Continuar con GitHub'}
      </button>
      {status && <p className="text-center text-xs leading-4 text-ink-faint">{status}</p>}
    </div>
  );
}

function AuthTab({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl px-3 py-2 text-sm font-medium transition ${
        active
          ? 'bg-surface text-ink shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
          : 'bg-transparent text-ink-muted hover:text-ink-soft'
      }`}
    >
      {label}
    </button>
  );
}

function LoginInput({
  icon,
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  autoComplete,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder: string;
  autoComplete: string;
}) {
  return (
    <label className="block text-left">
      <span className="mb-1 block text-xs font-medium text-ink-muted sm:text-xs">{label}</span>
      <span className="flex items-center gap-2 rounded-2xl border border-edge bg-field px-3 py-2 text-ink-faint transition focus-within:border-ink-muted focus-within:bg-surface-raised sm:py-2.5">
        {icon}
        <input
          type={type}
          value={value}
          placeholder={placeholder}
          autoComplete={autoComplete}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
        />
      </span>
    </label>
  );
}
