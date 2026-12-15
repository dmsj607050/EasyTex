#!/usr/bin/env node
/**
 * EasyTex V0.4 — deterministic local OpenAI-compatible stub server for E2E tests.
 *
 * Plain node:http, no dependencies, no network beyond loopback. It speaks the
 * subset of the OpenAI chat-completions protocol used by
 * server/ai/providers/openaiCompatible.ts:
 *   - GET  {base}/models            -> deterministic model list
 *   - POST {base}/chat/completions  -> JSON or SSE streaming (stream:true, stream_options.include_usage)
 *
 * Scenario selection (first match wins):
 *   1. header  x-e2e-stub-scenario: <scenario>
 *   2. prompt marker  [e2e-stub:<scenario>]  or  [eastex-stub:<scenario>]  in the last user/system message
 *   3. model name suffix, e.g. "e2e-stub-slow", "e2e-stub-401", "e2e-stub-writing-protected"
 *   4. default: "chat"
 *
 * Scenarios:
 *   chat / stream        deterministic text in 4 SSE chunks (or JSON when stream:false)
 *   slow                 8 SSE chunks over ~slowDelayMs each (for stop/cancel tests)
 *   fragmented           one SSE frame written in two TCP writes (fragmented parser check)
 *   writing              structured writing JSON keeping placeholders/numbers (valid draft)
 *   writing-protected    structured writing JSON that changes a protected number to 99.9%
 *   tool-call            first tool in body.tools called with {} args
 *   malformed-sse        200 SSE with an invalid JSON data frame
 *   empty-stream         200 SSE with only [DONE]
 *   401 / 429 / 500      HTTP error envelope (auth / rate-limit / server)
 *
 * Usage from E2E (in-process, dynamic port):
 *   import { startAiStubServer, E2E_STUB_MODELS } from './ai-stub-server.mjs';
 *   const stub = await startAiStubServer();           // baseUrl: http://127.0.0.1:<port>/v1
 *   ... configure provider with stub.baseUrl + stub.requiredKey ...
 *   stub.requests / stub.clearRequests() / await stub.close();
 *
 * Standalone:
 *   node scripts/ai-stub-server.mjs [--port 4199] [--host 127.0.0.1] [--key e2e-stub-key] [--no-auth]
 */

import http from 'node:http';
import { pathToFileURL } from 'node:url';

export const E2E_STUB_KEY = 'e2e-stub-key';
export const E2E_STUB_MODELS = Object.freeze([
  'e2e-stub',
  'e2e-stub-chat',
  'e2e-stub-stream',
  'e2e-stub-slow',
  'e2e-stub-fragmented',
  'e2e-stub-writing',
  'e2e-stub-writing-protected',
  'e2e-stub-tool-call',
  'e2e-stub-malformed-sse',
  'e2e-stub-empty-stream',
  'e2e-stub-401',
  'e2e-stub-429',
  'e2e-stub-500',
]);

const KNOWN_SCENARIOS = new Set([
  'chat', 'stream', 'ok', 'slow', 'fragmented', 'writing', 'writing-protected', 'tool-call',
  'malformed-sse', 'empty-stream', '401', '429', '500',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function normalizeMessages(body) {
  if (Array.isArray(body.messages)) {
    return body.messages.map((m) => ({
      role: m && m.role ? String(m.role) : 'user',
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
    }));
  }
  if (typeof body.prompt === 'string') return [{ role: 'user', content: body.prompt }];
  return [];
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return messages[i].content;
  }
  return messages.length ? messages[messages.length - 1].content : '';
}

function allText(messages) {
  return messages.map((m) => m.content).join('\n');
}

function detectScenario(modelRaw, messages, headers) {
  const header = String(headers['x-e2e-stub-scenario'] || '').trim().toLowerCase();
  if (header && KNOWN_SCENARIOS.has(header)) return { scenario: header === 'stream' || header === 'ok' ? 'chat' : header, via: 'header' };
  const markerRe = /\[(?:eastex|e2e)-stub:([a-z0-9-]+)\]/i;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = markerRe.exec(messages[i].content || '');
    if (m) {
      const s = m[1].toLowerCase();
      if (KNOWN_SCENARIOS.has(s)) return { scenario: s === 'stream' || s === 'ok' ? 'chat' : s, via: 'marker' };
    }
  }
  const model = String(modelRaw || '').trim().toLowerCase();
  const stripped = model.replace(/^e2e-stub[-_:]?/, '').replace(/^eastex-stub[-_:]?/, '');
  if (stripped && KNOWN_SCENARIOS.has(stripped)) return { scenario: stripped === 'stream' || stripped === 'ok' ? 'chat' : stripped, via: 'model' };
  if (model === 'e2e-stub' || model === 'eastex-stub' || model === '') return { scenario: 'chat', via: 'default' };
  return { scenario: 'chat', via: 'fallback' };
}

function looksLikeWritingPrompt(messages) {
  const text = allText(messages);
  return /⟦E\d+⟧/.test(text) || /WRITING\s*TASK/i.test(text) || /suggestedText/.test(text);
}

function extractPlaceholders(messages) {
  const text = allText(messages);
  const seen = new Set();
  const out = [];
  for (const match of text.matchAll(/⟦E\d+⟧/g)) {
    if (!seen.has(match[0])) {
      seen.add(match[0]);
      out.push(match[0]);
    }
  }
  return out;
}

function extractTargetText(messages) {
  const lastUser = lastUserText(messages);
  const m1 = /<<<\s*TARGET_TEXT\s*>>>\s*([\s\S]*?)\s*<<<\s*END_TARGET_TEXT\s*>>>/i.exec(lastUser);
  if (m1) return m1[1].trim();
  const m2 = /<<<\s*TARGET_TEXT\s*>>>\s*([\s\S]*?)(?:\n\s*\n|$)/i.exec(lastUser);
  if (m2) return m2[1].trim();
  const m3 = /(?:TARGET TEXT|目标文本|待修改文本)\s*[:：]?\s*\n([\s\S]*?)(?:\n\s*\n|$)/i.exec(lastUser);
  if (m3) return m3[1].trim();
  return '';
}

function buildWritingReply(messages, scenario) {
  const placeholders = extractPlaceholders(messages);
  const target = extractTargetText(messages);
  const numbers = Array.from(new Set((target.match(/\d+(?:\.\d+)?%?/g) || [])));
  const base = 'The revised passage improves clarity and academic flow while preserving the original meaning';
  let suggestedText;
  let reason;
  if (scenario === 'writing-protected') {
    // Drop the original numerical evidence and inject an unauthorized number: protection checks must reject this.
    suggestedText = base + (placeholders.length ? ', as summarized in ' + placeholders.join(', ') : '') + ', raising mIoU to 99.9%.';
    reason = 'E2E stub intentionally alters a protected number (52.3 -> 99.9).';
  } else {
    suggestedText = base + (placeholders.length ? ', as summarized in ' + placeholders.join(', ') : '') + (numbers.length ? ', reporting ' + numbers.join(', ') + '.' : '.');
    reason = 'E2E stub rewrite keeping placeholders and numbers intact.';
  }
  return {
    suggestedText,
    explanation: 'Deterministic E2E stub writing suggestion (no network request).',
    changes: [{ type: 'rewrite', before: target || placeholders.join(' ') || 'The original passage.', after: suggestedText, reason }],
    warnings: [],
  };
}

function buildChatReply(messages, scenario, model) {
  const lastUser = lastUserText(messages).replace(/\[(?:eastex|e2e)-stub:[a-z0-9-]+\]/gi, '').replace(/\s+/g, ' ').trim();
  const short = lastUser.length > 80 ? lastUser.slice(0, 80) + '...' : lastUser;
  return 'E2E_STUB_REPLY scenario=' + scenario + ' model=' + (model || 'e2e-stub') + (short ? ' echo=' + short : '');
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message, type, code, extraHeaders = {}) {
  sendJson(res, status, { error: { message, type, code, param: null } }, extraHeaders);
}

function writeSse(res, payload) {
  if (res.writableEnded || res.destroyed) return false;
  res.write('data: ' + (typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n\n');
  return true;
}

function chunkPayload(id, created, model, delta, finishReason) {
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason ?? null }],
  };
}

export async function startAiStubServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const requestedPort = options.port === undefined ? 0 : Number(options.port);
  const requiredKey = options.requiredKey === undefined ? E2E_STUB_KEY : options.requiredKey;
  const chunkDelayMs = options.chunkDelayMs === undefined ? 35 : Number(options.chunkDelayMs);
  const slowDelayMs = options.slowDelayMs === undefined ? 320 : Number(options.slowDelayMs);
  const log = options.log || (() => undefined);
  const requests = [];
  let seq = 0;
  let closed = false;

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://' + host);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const token = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() || '';
    const authOk = requiredKey ? token === requiredKey : true;

    if (method === 'GET' && (pathname === '/' || pathname === '/health' || pathname === '/v1/health')) {
      sendJson(res, 200, { ok: true, service: 'eastex-ai-stub', models: E2E_STUB_MODELS, requests: requests.length, authRequired: Boolean(requiredKey) });
      return;
    }

    if (method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
      if (requiredKey && !authOk) {
        sendError(res, 401, 'Incorrect API key provided (e2e stub).', 'invalid_request_error', 'invalid_api_key');
        return;
      }
      sendJson(res, 200, {
        object: 'list',
        data: E2E_STUB_MODELS.map((id) => ({ id, object: 'model', created: 0, owned_by: 'eastex-e2e' })),
      });
      return;
    }

    if (method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
      const rawBody = await readBody(req).catch(() => '');
      let body = {};
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        sendError(res, 400, 'Request body is not valid JSON (e2e stub).', 'invalid_request_error', 'invalid_json');
        return;
      }
      const messages = normalizeMessages(body);
      const model = String(body.model || options.defaultModel || 'e2e-stub');
      let detected;
      try {
        detected = detectScenario(model, messages, req.headers);
      } catch {
        detected = { scenario: 'chat', via: 'fallback' };
      }
      const scenario = detected.scenario;
      const wantsStream = body.stream === true || String(req.headers.accept || '').includes('text/event-stream');
      const record = {
        seq: ++seq,
        time: new Date().toISOString(),
        method,
        path: pathname,
        model,
        scenario,
        scenarioVia: detected.via,
        stream: wantsStream,
        hasAuth: Boolean(authHeader),
        authOk,
        body,
        userText: lastUserText(messages).slice(0, 500),
        status: 0,
        aborted: false,
        completed: false,
        chunksSent: 0,
        id: 'chatcmpl-e2e-' + seq,
      };
      requests.push(record);
      log('[ai-stub] #' + record.seq + ' ' + scenario + ' model=' + model + ' stream=' + wantsStream + ' authOk=' + authOk);
      res.on('close', () => {
        if (!record.completed && !res.writableEnded) record.aborted = true;
      });

      // Error scenarios / auth enforcement.
      if (scenario === '401' || (requiredKey && !authOk)) {
        record.status = 401;
        sendError(res, 401, 'Incorrect API key provided (e2e stub 401). Check the configured session key.', 'invalid_request_error', 'invalid_api_key', { 'x-request-id': 'e2e-stub-' + record.seq });
        return;
      }
      if (scenario === '429') {
        record.status = 429;
        sendError(res, 429, 'Rate limit reached for e2e-stub (e2e stub 429). Retry later.', 'rate_limit_error', 'rate_limit_exceeded', { 'retry-after': '1', 'x-request-id': 'e2e-stub-' + record.seq });
        return;
      }
      if (scenario === '500') {
        record.status = 500;
        sendError(res, 500, 'The e2e-stub upstream failed with an internal error (e2e stub 500).', 'server_error', 'internal_server_error', { 'x-request-id': 'e2e-stub-' + record.seq });
        return;
      }

      const writing = scenario === 'writing-protected' || scenario === 'writing' || (scenario === 'chat' && looksLikeWritingPrompt(messages));
      let content;
      let toolCall = null;
      if (scenario === 'tool-call' && Array.isArray(body.tools) && body.tools.length > 0) {
        const first = body.tools[0] || {};
        const fn = first.function || first;
        const name = String(fn.name || first.name || 'readProjectFile');
        toolCall = { id: 'call_e2e_' + record.seq, name, arguments: '{}' };
        content = '';
      } else if (writing) {
        const variant = scenario === 'writing-protected' ? 'writing-protected' : 'writing';
        content = JSON.stringify(buildWritingReply(messages, variant));
      } else {
        content = buildChatReply(messages, scenario, model);
      }
      const promptTokens = estimateTokens(allText(messages));
      const completionTokens = estimateTokens(content) + (toolCall ? 8 : 0);
      const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens };
      const created = Math.floor(Date.now() / 1000);
      record.status = 200;

      if (!wantsStream) {
        const message = { role: 'assistant', content: content === '' ? null : content };
        if (toolCall) message.tool_calls = [{ id: toolCall.id, type: 'function', function: { name: toolCall.name, arguments: toolCall.arguments } }];
        sendJson(res, 200, {
          id: record.id,
          object: 'chat.completion',
          created,
          model,
          choices: [{ index: 0, message, finish_reason: toolCall ? 'tool_calls' : 'stop' }],
          usage,
        }, { 'x-request-id': 'e2e-stub-' + record.seq });
        record.completed = true;
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'x-request-id': 'e2e-stub-' + record.seq,
      });
      const send = (payload) => {
        if (!writeSse(res, payload)) return false;
        record.chunksSent += 1;
        return true;
      };
      const finish = () => {
        if (res.writableEnded || res.destroyed) return;
        record.completed = true;
        res.end();
      };

      try {
        if (scenario === 'malformed-sse') {
          await sleep(10);
          if (res.destroyed) return;
          res.write('data: {"id":"broken", "choices": [\n\n');
          record.chunksSent += 1;
          await sleep(10);
          if (!res.destroyed) res.write('data: [DONE]\n\n');
          finish();
          return;
        }
        if (scenario === 'empty-stream') {
          await sleep(10);
          if (!res.destroyed) res.write('data: [DONE]\n\n');
          record.chunksSent += 1;
          finish();
          return;
        }

        if (scenario === 'fragmented') {
          const frame = 'data: ' + JSON.stringify(chunkPayload(record.id, created, model, { role: 'assistant', content }, null)) + '\n\n';
          const cut = Math.max(1, Math.floor(frame.length / 2));
          res.write(frame.slice(0, cut));
          await sleep(30);
          if (res.destroyed) return;
          res.write(frame.slice(cut));
          record.chunksSent += 1;
          await sleep(10);
          if (res.destroyed) return;
          send(chunkPayload(record.id, created, model, {}, 'stop'));
          if (body.stream_options?.include_usage) send({ id: record.id, object: 'chat.completion.chunk', created, model, choices: [], usage });
          if (!res.destroyed) res.write('data: [DONE]\n\n');
          finish();
          return;
        }

        if (toolCall) {
          await sleep(chunkDelayMs);
          if (res.destroyed) return;
          send(chunkPayload(record.id, created, model, { role: 'assistant', content: null, tool_calls: [{ index: 0, id: toolCall.id, type: 'function', function: { name: toolCall.name, arguments: toolCall.arguments } }] }, null));
          await sleep(chunkDelayMs);
          if (res.destroyed) return;
          send(chunkPayload(record.id, created, model, {}, 'tool_calls'));
          if (body.stream_options?.include_usage) send({ id: record.id, object: 'chat.completion.chunk', created, model, choices: [], usage });
          if (!res.destroyed) res.write('data: [DONE]\n\n');
          finish();
          return;
        }

        // Slow stream: enough chunks over several seconds for stop/cancel tests.
        if (scenario === 'slow') {
          send(chunkPayload(record.id, created, model, { role: 'assistant', content: '' }, null));
          const parts = ['E2E_STUB_SLOW ', 'chunk-1 ', 'chunk-2 ', 'chunk-3 ', 'chunk-4 ', 'chunk-5 ', 'chunk-6 ', 'chunk-7 ', 'FINAL '];
          for (let i = 0; i < parts.length; i += 1) {
            await sleep(slowDelayMs);
            if (res.destroyed || res.writableEnded) {
              record.aborted = true;
              return;
            }
            send(chunkPayload(record.id, created, model, { content: parts[i] }, null));
          }
          send(chunkPayload(record.id, created, model, {}, 'stop'));
          if (body.stream_options?.include_usage) send({ id: record.id, object: 'chat.completion.chunk', created, model, choices: [], usage });
          if (!res.destroyed) res.write('data: [DONE]\n\n');
          finish();
          return;
        }

        // Default: deterministic multi-chunk stream.
        const parts = [];
        for (let i = 0; i < content.length; i += 16) parts.push(content.slice(i, i + 16));
        if (parts.length === 0) parts.push('');
        send(chunkPayload(record.id, created, model, { role: 'assistant', content: '' }, null));
        for (const part of parts) {
          await sleep(chunkDelayMs);
          if (res.destroyed || res.writableEnded) {
            record.aborted = true;
            return;
          }
          send(chunkPayload(record.id, created, model, { content: part }, null));
        }
        send(chunkPayload(record.id, created, model, {}, 'stop'));
        if (body.stream_options?.include_usage) send({ id: record.id, object: 'chat.completion.chunk', created, model, choices: [], usage });
        if (!res.destroyed) res.write('data: [DONE]\n\n');
        finish();
      } catch (error) {
        record.aborted = true;
        if (!res.writableEnded) {
          try { res.destroy(); } catch { /* ignore */ }
        }
      }
      return;
    }

    sendJson(res, 404, { error: { message: 'Unknown e2e stub route: ' + method + ' ' + pathname, type: 'invalid_request_error', code: 'not_found' } });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: requestedPort, host }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : requestedPort;
  const url = 'http://' + host + ':' + port;
  const baseUrl = url + '/v1';
  log('[ai-stub] listening on ' + baseUrl + ' (key: ' + (requiredKey || 'none') + ')');

  async function close() {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => {
      server.close(() => resolve());
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
      setTimeout(resolve, 1500);
    });
  }

  return {
    url,
    baseUrl,
    port,
    host,
    requiredKey,
    models: E2E_STUB_MODELS,
    requests,
    clearRequests() { requests.length = 0; },
    async close() { await close(); },
  };
}

/* ------------------------------- CLI entry ------------------------------- */

function parseCliArgs(argv) {
  const out = { port: 4199, host: '127.0.0.1', requiredKey: E2E_STUB_KEY };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port') out.port = Number(argv[++i]);
    else if (arg === '--host') out.host = String(argv[++i]);
    else if (arg === '--key') out.requiredKey = String(argv[++i]);
    else if (arg === '--no-auth') out.requiredKey = null;
  }
  return out;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  const stub = await startAiStubServer({ ...args, log: (line) => console.log(line) });
  console.log('[ai-stub] OpenAI-compatible base URL: ' + stub.baseUrl);
  console.log('[ai-stub] models: ' + E2E_STUB_MODELS.join(', '));
  console.log('[ai-stub] API key: ' + (stub.requiredKey || '(none)'));
  const shutdown = async () => {
    await stub.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
