// The one seam between FRAC Studio's AI steps and a model. Steps build the prompt and validate the
// JSON; a provider only turns a request into JSON plus its spend. AI_PROVIDER picks a profile in
// config/ai-providers.json (Claude) or the sample-data mock in src/mocks. See src/providers/registry.ts.
import type { ZodType } from "zod/v4";

/**
 * Which step is calling (spec 5.2–5.5, 6.4). A provider may use it to shape its answer.
 * The review has two (rules r3 §6): the per-competency scope/accuracy checklist and the state-fit call.
 * "research-documents" reads the team's job descriptions before research, without web search, and says what they cover.
 * "mapping" maps activities to a team's uploaded competencies (no new competencies are written).
 */
export type AiTask = "research" | "research-documents" | "roles" | "activities" | "competencies" | "mapping" | "ladders" | "review-competencies" | "review-state" | "verify-roles" | "fix-findings" | "feedback" | "link-sources";

/**
 * Spec 9: complex tier for research, roles, competencies and review; default for activities and ladders.
 * Each provider profile (config/ai-providers.json) names a model and thinking level per tier.
 */
export type ModelTier = "complex" | "default";

/**
 * Prompt caching (23 Nov 2026): a batched step puts this marker after the part of its prompt that every batch of the
 * job shares (personas, brief, scope, METHOD). The Claude provider sends the text before it as a cached block, so
 * batches after the first read it at the cache price instead of the full input price. Providers that do not cache
 * remove it. Never shown to a model.
 */
export const CACHE_BREAK = "\n\n<<frac-studio:cache-break>>\n\n";

/** The prompt split at CACHE_BREAK: the shared part to cache, and the rest. No marker: nothing to cache. */
export function splitAtCacheBreak(prompt: string): { cached: string; rest: string } | null {
  const at = prompt.indexOf(CACHE_BREAK);
  if (at < 0) return null;
  return { cached: prompt.slice(0, at), rest: prompt.slice(at + CACHE_BREAK.length).split(CACHE_BREAK).join("\n\n") };
}

/** The prompt with any cache marker removed, for providers and logs that do not cache. */
export const withoutCacheBreak = (prompt: string): string => prompt.split(CACHE_BREAK).join("\n\n");

/** One model call, as a step hands it to the provider. */
export interface CompletionRequest {
  task: AiTask;
  tier: ModelTier;
  /** The full prompt text sent to a real model. */
  prompt: string;
  /** The structured facts the prompt was built from; the mock answers from these instead of the text. Real providers ignore it. */
  input: unknown;
  /** The step's output shape. A provider that can enforce it (Claude structured output) may; the step validates it either way. */
  schema?: ZodType;
  /**
   * Research only: most web searches for this call, overriding AI.researchSearchMaxUses. 0 turns search off
   * (the team uploaded a Sources sheet); a brief document lowers it (DOCUMENTS.searchesWithDocs).
   */
  searchMaxUses?: number;
  /**
   * Called once when the model's answer starts arriving. A cache entry can be read only after that, so a batched step
   * starts its other batches then (batching.ts warmFirst) instead of all at once, when every one would miss.
   */
  onStarted?: () => void;
  /**
   * Live progress inside one call (23 Nov 2026), for research's long single call: each web search with its query,
   * the pages it returned, and when the answer starts being written. Only changes the job's message; the call and
   * its result are the same with or without it.
   */
  onActivity?: (activity: ModelActivity) => void;
}

/** What a call is doing right now (CompletionRequest.onActivity). */
export type ModelActivity =
  | { kind: "search"; query: string }
  | { kind: "results"; count: number; sites: string[] }
  | { kind: "writing" };

/** A page the web search actually retrieved: what a source's "View source" link may point to. */
export interface Citation {
  url: string;
  title: string;
}

/** Tokens and searches one call consumed, as the API reports them. */
export interface CallUsage {
  /** Every input token, cached ones included. */
  inputTokens: number;
  /** Visible answer plus thinking. */
  outputTokens: number;
  /** The thinking part of outputTokens, when the API reports it. */
  thinkingTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Web searches the research step ran (billed per search). */
  webSearches?: number;
}

/** What a provider returns. `json` is null when the answer held no JSON object; the step's schema rejects it. */
export interface CompletionResult {
  /** Parsed JSON in the step's output shape (validated by the step). */
  json: unknown;
  model: string;
  usage: CallUsage;
  costUsd: number;
  /** True when the cost is an estimate at list prices rather than a real bill (the mock, or a free tier). */
  estimated?: boolean;
  /** The model's final text, kept only to explain an unreadable answer in the log. Never stored. */
  text?: string;
  /** Time spent waiting for a free slot (providers/text/limit.ts) before the call was sent; not the model's time. */
  queuedMs?: number;
  /** Pages the call's web search retrieved or cited (Claude only), so sources get real links, never model-written ones. */
  citations?: Citation[];
}

/** The provider seam. Implemented by ClaudeTextProvider and src/mocks' MockTextProvider; chosen by registry.ts. */
export interface TextProvider {
  /** The profile name (e.g. "claude", "claude-mixed") or "mock"; shown by GET /v1/info and in the startup log. */
  readonly name: string;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}
