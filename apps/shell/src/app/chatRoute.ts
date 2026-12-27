// Los modos del chat viven en el core: el Cerebro del teléfono los ofrece igual.
export { CHAT_ROUTE_LABELS, chatRouteOptions } from "@daimon/core";
import type { EscalationMode } from "../hooks/useHost";

export interface ChatRouteOption {
  value: EscalationMode;
  label: string;
}
