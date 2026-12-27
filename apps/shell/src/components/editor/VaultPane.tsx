import { useState } from 'react';
import { IconPencil, IconTrash } from '@tabler/icons-react';

import { messageOf } from '../../app/errorText';
import type { ProjectVaultApi } from '../../hooks/useProjectVault';
import { Button, FOCUS_RING } from '../ui/panel';

export interface VaultPaneProps {
  vault: ProjectVaultApi;
  /** Las que pidió el agente y todavía no están: se piden acá, con el nombre puesto. */
  asked: readonly string[];
  /** Se guardó una de las pedidas. */
  onAnswered: (name: string) => void;
}

const FIELD = `min-w-0 rounded-lg bg-field px-2.5 py-1.5 text-sm text-ink ${FOCUS_RING}`;

/**
 * La Bóveda del proyecto: qué claves tiene, por nombre, y dónde se ponen. El valor se escribe y no se
 * vuelve a ver; lo recibe el programa en la Terminal, no el agente.
 */
export function VaultPane({ vault, asked, onAnswered }: VaultPaneProps) {
  const { names } = vault;
  /** La que se está cambiando; sin ella, primero la pedida y después una nueva. */
  const [editing, setEditing] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [draft, setDraft] = useState<{ owner: string | null; value: string }>({ owner: null, value: '' });
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const fixed = editing ?? asked[0] ?? null;
  const name = fixed ?? typed.trim();
  // Lo escrito es de la clave para la que se escribió: si mientras tanto un agente pide otra, no pasa
  // a guardarse con el nombre de esa.
  const value = draft.owner === fixed ? draft.value : '';
  const setValue = (next: string) => setDraft({ owner: fixed, value: next });

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(messageOf(cause, 'No se pudo.'));
    } finally {
      setBusy(false);
    }
  };
  const submit = () =>
    run(async () => {
      await vault.save(name, value);
      setValue('');
      setTyped('');
      setEditing(null);
      setSaved(true);
      if (asked.includes(name)) onAnswered(name);
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto text-sm text-ink">
      <form
        autoComplete="off"
        className="flex flex-col gap-2 border-b border-divider p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name && value && !busy) void submit();
        }}
      >
        {fixed ? (
          <p className="min-w-0">
            <span className="block truncate font-mono text-ink">{fixed}</span>
            <span className="text-xs text-ink-faint">{editing ? 'Escribí la nueva' : 'La pide esta sesión'}</span>
          </p>
        ) : (
          <input
            aria-label="Nombre de la clave"
            placeholder="STRIPE_KEY"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setSaved(false);
            }}
            spellCheck={false}
            autoComplete="off"
            className={`${FIELD} font-mono`}
          />
        )}
        <div className="flex items-center gap-2">
          <input
            type="password"
            aria-label={fixed ? `Valor de ${fixed}` : 'Valor de la clave'}
            placeholder="Clave"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoComplete="new-password"
            className={`${FIELD} flex-1`}
          />
          <Button type="submit" variant="secondary" disabled={busy || !name || !value}>
            Guardar
          </Button>
          {editing && (
            <Button
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setValue('');
              }}
            >
              Cancelar
            </Button>
          )}
        </div>
        {(error ?? vault.error) && (
          <p role="alert" className="text-xs text-rose-400">
            {error ?? vault.error}
          </p>
        )}
        {saved && !error && (
          <p role="status" className="text-xs text-ink-muted">
            Guardada. La reciben las terminales que abras desde ahora.
          </p>
        )}
      </form>

      {names === null
        ? !vault.error && <p className="p-3 text-xs text-ink-faint">Leyendo…</p>
        : names.length > 0 && (
            <ul className="divide-y divide-divider">
              {names.map((key) => (
                <li key={key} className="flex h-10 items-center gap-1 pl-3 pr-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{key}</span>
                  {deleting === key ? (
                    <>
                      <Button variant="ghost" onClick={() => setDeleting(null)}>
                        No
                      </Button>
                      <Button
                        variant="danger"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await vault.remove(key);
                            setDeleting(null);
                            if (editing === key) setEditing(null);
                          })
                        }
                      >
                        Eliminar
                      </Button>
                    </>
                  ) : (
                    <>
                      <RowButton label={`Cambiar ${key}`} onClick={() => { setEditing(key); setDraft({ owner: key, value: '' }); setSaved(false); }}>
                        <IconPencil size={14} />
                      </RowButton>
                      <RowButton label={`Eliminar ${key}`} onClick={() => setDeleting(key)}>
                        <IconTrash size={14} />
                      </RowButton>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
      <p className="p-3 text-xs text-ink-faint">Van a tu Terminal y a lo que corras ahí. El agente de esta sesión ve sólo el nombre.</p>
    </div>
  );
}

function RowButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink"
    >
      {children}
    </button>
  );
}
