// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import { ModelsPanel, type ModelsPanelProps } from './ModelsPanel';

vi.mock('../providers/LocalModelTiles', () => ({ LocalModelTiles: () => <div data-testid="locales" /> }));
vi.mock('../settings/ApiKeySection', () => ({
  ApiKeySection: ({
    onUpdate,
    onHostSynced,
    chatRoute,
    beforeTeam,
  }: {
    onUpdate: (keys: object) => void;
    onHostSynced: () => void;
    chatRoute: { mode: string; localReady: boolean; onChange: (mode: string) => void };
    beforeTeam: ReactNode;
  }) => (
    <div data-testid="provider-connections">
      <button type="button" onClick={() => onUpdate({})}>retirar</button>
      <button type="button" onClick={onHostSynced}>sincronizar</button>
      <button type="button" onClick={() => chatRoute.onChange('local_only')}>chat {String(chatRoute.mode)} {String(chatRoute.localReady)}</button>
      <div data-testid="antes-del-equipo">{beforeTeam}</div>
      <div data-testid="equipo" />
    </div>
  ),
}));
const voiceProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('../stack/VoiceEngines', () => ({
  VoiceEngines: (received: Record<string, unknown>) => {
    voiceProps.last = received;
    return <div data-testid="voz" />;
  },
}));
vi.mock('../stack/TranscriptionEngines', () => ({ TranscriptionEngines: () => <div data-testid="transcripcion" /> }));
vi.mock('../stack/VisionEngines', () => ({
  VisionEngines: ({ localModel }: { localModel: string | null }) => <div data-testid="vision">{localModel}</div>,
}));
vi.mock('../settings/TeamLimitsSection', () => ({ TeamLimitsSection: () => <div data-testid="limites" /> }));

afterEach(cleanup);

function props(over: Partial<ModelsPanelProps> = {}): ModelsPanelProps {
  return {
    settings: { apiKeys: { openai: 'sk-vieja' } } as unknown as ModelsPanelProps['settings'],
    setSettings: vi.fn(),
    host: { refresh: vi.fn(), online: true, policy: { mode: 'ask' }, setMode: vi.fn() } as unknown as ModelsPanelProps['host'],
    health: { llm: 'up', llmModel: 'daimon-charla' } as unknown as ModelsPanelProps['health'],
    voice: {} as ModelsPanelProps['voice'],
    ...over,
  };
}

const follows = (first: HTMLElement, second: HTMLElement) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('ModelsPanel', () => {
  it('monta las conexiones y les pasa el refresco del host y las claves viejas', () => {
    const p = props();
    render(<ModelsPanel {...p} />);

    fireEvent.click(screen.getByText('sincronizar'));
    expect(p.host.refresh).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('retirar'));
    const updater = vi.mocked(p.setSettings).mock.calls[0]![0] as unknown as (current: object) => { apiKeys: object; other: number };
    expect(updater({ apiKeys: { openai: 'sk-vieja' }, other: 1 })).toEqual({ apiKeys: {}, other: 1 });

    // El puesto Chat: la política del host y si hay modelo local, y el cambio va al host.
    fireEvent.click(screen.getByText('chat ask true'));
    expect(p.host.setMode).toHaveBeenCalledWith('local_only');
  });

  it('con el modelo local caído, «Sólo local» no se le ofrece al chat', () => {
    render(<ModelsPanel {...props({ health: { llm: 'down', llmModel: null } as unknown as ModelsPanelProps['health'] })} />);
    expect(screen.getByText('chat ask false')).toBeTruthy();
  });

  // El host nombra el modelo elegido aunque no esté bajado: a la visión le llega sólo uno encendido.
  it('la visión recibe el modelo local sólo si está encendido', () => {
    const { rerender } = render(<ModelsPanel {...props()} />);
    expect(screen.getByTestId('vision').textContent).toBe('daimon-charla');
    rerender(<ModelsPanel {...props({ health: { llm: 'down', llmModel: 'gemma4-e4b' } as unknown as ModelsPanelProps['health'] })} />);
    expect(screen.getByTestId('vision').textContent).toBe('');
  });

  it('con el host sin contestar, el puesto Chat no muestra una política vieja', () => {
    const host = { refresh: vi.fn(), online: false, policy: { mode: 'ask' }, setMode: vi.fn() } as unknown as ModelsPanelProps['host'];
    render(<ModelsPanel {...props({ host })} />);
    expect(screen.getByText('chat null true')).toBeTruthy();
  });

  // 28/11: «Stack» se fusionó acá. Enumerar el universo, no una muestra: si alguien deja un motor
  // afuera al mover, este test lo dice.
  it.each(['locales', 'provider-connections', 'voz', 'transcripcion', 'vision', 'limites'])('monta %s', (testId) => {
    render(<ModelsPanel {...props()} />);
    expect(screen.getByTestId(testId)).toBeTruthy();
  });

  it('los motores de voz, oído y visión van entre las cajitas y el Equipo, y los límites al final', () => {
    render(<ModelsPanel {...props()} />);
    const slot = screen.getByTestId('antes-del-equipo');
    for (const testId of ['voz', 'transcripcion', 'vision']) {
      expect(slot.contains(screen.getByTestId(testId))).toBe(true);
    }
    expect(follows(screen.getByTestId('locales'), screen.getByTestId('voz'))).toBe(true);
    expect(follows(screen.getByTestId('voz'), screen.getByTestId('transcripcion'))).toBe(true);
    expect(follows(screen.getByTestId('transcripcion'), screen.getByTestId('vision'))).toBe(true);
    // Lucas, 12/10: los límites de una corrida son del Equipo, así que van debajo de él.
    expect(follows(screen.getByTestId('equipo'), screen.getByTestId('limites'))).toBe(true);
  });

  it('la visión recibe el modelo local que está sirviendo, y la voz su estado y la salud', () => {
    const p = props();
    render(<ModelsPanel {...p} />);
    expect(screen.getByTestId('vision').textContent).toBe('daimon-charla');
    expect(voiceProps.last).toEqual({ voice: p.voice, health: p.health });
  });

  // Lucas, 1/10: la página no lleva título; el primer grupo ya dice de qué se trata.
  it('no lleva cabecera', () => {
    render(<ModelsPanel {...props()} />);
    expect(screen.queryByRole('heading')).toBeNull();
  });
});
