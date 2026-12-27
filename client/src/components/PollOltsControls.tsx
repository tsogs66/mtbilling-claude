import { useEffect, useState } from 'react';
import { Loader2, Radio } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { formatOpticalAge } from './OpticalRxBadge';

function pollErrorMessage(e: unknown): string {
  const err = e as {
    response?: { status?: number; data?: { error?: string; message?: string; retryAfterSec?: number } };
  };
  const body = err?.response?.data;
  if (err?.response?.status === 429) {
    const wait = Number(body?.retryAfterSec);
    if (Number.isFinite(wait) && wait > 0) {
      return body?.error || `OLT poll is cooling down. Retry in ${Math.ceil(wait)}s.`;
    }
    return body?.error || body?.message || 'OLT poll is cooling down. Try again shortly.';
  }
  if (err?.response?.status === 403) {
    return body?.message || body?.error || 'Your role does not have permission to poll OLTs.';
  }
  return body?.error || body?.message || 'Could not poll OLTs.';
}

export function OpticalCacheAge({
  updatedAt,
  className = '',
}: {
  updatedAt: string | null | undefined;
  className?: string;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30000);
    return () => window.clearInterval(id);
  }, []);
  const age = formatOpticalAge(updatedAt);
  return (
    <span className={`text-[11px] text-slate-500 whitespace-nowrap ${className}`} title={updatedAt || undefined}>
      Optical cache: {age || 'none yet'}
    </span>
  );
}

export default function PollOltsControls({
  cacheUpdatedAt,
  onPolled,
  onMessage,
  className = '',
}: {
  cacheUpdatedAt: string | null | undefined;
  onPolled: () => void | Promise<unknown>;
  onMessage: (message: string) => void;
  className?: string;
}) {
  const { canAccess, canWrite } = useAuth();
  const canPoll = canWrite && (canAccess('network') || canAccess('tech-tools'));
  const [busy, setBusy] = useState(false);

  const poll = async () => {
    if (!canPoll || busy) return;
    setBusy(true);
    try {
      const r = await api.post('/olts/poll-all', {}, { timeout: 120000 });
      const olts = Array.isArray(r.data?.olts) ? r.data.olts : [];
      const failed = olts.filter((o: { ok?: boolean }) => !o.ok).length;
      if (!olts.length) {
        onMessage('No CGI-configured OLTs to poll.');
      } else if (failed) {
        onMessage(`Polled ${olts.length} OLT(s); ${failed} failed.`);
      } else {
        onMessage(`Optical cache refreshed from ${olts.length} OLT(s).`);
      }
      await onPolled();
    } catch (e: unknown) {
      onMessage(pollErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`flex items-center gap-2 min-w-0 ${className}`}>
      <OpticalCacheAge updatedAt={cacheUpdatedAt} />
      {canPoll ? (
        <button
          type="button"
          className="btn-secondary text-xs py-1.5 shrink-0 inline-flex items-center gap-1.5"
          data-allow-write
          onClick={() => void poll()}
          disabled={busy}
          title="Poll every configured OLT and refresh cached optical RX"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Radio size={14} />}
          <span className="hidden sm:inline">{busy ? 'Polling…' : 'Poll OLTs'}</span>
          <span className="sm:hidden">{busy ? 'Polling…' : 'Poll'}</span>
        </button>
      ) : null}
    </div>
  );
}
