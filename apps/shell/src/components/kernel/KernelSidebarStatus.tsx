import type { ReactNode } from 'react';
import { IconCloud, IconCpu, IconCpu2, IconDeviceLaptop, IconMicrophone, IconStack2, IconUsers, IconVolume } from '@tabler/icons-react';

import { cloudLine, cpuValue, gpuValue, localValue, ramValue, SERVICE_LABEL } from '@daimon/core';

import type { HarbandRuntimeState, HarbandStatus } from '../../harband/types';
import type { HealthState } from '../../hooks/useHealth';
import { CHAT_ROUTE_LABELS } from '../../app/chatRoute';
import { useEditorChoice } from '../../app/editorChoice';
import type { ModelBrand } from '../../app/models';
import { servedLocalModel } from '../../app/models';
import { brandProvider, providerById } from '../../app/modelBrands';
import { PROGRAMS } from '../../app/programChoice';
import type { ProviderInfo } from '../../app/providers/catalog';
import { useSpeechModels, type SpeechModel } from '../../app/speechModels';
import type { VoiceProfile } from '../../voice/index.js';
import { ModelBrandIcon } from '../icons/ModelBrandIcon';
import { ProviderLogo } from '../providers/ProviderLogo';
import type { EscalationMode, HostCloudStatus } from '../../hooks/useHost';
import { useSystemHealth } from '../../hooks/useSystemHealth';
import { HarbandLineIcon } from '../icons/HarbandLineIcon';
import { StatusDot, type DotStatus } from '../ui/StatusDot';
import { DECK_SURFACE } from './DeckPanel';

/**
 * Una línea: nombre a la izquierda, valor a la derecha (con su logo, si es un modelo). Si el valor no
 * entra, se corta y va entero en `title`.
 */
function Line({
  label,
  value,
  title,
  lead,
  icon,
}: {
  label: ReactNode;
  value?: string;
  title?: string;
  lead?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 px-3 py-1">
      {lead}
      <span className="shrink-0 text-ink-muted">{label}</span>
      <span className="ml-auto flex min-w-0 items-center justify-end gap-1.5" title={value ? undefined : title}>
        {value && icon}
        {value && (
          <span className="min-w-0 truncate text-right tabular-nums text-ink-soft" title={title ?? value}>
            {value}
          </span>
        )}
      </span>
    </div>
  );
}

/** El logo de la nube del host: por la marca («anthropic» → Claude) o por el proveedor del catálogo. */
function cloudProviderLogo(provider: string): ProviderInfo | null {
  return brandProvider(provider.toLowerCase() as ModelBrand) ?? providerById(provider) ?? null;
}

/** El logo de un modelo en una línea: chico y, sobre oscuro, apagado para que no le gane al nombre. */
function BrandIcon({ brand }: { brand: ModelBrand }) {
  return <ModelBrandIcon brand={brand} size={13} className="shrink-0 dark:opacity-80" />;
}

function Logo({ provider }: { provider: ProviderInfo | null }) {
  return provider ? (
    <span className="inline-flex shrink-0 dark:opacity-80">
      <ProviderLogo provider={provider} size={13} />
    </span>
  ) : null;
}

/**
 * Un bloque de la barra: contenedor de borde apenas visible y fondo un poco más claro, como los
 * paneles del tablero del Kernel.
 */
function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className={`rounded-xl ${DECK_SURFACE} py-2`}>
      <p className="px-3 pb-1 text-2xs uppercase tracking-wide text-ink-faint">{label}</p>
      {children}
    </section>
  );
}

function HealthLines() {
  const { data, error } = useSystemHealth();
  if (!data) {
    return <Line label="Host" value={error ? 'sin respuesta' : '…'} title={error ?? undefined} />;
  }
  if (!data.supported) {
    return <Line label="Equipo" value="sin datos" title={data.reason ?? undefined} />;
  }
  return (
    <>
      <Line lead={<IconCpu size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" />} label="CPU" value={cpuValue(data)} />
      <Line lead={<IconStack2 size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" />} label="RAM" value={ramValue(data)} />
      <div className="px-3 py-1">
        <div className="flex items-center gap-2">
          <IconCpu2 size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" />
          <span className="shrink-0 text-ink-muted">GPU</span>
          <span className="ml-auto min-w-0 truncate text-right tabular-nums text-ink-soft" title={data.gpu_name ? gpuValue(data) : (data.gpu_reason ?? undefined)}>
            {gpuValue(data)}
          </span>
        </div>
        {data.gpu_name && (
          <p className="truncate pl-[22px] text-2xs text-ink-faint" title={data.gpu_name}>
            {data.gpu_name}
          </p>
        )}
      </div>
    </>
  );
}


/** Voz o transcripción: el modelo que usa, con su logo; si anda lo dice el punto. */
function SpeechLine({ label, status, model, icon }: { label: string; status: HealthState['voice']; model: SpeechModel | null; icon: ReactNode }) {
  return (
    <Line
      lead={<><StatusDot status={model?.missing ? 'off' : status} />{icon}</>}
      label={label}
      icon={<Logo provider={model?.logo ?? null} />}
      value={model?.label ?? SERVICE_LABEL[status]}
      title={`${model ? `${model.title} · ` : ''}${model?.missing ? model.label : SERVICE_LABEL[status]}`}
    />
  );
}

/**
 * La línea del hårband sale del estado del dispositivo (`state`), no de
 * `enabled`: ésa es la preferencia de usarlo, y con el hårband apagado o sin
 * encontrar decía "conectado" igual.
 */
const HARBAND_LINE: Record<HarbandRuntimeState, { dot: DotStatus; value: string }> = {
  connected: { dot: 'up', value: 'conectado' },
  streaming: { dot: 'up', value: 'conectado' },
  discovering: { dot: 'checking', value: 'buscando' },
  error: { dot: 'down', value: 'error' },
  disabled: { dot: 'off', value: 'apagado' },
};

/**
 * Los paneles de abajo de la barra en la pestaña Cerebro: la salud del equipo,
 * lo que está conectado y los dispositivos. Monocromo y separados por líneas;
 * el color queda sólo en los puntos de estado.
 *
 * El estado de los servicios sale de `useHealth` (el sondeo de servicios,
 * que corre una sola vez en `useShellServices`) y la nube de
 * `useHost`; lo único propio es la salud del equipo, que se consulta mientras
 * este componente esté montado (ver `useSystemHealth`).
 */
export function KernelSidebarStatus({
  health,
  cloud,
  chatRoute = null,
  harband,
  chatModel = null,
  voiceProfile = null,
}: {
  health: HealthState;
  cloud: HostCloudStatus | null;
  /** Quién contesta el chat (la política de ruteo del host); null si no la informó. */
  chatRoute?: EscalationMode | null;
  harband: HarbandStatus;
  /** El modelo elegido en el chat; null mientras no se sabe. */
  chatModel?: UsedModel | null;
  /** El perfil de voz activo: de él sale con qué motor habla Daimon. */
  voiceProfile?: VoiceProfile | null;
}) {
  const cloudInfo = cloudLine(cloud);
  const speech = useSpeechModels(voiceProfile, health.stt);
  const localBrand = health.llm === 'up' && health.llmModel ? servedLocalModel(health.llmModel).brand : null;
  const cloudLogo = cloud?.configured && cloud.provider ? cloudProviderLogo(cloud.provider) : null;
  const harbandInfo = HARBAND_LINE[harband.state];
  // Quien charla con la nube no tiene por qué tener un modelo local prendido: no es una falla.
  const localUnused = health.llm === 'down' && chatModel?.cloud === true;
  const local = localUnused ? 'apagado' : localValue(health.llm, health.llmModel);

  return (
    <div className="space-y-1.5 px-2 pb-1 text-xs">
      {/* Los dispositivos arriba de todo. */}
      <Section label="Dispositivos">
        <Line
          lead={
            <>
              <StatusDot status={harbandInfo.dot} />
              <HarbandLineIcon className="text-ink-muted" />
            </>
          }
          label="Hårband"
          value={harbandInfo.value}
        />
      </Section>

      <Section label="Salud del equipo">
        <HealthLines />
      </Section>

      <Section label="Conectado">
        <Line
          lead={<><StatusDot status={localUnused ? 'off' : health.llm} /><IconDeviceLaptop size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" /></>}
          label="Local"
          icon={localBrand && <BrandIcon brand={localBrand} />}
          value={local}
        />
        <Line
          lead={<><StatusDot status={cloudInfo.dot} /><IconCloud size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" /></>}
          label="Nube"
          icon={<Logo provider={cloudLogo} />}
          // Con el logo a la vista, el proveedor sobra: queda el modelo, y el detalle en el título.
          value={cloudLogo && cloud?.model ? cloud.model : cloudInfo.value}
          title={cloudInfo.value}
        />
        <SpeechLine label="Voz" status={health.voice} model={speech.voice} icon={<IconVolume size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" />} />
        <SpeechLine label="Transcripción" status={health.stt} model={speech.transcription} icon={<IconMicrophone size={14} stroke={1.75} aria-hidden className="shrink-0 text-ink-faint" />} />
      </Section>

      {chatModel && <InUse chatModel={chatModel} chatRoute={chatRoute} />}
    </div>
  );
}

/** Un modelo en uso: cómo se llama y si corre en esta máquina o en la nube. */
export interface UsedModel {
  label: string;
  cloud: boolean;
  /** La marca, para el logo al lado del nombre. */
  brand?: ModelBrand;
}

/**
 * Qué contesta cada parte ahora: el chat con el modelo elegido en su selector, y el
 * editor con lo suyo (el mismo modelo, el Equipo o un programa como Claude Code). La regla de
 * cuando el local se traba sólo cuenta con un modelo local: va en el título de la línea del chat.
 */
function InUse({ chatModel, chatRoute }: { chatModel: UsedModel; chatRoute: EscalationMode | null }) {
  const choice = useEditorChoice();
  const program = PROGRAMS.find((item) => item.id === choice.program);
  const editor: UsedModel & { team?: boolean } = program
    ? { label: program.label, cloud: true, brand: program.brand }
    : choice.team
      ? { label: 'Equipo', cloud: false, team: true }
      : chatModel;
  const icon = (used: UsedModel & { team?: boolean }) => {
    const Icon = used.team ? IconUsers : used.cloud ? IconCloud : IconDeviceLaptop;
    return <Icon size={14} stroke={1.75} aria-label={used.team ? 'Equipo' : used.cloud ? 'Nube' : 'Local'} className="shrink-0 text-ink-faint" />;
  };
  return (
    <Section label="En uso">
      <Line
        lead={icon(chatModel)}
        label="Chat"
        icon={chatModel.brand && <BrandIcon brand={chatModel.brand} />}
        value={chatModel.label}
        title={!chatModel.cloud && chatRoute ? `Si el local se traba: ${CHAT_ROUTE_LABELS[chatRoute].toLowerCase()}` : undefined}
      />
      <Line
        lead={icon(editor)}
        label="Editor"
        icon={editor.brand && <BrandIcon brand={editor.brand} />}
        value={editor.label}
      />
    </Section>
  );
}
