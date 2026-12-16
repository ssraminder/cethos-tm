import Link from "next/link";
import { getServiceClient } from "@/lib/supabase/server";
import { DOWNLOADABLE, fileProgress } from "@/lib/jobs/project-files";
import { assignProjectFilesAction } from "../actions";
import { AddFiles } from "./AddFiles";

/** Everything about a project's files: add, assign, follow, open, download. Used by the PM and the admin page. */
export async function ProjectFiles({ projectId, assigned }: { projectId: string; assigned?: string }) {
  const sb = await getServiceClient();
  const [{ data: jobs }, { data: languages }, { data: pool }, { data: everyone }] = await Promise.all([
    sb.from("jobs").select("id, reference, source_filename, source_format, status, source_lang, target_lang, deadline, assigned_to, package_id, profiles!jobs_assigned_to_fkey(full_name, email)")
      .eq("project_id", projectId).order("target_lang").order("source_filename").order("created_at"),
    sb.from("languages").select("code, name").eq("enabled", true).order("name"),
    sb.from("project_vendors").select("vendor_id").eq("project_id", projectId),
    sb.from("profiles").select("id, email, full_name").in("role", ["translator", "reviewer"]).eq("status", "active").order("full_name"),
  ]);
  const inPool = new Set((pool ?? []).map((p) => p.vendor_id));
  const linguists = (everyone ?? []).filter((p) => inPool.size === 0 || inPool.has(p.id)).map((p) => ({ id: p.id as string, label: (p.full_name || p.email) as string }));
  const files = jobs ?? [];
  const progress = await fileProgress(files.map((j) => j.id));
  const toAssign = [...new Set(files.filter((j) => !j.package_id && (j.status === "draft" || j.status === "assigned")).map((j) => j.target_lang as string))];
  const canDownload = files.filter((j) => DOWNLOADABLE.has(j.source_format) && j.status !== "cancelled").length;
  const th = "text-left px-4 py-2 font-bold";

  return (
    <>
      <AddFiles projectId={projectId} languages={languages ?? []} linguists={linguists} existing={files.filter((j) => j.status !== "cancelled").map((j) => j.source_filename)} />
      {assigned && <p role="status" className="mb-4 rounded-md border border-[color:var(--color-emerald-100)] bg-[color:var(--color-emerald-50)] text-[color:var(--color-emerald-700)] px-3 py-2 text-sm">{Number(assigned) || 0} file{assigned === "1" ? "" : "s"} assigned.</p>}
      <section className="bg-white rounded-xl border border-[color:var(--color-border)] overflow-hidden mb-6" aria-labelledby="project-jobs">
        <div className="px-5 py-3 flex flex-wrap items-center gap-3 border-b border-[color:var(--color-border-soft)]">
          <h2 id="project-jobs" className="text-sm font-bold text-[color:var(--color-navy)] mr-auto">Files in this project ({files.length})</h2>
          {toAssign.length > 0 && (
            <form action={assignProjectFilesAction} className="flex flex-wrap items-center gap-2 text-xs">
              <input type="hidden" name="project_id" value={projectId} />
              <label htmlFor="assign-to" className="font-semibold text-[color:var(--color-slate-600)]">Assign all not started</label>
              {toAssign.length === 1 ? <input type="hidden" name="target_lang" value={toAssign[0]} /> : (
                <select name="target_lang" aria-label="Language" className="rounded-md border border-[color:var(--color-slate-200)] bg-white px-2 py-1.5">
                  {toAssign.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
              )}
              <select id="assign-to" name="assigned_to" required defaultValue="" className="max-w-44 rounded-md border border-[color:var(--color-slate-200)] bg-white px-2 py-1.5">
                <option value="" disabled>Choose a linguist</option>
                {linguists.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
              <button type="submit" className="px-2.5 py-1.5 font-semibold rounded-md bg-[color:var(--color-navy)] text-white">Assign</button>
            </form>
          )}
          {canDownload > 0 && <a href={`/api/projects/${projectId}/files`} className="px-2.5 py-1.5 text-xs font-semibold rounded-md border border-[color:var(--color-slate-200)] bg-white hover:bg-[color:var(--color-slate-50)]">Download all (.zip)</a>}
        </div>
        {files.length === 0 ? (
          <p className="p-6 text-sm text-[color:var(--color-slate-500)] text-center">No files yet. Add them above.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[color:var(--color-slate-50)] text-[color:var(--color-slate-500)] text-xs uppercase tracking-wide">
                <tr><th className={th}>File</th><th className={th}>Languages</th><th className={th}>Confirmed</th><th className={th}>Status</th><th className={th}>Linguist</th><th className={th}>Deadline</th><th className={th}><span className="sr-only">Open</span></th></tr>
              </thead>
              <tbody>
                {files.map((j) => {
                  const p = progress.get(j.id)!;
                  const who = (j as unknown as { profiles: { full_name: string | null; email: string } | null }).profiles;
                  return (
                    <tr key={j.id} className="border-t border-[color:var(--color-border-soft)] align-top">
                      <td className="px-4 py-2 min-w-56"><Link href={`/pm/jobs/${j.id}`} className="font-semibold text-[color:var(--color-navy)] hover:underline break-all">{j.source_filename}</Link><div className="text-xs text-[color:var(--color-slate-500)] mono">{j.reference}</div></td>
                      <td className="px-4 py-2 whitespace-nowrap">{j.source_lang} → {j.target_lang}</td>
                      <td className="px-4 py-2 whitespace-nowrap">{p.confirmed} of {p.rows}
                        {p.tagRows > 0 && <div><Link href={`/translator/editor/${j.id}?filter=tags`} className="text-xs font-semibold text-[color:var(--color-rose-600)] hover:underline">Tags wrong in {p.tagRows}</Link></div>}
                      </td>
                      <td className="px-4 py-2 capitalize">{j.status.replaceAll("_", " ")}</td>
                      <td className="px-4 py-2">{who ? who.full_name || who.email : "Not assigned"}</td>
                      <td className="px-4 py-2 text-xs text-[color:var(--color-slate-500)]">{j.deadline ? new Date(j.deadline).toLocaleString() : "None"}</td>
                      <td className="px-4 py-2 whitespace-nowrap"><Link href={`/translator/editor/${j.id}`} className="text-[color:var(--color-teal-700)] font-semibold hover:underline">Open editor</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
