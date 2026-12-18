export const DEFAULT_SETTINGS = {
  'company.name': "D'Agostino General Contractors, Inc.",
  'company.short_name': 'DGC',
  'company.address': '',
  'company.phone': '',
  /** IANA time zone used for work dates (timesheets, schedules, daily reports). */
  'company.timezone': 'America/New_York',
  /** Time cards: overtime thresholds (0 = off), job-site radius for location checks, and requirements. */
  'timecards.daily_ot_hours': 0,
  'timecards.weekly_ot_hours': 40,
  'timecards.geofence_meters': 400,
  'timecards.require_location': false,
  'timecards.require_cost_code': false,
  /** Public address of this DGC One site, used to build links in emails and texts (e.g. https://one.example.com). */
  'app.public_url': '',
  /** Email / text delivery of notifications. 'none' = off (nothing leaves the system). */
  'notify.email_provider': 'none' as 'none' | 'resend' | 'webhook',
  'notify.sms_provider': 'none' as 'none' | 'twilio' | 'webhook',
  'notify.email_from': '',
  'notify.sms_from': '',
  /** HTTPS endpoint of a company relay (e.g. Power Automate / Logic App) for the 'webhook' provider. */
  'notify.webhook_url': '',
  /** When false (default) emails and texts carry only the title and a link, never message text. */
  'notify.include_details': false,
  'branding.primary_color': '#7A1F2B',
  'security.mfa_required_roles': [] as string[],
  'security.session_idle_minutes': 720,
  'ai.enabled': false,
  'ai.allow_external_provider': false,
  /** Assistant provider: OpenAI (ChatGPT), Anthropic (Claude) or any OpenAI-compatible service (Azure OpenAI, a local model). */
  'ai.provider': 'openai' as 'openai' | 'anthropic' | 'openai_compatible',
  /** Model name; blank = provider default. */
  'ai.model': '',
  /** Base address for OpenAI-compatible services (and an optional proxy for the others). */
  'ai.base_url': '',
  /** Assistant questions each person may ask per day. */
  'ai.daily_limit': 50,
  'weather.enabled': true,
} as const;

export type SettingKey = keyof typeof DEFAULT_SETTINGS;

export async function getSettings(db: D1Database): Promise<Record<string, unknown>> {
  const rows = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows.results) {
    try {
      out[r.key] = JSON.parse(r.value);
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}

export async function getSetting<K extends SettingKey>(db: D1Database, key: K): Promise<(typeof DEFAULT_SETTINGS)[K]> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  if (!row) return DEFAULT_SETTINGS[key];
  try {
    return JSON.parse(row.value);
  } catch {
    return DEFAULT_SETTINGS[key];
  }
}
