import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardList, Plus, Pencil, Trash2, Wrench } from 'lucide-react';
import Layout from '../components/Layout';
import { Card, DataTable, IconAction, Modal, ModalFooter, FormField, StatTile, StatusBadge, TabPills } from '../components/ui';
import SubscriberInfoDrawer from '../components/SubscriberInfoDrawer';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { subscribePortalLive } from '../lib/portalLive';

const TYPES = [
  { key: 'new_install', label: 'New Install' },
  { key: 'repair', label: 'Repair' },
  { key: 'follow_up', label: 'Follow-up' },
  { key: 'disconnect', label: 'Disconnect' },
  { key: 'other', label: 'Other' },
];
const STATUSES = [
  { key: '', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In Progress' },
  { key: 'follow_up', label: 'Follow-up' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

export default function JobOrders() {
  const { user } = useAuth();
  const isTech = /tech/i.test(String(user?.role || ''));
  const [jobs, setJobs] = useState<any[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState('');
  const [myJobsOnly, setMyJobsOnly] = useState(isTech);
  const [edit, setEdit] = useState<any>(null);
  const [subs, setSubs] = useState<any[]>([]);
  const [infoSubscriberId, setInfoSubscriberId] = useState<number | null>(null);

  const load = () =>
    api.get(`/job-orders${status ? `?status=${status}` : ''}`).then((r) => {
      setJobs(r.data.jobs || []);
      setCounts(r.data.counts || {});
    });

  useEffect(() => {
    load();
  }, [status]);

  useEffect(() => {
    const token = localStorage.getItem('mt_token') || '';
    return subscribePortalLive({
      path: '/client-portal/events',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      onEvent: (event, data) => {
        if (event === 'ticket' || data?.type === 'ticket') load();
      },
    });
  }, [status]);

  useEffect(() => {
    api.get('/pppoe/users?service=pppoe').then((r) => {
      const rows = Array.isArray(r.data) ? r.data : r.data.users || [];
      setSubs(rows.map((s: any) => ({
        ...s,
        customer_name: s.customer_name || s.customer,
        account_number: s.account_number || s.account,
      })));
    }).catch(() => {});
  }, []);

  const visibleJobs = useMemo(() => {
    if (!myJobsOnly || !user?.username) return jobs;
    const me = String(user.username).toLowerCase();
    return jobs.filter((j) => String(j.assigned_to || '').toLowerCase() === me);
  }, [jobs, myJobsOnly, user?.username]);

  const del = async (id: number) => {
    if (!confirm('Delete this job order?')) return;
    await api.delete(`/job-orders/${id}`);
    load();
  };

  return (
    <Layout title="Job Orders">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
        <StatTile label="Open" value={counts.open || 0} icon={ClipboardList} tone="text-sky-600" delay={0} />
        <StatTile label="In Progress" value={counts.in_progress || 0} icon={Wrench} tone="text-amber-600" delay={50} />
        <StatTile label="Follow-up" value={counts.follow_up || 0} icon={ClipboardList} tone="text-orange-600" delay={100} />
        <StatTile label="Completed" value={counts.completed || 0} icon={ClipboardList} tone="text-emerald-600" delay={150} />
      </div>

      <Card
        title="Field Job Orders"
        icon={ClipboardList}
        right={
          <button className="btn-primary" onClick={() => setEdit({ type: 'repair', status: 'open', priority: 'normal' })}>
            <Plus size={16} /> New Job
          </button>
        }
      >
        <div className="mb-4 flex flex-nowrap md:flex-wrap items-center gap-3 overflow-x-auto md:overflow-visible">
          <TabPills
            tabs={STATUSES.map((s) => ({ key: s.key || 'all', label: s.label }))}
            active={status || 'all'}
            onChange={(k) => setStatus(k === 'all' ? '' : k)}
          />
          {isTech && (
            <button
              type="button"
              className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition ${
                myJobsOnly
                  ? 'bg-sky-50 border-sky-300 text-sky-800'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
              onClick={() => setMyJobsOnly((v) => !v)}
            >
              My jobs
            </button>
          )}
        </div>
        <DataTable
          columns={[
            { key: 'number', label: 'JO #' },
            { key: 'customer', label: 'Customer' },
            { key: 'type', label: 'Type' },
            { key: 'status', label: 'Status' },
            { key: 'tech', label: 'Assigned' },
            { key: 'actions', label: '', align: 'right' },
          ]}
          rows={visibleJobs.map((j) => ({
            key: j.id,
            cells: [
              <span className="font-mono text-sm font-medium text-slate-800">{j.number}</span>,
              <div>
                {Number(j.pppoe_user_id || j.subscriber_id) > 0 ? (
                  <button
                    type="button"
                    className="font-medium text-brand-700 hover:underline text-left"
                    title="Open subscriber details"
                    onClick={() => setInfoSubscriberId(Number(j.pppoe_user_id || j.subscriber_id))}
                  >
                    {j.customer_name || '—'}
                  </button>
                ) : (
                  <div className="font-medium text-slate-800">{j.customer_name || '—'}</div>
                )}
                <div className="text-xs text-slate-400">{j.contact || j.address || ''}</div>
              </div>,
              TYPES.find((t) => t.key === j.type)?.label || j.type,
              <StatusBadge
                status={STATUSES.find((s) => s.key === j.status)?.label || j.status}
              />,
              j.assigned_to || '—',
              <div className="flex justify-end gap-1">
                <IconAction icon={Pencil} title="Edit" tone="sky" onClick={() => setEdit(j)} />
                <IconAction icon={Trash2} title="Delete" tone="rose" onClick={() => del(j.id)} />
              </div>,
            ],
          }))}
          emptyMessage={myJobsOnly ? 'No jobs assigned to you.' : 'No job orders yet.'}
        />
      </Card>

      <SubscriberInfoDrawer subscriberId={infoSubscriberId} onClose={() => setInfoSubscriberId(null)} />

      {edit && (
        <JobModal
          job={edit}
          subs={subs}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            load();
          }}
        />
      )}
    </Layout>
  );
}

type MaterialLine = { inventoryId: number; qty: number };

function parseMaterialLines(raw: unknown): { lines: MaterialLine[]; invalid: boolean } {
  if (raw == null || String(raw).trim() === '') return { lines: [], invalid: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return { lines: [], invalid: true };
  }
  if (!Array.isArray(parsed)) return { lines: [], invalid: true };
  const merged = new Map<number, number>();
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const inventoryId = Number(row.inventoryId ?? row.inventory_id ?? row.id);
    const qty = Number(row.qty ?? row.quantity);
    if (!Number.isFinite(inventoryId) || inventoryId <= 0) continue;
    if (!Number.isFinite(qty) || qty <= 0) continue;
    merged.set(inventoryId, (merged.get(inventoryId) || 0) + qty);
  }
  return {
    lines: [...merged.entries()].map(([inventoryId, qty]) => ({ inventoryId, qty })),
    invalid: false,
  };
}

function MaterialsPicker({ raw, onChange }: { raw: unknown; onChange: (json: string) => void }) {
  const parsed = parseMaterialLines(raw);
  const [items, setItems] = useState<any[]>([]);
  const [lines, setLines] = useState<MaterialLine[]>(parsed.lines);
  const [keepRaw, setKeepRaw] = useState(parsed.invalid);
  const [pickId, setPickId] = useState('');
  const [pickQty, setPickQty] = useState('1');

  useEffect(() => {
    api.get('/inventory').then((r) => setItems(Array.isArray(r.data) ? r.data : [])).catch(() => setItems([]));
  }, []);

  const publish = (next: MaterialLine[]) => {
    setLines(next);
    setKeepRaw(false);
    onChange(JSON.stringify(next.map((l) => ({ inventoryId: l.inventoryId, qty: l.qty }))));
  };

  const addLine = () => {
    const inventoryId = Number(pickId);
    const qty = Math.max(1, Math.floor(Number(pickQty) || 0));
    if (!inventoryId || !qty) return;
    const existing = lines.find((l) => l.inventoryId === inventoryId);
    const next = existing
      ? lines.map((l) => (l.inventoryId === inventoryId ? { ...l, qty: l.qty + qty } : l))
      : [...lines, { inventoryId, qty }];
    publish(next);
    setPickId('');
    setPickQty('1');
  };

  const byId = new Map(items.map((i) => [Number(i.id), i]));

  return (
    <FormField label="Materials from inventory">
      <div className="space-y-2">
        {keepRaw && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5">
            Existing materials could not be read as a stock list. Add an item below to replace them, or leave this job unchanged to keep the original value.
          </p>
        )}
        {lines.length === 0 && !keepRaw && (
          <p className="text-xs text-slate-400">No materials selected.</p>
        )}
        {lines.map((line) => {
          const item = byId.get(line.inventoryId);
          const onHand = item ? Number(item.quantity) : null;
          const short = onHand != null && line.qty > onHand;
          return (
            <div key={line.inventoryId} className="flex items-center gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-800 truncate">{item?.name || `Item #${line.inventoryId}`}</div>
                <div className="text-[11px] text-slate-400">
                  {item?.sku ? `${item.sku} · ` : ''}
                  {onHand == null ? 'Not in current stock' : `${onHand} on hand`}
                  {short ? ' · more than on hand' : ''}
                </div>
              </div>
              <input
                className="input w-20 text-right"
                type="number"
                min={1}
                value={line.qty}
                onChange={(e) => {
                  const qty = Math.max(1, Math.floor(Number(e.target.value) || 1));
                  publish(lines.map((l) => (l.inventoryId === line.inventoryId ? { ...l, qty } : l)));
                }}
              />
              <button
                type="button"
                className="btn-secondary text-xs !px-2"
                onClick={() => publish(lines.filter((l) => l.inventoryId !== line.inventoryId))}
              >
                Remove
              </button>
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <select className="input min-w-[12rem] flex-1" value={pickId} onChange={(e) => setPickId(e.target.value)}>
            <option value="">Select stock item…</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} ({i.quantity} on hand)
              </option>
            ))}
          </select>
          <input
            className="input w-20"
            type="number"
            min={1}
            value={pickQty}
            onChange={(e) => setPickQty(e.target.value)}
            aria-label="Quantity"
          />
          <button type="button" className="btn-secondary text-sm" onClick={addLine} disabled={!pickId}>
            Add
          </button>
        </div>
        {items.length === 0 && (
          <p className="text-xs text-slate-500">
            No stock items yet. <Link to="/inventory" className="text-brand-700 hover:underline">Add inventory</Link> first.
          </p>
        )}
      </div>
    </FormField>
  );
}

function JobModal({ job, subs, onClose, onSaved }: any) {
  const [form, setForm] = useState({ ...job });
  const [busy, setBusy] = useState(false);
  const [materialsTouched, setMaterialsTouched] = useState(false);
  const set = (p: any) => setForm((f: any) => ({ ...f, ...p }));
  const save = async () => {
    setBusy(true);
    try {
      const payload = { ...form };
      // Leave an unreadable historical value alone until the picker replaces it.
      if (!materialsTouched) delete payload.materials_json;
      if (form.id) await api.put(`/job-orders/${form.id}`, payload);
      else await api.post('/job-orders', payload);
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={form.id ? `Edit ${form.number}` : 'New Job Order'} onClose={onClose} footer={<ModalFooter onCancel={onClose} onConfirm={save} busy={busy} />}>
      <div className="space-y-3">
        <FormField label="Link subscriber">
          <select
            className="input"
            value={form.pppoe_user_id || ''}
            onChange={(e) => {
              const id = Number(e.target.value) || null;
              const u = subs.find((s: any) => s.id === id);
              set({
                pppoe_user_id: id,
                customer_name: u?.customer_name || u?.username || form.customer_name,
                contact: u?.contact || form.contact,
                address: u?.address || form.address,
              });
            }}
          >
            <option value="">— Optional —</option>
            {subs.map((s: any) => (
              <option key={s.id} value={s.id}>{s.customer_name || s.username} ({s.account_number || s.username})</option>
            ))}
          </select>
        </FormField>
        <FormField label="Customer name">
          <input className="input" value={form.customer_name || ''} onChange={(e) => set({ customer_name: e.target.value })} />
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Type">
            <select className="input" value={form.type || 'repair'} onChange={(e) => set({ type: e.target.value })}>
              {TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </FormField>
          <FormField label="Status">
            <select className="input" value={form.status || 'open'} onChange={(e) => set({ status: e.target.value })}>
              {STATUSES.filter((s) => s.key).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Priority">
            <select className="input" value={form.priority || 'normal'} onChange={(e) => set({ priority: e.target.value })}>
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </select>
          </FormField>
          <FormField label="Assigned tech">
            <input className="input" value={form.assigned_to || ''} onChange={(e) => set({ assigned_to: e.target.value })} />
          </FormField>
        </div>
        <FormField label="Contact"><input className="input" value={form.contact || ''} onChange={(e) => set({ contact: e.target.value })} /></FormField>
        <FormField label="Address"><input className="input" value={form.address || ''} onChange={(e) => set({ address: e.target.value })} /></FormField>
        <FormField label="Description">
          <textarea className="input min-h-[80px]" value={form.description || ''} onChange={(e) => set({ description: e.target.value })} />
        </FormField>
        <FormField label="Notes">
          <textarea className="input min-h-[60px]" value={form.notes || ''} onChange={(e) => set({ notes: e.target.value })} />
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Due">
            <input className="input" type="datetime-local" value={form.due_at || ''} onChange={(e) => set({ due_at: e.target.value })} />
          </FormField>
          <FormField label="ONU serial">
            <input className="input" value={form.onu_serial || ''} onChange={(e) => set({ onu_serial: e.target.value })} />
          </FormField>
        </div>
        <FormField label="Photo / proof note">
          <input className="input" placeholder="What the photo shows, or a stored file name" value={form.photo_note || ''} onChange={(e) => set({ photo_note: e.target.value })} />
        </FormField>
        <MaterialsPicker
          raw={job.materials_json}
          onChange={(materials_json) => {
            setMaterialsTouched(true);
            set({ materials_json });
          }}
        />
        <p className="text-[11px] text-slate-400">
          Completing the job stores the ONU on the subscriber and deducts the listed stock once. Later quantity changes adjust inventory by the difference.
        </p>
      </div>
    </Modal>
  );
}
