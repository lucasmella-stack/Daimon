import { useState, type FormEvent } from 'react';

import { canEditAccount, type ProfilePatch } from '../../app/account';
import type { AuthSession } from '../../app/auth';
import { Button, FOCUS_RING, Group, Row } from '../ui/panel';
import { messageOf } from '../../app/errorText';

const INPUT_CLASS = `w-56 rounded-lg bg-field px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

export interface AccountApi {
  session: AuthSession | null;
  updateProfile: (patch: ProfilePatch) => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
}

type Feedback = { tone: 'ok' | 'error'; text: string } | null;

function FeedbackLine({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;
  return (
    <p role={feedback.tone === 'error' ? 'alert' : 'status'} className={`text-xs ${feedback.tone === 'error' ? 'text-red-400' : 'text-ink-muted'}`}>
      {feedback.text}
    </p>
  );
}

const message = (error: unknown) => messageOf(error, 'No se pudo guardar.');

/** Tu cuenta: nombre, usuario, email y contraseña. Sólo las sesiones del host tienen una cuenta que editar. */
export function AccountSection({ account }: { account: AccountApi }) {
  const { session } = account;
  // Acá y no en el formulario: guardar cambia el usuario, la key remonta el
  // formulario y con él se perdía el "Guardado.".
  const [profileFeedback, setProfileFeedback] = useState<Feedback>(null);
  if (!session || !canEditAccount(session)) {
    return (
      <Group label="Cuenta">
        <Row
          title={session?.user.name ?? 'Sin cuenta'}
          help="Sesión local de esta máquina: para editar tus datos, iniciá sesión con una cuenta de Daimon."
        />
      </Group>
    );
  }
  // La key resetea el formulario cuando el host devuelve otro usuario.
  return (
    <Group label="Cuenta">
      <ProfileForm
        key={`${session.user.email}|${session.user.username}|${session.user.name}`}
        session={session}
        onSave={account.updateProfile}
        feedback={profileFeedback}
        setFeedback={setProfileFeedback}
      />
      <PasswordForm onChange={account.changePassword} />
    </Group>
  );
}

function ProfileForm({
  session,
  onSave,
  feedback,
  setFeedback,
}: {
  session: AuthSession;
  onSave: AccountApi['updateProfile'];
  feedback: Feedback;
  setFeedback: (feedback: Feedback) => void;
}) {
  const [name, setName] = useState(session.user.name ?? '');
  const [username, setUsername] = useState(session.user.username ?? '');
  const [email, setEmail] = useState(session.user.email);
  const [currentPassword, setCurrentPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const patch: ProfilePatch = {};
  if (name.trim() !== (session.user.name ?? '')) patch.name = name.trim();
  // El host guarda usuario y email en minúsculas: "Lucas" y "lucas" son el mismo.
  if (username.trim().toLowerCase() !== (session.user.username ?? '')) patch.username = username.trim();
  const emailChanged = email.trim().toLowerCase() !== session.user.email;
  if (emailChanged) patch.email = email.trim();
  const dirty = Object.keys(patch).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onSave(emailChanged ? { ...patch, currentPassword } : patch);
      setFeedback({ tone: 'ok', text: 'Guardado.' });
    } catch (error) {
      setFeedback({ tone: 'error', text: message(error) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} aria-label="Datos de la cuenta" className="divide-y divide-edge">
      <Row title="Nombre">
        <input aria-label="Tu nombre" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={INPUT_CLASS} />
      </Row>
      <Row title="Usuario" help="Con él también podés iniciar sesión.">
        <input aria-label="Usuario" value={username} maxLength={32} autoComplete="username" onChange={(e) => setUsername(e.target.value)} className={INPUT_CLASS} />
      </Row>
      <Row title="Email">
        <input aria-label="Email" type="email" value={email} maxLength={254} autoComplete="email" onChange={(e) => setEmail(e.target.value)} className={INPUT_CLASS} />
      </Row>
      {emailChanged && (
        <Row title="Contraseña actual" help="Para cambiar el email.">
          <input aria-label="Contraseña actual para el email" type="password" value={currentPassword} autoComplete="current-password" onChange={(e) => setCurrentPassword(e.target.value)} className={INPUT_CLASS} />
        </Row>
      )}
      <div className="flex items-center justify-end gap-3 px-4 py-3">
        <FeedbackLine feedback={feedback} />
        <Button type="submit" variant="primary" disabled={!dirty || saving || (emailChanged && !currentPassword)}>
          {saving ? 'Guardando…' : 'Guardar'}
        </Button>
      </div>
    </form>
  );
}

function passwordProblem(next: string, repeat: string): string | null {
  if (next.length > 0 && next.length < 8) return 'La nueva contraseña necesita al menos 8 caracteres.';
  if (repeat.length > 0 && repeat !== next) return 'Las contraseñas nuevas no coinciden.';
  return null;
}

function PasswordForm({ onChange }: { onChange: AccountApi['changePassword'] }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const problem = passwordProblem(next, repeat);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || !current || !next) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onChange(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setOpen(false);
      setFeedback({ tone: 'ok', text: 'Contraseña cambiada. Se cerraron tus otras sesiones.' });
    } catch (error) {
      setFeedback({ tone: 'error', text: message(error) });
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <Row title="Contraseña" description={feedback?.text}>
        <Button onClick={() => { setOpen(true); setFeedback(null); }}>Cambiar</Button>
      </Row>
    );
  }
  return (
    <form onSubmit={(event) => void submit(event)} aria-label="Cambiar contraseña" className="divide-y divide-edge">
      <Row title="Contraseña actual">
        <input aria-label="Contraseña actual" type="password" value={current} autoComplete="current-password" onChange={(e) => setCurrent(e.target.value)} className={INPUT_CLASS} />
      </Row>
      <Row title="Nueva contraseña">
        <input aria-label="Nueva contraseña" type="password" value={next} autoComplete="new-password" onChange={(e) => setNext(e.target.value)} className={INPUT_CLASS} />
      </Row>
      <Row title="Repetila">
        <input aria-label="Repetir nueva contraseña" type="password" value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} className={INPUT_CLASS} />
      </Row>
      <div className="flex items-center justify-end gap-3 px-4 py-3">
        <FeedbackLine feedback={problem ? { tone: 'error', text: problem } : feedback} />
        <Button onClick={() => setOpen(false)} variant="ghost">Cancelar</Button>
        <Button type="submit" variant="primary" disabled={saving || !!problem || !current || !next || repeat !== next}>
          {saving ? 'Cambiando…' : 'Cambiar contraseña'}
        </Button>
      </div>
    </form>
  );
}
