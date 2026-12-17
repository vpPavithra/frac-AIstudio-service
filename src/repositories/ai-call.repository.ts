// Storage for the per-call AI log (`ai_calls` table). Written by services/queue/job-runner.ts after each
// model call, read by tools/reports/run-ai-report.ts. Built by index.ts. Insert-only: rows are never updated.
import type { Pool } from "pg";
import type { AiCall } from "../models/ai-call.model.ts";
import { clone, iso } from "./row-helpers.ts";

export interface AiCallRepository {
  insert(call: AiCall): Promise<void>;
  /** Every call made at or after `since`, oldest first. */
  listSince(since: Date): Promise<AiCall[]>;
  /** The calls these jobs made, oldest first (one FRAC in the cost report). */
  listForJobs(jobIds: string[]): Promise<AiCall[]>;
  /** Billed spend (estimates left out) of every user at or after `since`, for the monthly limit. */
  billedSince(since: Date): Promise<number>;
}

interface AiCallRow {
  job_id: string | null;
  job_kind: string | null;
  provider: string;
  model: string;
  task: string;
  tier: string;
  outcome: string;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  thinking_tokens: number | null;
  web_searches: number;
  cost_usd: string;
  estimated: boolean;
  started_at: Date | null;
  created_at: Date;
}

const fromRow = (r: AiCallRow): AiCall => ({
  jobId: r.job_id,
  jobKind: r.job_kind,
  provider: r.provider,
  model: r.model,
  task: r.task,
  tier: r.tier,
  outcome: r.outcome,
  latencyMs: r.latency_ms,
  inputTokens: r.input_tokens,
  outputTokens: r.output_tokens,
  cacheReadTokens: r.cache_read_tokens,
  thinkingTokens: r.thinking_tokens,
  webSearches: r.web_searches,
  // NUMERIC comes back from pg as a string
  costUsd: Number(r.cost_usd),
  estimated: r.estimated,
  startedAt: r.started_at ? iso(r.started_at) : null,
  createdAt: iso(r.created_at),
});

export class PgAiCallRepository implements AiCallRepository {
  constructor(private readonly pool: Pool) {}

  async insert(c: AiCall): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_calls (job_id, job_kind, provider, model, task, tier, outcome, latency_ms, input_tokens, output_tokens,
         cache_read_tokens, thinking_tokens, web_searches, cost_usd, estimated, started_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [c.jobId, c.jobKind, c.provider, c.model, c.task, c.tier, c.outcome, c.latencyMs, c.inputTokens, c.outputTokens,
        c.cacheReadTokens, c.thinkingTokens, c.webSearches, c.costUsd, c.estimated, c.startedAt, c.createdAt],
    );
  }

  async listSince(since: Date): Promise<AiCall[]> {
    const { rows } = await this.pool.query<AiCallRow>(`SELECT * FROM ai_calls WHERE created_at >= $1 ORDER BY created_at, id`, [since]);
    return rows.map(fromRow);
  }

  async listForJobs(jobIds: string[]): Promise<AiCall[]> {
    if (!jobIds.length) return [];
    const { rows } = await this.pool.query<AiCallRow>(
      `SELECT * FROM ai_calls WHERE job_id IN (${jobIds.map((_, i) => `$${i + 1}`).join(", ")}) ORDER BY created_at, id`, jobIds);
    return rows.map(fromRow);
  }

  async billedSince(since: Date): Promise<number> {
    const { rows } = await this.pool.query<{ usd: string | null }>(
      `SELECT SUM(cost_usd) AS usd FROM ai_calls WHERE created_at >= $1 AND estimated = false`, [since]);
    return Number(rows[0]?.usd ?? 0);
  }
}

export class MemoryAiCallRepository implements AiCallRepository {
  private readonly calls: AiCall[] = [];

  async insert(call: AiCall): Promise<void> {
    this.calls.push(clone(call));
  }

  async listSince(since: Date): Promise<AiCall[]> {
    return this.calls.filter((c) => new Date(c.createdAt) >= since).map(clone);
  }

  async listForJobs(jobIds: string[]): Promise<AiCall[]> {
    return this.calls.filter((c) => c.jobId && jobIds.includes(c.jobId)).map(clone);
  }

  async billedSince(since: Date): Promise<number> {
    return this.calls.filter((c) => !c.estimated && new Date(c.createdAt) >= since).reduce((sum, c) => sum + c.costUsd, 0);
  }
}
