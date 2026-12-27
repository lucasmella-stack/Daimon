import { useRef, useState, type ChangeEvent } from 'react';

import { newModuleReady } from '@daimon/core';

import { MAX_MANUAL_CHARS, parseKeywords } from '../../app/kernel/modules';
import type { NewModuleInput, NewModuleResult } from '../../app/kernel/types';
import { Button, FOCUS_RING, Group, Row } from '../ui/panel';
import { messageOf } from '../../app/errorText';

const FIELD = `rounded-lg bg-field px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;

/**
 * Crear un módulo desde el panel: nombre, las palabras que lo disparan y el
 * manual. El host lo escribe donde host-rs lo lee y se lo recarga, así que el
 * chat lo usa desde el próximo mensaje, por texto. El estado nativo (KV) se
 * compila aparte.
 */
export function NewModuleForm({
  theme,
  onCreate,
  onDone,
}: {
  /** El grupo donde se crea: va en el título y queda en el módulo. */
  theme?: { id: string; label: string };
  onCreate: (input: NewModuleInput) => Promise<NewModuleResult>;
  /** Con el id del módulo creado, o `null` si se canceló. */
  onDone: (id: string | null) => void;
}) {
  const [name, setName] = useState('');
  const [keywords, setKeywords] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Creado pero sin recargar en host-rs: queda guardado, se avisa y no se
  // deja crear dos veces el mismo.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setContent(text.slice(0, MAX_MANUAL_CHARS));
      if (!name) setName(file.name.replace(/\.[^.]+$/, ''));
      setError(
        text.length > MAX_MANUAL_CHARS
          ? `${file.name} pasa el límite: se cargaron los primeros ${MAX_MANUAL_CHARS.toLocaleString()} caracteres.`
          : null,
      );
    } catch (err) {
      setError(`No se pudo leer ${file.name}: ${messageOf(err, 'error desconocido')}`);
    }
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const created = await onCreate({
        name: name.trim(),
        keywords: parseKeywords(keywords),
        content,
        ...(theme ? { theme: theme.id } : {}),
      });
      if (!created.reloaded) {
        setError(created.detail ?? 'Se guardó, pero host-rs no lo recargó.');
        setPendingId(created.id);
        return;
      }
      onDone(created.id);
    } catch (err) {
      setError(messageOf(err, 'No se pudo crear el módulo'));
    } finally {
      setSaving(false);
    }
  };

  const ready = newModuleReady(name, keywords, content);

  return (
    <Group
      label={theme ? `Módulo nuevo en ${theme.label}` : "Módulo nuevo"}
      hint={error ? <span role="alert" className="text-red-600 dark:text-red-300">{error}</span> : undefined}
    >
      <Row title="Nombre">
        <input
          aria-label="Nombre del módulo"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          placeholder="mi-libreria"
          className={`w-56 ${FIELD}`}
        />
      </Row>
      <Row title="Palabras clave" description="Separadas por coma. Si la pregunta nombra una, el chat usa el módulo.">
        <input
          aria-label="Palabras clave"
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
          placeholder="milib, mi-lib"
          className={`w-56 ${FIELD}`}
        />
      </Row>
      <div className="space-y-2 px-4 py-3">
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-ink">Manual</p>
          <Button variant="ghost" onClick={() => fileInput.current?.click()}>
            Cargar archivo
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".md,.txt,.markdown,text/plain,text/markdown"
            className="hidden"
            aria-label="Archivo del manual"
            onChange={(e) => void loadFile(e)}
          />
        </div>
        <textarea
          aria-label="Manual del módulo"
          value={content}
          maxLength={MAX_MANUAL_CHARS}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Lo que el modelo tiene que saber: comandos reales, valores por defecto, ejemplos."
          rows={8}
          className={`w-full resize-y font-mono text-xs ${FIELD}`}
        />
        <p className="text-2xs text-ink-faint">≈ {Math.ceil(content.length / 4).toLocaleString()} tokens</p>
      </div>
      <div className="flex items-center justify-end gap-2 px-4 py-3">
        {/* A mano no hay preguntas con qué probarlo: se dice, para que no se lea como revisado. */}
        {!pendingId && <p className="mr-auto text-xs text-ink-muted">Escrito a mano se guarda sin probar.</p>}
        {/* Ya creado no se puede cancelar: queda "Listo" y el aviso a la vista. */}
        {!pendingId && (
          <Button variant="ghost" onClick={() => onDone(null)}>
            Cancelar
          </Button>
        )}
        {pendingId ? (
          <Button variant="primary" onClick={() => onDone(pendingId)}>
            Listo
          </Button>
        ) : (
          <Button variant="primary" disabled={!ready || saving} onClick={() => void submit()}>
            {saving ? 'Creando…' : 'Crear módulo'}
          </Button>
        )}
      </div>
    </Group>
  );
}
