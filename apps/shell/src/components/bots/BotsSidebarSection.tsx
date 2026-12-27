import { useState, type ReactNode } from "react";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";

import { CREATOR_NAME, CREATOR_THREAD, type Bot } from "../../app/botsApi";
import { loadFromStorage, saveToStorage } from "../../app/storage";
import { BrandMark } from "../BrandMark";
import { BotsIcon } from "../icons/BotsIcon";
import { BotAvatar } from "./BotAvatar";
import { BotSidebarRow } from "./BotSidebarRow";

const COLLAPSED_KEY = "daimon.sidebar.bots.collapsed";

interface BotsSidebarSectionProps {
  bots: Bot[];
  archived: Bot[];
  /** Cómo se llama el creador, según el host. Sin dato todavía, el nombre de siempre. */
  creatorName?: string;
  /** El hilo abierto (un bot o el del creador), si la vista de bots es la que se está mirando. */
  activeThread: string | null;
  /** La barra lateral está plegada: sólo caben las caras. */
  collapsed: boolean;
  /** Abre un hilo: el id de un bot, o `CREATOR_THREAD`. */
  onSelect: (threadId: string) => void;
  onArchive?: (botId: string) => Promise<void>;
  onRestore?: (botId: string) => Promise<void>;
  /** Borra un bot para siempre; devuelve el motivo si no se pudo. */
  onDelete?: (botId: string) => Promise<string | null>;
}

/**
 * La sección Bots de la barra lateral, entre Proyectos y Recientes. Lleva su
 * encabezado, como Recientes, y adentro primero el creador (Mr. Bot Boss: con él
 * se piden los demás) y después cada bot con su monitor y su nombre. La lista se
 * pliega desde el encabezado y recuerda cómo quedó. Los archivados van al final,
 * apagados: se pueden abrir para leer su charla y restaurarlos.
 */
export function BotsSidebarSection({
  bots,
  archived,
  creatorName = CREATOR_NAME,
  activeThread,
  collapsed,
  onSelect,
  onArchive,
  onRestore,
  onDelete,
}: BotsSidebarSectionProps) {
  const [folded, setFolded] = useState<boolean>(() => loadFromStorage<boolean>(COLLAPSED_KEY, false));
  // El creador lleva la cara de Daimon, la que se eligió en Ajustes.
  const creatorFace = (size: string) => <BrandMark className={`${size} shrink-0 object-contain`} />;

  if (collapsed) {
    const face = (threadId: string, name: string, picture: ReactNode) => (
      <button
        key={threadId}
        type="button"
        onClick={() => onSelect(threadId)}
        title={name}
        aria-label={name}
        aria-current={activeThread === threadId ? "page" : undefined}
        className={`flex w-full items-center justify-center rounded-lg py-1.5 transition ${
          activeThread === threadId ? "bg-edge" : "hover:bg-edge"
        }`}
      >
        {picture}
      </button>
    );
    return (
      <div className="space-y-0.5">
        {face(CREATOR_THREAD, creatorName, creatorFace("h-[22px] w-[22px]"))}
        {bots
          .slice(0, 6)
          .map((bot) => face(bot.id, bot.name, <BotAvatar eyeStyle={bot.eye_style} shellColor={bot.shell_color} size={22} />))}
      </div>
    );
  }

  const toggle = () => {
    setFolded((current) => {
      saveToStorage(COLLAPSED_KEY, !current);
      return !current;
    });
  };

  const botRow = (bot: Bot) => (
    <BotSidebarRow
      key={bot.id}
      name={bot.name}
      picture={<BotAvatar eyeStyle={bot.eye_style} shellColor={bot.shell_color} size={20} />}
      at={bot.last_at}
      active={activeThread === bot.id}
      dimmed={bot.archived}
      unread={bot.unread ?? 0}
      archived={bot.archived}
      onSelect={() => onSelect(bot.id)}
      actions={{
        onArchive: onArchive && (() => onArchive(bot.id)),
        onRestore: onRestore && (() => onRestore(bot.id)),
        onDelete: onDelete && (() => onDelete(bot.id)),
      }}
    />
  );

  return (
    <div>
      <div className="group/bots flex items-center pr-2">
      {/* El encabezado de la sección, con la forma del de Recientes; además pliega la lista. */}
      <button
        type="button"
        onClick={toggle}
        aria-label="Lista de bots"
        aria-expanded={!folded}
        // La letra de «Fijados ⌄» y «Recientes ⌄» del chat (Lucas, 8/11, como Claude); conserva la
        // cara de Daimon, que eligió para los bots.
        className="flex items-center gap-1.5 px-3 py-1 text-xs text-ink-faint transition hover:text-ink-muted"
      >
        <BotsIcon size={13} />
        Bots
        {folded ? <IconChevronRight size={12} /> : <IconChevronDown size={12} />}
      </button>
      </div>
      {!folded && (
        <div className="space-y-0.5">
          {/* El creador no se archiva ni se borra: con él se piden los demás. */}
          <BotSidebarRow
            name={creatorName}
            picture={creatorFace("h-5 w-5")}
            at=""
            active={activeThread === CREATOR_THREAD}
            onSelect={() => onSelect(CREATOR_THREAD)}
          />
          {bots.map(botRow)}
          {archived.length > 0 && (
            <>
              <p className="px-3 pb-0.5 pt-2 text-2xs text-ink-faint">Archivados</p>
              {archived.map(botRow)}
            </>
          )}
        </div>
      )}
    </div>
  );
}
