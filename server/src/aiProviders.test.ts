/**
 * Claude and Grok / Cursor scripting providers.
 *
 * Claude used to call retired model ids (claude-sonnet-4-20250514 by default,
 * claude-3-5-haiku-20241022 on Test connection). Cursor used the Cloud Agents
 * API and required a git repo. These checks lock the Messages API request,
 * the xAI chat-completions request, and the grok ↔ cursor key alias.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';

process.env.MT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-ai-'));
process.env.JWT_SECRET = 'ai-provider-test';

const { db, initSchema, migrate } = await import('./db.js');
const { aiRouter } = await import('./ai.js');
const { settingsRouter } = await import('./settings.js');
const providers = await import('./aiProviders.js');

initSchema();
migrate();

const RETIRED_SONNET = 'claude-sonnet-4-20250514';
const RETIRED_HAIKU = 'claude-3-5-haiku-20241022';
const LEGACY_KEY = 'crsr_legacy_operator_key';

function header(init: RequestInit | undefined, name: string): string {
  const headers = init?.headers;
  if (!headers || headers instanceof Headers || Array.isArray(headers)) {
    if (headers instanceof Headers) return headers.get(name) || '';
    return '';
  }
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? String(record[key]) : '';
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  assert.equal(typeof init?.body, 'string');
  return JSON.parse(String(init?.body));
}

type Captured = { url: string; init?: RequestInit };
const calls: Captured[] = [];
const originalFetch = globalThis.fetch;
let fetchHandler: (url: string) => { status: number; json: unknown } = () => ({
  status: 200,
  json: { content: [{ type: 'text', text: 'ok' }] },
});

function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return originalFetch(input, init);
    }
    calls.push({ url, init });
    const result = fetchHandler(url);
    return new Response(JSON.stringify(result.json), {
      status: result.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

function resetFetch() {
  calls.length = 0;
  fetchHandler = (url) => {
    if (url.includes('anthropic.com')) {
      return { status: 200, json: { content: [{ type: 'text', text: 'ok' }] } };
    }
    return { status: 200, json: { choices: [{ message: { content: 'ok' } }] } };
  };
}

// ── Claude request construction ──────────────────────────────────────────────
{
  const req = providers.buildClaudeRequest({
    apiKey: '  sk-ant-test-key  ',
    prompt: 'Reply with exactly: ok',
    maxTokens: 16,
  });
  assert.equal(req.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(req.headers['x-api-key'], 'sk-ant-test-key');
  assert.equal(req.headers['anthropic-version'], '2023-06-01');
  assert.equal(req.headers['content-type'], 'application/json');
  assert.equal(req.model, 'claude-sonnet-5-5');
  assert.equal(req.body.model, 'claude-sonnet-5-5');
  assert.equal(req.body.max_tokens, 16);
  assert.deepEqual(req.body.messages, [{ role: 'user', content: 'Reply with exactly: ok' }]);
  assert.equal(req.body.system, undefined);

  const retired = providers.buildClaudeRequest({
    apiKey: 'sk-ant-test-key',
    model: RETIRED_HAIKU,
    prompt: 'script',
    system: 'be brief',
  });
  assert.equal(retired.model, 'claude-haiku-5-5', 'the old connection-test model is retired');
  assert.equal(retired.body.system, 'be brief');

  const custom = providers.buildClaudeRequest({
    apiKey: 'sk-ant-test-key',
    model: 'claude-opus-4-6',
    prompt: 'script',
  });
  assert.equal(custom.model, 'claude-opus-4-6', 'a current custom id is sent as typed');

  assert.equal(providers.resolveClaudeModel(RETIRED_SONNET), 'claude-sonnet-5-5');
  assert.equal(providers.resolveClaudeModel(''), 'claude-sonnet-5-5');
  assert.equal(providers.resolveClaudeModel('claude-sonnet-4-5-20250929'), 'claude-sonnet-5-5');
}

// ── Claude response parsing and errors ───────────────────────────────────────
{
  assert.equal(
    providers.parseClaudeResponse({ content: [{ type: 'text', text: '/ip firewall filter print' }] }),
    '/ip firewall filter print'
  );
  assert.equal(
    providers.parseClaudeResponse({
      content: [
        { type: 'thinking', text: 'hidden' },
        { type: 'text', text: 'line one\n' },
        { type: 'text', text: 'line two' },
      ],
    }),
    'line one\nline two'
  );
  assert.equal(
    providers.parseClaudeResponse({ content: [{ type: 'text', text: '```routeros\n/system identity print\n```' }] }),
    '/system identity print'
  );
  assert.throws(() => providers.parseClaudeResponse({ content: [] }), /no script text/);
  assert.throws(() => providers.parseClaudeResponse({}), /no script text/);

  const auth = providers.claudeErrorMessage(401, JSON.stringify({
    type: 'error',
    error: { type: 'authentication_error', message: 'invalid x-api-key sk-ant-SUPERSECRETKEY' },
  }));
  assert.match(auth, /Anthropic console/);
  assert.doesNotMatch(auth, /SUPERSECRETKEY/);

  const missing = providers.claudeErrorMessage(400, JSON.stringify({
    type: 'error',
    error: { type: 'not_found_error', message: 'model: claude-3-5-haiku-20241022' },
  }), RETIRED_HAIKU);
  assert.match(missing, /not available/);
  assert.match(missing, /claude-sonnet-5-5/);

  assert.match(providers.transportErrorMessage('claude', 'https://api.anthropic.com'), /api\.anthropic\.com/);
}

// ── Grok / Cursor request construction ───────────────────────────────────────
{
  const req = providers.buildGrokRequest({
    apiKey: ' xai-test-key ',
    prompt: 'make a queue',
    system: 'RouterOS only',
  });
  assert.equal(req.url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(req.baseUrl, 'https://api.x.ai/v1');
  assert.equal(req.headers.Authorization, 'Bearer xai-test-key');
  assert.equal(req.headers['content-type'], 'application/json');
  assert.equal(req.model, 'grok-4');
  assert.equal(req.body.model, 'grok-4');
  assert.equal(req.body.stream, false);
  const messages = req.body.messages as { role: string; content: string }[];
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].content, 'make a queue');

  assert.equal(
    providers.buildGrokRequest({ apiKey: 'k', model: 'grok-3-mini', prompt: 'p' }).model,
    'grok-3-mini'
  );
  assert.equal(
    providers.buildGrokRequest({ apiKey: 'k', model: 'grok-3', prompt: 'p' }).model,
    'grok-3'
  );
  assert.equal(
    providers.buildGrokRequest({ apiKey: 'k', model: 'grok-4.7', prompt: 'p' }).model,
    'grok-4.7'
  );
  assert.equal(
    providers.buildGrokRequest({ apiKey: 'k', model: 'composer-2', prompt: 'p' }).model,
    'grok-4',
    'the old Cursor Cloud Agent model is not sent to xAI'
  );
  const gateway = providers.buildGrokRequest({
    apiKey: 'gateway-key',
    model: 'composer-2',
    baseUrl: 'https://gateway.example/openai/v1/',
    prompt: 'p',
  });
  assert.equal(gateway.url, 'https://gateway.example/openai/v1/chat/completions');
  assert.equal(gateway.model, 'composer-2', 'a custom gateway keeps its own model id');
  assert.equal(gateway.headers.Authorization, 'Bearer gateway-key');

  assert.equal(
    providers.grokChatCompletionsUrl('https://api.x.ai'),
    'https://api.x.ai/v1/chat/completions'
  );
  assert.equal(
    providers.grokChatCompletionsUrl('https://gateway.example/v1/chat/completions'),
    'https://gateway.example/v1/chat/completions'
  );
  assert.throws(() => providers.normalizeGrokBaseUrl('not a url'), /not valid/);
  assert.throws(() => providers.normalizeGrokBaseUrl('ftp://files.example/v1'), /http/);

  const ids = providers.GROK_MODELS.map((m) => m.id);
  assert.ok(ids.includes('grok-4'));
  assert.ok(ids.includes('grok-3'));
  assert.ok(ids.includes('grok-3-mini'));
}

// ── Grok response parsing, errors, and key alias ─────────────────────────────
{
  assert.equal(
    providers.parseGrokResponse({ choices: [{ message: { content: '/system identity print' } }] }),
    '/system identity print'
  );
  assert.equal(
    providers.parseGrokResponse({
      choices: [{ message: { content: [{ type: 'text', text: '```\n/ip address print\n```' }] } }],
    }),
    '/ip address print'
  );
  assert.equal(
    providers.parseGrokResponse({ choices: [{ text: '/interface print' }] }),
    '/interface print'
  );
  assert.throws(() => providers.parseGrokResponse({ choices: [{ message: { content: '' } }] }), /no script text/);

  const auth = providers.grokErrorMessage(401, JSON.stringify({
    error: { message: 'Incorrect API key provided: xai-SUPERSECRETKEY', code: 'invalid_api_key' },
  }), { baseUrl: 'https://api.x.ai/v1', model: 'grok-4' });
  assert.match(auth, /rejected the API key/);
  assert.match(auth, /console\.x\.ai/);
  assert.doesNotMatch(auth, /SUPERSECRETKEY/);

  const xaiStringError = providers.grokErrorMessage(400, JSON.stringify({
    code: 'invalid-argument',
    error: 'Incorrect API key provided. You can obtain an API key from https://console.x.ai.',
  }), { baseUrl: 'https://api.x.ai/v1', model: 'grok-4' });
  assert.match(xaiStringError, /rejected the API key/);
  assert.match(xaiStringError, /Incorrect API key provided/);
  assert.doesNotMatch(xaiStringError, /\{/);
  assert.doesNotMatch(xaiStringError, /invalid-argument/);

  const missing = providers.grokErrorMessage(404, 'not found', { baseUrl: 'https://gateway.example/v1', model: 'grok-4' });
  assert.match(missing, /not found/);
  assert.match(missing, /gateway\.example/);
  assert.match(providers.transportErrorMessage('grok', 'https://api.x.ai/v1'), /Could not reach/);

  assert.equal(providers.normalizeProvider('cursor'), 'grok');
  assert.equal(providers.normalizeProvider('Grok'), 'grok');
  assert.equal(providers.normalizeProvider('xai'), 'grok');
  assert.equal(providers.normalizeProvider('claude'), 'anthropic');
  assert.equal(providers.normalizeProvider('anthropic'), 'anthropic');
  assert.equal(providers.normalizeProvider('openai'), null);

  assert.equal(
    providers.resolveGrokKey(undefined, { cursor_api_key: LEGACY_KEY }),
    LEGACY_KEY,
    'a key saved only under the legacy cursor column is used'
  );
  assert.equal(
    providers.resolveGrokKey({ api_key: 'xai-from-form' }, { cursor_api_key: LEGACY_KEY, grok_api_key: 'xai-stored' }),
    'xai-from-form'
  );
  assert.equal(
    providers.resolveGrokKey({ grok_api_key: 'xai-body' }, { cursor_api_key: LEGACY_KEY }),
    'xai-body'
  );
  assert.equal(
    providers.resolveGrokKey(undefined, { grok_api_key: 'xai-stored', cursor_api_key: LEGACY_KEY }),
    'xai-stored'
  );
  assert.equal(providers.resolveClaudeKey({ claude_api_key: 'sk-ant-body' }, { ai_api_key: 'sk-ant-stored' }), 'sk-ant-body');
  assert.equal(providers.resolveClaudeKey(undefined, { ai_api_key: 'sk-ant-stored' }), 'sk-ant-stored');
}

// ── Settings reconcile keeps credentials and rewrites dead model ids ────────
{
  const legacy = providers.reconcileAiSettings({
    ai_model: RETIRED_SONNET,
    cursor_api_key: LEGACY_KEY,
    grok_api_key: null,
    cursor_model: 'composer-2',
    grok_model: null,
    cursor_base_url: null,
    grok_base_url: null,
  });
  assert.equal(legacy.changed, true);
  assert.equal(legacy.ai_model, 'claude-sonnet-5-5');
  assert.equal(legacy.cursor_api_key, LEGACY_KEY);
  assert.equal(legacy.grok_api_key, LEGACY_KEY, 'cursor key is copied, not dropped');
  assert.equal(legacy.cursor_model, 'grok-4');
  assert.equal(legacy.grok_model, 'grok-4');

  const custom = providers.reconcileAiSettings({
    ai_model: 'claude-opus-4-6',
    cursor_api_key: null,
    grok_api_key: 'xai-kept',
    cursor_model: 'grok-3-mini',
    grok_model: null,
    cursor_base_url: 'https://gateway.example/v1',
    grok_base_url: null,
  });
  assert.equal(custom.ai_model, 'claude-opus-4-6');
  assert.equal(custom.cursor_api_key, 'xai-kept');
  assert.equal(custom.grok_api_key, 'xai-kept');
  assert.equal(custom.grok_model, 'grok-3-mini');
  assert.equal(custom.cursor_base_url, 'https://gateway.example/v1');
  assert.equal(custom.grok_base_url, 'https://gateway.example/v1');

  const gatewayModel = providers.reconcileAiSettings({
    ai_model: 'claude-sonnet-5-5',
    cursor_api_key: 'gateway-key',
    grok_api_key: 'gateway-key',
    cursor_model: 'composer-2',
    grok_model: 'composer-2',
    cursor_base_url: 'https://gateway.example/v1',
    grok_base_url: 'https://gateway.example/v1',
  });
  assert.equal(gatewayModel.cursor_model, 'composer-2');
  assert.equal(gatewayModel.changed, false);

  const bothKeys = providers.reconcileAiSettings({
    ai_model: 'claude-sonnet-5-5',
    cursor_api_key: 'crsr_one',
    grok_api_key: 'xai-two',
    cursor_model: 'grok-4',
    grok_model: 'grok-4',
  });
  assert.equal(bothKeys.cursor_api_key, 'crsr_one', 'a different saved cursor key is not overwritten');
  assert.equal(bothKeys.grok_api_key, 'xai-two');
  assert.equal(providers.resolveGrokKey(undefined, bothKeys), 'xai-two');
}

function row() {
  return db.prepare('SELECT * FROM app_settings WHERE id = 1').get() as Record<string, unknown>;
}

// Startup migration on an existing SQLite row: copy the cursor key, fix models.
{
  db.prepare(
    `UPDATE app_settings SET
       ai_provider = 'cursor',
       ai_model = ?,
       ai_api_key = 'sk-ant-stored',
       cursor_api_key = ?,
       grok_api_key = NULL,
       cursor_model = 'composer-2',
       grok_model = NULL,
       cursor_base_url = NULL,
       grok_base_url = NULL,
       ai_enabled = 1
     WHERE id = 1`
  ).run(RETIRED_SONNET, LEGACY_KEY);
  migrate();
  const after = row();
  assert.equal(after.cursor_api_key, LEGACY_KEY);
  assert.equal(after.grok_api_key, LEGACY_KEY);
  assert.equal(after.ai_api_key, 'sk-ant-stored');
  assert.equal(after.ai_model, 'claude-sonnet-5-5');
  assert.equal(after.cursor_model, 'grok-4');
  assert.equal(after.grok_model, 'grok-4');
  assert.equal(after.ai_provider, 'cursor', 'the legacy provider id is still stored');
  migrate();
  const again = row();
  assert.equal(again.grok_api_key, LEGACY_KEY, 'a second boot does not clear the key');
  assert.equal(again.cursor_api_key, LEGACY_KEY);
}

const app = express();
app.use(express.json());
app.use(aiRouter);
app.use(settingsRouter);

const server: Server = await new Promise((resolve) => {
  const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
});
const address = server.address();
const port = typeof address === 'object' && address ? address.port : 0;
const base = `http://127.0.0.1:${port}`;

async function http(method: string, urlPath: string, payload?: unknown) {
  const response = await originalFetch(`${base}${urlPath}`, {
    method,
    headers: payload !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json: json || {} };
}

installFetch();
resetFetch();

try {
  const config = await http('GET', '/ai/config');
  assert.equal(config.status, 200);
  assert.equal(config.json.ai_provider, 'cursor');
  assert.equal(config.json.ai_api_key_set, true);
  assert.equal(config.json.cursor_api_key_set, true);
  assert.equal(config.json.grok_api_key_set, true);
  assert.equal(config.json.ai_model, 'claude-sonnet-5-5');
  assert.equal(config.json.grok_model, 'grok-4');
  assert.equal(config.json.cursor_model, 'grok-4');
  assert.equal(JSON.stringify(config.json).includes(LEGACY_KEY), false, 'config must not leak the key');
  const claudeIds = (config.json.claude_models as { id: string }[]).map((m) => m.id);
  assert.ok(claudeIds.includes('claude-sonnet-5-5'));
  assert.equal(claudeIds.includes(RETIRED_SONNET), false);
  assert.equal(claudeIds.includes(RETIRED_HAIKU), false);

  // Blank keys keep the saved credentials. Provider id cursor stays acceptable.
  const kept = await http('PUT', '/ai/config', {
    ai_provider: 'cursor',
    ai_api_key: '',
    cursor_api_key: '',
    grok_api_key: '',
    ai_model: 'claude-haiku-5-5',
  });
  assert.equal(kept.status, 200);
  assert.equal(kept.json.ai_provider, 'cursor');
  assert.equal(kept.json.ai_model, 'claude-haiku-5-5');
  assert.equal(row().cursor_api_key, LEGACY_KEY);
  assert.equal(row().grok_api_key, LEGACY_KEY);
  assert.equal(row().ai_api_key, 'sk-ant-stored');

  resetFetch();
  const claudeTest = await http('POST', '/ai/test', { provider: 'claude' });
  assert.equal(claudeTest.status, 200);
  assert.match(String(claudeTest.json.message), /valid/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(header(calls[0].init, 'x-api-key'), 'sk-ant-stored');
  assert.equal(header(calls[0].init, 'anthropic-version'), '2023-06-01');
  assert.equal(header(calls[0].init, 'content-type'), 'application/json');
  const claudeBody = bodyOf(calls[0].init);
  assert.equal(claudeBody.model, 'claude-haiku-5-5');
  assert.notEqual(claudeBody.model, RETIRED_HAIKU);
  assert.notEqual(claudeBody.model, RETIRED_SONNET);
  assert.equal((claudeBody.messages as { role: string }[])[0].role, 'user');

  // A stored retired id is rewritten at request time even before the next save.
  db.prepare('UPDATE app_settings SET ai_model = ? WHERE id = 1').run(RETIRED_HAIKU);
  resetFetch();
  const rewritten = await http('POST', '/ai/test', { provider: 'anthropic' });
  assert.equal(rewritten.status, 200);
  assert.equal(bodyOf(calls[0].init).model, 'claude-haiku-5-5');

  resetFetch();
  const cursorTest = await http('POST', '/ai/test', { provider: 'cursor' });
  assert.equal(cursorTest.status, 200);
  assert.match(String(cursorTest.json.message), /Grok \/ Cursor/);
  assert.equal(calls[0].url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(header(calls[0].init, 'Authorization'), `Bearer ${LEGACY_KEY}`);
  assert.equal(bodyOf(calls[0].init).model, 'grok-4');
  assert.equal(calls.some((c) => c.url.includes('api.cursor.com')), false);

  resetFetch();
  const grokOverride = await http('POST', '/ai/test', {
    provider: 'grok',
    api_key: 'xai-form-key',
    model: 'grok-3',
    base_url: 'https://gateway.example/v1',
  });
  assert.equal(grokOverride.status, 200);
  assert.equal(calls[0].url, 'https://gateway.example/v1/chat/completions');
  assert.equal(header(calls[0].init, 'Authorization'), 'Bearer xai-form-key');
  assert.equal(bodyOf(calls[0].init).model, 'grok-3');

  resetFetch();
  fetchHandler = () => ({
    status: 401,
    json: { error: { message: 'Incorrect API key provided: xai-SUPERSECRETKEY' } },
  });
  const badGrok = await http('POST', '/ai/test', { provider: 'cursor', api_key: 'xai-SUPERSECRETKEY' });
  assert.equal(badGrok.status, 400);
  assert.match(String(badGrok.json.error), /rejected the API key/);
  assert.doesNotMatch(String(badGrok.json.error), /SUPERSECRETKEY/);

  resetFetch();
  fetchHandler = () => {
    throw new TypeError('fetch failed');
  };
  const offline = await http('POST', '/ai/test', { provider: 'anthropic' });
  assert.equal(offline.status, 400);
  assert.match(String(offline.json.error), /Could not reach the Anthropic API/);

  const badBase = await http('PUT', '/ai/config', { grok_base_url: 'ftp://files.example/v1' });
  assert.equal(badBase.status, 400);
  assert.match(String(badBase.json.error), /http/);
  assert.equal(row().grok_base_url, null);

  resetFetch();
  const stillHasKey = await http('POST', '/ai/test', { provider: 'grok' });
  assert.equal(stillHasKey.status, 200, 'the saved cursor key is enough for a grok test');

  db.prepare('UPDATE app_settings SET cursor_api_key = NULL, grok_api_key = NULL WHERE id = 1').run();
  resetFetch();
  const noKey = await http('POST', '/ai/test', { provider: 'cursor' });
  assert.equal(noKey.status, 400);
  assert.match(String(noKey.json.error), /API key is required/);
  assert.equal(calls.length, 0);

  // Restore the legacy key the way an old database would, then generate.
  db.prepare(
    `UPDATE app_settings SET cursor_api_key = ?, grok_api_key = NULL, ai_enabled = 1, ai_model = ?,
       cursor_model = 'composer-2', grok_model = NULL WHERE id = 1`
  ).run(LEGACY_KEY, RETIRED_SONNET);
  db.prepare('INSERT INTO routers (name, host, board) VALUES (?, ?, ?)').run('Core-NAS', '10.1.1.1', 'CCR2004');
  const routerId = (db.prepare('SELECT id FROM routers WHERE name = ?').get('Core-NAS') as { id: number }).id;

  resetFetch();
  fetchHandler = (url) => {
    if (url.includes('anthropic.com')) {
      return { status: 200, json: { content: [{ type: 'text', text: '```routeros\n/ip firewall filter print\n```' }] } };
    }
    return { status: 200, json: { choices: [{ message: { content: '```\n/queue simple print\n```' } }] } };
  };

  const generatedCursor = await http('POST', '/ai/generate', {
    provider: 'cursor',
    prompt: 'show queues',
    router_id: routerId,
  });
  assert.equal(generatedCursor.status, 200);
  assert.equal(generatedCursor.json.script, '/queue simple print');
  assert.equal(generatedCursor.json.provider, 'grok');
  assert.equal(calls[0].url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(header(calls[0].init, 'Authorization'), `Bearer ${LEGACY_KEY}`);
  const grokGen = bodyOf(calls[0].init);
  assert.equal(grokGen.model, 'grok-4');
  const grokMessages = grokGen.messages as { role: string; content: string }[];
  assert.match(grokMessages[0].content, /RouterOS/);
  assert.match(grokMessages[1].content, /Core-NAS/);
  assert.match(grokMessages[1].content, /10\.1\.1\.1/);

  calls.length = 0;
  const generatedClaude = await http('POST', '/ai/generate', {
    provider: 'anthropic',
    prompt: 'show firewall',
  });
  assert.equal(generatedClaude.status, 200);
  assert.equal(generatedClaude.json.script, '/ip firewall filter print');
  assert.equal(generatedClaude.json.model, 'claude-sonnet-5-5');
  assert.equal(header(calls[0].init, 'x-api-key'), 'sk-ant-stored');
  assert.equal(header(calls[0].init, 'anthropic-version'), '2023-06-01');
  const claudeReq = bodyOf(calls[0].init);
  assert.equal(claudeReq.model, 'claude-sonnet-5-5');
  const claudeMessages = claudeReq.messages as { content: string }[];
  assert.match(claudeMessages[0].content, /show firewall/);
  assert.equal(claudeReq.max_tokens, 4096);

  const history = await http('GET', '/ai/history');
  assert.equal(history.status, 200);
  const rows = history.json as unknown as { provider: string; model: string; script: string; router_name?: string }[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].provider, 'anthropic');
  assert.equal(rows[0].model, 'claude-sonnet-5-5');
  assert.equal(rows[1].provider, 'grok');
  assert.equal(rows[1].model, 'grok-4');
  assert.equal(rows[1].router_name, 'Core-NAS');

  db.prepare('UPDATE app_settings SET ai_enabled = 0 WHERE id = 1').run();
  resetFetch();
  const disabled = await http('POST', '/ai/generate', { provider: 'grok', prompt: 'nope' });
  assert.equal(disabled.status, 400);
  assert.match(String(disabled.json.error), /Enable AI Scripting/);
  assert.equal(calls.length, 0);

  db.prepare('UPDATE app_settings SET ai_enabled = 1 WHERE id = 1').run();
  const emptyPrompt = await http('POST', '/ai/generate', { provider: 'anthropic', prompt: '   ' });
  assert.equal(emptyPrompt.status, 400);
  assert.equal(calls.length, 0);

  resetFetch();
  fetchHandler = () => ({
    status: 401,
    json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key sk-ant-SUPERSECRETKEY' } },
  });
  const badClaude = await http('POST', '/ai/generate', { provider: 'anthropic', prompt: 'firewall' });
  assert.equal(badClaude.status, 400);
  assert.match(String(badClaude.json.error), /rejected the API key/);
  assert.doesNotMatch(String(badClaude.json.error), /SUPERSECRETKEY/);

  // Saving under either field name writes both columns and leaves Claude's key.
  const savedGrok = await http('PUT', '/ai/config', {
    ai_provider: 'grok',
    grok_api_key: 'xai-saved-key',
    grok_model: 'grok-3',
    grok_base_url: 'https://api.x.ai/v1',
    ai_enabled: true,
  });
  assert.equal(savedGrok.status, 200);
  assert.equal(savedGrok.json.ai_provider, 'grok');
  assert.equal(savedGrok.json.grok_model, 'grok-3');
  assert.equal(row().grok_api_key, 'xai-saved-key');
  assert.equal(row().cursor_api_key, 'xai-saved-key');
  assert.equal(row().ai_api_key, 'sk-ant-stored');

  const savedCursor = await http('PUT', '/ai/config', { cursor_api_key: 'crsr_replaced', cursor_model: 'grok-3-mini' });
  assert.equal(savedCursor.status, 200);
  assert.equal(row().cursor_api_key, 'crsr_replaced');
  assert.equal(row().grok_api_key, 'crsr_replaced');
  assert.equal(row().grok_model, 'grok-3-mini');
  assert.equal(row().cursor_model, 'grok-3-mini');

  // System Settings saves the public payload (secrets stripped). Keys survive,
  // and a stale retired model id is rewritten on that save too.
  db.prepare(
    `UPDATE app_settings SET ai_model = ?, cursor_model = 'composer-2', grok_model = NULL,
       cursor_api_key = ?, grok_api_key = NULL, ai_provider = 'cursor' WHERE id = 1`
  ).run(RETIRED_SONNET, LEGACY_KEY);
  const settingsGet = await http('GET', '/settings/app');
  assert.equal(settingsGet.status, 200);
  assert.equal(settingsGet.json.cursor_api_key, undefined);
  assert.equal(settingsGet.json.grok_api_key, undefined);
  assert.equal(settingsGet.json.cursor_api_key_set, true);
  const settingsPut = await http('PUT', '/settings/app', settingsGet.json);
  assert.equal(settingsPut.status, 200);
  assert.equal(settingsPut.json.ai_model, 'claude-sonnet-5-5');
  assert.equal(settingsPut.json.cursor_api_key_set, true);
  assert.equal(settingsPut.json.grok_api_key_set, true);
  assert.equal(row().cursor_api_key, LEGACY_KEY);
  assert.equal(row().grok_api_key, LEGACY_KEY);
  assert.equal(row().ai_api_key, 'sk-ant-stored');
  assert.equal(row().ai_model, 'claude-sonnet-5-5');
  assert.equal(row().cursor_model, 'grok-4');

  const settingsAlias = await http('PUT', '/settings/app', { grok_api_key: 'xai-from-settings', cursor_model: 'grok-4' });
  assert.equal(settingsAlias.status, 200);
  assert.equal(row().grok_api_key, 'xai-from-settings');
  assert.equal(row().cursor_api_key, 'xai-from-settings');
  assert.equal(row().ai_api_key, 'sk-ant-stored');
} finally {
  globalThis.fetch = originalFetch;
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

console.log('aiProviders.test.ts: ok');
