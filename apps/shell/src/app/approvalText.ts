/**
 * Lo que la tarjeta de un correo propuesto dice cuando no se puede aprobar desde acá, y el resultado de
 * aprobar. Va aparte de `approvalSecret.ts` para que la pantalla y el hook compartan los textos sin leer
 * la clave.
 */

/** Fuera de la app de escritorio: el navegador y el teléfono no aprueban correos. */
export const APROBACION_DE_ESCRITORIO = "Esto se aprueba desde la app de escritorio.";

/**
 * La clave de aprobación no se puede leer ni crear: el motivo técnico queda en el log del host, y a la
 * persona se le dice dónde mirar.
 */
export const CLAVE_NO_CREADA = "No pude crear la clave de aprobación: mirá el log del host.";

/** La charla viene de otra máquina: la clave está en la máquina donde corre Daimon, y sólo ahí se aprueba. */
export const APROBACION_EN_LA_MAQUINA = "Esto se aprueba desde la app en la máquina donde corre Daimon.";

/**
 * Se cortó la conexión en el pedido de aprobar: no se sabe si el correo salió. La relectura de la
 * propuesta dice cuál es el estado real.
 */
export const CONEXION_CORTADA = "Se cortó la conexión y no sé si salió. Mirá Enviados antes de pedirlo de nuevo.";

/**
 * El resultado de aprobar. `error`: lo que se le dice a la persona (o null si el host lo aceptó).
 * `reintentable`: si Enviar puede volver a usarse. Un corte que la relectura no confirmó como pendiente
 * deja Enviar apagado.
 */
export interface ApproveOutcome {
  error: string | null;
  reintentable: boolean;
}
