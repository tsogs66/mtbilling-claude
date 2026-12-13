import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Settings as SettingsIcon, Sun, Moon, Anchor, Cog, Network, Database as DbIcon, Bot, Clock, KeyRound,
  Router as RouterIcon, Globe2, Download, Trash2, RefreshCw, Plus, Pencil, Power, Cloud, Wifi, Loader2, AlertCircle, Upload, FileCheck, RadioTower,
  Palette, Binary, Satellite, Usb, ExternalLink, Monitor, Smartphone,
} from 'lucide-react';
import Layout from '../components/Layout';
import {
  StatusBadge, TabBar, Flash, LoadingPage, SettingsSection, Modal, ModalFooter, FormField,
} from '../components/ui';
import { api } from '../api';
import { usePageTab } from '../lib/usePageTab';
import { useTheme, THEME_IDS, type ThemeId } from '../context/ThemeContext';

const TABS = [
  { key: 'panel', label: 'Panel Settings', icon: SettingsIcon },
  { key: 'cloudflare', label: 'Cloudflare Tunnel', icon: Cloud },
  { key: 'ngrok', label: 'Ngrok Remote Access', icon: Globe2 },
  { key: 'database', label: 'Database Management', icon: DbIcon },
  { key: 'sync', label: 'Local PC Sync', icon: RefreshCw },
  { key: 'ai', label: 'AI Settings', icon: Bot },
  { key: 'time', label: 'Time Synchronization', icon: Clock },
  { key: 'account', label: 'Account & Security', icon: KeyRound },
  { key: 'routers', label: 'Router Management', icon: RouterIcon },
  { key: 'acs', label: 'TR-069 / GenieACS', icon: RadioTower },
] as const;

export default function SystemSettings() {
  // Persisted, so coming back to Settings lands where you left off.
  const [tab, setTab] = usePageTab('systemSettings', TABS.map((t) => t.key), 'panel');
  const [app, setApp] = useState<any>(null);
  const [banner, setBanner] = useState('');

  const load = () => api.get('/settings/app').then((r) => setApp(r.data));
  useEffect(() => {
    load();
  }, []);

  const flash = (m: string) => {
    setBanner(m);
    setTimeout(() => setBanner(''), 4000);
  };
  const setA = (patch: any) => setApp((s: any) => ({ ...s, ...patch }));
  const saveApp = async (extra: any = {}) => {
    const r = await api.put('/settings/app', { ...app, ...extra });
    setApp(r.data);
    flash('Settings saved.');
  };

  if (!app) {
    return (
      <Layout title="System Settings">
        <LoadingPage />
      </Layout>
    );
  }

  return (
    <Layout title="System Settings">
      <Flash message={banner} onDismiss={() => setBanner('')} />

      <TabBar tabs={[...TABS]} active={tab} onChange={setTab} className="mb-5" />

      {tab === 'panel' && (
        <>
          <PanelSettings app={app} setA={setA} save={saveApp} />
          <AndroidAppInstall />
          <ServerRestart flash={flash} />
        </>
      )}
      {tab === 'cloudflare' && <CloudflareTunnelSettings app={app} setA={setA} save={saveApp} flash={flash} reload={load} />}
      {tab === 'ngrok' && <NgrokSettings app={app} setA={setA} save={saveApp} flash={flash} reload={load} />}
      {tab === 'database' && <DatabaseManagement flash={flash} />}
      {tab === 'sync' && <LocalPcSync flash={flash} />}
      {tab === 'ai' && <AiSettings app={app} setA={setA} save={saveApp} />}
      {tab === 'time' && <TimeSync app={app} setA={setA} save={saveApp} flash={flash} />}
      {tab === 'account' && (
        <>
          <AccountReset flash={flash} />
          <TwoFactorAuth flash={flash} />
        </>
      )}
      {tab === 'routers' && <RouterManagement flash={flash} />}
      {tab === 'acs' && <GenieAcsSettings flash={flash} />}
    </Layout>
  );
}

function PanelSettings({ app, setA, save }: any) {
  const { theme, setTheme } = useTheme();
  const themes: { key: ThemeId; label: string; Icon: typeof Sun; hint: string }[] = [
    { key: 'light', label: 'Light', Icon: Sun, hint: 'Clean daylight panel' },
    { key: 'dark', label: 'Dark', Icon: Moon, hint: 'Low-light operations' },
    { key: 'onepiece', label: 'One Piece', Icon: Anchor, hint: 'Nautical map art · gold & crimson' },
    { key: 'steampunk', label: 'Steampunk', Icon: Cog, hint: 'Brass, copper & engraved gears' },
    { key: 'isptech', label: 'Snapshot', Icon: Network, hint: 'Landing navy glass · orange + cyan' },
    { key: 'blueglass', label: 'Blue Glass', Icon: Palette, hint: 'Elegant sapphire glass · sky accents' },
    { key: 'matrix', label: 'Matrix Glass', Icon: Binary, hint: 'Futuristic matrix rain · orange glass' },
    { key: 'orbital', label: 'Orbital Net', Icon: Satellite, hint: 'Satellites & towers · optical signal routing' },
  ];
  const selectTheme = (key: ThemeId) => {
    setA({ theme: key });
    setTheme(key);
  };
  // Sync saved theme into provider when settings load
  useEffect(() => {
    if (THEME_IDS.includes(app?.theme)) {
      if (app.theme !== theme) setTheme(app.theme);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app?.theme]);

  return (
    <SettingsSection icon={SettingsIcon} title="Panel Settings">
      <div className="space-y-5 max-w-2xl">
        <div>
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Theme</span>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 rounded-xl border border-slate-200 overflow-hidden">
            {themes.map(({ key, label, Icon, hint }) => (
              <button
                key={key}
                type="button"
                onClick={() => selectTheme(key)}
                className={`flex flex-col items-center justify-center gap-1 py-3 px-2 text-sm ${
                  (app.theme || theme) === key
                    ? 'bg-white text-brand-600 font-medium shadow-inner'
                    : 'bg-slate-50 text-slate-500 hover:bg-white'
                }`}
              >
                <span className="flex items-center gap-1.5"><Icon size={16} /> {label}</span>
                <span className="text-[10px] text-slate-400 font-normal">{hint}</span>
              </button>
            ))}
          </div>
        </div>
        <label className="block max-w-xs">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Currency</span>
          <select className="input" value={app.currency} onChange={(e) => setA({ currency: e.target.value })}>
            <option value="PHP">PHP (₱)</option>
            <option value="USD">USD ($)</option>
            <option value="EUR">EUR (€)</option>
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Public pay portal URL</span>
          <input
            className="input font-mono text-sm"
            placeholder="https://billing.yourisp.com"
            value={app.public_base_url || ''}
            onChange={(e) => setA({ public_base_url: e.target.value })}
          />
          <span className="text-xs text-slate-400 mt-1 block">
            Globally reachable URL for subscriber payment links (domain, Cloudflare Tunnel, or ngrok). Also editable under Payment Links.
          </span>
        </label>
        <div className="flex justify-end">
          <button type="button" className="btn-primary" onClick={() => save({ theme: app.theme || theme })}>Save Panel Settings</button>
        </div>
      </div>
    </SettingsSection>
  );
}

function ServerRestart({ flash }: { flash: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const restart = async () => {
    setBusy(true);
    try {
      await api.post('/settings/restart-server');
      flash('Server restart initiated. Waiting for API to come back…');
      setConfirm(false);
      // Poll health until the API is back (tsx watch / systemd / self-respawn)
      let tries = 0;
      const tick = async () => {
        tries += 1;
        try {
          await api.get('/health');
          flash('API server is back online.');
          setBusy(false);
        } catch {
          if (tries < 30) setTimeout(tick, 1000);
          else {
            flash('Restart sent. If the panel stays offline, start the API process manually.');
            setBusy(false);
          }
        }
      };
      setTimeout(tick, 1500);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Restart failed.');
      setBusy(false);
    }
  };

  return (
    <SettingsSection icon={Power} title="Server Restart" className="mt-5">
      <div className="max-w-2xl space-y-4">
        <p className="text-sm text-slate-500">
          Restart the API service. Active sessions will be disconnected briefly. Use this after configuration changes or updates that require a full service restart.
        </p>
        {!confirm ? (
          <button type="button" className="btn-secondary border-rose-200 text-rose-700 hover:bg-rose-50" onClick={() => setConfirm(true)}>
            <Power size={16} /> Restart API server
          </button>
        ) : (
          <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-4 space-y-3">
            <p className="text-sm text-rose-800 font-medium">Restart the API server now? The panel may be unavailable for a few seconds.</p>
            <div className="flex gap-2">
              <button type="button" className="btn-primary bg-rose-600 hover:bg-rose-700 from-rose-600 to-rose-700" onClick={restart} disabled={busy}>
                {busy ? 'Restarting…' : 'Yes, restart now'}
              </button>
              <button type="button" className="btn-secondary" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}

/** Same-origin download proxied by the panel (see GET /api/android/app.apk).
 *  Streaming through the panel avoids GitHub's cross-host signed-CDN redirect,
 *  which on restricted ISP/appliance networks left the APK stalling near 100%. */
const ANDROID_APK_URL = '/api/android/app.apk';
/** Rolling "android-latest" release page (auto-rebuilt from main on every push). */
const ANDROID_RELEASE_URL =
  'https://github.com/tsogs66/MT-Billing/releases/tag/android-latest';

function AndroidAppInstall() {
  const [staffVc, setStaffVc] = useState('');
  const [staffVn, setStaffVn] = useState('1.0');
  const [staffApk, setStaffApk] = useState('');
  const [staffBusy, setStaffBusy] = useState(false);

  useEffect(() => {
    api.get('/settings/staff-android').then((r) => {
      setStaffVc(String(r.data?.versionCode ?? 0));
      setStaffVn(String(r.data?.versionName ?? '1.0'));
      setStaffApk(String(r.data?.apkUrl ?? ''));
    }).catch(() => undefined);
  }, []);

  const saveStaffAndroid = async () => {
    setStaffBusy(true);
    try {
      const r = await api.put('/settings/staff-android', {
        versionCode: Number(staffVc) || 0,
        versionName: staffVn,
        apkUrl: staffApk,
      });
      setStaffVc(String(r.data?.versionCode ?? 0));
      setStaffVn(String(r.data?.versionName ?? '1.0'));
      setStaffApk(String(r.data?.apkUrl ?? ''));
    } finally {
      setStaffBusy(false);
    }
  };

  return (
    <SettingsSection icon={Smartphone} title="Android App" className="mt-5">
      <div className="max-w-3xl">
        <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
              <Smartphone size={22} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-bold text-slate-900">Install the Android app</div>
              <p className="text-sm text-slate-600 mt-1 leading-relaxed">
                Native Android shell for this panel. The APK below is auto-built from the latest update,
                so it always matches the version currently running here. On first launch, enter this
                panel&apos;s URL, then sign in with your usual credentials.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  className="btn-primary inline-flex items-center gap-2 text-sm"
                  href={ANDROID_APK_URL}
                  download="mt-billing.apk"
                >
                  <Download size={16} /> Download Android app (APK)
                </a>
                <a
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                  href={ANDROID_RELEASE_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={16} /> Release notes
                </a>
              </div>
              <ol className="mt-3 text-xs text-slate-500 space-y-1 list-decimal pl-4 leading-relaxed">
                <li>Open this page on the Android device (or transfer <code className="text-slate-700">app-debug.apk</code> to it).</li>
                <li>Tap the APK and allow <b>&ldquo;Install unknown apps&rdquo;</b> for your browser/files app when prompted.</li>
                <li>It is a debug build (unsigned), so Android may show an &ldquo;app not verified&rdquo; notice — that is expected.</li>
                <li>Launch the app, enter this panel&apos;s URL, then sign in.</li>
                <li>
                  <b>In-place updates:</b> set published build number to match the GitHub release (e.g.{' '}
                  <code className="text-slate-700">android-apps-v8</code> → version code <b>8</b>). The app prompts
                  and opens the system installer. Use the same APK series; if Android says &ldquo;App not installed&rdquo;,
                  uninstall once (old signature) then install from GitHub CI builds.
                </li>
              </ol>
              <div className="mt-4 pt-4 border-t border-emerald-500/20 space-y-2">
                <div className="text-sm font-semibold text-slate-800">Staff app in-app update</div>
                <div className="grid sm:grid-cols-3 gap-2">
                  <FormField label="Published version code">
                    <input className="input text-sm" value={staffVc} onChange={(e) => setStaffVc(e.target.value)} placeholder="8" />
                  </FormField>
                  <FormField label="Version name">
                    <input className="input text-sm" value={staffVn} onChange={(e) => setStaffVn(e.target.value)} placeholder="1.0.8" />
                  </FormField>
                  <FormField label="APK URL (HTTPS)">
                    <input className="input text-sm font-mono" value={staffApk} onChange={(e) => setStaffApk(e.target.value)} placeholder="https://github.com/.../mt-billing-debug.apk" />
                  </FormField>
                </div>
                <button type="button" className="btn-secondary text-sm" onClick={() => void saveStaffAndroid()} disabled={staffBusy}>
                  {staffBusy ? 'Saving…' : 'Save staff Android update settings'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}

function CloudflareTunnelSettings({ app, setA, save, flash, reload }: any) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const refreshStatus = async () => {
    try {
      const r = await api.get('/cloudflare-tunnel/status');
      setA({
        cf_tunnel_status: r.data.status,
        cf_tunnel_url: r.data.url || r.data.cf_tunnel_url,
        public_base_url: r.data.public_base_url ?? app.public_base_url,
      });
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    refreshStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = async () => {
    setBusy(true);
    try {
      const r = await api.post('/cloudflare-tunnel/toggle');
      flash(r.data.status === 'running' ? `Tunnel started: ${r.data.url}` : 'Tunnel stopped.');
      reload();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Failed to toggle Cloudflare Tunnel.');
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    try {
      await save(token ? { cf_tunnel_token: token } : {});
      const r = await api.post('/cloudflare-tunnel/apply');
      flash(r.data.url ? `Tunnel running at ${r.data.url}` : 'Cloudflare Tunnel applied.');
      setToken('');
      reload();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Apply failed. On the LXC you may need: sudo bash install/mt-billing-grant-updater-root.sh');
    } finally {
      setBusy(false);
    }
  };

  const status = app.cf_tunnel_status === 'running' ? 'running' : app.cf_tunnel_status === 'error' ? 'offline' : 'offline';
  const url = app.cf_tunnel_url || (app.cf_tunnel_hostname ? `https://${app.cf_tunnel_hostname}` : '');

  return (
    <SettingsSection icon={Cloud} title="Cloudflare Tunnel">
      <div className="space-y-4 max-w-2xl">
        <p className="text-sm text-slate-500">
          Expose the panel website and subscriber payment links with Cloudflare Tunnel — no port-forwarding or DynDNS required.
          Prefer the dedicated{' '}
          <Link to="/cloudflare" className="text-brand-600 hover:underline font-medium">
            Cloudflare Tunnel
          </Link>{' '}
          page to paste your connector token and copy the website login link.
          Create a tunnel in{' '}
          <a
            href="https://one.dash.cloudflare.com/"
            target="_blank"
            rel="noreferrer"
            className="text-brand-600 hover:underline font-medium"
          >
            Cloudflare Zero Trust
          </a>
          , add a Public Hostname pointing to{' '}
          <code className="text-slate-600">http://127.0.0.1:{app.cf_tunnel_port || 80}</code>, then paste the connector token below.
        </p>

        <div className="flex items-center justify-between rounded-lg border border-slate-100 px-4 py-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-700">Tunnel status</div>
            <div className="text-xs text-slate-400 truncate">{url || 'Not running'}</div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <StatusBadge status={status} />
            <button type="button" className="btn-secondary text-xs py-1.5" onClick={refreshStatus} disabled={busy}>
              <RefreshCw size={14} />
            </button>
            <button type="button" className="btn-primary" onClick={toggle} disabled={busy}>
              {app.cf_tunnel_status === 'running' ? 'Stop' : 'Start'} Tunnel
            </button>
          </div>
        </div>

        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">
            Tunnel token {app.cf_tunnel_token_set && <span className="text-emerald-600 text-xs">(saved)</span>}
          </span>
          <input
            className="input font-mono text-sm"
            type="password"
            placeholder={app.cf_tunnel_token_set ? '••••••• (leave blank to keep)' : 'eyJhIjoi... (Cloudflare install token)'}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Public hostname</span>
            <input
              className="input font-mono text-sm"
              placeholder="pay.yourdomain.com"
              value={app.cf_tunnel_hostname || ''}
              onChange={(e) => setA({ cf_tunnel_hostname: e.target.value })}
            />
            <span className="text-xs text-slate-400 mt-1 block">
              Must be a hostname on your Cloudflare zone (not the pay.yourisp.com example).
            </span>
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Local service port</span>
            <input
              className="input"
              type="number"
              value={app.cf_tunnel_port ?? 80}
              onChange={(e) => setA({ cf_tunnel_port: Number(e.target.value) || 80 })}
            />
            <span className="text-xs text-slate-400 mt-1 block">Must match Cloudflare → http://127.0.0.1:PORT</span>
          </label>
        </div>

        <div className="rounded-lg bg-slate-50 border border-slate-100 px-3 py-2 text-xs text-slate-500 space-y-1">
          <div>
            CLI alternative:{' '}
            <code className="text-slate-700">sudo bash /opt/mt-billing/install/mt-billing-cloudflare-tunnel.sh --token … --hostname pay.yourdomain.com</code>
          </div>
          <div>
            First-time panel control may need:{' '}
            <code className="text-slate-700">sudo bash /opt/mt-billing/install/mt-billing-grant-updater-root.sh</code>
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => save(token ? { cf_tunnel_token: token } : {})}
          >
            Save settings
          </button>
          <button type="button" className="btn-primary" disabled={busy} onClick={apply}>
            {busy ? 'Working…' : 'Install & start tunnel'}
          </button>
        </div>
      </div>
    </SettingsSection>
  );
}

function GenieAcsSettings({ flash }: { flash: (m: string) => void }) {
  const [cfg, setCfg] = useState<any>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.get('/acs/config').then((r) => setCfg(r.data));
  useEffect(() => {
    load();
  }, []);

  if (!cfg) return <LoadingPage />;

  const setC = (patch: Record<string, unknown>) => setCfg((s: any) => ({ ...s, ...patch }));

  const save = async () => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        enabled: !!cfg.enabled,
        nbiUrl: cfg.nbiUrl,
        uiUrl: cfg.uiUrl,
        username: cfg.username,
        autolinkEnabled: !!cfg.autolinkEnabled,
        autolinkIntervalMin: Number(cfg.autolinkIntervalMin) || 15,
        provisionTags: !!cfg.provisionTags,
        provisionOnInstall: !!cfg.provisionOnInstall,
        cwmpUrl: cfg.cwmpUrl || '',
      };
      if (password.trim()) body.password = password;
      const r = await api.put('/acs/config', body);
      setCfg(r.data);
      setPassword('');
      flash('GenieACS settings saved.');
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const r = await api.post('/acs/test');
      flash(r.data.message || (r.data.ok ? 'Connected' : 'Failed'));
    } catch (e: any) {
      flash(e?.response?.data?.message || 'Test failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection icon={RadioTower} title="TR-069 / GenieACS (customer CPE)">
      <div className="space-y-4 max-w-2xl">
        <p className="text-sm text-slate-500">
          Run{' '}
          <a href="https://docs.genieacs.com/en/latest/installation-guide.html" className="text-brand-600 hover:underline" target="_blank" rel="noreferrer">
            GenieACS
          </a>{' '}
          on this host or a management VM. CPEs (Huawei HG8145, etc.) must reach CWMP on TCP <b>7547</b> and use your ACS URL.
          MikroTik PPPoE/IPoE is unchanged — ACS manages the home router separately.
        </p>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={!!cfg.enabled} onChange={(e) => setC({ enabled: e.target.checked })} />
          Enable TR-069 integration in MT-Billing
        </label>
        <FormField label="GenieACS NBI URL">
          <input className="input font-mono text-sm" value={cfg.nbiUrl || ''} onChange={(e) => setC({ nbiUrl: e.target.value })} placeholder="http://127.0.0.1:7557" />
        </FormField>
        <FormField label="GenieACS UI URL (optional)">
          <input className="input font-mono text-sm" value={cfg.uiUrl || ''} onChange={(e) => setC({ uiUrl: e.target.value })} placeholder="http://127.0.0.1:3000" />
        </FormField>
        <div className="grid grid-cols-2 gap-4">
          <FormField label="NBI username (if configured)">
            <input className="input text-sm" value={cfg.username || ''} onChange={(e) => setC({ username: e.target.value })} autoComplete="off" />
          </FormField>
          <FormField label={`NBI password ${cfg.passwordSet ? '(saved)' : ''}`}>
            <input className="input text-sm" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={cfg.passwordSet ? 'Leave blank to keep' : 'Optional'} autoComplete="new-password" />
          </FormField>
        </div>
        <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-800">Autolink &amp; provisioning</div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={cfg.autolinkEnabled !== false} onChange={(e) => setC({ autolinkEnabled: e.target.checked })} />
            Autolink CPEs to subscribers (PPP username, tags, CPE MAC, MikroTik caller-id)
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={cfg.provisionTags !== false} onChange={(e) => setC({ provisionTags: e.target.checked })} />
            Apply GenieACS tags on link (mtbilling:sub, username, account, profile, status)
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={cfg.provisionOnInstall !== false} onChange={(e) => setC({ provisionOnInstall: e.target.checked })} />
            On new-install job completion: autolink, tag, refresh TR-069 tree
          </label>
          <FormField label="Autolink interval (minutes)" hint="Background sync when autolink is enabled.">
            <input className="input text-sm w-32" type="number" min={5} max={240} value={cfg.autolinkIntervalMin ?? 15} onChange={(e) => setC({ autolinkIntervalMin: Number(e.target.value) })} />
          </FormField>
          <FormField label="CWMP ACS URL (optional)" hint="Pushed to CPE on install when set (Huawei ManagementServer.URL).">
            <input className="input font-mono text-sm" value={cfg.cwmpUrl || ''} onChange={(e) => setC({ cwmpUrl: e.target.value })} placeholder="http://your-genieacs:7547/" />
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          <Link to="/cpe-tr069" className="btn-secondary text-sm">
            Open CPE manager
          </Link>
          <button type="button" className="btn-secondary" disabled={busy} onClick={test}>
            Test connection
          </button>
          <button type="button" className="btn-primary" disabled={busy} onClick={save}>
            Save
          </button>
        </div>
      </div>
    </SettingsSection>
  );
}

function NgrokSettings({ app, setA, save, flash, reload }: any) {
  const [token, setToken] = useState('');
  const toggle = async () => {
    try {
      const r = await api.post('/ngrok/toggle');
      flash(r.data.status === 'running' ? `Tunnel started: ${r.data.url}` : 'Tunnel stopped.');
      reload();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Failed to toggle tunnel.');
    }
  };
  return (
    <SettingsSection icon={Globe2} title="Ngrok Remote Access">
      <div className="space-y-4 max-w-2xl">
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
          Simulated for demo — use Cloudflare Tunnel for real remote access.{' '}
          <Link to="/cloudflare" className="font-semibold text-amber-950 underline underline-offset-2">
            Open Cloudflare Tunnel
          </Link>
        </div>
        <p className="text-sm text-slate-500">Expose the panel securely over the internet via an ngrok tunnel.</p>
        <div className="flex items-center justify-between rounded-lg border border-slate-100 px-4 py-3">
          <div>
            <div className="text-sm font-medium text-slate-700">Tunnel status</div>
            <div className="text-xs text-slate-400">{app.ngrok_url ? app.ngrok_url : 'Not running'}</div>
          </div>
          <div className="flex items-center gap-3">
            <StatusBadge status={app.ngrok_status === 'running' ? 'running' : 'offline'} />
            <button className="btn-primary" onClick={toggle}>{app.ngrok_status === 'running' ? 'Stop' : 'Start'} Tunnel</button>
          </div>
        </div>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Auth Token {app.ngrok_authtoken_set && <span className="text-emerald-600 text-xs">(saved)</span>}</span>
          <input className="input" type="password" placeholder={app.ngrok_authtoken_set ? '••••••• (leave blank to keep)' : 'ngrok authtoken'} value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
        <div className="grid grid-cols-2 gap-4">
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Region</span>
            <select className="input" value={app.ngrok_region} onChange={(e) => setA({ ngrok_region: e.target.value })}>
              {['us', 'eu', 'ap', 'au', 'sa', 'jp', 'in'].map((r) => <option key={r} value={r}>{r.toUpperCase()}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Local Port</span>
            <input className="input" type="number" value={app.ngrok_port} onChange={(e) => setA({ ngrok_port: Number(e.target.value) })} />
          </label>
        </div>
        <div className="flex justify-end">
          <button className="btn-primary" onClick={() => save(token ? { ngrok_authtoken: token } : {})}>Save Ngrok Settings</button>
        </div>
      </div>
    </SettingsSection>
  );
}

/**
 * Gzip a file client-side before upload when the browser supports it. This
 * both speeds up the transfer and, more importantly, gives large backups a
 * real chance of staying under a reverse tunnel's hard request-size cap
 * (e.g. Cloudflare Tunnel's ~100MB, which no server-side limit can raise).
 * Falls back to the original file untouched on older browsers.
 */
async function maybeGzip(file: File): Promise<{ body: Blob; gzipped: boolean }> {
  if (typeof CompressionStream === 'undefined') return { body: file, gzipped: false };
  try {
    const stream = file.stream().pipeThrough(new CompressionStream('gzip'));
    const body = await new Response(stream).blob();
    return { body, gzipped: true };
  } catch {
    return { body: file, gzipped: false };
  }
}

function DatabaseManagement({ flash }: any) {
  const [backups, setBackups] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [categories, setCategories] = useState<{ id: string; label: string; tables: string[] }[]>([]);
  const [selCats, setSelCats] = useState<Set<string>>(new Set(['settings', 'clients', 'network', 'reports']));
  const [selectiveFile, setSelectiveFile] = useState<any>(null);
  const [selectedFile, setSelectedFile] = useState<{
    file: File;
    name: string;
    size: number;
    status: 'reading' | 'ready' | 'error';
    error?: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [downloadJob, setDownloadJob] = useState<{
    name: string;
    phase: 'preparing' | 'downloading' | 'starting' | 'done' | 'error';
    percent?: number;
    error?: string;
  } | null>(null);
  const [restoreJob, setRestoreJob] = useState<{
    fileName: string;
    phase: 'uploading' | 'restarting' | 'done' | 'error';
    percent?: number;
    error?: string;
  } | null>(null);
  const [autoBackup, setAutoBackup] = useState({
    enabled: false,
    everyHours: 24,
    retainCount: 14,
    lastAt: null as string | null,
  });
  const [autoBusy, setAutoBusy] = useState(false);

  const load = () => api.get('/db/backups').then((r) => setBackups(r.data));
  const loadAutoBackup = () =>
    api
      .get('/backup-auto/settings')
      .then((r) =>
        setAutoBackup({
          enabled: !!r.data.enabled,
          everyHours: Number(r.data.everyHours) || 24,
          retainCount: Number(r.data.retainCount) || 14,
          lastAt: r.data.lastAt || null,
        })
      )
      .catch(() => undefined);

  useEffect(() => {
    load();
    loadAutoBackup();
    api
      .get('/db/backup-categories')
      .then((r) => setCategories(r.data.categories || []))
      .catch(() => undefined);
  }, []);

  const createBackup = async () => {
    setBusy(true);
    try {
      await api.post('/db/backup');
      flash('Backup created.');
      load();
    } finally {
      setBusy(false);
    }
  };

  const saveAutoBackup = async () => {
    setAutoBusy(true);
    try {
      const r = await api.put('/backup-auto/settings', {
        enabled: autoBackup.enabled,
        everyHours: autoBackup.everyHours,
        retainCount: autoBackup.retainCount,
      });
      setAutoBackup({
        enabled: !!r.data.enabled,
        everyHours: Number(r.data.everyHours) || 24,
        retainCount: Number(r.data.retainCount) || 14,
        lastAt: r.data.lastAt || null,
      });
      flash('Auto-backup settings saved.');
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Could not save auto-backup settings');
    } finally {
      setAutoBusy(false);
    }
  };

  const runAutoBackupNow = async () => {
    setAutoBusy(true);
    try {
      const r = await api.post('/backup-auto/run');
      flash(r.data?.name ? `Backup created: ${r.data.name}` : 'Auto-backup completed.');
      await loadAutoBackup();
      load();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Auto-backup failed');
    } finally {
      setAutoBusy(false);
    }
  };

  const createSelectiveBackup = async () => {
    const cats = [...selCats];
    if (!cats.length) {
      flash('Select at least one category.');
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/db/backup/selective', { categories: cats });
      flash(`Selective backup created: ${r.data.name} (${(r.data.tables || []).length} tables)`);
      load();
      // Download JSON
      const dl = await api.get(`/db/backups/${r.data.name}/download`, { responseType: 'blob' });
      const url = URL.createObjectURL(dl.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = r.data.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Selective backup failed');
    } finally {
      setBusy(false);
    }
  };

  const restoreSelective = async () => {
    if (!selectiveFile) {
      flash('Choose a selective .json backup first.');
      return;
    }
    if (!confirm('Restore selected categories from this JSON backup? Matching tables will be replaced.')) return;
    setBusy(true);
    try {
      const text = await selectiveFile.text();
      const parsed = JSON.parse(text);
      const r = await api.post('/db/restore/selective', {
        categories: [...selCats],
        data: parsed.data || parsed,
      });
      flash(`Selective restore OK — ${r.data.tablesRestored} tables, ${r.data.rows} rows.`);
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Selective restore failed');
    } finally {
      setBusy(false);
    }
  };

  // Only peek the first 16 bytes to check the SQLite magic header — reading
  // the whole file here (e.g. a 100+ MB backup) just to validate it would
  // burn memory and time for nothing; the full file is streamed straight to
  // the server as raw bytes on upload instead.
  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setSelectedFile({ file: f, name: f.name, size: f.size, status: 'reading' });
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result as ArrayBuffer);
      const magic = new TextDecoder().decode(bytes);
      if (!magic.startsWith('SQLite format 3')) {
        setSelectedFile({
          file: f,
          name: f.name,
          size: f.size,
          status: 'error',
          error: 'Not a valid SQLite database (.db). Export a panel backup or use a file that starts with “SQLite format 3”.',
        });
        return;
      }
      setSelectedFile({ file: f, name: f.name, size: f.size, status: 'ready' });
    };
    reader.onerror = () => {
      setSelectedFile({
        file: f,
        name: f.name,
        size: f.size,
        status: 'error',
        error: 'Could not read the backup file from disk.',
      });
    };
    reader.readAsArrayBuffer(f.slice(0, 16));
    e.target.value = '';
  };

  const clearSelectedFile = () => {
    setSelectedFile(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const restore = async () => {
    if (selectedFile?.status !== 'ready') {
      flash('Choose a backup file first and wait until it is ready.');
      return;
    }
    if (!confirm('Replace the current database with this backup? The API will restart to apply it.')) {
      return;
    }
    setBusy(true);
    setRestoring(true);
    setRestoreJob({ fileName: selectedFile.name, phase: 'uploading', percent: 0 });
    try {
      const { body, gzipped } = await maybeGzip(selectedFile.file);
      // Default api timeout is 20s — large .db uploads (esp. over Cloudflare Tunnel)
      // routinely exceed that and surface as "timeout of 20000ms exceeded".
      const r = await api.post(
        `/db/restore?restart=1${gzipped ? '&gzip=1' : ''}`,
        body,
        {
          timeout: 10 * 60 * 1000,
          headers: { 'Content-Type': gzipped ? 'application/gzip' : 'application/octet-stream' },
          onUploadProgress: (ev) => {
            if (!ev.total) return;
            const percent = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
            setRestoreJob((job) =>
              job?.fileName === selectedFile.name ? { ...job, phase: 'uploading', percent } : job
            );
          },
        }
      );
      setRestoreJob({ fileName: selectedFile.name, phase: 'restarting' });
      flash(r.data?.message || 'Backup staged. Restarting API to apply…');
      // Poll until API is back (restore applies pending DB on boot). A large
      // production-sized database means real boot-time work (loading all the
      // data, the schedulers that fire immediately on startup) — on modest
      // hardware that can take well over a minute, so give it real headroom
      // before assuming something's actually wrong. Backgrounded browser tabs
      // throttle setInterval (sometimes to a near-stop), so a plain tick count
      // can leave the UI stuck showing "restarting" long after the API is
      // already back — track a wall-clock deadline instead, and re-check
      // immediately the moment the tab regains focus rather than waiting on
      // whatever the browser lets the timer do.
      const deadline = Date.now() + 5 * 60 * 1000;
      let settled = false;
      let timer: ReturnType<typeof setInterval> | null = null;
      const onVisible = () => {
        if (document.visibilityState === 'visible') void checkOnce();
      };
      const cleanup = () => {
        if (timer) clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisible);
      };
      const checkOnce = async () => {
        if (settled) return;
        try {
          await api.get('/settings/app');
          if (settled) return;
          settled = true;
          cleanup();
          setRestoreJob({ fileName: selectedFile.name, phase: 'done', percent: 100 });
          flash('Database restored and API is back online.');
          load();
          clearSelectedFile();
          setBusy(false);
          setRestoring(false);
          window.setTimeout(() => setRestoreJob(null), 2000);
        } catch {
          if (!settled && Date.now() >= deadline) {
            settled = true;
            cleanup();
            setRestoreJob({
              fileName: selectedFile.name,
              phase: 'error',
              error:
                'Restore staged, but the API is taking longer than usual to come back — this often still finishes on its own with a large database on modest hardware. Wait a bit and refresh the panel before restarting manually: sudo systemctl restart mt-billing-api',
            });
            flash('Restore staged. Give it a bit longer, then refresh — or restart manually: sudo systemctl restart mt-billing-api');
            setBusy(false);
            setRestoring(false);
          }
        }
      };
      timer = setInterval(() => void checkOnce(), 1500);
      document.addEventListener('visibilitychange', onVisible);
      return;
    } catch (e: any) {
      const status = e?.response?.status;
      const msg =
        e?.response?.data?.error ||
        (status === 413
          ? 'Upload rejected (file too large). If nginx sits directly in front of the panel, raise client_max_body_size to 300m. If you are going through a Cloudflare Tunnel, its ~100MB request cap can\'t be raised from here — restore from the panel\'s local network address instead.'
          : e?.message || 'Restore failed.');
      setRestoreJob({ fileName: selectedFile.name, phase: 'error', error: msg });
      flash(msg);
      setBusy(false);
      setRestoring(false);
    }
  };

  const download = async (name: string) => {
    if (downloadJob) return;
    setDownloadJob({ name, phase: 'preparing', percent: 0 });
    try {
      const r = await api.get(`/db/backups/${name}/download`, {
        responseType: 'blob',
        timeout: 10 * 60 * 1000,
        onDownloadProgress: (ev) => {
          if (!ev.total) return;
          const percent = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
          setDownloadJob((job) =>
            job?.name === name ? { ...job, phase: 'downloading', percent } : job
          );
        },
      });
      setDownloadJob({ name, phase: 'starting', percent: 100 });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setDownloadJob({ name, phase: 'done', percent: 100 });
      window.setTimeout(() => setDownloadJob(null), 1500);
    } catch (e: any) {
      const blob = e?.response?.data;
      let message = e?.message || 'Download failed';
      if (blob instanceof Blob) {
        try {
          const text = await blob.text();
          const parsed = JSON.parse(text);
          if (parsed?.error) message = parsed.error;
        } catch {
          /* ignore */
        }
      } else if (e?.response?.data?.error) {
        message = e.response.data.error;
      }
      setDownloadJob({ name, phase: 'error', error: message });
    }
  };

  const del = async (name: string) => {
    await api.delete(`/db/backups/${name}`);
    load();
  };

  const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`);

  const downloadMessage =
    downloadJob?.phase === 'preparing'
      ? 'Preparing backup file…'
      : downloadJob?.phase === 'downloading'
        ? `Downloading… ${downloadJob.percent ?? 0}%`
        : downloadJob?.phase === 'starting'
          ? 'Starting save to your device…'
          : downloadJob?.phase === 'done'
            ? 'Download started.'
            : downloadJob?.error || 'Download failed';

  const restoreMessage =
    restoreJob?.phase === 'uploading'
      ? `Uploading backup… ${restoreJob.percent ?? 0}%`
      : restoreJob?.phase === 'restarting'
        ? 'Backup uploaded. Restarting API and applying database…'
        : restoreJob?.phase === 'done'
          ? 'Database restored successfully.'
          : restoreJob?.error || 'Restore failed';

  return (
    <SettingsSection icon={DbIcon} title="Database Management">
      {restoreJob && (
        <Modal
          title="Database restore"
          subtitle={restoreJob.fileName}
          onClose={() => {
            if (restoreJob.phase === 'uploading' || restoreJob.phase === 'restarting') return;
            setRestoreJob(null);
          }}
          maxWidth="sm"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              {restoreJob.phase === 'error' ? (
                <div className="w-10 h-10 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                  <AlertCircle size={18} />
                </div>
              ) : restoreJob.phase === 'done' ? (
                <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                  <FileCheck size={18} />
                </div>
              ) : (
                <Loader2 size={28} className="animate-spin text-amber-600 shrink-0" />
              )}
              <p className="text-sm text-slate-700 leading-relaxed">{restoreMessage}</p>
            </div>
            {restoreJob.phase === 'uploading' && typeof restoreJob.percent === 'number' && (
              <div className="space-y-1.5">
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full bg-amber-500 transition-all duration-200"
                    style={{ width: `${restoreJob.percent}%` }}
                  />
                </div>
                <p className="text-xs text-slate-400 text-right">{restoreJob.percent}%</p>
              </div>
            )}
            {(restoreJob.phase === 'restarting' || (restoreJob.phase === 'uploading' && restoreJob.percent === 100)) && (
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full w-1/3 bg-amber-500/70 animate-pulse" />
              </div>
            )}
            {restoreJob.phase === 'error' && (
              <button type="button" className="btn-secondary w-full" onClick={() => setRestoreJob(null)}>
                Close
              </button>
            )}
          </div>
        </Modal>
      )}
      {downloadJob && (
        <Modal
          title="Backup download"
          subtitle={downloadJob.name}
          onClose={() => {
            if (downloadJob.phase === 'preparing' || downloadJob.phase === 'downloading' || downloadJob.phase === 'starting') {
              return;
            }
            setDownloadJob(null);
          }}
          maxWidth="sm"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              {downloadJob.phase === 'error' ? (
                <div className="w-10 h-10 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                  <AlertCircle size={18} />
                </div>
              ) : downloadJob.phase === 'done' ? (
                <div className="w-10 h-10 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                  <Download size={18} />
                </div>
              ) : (
                <Loader2 size={28} className="animate-spin text-brand-600 shrink-0" />
              )}
              <p className="text-sm text-slate-700 leading-relaxed">{downloadMessage}</p>
            </div>
            {downloadJob.phase === 'downloading' && typeof downloadJob.percent === 'number' && (
              <div className="space-y-1.5">
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full bg-brand-500 transition-all duration-200"
                    style={{ width: `${downloadJob.percent}%` }}
                  />
                </div>
                <p className="text-xs text-slate-400 text-right">{downloadJob.percent}%</p>
              </div>
            )}
            {(downloadJob.phase === 'preparing' || downloadJob.phase === 'starting') && (
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full w-1/3 bg-brand-500/70 animate-pulse" />
              </div>
            )}
            {downloadJob.phase === 'error' && (
              <button type="button" className="btn-secondary w-full" onClick={() => setDownloadJob(null)}>
                Close
              </button>
            )}
          </div>
        </Modal>
      )}
      <div className="space-y-5">
        <button className="w-full flex items-center justify-center gap-2 bg-sky-600 hover:bg-sky-700 text-white font-medium py-2.5 rounded-lg" onClick={createBackup} disabled={busy}>
          <DbIcon size={16} /> Create New Backup
        </button>

        <div className="rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-800">Automatic backups</div>
          <p className="text-xs text-slate-500">
            Schedule periodic full database backups and keep the newest N copies.
          </p>
          <label className="inline-flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              className="rounded border-slate-300"
              checked={autoBackup.enabled}
              onChange={(e) => setAutoBackup((s) => ({ ...s, enabled: e.target.checked }))}
            />
            Enable auto-backup
          </label>
          <div className="grid sm:grid-cols-2 gap-3">
            <FormField label="Every N hours">
              <input
                type="number"
                min={1}
                className="input"
                value={autoBackup.everyHours}
                onChange={(e) => setAutoBackup((s) => ({ ...s, everyHours: Math.max(1, Number(e.target.value) || 24) }))}
              />
            </FormField>
            <FormField label="Retain count">
              <input
                type="number"
                min={1}
                className="input"
                value={autoBackup.retainCount}
                onChange={(e) => setAutoBackup((s) => ({ ...s, retainCount: Math.max(1, Number(e.target.value) || 14) }))}
              />
            </FormField>
          </div>
          <div className="text-xs text-slate-500">
            Last backup:{' '}
            <span className="font-medium text-slate-700">
              {autoBackup.lastAt ? String(autoBackup.lastAt).replace('T', ' ').slice(0, 19) : 'Never'}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary text-sm" disabled={autoBusy} onClick={saveAutoBackup}>
              Save schedule
            </button>
            <button type="button" className="btn-secondary text-sm" disabled={autoBusy} onClick={runAutoBackupNow}>
              Run now
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-800">Selective backup &amp; restore</div>
          <p className="text-xs text-slate-500">
            Choose categories (settings, clients, network, reports, operations). Selective backups are JSON files — restore only replaces those tables.
          </p>
          <div className="flex flex-wrap gap-3">
            {categories.map((c) => (
              <label key={c.id} className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  className="rounded border-slate-300"
                  checked={selCats.has(c.id)}
                  onChange={() => {
                    setSelCats((prev) => {
                      const next = new Set(prev);
                      if (next.has(c.id)) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    });
                  }}
                />
                {c.label}
                <span className="text-[10px] text-slate-400">({c.tables.length})</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary text-sm" disabled={busy || !selCats.size} onClick={createSelectiveBackup}>
              Backup selected
            </button>
            <label className="btn-secondary text-sm cursor-pointer">
              Choose JSON…
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => setSelectiveFile(e.target.files?.[0] || null)}
              />
            </label>
            <button type="button" className="btn-secondary text-sm" disabled={busy || !selectiveFile} onClick={restoreSelective}>
              Restore selected from JSON
            </button>
            {selectiveFile && <span className="text-xs text-slate-500 self-center">{selectiveFile.name}</span>}
          </div>
        </div>

        <div className="rounded-lg bg-amber-50/60 border border-amber-100 p-4">
          <div className="text-sm font-semibold text-slate-700 mb-2">Restore from downloaded backup</div>
          <div className="flex flex-wrap items-center gap-3 mb-3">
            <button type="button" className="btn-primary" onClick={() => fileRef.current?.click()} disabled={busy}>
              Choose file
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".db,.sqlite,application/octet-stream,application/x-sqlite3"
              className="hidden"
              onChange={onFile}
            />
            {selectedFile && (
              <button type="button" className="text-sm text-slate-500 hover:text-rose-600" onClick={clearSelectedFile} disabled={busy}>
                Clear
              </button>
            )}
          </div>
          {selectedFile ? (
            <div
              className={`mb-3 rounded-lg border px-3 py-2.5 flex items-start gap-3 ${
                selectedFile.status === 'error'
                  ? 'border-rose-200 bg-rose-50/50'
                  : selectedFile.status === 'ready'
                    ? 'border-emerald-200 bg-emerald-50/40'
                    : 'border-amber-200 bg-white/80'
              }`}
            >
              {selectedFile.status === 'reading' ? (
                <Loader2 size={18} className="animate-spin text-amber-600 shrink-0 mt-0.5" />
              ) : selectedFile.status === 'ready' ? (
                <FileCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-slate-800 truncate">{selectedFile.name}</div>
                <div className="text-xs text-slate-500 mt-0.5">{fmtSize(selectedFile.size)}</div>
                <div className="text-xs mt-1 text-slate-600">
                  {selectedFile.status === 'reading' && 'Reading backup file…'}
                  {selectedFile.status === 'ready' && 'Ready to upload. Click Upload & Restore below.'}
                  {selectedFile.status === 'error' && (selectedFile.error || 'Could not use this file.')}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-500 mb-3">No backup file selected.</p>
          )}
          <p className="text-xs text-slate-500 mb-3">
            Use a panel backup (<code className="text-slate-600">.db</code> / <code className="text-slate-600">.sqlite</code>).
            After upload the API restarts to load it.
          </p>
          <button
            type="button"
            className="w-full flex items-center justify-center gap-2 bg-amber-400 hover:bg-amber-500 text-white font-medium py-2.5 rounded-lg disabled:opacity-60"
            onClick={restore}
            disabled={busy || selectedFile?.status !== 'ready'}
          >
            <Upload size={16} className={restoring ? 'animate-pulse' : ''} /> {restoring ? 'Restoring…' : 'Upload & Restore'}
          </button>
        </div>

        <div>
          <div className="text-sm font-semibold text-slate-700 mb-2">Available Backups</div>
          {backups.length === 0 ? (
            <div className="text-center text-slate-400 py-6">No database backups found.</div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
              {backups.map((b) => (
                <div key={b.name} className="flex items-center justify-between px-4 py-2.5 text-sm">
                  <div>
                    <div className="text-slate-700 font-medium">{b.name}</div>
                    <div className="text-xs text-slate-400">{new Date(b.created).toLocaleString()} · {fmtSize(b.size)}</div>
                  </div>
                  <div className="flex items-center gap-3 text-slate-400">
                    <button
                      title="Download"
                      className="hover:text-sky-600 disabled:opacity-40"
                      disabled={!!downloadJob}
                      onClick={() => download(b.name)}
                    >
                      {downloadJob?.name === b.name ? (
                        <Loader2 size={16} className="animate-spin text-sky-600" />
                      ) : (
                        <Download size={16} />
                      )}
                    </button>
                    <button title="Delete" className="hover:text-rose-600" onClick={() => del(b.name)}><Trash2 size={16} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}

function LocalPcSync({ flash }: { flash: (m: string) => void }) {
  const [settings, setSettings] = useState<any>(null);
  const [peers, setPeers] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    role: 'standalone',
    enabled: false,
    hubUrl: '',
    token: '',
    deviceName: '',
  });

  const load = async () => {
    const r = await api.get('/sync/status');
    setSettings(r.data.settings);
    setPeers(r.data.peers || []);
    setOutbox(r.data.outbox || []);
    const s = r.data.settings || {};
    setForm({
      role: s.role || 'standalone',
      enabled: !!s.enabled,
      hubUrl: s.hubUrl || '',
      token: s.token || '',
      deviceName: s.deviceName || '',
    });
  };

  useEffect(() => {
    void load().catch(() => flash('Could not load sync status'));
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put('/sync/settings', form);
      setSettings(r.data.settings);
      flash('Sync settings saved');
      await load();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Could not save sync settings');
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    if (!confirm('Rotate sync token? Update every local PC with the new token.')) return;
    setBusy(true);
    try {
      const r = await api.post('/sync/token/rotate');
      setSettings(r.data.settings);
      setForm((f) => ({ ...f, token: r.data.settings.token }));
      flash('Sync token rotated');
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Rotate failed');
    } finally {
      setBusy(false);
    }
  };

  const syncNow = async () => {
    setBusy(true);
    try {
      const r = await api.post('/sync/now');
      if (r.data.ok) {
        flash(`Synced — pulled ${r.data.pulled || 0} rows, pushed ${r.data.pushed || 0} held changes`);
      } else {
        flash(r.data.error || 'Hub offline — local changes are held until online');
      }
      await load();
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Sync failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection icon={RefreshCw} title="Local PC / Hub database sync">
      <div className="space-y-5 max-w-3xl">
        <div className="rounded-2xl border border-sky-500/35 bg-sky-500/10 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm">
              <Monitor size={22} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-bold text-slate-900">Windows installer</div>
              <p className="text-sm text-slate-600 mt-1 leading-relaxed">
                Install the full panel on Windows 10/11 or Server as a Windows service (API + UI on one port).
                Then set the PC as an <b>Edge</b> node below to sync with this hub.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  className="btn-primary inline-flex items-center gap-2 text-sm"
                  href="https://github.com/tsogs66/MT-Billing/releases/download/windows-latest/mt-billing-windows-x64.zip"
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download size={16} /> Download Windows installer
                </a>
                <a
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                  href="https://github.com/tsogs66/MT-Billing/releases/tag/windows-latest"
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={16} /> Release notes
                </a>
              </div>
              <ol className="mt-3 text-xs text-slate-500 space-y-1 list-decimal pl-4 leading-relaxed">
                <li>Unzip <code className="text-slate-700">mt-billing-windows-x64.zip</code>.</li>
                <li>Right-click <code className="text-slate-700">install.cmd</code> → Run as administrator.</li>
                <li>Open <code className="text-slate-700">http://127.0.0.1/</code> — sign in <code className="text-slate-700">admin</code> / <code className="text-slate-700">admin123</code>.</li>
                <li>Configure Edge sync below.</li>
              </ol>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-500/35 bg-slate-500/10 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-white shadow-sm">
              <Usb size={22} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-bold text-slate-900">PC USB installer (Linux appliance)</div>
              <p className="text-sm text-slate-600 mt-1 leading-relaxed">
                Flash this image to a USB stick, boot the PC from USB (UEFI), and it installs MT-Billing onto the
                internal disk. Then set the PC as an <b>Edge</b> node below to sync with this hub.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  className="btn-primary inline-flex items-center gap-2 text-sm"
                  href="https://github.com/tsogs66/MT-Billing/releases/download/sbc-flash-images/mt-billing-pc-usb-amd64.img.xz"
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download size={16} /> Download PC USB installer
                </a>
                <a
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                  href="https://github.com/tsogs66/MT-Billing/releases/download/sbc-flash-images/mt-billing-pc-usb-amd64.img.xz.sha256"
                  target="_blank"
                  rel="noreferrer"
                >
                  SHA256
                </a>
                <a
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                  href="https://github.com/tsogs66/MT-Billing/releases/download/sbc-flash-images/mt-billing-pc-amd64.img.xz"
                  target="_blank"
                  rel="noreferrer"
                  title="Run the panel from USB/SSD without installing to internal disk"
                >
                  <Download size={16} /> PC appliance (run from USB)
                </a>
                <a
                  className="btn-secondary inline-flex items-center gap-2 text-sm"
                  href="https://github.com/tsogs66/MT-Billing/releases/tag/sbc-flash-images"
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={16} /> All flash images
                </a>
              </div>
              <ol className="mt-3 text-xs text-slate-500 space-y-1 list-decimal pl-4 leading-relaxed">
                <li>Write <code className="text-slate-700">mt-billing-pc-usb-amd64.img.xz</code> with Balena Etcher or Rufus (DD Image mode).</li>
                <li>Boot the PC from that USB stick (UEFI), Ethernet connected.</li>
                <li>Installer wipes the largest internal disk, clones the OS, then powers off.</li>
                <li>Unplug USB → boot from internal disk → firstboot installs the panel (needs internet).</li>
                <li>Sign in (<code className="text-slate-700">admin</code> / <code className="text-slate-700">admin123</code>), then configure Edge sync below.</li>
              </ol>
            </div>
          </div>
        </div>

        <p className="text-sm text-slate-500 leading-relaxed">
          Install the full panel on a local PC (Windows installer, USB/flash, or normal install). Set this server as{' '}
          <b>Hub</b> and each PC as <b>Edge</b> with the same sync token. While a PC is offline it keeps working
          on its local database; changes are <b>held in a queue</b> and flushed when the hub is reachable again.
          Coming online also <b>pulls the latest hub data</b>.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormField label="Role">
            <select
              className="input"
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value })}
            >
              <option value="standalone">Standalone (no sync)</option>
              <option value="hub">Hub (central server)</option>
              <option value="edge">Edge (local PC)</option>
            </select>
          </FormField>
          <FormField label="Device name">
            <input
              className="input"
              value={form.deviceName}
              onChange={(e) => setForm({ ...form, deviceName: e.target.value })}
              placeholder="e.g. Branch-PC-1"
            />
          </FormField>
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          />
          Enable database sync
        </label>

        {form.role === 'edge' && (
          <FormField label="Hub URL" hint="Base URL of the central server, e.g. https://billing.example.com or http://192.168.1.10">
            <input
              className="input font-mono text-sm"
              value={form.hubUrl}
              onChange={(e) => setForm({ ...form, hubUrl: e.target.value })}
              placeholder="https://your-hub-host"
            />
          </FormField>
        )}

        <FormField
          label="Shared sync token"
          hint="Same token on hub and every edge PC. Keep it secret."
        >
          <div className="flex flex-wrap gap-2">
            <input
              className="input font-mono text-sm flex-1 min-w-[12rem]"
              value={form.token}
              onChange={(e) => setForm({ ...form, token: e.target.value })}
            />
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => void rotate()}>
              Rotate
            </button>
          </div>
        </FormField>

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save sync settings'}
          </button>
          {form.role === 'edge' && (
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => void syncNow()}>
              <RefreshCw size={16} /> Sync now
            </button>
          )}
        </div>

        {settings && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm space-y-1">
            <div>
              Status:{' '}
              <span className="font-semibold text-slate-800">{settings.lastStatus || '—'}</span>
            </div>
            <div className="text-slate-500">
              Pending held changes: <b className="text-slate-800">{settings.pendingCount ?? 0}</b>
              {' · '}Last pull: {settings.lastPullAt || '—'}
              {' · '}Last push: {settings.lastPushAt || '—'}
            </div>
            {settings.lastError && (
              <div className="text-rose-600 text-xs">{settings.lastError}</div>
            )}
            <div className="text-xs text-slate-400 font-mono">Device ID: {settings.deviceId}</div>
          </div>
        )}

        {form.role === 'hub' && peers.length > 0 && (
          <div>
            <div className="text-sm font-semibold text-slate-800 mb-2">Connected edge PCs</div>
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {peers.map((p) => (
                <li key={p.deviceId || p.id} className="px-3 py-2 text-sm flex justify-between gap-3">
                  <span className="font-medium text-slate-800">{p.deviceName || p.deviceId}</span>
                  <span className="text-xs text-slate-400">seen {String(p.lastSeenAt || '').replace('T', ' ').slice(0, 16)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {form.role === 'edge' && outbox.length > 0 && (
          <div>
            <div className="text-sm font-semibold text-slate-800 mb-2">Held changes (waiting for hub)</div>
            <ul className="max-h-48 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white text-xs">
              {outbox.slice(0, 30).map((o) => (
                <li key={o.id} className="px-3 py-1.5 flex justify-between gap-2">
                  <span className="font-mono text-slate-700">
                    {o.op} {o.entityType}/{o.entityId}
                  </span>
                  <span className="text-slate-400">{o.attempts ? `${o.attempts} tries` : 'queued'}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}

function AiSettings({ app, setA, save }: any) {
  const [key, setKey] = useState('');
  return (
    <SettingsSection icon={Bot} title="AI Settings">
      <div className="space-y-4 max-w-2xl">
        <p className="text-sm text-slate-500">
          Full Claude and Grok / Cursor setup lives under{' '}
          <a href="/ai-scripting" className="text-brand-600 hover:underline font-medium">AI Scripting → Setup</a>.
          A key saved earlier as Cursor is still used.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="w-4 h-4" checked={!!app.ai_enabled} onChange={(e) => setA({ ai_enabled: e.target.checked ? 1 : 0 })} /> Enable AI Scripting assistant
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Default provider</span>
            <select
              className="input"
              value={app.ai_provider === 'cursor' ? 'grok' : app.ai_provider}
              onChange={(e) => setA({ ai_provider: e.target.value })}
            >
              <option value="anthropic">Claude (Anthropic)</option>
              <option value="grok">Grok / Cursor (xAI)</option>
              <option value="openai">OpenAI</option>
              <option value="google">Google Gemini</option>
              <option value="ollama">Ollama (local)</option>
            </select>
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Claude model</span>
            <input className="input" value={app.ai_model || ''} onChange={(e) => setA({ ai_model: e.target.value })} placeholder="claude-sonnet-5-5" />
          </label>
        </div>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Claude API Key {app.ai_api_key_set && <span className="text-emerald-600 text-xs">(saved)</span>}</span>
          <input className="input" type="password" placeholder={app.ai_api_key_set ? '••••••• (leave blank to keep)' : 'sk-ant-...'} value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <div className="flex justify-end">
          <button className="btn-primary" onClick={() => save(key ? { ai_api_key: key } : {})}>Save AI Settings</button>
        </div>
      </div>
    </SettingsSection>
  );
}

function TimeSync({ app, setA, save, flash }: any) {
  const [now, setNow] = useState('');
  const refresh = () => api.get('/time').then((r) => setNow(r.data.serverTime));
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 1000);
    return () => clearInterval(t);
  }, []);
  const syncNow = async () => {
    const r = await api.post('/time/sync');
    setNow(r.data.serverTime);
    flash('Time synchronized.');
  };
  const zones = ['Asia/Manila', 'Asia/Singapore', 'Asia/Tokyo', 'UTC', 'America/Los_Angeles', 'Europe/London'];
  return (
    <SettingsSection icon={Clock} title="Time Synchronization">
      <div className="space-y-4 max-w-2xl">
        <div className="rounded-lg bg-slate-50 border border-slate-100 px-4 py-3">
          <div className="text-xs text-slate-400">Server time</div>
          <div className="text-lg font-semibold text-slate-800">{now ? new Date(now).toLocaleString('en-US', { timeZone: app.tz }) : '—'}</div>
          <div className="text-xs text-slate-400">{app.tz}</div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">Timezone</span>
            <select className="input" value={app.tz} onChange={(e) => setA({ tz: e.target.value })}>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-sm font-semibold text-slate-700 mb-1 block">NTP Server</span>
            <input className="input" value={app.ntp_server} onChange={(e) => setA({ ntp_server: e.target.value })} />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <button className="inline-flex items-center gap-2 text-sm border border-slate-200 rounded-lg px-3 py-2 hover:bg-slate-50 text-slate-600" onClick={syncNow}><RefreshCw size={15} /> Sync now</button>
          <button className="btn-primary" onClick={() => save()}>Save Time Settings</button>
        </div>
      </div>
    </SettingsSection>
  );
}

function AccountReset({ flash }: any) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (pw.length < 6) {
      flash('Password must be at least 6 characters.');
      return;
    }
    if (pw !== confirm) {
      flash('Passwords do not match.');
      return;
    }
    if (!currentPassword && !recoveryKey.trim()) {
      flash('Enter your current password or a vendor recovery key.');
      return;
    }
    setBusy(true);
    try {
      await api.post('/account/reset-password', {
        newPassword: pw,
        currentPassword: currentPassword || undefined,
        recoveryKey: recoveryKey.trim() || undefined,
      });
      flash('Password updated.');
      setCurrentPassword('');
      setRecoveryKey('');
      setPw('');
      setConfirm('');
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Could not update password.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection icon={KeyRound} title="Account Reset">
      <div className="space-y-4 max-w-md">
        <p className="text-sm text-slate-500">
          Change the password for the current panel account. You must confirm with your{' '}
          <b>current password</b> or a vendor <b>password recovery key</b> (from the activator).
        </p>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Current Password</span>
          <input className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Leave blank if using recovery key" />
        </label>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Or Recovery Key</span>
          <input className="input font-mono text-sm" value={recoveryKey} onChange={(e) => setRecoveryKey(e.target.value)} placeholder="RST-XXXX-XXXX-XXXX-XXXX" />
        </label>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">New Password</span>
          <input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm font-semibold text-slate-700 mb-1 block">Confirm Password</span>
          <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <button type="button" className="btn-primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Reset Password'}</button>
      </div>
    </SettingsSection>
  );
}

function TwoFactorAuth({ flash }: any) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [disablePassword, setDisablePassword] = useState('');
  const [showDisable, setShowDisable] = useState(false);

  const load = () => api.get('/account/2fa/status').then((r) => setEnabled(!!r.data.enabled));
  useEffect(() => {
    load();
  }, []);

  const startSetup = async () => {
    setError('');
    setBusy(true);
    try {
      const r = await api.post('/account/2fa/setup');
      setSetup(r.data);
      setCode('');
    } catch (e: any) {
      flash(e?.response?.data?.error || 'Could not start 2FA setup.');
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async () => {
    if (!code.trim()) return;
    setError('');
    setBusy(true);
    try {
      const r = await api.post('/account/2fa/confirm', { code: code.trim() });
      setBackupCodes(r.data.backupCodes);
      setSetup(null);
      setEnabled(true);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Invalid code.');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!disablePassword) return;
    setError('');
    setBusy(true);
    try {
      await api.post('/account/2fa/disable', { password: disablePassword });
      setEnabled(false);
      setShowDisable(false);
      setDisablePassword('');
      flash('Two-factor authentication disabled.');
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not disable two-factor.');
    } finally {
      setBusy(false);
    }
  };

  const downloadBackupCodes = () => {
    if (!backupCodes) return;
    const blob = new Blob([backupCodes.join('\n') + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mt-billing-2fa-backup-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <SettingsSection icon={KeyRound} title="Two-Factor Authentication">
      <div className="space-y-4 max-w-md">
        {backupCodes ? (
          <div className="space-y-3">
            <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl px-4 py-3">
              Two-factor authentication is now enabled. Save these one-time backup codes somewhere
              safe — each can be used once to sign in if you lose access to your authenticator app.
              They will not be shown again.
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono text-sm bg-slate-50 border border-slate-200 rounded-xl p-4">
              {backupCodes.map((c) => (
                <div key={c}>{c}</div>
              ))}
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={downloadBackupCodes}>
                <Download size={15} /> Download codes
              </button>
              <button type="button" className="btn-primary" onClick={() => setBackupCodes(null)}>
                I've saved these
              </button>
            </div>
          </div>
        ) : setup ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              Scan this QR code with Google Authenticator, Authy, or any TOTP app, then enter the
              6-digit code it shows to confirm.
            </p>
            <img src={setup.qrDataUrl} alt="2FA QR code" className="w-48 h-48 rounded-xl border border-slate-200" />
            <FormField label="Can't scan? Enter this key manually">
              <code className="input font-mono text-xs bg-slate-50 block break-all">{setup.secret}</code>
            </FormField>
            <FormField label="6-digit code from your app">
              <input
                className="input font-mono text-lg tracking-widest text-center"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                maxLength={6}
                autoFocus
              />
            </FormField>
            {error && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-100 rounded-xl px-4 py-3">{error}</div>}
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => setSetup(null)} disabled={busy}>Cancel</button>
              <button type="button" className="btn-primary" onClick={confirmSetup} disabled={busy || !code.trim()}>
                {busy ? 'Confirming…' : 'Confirm & Enable'}
              </button>
            </div>
          </div>
        ) : enabled ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <StatusBadge status="Enabled" />
              <span className="text-sm text-slate-600">Two-factor authentication is active on this account.</span>
            </div>
            {!showDisable ? (
              <button type="button" className="btn-secondary text-rose-700 border-rose-200 hover:bg-rose-50" onClick={() => setShowDisable(true)}>
                Disable two-factor
              </button>
            ) : (
              <div className="space-y-3 max-w-xs">
                <FormField label="Confirm current password to disable">
                  <input
                    className="input"
                    type="password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    autoFocus
                  />
                </FormField>
                {error && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-100 rounded-xl px-4 py-3">{error}</div>}
                <div className="flex gap-2">
                  <button type="button" className="btn-secondary" onClick={() => { setShowDisable(false); setError(''); }} disabled={busy}>Cancel</button>
                  <button type="button" className="btn-primary" onClick={disable} disabled={busy || !disablePassword}>
                    {busy ? 'Disabling…' : 'Disable'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-slate-500">
              Require a 6-digit code from an authenticator app in addition to your password when
              signing in to this account.
            </p>
            <button type="button" className="btn-primary" onClick={startSetup} disabled={busy || enabled === null}>
              {busy ? 'Starting…' : 'Enable two-factor authentication'}
            </button>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}

function RouterManagement({ flash }: any) {
  const [routers, setRouters] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);

  const load = () => api.get('/routers').then((r) => setRouters(r.data));
  useEffect(() => {
    load();
  }, []);

  const del = async (id: number) => {
    await api.delete(`/routers/${id}`);
    flash('Router removed.');
    load();
  };

  return (
    <SettingsSection icon={RouterIcon} title="Router Management">
      <div className="space-y-3">
        <div className="flex justify-end">
          <button className="btn-primary" onClick={() => setEdit({ name: '', host: '', port: 8728, ssh_port: 22, api_user: '', api_pass: '', board: '', type: 'pppoe', status: 'online' })}>
            <Plus size={16} /> Add Router
          </button>
        </div>
        <div className="border border-slate-100 rounded-lg divide-y divide-slate-100">
          {routers.map((r) => (
            <div key={r.id} className="flex items-center justify-between px-4 py-3">
              <div>
                <div className="font-medium text-slate-800">{r.name}</div>
                <div className="text-xs text-slate-400">{r.host}:{r.port} · SSH:{r.ssh_port ?? 22} · {(r.type || '').toUpperCase()} · {r.board || 'no board'}</div>
              </div>
              <div className="flex items-center gap-3 text-slate-400">
                <StatusBadge status={r.status} />
                <button className="hover:text-sky-600" onClick={() => setEdit(r)}><Pencil size={16} /></button>
                <button className="hover:text-rose-600" onClick={() => del(r.id)}><Trash2 size={16} /></button>
              </div>
            </div>
          ))}
          {routers.length === 0 && <div className="px-4 py-6 text-center text-slate-400 text-sm">No routers configured.</div>}
        </div>
      </div>

      {edit && (
        <RouterModal
          router={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            flash('Router saved.');
            load();
          }}
        />
      )}
    </SettingsSection>
  );
}

function RouterModal({ router, onClose, onSaved }: any) {
  const [form, setForm] = useState({ ...router, api_pass: '' });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const isEdit = !!router.id;
  const set = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));
  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api.post('/routers/test', { ...form, id: router.id });
      setTestResult(r.data);
      if (r.data.board) set({ board: r.data.board });
    } catch (e: any) {
      setTestResult({ online: false, error: e?.response?.data?.error || 'Test failed' });
    } finally {
      setTesting(false);
    }
  };
  const save = async () => {
    if (!form.name?.trim()) return;
    setBusy(true);
    try {
      if (isEdit) await api.put(`/routers/${router.id}`, form);
      else await api.post('/routers', form);
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={isEdit ? 'Edit Router' : 'Add Router'}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-between w-full gap-2">
          <button type="button" className="btn-secondary" onClick={test} disabled={testing || !form.host}>
            <Wifi size={16} className={testing ? 'animate-pulse' : ''} />
            {testing ? 'Testing…' : 'Test connection'}
          </button>
          <ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />
        </div>
      }
    >
      <div className="space-y-3">
        {testResult && (
          <div
            className={`text-sm rounded-lg px-3 py-2 ${
              testResult.online ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'
            }`}
          >
            {testResult.online ? (
              <>
                <b>Connected</b>
                {testResult.board && <> · Board: {testResult.board}</>}
                {testResult.identity && <> · Identity: {testResult.identity}</>}
                {testResult.version && <> · {testResult.version}</>}
              </>
            ) : (
              <>
                <b>Unreachable</b>
                {testResult.error && <> — {testResult.error}</>}
              </>
            )}
          </div>
        )}
        <FormField label="Name" required>
          <input className="input" value={form.name || ''} onChange={(e) => set({ name: e.target.value })} />
        </FormField>
        <div className="grid grid-cols-3 gap-3">
          <FormField label="Host / IP">
            <input className="input" value={form.host || ''} onChange={(e) => set({ host: e.target.value })} />
          </FormField>
          <FormField label="API Port">
            <input className="input" type="number" value={form.port || 8728} onChange={(e) => set({ port: Number(e.target.value) })} />
          </FormField>
          <FormField label="SSH Port">
            <input className="input" type="number" value={form.ssh_port ?? 22} onChange={(e) => set({ ssh_port: Number(e.target.value) })} />
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="API User">
            <input className="input" value={form.api_user || ''} onChange={(e) => set({ api_user: e.target.value })} />
          </FormField>
          <FormField label="API Password">
            <input className="input" type="password" placeholder={isEdit ? '(leave blank to keep)' : ''} value={form.api_pass || ''} onChange={(e) => set({ api_pass: e.target.value })} />
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Type">
            <select className="input" value={form.type || 'pppoe'} onChange={(e) => set({ type: e.target.value })}>
              <option value="pppoe">PPPoE</option>
              <option value="ipoe">IPoE</option>
            </select>
          </FormField>
          <FormField label="Board">
            <input className="input" value={form.board || ''} onChange={(e) => set({ board: e.target.value })} />
          </FormField>
        </div>
      </div>
    </Modal>
  );
}
