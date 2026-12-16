/**
 * GlobalLink .txlf end to end against the real database and storage:
 * create a job from a synthetic eCOA file → segments → screen preview model
 * (as the editor builds it) → edit → export → re-parse. Cleans up after.
 *
 *   npx tsx smoke/txlf-e2e.ts            run and delete the job
 *   npx tsx smoke/txlf-e2e.ts --keep     leave the job (prints its id) for a browser check
 *   npx tsx smoke/txlf-e2e.ts --cleanup <jobId>
 */
import "./_load-env";
import assert from "node:assert/strict";
import { XMLValidator } from "fast-xml-parser";
import { createJobFromBuffer } from "../src/lib/jobs/create";
import { exportJobAsTxlf } from "../src/lib/jobs/txlf-export";
import { getServiceClient } from "../src/lib/supabase/server";
import { buildTxlfPreview } from "../src/lib/ecoa/txlf-preview";
import { parseTxlf } from "../src/lib/xliff/txlf";
import { buildSampleTxlf, SAMPLE_CONTEXT_URL } from "./fixtures/ecoa-sample";

const BUCKET = "cat-source-files";
const PM_EMAIL = "pm@cethoscorp.com";

async function cleanup(jobId: string) {
  const sb = await getServiceClient();
  const { data: job } = await sb.from("jobs").select("source_storage_path, external_ref").eq("id", jobId).maybeSingle();
  if (!job) return console.log(`job ${jobId} already gone`);
  if (!String(job.external_ref ?? "").startsWith("E2E-TXLF")) throw new Error("Refusing to delete a job this test did not create.");
  if (job.source_storage_path) await sb.storage.from(BUCKET).remove([job.source_storage_path]);
  const { error } = await sb.from("jobs").delete().eq("id", jobId);
  if (error) throw new Error(`delete failed: ${error.message}`);
  console.log(`cleaned up job ${jobId}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--cleanup") return cleanup(args[1]);
  const keep = args.includes("--keep");

  const sb = await getServiceClient();
  const { data: pm } = await sb.from("profiles").select("id").eq("email", PM_EMAIL).single();
  const xml = buildSampleTxlf();
  const units = parseTxlf(xml).units;

  const created = await createJobFromBuffer({
    source_buffer: Buffer.from(xml, "utf8"),
    source_filename: "Sample_Wellbeing_Diary_JSON-mr-IN.json.txlf",
    source_lang: "en-US",
    target_lang: "mr-IN",
    external_ref: `E2E-TXLF-${Date.now()}`,
    reference: undefined,
    source: "manual",
    created_by: pm!.id,
    assigned_to: pm!.id,
    third_party_ai_allowed: false,
    meta: { e2e: true },
  });
  const jobId = created.job_id;
  console.log(`created job ${jobId} (${created.reference}), ${created.segments} segments, format ${created.source_format}`);
  try {
    assert.equal(created.source_format, "txlf");
    assert.equal(created.segments, units.length, "one segment per translatable unit (locked unit skipped)");

    // Segments as stored.
    const { data: segs } = await sb.from("segments")
      .select("id, seq, source_text, target_text, status, meta").eq("job_id", jobId).order("seq");
    assert.equal(segs!.length, units.length);
    segs!.forEach((s, i) => assert.equal(s.source_text, units[i].source_text, `seq ${s.seq} source`));
    const tagged = segs!.find((s) => s.source_text.includes("{1}"))!;
    assert.equal(tagged.source_text, "How rested did you feel {1}this morning{2}?");
    assert.ok(segs!.some((s) => s.target_text === "पुढे"), "pre-filled GlobalLink target kept");
    assert.ok(!segs!.some((s) => s.source_text === "WBD-01"), "locked unit not offered for translation");
    assert.ok(!segs!.some((s) => s.target_text === "पर्याय"), "alt-trans target not taken as the translation");

    // Preview model from the stored original, as the editor page builds it.
    const { data: job } = await sb.from("jobs").select("source_storage_path").eq("id", jobId).single();
    const { data: file } = await sb.storage.from(BUCKET).download(job!.source_storage_path);
    const stored = Buffer.from(await file!.arrayBuffer()).toString("utf8");
    assert.equal(stored, xml, "stored original is byte-identical");
    const model = buildTxlfPreview(stored);
    assert.equal(model.warning, undefined);
    assert.equal(model.segmentCount, segs!.length, "preview numbering matches the job");
    assert.equal(model.contextUrl, SAMPLE_CONTEXT_URL);
    const seqs = model.entries.flatMap((e) => e.parts.flatMap((p) => (p.t === "seg" ? [p.seq] : [])));
    assert.deepEqual([...seqs].sort((a, b) => a - b), segs!.map((s) => s.seq), "every segment appears once in the preview");
    assert.deepEqual(model.entries.map((e) => e.key), ["a1", "a2", "a3", "a4", "b1", "b2", "b3", "b4"]);
    console.log(`preview: ${model.entries.length} fields over pages ${[...new Set(model.entries.map((e) => e.page))].join(", ")}`);

    // Export before any edit: byte-identical.
    const before = await exportJobAsTxlf(jobId);
    assert.ok(!("error" in before), "export ok");
    if ("error" in before) return;
    assert.equal(before.buffer.toString("utf8"), xml, "untouched export is byte-identical");

    // Edit like the editor does: write target + status.
    const edits: Record<number, string> = {
      [segs![0].seq]: "दैनिक आरोग्य दैनंदिनी",
      [tagged.seq]: "आज {1}सकाळी{2} तुम्हाला किती विश्रांती मिळाल्यासारखे वाटले?",
    };
    for (const [seq, text] of Object.entries(edits)) {
      const { error } = await sb.from("segments").update({ target_text: text, status: "translated" })
        .eq("job_id", jobId).eq("seq", Number(seq));
      assert.equal(error, null, error?.message);
    }

    const after = await exportJobAsTxlf(jobId);
    if ("error" in after) throw new Error(after.error);
    const out = after.buffer.toString("utf8");
    assert.equal(after.updated, 2);
    assert.deepEqual(after.unresolvedTags, []);
    assert.equal(XMLValidator.validate(out), true, "export is valid XML");
    assert.ok(out.includes(`<bpt id="1" rid="1">&lt;u&gt;</bpt>सकाळी<ept id="2" rid="1">&lt;/u&gt;</ept>`), "inline tags written back as tags");
    assert.ok(out.includes("<internal-file>") && out.includes("paragraph-2-5"), "skeleton kept");
    const re = parseTxlf(out).units;
    assert.equal(re.length, units.length);
    assert.equal(re[0].target_text, "दैनिक आरोग्य दैनंदिनी");
    assert.equal(after.filename, "Sample_Wellbeing_Diary_JSON-mr-IN.json.txlf");
    // Preview of the exported file still lines up.
    assert.equal(buildTxlfPreview(out).segmentCount, segs!.length);
    console.log("txlf e2e OK");
  } finally {
    if (keep) console.log(`kept job ${jobId}; remove with: npx tsx smoke/txlf-e2e.ts --cleanup ${jobId}`);
    else await cleanup(jobId);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
