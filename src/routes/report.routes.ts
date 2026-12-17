// Routes for /v1/reports (the Reports tab). Mounted by routes/index.ts. Unlike every other route these are NOT scoped
// to the caller: they show every user's FRACs and spend. The service knows no roles, so the uiproxy's rule for
// /protected/v8/fracStudio/reports decides who may call them.
import { Router } from "express";
import { reportController } from "../controllers/report.controller.ts";
import type { UsageReportService } from "../services/usage-report.service.ts";

/** /reports: read-only. */
export function reportRoutes(reports: UsageReportService): Router {
  const c = reportController(reports);
  const r = Router();
  r.get("/usage", c.usage);
  r.get("/usage/export.xlsx", c.exportWorkbook);
  r.get("/fracs/:id", c.frac);
  return r;
}
