import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, RefreshCw, ShieldAlert } from 'lucide-react';
import Layout from '../components/Layout';
import { Card, FormField } from '../components/ui';
import { api } from '../api';
import { formatBps } from '../lib/traffic';

export default function FairUseAlerts({ embedded = false }: { embedded?: boolean }) {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>({
    enabled: 1,
    cap_percent: 95,
    sustain_minutes: 10,
    notify_email: 1,
    notify_sms: 0,
  });
  const [throttle, setThrottle] = useState({ autoThrottle: false, throttleProfile: '' });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [saveError, setSaveError] = useState('');

  const load = () =>
    api.get('/usage/alerts').then((r) => {
      setAlerts(r.data.alerts || []);
      if (r.data.settings) setSettings(r.data.settings);
    });

  const loadThrottle = () =>
    api
      .get('/usage/fair-use-throttle')
      .then((r) =>
        setThrottle({
          autoThrottle: !!r.data.autoThrottle,
          throttleProfile: r.data.throttleProfile || '',
        })
      )
      .catch(() => undefined);

  useEffect(() => {
    load().catch(() => undefined);
    loadThrottle();
  }, []);

  const save = async () => {
    setBusy(true);
    setSaveError('');
    setToast('');
    try {
      const r = await api.put('/usage/settings', settings);
      setSettings(r.data);
    } catch (e: any) {
      setSaveError(e?.response?.data?.error || 'Could not save fair-use thresholds.');
      setBusy(false);
      return;
    }
    try {
      const t = await api.put('/usage/fair-use-throttle', {
        autoThrottle: throttle.autoThrottle,
        throttleProfile: throttle.throttleProfile,
      });
      setThrottle({
        autoThrottle: !!t.data.autoThrottle,
        throttleProfile: t.data.throttleProfile || '',
      });
      setToast('Fair-use settings saved.');
      setTimeout(() => setToast(''), 3000);
    } catch (e: any) {
      const detail = e?.response?.data?.error;
      setSaveError(
        detail
          ? `Thresholds were saved, but the throttle settings could not be saved: ${detail}`
          : 'Thresholds were saved, but the throttle settings could not be saved. Try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const ack = async (id: number) => {
    await api.post(`/usage/alerts/${id}/ack`);
    load();
  };

  const body = (
    <>
      {toast && (
        <div className="mb-4 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">{toast}</div>
      )}
      {saveError && (
        <div className="mb-4 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2" role="alert">
          {saveError}
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card
          title="Thresholds"
          icon={ShieldAlert}
          className="lg:col-span-1"
          infoTopic="fair-use"
          infoTitle="Fair-use alerts"
          info={
            <p>Flags subscribers who stay near their plan cap. Auto-throttle moves them onto a MikroTik throttle profile that must already exist on the router.</p>
          }
        >
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!settings.enabled}
                onChange={(e) => setSettings((s: any) => ({ ...s, enabled: e.target.checked ? 1 : 0 }))}
              />
              Enable fair-use monitoring
            </label>
            <FormField label="Alert when usage ≥ % of plan rate-limit">
              <input
                type="number"
                className="input"
                min={50}
                max={100}
                value={settings.cap_percent ?? 95}
                onChange={(e) => setSettings((s: any) => ({ ...s, cap_percent: Number(e.target.value) }))}
              />
            </FormField>
            <FormField label="Sustain minutes before alert">
              <input
                type="number"
                className="input"
                min={1}
                value={settings.sustain_minutes ?? 10}
                onChange={(e) => setSettings((s: any) => ({ ...s, sustain_minutes: Number(e.target.value) }))}
              />
            </FormField>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!settings.notify_email}
                onChange={(e) => setSettings((s: any) => ({ ...s, notify_email: e.target.checked ? 1 : 0 }))}
              />
              Email subscriber
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!!settings.notify_sms}
                onChange={(e) => setSettings((s: any) => ({ ...s, notify_sms: e.target.checked ? 1 : 0 }))}
              />
              SMS subscriber
            </label>
            <div className="border-t border-slate-100 pt-3 space-y-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={throttle.autoThrottle}
                  onChange={(e) => setThrottle((t) => ({ ...t, autoThrottle: e.target.checked }))}
                />
                Auto-throttle on fair-use breach
              </label>
              <FormField label="Throttle profile (MikroTik queue/profile name)">
                <input
                  className="input"
                  placeholder="e.g. fair-use-throttle"
                  value={throttle.throttleProfile}
                  onChange={(e) => setThrottle((t) => ({ ...t, throttleProfile: e.target.value }))}
                />
              </FormField>
            </div>
            <button type="button" className="btn-primary w-full" disabled={busy} onClick={save}>
              Save settings
            </button>
          </div>
        </Card>

        <Card title="Recent alerts" icon={AlertTriangle} className="lg:col-span-2" noPadding>
          <div className="px-4 py-3 border-b border-slate-100 flex justify-end">
            <button type="button" className="btn-secondary" onClick={() => load()}>
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
          <div className="divide-y divide-slate-50">
            {alerts.map((a) => (
              <div key={a.id} className="px-4 py-3 flex items-start gap-3">
                <AlertTriangle size={16} className={`mt-1 shrink-0 ${a.acknowledged ? 'text-slate-300' : 'text-amber-500'}`} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-800">
                    {a.pppoe_user_id ? (
                      <Link to={`/ops?subscriber=${a.pppoe_user_id}`} className="text-brand-700 hover:underline">
                        {a.username || 'Subscriber'}
                      </Link>
                    ) : (
                      a.username || 'Unknown'
                    )}{' '}
                    <span className="text-slate-400 font-normal">· {a.customer}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Sustained {formatBps(a.observed_bps)} (cap {formatBps(a.threshold_bps)}) on plan {a.profile} ·{' '}
                    {a.created_at}
                    {a.pppoe_user_id ? (
                      <>
                        {' '}
                        ·{' '}
                        <Link to={`/ops?subscriber=${a.pppoe_user_id}`} className="text-brand-700 hover:underline">
                          Subscriber record
                        </Link>
                      </>
                    ) : null}
                  </div>
                </div>
                {!a.acknowledged && (
                  <button type="button" className="btn-secondary text-xs" onClick={() => ack(a.id)}>
                    <Check size={14} /> Ack
                  </button>
                )}
              </div>
            ))}
            {alerts.length === 0 && (
              <div className="px-4 py-10 text-center text-sm text-slate-400">No fair-use alerts yet.</div>
            )}
          </div>
        </Card>
      </div>
    </>
  );
  if (embedded) return body;
  return <Layout title="Fair Use Alerts">{body}</Layout>;
}
