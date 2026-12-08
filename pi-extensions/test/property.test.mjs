// Tests for the property helper itself: the async runner must await each case, and a
// failing case must name the seed that replays it.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { forAll, forAllAsync, gen } from "./property.mjs";

describe("forAllAsync", () => {
  test("awaits every run before the next one starts", async () => {
    const order = [];
    await forAllAsync(gen.int(0, 9), async (value) => {
      order.push(`start ${value}`);
      await new Promise((done) => setTimeout(done, 1));
      order.push(`end ${value}`);
    }, { runs: 4, seed: 7 });
    assert.equal(order.length, 8);
    for (let i = 0; i < order.length; i += 2) {
      assert.equal(order[i].replace("start", "end"), order[i + 1], `case ${i / 2} overlapped the next`);
    }
  });

  test("a passing async property passes", async () => {
    await forAllAsync(gen.int(1, 5), async (value) => {
      await Promise.resolve();
      assert.ok(value >= 1 && value <= 5);
    }, { runs: 10, seed: 42 });
  });

  test("a failing async property reports the replay seed of the failing run", async () => {
    await assert.rejects(
      forAllAsync(gen.int(0, 0), async () => {
        await Promise.resolve();
        throw new Error("boom after await");
      }, { runs: 3, seed: 1000 }),
      (error) => {
        assert.match(error.message, /property failed at run 0 \(replay: PROPERTY_SEED=1000 PROPERTY_RUNS=1\)/);
        assert.match(error.message, /cause: boom after await/);
        return true;
      },
    );
  });

  test("forAll and forAllAsync draw the same values for the same seed", async () => {
    const sync = [];
    const async_ = [];
    forAll(gen.array(gen.int(0, 99), 3), (value) => sync.push(value), { runs: 5, seed: 3 });
    await forAllAsync(gen.array(gen.int(0, 99), 3), (value) => async_.push(value), { runs: 5, seed: 3 });
    assert.deepEqual(async_, sync);
  });
});
