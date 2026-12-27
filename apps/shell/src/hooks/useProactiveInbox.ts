import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { DEFAULT_PENDING_TASKS } from "../app/defaults";
import { fetchJson } from "../app/http";
import type { ProactiveNotification } from "../app/proactive";
import type { PendingTask, ProposalTypeId } from "../app/settingsTypes";
import type { ShellView } from "../components/ShellSidebar";
import type { ChatHookResult } from "./useChat";
import type { RunTurn } from "./useVoiceOrchestration";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";
import { actuarTraje, type TrajePapelId } from "../app/trajeApi";
import { messageOf } from "../app/errorText";

/** Cómo se nombra cada papel del traje en la burbuja. */
const PAPEL_DICHO: Record<TrajePapelId, string> = {
  charla: "la charla",
  codigo: "el código",
  capturas: "las capturas",
  imagenes: "las imágenes",
};
/** Lo que se hizo queda a la vista un rato aunque el aviso original ya vencía. */
const AVISO_HECHO_DURA_MS = 2 * 60_000;
/** Cuántos avisos se juntan a la vez: los más viejos se caen. */
const MAX_AVISOS = 6;

/** El pedido al modelo para trabajar una propuesta: nunca puede decir que la hizo. */
export function pedidoDePropuesta(title: string, description: string): string {
  return (
    `Trabajá sobre esta propuesta real: ${title}. Contexto: ${description} ` +
    "Es una revisión o un plan: no ejecutaste cambios del sistema ni borraste archivos. " +
    "No afirmes que completaste nada. Entregá el análisis y el próximo paso verificable."
  );
}

interface ResultadoLimpieza {
  deleted_files: number;
  freed_bytes: number;
  summary: string;
}

function ejecutarLimpieza(): Promise<ResultadoLimpieza> {
  return fetchJson<ResultadoLimpieza>(`${LOCAL_HOST_BASE_URL}/v1/proposals/execute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "cleanup", confirmed: true }),
    fallbackError: "No pude ejecutar la limpieza de temporales.",
  });
}

interface UseProactiveInboxOptions {
  chat: ChatHookResult;
  runTurn: RunTurn;
  voiceIsListening: boolean;
  /** From voice orchestration: opening a thought drops the user into voice mode. */
  summonVoice: () => void;
  setActiveView: Dispatch<SetStateAction<ShellView>>;
  /** The user controls which proposal types may make a real local change. */
  canExecuteProposal: (type: ProposalTypeId | undefined) => boolean;
  /** Lleva a la charla de un bot. */
  openBot?: (botId: string) => void;
}

export interface ProactiveInboxApi {
  pendingTasks: PendingTask[];
  setPendingTasks: Dispatch<SetStateAction<PendingTask[]>>;
  proactiveNotifications: ProactiveNotification[];
  hasActiveNotification: boolean;
  /** Los avisos se juntan (hasta MAX_AVISOS); uno con el mismo id no se repite. */
  notifyProactive: (notification: ProactiveNotification) => void;
  handleAcceptTask: (taskId: string) => void;
  handleCompleteTask: (taskId: string) => void;
  handleClearTasks: () => void;
  handleDismissProactive: (id: string) => void;
  /** La cruz de la pantallita: no quiero ver los avisos (16/12). */
  handleDismissAllProactive: () => void;
  handleOpenProactive: (id: string) => void;
  /** «Responder» desde la pantallita: el aviso pasa al chat y se contesta ahí, sin mover la app. */
  handleReplyOnScreen: (id: string) => void;
  /**
   * El «sí» de un aviso: en uno del traje le pide la acción al host; en una limpieza la ejecuta;
   * en otra propuesta abre el chat y la trabaja. Cuenta cómo salió.
   */
  handleActProactive: (id: string) => Promise<void>;
}

/**
 * Daimon-initiated work queue: proposed tasks (accept/complete/clear) and the
 * short-lived proactive thought bubbles that expire on their own TTL.
 */
export function useProactiveInbox({
  chat,
  runTurn,
  voiceIsListening,
  summonVoice,
  setActiveView,
  canExecuteProposal,
  openBot,
}: UseProactiveInboxOptions): ProactiveInboxApi {
  const [pendingTasks, setPendingTasks] = useState<PendingTask[]>(DEFAULT_PENDING_TASKS);
  const [proactiveNotifications, setProactiveNotifications] = useState<ProactiveNotification[]>([]);

  useEffect(() => {
    if (proactiveNotifications.length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setProactiveNotifications(current =>
        current.filter(notification => notification.expiresAt > now),
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [proactiveNotifications.length]);

  // Proposal flow: an executable cleanup is carried out by the host and only
  // then marked complete. Advisory tasks open a truthful work session — the
  // model is explicitly forbidden from claiming a system action happened.
  const handleAcceptTask = useCallback((taskId: string) => {
    const task = pendingTasks.find((item) => item.id === taskId);
    if (!task || task.status !== "pending") return;

    setPendingTasks(prev => prev.map(t => t.id === taskId ? { ...t, status: "running" as const } : t));
    setActiveView("chat");
    void (async () => {
      try {
        if (task.proposalType === "cleanup" && task.executable && canExecuteProposal(task.proposalType)) {
          const result = await ejecutarLimpieza();
          setPendingTasks(prev => prev.map(t => t.id === taskId ? { ...t, status: "completed" as const } : t));
          chat.appendAssistantMessage(`Tarea completada: ${result.summary}`);
          return;
        }

        setPendingTasks(prev => prev.map(t => t.id === taskId ? { ...t, status: "accepted" as const } : t));
        await runTurn(pedidoDePropuesta(task.title, task.description), {
          speakReply: false,
          resumeListening: voiceIsListening,
        });
      } catch (error) {
        setPendingTasks(prev => prev.map(t => t.id === taskId ? { ...t, status: "accepted" as const } : t));
        const detail = messageOf(error, "Error desconocido");
        chat.appendAssistantMessage(`No pude ejecutar esta tarea: ${detail}`);
      }
    })();
  }, [canExecuteProposal, chat, pendingTasks, runTurn, setActiveView, voiceIsListening]);

  const handleCompleteTask = useCallback((taskId: string) => {
    setPendingTasks(prev => prev.map(t => t.id === taskId ? { ...t, status: "completed" as const } : t));
  }, []);

  const handleClearTasks = useCallback(() => {
    setPendingTasks([]);
  }, []);

  const handleDismissProactive = useCallback((id: string) => {
    setProactiveNotifications(current => current.filter(notification => notification.id !== id));
  }, []);

  const handleDismissAllProactive = useCallback(() => setProactiveNotifications([]), []);

  const handleOpenProactive = useCallback((id: string) => {
    const notification = proactiveNotifications.find(item => item.id === id);
    if (!notification || notification.type === "task") return;

    chat.appendAssistantMessage(notification.text, { private: notification.private });
    setProactiveNotifications(current => current.filter(item => item.id !== id));
    setActiveView("chat");
    summonVoice();
  }, [chat, proactiveNotifications, setActiveView, summonVoice]);

  const handleReplyOnScreen = useCallback((id: string) => {
    const notification = proactiveNotifications.find(item => item.id === id);
    if (!notification || notification.type === "task") return;

    chat.appendAssistantMessage(notification.text, { private: notification.private });
    setProactiveNotifications(current => current.filter(item => item.id !== id));
  }, [chat, proactiveNotifications]);

  // El aviso que se está por tocar: el callback lo lee sin depender de la lista entera.
  const notificationsRef = useRef(proactiveNotifications);
  notificationsRef.current = proactiveNotifications;

  const handleActProactive = useCallback(async (id: string) => {
    const aviso = notificationsRef.current.find(item => item.id === id);
    if (!aviso || aviso.ocupado) return;
    const cambiar = (cambio: Partial<ProactiveNotification>) =>
      setProactiveNotifications(current =>
        current.map(item => (item.id === id ? { ...item, ...cambio, expiresAt: Date.now() + AVISO_HECHO_DURA_MS } : item)),
      );
    if (aviso.bot) {
      setProactiveNotifications(current => current.filter(item => item.id !== id));
      openBot?.(aviso.bot.id);
      return;
    }
    const propuesta = aviso.propuesta;
    if (propuesta) {
      if (propuesta.type === "cleanup" && propuesta.executable) {
        cambiar({ ocupado: true, text: "Limpiando los temporales…" });
        try {
          const result = await ejecutarLimpieza();
          cambiar({ ocupado: false, propuesta: null, text: `Listo: ${result.summary}` });
        } catch (error) {
          const detalle = messageOf(error, "error desconocido");
          cambiar({ ocupado: false, text: `No pude limpiar: ${detalle}` });
        }
        return;
      }
      // Revisar: se trabaja en el chat, a la vista; el aviso ya cumplió.
      setProactiveNotifications(current => current.filter(item => item.id !== id));
      setActiveView("chat");
      try {
        await runTurn(pedidoDePropuesta(propuesta.title, propuesta.description), {
          speakReply: false,
          resumeListening: voiceIsListening,
        });
      } catch (error) {
        const detalle = messageOf(error, "Error desconocido");
        chat.appendAssistantMessage(`No pude trabajar esta propuesta: ${detalle}`);
      }
      return;
    }
    const ofrece = aviso.traje;
    if (!ofrece) return;
    const papel = PAPEL_DICHO[ofrece.papel];
    cambiar({
      ocupado: true,
      text: ofrece.accion === "recalibrar" ? `Recalibrando ${papel}… puede tardar unos minutos.` : `Reiniciando ${papel}…`,
    });
    try {
      await actuarTraje(ofrece.accion, ofrece.papel);
      cambiar({ ocupado: false, traje: null, text: `Listo: ${ofrece.accion === "recalibrar" ? "recalibré" : "reinicié"} ${papel}.` });
    } catch (error) {
      const detalle = messageOf(error, "error desconocido");
      cambiar({ ocupado: false, text: `No pude ${ofrece.accion} ${papel}: ${detalle}` });
    }
  }, [chat, openBot, runTurn, setActiveView, voiceIsListening]);

  const notifyProactive = useCallback((notification: ProactiveNotification) => {
    setProactiveNotifications(current =>
      current.some(item => item.id === notification.id)
        ? current
        : [...current, notification].slice(-MAX_AVISOS),
    );
  }, []);

  return {
    pendingTasks,
    setPendingTasks,
    proactiveNotifications,
    hasActiveNotification: proactiveNotifications.length > 0,
    notifyProactive,
    handleAcceptTask,
    handleCompleteTask,
    handleClearTasks,
    handleDismissProactive,
    handleDismissAllProactive,
    handleOpenProactive,
    handleReplyOnScreen,
    handleActProactive,
  };
}
