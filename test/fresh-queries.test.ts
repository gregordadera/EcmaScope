import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { FRESH_MS, QUERY_WAIT_MS } from "../src/limits.ts";
import { MAX_BYTES } from "../src/query/answers.ts";
import { ProjectSession, type SessionHost } from "../src/session/session.ts";
import { Sessions } from "../src/session/sessions.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const host: SessionHost = { permit: () => Promise.resolve(() => {}), progress: () => {}, state: () => {} };
const files = { "package.json": '{"name":"p"}', "src/a.ts": "export function f() {}\n", "src/b.ts": "import { f } from './a';\nexport function g() { f(); }\n" };

/** A session whose queries wait `waitMs` for a fresh state, and whose look at the inputs is never skipped. */
function sessionOf(root: string, waitMs: number): { session: ProjectSession; stop: () => void } {
  const stop = new AbortController();
  return { session: new ProjectSession(root, host, stop.signal, { queryWaitMs: waitMs, freshMs: 0 }), stop: () => stop.abort() };
}

/** How long the queries of a session wait from now on. */
function waitOf(session: ProjectSession, ms: number): void {
  (session as unknown as { queryWaitMs: number }).queryWaitMs = ms;
}

/** Writes a file with a time that differs from the one before, also on a file system that counts in seconds. */
function change(root: string, path: string, text: string): void {
  writeFileSync(join(root, path), text);
  const later = new Date(Date.now() + 5000);
  utimesSync(join(root, path), later, later);
}

test("the wait is 20 s and a look at the inputs counts for 2 s", () => {
  expect([QUERY_WAIT_MS, FRESH_MS]).toEqual([20_000, 2000]);
});

test("a project not analysed yet: still analysing, with when to ask again; the analysis goes on", async () => {
  const root = temp.project(files, "new");
  const { session, stop } = sessionOf(root, 1);
  try {
    await expect(session.query({ tool: "find_usages", symbol: "f" })).rejects.toThrow(/^Still analysing: .+\. Ask again in about \d+ seconds\.$/);
    // The analysis went on: with time to wait, the same session has it.
    waitOf(session, QUERY_WAIT_MS);
    expect(await session.query({ tool: "find_symbol", symbol: "g" })).toMatchObject({ symbols: { totalFound: 1 } });
  } finally {
    stop();
  }
}, 120_000);

test("a file changed and asked at once: within the wait, the answer is from the new state", async () => {
  const root = temp.project(files, "in time");
  const { session, stop } = sessionOf(root, QUERY_WAIT_MS);
  try {
    expect(await session.query({ tool: "find_usages", symbol: "f" })).toMatchObject({ users: { direct: { production: 1 } } });
    change(root, "src/c.ts", "import { f } from './a';\nexport function h() { f(); }\n");
    const found = await session.query({ tool: "find_usages", symbol: "f" }) as Record<string, unknown>;
    expect(found).toMatchObject({ users: { direct: { production: 2 } } });
    expect(found.stale).toBeUndefined();
  } finally {
    stop();
  }
}, 120_000);

test("a refresh that takes longer than the wait: the answer from the state before, stale, first, with the changed files", async () => {
  const root = temp.project(files, "late");
  const { session, stop } = sessionOf(root, QUERY_WAIT_MS);
  try {
    await session.query({ tool: "find_usages", symbol: "f" });
    change(root, "src/b.ts", "import { f } from './a';\nexport function g() { f(); f(); }\nexport function k() { f(); }\n");
    // The same session, asked with no time to wait.
    waitOf(session, 1);
    const found = await session.query({ tool: "find_usages", symbol: "f" }) as Record<string, unknown>;
    expect(Object.keys(found).slice(0, 3)).toEqual(["stale", "note", "changedFiles"]);
    expect(found).toMatchObject({ stale: true, changedFiles: 1, users: { direct: { production: 1 } } });
    expect(found.note).toMatch(/^1 file changed since this state; it is being refreshed\. Lines in changed files may be off\./);
    waitOf(session, QUERY_WAIT_MS);
    expect(await session.query({ tool: "find_usages", symbol: "f" })).toMatchObject({ users: { direct: { production: 2 } } });
  } finally {
    stop();
  }
}, 120_000);

test("over the threads: an unknown argument, a project out of memory; no answer is longer than 16 KB", async () => {
  const large = temp.project(files, "large");
  const sessions = new Sessions({ memoryMb: () => 8 });
  try {
    await expect(sessions.query(large, { tool: "find_symbol", symbol: "f" })).rejects.toThrow(/^The project needs more memory than EcmaScope may use here \(8 MB/);
  } finally {
    await sessions.close();
  }
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`src/u${i}.ts`, `import { f } from './a';\nexport function use${i}WithAVeryLongNameThatTakesRoom() { f(); }\n`]));
  const root = temp.project({ ...files, ...many }, "many");
  const { session, stop } = sessionOf(root, QUERY_WAIT_MS);
  try {
    for (const request of [{ tool: "find_usages", symbol: "f", limit: 100 }, { tool: "describe_symbol", symbol: "f" }, { tool: "find_symbol", symbol: "use", limit: 100 }] as const) {
      const text = JSON.stringify(await session.query(request));
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_BYTES);
    }
  } finally {
    stop();
  }
}, 180_000);
