import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  connectMcp,
  disconnectMcp,
  setMcpPermission,
  setMcpToolTrusted,
  type McpPermission,
  type McpServer,
} from '../../app/mcpApi';
import { messageOf } from '../../app/errorText';
import { HelpHint } from '../ui/HelpHint';
import { Button, FOCUS_RING } from '../ui/panel';
import { Select, type SelectOption } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { SearchField } from '../ui/SearchField';

/** El permiso lo elige la persona en la cajita de la conexión. Nace en el más chico. */
const PERMISSIONS: SelectOption<McpPermission>[] = [
  { value: 'lectura', label: 'Sólo leer' },
  { value: 'escritura', label: 'Leer y escribir' },
];
const PERMISSION_HELP =
  'Qué pueden hacer tus bots con esta conexión. Con «Sólo leer» ven sólo las herramientas que leen. ' +
  'Con «Leer y escribir» también las que cambian algo, y ninguna de esas corre sola: cada una se te propone y vos decidís.';
/** Lucas, 12/12: corre sin preguntar sólo la lectura que él prende. Nace todo apagado. */
const TRUSTED_HELP =
  'Las lecturas apagadas se te proponen en la charla antes de correr. Prendé las que quieras que tus bots ' +
  'usen sin preguntarte. Que una herramienta «sólo lee» lo dice el servicio; por eso decidís vos.';

const INPUT = `w-full rounded-lg bg-field px-3 py-1.5 text-xs text-ink ${FOCUS_RING}`;
/** Mientras se espera la autorización, el estado se relee cada 2 s, como mucho 5 min. */
const SONDEO_MS = 2_000;
const ESPERA_MAX_MS = 5 * 60_000;

/**
 * Un servidor MCP dentro de su cajita: «Conectar» abre el inicio de sesión del servicio en el
 * navegador; al volver, el host guarda el acceso y la cajita muestra sus herramientas. No hay que
 * crear ninguna app ni pegar ningún token.
 */
export function McpConnector({
  server,
  onChanged,
  alternative,
  autoConnect = false,
}: {
  server: McpServer;
  onChanged: () => void;
  /** Otra forma de conectar (un token), al lado del botón mientras no hay nada conectado. */
  alternative?: ReactNode;
  /** Recién creada («Agregar otra cuenta»): el inicio de sesión se abre solo, sin otro clic. */
  autoConnect?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  /** GitHub no redirige: se escribe este código en la página que abre. */
  const [code, setCode] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = useState(false);
  /** «Actualizar» con el servicio ya conectado: se espera igual, pero la cajita sigue mostrando lo conectado. */
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('');
  const waitingSince = useRef<number | null>(null);

  const waiting = link !== null && (!server.connected || refreshing);
  // Mientras se espera la autorización, se relee el estado; al conectarse, se deja de esperar.
  useEffect(() => {
    if (!waiting) return;
    waitingSince.current ??= Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - (waitingSince.current ?? 0) > ESPERA_MAX_MS) {
        setLink(null);
        setCode(null);
        setRefreshing(false);
        setResult({ ok: false, text: 'Se cortó la espera. Tocá Conectar otra vez.' });
        return;
      }
      onChanged();
    }, SONDEO_MS);
    return () => window.clearInterval(timer);
  }, [waiting, onChanged]);
  // Al actualizar, el host marca la espera y la suelta cuando la persona autorizó.
  const sawWaiting = useRef(false);
  useEffect(() => {
    if (!refreshing) return;
    if (server.waiting) {
      sawWaiting.current = true;
      return;
    }
    if (!sawWaiting.current) return;
    sawWaiting.current = false;
    setRefreshing(false);
    setLink(null);
    setCode(null);
    waitingSince.current = null;
    setResult({ ok: true, text: 'Actualizado.' });
  }, [refreshing, server.waiting]);
  useEffect(() => {
    if (server.connected && link && !refreshing) {
      setLink(null);
      waitingSince.current = null;
      setResult({ ok: true, text: 'Conectado.' });
    }
  }, [server.connected, link, refreshing]);

  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoConnect || autoStarted.current || server.connected) return;
    autoStarted.current = true;
    void connect();
    // Una sola vez, al aparecer: `connect` cambia en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoConnect, server.connected]);

  const connect = async () => {
    setBusy(true);
    setResult(null);
    try {
      const answer = await connectMcp(server.id);
      if (answer.status === 'waiting') {
        setRefreshing(server.connected);
        waitingSince.current = Date.now();
        setLink(answer.auth_url);
        setCode(answer.user_code ?? null);
      } else {
        setResult({ ok: true, text: 'Conectado.' });
      }
      onChanged();
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo conectar.') });
    } finally {
      setBusy(false);
    }
  };

  const changePermission = async (permission: McpPermission) => {
    setBusy(true);
    setResult(null);
    try {
      await setMcpPermission(server.id, permission);
      onChanged();
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo cambiar el permiso.') });
    } finally {
      setBusy(false);
    }
  };

  const changeTrusted = async (tool: string, trusted: boolean) => {
    setBusy(true);
    setResult(null);
    try {
      await setMcpToolTrusted(server.id, tool, trusted);
      onChanged();
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo cambiar la herramienta.') });
    } finally {
      setBusy(false);
    }
  };

  /** Prende o apaga de una todas las que se ven con el filtro. Una por una: el host guarda de a una. */
  const changeMany = async (tools: string[], trusted: boolean) => {
    setBusy(true);
    setResult(null);
    try {
      for (const tool of tools) await setMcpToolTrusted(server.id, tool, trusted);
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo cambiar la herramienta.') });
    } finally {
      onChanged();
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setAsking(false);
    try {
      await disconnectMcp(server.id);
      setResult({ ok: true, text: `Se borró el acceso de esta compu. El permiso sigue en ${server.label}: quitalo ahí si ya no lo usás.` });
      onChanged();
    } catch (error) {
      setResult({ ok: false, text: messageOf(error, 'No se pudo desconectar.') });
    } finally {
      setBusy(false);
    }
  };

  const feedback = result && (
    <p role={result.ok ? 'status' : 'alert'} className={`text-xs ${result.ok ? 'text-ink-soft' : 'text-red-400'}`}>
      {result.text}
    </p>
  );

  if (server.connected) {
    // Un host anterior no dice cuáles leen: sin eso no hay switches que mostrar.
    const reads = server.tools.filter((tool) => tool.reads === true);
    const needle = filter.trim().toLowerCase();
    const shown = needle ? reads.filter((tool) => tool.name.toLowerCase().includes(needle)) : reads;
    const on = reads.filter((tool) => tool.trusted === true).length;
    const changers = server.tools.filter((tool) => tool.reads === false).length;
    return (
      <div className="space-y-2">
        {server.needs_reconnect && (
          <p role="alert" className="text-xs text-amber-300">
            Para que tus bots puedan escribir, tocá Actualizar y aceptá en Google el permiso de manejar el canal.
          </p>
        )}
        {/* Con switches, los nombres ya están abajo: arriba se repetían. */}
        {reads.length === 0 && (
          <p className="text-xs text-ink-muted">
            {server.tools.length === 1 ? '1 herramienta' : `${server.tools.length} herramientas`}
            {server.tools.length > 0 && `: ${server.tools.slice(0, 6).map((t) => t.name).join(', ')}${server.tools.length > 6 ? '…' : ''}`}
          </p>
        )}
        {server.permission && (
          // El desplegable va en su propia fila, a lo ancho: al lado del título se salía de la cajita.
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 text-xs text-ink">
              Permiso
              <HelpHint label="Permiso">{PERMISSION_HELP}</HelpHint>
            </p>
            <Select
              aria-label={`Permiso de ${server.label}`}
              className="w-full"
              size="sm"
              value={server.permission}
              options={PERMISSIONS}
              onChange={(permission) => void changePermission(permission)}
              disabled={busy}
            />
          </div>
        )}
        {reads.length > 0 && (
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 whitespace-nowrap text-xs text-ink">
              Corren sin preguntar
              <HelpHint label="Corren sin preguntar">
                {changers === 0
                  ? TRUSTED_HELP
                  : `${TRUSTED_HELP} ${changers === 1 ? '1 cambia cosas: siempre se te propone.' : `${changers} cambian cosas: siempre se te proponen.`}`}
              </HelpHint>
            </p>
            <p className="text-xs text-ink-muted">{`${on} de ${reads.length} prendidas`}</p>
            {reads.length > 3 && (
              <SearchField
                size="sm"
                aria-label={`Buscar herramientas de ${server.label}`}
                placeholder="Buscar…"
                value={filter}
                onChange={setFilter}
              />
            )}
            <div className="grid grid-cols-2 gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-center whitespace-nowrap px-1 text-[11px]"
                title="Con algo en el buscador, sólo las que se ven"
                onClick={() => void changeMany(shown.filter((t) => t.trusted !== true).map((t) => t.name), true)}
                disabled={busy || shown.every((t) => t.trusted === true)}
              >
                Prender todas
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-center whitespace-nowrap px-1 text-[11px]"
                title="Con algo en el buscador, sólo las que se ven"
                onClick={() => void changeMany(shown.filter((t) => t.trusted === true).map((t) => t.name), false)}
                disabled={busy || shown.every((t) => t.trusted !== true)}
              >
                Apagar todas
              </Button>
            </div>
            {/* Seis filas enteras y el scroll encaja de a fila: nunca queda una cortada arriba. */}
            <ul className="max-h-48 snap-y snap-mandatory overflow-y-auto pr-1.5">
              {shown.map((tool) => (
                <li
                  key={tool.name}
                  className="flex h-8 snap-start items-center justify-between gap-2 border-b border-edge last:border-b-0"
                >
                  <span className="min-w-0 truncate text-[11px] tracking-tight text-ink-soft" title={tool.name}>
                    {tool.name}
                  </span>
                  <Switch
                    aria-label={`${tool.name} corre sin preguntar`}
                    checked={tool.trusted === true}
                    onChange={(next) => void changeTrusted(tool.name, next)}
                    disabled={busy}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
        {waiting && code && (
          <>
            <p className="text-xs text-ink-muted">
              Escribí este código en {link} y autorizá a Daimon. Si no se abrió el navegador, entrá a esa dirección.
            </p>
            <input
              readOnly
              aria-label={`Código para ${server.label}`}
              value={code}
              onFocus={(e) => e.currentTarget.select()}
              className={`${INPUT} font-mono text-sm tracking-widest`}
            />
          </>
        )}
        {asking ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink-muted">¿Borrar el acceso de esta compu?</span>
            <Button variant="danger" onClick={() => void disconnect()} disabled={busy}>
              Sí, desconectar
            </Button>
            <Button variant="ghost" onClick={() => setAsking(false)} disabled={busy}>
              Cancelar
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void connect()} disabled={busy}>
              Actualizar
            </Button>
            <Button variant="ghost" onClick={() => setAsking(true)} disabled={busy}>
              Desconectar
            </Button>
          </div>
        )}
        {feedback}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {server.error && !result && <p className="text-xs text-ink-muted">{server.error}</p>}
      {waiting && (code ?? server.user_code) ? (
        <>
          <p className="text-xs text-ink-muted">
            Escribí este código en {link} y autorizá a Daimon. Si no se abrió el navegador, entrá a esa dirección.
          </p>
          <input
            readOnly
            aria-label={`Código para ${server.label}`}
            value={code ?? server.user_code ?? ''}
            onFocus={(e) => e.currentTarget.select()}
            className={`${INPUT} font-mono text-sm tracking-widest`}
          />
        </>
      ) : waiting ? (
        <>
          <p className="text-xs text-ink-muted">
            Esperando que autorices en {server.label}. Si no se abrió el navegador, copiá esta dirección:
          </p>
          <input readOnly aria-label="Dirección para autorizar" value={link ?? ''} onFocus={(e) => e.currentTarget.select()} className={INPUT} />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => void connect()} disabled={busy}>
            {busy ? 'Conectando…' : 'Conectar'}
          </Button>
          {alternative}
        </div>
      )}
      {feedback}
    </div>
  );
}
