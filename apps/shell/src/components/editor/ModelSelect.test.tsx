// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { TeamOption } from '../../app/teamChoice';
import type { ChatModelOption } from '../../app/models';
import { ModelSelect } from './ModelSelect';
import { DEFAULT_AGENT_TEAM_PREFS } from '../../app/agentTeamPrefs';
import { teamChoiceFor } from '../../app/agentModels';
import { readVariant } from '../../app/effort';

// Las variantes las dice el host; acá sólo las tiene un modelo de mentira, para la prueba del Equipo.
vi.mock('../../hooks/useModelVariants', () => ({
  useModelVariants: (model: string | undefined) => (model === 'con-niveles' ? ['low', 'high'] : []),
}));

/**
 * La puerta del selector para configurar un proveedor es el botón "Agregar"
 * del pie: los modelos de la nube sin clave ya no se listan con candado (sólo
 * ocupaban lugar). De ahí depende que alguien sin key llegue a donde se pone.
 */

const MODELS: ChatModelOption[] = [
  {
    id: 'qwen3-vl-30b',
    label: 'Qwen3-VL 30B',
    provider: 'local',
    brand: 'qwen',
    locked: false,
    description: 'local',
  },
  {
    id: 'claude-opus',
    label: 'Claude Opus',
    provider: 'cloud',
    brand: 'anthropic',
    locked: true,
    description: 'nube',
  },
];

function open(onManageModels: () => void) {
  render(
    <ModelSelect
      models={MODELS}
      selectedId="qwen3-vl-30b"
      onSelect={() => {}}
      mode="local"
      onModeChange={() => {}}
      onManageModels={onManageModels}
    />,
  );
  fireEvent.click(screen.getByTitle(/qwen3-vl 30b/i));
}

afterEach(cleanup);

describe('ModelSelect: configurar proveedor', () => {
  it('sin botón Agregar: con la nube vacía, el aviso lleva a administrar modelos', () => {
    const onManageModels = vi.fn();
    open(onManageModels);

    expect(screen.queryByText('Agregar')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Nube/ }));
    expect(screen.queryByText('Claude Opus')).toBeNull();
    fireEvent.click(screen.getByText(/Todavía no hay modelos en la nube/));
    expect(onManageModels).toHaveBeenCalledTimes(1);
  });

  it('el buscador y la ruta van al pie, debajo de la lista, y buscar filtra', () => {
    open(() => {});
    const search = screen.getByLabelText('Buscar modelo');
    const list = screen.getByRole('menu', { name: 'Modelos' });
    expect(list.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(search, { target: { value: 'nada-asi' } });
    // La lista de atrás (invisible) también lo dice: así el desplegable no cambia de tamaño.
    expect(screen.getAllByText('Ningún modelo se llama así.').length).toBeGreaterThan(0);
    expect(screen.queryByRole('menu', { name: 'Modelos' })).toBeNull();
  });

  it('la lista es un menú de una elección, con el modelo actual marcado', () => {
    open(() => {});
    const row = screen.getByRole('menuitemradio', { name: /Qwen3-VL 30B/ });
    expect(row.getAttribute('aria-checked')).toBe('true');
  });
});

// El selector del editor también ofrece las etiquetas: cada una dice a qué
// modelo resuelve, una sin destino se ve deshabilitada con su motivo, y elegir
// un modelo concreto suelta la etiqueta.
const TEAM: TeamOption = { detail: 'deepseek-v4-pro → local', reason: null };

function openWithTeam(props: Partial<React.ComponentProps<typeof ModelSelect>> = {}) {
  const onSelectTeam = vi.fn();
  const onSelect = vi.fn();
  const onOpen = vi.fn();
  render(
    <ModelSelect
      models={MODELS}
      selectedId="qwen3-vl-30b"
      onSelect={onSelect}
      mode="local"
      onModeChange={() => {}}
      team={TEAM}
      onSelectTeam={onSelectTeam}
      onOpen={onOpen}
      {...props}
    />,
  );
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  return { onSelectTeam, onSelect, onOpen };
}

describe('ModelSelect: el Equipo', () => {
  it('el Equipo muestra el modelo de cada puesto', () => {
    openWithTeam();
    expect(screen.getByRole('menuitemradio', { name: /Equipo/ }).textContent).toContain(
      'deepseek-v4-pro → local',
    );
  });

  it('sin modelo para un puesto se ve, deshabilitado y con el motivo', () => {
    const { onSelectTeam } = openWithTeam({
      team: { detail: null, reason: 'Peón sin modelo: asignalo en Cerebro → Modelos' },
    });
    const team = screen.getByRole('menuitemradio', { name: /Equipo/ });
    expect(team.getAttribute('aria-disabled')).toBe('true');
    expect(team.textContent).toContain('Peón sin modelo');
    fireEvent.click(team);
    expect(onSelectTeam).not.toHaveBeenCalled();
  });

  it('elegir el Equipo lo avisa, y abrir el selector pide releer las etiquetas', () => {
    const { onSelectTeam, onOpen } = openWithTeam();
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Equipo/ }));
    expect(onSelectTeam).toHaveBeenCalledWith(true);
  });

  it('con el Equipo elegido, el disparador lo nombra y ningún modelo lleva la marca', () => {
    render(
      <ModelSelect
        models={MODELS}
        selectedId="qwen3-vl-30b"
        onSelect={() => {}}
        mode="local"
        onModeChange={() => {}}
        team={TEAM}
        teamSelected
        onSelectTeam={() => {}}
      />,
    );
    fireEvent.click(screen.getByTitle('Equipo · deepseek-v4-pro → local'));
    expect(screen.getByRole('menuitemradio', { name: /Equipo/ }).getAttribute('aria-checked')).toBe('true');
    expect(
      screen.getByRole('menuitemradio', { name: /Qwen3-VL 30B/ }).getAttribute('aria-checked'),
    ).toBe('false');
  });

  // 1/12: con el Equipo elegido seguía a la vista el esfuerzo del modelo de abajo, que no viaja:
  // el del Equipo es por puesto y se elige en Cerebro.
  it('con el Equipo elegido no se ofrece el esfuerzo del modelo que quedó debajo', () => {
    const props = {
      models: [{ ...MODELS[0]!, id: 'con-niveles' }],
      selectedId: 'con-niveles',
      onSelect: () => {},
      mode: 'local' as const,
      onModeChange: () => {},
      team: TEAM,
      onSelectTeam: () => {},
    };
    const { rerender } = render(<ModelSelect {...props} />);
    expect(screen.getByRole('button', { name: /^Esfuerzo/ })).toBeTruthy();
    rerender(<ModelSelect {...props} teamSelected />);
    expect(screen.queryByRole('button', { name: /^Esfuerzo/ })).toBeNull();
  });

  it('elegir un modelo concreto suelta el Equipo', () => {
    const { onSelectTeam, onSelect } = openWithTeam({ teamSelected: true });
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Qwen3-VL 30B/ }));
    expect(onSelect).toHaveBeenCalledWith('qwen3-vl-30b');
    expect(onSelectTeam).toHaveBeenCalledWith(false);
  });

  it('sin `team` (el chat fuera de Work) no se lista el Equipo', () => {
    open(() => {});
    expect(screen.queryByRole('menuitemradio', { name: /Equipo/ })).toBeNull();
  });
});

describe("ModelSelect: lo que no hace falta", () => {
  it("no muestra la línea de proveedor, modelo y clave en el desplegable", () => {
    render(
      <ModelSelect
        models={[{ ...MODELS[1]!, locked: false }]}
        selectedId="claude-opus"
        onSelect={() => {}}
        mode="cloud"
        onModeChange={() => {}}
        remoteReady
        cloudStatusText="deepseek · deepseek-flash · key activa"
      />,
    );
    fireEvent.click(screen.getByTitle(/claude opus/i));
    expect(screen.getByRole("dialog", { name: "Selector de modelo" })).toBeTruthy();
    expect(screen.queryByText(/key activa/)).toBeNull();
  });
});

describe("ModelSelect: el cartelito del botón", () => {
  // Alguien recién llegado, con el modelo de su PC, leía «cloud · mimo-v2.5-pro · sin key»: una nube que
  // nunca eligió.
  it.each([
    ["local", "Claude Opus"],
    ["cloud", "Claude Opus · cloud · mimo-v2.5-pro · sin key"],
  ] as const)("en %s", (mode, title) => {
    render(
      <ModelSelect
        models={[{ ...MODELS[1]!, provider: mode, locked: false }]}
        selectedId="claude-opus"
        onSelect={() => {}}
        mode={mode}
        onModeChange={() => {}}
        remoteReady
        cloudStatusText="cloud · mimo-v2.5-pro · sin key"
      />,
    );
    expect(screen.getByRole("button", { name: /claude opus/i }).title.toLowerCase()).toBe(title.toLowerCase());
  });
});

describe("ModelSelect: el mismo tamaño en Local y en Nube", () => {
  const LOCALES: ChatModelOption[] = [
    { id: "gemma", label: "Gemma 4 E4B + Daimon", provider: "local", brand: "qwen", locked: false, description: "local" },
  ];
  const NUBE: ChatModelOption[] = [
    { id: "flash", label: "DeepSeek V4.1 Flash 1017", provider: "cloud", brand: "deepseek", locked: false, description: "nube" },
    { id: "pro", label: "DeepSeek V4 Pro", provider: "cloud", brand: "deepseek", locked: false, description: "nube" },
    { id: "otro", label: "Otro modelo", provider: "cloud", brand: "deepseek", locked: false, description: "nube" },
  ];

  function abrir(mode: "local" | "cloud") {
    const { container } = render(
      <ModelSelect
        models={[...LOCALES, ...NUBE]}
        selectedId={mode === "local" ? "gemma" : "flash"}
        selectedLocalId="gemma"
        selectedCloudId="flash"
        onSelect={() => {}}
        mode={mode}
        onModeChange={() => {}}
        remoteReady
      />,
    );
    fireEvent.click(container.querySelector('button[aria-haspopup="dialog"]')!);
    const dialogo = screen.getByRole("dialog", { name: "Selector de modelo" });
    return dialogo;
  }

  // 3/12: alto fijo (ya no se anima); el ancho lo sigue fijando la más ancha de las dos.
  it("las dos pestañas están en la misma celda: la de atrás, invisible y sin alto, sólo fija el ancho", () => {
    const dialogo = abrir("local");
    const local = dialogo.querySelector('[data-model-list="local"]') as HTMLElement;
    const nube = dialogo.querySelector('[data-model-list="cloud"]') as HTMLElement;
    expect(local.className).toContain("[grid-area:1/1]");
    expect(nube.className).toContain("[grid-area:1/1]");
    expect(local.className).not.toContain("invisible");
    expect(nube.className).toContain("invisible");
    expect(nube.className).toContain("h-0");
    expect(local.className).not.toContain("h-0");
    expect(nube.getAttribute("aria-hidden")).toBe("true");
    expect(nube.textContent).toContain("DeepSeek V4.1 Flash 1017");
    // Sólo la de adelante se puede elegir.
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining("Gemma")]),
    );
    expect(screen.queryByRole("menuitemradio", { name: /DeepSeek/ })).toBeNull();
  });

  // 23/11: tocar «Nube» para mirar la lista ya mandaba los pedidos a la nube.
  it("la pestaña sólo muestra la lista: el motor cambia recién al elegir un modelo", () => {
    const onModeChange = vi.fn();
    const onSelectCloud = vi.fn();
    const { container } = render(
      <ModelSelect
        models={[...LOCALES, ...NUBE]}
        selectedId="gemma"
        selectedLocalId="gemma"
        selectedCloudId="flash"
        onSelect={() => {}}
        onSelectCloud={onSelectCloud}
        mode="local"
        onModeChange={onModeChange}
        remoteReady
      />,
    );
    fireEvent.click(container.querySelector('button[aria-haspopup="dialog"]')!);
    fireEvent.click(screen.getByRole("radio", { name: "Nube" }));

    expect(onModeChange).not.toHaveBeenCalled();
    expect(onSelectCloud).not.toHaveBeenCalled();
    // Mirando la nube con el motor en local, ningún modelo de nube figura como elegido.
    const pro = screen.getByRole("menuitemradio", { name: /DeepSeek V4 Pro/ });
    expect(screen.getByRole("menuitemradio", { name: /Flash/ }).getAttribute("aria-checked")).toBe("false");

    fireEvent.click(pro);
    expect(onModeChange).toHaveBeenCalledWith("cloud");
    expect(onSelectCloud).toHaveBeenCalledWith("pro");
  });
});

// Lucas, 29/11: Claude Code se elige desde el desplegable, con su logo, y se ve en el chat.
describe('ModelSelect: un programa con suscripción propia', () => {
  const CLAUDE = { id: 'claude-code', label: 'Claude Code', brand: 'anthropic' as const, efforts: ['low', 'high', 'max'] };
  const open = (props: Partial<React.ComponentProps<typeof ModelSelect>> = {}) => {
    const onSelectProgram = vi.fn();
    const onSelectTeam = vi.fn();
    const onSelect = vi.fn();
    render(
      <ModelSelect
        models={MODELS}
        selectedId="qwen3-vl-30b"
        onSelect={onSelect}
        mode="local"
        onModeChange={() => {}}
        team={TEAM}
        onSelectTeam={onSelectTeam}
        programs={[CLAUDE]}
        onSelectProgram={onSelectProgram}
        {...props}
      />,
    );
    // El primero es el del modelo; con un programa elegido, al lado va el de su esfuerzo.
    fireEvent.click(screen.getAllByRole('button', { expanded: false })[0]!);
    return { onSelectProgram, onSelectTeam, onSelect };
  };
  // Los programas corren en la nube: se ofrecen en esa pestaña.
  const aLaNube = () => fireEvent.click(screen.getByRole('radio', { name: 'Nube' }));

  // El /optimus del 3/12: el menú del Equipo se quedaba con el foco y las flechas no recorrían los modelos.
  it('al abrir el foco va a los modelos, y con ↓ al final se pasa al Equipo y con ↑ se vuelve', () => {
    open();
    const modelos = screen
      .getAllByRole('menu', { name: 'Modelos' })
      .find((menu) => menu.closest('[data-model-list="local"]'))!;
    expect(document.activeElement).toBe(modelos);
    fireEvent.keyDown(modelos, { key: 'End' });
    fireEvent.keyDown(modelos, { key: 'ArrowDown' });
    const equipo = screen.getByRole('menu', { name: 'Equipo' });
    expect(document.activeElement).toBe(equipo);
    fireEvent.keyDown(equipo, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(modelos);
  });

  it('en Local no se ofrece: es de la nube; el Equipo sí, fijo al pie', () => {
    open();
    expect(screen.queryByRole('menuitemradio', { name: /Claude Code/ })).toBeNull();
    const equipo = screen.getByRole('menuitemradio', { name: /Equipo/ });
    expect(equipo.closest('[data-model-pinned]')).not.toBeNull();
    expect(equipo.closest('[data-model-lists]')).toBeNull();
    aLaNube();
    expect(screen.getByRole('menuitemradio', { name: /Claude Code/ }).closest('[data-model-list="cloud"]')).not.toBeNull();
    expect(screen.getByRole('menuitemradio', { name: /Equipo/ }).closest('[data-model-pinned]')).not.toBeNull();
  });

  it('sin programas instalados no se ofrece ninguno', () => {
    open({ programs: [] });
    expect(screen.queryByRole('menuitemradio', { name: /Claude Code/ })).toBeNull();
  });

  it('elegirlo lo avisa y suelta el Equipo', () => {
    const { onSelectProgram, onSelectTeam } = open({ teamSelected: true });
    aLaNube();
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Claude Code/ }));
    expect(onSelectProgram).toHaveBeenCalledWith('claude-code');
    expect(onSelectTeam).toHaveBeenCalledWith(false);
  });

  it('con él elegido el disparador lo nombra, y ni un modelo ni el Equipo llevan la marca', () => {
    open({ selectedProgram: 'claude-code', teamSelected: true });
    expect(screen.getByTitle('Claude Code · con tu suscripción')).toBeTruthy();
    // Abre en Nube, donde está el programa elegido.
    expect(screen.getByRole('menuitemradio', { name: /Claude Code/ }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Local' }));
    expect(screen.getByRole('menuitemradio', { name: /Qwen3-VL 30B/ }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('menuitemradio', { name: /Equipo/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('elegir un modelo lo suelta', () => {
    const { onSelectProgram } = open({ selectedProgram: 'claude-code' });
    fireEvent.click(screen.getByRole('radio', { name: 'Local' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Qwen3-VL 30B/ }));
    expect(onSelectProgram).toHaveBeenCalledWith(null);
  });

  it('elegir el Equipo lo suelta', () => {
    const { onSelectProgram, onSelectTeam } = open({ selectedProgram: 'claude-code' });
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Equipo/ }));
    expect(onSelectProgram).toHaveBeenCalledWith(null);
    expect(onSelectTeam).toHaveBeenCalledWith(true);
  });

  // «¿el nivel de esfuerzo funciona para graduarlo?». Con Claude Code elegido el
  // selector mostraba el esfuerzo del modelo de Daimon que quedaba debajo, y no llegaba a nadie.
  it('con él elegido el esfuerzo es el del programa, se guarda con su elección y viaja como su esfuerzo', () => {
    localStorage.clear();
    open({ selectedProgram: 'claude-code' });
    fireEvent.click(screen.getByRole('button', { name: 'Esfuerzo: Default' }));
    const slider = screen.getByRole('slider', { name: 'Esfuerzo' });
    expect(slider.getAttribute('aria-valuemax')).toBe('3');
    fireEvent.keyDown(slider, { key: 'End' });

    expect(slider.getAttribute('aria-valuetext')).toBe('Máximo');
    expect(readVariant('claude-code')).toBe('max');
    expect(
      teamChoiceFor({ mode: 'local', canUseRemoteModels: false, program: 'claude-code' }, DEFAULT_AGENT_TEAM_PREFS),
    ).toEqual({ writerAgent: 'claude-code', writerEffort: 'max', modelRef: 'local' });
    localStorage.clear();
  });

  // 30/11: Claude Code estaba instalado sin sesión y el pedido fallaba con «unavailable».
  it('sin la sesión iniciada no se puede elegir, y dice cómo entrar', () => {
    const { onSelectProgram } = open({ programs: [{ ...CLAUDE, signedOut: true }] });
    aLaNube();
    const entry = screen.getByRole('menuitemradio', { name: /Claude Code/ });
    expect(entry.getAttribute('aria-disabled') ?? String((entry as HTMLButtonElement).disabled)).toBe('true');
    expect(entry.textContent).toContain('claude auth login');
    fireEvent.click(entry);
    expect(onSelectProgram).not.toHaveBeenCalled();
  });

  it('uno ya elegido que perdió la sesión se sigue nombrando, pero avisa por qué no va a correr', () => {
    open({ programs: [{ ...CLAUDE, signedOut: true }], selectedProgram: 'claude-code' });
    expect(screen.getByTitle(/Claude Code · sin sesión: en la Terminal, «claude auth login»/)).toBeTruthy();
    expect(screen.queryByTitle('Claude Code · con tu suscripción')).toBeNull();
  });

  it('un programa que no deja elegir esfuerzo no muestra el selector', () => {
    open({ programs: [{ ...CLAUDE, efforts: [] }], selectedProgram: 'claude-code' });
    expect(screen.queryByRole('button', { name: /^Esfuerzo/ })).toBeNull();
  });

  it('uno guardado que ya no está instalado no se nombra ni tapa al modelo', () => {
    open({ programs: [], selectedProgram: 'claude-code' });
    expect(screen.queryByTitle(/Claude Code/)).toBeNull();
    expect(screen.getByRole('menuitemradio', { name: /Qwen3-VL 30B/ }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('ModelSelect: modelos gratis de la nube', () => {
  const nube = (id: string, label: string, tier: ChatModelOption['tier']): ChatModelOption => ({
    id, label, provider: 'cloud', brand: 'openrouter', locked: false, description: '', tier,
  });
  const CON_GRATIS: ChatModelOption[] = [
    ...MODELS.slice(0, 1),
    nube('deepseek/deepseek-flash', 'DeepSeek Flash', 'standard'),
    nube('nvidia/nemotron:free', 'Nemotron (free)', 'free'),
    nube('openrouter/free', 'Free Models Router', 'free'),
  ];

  it('van bajo su propio título, que avisa del uso de los datos, antes que los pagos', () => {
    render(
      <ModelSelect
        models={CON_GRATIS}
        selectedId="qwen3-vl-30b"
        selectedCloudId="deepseek/deepseek-flash"
        onSelect={() => {}}
        mode="cloud"
        onModeChange={() => {}}
        remoteReady
      />,
    );
    fireEvent.click(screen.getByTitle(/deepseek flash/i));

    const lista = document.querySelector('[data-model-list="cloud"]') as HTMLElement;
    const texto = lista.textContent ?? '';
    expect(texto).toContain('Gratis · pueden entrenar con tus datos');
    expect(texto.indexOf('Gratis')).toBeLessThan(texto.indexOf('Nemotron (free)'));
    expect(texto.indexOf('Free Models Router')).toBeLessThan(texto.indexOf('DeepSeek Flash'));
    // El título de Gratis sale una sola vez, no una por modelo.
    expect(texto.split('Gratis ·').length - 1).toBe(1);
  });
});
