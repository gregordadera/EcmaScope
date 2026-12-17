import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { ALL_PARTS } from "../src/model/parts.ts";
import { analyze, type AnalysisMeasures } from "../src/session/analyze.ts";
import { ProjectSession, type ProjectStatus, type SessionHost, type SessionState, type WatchOptions } from "../src/session/session.ts";
import { defaultKind, type FolderWatcher, type Watch } from "../src/session/watch.ts";
import { answerOf, newClient, WATCH } from "./mcp.ts";
import { TempFolder } from "./temp.ts";

/** The session with its watcher (konzept/08, B1 to B7): what it does by itself after a change. */

const temp = new TempFolder();
afterAll(() => temp.remove());

const analyzedAt = "2026-01-01T00:00:00.000Z";

const workspace = {
  ".git/HEAD": "",
  "package.json": `{ "name": "w", "private": true, "workspaces": ["libs/*"] }`,
  "libs/a/package.json": `{ "name": "a", "main": "./dist/index.js" }`,
  "libs/a/tsconfig.json": `{ "compilerOptions": { "strict": true }, "include": ["src"] }`,
  "libs/a/src/index.ts": `export function price(n: number): number {\n  return n * 2;\n}\n`,
  "libs/a/src/util.ts": `export function body(): number {\n  return 1;\n}\n`,
  "libs/b/package.json": `{ "name": "b" }`,
  "libs/b/tsconfig.json": `{ "compilerOptions": { "strict": true }, "include": ["src"] }`,
  "libs/b/src/main.ts": `import { price } from "a";\nexport function total(): number {\n  return price(1);\n}\n`,
};

let projects = 0;

/** A copy whose files are an hour old. */
function projectOf(): string {
  const root = temp.project(workspace, `p${projects++}`);
  const hourAgo = new Date(Date.now() - 3_600_000);
  for (const path of Object.keys(workspace)) utimesSync(join(root, path), hourAgo, hourAgo);
  return root;
}

interface Opened {
  session: ProjectSession;
  state: () => SessionState | undefined;
  /** The last state of an analysis done: while a refresh runs, the one before. */
  done: () => Extract<SessionState, { state: "current" }> | undefined;
  /** Every state told since the last call of `states`. */
  states: () => SessionState[];
  status: () => ProjectStatus | undefined;
  close: () => Promise<void>;
}

const opened: Opened[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map(o => o.close()));
  // A handle closes in a later turn of the loop: the next test counts from none, also after a test that failed.
  await until(() => watchHandles() === 0, 5000);
});

function open(entry: string, watch: WatchOptions | undefined, onProgress: SessionHost["progress"] = () => {}): Opened {
  let state: SessionState | undefined, status: ProjectStatus | undefined, told: SessionState[] = [];
  let done: Extract<SessionState, { state: "current" }> | undefined;
  const host: SessionHost = {
    permit: () => Promise.resolve(() => {}), progress: onProgress,
    state: s => {
      state = s;
      told.push(s);
      if (s.state === "current") done = s;
    },
    status: s => (status = s),
  };
  const stop = new AbortController();
  const session = new ProjectSession(entry, host, stop.signal, { freshMs: 0, ...(watch === undefined ? {} : { watch }) });
  const it: Opened = {
    session, state: () => state, done: () => done, status: () => status,
    states: () => {
      const all = told;
      told = [];
      return all;
    },
    close: async () => {
      stop.abort();
      await session.close(false);
    },
  };
  opened.push(it);
  return it;
}

async function modelOf(session: ProjectSession): Promise<string> {
  const out = join(temp.path, `model-${Math.random().toString(16).slice(2)}.json`);
  await session.export({ out, include: ALL_PARTS, analyzedAt });
  const text = readFileSync(out, "utf8");
  rmSync(out);
  return text;
}

async function fullModelOf(entry: string): Promise<string> {
  const { session, close } = open(entry, undefined);
  try {
    return await modelOf(session);
  } finally {
    await close();
  }
}

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

async function until(isDone: () => boolean, ms = 60_000): Promise<void> {
  for (const end = Date.now() + ms; !isDone(); await sleep(25)) if (Date.now() > end) throw new Error("waited in vain");
}

const current = (o: Opened) => o.done();

/** A watch that reports nothing by itself: the test calls `tell` in place of the system. */
function standIn(): { watch: Watch; tell: (name: string | undefined) => void; opened: string[] } {
  const listeners: ((name: string | undefined) => void)[] = [], folders: string[] = [];
  const watch: Watch = (folder, _, listener) => {
    listeners.push(listener);
    folders.push(folder);
    return { close: () => {}, on: () => ({}) } satisfies FolderWatcher;
  };
  return { watch, tell: name => { for (const l of listeners) l(name); }, opened: folders };
}

const watchHandles = () => process.getActiveResourcesInfo().filter(r => r === "FSEventWrap").length;

test("a body changed and nothing asked: the session refreshes by itself, and the next question is answered without an analysis", async () => {
  const root = projectOf();
  const o = open(root, { quietMs: 200 });
  await modelOf(o.session);
  expect(o.status()?.watching).toBe(true);
  writeFileSync(join(root, "libs/a/src/util.ts"), workspace["libs/a/src/util.ts"].replace("return 1;", "return 2;"));
  await until(() => current(o)?.refreshed?.files === 1);
  expect(current(o)?.refreshed).toEqual({ files: 1, programs: 1 });
  o.states();
  expect(await modelOf(o.session)).toBe(await fullModelOf(root));
  // Answered from what the watcher refreshed: no state of an analysis came.
  expect(o.states().filter(s => s.state === "loading")).toEqual([]);
}, 300_000);

test("2000 files written in a row: one refresh, and the model is that of a full analysis", async () => {
  const root = projectOf();
  const o = open(root, {});
  await modelOf(o.session);
  const analyses = current(o)!.analyses;
  mkdirSync(join(root, "libs/a/src/gen"));
  for (let i = 0; i < 2000; i++) writeFileSync(join(root, "libs/a/src/gen", `f${i}.ts`), `export const f${i} = ${i};\n`);
  await until(() => current(o)!.analyses > analyses, 120_000);
  // Quiet for longer than the watcher waits: no second one follows.
  await sleep(3000);
  expect(current(o)!.analyses).toBe(analyses + 1);
  expect(await modelOf(o.session)).toBe(await fullModelOf(root));
}, 600_000);

test("an event without a name, as when the system lost events: the inputs are looked at", async () => {
  const root = projectOf(), seam = standIn();
  const o = open(root, { quietMs: 50, watch: seam.watch });
  await modelOf(o.session);
  writeFileSync(join(root, "libs/b/src/main.ts"), workspace["libs/b/src/main.ts"].replace("price(1)", "price(2)"));
  await sleep(300);
  expect(current(o)?.refreshed).toBeUndefined();
  seam.tell(undefined);
  await until(() => current(o)?.refreshed?.files === 1);
}, 300_000);

test("saved through a rename: seen; saved again without a change: no refresh", async () => {
  const root = projectOf();
  const o = open(root, { quietMs: 200 });
  await modelOf(o.session);
  const file = join(root, "libs/a/src/util.ts");
  writeFileSync(`${file}.tmp`, workspace["libs/a/src/util.ts"].replace("return 1;", "return 3;"));
  renameSync(`${file}.tmp`, file);
  await until(() => current(o)?.refreshed?.files === 1);
  const analyses = current(o)!.analyses;
  writeFileSync(file, readFileSync(file));
  await until(() => current(o)?.refreshed?.files === 0);
  expect(current(o)?.refreshed).toEqual({ files: 0, programs: 0 });
  expect(current(o)!.analyses).toBe(analyses);
}, 300_000);

test("the folder of the project deleted: the watcher ends, with why", async () => {
  const root = projectOf();
  const o = open(root, { quietMs: 200 });
  await modelOf(o.session);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await until(() => o.status()?.watching === false);
  expect(o.status()).toMatchObject({ watching: false, watchingNote: "The folder of the project is gone." });
}, 300_000);

test("a session that ends leaves no watcher open", async () => {
  const before = watchHandles();
  const root = projectOf();
  const o = open(root, { quietMs: 200 });
  await modelOf(o.session);
  // One recursive watcher on Windows and macOS; on Linux one per folder with inputs.
  expect(watchHandles() - before).toBe(defaultKind() === "recursive" ? 1 : 6);
  await o.close();
  await until(() => watchHandles() === before, 2000);
  expect(o.status()?.watching).toBe(false);
}, 300_000);

test("the way of Linux: a new folder with a source is watched after the refresh", async () => {
  const root = projectOf();
  const before = watchHandles();
  const o = open(root, { kind: "folders", quietMs: 200 });
  await modelOf(o.session);
  // The top, libs, libs/a, libs/a/src, libs/b, libs/b/src.
  await until(() => watchHandles() - before === 6, 2000);
  const analyses = current(o)!.analyses;
  mkdirSync(join(root, "libs/a/src/more"));
  writeFileSync(join(root, "libs/a/src/more/x.ts"), "export const x = 1;\n");
  await until(() => current(o)!.analyses > analyses);
  await until(() => watchHandles() - before === 7, 2000);
  // And what changes in it is seen.
  writeFileSync(join(root, "libs/a/src/more/x.ts"), "export const x = 2;\n");
  await until(() => current(o)?.refreshed?.files === 1);
}, 300_000);

test("no more watchers allowed (ENOSPC): not watching, with why, and the answers stay right", async () => {
  const root = projectOf();
  const full: Watch = () => {
    throw Object.assign(new Error("no space"), { code: "ENOSPC" });
  };
  const o = open(root, { kind: "folders", watch: full });
  await modelOf(o.session);
  expect(o.status()).toMatchObject({ watching: false, watchingNote: "The system allows no more watchers here (ENOSPC): changes are found when a question comes." });
  writeFileSync(join(root, "libs/a/src/util.ts"), workspace["libs/a/src/util.ts"].replace("return 1;", "return 4;"));
  expect(await modelOf(o.session)).toBe(await fullModelOf(root));
}, 300_000);

test("B1: a watcher that stays silent changes nothing about the answer", async () => {
  const root = projectOf(), seam = standIn();
  const o = open(root, { watch: seam.watch });
  await modelOf(o.session);
  // One recursive watcher on Windows and macOS. On Linux one per folder with inputs, and the folders of the marks of the
  // package managers, which are inputs too: fs.watch skips those that are not there, the stand-in here does not.
  const folders = ["", "libs", "libs/a", "libs/a/src", "libs/b", "libs/b/src", ...["", "libs/a/", "libs/b/"].flatMap(at => [`${at}node_modules`, `${at}node_modules/.pnpm`])];
  // The top is watched first.
  const top = seam.opened[0]!;
  const asked = seam.opened.map(f => f.slice(top.length).replaceAll("\\", "/").replace(/^\//, "")).sort();
  expect(asked).toEqual(defaultKind() === "recursive" ? [""] : folders.sort());
  writeFileSync(join(root, "libs/a/src/util.ts"), workspace["libs/a/src/util.ts"].replace("return 1;", "return 5;"));
  expect(await modelOf(o.session)).toBe(await fullModelOf(root));
}, 300_000);

test("--no-watch: not watching, and server_info says why", async () => {
  const root = projectOf(), seam = standIn();
  const o = open(root, false);
  await modelOf(o.session);
  expect(seam.opened).toEqual([]);
  expect(o.status()).toMatchObject({ watching: false, watchingNote: "Watching is off (--no-watch): changes are found when a question comes." });
}, 300_000);

test("server_info tells per project whether it is watched; ecmascope mcp --no-watch does not watch", async () => {
  const shop = join(import.meta.dirname, "fixtures", "shop"), out = join(temp.path, "shop.model.json");
  for (const [args, expected] of [
    [[WATCH], { watching: true }],
    [["--no-watch"], { watching: false, watchingNote: "Watching is off (--no-watch): changes are found when a question comes." }],
  ] as const) {
    const { client, close } = await newClient([...args]);
    try {
      answerOf(await client.callTool({ name: "export_model", arguments: { sessionId: shop, outputPath: out } }));
      const info = answerOf(await client.callTool({ name: "server_info", arguments: {} }));
      expect((info.projects as { items: object[] }).items[0]).toMatchObject(expected);
    } finally {
      await close();
    }
  }
}, 300_000);

test("B5: a refresh the watcher starts runs its compiler below the normal priority, where the system allows it", async () => {
  const root = projectOf();
  let measured: AnalysisMeasures | undefined;
  await analyze(root, { lowPriority: true, onMeasured: m => (measured = m) });
  expect(measured!.compiler.priority).toBe(constants.priority.PRIORITY_BELOW_NORMAL);
  await analyze(root, { onMeasured: m => (measured = m) });
  expect(measured!.compiler.priority).toBeUndefined();
}, 300_000);

test("B5: a project only checked against a revision is not loaded, and not watched", async () => {
  const root = projectOf(), seam = standIn();
  const first = open(root, undefined);
  const out = join(temp.path, "checked.model.json");
  const written = await first.session.export({ out, include: ALL_PARTS, analyzedAt });
  await first.close();
  const o = open(root, { watch: seam.watch });
  const answer = await o.session.export({ out, include: ALL_PARTS, unlessRevision: written.revision });
  expect(answer).toMatchObject({ unchanged: true, loaded: false });
  expect(o.state()?.state).toBe("checked");
  expect(seam.opened).toEqual([]);
}, 300_000);

test("B5: changes during a refresh give one more refresh after it, never two at a time", async () => {
  const root = projectOf(), seam = standIn();
  let isArmed = false;
  // The second change while the first refresh relates: after its snapshot was taken.
  const o = open(root, { quietMs: 20, watch: seam.watch }, (_, __, stage) => {
    if (!isArmed || stage !== "relate") return;
    isArmed = false;
    writeFileSync(join(root, "libs/b/src/main.ts"), workspace["libs/b/src/main.ts"].replace("price(1)", "price(6)"));
    seam.tell("libs/b/src/main.ts");
  });
  await modelOf(o.session);
  const analyses = current(o)!.analyses;
  o.states();
  isArmed = true;
  writeFileSync(join(root, "libs/a/src/util.ts"), workspace["libs/a/src/util.ts"].replace("return 1;", "return 6;"));
  seam.tell("libs/a/src/util.ts");
  await until(() => current(o)!.analyses === analyses + 2);
  expect(isArmed).toBe(false);
  const told = o.states();
  // One analysis after the other: each loading ends in a current before the next begins.
  let running = 0, most = 0;
  for (const s of told) {
    if (s.state === "loading" && s.stage === "waiting") most = Math.max(most, ++running);
    if (s.state === "current") running = 0;
  }
  expect(most).toBe(1);
  expect(await modelOf(o.session)).toBe(await fullModelOf(root));
}, 300_000);
