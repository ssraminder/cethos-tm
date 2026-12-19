# Cethos CAT — Project Manager Training Guide

You're the air-traffic controller. Translators do the linguistic work; you
keep jobs flowing, watch deadlines, and step in when QA finds something.

> **Audience:** users with the `pm` role. Admins also see PM pages and can
> do everything in this guide.

## Contents

1. [Signing in](#signing-in)
2. [The PM shell](#the-pm-shell)
3. [Dashboard](#dashboard)
4. [Projects](#projects)
5. [Jobs list](#jobs-list)
6. [Job detail — the workhorse page](#job-detail--the-workhorse-page)
7. [Creating a job manually](#creating-a-job-manually)
8. [File formats and round-trip export](#file-formats-and-round-trip-export)
9. [eCOA migrations](#ecoa-migrations)
10. [QA and the Deliver pipeline](#qa-and-the-deliver-pipeline)
11. [Translators](#translators)
12. [Concordance](#concordance)
13. [Reports](#reports)
14. [Common workflows](#common-workflows)

---

## Signing in

![PM sign-in](/training/pm/00-sign-in.png)

Sign-in is OTP-only. Enter your email at `/sign-in`, we email a 6-digit
code via Mailgun, and you enter it at `/verify`. There is no password.
The OTP expires in 10 minutes. After verifying, you land on the PM
dashboard.

If your email domain isn't yet receiving Mailgun mail, an admin can issue
you a known OTP via `node scripts/issue-test-otp.cjs <your-email> 111111`
(see the admin guide).

---

## The PM shell

The sidebar: **Dashboard**, **Projects**, **Jobs**, **Create job**,
**Migrations**, **Translators**, **Concordance**, **Reports**, **Training**. The shell is identical to admin's — same top
bar, breadcrumb, sign-out button at the bottom of the sidebar.

---

## Dashboard

`/pm`

![PM dashboard](/training/pm/01-pm-dashboard.png)

Four KPIs across the top:

- **Active jobs** — anything in `draft`, `assigned`, `in_progress`,
  `review`, `qa_running`, or `qa_review`. Excludes `delivered`,
  `submitted`, `closed`, and `cancelled`.
- **Awaiting QA review** — jobs where the translator ran QA and is
  triaging findings (status = `qa_review`).
- **Overdue** — past `deadline` and still active.
- **Recent jobs** — the count rendered in the **Upcoming deadlines**
  panel below (top 8).

Two panels below the KPIs:

- **Job pipeline** — count by status across active jobs. Each row
  shows a status (draft, assigned, in_progress, review, qa_running,
  qa_review) with the count.
- **QA issues by job** — top 5 jobs with the most unresolved
  critical/major findings, ranked by a weighted score
  (`crit × 10 + maj`). Click a reference to jump to the job page.

A third panel **Upcoming deadlines** lists the next eight active jobs
in deadline order: reference, language pair, word count, status, and
deadline.

---

## Projects

`/pm/projects`

A project groups related jobs (e.g., one client initiative across multiple
language pairs). Two paths to a project on your dashboard:

1. An **admin assigned you explicitly** — you'll see it labelled "You" in the
   Assignment column.
2. The project has **no explicit PM assignment** — visible to all PMs by
   default, labelled "Open to all PMs".

![Projects list](/training/pm/08-projects-list.png)

### Project detail

`/pm/projects/[id]`

![Project detail](/training/pm/09-projects-detail.png)

You can edit project metadata (name, reference, status, client, deadline,
description) and manage the **vendor pool** (the pre-approved set of
translators/reviewers who can be assigned to jobs in this project).

> **PM rosters are admin-only.** If a project shouldn't be visible to a
> particular PM, ask an admin to add explicit assignments — once any PM is
> assigned, the project switches from "open to all" to "explicit-list-only".

### Add several files at once

![Files in a project](/training/pm/14-project-files.png)

Use **Add files** on the project page to upload any number of files together.

1. Choose the settings first: languages, linguist, deadline, QA. They apply
   to every file you add next. `.txlf`, XLIFF and SDL files carry their own
   languages. Word, Excel and other files need you to choose them.
2. Leave **Allow third-party AI** off unless the client permits it.
3. Drop the files in the box, or choose them. A `.zip` is opened for you.
4. Keep the page open until every file shows its row and word count. A file
   with a name already in the project is not added again.

Each file becomes its own job. **Files in this project** shows how many rows
are confirmed and where tags are still wrong. From there you can:

- **Assign all not started** to one linguist, by language
- **Open editor**, then move with **Previous file** and **Next file**
- **Download all (.zip)**: every file in its original format with the
  translations written in. `NOT INCLUDED.txt` inside lists any file that has
  to be downloaded from its own job page.

**`+ New job with more options`** opens the create-job page for one file,
with this project selected.

---

## Jobs list

`/pm/jobs`

![Jobs list](/training/pm/02-jobs-list.png)

Every job in your tenancy. Columns:

- **Reference** — human-readable id (e.g., `J-202604-A1B2` for auto, or
  `DEMO-Q2-MKT` if a custom reference was supplied)
- **Source** — where it came from: `manual` (PM upload) or `tms_push` (came
  through `POST /api/jobs/ingest`)
- **Pair** — `en-US → fr-FR` style
- **Words** — total billable
- **Status** — `draft`, `assigned`, `in_progress`, `qa_running`,
  `qa_review`, `delivered`, `submitted` (test jobs only), `closed`,
  `cancelled`
- **Class** — `production` (default — runs full QA on Deliver) or
  `test` (recruitment / smoke; skips QA)
- **Deadline** — local timestamp, sorted ascending so urgent items rise

Click any row's reference (or open the job detail directly) to drill in.

The **Create job** button top-right opens the manual upload wizard.

---

## Job detail — the workhorse page

`/pm/jobs/[id]`

![Job detail](/training/pm/03-job-detail.png)

This is where you spend most of your time. Six sections:

### Header
Reference + language pair + word/segment count. Action buttons (which
appear depends on the source file format):

- **Open editor (read-only)** — view what the translator sees, can't edit
- **Download XLIFF** — bilingual export with inline tags preserved
- **Download TXT** — plain target text, one line per segment
- **Download Word** — round-trip back to `.docx` when the source was
  Word. Bold/italic, hyperlinks, headings, lists, tables, footnotes,
  bookmarks, fields, and drawings all survive.
- **Download Excel** — round-trip to `.xlsx` when the source was
  Excel. Rich-text runs and multi-sheet structure preserved.
- **Download PowerPoint** — round-trip to `.pptx` for slide decks
  (slides + speaker notes).
- **Download JSON** — round-trip to `.json` for i18n string files.
  Keys, structure, and non-string values (numbers/booleans) preserved.

A green "Live" dot indicates real-time updates: when the translator
confirms a segment, the KPI tiles tick within ~250 ms.

### KPI strip
Five tiles:
- **Status** — current job state
- **Untranslated** — open segments
- **Translated** — confirmed (translator-side) + reviewed (reviewer-side)
- **QA critical** — open critical findings (subtitle shows major/minor)
- **Run QA** — orange button that re-runs the active QA profile against
  the job's segments

### Assignment
Current assignee (avatar + email) + a dropdown to reassign. Reassigning
preserves segment edits — only the `assigned_to` foreign key changes.

### Source file
Filename, format, and storage path. Read-only on the detail page; if you
need to replace the source, cancel the job and create a new one.

### Translation memories
List of attached TMs with priority (lower number = higher priority). Below,
a dropdown of compatible TMs (matching language pair) you can attach.
Detach with the rose **Detach** link on the right.

> Why priority matters: when two TMs have a 100% match for the same source,
> the editor shows the higher-priority TM's target first.

### Termbases
Same UX as TMs. Termbases are filtered to those whose language list
includes both the source and target.

---

## Creating a job manually

`/pm/jobs/new`

![Create job](/training/pm/04-create-job.png)

Use this when you have a source file in hand and need to set a translator
loose on it (one-off urgents, anything outside the TMS push API).

Fields:

- **Source file** — `.txt`, `.md`, `.html`, `.docx`, `.xlsx`, `.pptx`,
  `.json`, `.xliff`/`.xlf`, GlobalLink `.txlf`, `.sdlxliff`, `.sdlppx`/`.sdlrpx`. Max 50 MB.
- **Source / target language** — BCP-47 dropdowns
- **Reference (optional)** — human label; auto-generates `J-YYYYMM-XXXX`
  if blank
- **Deadline (optional)** — datetime; surfaces in dashboard "Overdue" tile
- **Assign to translator (optional)** — leave blank to save as a draft
  and assign later from the job detail page
- **Enable AI QA review** (checkbox, default ON) — when checked, the
  translator can run an Opus-powered QA pass before delivery (see
  [QA and the Deliver pipeline](#qa-and-the-deliver-pipeline)). Uncheck
  for jobs that should ship without AI review (e.g. internal drafts,
  jobs going through a separate review system).

Click **Create job & segment**. We:

1. Upload the source to `cat-source-files` storage bucket.
2. Extract text using a format-specific tag-preserving extractor:
   - **DOCX** → walks OOXML directly: each paragraph (incl. table
     cells, list items, headings) becomes one segment; bold, italic,
     hyperlinks, footnotes, bookmarks, fields, drawings all encoded as
     `{N}` placeholders the translator can see and preserve.
   - **XLSX** → walks `xl/sharedStrings.xml` and inline strings; each
     translatable cell becomes one segment; rich-text runs preserved.
   - **PPTX** → walks slides + notes; each `<a:p>` paragraph becomes
     one segment with inline-run formatting preserved.
   - **JSON** → walks the tree; each string-valued leaf becomes one
     segment with its JSON path stored for round-trip.
   - **HTML** → similar inline-tag preservation; one segment per block
     element.
   - **TXT/MD** → falls back to sentence-segmentation (SBD).
3. Insert all segments. Auto-attach the **Default TM** for this language
   pair so confirmed segments build the corpus.
4. Redirect you to the job detail page.

For XLIFF, we skip text extraction and use `<trans-unit>` boundaries
directly. Pre-existing target text is loaded as `draft` (or
`translated` if the XLIFF marked it final).

Inline formatting markers appear in the editor as `{1}`, `{2}` chips
the translator must preserve in their target.

### Formatting tags

Every translation must have the same tags as its source, around the same
words. Cethos CAT takes care of this at each step:

| Step | What happens |
|---|---|
| Upload | Translations that arrive without their tags get them back. Where the right place is not certain, the row is set to draft. |
| Editor | A warning under the row says what is wrong. **Fix tags** puts them in place, for one row or the whole file. |
| QA | Tags are always checked, whatever the QA profile says. The finding shows the corrected text. |
| Delivery | Refused while tags are missing, extra or in the wrong place. The message names the rows. |

![Fix tags in QA review](/training/pm/15-qa-fix-tags.png)

Most fixes follow a fixed rule. Where the tagged words have moved in the
sentence, Claude can place them, but only on jobs with **Allow third-party
AI** on. It may move tags only: an answer that changes any word is thrown
away. Those rows become drafts for the linguist to confirm, or suggestions
in QA review. With the setting off, such rows are listed to place by hand.

---

## File formats and round-trip export

Cethos extracts translatable text *and* preserves the source document's
structure so you can ship the finished translation back in the
**same format**. Coverage:

| Format         | Extension     | Round-trip export                |
|----------------|---------------|----------------------------------|
| Word           | `.docx`       | **Download Word** — full fidelity (V3) |
| Excel          | `.xlsx`       | **Download Excel** — sharedStrings + rich text |
| PowerPoint     | `.pptx`       | **Download PowerPoint** — slides + notes |
| JSON i18n      | `.json`       | **Download JSON** — paths + types preserved |
| XLIFF          | `.xliff/.xlf` | **Download XLIFF** — bilingual round-trip |
| GlobalLink TXLF | `.txlf`      | **Download TXLF (GlobalLink)** — the original file with translations written in, same filename, ready to upload back to GlobalLink. Locked units are left out of the job. Confirmed segments go back as `translated`. |
| SDLXLIFF       | `.sdlxliff`   | SDL Trados bilingual — ingests sub-segments, exports as XLIFF |
| SDL Package    | `.sdlppx/.sdlrpx` | SDL project/return package — all files merged into one job |
| Plain          | `.txt/.md`    | **Download TXT** — target only |
| HTML           | `.html`       | One-way (no round-trip yet) |

### What "preserves structure" means in practice

- **DOCX V3 round-trip:** paragraph styles (Heading 1/2, body, list);
  bold/italic/underline/strikethrough boundaries; hyperlinks (with
  target); line breaks and tabs; tables (cells, headers, shading);
  footnote/endnote anchors; bookmarks; comment ranges; page-number and
  other fields; embedded drawings/images/OLE/math equations; permission
  ranges. Tracked changes (`<w:ins>`/`<w:del>`) are accepted on
  round-trip — accept them in Word first if you need them preserved.
- **XLSX:** every `<si>` shared string and every inline `<is>` cell
  string round-trips. Numeric, formula, date, and boolean cells are
  untouched.
- **PPTX:** slide content + speaker notes. Slide layouts/masters,
  charts, and diagrams are preserved unchanged but their text is not
  extracted in V1.
- **JSON:** every non-empty string leaf becomes a segment; numbers,
  booleans, null, and structure stay byte-identical on round-trip.
  ICU-style placeholders (`{name}`, `{count}`) are preserved as
  literal text in segments — the translator translates around them.

---

## eCOA migrations

`/pm/migrations`

Use a migration package when a client sends GlobalLink `.txlf` files for
eCOA screens together with a validated paper translation. One package holds
all the files for **one target language**.

![Migrations list](/training/pm/11-migrations-list.png)

### What the client sends

You download one `.zip` from GlobalLink. Inside it:

| Item | What it is | What you do with it |
| --- | --- | --- |
| **Instructions** folder | The client's instructions for this job, including the new-text word count. | Read all of it. |
| One folder per language | The word count (**Analysis**) and the **Transcheck** report, the client's own automatic check. | Keep them. Do not change them. |
| The package (`.glp`) | A zip file with a different ending. All the working files are in it. | Copy it, change the ending of the copy to `.zip`, and open it. |

Inside the package:

| Item | What it is | What you do with it |
| --- | --- | --- |
| `.txlf` files | The eCOA screens: one file per questionnaire and language. The English is inside; the translation may be empty, old or wrong. | The only files we change and give back. Take only your language (the code near the end of the name, such as `hi-IN`). |
| `source_files` | The screens written out as a list (`.xlsx`), or screenshots. | Use them to see where a text sits on the screen. Never changed, never returned. |
| `reference` | The paper English (`.docx`) at the top, and one folder per language with the validated translation. | Never change them. Copy from them only. |
| Matching files (`.csv`) | Lists that say which paper belongs to which screen file. | Check that every questionnaire has a matched paper. If one has none, ask the client. |
| Linguist guide (`.pdf`) | The client's guide for linguists. | Read it once and send it to the linguist with the job. |

Points to watch:

- A questionnaire can come twice, as **(mobile)** and **(onsite)**. They are
  two files and both must be done.
- Each reference file has a version and a date. The version can differ from
  one language to the next, so never copy a version line across languages.
- A questionnaire with no paper has an official digital file from its owner
  (often `.xlsx`). That file is its reference.
- The **XCompare report** (`.xlsx`) is not in the zip. Download it from the
  client's XCompare tool if you want it in the package.

### What goes into the package in the TM

- the `.txlf` files for your language;
- the paper English and the validated translation for your language, as
  `.docx`;
- the XCompare report (`.xlsx`), if you have it.

The screens, the guide, the instructions and the matching files stay in your
folder. The TM reads `.docx` documents only: if a reference is an older
`.doc` file or an `.xlsx` file, ask your team lead before you go on.

### 1. Create the package

![New migration package](/training/pm/12-migration-new.png)

Click **New package**. Give it the client's project number and language,
and choose the target language. Choose the client too: it decides whether AI
drafting is allowed. Leave **Linguist** on **Choose later** if you want to
look at the comparison before the linguist sees the files.

### 2. Add the files

![Migration package](/training/pm/13-migration-package.png)

Drop everything in the **Add files** box. A `.zip` is opened for you. Each
screen file is paired with its paper documents by name and compared at once.

Check the **Checked against** column. If a file has the wrong document, or
none, correct it under **Reference documents**, click **Save**, then
**Compare again**.

### 3. Read the result

| Count | Meaning |
| --- | --- |
| **Match reference** | The text in the file equals the validated translation. |
| **Changed from file** | The text differed, or tags were missing. It was replaced with the validated wording. |
| **Need a linguist** | No exact validated wording was found, or the row has a warning. |

This is our own check, done with the files you added. It does not replace
the client's XCompare: run that in the client's system when they ask for it.

### 4. Draft the open rows (optional)

**Draft open rows with AI** writes a first version for rows that are still
empty, based on the validated documents. The linguist checks every one.

The button works only when AI drafting is on for the package. It sends the
open rows and reference text to Claude, so use it **only when the client has
agreed in writing** to third-party AI. If the client's setting is off, leave
it off; the linguist translates those rows.

### 5. Send it to the linguist

Write the **Instructions for the linguist**, choose the linguist and click
**Save linguist**. The package appears in their inbox. If they prefer Excel,
they can download and upload it themselves, or you can send them the file
from **Download Excel**.

The Excel file and each row on the website show **What changed in the
English**: removed words in red with a line through them, added words in
green and underlined. Formatting tags are left out, so an empty cell means
the words did not change. The client's own note for a row, from the XCompare
report, is in **Client's note**. Rows compared before this was added show it
after you click **Compare again**.

Rows with a comment can be found with the **Comments** filter when you open
a file.

### QA errors in Excel

Open the linguist view of the package and click **Run QA check**. It runs
the rule checks (tags, empty rows, numbers, double spaces, forbidden terms)
on every file and sends nothing outside the TM. If it finds errors, click
**Download Excel with QA errors** and send that file to the linguist. The
sheet **QA errors** lists one error per line; the linguist corrects the text
there or answers **Not an error** with a reason, and sends the file back.

Upload it under **Upload reviewed Excel**. Corrections are saved and
confirmed, the files are checked again, and the page says how many errors
were fixed, how many were answered and how many are still open. An answer
of **Not an error** is kept as a comment on the row and the error does not
come back on the next check. **Must fix** errors cannot be answered away.

### 6. Return the files to the client

When every file says **Delivered**, click **Download TXLF files**. You get
the client's original files with the new text in them. If a row has
the wrong formatting tags, the package page lists the file and row in a
yellow box. Have it fixed before you send the files.

Deliver in this order:

1. **Our portal first.** Open the order in the Cethos portal, go to
   **Workflow**, and upload the files on step 4, **Final Deliverable**.
2. **Then the client's portal.** Upload the same files there and complete
   the job.

---

## Translators

`/pm/translators`

![Translators](/training/pm/05-translators.png)

Live roster of every translator and reviewer on the platform with
their current workload. Columns:

- **Name** + **Email** + **Role** (translator / reviewer)
- **Open jobs** — count of jobs assigned to them in any active status
  (draft, assigned, in_progress, review, qa_running, qa_review)
- **Words pending** — sum of `word_count` across those open jobs
- **In QA review** — how many of their jobs are sitting in `qa_review`
  awaiting their finding triage (rose pill if nonzero)

Use this view to balance workload before assigning a new job. To make
an assignment, open the **Job detail** page and pick from the dropdown
in the Assignment section.

Vendor-portal translators (those who arrive via SSO from the
recruitment flow) appear here automatically once their account is
created. Internal staff translators are added under `/admin/users`.

---

## Concordance

`/pm/concordance`

![Concordance](/training/pm/06-concordance.png)

Cross-TM phrase search. Type any phrase in the source language; we run
trigram similarity across every TM you have read access to and surface the
closest source/target pairs. Useful for:

- Finding how an unfamiliar idiom was translated previously
- Sanity-checking a translator's choice against client-approved past wording
- Building a one-off glossary by harvesting consistent translations

The page surface is read-only; the same SQL function (`tm_concordance`) is
exposed inside the editor's right rail when a translator clicks "Find TM
matches".

---

## Reports

`/pm/reports`

![Reports](/training/pm/07-reports.png)

Roadmap: TM leverage trend, QA score distribution, throughput per
translator, top forbidden terms triggered, average time-per-segment by
language pair. UI placeholder for now; charts wire up once jobs flow
through the editor.

---

## Common workflows

### A. New job from a vendor-supplied DOCX

1. **Create job** → upload the DOCX → pick language pair → assign translator
2. The translator gets it in their `/translator` inbox immediately
3. While they work, the **Live** indicator on the job detail page ticks as
   they confirm segments
4. When they finish, **Run QA** from the job page — review any critical
   findings before closing

### B. Reassign a job mid-stream

1. Open the job detail page
2. Pick a new translator from the **Assignment** dropdown → **Update**
3. Their existing edits stay; only the `assigned_to` flips
4. The previous translator loses edit access immediately (RLS enforced); the
   new translator gets it in their inbox

### C. Triage a QA failure

1. From the job KPI strip, click **Run QA**
2. Note the QA critical count
3. Open the editor in read-only mode (header button)
4. Critical findings render as rose pills under each segment's target box
5. If the translator needs to fix something, add a comment via the editor's
   right-rail Comments tab (UI roadmap)

### D. Export for a client who wants XLIFF back

1. Job detail → **Download XLIFF**
2. The output is XLIFF 1.2 with original inline tags re-injected (XLIFF
   ingest preserves the tag inventory in `segments.meta.tags`)
3. Round-trip safe: importing this XLIFF back into Cethos CAT produces
   identical segments

---

## QA and the Deliver pipeline

QA and Deliver are **two separate translator-facing actions**. They are
no longer chained — the translator can run QA on demand, iterate on
findings, and deliver whenever ready.

![Deliver and QA buttons](/training/pm/10-deliver-pipeline.png)

### Two buttons in the editor

- **Run QA** — runs the full QA pipeline (deterministic + Opus). Lands
  the job in `qa_review` so the translator can triage findings. Can be
  re-run from `qa_review` after fixes.
- **Deliver** — finalizes the job (`status = delivered`, or `submitted`
  for test jobs). Independent of QA. Allowed from `in_progress` AND
  `qa_review`. Blocks only on unresolved CRITICAL findings.

If `qa_enabled` was unchecked at job creation, the **Run QA** button
is hidden — the translator only sees Deliver.

### Status transitions

```
   assigned ─┐
             ↓
        in_progress ─── click Deliver ──→ delivered
             │
             └── click Run QA ──→ qa_running ──→ qa_review
                                                    │
                                                    ├── click Run QA again (re-run)
                                                    └── click Deliver ──→ delivered
```

### Phase 1 — Deterministic QA (free, instant)

- Tag placement (always on, with a suggested fix), number/URL/email carry-through, length
  ratio, double-space, forbidden-term hits, untranslated, empty target.
- Findings written to `qa_findings` with `source = 'deterministic'`.
- If any critical finding is produced, Phase 2 is skipped — the
  translator must fix the blockers first.

### Phase 2 — Opus QA (paid, ~$0.08/1k words cached)

- Claude Opus reviews every confirmed segment in batches of 50 with
  the system prompt cached. The cached block carries language pair,
  full glossary, style guide, severity rubric, and target-language
  punctuation rules (CJK full-width, French NBSP-before-`: ; ? !`,
  Spanish opening `¡`/`¿`, Thai/Lao no terminal period, Arabic
  `، ؛ ؟`, etc.).
- Findings written with `source = 'opus'`, `category` (accuracy /
  terminology / fluency / grammar / register / punctuation / locale /
  style), and an optional `suggested_target`.
- A `qa_runs` row tracks token usage and cost per QA invocation.
  Default cost cap: $5/job. Cost is **not shown to the translator**.

### Per-job QA toggle (`jobs.qa_enabled`)

- Set at job creation via the **Enable QA review** checkbox in the
  PM new-job form.
- Default: **on** for production jobs, **off** for test/recruitment
  jobs.
- When off, the **Run QA** button is hidden in the editor. Deliver
  still works (and skips QA entirely).

### Third-party AI switch (`jobs.third_party_ai_allowed`)

- Controls whether a job's text may be sent to outside AI providers:
  DeepL or Google (machine translation) and Claude (the Opus QA pass).
- Default: **off** for every job. Turn it on only when the client
  permits third-party AI.
- Set at job creation via the **Allow third-party AI** checkbox, or
  later from the **Third-party AI** panel on the job page. Jobs created
  through the ingest API take the value sent by the portal, otherwise
  the client's default, otherwise off.
- When off: machine translation from DeepL or Google is refused, and
  **Run QA** runs the rule-based checks only (the Opus pass is skipped).
- Every change to the switch, and every call that does send content to
  an outside provider, is written to the audit log.

### Job class — production vs test

- **Production** jobs default to `qa_enabled = true` and use the full
  pipeline if the translator runs QA.
- **Test** jobs (created via `/api/admin/test-jobs/create` for
  recruitment) default to `qa_enabled = false`. Deliver
  short-circuits to status `submitted` for the recruitment grader.
- Class is set at job creation; immutable afterward.

### Killswitch

Set env var `QA_ENABLED=false` to suppress the Opus phase platform-wide
without disabling Run QA. Deterministic still runs.

### What the PM sees

- The **Live** dot on the job page keeps ticking as the translator
  works through the QA review pane (accept/edit/reject).
- Once `delivered`, the job appears in your delivered queue (filter
  the jobs list by status).
- If a critical finding can't be resolved, the translator may
  **Reject** it with a note — review the note before contesting with
  them.

---

## See also

- **Admin guide** for client setup, TM/termbase administration, user invites
- **Translator guide** for the editor's keyboard shortcuts and TM panel

## Image jobs (scanned documents and ID cards)

- Upload a `.pdf`, `.jpg` or `.png` on **Create job**. The file is read by
  the Cethos OCR service, which runs on our own infrastructure. Nothing is
  sent to an outside provider, whatever the third-party AI switch says.
- Each line of text found on the page becomes one segment. In the editor
  the page image sits on the left with a box around every segment; click a
  box to jump to its row, or a row to see its box.
- Under the image, the selected field shows what OCR read and how
  confident it was. Confidence is a guide only: always compare names,
  dates and numbers with the image.
- **Correct the source reading** when OCR misread the document. The
  original reading is kept for the record. **Mark illegible** when the
  text cannot be read; never guess.
- Field checks run automatically and appear as **Check** notes:
  - a letter O and a digit 0 that may be mixed up in a number or code;
  - a date that is not valid when read as day/month/year;
  - a source date that does not appear in the translation;
  - a number or identifier that is not copied exactly.
  - a date that is not written in the certified format (English targets):
    month in words, day, four-digit year, for example `August 12, 1964`.
    The field card shows the date already written that way.
- The translation is verbatim. Nothing is added that is not printed on the
  document: if a licence shows only `3.` before a date, the translation
  shows `3.` and the date, not "Date of birth".
- Photographs, seals, signatures and codes are described in square
  brackets, for example `[Signature of holder]`.
- Background security print and hologram text are read as fields too.
  **Not part of the document** leaves such a field out: it counts as
  confirmed, QA skips it, and it does not appear in the draft or in the
  certified document. The PM sees it listed on the comments page.
- On these jobs QA does not raise "target identical to source", the
  length check or the general number check: dates, names and numbers are
  meant to be copied, and the field checks above cover them.
- **Download working draft (Word)** on the job page produces a working
  draft laid out like the original. It is not the certified translation.
  The certified document (affidavit, translation, original scan) is built
  by the portal when the customer approves the draft; the portal fetches
  the draft from this job itself.
- Not supported yet: Punjabi (Gurmukhi) script, handwriting and old
  typewritten forms. Translate those the usual way.
