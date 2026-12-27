import { useState } from 'react';
import {
  IconBolt,
  IconBug,
  IconChartBar,
  IconChevronDown,
  IconChevronUp,
  IconClock,
  IconPlayerPlay,
  IconPlus,
  IconShieldCheck,
  IconTrash,
  IconUsersGroup,
} from '@tabler/icons-react';

import type { AutomationsApi } from '../hooks/useAutomations';
import type { AutomationTemplate } from '../app/automations';
import { ConfirmButton } from './ui/ConfirmButton';
import { Segmented } from './ui/Segmented';
import { Spinner } from './ui/Spinner';
import { Switch } from './ui/Switch';

const TEMPLATES: Array<AutomationTemplate & { icon: 'bug' | 'shield' | 'triage' | 'chart' }> = [
  {
    title: 'Buscar bugs críticos',
    description: 'Cada hora te recuerda 3 chequeos concretos para cazar bugs de correctitud en lo que estás tocando.',
    prompt: 'Listá 3 chequeos rápidos para cazar bugs de correctitud en código TypeScript/React recién modificado (estado, efectos, tipos). Directo y accionable, sin markdown.',
    intervalMinutes: 60,
    icon: 'bug',
  },
  {
    title: 'Escanear vulnerabilidades',
    description: 'Cada 4 horas propone puntos de seguridad para revisar en la app local.',
    prompt: 'Decime 3 puntos de seguridad concretos para revisar hoy en una app web local: validación de inputs, manejo de secretos y dependencias. Corto y accionable, sin markdown.',
    intervalMinutes: 240,
    icon: 'shield',
  },
  {
    title: 'Triage de errores',
    description: 'Protocolo express de triage listo cuando lo necesites, renovado cada 8 horas.',
    prompt: 'Dame un protocolo de 3 pasos para hacer triage de un error en producción ahora mismo: aislar, medir impacto, decidir rollback o fix. Sin markdown.',
    intervalMinutes: 480,
    icon: 'triage',
  },
  {
    title: 'Resumen de arranque diario',
    description: 'Una vez al día: qué conviene revisar al sentarte a trabajar en el monorepo.',
    prompt: 'Recordame en 2 o 3 oraciones qué conviene revisar al arrancar el día en un monorepo: estado de git, tests, dependencias y pendientes. Sin markdown.',
    intervalMinutes: 1440,
    icon: 'chart',
  },
];

const TEMPLATE_ICONS = {
  bug: <IconBug size={18} />,
  shield: <IconShieldCheck size={18} />,
  triage: <IconUsersGroup size={18} />,
  chart: <IconChartBar size={18} />,
};

function formatAgo(timestamp: number): string {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return 'recién';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.round(hours / 24)} d`;
}

export function AutomationsPanel({ api }: { api: AutomationsApi }) {
  const [scope, setScope] = useState<'mine' | 'team'>('mine');
  const [showHistory, setShowHistory] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftPrompt, setDraftPrompt] = useState('');
  const [draftInterval, setDraftInterval] = useState(60);

  const canCreate = draftName.trim().length >= 3 && draftPrompt.trim().length >= 10;

  const submitNew = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) return;
    api.create({ name: draftName, prompt: draftPrompt, intervalMinutes: draftInterval });
    setDraftName('');
    setDraftPrompt('');
    setDraftInterval(60);
    setShowForm(false);
  };

  return (
    <div className="mx-auto w-full max-w-4xl py-6 text-ink-soft">
      <header>
        <h2 className="text-2xl font-semibold text-ink">Programadas</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Agentes con cronograma que corren contra tu modelo local — incluso mientras
          trabajás en otra vista. La conexión nativa a aplicaciones llega después.
        </p>
      </header>

      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Programadas totales" value={String(api.stats.total)} />
        <StatCard label="Exitosas · 7d" value={String(api.stats.successful)} />
        <StatCard label="Fallidas · 7d" value={String(api.stats.failed)} />
        <button
          type="button"
          onClick={() => setShowHistory(v => !v)}
          className="flex flex-col justify-between rounded-xl border border-edge bg-surface-raised p-4 text-left transition hover:bg-field"
        >
          <span className="flex items-center gap-1.5 text-sm text-ink-muted">
            Historial de ejecuciones
            {showHistory ? <IconChevronUp size={15} /> : <IconChevronDown size={15} />}
          </span>
          <span className="mt-2 text-2xl font-semibold text-ink">{api.runs.length}</span>
        </button>
      </div>

      {showHistory && (
        <div className="mt-3 max-h-72 overflow-y-auto rounded-2xl border border-edge bg-surface-raised">
          {api.runs.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-ink-faint">
              Todavía no hay ejecuciones registradas.
            </p>
          ) : (
            api.runs.map(run => (
              <div key={run.id} className="border-b border-edge px-4 py-3 last:border-b-0">
                <div className="flex items-center gap-2 text-xs">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${run.ok ? 'bg-emerald-400' : 'bg-rose-400'}`}
                  />
                  <span className="font-medium text-ink">{run.automationName}</span>
                  <span className="text-ink-faint">{formatAgo(run.at)}</span>
                </div>
                {/* Puede haberse armado con datos privados, y el pedido no guarda ese aviso: el Observador y la ayuda no la leen. */}
                <p data-private="" className="mt-1.5 text-xs leading-relaxed text-ink-muted">{run.output}</p>
              </div>
            ))
          )}
        </div>
      )}

      <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={scope}
          onChange={setScope}
          aria-label="Alcance"
          options={[
            {
              value: 'mine',
              label: (
                <>
                  Mías <span className="text-ink-faint">{api.automations.length}</span>
                </>
              ),
            },
            {
              value: 'team',
              label: (
                <>
                  Equipo <span className="text-ink-faint">0</span>
                </>
              ),
            },
          ]}
        />
        <button
          type="button"
          onClick={() => setShowForm(v => !v)}
          className="flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-400"
        >
          <IconPlus size={16} />
          Nueva automatización
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={submitNew}
          className="mt-3 space-y-3 rounded-2xl border border-edge bg-surface-raised p-4"
        >
          <input
            type="text"
            value={draftName}
            onChange={e => setDraftName(e.target.value)}
            placeholder="Nombre — ej: Chequeo de seguridad matutino"
            className="w-full rounded-lg bg-field px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
          <textarea
            value={draftPrompt}
            onChange={e => setDraftPrompt(e.target.value)}
            placeholder="Prompt que correrá el modelo local en cada ejecución…"
            rows={3}
            className="w-full resize-none rounded-lg bg-field px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          />
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-ink-muted">
              Cada
              <input
                type="number"
                min={5}
                value={draftInterval}
                onChange={e => setDraftInterval(Number(e.target.value))}
                className="w-20 rounded-lg bg-field px-2 py-1.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              />
              minutos (mínimo 5)
            </label>
            <button
              type="submit"
              disabled={!canCreate}
              className="rounded-lg bg-indigo-500 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-40"
            >
              Crear
            </button>
          </div>
        </form>
      )}

      {scope === 'team' ? (
        <div className="mt-3 rounded-2xl border border-edge bg-surface-raised px-6 py-12 text-center">
          <h3 className="text-sm font-semibold text-ink">Sin equipo conectado</h3>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-muted">
            Las automatizaciones compartidas llegan con la conexión nativa a aplicaciones.
          </p>
        </div>
      ) : api.automations.length === 0 ? (
        <div className="mt-3 rounded-2xl border border-edge bg-surface-raised px-6 py-12 text-center">
          <h3 className="text-sm font-semibold text-ink">Todavía no hay automatizaciones</h3>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-muted">
            Creá una desde cero o agregá un template de abajo: corre contra tu modelo
            local con el cronograma que elijas.
          </p>
        </div>
      ) : (
        <div className="mt-3 overflow-hidden rounded-2xl border border-edge bg-surface-raised">
          {api.automations.map(automation => {
            const isRunning = api.runningIds.includes(automation.id);
            const lastRun = api.runs.find(r => r.automationId === automation.id);
            return (
              <div key={automation.id} className="border-b border-edge px-4 py-3 last:border-b-0">
                <div className="flex items-center gap-3">
                  <Switch
                    checked={automation.enabled}
                    onChange={() => api.toggle(automation.id)}
                    aria-label={automation.enabled ? 'Pausar' : 'Activar'}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">{automation.name}</p>
                    <p className="flex items-center gap-1.5 text-xs text-ink-faint">
                      <IconClock size={12} />
                      cada {automation.intervalMinutes} min
                      {automation.lastRunAt && <span>· última {formatAgo(automation.lastRunAt)}</span>}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void api.runNow(automation.id)}
                    disabled={isRunning}
                    title="Ejecutar ahora"
                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-field hover:text-ink disabled:opacity-50"
                  >
                    {isRunning ? <Spinner size={16} /> : <IconPlayerPlay size={16} />}
                  </button>
                  <ConfirmButton
                    icon={<IconTrash size={16} />}
                    label={<span className="sr-only">Eliminar</span>}
                    question={`¿Eliminar “${automation.name}”?`}
                    confirmLabel="Eliminar"
                    doneLabel="Eliminado"
                    danger
                    onConfirm={() => api.remove(automation.id)}
                  />
                </div>
                {lastRun && (
                  <p data-private="" className="mt-2 line-clamp-2 pl-12 text-xs leading-relaxed text-ink-muted">
                    {lastRun.output}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-10">
        <p className="flex items-center gap-2 text-sm font-medium text-ink-muted">
          <IconBolt size={16} />
          Templates — un clic y quedan corriendo
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {TEMPLATES.map(template => (
            <div
              key={template.title}
              className="flex flex-col gap-2.5 rounded-2xl border border-edge bg-surface-raised p-4"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                {TEMPLATE_ICONS[template.icon]}
                {template.title}
              </div>
              <p className="text-sm text-ink-muted">{template.description}</p>
              <button
                type="button"
                onClick={() =>
                  api.create({
                    name: template.title,
                    prompt: template.prompt,
                    intervalMinutes: template.intervalMinutes,
                  })
                }
                className="mt-1 w-fit rounded-lg border border-edge bg-field px-3 py-1.5 text-sm text-ink-soft transition hover:bg-edge"
              >
                Agregar
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-edge bg-surface-raised p-4">
      <p className="text-sm text-ink-muted">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-ink">{value}</p>
    </div>
  );
}
