// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getSense: vi.fn(), setSense: vi.fn() }));
const providers = vi.hoisted(() => ({ listProviderConnections: vi.fn(), discoverProviderModels: vi.fn() }));
vi.mock('../../app/sensesApi', () => api);
vi.mock('../../app/providerConnectionsApi', () => providers);
const permission = vi.hoisted(() => ({ getScreenPermission: vi.fn(), forgetScreenPermission: vi.fn() }));
vi.mock('../../app/screenPermission', () => permission);

import { CompanionStartModal } from './CompanionStartModal';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  api.getSense.mockResolvedValue({ target: 'local', model: null, available: true });
  providers.listProviderConnections.mockResolvedValue({ connections: [] });
  providers.discoverProviderModels.mockResolvedValue({ ok: true, models: [] });
  permission.getScreenPermission.mockResolvedValue({ native: false, granted: false });
  permission.forgetScreenPermission.mockResolvedValue(true);
});

const DEEPSEEK = { id: 'pc_ds', provider: 'deepseek', label: 'x', default_model: 'deepseek-v4-pro', api_key_configured: true, active: true, status: 'available', model_count: 2, tags: {} };
const withDeepSeek = () => {
  providers.listProviderConnections.mockResolvedValue({ connections: [DEEPSEEK] });
  // Un modelo de voz o de oído en el catálogo (Xiaomi trae varios) no es para ver: no se ofrece.
  providers.discoverProviderModels.mockResolvedValue({ ok: true, models: ['deepseek-flash', 'deepseek-v4-pro', 'mimo-v2.5-tts', 'mimo-v2.5-asr'] });
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Lo que dice de la vista y del permiso está en el «?» de Visión (17/12): se abre si no lo está. */
async function ayuda() {
  const hint = await screen.findByRole('button', { name: 'Qué es «Visión»' });
  if (hint.getAttribute('aria-expanded') !== 'true') fireEvent.click(hint);
}

function mount(over: Partial<Parameters<typeof CompanionStartModal>[0]> = {}) {
  const props = { open: true, name: 'Daimon', reply: 'voice' as const, onStart: vi.fn(), onClose: vi.fn(), ...over };
  render(<CompanionStartModal {...props} />);
  return props;
}

// Pedido de Lucas (6/10): al poner Daimon acompañante, un modal simple con un
// interruptor (voz o escrito) y el aviso de que va a ver la pantalla.
// «Respuesta» y «Visión» a secas, y lo de abajo en el «?» para no cargar el formulario.
describe('CompanionStartModal: rótulos cortos y la explicación en el «?»', () => {
  it('dice Respuesta y Visión, y lo que lee la vista sale recién al tocar el «?»', async () => {
    mount();
    expect(screen.getByText('Respuesta')).toBeTruthy();
    expect(screen.getByText('Visión')).toBeTruthy();
    expect(screen.queryByText(/¿Cómo te contesta\?|¿Con qué ve\?/)).toBeNull();
    expect(screen.queryByText(/sólo mira tu pantalla/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Visión»' }));
    expect(await screen.findByText(/sólo mira tu pantalla cuando le señalás algo/)).toBeTruthy();
  });
});

describe('CompanionStartModal: antes de sacar a Daimon', () => {
  it('pregunta cómo contesta, arrancando en lo último que elegiste', async () => {
    mount({ reply: 'text' });

    expect(await screen.findByRole('radio', { name: 'Por escrito' })).toHaveProperty('ariaChecked', 'true');
    expect(screen.getByRole('radio', { name: 'Por voz' })).toHaveProperty('ariaChecked', 'false');
  });

  it('sacarlo avisa con el modo elegido', async () => {
    const props = mount();
    fireEvent.click(await screen.findByRole('radio', { name: 'Por escrito' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sacar a Daimon' }));

    expect(props.onStart).toHaveBeenCalledWith('text');
  });

  it('cancelar no saca a nadie', async () => {
    const props = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));

    expect(props.onClose).toHaveBeenCalled();
    expect(props.onStart).not.toHaveBeenCalled();
  });

  // La persona tiene que saber, antes de sacarlo, que va a ver su pantalla y quién lo lee.
  it('avisa que ve la pantalla sólo cuando se le señala, y que con la vista local nada sale de la máquina', async () => {
    mount();

    await ayuda();
    expect(await screen.findByText(/sólo mira tu pantalla cuando le señalás algo/)).toBeTruthy();
    await ayuda();
    expect(await screen.findByText(/lo lee tu modelo local: no sale de esta máquina/)).toBeTruthy();
  });

  it('con la vista en nube dice a qué proveedor se manda lo señalado', async () => {
    api.getSense.mockResolvedValue({ target: 'pc_ds', model: 'deepseek-flash', available: true });
    withDeepSeek();
    mount();

    await ayuda();
    expect(await screen.findByText(/se manda a DeepSeek/)).toBeTruthy();
    await ayuda();
    expect(screen.queryByText(/no sale de esta máquina/)).toBeNull();
  });

  it('si el host no dice con qué ve, no afirma que es local', async () => {
    api.getSense.mockRejectedValue(new Error('host caído'));
    mount();

    await waitFor(() => expect(api.getSense).toHaveBeenCalled());
    await ayuda();
    expect(await screen.findByText(/No pude saber con qué modelo ve/)).toBeTruthy();
    await ayuda();
    expect(screen.queryByText(/no sale de esta máquina/)).toBeNull();
  });

  // "Vista configurable": se elige ahí mismo con qué ve, sin ir a Cerebro → Modelos.
  it('deja elegir con qué ve: el modelo local o un modelo de una conexión', async () => {
    withDeepSeek();
    mount();

    fireEvent.click(await screen.findByRole('button', { name: /Con qué ve/ }));
    await waitFor(() =>
      expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
        'Tu modelo local',
        'DeepSeek V4.1 Flash · DeepSeek',
        'DeepSeek V4 Pro · DeepSeek',
      ]),
    );
  });

  const pick = async (label: string) => {
    fireEvent.click(await screen.findByRole('button', { name: /Con qué ve/ }));
    fireEvent.click(await screen.findByRole('option', { name: label }));
  };
  const start = () => fireEvent.click(screen.getByRole('button', { name: 'Sacar a Daimon' }));

  // Optimus (7/10): elegir en el desplegable guardaba en el host en el acto. "Cancelar" cerraba
  // el modal y la vista quedaba en nube para TODAS las imágenes del chat, no sólo lo señalado.
  it('elegir un modelo de nube avisa a quién se va a mandar, pero todavía no guarda nada', async () => {
    withDeepSeek();
    mount();

    await pick('DeepSeek V4.1 Flash · DeepSeek');

    await ayuda();
    expect(await screen.findByText(/se manda a DeepSeek/)).toBeTruthy();
    expect(api.setSense).not.toHaveBeenCalled();
  });

  it('cancelar después de elegir un modelo no cambia con qué ve', async () => {
    withDeepSeek();
    const props = mount();
    await pick('DeepSeek V4.1 Flash · DeepSeek');

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    expect(props.onClose).toHaveBeenCalled();
    expect(api.setSense).not.toHaveBeenCalled();
  });

  it('sacarlo guarda la elección en el host y recién entonces lo saca', async () => {
    withDeepSeek();
    let accept!: (route: unknown) => void;
    api.setSense.mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    const props = mount();
    await pick('DeepSeek V4.1 Flash · DeepSeek');

    start();
    await waitFor(() => expect(api.setSense).toHaveBeenCalledWith('vision', 'pc_ds', 'deepseek-flash', undefined));
    expect(props.onStart).not.toHaveBeenCalled();

    accept({ target: 'pc_ds', model: 'deepseek-flash', available: true });
    await waitFor(() => expect(props.onStart).toHaveBeenCalledWith('voice'));
  });

  it('sin tocar con qué ve, sacarlo no le pregunta nada al host', async () => {
    withDeepSeek();
    const props = mount();
    await ayuda();
    await screen.findByText(/lo lee tu modelo local/);

    start();

    await waitFor(() => expect(props.onStart).toHaveBeenCalledWith('voice'));
    expect(api.setSense).not.toHaveBeenCalled();
  });

  // La prueba del host tarda unos segundos y "Cancelar" sigue a mano: si se cancela en ese
  // rato, cuando el host contesta Daimon no puede salir igual.
  it('cancelar mientras el host prueba el modelo no saca a Daimon cuando el host contesta', async () => {
    withDeepSeek();
    let accept!: (route: unknown) => void;
    api.setSense.mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    const props = { open: true, name: 'Daimon', reply: 'voice' as const, onStart: vi.fn(), onClose: vi.fn() };
    const view = render(<CompanionStartModal {...props} />);
    await pick('DeepSeek V4.1 Flash · DeepSeek');
    start();
    await ayuda();
    await screen.findByText(/Comprobando que ese modelo vea/);

    // Lo que hace la app al cancelar: cierra el modal.
    view.rerender(<CompanionStartModal {...props} open={false} />);
    accept({ target: 'pc_ds', model: 'deepseek-flash', available: true });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(props.onStart).not.toHaveBeenCalled();
  });

  // El host le muestra una imagen de prueba al modelo: si no ve, lo rechaza y lo dice.
  it('si el modelo elegido no ve, muestra el motivo, no lo saca y la vista queda como estaba', async () => {
    withDeepSeek();
    api.setSense.mockRejectedValue(new Error('deepseek-v4-pro no ve imágenes: no reconoció la imagen de prueba.'));
    const props = mount();
    await pick('DeepSeek V4 Pro · DeepSeek');

    start();

    expect(await screen.findByText('deepseek-v4-pro no ve imágenes: no reconoció la imagen de prueba.')).toBeTruthy();
    await ayuda();
    expect(screen.getByText(/lo lee tu modelo local: no sale de esta máquina/)).toBeTruthy();
    expect(props.onStart).not.toHaveBeenCalled();
  });

  it('mientras el host prueba el modelo lo dice, y no deja sacar a Daimon a medias', async () => {
    withDeepSeek();
    api.setSense.mockReturnValue(new Promise(() => {}));
    const props = mount();
    await pick('DeepSeek V4.1 Flash · DeepSeek');

    start();

    await ayuda();
    expect(await screen.findByText(/Comprobando que ese modelo vea/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sacar a Daimon' })).toHaveProperty('disabled', true);
    expect(props.onStart).not.toHaveBeenCalled();
  });

  // En Linux el permiso de pantalla queda guardado: la persona tiene que poder verlo y retirarlo.
  it('con el permiso de pantalla ya dado lo dice, y deja olvidarlo', async () => {
    permission.getScreenPermission.mockResolvedValue({ native: true, granted: true });
    mount();

    await ayuda();
    expect(await screen.findByText(/El sistema ya le dio permiso para ver la pantalla/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Olvidar el permiso' }));

    await waitFor(() => expect(permission.forgetScreenPermission).toHaveBeenCalledTimes(1));
    await ayuda();
    expect(await screen.findByText(/La primera vez que le señales algo, el sistema te va a pedir permiso/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Olvidar el permiso' })).toBeNull();
  });

  it('sin permiso todavía, avisa que el sistema va a preguntar y dónde buscar el diálogo', async () => {
    permission.getScreenPermission.mockResolvedValue({ native: true, granted: false });
    mount();

    await ayuda();
    expect((await screen.findByText(/La primera vez que le señales algo/)).textContent).toContain('Alt+Tab');
    expect(screen.queryByRole('button', { name: 'Olvidar el permiso' })).toBeNull();
  });

  it('si no se pudo olvidar, lo dice y el permiso sigue figurando', async () => {
    permission.getScreenPermission.mockResolvedValue({ native: true, granted: true });
    permission.forgetScreenPermission.mockRejectedValue(new Error('No se pudo olvidar el permiso de pantalla (permission denied).'));
    mount();

    await ayuda();
    fireEvent.click(await screen.findByRole('button', { name: 'Olvidar el permiso' }));

    expect(await screen.findByText('No se pudo olvidar el permiso de pantalla (permission denied).')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Olvidar el permiso' })).toBeTruthy();
  });

  // Si el sistema no retira el permiso, Daimon borra igual su token: el aviso sale, pero ya no
  // puede seguir diciendo "el sistema ya le dio permiso" ni ofrecer olvidarlo otra vez.
  it('si Daimon lo olvidó pero el sistema no lo retiró, lo dice y deja de figurar como dado', async () => {
    permission.getScreenPermission
      .mockResolvedValueOnce({ native: true, granted: true })
      .mockResolvedValue({ native: true, granted: false });
    permission.forgetScreenPermission.mockRejectedValue(new Error('Daimon ya no lo tiene, pero el sistema no retiró el permiso: sin respuesta.'));
    mount();

    await ayuda();
    fireEvent.click(await screen.findByRole('button', { name: 'Olvidar el permiso' }));

    await ayuda();
    expect(await screen.findByText(/el sistema no retiró el permiso/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Olvidar el permiso' })).toBeNull());
  });

  // Retirarlo del sistema tarda un momento. Un segundo clic en ese rato encontraba el
  // candado tomado y contestaba "Daimon está mirando la pantalla", que no era cierto.
  it('mientras lo olvida lo dice, y no deja pedirlo dos veces', async () => {
    permission.getScreenPermission.mockResolvedValue({ native: true, granted: true });
    let done!: (had: boolean) => void;
    permission.forgetScreenPermission.mockReturnValue(new Promise<boolean>((resolve) => { done = resolve; }));
    mount();

    await ayuda();
    fireEvent.click(await screen.findByRole('button', { name: 'Olvidar el permiso' }));
    const busy = await screen.findByRole('button', { name: 'Olvidando…' });
    expect(busy).toHaveProperty('disabled', true);
    fireEvent.click(busy);
    expect(permission.forgetScreenPermission).toHaveBeenCalledTimes(1);

    done(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Olvid/ })).toBeNull());
  });

  it('donde la captura no es nativa (Windows, navegador) no habla de permisos guardados', async () => {
    mount();
    await ayuda();
    await screen.findByText(/sólo mira tu pantalla cuando le señalás algo/);
    await ayuda();
    expect(screen.queryByText(/permiso/)).toBeNull();
  });

  it('cerrado no pregunta nada al host', () => {
    mount({ open: false });
    expect(api.getSense).not.toHaveBeenCalled();
  });
});
