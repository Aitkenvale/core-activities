import { calculateAge } from "@/lib/category";

// Who counts as a youth in the reports that can include them (the Family Visit
// Planner). The user's words: "Youth are 15–25 years of age": aged 15 up to and
// including 25, worked out from the date of birth the way the rest of the app does.
// (The app's own "Youth" age group, in lib/category.ts, is 15 to 20 and "Adult"
// starts at 21; this is deliberately not that.) Someone with no date of birth can't
// be placed, so is left out.
export const YOUTH_MIN_AGE = 15;
export const YOUTH_MAX_AGE = 25;

export function isYouth(dob: string | null): boolean {
  if (dob == null) return false;
  const age = calculateAge(dob);
  return age >= YOUTH_MIN_AGE && age <= YOUTH_MAX_AGE;
}

// The two ways a report can take youth in. "in-activities": a youth with an active
// place in any activity, as a participant or a facilitator (co-leaders too). "all":
// every youth, whether or not they are in an activity. "all" includes the first.
export type YouthOption = "in-activities" | "all";

export const YOUTH_OPTIONS: readonly { id: YouthOption; label: string; reportLabel: string }[] = [
  { id: "in-activities", label: "Youth in activities (participants or facilitators)", reportLabel: "Youth in Activities" },
  { id: "all", label: "All Youth", reportLabel: "All Youth" },
];

// The ?youth= of a download link: null when there is none, "invalid" when it is
// something else (a hand-edited link gets a plain answer, not an error).
export function parseYouthOption(raw: string | null): YouthOption | null | "invalid" {
  if (raw == null || raw === "") return null;
  return YOUTH_OPTIONS.some((o) => o.id === raw) ? (raw as YouthOption) : "invalid";
}
