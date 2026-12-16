/** The files (jobs) of one project: who may add to it, and progress per file. */
import { getServiceClient } from "@/lib/supabase/server";
import { readAll } from "@/lib/supabase/read-all";
import { checkTags, tagKinds } from "@/lib/jobs/tags";

/**
 * May this person manage the project? Admins always; a PM when the project
 * lists no PMs or lists them. This is the database's can_manage_project() rule,
 * but that function reads the signed-in database user, which the service
 * connection does not have, so asking it from the server always answered no.
 */
export async function canManageProject(me: { id: string; role: string }, projectId: string): Promise<boolean> {
  if (me.role === "admin") return true;
  if (me.role !== "pm") return false;
  const { data, error } = await (await getServiceClient()).from("project_pms").select("pm_id").eq("project_id", projectId);
  return !error && ((data ?? []).length === 0 || data!.some((p) => p.pm_id === me.id));
}

/** Null when this person may add jobs to the project and the assignee fits its vendor pool. */
export async function checkProjectForJob(me: { id: string; role: string }, projectId: string, assignee: string | null): Promise<string | null> {
  const sb = await getServiceClient();
  const [{ data: project }, mine, { data: pool }] = await Promise.all([
    sb.from("projects").select("id").eq("id", projectId).maybeSingle(),
    canManageProject(me, projectId),
    assignee ? sb.from("project_vendors").select("vendor_id").eq("project_id", projectId) : Promise.resolve({ data: [] as { vendor_id: string }[] }),
  ]);
  if (!project) return "Project not found.";
  if (!mine) return "You don't have access to that project.";
  if (assignee) {
    const { data: person } = await sb.from("profiles").select("status").eq("id", assignee).maybeSingle();
    if (person?.status !== "active") return "Choose an active linguist.";
    if ((pool ?? []).length > 0 && !pool!.some((p) => p.vendor_id === assignee)) return "This linguist isn't in the project's vendor pool.";
  }
  return null;
}

/** Formats that can be downloaded again as the original kind of file. */
export const DOWNLOADABLE = new Set(["docx", "json", "pptx", "sdlxliff", "sdlppx", "txlf", "xlsx"]);

export interface FileProgress { rows: number; confirmed: number; tagRows: number }

/** Rows, confirmed rows and rows with a tag problem, per job. */
export async function fileProgress(jobIds: string[]): Promise<Map<string, FileProgress>> {
  const out = new Map<string, FileProgress>(jobIds.map((id) => [id, { rows: 0, confirmed: 0, tagRows: 0 }]));
  if (jobIds.length === 0) return out;
  const sb = await getServiceClient();
  for (let i = 0; i < jobIds.length; i += 50) {
    const part = jobIds.slice(i, i + 50);
    const rows = await readAll<{ job_id: string; source_text: string; target_text: string | null; status: string; meta: { tags?: unknown; excluded?: unknown } | null }>((a, b) => sb
      .from("segments").select("job_id, source_text, target_text, status, meta").in("job_id", part).order("job_id").order("seq").range(a, b));
    for (const r of rows) {
      const p = out.get(r.job_id)!;
      p.rows += 1;
      if (r.status === "translated" || r.status === "reviewed") p.confirmed += 1;
      if (!r.meta?.excluded && checkTags(r.source_text, r.target_text ?? "", tagKinds(r.meta?.tags))) p.tagRows += 1;
    }
  }
  return out;
}
