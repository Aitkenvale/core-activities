import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { parseFamilySelection } from "@/lib/reports/familySelection";
import { familyReportCsv, getFamilyReport } from "@/lib/reports/familyReport";

export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user?.role !== "admin") return new Response("Admin only", { status: 403 });

  // The ticked classes (?activityIds=id,id) and/or a youth option (?youth=in-activities|all).
  const parsed = parseFamilySelection(new URL(request.url).searchParams);
  if ("error" in parsed) return new Response(parsed.error, { status: 400 });

  try {
    const report = await getFamilyReport(parsed.selection);
    return new Response(familyReportCsv(report), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${report.label} Family Visit Planner.csv"`,
      },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Couldn't generate that report.", { status: 400 });
  }
}
