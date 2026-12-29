import { useRef, useState } from 'react';
import { IconChevronDown, IconUsersGroup } from '@tabler/icons-react';

import type { ChatRoutingMode } from '../../app/chat/payload';
import type { ProgramId, ProgramOption } from '../../app/programChoice';
import type { TeamOption } from '../../app/teamChoice';
import type { ChatModelOption } from '../../app/models';
import { announceChosenModels } from '../../app/chosenModels';
import { availableModels, modelLabel } from '../../app/models';
import { EffortPicker, EffortSelect } from '../composer/EffortSelect';
import { readVariantFor, saveVariant } from '../../app/effort';
import { modelBrandName } from '../../app/modelBrands';
import { ModelBrandIcon } from '../icons/ModelBrandIcon';
import { ModelMenuPanel, type ModelMenuEntry } from '../composer/ModelMenuPanel';
import { FREE_GROUP, freeFirst } from '../../app/providerModels';
import { Popover } from '../ui/Popover';


interface ModelSelectProps {
  models: ChatModelOption[];
  selectedId: string;
  onSelect: (id: string) => void;
  selectedLocalId?: string;
  selectedCloudId?: string;
  onSelectLocal?: (id: string) => void;
  onSelectCloud?: (id: string) => void;
  /** Current routing mode. */
  mode: ChatRoutingMode;
  /** Called when the user switches mode. */
  onModeChange: (mode: ChatRoutingMode) => void;
  /** True only when the serving host has a configured remote backend. */
  remoteReady?: boolean;
  /** Host/provider status shown in tooltips and the dropdown. */
  cloudStatusText?: string;
  /** Opens the full model/provider configuration. */
  onManageModels?: () => void;
  /**
   * El Equipo (Arquitecto → Peón) como elección, debajo de los modelos. Sólo
   * donde se lanza trabajo de código: el Editor y el modo Work del chat.
   */
  team?: TeamOption;
  /** Si está elegido; mientras lo esté, ningún modelo lleva la marca. */
  teamSelected?: boolean;
  /** false = la persona eligió un modelo concreto y soltó el Equipo. */
  onSelectTeam?: (selected: boolean) => void;
  /**
   * Programas con suscripción propia instalados (Claude Code): una opción más, con su logo. Con
   * uno elegido la corrida la escribe ese programa y ningún modelo lleva la marca.
   */
  programs?: ProgramOption[];
  selectedProgram?: ProgramId | null;
  /** `null` = se soltó el programa (se eligió un modelo o el Equipo). */
  onSelectProgram?: (program: ProgramId | null) => void;
  /** Al abrir el desplegable: se releen las etiquetas. */
  onOpen?: () => void;
  /** El nombre ocupa menos (el editor): se recorta antes y entero queda en el `title`. */
  compact?: boolean;
}

/**
 * Cursor-style model switcher with brand logos and mode toggle. Cloud models
 * stay discoverable before a provider is configured; execution remains local
 * until the serving host explicitly reports a ready remote backend.
 */

export function ModelSelect({
  models,
  selectedId,
  onSelect,
  selectedLocalId,
  selectedCloudId,
  onSelectLocal,
  onSelectCloud,
  mode,
  onModeChange,
  remoteReady,
  cloudStatusText,
  onManageModels,
  team,
  teamSelected = false,
  onSelectTeam,
  programs = [],
  selectedProgram = null,
  onSelectProgram,
  onOpen,
  compact = false,
}: ModelSelectProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const usableModels = availableModels(models);
  const localModels = usableModels.filter((m) => m.provider === 'local');
  // Sólo los modelos que de verdad se pueden usar: los de la nube sin clave
  // ni conexión no se listan (antes aparecían con candado y ocupaban la lista).
  const cloudModels = freeFirst(usableModels.filter((m) => m.provider === 'cloud'));
  const canUseRemote = Boolean(remoteReady) && cloudModels.length > 0;
  const routeMode: ChatRoutingMode = canUseRemote ? mode : 'local';
  const localId = selectedLocalId ?? selectedId;
  const cloudId = selectedCloudId ?? selectedId;
  const triggerId = mode === 'cloud' && canUseRemote ? cloudId : localId;
  // Un programa guardado que ya no está instalado no cuenta: el disparador no nombra lo que no corre.
  const program = programs.find((item) => item.id === selectedProgram);
  const teamActive = !program && Boolean(team && teamSelected);
  const special = Boolean(program) || teamActive;
  const selected = special ? undefined : usableModels.find((m) => m.id === triggerId);
  const triggerLabel = program ? program.label : teamActive ? 'Equipo' : modelLabel(usableModels, triggerId);
  // Uno ya elegido que perdió la sesión se sigue nombrando, pero diciendo por qué no va a correr.
  const programDetail = program?.signedOut ? 'sin sesión: en la Terminal, «claude auth login»' : 'con tu suscripción';
  // En Local, la nube no viene al caso: quien nunca eligió una leía el nombre de un modelo ajeno y «sin key».
  const cloudDetail = mode === 'cloud' ? cloudStatusText : undefined;
  const triggerDetail = program ? programDetail : teamActive ? team?.detail ?? team?.reason : cloudDetail;
  const triggerTitle = triggerDetail ? `${triggerLabel} · ${triggerDetail}` : triggerLabel;

  const pick = (model: ChatModelOption, close = true) => {
    if (model.locked) {
      setOpen(false);
      onManageModels?.();
      return;
    }
    if (model.provider === 'cloud') {
      if (mode !== 'cloud') onModeChange('cloud');
      (onSelectCloud ?? onSelect)(model.id);
    } else {
      if (mode !== 'local') onModeChange('local');
      (onSelectLocal ?? onSelect)(model.id);
    }
    // Un modelo concreto suelta el Equipo y el programa: vuelve a viajar `model_ref` solo.
    if (teamSelected) onSelectTeam?.(false);
    if (selectedProgram) onSelectProgram?.(null);
    if (close) setOpen(false);
  };

  // El Equipo va fijo al pie de la lista, en las dos pestañas: no depende de la ruta Local/Nube, cada puesto usa el
  // modelo que le asignó el Cerebro. Sin modelo para alguno se ve deshabilitado con su motivo.
  const teamEntries: ModelMenuEntry[] = team
    ? [
        {
          id: 'team',
          label: 'Equipo',
          hint: team.detail ?? team.reason ?? undefined,
          icon: <IconUsersGroup size={15} />,
          group: 'Arquitecto → Peón',
          disabled: team.detail === null,
          checked: teamActive,
          onSelect: () => {
            if (selectedProgram) onSelectProgram?.(null);
            onSelectTeam?.(true);
          },
        },
      ]
    : [];
  const programEntries: ModelMenuEntry[] = programs.map((item) => ({
    id: `program:${item.id}`,
    label: item.label,
    icon: <ModelBrandIcon brand={item.brand} size={15} />,
    group: 'Con tu suscripción',
    checked: program?.id === item.id,
    // Sin sesión iniciada no puede correr: se dice acá, en vez de fallar al mandar el pedido.
    disabled: item.signedOut,
    hint: item.signedOut ? 'Sin sesión: en la Terminal, «claude auth login»' : undefined,
    onSelect: () => {
      if (teamSelected) onSelectTeam?.(false);
      onSelectProgram?.(item.id);
    },
  }));
  // Cada pestaña marca SU elegido; la tilde es del modelo en uso, no de la pestaña que se mira.
  const entriesFor = (list: ChatModelOption[], chosenId: string): ModelMenuEntry[] =>
    list.map((model) => ({
      id: model.id,
      label: model.label,
      icon: <ModelBrandIcon brand={model.brand} size={15} />,
      group: model.provider !== 'cloud' ? undefined : model.tier === 'free' ? FREE_GROUP : modelBrandName(model.brand),
      checked: !special && model.provider === routeMode && model.id === chosenId,
      onSelect: () => pick(model, false),
    }));

  const effortModel = usableModels.find((m) => m.id === triggerId);
  const [programEffort, setProgramEffort] = useState<{ id: string; variant: string } | null>(null);

  return (
    <div className="relative flex min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          // Cada vez que se abre, el panel nace de nuevo en la pestaña del modelo en uso.
          if (!open) {
            onOpen?.();
            // Los modelos pueden haberse elegido pidiéndoselo a Daimon: el selector trae la lista nueva.
            announceChosenModels();
          }
          setOpen(!open);
        }}
        title={triggerTitle}
        aria-haspopup="dialog"
        aria-expanded={open}
        // min-w-0: sin él el `truncate` de la etiqueta no recorta y en un móvil tapaba el botón de al lado.
        className={`flex min-w-0 ${compact ? 'max-w-32' : 'max-w-80'} items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-(--ed-muted) transition hover:bg-(--ed-bg) hover:text-(--ed-text)`}
      >
        {selected && (
          <ModelBrandIcon brand={selected.brand} size={14} className="shrink-0 dark:opacity-70" />
        )}
        {teamActive && <IconUsersGroup size={14} className="shrink-0 dark:opacity-70" />}
        {program && <ModelBrandIcon brand={program.brand} size={14} className="shrink-0 dark:opacity-70" />}
        <span className="truncate">{triggerLabel}</span>
        <IconChevronDown size={12} className="shrink-0" />
      </button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        placement="top-end"
        role="dialog"
        aria-label="Selector de modelo"
        borderless
      >
        <ModelMenuPanel
          // Con un programa elegido abre en Nube: ahí se lista (su modelo es de la nube).
          initialRoute={program ? 'cloud' : routeMode}
          local={entriesFor(localModels, localId)}
          cloud={entriesFor(cloudModels, cloudId)}
          cloudExtra={programEntries}
          pinned={teamEntries}
          cloudNotice={
            !canUseRemote && cloudModels.length > 0 ? (
              <div className="border-b border-edge px-3 py-1.5 text-2xs text-ink-muted">
                Configurá una clave de proveedor para activar esta ruta.
              </div>
            ) : undefined
          }
          emptyCloud={
            onManageModels ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onManageModels();
                }}
                className="text-left underline-offset-2 hover:text-ink hover:underline"
              >
                Todavía no hay modelos en la nube. Agregá un proveedor en el Cerebro.
              </button>
            ) : (
              'Todavía no hay modelos en la nube.'
            )
          }
          onClose={() => setOpen(false)}
        />
      </Popover>
      {program ? (
        // Con un programa elegido el esfuerzo es el suyo, no el del modelo de Daimon que quedó debajo.
        <EffortPicker
          variants={program.efforts}
          value={programEffort?.id === program.id ? programEffort.variant : readVariantFor(program.id, program.efforts)}
          onChange={(variant) => {
            saveVariant(program.id, variant);
            setProgramEffort({ id: program.id, variant });
          }}
        />
      ) : teamActive ? null : (
        // Con el Equipo, el esfuerzo es el de cada puesto y se elige en Cerebro: acá no hay uno que viaje.
        <EffortSelect model={effortModel} />
      )}
    </div>
  );
}
