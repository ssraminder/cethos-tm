import { redirect } from "next/navigation";
import { getServiceClient } from "@/lib/supabase/server";

/**
 * Where the vendor portal's "Translate Now" lands: ?ref= is the portal's
 * workflow step. Opens its migration package or job, or the inbox when there
 * is none. The page it opens checks that this person may see it.
 */
export default async function OpenByReference({ searchParams }: { searchParams: Promise<{ ref?: string }> }) {
  const { ref } = await searchParams;
  if (ref && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ref)) {
    const sb = await getServiceClient();
    const { data: pkg } = await sb.from("migration_packages").select("id").contains("meta", { step_ids: [ref] }).limit(1).maybeSingle();
    if (pkg) redirect(`/translator/packages/${pkg.id}`);
    const { data: job } = await sb.from("jobs").select("id").like("external_ref", `%-step-${ref}`)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (job) redirect(`/translator/editor/${job.id}`);
  }
  redirect("/translator");
}
