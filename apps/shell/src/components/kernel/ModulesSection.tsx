import { useEffect, useRef, useState } from 'react';
import { moduleEngineLabel, modulePowerTitle } from '@daimon/core';

import { setSelectedModule, useSelectedModule } from '../../hooks/useBrainTab';
import { useKernelModules } from '../../hooks/useKernelModules';
import { isModuleEnabled, isPromptModule, moduleLabel, tokenLabel } from '../../app/kernel/modules';
import { MODULE_THEMES, moduleTheme, type ModuleThemeId } from '../../app/kernel/moduleThemes';
import type { KernelModule } from '../../app/kernel/types';
import { GroupAdd } from '../ui/GroupAdd';
import { HelpHint } from '../ui/HelpHint';
import { FOCUS_RING, GroupLabel } from '../ui/panel';
import { Switch } from '../ui/Switch';
import { useRevealWhenOpened } from '../ui/useRevealWhenOpened';
import { AskModuleForm } from './AskModuleForm';
import { ModuleDetail } from './ModuleDetail';
import { moduleIcon } from './moduleIcon';
import { NewModuleForm } from './NewModuleForm';
import { messageOf } from '../../app/errorText';

/**
 * Una celda de la cuadrícula: el ícono y el nombre abren el detalle, y el
 * Switch decide si el chat puede usar el módulo.
 */
function ModuleCell({
  module,
  selected,
  onSelect,
  onToggle,
}: {
  module: KernelModule;
  selected: boolean;
  onSelect: () => void;
  onToggle: () => void;
}) {
  const enabled = isModuleEnabled(module);
  const Icon = moduleIcon(module);
  return (
    // El mismo bloque que las conexiones: sin línea, el relleno marca el borde.
    <div
      className={`flex items-start justify-between gap-2 rounded-xl p-3 ${selected ? 'keycap border' : 'deck-block deck-hover'}`}
    >
      <button
        type="button"
        onClick={onSelect}
        title={module.keywords.length ? module.keywords.join(', ') : module.name}
        className={`press flex min-w-0 flex-1 flex-col items-start gap-2 rounded-md text-left ${FOCUS_RING}`}
      >
        <Icon size={18} stroke={1.6} className={enabled ? 'text-ink-soft' : 'text-ink-faint'} aria-hidden />
        <span className="min-w-0 max-w-full">
          <span className={`block truncate text-sm ${enabled ? 'text-ink' : 'text-ink-muted'}`}>
            {moduleLabel(module)}
          </span>
          <span className="block text-2xs text-ink-faint">
            {tokenLabel(module.corpusTokens)} · {moduleEngineLabel(module)}
          </span>
        </span>
      </button>
      <span title={modulePowerTitle(module)}>
        <Switch
          checked={enabled}
          onChange={() => onToggle()}
          disabled={isPromptModule(module)}
          aria-label={enabled ? `Apagar ${module.name}` : `Encender ${module.name}`}
        />
      </span>
    </div>
  );
}

/** Vale para todos los grupos menos el de los agentes: va al final del «?» de cada título. */
const HOW_IT_IS_USED = 'Encendido, el chat lo usa cuando la pregunta lo nombra, en local y en la nube. Apagado, nunca.';

/**
 * El cuerpo de Cerebro → Módulos: los módulos en grupos por tema (antes eran una
 * sola cuadrícula de 38 sin orden). El tema sale del dominio de cada módulo (`moduleTheme`).
 *
 * El «+» de cada título abre el formulario para crear un módulo en ese grupo, y el detalle del
 * módulo elegido se abre debajo de su grupo, no al pie de la página.
 *
 * Cada módulo es una baldosa suelta con la forma de una tecla elegida, sin grupo que la encierre
 * (nada de tarjeta dentro de tarjeta); la que tiene el detalle abierto se ve elegida.
 */
export function ModulesSection() {
  const { state, toggleModule, createModule, draftModule, checkModule, removeModule, restoreModules } = useKernelModules();
  const selectedId = useSelectedModule();
  const modules = state?.modules ?? [];
  // En qué grupo se está creando un módulo; `null` es ninguno.
  const [adding, setAdding] = useState<ModuleThemeId | null>(null);
  // Un módulo nuevo se pide (lo redacta un modelo y se prueba) o, si la persona prefiere, se escribe a mano.
  const [byHand, setByHand] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const selected = !adding && selectedId ? (modules.find((m) => m.id === selectedId) ?? null) : null;
  const selectedTheme = selected ? moduleTheme(selected) : null;

  // Después del «+», el cursor va al nombre del módulo nuevo.
  const formRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!adding) return;
    formRef.current?.scrollIntoView?.({ block: 'nearest' });
    formRef.current?.querySelector<HTMLElement>('textarea, input:not([type=file])')?.focus();
  }, [adding]);

  // El detalle se abre al pie del grupo, que puede quedar fuera de la vista.
  const detailRef = useRef<HTMLDivElement | null>(null);
  useRevealWhenOpened(detailRef, selected?.id ?? null);

  const selectModule = (id: string) => {
    setAdding(null);
    setSelectedModule(id);
  };
  const startAdding = (theme: ModuleThemeId) => {
    setSelectedModule(null);
    setByHand(false);
    setAdding(theme);
  };

  if (modules.length === 0 && !adding) {
    return <p className="px-4 py-3 text-xs text-ink-muted">No hay módulos cargados.</p>;
  }

  return (
    <>
      {state?.prefsError && (
        <p role="alert" className="px-4 text-xs text-red-600 dark:text-red-300">
          No se pudo leer qué módulos apagaste o borraste, así que el chat los usa a todos. {state.prefsError}
        </p>
      )}
      {MODULE_THEMES.map((theme) => {
        const inTheme = modules.filter((m) => moduleTheme(m) === theme.id);
        // Un tema vacío no se dibuja, salvo que justo se esté creando ahí.
        if (inTheme.length === 0 && adding !== theme.id) return null;
        return (
          <section key={theme.id} aria-label={theme.label} className="space-y-4">
            <div>
              <GroupLabel>
                {theme.label}
                <HelpHint label={theme.label}>{theme.creatable ? `${theme.what} ${HOW_IT_IS_USED}` : theme.what}</HelpHint>
                {theme.creatable && (
                  <GroupAdd what={`un módulo a ${theme.label}`} onAdd={() => startAdding(theme.id)} />
                )}
              </GroupLabel>
              <div className="grid grid-cols-2 gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4">
                {inTheme.map((m) => (
                  <ModuleCell
                    key={m.id}
                    module={m}
                    selected={selected?.id === m.id}
                    onSelect={() => selectModule(m.id)}
                    onToggle={() => void toggleModule(m.id)}
                  />
                ))}
              </div>
            </div>

            {adding === theme.id && (
              <div ref={formRef}>
                {byHand ? (
                  <NewModuleForm
                    theme={theme}
                    onCreate={createModule}
                    onDone={(id) => {
                      setAdding(null);
                      if (id) setSelectedModule(id);
                    }}
                  />
                ) : (
                  <AskModuleForm
                    theme={theme}
                    onDraft={draftModule}
                    cloudWriter={state?.cloudWriter ?? null}
                    onCheck={checkModule}
                    onCreate={createModule}
                    onWriteByHand={() => setByHand(true)}
                    onDone={(id) => {
                      setAdding(null);
                      if (id) setSelectedModule(id);
                    }}
                  />
                )}
              </div>
            )}

            {selected && selectedTheme === theme.id && (
              <div ref={detailRef} className="scroll-mb-4 scroll-mt-4">
                <ModuleDetail
                  module={selected}
                  onToggle={() => void toggleModule(selected.id)}
                  onClose={() => setSelectedModule(null)}
                  onRemove={async () => {
                    await removeModule(selected.id);
                    setSelectedModule(null);
                  }}
                />
              </div>
            )}
          </section>
        );
      })}
      {(state?.removedCount ?? 0) > 0 && (
        <p className="px-4 text-xs text-ink-muted">
          <button
            type="button"
            className={`underline underline-offset-2 hover:text-ink ${FOCUS_RING}`}
            onClick={() => {
              setRestoreError(null);
              restoreModules().catch((err: unknown) => setRestoreError(messageOf(err, 'No se pudieron recuperar.')));
            }}
          >
            {state?.removedCount === 1 ? 'Recuperar el módulo de fábrica que borraste' : `Recuperar los ${state?.removedCount} módulos de fábrica que borraste`}
          </button>
          {restoreError && (
            <span role="alert" className="ml-2 text-red-400">
              {restoreError}
            </span>
          )}
        </p>
      )}
    </>
  );
}
