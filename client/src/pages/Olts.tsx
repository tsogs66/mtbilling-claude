import { useEffect, useState } from 'react';
import { Radio, Plus, Pencil, Trash2, Wifi, RefreshCw, ScanSearch, Activity, Power } from 'lucide-react';
import { Card, StatusBadge, EmptyState, Modal, ModalFooter, FormField, TabBar, TabPills, MobileOverflowCluster, InfoButton } from '../components/ui';
import SubscriberInfoDrawer from '../components/SubscriberInfoDrawer';
import { usePageTab } from '../lib/usePageTab';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';

/** An OLT can only be read for ONUs if it has a web address or a management host. */
const oltHasAddress = (o: any) => !!String(o?.webBaseUrl || o?.host || '').trim();

function fmtUptime(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const OLT_TABS = [
  { key: 'inventory', label: 'OLT inventory', icon: Radio },
  { key: 'onus', label: 'ONUs / subscribers', icon: Activity },
] as const;

/** OLT inventory panel — Network tab: add by IP, probe online/offline + system details. */
export function OltsPanel() {
  const { canAccess, canWrite } = useAuth();
  const canRebootOnu = canWrite && (canAccess('network') || canAccess('tech-tools'));
  const [view, setView] = usePageTab('networkOlt', OLT_TABS.map((t) => t.key), 'inventory');
  const [olts, setOlts] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState<{ olt: any; result: any | null; error: string } | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [onus, setOnus] = useState<{ olt: any; data: any | null; error: string } | null>(null);
  const [onusBusy, setOnusBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [onuQuery, setOnuQuery] = useState('');
  const [onuFilter, setOnuFilter] = useState<'all' | 'offline' | 'weak' | 'unmatched' | 'ambiguous'>('all');
  /** OLT whose ONUs the inline table shows; defaults to the first readable one. */
  const [onuOltId, setOnuOltId] = useState<number | null>(null);
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);
  const [rebootOnu, setRebootOnu] = useState<any | null>(null);
  const [rebootBusy, setRebootBusy] = useState(false);
  const [rebootError, setRebootError] = useState('');

  const load = (live = false) => {
    setBusy(true);
    setLoadError('');
    return api
      .get(`/olts${live ? '?live=1' : ''}`, { timeout: live ? 180000 : 20000 })
      .then((r) => {
        setOlts(r.data || []);
        setLoadError('');
      })
      .catch((e: any) => {
        setLoadError(e?.response?.data?.error || e?.message || 'Could not load OLTs');
      })
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    load();
    const t = setInterval(() => load(), 30000);
    return () => clearInterval(t);
  }, []);

  const del = async (id: number) => {
    if (!confirm('Delete this OLT? Child NAPs must be removed first.')) return;
    try {
      await api.delete(`/olts/${id}`);
      load();
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Could not delete OLT');
    }
  };

  /**
   * Read-only SNMP scan reporting which OID columns this OLT exposes per ONU.
   * Whitebox EPON boxes keep ONU tables under a vendor arc and rarely publish
   * a MIB, so this is how we find out where the optical readings live.
   */
  const runScan = async (olt: any) => {
    setScan({ olt, result: null, error: '' });
    setScanBusy(true);
    try {
      const r = await api.post('/olts/discover', { id: olt.id }, { timeout: 90000 });
      setScan({ olt, result: r.data, error: '' });
    } catch (e: any) {
      setScan({
        olt,
        result: null,
        error: e?.response?.data?.error || e?.message || 'Scan failed',
      });
    } finally {
      setScanBusy(false);
    }
  };

  /** Live per-ONU optical + status straight from the OLT's own web API. */
  const loadOnus = async (olt: any, refresh = false) => {
    if (!olt) return;
    // Keep the previous rows on screen while refreshing, so the table does not
    // blank out on the OLT list's 30s poll.
    setOnus((prev) => (prev && prev.olt?.id === olt.id ? { ...prev, error: '' } : { olt, data: null, error: '' }));
    setOnusBusy(true);
    try {
      const r = await api.get(`/olts/${olt.id}/onus${refresh ? '?refresh=1' : ''}`, { timeout: 180000 });
      setOnus({ olt, data: r.data, error: '' });
    } catch (e: any) {
      setOnus({ olt, data: null, error: e?.response?.data?.error || e?.message || 'Could not read ONUs' });
    } finally {
      setOnusBusy(false);
    }
  };

  const readableOlts = olts.filter(oltHasAddress);
  const onuOlt = readableOlts.find((o) => o.id === onuOltId) || readableOlts[0] || null;

  const confirmRebootOnu = async () => {
    if (!onuOlt || !rebootOnu) return;
    setRebootBusy(true);
    setRebootError('');
    try {
      await api.post(
        `/olts/${onuOlt.id}/onus/reboot`,
        { ponId: rebootOnu.ponId, onuId: rebootOnu.onuId, expectedMac: rebootOnu.mac },
        { timeout: 45000 }
      );
      setRebootOnu(null);
      await loadOnus(onuOlt, true);
    } catch (e: any) {
      setRebootError(e?.response?.data?.error || e?.message || 'ONU reboot failed.');
    } finally {
      setRebootBusy(false);
    }
  };

  // Pick the first readable OLT once the list arrives, and drop a selection
  // whose OLT has gone away.
  useEffect(() => {
    if (!readableOlts.length) {
      if (onuOltId != null) setOnuOltId(null);
      return;
    }
    if (onuOltId == null || !readableOlts.some((o) => o.id === onuOltId)) setOnuOltId(readableOlts[0].id);
  }, [olts]);

  // Read the table when the chosen OLT changes, and only while its tab is
  // actually showing — no point spending six seconds on the OLT for a table
  // nobody is looking at. The server serves a cached read inside its window,
  // so switching back and forth costs the OLT nothing.
  useEffect(() => {
    if (view === 'onus' && onuOlt) void loadOnus(onuOlt);
  }, [onuOlt?.id, view]);

  const onuTerm = onuQuery.trim().toLowerCase();
  const onuTermPlain = onuTerm.replace(/[^0-9a-f]/g, '');
  const visibleOnus: any[] = ((onus?.data?.onus || []) as any[]).filter((o) => {
    if (onuFilter === 'offline' && o.online) return false;
    if (onuFilter === 'weak' && o.rxHealth !== 'warning' && o.rxHealth !== 'critical') return false;
    if (onuFilter === 'unmatched' && o.subscriber) return false;
    if (onuFilter === 'ambiguous' && !(o.macBlockCandidates > 1 && !o.subscriber)) return false;
    if (!onuTerm) return true;
    // MAC search ignores separators, so "1409dc" and "14:09:dc" both match.
    const macPlain = String(o.mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    return (
      (o.subscriber?.name || '').toLowerCase().includes(onuTerm) ||
      (o.subscriber?.username || '').toLowerCase().includes(onuTerm) ||
      (o.name || '').toLowerCase().includes(onuTerm) ||
      (o.equipId || '').toLowerCase().includes(onuTerm) ||
      (o.swVersion || '').toLowerCase().includes(onuTerm) ||
      String(o.ponId || '').toLowerCase().includes(onuTerm) ||
      String(o.onuId) === onuTerm ||
      (onuTermPlain.length >= 2 && macPlain.includes(onuTermPlain))
    );
  });

  return (
    <div>
      <div className="flex justify-end mb-4">
        <MobileOverflowCluster
          primary={
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                setEdit({
                  name: '',
                  host: '',
                  snmpPort: 161,
                  snmpCommunity: 'public',
                  ports: 8,
                  vendor: '',
                  model: '',
                  status: 'offline',
                })
              }
            >
              <Plus size={16} /> Add OLT
            </button>
          }
          actions={[
            {
              key: 'refresh',
              label: 'Refresh status',
              icon: RefreshCw,
              onClick: () => load(true),
              disabled: busy,
              loading: busy,
            },
          ]}
          sheetTitle="OLT actions"
        >
          <button type="button" className="btn-secondary text-sm" onClick={() => load(true)} disabled={busy}>
            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> Refresh status
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() =>
              setEdit({
                name: '',
                host: '',
                snmpPort: 161,
                snmpCommunity: 'public',
                ports: 8,
                vendor: '',
                model: '',
                status: 'offline',
              })
            }
          >
            <Plus size={16} /> Add OLT
          </button>
        </MobileOverflowCluster>
      </div>

      {/*
        The ONU table is long on its own, so it lives on its own sub-tab
        rather than under a column of OLT cards.
      */}
      {olts.length > 0 && (
        <div className="mb-4">
          <TabBar tabs={[...OLT_TABS]} active={view} onChange={setView} />
        </div>
      )}

      {loadError ? (
        <div className="text-sm text-rose-700 bg-rose-50 border border-rose-100 rounded-xl px-4 py-3 mb-4">{loadError}</div>
      ) : null}
      {olts.length === 0 && busy ? (
        <div className="text-sm text-slate-500 py-10 text-center">Reading OLT status…</div>
      ) : olts.length === 0 && !loadError ? (
        <EmptyState message='No OLTs configured. Click "Add OLT" and enter the management IP.' icon={Radio} />
      ) : view === 'inventory' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {olts.map((o) => (
            <Card
              key={o.id}
              interactive
              title={o.name}
              icon={Radio}
              right={<StatusBadge status={o.status === 'online' || o.online ? 'online' : 'offline'} />}
            >
              <div className="text-xs text-slate-400 truncate">
                {[o.vendor, o.model || o.sysName].filter(Boolean).join(' · ') || 'System details pending'}
              </div>
              <dl className="mt-3 text-sm space-y-1">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">IP / Host</dt>
                  <dd className="text-slate-700 font-mono text-xs">{o.host || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Vendor</dt>
                  <dd className="text-slate-700">{o.vendor || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Model / Name</dt>
                  <dd className="text-slate-700 truncate max-w-[60%] text-right">{o.model || o.sysName || '—'}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">PON ports</dt>
                  <dd className="text-slate-700">{o.ports ?? '—'}</dd>
                </div>
                {o.probeError && o.status !== 'online' && (
                  <div className="text-[11px] text-rose-600 mt-1">{o.probeError}</div>
                )}
                {o.lastProbeAt && (
                  <div className="text-[11px] text-slate-400 mt-1">
                    Probed {new Date(o.lastProbeAt).toLocaleString()}
                  </div>
                )}
              </dl>
              <div className="flex items-center gap-3 mt-3 text-slate-400">
                <button type="button" className="inline-flex items-center gap-1 text-sm hover:text-sky-600" onClick={() => setEdit(o)}>
                  <Pencil size={14} /> Edit
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-sm hover:text-emerald-600"
                  title="Show this OLT's ONUs"
                  disabled={!oltHasAddress(o)}
                  onClick={() => {
                    setOnuOltId(o.id);
                    setView('onus');
                  }}
                >
                  <Activity size={14} /> ONUs
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-sm hover:text-sky-600"
                  title="Read-only SNMP scan: reports what per-ONU data this OLT exposes"
                  disabled={!o.host || scanBusy}
                  onClick={() => void runScan(o)}
                >
                  <ScanSearch size={14} /> Scan ONU data
                </button>
                <button type="button" className="inline-flex items-center gap-1 text-sm hover:text-rose-600" onClick={() => del(o.id)}>
                  <Trash2 size={14} /> Delete
                </button>
              </div>
            </Card>
          ))}
        </div>
      ) : null}

      {/*
        Live ONU table, shown on the page rather than behind a button.
        A read is one list call plus a detail call per ONU — about ninety
        requests against live plant — so the server caches it for a minute and
        shares a read already in flight; Refresh forces a fresh one.
      */}
      {view === 'onus' && !onuOlt && olts.length > 0 && (
        <EmptyState message="No OLT has a web address or host set yet, so there are no ONUs to read." icon={Radio} />
      )}
      {view === 'onus' && onuOlt && (
        <Card
          title={`ONUs on ${onuOlt.name}`}
          icon={Activity}
          right={
            <div className="flex items-center gap-2">
              {olts.filter(oltHasAddress).length > 1 && (
                <select
                  className="input text-xs py-1"
                  value={onuOltId ?? ''}
                  onChange={(e) => setOnuOltId(Number(e.target.value))}
                >
                  {olts.filter(oltHasAddress).map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-sky-600 disabled:text-slate-300"
                disabled={onusBusy}
                onClick={() => void loadOnus(onuOlt, true)}
              >
                <RefreshCw size={13} className={onusBusy ? 'animate-spin' : ''} /> Refresh
              </button>
            </div>
          }
        >
          {onusBusy && !onus?.data && (
            <p className="text-sm text-slate-500">Reading ONUs from {onuOlt.name}…</p>
          )}
          {onus?.error && (
            <p className="text-sm text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-2">
              {onus.error}
            </p>
          )}
          {onus?.data && (
            <div className="space-y-3">
              <p className="text-xs text-slate-500">
                {onus.data.total} ONU(s) · {onus.data.matched} matched to subscribers
                {onus.data.matchedByOffset > 0 && ` (${onus.data.matchedByOffset} by MAC offset`}
                {onus.data.matchedByOffset > 0 && onus.data.matchedByBlock > 0 && `, ${onus.data.matchedByBlock} on last digit`}
                {onus.data.matchedByOffset > 0 && ')'}
                {onus.data.ambiguous > 0 && ` · ${onus.data.ambiguous} on a shared MAC block`} ·
                {' '}{onus.data.withOptical} reporting optical ·
                read {new Date(onus.data.fetchedAt).toLocaleTimeString()}
                {onus.data.cached && onus.data.ageSec > 0 ? ` (${onus.data.ageSec}s ago)` : ''}
              </p>
              <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
                <input
                  className="input text-sm w-full md:flex-1 md:min-w-[16rem]"
                  placeholder="Search name, username, MAC, PON, hardware or ONU id…"
                  value={onuQuery}
                  onChange={(e) => setOnuQuery(e.target.value)}
                />
                <TabPills
                  tabs={[
                    { key: 'all', label: 'All' },
                    { key: 'offline', label: 'Offline' },
                    { key: 'weak', label: 'Weak signal' },
                    { key: 'unmatched', label: 'Unmatched' },
                    { key: 'ambiguous', label: 'Shared MAC block' },
                  ]}
                  active={onuFilter}
                  onChange={setOnuFilter}
                />
              </div>
              {onus.data.errors?.length > 0 && (
                <ul className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-2 space-y-0.5">
                  {onus.data.errors.map((e: string) => <li key={e}>{e}</li>)}
                </ul>
              )}
              <div className="overflow-x-auto max-h-[60vh]">
                <table className="w-full text-xs">
                  <thead className="text-slate-500 text-left sticky top-0 bg-white">
                    <tr>
                      <th className="py-1 pr-3">PON</th>
                      <th className="py-1 pr-3">ONU</th>
                      <th className="py-1 pr-3">Subscriber</th>
                      <th className="py-1 pr-3">State</th>
                      <th className="py-1 pr-3">Rx dBm</th>
                      <th className="py-1 pr-3">Tx dBm</th>
                      <th className="py-1 pr-3">Hardware</th>
                      <th className="py-1 pr-3">Firmware</th>
                      <th className="py-1 pr-3">Dist.</th>
                      <th className="py-1 pr-3">Temp</th>
                      <th className="py-1 pr-3">Uptime</th>
                      <th className="py-1">MAC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleOnus.map((o: any) => (
                      <tr key={`${o.ponId}-${o.onuId}`} className="border-t border-slate-100">
                        <td className="py-1 pr-3 font-mono whitespace-nowrap">{o.ponId || '—'}</td>
                        <td className="py-1 pr-3 font-mono">{o.onuId}</td>
                        <td className="py-1 pr-3 max-w-[16rem]">
                          <div className="flex flex-wrap items-center gap-1">
                            {o.subscriber ? (
                              <>
                                {Number(o.subscriber.id) > 0 ? (
                                  <button
                                    type="button"
                                    className="text-brand-700 hover:underline"
                                    title="Open subscriber details"
                                    onClick={() => setInfoSubscriberId(Number(o.subscriber.id))}
                                  >
                                    {o.subscriber.name}
                                  </button>
                                ) : (
                                  o.subscriber.name
                                )}
                                {o.macOffset !== 0 && (
                                  <span
                                    className="text-[10px] text-amber-700"
                                    title={
                                      o.matchRule === 'same-block'
                                        ? `Same MAC block, last digit only: recorded ${o.macOffset > 0 ? 'above' : 'below'} the ONU by ${Math.abs(o.macOffset)}, via ${o.matchedVia}.`
                                        : `Matched ${Math.abs(o.macOffset)} off the recorded MAC, via ${o.matchedVia}.`
                                    }
                                  >
                                    {o.matchRule === 'same-block' ? '⊂' : '±'}
                                    {Math.abs(o.macOffset)}
                                  </span>
                                )}
                              </>
                            ) : o.macBlockCandidates > 1 ? (
                              <span className="text-amber-700" title={`${o.macBlockCandidates} subscribers have a MAC in this ONU's block, so no link is guessed.`}>
                                {o.macBlockCandidates} in MAC block
                              </span>
                            ) : (
                              <span className="text-slate-400">unmatched</span>
                            )}
                            {canRebootOnu ? (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-700 hover:bg-slate-500/10 disabled:opacity-40"
                                title={o.mac ? 'Reboot ONU' : 'ONU MAC is required to reboot'}
                                disabled={!o.mac || rebootBusy}
                                onClick={() => {
                                  setRebootError('');
                                  setRebootOnu(o);
                                }}
                              >
                                <Power size={12} /> Reboot
                              </button>
                            ) : null}
                          </div>
                        </td>
                        <td className={`py-1 pr-3 ${o.online ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {o.online ? 'online' : 'offline'}
                        </td>
                        <td
                          className={`py-1 pr-3 font-mono font-medium ${
                            o.rxHealth === 'critical'
                              ? 'text-rose-700'
                              : o.rxHealth === 'warning'
                                ? 'text-amber-700'
                                : o.rxHealth === 'ok'
                                  ? 'text-emerald-700'
                                  : 'text-slate-400'
                          }`}
                          title={o.rxPowerRange ? `OLT thresholds: ${o.rxPowerRange.join(', ')}` : undefined}
                        >
                          {o.rxPower ?? '—'}
                        </td>
                        <td className="py-1 pr-3 font-mono">{o.txPower ?? '—'}</td>
                        <td className="py-1 pr-3 whitespace-nowrap" title={o.onuType || undefined}>
                          {[o.equipId, o.hwVersion].filter(Boolean).join(' · ') || '—'}
                        </td>
                        <td className="py-1 pr-3 font-mono text-slate-500 truncate max-w-[9rem]" title={o.swVersion || undefined}>
                          {o.swVersion || '—'}
                        </td>
                        <td className="py-1 pr-3 whitespace-nowrap">{o.distanceM != null ? `${o.distanceM} m` : '—'}</td>
                        <td className="py-1 pr-3 whitespace-nowrap">{o.temperatureC != null ? `${o.temperatureC} °C` : '—'}</td>
                        <td className="py-1 pr-3 whitespace-nowrap">{fmtUptime(o.uptimeSec)}</td>
                        <td className="py-1 font-mono text-slate-500 whitespace-nowrap">{o.mac || '—'}</td>
                      </tr>
                    ))}
                    {visibleOnus.length === 0 && (
                      <tr>
                        <td colSpan={12} className="py-3 text-center text-slate-400">
                          Nothing matches that search or filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                ONU match legend
                <InfoButton title="ONU matching" helpTopic="olts" label="About ONU matching">
                  <p>Rx is graded against the thresholds the OLT itself reports, which vary by optics module. A blank Rx/Tx means the OLT reported no reading.</p>
                  <p>Subscribers are matched on CPE MAC, ONU serial or the live PPPoE caller-id; ⊂ marks a last-digit match and ± a near one.</p>
                </InfoButton>
              </p>
            </div>
          )}
        </Card>
      )}

      {scan && (
        <Modal title={`ONU data on ${scan.olt.name}`} onClose={() => setScan(null)} wide>
          {scanBusy && <p className="text-sm text-slate-500">Walking the OLT over SNMP… this can take up to a minute.</p>}
          {!scanBusy && scan.error && <p className="text-sm text-rose-600">{scan.error}</p>}
          {!scanBusy && scan.result && (
            <div className="space-y-3 text-sm">
              {/* The server's `error` names the host, port and community it
                  tried — the one thing needed to tell "SNMP is off" from
                  "this OLT row points at the wrong IP". Showing only the
                  generic hint hid that. */}
              {scan.result.error && (
                <p className="text-sm text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-2">
                  {scan.result.error}
                </p>
              )}
              {scan.result.hint && <p className="text-slate-600">{scan.result.hint}</p>}
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-slate-500">System</dt>
                <dd className="font-mono break-all">{scan.result.sysDescr || '—'}</dd>
                <dt className="text-slate-500">Vendor arc</dt>
                <dd className="font-mono">{scan.result.vendorArc || '—'}</dd>
                <dt className="text-slate-500">Varbinds read</dt>
                <dd>{scan.result.totalVarbinds}</dd>
                <dt className="text-slate-500">Probed</dt>
                <dd className="font-mono">
                  {scan.olt.host || '—'}:{scan.olt.snmpPort || 161} · community &quot;{scan.olt.snmpCommunity || 'public'}&quot;
                </dd>
              </dl>
              {scan.result.columns?.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-slate-500 text-left">
                      <tr>
                        <th className="py-1 pr-3">OID column</th>
                        <th className="py-1 pr-3">Rows</th>
                        <th className="py-1 pr-3">Looks like</th>
                        <th className="py-1">Samples</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {scan.result.columns.map((c: any) => (
                        <tr key={c.prefix} className="border-t border-slate-100">
                          <td className="py-1 pr-3">{c.prefix}</td>
                          <td className="py-1 pr-3">{c.rows}</td>
                          <td className={`py-1 pr-3 font-sans ${c.looksLike === 'optical-power' ? 'text-emerald-700 font-medium' : 'text-slate-500'}`}>
                            {c.looksLike || '—'}
                          </td>
                          <td className="py-1 truncate max-w-[16rem]">{(c.samples || []).join(', ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                Read-only SNMP discover
                <InfoButton title="SNMP discover" helpTopic="olts" label="About SNMP discover">
                  <p>Nothing was changed on the OLT — this only reads. Send this table over and the per-ONU poller can be wired to the right columns.</p>
                </InfoButton>
              </p>
            </div>
          )}
        </Modal>
      )}

      {edit && (
        <OltModal
          olt={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            load();
          }}
        />
      )}

      {rebootOnu && onuOlt && (
        <Modal
          title="Reboot ONU"
          subtitle={onuOlt.name}
          onClose={() => {
            if (!rebootBusy) setRebootOnu(null);
          }}
          maxWidth="sm"
          footer={
            <>
              <button type="button" className="btn-secondary w-full sm:w-auto" disabled={rebootBusy} onClick={() => setRebootOnu(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary w-full sm:w-auto" disabled={rebootBusy} onClick={() => void confirmRebootOnu()}>
                {rebootBusy ? 'Rebooting…' : 'Reboot ONU'}
              </button>
            </>
          }
        >
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-slate-500">OLT</dt>
            <dd className="font-medium text-slate-800">{onuOlt.name}</dd>
            <dt className="text-slate-500">PON</dt>
            <dd className="font-mono text-slate-800">{rebootOnu.ponId || '—'}</dd>
            <dt className="text-slate-500">ONU ID</dt>
            <dd className="font-mono text-slate-800">{rebootOnu.onuId}</dd>
            <dt className="text-slate-500">MAC</dt>
            <dd className="font-mono text-slate-800">{rebootOnu.mac || '—'}</dd>
            <dt className="text-slate-500">Subscriber</dt>
            <dd className="text-slate-800">{rebootOnu.subscriber?.name || rebootOnu.subscriber?.username || 'unmatched'}</dd>
          </dl>
          {rebootError ? (
            <p className="mt-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">{rebootError}</p>
          ) : null}
        </Modal>
      )}

      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />
    </div>
  );
}

function OltModal({ olt, onClose, onSaved }: any) {
  const [form, setForm] = useState({ ...olt });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const isEdit = !!olt.id;
  const set = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));

  const test = async () => {
    if (!form.host?.trim()) {
      setTestResult({ online: false, error: 'Enter an IP address first' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api.post('/olts/test', form);
      setTestResult(r.data);
      if (r.data.sysName) set({ name: form.name || r.data.sysName });
      if (r.data.vendor) set({ vendor: r.data.vendor });
      if (r.data.model) set({ model: r.data.model });
    } catch (e: any) {
      setTestResult({ online: false, error: e?.response?.data?.error || 'Test failed' });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!form.name?.trim() || !form.host?.trim()) return;
    setBusy(true);
    try {
      if (isEdit) await api.put(`/olts/${olt.id}`, form);
      else await api.post('/olts', form);
      onSaved();
    } catch (e: any) {
      setTestResult({ online: false, error: e?.response?.data?.error || 'Save failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? 'Edit OLT' : 'Add OLT'}
      onClose={onClose}
      footer={<ModalFooter onCancel={onClose} onConfirm={save} confirmLabel="Save OLT" busy={busy} />}
    >
      <div className="space-y-4">
        <FormField
          label="Name"
          required
          infoTitle="OLT name"
          infoTopic="olts"
          info={<p>The same OLT as the Topology map pin. Coordinates stay where the map left them.</p>}
        >
          <input className="input" value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="OLT Main" />
        </FormField>
        <FormField label="IP Address / Host" required>
          <input className="input font-mono" value={form.host || ''} onChange={(e) => set({ host: e.target.value })} placeholder="192.168.1.10" />
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="SNMP Port">
            <input className="input" type="number" value={form.snmpPort ?? 161} onChange={(e) => set({ snmpPort: Number(e.target.value) })} />
          </FormField>
          <FormField label="SNMP Community">
            <input className="input font-mono" value={form.snmpCommunity || 'public'} onChange={(e) => set({ snmpCommunity: e.target.value })} />
          </FormField>
        </div>
        <FormField
          label="OLT web address (optional)"
          hint="e.g. https://olt.example.com"
          infoTitle="OLT web address"
          infoTopic="olts"
          info={<p>Where the OLT&apos;s own web UI lives. Used to read per-ONU optical power when the OLT has no SNMP. Defaults to the host above.</p>}
        >
          <input
            className="input font-mono text-sm"
            value={form.webBaseUrl || ''}
            onChange={(e) => set({ webBaseUrl: e.target.value })}
            placeholder="https://olt.example.com"
          />
        </FormField>
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600 hover:text-slate-800">
            OLT web authentication (optional)
          </summary>
          <p className="text-[11px] text-slate-500 mt-1.5 mb-2 inline-flex items-center gap-1">
            Optional web login
            <InfoButton title="OLT web authentication" helpTopic="olts" label="About OLT web authentication">
              <p>Leave blank if the OLT is open on your LAN. If it is published to the internet it should sit behind Cloudflare Access — create a service token in Zero Trust, allow it on the OLT&apos;s Access application, and put the token here so the panel can still read ONUs.</p>
            </InfoButton>
          </p>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="CF Access Client ID">
              <input
                className="input font-mono text-xs"
                value={form.webCfClientId || ''}
                onChange={(e) => set({ webCfClientId: e.target.value })}
                placeholder="xxxx.access"
              />
            </FormField>
            <FormField label="CF Access Client Secret">
              <input
                className="input font-mono text-xs"
                type="password"
                value={form.webCfClientSecret || ''}
                onChange={(e) => set({ webCfClientSecret: e.target.value })}
                autoComplete="new-password"
              />
            </FormField>
            <FormField label="Basic auth user">
              <input className="input text-xs" value={form.webBasicUser || ''} onChange={(e) => set({ webBasicUser: e.target.value })} autoComplete="off" />
            </FormField>
            <FormField label="Basic auth password">
              <input className="input text-xs" type="password" value={form.webBasicPass || ''} onChange={(e) => set({ webBasicPass: e.target.value })} autoComplete="new-password" />
            </FormField>
          </div>
          <FormField
            label="Session cookie"
            infoTitle="Session cookie"
            infoTopic="olts"
            info={<p>Only for OLTs that authenticate with their own login session.</p>}
          >
            <input className="input font-mono text-xs" value={form.webCookie || ''} onChange={(e) => set({ webCookie: e.target.value })} />
          </FormField>
        </details>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Vendor">
            <input className="input" value={form.vendor || ''} onChange={(e) => set({ vendor: e.target.value })} placeholder="Huawei / ZTE / …" />
          </FormField>
          <FormField label="PON Ports">
            <input className="input" type="number" value={form.ports ?? 8} onChange={(e) => set({ ports: Number(e.target.value) })} />
          </FormField>
        </div>
        <button type="button" className="btn-secondary text-sm inline-flex items-center gap-1.5" onClick={test} disabled={testing}>
          <Wifi size={14} /> {testing ? 'Probing…' : 'Test connection'}
        </button>
        {testResult && (
          <div className={`text-sm rounded-xl border px-3 py-2 ${testResult.online ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
            {testResult.online ? (
              <>
                <b>Online</b>
                {testResult.sysName ? ` · ${testResult.sysName}` : ''}
                {testResult.vendor ? ` · ${testResult.vendor}` : ''}
                {testResult.model ? ` · ${testResult.model}` : ''}
              </>
            ) : (
              <>{testResult.error || 'Offline / unreachable'}</>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
