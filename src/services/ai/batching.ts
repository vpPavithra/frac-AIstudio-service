// Batch runner shared by the AI steps that make many model calls: activities (Creator step 3b), level
// ladders (step 5) and the Reviewer's checklist (ai-review.service.ts). Callers pass the batch size and
// parallelism: AI.stepBatchSize / AI.stepParallel (AI_BATCH_SIZE, AI_BATCH_PARALLEL) for the Creator,
// REVIEW.checklistBatchSize / checklistParallel for the review. Pure: no I/O of its own.
/** Options for runInBatches. */
export interface BatchOptions {
  /**
   * Prompt caching (23 Nov 2026): start the first batch alone and the others once its answer starts arriving
   * (the worker's `started`), so they read the cache entry it wrote instead of all writing their own. Falls back to
   * starting them when the first batch finishes or fails, or after `warmTimeoutMs`.
   */
  warmFirst?: boolean;
  warmTimeoutMs?: number;
}

/**
 * Splits items into batches of `size` and runs up to `parallel` batches at once (spec 5.3b, 5.5),
 * keeping the original order in the result. `onBatchDone` fires after each batch with the number of
 * items done so far, for progress and for saving partial results. The worker's `started` is meant for
 * CompletionRequest.onStarted; it matters only with `warmFirst`.
 *
 * Batches finish in any order, so `itemsDone` counts finished items, not a position. If a worker throws,
 * the returned promise rejects at once (the job fails), but lanes already running keep taking the
 * remaining batches until none are left; there is no cancellation.
 */
export async function runInBatches<T, R>(
  items: T[],
  size: number,
  parallel: number,
  worker: (batch: T[], started: () => void) => Promise<R[]>,
  onBatchDone: (results: R[], itemsDone: number) => Promise<void>,
  options: BatchOptions = {},
): Promise<R[]> {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));

  const results: R[][] = new Array(batches.length);
  let next = 0;
  let itemsDone = 0;
  const lanes = Math.min(parallel, batches.length);
  const warm = !!options.warmFirst && lanes > 1;
  let open = () => {};
  const gate = warm ? new Promise<void>((resolve) => { open = resolve; }) : Promise.resolve();
  const timer = warm ? setTimeout(() => open(), options.warmTimeoutMs ?? 30_000) : undefined;
  const runOne = async (index: number) => {
    try {
      results[index] = await worker(batches[index], index === 0 ? open : () => {});
    } finally {
      if (index === 0) open();
    }
    itemsDone += batches[index].length;
    await onBatchDone(results[index], itemsDone);
  };
  const lane = async (n: number) => {
    // Lane 0 takes the first batch at once; the others wait for it to warm the cache
    if (n > 0) await gate;
    while (next < batches.length) await runOne(next++);
  };
  try {
    await Promise.all(Array.from({ length: lanes }, (_, n) => lane(n)));
  } finally {
    clearTimeout(timer);
  }
  return results.flat();
}
