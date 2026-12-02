import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { parseFamilySelection } from "@/lib/reports/familySelection";
import { familyReportPdf, getFamilyReport } from "@/lib/reports/familyReport";

export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user?.role !== "admin") return new Response("Admin only", { status: 403 });

  // The ticked classes (?activityIds=id,id) and/or a youth option (?youth=in-activities|all).
  const parsed = parseFamilySelection(new URL(request.url).searchParams);
  if ("error" in parsed) return new Response(parsed.error, { status: 400 });

  try {
    const report = await getFamilyReport(parsed.selection);
    const buffer = await familyReportPdf(report);
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${report.label} Family Visit Planner.pdf"`,
      },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Couldn't generate that report.", { status: 400 });
  }
}
