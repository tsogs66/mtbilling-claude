/**
 * Claude (Anthropic Messages) and Grok / Cursor (OpenAI-compatible chat
 * completions) request construction.
 *
 * Grok and the legacy Cursor provider are one integration: `grok` and `cursor`
 * identifiers, payload fields, and saved keys are interchangeable. A key that
 * was stored only under `cursor_api_key` is copied onto `grok_api_key` by
 * reconcileAiSettings() — nothing is cleared.
 *
 * Claude model ids that Anthropic has retired (including the previous panel
 * default `claude-sonnet-4-20250514` and the connection-test model
 * `claude-3-5-haiku-20241022`) are rewritten to current ids. Custom ids are
 * left alone so an operator can type a newer snapshot.
 */

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_GROK_MODEL = 'grok-4';
export const DEFAULT_GROK_BASE = 'https://api.x.ai/v1';

export const CLAUDE_MODELS: { id: string; label: string }[] = [
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (recommended)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fast)' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
];

/** Retired on the Claude API — requests to these ids fail. */
export const RETIRED_CLAUDE_MODELS: Record<string, string> = {
  'claude-sonnet-4-20250514': 'claude-sonnet-5-5',
  'claude-3-5-sonnet-20241022': 'claude-sonnet-5-5',
  'claude-3-5-sonnet-latest': 'claude-sonnet-5-5',
  'claude-3-7-sonnet-20250219': 'claude-sonnet-5-5',
  'claude-3-7-sonnet-latest': 'claude-sonnet-5-5',
  'claude-sonnet-4-5': 'claude-sonnet-5-5',
  'claude-sonnet-4-5-20250929': 'claude-sonnet-5-5',
  'claude-opus-4-20250514': 'claude-opus-5-5',
  'claude-opus-4-1-20250805': 'claude-opus-5-5',
  'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
  'claude-3-5-haiku-latest': 'claude-haiku-5-5',
  'claude-3-haiku-20240307': 'claude-haiku-5-5',
};

export const GROK_MODELS: { id: string; label: string }[] = [
  { id: 'grok-4', label: 'Grok 4 (default)' },
  { id: 'grok-4.7', label: 'Grok 4.7' },
  { id: 'grok-3', label: 'Grok 3' },
  { id: 'grok-3-mini', label: 'Grok 3 Mini' },
];

/**
 * Model ids this panel used to send to Cursor Cloud Agents. They are not Grok
 * models. On the default xAI host they are rewritten to grok-4. On a custom
 * gateway base URL they are kept, so a Cursor/OpenAI-compatible endpoint can
 * still be asked for its own model id.
 */
export const LEGACY_CURSOR_MODELS = new Set(['composer-2', 'claude-4-sonnet']);

export type AiProviderKind = 'anthropic' | 'grok';

export function nonEmpty(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

export function normalizeProvider(raw: unknown): AiProviderKind | null {
  const p = String(raw ?? '').trim().toLowerCase();
  if (p === 'anthropic' || p === 'claude') return 'anthropic';
  if (p === 'grok' || p === 'cursor' || p === 'xai' || p === 'x.ai') return 'grok';
  return null;
}

export function isGrokProvider(raw: unknown): boolean {
  return normalizeProvider(raw) === 'grok';
}

export function resolveClaudeModel(raw: unknown): string {
  const model = nonEmpty(raw);
  if (!model) return DEFAULT_CLAUDE_MODEL;
  return RETIRED_CLAUDE_MODELS[model] || model;
}

export function isDefaultGrokBase(raw: unknown): boolean {
  const s = nonEmpty(raw);
  if (!s) return true;
  try {
    return new URL(s).hostname.toLowerCase() === 'api.x.ai';
  } catch {
    return false;
  }
}

function legacyOnXai(model: string | null, baseUrl: unknown): boolean {
  return !!model && isDefaultGrokBase(baseUrl) && LEGACY_CURSOR_MODELS.has(model);
}

/** Model id to send. Legacy Cursor ids are remapped only for the xAI host. */
export function modelForGrokRequest(model: unknown, baseUrl?: unknown): string {
  const id = nonEmpty(model);
  if (!id || legacyOnXai(id, baseUrl)) return DEFAULT_GROK_MODEL;
  return id;
}

/**
 * Prefer a real Grok model from either column. A legacy Cloud Agent id
 * (`composer-2`) does not hide a usable model saved on the other column.
 */
export function preferredGrokModel(grokRaw: unknown, cursorRaw: unknown, baseUrl: unknown): string {
  const grok = nonEmpty(grokRaw);
  const cursor = nonEmpty(cursorRaw);
  const grokOk = grok && !legacyOnXai(grok, baseUrl) ? grok : null;
  const cursorOk = cursor && !legacyOnXai(cursor, baseUrl) ? cursor : null;
  return grokOk || cursorOk || DEFAULT_GROK_MODEL;
}

export function normalizeGrokBaseUrl(raw: unknown): string {
  const s = nonEmpty(raw) || DEFAULT_GROK_BASE;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error(
      `Grok / Cursor base URL "${s}" is not valid. Use an http(s) URL such as https://api.x.ai/v1.`
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Grok / Cursor base URL must start with http:// or https://.');
  }
  if (url.username || url.password) {
    throw new Error('Put the API key in the key field. The base URL should not include a username or password.');
  }
  return url.toString().replace(/\/$/, '');
}

export function grokChatCompletionsUrl(base: string): string {
  const url = new URL(base);
  const path = url.pathname.replace(/\/$/, '') || '/';
  if (/\/chat\/completions$/i.test(path)) url.pathname = path;
  else if (path === '/') url.pathname = '/v1/chat/completions';
  else url.pathname = `${path}/chat/completions`;
  return url.toString();
}

export type ProviderHttpRequest = {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

export function buildClaudeRequest(opts: {
  apiKey: string;
  model?: unknown;
  prompt: string;
  system?: string;
  maxTokens?: number;
}): ProviderHttpRequest & { model: string } {
  const model = resolveClaudeModel(opts.model);
  const body: Record<string, unknown> = {
    model,
    max_tokens: opts.maxTokens ?? 4096,
    messages: [{ role: 'user', content: opts.prompt }],
  };
  if (opts.system) body.system = opts.system;
  return {
    url: ANTHROPIC_MESSAGES_URL,
    model,
    headers: {
      'x-api-key': opts.apiKey.trim(),
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    },
    body,
  };
}

export function buildGrokRequest(opts: {
  apiKey: string;
  model?: unknown;
  baseUrl?: unknown;
  prompt: string;
  system?: string;
  maxTokens?: number;
}): ProviderHttpRequest & { model: string; baseUrl: string } {
  const baseUrl = normalizeGrokBaseUrl(opts.baseUrl);
  const model = modelForGrokRequest(opts.model, baseUrl);
  const messages: { role: string; content: string }[] = [];
  if (opts.system) messages.push({ role: 'system', content: opts.system });
  messages.push({ role: 'user', content: opts.prompt });
  return {
    url: grokChatCompletionsUrl(baseUrl),
    model,
    baseUrl,
    headers: {
      Authorization: `Bearer ${opts.apiKey.trim()}`,
      'content-type': 'application/json',
    },
    body: {
      model,
      messages,
      max_tokens: opts.maxTokens ?? 4096,
      stream: false,
    },
  };
}

export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  return (fenced ? fenced[1] : trimmed).trim();
}

export function parseClaudeResponse(data: unknown): string {
  const content = (data as { content?: unknown })?.content;
  const blocks = Array.isArray(content) ? content : [];
  const text = blocks
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const part = block as { type?: string; text?: unknown };
      if (part.type && part.type !== 'text') return '';
      return typeof part.text === 'string' ? part.text : '';
    })
    .join('')
    .trim();
  if (!text) {
    throw new Error('Claude returned no script text. Check the model ID and try again.');
  }
  return stripCodeFence(text);
}

function contentToString(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part) {
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .join('')
    .trim();
}

export function parseGrokResponse(data: unknown): string {
  const choices = (data as { choices?: unknown })?.choices;
  const choice = Array.isArray(choices) ? (choices[0] as { message?: { content?: unknown }; text?: unknown }) : undefined;
  const text = contentToString(choice?.message?.content ?? choice?.text);
  if (!text) {
    throw new Error(
      'Grok / Cursor returned no script text. Try another model such as grok-3 or grok-4, or confirm this base URL speaks chat completions.'
    );
  }
  return stripCodeFence(text);
}

export function extractProviderError(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: unknown; detail?: unknown } | string;
      message?: unknown;
      detail?: unknown;
    };
    // xAI sometimes returns {"code":"...","error":"Incorrect API key..."} with error as a string.
    if (typeof parsed?.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (parsed?.error && typeof parsed.error === 'object') {
      const nested = parsed.error.message ?? parsed.error.detail;
      if (typeof nested === 'string' && nested.trim()) return nested.trim();
    }
    if (typeof parsed?.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed?.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim();
  } catch {
    /* HTML or plain text from a proxy */
  }
  return trimmed;
}

function clip(detail: string, max = 220): string {
  const clean = redactSecrets(detail.replace(/\s+/g, ' ').trim());
  if (!clean || clean.startsWith('<')) return '';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function redactSecrets(text: string): string {
  return text
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-…')
    .replace(/xai-[A-Za-z0-9_-]+/g, 'xai-…')
    .replace(/crsr_[A-Za-z0-9_-]+/g, 'crsr_…')
    .replace(/Bearer\s+\S+/gi, 'Bearer …');
}

export function claudeErrorMessage(status: number, raw: string, model?: string): string {
  const detail = extractProviderError(raw);
  const modelName = model || DEFAULT_CLAUDE_MODEL;
  const short = clip(detail);
  const blob = `${detail}\n${raw}`;
  if (status === 401 || /invalid x-api-key|authentication_error|invalid api key/i.test(blob)) {
    return 'Claude rejected the API key. Create a key in the Anthropic console (console.anthropic.com/settings/keys) and paste it here. A claude.ai subscription is not an API key.';
  }
  if (status === 403) {
    return `Claude refused the request${short ? ` (${short})` : ''}. Check that this key is allowed to use ${modelName}.`;
  }
  if (
    status === 404 ||
    /not_found_error|does not exist|retired|unknown model/i.test(blob) ||
    /^model:/i.test(detail)
  ) {
    return `Claude model "${modelName}" is not available. Pick a current model such as claude-sonnet-5-5, or type a valid model ID.${short ? ` (${short})` : ''}`;
  }
  if (status === 429) return 'Claude rate limit reached. Wait a moment and try Test connection again.';
  if (status === 529 || status >= 500) return `Claude API is unavailable (HTTP ${status}). Try again shortly.`;
  return `Claude API error (HTTP ${status})${short ? `: ${short}` : '.'}`;
}

export function grokErrorMessage(
  status: number,
  raw: string,
  opts?: { model?: string; baseUrl?: string }
): string {
  const detail = extractProviderError(raw);
  const base = opts?.baseUrl || DEFAULT_GROK_BASE;
  const model = opts?.model || DEFAULT_GROK_MODEL;
  const short = clip(detail);
  if (status === 401 || status === 403 || /invalid api key|incorrect api key|unauthorized|permission denied/i.test(detail)) {
    return `Grok / Cursor rejected the API key at ${base}. Use an xAI key from console.x.ai, or a key this base URL accepts.${short ? ` (${short})` : ''}`;
  }
  if (status === 404) {
    return `Grok / Cursor endpoint was not found at ${base} (model ${model}). Use https://api.x.ai/v1, or set your OpenAI-compatible gateway base URL including its /v1 path.`;
  }
  if (status === 429) return 'Grok / Cursor rate limit reached. Wait a moment and try again.';
  if (status >= 500) return `Grok / Cursor API is unavailable (HTTP ${status}) at ${base}. Try again shortly.`;
  return `Grok / Cursor API error (HTTP ${status}) at ${base}${short ? `: ${short}` : '.'}`;
}

export function transportErrorMessage(kind: 'claude' | 'grok', target: string): string {
  if (kind === 'claude') {
    return 'Could not reach the Anthropic API at api.anthropic.com. Check that this panel can open outbound HTTPS.';
  }
  return `Could not reach the Grok / Cursor API at ${target}. Check the base URL and that this panel can open outbound HTTPS.`;
}

export function resolveClaudeKey(
  body: Record<string, unknown> | undefined,
  stored: Record<string, unknown> | undefined
): string | null {
  return (
    nonEmpty(body?.api_key) ||
    nonEmpty(body?.ai_api_key) ||
    nonEmpty(body?.claude_api_key) ||
    nonEmpty(stored?.ai_api_key)
  );
}

export function resolveGrokKey(
  body: Record<string, unknown> | undefined,
  stored: Record<string, unknown> | undefined
): string | null {
  return (
    nonEmpty(body?.api_key) ||
    nonEmpty(body?.grok_api_key) ||
    nonEmpty(body?.cursor_api_key) ||
    nonEmpty(stored?.grok_api_key) ||
    nonEmpty(stored?.cursor_api_key)
  );
}

export type ReconciledAiSettings = {
  ai_model: string;
  cursor_api_key: string | null;
  grok_api_key: string | null;
  cursor_model: string;
  grok_model: string;
  cursor_base_url: string | null;
  grok_base_url: string | null;
  changed: boolean;
};

function sameSecret(stored: unknown, next: string | null): boolean {
  return (nonEmpty(stored) || null) === (next || null);
}

/**
 * Fill Grok fields from legacy Cursor fields (and the reverse) and replace
 * retired Claude / Cloud Agent model ids. Never replaces a non-empty key with
 * a different key — a saved credential is only copied when the other column
 * is blank.
 */
export function reconcileAiSettings(row: Record<string, unknown>): ReconciledAiSettings {
  const cursorKey = nonEmpty(row.cursor_api_key);
  const grokKey = nonEmpty(row.grok_api_key);
  const cursor_api_key = cursorKey ?? grokKey;
  const grok_api_key = grokKey ?? cursorKey;

  const base = nonEmpty(row.grok_base_url) ?? nonEmpty(row.cursor_base_url);
  const model = preferredGrokModel(row.grok_model, row.cursor_model, base);
  const ai_model = resolveClaudeModel(row.ai_model);

  const changed =
    !sameSecret(row.ai_model, ai_model) ||
    !sameSecret(row.cursor_api_key, cursor_api_key) ||
    !sameSecret(row.grok_api_key, grok_api_key) ||
    !sameSecret(row.cursor_model, model) ||
    !sameSecret(row.grok_model, model) ||
    !sameSecret(row.cursor_base_url, base) ||
    !sameSecret(row.grok_base_url, base);

  return {
    ai_model,
    cursor_api_key,
    grok_api_key,
    cursor_model: model,
    grok_model: model,
    cursor_base_url: base,
    grok_base_url: base,
    changed,
  };
}
