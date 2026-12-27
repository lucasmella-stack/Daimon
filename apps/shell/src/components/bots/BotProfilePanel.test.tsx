// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Bot } from '../../app/botsApi';
import { BotProfilePanel } from './BotProfilePanel';

const BOT: Bot = {
  id: 'bot_1',
  name: 'YouTube',
  mission: 'Manejar el canal.',
  personality: '',
  eye_style: 'daimon',
  shell_color: 'rojo',
  model: 'local',
  effort: '',
  daily_wakeups: 48,
  mail_account: '',
  unread: 0,
  tools: [],
  archived: false,
  created_at: '',
  updated_at: '',
  last_message: '',
  last_at: '',
};

type Archivo = { name: string; type: string; size: number; modified: number };

/** Un host falso: la computadora (encendida o no) y una carpeta con dos niveles. */
function host(estado: { exists: boolean; state: string }, carpeta: Record<string, Archivo[]> = {}) {
  const pedidos: { url: string; method: string; body?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      pedidos.push({ url, method, body: init.body as string | undefined });
      if (url.includes('/files/save')) {
        const { path } = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ saved: `/home/ana/Descargas/Daimon/bot_1/${path.split('/').pop()}` }));
      }
      if (url.includes('/files?')) {
        const path = new URL(url, 'http://x').searchParams.get('path') ?? '';
        return new Response(JSON.stringify({ path, files: carpeta[path] ?? [] }));
      }
      if (url.includes('/vault')) return new Response(JSON.stringify({ entries: [] }));
      return new Response(JSON.stringify({ ...estado, control: 'bot', request: null, error: null, docker: true, server: null }));
    }),
  );
  return pedidos;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BotProfilePanel', () => {
  it('guarda sólo lo que cambiaste', async () => {
    host({ exists: false, state: 'sin_crear' });
    const onSave = vi.fn(async () => null);
    render(<BotProfilePanel bot={BOT} onSave={onSave} onClose={() => {}} />);
    const guardar = screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement;
    expect(guardar.disabled).toBe(true);
    // Fijo abajo, fuera de lo que se desplaza.
    expect(guardar.closest('footer')).toBeTruthy();
    expect(guardar.closest('.overflow-y-auto')).toBeNull();
    fireEvent.change(screen.getByLabelText('Misión'), { target: { value: 'Manejar el canal y el Instagram.' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Azul' }));
    fireEvent.click(guardar);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ mission: 'Manejar el canal y el Instagram.', shell_color: 'azul' }));
    expect(await screen.findByText('Guardado.')).toBeTruthy();
  });

  it('si el host rechaza, lo dice', async () => {
    host({ exists: false, state: 'sin_crear' });
    render(<BotProfilePanel bot={BOT} onSave={async () => 'nombre repetido'} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Otro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('nombre repetido');
  });

  it('sin computadora no hay archivos ni bóveda, y lo explica', async () => {
    host({ exists: false, state: 'sin_crear' });
    render(<BotProfilePanel bot={BOT} onSave={async () => null} onClose={() => {}} />);
    expect(await screen.findByText(/creala desde «Computadora»/)).toBeTruthy();
    expect(screen.getByText(/La bóveda aparece/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Bóveda/ })).toBeNull();
  });

  it('con la computadora encendida recorre su carpeta y guarda un archivo en Descargas', async () => {
    const pedidos = host(
      { exists: true, state: 'encendida' },
      {
        '': [{ name: 'Descargas', type: 'dir', size: 4096, modified: 1 }],
        Descargas: [{ name: 'informe.pdf', type: 'file', size: 2048, modified: 1 }],
      },
    );
    render(<BotProfilePanel bot={BOT} onSave={async () => null} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Descargas' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Guardar informe.pdf en Descargas' }));
    expect(await screen.findByText(/Guardado en .*informe\.pdf/)).toBeTruthy();
    const guardado = pedidos.find((p) => p.url.includes('/files/save'));
    expect(JSON.parse(guardado!.body!)).toEqual({ path: 'Descargas/informe.pdf' });
    expect(screen.getByRole('button', { name: /Bóveda/ })).toBeTruthy();
  });

  it('apagada no pide la carpeta', async () => {
    const pedidos = host({ exists: true, state: 'apagada' });
    render(<BotProfilePanel bot={BOT} onSave={async () => null} onClose={() => {}} />);
    expect(await screen.findByText(/Encendé su computadora/)).toBeTruthy();
    expect(pedidos.some((p) => p.url.includes('/files'))).toBe(false);
  });

  it('la misión en un bloque se lee en renglones, y mirarla no la cambia', () => {
    host({ exists: false, state: 'sin_crear' });
    render(<BotProfilePanel bot={{ ...BOT, mission: 'Manejar el canal. Subí un video. Contestá los comentarios.' }} onSave={async () => null} onClose={() => {}} />);
    expect((screen.getByLabelText('Misión') as HTMLTextAreaElement).value).toBe('Manejar el canal.\n\n- Subí un video.\n- Contestá los comentarios.');
    expect((screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('las notificaciones se apagan al toque, sin Guardar', async () => {
    host({ exists: false, state: 'sin_crear' });
    const onSave = vi.fn(async () => null);
    render(<BotProfilePanel bot={BOT} onSave={onSave} onClose={() => {}} />);
    const interruptor = screen.getByRole('switch', { name: 'Notificaciones' });
    expect(interruptor.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(interruptor);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ notify: false }));
  });
});
