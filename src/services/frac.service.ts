// FRAC SERVICE: the Creator (spec 5) and My FRACs. Creates, reads, edits, versions and exports FRACs, and
// starts each AI step as a job: brief -> research -> competencies -> roles & activities -> ladders -> expert
// check. Each step function (services/ai/*.step.ts) calls the TextProvider, validates the JSON with Zod and
// records usage/cost; this file checks the step may run (STEP_NOT_READY), merges the result into the latest
// saved FRAC, logs it and snapshots a version. Called by controllers/frac.controller.ts; wired in server.ts.
import { randomUUID } from "node:crypto";
import { fracToModel } from "./review-engine/convert.ts";
import type { Frac, FracChange, FracRole, FracSeed, FracVersion, QuickCheck, QuickCheckTab } from "../models/frac.model.ts";
import type { CheckKey, Finding, Report } from "../models/report.model.ts";
import { normalizeCode } from "./review-engine/refs.ts";
import { buildFracWorkbook, fracWorkbookFilename } from "./excel/workbook-writer.ts";
import type { JobRunner, RecordUsage } from "./queue/job-runner.ts";
import { EXPERT_CHECK_NOTES, JOB_MESSAGES } from "./queue/job-messages.ts";
import type { Repositories } from "../repositories/index.ts";
import type { TextProvider } from "../providers/text/types.ts";
import { sanitizeCodePrefix } from "../utils/codes.ts";
import { badRequest, conflict, notFound } from "../utils/response.ts";
import type { CreateFracInput, FracSeedInput, MatchQuery, PatchFracInput, StepInput } from "../validations/frac.schema.ts";
import { runCompetencies } from "./ai/competencies.step.ts";
import { runLadders } from "./ai/ladders.step.ts";
import { runResearch } from "./ai/research.step.ts";
import { renumberRoles, runRoles } from "./ai/roles.step.ts";
import { rolesVerifyNotReady, verifyRoles } from "./ai/roles-verify.ts";
import { fixAllNotReady, fixContentFindings, groupFindings } from "./ai/fix-findings.ts";
import { outdatedTitle, replaceable, replaceOutdated } from "./outdated-fix.ts";
import type { StepContext } from "./ai/step-context.ts";
import { applyUndo, diffFix, undoBlocked } from "./fix-changes.ts";
import { linkSourcesNotReady, runLinkSources } from "./ai/link-sources.ts";
import { runFeedbackAgent, type FeedbackOutcome } from "./ai/feedback-agent.ts";
import { type ReviewService, worstSeverity } from "./review.service.ts";
import { markChecked, stampChanges } from "./step-changes.ts";

/** One row of My FRACs (GET /v1/fracs). `worst` is the most severe open review finding, if any. */
export interface FracSummary {
  id: string;
  cadre: string;
  state: string;
  step: number;
  imported: string | null;
  counts: { roles: number; activities: number; competencies: number };
  worst: "B" | "M" | "m" | null;
  updatedAt: string;
}

/** GET /v1/fracs/match: the owner's earlier FRAC for the same position, as the brief form shows it. */
export interface FracMatch {
  id: string;
  cadre: string;
  state: string;
  postings: string[];
  /** So the portal can warn when the roles read as syllabus subjects rather than areas of work. */
  roleTitles: string[];
  counts: { roles: number; activities: number };
  updatedAt: string;
}

/** Source label on activities copied from the FRAC module's Positions master. */
export const FROM_POSITIONS = "Positions master";

/** Exact position match: case and surrounding or repeated spaces are ignored, nothing else. */
export const samePosition = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** Brief fields (spec 5.1) that lock once research exists. */
/** Edits to these after an expert check make its findings out of date. */
const CONTENT_FIELDS = ["cadre", "state", "research", "postings", "roles", "competencies"] as const;

/**
 * A new FRAC at step 1 (brief only). cadreFull starts as the cadre and codePrefix as "C" until research
 * sets them. Without a size the research step chooses one (sizeBy "agent"); "standard" holds the place until
 * then. `id` and `now` are parameters so tests can fix them.
 */
export function newFrac(ownerId: string, brief: Omit<CreateFracInput, "seed">, id = randomUUID(), now = new Date()): Frac {
  const at = now.toISOString();
  return {
    id,
    createdAt: at,
    updatedAt: at,
    ownerId,
    step: 1,
    cadre: brief.cadre,
    cadreFull: brief.cadre,
    state: brief.state,
    size: brief.size ?? "standard",
    sizeBy: brief.size ? "team" : "agent",
    prompt: brief.prompt,
    codePrefix: "C",
    postings: [],
    research: null,
    roles: [],
    competencies: [],
    rolesDirty: false,
    review: null,
    log: [],
  };
}

/**
 * Applies validated team edits (spec 8, PATCH). The brief stays editable after research (review, Nov 2026):
 * a brief change stamps changedAt.brief, so research and the steps after it show as needing attention;
 * editing roles after competencies exist sets rolesDirty (5.3); the team may clear it. codePrefix is sanitised.
 * A content change after an expert check sets reviewStale, so the portal asks for a re-run before the download.
 * Changed steps are stamped in changedAt; `checked` (or clearing rolesDirty, for roles) marks a step checked.
 * Pure: the caller saves the result.
 */
export function applyEdits(frac: Frac, edits: PatchFracInput, now = new Date()): Frac {
  const { codePrefix, rolesDirty, checked, clearCopiedRoles, ...rest } = edits;
  const roles = clearCopiedRoles ? [] : edits.roles;
  delete rest.roles;
  const at = now.toISOString();
  let next: Frac = { ...frac, ...rest, updatedAt: at };
  if (clearCopiedRoles && frac.seededFrom) next.seededFrom = { ...frac.seededFrom, withRoles: false };
  if (codePrefix !== undefined) next.codePrefix = sanitizeCodePrefix(codePrefix);
  if (roles) {
    const changed = JSON.stringify(roles) !== JSON.stringify(frac.roles);
    next.roles = roles;
    if (changed && next.competencies.length) next.rolesDirty = true;
  } else if (rolesDirty === false) {
    next.rolesDirty = false;
  }
  if (frac.review && CONTENT_FIELDS.some((k) => edits[k] !== undefined && JSON.stringify(edits[k]) !== JSON.stringify(frac[k]))) {
    next.reviewStale = true;
  }
  next = stampChanges(frac, next, at);
  if (rolesDirty === false && !roles) next = markChecked(next, "roles", at);
  for (const step of checked ?? []) next = markChecked(next, step, at);
  // Checking the roles also confirms the mappings an activity edit asked about
  if (checked?.includes("roles")) next.rolesDirty = false;
  return next;
}

/**
 * Position matching: the postings and roles a new FRAC starts from. From an earlier FRAC they are copied
 * with every competency reference cleared (this FRAC derives its own); from the Positions master each role
 * keeps the activities the position has, with no posting values yet. Pure.
 */
export function seedContent(seed: { source: FracSeed; postings: Frac["postings"]; roles: FracRole[] }): Pick<Frac, "postings" | "roles" | "seededFrom"> {
  return {
    seededFrom: seed.source,
    postings: seed.postings.map((p) => ({ ...p })),
    roles: renumberRoles(seed.roles.map((r) => ({ ...r, activities: r.activities.map((a) => ({ ...a, comp: "" })) }))),
  };
}

/** Roles for a Positions-master seed: titles and activity texts only. */
function positionRoles(roles: Extract<FracSeedInput, { from: "positions" }>["roles"]): FracRole[] {
  return roles.map((r) => ({
    code: "",
    title: r.title,
    source: FROM_POSITIONS,
    activities: r.activities.map((text) => ({ code: "", text, postings: {}, source: FROM_POSITIONS, tier: "", comp: "" })),
  }));
}

/** The My FRACs row for a FRAC: counts and the worst finding, without the full content. */
export function summarise(f: Frac): FracSummary {
  return {
    id: f.id,
    cadre: f.cadre,
    state: f.state,
    step: f.step,
    imported: f.imported ?? null,
    counts: {
      roles: f.roles.length,
      activities: f.roles.reduce((n, r) => n + r.activities.length, 0),
      competencies: f.competencies.length,
    },
    worst: worstSeverity(f.review),
    updatedAt: f.updatedAt,
  };
}

/** The AI steps started through POST /v1/fracs/:id/steps/:step; the expert check has its own route. */
export type GenerationStep = "research" | "roles" | "competencies" | "ladders";

interface StepSpec {
  number: number;
  label: string;
  msg: string;
  run: (ctx: StepContext) => Promise<Partial<Frac>>;
  /** Why the step cannot run yet, or null. */
  notReady: (f: Frac) => string | null;
}

/**
 * Step number (spec 5), job message, the step function and what must exist before it runs.
 * An imported FRAC (opened from a review) has roles but no research, so roles accepts `imported` too.
 */
const STEPS: Record<GenerationStep, StepSpec> = {
  research: { number: 2, label: "Job research", msg: JOB_MESSAGES.research, run: runResearch, notReady: () => null },
  roles: {
    number: 3, label: "Roles & activities", msg: JOB_MESSAGES.roles, run: runRoles,
    notReady: (f) => (f.research || f.imported ? null : "Run job research before building roles"),
  },
  competencies: {
    number: 4, label: "Competencies", msg: JOB_MESSAGES.competencies, run: runCompetencies,
    notReady: (f) => (f.research || f.imported ? null : "Run job research before deriving competencies"),
  },
  ladders: {
    number: 5, label: "Level ladders", msg: JOB_MESSAGES.ladders(0), run: runLadders,
    notReady: (f) => (f.competencies.length ? null : "Derive competencies before writing ladders"),
  },
};

/**
 * What the clicked step still does after the feedback agent (19 Nov 2026):
 * - the agent changed nothing (or there was no feedback): the step runs as before, with the team's text as given;
 * - the agent replaced this step's own section (competencies on Competencies, roles on Roles): the step does not run
 *   again, so it cannot undo the team's choice; feedback left over is reported for another Revise;
 * - the agent changed other sections and nothing is left: done, the step does not run;
 * - otherwise the step runs with only the feedback left over.
 */
export function stepAfterFeedback(step: GenerationStep, feedback: string | undefined, guidance: string | undefined, outcome?: FeedbackOutcome):
  { run: boolean; feedback?: string; guidance?: string; notApplied: { point: string; reason: string }[] } {
  if (!outcome || (!outcome.changed.competencies && !outcome.changed.roles)) return { run: true, feedback, guidance, notApplied: [] };
  const own = (step === "competencies" && outcome.changed.competencies) || (step === "roles" && outcome.changed.roles);
  const rest = outcome.remaining;
  if (own) {
    return { run: false, notApplied: rest ? [{ point: rest, reason: "Not applied in this run: run Revise again on this tab with this feedback." }] : [] };
  }
  if (!rest) return { run: false, notApplied: [] };
  return feedback ? { run: true, feedback: rest, notApplied: [] } : { run: true, guidance: rest, notApplied: [] };
}

/** Rule groups the quick checks run while a FRAC is built. Add a CheckKey (ladder, context, coverage) to run more. */
const QUICK_CHECKS: readonly CheckKey[] = ["bloom", "structure"];
const SEVERITY_ORDER = { B: 0, M: 1, m: 2 } as const;

/**
 * The quick checks for a FRAC from the expert check's rule-based findings: only QUICK_CHECKS, each on the tab its
 * codes point at (Bloom's verbs on Level ladders), and only for parts that exist yet, so a FRAC still at roles
 * is not told its competencies are missing. Worst first.
 */
export function quickChecks(frac: Frac, findings: Finding[]): QuickCheck[] {
  const codes = (list: string[]) => new Set(list.map(normalizeCode));
  const roleCodes = codes(frac.roles.flatMap((r) => [r.code, ...r.activities.map((a) => a.code)]));
  const compCodes = codes(frac.competencies.map((c) => c.code));
  const names = (set: Set<string>, f: Finding) => f.refs.some((ref) => set.has(normalizeCode(ref.split("@")[0])));
  const tabOf = (f: Finding): QuickCheckTab => {
    if (f.check === "bloom") return "ladders";
    if (names(roleCodes, f)) return "roles";
    if (names(compCodes, f)) return "competencies";
    return /\brole/i.test(f.title) ? "roles" : "competencies";
  };
  const built: Record<QuickCheckTab, boolean> = {
    roles: frac.roles.some((r) => r.activities.length),
    competencies: frac.competencies.length > 0,
    ladders: frac.competencies.some((c) => c.levels?.length),
  };
  return findings
    .filter((f) => QUICK_CHECKS.includes(f.check))
    .map((f) => ({ check: f.check, sev: f.sev, title: f.title, detail: f.detail, fix: f.fix, refs: f.refs, tab: tabOf(f) }))
    .filter((c) => built[c.tab])
    .sort((a, b) => SEVERITY_ORDER[a.sev] - SEVERITY_ORDER[b.sev]);
}

/**
 * Creator tab (spec 5) and My FRACs. Every read goes through `get`, which scopes to the owner and answers
 * 404 for someone else's FRAC, so no other method checks ownership itself.
 */
export class FracService {
  constructor(
    private readonly repos: Repositories,
    private readonly runner: JobRunner,
    private readonly reviews: ReviewService,
    private readonly methodParagraph: () => string,
    private readonly provider: TextProvider,
  ) {}

  /**
   * Runs one generation step as a job (spec 5.2–5.5). The step reads the FRAC as it was when the job
   * started; its result is merged into the latest saved FRAC, so edits made meanwhile are kept. Then
   * the step, its feedback and its guidance are logged and a version is snapshotted, so a bad revise can be undone.
   * Guidance (instructions typed before the run) is added to every AI call of the step but never changes its path.
   * Throws 409 STEP_NOT_READY (before any job starts) when an earlier step is missing, and 409 JOB_RUNNING when
   * a step or check is already running on this FRAC (JobRunner.startExclusive). Returns the queued job;
   * step errors (AI_OUTPUT_INVALID, AI_* from the provider) end up on the job, not here.
   */
  async startStep(ownerId: string, id: string, step: GenerationStep, body: StepInput) {
    const frac = await this.get(ownerId, id);
    const spec = STEPS[step];
    const reason = spec.notReady(frac);
    if (reason) throw conflict("STEP_NOT_READY", reason);

    return this.runner.startExclusive({ ownerId, kind: step, targetId: id, msg: spec.msg }, async (progress, recordUsage) => {
      // Re-reads before each write so team edits saved during the job are kept (ladders save per batch)
      const save = async (update: (latest: Frac) => Partial<Frac>) => {
        const latest = await this.get(ownerId, id);
        const at = new Date().toISOString();
        const next = stampChanges(latest, { ...latest, ...update(latest), updatedAt: at }, at);
        await this.repos.fracs.update(next);
        return next;
      };
      const { feedback, guidance } = body;
      const teamText = !!(feedback?.trim() || guidance?.trim());
      // Research reads the team's uploaded documents (brief text, a standard source list); competencies read the brief
      // text too; roles check for a job description, which means roles copied from a matched position are rebuilt.
      // With feedback, the feedback agent reads every document first, whatever the step
      const allDocuments = teamText || step !== "ladders" ? await this.repos.documents.listForFrac(id) : [];
      const documents = step === "ladders" ? [] : allDocuments;
      const ctx: StepContext = { frac, feedback, guidance, codes: body.codes, documents, provider: this.provider, progress, recordUsage, save };

      // 1. Feedback first (19 Nov 2026): with feedback or instructions, the agent carries it out on the competencies, roles
      //    and mappings, taking rows from the uploaded documents. Without either, the step runs its normal flow.
      const agent = teamText ? await runFeedbackAgent(ctx, step, allDocuments) : null;
      const plan = stepAfterFeedback(step, feedback, guidance, agent?.outcome);

      // 2. The clicked step, with the feedback the agent left for it (all of it when the agent changed nothing)
      const patch = plan.run ? await spec.run({ ...ctx, frac: agent?.frac ?? frac, feedback: plan.feedback, guidance: plan.guidance }) : {};
      const outcome = agent?.outcome ? { ...agent.outcome, notApplied: [...agent.outcome.notApplied, ...plan.notApplied] } : undefined;
      const at = new Date().toISOString();
      const done = await save((latest) => ({
        ...patch,
        step: plan.run ? Math.max(latest.step, spec.number) : latest.step,
        ...(outcome ? { lastFeedback: { at, step, summary: outcome.summary, applied: outcome.applied, notApplied: outcome.notApplied, notes: outcome.notes, stepRan: plan.run } } : {}),
        log: [...latest.log, {
          at, step: spec.number, feedback: feedback ?? "", ...(guidance ? { guidance } : {}),
          ...(outcome?.applied.length ? { applied: outcome.applied } : {}),
        }],
      }));
      await this.repos.fracs.snapshot(done, feedback ? `${spec.label} (revised)` : guidance ? `${spec.label} (with instructions)` : spec.label);
    });
  }

  /**
   * Step 1: saves a new FRAC from the brief. With a `seed` (position matching) it starts with that
   * position's postings and roles; an earlier FRAC is read through `get`, so only the owner's own can seed.
   */
  async create(ownerId: string, brief: CreateFracInput): Promise<Frac> {
    const { seed, ...rest } = brief;
    const frac = newFrac(ownerId, rest);
    if (seed?.from === "frac") {
      const source = await this.get(ownerId, seed.fracId);
      const roles = seed.withRoles ? source.roles : [];
      Object.assign(frac, seedContent({ source: { from: "frac", ref: source.id, name: `${source.cadre} · ${source.state}`, withRoles: seed.withRoles },
        postings: source.postings, roles }));
    } else if (seed?.from === "positions") {
      Object.assign(frac, seedContent({ source: { from: "positions", ref: seed.code, name: seed.name, withRoles: true }, postings: [], roles: positionRoles(seed.roles) }));
    }
    await this.repos.fracs.insert(frac);
    return frac;
  }

  /**
   * Position matching (GET /v1/fracs/match): the owner's most recent FRAC with the exact same position name
   * that has roles to reuse, same state first. Only the owner's FRACs: FRACs carry no organisation yet.
   */
  async match(ownerId: string, query: MatchQuery): Promise<FracMatch | null> {
    const hits = (await this.repos.fracs.findByCadre(ownerId, query.cadre))
      .filter((f) => samePosition(f.cadre, query.cadre) && f.roles.some((r) => r.activities.length));
    const best = hits.find((f) => query.state && f.state === query.state) ?? hits[0];
    if (!best) return null;
    return {
      id: best.id,
      cadre: best.cadre,
      state: best.state,
      postings: best.postings.map((p) => p.label),
      roleTitles: best.roles.map((r) => r.title),
      counts: { roles: best.roles.length, activities: best.roles.reduce((n, r) => n + r.activities.length, 0) },
      updatedAt: best.updatedAt,
    };
  }

  /**
   * Deletes the owner's FRAC (security review, 16 Nov 2026): its versions and documents go with it; its reviews stay,
   * with the link to the FRAC cleared. Refused with 409 JOB_RUNNING while a step or check is running on it.
   */
  async remove(ownerId: string, id: string): Promise<void> {
    const frac = await this.get(ownerId, id);
    const active = await this.repos.jobs.activeFor(id);
    if (active) throw conflict("JOB_RUNNING", "A step is running on this FRAC. Wait for it to finish, then delete it.");
    // The jobs stay for the cost report; without the name their spend could not be told apart
    await this.repos.jobs.labelTarget(id, `${frac.cadre} · ${frac.state}`);
    await this.repos.documents.deleteForFrac(id);
    await this.repos.reviews.detachFrac(id);
    await this.repos.fracs.delete(id);
  }

  /** The FRAC if this owner has it; 404 NOT_FOUND otherwise, so other owners' ids are not revealed. */
  async get(ownerId: string, id: string): Promise<Frac> {
    const frac = await this.repos.fracs.get(id);
    if (!frac || frac.ownerId !== ownerId) throw notFound("FRAC");
    return frac;
  }

  /** Quick checks (Bloom's verbs, FRAC structure) on the FRAC as saved now: rule-based, no AI, nothing stored. */
  async ruleChecks(ownerId: string, id: string): Promise<QuickCheck[]> {
    const frac = await this.get(ownerId, id);
    return quickChecks(frac, this.reviews.ruleFindings(fracToModel(frac), frac.cadre));
  }

  /** The id of the step or check running on this FRAC, if any, so a reloaded page can follow it. */
  async activeJobId(ownerId: string, id: string): Promise<string | null> {
    await this.get(ownerId, id);
    return (await this.repos.jobs.activeFor(id))?.id ?? null;
  }

  async list(ownerId: string): Promise<FracSummary[]> {
    return (await this.repos.fracs.listByOwner(ownerId)).map(summarise);
  }

  /** Saves team edits (autosave). Not versioned; versions are taken by steps, the check and restore. */
  async patch(ownerId: string, id: string, edits: PatchFracInput): Promise<Frac> {
    const next = applyEdits(await this.get(ownerId, id), edits);
    await this.repos.fracs.update(next);
    return next;
  }

  /**
   * "Link sources" (C4, 25 Nov 2026): links existing activities to the research source or uploaded job description
   * each comes from. A version is saved first; links are set and empty source tiers filled, nothing else. 409 STEP_NOT_READY with no activities or nothing
   * to cite; 409 JOB_RUNNING while another job runs.
   */
  async startLinkSources(ownerId: string, id: string) {
    const frac = await this.get(ownerId, id);
    const documents = await this.repos.documents.listForFrac(id);
    const reason = linkSourcesNotReady(frac, documents);
    if (reason) throw conflict("STEP_NOT_READY", reason);
    return this.runner.startExclusive({ ownerId, kind: "link-sources", targetId: id, msg: JOB_MESSAGES.linkSources(0) }, async (progress, recordUsage) => {
      const save = async (update: (latest: Frac) => Partial<Frac>) => {
        const latest = await this.get(ownerId, id);
        const at = new Date().toISOString();
        const next = { ...latest, ...update(latest), updatedAt: at };
        await this.repos.fracs.update(next);
        return next;
      };
      await this.repos.fracs.snapshot(frac, "Before linking sources");
      await runLinkSources({ frac, provider: this.provider, progress, recordUsage, save }, documents);
      await this.repos.fracs.snapshot(await this.get(ownerId, id), "Sources linked");
    });
  }

  /**
   * "Check roles against the job description" on the Roles tab: the agent checks the roles and activities against the job description
   * and the research (ai/roles-verify.ts). Saves frac.rolesCheck and a snapshot; roles and changedAt are left alone.
   * Throws 409 STEP_NOT_READY before any job starts when there are no activities, or neither research nor a JD.
   */
  async startRolesVerify(ownerId: string, id: string) {
    const frac = await this.get(ownerId, id);
    const documents = await this.repos.documents.listForFrac(id);
    const reason = rolesVerifyNotReady(frac, documents);
    if (reason) throw conflict("STEP_NOT_READY", reason);

    return this.runner.startExclusive({ ownerId, kind: "verify-roles", targetId: id, msg: JOB_MESSAGES.verifyRoles }, async (_progress, recordUsage) => {
      const rolesCheck = await verifyRoles(frac, documents, this.provider, recordUsage);
      // Re-read so edits saved while the check ran are kept
      const latest = await this.get(ownerId, id);
      const checked: Frac = { ...latest, rolesCheck, updatedAt: new Date().toISOString() };
      await this.repos.fracs.update(checked);
      await this.repos.fracs.snapshot(checked, "Roles verified");
    });
  }

  /**
   * Fixes expert-check findings with the agent (Nov 2026), as one job: every open finding ("Fix all findings"), or
   * only those whose titles are given (a finding's "Fix with the agent"). One agent call for the content findings
   * (coverage, structure, state fit, outdated names), then the ladders step for the competencies ladder findings and
   * outdated names point at, plus any the agent added. Snapshots "Before …" first so History can undo it; ends with
   * the check out of date and a `lastFix` summary (what it acted on, what the agent skipped). `guidance` (the team's
   * instructions) goes to the fix and ladder calls only; the expert check that follows never sees it.
   * Throws 409 STEP_NOT_READY with no open findings (among `titles`).
   */
  async startFixAll(ownerId: string, id: string, titles?: string[], guidance?: string) {
    const frac = await this.get(ownerId, id);
    const reason = fixAllNotReady(frac, titles);
    if (reason) throw conflict("STEP_NOT_READY", reason);
    const label = titles?.length === 1 ? `Fix: ${titles[0]}`.slice(0, 200) : "Fix all findings";

    return this.runner.startExclusive({ ownerId, kind: "fix-all", targetId: id, msg: JOB_MESSAGES.fixAll }, async (progress, recordUsage) => {
      // Re-reads before each write so team edits saved during the job are kept, as in startStep
      const save = async (update: (latest: Frac) => Partial<Frac>) => {
        const latest = await this.get(ownerId, id);
        const at = new Date().toISOString();
        const next = stampChanges(latest, { ...latest, ...update(latest), updatedAt: at }, at);
        await this.repos.fracs.update(next);
        return next;
      };
      await this.repos.fracs.snapshot(frac, `Before ${label}`);
      const groups = groupFindings(frac, frac.review?.findings ?? [], titles);
      const total = new Set([...groups.ladders, ...groups.content]).size;

      // 1. Content findings: one agent call, edits applied by code to codes that exist
      const ctx: StepContext = { frac, guidance, provider: this.provider, progress, recordUsage, save };
      if (groups.content.length) await progress(JOB_MESSAGES.fixContent(groups.content.length), 0, 0);
      const content = await fixContentFindings(ctx, groups.content);

      // 2. Ladders for the competencies ladder findings and outdated names point at, plus the ones step 1 added
      const current = await this.get(ownerId, id);
      const named = (f: Finding) => current.competencies.filter((c) => f.refs.some((r) => normalizeCode(r) === normalizeCode(c.code))).map((c) => c.code);
      const codes = [...new Set([...groups.ladders.flatMap(named), ...content.newCodes])];
      if (codes.length) {
        const feedback = [
          // The detail names the exact sentence and level, and what to write instead (25 Nov 2026: without it the ladder
          // writer kept the same wording and the finding came back)
          ...groups.ladders.map((f) => `${named(f).join(", ")}: ${f.title}.${f.detail ? ` ${f.detail.slice(0, 600)}` : ""}${f.fix ? ` Fix: ${f.fix}` : ""}`),
          ...(content.newCodes.length ? [`${content.newCodes.join(", ")}: new competencies; write their ladders from the activities that use them.`] : []),
        ].join("\n").slice(0, 5000);
        await runLadders({ ...ctx, frac: current, codes, feedback });
      }

      const fixedFrac = await save((latest) => ({ reviewStale: !!latest.review }));
      await this.repos.fracs.snapshot(fixedFrac, label);
      // Row by row, what this fix changed, for the team to accept or undo (25 Nov 2026)
      const changes = diffFix(frac, fixedFrac);

      // 3. The expert check again, in the same job, so the team sees what is left without a second click. A finding
      //    counts as fixed when the new check no longer raises it.
      await progress(JOB_MESSAGES.check, 0, 0);
      const report = await this.runExpertCheck(ownerId, id, fixedFrac, recordUsage);
      const still = new Set(report.findings.map((f) => f.title));
      const handled = [...new Set([...groups.ladders, ...groups.content])];
      const done = await this.get(ownerId, id);
      await this.repos.fracs.update({
        ...done,
        lastFix: {
          at: new Date().toISOString(), total, fixed: handled.filter((f) => !still.has(f.title)).length, skipped: content.skipped,
          changes: { ...content.counts, ladders: codes.length },
        },
        lastChanges: { at: new Date().toISOString(), label, items: changes },
        updatedAt: new Date().toISOString(),
      });
    });
  }

  /**
   * Runs the expert check on `frac` and saves it: the report on the FRAC (out of date if the team saved edits while it
   * ran), a version "Expert check", and the review record. Shared by the check job and the end of Fix all.
   */
  private async runExpertCheck(ownerId: string, id: string, frac: Frac, recordUsage: RecordUsage): Promise<Report> {
    const model = fracToModel(frac);
    const report = await this.reviews.review(model, { cadre: frac.cadre, state: frac.state, notes: EXPERT_CHECK_NOTES }, recordUsage);
    // Re-read so edits saved while the check ran are kept
    const latest = await this.get(ownerId, id);
    // Still out of date if the team saved edits while the check ran
    const checked: Frac = { ...latest, review: report, reviewStale: latest.updatedAt !== frac.updatedAt, step: 6, updatedAt: new Date().toISOString() };
    await this.repos.fracs.update(checked);
    await this.repos.fracs.snapshot(checked, "Expert check");
    await this.reviews.recordExpertCheck(ownerId, checked, model, report);
    return report;
  }

  /**
   * Step 6 expert check: the Reviewer engine on fracToModel (spec 5.6), with the fixed EXPERT_CHECK_NOTES.
   * Saves the report on the FRAC, snapshots it, and stores it as a review of kind "expert-check" (gap 10).
   * Throws 400 NO_COMPETENCIES before any job starts. The check reviews the FRAC as it was when it started.
   */
  async startCheck(ownerId: string, id: string) {
    const frac = await this.get(ownerId, id);
    if (!frac.competencies.length) {
      throw badRequest("NO_COMPETENCIES", "Derive competencies before running the expert check");
    }

    return this.runner.startExclusive({ ownerId, kind: "check", targetId: id, msg: JOB_MESSAGES.check }, async (_progress, recordUsage) => {
      await this.runExpertCheck(ownerId, id, frac, recordUsage);
    });
  }

  /** Saved snapshots of a FRAC, after the owner check. */
  async versions(ownerId: string, id: string): Promise<FracVersion[]> {
    await this.get(ownerId, id);
    return this.repos.fracs.versions(id);
  }

  /**
   * "Replace with …" on an expert-check finding "Outdated reference: X": swaps the outdated name for the current one
   * in activities and competency names, descriptions and ladders (outdated-fix.ts), after snapshotting, and marks the
   * check out of date. No AI. 404 when no pattern has that title; 400 NOT_REPLACEABLE when the finding needs content
   * added (e.g. the Labour Care Guide alongside the partograph). Returns the FRAC and how many places changed.
   */
  async replaceOutdated(ownerId: string, id: string, title: string): Promise<{ frac: Frac; replaced: number }> {
    const frac = await this.get(ownerId, id);
    const pattern = this.reviews.outdatedPatterns().find((p) => outdatedTitle(p) === title);
    if (!pattern) throw notFound("Outdated reference");
    if (!replaceable(pattern)) throw badRequest("NOT_REPLACEABLE", "This finding needs content added, not a name replaced. Fix it by hand.");
    const { frac: replacedFrac, replaced } = replaceOutdated(frac, pattern);
    if (!replaced) return { frac, replaced };
    await this.repos.fracs.snapshot(frac, `Before replacing ${pattern.found}`);
    const at = new Date().toISOString();
    const next = stampChanges(frac, { ...replacedFrac, reviewStale: frac.review ? true : frac.reviewStale, updatedAt: at }, at);
    await this.repos.fracs.update(next);
    return { frac: next, replaced };
  }

  /**
   * Undoes one row Fix all changed (25 Nov 2026): back to how it was before the fix, after a snapshot so the undo can
   * itself be undone from History. 409 CHANGE_EDITED when the team edited the row since; 409 CHANGE_DECIDED when it
   * was already accepted or undone; 409 JOB_RUNNING while a step runs.
   */
  async undoChange(ownerId: string, id: string, changeId: string): Promise<Frac> {
    const frac = await this.get(ownerId, id);
    const active = await this.repos.jobs.activeFor(id);
    if (active) throw conflict("JOB_RUNNING", "A step is running on this FRAC. Wait for it to finish, then undo.");
    const change = frac.lastChanges?.items.find((c) => c.id === changeId);
    if (!change) throw notFound("Change");
    if (change.status !== "open") throw conflict("CHANGE_DECIDED", `This change was already ${change.status}.`);
    const blocked = undoBlocked(frac, change);
    if (blocked) throw conflict("CHANGE_EDITED", blocked);
    await this.repos.fracs.snapshot(frac, `Before undoing: ${change.kind} ${change.code}`);
    const at = new Date().toISOString();
    // Undoing an added competency takes its ladder with it, so that row is settled too
    const settled = (c: FracChange) => c.id === changeId || (change.kind === "competency" && change.change === "added" && c.kind === "ladder" && c.code === change.code);
    const items = frac.lastChanges!.items.map((c): FracChange => (settled(c) && c.status === "open" ? { ...c, status: "undone" } : c));
    const next = stampChanges(frac, {
      ...frac, ...applyUndo(frac, change),
      lastChanges: { ...frac.lastChanges!, items },
      reviewStale: frac.review ? true : frac.reviewStale,
      updatedAt: at,
    }, at);
    await this.repos.fracs.update(next);
    return next;
  }

  /** Marks Fix all's changes as reviewed: the open ones in `ids`, or all of them. Content stays as it is. */
  async acceptChanges(ownerId: string, id: string, ids?: string[]): Promise<Frac> {
    const frac = await this.get(ownerId, id);
    if (!frac.lastChanges) return frac;
    const wanted = ids?.length ? new Set(ids) : null;
    const items = frac.lastChanges.items.map((c): FracChange => (c.status === "open" && (!wanted || wanted.has(c.id)) ? { ...c, status: "accepted" } : c));
    const next = { ...frac, lastChanges: { ...frac.lastChanges, items }, updatedAt: new Date().toISOString() };
    await this.repos.fracs.update(next);
    return next;
  }

  /** Rolls back to a snapshot, after snapshotting the current state so the restore is undoable. */
  async restore(ownerId: string, id: string, versionId: number): Promise<Frac> {
    const current = await this.get(ownerId, id);
    const old = await this.repos.fracs.version(id, versionId);
    if (!old) throw notFound("Version");
    await this.repos.fracs.snapshot(current, "Before restore");
    const restored: Frac = { ...old, id, ownerId, updatedAt: new Date().toISOString() };
    await this.repos.fracs.update(restored);
    return restored;
  }

  /** The FRAC as an Excel workbook (spec 7), with the method paragraph from config (METHOD_PARAGRAPH_PATH). */
  async exportWorkbook(ownerId: string, id: string): Promise<{ buffer: Buffer; filename: string }> {
    const frac = await this.get(ownerId, id);
    return { buffer: await buildFracWorkbook(frac, this.methodParagraph()), filename: fracWorkbookFilename(frac) };
  }
}
