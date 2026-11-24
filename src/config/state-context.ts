// Loader for the state context packs (23 Nov 2026): config/state-context/<state>.json, one file per state, written and
// verified by the clinical team (README.md in that folder). Research, the Creator steps, Fix all and the expert check's
// state-fit question read it, so FRACs name the state's real schemes, portals and disease priorities instead of the
// agent leaving them out or marking them "verify". Re-read on every call, like the review rules, so an edit applies
// without a restart. Only entries marked verified, with a source, are used; drafts are ignored.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { cadreFamily } from "../services/review-engine/rules.ts";
import { PATHS } from "./constants.ts";

/** The categories a state context entry may use: the same as the expert check's state-fit categories. */
export const STATE_CONTEXT_CATEGORIES = ["Disease burden", "Delivery and referral", "Language and culture", "State schemes", "Geography and access"] as const;

const entrySchema = z.object({
  category: z.enum(STATE_CONTEXT_CATEGORIES),
  name: z.string().min(1),
  /** What it is, and what this cadre does with it, in one or two sentences. */
  detail: z.string().default(""),
  /** Cadres it applies to, by name or family (e.g. "ASHA", "ANM"); empty means every cadre. */
  appliesTo: z.array(z.string()).default([]),
  source: z.object({ title: z.string().default(""), issuer: z.string().default(""), year: z.string().default(""), url: z.string().default("") }).default({ title: "", issuer: "", year: "", url: "" }),
  /** Set by the clinical reviewer once checked against the source; drafts stay false and are not used. */
  verified: z.boolean().default(false),
});

const packSchema = z.object({
  state: z.string().min(1),
  updated: z.string().default(""),
  reviewedBy: z.string().default(""),
  entries: z.array(entrySchema).default([]),
});

export type StateContextEntry = z.infer<typeof entrySchema>;
export interface StateContextPack {
  state: string;
  updated: string;
  entries: StateContextEntry[];
}

/** "Madhya Pradesh" → "madhya-pradesh": the pack's file name. */
export const stateSlug = (state: string): string => state.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Whether an entry applies to the cadre: no list means every cadre; else the name or its family matches. */
function appliesTo(entry: StateContextEntry, cadre: string): boolean {
  if (!entry.appliesTo.length) return true;
  const name = cadre.trim().toLowerCase();
  const family = cadreFamily(cadre);
  return entry.appliesTo.some((a) => {
    const want = a.trim().toLowerCase();
    return want === name || name.includes(want) || (!!family && family.toLowerCase() === want);
  });
}

/**
 * The verified entries of the state's pack that apply to the cadre, or null when the state has no pack (or no usable
 * entry). A pack that does not parse throws, so a bad edit fails the job loudly instead of being silently skipped.
 */
export function loadStateContext(state: string, cadre: string, dir = path.resolve(process.cwd(), PATHS.stateContext)): StateContextPack | null {
  const slug = stateSlug(state || "");
  if (!slug) return null;
  const file = path.join(dir, `${slug}.json`);
  if (!existsSync(file)) return null;
  const pack = packSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const entries = pack.entries.filter((e) => e.verified && e.source.title.trim() && appliesTo(e, cadre));
  return entries.length ? { state: pack.state, updated: pack.updated, entries } : null;
}
