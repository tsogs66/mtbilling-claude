import { EventEmitter } from 'events';
import type { Response } from 'express';

export type PortalLiveEvent = {
  type:
    | 'plan_change'
    | 'ticket'
    | 'outage_report'
    | 'ping'
    | 'payment_link_created'
    | 'payment_submitted'
    | 'payment_paymongo_merchant'
    | 'outage_notice'
    | 'portal_activity'
    | 'addon_request'
    | 'reconnect_request'
    | 'extension_request'
    | 'contact_updated'
    | 'referral'
    | 'payment';
  action?: 'created' | 'accepted' | 'rejected' | 'updated' | 'cancelled';
  /** PPPoE user id — portal clients filter to themselves; staff see all. */
  pppoeUserId?: number | null;
  requestId?: number | null;
  entityType?: string | null;
  entityId?: number | null;
  title?: string | null;
  body?: string | null;
  status?: string | null;
  at?: string;
  payload?: Record<string, unknown>;
};

type SseClient = {
  res: Response;
  pppoeUserId?: number;
  token?: string;
  cleanup: () => void;
};

const hub = new EventEmitter();
hub.setMaxListeners(200);
const sseClients = new Set<SseClient>();

export function publishPortalEvent(event: PortalLiveEvent) {
  const msg: PortalLiveEvent = {
    ...event,
    at: event.at || new Date().toISOString(),
  };
  hub.emit('portal', msg);
}

export function subscribePortalEvents(
  listener: (event: PortalLiveEvent) => void,
  filter?: { pppoeUserId?: number }
) {
  const wrapped = (event: PortalLiveEvent) => {
    if (filter?.pppoeUserId != null) {
      // Subscriber streams must never receive staff-only events (no subscriber id),
      // including merchant cash-remittance notifications.
      if (event.pppoeUserId == null || Number(event.pppoeUserId) !== Number(filter.pppoeUserId)) {
        return;
      }
    }
    listener(event);
  };
  hub.on('portal', wrapped);
  return () => hub.off('portal', wrapped);
}

/** Drop open subscriber SSE sockets after logout, password reset, disable, or expiry. */
export function closePortalSse(opts: { token?: string; pppoeUserId?: number; exceptToken?: string }) {
  for (const client of [...sseClients]) {
    if (opts.exceptToken && client.token && client.token === opts.exceptToken) continue;
    const tokenMatch = opts.token && client.token && client.token === opts.token;
    const userMatch =
      opts.pppoeUserId != null &&
      client.pppoeUserId != null &&
      Number(client.pppoeUserId) === Number(opts.pppoeUserId);
    if (!tokenMatch && !userMatch) continue;
    try {
      client.res.write(`event: session_expired\ndata: ${JSON.stringify({ error: 'Session expired' })}\n\n`);
    } catch {
      /* already closed */
    }
    try {
      client.res.end();
    } catch {
      /* ignore */
    }
    client.cleanup();
  }
}

/** Open an SSE response and forward portal events until the client disconnects. */
export function pipePortalSse(
  res: Response,
  filter?: { pppoeUserId?: number; token?: string; isActive?: () => boolean }
) {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  try {
    (res as any).socket?.setTimeout?.(0);
    (res as any).socket?.setNoDelay?.(true);
  } catch {
    /* ignore */
  }
  if (typeof (res as any).flushHeaders === 'function') (res as any).flushHeaders();

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  send('hello', { ok: true, t: Date.now() });

  const onEvent = (event: PortalLiveEvent) => {
    send(event.type, event);
  };
  const unsub = subscribePortalEvents(onEvent, filter);
  const heartbeat = setInterval(() => {
    try {
      if (filter?.isActive && !filter.isActive()) {
        send('session_expired', { error: 'Session expired' });
        cleanup();
        try {
          res.end();
        } catch {
          /* ignore */
        }
        return;
      }
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      /* closed */
    }
  }, 20_000);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    unsub();
    sseClients.delete(client);
  };

  const client: SseClient = {
    res,
    pppoeUserId: filter?.pppoeUserId,
    token: filter?.token,
    cleanup,
  };
  sseClients.add(client);

  res.on('close', cleanup);
  reqSafeOn(res, cleanup);
}

function reqSafeOn(res: Response, cleanup: () => void) {
  const req = (res as any).req;
  if (req && typeof req.on === 'function') {
    req.on('close', cleanup);
    req.on('aborted', cleanup);
  }
}
