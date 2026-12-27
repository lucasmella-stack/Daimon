const PUFFS = [0, 1, 2, 3, 4];

/** Hablando normal el micrófono da entre 0,02 y 0,2: la raíz levanta lo bajo para que se note. */
export function smokeStrength(level: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, level) * 4));
}

/**
 * El humo que asoma por debajo del recuadro mientras entra tu voz (Lucas, 20/12 y 22/12): casi nada
 * en silencio y crece al hablar. Con el micrófono cerrado no existe. Sólo mueve transform y opacidad
 * de manchas ya pintadas, sin `filter: blur`, que en WebKitGTK se paga en cada cuadro.
 */
export function VoiceSmoke({ active, level }: { active: boolean; level: number }) {
  if (!active) return null;
  const strength = smokeStrength(level);
  return (
    <div aria-hidden="true" data-voice-smoke className="voice-smoke">
      <div
        className="voice-smoke-body"
        style={{ opacity: 0.22 + strength * 0.78, transform: `scaleY(${(0.55 + strength * 0.45).toFixed(3)})` }}
      >
        {PUFFS.map((puff) => (
          <span key={puff} className="voice-smoke-puff" />
        ))}
      </div>
    </div>
  );
}
