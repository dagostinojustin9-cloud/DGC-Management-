# AI assistant

DGC One includes a chat assistant for project managers: it answers questions and writes drafts
(owner updates, RFIs, meeting agendas, look-aheads). It works with **ChatGPT (OpenAI)**,
**Claude (Anthropic)** or any **OpenAI-compatible** service (for example Azure OpenAI or a
self-hosted model).

It is **off** until an administrator turns it on.

## Turning it on

1. Get an API key from the provider. This is a paid third-party account: get company authorization first.
2. Store the key as a Cloudflare Worker secret (never in the database):
   ```bash
   cd apps/api
   npx wrangler secret put AI_PROVIDER_API_KEY
   ```
   For local testing put `AI_PROVIDER_API_KEY=...` in `apps/api/.dev.vars`.
3. In **Admin → Settings → AI assistant**:
   - choose the provider;
   - enter the model name (Claude defaults to `claude-opus-5-5`; OpenAI and compatible services need the model name from your account);
   - for an OpenAI-compatible service, enter its address (for example `https://<resource>.openai.azure.com/openai/v1`);
   - tick **Turn on the AI assistant**.
4. Only roles with the **Use AI-assisted summaries** permission (`ai.use`) see **Assistant** in
   the menu. By default that is the owner, executives, administrators, project managers and
   superintendents. Change it in **Admin → Roles**.

## Project information and privacy

- Questions go to the outside AI provider. Staff are told not to paste confidential details
  unless the company has authorized it.
- **Project information is never sent** unless both of these are true:
  1. an administrator ticked "The company authorizes sending project information…"; and
  2. the person ticks **Include this project's…** for that question.
- When it is included, the briefing has only what that person can already see in DGC One:
  - project dates and progress;
  - milestones and open schedule tasks;
  - daily reports from the last 10 days;
  - recent project-team messages;
  - open shared drawing issues;
  - open safety corrective actions.

  The budget is included only for people allowed to see it. Injury details and private markups are never included.
- Each time project information is shared, an entry is written to the audit log (`ai.project_context`).
- Questions and answers are **not stored**. **Admin → Settings → AI usage** shows only who asked, when, which project was shared, and whether it worked.
- Each person has a daily question limit (default 50) to control cost.
- With Claude, refused requests are retried on another model by the provider's server-side fallback (`fallbacks: "default"`).
