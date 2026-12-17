import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ALIVE_MS, CallProgress, type Step } from "../src/mcp/progress.ts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test("a call that tells nothing for a while says what it does, with a number that rises by less than a file", () => {
  const steps: Step[] = [];
  const progress = new CallProgress(step => steps.push(step));
  vi.advanceTimersByTime(2 * ALIVE_MS);
  expect(steps).toEqual([
    { progress: 0.5, message: "Looking at the project's files (working, 5 s since the last step)" },
    { progress: 1 - 1 / 3, message: "Looking at the project's files (working, 10 s since the last step)" },
  ]);
  progress.take(0, 0, "waiting");
  // At most one notification a second, these too.
  vi.advanceTimersByTime(1000);
  progress.take(1, 10, "read");
  vi.advanceTimersByTime(1000);
  progress.take(10, 10, "read");
  progress.take(0, 10, "relate");
  vi.advanceTimersByTime(ALIVE_MS - 1);
  expect(steps.slice(2)).toEqual([{ progress: 1, total: 22, message: "Reading 1 of 10 files" }, { progress: 10, total: 22, message: "Reading 10 of 10 files" }]);
  vi.advanceTimersByTime(3 * ALIVE_MS);
  progress.take(1, 8, "relate");
  vi.advanceTimersByTime(1000);
  progress.take(2, 8, "relate");
  progress.take(0, 0, "write");
  vi.advanceTimersByTime(ALIVE_MS);
  progress.take(0, 0, "written");
  progress.close();
  vi.advanceTimersByTime(10 * ALIVE_MS);
  expect(steps.slice(4)).toEqual([
    { progress: 10.5, total: 22, message: "Relating 0 of 10 files (working, 5 s since the last step)" },
    { progress: 10 + 1 - 1 / 3, total: 22, message: "Relating 0 of 10 files (working, 10 s since the last step)" },
    { progress: 10.75, total: 22, message: "Relating 0 of 10 files (working, 15 s since the last step)" },
    { progress: 11, total: 20, message: "Relating 1 of 8 files" },
    { progress: 12, total: 20, message: "Relating 2 of 8 files" },
    { progress: 19, total: 20, message: "Writing" },
    { progress: 19.5, total: 20, message: "Writing (working, 5 s since the last step)" },
    { progress: 20, total: 20, message: "Written" },
  ]);
  for (const [i, step] of steps.entries()) if (i > 0) expect(step.progress).toBeGreaterThan(steps[i - 1]!.progress);
});

test("without a host that asks for progress nothing is sent", () => {
  const steps: Step[] = [];
  const progress = new CallProgress(step => steps.push(step), Date.now, 0);
  vi.advanceTimersByTime(10 * ALIVE_MS);
  progress.take(1, 2, "read");
  expect(steps).toEqual([{ progress: 1, total: 6, message: "Reading 1 of 2 files" }]);
  progress.close();
});
