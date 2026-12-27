import { Component, type ErrorInfo, type ReactNode } from 'react';
import { IconRefresh, IconAlertTriangle } from '@tabler/icons-react';
import { logger } from '../app/logger.js';

interface ViewErrorBoundaryProps {
  children: ReactNode;
  viewName: string;
}

interface ViewErrorBoundaryState {
  error: Error | null;
}

/**
 * Error boundary for individual views/panels.
 * Catches errors in a specific view without crashing the entire app.
 */
export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  override state: ViewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ViewErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error(`View "${this.props.viewName}" crashed:`, error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/10">
          <IconAlertTriangle className="text-rose-400" size={24} />
        </div>
        <div>
          <h2 className="text-sm font-semibold text-ink">
            Error en {this.props.viewName}
          </h2>
          <p className="mt-1 text-xs text-ink-soft">
            Algo salió mal al cargar esta vista
          </p>
        </div>
        <pre className="max-w-md overflow-auto whitespace-pre-wrap rounded-lg border border-edge bg-surface-raised p-3 text-left font-mono text-xs text-rose-300">
          {this.state.error.message}
        </pre>
        <button
          type="button"
          onClick={() => this.setState({ error: null })}
          className="flex items-center gap-2 rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-400"
        >
          <IconRefresh size={16} />
          Reintentar
        </button>
      </div>
    );
  }
}
