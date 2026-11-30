// WHAT FIX ALL CHANGED (25 Nov 2026): the rows Fix all (or Fix on one finding) changed, so the team can review each
// one and undo it. Fix all edits rows in place with stable codes (activities by "A12", competencies and ladders by
// code), so rows are matched by code. Pure: FracService records the list and applies an undo.
import type { Frac, FracActivity, FracChange, FracCompetency, Level } from "../models/frac.model.ts";

const ACTIVITY_FIELDS = ["text", "comp"] as const;
const COMPETENCY_FIELDS = ["label", "description", "type", "area", "kcm"] as const;

const pick = <T extends object, K extends keyof T>(row: T, keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, row[k]])) as Record<string, unknown>;
/**
 * JSON with object keys sorted at every level, so two rows compare equal whatever order their keys are in. PostgreSQL
 * (JSONB) stores objects with its own key order, so a row read back never has the order it was written with.
 */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v);
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const activities = (f: Frac) => new Map(f.roles.flatMap((r) => r.activities).map((a) => [a.code, a]));
const competencies = (f: Frac) => new Map(f.competencies.map((c) => [c.code, c]));

/** Each row that differs between `before` and `after`, activities first, then competencies, then ladders. */
export function diffFix(before: Frac, after: Frac): FracChange[] {
  const out: FracChange[] = [];
  const item = (kind: FracChange["kind"], code: string, change: FracChange["change"], b: FracChange["before"], a: FracChange["after"]) =>
    out.push({ id: `${kind}:${code}`, kind, code, change, before: b, after: a, status: "open" });

  const oldActs = activities(before);
  for (const [code, a] of activities(after)) {
    const old = oldActs.get(code);
    if (old && !same(pick(old, ACTIVITY_FIELDS), pick(a, ACTIVITY_FIELDS))) item("activity", code, "changed", pick(old, ACTIVITY_FIELDS), pick(a, ACTIVITY_FIELDS));
  }

  const oldComps = competencies(before);
  const newComps = competencies(after);
  for (const [code, c] of newComps) {
    const old = oldComps.get(code);
    if (!old) item("competency", code, "added", null, { ...pick(c, COMPETENCY_FIELDS), levels: c.levels });
    else if (!same(pick(old, COMPETENCY_FIELDS), pick(c, COMPETENCY_FIELDS))) item("competency", code, "changed", pick(old, COMPETENCY_FIELDS), pick(c, COMPETENCY_FIELDS));
  }
  for (const [code, old] of oldComps) {
    if (!newComps.has(code)) item("competency", code, "removed", { ...pick(old, COMPETENCY_FIELDS), levels: old.levels }, null);
  }
  for (const [code, c] of newComps) {
    const old = oldComps.get(code);
    if (old && !same(old.levels, c.levels)) item("ladder", code, "changed", { levels: old.levels }, { levels: c.levels });
  }
  return out;
}

/** Why an undo cannot apply, or null: the row must still be as Fix all left it. */
export function undoBlocked(frac: Frac, change: FracChange): string | null {
  const now = (() => {
    if (change.kind === "activity") {
      const a = activities(frac).get(change.code);
      return a ? pick(a, ACTIVITY_FIELDS) : null;
    }
    const c = competencies(frac).get(change.code);
    if (!c) return null;
    if (change.kind === "ladder") return { levels: c.levels };
    return change.change === "added" ? { ...pick(c, COMPETENCY_FIELDS), levels: c.levels } : pick(c, COMPETENCY_FIELDS);
  })();
  return same(now, change.after) ? null : "This row was edited after the fix, so it cannot be undone here. Edit it by hand or restore a version from History.";
}

/** The FRAC with that one row back as it was before Fix all. Call only when undoBlocked returns null. */
export function applyUndo(frac: Frac, change: FracChange): Partial<Frac> {
  const b = change.before ?? {};
  if (change.kind === "activity") {
    const roles = frac.roles.map((r) => ({
      ...r,
      activities: r.activities.map((a): FracActivity => (a.code === change.code ? { ...a, text: String(b.text ?? a.text), comp: String(b.comp ?? "") } : a)),
    }));
    return { roles };
  }
  if (change.kind === "ladder") {
    return { competencies: frac.competencies.map((c) => (c.code === change.code ? { ...c, levels: (b.levels as Level[] | null) ?? null } : c)) };
  }
  if (change.change === "added") {
    // The competency goes, with its ladder; activities mapped to it are left unmapped for the team (or Map activities)
    const ref = (comp: string) => comp.split(",").some((part) => part.split("@")[0].trim() === change.code);
    const roles = frac.roles.map((r) => ({ ...r, activities: r.activities.map((a) => (ref(a.comp) ? { ...a, comp: "" } : a)) }));
    const unmapped = roles.some((r) => r.activities.some((a) => !a.comp));
    return { competencies: frac.competencies.filter((c) => c.code !== change.code), roles, rolesDirty: frac.rolesDirty || unmapped };
  }
  if (change.change === "removed") {
    const restored = { ...(b as unknown as FracCompetency), code: change.code, levels: (b.levels as Level[] | null) ?? null };
    return { competencies: [...frac.competencies, restored] };
  }
  return {
    competencies: frac.competencies.map((c) => (c.code === change.code ? { ...c, ...(b as Partial<FracCompetency>) } : c)),
  };
}
