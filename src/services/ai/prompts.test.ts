import { rmSync, writeFileSync } from "node:fs";
import type { Frac } from "../../models/frac.model.ts";
import { reviewGuard } from "./prompts.ts";

const frac = (cadre: string) => ({ cadre, cadreFull: "" }) as unknown as Frac;

describe("reviewGuard: the Reviewer's rules in the Creator's prompts", () => {
  it("gives an ANM FRAC every scope rule with what to write instead, and the outdated names", () => {
    const g = reviewGuard(frac("ANM"));
    expect(g).toContain("THE EXPERT CHECK FLAGS THESE AS BEYOND ANM SCOPE");
    expect(g).toContain("- Managing complications or complicated deliveries. Write instead: Identify complications");
    expect(g).toContain("- Unspecified emergency drugs. Write instead: Name only the drugs");
    expect(g).toContain('never write "emergency drugs"');
    expect(g).toContain("OUTDATED NAMES THE EXPERT CHECK FLAGS");
  });

  it("gives a cadre with no scope rules only the outdated names", () => {
    const g = reviewGuard(frac("Data Entry Operator"));
    expect(g).not.toContain("BEYOND");
    expect(g).toContain("OUTDATED NAMES");
  });
});

describe("prompt caching and state context in the prompts", () => {
  const file = "config/state-context/zz-test-state.json";
  afterAll(() => rmSync(file, { force: true }));

  it("puts the shared part before the cache break in the batched prompts, and the batch after it", async () => {
    const { activitiesPrompt, laddersPrompt, reviewChecklistPrompt } = await import("./prompts.ts");
    const { splitAtCacheBreak } = await import("../../providers/text/types.ts");
    const frac = {
      cadre: "ANM", cadreFull: "ANM", state: "Bihar", size: "compact", sizeBy: "team", prompt: "", postings: [{ key: "P1", label: "Sub-Centre" }],
      research: { authorised: "", notAuthorised: "" }, roles: [], competencies: [{ code: "C1", label: "Immunisation", type: "Domain", description: "Gives vaccines", levels: null }],
    } as never;
    const a = splitAtCacheBreak(activitiesPrompt(frac, [{ code: "R1", title: "Immunise" }], 4));
    expect(a?.cached).toContain("METHOD");
    expect(a?.rest).toContain("R1 Immunise");
    expect(a?.cached).not.toContain("R1 Immunise");
    const l1 = splitAtCacheBreak(laddersPrompt(frac, ["C1"]));
    const l2 = splitAtCacheBreak(laddersPrompt(frac, []));
    expect(l1?.cached).toBe(l2?.cached);
    expect(l1?.rest).toContain("C1 Immunisation");
    const r = splitAtCacheBreak(reviewChecklistPrompt("ANM", "Bihar", [{ code: "C1", text: "x" }], []));
    expect(r?.rest).toContain("C1");
  });

  it("adds a state's verified context to the Creator and review prompts, and nothing without a pack", async () => {
    const { stateContext, reviewStatePrompt } = await import("./prompts.ts");
    expect(stateContext({ state: "Zz Test State", cadre: "ASHA" })).toBe("");
    writeFileSync(file, JSON.stringify({ state: "Zz Test State", updated: "2026-11-23", entries: [
      { category: "State schemes", name: "Test Mother Scheme", detail: "Cash for facility births", source: { title: "Order 1", issuer: "DoH", year: "2025" }, verified: true },
      { category: "State schemes", name: "Unchecked Scheme", source: { title: "Order 2" }, verified: false },
    ] }));
    const block = stateContext({ state: "Zz Test State", cadre: "ASHA" });
    expect(block).toContain("VERIFIED STATE CONTEXT: Zz Test State");
    expect(block).toContain("[State schemes] Test Mother Scheme: Cash for facility births (source: Order 1, DoH, 2025)");
    expect(block).not.toContain("Unchecked Scheme");
    expect(reviewStatePrompt("ASHA", "Zz Test State", "FRAC")).toContain("may name one of them as missing");
  });
});
