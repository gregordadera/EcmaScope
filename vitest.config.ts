import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Only our own tests: the projects under test/fixtures are read, never run.
  test: {
    // Every export starts a compiler process; machines of a build service are slow.
    testTimeout: 60_000,
    // Some files start a server and export once for all their tests.
    hookTimeout: 60_000,
    include: ["test/*.test.ts"],
    // A test file mostly waits for its compiler process, which runs on a core of its own. By default vitest takes one core
    // less than there are: on a machine with two cores one file at a time, and the Linux run of a build service took longer
    // than its 15 minutes. Two files at a time there; more cores, as by default.
    maxWorkers: Math.max(2, availableParallelism() - 1),
    // With UPDATE_EXPECTED, after all files have been written anew: what they now hold, for the version of the mapping.
    globalSetup: ["test/mapping.setup.ts"],
  },
});
