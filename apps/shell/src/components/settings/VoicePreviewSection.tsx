import { IconPlayerPlay } from "@tabler/icons-react";

import { Button, Group, Row } from "../ui/panel";
import { Switch } from "../ui/Switch";

interface VoicePreviewSectionProps {
  /** Human label of the active voice profile (e.g. "Marvin (piper)"). */
  voiceLabel: string;
  onPreview: () => void;
}

/**
 * Keep listening while Daimon speaks so a real voice can cut him off. Una fila,
 * sin `Group` propio.
 */
export function BargeInRow({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <Row
      title="Interrumpir a Daimon por voz (micrófono abierto mientras habla)."
      help="Sólo con auriculares o cancelación de eco real: con un parlante, el micrófono lo oye a él y se contesta solo."
    >
      <Switch
        checked={checked}
        onChange={onChange}
        aria-label="Interrumpir a Daimon por voz (micrófono abierto mientras habla). Sólo con auriculares o cancelación de eco real: con un parlante, el micrófono lo oye a él y se contesta solo."
      />
    </Row>
  );
}

/** Si la voz de nube puede decir lo que Daimon armó con datos privados (`useVoice`). */
export function PrivateSpeechSection({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <Group label="Respuestas privadas en voz alta">
      <Row
        title="Que las diga la voz de nube"
        help="Apagado, una respuesta que usó datos con candado la dice la voz local. Prendido, su texto va al proveedor de la voz de nube."
      >
        <Switch checked={checked} onChange={onChange} aria-label="Que la voz de nube diga las respuestas privadas" />
      </Row>
    </Group>
  );
}

/**
 * "¿Cómo pruebo la voz?": one button that speaks a sample with the active
 * profile. The hint about the system output exists because the most common
 * "no se escucha" is audio going to a paired Bluetooth speaker, not a bug.
 */
export function VoicePreviewSection({ voiceLabel, onPreview }: VoicePreviewSectionProps) {
  return (
    <Group label="Voz">
      <Row
        title={<>Voz activa: <span className="text-ink-soft">{voiceLabel}</span></>}
        helpLabel="Voz activa"
        help="Suena por la salida de sonido del sistema (si tenés un parlante Bluetooth conectado, sale por ahí)."
      >
        <Button variant="secondary" onClick={onPreview}>
          <IconPlayerPlay size={14} stroke={1.75} />
          Escuchar la voz
        </Button>
      </Row>
    </Group>
  );
}
