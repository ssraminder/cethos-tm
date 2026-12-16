/**
 * Migration packages end to end against the real database and storage, with a
 * made-up package and a fixed stand-in for the drafts (nothing is sent to an
 * AI provider). Deletes everything it made.
 *
 *   npx tsx smoke/migration-e2e.ts
 *   npx tsx smoke/migration-e2e.ts --keep            leave it for a browser check
 *   npx tsx smoke/migration-e2e.ts --cleanup <packageId>
 */
import "./_load-env";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { parseTxlf } from "../src/lib/xliff/txlf";
import { getServiceClient } from "../src/lib/supabase/server";
import { addPackageFile, BUCKET, comparePackage, createPackage, exportPackageZip, getPackage, packageProgress } from "../src/lib/ecoa/migration/packages";
import { checkDraft, draftNextBatch, type DraftClient } from "../src/lib/ecoa/migration/draft";
import { addComment, commentsForJobs, confirmMatchingRows, deliverPackageFiles, packageAccess } from "../src/lib/ecoa/migration/review";
import { exportWorkbook, importWorkbook } from "../src/lib/ecoa/migration/workbook";
import { saveSegmentText } from "../src/lib/jobs/save-segment";
import { ingestPackage } from "../src/lib/ecoa/migration/ingest";
import { buildMigrationPackage, wrongLanguageFile } from "./fixtures/migration-package";

const PREFIX = "E2E-MIG-";

async function cleanup(packageId: string) {
  const sb = await getServiceClient();
  const pkg = await getPackage(packageId);
  if (!pkg) return console.log("already gone");
  if (!pkg.external_ref?.startsWith(PREFIX)) throw new Error("Refusing to delete a package this test did not create.");
  const { data: jobs } = await sb.from("jobs").select("id, source_storage_path").eq("package_id", packageId);
  const { data: refs } = await sb.from("migration_references").select("storage_path").eq("package_id", packageId);
  const ids = (jobs ?? []).map((j) => j.id as string);
  for (const id of ids) {
    const { error } = await sb.from("tm_units").delete().eq("meta->>job_id", id);
    if (error) throw new Error(error.message);
  }
  const paths = [...(jobs ?? []).map((j) => j.source_storage_path), ...(refs ?? []).map((r) => r.storage_path)].filter(Boolean) as string[];
  if (paths.length) await sb.storage.from(BUCKET).remove(paths);
  if (ids.length) { const { error } = await sb.from("jobs").delete().in("id", ids); if (error) throw new Error(error.message); }
  const { error } = await sb.from("migration_packages").delete().eq("id", packageId);
  if (error) throw new Error(error.message);
  console.log(`cleaned up package ${packageId} (${ids.length} files)`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--cleanup") return cleanup(args[1]);
  const keep = args.includes("--keep");
  const sb = await getServiceClient();
  const { data: pm } = await sb.from("profiles").select("id, email, role").eq("email", "pm@cethoscorp.com").single();
  const me = { id: pm!.id as string, role: pm!.role as string, email: pm!.email as string };

  const input = {
    name: "Sample diaries, Marathi", source_lang: "en-US", target_lang: "mr-IN", external_ref: `${PREFIX}${Date.now()}`,
    created_by: me.id, assigned_to: keep ? null : me.id, instructions: "Use the paper translation word for word.",
  };
  let pkg = await createPackage(input);
  console.log(`package ${pkg.id} (${pkg.reference})`);
  try {
    assert.equal((await createPackage(input)).id, pkg.id, "same external_ref opens the same package");

    // Files: a .zip with everything in it, then one for another language.
    const files = await buildMigrationPackage();
    const zip = new JSZip();
    files.forEach((f) => zip.file(`package/${f.name}`, f.buffer));
    const added = await addPackageFile(pkg, "package.zip", await zip.generateAsync({ type: "nodebuffer" }), me);
    assert.deepEqual(added.filter((a) => !a.ok), [], "every file in the .zip is read");
    const kind = new Map(added.map((a) => [a.filename, a.ok ? a.as : "error"]));
    assert.equal(kind.get("WBD-01-English-USA.docx"), "paper_source");
    assert.equal(kind.get("WBD-01-Marathi-India.docx"), "paper_target");
    assert.equal(kind.get("Master XCompare_SRD-02_(mobile)_en-US_5.xlsx"), "xcompare_report");
    const other = wrongLanguageFile();
    const refused = await addPackageFile(pkg, other.name, other.buffer, me);
    assert.ok(!refused[0].ok && /gu-IN/.test(refused[0].error), "a file for another language is refused");
    const again = await addPackageFile(pkg, files[0].name, files[0].buffer, me);
    assert.ok(!again[0].ok && /already/.test(again[0].error), "the same file is not added twice");

    // Compare.
    const summary = await comparePackage(pkg.id, me);
    console.log("compare", summary);
    const load = async () => {
      const { data: jobs } = await sb.from("jobs").select("id, source_filename, meta").eq("package_id", pkg.id);
      const wbd = jobs!.find((j) => j.source_filename.startsWith("WBD"))!;
      const srd = jobs!.find((j) => j.source_filename.startsWith("SRD"))!;
      const { data: segs } = await sb.from("segments").select("id, job_id, seq, source_text, target_text, status, target_origin, confirmed_by").in("job_id", [wbd.id, srd.id]).order("seq");
      const { data: mig } = await sb.from("segment_migration").select("*").eq("package_id", pkg.id);
      const m = new Map(mig!.map((x) => [x.segment_id, x]));
      const at = (job: string, seq: number) => { const s = segs!.find((x) => x.job_id === job && x.seq === seq)!; return { ...s, m: m.get(s.id)! }; };
      return { wbd, srd, W: (n: number) => at(wbd.id, n), S: (n: number) => at(srd.id, n) };
    };
    let d = await load();
    const pairing = (d.wbd.meta as { migration: { paper_source: string[]; paper_target: string[]; report: string | null } }).migration;
    assert.deepEqual(pairing, { report: null, paper_source: ["WBD-01-English-USA.docx"], paper_target: ["WBD-01-Marathi-India.docx"] });
    assert.match((d.srd.meta as { migration: { report: string } }).migration.report, /SRD-02/);
    for (const n of [1, 3, 6]) assert.equal(d.W(n).m.action, "keep", `row ${n} matches`);
    assert.equal(d.W(2).m.action, "edit");
    assert.equal(d.W(2).target_text, "कृपया आजच्या दिवसाबद्दल प्रत्येक प्रश्नाचे उत्तर द्या.", "validated wording restored");
    assert.equal(d.W(2).m.prefill_text, "कृपया प्रत्येक प्रश्नाचे उत्तर द्या.", "what the file had is kept for comparison");
    assert.equal(d.W(4).m.case_no, 2, "changed English is case 2");
    assert.equal(d.W(4).m.reference_text, "एका उत्तरावर गोल करा.");
    assert.equal(d.W(5).target_text, "{1}आज सकाळी{2} तुम्हाला किती ताजेतवाने वाटले?", "tags placed where the paper is underlined");
    assert.equal(d.W(7).target_text, "खूप जास्त", "empty row filled from the validated document");
    assert.equal(d.W(8).m.case_no, 3);
    assert.ok(d.W(9).m.flags.includes("needs_translation"));
    for (const n of [1, 2, 3, 4, 5]) assert.equal(d.S(n).m.action, "keep", `report row ${n} matches`);
    assert.ok([d.W(8), d.S(6)].some((r) => r.m.consistency), "same English, two translations is reported");
    assert.ok([d.W(1), d.W(2)].every((r) => r.status === "draft" && !r.confirmed_by), "nothing is confirmed by the check");

    // Drafts: refused while AI is off, then a fixed stand-in.
    const answers: DraftClient = async (_c, items) => items.map((it) => ({
      id: it.id,
      target: it.source.startsWith("Select") ? "एक उत्तर निवडा." : it.source.startsWith("Your answers") ? "तुमची उत्तरे या डिव्हाइसवर जतन केली आहेत." : it.current,
      reason: it.source.startsWith("Select") ? 'Changed "circle" to "select"; the rest follows the validated translation.' : "As an AI language model I translated this.",
      question: "",
    }));
    await assert.rejects(() => draftNextBatch(pkg.id, me, answers), /turned off/, "no drafting while AI is off");
    await sb.from("migration_packages").update({ third_party_ai_allowed: true }).eq("id", pkg.id);
    await assert.rejects(() => draftNextBatch(pkg.id, me, answers), /turned off/, "the file's own setting also counts");
    await sb.from("jobs").update({ third_party_ai_allowed: true }).eq("package_id", pkg.id);
    let left = 1;
    for (let i = 0; left > 0 && i < 10; i++) left = (await draftNextBatch(pkg.id, me, answers)).remaining;
    assert.equal(left, 0);
    d = await load();
    assert.equal(d.W(4).target_text, "एक उत्तर निवडा.");
    assert.equal(d.W(4).target_origin, "prepared");
    assert.equal(d.W(4).status, "draft");
    assert.equal(d.W(4).confirmed_by, null);
    assert.match(d.W(4).m.note, /circle/);
    assert.doesNotMatch(d.W(9).m.note, /\bAI\b|model/i, "notes never say how a draft was made");
    assert.equal(d.W(1).target_text, "दैनंदिन आरोग्य डायरी", "matching rows are never drafted over");
    assert.equal((await packageProgress(pkg.id)).reduce((s, f) => s + f.toDraft, 0), 0);
    assert.equal(checkDraft("How {1}now{2}?", { id: 1, target: "x {1}y", reason: "", question: "" }).ok, false, "broken tags refused");

    // A person's edit survives comparing again; a draft does too.
    const edit = await saveSegmentText({ me, segmentId: d.W(8).id, target: "पुढील", confirm: true, origin: "human" });
    assert.ok(edit.ok);
    await comparePackage(pkg.id, me);
    d = await load();
    assert.equal(d.W(8).target_text, "पुढील");
    assert.equal(d.W(8).status, "translated");
    assert.equal(d.W(4).target_text, "एक उत्तर निवडा.");
    assert.equal(d.S(6).m.consistency, "", "consistency clears once both say the same");

    if (keep) { console.log(`KEPT ${pkg.id}`); return; }

    // Linguist: confirm matching rows, Excel out, edit, back in.
    const access = (await packageAccess(pkg.id, me))!;
    assert.equal(await packageAccess(pkg.id, { id: crypto.randomUUID(), role: "translator" }), null, "other linguists cannot open it");
    const conf = await confirmMatchingRows(me, access.jobIds);
    assert.equal(conf.confirmed, 8);
    const out = await exportWorkbook(access, me.id);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out.buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("All rows")!;
    const all: string[] = [];
    wb.eachSheet((s) => s.eachRow((r) => r.eachCell((c) => all.push(String(c.value)))));
    const said = all.filter((t) => /\b(AI|Claude|LLM|machine|GPT|Anthropic)\b/i.test(t));
    assert.deepEqual(said, [], "the workbook never mentions AI");
    const col = (h: string) => { for (let i = 1; i <= ws.columnCount; i++) if (ws.getCell(1, i).value === h) return i; throw new Error(h); };
    const rowOf = (id: string) => { for (let i = 2; i <= ws.rowCount; i++) if (ws.getCell(i, col("Row ID")).value === id) return i; throw new Error(id); };
    const set = (id: string, h: string, v: string) => { ws.getCell(rowOf(id), col(h)).value = v; };
    set(d.W(2).id, "Confirmed", "Yes");
    set(d.W(4).id, "Final translation", "कृपया एक उत्तर निवडा.");
    set(d.W(4).id, "Confirmed", "Yes");
    set(d.W(4).id, "Your comment", "Please check with the client.");
    set(d.W(5).id, "Final translation", "{1}आज सकाळी तुम्हाला किती ताजेतवाने वाटले?"); // lost a tag
    set(d.W(5).id, "Confirmed", "Yes");
    set(d.W(9).id, "Final translation", "आपली उत्तरे जतन झाली.");
    assert.ok((await saveSegmentText({ me, segmentId: d.W(9).id, target: "मध्येच बदल.", confirm: false, origin: "human" })).ok);
    const res = await importWorkbook((await packageAccess(pkg.id, me))!, me, Buffer.from(await wb.xlsx.writeBuffer()));
    console.log("import", res);
    assert.equal(res.saved, 2);
    assert.equal(res.confirmed, 2);
    assert.equal(res.comments, 1);
    assert.equal(res.problems.length, 2, "the lost tag and the overtaken row are reported");
    d = await load();
    assert.equal(d.W(4).target_text, "कृपया एक उत्तर निवडा.");
    assert.equal(d.W(5).target_text, "{1}आज सकाळी{2} तुम्हाला किती ताजेतवाने वाटले?");
    assert.equal(d.W(9).target_text, "मध्येच बदल.");
    await assert.rejects(() => importWorkbook(access, me, Buffer.from("not excel")), /could not be opened/);
    assert.equal((await commentsForJobs(access.jobIds, me.id)).get(d.W(4).id)?.length, 1);
    assert.equal((await addComment({ id: crypto.randomUUID(), role: "translator" }, d.W(4).id, "hi")).ok, false);

    // Deliver: only finished files; broken tags block.
    let del = await deliverPackageFiles(me, access.jobIds);
    assert.equal(del.delivered, 0);
    for (const n of [5, 7, 9]) assert.ok((await saveSegmentText({ me, segmentId: d.W(n).id, target: n === 5 ? "{1}आज सकाळी तुम्हाला?" : d.W(n).target_text, confirm: true })).ok);
    assert.ok((await saveSegmentText({ me, segmentId: d.S(6).id, target: "पुढील", confirm: true })).ok);
    del = await deliverPackageFiles(me, access.jobIds);
    assert.equal(del.delivered, 1);
    assert.match(del.problems.join(), /tags/);
    assert.ok((await saveSegmentText({ me, segmentId: d.W(5).id, target: "{1}आज सकाळी{2} तुम्हाला किती ताजेतवाने वाटले?", confirm: true })).ok);
    del = await deliverPackageFiles(me, access.jobIds);
    assert.deepEqual(del, { delivered: 1, problems: [] });
    pkg = (await getPackage(pkg.id))!;
    assert.equal(pkg.status, "done");

    // A row whose tags were broken is named on the PM's page.
    assert.ok((await packageProgress(pkg.id)).every((f) => f.tagRows.length === 0));
    const wbdJob = (await packageProgress(pkg.id)).find((f) => f.filename.startsWith("WBD"))!.id;
    const { data: tagged } = await sb.from("segments").select("id, seq, target_text").eq("job_id", wbdJob).like("source_text", "%{1}%").limit(1).single();
    await sb.from("segments").update({ target_text: tagged!.target_text.replace("{2}", "") }).eq("id", tagged!.id);
    assert.deepEqual((await packageProgress(pkg.id)).find((f) => f.id === wbdJob)!.tagRows, [tagged!.seq]);
    await sb.from("segments").update({ target_text: tagged!.target_text }).eq("id", tagged!.id);

    // Finished files.
    const ex = await exportPackageZip(pkg.id);
    assert.deepEqual(ex.tagProblems, []);
    const back = await JSZip.loadAsync(ex.buffer);
    assert.equal(Object.keys(back.files).length, 2);
    const wbdXml = await back.file(/WBD/)[0].async("nodebuffer");
    const units = parseTxlf(wbdXml).units;
    assert.equal(units[3].target_text, "कृपया एक उत्तर निवडा.");
    assert.equal(units[4].target_text, "{1}आज सकाळी{2} तुम्हाला किती ताजेतवाने वाटले?");
    assert.match(wbdXml.toString("utf8"), /<bpt id="1" rid="1">&lt;u&gt;<\/bpt>आज सकाळी<ept id="2" rid="1">&lt;\/u&gt;<\/ept>/);

    // Sent by the portal in one call; repeating the call adds nothing.
    const sent = {
      name: "Sample sent by the portal", external_ref: `${PREFIX}API-${Date.now()}`, source_lang: "en", target_lang: "mr",
      third_party_ai_allowed: false, files: files.map((f) => ({ filename: f.name, b64: f.buffer.toString("base64") })),
    };
    const stepIds = [crypto.randomUUID(), crypto.randomUUID()];
    const first = await ingestPackage({ ...sent, step_id: stepIds[0] }, { id: crypto.randomUUID(), created_by: me.id });
    try {
      assert.equal(first.status, 201);
      assert.equal(first.body.target_lang, "mr-IN", "the files' own language is used");
      assert.equal((first.body.jobs as unknown[]).length, 2);
      assert.deepEqual(first.body.summary, summary, "compared on arrival, same result");
      const second = await ingestPackage({ ...sent, step_id: stepIds[1] }, { id: crypto.randomUUID(), created_by: me.id });
      assert.equal(second.status, 200);
      assert.equal(second.body.package_id, first.body.package_id);
      assert.deepEqual(second.body.problems, []);
      for (const step of stepIds) {
        const { data } = await sb.from("migration_packages").select("id").contains("meta", { step_ids: [step] }).maybeSingle();
        assert.equal(data?.id, first.body.package_id, "found again from either portal step");
      }
    } finally {
      await cleanup(first.body.package_id as string);
    }
    console.log("migration e2e OK");
  } finally {
    if (!keep) await cleanup(pkg.id);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
