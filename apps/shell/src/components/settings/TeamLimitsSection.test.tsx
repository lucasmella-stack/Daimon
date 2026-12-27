// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { DEFAULT_AGENT_TEAM_PREFS, loadAgentTeamPrefs, saveAgentTeamPrefs } from '../../app/agentTeamPrefs';
import { TeamLimitsSection } from './TeamLimitsSection';

afterEach(() => {
  localStorage.clear();
  cleanup();
});

describe('TeamLimitsSection: los límites de una corrida del Equipo', () => {
  // Al sacar "Límites" de Modelos (1/10) los valores guardados seguían viajando
  // al host sin pantalla donde verlos: vuelven a verse, en Modelos.
  it('muestra los límites que están guardados, no los de fábrica', () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, maxSteps: 60, maxTokens: 8192, timeoutSeconds: 1800 });
    render(<TeamLimitsSection />);
    expect(screen.getByDisplayValue('60')).toBeTruthy();
    expect(screen.getByDisplayValue('8192')).toBeTruthy();
    expect(screen.getByDisplayValue('30 min')).toBeTruthy();
  });

  it('los steppers persisten y clampan a los rangos del host', () => {
    render(<TeamLimitsSection />);

    fireEvent.click(screen.getByRole('button', { name: 'Aumentar pasos máximos' }));
    expect(loadAgentTeamPrefs().maxSteps).toBe(25);
    expect(screen.getByText('Guardado')).toBeTruthy();

    // Bajar tokens muchas veces no pasa el mínimo del host (256).
    const decreaseTokens = screen.getByRole('button', { name: 'Reducir tokens máximos' });
    for (let i = 0; i < 30; i++) fireEvent.click(decreaseTokens);
    expect(loadAgentTeamPrefs().maxTokens).toBe(256);

    // Subir el timeout muchas veces no pasa el máximo (7200 s = 120 min).
    const increaseTimeout = screen.getByRole('button', { name: 'Aumentar tiempo máximo' });
    for (let i = 0; i < 200; i++) fireEvent.click(increaseTimeout);
    expect(loadAgentTeamPrefs().timeoutSeconds).toBe(7200);
  });

  // El Equipo (Modelos) escribe el mismo blob: un límite no puede pisarle el
  // escritor con el estado viejo de este panel.
  it('cambiar un límite no pisa lo que se guardó desde otra pantalla', () => {
    render(<TeamLimitsSection />);
    saveAgentTeamPrefs({ ...loadAgentTeamPrefs(), writerAgent: 'codex', qwenReview: true });

    fireEvent.click(screen.getByRole('button', { name: 'Aumentar pasos máximos' }));

    expect(loadAgentTeamPrefs().maxSteps).toBe(25);
    expect(loadAgentTeamPrefs().writerAgent).toBe('codex');
    expect(loadAgentTeamPrefs().qwenReview).toBe(true);
  });

  it('"Restablecer" vuelve a los valores de fábrica sin tocar quién escribe', () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, maxSteps: 60, writerAgent: 'codex' });
    render(<TeamLimitsSection />);

    fireEvent.click(screen.getByRole('button', { name: 'Restablecer' }));

    expect(loadAgentTeamPrefs().maxSteps).toBe(DEFAULT_AGENT_TEAM_PREFS.maxSteps);
    expect(loadAgentTeamPrefs().writerAgent).toBe('codex');
    // Con todo de fábrica no hay nada que restablecer.
    expect(screen.queryByRole('button', { name: 'Restablecer' })).toBeNull();
  });

  // El host admite 30 s, pero acá se elige en minutos: bajar de 1 min dejaba 30 s
  // guardados que se leían "1 min", y cada subida posterior mentía por medio minuto.
  it('el timeout no baja de un minuto y lo que muestra es lo que guarda', () => {
    saveAgentTeamPrefs({ ...DEFAULT_AGENT_TEAM_PREFS, timeoutSeconds: 120 });
    render(<TeamLimitsSection />);
    const decrease = screen.getByRole('button', { name: 'Reducir tiempo máximo' });
    for (let i = 0; i < 5; i++) fireEvent.click(decrease);
    expect(loadAgentTeamPrefs().timeoutSeconds).toBe(60);
    expect(screen.getByDisplayValue('1 min')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aumentar tiempo máximo' }));
    expect(loadAgentTeamPrefs().timeoutSeconds).toBe(120);
  });
});
