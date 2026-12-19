import { useEffect, useState } from 'react';
import {
  Bot, Settings2, Sparkles, Copy, Trash2, CheckCircle2, Loader2,
  ExternalLink, History, Zap,
} from 'lucide-react';
import Layout from '../components/Layout';
import { Card, Flash, LoadingPage, PageHeader, StatusBadge, TabBar, InfoButton } from '../components/ui';
import { api } from '../api';
import { copyText } from '../lib/clipboard';

const TABS = [
  { key: 'setup', label: 'Setup', icon: Settings2 },
  { key: 'generate', label: 'Generate Script', icon: Sparkles },
  { key: 'history', label: 'History', icon: History },
] as const;

type ModelOption = { id: string; label: string };

type AiConfig = {
  ai_enabled: boolean;
  ai_provider: string;
  ai_model: string;
  cursor_model: string;
  grok_model?: string;
  cursor_base_url?: string;
  grok_base_url?: string;
  grok_base_url_default?: string;
  cursor_repo_url: string;
  ai_api_key_set: boolean;
  cursor_api_key_set: boolean;
  grok_api_key_set?: boolean;
  claude_models: ModelOption[];
  cursor_models: ModelOption[];
  grok_models?: ModelOption[];
  templates: { id: string; title: string; prompt: string }[];
};

function isGrokProviderId(id: string | undefined): boolean {
  return id === 'grok' || id === 'cursor';
}

function canonicalProvider(id: string | undefined): string {
  if (isGrokProviderId(id)) return 'grok';
  if (id === 'claude') return 'anthropic';
  return id || 'anthropic';
}

function grokModelOf(cfg: AiConfig): string {
  return cfg.grok_model || cfg.cursor_model || '';
}

function grokModelsOf(cfg: AiConfig): ModelOption[] {
  return cfg.grok_models?.length ? cfg.grok_models : cfg.cursor_models;
}

function grokKeySet(cfg: AiConfig): boolean {
  return !!(cfg.grok_api_key_set || cfg.cursor_api_key_set);
}

function grokBaseOf(cfg: AiConfig): string {
  return cfg.grok_base_url || cfg.cursor_base_url || '';
}

function providerLabel(provider: string): string {
  if (isGrokProviderId(provider)) return 'Grok / Cursor';
  if (provider === 'anthropic' || provider === 'claude') return 'Claude';
  return provider;
}

export default function AiScripting() {
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('setup');
  const [cfg, setCfg] = useState<AiConfig | null>(null);
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');

  const load = () =>
    api.get('/ai/config').then((r) => {
      setCfg(r.data);
      setLoadError('');
    }).catch((e: any) => {
      setLoadError(e?.response?.data?.error || 'Could not load AI configuration.');
    });

  useEffect(() => {
    load();
  }, []);

  const flash = (m: string, isErr = false) => {
    if (isErr) {
      setError(m);
      setBanner('');
    } else {
      setBanner(m);
      setError('');
    }
    const scroller = document.querySelector('main');
    if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
    else window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => {
      setBanner('');
      setError('');
    }, 8000);
  };

  if (!cfg) {
    return (
      <Layout title="AI Scripting">
        {loadError ? <Flash message={loadError} type="error" /> : <LoadingPage label="Loading AI configuration…" />}
      </Layout>
    );
  }

  return (
    <Layout title="AI Scripting">
      <PageHeader
        title="AI Scripting"
        icon={Bot}
        infoTopic="ai-scripting"
        info={
          <p>Generate MikroTik RouterOS scripts with Claude (Anthropic) or Grok / Cursor (xAI and OpenAI-compatible gateways).</p>
        }
      />

      <Flash message={banner} type="success" />
      <Flash message={error} type="error" />

      <TabBar tabs={[...TABS]} active={tab} onChange={(k) => setTab(k as (typeof TABS)[number]['key'])} className="mb-5" />

      {tab === 'setup' && <SetupTab cfg={cfg} setCfg={setCfg} flash={flash} onSaved={load} />}
      {tab === 'generate' && <GenerateTab cfg={cfg} flash={flash} />}
      {tab === 'history' && <HistoryTab flash={flash} />}
    </Layout>
  );
}

function ModelPicker({
  label,
  value,
  models,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  models: ModelOption[];
  onChange: (id: string) => void;
  placeholder: string;
}) {
  const known = models.some((m) => m.id === value);
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="text-sm font-semibold text-slate-700 mb-1 block">{label}</span>
        <select
          className="input"
          value={known ? value : '__custom__'}
          onChange={(e) => {
            const next = e.target.value;
            if (next === '__custom__') {
              if (known) onChange('');
              return;
            }
            onChange(next);
          }}
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
          <option value="__custom__">Custom model ID…</option>
        </select>
      </label>
      {!known && (
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Model ID</span>
          <input
            className="input font-mono text-sm"
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      )}
    </div>
  );
}

function SetupTab({
  cfg,
  setCfg,
  flash,
  onSaved,
}: {
  cfg: AiConfig;
  setCfg: (c: AiConfig) => void;
  flash: (m: string, isErr?: boolean) => void;
  onSaved: () => void;
}) {
  const [claudeKey, setClaudeKey] = useState('');
  const [grokKey, setGrokKey] = useState('');
  const [testing, setTesting] = useState<'claude' | 'grok' | null>(null);
  const [saving, setSaving] = useState(false);
  const grokReady = grokKeySet(cfg);

  const patch = (p: Partial<AiConfig>) => setCfg({ ...cfg, ...p });

  const save = async () => {
    setSaving(true);
    try {
      const model = grokModelOf(cfg);
      const base = grokBaseOf(cfg).trim();
      const body: Record<string, unknown> = {
        ai_enabled: cfg.ai_enabled,
        ai_provider: isGrokProviderId(cfg.ai_provider) ? 'grok' : cfg.ai_provider,
        ai_model: cfg.ai_model,
        grok_model: model,
        cursor_model: model,
        grok_base_url: base,
        cursor_base_url: base,
      };
      if (claudeKey.trim()) body.ai_api_key = claudeKey.trim();
      if (grokKey.trim()) {
        body.grok_api_key = grokKey.trim();
        body.cursor_api_key = grokKey.trim();
      }
      const r = await api.put('/ai/config', body);
      setCfg(r.data);
      setClaudeKey('');
      setGrokKey('');
      flash('AI integration settings saved.');
      onSaved();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Save failed.', true);
    } finally {
      setSaving(false);
    }
  };

  const test = async (provider: 'claude' | 'grok') => {
    setTesting(provider);
    try {
      const payload = provider === 'claude'
        ? { provider: 'anthropic', api_key: claudeKey.trim() || undefined, model: cfg.ai_model }
        : {
            provider: 'grok',
            api_key: grokKey.trim() || undefined,
            model: grokModelOf(cfg),
            base_url: grokBaseOf(cfg).trim() || undefined,
          };
      const r = await api.post('/ai/test', payload, { timeout: 60000 });
      flash(r.data.message || 'Connection successful.');
    } catch (e: any) {
      flash(e?.response?.data?.error || e?.response?.data?.message || 'Test failed.', true);
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <Card interactive>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="font-semibold text-slate-800 flex items-center gap-2">
              <Bot size={18} className="text-brand-500" /> AI Scripting assistant
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              className="w-4 h-4"
              checked={cfg.ai_enabled}
              onChange={(e) => patch({ ai_enabled: e.target.checked })}
            />
            Enabled
          </label>
        </div>
      </Card>

      <Card
        title="Claude API (Anthropic)"
        infoTopic="ai-scripting"
        infoTitle="Claude API"
        info={
          <p>
            Instant RouterOS script generation through the Anthropic Messages API. Get an API key from Anthropic Console. A claude.ai subscription is not an API key.
          </p>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-500">
            <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer" className="text-brand-600 hover:underline inline-flex items-center gap-0.5">
              Anthropic Console <ExternalLink size={12} />
            </a>
          </p>
          <div className="flex items-center gap-2 text-sm">
            <StatusBadge status={cfg.ai_api_key_set ? 'active' : 'offline'} />
            <span className="text-slate-500">{cfg.ai_api_key_set ? 'API key configured' : 'No API key saved'}</span>
          </div>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">API Key</span>
            <input
              className="input font-mono text-sm"
              type="password"
              autoComplete="off"
              placeholder={cfg.ai_api_key_set ? '••••••• (leave blank to keep)' : 'sk-ant-api03-...'}
              value={claudeKey}
              onChange={(e) => setClaudeKey(e.target.value)}
            />
          </label>
          <ModelPicker
            label="Model"
            value={cfg.ai_model}
            models={cfg.claude_models}
            placeholder="claude-sonnet-5-5"
            onChange={(ai_model) => patch({ ai_model })}
          />
          <div className="flex justify-end gap-2">
            <button
              className="inline-flex items-center gap-1.5 text-sm border border-slate-200 rounded-lg px-3 py-2 hover:bg-slate-50 text-slate-600 disabled:opacity-50"
              onClick={() => test('claude')}
              disabled={testing === 'claude' || (!claudeKey.trim() && !cfg.ai_api_key_set)}
            >
              {testing === 'claude' ? <Loader2 size={15} className="animate-spin" /> : <Zap size={15} />}
              Test connection
            </button>
          </div>
        </div>
      </Card>

      <Card
        title="Grok / Cursor (xAI)"
        infoTopic="ai-scripting"
        infoTitle="Grok / Cursor"
        info={
          <p>
            One setup for xAI Grok and for Cursor or any other OpenAI-compatible gateway. The default endpoint is https://api.x.ai/v1. A key previously saved as Cursor is kept and used automatically.
          </p>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-500">
            <a href="https://console.x.ai/" target="_blank" rel="noreferrer" className="text-brand-600 hover:underline inline-flex items-center gap-0.5">
              console.x.ai <ExternalLink size={12} />
            </a>
          </p>
          <div className="flex items-center gap-2 text-sm">
            <StatusBadge status={grokReady ? 'active' : 'offline'} />
            <span className="text-slate-500">{grokReady ? 'API key configured' : 'No API key saved'}</span>
          </div>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">API Key</span>
            <input
              className="input font-mono text-sm"
              type="password"
              autoComplete="off"
              placeholder={grokReady ? '••••••• (leave blank to keep)' : 'xai-...'}
              value={grokKey}
              onChange={(e) => setGrokKey(e.target.value)}
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <ModelPicker
              label="Model"
              value={grokModelOf(cfg)}
              models={grokModelsOf(cfg)}
              placeholder="grok-4"
              onChange={(id) => patch({ grok_model: id, cursor_model: id })}
            />
            <label className="block">
              <span className="text-sm font-semibold text-slate-700 mb-1 block">Base URL</span>
              <input
                className="input text-sm font-mono"
                placeholder={cfg.grok_base_url_default || 'https://api.x.ai/v1'}
                value={grokBaseOf(cfg)}
                onChange={(e) => patch({ grok_base_url: e.target.value, cursor_base_url: e.target.value })}
              />
              <span className="text-xs text-slate-400 mt-1 block">
                Leave blank for xAI. For a Cursor or other OpenAI-compatible gateway, set its base URL (the /v1 prefix, not /chat/completions).
              </span>
            </label>
          </div>
          <p className="text-xs text-slate-500 inline-flex items-center gap-1">
            Shared Grok / Cursor setup
            <InfoButton title="Grok / Cursor provider" helpTopic="ai-scripting" label="About Grok and Cursor">
              <p>Grok and Cursor share this key, model, and base URL. Requests use chat completions (Authorization: Bearer) at the base URL above. grok and the older cursor provider name both call this same integration.</p>
            </InfoButton>
          </p>
          <div className="flex justify-end gap-2">
            <button
              className="inline-flex items-center gap-1.5 text-sm border border-slate-200 rounded-lg px-3 py-2 hover:bg-slate-50 text-slate-600 disabled:opacity-50"
              onClick={() => test('grok')}
              disabled={testing === 'grok' || (!grokKey.trim() && !grokReady)}
            >
              {testing === 'grok' ? <Loader2 size={15} className="animate-spin" /> : <Zap size={15} />}
              Test connection
            </button>
          </div>
        </div>
      </Card>

      <Card title="Default provider for generation">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {[
            ['anthropic', 'Claude (Anthropic)', 'Instant RouterOS scripts via the Messages API'],
            ['grok', 'Grok / Cursor (xAI)', 'Chat completions on api.x.ai or a compatible gateway'],
          ].map(([id, title, desc]) => {
            const selected = id === 'grok' ? isGrokProviderId(cfg.ai_provider) : cfg.ai_provider === id || (id === 'anthropic' && cfg.ai_provider === 'claude');
            return (
              <button
                key={id}
                type="button"
                onClick={() => patch({ ai_provider: id })}
                className={`text-left rounded-lg border p-4 transition-colors ${
                  selected ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-200' : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="font-medium text-slate-800">{title}</div>
                <div className="text-xs text-slate-500 mt-1">{desc}</div>
              </button>
            );
          })}
        </div>
      </Card>

      <div className="flex justify-end">
        <button className="btn-primary" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save integration settings'}
        </button>
      </div>
    </div>
  );
}

function GenerateTab({ cfg, flash }: { cfg: AiConfig; flash: (m: string, isErr?: boolean) => void }) {
  const [prompt, setPrompt] = useState('');
  const [provider, setProvider] = useState(canonicalProvider(cfg.ai_provider));
  const [routerId, setRouterId] = useState<number | ''>('');
  const [routers, setRouters] = useState<any[]>([]);
  const [script, setScript] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.get('/routers').then((r) => setRouters(r.data)).catch(() => setRouters([]));
  }, []);
  useEffect(() => {
    setProvider(canonicalProvider(cfg.ai_provider));
  }, [cfg.ai_provider]);

  const generate = async () => {
    if (!cfg.ai_enabled) {
      flash('Enable AI Scripting in the Setup tab first.', true);
      return;
    }
    if (!prompt.trim()) {
      flash('Enter a prompt or pick a template.', true);
      return;
    }
    setBusy(true);
    setScript('');
    try {
      const r = await api.post('/ai/generate', {
        prompt,
        provider,
        router_id: routerId || undefined,
      }, { timeout: 120000 });
      setScript(r.data.script);
      flash(isGrokProviderId(r.data.provider || provider) ? 'Script generated with Grok / Cursor.' : 'Script generated.');
    } catch (e: any) {
      flash(e?.response?.data?.error || e?.response?.data?.message || 'Generation failed.', true);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const ok = await copyText(script);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
      <div className="space-y-4">
        <Card title="Prompt">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {cfg.templates.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="text-xs px-2.5 py-1 rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-brand-300"
                  onClick={() => setPrompt(t.prompt)}
                >
                  {t.title}
                </button>
              ))}
            </div>
            <textarea
              className="input min-h-[160px] font-mono text-sm"
              placeholder="Describe the RouterOS script you need…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="text-sm text-slate-600 mb-1 block">Provider</span>
                <select className="input" value={canonicalProvider(provider)} onChange={(e) => setProvider(e.target.value)}>
                  <option value="anthropic">Claude (Anthropic)</option>
                  <option value="grok">Grok / Cursor (xAI)</option>
                </select>
              </label>
              <label className="block">
                <span className="text-sm text-slate-600 mb-1 block">Target router (optional)</span>
                <select className="input" value={routerId} onChange={(e) => setRouterId(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">— Any / generic —</option>
                  {routers.map((r) => (
                    <option key={r.id} value={r.id}>{r.name} ({r.host})</option>
                  ))}
                </select>
              </label>
            </div>
            <button className="btn-primary w-full flex items-center justify-center gap-2" onClick={generate} disabled={busy}>
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
              {busy ? 'Generating…' : 'Generate script'}
            </button>
          </div>
        </Card>
      </div>

      <Card
        title="Output"
        right={
          script ? (
            <button
              className="text-sm text-brand-600 hover:text-brand-700 flex items-center gap-1"
              onClick={copy}
            >
              {copied ? <CheckCircle2 size={15} /> : <Copy size={15} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          ) : null
        }
      >
        {script ? (
          <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-lg p-4 overflow-auto max-h-[420px] whitespace-pre-wrap">{script}</pre>
        ) : (
          <div className="text-center text-slate-400 py-16 text-sm">
            Generated RouterOS script will appear here.
          </div>
        )}
      </Card>
    </div>
  );
}

function HistoryTab({ flash }: { flash: (m: string, isErr?: boolean) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [loadError, setLoadError] = useState('');

  const load = () =>
    api.get('/ai/history').then((r) => {
      setRows(r.data);
      setLoadError('');
    }).catch((e: any) => {
      setLoadError(e?.response?.data?.error || 'Could not load history.');
    });
  useEffect(() => {
    load();
  }, []);

  const del = async (id: number) => {
    await api.delete(`/ai/history/${id}`);
    if (selected?.id === id) setSelected(null);
    load();
    flash('Removed from history.');
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
      <Card title="Recent generations">
        {loadError ? (
          <div className="text-center text-rose-600 py-8 text-sm">{loadError}</div>
        ) : rows.length === 0 ? (
          <div className="text-center text-slate-400 py-8 text-sm">No scripts generated yet.</div>
        ) : (
          <div className="divide-y divide-slate-100 -mx-5 -my-5">
            {rows.map((r) => (
              <button
                key={r.id}
                type="button"
                className={`w-full text-left px-5 py-3 hover:bg-slate-50 flex items-start justify-between gap-3 ${selected?.id === r.id ? 'bg-brand-50/40' : ''}`}
                onClick={() => setSelected(r)}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-800 truncate">{r.prompt}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {providerLabel(r.provider)} · {r.model} · {new Date(r.created_at).toLocaleString()}
                    {r.router_name ? ` · ${r.router_name}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="text-slate-400 hover:text-rose-600 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    del(r.id);
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </button>
            ))}
          </div>
        )}
      </Card>

      <Card title="Script preview">
        {selected ? (
          <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-lg p-4 overflow-auto max-h-[420px] whitespace-pre-wrap">{selected.script}</pre>
        ) : (
          <div className="text-center text-slate-400 py-16 text-sm">Select a history item to preview.</div>
        )}
      </Card>
    </div>
  );
}
