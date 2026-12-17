// The cost report's shapes (GET /v1/reports/...): who made which FRACs and what the AI cost. Built by
// services/usage-report.service.ts, shown on the portal's Reports tab and written to Excel by services/excel/report-writer.ts.
// Holds counts, names and costs only: never FRAC content, prompts or answers.
import type { Finding, Severity } from "./report.model.ts";

/** A FRAC as the report lists it: no content, only counts. Read by FracRepository.listForReport. */
export interface FracReportRecord {
  id: string;
  ownerId: string;
  cadre: string;
  state: string;
  step: number;
  imported: string | null;
  counts: { roles: number; activities: number; competencies: number };
  findings: Pick<Finding, "sev" | "fixed">[] | null;
  createdAt: string;
  updatedAt: string;
}

/** AI use summed over some calls. `runs` counts the steps and checks that made them. */
export interface Usage {
  runs: number;
  calls: number;
  /** Calls that failed or came back in the wrong shape. */
  failed: number;
  /** Every input token, the cached part included. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  webSearches: number;
  costUsd: number;
}

export interface UserRef {
  id: string;
  /** Null until the user next opens FRAC Studio, when the proxy sends it. */
  name: string | null;
}

export interface FracReportRow {
  id: string;
  /** "ANM · Bihar"; a FRAC deleted before names were kept shows as "Deleted FRAC". */
  title: string;
  cadre: string;
  state: string;
  createdBy: UserRef;
  /** A deleted FRAC keeps only its name, owner and cost; the fields below are then null. */
  deleted: boolean;
  step: number | null;
  imported: string | null;
  counts: FracReportRecord["counts"] | null;
  worst: Severity | null;
  createdAt: string | null;
  updatedAt: string | null;
  usage: Usage;
}

export interface ReviewReportRow {
  id: string;
  title: string;
  cadre: string;
  state: string;
  reviewedBy: UserRef;
  worst: Severity | null;
  createdAt: string;
  usage: Usage;
}

export interface ReportLimits {
  /** Billed spend at which one step stops (0 = no limit). */
  perStepUsd: number;
  perUserActiveSteps: number;
  perUserDailyUsd: number;
  /** Billed spend of each user with any in the last 24 hours, highest first. */
  users: (UserRef & { usedUsd: number })[];
  month: { limitUsd: number; warnPercent: number; usedUsd: number; state: "ok" | "warning" | "blocked"; resetsAt: string };
  /** The whole service today; a warning only, nothing stops. */
  today: { warnUsd: number; usedUsd: number };
}

export interface UsageReport {
  generatedAt: string;
  /** Report-clock days, inclusive; null = no bound. */
  from: string | null;
  to: string | null;
  /** True when mock or free-tier runs are included, so costs are partly estimates. */
  includesEstimates: boolean;
  totals: Usage & { fracs: number; fracsCreated: number; reviews: number; users: number; avgCostPerFracUsd: number };
  limits: ReportLimits;
  byDay: (Usage & { day: string })[];
  byStep: (Usage & { kind: string; label: string })[];
  byUser: (Usage & UserRef & { fracsCreated: number; reviews: number })[];
  byModel: (Usage & { provider: string; model: string })[];
  fracs: FracReportRow[];
  reviews: ReviewReportRow[];
  /** Every user, state and position, for the filters (not narrowed by them). */
  options: { users: UserRef[]; states: string[]; cadres: string[] };
}

/**
 * One FRAC opened in the report: its history and what each run cost, over its whole life. `sample` marks mock and
 * free-tier runs: their figures are estimates, left out of `frac.usage` and `byStep`.
 */
export interface FracReportDetail {
  frac: FracReportRow;
  byStep: UsageReport["byStep"];
  runs: { at: string; label: string; status: string; errorCode: string | null; user: UserRef; sample: boolean; usage: Usage }[];
  versions: { at: string; reason: string }[];
  feedback: { at: string; label: string; feedback: string; guidance: string; applied: string[] }[];
  documents: { at: string; kind: string; filename: string }[];
}
