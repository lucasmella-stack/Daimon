import { useGitRepo } from '../../hooks/useGitRepo';
import { ScmView } from './ScmView';

export interface GitPaneProps {
  /** El nombre de la carpeta de la sesión, para decir de qué repo son los cambios. */
  repo: string;
  /** Para los mensajes de git (clone, checkout...) en la terminal. */
  appendOutput: (line: string) => void;
  model: string;
  onTreeChanged: () => void;
  onOpenFile: (path: string) => void;
  /**
   * La carpeta de la sesión: git corre ahí (ver `useGitRepo`). `null` es una carpeta abierta
   * desde el navegador, que el host no ve: correr git sin carpeta caería en el repo de Daimon.
   */
  cwd?: string | null;
}

/**
 * El panel Git: cambios y grafo del repo. Se monta sólo abierto, porque
 * `useGitRepo` corre varios comandos de git al montarse.
 */
export function GitPane({ cwd, ...rest }: GitPaneProps) {
  if (cwd === null) {
    return (
      <p className="px-3 py-4 text-sm text-muted-foreground">
        Esta carpeta está abierta desde el navegador y el host no la ve, así que Git no puede leerla.
      </p>
    );
  }
  return <RepoPane {...rest} cwd={cwd} />;
}

function RepoPane({ repo, appendOutput, model, onTreeChanged, onOpenFile, cwd }: GitPaneProps & { cwd?: string }) {
  const git = useGitRepo({ appendOutput, onTreeChanged, model, cwd });
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ScmView repo={repo} git={git} onOpenFile={onOpenFile} />
    </div>
  );
}
