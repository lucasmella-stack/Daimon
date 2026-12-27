import type { AgentKernelApi } from '../../hooks/useAgentKernel';

/**
 * Trae una sesión al frente y mueve el Editor a SU carpeta; una sin carpeta definida deja la actual
 * como está. Lo comparten la lista y las pestañas del modo Argos.
 */
export function openSession(
  kernel: Pick<AgentKernelApi, 'selectSession' | 'sessions'>,
  onEditorWorkspaceChange: (workspace: string) => void,
  id: string,
): void {
  kernel.selectSession(id);
  const workspace = kernel.sessions.find((session) => session.id === id)?.workspace;
  if (workspace !== undefined) onEditorWorkspaceChange(workspace);
}
