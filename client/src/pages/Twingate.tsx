import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Globe2, Loader2, RefreshCw, Settings, Shield, Unplug } from 'lucide-react';
import Layout from '../components/Layout';
import { Card, Flash, FormField, LoadingPage, PageHeader, StatusBadge, MobileOverflowCluster } from '../components/ui';
import { api, publicApi } from '../api';

type TgJob = { action: string; log: string; running: boolean; code: number | null; startedAt: number };

function formatTgError(e: any, fallback: string) {
  const data = e?.response?.data;
  if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  if (typeof data?.message === 'string' && data.message.trim()) return data.message;
  if (e?.code === 'ECONNABORTED') {
    return 'Request timed out — panel API is slow or stuck. On the RPi/PC console run: sudo systemctl restart mt-billing-api nginx';
  }
  if (e?.message === 'Network Error' || (e?.isAxiosError && !e?.response)) {
    return 'Cannot reach panel API. Open the panel by LAN IP (not hostname), then: sudo systemctl restart mt-billing-api nginx — or: sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore';
  }
  // Client-side Error (validation) — surface its message
  if (typeof e?.message === 'string' && e.message.trim() && !e?.response && !e?.isAxiosError) {
    return e.message;
  }
  if (e?.response?.status) return `${fallback} (HTTP ${e.response.status})`;
  return fallback;
}

/** Pre-flight parse of Twingate Service Key paste (full JSON required). */
function validateServiceKeyPaste(raw: string): { ok: true; cleaned: string } | { ok: false; error: string } {
  let s = String(raw || '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (!s) return { ok: false, error: 'Paste the full Service Key JSON first.' };
  if (/^```/.test(s)) {
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  s = s.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
  if (!s.startsWith('{')) {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
  }
  let j: any;
  try {
    j = JSON.parse(s);
  } catch (e: any) {
    return {
      ok: false,
      error: `Service Key is not valid JSON (${e?.message || 'parse error'}). Re-copy the entire key from Twingate Admin → Services — include "version", "network", and the full private_key.`,
    };
  }
  if (!j?.network) {
    return {
      ok: false,
      error:
        'Service Key JSON is missing "network". You likely pasted only part of the key (private_key/key_id). Copy the complete JSON from Twingate Admin.',
    };
  }
  const pk = String(j.private_key || j.privateKey || '');
  if (!pk || !/BEGIN .*PRIVATE KEY/.test(pk)) {
    return {
      ok: false,
      error:
        'Service Key JSON is missing a full "private_key" block. Do not truncate it — paste the complete JSON.',
    };
  }
  return { ok: true, cleaned: JSON.stringify(j) };
}

/** Network slug → cloud host (keys often already include .twingate.com). */
function twingateCloudHost(network?: string | null) {
  const n = String(network || 'yournet')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/\.twingate\.com$/i, '');
  return `${n || 'yournet'}.twingate.com`;
}

/**
 * Twingate headless client — lets this panel reach OLTs / routers on remote
 * or different subnets through a Twingate Connector on that LAN.
 */
export default function Twingate() {
  const [data, setData] = useState<any>(null);
  const [settings, setSettings] = useState<any>(null);
  const [setupOpen, setSetupOpen] = useState(true);
  const [form, setForm] = useState({ serviceKey: '', nodeName: '' });
  const [flash, setFlash] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [apiDown, setApiDown] = useState(false);
  const [job, setJob] = useState<TgJob | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const jobPollRef = useRef<number | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);
  const jobLogRef = useRef('');
  const saveAbortRef = useRef<AbortController | null>(null);

  const stopJobPoll = () => {
    if (jobPollRef.current != null) {
      window.clearInterval(jobPollRef.current);
      jobPollRef.current = null;
    }
  };

  useEffect(() => stopJobPoll, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [job?.log]);

  const pingApi = async () => {
    try {
      await publicApi.get('/health', { timeout: 3000 });
      setApiDown(false);
      return true;
    } catch {
      setApiDown(true);
      return false;
    }
  };

  const load = (opts?: { live?: boolean }) => {
    const wantLive = !!opts?.live;
    // Fast path: DB-only /twingate (never shells out — Proxmox UI must not hang).
    api
      .get('/twingate', { timeout: 5000 })
      .then((r) => {
        setApiDown(false);
        setData(r.data);
        setSettings((s: any) => s || {
          serviceKeySet: !!r.data.configured,
          network: r.data.network,
          nodeName: r.data.nodeName,
          status: r.data.status,
        });
        setForm((f) => ({ ...f, nodeName: r.data.nodeName || f.nodeName || '' }));
        if (!r.data.configured) setSetupOpen(true);
      })
      .catch(() => {
        setApiDown(true);
        // Preserve prior fields — a blip during apply used to wipe `installed`
        // and show "Client not installed" next to authenticating.
        setData((prev: any) => ({
          ...(prev || {}),
          configured: prev?.configured ?? false,
          online: false,
          status: prev?.status || 'stopped',
          installed: prev?.installed,
          connecting: prev?.connecting,
          network: prev?.network || '',
          nodeName: prev?.nodeName || 'panel-host',
          message: 'Could not load Twingate status from the panel API.',
          apiDown: true,
        }));
      });

    // Live probe only on Refresh / after jobs — auto-load must never shell out
    // (hung twingate status on Proxmox LXC freezes Node workers / feels like UI hang).
    if (wantLive) {
      api
        .get('/twingate/live', { timeout: 6000 })
        .then((r) => {
          setApiDown(false);
          setData(r.data);
        })
        .catch(() => {
          /* keep fast snapshot */
        });
    }

    api
      .get('/twingate/settings', { timeout: 5000 })
      .then((r) => {
        setSettings(r.data);
        setForm((f) => ({ ...f, nodeName: r.data.nodeName || '' }));
        if (!r.data.serviceKeySet) setSetupOpen(true);
      })
      .catch(() => {
        /* ignore */
      });
  };

  useEffect(() => {
    // Paint from DB immediately — no live probe on first mount (Proxmox hang fix).
    setData((prev: any) =>
      prev || {
        configured: false,
        online: false,
        status: 'stopped',
        network: '',
        nodeName: 'panel-host',
        message: null,
      }
    );
    void pingApi().then((ok) => {
      if (ok) load({ live: false });
      else load({ live: false }); // still try — message set on failure
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-refresh while authenticating — DB-only (never shell out on interval).
  useEffect(() => {
    if (!data?.connecting && data?.status !== 'authenticating') return;
    const id = window.setInterval(() => load({ live: false }), 5000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.connecting, data?.status]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setFlash(null);
    saveAbortRef.current?.abort();
    const ac = new AbortController();
    saveAbortRef.current = ac;
    const hangTimer = window.setTimeout(() => ac.abort(), 15000);
    try {
      const pasted = form.serviceKey.trim();
      let serviceKey: string | undefined;
      if (pasted) {
        const v = validateServiceKeyPaste(pasted);
        if (!v.ok) {
          setFlash({ type: 'error', msg: v.error });
          throw new Error(v.error);
        }
        serviceKey = v.cleaned;
      }

      const healthy = await pingApi();
      if (!healthy) {
        const msg =
          'Panel API is not responding. On the device console (monitor+keyboard or SSH by LAN IP): sudo systemctl restart mt-billing-api nginx — if Twingate broke DNS: sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore';
        setFlash({ type: 'error', msg });
        throw new Error(msg);
      }

      await api.put(
        '/twingate/settings',
        {
          serviceKey,
          nodeName: form.nodeName,
        },
        { timeout: 12000, signal: ac.signal }
      );
      setFlash({ type: 'success', msg: 'Twingate settings saved.' });
      setForm((f) => ({ ...f, serviceKey: '' }));
      setApiDown(false);
      load({ live: false });
    } catch (e: any) {
      if (e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError' || e?.name === 'AbortError') {
        setFlash({
          type: 'error',
          msg: 'Save timed out after 15s — API is stuck. Restart: sudo systemctl restart mt-billing-api',
        });
      } else {
        const msg = formatTgError(e, 'Save failed');
        // Avoid double-flashing the same client-side validation message
        setFlash((prev) => (prev?.type === 'error' && prev.msg === e?.message ? prev : { type: 'error', msg }));
      }
      throw e;
    } finally {
      window.clearTimeout(hangTimer);
      setSaving(false);
    }
  };

  const pollJob = (action: string) => {
    stopJobPoll();
    const startedAt = Date.now();
    jobLogRef.current = '';
    setJob({ action, log: '', running: true, code: null, startedAt });
    setElapsed(0);
    const tick = async () => {
      try {
        const r = await api.get('/twingate/job', { timeout: 5000 });
        setElapsed(Math.round((Date.now() - startedAt) / 1000));
        const logText = r.data.log || '';
        jobLogRef.current = logText;
        setJob((j) => (j ? { ...j, log: logText } : j));
        // Soft-update badge while apply is still running
        if (/status=authenticating|still authenticating|status: authenticating/i.test(logText)) {
          setData((d: any) =>
            d ? { ...d, status: 'authenticating', connecting: true, installed: true } : d
          );
        }
        // End Working… as soon as apply soft-succeeds (even if job poll lags)
        const applySoftDone =
          /Apply finished with status=authenticating|Apply finished with status=online/i.test(logText) ||
          (/authenticating/i.test(logText) && /Coexistence applied|COEXIST\] Coexistence applied/i.test(logText));
        if (r.data.running && applySoftDone) {
          stopJobPoll();
          setJob((j) => (j ? { ...j, running: false, code: 0, log: logText } : j));
          setFlash({
            type: /authenticating/i.test(logText) ? 'error' : 'success',
            msg: /authenticating/i.test(logText)
              ? 'Apply finished but client is still authenticating — not stuck in Working. In Twingate Admin: Connector Online + grant this Service Account Resources (specific IPs) + Service Key Active. Then open the panel by LAN IP and Refresh.'
              : 'Twingate apply finished successfully.',
          });
          load({ live: true });
          setBusy(false);
          return;
        }
        if (!r.data.running) {
          stopJobPoll();
          const code = r.data.code;
          setJob((j) => (j ? { ...j, running: false, code } : j));
          const authStuck = /authenticating/i.test(logText) && code === 0;
          setFlash({
            type: code === 0 ? (authStuck ? 'error' : 'success') : 'error',
            msg:
              code === 0
                ? action === 'stop' || action === 'emergency-restore'
                  ? 'Twingate stopped and host DNS restored.'
                  : authStuck
                    ? 'Apply finished but client is still authenticating — not stuck in Working. In Twingate Admin: Connector Online + grant this Service Account Resources (specific IPs) + Service Key Active. Then Refresh.'
                    : 'Twingate apply finished successfully.'
                : `${action} failed (exit ${code}). If the panel lost internet, run Emergency restore (or SSH: sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore).`,
          });
          load({ live: true });
          setBusy(false);
        }
      } catch {
        /* API often dies mid-apply on RPi when Twingate rewrites DNS — stop spinning early */
        const logText = jobLogRef.current || '';
        const sawAuth =
          /authenticating/i.test(logText) && /Coexistence applied|COEXIST|Daemon responded/i.test(logText);
        if (sawAuth || Date.now() - startedAt > 35000) {
          stopJobPoll();
          setBusy(false);
          setApiDown(true);
          setJob((j) => (j ? { ...j, running: false, code: sawAuth ? 0 : 124 } : j));
          setFlash({
            type: 'error',
            msg: sawAuth
              ? 'Panel API dropped during Twingate apply (common on RPi). Open http://<LAN-IP>/login, then: sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore && sudo systemctl restart mt-billing-api nginx — Update the panel and retry.'
              : 'Lost contact with panel API while Twingate was working. On the console: sudo bash /opt/mt-billing/install/mt-billing-net-rescue.sh',
          });
        }
      }
    };
    void tick();
    jobPollRef.current = window.setInterval(tick, 1000);
  };

  const apply = async () => {
    setBusy(true);
    try {
      if (form.serviceKey.trim()) await save();
      await api.post('/twingate/apply', null, { timeout: 15000 });
      pollJob('apply');
    } catch (e: any) {
      setBusy(false);
      setFlash({ type: 'error', msg: formatTgError(e, 'Apply failed') });
    }
  };

  const toggle = async () => {
    setBusy(true);
    try {
      const r = await api.post('/twingate/toggle', null, { timeout: 15000 });
      pollJob(r.data.action || 'toggle');
    } catch (e: any) {
      setBusy(false);
      setFlash({ type: 'error', msg: formatTgError(e, 'Toggle failed') });
    }
  };

  const runCoexist = async () => {
    setBusy(true);
    try {
      await api.post('/twingate/coexist');
      pollJob('coexist');
    } catch (e: any) {
      setBusy(false);
      setFlash({ type: 'error', msg: e?.response?.data?.error || 'Coexist apply failed' });
    }
  };

  const emergencyRestore = async () => {
    if (!confirm('Stop Twingate and restore host DNS? Use this if the panel lost internet after connecting.')) return;
    setBusy(true);
    try {
      await api.post('/twingate/emergency-restore', null, { timeout: 20000 });
      pollJob('emergency-restore');
    } catch (e: any) {
      setBusy(false);
      setFlash({ type: 'error', msg: formatTgError(e, 'Emergency restore failed — run the same command on the console via SSH/LAN.') });
    }
  };

  if (!data) {
    return (
      <Layout title="Twingate">
        <LoadingPage />
      </Layout>
    );
  }

  return (
    <Layout title="Twingate">
      {flash && <Flash type={flash.type} message={flash.msg} onDismiss={() => setFlash(null)} />}

      {(apiDown || data?.apiDown || data?.message?.includes('Could not load')) && (
        <Card className="max-w-4xl mb-5 border-rose-300 bg-rose-50/80" interactive>
          <div className="flex gap-3 text-sm text-rose-950">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-rose-600" />
            <div className="space-y-2">
              <p className="font-semibold">Panel API not responding</p>
              <p>
                The page shell loaded, but <code className="font-mono text-xs">/api</code> is down or hung — that is why
                Save stays on &quot;Saving…&quot; and status shows stopped. Common after a bad Twingate attempt on RPi/PC.
              </p>
              <p className="font-medium">On the device (monitor+keyboard or SSH to the LAN IP):</p>
              <pre className="text-xs font-mono bg-white/90 border border-rose-200 rounded-lg px-3 py-2 overflow-x-auto whitespace-pre-wrap">
{`sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore
sudo systemctl restart mt-billing-api nginx
# then open the panel by LAN IP (e.g. http://192.168.x.x) — not the Cloudflare hostname`}
              </pre>
              <button
                type="button"
                className="btn-secondary text-sm"
                onClick={() => {
                  void pingApi().then((ok) => {
                    if (ok) {
                      setFlash({ type: 'success', msg: 'API is back.' });
                      load({ live: false });
                    } else {
                      setFlash({ type: 'error', msg: 'API still down — run the console commands above.' });
                    }
                  });
                }}
              >
                <RefreshCw size={14} /> Retry API
              </button>
            </div>
          </div>
        </Card>
      )}

      <PageHeader
        title="Twingate Remote Access"
        description="Connect this panel to OLTs and devices on other subnets via Twingate ZTNA."
        icon={Globe2}
        actions={
          <MobileOverflowCluster
            sheetTitle="Twingate actions"
            primary={
              <button type="button" className="btn-secondary shrink-0 px-3" onClick={() => setSetupOpen((v) => !v)}>
                <Settings size={16} /> Setup
              </button>
            }
            actions={[
              {
                key: 'refresh',
                label: 'Refresh',
                icon: RefreshCw,
                onClick: () => load({ live: true }),
                allowWrite: true,
              },
              {
                key: 'restore',
                label: 'Emergency restore',
                icon: Unplug,
                onClick: () => { void emergencyRestore(); },
                disabled: busy,
                destructive: true,
              },
              {
                key: 'coexist',
                label: 'Fix LAN coexistence',
                icon: Shield,
                onClick: () => { void runCoexist(); },
                disabled: busy,
              },
            ]}
          >
            <button type="button" className="btn-secondary shrink-0" onClick={() => load({ live: true })}>
              <RefreshCw size={16} /> Refresh
            </button>
            <button
              type="button"
              className="btn-secondary shrink-0 text-rose-700 border-rose-200"
              onClick={emergencyRestore}
              disabled={busy}
            >
              <Unplug size={16} /> Emergency restore
            </button>
            <button
              type="button"
              className="btn-secondary shrink-0"
              onClick={() => { void runCoexist(); }}
              disabled={busy}
            >
              <Shield size={16} /> Fix LAN coexistence
            </button>
            <button type="button" className="btn-secondary shrink-0" onClick={() => setSetupOpen((v) => !v)}>
              <Settings size={16} /> Setup
            </button>
          </MobileOverflowCluster>
        }
      />

      <Card className="max-w-4xl mb-5 border-sky-200 bg-sky-50/50" interactive>
        <div className="flex gap-3 text-sm text-sky-950">
          <Globe2 size={18} className="shrink-0 mt-0.5 text-sky-600" />
          <div className="space-y-1">
            <p className="font-semibold">Connector vs this panel (Client)</p>
            <p>
              <b>Connectors</b> (Admin → Connectors) sit on a LAN and publish it into Twingate. You already have
              Connected ones on Homelab — use those. A Connector named like <code className="font-mono text-xs">mtbilling</code>{' '}
              that says <b>Not yet connected</b> was never deployed; this page does <b>not</b> install Connectors.
            </p>
            <p>
              This page installs a headless <b>Client</b> with a <b>Service Key</b> (Admin → Services) so the panel can{' '}
              <i>reach</i> Resources through your existing Connectors. Paste a Service Key below — not a Connector
              deploy token.
            </p>
          </div>
        </div>
      </Card>

      {data.tunOk === false && (
        <Card className="max-w-4xl mb-5 border-rose-200 bg-rose-50/70" interactive>
          <div className="flex gap-3 text-sm text-rose-950">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-rose-600" />
            <div className="space-y-1">
              <p className="font-semibold">Missing /dev/net/tun (Twingate cannot start)</p>
              <p>
                Works on Proxmox once TUN is passed into the LXC. On <b>Raspberry Pi / Dell Wyse / PC flash</b> images,
                load the kernel module first:
              </p>
              <pre className="text-xs font-mono bg-white/90 border border-rose-200 rounded-lg px-3 py-2 overflow-x-auto whitespace-pre-wrap">
                {`sudo modprobe tun
ls -l /dev/net/tun
echo tun | sudo tee /etc/modules-load.d/tun.conf
# then retry Install & connect`}
              </pre>
              <p className="text-xs">
                Raspberry Pi 3 must be <b>64-bit</b> (<code className="font-mono">mt-billing-rpi-arm64</code> /{' '}
                <code className="font-mono">aarch64</code>). Twingate has no 32-bit armhf client. Wyse 3040 uses{' '}
                <code className="font-mono">mt-billing-pc-usb-amd64</code>.
              </p>
              <p className="text-xs">
                Proxmox LXC only: on the host run{' '}
                <code className="font-mono">scripts/proxmox-enable-twingate-tun.sh CTID</code> then{' '}
                <code className="font-mono">pct reboot CTID</code>.
              </p>
            </div>
          </div>
        </Card>
      )}

      {data.unsupportedArch && (
        <Card className="max-w-4xl mb-5 border-rose-200 bg-rose-50/70" interactive>
          <div className="flex gap-3 text-sm text-rose-950">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-rose-600" />
            <div className="space-y-1">
              <p className="font-semibold">Unsupported CPU architecture for Twingate ({data.arch})</p>
              <p>
                Re-flash Raspberry Pi with the 64-bit image <code className="font-mono">mt-billing-rpi-arm64.img.xz</code>.
                Twingate Client supports <b>amd64</b> and <b>arm64</b> only.
              </p>
            </div>
          </div>
        </Card>
      )}

      <Card className="max-w-4xl mb-5 border-amber-200 bg-amber-50/60" interactive>
        <div className="flex gap-3 text-sm text-amber-900">
          <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
          <div className="space-y-1">
            <p className="font-semibold">Cloudflare Tunnel + Twingate side-by-side</p>
            <p>
              Both can run together. After connecting Twingate, MT-Billing pins your local LAN routes and puts
              public DNS first so <b>cloudflared</b> and local devices keep working. Use <b>Fix LAN coexistence</b> anytime
              routes look wrong. Twingate Resources should be <b>specific remote device IPs</b> — never broad CIDRs that
              include this panel’s LAN.
            </p>
            <p>
              Twingate rewrites DNS to <code className="font-mono text-xs">100.95.*</code> by default; coexistence rewrites
              it to public/local first. If the panel still looks offline, click <b>Emergency restore</b>, or SSH:
            </p>
            <pre className="text-xs font-mono bg-white/80 border border-amber-200 rounded-lg px-3 py-2 overflow-x-auto">
              sudo bash /opt/mt-billing/install/mt-billing-twingate.sh emergency-restore
            </pre>
            <p>
              If SSH / remote terminal dies after Install &amp; connect, plug in a monitor+keyboard and run the same
              command (or <code className="font-mono text-xs">sudo bash /opt/mt-billing/install/mt-billing-net-rescue.sh</code>
              ). Then reconnect by <b>LAN IP</b>, not hostname.
            </p>
            <p>
              A <b>network watchdog</b> (installed on update / Twingate apply) rewrites DNS every minute if Twingate
              puts <code className="font-mono text-xs">100.95.*</code> first again — that is what causes login to fail
              &quot;after some time&quot; on Proxmox, RPi, and Wyse.
            </p>
            <p>
              In Twingate Admin: keep the Connector online, and define Resources as <b>specific device IPs</b> — not broad{' '}
              <code className="font-mono text-xs">192.168.0.0/16</code> ranges that include this panel.
            </p>
          </div>
        </div>
      </Card>

      {setupOpen && (
        <Card title="Twingate setup" className="max-w-4xl mb-5" interactive>
          <div className="space-y-3">
            <p className="text-sm text-slate-500">
              Use a <b>Service Key</b> (Admin → Services) — headless auth is automatic; there is no Accept / approve
              click. Paste the <b>entire</b> JSON (must include <code className="font-mono text-xs">version</code>,{' '}
              <code className="font-mono text-xs">network</code>, and the full <code className="font-mono text-xs">private_key</code>
              ). You need an online <b>Connector</b>, <b>Resources</b> (OLT/router IPs), and this Service granted those
              Resources. Then Save, then Install &amp; connect.
            </p>
            <FormField
              label="Service Key (JSON)"
              hint={
                settings?.serviceKeySet
                  ? 'Key is saved. Leave blank to keep current.'
                  : 'Must start with {"version":…,"network":"your-net",…} — not just private_key'
              }
            >
              <textarea
                className="input font-mono text-xs min-h-[120px]"
                placeholder={settings?.serviceKeySet ? '•••••••• (saved)' : '{"version":"1","network":"…",…}'}
                value={form.serviceKey}
                onChange={(e) => setForm({ ...form, serviceKey: e.target.value })}
              />
            </FormField>
            <FormField label="Node name (this panel)">
              <input
                className="input"
                value={form.nodeName}
                onChange={(e) => setForm({ ...form, nodeName: e.target.value })}
                placeholder="mt-billing-panel"
              />
            </FormField>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  void save().catch(() => {
                    /* flash already set */
                  });
                }}
                disabled={saving || busy}
              >
                {saving ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Saving…
                  </>
                ) : (
                  'Save settings'
                )}
              </button>
              <button type="button" className="btn-primary" onClick={apply} disabled={busy || saving}>
                {busy && job?.running ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Working… {elapsed}s
                  </>
                ) : (
                  'Install & connect'
                )}
              </button>
              <button type="button" className="btn-secondary" onClick={toggle} disabled={busy || saving || !data.configured}>
                {data.online || data.connecting || data.status === 'authenticating' ? 'Disconnect' : 'Start'}
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card className="max-w-4xl mb-5" interactive>
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center">
            <Shield size={20} />
          </div>
          <div>
            <div className="font-bold text-slate-800">{data.nodeName || 'panel-host'}</div>
            <div className="text-xs text-slate-400">
              {data.network ? `Network: ${data.network}` : 'Network not configured'}
              {data.installed ? ' · Client installed' : ' · Client not installed'}
              {typeof data.resourceCount === 'number' ? ` · ${data.resourceCount} resource(s)` : ''}
              {data.dns ? ` · DNS: ${data.dns}` : ''}
            </div>
          </div>
          <div className="ml-auto">
            <StatusBadge
              status={
                data.online
                  ? 'online'
                  : data.status === 'authenticating' || data.connecting
                    ? 'authenticating'
                    : data.status === 'error'
                      ? 'offline'
                      : data.status || 'offline'
              }
            />
          </div>
        </div>
        {data.message && <p className="text-sm text-amber-700 mt-3">{data.message}</p>}
        {data.warning && <p className="text-sm text-rose-600 mt-2">{data.warning}</p>}
      </Card>

      {(data.status === 'authenticating' || data.connecting) && (
        <Card className="max-w-4xl mb-5 border-amber-300 bg-amber-50/80" interactive>
          <div className="flex gap-3 text-sm text-amber-950">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
            <div className="space-y-2">
              <p className="font-semibold">Stuck on authenticating?</p>
              <p>
                The daemon is up — Install &amp; connect will no longer spin forever. Headless Service Keys have{' '}
                <b>no Accept button</b>. Fix these in Twingate Admin for network <code className="font-mono text-xs">{data.network || '…'}</code>:
              </p>
              <ol className="list-decimal ml-5 space-y-1">
                <li>Remote Network <b>Connector</b> is Online (the one on Proxmox/that LAN).</li>
                <li>This <b>Service Account</b> is granted <b>Resources</b> (specific OLT/router IPs — not broad LAN CIDRs).</li>
                <li>Service Key is <b>Active</b> (not revoked). Re-paste a new key if unsure.</li>
                <li>
                  This host can reach the internet on HTTPS/443 (test:{' '}
                  <code className="font-mono text-xs">curl -I https://{twingateCloudHost(data.network)}/</code>).
                </li>
              </ol>
              <p>
                Then click <b>Refresh</b>. If the panel dies, use Emergency restore / LAN IP.
              </p>
            </div>
          </div>
        </Card>
      )}

      {job && (
        <Card title={`Job: ${job.action}${job.running ? ' (running)' : ''}`} className="max-w-4xl mb-5" interactive>
          <pre
            ref={logRef}
            className="text-xs font-mono bg-slate-950 text-slate-200 rounded-lg p-3 max-h-64 overflow-auto whitespace-pre-wrap"
          >
            {job.log || 'Waiting for output…'}
          </pre>
        </Card>
      )}
    </Layout>
  );
}
