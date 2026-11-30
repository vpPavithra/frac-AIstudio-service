import type { Frac } from "../models/frac.model.ts";
import { applyUndo, diffFix, undoBlocked } from "./fix-changes.ts";

const ladder = (word: string) => [1, 2, 3, 4, 5].map((n) => ({ label: `${word} L${n}`, desc: `${word} indicator ${n}` }));
const base = (): Frac => ({
  roles: [{ code: "R1", title: "Immunise", source: "", activities: [
    { code: "A1", text: "Conduct sessions", postings: {}, source: "", tier: "", comp: "C1@L3" },
    { code: "A2", text: "Maintain cold chain", postings: {}, source: "", tier: "", comp: "C1@L3" },
  ] }],
  competencies: [{ code: "C1", label: "Immunisation", description: "Gives vaccines", type: "Domain", area: "Care", kcm: "", levels: ladder("Gives") }],
  rolesDirty: false,
} as unknown as Frac);

describe("diffFix", () => {
  it("finds nothing when nothing changed", () => {
    expect(diffFix(base(), base())).toEqual([]);
  });

  it("lists changed activities, changed and added competencies, and rewritten ladders, matched by code", () => {
    const after = base();
    after.roles[0].activities[0].text = "Conduct immunisation sessions as per the UIP";
    after.competencies[0].type = "Functional";
    after.competencies[0].levels = ladder("Administers");
    after.competencies.push({ code: "C2", label: "Records", description: "Keeps registers", type: "Functional", area: "Data", kcm: "", levels: null });
    after.roles[0].activities[1].comp = "C2@L3";
    const changes = diffFix(base(), after);
    expect(changes.map((c) => `${c.id} ${c.change}`)).toEqual([
      "activity:A1 changed", "activity:A2 changed", "competency:C1 changed", "competency:C2 added", "ladder:C1 changed",
    ]);
    expect(changes[0]).toMatchObject({ before: { text: "Conduct sessions", comp: "C1@L3" }, after: { text: "Conduct immunisation sessions as per the UIP" }, status: "open" });
  });
});

describe("undo", () => {
  it("puts an activity back, and refuses when the row was edited since the fix", () => {
    const after = base();
    after.roles[0].activities[0].text = "Rewritten";
    const [change] = diffFix(base(), after);
    expect(undoBlocked(after, change)).toBeNull();
    expect(applyUndo(after, change).roles?.[0].activities[0].text).toBe("Conduct sessions");
    after.roles[0].activities[0].text = "Edited by the team";
    expect(undoBlocked(after, change)).toMatch(/edited after the fix/);
  });

  it("still allows the undo after the change was stored with its keys in another order, as PostgreSQL does", () => {
    const after = base();
    after.roles[0].activities[0].text = "Rewritten";
    after.competencies.push({ code: "C2", label: "Records", description: "Keeps registers", type: "Functional", area: "Data", kcm: "", levels: ladder("Keeps") });
    // JSONB reorders object keys (shorter first), at every level
    const reorder = (v: unknown): unknown => (Array.isArray(v) ? v.map(reorder) : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.length - b.length || a.localeCompare(b)).map(([k, x]) => [k, reorder(x)]))
      : v);
    const stored = diffFix(base(), after).map((c) => reorder(c) as typeof c);
    for (const change of stored) expect(undoBlocked(after, change)).toBeNull();
  });

  it("removes an added competency and unmaps the activities that used it", () => {
    const after = base();
    after.competencies.push({ code: "C2", label: "Records", description: "", type: "Functional", area: "", kcm: "", levels: null });
    after.roles[0].activities[1].comp = "C2@L3";
    const change = diffFix(base(), after).find((c) => c.id === "competency:C2")!;
    const patch = applyUndo(after, change);
    expect(patch.competencies?.map((c) => c.code)).toEqual(["C1"]);
    expect(patch.roles?.[0].activities[1].comp).toBe("");
    expect(patch.rolesDirty).toBe(true);
  });

  it("puts back a competency's fields without touching its ladder, and a ladder on its own", () => {
    const after = base();
    after.competencies[0].label = "Immunisation sessions";
    after.competencies[0].levels = ladder("Administers");
    const changes = diffFix(base(), after);
    const fields = applyUndo(after, changes.find((c) => c.kind === "competency")!);
    expect(fields.competencies?.[0]).toMatchObject({ label: "Immunisation", levels: ladder("Administers") });
    const levels = applyUndo(after, changes.find((c) => c.kind === "ladder")!);
    expect(levels.competencies?.[0]).toMatchObject({ label: "Immunisation sessions", levels: ladder("Gives") });
  });
});
