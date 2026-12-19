import Link from "next/link";
import { notFound } from "next/navigation";
import { KpiCard, PageHeader } from "@/components/AppShell";
import { getCurrentUser } from "@/lib/auth/current-user";
import { packageProgress } from "@/lib/ecoa/migration/packages";
import { packageAccess } from "@/lib/ecoa/migration/review";
import { countFindings, openFindings } from "@/lib/ecoa/migration/qa";
import { Tools } from "./Tools";

// Reading back a large workbook takes longer than the default limit.
export const maxDuration = 300;

const CLOSED = ["delivered", "approved", "closed", "cancelled", "pm_review"];

export default async function LinguistPackagePage({ params }: { params: Promise<{ packageId: string }> }) {
  const me = await getCurrentUser();
  const { packageId } = await params;
  const access = await packageAccess(packageId, me);
  if (!access) notFound();
  const { pkg } = access;
  const files = (await packageProgress(packageId)).filter((f) => access.jobIds.includes(f.id));
  const rows = files.reduce((s, f) => s + f.rows, 0);
  const confirmed = files.reduce((s, f) => s + f.confirmed, 0);
  const qa = countFindings(await openFindings(access.jobIds));
  const mine = files.filter((f) => f.assigned_to === me.id && !CLOSED.includes(f.status));
  return (
    <>
      <PageHeader
        title={pkg.name}
        subtitle={`${pkg.reference} · ${pkg.source_lang} → ${pkg.target_lang}${pkg.deadline ? ` · due ${new Date(pkg.deadline).toLocaleString()}` : ""}`}
        actions={access.staff
          ? <Link href={`/pm/migrations/${packageId}`} className="px-3 py-2 text-sm font-semibold rounded-md border border-[color:var(--color-slate-200)] bg-white">PM view</Link>
          : <Link href="/translator" className="px-3 py-2 text-sm font-semibold rounded-md border border-[color:var(--color-slate-200)] bg-white">Inbox</Link>}
      />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <KpiCard label="Files" value={String(files.length)} />
        <KpiCard label="Rows confirmed" value={`${confirmed.toLocaleString()} of ${rows.toLocaleString()}`} />
        <KpiCard label="Match reference" value={files.reduce((s, f) => s + f.keep, 0).toLocaleString()} />
        <KpiCard label="To check" value={files.reduce((s, f) => s + f.review + f.edit, 0).toLocaleString()} />
      </div>
      {pkg.instructions && (
        <div className="bg-white rounded-xl border border-[color:var(--color-border)] p-5 mb-6">
          <h2 className="text-sm font-bold text-[color:var(--color-navy)] mb-1">Instructions</h2>
          <p className="text-sm whitespace-pre-wrap">{pkg.instructions}</p>
        </div>
      )}
      <Tools
        packageId={packageId}
        matching={files.reduce((s, f) => s + f.matchingOpen, 0)}
        canDeliver={mine.length > 0}
        ready={mine.filter((f) => f.rows > 0 && f.confirmed === f.rows).length}
        qaOpen={qa.open}
        qaMustFix={qa.mustFix}
      />
      <div className="bg-white rounded-xl border border-[color:var(--color-border)] overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-[color:var(--color-slate-50)] text-[color:var(--color-slate-500)] text-xs uppercase tracking-wide">
            <tr>{["File", "Rows", "Matches reference", "To check", "Confirmed", "Status", ""].map((h, i) => <th key={i} className="text-left px-4 py-2 font-bold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.id} className="border-t border-[color:var(--color-border-soft)]">
                <td className="px-4 py-2 break-all">{f.filename}</td>
                <td className="px-4 py-2">{f.rows}</td>
                <td className="px-4 py-2">{f.keep}</td>
                <td className="px-4 py-2">{f.review + f.edit}</td>
                <td className="px-4 py-2">{f.confirmed}{f.confirmed === f.rows ? " ✓" : ""}</td>
                <td className="px-4 py-2 capitalize">{f.status.replace(/_/g, " ")}</td>
                <td className="px-4 py-2 whitespace-nowrap"><Link href={`/translator/editor/${f.id}?filter=todo`} className="text-[color:var(--color-teal-700)] font-semibold hover:underline">Open file →</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
