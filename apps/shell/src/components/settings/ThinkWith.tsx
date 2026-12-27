import { useEffect, useRef, useState } from 'react';

import { canDownloadModel, downloadVerb, gb, hardwareLine, MODEL_CATALOG_POLL_MS, modelStatusLine } from '@daimon/core';

import { errorText } from '../../app/errorText';
import { logger } from '../../app/logger';
import { getModelCatalog, startModelDownload, useModel as requestModelUse, type ModelCatalog } from '../../app/modelCatalogApi';
import { Button, Group, Row } from '../ui/panel';
import { Segmented } from '../ui/Segmented';

export type Thinks = 'cloud' | 'pc';

const OPTIONS: { value: Thinks; label: string }[] = [
  { value: 'cloud', label: 'Nube' },
  { value: 'pc', label: 'En mi PC' },
];

/** El modelo de «En mi PC»: el que está en uso, el que se está bajando o el que conviene en este equipo. */
function localModel(catalog: ModelCatalog) {
  const { models, recommended } = catalog;
  return (
    models.find((model) => model.active) ??
    models.find((model) => model.download && model.download.status !== 'complete') ??
    models.find((model) => model.id === recommended) ??
    null
  );
}

/**
 * Con qué piensa Daimon, en el primer arranque. La nube no baja nada: la clave se pone al terminar el
 * recorrido, en Cerebro → Modelos. En la PC, el modelo se baja acá y queda en uso solo. Pregunta por el
 * catálogo hasta que el host conteste: recién abierto, todavía está arrancando.
 */
export function ThinkWith({ value, onChange }: { value: Thinks | null; onChange: (value: Thinks) => void }) {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const alive = useRef(true);

  const model = catalog ? localModel(catalog) : null;
  const running = model?.download?.status === 'running';
  const switching = catalog?.switch?.state === 'cambiando';
  const waiting = !catalog || running || switching;

  useEffect(() => {
    alive.current = true;
    const read = () =>
      getModelCatalog()
        .then((loaded) => {
          if (alive.current) setCatalog(loaded);
        })
        .catch((cause: unknown) => logger.debug('El catálogo de modelos todavía no contesta:', cause));
    if (!catalog) void read();
    const timer = waiting ? window.setInterval(() => void read(), MODEL_CATALOG_POLL_MS) : null;
    return () => {
      alive.current = false;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [catalog, waiting]);

  // Con un modelo ya en uso (o bajando) la elección está hecha: es la PC.
  const alreadyLocal = value === null && Boolean(model?.active || running);
  useEffect(() => {
    if (alreadyLocal) onChange('pc');
  }, [alreadyLocal, onChange]);

  const canDownload = model ? canDownloadModel(model) && !running : false;
  const canUse = model ? model.usable && !model.active && !running && !switching : false;
  const picked = value ?? 'cloud';

  /** Bajarlo (y que quede en uso) o, si ya está bajado, ponerlo en uso. */
  const start = async () => {
    if (!model) return;
    setFailure(null);
    setAsking(true);
    onChange('pc');
    try {
      await (canDownload ? startModelDownload(model.id, { use: true }) : requestModelUse(model.id));
      // Ponerlo en uso reinicia el host: si justo no contesta no es una falla, se vuelve a preguntar.
      const loaded = await getModelCatalog().catch(() => null);
      if (alive.current) setCatalog(loaded);
    } catch (cause) {
      if (alive.current) setFailure(errorText(cause));
    } finally {
      if (alive.current) setAsking(false);
    }
  };

  const problem = failure ?? model?.download?.error ?? (catalog?.switch?.state === 'error' ? catalog.switch.error : null);
  return (
    <Group
      label="Con qué piensa"
      help="Nube: usa tu clave de un proveedor y lo que preguntes va a ese proveedor. En mi PC: baja un modelo y no sale nada de tu máquina. Se cambia cuando quieras en Cerebro → Modelos."
    >
      <div className="px-4 py-3">
        <Segmented aria-label="Con qué piensa" value={picked} options={OPTIONS} onChange={onChange} onReselect={onChange} />
      </div>
      {picked === 'pc' && catalog && (
        <Row
          title={model?.name ?? 'Ningún modelo entra en este equipo'}
          help={hardwareLine(catalog.hardware)}
          description={model ? modelStatusLine(model, false, switching) : undefined}
        >
          {model && (canDownload || canUse) && (
            <Button
              variant="secondary"
              disabled={asking}
              aria-label={`${canDownload ? downloadVerb(model) : 'Usar'} ${model.name}`}
              onClick={() => void start()}
            >
              {canDownload ? `${downloadVerb(model)} · ${gb(model.disk_gb)}` : 'Usar'}
            </Button>
          )}
        </Row>
      )}
      {picked === 'pc' && problem && (
        <p role="alert" className="px-4 pb-3 text-xs text-rose-300">
          {problem}
        </p>
      )}
    </Group>
  );
}
