import { jsonHostHeaders } from "../../app/http";
import { LOCAL_HOST_BASE_URL } from "../../voice/endpoints";

export interface AgentRoute {
  intent: string;
  goal: string;
}

// Cheap gate: only pay the intent round-trip when the message plausibly wants an agent.
// Plain chat (the common case) skips straight to onSend.
const AGENT_HINT =
  /\b(navegá|navega|busc[aá]|entr[aá]|abr[ií]|abrila|mostrame la (p[aá]gina|web)|sitio web|internet|google|precio en|comput|pantalla|hac[eé] click|apret[aá]|el repo|los tests|corr[eé] (los )?test|arregl[aá] el|edit[aá] (el|la)|le[eé] el archivo|compil)/i;

/** Asks the host router whether the message should go to an agent; null means plain chat. */
export async function routeMessageToAgent(message: string): Promise<AgentRoute | null> {
  if (!AGENT_HINT.test(message)) return null;
  try {
    const res = await fetch(`${LOCAL_HOST_BASE_URL}/v1/route/intent`, {
      method: "POST",
      headers: jsonHostHeaders(),
      body: JSON.stringify({ message }),
    });
    if (!res.ok) return null;
    const { intent, goal } = (await res.json()) as { intent?: string; goal?: string };
    if (intent && intent !== "chat" && goal) return { intent, goal };
  } catch {
    /* routing down — fall back to plain chat */
  }
  return null;
}
