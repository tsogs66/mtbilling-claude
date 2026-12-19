import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Mail, MessageSquare, Send, PlayCircle, Bell, Clock, PowerOff } from 'lucide-react';
import Layout from '../components/Layout';
import { Card, StatusBadge, Toggle, TabBar, Flash, DataTable, FormField, InfoButton } from '../components/ui';
import { ReminderComposer } from '../components/ReminderComposer';
import { NapSubscriberPicker } from '../components/NapSubscriberPicker';
import { api } from '../api';
import { useMergeFields, useNotifyAudience, useReminderCatalog } from '../lib/reminders';

const TYPE_LABEL: Record<string, string> = {
  manual: 'Manual',
  expiry_reminder: 'Expiry reminder',
  auto_disable: 'Auto-disable',
  nonpayment_notice: 'Non-payment notice',
  payment_confirmation: 'Payment confirmation',
  payment_receipt: 'Payment receipt',
  pay_link_resend: 'Pay link',
  portal_password_reset: 'Portal password reset',
  portal_activation: 'Portal activation',
  installation_success: 'Successful installation',
  fair_use_alert: 'Fair-use alert',
  dunning: 'Dunning SMS',
  bulk_reminder: 'Bulk reminder',
  outage_notice: 'Outage notice',
};

const TABS = [
  { key: 'send', label: 'Send' },
  { key: 'automation', label: 'Reminders & Auto-disable' },
  { key: 'smtp', label: 'Email (SMTP)' },
  { key: 'sms', label: 'SMS Setup' },
  { key: 'log', label: 'Log' },
];

const SMS_PROVIDERS = [
  { value: 'isms', label: 'bulksms.com.ph (iSMS)' },
  { value: 'semaphore', label: 'Semaphore (semaphore.co)' },
  { value: 'smsgate', label: 'SMSGate (sms-gate.app — Android)' },
];

const SMS_PROVIDER_DEFAULTS: Record<string, { sms_api_url: string }> = {
  isms: { sms_api_url: 'https://smtpapi.vocotext.com/isms_send_all_id.php' },
  semaphore: { sms_api_url: 'https://semaphore.co/api/v4/messages' },
  smsgate: { sms_api_url: 'https://api.sms-gate.app/3rdparty/v1/messages' },
};

export default function Notifications() {
  const [params] = useSearchParams();
  const requestedTab = params.get('tab') || '';
  const [settings, setSettings] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [channel, setChannel] = useState<'email' | 'sms' | 'both'>('email');
  const [target, setTarget] = useState<'all' | 'selected'>('all');
  const [selected, setSelected] = useState<number[]>([]);
  const [napIds, setNapIds] = useState<number[]>([]);
  const [subject, setSubject] = useState('Notice');
  const [message, setMessage] = useState('');
  const catalog = useReminderCatalog();
  const audience = useNotifyAudience();
  const [banner, setBanner] = useState('');
  const [bannerType, setBannerType] = useState<'success' | 'error' | 'info'>('success');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(TABS.some((t) => t.key === requestedTab) ? requestedTab : 'send');
  const [smtpPass, setSmtpPass] = useState('');
  const [smsPass, setSmsPass] = useState('');

  const loadLogs = () => api.get('/notifications').then((r) => setLogs(r.data));

  useEffect(() => {
    api.get('/notifications/settings').then((r) => setSettings(r.data));
    loadLogs();
  }, []);

  useEffect(() => {
    if (!napIds.length) return;
    const allow = new Set(napIds);
    setSelected(audience.subscribers.filter((s) => s.napId != null && allow.has(s.napId)).map((s) => s.id));
    setTarget('selected');
  }, [napIds, audience.subscribers]);

  const saveSettings = async (patch: any) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    const r = await api.put('/notifications/settings', next);
    setSettings(r.data);
  };

  const flash = (msg: string, type: 'success' | 'error' | 'info' = 'success') => {
    setBanner(msg);
    setBannerType(type);
    setTimeout(() => setBanner(''), 5000);
  };

  const send = async () => {
    if (!message.trim()) {
      flash('Please enter a message.', 'error');
      return;
    }
    if (target === 'selected' && selected.length === 0) {
      flash('Please select at least one client.', 'error');
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/notifications/send', {
        channel,
        target,
        clientIds: target === 'selected' ? selected : undefined,
        subject,
        message,
      });
      flash(`Sent to ${r.data.sent} client(s) via ${channel.toUpperCase()} (${r.data.skipped} skipped — no address on file).`);
      loadLogs();
    } catch (e: any) {
      flash(e?.response?.data?.error || e?.message || 'Send failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    try {
      const r = await api.post('/notifications/run');
      flash(
        `Policy run: ${r.data.remindersSent} reminder(s) sent, ${r.data.marked} marked non-payment, ${r.data.disabled} auto-disabled, ${r.data.dunningSent ?? 0} dunning SMS.`
      );
      loadLogs();
    } finally {
      setBusy(false);
    }
  };

  const setS = (patch: any) => setSettings((s: any) => ({ ...s, ...patch }));

  const previewId = target === 'all' ? null : (selected[0] ?? null);
  const { fields, caption } = useMergeFields(previewId, target === 'all' || selected.length > 0);

  const smsProvider = String(settings?.sms_provider || 'isms').toLowerCase();
  const setSmsProvider = (provider: string) => {
    const defaults = SMS_PROVIDER_DEFAULTS[provider] || SMS_PROVIDER_DEFAULTS.isms;
    setS({ sms_provider: provider, ...defaults });
  };
  const saveGateway = async () => {
    setBusy(true);
    try {
      const payload: any = { ...settings };
      if (smtpPass) payload.smtp_pass = smtpPass;
      if (smsPass) payload.sms_api_pass = smsPass;
      const r = await api.put('/notifications/settings', payload);
      setSettings(r.data);
      setSmtpPass('');
      setSmsPass('');
      flash('Gateway settings saved.');
    } finally {
      setBusy(false);
    }
  };

  if (!settings) return <Layout title="Notifications"><div className="text-slate-400">Loading…</div></Layout>;

  return (
    <Layout title="Notifications">
      <Flash message={banner} type={bannerType} onDismiss={() => setBanner('')} />

      <TabBar tabs={TABS} active={tab} onChange={setTab} className="mb-5" />

      {tab === 'send' && (
        <Card title="Send Notification">
          <div className="space-y-3">
            <FormField
              label="Recipients"
              info="Tick NAP boxes to select everyone on them, then untick anyone who should be skipped."
              infoTopic="notifications"
            >
              <div className="flex flex-wrap gap-2 mb-3">
                {(['all', 'selected'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTarget(t)}
                    className={`px-3 py-2 sm:py-1.5 rounded-lg text-sm border min-h-[40px] ${target === t ? 'bg-brand-500 text-white border-brand-500' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                  >
                    {t === 'all' ? 'All clients' : `Choose subscribers (${selected.length})`}
                  </button>
                ))}
              </div>
              {target === 'selected' && (
                <NapSubscriberPicker
                  naps={audience.naps}
                  subscribers={audience.subscribers}
                  selectedNapIds={napIds}
                  onNapIds={setNapIds}
                  selectedIds={selected}
                  onSelectedIds={setSelected}
                  loading={audience.loading}
                />
              )}
            </FormField>

            <ReminderComposer
              templates={catalog.templates}
              tokens={catalog.tokens}
              moreTokens={catalog.moreTokens}
              channel={channel}
              onChannel={setChannel}
              subject={subject}
              onSubject={setSubject}
              message={message}
              onMessage={setMessage}
              fields={fields}
              previewCaption={caption}
              allowManage
              onCreate={async (label) => { await catalog.save({ label, subject, message }); }}
              onUpdate={async (t) => { await catalog.update(t.id, { label: t.label, subject, message }); }}
              onReset={(t) => catalog.reset(t.id)}
              onDelete={async (t) => { await catalog.remove(t.id); }}
            />

            <button type="button" className="btn-primary w-full sm:w-auto justify-center" onClick={send} disabled={busy}>
              <Send size={16} /> {busy ? 'Sending…' : target === 'all' ? 'Send to all clients' : `Send to ${selected.length} selected`}
            </button>
          </div>
        </Card>
      )}

      {tab === 'automation' && (
        <Card
          title="Enforcement & dunning policy"
          infoTopic="notifications"
          info={
            <p>One policy for expiry reminders, the non-payment grace window, auto-disable, and past-due dunning SMS. Reminders, profile changes, disconnection, and dunning texts run on the same schedule.</p>
          }
        >
          <div className="space-y-4">
            <Row icon={<Bell size={16} className="text-brand-500" />} label="Expiry reminders" desc="Notify clients before their plan expires">
              <Toggle label="Expiry reminders" on={!!settings.reminder_enabled} onChange={() => saveSettings({ reminder_enabled: settings.reminder_enabled ? 0 : 1 })} />
            </Row>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm pl-0 sm:pl-7">
              <span className="text-slate-500">Send reminder this many days before expiration</span>
              <input
                type="number"
                min={1}
                className="input w-full sm:w-20 text-center"
                value={settings.days_before}
                onChange={(e) => saveSettings({ days_before: Number(e.target.value) })}
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 pl-0 sm:pl-7 text-sm">
              <label className="flex items-center gap-2"><Toggle label="Email reminders" on={!!settings.email_enabled} onChange={() => saveSettings({ email_enabled: settings.email_enabled ? 0 : 1 })} /> Email</label>
              <label className="flex items-center gap-2"><Toggle label="SMS reminders" on={!!settings.sms_enabled} onChange={() => saveSettings({ sms_enabled: settings.sms_enabled ? 0 : 1 })} /> SMS</label>
            </div>

            <div className="border-t border-slate-100 pt-3" />

            <Row
              icon={<PowerOff size={16} className="text-rose-500" />}
              label="Auto-disable on non-payment"
              desc="Disable when overdue past the grace period (from due date)."
              info="SMS/email are sent for expiry reminders (above) and when the account is disabled — not when it first moves to the non-payment profile during grace or Recheck expiry."
            >
              <Toggle label="Auto-disable on non-payment" on={!!settings.autodisable_enabled} onChange={() => saveSettings({ autodisable_enabled: settings.autodisable_enabled ? 0 : 1 })} />
            </Row>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm pl-0 sm:pl-7">
              <span className="text-slate-500 inline-flex items-center gap-1">
                Grace hours after due date
                <InfoButton title="Grace hours" helpTopic="notifications" label="About grace hours">
                  <p>Within grace the account moves to the non-payment profile, then disable.</p>
                </InfoButton>
              </span>
              <input
                type="number"
                min={1}
                className="input w-full sm:w-20 text-center"
                value={settings.autodisable_hours}
                onChange={(e) => saveSettings({ autodisable_hours: Number(e.target.value) })}
              />
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm pl-0 sm:pl-7">
              <span className="text-slate-500">Non-payment profile</span>
              <input
                className="input w-full sm:w-48"
                value={settings.non_payment_profile || 'non-payments'}
                onChange={(e) => setS({ non_payment_profile: e.target.value })}
                onBlur={(e) => saveSettings({ non_payment_profile: e.target.value.trim() || 'non-payments' })}
              />
            </div>

            <div className="border-t border-slate-100 pt-3" />

            <Row
              icon={<MessageSquare size={16} className="text-amber-600" />}
              label="Automatic dunning SMS"
              desc="Text subscribers on the warn days below, using the template."
              info="The same pass that enforces grace and disable sends these — there is no second dunning clock. Send a batch immediately from Operations Desk → Aging."
            >
              <Toggle label="Automatic dunning SMS" on={!!settings.dunning_enabled} onChange={() => saveSettings({ dunning_enabled: settings.dunning_enabled ? 0 : 1 })} />
            </Row>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm pl-0 sm:pl-7">
              <span className="text-slate-500">Warn days past due (0 = due today)</span>
              <input
                className="input w-full sm:w-40"
                value={settings.dunning_warn_days ?? '0,3'}
                onChange={(e) => setS({ dunning_warn_days: e.target.value })}
                onBlur={(e) => saveSettings({ dunning_warn_days: e.target.value.trim() })}
              />
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm pl-0 sm:pl-7">
              <span className="text-slate-500 inline-flex items-center gap-1">
                Disconnect day in SMS ({'{disconnect}'})
                <InfoButton title="Dunning disconnect day" helpTopic="notifications" label="About dunning disconnect day">
                  <p>Disconnect day named in the SMS. Grace hours above is when the account is actually disabled.</p>
                </InfoButton>
              </span>
              <input
                type="number"
                min={0}
                className="input w-full sm:w-20 text-center"
                value={settings.dunning_disconnect_day ?? 7}
                onChange={(e) => saveSettings({ dunning_disconnect_day: Number(e.target.value) })}
              />
            </div>
            <div className="pl-0 sm:pl-7 space-y-1">
              <label className="text-sm text-slate-500 block">Dunning SMS template</label>
              <textarea
                className="input min-h-[80px]"
                value={settings.dunning_message || ''}
                onChange={(e) => setS({ dunning_message: e.target.value })}
                onBlur={(e) => saveSettings({ dunning_message: e.target.value })}
              />
              <p className="text-xs text-slate-400">
                Tokens: <code>{'{name}'}</code>, <code>{'{username}'}</code>, <code>{'{days}'}</code>, <code>{'{disconnect}'}</code>.
              </p>
            </div>

            <div className="border-t border-slate-100 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <Clock size={14} /> Shared scheduler
                <InfoButton title="Enforcement scheduler" helpTopic="notifications" label="About the enforcement scheduler">
                  <p>One scheduler runs reminders, grace/disable, and dunning SMS together (about every 5 minutes).</p>
                </InfoButton>
              </div>
              <button type="button" className="inline-flex items-center gap-2 text-sm border border-slate-200 rounded-lg px-3 py-1.5 hover:bg-slate-50 text-slate-600" onClick={runNow} disabled={busy}>
                <PlayCircle size={15} /> Run checks now
              </button>
            </div>
          </div>
        </Card>
      )}

      {tab === 'smtp' && (
        <Card
          title="Email (SMTP) Setup"
          infoTitle="SMTP setup"
          infoTopic="notifications"
          info={
            <p>Configure an SMTP server to actually deliver email notifications and receipts. Leave empty to keep messages in simulated mode.</p>
          }
        >
          <div className="max-w-xl space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <Toggle label="Email notifications enabled" on={!!settings.email_enabled} onChange={() => saveSettings({ email_enabled: settings.email_enabled ? 0 : 1 })} /> Email notifications enabled
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField label="SMTP Host">
                <input className="input" placeholder="smtp.gmail.com" value={settings.smtp_host || ''} onChange={(e) => setS({ smtp_host: e.target.value })} />
              </FormField>
              <FormField label="Port">
                <input className="input" type="number" value={settings.smtp_port || 587} onChange={(e) => setS({ smtp_port: Number(e.target.value) })} />
              </FormField>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Toggle label="Use SSL/TLS" on={!!settings.smtp_secure} onChange={() => setS({ smtp_secure: settings.smtp_secure ? 0 : 1 })} /> Use SSL/TLS (port 465)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField label="SMTP Username">
                <input className="input" value={settings.smtp_user || ''} onChange={(e) => setS({ smtp_user: e.target.value })} />
              </FormField>
              <FormField label={settings.smtp_pass_set ? 'SMTP Password (saved)' : 'SMTP Password'}>
                <input className="input" type="password" placeholder={settings.smtp_pass_set ? '••••••• (leave blank to keep)' : ''} value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} />
              </FormField>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField label="From Address">
                <input className="input" placeholder="billing@pa-north.net" value={settings.smtp_from || ''} onChange={(e) => setS({ smtp_from: e.target.value })} />
              </FormField>
              <FormField label="Default From (fallback)">
                <input className="input" value={settings.email_from || ''} onChange={(e) => setS({ email_from: e.target.value })} />
              </FormField>
            </div>
            <button type="button" className="btn-primary" onClick={saveGateway} disabled={busy}>{busy ? 'Saving…' : 'Save SMTP Settings'}</button>
          </div>
        </Card>
      )}

      {tab === 'sms' && (
        <Card title="SMS Setup">
          <div className="max-w-xl space-y-3">
            <label className="flex items-center gap-2 text-sm">
              <Toggle label="SMS notifications enabled" on={!!settings.sms_enabled} onChange={() => saveSettings({ sms_enabled: settings.sms_enabled ? 0 : 1 })} /> SMS notifications enabled
            </label>
            <FormField label="SMS Provider">
              <select className="input" value={smsProvider} onChange={(e) => setSmsProvider(e.target.value)}>
                {SMS_PROVIDERS.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </select>
            </FormField>

            {smsProvider === 'smsgate' ? (
              <>
                <p className="text-sm text-slate-500 inline-flex items-center gap-1">
                  SMSGate
                  <InfoButton title="SMSGate setup" helpTopic="notifications" label="About SMSGate setup">
                    <p>Use a free <a className="text-brand-600 underline" href="https://sms-gate.app/" target="_blank" rel="noreferrer">SMSGate</a> Android phone as your SMS gateway. Install the app, enable Cloud or Local Server, then copy the username and password from the app home screen. SMS is sent via your phone SIM (load cost only, no API fees).</p>
                  </InfoButton>
                </p>
                <FormField label="API Endpoint">
                  <input
                    className="input"
                    placeholder="https://api.sms-gate.app/3rdparty/v1/messages"
                    value={settings.sms_api_url || SMS_PROVIDER_DEFAULTS.smsgate.sms_api_url}
                    onChange={(e) => setS({ sms_api_url: e.target.value })}
                  />
                  <p className="text-xs text-slate-400 mt-1 inline-flex items-center gap-1">
                    Cloud: leave default
                    <InfoButton title="SMSGate endpoint" helpTopic="notifications" label="About SMSGate API endpoint">
                      <p>Cloud: leave default. Local mode: use your phone IP, e.g. http://192.168.1.50:8080 (MT-Billing server must be on the same LAN).</p>
                    </InfoButton>
                  </p>
                </FormField>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <FormField label="API Username">
                    <input className="input" value={settings.sms_api_user || ''} onChange={(e) => setS({ sms_api_user: e.target.value })} />
                  </FormField>
                  <FormField label={settings.sms_api_pass_set ? 'API Password (saved)' : 'API Password'}>
                    <input className="input" type="password" placeholder={settings.sms_api_pass_set ? '••••••• (leave blank to keep)' : ''} value={smsPass} onChange={(e) => setSmsPass(e.target.value)} />
                  </FormField>
                </div>
                <FormField label="SIM slot (optional)">
                  <select className="input" value={settings.sms_type || 0} onChange={(e) => setS({ sms_type: Number(e.target.value) })}>
                    <option value={0}>Default SIM</option>
                    <option value={1}>SIM 1</option>
                    <option value={2}>SIM 2</option>
                    <option value={3}>SIM 3</option>
                  </select>
                </FormField>
              </>
            ) : smsProvider === 'semaphore' ? (
              <>
                <p className="text-sm text-slate-500 inline-flex items-center gap-1">
                  Semaphore
                  <InfoButton title="Semaphore setup" helpTopic="notifications" label="About Semaphore setup">
                    <p>Connect your <a className="text-brand-600 underline" href="https://semaphore.co/" target="_blank" rel="noreferrer">Semaphore</a> account. Get your API key from the Semaphore dashboard. Messages are sent via apikey, number, message, and sendername.</p>
                  </InfoButton>
                </p>
                <FormField label={settings.sms_api_pass_set ? 'API Key (saved)' : 'API Key'}>
                  <input className="input" type="password" placeholder={settings.sms_api_pass_set ? '••••••• (leave blank to keep)' : 'Your Semaphore API key'} value={smsPass} onChange={(e) => setSmsPass(e.target.value)} />
                </FormField>
                <FormField label="Sender Name (sendername)">
                  <input className="input" maxLength={11} placeholder="Approved sender name" value={settings.sms_sender || ''} onChange={(e) => setS({ sms_sender: e.target.value })} />
                  <p className="text-xs text-slate-400 mt-1">Approved sender name</p>
                </FormField>
                <FormField label="API Endpoint (optional)">
                  <input className="input" value={settings.sms_api_url || SMS_PROVIDER_DEFAULTS.semaphore.sms_api_url} onChange={(e) => setS({ sms_api_url: e.target.value })} />
                </FormField>
              </>
            ) : (
              <>
                <p className="text-sm text-slate-500 inline-flex items-center gap-1">
                  iSMS
                  <InfoButton title="iSMS setup" helpTopic="notifications" label="About iSMS setup">
                    <p>Connect your <a className="text-brand-600 underline" href="https://www.bulksms.com.ph/sms_api.php" target="_blank" rel="noreferrer">bulksms.com.ph</a> (iSMS) account to send real SMS. Requests use the un, pwd, dstno, msg, type, agreedterm and sendid parameters.</p>
                  </InfoButton>
                </p>
                <FormField label="API Endpoint">
                  <input className="input" value={settings.sms_api_url || ''} onChange={(e) => setS({ sms_api_url: e.target.value })} />
                </FormField>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <FormField label="API Username (un)">
                    <input className="input" value={settings.sms_api_user || ''} onChange={(e) => setS({ sms_api_user: e.target.value })} />
                  </FormField>
                  <FormField label={settings.sms_api_pass_set ? 'API Password (pwd) (saved)' : 'API Password (pwd)'}>
                    <input className="input" type="password" placeholder={settings.sms_api_pass_set ? '••••••• (leave blank to keep)' : ''} value={smsPass} onChange={(e) => setSmsPass(e.target.value)} />
                  </FormField>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <FormField label="Sender ID (sendid)">
                    <input className="input" maxLength={11} value={settings.sms_sender || ''} onChange={(e) => setS({ sms_sender: e.target.value })} />
                  </FormField>
                  <FormField label="Message Type">
                    <select className="input" value={settings.sms_type || 1} onChange={(e) => setS({ sms_type: Number(e.target.value) })}>
                      <option value={1}>ASCII (English) — up to 153 chars</option>
                      <option value={2}>Unicode — up to 63 chars</option>
                    </select>
                  </FormField>
                </div>
              </>
            )}
            <button type="button" className="btn-primary" onClick={saveGateway} disabled={busy}>{busy ? 'Saving…' : 'Save SMS Settings'}</button>
          </div>
        </Card>
      )}

      {tab === 'log' && (
        <Card title="Notification Log" noPadding>
          <div className="p-3 sm:p-5">
            {/* Mobile cards */}
            <ul className="sm:hidden space-y-2.5">
              {logs.map((l) => (
                <li key={l.id} className="rounded-xl border border-slate-200 bg-white px-3.5 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-800 truncate">
                        {l.customer || '—'}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5 break-all">{l.recipient || '—'}</div>
                    </div>
                    <StatusBadge status={l.status === 'simulated' ? 'Not delivered (simulated)' : l.status} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      {l.channel === 'email' ? <Mail size={12} /> : <MessageSquare size={12} />}
                      {l.channel}
                    </span>
                    <span>·</span>
                    <span>{TYPE_LABEL[l.type] || l.type}</span>
                    <span>·</span>
                    <span className="whitespace-nowrap">{new Date(l.date).toLocaleString()}</span>
                  </div>
                  {l.message && (
                    <p className="mt-2 text-sm text-slate-600 leading-snug line-clamp-4 break-words">{l.message}</p>
                  )}
                  {l.detail && <p className="mt-1 text-[11px] text-slate-400 break-words">{l.detail}</p>}
                </li>
              ))}
              {!logs.length && (
                <li className="py-10 text-center text-sm text-slate-400">No notifications yet.</li>
              )}
            </ul>

            {/* Desktop table */}
            <div className="hidden sm:block">
              <DataTable
                columns={[
                  { key: 'time', label: 'Time' },
                  { key: 'channel', label: 'Channel' },
                  { key: 'type', label: 'Type' },
                  { key: 'recipient', label: 'Recipient' },
                  { key: 'message', label: 'Message', className: 'max-w-[280px]' },
                  { key: 'status', label: 'Status' },
                ]}
                rows={logs.map((l) => ({
                  key: l.id,
                  cells: [
                    <span className="text-slate-400 whitespace-nowrap">{new Date(l.date).toLocaleString()}</span>,
                    <span className="inline-flex items-center gap-1 text-slate-600">
                      {l.channel === 'email' ? <Mail size={14} /> : <MessageSquare size={14} />} {l.channel}
                    </span>,
                    <span className="text-slate-500">{TYPE_LABEL[l.type] || l.type}</span>,
                    <span className="text-slate-600">
                      {l.customer}
                      <div className="text-[11px] text-slate-400">{l.recipient || '—'}</div>
                    </span>,
                    <span className="text-slate-500 truncate block max-w-[280px]" title={l.message}>{l.message}</span>,
                    <span>
                      <StatusBadge status={l.status === 'simulated' ? 'Not delivered (simulated)' : l.status} />
                      <div className="text-[11px] text-slate-400">{l.detail}</div>
                    </span>,
                  ],
                }))}
                emptyMessage="No notifications yet."
              />
            </div>
          </div>
        </Card>
      )}
    </Layout>
  );
}

function Row({
  icon,
  label,
  desc,
  info,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  desc: string;
  info?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex items-start sm:items-center gap-2 min-w-0">
        <span className="shrink-0 mt-0.5 sm:mt-0">{icon}</span>
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-700 inline-flex items-center gap-1">
            {label}
            {info ? (
              <InfoButton title={label} helpTopic="notifications" label={`About ${label}`}>
                <p>{info}</p>
              </InfoButton>
            ) : null}
          </div>
          <div className="text-xs text-slate-400 leading-snug">{desc}</div>
        </div>
      </div>
      <div className="shrink-0 self-end sm:self-auto">{children}</div>
    </div>
  );
}
