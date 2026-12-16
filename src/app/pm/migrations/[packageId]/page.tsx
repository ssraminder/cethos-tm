import Link from "next/link";
import { notFound } from "next/navigation";
import { KpiCard, PageHeader } from "@/components/AppShell";
import { requireRole } from "@/lib/auth/current-user";
import { getServiceClient } from "@/lib/supabase/server";
import { getPackage, packageProgress } from "@/lib/ecoa/migration/packages";
import { assignPackageAction, removeReferenceAction, saveInstructionsAction, setPackageAiAction, updateReferenceAction } from "../actions";
import { JOB_STATUS, KIND_LABEL, PACKAGE_STATUS } from "../labels";
import { Workspace } from "./Workspace";

// Comparing or drafting a large package takes longer than the default limit.
export const maxDuration = 300;

const small = "rounded-md border border-[color:var(--color-slate-200)] bg-white px-2 py-1 text-xs";
const card = "bg-white rounded-xl border border-[color:var(--color-border)] p-5";
const th = "text-left px-3 py-2 font-bold";

export default async function MigrationPackagePage({ params, searchParams }: {
  params: Promise<{ packageId: string }>; searchParams: Promise<{ error?: string }>;
}) {
  await requireRole(["admin", "pm"]);
  const { packageId } = await params;
  const sp = await searchParams;
  const pkg = /^[0-9a-f-]{36}$/i.test(packageId) ? await getPackage(packageId) : null;
  if (!pkg) notFound();
  const sb = await getServiceClient();
  const [files, { data: refs }, { data: people }, { data: client }] = await Promise.all([
    packageProgress(packageId),
    sb.from("migration_references").select("id, kind, filename, job_id").eq("package_id", packageId).order("kind").order("filename"),
    sb.from("profiles").select("id, full_name, email").in("role", ["translator", "reviewer"]).eq("status", "active").order("full_name"),
    pkg.client_id ? sb.from("clients").select("name").eq("id", pkg.client_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const sum = (k: "rows" | "confirmed" | "keep" | "edit" | "review" | "flagged" | "toDraft" | "matchingOpen") => files.reduce((s, f) => s + f[k], 0);
  const compared = !!pkg.compared_at;
  return (
    <>
      <PageHeader
        title={pkg.name}
        subtitle={`${pkg.reference} · ${pkg.source_lang} → ${pkg.target_lang}${client ? ` · ${client.name}` : ""} · ${PACKAGE_STATUS[pkg.status] ?? pkg.status}`}
        actions={files.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            <Link href={`/translator/packages/${packageId}`} className="px-3 py-2 text-sm font-semibold rounded-md border border-[color:var(--color-slate-200)] bg-white">Linguist view</Link>
            <a href={`/api/migrations/${packageId}/workbook`} className="px-3 py-2 text-sm font-semibold rounded-md border border-[color:var(--color-slate-200)] bg-white">Download Excel</a>
            <a href={`/api/migrations/${packageId}/files`} className="px-3 py-2 text-sm font-semibold rounded-md bg-[color:var(--color-navy)] text-white">Download TXLF files</a>
          </div>
        ) : undefined}
      />
      {sp.error && <div role="alert" className="mb-4 rounded-md border border-[color:var(--color-rose-100)] bg-[color:var(--color-rose-50)] text-[color:var(--color-rose-600)] px-3 py-2 text-sm">{sp.error}</div>}

      {files.some((f) => f.tagRows.length > 0) && (
        <div role="alert" className="mb-4 rounded-md border border-[color:var(--color-amber-100)] bg-[color:var(--color-amber-50)] text-[color:var(--color-amber-800)] px-3 py-2 text-sm">
          <p className="font-semibold">Formatting tags do not match the English in these rows. Fix them before you send the files to the client.</p>
          <ul className="list-disc pl-5 mt-1">{files.filter((f) => f.tagRows.length > 0).map((f) => <li key={f.id} className="break-all">{f.filename}: row{f.tagRows.length === 1 ? "" : "s"} {f.tagRows.join(", ")}</li>)}</ul>
        </div>
      )}

      {files.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-6">
          <KpiCard label="Rows" value={sum("rows").toLocaleString()} hint={`${files.length} file${files.length === 1 ? "" : "s"}`} />
          <KpiCard label="Match reference" value={compared ? sum("keep").toLocaleString() : "—"} />
          <KpiCard label="Changed from file" value={compared ? sum("edit").toLocaleString() : "—"} />
          <KpiCard label="Need a linguist" value={compared ? sum("review").toLocaleString() : "—"} />
          <KpiCard label="Confirmed" value={`${sum("confirmed").toLocaleString()} of ${sum("rows").toLocaleString()}`} />
        </div>
      )}

      <Workspace packageId={packageId} files={files.length} references={refs?.length ?? 0} compared={compared}
        toDraft={sum("toDraft")} matching={sum("matchingOpen")} aiAllowed={pkg.third_party_ai_allowed} />

      {files.length > 0 && (
        <div className="bg-white rounded-xl border border-[color:var(--color-border)] overflow-x-auto mb-6">
          <table className="w-full text-sm">
            <thead className="bg-[color:var(--color-slate-50)] text-[color:var(--color-slate-500)] text-xs uppercase tracking-wide">
              <tr>{["File", "Checked against", "Rows", "Match", "Changed", "To check", "Confirmed", "Status"].map((h) => <th key={h} className={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {files.map((f) => {
                const docs = f.pairing ? [f.pairing.report, ...f.pairing.paper_source, ...f.pairing.paper_target].filter((x): x is string => !!x) : [];
                return (
                  <tr key={f.id} className="border-t border-[color:var(--color-border-soft)] align-top">
                    <td className="px-3 py-2"><Link href={`/translator/editor/${f.id}`} className="font-semibold text-[color:var(--color-teal-700)] hover:underline break-all">{f.filename}</Link></td>
                    <td className="px-3 py-2 text-xs text-[color:var(--color-slate-600)]">
                      {!f.pairing ? "—" : docs.length === 0 ? <span className="text-[color:var(--color-amber-600)]">No matching document</span> : docs.map((d) => <div key={d} className="break-all">{d}</div>)}
                      {f.pairing && docs.length > 0 && f.pairing.paper_target.length === 0 && <div className="text-[color:var(--color-amber-600)]">No validated translation found</div>}
                    </td>
                    <td className="px-3 py-2">{f.rows}</td>
                    <td className="px-3 py-2">{f.keep}</td>
                    <td className="px-3 py-2">{f.edit}</td>
                    <td className="px-3 py-2">{f.review}</td>
                    <td className="px-3 py-2">{f.confirmed}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{JOB_STATUS(f.status)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(refs?.length ?? 0) > 0 && (
        <div className="bg-white rounded-xl border border-[color:var(--color-border)] overflow-x-auto mb-6">
          <h2 className="px-4 pt-4 text-sm font-bold text-[color:var(--color-navy)]">Reference documents</h2>
          <p className="px-4 pb-3 text-xs text-[color:var(--color-slate-500)]">Each file is paired with its documents automatically. If a pairing is wrong, correct it here and compare again.</p>
          <ul>
            {refs!.map((r) => (
              <li key={r.id} className="border-t border-[color:var(--color-border-soft)] px-4 py-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="flex-1 min-w-[220px] break-all">{r.filename}</span>
                <form action={updateReferenceAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="package_id" value={packageId} />
                  <input type="hidden" name="reference_id" value={r.id} />
                  {r.kind === "xcompare_report" ? (
                    <><input type="hidden" name="kind" value={r.kind} /><span className="text-xs text-[color:var(--color-slate-600)]">{KIND_LABEL[r.kind]}</span></>
                  ) : (
                    <select name="kind" defaultValue={r.kind} aria-label={`What ${r.filename} is`} className={small}>
                      {["paper_source", "paper_target", "instructions"].map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                    </select>
                  )}
                  <select name="job_id" defaultValue={r.job_id ?? ""} aria-label={`File that ${r.filename} belongs to`} className={`${small} max-w-[220px]`}>
                    <option value="">Pair automatically</option>
                    {files.map((f) => <option key={f.id} value={f.id}>Only for {f.filename}</option>)}
                  </select>
                  <button className={`${small} font-semibold`}>Save</button>
                </form>
                <form action={removeReferenceAction}>
                  <input type="hidden" name="package_id" value={packageId} />
                  <input type="hidden" name="reference_id" value={r.id} />
                  <button className="text-xs font-semibold text-[color:var(--color-rose-600)] hover:underline" aria-label={`Remove ${r.filename}`}>Remove</button>
                </form>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid md:grid-cols-3 gap-6">
        <form action={assignPackageAction} className={card}>
          <h2 className="text-sm font-bold text-[color:var(--color-navy)] mb-2">Linguist</h2>
          <input type="hidden" name="package_id" value={packageId} />
          <select name="assigned_to" defaultValue={pkg.assigned_to ?? ""} aria-label="Linguist" className={`${small} w-full py-2 text-sm`}>
            <option value="">Not assigned</option>
            {people?.map((t) => <option key={t.id} value={t.id}>{t.full_name || t.email}</option>)}
          </select>
          <p className="text-xs text-[color:var(--color-slate-500)] my-2">Assigns every open file. The linguist finds the package in their inbox.</p>
          <button className={`${small} font-semibold text-sm px-3`}>Save linguist</button>
        </form>
        <form action={saveInstructionsAction} className={card}>
          <h2 className="text-sm font-bold text-[color:var(--color-navy)] mb-2">Instructions for the linguist</h2>
          <input type="hidden" name="package_id" value={packageId} />
          <textarea name="instructions" rows={4} defaultValue={pkg.instructions} aria-label="Instructions for the linguist" className={`${small} w-full text-sm`} />
          <button className={`${small} font-semibold text-sm px-3 mt-2`}>Save instructions</button>
        </form>
        <form action={setPackageAiAction} className={card}>
          <h2 className="text-sm font-bold text-[color:var(--color-navy)] mb-2">AI drafting: {pkg.third_party_ai_allowed ? "on" : "off"}</h2>
          <input type="hidden" name="package_id" value={packageId} />
          <input type="hidden" name="allowed" value={pkg.third_party_ai_allowed ? "0" : "1"} />
          <p className="text-xs text-[color:var(--color-slate-500)] mb-2">
            {pkg.third_party_ai_allowed
              ? "Open rows and the reference documents may be sent to Claude to prepare drafts."
              : "Nothing in this package is sent to an outside AI provider. Turn this on only if the client has agreed."}
          </p>
          <button className={`${small} font-semibold text-sm px-3`}>{pkg.third_party_ai_allowed ? "Turn off" : "Turn on"}</button>
        </form>
      </div>
    </>
  );
}
