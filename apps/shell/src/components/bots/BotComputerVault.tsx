import { IconPencil, IconTrash } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { addVaultEntry, deleteVaultEntry, editVaultEntry, fetchVault, type VaultEntry } from '../../app/botVaultApi';
import { Button } from '../ui/panel';
import { messageOf } from '../../app/errorText';

const VACIO = { name: '', site: '', user: '', secret: '' };

/**
 * La bóveda del bot: usuarios y claves de los sitios donde entra con su computadora. El bot no las ve
 * nunca: pide que se escriban y la computadora las tipea sólo si la página es de ese sitio. Acá se ve
 * el nombre, y al editar, el sitio y el usuario; la clave no vuelve del host.
 */
export function BotComputerVault({ botId, botName }: { botId: string; botName: string }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<VaultEntry[] | null>(null);
  const [form, setForm] = useState(VACIO);
  /** La que se está editando; sin ella, el formulario guarda una nueva. */
  const [editando, setEditando] = useState<VaultEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    // Al reabrir, un error de antes no se queda; y la respuesta de otro bot (si cambió) no pisa a ésta.
    let vigente = true;
    setError(null);
    setEditando(null);
    setForm(VACIO);
    fetchVault(botId)
      .then((next) => vigente && setEntries(next.entries))
      .catch((cause) => {
        if (!vigente) return;
        setEntries([]);
        setError(messageOf(cause, 'No se pudo leer la bóveda.'));
      });
    return () => {
      vigente = false;
    };
  }, [open, botId]);

  const hacer = async (accion: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await accion();
    } catch (cause) {
      setError(messageOf(cause, 'No se pudo.'));
    } finally {
      setBusy(false);
    }
  };

  const guardar = () =>
    hacer(async () => {
      if (editando) {
        const cambiada = await editVaultEntry(botId, editando.id, form);
        setEntries((actual) => (actual ?? []).map((e) => (e.id === cambiada.id ? cambiada : e)));
      } else {
        const nueva = await addVaultEntry(botId, form);
        setEntries((actual) => [...(actual ?? []), nueva]);
      }
      dejar();
    });

  const editar = (entry: VaultEntry) => {
    setError(null);
    setEditando(entry);
    setForm({ name: entry.name, site: entry.site, user: entry.user, secret: '' });
  };
  const dejar = () => {
    setEditando(null);
    setForm(VACIO);
  };
  /** Al editar, vacía es «la misma»; con otro sitio hay que escribirla de nuevo. */
  const sigueLaClave = editando !== null && form.site.trim() === editando.site;

  const borrar = (entry: VaultEntry) =>
    hacer(async () => {
      await deleteVaultEntry(botId, entry.id);
      setEntries((actual) => (actual ?? []).filter((e) => e.id !== entry.id));
      if (editando?.id === entry.id) dejar();
    });

  const campo = (key: keyof typeof VACIO, label: string, extra: Record<string, string> = {}) => (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-2xs text-ink-faint">
      {label}
      <input
        aria-label={label}
        value={form[key]}
        onChange={(event) => setForm((actual) => ({ ...actual, [key]: event.target.value }))}
        className="min-w-0 rounded-lg bg-field px-2 py-1 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        spellCheck={false}
        {...extra}
      />
    </label>
  );

  return (
    <div className="shrink-0 border-t border-edge">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((actual) => !actual)}
        className="w-full px-3 py-2 text-left text-xs text-ink-muted hover:text-ink"
      >
        Bóveda{entries && entries.length > 0 ? ` · ${entries.length}` : ''}
      </button>
      {open && (
        <div className="space-y-2 px-3 pb-3">
          <p className="text-2xs text-ink-muted">
            Claves para que {botName} entre solo a sus sitios. No las ve: su computadora las escribe únicamente en una página
            https de ese sitio. Lo que pida un código o un pago te lo sigue pidiendo a vos.
          </p>
          {entries === null ? (
            <p className="text-2xs text-ink-faint">Leyendo…</p>
          ) : entries.length === 0 ? (
            <p className="text-2xs text-ink-faint">Todavía no hay claves.</p>
          ) : (
              <ul className="divide-y divide-edge">
                {entries.map((entry) => (
                  <li key={entry.id} className="flex items-center gap-2 py-1.5">
                    <p className="min-w-0 flex-1 truncate text-xs text-ink">{entry.name}</p>
                    <button
                      type="button"
                      aria-label={`Editar ${entry.name}`}
                      disabled={busy}
                      onClick={() => editar(entry)}
                      className="rounded-md p-1 text-ink-faint hover:bg-field hover:text-ink"
                    >
                      <IconPencil size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Borrar ${entry.name}`}
                      disabled={busy}
                      onClick={() => void borrar(entry)}
                      className="rounded-md p-1 text-ink-faint hover:bg-field hover:text-ink"
                    >
                      <IconTrash size={13} />
                    </button>
                  </li>
                ))}
              </ul>
          )}
          <form
            className="space-y-1.5"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void guardar();
            }}
          >
            <div className="flex gap-1.5">
              {campo('name', 'Nombre', { placeholder: 'GitHub' })}
              {campo('site', 'Sitio', { placeholder: 'github.com' })}
            </div>
            <div className="flex gap-1.5">
              {campo('user', 'Usuario', { autoComplete: 'off' })}
              {campo('secret', 'Clave', {
                type: 'password',
                autoComplete: 'new-password',
                ...(sigueLaClave ? { placeholder: 'Vacía: la misma' } : {}),
              })}
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="submit"
                variant="secondary"
                disabled={busy || !form.name.trim() || !form.site.trim() || (!form.secret && !sigueLaClave)}
              >
                Guardar
              </Button>
              {editando && (
                <Button variant="ghost" onClick={dejar}>
                  Cancelar
                </Button>
              )}
            </div>
          </form>
          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
