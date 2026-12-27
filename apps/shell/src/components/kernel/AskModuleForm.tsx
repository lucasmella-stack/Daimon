import { useRef, useState, type ChangeEvent } from 'react';

import { parseKeywords } from '../../app/kernel/modules';
import type { ModuleDraft, ModuleWriter, NewModuleInput, NewModuleResult, TestedDraft } from '../../app/kernel/types';
import { messageOf } from '../../app/errorText';
import { Button, FOCUS_RING, Group, Row } from '../ui/panel';
import { Segmented } from '../ui/Segmented';

const FIELD = `rounded-lg bg-field px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`;
/** Lo que se le puede pegar como documentación (el host recorta igual). */
const MAX_SOURCE_CHARS = 40_000;

/**
 * Crear un módulo pidiéndolo: la persona escribe de qué lo quiere y, si tiene, pega
 * la documentación. Un modelo redacta el borrador con la forma de un módulo y el host lo prueba:
 * que cumpla la guía y que el modelo local, con el manual adelante, conteste las preguntas de
 * prueba. Recién con eso bien se puede guardar; lo que la persona corrija se vuelve a probar.
 *
 * La prueba dice que el módulo funciona, no que cada dato sea verdad: por eso el borrador queda a
 * la vista para leerlo, con el nombre de quién lo escribió.
 */
export function AskModuleForm({
  theme,
  onDraft,
  onCheck,
  onCreate,
  onDone,
  onWriteByHand,
  cloudWriter,
}: {
  theme?: { id: string; label: string };
  /**
   * El modelo de nube que puede redactarlo, si hay uno. Con uno se elige acá quién redacta (Lucas,
   * 29/11); arranca en el de esta máquina, porque con la nube sale lo que se escriba y se sume.
   */
  cloudWriter?: string | null;
  onDraft: (description: string, source: string, writer: ModuleWriter) => Promise<TestedDraft>;
  onCheck: (draft: ModuleDraft) => Promise<TestedDraft>;
  onCreate: (input: NewModuleInput) => Promise<NewModuleResult>;
  /** Con el id del módulo creado, o `null` si se canceló. */
  onDone: (id: string | null) => void;
  /** Pasa al formulario de siempre (nombre, palabras clave y manual a mano). */
  onWriteByHand: () => void;
}) {
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('');
  const [writer, setWriter] = useState<ModuleWriter>('local');
  const [sourceName, setSourceName] = useState<string | null>(null);
  const [tested, setTested] = useState<TestedDraft | null>(null);
  const [writtenBy, setWrittenBy] = useState<string | null>(null);
  // Lo que la persona ve y puede corregir del borrador.
  const [name, setName] = useState('');
  const [keywords, setKeywords] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState<'writing' | 'checking' | 'saving' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const show = (result: TestedDraft) => {
    setTested(result);
    setName(result.draft.name);
    setKeywords(result.draft.keywords.join(', '));
    setContent(result.draft.content);
  };

  const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setSource(text.slice(0, MAX_SOURCE_CHARS));
      setSourceName(file.name);
      setError(text.length > MAX_SOURCE_CHARS ? `${file.name} es largo: se usa el principio.` : null);
    } catch (err) {
      setError(`No se pudo leer ${file.name}: ${messageOf(err, 'error desconocido')}`);
    }
  };

  const write = async () => {
    setBusy('writing');
    setError(null);
    try {
      const result = await onDraft(description.trim(), source, cloudWriter ? writer : 'local');
      setWrittenBy(result.written_by ?? null);
      show(result);
    } catch (err) {
      setError(messageOf(err, 'No se pudo armar el módulo.'));
    } finally {
      setBusy(null);
    }
  };

  const current = (): ModuleDraft => ({
    name: name.trim(),
    keywords: parseKeywords(keywords),
    content,
    questions: tested?.draft.questions ?? [],
  });
  // Si la persona tocó algo, lo probado ya no es lo que está a la vista.
  const edited =
    tested !== null &&
    (name.trim() !== tested.draft.name || parseKeywords(keywords).join(',') !== tested.draft.keywords.join(',') || content !== tested.draft.content);

  const check = async () => {
    setBusy('checking');
    setError(null);
    try {
      show(await onCheck(current()));
    } catch (err) {
      setError(messageOf(err, 'No se pudo probar el módulo.'));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!tested) return;
    setBusy('saving');
    setError(null);
    try {
      const created = await onCreate({
        name: tested.draft.name,
        keywords: tested.draft.keywords,
        content: tested.draft.content,
        ...(theme ? { theme: theme.id } : {}),
      });
      if (!created.reloaded) {
        setError(created.detail ?? 'Se guardó, pero host-rs no lo recargó.');
        setPendingId(created.id);
        return;
      }
      onDone(created.id);
    } catch (err) {
      setError(messageOf(err, 'No se pudo guardar el módulo.'));
    } finally {
      setBusy(null);
    }
  };

  const label = theme ? `Módulo nuevo en ${theme.label}` : 'Módulo nuevo';
  const hint = error ? (
    <span role="alert" className="text-red-600 dark:text-red-300">
      {error}
    </span>
  ) : undefined;

  if (!tested) {
    return (
      <Group label={label} hint={hint}>
        <div className="space-y-2 px-4 py-3">
          <textarea
            aria-label="De qué querés el módulo"
            value={description}
            maxLength={2000}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="De qué querés el módulo. Por ejemplo: «cómo usar rsync para copiar carpetas entre máquinas»."
            rows={3}
            className={`w-full resize-y ${FIELD}`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" onClick={() => fileInput.current?.click()} disabled={busy !== null}>
              {sourceName ? `Documentación: ${sourceName}` : 'Sumar documentación'}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".md,.txt,.markdown,text/plain,text/markdown"
              className="hidden"
              aria-label="Archivo de documentación"
              onChange={(e) => void loadFile(e)}
            />
            <Button variant="ghost" onClick={onWriteByHand} disabled={busy !== null}>
              Escribirlo a mano
            </Button>
          </div>
        </div>
        {cloudWriter && (
          <Row
            title="Lo redacta"
            description={writer === 'cloud' ? 'Lo que escribas y la documentación salen de esta máquina.' : undefined}
          >
            <Segmented
              aria-label="Quién redacta el módulo"
              size="sm"
              value={writer}
              onChange={setWriter}
              options={[
                { value: 'local', label: 'Esta máquina' },
                { value: 'cloud', label: cloudWriter },
              ]}
            />
          </Row>
        )}
        <div className="flex items-center justify-end gap-2 px-4 py-3">
          {busy === 'writing' && (
            <span role="status" className="mr-auto text-xs text-ink-muted">
              Redactando y probando: puede tardar un par de minutos.
            </span>
          )}
          <Button variant="ghost" onClick={() => onDone(null)} disabled={busy !== null}>
            Cancelar
          </Button>
          <Button variant="primary" disabled={description.trim().length < 8 || busy !== null} onClick={() => void write()}>
            {busy === 'writing' ? 'Armando…' : 'Armar módulo'}
          </Button>
        </div>
      </Group>
    );
  }

  const right = tested.answers.filter((a) => a.ok).length;
  const verdict = edited
    ? 'Lo cambiaste: hay que probarlo de nuevo antes de guardar.'
    : tested.problems.length > 0
      ? 'Todavía no se puede guardar:'
      : tested.passed
        ? `Probado: el modelo contestó bien ${right} de ${tested.answers.length} preguntas con este manual.`
        : `No pasó la prueba: el modelo contestó bien ${right} de ${tested.answers.length} preguntas con este manual.`;

  return (
    <Group label={label} hint={hint}>
      <Row title="Nombre">
        <input aria-label="Nombre del módulo" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={`w-56 ${FIELD}`} />
      </Row>
      <Row title="Palabras clave" help="Separadas por coma. Si la pregunta nombra una, el chat usa el módulo.">
        <input aria-label="Palabras clave" value={keywords} onChange={(e) => setKeywords(e.target.value)} className={`w-72 ${FIELD}`} />
      </Row>
      <div className="space-y-2 px-4 py-3">
        <p className="text-xs text-ink-muted">
          {writtenBy ? `Lo redactó ${writtenBy}. ` : ''}Leelo antes de guardar: la prueba dice que el módulo funciona, no que cada dato sea cierto.
        </p>
        <textarea
          aria-label="Manual del módulo"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={12}
          className={`w-full resize-y font-mono text-xs ${FIELD}`}
        />
      </div>
      <div className="space-y-1.5 px-4 py-3">
        <p role="status" className={`text-sm ${tested.passed && !edited ? 'text-ink' : 'text-ink-soft'}`}>
          {verdict}
        </p>
        {!edited && tested.problems.length > 0 && (
          <ul aria-label="Lo que falta" className="list-disc space-y-0.5 pl-5 text-xs text-ink-muted">
            {tested.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        {!edited && tested.answers.length > 0 && (
          <ul aria-label="Preguntas de prueba" className="space-y-0.5 text-xs text-ink-muted">
            {tested.answers.map((item) => (
              <li key={item.question}>
                <span aria-hidden>{item.ok ? '✓' : '✗'}</span> {item.question} <span className="text-ink-faint">→ {item.ok ? item.expected : item.answer}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex justify-end gap-2 px-4 py-3">
        {!pendingId && (
          <Button variant="ghost" onClick={() => onDone(null)} disabled={busy !== null}>
            Cancelar
          </Button>
        )}
        {/* No pasó y no hay nada corregido: se puede pedir otro borrador con el mismo pedido. */}
        {!pendingId && !tested.passed && (
          <Button variant="ghost" onClick={() => setTested(null)} disabled={busy !== null}>
            Armar de nuevo
          </Button>
        )}
        {pendingId ? (
          <Button variant="primary" onClick={() => onDone(pendingId)}>
            Listo
          </Button>
        ) : edited || !tested.passed ? (
          <Button variant="primary" disabled={busy !== null || !edited} onClick={() => void check()}>
            {busy === 'checking' ? 'Probando…' : 'Probar de nuevo'}
          </Button>
        ) : (
          <Button variant="primary" disabled={busy !== null} onClick={() => void save()}>
            {busy === 'saving' ? 'Guardando…' : 'Guardar módulo'}
          </Button>
        )}
      </div>
    </Group>
  );
}
