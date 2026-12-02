"use client";

import { useMemo, useState } from "react";
import type { SchoolActivityOption } from "@/lib/reports/schoolAttendanceReport";
import { YOUTH_MAX_AGE, YOUTH_MIN_AGE, YOUTH_OPTIONS, type YouthOption } from "@/lib/reports/youth";

// Children's Class first, then Junior Youth Group, whatever order the classes arrive in.
const CATEGORY_ORDER = ["psec", "jysep"];

const downloadStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  width: "100%",
  minHeight: "var(--tap-min)",
  background: "var(--card-bg)",
  borderRadius: "var(--radius-md)",
  boxShadow: "var(--shadow-card)",
  padding: "10px var(--space-4)",
  border: "none",
  textAlign: "left",
  font: "inherit",
  fontSize: "0.9rem",
  color: "var(--text)",
};

const optionStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  minHeight: "var(--tap-min)",
  padding: "6px 10px",
  borderRadius: "var(--radius-sm)",
  background: "var(--table-header-bg)",
  fontSize: "0.9rem",
  color: "var(--text)",
  cursor: "pointer",
};

const sectionLabelStyle: React.CSSProperties = { fontSize: "0.78rem", letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--heading)" };

// Every PSEC and JYSEP class, kind by kind, each with a tick box, then the two ways of
// adding youth (people aged 15 to 25): the report covers the households of just what
// is ticked. The two downloads wait for at least one tick.
export function FamilyReportPicker({ options }: { options: SchoolActivityOption[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [youthTicked, setYouthTicked] = useState<Set<YouthOption>>(new Set());

  const sections = useMemo(() => {
    const byCategory = new Map<string, { label: string; classes: SchoolActivityOption[] }>();
    for (const o of options) {
      if (!byCategory.has(o.categoryId)) byCategory.set(o.categoryId, { label: o.categoryLabel, classes: [] });
      byCategory.get(o.categoryId)!.classes.push(o);
    }
    return CATEGORY_ORDER.filter((id) => byCategory.has(id)).map((id) => byCategory.get(id)!);
  }, [options]);

  // In the order they are listed, which keeps the link the same however they were ticked.
  const chosen = options.filter((o) => selected.has(o.id)).map((o) => o.id);
  // All Youth takes in the youth in activities, so ticking both is the same as All Youth.
  const youthChoice: YouthOption | null = youthTicked.has("all") ? "all" : youthTicked.has("in-activities") ? "in-activities" : null;

  function toggleYouth(id: YouthOption) {
    setYouthTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSection(classes: SchoolActivityOption[], allSelected: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const c of classes) {
        if (allSelected) next.delete(c.id);
        else next.add(c.id);
      }
      return next;
    });
  }

  const none = chosen.length === 0 && !youthChoice;

  function download(route: "family-report-pdf" | "family-report-csv") {
    if (none) return;
    const query = [chosen.length > 0 && `activityIds=${chosen.join(",")}`, youthChoice && `youth=${youthChoice}`].filter(Boolean).join("&");
    window.location.href = `/api/admin/${route}?${query}`;
  }

  const rowState: React.CSSProperties = { opacity: none ? 0.55 : 1, cursor: none ? "default" : "pointer" };

  // The count line: what is ticked, in words.
  const tickedText = [
    chosen.length > 0 && `${chosen.length} ${chosen.length === 1 ? "class" : "classes"}`,
    youthChoice && YOUTH_OPTIONS.find((o) => o.id === youthChoice)!.reportLabel,
  ]
    .filter(Boolean)
    .join(" and ");

  return (
    <div>
      <div style={{ display: "grid", gap: "var(--space-5)", marginBottom: "var(--space-5)" }}>
        {sections.length === 0 && <p style={{ fontSize: "0.9rem", color: "var(--muted)", margin: 0 }}>No PSEC/JYSEP classes found.</p>}
        {sections.map(({ label, classes }) => {
          const allSelected = classes.every((c) => selected.has(c.id));
          return (
            <div key={label} role="group" aria-label={label}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <span style={sectionLabelStyle}>{label}</span>
                <button
                  type="button"
                  onClick={() => toggleSection(classes, allSelected)}
                  style={{ background: "none", border: "none", color: "var(--heading)", fontSize: "0.75rem", textDecoration: "underline", cursor: "pointer" }}
                >
                  {allSelected ? "Clear all" : "Select all"}
                </button>
              </div>
              <div style={{ display: "grid", gap: 6 }}>
                {classes.map((c) => (
                  <label key={c.id} style={optionStyle}>
                    <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
                    {c.name}
                  </label>
                ))}
              </div>
            </div>
          );
        })}

        {/* Youth are people, not classes: they come into the report on top of the
            classes ticked above, and are worked out from the date of birth. */}
        <div role="group" aria-label="Youth">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12, rowGap: 2, marginBottom: 8 }}>
            <span style={sectionLabelStyle}>Youth</span>
            <span style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
              Youth are {YOUTH_MIN_AGE}&ndash;{YOUTH_MAX_AGE} years of age.
            </span>
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            {YOUTH_OPTIONS.map((o) => (
              <label key={o.id} style={optionStyle}>
                <input type="checkbox" checked={youthTicked.has(o.id)} onChange={() => toggleYouth(o.id)} />
                {o.label}
              </label>
            ))}
          </div>
        </div>
      </div>

      <p aria-live="polite" style={{ fontSize: "0.8rem", color: "var(--muted)", margin: "0 0 var(--space-2)" }}>
        {none ? "Tick at least one class or youth option to download." : `${tickedText} ticked.`}
      </p>
      <div style={{ display: "grid", gap: "var(--space-2)" }}>
        <button type="button" onClick={() => download("family-report-pdf")} disabled={none} style={{ ...downloadStyle, ...rowState }}>
          <span>PDF (A4, print-ready)</span>
          <span style={{ fontSize: "0.75rem", color: "var(--heading)" }}>Download</span>
        </button>
        <button type="button" onClick={() => download("family-report-csv")} disabled={none} style={{ ...downloadStyle, ...rowState }}>
          <span>CSV (spreadsheet)</span>
          <span style={{ fontSize: "0.75rem", color: "var(--heading)" }}>Download</span>
        </button>
      </div>
    </div>
  );
}
