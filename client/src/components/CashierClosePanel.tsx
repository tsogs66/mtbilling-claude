import { useEffect, useState } from 'react';
import { Card, Flash, FormField } from './ui';
import { api, peso } from '../api';
import { apiError } from '../pages/OperationsDesk';

/** Drawer close that used to live on the operations desk. Sits with deposits and settlement. */
export default function CashierClosePanel() {
  const [data, setData] = useState<any>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    api
      .get('/isp/cashier-close')
      .then((r) => setData(r.data))
      .catch((e) => setErr(apiError(e, "Could not load today's tickets.")));
  useEffect(() => {
    void load();
  }, []);
  const total = (data?.payments || []).reduce((sum: number, p: any) => sum + (Number(p.amount) || 0), 0);
  const close = async () => {
    if (!window.confirm('Close your drawer for today? This snapshots your totals.')) return;
    setBusy(true);
    setErr('');
    try {
      await api.post('/isp/cashier-close', { note });
      setNote('');
      await load();
    } catch (e: unknown) {
      setErr(apiError(e, 'Drawer close failed.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4 space-y-3">
      <h2 className="font-semibold">Today&apos;s tickets</h2>
      <p className="text-xs text-slate-500">
        Snapshot the drawer for this business day. Merchant deposits and the settlement report are the tabs beside this one.
      </p>
      <Flash message={err} type="error" onDismiss={() => setErr('')} />
      {(data?.payments || []).length === 0 && <p className="text-sm text-slate-500">No tickets yet today.</p>}
      <ul className="text-sm">
        {(data?.payments || []).map((p: any) => (
          <li key={p.id} className="flex justify-between py-1">
            <span>
              {p.or_number} · {p.customer_name} · {p.method} · {p.cashier_username}
            </span>
            <span>{peso(p.amount)}</span>
          </li>
        ))}
      </ul>
      {(data?.payments || []).length > 0 && (
        <p className="text-sm font-medium flex justify-between border-t pt-2">
          <span>Total</span>
          <span>{peso(total)}</span>
        </p>
      )}
      <FormField label="Close note">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </FormField>
      <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => void close()}>
        {busy ? 'Closing…' : 'Close my drawer'}
      </button>
      <h3 className="text-sm font-medium pt-2">Recent closes</h3>
      <ul className="text-xs text-slate-600">
        {(data?.closes || []).map((c: any) => (
          <li key={c.id}>
            {c.business_date} {c.cashier_username}: cash {peso(c.cash_total)} · e-wallet {peso(c.gcash_total)} · other{' '}
            {peso(c.other_total)}
          </li>
        ))}
      </ul>
    </Card>
  );
}
