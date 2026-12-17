// THE COST REPORT (Dec 2026): who made which FRACs, and what the AI used and cost, for the portal's Reports tab. Reads
// the per-call log (ai_calls), so its totals match `npm run ai:report`, and joins it to jobs, FRACs, reviews and names.
// Read-only and across all users: the uiproxy decides who may call it (routes/report.routes.ts).
import { JOBS, REPORTS } from "../config/constants.ts";
import type { AiCall } from "../models/ai-call.model.ts";
import type { Job } from "../models/job.model.ts";
import type { ReviewRecord } from "../models/review.model.ts";
import type { FracReportDetail, FracReportRecord, FracReportRow, ReportLimits, ReviewReportRow, Usage, UsageReport, UserRef } from "../models/usage-report.model.ts";
import type { Repositories } from "../repositories/index.ts";
import { dayOf, endOfDay, startOfDay, startOfMonth } from "../utils/report-clock.ts";
import { notFound } from "../utils/response.ts";
import type { ReportQuery } from "../validations/report.schema.ts";
import { worstSeverity } from "./review.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DELETED_FRAC = "Deleted FRAC";

/** Step names in the order the Creator runs them, then the Reviewer. A kind missing here shows under its own name, last. */
const STEP_LABELS: Record<string, string> = {
  research: "Job research",
  competencies: "Competencies",
  roles: "Roles & activities",
  "verify-roles": "Roles check",
  "link-sources": "Link sources",
  ladders: "Level ladders",
  check: "Expert check",
  "fix-all": "Fix findings",
  review: "Review FRAC upload",
};
const STEP_ORDER = Object.keys(STEP_LABELS);
const UNKNOWN_STEP = "unknown";
/** The Creator step numbers in FRAC.log (spec 5). */
const LOG_STEP_LABELS: Record<number, string> = { 2: "Job research", 3: "Roles & activities", 4: "Competencies", 5: "Level ladders" };
const stepLabel = (kind: string) => STEP_LABELS[kind] ?? kind;
const stepRank = (kind: string) => (STEP_ORDER.includes(kind) ? STEP_ORDER.indexOf(kind) : STEP_ORDER.length);

/** AI use summed over `calls`. Runs are the distinct jobs behind them. */
export function sumUsage(calls: AiCall[]): Usage {
  const total: Usage = { runs: new Set(calls.map((c) => c.jobId).filter(Boolean)).size, calls: calls.length, failed: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, webSearches: 0, costUsd: 0 };
  for (const c of calls) {
    if (c.outcome !== "ok") total.failed++;
    total.inputTokens += c.inputTokens;
    total.outputTokens += c.outputTokens;
    total.cacheReadTokens += c.cacheReadTokens;
    total.webSearches += c.webSearches;
    total.costUsd += c.costUsd;
  }
  return total;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = out.get(k);
    if (group) group.push(item);
    else out.set(k, [item]);
  }
  return out;
}

const byStep = (calls: AiCall[]): UsageReport["byStep"] =>
  [...groupBy(calls, (c) => c.jobKind ?? UNKNOWN_STEP)]
    .map(([kind, cs]) => ({ kind, label: stepLabel(kind), ...sumUsage(cs) }))
    .sort((a, b) => stepRank(a.kind) - stepRank(b.kind));

const byCost = (a: Usage, b: Usage) => b.costUsd - a.costUsd || b.calls - a.calls;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
/** Job.usage.billedUsd is what the daily limit itself adds up, so the report shows the figure that is enforced. */
const billed = (job: Job) => Number(job.usage.billedUsd) || 0;

/** A call with the job behind it; the job is undefined only if its row was pruned. */
interface Spend {
  call: AiCall;
  job: Job | undefined;
}

export class UsageReportService {
  constructor(private readonly repos: Repositories) {}

  /**
   * The report for a period and optional user, state and position. A FRAC is listed when it was created, edited or used
   * the AI in the period; its usage is only what it used in the period. Limits always cover everyone, whatever the filters.
   */
  async usage(query: ReportQuery, now = new Date()): Promise<UsageReport> {
    const offset = REPORTS.utcOffsetMinutes;
    const from = query.from ? startOfDay(query.from, offset) : new Date(0);
    const to = query.to ? endOfDay(query.to, offset) : null;
    const inPeriod = (at: string) => new Date(at) >= from && (!to || new Date(at) < to);
    const [calls, jobs, fracs, allReviews, names, limits] = await Promise.all([
      this.repos.aiCalls.listSince(from),
      // A job started just before the period can make its calls inside it
      this.repos.jobs.listSince(new Date(from.getTime() - DAY_MS)),
      this.repos.fracs.listForReport(),
      this.repos.reviews.listSince(new Date(0)),
      this.repos.users.names(),
      this.limits(now),
    ]);
    const user = (id: string): UserRef => ({ id, name: names.get(id) ?? null });
    const uploads = allReviews.filter((r) => r.kind === "upload");

    const matches = (ownerId: string, cadre: string, state: string) =>
      (!query.user || query.user === ownerId) && (!query.cadre || query.cadre === cadre) && (!query.state || query.state === state);
    const jobById = new Map(jobs.map((j) => [j.id, j]));
    const places = new Map<string, { cadre: string; state: string }>([
      ...fracs.map((f) => [f.id, f] as const),
      ...uploads.map((r) => [r.id, { cadre: r.ctx.cadre ?? "", state: r.ctx.state ?? "" }] as const),
    ]);
    const spend: Spend[] = calls
      .filter((c) => inPeriod(c.createdAt) && (query.estimates || !c.estimated))
      .map((call) => ({ call, job: call.jobId ? jobById.get(call.jobId) : undefined }))
      .filter(({ job }) => {
        const place = (job?.targetId && places.get(job.targetId)) || splitLabel(job?.targetLabel);
        return matches(job?.ownerId ?? "", place.cadre, place.state);
      });
    const byTarget = groupBy(spend, (s) => s.job?.targetId ?? "");
    const callsOn = (id: string) => (byTarget.get(id) ?? []).map((s) => s.call);

    const shownFracs = fracs.filter((f) => matches(f.ownerId, f.cadre, f.state) && (inPeriod(f.createdAt) || inPeriod(f.updatedAt) || byTarget.has(f.id)));
    const shownReviews = uploads.filter((r) => matches(r.ownerId, r.ctx.cadre ?? "", r.ctx.state ?? "") && (inPeriod(r.createdAt) || byTarget.has(r.id)));
    const fracRows = [
      ...shownFracs.map((f) => fracRow(f, user(f.ownerId), callsOn(f.id))),
      ...deletedFracs(byTarget, places).map(({ id, job }) => deletedRow(id, job, user(job.ownerId), callsOn(id))),
    ];
    const reviewRows = shownReviews.map((r) => reviewRow(r, user(r.ownerId), callsOn(r.id)));

    const created = shownFracs.filter((f) => inPeriod(f.createdAt));
    const reviewed = shownReviews.filter((r) => inPeriod(r.createdAt));
    const owners = unique([...spend.map((s) => s.job?.ownerId ?? ""), ...shownFracs.map((f) => f.ownerId), ...shownReviews.map((r) => r.ownerId)]);
    const paidFracs = fracRows.filter((f) => f.usage.costUsd > 0);
    const shownCalls = spend.map((s) => s.call);
    return {
      generatedAt: now.toISOString(),
      from: query.from ?? null,
      to: query.to ?? null,
      includesEstimates: shownCalls.some((c) => c.estimated),
      totals: {
        ...sumUsage(shownCalls),
        fracs: fracRows.length,
        fracsCreated: created.length,
        reviews: reviewed.length,
        users: owners.length,
        avgCostPerFracUsd: paidFracs.length ? paidFracs.reduce((sum, f) => sum + f.usage.costUsd, 0) / paidFracs.length : 0,
      },
      limits: { ...limits, users: limits.users.map((u) => ({ ...u, ...user(u.id) })) },
      byDay: [...groupBy(shownCalls, (c) => dayOf(c.createdAt, offset))]
        .map(([day, cs]) => ({ day, ...sumUsage(cs) }))
        .sort((a, b) => a.day.localeCompare(b.day)),
      byStep: byStep(shownCalls),
      byUser: owners
        .map((id) => ({
          ...user(id),
          fracsCreated: created.filter((f) => f.ownerId === id).length,
          reviews: reviewed.filter((r) => r.ownerId === id).length,
          ...sumUsage(spend.filter((s) => s.job?.ownerId === id).map((s) => s.call)),
        }))
        .sort(byCost),
      byModel: [...groupBy(shownCalls, (c) => JSON.stringify([c.provider, c.model]))]
        .map(([key, cs]) => {
          const [provider, model] = JSON.parse(key) as [string, string];
          return { provider, model, ...sumUsage(cs) };
        })
        .sort(byCost),
      fracs: fracRows,
      reviews: reviewRows,
      options: {
        users: unique([...fracs, ...uploads, ...jobs].map((x) => x.ownerId)).map(user),
        states: unique([...places.values()].map((p) => p.state)),
        cadres: unique([...places.values()].map((p) => p.cadre)),
      },
    };
  }

  /** One FRAC over its whole life: cost per step, every run, versions, feedback and documents. A deleted FRAC keeps only its runs. */
  async frac(id: string): Promise<FracReportDetail> {
    const [records, frac, jobs, names] = await Promise.all([
      this.repos.fracs.listForReport(), this.repos.fracs.get(id), this.repos.jobs.listForTarget(id), this.repos.users.names(),
    ]);
    const record = records.find((r) => r.id === id);
    const lastJob = jobs.at(-1);
    if (!record && (!lastJob || lastJob.kind === "review")) throw notFound("FRAC");
    const user = (userId: string): UserRef => ({ id: userId, name: names.get(userId) ?? null });
    const [calls, versions, documents] = await Promise.all([
      this.repos.aiCalls.listForJobs(jobs.map((j) => j.id)), this.repos.fracs.versions(id), this.repos.documents.listForFrac(id),
    ]);
    const callsByJob = groupBy(calls, (c) => c.jobId ?? "");
    // Sample runs are listed but marked, and never counted as cost
    const billed = calls.filter((c) => !c.estimated);
    return {
      frac: record ? fracRow(record, user(record.ownerId), billed) : deletedRow(id, lastJob as Job, user((lastJob as Job).ownerId), billed),
      byStep: byStep(billed),
      runs: jobs.map((j) => ({
        at: j.createdAt, label: stepLabel(j.kind), status: j.status, errorCode: j.errorCode, user: user(j.ownerId),
        sample: (callsByJob.get(j.id) ?? []).some((c) => c.estimated), usage: sumUsage(callsByJob.get(j.id) ?? []),
      })).reverse(),
      versions: versions.map((v) => ({ at: v.createdAt, reason: v.reason })),
      feedback: (frac?.log ?? [])
        .filter((l) => l.feedback || l.guidance || l.applied?.length)
        .map((l) => ({ at: l.at, label: LOG_STEP_LABELS[l.step] ?? `Step ${l.step}`, feedback: l.feedback, guidance: l.guidance ?? "", applied: l.applied ?? [] }))
        .reverse(),
      documents: documents.map((d) => ({ at: d.createdAt, kind: d.kind, filename: d.filename })).reverse(),
    };
  }

  /** The limits job-runner.ts enforces, with what is used of each now. */
  private async limits(now: Date): Promise<ReportLimits> {
    const offset = REPORTS.utcOffsetMinutes;
    const [recent, monthUsd, todayUsd] = await Promise.all([
      this.repos.jobs.listSince(new Date(now.getTime() - DAY_MS)),
      this.repos.aiCalls.billedSince(startOfMonth(now, offset)),
      this.repos.aiCalls.billedSince(startOfDay(dayOf(now, offset), offset)),
    ]);
    const limitUsd = JOBS.monthlyBudgetUsd;
    return {
      perStepUsd: JOBS.maxCostUsd,
      perUserActiveSteps: JOBS.maxActivePerUser,
      perUserDailyUsd: JOBS.dailyBudgetPerUserUsd,
      users: [...groupBy(recent, (j) => j.ownerId)]
        .map(([id, js]) => ({ id, name: null, usedUsd: js.reduce((sum, j) => sum + billed(j), 0) }))
        .filter((u) => u.usedUsd > 0)
        .sort((a, b) => b.usedUsd - a.usedUsd),
      month: {
        limitUsd,
        warnPercent: JOBS.monthlyWarnPercent,
        usedUsd: monthUsd,
        state: monthState(monthUsd, limitUsd, JOBS.monthlyWarnPercent),
        resetsAt: startOfMonth(now, offset, 1).toISOString(),
      },
      today: { warnUsd: REPORTS.dailyBudgetUsd, usedUsd: todayUsd },
    };
  }
}

/** Where the month stands: "blocked" once new steps are refused, "warning" from warnPercent of the limit. */
export function monthState(usedUsd: number, limitUsd: number, warnPercent: number): ReportLimits["month"]["state"] {
  if (!limitUsd) return "ok";
  if (usedUsd >= limitUsd) return "blocked";
  return usedUsd >= (limitUsd * warnPercent) / 100 ? "warning" : "ok";
}

/** "ANM · Bihar" (Job.targetLabel) back into its parts, so a deleted FRAC still answers to the filters. */
function splitLabel(label: string | null | undefined): { cadre: string; state: string } {
  const at = label?.lastIndexOf(" · ") ?? -1;
  return label && at >= 0 ? { cadre: label.slice(0, at), state: label.slice(at + 3) } : { cadre: "", state: "" };
}

/** Targets with spend but no row any more. Only FRACs can be deleted, so review jobs are left out. */
function deletedFracs(byTarget: Map<string, Spend[]>, known: Map<string, unknown>): { id: string; job: Job }[] {
  return [...byTarget].flatMap(([id, spend]) => {
    const job = spend[0].job;
    return id && job && job.kind !== "review" && !known.has(id) ? [{ id, job }] : [];
  });
}

const fracRow = (f: FracReportRecord, createdBy: UserRef, calls: AiCall[]): FracReportRow => ({
  id: f.id, title: `${f.cadre} · ${f.state}`, cadre: f.cadre, state: f.state, createdBy, deleted: false, step: f.step, imported: f.imported,
  counts: f.counts, worst: worstSeverity(f.findings ? { findings: f.findings } : null), createdAt: f.createdAt, updatedAt: f.updatedAt, usage: sumUsage(calls),
});

const deletedRow = (id: string, job: Job, createdBy: UserRef, calls: AiCall[]): FracReportRow => ({
  id, title: job.targetLabel ?? DELETED_FRAC, ...splitLabel(job.targetLabel), createdBy, deleted: true, step: null, imported: null,
  counts: null, worst: null, createdAt: null, updatedAt: null, usage: sumUsage(calls),
});

const reviewRow = (r: ReviewRecord, reviewedBy: UserRef, calls: AiCall[]): ReviewReportRow => ({
  id: r.id, title: r.report?.title || r.sourceName, cadre: r.ctx.cadre ?? "", state: r.ctx.state ?? "", reviewedBy, worst: worstSeverity(r.report), createdAt: r.createdAt, usage: sumUsage(calls),
});
