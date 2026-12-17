// Zod schema for the cost report's query string (GET /v1/reports/usage and its Excel export).
import { z } from "zod";

const day = z.iso.date("must be a date like 2026-12-17").optional().or(z.literal("").transform(() => undefined));
const text = z.string().trim().max(200).optional().transform((s) => s || undefined);

/** All optional; days are on the report clock and inclusive. */
export const reportQuerySchema = z
  .object({
    from: day,
    to: day,
    user: text,
    state: text,
    cadre: text,
    /** "true": count mock and free-tier runs too; their costs are estimates, not a bill. */
    estimates: z.string().optional().transform((s) => s === "true"),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ["from"], message: "must not be after the end date" });
export type ReportQuery = z.infer<typeof reportQuerySchema>;
