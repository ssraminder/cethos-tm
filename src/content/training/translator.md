# Cethos CAT — Translator Training Guide

This is the linguist's workbench. Source on the left, target on the right,
TM matches and termbase suggestions in the right pane. Confirm what you
trust, refine what you don't, and click Deliver when the job is complete.

> **Audience:** users with the `translator` or `reviewer` role.

## Contents

1. [Signing in](#signing-in)
2. [Inbox](#inbox)
3. [The segment editor](#the-segment-editor)
4. [Migration packages](#migration-packages)
5. [Working through a segment](#working-through-a-segment)
6. [TM matches](#tm-matches)
7. [Term highlights](#term-highlights)
8. [Machine translation](#machine-translation)
9. [Run QA and Deliver](#run-qa-and-deliver)
10. [Concordance](#concordance)
11. [Profile](#profile)
12. [Common workflows](#common-workflows)

---

## Signing in

![Sign-in page](/training/translator/00-sign-in.png)

Two paths into Cethos CAT:

**1. Vendor portal handoff (most common).** When a PM assigns you a job in
your vendor portal, you'll get a "Open in Cethos CAT" link. Clicking it
verifies your identity automatically — no separate password — and drops
you straight into the editor for that job.

**2. Direct sign-in via OTP.** Go to `/sign-in`, enter your email, and we
email a 6-digit OTP via Mailgun within a few seconds. Enter it on
`/verify` and you're in. The OTP expires in 10 minutes. There is no
password — every sign-in is OTP.

After signing in, you land in your inbox.

---

## Inbox

`/translator`

![Translator inbox](/training/translator/01-translator-inbox.png)

Every job assigned to you that isn't yet closed. Columns:

- **Job** — the reference; click "Open editor →" to start working
- **Pair** — source → target language
- **Words** — billable count
- **Status** — `assigned` (untouched), `in_progress` (you've saved at
  least one segment), `qa_running` (Deliver pipeline active), `qa_review`
  (findings awaiting your review), `delivered` (finalized)
- **Deadline** — local time

Four KPIs at the top:

- **In progress** — jobs you've started
- **Assigned** — jobs assigned but not yet started
- **In review** — jobs in `qa_review` or further along
- **Words pending** — sum across all open jobs

Empty inbox means no work is queued — your PM (or the TMS) hasn't pushed
anything yet.

---

## The segment editor

`/translator/editor/[jobId]`

![Segment editor — XTM-style layout](/training/translator/02-segment-editor.png)

The editor is the headline screen. Four regions, laid out horizontally:

### Top bar
- **← Inbox** — back to the queue
- **Job reference** + language pair, plus pills: **Read-only**, **Test**,
  **QA running…**, **QA review** (whichever applies)
- **Live** dot — green when the realtime channel is connected (your edits
  propagate to the PM's job page within ~250 ms)
- **Confirmed / total** + progress bar — your overall progress on this job
- **Deliver** button (or **Submit test** on test jobs) — only enabled
  when every segment is confirmed

### Filter bar
- **All / Open / Draft / Confirmed** — narrow the segment list to a
  status
- **Resources line** — shows how many TMs/termbases are attached and how
  many segments have an exact (TM 100%) match available

### Segment grid (left column, the main editing area)
Each row is one segment with four columns:

1. **#** — sequence number
2. **Status icon** — empty (open), pencil (draft), check (translated /
   confirmed), double-check (reviewed). Icon-only — no letter labels.
3. **Source** — read-only original text with inline term highlights and
   a **Copy source** action chip below
4. **Target** — your editable translation with a textarea and Save /
   Confirm buttons. A small icon next to the target shows save state and
   provenance (see [target origin](#target-origin)).

The active row is highlighted in faint blue when its target field is
focused; confirmed rows show an emerald border on the left.

The column headers display the **full language names** of the job
(e.g. `English` and `French`), not generic "Source" / "Target".

### Right tabbed pane (XTM-style, follows active segment)
Four tabs:

- **Matches** — TM matches for the active segment, fetched live as you
  click between rows. Click **Insert** or **Insert & confirm** to use
  one.
- **Termbase** — term hits in the active segment with approved/forbidden
  status.
- **TM search** — concordance search across attached TMs (language-pair
  scoped) when you want to see how a phrase was rendered previously.
- **Glossary** — manual term lookup across attached termbases.

The bottom split-screen panel from earlier versions has been removed;
all match/glossary tooling lives in the right pane now.

---

### Screen preview (GlobalLink eCOA jobs)

Jobs made from a GlobalLink `.txlf` file (for example eCOA questionnaire
screens) open with a **Screen preview** on the left. It shows every field of
the original screen file, English and your language side by side, with the
original formatting (paragraphs, underline, bold).

- Click into a segment and its text is highlighted in the preview, which
  scrolls to it. Click text in the preview to jump to its segment.
- The preview follows what you type before you save, so you can check how a
  sentence reads in its field, including sentences split over two segments.
- Untranslated text shows the English in grey italics.
- Three views, switched above the fields:
  - **Side by side**: English and your language.
  - **Changes**: your text compared word by word with the text GlobalLink
    sent in the file (a previous approved translation or a pre-fill).
    Removed words are red and struck through, added words green. Tick
    **Changed only** to list just the fields you changed.
  - **Phone**: your language alone, at phone width, one frame per
    GlobalLink page. This is an approximate layout, not the real device
    screen.
- A field much longer than the English (half as long again, and at least
  15 characters more) gets a **+N% longer** flag. Check it fits on the
  device. Tick **Long only** to list just those fields.
- **Open in GlobalLink XCompare** opens TransPerfect's own preview, if you
  have a TransPerfect login.
- **Hide screen preview** (above the segment list) gives the segments the full
  width. On wide screens the TM/terms pane stays on the right.

## Migration packages

Some eCOA jobs arrive as a **package**: several screen files in one
language, with a paper translation that is already validated. Your task is
to check that each screen uses the validated wording, and to fix the rows
that do not.

### What you receive

| Item | What it is |
| --- | --- |
| Screen files | The text the patient will see on the device. The only thing you change. |
| Paper English | The questionnaire as it was printed on paper. |
| Validated translation | The approved translation of the paper. You copy from it and never change it. |
| Screens | A picture or a list of every English screen, to see whether a text is a question, an answer or a button. |

You also get the client's guide for linguists and instructions from your
project manager. Read both first. If anything is missing for your language,
tell your project manager before you start: the job cannot be done without
the validated translation.

Sign in with the email address your project manager has for you. With a
different address your inbox is empty.

### 1. Open the package

![Inbox with a package](/training/translator/08-package-inbox.png)

A package is one line in your inbox, with the number of files under its
name. Click **Open package**. If you come from the vendor portal,
**Translate Now** takes you to the same place.

### 2. Read the package page

![Package page](/training/translator/09-package-page.png)

- **Instructions** come from your project manager. Read them first.
- **Match reference**: rows whose text already equals the validated
  translation.
- **To check**: rows that need your eyes.
- The table lists the files. Click **Open file** to work on one.

### 3. Confirm the rows that match

Click **Confirm matching rows**. It confirms every row that equals the
validated translation, in all files at once. To look at them first, open a
file and use the **All** filter.

### 4. Check the other rows

![Package file in the editor, To check filter](/training/translator/10-package-editor.png)

Open a file and click **To check**. Under each row you see what it was
compared with:

- **Paper match**: how close the English on the screen is to the English on
  paper.
- **Paper English**, **Validated translation** and **Text in the file**: the
  three texts to compare.
- A short note saying what was changed or what to look at.

The label tells you what to do:

| Label | What it means | What you do |
| --- | --- | --- |
| **Changed from file** | The text sent in the file differed from the validated translation, or its tags were missing. It now has the validated wording. | Compare, then confirm. |
| **Check** | There is no exact validated wording, for example because the English changed. | Read it closely, correct it, then confirm. |

Extra labels such as **English changed** or **New electronic text** say why
a row needs checking.

**Use the validated wording word for word** wherever the English is the
same, even if you would have written it differently. If you think the
validated translation is wrong, do not change it: add a comment.

Keep the tags (`{1}`, `{2}`). If a red or yellow
warning appears under the row, click **Fix tags**.

Under each row, **Save** keeps your text so you can come back to it, and
**Confirm** marks the row as final. **Copy tags** puts the missing tags into
your text; move each one to the right word afterwards. **Show screen
preview** shows the whole screen in English and in your language.

Rows marked **New electronic text** exist only on the device (buttons such
as Next and Back). There is no paper for them: translate them yourself and
use the same wording in every file.

### 5. Comment when something is unclear

Click **Comment** under the row, write your question and click **Add
comment**. Your project manager sees it. The **Comments** filter lists
every row that has one.

### Working in Excel instead

1. On the package page, click **Download Excel**.
2. On the sheet **All rows**, change only the columns with a yellow heading:
   **Final translation**, **Confirmed** and **Your comment**. **Confirmed**
   is a dropdown: click the cell, open the small arrow and choose **Yes**
   when the row is final (you can also type Yes). Do not delete rows,
   columns or sheets.
3. Read **What changed in the English** before you change a row. Words in
   red with a line through them were in the paper English and are gone.
   Words in green and underlined are new in the electronic English. Change
   the translation only for those words. An empty cell means the words of
   the English did not change.
4. Read **Client's note** as well. It is the client's own instruction for
   that row, when there is one.
5. Save it, then choose it under **Upload reviewed Excel** and click
   **Upload**.

The page then says how many rows were saved, and lists any row it could not
use and why.

### Fixing QA errors in Excel

Click **Run QA check** on the package page. It checks every file for missing
or misplaced tags, empty rows, numbers that differ from the English, double
spaces and similar slips. When it finds something, the download button reads
**Download Excel with QA errors** and the file has one more sheet,
**QA errors**, with one error per line.

1. Start with the lines marked **Must fix**.
2. Read the **Error** column, then correct the text in **Corrected
   translation** on the same line. A corrected row counts as confirmed.
3. If the text is right as it is, choose **Not an error** under **Your
   answer** and say why in **Your comment**. A **Must fix** error cannot be
   answered this way; it has to be corrected.
4. A row with two errors is on two lines. Correct it on one of them.
5. Save, then upload the file under **Upload reviewed Excel**.

The page says how many errors were fixed, how many you answered, and how
many are still open. The same errors also show in the **QA errors** column
of the sheet **All rows**.

### 6. Deliver

When every row in a file is confirmed, click **Deliver finished files** on
the package page. You can deliver files one by one as you finish them. A
file that still has open rows stays with you, and the page says how many
are left.

After delivery your project manager checks the work and may send back
questions or a list of errors. You can stop at any time: saved rows stay and
the package remains in your inbox. If you need help, give your project
manager the package name, the file and the row number.

---

## Working through a segment

The basic loop:

1. **Read the source.** Pay attention to highlighted terms (see
   [Term highlights](#term-highlights)) and any TM badge.
2. **Write the target.** Click into the textarea and type. The status
   icon turns to a pencil as soon as you type. If a 100% TM match
   exists, the target is **already pre-filled** for you (see below).
3. **Save** (white button) — persists your draft. Status stays `draft`.
4. **Confirm** (emerald button) — persists *and* marks the segment
   `translated`. The first confirm on a fresh job auto-flips its status
   to `in_progress`. The confirmed string is written to the **default TM**
   so it's immediately available for leverage on future jobs.

Keyboard shortcuts (where available): `Ctrl+Enter` to confirm,
`Ctrl+S` to save without confirming.

### Copy source

Click **Copy source** below any segment's source to copy the source
text into the target. Useful for codes, numbers, names, URLs that
shouldn't be translated. The segment is marked with origin
`copied_source` so a reviewer can see at a glance that the target is
intentionally identical.

### Target origin

Each confirmed segment carries a small badge indicating where the
target came from:

- **Human** — typed from scratch
- **MT** — machine translation accepted unchanged
- **MT (edited)** — MT seed, then refined
- **TM** — TM 100% match accepted unchanged
- **TM (edited)** — TM seed, then refined
- **Copied source** — source pasted as target on purpose

Reviewers and PMs use these to focus their attention.

---

## TM matches

If an attached translation memory has a unit whose source text matches the
current segment, you'll see it surfaced two ways:

1. **100% matches auto-insert.** When the editor loads, segments with an
   exact (case-insensitive after whitespace normalization) TM hit are
   pre-filled in the target column with origin `tm`. The status icon
   stays at `draft` until you confirm — review the suggestion, then
   click **Confirm** if it's right.

2. **Fuzzy matches in the right pane.** Click into a row and the
   **Matches** tab populates with up to 5 candidates ranked by score:

   - **TM 100%** (emerald) — exact match
   - **TM 95–99%** (lime) — near-exact, usually only a number or
     punctuation differs
   - **TM 75–94%** (amber) — fuzzy; useful as a starting point but
     verify
   - **<75%** (grey) — same general meaning, structurally different

   Each match has **Insert** / **Insert & confirm** buttons.

Every job has a **Default TM** auto-attached at creation, scoped to the
job's language pair. You don't need to ask your PM to attach one. As you
confirm segments they accumulate in the default TM and become available
for leverage on the next job.

---

## Term highlights

When termbases are attached to your job, source terms that match a
termbase entry are highlighted inline:

- **Teal underline** — approved term. The Termbase tab in the right pane
  shows the preferred target term (e.g., `customer → client`). Reuse it.
- **Rose underline** — the target equivalent is flagged **forbidden**.
  The Termbase tab shows what NOT to write (e.g., `cheap → bon marché`
  with strikethrough). Pick a different word.

Forbidden terms are also a QA rule — if you accidentally type one in
your target, the **forbidden_term** finding fires when Deliver runs.

---

## Machine translation

(Staff only — translators on production jobs do not see MT.)

When MT is enabled, click **Get MT** below any segment's source to fetch
a machine-translation suggestion. The suggestion appears in a
purple-tinted card with **Insert** / **Insert & confirm** buttons.
Accepted MT carries origin `mt`; if you edit it before confirming the
origin becomes `mt_edited`.

---

## Run QA and Deliver

Run QA and Deliver are **two separate actions**. They are no longer
chained — you can run QA on demand, iterate on findings, and deliver
whenever you're ready.

When all segments on a production job are confirmed (status
`translated` or `reviewed`), two buttons appear in the top bar:

![Run QA and Deliver buttons](/training/translator/05-deliver-confirm.png)

- **Run QA** (white button) — runs the full deterministic + Opus QA
  pipeline. Lands you in the QA review pane to triage findings. You
  can re-run after fixing things.
- **Deliver** (navy button) — finalizes the job (`delivered`).
  Independent of QA. Blocks only on unresolved CRITICAL findings.

If your job has the AI QA toggle off (PM unchecked it at job
creation), only **Deliver** appears — there's no Run QA option.

Click **Run QA** to start the QA pipeline. The PM controls cost
budgeting, so you don't see a price prompt; just confirm.

The pipeline runs in two phases:

### Phase 1 — Deterministic QA

Pure-rule checks run instantly with no Anthropic call:

- Empty target
- Tags: none missing, none extra, around the right words. **Fix tags** in the
  review applies the suggested placement for all rows at once
- Number, date, URL, and email carry-through
- Length ratio and double-space sanity
- Forbidden-term hits from your glossaries

If any **critical** finding is produced (placeholder mismatch,
forbidden term, empty target, untranslated > 5-word segment), Phase 2
is skipped and the job goes straight to review so you can fix the
blocker first.

### Phase 2 — Opus QA

If deterministic passes, every confirmed segment is reviewed by Claude
Opus in batches of 50, with the system prompt cached. Opus checks for:

- Accuracy, omissions, additions, mistranslations
- Terminology consistency across the job
- Register/tone match against the style guide
- Fluency — natural target-language phrasing
- Grammar, agreement, tense
- Locale conventions — number/date/currency formatting
- Target-language punctuation conventions (CJK full-width, French NBSP
  before `: ; ? !`, Spanish opening `¡`/`¿`, Thai/Lao no terminal
  period, Arabic `، ؛ ؟`, etc.)

Each Opus finding includes a severity (`info`/`warn`/`error`),
category, and where applicable a **suggested target** that you can
accept with one click.

### QA review pane

When the run finishes, the job status flips to `qa_review` and a panel
appears between the filter bar and the segment grid:

![QA review pane](/training/translator/06-qa-review.png)

For each finding you have three actions:

- **Accept** — applies Opus's `suggested_target` to the segment and
  bumps the TM with the corrected target. Marks the finding resolved
  with action `accept`.
- **Edit & save** — type your own fix; same TM bump, action `edit`.
- **Reject** — keep your original target. You can leave a note
  explaining why; action `reject`.

The **Confirm delivery** button at the top of the panel — and the
header **Deliver** button — are both disabled until every **critical**
finding is resolved (accepted, edited, or rejected). Major and minor
findings don't gate delivery; deliver with them open if you choose
and they stay on the record.

You can also re-run QA from this state if you fixed things in the
meantime. Click **Run QA** in the header again — Opus re-scans the
current targets and replaces the open findings with a fresh set.

When you click **Deliver** (or **Confirm delivery** in the panel),
the job flips to `delivered` and goes back to your PM. Done.

### Test jobs

Test jobs (recruitment / smoke tests) are tagged with a **Test** pill
in the top bar. The Deliver button reads **Submit test** instead, and
the QA pipeline is skipped entirely — your test is graded by the
recruitment rubric, not by Opus QA.

---

## Concordance

`/translator/concordance`

![Concordance](/training/translator/03-concordance.png)

Phrase search across the TMs attached to your jobs. Useful for:

- Finding how an idiom was rendered previously
- Checking client-preferred wording for a term not in the termbase
- Spot-checking your own consistency across a long job

The same lookup is one click away inside the editor via the **TM
search** tab in the right pane.

---

## Profile

`/translator/profile`

![Profile](/training/translator/04-profile.png)

Your account info: email, name, role, status. Rates and language pairs
are managed in the vendor portal — not in Cethos CAT — so this view is
slim. Editor preferences (theme, shortcut bindings, default MT engine)
are roadmap.

There is no password to manage — sign-in is OTP-only.

---

## Common workflows

### Formatting tags

![Fix tags in the editor](/training/translator/11-fix-tags.png)

Numbers in braces such as `{1}` and `{2}` mark bold, links and other
formatting. Your translation needs the same tags, around the same words as in
the source.

- A warning under the row tells you what is wrong as you type.
- **Fix tags** in the warning puts them in place. Only the tags move.
- **Fix tags** above the list does the same for the whole file. Rows set to
  draft need your check: look at the tags, then confirm.
- If it lists a row to place by hand, move the tags around the right words
  yourself. The **Tags** filter shows these rows.
- A file cannot be delivered while its tags are wrong.

When a project has several files, use **Previous file** and **Next file** at
the top to move between them.

### A. Take a fresh job from inbox to delivery

1. Click **Open editor →** on a job in your inbox
2. Walk top-to-bottom: 100% TM matches are already pre-filled — review
   each, click **Confirm** when right
3. For empty rows, write the target; save frequently. Keep `{N}`
   placeholders around the same words as in the source (see above)
4. Once every row has a check icon (status `translated`), the
   **Run QA** and **Deliver** buttons light up in the header
5. (Optional) Click **Run QA** → confirm → wait for findings
6. When the QA review pane appears, work through findings (accept /
   edit / reject). You can re-run QA from this state too.
7. Click **Deliver** (or **Confirm delivery** in the panel) when no
   critical findings remain — the job is done. If you want to ship
   without QA, click **Deliver** straight from step 4.

### B. Recover from a paste mistake

1. Edit the textarea — your typing replaces the bad paste
2. Save normally; the previous draft is overwritten

### C. Use TM 100% matches efficiently

1. Filter by **Confirmed** to see what's already auto-pre-filled
2. Skim each pre-fill — if it's right, click **Confirm**
3. If it's wrong (rare — usually a context-specific reuse), edit the
   target before confirming. The origin will become `tm_edited`.

### D. Fix a forbidden-term finding during QA review

1. Look for the rose **forbidden_term** finding in the QA review pane
2. Read which target term is forbidden
3. Click **Edit & save**, type a replacement; the finding closes and
   the TM is updated with your fix

### E. Reject an Opus finding you disagree with

1. In the QA review pane, click **Reject** on the finding
2. Optional: type a note explaining your reasoning
3. The finding is marked resolved with action `reject` — your original
   target is kept as-is

---

## Need help?

- Stuck at OTP step: contact your PM — they can resend or issue a known
  code
- Source doesn't render correctly: check if the file format is
  supported; XLIFF tag preservation is automatic
- Deliver button greyed out: every segment must be confirmed first
  (filter by **Open** or **Draft** to find the holdouts)
- Confirm delivery greyed out: a critical finding is still open in the
  QA review pane
