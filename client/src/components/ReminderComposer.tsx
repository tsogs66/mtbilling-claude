import { useEffect, useRef, useState } from 'react';
import { Mail, MessageSquare, Send } from 'lucide-react';
import { FormField } from './ui';
import { fillReminder, type ReminderTemplate, type ReminderToken } from '../lib/reminders';

export type ReminderChannel = 'email' | 'sms' | 'both';

export function ReminderComposer({
  templates,
  tokens,
  moreTokens,
  channel,
  onChannel,
  showChannel = true,
  subject,
  onSubject,
  message,
  onMessage,
  subjectLabel = 'Subject (email)',
  forceSubject = false,
  fields,
  previewCaption,
  initialTemplateKey,
  allowManage = false,
  onCreate,
  onUpdate,
  onReset,
  onDelete,
}: {
  templates: ReminderTemplate[];
  tokens: ReminderToken[];
  moreTokens?: ReminderToken[];
  channel: ReminderChannel;
  onChannel: (channel: ReminderChannel) => void;
  showChannel?: boolean;
  subject: string;
  onSubject: (value: string) => void;
  message: string;
  onMessage: (value: string) => void;
  subjectLabel?: string;
  forceSubject?: boolean;
  fields: Record<string, string> | null;
  previewCaption: string;
  initialTemplateKey?: string;
  allowManage?: boolean;
  onCreate?: (label: string) => Promise<void>;
  onUpdate?: (template: ReminderTemplate) => Promise<void>;
  onReset?: (template: ReminderTemplate) => Promise<ReminderTemplate | void>;
  onDelete?: (template: ReminderTemplate) => Promise<void>;
}) {
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const focusRef = useRef<'message' | 'subject'>('message');
  const caretRef = useRef<number | null>(null);
  const seeded = useRef(false);
  const [activeId, setActiveId] = useState<number | ''>('');
  const [draftName, setDraftName] = useState('');
  const [note, setNote] = useState('');
  const [manageBusy, setManageBusy] = useState(false);

  useEffect(() => {
    if (seeded.current || !initialTemplateKey || !templates.length) return;
    seeded.current = true;
    if (message.trim()) {
      const match = templates.find((t) => t.message === message);
      if (match) setActiveId(match.id);
      return;
    }
    const t = templates.find((x) => x.key === initialTemplateKey);
    if (!t) return;
    onSubject(t.subject);
    onMessage(t.message);
    setActiveId(t.id);
    // Callbacks are setState from the parent. Re-running when they change would
    // clobber a message the operator already edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates, initialTemplateKey]);

  useEffect(() => {
    if (caretRef.current == null) return;
    const el = focusRef.current === 'subject' ? subjectRef.current : messageRef.current;
    const pos = caretRef.current;
    caretRef.current = null;
    if (!el) return;
    el.focus();
    el.setSelectionRange(pos, pos);
  }, [message, subject]);

  const insertToken = (token: string) => {
    const which = focusRef.current;
    const el = which === 'subject' ? subjectRef.current : messageRef.current;
    const current = which === 'subject' ? subject : message;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + token + current.slice(end);
    caretRef.current = start + token.length;
    if (which === 'subject') onSubject(next);
    else onMessage(next);
  };

  const applyTemplate = (id: string) => {
    if (!id) {
      setActiveId('');
      return;
    }
    const t = templates.find((x) => x.id === Number(id));
    if (!t) return;
    setActiveId(t.id);
    onSubject(t.subject);
    onMessage(t.message);
    setNote('');
  };

  const active = templates.find((t) => t.id === activeId) || null;
  const previewBody = fillReminder(message, fields);
  const previewSubject = fillReminder(subject, fields);
  const showSubject = forceSubject || channel !== 'sms';

  const run = async (work: () => Promise<void>, ok: string) => {
    setManageBusy(true);
    setNote('');
    try {
      await work();
      setNote(ok);
    } catch (e: any) {
      setNote(e?.response?.data?.error || e?.message || 'Could not update templates');
    } finally {
      setManageBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {showChannel && (
        <FormField label="Channel" hint="Uses each subscriber's saved email and/or SMS number.">
          <div className="flex flex-wrap gap-2">
            {([
              ['email', 'Email', Mail],
              ['sms', 'SMS', MessageSquare],
              ['both', 'Both', Send],
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => onChannel(key)}
                className={`flex items-center gap-2 px-3 py-2 sm:py-1.5 rounded-lg text-sm border min-h-[40px] ${channel === key ? 'bg-brand-500 text-white border-brand-500' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
        </FormField>
      )}

      <FormField label="Message template">
        <select className="input" value={activeId} onChange={(e) => applyTemplate(e.target.value)}>
          <option value="">Custom message</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}{t.customized ? ' (edited)' : ''}
            </option>
          ))}
        </select>
      </FormField>

      <div>
        <div className="text-sm font-medium text-slate-700 mb-1.5">Insert details</div>
        <div className="flex flex-wrap gap-1.5">
          {tokens.map((t) => (
            <button
              key={t.token}
              type="button"
              className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:border-brand-500 hover:text-brand-700"
              onClick={() => insertToken(t.token)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {!!moreTokens?.length && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] uppercase tracking-wide text-slate-400">More</span>
            {moreTokens.map((t) => (
              <button
                key={t.token}
                type="button"
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-500 hover:border-brand-500 hover:text-brand-700"
                onClick={() => insertToken(t.token)}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
        <p className="text-xs text-slate-400 mt-1.5">
          Chips insert at the cursor. Older templates also accept {'{name}'}, {'{account}'}, {'{due}'}, {'{amount}'}, and {'{portal_url}'}.
        </p>
      </div>

      {showSubject && (
        <FormField label={subjectLabel}>
          <input
            ref={subjectRef}
            className="input"
            value={subject}
            onChange={(e) => onSubject(e.target.value)}
            onFocus={() => { focusRef.current = 'subject'; }}
          />
        </FormField>
      )}

      <FormField label="Message">
        <textarea
          ref={messageRef}
          className="input min-h-[140px]"
          value={message}
          onChange={(e) => onMessage(e.target.value)}
          onFocus={() => { focusRef.current = 'message'; }}
          placeholder="Choose a template or write a reminder…"
        />
      </FormField>

      <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Preview</div>
        <p className="text-xs text-slate-500">{previewCaption} Each recipient gets their own name, account, balance, and due date.</p>
        {(channel === 'email' || channel === 'both' || forceSubject) && (
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden shadow-sm">
            <div className="px-3 py-2 bg-slate-800 text-white text-xs flex items-center gap-2">
              <Mail size={14} /> {channel === 'sms' && forceSubject ? 'Notice' : 'Email preview'}
            </div>
            <div className="px-4 py-3 space-y-2 text-sm">
              {showSubject && (
                <div>
                  <span className="text-xs text-slate-400">Subject</span>
                  <div className="font-medium text-slate-800">{previewSubject || '(no subject)'}</div>
                </div>
              )}
              <div className="border-t border-slate-100 pt-2 whitespace-pre-wrap text-slate-700 leading-relaxed">
                {previewBody || <span className="text-slate-400 italic">Message body…</span>}
              </div>
            </div>
          </div>
        )}
        {(channel === 'sms' || channel === 'both') && (
          <div className="max-w-sm rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3 shadow-sm">
            <div className="text-xs text-emerald-700 font-semibold mb-2 flex items-center gap-1.5">
              <MessageSquare size={14} /> SMS preview
            </div>
            <div className="rounded-2xl rounded-bl-md bg-white border border-emerald-100 px-3 py-2 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
              {previewBody || <span className="text-slate-400 italic">SMS text…</span>}
            </div>
            <div className="text-[11px] text-slate-400 mt-2 text-right">~{previewBody.length} chars</div>
          </div>
        )}
      </div>

      {allowManage && (
        <div className="rounded-lg border border-dashed border-slate-200 p-3 space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Template library</div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              className="input flex-1"
              placeholder="Name for a new template"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <button
              type="button"
              className="btn-secondary"
              disabled={manageBusy || !draftName.trim() || !message.trim() || !onCreate}
              onClick={() => run(async () => {
                await onCreate!(draftName.trim());
                setDraftName('');
              }, 'Template saved.')}
            >
              Save as new
            </button>
          </div>
          {active && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={manageBusy || !onUpdate}
                onClick={() => run(() => onUpdate!(active), `Updated “${active.label}”.`)}
              >
                Update “{active.label}”
              </button>
              {active.builtin ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={manageBusy || !onReset}
                  onClick={() => run(async () => {
                    const fresh = await onReset!(active);
                    if (fresh) {
                      onSubject(fresh.subject);
                      onMessage(fresh.message);
                    }
                  }, 'Restored the built-in wording.')}
                >
                  Reset to built-in
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={manageBusy || !onDelete}
                  onClick={() => run(async () => {
                    await onDelete!(active);
                    setActiveId('');
                  }, 'Template deleted.')}
                >
                  Delete template
                </button>
              )}
            </div>
          )}
          {note && <p className="text-xs text-slate-500">{note}</p>}
        </div>
      )}
    </div>
  );
}
