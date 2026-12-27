import { Slot } from "expo-router";

/**
 * La pestaña Daimon ocupa toda la pantalla: ya no hay barra de abajo. Los bots viven
 * en el panel, entre Proyectos y Recientes, como en la barra del escritorio. La charla vive en la raíz
 * (`DaimonChatProvider` en `app/_layout.tsx`): el panel la usa también desde una sesión de Código.
 */
export default function TabsLayout() {
  return <Slot />;
}
