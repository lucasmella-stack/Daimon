import { useCallback, useEffect, useRef, useState } from "react";
import { IconCode, IconEye, IconMessage, IconPlayerPause, IconTextScan2, IconX } from "@tabler/icons-react";

import { canDownloadModel, downloadVerb, gb, hardwareLine, MODEL_BRAND, MODEL_CATALOG_MAX_MISSES, MODEL_CATALOG_POLL_MS, modelHelp, modelStatusLine } from "@daimon/core";

import { errorText } from "../../app/errorText";
import { logger } from "../../app/logger";
import {
  cancelModelDownload,
  getModelCatalog,
  pauseModelDownload,
  startModelDownload,
  useModel as requestModelUse,
  type CatalogModel,
  type ModelCapability,
  type ModelCatalog,
  type ModelFit,
} from "../../app/modelCatalogApi";
import { partMaker } from "../../app/modelBrands";
import { ModelBrandIcon } from "../icons/ModelBrandIcon";
import { HelpHint } from "../ui/HelpHint";
import { Button, GroupLabel } from "../ui/panel";
import { ProviderLogo } from "./ProviderLogo";

/** El color va en el punto, nunca en el texto. */
const FIT_DOT: Record<ModelFit, string> = {
  entra: "bg-emerald-500",
  "entra justo": "bg-amber-500",
  "no entra": "bg-slate-400",
};

/**
/**
 * Cuánto se espera a un cambio de modelo. El host se reinicia y deja de contestar un rato: ahí no
 * contestar es lo esperado, no una caída, así que el tope es de tiempo y no de lecturas fallidas.
 */
const SWITCH_WAIT_MS = 5 * 60_000;

/**
 * Lo que sabe hacer un modelo, con los íconos que se usan en todos lados para eso (Lucas, 28/11:
 * «prefiero que estén descritas con iconos… visión, un ojo»). El nombre va en el título y para
 * quien usa lector de pantalla.
 */
const CAPABILITY: Record<ModelCapability, { label: string; Icon: typeof IconEye }> = {
  chat: { label: "Conversa", Icon: IconMessage },
  images: { label: "Ve imágenes", Icon: IconEye },
  captures: { label: "Lee el texto de capturas", Icon: IconTextScan2 },
  code: { label: "Programa", Icon: IconCode },
};
const CAPABILITY_ORDER: ModelCapability[] = ["chat", "images", "captures", "code"];

/**
 * De qué modelos está hecho un conjunto (Daimon-O): el logo del autor de cada uno, en el orden en
 * que el host los nombra. El nombre de
 * cada modelo va en el cartelito del logo; uno sin autor conocido no se dibuja, y sigue en el «?».
 */
function ModelParts({ model }: { model: CatalogModel }) {
  const parts = (model.parts ?? []).flatMap((name) => {
    const maker = partMaker(name);
    return maker ? [{ name, maker }] : [];
  });
  if (parts.length === 0) return null;
  return (
    <ul data-model-parts aria-label={`Modelos que trae ${model.name}`} className="flex shrink-0 items-center gap-1.5">
      {parts.map(({ name, maker }) => {
        const label = `${name}, de ${maker.name}`;
        return (
          <li key={name} title={label} aria-label={label} className="flex">
            <ProviderLogo provider={maker} size={15} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Cerebro → Modelos: los modelos locales, si entran en esta máquina y su descarga (24/11). El
 * host mide la placa, la RAM y el disco y evalúa cada modelo del catálogo; el motivo va en el
 * cartelito. «Descargar» lo baja del repo de su autor, se puede pausar y reanudar, y el host
 * verifica la huella de cada archivo al terminar. Con un host anterior, la sección no se dibuja.
 */
export function LocalModelTiles() {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string } | null>(null);
  /** El modelo con un pedido en vuelo: sus botones esperan, para no mandar dos órdenes encimadas. */
  const [pending, setPending] = useState<string | null>(null);
  /** El modelo al que se está cambiando, y desde cuándo (para no esperar para siempre). */
  const [switching, setSwitching] = useState<{ id: string; since: number } | null>(null);
  const switchingRef = useRef(false);
  switchingRef.current = switching !== null;
  const alive = useRef(true);
  /** Lecturas seguidas que fallaron: con el host caído, seguir preguntando cada segundo y medio no sirve. */
  const misses = useRef(0);
  const [unreachable, setUnreachable] = useState(false);
  /** La primera lectura falló: un host anterior no tiene catálogo y la sección no se dibuja. */
  const [missing, setMissing] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const loaded = await getModelCatalog();
      // Una respuesta que llega después de salir de la pantalla no toca nada.
      if (!alive.current) return;
      misses.current = 0;
      setMissing(false);
      setUnreachable(false);
      setCatalog(loaded);
    } catch (cause) {
      logger.warn("No se pudo leer el catálogo de modelos locales:", cause);
      // Cambiando de modelo el host se reinicia: que no conteste es lo esperado, no una caída.
      if (switchingRef.current) return;
      if (alive.current) setMissing(true);
      misses.current += 1;
      if (alive.current && misses.current >= MODEL_CATALOG_MAX_MISSES) setUnreachable(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  const downloading = catalog?.models.some((model) => model.download?.status === "running") ?? false;
  useEffect(() => {
    if (!downloading || unreachable) return;
    const timer = window.setInterval(() => void refresh(), MODEL_CATALOG_POLL_MS);
    return () => window.clearInterval(timer);
  }, [downloading, unreachable, refresh]);

  // Un cambio pedido desde otra ventana (o antes de entrar acá) también se ve cambiando.
  const hostSwitch = catalog?.switch ?? null;
  useEffect(() => {
    if (hostSwitch?.state === "cambiando") setSwitching((current) => current ?? { id: hostSwitch.to, since: Date.now() });
  }, [hostSwitch?.state, hostSwitch?.to]);

  // Mientras cambia se sigue preguntando aunque el host no conteste: se está reiniciando.
  useEffect(() => {
    if (!switching) return;
    const timer = window.setInterval(() => {
      if (Date.now() - switching.since > SWITCH_WAIT_MS) {
        setSwitching(null);
        setFailure({ id: switching.id, text: "El cambio tardó demasiado." });
        return;
      }
      void refresh();
    }, MODEL_CATALOG_POLL_MS);
    return () => window.clearInterval(timer);
  }, [switching, refresh]);

  // El cambio termina cuando el host, ya de vuelta, dice cómo salió.
  useEffect(() => {
    if (!switching || !hostSwitch || hostSwitch.to !== switching.id || hostSwitch.state === "cambiando") return;
    setSwitching(null);
    if (hostSwitch.state === "error") setFailure({ id: switching.id, text: hostSwitch.error ?? "No se pudo cambiar de modelo." });
  }, [switching, hostSwitch]);

  if (!catalog) {
    if (missing) return null;
    // El host mide el equipo y recorre la carpeta de modelos: tarda. El lugar queda tomado desde
    // el primer dibujo, para que la fila no aparezca de golpe empujando lo de abajo (Lucas, 25/11:
    // «¿por qué no se ve uno de los modelos?» — la fila le había quedado arriba, fuera de la vista).
    return (
      <section aria-busy="true">
        <GroupLabel>Modelos locales</GroupLabel>
        <p data-models-loading className="mx-4 flex min-h-[5.5rem] items-center text-xs text-ink-faint">
          Mirando qué modelos entran en este equipo…
        </p>
      </section>
    );
  }

  const act = async (id: string, action: () => Promise<unknown>) => {
    setFailure(null);
    setPending(id);
    try {
      await action();
    } catch (cause) {
      if (alive.current) setFailure({ id, text: errorText(cause) });
    }
    await refresh();
    if (alive.current) setPending(null);
  };

  return (
    <section>
      <GroupLabel help={hardwareLine(catalog.hardware)}>Modelos locales</GroupLabel>
      <ul aria-label="Modelos locales" className="grid grid-cols-2 gap-2 px-4 sm:grid-cols-3 xl:grid-cols-4">
        {catalog.models.map((model) => {
          const download = model.download;
          const active = download?.status === "running" || download?.status === "paused";
          const canDownload = canDownloadModel(model);
          const waiting = pending === model.id;
          const verb = downloadVerb(model);
          const changing = switching?.id === model.id;
          const canUse = model.usable && !model.active && model.fit !== "no entra" && !switching;
          return (
            <li key={model.id} data-model={model.id} data-fit={model.fit} className="deck-block flex min-h-[5.5rem] flex-col gap-2 p-3">
              <div className="flex items-center gap-3">
                {MODEL_BRAND[model.id] && <ModelBrandIcon brand={MODEL_BRAND[model.id]!} size={24} className="shrink-0" />}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm text-ink">
                    <span className="truncate">{model.name}</span>
                    <HelpHint label={model.name}>{modelHelp(model)}</HelpHint>
                  </span>
                  <span className="flex items-center gap-1.5 text-2xs text-ink-faint">
                    <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${FIT_DOT[model.fit]}`} />
                    <span className="truncate">{modelStatusLine(model, model.id === catalog.recommended, changing)}</span>
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {canUse && (
                    <Button
                      variant="secondary"
                      disabled={waiting}
                      aria-label={`Usar ${model.name}`}
                      title="Reinicia el modelo local: tarda uno o dos minutos"
                      onClick={() =>
                        void act(model.id, async () => {
                          await requestModelUse(model.id);
                          setSwitching({ id: model.id, since: Date.now() });
                        })
                      }
                    >
                      Usar
                    </Button>
                  )}
                  {download?.status === "running" && (
                    <Button variant="secondary" disabled={waiting} aria-label={`Pausar la descarga de ${model.name}`} title="Pausar" onClick={() => void act(model.id, () => pauseModelDownload(model.id))}>
                      <IconPlayerPause size={14} aria-hidden />
                    </Button>
                  )}
                  {canDownload && download?.status !== "running" && (
                    <Button
                      variant="secondary"
                      disabled={waiting}
                      aria-label={`${verb} ${model.name}`}
                      title={`${gb(model.disk_gb)}, desde el repo de su autor`}
                      onClick={() => void act(model.id, () => startModelDownload(model.id))}
                    >
                      {verb}
                    </Button>
                  )}
                  {active && (
                    <Button variant="secondary" disabled={waiting} aria-label={`Cancelar la descarga de ${model.name}`} title="Cancelar y borrar lo bajado a medias" onClick={() => void act(model.id, () => cancelModelDownload(model.id))}>
                      <IconX size={14} aria-hidden />
                    </Button>
                  )}
                </span>
              </div>
              {/* Qué sabe hacer, con íconos; las palabras (y qué trae adentro) están en el «?». */}
              {model.capabilities ? (
                <div className="flex items-center justify-between gap-2">
                  <ul data-model-can aria-label={`Qué hace ${model.name}`} className="flex items-center gap-2 text-ink-muted">
                    {CAPABILITY_ORDER.filter((c) => model.capabilities!.includes(c)).map((c) => {
                      const { label, Icon } = CAPABILITY[c];
                      return (
                        <li key={c} title={label} aria-label={label} className="flex">
                          <Icon size={15} stroke={1.5} aria-hidden />
                        </li>
                      );
                    })}
                  </ul>
                  <ModelParts model={model} />
                </div>
              ) : (
                // Un host anterior no manda las capacidades: queda la frase.
                <p data-model-does className="text-2xs leading-4 text-ink-muted">
                  {model.does}
                </p>
              )}
              {active && download && (
                <div
                  role="progressbar"
                  aria-label={`Descarga de ${model.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.floor(download.progress * 100)}
                  className="h-1 overflow-hidden rounded-full bg-field"
                >
                  <div className="h-full rounded-full bg-accent" style={{ width: `${download.progress * 100}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {catalog.models
        .filter((model) => model.download?.status === "error" && model.download.error)
        .map((model) => (
          <p key={model.id} data-download-problem={model.id} className="mt-2 px-4 text-xs text-ink-muted">
            {model.name}: {model.download?.error}
          </p>
        ))}
      {unreachable && (
        <p role="alert" className="mt-2 px-4 text-xs text-ink-muted">
          El host dejó de responder: el avance no se actualiza. La descarga sigue en el host si él sigue andando.
        </p>
      )}
      {failure && (
        <p role="alert" className="mt-2 px-4 text-xs text-ink-muted">
          {catalog.models.find((model) => model.id === failure.id)?.name}: {failure.text}
        </p>
      )}
      {catalog.recommended === null && (
        <p className="mt-2 px-4 text-xs text-ink-muted">Ningún modelo local entra en este equipo: Daimon puede trabajar con la nube.</p>
      )}
    </section>
  );
}
