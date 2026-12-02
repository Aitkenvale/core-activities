import ExcelJS from "exceljs";
import { and, asc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db/client";
import { activityInstances } from "@/db/schema/activityInstances";
import { activityCategories } from "@/db/schema/activityCategories";
import { activityEnrollments } from "@/db/schema/activityEnrollments";
import { people } from "@/db/schema/people";
import { households } from "@/db/schema/households";

export type SchoolActivityOption = { id: string; name: string; categoryId: string; categoryLabel: string };

// Every PSEC/JYSEP activity currently running — hidden/archived ones are
// left off since this report is about who's attending now, not a
// historical record of every class that ever existed.
export async function getSchoolActivityOptions(): Promise<SchoolActivityOption[]> {
  const categories = await db.select().from(activityCategories);
  const categoryLabel = Object.fromEntries(categories.map((c) => [c.id, c.label]));

  const rows = await db
    .select({ id: activityInstances.id, name: activityInstances.name, categoryId: activityInstances.categoryId })
    .from(activityInstances)
    .where(and(inArray(activityInstances.categoryId, ["psec", "jysep"]), eq(activityInstances.hidden, false)))
    .orderBy(asc(activityInstances.name));

  return rows.map((r) => ({ ...r, categoryLabel: categoryLabel[r.categoryId] ?? r.categoryId.toUpperCase() }));
}

type RosterRow = { personId: string; participantName: string; householdName: string | null; contactFullName: string | null; className: string };

// One row for each child, however many of the chosen classes they are in: their classes
// named together in alphabetical order, and the children listed class by class (by the
// first class they are in), then by name.
export function mergeByPerson(rows: RosterRow[]): { participantName: string; householdName: string | null; contactFullName: string | null; className: string }[] {
  const byPerson = new Map<string, { participantName: string; householdName: string | null; contactFullName: string | null; classNames: string[] }>();
  for (const r of rows) {
    let person = byPerson.get(r.personId);
    if (!person) {
      person = { participantName: r.participantName, householdName: r.householdName, contactFullName: r.contactFullName, classNames: [] };
      byPerson.set(r.personId, person);
    }
    if (!person.classNames.includes(r.className)) person.classNames.push(r.className);
  }
  return [...byPerson.values()]
    .map((p) => ({ participantName: p.participantName, householdName: p.householdName, contactFullName: p.contactFullName, classNames: [...p.classNames].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.classNames[0].localeCompare(b.classNames[0]) || a.participantName.localeCompare(b.participantName))
    .map(({ classNames, ...rest }) => ({ ...rest, className: classNames.join("; ") }));
}

async function getActivityRoster(activityId: string, className: string): Promise<RosterRow[]> {
  const householdContacts = alias(people, "household_contacts");

  const roster = await db
    .select({
      personId: people.id,
      name: people.name,
      preferredName: people.preferredName,
      householdName: households.name,
      contactFullName: householdContacts.name,
    })
    .from(activityEnrollments)
    .innerJoin(people, eq(people.id, activityEnrollments.personId))
    .leftJoin(households, eq(households.id, people.householdId))
    .leftJoin(householdContacts, eq(householdContacts.id, households.contactPersonId))
    .where(
      and(
        eq(activityEnrollments.activityInstanceId, activityId),
        eq(activityEnrollments.role, "participant"),
        eq(activityEnrollments.active, true),
        eq(people.hidden, false),
      ),
    )
    .orderBy(asc(people.name));

  // AKA/preferred name, falling back to their formal name when they don't
  // have one — a school report should read the way the child is actually
  // known day to day, not their full legal name.
  return roster.map((r) => ({
    personId: r.personId,
    participantName: r.preferredName || r.name,
    householdName: r.householdName,
    contactFullName: r.contactFullName,
    className,
  }));
}

// A flat spreadsheet, not a page-per-class PDF — every active participant
// across every selected activity as one row, with the class name as its own
// column so it can be sorted/filtered the same way a school would want to
// work with it (rather than flipping between PDF pages). A child who is in more
// than one of the chosen classes is still ONE row, with every class named in the
// class column ("Class A; Class B"), not a row for each.
export async function generateSchoolAttendanceReportXlsx(activityIds: string[]): Promise<Buffer> {
  if (activityIds.length === 0) throw new Error("Select at least one activity.");

  const options = await getSchoolActivityOptions();
  const byId = new Map(options.map((o) => [o.id, o]));
  const selected = activityIds.map((id) => byId.get(id)).filter((o): o is SchoolActivityOption => Boolean(o));
  if (selected.length === 0) throw new Error("None of the selected activities could be found.");

  const rosters = await Promise.all(selected.map((a) => getActivityRoster(a.id, a.name)));
  const rows = mergeByPerson(rosters.flat());

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Attendance for Schools");
  sheet.columns = [
    { header: "Participant Name", key: "participantName", width: 28 },
    { header: "Household Name", key: "householdName", width: 28 },
    { header: "Household Contact Full Name", key: "contactFullName", width: 30 },
    { header: "Class Name", key: "className", width: 28 },
  ];
  sheet.getRow(1).font = { bold: true };
  for (const r of rows) {
    sheet.addRow({
      participantName: r.participantName,
      householdName: r.householdName ?? "",
      contactFullName: r.contactFullName ?? "",
      className: r.className,
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
