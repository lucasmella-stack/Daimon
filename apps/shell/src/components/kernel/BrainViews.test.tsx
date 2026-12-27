// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import { setBrainTab, type BrainTab } from '../../hooks/useBrainTab';
import { BrainViews, type BrainViewsProps } from './BrainViews';

// Cada panel falso dibuja un `Group` de verdad: así se ve si la sección entera
// lo recibe plano (sólo líneas) o como tarjeta.
async function fakePanel(testId: string) {
  const { Group } = await import('../ui/panel');
  return function FakePanel() {
    return (
      <div data-testid={testId}>
        <Group label="grupo">
          <p>fila</p>
        </Group>
      </div>
    );
  };
}

vi.mock('./KernelPanel', async () => ({ KernelPanel: await fakePanel('panel-kernel') }));
// Modelos además anota lo que recibe: junta lo de dos pestañas y necesita la salud y la voz.
const modelsProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('./ModelsPanel', async () => {
  const Fake = await fakePanel('panel-models');
  return {
    ModelsPanel: (received: Record<string, unknown>) => {
      modelsProps.last = received;
      return <Fake />;
    },
  };
});
vi.mock('../settings/RemoteSection', async () => ({ RemoteSection: await fakePanel('panel-remota') }));
vi.mock('../settings/BrowserCookiesSection', async () => ({ BrowserCookiesSection: await fakePanel('panel-cookies') }));
vi.mock('../memory/MisMemFrame', async () => ({ MisMemFrame: await fakePanel('panel-memory') }));
vi.mock('../settings/ConnectorsSection', async () => ({
  ConnectorsSection: await fakePanel('panel-connectors'),
}));
vi.mock('../settings/MailSection', async () => ({ MailSection: await fakePanel('panel-correo') }));

function props(): BrainViewsProps {
  return {
    settings: {} as BrainViewsProps['settings'],
    setSettings: () => {},
    health: {} as BrainViewsProps['health'],
    harband: {} as BrainViewsProps['harband'],
    host: {} as BrainViewsProps['host'],
    models: {} as BrainViewsProps['models'],
    voice: {} as BrainViewsProps['voice'],
  };
}

afterEach(() => {
  setBrainTab('kernel');
  cleanup();
});

describe('BrainViews', () => {

  it('la pestaña kernel dibuja el panel del kernel', () => {
    setBrainTab('kernel');
    render(<BrainViews {...props()} />);

    expect(screen.getByTestId('panel-kernel')).toBeTruthy();
  });

  it('Conexiones lleva la lista de complementos y la conexión remota', () => {
    setBrainTab('connectors');
    render(<BrainViews {...props()} />);

    expect(screen.getByTestId('panel-connectors')).toBeTruthy();
    // Sin título de página: la barra del costado ya dice «Conexiones».
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByTestId('panel-remota')).toBeTruthy();
    expect(screen.getByTestId('panel-correo')).toBeTruthy();
  });

  it('la pestaña Modelos dibuja el panel de modelos', () => {
    setBrainTab('models');
    render(<BrainViews {...props()} />);

    expect(screen.getByTestId('panel-models')).toBeTruthy();
  });

  // 28/11: Stack se fusionó en Modelos. Sin la salud y la voz, los motores de voz y de visión
  // se dibujan vacíos y ninguna prueba del panel (que los recibe de mentira) lo nota.
  it('Modelos recibe los ajustes, el host, la salud y la voz tal como llegaron', () => {
    const given = props();
    setBrainTab('models');
    render(<BrainViews {...given} />);

    for (const key of ['settings', 'setSettings', 'host', 'health', 'voice'] as const) {
      expect(modelsProps.last?.[key]).toBe(given[key]);
    }
  });

  // El switch de BrainViews enumera cada miembro de BrainTab con su propio
  // case (ver el never-check en el default): este test recorre el universo
  // completo para que agregar una pestaña sin agregar su case se note acá,
  // no sólo en el typecheck. "new" y "modules" salieron de BrainTab: los
  // módulos viven enteros en Módulos (MODULOS-BRIEF.md).
  const dispatch: Record<BrainTab, string> = {
    kernel: 'panel-kernel',
    models: 'panel-models',
    memory: 'panel-memory',
    connectors: 'panel-connectors',
  };

  it.each(Object.entries(dispatch) as [BrainTab, string][])(
    'la pestaña %s llega a su panel',
    (tab, testId) => {
      setBrainTab(tab);
      render(<BrainViews {...props()} />);

      expect(screen.getByTestId(testId)).toBeTruthy();
    },
  );

  // Toda la sección va sin tarjetas: dentro de un panel sólo hay divisorias.
  it.each(Object.entries(dispatch) as [BrainTab, string][])(
    'la pestaña %s dibuja sus grupos planos, sin tarjeta',
    (tab, testId) => {
      setBrainTab(tab);
      render(<BrainViews {...props()} />);

      const rowsBox = within(screen.getByTestId(testId)).getByText('fila').parentElement;
      expect(rowsBox?.className).toContain('border-y');
      expect(rowsBox?.className).not.toContain('rounded-xl');
      expect(rowsBox?.className).not.toContain('bg-surface-raised');
    },
  );
});
