# eCOA in-context screen preview and comparison

Status: design, no code yet · Owner: TM team · Last updated: 2026-12-15

## Why

TransPerfect sends Cethos GlobalLink `.txlf` files for clinical eCOA work: the
strings of an electronic questionnaire app (for example a Clinical ink
Lunexis-style screen definition in JSON), to be translated into a target such
as `mr-IN`. Since PR #34, the TM app can ingest a `.txlf` and send it back
intact. What the translator sees, though, is a flat list of strings. They do
not see which screen a string sits on, what comes before and after it, or
whether the answer options still fit beside the question.

TransPerfect's own tool for this is **GlobalLink XCompare**. Its public
description: it moves validated paper instruments and their translations into
eCOA, uses AI to find differences between the paper and electronic versions,
keeps a track-changes log, compares screenshots and exports audit reports. Its
companion **GlobalLink Strings** (formerly Applanga) captures screenshots
inside the app.

This document plans a smaller version of the same idea inside the Cethos TM
app:

1. Keep each segment's place in the source app (JSON key path, context URL).
2. Rebuild the source and target JSON and render each screen side by side,
   highlighting the segment being edited.
3. Compare screens across versions and against the validated paper PDF, keep a
   change log and export a PDF report for reviewers and clients.

> Every example in this document is synthetic. Do not commit client files,
> client screenshots or real instrument text to the repository, including as
> test fixtures.

## Current state (main @ be67139)

| Piece | File | What it does today |
|---|---|---|
| TXLF parse | `src/lib/xliff/txlf.ts` → `parseTxlf` | Calls `parseXliff(text, { skipLocked: true })`. Returns units with source, target, state and inline tags. **Ignores `<group>` attributes, `gs4tr:user-attributes`, and `<header><skl>`.** |
| TXLF export | `src/lib/jobs/txlf-export.ts`, `spliceTxlf` | Downloads the original `.txlf` from the `cat-source-files` bucket and writes targets back by seq. Units are matched by recomputing parse order. |
| Job creation | `src/lib/jobs/create.ts` | For `txlf`, builds segments and pre-targets. Writes `segments.meta.tags`; **writes no `meta.location` for txlf.** |
| JSON jobs | `src/lib/jobs/json-extraction.ts` | Plain JSON files already store `meta.location = { kind: "json", path }`. Useful precedent. |
| Image jobs | `src/lib/jobs/image-extraction.ts`, `ImagePane.tsx` | OCR via the self-hosted service. `meta.location = { kind: "image_region", … }`. The editor shows a left pane, and the active segment highlights its region. **This is the UI pattern to copy.** |
| Edit history | `segment_edits` (migration `20261126220000`) | An append-only before/after log for every segment change. **This is the base for the track-changes log.** |
| Headless browser | `package.json` → `puppeteer-core` | Already a dependency (not yet used in `src/`). It can render the PDF report. |

## How a GlobalLink TXLF carries context (synthetic example)

What we understand of the format, from files received so far. TransPerfect
should confirm the points listed under Open questions.

```xml
<xliff version="1.2" xmlns:gs4tr="http://www.gs4tr.org/schema/xliff-ext">
  <file original="ecoa_demo_screens.json" source-language="en-US" target-language="mr-IN" datatype="json">
    <header>
      <skl>
        <internal-file form="text">{
  "screens": [
    { "id": "SCR_PAIN_01",
      "title": "￼{paragraph-1-1}￼",
      "question": "￼{paragraph-2-1}￼",
      "options": [
        { "value": 0, "label": "￼{paragraph-3-1}￼" },
        { "value": 10, "label": "￼{paragraph-4-1}￼" }
      ],
      "next": "￼{paragraph-5-1}￼"
    }
  ]
}</internal-file>
      </skl>
    </header>
    <body>
      <group id="paragraph-2">
        <gs4tr:user-attributes>
          <gs4tr:attribute name="json-context">screens[0].question</gs4tr:attribute>
          <gs4tr:attribute name="context_url">https://example.invalid/preview/submissions/111/blueprints/222</gs4tr:attribute>
        </gs4tr:user-attributes>
        <trans-unit id="2-1">
          <source>How bad was your pain at its worst today?</source>
          <target state="new"/>
        </trans-unit>
      </group>
      <!-- … -->
    </body>
  </file>
</xliff>
```

Observations:

- The **skeleton** holds the original file with each translatable string
  replaced by `￼{paragraph-N-M}￼` (U+FFFC around a `{group-unit}`
  reference). `N` is the `<group>` and `M` the unit inside it. A paragraph can
  have more than one unit after segmentation, so one JSON value can equal
  `{paragraph-2-1}{paragraph-2-2}`.
- **`json-context`** is the key path of the string in the source JSON. It is
  redundant with the skeleton, but it survives edits to the skeleton and can be
  read without walking it.
- **`context_url`** points into XCompare. From the host
  (`gl-xcompare-*.transperfect.com/preview/submissions/{id}/blueprints/{id}`)
  we *infer* that a blueprint is a screen template and a submission is a
  language build. We cannot open it (it needs a TransPerfect login, and we must
  not log in to TransPerfect systems), so we store it and show it as a link.
- **Locked units** (`gs4tr:locked="true"`, `translate="no"`) still have
  placeholders in the skeleton. For preview they are filled with their source
  (or existing target) text, even though they are not segments.

## 1. Data model

### 1.1 Per segment: `segments.meta.context`

Add one optional key next to the existing `meta.tags` and `meta.location`:

```ts
// src/lib/xliff/txlf.ts (new export)
export interface TxlfContext {
  kind: "txlf";
  /** <group id>, e.g. "paragraph-2". */
  group_id: string;
  /** <trans-unit id>, e.g. "2-1". */
  unit_id: string;
  /** Skeleton placeholder this unit fills, e.g. "{paragraph-2-1}". */
  placeholder: string;
  /** gs4tr json-context attribute, verbatim: "screens[0].question". */
  json_context?: string;
  /** Parsed json_context: ["screens", 0, "question"]. Same shape as JsonPath. */
  json_path?: Array<string | number>;
  /** gs4tr context_url, verbatim. Display only; never fetched by the server. */
  context_url?: string;
  /** Screen this segment belongs to, resolved by the format renderer (§2.3). */
  screen_key?: string;
  /** Any other gs4tr:attribute name/value pairs, kept for later use. */
  attributes?: Record<string, string>;
}
```

Why `meta.context` and not `meta.location`: `location` is already a
discriminated union read by the editor (`image_region`, `json`, document
positions). A TXLF segment can need both kinds, for example a future
screenshot region from GlobalLink Strings. Keeping `context` separate avoids
widening every `location` switch.

`json_path` reuses `JsonPath` from `json-extraction.ts`, so the same
`getAt`/`setAt` helpers serve plain-JSON jobs and TXLF jobs.

### 1.2 Per job: the skeleton

The skeleton can be large (hundreds of KB for a full instrument), and it is
identical for every segment, so it should not go in each segment's meta.

- **Storage:** write `jobs/{jobId}/skeleton.json` (raw `internal-file` text,
  placeholders intact) to the `cat-source-files` bucket at job creation, beside
  the original. It can also be re-derived from the stored original `.txlf` at
  any time. Storing it separately saves re-parsing on every preview.
- **`jobs.meta.skeleton`:**
  ```json
  {
    "format": "json",              // <file datatype>, or sniffed
    "renderer": "lunexis-json",    // chosen in §2.3, may be overridden by PM
    "storage_path": "jobs/<id>/skeleton.json",
    "placeholders": 812,            // count, for an integrity check
    "sha256": "…"
  }
  ```
- **Placeholder map:** `{paragraph-N-M}` → segment seq is held implicitly by
  `meta.context.placeholder` on each segment. Locked units are not segments, so
  their source/target goes into `jobs/{jobId}/locked-units.json`
  (`placeholder → { source, target }`) to make the skeleton fully fillable.

No schema migration is needed: `segments.meta` and `jobs.meta` are already
`jsonb`. A partial index on `(job_id, (meta->'context'->>'screen_key'))` is
worth adding once screen-level queries exist (Phase 2).

### 1.3 Parser changes (`parseTxlf`)

`parseXliff` stays format-neutral. `parseTxlf` adds a second pass over the raw
text:

1. Extract `<header><skl><internal-file>` (form `text`; if `form="base64"`,
   decode). Keep it as a string; do **not** JSON-parse until preview time,
   because placeholders may sit outside string literals in other formats.
2. Walk `<group …>…</group>` blocks in order. For each, read
   `gs4tr:user-attributes` into a map, then the `trans-unit` ids inside it.
3. Attach `context` to each returned unit, using the same unit-selection rules
   as `parseXliff`/`spliceTxlf` (skip locked, skip empty source) so seq numbers
   line up. Collect locked units separately.
4. Return `{ ...XliffParseResult, skeleton, lockedUnits }`.

Tests use a synthetic fixture like the one above (under
`src/lib/xliff/__fixtures__/`) and assert three things: every non-locked
placeholder maps to exactly one segment, `json_context` parses, and
`spliceTxlf` output is byte-identical to the input when no targets change
(this guards the PR #34 round trip).

Existing TXLF jobs can be **backfilled** by re-parsing their stored original
and writing `meta.context` by seq. The seqs come from the same function, so
this is safe.

## 2. Preview

### 2.1 Fill the skeleton

```ts
// src/lib/ecoa/skeleton.ts
fillSkeleton(skeleton: string, values: Map<string /*placeholder*/, string>): string
```

- Replace each `￼{paragraph-N-M}￼` with its value, **JSON-string-escaped**
  when the placeholder sits inside a string literal (the usual case). Escape
  `"`, `\`, control characters and U+2028/2029.
- Values come from the source text (source view), the current `target_text`
  (target view), or an older version's target (compare view, §3). Empty
  targets fall back to source shown in a "not yet translated" style. The fill
  inserts a sentinel the renderer turns into that style; the sentinel is
  never exported.
- Inline tags: fill with `reinsertInlineTags(text, meta.tags).xml_inner`
  converted back to the native form (for JSON, the literal characters the
  original held). Unresolved `{N}` placeholders get a visible ⚠ marker.
- `JSON.parse` the result. A parse failure is itself a QA finding ("target
  breaks the screen file"), reported with the offending segment where
  possible.

This is pure and runs on the client: the skeleton and segment texts are
already loaded for the editor, and preview has to update on every keystroke.

### 2.2 Side-by-side view

The editor gains a **Preview** left pane for TXLF jobs, built like
`ImagePane.tsx` for image jobs:

```
┌──────────────── Preview ───────────────┐┌──── Segments ────┐
│ Screen 4 of 37  SCR_PAIN_01   ◀ ▶  ⌕   ││ 12 How bad was…  │
│ ┌──── en-US ─────┐ ┌──── mr-IN ──────┐ ││ ▸13 (active)     │
│ │ Pain today     │ │ आजची वेदना      │ ││ 14 No pain       │
│ │ How bad was …  │ │ [highlighted]   │ ││ 15 Worst pain…   │
│ │ ○ 0 No pain    │ │ ○ 0 …           │ ││                  │
│ │ ○ 10 Worst…    │ │ ○ 10 …          │ ││                  │
│ │       [Next]   │ │       [पुढे]    │ ││                  │
│ └────────────────┘ └─────────────────┘ ││                  │
│ Open in XCompare ↗ (context_url)       ││                  │
└────────────────────────────────────────┘└──────────────────┘
```

- **Active segment → screen:** focusing a row looks up
  `meta.context.screen_key`, shows that screen and highlights the element whose
  `data-placeholder` matches. Clicking an element in either column focuses its
  row. `EditorBodyClient.tsx` already lifts `active`, so the new pane reads the
  same state.
- **Live update:** the target column re-renders from the unsaved textarea
  value, debounced at about 150 ms.
- **Device frame:** a choice of phone, tablet or "provisioned device" width
  (Lunexis typically runs on a provisioned handset), with the target font
  stack for the script. For `mr-IN` that is a Devanagari font, so line breaks
  and option widths look right. Overflow (text wider or taller than its box)
  is outlined in amber.
- **Fallback:** if no renderer matches, or `JSON.parse` fails, show a
  **key/value table** per screen: JSON path | source | target. That is the MVP.
- **Who sees it:** translators, reviewers and PMs on TXLF jobs. Nothing is
  fetched from `context_url`; it is shown as a link only.

### 2.3 Pluggable renderers

```ts
// src/lib/ecoa/renderers/types.ts
export interface ScreenRenderer {
  id: string;                                   // "lunexis-json", "generic-json"
  /** Score 0..1: does this skeleton look like my format? */
  detect(parsed: unknown, meta: { filename: string; datatype?: string }): number;
  /** Split the filled document into screens, in app order. */
  screens(parsed: unknown): Array<{ key: string; title: string; path: JsonPath }>;
  /** Screen a given JSON path belongs to (used at ingest for screen_key). */
  screenOf(path: JsonPath): string | null;
  /** Render one screen. Elements carry data-placeholder for highlighting. */
  Render: React.ComponentType<{ screen: unknown; dir: "ltr" | "rtl"; lang: string; highlight?: string }>;
}
```

- **`generic-json` (MVP).** Screens are the top-level array items or object
  keys, and each string leaf is a labeled row. It works for any JSON
  skeleton.
- **`lunexis-json` (first real renderer).** It maps the Lunexis-style screen
  schema (screen id, title, question/instruction text, response type such as
  single-choice, NRS 0–10, VAS, date or free text, option labels, navigation
  buttons) to simple HTML widgets. The schema must be inferred from files we
  receive, and the renderer should **degrade per element**: unknown element
  types fall back to a labeled text row instead of breaking the screen. It
  will not be pixel-identical to the device. It is labeled "approximate
  layout" in the UI and in reports.
- Renderers are registered in `src/lib/ecoa/renderers/index.ts`. The highest
  `detect` score wins, and a PM can override it in `jobs.meta.skeleton.renderer`.
- Later renderers: Android `strings.xml` / iOS `.strings` (from GlobalLink
  Strings projects), and HTML/XML instrument formats, if other sponsors' eCOA
  vendors send them.

## 3. Compare and QC

### 3.1 Version-to-version screen diff

Sources of "previous" text, in order of availability:

1. **Previous Cethos version:** `segment_edits.before/after` gives the target
   at any point in time. A per-job "snapshot" (Phase 2) records the target set
   at each delivery: `job_snapshots(job_id, label, created_at, targets jsonb)`.
   This is a small new table, or `jobs.meta.snapshots[]` if few are needed.
2. **What GlobalLink sent:** the pre-filled `<target>` and `<alt-trans>`
   entries in the incoming `.txlf` (previous approved translation, TM
   matches). These are captured at ingest as `meta.context.incoming_target` and
   `meta.context.alt_trans[]`.
3. **A later `.txlf` for the same submission** (an update round). It is matched
   to the earlier job by `<file original>` and `json_context`, not by seq,
   because units may be added or removed.

UI: a **Compare** toggle in the Preview pane fills the target column twice
(old and new) and shows them as a word-level diff per element (`diff-match-patch`
or the `diff` package on grapheme clusters, which Indic scripts need). It also
lists changed, added and removed screens. A per-screen status (unchanged,
changed, new) drives the report.

### 3.2 Against the validated paper instrument (PDF)

eCOA translations normally have to match the **validated paper translation**
word for word, apart from agreed migration changes (for example "tick the box"
becoming "tap"). Plan:

1. The PM attaches the paper PDF (source and/or target language) to the job as
   a **reference file**, stored in the job's bucket folder and listed in
   `jobs.meta.references[]`. There is no reference-file feature yet:
   `src/lib/jobs/reference.ts` only generates job numbers.
2. Run it through the existing OCR path (`extractImageBuffer` in
   `image-extraction.ts`, the self-hosted service, which has no third-party AI
   and so is safe under the job's AI switch). This gives text regions with
   page and box.
3. **Align** each eCOA segment to its best paper region: normalize
   (NFC, whitespace, punctuation, digits in native and Latin script), then
   fuzzy-match within the expected item order. Output per segment: `exact`,
   `minor` (punctuation/whitespace only), `differs` (with diff) or `not found`.
4. Show it as a third column, "Paper", with a crop of the PDF region. This
   reuses `ImagePane`'s region rendering.
5. A reviewer marks each `differs` as **accepted migration change** (with a
   reason picked from a list: modality, layout, instruction wording, other) or
   **error**. That decision is logged (§3.3).

Risk: OCR quality for Devanagari and other Indic scripts on scanned paper. A
born-digital PDF should use its text layer directly (`pdfjs`) rather than OCR.
Results stay advisory: a human decides.

Phase 4 option: an LLM-assisted "is this difference a legitimate migration
change?" hint, behind the existing third-party AI switch
(`20261119120000_third_party_ai_switch.sql`). It is off by default for
clinical sponsors.

### 3.3 Track-changes log

Extend `segment_edits` rather than invent a new log:

- Every target change is already recorded (who, role, before, after, time).
- Add `action` values `paper_accept`, `paper_reject` and `compare_note` for the
  QC decisions above, with the reason in `after.reason`. This needs a migration
  to widen the `check` constraint.
- **Per-screen view:** group the log by `meta.context.screen_key` to show "what
  changed on this screen, by whom, and why".
- Append-only stays as it is (the trigger blocks UPDATE/DELETE), which is what
  an ISO 17100 / 21 CFR Part 11-adjacent audit trail needs. (We are not claiming
  Part 11 compliance; see open questions.)

### 3.4 Exportable PDF report

`/api/jobs/[jobId]/ecoa-report` produces a PDF for reviewers and the client:

- Cover: job, instrument and file name, language pair, versions compared,
  renderer used ("approximate layout, not a device screenshot"), and the
  generated-at time and user.
- Per screen: source | target (| previous) | (paper crop), changed elements
  highlighted, and findings (overflow, untranslated, differs from paper with
  the decision).
- Appendix: the change log for the job (from `segment_edits`) and a summary
  table of the counts (screens changed, paper differences accepted or
  rejected).

Rendering: the report page is a server route rendered with the same React
renderers, printed with **`puppeteer-core`** (already in `package.json`) using
a serverless Chromium build. If that is too heavy on our hosting, fall back to
generating HTML on the server and printing it client-side
(`window.print()` with print CSS). Pick between the two in Phase 3 after a
spike. Store generated reports in the bucket under `jobs/{jobId}/reports/`,
with their hash written to the log.

## 4. Phased plan

Estimates assume one developer who knows the codebase. "d" means focused
developer-days and includes tests.

| Phase | Scope | Est. |
|---|---|---|
| **0. Fixture and spike** | Build a synthetic TXLF fixture (no client text) that copies the real structure: groups, user-attributes, skeleton, locked units, multi-unit paragraphs. Confirm the placeholder grammar against 2–3 real files locally, without committing them. | 1 d |
| **1. MVP: context + skeleton fill + text preview** | `parseTxlf` reads `json-context`/`context_url`/skeleton → `meta.context`, `jobs.meta.skeleton`, skeleton and locked units in storage. Backfill script for existing TXLF jobs. `fillSkeleton` + `generic-json` key/value preview pane (source \| target per JSON key, grouped by screen, active-row highlight, live update). "Open in XCompare" link. JSON-validity QA check. Round-trip regression test for `spliceTxlf`. | 5–7 d |
| **2. Lunexis-style renderer** | `lunexis-json` renderer with device frame, script-aware fonts, overflow detection, click-to-focus both ways, renderer override for PMs, `screen_key` index. Snapshots per delivery. Version compare (previous Cethos snapshot / incoming GlobalLink target) with word diff. | 8–10 d |
| **3. QC and report** | Paper PDF reference: text layer or OCR, alignment, Paper column, accept/reject decisions in `segment_edits`. Per-screen change log view. PDF report (puppeteer spike first). | 10–12 d |
| **4. Later** | Update-round matching across `.txlf` versions by `json_context`; LLM migration-change hint behind the AI switch; more renderers (mobile string files); import of GlobalLink Strings screenshots if TransPerfect can share them. | t.b.d. |

The MVP (Phase 1) is useful on its own: the translator sees each string with
its key path and neighbours on the same screen, which removes most "where is
this used?" queries to the PM.

## 5. Risks

- **The schema is guessed.** The Lunexis-style renderer is reverse-engineered
  from sample files. Mitigations: degrade per element, label the layout
  "approximate", and keep the generic fallback always available.
- **Client data.** Skeletons hold the full instrument, which is sponsor
  confidential and often copyrighted (licensed COA instruments). They stay in
  the private bucket under the existing job RLS, never go into fixtures or
  logs, and never go to third-party AI unless the job's switch allows it.
- **Round-trip safety.** Parser changes must not move seq numbering. A
  regression test asserts parse order equals `spliceTxlf` order on the
  fixtures.
- **Performance.** Large instruments (1,000+ strings) need preview built per
  screen, not for the whole document, and a memoized skeleton parse.

## 6. Open questions for TransPerfect

1. **Placeholder grammar.** Is `￼{paragraph-N-M}￼` the only form? Are there
   other kinds (for example `{tag-…}`, or placeholders outside string
   literals)? Is the skeleton ever `form="base64"` or split across several
   `<internal-file>`s?
2. **`gs4tr:user-attributes`.** What is the full list of attribute names we
   may see (beyond `json-context` and `context_url`)? Is `json-context` always
   present for JSON files, and what is its exact path syntax (dots and
   brackets, escaping of keys containing `.`)?
3. **XCompare access.** Can vendors get read-only preview access, or a
   screenshot export per blueprint, instead of rebuilding screens ourselves?
   What do *submission* and *blueprint* mean in XCompare, so that we stop
   guessing?
4. **GlobalLink Strings screenshots.** Can screenshots or element bounding
   boxes captured in the app be attached to the TXLF (or sent alongside),
   keyed by string id?
5. **Schema documentation.** Can Clinical ink (through TransPerfect) share the
   Lunexis screen-definition schema, or a style guide with character limits per
   element type?
6. **Paper reference.** Will the validated paper translation (PDF) be supplied
   per language, and is a list of approved migration changes available per
   instrument?
7. **Update rounds.** When an instrument is revised, does a new `.txlf` keep
   the same `group`/`unit` ids and `json-context` for unchanged strings?
8. **State and edit stamps.** Is the `gs4tr:seginfo` and
   `state="needs-review-translation"` we write on export (PR #34) what XCompare
   expects for vendor-modified units, or should vendor review use another
   state?
9. **Audit expectations.** What does TransPerfect (or the sponsor) need from a
   vendor's change log and report: format, fields, signatures? Is
   21 CFR Part 11 compliance expected of vendor tools, or only of XCompare?
10. **Character limits.** Are max-length constraints carried anywhere in the
    TXLF (for example `maxwidth`/`size-unit` on units), so that overflow can be
    checked exactly instead of by rendering?
