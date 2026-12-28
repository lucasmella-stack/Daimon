// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { loadAgentTeamPrefs, saveAgentTeamPrefs, DEFAULT_AGENT_TEAM_PREFS } from '../../app/agentTeamPrefs';
import type { ModelTagAssignments, ModelTagModes } from '../../app/modelTagsApi';
import type { ProviderConnection } from '../../app/providerConnectionsApi';
import { TeamSlots } from './TeamSlots';

// Qué esfuerzos tiene cada modelo lo dice el host; acá, sólo el V4 Pro razona con niveles.
vi.mock('../../hooks/useModelVariants', () => ({
  useModelVariants: (model: string | undefined) => (model === 'deepseek-v4-pro' ? ['low', 'high', 'max'] : []),
}));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const DS = { id: 'pc_ds', provider: 'deepseek', label: 'DeepSeek', default_model: 'deepseek-v4-pro', active: true, status: 'available', model_count: 2, api_key_configured: true, tags: {} } as unknown as ProviderConnection;
const TAGS: ModelTagAssignments = {
  arquitecto: { target: 'pc_ds', model: 'deepseek-v4-pro', model_ref: 'connection:pc_ds/deepseek-v4-pro' },
  peon: { target: 'local', model: null, model_ref: 'local' },
};
const DEFAULT: ModelTagModes = { arquitecto: 'default', peon: 'default' };
const MANUAL: ModelTagModes = { arquitecto: 'manual', peon: 'manual' };
const CLIS = [
  { id: 'claude-code', binary: 'claude', installed: true },
  { id: 'opencode-qwen', binary: 'opencode', installed: true },
];

function setup(over: Partial<React.ComponentProps<typeof TeamSlots>> = {}) {
  const onAssign = vi.fn(async () => {});
  const onMode = vi.fn(async () => {});
  const view = render(
    <TeamSlots
      connections={[DS]}
      modelsByConnection={{ pc_ds: ['deepseek-flash', 'deepseek-v4-pro'] }}
      clis={CLIS}
      tags={TAGS}
      modes={DEFAULT}
      disabled={false}
      onAssign={onAssign}
      onMode={onMode}
      {...over}
    />,
  );
  return { onAssign, onMode, container: view.container };
}

const slot = (name: string) => screen.getByRole('group', { name });
const mode = (name: string, label: string) => within(slot(name)).getByRole('radio', { name: label });
const pick = (group: HTMLElement, option: RegExp) => {
  fireEvent.click(within(group).getByRole('button', { name: /Modelo de/ }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

describe('TeamSlots: Arquitecto y Peón, por defecto o a mano', () => {
  it('muestra el modo que dice el host y el modelo que usa cada puesto', () => {
    setup();
    expect(mode('Arquitecto', 'Por defecto').getAttribute('aria-checked')).toBe('true');
    expect(slot('Arquitecto').textContent).toContain('DeepSeek V4 Pro · DeepSeek');
    expect(slot('Peón').textContent).toContain('Modelo local');
    // En "Por defecto" no hay nada que elegir.
    expect(within(slot('Peón')).queryByRole('button', { name: /Modelo de/ })).toBeNull();
  });

  // El modo vive en el host: el panel no reasigna nada por su cuenta al dibujarse.
  // Antes un efecto lo hacía, y abrir Agentes desde otro dispositivo pisaba lo elegido.
  it('dibujarse no le pide nada al host, esté en el modo que esté', async () => {
    const local = { target: 'local', model: null, model_ref: 'local' };
    const { onAssign, onMode } = setup({ tags: { arquitecto: local, peon: local } });
    await screen.findByRole('group', { name: 'Arquitecto' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(onAssign).not.toHaveBeenCalled();
    expect(onMode).not.toHaveBeenCalled();
  });

  it('el logo de cada puesto apunta a un archivo que existe', () => {
    const { container } = setup();
    const sources = [...container.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '');
    expect(sources.length).toBe(2);
    const files = Object.keys(import.meta.glob('/public/**/*.{png,svg,webp}'));
    for (const src of sources) expect(files).toContain(`/public${src}`);
  });

  it('cambiar de modo se le pide al host, que es quien lo guarda', () => {
    const { onMode, onAssign } = setup();
    fireEvent.click(mode('Arquitecto', 'Manual'));
    expect(onMode).toHaveBeenCalledWith('arquitecto', 'manual');
    cleanup();

    const again = setup({ modes: MANUAL });
    fireEvent.click(mode('Peón', 'Por defecto'));
    expect(again.onMode).toHaveBeenCalledWith('peon', 'default');
    // Qué modelo le toca en "Por defecto" lo decide el host, no el panel.
    expect(onAssign).not.toHaveBeenCalled();
    expect(again.onAssign).not.toHaveBeenCalled();
  });

  it('en Manual se elige cualquier modelo que trae la API, y viaja al host', async () => {
    const { onAssign } = setup({ modes: MANUAL });
    pick(slot('Peón'), /DeepSeek V4.1 Flash/);
    await waitFor(() => expect(onAssign).toHaveBeenCalledWith('peon', 'pc_ds', 'deepseek-flash'));
  });

  it('con modelos tildados en la cajita de la API, el puesto ofrece sólo ésos (optimus 16/12)', () => {
    setup({ modes: MANUAL, connections: [{ ...DS, chosen_models: ['deepseek-v4-pro'] }] });
    fireEvent.click(within(slot('Peón')).getByRole('button', { name: /Modelo de/ }));
    expect(screen.queryByRole('option', { name: /DeepSeek V4.1 Flash/ })).toBeNull();
    expect(screen.getAllByRole('option', { name: /DeepSeek V4/ }).length).toBeGreaterThan(0);
  });

  it('el Peón puede ser un CLI por suscripción: cambia quién escribe, no la etiqueta', async () => {
    const { onAssign } = setup({ modes: MANUAL });
    pick(slot('Peón'), /Claude Code/);
    await waitFor(() => expect(loadAgentTeamPrefs().writerAgent).toBe('claude-code'));
    expect(onAssign).not.toHaveBeenCalled();
    expect(slot('Peón').textContent).toContain('Claude Code (suscripción)');
  });

  it('volver a "Por defecto" suelta el CLI: vuelve a escribir el nativo', async () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'claude-code' });
    const { onMode } = setup({ modes: MANUAL });
    fireEvent.click(mode('Peón', 'Por defecto'));
    await waitFor(() => expect(loadAgentTeamPrefs().writerAgent).toBe('native-coder'));
    expect(onMode).toHaveBeenCalledWith('peon', 'default');
  });

  it('el Arquitecto con Qwen CLI cambia quién revisa, sin tocar la etiqueta', async () => {
    const { onAssign } = setup({ modes: MANUAL });
    pick(slot('Arquitecto'), /Qwen CLI \(revisa\)/);
    await waitFor(() => expect(loadAgentTeamPrefs().qwenReview).toBe(true));
    expect(onAssign).not.toHaveBeenCalled();
    expect(slot('Arquitecto').textContent).toContain('Qwen CLI (revisa)');
  });

  it('elegir un modelo suelta el CLI: vuelve a escribir y revisar el nativo', async () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'claude-code', qwenReview: true });
    const { onAssign } = setup({ modes: MANUAL });
    pick(slot('Peón'), /DeepSeek V4.1 Flash/);
    await waitFor(() => expect(onAssign).toHaveBeenCalledWith('peon', 'pc_ds', 'deepseek-flash'));
    expect(loadAgentTeamPrefs().writerAgent).toBe('native-coder');
    pick(slot('Arquitecto'), /DeepSeek V4.1 Flash/);
    await waitFor(() => expect(loadAgentTeamPrefs().qwenReview).toBe(false));
  });

  it('"Por defecto" en el Arquitecto apaga la revisión por CLI', async () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, qwenReview: true });
    setup({ modes: MANUAL });
    fireEvent.click(mode('Arquitecto', 'Por defecto'));
    await waitFor(() => expect(loadAgentTeamPrefs().qwenReview).toBe(false));
  });

  // Un CLI elegido es siempre una elección a mano, aunque la etiqueta del host
  // esté en "Por defecto": mostrarlo como "Por defecto" prometía el nativo.
  it('con un CLI elegido el puesto se muestra en Manual, diga lo que diga el modo de la etiqueta', () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'claude-code' });
    setup({ modes: DEFAULT });
    expect(mode('Peón', 'Manual').getAttribute('aria-checked')).toBe('true');
    expect(within(slot('Peón')).getByRole('button', { name: /Modelo de Peón/ }).textContent).toContain('Claude Code');
    expect(mode('Arquitecto', 'Por defecto').getAttribute('aria-checked')).toBe('true');
  });

  it('un modelo asignado que el catálogo no trae se muestra igual', () => {
    setup({ modes: MANUAL, tags: { ...TAGS, arquitecto: { target: 'pc_ds', model: 'deepseek-raro', model_ref: 'connection:pc_ds/deepseek-raro' } } });
    expect(slot('Arquitecto').textContent).toContain('deepseek-raro');
    expect(slot('Arquitecto').textContent).not.toContain('Sin modelo asignado');
  });

  it('un CLI elegido que ya no está instalado se nombra como CLI, no como el modelo de la etiqueta', () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, writerAgent: 'codex' });
    setup({ modes: MANUAL });
    expect(slot('Peón').textContent).toContain('Codex (no instalado)');
    expect(slot('Peón').textContent).not.toContain('Modelo local');
  });

  // Un host anterior a los modos no los informa: no hay "Por defecto" que ofrecer.
  it('si el host no informa los modos, todo se elige a mano y no se ofrece "Por defecto"', () => {
    setup({ modes: null });
    expect(within(slot('Arquitecto')).queryByRole('radio', { name: 'Por defecto' })).toBeNull();
    expect(within(slot('Arquitecto')).getByRole('button', { name: /Modelo de Arquitecto/ })).toBeTruthy();
  });

  it('sin etiquetas del host no afirma ningún modelo', () => {
    setup({ tags: null });
    expect(slot('Arquitecto').textContent).toContain('El host no dijo qué modelo usa.');
  });

  it('con un pedido al host en vuelo, cambiar de modo no manda otro encima', () => {
    const { onMode } = setup({ disabled: true });
    fireEvent.click(mode('Arquitecto', 'Manual'));
    expect(onMode).not.toHaveBeenCalled();
  });
});

describe('TeamSlots: el puesto Chat', () => {
  const chat = (over: Partial<NonNullable<React.ComponentProps<typeof TeamSlots>['chat']>> = {}) => ({
    mode: 'ask' as const, localReady: true, cloudReady: true, onChange: vi.fn(), ...over,
  });
  const openChat = () => {
    fireEvent.click(within(slot('Chat')).getByRole('button', { name: /^Quién contesta el chat/ }));
    return screen.getAllByRole('option').map((option) => option.textContent);
  };

  // Lucas, 3/10: quién contesta el chat se elige donde se elige el Arquitecto y el Peón.
  it('muestra el modo que dice el host y ofrece los tres cuando hay local y nube', () => {
    setup({ chat: chat() });
    expect(slot('Chat').textContent).toContain('Local, y preguntar si falla');
    expect(openChat()).toEqual(['Sólo local', 'Local, y preguntar si falla', 'Siempre nube']);
  });

  it('sólo ofrece lo que se puede ahora: sin nube, nada que use la nube', () => {
    setup({ chat: chat({ mode: 'local_only', cloudReady: false }) });
    expect(openChat()).toEqual(['Sólo local']);
  });

  it('elegir un modo se lo pide al host', () => {
    const route = chat();
    setup({ chat: route });
    openChat();
    fireEvent.click(screen.getByRole('option', { name: 'Siempre nube' }));
    expect(route.onChange).toHaveBeenCalledWith('cloud_always');
  });

  it('si el host no informó la política, el puesto no se dibuja', () => {
    setup({ chat: chat({ mode: null }) });
    expect(screen.queryByRole('group', { name: 'Chat' })).toBeNull();
    cleanup();
    setup();
    expect(screen.queryByRole('group', { name: 'Chat' })).toBeNull();
  });
});

// «así se puede configurar el esfuerzo para el Equipo también, desde Cerebro».
describe('TeamSlots: el esfuerzo de cada puesto', () => {
  const effort = (name: string) => within(slot(name)).queryByRole('button', { name: /^Esfuerzo:/ });

  it('al lado del modelo va el esfuerzo que guarda el host, sólo si ese modelo tiene niveles', () => {
    setup({ efforts: { arquitecto: 'high', peon: null }, onEffort: vi.fn() });
    expect(effort('Arquitecto')?.getAttribute('aria-label')).toBe('Esfuerzo: Alto');
    // El modelo local no tiene niveles: sin selector.
    expect(effort('Peón')).toBeNull();
  });

  it('elegir un nivel se lo pide al host; volver a Default lo borra', () => {
    const onEffort = vi.fn();
    setup({ efforts: { arquitecto: 'high', peon: null }, onEffort });
    fireEvent.click(effort('Arquitecto')!);
    const track = screen.getByRole('slider', { name: 'Esfuerzo' });
    fireEvent.keyDown(track, { key: 'End' });
    expect(onEffort).toHaveBeenLastCalledWith('arquitecto', 'max');
    fireEvent.keyDown(track, { key: 'Home' });
    expect(onEffort).toHaveBeenLastCalledWith('arquitecto', null);
  });

  it('un esfuerzo guardado que el modelo ya no tiene se muestra como Default', () => {
    setup({ efforts: { arquitecto: 'xhigh', peon: null }, onEffort: vi.fn() });
    expect(effort('Arquitecto')?.getAttribute('aria-label')).toBe('Esfuerzo: Default');
  });

  it('un host que no informa esfuerzos, o un puesto que escribe con un programa, no lo ofrecen', () => {
    setup();
    expect(effort('Arquitecto')).toBeNull();
    cleanup();
    // El Arquitecto revisa con el programa de Qwen: el esfuerzo de la etiqueta no es el suyo.
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, qwenReview: true });
    setup({ efforts: { arquitecto: 'high', peon: null }, onEffort: vi.fn() });
    expect(effort('Arquitecto')).toBeNull();
  });
});
