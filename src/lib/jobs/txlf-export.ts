import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import { spliceTxlf, type TxlfSegment } from "@/lib/xliff/txlf";
import type { InlineTag } from "@/lib/xliff/tags";

const STORAGE_BUCKET = "cat-source-files";

/**
 * Return a GlobalLink job's original .txlf with the translations written in,
 * under its original filename, so it can go straight back to GlobalLink.
 */
export async function exportJobAsTxlf(jobId: string): Promise<
  { buffer: Buffer; filename: string; updated: number; unresolvedTags: number[] } | { error: string }
> {
  const supabase = await getServiceClient();
  const { data: job } = await supabase
    .from("jobs")
    .select("id, source_filename, source_format, source_storage_path")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) return { error: "Job not found" };
  if (job.source_format !== "txlf" || !job.source_storage_path) {
    return { error: "This job was not created from a GlobalLink .txlf file." };
  }

  const { data: file, error: dlErr } = await supabase.storage
    .from(STORAGE_BUCKET)
    .download(job.source_storage_path);
  if (dlErr || !file) return { error: `Could not read the original file: ${dlErr?.message ?? "missing"}` };
  const originalXml = Buffer.from(await file.arrayBuffer()).toString("utf8");

  const segs = await readAll<{ seq: number; target_text: string; status: string; meta: { tags?: unknown } | null }>((from, to) => supabase
    .from("segments")
    .select("seq, target_text, status, meta")
    .eq("job_id", jobId)
    .order("seq", { ascending: true })
    .range(from, to));

  const bySeq = new Map<number, TxlfSegment>();
  for (const s of segs) {
    const tags = Array.isArray(s.meta?.tags) ? (s.meta!.tags as InlineTag[]) : null;
    bySeq.set(s.seq, { target_text: s.target_text, status: s.status, tags });
  }

  const result = spliceTxlf(originalXml, bySeq);
  return {
    buffer: Buffer.from(result.xml, "utf8"),
    filename: job.source_filename,
    updated: result.updated,
    unresolvedTags: result.unresolvedTags,
  };
}
