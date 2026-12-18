# DGC One — Development Progress

Last updated: 2026-12-18

All data in this build is **fictional demonstration data** (users at `@demo.dgc.local`, projects and
subcontractors marked "(Demo)"). No company systems, devices or paid cloud resources have been touched.

## Phase status

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Architecture, branding, layout, authentication, MFA, permissions, dashboard, projects, schedule, administration | **Complete** |
| 2 | Private file storage, resumable uploads, document library, approvals, employees, certifications/training, expiry reminders | **Complete** |
| 3 | PDF drawing viewer, markups, collaboration, revisions, comparisons | **Complete** |
| 4 | Drone 3D viewer, 3D annotations | **Complete** |
| 5 | Drone measurements, comparisons, drawing overlays | Complete |
| 6 | Equipment, scheduling, timesheets, daily reports, safety | Complete |
| 7 | Messaging, notifications, subcontractors, materials, IT support | **In progress**: messaging, email/text alerts and contacts done; subcontractors, materials, IT support to do |
| 8 | AI features, weather, job-site cameras | **In progress**: AI assistant done; weather and cameras to do |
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

### Phase 4 — Drone mapping and 3D annotations
- **No photogrammetry runs in Cloudflare Workers.** A drone dataset (one flight) stores the processed outputs from external software (WebODM, Pix4D, DroneDeploy, Metashape and similar) plus, optionally, the raw photos. A dataset with only raw photos is marked *Awaiting processing* and cannot be published. The app never claims to process them.
- Datasets per project: flight date, pilot, aircraft, notes, files grouped by type (3D model, orthophoto, point cloud, elevation model, raw photo, report). Uploads use resumable multipart (up to 50 GB per file, three in parallel), file type checks by extension and magic bytes, and a per-file "up axis" for Z-up OBJ/PLY exports.
- Publishing: datasets are private to uploaders and publishers (`drone.upload` / `drone.publish`) until published. Unpublished datasets, and their files, are hidden from everyone else on the server, including direct file URLs. Publishing notifies the project team.
- 3D viewer (Three.js): orbit, pan and zoom, fit, top view, renders only when something changes (battery-friendly), loading progress, model coordinate and elevation readout under the cursor. Displays GLB/glTF (including Draco and Meshopt compression; the decoder is served from our own origin), OBJ, PLY meshes and point clouds, and PNG/JPEG orthophotos. GeoTIFF, LAS/LAZ and 3D Tiles are stored and downloadable, and the app says plainly that they are not displayed.
- 3D annotations: pin notes, issues (assignee, due date, open/resolved, numbered) and labels, placed by clicking the model surface. Each one stores its point, surface normal and the camera view, so anyone can jump to the same view. Edit, move, update the saved view, resolve and delete, with author/assignee/publisher rules enforced on the server. Private notes. Comment threads with photo attachments. Notifications to assignees and authors. Deep links (`?a=<id>`).
- Real-time: a `drone:<dataset>` Durable Object room shows who is viewing and pushes annotation and comment changes live; edits use version numbers, so a stale edit gets a conflict instead of overwriting.
- Dataset panel: details, file list with downloads, publish/unpublish, add files, set the thumbnail from the current 3D view, delete. A dashboard widget shows the latest published drone maps.
- Demo data: `apps/api/scripts/demo-model.ts` procedurally generates two fictional surveys of the same site (week 6 mass excavation, week 10 slab and first steel columns). Each has a textured GLB terrain mesh with structures and equipment, a 0.125 m/px orthophoto PNG and a thumbnail. Everything is generated by our own code, so the data is free to use. Sample pins, issues, a label and comments are included.

### Phase 5 — Drone measurements, survey comparison and drawing overlays
- Measurement tools in the 3D viewer: distance (D), polyline (O), area (A), volume (U) and spot elevation (E). Points snap to the model surface. Finish with a double-click, Enter, a click on the first point or the Finish button; Backspace removes the last point. A live preview shows lengths as you draw.
- The server computes and stores every result except volume, from the saved points: length, horizontal length, rise and segments; plan area and perimeter; and elevation. Any result the browser sends is ignored, so a saved number always matches its geometry. Moving points recomputes the result.
- Volumes are computed in the browser from a GPU height map of the model (cut, fill, net, coverage), using a base plane at the lowest point, the average of the boundary, a custom elevation, or another survey. The server checks the values and labels them "computed in browser". A warning is shown when part of the area has no surface data.
- Survey comparison: pick another dataset of the same project, optionally limit it to a drawn area, and set the grid size and a noise threshold. The app shows cut and fill totals and drapes a red/blue heat map over the terrain. The result can be saved as a volume record. Both surveys must share the same coordinate system (true for flights processed with the same control points).
- Drawing overlays: a sheet's current (or superseded) approved revision can be draped over the terrain, aligned by picking two matching points on the drawing and the model (with an optional crop). Per-overlay opacity and ink colour (or the paper look), shown scale readout, re-align and remove. Only users with `drone.publish` and drawing access can manage overlays; users without drawing access do not see them, and pending revisions are not shown to view-only users.
- Metric/US units toggle (m, m², m³ or ft, ft², yd³), saved per device.
- Measurements appear in the annotation list (Measurements filter) and sync live like other annotations.
- Fixes found while testing: dialogs no longer move focus to the close button (pressing Enter could close them) or re-focus on every update; pins no longer catch clicks while a tool is active; signed file URLs now accept only the canonical signature encoding (before, a few edited links still matched).

### Phase 6 — Equipment, scheduling, timesheets, daily reports, safety
- **Equipment and vehicles**: fleet list with search and filters; detail page with check-out / check-in (to yourself, or to anyone for managers), daily pre-use inspection checklists (anyone who finds a defect can tag the unit out of service; managers are notified), hour meter and odometer readings that can only go up (managers can correct), maintenance scheduling by date or engine hours with overdue flags, recorded service history and costs, automatic scheduling of the next regular service from the service interval, reservations with conflict checks and manager approval, and a printable QR label. The label encodes the in-app address, which requires signing in. Subcontractor accounts never see the fleet.
- **Crew schedule**: week board of people and shifts; assign several people to several days at once; people on approved time off or already scheduled at an overlapping time are skipped and listed; edit, move and remove shifts; copy a week to the next; employees see their own schedule; assignees are notified.
- **Time off**: requests (vacation, sick, personal, unpaid, other), approval by schedulers (never your own), cancel, and a warning listing shifts that fall on newly approved days.
- **Timesheets**: clock in/out with a live timer (one open clock-in per person, enforced by the database), manual entries in the company time zone (overnight shifts handled, no future dates, 60-day limit), overlap checks, weekly submission, locking after submission, approval or return with a reason (never your own time), and a CSV export for payroll that neutralises spreadsheet formulas. Company time zone is an admin setting.
- **Daily reports**: one per project per day, shared by everyone who can submit on the project, with version checks so two people saving at once get a conflict instead of overwriting each other. Weather (entered by hand until Phase 8), work performed, delays, labor (people and subcontractor crews), equipment, visitors, deliveries, safety notes and photos. "Fill crew from schedule" suggests labor, equipment and on-site subcontractors from the crew schedule and timesheets. Submit, approve (someone other than the submitter), return with a reason, reopen. PDF export built in the browser with photos. Subcontractors see approved reports only, and report photos follow the report's visibility on the server.
- **Safety**: incident, near-miss and hazard reports (numbered, severity, notifications to the project's managers and, for injuries or high severity, to safety leadership); injured person, injury, treatment, witnesses and recordable status are removed on the server for anyone without `safety.view_sensitive` (viewing them is audited); anonymous near-miss and hazard reports; investigation with root cause, and closing blocked until corrective actions are finished; inspections from built-in checklists (daily site walk, scaffold, excavation, fall protection, equipment and crane area) where each failed item becomes a corrective action; corrective actions with assignee, due date, done (with a note) and verified; toolbox talks with attendance.
- Dashboard: "Employees working today", "Equipment status", "Safety alerts" and "Recent daily reports" panels are now live, and pending timesheets, time off, equipment reservations and daily reports appear under Pending approvals.
- Demo data: `npm run db:seed:fieldops:local` (included in `db:seed:local`) loads a fictional fleet, two weeks of crew schedule, time off, timesheets, six daily reports, inspections, incidents, actions and toolbox talks.
- File access checkers can now be registered by several modules for the same file purpose.

### Direction change (2026-12-18): project management first
At the owner's request the app now centres on running projects and the people managing them, with workforce tools moved lower.
- **Navigation**: Projects (Dashboard, Projects, Messages, Documents, Daily Reports), then Field (Safety, Equipment), then Team (Crew Schedule, Timesheets, Employees), then Company. Messages shows an unread badge.
- **Dashboard order**: overview, project progress, pending approvals, recent messages, schedule risks and deadlines, drawing comments and revisions, daily reports, safety, activity; equipment and crew on site come last.
- **Drawings stay together as one document**: uploading a PDF keeps all of its pages in a single document (stored as one drawing set). The Drawings tab lists documents with a page count; opening one shows a single viewer with a page list and "Page 3 of 24" paging, and every markup, comment and revision tool still works per page. Uploading a revised PDF as a "new revision of an existing document" matches pages in order and adds a new revision to each page, with extra pages appended. Sheet numbers read from title blocks are kept; untitled pages are simply numbered. An "All pages" view keeps the previous sheet list.

### Phase 7 (part 1) — Messaging
- **Project conversations**: every project has a General conversation, and anyone on the project can add topics such as "Owner coordination" or "Curtain wall". Access follows project access on the server, so subcontractors only see their assigned projects.
- **Direct and group messages**: private to their members. Subcontractors can only start conversations with people who share a project with them.
- **Photos and files**: attach several photos (camera on phones, drag and drop or paste a screenshot on computers), PDFs, videos and Office files. Photos appear inline with a full-size viewer and a download of the original. Attachments must be the sender's own finished uploads, and the server only shows them to people who can read the conversation.
- **Live**: new messages appear instantly through the existing real-time room, with "who's here" presence and polling as a fallback. Unread counts per conversation and in the navigation; reading a conversation clears them.
- **Notifications**: one notification per conversation until it is read, so a busy thread doesn't flood anyone. Each person can mute a conversation.
- Edit and delete your own messages; rename groups and topics you started; drafts are kept per conversation while you move around.
- Project page has a **Messages** tab, and the dashboard has a **Recent messages** panel.
- Demo data: `npm run db:seed:messages:local` (included in `db:seed:local`) loads fictional conversations.

### Time cards upgrade (2026-12-18)
- **Live time clock**: clock in to a project and cost code, start and end breaks, switch jobs mid-day without clocking out, and clock out with a summary of paid time. A running timer and a chip in the header show you're on the clock.
- **Location stamp (optional)**: location is recorded only at clock-in and clock-out, with consent remembered per device. The distance from the job site is shown, and entries outside the company radius are flagged for review. Nothing is blocked unless an administrator requires location.
- **Crew clock** for foremen and supervisors (`timesheets.crew`): clock several people in or out at once. Each person is notified, and every crew entry is audited.
- **Overtime**: weekly overtime (default after 40 h) and optional daily overtime are calculated across each person's whole week. Regular and overtime hours appear on the time card and in approvals.
- **Cost codes**: company list managed in Settings, with an optional rule that every entry needs one.
- **Approvals**: weekly totals per person with flags (added by hand, crew entry, outside the job site, long shift) and a call button. Two exports: Payroll detail (CSV) and Job cost summary (CSV).
- **Reminders**: people still clocked in after 12 hours get a reminder, and after 16 hours their approvers do. Time is never clocked out automatically.

### Phase 7 (part 2) — Phone numbers, email and text alerts
- **Call / text / email buttons** wherever people appear: directory, project team, subcontractors, outside contacts, direct messages and time card approvals. They open the device's own phone, messages or mail app.
- **Outside contacts** on every project (owner's rep, architect, engineer, inspector, supplier…), with notes such as "call before 10 AM". Managers can edit them. Subcontractor accounts cannot see them.
- **Email and text alerts**: each person chooses Off / Important only / Everything for email and for texts, and can set a texting number. Delivery goes through Resend, Twilio or a signed company relay such as Power Automate. It is **off until an administrator configures a provider**; keys are Worker secrets only. By default only a short title and a link leave DGC One.
- **Admin outbox** listing every email or text as Sent, Failed or "Not sent – no provider", plus test sends. Kept 90 days. See `docs/EMAIL-AND-TEXT.md`.

### Phase 8 (part 1) — AI assistant
- **Assistant** page (ChatGPT, Claude or any OpenAI-compatible service such as Azure OpenAI). It has suggested prompts for PMs (weekly summary, what's behind schedule, owner update email, OAC agenda, RFI draft, 3-week look-ahead), follow-up questions and copy buttons. Each project has an "Ask assistant" button.
- **Off until an administrator turns it on**; the key is the `AI_PROVIDER_API_KEY` Worker secret.
- **Project information is sent only** when the company has authorized it AND the person ticks "Include this project's…" for that question. The briefing contains only what that person can already see, and each use is audited.
- Questions and answers are not stored; the usage log keeps only metadata. Daily limit per person. See `docs/AI-ASSISTANT.md`.

### Ease of use
- Header **New** menu (message someone, daily report, clock in/out, ask the assistant, new project), the clock chip, and a **phone bottom bar** (Home, Projects, Messages with unread badge, Time, More).

## Testing results
- 2026-12-18 (later): API suite **67/67 passing**. New tests:
  - time cards (5): overtime split; clock in with location, breaks, switch and clock out; crew clock rules; approvals flags and CSV; cost codes; reminder sent once;
  - phone/email (4): contacts permissions and subcontractor hiding; phone validation; admin-only delivery settings; real delivery through a local mock relay that checks message text is withheld;
  - AI (3): off by default, employee 403, OpenAI-compatible and Claude request formats against a local mock, no project data unless authorized and ticked, metadata-only usage log.

  Playwright runs covered the time clock (employee, crew, approvals, phone), the contacts and alert screens, the admin outbox, the assistant with a mock provider, the header tools and the phone bottom bar. No console errors.
- 2026-12-18: API suite **55/55 passing**. Two new messaging tests cover project-conversation visibility for team members and subcontractors; 404 for private groups and other projects; photo attachments (own uploads only, correct project, readable by the team and the assigned subcontractor, hidden from non-members of a direct conversation); unread counts and notifications; edit and delete of own messages only; reuse of direct conversations; who subcontractors may message; group rename rights and muting; and project topics. Playwright (two users plus iPhone size): a message from the PM appeared live for the superintendent; a photo reply showed inline for the PM and opened full size; a new direct message; the unread badge for the recipient; the project Messages tab; and uploading a 3-page PDF as one document, paging through it in one viewer, then uploading it again as revision 1 of the same document.
- API integration suite (`npm test` in `apps/api`, against `wrangler dev`): **53/53 passing**. Phase 6 adds 5 tests: equipment visibility, manager-only edits, meter readings that cannot go backwards, double check-out conflicts, check-in rights, inspection tag-out and reservation conflicts; crew scheduling permissions and overlap skipping, own-schedule view, time-off approval rules, manual time entry, overlap and future-date checks, submission locking, return-with-reason, CSV export and clock in/out; daily report versioned saves, photo validation, submitter-cannot-approve and subcontractor visibility; safety redaction, hidden anonymous reporters, anonymous injury reports refused, corrective-action workflow and closing rules; and the new dashboard sections. Phase 5 added 3 tests: server-computed distance, polyline, area and elevation results that ignore forged client values and recompute when points move; point-count and volume validation and measurement permissions; and drawing-overlay visibility, permissions and validation (bad transform, crop, pending or missing revision) with a create, edit and delete round trip. The signed-URL test now tries every alternative final character. Phase 4 added 7 tests: dataset listing and project isolation; unpublished datasets and their files hidden from viewers until published; raw-photo-only datasets awaiting processing and not publishable; other users' uploads cannot be attached; 3D annotations persisting across separate sessions with exact coordinates and camera; private-note isolation; view-only users blocked from annotating and commenting; issues always shared; geometry validation; assignee may resolve but not rewrite; 409 on stale edits; comment notifications; comment delete rights; dashboard widget; and WebSocket room auth, origin and access checks. Phase 3 added 11 tests: pending revisions hidden from view-only users, approval and rejection rules, upload permission, markups persisting across separate sessions/devices with exact geometry, private markup isolation, 409 on stale concurrent edits, author/approver edit rights and official-markup locking, input validation (bounds, style injection, unknown types, invalid assignee), carry-forward on approval, scale calibration, and WebSocket auth, origin and room-access checks. The suite covers auth, lockout, MFA, CSRF, server-side permission enforcement, project visibility, uploads and magic bytes, multipart resume and Range, the document workflow and visibility, signed URLs, restricted employee fields, and scheduled reminders.
- Web: strict TypeScript typecheck and production build pass.
- Browser walkthroughs with Playwright: login, dashboard (light and dark), projects, Gantt, mobile layout, administration, document library, upload, document detail, employee directory and profile.
- Drone viewer (Playwright with software WebGL, two users at once): the demo model, pins and labels rendered; a pin placed by the project manager appeared live for the employee; after a reload it reopened from its deep link; a comment synced to the other user; deletion, top view, the dataset panel and the dashboard widget worked; the deep-linked issue view works at iPhone size.
- Field operations (Playwright, three users plus iPhone size): dashboard, equipment list and detail, QR label, a failed pre-use inspection from the UI, crew schedule board, time off, safety lists and incident detail (restricted details hidden from an employee), daily report list and editor, a PDF export checked by rasterising it, employee clock in/out, accounting approvals, and the timesheet on a phone. Only the expected pre-login 401 appeared in the console.
- Drone measurements (Playwright, software WebGL): a distance saved through the dialog; the topsoil stockpile volume (658 m³ above an average base plane, consistent with the generated shape); a week 6 vs week 10 comparison (2,785 m³ cut, 1,014 m³ fill) with heat map; US units display; and a drawing overlay aligned by two points, whose S-101 grid lines up with the modelled columns and footings.
- Drawings (Playwright, two users at once): a rectangle and an issue drawn by one user appeared live for the other; markups were still there after a reload; a comment was posted and synced; overlay and swipe comparisons rendered; uploading a 4-page set detected all four sheet numbers and titles; the exported PDF with markups was checked by rasterizing it; the viewer works at iPhone size.

## Known issues and limitations
- Official DGC logo not received, so a placeholder mark is used (`apps/web/public/brand/`).
- Microsoft Entra ID single sign-on is not implemented yet. The configuration variables exist, and the login page shows a note when they are set.
- Malware scanning needs an external scanner: set `MALWARE_SCAN_WEBHOOK` and `MALWARE_SCAN_SECRET`. Without one, files are marked `not_scanned`.
- Drawing comparison assumes both revisions use the same sheet size and position (true for normal reissues). There is no manual alignment tool yet.
- No text search inside drawings, no OCR for scanned sheets, and sheet-to-sheet hyperlinks are not detected automatically (they can be added with the Link tool).
- Markups use a single shared layer per revision, plus private markups. Named layers are not implemented.
- 3D: very large photogrammetry meshes (several million triangles) load as a single file, so loading is limited by device memory. Tiled streaming (3D Tiles / Potree) is not implemented. Picking scans every triangle, which is acceptable for clicks but makes the hover elevation readout slower on huge meshes.
- glTF files that reference external `.bin` or texture files cannot be opened. Use the single-file `.glb` export. OBJ files display without their MTL textures.
- Georeferencing (latitude and longitude of the model origin) is stored and shown but not yet used to place models on a map. All coordinates are in the model's own frame.
- Drone volumes and comparisons are computed on the user's device, at up to 4096×4096 grid cells. Their accuracy depends on the model and on the grid size chosen. They are not a substitute for a surveyor's certified quantities.
- Overlay alignment accuracy depends on the two points picked. There is no least-squares fit with more points yet.
- Volumes and comparisons need WebGL 2 with float render targets (all current desktop and mobile browsers).
- Weather on daily reports is entered by hand until the weather module (Phase 8).
- No offline mode yet for clock-in, inspections or daily reports (Phase 9).
- Report photos must be JPEG or PNG to appear in the PDF; WebP and HEIC photos are shown in the app but skipped in the PDF.
- Email/text delivery and the AI assistant were tested only against local mock services. Real providers (Resend, Twilio, OpenAI, Anthropic) need company accounts and keys, which were not created.
- Time card overtime follows simple daily/weekly thresholds; state-specific rules (e.g. California double time, 7th-day rules) are not modelled.
- Timesheet approval is company-wide (`timesheets.approve`); per-project approvers are not implemented.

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
