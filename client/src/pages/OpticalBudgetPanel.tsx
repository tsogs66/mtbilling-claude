import { useMemo, useRef, useState } from 'react';
import { ArrowDownCircle, Plus, Trash2, Download, Save } from 'lucide-react';
import { Card, FormField, IconAction, MobileOverflowCluster, InfoButton } from '../components/ui';
import { api } from '../api';
import {
  DEFAULT_CONNECTOR_DB,
  DEFAULT_DB_PER_KM_1310,
  DEFAULT_DB_PER_KM_1490,
  DEFAULT_FUSION_SPLICE_DB,
  DEFAULT_MECHANICAL_SPLICE_DB,
  formatDb,
  formatDbm,
  simulateOpticalTree,
  topologyToBranches,
  type ChainNapLike,
  type LossConstants,
  type SignalHealth,
  type SimBranch,
  type SimBranchResult,
  type SimEquip,
  type SplitterLike,
  type SplitterRefLike,
} from '../lib/opticalBudget';

interface RefRow extends SplitterRefLike {
  id: number;
}

const EQUIP: { key: SimEquip; label: string }[] = [
  { key: 'direct', label: 'Direct / no splitter' },
  { key: 'PLC', label: 'PLC cassette' },
  { key: 'FBT', label: 'FBT splitter (trunk / tap)' },
  { key: 'FBTC', label: 'FBTC cassette' },
];

function starterBranch(): SimBranch {
  return {
    id: 'b1',
    name: 'End PLC cassette',
    parentId: null,
    parentLeg: 'port',
    fiberKm: 8,
    connectors: 2,
    fusionSplices: 2,
    mechanicalSplices: 0,
    equip: 'PLC',
    ratio: '1:8',
    ports: 8,
  };
}

function healthLabel(health: SignalHealth): string {
  if (health === 'optimal') return 'Optimal';
  if (health === 'marginal') return 'Marginal';
  if (health === 'critical') return 'Critical';
  return 'Unknown';
}

function healthPill(health: SignalHealth): string {
  if (health === 'optimal') return 'bg-emerald-100 text-emerald-700';
  if (health === 'marginal') return 'bg-amber-100 text-amber-700';
  if (health === 'critical') return 'bg-rose-100 text-rose-700';
  return 'bg-slate-200 text-slate-600';
}

function healthBox(health: SignalHealth): string {
  if (health === 'optimal') return 'border-emerald-200 bg-emerald-50';
  if (health === 'marginal') return 'border-amber-200 bg-amber-50';
  if (health === 'critical') return 'border-rose-200 bg-rose-50';
  return 'border-slate-200 bg-slate-50';
}

function formatLoss(loss: number | null): string {
  if (loss == null || !Number.isFinite(loss)) return '—';
  if (loss === 0) return formatDb(0);
  return `−${formatDb(Math.abs(loss))}`;
}

function parseNonNeg(raw: string): number {
  if (raw.trim() === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

function descendantsOf(id: string, branches: SimBranch[]): Set<string> {
  const kids = new Map<string, string[]>();
  for (const b of branches) {
    if (!b.parentId) continue;
    const list = kids.get(b.parentId) ?? [];
    list.push(b.id);
    kids.set(b.parentId, list);
  }
  const out = new Set<string>();
  const walk = (cur: string) => {
    for (const child of kids.get(cur) ?? []) {
      if (out.has(child)) continue;
      out.add(child);
      walk(child);
    }
  };
  walk(id);
  return out;
}

function pathText(branch: SimBranchResult, byId: Map<string, SimBranchResult>): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let cur: SimBranchResult | undefined = branch;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const via = !cur.parentId ? 'from OLT PON' : cur.parentLeg === 'tap' ? 'tap side' : cur.parentLeg === 'through' ? 'trunk side' : 'PLC port';
    parts.unshift(`${cur.name} (${via})`);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return parts.join(' → ');
}

export default function OpticalBudgetPanel({
  rows,
  naps,
  splitters,
}: {
  rows: RefRow[];
  naps: ChainNapLike[];
  splitters: SplitterLike[];
}) {
  const [tx, setTx] = useState('5');
  const [onuTx, setOnuTx] = useState('2');
  const [minDbm, setMinDbm] = useState('-28');
  const [maxDbm, setMaxDbm] = useState('-8');
  const [db1490, setDb1490] = useState(String(DEFAULT_DB_PER_KM_1490));
  const [db1310, setDb1310] = useState(String(DEFAULT_DB_PER_KM_1310));
  const [connDb, setConnDb] = useState(String(DEFAULT_CONNECTOR_DB));
  const [fusionDb, setFusionDb] = useState(String(DEFAULT_FUSION_SPLICE_DB));
  const [mechDb, setMechDb] = useState(String(DEFAULT_MECHANICAL_SPLICE_DB));
  const [branches, setBranches] = useState<SimBranch[]>([starterBranch()]);
  const [oltId, setOltId] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const [saveMsg, setSaveMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const seq = useRef(2);

  const olts = useMemo(() => naps.filter((n) => n.kind === 'olt'), [naps]);
  const refs = useMemo<SplitterRefLike[]>(
    () => rows.map((r) => ({ type: r.type, ratio: r.ratio, ports: r.ports, throughLossDb: r.throughLossDb, tapLossDb: r.tapLossDb })),
    [rows]
  );
  const constants = useMemo<LossConstants>(
    () => ({
      dbPerKm1490: Number(db1490),
      dbPerKm1310: Number(db1310),
      connectorDb: Number(connDb),
      fusionSpliceDb: Number(fusionDb),
      mechanicalSpliceDb: Number(mechDb),
    }),
    [db1490, db1310, connDb, fusionDb, mechDb]
  );

  const result = useMemo(() => {
    try {
      return simulateOpticalTree({
        txDbm: Number(tx),
        onuTxDbm: Number(onuTx),
        branches,
        refs,
        constants,
        minDbm: Number(minDbm),
        maxDbm: Number(maxDbm),
      });
    } catch (err) {
      return {
        txDbm: null,
        onuTxDbm: null,
        branches: [],
        missing: [err instanceof Error ? err.message : 'The optical calculation failed.'],
      };
    }
  }, [tx, onuTx, branches, refs, constants, minDbm, maxDbm]);

  const byResult = useMemo(() => new Map(result.branches.map((b) => [b.id, b])), [result.branches]);

  const patch = (id: string, next: Partial<SimBranch>) =>
    setBranches((list) => list.map((b) => (b.id === id ? { ...b, ...next } : b)));

  const addBranch = () => {
    const parent = branches[branches.length - 1];
    const id = `b${seq.current++}`;
    const parentIsCoupler = parent?.equip === 'FBT' || parent?.equip === 'FBTC';
    setBranches((list) => [
      ...list,
      {
        id,
        name: parentIsCoupler ? 'End PLC cassette' : `Branch ${list.length + 1}`,
        parentId: parent?.id ?? null,
        parentLeg: parentIsCoupler ? 'through' : 'port',
        fiberKm: 1,
        connectors: 2,
        fusionSplices: 1,
        mechanicalSplices: 0,
        equip: 'PLC',
        ratio: '1:8',
        ports: 8,
      },
    ]);
  };

  const removeBranch = (id: string) => {
    setBranches((list) => {
      const target = list.find((b) => b.id === id);
      return list
        .filter((b) => b.id !== id)
        .map((b) =>
          b.parentId === id ? { ...b, parentId: target?.parentId ?? null, parentLeg: target?.parentId ? b.parentLeg : 'port' } : b
        );
    });
  };

  const loadTree = () => {
    if (oltId === '') {
      setNote('Choose an OLT to load its saved PON tree.');
      return;
    }
    const olt = olts.find((o) => o.id === oltId);
    const built = topologyToBranches(naps, splitters, Number(oltId));
    if (olt?.txDbm != null && Number.isFinite(Number(olt.txDbm))) setTx(String(olt.txDbm));
    if (built.length === 0) {
      setNote(`${olt?.name || 'That OLT'} has no downstream NAPs or splitters yet. Add branches below to simulate one.`);
      return;
    }
    setBranches(built);
    setSaveMsg('');
    setNote(`Loaded ${built.length} branch${built.length === 1 ? '' : 'es'} from ${olt?.name || 'the OLT'}. Edit anything here as a what-if, or save span lengths back to the topology.`);
  };

  const saveSpans = async () => {
    const linked = branches.filter((b) => b.sourceId != null && b.sourceKind);
    if (linked.length === 0) {
      setSaveMsg('These branches are not linked to saved topology, so there is nothing to write back.');
      return;
    }
    setSaving(true);
    setSaveMsg('');
    try {
      for (const b of linked) {
        const body = {
          fiberKm: b.fiberKm ?? 0,
          connectors: b.connectors ?? 0,
          fusionSplices: b.fusionSplices ?? 0,
          mechanicalSplices: b.mechanicalSplices ?? 0,
        };
        if (b.sourceKind === 'splitter') await api.put(`/splitters/${b.sourceId}`, body);
        else await api.put(`/naps/${b.sourceId}`, body);
      }
      setSaveMsg(`Saved span lengths on ${linked.length} topology device${linked.length === 1 ? '' : 's'}.`);
    } catch (err) {
      const message =
        err && typeof err === 'object' && 'response' in err
          ? (err as { response?: { data?: { error?: string } } }).response?.data?.error
          : undefined;
      setSaveMsg(message || 'Could not save span lengths.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title="Optical Budget"
      icon={ArrowDownCircle}
      infoTopic="tech-tools"
      infoTitle="Optical budget"
      info={
        <p>Simulates an OLT PON port through fiber spans, unbalanced FBT trunk and tap outputs, and balanced PLC cassettes, including an end-of-line PLC. Downstream fiber is 1490 nm; upstream fiber is 1310 nm. Splitter insertion loss is the reference value only — connectors and splices are counted on the span, once.</p>
      }
    >

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <FormField label="OLT PON Tx (dBm)" hint="Typical GPON +3 to +7">
          <input className="input" type="number" step="0.1" value={tx} onChange={(e) => setTx(e.target.value)} />
        </FormField>
        <FormField label="ONU Tx (dBm)" hint="Used for the 1310 nm upstream estimate">
          <input className="input" type="number" step="0.1" value={onuTx} onChange={(e) => setOnuTx(e.target.value)} />
        </FormField>
        <FormField label="Acceptable min (dBm)" hint="ONU sensitivity, often −28">
          <input className="input" type="number" step="0.1" value={minDbm} onChange={(e) => setMinDbm(e.target.value)} />
        </FormField>
        <FormField label="Acceptable max (dBm)" hint="Overload, often −8">
          <input className="input" type="number" step="0.1" value={maxDbm} onChange={(e) => setMaxDbm(e.target.value)} />
        </FormField>
      </div>

      <details className="mb-4 rounded-xl border border-slate-200 px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium text-slate-600">Fiber and splice coefficients</summary>
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 mt-3">
          <FormField label="1490 nm (dB/km)" hint="Downstream">
            <input className="input" type="number" step="0.01" min="0" value={db1490} onChange={(e) => setDb1490(e.target.value)} />
          </FormField>
          <FormField label="1310 nm (dB/km)" hint="Upstream">
            <input className="input" type="number" step="0.01" min="0" value={db1310} onChange={(e) => setDb1310(e.target.value)} />
          </FormField>
          <FormField label="Connector (dB)" hint="Per mated pair">
            <input className="input" type="number" step="0.01" min="0" value={connDb} onChange={(e) => setConnDb(e.target.value)} />
          </FormField>
          <FormField label="Fusion splice (dB)">
            <input className="input" type="number" step="0.01" min="0" value={fusionDb} onChange={(e) => setFusionDb(e.target.value)} />
          </FormField>
          <FormField label="Mechanical splice (dB)">
            <input className="input" type="number" step="0.01" min="0" value={mechDb} onChange={(e) => setMechDb(e.target.value)} />
          </FormField>
        </div>
      </details>

      <div className="flex flex-wrap items-end gap-2 mb-2">
        <div className="min-w-[220px] flex-1">
          <FormField label="Load saved topology">
            <select className="input" value={oltId} onChange={(e) => setOltId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Select an OLT…</option>
              {olts.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.txDbm != null ? ` · Tx ${o.txDbm} dBm` : ''}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        <MobileOverflowCluster
          sheetTitle="Optical budget actions"
          primary={
            <button type="button" className="btn-secondary" data-allow-write onClick={loadTree}>
              <Download size={16} /> Load tree
            </button>
          }
          actions={[
            {
              key: 'save',
              label: saving ? 'Saving…' : 'Save spans',
              icon: Save,
              onClick: saveSpans,
              disabled: saving,
              loading: saving,
              loadingLabel: 'Saving…',
            },
            {
              key: 'reset',
              label: 'Reset',
              allowWrite: true,
              onClick: () => { setBranches([starterBranch()]); setNote(''); setSaveMsg(''); },
            },
          ]}
        >
          <button type="button" className="btn-secondary" data-allow-write onClick={loadTree}>
            <Download size={16} /> Load tree
          </button>
          <button type="button" className="btn-secondary" onClick={saveSpans} disabled={saving}>
            <Save size={16} /> {saving ? 'Saving…' : 'Save spans'}
          </button>
          <button type="button" className="btn-secondary" data-allow-write onClick={() => { setBranches([starterBranch()]); setNote(''); setSaveMsg(''); }}>
            Reset
          </button>
        </MobileOverflowCluster>
      </div>
      {note && <p className="text-xs text-slate-500 mb-3">{note}</p>}
      {saveMsg && <p className="text-xs text-slate-500 mb-3">{saveMsg}</p>}
      {result.missing.length > 0 && (
        <ul className="mb-3 text-xs text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2 space-y-1">
          {result.missing.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}

      <div className="space-y-3 mb-4">
        {branches.map((b, index) => {
          const parent = b.parentId ? branches.find((p) => p.id === b.parentId) : undefined;
          const blocked = descendantsOf(b.id, branches);
          const showLeg = parent?.equip === 'FBT' || parent?.equip === 'FBTC';
          const ratioRows = rows.filter((r) => r.type === b.equip);
          const ratioKey = `${b.ratio}|${b.ports ?? ''}`;
          const ratioKnown = ratioRows.some((r) => `${r.ratio}|${r.ports ?? ''}` === ratioKey);
          return (
            <div key={b.id} className="rounded-xl border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2 mb-3">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Branch {index + 1}</span>
                <IconAction icon={Trash2} title="Remove branch" tone="rose" onClick={() => removeBranch(b.id)} />
              </div>
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <FormField label="Name">
                  <input className="input" value={b.name} onChange={(e) => patch(b.id, { name: e.target.value })} />
                </FormField>
                <FormField label="Fed from">
                  <select
                    className="input"
                    value={b.parentId ?? ''}
                    onChange={(e) => {
                      const parentId = e.target.value || null;
                      const nextParent = parentId ? branches.find((p) => p.id === parentId) : undefined;
                      const coupler = nextParent?.equip === 'FBT' || nextParent?.equip === 'FBTC';
                      patch(b.id, { parentId, parentLeg: coupler ? (b.parentLeg === 'tap' ? 'tap' : 'through') : 'port' });
                    }}
                  >
                    <option value="">OLT PON port</option>
                    {branches
                      .filter((p) => p.id !== b.id && !blocked.has(p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name || p.id}
                        </option>
                      ))}
                  </select>
                </FormField>
                {showLeg ? (
                  <FormField label="Parent output">
                    <select
                      className="input"
                      value={b.parentLeg === 'tap' ? 'tap' : 'through'}
                      onChange={(e) => patch(b.id, { parentLeg: e.target.value === 'tap' ? 'tap' : 'through' })}
                    >
                      <option value="through">Trunk side</option>
                      <option value="tap">Tap side</option>
                    </select>
                  </FormField>
                ) : (
                  <FormField label="Parent output" hint={parent?.equip === 'PLC' ? 'Every PLC port is equal' : 'Full power from the previous output'}>
                    <input className="input" disabled value={parent?.equip === 'PLC' ? 'PLC cassette port' : b.parentId ? 'Direct passthrough' : 'OLT PON port'} />
                  </FormField>
                )}
                <FormField label="Equipment">
                  <select
                    className="input"
                    value={b.equip}
                    onChange={(e) => {
                      const equip = e.target.value as SimEquip;
                      const first = rows.find((r) => r.type === equip);
                      patch(b.id, {
                        equip,
                        ratio: equip === 'direct' ? '' : first?.ratio || (equip === 'PLC' ? '1:8' : '90:10'),
                        ports: equip === 'direct' ? null : first?.ports ?? b.ports,
                      });
                    }}
                  >
                    {EQUIP.map((e) => (
                      <option key={e.key} value={e.key}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                </FormField>
                {b.equip !== 'direct' && (
                  <FormField label={b.equip === 'PLC' ? 'PLC cassette' : 'Splitter ratio'}>
                    <select
                      className="input"
                      value={ratioKey}
                      onChange={(e) => {
                        const [ratio, ports] = e.target.value.split('|');
                        patch(b.id, { ratio, ports: ports ? Number(ports) : null });
                      }}
                    >
                      {(ratioRows.length === 0 || !ratioKnown) && (
                        <option value={ratioKey}>{b.ratio || 'No reference rows'}{b.ports ? ` · ${b.ports}-port` : ''}</option>
                      )}
                      {ratioRows.map((r) => (
                        <option key={r.id} value={`${r.ratio}|${r.ports ?? ''}`}>
                          {r.ratio}
                          {r.ports ? ` · ${r.ports}-port` : ''}
                          {r.tapLossDb != null ? ` · trunk ${r.throughLossDb} / tap ${r.tapLossDb} dB` : ` · ${r.throughLossDb} dB`}
                        </option>
                      ))}
                    </select>
                  </FormField>
                )}
                <FormField label="Fiber (km)" hint="Span into this device">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="0.1"
                    value={b.fiberKm ?? 0}
                    onChange={(e) => patch(b.id, { fiberKm: parseNonNeg(e.target.value) })}
                  />
                </FormField>
                <FormField label="Connectors" hint="Mated pairs on the span">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="1"
                    value={b.connectors ?? 0}
                    onChange={(e) => patch(b.id, { connectors: parseNonNeg(e.target.value) })}
                  />
                </FormField>
                <FormField label="Fusion splices">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="1"
                    value={b.fusionSplices ?? 0}
                    onChange={(e) => patch(b.id, { fusionSplices: parseNonNeg(e.target.value) })}
                  />
                </FormField>
                <FormField label="Mechanical splices">
                  <input
                    className="input"
                    type="number"
                    min="0"
                    step="1"
                    value={b.mechanicalSplices ?? 0}
                    onChange={(e) => patch(b.id, { mechanicalSplices: parseNonNeg(e.target.value) })}
                  />
                </FormField>
              </div>
            </div>
          );
        })}
      </div>

      <button type="button" className="btn-secondary mb-5" data-allow-write onClick={addBranch}>
        <Plus size={16} /> Add branch
      </button>

      <h3 className="text-sm font-semibold text-slate-700 mb-2 inline-flex items-center gap-1">
        Per-branch results
        <InfoButton title="Optical budget branches" helpTopic="tech-tools" label="About optical budget branches">
          <p>A direct OLT-to-NAP link and an end-of-line PLC cassette both compute with no splitter error.</p>
        </InfoButton>
      </h3>
      {result.branches.length === 0 ? (
        <p className="text-sm text-slate-400">Add a branch to calculate.</p>
      ) : (
        <div className="space-y-3">
          {result.branches.map((b) => (
            <BranchResult key={b.id} branch={b} path={pathText(b, byResult)} />
          ))}
        </div>
      )}
    </Card>
  );
}

function BranchResult({ branch, path }: { branch: SimBranchResult; path: string }) {
  return (
    <div className={`rounded-xl border p-4 ${healthBox(branch.health)}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div>
          <div className="text-xs uppercase tracking-wide font-semibold text-slate-500">{path}</div>
          <div className="text-base font-semibold text-slate-800">{branch.name}</div>
          <div className="text-xs text-slate-500 mt-0.5">{branch.onuLabel}</div>
        </div>
        <div className="text-right">
          <div className="text-2xl font-bold text-slate-900">{formatDbm(branch.onuDbm)}</div>
          <div className={`inline-block mt-1 px-3 py-1 rounded-lg text-sm font-semibold ${healthPill(branch.health)}`}>
            {healthLabel(branch.health)}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200/80 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Stage</th>
              <th className="text-right px-3 py-2 font-medium">Loss</th>
              <th className="text-right px-3 py-2 font-medium">Power</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">Input power</td>
              <td className="px-3 py-2 text-right text-slate-400">—</td>
              <td className="px-3 py-2 text-right font-medium text-slate-700">{formatDbm(branch.inputDbm)}</td>
            </tr>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">Fiber {branch.fiberKm.toFixed(2)} km × 1490 nm downstream</td>
              <td className="px-3 py-2 text-right text-slate-500">{formatDb(branch.fiberLossDb)}</td>
              <td className="px-3 py-2 text-right text-slate-400">—</td>
            </tr>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">Fiber {branch.fiberKm.toFixed(2)} km × 1310 nm upstream</td>
              <td className="px-3 py-2 text-right text-slate-500">{formatDb(branch.fiberLoss1310Db)}</td>
              <td className="px-3 py-2 text-right text-slate-400">—</td>
            </tr>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">Connectors</td>
              <td className="px-3 py-2 text-right text-slate-500">{formatDb(branch.connectorLossDb)}</td>
              <td className="px-3 py-2 text-right text-slate-400">—</td>
            </tr>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">Splices (fusion + mechanical)</td>
              <td className="px-3 py-2 text-right text-slate-500">{formatDb(branch.spliceLossDb)}</td>
              <td className="px-3 py-2 text-right text-slate-400">—</td>
            </tr>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">At equipment input</td>
              <td className="px-3 py-2 text-right text-slate-500">{formatDb(branch.spanLossDb)}</td>
              <td className="px-3 py-2 text-right font-medium text-slate-700">{formatDbm(branch.atEquipmentDbm)}</td>
            </tr>
            {branch.outputs.map((o) => (
              <tr key={o.leg} className="border-t border-slate-100">
                <td className="px-3 py-2 text-slate-700">
                  {o.label}
                  <span className="ml-2 text-xs uppercase tracking-wide text-slate-400">{o.role === 'drop' ? 'user / ONU' : 'continue'}</span>
                </td>
                <td className="px-3 py-2 text-right text-slate-500">{formatLoss(o.lossDb)}</td>
                <td className="px-3 py-2 text-right font-medium text-slate-800">{formatDbm(o.outDbm)}</td>
              </tr>
            ))}
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 font-medium text-slate-700">Cumulative loss to ONU</td>
              <td className="px-3 py-2 text-right font-medium text-slate-700">{formatDb(branch.cumulativeLossDb)}</td>
              <td className="px-3 py-2 text-right font-semibold text-slate-900">{formatDbm(branch.onuDbm)}</td>
            </tr>
            <tr className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-600">Upstream at OLT (1310 nm)</td>
              <td className="px-3 py-2 text-right text-slate-400">—</td>
              <td className="px-3 py-2 text-right font-medium text-slate-700">{formatDbm(branch.upstreamDbm)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {branch.missing.length > 0 && (
        <ul className="mt-3 text-xs text-rose-700 space-y-1">
          {branch.missing.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
      {branch.notes.length > 0 && (
        <ul className="mt-2 text-xs text-amber-700 space-y-1">
          {branch.notes.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
