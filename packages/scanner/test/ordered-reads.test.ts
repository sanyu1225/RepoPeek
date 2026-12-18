import assert from "node:assert/strict";
import { test } from "node:test";
import { orderedReads } from "../src/ordered-reads";

test("refill free slots behind a slow file but bound lookahead and preserve order", async () => {
  const paths = [0, 1, 2, 3, 4, 5];
  const requested: number[] = [];
  const visited: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const work = orderedReads(paths, 2, async i => {
    requested.push(i);
    if (!i) await gate;
    return i;
  }, (i, file) => { assert.equal(i, file); visited.push(i); });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requested, [0, 1, 2, 3]);
  assert.deepEqual(visited, []);
  release();
  await work;
  assert.deepEqual(visited, paths);
});

test("stop scheduling work after cancellation", async () => {
  const started: number[] = [];
  await assert.rejects(orderedReads([0, 1, 2], 2, async i => {
    started.push(i);
    if (!i) throw Error("cancelled");
    return i;
  }, () => assert.fail()), /cancelled/);
  assert.deepEqual(started, [0, 1]);
});
