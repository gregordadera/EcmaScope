import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

/**
 * The direction of the imports under src, as konzept/06 (3.3) sets it. From the outside in:
 *
 *   cli, mcp  ->  session, query  ->  intake, compiler/client, model  ->  analysis, facts, keys, files, notes, text, limits, version
 *
 * A file imports from its own layer and from those further in, never outwards. The side of the compiler process (the rest of
 * src/compiler) stands beside the middle layer and keeps to itself. Every file under src has to have a place here: a new
 * one that has none fails this test until it is given one.
 */
const LAYERS: { layer: number; group: string; holds: (file: string) => boolean }[] = [
  { layer: 0, group: "cli", holds: f => f.startsWith("cli/") },
  { layer: 0, group: "mcp", holds: f => f.startsWith("mcp/") },
  { layer: 1, group: "session", holds: f => f.startsWith("session/") || f === "export.ts" },
  { layer: 1, group: "query", holds: f => f.startsWith("query/") },
  { layer: 2, group: "intake", holds: f => f.startsWith("intake/") },
  { layer: 2, group: "client", holds: f => f === "compiler/client.ts" },
  { layer: 2, group: "model", holds: f => f.startsWith("model/") },
  { layer: 3, group: "base", holds: f => ["analysis.ts", "compiler/facts.ts", "compiler/keys.ts", "files.ts", "notes.ts", "text.ts", "limits.ts", "version.ts"].includes(f) },
  // In the process of its own: only here is the compiler loaded.
  { layer: 2, group: "worker", holds: f => f.startsWith("compiler/") },
];

const SRC = join(import.meta.dirname, "../src");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".ts")).sort();
const placeOf = (file: string) => LAYERS.find(l => l.holds(file))!;

/** What each file imports: files of src by their path from src, anything else as written. Type imports count too. */
const imports = new Map(files.map(file => {
  const { importedFiles } = ts.preProcessFile(readFileSync(join(SRC, file), "utf8"), true, true);
  return [file, importedFiles.map(({ fileName }) => (fileName.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), fileName)) : fileName))];
}));
const own = (file: string) => imports.get(file)!.filter(i => files.includes(i));

test("every file under src has a layer, and every import of a file of src names one that exists", () => {
  expect(files.length).toBeGreaterThan(30);
  expect(files.filter(f => !LAYERS.some(l => l.holds(f)))).toEqual([]);
  const broken = [...imports].flatMap(([file, list]) => list.filter(i => !files.includes(i) && (i.startsWith(".") || i.endsWith(".ts"))).map(i => `${file} -> ${i}`));
  expect(broken).toEqual([]);
});

test("nobody imports against the direction", () => {
  const against = files.flatMap(file => own(file).filter(i => placeOf(i).layer < placeOf(file).layer).map(i => `${file} -> ${i}`));
  expect(against).toEqual([]);
});

/** Every file of src that a file imports, also through others. */
function reaches(file: string, seen = new Set<string>()): string[] {
  for (const i of own(file)) if (!seen.has(i)) seen.add(i), reaches(i, seen);
  return [...seen];
}

test("model and intake do not know each other, nor the compiler client", () => {
  // Within the same layer an import is allowed by the direction: these three stand beside each other.
  const between = files.flatMap(file => own(file)
    .filter(i => placeOf(i).group !== placeOf(file).group && ["model", "intake"].includes(placeOf(file).group) && ["model", "intake", "client"].includes(placeOf(i).group))
    .map(i => `${file} -> ${i}`));
  expect(between).toEqual([]);
});

test("query knows neither the compiler client nor the intake, also not through what it imports", () => {
  const known = files.filter(f => placeOf(f).group === "query").flatMap(file => reaches(file)
    .filter(i => ["client", "intake", "worker"].includes(placeOf(i).group)).map(i => `${file} -> ${i}`));
  expect(known).toEqual([]);
});

test("query reads the model, its IDs, the analysis and the text rules, and nothing else of src", () => {
  const allowed = ["model/model.ts", "model/ids.ts", "analysis.ts", "text.ts"];
  const beyond = files.filter(f => placeOf(f).group === "query").flatMap(file => own(file).filter(i => placeOf(i).group !== "query" && !allowed.includes(i)).map(i => `${file} -> ${i}`));
  expect(beyond).toEqual([]);
});

test("typescript is loaded on the side of the compiler process only", () => {
  const isWorker = (f: string) => placeOf(f).group === "worker";
  // Directly, and on the other side through anything it imports.
  const direct = files.filter(f => !isWorker(f) && imports.get(f)!.includes("typescript"));
  expect(direct).toEqual([]);
  const leaks = files.filter(f => !isWorker(f)).flatMap(file => reaches(file).filter(isWorker).map(i => `${file} -> ${i}`));
  expect(leaks).toEqual([]);
  // The process of the compiler keeps to itself and to the base: it reads code, it knows nothing of models or projects.
  const outward = files.filter(isWorker).flatMap(file => own(file).filter(i => !isWorker(i) && placeOf(i).group !== "base").map(i => `${file} -> ${i}`));
  expect(outward).toEqual([]);
});

test("the store and the watcher know neither the compiler, its client, the intake, MCP nor queries, also not through what it imports", () => {
  // The store keeps plain data, what a session analysed; the watcher is told what to watch, and tells when to look.
  const known = ["session/store.ts", "session/watch.ts"].filter(f => files.includes(f)).flatMap(file => reaches(file)
    .filter(i => ["client", "worker", "intake", "mcp", "query"].includes(placeOf(i).group)).map(i => `${file} -> ${i}`));
  expect(known).toEqual([]);
  expect(files).toEqual(expect.arrayContaining(["session/store.ts", "session/watch.ts"]));
});

/** Packages besides Node's own and the compiler, with the group that may use them. */
const PACKAGES: Record<string, string> = {
  "@modelcontextprotocol/server": "mcp", "@modelcontextprotocol/server/stdio": "mcp", "@angular/compiler": "worker",
  "@vue/language-core": "worker", "@volar/language-core": "worker", "@vue/shared": "worker", "@vue/compiler-dom": "worker",
};

test("src uses no package but Node's own and the compiler; a new one is named here, with the files that may use it", () => {
  const packages = [...imports].flatMap(([file, list]) => list.filter(i => !i.startsWith(".") && !files.includes(i) && !isBuiltin(i) && i !== "typescript")
    .filter(i => PACKAGES[i] !== placeOf(file).group).map(i => `${file} -> ${i}`));
  expect(packages).toEqual([]);
});

test("only mcp speaks MCP, and it knows of the rest only the session, the text rules and the version", () => {
  const outside = [...imports].flatMap(([file, list]) => list.filter(i => i.startsWith("@modelcontextprotocol/") && placeOf(file).group !== "mcp").map(i => `${file} -> ${i}`));
  expect(outside).toEqual([]);
  const allowed = (i: string) => ["mcp", "session"].includes(placeOf(i).group) || ["text.ts", "version.ts"].includes(i);
  const beyond = files.filter(f => placeOf(f).group === "mcp").flatMap(file => own(file).filter(i => !allowed(i)).map(i => `${file} -> ${i}`));
  expect(beyond).toEqual([]);
});

test("only src/compiler/angular.ts imports the parser of Angular templates", () => {
  expect(files.filter(f => imports.get(f)!.some(i => i.startsWith("@angular/")))).toEqual(["compiler/angular.ts"]);
});

test("only src/compiler/vue.ts names the tools for Vue files, and nothing names the part of Volar that changes the compiler", () => {
  const text = (f: string) => readFileSync(join(SRC, f), "utf8");
  // The client names them only to let the process read their folders.
  expect(files.filter(f => /["']@(vue|volar)\//.test(text(f)))).toEqual(["compiler/client.ts", "compiler/vue.ts"]);
  expect(files.filter(f => imports.get(f)!.some(i => /^@(vue|volar)\//.test(i)))).toEqual(["compiler/vue.ts"]);
  expect(files.filter(f => text(f).includes("quickstart"))).toEqual([]);
});

test("mcp reads no environment variable: every host sees the same tools and the same names", () => {
  expect(files.filter(f => placeOf(f).group === "mcp" && /process\.env|\benv\s*\[/.test(readFileSync(join(SRC, f), "utf8")))).toEqual([]);
});
