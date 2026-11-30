// FRAC shapes from the FRAC Studio spec, section 4.1. A FRAC is the Creator's working document: the
// brief, research, roles with activities, and laddered competencies. Stored whole as JSONB (fracs.doc),
// returned as-is by /v1/fracs, and written to Excel by services/excel. Types only, no logic.
import type { Finding, Report } from "./report.model.ts";

/** How strong the evidence behind an activity is; "Inferred – verify" asks the team to check it. */
export type SourceTier = "JD" | "Programme guideline" | "Facility standard" | "Inferred – verify";
export type CompetencyType = "Domain" | "Functional" | "Behavioural";
/** Brief size; the role/activity/competency counts per size are in config/frac-sizes.json. */
export type FracSize = "compact" | "standard" | "full";

/** One proficiency level (L1–L5) of a competency ladder. */
export interface Level {
  label: string;
  /** 2–4 indicators; each after the first starts on a new line with "-" */
  desc: string;
}

// ---- 4.1 FRAC (Creator object) ----

/** A posting (work setting) column of the Role–Activity sheet; `key` is the column id in FracActivity.postings. */
export interface Posting {
  key: string;
  label: string;
}

export interface FracSource {
  title: string;
  issuer: string;
  year: string;
  use: string;
  tier: string;
  /** Link to the document. Filled from the pages the research step's web search actually retrieved, or typed by the team; never written by the model. */
  url?: string;
}

/** The parts of research that can come from the team's documents or from the agent (research.step.ts). */
export type ResearchField = "cadreFull" | "summary" | "postings" | "authorised" | "notAuthorised" | "stateContext" | "sources";

export interface FracResearch {
  summary: string;
  sourceNotes: string;
  sources: FracSource[];
  authorised: string;
  notAuthorised: string;
  stateContext: string;
  assumptions: string;
  /** Where each part came from when the team attached documents: read from them, or researched by the agent. */
  origin?: { documents: ResearchField[]; agent: ResearchField[] };
}

/**
 * Where an activity comes from (C4, 25 Nov 2026): a copy of a research source's title and link, or the name of the
 * team's uploaded document, so the clinical reviewer can open it. Absent when the activity is inferred or older.
 */
export interface FracActivityLink {
  kind: "source" | "document";
  title: string;
  url?: string;
}

export interface FracActivity {
  code: string;
  text: string;
  postings: Record<string, string>;
  source: string;
  tier: string;
  /** The source this activity was linked to (services/ai/source-refs.ts). */
  link?: FracActivityLink;
  /** "ANM3@L3"; imported FRACs can hold several refs, e.g. "C1@L3, C2" */
  comp: string;
}

export interface FracRole {
  code: string;
  title: string;
  source: string;
  activities: FracActivity[];
}

export interface FracCompetency {
  code: string;
  label: string;
  description: string;
  type: string;
  area: string;
  kcm: string;
  levels: Level[] | null;
}

/** A Creator step whose content can go out of date when an earlier step changes (see services/step-changes.ts). */
export type FracStep = "brief" | "research" | "roles" | "competencies" | "ladders";

/** One step run: the revise feedback and the instructions the team gave, if any. */
export interface FracLogEntry {
  at: string;
  step: number;
  feedback: string;
  /** Instructions typed before the run (StepContext.guidance); absent on entries before Nov 2026 and when none. */
  guidance?: string;
  /** What the feedback agent changed from the feedback (services/ai/feedback-agent.ts); absent when nothing. */
  applied?: string[];
}

/** What the feedback agent did on the last run that had feedback or instructions (FracService.startStep). */
export interface FracFeedbackResult {
  at: string;
  step: "research" | "roles" | "competencies" | "ladders";
  summary: string;
  /** What changed, e.g. "5 competencies (ASHA1, …) from Competencies.xlsx". */
  applied: string[];
  /** Points the agent could not carry out, with the reason. */
  notApplied: { point: string; reason: string }[];
  /** Caveats about what was done, e.g. a document that does not fit the cadre. Missing on older runs. */
  notes?: string[];
  /** False when the feedback was carried out and the step itself did not need to run. */
  stepRan: boolean;
}

/**
 * The FRAC document. `step` is the furthest Creator step reached. `rolesDirty` is set by the server when
 * roles are edited after competencies exist, so the activity→competency mappings need a look. `review` is the last expert check;
 * `reviewStale` is set by the server when the content changes after it (a fix, a revise or a hand edit) and cleared by the next check.
 */
export interface Frac {
  id: string;
  createdAt: string;
  updatedAt: string;
  ownerId: string;
  step: number;
  cadre: string;
  cadreFull: string;
  state: string;
  size: FracSize;
  /** Who set `size`: "agent" means the research step chooses it (the brief no longer asks); "team" was picked on the old brief form. Missing on older FRACs means "team". */
  sizeBy?: "agent" | "team";
  /** The agent's one-line reason for the size it chose. */
  sizeReason?: string;
  prompt: string;
  imported?: string;
  /** The earlier FRAC or Positions entry whose postings and roles this FRAC started from (position matching). */
  seededFrom?: FracSeed;
  /**
   * Standard sheets the team uploaded, by kind, with the file name. While set, that step uses the sheet instead of the AI.
   * A FRAC dictionary sets roles, competencies (and sources) to its file name, plus `dictionary`, which keeps its
   * activity mappings when the Competencies step maps (only unmapped activities go to the AI).
   */
  uploads?: Partial<Record<SheetKind | "dictionary", string>>;
  codePrefix: string;
  postings: Posting[];
  research: FracResearch | null;
  roles: FracRole[];
  competencies: FracCompetency[];
  rolesDirty: boolean;
  review: Report | null;
  reviewStale?: boolean;
  /** The agent's last "Check roles against the job description" on the Roles tab; out of date when changedAt.roles is later than its `at`. */
  rolesCheck?: FracRolesCheck;
  /** The last "Fix all findings" run on the expert check: how many findings it handled and what the agent skipped. */
  lastFix?: FracLastFix;
  /** The rows the last Fix all changed, each to accept or undo. */
  lastChanges?: FracChangeSet;
  /** The last run with feedback or instructions: what the feedback agent changed and what it could not. */
  lastFeedback?: FracFeedbackResult;
  /**
   * When each step's content last changed (an edit, an AI run, a sheet upload) or the team marked it checked.
   * A step with output is out of date when an earlier step changed after it. Missing on older FRACs.
   */
  changedAt?: Partial<Record<FracStep, string>>;
  log: FracLogEntry[];
}

/** One problem the agent found in the roles and activities (services/ai/roles-verify.ts). */
export interface FracRoleFinding {
  kind: "missing" | "outside-scope" | "posting" | "duplicate" | "unclear";
  /** Role code, e.g. "R3"; "" for a duty that belongs to no role yet. */
  role: string;
  /** Activity code, e.g. "A12", or "". */
  activity: string;
  note: string;
  suggestion: string;
}

/** The agent's last check of the roles against the documents and research. Changes nothing on the FRAC. */
export interface FracRolesCheck {
  at: string;
  summary: string;
  findings: FracRoleFinding[];
}

/**
 * One row Fix all changed (services/fix-changes.ts, 25 Nov 2026): an activity's text or mapping, a competency's
 * fields, or a competency's ladder. `before` / `after` hold only that row's fields (null on the side where the row
 * did not exist). The team accepts it (reviewed) or undoes it (the row goes back to `before`).
 */
export interface FracChange {
  /** "<kind>:<code>", e.g. "activity:A12". */
  id: string;
  kind: "activity" | "competency" | "ladder";
  code: string;
  change: "added" | "changed" | "removed";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  status: "open" | "accepted" | "undone";
}

/** What the last Fix all (or Fix on one finding) changed, row by row. Replaced by the next one. */
export interface FracChangeSet {
  at: string;
  /** The job's label, e.g. "Fix all findings" or "Fix: Outdated reference: TT". */
  label: string;
  items: FracChange[];
}

/** What the last "Fix all findings" did (FracService.startFixAll). `fixed` counts findings it acted on. */
export interface FracLastFix {
  at: string;
  /** Open findings when it started. */
  total: number;
  /** Findings it acted on: names replaced, ladders rewritten, content edited. The next expert check confirms them. */
  fixed: number;
  /** Findings the agent could not fix without inventing facts, with the reason, for a hand fix. */
  skipped: { finding: string; reason: string }[];
  /** What the fix changed: activities rewritten, competencies changed and added, ladders rewritten. Missing on older runs. */
  changes?: { activities: number; competencies: number; added: number; ladders: number };
}

/** The Creator tab a quick check belongs on. */
export type QuickCheckTab = "roles" | "competencies" | "ladders";

/** A rule-based finding shown on a Creator tab while the FRAC is built (GET /v1/fracs/:id/rule-checks). No AI. */
export type QuickCheck = Pick<Finding, "check" | "sev" | "title" | "detail" | "fix" | "refs"> & { tab: QuickCheckTab };

/** Standard sheets a team can upload in place of an AI step (see services/documents). */
export type SheetKind = "roles" | "competencies" | "sources";

/** Where a matched position came from: the owner's earlier FRAC, or the FRAC module's Positions master. */
export interface FracSeed {
  from: "frac" | "positions";
  /** The FRAC id, or the position code. */
  ref: string;
  /** What the portal shows, e.g. "ANM · Bihar". */
  name: string;
  /**
   * True while the roles are still the copied set. Cleared when the roles step rebuilds them (a job description is
   * attached) or the team clears them. Missing on older FRACs: their copied roles count as still in place.
   */
  withRoles?: boolean;
}

/** A saved snapshot's metadata (the document itself stays in frac_versions.doc). */
export interface FracVersion {
  id: number;
  fracId: string;
  step: number;
  reason: string;
  createdAt: string;
}
