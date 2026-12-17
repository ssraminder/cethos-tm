/**
 * Project files and formatting tags end to end, against the real database and
 * storage, with made-up files and a stand-in for the outside provider (nothing
 * is sent anywhere). Deletes everything it made.
 *
 *   npx tsx smoke/project-files-e2e.ts
 *   npx tsx smoke/project-files-e2e.ts --keep             leave it for a browser check
 *   npx tsx smoke/project-files-e2e.ts --cleanup <projectId>
 */
import "./_load-env";
import assert from "node:assert/strict";
import { createJobFromBuffer } from "../src/lib/jobs/create";
import { canManageProject, checkProjectForJob, fileProgress } from "../src/lib/jobs/project-files";
import { saveSegmentText } from "../src/lib/jobs/save-segment";
import { exportJobAsTxlf } from "../src/lib/jobs/txlf-export";
import { applyTagSuggestions, fixJobTags, suggestTags, type TagClient } from "../src/lib/qa/fix-tags";
import { finalizeDelivery } from "../src/lib/qa/deliver";
import { runQaForJob } from "../src/lib/qa/run";
import { getServiceClient } from "../src/lib/supabase/server";
import { parseTxlf } from "../src/lib/xliff/txlf";
import { buildTaggedTxlf } from "./fixtures/tagged-txlf";

const BUCKET = "cat-source-files";
const PREFIX = "E2E-PROJ-";

async function cleanup(projectId: string) {
  const sb = await getServiceClient();
  const { data: p } = await sb.from("projects").select("reference").eq("id", projectId).maybeSingle();
  if (!p) return console.log("already gone");
  if (!p.reference?.startsWith(PREFIX)) throw new Error("Refusing to delete a project this test did not create.");
  const { data: jobs } = await sb.from("jobs").select("id, source_storage_path").eq("project_id", projectId);
  for (const j of jobs ?? []) { const { error } = await sb.from("tm_units").delete().eq("meta->>job_id", j.id); if (error) throw new Error(error.message); }
  const paths = (jobs ?? []).map((j) => j.source_storage_path).filter(Boolean);
  if (paths.length) await sb.storage.from(BUCKET).remove(paths);
  if (jobs?.length) { const { error } = await sb.from("jobs").delete().in("id", jobs.map((j) => j.id)); if (error) throw new Error(error.message); }
  const { error } = await sb.from("projects").delete().eq("id", projectId);
  if (error) throw new Error(error.message);
  console.log(`cleaned up project ${projectId} (${(jobs ?? []).length} files)`);
}

/** Puts the pair around सकाळी, and spoils nothing else. */
const good: TagClient = async (_l, items) => items.map((i) => ({ id: i.id, target: i.target.replace(/\{\d+\}/g, "").replace("सकाळी", "{1}सकाळी{2}") }));
/** Right tags, but the words were changed: must never be used. */
const meddling: TagClient = async (_l, items) => items.map((i) => ({ id: i.id, target: `${i.target.replace(/\{\d+\}/g, "").replace("सकाळी", "{1}सकाळी{2}")} छान` }));

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--cleanup") return cleanup(args[1]);
  const sb = await getServiceClient();
  const { data: pm } = await sb.from("profiles").select("id, email, role").eq("email", "pm@cethoscorp.com").single();
  const me = { id: pm!.id as string, role: pm!.role as string, email: pm!.email as string };
  const { data: project, error } = await sb.from("projects").insert({ name: "Sample diaries", reference: `${PREFIX}${Date.now()}`, status: "active", created_by: me.id }).select("id").single();
  if (error) throw new Error(error.message);
  const pid = project!.id as string;
  console.log(`project ${pid}`);
  try {
    assert.equal(await canManageProject(me, pid), true, "a PM can open a project that lists no PMs");
    assert.equal(await canManageProject({ id: me.id, role: "translator" }, pid), false);
    assert.equal(await checkProjectForJob(me, pid, me.id), null);
    assert.match((await checkProjectForJob(me, "00000000-0000-4000-8000-000000000000", null))!, /not found/);
    if (args.includes("--empty")) return;

    const made = [];
    for (const name of ["Diary [phone] मराठी.json.txlf", "Diary_tablet.json.txlf"]) {
      made.push(await createJobFromBuffer({
        source_buffer: Buffer.from(buildTaggedTxlf(), "utf8"), source_filename: name, source_lang: "", target_lang: "",
        source: "manual", created_by: me.id, assigned_to: me.id, project_id: pid, qa_enabled: true, third_party_ai_allowed: false,
      }));
    }
    const [a, b] = made;
    assert.deepEqual([a.source_lang, a.target_lang], ["en-US", "mr-IN"], "languages come from the file");
    assert.deepEqual([a.tags_placed, a.tags_to_check], [2, 1]);
    await assert.rejects(createJobFromBuffer({ source_buffer: Buffer.from("Hello there."), source_filename: "x.txt", source_lang: "", target_lang: "", source: "manual", created_by: me.id }), /Choose the source and target language/);

    const rows = async (id: string) => (await sb.from("segments").select("id, seq, source_text, target_text, status, meta").eq("job_id", id).order("seq")).data!;
    let r = await rows(a.job_id);
    assert.equal(r[1].target_text, "{1}{2}{3}भारत (मराठी) v2.0{4}{5}{6}", "tags around the whole text");
    assert.equal(r[1].status, "translated", "a certain fix keeps the status");
    assert.equal(r[2].target_text, "आज सकाळी तुम्हाला किती ताजेतवाने वाटले?{1}{2}", "no tag is ever missing");
    assert.equal(r[2].status, "draft", "an uncertain one needs a person");
    assert.equal(r[3].target_text, "मदतीसाठी कृपया {1}555 0100{2} वर फोन करा.");
    assert.deepEqual((await fileProgress([a.job_id])).get(a.job_id), { rows: 4, confirmed: 3, tagRows: 1 });

    // Nothing is asked of an outside provider while the job's switch is off.
    let asked = 0;
    const counting: TagClient = async (l, i) => { asked += 1; return good(l, i); };
    assert.equal((await suggestTags(a.job_id, r, me.id, counting)).size, 0);
    assert.equal(asked, 0, "switch off: nothing sent");
    assert.deepEqual(await fixJobTags(a.job_id, me, counting), { fixed: 0, toConfirm: 0, byHand: [3] });

    // Confirmed with tags still wrong: delivery says which row.
    assert.ok((await saveSegmentText({ me, segmentId: r[2].id, target: r[2].target_text, confirm: true })).ok);
    const refused = await finalizeDelivery(a.job_id, me.id);
    assert.ok(!refused.ok && /row 3/.test(refused.error), JSON.stringify(refused));

    // Switch on: an answer that touches the words is thrown away, a clean one is a draft to confirm.
    await sb.from("jobs").update({ third_party_ai_allowed: true }).eq("id", a.job_id);
    assert.deepEqual(await fixJobTags(a.job_id, me, meddling), { fixed: 0, toConfirm: 0, byHand: [3] });
    assert.deepEqual(await fixJobTags(a.job_id, me, good), { fixed: 0, toConfirm: 1, byHand: [] });
    r = await rows(a.job_id);
    assert.equal(r[2].target_text, "आज {1}सकाळी{2} तुम्हाला किती ताजेतवाने वाटले?");
    assert.equal(r[2].status, "draft");
    const { data: log } = await sb.from("audit_log").select("meta").eq("action", "third_party_ai_call").eq("target_id", a.job_id);
    assert.equal(log!.filter((x) => x.meta.purpose === "tag_fix").length, 2, "each request is on record");

    // QA runs the tag check whatever the profile says, offers the fix, and takes it in one go.
    const bad = "भारत (मराठी) v2.0 {1} {2} {3} {4} {5} {6}";
    await sb.from("segments").update({ target_text: bad }).eq("id", r[1].id);
    await sb.from("segments").update({ status: "translated" }).eq("id", r[2].id);
    await sb.from("jobs").update({ third_party_ai_allowed: false }).eq("id", a.job_id);
    await runQaForJob(a.job_id, me.id);
    const find = async () => (await sb.from("qa_findings").select("rule, severity, suggested_target, resolved_at").in("segment_id", r.map((x) => x.id)).like("rule", "tag_%").is("resolved_at", null)).data!;
    const open = await find();
    assert.equal(open.length, 1);
    assert.deepEqual([open[0].rule, open[0].severity, open[0].suggested_target], ["tag_placement", "critical", "{1}{2}{3}भारत (मराठी) v2.0{4}{5}{6}"]);
    await sb.from("jobs").update({ status: "qa_review" }).eq("id", a.job_id);
    assert.deepEqual(await applyTagSuggestions(a.job_id, me), { fixed: 1, toConfirm: 0, byHand: [] });
    assert.equal((await find()).length, 0, "finding settled");

    // Confirming a row puts certain tags in by itself.
    const rb = await rows(b.job_id);
    const saved = await saveSegmentText({ me, segmentId: rb[1].id, target: "भारत (मराठी) v3.0", confirm: true });
    assert.ok(saved.ok && saved.target === "{1}{2}{3}भारत (मराठी) v3.0{4}{5}{6}");

    // Back into the client's file.
    const out = await exportJobAsTxlf(a.job_id);
    assert.ok(!("error" in out));
    if ("error" in out) return;
    assert.equal(out.filename, "Diary [phone] मराठी.json.txlf", "the real file name is kept");
    assert.deepEqual(out.unresolvedTags, []);
    assert.deepEqual(parseTxlf(out.buffer).units.map((u) => u.target_text), (await rows(a.job_id)).map((x) => x.target_text));
    if (!args.includes("--keep")) {
      const delivered = await finalizeDelivery(a.job_id, me.id);
      const { data: crit } = await sb.from("qa_findings").select("rule, message").in("segment_id", r.map((x) => x.id)).eq("severity", "critical").is("resolved_at", null);
      assert.ok(delivered.ok, JSON.stringify([delivered, crit]));
    }
    console.log("project files e2e OK");
  } finally {
    if (!args.includes("--keep")) await cleanup(pid);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
