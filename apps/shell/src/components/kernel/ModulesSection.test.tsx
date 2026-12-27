// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { setSelectedModule } from '../../hooks/useBrainTab';
import type { KernelModule, KernelState } from '../../app/kernel/types';
import { ModulesSection } from './ModulesSection';

const toggleModule = vi.fn().mockResolvedValue(undefined);
const createModule = vi.fn();
const draftModule = vi.fn();
const checkModule = vi.fn();
const removeModule = vi.fn();
const restoreModules = vi.fn();
let state: KernelState | null = null;

vi.mock('../../hooks/useKernelModules', () => ({
  useKernelModules: () => ({ state, toggleModule, createModule, draftModule, checkModule, removeModule, restoreModules }),
}));

function buildModule(overrides: Partial<KernelModule> = {}): KernelModule {
  return {
    id: 'uv',
    name: 'uv',
    domain: 'uv',
    role: 'module',
    keywords: ['uv', 'venv'],
    status: 'available',
    sizeBytes: 1024,
    corpusTokens: 5006,
    modelName: 'qwen3-vl-30b',
    artifactName: 'combo_uv.bin',
    ...overrides,
  };
}

afterEach(() => {
  setSelectedModule(null);
  toggleModule.mockClear();
  createModule.mockReset();
  draftModule.mockReset();
  checkModule.mockReset();
  removeModule.mockReset();
  restoreModules.mockReset();
  cleanup();
});

describe('ModulesSection', () => {
  it('lista los módulos del Cerebro con su contador de tokens', () => {
    state = { engine: {} as KernelState['engine'], kernel: null, modules: [buildModule()], loadedAt: 1 };
    render(<ModulesSection />);

    expect(screen.getByText('uv')).toBeTruthy();
    // 5006 tokens -> "5k" con la misma regla que usaba BrainNav, y cómo entra.
    expect(screen.getByText('5k · nativo')).toBeTruthy();
  });

  it('el Switch muestra si el chat puede usar el módulo, no si está en el slot', () => {
    state = {
      engine: {} as KernelState['engine'],
      kernel: null,
      modules: [
        buildModule({ status: 'available', enabled: true }),
        buildModule({ id: 'zod', name: 'zod', status: 'missing', enabled: false }),
      ],
      loadedAt: 1,
    };
    render(<ModulesSection />);

    expect(screen.getByRole('switch', { name: 'Apagar uv' }).getAttribute('aria-checked')).toBe('true');
    // Sin estado nativo igual se puede encender: entra por texto.
    const zod = screen.getByRole('switch', { name: 'Encender zod' });
    expect(zod.getAttribute('aria-checked')).toBe('false');
    expect((zod as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('5k · texto')).toBeTruthy();
  });

  it('apagar un módulo desde la cuadrícula llama a toggleModule con su id', () => {
    state = { engine: {} as KernelState['engine'], kernel: null, modules: [buildModule()], loadedAt: 1 };
    render(<ModulesSection />);

    act(() => {
      screen.getByRole('switch', { name: 'Apagar uv' }).click();
    });

    expect(toggleModule).toHaveBeenCalledWith('uv');
  });

  it('el manual de herramientas de un agente no se puede apagar', () => {
    state = {
      engine: {} as KernelState['engine'],
      kernel: null,
      modules: [buildModule({ id: 'toolcalling_code', name: 'toolcalling_code', extra: { engine: 'prompt' } })],
      loadedAt: 1,
    };
    render(<ModulesSection />);

    expect((screen.getByRole('switch', { name: 'Apagar toolcalling_code' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('seleccionar un módulo muestra su detalle ahí mismo, no manda a otra vista', () => {
    state = { engine: {} as KernelState['engine'], kernel: null, modules: [buildModule()], loadedAt: 1 };
    render(<ModulesSection />);

    act(() => {
      screen.getByText('uv').click();
    });

    // El detalle (ModuleDetail) muestra el dominio y el botón de cerrar; si
    // esto no aparece, el módulo se seleccionó pero no se dibuja en ningún
    // lado — justo la trampa que advierte el brief.
    expect(screen.getByRole('button', { name: 'Volver al cerebro' })).toBeTruthy();
  });

  it('cada módulo es un bloque como las conexiones y el abierto se ve elegido, como una tecla', () => {
    state = { engine: {} as KernelState['engine'], kernel: null, modules: [buildModule()], loadedAt: 1 };
    render(<ModulesSection />);
    // Abierto, el detalle repite el nombre: la baldosa es la de la cuadrícula.
    const tile = () => screen.getAllByText('uv')[0]!.closest('.rounded-xl') as HTMLElement;

    // Sin línea de contorno: el relleno marca el borde, como en Conexiones.
    expect(tile().classList.contains('deck-block')).toBe(true);
    expect(tile().classList.contains('border')).toBe(false);
    act(() => {
      tile().querySelector('button')!.click();
    });
    expect(tile().classList.contains('keycap')).toBe(true);
    expect(tile().classList.contains('deck-block')).toBe(false);
  });

  const WEB = buildModule({ id: 'react', name: 'react', extra: { origin: 'public', path: 'web/frontend/react' } });
  const PY = buildModule({ id: 'uv', name: 'uv', extra: { origin: 'public', path: 'tooling/python/uv' } });
  const SKILL = buildModule({ id: 'skill_tdd', name: 'skill_tdd', extra: { origin: 'public', path: 'process/tdd' } });
  const AGENT = buildModule({ id: 'toolcalling_code', name: 'toolcalling_code', extra: { engine: 'prompt', origin: 'prompt' } });
  const withModules = (...modules: KernelModule[]) => {
    state = { engine: {} as KernelState['engine'], kernel: null, modules, loadedAt: 1 };
  };
  const group = (name: string) => screen.getByRole('region', { name });

  it('van en grupos por tema, en orden, y un tema sin módulos no se dibuja', () => {
    withModules(PY, WEB, AGENT, SKILL);
    render(<ModulesSection />);
    const titles = screen.getAllByRole('region').map((section) => section.getAttribute('aria-label'));
    expect(titles).toEqual(['Formas de trabajar', 'Web y apps', 'Python', 'Agentes']);
    expect(group('Web y apps').textContent).toContain('react');
    expect(group('Web y apps').textContent).not.toContain('uv');
    expect(group('Python').textContent).toContain('uv');
    expect(group('Formas de trabajar').textContent).toContain('tdd');
  });

  it('cada título lleva su «?» y su «+», salvo el de los agentes, que no se crean a mano', () => {
    withModules(WEB, AGENT);
    render(<ModulesSection />);
    expect(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Agregar un módulo a Agentes/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Web y apps»' }));
    expect(screen.getByRole('dialog').textContent).toContain('Encendido, el chat lo usa cuando la pregunta lo nombra');
    fireEvent.click(screen.getByRole('button', { name: 'Qué es «Agentes»' }));
    expect(screen.getAllByRole('dialog').at(-1)!.textContent).toContain('no se apaga');
  });

  it('el detalle se abre debajo del grupo del módulo, no al pie de la página', () => {
    withModules(WEB, PY);
    render(<ModulesSection />);
    act(() => {
      screen.getByText('react').click();
    });
    const close = screen.getByRole('button', { name: 'Volver al cerebro' });
    expect(group('Web y apps').contains(close)).toBe(true);
    expect(group('Python').contains(close)).toBe(false);
  });

  // Lucas, 29/11: el detalle se abre al pie del grupo; si eso caía fuera de la vista no se notaba
  // que algo se había abierto.
  it('al abrir un módulo la pantalla va a su detalle, y al pasar a otro va al de ese', () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      withModules(WEB, PY);
      render(<ModulesSection />);
      expect(scrolled).toHaveLength(0);

      act(() => {
        screen.getByText('react').click();
      });
      expect(scrolled).toHaveLength(1);
      const detail = scrolled[0] as Element;
      expect(detail.contains(screen.getByRole('button', { name: 'Volver al cerebro' }))).toBe(true);
      // Sólo el detalle, no el grupo entero: con el grupo, la pantalla quedaría en las baldosas.
      expect(detail.contains(screen.getAllByText('react')[0] ?? null)).toBe(false);

      act(() => {
        within(group('Python')).getByText('uv').click();
      });
      expect(scrolled).toHaveLength(2);
      expect(group('Python').contains(scrolled[1] ?? null)).toBe(true);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('el «+» de un grupo abre el formulario ahí, con el cursor adentro; a mano se crea el módulo en ese tema', async () => {
    withModules(WEB, PY);
    createModule.mockResolvedValue({ id: 'mi-lib', reloaded: true, detail: null });
    render(<ModulesSection />);
    expect(screen.queryByLabelText('Manual del módulo')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Python' }));
    // Primero se ofrece pedirlo; escribirlo a mano sigue estando, un clic más allá.
    const asked = screen.getByLabelText('De qué querés el módulo');
    expect(group('Python').contains(asked)).toBe(true);
    expect(group('Python').textContent).toContain('Módulo nuevo en Python');
    expect(document.activeElement).toBe(asked);
    fireEvent.click(screen.getByRole('button', { name: 'Escribirlo a mano' }));
    const name = screen.getByLabelText('Nombre del módulo');
    expect(group('Python').contains(name)).toBe(true);

    // A mano no pasa por la prueba del modelo, y se dice.
    expect(group('Python').textContent).toContain('Escrito a mano se guarda sin probar.');

    const create = screen.getByRole('button', { name: 'Crear módulo' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.change(name, { target: { value: 'Mi Lib' } });
    fireEvent.change(screen.getByLabelText('Palabras clave'), { target: { value: 'milib,  mi-lib ,' } });
    fireEvent.change(screen.getByLabelText('Manual del módulo'), { target: { value: 'El manual.' } });
    fireEvent.click(create);

    await waitFor(() => expect(screen.queryByLabelText('Manual del módulo')).toBeNull());
    expect(createModule).toHaveBeenCalledWith({
      name: 'Mi Lib',
      keywords: ['milib', 'mi-lib'],
      content: 'El manual.',
      theme: 'python',
    });
  });

  it('abrir el formulario cierra el detalle, y elegir un módulo cierra el formulario', () => {
    withModules(WEB, PY);
    render(<ModulesSection />);
    act(() => {
      screen.getByText('react').click();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    expect(screen.queryByRole('button', { name: 'Volver al cerebro' })).toBeNull();
    act(() => {
      screen.getByText('uv').click();
    });
    expect(screen.queryByLabelText('De qué querés el módulo')).toBeNull();
    expect(screen.getByRole('button', { name: 'Volver al cerebro' })).toBeTruthy();
  });

  it('cancelar el formulario no devuelve el detalle que estaba abierto antes', () => {
    withModules(WEB);
    render(<ModulesSection />);
    act(() => {
      screen.getByText('react').click();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('button', { name: 'Volver al cerebro' })).toBeNull();
  });

  it('Cancelar cierra el formulario sin crear nada', () => {
    withModules(WEB);
    render(<ModulesSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByLabelText('De qué querés el módulo')).toBeNull();
    expect(createModule).not.toHaveBeenCalled();
  });

  const fillAndCreate = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Escribirlo a mano' }));
    fireEvent.change(screen.getByLabelText('Nombre del módulo'), { target: { value: 'mi-lib' } });
    fireEvent.change(screen.getByLabelText('Palabras clave'), { target: { value: 'milib' } });
    fireEvent.change(screen.getByLabelText('Manual del módulo'), { target: { value: 'El manual.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear módulo' }));
  };

  it('un rechazo del host queda a la vista y no cierra el formulario', async () => {
    withModules(WEB);
    createModule.mockRejectedValue(new Error('Ya hay un módulo que se llama mi-lib.'));
    render(<ModulesSection />);
    fillAndCreate();

    expect((await screen.findByRole('alert')).textContent).toContain('Ya hay un módulo');
    expect(screen.getByLabelText('Manual del módulo')).toBeTruthy();
  });

  it('creado pero sin recargar: avisa el motivo y no deja crearlo dos veces', async () => {
    withModules(WEB);
    createModule.mockResolvedValue({ id: 'mi-lib', reloaded: false, detail: 'host-rs no lo recargó' });
    render(<ModulesSection />);
    fillAndCreate();

    expect((await screen.findByRole('alert')).textContent).toContain('no lo recargó');
    expect(screen.queryByRole('button', { name: 'Crear módulo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.queryByLabelText('Manual del módulo')).toBeNull();
  });

  // --- pedir un módulo: «que la persona pueda escribir de qué quiere el módulo y que
  // se compile solo… si no, puede integrar algo que no funcione» ---------------------------------

  const DRAFT = {
    name: 'rsync',
    keywords: ['rsync', 'rsync -a', 'sincronizar carpetas'],
    content: '# rsync\n\n## Datos clave (clave = valor)\n- rsync.copiar = rsync -a origen/ destino/\n',
    questions: [{ question: '¿Cómo copio una carpeta con rsync?', expected: 'rsync -a' }],
  };
  const OK = {
    draft: DRAFT,
    problems: [],
    answers: [{ question: '¿Cómo copio una carpeta con rsync?', expected: 'rsync -a', answer: 'Con rsync -a origen/ destino/', ok: true }],
    passed: true,
    written_by: 'deepseek-flash',
  };
  const ask = (texto = 'cómo usar rsync para copiar carpetas') => {
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    fireEvent.change(screen.getByLabelText('De qué querés el módulo'), { target: { value: texto } });
    fireEvent.click(screen.getByRole('button', { name: 'Armar módulo' }));
  };

  // Lucas, 29/11: quién redacta se elige en el formulario. Arranca en esta máquina: con la nube
  // sale lo que se escriba y la documentación, y eso se avisa recién al elegirla.
  it('con nube configurada se elige quién redacta, y arranca en esta máquina', async () => {
    withModules(WEB);
    state = { ...state!, cloudWriter: 'deepseek-flash' };
    draftModule.mockResolvedValue(OK);
    render(<ModulesSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    const choice = screen.getByRole('radiogroup', { name: 'Quién redacta el módulo' });
    expect(within(choice).getByRole('radio', { name: 'Esta máquina' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText(/salen de esta máquina/)).toBeNull();

    fireEvent.click(within(choice).getByRole('radio', { name: 'deepseek-flash' }));
    expect(screen.getByText(/salen de esta máquina/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('De qué querés el módulo'), { target: { value: 'cómo usar rsync para copiar carpetas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Armar módulo' }));
    expect(await screen.findByDisplayValue('rsync')).toBeTruthy();
    expect(draftModule).toHaveBeenCalledWith('cómo usar rsync para copiar carpetas', '', 'cloud');
  });

  it('se pide con palabras, vuelve el borrador probado y recién entonces se guarda', async () => {
    withModules(WEB);
    draftModule.mockResolvedValue(OK);
    createModule.mockResolvedValue({ id: 'rsync', reloaded: true, detail: null });
    render(<ModulesSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar un módulo a Web y apps' }));
    // Con dos palabras no hay qué redactar.
    expect((screen.getByRole('button', { name: 'Armar módulo' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('De qué querés el módulo'), { target: { value: 'cómo usar rsync para copiar carpetas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Armar módulo' }));
    expect(screen.getByRole('status').textContent).toContain('puede tardar');

    expect(await screen.findByDisplayValue('rsync')).toBeTruthy();
    expect(draftModule).toHaveBeenCalledWith('cómo usar rsync para copiar carpetas', '', 'local');
    // Sin nube configurada no hay nada que elegir.
    expect(screen.queryByRole('radiogroup', { name: 'Quién redacta el módulo' })).toBeNull();
    // Uno que pasó no ofrece armarlo de nuevo: se guarda o se corrige.
    expect(screen.queryByRole('button', { name: 'Armar de nuevo' })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('contestó bien 1 de 1');
    expect(screen.getByText(/Lo redactó deepseek-flash/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Preguntas de prueba' }).textContent).toContain('¿Cómo copio una carpeta con rsync?');
    expect(createModule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar módulo' }));
    await waitFor(() => expect(screen.queryByLabelText('Manual del módulo')).toBeNull());
    expect(createModule).toHaveBeenCalledWith({ name: 'rsync', keywords: DRAFT.keywords, content: DRAFT.content, theme: 'web' });
  });

  it('uno que no pasa la prueba no se puede guardar, y dice qué le falta', async () => {
    withModules(WEB);
    draftModule.mockResolvedValue({ ...OK, problems: ['El manual es muy corto (80 caracteres): con menos de 500 no enseña nada.'], answers: [], passed: false });
    render(<ModulesSection />);
    ask();
    expect((await screen.findByRole('list', { name: 'Lo que falta' })).textContent).toContain('muy corto');
    expect(screen.queryByRole('button', { name: 'Guardar módulo' })).toBeNull();
    // Sin cambios no hay nada nuevo que probar.
    expect((screen.getByRole('button', { name: 'Probar de nuevo' }) as HTMLButtonElement).disabled).toBe(true);
    // Pero se puede pedir otro borrador, con lo que se había escrito.
    fireEvent.click(screen.getByRole('button', { name: 'Armar de nuevo' }));
    expect((screen.getByLabelText('De qué querés el módulo') as HTMLTextAreaElement).value).toBe('cómo usar rsync para copiar carpetas');
  });

  it('si el modelo contestó mal las preguntas, se ve qué contestó y tampoco se guarda', async () => {
    withModules(WEB);
    draftModule.mockResolvedValue({ ...OK, answers: [{ ...OK.answers[0], answer: 'No lo sé.', ok: false }], passed: false });
    render(<ModulesSection />);
    ask();
    expect((await screen.findByRole('list', { name: 'Preguntas de prueba' })).textContent).toContain('No lo sé.');
    expect(screen.getByRole('status').textContent).toContain('No pasó la prueba: el modelo contestó bien 0 de 1');
    expect(screen.queryByRole('button', { name: 'Guardar módulo' })).toBeNull();
  });

  it('lo que la persona corrige hay que probarlo de nuevo antes de guardar', async () => {
    withModules(WEB);
    draftModule.mockResolvedValue(OK);
    const corregido = { ...DRAFT, content: `${DRAFT.content}- rsync.borrar = rsync -a --delete\n` };
    checkModule.mockResolvedValue({ ...OK, draft: corregido, written_by: undefined });
    render(<ModulesSection />);
    ask();
    fireEvent.change(await screen.findByLabelText('Manual del módulo'), { target: { value: corregido.content } });
    expect(screen.getByRole('status').textContent).toContain('hay que probarlo de nuevo');
    expect(screen.queryByRole('button', { name: 'Guardar módulo' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Probar de nuevo' }));
    await screen.findByRole('button', { name: 'Guardar módulo' });
    expect(checkModule).toHaveBeenCalledWith({ ...corregido, questions: DRAFT.questions });
  });

  it('si el modelo no pudo redactarlo, se dice y lo escrito no se pierde', async () => {
    withModules(WEB);
    draftModule.mockRejectedValue(new Error('El modelo no pudo redactar el módulo. Probá de nuevo.'));
    render(<ModulesSection />);
    ask('un módulo sobre rsync');
    expect((await screen.findByRole('alert')).textContent).toContain('no pudo redactar');
    expect((screen.getByLabelText('De qué querés el módulo') as HTMLTextAreaElement).value).toBe('un módulo sobre rsync');
  });

  // --- borrar: «deberían poder borrarse los que no son indispensables» ------------

  it('uno que se puede borrar pide confirmar, y borrado cierra su detalle', async () => {
    withModules(buildModule({ id: 'react', name: 'react', removable: true, extra: { origin: 'private', path: 'custom/web/react' } }));
    removeModule.mockResolvedValue(undefined);
    render(<ModulesSection />);
    act(() => {
      screen.getByText('react').click();
    });
    expect(screen.getByText(/Lo creaste vos: se borra del disco/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Borrar módulo' }));
    expect(removeModule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, borrar react' }));
    await waitFor(() => expect(removeModule).toHaveBeenCalledWith('react'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Volver al cerebro' })).toBeNull());
  });

  it('uno de fábrica avisa que se puede recuperar, y uno indispensable no ofrece borrarse', () => {
    withModules(
      buildModule({ id: 'react', name: 'react', removable: true, extra: { origin: 'public', path: 'web/frontend/react' } }),
      buildModule({ id: 'daimon', name: 'daimon', removable: false, extra: { origin: 'public', path: 'daimon' } }),
    );
    render(<ModulesSection />);
    act(() => {
      screen.getByText('react').click();
    });
    expect(screen.getByText(/Vino con Daimon: deja de listarse/)).toBeTruthy();
    act(() => {
      screen.getAllByText('daimon')[0]?.click();
    });
    expect(screen.queryByRole('button', { name: 'Borrar módulo' })).toBeNull();
  });

  it('si el host no deja borrarlo, el motivo queda a la vista', async () => {
    withModules(buildModule({ id: 'react', name: 'react', removable: true, extra: { origin: 'public', path: 'web/frontend/react' } }));
    removeModule.mockRejectedValue(new Error('Ese módulo es indispensable: sin él Daimon no funciona bien.'));
    render(<ModulesSection />);
    act(() => {
      screen.getByText('react').click();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Borrar módulo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, borrar react' }));
    expect((await screen.findByRole('alert')).textContent).toContain('indispensable');
  });

  it('con módulos de fábrica borrados, al pie se ofrece recuperarlos', async () => {
    withModules(WEB);
    state = { ...state!, removedCount: 2 };
    restoreModules.mockResolvedValue(undefined);
    render(<ModulesSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Recuperar los 2 módulos de fábrica que borraste' }));
    await waitFor(() => expect(restoreModules).toHaveBeenCalledTimes(1));
  });

  it('con el archivo de apagados roto se avisa arriba que el chat usa todos los módulos', () => {
    withModules(WEB);
    render(<ModulesSection />);
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();

    state = { ...state!, prefsError: '/home/yo/.config/daimon/kernel-modules.json está roto (no es JSON).' };
    render(<ModulesSection />);
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('el chat los usa a todos');
    expect(alert).toContain('kernel-modules.json está roto');
  });

  it('sin nada borrado no se ofrece recuperar', () => {
    withModules(WEB);
    render(<ModulesSection />);
    expect(screen.queryByRole('button', { name: /Recuperar/ })).toBeNull();
  });

  it('sin módulos lo dice, en vez de mostrar una página vacía', () => {
    withModules();
    render(<ModulesSection />);
    expect(screen.getByText('No hay módulos cargados.')).toBeTruthy();
  });
});
