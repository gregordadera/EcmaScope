import { readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, expect, test } from "vitest";
import type { Analysis } from "../src/analysis.ts";
import { ALL_PARTS } from "../src/model/parts.ts";
import { analyze } from "../src/session/analyze.ts";
import { ProjectSession, type SessionHost, type SessionState } from "../src/session/session.ts";
import type { Taken } from "../src/session/stamp.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const analyzedAt = "2026-01-01T00:00:00.000Z";
let writes = 0;

/** Writes a file with a time that differs from every one before, also on a file system that counts in seconds. */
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

/** A session that looks at the inputs every time, and what it said of itself last. */
function sessionOf(root: string, worker?: string): { session: ProjectSession; state: () => SessionState | undefined; stop: () => void } {
  let last: SessionState | undefined;
  const host: SessionHost = { permit: () => Promise.resolve(() => {}), progress: () => {}, state: s => (last = s) };
  const stop = new AbortController();
  return { session: new ProjectSession(root, host, stop.signal, { freshMs: 0, ...(worker === undefined ? {} : { worker }) }), state: () => last, stop: () => stop.abort() };
}

/** The model a session gives now, with every part and a fixed time, as text. */
async function modelOf(session: ProjectSession, name: string): Promise<string> {
  const out = join(temp.path, `${name}.json`);
  await session.export({ out, include: ALL_PARTS, analyzedAt });
  const text = readFileSync(out, "utf8");
  rmSync(out);
  return text;
}

/** The model of a full analysis of the folder as it is now. */
async function fullModelOf(entry: string): Promise<string> {
  const { session, stop } = sessionOf(entry);
  try {
    return await modelOf(session, "full");
  } finally {
    stop();
  }
}

/** What an analysis did: `full`, `nothing`, or how many files were read again and how many programs related again. */
type Stage = "full" | "nothing" | { files: number; programs: number };

function stageOf(state: SessionState | undefined): Stage {
  if (state?.state !== "current") throw new Error(`the session is ${state?.state}`);
  const refreshed = state.refreshed;
  if (!refreshed) return "full";
  return refreshed.files === 0 && refreshed.programs === 0 ? "nothing" : refreshed;
}

interface Row {
  change: string;
  act: (root: string) => void;
  stage: Stage;
}

/**
 * Makes each change in a copy, one after the other, and after each compares the model of the refreshed session with that
 * of a full analysis, as text, and checks which stage ran: a refresh that always analysed in full would pass the first
 * check alone.
 */
async function check(files: Record<string, string>, name: string, rows: Row[], entry = ""): Promise<void> {
  const root = temp.project(files, name), at = join(root, entry);
  const { session, state, stop } = sessionOf(at);
  try {
    expect(await modelOf(session, name)).toBe(await fullModelOf(at));
    expect(stageOf(state())).toBe("full");
    for (const row of rows) {
      row.act(root);
      const refreshed = await modelOf(session, name);
      expect(stageOf(state()), row.change).toEqual(row.stage);
      expect(refreshed, row.change).toBe(await fullModelOf(at));
    }
  } finally {
    stop();
  }
}

/** Two packages, each its own program; b uses a by its name. */
const workspace = {
  ".git/HEAD": "",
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

test("refreshed = full: what a change costs, and the model is that of a full analysis", async () => {
  await check(workspace, "workspace", [
    { change: "body of a function", act: r => edit(r, "libs/a/src/util.ts", "return 1;", "return 2;"), stage: { files: 1, programs: 1 } },
    { change: "name of an exported function another package uses", act: r => edit(r, "libs/a/src/index.ts", "function price(", "function cost("), stage: { files: 1, programs: 2 } },
    { change: "file that both programs load", act: r => edit(r, "libs/a/src/index.ts", "return n * 2;", "return n * 3;"), stage: { files: 1, programs: 2 } },
    { change: "type a call in another file is resolved through", act: r => edit(r, "libs/a/src/shape.ts", "area(): number;", "size(): number;"), stage: { files: 1, programs: 2 } },
    { change: "file saved again unchanged", act: r => write(r, "libs/b/src/main.ts", workspace["libs/b/src/main.ts"]), stage: "nothing" },
    {
      change: "two changes without a query between",
      act: r => {
        edit(r, "libs/a/src/util.ts", "return 2;", "return 3;");
        edit(r, "libs/b/src/main.ts", "price(s.area())", "price(1)");
      },
      stage: { files: 2, programs: 2 },
    },
    { change: "new file", act: r => write(r, "libs/a/src/more.ts", "export const more = 1;\n"), stage: "full" },
    { change: "deleted file", act: r => rmSync(join(r, "libs/a/src/more.ts")), stage: "full" },
    { change: "tsconfig changed", act: r => edit(r, "libs/b/tsconfig.json", `"strict": true`, `"strict": false`), stage: "full" },
    { change: "package.json changed", act: r => edit(r, "libs/b/package.json", `"name": "b"`, `"name": "b", "version": "1.0.0"`), stage: "full" },
    { change: "a change after a full analysis", act: r => edit(r, "libs/a/src/local.ts", "body() + body()", "body()"), stage: { files: 1, programs: 1 } },
  ]);
}, 600_000);

test("a file outside the entry: nothing is read again; the names are followed again where the compiler loaded it", async () => {
  await check(workspace, "outside", [
    { change: "source of a package the entry imports", act: r => edit(r, "libs/a/src/index.ts", "function price(", "function cost("), stage: { files: 0, programs: 1 } },
    { change: "source of a package the entry does not import", act: r => edit(r, "libs/a/src/util.ts", "return 1;", "return 2;"), stage: "nothing" },
  ], "libs/b");
}, 300_000);

/** A component with its template in a file of its own, one that names it, and a package beside them: two programs. */
const angular = {
  ".git/HEAD": "",
  "package.json": `{ "name": "shop", "private": true, "workspaces": ["app", "lib"] }`,
  "app/package.json": `{ "name": "app", "dependencies": { "@angular/core": "22.0.0" } }`,
  "app/tsconfig.json": `{ "include": ["src"] }`,
  "app/src/cart.component.ts": [
    `import { Component } from "@angular/core";`,
    `@Component({ selector: "app-cart", templateUrl: "./cart.component.html" })`,
    `export class CartComponent { total = 0; clear() {} }`,
  ].join("\n"),
  "app/src/cart.component.html": "<p>{{ total }}</p>\n",
  "app/src/shop.component.ts": [
    `import { Component } from "@angular/core";`,
    `import { CartComponent } from "./cart.component";`,
    `@Component({ selector: "app-shop", template: "<app-cart></app-cart>", imports: [CartComponent] })`,
    `export class ShopComponent {}`,
  ].join("\n"),
  "lib/package.json": `{ "name": "lib" }`,
  "lib/tsconfig.json": `{ "include": ["src"] }`,
  "lib/src/sum.ts": "export function sum(a: number, b: number) { return a + b; }\n",
};

test("a template counts with its .ts file; a selector that changes is seen by every program", async () => {
  await check(angular, "angular", [
    { change: "template of a component", act: r => edit(r, "app/src/cart.component.html", "</p>\n", "</p>\n<button (click)=\"clear()\">x</button>\n"), stage: { files: 1, programs: 1 } },
    { change: "member of a component", act: r => edit(r, "app/src/cart.component.ts", "clear() {}", "clear() { this.total = 0; }"), stage: { files: 1, programs: 1 } },
    { change: "selector of a component", act: r => edit(r, "app/src/cart.component.ts", `selector: "app-cart"`, `selector: "app-basket"`), stage: { files: 1, programs: 2 } },
    { change: "file of the other package", act: r => edit(r, "lib/src/sum.ts", "a + b", "b + a"), stage: { files: 1, programs: 1 } },
  ]);
}, 300_000);

test("a .vue file is read again on its own", async () => {
  await check({
    "package.json": `{ "name": "p", "dependencies": { "vue": "3.5.0" } }`,
    "src/List.vue": `<script setup lang="ts">\nimport { total } from "./sum";\nfunction save() { return total(); }\n</script>\n\n<template>\n  <p @click="save">{{ total() }}</p>\n</template>\n`,
    "src/sum.ts": "export function total() { return 1; }\nexport function other() { return 2; }\n",
  }, "vue", [
    { change: "script of a .vue", act: r => edit(r, "src/List.vue", "return total();", "return total() + 1;"), stage: { files: 1, programs: 1 } },
    { change: "template of a .vue", act: r => edit(r, "src/List.vue", "{{ total() }}", "{{ total() + 1 }}"), stage: { files: 1, programs: 1 } },
  ]);
}, 300_000);

/**
 * The compiler process, unless a file in the root says to end it when it is asked to relate: `ended.flag` ends it with an
 * error, `memory.flag` as V8 ends a process out of memory. It lies in a folder .gitignore leaves out. It finds the flags from
 * where it runs: it may read the root by the path behind its links only (on macOS the temporary folder lies behind /var).
 */
const standIn = () => `
  import { existsSync, writeSync } from "node:fs";
  const flag = name => new URL("../" + name, import.meta.url);
  process.on("message", request => {
    if (request.type !== "relate") return;
    if (existsSync(flag("ended.flag"))) process.exit(3);
    if (existsSync(flag("memory.flag"))) { writeSync(2, "FATAL ERROR: JavaScript heap out of memory\\n"); process.exit(134); }
  });
  await import(${JSON.stringify(pathToFileURL(fileURLToPath(new URL("../src/compiler/worker.ts", import.meta.url))).href)});
`;

function withStandIn(name: string): { root: string; worker: string } {
  const root = temp.project({ ...workspace, ".gitignore": "stand-in/\n" }, name);
  temp.project({ "stand-in/worker.mjs": standIn() }, name);
  return { root, worker: join(root, "stand-in/worker.mjs") };
}

test("a compiler process that ends during a refresh: the call fails, the analysis before stays, and the next refresh starts from it", async () => {
  const { root, worker } = withStandIn("ended");
  const { session, state, stop } = sessionOf(root, worker);
  try {
    expect(await modelOf(session, "ended")).toBe(await fullModelOf(root));
    edit(root, "libs/a/src/util.ts", "return 1;", "return 2;");
    writeFileSync(join(root, "ended.flag"), "");
    await expect(modelOf(session, "ended")).rejects.toThrow(/ended early/);
    rmSync(join(root, "ended.flag"));
    edit(root, "libs/a/src/local.ts", "body() + body()", "body()");
    const model = await modelOf(session, "ended");
    expect(stageOf(state())).toEqual({ files: 2, programs: 1 });
    expect(model).toBe(await fullModelOf(root));
  } finally {
    stop();
  }
}, 300_000);

test("out of memory during a refresh: the programs related again lose their relations and say so, the others keep theirs", async () => {
  const { root, worker } = withStandIn("memory");
  const { session, state, stop } = sessionOf(root, worker);
  try {
    await modelOf(session, "memory");
    edit(root, "libs/a/src/util.ts", "return 1;", "return 2;");
    writeFileSync(join(root, "memory.flag"), "");
    const model = JSON.parse(await modelOf(session, "memory")) as { warnings: string[] };
    expect(stageOf(state())).toEqual({ files: 1, programs: 1 });
    const missing = model.warnings.find(w => w.includes("too much for the compiler"));
    expect(missing).toContain("libs/a/src/util.ts");
    expect(missing).not.toContain("libs/b/");
    rmSync(join(root, "memory.flag"));
    edit(root, "libs/a/src/util.ts", "return 2;", "return 3;");
    expect(await modelOf(session, "memory")).toBe(await fullModelOf(root));
  } finally {
    stop();
  }
}, 300_000);

test("a refresh that is ended leaves the analysis before as it was", async () => {
  const root = temp.project(workspace, "abort");
  let taken: Taken | undefined;
  const analysis: Analysis = await analyze(root, { onProject: (_, inputs) => (taken = inputs) });
  const before = { analysis, taken: taken! };
  const text = () => JSON.stringify(before, (_, value: unknown) => (value instanceof Map ? [...value.entries()] : value));
  const was = text();
  edit(root, "libs/a/src/index.ts", "return n * 2;", "return n * 3;");
  const stop = new AbortController();
  await expect(analyze(root, { before, signal: stop.signal, onProgress: (_, __, stage) => { if (stage === "relate") stop.abort(); } })).rejects.toThrow();
  expect(text()).toBe(was);
}, 300_000);
