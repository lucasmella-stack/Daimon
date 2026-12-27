import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  IconArrowRight,
  IconBrandGithub,
  IconCloudLock,
  IconDeviceLaptop,
  IconExternalLink,
  IconLock,
  IconMail,
  IconUser,
} from '@tabler/icons-react';

import type { AuthConfig, GithubDeviceCode, GithubDevicePollResult } from '../../app/auth';
import { BrandMark } from '../BrandMark';

interface LoginScreenProps {
  config: AuthConfig;
  error: string | null;
  checking: boolean;
  onSignIn: (input: { email: string; password: string }) => Promise<void>;
  onSignUp: (input: { email: string; password: string; name?: string }) => Promise<void>;
  onStartGithub: () => Promise<GithubDeviceCode>;
  onPollGithub: (deviceCode: string) => Promise<GithubDevicePollResult>;
  onContinueLocal: () => void;
  onClearError: () => void;
}

export function LoginScreen({
  config,
  error,
  checking,
  onSignIn,
  onSignUp,
  onStartGithub,
  onPollGithub,
  onContinueLocal,
  onClearError,
}: LoginScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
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
      else await onSignUp({ email, password, name });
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
      window.open(device.verificationUri, '_blank', 'noopener,noreferrer');
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (!githubDevice) return;
    let cancelled = false;
    const expiresAt = Date.now() + githubDevice.expiresIn * 1000;
    let timer: number | undefined;

    const poll = async (delaySeconds: number) => {
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        if (Date.now() >= expiresAt) {
          setGithubDevice(null);
          setGithubStatus('El código venció. Pedí uno nuevo.');
          return;
        }
        try {
          const result = await onPollGithub(githubDevice.deviceCode);
          if (result.status === 'complete') {
            setGithubStatus('Sesión iniciada.');
            setGithubDevice(null);
            return;
          }
          void poll(result.retryAfter);
        } catch {
          if (!cancelled) setGithubDevice(null);
        }
      }, Math.max(1, delaySeconds) * 1000);
    };

    void poll(githubDevice.interval);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [githubDevice, onPollGithub]);

  return (
    <main className="relative flex h-full min-h-screen w-full items-center justify-center overflow-hidden bg-[#0f1117] px-4 text-ink">
      <div
        aria-hidden
        className="absolute inset-0 bg-[radial-gradient(circle_at_20%_15%,rgba(34,211,238,0.20),transparent_30%),radial-gradient(circle_at_82%_25%,rgba(99,102,241,0.24),transparent_34%),linear-gradient(145deg,#10131d,#17181b_48%,#090a0e)]"
      />
      <div
        aria-hidden
        className="absolute left-1/2 top-1/2 h-[36rem] w-[36rem] -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/10 bg-white/[0.03] blur-sm"
      />

      <section className="relative z-10 grid w-full max-w-5xl overflow-hidden rounded-[2rem] border border-white/12 bg-[#16181f]/92 shadow-[0_32px_120px_rgba(0,0,0,0.58)] md:grid-cols-[1fr_0.86fr]">
        <div className="relative hidden min-h-[34rem] flex-col justify-between overflow-hidden border-r border-white/10 p-8 md:flex">
          <div className="absolute inset-0 bg-[linear-gradient(160deg,rgba(125,211,252,0.16),transparent_42%),radial-gradient(circle_at_45%_58%,rgba(255,255,255,0.09),transparent_30%)]" />
          <div className="relative">
            <BrandMark className="mb-6 h-12 w-12 [filter:drop-shadow(0_6px_16px_rgba(0,0,0,0.35))]" />
            <p className="text-xs font-semibold uppercase tracking-[0.36em] text-cyan-200/80">Daimon OS</p>
            <h1 className="mt-4 max-w-sm text-4xl font-semibold leading-tight text-white">
              Tu espacio de trabajo queda protegido antes de levantar servidores.
            </h1>
          </div>
          <div className="relative grid gap-3 text-sm text-zinc-300">
            <LoginFeature
              icon={serverMode ? <IconCloudLock size={18} /> : <IconDeviceLaptop size={18} />}
              title={serverMode ? 'Auth de servidor' : 'Sesion local'}
              body={serverMode ? config.baseUrl : 'Sin backend auth configurado, se crea una sesion local persistida.'}
            />
            <LoginFeature
              icon={<IconLock size={18} />}
              title="Preparado para despliegue"
              body="La cuenta se guarda en tu PC y se valida desde /api/auth/me; GitHub no queda guardado como token."
            />
          </div>
        </div>

        <div className="p-6 sm:p-8">
          <div className="mb-7">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.28em] text-cyan-200/70">
              Acceso
            </p>
            <h2 className="text-2xl font-semibold text-white">
              {mode === 'login' ? 'Entrar a Daimon' : 'Crear cuenta'}
            </h2>
            <p className="mt-2 text-sm text-zinc-400">
              {serverMode
                ? 'Entrá con tu cuenta de GitHub en el backend configurado.'
                : 'Modo local activo: no envia credenciales fuera de esta PC.'}
            </p>
          </div>

          {serverMode ? (
            <GithubLogin
              device={githubDevice}
              enabled={config.githubEnabled !== false}
              status={githubStatus}
              submitting={submitting || checking}
              onStart={() => void startGithub()}
            />
          ) : (
            <>
              <div className="mb-5 grid grid-cols-2 rounded-2xl border border-white/10 bg-black/18 p-1">
                <AuthTab active={mode === 'login'} label="Entrar" onClick={() => { setMode('login'); onClearError(); }} />
                <AuthTab active={mode === 'register'} label="Crear cuenta" onClick={() => { setMode('register'); onClearError(); }} />
              </div>

              <form onSubmit={submit} className="space-y-3" data-testid="login-form">
                {mode === 'register' && (
                  <LoginInput
                    icon={<IconUser size={17} />}
                    label="Nombre"
                    value={name}
                    placeholder="Tu nombre"
                    autoComplete="name"
                    onChange={setName}
                  />
                )}
                <LoginInput
                  icon={<IconMail size={17} />}
                  label="Email"
                  type="email"
                  value={email}
                  placeholder="nombre@email.com"
                  autoComplete="email"
                  onChange={setEmail}
                />
                <LoginInput
                  icon={<IconLock size={17} />}
                  label="Contraseña"
                  type="password"
                  value={password}
                  placeholder="Minimo 6 caracteres"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  onChange={setPassword}
                />

                <button
                  type="submit"
                  disabled={submitting || checking}
                  className="group mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-cyan-300 px-4 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting || checking ? 'Validando...' : mode === 'login' ? 'Entrar' : 'Crear y entrar'}
                  <IconArrowRight size={17} className="transition group-hover:translate-x-0.5" />
                </button>
              </form>
            </>
          )}

          {error && (
            <div className="mt-3 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
              {error}
            </div>
          )}

          {!serverMode && (
            <button
              type="button"
              onClick={onContinueLocal}
              className="mt-4 w-full rounded-2xl border border-white/12 px-4 py-3 text-sm font-medium text-zinc-200 transition hover:bg-white/8"
            >
              Continuar en modo local
            </button>
          )}
        </div>
      </section>
    </main>
  );
}

function GithubLogin({
  device,
  enabled,
  status,
  submitting,
  onStart,
}: {
  device: GithubDeviceCode | null;
  enabled: boolean;
  status: string;
  submitting: boolean;
  onStart: () => void;
}) {
  if (device) {
    return (
      <div className="rounded-2xl border border-cyan-300/25 bg-cyan-300/8 p-4 text-center">
        <p className="text-xs text-cyan-100">Ingresá este código en GitHub</p>
        <p className="my-3 font-mono text-2xl font-bold tracking-[0.22em] text-white">{device.userCode}</p>
        <a
          href={device.verificationUri}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-200 hover:text-cyan-100"
        >
          Abrir GitHub <IconExternalLink size={14} />
        </a>
        <p className="mt-3 text-xs text-zinc-400">{status}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        disabled={!enabled || submitting}
        onClick={onStart}
        className="flex w-full items-center justify-center gap-2 rounded-2xl bg-white px-4 py-3 text-sm font-semibold text-zinc-900 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <IconBrandGithub size={19} />
        {submitting ? 'Conectando…' : 'Continuar con GitHub'}
      </button>
      <p className="text-center text-xs text-zinc-500">
        {enabled
          ? status || 'GitHub confirma tu identidad y Daimon crea la sesión en esta PC.'
          : 'GitHub todavía no está configurado en este servidor.'}
      </p>
    </div>
  );
}

function AuthTab({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl px-3 py-2 text-sm font-semibold transition ${
        active ? 'bg-white/12 text-white' : 'text-zinc-400 hover:text-zinc-100'
      }`}
    >
      {label}
    </button>
  );
}

function LoginFeature({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-black/18 p-4">
      <div className="mb-2 flex items-center gap-2 text-cyan-200">
        {icon}
        <span className="text-sm font-semibold text-white">{title}</span>
      </div>
      <p className="text-xs leading-relaxed text-zinc-400">{body}</p>
    </div>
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
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-zinc-400">{label}</span>
      <span className="flex items-center gap-2 rounded-2xl border border-white/10 bg-black/20 px-3 py-2.5 text-zinc-400 focus-within:border-cyan-300/50">
        {icon}
        <input
          type={type}
          value={value}
          placeholder={placeholder}
          autoComplete={autoComplete}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-zinc-600"
        />
      </span>
    </label>
  );
}
