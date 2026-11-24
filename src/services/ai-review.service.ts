import { createHash } from "node:crypto";
import { REVIEW } from "../config/constants.ts";
import type { TextProvider } from "../providers/text/types.ts";
import { askModel } from "./ai/ask-model.ts";
import { reviewChecklistPrompt, reviewStatePrompt, STATE_CATEGORIES, type ChecklistCompetency } from "./ai/prompts.ts";
import { reviewChecklistOutput, reviewStateOutput } from "./ai/schemas.ts";
import { runInBatches } from "./ai/batching.ts";
import type { ReviewAnswerCacheRepository } from "../repositories/review-answer-cache.repository.ts";
import type { RecordUsage } from "./queue/job-runner.ts";
import { competencyTexts, levelName, type CheckResult } from "./review-engine/checks.ts";
import { serializeModel } from "./review-engine/convert.ts";
import { hasLadder, regex, type ReviewRules } from "./review-engine/rules.ts";
import type { AiChecklistStats, Finding } from "../models/report.model.ts";
import type { ReviewModel } from "../models/review.model.ts";

// The AI half of the review (rules r3 §6). Vidya answers fixed questions only: Q1 scope and Q2
// accuracy per competency, Q3 state fit once. Every flag must quote the file; code checks the quote,
// drops what the rule-based checks already cover, and merges the rest into at most three findings
// with fixed titles. The model never writes titles, severities, fixes, the verdict or the summary.
// "Vidya" is a persona inside the prompts (services/ai/prompts.ts), not a separate service.
//
// Flow: ReviewService.review calls ChecklistReviewer.review after computeChecks and before buildReport.
// Calls go through the TextProvider on the complex tier (the AI_PROVIDER profile, or the mock).
// Batch size, parallel calls, max state items and minimum quote words come from REVIEW in
// config/constants.ts (config/service.json REVIEW_BATCH_SIZE, REVIEW_BATCH_PARALLEL,
// REVIEW_MAX_STATE_ITEMS, REVIEW_MIN_QUOTE_WORDS).

export interface AgentReviewInput {
  model: ReviewModel;
  /** Cadre as shown in titles. */
  cadre: string;
  state?: string;
  /** The rule-based results: scope hits are passed to the model and used to drop duplicates. */
  checks: CheckResult;
  rules: ReviewRules;
  /** Adds each model call's spend to the job (spec 9). */
  recordUsage?: RecordUsage;
  /** Receives how many flags the AI raised and why the dropped ones were dropped (the AI response report). */
  onStats?: (stats: AiChecklistStats) => void;
  /** "Run a fresh review": ask the model about every competency, ignoring stored answers. */
  fresh?: boolean;
}

/** One checklist answer for a competency, as reviewChecklistOutput returns it. */
type ChecklistItem = { code: string; scope: { quote: string; act: string; basis: string }[]; accuracy: { quote: string; issue: string; correct: string }[] };
type StateAnswer = { category: string; item: string; refs: string[] }[];

const sha256 = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** The AI judgement of a review: at most three findings, all tagged `source: "agent"`. */
export interface AgentReviewer {
  review(input: AgentReviewInput): Promise<Finding[]>;
}

/**
 * Rules §6.3: makes a model quote and the file text comparable. Lowercase, strip quotes, dashes to spaces,
 * drop other punctuation, collapse whitespace.
 */
export function normaliseQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/["'“”‘’`]/g, "")
    .replace(/[-–—]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Rules §6.3 quote check. The level whose text contains the quote (0 = definition), or null when the quote
 * is shorter than REVIEW.minQuoteWords or is not in that competency's text. A null drops the flag, which is
 * what stops the model inventing problems the file does not contain.
 */
export function locateQuote(quote: string, model: ReviewModel, code: string): number | null {
  const q = normaliseQuote(quote);
  if (q.split(" ").length < REVIEW.minQuoteWords) return null;
  const comp = model.competencies.find((c) => c.code === code);
  if (!comp) return null;
  return competencyTexts(comp).find((t) => normaliseQuote(t.text).includes(q))?.level ?? null;
}

/** One verified AI flag, already formatted as a line of the merged finding's detail. */
interface Flag {
  code: string;
  level: number;
  line: string;
  correct?: string;
}

interface StateItem {
  category: string;
  item: string;
  refs: string[];
}

const byCodeThenLevel = (a: Flag, b: Flag) => a.code.localeCompare(b.code, undefined, { numeric: true }) || a.level - b.level;

/** Rules §6.2: no state, "national" or "India" means no state-fit call. */
const isNational = (state?: string) => !state || /national|^india$/i.test(state.trim());

/**
 * Calls the provider (the AI_PROVIDER profile, or the mock) on the fixed checklist. With `answers`, a
 * competency whose text, rule hits, cadre, state, provider and prompt wording are unchanged reuses its stored
 * answer instead of a new call (REVIEW_REUSE_ANSWERS), so an expert check after a fix pays only for what changed.
 */
export class ChecklistReviewer implements AgentReviewer {
  constructor(
    private readonly provider: TextProvider,
    private readonly answers?: ReviewAnswerCacheRepository,
  ) {}

  async review(input: AgentReviewInput): Promise<Finding[]> {
    const { model, cadre, state, checks, rules } = input;
    const laddered = model.competencies.filter(hasLadder);
    const scopeHitText = (codes: string[]) =>
      checks.scopeHits.filter((h) => codes.includes(h.code)).map((h) => `${h.code} ${levelName(h.level)}: ${h.rule} — "${h.quote}"`);

    // Q1 + Q2 per laddered competency (rules §6.1), REVIEW.checklistBatchSize per call and
    // REVIEW.checklistParallel calls at once. Each prompt lists that batch's code scope hits as "do NOT repeat".
    // Each competency's answer is stored under a key of everything it depends on; unchanged ones are reused.
    const reuse = !!this.answers && REVIEW.reuseAnswers && !input.fresh;
    const template = reviewChecklistPrompt(cadre, state ?? "", [], []);
    const prepared = laddered.map((c) => {
      const comp: ChecklistCompetency = {
        code: c.code,
        text: competencyTexts(c).map((t) => `${t.level === 0 ? "Definition" : levelName(t.level)}: ${t.text}`).join("\n"),
      };
      const hits = scopeHitText([c.code]);
      return { comp, hits, key: sha256(["competency", this.provider.name, template, comp.code, comp.text, hits]) };
    });
    const stored = reuse ? await (this.answers as ReviewAnswerCacheRepository).getMany(prepared.map((p) => p.key)) : new Map<string, unknown>();
    const todo = prepared.filter((p) => !stored.has(p.key));
    const asked = await runInBatches(
      todo,
      REVIEW.checklistBatchSize,
      REVIEW.checklistParallel,
      async (batch, started) => {
        const comps = batch.map((p) => p.comp);
        const out = await askModel(
          {
            provider: this.provider,
            task: "review-competencies",
            tier: "complex",
            prompt: reviewChecklistPrompt(cadre, state ?? "", comps, batch.flatMap((p) => p.hits)),
            input: { cadre, state, competencies: comps },
            onStarted: started,
          },
          reviewChecklistOutput,
          input.recordUsage,
        );
        // A competency the model returned nothing for has no flags; store that too, so it is not asked again
        return batch.map((p) => ({ key: p.key, item: out.items.find((i) => i.code === p.comp.code) ?? { code: p.comp.code, scope: [], accuracy: [] } }));
      },
      async () => undefined,
      // No warmFirst: the checklist's shared opening (~330 tokens without a state pack) is under the 512-token minimum
      // Claude caches, so holding the other batches back would only add delay (measured 23 Nov 2026)
    );
    if (this.answers && asked.length) await this.answers.putMany(asked.map((a) => ({ key: a.key, kind: "competency" as const, answer: a.item })));
    const answerOf = new Map<string, unknown>([...stored, ...asked.map((a) => [a.key, a.item] as const)]);
    const items = prepared.map((p) => answerOf.get(p.key) as ChecklistItem);

    // Verification in code (rules §6.3): the quote must be in that competency, and not already covered by a rule.
    // overlapsRule: the quote matches an OUTDATED pattern or a ladder rule marked `suppressesAiFlags` in config
    // (rules 2 and 3 of §4.3). Only rules that apply to this cadre count: a frontline-only rule never runs for
    // other cadres, so it must not drop their AI flags either. onlyIfAbsent / unlessNear are file-level
    // conditions and are not re-tested on a single quote: any pattern match is left to the rule-based check.
    // codeScope: a scope flag on a competency level a code scope rule already hit is a duplicate
    const frontline = checks.family !== null;
    const applies = (r: { frontlineOnly?: boolean }) => frontline || !r.frontlineOnly;
    const overlapsRule = (quote: string) =>
      rules.outdated.filter(applies).some((p) => regex(p.pattern, p.flags.replace("g", "")).test(quote)) ||
      rules.ladder.filter((r) => r.suppressesAiFlags && applies(r)).some((r) => regex(r.pattern, r.flags).test(quote));
    const codeScope = new Set(checks.scopeHits.map((h) => `${h.code}|${h.level}`));

    const scope: Flag[] = [];
    const accuracy: Flag[] = [];
    // Counted for the AI response report: what the model raised, and why each dropped flag was dropped
    const stats: AiChecklistStats = {
      competenciesAsked: laddered.length,
      reusedCompetencies: prepared.length - todo.length,
      scopeRaised: 0,
      accuracyRaised: 0,
      kept: 0,
      droppedQuoteNotFound: 0,
      droppedCoveredByRule: 0,
      droppedDuplicateScope: 0,
      stateRaised: 0,
      stateKept: 0,
    };
    for (const item of items) {
      for (const f of item.scope) {
        stats.scopeRaised++;
        const level = locateQuote(f.quote, model, item.code);
        if (level === null) stats.droppedQuoteNotFound++;
        else if (overlapsRule(f.quote)) stats.droppedCoveredByRule++;
        else if (codeScope.has(`${item.code}|${level}`)) stats.droppedDuplicateScope++;
        else {
          stats.kept++;
          scope.push({ code: item.code, level, line: `${item.code} ${levelName(level)}: "${f.quote.trim()}" — ${f.act}${f.basis ? `; ${f.basis}` : ""}` });
        }
      }
      for (const f of item.accuracy) {
        stats.accuracyRaised++;
        const level = locateQuote(f.quote, model, item.code);
        if (level === null) stats.droppedQuoteNotFound++;
        else if (overlapsRule(f.quote)) stats.droppedCoveredByRule++;
        else {
          stats.kept++;
          accuracy.push({ code: item.code, level, line: `${item.code} ${levelName(level)}: "${f.quote.trim()}" — ${f.issue}`, correct: f.correct });
        }
      }
    }

    // Q3 state fit (rules §6.2, §6.3 item 4), only for a named state: one call on the whole serialized FRAC.
    // Unknown categories are dropped, the first REVIEW.maxStateItems are kept, then sorted by category and text
    let stateItems: StateItem[] = [];
    if (!isNational(state)) {
      const serialized = serializeModel(model);
      const stateKey = sha256(["state", this.provider.name, reviewStatePrompt(cadre, state ?? "", ""), serialized]);
      const reusedState = reuse ? (await (this.answers as ReviewAnswerCacheRepository).getMany([stateKey])).get(stateKey) : undefined;
      let raw: StateAnswer;
      if (reusedState) {
        raw = reusedState as StateAnswer;
        stats.stateReused = true;
      } else {
        const out = await askModel(
          {
            provider: this.provider,
            task: "review-state",
            tier: "complex",
            prompt: reviewStatePrompt(cadre, state ?? "", serialized),
            input: { cadre, state, competencyCodes: model.competencies.map((c) => c.code) },
          },
          reviewStateOutput,
          input.recordUsage,
        );
        raw = out.items;
        await this.answers?.putMany([{ key: stateKey, kind: "state", answer: raw }]);
      }
      const out = { items: raw };
      stats.stateRaised = out.items.length;
      const order = (category: string) => STATE_CATEGORIES.indexOf(category as (typeof STATE_CATEGORIES)[number]);
      stateItems = out.items
        .filter((i) => order(i.category) >= 0 && i.item.trim())
        .slice(0, REVIEW.maxStateItems)
        .sort((a, b) => order(a.category) - order(b.category) || a.item.localeCompare(b.item));
      stats.stateKept = stateItems.length;
    }

    input.onStats?.(stats);
    return merge(scope, accuracy, stateItems, cadre, state ?? "");
  }
}

/**
 * Rules §6.4: at most three findings, fixed titles, items sorted by code then level, all `source: "agent"`.
 * "Other acts beyond {cadre} scope" (B) from Q1, "Clinical or programme facts to correct" (M) from Q2,
 * "Does not reflect {state}" (m) from Q3.
 */
function merge(scope: Flag[], accuracy: Flag[], stateItems: StateItem[], cadre: string, state: string): Finding[] {
  const out: Finding[] = [];
  const codes = (flags: Flag[]) => [...new Set(flags.map((f) => f.code))];
  if (scope.length) {
    const flags = [...scope].sort(byCodeThenLevel);
    out.push({
      check: "context",
      sev: "B",
      title: `Other acts beyond ${cadre} scope`,
      detail: flags.map((f) => f.line).join("\n"),
      refs: codes(flags),
      fix: `Rewrite as "Identifies…, gives the pre-referral care the ${cadre} is authorised for, and refers", or tag the act "verify" against the state ${cadre} job description.`,
      source: "agent",
    });
  }
  if (accuracy.length) {
    const flags = [...accuracy].sort(byCodeThenLevel);
    out.push({
      check: "context",
      sev: "M",
      title: "Clinical or programme facts to correct",
      detail: flags.map((f) => f.line).join("\n"),
      refs: codes(flags),
      fix:
        flags
          .filter((f) => f.correct)
          .map((f) => `${f.code} ${levelName(f.level)}: ${f.correct}`)
          .join("\n") || "Correct each fact against the current national guideline.",
      source: "agent",
    });
  }
  if (stateItems.length) {
    out.push({
      check: "context",
      sev: "m",
      title: `Does not reflect ${state}`,
      detail: stateItems.map((i) => `${i.category}: ${i.item}`).join("\n"),
      refs: [...new Set(stateItems.flatMap((i) => i.refs))],
      fix: `Add what is specific to ${state} to the research state context, then revise the affected competencies.`,
      source: "agent",
    });
  }
  return out;
}

/** Rule-based checks only, no model call. Used by tests that exercise the review engine on its own. */
export class ComputedOnlyReviewer implements AgentReviewer {
  async review(): Promise<Finding[]> {
    return [];
  }
}
