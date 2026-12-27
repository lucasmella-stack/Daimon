// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { MailSection } from './MailSection';

type Body = Record<string, unknown>;
type Entry = Body | [number, Body];

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=prueba&state=estado-de-prueba';
const CUENTA = { email: 'lucas@example.com', status: 'ok', connected_at: '2026-11-01T10:00:00+00:00' };
const SIN_CLIENTE = { client_id: null, locked: false, accounts: [] };
const CON_CLIENTE = { client_id: 'cliente-de-prueba.apps.googleusercontent.com', locked: false, accounts: [] };
const OTRA = { email: 'otra@example.com', status: 'ok', connected_at: '2026-11-01T12:00:00+00:00' };
const CONSOLA = 'https://console.cloud.google.com/';
const PERMISOS = 'https://myaccount.google.com/permissions';

function respuesta(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, body: null, json: async () => body };
}

/**
 * Un host falso: cada "MÉTODO /ruta" tiene su libreto. Cada pedido toma el
 * siguiente paso; el último se repite. Un paso `[status, body]` da ese código.
 */
function mockHost(script: Record<string, Entry[]>) {
  const turnos: Record<string, number> = {};
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url, 'http://localhost');
    const key = `${init?.method ?? 'GET'} ${pathname}`;
    const libreto = script[key];
    if (!libreto) throw new Error(`ruta sin libreto: ${key}`);
    const turno = turnos[key] ?? 0;
    turnos[key] = turno + 1;
    const entry = libreto[Math.min(turno, libreto.length - 1)];
    const [status, body] = Array.isArray(entry) ? entry : [200, entry];
    return respuesta(body, status);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function llamadas(fetchMock: ReturnType<typeof mockHost>, key: string) {
  return fetchMock.mock.calls.filter(([url, init]) => {
    const { pathname } = new URL(url, 'http://localhost');
    return `${init?.method ?? 'GET'} ${pathname}` === key;
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Correo en Conexiones', () => {
  it('el «+» del título abre «Otra cuenta», que es donde se suma una', async () => {
    const host = mockHost({ 'GET /v1/mail/status': [SIN_CLIENTE] });
    render(<MailSection />);
    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Agregar una cuenta de correo' }));
    expect(screen.getByRole('button', { name: /^Otra cuenta/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Gmail/ }).getAttribute('aria-pressed')).toBe('false');
  });

  it('con la cuenta conectada no repite lo que ya dice la tarjeta: la explicación va en el «?»', async () => {
    mockHost({ 'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [CUENTA] }] });
    render(<MailSection defaultOpen />);
    expect(await screen.findByRole('button', { name: 'Agregar otra cuenta' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar Gmail' })).toBeNull();
    expect(screen.queryByText('Conectada')).toBeNull();
    expect(screen.queryByText(/Guardado en esta compu/)).toBeNull();
  });

  it('una cuenta que pide reconectar muestra el botón, sin el párrafo de explicación', async () => {
    mockHost({ 'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [{ ...CUENTA, status: 'reconnect' }] }] });
    render(<MailSection defaultOpen />);
    expect(await screen.findByRole('button', { name: 'Reconectar' })).toBeTruthy();
    expect(screen.queryByText(/Hay que reconectar/)).toBeNull();
  });

  it('sin cliente muestra los pasos y no deja conectar', async () => {
    const host = mockHost({ 'GET /v1/mail/status': [SIN_CLIENTE] });
    render(<MailSection defaultOpen />);

    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(1));
    expect(await screen.findByText(/Habilitá la Gmail API/)).toBeTruthy();
    expect(screen.getByText(/Usuarios externos/)).toBeTruthy();
    expect(screen.getByText(/App de escritorio/)).toBeTruthy();
    expect(screen.getByText(/cada 7 días/)).toBeTruthy();
    expect(screen.getByText(/“Continuar”/)).toBeTruthy();
    expect(screen.getByDisplayValue(CONSOLA)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar Gmail' })).toBeNull();
  });

  it('guarda el cliente, vacía el campo del secreto y nunca lo vuelve a mostrar', async () => {
    const SECRETO = 'GOCSPX-secreto-de-prueba-123';
    const host = mockHost({
      'GET /v1/mail/status': [SIN_CLIENTE, CON_CLIENTE],
      'PUT /v1/mail/client': [{ client_id: CON_CLIENTE.client_id }],
    });
    const { container } = render(<MailSection defaultOpen />);

    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(1));
    fireEvent.change(await screen.findByLabelText('Id del cliente'), { target: { value: CON_CLIENTE.client_id } });
    const secreto = screen.getByLabelText('Secreto del cliente') as HTMLInputElement;
    fireEvent.change(secreto, { target: { value: SECRETO } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));

    // El campo se vacía al guardar, antes de que responda el host.
    expect(secreto.value).toBe('');
    await waitFor(() => expect(llamadas(host, 'PUT /v1/mail/client')).toHaveLength(1));
    const [primera] = llamadas(host, 'PUT /v1/mail/client');
    const enviado = JSON.parse(String(primera?.[1]?.body));
    expect(enviado).toEqual({ client_id: CON_CLIENTE.client_id, client_secret: SECRETO });

    // Después de guardar se relee el estado: el cliente ya figura, sin formulario.
    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(2));
    expect(await screen.findByRole('button', { name: 'Conectar Gmail' })).toBeTruthy();
    expect(screen.queryByLabelText('Secreto del cliente')).toBeNull();
    expect(container.innerHTML).not.toContain(SECRETO);
    expect(document.body.textContent).not.toContain(SECRETO);
  });

  it('Conectar Gmail llama al host; si no se abrió, muestra el enlace para copiar', async () => {
    const host = mockHost({
      'GET /v1/mail/status': [CON_CLIENTE],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: false }],
    });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    await waitFor(() => expect(llamadas(host, 'POST /v1/mail/connect')).toHaveLength(1));
    expect(await screen.findByDisplayValue(AUTH_URL)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  it('si el navegador se abrió, igual muestra el enlace y dice dónde buscar la ventana', async () => {
    mockHost({
      'GET /v1/mail/status': [CON_CLIENTE],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: true }],
    });
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    expect(await screen.findByDisplayValue(AUTH_URL)).toBeTruthy();
    // La explicación va en el «?» al lado de «Esperando a Google…», no escrita debajo.
    expect(screen.queryByText(/Si no ves la ventana/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Esperando a Google»' }));
    expect(await screen.findByText(/Si no ves la ventana, se abrió en tu navegador predeterminado/)).toBeTruthy();
    expect(screen.getByText(/abrirla en el navegador donde tengas tu cuenta/)).toBeTruthy();
  });

  it('un id de cliente cortado no llega al host: avisa que tiene que ser el valor entero', async () => {
    const host = mockHost({ 'GET /v1/mail/status': [SIN_CLIENTE] });
    render(<MailSection defaultOpen />);

    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(1));
    fireEvent.change(await screen.findByLabelText('Id del cliente'), { target: { value: '123456789012' } });
    fireEvent.change(screen.getByLabelText('Secreto del cliente'), { target: { value: 'GOCSPX-secreto-de-prueba' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/el que termina en \.apps\.googleusercontent\.com/)).toBeTruthy();
    expect(llamadas(host, 'PUT /v1/mail/client')).toHaveLength(0);
  });

  it('la cuenta nueva aparece al volver el foco a la ventana', async () => {
    const host = mockHost({
      'GET /v1/mail/status': [CON_CLIENTE, { ...CON_CLIENTE, accounts: [CUENTA] }],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: true }],
    });
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    await waitFor(() => expect(llamadas(host, 'POST /v1/mail/connect')).toHaveLength(1));
    // Sin avanzar temporizadores: el foco solo tiene que releer el estado.
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(2));
    expect(await screen.findAllByText(CUENTA.email)).toHaveLength(2); // su cajita y su fila
  });

  it('una cuenta para reconectar lo dice y ofrece Reconectar', async () => {
    const host = mockHost({
      'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [{ ...CUENTA, status: 'reconnect' }] }],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: true }],
    });
    const { container } = render(<MailSection defaultOpen />);

    expect(await screen.findByText('pide reconectar')).toBeTruthy();
    // Una cuenta de Google con dominio propio sigue siendo Gmail: la cajita y la fila llevan su logo.
    expect(container.querySelector('[data-mail-logo="gmail"]')).not.toBeNull();
    const fila = screen.getByText(CUENTA.email).parentElement;
    expect(fila?.querySelector('[data-mail-logo="gmail"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reconectar' }));
    await waitFor(() => expect(llamadas(host, 'POST /v1/mail/connect')).toHaveLength(1));
  });

  it('desconectar pregunta antes; si Google no confirmó, avisa que se revoque a mano', async () => {
    const host = mockHost({
      'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [CUENTA] }, CON_CLIENTE],
      'DELETE /v1/mail/accounts/lucas%40example.com': [{ revoked: false }],
    });
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Desconectar' }));
    expect(llamadas(host, 'DELETE /v1/mail/accounts/lucas%40example.com')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, desconectar' }));

    await waitFor(() => expect(llamadas(host, 'DELETE /v1/mail/accounts/lucas%40example.com')).toHaveLength(1));
    expect(await screen.findByDisplayValue(PERMISOS)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/se borraron de esta compu/i)).toBeTruthy();
  });

  it('avisa una vez que con un modelo de nube el correo pasa por ese proveedor', async () => {
    mockHost({
      'GET /v1/mail/status': [CON_CLIENTE, { ...CON_CLIENTE, accounts: [CUENTA] }],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: true }],
    });
    const { unmount } = render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    expect(screen.queryByText(/modelo de nube/)).toBeNull();
    fireEvent(window, new Event('focus'));

    expect(await screen.findAllByText(CUENTA.email)).toHaveLength(2);
    expect(await screen.findByText(/modelo de nube/)).toBeTruthy();
    expect(screen.getByText(/proveedor/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(/modelo de nube/)).toBeNull();

    unmount();
    // Segunda conexión, en otro montaje: la cuenta nueva se detecta y el aviso ya no vuelve.
    const segunda = mockHost({
      'GET /v1/mail/status': [CON_CLIENTE, { ...CON_CLIENTE, accounts: [OTRA] }],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: true }],
    });
    render(<MailSection defaultOpen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    await waitFor(() => expect(llamadas(segunda, 'POST /v1/mail/connect')).toHaveLength(1));
    fireEvent(window, new Event('focus'));
    // La cuenta nueva aparece en la tarjeta y la espera termina, sin un aviso que lo repita.
    expect(await screen.findAllByText(OTRA.email)).toHaveLength(2);
    await waitFor(() => expect(screen.queryByText('Esperando a Google…')).toBeNull());
    expect(screen.queryByText(/modelo de nube/)).toBeNull();
  });

  it('con la bóveda cerrada ofrece empezar de nuevo, con confirmación', async () => {
    const host = mockHost({
      'GET /v1/mail/status': [
        { client_id: null, locked: true, accounts: [] },
        SIN_CLIENTE,
      ],
      'POST /v1/mail/reset': [{ ok: true }],
    });
    render(<MailSection defaultOpen />);

    expect(await screen.findByText(/no se pueden leer/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar de nuevo' }));
    // La confirmación dice que los permisos siguen en Google y dónde se quitan.
    expect(screen.getByText(/Los permisos siguen en Google/)).toBeTruthy();
    expect(screen.getByText(/myaccount\.google\.com\/permissions/)).toBeTruthy();
    expect(llamadas(host, 'POST /v1/mail/reset')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, borrar' }));

    await waitFor(() => expect(llamadas(host, 'POST /v1/mail/reset')).toHaveLength(1));
    // Después de borrar se vuelve a leer el estado y aparecen los pasos.
    await waitFor(() => expect(llamadas(host, 'GET /v1/mail/status')).toHaveLength(2));
    expect(await screen.findByText(/Habilitá la Gmail API/)).toBeTruthy();
  });

  it('reconectar una cuenta que ya estaba ok termina la espera cuando cambia connected_at', async () => {
    const host = mockHost({
      'GET /v1/mail/status': [
        { ...CON_CLIENTE, accounts: [CUENTA] },
        { ...CON_CLIENTE, accounts: [{ ...CUENTA, connected_at: '2026-11-01T11:00:00+00:00' }] },
      ],
      'POST /v1/mail/connect': [{ auth_url: AUTH_URL, opened: true }],
    });
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Agregar otra cuenta' }));
    await waitFor(() => expect(llamadas(host, 'POST /v1/mail/connect')).toHaveLength(1));
    expect(await screen.findByText('Esperando a Google…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Abrir en el navegador' })).toBeTruthy();
    fireEvent(window, new Event('focus'));

    expect(await screen.findByRole('button', { name: 'Agregar otra cuenta' })).toBeTruthy();
    expect(screen.queryByText('Esperando a Google…')).toBeNull();
  });

  it('mientras espera, Abrir en el navegador vuelve a pedir la conexión y cambia el enlace', async () => {
    const OTRO_ENLACE = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=prueba&state=otro-estado';
    const host = mockHost({
      'GET /v1/mail/status': [CON_CLIENTE],
      'POST /v1/mail/connect': [
        { auth_url: AUTH_URL, opened: false },
        { auth_url: OTRO_ENLACE, opened: true },
      ],
    });
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    expect(await screen.findByDisplayValue(AUTH_URL)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir en el navegador' }));

    await waitFor(() => expect(llamadas(host, 'POST /v1/mail/connect')).toHaveLength(2));
    expect(await screen.findByDisplayValue(OTRO_ENLACE)).toBeTruthy();
    expect(screen.queryByDisplayValue(AUTH_URL)).toBeNull();
  });

  it('Abrir en el navegador queda deshabilitado mientras la nueva petición corre', async () => {
    let liberar: () => void = () => {};
    let conexiones = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const { pathname } = new URL(url, 'http://localhost');
        if (pathname === '/v1/mail/status') return respuesta(CON_CLIENTE);
        if (pathname === '/v1/mail/connect') {
          conexiones += 1;
          if (conexiones === 1) return respuesta({ auth_url: AUTH_URL, opened: false });
          await new Promise<void>((resolve) => {
            liberar = resolve;
          });
          return respuesta({ auth_url: AUTH_URL, opened: true });
        }
        throw new Error(`ruta sin libreto: ${pathname}`);
      }),
    );
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    expect(await screen.findByDisplayValue(AUTH_URL)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir en el navegador' }));

    await waitFor(() => expect(conexiones).toBe(2));
    expect((screen.getByRole('button', { name: 'Abrir en el navegador' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => liberar());
    await waitFor(() => expect((screen.getByRole('button', { name: 'Abrir en el navegador' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('una lectura vieja que llega después no pisa la más nueva', async () => {
    const pendientes: Array<(valor: ReturnType<typeof respuesta>) => void> = [];
    // Sólo se retienen las lecturas del correo de Gmail; las cuentas IMAP contestan al toque.
    const fetchMock = vi.fn((url: string) =>
      url.includes('/v1/mail/imap')
        ? Promise.resolve(respuesta({ locked: false, accounts: [], providers: [], unsupported: {} }))
        : new Promise<ReturnType<typeof respuesta>>((resolve) => pendientes.push(resolve)),
    );
    const lecturas = () => fetchMock.mock.calls.filter(([url]) => !url.includes('/v1/mail/imap')).length;
    vi.stubGlobal('fetch', fetchMock);
    render(<MailSection defaultOpen />);

    await waitFor(() => expect(lecturas()).toBe(1));
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(lecturas()).toBe(2));

    const [vieja, nueva] = pendientes;
    if (!vieja || !nueva) throw new Error('faltan las dos lecturas pendientes');
    // La lectura nueva llega primero; la vieja (que salió antes) llega después.
    await act(async () => {
      nueva(respuesta({ ...CON_CLIENTE, accounts: [CUENTA] }));
    });
    expect(await screen.findAllByText(CUENTA.email)).toHaveLength(2);
    await act(async () => {
      vieja(respuesta({ ...CON_CLIENTE, accounts: [] }));
    });
    expect(screen.getAllByText(CUENTA.email)).toHaveLength(2);
    expect(screen.queryByText('Sin cuentas')).toBeNull();
  });

  it('sin host, dice que no se pudo hablar con Daimon y no muestra el error del navegador', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<MailSection defaultOpen />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(await screen.findByText(/No se pudo hablar con el host de Daimon/)).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  });

  it('si el host no tiene el correo (404 en el estado), lo dice con calma y no muestra formularios ni el error', async () => {
    mockHost({ 'GET /v1/mail/status': [[404, { detail: 'Not Found' }]] });
    render(<MailSection defaultOpen />);

    expect(await screen.findByText('Para usar el correo hay que actualizar y reiniciar el host de Daimon.')).toBeTruthy();
    expect(screen.queryByText('Not Found')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Leyendo el correo…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar cliente' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Conectar Gmail' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Empezar de nuevo' })).toBeNull();
  });

  it('muestra el motivo que da el host y no el secreto', async () => {
    mockHost({
      'GET /v1/mail/status': [CON_CLIENTE],
      'POST /v1/mail/connect': [[409, { detail: 'Falta el cliente de Google. Guardalo primero.' }]],
    });
    render(<MailSection defaultOpen />);

    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Gmail' }));
    expect(await screen.findByText('Falta el cliente de Google. Guardalo primero.')).toBeTruthy();
  });

  describe('la cajita', () => {
    it('arranca cerrada y dice cuántas cuentas hay', async () => {
      mockHost({ 'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [CUENTA, OTRA] }] });
      render(<MailSection />);

      expect(await screen.findByText('2 cuentas')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Conectar Gmail' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /^Gmail/ }));
      expect(screen.getByRole('button', { name: 'Agregar otra cuenta' })).toBeTruthy();
      expect(screen.getByText(CUENTA.email)).toBeTruthy();
    });

    it('sin cliente dice que falta configurar; con una cuenta vencida, que pide reconectar', async () => {
      mockHost({ 'GET /v1/mail/status': [SIN_CLIENTE] });
      const { unmount } = render(<MailSection />);
      expect(await screen.findByText('sin configurar')).toBeTruthy();
      unmount();

      mockHost({ 'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [{ ...CUENTA, status: 'reconnect' }] }] });
      render(<MailSection />);
      expect(await screen.findByText('pide reconectar')).toBeTruthy();
    });
    it('cada cuenta conectada tiene su propia cajita, con su logo oficial y su dirección', async () => {
      const OUTLOOK = { email: 'yo@outlook.com', status: 'ok', connected_at: '2026-12-12T21:00:00+00:00', imap_host: 'outlook.office365.com', provider: 'outlook' };
      mockHost({
        'GET /v1/mail/status': [{ ...CON_CLIENTE, accounts: [CUENTA] }],
        'GET /v1/mail/imap': [{ locked: false, accounts: [OUTLOOK], providers: [], unsupported: {}, outlook: true }],
      });
      render(<MailSection />);

      const cajita = await screen.findByRole('button', { name: /^Outlook/ });
      expect(cajita.textContent).toContain(OUTLOOK.email);
      expect(cajita.querySelector('img[data-mail-logo="outlook"]')).not.toBeNull();
      // Gmail dice su dirección en vez de «1 cuenta», y lleva su logo oficial.
      const gmail = screen.getByRole('button', { name: /^Gmail/ });
      expect(gmail.textContent).toContain(CUENTA.email);
      expect(gmail.querySelector('img[data-mail-logo="gmail"]')).not.toBeNull();

      // Abierta, muestra esa cuenta para quitarla, sin el formulario de agregar otra.
      fireEvent.click(cajita);
      expect(screen.getByRole('button', { name: 'Quitar' })).toBeTruthy();
      expect(screen.queryByPlaceholderText('Contraseña de aplicación')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Conectar Outlook' })).toBeNull();
    });
  });
});
