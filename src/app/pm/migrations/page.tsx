import Link from "next/link";
import { PageHeader, PlaceholderCard } from "@/components/AppShell";
import { requireRole } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { PACKAGE_STATUS } from "./labels";

export default async function MigrationsPage() {
  await requireRole(["admin", "pm"]);
  const sb = await getServiceClient();
  const { data: packages } = await sb
    .from("migration_packages")
    .select("id, name, reference, source_lang, target_lang, status, deadline, created_at, jobs(id, status)")
    .order("created_at", { ascending: false })
    .limit(100);
  const { data: people } = await sb.from("migration_packages").select("id, profiles!migration_packages_assigned_to_fkey(full_name, email)").not("assigned_to", "is", null);
  const who = new Map((people ?? []).map((p) => {
    const x = (p as unknown as { profiles: { full_name: string | null; email: string } | null }).profiles;
    return [p.id as string, x?.full_name || x?.email || ""];
  }));
  return (
    <>
      <PageHeader
        title="eCOA migrations"
        subtitle="GlobalLink .txlf packages, checked against the paper translations."
        actions={<Link href="/pm/migrations/new" className="px-3 py-2 text-sm font-semibold rounded-md bg-[color:var(--color-navy)] text-white">New package</Link>}
      />
      {!packages?.length ? (
        <PlaceholderCard title="No packages yet" body="Make one package for each target language, then add the client's files to it." />
      ) : (
        <div className="bg-white rounded-xl border border-[color:var(--color-border)] overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[color:var(--color-slate-50)] text-[color:var(--color-slate-500)] text-xs uppercase tracking-wide">
              <tr>{["Package", "Languages", "Files", "Linguist", "Status", "Deadline"].map((h) => <th key={h} className="text-left px-4 py-2 font-bold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {packages.map((p) => {
                const jobs = p.jobs as Array<{ status: string }>;
                const done = jobs.filter((j) => ["delivered", "approved", "closed"].includes(j.status)).length;
                return (
                  <tr key={p.id} className="border-t border-[color:var(--color-border-soft)] hover:bg-[color:var(--color-slate-50)]">
                    <td className="px-4 py-2"><Link href={`/pm/migrations/${p.id}`} className="font-semibold text-[color:var(--color-teal-700)] hover:underline">{p.name}</Link><div className="mono text-xs text-[color:var(--color-slate-500)]">{p.reference}</div></td>
                    <td className="px-4 py-2 whitespace-nowrap">{p.source_lang} → {p.target_lang}</td>
                    <td className="px-4 py-2 whitespace-nowrap">{jobs.length}{done > 0 ? ` (${done} delivered)` : ""}</td>
                    <td className="px-4 py-2">{who.get(p.id) || "—"}</td>
                    <td className="px-4 py-2">{PACKAGE_STATUS[p.status] ?? p.status}</td>
                    <td className="px-4 py-2 text-xs">{p.deadline ? new Date(p.deadline).toLocaleString() : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
