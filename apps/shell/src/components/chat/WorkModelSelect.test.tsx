// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { ChatModelOption } from '../../app/models';
import { listModelTags, type ModelTagAssignments } from '../../app/modelTagsApi';
import { listProviderConnections } from '../../app/providerConnectionsApi';
import { TEAM_STORAGE_KEY } from '../../app/teamChoice';
import { WorkModelSelect } from './WorkModelSelect';

/**
 * El selector del modo Work: el de siempre más el Equipo, armado con las
 * etiquetas que dice el host. Elegir el Equipo es la misma elección que la del
 * Editor, así que tiene que quedar guardada en `daimon.team`.
 */

vi.mock('../../app/modelTagsApi', () => ({ listModelTags: vi.fn() }));
vi.mock('../../app/providerConnectionsApi', () => ({ listProviderConnections: vi.fn() }));

const MODELS: ChatModelOption[] = [
  { id: 'qwen3-vl-30b', label: 'Qwen3-VL 30B', provider: 'local', brand: 'qwen', locked: false, description: 'local' },
];

const TAGS: ModelTagAssignments = {
  arquitecto: { target: 'pc_ds', model: 'deepseek-v4-pro', model_ref: 'connection:pc_ds/deepseek-v4-pro' },
  peon: { target: 'local', model: null, model_ref: 'local' },
};

function renderSelect() {
  render(
    <WorkModelSelect
      models={MODELS}
      selectedId="qwen3-vl-30b"
      onSelect={() => {}}
      mode="local"
      onModeChange={() => {}}
    />,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(listModelTags).mockResolvedValue({ tags: TAGS });
  vi.mocked(listProviderConnections).mockResolvedValue({ connections: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WorkModelSelect', () => {
  it('lista el Equipo con el modelo de cada puesto que dice el host', async () => {
    renderSelect();
    // Los efectos pasivos corren en otra vuelta: se espera la lectura, no el DOM.
    await waitFor(() => expect(listModelTags).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { expanded: false }));

    const team = await screen.findByRole('menuitemradio', { name: /Equipo/ });
    await waitFor(() => expect(team.textContent).toContain('deepseek-v4-pro → local'));
    // Abrir el selector relee las etiquetas: una reasignada en Cerebro se ve sin recargar.
    expect(listModelTags).toHaveBeenCalledTimes(2);
  });

  it('elegir el Equipo lo guarda en daimon.team, la misma elección que la del Editor', async () => {
    renderSelect();
    await waitFor(() => expect(listModelTags).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const team = await screen.findByRole('menuitemradio', { name: /Equipo/ });
    await waitFor(() => expect(team.getAttribute('aria-disabled')).not.toBe('true'));

    fireEvent.click(team);

    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBe('true');
  });
});
