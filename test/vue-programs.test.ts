import ts from "typescript";
import { afterAll, expect, test } from "vitest";
import { Programs } from "../src/compiler/programs.ts";
import { Relator } from "../src/compiler/relations.ts";
import { VueFiles } from "../src/compiler/vue.ts";
import { exportModel } from "../src/export.ts";
import { findEntry } from "../src/intake/project.ts";
import { isSource } from "../src/files.ts";
import type { Model } from "../src/model/model.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

/** Relations between members and between types as `call a#f -> b#g`, with the count when there is more than one. */
function relations(model: Model): string[] {
  const short = (id: string) => id.replace(/^[tm]:[^|]+\|/, "");
  const { kinds, rows } = model.memberEdgesCompact;
  const members = rows.map(([from, to, kind, count]) => `${kinds[kind]} ${short(model.members[from]!.id)} -> ${short(model.members[to]!.id)}${count > 1 ? ` ${count}` : ""}`);
  const types = model.edges.map(e => `${e.kind} ${short(e.from)} -> ${short(e.to)}${e.count > 1 ? ` ${e.count}` : ""}`);
  return [...members, ...types].sort();
}

const card = "<script setup lang=\"ts\">\nexport interface Item { id: number }\nfunction pick() {}\n</script>\n<template><b @click=\"pick\">card</b></template>\n";

test("a .ts file that imports a .vue and a package beside it by name finds the source of both", async () => {
  // proxyCreateProgram of the tools would take over the resolution of this file and lose the package.
  const model = await exportModel(temp.project({
    ".git/HEAD": "", "package.json": '{"name":"ws","private":true,"workspaces":["packages/*"]}',
    "packages/lib/package.json": '{"name":"@ws/lib","main":"dist/index.js"}',
    "packages/lib/src/index.ts": "export function util() { return 1; }\n",
    "packages/app/package.json": '{"name":"app","dependencies":{"@ws/lib":"*"}}',
    "packages/app/src/Card.vue": card,
    "packages/app/src/main.ts": "import Card from './Card.vue';\nimport { util } from '@ws/lib';\nexport function start() { util(); return Card; }\n",
  }, "beside"));
  expect(relations(model)).toEqual(expect.arrayContaining(["call src/main#start -> src/index#util", "use src/main -> src/Card.vue"]));
  expect(model.warnings.filter(w => /leads? to no file|not installed/.test(w))).toEqual([]);
}, 60_000);

test("an alias from paths, and declare module \"*.vue\" beside the real file", async () => {
  const model = await exportModel(temp.project({
    "package.json": '{"name":"app"}',
    "tsconfig.json": '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}},"include":["src"]}',
    "src/components/Card.vue": card,
    "src/shims.d.ts": "declare module '*.vue' { const component: unknown; export default component; }\n",
    "src/main.ts": "import Card from '@/components/Card.vue';\nimport type { Item } from './components/Card.vue';\nimport Gone from './components/Gone.vue';\nexport function start(i: Item) { return [Card, Gone, i]; }\n",
  }, "alias"));
  const all = relations(model);
  // The real file wins over the description of all .vue files.
  expect(all).toEqual(expect.arrayContaining(["use src/main -> src/components/Card.vue", "use src/main -> src/components/Card.vue#Item"]));
  // The file that is not there is missing; the description of *.vue stands for it.
  expect(model.warnings.filter(w => /leads? to no file/.test(w))).toEqual([]);
  expect(all.filter(r => r.includes("shims"))).toEqual([]);
}, 60_000);

test("an import of a .vue that is not there is a missing module, without a description of *.vue", async () => {
  const model = await exportModel(temp.project({
    "package.json": '{"name":"app"}',
    "src/main.ts": "import Gone from './Gone.vue';\nexport const g = Gone;\n",
  }, "missing"));
  expect(model.warnings.filter(w => /leads? to no file/.test(w)).join("\n")).toContain("./Gone.vue");
}, 60_000);

// ---- at the functions inside the compiler process ----

/**
 * A project of one program, related in this process as the compiler process relates it. Its root is what the entry finds,
 * the path behind links, as a request has it (on macOS the temporary folder lies behind /var; a project given through a link
 * is tested in test/linked.test.ts).
 */
function related(files: Record<string, string>, name: string) {
  const { root } = findEntry(temp.project({ "package.json": '{"name":"p"}', ...files }, name));
  const paths = Object.keys(files).filter(isSource);
  const programs = new Programs({ type: "relate", root, boundary: root, packages: [], programs: [{ config: undefined, files: paths, context: [] }], answer: [0] });
  const program = programs.create(paths.map(p => programs.absolute(p)), undefined);
  const relator = new Relator(program, file => paths.find(p => programs.absolute(p).toLowerCase() === file.fileName.toLowerCase()), undefined, programs.vue);
  /** Each place of a file as `line kind target`, by line. */
  const places = (path: string) => {
    const found: string[] = [];
    relator.relations(programs.absolute(path), path, (from, to, kind, line) => found.push(`${line} ${kind} ${from} -> ${to.map(t => `${t.path}#${t.key}`).join(" ")}`));
    return found.sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
  };
  return { program, places };
}

const list = [
  '<script setup lang="ts">',
  "import Row from './Row.vue';",
  "import { total } from './sum';",
  "function save() { return total(); }",
  "</script>",
  "",
  "<template>",
  "  <ul>",
  "    <Row v-for=\"i in 3\" :key=\"i\" @click=\"save\" />",
  "  </ul>",
  "  <p>{{ total() }}</p>",
  "</template>",
  "",
].join("\n");

test("each place of a .vue has its line in the file, the template's and the script's", () => {
  const { places } = related({ "src/List.vue": list, "src/Row.vue": "<template><li>row</li></template>\n", "src/sum.ts": "export function total() { return 1; }\n" }, "lines");
  expect(places("src/List.vue")).toEqual([
    "4 call m:save -> src/sum.ts#m:total",
    "9 call m:~template -> src/Row.vue#t:",
    "9 use m:~template -> src/List.vue#m:save",
    "11 call m:~template -> src/sum.ts#m:total",
  ]);
}, 60_000);

test("the program holds the .vue files by their own path, and the types of vue beside the libraries", () => {
  const { program } = related({ "src/List.vue": list, "src/Row.vue": "<template><li>row</li></template>\n", "src/sum.ts": "export function total() { return 1; }\n" }, "files");
  const names = program.getSourceFiles().map(f => f.fileName.replaceAll("\\", "/"));
  expect(names.filter(n => n.endsWith(".vue")).map(n => n.slice(-12)).sort()).toEqual(["src/List.vue", "/src/Row.vue"].sort());
  expect(names.filter(n => n.includes("ecmascope-vue-types") || n.includes("language-core/types")).length).toBeGreaterThan(0);
}, 60_000);

test("a name of a Vue file resolves as with the language tools of Vue: its code, declarations beside JavaScript, a library", () => {
  const root = temp.project({
    "package.json": '{"name":"p"}',
    "src/A.vue": card,
    "src/B.vue": "<script>\nexport default { name: 'B' };\n</script>\n",
    "src/C.vue": "<script>\nexport default { name: 'C' };\n</script>\n",
    "src/C.vue.d.ts": "declare const c: unknown;\nexport default c;\n",
    "src/D.vue": "<script setup lang=\"tsx\">\nconst d = 1;\n</script>\n",
    "node_modules/lib/package.json": '{"name":"lib"}',
    "node_modules/lib/X.vue": card,
  }, "resolve");
  const vue = new VueFiles(path => ts.sys.readFile(path), path => path.toLowerCase());
  const resolve = vue.resolver(ts.sys);
  const from = `${root}/src/main.ts`.replaceAll("\\", "/");
  const options: ts.CompilerOptions = { allowJs: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const found = ["./A.vue", "./B.vue", "./C.vue", "./D.vue", "./Gone.vue", "lib/X.vue"].map(name => {
    const r = resolve(name, from, options, undefined, undefined, undefined);
    return r && `${name} ${r.resolvedFileName.slice(r.resolvedFileName.lastIndexOf("/", r.resolvedFileName.lastIndexOf("/") - 1) + 1)} ${r.extension}${r.isExternalLibraryImport ? " library" : ""}`;
  });
  expect(found).toEqual([
    "./A.vue src/A.vue .ts",
    "./B.vue src/B.vue .js",
    "./C.vue src/C.vue.d.ts .ts",
    "./D.vue src/D.vue .tsx",
    undefined,
    "lib/X.vue lib/X.vue .ts library",
  ]);
}, 60_000);
