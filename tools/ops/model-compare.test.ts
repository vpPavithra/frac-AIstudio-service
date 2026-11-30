import { cheaperPasses, decide, type ProfileResult } from "./model-compare.ts";

const result = (profile: string, blockers: number, majors: number): ProfileResult =>
  ({ profile, blockers, majors, minors: 0, ladderFindings: 0, scopeFindings: 0, ladderCostUsd: 0, ladderSeconds: 0 });

describe("A4 model comparison decision", () => {
  it("passes the cheaper profile with no more blockers and at most one extra major", () => {
    expect(cheaperPasses(result("claude", 1, 2), result("claude-mixed", 1, 3))).toBe(true);
    expect(cheaperPasses(result("claude", 1, 2), result("claude-mixed", 2, 2))).toBe(false);
    expect(cheaperPasses(result("claude", 0, 2), result("claude-mixed", 0, 4))).toBe(false);
  });

  it("switches only when every FRAC passes, and names the ones that did not", () => {
    const ok = { frac: "ASHA", baseline: result("claude", 0, 1), cheaper: result("claude-mixed", 0, 1) };
    const bad = { frac: "ANM", baseline: result("claude", 0, 1), cheaper: result("claude-mixed", 1, 1) };
    expect(decide([ok])).toEqual({ switch: true, failed: [] });
    expect(decide([ok, bad])).toEqual({ switch: false, failed: ["ANM"] });
    expect(decide([])).toEqual({ switch: false, failed: [] });
  });
});
