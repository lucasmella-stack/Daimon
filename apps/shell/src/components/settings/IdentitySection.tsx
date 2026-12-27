import type { DaimonSettings } from "../../app/settingsTypes";
import { DEFAULT_IDENTITY, PERSONALITY_PRESETS } from "../../app/identity";
import { FOCUS_RING, Group, Row } from "../ui/panel";
import { Segmented } from "../ui/Segmented";

const INPUT_CLASS = `w-44 rounded-lg bg-field px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;
const TEXTAREA_CLASS = `mt-2 w-full resize-none rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

/** Name + personality of the daimon (presets or free text), fed into the system prompt. */
export function IdentitySection({ settings, onUpdateSettings }: { settings: DaimonSettings; onUpdateSettings: (s: DaimonSettings) => void }) {
  return (
    <Group label="Identidad">
      <Row title="Nombre">
        <input
          type="text"
          aria-label="Nombre"
          value={settings.daimonName}
          maxLength={32}
          placeholder={DEFAULT_IDENTITY.name}
          onChange={(e) => onUpdateSettings({ ...settings, daimonName: e.target.value })}
          className={INPUT_CLASS}
        />
      </Row>
      <div className="px-4 py-3">
        <p className="text-xs text-ink-muted">Personalidad</p>
        <div className="mt-2">
          <Segmented
            size="sm"
            aria-label="Presets de personalidad"
            value={
              PERSONALITY_PRESETS.find(
                (preset) => settings.daimonPersonality.trim() === preset.personality,
              )?.id ?? ""
            }
            options={PERSONALITY_PRESETS.map((preset) => ({
              value: preset.id,
              label: preset.label,
            }))}
            onChange={(id) => {
              const preset = PERSONALITY_PRESETS.find((candidate) => candidate.id === id);
              if (preset) {
                onUpdateSettings({ ...settings, daimonPersonality: preset.personality });
              }
            }}
          />
        </div>
        <textarea
          aria-label="Personalidad"
          value={settings.daimonPersonality}
          rows={2}
          maxLength={240}
          placeholder={DEFAULT_IDENTITY.personality}
          onChange={(e) => onUpdateSettings({ ...settings, daimonPersonality: e.target.value })}
          className={TEXTAREA_CLASS}
        />
      </div>
    </Group>
  );
}
