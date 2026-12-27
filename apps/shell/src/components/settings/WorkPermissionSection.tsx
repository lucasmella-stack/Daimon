import { readWorkAsksPermission, saveWorkAsksPermission, useWorkPermissionVersion } from "../../app/workPermission";
import { Row } from "../ui/panel";
import { Switch } from "../ui/Switch";

/**
 * Pedir o no el permiso para cambiar archivos en Work.
 * Apagado, las corridas salen en Auto; igual trabajan en una copia aparte hasta Integrar.
 */
export function WorkPermissionSection() {
  useWorkPermissionVersion();
  const asks = readWorkAsksPermission();
  return (
    <Row
      title="Pedir permiso antes de cambiar archivos"
      help="En Work y en el Editor, al mandar un pedido. Trabaja en una copia aparte: nada llega a tus archivos hasta que toques Integrar."
    >
      <Switch
        checked={asks}
        onChange={() => saveWorkAsksPermission(!asks)}
        aria-label="Pedir permiso antes de cambiar archivos"
      />
    </Row>
  );
}
