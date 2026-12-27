import { useMemo, useRef, useState, type ReactNode } from "react";
import { IconCloud, IconDeviceLaptop } from "@tabler/icons-react";
import { filterModels, FREE_GROUP, pushRecent, RECENT_GROUP, splitRecents } from "@daimon/core";

import { readRecentModels, rememberModels } from "../../app/recentModels";
import { Menu, type MenuItem } from "../ui/Menu";
import { enterMenu } from "../ui/menuFocus";
import { Segmented } from "../ui/Segmented";
import { SearchField } from "../ui/SearchField";

export type ModelRoute = "local" | "cloud";

/** Una fila del desplegable: un modelo (o el Equipo) con su logo, su grupo y si es el elegido. */
export interface ModelMenuEntry {
  id: string;
  label: string;
  icon: ReactNode;
  /** El grupo (el proveedor): se titula al empezar, también después de buscar. */
  group?: string;
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  onSelect: () => void;
}

// Sólo íconos, con su nombre para el lector de pantalla.
const ROUTES: {
  value: ModelRoute;
  label: string;
  icon: ReactNode;
  "aria-label": string;
}[] = [
  {
    value: "local",
    label: "",
    icon: <IconDeviceLaptop size={14} />,
    "aria-label": "Local",
  },
  {
    value: "cloud",
    label: "",
    icon: <IconCloud size={14} />,
    "aria-label": "Nube",
  },
];

/**
 * El desplegable de modelos, uno solo para el chat y los bots (y el mismo dibujo que el teléfono,
 * `apps/mobile/src/components/ModelPicker.tsx`). Arriba la lista con el logo de cada modelo,
 * agrupada por proveedor; al pie, el buscador y Local/Nube al lado. El esfuerzo no
 * va acá: se elige al lado del modelo, en la caja.
 *
 * Los usados hace poco van arriba de todo, en «Recientes».
 *
 * La pestaña sólo muestra: el motor cambia recién al elegir un modelo.
 *
 * La lista tiene un alto fijo, el de tres modelos con su título, y lo que sobra se desliza: al
 * pasar de Local a Nube nada salta, y si Local tiene uno solo queda el hueco. Lo
 * fijado (el Equipo) va siempre a la vista, debajo de la lista y fuera del desplazamiento, para
 * elegirlo sin buscarlo. El ancho no cambia: la lista de atrás sigue en la misma celda, sin alto,
 * y aporta su ancho.
 */
export function ModelMenuPanel({
  initialRoute,
  local,
  cloud,
  cloudExtra = [],
  pinned = [],
  cloudNotice,
  emptyCloud,
  onClose,
}: {
  /** La pestaña con que abre: la del modelo en uso. */
  initialRoute: ModelRoute;
  local: ModelMenuEntry[];
  cloud: ModelMenuEntry[];
  /**
   * Lo que va debajo de los modelos de la nube y sólo ahí: los programas con suscripción (Claude
   * Code). El programa corre en esta máquina, pero el modelo que contesta es de la nube, así que
   * en Local no se ofrecen.
   */
  cloudExtra?: ModelMenuEntry[];
  /** Fijo al pie de la lista en las dos pestañas, siempre a la vista (el Equipo). */
  pinned?: ModelMenuEntry[];
  /** Un aviso arriba de la lista de la nube (falta la clave). */
  cloudNotice?: ReactNode;
  /** Qué decir cuando la nube no tiene modelos. */
  emptyCloud: ReactNode;
  onClose: () => void;
}) {
  const [route, setRoute] = useState<ModelRoute>(initialRoute);
  const [query, setQuery] = useState("");
  // El que se deja también se venía usando: sin esto, el primer cambio lo mandaba abajo.
  const inUse = [...local, ...cloud, ...cloudExtra].find((entry) => entry.checked)?.id;
  // Leídos al abrir, con el que está en uso primero: la lista no se reordena mientras se la mira.
  const [recents] = useState(() => (inUse ? pushRecent(readRecentModels(), inUse) : readRecentModels()));
  const remembering = (entry: ModelMenuEntry): ModelMenuEntry => ({
    ...entry,
    onSelect: () => {
      rememberModels(inUse ? [inUse, entry.id] : [entry.id]);
      entry.onSelect();
    },
  });
  const text = (entry: ModelMenuEntry) =>
    `${entry.label} ${entry.group ?? ""} ${entry.hint ?? ""}`;
  const shownLocal = useMemo(
    () => filterModels(local, query, text),
    [local, query],
  );
  const shownCloud = useMemo(
    () => filterModels(cloud, query, text),
    [cloud, query],
  );
  const shownCloudExtra = useMemo(
    () => filterModels(cloudExtra, query, text),
    [cloudExtra, query],
  );
  const listsRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef<HTMLDivElement | null>(null);
  // El Equipo va en otro menú (fuera del desplazamiento): las flechas pasan de uno a otro.
  const toPinned = (direction: 1 | -1) => {
    if (direction > 0) enterMenu(pinnedRef.current, "ArrowDown");
  };
  const toList = (direction: 1 | -1) => {
    if (direction < 0)
      enterMenu(
        listsRef.current?.querySelector<HTMLElement>(`[data-model-list="${route}"]`) ?? null,
        "ArrowUp",
      );
  };
  const shownPinned = useMemo(
    () => filterModels(pinned, query, text),
    [pinned, query],
  );

  return (
    // El tamaño de antes: lo justo para el contenido, desde 16rem.
    <div className="w-max min-w-64 max-w-[calc(100vw-1rem)]">
      {/* El alto de tres modelos con su título; lo demás, deslizando. */}
      <div ref={listsRef} data-model-lists className="grid h-36 overflow-y-auto">
        {ROUTES.map(({ value }) => {
          const shown = value === route;
          const list =
            value === "local" ? shownLocal : [...shownCloud, ...shownCloudExtra];
          const items = toMenuItems(withRecents(list, recents).map(remembering));
          return (
            <div
              key={value}
              data-model-list={value}
              aria-hidden={!shown}
              inert={!shown}
              className={`[grid-area:1/1] ${shown ? "" : "invisible h-0 overflow-hidden"}`}
            >
              {value === "cloud" && cloudNotice}
              {items.length === 0 ? (
                <div className="px-3 py-2 text-xs text-ink-muted">
                  {query.trim()
                    ? "Ningún modelo se llama así."
                    : value === "cloud"
                      ? emptyCloud
                      : "No hay un modelo local."}
                </div>
              ) : (
                // El elegido, con relleno sólido como en el teléfono: el color lo marca, no un borde.
                <Menu
                  aria-label="Modelos"
                  className="w-full p-1 [&_[aria-checked=true]]:bg-field"
                  // Sólo la de adelante toma el foco: la de atrás no tiene por qué competir.
                  autoFocus={shown}
                  onClose={onClose}
                  onLeave={shownPinned.length > 0 ? toPinned : undefined}
                  items={items}
                />
              )}
            </div>
          );
        })}
      </div>
      {shownPinned.length > 0 && (
        <div ref={pinnedRef} data-model-pinned className="border-t border-edge">
          {/* Sin foco al abrir: lo toma la lista visible, como antes. */}
          <Menu
            aria-label="Equipo"
            className="w-full p-1 [&_[aria-checked=true]]:bg-field"
            autoFocus={false}
            onClose={onClose}
            onLeave={toList}
            items={toMenuItems(shownPinned)}
          />
        </div>
      )}
      {/* Al pie, sólidos y sin borde: el buscador y la ruta al lado. */}
      <div className="flex items-center gap-1.5 border-t border-edge p-1.5">
        <SearchField size="sm" value={query} onChange={setQuery} placeholder="Buscar modelo" aria-label="Buscar modelo" />
        <Segmented<ModelRoute>
          value={route}
          onChange={setRoute}
          size="sm"
          aria-label="Ruta de ejecución"
          options={ROUTES}
        />
      </div>
    </div>
  );
}

/** Los usados hace poco, primero y con su título; no se repiten abajo. */
function withRecents(entries: readonly ModelMenuEntry[], recents: readonly string[]): ModelMenuEntry[] {
  const { recent, rest } = splitRecents(entries, (entry) => entry.id, recents);
  return [
    // Un gratis sigue diciendo que pueden entrenar con tus datos: su título quedó abajo.
    ...recent.map((entry) => ({ ...entry, group: RECENT_GROUP, hint: entry.group === FREE_GROUP ? FREE_GROUP : entry.hint })),
    ...rest,
  ];
}

/** Las filas del menú, con el título de cada grupo en la primera que quedó de él. */
function toMenuItems(entries: readonly ModelMenuEntry[]): MenuItem[] {
  return entries.map((entry, index) => ({
    id: entry.id,
    label: entry.label,
    icon: entry.icon,
    section:
      entry.group && entry.group !== entries[index - 1]?.group
        ? entry.group
        : undefined,
    checked: entry.checked,
    disabled: entry.disabled,
    hint: entry.hint,
    onSelect: entry.onSelect,
  }));
}
