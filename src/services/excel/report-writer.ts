// The cost report as an Excel workbook: one sheet per section of the Reports tab, with real numbers and dates so the
// team can sort and total them. Called by controllers/report.controller.ts. Pure apart from building the buffer.
import ExcelJS from "exceljs";
import { REPORTS } from "../../config/constants.ts";
import type { UsageReport, Usage, UserRef } from "../../models/usage-report.model.ts";
import { dayOf } from "../../utils/report-clock.ts";

const USD = "$#,##0.0000";
const INT = "#,##0";
const DATE_TIME = "yyyy-mm-dd hh:mm";
const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDFEDF9" } };
const SEVERITY: Record<string, string> = { B: "Blocker", M: "Major", m: "Minor" };

interface Column<T> {
  header: string;
  width: number;
  format?: string;
  value: (row: T) => ExcelJS.CellValue;
}

/** Excel has no time zones, so instants are written as the report clock's local time. */
const local = (iso: string | null) => (iso ? new Date(Date.parse(iso) + REPORTS.utcOffsetMinutes * 60_000) : null);

const usageColumns = <T>(of: (row: T) => Usage): Column<T>[] => [
  { header: "AI runs", width: 10, format: INT, value: (r) => of(r).runs },
  { header: "AI calls", width: 10, format: INT, value: (r) => of(r).calls },
  { header: "Failed calls", width: 12, format: INT, value: (r) => of(r).failed },
  { header: "Tokens in", width: 14, format: INT, value: (r) => of(r).inputTokens },
  { header: "of which cached", width: 16, format: INT, value: (r) => of(r).cacheReadTokens },
  { header: "Tokens out", width: 14, format: INT, value: (r) => of(r).outputTokens },
  { header: "Web searches", width: 14, format: INT, value: (r) => of(r).webSearches },
  { header: "Cost (USD)", width: 14, format: USD, value: (r) => of(r).costUsd },
];
const userColumns = <T>(label: string, of: (row: T) => UserRef): Column<T>[] => [
  { header: label, width: 24, value: (r) => of(r).name ?? "" },
  { header: "User ID", width: 38, value: (r) => of(r).id },
];
const self = <T>(row: T) => row;

function addSheet<T>(workbook: ExcelJS.Workbook, name: string, columns: Column<T>[], rows: T[]): void {
  const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = columns.map((c) => ({ header: c.header, width: c.width, style: c.format ? { numFmt: c.format } : {} }));
  rows.forEach((row) => sheet.addRow(columns.map((c) => c.value(row))));
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true };
    cell.fill = HEADER_FILL;
  });
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

/** "FRAC Studio report 2026-11-01 to 2026-12-17.xlsx". */
export const reportFilename = (r: UsageReport) =>
  `FRAC Studio report ${r.from ? `${r.from} to` : "up to"} ${r.to ?? dayOf(r.generatedAt, REPORTS.utcOffsetMinutes)}.xlsx`;

/** Builds the workbook for a report as filtered on screen. */
export async function buildReportWorkbook(r: UsageReport): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Summary");
  summary.columns = [{ width: 44 }, { width: 26 }];
  const money = (label: string, usd: number) => {
    summary.addRow([label, usd]).getCell(2).numFmt = USD;
  };
  summary.addRow(["FRAC Studio: FRACs and AI cost"]).font = { bold: true, size: 14 };
  summary.addRow(["Period", `${r.from ?? "start"} to ${r.to ?? "now"}`]);
  summary.addRow(["Generated", local(r.generatedAt)]).getCell(2).numFmt = DATE_TIME;
  summary.addRow(["Costs", r.includesEstimates ? "Include estimates from sample runs" : "Calculated from tokens at Claude list prices"]);
  summary.addRow([]);
  for (const [label, n] of [
    ["FRACs", r.totals.fracs], ["FRACs created in the period", r.totals.fracsCreated], ["Reviews", r.totals.reviews], ["Users", r.totals.users],
    ["AI calls", r.totals.calls], ["Failed calls", r.totals.failed], ["Tokens in", r.totals.inputTokens], ["Tokens out", r.totals.outputTokens], ["Web searches", r.totals.webSearches],
  ] as const) summary.addRow([label, n]).getCell(2).numFmt = INT;
  money("Total cost (USD)", r.totals.costUsd);
  money("Average cost per FRAC that used AI (USD)", r.totals.avgCostPerFracUsd);
  summary.addRow([]);
  summary.addRow(["Limits now (all users; 0 = no limit)"]).font = { bold: true };
  money("Used this month", r.limits.month.usedUsd);
  money("Monthly limit", r.limits.month.limitUsd);
  money("Limit per user in 24 hours", r.limits.perUserDailyUsd);
  money("Limit per step", r.limits.perStepUsd);

  addSheet(workbook, "FRACs", [
    { header: "Position", width: 24, value: (f) => f.cadre || f.title },
    { header: "State", width: 24, value: (f) => f.state },
    { header: "Status", width: 12, value: (f) => (f.deleted ? "Deleted" : `Step ${f.step} of 6`) },
    ...userColumns<UsageReport["fracs"][number]>("Created by", (f) => f.createdBy),
    { header: "Created", width: 18, format: DATE_TIME, value: (f) => local(f.createdAt) },
    { header: "Updated", width: 18, format: DATE_TIME, value: (f) => local(f.updatedAt) },
    { header: "Roles", width: 8, format: INT, value: (f) => f.counts?.roles ?? null },
    { header: "Activities", width: 10, format: INT, value: (f) => f.counts?.activities ?? null },
    { header: "Competencies", width: 14, format: INT, value: (f) => f.counts?.competencies ?? null },
    { header: "Worst finding", width: 14, value: (f) => (f.worst ? SEVERITY[f.worst] : "") },
    ...usageColumns<UsageReport["fracs"][number]>((f) => f.usage),
    { header: "FRAC ID", width: 38, value: (f) => f.id },
  ], r.fracs);
  addSheet(workbook, "Reviews", [
    { header: "Workbook", width: 40, value: (x) => x.title },
    { header: "Position", width: 24, value: (x) => x.cadre },
    { header: "State", width: 24, value: (x) => x.state },
    ...userColumns<UsageReport["reviews"][number]>("Reviewed by", (x) => x.reviewedBy),
    { header: "Reviewed", width: 18, format: DATE_TIME, value: (x) => local(x.createdAt) },
    { header: "Worst finding", width: 14, value: (x) => (x.worst ? SEVERITY[x.worst] : "") },
    ...usageColumns<UsageReport["reviews"][number]>((x) => x.usage),
  ], r.reviews);
  addSheet(workbook, "By user", [
    ...userColumns<UsageReport["byUser"][number]>("User", self),
    { header: "FRACs created", width: 14, format: INT, value: (u) => u.fracsCreated },
    { header: "Reviews", width: 10, format: INT, value: (u) => u.reviews },
    ...usageColumns<UsageReport["byUser"][number]>(self),
  ], r.byUser);
  addSheet(workbook, "By step", [{ header: "Step", width: 24, value: (s) => s.label }, ...usageColumns<UsageReport["byStep"][number]>(self)], r.byStep);
  addSheet(workbook, "By day", [{ header: "Day", width: 14, value: (d) => d.day }, ...usageColumns<UsageReport["byDay"][number]>(self)], r.byDay);
  addSheet(workbook, "By model", [
    { header: "Profile", width: 18, value: (m) => m.provider },
    { header: "Model", width: 24, value: (m) => m.model || "No answer" },
    ...usageColumns<UsageReport["byModel"][number]>(self),
  ], r.byModel);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
