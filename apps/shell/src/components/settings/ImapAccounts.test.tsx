// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { MailSection } from './MailSection';

const CLAVE = 'clave-de-app-SECRETA';
const PROVEEDORES = [
  { id: 'icloud', label: 'iCloud', domains: ['icloud.com', 'me.com'], hint: 'Creá una contraseña específica de app en tu cuenta de Apple.' },
];
const NO_POR_IMAP = { 'hotmail.com': 'Outlook y Hotmail ya no aceptan contraseña por IMAP.' };

type Llamada = { path: string; method: string; body?: string };

/** Un host con Gmail sin configurar y las cuentas IMAP que diga `cuentas`. */
function host(
  options: {
    cuentas?: string[];
    locked?: boolean;
    rechazo?: string;
    sinRuta?: boolean;
    outlook?: boolean;
    vencidas?: string[];
  } = {},
) {
  let cuentas = [...(options.cuentas ?? [])];
  let locked = options.locked ?? false;
  const llamadas: Llamada[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname;
      const method = init?.method ?? 'GET';
      llamadas.push({ path, method, body: init?.body as string | undefined });
      if (path === '/v1/mail/status') return Response.json({ client_id: null, locked: false, accounts: [] });
      if (options.sinRuta) return Response.json({ detail: 'Not Found' }, { status: 404 });
      if (path === '/v1/mail/imap/accounts' && method === 'POST') {
        if (options.rechazo) return Response.json({ detail: options.rechazo }, { status: 400 });
        const email = JSON.parse(init!.body as string).email;
        cuentas.push(email);
        return Response.json({ email, status: 'ok', connected_at: 'ahora', imap_host: 'imap.mail.me.com' });
      }
      if (path === '/v1/mail/imap/outlook' && method === 'POST') {
        return Response.json({ auth_url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1', opened: true });
      }
      if (path.startsWith('/v1/mail/imap/accounts/') && method === 'DELETE') {
        cuentas = cuentas.filter((c) => c !== decodeURIComponent(path.split('/').pop()!));
        return Response.json({ ok: true });
      }
      if (path === '/v1/mail/imap' && method === 'DELETE') {
        cuentas = [];
        locked = false;
        return Response.json({ ok: true });
      }
      return Response.json({
        locked,
        accounts: locked
          ? []
          : cuentas.map((email) => ({
              email,
              status: options.vencidas?.includes(email) ? 'reconnect' : 'ok',
              connected_at: 'ahora',
              imap_host: email.endsWith('@outlook.com') ? 'outlook.office365.com' : 'imap.mail.me.com',
              provider: email.endsWith('@outlook.com') ? 'outlook' : 'icloud',
            })),
        providers: PROVEEDORES,
        unsupported: NO_POR_IMAP,
        ...(options.outlook === undefined ? {} : { outlook: options.outlook }),
      });
    }),
  );
  return Object.assign(llamadas, { sumar: (email: string) => cuentas.push(email) });
}

function abrir() {
  fireEvent.click(screen.getByRole('button', { name: /^Otra cuenta/ }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Otra cuenta de correo (IMAP)', () => {
  it('es una cajita al lado de Gmail, cerrada, que dice cuántas cuentas hay', async () => {
    host({ cuentas: ['ana@icloud.com', 'bob@me.com'] });
    render(<MailSection />);
    expect(await screen.findByText('2 cuentas')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Gmail/ })).toBeTruthy();
    expect(screen.queryByLabelText('Dirección')).toBeNull();
    // Cada cuenta tiene además su propia cajita, con su dirección.
    expect(screen.getByRole('button', { name: /^iCloud.*ana@icloud\.com/ })).toBeTruthy();
    // «Otra cuenta» es para agregar: las conectadas ya tienen su cajita y no se repiten.
    abrir();
    expect(await screen.findByLabelText('Dirección')).toBeTruthy();
    expect(screen.getAllByText('ana@icloud.com')).toHaveLength(1);
    expect(screen.queryByText('por imap.mail.me.com')).toBeNull();
  });

  it('con Outlook ya conectado, «Otra cuenta» no ofrece Outlook ni lo explica: eso va en la cajita de Outlook', async () => {
    host({ outlook: true, cuentas: ['ana@outlook.com'] });
    render(<MailSection />);
    await screen.findByText('1 cuenta');
    abrir();
    await screen.findByLabelText('Dirección');
    expect(screen.queryByRole('button', { name: 'Conectar Outlook' })).toBeNull();
    expect(screen.queryByText(/sin\s+contraseña de aplicación/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Outlook.*ana@outlook\.com/ }));
    expect(await screen.findByRole('button', { name: 'Agregar otra cuenta de Outlook' })).toBeTruthy();
  });

  it('con un proveedor conocido pide sólo la dirección y la contraseña, y la contraseña viaja una vez', async () => {
    const llamadas = host();
    const { container } = render(<MailSection />);
    expect(await screen.findByText('iCloud, Yahoo y más')).toBeTruthy();
    abrir();
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: 'ana@icloud.com' } });
    expect(screen.getByText('Creá una contraseña específica de app en tu cuenta de Apple.')).toBeTruthy();
    expect(screen.queryByLabelText('Servidor de entrada')).toBeNull();
    const clave = screen.getByLabelText('Contraseña de aplicación') as HTMLInputElement;
    expect(clave.type).toBe('password');
    expect(clave.autocomplete).toBe('new-password');
    fireEvent.change(clave, { target: { value: CLAVE } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

    expect((await screen.findByRole('status')).textContent).toBe('Conectada: ana@icloud.com');
    const posts = llamadas.filter((l) => l.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]!.body!)).toEqual({ email: 'ana@icloud.com', password: CLAVE });
    expect(await screen.findByText('1 cuenta')).toBeTruthy();
    expect((screen.getByLabelText('Contraseña de aplicación') as HTMLInputElement).value).toBe('');
    expect(container.innerHTML).not.toContain(CLAVE);
  });

  it('con un dominio propio pide los servidores y los manda', async () => {
    const llamadas = host();
    render(<MailSection />);
    await screen.findByText('iCloud, Yahoo y más');
    abrir();
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: 'yo@midominio.com.ar' } });
    fireEvent.change(screen.getByLabelText('Servidor de entrada'), { target: { value: 'mail.midominio.com.ar' } });
    fireEvent.change(screen.getByLabelText('Servidor de salida'), { target: { value: 'mail.midominio.com.ar' } });
    fireEvent.change(screen.getByLabelText('Puerto de salida'), { target: { value: '587x' } });
    fireEvent.change(screen.getByLabelText('Seguridad de salida'), { target: { value: 'starttls' } });
    fireEvent.change(screen.getByLabelText('Contraseña de aplicación'), { target: { value: CLAVE } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
    await screen.findByRole('status');
    expect(JSON.parse(llamadas.find((l) => l.method === 'POST')!.body!)).toEqual({
      email: 'yo@midominio.com.ar',
      password: CLAVE,
      imap_host: 'mail.midominio.com.ar',
      imap_port: 993,
      imap_security: 'ssl',
      smtp_host: 'mail.midominio.com.ar',
      smtp_port: 587,
      smtp_security: 'starttls',
    });
  });

  it('un dominio que no va por IMAP lo dice y no deja conectar', async () => {
    host();
    render(<MailSection />);
    await screen.findByText('iCloud, Yahoo y más');
    abrir();
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: 'yo@hotmail.com' } });
    fireEvent.change(screen.getByLabelText('Contraseña de aplicación'), { target: { value: CLAVE } });
    expect(screen.getByText('Outlook y Hotmail ya no aceptan contraseña por IMAP.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Conectar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Servidor de entrada')).toBeNull();
  });

  it('si el servidor rechaza, lo dice y vacía la contraseña', async () => {
    host({ rechazo: 'El servidor de entrada rechazó el usuario o la contraseña.' });
    render(<MailSection />);
    await screen.findByText('iCloud, Yahoo y más');
    abrir();
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: 'ana@icloud.com' } });
    fireEvent.change(screen.getByLabelText('Contraseña de aplicación'), { target: { value: CLAVE } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('rechazó el usuario o la contraseña');
    expect((screen.getByLabelText('Contraseña de aplicación') as HTMLInputElement).value).toBe('');
    expect(screen.getByText('iCloud, Yahoo y más')).toBeTruthy();
  });

  it('quitar pide confirmar y avisa que la contraseña sigue en el proveedor', async () => {
    const llamadas = host({ cuentas: ['ana@icloud.com'] });
    render(<MailSection />);
    await screen.findByText('1 cuenta');
    fireEvent.click(screen.getByRole('button', { name: /^iCloud.*ana@icloud\.com/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(llamadas.some((l) => l.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, quitar' }));
    expect((await screen.findByRole('status')).textContent).toContain('sigue existiendo en tu proveedor');
    expect(llamadas.filter((l) => l.method === 'DELETE').map((l) => l.path)).toEqual(['/v1/mail/imap/accounts/ana%40icloud.com']);
    await waitFor(() => expect(screen.queryByText('ana@icloud.com')).toBeNull());
  });

  it('con las cuentas ilegibles sólo ofrece empezar de nuevo, con confirmación', async () => {
    const llamadas = host({ locked: true });
    render(<MailSection />);
    expect(await screen.findByText('no se puede leer')).toBeTruthy();
    abrir();
    expect(screen.queryByLabelText('Dirección')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar de nuevo' }));
    expect(llamadas.some((l) => l.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sí, borrar' }));
    expect(await screen.findByLabelText('Dirección')).toBeTruthy();
    expect(llamadas.filter((l) => l.method === 'DELETE').map((l) => l.path)).toEqual(['/v1/mail/imap']);
  });

  it('con un host viejo sin estas rutas, Gmail sigue andando y la cajita lo dice', async () => {
    host({ sinRuta: true });
    render(<MailSection />);
    expect(await screen.findByText('no disponible')).toBeTruthy();
    abrir();
    expect(screen.getByText(/Este host todavía no conecta otras cuentas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Gmail/ }));
    expect(screen.queryByText(/Este host todavía no conecta/)).toBeNull();
  });

  it('«Sin cifrar» sólo aparece si el servidor es esta misma compu', async () => {
    host();
    render(<MailSection />);
    await screen.findByText('iCloud, Yahoo y más');
    abrir();
    fireEvent.change(screen.getByLabelText('Dirección'), { target: { value: 'yo@midominio.com.ar' } });
    const opciones = () => Array.from((screen.getByLabelText('Seguridad de entrada') as HTMLSelectElement).options).map((o) => o.value);
    fireEvent.change(screen.getByLabelText('Servidor de entrada'), { target: { value: 'mail.midominio.com.ar' } });
    expect(opciones()).toEqual(['ssl', 'starttls']);
    fireEvent.change(screen.getByLabelText('Servidor de entrada'), { target: { value: '127.0.0.1' } });
    expect(opciones()).toEqual(['ssl', 'starttls', 'plain']);
  });

  it('una cuenta IMAP que viene en el estado del correo no cuenta como Gmail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = new URL(url, 'http://localhost').pathname;
        if (path === '/v1/mail/status') {
          return Response.json({
            client_id: 'id.apps.googleusercontent.com',
            locked: false,
            accounts: [{ email: 'ana@icloud.com', status: 'ok', connected_at: 'ahora', kind: 'imap' }],
          });
        }
        return Response.json({ locked: false, accounts: [{ email: 'ana@icloud.com', status: 'ok', connected_at: 'ahora' }], providers: PROVEEDORES, unsupported: {} });
      }),
    );
    render(<MailSection defaultOpen />);
    expect(await screen.findByText('sin cuentas')).toBeTruthy();
    expect(await screen.findByText('1 cuenta')).toBeTruthy();
    // Sólo en su propia cajita (iCloud), no en la lista abierta de Gmail.
    expect(await screen.findAllByText('ana@icloud.com')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^iCloud/ })).toBeTruthy();
  });

  it('una cuenta que el servidor dejó de aceptar lo dice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const path = new URL(url, 'http://localhost').pathname;
        if (path === '/v1/mail/status') return Response.json({ client_id: null, locked: false, accounts: [] });
        return Response.json({ locked: false, accounts: [{ email: 'ana@icloud.com', status: 'reconnect', connected_at: 'ahora' }], providers: PROVEEDORES, unsupported: {} });
      }),
    );
    render(<MailSection />);
    await screen.findByText('1 cuenta');
    fireEvent.click(screen.getByRole('button', { name: /^iCloud/ }));
    expect(screen.getByText('El servidor rechazó la contraseña: conectala de nuevo en «Otra cuenta».')).toBeTruthy();
  });

  it('Outlook se conecta con un botón: abre Microsoft, muestra el enlace y la cuenta aparece sola', async () => {
    const llamadas = host({ outlook: true });
    render(<MailSection />);
    await screen.findByText('iCloud, Yahoo y más');
    abrir();
    fireEvent.click(await screen.findByRole('button', { name: 'Conectar Outlook' }));
    const enlace = (await screen.findByLabelText('Enlace para entrar con Microsoft')) as HTMLInputElement;
    expect(enlace.value).toContain('login.microsoftonline.com');
    expect(llamadas.some((l) => l.path === '/v1/mail/imap/outlook' && l.method === 'POST')).toBe(true);
    // Ninguna contraseña viaja: el pedido va vacío.
    expect(llamadas.find((l) => l.path === '/v1/mail/imap/outlook')?.body).toBeUndefined();

    // La persona entra en el navegador y vuelve a Daimon.
    llamadas.sumar('ana@outlook.com');
    fireEvent.focus(window);
    expect(await screen.findByRole('button', { name: /^Outlook.*ana@outlook\.com/ })).toBeTruthy();
    expect((await screen.findByRole('status')).textContent).toBe('Conectada: ana@outlook.com');
    expect(screen.queryByLabelText('Enlace para entrar con Microsoft')).toBeNull();
  });

  it('con un host sin Outlook no hay botón', async () => {
    host({ outlook: false });
    render(<MailSection />);
    await screen.findByText('iCloud, Yahoo y más');
    abrir();
    await screen.findByLabelText('Dirección');
    expect(screen.queryByRole('button', { name: 'Conectar Outlook' })).toBeNull();
  });

  it('una cuenta de Outlook vencida pide volver a entrar con Microsoft, no una contraseña', async () => {
    host({ outlook: true, cuentas: ['ana@outlook.com'], vencidas: ['ana@outlook.com'] });
    render(<MailSection />);
    await screen.findByText('1 cuenta');
    fireEvent.click(screen.getByRole('button', { name: /^Outlook/ }));
    expect(await screen.findByText(/Microsoft pidió entrar de nuevo/)).toBeTruthy();
    expect(screen.queryByText(/rechazó la contraseña/)).toBeNull();
    // El botón que nombra el aviso está ahí mismo, no en otra cajita.
    expect(screen.getByRole('button', { name: 'Conectar Outlook' })).toBeTruthy();
  });

  it('cada cuenta lleva el logo de su proveedor', async () => {
    host({ outlook: true, cuentas: ['ana@outlook.com', 'ana@icloud.com'] });
    const { container } = render(<MailSection />);
    await screen.findByText('2 cuentas');
    await screen.findAllByText('ana@outlook.com');
    const logos = [...container.querySelectorAll('[data-mail-logo]')].map((el) => el.getAttribute('data-mail-logo'));
    expect(logos).toEqual(expect.arrayContaining(['outlook', 'icloud']));
  });
});

