import { useEffect } from "react";

import { notify } from "../app/notify";

/**
 * Lo que falló al dictar o al hablar, como aviso. Antes era una tarjeta arriba de todo en la Charla: en
 * una larga no se veía, se quedaba pegada aunque siguieras escribiendo, y en Código o en un bot no salía.
 */
export function useVoiceErrorNotice(error: string | null): void {
  useEffect(() => {
    if (error) notify(error, "error");
  }, [error]);
}
