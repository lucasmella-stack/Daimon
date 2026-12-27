import { useEffect, useState } from 'react';

import { hostHeaders } from '../../app/http';
import { describeHardware, type Hardware } from '../../app/hardwareText';
import { LOCAL_HOST_BASE_URL } from '../../voice/endpoints';
import { Group, Row } from '../ui/panel';

/**
 * "Tu cerebro local" en el primer arranque (etapa 4 del recorrido de Ajustes): la
 * máquina y el modelo que corre en ella. Sólo se muestra, no se elige: instalar o
 * cambiar de modelo es del instalador y de Cerebro → Modelos (la descarga del host
 * está desactualizada, ver el plan del 17/10).
 */
export function LocalBrainInfo({ modelLabel }: { modelLabel: string }) {
  const [hardware, setHardware] = useState<Hardware | null | 'sin-host'>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${LOCAL_HOST_BASE_URL}/health`, { headers: hostHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { hardware?: Hardware } | null) => {
        if (alive) setHardware(body?.hardware ?? 'sin-host');
      })
      .catch(() => {
        if (alive) setHardware('sin-host');
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <Group label="Tu cerebro local">
      <Row title={modelLabel} description="El modelo que corre en esta máquina, si lo instalaste; lo de la nube es opcional. Se cambia en Cerebro → Modelos." />
      <Row
        title="Tu máquina"
        description={
          hardware === null
            ? 'Mirando qué tiene…'
            : hardware === 'sin-host'
              ? 'No se pudo leer: Daimon todavía está arrancando.'
              : describeHardware(hardware)
        }
      />
    </Group>
  );
}
