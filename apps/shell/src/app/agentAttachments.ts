import type { AgentAttachment } from './agentCommands';
import { fetchJson } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints';

/** Sube un archivo al contexto del agente; el host devuelve su id para la corrida. */
export function uploadAttachment(file: File): Promise<AgentAttachment> {
  const body = new FormData();
  body.append('file', file);
  body.append('tenant_id', 'personal');
  return fetchJson<AgentAttachment>(`${LOCAL_HOST_BASE_URL}/v1/agent-context/attachments`, { method: 'POST', body });
}
