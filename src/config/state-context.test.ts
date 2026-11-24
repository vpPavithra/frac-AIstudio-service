import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadStateContext, stateSlug } from "./state-context.ts";

const source = { title: "State NHM order 12/2025", issuer: "Department of Health", year: "2025", url: "" };
const entry = (name: string, extra: Record<string, unknown> = {}) =>
  ({ category: "State schemes", name, detail: `${name} detail`, appliesTo: [], source, verified: true, ...extra });

describe("state context packs", () => {
  let dir: string;
  const write = (slug: string, pack: unknown) => writeFileSync(path.join(dir, `${slug}.json`), JSON.stringify(pack));
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "state-context-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("names the file after the state", () => {
    expect(stateSlug("Madhya Pradesh")).toBe("madhya-pradesh");
    expect(stateSlug("  Jammu & Kashmir ")).toBe("jammu-kashmir");
  });

  it("returns nothing for a state with no pack, or the national baseline", () => {
    expect(loadStateContext("Karnataka", "ASHA", dir)).toBeNull();
    expect(loadStateContext("", "ASHA", dir)).toBeNull();
  });

  it("uses only verified entries that have a source", () => {
    write("karnataka", { state: "Karnataka", updated: "2026-11-23", entries: [
      entry("Checked scheme"),
      entry("Draft scheme", { verified: false }),
      entry("No source", { source: { title: "" } }),
    ] });
    const pack = loadStateContext("Karnataka", "ASHA", dir);
    expect(pack?.entries.map((e) => e.name)).toEqual(["Checked scheme"]);
    expect(pack?.updated).toBe("2026-11-23");
  });

  it("keeps entries for the cadre by name or family, and entries for every cadre", () => {
    write("karnataka", { state: "Karnataka", entries: [
      entry("For everyone"),
      entry("ASHA only", { appliesTo: ["ASHA"] }),
      entry("ANM family", { appliesTo: ["anm"] }),
    ] });
    expect(loadStateContext("Karnataka", "ASHA", dir)?.entries.map((e) => e.name)).toEqual(["For everyone", "ASHA only"]);
    expect(loadStateContext("Karnataka", "Auxiliary Nurse Midwife", dir)?.entries.map((e) => e.name)).toEqual(["For everyone", "ANM family"]);
  });

  it("returns nothing when every entry is still a draft", () => {
    write("karnataka", { state: "Karnataka", entries: [entry("Draft", { verified: false })] });
    expect(loadStateContext("Karnataka", "ASHA", dir)).toBeNull();
  });

  it("fails loudly on an unknown category, so a typo is not silently ignored", () => {
    write("karnataka", { state: "Karnataka", entries: [entry("Bad", { category: "Schemes" })] });
    expect(() => loadStateContext("Karnataka", "ASHA", dir)).toThrow();
  });

  it("ships no state pack: only the template, until the clinical team adds a verified one", () => {
    expect(loadStateContext("Karnataka", "ASHA")).toBeNull();
  });
});
