/**
 * Cómo está armada la app del teléfono, para que la Ayuda explique lo que la persona señala (el
 * escritorio tiene su propio mapa, `apps/shell/src/app/help/appMap.ts`: las pantallas no son las mismas).
 */
export const PHONE_APP_MAP = [
  "- Arriba a la izquierda, el botón de menú abre el panel; el mismo botón lo cierra, y se cierra deslizándolo a la izquierda.",
  "- El panel tiene tres pestañas en la misma línea que el menú: Chat, Editor y Cerebro. Abajo, la cuenta de la PC y Ajustes.",
  "- Chat: Crear (charla nueva), Proyectos (documentos para preguntar), los bots y las charlas recientes con Daimon.",
  "- Editor: las sesiones de Código por repo, cada una con su copia de trabajo en la PC; Crear arranca una sesión nueva en un repo ya usado.",
  "- Una sesión de Código tiene arriba el título (tocarlo lo muestra entero, mantenerlo apretado lo renombra) y seis botones: Resumen, Terminal (una consola real de la PC), Cambios, Navegador, Carpeta y Git.",
  "- La caja de Código manda un pedido; abajo se elige la carpeta, el modo (Manual, Plan, Preguntar o Auto) y el modelo o el Equipo. El cuadrado detiene lo que está haciendo.",
  "- Cerebro: el menú Kernel (lo que Daimon sabe siempre y sus módulos), misMEM (la memoria), Modelos (modelos locales, nube, Equipo, modo del chat, CLIs, y voz, transcripción y visión), Conexiones (correo y servicios en grupos, con lo que ya está conectado) y Módulos (en grupos por tema: prender, apagar y crear con el «+» de cada grupo).",
  "- Debajo del menú del Cerebro, el estado de la PC: salud del equipo (CPU, RAM, GPU), lo conectado (modelo local, nube, voz, Whisper, modo del chat) y los dispositivos.",
  "- Lo delicado (claves, conectar cuentas, borrar, probar un proveedor o un CLI) se hace en Daimon, en la PC; el teléfono lo dice en su lugar.",
  "- Ayuda, en el menú del Cerebro: prendida, mantener apretado un botón o una sección lo explica.",
].join("\n");
