// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

import { CodeAgentPanel } from '../components/chat/CodeAgentPanel';
import { routeMessageToAgent } from '../components/chat/agentDispatch';
import { requestCommitMessage } from './commitMessage';
import { fetchJson, hostHeaders, jsonHostHeaders } from './http';

/**
 * El header `X-Daimon-Key` NO es opcional: host-rs lo exige en toda ruta que no
 * sea /health ni /api/auth/* (services/host-rs/src/auth.rs). Ninguna llamada
 * saliente lo asertaba, y así 43 `fetch()` crudos se fueron sin la key —
 * invisibles en local (sin DAIMON_API_KEY) y 401 en el móvil por Tailscale.
 * Este archivo es el guard: cada call-site del host se prueba contra el header.
 */
const API_KEY = 'test-secret-key';
const API_KEY_STORAGE_KEY = 'daimon_api_key';

type FetchCall = [input: string, init?: RequestInit];

function jsonOk(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

/** Lee un header tolerando ambas formas: objeto plano o instancia `Headers`. */
function headerValue(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  return (headers as Record<string, string>)[name];
}

function mockFetch(body: unknown = {}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => jsonOk(body));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: ReturnType<typeof vi.fn>, path: string): FetchCall[] {
  return (fetchMock.mock.calls as FetchCall[]).filter(([url]) => String(url).includes(path));
}

beforeEach(() => {
  localStorage.setItem(API_KEY_STORAGE_KEY, JSON.stringify(API_KEY));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('hostHeaders', () => {
  it('carries the shared key when one is configured', () => {
    expect(hostHeaders()['X-Daimon-Key']).toBe(API_KEY);
  });

  it('omits the key when unset, so a local-only stack stays unauthenticated', () => {
    localStorage.clear();
    expect(hostHeaders()).not.toHaveProperty('X-Daimon-Key');
  });

  it('keeps the caller headers alongside the key', () => {
    expect(jsonHostHeaders()).toMatchObject({
      'Content-Type': 'application/json',
      'X-Daimon-Key': API_KEY,
    });
  });
});

describe('outgoing host calls carry X-Daimon-Key', () => {
  it('fetchJson', async () => {
    const fetchMock = mockFetch({ ok: true });

    await fetchJson<unknown>('http://localhost:8080/v1/policy');

    expect(headerValue(callsTo(fetchMock, '/v1/policy')[0]?.[1], 'X-Daimon-Key')).toBe(API_KEY);
  });

  // El más crítico: sin key, el dispatch de tool-calling cae en 401 y el chat
  // degrada a texto plano sin que se note (routeMessageToAgent traga el error).
  it('agentDispatch → /v1/route/intent', async () => {
    const fetchMock = mockFetch({ intent: 'browser', goal: 'abrir la web' });

    await expect(routeMessageToAgent('navegá a example.com')).resolves.toEqual({
      intent: 'browser',
      goal: 'abrir la web',
    });

    const init = callsTo(fetchMock, '/v1/route/intent')[0]?.[1];
    expect(headerValue(init, 'X-Daimon-Key')).toBe(API_KEY);
    expect(headerValue(init, 'Content-Type')).toBe('application/json');
  });

  it('requestCommitMessage → /chat/completions', async () => {
    const fetchMock = mockFetch({ choices: [{ message: { content: 'feat: algo' } }] });

    await expect(requestCommitMessage('daimon-r', 'diff')).resolves.toBe('feat: algo');

    expect(headerValue(callsTo(fetchMock, '/chat/completions')[0]?.[1], 'X-Daimon-Key')).toBe(API_KEY);
  });

  it('CodeAgentPanel → /v1/code/agent', async () => {
    const fetchMock = mockFetch({ steps: [] });

    render(<CodeAgentPanel onClose={() => undefined} goal={{ text: "corré los tests", id: 1, panel: "code" }} />);

    await waitFor(() => expect(callsTo(fetchMock, '/v1/code/agent')).toHaveLength(1));
    expect(headerValue(callsTo(fetchMock, '/v1/code/agent')[0]?.[1], 'X-Daimon-Key')).toBe(API_KEY);
  });
});
