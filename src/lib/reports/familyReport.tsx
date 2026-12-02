import { Document, Page, Text, View, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import { and, asc, eq, exists, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db/client";
import { activityEnrollments } from "@/db/schema/activityEnrollments";
import { activityInstances } from "@/db/schema/activityInstances";
import { attendanceEvents } from "@/db/schema/attendanceEvents";
import { attendanceRecords } from "@/db/schema/attendanceRecords";
import { people } from "@/db/schema/people";
import { households } from "@/db/schema/households";
import { getRoleLabels } from "@/lib/activityRoleLabels";
import { fitColumns, fitText, textWidth } from "@/lib/reports/pdfText";
import type { FamilySelection } from "@/lib/reports/familySelection";
import { YOUTH_MAX_AGE, YOUTH_MIN_AGE, YOUTH_OPTIONS, isYouth, type YouthOption } from "@/lib/reports/youth";

// The kinds of class the report can cover (Children's Class and Junior Youth
// Group), whatever ids a download asks for.
const REPORT_CATEGORIES = ["psec", "jysep"];

// One activity a person is in: its name, and what they are there as when that isn't a
// participant ("Teacher", "Co-Animator", ...), shown after the name in brackets (role is
// "" for a participant). Kept apart so the PDF can cut the name short and still show the
// role.
type ActivityEntry = { id: string; name: string; role: string };

// A person, listed once however many activities they are in: all of them are here
// (none, for a youth who isn't in any).
type ParticipantRow = { personId: string; participantName: string; activities: ActivityEntry[] };

// An activity as the Class (or Activity) column writes it: the name, then the role in
// brackets if there is one.
function withRole(name: string, role: string): string {
  return role ? `${name} (${role})` : name;
}

// All of a person's activities, for the spreadsheet: "Youth Movement; Warili St (Teacher)".
function activitiesText(activities: ActivityEntry[]): string {
  return activities.map((a) => withRole(a.name, a.role)).join("; ");
}

type FamilyGroup = {
  key: string;
  householdName: string;
  address: string | null;
  contactName: string | null;
  contactMobile: string | null;
  suburb: string;
  participants: ParticipantRow[];
};

export type FamilyReport = {
  // What was chosen, for the title and the file name: the kinds of class ("PSEC",
  // "JYSEP") and the youth option ("Youth in Activities", "All Youth"), such as
  // "PSEC and JYSEP" or "PSEC and All Youth".
  label: string;
  // How many classes were chosen.
  classCount: number;
  // The youth option chosen, if any (see lib/reports/youth.ts).
  youth: YouthOption | null;
  groups: FamilyGroup[];
};

// Addresses are one free-text field ("88 Anne St, Aitkenvale", or
// sometimes just "Kirwan" with no street) — there's no dedicated suburb
// column, so this takes whatever's after the last comma as the suburb,
// or the whole string when there's no comma at all (covers the
// suburb-only entries). Not a real geocoder — a handful of street-only
// addresses with no suburb will show up oddly grouped, but that's visible
// in the report itself (the address is right there), not silently wrong.
function deriveSuburb(address: string | null): string {
  if (!address?.trim()) return "No Address";
  const parts = address
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const last = parts.length > 0 ? parts[parts.length - 1] : null;
  if (!last) return "No Address";
  // A trailing parenthetical note ("Kirwan (gate 2601#)") isn't part of
  // the suburb name — stripping it keeps that address grouped with every
  // other plain "Kirwan" entry instead of splitting off its own section.
  const stripped = last.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return stripped || last;
}

function threeMonthsAgoIso(): string {
  const d = new Date();
  d.setMonth(d.getMonth() - 3);
  return d.toISOString().slice(0, 10);
}

// One person in one activity (or in none, for a youth who isn't in any), with their
// household's details: what the households are put together from.
type PersonRow = {
  householdId: string | null;
  householdName: string | null;
  address: string | null;
  contactName: string | null;
  contactMobile: string | null;
  participantId: string;
  participantName: string;
  activityId: string | null;
  className: string;
  role: string;
};

// Every participant in the chosen classes — but only those who've actually
// attended (a real "present" mark) that specific class within the last 3 months,
// not just anyone still enrolled.
async function getClassRows(activityIds: string[]): Promise<PersonRow[]> {
  const householdContacts = alias(people, "household_contacts");
  const cutoff = threeMonthsAgoIso();

  const rows = await db
    .select({
      householdId: households.id,
      householdName: households.name,
      address: households.address,
      contactName: householdContacts.name,
      contactMobile: householdContacts.mobile,
      participantId: people.id,
      participantName: people.name,
      activityId: activityInstances.id,
      className: activityInstances.name,
    })
    .from(activityEnrollments)
    .innerJoin(people, eq(people.id, activityEnrollments.personId))
    .innerJoin(activityInstances, eq(activityInstances.id, activityEnrollments.activityInstanceId))
    .leftJoin(households, eq(households.id, people.householdId))
    .leftJoin(householdContacts, eq(householdContacts.id, households.contactPersonId))
    .where(
      and(
        inArray(activityInstances.id, activityIds),
        inArray(activityInstances.categoryId, REPORT_CATEGORIES),
        eq(activityEnrollments.role, "participant"),
        eq(activityEnrollments.active, true),
        eq(people.hidden, false),
        // A left join, not inner — a participant with no household at all
        // should still show up (as their own singleton group), so this
        // can't just be eq(households.hidden, false): that would silently
        // drop every no-household row too, since a plain equality check
        // against a null column never matches.
        or(isNull(households.id), eq(households.hidden, false)),
        // Actually attended this specific class recently — not just still
        // enrolled. A separate EXISTS rather than a join, so a person who
        // attended several times in the window doesn't fan out into
        // duplicate rows.
        exists(
          db
            .select({ one: sql`1` })
            .from(attendanceRecords)
            .innerJoin(attendanceEvents, eq(attendanceEvents.id, attendanceRecords.attendanceEventId))
            .where(
              and(
                eq(attendanceRecords.personId, people.id),
                eq(attendanceEvents.activityInstanceId, activityInstances.id),
                eq(attendanceRecords.status, "present"),
                gte(attendanceEvents.sessionDate, cutoff),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(people.name));

  return rows.map((r) => ({ ...r, role: "" }));
}

// What a youth is in an activity as, for the Activity column: nothing for a
// participant, otherwise the role named the way that kind of activity names it
// (Teacher, Co-Teacher, Animator, Co-Animator, Tutor, Facilitator, Assistant). A kind
// of activity that doesn't split the leader's role calls a co-leader by the leader's
// name, as the Attendance screen does.
function roleName(categoryId: string, role: "participant" | "facilitator" | "assistant"): string {
  if (role === "participant") return "";
  const labels = getRoleLabels(categoryId);
  const plural = role === "assistant" && labels.showAssistants ? labels.assistant : labels.facilitator;
  return plural.replace(/s$/, "");
}

// The youth (15 to 25, see lib/reports/youth.ts): "in-activities" is those with an
// active place in an activity that is still running, one row per activity, with their
// role when it isn't participant; "all" is every youth, and one who is in no activity
// gets a single row with nothing in the Activity column. People whose record is
// hidden, or whose household is, are left out as everywhere else in this report; so
// is anyone with no date of birth, who can't be placed by age.
async function getYouthRows(option: YouthOption): Promise<PersonRow[]> {
  const householdContacts = alias(people, "household_contacts");

  const candidates = (
    await db
      .select({
        householdId: households.id,
        householdName: households.name,
        address: households.address,
        contactName: householdContacts.name,
        contactMobile: householdContacts.mobile,
        participantId: people.id,
        participantName: people.name,
        dob: people.dob,
      })
      .from(people)
      .leftJoin(households, eq(households.id, people.householdId))
      .leftJoin(householdContacts, eq(householdContacts.id, households.contactPersonId))
      .where(and(eq(people.hidden, false), isNotNull(people.dob), or(isNull(households.id), eq(households.hidden, false))))
      .orderBy(asc(people.name))
  ).filter((p) => isYouth(p.dob));
  if (candidates.length === 0) return [];

  const enrolments = await db
    .select({
      personId: activityEnrollments.personId,
      role: activityEnrollments.role,
      categoryId: activityInstances.categoryId,
      activityId: activityInstances.id,
      activityName: activityInstances.name,
    })
    .from(activityEnrollments)
    .innerJoin(activityInstances, eq(activityInstances.id, activityEnrollments.activityInstanceId))
    .where(
      and(
        inArray(activityEnrollments.personId, candidates.map((p) => p.participantId)),
        eq(activityEnrollments.active, true),
        eq(activityInstances.hidden, false),
      ),
    )
    .orderBy(asc(activityInstances.name));

  const byPerson = new Map<string, typeof enrolments>();
  for (const e of enrolments) {
    if (!byPerson.has(e.personId)) byPerson.set(e.personId, []);
    byPerson.get(e.personId)!.push(e);
  }

  const rows: PersonRow[] = [];
  for (const { dob, ...person } of candidates) {
    void dob;
    const mine = byPerson.get(person.participantId) ?? [];
    if (mine.length === 0) {
      if (option === "all") rows.push({ ...person, activityId: null, className: "", role: "" });
      continue;
    }
    for (const e of mine) rows.push({ ...person, activityId: e.activityId, className: e.activityName, role: roleName(e.categoryId, e.role) });
  }
  return rows;
}

// The households of everyone chosen, grouped by household: the participants of the
// ticked classes (in the order they have always had) and then any youth. Every person
// is listed ONCE, with all the activities they are in (however many, and whichever of
// the two sources they came from), not once for each. A household
// with no address on file still gets its own group (filed under "No Address"), and a
// person with no household at all becomes their own singleton group rather than being
// silently dropped or merged with unrelated no-household people. A household with
// children in several classes, or a youth beside them, is one group with everyone
// listed.
async function getFamilyGroups({ activityIds, youth }: FamilySelection): Promise<FamilyGroup[]> {
  const rows: PersonRow[] = [];
  if (activityIds.length > 0) rows.push(...(await getClassRows(activityIds)));
  if (youth) rows.push(...(await getYouthRows(youth)));

  const groups = new Map<string, FamilyGroup>();
  const listed = new Map<string, ParticipantRow>();
  for (const r of rows) {
    const key = r.householdId ?? `person:${r.participantId}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        householdName: r.householdName ?? r.participantName,
        address: r.address,
        contactName: r.householdId ? r.contactName : null,
        contactMobile: r.householdId ? r.contactMobile : null,
        suburb: deriveSuburb(r.address),
        participants: [],
      });
    }
    let person = listed.get(r.participantId);
    if (!person) {
      person = { personId: r.participantId, participantName: r.participantName, activities: [] };
      listed.set(r.participantId, person);
      groups.get(key)!.participants.push(person);
    }
    if (r.activityId && !person.activities.some((a) => a.id === r.activityId)) {
      person.activities.push({ id: r.activityId, name: r.className, role: r.role });
    }
  }
  // A person's activities in a fixed order, by name, whichever order the database gave them.
  for (const person of listed.values()) {
    person.activities.sort((a, b) => a.name.localeCompare(b.name, "en-AU") || a.role.localeCompare(b.role, "en-AU"));
  }

  return Array.from(groups.values()).sort(
    (a, b) => a.suburb.localeCompare(b.suburb) || a.householdName.localeCompare(b.householdName),
  );
}

// The report for the classes with these ids: what kinds of class they are (for the
// title and the file name), how many, and the households. Ids that aren't a PSEC
// or JYSEP class are ignored; none left is an error.
export async function getFamilyReport(selection: FamilySelection): Promise<FamilyReport> {
  const { activityIds, youth } = selection;
  const classes =
    activityIds.length === 0
      ? []
      : await db
          .select({ categoryId: activityInstances.categoryId })
          .from(activityInstances)
          .where(and(inArray(activityInstances.id, activityIds), inArray(activityInstances.categoryId, REPORT_CATEGORIES)));
  if (classes.length === 0 && !youth) throw new Error(activityIds.length === 0 ? "Select at least one class or youth option." : "Select at least one class.");
  const kinds = REPORT_CATEGORIES.filter((c) => classes.some((k) => k.categoryId === c));
  const parts = [...kinds.map((k) => k.toUpperCase()), ...(youth ? [YOUTH_OPTIONS.find((o) => o.id === youth)!.reportLabel] : [])];
  return { label: joinLabels(parts), classCount: classes.length, youth, groups: await getFamilyGroups(selection) };
}

// "PSEC", "PSEC and JYSEP", "PSEC, JYSEP and All Youth".
function joinLabels(parts: string[]): string {
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function csvField(value: string | null): string {
  const s = value ?? "";
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function familyReportCsv(report: FamilyReport): string {
  const h = columnHeaders(report);
  const header = ["Suburb", h.participant, h.className, "Household", "Contact", "Mobile", "Address"];
  const lines = [header.join(",")];
  for (const g of report.groups) {
    for (const p of g.participants) {
      lines.push(
        [g.suburb, p.participantName, activitiesText(p.activities), g.householdName, g.contactName ?? "", g.contactMobile ?? "", g.address ?? ""]
          .map(csvField)
          .join(","),
      );
    }
  }
  return lines.join("\n");
}

const styles = StyleSheet.create({
  page: { padding: 28, fontSize: 7.5, fontFamily: "Helvetica" },
  title: { fontSize: 13, marginBottom: 2 },
  subtitle: { fontSize: 8, color: "#6B4C2A", marginBottom: 10 },
  suburbHeader: { fontSize: 8.5, fontWeight: 700, backgroundColor: "#F3EDE1", padding: "3pt 4pt", marginTop: 8, marginBottom: 2 },
  table: { borderTop: "1pt solid #D9C9A8", borderLeft: "1pt solid #D9C9A8" },
  row: { flexDirection: "row" },
  headerCell: { padding: "3pt 4pt", borderRight: "1pt solid #D9C9A8", borderBottom: "1pt solid #D9C9A8", fontSize: 7, backgroundColor: "#EFEFEF" },
  cell: { padding: "2pt 4pt", borderRight: "1pt solid #D9C9A8", borderBottom: "1pt solid #D9C9A8" },
});

// --- Fitting the table to the page -------------------------------------------------
// Every person is one line: nothing in the table is ever allowed to wrap. Each
// column is given the width its longest cell needs, so far as the page allows;
// when the page can't take all of them, the widest columns share the squeeze
// (see fitColumns) and only their longest cells are cut short, to an ellipsis, by
// fitText. Short columns such as the mobile number are never touched.
const A4_WIDTH = 595.28;
const PAGE_PADDING = 28;
const CELL_FONT = 7.5;
const HEADER_FONT = 7;
// A cell's padding (4 each side) and its right border (1).
const CELL_PADDING = 9;
// The table's left border is 1, and a little breathing room keeps rounding from
// pushing the last column off the page.
const TABLE_WIDTH = A4_WIDTH - 2 * PAGE_PADDING - 1 - 0.5;
// No column is squeezed below this, or below its heading.
const MIN_COLUMN = 36;
// The least room an activity's name is left when its role is kept whole beside it.
const MIN_NAME_ROOM = 30;

type ColumnKey = "participant" | "className" | "household" | "contact" | "mobile" | "address";
// keep: how much a column is worth protecting when the page can't fit them all (see
// fitColumns). The class name is what tells the classes apart, so it holds on to its
// text longest; the household name mostly repeats the surname, and an address ends
// with the suburb, which is already the heading above it, so those are cut first.
const COLUMNS: { key: ColumnKey; header: string; keep: number }[] = [
  { key: "participant", header: "Participant", keep: 1 },
  { key: "className", header: "Class", keep: 1.3 },
  { key: "household", header: "Household", keep: 0.7 },
  { key: "contact", header: "Contact", keep: 1 },
  { key: "mobile", header: "Mobile", keep: 1 },
  { key: "address", header: "Address", keep: 0.9 },
];

// The headings (in the PDF and the CSV), which change only when the report includes
// youth: a youth may be a facilitator rather than a participant, and may be in an
// activity that isn't a class, so "Participant" and "Class" become "Name" and
// "Activity". A report of classes alone keeps the headings it has always had.
type Headings = Record<ColumnKey, string>;
function columnHeaders(report: Pick<FamilyReport, "youth">): Headings {
  const headings = Object.fromEntries(COLUMNS.map((c) => [c.key, c.header])) as Headings;
  return report.youth ? { ...headings, participant: "Name", className: "Activity" } : headings;
}

// items: the person's activities, from which the Activity cell is fitted to its column.
type TableRow = Record<ColumnKey, string> & { items: ActivityEntry[] };
type Section = { suburb: string; rows: TableRow[] };

// The Activity cell at its most compact: the first activity and how many others there
// are, or a dash for none. The column's width is worked out from this, so a person in
// several activities doesn't widen the column beyond its longest single activity.
function collapsedActivities(items: ActivityEntry[]): string {
  if (items.length === 0) return "—";
  const first = withRole(items[0].name, items[0].role);
  return items.length > 1 ? `${first} +${items.length - 1} more` : first;
}

// The Activity cell's text for a column with `room` points of text width. All of the
// person's activities if they fit ("Youth Movement; Study Circle"); if not, as many
// whole ones as do, then how many more there are ("Junior Youth Group (Animator) +1
// more"); and if even the first is too long, its name is shortened while its role and
// the "+N more" stay whole ("Aitkenvale — Thurs… (Co-Animator) +1 more"), so long as the
// name keeps a few letters. A person in no activity has a dash. The spreadsheet always
// has every activity in full.
export function fitActivities(items: ActivityEntry[], room: number, fontSize = CELL_FONT): string {
  if (items.length === 0) return "—";
  const texts = items.map((a) => withRole(a.name, a.role));
  const width = (s: string) => textWidth(s, fontSize);
  const full = texts.join("; ");
  if (width(full) <= room) return full;
  for (let shown = items.length - 1; shown >= 1; shown--) {
    const text = `${texts.slice(0, shown).join("; ")} +${items.length - shown} more`;
    if (width(text) <= room) return text;
  }
  const first = items[0];
  const more = items.length > 1 ? ` +${items.length - 1} more` : "";
  const tail = `${first.role ? ` (${first.role})` : ""}${more}`;
  const nameRoom = room - width(tail);
  if (nameRoom >= MIN_NAME_ROOM) return fitText(first.name, nameRoom, fontSize) + tail;
  // No room for a few letters of the name beside its role: keep the count and cut the
  // first activity as a whole. (Only in a column far narrower than this report gives it.)
  const wholeRoom = room - width(more);
  if (more && wholeRoom >= MIN_NAME_ROOM) return fitText(texts[0], wholeRoom, fontSize) + more;
  return fitText(`${texts[0]}${more}`, room, fontSize);
}

// One table row per person. The household's own details (household, contact,
// mobile, address) are on the first row of its people only.
export function toSections(groups: FamilyGroup[]): Section[] {
  // Suburb is a section break, not a repeated column — saves a whole
  // column's width, and reads more clearly than the same suburb name
  // repeated down dozens of rows.
  const bySuburb = new Map<string, Section>();
  for (const g of groups) {
    if (!bySuburb.has(g.suburb)) bySuburb.set(g.suburb, { suburb: g.suburb, rows: [] });
    g.participants.forEach((p, i) => {
      bySuburb.get(g.suburb)!.rows.push({
        participant: p.participantName,
        // What the column's width is worked out from (see collapsedActivities); the cell
        // itself is fitted to that width later (fitActivities).
        className: collapsedActivities(p.activities),
        items: p.activities,
        household: i === 0 ? g.householdName : "",
        contact: i === 0 ? (g.contactName ?? "—") : "",
        mobile: i === 0 ? (g.contactMobile ?? "—") : "",
        address: i === 0 ? (g.address ?? "—") : "",
      });
    });
  }
  return Array.from(bySuburb.values());
}

export function columnWidths(sections: Section[], headings: Headings = columnHeaders({ youth: null })): number[] {
  const rows = sections.flatMap((s) => s.rows);
  const heading = COLUMNS.map((c) => textWidth(headings[c.key], HEADER_FONT) + CELL_PADDING);
  const needs = COLUMNS.map((c, i) => Math.max(heading[i], ...rows.map((r) => textWidth(r[c.key], CELL_FONT) + CELL_PADDING)));
  const floors = heading.map((h) => Math.max(h, MIN_COLUMN));
  return fitColumns(needs, floors, TABLE_WIDTH, COLUMNS.map((c) => c.keep));
}

// A row of the table: a person on one line. maxLines is only the last safety net
// (the text has already been cut to fit); it can't be the main way, because
// react-pdf cuts at a word and then adds its ellipsis after the line is full.
const oneLine = { maxLines: 1, textOverflow: "ellipsis" } as const;

// What the report says it covers, under its title.
function subtitleFor(report: FamilyReport): string {
  const parts: string[] = [];
  if (report.classCount > 0) {
    const classes = report.classCount === 1 ? "the selected class" : `one of the ${report.classCount} selected classes`;
    parts.push(`a participant who’s attended ${classes} in the last 3 months`);
  }
  const ages = `${YOUTH_MIN_AGE}–${YOUTH_MAX_AGE}`;
  if (report.youth === "in-activities") parts.push(`a youth (${ages}) in an activity, as a participant or facilitator`);
  else if (report.youth === "all") parts.push(`a youth (${ages})`);
  return `Every household with ${parts.join(", or ")}, grouped by suburb.`;
}

export async function familyReportPdf(report: FamilyReport): Promise<Buffer> {
  const sections = toSections(report.groups);
  const headings = columnHeaders(report);
  const widths = columnWidths(sections, headings);

  // A cell's text, cut to its column. The Activity cell is fitted on its own terms (see
  // fitActivities); the others are simply cut short with an ellipsis.
  const cellText = (row: TableRow, key: ColumnKey, i: number) =>
    key === "className" ? fitActivities(row.items, widths[i] - CELL_PADDING) : fitText(row[key], widths[i] - CELL_PADDING, CELL_FONT);

  const personRow = (row: TableRow, key: number) => (
    <View key={key} style={styles.row} wrap={false}>
      {COLUMNS.map((c, i) => (
        <Text key={c.key} style={{ ...styles.cell, width: widths[i], ...oneLine }}>
          {cellText(row, c.key, i)}
        </Text>
      ))}
    </View>
  );

  return renderToBuffer(
    <Document>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>{report.label} Family Visit Planner</Text>
        <Text style={styles.subtitle}>{subtitleFor(report)}</Text>
        <View style={styles.row} fixed>
          {COLUMNS.map((c, i) => (
            <Text key={c.key} style={{ ...styles.headerCell, width: widths[i], ...oneLine }}>
              {headings[c.key]}
            </Text>
          ))}
        </View>
        <View style={styles.table}>
          {sections.map((section) => (
            <View key={section.suburb}>
              {/* The heading and the first person are one unbreakable piece, so a
                  suburb's heading is never left alone at the foot of a page with its
                  rows on the next (react-pdf's minPresenceAhead can't do this: it only
                  acts on an element that has a sibling before it). */}
              <View wrap={false}>
                <Text style={styles.suburbHeader}>{section.suburb}</Text>
                {personRow(section.rows[0], 0)}
              </View>
              {section.rows.slice(1).map((row, ri) => personRow(row, ri + 1))}
            </View>
          ))}
        </View>
      </Page>
    </Document>,
  );
}
