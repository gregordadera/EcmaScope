import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Disk } from "../src/compiler/disk.ts";
import { Compiler } from "../src/compiler/client.ts";
import { exportModel } from "../src/export.ts";
import { MAX_DECLARATION_BYTES } from "../src/limits.ts";
import type { Model } from "../src/model/model.ts";
import { CONTROLS, OBJECTS, REFERENCES } from "./cases.ts";
import { TempFolder } from "./temp.ts";

let temp: TempFolder;
beforeEach(() => { temp = new TempFolder(); });
afterEach(() => temp.remove());

const pkg = (name: string, more: object = {}) => JSON.stringify({ name, ...more });
const short = (id: string) => id.replace(/^[tm]:p\|/, "").replace(/^[tm]:/, "");

/** Relations between members as `call a#f -> b#g`, with the count when there is more than one. */
function between(model: Model): string[] {
  const { kinds, rows } = model.memberEdgesCompact;
  return rows.map(([from, to, kind, count]) => `${kinds[kind]} ${short(model.members[from]!.id)} -> ${short(model.members[to]!.id)}${count > 1 ? ` ${count}` : ""}`).sort();
}
const betweenTypes = (model: Model) => model.edges.map(e => `${e.kind} ${short(e.from)} -> ${short(e.to)}${e.count > 1 ? ` ${e.count}` : ""}`).sort();

async function read(files: Record<string, string>): Promise<Model> {
  return exportModel(temp.project({ "package.json": pkg("p"), ...files }, `project ${++projects}`));
}
let projects = 0;

// ---- kinds ----

test.each(REFERENCES)("a reference by $form gives its relation", async ({ files, gives }) => {
  const model = await read(files);
  expect([...between(model), ...betweenTypes(model)]).toEqual(expect.arrayContaining(gives));
});

test.each([...CONTROLS, ...OBJECTS])("control: $form", async ({ files, gives, not = [] }) => {
  const all = await read(files).then(model => [...between(model), ...betweenTypes(model)]);
  expect(all).toEqual(expect.arrayContaining(gives));
  // A wrong relation is wrong however often it comes; `not` names a count only when that count is what must not be.
  const once = all.map(r => r.replace(/ \d+$/, ""));
  for (const wrong of not) expect(/ \d+$/.test(wrong) ? all : once).not.toContain(wrong);
});

test("a call is whatever runs something: function, constructor, super, tag, decorator, component", async () => {
  const model = await read({
    "a.ts": "export function f() {}\nexport class A { constructor() {} static make() { return new A(); } again() { this.again(); } }\nexport class B {}\nexport const tag = (s: TemplateStringsArray) => s; export const mark = (x: unknown, y: unknown) => {};",
    "b.tsx": "import { f, A, B, tag, mark } from './a';\nimport * as all from './a';\nfunction View() { return <div />; }\nexport function run() { f(); (f)(); f!(); f?.(); new A(); new B(); A.make(); tag`x`; all.f(); return <View />; }\nclass C extends A { constructor() { super(); } }\n@mark class D {}",
  });
  expect(between(model)).toEqual([
    "call a#A.make(static) -> a#A.constructor", "call b#C.constructor -> a#A.constructor",
    "call b#run -> a#A.constructor", "call b#run -> a#A.make(static)", "call b#run -> a#f 5", "call b#run -> a#tag", "call b#run -> b#View",
  ]);
  expect(betweenTypes(model)).toEqual(["call b -> a 6", "call b -> a#A 2", "call b -> a#B", "call b#C -> a#A", "call b#D -> a", "inherit b#C -> a#A"]);
});

test("inherit is what extends and implements name; everything else is a use", async () => {
  const model = await read({
    "a.ts": "export interface I { x: number }\nexport interface J<T> extends I { y: T }\nexport class Base {}\nexport const mixin = (b: typeof Base) => b;\nexport enum E { One }\nexport namespace N { export interface Inner {} export const z = 1; }",
    "b.ts": "import type { I, J } from './a'; import { Base, E, mixin, N } from './a';\nclass K extends Base implements J<I> { x = 1; y = { x: E.One }; }\nclass M extends mixin(Base) {}\ntype X = I['x'];\ntype Y = N.Inner | keyof I;\nconst last = N.z + Number(N['z']);\nconst is = (k: unknown): k is K => k instanceof K;\nconst Mixed = mixin(Base);\nclass O extends Mixed {}",
  });
  expect(betweenTypes(model)).toEqual([
    "call b -> a", "call b#M -> a", "inherit a#J -> a#I", "inherit b#K -> a#Base", "inherit b#K -> a#J", "use a -> a#Base",
    "use b -> a#Base", "use b -> a#N 2", "use b -> b#K 2", "use b#K -> a#E", "use b#K -> a#I", "use b#M -> a#Base", "use b#O -> b", "use b#X -> a#I 2", "use b#Y -> a#I", "use b#Y -> a#N.Inner",
  ]);
  expect(between(model)).toContain("use b#last -> a#N.z(static) 2");
});

test("an import line says nothing yet; loading a module for what it does is a use of it", async () => {
  const model = await read({
    "a.ts": "export const a = 1; export type A = 1;", "all.ts": "export * from './a'; export { a as renamed } from './a';",
    "unused.ts": "import { a } from './a'; import type { A } from './a'; export { a }; export default a;",
    "effect.ts": "import './a';", "lazy.ts": "export const page = () => import('./a');\nexport type T = typeof import('./a');\nexport type U = import('./a').A;",
    "user.ts": "import { renamed } from './all'; export const b = renamed;",
    "top.cjs": "const { a } = require('./a'); exports.later = () => require('./a');",
  });
  expect(betweenTypes(model)).toEqual([
    "use effect -> a", "use lazy -> a", "use lazy#T -> a", "use lazy#U -> a#A", "use top -> a", "use user -> a",
  ]);
  expect(between(model)).toEqual(["use user#b -> a#a"]);
});

test("properties count where they are read, filled or taken apart", async () => {
  const model = await read({
    "a.tsx": "export interface Order { id: string; total: number; note?: string }\nexport interface Props { order: Order }\nexport function Row({ order }: Props) { return <p>{order['id']}</p>; }",
    "b.tsx": "import { Row, type Order } from './a';\nconst total = 1;\nexport const make = (): Order => ({ id: 'x', total, 'note': '' });\nexport const list = (o: Order) => <Row order={o} />;\nexport const read = ({ id, total: t, ...rest }: Order) => rest.note;",
  });
  expect(between(model)).toEqual([
    "call b#list -> a#Row", "use a#Row -> a#Order.id", "use a#Row -> a#Props.order",
    "use b#list -> a#Props.order", "use b#make -> a#Order.id", "use b#make -> a#Order.note", "use b#make -> a#Order.total", "use b#make -> b#total",
    "use b#read -> a#Order.id", "use b#read -> a#Order.note", "use b#read -> a#Order.total",
  ]);
});

test("of the variants of a union those count that are meant", async () => {
  const model = await read({
    "a.ts": "export interface Circle { kind: 'circle'; r: number }\nexport interface Square { kind: 'square'; side: number }\nexport type Shape = Circle | Square;",
    "b.ts": "import type { Shape } from './a';\nexport const make = (): Shape => ({ kind: 'square', side: 1 });\nexport const kind = (s: Shape) => s.kind;\nexport const size = (s: Shape) => s.kind === 'circle' ? s.r : s.side;",
  });
  expect(between(model)).toEqual([
    "use b#kind -> a#Circle.kind", "use b#kind -> a#Square.kind", "use b#make -> a#Square.kind", "use b#make -> a#Square.side",
    "use b#size -> a#Circle.kind", "use b#size -> a#Circle.r", "use b#size -> a#Square.kind", "use b#size -> a#Square.side",
  ]);
});

test("in JavaScript JSDoc holds the types, and CommonJS the exports", async () => {
  const model = await read({
    "a.js": "/** @typedef {{ id: string }} Order */\nfunction Cart() { this.items = []; }\nCart.prototype.add = function () { return this.items; };\nmodule.exports = { Cart, help() {} };",
    "b.js": "const { Cart } = require('./a');\nconst a = require('./a');\n/** @param {import('./a').Order} o */\nfunction run(o) { a.help(); return new Cart(); }\nrun();",
  });
  expect(between(model)).toEqual(["call b#run -> a#Cart", "call b#run -> a#help", "call b#~top -> b#run", "use a#~top -> a#Cart 2"]);
});

// ---- names that mislead ----

test("a property the compiler makes up leads nowhere", async () => {
  const model = await read({
    "a.ts": "export const other = () => { const all = [{ error: 1 }, { data: 1 }]; return all[0]!.error; };",
    "b.ts": "export const load = (x: boolean) => { if (x) return { error: 'no' }; return { data: 2 }; };",
    "c.ts": "import { load } from './b';\nexport const show = () => { const { error, data } = load(true); return [error, data]; };",
  });
  expect(between(model)).toEqual(["call c#show -> b#load", "use c#show -> b#load 2"]);
});

test("a value written into something unknown does not declare it", async () => {
  const model = await read({
    "a.js": "process.exitCode = 1; process.env.MODE = 'test'; console.memory.x = 1;",
    "b.js": "const mode = process.env.MODE; process.exitCode = 2; process.exit(mode);",
  });
  expect(betweenTypes(model)).toEqual([]);
});

test("scripts that share names with each other or the browser mean their own", async () => {
  const model = await read({
    "a.js": "const root = 1; function go() { return root; }",
    "b.js": "const root = 2; const frames = () => root; class Cart { constructor() {} }\nfunction go(root) { return root; } frames(); go(); new Cart();",
    "c.js": "const only = 1; only;", "d.js": "only;",
  });
  expect(between(model)).toEqual([
    "call b#~top -> b#Cart.constructor", "call b#~top -> b#frames", "call b#~top -> b#go", "use a#go -> a#root", "use b#frames -> b#root", "use c#~top -> c#only", "use d#~top -> c#only",
  ]);
});

test("a name that many scripts declare leads nowhere, unless the file has its own", async () => {
  const scripts = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`case${i}.ts`, `interface Shape { side: number }\nclass Only${i} { go() {} }`]));
  const use = { "use.ts": "function draw(s: Shape) { return s.side; }\nfunction run() { new Only1().go(); }" };
  const few = await read({ ...scripts(10), ...use });
  expect(betweenTypes(few).filter(e => e.includes("#Shape"))).toHaveLength(10);
  // Files count, not declarations.
  const twice = await read({ ...scripts(10), "case0.ts": "interface Shape { side: number }\ninterface Shape { top: number }", ...use });
  expect(betweenTypes(twice).filter(e => e.includes("#Shape"))).toHaveLength(10);
  expect(betweenTypes(await read({ ...scripts(11), ...use }))).toEqual(["call use -> case1#Only1 2"]);
  const own = await read({ ...scripts(11), "use.ts": "interface Shape { side: number }\nfunction draw(s: Shape) { return s.side; }" });
  expect(betweenTypes(own)).toEqual(["use use -> use#Shape 2"]);
  // Modules that add to one global type do so on purpose.
  const modules = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`m${i}.ts`, `export const a${i} = 1; declare global { interface Registry { r${i}: number } }`]));
  expect(betweenTypes(await read({ ...modules, "use.ts": "export type All = keyof Registry;" })).length).toBeGreaterThan(10);
});

test("a library can spread one name over as many files as it likes", async () => {
  const parts = Array.from({ length: 11 }, (_, i) => i);
  const model = await read({
    ...Object.fromEntries(parts.map(i => [`node_modules/@types/glob/part${i}.d.ts`, `interface Glob { p${i}: number }`])),
    "node_modules/@types/glob/package.json": pkg("@types/glob", { version: "1.0.0", types: "index.d.ts" }),
    "node_modules/@types/glob/index.d.ts": `${parts.map(i => `/// <reference path="part${i}.d.ts" />`).join("\n")}\ninterface Glob { (): number }\ndeclare namespace Glob { let a: number }\n`,
    "a.ts": "export const run = (g: Glob) => g(), n = Glob(1);",
  });
  // Nothing leads nowhere; `g()` calls the parameter.
  expect(model.warnings).toEqual(["1 of 2 calls (50 %) are of parameters and functions declared inside another; they stay inside it and have no relation."]);
});

test("a namespace in several files stands for what is taken from it", async () => {
  const model = await read({ "a.ts": "namespace App { export class Cart { static empty() {} } }", "b.ts": "namespace App { export class Order {} }", "use.ts": "function f() { App.Cart.empty(); }\nlet order: App.Order;" });
  expect(betweenTypes(model)).toEqual(["call use -> a#App.Cart", "use use -> b#App.Order"]);
});

test("a value that shares its name with a namespace is meant when what follows belongs to the value", async () => {
  const model = await read({
    "service.ts": "export class Service { use() {} }",
    "client.ts": "import { Service } from './service';\nexport const Client = new Service();\nexport declare namespace Client { interface Options { a: 1 } }",
    "value.ts": "import { Client } from './client';\nexport const value = () => Client.use();",
    "type.ts": "import type { Client } from './client';\nexport const type = (o: Client.Options) => {};",
    "make.ts": "export function make() {}\nexport namespace make { export const size = 1; }",
    "size.ts": "import { make } from './make';\nexport const size = () => make.size;",
  });
  expect(between(model)).toEqual(["call value#value -> service#Service.use", "use size#size -> make#make.size(static)", "use value#value -> client#Client"]);
  expect(betweenTypes(model).filter(r => r.startsWith("use type"))).toEqual(["use type -> client#Client.Options"]);
});

test("a description of pictures is no target, one of a global type is", async () => {
  const model = await read({
    "env.d.ts": "declare module '*.svg' { const url: string; export default url; }\ninterface Window { shop: string }\ndeclare const VERSION: string;",
    "a.ts": "import logo from './logo.svg';\nexport const a = () => [logo, window.shop, VERSION];",
    // The type is the browser's, though the project adds to it.
    "b.ts": "export const b = (w: Window) => w;",
  });
  expect(betweenTypes(model)).toEqual(["use a -> env", "use a -> env#Window"]);
  expect(between(model)).toEqual(["use a#a -> env#VERSION", "use a#a -> env#Window.shop"]);
  expect(model.warnings).toEqual([]);
});

// ---- where an import leads ----

test("the name of a package of the repository leads to its source, whatever it says about built files", async () => {
  const lib = (name: string, manifest: object, files: string[]) => Object.fromEntries([[`libs/${name}/package.json`, pkg(name, manifest)], ...files.map(f => [`libs/${name}/${f}`, "export const x = 1;"])]);
  const model = await read({
    ".git/HEAD": "", "package.json": pkg("p", { workspaces: ["libs/*", "libs/@s/*"] }),
    ...lib("main", { main: "./dist/index.js" }, ["src/index.ts"]),
    ...lib("exports", { exports: { ".": { types: "./dist/types/main.d.ts", import: "./dist/esm/main.js" }, "./*": "./build/*.js" } }, ["src/main.ts", "src/deep/one.ts"]),
    ...lib("@s/plain", {}, ["index.ts", "sub.ts", "types/index.ts"]),
    ...lib("bundled", { exports: { ".": "./dist/bundle.mjs", "./*": "./dist/*.js", "./deep/*": "./dist/inner/*.js" } }, ["src/index.ts", "src/inner/a.ts", "src/deep/a.ts"]),
    ...lib("js", { main: "lib/index.js" }, ["lib/index.js"]),
    ...lib("own", { imports: { "#inner": "./dist/inner.js" } }, ["src/inner.ts"]), "libs/own/src/index.ts": "import { x } from '#inner'; export const y = x;",
    "a.ts": ["main", "exports", "exports/deep/one", "@s/plain", "@s/plain/sub", "@s/plain/types", "js", "./libs/main/dist/index.js", "bundled", "bundled/deep/a", "main/other/index"].map((m, i) => `import { x as x${i} } from '${m}'; export const a${i} = x${i};`).join("\n"),
  });
  expect(between(model)).toEqual([
    "use a#a0 -> main|src/index#x", "use a#a1 -> exports|src/main#x", "use a#a2 -> exports|src/deep/one#x", "use a#a3 -> @s/plain|index#x",
    "use a#a4 -> @s/plain|sub#x", "use a#a5 -> @s/plain|types/index#x", "use a#a6 -> js|lib/index#x", "use a#a7 -> main|src/index#x",
    "use a#a8 -> bundled|src/index#x", "use a#a9 -> bundled|src/inner/a#x",
    "use own|src/index#y -> own|src/inner#x",
  ]);
  expect(model.warnings).toEqual(["1 import leads to no file: main/other/index in a.ts"]);
});

test("an installed package stays outside, and what is missing is named", async () => {
  const model = await read({
    "node_modules/lib/package.json": pkg("lib", { types: "index.d.ts" }), "node_modules/lib/index.d.ts": "export declare function run(): { go(): void };",
    "node_modules/@types/node/package.json": pkg("@types/node"), "node_modules/@types/node/index.d.ts": "declare module 'node:fs' { export function read(): void }",
    "tsconfig.json": `{"compilerOptions":{"types":[],"paths":{"@/*":["./src/*"]}}}`,
    "a.ts": "import { run } from 'lib'; import { read } from 'node:fs'; import gone from '@org/gone/sub'; import { x } from './nowhere'; import y from '@/other'; import './style.css'; import zlib from 'node:zlib';\nrun().go(); read(); gone(); x(); zlib();",
  });
  expect(betweenTypes(model)).toEqual([]);
  expect(model.warnings).toEqual([
    "2 imported packages are not installed; relations that need their types are missing: @org/gone, @types/node",
    "2 imports lead to no file: ./nowhere in a.ts, @/other in a.ts",
    "3 of 6 calls (50 %) lead to something that could not be found, and have no relation: 3 of an import that leads nowhere.",
  ]);
});

test("nothing outside the repository is read, whatever way leads there", async () => {
  const outside = temp.project({ "secret.ts": "export const secret = { word: 1 };", "lib/package.json": pkg("lib", { types: "index.d.ts" }), "lib/index.d.ts": "export const secret: { word: 1 };" }, "outside");
  const root = temp.project({
    ".git/HEAD": "", "package.json": pkg("p", { main: "../outside/secret.ts", imports: { "#s": "../outside/secret.ts" } }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { alias: ["../outside/secret.ts"], absolute: [`${outside.replaceAll("\\", "/")}/secret.ts`] }, typeRoots: ["../outside"] } }),
    "a.ts": `/// <reference path="../outside/secret.ts" />\n${["../outside/secret", "alias", "absolute", "#s", "p", "lib", "./linked/secret"].map((m, i) => `import { secret as s${i} } from '${m}'; s${i}.word.toFixed();`).join("\n")}`,
  });
  mkdirSync(join(root, "node_modules"));
  symlinkSync(join(outside, "lib"), join(root, "node_modules", "lib"), "junction");
  symlinkSync(outside, join(root, "linked"), "junction");
  const model = await exportModel(root);
  expect(model.edges).toEqual([]);
  // Had one of them been read, its call would lead somewhere.
  expect(model.warnings.at(-1)).toContain("7 of 7 calls");
  expect(model.warnings.join()).not.toContain("ecmascope-test");
});

test("a name that two packages share leads to neither", async () => {
  const twin = (n: number) => ({ [`twin${n}/package.json`]: pkg("twin"), [`twin${n}/index.ts`]: "export const twin = 1;" });
  const model = await exportModel(temp.project({ ".git/HEAD": "", ...twin(1), ...twin(2), "app/package.json": pkg("p"), "app/a.ts": "import { twin } from 'twin'; export const a = twin;" }));
  expect(between(model)).toEqual([]);
  expect(model.warnings).toEqual(["1 imported package is not installed; relations that need its types are missing: twin"]);
});

test("a link that stays inside leads to the file itself", async () => {
  const root = temp.project({ "package.json": pkg("p"), "src/a.ts": "export const a = 1;", "b.ts": "import { a } from './linked/a'; export const b = a;" });
  symlinkSync(join(root, "src"), join(root, "linked"), "junction");
  expect(between(await exportModel(root))).toEqual(["use b#b -> src/a#a"]);
});

test("the disk the compiler sees ends at the boundary", () => {
  const outside = temp.project({ "secret/s.ts": "1" }, "outside"), root = realpathSync.native(temp.project({ "in/a.ts": "1" }));
  symlinkSync(join(outside, "secret"), join(root, "out"), "junction");
  const disk = new Disk(root);
  writeFileSync(join(root, "long.json"), " ".repeat(MAX_DECLARATION_BYTES + 1));
  expect([disk.fileExists(join(root, "long.json")), disk.readFile(join(root, "long.json")) === undefined]).toEqual([true, true]);
  expect([join(root, "in", "a.ts"), join(root, "out", "s.ts"), join(outside, "secret", "s.ts"), join(root, "..", "outside", "secret", "s.ts"), `${root}x`].map(f => disk.fileExists(f))).toEqual([true, false, false, false, false]);
  expect([join(root, "in"), join(root, "out"), outside].map(f => disk.directoryExists(f))).toEqual([true, false, false]);
  expect([disk.real(join(root, "out")), disk.readFile(join(root, "out", "s.ts")), disk.directories(outside)]).toEqual([undefined, undefined, []]);
});

// ---- programs ----

test("each file is read with the options of its tsconfig, a test with those of the nearest", async () => {
  const model = await read({
    "tsconfig.json": `{"files":[],"references":[{"path":"./one"},{"path":"./two"}]}`,
    ...Object.fromEntries(["one", "two"].flatMap(f => [
      [`${f}/tsconfig.json`, `{"compilerOptions":{"composite":true,"paths":{"~/*":["./src/*"]}},"include":["src"]}`],
      // Covers everything, but is only there to be extended.
      [`${f}/tsconfig.base.json`, "{}"],
      [`${f}/src/x.ts`, `export const ${f} = 1;`], [`${f}/src/y.ts`, `import { ${f} } from '~/x'; export const y = ${f};`], [`${f}/test/z.ts`, `import { ${f} } from '~/x'; export const z = ${f};`],
    ])),
    "script.ts": "import { one } from '~/x'; export const s = one;",
  });
  expect(between(model)).toEqual(["use one/src/y#y -> one/src/x#one", "use one/test/z#z -> one/src/x#one", "use two/src/y#y -> two/src/x#two", "use two/test/z#z -> two/src/x#two"]);
  expect(model.warnings).toEqual(["1 import leads to no file: ~/x in script.ts"]);
});

test("a file that only a tsconfig for tests covers is a test", async () => {
  const files = {
    "src/a.ts": "", "src/a.check.ts": "", "checks/b.ts": "", "tsconfig.json": `{"files":[],"references":[{"path":"./tsconfig.app.json"},{"path":"./tsconfig.spec.json"}]}`,
    "tsconfig.app.json": `{"include":["src"],"exclude":["src/*.check.ts"]}`, "tsconfig.spec.json": `{"include":["src/*.check.ts","checks","src/a.ts"]}`,
  };
  const tests = (model: Model) => model.types.filter(t => t.project.endsWith(".test")).map(t => short(t.id));
  expect(tests(await read(files))).toEqual(["checks/b", "src/a.check"]);
  // Alone, it is the only tsconfig there is.
  expect(tests(await read({ ...files, "tsconfig.json": "{}", "tsconfig.app.json": "{}" }))).toEqual([]);
  expect(tests(await read({ "src/a.ts": "", "tsconfig.spec.json": `{"include":["src"]}` }))).toEqual([]);
});

test("code too deep for the compiler costs the relations of its file", async () => {
  const root = realpathSync.native(temp.project({ "a.ts": "export const a = 1;", "b.ts": "import { a } from './a'; export const b = a;", "deep.ts": `import { a } from './a'; export const d = ${"a + ".repeat(20000)}a;` }));
  const compiler = new Compiler({ boundary: root });
  try {
    const { files, unrelated } = await compiler.relate({ root, boundary: root, packages: [], programs: [{ config: undefined, files: ["a.ts", "b.ts", "deep.ts", "gone.ts"], context: [] }] });
    expect(unrelated).toEqual(["deep.ts", "gone.ts"]);
    expect(files.map(f => [f.path, f.relations.length])).toEqual([["a.ts", 0], ["b.ts", 1]]);
  } finally {
    compiler.close();
  }
});

// ---- public ----

test("public is what the package offers to others", async () => {
  const source = {
    "src/index.ts": "export { Cart as Basket } from './cart'; export * from './more'; export * as tools from './tools'; export default function main() {}",
    "src/cart.ts": "export class Cart { add() {} protected count = 1; private x = 1; #y = 1; }\nexport const hidden = 1;",
    "src/more.ts": "export interface More { a: 1 }\nexport namespace Space { export const inside = 1; const not = 1; export interface Deep { z: 1 } }\nconst own = 1; export { own as given };",
    "src/tools.ts": "export const tool = 1;", "src/cli.ts": "export const run = 1;",
  };
  const open = async (manifest: object) => {
    const model = await read({ "package.json": pkg("p", manifest), ...source });
    return [...model.types, ...model.members].filter(x => x.access === "public").map(x => short(x.id)).sort();
  };
  const all = ["src/cart#Cart", "src/cart#Cart.add", "src/index#main", "src/more#More", "src/more#More.a", "src/more#Space", "src/more#Space.Deep", "src/more#Space.Deep.z", "src/more#Space.inside(static)", "src/more#own", "src/tools#tool"];
  const { access } = (await read(source)).members.find(m => m.id.endsWith("#hidden"))!;
  expect(access).toBe("internal");
  expect(await open({ exports: "./dist/index.js" })).toEqual(all);
  expect(await open({ main: "dist/index.cjs" })).toEqual(all);
  expect(await open({ exports: { ".": "./dist/index.js", "./cli": { import: "./dist/cli.js" } } })).toEqual([...all, "src/cli#run"].sort());
  // What a class shows is written in it, offered or not.
  expect(await open({ exports: { "./cli": "./dist/cli.js" } })).toEqual(["src/cart#Cart.add", "src/cli#run", "src/more#More.a", "src/more#Space.Deep.z"]);
});

test("the revision follows the relations: an installed package can add some", async () => {
  const files = { "a.ts": "import { wrap } from 'lib'; export const f = () => wrap({ go() {} }).go();" };
  const before = await read(files);
  const after = await read({ ...files, "node_modules/lib/package.json": pkg("lib", { types: "i.d.ts" }), "node_modules/lib/i.d.ts": "export declare function wrap<T>(x: T): T;" });
  expect([...after.types, ...after.members].map(x => x.id)).toEqual([...before.types, ...before.members].map(x => x.id));
  expect(after.source.revision).not.toBe(before.source.revision);
});
