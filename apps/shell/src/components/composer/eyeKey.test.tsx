// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { StopButton } from './StopButton';
import css from '../../index.css?raw';
import chatComposer from '../chat/ChatComposer.tsx?raw';
import botChat from '../bots/BotChatView.tsx?raw';
import projectConversation from '../projects/ProjectConversation.tsx?raw';
import studyPane from '../projects/StudyPane.tsx?raw';
import agentPrompt from '../editor/AgentPrompt.tsx?raw';

afterEach(cleanup);


// 15/12: «el verde de los títulos y la parte blanca de los botones enter y stop, del color de
// los ojos que el usuario elija».
describe('El color de los ojos en la interfaz', () => {
  it('Detener va lleno del color de los ojos, también en el Editor', () => {
    render(<StopButton label="Detener" onStop={() => {}} />);
    expect(screen.getByRole('button', { name: 'Detener' }).className).toContain('eye-key');
  });

  it('la tecla y los títulos de repositorio salen de la variable de los ojos, no de un cian fijo', () => {
    expect(css).toMatch(/\.eye-key\s*\{[^}]*background-color:\s*var\(--color-eye-accent\)/);
    expect(css).toMatch(/--color-eye-accent:\s*var\(--color-crt-eye-glow\)/);
    expect(css).toMatch(/--color-repo-title:\s*var\(--color-eye-accent\)/);
    expect(css).not.toMatch(/--color-repo-title:\s*oklch\(0\.8 0\.1 205\)/);
  });

  it('en Auro, Enviar y Detener van con el verde de Auro y no con los ojos', () => {
    for (const theme of ['auro', 'auro-dark']) {
      for (const button of ['data-send-button', 'data-stop-button']) {
        const rule = new RegExp(`:root\\[data-theme="${theme}"\\] \\[${button}\\][^{]*\\{[^}]*background-color`);
        expect(css, `${theme} ${button}`).toMatch(rule);
      }
    }
  });

  it('un editor claro sobre la interfaz oscura oscurece los ojos y el título del repositorio', () => {
    expect(css).toMatch(/\[data-editor-theme\] \{[^}]*--color-repo-title:\s*var\(--color-eye-accent\)/);
    // Todo editor claro (los que declaran `color-scheme: light`) está en la regla que oscurece.
    const light = [...css.matchAll(/\n\[data-editor-theme="([^"]+)"\] \{[^}]*color-scheme: light/g)].map((m) => m[1]!);
    expect(light.length).toBeGreaterThanOrEqual(3);
    const darkening = css.match(/((?:\[data-editor-theme="[^"]+"\],?\s*)+)\{\s*--color-eye-accent:\s*color-mix\(in oklab, var\(--color-crt-eye-glow\), black 45%\)/);
    expect(darkening).not.toBeNull();
    for (const theme of light) expect(darkening![1], theme).toContain(`[data-editor-theme="${theme}"]`);
  });

  it('los botones de enviar de la app usan la tecla de los ojos', () => {
    const sources = { chatComposer, botChat, projectConversation, studyPane, agentPrompt };
    for (const [name, source] of Object.entries(sources)) expect(source, name).toContain('eye-key');
  });
});
