import type { SummariesConfig } from 'src/config/schema'
import { apiKeyFor, postJson, trimSlash, type RetryOptions } from '../http'

/** A prompt split into the fixed instructions and the per-symbol request. */
export type SummaryPrompt = { system: string; user: string }

/** A text model that writes one summary per call. */
export type SummaryProvider = {
  /** Recorded with every summary, so a model change is visible. */
  readonly model: string
  /** The model's raw answer, or null when it gave none (refusal, empty output). Throws on API errors. */
  generate(prompt: SummaryPrompt): Promise<string | null>
}

/**
 * Provider presets: request format, endpoint, model and key variable. Each value can be
 * overridden in config (`base_url`, `model`, `api_key_env`). The `openai` format (Chat
 * Completions) also covers OpenRouter and local servers through `base_url`.
 */
export const SUMMARY_PROVIDERS = {
  anthropic: {
    format: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-haiku-5-5',
    keyEnv: 'IDXR_ANTHROPIC_API_KEY',
  },
  openai: {
    format: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyEnv: 'IDXR_OPENAI_API_KEY',
  },
  gemini: {
    format: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3-flash-preview',
    keyEnv: 'IDXR_GEMINI_API_KEY',
  },
  ollama: {
    format: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-coder',
    keyEnv: null,
  },
} as const satisfies Record<
  SummariesConfig['provider'],
  {
    format: 'anthropic' | 'openai'
    baseUrl: string
    model: string
    keyEnv: string | null
  }
>

/**
 * Builds the provider from config: the preset's defaults, overridden by `base_url`, `model`
 * and `api_key_env` (the name of the environment variable holding the key).
 */
export function createSummaryProvider(
  config: SummariesConfig,
  env: Record<string, string | undefined> = process.env,
  retry?: RetryOptions,
): SummaryProvider {
  const preset = SUMMARY_PROVIDERS[config.provider]
  const baseUrl = trimSlash(config.base_url ?? preset.baseUrl)
  const model = config.model ?? preset.model
  const keyEnv = config.api_key_env ?? preset.keyEnv
  const key = keyEnv ? apiKeyFor(keyEnv, baseUrl, preset.baseUrl, env) : null
  const generate =
    preset.format === 'anthropic'
      ? anthropicMessages(baseUrl, model, key, retry)
      : openAiChat(baseUrl, model, key, retry)
  return { model, generate }
}

type Generate = SummaryProvider['generate']

/** Claude's Messages API. A refusal counts as no answer. */
function anthropicMessages(
  baseUrl: string,
  model: string,
  key: string | null,
  retry?: RetryOptions,
): Generate {
  return async ({ system, user }) => {
    const data = await postJson<{
      stop_reason?: string
      content?: { type: string; text?: string }[]
    }>(
      `${baseUrl}/messages`,
      {
        'anthropic-version': '2023-06-01',
        ...(key ? { 'x-api-key': key } : {}),
      },
      {
        model,
        max_tokens: 2048,
        system,
        messages: [{ role: 'user', content: user }],
      },
      retry,
    )
    if (data.stop_reason === 'refusal') return null
    const text = (data.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('')
      .trim()
    return text || null
  }
}

/** OpenAI's Chat Completions, as spoken by most other providers and local servers. */
function openAiChat(
  baseUrl: string,
  model: string,
  key: string | null,
  retry?: RetryOptions,
): Generate {
  return async ({ system, user }) => {
    const data = await postJson<{
      choices?: { message?: { content?: string | null } }[]
    }>(
      `${baseUrl}/chat/completions`,
      key ? { authorization: `Bearer ${key}` } : {},
      {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      },
      retry,
    )
    return data.choices?.[0]?.message?.content?.trim() || null
  }
}
