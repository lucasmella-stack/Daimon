import { describe, expect, it } from 'vitest';

import {
  cloneCommand,
  compareUrl,
  parseAheadBehind,
  parseBranches,
  repoNameFromUrl,
  repoWebUrl,
  withoutCredentials,
} from './git';

describe('parseBranches', () => {
  it('cleans names, drops HEAD pointers and dedupes', () => {
    const out = ['main', '* feat/editor', 'origin/HEAD -> origin/main', 'main', '', '  fix/bug  '].join(
      '\n',
    );
    expect(parseBranches(out)).toEqual(['main', 'feat/editor', 'fix/bug']);
  });

  it('returns empty for empty output', () => {
    expect(parseBranches('')).toEqual([]);
  });
});

describe('repoWebUrl', () => {
  it('normalizes ssh and https remotes', () => {
    expect(repoWebUrl('git@github.com:lucas/daimon.git')).toBe('https://github.com/lucas/daimon');
    expect(repoWebUrl('https://github.com/lucas/daimon.git')).toBe('https://github.com/lucas/daimon');
    expect(repoWebUrl('https://github.com/lucas/daimon')).toBe('https://github.com/lucas/daimon');
  });

  it('returns null when there is no remote', () => {
    expect(repoWebUrl('')).toBeNull();
  });
});

describe('compareUrl', () => {
  it('builds the PR compare URL for a branch', () => {
    expect(compareUrl('git@github.com:lucas/daimon.git', 'feat/editor')).toBe(
      'https://github.com/lucas/daimon/compare/feat%2Feditor?expand=1',
    );
  });
});

describe('parseAheadBehind', () => {
  it('reads behind and ahead from rev-list --left-right --count', () => {
    expect(parseAheadBehind("0\t1\n")).toEqual({ behind: 0, ahead: 1 });
    expect(parseAheadBehind('2 3')).toEqual({ behind: 2, ahead: 3 });
  });

  it('returns null when there is no upstream (error output)', () => {
    expect(parseAheadBehind('')).toBeNull();
    expect(parseAheadBehind('fatal: no upstream configured')).toBeNull();
  });
});


describe('repoNameFromUrl', () => {
  it('derives the clone folder name', () => {
    expect(repoNameFromUrl('https://github.com/lucas/mi-repo.git')).toBe('mi-repo');
    expect(repoNameFromUrl('git@github.com:lucas/otro.git')).toBe('otro');
    expect(repoNameFromUrl('https://github.com/lucas/mi-repo/')).toBe('mi-repo');
  });

  it('rejects names with shell-hostile characters', () => {
    expect(repoNameFromUrl('https://x.com/a$(rm)/')).toBeNull();
  });
});

describe('cloneCommand', () => {
  // Lo pegado en "Clonar repo" iba directo a `git clone <url>`: `--config=core.fsmonitor=<cmd>`
  // entraba como opción y el primer `git status` del clon corría el comando (optimus, 25/10).
  it('sólo clona URLs https, ssh o git@, y nunca como opción de git', () => {
    expect(cloneCommand('https://github.com/lucas/mi-repo.git')).toEqual({
      command: "git clone -- 'https://github.com/lucas/mi-repo.git' 'repos/mi-repo'",
      name: 'mi-repo',
    });
    expect(cloneCommand('git@github.com:lucas/otro.git')?.command).toBe("git clone -- 'git@github.com:lucas/otro.git' 'repos/otro'");
    expect(cloneCommand('ssh://git@host.com/x/y.git')?.command).toBe("git clone -- 'ssh://git@host.com/x/y.git' 'repos/y'");
  });

  it('rechaza lo que no es una URL de repo: opciones, file://, rutas locales', () => {
    for (const bad of ['--config=core.fsmonitor=touch /tmp/x', '-uhttps://x/y', 'file:///etc', '/home/ana/repo', 'ext::sh -c touch% /tmp/pwned', '']) {
      expect(cloneCommand(bad), bad).toBeNull();
    }
  });

  it('la carpeta no puede ser . ni .., pero un repo como .github sí se clona', () => {
    expect(cloneCommand('https://x.com/a/..')).toBeNull();
    expect(cloneCommand('https://x.com/a/.')).toBeNull();
    expect(cloneCommand('https://github.com/acme/.github.git')?.name).toBe('.github');
  });
});

describe('withoutCredentials', () => {
  it('saca usuario y token de una URL antes de mostrarla o abrirla', () => {
    expect(withoutCredentials('https://ghp_EXAMPLE@github.com/acme/repo.git')).toBe('https://github.com/acme/repo.git');
    expect(withoutCredentials('https://lucas:secreto@github.com/acme/repo')).toBe('https://github.com/acme/repo');
    expect(withoutCredentials('ssh://lucas:secreto@host.com/x/y.git')).toBe('ssh://host.com/x/y.git');
    expect(withoutCredentials('git@github.com:acme/repo.git')).toBe('git@github.com:acme/repo.git');
  });

  it('el link de la PR no lleva el token del remoto', () => {
    expect(compareUrl('https://ghp_EXAMPLE@github.com/acme/repo.git', 'main')).toBe('https://github.com/acme/repo/compare/main?expand=1');
  });
});

describe('un solo dueño del clonado', () => {
  it('ningún archivo del shell arma `git clone` a mano: todo pasa por cloneCommand', () => {
    const sources = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const offenders = Object.entries(sources)
      .filter(([path]) => !/\.test\.tsx?$/.test(path) && !path.endsWith('/app/git.ts'))
      .filter(([, source]) => /`git clone\b/.test(source))
      .map(([path]) => path);
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  });
});
