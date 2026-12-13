import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

export interface ReminderToken {
  token: string;
  label: string;
}

export interface ReminderTemplate {
  id: number;
  key: string;
  label: string;
  subject: string;
  message: string;
  builtin: boolean;
  customized: boolean;
  sortOrder: number;
}

export interface AudienceNap {
  id: number;
  name: string;
  code?: string | null;
  subscriberCount?: number;
}

export interface AudienceSubscriber {
  id: number;
  username: string;
  customer: string;
  account: string;
  email?: string | null;
  contact?: string | null;
  due?: string | null;
  price?: number | null;
  plan?: string | null;
  napId?: number | null;
  napName?: string | null;
}

export const FALLBACK_TOKENS: ReminderToken[] = [
  { token: '{subscriber_name}', label: 'Subscriber Name' },
  { token: '{account_no}', label: 'Account No.' },
  { token: '{due_date}', label: 'Due Date' },
  { token: '{account_balance}', label: 'Amount Due' },
  { token: '{portal_address}', label: 'Portal Address' },
  { token: '{isp_name}', label: 'ISP Name' },
];

export const FALLBACK_MORE_TOKENS: ReminderToken[] = [
  { token: '{plan}', label: 'Plan' },
  { token: '{amount}', label: 'Monthly Rate' },
  { token: '{username}', label: 'Username' },
  { token: '{password}', label: 'Portal Password' },
];

export function fillReminder(text: string, fields: Record<string, string> | null | undefined): string {
  if (!text) return '';
  if (!fields) return text;
  return text.replace(/\{([a-z0-9_]+)\}/gi, (full, raw) => {
    const key = String(raw).toLowerCase();
    return Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : full;
  });
}

export function useReminderCatalog() {
  const [templates, setTemplates] = useState<ReminderTemplate[]>([]);
  const [tokens, setTokens] = useState<ReminderToken[]>(FALLBACK_TOKENS);
  const [moreTokens, setMoreTokens] = useState<ReminderToken[]>(FALLBACK_MORE_TOKENS);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const r = await api.get('/notifications/templates');
    setTemplates(Array.isArray(r.data?.templates) ? r.data.templates : []);
    if (Array.isArray(r.data?.tokens) && r.data.tokens.length) setTokens(r.data.tokens);
    if (Array.isArray(r.data?.moreTokens)) setMoreTokens(r.data.moreTokens);
  }, []);

  useEffect(() => {
    reload()
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [reload]);

  const save = async (body: { label: string; subject: string; message: string }) => {
    const r = await api.post('/notifications/templates', body);
    await reload();
    return r.data as ReminderTemplate;
  };
  const update = async (id: number, body: { label?: string; subject: string; message: string }) => {
    const r = await api.put(`/notifications/templates/${id}`, body);
    await reload();
    return r.data as ReminderTemplate;
  };
  const remove = async (id: number) => {
    await api.delete(`/notifications/templates/${id}`);
    await reload();
  };
  const reset = async (id: number) => {
    const r = await api.post(`/notifications/templates/${id}/reset`);
    await reload();
    return r.data as ReminderTemplate;
  };

  return { templates, tokens, moreTokens, loading, reload, save, update, remove, reset };
}

export function useMergeFields(clientId: number | null, enabled = true) {
  const [fields, setFields] = useState<Record<string, string> | null>(null);
  const [caption, setCaption] = useState('Loading preview…');

  useEffect(() => {
    if (!enabled) {
      setFields(null);
      setCaption('Select a subscriber to preview their name, account, and balance.');
      return;
    }
    let cancel = false;
    setCaption('Loading preview…');
    api
      .get('/notifications/merge-fields', { params: clientId ? { clientId } : {} })
      .then((r) => {
        if (cancel) return;
        const sub = r.data?.subscriber;
        const using = r.data?.using;
        setFields(r.data?.fields || {});
        if (!sub) setCaption('Sample preview. Each recipient is filled with their own details when you send.');
        else if (using === 'first') {
          setCaption(`Preview for ${sub.name}${sub.account ? ` · Account ${sub.account}` : ''} (first subscriber).`);
        } else {
          setCaption(`Preview for ${sub.name}${sub.account ? ` · Account ${sub.account}` : ''}.`);
        }
      })
      .catch(() => {
        if (cancel) return;
        setFields(null);
        setCaption('Preview unavailable.');
      });
    return () => {
      cancel = true;
    };
  }, [clientId, enabled]);

  return { fields, caption };
}

export function useNotifyAudience() {
  const [naps, setNaps] = useState<AudienceNap[]>([]);
  const [subscribers, setSubscribers] = useState<AudienceSubscriber[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const r = await api.get('/notifications/audience');
    setNaps(Array.isArray(r.data?.naps) ? r.data.naps : []);
    setSubscribers(Array.isArray(r.data?.subscribers) ? r.data.subscribers : []);
  }, []);

  useEffect(() => {
    reload()
      .catch(() => {
        setNaps([]);
        setSubscribers([]);
      })
      .finally(() => setLoading(false));
  }, [reload]);

  return { naps, subscribers, loading, reload };
}
