export type WindowKind = { kind: 'main' } | { kind: 'screen' } | { kind: 'session'; sessionId: string };

/**
 * Qué ventana de la app es esta, según su URL: la principal, la pantallita
 * (`?window=screen`) o la de una sesión de Código (`?window=session&session=<id>`,
 * la abre "Nueva ventana" en el menú de la sesión).
 */
export function windowFromSearch(search: string): WindowKind {
  const params = new URLSearchParams(search);
  const window = params.get('window');
  if (window === 'screen') return { kind: 'screen' };
  const sessionId = params.get('session')?.trim();
  if (window === 'session' && sessionId) return { kind: 'session', sessionId };
  return { kind: 'main' };
}
