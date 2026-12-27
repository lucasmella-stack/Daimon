/**
 * Daimon presente: el mismo monitor en la pantallita flotante, en su copia
 * dentro de la app, en Ideas y en Ayuda. Un solo tamaño, para que sacar a Daimon
 * no lo cambie de escala (pedido de Lucas, 5/10/2026; ver
 * «daimon-acompanante»).
 */
export const PRESENCE_MONITOR_SIZE = 72;

/**
 * En modo chat la pantallita vive en un bloque a la izquierda y el panel se
 * despliega pegado. El Rust estira la ventana con este mismo número
 * (`layout.rs`, `SCREEN_CHAT_ORB_BLOCK`): si cambia uno, cambia el otro.
 */
export const CHAT_ORB_BLOCK = PRESENCE_MONITOR_SIZE + 54;

/**
 * Lo que mide la ventana de la pantallita cuando sólo está Daimon con sus dos
 * botones al costado. El Rust la crea con este mismo número (`layout.rs`,
 * `SCREEN_COMPACT_SIZE`).
 */
export const SCREEN_COMPACT_SIZE = 172;
