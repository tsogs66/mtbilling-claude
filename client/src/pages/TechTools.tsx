import { useEffect, useMemo, useState } from 'react';
import { Cable, Plus, Pencil, Trash2, ArrowDownCircle, Boxes, Route } from 'lucide-react';
import Layout from '../components/Layout';
import { Card, DataTable, Modal, ModalFooter, FormField, IconAction, TabPills, TabBar } from '../components/ui';
import { usePageTab } from '../lib/usePageTab';
import { api } from '../api';
import OpticalBudgetPanel from './OpticalBudgetPanel';
import {
  computeNapChainDbm,
  formatDb,
  formatDbm,
  isAsymmetricType,
  legLabel,
  signalHealth,
  type ChainNapLike,
  type ChainStage,
  type FeederHop,
  type SplitterLike,
} from '../lib/opticalBudget';

type SplitterType = 'FBT' | 'PLC' | 'FBTC';

interface SplitterRow {
  id: number;
  type: SplitterType;
  ratio: string;
  ports: number | null;
  throughLossDb: number;
  tapLossDb: number | null;
  notes: string | null;
  sortOrder: number;
}

interface TopologyNap {
  id: number;
  name: string;
  kind: string;
  ports: number;
  parentId: number | null;
  code?: string | null;
  splitterType?: 'FBT' | 'PLC' | 'FBTC' | null;
  splitterRatio?: string | null;
  fbtcLeg?: 'through' | 'tap' | null;
  originSplitterId?: number | null;
  txDbm?: number | null;
  oltName?: string | null;
  parentKind?: string | null;
  usedPorts?: number;
  availablePorts?: number;
}

const TECH_TABS = [
  { key: 'lookup', label: 'Topology Lookup', icon: Route },
  { key: 'budget', label: 'Optical Budget', icon: ArrowDownCircle },
  { key: 'naps', label: 'Available NAPs', icon: Boxes },
  { key: 'reference', label: 'Splitter Loss Reference', icon: Cable },
] as const;

export default function TechTools() {
  const [tool, setTool] = usePageTab('techTools', TECH_TABS.map((t) => t.key), 'lookup');
  const [rows, setRows] = useState<SplitterRow[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [typeTab, setTypeTab] = useState<SplitterType>('PLC');
  const [naps, setNaps] = useState<TopologyNap[]>([]);
  const [splitters, setSplitters] = useState<SplitterLike[]>([]);

  const load = () => api.get('/tech-tools/splitters').then((r) => setRows(r.data));
  const loadNaps = () => api.get('/naps?all=1').then((r) => setNaps(r.data));
  const loadSplitters = () => api.get('/splitters').then((r) => setSplitters(r.data));
  useEffect(() => {
    load();
    loadNaps();
    loadSplitters();
  }, []);

  const del = async (id: number) => {
    await api.delete(`/tech-tools/splitters/${id}`);
    load();
  };

  const filtered = rows.filter((r) => r.type === typeTab);
  const isFbtc = typeTab === 'FBTC';
  const isAsymmetric = isAsymmetricType(typeTab);

  return (
    <Layout title="Tech Tools">
      {/*
        Four independent tools. They used to be stacked in one column, so
        reaching the loss reference meant scrolling past the other three.
      */}
      <div className="mb-4">
        <TabBar tabs={[...TECH_TABS]} active={tool} onChange={setTool} />
      </div>

      {tool === 'lookup' && <TopologyDbmLookup naps={naps} rows={rows} splitters={splitters} />}
      {tool === 'budget' && <OpticalBudgetPanel rows={rows} naps={naps} splitters={splitters} />}
      {tool === 'naps' && <AvailableNaps naps={naps} />}
      {tool === 'reference' && (
      <Card
        title="Splitter Loss Reference"
        icon={Cable}
        infoTopic="tech-tools"
        infoTitle="Splitter loss reference"
        info={
          <p>Typical/reference insertion-loss values — verify against your actual hardware&apos;s datasheet for precision-critical budgets. Every row is editable.</p>
        }
        right={
          <button
            className="btn-primary"
            onClick={() =>
              setEdit({ type: typeTab, ratio: '', ports: '', throughLossDb: '', tapLossDb: '', notes: '' })
            }
          >
            <Plus size={16} /> Add Row
          </button>
        }
      >
        <div className="mb-4">
          <TabPills
            tabs={[
              { key: 'PLC', label: 'PLC' },
              { key: 'FBT', label: 'FBT' },
              { key: 'FBTC', label: 'FBTC (Tap Cassette)' },
            ]}
            active={typeTab}
            onChange={(k) => setTypeTab(k as SplitterType)}
          />
        </div>
        <DataTable
          columns={[
            { key: 'ratio', label: 'Ratio' },
            { key: 'ports', label: isFbtc ? 'Cassette Ports' : 'Ports', align: 'right' },
            { key: 'through', label: isAsymmetric ? 'Through Loss (dB)' : 'Loss (dB)', align: 'right' },
            ...(isAsymmetric ? [{ key: 'tap', label: 'Tap Loss (dB)', align: 'right' as const }] : []),
            { key: 'notes', label: 'Notes' },
            { key: 'actions', label: 'Actions', align: 'right' },
          ]}
          rows={filtered.map((r) => ({
            key: r.id,
            cells: [
              <span className="font-medium text-slate-800">{r.ratio}</span>,
              <span className="text-slate-600">{r.ports ?? '—'}</span>,
              <span className="text-slate-700">{r.throughLossDb.toFixed(1)}</span>,
              ...(isAsymmetric
                ? [<span className="text-slate-700">{r.tapLossDb != null ? r.tapLossDb.toFixed(1) : '—'}</span>]
                : []),
              <span className="text-slate-500 text-xs">{r.notes}</span>,
              <div className="flex items-center justify-end gap-1">
                <IconAction
                  icon={Pencil}
                  title="Edit"
                  tone="sky"
                  onClick={() => setEdit({ ...r, ports: r.ports ?? '', tapLossDb: r.tapLossDb ?? '' })}
                />
                <IconAction icon={Trash2} title="Delete" tone="rose" onClick={() => del(r.id)} />
              </div>,
            ],
          }))}
          emptyMessage="No reference rows for this type yet."
        />
      </Card>
      )}

      {edit && <SplitterModal row={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Layout>
  );
}

function AvailableNaps({ naps }: { naps: TopologyNap[] }) {
  const [q, setQ] = useState('');
  const boxes = useMemo(() => {
    const term = q.trim().toLowerCase();
    return naps
      .filter((n) => n.kind === 'nap')
      .filter((n) => !term || n.name.toLowerCase().includes(term) || (n.code || '').toLowerCase().includes(term))
      .sort((a, b) => (b.availablePorts ?? 0) - (a.availablePorts ?? 0));
  }, [naps, q]);

  return (
    <Card
      title="Available NAPs"
      icon={Boxes}
      infoTopic="tech-tools"
      infoTitle="Available NAPs"
      info={
        <p>Free ports per NAP box, computed from the live topology (splitter capacity minus assigned clients). Sorted by most available first — use this to pick where a new subscriber should land.</p>
      }
      right={
        <input
          className="input w-full md:w-56"
          placeholder="Search NAP name or code…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      }
    >
      <DataTable
        columns={[
          { key: 'name', label: 'NAP' },
          { key: 'olt', label: 'Upstream' },
          { key: 'splitter', label: 'Splitter' },
          { key: 'used', label: 'Used', align: 'right' },
          { key: 'avail', label: 'Available', align: 'right' },
        ]}
        rows={boxes.map((n) => {
          const full = (n.availablePorts ?? 0) <= 0;
          const splitterLabel = n.splitterType && n.splitterRatio ? `${n.splitterType} ${n.splitterRatio}` : '';
          return {
            key: n.id,
            sortValues: {
              name: n.code ? `${n.code} ${n.name}` : n.name,
              olt: n.oltName || '',
              splitter: splitterLabel,
              used: n.usedPorts ?? 0,
              avail: n.availablePorts ?? 0,
            },
            cells: [
              <span className="font-medium text-slate-800">{n.code ? `${n.code} · ${n.name}` : n.name}</span>,
              <span className="text-slate-500 text-xs">{n.oltName || '—'}</span>,
              <span className="text-slate-600 text-xs">{splitterLabel || '—'}</span>,
              <span className="text-slate-600">{n.usedPorts ?? 0} / {n.ports}</span>,
              <span className={`font-semibold ${full ? 'text-rose-600' : 'text-emerald-600'}`}>
                {full ? 'Full' : n.availablePorts}
              </span>,
            ],
          };
        })}
        emptyMessage="No NAPs in the topology yet — add them from the Topology map."
      />
    </Card>
  );
}

function hopSplitter(stage: { splitterType?: string | null; splitterRatio?: string | null; leg: ChainStage['leg']; lossDb: number | null; source: ChainStage['source']; note: string | null }) {
  if (stage.leg === 'direct' || (stage.lossDb === 0 && stage.source === 'passthrough')) {
    return 'Direct — 0.00 dB';
  }
  if (stage.lossDb == null) return 'no reference';
  const star = stage.source === 'ratio-fallback' ? ' *' : '';
  return `−${formatDb(stage.lossDb)} · ${legLabel(stage.splitterRatio, stage.leg, stage.splitterType)}${star}`;
}

function fiberCell(km: number, loss1490: number, loss1310: number) {
  return (
    <div>
      <div>{formatDb(loss1490)} @ 1490</div>
      <div className="text-xs text-slate-400">{formatDb(loss1310)} @ 1310 · {km.toFixed(2)} km</div>
    </div>
  );
}

function TopologyDbmLookup({ naps, rows, splitters }: { naps: TopologyNap[]; rows: SplitterRow[]; splitters: SplitterLike[] }) {
  const napOnly = useMemo(() => naps.filter((n) => n.kind === 'nap'), [naps]);
  const [napId, setNapId] = useState<number | ''>('');
  const [minDbm, setMinDbm] = useState('-28');
  const [maxDbm, setMaxDbm] = useState('-8');
  const [onuTx, setOnuTx] = useState('2');

  useEffect(() => {
    if (napId === '' && napOnly.length > 0) setNapId(napOnly[0].id);
  }, [napOnly, napId]);

  const napsById = useMemo(() => new Map(naps.map((n) => [n.id, n as ChainNapLike])), [naps]);
  const splittersById = useMemo(() => new Map(splitters.map((s) => [s.id, s])), [splitters]);
  const splitterRefs = useMemo(
    () => rows.map((r) => ({ type: r.type, ratio: r.ratio, ports: r.ports, throughLossDb: r.throughLossDb, tapLossDb: r.tapLossDb })),
    [rows]
  );
  const result = useMemo(
    () => (napId ? computeNapChainDbm(Number(napId), napsById, splitterRefs, splittersById, { onuTxDbm: Number(onuTx) }) : null),
    [napId, napsById, splitterRefs, splittersById, onuTx]
  );
  const nap = napId ? naps.find((n) => n.id === napId) : undefined;

  const min = Number(minDbm);
  const max = Number(maxDbm);
  const rx = result?.receivedDbm != null && Number.isFinite(result.receivedDbm) ? result.receivedDbm : null;
  const health = signalHealth(rx, min, max);

  return (
    <Card
      title="Topology Lookup"
      icon={Route}
      infoTopic="tech-tools"
      infoTitle="Topology lookup"
      info={
        <p>Walks a NAP&apos;s upstream chain (OLT PON → fiber spans → FBT trunk or tap, or a PLC cassette → this NAP). A box with no splitter is a direct connection: 0 dB of splitter loss, plus any fiber, connectors and splices stored on that hop. Downstream fiber is 1490 nm; the upstream estimate uses 1310 nm.</p>
      }
    >
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <FormField label="NAP">
          <select className="input" value={napId} onChange={(e) => setNapId(e.target.value ? Number(e.target.value) : '')}>
            <option value="">Select…</option>
            {napOnly.map((n) => (
              <option key={n.id} value={n.id}>
                {n.code ? `${n.code} · ${n.name}` : n.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="ONU Tx (dBm)" hint="1310 nm upstream estimate">
          <input className="input" type="number" step="0.1" value={onuTx} onChange={(e) => setOnuTx(e.target.value)} />
        </FormField>
        <FormField label="Acceptable min (dBm)">
          <input className="input" type="number" step="0.1" value={minDbm} onChange={(e) => setMinDbm(e.target.value)} />
        </FormField>
        <FormField label="Acceptable max (dBm)">
          <input className="input" type="number" step="0.1" value={maxDbm} onChange={(e) => setMaxDbm(e.target.value)} />
        </FormField>
      </div>

      {!result ? (
        <p className="text-sm text-slate-400">No topology chain found — set an upstream OLT/NAP for this box on the Topology map.</p>
      ) : (
        <>
          <div className="rounded-xl border border-slate-200 overflow-x-auto mb-4">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Hop</th>
                  <th className="text-left px-4 py-2 font-medium">Fiber</th>
                  <th className="text-right px-4 py-2 font-medium">Conn / splice</th>
                  <th className="text-left px-4 py-2 font-medium">Splitter</th>
                  <th className="text-right px-4 py-2 font-medium">Output</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-slate-100">
                  <td className="px-4 py-2 text-slate-500">{result.oltName || 'OLT'} launch</td>
                  <td className="px-4 py-2 text-slate-400">—</td>
                  <td className="px-4 py-2 text-right text-slate-400">—</td>
                  <td className="px-4 py-2 text-slate-400">—</td>
                  <td className="px-4 py-2 text-right font-medium text-slate-700">{formatDbm(result.launchDbm)}</td>
                </tr>
                {result.feeder && <FeederRow feeder={result.feeder} />}
                {result.stages.map((s, i) => (
                  <tr key={`${s.napId}-${i}`} className="border-t border-slate-100">
                    <td className="px-4 py-2 text-slate-600">
                      {s.name}
                      <div className="text-xs text-slate-400">in {formatDbm(s.inputDbm)}</div>
                    </td>
                    <td className="px-4 py-2 text-slate-600">{fiberCell(s.fiberKm, s.fiberLossDb, s.fiberLoss1310Db)}</td>
                    <td className="px-4 py-2 text-right text-slate-500" title={`Connectors ${formatDb(s.connectorLossDb)}, splices ${formatDb(s.spliceLossDb)}`}>
                      {formatDb(s.connectorLossDb + s.spliceLossDb)}
                    </td>
                    <td className="px-4 py-2 text-slate-600" title={s.note || s.missing || ''}>
                      {s.lossDb == null ? (
                        <span className="text-rose-600">no reference</span>
                      ) : (
                        hopSplitter(s)
                      )}
                    </td>
                    <td className="px-4 py-2 text-right font-medium text-slate-700">{formatDbm(s.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={`rounded-xl border p-4 flex items-center justify-between ${healthBox(health)}`}>
            <div>
              <div className="text-xs uppercase tracking-wide font-semibold text-slate-500">
                Expected user/ONU Rx at {nap?.name} (1490 nm)
              </div>
              <div className="text-2xl font-bold text-slate-900">{rx != null ? formatDbm(rx) : 'Not known'}</div>
              <div className="text-xs text-slate-500 mt-1">
                Upstream at OLT (1310 nm): {formatDbm(result.upstreamDbm)}
                {result.received1310Dbm != null ? ` · path at 1310 nm from the OLT launch ${formatDbm(result.received1310Dbm)}` : ''}
              </div>
            </div>
            <div className={`px-3 py-1.5 rounded-lg text-sm font-semibold ${healthPill(health)}`}>{healthLabel(health)}</div>
          </div>
          {result.missing.length > 0 && (
            <ul className="mt-3 text-xs text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2 space-y-1">
              {result.missing.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          )}
          {result.notes.length > 0 && (
            <ul className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 space-y-1">
              {result.notes.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function healthLabel(health: ReturnType<typeof signalHealth>): string {
  if (health === 'optimal') return 'Optimal';
  if (health === 'marginal') return 'Marginal';
  if (health === 'critical') return 'Critical';
  return 'Unknown';
}

function healthPill(health: ReturnType<typeof signalHealth>): string {
  if (health === 'optimal') return 'bg-emerald-100 text-emerald-700';
  if (health === 'marginal') return 'bg-amber-100 text-amber-700';
  if (health === 'critical') return 'bg-rose-100 text-rose-700';
  return 'bg-slate-200 text-slate-600';
}

function healthBox(health: ReturnType<typeof signalHealth>): string {
  if (health === 'optimal') return 'border-emerald-200 bg-emerald-50';
  if (health === 'marginal') return 'border-amber-200 bg-amber-50';
  if (health === 'critical') return 'border-rose-200 bg-rose-50';
  return 'border-slate-200 bg-slate-50';
}

function FeederRow({ feeder }: { feeder: FeederHop }) {
  return (
    <tr className="border-t border-slate-100">
      <td className="px-4 py-2 text-slate-600">
        {feeder.name}
        <div className="text-xs text-slate-400">in {formatDbm(feeder.inputDbm)}</div>
      </td>
      <td className="px-4 py-2 text-slate-600">{fiberCell(feeder.fiberKm, feeder.fiberLossDb, feeder.fiberLoss1310Db)}</td>
      <td className="px-4 py-2 text-right text-slate-500">{formatDb(feeder.connectorLossDb + feeder.spliceLossDb)}</td>
      <td className="px-4 py-2 text-slate-600" title={feeder.note || feeder.missing || ''}>
        {feeder.splitterLossDb == null ? (
          <span className="text-rose-600">no reference</span>
        ) : (
          hopSplitter({
            splitterType: feeder.splitterType,
            splitterRatio: feeder.splitterRatio,
            leg: feeder.leg,
            lossDb: feeder.splitterLossDb,
            source: feeder.source,
            note: feeder.note,
          })
        )}
      </td>
      <td className="px-4 py-2 text-right font-medium text-slate-700">{formatDbm(feeder.outputDbm)}</td>
    </tr>
  );
}

function SplitterModal({ row, onClose, onSaved }: any) {
  const [form, setForm] = useState({ ...row });
  const [busy, setBusy] = useState(false);
  const isEdit = !!row.id;
  const isFbtc = form.type === 'FBTC';
  const isAsymmetric = isAsymmetricType(form.type);
  const set = (patch: any) => setForm((f: any) => ({ ...f, ...patch }));

  const save = async () => {
    if (!form.ratio?.trim() || form.throughLossDb === '') return;
    setBusy(true);
    try {
      if (isEdit) await api.put(`/tech-tools/splitters/${row.id}`, form);
      else await api.post('/tech-tools/splitters', form);
      onSaved();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isEdit ? 'Edit Splitter Row' : 'Add Splitter Row'}
      onClose={onClose}
      footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />}
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Type" required>
            <select className="input" value={form.type} onChange={(e) => set({ type: e.target.value })}>
              <option value="PLC">PLC</option>
              <option value="FBT">FBT</option>
              <option value="FBTC">FBTC (tap cassette)</option>
            </select>
          </FormField>
          <FormField label="Ratio" required hint={isAsymmetric ? 'e.g. 95:5 (through:tap)' : 'e.g. 1:8'}>
            <input className="input" value={form.ratio || ''} onChange={(e) => set({ ratio: e.target.value })} />
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={isFbtc ? 'Cassette Ports' : 'Ports'} hint="Informational">
            <input
              className="input"
              type="number"
              value={form.ports ?? ''}
              onChange={(e) => set({ ports: e.target.value })}
            />
          </FormField>
          <FormField label={isAsymmetric ? 'Through Loss (dB)' : 'Loss (dB)'} required>
            <input
              className="input"
              type="number"
              step="0.1"
              value={form.throughLossDb ?? ''}
              onChange={(e) => set({ throughLossDb: e.target.value })}
            />
          </FormField>
        </div>
        {isAsymmetric && (
          <FormField label="Tap Loss (dB)" hint="Subscriber-drop leg">
            <input
              className="input"
              type="number"
              step="0.1"
              value={form.tapLossDb ?? ''}
              onChange={(e) => set({ tapLossDb: e.target.value })}
            />
          </FormField>
        )}
        <FormField label="Notes">
          <input className="input" value={form.notes || ''} onChange={(e) => set({ notes: e.target.value })} />
        </FormField>
      </div>
    </Modal>
  );
}
