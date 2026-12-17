"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServiceClient } from "@/lib/supabase/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { findMatchesForSegment, type TmMatch } from "@/lib/tm/match";
import { translate, getDefaultEngine, isThirdPartyEngine, type MtSuggestion } from "@/lib/mt";
import { saveSegmentText, TARGET_ORIGINS } from "@/lib/jobs/save-segment";
import { isThirdPartyAiAllowed, auditThirdPartyAiCall, THIRD_PARTY_AI_OFF_MESSAGE } from "@/lib/ai-policy";

const SaveSchema = z.object({
  segment_id: z.string().uuid(),
  target_text: z.string().max(20_000),
  confirm: z.string().optional(),
  /**
   * Provenance of target_text. Optional — if omitted we leave the column
   * alone (so saves from places that don't yet track origin don't reset it).
   */
  origin: z
    .enum(TARGET_ORIGINS)
    .optional(),
});

export type SaveResult = { ok: true; target: string } | { ok: false; error: string };

export async function saveSegmentAction(formData: FormData): Promise<SaveResult> {
  const me = await getCurrentUser();
  const parsed = SaveSchema.safeParse({
    segment_id: formData.get("segment_id"),
    target_text: formData.get("target_text"),
    confirm: formData.get("confirm") ?? undefined,
    origin: formData.get("origin") || undefined,
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };

  const { segment_id, target_text, confirm, origin } = parsed.data;
  const res = await saveSegmentText({ me, segmentId: segment_id, target: target_text, confirm: !!confirm, origin });
  if (!res.ok) return res;
  revalidatePath(`/translator/editor/${res.jobId}`);
  return { ok: true, target: res.target };
}

const FindSchema = z.object({
  job_id: z.string().uuid(),
  source_text: z.string().min(1).max(5_000),
});

export type FindResult = { ok: true; matches: TmMatch[] } | { ok: false; error: string };

export async function findMatchesAction(input: { job_id: string; source_text: string }): Promise<FindResult> {
  const me = await getCurrentUser();
  const parsed = FindSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };

  // Authorization: must be assigned to job OR staff
  const supabase = await getServiceClient();
  const { data: job } = await supabase.from("jobs").select("assigned_to, reviewer_id").eq("id", parsed.data!.job_id).maybeSingle();
  if (!job) return { ok: false, error: "Job not found" };
  const ok = job.assigned_to === me.id || job.reviewer_id === me.id || me.role === "admin" || me.role === "pm";
  if (!ok) return { ok: false, error: "Forbidden" };

  try {
    const matches = await findMatchesForSegment(parsed.data!.job_id, parsed.data!.source_text, 5);
    return { ok: true, matches };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Match failed" };
  }
}

export type MtResult = { ok: true; suggestion: MtSuggestion } | { ok: false; error: string };

const MtSchema = z.object({ segment_id: z.string().uuid() });

export async function getMtAction(input: { segment_id: string }): Promise<MtResult> {
  const me = await getCurrentUser();
  const parsed = MtSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  const supabase = await getServiceClient();
  const { data: seg } = await supabase
    .from("segments")
    .select("id, job_id, source_text, jobs!inner(assigned_to, reviewer_id, source_lang, target_lang)")
    .eq("id", parsed.data!.segment_id)
    .maybeSingle();
  if (!seg) return { ok: false, error: "Segment not found" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const job = (seg as any).jobs;
  const ok = job.assigned_to === me.id || job.reviewer_id === me.id || me.role === "admin" || me.role === "pm";
  if (!ok) return { ok: false, error: "Forbidden" };

  // Outside MT providers only run when the job's third-party AI switch is on.
  const engine = getDefaultEngine();
  if (isThirdPartyEngine(engine)) {
    if (!(await isThirdPartyAiAllowed(seg.job_id))) {
      return { ok: false, error: THIRD_PARTY_AI_OFF_MESSAGE };
    }
    await auditThirdPartyAiCall({
      jobId: seg.job_id,
      provider: engine,
      purpose: "machine_translation",
      actorId: me.id,
      actorEmail: me.email,
      meta: { segment_id: seg.id },
    });
  }

  try {
    const suggestion = await translate(
      {
        source_text: seg.source_text,
        source_lang: job.source_lang,
        target_lang: job.target_lang,
      },
      engine,
    );
    // Persist on segment so the editor can show "MT used X%" and analytics can compute MT usage.
    await supabase.from("segments").update({
      mt_engine: suggestion.engine,
      mt_suggestion: suggestion.target_text,
    }).eq("id", parsed.data!.segment_id);
    return { ok: true, suggestion };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "MT failed" };
  }
}
