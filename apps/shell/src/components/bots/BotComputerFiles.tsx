import { IconArrowLeft, IconDownload, IconFile, IconFolder } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { fetchComputerFiles, saveComputerFile, type ComputerFile } from '../../app/botComputerApi';
import { messageOf } from '../../app/errorText';

function tamano(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** La carpeta del bot en su computadora: se recorre y un archivo se guarda en tus Descargas. */
export function BotComputerFiles({ botId, on }: { botId: string; on: boolean }) {
  const [path, setPath] = useState('');
  const [files, setFiles] = useState<ComputerFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPath('');
  }, [botId]);

  useEffect(() => {
    if (!on) return;
    // La respuesta de otra carpeta (o de otro bot) no pisa a ésta.
    let vigente = true;
    setFiles(null);
    setError(null);
    fetchComputerFiles(botId, path)
      .then((next) => vigente && setFiles(next.files))
      .catch((cause) => {
        if (!vigente) return;
        setFiles([]);
        setError(messageOf(cause, 'No se pudo leer su carpeta.'));
      });
    return () => {
      vigente = false;
    };
  }, [botId, path, on]);

  if (!on) {
    return <p className="text-2xs text-ink-faint">Encendé su computadora para ver sus archivos.</p>;
  }

  const guardar = async (file: ComputerFile) => {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const hecho = await saveComputerFile(botId, path ? `${path}/${file.name}` : file.name);
      setSaved(hecho.saved);
    } catch (cause) {
      setError(messageOf(cause, 'No se pudo guardar el archivo.'));
    } finally {
      setBusy(false);
    }
  };

  const subir = () => setPath((actual) => actual.split('/').slice(0, -1).join('/'));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-2xs text-ink-faint">
        {path && (
          <button type="button" aria-label="Carpeta de arriba" onClick={subir} className="rounded-md p-0.5 hover:bg-field hover:text-ink">
            <IconArrowLeft size={13} />
          </button>
        )}
        <span className="truncate">~/{path}</span>
      </div>
      {files === null ? (
        <p className="text-2xs text-ink-faint">Leyendo…</p>
      ) : files.length === 0 && !error ? (
        <p className="text-2xs text-ink-faint">Esta carpeta está vacía.</p>
      ) : (
        <ul className="divide-y divide-edge">
          {files.map((file) => (
            <li key={file.name} className="flex items-center gap-2 py-1">
              {file.type === 'dir' ? (
                <button
                  type="button"
                  onClick={() => setPath((actual) => (actual ? `${actual}/${file.name}` : file.name))}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-ink hover:underline"
                >
                  <IconFolder size={14} className="shrink-0 text-ink-soft" aria-hidden />
                  <span className="truncate">{file.name}</span>
                </button>
              ) : (
                <>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-ink">
                    <IconFile size={14} className="shrink-0 text-ink-faint" aria-hidden />
                    <span className="truncate">{file.name}</span>
                  </span>
                  <span className="shrink-0 text-2xs text-ink-faint">{tamano(file.size)}</span>
                  {file.type === 'file' && (
                    <button
                      type="button"
                      aria-label={`Guardar ${file.name} en Descargas`}
                      disabled={busy}
                      onClick={() => void guardar(file)}
                      className="rounded-md p-1 text-ink-faint hover:bg-field hover:text-ink"
                    >
                      <IconDownload size={13} />
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {saved && <p className="text-2xs text-ink-muted">Guardado en {saved}</p>}
      {error && (
        <p role="alert" className="text-2xs text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
