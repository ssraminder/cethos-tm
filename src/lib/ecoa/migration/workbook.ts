/**
 * The Excel review workbook: every row of a package in one sheet, for
 * linguists who prefer to work offline. It goes out, gets edited, and comes
 * back; each changed row goes through the same save as the editor.
 */
import { parseTracked, splitClientNote } from "./tracked";
import ExcelJS from "exceljs";
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import type { EditActor } from "@/lib/jobs/edit-access";
import { saveSegmentText } from "@/lib/jobs/save-segment";
import { cellText } from "./references";
import { placeholders, sameTags } from "./text";
import { ACTION_LABELS, FLAG_LABELS, addComment, commentsForJobs, rowLabel, type PackageAccess } from "./review";
import { bucket, refreshConsistency } from "./packages";
import { SEVERITY_LABELS, countFindings, openFindings, plainMessage, runPackageQa, type QaCounts } from "./qa";

const COLS = [
  { key: "file", header: "File", width: 30 },
  { key: "row", header: "Row", width: 6 },
  { key: "source", header: "English (electronic)", width: 46 },
  { key: "paper", header: "English (paper)", width: 36 },
  { key: "similarity", header: "Match %", width: 9 },
  { key: "tracked", header: "What changed in the English", width: 30 },
  { key: "reference", header: "Validated translation", width: 42 },
  { key: "prefill", header: "Text in the file", width: 42 },
  { key: "final", header: "Final translation", width: 48 },
  { key: "changed", header: "Changed", width: 9 },
  { key: "todo", header: "To do", width: 18 },
  { key: "flags", header: "Flags", width: 24 },
  { key: "note", header: "Notes", width: 52 },
  { key: "client", header: "Client's note", width: 34 },
  { key: "earlier", header: "Earlier comments", width: 32 },
  { key: "confirmed", header: "Confirmed", width: 11 },
  { key: "comment", header: "Your comment", width: 34 },
  { key: "qa", header: "QA errors", width: 44 },
  { key: "id", header: "Row ID", width: 10 },
  { key: "sent", header: "Text when sent", width: 10 },
] as const;
type Key = (typeof COLS)[number]["key"];
const colNo = (k: Key) => COLS.findIndex((c) => c.key === k) + 1;
const SHEET = "All rows";

/** One open QA finding per line. The linguist corrects the text here, or says why it is not an error. */
const QA_SHEET = "QA errors";
const QA_COLS = [
  { key: "file", header: "File", width: 30 },
  { key: "row", header: "Row", width: 6 },
  { key: "severity", header: "How serious", width: 12 },
  { key: "error", header: "Error", width: 52 },
  { key: "source", header: "English (electronic)", width: 44 },
  { key: "reference", header: "Validated translation", width: 40 },
  { key: "suggested", header: "Suggested fix", width: 40 },
  { key: "fix", header: "Corrected translation", width: 48 },
  { key: "answer", header: "Your answer", width: 16 },
  { key: "comment", header: "Your comment", width: 34 },
  { key: "finding", header: "Error ID", width: 10 },
  { key: "id", header: "Row ID", width: 10 },
  { key: "sent", header: "Text when sent", width: 10 },
] as const;
type QaKey = (typeof QA_COLS)[number]["key"];
const qaColNo = (k: QaKey) => QA_COLS.findIndex((c) => c.key === k) + 1;
const ANSWER_FIXED = "Fixed";
const ANSWER_NOT_ERROR = "Not an error";

const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const shortName = (f: string) => f.replace(/\.txlf$/i, "");

const HELP: Array<[string, boolean]> = [
  ["What this is", true],
  ["Every row of every file in this package. The electronic English is compared with the paper English, and the translation is checked against the validated paper translation.", false],
  ["", false],
  ["How to work", true],
  ["1. On the sheet 'All rows', change only the yellow-headed columns: Final translation, Confirmed and Your comment.", false],
  ["2. 'Matches reference' rows are word for word the validated translation. Leave the wording as it is, but still read the row.", false],
  ["3. 'Check' rows need your decision: the English changed, the text is new, or it is not certain that the wording belongs to this row. Read Notes and Client's note first.", false],
  ["4. 'Changed from file' rows were corrected to the validated wording or had formatting tags put back. Check them.", false],
  ["   In 'What changed in the English', words in red with a line through them were in the paper English and are gone. Words in green and underlined are new in the electronic English. Change the translation only for those words.", false],
  ["5. Tags such as {1} and {2} stand for formatting. Every tag in the English must appear exactly once in the translation, around the same words.", false],
  ["6. When a row is final, click its cell in the Confirmed column, open the small arrow and choose Yes. You can also type Yes. Rows left blank stay open.", false],
  ["7. Put questions and reference errors in Your comment. Do not correct errors in the validated translation.", false],
  ["8. Save the file and upload it on the package page (Upload reviewed Excel). Do not delete rows, columns or sheets.", false],
  ["", false],
  ["If the file has a sheet called 'QA errors'", true],
  ["That sheet lists what the automatic check found, one error per line. Start with the lines marked 'Must fix'.", false],
  ["1. Read the Error column. Correct the text in 'Corrected translation', in the same line. A corrected row counts as confirmed.", false],
  ["2. If the text is right as it is, choose 'Not an error' in 'Your answer' and say why in 'Your comment'. A 'Must fix' error cannot be answered this way: it has to be corrected.", false],
  ["3. A row with two errors appears on two lines. Correct it in one of them; the other line can stay as it is.", false],
  ["4. Correct a row either here or on 'All rows', not in both.", false],
  ["", false],
  ["Rules", true],
  ["Use the validated translation word for word. Change it only where the electronic English changed. Translate new text in the same style. Do not harmonise gender, number or formality.", false],
];

export async function exportWorkbook(access: PackageAccess, meId: string): Promise<{ buffer: Buffer; filename: string }> {
  const { pkg, jobIds } = access;
  if (jobIds.length === 0) throw new Error("There are no files in this package yet.");
  const sb = await getServiceClient();
  const { data: jobs } = await sb.from("jobs").select("id, source_filename").in("id", jobIds).order("source_filename");
  const segs = await readAll<{ id: string; job_id: string; seq: number; source_text: string; target_text: string; status: string }>((a, b) => sb
    .from("segments").select("id, job_id, seq, source_text, target_text, status").in("job_id", jobIds).order("job_id").order("seq").range(a, b));
  const mig = new Map((await readAll<{ segment_id: string; prefill_text: string; similarity: number | null; paper_source: string; tracked_changes: string; reference_text: string; action: string; flags: string[]; note: string; consistency: string }>((a, b) => sb
    .from("segment_migration").select("segment_id, prefill_text, similarity, paper_source, tracked_changes, reference_text, action, flags, note, consistency")
    .eq("package_id", pkg.id).order("segment_id").range(a, b))).map((m) => [m.segment_id, m]));
  const comments = await commentsForJobs(jobIds, meId);
  const findings = await openFindings(jobIds);
  const qaOf = new Map<string, string[]>();
  for (const f of findings) qaOf.set(f.segment_id, [...(qaOf.get(f.segment_id) ?? []), `${SEVERITY_LABELS[f.severity] ?? f.severity}: ${plainMessage(f.message)}`]);

  const wb = new ExcelJS.Workbook();
  wb.creator = "Cethos";
  wb.lastModifiedBy = "Cethos";
  wb.title = `${pkg.name} review`;

  const help = wb.addWorksheet("Read me");
  help.getColumn(1).width = 130;
  const lines: Array<[string, boolean]> = [
    [`${pkg.name} (${pkg.source_lang} to ${pkg.target_lang})`, true], ["", false], ...HELP,
    ...(pkg.instructions ? [["", false], ["Instructions for this package", true], ...pkg.instructions.split("\n").map((l) => [l, false] as [string, boolean])] as Array<[string, boolean]> : []),
  ];
  lines.forEach(([t, bold], i) => {
    const c = help.getCell(i + 1, 1);
    c.value = t;
    c.font = { bold, size: i === 0 ? 14 : 11 };
    c.alignment = { wrapText: true, vertical: "top" };
  });

  const ws = wb.addWorksheet(SHEET, { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }] });
  ws.columns = COLS.map((c) => ({ key: c.key, width: c.width }));
  COLS.forEach((c, i) => {
    const cell = ws.getCell(1, i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = solid(["final", "confirmed", "comment"].includes(c.key) ? "FFBF8F00" : "FF1F4E78");
    cell.alignment = { wrapText: true, vertical: "middle" };
  });
  const order = new Map((jobs ?? []).map((j, i) => [j.id as string, i]));
  const fileOf = new Map((jobs ?? []).map((j) => [j.id as string, shortName(j.source_filename)]));
  segs.sort((a, b) => (order.get(a.job_id)! - order.get(b.job_id)!) || a.seq - b.seq);
  const tally = new Map<string, { rows: number; keep: number; edit: number; review: number; confirmed: number }>();
  for (const s of segs) {
    const m = mig.get(s.id);
    const confirmed = s.status === "translated" || s.status === "reviewed";
    const changed = !!m && s.target_text.trim() !== m.prefill_text.trim();
    const notes = splitClientNote(m?.note ?? "");
    const row = ws.addRow({
      file: fileOf.get(s.job_id), row: s.seq, source: s.source_text, paper: m?.paper_source ?? "",
      similarity: m?.similarity == null ? "" : Number(m.similarity), tracked: m?.tracked_changes ?? "", reference: m?.reference_text ?? "",
      prefill: m?.prefill_text ?? "", final: s.target_text, changed: changed ? "Yes" : "", todo: m ? rowLabel(m.action, m.flags) : "Check",
      flags: (m?.flags ?? []).map((f) => FLAG_LABELS[f] ?? f).join(", "), note: [notes.note, m?.consistency].filter(Boolean).join(" "), client: notes.client,
      earlier: (comments.get(s.id) ?? []).map((c) => `${c.author}: ${c.body}`).join("\n"),
      confirmed: confirmed ? "Yes" : "", comment: "", qa: (qaOf.get(s.id) ?? []).join("\n"), id: s.id, sent: s.target_text,
    } satisfies Record<Key, string | number | undefined>);
    row.eachCell({ includeEmpty: true }, (c) => { c.alignment = { wrapText: true, vertical: "top" }; });
    const pile = m ? bucket(m.action, m.flags) : "review";
    const tint = pile === "keep" ? null : pile === "edit" ? "FFFFF2CC" : "FFDDEBF7";
    const tracked = parseTracked(m?.tracked_changes ?? "");
    if (tracked.some((o) => o.op !== "eq")) {
      // Removed words: red, struck through. Added words: green, underlined.
      row.getCell(colNo("tracked")).value = {
        richText: tracked.map((o) => ({
          text: o.text,
          font: o.op === "del" ? { strike: true, color: { argb: "FFC00000" } } : o.op === "ins" ? { underline: true, bold: true, color: { argb: "FF00803C" } } : {},
        })),
      };
    }
    if (tint) row.getCell(colNo("todo")).fill = solid(tint);
    if (changed) row.getCell(colNo("final")).fill = solid("FFFFF2CC");
    if (qaOf.has(s.id)) row.getCell(colNo("qa")).fill = solid("FFFCE4D6");
    row.getCell(colNo("confirmed")).dataValidation = { type: "list", allowBlank: true, formulae: ['"Yes"'] };
    const t = tally.get(s.job_id) ?? { rows: 0, keep: 0, edit: 0, review: 0, confirmed: 0 };
    t.rows += 1;
    t[pile] += 1;
    if (confirmed) t.confirmed += 1;
    tally.set(s.job_id, t);
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLS.length } };
  ws.getColumn(colNo("id")).hidden = true;
  ws.getColumn(colNo("sent")).hidden = true;

  if (findings.length > 0) {
    const byId = new Map(segs.map((s) => [s.id, s]));
    const qa = wb.addWorksheet(QA_SHEET, { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }] });
    qa.columns = QA_COLS.map((c) => ({ key: c.key, width: c.width }));
    QA_COLS.forEach((c, i) => {
      const cell = qa.getCell(1, i + 1);
      cell.value = c.header;
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = solid(["fix", "answer", "comment"].includes(c.key) ? "FFBF8F00" : "FF1F4E78");
      cell.alignment = { wrapText: true, vertical: "middle" };
    });
    const sorted = [...findings].sort((a, b) => {
      const x = byId.get(a.segment_id)!, y = byId.get(b.segment_id)!;
      return (a.severity === "critical" ? 0 : 1) - (b.severity === "critical" ? 0 : 1) || (order.get(x.job_id)! - order.get(y.job_id)!) || x.seq - y.seq;
    });
    for (const f of sorted) {
      const s = byId.get(f.segment_id);
      if (!s) continue;
      const row = qa.addRow({
        file: fileOf.get(s.job_id), row: s.seq, severity: SEVERITY_LABELS[f.severity] ?? f.severity, error: plainMessage(f.message),
        source: s.source_text, reference: mig.get(s.id)?.reference_text ?? "", suggested: f.suggested_target ?? "",
        fix: s.target_text, answer: "", comment: "", finding: f.id, id: s.id, sent: s.target_text,
      } satisfies Record<QaKey, string | number | undefined>);
      row.eachCell({ includeEmpty: true }, (c) => { c.alignment = { wrapText: true, vertical: "top" }; });
      row.getCell(qaColNo("severity")).fill = solid(f.severity === "critical" ? "FFF8CBAD" : f.severity === "major" ? "FFFFE699" : "FFEDEDED");
      row.getCell(qaColNo("answer")).dataValidation = { type: "list", allowBlank: true, formulae: [`"${ANSWER_FIXED},${ANSWER_NOT_ERROR}"`] };
    }
    qa.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: QA_COLS.length } };
    for (const k of ["finding", "id", "sent"] as const) qa.getColumn(qaColNo(k)).hidden = true;
  }

  const sum = wb.addWorksheet("Summary");
  sum.addRow(["File", "Rows", ACTION_LABELS.keep, ACTION_LABELS.edit, ACTION_LABELS.review, "Confirmed"]).font = { bold: true };
  for (const j of jobs ?? []) {
    const t = tally.get(j.id);
    if (t) sum.addRow([shortName(j.source_filename), t.rows, t.keep, t.edit, t.review, t.confirmed]);
  }
  sum.getColumn(1).width = 50;
  for (let i = 2; i <= 6; i++) sum.getColumn(i).width = 18;
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: findings.length > 0 ? 2 : 1, visibility: "visible" }];

  return {
    buffer: Buffer.from(await wb.xlsx.writeBuffer()),
    filename: `${pkg.reference}_${pkg.target_lang}_review.xlsx`,
  };
}

export interface ImportResult {
  saved: number; confirmed: number; comments: number; unchanged: number; problems: string[];
  /** Present when the workbook carried a QA errors sheet. */
  qa?: { listed: number; fixed: number; answered: number } & QaCounts;
}

interface SheetRow { where: string; id: string; final: string; sent: string; confirmed: boolean; comment: string }

interface QaRow { where: string; finding: string; id: string; fix: string; sent: string; answer: "fixed" | "not_error" | ""; comment: string; error: string }

function readQaSheet(wb: ExcelJS.Workbook): QaRow[] | null {
  const ws = wb.getWorksheet(QA_SHEET);
  if (!ws) return null;
  const at = new Map<string, number>();
  ws.getRow(1).eachCell((c, i) => at.set(cellText(c.value).trim(), i));
  const need = (k: QaKey) => {
    const header = QA_COLS.find((c) => c.key === k)!.header;
    const i = at.get(header);
    if (!i) throw new Error(`On the sheet "${QA_SHEET}" the column "${header}" is missing. Please use the workbook as it was downloaded.`);
    return i;
  };
  const c = { file: need("file"), row: need("row"), error: need("error"), fix: need("fix"), answer: need("answer"), comment: need("comment"), finding: need("finding"), id: need("id"), sent: need("sent") };
  const out: QaRow[] = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const id = cellText(r.getCell(c.id).value).trim();
    const finding = cellText(r.getCell(c.finding).value).trim();
    if (!id || !finding) return;
    const answer = cellText(r.getCell(c.answer).value).trim().toLowerCase();
    out.push({
      where: `${cellText(r.getCell(c.file).value)} row ${cellText(r.getCell(c.row).value)}`, finding, id,
      fix: cellText(r.getCell(c.fix).value).replace(/\r\n/g, "\n"), sent: cellText(r.getCell(c.sent).value).replace(/\r\n/g, "\n"),
      answer: answer === ANSWER_FIXED.toLowerCase() ? "fixed" : answer.startsWith("not") ? "not_error" : "",
      comment: cellText(r.getCell(c.comment).value).trim(), error: cellText(r.getCell(c.error).value).trim(),
    });
  });
  return out;
}

async function readWorkbook(buffer: Buffer): Promise<{ rows: SheetRow[]; qa: QaRow[] | null }> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new Error("This file could not be opened as an Excel workbook (.xlsx).");
  }
  const ws = wb.getWorksheet(SHEET);
  if (!ws) throw new Error(`This is not a review workbook from Cethos: the sheet "${SHEET}" is missing.`);
  const at = new Map<string, number>();
  ws.getRow(1).eachCell((c, i) => at.set(cellText(c.value).trim(), i));
  const need = (k: Key) => {
    const header = COLS.find((c) => c.key === k)!.header;
    const i = at.get(header);
    if (!i) throw new Error(`The column "${header}" is missing. Please use the workbook as it was downloaded.`);
    return i;
  };
  const c = { file: need("file"), row: need("row"), final: need("final"), sent: need("sent"), confirmed: need("confirmed"), comment: need("comment"), id: need("id") };
  const out: SheetRow[] = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const id = cellText(r.getCell(c.id).value).trim();
    if (!id) return;
    out.push({
      where: `${cellText(r.getCell(c.file).value)} row ${cellText(r.getCell(c.row).value)}`, id,
      final: cellText(r.getCell(c.final).value).replace(/\r\n/g, "\n"), sent: cellText(r.getCell(c.sent).value).replace(/\r\n/g, "\n"),
      confirmed: /^(yes|y|true|1)$/i.test(cellText(r.getCell(c.confirmed).value).trim()), comment: cellText(r.getCell(c.comment).value).trim(),
    });
  });
  if (out.length === 0) throw new Error("The workbook has no rows in it.");
  return { rows: out, qa: readQaSheet(wb) };
}

/** Read an edited workbook back. Good rows are saved; refused rows are listed with the reason. */
export async function importWorkbook(access: PackageAccess, me: EditActor, buffer: Buffer): Promise<ImportResult> {
  const { rows, qa } = await readWorkbook(buffer);
  const sb = await getServiceClient();
  const segs = access.jobIds.length === 0 ? [] : await readAll<{ id: string; job_id: string; source_text: string; target_text: string; status: string }>((a, b) => sb
    .from("segments").select("id, job_id, source_text, target_text, status").in("job_id", access.jobIds).order("id").range(a, b));
  const byId = new Map(segs.map((s) => [s.id, s]));
  const existing = await commentsForJobs(access.jobIds, me.id);
  const result: ImportResult = { saved: 0, confirmed: 0, comments: 0, unchanged: 0, problems: [] };
  const seen = new Set<string>();

  // A correction made on the QA sheet is put on that row of "All rows", so it
  // goes through the same checks and the same save as any other edit.
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const corrected = new Set<string>();
  const clash = new Set<string>();
  for (const q of qa ?? []) {
    const fix = q.fix.trim();
    if (fix === q.sent.trim()) continue;
    const r = rowOf.get(q.id);
    if (!r || clash.has(q.id)) continue;
    const edited = r.final.trim() !== r.sent.trim();
    if (edited && r.final.trim() !== fix) {
      clash.add(q.id);
      corrected.delete(q.id);
      r.final = r.sent;
      result.problems.push(`${q.where}: corrected in two places with different text ("${QA_SHEET}" and "${SHEET}", or two lines of "${QA_SHEET}"). Nothing was saved for this row; please correct it in one place.`);
      continue;
    }
    r.final = q.fix;
    r.confirmed = true;
    corrected.add(q.id);
  }

  const savedIds = new Set<string>();
  const one = async (r: SheetRow): Promise<void> => {
    const seg = byId.get(r.id);
    if (!seg) { result.problems.push(`${r.where}: not part of this package, or not assigned to you.`); return; }
    // A comment is kept even when the row itself is refused.
    if (r.comment && !(existing.get(r.id) ?? []).some((c) => c.mine && c.body === r.comment)) {
      const res = await addComment(me, r.id, r.comment);
      if (res.ok) result.comments += 1;
      else result.problems.push(`${r.where}: comment not saved. ${res.error}`);
    }
    const final = r.final.trim();
    const current = seg.target_text;
    const isConfirmed = seg.status === "translated" || seg.status === "reviewed";
    const textChanged = final !== r.sent.trim();
    const alreadyThere = final === current.trim();
    if (alreadyThere && (isConfirmed || !r.confirmed)) { result.unchanged += 1; return; }
    if (!alreadyThere && current.trim() !== r.sent.trim()) {
      // Not edited in Excel but newer in the system: keep the newer text quietly.
      if (!textChanged && !r.confirmed) { result.unchanged += 1; return; }
      result.problems.push(`${r.where}: changed in the system after this workbook was downloaded, so the Excel text was not used.`);
      return;
    }
    if (!final) { result.problems.push(`${r.where}: the translation is empty.`); return; }
    if (!sameTags(seg.source_text, final)) {
      const want = placeholders(seg.source_text).join(" ") || "no tags";
      result.problems.push(`${r.where}: the tags do not match the English. Expected ${want}, found ${placeholders(final).join(" ") || "none"}.`);
      return;
    }
    const res = await saveSegmentText({
      me, segmentId: r.id, target: final, confirm: r.confirmed, origin: textChanged ? "human" : undefined, expected: current, viaImport: true,
    });
    if (!res.ok) { result.problems.push(`${r.where}: ${res.error}.`); return; }
    result.saved += 1;
    savedIds.add(r.id);
    if (r.confirmed) result.confirmed += 1;
  };

  const todo = rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  for (let i = 0; i < todo.length; i += 12) await Promise.all(todo.slice(i, i + 12).map(one));
  if (result.saved > 0) await refreshConsistency(access.pkg.id);

  if (qa) {
    const before = await openFindings(access.jobIds);
    const open = new Map(before.map((f) => [f.id, f]));
    let answered = 0;
    const said = new Set<string>();
    for (const q of qa) {
      const f = open.get(q.finding);
      if (q.comment && byId.has(q.id) && !said.has(`${q.id}|${q.comment}`)) {
        said.add(`${q.id}|${q.comment}`);
        const body = `QA (${q.error}): ${q.comment}`;
        if (!(existing.get(q.id) ?? []).some((c) => c.mine && c.body === body)) {
          const res = await addComment(me, q.id, body);
          if (res.ok) result.comments += 1;
          else result.problems.push(`${q.where}: comment not saved. ${res.error}`);
        }
      }
      if (!f || f.segment_id !== q.id) continue; // settled since the download, or not this package
      if (corrected.has(q.id) || clash.has(q.id)) continue;
      if (q.answer === "not_error") {
        if (f.severity === "critical") { result.problems.push(`${q.where}: "${q.error}" must be corrected. It cannot be answered "${ANSWER_NOT_ERROR}".`); continue; }
        const { error } = await sb.from("qa_findings").update({ resolved_at: new Date().toISOString(), reviewer_action: "reject", reviewer_note: q.comment || `Answered "${ANSWER_NOT_ERROR}" in the review workbook` }).eq("id", f.id);
        if (error) result.problems.push(`${q.where}: the answer was not saved. ${error.message}`);
        else answered += 1;
      } else if (q.answer === "fixed" && !savedIds.has(q.id)) {
        result.problems.push(`${q.where}: answered "${ANSWER_FIXED}", but the text was not changed.`);
      }
    }
    // Check the corrected files again, so errors that are gone drop off the list.
    const jobs = [...new Set([...savedIds].map((id) => byId.get(id)!.job_id))];
    if (jobs.length > 0) await runPackageQa(jobs, me.id);
    const after = await openFindings(access.jobIds);
    const still = new Set(after.map((f) => `${f.segment_id}|${f.rule}`));
    const listed = qa.filter((q) => open.has(q.finding));
    result.qa = {
      listed: listed.length, answered,
      fixed: listed.filter((q) => savedIds.has(q.id) && !still.has(`${q.id}|${open.get(q.finding)!.rule}`)).length,
      ...countFindings(after),
    };
  }
  return result;
}
