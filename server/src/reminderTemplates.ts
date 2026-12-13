/**
 * Built-in ISP reminder / outage templates shared by Command Center,
 * Notifications, and Outage Monitor. Rows are upserted on every boot so an
 * existing database picks up new templates without a wipe. Operator edits set
 * `customized` and are left alone on later boots.
 */
import { db } from './db.js';

export interface ReminderToken {
  token: string;
  label: string;
}

export const REMINDER_TOKENS: ReminderToken[] = [
  { token: '{subscriber_name}', label: 'Subscriber Name' },
  { token: '{account_no}', label: 'Account No.' },
  { token: '{due_date}', label: 'Due Date' },
  { token: '{account_balance}', label: 'Amount Due' },
  { token: '{portal_address}', label: 'Portal Address' },
  { token: '{isp_name}', label: 'ISP Name' },
];

export const EXTRA_REMINDER_TOKENS: ReminderToken[] = [
  { token: '{plan}', label: 'Plan' },
  { token: '{amount}', label: 'Monthly Rate' },
  { token: '{username}', label: 'Username' },
  { token: '{password}', label: 'Portal Password' },
];

export interface BuiltinTemplate {
  key: string;
  label: string;
  subject: string;
  message: string;
}

export const BUILTIN_REMINDER_TEMPLATES: BuiltinTemplate[] = [
  {
    key: 'pay_reconnect',
    label: 'Pay & Reconnect',
    subject: 'Pay & Reconnect',
    message:
      'Good Day!\nSubscriber: {subscriber_name}\nAccount no.: {account_no}\nPay your balance of {account_balance} to enjoy fast and seamless internet service. Internet reconnection is free of charge, pay and reconnect now. {portal_address}',
  },
  {
    key: 'payment_reminder',
    label: 'Payment Reminder',
    subject: 'Payment Reminder',
    message:
      'Good Day!\nSubscriber: {subscriber_name}\nAccount no.: {account_no}\nPay your balance of {account_balance} before {due_date} to enjoy uninterrupted internet service. Request extension of payment or Pay now? {portal_address}',
  },
  {
    key: 'service_degradation',
    label: 'Service Degradation',
    subject: 'Service Degradation',
    message:
      '{isp_name} Alert: Our service providers are experiencing internet outage, expect slow to no internet connection as of the moment. Rest assured that we are monitoring closely to provide you the expected internet connection.\n\nOpen your portal for payments or complaints. {portal_address}',
  },
  {
    key: 'outage',
    label: 'Internet Outage',
    subject: 'Internet Outage Notice',
    message:
      '{isp_name} Alert: We are aware of an internet outage affecting customers in your area. Our team is working to restore service. Do not restart your modem at this time.\n\nWe will post our next update within 24hrs. Thank you for your patience!\n\nOpen your portal for payments or complaints. {portal_address}',
  },
  {
    key: 'service_restored',
    label: 'Service Restored',
    subject: 'Service Restored',
    message:
      'Good news {subscriber_name}! The internet outage affecting your area has been resolved, and normal service has resumed.\nIf you are still experiencing connectivity issues, please try rebooting your modem/router by unplugging it for 30 seconds. If the issue persists, reach out to our support team at {portal_address}.\nThank you for your patience while we worked to fix this!',
  },
  {
    key: 'maintenance',
    label: 'Scheduled Maintenance',
    subject: 'Scheduled Network Maintenance',
    message:
      'Dear {subscriber_name}, {isp_name} will perform scheduled network maintenance in your area. A brief interruption may occur while we work. We apologize for the inconvenience and thank you for your patience.\n\nOpen your portal for updates: {portal_address}',
  },
  {
    key: 'disconnection_warning',
    label: 'Disconnection Warning',
    subject: 'Disconnection Warning',
    message:
      'Good Day!\nSubscriber: {subscriber_name}\nAccount no.: {account_no}\nYour balance of {account_balance} is past the due date ({due_date}). The connection may be disconnected if it stays unpaid. Pay now to keep your service: {portal_address}',
  },
  {
    key: 'payment_received',
    label: 'Payment Received',
    subject: 'Payment Received — Thank You',
    message:
      'Thank you, {subscriber_name}! We received your payment for account {account_no}. Your service is active through {due_date}. View your receipt in the portal: {portal_address}\n— {isp_name}',
  },
  {
    key: 'payment_confirmation',
    label: 'Payment Confirmation',
    subject: 'Payment Confirmation',
    message:
      'Hi {name}, we have received your payment of {amount} for your {plan} plan (Account #{account}). Your service is active until {due}. Thank you for your payment!',
  },
  {
    key: 'repair',
    label: 'Repair in Progress',
    subject: 'Network Repair in Progress',
    message:
      'Dear subscriber, our technical team is currently repairing a network issue affecting your area. We are working to restore normal service as quickly as possible and will keep you updated. Thank you for your understanding.',
  },
  {
    key: 'commissioning',
    label: 'Commissioning / Activation',
    subject: 'Service Commissioning',
    message:
      'Hello! Your connection is scheduled for commissioning and activation. Kindly ensure your equipment is powered on and accessible. Please contact our support team if you need any assistance.',
  },
  {
    key: 'successful_installation',
    label: 'Successful Installation',
    subject: 'Installation Complete',
    message:
      'Hi {name}, your internet installation is complete! Account #{account} ({plan}) is ready. Welcome aboard — enjoy your connection. For billing and support, open your subscriber portal: {portal_url}',
  },
  {
    key: 'portal_activation',
    label: 'Portal Account Activation',
    subject: 'Subscriber Portal Access',
    message:
      'Hi {name}, your subscriber portal is now active. Account number: {account}. Default password: {password} (your registered mobile number). Sign in here: {portal_url}. Please change your password after the first login.',
  },
];

export function builtinReminder(key: string): BuiltinTemplate | undefined {
  return BUILTIN_REMINDER_TEMPLATES.find((t) => t.key === key);
}

export interface ReminderTemplateRow {
  id: number;
  key: string;
  label: string;
  subject: string;
  message: string;
  builtin: boolean;
  customized: boolean;
  sortOrder: number;
}

function ensureTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminder_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      builtin INTEGER NOT NULL DEFAULT 0,
      customized INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

function mapRow(r: any): ReminderTemplateRow {
  return {
    id: Number(r.id),
    key: String(r.key),
    label: String(r.label || ''),
    subject: String(r.subject || ''),
    message: String(r.message || ''),
    builtin: Number(r.builtin) === 1,
    customized: Number(r.customized) === 1,
    sortOrder: Number(r.sort_order) || 0,
  };
}

/** Insert missing built-ins and refresh ones the operator has not edited. */
export function ensureReminderTemplates() {
  ensureTable();
  const existing = db.prepare('SELECT key, customized FROM reminder_templates').all() as {
    key: string;
    customized: number;
  }[];
  const byKey = new Map(existing.map((r) => [r.key, Number(r.customized) === 1]));
  const insert = db.prepare(
    `INSERT INTO reminder_templates (key, label, subject, message, builtin, customized, sort_order)
     VALUES (@key, @label, @subject, @message, 1, 0, @sort_order)`
  );
  const refresh = db.prepare(
    `UPDATE reminder_templates
        SET label = @label, subject = @subject, message = @message, builtin = 1, sort_order = @sort_order,
            updated_at = CURRENT_TIMESTAMP
      WHERE key = @key AND customized = 0`
  );
  const tx = db.transaction(() => {
    BUILTIN_REMINDER_TEMPLATES.forEach((t, i) => {
      const row = { ...t, sort_order: i + 1 };
      if (!byKey.has(t.key)) insert.run(row);
      else if (!byKey.get(t.key)) refresh.run(row);
    });
  });
  tx();
}

export function listReminderTemplates(): ReminderTemplateRow[] {
  ensureReminderTemplates();
  return (
    db.prepare('SELECT * FROM reminder_templates ORDER BY sort_order, id').all() as any[]
  ).map(mapRow);
}

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function slugKey(label: string): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'template';
  let key = `custom_${base}`;
  let n = 2;
  const taken = db.prepare('SELECT 1 FROM reminder_templates WHERE key = ?');
  while (taken.get(key)) {
    key = `custom_${base}_${n++}`;
  }
  return key;
}

export function createReminderTemplate(input: { label?: unknown; subject?: unknown; message?: unknown }): ReminderTemplateRow {
  ensureReminderTemplates();
  const label = cleanText(input.label, 80);
  const subject = cleanText(input.subject, 180);
  const message = cleanText(input.message, 4000);
  if (!label) throw Object.assign(new Error('Template name is required'), { status: 400 });
  if (!message) throw Object.assign(new Error('Message is required'), { status: 400 });
  const key = slugKey(label);
  const info = db
    .prepare(
      `INSERT INTO reminder_templates (key, label, subject, message, builtin, customized, sort_order)
       VALUES (?, ?, ?, ?, 0, 1, 1000)`
    )
    .run(key, label, subject, message);
  const row = db.prepare('SELECT * FROM reminder_templates WHERE id = ?').get(Number(info.lastInsertRowid));
  return mapRow(row);
}

export function updateReminderTemplate(
  id: number,
  input: { label?: unknown; subject?: unknown; message?: unknown }
): ReminderTemplateRow {
  ensureReminderTemplates();
  const cur = db.prepare('SELECT * FROM reminder_templates WHERE id = ?').get(id) as any;
  if (!cur) throw Object.assign(new Error('Template not found'), { status: 404 });
  const label = input.label != null ? cleanText(input.label, 80) : String(cur.label || '');
  const subject = input.subject != null ? cleanText(input.subject, 180) : String(cur.subject || '');
  const message = input.message != null ? cleanText(input.message, 4000) : String(cur.message || '');
  if (!label) throw Object.assign(new Error('Template name is required'), { status: 400 });
  if (!message) throw Object.assign(new Error('Message is required'), { status: 400 });
  db.prepare(
    `UPDATE reminder_templates
        SET label = ?, subject = ?, message = ?, customized = 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`
  ).run(label, subject, message, id);
  return mapRow(db.prepare('SELECT * FROM reminder_templates WHERE id = ?').get(id));
}

export function deleteReminderTemplate(id: number) {
  ensureReminderTemplates();
  const cur = db.prepare('SELECT id, builtin FROM reminder_templates WHERE id = ?').get(id) as
    | { id: number; builtin: number }
    | undefined;
  if (!cur) throw Object.assign(new Error('Template not found'), { status: 404 });
  if (Number(cur.builtin) === 1) {
    throw Object.assign(new Error('Built-in templates can be edited or reset, not deleted'), { status: 400 });
  }
  db.prepare('DELETE FROM reminder_templates WHERE id = ?').run(id);
}

export function resetReminderTemplate(id: number): ReminderTemplateRow {
  ensureReminderTemplates();
  const cur = db.prepare('SELECT * FROM reminder_templates WHERE id = ?').get(id) as any;
  if (!cur) throw Object.assign(new Error('Template not found'), { status: 404 });
  const builtin = builtinReminder(String(cur.key));
  if (!builtin || Number(cur.builtin) !== 1) {
    throw Object.assign(new Error('Only built-in templates can be reset'), { status: 400 });
  }
  const sort = BUILTIN_REMINDER_TEMPLATES.findIndex((t) => t.key === builtin.key) + 1;
  db.prepare(
    `UPDATE reminder_templates
        SET label = ?, subject = ?, message = ?, customized = 0, sort_order = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`
  ).run(builtin.label, builtin.subject, builtin.message, sort, id);
  return mapRow(db.prepare('SELECT * FROM reminder_templates WHERE id = ?').get(id));
}
