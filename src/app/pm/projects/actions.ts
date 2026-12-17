"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/auth/audit";
import { requireRole } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { createJobFromBuffer, type CreateJobResult } from "@/lib/jobs/create";
import { canManageProject, checkProjectForJob } from "@/lib/jobs/project-files";
import { safeName } from "@/lib/jobs/storage-name";

const BUCKET = "cat-source-files";
type Result<T> = ({ ok: true } & T) | { ok: false; error: string };
const NO_ACCESS = "You don't have access to that project.";
const incoming = (projectId: string) => `projects/${projectId}/incoming/`;

/** A one-time address the browser sends one file to, so large files do not pass through this server. */
export async function startProjectUploadAction(projectId: string, filename: string): Promise<Result<{ path: string; token: string }>> {
  const me = await requireRole(["admin", "pm"]);
  if (!z.string().uuid().safeParse(projectId).success || !(await canManageProject(me, projectId))) return { ok: false, error: NO_ACCESS };
  const sb = await getServiceClient();
  const path = `${incoming(projectId)}${crypto.randomUUID()}-${safeName(filename)}`;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: error?.message ?? "Could not start the upload." };
  return { ok: true, path, token: data.token };
}

const Options = z.object({
  source_lang: z.string().max(10),
  target_lang: z.string().max(10),
  assigned_to: z.string().uuid().or(z.literal("")),
  deadline: z.string().max(40),
  qa_enabled: z.boolean(),
  third_party_ai_allowed: z.boolean(),
});
export type UploadOptions = z.infer<typeof Options>;

/** Turn one uploaded file into a job of the project. Called once per file. */
export async function finishProjectUploadAction(projectId: string, path: string, filename: string, options: UploadOptions): Promise<Result<{ job: CreateJobResult }>> {
  const me = await requireRole(["admin", "pm"]);
  const opt = Options.safeParse(options);
  if (!opt.success) return { ok: false, error: "Check the languages, linguist and deadline." };
  if (!z.string().uuid().safeParse(projectId).success || !path.startsWith(incoming(projectId)) || path.includes("..")) return { ok: false, error: NO_ACCESS };
  const o = opt.data;
  const problem = await checkProjectForJob(me, projectId, o.assigned_to || null);
  if (problem) return { ok: false, error: problem };

  const sb = await getServiceClient();
  const name = filename.replace(/^.*[\\/]/, "").slice(0, 250);
  let created: CreateJobResult | null = null;
  try {
    const { data, error } = await sb.storage.from(BUCKET).download(path);
    if (error || !data) return { ok: false, error: "The file did not arrive. Please try again." };
    const { data: project } = await sb.from("projects").select("client_id").eq("id", projectId).maybeSingle();
    created = await createJobFromBuffer({
      source_buffer: Buffer.from(await data.arrayBuffer()), source_filename: name,
      source_lang: o.source_lang, target_lang: o.target_lang, source: "manual", created_by: me.id,
      assigned_to: o.assigned_to || null, deadline: o.deadline ? new Date(o.deadline).toISOString() : null,
      client_id: project?.client_id ?? null, project_id: projectId,
      qa_enabled: o.qa_enabled, third_party_ai_allowed: o.third_party_ai_allowed,
    });
    await audit({
      category: "job", action: "job_created_manual", actorId: me.id, actorEmail: me.email, targetType: "job", targetId: created.job_id,
      meta: { reference: created.reference, project_id: projectId, filename: name, format: created.source_format, segments: created.segments, words: created.words, tags_placed: created.tags_placed },
    });
  } catch (e) {
    if (!created) return { ok: false, error: e instanceof Error ? e.message : "Could not read this file." };
  } finally {
    await sb.storage.from(BUCKET).remove([path]);
  }
  revalidatePath(`/pm/projects/${projectId}`);
  return { ok: true, job: created! };
}

const Assign = z.object({ project_id: z.string().uuid(), target_lang: z.string().max(10), assigned_to: z.string().uuid("Choose a linguist.") });

/** Give every file that nobody has started, in one language, to one linguist. */
export async function assignProjectFilesAction(formData: FormData): Promise<void> {
  const me = await requireRole(["admin", "pm"]);
  const p = Assign.safeParse(Object.fromEntries(formData));
  if (!p.success) redirect(`/pm/projects/${String(formData.get("project_id") ?? "")}?error=${encodeURIComponent(p.error.issues[0]?.message ?? "Check the form.")}`);
  const { project_id, target_lang, assigned_to } = p.data!;
  const problem = await checkProjectForJob(me, project_id, assigned_to);
  if (problem) redirect(`/pm/projects/${project_id}?error=${encodeURIComponent(problem)}`);
  const sb = await getServiceClient();
  const { data, error } = await sb.from("jobs").update({ assigned_to, status: "assigned" })
    .eq("project_id", project_id).eq("target_lang", target_lang).is("package_id", null).in("status", ["draft", "assigned"]).select("id");
  if (error) redirect(`/pm/projects/${project_id}?error=${encodeURIComponent(error.message)}`);
  await audit({ category: "job", action: "project_files_assigned", actorId: me.id, actorEmail: me.email, targetType: "project", targetId: project_id, meta: { target_lang, to: assigned_to, jobs: (data ?? []).map((j) => j.id) } });
  revalidatePath(`/pm/projects/${project_id}`);
  redirect(`/pm/projects/${project_id}?assigned=${(data ?? []).length}`);
}
