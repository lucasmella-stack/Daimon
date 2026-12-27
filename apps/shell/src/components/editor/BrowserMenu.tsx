import {
  IconCamera,
  IconCookie,
  IconCookieOff,
  IconDeviceMobile,
  IconFileTypeHtml,
  IconLink,
  IconPencil,
  IconTerminal2,
  IconTrash,
} from '@tabler/icons-react';

import { VIEWPORTS, type ViewportId } from '../../app/browserViewport';
import { Menu, type MenuItem } from '../ui/Menu';

export interface BrowserMenuActions {
  copyLink: () => void;
  saveCapture: () => void;
  annotate: () => void;
  openHtml: () => void;
  chooseViewport: (id: ViewportId) => void;
  showServerLogs: () => void;
  importCookies: () => void;
  keepCookies: (keep: boolean) => void;
  clearData: () => void;
}

/** El menú «⋯» del Navegador. Fuera de la app de escritorio sólo queda lo que un iframe permite. */
export function BrowserMenu({
  native,
  hasPage,
  canAnnotate,
  localServer,
  viewport,
  keepsCookies,
  actions,
  onClose,
}: {
  native: boolean;
  hasPage: boolean;
  canAnnotate: boolean;
  /** La página es de un servidor de esta compu. */
  localServer: boolean;
  viewport: ViewportId;
  keepsCookies: boolean;
  actions: BrowserMenuActions;
  onClose: () => void;
}) {
  const size = 15;
  const page: MenuItem[] = [
    { id: 'copy', label: 'Copiar enlace', icon: <IconLink size={size} />, disabled: !hasPage, onSelect: actions.copyLink },
  ];
  if (native) {
    page.push({ id: 'capture', label: 'Guardar captura de pantalla', icon: <IconCamera size={size} />, disabled: !hasPage, onSelect: actions.saveCapture });
    if (canAnnotate) {
      page.push({ id: 'annotate', label: 'Herramientas de anotación', icon: <IconPencil size={size} />, disabled: !hasPage, onSelect: actions.annotate });
    }
    page.push({ id: 'html', label: 'Abrir archivo HTML…', icon: <IconFileTypeHtml size={size} />, onSelect: actions.openHtml });
  }
  page.push({
    id: 'viewport',
    label: 'Viewport',
    hint: VIEWPORTS.find((item) => item.id === viewport)?.label,
    icon: <IconDeviceMobile size={size} />,
    onSelect: () => {},
    submenu: VIEWPORTS.map((item) => ({
      id: item.id,
      label: item.label,
      hint: item.size ? `${item.size.width} × ${item.size.height}` : undefined,
      checked: item.id === viewport,
      onSelect: () => actions.chooseViewport(item.id),
    })),
  });
  if (native) {
    page.push(
      { id: 'logs', label: 'Registros del servidor', icon: <IconTerminal2 size={size} />, disabled: !localServer, onSelect: actions.showServerLogs },
      { id: 'import', label: 'Importar cookies…', icon: <IconCookie size={size} />, divider: true, onSelect: actions.importCookies },
      {
        id: 'keep',
        label: 'Conservar cookies',
        hint: keepsCookies ? 'Compartidas' : 'No conservar',
        icon: <IconCookieOff size={size} />,
        onSelect: () => {},
        submenu: [
          { id: 'keep-yes', label: 'Compartidas', hint: 'Para todas las sesiones de Daimon', checked: keepsCookies, onSelect: () => actions.keepCookies(true) },
          { id: 'keep-no', label: 'No conservar', hint: 'Se pierden al cerrar el Navegador', checked: !keepsCookies, onSelect: () => actions.keepCookies(false) },
        ],
      },
      { id: 'clear', label: 'Borrar datos de navegación', icon: <IconTrash size={size} />, danger: true, disabled: !hasPage, onSelect: actions.clearData },
    );
  }
  return <Menu aria-label="Más del Navegador" items={page} onClose={onClose} />;
}
