import { IconMessageCircle } from "@tabler/icons-react";

/** Daimon ya contestó y el panel está cerrado. Antes era un punto de 12px
 * del mismo azul que todo lo demás: se perdía contra la pantallita. Ahora
 * es un globito de mensaje en ámbar —el color que no usa ningún otro
 * control— y pulsa, que es lo que hace que un aviso se note. */
/** `izquierda`: con avisos esperando, la esquina derecha es del número (16/12). */
export function ScreenUnreadBadge({ izquierda = false }: { izquierda?: boolean } = {}) {
  return (
    <span
      title="Daimon te contestó"
      style={{ left: "50%", top: "50%", transform: `translate(calc(-50% ${izquierda ? "-" : "+"} 36px), calc(-50% - 36px))` }}
      className="crt-led pointer-events-none absolute z-20 flex h-6 w-6 items-center justify-center rounded-lg border border-amber-200/60 bg-amber-400 text-zinc-950 shadow-[0_0_14px_rgba(251,191,36,0.85)]"
    >
      <IconMessageCircle size={13} stroke={2.4} />
    </span>
  );
}
