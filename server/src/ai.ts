import express from 'express';
import { db } from './db.js';
import {
  CLAUDE_MODELS,
  DEFAULT_GROK_BASE,
  GROK_MODELS,
  buildClaudeRequest,
  buildGrokRequest,
  claudeErrorMessage,
  grokErrorMessage,
  nonEmpty,
  normalizeGrokBaseUrl,
  normalizeProvider,
  parseClaudeResponse,
  parseGrokResponse,
  reconcileAiSettings,
  resolveClaudeKey,
  resolveGrokKey,
  transportErrorMessage,
  type ReconciledAiSettings,
} from './aiProviders.js';

export const aiRouter = express.Router();

const ROUTEROS_SYSTEM = `You are a MikroTik RouterOS v7 expert for WISP / fiber ISP operations.
Generate only valid RouterOS CLI script commands (one per line or logical blocks).
Use /ip, /interface, /queue, /ppp, /tool, /system as appropriate.
Add brief # comments for each section. No markdown fences unless the user asks.
Prefer idempotent scripts and warn about destructive commands.`;

const TEMPLATES = [
  { id: 'pppoe-queue', title: 'PPPoE queue tree', prompt: 'Create a RouterOS queue tree for PPPoE subscribers with parent download/upload shaping per profile (15M, 25M, 50M).' },
  { id: 'firewall-basic', title: 'Basic firewall', prompt: 'Write a secure MikroTik firewall for a PPPoE NAS: allow established, drop invalid, protect router, allow LAN management.' },
  { id: 'hotspot-voucher', title: 'Hotspot vouchers', prompt: 'Script to add hotspot user profiles for 1 hour, 1 day, and 7 days vouchers with rate limits.' },
  { id: 'backup-export', title: 'Config backup', prompt: 'RouterOS script to export configuration and email or upload backup (use /export and /tool e-mail or FTP placeholders).' },
  { id: 'monitor-script', title: 'Interface monitor', prompt: 'Create a RouterOS scheduler script that logs interface traffic every 5 minutes for the WAN port.' },
];

function getApp(): Record<string, unknown> {
  return db.prepare('SELECT * FROM app_settings WHERE id = 1').get() as Record<string, unknown>;
}

function publicConfig() {
  const s = getApp();
  const synced = reconcileAiSettings(s);
  const grokKeySet = !!(synced.grok_api_key || synced.cursor_api_key);
  return {
    ai_enabled: !!s.ai_enabled,
    ai_provider: (s.ai_provider as string) || 'anthropic',
    ai_model: synced.ai_model,
    cursor_model: synced.cursor_model,
    grok_model: synced.grok_model,
    cursor_base_url: synced.cursor_base_url || '',
    grok_base_url: synced.grok_base_url || '',
    grok_base_url_default: DEFAULT_GROK_BASE,
    cursor_repo_url: (s.cursor_repo_url as string) || '',
    ai_api_key_set: !!nonEmpty(s.ai_api_key),
    cursor_api_key_set: grokKeySet,
    grok_api_key_set: grokKeySet,
    claude_models: CLAUDE_MODELS,
    cursor_models: GROK_MODELS,
    grok_models: GROK_MODELS,
    templates: TEMPLATES,
  };
}

function persistAi(row: Record<string, unknown>, synced: ReconciledAiSettings) {
  db.prepare(
    `UPDATE app_settings SET ai_enabled=@ai_enabled, ai_provider=@ai_provider, ai_model=@ai_model,
       cursor_model=@cursor_model, grok_model=@grok_model,
       cursor_base_url=@cursor_base_url, grok_base_url=@grok_base_url,
       cursor_repo_url=@cursor_repo_url,
       ai_api_key=@ai_api_key, cursor_api_key=@cursor_api_key, grok_api_key=@grok_api_key
     WHERE id=1`
  ).run({
    ai_enabled: row.ai_enabled ? 1 : 0,
    ai_provider: row.ai_provider || 'anthropic',
    ai_model: synced.ai_model,
    cursor_model: synced.cursor_model,
    grok_model: synced.grok_model,
    cursor_base_url: synced.cursor_base_url,
    grok_base_url: synced.grok_base_url,
    cursor_repo_url: row.cursor_repo_url ?? null,
    ai_api_key: nonEmpty(row.ai_api_key),
    cursor_api_key: synced.cursor_api_key,
    grok_api_key: synced.grok_api_key,
  });
}

aiRouter.get('/ai/config', (_req, res) => {
  res.json(publicConfig());
});

aiRouter.put('/ai/config', (req, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const cur = { ...getApp() };

  if ('ai_enabled' in b) cur.ai_enabled = b.ai_enabled ? 1 : 0;
  if (b.ai_provider != null && String(b.ai_provider).trim() !== '') cur.ai_provider = String(b.ai_provider).trim();
  if ('ai_model' in b) cur.ai_model = b.ai_model;

  const claudeKey = nonEmpty(b.ai_api_key) || nonEmpty(b.claude_api_key);
  if (claudeKey) cur.ai_api_key = claudeKey;

  const grokKey = nonEmpty(b.grok_api_key) || nonEmpty(b.cursor_api_key);
  if (grokKey) {
    cur.grok_api_key = grokKey;
    cur.cursor_api_key = grokKey;
  }

  if ('grok_model' in b || 'cursor_model' in b) {
    const model = nonEmpty(b.grok_model) || nonEmpty(b.cursor_model) || '';
    cur.grok_model = model;
    cur.cursor_model = model;
  }

  if ('grok_base_url' in b || 'cursor_base_url' in b) {
    const raw = nonEmpty(b.grok_base_url) || nonEmpty(b.cursor_base_url);
    if (raw) {
      try {
        const normalized = normalizeGrokBaseUrl(raw);
        cur.grok_base_url = normalized;
        cur.cursor_base_url = normalized;
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'Invalid Grok / Cursor base URL.';
        return res.status(400).json({ error: msg });
      }
    } else {
      cur.grok_base_url = null;
      cur.cursor_base_url = null;
    }
  }

  if ('cursor_repo_url' in b) cur.cursor_repo_url = nonEmpty(b.cursor_repo_url);

  const synced = reconcileAiSettings(cur);
  persistAi(cur, synced);

  db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
    'info',
    'ai',
    `AI settings updated (provider: ${cur.ai_provider || 'anthropic'})`
  );
  res.json(publicConfig());
});

async function postJson(
  req: { url: string; headers: Record<string, string>; body: Record<string, unknown> },
  kind: 'claude' | 'grok',
  target: string
): Promise<{ status: number; text: string; json: unknown }> {
  let response: Response;
  try {
    response = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
    });
  } catch {
    throw new Error(transportErrorMessage(kind, target));
  }
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

aiRouter.post('/ai/test', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const kind = normalizeProvider(body.provider) || 'anthropic';
  const stored = getApp();
  try {
    if (kind === 'grok') {
      const key = resolveGrokKey(body, stored);
      if (!key) {
        return res.status(400).json({
          error: 'Grok / Cursor API key is required. Save an xAI key, or a key accepted by your custom base URL.',
        });
      }
      const baseRaw = body.base_url ?? body.grok_base_url ?? body.cursor_base_url ?? stored.grok_base_url ?? stored.cursor_base_url;
      const modelRaw = body.model ?? body.grok_model ?? body.cursor_model ?? stored.grok_model ?? stored.cursor_model;
      const request = buildGrokRequest({
        apiKey: key,
        model: modelRaw,
        baseUrl: baseRaw,
        prompt: 'Reply with exactly: ok',
        maxTokens: 16,
      });
      const result = await postJson(request, 'grok', request.baseUrl);
      if (result.status < 200 || result.status >= 300) {
        return res.status(400).json({ error: grokErrorMessage(result.status, result.text, { model: request.model, baseUrl: request.baseUrl }) });
      }
      parseGrokResponse(result.json);
      return res.json({ ok: true, message: `Grok / Cursor API key is valid (model ${request.model} at ${request.baseUrl}).` });
    }

    const key = resolveClaudeKey(body, stored);
    if (!key) return res.status(400).json({ error: 'Claude API key is required.' });
    const modelRaw = body.model ?? body.ai_model ?? stored.ai_model;
    const request = buildClaudeRequest({
      apiKey: key,
      model: modelRaw,
      prompt: 'Reply with exactly: ok',
      maxTokens: 16,
    });
    const result = await postJson(request, 'claude', 'https://api.anthropic.com');
    if (result.status < 200 || result.status >= 300) {
      return res.status(400).json({ error: claudeErrorMessage(result.status, result.text, request.model) });
    }
    parseClaudeResponse(result.json);
    return res.json({ ok: true, message: `Claude API key is valid (model ${request.model}).` });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Connection failed';
    res.status(400).json({ error: msg });
  }
});

aiRouter.post('/ai/generate', async (req, res) => {
  const stored = getApp();
  if (!stored.ai_enabled) return res.status(400).json({ error: 'Enable AI Scripting in Setup first.' });

  const body = (req.body || {}) as Record<string, unknown>;
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) return res.status(400).json({ error: 'Prompt is required.' });

  const requested = body.provider ?? stored.ai_provider ?? 'anthropic';
  const kind = normalizeProvider(requested) || 'anthropic';
  const synced = reconcileAiSettings(stored);
  const routerId = body.router_id ? Number(body.router_id) : null;
  const router = routerId
    ? (db.prepare('SELECT name, host, board FROM routers WHERE id = ?').get(routerId) as { name: string; host: string; board: string } | undefined)
    : undefined;
  const context = router ? `\n\nTarget router: ${router.name} (${router.host}, ${router.board || 'MikroTik'})` : '';
  const fullPrompt = `${prompt}${context}`;

  try {
    let script: string;
    let model: string;

    if (kind === 'grok') {
      const key = resolveGrokKey(undefined, stored);
      if (!key) {
        return res.status(400).json({ error: 'Configure a Grok / Cursor API key in Setup. A key saved earlier as Cursor is used automatically.' });
      }
      const request = buildGrokRequest({
        apiKey: key,
        model: body.model ?? synced.grok_model,
        baseUrl: synced.grok_base_url,
        prompt: fullPrompt,
        system: ROUTEROS_SYSTEM,
        maxTokens: 4096,
      });
      const result = await postJson(request, 'grok', request.baseUrl);
      if (result.status < 200 || result.status >= 300) {
        return res.status(400).json({ error: grokErrorMessage(result.status, result.text, { model: request.model, baseUrl: request.baseUrl }) });
      }
      script = parseGrokResponse(result.json);
      model = request.model;
    } else {
      const key = resolveClaudeKey(undefined, stored);
      if (!key) return res.status(400).json({ error: 'Configure Claude API key in Setup.' });
      const request = buildClaudeRequest({
        apiKey: key,
        model: body.model ?? synced.ai_model,
        prompt: fullPrompt,
        system: ROUTEROS_SYSTEM,
        maxTokens: 4096,
      });
      const result = await postJson(request, 'claude', 'https://api.anthropic.com');
      if (result.status < 200 || result.status >= 300) {
        return res.status(400).json({ error: claudeErrorMessage(result.status, result.text, request.model) });
      }
      script = parseClaudeResponse(result.json);
      model = request.model;
    }

    const storedProvider = kind === 'grok' ? 'grok' : 'anthropic';
    const info = db
      .prepare('INSERT INTO ai_scripts (provider, model, prompt, script, router_id) VALUES (?, ?, ?, ?, ?)')
      .run(storedProvider, model, prompt, script, routerId || null);

    db.prepare('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)').run(
      'info',
      'ai',
      `Generated script via ${storedProvider} (#${info.lastInsertRowid})`
    );

    res.json({ id: info.lastInsertRowid, script, provider: storedProvider, model });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Generation failed';
    res.status(400).json({ error: msg });
  }
});

aiRouter.get('/ai/history', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT a.id, a.provider, a.model, a.prompt, a.script, a.router_id, a.created_at, r.name AS router_name
       FROM ai_scripts a LEFT JOIN routers r ON r.id = a.router_id
       ORDER BY a.id DESC LIMIT 30`
    )
    .all();
  res.json(rows);
});

aiRouter.delete('/ai/history/:id', (req, res) => {
  db.prepare('DELETE FROM ai_scripts WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});
