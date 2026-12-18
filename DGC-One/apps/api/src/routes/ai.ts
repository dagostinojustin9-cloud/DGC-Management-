import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { aiConfig, aiProblem, askProvider, projectContext, systemPrompt, type ChatTurn } from '../lib/ai';
import { auditStmt } from '../lib/audit';
import { requirePerm } from '../lib/authz';
import { getSetting } from '../lib/settings';
import { HttpError, clientIp, newId, nowIso } from '../lib/util';
import { body, z } from '../lib/validate';

export const aiRoutes = new Hono<AppEnv>();

async function usedToday(db: D1Database, userId: string): Promise<number> {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const r = await db.prepare("SELECT COUNT(*) AS n FROM ai_requests WHERE user_id = ? AND created_at >= ? AND status != 'error'").bind(userId, since).first<{ n: number }>();
  return r?.n ?? 0;
}

aiRoutes.get('/status', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'ai.use');
  const cfg = await aiConfig(c.env);
  return c.json({
    ready: aiProblem(c.env, cfg) === null,
    problem: aiProblem(c.env, cfg),
    provider: cfg.provider,
    model: cfg.model,
    allowProjectData: cfg.allowProjectData,
    dailyLimit: cfg.dailyLimit,
    usedToday: await usedToday(c.env.DB, user.id),
  });
});

const chatInput = z.object({
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(8000) }))
    .min(1)
    .max(30)
    .refine((m) => m[m.length - 1]!.role === 'user', 'The last message must be a question.'),
  projectId: z.string().max(64).nullable().optional(),
  includeProject: z.boolean().default(false),
});

aiRoutes.post('/chat', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'ai.use');
  const input = await body(c, chatInput);
  const env = c.env;
  const cfg = await aiConfig(env);
  const problem = aiProblem(env, cfg);
  if (problem) throw new HttpError(409, problem, 'ai_not_configured');
  if ((await usedToday(env.DB, user.id)) >= cfg.dailyLimit) {
    throw new HttpError(429, `You have reached today's limit of ${cfg.dailyLimit} assistant questions. It resets over the next 24 hours.`, 'ai_limit');
  }
  let context: { name: string; text: string } | null = null;
  if (input.includeProject) {
    if (!input.projectId) throw new HttpError(400, 'Choose a project to include.', 'validation');
    if (!cfg.allowProjectData) throw new HttpError(403, 'Your company has not authorized sending project information to the AI provider.', 'ai_project_data_off');
    context = await projectContext(env, user, input.projectId); // 404 if the user cannot see the project
  }
  const company = await getSetting(env.DB, 'company.name');
  const system = systemPrompt(company, user.name, context);
  const turns: ChatTurn[] = input.messages.map((m) => ({ role: m.role, content: m.content }));
  const sent = system.length + turns.reduce((n, t) => n + t.content.length, 0);
  const id = newId('air');
  const log = (status: 'ok' | 'error' | 'refused', received: number, error: string | null) =>
    env.DB.prepare(
      'INSERT INTO ai_requests (id, user_id, project_id, provider, model, included_project, chars_sent, chars_received, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, user.id, context ? input.projectId : null, cfg.provider, cfg.model, context ? 1 : 0, sent, received, status, error, nowIso());
  try {
    const answer = await askProvider(env, cfg, system, turns);
    const stmts = [log(answer.refused ? 'refused' : 'ok', answer.text.length, null)];
    if (context) {
      stmts.push(
        auditStmt(env.DB, {
          actorId: user.id,
          action: 'ai.project_context',
          entityType: 'project',
          entityId: input.projectId!,
          projectId: input.projectId!,
          summary: `${user.name} shared project information for "${context.name}" with the AI assistant (${cfg.provider})`,
          ip: clientIp(c.req.raw),
        }),
      );
    }
    await env.DB.batch(stmts);
    return c.json({ answer: answer.text, refused: answer.refused, includedProject: context?.name ?? null });
  } catch (e) {
    await log('error', 0, e instanceof Error ? e.message.slice(0, 300) : 'error').run();
    throw e;
  }
});

/** Admin: recent usage (metadata only). */
aiRoutes.get('/usage', async (c) => {
  requirePerm(c.get('user'), 'admin.settings');
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.created_at, a.provider, a.model, a.included_project, a.chars_sent, a.chars_received, a.status, a.error, u.name AS user_name, p.name AS project_name
       FROM ai_requests a JOIN users u ON u.id = a.user_id LEFT JOIN projects p ON p.id = a.project_id ORDER BY a.created_at DESC LIMIT 100`,
  ).all();
  return c.json({ items: rows.results });
});
