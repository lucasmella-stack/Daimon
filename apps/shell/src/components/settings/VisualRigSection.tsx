import { UI_COLOR_PRESETS } from '@daimon/core';

import { screenAbsoluteHue, swatchColor } from '../../app/screenColor';
import {
  EYE_STYLE_IDS,
  EYE_STYLE_LABELS,
  EYE_STYLE_PALETTES,
  EYE_STYLES,
  GLASS_H,
  GLASS_W,
  eyeRect,
  type EyeStyleId,
} from '../avatar/eyes';
import { MonitorAvatar } from '../avatar/MonitorAvatar';
import { SHELL_COLOR_IDS, SHELL_COLORS, type ShellColorId } from '../avatar/shells';
import { FOCUS_RING, Row } from '../ui/panel';
import { HelpHint } from "../ui/HelpHint";

const COLOR_PRESETS = UI_COLOR_PRESETS;

/** Un color elegible: muestras sugeridas y ajuste fino. Sin `Group` propio. */
/** La muestra de "sin color": mitad blanco, mitad negro. */
const NEUTRAL_SWATCH = 'linear-gradient(135deg, #f5f5f3 50%, #151514 50%)';

function HuePicker({
  title,
  description,
  hue,
  onHueChange,
  neutral = false,
}: {
  title: string;
  description: string;
  /** `null` = blanco y negro (sólo si `neutral`). */
  hue: number | null;
  onHueChange: (h: number | null) => void;
  /** Ofrece "Blanco y negro" como primera opción. */
  neutral?: boolean;
}) {
  const absoluteHue = hue === null ? null : screenAbsoluteHue(hue);
  return (
    <div className="px-4 py-3">
      <p className="flex items-center gap-1.5 text-sm text-ink">
        {title}
        <HelpHint label={title}>{description}</HelpHint>
      </p>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={`${title}: colores sugeridos`}>
        {neutral && (
          <button
            type="button"
            onClick={() => onHueChange(null)}
            aria-label={`${title}: Blanco y negro`}
            title="Blanco y negro"
            aria-pressed={hue === null}
            className={`press h-7 w-7 rounded-full border-2 ${FOCUS_RING} ${hue === null ? 'border-ink' : 'border-edge'}`}
            style={{ background: NEUTRAL_SWATCH }}
          />
        )}
        {COLOR_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => onHueChange(preset.rotation)}
            aria-label={`${title}: ${preset.label}`}
            title={preset.label}
            aria-pressed={hue === preset.rotation}
            className={`press h-7 w-7 rounded-full border-2 ${FOCUS_RING} ${
              hue === preset.rotation ? 'border-ink' : 'border-edge'
            }`}
            style={{ background: swatchColor(screenAbsoluteHue(preset.rotation)) }}
          />
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between text-xs text-ink-muted">
        <span>Ajuste fino</span>
        <span className="font-medium text-ink-soft">{absoluteHue === null ? 'Blanco y negro' : `${absoluteHue}°`}</span>
      </div>
      <input
        type="range"
        aria-label={`${title}: ajuste fino`}
        min={0}
        max={359}
        value={hue ?? 0}
        onChange={(event) => onHueChange(Number(event.target.value))}
        style={{ accentColor: absoluteHue === null ? 'var(--color-ink)' : swatchColor(absoluteHue) }}
        className={`mt-2 w-full ${FOCUS_RING}`}
      />
    </div>
  );
}

/** El personaje: cada muestra es el vidrio con sus ojos y su color. */
function EyeStylePicker({ value, onChange }: { value: EyeStyleId; onChange: (id: EyeStyleId) => void }) {
  return (
    <div className="px-4 py-3">
      <p className="flex items-center gap-1.5 text-sm text-ink">
        Personaje
        <HelpHint label="Personaje">Los ojos y su color: el monitor, la pantallita del chat, la voz y el logo de la barra.</HelpHint>
      </p>
      <div className="mt-3 flex flex-wrap gap-3" role="radiogroup" aria-label="Personaje">
        {EYE_STYLE_IDS.map((id) => {
          const selected = id === value;
          const eyes = EYE_STYLES[id];
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(id)}
              className={`press flex flex-col items-center gap-1.5 rounded-lg p-1 ${FOCUS_RING}`}
            >
              <svg
                viewBox={`0 0 ${GLASS_W} ${GLASS_H}`}
                className={`h-11 w-15 rounded-md border-2 ${selected ? 'border-ink' : 'border-edge'}`}
                aria-hidden
              >
                <rect width={GLASS_W} height={GLASS_H} rx={10} fill="#0b0b0c" />
                {[eyes.left, eyes.right].map((eye, i) => (
                  <rect key={i} {...eyeRect(eye)} fill={EYE_STYLE_PALETTES[id].glow} />
                ))}
              </svg>
              <span className={`text-xs ${selected ? 'text-ink' : 'text-ink-muted'}`}>
                {EYE_STYLE_LABELS[id]}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** El color de la carcasa: una muestra por color. */
function ShellColorPicker({ value, onChange }: { value: ShellColorId; onChange: (id: ShellColorId) => void }) {
  return (
    <div className="px-4 py-3">
      <p className="flex items-center gap-1.5 text-sm text-ink">
        Carcasa
        <HelpHint label="Carcasa">El color del monitor en todos lados: el chat, la voz, la pantallita y el logo de la barra.</HelpHint>
      </p>
      <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Carcasa">
        {SHELL_COLOR_IDS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={id === value}
            aria-label={SHELL_COLORS[id].label}
            title={SHELL_COLORS[id].label}
            onClick={() => onChange(id)}
            className={`press h-7 w-7 rounded-full border-2 ${FOCUS_RING} ${id === value ? 'border-ink' : 'border-edge'}`}
            style={{ background: SHELL_COLORS[id].swatch }}
          />
        ))}
      </div>
    </div>
  );
}

/** Daimon en vivo: lo que se elige abajo se ve acá en el acto. Mira al cursor. */
function MonitorPreview({ eyeStyle, shellColor }: { eyeStyle: EyeStyleId; shellColor: ShellColorId }) {
  return (
    <div className="flex justify-center px-4 pb-2 pt-4">
      <MonitorAvatar eyeStyle={eyeStyle} shellColor={shellColor} size={200} />
    </div>
  );
}

/**
 * El personaje: Daimon en vivo, sus ojos (cada personaje con su color fijo) y
 * su carcasa. Sin `Group` propio.
 */
export function CharacterSection({
  eyeStyle,
  onEyeStyleChange,
  shellColor,
  onShellColorChange,
}: {
  eyeStyle: EyeStyleId;
  onEyeStyleChange: (id: EyeStyleId) => void;
  shellColor: ShellColorId;
  onShellColorChange: (id: ShellColorId) => void;
}) {
  return (
    <>
      <MonitorPreview eyeStyle={eyeStyle} shellColor={shellColor} />
      <EyeStylePicker value={eyeStyle} onChange={onEyeStyleChange} />
      <ShellColorPicker value={shellColor} onChange={onShellColorChange} />
    </>
  );
}

/** El color de la interfaz. Sin `Group` propio: va con el tema. */
export function InterfaceColorSection({
  uiHue,
  onUiHueChange,
  brandLocked = false,
}: {
  uiHue: number | null;
  onUiHueChange: (h: number | null) => void;
  /** Con el skin de Auro el color de la interfaz es el de la marca. */
  brandLocked?: boolean;
}) {
  if (brandLocked) {
    return (
      <Row
        title="Color de la interfaz"
        help="Con Auro la interfaz lleva los colores de su marca. Cambiá de tema para elegirlo."
      />
    );
  }
  return (
    <HuePicker
      title="Color de la interfaz"
      description="Blanco y negro, o un color que tiñe fondo, barra, paneles y acentos. En el tema claro, también la palabra daimon."
      hue={uiHue}
      onHueChange={onUiHueChange}
      neutral
    />
  );
}
