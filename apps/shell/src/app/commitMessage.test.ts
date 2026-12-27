import { describe, expect, it } from 'vitest';

import { buildCommitPrompt, extractCommitMessage } from './commitMessage';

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
