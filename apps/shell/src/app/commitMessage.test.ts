import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildCommitPrompt, extractCommitMessage, requestCommitMessage } from './commitMessage';

describe('buildCommitPrompt', () => {
  it('includes status and diff', () => {
    const prompt = buildCommitPrompt(' M src/App.tsx\n', '+const x = 1;');
    expect(prompt).toContain('M src/App.tsx');
    expect(prompt).toContain('+const x = 1;');
  });

  it('truncates oversized diffs', () => {
    const prompt = buildCommitPrompt('M a.ts', 'x'.repeat(20_000));
    expect(prompt).toContain('[diff truncado]');
    expect(prompt.length).toBeLessThan(8_000);
  });
});

describe('extractCommitMessage', () => {
  it('strips code fences and surrounding quotes', () => {
    expect(extractCommitMessage('```\nfeat(scm): boton de sugerencia\n```')).toBe(
      'feat(scm): boton de sugerencia',
    );
    expect(extractCommitMessage('"fix(ui): quita comillas"')).toBe('fix(ui): quita comillas');
  });

  it('caps the output at three non-empty lines', () => {
    const raw = 'feat: titulo\n\ndetalle uno\ndetalle dos\ndetalle tres\ndetalle cuatro';
    expect(extractCommitMessage(raw).split('\n')).toHaveLength(3);
  });

  it('returns empty for empty replies', () => {
    expect(extractCommitMessage('   ')).toBe('');
  });
});

describe('requestCommitMessage', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answers = (content: string, finish_reason: string) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }))));

  it('trae el mensaje, también si lo escribió el local porque falló la nube', async () => {
    answers('fix(ui): tapaba el botón', 'stop');
    expect(await requestCommitMessage('m', 'cambios')).toBe('fix(ui): tapaba el botón');
    answers('fix(ui): del local', 'cloud_unavailable');
    expect(await requestCommitMessage('m', 'cambios')).toBe('fix(ui): del local');
  });

  it('sin un modelo que conteste no propone la explicación del host como mensaje', async () => {
    answers('No hay ningún modelo encendido en esta computadora', 'admit_unsure');
    expect(await requestCommitMessage('m', 'cambios')).toBeNull();
    answers('Quise escalar a un modelo en la nube pero falló', 'cloud_error');
    expect(await requestCommitMessage('m', 'cambios')).toBeNull();
  });
});
