# DGC One — Development Progress

Last updated: 2026-12-17

All data in this build is **fictional demonstration data** (users at `@demo.dgc.local`, projects and
subcontractors marked "(Demo)"). No company systems, devices or paid cloud resources have been touched.

## Phase status

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Architecture, branding, layout, authentication, MFA, permissions, dashboard, projects, schedule, administration | **Complete** |
| 2 | Private file storage, resumable uploads, document library, approvals, employees, certifications/training, expiry reminders | **Complete** |
| 3 | PDF drawing viewer, markups, collaboration, revisions, comparisons | In progress |
| 4 | Drone 3D viewer, 3D annotations | Not started |
| 5 | Drone measurements, comparisons, drawing overlays | Not started |
| 6 | Equipment, scheduling, timesheets, daily reports, safety | Not started |
| 7 | Messaging, notifications, subcontractors, materials, IT support | Not started |
| 8 | AI features, weather, job-site cameras | Not started |
| 9 | Electron desktop app, PWA, offline sync | Not started |
| 10 | Security testing, performance, documentation, deployment | Not started |

## Completed features

### Phase 1
- npm-workspace monorepo: `packages/shared` (permissions, roles, widget catalogue), `apps/api` (Cloudflare Worker, Hono, D1, R2, Durable Objects), `apps/web` (React + TypeScript + Vite).
- Branded enterprise shell (maroon/white/charcoal/gray), light and dark themes, responsive desktop/tablet/phone layout. A **placeholder logo** is in place: the official logo files were not received.
- Sign-in with PBKDF2-SHA256 password hashing, account lockout, per-IP rate limiting, HttpOnly SameSite session cookies (only a SHA-256 hash of the token is stored), idle and absolute session expiry, session list and revoke.
- TOTP multi-factor authentication (secrets encrypted with AES-256-GCM), MFA required per role, forced password change for temporary passwords.
- CSRF protection (Origin allow-list and required `X-DGC-Client` header), security headers, CSP.
- 12 company roles and 6 project roles. Every permission is checked on the server; per-user allow/deny overrides; projects a user cannot access return 404.
- Audit log, login history, notifications (in-app and desktop).
- Dashboard customizable per role: KPIs, project progress against planned progress, behind-schedule projects, deadlines, activity, approvals.
- Projects: create, edit, archive and restore, members, subcontractors, milestones, tasks with dependencies, Gantt chart (zoom), calendar, list, planned vs actual dates.
- Administration: users, roles and permissions, dashboard layout per role, audit log, settings, system status.

### Phase 2
- Private R2 storage: files are never public. Access goes through an authenticated endpoint or a short-lived HMAC-signed URL. Downloads and views are written to an access log.
- Upload validation: per-purpose extension allow-list, size limits and magic-byte checks. Uploaded files are served with a sandbox CSP. There is a hook for a malware-scanning webhook.
- Resumable multipart uploads for large files (10 MB parts, resume after interruption), and HTTP Range support.
- Document library: company and project libraries, folders, categories, visibility (project, managers, accounting, HR), version history, approval workflow (rejecting requires a comment), expiration dates, search across all projects, "awaiting approval" and "expiring" views.
- Employees: directory, profiles, photo upload, certifications and training with private scans. Emergency contacts are visible only to the employee and HR-level roles, and every other view of them is audited.
- Daily scheduled job (Cron Trigger) sends certification and document expiry reminders at 30 days, 7 days and on the expiry date, never twice.

## Testing results
- API integration suite (`npm test` in `apps/api`, against `wrangler dev`): **27/27 passing**. The suite covers auth, lockout, MFA, CSRF, server-side permission enforcement, project visibility, uploads and magic bytes, multipart resume and Range, the document workflow and visibility, signed URLs, restricted employee fields, and scheduled reminders.
- Web: strict TypeScript typecheck and production build pass.
- Browser walkthroughs with Playwright: login, dashboard (light and dark), projects, Gantt, mobile layout, administration, document library, upload, document detail, employee directory and profile.

## Known issues and limitations
- **GitHub push is blocked** (403: the Claude GitHub App has no access to the repository). All work is committed on the local branch `claude/amazing-tesla-b0ov9z`. To fix this, install the Claude GitHub App on the repository or reconnect GitHub in claude.ai settings.
- Official DGC logo not received, so a placeholder mark is used (`apps/web/public/brand/`).
- Microsoft Entra ID single sign-on is not implemented yet. The configuration variables exist, and the login page shows a note when they are set.
- Malware scanning needs an external scanner: set `MALWARE_SCAN_WEBHOOK` and `MALWARE_SCAN_SECRET`. Without one, files are marked `not_scanned`.
- Inline PDF preview in the document detail page uses the browser's built-in viewer. The PDF.js viewer from Phase 3 will replace it.

## Deployment requirements (summary)
- A Cloudflare account with Workers, D1, R2, Durable Objects and Cron Triggers enabled (a Workers Paid plan is needed for Durable Objects). Nothing has been created.
- Secrets: `ENCRYPTION_KEY` (32-byte base64), plus optional Entra, AI provider and malware-scan secrets.
- Full instructions will be added in `docs/DEPLOYMENT.md` (Phase 10).

## Local development
```bash
cd DGC-One
npm install
npm run db:migrate:local && npm run db:seed:local
cp apps/api/.dev.vars.example apps/api/.dev.vars   # then set ENCRYPTION_KEY
npm run build -w apps/web && npm run dev:api       # http://localhost:8787
# demo sign-in: pm@demo.dgc.local / DemoPass!2026 (owner@, admin@, super@, … also exist)
```
