// `npm run compare:models -- <fracId> [<fracId> …]` (A4, 25 Nov 2026): is Haiku 5.5 good enough to write the level
// ladders? For each FRAC (read from Postgres, never written), rewrites every ladder with the `claude` profile (Sonnet
// 5.5) and the `claude-mixed` profile (Haiku 5.5 on the default tier), runs a fresh expert check on each copy, and
// prints findings, cost and time side by side with the decision (model-compare.ts). Real AI spend: about $0.75 per
// FRAC. Writes the table as JSON to tools/reports/out/model-compare-<time>.json.
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import pg from "pg";
import { loadReviewRules } from "../../src/config/review-rules.ts";
import type { Frac } from "../../src/models/frac.model.ts";
import { createAi } from "../../src/providers/registry.ts";
import { memoryRepositories } from "../../src/repositories/index.ts";
import { ChecklistReviewer } from "../../src/services/ai-review.service.ts";
import { runLadders } from "../../src/services/ai/ladders.step.ts";
import { EXPERT_CHECK_NOTES } from "../../src/services/queue/job-messages.ts";
import type { RecordUsage } from "../../src/services/queue/job-runner.ts";
import { fracToModel } from "../../src/services/review-engine/convert.ts";
import { ReviewService } from "../../src/services/review.service.ts";
import { decide, type ProfileResult } from "./model-compare.ts";

const PROFILES = ["claude", "claude-mixed"] as const;

async function loadFracs(ids: string[]): Promise<Frac[]> {
  const db = new pg.Client({
    host: process.env.POSTGRES_HOST ?? "localhost",
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DATABASE,
  });
  await db.connect();
  try {
    const { rows } = await db.query("select doc from fracs where id = any($1::uuid[])", [ids]);
    return rows.map((r) => r.doc as Frac);
  } finally {
    await db.end();
  }
}

/** Rewrites every ladder of an in-memory copy with `profile`, then runs a fresh expert check on it. */
async function runProfile(frac: Frac, profile: string): Promise<ProfileResult> {
  const { provider } = await createAi(profile);
  let ladderCost = 0;
  const recordLadders: RecordUsage = async (d) => {
    ladderCost += d.costUsd;
  };
  let copy: Frac = structuredClone(frac);
  const started = Date.now();
  await runLadders({
    frac: copy,
    codes: copy.competencies.map((c) => c.code),
    provider,
    progress: async () => undefined,
    recordUsage: recordLadders,
    save: async (update) => {
      copy = { ...copy, ...update(copy) };
      return copy;
    },
  });
  const ladderSeconds = (Date.now() - started) / 1000;
  // Its own in-memory answer store, so no answers are reused between the two profiles
  const repos = memoryRepositories();
  const reviews = new ReviewService(repos, {} as never, new ChecklistReviewer(provider, repos.reviewAnswers), () => loadReviewRules());
  const report = await reviews.review(fracToModel(copy), { cadre: copy.cadre, state: copy.state, notes: EXPERT_CHECK_NOTES }, undefined, true);
  const count = (sev: string) => report.findings.filter((f) => f.sev === sev).length;
  return {
    profile,
    blockers: count("B"),
    majors: count("M"),
    minors: count("m"),
    ladderFindings: report.findings.filter((f) => f.check === "bloom" || f.check === "ladder").length,
    scopeFindings: report.findings.filter((f) => f.title.startsWith("Beyond ") || f.title.startsWith("Other acts beyond ")).length,
    ladderCostUsd: Math.round(ladderCost * 10_000) / 10_000,
    ladderSeconds: Math.round(ladderSeconds),
  };
}

async function main(): Promise<number> {
  const ids = process.argv.slice(2);
  if (!ids.length) {
    process.stderr.write("Usage: npm run compare:models -- <fracId> [<fracId> …]\n");
    return 1;
  }
  const fracs = await loadFracs(ids);
  const pairs: { frac: string; baseline: ProfileResult; cheaper: ProfileResult }[] = [];
  for (const frac of fracs) {
    const name = `${frac.cadre} · ${frac.state} (${frac.competencies.length} competencies)`;
    process.stdout.write(`\n${name}\n`);
    const baseline = await runProfile(frac, PROFILES[0]);
    const cheaper = await runProfile(frac, PROFILES[1]);
    for (const r of [baseline, cheaper]) {
      process.stdout.write(
        `  ${r.profile.padEnd(13)} blockers ${r.blockers}  majors ${r.majors}  minors ${r.minors}  ladder findings ${r.ladderFindings}` +
          `  scope ${r.scopeFindings}  ladders $${r.ladderCostUsd.toFixed(4)} in ${r.ladderSeconds}s\n`,
      );
    }
    pairs.push({ frac: name, baseline, cheaper });
  }
  const verdict = decide(pairs);
  const failedNote = verdict.failed.length ? `; Haiku did worse on ${verdict.failed.join(", ")}` : "";
  process.stdout.write(`\nDecision: ${verdict.switch ? "switch the default tier to Haiku (claude-mixed)" : `keep Sonnet${failedNote}`}\n`);
  mkdirSync("tools/reports/out", { recursive: true });
  const file = `tools/reports/out/model-compare-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify({ pairs, verdict }, null, 2));
  process.stdout.write(`Saved ${file}\n`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    process.stderr.write(`✗ ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
