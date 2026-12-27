import { createProjectsClient } from "@daimon/core";

import { hostHeaders } from "./http";
import { LOCAL_HOST_BASE_URL } from "../voice/endpoints";

// El contrato de Proyectos vive en el core (`packages/core/src/projects.ts`), el mismo que usa el
// teléfono; acá se lo ata al host de la PC con sus cabeceras. `fetch` se lee en cada pedido.
const client = createProjectsClient({
  baseUrl: LOCAL_HOST_BASE_URL,
  headers: hostHeaders,
  fetch: (url, init) => fetch(url, init),
});

export type {
  AskResult,
  ProjectAnswer,
  ProjectConversation,
  ProjectSource,
  RagCapabilities,
  RagHealth,
  RagProject,
  RagSource,
  RagStatus,
  StudyKind,
  StudyOutlineNode,
  StudyQuizQuestion,
  StudyResult,
} from "@daimon/core";
export { PROJECT_SOURCE_ACCEPT, ragErrorText } from "@daimon/core";

export const listProjects = () => client.listProjects();
export const createProject = (name: string, description: string) => client.createProject(name, description);
export const listProjectSources = (projectId: string) => client.listSources(projectId);
export const getProjectRagStatus = (projectId: string) => client.ragStatus(projectId);
export const uploadProjectSource = (projectId: string, file: File) => client.uploadSource(projectId, file);
export const indexProject = (projectId: string) => client.index(projectId);
export const getRagHealth = () => client.health();
export const askProject: typeof client.ask = (...args) => client.ask(...args);
export const deleteProject = (projectId: string) => client.deleteProject(projectId);
export const listProjectAnswers = (projectId: string, conversationId: string) => client.listAnswers(projectId, conversationId);
export const listProjectConversations = () => client.listConversations();
export const deleteProjectConversation = (projectId: string, conversationId: string) =>
  client.deleteConversation(projectId, conversationId);
export const fetchProjectSourceFile = (projectId: string, sourceId: string) => client.sourceFile(projectId, sourceId);
export const deleteProjectSource = (projectId: string, sourceId: string) => client.deleteSource(projectId, sourceId);
export const studyProjectSource = (
  projectId: string,
  kind: import("@daimon/core").StudyKind,
  sourceId: string,
  model?: string,
  focus?: string,
) => client.study(projectId, kind, sourceId, model, focus);
