import { useState } from 'react';
import { IconTrash, IconVolume } from '@tabler/icons-react';

import { TAG_KINDS, type RadarTag, type TagKind } from '../../app/radar';
import { ringtoneService, RINGTONES, type RingtoneName } from '../../app/ringtones';
import { ConfirmButton } from '../ui/ConfirmButton';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/panel';
import { Select } from '../ui/Select';
import { Switch } from '../ui/Switch';

interface TagConfigModalProps {
  tag: RadarTag;
  onClose: () => void;
  onSave: (patch: Partial<RadarTag>) => void;
  onDelete: () => void;
}

/** Per-object config: name, kind, ringtone, leaving-radius and disconnect alarm. */
export function TagConfigModal({ tag, onClose, onSave, onDelete }: TagConfigModalProps) {
  const [name, setName] = useState(tag.name);
  const [kind, setKind] = useState<TagKind>(tag.kind);
  const [sound, setSound] = useState<RingtoneName>(tag.sound);
  const [alertDistance, setAlertDistance] = useState(tag.alertDistance);
  const [alertOnDisconnect, setAlertOnDisconnect] = useState(tag.alertOnDisconnect);

  const save = () => {
    onSave({ name: name.trim() || tag.name, kind, sound, alertDistance, alertOnDisconnect });
    onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Ajustes · ${tag.name}`}
      size="md"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          {/* La eliminación es una acción destructiva de un botón visible:
              `ConfirmButton` la confirma en su sitio y, sin API de restaurar,
              difiere el borrado para poder deshacerlo. */}
          <ConfirmButton
            label="Eliminar"
            icon={<IconTrash size={15} />}
            danger
            onConfirm={onDelete}
          />
          <Button variant="primary" size="md" onClick={save}>
            Guardar
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <label className="block space-y-1.5">
          <span className="text-2xs font-medium uppercase tracking-wide text-ink-faint">
            Nombre
          </span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg bg-field px-3 py-2 text-sm text-ink-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
        </label>

        <div className="space-y-1.5">
          <span className="text-2xs font-medium uppercase tracking-wide text-ink-faint">
            Tipo de objeto
          </span>
          <Select
            aria-label="Tipo de objeto"
            value={kind}
            onChange={(value) => setKind(value)}
            options={TAG_KINDS.map((k) => ({ value: k.kind, label: `${k.emoji} ${k.label}` }))}
          />
        </div>

        <div className="space-y-1.5">
          <span className="text-2xs font-medium uppercase tracking-wide text-ink-faint">
            Tono de alerta
          </span>
          <div className="flex gap-2">
            <Select
              value={sound}
              onChange={(value) => setSound(value)}
              options={RINGTONES.map((r) => ({ value: r, label: r }))}
              className="min-w-0 flex-1"
            />
            <Button
              variant="secondary"
              size="md"
              title="Escuchar tono"
              aria-label="Escuchar tono"
              className="shrink-0 px-3"
              onClick={() => void ringtoneService.preview(sound)}
            >
              <IconVolume size={18} />
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-wide text-ink-faint">
            <span>Radio de alerta al alejarse</span>
            <span className="text-ink-soft">
              {alertDistance === 0 ? 'Off' : `${alertDistance} m`}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={50}
            value={alertDistance}
            onChange={(e) => setAlertDistance(Number(e.target.value))}
            className="w-full accent-(--color-brand)"
          />
          <div className="flex justify-between text-2xs text-ink-faint">
            <span>Off</span>
            <span>2 m</span>
            <span>50 m</span>
          </div>
          <p className="text-xs text-ink-faint">
            daimon avisa con este tono si el objeto se aleja más de lo permitido — p. ej. 2 m para un
            inhalador.
          </p>
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-ink-soft">Avisar si pierde conexión</span>
          <Switch
            checked={alertOnDisconnect}
            onChange={setAlertOnDisconnect}
            aria-label="Avisar si pierde conexión"
          />
        </div>
      </div>
    </Modal>
  );
}
