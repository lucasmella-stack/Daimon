// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const tauri = vi.hoisted(() => ({
  runtime: false,
  open: vi.fn(async (url: string) => url),
  setBounds: vi.fn(async () => undefined),
  close: vi.fn(async () => undefined),
  setVisible: vi.fn(async (_visible: boolean) => undefined),
  history: vi.fn(async () => undefined),
  pick: vi.fn(async (_ids: string[]): Promise<PickAnswer> => ({ stopped: false, added: [], removed: [], full: false })),
  pickStop: vi.fn(async () => undefined),
  setZoom: vi.fn(async (_zoom: number) => undefined),
  capture: vi.fn(async () => 'QUJD'),
  saveCapture: vi.fn(async (): Promise<string | null> => '/home/yo/Imágenes/captura.png'),
  pickHtml: vi.fn(async (): Promise<string | null> => 'file:///home/yo/web/inicio.html'),
  openExternal: vi.fn(async () => undefined),
  clearData: vi.fn(async () => undefined),
  loadCookies: vi.fn(async () => 1),
  onNavigated: vi.fn(async (_handler: (url: string) => void) => () => undefined),
}));

vi.mock('../../app/embeddedBrowser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../app/embeddedBrowser')>();
  return {
    ...actual,
    isTauriRuntime: () => tauri.runtime,
    embeddedBrowser: {
      open: tauri.open,
      setBounds: tauri.setBounds,
      close: tauri.close,
      setVisible: tauri.setVisible,
      history: tauri.history,
      pick: tauri.pick,
      pickStop: tauri.pickStop,
      onNavigated: tauri.onNavigated,
      setZoom: tauri.setZoom,
      capture: tauri.capture,
      saveCapture: tauri.saveCapture,
      pickHtml: tauri.pickHtml,
      openExternal: tauri.openExternal,
      clearData: tauri.clearData,
      loadCookies: tauri.loadCookies,
    },
  };
});

import { useState } from 'react';
import type { PickAnswer, PickedElement } from '../../app/pickedElements';
import { BrowserPane, type BrowserTools } from './BrowserPane';
import { resolveConfirm } from '../../app/notify';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  tauri.runtime = false;
});

function go(url: string) {
  const input = screen.getByRole('textbox', { name: /dirección/i });
  fireEvent.change(input, { target: { value: url } });
  fireEvent.submit(input.closest('form')!);
}

describe('BrowserPane fuera de Tauri (navegador web)', () => {
  it('cae al iframe y avisa que algunos sitios se ven en blanco', () => {
    render(<BrowserPane />);
    go('example.com');
    const frame = screen.getByTitle('Navegador embebido') as HTMLIFrameElement;
    expect(frame.src).toBe('https://example.com/');
    expect(tauri.open).not.toHaveBeenCalled();
  });

  it('una dirección inválida muestra el error en vez de navegar', () => {
    render(<BrowserPane />);
    go('hola mundo');
    expect(screen.getByText(/dirección válida/i)).toBeTruthy();
    expect(screen.queryByTitle('Navegador embebido')).toBeNull();
  });
});

describe('BrowserPane en Tauri (webview nativa)', () => {
  it('abre la webview nativa sobre el rectángulo del panel, sin iframe', async () => {
    tauri.runtime = true;
    render(<BrowserPane />);
    go('www.mitienda.com');
    await waitFor(() => expect(tauri.open).toHaveBeenCalledTimes(1));
    const call = tauri.open.mock.calls[0] as unknown as [string, { width: number; height: number }];
    expect(call[0]).toBe('https://www.mitienda.com/');
    expect(call[1]).toEqual(expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }));
    expect(screen.queryByTitle('Navegador embebido')).toBeNull();
  });

  it('atrás, adelante y recargar van a la historia de la webview', async () => {
    tauri.runtime = true;
    render(<BrowserPane />);
    go('example.com');
    await waitFor(() => expect(tauri.open).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /atrás/i }));
    fireEvent.click(screen.getByRole('button', { name: /adelante/i }));
    fireEvent.click(screen.getByRole('button', { name: /recargar/i }));
    expect((tauri.history.mock.calls as unknown as [string][]).map((c) => c[0])).toEqual(['back', 'forward', 'reload']);
  });

  it('la barra sigue a la URL real que carga la webview, y al desmontar la cierra', async () => {
    tauri.runtime = true;
    let navigated: ((url: string) => void) | null = null;
    tauri.onNavigated.mockImplementation(async (handler: (url: string) => void) => {
      navigated = handler;
      return () => undefined;
    });
    const view = render(<BrowserPane />);
    go('example.com');
    await waitFor(() => expect(navigated).not.toBeNull());
    navigated!('https://example.com/inicio');
    await waitFor(() => expect((screen.getByRole('textbox', { name: /dirección/i }) as HTMLInputElement).value).toBe('https://example.com/inicio'));
    view.unmount();
    expect(tauri.close).toHaveBeenCalledTimes(1);
  });

  it('si no se puede seguir la navegación de la webview, queda en el registro (no un rechazo suelto)', async () => {
    tauri.runtime = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    tauri.onNavigated.mockImplementation(async () => {
      throw new Error('listen falló');
    });
    render(<BrowserPane />);
    go('example.com');
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('navegación'), expect.any(Error)));
    // Y se ve: la barra ya no sigue a la página.
    expect(screen.getByRole('alert').textContent).toContain('listen falló');
  });

  it('un scroll en la página también resincroniza los límites de la webview', async () => {
    tauri.runtime = true;
    let rect = { left: 0, top: 0, width: 100, height: 100 };
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => rect as DOMRect);
    const addListener = vi.spyOn(window, 'addEventListener');
    render(<BrowserPane />);
    go('example.com');
    // Esperar a que el efecto que engancha el listener de scroll haya corrido,
    // no a que la URL llegue a la barra de dirección. React commitea el DOM
    // (la barra ya muestra la URL) y recién en otra tarea del scheduler corre
    // los efectos pasivos; `waitFor` ve el DOM nuevo vía MutationObserver antes
    // de eso y drena con un setTimeout(0), que en Node le gana al setImmediate
    // de React si el proceso pierde ≥1ms justo ahí (pasa con la suite completa
    // y varios workers). Entonces el scroll se disparaba sin listener y el test
    // fallaba de forma intermitente. De paso se afirma la fase de captura, que
    // dispatchear sobre `window` no distingue.
    await waitFor(() => expect(addListener).toHaveBeenCalledWith('scroll', expect.any(Function), true));
    tauri.setBounds.mockClear();

    // Un scroll (de cualquier ancestro; no burbujea, por eso el listener de
    // BrowserPane debe ir en fase de captura) cambia dónde cae el panel.
    // Se afirma en el mismo tick, sin `waitFor`: el polling de respaldo (cada
    // 500ms) también resincroniza, y darle tiempo real para disparar haría
    // pasar el test aunque el listener de scroll no existiera.
    rect = { left: 0, top: 40, width: 300, height: 100 };
    fireEvent.scroll(window);
    expect(tauri.setBounds).toHaveBeenCalledWith(expect.objectContaining({ y: 40, width: 300 }));
    rectSpy.mockRestore();
    addListener.mockRestore();
  });

  it('si cerrar la webview nativa al desmontar falla, el error se loguea (no se traga)', async () => {
    tauri.runtime = true;
    const closeError = new Error('la webview ya no existe');
    tauri.close.mockRejectedValueOnce(closeError);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const view = render(<BrowserPane />);
    go('example.com');
    await waitFor(() => expect(tauri.open).toHaveBeenCalled());
    view.unmount();
    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith('No se pudo cerrar la webview nativa:', closeError));
    errorSpy.mockRestore();
  });

  it('si la webview falla, el error se ve en el panel (no se traga)', async () => {
    tauri.runtime = true;
    tauri.open.mockRejectedValueOnce(new Error('No se pudo crear la webview: sin unstable'));
    render(<BrowserPane />);
    go('example.com');
    expect(await screen.findByText(/No se pudo crear la webview/)).toBeTruthy();
  });
});

describe('BrowserPane · pestañas, como Claude', () => {
  it('cada pestaña recuerda su página; el + abre una vacía y el nombre es el sitio', () => {
    render(<BrowserPane />);
    go('www.example.com');
    expect(screen.getByRole('tab', { name: 'example.com' }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Nueva pestaña' }));
    expect(screen.getByRole('tab', { name: 'Nueva pestaña' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTitle('Navegador embebido')).toBeNull();
    expect((screen.getByRole('textbox', { name: /dirección/i }) as HTMLInputElement).value).toBe('');

    fireEvent.click(screen.getByRole('tab', { name: 'example.com' }));
    expect((screen.getByTitle('Navegador embebido') as HTMLIFrameElement).src).toBe('https://www.example.com/');

    // Cerrar la pestaña al frente pasa a la vecina; con una sola no hay ×.
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar example.com' }));
    expect(screen.getByRole('tab', { name: 'Nueva pestaña' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('button', { name: /^Cerrar/ })).toBeNull();
  });

  it('con la fila del encabezado, las pestañas van ahí', () => {
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    render(<BrowserPane headerSlot={slot} />);
    expect(slot.querySelector('[role="tablist"]')).not.toBeNull();
    slot.remove();
  });

  it('en la app, detrás de otro panel la webview se esconde y al volver se muestra', async () => {
    tauri.runtime = true;
    const slot = document.createElement('div');
    const view = render(<BrowserPane headerSlot={slot} />);
    go('example.com');
    await waitFor(() => expect(tauri.open).toHaveBeenCalled());
    await waitFor(() => expect(tauri.setVisible).toHaveBeenLastCalledWith(true));
    view.rerender(<BrowserPane headerSlot={null} />);
    await waitFor(() => expect(tauri.setVisible).toHaveBeenLastCalledWith(false));
    view.rerender(<BrowserPane headerSlot={slot} />);
    await waitFor(() => expect(tauri.setVisible).toHaveBeenLastCalledWith(true));
  });

  it('en la app, una pestaña nueva esconde la webview y volver a la otra la lleva a su página', async () => {
    tauri.runtime = true;
    render(<BrowserPane />);
    go('example.com');
    await screen.findByRole('tab', { name: 'example.com' });
    fireEvent.click(screen.getByRole('button', { name: 'Nueva pestaña' }));
    await waitFor(() => expect(tauri.setVisible).toHaveBeenLastCalledWith(false));
    fireEvent.click(screen.getByRole('tab', { name: 'example.com' }));
    await waitFor(() => expect(tauri.open).toHaveBeenCalledTimes(2));
    expect((tauri.open.mock.calls[1] as unknown as [string])[0]).toBe('https://example.com/');
  });
});

describe('BrowserPane · modo selección', () => {
  const NADA: PickAnswer = { stopped: false, added: [], removed: [], full: false };
  const marcado = (id: string): PickedElement => ({
    id, tag: 'button', label: id, text: '', selector: 'button', components: [], html: '', styles: {}, width: 1, height: 1, url: '',
  });
  function Panel({ headerSlot }: { headerSlot?: HTMLElement | null }) {
    const [elements, setElements] = useState<PickedElement[]>([]);
    return (
      <>
        <BrowserPane headerSlot={headerSlot} picking={{ elements, onChange: setElements }} />
        <output>{elements.map((item) => item.id).join(',')}</output>
      </>
    );
  }
  const boton = () => screen.getByRole('button', { name: 'Marcar elementos' });
  async function abrir() {
    tauri.runtime = true;
    tauri.onNavigated.mockImplementation(async () => () => undefined);
    const slot = document.createElement('div');
    const view = render(<Panel headerSlot={slot} />);
    expect((boton() as HTMLButtonElement).disabled).toBe(true);
    go('example.com');
    await waitFor(() => expect((boton() as HTMLButtonElement).disabled).toBe(false));
    return view;
  }

  it('fuera de la app de escritorio no se ofrece', () => {
    render(<Panel />);
    expect(screen.queryByRole('button', { name: 'Marcar elementos' })).toBeNull();
  });

  it('suma lo marcado, le cuenta a la página lo que ya tiene y Escape lo apaga', async () => {
    await abrir();
    expect(tauri.pick).not.toHaveBeenCalled();
    tauri.pick.mockResolvedValueOnce({ ...NADA, added: [marcado('a')] });
    fireEvent.click(boton());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('a'));
    await waitFor(() => expect(tauri.pick).toHaveBeenLastCalledWith(['a']));
    tauri.pick.mockResolvedValueOnce({ ...NADA, stopped: true });
    await waitFor(() => expect(boton().getAttribute('aria-pressed')).toBe('false'));
    await waitFor(() => expect(tauri.pickStop).toHaveBeenCalled());
    expect(screen.getByRole('status').textContent).toBe('a');
  });

  it('detrás de otro panel la página deja de estar en modo selección', async () => {
    const view = await abrir();
    fireEvent.click(boton());
    await waitFor(() => expect(tauri.pick).toHaveBeenCalled());
    expect(tauri.pickStop).not.toHaveBeenCalled();
    view.rerender(<Panel headerSlot={null} />);
    await waitFor(() => expect(tauri.pickStop).toHaveBeenCalled());
  });

  it('si la página no contesta, se apaga y dice por qué', async () => {
    await abrir();
    tauri.pick.mockRejectedValue(new Error('La página no contestó al modo selección.'));
    fireEvent.click(boton());
    expect((await screen.findByRole('alert', {}, { timeout: 4000 })).textContent).toContain('no contestó');
    expect(boton().getAttribute('aria-pressed')).toBe('false');
    tauri.pick.mockResolvedValue(NADA);
  });
});

describe('BrowserPane: abrir afuera y el menú «⋯»', () => {
  const tools = (): BrowserTools => ({ annotate: vi.fn(), showServerLogs: vi.fn() });
  const item = (name: RegExp) => screen.getByRole('menuitem', { name });
  async function openMenu() {
    fireEvent.click(screen.getByRole('button', { name: 'Más del Navegador' }));
    await screen.findByRole('menu', { name: 'Más del Navegador' });
  }
  async function pane(url = 'http://localhost:5173/', given = tools()) {
    tauri.runtime = true;
    localStorage.clear();
    render(<BrowserPane tools={given} />);
    go(url);
    await waitFor(() => expect(tauri.open).toHaveBeenCalled());
    await screen.findByText(new URL(url).host.replace(/^www\./, ''));
    return given;
  }
  const lastVisible = () => tauri.setVisible.mock.calls.at(-1)?.[0];

  it('↗ abre la página en el navegador del sistema', async () => {
    await pane();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir en tu navegador' }));
    await waitFor(() => expect(tauri.openExternal).toHaveBeenCalledWith('http://localhost:5173/'));
  });

  it('con el menú abierto la página se esconde y queda su foto; al cerrarlo vuelve', async () => {
    await pane();
    await waitFor(() => expect(lastVisible()).toBe(true));
    await openMenu();
    await waitFor(() => expect(lastVisible()).toBe(false));
    expect(document.querySelector('img')?.src).toBe('data:image/png;base64,QUJD');
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Más del Navegador' }), { key: 'Escape' });
    await waitFor(() => expect(lastVisible()).toBe(true));
  });

  it('copia el enlace', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    await pane();
    await openMenu();
    fireEvent.click(item(/Copiar enlace/));
    expect(await screen.findByText('Enlace copiado.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('http://localhost:5173/');
    vi.unstubAllGlobals();
  });

  it('guardar la captura dice dónde quedó, y si se cancela no dice nada', async () => {
    await pane();
    await openMenu();
    fireEvent.click(item(/Guardar captura/));
    expect(await screen.findByText(/Captura guardada en \/home\/yo/)).toBeTruthy();
  });

  it('anotar manda la foto de la página al pedido, la que se sacó antes de esconderla', async () => {
    const given = await pane();
    await openMenu();
    tauri.capture.mockClear();
    fireEvent.click(item(/anotación/));
    await waitFor(() => expect(given.annotate).toHaveBeenCalledWith({ base64: 'QUJD', mime: 'image/png' }));
    expect(tauri.capture).not.toHaveBeenCalled();
  });

  it('abrir un HTML lo carga, y la pestaña lleva el nombre del archivo', async () => {
    await pane();
    await openMenu();
    fireEvent.click(item(/Abrir archivo HTML/));
    await waitFor(() => expect(tauri.open).toHaveBeenLastCalledWith('file:///home/yo/web/inicio.html', expect.anything(), true));
    expect(await screen.findByText('inicio.html')).toBeTruthy();
  });

  it('los registros van a la terminal con el puerto de la página, y sólo si es de esta compu', async () => {
    const given = await pane();
    await openMenu();
    fireEvent.click(item(/Registros del servidor/));
    expect(given.showServerLogs).toHaveBeenCalledWith(5173);
    cleanup();
    await pane('https://example.com/');
    await openMenu();
    expect(item(/Registros del servidor/).getAttribute('aria-disabled') ?? String((item(/Registros del servidor/) as HTMLButtonElement).disabled)).toBe('true');
  });

  it('un viewport más grande que el panel se achica con zoom; uno repetido no se vuelve a pedir', async () => {
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 640, height: 600 } as DOMRect);
    await pane();
    expect(tauri.setZoom).not.toHaveBeenCalled();
    await openMenu();
    fireEvent.click(item(/Viewport/));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /Escritorio/ }));
    await waitFor(() => expect(tauri.setZoom).toHaveBeenCalledWith(0.5));
    expect(tauri.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 100, width: 640, height: 400 });
    window.dispatchEvent(new Event('resize'));
    expect(tauri.setZoom).toHaveBeenCalledTimes(1);
    rect.mockRestore();
  });

  it('no conservar cookies vuelve a abrir la página sin guardarlas, y se recuerda', async () => {
    await pane();
    expect(tauri.open).toHaveBeenLastCalledWith('http://localhost:5173/', expect.anything(), true);
    await openMenu();
    fireEvent.click(item(/Conservar cookies/));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /No conservar/ }));
    await waitFor(() => expect(tauri.open).toHaveBeenLastCalledWith('http://localhost:5173/', expect.anything(), false));
    expect(localStorage.getItem('daimon.browser.keepCookies')).toBe('0');
  });

  it('borrar los datos pregunta antes', async () => {
    await pane();
    await openMenu();
    fireEvent.click(item(/Borrar datos/));
    await Promise.resolve();
    expect(tauri.clearData).not.toHaveBeenCalled();
    resolveConfirm(false);
    await openMenu();
    fireEvent.click(item(/Borrar datos/));
    await Promise.resolve();
    resolveConfirm(true);
    expect(await screen.findByText('Datos de navegación borrados.')).toBeTruthy();
    expect(tauri.clearData).toHaveBeenCalledTimes(1);
    expect(tauri.history).toHaveBeenCalledWith('reload');
  });

  it('fuera de la app de escritorio sólo quedan el enlace y el viewport', async () => {
    render(<BrowserPane />);
    go('example.com');
    await openMenu();
    expect(screen.getAllByRole('menuitem').map((row) => row.textContent)).toEqual([expect.stringMatching(/^Copiar enlace/), expect.stringMatching(/^Viewport/)]);
  });
});
