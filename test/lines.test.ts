import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { linesOf as linesAt, type Analysis } from "../src/analysis.ts";
import { LINES_IN_A_LIST, packLines, type FileRelations, type Relation } from "../src/compiler/facts.ts";
import { MAX_LINES } from "../src/limits.ts";
import { buildModel, revisionOf } from "../src/model/build.ts";
import { analyze } from "../src/session/analyze.ts";
import { REFERENCES } from "./cases.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

let projects = 0;
async function analysed(files: Record<string, string>): Promise<Analysis> {
  return analyze(temp.project({ "package.json": '{"name":"p"}', ...files }, `project ${++projects}`));
}

const row = (r: Relation) => `${r.kind} ${r.from} -> ${r.to.path}#${r.to.key}`;

/** The relations of a file as `kind from -> path#key` with their lines. */
function linesOf(analysis: Analysis, path: string): Record<string, number[] | undefined> {
  const file = analysis.related.files.find(f => f.path === path);
  return Object.fromEntries((file?.relations ?? []).map((r, i) => [row(r), linesAt(file!, i)]));
}

/** Per form of REFERENCES: one relation of its file b and the lines it is found on, read by hand from the code. */
const EXPECTED: Record<string, [string, string, number[]]> = {
  "call, new, and a method of what was made": ["b.ts", "call m:g -> a.ts#m:C.m", [2]],
  "typeof x": ["b.ts", "use m:f -> a.ts#m:config", [3]],
  "keyof typeof x": ["b.ts", "use t:Level -> a.ts#m:LEVELS", [2]],
  "satisfies, as and <T>": ["b.ts", "use m:cast -> a.ts#t:Shape", [3]],
  'obj["name"] and T["name"]': ["b.ts", "call m:f -> a.ts#m:Tool.make(static)", [2]],
  "merged declarations: interface with interface, class with namespace": ["b.ts", "use m:f -> a.ts#m:Tool.v(static)", [3]],
  "module augmentation": ["c.ts", 'use m:f -> b.ts#m:["./a"].Options.extra', [2]],
  "getter and setter": ["b.ts", "use m:f -> a.ts#m:Tool.size", [2]],
  "dynamic import()": ["b.ts", "call m:f -> a.ts#m:main", [1]],
  "JSX with spread": ["b.tsx", "call m:List -> a.tsx#m:Row", [2]],
  "decorators, with and without arguments": ["b.ts", "call m:View.name -> a.ts#m:Input", [3]],
  "export * from, and export * as": ["b.ts", "call m:f -> a.ts#m:helper", [2]],
  "default export: function, class, value, and passed on": ["b.ts", "use m:f -> e.ts#m:value", [5]],
  "super and its members": ["b.ts", "call m:Sub.run -> a.ts#m:Base.run", [2]],
  "computed keys and default values": ["b.ts", "use m:f -> a.ts#m:LIMIT", [3]],
  "import = require and export =": ["b.ts", "call m:f -> a.ts#m:Lib.go(static)", [2]],
  "enum members, also of a const enum": ["b.ts", "use m:f -> a.ts#m:Flag.On", [2]],
  "types in templates, constraints and guards": ["b.ts", "use m:find -> a.ts#m:Entity.id", [3]],
  "a function passed on, not called": ["b.ts", "use m:f -> a.ts#m:done", [2]],
  "a class expression and its methods": ["b.ts", "call m:f -> a.ts#m:Klass.go", [2]],
  "a method of an interface": ["b.ts", "call m:f -> a.ts#m:Repo.save", [2]],
};

test("every form of reference has a line where the expected relation is", () => {
  expect(Object.keys(EXPECTED).sort()).toEqual(REFERENCES.map(r => r.form).sort());
});

test.each(REFERENCES)("a reference by $form has its line", async ({ form, files }) => {
  const [file, relation, lines] = EXPECTED[form]!;
  const analysis = await analysed(files);
  expect(linesOf(analysis, file)[relation], JSON.stringify(linesOf(analysis, file))).toEqual(lines);
  // Every relation found in code has lines: distinct, ascending, in the file, at most as many as places.
  const barrels = new Set(analysis.read.files.filter(f => f.barrel).map(f => f.path));
  for (const f of analysis.related.files.filter(f => !barrels.has(f.path))) {
    const length = files[f.path]!.split("\n").length;
    for (const [i, r] of f.relations.entries()) {
      const lines = linesAt(f, i);
      expect(lines, `${f.path} ${row(r)}`).toBeDefined();
      expect(lines!.length).toBeGreaterThan(0);
      expect(lines!.length).toBeLessThanOrEqual(Math.min(r.count, MAX_LINES));
      expect([...new Set(lines)].sort((a, b) => a - b)).toEqual(lines);
      expect(Math.max(...lines!)).toBeLessThanOrEqual(length);
    }
  }
}, 60_000);

test("more places than MAX_LINES keep the first lines and the whole count", async () => {
  const calls = Array.from({ length: 250 }, (_, i) => (i % 2 === 0 ? "  f();" : "  f(); f();")).join("\n");
  const analysis = await analysed({ "a.ts": "export function f() {}\n", "b.ts": `import { f } from './a';\nexport function g() {\n${calls}\n}\n` });
  const file = analysis.related.files.find(f => f.path === "b.ts")!, at = file.relations.findIndex(r => r.to.key === "m:f");
  expect(file.relations[at]!.count).toBe(375);
  expect(linesAt(file, at)).toEqual(Array.from({ length: MAX_LINES }, (_, i) => i + 3));
}, 60_000);

test("what a file only passes on has no line", async () => {
  const analysis = await analysed({
    "a.ts": "export function f() {}\n", "index.ts": "export * from './a';\n", "b.ts": "import { f } from './index';\nexport function g() { f(); }\n",
    // A framework calls the barrel, so it is in the model with what it passes on.
    "app/page.ts": "export * from '../a';\n", "next.config.js": "module.exports = {};\n",
  });
  for (const f of analysis.related.files) for (const [i, r] of f.relations.entries()) if (r.from === "t:" && r.kind === "use" && f.path.endsWith("page.ts")) expect(linesAt(f, i)).toBeUndefined();
  expect(linesOf(analysis, "b.ts")["call m:g -> a.ts#m:f"]).toEqual([2]);
}, 60_000);

test("the places of a .vue count their lines in the .vue: script and template", async () => {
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
  const analysis = await analysed({ "src/List.vue": list, "src/Row.vue": "<template><li>row</li></template>\n", "src/sum.ts": "export function total() { return 1; }\n" });
  expect(linesOf(analysis, "src/List.vue")).toEqual(expect.objectContaining({
    "call m:save -> src/sum.ts#m:total": [4],
    "call m:~template -> src/Row.vue#t:": [9],
    "use m:~template -> src/List.vue#m:save": [9],
    "call m:~template -> src/sum.ts#m:total": [11],
  }));
}, 60_000);

test("the places of a template file count their lines in that file", async () => {
  const orders = fileURLToPath(new URL("./fixtures/angular/orders", import.meta.url));
  const files = Object.fromEntries(readdirSync(join(orders, "src/app")).map(f => [`src/app/${f}`, readFileSync(join(orders, "src/app", f), "utf8")]));
  const analysis = await analysed(files);
  const found = linesOf(analysis, "src/app/order-list.component.ts");
  expect(found).toEqual(expect.objectContaining({
    "use m:OrderListComponent.~template -> src/app/order-list.component.ts#m:OrderListComponent.busy": [3],
    "call m:OrderListComponent.~template -> src/app/order-list.component.ts#m:OrderListComponent.save": [7],
    "call m:OrderListComponent.~template -> src/app/money.pipe.ts#t:MoneyPipe": [10],
  }));
}, 60_000);

test("lines are in neither the model nor its revision", async () => {
  const analysis = await analysed(REFERENCES[0]!.files);
  const without: Analysis = { ...analysis, related: { ...analysis.related, files: analysis.related.files.map(({ lines: _, ...f }) => f) } };
  expect(analysis.related.files.some(f => f.lines)).toBe(true);
  expect(revisionOf(analysis, "1.0.0", undefined)).toBe(revisionOf(without, "1.0.0", undefined));
  const at = new Date("2026-01-01T00:00:00Z");
  expect(JSON.stringify(buildModel(analysis, { providerVersion: "1.0.0", analyzedAt: at, stamp: undefined }))).toBe(JSON.stringify(buildModel(without, { providerVersion: "1.0.0", analyzedAt: at, stamp: undefined })));
}, 60_000);

test("the client keeps the lines of a file in one array, the relations without a list of their own", async () => {
  const analysis = await analysed({ "a.ts": "export function f() {}\nexport function h() {}\n", "b.ts": "import { f, h } from './a';\nexport function g() {\n  f();\n  h();\n  f();\n}\n" });
  const file = analysis.related.files.find(f => f.path === "b.ts")!;
  for (const r of file.relations) expect(Object.keys(r)).not.toContain("lines");
  // Where the lines of each relation start, then the lines.
  expect(file.lines![0]).toBe(file.relations.length + 1);
  expect(linesAt(file, file.relations.findIndex(r => r.to.key === "m:f" && r.from === "m:g"))).toEqual([3, 5]);
}, 60_000);

test("a small file keeps its lines in a list, a large one in an Int32Array: a typed array costs some 200 bytes before its first value", () => {
  const to = { path: "a.ts", key: "m:f" };
  const relations = (n: number, lines: (i: number) => number[] | undefined): Relation[] =>
    Array.from({ length: n }, (_, i) => {
      const at = lines(i);
      return { from: `m:g${i}`, to, kind: "call" as const, count: 1, ...(at ? { lines: at } : {}) };
    });
  // Only the relations matter here.
  const fileOf = (given: Relation[]) => ({ path: "b.ts", relations: given, missingModules: [] }) as unknown as FileRelations;
  for (const [n, kind] of [[3, Array], [40, Int32Array]] as const) {
    const given = relations(n, i => i % 3 === 1 ? undefined : [i + 1, i + 7]);
    const packed = packLines(fileOf(given));
    expect(packed.lines).toBeInstanceOf(kind);
    expect(packed.lines!.length).toBe(n + 1 + given.reduce((sum, r) => sum + (r.lines?.length ?? 0), 0));
    expect(packed.relations.map((_, i) => linesAt(packed, i))).toEqual(given.map(r => r.lines));
    for (const r of packed.relations) expect(Object.keys(r)).not.toContain("lines");
  }
  const none = fileOf(relations(2, () => undefined));
  expect(packLines(none)).toBe(none);
  expect(LINES_IN_A_LIST).toBe(32);
});
