import { parseActivityIds } from "@/lib/reports/activityIds";
import { parseYouthOption, type YouthOption } from "@/lib/reports/youth";

// What a Family Visit Planner download asks for: the ticked classes (ids), and/or a
// youth option. At least one of the two.
export type FamilySelection = { activityIds: string[]; youth: YouthOption | null };

// Reads a download link (?activityIds=id,id&youth=in-activities|all). Pure, so both
// downloads share it and it can be tested without a database. A hand-edited link
// gets a plain message, not a database error.
export function parseFamilySelection(params: URLSearchParams): { selection: FamilySelection } | { error: string } {
  const rawIds = params.get("activityIds");
  const activityIds = rawIds ? parseActivityIds(rawIds) : [];
  if (!activityIds) return { error: "Select at least one class" };
  const youth = parseYouthOption(params.get("youth"));
  if (youth === "invalid") return { error: "That isn't one of the youth options" };
  if (activityIds.length === 0 && !youth) return { error: "Select at least one class or youth option" };
  return { selection: { activityIds, youth } };
}
