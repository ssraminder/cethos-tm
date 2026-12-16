import Link from "next/link";
import { randomUUID } from "node:crypto";
import { PageHeader } from "@/components/AppShell";
import { requireRole } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { createPackageAction } from "../actions";

const label = "block text-xs font-semibold uppercase tracking-wide text-[color:var(--color-slate-500)] mb-1";
const field = "w-full rounded-md border border-[color:var(--color-slate-200)] bg-white px-3 py-2.5 text-sm";

export default async function NewMigrationPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const me = await requireRole(["admin", "pm"]);
  const sp = await searchParams;
  const sb = await getServiceClient();
  const [{ data: languages }, { data: clients }, { data: people }, { data: allProjects }] = await Promise.all([
    sb.from("languages").select("code, name").eq("enabled", true).order("name"),
    sb.from("clients").select("id, name").eq("active", true).order("name"),
    sb.from("profiles").select("id, full_name, email").in("role", ["translator", "reviewer"]).eq("status", "active").order("full_name"),
    sb.from("projects").select("id, name, reference, project_pms(pm_id)").in("status", ["draft", "active", "on_hold"]).order("created_at", { ascending: false }),
  ]);
  // A project with named PMs is listed only for them (and admins).
  const projects = (allProjects ?? []).filter((p) => {
    const pms = (p.project_pms ?? []) as Array<{ pm_id: string }>;
    return me.role === "admin" || pms.length === 0 || pms.some((x) => x.pm_id === me.id);
  });
  return (
    <>
      <PageHeader title="New migration package" subtitle="One package holds all the files for one target language. You add the files on the next page." />
      {sp.error && <div role="alert" className="mb-4 rounded-md border border-[color:var(--color-rose-100)] bg-[color:var(--color-rose-50)] text-[color:var(--color-rose-600)] px-3 py-2 text-sm">{sp.error}</div>}
      <form action={createPackageAction} className="bg-white rounded-xl border border-[color:var(--color-border)] p-6 max-w-3xl space-y-5">
        <input type="hidden" name="submission_id" value={randomUUID()} />
        <div>
          <label htmlFor="name" className={label}>Package name</label>
          <input id="name" name="name" required maxLength={200} placeholder="Client project number and language" className={field} />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {(["source_lang", "target_lang"] as const).map((n) => (
            <div key={n}>
              <label htmlFor={n} className={label}>{n === "source_lang" ? "Source language" : "Target language"}</label>
              <select id={n} name={n} required defaultValue={n === "source_lang" ? "en-US" : ""} className={field}>
                <option value="" disabled>Choose a language</option>
                {languages?.map((l) => <option key={l.code} value={l.code}>{l.name} ({l.code})</option>)}
              </select>
            </div>
          ))}
          <div>
            <label htmlFor="client_id" className={label}>Client (optional)</label>
            <select id="client_id" name="client_id" defaultValue="" className={field}>
              <option value="">None</option>
              {clients?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="project_id" className={label}>Project (optional)</label>
            <select id="project_id" name="project_id" defaultValue="" className={field}>
              <option value="">None</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.reference ? ` (${p.reference})` : ""}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="assigned_to" className={label}>Linguist (optional)</label>
            <select id="assigned_to" name="assigned_to" defaultValue="" className={field}>
              <option value="">Choose later</option>
              {people?.map((t) => <option key={t.id} value={t.id}>{t.full_name || t.email}</option>)}
            </select>
            <p className="text-xs text-[color:var(--color-slate-500)] mt-1">The linguist sees files as soon as you add them. Choose later if you want to compare first.</p>
          </div>
          <div>
            <label htmlFor="deadline" className={label}>Deadline (optional)</label>
            <input id="deadline" name="deadline" type="datetime-local" className={field} />
          </div>
        </div>
        <div>
          <label htmlFor="instructions" className={label}>Instructions for the linguist (optional)</label>
          <textarea id="instructions" name="instructions" rows={4} className={field} />
        </div>
        <div className="flex gap-3">
          <button type="submit" className="px-4 py-2.5 text-sm font-semibold rounded-md bg-[color:var(--color-navy)] text-white">Create package</button>
          <Link href="/pm/migrations" className="px-4 py-2.5 text-sm font-semibold rounded-md border border-[color:var(--color-slate-200)] bg-white">Cancel</Link>
        </div>
      </form>
    </>
  );
}
