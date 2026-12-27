import { WEEK_DAYS, type DayHours, type PersonProfile, type WeekDayId } from '../../app/profile';
import { Button, FOCUS_RING, Group, Row } from '../ui/panel';

// Más angosto que el del horario de noche de «La app»: acá entran cuatro por fila.
const HOUR_INPUT = `w-14 rounded-lg bg-field px-2 py-1.5 text-sm text-ink ${FOCUS_RING}`;

/** Lo tipeado en un campo de hora: una hora entera de 0 a 23, o sin marcar. */
function parseHour(typed: string): number | null {
  if (!/^\d{1,2}$/.test(typed.trim())) return null;
  const value = Number(typed);
  return value <= 23 ? value : null;
}

function HourInput({ label, value, onChange }: { label: string; value: number | null; onChange: (next: number | null) => void }) {
  return (
    <input
      type="number"
      aria-label={label}
      min={0}
      max={23}
      value={value ?? ''}
      onChange={(event) => onChange(parseHour(event.target.value))}
      className={HOUR_INPUT}
    />
  );
}

/**
 * La semana de la persona: cada día con su horario de trabajo y de no molestar. Vive con lo que
 * Daimon hace por su cuenta, porque es lo que
 * decide cuándo puede hablar solo. No guarda nada: avisa cada cambio.
 */
export function WeekSection({ profile, onChange }: { profile: PersonProfile; onChange: (next: PersonProfile) => void }) {
  const setDay = (id: WeekDayId, patch: Partial<DayHours>) =>
    onChange({ ...profile, week: { ...profile.week, [id]: { ...profile.week[id], ...patch } } });
  const repeatMonday = () =>
    onChange({
      ...profile,
      week: Object.fromEntries(WEEK_DAYS.map(({ id }) => [id, { ...profile.week.mon }])) as PersonProfile['week'],
    });

  return (
    <Group
      label="Tu semana"
      help="En tu horario de no molestar Daimon no habla ni ofrece ideas por su cuenta; si se lo pedís, sí. No sale de esta máquina."
    >
      {WEEK_DAYS.map(({ id, label }) => {
        const day = profile.week[id];
        return (
          // Sin `Row`: con cuatro casilleros la fila no entra en un Ajustes angosto y el nombre del
          // día quedaba tapado por «trabajo». El día tiene su ancho y lo demás baja.
          <div key={id} className="flex items-start gap-x-4 px-4 py-3">
            <p className="w-24 shrink-0 pt-1.5 text-sm text-ink">{label}</p>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2">
            <span className="flex items-center gap-2 text-xs text-ink-muted">
              <span className="w-24 whitespace-nowrap">trabajo</span>
              <HourInput label={`${label}: trabajo desde`} value={day.workFrom} onChange={(workFrom) => setDay(id, { workFrom })} />
              a
              <HourInput label={`${label}: trabajo hasta`} value={day.workTo} onChange={(workTo) => setDay(id, { workTo })} />
            </span>
            <span className="flex items-center gap-2 text-xs text-ink-muted">
              <span className="w-24 whitespace-nowrap">no molestar</span>
              <HourInput label={`${label}: no molestar desde`} value={day.quietFrom} onChange={(quietFrom) => setDay(id, { quietFrom })} />
              a
              <HourInput label={`${label}: no molestar hasta`} value={day.quietTo} onChange={(quietTo) => setDay(id, { quietTo })} />
            </span>
            </div>
          </div>
        );
      })}
      <Row title="Toda la semana igual" help="Copia el horario del lunes a los demás días, pisando lo que tenían.">
        <Button variant="secondary" onClick={repeatMonday}>
          Repetir el lunes
        </Button>
      </Row>
    </Group>
  );
}
