import { describe, expect, it } from 'vitest';

import { parseUnifiedDiff } from './diff';

const PATCH = `diff --git a/src/add.py b/src/add.py
index 1111111..2222222 100644
--- a/src/add.py
+++ b/src/add.py
@@ -1,3 +1,3 @@
 def add(a, b):
-    return a - b
+    return a + b
diff --git a/src/nuevo.txt b/src/nuevo.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/nuevo.txt
@@ -0,0 +1,2 @@
+primera
+segunda
`;

describe('parseUnifiedDiff', () => {
  it('parte el patch por archivo y cuenta altas y bajas', () => {
    const files = parseUnifiedDiff(PATCH);

    expect(files.map((f) => f.path)).toEqual(['src/add.py', 'src/nuevo.txt']);
    expect(files[0]).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
    expect(files[1]).toMatchObject({ status: 'added', additions: 2, deletions: 0 });
  });

  it('clasifica cada línea del hunk', () => {
    const [first] = parseUnifiedDiff(PATCH);

    expect(first!.lines).toEqual([
      { kind: 'meta', text: '@@ -1,3 +1,3 @@' },
      { kind: 'ctx', text: ' def add(a, b):' },
      { kind: 'del', text: '-    return a - b' },
      { kind: 'add', text: '+    return a + b' },
    ]);
  });

  // Un parser ingenuo cuenta '---' y '+++' como baja y alta.
  it('no cuenta las cabeceras --- y +++ como cambios', () => {
    const [first] = parseUnifiedDiff(PATCH);

    expect(first!.additions).toBe(1);
    expect(first!.deletions).toBe(1);
    expect(first!.lines.some((line) => line.text.startsWith('+++'))).toBe(false);
  });

  it('marca un archivo borrado y usa su ruta vieja', () => {
    const files = parseUnifiedDiff(
      `diff --git a/viejo.txt b/viejo.txt
deleted file mode 100644
--- a/viejo.txt
+++ /dev/null
@@ -1 +0,0 @@
-chau
`,
    );

    expect(files[0]).toMatchObject({ path: 'viejo.txt', status: 'deleted', deletions: 1 });
  });

  // Real: `git diff --no-ext-diff --binary` para un binario borrado no emite
  // ni `--- a/...` ni `+++ /dev/null`; sólo la cabecera y el parche binario.
  it('marca un binario borrado aunque no traiga línea ---', () => {
    const files = parseUnifiedDiff(
      `diff --git a/logo.png b/logo.png
deleted file mode 100644
index 6735744d9c5bfa205ec44c128ac9007f124c6686..0000000000000000000000000000000000000000
GIT binary patch
literal 0
HcmV?d00001

literal 12
`,
    );

    expect(files).toContainEqual(
      expect.objectContaining({ path: 'logo.png', status: 'deleted', lines: [] }),
    );
  });

  it('marca los binarios sin intentar dibujar líneas', () => {
    const files = parseUnifiedDiff(
      `diff --git a/logo.png b/logo.png
index 4444444..5555555 100644
GIT binary patch
literal 120
`,
    );

    expect(files[0]).toMatchObject({ path: 'logo.png', status: 'binary', lines: [] });
  });

  it('un patch vacío o el texto "Sin cambios." no producen archivos', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(parseUnifiedDiff('Sin cambios.')).toEqual([]);
  });

  it('conserva la marca de truncado del host como archivo aparte', () => {
    const files = parseUnifiedDiff(`${PATCH}\n… diff truncado …\n`);

    expect(files.at(-1)?.path).toBe('… diff truncado …');
    expect(files.at(-1)?.status).toBe('binary');
  });

  // worktree_diff (services/host/daimon_host/git_workflow.py) concatena el
  // diff de `base..HEAD` con el de `HEAD`: si el agente commiteó dentro de
  // su worktree y siguió editando, el mismo archivo sale en las dos
  // secciones. Sin fusionar, React ve dos elementos con la misma key y el
  // panel muestra los contadores partidos.
  it('fusiona por ruta un archivo que aparece en las dos secciones del host', () => {
    const TWO_SECTIONS = `diff --git a/src/viejo.txt b/src/viejo.txt
--- a/src/viejo.txt
+++ b/src/viejo.txt
@@ -1 +1 @@
-uno
+dos
diff --git a/src/viejo.txt b/src/viejo.txt
--- a/src/viejo.txt
+++ b/src/viejo.txt
@@ -1 +1 @@
-dos
+tres
`;
    const files = parseUnifiedDiff(TWO_SECTIONS);

    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: 'src/viejo.txt', status: 'modified', additions: 2, deletions: 2 });
    expect(files[0]!.lines).toEqual([
      { kind: 'meta', text: '@@ -1 +1 @@' },
      { kind: 'del', text: '-uno' },
      { kind: 'add', text: '+dos' },
      { kind: 'meta', text: '@@ -1 +1 @@' },
      { kind: 'del', text: '-dos' },
      { kind: 'add', text: '+tres' },
    ]);
  });

  it('el último status visto gana cuando se fusiona (p. ej. modificado y después borrado)', () => {
    const TWO_SECTIONS = `diff --git a/src/x.txt b/src/x.txt
--- a/src/x.txt
+++ b/src/x.txt
@@ -1 +1 @@
-uno
+dos
diff --git a/src/x.txt b/src/x.txt
deleted file mode 100644
--- a/src/x.txt
+++ /dev/null
@@ -1 +0,0 @@
-dos
`;
    const files = parseUnifiedDiff(TWO_SECTIONS);

    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: 'src/x.txt', status: 'deleted' });
  });

  // git_workflow.py arma el patch con `"\n".join(sections)`, lo que deja una
  // línea vacía entre secciones; el parser no debe dibujarla como una fila
  // de contexto fantasma al final del archivo.
  it('no agrega una fila vacía fantasma al final de un archivo', () => {
    const files = parseUnifiedDiff(PATCH);
    const nuevo = files.find((f) => f.path === 'src/nuevo.txt')!;

    expect(nuevo.lines.at(-1)).toEqual({ kind: 'add', text: '+segunda' });
    expect(nuevo.lines.some((line) => line.kind === 'ctx' && line.text === '')).toBe(false);
  });
});
