import { IconCompass, IconHammer } from '@tabler/icons-react';

import { reviewVerdict, roleLabel, teamRole } from '../../app/teamRoles';

/**
 * El sello de quién hizo un paso: el puesto del Equipo (Arquitecto o Peón) y el
 * veredicto si es una revisión. Monocromo, igual en el Chat y en el Editor.
 *
 * Texto suelto, sin recuadro, sin el id interno de un agente que no es del Equipo
 * («native-researcher») y sin el modelo, que ya se eligió en el selector: los dos van en el
 * título, al pasar («estos badges no me gustan nada», «ya está en el dropdown»).
 */
export function AgentBadge({ agentId, model, output = '' }: { agentId: string; model?: string; output?: string }) {
  const role = teamRole(agentId);
  const verdict = reviewVerdict(agentId, output);
  const Icon = role === 'peon' ? IconHammer : IconCompass;
  const parts = [role ? roleLabel(agentId) : '', verdict ?? ''].filter(Boolean);
  const title = model ? `${roleLabel(agentId)} · ${model}` : roleLabel(agentId);
  if (!parts.length) {
    // Fuera del Equipo no hay nada que decir que no esté ya en el título de la tarea.
    return <span data-testid="agent-badge" title={title} className="hidden" />;
  }
  return (
    <span
      data-testid="agent-badge"
      className="inline-flex min-w-0 items-center gap-1 truncate text-(--ed-muted)"
      title={title}
    >
      {role && <Icon size={12} stroke={1.75} aria-hidden className="shrink-0" />}
      <span className="truncate">{parts.join(' · ')}</span>
    </span>
  );
}
