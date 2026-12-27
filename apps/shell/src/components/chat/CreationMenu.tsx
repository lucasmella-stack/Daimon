import { useRef, useState } from "react";
import {
  IconApps,
  IconCamera,
  IconCode,
  IconDeviceDesktop,
  IconFolder,
  IconLayoutDashboard,
  IconPhoto,
  IconPlus,
  IconSparkles,
  IconWorld,
} from "@tabler/icons-react";

import { Menu, MenuTrigger, type MenuItem } from "../ui/Menu";
import { Popover } from "../ui/Popover";

interface CreationMenuProps {
  /** Adjuntar una carpeta: con ella Daimon trabaja ahí (y pide permiso antes de cambiar algo). */
  onAttachFolder?: () => void;
  onOpenCanvas: () => void;
  onOpenBrowser: () => void;
  onOpenComputer: () => void;
  onOpenCodeAgent: () => void;
  onPrefixDraft: (prefix: string) => void;
  /** Capture/attach a photo and send it to the chat. */
  onCapturePhoto: () => void;
}

type CreationId =
  | "photo"
  | "folder"
  | "canvas"
  | "app"
  | "image"
  | "browser"
  | "computer"
  | "code-agent"
  | "ideas";

/**
 * Un solo chat: el `+` ofrece todo junto. Primero lo que se adjunta, después lo que crea y lo
 * que opera. Antes Chat y Work tenían cada uno su lista.
 */
const ITEMS: CreationId[] = ["photo", "folder", "canvas", "app", "image", "browser", "computer", "code-agent", "ideas"];

/**
 * The composer's "+" button: opens the creation menu (canvas, browser, computer,
 * code agent, app, image). El menú usa las piezas estándar (`Popover` + `Menu`)
 * con `MenuTrigger` y el `+` que gira 45° (morphIcon); el Popover se encarga de
 * la posición, la vuelta y el clamp, así que aunque el compositor viva al pie
 * de la ventana el panel queda siempre dentro del viewport.
 */
export function CreationMenu({
  onAttachFolder,
  onOpenCanvas,
  onOpenBrowser,
  onOpenComputer,
  onOpenCodeAgent,
  onPrefixDraft,
  onCapturePhoto,
}: CreationMenuProps) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);

  // Un Record por id: si se suma una opción, el tipo obliga a darle su fila.
  const byId: Record<CreationId, MenuItem> = {
    canvas: {
      id: "canvas",
      icon: <IconLayoutDashboard size={16} />,
      label: "Abrir canvas",
      hint: "Panel lateral para prototipos",
      onSelect: onOpenCanvas,
    },
    browser: {
      id: "browser",
      icon: <IconWorld size={16} />,
      label: "Abrir navegador",
      hint: "Daimon navega; vos también podés",
      onSelect: onOpenBrowser,
    },
    computer: {
      id: "computer",
      icon: <IconDeviceDesktop size={16} />,
      label: "Usar la computadora",
      hint: "Daimon ve la pantalla y la maneja",
      onSelect: onOpenComputer,
    },
    "code-agent": {
      id: "code-agent",
      icon: <IconCode size={16} />,
      label: "Agente de código",
      hint: "Daimon edita el repo (con tu OK)",
      onSelect: onOpenCodeAgent,
    },
    app: {
      id: "app",
      icon: <IconApps size={16} />,
      label: "Crear app / web",
      hint: "HTML renderizable en canvas",
      onSelect: () =>
        onPrefixDraft(
          "Creá una app/web simple y mostrámela en el canvas. Devolvé primero un bloque ```html``` completo, autocontenido y renderizable, con CSS y JS inline: ",
        ),
    },
    folder: {
      id: "folder",
      icon: <IconFolder size={16} />,
      label: "Adjuntar carpeta",
      hint: "Trabaja ahí; pide permiso antes de cambiar",
      onSelect: () => onAttachFolder?.(),
    },
    photo: {
      id: "photo",
      icon: <IconCamera size={16} />,
      label: "Tomar foto / adjuntar",
      hint: "Cámara o galería, va al chat",
      onSelect: onCapturePhoto,
    },
    image: {
      id: "image",
      icon: <IconPhoto size={16} />,
      label: "Crear imagen",
      hint: "Generador reservado",
      onSelect: () => onPrefixDraft("Crear imagen (modo generador pendiente): "),
    },
    ideas: {
      id: "ideas",
      icon: <IconSparkles size={16} />,
      label: "Qué podés crear",
      hint: "Canvas, apps, webs e imágenes",
      onSelect: () =>
        onPrefixDraft(
          "Mostrame opciones de cosas que podés crear ahora: canvas, apps, webs, prototipos e imágenes. ",
        ),
    },
  };
  const items = ITEMS.filter((id) => id !== "folder" || onAttachFolder).map((id) => byId[id]);

  return (
    <span ref={anchorRef} className="relative inline-flex">
      <MenuTrigger
        label="Crear o adjuntar"
        title="Crear o adjuntar"
        open={open}
        morphIcon
        onClick={() => setOpen((prev) => !prev)}
      >
        <IconPlus size={19} stroke={1.75} />
      </MenuTrigger>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        placement="top-start"
      >
        {/* Más angosto y con altura tope: con las nueve opciones tapaba media pantalla. */}
        <Menu
          items={items}
          aria-label="Crear o adjuntar"
          className="w-60 max-h-72 overflow-y-auto overscroll-contain"
          onClose={() => setOpen(false)}
        />
      </Popover>
    </span>
  );
}
