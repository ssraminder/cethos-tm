import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { packageAccess } from "@/lib/ecoa/migration/review";
import { exportWorkbook } from "@/lib/ecoa/migration/workbook";

export const maxDuration = 120;

export async function GET(_req: Request, ctx: { params: Promise<{ packageId: string }> }) {
  const me = await getCurrentUser();
  const access = await packageAccess((await ctx.params).packageId, me);
  if (!access) return NextResponse.json({ error: "Package not found" }, { status: 404 });
  try {
    const { buffer, filename } = await exportWorkbook(access, me.id);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not make the workbook" }, { status: 400 });
  }
}
