import { Group, Row } from "../ui/panel";

import { isTauriRuntime } from "../../app/embeddedBrowser";
import type { ApprovedKeys } from "../../hooks/useShortcutsState";

function ShortcutRow({ label, help, keyText }: { label: string; help: string; keyText: string | null }) {
  return (
    <Row title={label} help={help}>
      {keyText ? (
        <kbd className="rounded border border-edge bg-field px-2 py-1 font-mono text-2xs tracking-wide text-ink-muted">
          {keyText}
        </kbd>
      ) : (
        <span className="text-2xs text-ink-faint">sin aprobar</span>
      )}
    </Row>
  );
}

/**
 * Los atajos de verdad: los tres que el sistema aprueba por su portal (`shortcuts.rs`), con
 * la tecla que quedó. Se leen, no se editan acá: las teclas las guarda GNOME. Sólo en la app
 * de escritorio; en el navegador no hay atajos globales.
 */
export function ShortcutsSection({ keys }: { keys: ApprovedKeys }) {
  if (!isTauriRuntime()) return null;
  return (
    <Group
      label="Atajos"
      hint={keys.failed ? `El sistema no los aprobó (${keys.failed}). Se vuelven a pedir al abrir Daimon.` : undefined}
    >
      <ShortcutRow
        label="Hablarle"
        help="Mantenela apretada y hablá; al soltar, se lo manda."
        keyText={keys.talk}
      />
      <ShortcutRow label="Escribirle" help="Abre la caja para escribirle, estés donde estés." keyText={keys.write} />
      <ShortcutRow
        label="Señalarle algo"
        help="Prende la estela: dibujá con el mouse lo que querés mostrarle. Si está guardado, primero lo trae."
        keyText={keys.toggle}
      />
    </Group>
  );
}
