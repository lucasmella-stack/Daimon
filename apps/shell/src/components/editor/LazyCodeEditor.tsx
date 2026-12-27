import { lazy, Suspense } from 'react';

import type { CodeEditorProps } from './CodeEditor';
import { Spinner } from '../ui/Spinner';

// CodeMirror pesa ~700kB minificado: entra al bundle solo cuando alguien
// abre un archivo, no en la carga del shell.
const CodeEditorInner = lazy(() =>
  import('./CodeEditor').then((m) => ({ default: m.CodeEditor })),
);

export function LazyCodeEditor(props: CodeEditorProps) {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center gap-2 text-xs text-ink-faint">
          <Spinner size={14} />
          <span>Cargando editor...</span>
        </div>
      }
    >
      <CodeEditorInner {...props} />
    </Suspense>
  );
}
