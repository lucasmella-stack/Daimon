import type { DaimonSettings } from "../../app/settingsTypes";
import { SWEEP_SOUNDS, type SweepSound } from "../../app/ringtones";
import { Row } from "../ui/panel";
import { Select } from "../ui/Select";

/** Sweep sound used by the Radar view while scanning for tracked tags. */
export function RadarSection({ settings, onUpdateSettings }: { settings: DaimonSettings; onUpdateSettings: (s: DaimonSettings) => void }) {
  return (
    <Row title="Sonido del radar" help="Tono que suena mientras el radar busca etiquetas.">
      <Select
        value={settings.radarSweepSound}
        onChange={(radarSweepSound) => onUpdateSettings({ ...settings, radarSweepSound })}
        options={SWEEP_SOUNDS.map((s) => ({ value: s, label: s })) satisfies { value: SweepSound; label: string }[]}
        aria-label="Sonido del radar"
        className="w-40 sm:w-56"
      />
    </Row>
  );
}
