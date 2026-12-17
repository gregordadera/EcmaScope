import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { ALL_PARTS } from "../src/model/parts.ts";
import { ProjectSession, type SessionHost, type SessionState, type ProjectStatus } from "../src/session/session.ts";
import { Store } from "../src/session/store.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const analyzedAt = "2026-01-01T00:00:00.000Z";

/** Two packages, each its own program; b uses a by its name (as in test/refresh.test.ts). */
const workspace = {
  ".git/HEAD": "",
  ".gitignore": "stand-in/\n",
  "package.json": `{ "name": "w", "private": true, "workspaces": ["libs/*"] }`,
  "libs/a/package.json": `{ "name": "a", "main": "./dist/index.js" }`,
  "libs/a/tsconfig.json": `{ "compilerOptions": { "strict": true }, "include": ["src"] }`,
  "libs/a/src/index.ts": `export { type Shape } from "./shape";\nexport function price(n: number): number {\n  return n * 2;\n}\n`,
  "libs/a/src/shape.ts": `export interface Shape {\n  area(): number;\n}\n`,
  "libs/a/src/util.ts": `export function body(): number {\n  return 1;\n}\n`,
  "libs/a/src/local.ts": `import { body } from "./util";\nexport function twice(): number {\n  return body() + body();\n}\n`,
  "libs/b/package.json": `{ "name": "b" }`,
  "libs/b/tsconfig.json": `{ "compilerOptions": { "strict": true }, "include": ["src"] }`,
  "libs/b/src/main.ts": `import { price, type Shape } from "a";\nexport function total(s: Shape): number {\n  return price(s.area());\n}\n`,
};

/** A project whose files are an hour old: none of them changed just before a snapshot. */
function projectOf(name: string): string {
  const root = temp.project(workspace, name);
  const hourAgo = new Date(Date.now() - 3_600_000);
  for (const path of Object.keys(workspace)) utimesSync(join(root, path), hourAgo, hourAgo);
  return root;
}

/** A program in the place of the compiler's that ends at once: a session that starts it fails. */
function failing(root: string): string {
  temp.project({ "stand-in/fail.mjs": "process.exit(3);\n" }, root.slice(temp.path.length + 1));
  return join(root, "stand-in/fail.mjs");
}

let writes = 0;

/** Writes a file with a time that differs from every one before. */
function write(root: string, path: string, text: string): void {
  writeFileSync(join(root, path), text);
  const later = new Date(Date.now() + 5000 * ++writes);
  utimesSync(join(root, path), later, later);
}

const edit = (root: string, path: string, from: string, to: string) => {
  const text = readFileSync(join(root, path), "utf8");
  expect(text, `${path} holds ${from}`).toContain(from);
  write(root, path, text.replace(from, to));
};

interface Opened {
  session: ProjectSession;
  state: () => SessionState | undefined;
  status: () => ProjectStatus | undefined;
  /** Ends the session as the thread does: `save` when the project is let go, not when the server ends. */
  close: (save: boolean) => Promise<void>;
}

/** A session on `entry` with a store in `folder`, as a server started anew has it. */
function open(entry: string, folder: string | undefined, worker?: string): Opened {
  let state: SessionState | undefined, status: ProjectStatus | undefined;
  const host: SessionHost = { permit: () => Promise.resolve(() => {}), progress: () => {}, state: s => (state = s), status: s => (status = s) };
  const stop = new AbortController();
  const session = new ProjectSession(entry, host, stop.signal, {
    freshMs: 0, ...(worker === undefined ? {} : { worker }), ...(folder === undefined ? {} : { store: new Store({ folder, megabytes: 1024 }) }),
  });
  return {
    session, state: () => state, status: () => status,
    close: async save => {
      stop.abort();
      await session.close(save);
    },
  };
}

async function modelOf(session: ProjectSession, name: string): Promise<string> {
  const out = join(temp.path, `${name}.json`);
  await session.export({ out, include: ALL_PARTS, analyzedAt });
  const text = readFileSync(out, "utf8");
  rmSync(out);
  return text;
}

/** The model of a full analysis, without any store. */
async function fullModelOf(entry: string): Promise<string> {
  const { session, close } = open(entry, undefined);
  try {
    return await modelOf(session, "full");
  } finally {
    await close(false);
  }
}

/** What an analysis did: `full`, `nothing`, how many files and programs a refresh did again, or `restored` without any. */
function stageOf(state: SessionState | undefined): unknown {
  if (state?.state !== "current") throw new Error(`the session is ${state?.state}`);
  const refreshed = state.refreshed;
  if (refreshed) return refreshed.files === 0 && refreshed.programs === 0 ? "nothing" : refreshed;
  return state.analyses === 0 ? "restored" : "full";
}

const storeFiles = (folder: string) => readdirSync(folder).filter(name => /^[0-9a-f]{32}$/.test(name));

test("started anew = full: the model is that of a full analysis, and no compiler is started for it", async () => {
  const root = projectOf("restart"), folder = join(temp.path, "cache-restart");
  const full = await fullModelOf(root);
  const first = open(root, folder);
  expect(await modelOf(first.session, "first")).toBe(full);
  await first.close(true);
  expect(storeFiles(folder)).toHaveLength(1);

  const again = open(root, folder, failing(root));
  try {
    expect(await modelOf(again.session, "again")).toBe(full);
    expect(stageOf(again.state())).toBe("restored");
    expect(again.status()).toEqual({ restored: true, saving: false, watching: false });
  } finally {
    await again.close(false);
  }
}, 300_000);

test("changed while no server ran: the stored analysis is what the refresh starts from, and the model is that of a full analysis", async () => {
  const root = projectOf("between"), folder = join(temp.path, "cache-between");
  const rows: { change: string; act: () => void; stage: unknown }[] = [
    { change: "body of a function", act: () => edit(root, "libs/a/src/util.ts", "return 1;", "return 2;"), stage: { files: 1, programs: 1 } },
    { change: "name of an exported function another package uses", act: () => edit(root, "libs/a/src/index.ts", "function price(", "function cost("), stage: { files: 1, programs: 2 } },
    { change: "file saved again unchanged", act: () => write(root, "libs/b/src/main.ts", workspace["libs/b/src/main.ts"]), stage: "nothing" },
    {
      change: "two changes", act: () => {
        edit(root, "libs/a/src/util.ts", "return 2;", "return 3;");
        edit(root, "libs/b/src/main.ts", "price(s.area())", "price(1)");
      },
      stage: { files: 2, programs: 2 },
    },
    { change: "new file", act: () => write(root, "libs/a/src/more.ts", "export const more = 1;\n"), stage: "full" },
    { change: "deleted file", act: () => rmSync(join(root, "libs/a/src/more.ts")), stage: "full" },
    { change: "tsconfig changed", act: () => edit(root, "libs/b/tsconfig.json", `"strict": true`, `"strict": false`), stage: "full" },
    { change: "nothing", act: () => {}, stage: "restored" },
  ];
  const first = open(root, folder);
  await modelOf(first.session, "between");
  await first.close(true);
  for (const row of rows) {
    row.act();
    const next = open(root, folder);
    try {
      const model = await modelOf(next.session, "between");
      expect(stageOf(next.state()), row.change).toEqual(row.stage);
      expect(model, row.change).toBe(await fullModelOf(root));
    } finally {
      await next.close(true);
    }
  }
}, 600_000);

test("unlessRevision after a start: the head of the store answers, without the body and without a compiler", async () => {
  const root = projectOf("unless"), folder = join(temp.path, "cache-unless");
  const out = join(temp.path, "unless.model.json");
  const first = open(root, folder);
  const written = await first.session.export({ out, include: ALL_PARTS, analyzedAt });
  await first.close(true);
  expect("revision" in written && !("unchanged" in written)).toBe(true);

  const again = open(root, folder, failing(root));
  try {
    expect(await again.session.export({ out, include: ALL_PARTS, unlessRevision: written.revision })).toEqual({
      outputPath: out, revision: written.revision, parts: [...ALL_PARTS], unchanged: true, loaded: false,
    });
    expect(again.state()?.state).toBe("checked");
  } finally {
    await again.close(false);
  }
}, 300_000);

test("a file changed just before the snapshot, to the same size and the same time, is told by its content", async () => {
  const root = projectOf("racy"), folder = join(temp.path, "cache-racy");
  // A time after the snapshot is taken: the content can change again within it.
  const soon = new Date(Date.now() + 60_000);
  utimesSync(join(root, "libs/a/src/util.ts"), soon, soon);
  const first = open(root, folder);
  await modelOf(first.session, "racy");
  await first.close(true);
  writeFileSync(join(root, "libs/a/src/util.ts"), workspace["libs/a/src/util.ts"].replace("return 1;", "return 7;"));
  utimesSync(join(root, "libs/a/src/util.ts"), soon, soon);

  const again = open(root, folder);
  try {
    expect(await modelOf(again.session, "racy")).toBe(await fullModelOf(root));
    expect(stageOf(again.state())).toEqual({ files: 1, programs: 1 });
  } finally {
    await again.close(false);
  }
}, 300_000);

test("a broken store: a full analysis, the right answer, and restoredNote says why", async () => {
  const root = projectOf("broken"), folder = join(temp.path, "cache-broken");
  const first = open(root, folder);
  const full = await modelOf(first.session, "broken");
  await first.close(true);
  const [name] = storeFiles(folder);
  const file = join(folder, name!), bytes = readFileSync(file);
  bytes.writeUInt8(bytes.readUInt8(bytes.length - 10) ^ 0xff, bytes.length - 10);
  writeFileSync(file, bytes);

  const again = open(root, folder);
  try {
    expect(await modelOf(again.session, "broken")).toBe(full);
    expect(stageOf(again.state())).toBe("full");
    expect(again.status()?.restoredNote).toMatch(/^The stored analysis was set aside, as its body does not match its checksum; it is analysed anew\.$/);
    expect(again.status()?.restored).toBe(false);
  } finally {
    await again.close(true);
  }
  // Written anew after the full analysis.
  expect(storeFiles(folder)).toHaveLength(1);
  const fixed = open(root, folder, failing(root));
  try {
    expect(await modelOf(fixed.session, "broken")).toBe(full);
  } finally {
    await fixed.close(false);
  }
}, 300_000);

test("without a stamp nothing is stored: a node_modules without a known mark tells nothing of what is installed", async () => {
  const root = projectOf("unmarked"), folder = join(temp.path, "cache-unmarked");
  temp.project({ "node_modules/left/index.js": "" }, "unmarked");
  const first = open(root, folder);
  try {
    await modelOf(first.session, "unmarked");
  } finally {
    await first.close(true);
  }
  expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
}, 300_000);
