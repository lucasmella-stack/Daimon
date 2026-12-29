import { IconX } from '@tabler/icons-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import { fetchComputer, type ComputerStatus } from '../../app/botComputerApi';
import type { Bot, BotChanges } from '../../app/botsApi';
import { tidyMission } from '@daimon/core';
import { EYE_STYLE_IDS } from '../avatar/eyes';
import { SHELL_COLOR_IDS, SHELL_COLORS } from '../avatar/shells';
import { HelpHint } from '../ui/HelpHint';
import { Button } from '../ui/panel';
import { Switch } from '../ui/Switch';
import { BotAvatar } from './BotAvatar';
import { BotComputerFiles } from './BotComputerFiles';
import { BotComputerVault } from './BotComputerVault';

const OJOS: Record<string, string> = { daimon: 'Daimon', marvin: 'Marvin', ada: 'Ada' };

type Ficha = Pick<Bot, 'name' | 'mission' | 'personality' | 'eye_style' | 'shell_color'>;

const ficha = (bot: Bot): Ficha => ({
  name: bot.name,
  // En renglones para leerla; mientras no se toque, la guardada queda como está.
  mission: tidyMission(bot.mission),
  personality: bot.personality ?? '',
  eye_style: bot.eye_style,
  shell_color: bot.shell_color,
});

/** La ficha del bot, al tocarlo: quién es (editable), sus archivos y su bóveda. */
export function BotProfilePanel({
  bot,
  onSave,
  onClose,
}: {
  bot: Bot;
  /** Devuelve el error como texto, o null si se guardó. */
  onSave: (changes: BotChanges) => Promise<string | null>;
  onClose: () => void;
}) {
  const [form, setForm] = useState<Ficha>(() => ficha(bot));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [notifyError, setNotifyError] = useState<string | null>(null);
  const [computer, setComputer] = useState<ComputerStatus | null>(null);

  // Otro bot: la ficha arranca de lo guardado de ése.
  useEffect(() => {
    setForm(ficha(bot));
    setDone(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  useEffect(() => {
    let vigente = true;
    setComputer(null);
    fetchComputer(bot.id)
      .then((next) => vigente && setComputer(next))
      .catch(() => vigente && setComputer(null));
    return () => {
      vigente = false;
    };
  }, [bot.id]);

  // Tocar algo después de guardar borra el «Guardado.»: lo nuevo todavía no se guardó.
  useEffect(() => setDone(false), [form]);

  const formId = useId();

  // La misión crece con el texto: se lee entera, sin una barra adentro de otra.
  const missionRef = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const node = missionRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight}px`;
  }, [form.mission]);

  const original = ficha(bot);
  const cambios = (Object.keys(form) as (keyof Ficha)[]).filter((key) => form[key] !== original[key]);

  const guardar = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    const fallo = await onSave(Object.fromEntries(cambios.map((key) => [key, form[key]])) as BotChanges);
    setBusy(false);
    if (fallo) setError(fallo);
    else setDone(true);
  };

  const campo = 'w-full rounded-lg bg-field px-2 py-1.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent';

  return (
    <aside aria-label={`Ficha de ${bot.name}`} className="flex min-h-0 min-w-0 flex-[3] flex-col border-l border-edge">
      <header className="flex shrink-0 items-center gap-2 border-b border-edge px-3 py-2">
        <BotAvatar eyeStyle={form.eye_style} shellColor={form.shell_color} size={24} />
        <p className="min-w-0 flex-1 truncate text-sm text-ink">Ficha de {bot.name}</p>
        <button type="button" aria-label="Cerrar la ficha" onClick={onClose} className="rounded-md p-1 text-ink-faint hover:bg-field hover:text-ink">
          <IconX size={14} />
        </button>
      </header>
      <div className="min-h-0 flex-1 divide-y divide-edge overflow-y-auto">
        <form
          id={formId}
          className="space-y-2.5 px-3 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            void guardar();
          }}
        >
          <label className="block space-y-1 text-2xs text-ink-faint">
            Nombre
            <input aria-label="Nombre" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={campo} />
          </label>
          <label className="block space-y-1 text-2xs text-ink-faint">
            Misión
            <textarea
              aria-label="Misión"
              ref={missionRef}
              rows={5}
              value={form.mission}
              onChange={(e) => setForm({ ...form, mission: e.target.value })}
              className={`${campo} resize-none overflow-hidden leading-5`}
            />
          </label>
          <label className="block space-y-1 text-2xs text-ink-faint">
            Personalidad
            <textarea
              aria-label="Personalidad"
              rows={3}
              value={form.personality}
              onChange={(e) => setForm({ ...form, personality: e.target.value })}
              className={`${campo} resize-y`}
            />
          </label>
          <div className="space-y-1 text-2xs text-ink-faint">
            Ojos
            <div role="radiogroup" aria-label="Ojos" className="flex gap-1.5">
              {EYE_STYLE_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={form.eye_style === id}
                  onClick={() => setForm({ ...form, eye_style: id })}
                  className={`rounded-md px-2.5 py-1 text-xs transition ${
                    form.eye_style === id ? 'bg-ink text-surface' : 'text-ink-muted hover:bg-field hover:text-ink'
                  }`}
                >
                  {OJOS[id] ?? id}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1 text-2xs text-ink-faint">
            Carcasa
            <div role="radiogroup" aria-label="Carcasa" className="flex flex-wrap gap-1.5">
              {SHELL_COLOR_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={form.shell_color === id}
                  aria-label={SHELL_COLORS[id].label}
                  title={SHELL_COLORS[id].label}
                  onClick={() => setForm({ ...form, shell_color: id })}
                  className={`h-5 w-5 rounded-full transition ${form.shell_color === id ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''}`}
                  style={{ background: SHELL_COLORS[id].swatch }}
                />
              ))}
            </div>
          </div>
        </form>
        <div className="px-3 py-3">
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-ink-soft">Notificaciones</span>
            <HelpHint label="Notificaciones">Te avisa cuando termina o te está esperando, en la PC y en el teléfono.</HelpHint>
            {/* No espera a Guardar: es un interruptor. */}
            <Switch
              className="ml-auto"
              aria-label="Notificaciones"
              checked={bot.notify !== false}
              onChange={(notify) => void onSave({ notify }).then(setNotifyError)}
            />
          </div>
          {notifyError && (
            <p role="alert" className="pt-1 text-2xs text-red-400">
              {notifyError}
            </p>
          )}
        </div>
        <section aria-label="Archivos" className="space-y-1.5 px-3 py-3">
          <h2 className="text-xs text-ink-muted">Archivos</h2>
          {computer === null ? (
            <p className="text-2xs text-ink-faint">Leyendo…</p>
          ) : computer.exists ? (
            <BotComputerFiles botId={bot.id} on={computer.state === 'encendida'} />
          ) : (
            <p className="text-2xs text-ink-faint">Sus archivos viven en su computadora: creala desde «Computadora».</p>
          )}
        </section>
        {computer?.exists ? (
          <BotComputerVault botId={bot.id} botName={bot.name} />
        ) : (
          <p className="px-3 py-2 text-2xs text-ink-faint">La bóveda aparece cuando {bot.name} tiene computadora.</p>
        )}
      </div>
      {/* Fijo abajo: se guarda desde cualquier parte de la ficha, sin bajar a buscarlo. */}
      <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-edge px-3 py-2">
        {error ? (
          <p role="alert" className="min-w-0 flex-1 text-2xs text-red-400">
            {error}
          </p>
        ) : (
          done && <span className="text-2xs text-ink-muted">Guardado.</span>
        )}
        <Button
          type="submit"
          form={formId}
          variant="primary"
          disabled={busy || cambios.length === 0 || !form.name.trim() || !form.mission.trim()}
        >
          Guardar
        </Button>
      </footer>
    </aside>
  );
}
