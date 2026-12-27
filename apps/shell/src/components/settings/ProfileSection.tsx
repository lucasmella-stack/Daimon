import { IconLock, IconLockOpen } from '@tabler/icons-react';

import {
  MAX_PROFILE_ENTRY_CHARS,
  PROFILE_FIELDS,
  type PersonProfile,
  type ProfileEntry,
  type ProfileFieldId,
} from '../../app/profile';
import { FOCUS_RING, Group } from '../ui/panel';

const TEXTAREA_CLASS = `mt-2 w-full resize-none rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

/**
 * Un casillero de la ficha: lo que dice y su candado. Lo usan la ficha y la revisión
 * de "Daimon pregunta" (`ProfileInterview`), para que el candado sea el mismo.
 */
export function ProfileEntryRow({
  label,
  entry,
  onChange,
}: {
  label: string;
  entry: ProfileEntry;
  onChange: (patch: Partial<ProfileEntry>) => void;
}) {
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-ink-muted">{label}</p>
        <button
          type="button"
          role="switch"
          aria-checked={entry.locked}
          aria-label={`${label}: sólo el modelo local`}
          onClick={() => onChange({ locked: !entry.locked })}
          className={`press flex items-center gap-1.5 rounded-md p-1 text-xs ${FOCUS_RING} ${entry.locked ? 'text-ink' : 'text-ink-faint hover:text-ink'}`}
        >
          {/* Abierto lo dice en palabras: puede ir a un modelo de nube. */}
          {entry.locked ? 'sólo local' : 'puede ir a la nube'}
          {entry.locked ? <IconLock size={16} stroke={1.75} aria-hidden /> : <IconLockOpen size={16} stroke={1.75} aria-hidden />}
        </button>
      </div>
      <textarea
        aria-label={label}
        rows={2}
        maxLength={MAX_PROFILE_ENTRY_CHARS}
        value={entry.text}
        onChange={(event) => onChange({ text: event.target.value })}
        className={TEXTAREA_CLASS}
      />
    </div>
  );
}

/**
 * La ficha, editable a mano: lo que Daimon sabe de la persona, con un candado
 * por dato. Su semana vive con lo proactivo (`WeekSection`). No guarda nada por su
 * cuenta: avisa cada cambio.
 */
export function ProfileSection({ profile, onChange }: { profile: PersonProfile; onChange: (next: PersonProfile) => void }) {
  const setEntry = (id: ProfileFieldId, patch: Partial<ProfileEntry>) =>
    onChange({ ...profile, entries: { ...profile.entries, [id]: { ...profile.entries[id], ...patch } } });

  return (
    <>
      <div data-private="">
        <Group
          label="Lo que Daimon sabe de vos"
          help="Acompaña tus conversaciones con Daimon. Con candado, sólo lo usa el modelo local."
        >
          {PROFILE_FIELDS.map(({ id, label }) => (
            <ProfileEntryRow key={id} label={label} entry={profile.entries[id]} onChange={(patch) => setEntry(id, patch)} />
          ))}
        </Group>
      </div>
    </>
  );
}
