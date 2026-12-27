import { useState, type FormEvent } from 'react';

import { splitDomains, type BrowserProfile } from '../../app/cookiesApi';
import { Button, FOCUS_RING } from '../ui/panel';

const INPUT = `w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

/** De qué navegador y de qué sitios traer la sesión. Lo usan Ajustes y el menú del Navegador. */
export function CookieImportForm({
  profiles,
  busy,
  initialDomains = '',
  onImport,
  className = 'space-y-2 px-4 py-3',
}: {
  profiles: BrowserProfile[];
  busy: boolean;
  initialDomains?: string;
  /** Devuelve si salió bien: recién ahí se vacía lo escrito. */
  onImport: (profile: string, domains: string[]) => Promise<boolean>;
  className?: string;
}) {
  const [chosen, setChosen] = useState('');
  const [domains, setDomains] = useState(initialDomains);
  const profile = chosen || profiles[0]?.id || '';
  const wanted = splitDomains(domains);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onImport(profile, wanted)) setDomains('');
  };

  if (profiles.length === 0) {
    return <p className="px-4 py-3 text-xs text-ink-muted">No encontré navegadores con sesiones en esta compu (Chromium, Chrome, Brave, Edge o Firefox).</p>;
  }
  return (
    <form className={className} onSubmit={(event) => void submit(event)}>
      <select aria-label="Navegador de origen" value={profile} onChange={(e) => setChosen(e.target.value)} className={INPUT}>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <input
        aria-label="Sitios"
        placeholder="github.com, notion.so"
        autoComplete="off"
        value={domains}
        onChange={(e) => setDomains(e.target.value)}
        className={INPUT}
      />
      <Button type="submit" variant="primary" disabled={busy || wanted.length === 0 || !profile}>
        {busy ? 'Importando…' : 'Importar'}
      </Button>
    </form>
  );
}
