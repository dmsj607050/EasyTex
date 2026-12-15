/**
 * EasyTex V0.4 — local OpenAI-compatible provider (Ollama, llama.cpp server,
 * vLLM, LM Studio, ...).
 *
 * Same wire format as `openai-compatible` (POST {endpoint}/chat/completions,
 * GET {endpoint}/models) but no API key is required, the default endpoint is
 * http://127.0.0.1:11434/v1 and capabilities.isLocal is always true.
 * If a key is explicitly configured (session key / env), it is sent as a Bearer
 * token for servers that require one; otherwise no Authorization header is sent.
 * Plain http:// is only accepted for loopback endpoints (127.0.0.1 / localhost /
 * [::1]); remote endpoints must use https://.
 */
import type { ModelProvider } from '../../../shared/aiContracts';
import { createOpenAiCompatibleProvider } from './openaiCompatible';

export const LOCAL_OPENAI_DEFAULT_ENDPOINT = 'http://127.0.0.1:11434/v1';
export const LOCAL_OPENAI_DEFAULT_MODEL = 'qwen2.5:7b';
export const LOCAL_OPENAI_DEFAULT_CONTEXT_WINDOW = 32768;

export const localOpenAiProvider: ModelProvider = createOpenAiCompatibleProvider({
  id: 'local-openai',
  label: 'Local OpenAI-compatible',
  requireKey: false,
  isLocal: true,
});
