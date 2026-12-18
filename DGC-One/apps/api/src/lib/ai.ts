// AI assistant: provider configuration, project context and provider calls.
//
// Rules (from the DGC One security requirements):
// - Off until an administrator turns on `ai.enabled`, and the API key is a Worker secret
//   (AI_PROVIDER_API_KEY), never stored in the database.
// - Project information is sent only when the company has also turned on
//   `ai.allow_external_provider` AND the person ticks "Include project information" for that
//   question. Context only contains what that person is already allowed to see.
// - Questions and answers are not stored; the usage log keeps metadata only.

import Anthropic from '@anthropic-ai/sdk';
import type { AuthUser, Env } from '../env';
import { has, projectAccess } from './authz';
import { getSettings } from './settings';
import { HttpError } from './util';

export type AiProvider = 'openai' | 'anthropic' | 'openai_compatible';

export interface AiConfig {
  enabled: boolean;
  allowProjectData: boolean;
  provider: AiProvider;
  model: string;
  baseUrl: string;
  dailyLimit: number;
}

/** Default model per provider. OpenAI-style providers need the admin to name a model. */
const DEFAULT_MODEL: Record<AiProvider, string> = { anthropic: 'claude-opus-5-5', openai: '', openai_compatible: '' };
/** Claude models that accept the server-side refusal fallback parameter. */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

export async function aiConfig(env: Env): Promise<AiConfig> {
  const s = await getSettings(env.DB);
  const provider = (s['ai.provider'] as AiProvider) ?? 'openai';
  return {
    enabled: s['ai.enabled'] === true,
    allowProjectData: s['ai.allow_external_provider'] === true,
    provider,
    model: String(s['ai.model'] || DEFAULT_MODEL[provider] || ''),
    baseUrl: String(s['ai.base_url'] ?? '').replace(/\/+$/, ''),
    dailyLimit: Number(s['ai.daily_limit'] ?? 50),
  };
}

/** Why the assistant cannot answer right now, or null when ready. */
export function aiProblem(env: Env, cfg: AiConfig): string | null {
  if (!cfg.enabled) return 'The AI assistant is turned off. An administrator can turn it on in Settings → AI assistant.';
  if (!env.AI_PROVIDER_API_KEY) return 'No AI provider key is configured (AI_PROVIDER_API_KEY secret).';
  if (!cfg.model) return 'No AI model is set. An administrator can choose one in Settings → AI assistant.';
  if (cfg.provider === 'openai_compatible' && !cfg.baseUrl) return 'The OpenAI-compatible service address is not set.';
  if (cfg.baseUrl && !baseUrlAllowed(env, cfg.baseUrl)) return 'The AI service address must use https.';
  return null;
}

function baseUrlAllowed(env: Env, url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    return env.APP_ENV === 'development' && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
  } catch {
    return false;
  }
}

const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * A plain-text briefing about one project, built only from what this user may see.
 * Sensitive fields (budget without permission, injury details, private markups) are never included.
 */
export async function projectContext(env: Env, user: AuthUser, projectId: string): Promise<{ name: string; text: string }> {
  const db = env.DB;
  const access = await projectAccess(db, user, projectId);
  const can = (p: Parameters<typeof has>[1]) => access.permissions.has(p);
  const p = await db
    .prepare(
      `SELECT p.name, p.number, p.status, p.city, p.state, p.client_name, p.start_date, p.estimated_completion_date, p.progress_percent, p.budget_cents,
              pm.name AS pm_name, su.name AS super_name
         FROM projects p LEFT JOIN users pm ON pm.id = p.project_manager_id LEFT JOIN users su ON su.id = p.superintendent_id WHERE p.id = ?`,
    )
    .bind(projectId)
    .first<Record<string, string | number | null>>();
  if (!p) throw new HttpError(404, 'Project not found.', 'not_found');
  const today = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `Project: ${p.name}${p.number ? ` (${p.number})` : ''} — status ${p.status}, ${p.progress_percent ?? 0}% complete.`,
    `Location: ${[p.city, p.state].filter(Boolean).join(', ') || 'not set'}. Client: ${p.client_name ?? 'not set'}.`,
    `Dates: start ${p.start_date ?? '?'}, estimated completion ${p.estimated_completion_date ?? '?'}. Today is ${today}.`,
    `Project manager: ${p.pm_name ?? '—'}. Superintendent: ${p.super_name ?? '—'}.`,
  ];
  if (can('projects.view_budget') && p.budget_cents != null) lines.push(`Budget: $${Math.round(Number(p.budget_cents) / 100).toLocaleString('en-US')}.`);

  const [ms, tasks] = await db.batch([
    db.prepare('SELECT name, due_date, completed_at FROM milestones WHERE project_id = ? ORDER BY due_date LIMIT 30').bind(projectId),
    db
      .prepare(
        `SELECT name, status, priority, end_date, percent_complete FROM tasks WHERE project_id = ? AND status != 'done'
          ORDER BY (end_date IS NULL), end_date LIMIT 25`,
      )
      .bind(projectId),
  ]);
  const milestones = ms.results as { name: string; due_date: string; completed_at: string | null }[];
  if (milestones.length) {
    lines.push('', 'Milestones:');
    for (const m of milestones) lines.push(`- ${m.name}: due ${m.due_date}${m.completed_at ? ' (done)' : m.due_date < today ? ' (OVERDUE)' : ''}`);
  }
  const open = tasks.results as { name: string; status: string; priority: string; end_date: string | null; percent_complete: number }[];
  if (open.length) {
    lines.push('', 'Open schedule tasks:');
    for (const t of open)
      lines.push(`- ${clip(t.name, 100)} — ${t.status.replace('_', ' ')}, ${Math.round(t.percent_complete)}%${t.end_date ? `, finish ${t.end_date}${t.end_date < today ? ' (late)' : ''}` : ''}${t.priority !== 'normal' ? `, ${t.priority} priority` : ''}`);
  }

  if (can('daily_reports.view')) {
    const reps = await db
      .prepare(
        `SELECT report_date, status, work_summary, delays, safety_notes, deliveries FROM daily_reports
          WHERE project_id = ? AND deleted_at IS NULL AND report_date >= date('now', '-10 days') ORDER BY report_date DESC LIMIT 10`,
      )
      .bind(projectId)
      .all<{ report_date: string; status: string; work_summary: string | null; delays: string | null; safety_notes: string | null; deliveries: string | null }>();
    if (reps.results.length) {
      lines.push('', 'Daily reports (last 10 days):');
      for (const r of reps.results) {
        lines.push(`- ${r.report_date} (${r.status}): ${clip(r.work_summary, 400) || 'no summary'}`);
        if (r.delays) lines.push(`  Delays: ${clip(r.delays, 200)}`);
        if (r.safety_notes) lines.push(`  Safety: ${clip(r.safety_notes, 200)}`);
        if (r.deliveries) lines.push(`  Deliveries: ${clip(r.deliveries, 150)}`);
      }
    }
  }

  if (can('messages.use')) {
    const msgs = await db
      .prepare(
        `SELECT m.created_at, u.name, m.body FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN users u ON u.id = m.user_id
          WHERE c.project_id = ? AND c.kind = 'project' AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 30`,
      )
      .bind(projectId)
      .all<{ created_at: string; name: string; body: string | null }>();
    if (msgs.results.length) {
      lines.push('', 'Recent project team messages (newest last):');
      for (const m of msgs.results.reverse()) if (m.body) lines.push(`- ${m.created_at.slice(0, 16).replace('T', ' ')} ${m.name}: ${clip(m.body, 300)}`);
    }
  }

  if (can('drawings.view')) {
    const issues = await db
      .prepare(
        `SELECT s.number, mk.text, mk.due_date FROM markups mk JOIN drawing_sheets s ON s.id = mk.sheet_id
          WHERE mk.project_id = ? AND mk.type = 'issue' AND mk.status = 'open' AND mk.visibility = 'shared' AND mk.deleted_at IS NULL
          ORDER BY mk.created_at DESC LIMIT 15`,
      )
      .bind(projectId)
      .all<{ number: string; text: string | null; due_date: string | null }>();
    if (issues.results.length) {
      lines.push('', 'Open drawing issues:');
      for (const i of issues.results) lines.push(`- Sheet ${i.number}: ${clip(i.text, 200) || '(no text)'}${i.due_date ? `, due ${i.due_date}` : ''}`);
    }
  }

  if (can('safety.view')) {
    const acts = await db
      .prepare(`SELECT title, due_date FROM safety_actions WHERE project_id = ? AND status = 'open' AND deleted_at IS NULL ORDER BY due_date LIMIT 15`)
      .bind(projectId)
      .all<{ title: string; due_date: string | null }>();
    if (acts.results.length) {
      lines.push('', 'Open safety corrective actions:');
      for (const a of acts.results) lines.push(`- ${clip(a.title, 150)}${a.due_date ? `, due ${a.due_date}${a.due_date < today ? ' (overdue)' : ''}` : ''}`);
    }
  }
  return { name: String(p.name), text: lines.join('\n').slice(0, 24_000) };
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export function systemPrompt(companyName: string, userName: string, context: { name: string; text: string } | null): string {
  const base = [
    `You are the DGC One assistant for ${companyName}, a general contractor. You help project managers, superintendents and office staff run construction projects.`,
    `You are talking with ${userName}.`,
    'Write in plain, practical language suited to the construction industry. Be concise: short paragraphs or bullet lists.',
    'When asked to draft a message, email, RFI, meeting agenda or daily-report text, write it ready to copy and send.',
    'You cannot see or change anything in DGC One except the project briefing below, if one is included. Do not claim to have taken actions.',
    'If the briefing does not contain what you need, say so and suggest where in DGC One to look. Never invent project facts, dates, people or numbers.',
  ];
  if (context) base.push('', `Project briefing for "${context.name}" (from DGC One, current as of this request):`, '<project_briefing>', context.text, '</project_briefing>');
  else base.push('', 'No project information was shared with this question.');
  return base.join('\n');
}

export interface AiAnswer {
  text: string;
  refused: boolean;
}

/** Send the conversation to the configured provider and return the reply text. */
export async function askProvider(env: Env, cfg: AiConfig, system: string, turns: ChatTurn[]): Promise<AiAnswer> {
  if (cfg.provider === 'anthropic') return askClaude(env, cfg, system, turns);
  return askOpenAiCompatible(env, cfg, system, turns);
}

async function askClaude(env: Env, cfg: AiConfig, system: string, turns: ChatTurn[]): Promise<AiAnswer> {
  const client = new Anthropic({ apiKey: env.AI_PROVIDER_API_KEY, baseURL: cfg.baseUrl ? cfg.baseUrl.replace(/\/v1$/, '') : undefined, timeout: 120_000, maxRetries: 1 });
  try {
    const useFallback = FALLBACK_MODELS.has(cfg.model);
    const response = await client.beta.messages.create({
      model: cfg.model,
      max_tokens: 16000,
      system,
      messages: turns.map((t) => ({ role: t.role, content: t.content })),
      ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    });
    if (response.stop_reason === 'refusal') {
      return { text: 'The AI service declined to answer this question. Try rephrasing it.', refused: true };
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    return { text: text || '(The AI service returned an empty answer.)', refused: false };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new HttpError(502, 'The AI provider rejected the API key.', 'ai_provider');
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(503, 'The AI provider is busy (rate limited). Try again in a minute.', 'ai_provider');
    if (e instanceof Anthropic.BadRequestError) throw new HttpError(502, `The AI provider rejected the request: ${e.message.slice(0, 200)}`, 'ai_provider');
    if (e instanceof Anthropic.APIError) throw new HttpError(502, `The AI provider returned an error (${e.status ?? 'network'}).`, 'ai_provider');
    throw e;
  }
}

async function askOpenAiCompatible(env: Env, cfg: AiConfig, system: string, turns: ChatTurn[]): Promise<AiAnswer> {
  const base = cfg.baseUrl || 'https://api.openai.com/v1';
  let r: Response;
  try {
    r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AI_PROVIDER_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, messages: [{ role: 'system', content: system }, ...turns] }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new HttpError(502, 'Could not reach the AI provider.', 'ai_provider');
  }
  if (r.status === 401 || r.status === 403) throw new HttpError(502, 'The AI provider rejected the API key.', 'ai_provider');
  if (r.status === 429) throw new HttpError(503, 'The AI provider is busy (rate limited). Try again in a minute.', 'ai_provider');
  if (!r.ok) throw new HttpError(502, `The AI provider returned an error (${r.status}).`, 'ai_provider');
  const data = (await r.json().catch(() => null)) as { choices?: { message?: { content?: string; refusal?: string | null } }[] } | null;
  const msg = data?.choices?.[0]?.message;
  if (msg?.refusal) return { text: 'The AI service declined to answer this question. Try rephrasing it.', refused: true };
  return { text: (msg?.content ?? '').trim() || '(The AI service returned an empty answer.)', refused: false };
}
