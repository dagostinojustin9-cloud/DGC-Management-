# DGC One — Development Progress

Last updated: 2026-12-17

All data in this build is **fictional demonstration data** (users at `@demo.dgc.local`, projects and
subcontractors marked "(Demo)"). No company systems, devices or paid cloud resources have been touched.

## Phase status

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Architecture, branding, layout, authentication, MFA, permissions, dashboard, projects, schedule, administration | **Complete** |
| 2 | Private file storage, resumable uploads, document library, approvals, employees, certifications/training, expiry reminders | **Complete** |
| 3 | PDF drawing viewer, markups, collaboration, revisions, comparisons | **Complete** |
| 4 | Drone 3D viewer, 3D annotations | In progress |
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

### Phase 3 — Drawings
- Drawing sets, sheets and revisions. A multi-page PDF is uploaded once; each page becomes a sheet. Sheet numbers and titles are read from the title block with PDF.js and confirmed by the uploader. Uploading an existing sheet number adds a new revision.
- Revision approval: uploads by users without `drawings.approve_revisions` wait for approval and are hidden from view-only users until then. Approving supersedes the previous revision and can carry open markups and issues forward. Rejecting requires a reason. Uploaders and approvers are notified.
- Viewer (PDF.js): smooth wheel, pinch and drag zoom/pan. The page is drawn as a base bitmap plus a full-resolution bitmap of the visible area, so linework stays crisp at any zoom without huge canvases (safe on iPad and phones). Byte-range loading means large sets are not downloaded whole. Sheet navigator, previous/next sheet, revision picker, keyboard shortcuts.
- Markup tools: pen, highlighter, line, arrow, rectangle, ellipse, revision cloud, polygon, text, callout, stamps (Approved, Reviewed, Revise & Resubmit, Rejected, Void, For Information), issue pins (assignee, due date, open/resolved), photo pins, links to other sheets, length, area and count measurements. Colors and line widths, select/move/resize, delete, undo/redo.
- Scale: set a known architectural or engineering scale, or calibrate from a known dimension. Saved per revision.
- Collaboration: comment threads with photo attachments on every markup; notifications to the author, assignee and other commenters. Private markups (visible only to the author). Approvers can mark markups as official, which locks them. Real-time sync through a Durable Object WebSocket room (presence and live markup and comment updates); edits use optimistic concurrency, so a stale edit gets a conflict instead of overwriting.
- Revision comparison: color overlay (black = unchanged, blue = only in the viewed revision, red = only in the compared revision) and a swipe slider.
- Layers: show or hide markups by type or author. Export or print a sheet as a PDF with the markups drawn in as vector graphics.
- Project issue list, a cross-project "revisions awaiting approval" page, and dashboard widgets for recent revisions and open drawing issues.
- Sample drawings: `npm run db:seed:local` also generates a fictional 4-sheet construction set and a revision 1 package, drawn by our own script (`apps/api/scripts/demo-drawings.ts`, so there are no licensing concerns), plus sample markups, issues and comments.
- Document previews now render PDFs with PDF.js instead of the browser's PDF plug-in.

## Testing results
- API integration suite (`npm test` in `apps/api`, against `wrangler dev`): **38/38 passing**. Phase 3 adds 11 tests: pending revisions hidden from view-only users, approval and rejection rules, upload permission, markups persisting across separate sessions/devices with exact geometry, private markup isolation, 409 on stale concurrent edits, author/approver edit rights and official-markup locking, input validation (bounds, style injection, unknown types, invalid assignee), carry-forward on approval, scale calibration, and WebSocket auth, origin and room-access checks. The suite covers auth, lockout, MFA, CSRF, server-side permission enforcement, project visibility, uploads and magic bytes, multipart resume and Range, the document workflow and visibility, signed URLs, restricted employee fields, and scheduled reminders.
- Web: strict TypeScript typecheck and production build pass.
- Browser walkthroughs with Playwright: login, dashboard (light and dark), projects, Gantt, mobile layout, administration, document library, upload, document detail, employee directory and profile.
- Drawings (Playwright, two users at once): a rectangle and an issue drawn by one user appeared live for the other; markups were still there after a reload; a comment was posted and synced; overlay and swipe comparisons rendered; uploading a 4-page set detected all four sheet numbers and titles; the exported PDF with markups was checked by rasterizing it; the viewer works at iPhone size.

## Known issues and limitations
- **GitHub push is blocked** (403: the Claude GitHub App has no access to the repository). All work is committed on the local branch `claude/amazing-tesla-b0ov9z`. To fix this, install the Claude GitHub App on the repository or reconnect GitHub in claude.ai settings.
- Official DGC logo not received, so a placeholder mark is used (`apps/web/public/brand/`).
- Microsoft Entra ID single sign-on is not implemented yet. The configuration variables exist, and the login page shows a note when they are set.
- Malware scanning needs an external scanner: set `MALWARE_SCAN_WEBHOOK` and `MALWARE_SCAN_SECRET`. Without one, files are marked `not_scanned`.
- Drawing comparison assumes both revisions use the same sheet size and position (true for normal reissues). There is no manual alignment tool yet.
- No text search inside drawings, no OCR for scanned sheets, and sheet-to-sheet hyperlinks are not detected automatically (they can be added with the Link tool).
- Markups use a single shared layer per revision, plus private markups. Named layers are not implemented.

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
