import { useEffect, useState } from "react";
import type { CodeSession } from "@daimon/core";
import { usePathname, useRouter } from "expo-router";

import { codeClient } from "../bots/client";
import { useDaimonChatContext } from "../daimon/DaimonChatProvider";
import type { BrainSection } from "../brain/sections";
import { DaimonPanel } from "./DaimonPanel";
import { SettingsPanel } from "./SettingsPanel";

/**
 * El panel lateral de toda la app, el mismo desde la charla de Daimon y desde una sesión de Código
 * (en la sesión, el botón de menú en lugar de volver). Lee las sesiones al abrirse,
 * marca lo que se está mirando (la charla o la sesión) y lleva a cada lugar. Desde una sesión, abrir
 * una charla vuelve a la pantalla de Daimon con esa charla.
 */
export function AppPanel({
  open,
  onClose,
  activeSessionId = null,
  activeBrain = null,
}: {
  open: boolean;
  onClose: () => void;
  /** La sesión de Código que se está mirando, para marcarla en la pestaña Editor. */
  activeSessionId?: string | null;
  /** La sección del Cerebro que se está mirando, para marcarla en la pestaña Cerebro. */
  activeBrain?: BrainSection | null;
}) {
  const { chat } = useDaimonChatContext();
  const router = useRouter();
  const pathname = usePathname();
  const [sessions, setSessions] = useState<CodeSession[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const onDaimon = pathname === "/";

  // Las sesiones de Código se leen al abrir el panel: así está al día cada vez que se mira.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    codeClient
      .fetchSessions()
      .then((list) => {
        if (!alive) return;
        setSessions(list);
        setSessionsError(null);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setSessions([]);
        setSessionsError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [open]);

  // A la charla de Daimon: si ya se está ahí no se apila otra pantalla.
  const toDaimon = () => {
    if (!onDaimon) router.navigate("/");
  };

  return (
    <>
      {open && (
        <DaimonPanel
          chats={chat.chats}
          sessions={sessions}
          sessionsError={sessionsError}
          // Lo marcado es lo que se está mirando: la charla en Daimon, la sesión en Código.
          activeId={onDaimon ? chat.activeId : null}
          activeSessionId={activeSessionId}
          onOpen={(chatId) => {
            chat.open(chatId);
            toDaimon();
          }}
          onOpenSession={(sessionId) => {
            if (sessionId === activeSessionId) return;
            if (activeSessionId) router.replace({ pathname: "/codigo/[session]", params: { session: sessionId } });
            else router.push({ pathname: "/codigo/[session]", params: { session: sessionId } });
          }}
          onNew={() => {
            chat.startNew();
            toDaimon();
          }}
          onProjects={() => router.push("/proyectos")}
          onOpenBot={(thread) => router.push({ pathname: "/chat/[thread]", params: { thread } })}
          onNewSession={(repo) => router.push({ pathname: "/codigo/nueva", params: repo ? { repo } : {} })}
          onSettings={() => setSettingsOpen(true)}
          onClosed={onClose}
          activeBrain={activeBrain}
          onOpenBrain={(section) => {
            if (section === activeBrain) return;
            // Desde otra sección se reemplaza: el «volver» no recorre todo el Cerebro.
            if (activeBrain) router.replace({ pathname: "/cerebro/[seccion]", params: { seccion: section } });
            else router.push({ pathname: "/cerebro/[seccion]", params: { seccion: section } });
          }}
        />
      )}
      {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
    </>
  );
}
