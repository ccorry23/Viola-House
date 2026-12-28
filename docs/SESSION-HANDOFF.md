# Viola House — Session Handoff

_Last updated: 2026-09-11_

## What this is
**Viola House** — a picture-book studio web app for Craig's wife: write a story →
split into pages → AI-illustrate → export print-ready KDP PDFs.

- **Live:** https://viola-house.vercel.app (public, no login unless cloud sync is enabled)
- **Code:** `C:\dev\storybook` · GitHub: https://github.com/ccorry23/Viola-House
- **Stack:** Next.js 16 + TS + Tailwind v4 + Dexie/IndexedDB (local-first) + pdf-lib/fontkit + Google Gemini (images + text)
- **Dev:** `npm run dev` (PowerShell).
- **Deploy:** the GitHub repo is now **connected to Vercel** (project `viola-house`,
  production branch `main`), so **merging a PR to `main` auto-deploys to production** —
  no CLI needed. Production domain: `storybook-one-xi.vercel.app`. (Manual fallback
  still works: `npx vercel --prod` from a logged-in clone, account ccorry23.)

## ▶ RIGHT NOW — the one thing to finish
The book **"I Didn't Win Today"** (author: Craig Corry) is uploaded and sitting in
**KDP's Print Previewer**. The final visual polish (seamless text fade) was just deployed.

To ship it:
1. Open the app; if the "✨ A new version is ready" banner shows, tap it (or Ctrl+Shift+R).
2. **Publish → Generate print files** → download BOTH PDFs fresh (delete old downloads first).
3. In KDP, re-upload the new Interior + Cover PDFs.
4. Print Previewer → check pages (untick "Guides") → **Approve**.

## Just added (this session)
- **Direct picture upload** (`/api/upload/<token>?page=N|cover|back_cover`):
  for agents whose pictures are local files (Grok's bot). `add_picture` with
  `image_url: "upload"` (or none, or after a bad link) returns a curl command
  with a signed link (`lib/connector/uploadToken.ts`: HMAC with the connector
  key, one book, 3 hours; never contains the key). Raw body, PUT or form file.
  Shared checks/saving in `lib/connector/savePicture.ts`. No new tool name, so
  clients with a cached tool list can use it without reconnecting.
- **Connector pictures (`add_picture`)**: any MCP client (Claude, Grok) can send
  a finished picture for a page / the cover / the back cover as a direct https
  link. The server downloads it (`lib/connector/fetchImage.ts`: https only,
  public addresses only incl. after redirects, PNG/JPEG/WebP/GIF by magic
  bytes, ≤4 MB), stores it in Upstash (`viola:pictures` hash + `viola:pic:<id>`
  base64; a newer picture for the same spot replaces a waiting one). Viola's
  pickup fetches each via POST `/api/inbox/picture`, places it with undo
  history (`setPageImageWithHistory` 'upload' / `setBookCoverWithHistory` /
  `backCoverImage`) and acks it through `/api/inbox` (`ack.pictures`).
- **Picture rules for silly books, animals and shot variety** (`lib/images/
  prompt.ts`): SAFE_BEHAVIOUR allows gentle, clearly make-believe gags the
  story calls for (a dog driving a school bus); ANATOMY covers animal/creature
  characters (natural shape, leg/wing/tail count, same size and markings as
  their reference); new SHOT_VARIETY asks for a mix of close-up/medium/wide
  shots and angles (skipped when the page has a scene composition note). The
  after-painting check (`buildCheckPrompt`) was aligned so it doesn't flag the
  gags and does flag animal body mistakes.
- **Claude connector ("Books from Claude")**: a remote MCP server at
  `/api/mcp/<VIOLA_CONNECTOR_KEY>` (hand-rolled stateless Streamable HTTP,
  JSON responses; tools create_book, update_book, list_books, get_book,
  delete_book) writes to an online inbox in Upstash Redis (`lib/connector/
  store.ts`, REST, env `KV_REST_API_URL/TOKEN` or `UPSTASH_REDIS_REST_*`).
  Viola polls `/api/inbox` (POST, keyed) every minute (`ClaudeInbox` in the
  layout): new books become locked-page books (`bookFromIncoming`: pages joined
  by blank lines so each is one page), Claude's changes are applied (page text
  only when no page has a picture), and a library summary is reported back so
  list_books can show it. The book id is kept, so update_book works after
  pickup. Setup panel: `ClaudePanel` on the library page (key stored in the
  `viola-folder` settings DB; the setup key is persisted as soon as it's made).
- **Books folder on this computer** (`lib/folder/library.ts`, Chrome/Edge File
  System Access): "Keep your books on this computer" panel on the library page
  (`FolderPanel`). The author picks a folder; every book is saved as
  `books/<Title> (<id8>)/book.json` + `assets/<sha>.png` (Blobs anywhere in the
  Book/Page records are swapped for `{"$file": …}` refs, content-addressed so
  unchanged pictures aren't rewritten; unused ones are pruned) + `story.txt`.
  `FolderBackup` (in the layout) auto-saves changed books every 30 s and when
  the tab is hidden, and calls `navigator.storage.persist()`. "Restore from
  folder" adds missing books and replaces older browser copies. The folder
  handle lives in a separate tiny IndexedDB (`viola-folder`). Deleted books stay
  in the folder (and Restore would bring them back).
- **Look-ahead continuity** (FLOW_VERSION 3): the story read now returns a
  per-page `state` (how each character is at that moment — asleep in bed with a
  sock on his head) read against the LATER pages too, so an earlier page of a
  scene doesn't show the dog awake when the next page says he's asleep.
  `storyContext(flow, i, texts)` adds `state` and `ahead` (up to
  `LOOK_AHEAD_PAGES` = 3 following pages' text, plan and state, stopping where
  the scene changes); `continuityClause` puts them in the
  page prompt and in the after-painting check (`continuity` on mode `check`), so
  auto-fix repaints a contradicting picture. Existing books are re-read once
  automatically (hand-edited flows keep their scenes but still get the following
  pages' text). The look-ahead only applies to characters in the picture, and
  later reveals may be hidden/in shadow rather than shown early.
- **Stable setting names on re-read** (FLOW_VERSION 4): the story read is told
  the book's existing place names and `snapSetting` maps a reworded setting
  ("Lucy's cozy bedroom") back to the known one, so a re-read doesn't cut scenes
  off from their locked room look (`placeKey`) and clothes (`sceneKey`).
- **Lettered cover title** (`book.paintedTitle`): a "✨ Letter the title into the
  cover art" checkbox on the Illustrate cover card. When on, the cover is painted
  with big bubbly title lettering (`titleLettering` / `BASE_STYLE_LETTERED_COVER`
  in `lib/images/prompt.ts`), then read back by the vision model
  (`checkCoverTitle`, objects route mode `title`) for spelling, extra words and
  distance from the trim edges; up to 2 repaints with a targeted emphasis
  (`paintLetteredCover`). Turning it on switches off the typed title overlay;
  page prompts get `IGNORE_COVER_TITLE`, and refining the cover keeps the title
  (`keepTitle`).
- **Clothes locked per scene** (`book.sceneOutfits`, `SceneOutfit` keyed by
  `sceneKey(scene)` = place key + first page, so it survives a story re-read):
  the first page painted in a scene has each character's outfit written down
  by the vision model (`/api/objects` `outfits`: garments, colours, patterns,
  footwear, accessories) — via `adoptPlaceReference` → `adoptSceneOutfit`. If
  that page's picture changes, it re-describes (unless `edited`). Every other
  page of the scene gets `outfitClause` ("CLOTHING IS LOCKED… don't add,
  remove or swap any piece, or change a colour/pattern, unless THIS page's text
  says they change") plus the reference picture (skipped when it duplicates the
  previous-page or place picture). The check flags clothing that differs.
  Story flow panel: "Clothes locked for this scene" (editable) + "Take the
  clothes from a page…".
- **Places are a closed list (no new objects)**: the place description now
  also returns `items` — everything visible in the place (furniture, toys,
  books, plants, wall art, props) with colour and position — saved as
  `Place.items`. `placeClause` adds a STRICT rule: the place contains ONLY
  those things; nothing new unless THIS page's text brings it in (then only
  that); nothing removed or swapped. The previous-page reference got the same
  "no new objects" rule. The check flags any new noticeable object not in the
  list/reference that the text didn't bring in. Story flow panel shows the
  list ("Only these things appear here"), editable one per line (`edited`).
  Also fixed: the place section could show a duplicate layout box after the
  layout arrived (now remounts the whole section on change).
- **Places keep their look; objects keep size, position and texture**:
  - `book.places` (`Place`: name = scene setting, locked `layout` text,
    reference `image`, `fromPage`, `edited`). The first page painted in a
    place becomes its look (`adoptPlaceReference`, hooked into every page
    save: paint, accept, upload, undo, fix-all); the vision model writes the
    layout from that picture (`/api/objects` `place`). If that page's picture
    later changes, the place follows it. Scenes are matched to places by
    `placeKey(setting)`, so returning to a room later reuses its look.
  - Each page in a place carries `placeClause` (reference image after the
    previous page + "keep layout exactly…" + layout text); the place image is
    skipped when it's the page's own old picture or the same as the previous
    page. The check gets the place too and flags moved/missing furniture,
    changed wall/floor colours or textures, or wrong sizes.
  - Story flow panel: per place (first scene using it) shows the look, an
    editable layout (`edited` → never overwritten), "Use a different page as
    the look…" and Upload; later scenes say "Same place as scene N".
  - `OBJECT_BASELINE_RULES` + the object scan now lock size *next to the
    characters*, texture, and position within the setting for things that
    don't move.
- **Tap any picture to see it large** (`ImageZoom.tsx`: `ZoomableImage` +
  `ImageLightbox`): the cover (full and collapsed), every page picture, and
  both review screens (pages and cover). In a review, either picture opens
  Now and New side by side, large. Close with Esc, a tap, or Close.
- **Review buttons under their pictures**: page and cover reviews now put
  "Keep the old one" under *Now* (left) and "✓ Use the new one" under *New*
  (right) — it used to be the other way round, which was confusing.
- **No more fences blocking the slide**: the safety rule's "grown-up nearby
  around … heights" seemed to make the AI fence off the top of slide stairs.
  `SAFE_BEHAVIOUR` now drops "heights" and says play equipment, doors and
  paths stay usable (no fence/gate/railing across the way into a slide; side
  railings fine); the check flags a blocked entrance.
- **Fix on all its pages** (Story objects card → "🔧 Fix something about it on
  all its pages (N)"; `fixObjectOnAllPages`): describe how it should look,
  and every AI picture showing that object is edited (refine, not repaint;
  uploads skipped; each keeps Undo; ~7¢ each, confirmed first). Optionally
  appends the text to the object's locked description. Pages fixed together
  don't trigger each other's "page before changed" warning.
- **Fix options when a picture still fails the check**: the review screen
  ("Do you like this new one? ⚠ Still needs a fix") now offers **✏️ Edit just
  that part** (refine the new picture with only the fix — keeps everything
  else, often best for one wrong object) and **🔧 Repaint with the fix** (one
  focused repaint), plus Use/Keep. The page card's flag box offers the same
  two. The check now also stores what each problem needs (`ObjectCheck.fixes`)
  and those are what get sent.
- **Recurring characters, scene clothing, text area, repaint warning** (story
  read v2, `FLOW_VERSION = 2`; books on an older, unedited flow are re-read
  automatically once):
  1. **Side characters:** the flow read also lists recurring characters with a
     lockable description; any not already in "Your characters" are added as
     `suggested` (removed names go to `book.dismissedCast`). The cast panel
     offers "🎨 Make their pictures (N × ~7¢)" for everyone without a picture.
     With a flow, each page carries only the cast in its picture
     (`castForPage`, from `flow.pages[i].characters` + names in the text).
  2. **Clothes follow the scene:** scenes have optional `clothing` ("Max in
     blue pajamas"), editable in the Story flow panel; the cast rule now locks
     face/hair/skin/body and the usual outfit *unless* the scene says
     otherwise; same clothes within a scene. The check flags clearly wrong
     clothes.
  3. **Faces out of the text area:** faces must be in the upper three
     quarters; the bottom quarter stays calm (text is printed there). The
     check flags a main character's face in the bottom quarter.
  5. **Repaint warning:** pages store `imageAt` and, when painted from the
     previous same-scene page, `paintedWithPrevAt`. If that previous page is
     repainted later, the card shows "Page N was repainted after this picture
     was made" with "Repaint to match" / "It still matches".
- **Story flow — pictures follow the story** (Illustrate tab → *Story flow*;
  `StoryFlowPanel.tsx`, `lib/objects/flow.ts`, `/api/objects` `flow`). Pages
  used to be painted from their own text only, so "Max told Dad about the
  slide" (at home) put Max back at the park. Now, right after the object scan
  (`scanStory`), the text model reads the WHOLE story in order and returns
  scenes (setting, time, characters, summary, pages) plus, per page, what the
  picture should show and which story objects are physically in it
  (`book.storyFlow`). Each page prompt gets a STORY FLOW paragraph (scene N of
  M, setting/time, who's there, previous page, what to show, "do NOT show"
  the book's other places), the previous page's picture as a reference when
  it's the same scene (same room/light/clothes), and "use the cover ONLY for
  style/characters, not its background". With a flow, objects come from the
  flow (mentioned-only objects stay out); the check also flags a picture set
  in the wrong place. Author can edit a scene's place/time, move a page to
  another scene, or start a new scene at a page ("Wrong place?" on each page
  card); an edited flow (`edited: true`) is never overwritten automatically,
  only by "Read the story flow again".
- **Picture quality rules (1–6)** in `lib/images/prompt.ts` and the check in
  `lib/objects/prompts.ts`: no stray writing/signatures/watermarks/logos/brands
  or other franchises' characters (`NO_STRAY_MARKS`); correct anatomy, five
  digits per hand (`ANATOMY`); the right cast — everyone the text says is
  present, each named character exactly once, no extra prominent figures — and
  the time of day/season/weather the text states (`SCENE_MATCHES_TEXT`); the
  expression must MATCH the feeling (in `CHARACTER_FRAMING`); safe behaviour
  (`SAFE_BEHAVIOUR`). Pages get all of them; the cover gets anatomy, safety and
  no-logos; character portraits get anatomy and no-writing; "Suggest a change"
  is left alone. The after-painting check flags the same things (only clear
  problems; "when unsure, let it pass") and auto-fix/Fix it handle them.
- **Characters must be visible, faces readable**: every page prompt now has a
  `CHARACTER_FRAMING` rule (whole head/face in frame, not from behind or hidden,
  expression readable, show the feeling; scene notes take priority). The
  after-painting check (`/api/objects` `check`) now runs on EVERY AI page, not
  only pages with story objects, and also flags a named character whose face is
  cut off/hidden/turned away/too small (`pageCharacters` passes the cast names
  the page mentions; scenery pages skip it). Auto-fix and Fix it work the same.
  Badge wording is now "✓ Check passed" / "⚠ Needs a fix"; every AI page
  without a check offers "Check this page".
- **Story object consistency** (Illustrate tab → *Story objects & places*;
  `StoryObjectsPanel.tsx`, `lib/objects/{match,prompts,client}.ts`,
  `/api/objects`). Recurring props/places (the spiral tube slide, the treehouse)
  now get the same treatment as characters:
  - **Auto registry:** whenever the page texts or cover change (signature in
    `book.objectScan`), the text model scans manuscript + cover (`detect`) and
    returns objects with a locked description, optional must-not rules, page
    numbers, aliases and a cover bounding box. `mergeScan` folds it in without
    overwriting reviewed entries; new ones are `suggested` (used immediately,
    author confirms/edits/merges/deletes; deleted names go to
    `book.dismissedObjects` so they don't come back).
  - **Reference pictures:** auto-cropped from the cover via the box; or "Pick
    from a picture" (drag a box on the cover/any page) or upload. Undo kept.
  - **Prompt injection:** `objectsForPage` (name/alias match in page text + scene
    note, or the scan's page list while current) → each page request carries the
    locked descriptions, must-nots, baseline rules (`OBJECT_BASELINE_RULES`, plus
    a cover rule on every page) and object pictures after cover+cast (max 10
    refs). Refine ("Suggest a change") also carries them.
  - **Check after painting:** `paintPageWithChecks` → `/api/objects` `check`
    (vision) → on a flag, repaint with the failed rules stressed, up to 2 times
    (`book.autoFixObjects`, default on). Result saved as `page.objectCheck`
    (badge ✓/⚠ on the page, issue list, **Fix it** = one focused attempt for
    review, **It's fine**). Old pictures get "Check this page".
  - **Compare N pages** strip per object; per-page **Scene notes**
    (`page.sceneNote`) go into that page's prompt.
  - Reference pictures sent to Gemini are now compacted to JPEG ≤1024px
    (`compactImage`) so multi-reference requests stay under Vercel's ~4.5 MB
    body limit (cover still sent as-is).
  - Not built: carrying the registry over to another book in a series.
- **Keyword variant assistant** (Publish tab → listing helper → Keywords;
  `KeywordVariants.tsx`, pure logic in `lib/listing/variants.ts`). Suggests how
  shoppers might type the title that Amazon may not match — apostrophe removed
  ("didnt"), contraction spelled out ("did not"), possessive dropped, hyphens,
  &/and, numbers ↔ words — plus rule-based typos of distinctive title words and
  long theme words from the other boxes (e.g. "sportmanship"), as checkboxes
  (typos unticked by default). Because Amazon matches words across title +
  subtitle + all keyword boxes, each variant is reduced to the words it ADDS and
  those are tucked into SPARE ROOM of the existing boxes (`placeVariants`:
  all together in the roomiest box, else word by word, and only leftovers get a
  new box), so they normally cost no keyword slot; variants that add nothing
  are shown as "already covered". Saved on the book:
  `listing.keywords[].variantSuffix` marks words appended to a box (stripped
  and re-placed on update), `listing.keywords[].variant` marks an overflow box,
  `listing.acceptedVariants` keeps the ticks, `listing.subtitle` is the subtitle
  in use. The keyword list now counts boxes against KDP's 7, warns when over,
  labels boxes that "add nothing new" (safest to drop), and supports Remove /
  + Add a box / typing keywords without AI. AI "Redo" re-places the variant words.
- **KDP cover rejection fix ("text too close to the edges", needs ≥0.375")**:
  (1) byline bug — `drawBandText` (and the plain-cover branch + eBook cover)
  placed a small line under a big title using the *title's* size, dropping the
  author name ~¼" low (Rosie's was 0.18" from the edge). Rows now use their own
  size. (2) Cover text safe zone widened to `COVER_TEXT_SAFE_IN` = 0.375"
  inside the TRIM (was 0.25"), so the outline halo can't cross 0.375" whichever
  edge KDP measures. Re-rendered Rosie: all text ≥0.55" from the file edge.
- **Back cover picture moved to the Illustrate tab**, as its own card right
  under the front-cover card (`BackCoverImagePicker` now renders a full card).
  The Publish tab keeps the back-cover *description* and shows a link
  ("Choose one / Change it on the Illustrate tab") via `onGoToIllustrate`.
- **Kindle eBook files + steps** (Publish tab → *Kindle eBook (optional)*;
  `EbookPanel.tsx`, `lib/ebook/`). KDP no longer takes fixed-layout EPUB for
  picture books; the supported route is a PDF opened in Amazon's free **Kindle
  Create** (Windows/Mac) → exported `.kpf` → uploaded to KDP, plus a separate
  cover JPEG. So "Make eBook files" produces: `…-ebook.pdf` (via
  `buildInteriorPdf({ format: 'ebook' })`: exact trim size, no bleed, no blank
  padding, art at 1800 px long side to keep the per-MB delivery fee down) and
  `…-ebook-cover.jpg` (`renderEbookCover`: same art + title band as the print
  front cover, canvas-drawn at 2560 px long side in the book's own shape, sRGB).
  Steps on the Publish tab and a new **Part 9** in `/guide` walk through Kindle
  Create, "+ Create eBook" from the paperback row, no ISBN, 35%/70% royalty.
  Verified headless: 8.5×8.5 and 7×10 → correct page sizes, no padding, cover
  2560×2560 / 1792×2560.
- **Amazon listing helper now saves its results** (`ListingHelper.tsx`): the
  description, subtitles and keywords are stored on the book (`book.listing`,
  merged per part via `patchListing` in `dexie.ts`), so they're still there after
  leaving the page. Each is editable in place (description textarea, subtitle and
  keyword inputs with a live x/50 counter; edits save on blur), and the button
  becomes **↻ Redo**, which asks before replacing saved/edited copy. Local-only
  like `blurb` (not part of the Supabase sync payload).
- **Story-page shading back to its original strength**: on pages with darker
  art, the pool behind the white story text is back to the pre-Sep-11 level
  (blend 0.8, plateau ×0.72) — the author found the denser pool made the
  interior too dark. The thicker text outline from that change stays. Covers
  keep the stronger pool (`computeBandStyle(..., darkPool: 'soft' | 'strong')`;
  interior passes `'soft'`). Bright-art pages (light wash + dark text) unchanged.
- **Lighter back-cover shading**: the scrim behind the blurb on an illustrated
  back cover is now a *pool* — it fades in above the text, holds behind it, and
  fades back out below the last line (`BandStyle.fadeOut` in `textband.ts`), so
  the bottom of the art (the barcode strip) is no longer darkened. The pool is
  also a bit lighter than interior pages (plateau capped at 0.6). Text can't move
  lower — the bottom 1.6" is reserved for KDP's barcode. Interior pages unchanged.
- **Hardcover option** (Publish tab → *Binding*: Paperback / Hardcover). Stored
  per book as `book.binding` (+ optional `book.hardcoverSpineIn`). KDP hardcover
  rules live in `lib/kdp/constants.ts` (`HARDCOVER_*`, `hardcoverBlockers`,
  `paddedPageCount`): **75–550 pages, 7″×10″ only** (of our sizes), white paper,
  case laminate. Cover file wraps **0.51″** past each outer trim (vs 0.125″ bleed)
  and text/barcode stay **0.4″** clear of the spine hinge; front art is now sized
  to the cover's own front panel inside `cover.ts`. Safeguards: requirements box
  up front; **hard stops** (wrong trim, >550 pages) disable the button and are
  re-checked in `exportBook`; books under 75 pages get padded with blanks only
  after the author ticks "I understand N blank pages will be added" (re-asked if
  the page count changes); Pages tab warns when a hardcover book is short. Spine
  width: we couldn't verify KDP's hardcover formula, so the author pastes it from
  KDP's cover calculator (estimate used until then; the full cover size is shown
  to cross-check). Files download as `…-hardcover-interior.pdf` / `-cover.pdf`.
  Verified with headless renders: 7×10 @76 pages → 15.52″×11.02″ cover, text
  clear of hinge + wrap; paperback geometry unchanged.
- **Back cover image is now FULL-BLEED with layered text** (`cover.ts`): when a
  back-cover image is set, it fills the whole back panel and the blurb is layered
  over it using the same treatment as the interior pages — a soft scrim baked into
  the art pixels (KDP-safe, opaque, adaptive light/dark) + halo text — instead of
  the old small vignette on a coloured panel. Blurb stays above the ~1.6" barcode
  strip; no image ⇒ plain coloured panel with centred blurb (unchanged). Cover
  builder now takes `backImageBlob` (raw Blob) and cover-fits + bakes it itself
  (reuses `upscaleToImage`/`computeBandStyle`/`bakeScrim`/`drawBandText`). Verified
  with a real headless cover render.
- **Amazon A+ marketing image generator** (spec #2, v1) — `MarketingSlide` on the
  Publish tab + `lib/marketing/slide.ts` (canvas renderer). Produces a **1940×600**
  A+ "Image & Text Overlay" banner in two layouts (**text over picture** /
  **text beside picture**) from a chosen illustration (cover/page/upload) + a
  headline and up to 3 benefit lines. Live preview, **Download** (JPEG ~0.92,
  well under A+'s 3 MB), and an **"✨ Suggest from my story"** button (new
  `benefits` write mode — content-safe: no pricing/time-sensitive words per A+
  rules). Verified both layouts with a real headless render. Uses the "VH
  Fraunces"/"VH Nunito" @font-face families for canvas text.
  _Still open from the spec: 600×600 trio tiles (#2b), the back-cover-style
  marketing slide (#3), and the batch/zip export (#4). Destination is A+ Content's
  "From the Publisher" section — KDP has no self-serve image carousel._
- **AI "Write it for me" for the back cover** (new `backcover` write mode +
  `MARKETER_SYSTEM`): a button by the Publish-tab "Back cover description" box
  generates a warm hook plus a short **"Along the way, children learn to:"**
  bullet list (3 concrete lessons drawn only from the manuscript), and saves it
  to `book.blurb`. The back-cover renderer now **honours line breaks** (blank
  line = paragraph gap, one bullet per line), so the list prints as a list
  instead of a run-on paragraph. Verified the list layout with a real cover
  render; the AI call reuses the existing `/api/write` path (needs GEMINI_API_KEY,
  set in prod).
- **Designed print back cover** (`src/lib/pdf/cover.ts` + a `blurb` field on the
  Book): the back panel of the wrap PDF now prints the book's **description/blurb**
  (centered, wrapped, matched to the cover background) instead of being blank. The
  whole bottom strip (~1.6") is left clear for KDP's auto-added barcode. Entered
  via a **"Back cover description"** box on the Publish tab; the Listing Helper's
  generated Amazon description has a **"Use on back cover"** button that saves it
  into `book.blurb` (so it stops evaporating). Empty blurb = plain back cover
  (unchanged). Verified with a real headless cover render + mupdf raster.
- **Back cover image** (`book.backCoverImage` + `BackCoverImagePicker`): an
  optional illustration printed above the blurb — pick the cover art or any page
  image, or upload one. Flattened to an opaque JPEG at export (KDP-safe),
  contain-fit as a vignette; bottom stays clear for the barcode. Verified via a
  headless render with an image.
  _(First slice of the Back Cover + Marketing Assets spec. Still open: benefit /
  marketing slides + batch export — pending confirmation of the real Amazon upload
  path, since KDP has no self-serve image carousel; extra images go via A+ Content.)_
- **Edit page wording on the Pages tab** (`src/components/book/PagesPhase.tsx`):
  every page card has an "✏️ Edit text" button (works locked or unlocked) that
  opens an inline textarea. Saving rebuilds the manuscript from the page blocks
  (edited page swapped in, pages separated by blank lines) and recomputes the
  break offsets, then — when locked — refreshes the concrete Page records used by
  export, **preserving each page's illustration** (a wording tweak no longer drops
  the art). Verified the rebuild round-trips with no page merges/splits.
- **Top-of-page art inset** (`src/lib/pdf/upscale.ts` + `TOP_ART_INSET_IN` in
  `kdp/constants.ts`): every page and the cover now push illustration content
  down ~3/8" from the top trim, and the freed top strip is filled with colour
  bled up from the art's own top edge (a gentle ~4% vertical squash, so nothing
  — title or bottom byline — is cropped). Still full-bleed (no white border);
  applied at export time, so **re-exporting any existing book picks it up** (no
  regeneration needed). Tune the amount via `TOP_ART_INSET_IN`. Verified with a
  real headless export + mupdf raster (top marker moves down under a seamless
  colour bleed, bottom marker preserved, story-text band intact).
- **Print-safe framing in the image generator** (`src/lib/images/prompt.ts`): the
  page and cover prompts now tell the model to keep important content — faces, key
  objects, and any title/lettering — inside the central safe area (~middle 88%),
  clear of the edges that get trimmed, while still bleeding the art to the edges
  (no white borders — KDP requires full bleed). Interior prompts also ask for a
  calmer lower strip where the story text sits. Applies to all newly generated
  covers/pages going forward; it does not change already-generated art (regenerate
  a page/cover to apply it).
- **Body-font picker** (Publish tab): the author now chooses the story-text font
  from a curated set of four — **Nunito** (default, rounded sans), **Fraunces**
  (storybook serif), **Andika** (new-reader letterforms — single-story a/g), and
  **Comic Neue** (playful). Stored per book as `book.bodyFont`; titles/cover still
  use the Fraunces display font. Fonts are subset-embedded into both PDFs
  (verified: all four embed + rasterize cleanly via mupdf). New TTFs live in
  `public/fonts/` and an in-app preview swatch uses the same files.
- **Stronger story-text contrast** so white text stays readable in Amazon's
  Print Previewer (it renders pages dimmer/downsampled than a normal PDF viewer,
  which was washing out the thin outline): the outline behind the text is now a
  full, thicker two-ring stroke, and the scrim pool behind white text (on dark
  art) is a bit more opaque. The seamless top fade is unchanged — the scrim still
  ramps from 0 alpha at its top edge. Verified with a real headless export +
  mupdf raster, including an emulated dim/downsample of Amazon's previewer.
  **⇒ Re-export the book to pick these up** (same re-download/re-upload steps below).

## Recently fixed (why KDP was rejecting)
- **The real cause was file size:** the interior embedded each page as a lossless **PNG**
  at 300 DPI → ~368 MB for 28 pages, which KDP couldn't process. Fixed by embedding the
  illustrations as **JPEG** (q0.9) — same look, ~15–30 MB instead of 368 MB.
- **Text "box" → seamless fade:** the readable band behind the story text is now
  composited **into the picture's own pixels** (soft gradient, adapts light/dark to the art),
  so it melts into the illustration with no hard edge — while the file stays fully **opaque/flat**
  (no PDF transparency) and small. Verified on real exports with mupdf.
- Earlier: switched PDFs to a classic xref table (not compressed object streams) for
  broad print-pipeline compatibility.

## Other things that are DONE and live
- **AI illustration works** (Gemini quota bug resolved on Google's side). Cover-first flow:
  make the cover, then illustrate pages to match it.
- **Cast / character references:** name + reference image per recurring character, fed into
  every page so a character not on the cover stays consistent.
- **Per-image controls:** Keep / Suggest-a-change / Start-over, with side-by-side preview + Undo (pages AND cover).
- **Write-tab AI helper:** ideas / draft / continue / rewrite / **Review & Suggest** (constructive feedback on the manuscript).
- **Publish-tab "Amazon listing helper":** generates a product **Description**, 4 **Subtitle** options,
  and 7 strategic **Keywords** (with a "who it targets" note each) — all copy-paste-ready for KDP.
- **Author name field + two cover toggles** ("Show title on cover" / "Show author on cover") on the Publish tab.
- **Editable book title** — click the title in the top header on any tab to rename.
- **Set Page Count** (Pages tab): target a page count; balances the story keeping paragraphs together.
- **Export progress bar** on the Publish tab (export takes ~a minute).
- **Auto-update:** a "new version ready — refresh" banner appears when a new build is deployed
  (and auto-refreshes on return), so future updates reach the app without manual hard-refresh.
- **KDP walkthrough guide** at `/guide` (large-type, step-by-step, for a first-time elderly publisher).

## Open / not started
1. **Cross-device cloud sync (Supabase)** — fully BUILT (magic-link login + pull/merge, text/structure only),
   but **inert until a Supabase project is created** and its URL + anon key are added to Vercel.
   Craig hit the free-tier 2-project limit and needs to **upgrade Supabase** first; paused until then.
2. Books are **device-local** until (1) is enabled — a book started on the desktop won't appear on the phone.
3. Cover art from the AI can bake its own title text into the image; the app can't edit those pixels
   (that's why we added the "show title/author on cover" toggles).

## Handy operational notes
- Local dev server runs on **port 3006** (Craig's) — a 2nd instance auto-uses **3007**.
- The in-app browser preview on this machine can't screenshot/composite reliably; verify PDFs with
  **mupdf** (in `node_modules`, ESM `import * as mupdf from 'mupdf'`) — open, count pages, check bounds, rasterize.
- Full detailed history is in Claude's memory: `memory/storybook-kdp-app.md`.
