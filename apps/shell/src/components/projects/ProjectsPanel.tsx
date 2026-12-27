import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconFolderPlus } from "@tabler/icons-react";

import { errorText, messageOf } from "../../app/errorText";
import {
  askProject,
  createProject,
  deleteProject,
  deleteProjectSource,
  fetchProjectSourceFile,
  listProjectAnswers,
  getProjectRagStatus,
  indexProject,
  listProjects,
  listProjectSources,
  ragErrorText,
  uploadProjectSource,
  type ProjectSource,
  type RagProject,
  type RagStatus,
} from "../../app/projectsApi";
import {
  clearProjectChatTarget,
  refreshProjectConversations,
  setOpenProjectChat,
  useProjectChatTarget,
} from "../../app/projectConversations";
import { ProjectConversation } from "./ProjectConversation";
import { ProjectsAside } from "./ProjectsAside";
import { ProjectsHeader, type ProjectsMode } from "./ProjectsHeader";
import {
  ASIDE_COLLAPSED_KEY,
  isSupportedSource,
  newConversationId,
  projectSummary,
  turnFromAnswer,
  waitForIndexJob,
  type Turn,
} from "./projectsHelpers";
import { StudyPane } from "./StudyPane";
import { SourceViewer, type OpenSource } from "./SourceViewer";

/**
 * Proyectos con la disposición de MonkeyGrab (localOllamaRAG): a la izquierda
 * los proyectos y su colección de documentos, a la derecha una charla con el
 * proyecto y sus citas. Las piezas son las de Daimon (caja de composición,
 * burbujas, confirmaciones), así que se ve y se usa como el resto de la app.
 */
export function ProjectsPanel({
  modelSelect,
  model,
  idleAction,
  modelLabel,
  describeModel,
}: {
  /** El mismo selector de modelo del chat, para elegir quién redacta la respuesta. */
  modelSelect?: ReactNode;
  /** El modelo elegido en el selector (local o de nube); sin él, el que tenga configurado MonkeyGrab. */
  model?: string;
  /** Lo que ocupa el lugar de Enviar con la caja vacía: la cara de Daimon, como en el chat. */
  idleAction?: ReactNode;
  /** Nombre legible del modelo elegido, para decir debajo de cada respuesta quién la escribió. */
  modelLabel?: string;
  /** Nombre legible y si es de la nube, para el modelo guardado en las respuestas del historial. */
  describeModel?: (modelId: string) => { label: string; cloud: boolean };
} = {}) {
  const [projects, setProjects] = useState<RagProject[]>([]);
  // Hasta la primera lista no se sabe si hay proyectos: sin esto se veía un
  // instante «Creá el primer proyecto» al abrir un chat desde Recientes.
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  // El chat abierto en el proyecto; null es uno nuevo, que nace al preguntar.
  const [conversationId, setConversationId] = useState<string | null>(null);
  // El chat que debe quedar abierto cuando cargue el proyecto que se acaba de elegir.
  const pendingConversation = useRef<string | null>(null);
  // El chat cuyas preguntas ya están en pantalla: el que nace al preguntar no se recarga.
  const shownConversation = useRef<string | null>(null);
  const chatTarget = useProjectChatTarget();
  const [sources, setSources] = useState<ProjectSource[]>([]);
  const [ragStatus, setRagStatus] = useState<RagStatus | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [newName, setNewName] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ProjectsMode>("rag");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewer, setViewer] = useState<OpenSource | null>(null);
  // El efecto de cambio de proyecto no debe volver a correr porque el padre cree
  // otra función en cada render: se lee la última por esta ref.
  const describeModelRef = useRef(describeModel);
  useEffect(() => {
    describeModelRef.current = describeModel;
  });
  // Entre abrir un proyecto y tener su estado: nada de «vacío» ni «sin índice» inventados.
  const [projectLoading, setProjectLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  // Parar la respuesta en curso, como el botón de stop de MonkeyGrab.
  const askAbort = useRef<AbortController | null>(null);
  // El blob vive hasta que se cierra o se cambia de documento: así no se acumulan en memoria.
  const viewerUrl = useRef<string | null>(null);
  // Cada apertura cuenta: si llegan dos descargas, sólo la última crea su blob.
  const viewerRequest = useRef(0);
  // Invalidates an in-flight `askProject` stream when the user switches
  // project before it resolves: its tokens and closing result would
  // otherwise land under the newly selected project.
  const askGeneration = useRef(0);
  // Same idea for `loadProject` and the index poll: a late response from the
  // previously selected project must not overwrite the new one's state.
  const projectGeneration = useRef(0);

  const activeProject = projects.find((project) => project.id === activeId) ?? null;

  const loadProjects = useCallback(async () => {
    setError(null);
    try {
      const result = await listProjects();
      setProjects(result.projects);
      setActiveId((current) =>
        current && result.projects.some((project) => project.id === current)
          ? current
          : result.projects[0]?.id ?? null,
      );
    } catch (cause) {
      setError(messageOf(cause, "No se pudieron cargar los proyectos"));
    } finally {
      setProjectsLoaded(true);
    }
  }, []);

  const loadProject = useCallback(async (projectId: string, generation: number): Promise<RagStatus | null> => {
    setError(null);
    try {
      // Los documentos se pintan en cuanto llegan: el estado tarda ~2 s más
      // (el host sondea la salud de MonkeyGrab) y esperarlo dejaba la colección
      // en «0 docs» como si el proyecto estuviera vacío.
      const sourcesShown = listProjectSources(projectId).then((sourceResult) => {
        if (generation === projectGeneration.current) setSources(sourceResult.sources);
      });
      const [status] = await Promise.all([getProjectRagStatus(projectId), sourcesShown]);
      if (generation !== projectGeneration.current) return null;
      setRagStatus(status);
      setProjectLoading(false);
      return status;
    } catch (cause) {
      if (generation !== projectGeneration.current) return null;
      setError(messageOf(cause, "No se pudo abrir el proyecto"));
      setProjectLoading(false);
      return null;
    }
  }, []);

  const closeViewer = useCallback(() => {
    // Una descarga que aún no llegó ya no debe abrir nada.
    viewerRequest.current += 1;
    if (viewerUrl.current) URL.revokeObjectURL(viewerUrl.current);
    viewerUrl.current = null;
    setViewer(null);
  }, []);

  // Espera a que termine el indexado en curso y recarga. Si falló, el motivo lo
  // muestra el pie de la colección desde el estado: así se ve igual al volver
  // al proyecto más tarde, y no aparece repetido en dos sitios.
  const finishIndex = useCallback(async (projectId: string, generation: number) => {
    const stale = () => generation !== projectGeneration.current;
    const status = await waitForIndexJob(projectId, { isStale: stale });
    if (!status || stale()) return;
    await Promise.all([loadProject(projectId, generation), loadProjects()]);
    if (stale()) return;
    setRagStatus(status);
  }, [loadProject, loadProjects]);

  // Un indexado largo sigue en el host aunque la vista se haya ido a otro
  // proyecto: al volver se retoma su seguimiento, para que el botón no permita
  // lanzar otro encima y el estado pase solo a "listo".
  const followRunningIndex = useCallback(async (projectId: string, generation: number) => {
    const stale = () => generation !== projectGeneration.current;
    setBusy("index");
    try {
      await finishIndex(projectId, generation);
    } catch (cause) {
      if (stale()) return;
      setError(messageOf(cause, "No se pudo seguir el indexado"));
    } finally {
      if (!stale()) setBusy(null);
    }
  }, [finishIndex]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    const generation = ++projectGeneration.current;
    askGeneration.current += 1;
    // Al cambiar de proyecto hay que liberar todo `busy` ligado al proyecto
    // anterior (ask/upload/index): sus flujos quedan obsoletos por la nueva
    // generación y no limpian en su `finally` porque `stale()` es true. Sin
    // esto el panel queda deshabilitado para siempre (issue #198).
    setBusy((current) =>
      current === "ask" || current === "upload" || current === "index" ? null : current,
    );
    setTurns([]);
    setConversationId(pendingConversation.current);
    pendingConversation.current = null;
    // La respuesta que se estaba escribiendo era del proyecto anterior: se corta.
    askAbort.current?.abort();
    closeViewer();
    // Sin esto, mientras carga el nuevo se veían (y se podían borrar) los
    // documentos del anterior, y el botón de preguntar seguía su índice.
    setSources([]);
    setRagStatus(null);
    setProjectLoading(Boolean(activeId));
    if (activeId) {
      void loadProject(activeId, generation).then((status) => {
        const job = status?.latest_job?.status;
        if (job === 'queued' || job === 'running') void followRunningIndex(activeId, generation);
      });
    }
  }, [activeId, loadProject, followRunningIndex, closeViewer]);

  // Otro chat del mismo proyecto (o uno nuevo): se corta lo que se estaba
  // respondiendo y se pintan sus preguntas guardadas.
  useEffect(() => {
    setOpenProjectChat(activeId ? { projectId: activeId, conversationId } : null);
    if (!activeId || conversationId === shownConversation.current) return;
    shownConversation.current = conversationId;
    const generation = ++askGeneration.current;
    askAbort.current?.abort();
    setBusy((current) => (current === "ask" ? null : current));
    setTurns([]);
    setError(null);
    if (!conversationId) return;
    void listProjectAnswers(activeId, conversationId).then(({ answers }) => {
      if (generation !== askGeneration.current) return;
      setTurns(answers.map((past) => turnFromAnswer(past, describeModelRef.current)));
    }, (cause) => {
      if (generation === askGeneration.current) setError(`No pude cargar ese chat: ${errorText(cause)}`);
    });
  }, [activeId, conversationId]);

  useEffect(() => () => setOpenProjectChat(null), []);

  const openChat = useCallback((projectId: string, chatId: string | null) => {
    if (projectId === activeId) {
      setConversationId(chatId);
      return;
    }
    pendingConversation.current = chatId;
    setActiveId(projectId);
  }, [activeId]);

  // Recientes pide abrir un chat de proyecto: se atiende una vez.
  useEffect(() => {
    if (!chatTarget) return;
    clearProjectChatTarget();
    openChat(chatTarget.projectId, chatTarget.conversationId);
  }, [chatTarget, openChat]);

  // Plegar la columna deja la charla y el visor con todo el ancho, como la barra lateral de Daimon.
  const [asideCollapsed, setAsideCollapsed] = useState(() => localStorage.getItem(ASIDE_COLLAPSED_KEY) === '1');
  /**
   * Con el documento al costado de la charla la columna se corre para dejarles el ancho, como en
   * MonkeyGrab; vuelve sola al cerrar el documento, o antes con el botón del encabezado.
   */
  const [asideOverSplit, setAsideOverSplit] = useState(false);
  const asideHidden = asideCollapsed || (viewer?.mode === "split" && !asideOverSplit);
  const saveCollapsed = (collapsed: boolean) => {
    setAsideCollapsed(collapsed);
    localStorage.setItem(ASIDE_COLLAPSED_KEY, collapsed ? '1' : '0');
  };
  const toggleAside = () => {
    if (viewer?.mode !== "split") {
      saveCollapsed(!asideCollapsed);
      return;
    }
    // Con el documento al costado, plegada o corrida es lo mismo a la vista: un clic tiene que traerla
    // aunque estuviera plegada, si no el primero sólo cambiaba la preferencia y no se veía nada.
    if (asideHidden) {
      if (asideCollapsed) saveCollapsed(false);
      setAsideOverSplit(true);
    } else {
      setAsideOverSplit(false);
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setBusy("create");
    setError(null);
    try {
      const project = await createProject(name, "");
      setNewName("");
      await loadProjects();
      setActiveId(project.id);
    } catch (cause) {
      setError(messageOf(cause, "No se pudo crear el proyecto"));
    } finally {
      // Sólo el busy propio: un indexado en curso no se da por terminado.
      setBusy((current) => (current === "create" ? null : current));
    }
  };

  const handleUpload = async (files: File[]) => {
    if (!activeId) return;
    const accepted = files.filter((file) => isSupportedSource(file.name));
    if (accepted.length !== files.length) {
      setError("Por ahora Proyectos admite PDF, TXT o Markdown. Otros formatos todavía no se indexan.");
      return;
    }
    if (accepted.length === 0) return;
    const generation = projectGeneration.current;
    const stale = () => generation !== projectGeneration.current;
    setBusy("upload");
    setError(null);
    const failed: string[] = [];
    try {
      for (const [index, file] of accepted.entries()) {
        setUploadProgress({ done: index, total: accepted.length });
        // Uno que falla no deja a los demás subidos pero invisibles y sin indexar.
        await uploadProjectSource(activeId, file).catch((cause: unknown) => failed.push(`${file.name} (${errorText(cause)})`));
      }
      setUploadProgress(null);
      // Cada recarga del proyecto limpia el aviso: se repone después de cada una.
      const tellFailed = () => {
        if (failed.length > 0 && !stale()) setError(`No se pudo cargar ${failed.join(", ")}`);
      };
      tellFailed();
      if (failed.length === accepted.length) return;
      // Claude-like project knowledge: once content lands it becomes usable,
      // without forcing the user through a second, easy-to-miss indexing step.
      await indexProject(activeId);
      // Con varios PDF el indexado tarda minutos: la colección (y el recuento de
      // la lista) los muestran ya, con el trabajo en curso, en vez de esperar.
      await Promise.all([loadProject(activeId, generation), loadProjects()]);
      tellFailed();
      await finishIndex(activeId, generation);
      tellFailed();
    } catch (cause) {
      if (stale()) return;
      const reason = messageOf(cause, "No se pudieron cargar los archivos");
      setError(failed.length > 0 ? `${reason}. Tampoco se pudo cargar ${failed.join(", ")}` : reason);
    } finally {
      if (!stale()) setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleIndex = async () => {
    if (!activeId) return;
    const generation = projectGeneration.current;
    const stale = () => generation !== projectGeneration.current;
    setBusy("index");
    setError(null);
    try {
      await indexProject(activeId);
      // El estado nuevo (trabajo en cola) reemplaza ya el error del indexado anterior.
      await loadProject(activeId, generation);
      await finishIndex(activeId, generation);
    } catch (cause) {
      if (stale()) return;
      setError(messageOf(cause, "No se pudo indexar el proyecto"));
    } finally {
      if (!stale()) setBusy(null);
    }
  };

  const runAsk = async () => {
    const question = draft.trim();
    // Enter llama a requestSubmit(), que no mira si el botón está deshabilitado:
    // sin esta guarda, una segunda pregunta pisaba la que se estaba escribiendo.
    if (!activeId || !question || busy !== null || !ragStatus?.ready || sources.length === 0) return;
    let chatId = conversationId;
    if (!chatId) {
      chatId = newConversationId();
      shownConversation.current = chatId;
      setConversationId(chatId);
    }
    const generation = ++askGeneration.current;
    const turnId = `t${generation}`;
    const patch = (change: Partial<Turn>) => {
      if (askGeneration.current !== generation) return;
      setTurns((current) => current.map((turn) => (turn.id === turnId ? { ...turn, ...change } : turn)));
    };
    setBusy("ask");
    setError(null);
    setDraft("");
    const generator = modelLabel ? { label: modelLabel, cloud: Boolean(model) && model !== "local" } : null;
    setTurns((current) => [...current, { id: turnId, question, answer: "", result: null, error: null, generator }]);
    const controller = new AbortController();
    askAbort.current = controller;
    try {
      const result = await askProject(activeId, question, (token) => {
        if (askGeneration.current !== generation) return;
        setTurns((current) => current.map((turn) => (turn.id === turnId ? { ...turn, answer: turn.answer + token } : turn)));
      }, model, controller.signal, chatId);
      patch({ result });
    } catch (cause) {
      if (controller.signal.aborted) patch({ stopped: true });
      else patch({ error: cause instanceof Error ? ragErrorText(cause.message) : "No se pudo consultar el proyecto" });
    } finally {
      if (askAbort.current === controller) askAbort.current = null;
      if (askGeneration.current === generation) setBusy(null);
      // La primera respuesta crea el chat en el host: Recientes ya puede listarlo.
      void refreshProjectConversations();
    }
  };

  const stopAsk = () => askAbort.current?.abort();

  // Al salir de la vista, el último documento abierto no se queda en memoria.
  useEffect(() => () => {
    if (viewerUrl.current) URL.revokeObjectURL(viewerUrl.current);
  }, []);

  const openSource = async (sourceId: string, name: string, page: number, mode: OpenSource["mode"]) => {
    if (!activeId) return;
    setAsideOverSplit(false);
    // Otra página del documento ya abierto: sólo se mueve el visor.
    if (viewer?.sourceId === sourceId && viewer.url) {
      setViewer({ ...viewer, page, mode });
      return;
    }
    if (viewerUrl.current) URL.revokeObjectURL(viewerUrl.current);
    viewerUrl.current = null;
    setViewer({ sourceId, name, page, url: null, error: null, mode });
    const request = ++viewerRequest.current;
    try {
      const blob = await fetchProjectSourceFile(activeId, sourceId);
      if (request !== viewerRequest.current) return;
      // Texto y Markdown se leen aquí y se muestran formateados; el PDF va al visor del navegador.
      const text = blob.type.startsWith("text/") ? await blob.text() : null;
      if (request !== viewerRequest.current) return;
      const url = URL.createObjectURL(blob);
      viewerUrl.current = url;
      setViewer((current) => (current?.sourceId === sourceId ? { ...current, url, text } : current));
    } catch (cause) {
      if (request !== viewerRequest.current) return;
      const message = messageOf(cause, "No se pudo abrir el documento");
      setViewer((current) => (current?.sourceId === sourceId ? { ...current, error: message } : current));
    }
  };

  const handleAsk = (event: React.FormEvent) => {
    event.preventDefault();
    void runAsk();
  };

  // Como en MonkeyGrab, quitar un documento deja el índice al día: con fuentes
  // restantes se reindexa solo; sin ninguna, el índice viejo queda hasta subir otra.
  const handleDeleteSource = async (source: ProjectSource) => {
    if (!activeId) return;
    const generation = projectGeneration.current;
    const stale = () => generation !== projectGeneration.current;
    setBusy("index");
    setError(null);
    try {
      await deleteProjectSource(activeId, source.id);
      const remaining = sources.filter((item) => item.id !== source.id);
      setSources(remaining);
      if (remaining.length > 0) {
        await indexProject(activeId);
        await loadProject(activeId, generation);
        await finishIndex(activeId, generation);
      } else {
        await Promise.all([loadProject(activeId, generation), loadProjects()]);
      }
    } catch (cause) {
      if (stale()) return;
      setError(messageOf(cause, "No se pudo quitar el documento"));
    } finally {
      if (!stale()) setBusy(null);
    }
  };

  // La confirmación vive ahora en el `ConfirmButton` de la cabecera: sin
  // `onUndo`, la acción se aplaza hasta el final de la ventana de deshacer.
  // El borrado corre al vencer la ventana de deshacer: para entonces la persona
  // puede estar en otro proyecto, así que se borra el que se pidió y sólo se
  // la saca de él si sigue ahí.
  const handleDelete = async (projectId: string) => {
    try {
      await deleteProject(projectId);
      setActiveId((current) => (current === projectId ? null : current));
      await loadProjects();
      void refreshProjectConversations();
    } catch (cause) {
      setError(messageOf(cause, "No se pudo eliminar el proyecto"));
    }
  };

  // La respuesta llega token a token: la charla acompaña al último turno.
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [turns]);

  const indexing = ragStatus?.latest_job?.status === 'queued' || ragStatus?.latest_job?.status === 'running';
  // Sin fuentes el último índice sigue en disco (quitar no lo borra): no se
  // le pregunta a documentos que ya no están en la colección.
  const canAsk = busy === null && Boolean(ragStatus?.ready) && sources.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      {/* Plegada, la columna se va entera (como en MonkeyGrab): el botón para volver está en el encabezado. */}
      <ProjectsAside
        hidden={asideHidden}
        projects={projects}
        projectsLoaded={projectsLoaded}
        activeId={activeId}
        activeProject={activeProject}
        ragStatus={ragStatus}
        sources={sources}
        projectLoading={projectLoading}
        busy={busy}
        indexing={indexing}
        uploadProgress={uploadProgress}
        newName={newName}
        onNewNameChange={setNewName}
        onCreate={handleCreate}
        onOpenProject={(projectId) => openChat(projectId, null)}
        onDeleteProject={(projectId) => void handleDelete(projectId)}
        onOpenSource={(source) => void openSource(source.id, source.original_name, 1, "full")}
        onDeleteSource={(source) => void handleDeleteSource(source)}
        onUpload={(files) => void handleUpload(files)}
        onIndex={() => void handleIndex()}
        fileRef={fileRef}
      />

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ProjectsHeader
          asideOpen={!asideHidden}
          onToggleAside={toggleAside}
          title={activeProject?.name ?? "Proyectos"}
          detail={activeProject ? projectSummary(activeProject, ragStatus) : undefined}
          onNewChat={activeId && mode === "rag" ? () => openChat(activeId, null) : undefined}
          canStartNew={turns.length > 0}
          mode={activeId ? mode : undefined}
          onModeChange={setMode}
        />
        {!activeProject && !projectsLoaded ? null : !activeProject ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-4 sm:px-6">
            {error && (
              <div role="alert" className="mx-auto mb-4 max-w-4xl rounded-xl border border-rose-400/30 bg-rose-400/8 p-3 text-sm text-rose-300">
                {error}
              </div>
            )}
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center px-4 text-center">
              <div className="mb-5 rounded-2xl border border-edge bg-surface-raised/60 p-4 text-(--color-brand)">
                <IconFolderPlus size={30} stroke={1.5} />
              </div>
              <h2 className="font-display text-2xl font-semibold text-ink">Trabajá con tu propio conocimiento</h2>
              <p className="mt-2 max-w-lg text-sm leading-6 text-ink-muted">
                Cada proyecto reúne documentos, genera un índice local y devuelve respuestas con la fuente exacta.
              </p>
              <form onSubmit={handleCreate} className="mt-6 flex w-full max-w-md gap-2 rounded-2xl border border-edge bg-surface-raised/55 p-2">
                <input
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder="Nombre del proyecto"
                  aria-label="Nombre del proyecto"
                  className="min-w-0 flex-1 bg-transparent px-2 text-sm text-ink outline-none"
                />
                <button
                  type="submit"
                  disabled={busy === "create" || !newName.trim()}
                  className="rounded-xl bg-(--color-brand) px-4 py-2 text-xs font-semibold text-black disabled:opacity-40"
                >
                  {busy === "create" ? "Creando…" : "Crear proyecto"}
                </button>
              </form>
              <p className="mt-3 text-xs text-ink-faint">Local y privado · PDF/TXT/Markdown · citas verificables</p>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            {viewer && <SourceViewer source={viewer} onClose={closeViewer} />}
            {/* Con el documento a pantalla completa la charla se esconde, sin perder lo escrito. */}
            {activeId && (
              <div hidden={viewer?.mode === "full" || mode !== "study"} className="flex min-h-0 min-w-0 flex-1 flex-col">
                <StudyPane projectId={activeId} sources={sources} model={model} modelSelect={mode === "study" ? modelSelect : undefined} />
              </div>
            )}
            <ProjectConversation
              hidden={viewer?.mode === "full" || mode === "study"}
              turns={turns}
              error={error}
              ragStatus={ragStatus}
              projectLoading={projectLoading}
              hasSources={sources.length > 0}
              indexing={indexing}
              scrollRef={scrollRef}
              onOpenCitation={(sourceId, name, page) => void openSource(sourceId, name, page, "split")}
              draft={draft}
              onDraftChange={setDraft}
              onSubmit={handleAsk}
              asking={busy === "ask"}
              canAsk={canAsk}
              onStop={stopAsk}
              modelSelect={mode === "rag" ? modelSelect : undefined}
              idleAction={idleAction}
            />
          </div>
        )}
      </main>
    </div>
  );
}
