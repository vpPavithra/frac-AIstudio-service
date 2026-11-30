import type { FracDocument } from "../../models/document.model.ts";
import type { Frac } from "../../models/frac.model.ts";
import { activitiesPrompt } from "./prompts.ts";
import { sourceRefs } from "./source-refs.ts";

const frac = {
  cadre: "ANM", cadreFull: "ANM", state: "Bihar", size: "compact", sizeBy: "team", prompt: "", postings: [], roles: [], competencies: [],
  research: { authorised: "", notAuthorised: "", sources: [
    { title: "IPHS 2022", issuer: "MoHFW", year: "2022", use: "", tier: "Facility standard", url: "https://nhm.gov.in/iphs" },
    { title: "ANM job responsibilities", issuer: "MoHFW", year: "", use: "", tier: "JD" },
  ] },
} as unknown as Frac;
const doc = (kind: FracDocument["kind"], filename: string) => ({ id: filename, kind, filename } as FracDocument);

describe("sourceRefs", () => {
  const refs = sourceRefs(frac, [doc("brief", "Bihar ANM JD.pdf"), doc("competencies", "comps.xlsx")]);

  it("numbers research sources S1… and uploaded job descriptions D1…, and nothing else", () => {
    expect(refs.block).toContain("S1 IPHS 2022 (MoHFW, 2022)");
    expect(refs.block).toContain("S2 ANM job responsibilities (MoHFW)");
    expect(refs.block).toContain("D1 Bihar ANM JD.pdf");
    expect(refs.block).not.toContain("comps.xlsx");
  });

  it("turns a ref into a copy of the source's title and link, and drops what is not on the list", () => {
    expect(refs.resolve("S1")).toEqual({ kind: "source", title: "IPHS 2022", url: "https://nhm.gov.in/iphs" });
    expect(refs.resolve(" s2 ")).toEqual({ kind: "source", title: "ANM job responsibilities" });
    expect(refs.resolve("D1")).toEqual({ kind: "document", title: "Bihar ANM JD.pdf" });
    for (const bad of ["", "S0", "S9", "D2", "IPHS", undefined]) expect(refs.resolve(bad)).toBeUndefined();
  });

  it("gives a research source's tier, JD for the team's uploaded job description, and nothing for unknown refs", () => {
    const tiered = sourceRefs({ ...frac, research: { ...frac.research!, sources: [
      { title: "IPHS 2022", issuer: "", year: "", use: "", tier: "Facility standard (IPHS 2022 / NQAS)" },
      { title: "Notes", issuer: "", year: "", use: "", tier: "something else" },
    ] } } as Frac, [doc("brief", "JD.pdf")]);
    expect(tiered.tierOf("S1")).toBe("Facility standard");
    expect(tiered.tierOf("S2")).toBe("");
    expect(tiered.tierOf("D1")).toBe("JD");
    expect(tiered.tierOf("S9")).toBe("");
  });

  it("has nothing to cite without sources or documents", () => {
    expect(sourceRefs({ ...frac, research: null } as Frac).any).toBe(false);
  });

  it("puts the source list in the cached part of the activities prompt and asks for a ref", () => {
    const prompt = activitiesPrompt(frac, [{ code: "R1", title: "Immunise" }], 4, undefined, refs.block);
    const cacheBreak = prompt.indexOf("<<frac-studio:cache-break>>");
    expect(prompt.indexOf("S1 IPHS 2022")).toBeLessThan(cacheBreak);
    expect(prompt).toContain('"ref"');
    expect(activitiesPrompt(frac, [{ code: "R1", title: "Immunise" }], 4)).not.toContain('"ref"');
  });
});
