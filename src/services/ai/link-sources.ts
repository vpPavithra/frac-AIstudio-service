// "LINK SOURCES" (C4, 25 Nov 2026): links the activities of an existing FRAC to the research source or uploaded job
// description each comes from, for FRACs built before activities were linked as they were written. Default-tier
// calls, LINK_BATCH activities each. It sets `link`, and an EMPTY source tier takes the linked research source's tier
// (26 Nov 2026: FRACs from a dictionary with no tier column showed "—"); text, mapping and any tier already set stay
// as they are. A ref that is not on the list is dropped. Run as a job by FracService.startLinkSources.
import type { FracDocument } from "../../models/document.model.ts";
import type { Frac, FracActivityLink } from "../../models/frac.model.ts";
import { JOB_MESSAGES } from "../queue/job-messages.ts";
import { runInBatches } from "./batching.ts";
import { linkSourcesPrompt } from "./prompts.ts";
import { linkSourcesOutput } from "./schemas.ts";
import { sourceRefs } from "./source-refs.ts";
import { callModel, type StepContext } from "./step-context.ts";

/** Activities per call: short lines, so many fit in one answer. */
const LINK_BATCH = 40;

/** Why linking cannot run, or null: it needs activities and something to cite. */
export function linkSourcesNotReady(frac: Frac, documents: FracDocument[]): string | null {
  if (!frac.roles.some((r) => r.activities.length)) return "Build roles and activities before linking their sources";
  if (!sourceRefs(frac, documents).any) return "There are no research sources or uploaded job descriptions to link to";
  return null;
}

/** Links every activity it can; returns how many activities got a link. Saves once, at the end. */
export async function runLinkSources(ctx: StepContext, documents: FracDocument[]): Promise<number> {
  const refs = sourceRefs(ctx.frac, documents);
  const activities = ctx.frac.roles.flatMap((r) => r.activities).map((a) => ({ code: a.code, text: a.text, source: a.source }));
  await ctx.progress(JOB_MESSAGES.linkSources(activities.length), 0, activities.length);
  const links = await runInBatches(
    activities,
    LINK_BATCH,
    3,
    async (batch, started) => {
      const out = await callModel(ctx, "link-sources", "default", linkSourcesPrompt(ctx.frac, refs.block, batch),
        { activities: batch.map((a) => a.code), sources: refs.block }, linkSourcesOutput, { onStarted: started });
      return out.links;
    },
    (_, done) => ctx.progress(JOB_MESSAGES.linkSources(activities.length), done, activities.length),
    { warmFirst: true },
  );
  const byCode = new Map<string, { link: FracActivityLink; tier: string }>();
  for (const l of links) {
    const link = refs.resolve(l.ref);
    if (link) byCode.set(l.code.trim().toUpperCase(), { link, tier: refs.tierOf(l.ref) });
  }
  await ctx.save((latest) => ({
    roles: latest.roles.map((r) => ({
      ...r,
      activities: r.activities.map((a) => {
        const hit = byCode.get(a.code.toUpperCase());
        if (!hit) return a;
        // Only an empty tier is filled; a tier the team or the AI already set is kept
        return { ...a, link: hit.link, ...(!a.tier?.trim() && hit.tier ? { tier: hit.tier } : {}) };
      }),
    })),
  }));
  return byCode.size;
}
