import { describe, expect, it } from "vitest";

import { evalPromises } from "@ging/core/backend/utils/promise";

// A caller that reports why a parallel run failed needs the failure itself,
// not `undefined` (#600).
describe("evalPromises", () => {
  it("rejects with the very reason a single promise rejected with", async () => {
    const reason = new Error("the one failed");

    const run = evalPromises([1], 1, () => Promise.reject(reason));

    await expect(run).rejects.toBe(reason);
  });

  it("rejects with the first failure's own reason when running several", async () => {
    const first = new Error("2 failed first");
    const second = new Error("3 failed later");
    const run = evalPromises([1, 2, 3], 3, (n) => {
      if (n === 2) return Promise.reject(first);
      if (n === 3) return new Promise<number>((_, reject) => setTimeout(() => reject(second), 20));
      return Promise.resolve(n);
    });

    await expect(run).rejects.toBe(first);
  });

  it("still resolves every result in order when nothing fails", async () => {
    const run = evalPromises([1, 2, 3, 4], 2, (n) => Promise.resolve(n * 10));

    await expect(run).resolves.toEqual([10, 20, 30, 40]);
  });
});
