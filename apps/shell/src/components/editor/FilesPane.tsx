import { formatBytes } from "@daimon/core";
import { useEffect, useRef, useState } from 'react';
import { IconAlertCircle, IconArrowLeft, IconCheck, IconCopy, IconDeviceFloppy } from '@tabler/icons-react';

import { countUnsaved, dropDraft, readDraft, writeDraft } from '../../app/fileDrafts';
import { isImagePath, type WorkspaceFilesApi } from '../../hooks/useWorkspaceFiles';
import { LazyCodeEditor } from './LazyCodeEditor';
import { messageOf } from '../../app/errorText';

interface FilesPaneProps {
  filesApi: WorkspaceFilesApi;
  theme: 'light' | 'dark';
  /** Archivo abierto. Lo elige el árbol del panel Carpeta. */
  path: string | null;
  /** Fired after a successful save, e.g. to log into the terminal. */
  onSaved?: (path: string) => void;
  /** Vuelve a la carpeta de donde se abrió el archivo. Sin esto no se ofrece la flecha. */
  onBack?: () => void;
}

const ICON_BUTTON =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition hover:bg-edge hover:text-ink disabled:cursor-not-allowed disabled:opacity-35';

/**
 * El editor de un archivo, en el panel derecho.
 *
 * El árbol vive en el panel Carpeta (`FolderPane`); este panel sólo carga,
 * edita y guarda el archivo que el árbol eligió. Lo escrito sin guardar queda
 * como borrador de ese archivo (`app/fileDrafts`): elegir otro no lo pisa.
 */
export function FilesPane({ filesApi, theme, path, onSaved, onBack }: FilesPaneProps) {
  const { readFile, writeFile } = filesApi;
  const [fileContent, setFileContent] = useState('');
  const [draftContent, setDraftContent] = useState('');
  // De qué archivo es lo que está en el editor: mientras el nuevo carga sigue el
  // texto del anterior, y escribir ahí no puede volverse borrador del nuevo.
  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Otros archivos con borradores, para que no queden olvidados.
  const [othersUnsaved, setOthersUnsaved] = useState(0);
  const currentPath = useRef(path);
  currentPath.current = path;

  // Una imagen no se abre como texto: se muestra (`ImageView`), y no hay nada que guardar ni copiar.
  const isImage = path !== null && isImagePath(path);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!path) return;
    setCopied(false);
    if (isImagePath(path)) {
      setFileContent('');
      setDraftContent('');
      setLoadedPath(path);
      setLoadError(null);
      setSaveError(null);
      setIsLoadingFile(false);
      return;
    }
    setSaveError(null);
    setOthersUnsaved(countUnsaved(readFile, path));
    const saved = readDraft(readFile, path);
    if (saved) {
      // Hay un borrador: se retoma tal cual, sin releer (lo leído lo pisaría).
      setFileContent(saved.base);
      setDraftContent(saved.draft);
      setLoadedPath(path);
      setLoadError(null);
      setIsLoadingFile(false);
      return;
    }
    let cancelled = false;
    setIsLoadingFile(true);
    setLoadError(null);
    readFile(path)
      .then((content) => {
        if (cancelled) return;
        setFileContent(content);
        setDraftContent(content);
        setLoadedPath(path);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(messageOf(e, 'Error de red al leer archivo.'));
      })
      .finally(() => {
        if (!cancelled) setIsLoadingFile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, readFile]);

  const isDirty = fileContent !== draftContent;

  const edit = (value: string) => {
    setDraftContent(value);
    if (path && loadedPath === path) writeDraft(readFile, path, { base: fileContent, draft: value });
  };

  const handleSaveFile = async () => {
    if (!path) return;
    const savedPath = path;
    const saved = draftContent;
    setIsSaving(true);
    try {
      await writeFile(savedPath, saved);
      // Lo escrito durante el guardado sigue siendo un borrador, ahora sobre lo guardado.
      const later = readDraft(readFile, savedPath);
      if (later && later.draft !== saved) writeDraft(readFile, savedPath, { base: saved, draft: later.draft });
      else dropDraft(readFile, savedPath);
      if (currentPath.current === savedPath) {
        setFileContent(saved);
        setSaveError(null);
      }
      setOthersUnsaved(countUnsaved(readFile, currentPath.current));
      onSaved?.(savedPath);
    } catch (e) {
      setSaveError(`No se pudo guardar: ${messageOf(e)}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(draftContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      setSaveError(`No se pudo copiar: ${messageOf(e)}`);
    }
  };

  return (
    <div className="flex flex-1 flex-col min-h-0 min-w-0">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-divider px-1.5">
        {onBack && (
          <button type="button" onClick={onBack} title="Volver a la carpeta" aria-label="Volver a la carpeta" className={ICON_BUTTON}>
            <IconArrowLeft size={15} stroke={1.75} />
          </button>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-1.5">
          {path ? (
            <span className="flex min-w-0 items-baseline font-mono text-xs" title={path}>
              {/* La carpeta atrás y el nombre adelante: en una ruta larga lo que se busca es el archivo. */}
              <span className="min-w-0 truncate text-ink-faint">{path.slice(0, path.lastIndexOf('/') + 1)}</span>
              <span className="shrink-0 text-ink">{path.slice(path.lastIndexOf('/') + 1)}</span>
            </span>
          ) : (
            <span className="text-xs text-ink-faint">Ningún archivo abierto</span>
          )}
          {isDirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Cambios sin guardar" />}
          {othersUnsaved > 0 && (
            <span className="shrink-0 text-2xs text-amber-400">
              {othersUnsaved === 1 ? '1 archivo más sin guardar' : `${othersUnsaved} archivos más sin guardar`}
            </span>
          )}
        </div>
        {path && !isImage && (
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={isLoadingFile || loadedPath !== path}
            title={copied ? 'Copiado' : 'Copiar el contenido'}
            aria-label="Copiar el contenido"
            className={ICON_BUTTON}
          >
            {copied ? <IconCheck size={15} stroke={1.75} className="text-emerald-500" /> : <IconCopy size={15} stroke={1.75} />}
          </button>
        )}
        {path && !isImage && (
          <button
            type="button"
            onClick={() => void handleSaveFile()}
            disabled={isSaving || !isDirty}
            title="Guardar"
            aria-label="Guardar"
            className={ICON_BUTTON}
          >
            <IconDeviceFloppy size={15} stroke={1.75} />
          </button>
        )}
      </div>

      {(loadError || saveError) && (
        <p role="alert" className="border-b border-edge px-4 py-2 text-xs text-rose-300">
          {saveError ?? loadError}
        </p>
      )}

      <div className="relative flex-1 min-h-0 bg-surface-raised">
        {isLoadingFile && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface-raised/80">
            <span className="animate-pulse text-xs text-ink-faint">Cargando archivo...</span>
          </div>
        )}
        {path && isImage ? (
          <ImageView key={path} path={path} readImage={filesApi.readImage} />
        ) : path ? (
          <div className="h-full w-full overflow-hidden">
            <LazyCodeEditor path={path} value={draftContent} onChange={edit} theme={theme} />
          </div>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center">
            <IconAlertCircle size={24} className="mb-2 text-ink-faint" />
            <p className="max-w-xs text-xs text-ink-faint">
              Elegí un archivo en Carpeta.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** Una imagen de la carpeta, a la vista: entera, sin estirarla, con su tamaño debajo. */
function ImageView({ path, readImage }: { path: string; readImage?: (path: string) => Promise<Blob> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [bytes, setBytes] = useState(0);
  const [pixels, setPixels] = useState('');
  const [error, setError] = useState<string | null>(readImage ? null : 'Esta carpeta no sabe mostrar imágenes.');

  useEffect(() => {
    if (!readImage) return;
    let created: string | null = null;
    let cancelled = false;
    readImage(path)
      .then((blob) => {
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setBytes(blob.size);
        setUrl(created);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(messageOf(e, 'No se pudo traer la imagen.'));
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [path, readImage]);

  if (error) {
    return (
      <p role="alert" className="p-4 text-xs text-rose-300">
        {error}
      </p>
    );
  }
  if (!url) return <p className="p-4 text-xs text-ink-faint">Cargando imagen…</p>;
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 overflow-auto p-6">
      <img
        src={url}
        alt={path}
        onLoad={(e) => setPixels(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
        className="max-h-full min-h-0 max-w-full object-contain"
      />
      <p className="shrink-0 text-2xs tabular-nums text-ink-faint">
        {[pixels, formatBytes(bytes)].filter(Boolean).join(' · ')}
      </p>
    </div>
  );
}
