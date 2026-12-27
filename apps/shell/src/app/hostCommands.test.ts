import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  isWindowsRoot,
  mkdirCommand,
  moveCommand,
  parseGitGrep,
  parseGitStatus,
  parseTscProblems,
  quotePosix,
  quotePwsh,
  removeCommand,
  runHostCommand,
} from './hostCommands';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('quotePwsh', () => {
  it('wraps in single quotes and escapes embedded ones', () => {
    expect(quotePwsh("it's a test")).toBe("'it''s a test'");
  });
});

describe('quotePosix', () => {
  it('envuelve en comillas simples y cierra/abre alrededor de cada una interna', () => {
    expect(quotePosix("it's a test")).toBe("'it'\\''s a test'");
  });

  it('deja intactos los espacios y el resto de caracteres', () => {
    expect(quotePosix('carpeta con espacios')).toBe("'carpeta con espacios'");
    expect(quotePosix('repos/mi-app')).toBe("'repos/mi-app'");
  });
});

describe('isWindowsRoot', () => {
  it('reconoce letra de unidad y rutas de red UNC', () => {
    expect(isWindowsRoot('C:\\daimon')).toBe(true);
    expect(isWindowsRoot('C:/daimon')).toBe(true);
    expect(isWindowsRoot('\\\\servidor\\share')).toBe(true);
  });

  it('trata las rutas POSIX y la raíz vacía como no-Windows', () => {
    expect(isWindowsRoot('/home/ana/daimon')).toBe(false);
    expect(isWindowsRoot('')).toBe(false);
  });

  it('sin raíz cae a navigator.platform: Win32 es Windows', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    expect(isWindowsRoot('')).toBe(true);
  });
});

describe('host file command builders', () => {
  it('crea carpeta con New-Item en Windows (mismo cmdlet de siempre)', () => {
    expect(mkdirCommand('repos/mi app', true)).toBe(
      "New-Item -ItemType Directory -Force -Path 'repos/mi app' | Out-Null",
    );
  });

  it('crea carpeta con mkdir POSIX escapando comillas simples', () => {
    expect(mkdirCommand("carpeta de O'Brien", false)).toBe(
      "mkdir -p -- 'carpeta de O'\\''Brien'",
    );
  });

  it('renombra con Move-Item en Windows', () => {
    expect(moveCommand('a.txt', 'b c.txt', true)).toBe(
      "Move-Item -Path 'a.txt' -Destination 'b c.txt'",
    );
  });

  it('renombra con mv y -- en POSIX', () => {
    expect(moveCommand('a.txt', 'b c.txt', false)).toBe("mv -- 'a.txt' 'b c.txt'");
  });

  it('borra con Remove-Item recursivo en Windows', () => {
    expect(removeCommand('carpeta', true)).toBe(
      "Remove-Item -Recurse -Force -Path 'carpeta'",
    );
  });

  it('borra con rm -rf y -- en POSIX escapando comillas simples', () => {
    expect(removeCommand("d'oh", false)).toBe("rm -rf -- 'd'\\''oh'");
  });

  it('escapa comillas simples también en los cmdlets de Windows', () => {
    expect(mkdirCommand("it's", true)).toBe(
      "New-Item -ItemType Directory -Force -Path 'it''s' | Out-Null",
    );
  });
});

describe('parseGitStatus', () => {
  it('parses modified, untracked and renamed entries', () => {
    const out = [
      ' M apps/shell/src/App.tsx',
      '?? spiral-decoder-hypothesis.txt',
      'R  old-name.ts -> new-name.ts',
      'A  docs/new.md',
    ].join('\n');

    const changes = parseGitStatus(out);
    expect(changes).toHaveLength(4);
    expect(changes[0]).toEqual({ code: ' M', path: 'apps/shell/src/App.tsx', label: 'Modificado' });
    expect(changes[1]).toMatchObject({ path: 'spiral-decoder-hypothesis.txt', label: 'Sin trackear' });
    expect(changes[2]).toMatchObject({ path: 'new-name.ts', label: 'Renombrado' });
    expect(changes[3]).toMatchObject({ label: 'Agregado' });
  });

  it('returns empty for a clean tree', () => {
    expect(parseGitStatus('')).toEqual([]);
    expect(parseGitStatus('\n  \n')).toEqual([]);
  });
});

describe('parseGitGrep', () => {
  it('parses path:line:text hits and skips junk lines', () => {
    const out = [
      'apps/shell/src/App.tsx:42:  const chat = useChat();',
      'Binary file public/logo.png matches',
      'services/host-rs/src/main.rs:10:fn main() {',
    ].join('\n');

    const hits = parseGitGrep(out);
    expect(hits).toHaveLength(2);
    expect(hits[0]).toEqual({
      path: 'apps/shell/src/App.tsx',
      line: 42,
      text: 'const chat = useChat();',
    });
  });
});

describe('parseTscProblems', () => {
  it('parses diagnostics and ignores unrelated output', () => {
    const out = [
      "src/App.tsx(12,5): error TS2304: Cannot find name 'foo'.",
      'some banner line',
      'src/hooks/useChat.ts(3,1): error TS6133: unused variable.',
    ].join('\n');

    const problems = parseTscProblems(out);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toEqual({
      path: 'src/App.tsx',
      line: 12,
      column: 5,
      code: 'TS2304',
      message: "Cannot find name 'foo'.",
    });
  });
});

describe('quotePwsh con comillas tipográficas', () => {
  it('duplica también ‘ ’ ‚ ‛, que PowerShell toma como comilla simple', async () => {
    const { quotePwsh } = await import('./hostCommands');
    // Una rama "x’; comando; ’" cerraba el string y ejecutaba lo de adentro.
    expect(quotePwsh('x’;y')).toBe("'x’’;y'");
    for (const q of ['‘', '’', '‚', '‛', "'"]) {
      expect(quotePwsh(`a${q}b`)).toBe(`'a${q}${q}b'`);
    }
  });
});

describe('runHostCommand', () => {
  it('manda la carpeta sólo si hay una', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ stdout: 'ok', exit_code: 0 }));
    vi.stubGlobal('fetch', fetch);
    await runHostCommand('git status', '/home/ana/Documentos/tienda');
    await runHostCommand('git status', '  ');
    await runHostCommand('git status');
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toEqual([
      { command: 'git status', cwd: '/home/ana/Documentos/tienda' },
      { command: 'git status' },
      { command: 'git status' },
    ]);
  });
});
