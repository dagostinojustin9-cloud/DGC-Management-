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
| 4 | Drone 3D viewer, 3D annotations | **Complete** |
| 5 | Drone measurements, comparisons, drawing overlays | Complete |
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

## Testing results
- API integration suite (`npm test` in `apps/api`, against `wrangler dev`): **48/48 passing**. Phase 5 adds 3 tests: server-computed distance, polyline, area and elevation results that ignore forged client values and recompute when points move; point-count and volume validation and measurement permissions; and drawing-overlay visibility, permissions and validation (bad transform, crop, pending or missing revision) with a create, edit and delete round trip. The signed-URL test now tries every alternative final character. Phase 4 added 7 tests: dataset listing and project isolation; unpublished datasets and their files hidden from viewers until published; raw-photo-only datasets awaiting processing and not publishable; other users' uploads cannot be attached; 3D annotations persisting across separate sessions with exact coordinates and camera; private-note isolation; view-only users blocked from annotating and commenting; issues always shared; geometry validation; assignee may resolve but not rewrite; 409 on stale edits; comment notifications; comment delete rights; dashboard widget; and WebSocket room auth, origin and access checks. Phase 3 added 11 tests: pending revisions hidden from view-only users, approval and rejection rules, upload permission, markups persisting across separate sessions/devices with exact geometry, private markup isolation, 409 on stale concurrent edits, author/approver edit rights and official-markup locking, input validation (bounds, style injection, unknown types, invalid assignee), carry-forward on approval, scale calibration, and WebSocket auth, origin and room-access checks. The suite covers auth, lockout, MFA, CSRF, server-side permission enforcement, project visibility, uploads and magic bytes, multipart resume and Range, the document workflow and visibility, signed URLs, restricted employee fields, and scheduled reminders.
- Web: strict TypeScript typecheck and production build pass.
- Browser walkthroughs with Playwright: login, dashboard (light and dark), projects, Gantt, mobile layout, administration, document library, upload, document detail, employee directory and profile.
- Drone viewer (Playwright with software WebGL, two users at once): the demo model, pins and labels rendered; a pin placed by the project manager appeared live for the employee; after a reload it reopened from its deep link; a comment synced to the other user; deletion, top view, the dataset panel and the dashboard widget worked; the deep-linked issue view works at iPhone size.
- Drone measurements (Playwright, software WebGL): a distance saved through the dialog; the topsoil stockpile volume (658 m³ above an average base plane, consistent with the generated shape); a week 6 vs week 10 comparison (2,785 m³ cut, 1,014 m³ fill) with heat map; US units display; and a drawing overlay aligned by two points, whose S-101 grid lines up with the modelled columns and footings.
- Drawings (Playwright, two users at once): a rectangle and an issue drawn by one user appeared live for the other; markups were still there after a reload; a comment was posted and synced; overlay and swipe comparisons rendered; uploading a 4-page set detected all four sheet numbers and titles; the exported PDF with markups was checked by rasterizing it; the viewer works at iPhone size.

## Known issues and limitations
- **GitHub push is blocked** (403: the Claude GitHub App has no access to the repository). All work is committed on the local branch `claude/amazing-tesla-b0ov9z`. To fix this, install the Claude GitHub App on the repository or reconnect GitHub in claude.ai settings.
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
