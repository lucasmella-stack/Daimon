import { useEffect, useRef, useState } from "react";

import { folderName } from "@daimon/core";

import { teamChoiceFor, type ModelSelectorState } from "../app/agentModels";
import { readTeamSelected } from "../app/teamChoice";
import {
  isPersonalWorkFolder,
  namedWorkFolder,
  pickWorkFolder,
  saveWorkFolder,
} from "../app/workFolder";
import {
  allowFolderUntilClose,
  isFolderAllowed,
  needsPermission,
  revokeFolder,
  useWorkPermissionVersion,
} from "../app/workPermission";
import { followsThread } from "../app/runMode";
import { isSmallTalk, type WorkIntent } from "../app/workIntent";
import type { WorkMode, WorkPermissionRequest } from "../components/chat/ChatPanel";
import type { AgentKernelApi } from "./useAgentKernel";
import { earlierRunsOf } from "../app/earlierRuns";
import { isFinished } from "../app/runStatus";
import { useProviderConnections } from "./useProviderConnections";
import { uploadAttachment } from "../app/agentAttachments";
import { photoSrc, type PhotoAttachment } from "../app/photoAttachment";

/** Lo que eligió la persona en el selector del chat; las conexiones y el Equipo los lee el hook. */
export type WorkModelSelector = Pick<ModelSelectorState, "mode" | "canUseRemoteModels" | "cloudModelId">;

/** Where the Work folder came from: picked on disk, or the project open in the editor ("Omitir"). */
export type WorkFolderSource = "picked" | "editor";

/**
 * Chat "Work" mode: the message is a coding-team job over a folder of this
 * computer. Pulled out of `ShellViews` so its `useState` calls run
 * unconditionally on every render — `ShellViews` returns early for most
 * views, and hooks declared after those returns violate the Rules of Hooks
 * the moment the active view changes (switching chat -> radar -> chat threw
 * "Rendered more hooks than during the previous render" and blanked the app,
 * since `ShellViews` has no error boundary of its own).
 *
 * `editorWorkspace` is the project open in the code editor: "Omitir" under
 * the input means "work on that one" instead of picking a folder.
 */
export function useWorkMode(
  agentKernel: AgentKernelApi,
  editorWorkspace = "",
  selector?: WorkModelSelector,
  threadEpoch = 0,
): WorkMode {
  const connections = useProviderConnections();
  // Un solo chat: no hay selector. La carpeta se adjunta como un archivo y arranca vacía en cada
  // chat; con carpeta, el pedido es trabajo ahí. El selector abre donde estaba la última.
  const [pickedFolder, setPickedFolder] = useState<string | null>(null);
  const [useEditorProject, setUseEditorProject] = useState(false);
  // La persona corrigió el chip (consulta o cambio) para el pedido que está escribiendo.
  const [intentOverride, setIntentOverride] = useState<WorkIntent | null>(null);
  // Runs started from this composer, with the chat they belong to: they stay visible after
  // finishing. A run that was already over before (yesterday's cancelled test) is not "active".
  const startedHere = useRef(new Map<string, number>());
  // El hilo de Work de este chat (#19): la sesión de código en la que siguen los pedidos, como
  // en Claude. Un chat nuevo o elegido (`threadEpoch`) empieza otro.
  const [thread, setThread] = useState<{ epoch: number; sessionId: string | null }>({ epoch: threadEpoch, sessionId: null });
  const threadSession = thread.epoch === threadEpoch ? thread.sessionId : null;
  const startedInThisChat = new Set(
    [...startedHere.current].filter(([, epoch]) => epoch === threadEpoch).map(([id]) => id),
  );
  const activeRun = isVisibleRun(agentKernel.activeRun, startedInThisChat) ? agentKernel.activeRun : null;

  const pickFolder = async () => {
    const picked = await pickWorkFolder();
    if (!picked) return;
    setPickedFolder(picked);
    setUseEditorProject(false);
    saveWorkFolder(picked);
  };

  // El pedido que espera el permiso (#20): se pregunta al mandarlo, no minutos después.
  const [permissionRequest, setPermissionRequest] = useState<WorkPermissionRequest | null>(null);
  // La foto de cada pedido, para dibujarla arriba de su globo (16/12: se mandaba pero no se veía).
  // Vive mientras la app esté abierta: el host guarda el adjunto, no una vista previa.
  const photoByAttachment = useRef(new Map<string, string>());
  const [runPhotos, setRunPhotos] = useState<Readonly<Record<string, string>>>({});
  useWorkPermissionVersion();

  const start = (objective: string, folder: string, intent: WorkIntent, allowed: boolean, attachmentIds: string[] = []) =>
    agentKernel
      .startCodingTeam(
        objective,
        folder,
        attachmentIds,
        selector ? teamChoiceFor({ ...selector, connections, team: readTeamSelected() }) : undefined,
        // Una consulta va por el modo Consulta (un agente lee y contesta). Un cambio ya permitido
        // (o con el permiso apagado en Ajustes) va en Auto: el host no vuelve a preguntar.
        // Un saludo no es ni una cosa ni la otra: lo contesta el modelo sin leer el repo. Tampoco
        // una pregunta que sólo señala lo que se venía hablando en el hilo («¿por?»).
        intent === "ask"
          ? isSmallTalk(objective) || followsThread(objective, threadSession !== null)
            ? "talk"
            : "ask"
          : allowed
            ? "auto"
            : undefined,
        { sessionId: threadSession },
      )
      .then((run) => {
        if (run?.id) startedHere.current.set(run.id, threadEpoch);
        const shown = attachmentIds.map((id) => photoByAttachment.current.get(id)).find(Boolean);
        if (run?.id && shown) setRunPhotos((current) => ({ ...current, [run.id]: shown }));
        if (run?.sessionId) setThread({ epoch: threadEpoch, sessionId: run.sessionId });
        setIntentOverride(null);
      });

  const answerPermission = (answer: "once" | "always" | "no") => {
    const request = permissionRequest;
    setPermissionRequest(null);
    if (!request || answer === "no") return Promise.resolve();
    if (answer === "always") allowFolderUntilClose(request.folder);
    return start(request.objective, request.folder, "change", true, request.attachmentIds ?? []);
  };

  // Un chat nuevo suelta la carpeta adjunta, como suelta la foto.
  const [folderEpoch, setFolderEpoch] = useState(threadEpoch);
  if (folderEpoch !== threadEpoch) {
    setFolderEpoch(threadEpoch);
    setPickedFolder(null);
    setUseEditorProject(false);
  }

  const editorProject = editorWorkspace.trim() || null;
  const folder = pickedFolder ?? (useEditorProject ? editorProject : null);

  // Si la carpeta es personal (Descargas, fotos…): ahí se busca lo pedido, sin permiso para escribir
  //. Lo decide el host; se pregunta una vez por carpeta.
  const personalChecks = useRef(new Map<string, Promise<boolean>>());
  const personalFor = (path: string) => {
    let check = personalChecks.current.get(path);
    if (!check) {
      check = isPersonalWorkFolder(path);
      personalChecks.current.set(path, check);
    }
    return check;
  };
  const [personal, setPersonal] = useState<{ folder: string; personal: boolean } | null>(null);
  useEffect(() => {
    if (!folder) return;
    let current = true;
    void personalFor(folder).then((answer) => {
      if (current) setPersonal({ folder, personal: answer });
    });
    return () => {
      current = false;
    };
    // `personalFor` lee una ref: la carpeta es lo único que cambia la respuesta.
  }, [folder]);
  const folderSource: WorkFolderSource | null = pickedFolder ? "picked" : folder ? "editor" : null;
  // El pedido fue a la carpeta que nombró y no a la elegida: se avisa en una línea.
  const [folderNotice, setFolderNotice] = useState<string | null>(null);

  return {
    mode: folder ? "work" : "chat",
    folder,
    folderSource,
    onPickFolder: () => void pickFolder(),
    // Only remembered as a flag: the editor project is whatever is open there now.
    onSkipFolder: () => setUseEditorProject(true),
    onClearFolder: () => {
      setPickedFolder(null);
      setUseEditorProject(false);
      saveWorkFolder(null);
    },
    // El modelo es el del selector del chat, como en el Editor: sin pasarlo, el host caía a la
    // etiqueta «peón» (local) aunque la persona hubiera elegido la nube.
    folderIsPersonal: personal?.folder === folder ? personal.personal : false,
    folderNotice,
    onStartWork: async (objective, chosen, intent, photo) => {
      // La foto va como adjunto de la corrida, como en el Editor: el agente la recibe descrita (16/12).
      const attachmentIds = photo ? [(await uploadAttachment(photoFile(photo))).id] : [];
      if (photo) photoByAttachment.current.set(attachmentIds[0]!, photoSrc(photo));
      // «buscá en descargas» con otra carpeta elegida: va a la que se le dijo, sin tocar la elegida.
      const named = await namedWorkFolder(chosen, objective);
      const folder = named ?? chosen;
      setFolderNotice(
        named ? `Fui a ${folderName(named)}, como pediste; la carpeta elegida sigue siendo ${folderName(chosen)}.` : null,
      );
      if (intent !== "ask" && (await personalFor(folder))) intent = "ask";
      if (intent !== "ask" && needsPermission(folder)) {
        setPermissionRequest({ objective, folder, ...(attachmentIds.length ? { attachmentIds } : {}) });
        // La corrección del chip ya se usó para este pedido.
        setIntentOverride(null);
        return Promise.resolve();
      }
      return start(objective, folder, intent, intent !== "ask", attachmentIds);
    },
    permissionRequest,
    onAnswerPermission: (answer) => answerPermission(answer),
    allowedFolder: folder && isFolderAllowed(folder) ? folder : null,
    onRevokeFolder: () => {
      if (folder) revokeFolder(folder);
    },
    intentOverride,
    onIntentOverride: setIntentOverride,
    runTasks: agentKernel.runTasks,
    runPhotos,
    activeRun,
    earlierRuns: activeRun ? earlierRunsOf(agentKernel.runs, activeRun.sessionId, activeRun.id) : [],
    phaseLabel: agentKernel.phaseLabel,
    pendingApprovals: agentKernel.pendingApprovals,
    artifacts: agentKernel.artifacts,
    onRunCommand: agentKernel.runCommand,
  };
}

/** Live runs always show; finished ones only if they were started from this composer. */
export function isVisibleRun(run: { id: string; status: string } | null, startedHere: Set<string>): boolean {
  if (!run) return false;
  return !isFinished(run.status) || startedHere.has(run.id);
}

/** La foto de la caja, como archivo para subirla al contexto del agente. */
export function photoFile(photo: PhotoAttachment): File {
  const bytes = Uint8Array.from(atob(photo.base64), (char) => char.charCodeAt(0));
  const extension = photo.mime.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return new File([bytes], `foto.${extension}`, { type: photo.mime });
}
