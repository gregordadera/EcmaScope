import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { CACHE_DRAFT_MS, CACHE_MB, CACHE_UNUSED_MS } from "../src/limits.ts";
import { analyze } from "../src/session/analyze.ts";
import { Store, type Saved, type StoreKey } from "../src/session/store.ts";
import { answerOf, newClient } from "./mcp.ts";
import { TempFolder } from "./temp.ts";

/** The size of the store as a whole: its limit, tidying, and `ecmascope cache`. */

const temp = new TempFolder();
afterAll(() => temp.remove());
const root = fileURLToPath(new URL("..", import.meta.url));
const shop = join(root, "test", "fixtures", "shop");

let saved: Saved;
beforeAll(async () => {
  let taken: Saved["taken"] | undefined;
  const analysis = await analyze(shop, { onProject: (_, inputs) => { taken = inputs; } });
  saved = { analysis, taken: taken!, takenAt: 1_797_000_000_000, stamp: "sha256:0123", revision: "r2:0123-4567", analyzedAt: "2026-12-17T10:00:00.000Z" };
});

let folders = 0;
const folderOf = () => join(temp.path, `cache${folders++}`);
/** A key of its own for each name: as if each were another project. */
const keyFor = (store: Store, name: string): StoreKey => store.keyOf(join(shop, name), saved.analysis.project.top);
const DAY = 24 * 60 * 60_000;

/** Stores under these names, then makes each last used so many days ago (each write tidies), and gives their files. */
async function stored(store: Store, ages: Record<string, number>): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of Object.keys(ages)) {
    const key = keyFor(store, name);
    expect((await store.write(key, saved)).bytes).toBeGreaterThan(0);
    files[name] = join(store.folder, key.name);
  }
  for (const [name, days] of Object.entries(ages)) {
    const at = new Date(Date.now() - days * DAY);
    utimesSync(files[name]!, at, at);
  }
  return files;
}

const sizeOf = async (folder: string) => {
  const probe = new Store({ folder, megabytes: 1024 });
  await probe.write(keyFor(probe, "probe"), saved);
  return statSync(join(folder, keyFor(probe, "probe").name)).size;
};

test("the limit is 1 GB, and nothing stays unused longer than 30 days; a draft an hour", () => {
  expect([CACHE_MB, CACHE_UNUSED_MS / DAY, CACHE_DRAFT_MS / 60_000]).toEqual([1024, 30, 60]);
});

test("the limit deletes the oldest first", async () => {
  const folder = folderOf(), size = await sizeOf(folder);
  const files = await stored(new Store({ folder, megabytes: 1024 }), { a: 3, b: 1, c: 2 });
  expect(Object.values(files).filter(f => existsSync(f)).length).toBe(3);
  // Room for three of the four, the probe among them.
  const { removed } = await new Store({ folder, megabytes: (size * 3.5) / 2 ** 20 }).tidy();
  expect(removed).toBe(1);
  expect([existsSync(files.a!), existsSync(files.b!), existsSync(files.c!)]).toEqual([false, true, true]);
});

test("a store that is read counts as used", async () => {
  const folder = folderOf(), size = await sizeOf(folder);
  const store = new Store({ folder, megabytes: 1024 });
  const files = await stored(store, { old: 5, newer: 1 });
  // The probe is the newest; reading the oldest makes it newer than both.
  expect((await store.read(keyFor(store, "old"))).value).toBeDefined();
  await new Store({ folder, megabytes: (size * 2.5) / 2 ** 20 }).tidy();
  expect([existsSync(files.old!), existsSync(files.newer!)]).toEqual([true, false]);
});

test("unused for 30 days, a store goes; a draft after an hour; what is not the store's stays", async () => {
  const folder = folderOf();
  const store = new Store({ folder, megabytes: 1024 });
  const files = await stored(store, { stale: 31, recent: 29 });
  const draft = join(folder, `${"0".repeat(32)}.123.abcdef01.draft`), young = join(folder, `${"1".repeat(32)}.123.abcdef01.draft`);
  writeFileSync(draft, readFileSync(files.recent!));
  writeFileSync(young, readFileSync(files.recent!));
  const old = new Date(Date.now() - 2 * 60 * 60_000);
  utimesSync(draft, old, old);
  // Another program's files, old as they may be.
  const foreign = [join(folder, "readme.txt"), join(folder, "f".repeat(32))];
  for (const f of foreign) {
    writeFileSync(f, "x".repeat(200));
    utimesSync(f, new Date(0), new Date(0));
  }
  mkdirSync(join(folder, "a folder"));
  expect((await store.tidy()).removed).toBe(2);
  expect([existsSync(files.stale!), existsSync(files.recent!), existsSync(draft), existsSync(young), ...foreign.map(existsSync)]).toEqual([false, true, false, true, true, true]);
});

test("each write tidies the folder", async () => {
  const folder = folderOf();
  const store = new Store({ folder, megabytes: 1024 });
  const files = await stored(store, { stale: 40 });
  await store.write(keyFor(store, "next"), saved);
  expect(existsSync(files.stale!)).toBe(false);
});

// ---- on the command line ----

const ecmascope = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [join(root, "src", "cli", "main.ts"), ...args], { cwd, encoding: "utf8" });

test("ecmascope cache shows the folder and what is in it; clear deletes the store's files only", async () => {
  const folder = folderOf();
  const store = new Store({ folder, megabytes: 1024 });
  await stored(store, { a: 0, b: 0 });
  writeFileSync(join(folder, "notes.txt"), "mine");
  writeFileSync(join(folder, "e".repeat(32)), "x".repeat(200));
  const shown = ecmascope(temp.path, "cache", "--cache-dir", folder);
  expect([shown.status, shown.stderr]).toEqual([0, ""]);
  expect(shown.stdout).toMatch(new RegExp(`^${escape(folder)}\\n2 stored analyses, \\d+(\\.\\d+)? MB of 1024 MB\\n$`));
  const cleared = ecmascope(temp.path, "cache", "clear", "--cache-dir", folder);
  expect([cleared.status, cleared.stdout, cleared.stderr]).toEqual([0, `Deleted 2 stored analyses from ${folder}\n`, ""]);
  expect(readdirSync(folder).sort()).toEqual(["e".repeat(32), "notes.txt"]);
  expect(ecmascope(temp.path, "cache", "--cache-dir", folder).stdout).toMatch(/\n0 stored analyses, 0 MB of 1024 MB\n$/);
});

test("ecmascope cache of a folder that is not there yet", () => {
  const folder = folderOf();
  const shown = ecmascope(temp.path, "cache", "--cache-dir", folder, "--cache-mb", "50");
  expect([shown.status, shown.stdout]).toEqual([0, `${folder}\n0 stored analyses, 0 MB of 50 MB\n`]);
  expect(ecmascope(temp.path, "cache", "clear", "--cache-dir", folder).stdout).toBe(`Deleted 0 stored analyses from ${folder}\n`);
  expect(existsSync(folder)).toBe(false);
});

test("--no-cache reads and writes nothing: the folder stays empty", () => {
  const folder = folderOf(), place = folderOf();
  mkdirSync(folder);
  mkdirSync(place);
  const { status } = ecmascope(place, "export", shop, "--no-cache", "--cache-dir", folder);
  expect(status).toBe(0);
  expect(readdirSync(folder)).toEqual([]);
});

test("export keeps what it analysed in the cache folder; ecmascope cache counts it", () => {
  const folder = folderOf(), place = folderOf();
  mkdirSync(place);
  expect(ecmascope(place, "export", shop, "--cache-dir", folder).status).toBe(0);
  expect(readdirSync(folder).filter(name => /^[0-9a-f]{32}$/.test(name))).toHaveLength(1);
  expect(ecmascope(place, "cache", "--cache-dir", folder).stdout).toMatch(/\n1 stored analysis, [\d.]+ MB of 1024 MB\n$/);
});

test("a server started anew answers from what the one before kept, and server_info says so", async () => {
  const folder = folderOf(), out = join(folderOf(), "shop.model.json");
  const project = (info: Record<string, unknown>) => (info.projects as { items: Record<string, unknown>[] }).items[0];
  const first = await newClient(["--cache-dir", folder]);
  try {
    answerOf(await first.client.callTool({ name: "export_model", arguments: { sessionId: shop, outputPath: out } }));
    let info = answerOf(await first.client.callTool({ name: "server_info", arguments: {} }));
    expect(info.cache).toEqual({ folder, megabytes: CACHE_MB, enabled: true });
    // Written once the call is answered, beside the next calls.
    for (let i = 0; i < 600 && (project(info)?.saving !== false || !existsSync(folder)); i++) {
      await new Promise(done => setTimeout(done, 100));
      info = answerOf(await first.client.callTool({ name: "server_info", arguments: {} }));
    }
    expect(project(info)).toMatchObject({ state: "current", restored: false, saving: false, analyses: 1 });
    expect(project(info)).not.toHaveProperty("savedNote");
  } finally {
    await first.close();
  }
  const again = await newClient(["--cache-dir", folder]);
  try {
    answerOf(await again.client.callTool({ name: "export_model", arguments: { sessionId: shop, outputPath: out } }));
    const info = answerOf(await again.client.callTool({ name: "server_info", arguments: {} }));
    expect(project(info)).toMatchObject({ state: "current", restored: true, analyses: 0 });
  } finally {
    await again.close();
  }
}, 300_000);

test("ecmascope mcp --no-cache says so in server_info", async () => {
  const { client, close } = await newClient(["--no-cache"]);
  try {
    expect(answerOf(await client.callTool({ name: "server_info", arguments: {} })).cache).toMatchObject({ enabled: false, megabytes: CACHE_MB });
  } finally {
    await close();
  }
});

test("wrong cache options end with 2", () => {
  for (const args of [
    ["cache", "--cache-dir", "relative/folder"], ["cache", "--cache-mb", "0"], ["cache", "--cache-mb", "much"], ["cache", "empty"],
    ["cache", "--no-cache"], ["cache", "clear", "--out", "x.json"], ["export", shop, "--cache-dir", "cache"], ["mcp", "--cache-mb", "-1"],
  ]) {
    const { status, stderr } = ecmascope(temp.path, ...args);
    expect([args, status, stderr]).toEqual([args, 2, expect.stringMatching(/^ecmascope: [^]*\nRun ecmascope --help/) as string]);
  }
});

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
