import { NextRequest, NextResponse } from "next/server";
import { verifyApiKey } from "@/lib/api-keys";
import { IngestSchema, ingestPackage } from "@/lib/ecoa/migration/ingest";

export const maxDuration = 300;

/**
 * POST /api/migrations/ingest (Bearer key, scope tms_ingest)
 *
 * Send every file of one target language together: the .txlf files, paper
 * documents, XCompare reports, or .zip files holding them. The rows are
 * compared straight away. Sending the same external_ref again adds only the
 * files that are missing, so a failed call can simply be repeated.
 */
export async function POST(req: NextRequest) {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return NextResponse.json({ error: "Missing Bearer token" }, { status: 401 });
  const key = await verifyApiKey(token, "tms_ingest");
  if (!key) return NextResponse.json({ error: "Invalid or revoked API key" }, { status: 401 });
  const parsed = IngestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input", issues: parsed.error.issues }, { status: 422 });
  try {
    const { status, body } = await ingestPackage(parsed.data, key);
    return NextResponse.json(body, { status });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Ingest failed" }, { status: 422 });
  }
}
