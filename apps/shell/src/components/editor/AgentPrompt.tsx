import React, { useRef, useState } from 'react';
import {
  IconArrowUp,
  IconAt,
  IconPaperclip,
  IconPlus,
  IconSlash,
  IconX,
} from '@tabler/icons-react';

import type { AgentAttachment } from '../../app/agentCommands';
import { CONNECTORS, type ConnectorId } from '../../app/connectors';
import { ConnectorIcon } from '../connectors/ConnectorIcon';
import type { ChatModelOption } from '../../app/models';
import type { ProgramId, ProgramOption } from '../../app/programChoice';
import type { TeamOption } from '../../app/teamChoice';
import { ComposerShell } from '../composer/ComposerShell';
import { DictateButton } from '../composer/DictateButton';
import { StopButton } from '../composer/StopButton';
import { RunModeSelect } from './RunModeSelect';
import { Menu, MenuTrigger, type MenuItem } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import type { ChatRoutingMode } from '../../app/chat/payload';
import { ModelSelect } from './ModelSelect';
import { PhotoThumb } from '../composer/PhotoThumb';
import type { PickedElement } from '../../app/pickedElements';
import type { AgentPhoto } from '../../hooks/useAgentPhotos';

interface AgentPromptProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  models: ChatModelOption[];
  modelId: string;
  onSelectModel: (id: string) => void;
  selectedLocalModelId?: string;
  selectedCloudModelId?: string;
  onSelectLocalModel?: (id: string) => void;
  onSelectCloudModel?: (id: string) => void;
  modelMode: ChatRoutingMode;
  onModeChange: (mode: ChatRoutingMode) => void;
  remoteReady?: boolean;
  cloudStatusText?: string;
  onManageModels?: () => void;
  /** El Equipo que ofrece el selector de modelo (ver `ModelSelect`). */
  team?: TeamOption;
  teamSelected?: boolean;
  onSelectTeam?: (selected: boolean) => void;
  programs?: ProgramOption[];
  selectedProgram?: ProgramId | null;
  onSelectProgram?: (program: ProgramId | null) => void;
  onOpenModelSelect?: () => void;
  /** Lo que va a la izquierda de la fila de abajo (la carpeta de una sesión que todavía no arrancó). */
  leading?: React.ReactNode;
  /** Sin él no se ofrecen complementos: no habría quién abra Ajustes. */
  onConnect?: (id: ConnectorId) => void;
  /** Mic = dictation: speech-to-text into the chat, like the chat panel's mic. */
  onDictate?: () => void;
  isDictating?: boolean;
  /** Todavía viene texto dictado: tres puntos en el input. */
  dictationPending?: boolean;
  attachments?: AgentAttachment[];
  onAttachFiles?: (files: FileList) => void;
  onRemoveAttachment?: (id: string) => void;
  /** Las fotos esperan como miniatura (se suben al mandar); tocarlas abre el editor de marcas. */
  photos?: AgentPhoto[];
  onEditPhoto?: (id: string) => void;
  onRemovePhoto?: (id: string) => void;
  onPasteImage?: (file: File) => void;
  /** Lo marcado en el Navegador, con el mismo número que se ve en la página. */
  pickedElements?: PickedElement[];
  onRemovePicked?: (id: string) => void;
  submitting?: boolean;
  /** Con la corrida trabajando, un cuadrado la para (Lucas, 8/11, como Claude). */
  onStop?: () => void;
  /**
   * Lo que se le puede contestar a la corrida (ver `runSuggestions`): se ve en
   * gris en el cuadro vacío, como en Claude, y Tab la acepta.
   */
  suggestion?: string | null;
  onAcceptSuggestion?: () => void;
  feedback?: {
    tone: 'info' | 'success' | 'error';
    text: string;
  } | null;
}

/**
 * El input del editor, minimalista como el de Claude Code: la caja de texto
 * y, abajo, el `+` de contexto, el modelo, el micrófono y —sólo mientras se
 * escribe— la flecha de enviar. Nada más.
 *
 * La carpeta de trabajo ya no se elige acá: vive en el panel Carpeta, que se
 * abre desde la barra del chat.
 */
export function AgentPrompt({
  draft,
  onDraftChange,
  onSubmit,
  models,
  modelId,
  onSelectModel,
  selectedLocalModelId,
  selectedCloudModelId,
  onSelectLocalModel,
  onSelectCloudModel,
  modelMode,
  onModeChange,
  remoteReady,
  cloudStatusText,
  onManageModels,
  team,
  teamSelected,
  onSelectTeam,
  programs,
  selectedProgram,
  onSelectProgram,
  onOpenModelSelect,
  leading,
  onConnect,
  onDictate,
  isDictating = false,
  dictationPending = false,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  photos = [],
  onEditPhoto,
  onRemovePhoto,
  onPasteImage,
  pickedElements = [],
  onRemovePicked,
  submitting = false,
  onStop,
  feedback,
  suggestion = null,
  onAcceptSuggestion,
}: AgentPromptProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const plusAnchorRef = useRef<HTMLDivElement | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const hasDraft = draft.trim().length > 0;

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!hasDraft || submitting) return;
    onSubmit();
  };

  const insertToken = (token: string) => {
    onDraftChange(draft.length === 0 || draft.endsWith(' ') ? `${draft}${token}` : `${draft} ${token}`);
    // Reenfocar el textarea del shell compartido: sin esto el cursor queda en
    // el botón `+` y hay que hacer click de nuevo para seguir escribiendo.
    textareaRef.current?.focus();
  };

  const plusItems: MenuItem[] = [
    {
      id: 'attach',
      label: 'Adjuntar archivo o imagen',
      icon: <IconPaperclip size={14} />,
      onSelect: () => fileRef.current?.click(),
    },
    {
      id: 'mention',
      label: 'Mencionar contexto',
      icon: <IconAt size={14} />,
      onSelect: () => insertToken('@'),
    },
    {
      id: 'module',
      label: 'Invocar módulo',
      icon: <IconSlash size={14} />,
      onSelect: () => insertToken('/'),
    },
    // Debajo, lo que se conecta para trabajar: abre Ajustes en ese complemento.
    ...(onConnect
      ? CONNECTORS.filter((connector) => connector.menu).map((connector, index) => ({
          id: `connect-${connector.id}`,
          label: connector.label,
          icon: <ConnectorIcon id={connector.id} />,
          section: index === 0 ? 'Conexiones' : undefined,
          onSelect: () => onConnect(connector.id),
        }))
      : []),
  ];

  return (
    <div className="flex w-full max-w-2xl flex-col items-center gap-2">
      <ComposerShell
        draft={draft}
        onDraftChange={onDraftChange}
        onSubmit={submit}
        pending={dictationPending}
        placeholder={suggestion ?? 'Planeá, construí — / para módulos, @ para contexto'}
        onTab={() => {
          if (!suggestion || draft.trim() || !onAcceptSuggestion) return false;
          onAcceptSuggestion();
          return true;
        }}
        className="max-w-2xl"
        inline
        textareaRef={textareaRef}
        onPasteImage={onPasteImage}
        above={
          // Adjuntos y feedback viven arriba del textarea, dentro de la misma
          // caja — son del form del editor, no del shell en sí.
          (attachments.length > 0 || photos.length > 0 || pickedElements.length > 0 || feedback) && (
            <div className="flex flex-col gap-2.5">
              {photos.length > 0 && (
                <div className="flex flex-wrap gap-2.5">
                  {photos.map((photo) => (
                    <PhotoThumb
                      key={photo.id}
                      src={photo.src}
                      onEdit={() => onEditPhoto?.(photo.id)}
                      onRemove={() => onRemovePhoto?.(photo.id)}
                    />
                  ))}
                </div>
              )}
              {pickedElements.length > 0 && (
                <ul aria-label="Elementos marcados" className="flex flex-wrap gap-1.5">
                  {pickedElements.map((item, index) => (
                    <li key={item.id} title={item.components[0] ?? item.selector} className="flex h-6 max-w-52 items-center gap-1.5 rounded-md bg-field pl-1 pr-0.5 text-xs text-ink-soft">
                      <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded bg-sky-500 px-1 text-2xs font-semibold text-white">{index + 1}</span>
                      <span className="truncate">{item.label}</span>
                      <button
                        type="button"
                        aria-label={`Quitar ${index + 1}: ${item.label}`}
                        onClick={() => onRemovePicked?.(item.id)}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink"
                      >
                        <IconX size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {attachments.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onRemoveAttachment?.(item.id)}
                      title={`Quitar ${item.name}`}
                      className="max-w-44 truncate rounded-md border border-(--ed-border) bg-(--ed-bg) px-2 py-1 text-2xs text-(--ed-muted)"
                    >
                      {item.kind === 'image' ? '▧' : '≡'} {item.name} ×
                    </button>
                  ))}
                </div>
              )}

              {feedback && (
                <p
                  role={feedback.tone === 'error' ? 'alert' : 'status'}
                  className={`rounded-lg border px-2.5 py-2 text-xs leading-4 ${
                    feedback.tone === 'error'
                      ? 'border-rose-400/30 bg-rose-400/8 text-rose-300'
                      : feedback.tone === 'success'
                        ? 'border-emerald-400/25 bg-emerald-400/8 text-emerald-300'
                        : 'border-(--ed-border) bg-(--ed-bg) text-(--ed-muted)'
                  }`}
                >
                  {feedback.text}
                </p>
              )}
            </div>
          )
        }
        leading={
          // `order-2`: el textarea del shell es `order-1` con `basis-full`,
          // así que ocupa su propio renglón completo. El `+` y las acciones
          // (`order-3`) caen juntos al renglón de abajo — mismo patrón que
          // CreationMenu en el chat (ver ChatComposer.tsx).
          <div ref={plusAnchorRef} className="relative order-2 flex items-center gap-1">
            <input
              ref={fileRef}
              type="file"
              multiple
              className="hidden"
              accept="image/png,image/jpeg,image/webp,text/*,.json,.yaml,.yml,.toml,.py,.ts,.tsx,.js,.jsx,.rs,.go,.java,.c,.cpp,.h,.sql"
              onChange={(event) => {
                if (event.target.files) onAttachFiles?.(event.target.files);
                event.target.value = '';
              }}
            />
            <MenuTrigger
              label="Agregar contexto"
              title="Agregar contexto"
              open={plusOpen}
              morphIcon
              onClick={() => setPlusOpen((v) => !v)}
            >
              <IconPlus size={16} />
            </MenuTrigger>
            <Popover
              open={plusOpen}
              onOpenChange={setPlusOpen}
              anchorRef={plusAnchorRef}
              placement="top-start"
            >
              {/* Sin descripción por fila: cada opción se entiende sola. Se ve
                  hasta GitHub (213 px) y el resto de los complementos, con scroll. */}
              <Menu
                items={plusItems}
                onClose={() => setPlusOpen(false)}
                className="max-h-[213px] w-max overflow-y-auto"
              />
            </Popover>
          </div>
        }
        actions={
          <div className="order-3 ml-auto flex shrink-0 items-center gap-1.5">
            {/* El mismo micrófono que el chat: ícono suelto, sin círculo lleno. */}
            {onDictate && (
              <DictateButton onClick={onDictate} isDictating={isDictating} title="Dictar por voz" />
            )}
            {onStop && <StopButton label="Detener la corrida" onStop={onStop} />}
            {hasDraft && (
              <button
                type="submit"
                disabled={submitting}
                title="Iniciar equipo"
                aria-label="Iniciar equipo"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full eye-key transition hover:opacity-80 disabled:cursor-wait disabled:opacity-45"
              >
                <IconArrowUp size={16} />
              </button>
            )}
          </div>
        }
      />
      {/* Afuera del cuadro, debajo, como en Claude Code (pedido de Lucas, 6/11/2026): el modo, el
          modelo y el esfuerzo. `min-w-0`: la columna es redimensionable y lo que cede es el nombre
          del modelo (ModelSelect lo trunca); el desplegable sube desde acá y tapa el cuadro. */}
      <div className="flex w-full min-w-0 items-center gap-1 px-2">
        {/* A la izquierda, la carpeta mientras la sesión no arrancó; el modo va pegado al modelo
           . */}
        {leading}
        <div className="ml-auto flex min-w-0 shrink items-center gap-1">
          <RunModeSelect />
          <ModelSelect
            models={models}
            selectedId={modelId}
            onSelect={onSelectModel}
            selectedLocalId={selectedLocalModelId}
            selectedCloudId={selectedCloudModelId}
            onSelectLocal={onSelectLocalModel}
            onSelectCloud={onSelectCloudModel}
            mode={modelMode}
            onModeChange={onModeChange}
            remoteReady={remoteReady}
            cloudStatusText={cloudStatusText}
            onManageModels={onManageModels}
            team={team}
            teamSelected={teamSelected}
            onSelectTeam={onSelectTeam}
            programs={programs}
            selectedProgram={selectedProgram}
            onSelectProgram={onSelectProgram}
            onOpen={onOpenModelSelect}
            compact
          />
        </div>
      </div>
    </div>
  );
}
