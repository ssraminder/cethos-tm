"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServiceClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { runQa, finalizeDelivery } from "@/lib/qa/deliver";
import { checkTags, placeTags, tagKinds, wordsOnly } from "@/lib/jobs/tags";
import { settleTagFindings, TAG_RULES, writeToTms } from "@/lib/jobs/save-segment";
import { applyTagSuggestions, fixJobTags, type TagFixResult } from "@/lib/qa/fix-tags";
import { isStaffRole, recordSegmentEdit } from "@/lib/jobs/edit-access";

export type ActionResult<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

export async function runQaAction(jobId: string): Promise<ActionResult> {
  const me = await getCurrentUser();
  const result = await runQa(jobId, me.id);
  if (result.ok) revalidatePath(`/translator/editor/${jobId}`);
  return result;
}

export async function deliverAction(jobId: string): Promise<ActionResult> {
  const me = await getCurrentUser();
  const result = await finalizeDelivery(jobId, me.id);
  if (result.ok) revalidatePath(`/translator/editor/${jobId}`);
  return result;
}

/** @deprecated alias kept so existing callers don't break — same as deliverAction */
export const confirmDelivery = deliverAction;

const FindingActionSchema = z.object({
  finding_id: z.string().uuid(),
  note: z.string().max(2000).optional(),
});

interface FindingContext {
  finding: { id: string; segment_id: string; rule: string; suggested_target: string | null };
  segment: { id: string; job_id: string; seq: number | null; source_text: string; target_text: string | null; status: string | null; meta: { tags?: unknown } | null };
  job: { id: string; assigned_to: string | null; status: string; source_lang: string; target_lang: string };
}

async function loadFindingForAction(
  findingId: string,
  me: { id: string; role: string },
): Promise<FindingContext | { error: string }> {
  const supabase = await getServiceClient();
  const { data: f } = await supabase
    .from("qa_findings")
    .select("id, segment_id, rule, suggested_target")
    .eq("id", findingId)
    .maybeSingle();
  if (!f) return { error: "Finding not found" };

  const { data: seg } = await supabase
    .from("segments")
    .select("id, job_id, seq, source_text, target_text, status, meta")
    .eq("id", f.segment_id)
    .maybeSingle();
  if (!seg) return { error: "Segment not found" };

  const { data: job } = await supabase
    .from("jobs")
    .select("id, assigned_to, status, source_lang, target_lang")
    .eq("id", seg.job_id)
    .maybeSingle();
  if (!job) return { error: "Job not found" };

  // The assigned translator, or an admin/PM (staff may act on any job; the
  // change is recorded in segment_edits).
  if (job.assigned_to !== me.id && !isStaffRole(me.role)) return { error: "Not your job" };
  if (job.status !== "qa_review") return { error: `Cannot act on findings in '${job.status}'` };

  return { finding: f as FindingContext["finding"], segment: seg as FindingContext["segment"], job: job as FindingContext["job"] };
}

/** Put a corrected translation into a row under QA review, with its history and TM entry. */
async function applyFix(me: { id: string; email: string; role: string }, ctx: FindingContext, target: string): Promise<string | null> {
  const { segment, job } = ctx;
  const kinds = tagKinds(segment.meta?.tags);
  const placed = placeTags(segment.source_text, target.trim(), kinds);
  const text = placed.sure ? placed.text : target.trim();
  const supabase = await getServiceClient();
  const { error } = await supabase.from("segments").update({ target_text: text, target_origin: "tm_edited" }).eq("id", segment.id);
  if (error) return error.message;
  await recordSegmentEdit({
    me, jobId: job.id, jobStatus: job.status, segmentId: segment.id, seq: segment.seq, action: "qa_edit", asStaff: job.assigned_to !== me.id,
    before: { target_text: segment.target_text ?? "", status: segment.status }, after: { target_text: text, status: segment.status },
  });
  await writeToTms({ jobId: job.id, segmentId: segment.id, source: segment.source_text, target: text, sourceLang: job.source_lang, targetLang: job.target_lang, userId: me.id });
  if (!checkTags(segment.source_text, text, kinds)) await settleTagFindings([segment.id]);
  return null;
}

export async function acceptFindingAction(formData: FormData): Promise<ActionResult> {
  const me = await getCurrentUser();
  const parsed = FindingActionSchema.safeParse({ finding_id: formData.get("finding_id") });
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  const ctx = await loadFindingForAction(parsed.data.finding_id, me);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { finding, segment, job } = ctx;

  const suggested = finding.suggested_target;
  if (!suggested || suggested.trim().length === 0) {
    return { ok: false, error: "No suggested target on this finding" };
  }

  // A tag suggestion changes tags only; if the words were edited since, place the tags in the new words.
  const current = segment.target_text ?? "";
  if (TAG_RULES.includes(finding.rule) && wordsOnly(suggested) !== wordsOnly(current)) {
    const again = placeTags(segment.source_text, current, tagKinds(segment.meta?.tags));
    if (!again.sure) return { ok: false, error: "The words changed after this suggestion. Use Edit & save to put the tags in place." };
  }
  const problem = await applyFix(me, ctx, TAG_RULES.includes(finding.rule) && wordsOnly(suggested) !== wordsOnly(current) ? current : suggested);
  if (problem) return { ok: false, error: problem };
  const supabase = await getServiceClient();

  await supabase
    .from("qa_findings")
    .update({ resolved_at: new Date().toISOString(), reviewer_action: "accept" })
    .eq("id", parsed.data.finding_id);

  revalidatePath(`/translator/editor/${job.id}`);
  return { ok: true };
}

export async function rejectFindingAction(formData: FormData): Promise<ActionResult> {
  const me = await getCurrentUser();
  const parsed = FindingActionSchema.safeParse({
    finding_id: formData.get("finding_id"),
    note: formData.get("note") ?? undefined,
  });
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  const ctx = await loadFindingForAction(parsed.data.finding_id, me);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { job } = ctx;

  const supabase = await getServiceClient();
  await supabase
    .from("qa_findings")
    .update({
      resolved_at: new Date().toISOString(),
      reviewer_action: "reject",
      reviewer_note: parsed.data.note ?? null,
    })
    .eq("id", parsed.data.finding_id);

  revalidatePath(`/translator/editor/${job.id}`);
  return { ok: true };
}

const EditFindingSchema = z.object({
  finding_id: z.string().uuid(),
  new_target: z.string().min(1).max(20_000),
});

export async function editAndResolveFindingAction(formData: FormData): Promise<ActionResult> {
  const me = await getCurrentUser();
  const parsed = EditFindingSchema.safeParse({
    finding_id: formData.get("finding_id"),
    new_target: formData.get("new_target"),
  });
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  const ctx = await loadFindingForAction(parsed.data.finding_id, me);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { job } = ctx;
  const problem = await applyFix(me, ctx, parsed.data.new_target);
  if (problem) return { ok: false, error: problem };
  const supabase = await getServiceClient();

  await supabase
    .from("qa_findings")
    .update({ resolved_at: new Date().toISOString(), reviewer_action: "edit" })
    .eq("id", parsed.data.finding_id);

  revalidatePath(`/translator/editor/${job.id}`);
  return { ok: true };
}

/** Put the source's tags right in every row of the job that needs it. */
export async function fixTagsAction(jobId: string): Promise<ActionResult<TagFixResult>> {
  const me = await getCurrentUser();
  try {
    const res = await fixJobTags(jobId, me);
    revalidatePath(`/translator/editor/${jobId}`);
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The tags could not be fixed." };
  }
}

/** QA review: accept every suggested tag fix at once. */
export async function applyTagSuggestionsAction(jobId: string): Promise<ActionResult<TagFixResult>> {
  const me = await getCurrentUser();
  try {
    const res = await applyTagSuggestions(jobId, me);
    revalidatePath(`/translator/editor/${jobId}`);
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The tags could not be fixed." };
  }
}
