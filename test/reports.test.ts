// The cost report over HTTP on the in-memory store: attribution, filters, limits, deleted FRACs and the Excel export.
import ExcelJS from "exceljs";
import request from "supertest";
import { createApp } from "../src/app.ts";
import { loadReviewRules } from "../src/config/review-rules.ts";
import type { AiCall } from "../src/models/ai-call.model.ts";
import { memoryRepositories } from "../src/repositories/index.ts";
import { ComputedOnlyReviewer } from "../src/services/ai-review.service.ts";
import { DocumentService } from "../src/services/document.service.ts";
import { FracService } from "../src/services/frac.service.ts";
import { JobRunner, MONTHLY_LIMIT_REACHED } from "../src/services/queue/job-runner.ts";
import { ReviewService } from "../src/services/review.service.ts";
import { monthState, UsageReportService } from "../src/services/usage-report.service.ts";
import { stubProvider } from "./support/stub-provider.ts";

const ASHA = { "x-user-id": "u-asha", "x-user-name": "Asha%20Kumari" };
const RAVI = { "x-user-id": "u-ravi" };

function setup() {
  const repos = memoryRepositories();
  const runner = new JobRunner(repos.jobs, undefined, repos.aiCalls);
  const reviews = new ReviewService(repos, runner, new ComputedOnlyReviewer(), () => loadReviewRules());
  const provider = stubProvider();
  const fracs = new FracService(repos, runner, reviews, () => "Method text", provider);
  const app = createApp({ fracs, documents: new DocumentService(repos, fracs), reviews, jobs: repos.jobs, reports: new UsageReportService(repos), users: repos.users, provider });
  let seq = 0;
  /** One finished job with one call, as the job runner would have stored it. */
  const spend = async (ownerId: string, targetId: string, kind: string, costUsd: number, over: Partial<AiCall> = {}) => {
    const at = over.createdAt ?? new Date().toISOString();
    const id = `job-${++seq}`;
    await repos.jobs.insert({
      id, ownerId, kind, targetId, status: "done", msg: "", done: 0, total: 0, error: null, errorCode: null,
      usage: { costUsd, billedUsd: over.estimated ? 0 : costUsd }, createdAt: at, updatedAt: at,
    });
    await repos.aiCalls.insert({
      jobId: id, jobKind: kind, provider: "claude", model: "claude-sonnet-5-5", task: kind, tier: "complex", outcome: "ok", latencyMs: 1000,
      inputTokens: 1000, outputTokens: 200, cacheReadTokens: 100, thinkingTokens: 0, webSearches: 1, costUsd, estimated: false, startedAt: at, createdAt: at, ...over,
    });
  };
  const create = async (who: Record<string, string>, cadre: string, state: string) =>
    (await request(app).post("/v1/fracs").set(who).send({ cadre, state }).expect(201)).body.id as string;
  const report = async (query = "") => (await request(app).get(`/v1/reports/usage${query}`).set(RAVI).expect(200)).body;
  return { app, repos, runner, spend, create, report };
}

describe("GET /v1/reports/usage", () => {
  it("shows every user's FRACs with who made them and what they cost", async () => {
    const { create, spend, report } = setup();
    const anm = await create(ASHA, "ANM", "Bihar");
    const gnm = await create(RAVI, "GNM", "Assam");
    await spend("u-asha", anm, "research", 0.2);
    await spend("u-asha", anm, "ladders", 0.3);
    await spend("u-ravi", gnm, "research", 0.1, { outcome: "invalid" });

    const r = await report();
    expect(r.totals).toMatchObject({ fracs: 2, fracsCreated: 2, users: 2, runs: 3, calls: 3, failed: 1, inputTokens: 3000, outputTokens: 600, webSearches: 3 });
    expect(r.totals.costUsd).toBeCloseTo(0.6);
    expect(r.totals.avgCostPerFracUsd).toBeCloseTo(0.3);
    const row = r.fracs.find((f: { id: string }) => f.id === anm);
    expect(row).toMatchObject({ title: "ANM · Bihar", createdBy: { id: "u-asha", name: "Asha Kumari" }, deleted: false, step: 1 });
    expect(row.usage.costUsd).toBeCloseTo(0.5);
    // No name yet: the id still says who
    expect(r.fracs.find((f: { id: string }) => f.id === gnm).createdBy).toEqual({ id: "u-ravi", name: null });
    expect(r.byStep.map((s: { label: string; runs: number }) => [s.label, s.runs])).toEqual([["Job research", 2], ["Level ladders", 1]]);
    expect(r.byUser.map((u: { id: string }) => u.id)).toEqual(["u-asha", "u-ravi"]);
    expect(r.limits.users[0]).toMatchObject({ id: "u-asha", name: "Asha Kumari", usedUsd: 0.5 });
  });

  it("filters by user, state, position and period, but never narrows the limits", async () => {
    const { create, spend, report } = setup();
    const anm = await create(ASHA, "ANM", "Bihar");
    await create(RAVI, "GNM", "Assam");
    await spend("u-asha", anm, "research", 0.2);
    await spend("u-asha", anm, "check", 0.4, { createdAt: "2026-01-10T10:00:00Z" });

    const ravi = await report("?user=u-ravi");
    expect(ravi.fracs.map((f: { cadre: string }) => f.cadre)).toEqual(["GNM"]);
    expect(ravi.totals.costUsd).toBe(0);
    expect(ravi.limits.month.usedUsd).toBeCloseTo(0.2);
    expect(ravi.options.users).toHaveLength(2);
    expect((await report("?state=Bihar&cadre=ANM")).totals.costUsd).toBeCloseTo(0.6);

    const january = await report("?from=2026-01-01&to=2026-01-31");
    expect(january.totals).toMatchObject({ fracs: 1, fracsCreated: 0, calls: 1 });
    expect(january.byDay).toEqual([expect.objectContaining({ day: "2026-01-10", calls: 1 })]);
  });

  it("leaves sample runs out unless asked, and then says costs are estimates", async () => {
    const { create, spend, report } = setup();
    const id = await create(ASHA, "ANM", "Bihar");
    await spend("u-asha", id, "research", 0.2, { estimated: true, provider: "mock" });
    expect(await report()).toMatchObject({ includesEstimates: false, totals: { calls: 0 } });
    expect(await report("?estimates=true")).toMatchObject({ includesEstimates: true, totals: { calls: 1 }, limits: { month: { usedUsd: 0 } } });
  });

  it("still names a deleted FRAC and counts its cost", async () => {
    const { app, create, spend, report } = setup();
    const id = await create(ASHA, "ANM", "Bihar");
    await spend("u-asha", id, "research", 0.2);
    await request(app).delete(`/v1/fracs/${id}`).set(ASHA).expect(204);

    const r = await report("?state=Bihar");
    expect(r.fracs).toEqual([expect.objectContaining({ id, title: "ANM · Bihar", cadre: "ANM", deleted: true, counts: null, createdBy: { id: "u-asha", name: "Asha Kumari" } })]);
    const detail = await request(app).get(`/v1/reports/fracs/${id}`).set(RAVI).expect(200);
    expect(detail.body.runs).toEqual([expect.objectContaining({ label: "Job research", status: "done" })]);
  });

  it("rejects a bad period", async () => {
    const { app } = setup();
    await request(app).get("/v1/reports/usage?from=yesterday").set(RAVI).expect(400);
    await request(app).get("/v1/reports/usage?from=2026-02-01&to=2026-01-01").set(RAVI).expect(400);
  });
});

describe("report detail and export", () => {
  it("lists sample runs of a FRAC but keeps them out of its cost", async () => {
    const { app, create, spend } = setup();
    const id = await create(ASHA, "ANM", "Bihar");
    await spend("u-asha", id, "research", 0.2, { estimated: true, provider: "mock" });
    const { body } = await request(app).get(`/v1/reports/fracs/${id}`).set(RAVI).expect(200);
    expect(body).toMatchObject({ frac: { usage: { runs: 0, costUsd: 0 } }, byStep: [], runs: [{ sample: true, usage: { costUsd: 0.2 } }] });
  });

  it("lists one FRAC's runs, versions and feedback without its content", async () => {
    const { app, repos, create, spend } = setup();
    const id = await create(ASHA, "ANM", "Bihar");
    await spend("u-asha", id, "research", 0.2);
    const frac = (await repos.fracs.get(id))!;
    await repos.fracs.update({ ...frac, log: [{ at: "2026-12-01T00:00:00Z", step: 2, feedback: "Add VHSND", applied: ["1 role"] }, { at: "2026-12-01T00:00:00Z", step: 3, feedback: "" }] });
    await repos.fracs.snapshot(frac, "Research");

    const { body } = await request(app).get(`/v1/reports/fracs/${id}`).set(RAVI).expect(200);
    expect(body.versions).toEqual([expect.objectContaining({ reason: "Research" })]);
    expect(body.feedback).toEqual([expect.objectContaining({ label: "Job research", feedback: "Add VHSND", applied: ["1 role"] })]);
    expect(body.runs[0]).toMatchObject({ sample: false, usage: { costUsd: 0.2 } });
    expect(body.frac).not.toHaveProperty("roles");
    await request(app).get("/v1/reports/fracs/none").set(RAVI).expect(404);
  });

  it("exports the filtered report to Excel with numbers as numbers", async () => {
    const { app, create, spend } = setup();
    const id = await create(ASHA, "ANM", "Bihar");
    await spend("u-asha", id, "research", 0.2);
    const res = await request(app).get("/v1/reports/usage/export.xlsx?user=u-asha").set(RAVI).buffer(true)
      .parse((r, done) => { const parts: Buffer[] = []; r.on("data", (c: Buffer) => parts.push(c)); r.on("end", () => done(null, Buffer.concat(parts))); }).expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    expect(wb.worksheets.map((s) => s.name)).toEqual(["Summary", "FRACs", "Reviews", "By user", "By step", "By day", "By model"]);
    const header = (wb.getWorksheet("FRACs")!.getRow(1).values as string[]);
    const row = wb.getWorksheet("FRACs")!.getRow(2);
    expect(row.getCell(header.indexOf("Created by")).value).toBe("Asha Kumari");
    expect(row.getCell(header.indexOf("Cost (USD)")).value).toBeCloseTo(0.2);
  });
});

describe("monthly limit", () => {
  it("is ok, then warns, then blocks", () => {
    expect([monthState(79, 100, 80), monthState(80, 100, 80), monthState(100, 100, 80), monthState(500, 0, 80)]).toEqual(["ok", "warning", "blocked", "ok"]);
  });

  it("refuses any user's new step once everyone's spend this month reaches it; estimates do not count", async () => {
    const { repos, spend } = setup();
    const runner = new JobRunner(repos.jobs, undefined, repos.aiCalls, 0, { maxActive: 0, dailyBudgetUsd: 0, monthlyBudgetUsd: 1 });
    const start = () => runner.start({ ownerId: "u-new", kind: "research", targetId: null, msg: "" }, async () => undefined);
    await spend("u-asha", "f1", "research", 0.9);
    await spend("u-asha", "f1", "research", 5, { estimated: true });
    await spend("u-asha", "f1", "research", 5, { createdAt: "2026-01-10T10:00:00Z" });
    await expect(start()).resolves.toMatchObject({ status: "queued" });
    await spend("u-ravi", "f2", "research", 0.1);
    await expect(start()).rejects.toMatchObject({ status: 429, code: MONTHLY_LIMIT_REACHED });
    await runner.idle();
  });
});
