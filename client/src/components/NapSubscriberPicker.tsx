import { useEffect, useMemo, useRef, useState } from 'react';
import type { AudienceNap, AudienceSubscriber } from '../lib/reminders';

export function NapSubscriberPicker({
  naps,
  subscribers,
  selectedNapIds,
  onNapIds,
  selectedIds,
  onSelectedIds,
  napMode = 'filter',
  loading = false,
}: {
  naps: AudienceNap[];
  subscribers: AudienceSubscriber[];
  selectedNapIds: number[];
  onNapIds: (ids: number[]) => void;
  selectedIds: number[];
  onSelectedIds: (ids: number[]) => void;
  /** `required` hides subscribers until at least one NAP box is ticked. */
  napMode?: 'filter' | 'required';
  loading?: boolean;
}) {
  const [q, setQ] = useState('');
  const allRef = useRef<HTMLInputElement>(null);
  const napRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const napSet = new Set(selectedNapIds);
    const query = q.trim().toLowerCase();
    return subscribers.filter((s) => {
      if (napMode === 'required' && selectedNapIds.length === 0) return false;
      if (napMode === 'filter' && selectedNapIds.length > 0 && (s.napId == null || !napSet.has(s.napId))) return false;
      if (napMode === 'required' && (s.napId == null || !napSet.has(s.napId))) return false;
      if (!query) return true;
      const hay = `${s.customer} ${s.username} ${s.account} ${s.email || ''} ${s.contact || ''} ${s.napName || ''}`.toLowerCase();
      return hay.includes(query);
    });
  }, [subscribers, selectedNapIds, napMode, q]);

  const selectedInView = filtered.filter((s) => selectedIds.includes(s.id)).length;
  const napsOn = naps.filter((n) => selectedNapIds.includes(n.id)).length;

  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = selectedInView > 0 && selectedInView < filtered.length;
  }, [selectedInView, filtered.length]);

  useEffect(() => {
    if (napRef.current) napRef.current.indeterminate = napsOn > 0 && napsOn < naps.length;
  }, [napsOn, naps.length]);

  const toggleNap = (id: number) => {
    onNapIds(selectedNapIds.includes(id) ? selectedNapIds.filter((x) => x !== id) : [...selectedNapIds, id]);
  };

  const toggleAllNaps = () => {
    const allOn = naps.length > 0 && naps.every((n) => selectedNapIds.includes(n.id));
    onNapIds(allOn ? [] : naps.map((n) => n.id));
  };

  const toggleSubscriber = (id: number) => {
    onSelectedIds(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  const toggleAllSubscribers = () => {
    const ids = filtered.map((s) => s.id);
    const allOn = ids.length > 0 && ids.every((id) => selectedIds.includes(id));
    if (allOn) {
      const drop = new Set(ids);
      onSelectedIds(selectedIds.filter((id) => !drop.has(id)));
    } else {
      onSelectedIds([...new Set([...selectedIds, ...ids])]);
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <div className="flex items-center justify-between mb-2 gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">NAP boxes</span>
          <span className="text-xs text-slate-400">{napsOn} selected</span>
        </div>
        <label className="flex items-center gap-2 px-3 py-2 text-sm border border-slate-200 rounded-t-xl bg-slate-50">
          <input
            ref={napRef}
            type="checkbox"
            checked={naps.length > 0 && napsOn === naps.length}
            onChange={toggleAllNaps}
            disabled={naps.length === 0}
            aria-label="Select all NAP boxes"
          />
          <span className="font-medium text-slate-700">Select all NAP boxes</span>
        </label>
        <div className="max-h-40 overflow-y-auto border border-t-0 border-slate-200 rounded-b-xl divide-y divide-slate-100">
          {naps.map((n) => {
            const on = selectedNapIds.includes(n.id);
            return (
              <label key={n.id} className={`flex items-center gap-2 px-3 py-2 text-sm cursor-pointer ${on ? 'bg-orange-50' : 'hover:bg-slate-50'}`}>
                <input type="checkbox" checked={on} onChange={() => toggleNap(n.id)} aria-label={`Select ${n.name}`} />
                <span className="min-w-0 flex-1 truncate font-medium text-slate-800">
                  {n.name}
                  {n.code ? <span className="text-slate-400 font-normal"> · {n.code}</span> : null}
                </span>
                <span className="text-[11px] text-slate-400 tabular-nums shrink-0">{n.subscriberCount ?? 0}</span>
              </label>
            );
          })}
          {!naps.length && (
            <div className="px-3 py-4 text-sm text-slate-400 text-center">{loading ? 'Loading NAP boxes…' : 'No NAP boxes found.'}</div>
          )}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2 gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Subscribers</span>
          <span className="text-xs text-slate-500">{selectedIds.length} selected</span>
        </div>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, account, NAP…"
          className="input mb-2"
        />
        <label className="flex items-center gap-2 px-3 py-2 text-sm border border-slate-200 rounded-t-xl bg-slate-50">
          <input
            ref={allRef}
            type="checkbox"
            checked={filtered.length > 0 && selectedInView === filtered.length}
            onChange={toggleAllSubscribers}
            disabled={filtered.length === 0}
            aria-label="Select all subscribers in this list"
          />
          <span className="font-medium text-slate-700">Select all{filtered.length ? ` (${filtered.length})` : ''}</span>
        </label>
        <div className="max-h-52 overflow-y-auto border border-t-0 border-slate-200 rounded-b-xl divide-y divide-slate-100">
          {filtered.map((s) => (
            <label key={s.id} className="flex items-start sm:items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                className="mt-1 sm:mt-0 shrink-0"
                checked={selectedIds.includes(s.id)}
                onChange={() => toggleSubscriber(s.id)}
                aria-label={`Select ${s.customer}`}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-slate-800 truncate">{s.customer || s.username}</span>
                <span className="block text-[11px] text-slate-400 truncate">
                  {s.account}
                  {s.napName ? ` · ${s.napName}` : ' · No NAP'}
                </span>
              </span>
              <span className="text-slate-400 text-xs shrink-0 max-w-[40%] truncate text-right">{s.email || s.contact || 'no contact'}</span>
            </label>
          ))}
          {filtered.length === 0 && (
            <div className="px-3 py-4 text-sm text-slate-400 text-center">
              {napMode === 'required' && selectedNapIds.length === 0
                ? 'Select a NAP box to list its subscribers.'
                : 'No subscribers match.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
