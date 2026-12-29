import { Component, type ErrorInfo, type ReactNode } from 'react';
import { logger } from '../app/logger.js';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/**
 * Última línea de defensa: si una vista revienta, daimon muestra qué pasó y
 * ofrece recargar en vez de morir en una pantalla en blanco.
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error('daimon shell crashed:', error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;

    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-4 bg-surface p-8 text-center">
        {/* Una imagen pelada: si lo que se rompió es la mascota o su skin, el
            respaldo no puede volver a montarlos. */}
        <span data-brand-mark="" className="h-16 w-16 opacity-60">
          <img src="/retro/logodaimon-256.webp" alt="" />
        </span>
        <h1 className="text-lg font-semibold text-ink">Algo se rompió en esta vista</h1>
        <pre className="max-w-xl overflow-auto whitespace-pre-wrap rounded-lg border border-edge bg-field p-3 text-left font-mono text-xs text-rose-300">
          {this.state.error.message}
        </pre>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg bg-indigo-500/85 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-400"
        >
          Recargar daimon
        </button>
      </div>
    );
  }
}
