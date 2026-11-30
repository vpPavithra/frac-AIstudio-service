// The decision rule for `npm run compare:models` (compare-models.ts), kept pure so it is unit-tested without AI.
// A4 (25 Nov 2026): Haiku 5.5 may write the level ladders only if its ladders score as well as Sonnet 5.5's.

/** One FRAC's ladders rewritten by one profile and checked by the expert check. */
export interface ProfileResult {
  profile: string;
  blockers: number;
  majors: number;
  minors: number;
  ladderFindings: number;
  scopeFindings: number;
  ladderCostUsd: number;
  ladderSeconds: number;
}

/** The cheaper profile passes on a FRAC when it raises no more blockers and at most one extra major. */
export function cheaperPasses(baseline: ProfileResult, cheaper: ProfileResult): boolean {
  return cheaper.blockers <= baseline.blockers && cheaper.majors <= baseline.majors + 1;
}

/** Switch only when the cheaper profile passes on every FRAC compared. */
export function decide(pairs: { frac: string; baseline: ProfileResult; cheaper: ProfileResult }[]): { switch: boolean; failed: string[] } {
  const failed = pairs.filter((p) => !cheaperPasses(p.baseline, p.cheaper)).map((p) => p.frac);
  return { switch: pairs.length > 0 && failed.length === 0, failed };
}
