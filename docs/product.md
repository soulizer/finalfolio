# FinalFolio product and architecture

## 1. What FinalFolio is

FinalFolio turns a set of photos into a multi-page folio that can be edited,
saved, shared as a read-only turn.js book, and exported as PDF or JPG.

Public surfaces:

- `/` — editorial homepage with a live folio preview.
- `/auth` — sign in, sign up, verification, password reset, terms gate.
- `/editor/:projectId?` — the live folio editor.
- `/account` — self-service projects, uploads, templates, preferences, settings.
- `/admin` — operations console (users, projects, uploads, events, storage, AI).
- `/project/:shareId` — public reader.
- `/terms`, `/privacy` — legal pages.

## 2. Roles and auth

- Anonymous users can open the editor, but saving/sharing requires an account.
- The shared site header shows the signed-in account's primary identity
  (username, falling back to email) as a link to the account page beside Sign
  out; works chooser, account console, admin console and editor Account panel
  use the same identity helper.
- The first verified account becomes the initial administrator.
- Sessions use a hashed session ID in an HttpOnly cookie; the server stores only
  hashes of session and email action tokens.
- Login is rate-limited per IP and per identifier. Password reset and email
  verification use single-use tokens.
- Admin accounts can manage users, projects, uploads, object storage, site copy,
  templates and AI providers.

## 3. Editor and project model

A project (`ProjectState`) contains:

- `title`, `subtitle`, `issue`, `frameRadius`, optional `fonts`
- `assets` (library items) and ordered `pages`
- a share record (`enabled`, `id`, `path`, timestamps)

Each page is a template (`cover`, `essay`, `folio`, `bleed`, `grid`, `diptych`,
`contrast`, `panorama`, `mosaic`, `triptych`, `band`, `plate`, `overlay`,
`poster`, `cameo`, `stack`, `feature`, `contact`, `strip`, `quintet`, `hexa`,
or a saved custom layout)
plus theme, copy, slot
assignments and crops. New templates follow the same slot/field-capacity
contract, so the AI planner, preflight and export handle them like the
originals. Every frame gutter on a page resolves from one token
(`--page-rail-gap`), and every schematic in the picker resolves from its own
single drawing model: the schematic is one SVG built from the real 178 × 248mm
content canvas (16mm side margins, 26mm top offset), with one shared copy scale
and one soft overlay scrim, so horizontal and vertical spacing match inside a
page *and* inside its thumbnail.

Opening `/editor` shows a works chooser instead of an anonymous draft: the
user continues a saved folio, branches from a copy, resumes the local draft
stored in this browser, or starts a new one. Saved works show their first page,
public/private state, update date and public view count; a public work asks
before editing the live link and offers "edit a copy" as the safe path.
`/editor/new` is the actual editor for a fresh folio, so deep links and tests
keep working. Public visits are counted on the share record.

The right rail carries the whole project: the Project card (title, optional
details, start/AI/templates, save/new, undo/redo), then Style and output
(typography, corners, export and share together), then Account. The left rail
keeps only the sequence and saved templates.

The Project card groups its controls — **start** (Start from photos, Lay out
with AI, Project templates), **keep** (Save, New draft) and **history**
(Undo/Redo) — and the sequence opens the layout dialog. Share sits in the Style
and output panel beside Export, with regenerate/disable under `…`.

Menus use one shared `MenuButton`: trigger-aligned, outside-click/Escape close,
real menu roles. The old project "more actions" menu is gone — duplicate,
archive and save-template are plain visible buttons — and share keeps a menu for
the secondary actions only. Subtitle/folio mark sit under the project title as
an optional disclosure, and image corners join the typography as base style.

URL import is multiline: paste one image link per line, blank lines and
duplicates are ignored, and a partial failure keeps only the failed links in
the field for a retry.

Fields across the app use the inset label pattern (`.field`, `.guided-field`):
the caption sits inside the control box and the input/select/textarea inside is
borderless.

Layout choice is a focused dialog rather than a permanent panel: the layout
action sits in the selected page's own action row (colour, duplicate, move,
delete), so it always acts on that page. The dialog opens already filtered to
that page's photo capacity, previews every built-in or saved layout, and
commits with **Insert above**, **Insert below** or **Replace this page**. Project
templates live in the same place — one **Project templates** button on the
project panel opens the starter packs — and the share link sits with the
project, with regenerate/disable folded into a `…` menu.

Copy sits in at most two bands per page — a header (kicker/title, deck on the
right) and a footer caption band — instead of floating beside individual
frames. Titles scale with the sheet (`6cqw`, cover `9cqw`), not the browser
viewport, so a half-width column still sets six to eight characters per line
instead of three. Header rows give the title 1.7 shares and the deck 1; overlay
and text-over-image cards (Plate, Overlay, Poster, Cameo, Bleed) are wide
enough for the same rhythm. Overlay sets the masthead over the top of the
photo, Poster centres the statement over the lower half, and Cameo adds an
inset frame beside copy laid on the hero image.

Spacing follows print rules: frames keep a 4mm gutter (`--page-rail-gap`),
while any copy that meets an image keeps a full line (`--page-text-gap: 6mm`).
Where copy sits beside a frame and the page would otherwise feel lopsided —
Essay, Contrast, Stack — it lives in a paper-tinted panel with its own padding,
so the text zone reads as a deliberate block and never touches the photo. The
schematics mirror all three: the Plate overlay, the tinted copy panels and the
wider text gap. Stagger (`contact`) is four equal frames in two columns whose tops and
bottoms line up, split at opposite heights (a square facing a tall frame) so the
run steps without breaking the page edge; Quintet (`quintet`) is two wide
frames over three, and Hexa (`hexa`) is a six-up three-by-two sheet. Mosaic,
Band and Stack follow the same two-band rule.

Editing rules:

- Photos are uploaded to the library, then assigned to page slots.
- Text is edited directly on the page; crop/fit is adjusted on the canvas.
- Custom layouts are created from a page's current geometry and can be renamed,
  duplicated and deleted.
- Drafts autosave; `rev` + `409` prevents silent overwrite from a second tab.
  When the browser goes offline the status line explains that edits are kept
  locally, and a save that failed during the outage retries automatically on
  the browser `online` event. Classic editor undo/redo accepts Ctrl/Cmd+Z,
  Ctrl/Cmd+Shift+Z and Ctrl+Y outside text fields.
- The account **Default page tone** preference applies to brand-new untouched
  drafts (never overwriting edits or existing folios) and project template
  packs inherit the selected page's theme; the account overview lists the tone.
- Explicit sign-out clears every local draft (classic draft, all guided-studio
  draft keys and cached guest uploads in IndexedDB), so a shared browser cannot
  resume the previous account's unsaved work. A failed sign-out on the homepage
  shows an error instead of pretending the session ended.
- Template packs keep the selected page's tone when replacing or inserting
  pages instead of resetting them to warm beige.
- Deleting a folio removes it from account/admin lists immediately, invalidates
  its editor and share URL, and revalidates any editor tab restored from cache.
- Export and screen preview share `MagazinePreview`, so pages look consistent.
- The public reader, account strip and admin strip use the same renderer and the
  same project fonts.

Limits (server-configurable): 48 pages, 50 assets, 24 files per upload, 25 MB
per file.

### Guided studio (photo-first entry)

A brand-new `/editor` draft opens on the guided studio instead of the preset
six-page skeleton. It is a **full-screen workspace**, not a modal: the photo
library and the layout result share one screen. Two steps:
**Photos & layout → Copy & style**.

- **Photos & layout**: a single screen with the library on the left, the
  matching containers below it, and **Arranged pages** on the right. Adding
  photos is the first control row: a primary **Upload photos** button, an
  **Import from URL** button and a one-line format hint; the same files can be
  dropped onto the photo grid (a dashed drop target covers it while dragging).
  UnAlbum photos are copied into the library first and show an importing state;
  a selected photo still copying already counts towards the selected total and
  drives the layout recommendations (a layout picked during the copy lands as
  soon as the photo is ready). **Load more UnAlbum photos** sits in the same
  row as Upload / Import from URL and never stretches full width.
  A click selects a photo, a second click removes it (no modifier needed),
  Shift selects a range and the rubber band works too. Selecting photos updates
  the recommended layouts immediately — there is no "continue to layout" step
  and no second selection pass.
- **There is no cover object.** The first arranged page *is* the cover, so a
  fresh sequence simply puts the opening layout (Cover for one photo, Panorama
  for two) at the top of the recommendations; no photo is marked "as cover" and
  no extra page is created or removed.
- Selecting N photos shows the containers that hold exactly N; selections above
  four become combination cards whose pages render side by side in one box.
  Choosing one appends pages to Arranged pages in reading order. Every arranged
  page is a
  single card with its number (`01`, `02`, …) in the top-left, the template
  schematic aligned with its real photo thumbnails, and one control row holding
  **Swap template** (same-count layouts first, other layouts after — fewer
  slots drop the extra photos, more slots stay open), **Swap photos**
  (re-pick that page's photos from the set) and the chapter name stored as
  `page.section`. The swap buttons read as pressed while their picker is open,
  and the expanded picker scrolls itself into view.
  Dragging the handle is a **live sort**: as the pointer crosses another card's
  midpoint the pages reorder immediately, so the gap that opens is exactly where
  the page will land when released; the card being dragged keeps a dashed,
  faded outline. `↑` / `↓` do the same thing from the keyboard, because reading
  order is export order; the ends are disabled so a page cannot move off the
  list.
  Photos carry a landscape/portrait marker and, once a page holds them, fold
  into a collapsed **Used photos (n)** tray (it collapses again whenever a new
  photo is placed). Expanding it keeps them selectable for reuse: clicking one
  stages it for another page instead of deleting it from the page it is
  already on, and deselecting only clears the staging set. Selected tiles carry
  a stronger translucent ink veil, an inner light ring and the check badge.
  The recommended layouts are ranked by how well their frame orientations fit
  the staged photos. Unplaced photos and background imports never block
  Continue, and the footer says how many are left. "Arrange the rest" builds a
  TF-IDF keyword profile per photo from its AI tags, description (including CJK
  character bigrams), tone, orientation and aspect ratio, tries several
  similarity-ordered clusterings, and scores page-size/layout choices with a
  dynamic program: orientation fit picks the template, page similarity keeps
  related scenes together, a fresh sequence can open on a spacious cover, and
  consecutive pages penalise repeating the same template or density while
  five/six-photo grids are de-prioritised. Six portraits become a varied
  cover + diptych + triptych rhythm instead of a single hexa grid; photos with
  shared AI scene tags stay on the same pages.
- **Copy & style**: pages flow as a row-major masonry of cards (each keeps its
  natural height, numbered in reading order, all separated by the same
  `--guided-gutter`) inside a single vertical scroller — no horizontal
  scrollbar. Focusing a field scrolls it to the middle of the pane.
  Every card shows its template icon and square photo thumbnails at one height,
  can swap template/photos again, change its paper background with the shared
  colour picker ("Background color", swatches + apply to all) and carries a
  status pill (`Not written`, `AI draft`, `Edited`) with no extra left border.
  Labels sit to the left of the control, not above it. **Clear sample copy**
  (left of Write with AI) empties every copy field, disappears, and keeps the
  pages `Not written`. **Corner radius** for the whole folio is adjustable at
  the bottom of the step, and the step is named **Copy & style**.
- **Write with AI** (or per-page "Regenerate copy") posts to
  `/api/ai/copy`, grounded in the page's photos and the folio brief;
  everything stays editable before finishing. Every AI entry button carries a
  slim conic pastel prismatic rim with a quiet lavender-pink halo; inputs filled
  by AI keep the same thin prismatic edge until the user edits that field,
  which removes it. Edits made while the model
  is still writing win for those fields (others still receive the AI text) and
  the unused AI wording is remembered: clicking **Regenerate copy** applies
  that earlier AI draft instead of calling the model again. Copy is text-only: each photo is
  described by the AI **when it is selected**, the description is stored in
  IndexedDB keyed by the asset and copied onto the asset record (so it is saved
  with the folio and survives reloads/devices), and the copy request carries
  only those descriptions/tags plus the page geometry. No pixels are sent at the copy
  stage, so a 12-page write is a single fast text call. If a photo reached the
  copy step before its description finished, the panel says
  `Describing photos n/m…` and waits for it; the button is **Cancel**-able and
  the existing text is untouched. A failed run prints its real reason in the step
  footer instead of reverting to an idle button with nothing said.
- **Copy survives navigation**: each copy page carries a signature of its
  template plus which photo sits in which frame. Going back to *Photos & layout*
  and returning rebuilds only the pages whose layout actually changed, so a
  finished draft keeps its text, its `AI draft`/`Edited` status and its edited
  fields. Template, photo and background changes made in *Copy & style* are
  written back to the studio plan, so both steps always agree. Every studio
  change is also saved to a local guided draft and restored after a reload;
  step tabs, Back, Exit and Finish never wait for uploads/imports/AI jobs.
- Both the library and the recommendation panel filter by orientation
  (all / landscape / portrait / square).
- The header carries **Undo / Redo** (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z; typing
  bursts coalesce so one undo restores the text from before the burst), **Preview**,
  **Start from a template** and **Exit**. Preview opens a modal rendering every
  real page with the chosen layout, copy, paper theme and corner radius using
  the same `MagazinePreview` as the editor/export. **Start from a template**
  switches to the classic template-first flow and opens the template pack
  picker right away.
- Failed uploads stay visible as a **“1 photo did not upload”** notice with
  **Retry**; retried photos join the selection when they finish. A restored
  local guided draft announces **Restored your saved draft.**
- On a phone the studio is one flowing column: step tabs keep their labels, the
  photo library gets a fixed 320 px window, and the recommendations and arranged
  pages stack below it in reading order.
- Recommendations share one card: single layouts show one schematic, multi-page
  combinations keep the same card height and add one schematic per page, with
  the card widening instead. Nothing is boxed differently by page count.
- Arranged pages reorder three ways with one visual language: a drag handle in
  the card header (with a drop line), the chevron buttons, and Alt/Meta +
  ArrowUp/Down on the focused handle. Page order is export order.
- Guests see a sign-in reminder in the editor and in the guided studio (with
  the choice to continue as a guest); AI copy and AI layout stay locked until
  sign-in, and background photo analysis is gated on a session. Uploads are
  capped at 50 photos.
- Finishing does not reset the studio, so the editor can reopen the guided pages
  (the project card's guided entry) and adjust them; closing the tab with unsaved
  work now triggers the browser's leave confirmation. The project card puts
  "From photos" / "Guided studio" and "AI layout" on one equal-width row, with
  Project templates full-width below.
- Finishing replaces the project pages, merges newly created assets, and resets
  the studio. "Start from a template" remembers `finalfolio-editor-entry=classic`
  for the browser; the project card keeps the photo-first entry.

Layout matching is O(n): `suggestCombinations` builds a few greedy/balanced
page splits instead of enumerating every composition, so a 24-photo selection
answers instantly. Rubber-band selection measures the tiles once per drag and
paints the rectangle from a ref inside `requestAnimationFrame`, so dragging
never re-renders the photo grid.

The classic editor also filters layouts by photo count, so the same
"how many photos does this page hold" logic is available without the studio.

The public homepage runs one narrative: hero with a live render preview and
three product facts, one short editorial note, a single how-it-works section
(four steps plus three trust notes), the workflow demo, the positioning band
and the closing CTA. Repeated benefit sections were removed, and the demo's
canvas/copy now fit inside its frame instead of overlapping.

## 4. Sharing and export

- Share links are read-only and can be enabled/disabled per project.
- **Save keeps a new folio private.** Sharing an unsaved folio asks **Save this
  folio before sharing?**; **Save and share** creates the project and its public
  link in one atomic action. **Share project** on an already-saved private folio
  saves pending edits before publishing, so the live link matches the editor.
- **Copy public link** and **Open shared** flush pending edits first;
  **Regenerate** confirms first and warns that the old link stops working
  immediately. Share failures stay visible inside the share panel with a
  **Try again** action instead of disappearing into the status line.
- Guests clicking Save or Share are prompted to sign in (keeping the current
  URL as `next`), instead of a silent no-op; the works chooser's classic entry
  is **New folio**, opening the full editor with its six-page starter sequence.
- Public payload includes the folio, its assets, frame radius, fonts and the
  owner's username (never the owner's email).
- **Link previews are per-folio**: the server injects `<title>`, description,
  canonical URL, Open Graph and Twitter card metadata into `/project/:shareId`
  (with the owner's username, page count and subtitle), plus a 1200 × 630 JPEG
  cover generated once from the first placed photo and served at
  `/project/:shareId/cover.jpg`. Shared folios carry `noindex` so personal
  photos stay out of search engines; unavailable links get an explicit
  “not available” title and no image. The homepage has its own default OG tags
  and `/robots.txt` keeps the editor, account, admin and API out of crawlers.
- **The reader is a complete place to land**: viewers can **Copy link** (desktop
  sidebar, fullscreen controls and mobile details sheet), jump straight to any
  page with **Go to page**, and both guests and signed-in visitors get a way
  back (**Back to FinalFolio**, plus **Make my folio** / **Open editor**).
  A transient load failure shows **Try again** and retries without leaving the
  page; keyboard arrows, Home/End and mobile swipes still work. Phones get a
  **Fullscreen** button in the reader controls; browsers without the element
  fullscreen API (iPhone Safari) use the same fixed `.is-fullscreen` overlay
  with Escape support and locked page scroll. The cover URL in social metadata
  carries the folio's `updatedAt` version so changing the cover refreshes
  cached previews.
- Copy buttons in the editor, account console and reader share one clipboard
  helper with a hidden-textarea fallback for browsers where
  `navigator.clipboard` is unavailable or rejects.
- PDF export uses pdf-lib and the print renderer; JPG export supports a page ZIP
  or a stitched image (guarded against canvas limits).
- Export Center runs preflight checks (page count, binding margin) before output
  and closes on Escape when no export is running.
- `PublicIssuePayload` intentionally excludes account and storage internals.
- Every `/api` response defaults to `Cache-Control: no-store` so session-bound
  payloads never linger in browser or intermediary caches (the UnAlbum preview
  route can still override for its signed proxy image).

## 5. Uploads and object storage

Two upload paths end in the same asset record:

1. **Direct** when object storage is enabled:
   `POST /api/uploads/presign` → browser `PUT` → `POST /api/uploads/complete`.
   The server verifies size/content type, downloads the original, creates local
   variants, then mirrors them to the bucket in the background.
2. **Proxy fallback** when object storage is disabled:
   `POST /api/uploads` stores the file locally; variant generation is concurrency
   capped; mirroring (if configured later) never rolls the upload back.

Delivery state is tracked in a sync index. Failed mirrors can be retried from
the gallery. Object-storage config/secrets and the sync index are memoised in
process with explicit invalidation on writes.

Upload validation: JPEG/PNG/WebP/AVIF/GIF magic bytes, size limits, generated
preview/thumb variants. URL import additionally re-checks redirects and blocks
private origins.

Photographs upload four at a time. Each file has its own queue row
(`Queued / Optimizing / Uploading / Added / failed reason`), and a file that
fails does not stop the others. When a batch ends with failures the library
keeps those files and shows **1 photo did not upload. · Retry**, so a failed
upload is a retry button rather than a message that disappears with the
progress panel. Resumable/chunked uploads are still not implemented; a retry
re-sends the file from the start.

### Loading placeholders

Every mirrored upload carries a **ThumbHash** of its thumbnail, fetched from
Bitiful CoreIX (`<public thumb url>?fmt=thumbhash`) while the mirror is written
and stored in the sync index. The browser decodes it to a tiny PNG with no
network round trip and paints it blurred behind the real photo, so tiles and
page frames never flash an empty grey box or a broken image while a file loads.
`npm run uploads:backfill-thumbhashes` fills hashes for uploads mirrored before
this existed; a missing hash only loses the preview, never the upload.

## 6. AI arrangement (experimental)

Entry points are marked **Experimental / 实验功能**.

- Signed-in users select up to 50 photos (library, device upload, URL import,
  UnAlbum) and receive three folio plans.
- `POST /api/ai/copy` is the non-experimental companion used by the guided
  studio: it writes the copy for pages the user already laid out, one job per
  batch (or per page for "Rewrite"), grounded in each page's photos and the folio
  brief, and clamped to the template's field limits. Each photo is sent as the
  description/tags written when it was selected, never as a bare placeholder and
  never as pixels (the server still accepts an image for other clients, but the
  guided studio does not send one); the default folio subtitle and starter page
  titles are not sent at all. Copy that talks about the layout ("这一页", "排版", "几张照片",
  "接下来") is rejected: the model gets one correction round while budget
  remains, and any remaining offending sentence is dropped instead of shipped.
- **Copy sees the actual layout.** Every page in a copy request carries its
  template id, its real image boxes in millimetres (`{ slot, w, h, share }`
  taken from the 178 × 248 mm content canvas) and the frame each photo sits in.
  The prompt renders a 【每页版面】 block: frame geometry per page, how much of
  the page the image area covers, a shape phrase (tall / wide / square), and a
  `field ≤ N 字` budget per field from the measured template table plus the
  global page limits. The server then clamps each returned field to
  `min(global, template)` at a sentence boundary, never below 60 % of the
  budget, so copy fits the page it was written for instead of being cut mid-word
  by CSS.
- Copy runs as a polled job (`202` + `jobId` at `/api/ai/copy`,
  `GET /api/ai/copy/:jobId`). The previous synchronous request could outlive
  Cloudflare's ~100 s proxy limit; the 524 that came back carried no body, which
  is exactly the "very slow, then an error with no message" report. The client
  shows page count and elapsed seconds, offers Cancel, and surfaces the job's
  error text in the step footer.
- **Adjust instead of restart**: when the project already has pages, the arrange
  dialog opens on the project's own photos and asks what the run may touch —
  *The existing layout* (keep pages, change only what is ticked) or *The
  selected photos* (rebuild) — with `Photo order` / `Layout` / `Copy text`
  scopes (all ticked by default, at least one required). The request carries
  `existing` (per page: template + photo names), `mode` (`adjust` / `rebuild`)
  and `scope`; the prompt instructs the model to preserve working pages and
  change only the ticked dimensions.
- Admin owns the provider pool, ordering, connection tests, default prompt,
  global switch, per-user total/daily limits and per-request photo cap.
- Generation is a background job (`202` + `jobId`, polling) so long requests do
  not hit proxy timeouts.
- Providers stream; first-content 90 s, idle 60 s, total budget configurable
  (default 180 s, hard cap 280 s).
- Hedged retries move through the enabled pool; invalid output triggers one
  self-correction retry on the same provider.
- Fast mode (default) analyses each selected photo once, stores a profile
  (description, scene/style/colour tags, subject box, aspect) in IndexedDB, and
  reuses it. The first run analyses in small batches with progress; later runs
  send the cached profile instead of re-sending the pixels. If analysis fails,
  that photo falls back to its thumbnail.
- New uploads are analysed in the background (one batch at a time, only while
  the tab is visible, stopped when the server says the account may not), so the
  first layout of a fresh upload already has profiles. "Re-analyse selected
  photos" clears the cached read of the current selection and analyses it
  again when a photo looks wrong.
- Without a profile, small JPEG thumbnails are sent as visual ground truth.
  Existing analysis (for example UnAlbum imports) is auxiliary context only,
  because it can be incomplete or belong to a different photo.
- Each image is labelled immediately before its thumbnail (index, name,
  dimensions, orientation) so page copy can be tied to the right photo.
- The prompt includes a measured template blueprint: each frame's slot, aspect
  ratio and each text field's character capacity. Each page must return a
  `frames` array with `{ slot, assetIndex, crop: { x, y, scale } }`.
- The model chooses crop position and zoom so the subject survives the frame.
  Wide photos are rejected in very tall frames (essay, diptych, triptych,
  mosaic lead); portrait photos are rejected in panorama frames. Crop scale is
  normally 1-2 and never above 4.
- Page count is not fixed: the model decides the rhythm from the photos and is
  only asked to prefer an even count. Openings, closings and chapter openings
  must carry more weight than the pages between them.
- The model may choose the typography from the bundled CJK font ids; body and
  caption text should stay on readable serif/sans/default faces.
- Each page's title/copy must describe only the photos assigned to that page,
  including how multiple photos on one page relate. Unused selected photos are
  appended as dedicated filler pages by the client instead of failing the plan.
- The client never injects leftover photos into pages the model already wrote
  copy for; missing photos get dedicated filler pages instead, so existing copy
  stays matched to its images.
- Plans are validated against built-in templates/themes and clamped to the
  selected assets. A plan with no page titles is rejected; a single missing
  title is filled with a contextual fallback instead of burning a retry.
- Generated plans stay in the dialog session when it is closed, including after
  a plan has been applied. Reopening **Lay out with AI** shows the same plans so
  the user can choose another one; a new generation starts only when the user
  explicitly changes style or regenerates.
- Filler pages added to use leftover photos or reach an even count use a
  contextual plan-title + role label, never "Untitled page" or template filler
  copy.
- Nothing changes in the editor until the user applies a plan.
- API keys are stored server-side in `data/ai/config.json` (`0600`); admin
  responses expose only `hasApiKey` and a masked hint.
- New uploads go directly to object storage when configured; stored uploads
  prefer remote variants. Every historical upload is mirrored (254/254).
- Analysis has its own rate budget separate from layout requests, so a
  background pre-analysis pass can never spend the quota a generation needs.
- Fingerprinted assets under `/assets/` are cached for 30 days; Caddy gzips
  responses and Cloudflare serves them from edge cache. The AI cache stores only local thumbnails/profiles,
  never the original files.
- CJK fonts are served whole; they are not subset, because subsetting dropped
  glyphs such as 「橘」. Every stack includes CJK fallbacks, and the selected
  project fonts are warmed in the background without blocking rendering.

Residual risks: keys are not encrypted at rest yet; output quality still needs a
human review; quotas have no recharge flow.

## 7. UnAlbum integration

Hidden until configured. FinalFolio implements OAuth 2.1 authorization code +
PKCE (S256), single-use state, token refresh, per-user bindings and idempotent
imports (`unalbumId`).

Endpoints:

- `GET /api/unalbum/status`
- `POST /api/unalbum/authorize` (bind an existing account)
- `POST /api/unalbum/login` (sign in with UnAlbum)
- `GET /api/unalbum/callback`
- `POST /api/unalbum/unbind`
- `GET /api/unalbum/photos`
- `POST /api/unalbum/import`
- `GET /api/unalbum/thumb/:photoId` (server-side preview proxy)

Published UnAlbum photos appear inline in the media library; one click imports
the photo, keeps upstream AI analysis and (when a frame is selected) places it
immediately. Imports are de-duplicated by `unalbumId`.

Sign-in resolves the account by UnAlbum's account id first, then by email, and
only then creates one. The address is optional: when UnAlbum shares no email,
FinalFolio still creates a verified account with a random local password, using
the UnAlbum username as its primary identity when one is shared. Account and admin views show
"No email address" instead of an empty value, and password reset or email
verification never apply to those accounts — they sign in through UnAlbum.
Binding an existing account records the UnAlbum id too, so a later sign-in
still finds it if UnAlbum stops sharing the address it was created with.

Configuration:

```env
FINALFOLIO_UNALBUM_BASE_URL=https://unalbum.com
FINALFOLIO_UNALBUM_CLIENT_ID=<client id>
FINALFOLIO_UNALBUM_CLIENT_SECRET=<optional for a public PKCE client>
FINALFOLIO_UNALBUM_SCOPES=profile email photos.read
FINALFOLIO_UNALBUM_REDIRECT_URI=https://finalfolio.com/api/unalbum/callback
FINALFOLIO_UNALBUM_STORAGE_ORIGINS=https://storage.unalbum.com
```

## 8. Data and privacy

- Data root defaults to `/data` in Docker.
- JSON records: users, sessions, projects, uploads, events, preferences,
  templates, site config, AI config/usage, UnAlbum bindings.
- File permissions: `0600` records, `0700` directories; the container runs as
  UID 1000.
- Deleting a folio deletes photos no other folio references; shared-library
  assets remain.
- Event logs are capped and pruned after the retention window (default 30 days).
- Object-storage and AI secrets live in server-side config files, never in the
  client bundle.
- Public payloads expose only what the reader needs (including owner username,
  not email).

## 9. Stack

- React 19 + TypeScript + Vite; lazy routes; plain CSS.
- Express 5 API; JSON file store; multer uploads; sharp/ffmpeg-style variant
  service; optional AWS SDK for S3-compatible storage.
- turn.js + jQuery only on the public reader.
- Playwright for end-to-end; `validate:mvp` for source/build/API assertions.
- Docker Compose behind Caddy Docker Proxy.
