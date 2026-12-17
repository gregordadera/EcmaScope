import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { MAX_BYTES } from "../src/limits.ts";
import type { Model } from "../src/model/model.ts";
import { VUE } from "./cases.ts";
import { ids, TempFolder } from "./temp.ts";
import { PASSED, validate, VALIDATOR } from "./validator.ts";

const expected = fileURLToPath(new URL("./expected/vue-ids.txt", import.meta.url));
const temp = new TempFolder();
let model: Model;
beforeAll(async () => {
  model = await exportModel(temp.project({ ...VUE, "src/Huge.vue": `<script setup>\nconst a = 1;\n</script>\n<template><p>${" ".repeat(MAX_BYTES)}</p></template>\n` }, "cases"));
}, 60_000);
afterAll(() => temp.remove());

const member = (id: string) => model.members.find(m => m.id === `m:vue-cases|${id}`);
const type = (id: string) => model.types.find(t => t.id === `t:vue-cases|${id}`);

test("every form of a Vue file gives the IDs it always gave", () => {
  const all = ids(model);
  if (process.env.UPDATE_EXPECTED) writeFileSync(expected, `${all.join("\n")}\n`);
  expect(all).toEqual(readFileSync(expected, "utf8").trimEnd().split("\n"));
});

test.skipIf(!VALIDATOR)("codecivitas validate --strict accepts the model of every form of a Vue file", () => {
  const file = join(temp.path, "vue.model.json");
  writeFileSync(file, JSON.stringify(model));
  expect(validate(file)).toEqual(PASSED);
});

test("a Vue file is a module that keeps .vue; its template is the member ~template, with the lines of its content", () => {
  expect(type("src/Setup.vue")).toMatchObject({ kind: "class", nativeKind: "module", name: "Setup.vue" });
  expect(member("src/Setup.vue#~template")).toMatchObject({ kind: "method", nativeKind: "template", start: 14, end: 15, loc: 2, complexity: 5 });
  // Functions, constants and classes of <script setup> are members and types, code that runs at setup is ~top.
  expect(member("src/Setup.vue#save")).toMatchObject({ kind: "method", start: 8, end: 8 });
  expect(member("src/Setup.vue#total")).toMatchObject({ kind: "field", start: 7 });
  expect(member("src/Setup.vue#~top")).toMatchObject({ start: 10, end: 10 });
  expect(type("src/Setup.vue#Counter")).toMatchObject({ kind: "class" });
  expect(type("src/Setup.vue#Props")).toMatchObject({ kind: "interface" });
  // Both blocks are one module.
  expect(member("src/Both.vue#shared")).toBeDefined();
  expect(member("src/Both.vue#own")).toBeDefined();
  // OrderList.vue and OrderList.ts are two modules.
  expect(type("src/OrderList.vue")).toBeDefined();
  expect(type("src/OrderList")).toBeDefined();
});

test("with options the component is the module: no type default, members from the top, methods and computed", () => {
  expect(model.types.filter(t => t.id.startsWith("t:vue-cases|src/Options.vue#") || t.id.startsWith("t:vue-cases|src/Define.vue#"))).toEqual([]);
  for (const name of ["data", "mounted", "save", "load", "total", "full"]) expect(member(`src/Options.vue#${name}`), name).toBeDefined();
  // A name in methods and in computed is one node; data, a value in computed and what watch holds are no members.
  expect(model.members.filter(m => m.id === "m:vue-cases|src/Options.vue#total")).toHaveLength(1);
  for (const name of ["busy", "orders", "plain", "watch", "props", "name"]) expect(member(`src/Options.vue#${name}`), name).toBeUndefined();
  expect(member("src/Options.vue#full")).toMatchObject({ kind: "property", nativeKind: "computed" });
  expect(member("src/Options.vue#save")).toMatchObject({ kind: "method", nativeKind: "method", start: 19 });
  expect(member("src/Options.vue#mounted")).toMatchObject({ kind: "method", nativeKind: "option" });
  expect(member("src/Define.vue#setup")).toBeDefined();
  expect(member("src/Define.vue#go")).toBeDefined();
  // A class stays a type, as in any file.
  expect(type("src/Klass.vue#Klass")).toBeDefined();
});

test("what is not read: a template of another language or in another file, a file over 2 MB; a script with errors counts", () => {
  expect(member("src/Pug.vue#~template")).toBeUndefined();
  expect(member("src/Elsewhere.vue#~template")).toBeUndefined();
  expect(member("src/Pug.vue#shown")).toBeDefined();
  expect(type("src/Huge.vue")).toBeUndefined();
  expect(model.warnings.some(w => /larger than 2 MB/.test(w) && w.includes("Huge.vue"))).toBe(true);
  expect(member("src/Broken.vue#ok")).toBeDefined();
  expect(model.warnings.some(w => /syntax errors/.test(w))).toBe(true);
  expect(model.warnings.filter(w => /\.vue files? (is|are) not read/.test(w))).toEqual([]);
  // Without a script the module holds the template alone; <script src> leaves the members in the file it names.
  expect(member("src/NoScript.vue#~template")).toBeDefined();
  expect(member("src/OnlyTemplate.vue#~template")).toBeDefined();
  expect(model.members.filter(m => m.id.startsWith("m:vue-cases|src/External.vue#")).map(m => m.id)).toEqual(["m:vue-cases|src/External.vue#~template"]);
  expect(member("src/Tsx.vue#Item")).toBeDefined();
});

test("a package with a Vue file whose script is TypeScript is TypeScript; one with JavaScript scripts only is not", async () => {
  expect(model.projects[0]!.language).toBe("typescript");
  const js = await exportModel(temp.project({ "package.json": '{"name":"js"}', "src/A.vue": "<script>\nexport default { methods: { go() {} } };\n</script>\n" }, "js"));
  expect(js.projects[0]!.language).toBe("javascript");
});

test("reading a Vue file twice, in any order, gives the same facts", async () => {
  const files = { "package.json": '{"name":"twice"}', "src/Options.vue": VUE["src/Options.vue"]!, "src/Setup.vue": VUE["src/Setup.vue"]!, "src/OrderList.vue": VUE["src/OrderList.vue"]! };
  const a = await exportModel(temp.project(files, "twice-a"));
  const b = await exportModel(temp.project(Object.fromEntries(Object.entries(files).reverse()), "twice-b"));
  const strip = (m: Model) => JSON.stringify({ ...m, source: { ...m.source, analyzedAt: "", solution: "", revision: "", buildInputs: "" } });
  expect(strip(a)).toBe(strip(b));
}, 60_000);

test("a tsconfig whose include names a folder covers the Vue files in it; nothing of vueCompilerOptions is read", async () => {
  const root = temp.project({
    "package.json": '{"name":"named"}',
    "tsconfig.json": '{"include":["src/**/*"],"vueCompilerOptions":{"target":2.7}}',
    "src/A.vue": "<script setup>\nconst a = 1;\n</script>\n",
    "other/B.vue": "<script setup>\nconst b = 1;\n</script>\n",
  }, "named");
  const named = await exportModel(join(root, "tsconfig.json"));
  expect(named.types.map(t => t.id)).toEqual(["t:named|src/A.vue"]);
}, 60_000);
