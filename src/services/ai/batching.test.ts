import { runInBatches } from "./batching.ts";

describe("runInBatches warmFirst (prompt caching)", () => {
  it("starts the other batches only after the first one's answer starts arriving", async () => {
    const events: string[] = [];
    let release!: () => void;
    const firstDone = new Promise<void>((r) => { release = r; });
    const out = await runInBatches([1, 2, 3, 4, 5, 6], 2, 3, async (batch, started) => {
      events.push(`start ${batch[0]}`);
      if (batch[0] === 1) {
        await Promise.resolve();
        events.push("first started");
        started();
        await firstDone;
      } else if (batch[0] === 5) {
        release();
      }
      return batch.map((n) => n * 10);
    }, async () => undefined, { warmFirst: true });
    expect(events.slice(0, 2)).toEqual(["start 1", "first started"]);
    expect(events).toContain("start 3");
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it("starts the others when the first batch fails before its answer starts, and still fails the run", async () => {
    const started: number[] = [];
    await expect(runInBatches([1, 2, 3], 1, 3, async (batch) => {
      started.push(batch[0]);
      if (batch[0] === 1) throw new Error("boom");
      return batch;
    }, async () => undefined, { warmFirst: true })).rejects.toThrow("boom");
    expect(started[0]).toBe(1);
  });

  it("runs every batch at once without warmFirst, as before", async () => {
    const order: number[] = [];
    await runInBatches([1, 2, 3], 1, 3, async (batch) => { order.push(batch[0]); return batch; }, async () => undefined);
    expect(order).toEqual([1, 2, 3]);
  });
});
