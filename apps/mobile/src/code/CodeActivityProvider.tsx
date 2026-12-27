import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Platform } from "react-native";
import { codeActivityNotices, codeRunState, type CodeActivity, type CodeRunState } from "@daimon/core";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";

import { codeClient } from "../bots/client";

/** Cada cuánto se relee mientras algo trabaja, y cuando todo está quieto. */
const BUSY_MS = 8_000;
const IDLE_MS = 30_000;

/** En qué está cada sesión de Código, por id: lo que dibuja el «trabajando» en toda la app. */
const CodeActivityContext = createContext<Record<string, CodeRunState>>({});

// En primer plano también se muestra: si la persona está en otra pantalla, se entera igual.
if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/**
 * Sigue las sesiones de Código de la PC: avisa con una notificación cuando una
 * termina, falla o pide aprobar, y le da a toda la app en qué está cada una. Lee la actividad seguido
 * mientras algo trabaja y cada tanto si no; con la app en segundo plano, Android frena las lecturas y
 * el aviso llega al volver. Con la app cerrada no hay aviso: eso necesita push (FCM).
 *
 * Tocar el aviso abre esa sesión.
 */
export function CodeActivityProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [states, setStates] = useState<Record<string, CodeRunState>>({});
  const previous = useRef<CodeActivity[] | null>(null);
  const asked = useRef(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const read = async () => {
      let next: CodeActivity[];
      try {
        next = await codeClient.fetchActivity();
      } catch (cause) {
        // La PC apagada o fuera de la red: se reintenta en la próxima vuelta, sin molestar.
        console.warn("Daimon: no se pudo leer la actividad de Código:", cause);
        schedule(IDLE_MS);
        return;
      }
      if (!alive) return;
      const notices = codeActivityNotices(previous.current, next);
      previous.current = next;
      setStates(Object.fromEntries(next.map((item) => [item.session_id, codeRunState(item)])));
      const busy = next.some((item) => codeRunState(item) === "working");
      // El permiso se pide la primera vez que algo trabaja: ahí se entiende para qué es.
      if (busy && !asked.current && Platform.OS !== "web") {
        asked.current = true;
        Notifications.requestPermissionsAsync().catch((cause: unknown) => console.warn("Daimon: permiso de avisos:", cause));
      }
      for (const notice of notices) {
        if (Platform.OS === "web") continue;
        Notifications.scheduleNotificationAsync({
          content: { title: notice.title, body: notice.body, data: { sessionId: notice.sessionId } },
          trigger: null,
        }).catch((cause: unknown) => console.warn("Daimon: no se pudo avisar:", cause));
      }
      schedule(busy ? BUSY_MS : IDLE_MS);
    };

    const schedule = (ms: number) => {
      if (!alive) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void read(), ms);
    };

    void read();
    // Al volver a primer plano se lee enseguida: lo que terminó mientras tanto se avisa ya.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        if (timer) clearTimeout(timer);
        void read();
      }
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return;
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const sessionId = response.notification.request.content.data?.sessionId;
      if (typeof sessionId === "string" && sessionId) {
        router.push({ pathname: "/codigo/[session]", params: { session: sessionId } });
      }
    });
    return () => subscription.remove();
  }, [router]);

  const value = useMemo(() => states, [states]);
  return <CodeActivityContext.Provider value={value}>{children}</CodeActivityContext.Provider>;
}

/** En qué está una sesión de Código según la última lectura (`undefined` si no se sabe). */
export function useCodeSessionState(sessionId: string): CodeRunState | undefined {
  return useContext(CodeActivityContext)[sessionId];
}
