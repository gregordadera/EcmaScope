import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, expect, test } from "vitest";
import { defaultKind, Watcher, type FolderWatcher, type Watch, type Watched, type WatchOptions } from "../src/session/watch.ts";
import { TempFolder } from "./temp.ts";

/**
 * The watcher alone, with a stand-in for "look at the inputs and refresh": what it sifts, how it waits, how it ends.
 * Its work with a session is tested in test/watch-session.test.ts.
 */

const temp = new TempFolder();
afterAll(() => temp.remove());
const watchers: Watcher[] = [];
afterEach(() => {
  for (const w of watchers.splice(0)) w.close();
});

const FILES = {
  "package.json": `{ "name": "app" }`,
  "tsconfig.json": "{}",
  "src/a.ts": "export const a = 1;",
  "src/deep/b.ts": "export const b = 1;",
  "docs/readme.md": "# app",
  "dist/old.js": "var a = 1;",
};
/** What a snapshot of that project holds. */
const WATCHED: Watched = {
  inputs: ["package.json", "tsconfig.json", "src/a.ts", "src/deep/b.ts", "node_modules", "node_modules/.package-lock.json", "node_modules/.pnpm/lock.yaml", "package-lock.json"],
  outputs: ["dist"],
};

let projects = 0;
const projectOf = (files: Record<string, string> = FILES) => temp.project(files, `p${projects++}`);

/** A watcher with a counting stand-in for the refresh. */
function watcherOf(top: string, options: Partial<WatchOptions> = {}) {
  const seen = { changes: 0, running: 0, mostAtOnce: 0, ended: [] as string[] };
  const watcher = new Watcher({
    top, watched: WATCHED, quietMs: 200,
    onChange: async () => {
      seen.changes++;
      seen.mostAtOnce = Math.max(seen.mostAtOnce, ++seen.running);
      await sleep(10);
      seen.running--;
    },
    onEnd: note => seen.ended.push(note),
    ...options,
  });
  watchers.push(watcher);
  return { watcher, seen };
}

/** A stand-in for fs.watch: it hands out the listeners, and can fail. */
function fakeWatch(fail?: (folder: string) => string | undefined) {
  const listeners = new Map<string, (name: string | undefined) => void>(), closed: string[] = [];
  const watch: Watch = (folder, _, listener) => {
    const code = fail?.(folder);
    if (code !== undefined) throw Object.assign(new Error(code), { code });
    listeners.set(folder, listener);
    return { close: () => closed.push(folder), on: () => {} } satisfies FolderWatcher;
  };
  return { watch, listeners, closed };
}

/** Waits until `done` holds, or so long. */
async function until(done: () => boolean, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(20);
}

const watchHandles = () => process.getActiveResourcesInfo().filter(r => r === "FSEventWrap").length;
/** Watchers open beyond `before`, once those that were closed are gone: a handle closes in a later turn of the loop. */
async function openSince(before: number, expected: number): Promise<number> {
  await until(() => watchHandles() - before === expected, 2000);
  return watchHandles() - before;
}

test("Windows and macOS watch recursively, other systems folder by folder", () => {
  expect([defaultKind("win32"), defaultKind("darwin"), defaultKind("linux"), defaultKind("freebsd")]).toEqual(["recursive", "recursive", "folders", "folders"]);
});

test("what counts: inputs, the files the walk reads and settings in folders with inputs, new folders there, nothing in node_modules, .git or outputs", () => {
  const top = projectOf();
  mkdirSync(join(top, "src", "new"));
  const { watcher } = watcherOf(top, { watch: fakeWatch().watch });
  const counts = (path: string) => watcher.counts(path);
  expect(["src/a.ts", "package.json", "node_modules", "node_modules/.package-lock.json", "node_modules/.pnpm/lock.yaml", "src", "src/deep"].filter(p => !counts(p))).toEqual([]);
  // New files the walk would read, and settings, in a folder with inputs; a folder that came.
  expect(["src/c.ts", "src/c.tsx", "src/c.mjs", "src/c.d.ts", "src/page.html", "src/app.vue", "src/tsconfig.app.json", "src/.gitignore", "src/package.json", "src/new"].filter(p => !counts(p))).toEqual([]);
  // What never counts.
  expect([
    "src/notes.md", "src/a.ts.tmp~", "src/.DS_Store", "node_modules/lib/index.js", "node_modules/lib", "node_modules/.pnpm/lib@1/index.js",
    ".git/index", ".git/HEAD", "src/.git/config", "dist/new.js", "dist", "docs/c.ts", "docs/package.json", ".next/server/page.js", ".next",
  ].filter(counts)).toEqual([]);
});

test("events that come quickly are looked at once, after a quiet time", async () => {
  const { watch, listeners } = fakeWatch();
  // A second of quiet: a busy machine can take long for a pause of 5 ms.
  const { seen } = watcherOf(projectOf(), { watch, quietMs: 1000 });
  const hear = [...listeners.values()][0]!;
  for (let i = 0; i < 50; i++) {
    hear("src/a.ts");
    await sleep(5);
  }
  expect(seen.changes).toBe(0);
  await until(() => seen.changes > 0);
  await sleep(1200);
  expect(seen.changes).toBe(1);
});

test("an event without a name is looked at", async () => {
  const { watch, listeners } = fakeWatch();
  const { seen } = watcherOf(projectOf(), { watch });
  [...listeners.values()][0]!(undefined);
  await until(() => seen.changes > 0);
  expect(seen.changes).toBe(1);
});

test("events that do not count are not looked at", async () => {
  const { watch, listeners } = fakeWatch();
  const { seen, watcher } = watcherOf(projectOf(), { watch });
  const hear = [...listeners.values()][0]!;
  for (const name of ["node_modules\\lib\\index.js", ".git\\index", "dist\\new.js", "docs\\c.ts", "src\\notes.md"]) hear(name);
  await sleep(500);
  expect([seen.changes, watcher.heard]).toEqual([0, 5]);
});

test("events while a look runs give one more look afterwards, never two at a time", async () => {
  const { watch, listeners } = fakeWatch();
  let release: () => void = () => {};
  const seen = { changes: 0, running: 0, mostAtOnce: 0 };
  const watcher = new Watcher({
    top: projectOf(), watched: WATCHED, quietMs: 50, watch,
    onChange: async () => {
      seen.changes++;
      seen.mostAtOnce = Math.max(seen.mostAtOnce, ++seen.running);
      if (seen.changes === 1) await new Promise<void>(r => { release = r; });
      seen.running--;
    },
  });
  watchers.push(watcher);
  const hear = [...listeners.values()][0]!;
  hear("src/a.ts");
  await until(() => seen.changes === 1);
  // While the first look runs, more come, and their quiet time passes.
  for (let i = 0; i < 5; i++) {
    hear("src/a.ts");
    await sleep(100);
  }
  expect(seen.changes).toBe(1);
  release();
  await until(() => seen.changes === 2);
  await sleep(300);
  expect([seen.changes, seen.mostAtOnce]).toEqual([2, 1]);
});

test("a file changed in place, and one saved by renaming over it, are seen", async () => {
  const top = projectOf();
  const { seen } = watcherOf(top);
  await sleep(100);
  writeFileSync(join(top, "src", "a.ts"), "export const a = 2;");
  await until(() => seen.changes === 1);
  expect(seen.changes).toBe(1);
  // As editors save: a draft beside the file, renamed over it.
  writeFileSync(join(top, "src", "a.ts.tmp~"), "export const a = 3;");
  renameSync(join(top, "src", "a.ts.tmp~"), join(top, "src", "a.ts"));
  await until(() => seen.changes === 2);
  expect(seen.changes).toBe(2);
});

test("writing only in node_modules, .git and an output folder is not looked at", async () => {
  const top = projectOf({ ...FILES, "node_modules/lib/package.json": "{}", ".git/HEAD": "ref" });
  const { seen, watcher } = watcherOf(top);
  await sleep(100);
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(top, "node_modules", "lib", `f${i}.js`), "x");
    writeFileSync(join(top, ".git", `o${i}`), "x");
    writeFileSync(join(top, "dist", `d${i}.js`), "x");
  }
  await sleep(800);
  // Windows may lose them all in one event without a name: that one is looked at (konzept/08, 2.4).
  expect(seen.changes).toBeLessThanOrEqual(watcher.heard > 0 ? 1 : 0);
  // Folder by folder, none of these folders is watched at all.
  if (watcher.kind === "recursive") expect(watcher.heard).toBeGreaterThan(0);
});

test("2,000 files written quickly are looked at once", async () => {
  const top = projectOf();
  const { seen } = watcherOf(top, { quietMs: 1000 });
  await sleep(100);
  for (let i = 0; i < 2000; i++) writeFileSync(join(top, "src", `f${i % 100}.ts`), `export const f = ${i};`);
  await until(() => seen.changes > 0);
  await sleep(1500);
  expect(seen.changes).toBe(1);
}, 30_000);

test("the top deleted: the watcher ends, with no storm", async () => {
  const top = projectOf();
  const { watcher, seen } = watcherOf(top);
  await sleep(100);
  rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await until(() => !watcher.watching);
  await sleep(300);
  expect([watcher.watching, watcher.note, seen.ended], `events heard: ${watcher.heard}`).toEqual([false, "The folder of the project is gone.", ["The folder of the project is gone."]]);
  expect(watcher.heard).toBeLessThanOrEqual(100);
  expect(seen.changes).toBe(0);
});

test("the top gone, and one event that names no input: the watcher looks once it is quiet, and ends (macOS can report a deleted tree so)", async () => {
  const top = projectOf();
  const { watch, listeners } = fakeWatch();
  const { watcher, seen } = watcherOf(top, { watch });
  rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  for (const listener of listeners.values()) listener("docs/readme.md");
  expect(watcher.watching).toBe(true);
  await until(() => !watcher.watching);
  expect([watcher.watching, watcher.note, seen.changes]).toEqual([false, "The folder of the project is gone.", 0]);
});

test("events that do not count while the top is there: one look at the top at most per quiet time, and nothing is refreshed", async () => {
  const top = projectOf();
  const { watch, listeners } = fakeWatch();
  const { watcher, seen } = watcherOf(top, { watch });
  for (let i = 0; i < 1000; i++) for (const listener of listeners.values()) listener(`docs/n${i}.md`);
  await sleep(500);
  expect([watcher.watching, seen.changes, seen.ended]).toEqual([true, 0, []]);
});

test("folder by folder, as on Linux: a new folder with a source is watched once the inputs are taken anew", async () => {
  const top = projectOf();
  // Those of the tests before are closed by now.
  const handles = await openSince(0, 0);
  const { watcher, seen } = watcherOf(top, { kind: "folders" });
  // The top, src and src/deep; node_modules is not there.
  expect(await openSince(handles, 3)).toBe(3);
  await sleep(100);
  mkdirSync(join(top, "src", "more"));
  writeFileSync(join(top, "src", "more", "c.ts"), "export const c = 1;");
  await until(() => seen.changes === 1);
  expect(seen.changes).toBe(1);
  watcher.update({ ...WATCHED, inputs: [...WATCHED.inputs, "src/more/c.ts"] });
  expect(await openSince(handles, 4)).toBe(4);
  await sleep(100);
  writeFileSync(join(top, "src", "more", "c.ts"), "export const c = 2;");
  await until(() => seen.changes === 2);
  expect(seen.changes).toBe(2);
  // A folder that lost its inputs is let go.
  watcher.update(WATCHED);
  expect(await openSince(handles, 3)).toBe(3);
});

test("no more watchers allowed (ENOSPC): all are closed, and the note says why", () => {
  const { watch, closed } = fakeWatch(folder => (folder.endsWith("deep") ? "ENOSPC" : undefined));
  const { watcher, seen } = watcherOf(projectOf(), { kind: "folders", watch });
  expect([watcher.watching, watcher.note]).toEqual([false, "The system allows no more watchers here (ENOSPC): changes are found when a question comes."]);
  expect(seen.ended).toEqual([watcher.note]);
  expect(closed.length).toBe(2);
});

test("an error of a watcher ends watching, with a note", () => {
  let fail: (e: Error) => void = () => {};
  const watch: Watch = () => ({ close: () => {}, on: (_, listener) => { fail = listener; } });
  const { watcher } = watcherOf(projectOf(), { watch });
  fail(Object.assign(new Error("gone"), { code: "EPERM" }));
  expect([watcher.watching, watcher.note]).toEqual([false, "Watching failed (EPERM): changes are found when a question comes."]);
});

test("closed, no watcher is left open, and nothing is looked at any more", async () => {
  for (const w of watchers.splice(0)) w.close();
  await openSince(0, 0);
  const top = projectOf();
  const a = watcherOf(top), b = watcherOf(top, { kind: "folders" });
  // Folder by folder: the top, src and src/deep. Recursive: one on Windows and macOS (Linux uses the other way by default).
  const expected = (a.watcher.kind === "recursive" ? 1 : 3) + 3;
  expect(await openSince(0, expected)).toBe(expected);
  a.watcher.close();
  b.watcher.close();
  expect(await openSince(0, 0)).toBe(0);
  writeFileSync(join(top, "src", "a.ts"), "export const a = 5;");
  await sleep(500);
  expect([a.seen.changes, b.seen.changes]).toEqual([0, 0]);
});
