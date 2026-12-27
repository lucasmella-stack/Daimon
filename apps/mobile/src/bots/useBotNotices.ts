import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { botNotices, type Bot } from "@daimon/core";
import * as Notifications from "expo-notifications";
import { usePathname, useRouter } from "expo-router";

let asked = false;

/** Pide el permiso de avisos, una vez por arranque: al escribirle a un bot, que es cuando se entiende. */
export function askForNotices(): void {
  if (asked || Platform.OS === "web") return;
  asked = true;
  Notifications.requestPermissionsAsync().catch((cause: unknown) => console.warn("Daimon: permiso de avisos:", cause));
}

/**
 * Avisa cuando un bot terminó o espera a la persona, si tiene las notificaciones
 * prendidas y no se está mirando su charla. Sale de comparar dos lecturas de la lista: con la app en
 * segundo plano Android las frena y el aviso llega al volver. Tocarlo abre su charla.
 */
export function useBotNotices(bots: Bot[] | null): void {
  const router = useRouter();
  const pathname = usePathname();
  const previous = useRef<Bot[] | null>(null);
  const path = useRef(pathname);
  path.current = pathname;

  useEffect(() => {
    if (!bots) return;
    const open = AppState.currentState === "active" ? (/^\/chat\/([^/]+)$/.exec(path.current)?.[1] ?? null) : null;
    const notices = botNotices(previous.current, bots, open);
    previous.current = bots;
    if (Platform.OS === "web") return;
    for (const notice of notices) {
      Notifications.scheduleNotificationAsync({
        content: { title: notice.title, body: notice.body, data: { botId: notice.botId } },
        trigger: null,
      }).catch((cause: unknown) => console.warn("Daimon: no se pudo avisar:", cause));
    }
  }, [bots]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const botId = response.notification.request.content.data?.botId;
      if (typeof botId === "string" && botId) router.navigate({ pathname: "/chat/[thread]", params: { thread: botId } });
    });
    return () => subscription.remove();
  }, [router]);
}
