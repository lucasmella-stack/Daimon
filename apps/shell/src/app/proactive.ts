import type { ProposalTypeId } from './settingsTypes';
import type { TrajePapelId } from './trajeApi';

/** `pc`: un aviso del traje (un motor caído, lento, o que conviene la nube). */
export type ProactiveThoughtType = 'joke' | 'question' | 'task' | 'pc';

/** Lo que ofrece hacer un aviso del traje con un clic (lo decide el traje, nunca el modelo). */
export interface TrajeOfrece {
  accion: 'reiniciar' | 'recalibrar';
  papel: TrajePapelId;
}

/** Una propuesta del escaneo (repos, limpieza, disco, drivers) hecha aviso (16/12). */
export interface PropuestaAviso {
  type: ProposalTypeId;
  title: string;
  description: string;
  /** Hay una acción real que Daimon puede hacer, y la persona le dio permiso. */
  executable: boolean;
}

export interface ProactiveNotification {
  id: string;
  type: ProactiveThoughtType;
  text: string;
  createdAt: number;
  expiresAt: number;
  /** Se armó con datos privados: al pasar al chat entra marcado. */
  private?: boolean;
  /** Sólo en los avisos del traje: lo que se hace al tocar «Sí, hacelo» (`null`: sólo avisa). */
  traje?: TrajeOfrece | null;
  /** Sólo en los avisos de propuestas: qué se hace con «Revisar» o «Sí, limpiá» (`null`: ya se hizo). */
  propuesta?: PropuestaAviso | null;
  /** Un bot terminó o te espera: «Abrir» va a su charla. */
  bot?: { id: string; name: string } | null;
  /** Mientras el traje está haciendo lo pedido, el botón no se vuelve a tocar. */
  ocupado?: boolean;
}

/** Qué hace una opción de un aviso: el «sí», descartarlo o pasarlo al chat. */
export type AccionAviso = 'act' | 'dismiss' | 'open';

/** Una opción de un aviso como dato: así viaja también a la pantallita, que es otra ventana. */
export interface OpcionAviso {
  label: string;
  accion: AccionAviso;
  disabled: boolean;
}

/** Las opciones de cada aviso (Lucas, 15 y 16/12: como en los juegos). */
export function opcionesDeAviso(n: ProactiveNotification): OpcionAviso[] {
  const ocupado = Boolean(n.ocupado);
  const no = (label: string): OpcionAviso => ({ label, accion: 'dismiss', disabled: ocupado });
  const si = (label: string): OpcionAviso => ({ label, accion: 'act', disabled: ocupado });
  if (n.bot) return [si('Abrir'), no('Entendido')];
  if (n.traje) return [si('Sí'), no('No')];
  if (n.propuesta) {
    if (n.propuesta.type === 'cleanup' && n.propuesta.executable) return [si('Sí, limpiá'), no('Ahora no')];
    if (n.propuesta.type === 'repos') return [si('Revisar'), no('Ahora no')];
    return [no('Entendido')];
  }
  if (n.type === 'pc' || n.type === 'task') return [no('Entendido')];
  return [
    { label: 'Responder', accion: 'open', disabled: false },
    { label: 'Descartar', accion: 'dismiss', disabled: false },
  ];
}
