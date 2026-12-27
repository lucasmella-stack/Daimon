import { describe, expect, it } from 'vitest';

import { languageForPath } from './editorLanguage';

describe('languageForPath', () => {
  it('maps common extensions to their language', () => {
    expect(languageForPath('apps/shell/src/App.tsx')).toBe('jsx');
    expect(languageForPath('services/host-rs/src/main.rs')).toBe('rust');
    expect(languageForPath('host/daimon_host/routing_eval.py')).toBe('python');
    expect(languageForPath('package.json')).toBe('json');
    expect(languageForPath('docs/ARCHITECTURE.md')).toBe('markdown');
  });

  it('falls back to plain for unknown, missing or dotfile extensions', () => {
    expect(languageForPath('Cargo.lock')).toBe('plain');
    expect(languageForPath('Makefile')).toBe('plain');
    expect(languageForPath('.gitignore')).toBe('plain');
  });
});
