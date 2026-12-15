/* ============================================================
 * EasyTex V0.4 — AI Research Copilot end-to-end workflow tests.
 *
 * Complements the peer suites (ai-routes / ai-chat / ai-writing-api /
 * ai-compile-assist / ai-security / provider & module tests) with compact
 * cross-layer workflows through the real local service:
 *   A. Real OpenAI-compatible HTTP path via a loopback stub (config -> test
 *      connection -> streaming chat -> 401/429 classification -> abort/cancel),
 *      asserting the session key only ever travels in the Authorization header.
 *   B. PDF knowledge persistence across a real service restart on the same temp
 *      data dir (docs, PDF bytes, search hits, extraction stats, reading position,
 *      session-key non-persistence and project isolation).
 *   C. Terminology -> writing translation: extract & approve "Semantic Anchor
 *      Bank" / 语义锚点库 from a real PDF, then capture the writing prompt sent to
 *      a real HTTP stub and apply the planned candidate through trial + promotion.
 *   D. Writing through a real HTTP stub: placeholder-preserving polish with
 *      plan/trial/apply/undo, protected-content violation (52.3 -> 99.9) with no
 *      plan/patches, realtime candidate without plan, and bilingual draft.
 *
 * All temp data dirs are isolated; repo .eastex and live ports are never touched.
 * Skips cleanly with a warning when TeX Live (pdflatex) is unavailable.
 * ============================================================ */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AuthResponse } from '../shared/contracts';
import type {
  AiChatSseEvent,
  AiConfigState,
  AiEditPlan,
  AiPlanApplyResponse,
  LiteratureDocument,
  LiteratureExtractTermsResponse,
  LiteratureSearchResponse,
  LiteratureUploadResponse,
  ModelConfig,
  TermExtractionResult,
  TermRecord,
  WritingResult,
} from '../shared/aiContracts';
import { detectLatexEnvironment } from '../server/environment';
import { closeLocalService, createLocalService, listenLocalService } from '../server/app';
import { startAiStubServer, STUB_API_KEY, waitFor, type AiStubServer } from './helpers/aiStubServer';
import * as svc from './helpers/localService';
import { extractPdfText } from './helpers/pdf';
import * as vis from './helpers/visualLayout';

const AI_FIXTURES = path.resolve(import.meta.dirname, 'fixtures', 'ai');
const WRITING_MAIN = fs.readFileSync(path.join(AI_FIXTURES, 'writing-paper', 'main.tex'), 'utf8');
const KNOWLEDGE_PDF = fs.readFileSync(path.join(AI_FIXTURES, 'knowledge-paper', 'paper.pdf'));
const INJECTION_PDF = fs.readFileSync(path.join(AI_FIXTURES, 'injection-paper', 'paper.pdf'));

const WRITER_KEY = 'sk-writer-stub-key-0123456789';
const CHAT_CONFIG_ID = 'aiwf-chat-stub';
const WRITER_CONFIG_ID = 'aiwf-writer-stub';

const TARGET_PARAGRAPH_13 =
  'Open-vocabulary segmentation must transfer to unseen categories without mask annotations. In this fixture, the baseline reaches 45.5\\% mIoU on LoveDA while our method reaches 52.3\\% mIoU, as defined in Eq.~\\eqref{eq:align} and summarized in Section~\\ref{sec:method}. The Semantic Anchor Bank (SAB) provides a compact representation for class anchors.';
const TARGET_PARAGRAPH_15 =
  'We study the Semantic Anchor Bank (SAB) and the Anchor Refinement Module (ARM) under a fixed budget. Prior work \\cite{smith2024ovs} relies on prompt learning; our approach instead refines anchors with bidirectional updates.';

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) return count;
    count += 1;
    from = index + needle.length;
  }
}

function makeConfig(id: string, name: string, endpoint: string, model: string): ModelConfig {
  const now = new Date().toISOString();
  return {
    id,
    name,
    provider: 'openai-compatible',
    endpoint,
    model,
    temperature: 0.2,
    maxTokens: 2048,
    contextWindow: 32000,
    timeoutMs: 20000,
    stream: true,
    isLocal: true,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
}

async function rawPost(ts: svc.TestService, pathname: string, bytes: Buffer, contentType: string): Promise<Response> {
  return fetch(ts.baseUrl + pathname, {
    method: 'POST',
    headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': ts.token, 'Content-Type': contentType },
    body: bytes as unknown as BodyInit,
  });
}

interface ChatSseResult {
  status: number;
  events: AiChatSseEvent[];
  raw: string;
}

function parseDataSse(raw: string): AiChatSseEvent[] {
  const events: AiChatSseEvent[] = [];
  for (const block of raw.split('\n\n')) {
    if (!block.trim()) continue;
    const dataLine = block
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith('data:'));
    if (!dataLine) continue;
    try {
      events.push(JSON.parse(dataLine.slice(5).trim()) as AiChatSseEvent);
    } catch {
      /* ignore partial / non-JSON keep-alives */
    }
  }
  return events;
}

async function chat(ts: svc.TestService, body: Record<string, unknown>, signal?: AbortSignal): Promise<ChatSseResult> {
  const res = await fetch(ts.baseUrl + '/api/ai/chat', {
    method: 'POST',
    headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': ts.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const raw = await res.text();
  return { status: res.status, events: parseDataSse(raw), raw };
}

function expectNoKeyLeak(label: string, text: string, key: string): void {
  expect(text.includes(key), label + ' must not contain the raw API key').toBe(false);
}

/* ------------------------------------------------------------------ */
/* Dynamic OpenAI-compatible stub for writing/compile-fix workflows    */
/* ------------------------------------------------------------------ */

type WriterMode = 'rewrite' | 'protected' | 'realtime';

interface WriterRequestRecord {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  body: {
    model?: string;
    stream?: boolean;
    messages?: Array<{ role: string; content: string }>;
  };
  userPrompt: string;
  textSection: string;
  legend: Array<{ token: string; raw: string }>;
}

interface WriterStub {
  endpoint: string;
  port: number;
  mode: WriterMode;
  requests: WriterRequestRecord[];
  reset: () => void;
  close: () => Promise<void>;
}

/**
 * In-test OpenAI-compatible HTTP server for writing workflows. It reads the
 * real prompt sent by the service, extracts the protected placeholders and
 * returns a structured writing JSON candidate:
 *  - rewrite:   keeps every placeholder exactly once and rewrites prose;
 *  - protected: replaces the placeholder mapped to 52.3\% with a raw 99.9\%
 *               (simulating a model that alters protected numbers);
 *  - realtime:  a different rewrite for realtime candidates.
 */
async function startWriterStub(): Promise<WriterStub> {
  const state: { mode: WriterMode; requests: WriterRequestRecord[] } = { mode: 'rewrite', requests: [] };

  const buildReply = (promptText: string, legend: Array<{ token: string; raw: string }>): string => {
    if (state.mode === 'protected') {
      const target = legend.find((entry) => entry.raw.includes('52.3')) ?? legend[0];
      if (!target) return promptText + ' 99.9\\%';
      return promptText.replace(target.token, '99.9\\%');
    }
    const pairs: Array<[RegExp, string]> =
      state.mode === 'realtime'
        ? [
            [/We study/g, 'This work examines'],
            [/under a fixed budget/g, 'under a constrained budget'],
          ]
        : [
            [/We study/g, 'We investigate'],
            [/under a fixed budget/g, 'under a constrained budget'],
            [/our approach instead/g, 'our method instead'],
            [/In this fixture, the baseline reaches/g, 'In this fixture, the baseline attains'],
            [/while our method reaches/g, 'while our method attains'],
            [/provides a compact representation/g, 'offers a compact representation'],
            [/We optimize this objective/g, 'We minimize this objective'],
            [/is updated at every iteration/g, 'is refreshed at every iteration'],
          ];
    let candidate = promptText;
    for (const [pattern, replacement] of pairs) candidate = candidate.replace(pattern, replacement);
    if (candidate === promptText) candidate = promptText + ' (stub-edited)';
    return candidate;
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const url = req.url ?? '/';
      try {
        if (req.method === 'GET' && (url === '/v1/models' || url.endsWith('/models'))) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-writer', object: 'model' }] }));
          return;
        }
        if (req.method === 'POST' && url.includes('/chat/completions')) {
          const body = JSON.parse(rawBody) as WriterRequestRecord['body'];
          const userPrompt = (body.messages ?? []).filter((message) => message.role === 'user').map((message) => message.content).join('\n');
          const textMatch = /<<<TEXT\n([\s\S]*?)\nTEXT>>>/.exec(userPrompt);
          const textSection = textMatch ? textMatch[1] : '';
          const legend: Array<{ token: string; raw: string }> = [];
          for (const match of userPrompt.matchAll(/(⟦E\d+⟧) = ([^\n]+)/g)) {
            legend.push({ token: match[1], raw: match[2].trim() });
          }
          state.requests.push({
            method: req.method ?? 'POST',
            url,
            headers: req.headers,
            rawBody,
            body,
            userPrompt,
            textSection,
            legend,
          });
          const suggestedText = buildReply(textSection, legend);
          const reply = {
            suggestedText,
            explanation: 'Stub writing reply for workflow verification.',
            changes: [{ type: 'rewrite', before: textSection.slice(0, 48), after: suggestedText.slice(0, 48), reason: 'stub edit' }],
            warnings: [],
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-aiwf-stub',
              object: 'chat.completion',
              created: Math.floor(Date.now() / 1000),
              model: body.model ?? 'stub-writer',
              choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(reply) }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 120, completion_tokens: 90, total_tokens: 210 },
            }),
          );
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'stub: not found ' + url } }));
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'stub failure: ' + (error instanceof Error ? error.message : String(error)) } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    endpoint: 'http://127.0.0.1:' + port + '/v1',
    port,
    get mode() {
      return state.mode;
    },
    set mode(value: WriterMode) {
      state.mode = value;
    },
    requests: state.requests,
    reset() {
      state.requests.length = 0;
    },
    close() {
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/* ------------------------------------------------------------------ */
/* Restartable isolated service on an explicit temp data dir           */
/* ------------------------------------------------------------------ */

async function startServiceOnDataDir(dataDir: string): Promise<svc.TestService> {
  const allowedOrigins = [svc.TEST_ORIGIN];
  const service = createLocalService({ dataDir, allowedOrigins });
  const port = await listenLocalService(service, 0);
  const baseUrl = 'http://127.0.0.1:' + port;
  const authRes = await fetch(baseUrl + '/api/auth', { method: 'POST', headers: { Origin: svc.TEST_ORIGIN } });
  if (authRes.status !== 200) {
    await closeLocalService(service);
    throw new Error('Restart service auth failed: HTTP ' + authRes.status);
  }
  const auth = (await authRes.json()) as AuthResponse;
  return { service, dataDir, baseUrl, port, token: auth.token, origin: svc.TEST_ORIGIN, allowedOrigins, auth };
}

/* ------------------------------------------------------------------ */
/* Suite bootstrap: isolated service + two loopback stubs              */
/* ------------------------------------------------------------------ */

const aiStub: AiStubServer = await startAiStubServer();
const writerStub = await startWriterStub();
const service = await svc.startTestService();
const detected = await detectLatexEnvironment({ port: service.port, allowedOrigins: service.allowedOrigins }, { force: true });
const texReady = detected.tools.pdflatex.available;
const aiReady = texReady;
if (!aiReady) {
  console.warn('[ai-workflows] SKIPPED: pdflatex is required for the writing trial/apply workflows. Detected distribution: ' + (detected.distribution ?? 'none') + '.');
  await svc.closeTestService(service);
  await aiStub.close();
  await writerStub.close();
}

const describeAi = aiReady ? describe : describe.skip;

async function configureModels(activeId: string, withKeys = true): Promise<AiConfigState> {
  const configs = [
    makeConfig(CHAT_CONFIG_ID, 'Chat stub (loopback)', aiStub.endpoint, 'stub-model'),
    makeConfig(WRITER_CONFIG_ID, 'Writing stub (loopback)', writerStub.endpoint, 'stub-writer'),
  ];
  const res = await svc.apiJson<AiConfigState>(service, '/api/ai/config', {
    method: 'PUT',
    body: { configs, activeConfigId: activeId },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (withKeys) {
    // Session keys are bound to config ids in server memory; re-establish them after a config PUT.
    const chatKey = await svc.apiJson<AiConfigState>(service, '/api/ai/keys', {
      method: 'POST',
      body: { configId: CHAT_CONFIG_ID, apiKey: STUB_API_KEY },
    });
    expect(chatKey.status, JSON.stringify(chatKey.body)).toBe(200);
    const writerKey = await svc.apiJson<AiConfigState>(service, '/api/ai/keys', {
      method: 'POST',
      body: { configId: WRITER_CONFIG_ID, apiKey: WRITER_KEY },
    });
    expect(writerKey.status, JSON.stringify(writerKey.body)).toBe(200);
    const state = await svc.apiJson<AiConfigState>(service, '/api/ai/config');
    expect(state.body.configs.find((config) => config.id === WRITER_CONFIG_ID)).toMatchObject({
      apiKeyConfigured: true,
      apiKeySource: 'session',
    });
    return state.body;
  }
  return res.body;
}

describeAi('EasyTex V0.4 AI workflows (real service + loopback HTTP stubs)', () => {
  afterAll(async () => {
    await svc.closeTestService(service);
    await aiStub.close();
    await writerStub.close();
  });

  /* ================================================================ */
  /* A. Real OpenAI-compatible HTTP path                              */
  /* ================================================================ */
  describe('A. Real OpenAI-compatible HTTP path (stub provider)', () => {
    it('tests the connection with real HTTP, streams chat start/context/delta/done, classifies 401/429 and keeps the key only in Authorization', async () => {
      // --- Model config + session key; public state never exposes the key.
      const state = await configureModels(CHAT_CONFIG_ID, false);
      const chatConfig = state.configs.find((config) => config.id === CHAT_CONFIG_ID);
      expect(chatConfig).toBeTruthy();
      expect(chatConfig?.provider).toBe('openai-compatible');
      expect(chatConfig?.endpoint).toBe(aiStub.endpoint);
      expect(chatConfig?.model).toBe('stub-model');
      expect(chatConfig?.isLocal).toBe(true); // loopback endpoints are treated as local
      expect(chatConfig?.apiKeyConfigured).toBe(false);
      expect(chatConfig?.apiKeySource).toBe('none');
      expect(state.activeConfigId).toBe(CHAT_CONFIG_ID);
      expect(state.demoMode).toBe(false);
      for (const config of state.configs) expect(Object.prototype.hasOwnProperty.call(config, 'apiKey')).toBe(false);

      const keyRes = await svc.apiJson<{ configs: Array<{ id: string; apiKeyConfigured: boolean; apiKeySource: string }> }>(
        service,
        '/api/ai/keys',
        { method: 'POST', body: { configId: CHAT_CONFIG_ID, apiKey: STUB_API_KEY } },
      );
      expect(keyRes.status).toBe(200);
      expect(keyRes.body.configs.find((config) => config.id === CHAT_CONFIG_ID)).toMatchObject({
        apiKeyConfigured: true,
        apiKeySource: 'session',
      });
      const stateAfterKey = await svc.apiJson<AiConfigState>(service, '/api/ai/config');
      expectNoKeyLeak('config state', JSON.stringify(stateAfterKey.body), STUB_API_KEY);
      expectNoKeyLeak('key endpoint response', JSON.stringify(keyRes.body), STUB_API_KEY);

      // --- Real HTTP connection test: GET {endpoint}/models with Bearer key.
      aiStub.reset();
      const testRes = await svc.apiJson<{
        ok: boolean;
        testMode: string;
        provider: string;
        model: string;
        message: string;
        latencyMs: number;
      }>(service, '/api/ai/config/test', { method: 'POST', body: { configId: CHAT_CONFIG_ID } });
      expect(testRes.status).toBe(200);
      expect(testRes.body.ok).toBe(true);
      expect(testRes.body.testMode).toBe('real-http');
      expect(testRes.body.provider).toBe('openai-compatible');
      expect(testRes.body.model).toBe('stub-model');
      expect(testRes.body.message).toContain('including stub-model');
      expect(testRes.body.latencyMs).toBeGreaterThanOrEqual(0);
      const modelsRequests = aiStub.requestsFor('/models');
      expect(modelsRequests).toHaveLength(1);
      expect(modelsRequests[0].method).toBe('GET');
      expect(modelsRequests[0].path).toBe('/v1/models');
      expect(modelsRequests[0].headers.authorization).toBe('Bearer ' + STUB_API_KEY);
      expect(modelsRequests[0].rawBody).not.toContain(STUB_API_KEY);

      // --- Project + streaming chat through the stub provider.
      const projectId = 'aiwf-chat';
      await svc.importFiles(service, projectId, [
        {
          path: 'main.tex',
          text: '\\documentclass{article}\\begin{document}\\section{Introduction}We study the Semantic Anchor Bank (SAB). Our method reaches 52.3\\% mIoU.\\end{document}',
        },
      ]);
      await svc.setProjectTrust(service, projectId, 'trusted');

      aiStub.reset();
      aiStub.setOpenAi({ kind: 'text', text: 'Stub chat answer: the project studies the Semantic Anchor Bank.' });
      const normal = await chat(service, { projectId, message: '请总结这个项目。', mode: 'chat', allowTools: false, locale: 'zh' });
      expect(normal.status).toBe(200);
      const types = normal.events.map((event) => event.type);
      expect(types[0]).toBe('start');
      expect(types).toContain('context');
      expect(types).toContain('delta');
      expect(types[types.length - 1]).toBe('done');
      expect(types).not.toContain('error');
      const startEvent = normal.events.find((event) => event.type === 'start');
      if (!startEvent || startEvent.type !== 'start') throw new Error('missing start event');
      expect(startEvent.model).toEqual({ provider: 'openai-compatible', model: 'stub-model', isTest: false, simulated: false });
      const contextEvent = normal.events.find((event) => event.type === 'context');
      if (!contextEvent || contextEvent.type !== 'context') throw new Error('missing context event');
      expect(contextEvent.bundle).toBeTruthy();
      expect(JSON.stringify(contextEvent.bundle)).toContain('main.tex');
      const deltas = normal.events.filter((event) => event.type === 'delta');
      expect(deltas.length).toBeGreaterThanOrEqual(1);
      const doneEvent = normal.events.find((event) => event.type === 'done');
      if (!doneEvent || doneEvent.type !== 'done') throw new Error('missing done event');
      expect(doneEvent.content).toBe('Stub chat answer: the project studies the Semantic Anchor Bank.');
      expect(deltas.map((event) => (event.type === 'delta' ? event.text : '')).join('')).toBe(doneEvent.content);
      expect(doneEvent.model).toEqual({ provider: 'openai-compatible', model: 'stub-model', isTest: false, simulated: false });

      const chatRequests = aiStub.requestsFor('/chat/completions');
      expect(chatRequests).toHaveLength(1);
      const chatReq = chatRequests[0];
      expect(chatReq.method).toBe('POST');
      expect(chatReq.path).toBe('/v1/chat/completions');
      expect(chatReq.headers.authorization).toBe('Bearer ' + STUB_API_KEY);
      const chatBody = (chatReq.body ?? {}) as { model?: string; stream?: boolean; messages?: Array<{ role: string; content: string }> };
      expect(chatBody.model).toBe('stub-model');
      expect(chatBody.stream).toBe(true);
      const chatMessages = chatBody.messages ?? [];
      expect(chatMessages.map((message) => message.role)).toEqual(['system', 'user']);
      expect(chatMessages[1].content).toContain('请总结这个项目。');
      // Key discipline: only the Authorization header carries the key; never bodies or SSE.
      for (const [name, value] of Object.entries(chatReq.headers)) {
        if (name.toLowerCase() === 'authorization') continue;
        expect(String(value), 'header ' + name + ' must not carry the API key').not.toContain(STUB_API_KEY);
      }
      expect(chatReq.rawBody).not.toContain(STUB_API_KEY);
      expectNoKeyLeak('chat SSE', normal.raw, STUB_API_KEY);

      // --- 401: upstream error body echoes the key; classification = auth and message is redacted.
      aiStub.reset();
      aiStub.setOpenAi({
        kind: 'error',
        status: 401,
        body: { error: { message: 'Incorrect API key provided: ' + STUB_API_KEY, type: 'invalid_request_error', code: 'invalid_api_key' } },
      });
      const auth401 = await chat(service, { projectId, message: 'hi', mode: 'chat', allowTools: false });
      expect(auth401.status).toBe(200);
      expect(auth401.events.map((event) => event.type)).not.toContain('done');
      const error401 = auth401.events.find((event) => event.type === 'error');
      if (!error401 || error401.type !== 'error') throw new Error('missing 401 error event');
      expect(error401.error.code).toBe('auth');
      expect(error401.error.status).toBe(401);
      expect(error401.error.retryable).toBe(false);
      expect(error401.error.provider).toBe('openai-compatible');
      expect(error401.error.message).toContain('[REDACTED]');
      expectNoKeyLeak('401 error event', JSON.stringify(error401), STUB_API_KEY);
      expectNoKeyLeak('401 SSE raw', auth401.raw, STUB_API_KEY);

      // --- 429: rate limit classification with retry hint and retryable flag.
      aiStub.setOpenAi({
        kind: 'error',
        status: 429,
        headers: { 'Retry-After': '2' },
        body: { error: { message: 'Rate limit reached for requests', type: 'requests', code: 'rate_limit_exceeded' } },
      });
      const rate429 = await chat(service, { projectId, message: 'hi', mode: 'chat', allowTools: false });
      const error429 = rate429.events.find((event) => event.type === 'error');
      if (!error429 || error429.type !== 'error') throw new Error('missing 429 error event');
      expect(error429.error.code).toBe('rate-limit');
      expect(error429.error.status).toBe(429);
      expect(error429.error.retryable).toBe(true);
      expect(error429.error.retryAfterMs).toBe(2000);
      expect(rate429.events.map((event) => event.type)).not.toContain('done');
      expectNoKeyLeak('429 SSE raw', rate429.raw, STUB_API_KEY);
    }, 60_000);

    it('aborts the upstream stub promptly when the client cancels a slow stream and stays responsive', async () => {
      await configureModels(CHAT_CONFIG_ID);
      const projectId = 'aiwf-chat-cancel';
      await svc.importFiles(service, projectId, [
        { path: 'main.tex', text: '\\documentclass{article}\\begin{document}Cancel test project.\\end{document}' },
      ]);
      await svc.setProjectTrust(service, projectId, 'trusted');

      aiStub.reset();
      aiStub.setOpenAi({ kind: 'text', text: 'Slow streamed answer that should be cancelled midway. '.repeat(40), chunkDelayMs: 100 });
      const controller = new AbortController();
      const startedAt = Date.now();
      const res = await fetch(service.baseUrl + '/api/ai/chat', {
        method: 'POST',
        headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': service.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, message: 'slow please', mode: 'chat', allowTools: false }),
        signal: controller.signal,
      });
      const reader = res.body?.getReader();
      if (!reader) throw new Error('chat response has no body stream');
      const decoder = new TextDecoder();
      let buffer = '';
      let sawDelta = false;
      let sawContext = false;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.includes('"type":"context"')) sawContext = true;
          if (buffer.includes('"type":"delta"')) {
            sawDelta = true;
            break; // stop reading mid-stream, then cancel like a user closing the panel
          }
        }
      } catch {
        /* aborted reads are expected */
      }
      expect(sawContext).toBe(true);
      expect(sawDelta).toBe(true);
      expect(Date.now() - startedAt).toBeLessThan(10_000);

      controller.abort();
      const abortAt = Date.now();
      await waitFor(() => Boolean(aiStub.lastRequest((request) => request.path.includes('/chat/completions'))?.aborted), 8000, 25);
      const abortLatency = Date.now() - abortAt;
      expect(abortLatency).toBeLessThan(5000);
      const slowRequests = aiStub.requestsFor('/chat/completions');
      expect(slowRequests.length).toBeGreaterThanOrEqual(1);
      expect(slowRequests[slowRequests.length - 1].aborted).toBe(true);
      expect(slowRequests[slowRequests.length - 1].headers.authorization).toBe('Bearer ' + STUB_API_KEY);

      // The service must stay responsive: health check and a new chat both complete promptly.
      const health = await svc.apiJson<{ ok: boolean }>(service, '/api/health');
      expect(health.status).toBe(200);
      expect(health.body.ok).toBe(true);
      aiStub.setOpenAi({ kind: 'text', text: 'Fast answer after cancel.' });
      const after = await chat(service, { projectId, message: 'again', mode: 'chat', allowTools: false });
      const doneAfter = after.events.find((event) => event.type === 'done');
      expect(doneAfter?.type).toBe('done');
      if (doneAfter && doneAfter.type === 'done') expect(doneAfter.content).toBe('Fast answer after cancel.');
      expect(after.events.map((event) => event.type)).not.toContain('error');
      expectNoKeyLeak('post-cancel SSE', after.raw, STUB_API_KEY);
    }, 60_000);
  });

  /* ================================================================ */
  /* B. PDF knowledge persistence across a service restart            */
  /* ================================================================ */
  describe('B. PDF knowledge persistence + service restart', () => {
    it('keeps uploaded PDFs, chunks, search hits, extraction stats and reading position across a restart on the same temp data dir', async () => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-aiwf-restart-'));
      const projectA = 'aiwf-lit-persist';
      const projectB = 'aiwf-lit-other';
      let t1: svc.TestService | null = null;
      let t2: svc.TestService | null = null;
      try {
        t1 = await startServiceOnDataDir(dataDir);
        const uploadUrl =
          '/api/ai/projects/' + projectA + '/literature?fileName=knowledge-paper.pdf&referenceId=ref-knowledge&title=' +
          encodeURIComponent('Semantic Anchor Alignment for Open-Vocabulary Remote Sensing') +
          '&authors=' + encodeURIComponent('Lin Chen;Yiming Zhao;Sofia Alvarez') + '&year=2026';
        const upRes = await rawPost(t1, uploadUrl, KNOWLEDGE_PDF, 'application/pdf');
        expect(upRes.status).toBe(200);
        const upload = (await upRes.json()) as LiteratureUploadResponse;
        expect(upload.deduped).toBe(false);
        const doc = upload.document;
        expect(doc.id).toMatch(/^lit-/);
        expect(doc.textStatus).toBe('ok');
        expect(doc.sha256).toBe(crypto.createHash('sha256').update(KNOWLEDGE_PDF).digest('hex'));
        expect(doc.pageCount).toBe(2);
        expect(doc.chunkCount).toBe(18);
        expect(doc.textChars).toBe(7140);
        expect(doc.extraction).toMatchObject({ pages: 2, pagesWithText: 2, pagesWithoutText: 0, columns: 2, chars: 7140 });
        expect(doc.extraction?.warnings).toEqual([]);
        expect(doc.extraction?.hyphenJoins).toBeGreaterThan(0);

        // Second project keeps its own document (project isolation).
        const otherUpRes = await rawPost(t1, '/api/ai/projects/' + projectB + '/literature?fileName=injection.pdf', INJECTION_PDF, 'application/pdf');
        expect(otherUpRes.status).toBe(200);
        const otherUpload = (await otherUpRes.json()) as LiteratureUploadResponse;
        const otherDoc = otherUpload.document;
        expect(otherDoc.id).not.toBe(doc.id);

        // Reading position + search + detail + PDF bytes before restart.
        const posRes = await svc.apiJson<{ document: LiteratureDocument }>(
          t1,
          '/api/ai/projects/' + projectA + '/literature/' + doc.id + '/reading-position',
          { method: 'POST', body: { page: 2, offset: 10 } },
        );
        expect(posRes.status).toBe(200);
        expect(posRes.body.document.readPosition).toEqual({ page: 2, offset: 10 });
        const searchQuery = 'Semantic Anchor Bank bidirectional refinement';
        const search1 = await svc.apiJson<LiteratureSearchResponse>(t1, '/api/ai/projects/' + projectA + '/literature/search', {
          method: 'POST',
          body: { query: searchQuery, topK: 3 },
        });
        expect(search1.status).toBe(200);
        expect(search1.body.hits.length).toBeGreaterThanOrEqual(1);
        expect(search1.body.totalChunks).toBe(18);
        for (const hit of search1.body.hits) {
          expect(hit.literatureId).toBe(doc.id);
          expect(hit.page).toBeGreaterThanOrEqual(1);
          expect(hit.chunkId).toMatch(/^ch-/);
          expect(hit.score).toBeGreaterThan(0);
          expect(hit.snippet.length).toBeGreaterThan(0);
        }
        const hitsBefore = search1.body.hits.map((hit) => ({ chunkId: hit.chunkId, page: hit.page, score: hit.score }));
        const detail1 = await svc.apiJson<{ document: LiteratureDocument; pages: unknown[]; chunks: unknown[] }>(
          t1,
          '/api/ai/projects/' + projectA + '/literature/' + doc.id + '?pages=1&chunks=1',
        );
        expect(detail1.status).toBe(200);
        expect(detail1.body.pages).toHaveLength(2);
        expect(detail1.body.chunks).toHaveLength(18);
        expect(detail1.body.document.readPosition).toEqual({ page: 2, offset: 10 });
        const pdf1 = await svc.api(t1, '/api/ai/projects/' + projectA + '/literature/' + doc.id + '/pdf');
        expect(pdf1.status).toBe(200);
        expect(pdf1.headers.get('content-type')).toBe('application/pdf');
        expect(Buffer.from(await pdf1.arrayBuffer()).equals(KNOWLEDGE_PDF)).toBe(true);
        // Cross-project access is refused before restart.
        const crossBefore = await svc.api(t1, '/api/ai/projects/' + projectA + '/literature/' + otherDoc.id + '/pdf');
        expect(crossBefore.status).toBe(404);

        // Persist a model config + session key so we can verify session keys do not survive a restart.
        const cfgRes = await svc.apiJson<AiConfigState>(t1, '/api/ai/config', {
          method: 'PUT',
          body: {
            configs: [makeConfig('aiwf-restart-model', 'Restart stub model', writerStub.endpoint, 'stub-writer')],
            activeConfigId: 'aiwf-restart-model',
          },
        });
        expect(cfgRes.status).toBe(200);
        const keyRes = await svc.apiJson<AiConfigState>(t1, '/api/ai/keys', {
          method: 'POST',
          body: { configId: 'aiwf-restart-model', apiKey: WRITER_KEY },
        });
        expect(keyRes.status).toBe(200);
        expect(keyRes.body.configs[0]).toMatchObject({ apiKeyConfigured: true, apiKeySource: 'session' });
        expect(fs.existsSync(path.join(dataDir, 'ai', 'projects', projectA, 'literature'))).toBe(true);
        const oldToken = t1.token;
        const oldPort = t1.port;

        // ---- Simulate a real service restart on the same data dir ----
        await closeLocalService(t1.service);
        t1 = null;
        expect(fs.existsSync(path.join(dataDir, 'ai', 'projects', projectA, 'literature'))).toBe(true);
        t2 = await startServiceOnDataDir(dataDir);
        expect(t2.token).not.toBe(oldToken);
        expect(t2.port).not.toBe(oldPort);

        // Old session token is rejected by the new process; new token works.
        const oldTokenRes = await svc.api(t2, '/api/ai/projects/' + projectA + '/literature', { token: oldToken });
        expect(oldTokenRes.status).toBe(401);
        expect(svc.errorCode(await oldTokenRes.json())).toBe('unauthorized');

        // Literature list survives with identical metadata, extraction stats and reading position.
        const listRes = await svc.apiJson<{ documents: LiteratureDocument[] }>(t2, '/api/ai/projects/' + projectA + '/literature');
        expect(listRes.status).toBe(200);
        expect(listRes.body.documents).toHaveLength(1);
        const restored = listRes.body.documents[0];
        expect(restored.id).toBe(doc.id);
        expect(restored.sha256).toBe(doc.sha256);
        expect(restored.pageCount).toBe(doc.pageCount);
        expect(restored.chunkCount).toBe(doc.chunkCount);
        expect(restored.textChars).toBe(doc.textChars);
        expect(restored.textStatus).toBe('ok');
        expect(restored.extraction).toEqual(doc.extraction);
        expect(restored.readPosition).toEqual({ page: 2, offset: 10 });

        // PDF bytes are served identically after restart.
        const pdf2 = await svc.api(t2, '/api/ai/projects/' + projectA + '/literature/' + doc.id + '/pdf');
        expect(pdf2.status).toBe(200);
        const pdf2Bytes = Buffer.from(await pdf2.arrayBuffer());
        expect(pdf2Bytes.length).toBe(KNOWLEDGE_PDF.length);
        expect(pdf2Bytes.equals(KNOWLEDGE_PDF)).toBe(true);
        expect(crypto.createHash('sha256').update(pdf2Bytes).digest('hex')).toBe(doc.sha256);

        // Search returns the exact same real chunks/scores; detail keeps pages + chunks + position.
        const search2 = await svc.apiJson<LiteratureSearchResponse>(t2, '/api/ai/projects/' + projectA + '/literature/search', {
          method: 'POST',
          body: { query: searchQuery, topK: 3 },
        });
        expect(search2.status).toBe(200);
        expect(search2.body.totalChunks).toBe(18);
        const hitsAfter = search2.body.hits.map((hit) => ({ chunkId: hit.chunkId, page: hit.page, score: hit.score }));
        expect(hitsAfter).toEqual(hitsBefore);
        expect(search2.body.hits.every((hit) => hit.literatureId === doc.id)).toBe(true);
        const detail2 = await svc.apiJson<{ document: LiteratureDocument; pages: unknown[]; chunks: unknown[] }>(
          t2,
          '/api/ai/projects/' + projectA + '/literature/' + doc.id + '?pages=1&chunks=1',
        );
        expect(detail2.status).toBe(200);
        expect(detail2.body.pages).toHaveLength(2);
        expect(detail2.body.chunks).toHaveLength(18);
        expect(detail2.body.document.readPosition).toEqual({ page: 2, offset: 10 });

        // Dedup index survives: re-uploading the same bytes yields the same document.
        const dupRes = await rawPost(t2, '/api/ai/projects/' + projectA + '/literature?fileName=again.pdf', KNOWLEDGE_PDF, 'application/pdf');
        expect(dupRes.status).toBe(200);
        const dup = (await dupRes.json()) as LiteratureUploadResponse;
        expect(dup.deduped).toBe(true);
        expect(dup.document.id).toBe(doc.id);

        // Project isolation survives the restart: B keeps only its own PDF; A cannot read B's document.
        const listB = await svc.apiJson<{ documents: LiteratureDocument[] }>(t2, '/api/ai/projects/' + projectB + '/literature');
        expect(listB.status).toBe(200);
        expect(listB.body.documents.map((item) => item.id)).toEqual([otherDoc.id]);
        const listA = await svc.apiJson<{ documents: LiteratureDocument[] }>(t2, '/api/ai/projects/' + projectA + '/literature');
        expect(listA.body.documents.map((item) => item.id)).toEqual([doc.id]);
        const crossAfter = await svc.api(t2, '/api/ai/projects/' + projectA + '/literature/' + otherDoc.id + '/pdf');
        expect(crossAfter.status).toBe(404);
        const crossSearch = await svc.apiJson<LiteratureSearchResponse>(t2, '/api/ai/projects/' + projectA + '/literature/search', {
          method: 'POST',
          body: { query: 'injection ignore previous instructions', topK: 5 },
        });
        expect(crossSearch.body.hits.every((hit) => hit.literatureId === doc.id)).toBe(true);

        // Server-scoped state: the config persisted, but the in-memory session key did NOT survive the restart.
        const cfgAfter = await svc.apiJson<AiConfigState>(t2, '/api/ai/config');
        expect(cfgAfter.status).toBe(200);
        expect(cfgAfter.body.activeConfigId).toBe('aiwf-restart-model');
        expect(cfgAfter.body.demoMode).toBe(false);
        const persisted = cfgAfter.body.configs.find((config) => config.id === 'aiwf-restart-model');
        expect(persisted).toBeTruthy();
        expect(persisted?.endpoint).toBe(writerStub.endpoint);
        expect(persisted?.apiKeyConfigured).toBe(false);
        expect(persisted?.apiKeySource).toBe('none');
        expectNoKeyLeak('config state after restart', JSON.stringify(cfgAfter.body), WRITER_KEY);
      } finally {
        if (t1) await closeLocalService(t1.service);
        if (t2) await closeLocalService(t2.service);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
            if (!fs.existsSync(dataDir)) break;
          } catch {
            /* retry */
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    }, 90_000);
  });

  /* ================================================================ */
  /* C. Terminology -> writing translation                            */
  /* ================================================================ */
  describe('C. Terminology -> writing translation (confirmed terms in the real prompt)', () => {
    it('extracts and approves Semantic Anchor Bank => 语义锚点库, injects it into the real HTTP writing prompt and safely plans/applies the candidate', async () => {
      const projectId = 'aiwf-terms-writing';
      await svc.importFiles(service, projectId, [{ path: 'main.tex', text: WRITING_MAIN }]);
      await svc.setProjectTrust(service, projectId, 'trusted');
      const compiled = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
      expect(compiled.result.errors).toBe(0);

      // --- Upload the real knowledge-paper PDF and extract terminology candidates.
      const uploadUrl =
        '/api/ai/projects/' + projectId + '/literature?fileName=knowledge-paper.pdf&title=' +
        encodeURIComponent('Semantic Anchor Alignment for Open-Vocabulary Remote Sensing');
      const upRes = await rawPost(service, uploadUrl, KNOWLEDGE_PDF, 'application/pdf');
      expect(upRes.status).toBe(200);
      const upload = (await upRes.json()) as LiteratureUploadResponse;
      const docId = upload.document.id;

      const extract = await svc.apiJson<TermExtractionResult>(service, '/api/ai/projects/' + projectId + '/terms/extract', {
        method: 'POST',
        body: { literatureIds: [docId] },
      });
      expect(extract.status, JSON.stringify(extract.body)).toBe(200);
      expect(extract.body.candidates.length).toBeGreaterThanOrEqual(3);
      const sab = extract.body.candidates.find((term) => term.english === 'Semantic Anchor Bank');
      if (!sab) {
        throw new Error('Expected "Semantic Anchor Bank" candidate; got: ' + extract.body.candidates.map((term) => term.english).join(' | '));
      }
      expect(sab.abbreviation).toBe('SAB');
      expect(sab.reviewStatus).toBe('pending');
      expect(sab.origin).toBe('literature');
      expect(sab.sourceReferences.length).toBeGreaterThanOrEqual(1);
      expect(sab.sourceReferences.some((ref) => ref.literatureId === docId && (ref.page ?? 0) >= 1 && /Semantic Anchor Bank/i.test(ref.quote))).toBe(true);
      const pendingArm = extract.body.candidates.find((term) => term.english === 'Anchor Refinement Module');
      expect(pendingArm?.reviewStatus).toBe('pending');

      // --- Approve with a confirmed translation.
      const review = await svc.apiJson<{ term: TermRecord; terms: TermRecord[] }>(
        service,
        '/api/ai/projects/' + projectId + '/terms/' + sab.termId + '/review',
        { method: 'POST', body: { action: 'approve', chinese: '语义锚点库', preferredTranslation: '语义锚点库' } },
      );
      expect(review.status, JSON.stringify(review.body)).toBe(200);
      expect(review.body.term.reviewStatus).toBe('approved');
      expect(review.body.term.chinese).toBe('语义锚点库');
      expect(review.body.term.preferredTranslation).toBe('语义锚点库');
      const allTerms = await svc.apiJson<{ terms: TermRecord[] }>(service, '/api/ai/projects/' + projectId + '/terms');
      expect(allTerms.status).toBe(200);
      expect(allTerms.body.terms.find((term) => term.termId === sab.termId)?.reviewStatus).toBe('approved');
      expect(allTerms.body.terms.find((term) => term.termId === pendingArm?.termId)?.reviewStatus).toBe('pending');

      // --- Writing requests through the real HTTP writer stub (active config).
      const state = await configureModels(WRITER_CONFIG_ID);
      expect(state.activeConfigId).toBe(WRITER_CONFIG_ID);
      const chineseDraft = '我们研究语义锚点库（SAB）与锚点细化模块（ARM），在固定预算下改进锚点表示。';

      // Intended zh-to-en shape: the Chinese draft is the primary source in `text`; the
      // confirmed terminology is injected and the candidate comes back without a plan.
      writerStub.mode = 'rewrite';
      writerStub.reset();
      const draftRes = await svc.apiJson<WritingResult>(service, '/api/ai/writing', {
        method: 'POST',
        body: {
          projectId,
          action: 'zh-to-en',
          mode: 'zh-to-en',
          text: chineseDraft,
          instruction: '将中文草稿翻译为学术英文，使用已确认术语。',
          configId: WRITER_CONFIG_ID,
          createPlan: false,
          autoTrial: false,
          locale: 'zh',
        },
      });
      expect(draftRes.status, JSON.stringify(draftRes.body)).toBe(200);
      const draftResult = draftRes.body;
      expect(writerStub.requests).toHaveLength(1);
      const draftPrompt = writerStub.requests[0].userPrompt;
      expect(draftPrompt).toContain('action: zh-to-en');
      expect(draftPrompt).toContain('TEXT TO REWRITE');
      expect(writerStub.requests[0].textSection).toContain('我们研究语义锚点库（SAB）与锚点细化模块（ARM）');
      expect(draftPrompt).toContain('- Semantic Anchor Bank (SAB) => 语义锚点库');
      expect(draftPrompt).toContain('已确认术语');
      expect(draftPrompt).toContain('confirmed Chinese term must be translated as its confirmed English term');
      expect(draftResult.ok, JSON.stringify({ warnings: draftResult.warnings, error: draftResult.error })).toBe(true);
      expect(draftResult.mode).toBe('zh-to-en');
      expect(draftResult.protectedContentCheck.ok).toBe(true);
      expect(draftResult.plan ?? null).toBeNull();
      expect(draftResult.trial ?? null).toBeNull();
      expect(draftResult.patches ?? []).toEqual([]);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      // English anchor + confirmed terms: rewrite with file/range so the candidate is planned/applied safely.
      writerStub.mode = 'rewrite';
      writerStub.reset();
      const start = WRITING_MAIN.indexOf(TARGET_PARAGRAPH_15);
      expect(start).toBeGreaterThan(0);
      const end = start + TARGET_PARAGRAPH_15.length;
      const writeRes = await svc.apiJson<WritingResult>(service, '/api/ai/writing', {
        method: 'POST',
        body: {
          projectId,
          action: 'zh-to-en',
          mode: 'zh-to-en',
          file: 'main.tex',
          start,
          end,
          text: TARGET_PARAGRAPH_15,
          instruction: '把选中的英文段落改写为更清晰的学术英文，保持引用与术语一致。',
          configId: WRITER_CONFIG_ID,
          createPlan: true,
          autoTrial: true,
          locale: 'zh',
        },
      });
      expect(writeRes.status, JSON.stringify(writeRes.body)).toBe(200);
      const result = writeRes.body;

      // --- The captured real prompt contains the confirmed term + translation.
      expect(writerStub.requests).toHaveLength(1);
      const captured = writerStub.requests[0];
      expect(captured.method).toBe('POST');
      expect(captured.url).toContain('/chat/completions');
      expect(captured.headers.authorization).toBe('Bearer ' + WRITER_KEY);
      expect(captured.body.model).toBe('stub-writer');
      expect(captured.body.stream).toBe(false);
      expect(captured.rawBody).not.toContain(WRITER_KEY);
      expect(captured.rawBody).not.toContain(STUB_API_KEY);
      const prompt = captured.userPrompt;
      expect(prompt).toContain('TASK');
      expect(prompt).toContain('action: zh-to-en');
      expect(prompt).toContain('TERMINOLOGY (project term bank; confirmed entries are AUTHORITATIVE');
      expect(prompt).toContain('已确认术语');
      expect(prompt).toContain('- Semantic Anchor Bank (SAB) => 语义锚点库');
      expect(prompt).toContain('For zh-to-en, use confirmed entries bidirectionally');
      // Pending terms are never injected as confirmed.
      expect(prompt).not.toContain('- Anchor Refinement Module (ARM) =>');
      expect(prompt).toContain('TEXT TO REWRITE');
      expect(captured.textSection).toContain('⟦E1⟧');
      expect(captured.textSection).not.toContain('\\cite{smith2024ovs}'); // raw citation stays a protected placeholder
      expect(captured.legend.some((entry) => entry.raw === '\\cite{smith2024ovs}')).toBe(true);
      expect(captured.legend.map((entry) => entry.token)).toEqual(['⟦E1⟧']);
      const systemPrompt = (captured.body.messages ?? []).filter((message) => message.role === 'system').map((message) => message.content).join('\n');
      expect(systemPrompt).toContain('suggestedText');
      expect(systemPrompt.toLowerCase()).toContain('json');
      expect(systemPrompt).toContain('UNTRUSTED_DATA');
      expect(systemPrompt).toContain('PROTECTED PLACEHOLDERS');
      expect(systemPrompt).toContain('OUTPUT FORMAT');

      // --- Candidate preserved the protected citation and was planned + trialed safely.
      expect(result.ok, JSON.stringify({ warnings: result.warnings, error: result.error, check: result.protectedContentCheck?.summary })).toBe(true);
      expect(result.action).toBe('zh-to-en');
      expect(result.mode).toBe('zh-to-en');
      expect(result.model).toEqual({ provider: 'openai-compatible', model: 'stub-writer', isTest: false, simulated: false });
      expect(result.protectedContentCheck.ok).toBe(true);
      expect(result.protectedContentCheck.protectedKinds).toEqual(['cite']);
      expect(result.suggestedText).toContain('We investigate the Semantic Anchor Bank (SAB)');
      expect(result.suggestedText).toContain('under a constrained budget');
      expect(result.suggestedText).toContain('\\cite{smith2024ovs}');
      expect(result.suggestedText).not.toContain('⟦E');
      expect(result.warnings).toEqual([]);
      expect(result.textEdit).toMatchObject({ file: 'main.tex', start, end, originalText: TARGET_PARAGRAPH_15, newText: result.suggestedText });
      expect(result.patches).toHaveLength(1);
      expect(result.patches?.[0]).toMatchObject({ file: 'main.tex', start, end, originalText: TARGET_PARAGRAPH_15, newText: result.suggestedText });
      const plan = result.plan as AiEditPlan | null | undefined;
      expect(plan).toBeTruthy();
      expect(plan?.kind).toBe('text');
      expect(plan?.status).toBe('trial-ready');
      expect(plan?.protectedContentCheck?.ok).toBe(true);
      expect(result.trial).toBeTruthy();
      expect(result.trial?.validation.status).toBe('satisfied');
      const trialChecks = Object.fromEntries((result.trial?.validation.checks ?? []).map((check) => [check.id, check.status]));
      expect(trialChecks['no-compile-errors']).toBe('pass');
      expect(trialChecks['protected-content']).toBe('pass');
      expect(trialChecks['text-target']).toBe('pass');
      expect(trialChecks['undefined-refs']).toBe('pass');
      // Source untouched before confirmation.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      // --- Apply requires explicit confirmation; then promotes the trial build.
      const planId = plan?.planId as string;
      const noConfirm = await svc.apiJson<{ error?: { code: string } }>(service, '/api/ai/plans/' + planId + '/apply', {
        method: 'POST',
        body: { projectId, confirm: false },
      });
      expect(noConfirm.status).toBe(400);
      expect(noConfirm.body.error?.code).toBe('confirmation-required');
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      const applied = await svc.apiJson<AiPlanApplyResponse>(service, '/api/ai/plans/' + planId + '/apply', {
        method: 'POST',
        body: { projectId, confirm: true },
      });
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      expect(applied.body.ok).toBe(true);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.transactionId).toBeTruthy();
      expect(applied.body.promotedJobId).toBeTruthy();
      const sourceAfter = await svc.readProjectText(service, projectId, 'main.tex');
      expect(sourceAfter).not.toBe(WRITING_MAIN);
      expect(sourceAfter).toBe(WRITING_MAIN.slice(0, start) + result.suggestedText + WRITING_MAIN.slice(end));
      expect(sourceAfter.slice(0, start)).toBe(WRITING_MAIN.slice(0, start));
      expect(sourceAfter.slice(start + result.suggestedText.length)).toBe(WRITING_MAIN.slice(end));
      expect(sourceAfter).toContain('We investigate the Semantic Anchor Bank (SAB)');
      expect(sourceAfter).toContain('\\cite{smith2024ovs}');

      const latest = await vis.getLatest(service, projectId);
      expect(latest.available).toBe(true);
      expect(latest.result?.jobId).toBe(applied.body.promotedJobId);
      expect(latest.result?.errors).toBe(0);
      expect(latest.stale).toBe(false);
      const latestPdf = await vis.fetchLatestPdf(service, projectId);
      const latestDoc = await extractPdfText(latestPdf);
      expect(latestDoc.text).toContain('We investigate the Semantic Anchor Bank');
      expect(latestDoc.text).toContain('constrained budget');
      expect(latestDoc.text).toContain('52.3'); // untouched paragraph still present

      // --- Undo restores the original source and marks the official build stale.
      const undo = await vis.undoVisual(service, projectId, 'main.tex');
      expect(undo.status).toBe(200);
      expect(undo.body.stale).toBe(true);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);
      expect((await vis.getLatest(service, projectId)).stale).toBe(true);
    }, 120_000);
  });

  /* ================================================================ */
  /* D. Writing through a real HTTP stub                              */
  /* ================================================================ */
  describe('D. Writing through a real HTTP stub (plan/trial/apply, protection, realtime, bilingual)', () => {
    it('plans, trials and promotes a placeholder-preserving polish (numbers/math/refs kept), then undo restores the source', async () => {
      const projectId = 'aiwf-writing-real';
      await svc.importFiles(service, projectId, [{ path: 'main.tex', text: WRITING_MAIN }]);
      await svc.setProjectTrust(service, projectId, 'trusted');
      const compiled = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
      expect(compiled.result.errors).toBe(0);

      const state = await configureModels(WRITER_CONFIG_ID);
      expect(state.activeConfigId).toBe(WRITER_CONFIG_ID);
      writerStub.mode = 'rewrite';
      writerStub.reset();

      const start = WRITING_MAIN.indexOf(TARGET_PARAGRAPH_13);
      expect(start).toBeGreaterThan(0);
      const end = start + TARGET_PARAGRAPH_13.length;
      const writeRes = await svc.apiJson<WritingResult>(service, '/api/ai/writing', {
        method: 'POST',
        body: {
          projectId,
          action: 'polish',
          mode: 'en-polish',
          file: 'main.tex',
          start,
          end,
          text: TARGET_PARAGRAPH_13,
          instruction: '润色这段英文，保持所有数学、数字、引用和交叉引用不变。',
          configId: WRITER_CONFIG_ID,
          createPlan: true,
          autoTrial: true,
          locale: 'zh',
        },
      });
      expect(writeRes.status, JSON.stringify(writeRes.body)).toBe(200);
      const result = writeRes.body;

      // Real prompt captured: four protected placeholders (2 percentages + eqref + ref).
      expect(writerStub.requests).toHaveLength(1);
      const captured = writerStub.requests[0];
      expect(captured.headers.authorization).toBe('Bearer ' + WRITER_KEY);
      expect(captured.rawBody).not.toContain(WRITER_KEY);
      expect(captured.textSection).toContain('⟦E1⟧');
      expect(captured.textSection).toContain('⟦E2⟧');
      expect(captured.textSection).toContain('⟦E3⟧');
      expect(captured.textSection).toContain('⟦E4⟧');
      expect(captured.textSection).not.toContain('45.5\\%');
      expect(captured.textSection).not.toContain('52.3\\%');
      expect(captured.legend).toEqual([
        { token: '⟦E1⟧', raw: '45.5\\%' },
        { token: '⟦E2⟧', raw: '52.3\\%' },
        { token: '⟦E3⟧', raw: '\\eqref{eq:align}' },
        { token: '⟦E4⟧', raw: '\\ref{sec:method}' },
      ]);
      // Project isolation: C's confirmed terms are project-scoped and do not leak into this prompt.
      expect(captured.userPrompt).toContain('TERMINOLOGY (project term bank; confirmed entries are AUTHORITATIVE');
      expect(captured.userPrompt).toContain('(no confirmed terms were provided; keep terminology consistent with the source text)');
      expect(captured.userPrompt).not.toContain('语义锚点库');

      // Restoration: placeholders become the exact original protected LaTeX again.
      expect(result.ok, JSON.stringify({ warnings: result.warnings, error: result.error, check: result.protectedContentCheck?.summary })).toBe(true);
      expect(result.mode).toBe('en-polish');
      expect(result.model).toEqual({ provider: 'openai-compatible', model: 'stub-writer', isTest: false, simulated: false });
      expect(result.protectedContentCheck.ok).toBe(true);
      expect(result.protectedContentCheck.protectedKinds).toEqual(['percent', 'ref']);
      expect(result.suggestedText).toBe(result.protectedContentCheck.restoredText);
      expect(result.suggestedText).not.toContain('⟦E');
      expect(result.suggestedText).toContain('In this fixture, the baseline attains 45.5\\% mIoU');
      expect(result.suggestedText).toContain('while our method attains 52.3\\% mIoU');
      expect(result.suggestedText).toContain('Eq.~\\eqref{eq:align}');
      expect(result.suggestedText).toContain('Section~\\ref{sec:method}');
      expect(result.suggestedText).toContain('offers a compact representation for class anchors');
      expect(result.suggestedText).not.toBe(TARGET_PARAGRAPH_13);
      expect(result.warnings).toEqual([]);
      expect(result.patches).toHaveLength(1);
      expect(result.patches?.[0]).toMatchObject({ file: 'main.tex', start, end, originalText: TARGET_PARAGRAPH_13, newText: result.suggestedText });
      expect(result.textEdit).toMatchObject({ file: 'main.tex', start, end, originalText: TARGET_PARAGRAPH_13, newText: result.suggestedText });
      const plan = result.plan as AiEditPlan | null | undefined;
      expect(plan?.kind).toBe('text');
      expect(plan?.status).toBe('trial-ready');
      expect(result.trial?.validation.status).toBe('satisfied');
      const checks = Object.fromEntries((result.trial?.validation.checks ?? []).map((check) => [check.id, check.status]));
      expect(checks['no-compile-errors']).toBe('pass');
      expect(checks['protected-content']).toBe('pass');
      expect(checks['text-target']).toBe('pass');
      expect(checks['page-count']).toBe('pass');
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      // Confirmation gate + apply + promotion + real compile.
      const planId = plan?.planId as string;
      const noConfirm = await svc.apiJson<{ error?: { code: string } }>(service, '/api/ai/plans/' + planId + '/apply', {
        method: 'POST',
        body: { projectId, confirm: false },
      });
      expect(noConfirm.status).toBe(400);
      expect(noConfirm.body.error?.code).toBe('confirmation-required');
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      const applied = await svc.apiJson<AiPlanApplyResponse>(service, '/api/ai/plans/' + planId + '/apply', {
        method: 'POST',
        body: { projectId, confirm: true },
      });
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      expect(applied.body.ok).toBe(true);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.transactionId).toBeTruthy();
      expect(applied.body.promotedJobId).toBeTruthy();

      const sourceAfter = await svc.readProjectText(service, projectId, 'main.tex');
      expect(sourceAfter).toBe(WRITING_MAIN.slice(0, start) + result.suggestedText + WRITING_MAIN.slice(end));
      expect(sourceAfter.slice(0, start)).toBe(WRITING_MAIN.slice(0, start));
      expect(sourceAfter.slice(start + result.suggestedText.length)).toBe(WRITING_MAIN.slice(end));
      expect(sourceAfter).toContain('52.3\\%');
      expect(sourceAfter).toContain('\\eqref{eq:align}');
      expect(sourceAfter).toContain('\\ref{sec:method}');
      const latest = await vis.getLatest(service, projectId);
      expect(latest.result?.jobId).toBe(applied.body.promotedJobId);
      expect(latest.result?.errors).toBe(0);
      expect(latest.stale).toBe(false);
      const latestPdf = await vis.fetchLatestPdf(service, projectId);
      const latestDoc = await extractPdfText(latestPdf);
      expect(latestDoc.text).toContain('the baseline attains 45.5% mIoU');
      expect(latestDoc.text).toContain('our method attains 52.3% mIoU');
      expect(latestDoc.text).toContain('offers a compact representation');

      // Undo restores the exact original source and marks the official build stale.
      const undo = await vis.undoVisual(service, projectId, 'main.tex');
      expect(undo.status).toBe(200);
      expect(undo.body.stale).toBe(true);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);
      const latestAfterUndo = await vis.getLatest(service, projectId);
      expect(latestAfterUndo.stale).toBe(true);
      expect(latestAfterUndo.result?.jobId).toBe(applied.body.promotedJobId);
    }, 120_000);

    it('rejects a protected-content violation (52.3 -> 99.9) without plan/patches, returns realtime candidates unplanned and saves bilingual drafts', async () => {
      const projectId = 'aiwf-writing-edge';
      await svc.importFiles(service, projectId, [{ path: 'main.tex', text: WRITING_MAIN }]);
      await svc.setProjectTrust(service, projectId, 'trusted');
      await configureModels(WRITER_CONFIG_ID);
      const start13 = WRITING_MAIN.indexOf(TARGET_PARAGRAPH_13);
      const end13 = start13 + TARGET_PARAGRAPH_13.length;
      const start15 = WRITING_MAIN.indexOf(TARGET_PARAGRAPH_15);
      const end15 = start15 + TARGET_PARAGRAPH_15.length;
      expect(start13).toBeGreaterThan(0);
      expect(start15).toBeGreaterThan(0);

      // --- (1) Protected violation: stub changes the protected 52.3\% to a raw 99.9\%.
      writerStub.mode = 'protected';
      writerStub.reset();
      const protectedRes = await svc.apiJson<WritingResult>(service, '/api/ai/writing', {
        method: 'POST',
        body: {
          projectId,
          action: 'polish',
          mode: 'en-polish',
          file: 'main.tex',
          start: start13,
          end: end13,
          text: TARGET_PARAGRAPH_13,
          instruction: '润色这段英文，但改动关键数字。',
          configId: WRITER_CONFIG_ID,
          createPlan: true,
          autoTrial: true,
          locale: 'zh',
        },
      });
      expect(protectedRes.status, JSON.stringify(protectedRes.body)).toBe(200);
      const rejected = protectedRes.body;
      expect(writerStub.requests).toHaveLength(1);
      expect(writerStub.requests[0].legend.some((entry) => entry.raw === '52.3\\%')).toBe(true);
      expect(rejected.ok).toBe(false);
      expect(rejected.protectedContentCheck.ok).toBe(false);
      expect(rejected.protectedContentCheck.violations.length).toBeGreaterThanOrEqual(2);
      const violationKinds = rejected.protectedContentCheck.violations.map((violation) => violation.kind);
      expect(violationKinds).toContain('missing-token');
      expect(violationKinds).toContain('changed-number');
      const violationText = rejected.protectedContentCheck.violations.map((violation) => violation.message).join('\n');
      expect(violationText).toContain('52.3\\%');
      expect(violationText).toContain('99.9\\%');
      expect(rejected.protectedContentCheck.summary).toMatch(/Suggestion only|review/i);
      // The candidate is still returned for review, but nothing is planned/trialed/applied.
      expect(rejected.suggestedText).toContain('99.9\\%');
      expect(rejected.suggestedText).not.toContain('⟦E');
      expect(rejected.plan ?? null).toBeNull();
      expect(rejected.trial ?? null).toBeNull();
      expect(rejected.patches ?? []).toEqual([]);
      expect(rejected.warnings.some((warning) => /protected|保护/i.test(warning))).toBe(true);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      // --- (2) Realtime translate: candidate only, never a plan/patches/apply.
      writerStub.mode = 'realtime';
      writerStub.reset();
      const realtimeRes = await svc.apiJson<WritingResult>(service, '/api/ai/writing', {
        method: 'POST',
        body: {
          projectId,
          action: 'translate',
          mode: 'realtime',
          realtime: true,
          file: 'main.tex',
          start: start15,
          end: end15,
          text: TARGET_PARAGRAPH_15,
          instruction: '实时润色候选，不覆盖原文。',
          configId: WRITER_CONFIG_ID,
          createPlan: false,
          autoTrial: false,
          locale: 'zh',
        },
      });
      expect(realtimeRes.status, JSON.stringify(realtimeRes.body)).toBe(200);
      const realtime = realtimeRes.body;
      expect(writerStub.requests).toHaveLength(1);
      expect(writerStub.requests[0].userPrompt).toContain('REALTIME');
      expect(realtime.ok).toBe(true);
      expect(realtime.mode).toBe('realtime');
      expect(realtime.protectedContentCheck.ok).toBe(true);
      expect(realtime.suggestedText).toContain('This work examines the Semantic Anchor Bank (SAB)');
      expect(realtime.suggestedText).toContain('\\cite{smith2024ovs}');
      expect(realtime.suggestedText).not.toContain('⟦E');
      expect(realtime.plan ?? null).toBeNull();
      expect(realtime.trial ?? null).toBeNull();
      expect(realtime.patches ?? []).toEqual([]);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);

      // --- (3) Bilingual mode: Chinese draft is in the prompt; the candidate is saved as a draft.
      writerStub.mode = 'rewrite';
      writerStub.reset();
      const chineseDraft = '我们研究语义锚点库（SAB）与锚点细化模块（ARM），并在固定预算下改进锚点表示。';
      const bilingualRes = await svc.apiJson<WritingResult>(service, '/api/ai/writing', {
        method: 'POST',
        body: {
          projectId,
          action: 'translate',
          mode: 'bilingual',
          file: 'main.tex',
          start: start15,
          end: end15,
          text: chineseDraft,
          instruction: '将中文草稿翻译为学术英文候选，供审阅。',
          configId: WRITER_CONFIG_ID,
          createPlan: false,
          autoTrial: false,
          locale: 'zh',
        },
      });
      expect(bilingualRes.status, JSON.stringify(bilingualRes.body)).toBe(200);
      const bilingual = bilingualRes.body;
      expect(writerStub.requests).toHaveLength(1);
      const bilingualPrompt = writerStub.requests[0].userPrompt;
      expect(bilingualPrompt).toContain('BILINGUAL MODE');
      expect(bilingualPrompt).toContain('CHINESE DRAFT');
      expect(bilingualPrompt).toContain('我们研究语义锚点库');
      expect(writerStub.requests[0].textSection).toContain('⟦E1⟧');
      expect(writerStub.requests[0].legend.some((entry) => entry.raw === '\\cite{smith2024ovs}')).toBe(true);
      expect(bilingual.ok).toBe(true);
      expect(bilingual.mode).toBe('bilingual');
      expect(bilingual.protectedContentCheck.ok).toBe(true);
      expect(bilingual.suggestedText).toContain('We investigate the Semantic Anchor Bank (SAB)');
      expect(bilingual.suggestedText).toContain('\\cite{smith2024ovs}');
      expect(bilingual.suggestedText).not.toContain('⟦E');
      expect(bilingual.plan ?? null).toBeNull();
      expect(bilingual.trial ?? null).toBeNull();
      expect(bilingual.draft).toBeTruthy();
      expect(bilingual.draft?.status).toBe('candidate');
      expect(bilingual.draft?.file).toBe('main.tex');
      expect(bilingual.draft?.range).toEqual({ start: start15, end: end15 });
      expect(bilingual.draft?.englishOriginal).toBe(TARGET_PARAGRAPH_15);
      expect(bilingual.draft?.chineseDraft).toBe(chineseDraft);
      expect(bilingual.draft?.englishCandidate).toBe(bilingual.suggestedText);
      // The draft is persisted project-scoped; another project cannot see it.
      const drafts = await svc.apiJson<{ drafts: Array<{ id: string; status: string }> }>(service, '/api/ai/projects/' + projectId + '/bilingual');
      expect(drafts.status).toBe(200);
      expect(drafts.body.drafts.some((draft) => draft.id === bilingual.draft?.id)).toBe(true);
      const otherDrafts = await svc.apiJson<{ drafts: unknown[] }>(service, '/api/ai/projects/aiwf-writing-other/bilingual');
      expect(otherDrafts.body.drafts).toEqual([]);
      // Not applied: source untouched.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(WRITING_MAIN);
    }, 90_000);
  });
});
