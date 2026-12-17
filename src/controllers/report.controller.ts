// HTTP handlers for /v1/reports: check the query, call UsageReportService, send JSON or the workbook.
import type { Request, Response } from "express";
import { buildReportWorkbook, reportFilename } from "../services/excel/report-writer.ts";
import type { UsageReportService } from "../services/usage-report.service.ts";
import { parseInput } from "../middleware/validate.ts";
import { reportQuerySchema } from "../validations/report.schema.ts";
import { param, sendXlsx } from "./http.ts";

/** HTTP handlers for the Reports tab. */
export function reportController(reports: UsageReportService) {
  return {
    async usage(req: Request, res: Response) {
      res.json(await reports.usage(parseInput(reportQuerySchema, req.query)));
    },

    async exportWorkbook(req: Request, res: Response) {
      const report = await reports.usage(parseInput(reportQuerySchema, req.query));
      sendXlsx(res, { buffer: await buildReportWorkbook(report), filename: reportFilename(report) });
    },

    async frac(req: Request, res: Response) {
      res.json(await reports.frac(param(req.params.id)));
    },
  };
}
