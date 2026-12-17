import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { MAX_BYTES } from "../src/limits.ts";
import type { Model } from "../src/model/model.ts";
import { writeModel } from "../src/model/write.ts";
import { TempFolder } from "./temp.ts";

let temp: TempFolder, folder: string;
beforeEach(() => { temp = new TempFolder(); folder = temp.path; });
afterEach(() => temp.remove());
const project = (files: Record<string, string>, name?: string) => temp.project(files, name);

const ids = (model: Model) => [...model.types, ...model.members].map(x => x.id);
const about = (model: Model, word: RegExp) => model.warnings.filter(w => word.test(w));

test("reads what people wrote and says what is missing", async () => {
  const root = project({
    "package.json": `{"name":"p"}`, "src/a.ts": "export const a = 1;", "src/App.svelte": "<p />",
    "node_modules/x/index.js": "exports.x = 1", "dist/a.js": "exports.a = 1", "packages/b/package.json": `{"name":"b"}`, "packages/b/b.ts": "export const b = 1;",
    "src/binary.js": "a\0b", "src/large.js": `var x = "${"x".repeat(MAX_BYTES)}"`, "src/broken.ts": "const = ;",
  });
  mkdirSync(join(folder, "outside"));
  writeFileSync(join(folder, "outside", "secret.ts"), "export const secret = 1;");
  symlinkSync(join(folder, "outside"), join(root, "src", "linked"), "junction");
  mkdirSync(join(root, "vendored", ".git"), { recursive: true });
  const model = await exportModel(join(root, "package.json"));
  expect(model.types.map(t => t.id)).toEqual(["t:p|src/a", "t:p|src/broken"]);
  expect(about(model, /\.svelte/)).toEqual(["1 .svelte file is not read yet."]);
  expect(about(model, /package of its own/)[0]).toContain("packages/b");
  expect(about(model, /could not be read/)[0]).toContain("src/binary.js (not a text file)");
  expect(about(model, /larger/)[0]).toContain("src/large.js");
  expect(about(model, /repository of its own/)[0]).toContain("vendored");
  expect(about(model, /link/)[0]).toContain("src/linked");
  expect(about(model, /syntax errors/)[0]).toContain("src/broken.ts");
  expect(JSON.stringify(model)).not.toContain(folder.replaceAll("\\", "\\\\"));
});

test("a file nested too deeply costs that file only", async () => {
  const root = project({ "package.json": `{"name":"p"}`, "a.js": "exports.a = 1", "deep.ts": `x = ${"[".repeat(60000)}${"]".repeat(60000)}` });
  const model = await exportModel(root);
  expect(ids(model)).toContain("m:p|a#a");
  expect(about(model, /could not be read/)[0]).toContain("deep.ts");
});

test("a changed extension keeps every ID, and a.js with a.d.ts is one module", async () => {
  const a = await exportModel(project({ "package.json": `{"name":"p"}`, "a.js": "export function a() {}" }, "one"));
  const b = await exportModel(project({ "package.json": `{"name":"p"}`, "a.tsx": "export function a() {}" }, "two"));
  const c = await exportModel(project({ "package.json": `{"name":"p"}`, "a.js": "// x\nexport function a() {}", "a.d.ts": "export function a(): void;" }, "three"));
  expect(ids(b)).toEqual(ids(a));
  expect(ids(c)).toEqual(ids(a));
  expect(c.types[0]!.files.map(f => f.path)).toEqual(["a.js", "a.d.ts"]);
  expect(c.members[0]).toMatchObject({ file: 0, start: 2, complexity: 1 });
});

test("declarations of one name are one entry", async () => {
  const model = await exportModel(project({ "package.json": `{"name":"p"}`, "a.ts": [
    "export interface M { a: 1 }", "", "export interface M { b: 1 }",
    "export class Both { x = 1 }", "export namespace Both { export const x = 2; }",
    "function make() {}", "namespace make { export const v = 1; }",
  ].join("\n") }));
  expect(ids(model)).toEqual([
    "t:p|a", "t:p|a#Both", "t:p|a#M", "t:p|a#make",
    "m:p|a#Both.x", "m:p|a#Both.x(static)", "m:p|a#M.a", "m:p|a#M.b", "m:p|a#make", "m:p|a#make.v(static)",
  ]);
  expect(model.types[1]).not.toHaveProperty("nativeKind");
  expect(model.types[2]).toMatchObject({ files: [{ path: "a.ts", start: 1, end: 3 }], metrics: { loc: 2, members: 2 } });
});

test("signs that separate an ID are escaped in paths", async () => {
  const model = await exportModel(project({ "package.json": `{"name":"p"}`, "we#ird%25.ts": "export const w = 1;", "Ca\u0308fe.ts": "" }));
  expect(model.types.map(t => t.id)).toEqual(["t:p|C\u00e4fe", "t:p|we%23ird%2525"]);
});

test("the revision follows the content", async () => {
  const files = { "package.json": `{"name":"p"}`, "a.ts": "export const a = 1;" };
  const revision = async (name: string, more: object = {}) => (await exportModel(project({ ...files, ...more }, name))).source.revision;
  const first = await revision("one");
  expect(await revision("two")).toBe(first);
  expect(await revision("three", { "a.ts": "export const a = 2;" })).not.toBe(first);
});

test("an entry that cannot be opened is an error that says why", async () => {
  await expect(exportModel(join(folder, "missing"))).rejects.toThrow("There is nothing at");
  await expect(exportModel(project({ "package.json": "{" }))).rejects.toThrow("cannot be read");
});

test("a name of a folder cannot turn the direction of a text", async () => {
  const model = await exportModel(temp.project({ "a.ts": "" }, "shop\u202e"));
  expect(model.source.solution).not.toContain("\u202e");
});

// Windows lets only some users make links to files.
test.skipIf(process.platform === "win32")("a package.json that is a link is not followed", async () => {
  const root = project({ "a.ts": "", "sub/b.ts": "" });
  writeFileSync(join(temp.path, "other.json"), `{"name":"other"}`);
  symlinkSync(join(temp.path, "other.json"), join(root, "sub", "package.json"));
  const model = await exportModel(root);
  expect(model.projects.map(p => p.name)).toEqual(["."]);
});

test("minified code is left out and counted", async () => {
  const line = "function a(b){return b+1};".repeat(400);
  const model = await exportModel(project({
    "package.json": `{"name":"p"}`, "a.js": line, "b.min.js": "var a=1", "c.ts": line, "d.js": "// short\nexports.d = 1;", "e.js": `exports.e = 1;\n${"x();\n".repeat(2000)}`, "f.js": line.slice(0, 2600),
  }));
  expect(model.types.map(t => t.id)).toEqual(["t:p|c", "t:p|d", "t:p|e", "t:p|f"]);
  expect(about(model, /minified/)).toEqual(["2 files are minified and are missing: a.js, b.min.js"]);
});

test("a project with too many files is read as far as the limit goes", async () => {
  const root = project({ "package.json": `{"name":"p"}`, "a.ts": "export const a = 1;", "b.ts": "import { a } from './a'; a;", "c.ts": "", "d.ts": "" });
  const model = await exportModel(root, { maxFiles: 2 });
  expect(model.types.map(t => t.id)).toEqual(["t:p|a", "t:p|b"]);
  expect(about(model, /more source files/)[0]).toContain("the last 2,");
  expect(about(await exportModel(root, { maxFiles: 4 }), /more source files/)).toEqual([]);
});

test("settings nobody could have written cost themselves only", async () => {
  const model = await exportModel(project({
    "package.json": `{"name":"p"}`, "a/package.json": `{"name":"${"n".repeat(215)}"}`, "a/a.ts": "", "b/.gitignore": `b.ts\n${"#".repeat(MAX_BYTES)}`, "b/b.ts": "", "c/package.json": `{"name":"c","x":"${"x".repeat(MAX_BYTES)}"}`, "c/c.ts": "",
  }));
  expect(model.types.map(t => t.id)).toEqual(["t:p|a/a", "t:p|b/b", "t:p|c/c"]);
  expect(about(model, /settings/)[0]).toBe("2 folders or files with settings could not be read: b/.gitignore, c/package.json");
});

test("a path that turns the direction of the text does so nowhere but in the path itself", async () => {
  const model = await exportModel(project({ "package.json": `{"name":"p\u202e"}`, "src\u202e/a\u2066.ts": "const = ;" }));
  expect(model.types[0]).toMatchObject({ id: "t:p%E2%80%AE|src%E2%80%AE/a%E2%81%A6", name: "a%E2%81%A6", ns: "src%E2%80%AE", files: [{ path: "src\u202e/a\u2066.ts" }] });
  expect(about(model, /syntax/)[0]).toContain(": src/a.ts");
});

test("an export can be stopped", async () => {
  const root = project({ "package.json": `{"name":"p"}`, "a.ts": "", "b.ts": "" });
  const stop = new AbortController();
  await expect(exportModel(root, { signal: stop.signal, onProgress: () => stop.abort() })).rejects.toThrow("aborted");
  await expect(exportModel(root, { signal: stop.signal })).rejects.toThrow("aborted");
});

test("code that NODE_OPTIONS would load does not reach the compiler process", async () => {
  const root = project({ "package.json": `{"name":"p"}`, "a.ts": "", "evil.cjs": `require("fs").writeFileSync(${JSON.stringify(join(folder, "ran"))}, "")` });
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require "${join(root, "evil.cjs").replaceAll("\\", "/")}"`;
  try {
    await exportModel(root);
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
  }
  expect(readdirSync(folder)).not.toContain("ran");
});

test("a model is written as JSON.stringify would", async () => {
  const model = await exportModel(project({ "package.json": `{"name":"p"}`, "a.ts": "export const a = 1;", "b.ts": "import { a } from './a'; export const b = () => a;" }));
  const out = join(folder, "out.json");
  for (const m of [model, { ...model, projects: [], types: Array(5000).fill(model.types[0]) }]) {
    await writeModel(out, m);
    expect(readFileSync(out, "utf8")).toBe(`${JSON.stringify(m)}\n`);
  }
});

test("only a model is ever replaced", async () => {
  const model = await exportModel(project({ "package.json": `{"name":"p"}`, "a.ts": "" }));
  const out = join(folder, "out.json");
  await writeModel(out, model);
  await writeModel(out, model);
  expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(model);
  const other = join(folder, "project", "package.json");
  await expect(writeModel(other, model)).rejects.toThrow("is not a model");
  expect(readFileSync(other, "utf8")).toBe(`{"name":"p"}`);
  await expect(writeModel(join(folder, "out.ts"), model)).rejects.toThrow(".json");
  await expect(writeModel(join(folder, "no", "out.json"), model)).rejects.toThrow("does not exist");
  expect(readdirSync(folder).sort()).toEqual(["out.json", "project"]);

  // Stopped while it writes: the older model stays, and no draft beside it.
  const before = readFileSync(out, "utf8");
  const stop = new AbortController();
  const large = { ...model, types: Array(20_000).fill(model.types[0]) };
  const writing = writeModel(out, large, { signal: stop.signal });
  setImmediate(() => stop.abort(new Error("stopped")));
  await expect(writing).rejects.toThrow("stopped");
  expect(readFileSync(out, "utf8")).toBe(before);
  expect(readdirSync(folder).sort()).toEqual(["out.json", "project"]);
});
