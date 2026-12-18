// Email / text-message delivery of in-app notifications.
//
// Every in-app notification is written to the `notifications` table first (that never changes).
// This module then looks at new notifications, applies each person's preferences, and sends an
// email and/or text through the provider an administrator configured. Nothing is sent while the
// provider is 'none' — the attempt is still recorded in the outbox as `not_configured` so admins
// can see exactly what would go out. Provider credentials are Worker secrets, never DB values.
//
// By default emails and texts carry only the notification title and a link (no message text), so
// project details stay inside DGC One unless the company turns on `notify.include_details`.

import type { Env } from '../env';
import { getSettings } from './settings';
import { newId, nowIso } from './util';

export type Channel = 'email' | 'sms';
export type Mode = 'off' | 'important' | 'all';

/** Notification types that count as "important" for people who chose important-only delivery. */
export const IMPORTANT_TYPES = new Set([
  'message',
  'safety.incident',
  'safety.action',
  'document.approval',
  'document.decision',
  'time_off.decided',
  'time_off.requested',
  'schedule.assigned',
  'timesheet.still_clocked_in',
  'timesheet.returned',
  'certification.expiring',
  'equipment.issue',
  'drawing.issue',
  'drone.issue',
  'delivery.test',
]);

export const DEFAULT_PREFS = { email_mode: 'important' as Mode, sms_mode: 'off' as Mode };

export interface DeliveryConfig {
  emailProvider: 'none' | 'resend' | 'webhook';
  smsProvider: 'none' | 'twilio' | 'webhook';
  emailFrom: string;
  smsFrom: string;
  webhookUrl: string;
  includeDetails: boolean;
  publicUrl: string;
}

export async function deliveryConfig(env: Env): Promise<DeliveryConfig> {
  const s = await getSettings(env.DB);
  return {
    emailProvider: (s['notify.email_provider'] as DeliveryConfig['emailProvider']) ?? 'none',
    smsProvider: (s['notify.sms_provider'] as DeliveryConfig['smsProvider']) ?? 'none',
    emailFrom: String(s['notify.email_from'] ?? ''),
    smsFrom: String(s['notify.sms_from'] ?? ''),
    webhookUrl: String(s['notify.webhook_url'] ?? ''),
    includeDetails: s['notify.include_details'] === true,
    publicUrl: String(s['app.public_url'] ?? '').replace(/\/+$/, ''),
  };
}

/** Why a channel cannot send right now, or null when it is ready. Shown to admins and users. */
export function channelProblem(env: Env, cfg: DeliveryConfig, channel: Channel): string | null {
  const provider = channel === 'email' ? cfg.emailProvider : cfg.smsProvider;
  if (provider === 'none') return 'No provider configured';
  if (provider === 'webhook') {
    if (!cfg.webhookUrl) return 'Relay web address is not set';
    if (!webhookAllowed(env, cfg.webhookUrl)) return 'Relay web address must use https';
    return null;
  }
  if (provider === 'resend') {
    if (!env.RESEND_API_KEY) return 'RESEND_API_KEY secret is not set';
    if (!cfg.emailFrom) return 'Sender address is not set';
    return null;
  }
  if (provider === 'twilio') {
    if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) return 'TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN secrets are not set';
    if (!cfg.smsFrom) return 'Sending phone number is not set';
    return null;
  }
  return 'Unknown provider';
}

function webhookAllowed(env: Env, url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    // Plain http only for local development (e.g. a mock relay on localhost).
    return env.APP_ENV === 'development' && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Normalise a phone number to E.164. North American 10-digit numbers get +1. */
export function toE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  const digits = t.replace(/\D/g, '');
  if (t.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

export function wants(mode: Mode, type: string): boolean {
  return mode === 'all' || (mode === 'important' && IMPORTANT_TYPES.has(type));
}

interface Outgoing {
  channel: Channel;
  to: string;
  subject: string | null;
  body: string;
  notificationId: string | null;
  userId: string | null;
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sendVia(env: Env, cfg: DeliveryConfig, m: Outgoing): Promise<{ provider: string }> {
  const provider = m.channel === 'email' ? cfg.emailProvider : cfg.smsProvider;
  const timeout = AbortSignal.timeout(10_000);
  if (provider === 'webhook') {
    const payload = JSON.stringify({ channel: m.channel, to: m.to, from: m.channel === 'email' ? cfg.emailFrom : cfg.smsFrom, subject: m.subject, body: m.body, notificationId: m.notificationId, sentAt: nowIso() });
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'DGC-One-Notifier' };
    if (env.NOTIFY_WEBHOOK_SECRET) headers['X-DGC-Signature'] = `sha256=${await hmacHex(env.NOTIFY_WEBHOOK_SECRET, payload)}`;
    const r = await fetch(cfg.webhookUrl, { method: 'POST', headers, body: payload, signal: timeout });
    if (!r.ok) throw new Error(`Relay answered ${r.status}`);
    return { provider };
  }
  if (provider === 'resend') {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: cfg.emailFrom, to: [m.to], subject: m.subject ?? 'DGC One', text: m.body }),
      signal: timeout,
    });
    if (!r.ok) throw new Error(`Email provider answered ${r.status}`);
    return { provider };
  }
  if (provider === 'twilio') {
    const form = new URLSearchParams({ From: cfg.smsFrom, To: m.to, Body: m.body });
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID!)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: timeout,
    });
    if (!r.ok) throw new Error(`Text provider answered ${r.status}`);
    return { provider };
  }
  throw new Error('No provider configured');
}

/** Send (or record as not configured) one message and write it to the outbox. */
export async function sendOne(env: Env, cfg: DeliveryConfig, m: Outgoing) {
  const problem = channelProblem(env, cfg, m.channel);
  let status: 'sent' | 'failed' | 'not_configured' = 'not_configured';
  let error: string | null = problem;
  let provider: string | null = null;
  if (!problem) {
    try {
      provider = (await sendVia(env, cfg, m)).provider;
      status = 'sent';
      error = null;
    } catch (e) {
      status = 'failed';
      provider = m.channel === 'email' ? cfg.emailProvider : cfg.smsProvider;
      error = e instanceof Error ? e.message.slice(0, 300) : 'Send failed';
    }
  }
  const id = newId('obx');
  const now = nowIso();
  await env.DB.prepare(
    'INSERT INTO notification_outbox (id, notification_id, user_id, channel, to_address, subject, body, status, provider, error, created_at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, m.notificationId, m.userId, m.channel, m.to, m.subject, m.body, status, provider, error, now, status === 'sent' ? now : null)
    .run();
  return { id, status, error, provider };
}

export function compose(cfg: DeliveryConfig, n: { title: string; body: string | null; link: string | null }) {
  const link = n.link ? (cfg.publicUrl ? `${cfg.publicUrl}${n.link.startsWith('/') ? '' : '/'}${n.link}` : null) : cfg.publicUrl || null;
  const detail = cfg.includeDetails && n.body ? n.body : null;
  const email = [
    n.title,
    '',
    detail ?? 'Open DGC One to see the details.',
    '',
    link ? `Open: ${link}` : '',
    '',
    '— DGC One. Change which emails you get under My account → Email & text alerts.',
  ]
    .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
    .join('\n');
  const sms = `DGC One: ${n.title}${detail ? ` — ${detail}` : ''}${link ? ` ${link}` : ''}`.slice(0, 320);
  return { subject: `DGC One: ${n.title}`.slice(0, 200), email, sms };
}

interface PendingRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  created_at: string;
  email: string;
  mobile: string | null;
  status: string;
  email_mode: Mode | null;
  sms_mode: Mode | null;
  sms_number: string | null;
}

/**
 * Process notifications not yet considered for delivery. Safe to call often and concurrently:
 * each notification is claimed with a conditional update so it is handled exactly once.
 */
export async function deliverPending(env: Env, limit = 50): Promise<{ considered: number; sent: number; notConfigured: number; failed: number }> {
  const out = { considered: 0, sent: 0, notConfigured: 0, failed: 0 };
  const rows = await env.DB.prepare(
    `SELECT n.id, n.user_id, n.type, n.title, n.body, n.link, n.created_at, u.email, u.mobile, u.status,
            p.email_mode, p.sms_mode, p.sms_number
       FROM notifications n
       JOIN users u ON u.id = n.user_id
       LEFT JOIN notification_prefs p ON p.user_id = n.user_id
      WHERE n.delivery_checked = 0
      ORDER BY n.created_at
      LIMIT ?`,
  )
    .bind(limit)
    .all<PendingRow>();
  if (!rows.results.length) return out;
  const cfg = await deliveryConfig(env);
  const staleBefore = new Date(Date.now() - 24 * 3600_000).toISOString();
  for (const n of rows.results) {
    const claim = await env.DB.prepare('UPDATE notifications SET delivery_checked = 1 WHERE id = ? AND delivery_checked = 0').bind(n.id).run();
    if (!claim.meta.changes) continue;
    out.considered++;
    if (n.status !== 'active' || n.created_at < staleBefore) continue;
    const msg = compose(cfg, n);
    const jobs: Outgoing[] = [];
    if (wants(n.email_mode ?? DEFAULT_PREFS.email_mode, n.type) && n.email) {
      jobs.push({ channel: 'email', to: n.email, subject: msg.subject, body: msg.email, notificationId: n.id, userId: n.user_id });
    }
    const phone = toE164(n.sms_number ?? n.mobile);
    if (wants(n.sms_mode ?? DEFAULT_PREFS.sms_mode, n.type) && phone) {
      jobs.push({ channel: 'sms', to: phone, subject: null, body: msg.sms, notificationId: n.id, userId: n.user_id });
    }
    for (const j of jobs) {
      const r = await sendOne(env, cfg, j);
      if (r.status === 'sent') out.sent++;
      else if (r.status === 'failed') out.failed++;
      else out.notConfigured++;
    }
  }
  return out;
}
