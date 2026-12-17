import { appendFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const files = {
  "package.json": `{ "name": "app", "dependencies": { "lib": "1.0.0" } }`,
  "package-lock.json": `{ "lockfileVersion": 3 }`,
  "tsconfig.json": `{ "extends": "./config/base.json", "include": ["src"] }`,
  "config/base.json": `{ "compilerOptions": { "strict": true } }`,
  "src/a.ts": "import { b } from './b'; export class A { run() { return b; } }",
  "src/b.ts": "export const b = 1;",
  "node_modules/.package-lock.json": `{ "packages": { "node_modules/lib": { "version": "1.0.0" } } }`,
  "node_modules/lib/package.json": `{ "name": "lib", "version": "1.0.0" }`,
};

const stamp = async (root: string) => {
  const { buildInputs, revision } = (await exportModel(root)).source;
  return { buildInputs, revision };
};

test("the same project gives the same stamp, and its revision carries it", async () => {
  const root = temp.project(files, "same");
  const [a, b] = [await stamp(root), await stamp(root)];
  expect(a).toEqual(b);
  expect(a.buildInputs).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(a.revision).toMatch(/^r2:[0-9a-f]{32}-[0-9a-f]{32}$/);
  expect(a.revision.slice(3, 35)).toBe(a.buildInputs!.slice(7, 39));
});

test("every kind of input changes the stamp, saving a file again does not", async () => {
  const root = temp.project(files, "changes");
  const before = (await stamp(root)).buildInputs;
  const changed = async (path: string, change: (file: string) => void) => {
    const file = join(root, path);
    change(file);
    const after = (await stamp(root)).buildInputs;
    expect(after, path).not.toBe(before);
    const was = (files as Record<string, string>)[path];
    if (was === undefined) rmSync(file);
    else writeFileSync(file, was);
    expect((await stamp(root)).buildInputs, `${path} again`).toBe(before);
  };
  const add = (text: string) => (file: string) => appendFileSync(file, text);
  await changed("src/b.ts", add("\nexport const c = 2;"));
  await changed("package.json", add(" "));
  await changed("tsconfig.json", add(" "));
  await changed("config/base.json", add(" "));
  await changed("package-lock.json", add(" "));
  await changed("node_modules/.package-lock.json", add(" "));
  await changed("src/c.ts", file => writeFileSync(file, "export const c = 1;"));

  const later = new Date(Date.now() + 60_000);
  for (const path of Object.keys(files)) utimesSync(join(root, path), later, later);
  expect((await stamp(root)).buildInputs).toBe(before);
  // Sixteen exports, one after the other.
}, 180_000);

test("a node_modules without a mark that is known gives no stamp", async () => {
  const { "node_modules/.package-lock.json": _, ...unmarked } = files;
  const model = await exportModel(temp.project(unmarked, "unmarked"));
  expect(model.source.buildInputs).toBeUndefined();
  expect(model.source.revision).toMatch(/^r2:-[0-9a-f]{32}$/);
  // pnpm keeps its mark in another place.
  const pnpm = await exportModel(temp.project({ ...unmarked, "node_modules/.pnpm/lock.yaml": "lockfileVersion: '9.0'" }, "pnpm"));
  expect(pnpm.source.buildInputs).toMatch(/^sha256:/);
});

test("the members of a pnpm or npm workspace are installed from its top: the mark there stands for theirs", async () => {
  const lock = (version: string, importers = "  packages/web:") => [
    "lockfileVersion: '9.0'", "", "importers:", "", "  .: {}", "", importers, "    dependencies:", "      lib:",
    `        specifier: ${version}`, `        version: ${version}`, "", "packages:", "", `  lib@${version}:`, "    resolution: {integrity: sha512-x}", "",
  ].join("\n");
  const pnpm = {
    "package.json": `{ "name": "ws", "private": true }`,
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/web/package.json": `{ "name": "web", "dependencies": { "lib": "1.0.0" } }`,
    "packages/web/src/a.ts": "export const a = 1;",
    "packages/web/node_modules/lib/package.json": `{ "name": "lib", "version": "1.0.0" }`,
    "node_modules/.pnpm/lock.yaml": lock("1.0.0"),
  };
  const installed = (await exportModel(temp.project(pnpm, "pnpm-workspace"))).source.buildInputs;
  expect(installed).toMatch(/^sha256:/);
  // Another version installed: the mark at the top changes, and so does the stamp.
  const other = await exportModel(temp.project({ ...pnpm, "node_modules/.pnpm/lock.yaml": lock("1.0.1") }, "pnpm-other"));
  expect(other.source.buildInputs).toMatch(/^sha256:/);
  expect(other.source.buildInputs).not.toBe(installed);
  // pnpm may quote the folder.
  const quoted = await exportModel(temp.project({ ...pnpm, "node_modules/.pnpm/lock.yaml": lock("1.0.0", "  'packages/web':") }, "pnpm-quoted"));
  expect(quoted.source.buildInputs).toMatch(/^sha256:/);
  // A member the mark does not name was installed some other way: nothing tells what is in its node_modules.
  const alone = await exportModel(temp.project({ ...pnpm, "node_modules/.pnpm/lock.yaml": lock("1.0.0", "  packages/api:") }, "pnpm-alone"));
  expect(alone.source.buildInputs).toBeUndefined();

  const npm = {
    "package.json": `{ "name": "ws", "private": true, "workspaces": ["packages/*"] }`,
    "packages/web/package.json": `{ "name": "web", "dependencies": { "lib": "1.0.0" } }`,
    "packages/web/src/a.ts": "export const a = 1;",
    "packages/web/node_modules/lib/package.json": `{ "name": "lib", "version": "1.0.0" }`,
    "node_modules/.package-lock.json": `{ "packages": { "node_modules/web": { "resolved": "packages/web", "link": true }, "packages/web": { "version": "1.0.0" }, "packages/web/node_modules/lib": { "version": "1.0.0" } } }`,
  };
  expect((await exportModel(temp.project(npm, "npm-workspace"))).source.buildInputs).toMatch(/^sha256:/);
  const npmAlone = { ...npm, "node_modules/.package-lock.json": `{ "packages": {} }` };
  expect((await exportModel(temp.project(npmAlone, "npm-alone"))).source.buildInputs).toBeUndefined();
});

test("the stamp is the same on every machine: no time and no path of this one", async () => {
  const [a, b] = [temp.project(files, "here"), temp.project(files, "there")];
  utimesSync(join(b, "src/a.ts"), new Date(0), new Date(0));
  expect((await stamp(a)).buildInputs).toBe((await stamp(b)).buildInputs);
});

test("a source file outside the entry counts: the compiler can read it through an import", async () => {
  const root = temp.project({
    ".git/HEAD": "", "package.json": `{ "name": "root", "workspaces": ["a", "b"] }`,
    "a/package.json": `{ "name": "a" }`, "a/x.ts": "import { y } from 'b'; export const x = y;",
    "b/package.json": `{ "name": "b", "main": "y.ts" }`, "b/y.ts": "export const y = 1;",
  }, "outside");
  const before = (await stamp(join(root, "a"))).buildInputs;
  appendFileSync(join(root, "b", "y.ts"), "\nexport const z = 2;");
  expect((await stamp(join(root, "a"))).buildInputs).not.toBe(before);
});
