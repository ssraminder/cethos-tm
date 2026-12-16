"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getServiceClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/current-user";
import { createJobFromBuffer, type CreateJobResult } from "@/lib/jobs/create";
import { checkProjectForJob } from "@/lib/jobs/project-files";
import { audit } from "@/lib/auth/audit";

const Schema = z.object({
  source_lang: z.string().min(2).max(10),
  target_lang: z.string().min(2).max(10),
  reference: z.string().max(64).optional(),
  assigned_to: z.string().uuid().optional().or(z.literal("")),
  deadline: z.string().optional(),
  project_id: z.string().uuid().optional().or(z.literal("")),
  qa_enabled: z.string().optional(),
  third_party_ai_allowed: z.string().optional(),
  submission_id: z.string().uuid().optional(),
});

async function findJobBySubmission(submissionId: string): Promise<string | null> {
  const service = await getServiceClient();
  const { data } = await service
    .from("jobs")
    .select("id")
    .eq("meta->>submission_id", submissionId)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

export async function createJobFromUploadAction(formData: FormData): Promise<void> {
  const me = await requireRole(["admin", "pm"]);

  const parsed = Schema.safeParse({
    source_lang: formData.get("source_lang"),
    target_lang: formData.get("target_lang"),
    reference: formData.get("reference") || undefined,
    assigned_to: formData.get("assigned_to") || undefined,
    deadline: formData.get("deadline") || undefined,
    project_id: formData.get("project_id") || undefined,
    qa_enabled: formData.get("qa_enabled") || undefined,
    third_party_ai_allowed: formData.get("third_party_ai_allowed") || undefined,
    submission_id: formData.get("submission_id") || undefined,
  });
  if (!parsed.success) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "Invalid input")}`);
  }
  const { source_lang, target_lang, reference: refOverride, assigned_to, deadline, project_id } = parsed.data!;
  const submissionId = parsed.data!.submission_id ?? null;
  const qaEnabled = parsed.data!.qa_enabled === "1";
  const thirdPartyAiAllowed = parsed.data!.third_party_ai_allowed === "1";
  if (source_lang === target_lang) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent("Source and target languages must differ.")}`);
  }

  // A resubmit of the same rendered form (double click, browser retry,
  // refresh) must not create a second job. If this form already produced a
  // job, open it instead of reading the file again.
  if (submissionId) {
    const existing = await findJobBySubmission(submissionId);
    if (existing) redirect(`/pm/jobs/${existing}?created=1&duplicate=1`);
  }

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent("Please attach a source file.")}`);
  }
  if (file!.size > 50 * 1024 * 1024) {
    redirect(`/pm/jobs/new?error=${encodeURIComponent("File too large. Max 50 MB.")}`);
  }

  if (project_id) {
    const problem = await checkProjectForJob(me, project_id, assigned_to || null);
    if (problem) redirect(`/pm/jobs/new?project=${project_id}&error=${encodeURIComponent(problem)}`);
  }

  let job: CreateJobResult | null = null;
  let error = "";
  try {
    job = await createJobFromBuffer({
      source_buffer: Buffer.from(await file!.arrayBuffer()),
      source_filename: file!.name,
      source_mime_type: file!.type,
      source_lang, target_lang,
      reference: refOverride,
      source: "manual",
      created_by: me.id,
      assigned_to: assigned_to || null,
      deadline: deadline || null,
      project_id: project_id || null,
      qa_enabled: qaEnabled,
      third_party_ai_allowed: thirdPartyAiAllowed,
      meta: submissionId ? { submission_id: submissionId } : {},
    });
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not create the job.";
  }
  if (!job) {
    // A parallel request for the same form may have won the race (unique
    // submission id). Open the job it created rather than reporting an error.
    const existing = submissionId ? await findJobBySubmission(submissionId) : null;
    if (existing) redirect(`/pm/jobs/${existing}?created=1&duplicate=1`);
    redirect(`/pm/jobs/new?${project_id ? `project=${project_id}&` : ""}error=${encodeURIComponent(error)}`);
  }
  const { job_id: jobId, reference, source_format: format } = job!;

  const h = await headers();
  await audit({
    category: "job",
    action: "job_created_manual",
    actorId: me.id,
    actorEmail: me.email,
    targetType: "job",
    targetId: jobId,
    ip: h.get("x-forwarded-for")?.split(",")[0].trim() || null,
    userAgent: h.get("user-agent") ?? null,
    meta: {
      reference,
      source_lang: job!.source_lang,
      target_lang: job!.target_lang,
      filename: file!.name,
      format,
      segments: job!.segments,
      words: job!.words,
      tags_placed: job!.tags_placed,
      assigned_to: assigned_to || null,
    },
  });

  redirect(`/pm/jobs/${jobId}?created=1`);
}
