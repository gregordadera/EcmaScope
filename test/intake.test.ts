import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { expandBraces, Glob } from "../src/intake/glob.ts";
import { Ignore } from "../src/intake/ignore.ts";
import { findEntry, survey } from "../src/intake/project.ts";
import { pnpmPackages, Workspace } from "../src/intake/workspace.ts";
import { MAX_BYTES } from "../src/limits.ts";
import { analyze } from "../src/session/analyze.ts";
import type { Model } from "../src/model/model.ts";
import { TempFolder } from "./temp.ts";

let temp: TempFolder;
beforeEach(() => { temp = new TempFolder(); });
afterEach(() => temp.remove());

const projects = (model: Model) => model.projects.map(p => p.id.slice(2));
const modules = (model: Model) => model.types.filter(t => t.nativeKind === "module").map(t => t.qualifiedName);
const pkg = (name: string, more: object = {}) => JSON.stringify({ name, ...more });

// ---- patterns ----

test("patterns match names and folders", () => {
  const matches = (pattern: string, path: string, dots = false) => new Glob(pattern, dots).matches(path);
  expect(matches("packages/*", "packages/a")).toBe(true);
  expect(matches("packages/*", "packages/a/b")).toBe(false);
  expect(matches("packages/**", "packages/a/b")).toBe(true);
  expect(matches("**/a", "a")).toBe(true);
  expect(matches("a/**/d", "a/b/c/d")).toBe(true);
  expect(matches("*", ".hidden")).toBe(false);
  expect(matches("*", ".hidden", true)).toBe(true);
  expect(matches("[!a-c]?*.ts", "dx.ts")).toBe(true);
  expect(matches("[a", "[a")).toBe(true);
  expect(expandBraces("{a,b}/{c,d}").sort()).toEqual(["a/c", "a/d", "b/c", "b/d"]);
});

test("a pattern made to take forever does not", () => {
  const start = performance.now();
  expect(new Glob("*a".repeat(200) + "b", true).matches("a".repeat(5000))).toBe(false);
  expect(new Glob("**/a/".repeat(100) + "b", true).matches(Array(2000).fill("a").join("/"))).toBe(false);
  expect(expandBraces("{a,b}".repeat(50)).length).toBeLessThan(200);
  expect(performance.now() - start).toBeLessThan(1000);
});

test("names are matched by their characters, also where a pattern is a name or has a single *", () => {
  // The same as Glob, written another way: one name, one segment, by characters as [...name] gives them.
  const expected = (pattern: string, name: string, dots: boolean) => {
    const tokens = [...pattern].map(c => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&")));
    if (!dots && name.startsWith(".") && /^[*?]/.test(pattern)) return false;
    return new RegExp(`^${tokens.join("")}$`, "su").test(name);
  };
  const parts = ["a", "b", ".", "x.ts", "\u{1F600}", "\uD800", "\uDC00"];
  let seed = 1;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  const random = (from: string[], length: number) => Array.from({ length }, () => from[next(from.length)]!).join("");
  const names = Array.from({ length: 60 }, (_, i) => random(parts, i % 6));
  for (let i = 0; i < 400; i++) {
    const pattern = random([...parts, "*", "*", "?"], 1 + next(5));
    for (const name of names) {
      for (const dots of [false, true]) expect(new Glob(pattern, dots).matches(name), `${JSON.stringify(pattern)} ${JSON.stringify(name)} ${dots}`).toBe(expected(pattern, name, dots));
    }
  }
});

test(".gitignore rules count as Git counts them", () => {
  const rules = Ignore.none.with("", "# c\n*.gen.ts\n/out\nlogs/\n!keep.gen.ts\na/**\n\\#x\ntrail.ts  ").with("src", "keep.gen.ts\n/only");
  const ignored = (path: string, isFolder = false) => rules.ignores(path, isFolder);
  expect(["src/x.gen.ts", "src/keep.gen.ts", "src/only", "src/#x", "src/trail.ts"].map(p => ignored(p))).toEqual(Array(5).fill(true));
  expect(["src/a.ts", "src/out", "src/b/only", "src/c"].map(p => ignored(p))).toEqual(Array(4).fill(false));
  expect([ignored("src/logs"), ignored("src/logs", true)]).toEqual([false, true]);
});

test("the survey before an answer lists what the walk of an analysis lists, without measuring a file", async () => {
  const large = `var x = "${"x".repeat(MAX_BYTES)}";`;
  const root = temp.project({
    "package.json": `{ "name": "top", "workspaces": ["packages/*"] }`, ".gitignore": "*.gen.ts\n/out\nlogs/\n!keep.gen.ts\n",
    "packages/app/package.json": `{ "name": "app", "dependencies": { "@angular/core": "22.0.0" } }`, "packages/app/tsconfig.json": `{ "include": ["src"] }`,
    "packages/app/src/a.ts": "export const a = 1;", "packages/app/src/large.js": large, "packages/app/src/x.gen.ts": "", "packages/app/src/keep.gen.ts": "",
    "packages/app/src/a.component.html": "<p></p>", "packages/app/.gitignore": "/out\n", "packages/app/out/b.ts": "", "packages/app/logs/c.ts": "",
    "packages/lib/package.json": `{ "name": "lib" }`, "packages/lib/b.ts": "export const b = 1;", "packages/lib/large.ts": large, "packages/lib/index.html": "",
    "out/d.ts": "",
  });
  for (const entry of [root, join(root, "packages/app"), join(root, "packages/app/tsconfig.json"), join(root, "packages/lib/package.json")]) {
    const walked = (await analyze(entry)).project.inputs.walked;
    expect(JSON.stringify(survey(findEntry(entry))), entry).toBe(JSON.stringify(walked));
  }
  expect(survey(findEntry(root)).sources).toEqual(["packages/app/src/a.ts", "packages/app/src/keep.gen.ts", "packages/app/src/large.js", "packages/lib/b.ts", "packages/lib/large.ts"]);
}, 120_000);

test("the packages of a pnpm-workspace.yaml", () => {
  expect(pnpmPackages(`packages:\n  # all\n  - "packages/*" # these\n  - 'apps/*'\n\n  - docs\n\ncatalog:\n  - no\n`)).toEqual(["packages/*", "apps/*", "docs"]);
  expect(pnpmPackages(`packages:\n- a\n- b\nx: 1`)).toEqual(["a", "b"]);
  expect(pnpmPackages(`a: 1\npackages: ["a/*", 'b', c]\n`)).toEqual(["a/*", "b", "c"]);
  expect(pnpmPackages(`packages: [\n  "a/*",\n  "b"\n]\nx: [1]`)).toEqual(["a/*", "b"]);
  expect(pnpmPackages("overrides:\n  x: 1\n")).toBeUndefined();
});

test("members of a workspace", () => {
  const workspace = new Workspace("web", ["./packages/{a,b}/", "apps/**", "!apps/old"]);
  expect(["web/packages/a", "web/apps/x/y"].map(f => workspace.has(f))).toEqual([true, true]);
  expect(["web/packages/c", "web/apps/old", "packages/a", "web"].map(f => workspace.has(f))).toEqual([false, false, false, false]);
});

// ---- packages ----

test("a workspace names its packages; other package.json files in it begin none", async () => {
  const root = temp.project({
    ".git/HEAD": "", "package.json": pkg("root", { workspaces: { packages: ["packages/*"] } }), "tool.ts": "",
    "packages/a/package.json": pkg("a"), "packages/a/src/a.ts": "", "packages/a/test/fixtures/x/package.json": pkg("x"), "packages/a/test/fixtures/x/x.ts": "",
    "examples/e/package.json": pkg("e"), "examples/e/e.ts": "", "examples/e/sub/package.json": pkg("sub"), "examples/e/sub/s.ts": "",
  });
  const model = await exportModel(root);
  expect(projects(model)).toEqual(["a", "a.test", "root"]);
  expect(modules(model)).toEqual(["a|src/a", "a|test/fixtures/x/x", "root|examples/e/e", "root|examples/e/sub/s", "root|tool"]);
  expect(model.projects[0]).toMatchObject({ path: "packages/a/package.json", folder: "packages", isTest: false });
  // Named by the user, the example is a package of its own, and the workspace around it says nothing about it.
  expect(modules(await exportModel(join(root, "examples", "e")))).toEqual(["e|e", "sub|s"]);
  // Its package.json stands for the whole workspace, that of a member for the member.
  expect(projects(await exportModel(join(root, "package.json")))).toEqual(projects(model));
  expect(projects(await exportModel(join(root, "packages", "a", "package.json")))).toEqual(["a", "a.test"]);
});

test("without a workspace every package.json begins a package, except one that only sets how files are loaded", async () => {
  const root = temp.project({
    "backend/Shop.cs": "", "frontend/package.json": pkg("frontend"), "frontend/src/main.ts": "", "frontend/legacy/package.json": `{"type":"commonjs"}`, "frontend/legacy/old.js": "",
    "admin/package.json": pkg("admin"), "admin/main.js": "", "script.js": "", ".git/HEAD": "",
  });
  const model = await exportModel(root);
  expect(modules(model)).toEqual([".|script", "admin|main", "frontend|legacy/old", "frontend|src/main"]);
  expect(model.projects.map(p => [p.id, p.path, p.language])).toEqual([["p:.", ".", "javascript"], ["p:admin", "admin/package.json", "javascript"], ["p:frontend", "frontend/package.json", "typescript"]]);
  expect(modules(await exportModel(join(root, "frontend", "legacy")))).toEqual(["frontend|legacy/old"]);
});

test("a package is TypeScript by what someone wrote in it, not by its declaration files", async () => {
  const root = temp.project({
    "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
    "packages/typed/package.json": pkg("typed"), "packages/typed/index.js": "exports.a = 1;\n", "packages/typed/index.d.ts": "export const a: number;\n",
    "packages/both/package.json": pkg("both"), "packages/both/old.js": "exports.a = 1;\n", "packages/both/new.ts": "export const b = 1;\n",
    "packages/described/package.json": pkg("described"), "packages/described/index.d.ts": "export const a: number;\n",
    "packages/plain/package.json": pkg("plain"), "packages/plain/index.mjs": "export const a = 1;\n",
  });
  const model = await exportModel(root);
  expect(model.projects.map(p => [p.id, p.language])).toEqual([["p:both", "typescript"], ["p:described", "typescript"], ["p:plain", "javascript"], ["p:typed", "javascript"]]);
});

test("a workspace further down keeps its rules, whatever is opened", async () => {
  const root = temp.project({
    ".git/HEAD": "", "web/pnpm-workspace.yaml": "packages:\n  - libs/*\n", "web/package.json": pkg("web"), "web/main.ts": "",
    "web/libs/ui/package.json": pkg("ui"), "web/libs/ui/ui.ts": "", "web/demo/package.json": pkg("demo"), "web/demo/demo.ts": "",
  });
  const expected = ["ui|ui", "web|demo/demo", "web|main"];
  expect(modules(await exportModel(root))).toEqual(expected);
  expect(modules(await exportModel(join(root, "web")))).toEqual(expected);
  expect(modules(await exportModel(join(root, "web", "libs")))).toEqual(["ui|ui"]);
});

test("equal names and missing ones are told apart by the folder, with or without a repository", async () => {
  const files = {
    "package.json": `{"private":true,"workspaces":["packages/*"]}`, "x.ts": "",
    "packages/a/package.json": pkg("twin"), "packages/a/a.ts": "", "packages/b/package.json": pkg("twin"), "packages/b/b.ts": "", "packages/c/package.json": "{}", "packages/c/c.ts": "",
  };
  for (const root of [temp.project(files, "one"), temp.project({ ...files, ".git/HEAD": "" }, "two")]) {
    expect(modules(await exportModel(root))).toEqual(["./packages/c|c", ".|x", "twin@./packages/a|a", "twin@./packages/b|b"]);
    expect(modules(await exportModel(join(root, "packages", "b")))).toEqual(["twin@./packages/b|b"]);
    expect(modules(await exportModel(join(root, "packages", "c")))).toEqual(["./packages/c|c"]);
  }
});

test("what .gitignore leaves out is generated; the entry itself is read whatever it says", async () => {
  const root = temp.project({
    ".git/HEAD": "", ".gitignore": "/gen\n*.out.ts\n", "package.json": pkg("p"), "a.ts": "", "a.out.ts": "", "gen/g.ts": "", "src/.gitignore": "local.ts", "src/local.ts": "", "src/b.ts": "",
  });
  expect(modules(await exportModel(root))).toEqual(["p|a", "p|src/b"]);
  expect(modules(await exportModel(join(root, "gen")))).toEqual(["p|gen/g"]);
});

test("a broken package.json below the entry costs no more than itself", async () => {
  const model = await exportModel(temp.project({ "package.json": pkg("p"), "fixtures/package.json": "{", "fixtures/a.ts": "" }));
  expect(modules(model)).toEqual(["p|fixtures/a"]);
  expect(model.warnings).toContainEqual("1 folder or file with settings could not be read: fixtures/package.json");
});

// ---- tsconfig ----

test("a tsconfig stands for the files it covers in its folder, with those of its references; what lies outside is said", async () => {
  const root = temp.project({
    ".git/HEAD": "", "package.json": pkg("root", { workspaces: ["app", "lib"] }),
    "app/package.json": pkg("app"), "app/tsconfig.json": `{ /* all */ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "../lib" }], }`,
    "app/tsconfig.app.json": `{"extends":"../tsconfig.base.json","include":["src"]}`, "tsconfig.base.json": `{"compilerOptions":{"strict":true}}`,
    "app/src/a.ts": "", "app/src/b.js": "", "app/other.ts": "",
    "lib/package.json": pkg("lib"), "lib/tsconfig.json": `{"compilerOptions":{"composite":true,"allowJs":true}}`, "lib/l.ts": "", "lib/m.js": "",
  });
  const model = await exportModel(join(root, "app", "tsconfig.json"));
  expect(modules(model)).toEqual(["app|src/a"]);
  expect(model.types.map(t => t.files[0]!.path)).toEqual(["src/a.ts"]);
  expect(model.projects.map(p => [p.path, p.folder])).toEqual([["package.json", null]]);
  expect(model.warnings).toEqual(["2 files the tsconfig covers lie outside its folder and are missing; name the folder above it to have them read: ../lib/l.ts, ../lib/m.js"]);
  // Named from the folder above, they are there, with the IDs they had.
  expect(modules(await exportModel(root))).toEqual(["app|other", "app|src/a", "app|src/b", "lib|l", "lib|m"]);
});

test("no path of a model leads out of the folder of its entry, or names this machine, whatever the entry is", async () => {
  const root = temp.project({
    ".git/HEAD": "", "package.json": pkg("root", { workspaces: ["app", "lib"] }),
    "app/package.json": pkg("app"), "app/tsconfig.json": `{"include":["src","../lib"]}`,
    "app/src/tsconfig.json": `{"include":["."]}`, "app/src/a.ts": "import { l } from '../../lib/l'; export class A { l = l; }",
    "lib/package.json": pkg("lib"), "lib/l.ts": "export const l = 1;",
  });
  for (const entry of [".", "package.json", "app", "app/package.json", "app/tsconfig.json", "app/src", "app/src/tsconfig.json", "lib"]) {
    const model = await exportModel(join(root, entry));
    const paths = [...model.projects.map(p => p.path), ...model.types.flatMap(t => t.files.map(f => f.path))];
    expect(paths.length, entry).toBeGreaterThan(0);
    for (const path of paths) expect(path, entry).not.toMatch(/^\.\.(\/|$)|^\/|^[a-z]:/i);
  }
  // A package around the entry: the entry stands for what of it is read.
  expect((await exportModel(join(root, "app", "src"))).projects.map(p => p.path)).toEqual(["."]);
});

test("a tsconfig can extend one of a package of its repository, installed or not", async () => {
  const files = {
    ".git/HEAD": "", "package.json": pkg("root", { workspaces: ["app", "tools/*"] }),
    "app/package.json": pkg("app"), "app/a.ts": "import { b } from '~/b'; export const a = b;",
    "tools/shared/package.json": pkg("@example/tsconfig", { exports: { "./next": "./next.json" } }),
    "tools/shared/next.json": `{"extends":"./base.json"}`,
    // Counts from the folder of this file, not from where the package would be installed.
    "tools/shared/base.json": `{"compilerOptions":{"paths":{"~/*":["../../app/lib/*"]}}}`, "app/lib/b.ts": "export const b = 1;",
    "tools/plain/package.json": pkg("plain"), "tools/plain/tsconfig.json": `{"compilerOptions":{"paths":{"~/*":["../../app/lib/*"]}}}`,
  };
  for (const [name, isInstalled] of [["@example/tsconfig/next", false], ["plain", false], ["plain", true]] as const) {
    const root = temp.project({ ...files, "app/tsconfig.json": JSON.stringify({ extends: name }) });
    if (isInstalled) {
      mkdirSync(join(root, "app", "node_modules"));
      symlinkSync(join(root, "tools", "plain"), join(root, "app", "node_modules", "plain"), "junction");
    }
    const model = await exportModel(root);
    // Packages that only hold settings are said, and nothing else.
    expect(model.warnings).toEqual(["2 packages have no source file: tools/plain, tools/shared"]);
    expect(model.memberEdgesCompact.rows).toHaveLength(1);
  }
  const missing = await exportModel(temp.project({ ...files, "app/tsconfig.json": `{"extends":"@example/other/next"}` }));
  expect(missing.warnings[0]).toMatch(/^1 problem in a tsconfig: app\/tsconfig\.json:1 /);
});

test("a tsconfig reaches nothing outside the repository", async () => {
  const outside = temp.project({ "secret.ts": "export const secret = 1;", "base.json": `{"compilerOptions":{"outDir":"x"}}` }, "outside");
  const root = temp.project({
    ".git/HEAD": "", "package.json": pkg("p"), "a.ts": "",
    "tsconfig.json": JSON.stringify({ extends: "../outside/base.json", files: ["a.ts", "../outside/secret.ts"], include: ["../**/*", `${outside.replaceAll("\\", "/")}/*`], references: [{ path: "../outside" }] }),
  });
  const model = await exportModel(join(root, "tsconfig.json"));
  expect(modules(model)).toEqual(["p|a"]);
  expect(model.warnings.filter(w => /tsconfig/.test(w))).toHaveLength(1);
  expect(JSON.stringify(model)).not.toMatch(/secret|ecmascope-test/);
});

test("a broken tsconfig is an error where the user named it, and a warning elsewhere", async () => {
  const root = temp.project({ "package.json": pkg("p"), "a.ts": "", "tsconfig.json": `{\n  "include": [\n}` });
  await expect(exportModel(join(root, "tsconfig.json"))).rejects.toThrow(/tsconfig\.json:3: /);
  const model = await exportModel(root);
  expect(modules(model)).toEqual(["p|a"]);
  expect(model.warnings.find(w => /tsconfig/.test(w))).toContain("tsconfig.json:3");
});

test("what the compiler writes is left out, what people wrote there is not", async () => {
  const files = { "package.json": pkg("p"), "src/a.ts": "", "lib/a.js": "", "lib/a.d.ts": "", "types/b.ts": "", "tsconfig.json": `{"compilerOptions":{"outDir":"lib","declarationDir":"types"}}` };
  const model = await exportModel(temp.project(files, "one"));
  expect(modules(model)).toEqual(["p|src/a", "p|types/b"]);
  expect(model.warnings).toEqual([]);
  expect(modules(await exportModel(temp.project({ ...files, "tsconfig.json": `{"compilerOptions":{"outDir":"lib","noEmit":true}}` }, "two")))).toEqual(["p|lib/a", "p|src/a", "p|types/b"]);
  const around = { "web/package.json": pkg("p"), "web/a.js": "", "web/tsconfig.json": `{"compilerOptions":{"outDir":".","allowJs":true}}` };
  expect(modules(await exportModel(temp.project(around, "three")))).toEqual(["p|a"]);
});

test("dist and build are read where they hold TypeScript, and said where they are left out", async () => {
  const model = await exportModel(temp.project({
    "package.json": pkg("p"), "src/a.ts": "", "dist/a.js": "", "dist/a.d.ts": "", "dist/package.json": pkg("p"),
    "build/gulpfile.ts": "", "build/lib/util.js": "", "web/build/index.js": "", "out/dist/x.js": "", ".gitignore": "out/\n",
  }));
  expect(modules(model)).toEqual(["p|build/gulpfile", "p|build/lib/util", "p|src/a"]);
  expect(projects(model)).toEqual(["p"]);
  expect(model.warnings).toEqual(["3 files in dist, build or coverage folders without TypeScript were taken for the output of a build and are missing: dist (2), web/build (1)"]);
  // The tsconfig says that it writes there: no surprise.
  const told = await exportModel(temp.project({ "package.json": pkg("p"), "src/a.ts": "", "dist/a.js": "", "tsconfig.json": `{"compilerOptions":{"outDir":"dist"}}` }, "two"));
  expect([modules(told), told.warnings]).toEqual([["p|src/a"], []]);
  // Named, it is read as it is.
  expect(modules(await exportModel(join(temp.path, "project", "dist")))).toEqual(["p|a"]);
});

test("an empty folder is an empty model", async () => {
  mkdirSync(join(temp.path, "empty"));
  expect((await exportModel(join(temp.path, "empty"))).source.counts).toEqual({ projects: 0, types: 0, members: 0, edges: 0, memberEdges: 0 });
});
