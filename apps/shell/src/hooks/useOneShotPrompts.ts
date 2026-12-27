import { useCallback } from "react";

import { authHeaders } from "../app/auth";
import type { AuthSession } from "../app/auth";
import type { PromptVariant } from "../app/identity";
import { logger } from "../app/logger";
import { privateContextField, systemPromptFor } from "../app/profile";
import { daimonKeyHeaders } from "../app/remote";
import type { ChatRoutingMode } from "../app/chat/payload";

interface OneShotRequest {
  systemPromptKind: PromptVariant;
  userContent: string;
  temperature: number;
  maxTokens: number;
  /** `false` = sin módulos de conocimiento: el host no consulta al experto ni suma su texto. */
  knowledge?: boolean;
  /** `false`: el host no guarda el turno en misMEM (preguntas sobre la app, no sobre la persona). */
  remember?: boolean;
}

interface UseOneShotPromptsOptions {
  authSession: AuthSession | null;
  baseUrl: string;
  model: string;
  localModelId: string;
  /** Undefined when remote models are not usable, mirroring the chat payload. */
  cloudModelId: string | undefined;
  routingMode: ChatRoutingMode;
}

export interface OneShotPromptsApi {
  runAutomationPrompt: (prompt: string) => Promise<string | null>;
  /** La ayuda de Daimon: explica lo que la persona señaló. `null` si el modelo no contestó. */
  askHelp: (question: string) => Promise<string | null>;
}

/**
 * One-off LLM calls that live OUTSIDE the chat history: editor code ideas and
 * automation runs. Both share the same completion request, differing only in
 * persona prompt, sampling and whether the answer is spoken.
 */
export function useOneShotPrompts({
  authSession,
  baseUrl,
  model,
  localModelId,
  cloudModelId,
  routingMode,
}: UseOneShotPromptsOptions): OneShotPromptsApi {
  const requestCompletion = useCallback(
    async ({ systemPromptKind, userContent, temperature, maxTokens, knowledge, remember }: OneShotRequest): Promise<string | null> => {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        // La key va aparte de la sesión: el host la exige aunque el login sea local.
        headers: { "Content-Type": "application/json", ...authHeaders(authSession), ...daimonKeyHeaders() },
        body: JSON.stringify({
          model,
          local_model: localModelId,
          cloud_model: cloudModelId,
          routing_mode: routingMode,
          ...privateContextField(),
          messages: [
            {
              role: "system",
              content: systemPromptFor(systemPromptKind),
            },
            { role: "user", content: userContent },
          ],
          stream: false,
          temperature,
          max_tokens: maxTokens,
          ...(knowledge === false ? { knowledge: false } : {}),
          ...(remember === false ? { remember: false } : {}),
        }),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return data.choices?.[0]?.message?.content?.trim() ?? null;
    },
    [authSession, baseUrl, cloudModelId, localModelId, model, routingMode],
  );

  // Ejecutor de automatizaciones: una llamada suelta al LLM con salida corta.
  const runAutomationPrompt = useCallback(
    async (prompt: string): Promise<string | null> => {
      try {
        return await requestCompletion({
          systemPromptKind: "automation",
          userContent: prompt,
          temperature: 0.4,
          maxTokens: 220,
        });
      } catch {
        return null;
      }
    },
    [requestCompletion],
  );

  const askHelp = useCallback(
    async (question: string): Promise<string | null> => {
      try {
        // Sin módulos: la pregunta es sobre la app, y con ellos (la palabra "Daimon"
        // trae el módulo daimon y su experto) tardaba 35 s en la nube y 72 s en local,
        // contra 4 s y 25 s sin ellos (medido el 30/9). El margen de tokens es para el
        // razonamiento de la nube: con 260 cortaba la respuesta en "Ese botón te".
        return await requestCompletion({
          systemPromptKind: "help",
          userContent: question,
          temperature: 0.3,
          maxTokens: 1200,
          knowledge: false,
          remember: false,
        });
      } catch (err) {
        logger.error("La ayuda no pudo preguntarle al modelo:", err);
        return null;
      }
    },
    [requestCompletion],
  );

  return { runAutomationPrompt, askHelp };
}
